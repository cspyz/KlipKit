//! 自定义分组本地导出：将分组内的图片（原图 PNG）与文件记录复制到用户选择的本地目录。
//!
//! 仅导出 `Image` 和 `Files` 类型记录，跳过纯文本记录；在目标父目录下自动新建
//! 以分组名命名的子文件夹，遇到同名目录或文件时自动追加编号后缀，避免覆盖已有内容。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use anyhow::Context;
use chrono::Local;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::storage::{validate_image_file_name, ImageStore};
use crate::core::{AppError, Result};
use crate::db::models::{ClipboardItem, ClipboardKind};

const DEFAULT_EXPORT_GROUP_DIR: &str = "KlipKit-Group";
const EXPORT_STATE_FILENAME: &str = "export-state.json";
const MAX_AUTHORIZED_EXPORT_DIRS: usize = 32;
const MAX_IMAGE_NOTE_STEM_CHARS: usize = 40;
const MAX_UNIQUE_ALLOCATION_ATTEMPTS: usize = 10_000;
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

static EXPORTED_DIRS: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ExportState {
    last_parent_dir: Option<String>,
}

/// 分组保存到本地命令的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveClipboardGroupStatus {
    Saved,
    Cancelled,
    Empty,
}

/// 分组保存到本地命令的返回结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveClipboardGroupResult {
    pub status: SaveClipboardGroupStatus,
    pub path: Option<String>,
    pub exported_images: usize,
    pub exported_files: usize,
    pub skipped_count: usize,
}

impl SaveClipboardGroupResult {
    /// 用户取消选择保存目录时返回。
    pub fn cancelled() -> Self {
        Self {
            status: SaveClipboardGroupStatus::Cancelled,
            path: None,
            exported_images: 0,
            exported_files: 0,
            skipped_count: 0,
        }
    }

    /// 分组内无可导出的图片或文件记录时返回。
    pub fn empty() -> Self {
        Self {
            status: SaveClipboardGroupStatus::Empty,
            path: None,
            exported_images: 0,
            exported_files: 0,
            skipped_count: 0,
        }
    }
}

/// 纯文件系统导出阶段的汇总信息（与 Tauri 对话框解耦，便于单元测试）。
#[derive(Debug, Clone)]
pub struct GroupExportSummary {
    pub path: Option<PathBuf>,
    pub exported_images: usize,
    pub exported_files: usize,
    pub skipped_count: usize,
}

/// 将指定分组的媒体记录导出到 `target_parent_dir/<分组名>/`。
///
/// - 仅处理 `ClipboardKind::Image` 和 `ClipboardKind::Files`，其余类型静默跳过；
/// - 目标父目录下已有同名目录时自动编号为 `<分组名> (2)`；
/// - 同一分组内多次引用同一个磁盘源路径时仅复制一次；
/// - 若所有源文件/图片均已失效，自动删除刚建的空子目录并返回 `path = None`。
#[cfg(test)]
pub fn export_group_media_to_dir(
    group_name: &str,
    items: &[ClipboardItem],
    image_store: &ImageStore,
    target_parent_dir: &Path,
) -> Result<GroupExportSummary> {
    export_group_media_to_dir_with_options(group_name, items, image_store, target_parent_dir, true)
}

/// 按可选命名策略将分组 / 选中媒体项导出到本地目录。
pub fn export_group_media_to_dir_with_options(
    group_name: &str,
    items: &[ClipboardItem],
    image_store: &ImageStore,
    target_parent_dir: &Path,
    use_note_as_filename: bool,
) -> Result<GroupExportSummary> {
    if !target_parent_dir.is_dir() {
        return Err(AppError::Clipboard(
            "selected target folder does not exist".to_owned(),
        ));
    }

    let safe_group_name = sanitize_file_component(group_name, DEFAULT_EXPORT_GROUP_DIR);
    let export_dir = allocate_unique_dir(target_parent_dir, &safe_group_name)?;
    let export_dir_canon = fs::canonicalize(&export_dir).unwrap_or_else(|_| export_dir.clone());

    let mut seen_sources = HashSet::new();
    let seq_width = estimate_media_entry_count(items).to_string().len().max(3);
    let mut next_seq = 1usize;
    let mut exported_images = 0usize;
    let mut exported_files = 0usize;
    let mut skipped_count = 0usize;

    for item in items {
        match item.kind {
            ClipboardKind::Image => {
                if export_image_item(
                    item,
                    image_store,
                    &export_dir,
                    &mut next_seq,
                    seq_width,
                    use_note_as_filename,
                )? {
                    exported_images += 1;
                } else {
                    skipped_count += 1;
                }
            }
            ClipboardKind::Files => {
                let outcome = export_files_item(
                    item,
                    &export_dir,
                    &export_dir_canon,
                    &mut seen_sources,
                    &mut next_seq,
                    seq_width,
                    use_note_as_filename,
                )?;
                exported_files += outcome.exported;
                skipped_count += outcome.skipped;
            }
            ClipboardKind::Text => {}
        }
    }

    if exported_images == 0 && exported_files == 0 {
        let _ = fs::remove_dir(&export_dir);
        return Ok(GroupExportSummary {
            path: None,
            exported_images: 0,
            exported_files: 0,
            skipped_count,
        });
    }

    Ok(GroupExportSummary {
        path: Some(export_dir),
        exported_images,
        exported_files,
        skipped_count,
    })
}

