//! 备份相关命令：导出 `.klipkitbak` 与接收壳识别（兼容读取 `.ecopastebak`）。

use std::path::PathBuf;

use serde::Deserialize;
use tauri::AppHandle;

use crate::backup::{
    BackupContainerMode, BackupReceiveSource, BackupReceivedPayload, ExportHistoryBackupOptions,
    ExportHistoryBackupResult, ImportHistoryBackupInput, ImportHistoryBackupOptions,
    ImportHistoryBackupResult,
};
use crate::core::Result;
use crate::db::DatabaseState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectHistoryBackupInput {
    pub path: String,
    #[serde(default)]
    pub source: Option<BackupReceiveSourceInput>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupReceiveSourceInput {
    DragDrop,
    OpenFile,
}

impl From<BackupReceiveSourceInput> for BackupReceiveSource {
    fn from(value: BackupReceiveSourceInput) -> Self {
        match value {
            BackupReceiveSourceInput::DragDrop => BackupReceiveSource::DragDrop,
            BackupReceiveSourceInput::OpenFile => BackupReceiveSource::OpenFile,
        }
    }
}

/// 导出当前历史数据为 `.klipkitbak` 备份包。
#[tauri::command]
pub async fn export_history_backup(
    app: AppHandle,
    db: tauri::State<'_, DatabaseState>,
    target_path: String,
    options: ExportHistoryBackupOptions,
) -> Result<ExportHistoryBackupResult> {
    let pool = db.pool().await;
    crate::backup::export_history_backup(&app, &pool, target_path, options).await
}

/// 识别备份文件并广播给偏好页；不解密、不导入。
#[tauri::command]
pub async fn inspect_history_backup(
    app: AppHandle,
    input: InspectHistoryBackupInput,
) -> Result<BackupContainerMode> {
    let path = PathBuf::from(input.path);
    let mode = crate::backup::inspect_backup_file(&path)?;
    let source = input
        .source
        .map(BackupReceiveSource::from)
        .unwrap_or(BackupReceiveSource::DragDrop);

    crate::backup::emit_received_backup(&app, path, source)?;

    Ok(mode)
}

/// 取走偏好窗口重建前暂存的备份接收事件。偏好窗口空闲销毁后再触发备份打开时，
/// 事件无法 push 给尚未挂载的前端，改由前端重建后主动拉取。无暂存时返回 `null`。
#[tauri::command]
pub async fn take_pending_backup() -> Option<BackupReceivedPayload> {
    crate::backup::take_pending_backup()
}

/// 导入 `.klipkitbak`（或历史 `.ecopastebak`）备份包；合并立即写入，覆盖热替换当前数据。
#[tauri::command]
pub async fn import_history_backup(
    app: AppHandle,
    db: tauri::State<'_, DatabaseState>,
    input: ImportHistoryBackupInput,
    options: ImportHistoryBackupOptions,
) -> Result<ImportHistoryBackupResult> {
    crate::backup::import_history_backup(&app, &db, input, options).await
}

/// 立即执行一次自动备份（并按保留份数上限清理旧自动备份）。
#[tauri::command]
pub async fn run_auto_backup_now(
    app: AppHandle,
    db: tauri::State<'_, DatabaseState>,
) -> Result<String> {
    let pool = db.pool().await;
    let path = crate::backup::scheduler::run_auto_backup_now(&app, &pool).await?;
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| anyhow::anyhow!("auto backup path is not valid utf-8").into())
}

/// 在系统文件管理器中打开当前生效的自动备份目录（目录不存在时自动创建）。
#[tauri::command]
pub async fn open_auto_backup_directory(app: AppHandle) -> Result<String> {
    use anyhow::Context;
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;

    let configured = app
        .try_state::<crate::settings::SettingsStore>()
        .map(|s| s.snapshot().clipboard.auto_backup.target_dir);
    let dir = crate::backup::scheduler::resolve_auto_backup_dir(&app, configured.as_deref())?;
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("failed to create auto-backup directory {dir:?}"))?;
    let dir_str = dir
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| anyhow::anyhow!("auto backup dir path is not valid utf-8"))?;
    app.opener()
        .open_path(&dir_str, None::<&str>)
        .map_err(|err| anyhow::anyhow!("open auto backup dir failed: {err}"))?;
    Ok(dir_str)
}
