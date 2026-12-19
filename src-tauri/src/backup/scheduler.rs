//! 定时自动备份与旧备份轮换调度器。

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use anyhow::Context;
use chrono::Local;
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use crate::core::paths::app_data_dir;
use crate::core::Result;
use crate::settings::SettingsStore;

use super::{export_history_backup, BackupExportMode, ExportHistoryBackupOptions};

const SCHEDULER_TICK_SECONDS: u64 = 60;
const INITIAL_DELAY_SECONDS: u64 = 15;
const AUTO_BACKUP_PREFIX: &str = "KlipKit-auto-";
const AUTO_BACKUP_EXT: &str = "klipkitbak";

/// 解析自动备份目录：优先使用用户设置目录，未设置时落在 app_data/auto-backups。
pub fn resolve_auto_backup_dir(app: &AppHandle, configured: Option<&str>) -> Result<PathBuf> {
    if let Some(raw) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(PathBuf::from(raw));
    }
    Ok(app_data_dir(app)?.join("auto-backups"))
}

/// 立即执行一次明文自动备份，并按 `max_keep` 轮换删旧。
pub async fn run_auto_backup_now(app: &AppHandle, pool: &SqlitePool) -> Result<PathBuf> {
    let cfg = app
        .try_state::<SettingsStore>()
        .map(|s| s.snapshot().clipboard.auto_backup)
        .unwrap_or_default();

    let dir = resolve_auto_backup_dir(app, Some(cfg.target_dir.as_str()))?;
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("failed to create auto-backup dir {dir:?}"))?;

    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let target = dir.join(format!("{AUTO_BACKUP_PREFIX}{stamp}.{AUTO_BACKUP_EXT}"));

    export_history_backup(
        app,
        pool,
        target.to_string_lossy().into_owned(),
        ExportHistoryBackupOptions {
            mode: BackupExportMode::Plain,
            password: None,
        },
    )
    .await?;

    if let Some(settings_store) = app.try_state::<SettingsStore>() {
        if let Ok(next_settings) = settings_store.update(serde_json::json!({
            "clipboard": {
                "autoBackup": {
                    "lastBackupAt": chrono::Utc::now().to_rfc3339(),
                }
            }
        })) {
            crate::commands::emit_settings_updated(app, &next_settings);
        }
    }

    let keep = usize::try_from(cfg.max_keep).unwrap_or(10).max(1);
    let removed = prune_old_auto_backups(&dir, keep);
    if removed > 0 {
        log::info!("auto backup pruned {removed} old backup file(s) in {dir:?}");
    }

    Ok(target)
}

/// 启动后台自动备份任务：延迟 15s 后首检，之后每 60s 判断距离最近自动备份是否超过间隔。
pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(INITIAL_DELAY_SECONDS)).await;
        let mut ticker =
            tokio::time::interval(std::time::Duration::from_secs(SCHEDULER_TICK_SECONDS));

        loop {
            ticker.tick().await;
            let Some(settings_store) = app.try_state::<SettingsStore>() else {
                continue;
            };
            let cfg = settings_store.snapshot().clipboard.auto_backup;
            if !cfg.enabled || cfg.interval_days == 0 {
                continue;
            }

            let Ok(dir) = resolve_auto_backup_dir(&app, Some(cfg.target_dir.as_str())) else {
                continue;
            };
            let interval = std::time::Duration::from_secs(u64::from(cfg.interval_days) * 86_400);
            let due = match newest_auto_backup_mtime(&dir) {
                Some(mtime) => mtime.elapsed().map(|d| d >= interval).unwrap_or(true),
                None => true,
            };
            if !due {
                continue;
            }

            let pool = app.state::<crate::db::DatabaseState>().pool().await;
            if let Err(err) = run_auto_backup_now(&app, &pool).await {
                log::warn!("scheduled auto-backup failed: {err}");
            }
        }
    });
}

fn is_auto_backup_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.starts_with(AUTO_BACKUP_PREFIX) && name.ends_with(&format!(".{AUTO_BACKUP_EXT}"))
}

fn newest_auto_backup_mtime(dir: &Path) -> Option<SystemTime> {
    let entries = std::fs::read_dir(dir).ok()?;
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_auto_backup_file(p))
        .filter_map(|p| std::fs::metadata(p).ok()?.modified().ok())
        .max()
}

/// 仅保留最新的 `max_keep` 个 `KlipKit-auto-*.klipkitbak`，删除多余旧文件，返回删除数。
pub fn prune_old_auto_backups(dir: &Path, max_keep: usize) -> usize {
    let keep = max_keep.max(1);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };

    let mut files: Vec<(SystemTime, String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() || !is_auto_backup_file(&path) {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            let name = entry.file_name().to_string_lossy().into_owned();
            Some((modified, name, path))
        })
        .collect();

    if files.len() <= keep {
        return 0;
    }

    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let mut removed = 0usize;
    for (_, _, path) in files.into_iter().skip(keep) {
        if std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prune_old_auto_backups_keeps_newest_and_ignores_unrelated() {
        let dir =
            std::env::temp_dir().join(format!("klipkit-autobak-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let f1 = dir.join("KlipKit-auto-20260101-010000.klipkitbak");
        let f2 = dir.join("KlipKit-auto-20260102-010000.klipkitbak");
        let f3 = dir.join("KlipKit-auto-20260103-010000.klipkitbak");
        let manual = dir.join("manual-backup.klipkitbak");

        std::fs::write(&f1, b"1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(&f2, b"2").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(&f3, b"3").unwrap();
        std::fs::write(&manual, b"manual").unwrap();

        let removed = prune_old_auto_backups(&dir, 2);
        assert_eq!(removed, 1);
        assert!(!f1.exists());
        assert!(f2.exists());
        assert!(f3.exists());
        assert!(manual.exists());

        std::fs::remove_dir_all(&dir).ok();
    }
}