/// 分组文本导出格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextExportFormat {
    Markdown,
    PlainText,
}

/// 分组文本导出结果。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextExportSummary {
    pub path: PathBuf,
    pub exported_count: usize,
}

/// 将一组文本条目导出为单个 Markdown 或纯文本汇总文件。
pub fn export_group_texts_to_file(
    group_name: &str,
    items: &[crate::db::items::ExportTextItemRow],
    target_file: &Path,
    format: TextExportFormat,
) -> Result<TextExportSummary> {
    let parent = target_file.parent().ok_or_else(|| {
        AppError::Clipboard("invalid target export file path (missing parent dir)".to_owned())
    })?;
    if !parent.is_dir() {
        return Err(AppError::Clipboard(
            "selected export parent directory does not exist".to_owned(),
        ));
    }

    let title = group_name.trim();
    let title = if title.is_empty() {
        DEFAULT_EXPORT_GROUP_DIR
    } else {
        title
    };

    let mut buffer = String::new();
    let exported_count = items.len();
    let exported_at = Local::now().format("%Y-%m-%d %H:%M:%S");

    match format {
        TextExportFormat::Markdown => {
            buffer.push_str(&format!("# {title}\n\n"));
            buffer.push_str(&format!(
                "> Exported {exported_count} text item(s) · {exported_at}\n\n"
            ));
            for (idx, item) in items.iter().enumerate() {
                let seq = idx + 1;
                let heading_label = item
                    .note
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("Item {seq}"));
                let ts = item
                    .created_at
                    .with_timezone(&Local)
                    .format("%Y-%m-%d %H:%M:%S");
                let app_suffix = item
                    .source_app_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|name| format!(" · {name}"))
                    .unwrap_or_default();
                buffer.push_str(&format!("## {seq}. {heading_label} ({ts}{app_suffix})\n\n"));

                let content = item.content.trim_end_matches('\r');
                let needs_fence = matches!(
                    item.sub_kind,
                    Some(crate::db::models::ClipboardSubKind::Color)
                        | Some(crate::db::models::ClipboardSubKind::Path)
                ) || content.contains('\n')
                    || content.contains("```");
                if needs_fence {
                    let fence = if content.contains("```") {
                        "~~~"
                    } else {
                        "```"
                    };
                    buffer.push_str(&format!("{fence}\n{content}\n{fence}\n\n"));
                } else {
                    buffer.push_str(&format!("{content}\n\n"));
                }
                buffer.push_str("---\n\n");
            }
        }
        TextExportFormat::PlainText => {
            buffer.push_str(&format!(
                "=== {title} ({exported_count} item(s), {exported_at}) ===\n\n"
            ));
            for (idx, item) in items.iter().enumerate() {
                let seq = idx + 1;
                let ts = item
                    .created_at
                    .with_timezone(&Local)
                    .format("%Y-%m-%d %H:%M:%S");
                let note_part = item
                    .note
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|n| format!(" [{n}]"))
                    .unwrap_or_default();
                let app_part = item
                    .source_app_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|name| format!(" ({name})"))
                    .unwrap_or_default();
                buffer.push_str(&format!("[{seq}] {ts}{app_part}{note_part}\n"));
                buffer.push_str(item.content.trim_end_matches('\r'));
                buffer.push_str("\n\n----------------------------------------\n\n");
            }
        }
    }

    fs::write(target_file, buffer.as_bytes())
        .with_context(|| format!("failed to write exported texts to {target_file:?}"))?;
    register_exported_dir(parent);

    Ok(TextExportSummary {
        path: target_file.to_path_buf(),
        exported_count,
    })
}

struct FilesExportOutcome {
    exported: usize,
    skipped: usize,
}

/// 估算本次待导出的媒体项数量，用于在序号前缀补零对齐。
fn estimate_media_entry_count(items: &[ClipboardItem]) -> usize {
    items
        .iter()
        .map(|item| match item.kind {
            ClipboardKind::Image => 1,
            ClipboardKind::Files => item
                .content
                .split('\n')
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .count(),
            ClipboardKind::Text => 0,
        })
        .sum()
}

/// 优先返回上次记住的导出父目录（仍存在时），否则回退系统下载目录。
pub fn resolve_export_initial_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(state_dir) = crate::core::paths::state_dir(app) {
        let state_file = state_dir.join(EXPORT_STATE_FILENAME);
        if let Some(last_dir) = read_last_export_parent_dir(&state_file) {
            return Some(last_dir);
        }
    }

    match app.path().download_dir() {
        Ok(dir) if dir.is_dir() => Some(dir),
        Ok(_) => None,
        Err(err) => {
            log::warn!("resolve download directory for export failed: {err}");
            None
        }
    }
}

/// 记录本次导出选择的父目录；写入失败仅记日志，不中断导出成功流。
pub fn remember_export_parent_dir(app: &AppHandle, dir: &Path) {
    let Ok(state_dir) = crate::core::paths::state_dir(app) else {
        return;
    };
    let state_file = state_dir.join(EXPORT_STATE_FILENAME);
    if let Err(err) = write_last_export_parent_dir(&state_file, dir) {
        log::warn!("remember last export directory failed: {err}");
    }
}

fn read_last_export_parent_dir(state_file: &Path) -> Option<PathBuf> {
    let content = fs::read_to_string(state_file).ok()?;
    let state: ExportState = serde_json::from_str(&content).ok()?;
    let raw = state
        .last_parent_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let path = PathBuf::from(raw);
    path.is_dir().then_some(path)
}

fn write_last_export_parent_dir(state_file: &Path, dir: &Path) -> Result<()> {
    if let Some(parent) = state_file.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create state dir at {parent:?}"))?;
    }

    let state = ExportState {
        last_parent_dir: Some(dir.to_string_lossy().into_owned()),
    };
    let json = serde_json::to_string_pretty(&state).context("failed to serialize export state")?;
    fs::write(state_file, json)
        .with_context(|| format!("failed to write export state {state_file:?}"))?;
    Ok(())
}

/// 记录本次会话已完成导出的目录（含单图导出所在的父目录），供安全打开文件夹校验使用。
pub fn register_exported_dir(dir: &Path) {
    let normalized = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let registry = EXPORTED_DIRS.get_or_init(|| Mutex::new(Vec::new()));
    let mut dirs = registry.lock().unwrap_or_else(|poisoned| {
        log::error!("exported dir registry mutex poisoned, recovering");
        poisoned.into_inner()
    });

    dirs.retain(|existing| existing != &normalized);
    dirs.push(normalized);
    if dirs.len() > MAX_AUTHORIZED_EXPORT_DIRS {
        let excess = dirs.len() - MAX_AUTHORIZED_EXPORT_DIRS;
        dirs.drain(..excess);
    }
}

/// 仅允许打开本次会话实际导出过的目录或其中的直接文件，避免命令层沦为任意路径打开口。
pub fn is_authorized_export_path(path: &Path) -> bool {
    if !path.exists() {
        return false;
    }

    let candidate_dir = if path.is_dir() {
        path
    } else if path.is_file() {
        let Some(parent) = path.parent() else {
            return false;
        };
        parent
    } else {
        return false;
    };

    let candidate_canon = fs::canonicalize(candidate_dir).ok();
    let Some(registry) = EXPORTED_DIRS.get() else {
        return false;
    };
    let dirs = registry.lock().unwrap_or_else(|poisoned| {
        log::error!("exported dir registry mutex poisoned on read, recovering");
        poisoned.into_inner()
    });

    dirs.iter().any(|registered| {
        registered == candidate_dir
            || candidate_canon
                .as_ref()
                .is_some_and(|canon| canon == registered)
    })
}

/// 导出单条图片记录，返回 `true` 表示已成功复制，`false` 表示源文件缺失或非法。
fn export_image_item(
    item: &ClipboardItem,
    image_store: &ImageStore,
    export_dir: &Path,
    next_seq: &mut usize,
    seq_width: usize,
    use_note_as_filename: bool,
) -> Result<bool> {
    if validate_image_file_name(&item.content).is_err() {
        log::warn!(
            "skip invalid image filename during group export: {:?}",
            item.content
        );
        return Ok(false);
    }

    let source = image_store.origin_path(&item.content);
    if !source.is_file() {
        log::warn!("skip missing origin image during group export: {source:?}");
        return Ok(false);
    }

    let stem = format!(
        "{:0width$}_{}",
        *next_seq,
        build_image_export_stem(item, use_note_as_filename),
        width = seq_width
    );
    let dst = allocate_unique_file_path(export_dir, &stem, Some("png"))?;
    fs::copy(&source, &dst)
        .with_context(|| format!("failed to copy image {source:?} to {dst:?}"))?;
    *next_seq += 1;

    Ok(true)
}

/// 导出单条文件记录中的所有路径；去重同一规范路径，并防范目标目录自嵌套。
fn export_files_item(
    item: &ClipboardItem,
    export_dir: &Path,
    export_dir_canon: &Path,
    seen_sources: &mut HashSet<PathBuf>,
    next_seq: &mut usize,
    seq_width: usize,
    use_note_as_filename: bool,
) -> Result<FilesExportOutcome> {
    let mut exported = 0usize;
    let mut skipped = 0usize;
    let paths: Vec<&str> = item
        .content
        .split('\n')
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .collect();
    let single_file_note_stem = if use_note_as_filename && paths.len() == 1 {
        item.note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|note| {
                let truncated: String = note.chars().take(MAX_IMAGE_NOTE_STEM_CHARS).collect();
                sanitize_file_component(&truncated, "file")
            })
    } else {
        None
    };

    for raw_path in paths {
        let src = Path::new(raw_path);
        let Ok(metadata) = fs::metadata(src) else {
            log::warn!("skip missing file source during group export: {src:?}");
            skipped += 1;
            continue;
        };

        let canon = fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
        if !seen_sources.insert(canon.clone()) {
            continue;
        }

        if metadata.is_dir() {
            // 若导出子目录位于源目录内部，跳过复制以免无限自递归。
            if export_dir_canon.starts_with(&canon) {
                log::warn!(
                    "skip copying ancestor directory {src:?} into nested destination {export_dir:?}"
                );
                skipped += 1;
                continue;
            }

            let raw_name = src
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("folder");
            let safe_name = sanitize_file_component(raw_name, "folder");
            let prefixed_name = format!("{:0width$}_{safe_name}", *next_seq, width = seq_width);
            let dst_dir = allocate_unique_dir(export_dir, &prefixed_name)?;
            copy_dir_recursive(src, &dst_dir)?;
            *next_seq += 1;
            exported += 1;
        } else if metadata.is_file() {
            let (orig_stem, ext) = extract_sanitized_file_parts(src);
            let chosen_stem = single_file_note_stem.as_deref().unwrap_or(&orig_stem);
            let prefixed_stem = format!("{:0width$}_{chosen_stem}", *next_seq, width = seq_width);
            let dst_file = allocate_unique_file_path(export_dir, &prefixed_stem, ext.as_deref())?;
            fs::copy(src, &dst_file)
                .with_context(|| format!("failed to copy file {src:?} to {dst_file:?}"))?;
            *next_seq += 1;
            exported += 1;
        } else {
            skipped += 1;
        }
    }

    Ok(FilesExportOutcome { exported, skipped })
}

/// 构建图片导出文件名（不含扩展名）：当启用备注命名时优先使用清洗后的备注，否则使用本地时间戳。
fn build_image_export_stem(item: &ClipboardItem, use_note_as_filename: bool) -> String {
    let timestamp_fallback = format!(
        "image-{}",
        item.created_at
            .with_timezone(&Local)
            .format("%Y%m%d-%H%M%S")
    );

    if !use_note_as_filename {
        return timestamp_fallback;
    }

    let Some(note) = item
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return timestamp_fallback;
    };

    let truncated: String = note.chars().take(MAX_IMAGE_NOTE_STEM_CHARS).collect();
    sanitize_file_component(&truncated, &timestamp_fallback)
}

/// 从文件路径拆分并清洗主文件名与扩展名，保证隐藏文件（如 `.gitignore`）不被拆空。
fn extract_sanitized_file_parts(path: &Path) -> (String, Option<String>) {
    let raw_file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let file_name_path = Path::new(raw_file_name);

    let raw_stem = file_name_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(raw_file_name);
    let safe_stem = sanitize_file_component(raw_stem, "file");

    let safe_ext = file_name_path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(sanitize_extension)
        .filter(|ext| !ext.is_empty());

    (safe_stem, safe_ext)
}

/// 清洗单个目录名或文件主名：过滤跨平台非法字符、尾部点号/空白以及 Windows 保留设备名。
fn sanitize_file_component(name: &str, fallback: &str) -> String {
    let replaced: String = name
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();

    let trimmed = replaced.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.chars().all(|ch| ch == '_')
    {
        return fallback.to_owned();
    }

    let head = trimmed.split('.').next().unwrap_or(trimmed);
    let is_reserved = WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| head.eq_ignore_ascii_case(reserved));

    if is_reserved {
        format!("{trimmed}_")
    } else {
        trimmed.to_owned()
    }
}

/// 清洗扩展名中的非法字符；扩展名不会单独成为设备名，无需追加保留名后缀。
fn sanitize_extension(ext: &str) -> String {
    let cleaned: String = ext
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();

    let trimmed = cleaned.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() || trimmed.chars().all(|ch| ch == '_') {
        String::new()
    } else {
        trimmed.to_owned()
    }
}

/// 在 `parent` 下创建不重名的子目录，重名时依次尝试 `name (2)`, `name (3)`。
fn allocate_unique_dir(parent: &Path, base_name: &str) -> Result<PathBuf> {
    for index in 1..=MAX_UNIQUE_ALLOCATION_ATTEMPTS {
        let dir_name = if index == 1 {
            base_name.to_owned()
        } else {
            format!("{base_name} ({index})")
        };
        let candidate = parent.join(dir_name);

        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(AppError::from(anyhow::Error::new(err).context(format!(
                    "failed to create export directory {candidate:?}"
                ))));
            }
        }
    }

    Err(AppError::Clipboard(
        "too many conflicting directories at target location".to_owned(),
    ))
}

/// 在 `dir` 下分配不冲突的目标文件路径，保留扩展名。
fn allocate_unique_file_path(dir: &Path, stem: &str, ext: Option<&str>) -> Result<PathBuf> {
    for index in 1..=MAX_UNIQUE_ALLOCATION_ATTEMPTS {
        let numbered_stem = if index == 1 {
            stem.to_owned()
        } else {
            format!("{stem} ({index})")
        };
        let file_name = match ext {
            Some(ext) if !ext.is_empty() => format!("{numbered_stem}.{ext}"),
            _ => numbered_stem,
        };
        let candidate = dir.join(file_name);

        match fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(candidate),
            Err(err) => {
                return Err(AppError::from(
                    anyhow::Error::new(err)
                        .context(format!("failed to inspect export path {candidate:?}")),
                ));
            }
        }
    }

    Err(AppError::Clipboard(
        "too many conflicting files at target location".to_owned(),
    ))
}

/// 递归复制目录内容，使用 `entry.file_type()` 跳过符号链接以防循环引用。
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    for entry in fs::read_dir(src).with_context(|| format!("failed to read directory {src:?}"))? {
        let entry = entry.with_context(|| format!("failed to read entry under {src:?}"))?;
        let file_type = entry
            .file_type()
            .with_context(|| format!("failed to read file type for {:?}", entry.path()))?;

        if file_type.is_symlink() {
            log::warn!(
                "skip symlink during recursive group export: {:?}",
                entry.path()
            );
            continue;
        }

        let src_child = entry.path();
        let dst_child = dst.join(entry.file_name());

        if file_type.is_dir() {
            fs::create_dir_all(&dst_child)
                .with_context(|| format!("failed to create directory {dst_child:?}"))?;
            copy_dir_recursive(&src_child, &dst_child)?;
        } else if file_type.is_file() {
            fs::copy(&src_child, &dst_child)
                .with_context(|| format!("failed to copy {src_child:?} to {dst_child:?}"))?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::ImagePayload;
    use crate::db::items::content_hash;
    use crate::db::models::Platform;
    use chrono::DateTime;
    use tempfile::TempDir;

    fn sample_png(w: u32, h: u32) -> Vec<u8> {
        use std::io::Cursor;
        let buf = image::RgbaImage::from_pixel(w, h, image::Rgba([20, 40, 60, 255]));
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(buf)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    fn make_item(id: &str, kind: ClipboardKind, content: String) -> ClipboardItem {
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        ClipboardItem {
            id: id.to_owned(),
            kind,
            sub_kind: None,
            group_id: Some("g1".to_owned()),
            source_app_id: None,
            content_hash: content_hash(kind, &content),
            content,
            search_text: None,
            summary: None,
            file_types: None,
            size: None,
            width: None,
            height: None,
            use_count: 1,
            is_favorite: false,
            is_pinned: false,
            is_sensitive: false,
            platform: Platform::Windows,
            note: None,
            created_at: ts,
            updated_at: ts,
            source_app_name: None,
            source_app_icon_file: None,
            source_app_icon_path: None,
            image_thumbnail_path: None,
            file_entries: None,
            files_preview_kind: None,
            available_actions: Vec::new(),
            color_preview: None,
            display_created_at: String::new(),
        }
    }

    #[test]
    fn exports_mixed_images_files_and_dirs_skipping_text() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let stored = store
            .store(&ImagePayload {
                bytes: sample_png(16, 16),
                width: 16,
                height: 16,
            })
            .unwrap();

        let src_root = temp.path().join("sources");
        let sub_dir = src_root.join("project");
        fs::create_dir_all(sub_dir.join("nested")).unwrap();
        fs::write(src_root.join("report.txt"), b"hello report").unwrap();
        fs::write(sub_dir.join("nested").join("main.rs"), b"fn main() {}").unwrap();

        let mut img = make_item("img1", ClipboardKind::Image, stored.file_name);
        img.note = Some("封面截图".to_owned());

        let files = make_item(
            "files1",
            ClipboardKind::Files,
            format!(
                "{}\n{}",
                src_root.join("report.txt").display(),
                sub_dir.display()
            ),
        );
        let text = make_item("txt1", ClipboardKind::Text, "ignore me".to_owned());

        let dest_parent = temp.path().join("dest");
        fs::create_dir_all(&dest_parent).unwrap();

        let summary =
            export_group_media_to_dir("设计素材", &[img, files, text], &store, &dest_parent)
                .unwrap();

        let exported_dir = summary.path.expect("export directory should exist");
        assert_eq!(exported_dir, dest_parent.join("设计素材"));
        assert_eq!(summary.exported_images, 1);
        assert_eq!(summary.exported_files, 2);
        assert_eq!(summary.skipped_count, 0);

        assert!(exported_dir.join("001_封面截图.png").is_file());
        assert_eq!(
            fs::read(exported_dir.join("002_report.txt")).unwrap(),
            b"hello report"
        );
        assert_eq!(
            fs::read(
                exported_dir
                    .join("003_project")
                    .join("nested")
                    .join("main.rs")
            )
            .unwrap(),
            b"fn main() {}"
        );
    }

    #[test]
    fn numbers_conflicting_group_folder_without_overwriting() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let src_file = temp.path().join("sample.txt");
        fs::write(&src_file, b"content").unwrap();

        let dest_parent = temp.path().join("dest");
        fs::create_dir_all(dest_parent.join("MyGroup")).unwrap();
        fs::write(dest_parent.join("MyGroup").join("existing.txt"), b"keep").unwrap();

        let files = make_item("f1", ClipboardKind::Files, src_file.display().to_string());
        let summary = export_group_media_to_dir("MyGroup", &[files], &store, &dest_parent).unwrap();

        let exported_dir = summary.path.unwrap();
        assert_eq!(exported_dir, dest_parent.join("MyGroup (2)"));
        assert!(dest_parent.join("MyGroup").join("existing.txt").is_file());
        assert!(exported_dir.join("001_sample.txt").is_file());
    }

    #[test]
    fn sanitizes_illegal_and_reserved_group_names() {
        assert_eq!(
            sanitize_file_component("素材/2026:图?", "KlipKit-Group"),
            "素材_2026_图_"
        );
        assert_eq!(sanitize_file_component("CON", "KlipKit-Group"), "CON_");
        assert_eq!(
            sanitize_file_component("lpt1.txt", "KlipKit-Group"),
            "lpt1.txt_"
        );
        assert_eq!(
            sanitize_file_component("???", "KlipKit-Group"),
            "KlipKit-Group"
        );
        assert_eq!(
            sanitize_file_component("  ..  ", "KlipKit-Group"),
            "KlipKit-Group"
        );
        assert_eq!(sanitize_file_component(".gitignore", "file"), ".gitignore");
    }

    #[test]
    fn deduplicates_identical_sources_and_numbers_same_filename_collisions() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let stored = store
            .store(&ImagePayload {
                bytes: sample_png(8, 8),
                width: 8,
                height: 8,
            })
            .unwrap();

        let dir_a = temp.path().join("a");
        let dir_b = temp.path().join("b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();
        let doc_a = dir_a.join("doc.txt");
        let doc_b = dir_b.join("doc.txt");
        fs::write(&doc_a, b"first").unwrap();
        fs::write(&doc_b, b"second").unwrap();

        let mut img1 = make_item("i1", ClipboardKind::Image, stored.file_name.clone());
        img1.note = Some("同秒图片".to_owned());
        let mut img2 = make_item("i2", ClipboardKind::Image, stored.file_name);
        img2.note = Some("同秒图片".to_owned());

        let f1 = make_item(
            "f1",
            ClipboardKind::Files,
            format!("{}\n{}", doc_a.display(), doc_b.display()),
        );
        let f2 = make_item("f2", ClipboardKind::Files, doc_a.display().to_string());

        let dest_parent = temp.path().join("dest");
        fs::create_dir_all(&dest_parent).unwrap();

        let summary =
            export_group_media_to_dir("Collisions", &[img1, img2, f1, f2], &store, &dest_parent)
                .unwrap();

        let exported_dir = summary.path.unwrap();
        assert_eq!(summary.exported_images, 2);
        assert_eq!(summary.exported_files, 2);
        assert_eq!(summary.skipped_count, 0);
        assert!(exported_dir.join("001_同秒图片.png").is_file());
        assert!(exported_dir.join("002_同秒图片.png").is_file());
        assert_eq!(
            fs::read(exported_dir.join("003_doc.txt")).unwrap(),
            b"first"
        );
        assert_eq!(
            fs::read(exported_dir.join("004_doc.txt")).unwrap(),
            b"second"
        );
    }

    #[test]
    fn handles_missing_sources_and_cleans_up_when_all_missing() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let valid_file = temp.path().join("alive.txt");
        fs::write(&valid_file, b"ok").unwrap();

        let missing_img = make_item(
            "img_miss",
            ClipboardKind::Image,
            "0000missing.png".to_owned(),
        );
        let mixed_files = make_item(
            "files_mix",
            ClipboardKind::Files,
            format!(
                "{}\n{}",
                temp.path().join("gone.txt").display(),
                valid_file.display()
            ),
        );

        let dest_partial = temp.path().join("dest-partial");
        fs::create_dir_all(&dest_partial).unwrap();
        let partial = export_group_media_to_dir(
            "Partial",
            &[missing_img.clone(), mixed_files],
            &store,
            &dest_partial,
        )
        .unwrap();
        assert!(partial.path.is_some());
        assert_eq!(partial.exported_files, 1);
        assert_eq!(partial.skipped_count, 2);

        let dest_empty = temp.path().join("dest-empty");
        fs::create_dir_all(&dest_empty).unwrap();
        let all_missing =
            export_group_media_to_dir("AllMissing", &[missing_img], &store, &dest_empty).unwrap();
        assert!(all_missing.path.is_none());
        assert_eq!(all_missing.exported_images, 0);
        assert_eq!(all_missing.exported_files, 0);
        assert_eq!(all_missing.skipped_count, 1);
        assert!(!dest_empty.join("AllMissing").exists());
    }

    #[test]
    fn skips_self_nested_directory_export() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let outer = temp.path().join("outer");
        let inner = outer.join("dest");
        fs::create_dir_all(&inner).unwrap();
        fs::write(outer.join("keep.txt"), b"x").unwrap();

        let dir_item = make_item("dir1", ClipboardKind::Files, outer.display().to_string());
        let summary = export_group_media_to_dir("Nested", &[dir_item], &store, &inner).unwrap();

        assert!(summary.path.is_none());
        assert_eq!(summary.exported_files, 0);
        assert_eq!(summary.skipped_count, 1);
        assert!(!inner.join("Nested").exists());
    }

    #[test]
    fn prefixes_exports_sequentially_without_gaps_on_missing_sources() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let existing = temp.path().join("second.txt");
        fs::write(&existing, b"second").unwrap();

        let missing_img = make_item("i_miss", ClipboardKind::Image, "0000missing.png".to_owned());
        let valid_file = make_item("f_ok", ClipboardKind::Files, existing.display().to_string());
        let dest_parent = temp.path().join("dest");
        fs::create_dir_all(&dest_parent).unwrap();

        let summary =
            export_group_media_to_dir("Ordered", &[missing_img, valid_file], &store, &dest_parent)
                .unwrap();

        let exported_dir = summary.path.unwrap();
        assert_eq!(summary.exported_files, 1);
        assert_eq!(summary.skipped_count, 1);
        assert!(exported_dir.join("001_second.txt").is_file());
    }

    #[test]
    fn persists_and_validates_last_export_parent_dir() {
        let temp = TempDir::new().unwrap();
        let state_file = temp.path().join("state").join("export-state.json");
        let chosen_dir = temp.path().join("chosen");
        fs::create_dir_all(&chosen_dir).unwrap();

        assert!(read_last_export_parent_dir(&state_file).is_none());

        write_last_export_parent_dir(&state_file, &chosen_dir).unwrap();
        assert_eq!(
            read_last_export_parent_dir(&state_file).as_deref(),
            Some(chosen_dir.as_path())
        );

        fs::remove_dir_all(&chosen_dir).unwrap();
        assert!(read_last_export_parent_dir(&state_file).is_none());
    }

    #[test]
    fn authorizes_registered_export_dir_and_direct_child_file_only() {
        let temp = TempDir::new().unwrap();
        let exported_dir = temp.path().join("exported");
        let other_dir = temp.path().join("other");
        fs::create_dir_all(&exported_dir).unwrap();
        fs::create_dir_all(&other_dir).unwrap();

        let exported_file = exported_dir.join("001_shot.png");
        let unrelated_file = other_dir.join("secret.txt");
        fs::write(&exported_file, b"png").unwrap();
        fs::write(&unrelated_file, b"secret").unwrap();

        register_exported_dir(&exported_dir);

        assert!(is_authorized_export_path(&exported_dir));
        assert!(is_authorized_export_path(&exported_file));
        assert!(!is_authorized_export_path(&other_dir));
        assert!(!is_authorized_export_path(&unrelated_file));
        assert!(!is_authorized_export_path(
            &exported_dir.join("missing.png")
        ));
    }

    #[test]
    fn export_texts_writes_markdown_and_plain_text() {
        let temp = TempDir::new().unwrap();
        let rows = vec![
            crate::db::items::ExportTextItemRow {
                sub_kind: None,
                content: "fn main() {\n    println!(\"hi\");\n}".to_owned(),
                note: Some("Rust hello".to_owned()),
                created_at: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
                source_app_name: Some("Code".to_owned()),
            },
            crate::db::items::ExportTextItemRow {
                sub_kind: None,
                content: "contains ``` triple backticks".to_owned(),
                note: None,
                created_at: DateTime::from_timestamp(1_700_000_100, 0).unwrap(),
                source_app_name: None,
            },
        ];

        let md_path = temp.path().join("notes.md");
        let md_summary =
            export_group_texts_to_file("Dev", &rows, &md_path, TextExportFormat::Markdown).unwrap();
        assert_eq!(md_summary.exported_count, 2);
        let md_body = fs::read_to_string(&md_path).unwrap();
        assert!(md_body.contains("# Dev"));
        assert!(md_body.contains("## 1. Rust hello"));
        assert!(md_body.contains("~~~"));

        let txt_path = temp.path().join("notes.txt");
        let txt_summary =
            export_group_texts_to_file("Dev", &rows, &txt_path, TextExportFormat::PlainText)
                .unwrap();
        assert_eq!(txt_summary.exported_count, 2);
        let txt_body = fs::read_to_string(&txt_path).unwrap();
        assert!(txt_body.contains("=== Dev (2 item(s)"));
        assert!(txt_body.contains("[Rust hello]"));
    }

    #[test]
    fn export_media_respects_use_note_as_filename_flag() {
        let temp = TempDir::new().unwrap();
        let store = ImageStore::for_test(temp.path().join("images"));
        let dst_parent = temp.path().join("out");
        fs::create_dir_all(&dst_parent).unwrap();

        let src_file = temp.path().join("report.txt");
        fs::write(&src_file, b"hello").unwrap();

        let mut file_item = make_item(
            "f1",
            ClipboardKind::Files,
            src_file.to_string_lossy().into_owned(),
        );
        file_item.note = Some("Custom Report".to_owned());

        let summary_without_note = export_group_media_to_dir_with_options(
            "Docs",
            &[file_item.clone()],
            &store,
            &dst_parent,
            false,
        )
        .unwrap();
        let dir_no_note = summary_without_note.path.unwrap();
        assert!(dir_no_note.join("001_report.txt").is_file());

        let summary_with_note =
            export_group_media_to_dir_with_options("Docs", &[file_item], &store, &dst_parent, true)
                .unwrap();
        let dir_with_note = summary_with_note.path.unwrap();
        assert!(dir_with_note.join("001_Custom Report.txt").is_file());
    }
}
