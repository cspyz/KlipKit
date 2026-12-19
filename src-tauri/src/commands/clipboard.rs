//! 剪贴板相关命令：手动重新读取、解析图片路径。供前端按需触发。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use chrono::{DateTime, Datelike, Local, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::clipboard::{
    add_app_from_path, build_item_with_settings, decode_image_to_rgba, decode_qr_from_image,
    delete_unreferenced_apps, detect_frontmost, encode_dynamic_image_best_png,
    enrich_paste_stack_snapshot, export_group_media_to_dir_with_options,
    export_group_texts_to_file, is_authorized_export_path, match_auto_group_rule,
    materialize_source, persist_and_notify, recognize_image_text, refresh_running_apps,
    register_exported_dir, remember_export_parent_dir, resolve_export_initial_dir,
    sanitize_css_color, single_image_file_path, validate_image_file_name,
    write_image_bytes_to_clipboard, write_plain_text_to_clipboard,
    write_plain_text_to_clipboard_with_mode, AppIconStore, AppsRegistry, ClipboardReader,
    FileIconStore, ImagePayload, ImageStore, ListenStatusPayload, PasteStackSnapshot,
    PasteStackState, SaveClipboardGroupResult, SaveClipboardGroupStatus, TextExportFormat,
    TextExportSummary, WatcherPause, WritebackGuard,
};
use crate::core::{AppError, Result};
use crate::db::items::{
    clear_items, content_hash, count_trashed_items, empty_trash, find_item_by_id,
    find_item_for_list_by_id, increment_item_use_count, list_active_items_for_auto_group,
    list_item_selection_entries, list_items_by_ids, list_media_items_by_ids,
    list_text_items_by_ids, list_trashed_items, list_viewable_image_candidates,
    purge_trashed_items, restore_deleted_items, set_items_favorite, soft_delete_item,
    soft_delete_items, unreferenced_image_files, update_item_compressed_image, update_item_content,
    update_items_group, UpdateItemContentInput,
};
use crate::db::models::{
    ClipboardAction, ClipboardApp, ClipboardGroup, ClipboardItem, ClipboardItemPage,
    ClipboardItemQuery, ClipboardItemSelectionEntry, ClipboardItemSort, ClipboardKind,
    ClipboardSubKind, FileEntry, FilesPreviewKind, Platform, TrashedClipboardItemPage,
};
use crate::db::DatabaseState;
use crate::settings::SettingsStore;
use crate::window::{self, CLIPBOARD_WINDOW_LABEL};

/// 与前端 `src/constants/events.ts` 的 `TAURI_EVENT.CLIPBOARD_UPDATED` 一一对应。
const CLIPBOARD_UPDATED_EVENT: &str = "clipboard://updated";

/// 与前端 `src/constants/events.ts` 的 `TAURI_EVENT.CLIPBOARD_GROUPS_UPDATED` 一一对应。
const CLIPBOARD_GROUPS_UPDATED_EVENT: &str = "clipboard-groups://updated";

const DEFAULT_CLIPBOARD_GROUP_ICON: &str = "i-lets-icons:folder";
const MAX_GROUP_NAME_CHARS: usize = 32;
const MAX_GROUP_ICON_BYTES: usize = 256 * 1024;

/// `read_clipboard` 的返回：入库后的记录 + 是否命中去重（前端据此决定提示/滚动行为）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadClipboardResult {
    pub item: ClipboardItem,
    pub deduplicated: bool,
    /// 剪贴板为空 / 无可识别内容时为 `false`，此时 `item` 为 `None`。
    pub captured: bool,
}

/// 新建或更新自定义剪贴板分组的输入。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardGroupInput {
    pub name: String,
    pub icon: String,
    #[serde(default)]
    pub is_hidden: bool,
}

/// 批量保存自定义分组排序和主界面显隐状态的输入。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardGroupLayoutInput {
    pub order: Vec<String>,
    pub visible_ids: Vec<String>,
}

/// 手动读取当前剪贴板并入库（「重新读取」按钮）。
///
/// 复用监听管线：read_all → build_item（含图片落盘）→ persist_and_notify（去重入库 + emit）。
/// 与 OS 监听走同一条入库路径，语义一致；emit 同样触发前端列表刷新。
///
/// `ClipboardReader` 持有的 `ClipboardContext` 是 `!Send`，故读取与转换全部在
/// await 之前的同步块内完成并 drop，之后才进入异步入库——保证命令 future 满足 `Send`。
#[tauri::command]
pub async fn read_clipboard(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    app_icon_store: State<'_, AppIconStore>,
    registry: State<'_, AppsRegistry>,
) -> Result<Option<ReadClipboardResult>> {
    // 先在同步段抓前台应用 + 读取剪贴板。
    // 注意：手动「重新读取」时前台应用就是 KlipKit 自己，不像 OS 监听场景能拿到原应用——
    // 这里仍保留探测：若用户在外部应用复制后立刻命令式触发，多少能捕获到正确来源；
    // 命中我们自己也无害（apps 表只是多记一条「KlipKit」）。
    let (item_opt, source) = {
        let source = detect_frontmost();
        let reader = ClipboardReader::new()?;
        let settings = app.state::<SettingsStore>().snapshot();
        let payload = reader.read_with_capture(&settings.clipboard.capture)?;
        let item = match payload {
            Some(payload) => build_item_with_settings(
                &store,
                &payload,
                &settings.clipboard.capture,
                &settings.clipboard.sensitive,
                settings.clipboard.content.copy_plain,
            )?,
            None => None,
        };
        (item, source)
        // reader 在此 drop，!Send 句柄不跨下方 await。
    };

    let Some(mut item) = item_opt else {
        return Ok(None);
    };

    let source_app = source.map(|src| materialize_source(&app_icon_store, Some(&registry), src));
    if let Some(src) = &source_app {
        item.source_app_id = Some(src.id.clone());
    }

    let pool = db.pool().await;
    let result = persist_and_notify(&app, &pool, &item, source_app.as_ref()).await?;
    Ok(Some(ReadClipboardResult {
        item,
        deduplicated: result.deduplicated,
        captured: true,
    }))
}

/// 把入库的图片文件名解析为磁盘绝对路径，供前端预览取图。
/// `thumbnail = true` 取缩略图，否则取原图。
///
/// 缩略图按需生成：不存在时在 `spawn_blocking` 里从原图解码 + 缩放 + 编码后落盘，再返回路径。
/// 解码/编码是 CPU 阻塞活，放到阻塞线程池避免占用 async worker；且「返回时文件已确保存在」，
/// 前端拿到路径即可安全 `convertFileSrc` 加载，不会撞到半成品文件。
///
/// `file_name` 来自前端（即记录的 `content`），是唯一的外部输入，需防路径穿越：
/// 仅允许「单层、纯 `<hash>.png` 形态」的文件名，含分隔符 / `..` / 子目录一律拒绝。
#[tauri::command]
pub async fn get_clipboard_image_path(
    store: State<'_, ImageStore>,
    file_name: String,
    thumbnail: bool,
) -> Result<String> {
    validate_image_file_name(&file_name)?;

    let path = if thumbnail {
        let store = store.inner().clone();
        tauri::async_runtime::spawn_blocking(move || store.ensure_thumbnail(&file_name))
            .await
            .map_err(|err| AppError::Clipboard(format!("thumbnail task join failed: {err}")))??
    } else {
        store.origin_path(&file_name)
    };

    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::Clipboard("image path is not valid utf-8".to_owned()))
}

/// 把 `clipboard_apps.icon_file`（形如 `<hash>.png`）解析为磁盘绝对路径，
/// 供前端用 `convertFileSrc` 渲染。文件名复用图片同款防穿越校验。
#[tauri::command]
pub async fn get_clipboard_app_icon_path(
    store: State<'_, AppIconStore>,
    file_name: String,
) -> Result<String> {
    validate_image_file_name(&file_name)?;
    store
        .icon_path(&file_name)
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::Clipboard("app icon path is not valid utf-8".to_owned()))
}

/// 将图片历史记录另存为本地 PNG 文件。
///
/// 保存对话框默认打开系统下载目录，用户可在对话框中自由选择最终位置。
#[tauri::command]
pub async fn save_clipboard_image_to_file(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
) -> Result<Option<String>> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;

    if item.kind != ClipboardKind::Image {
        return Err(AppError::Clipboard(
            "selected item is not an image".to_owned(),
        ));
    }

    validate_image_file_name(&item.content)?;

    let source = store.origin_path(&item.content);
    if !source.is_file() {
        return Err(AppError::Clipboard("image file does not exist".to_owned()));
    }

    let _auto_hide_guard = ClipboardAutoHideSuspendGuard::new();
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("PNG", &["png"])
        .set_can_create_directories(true)
        .set_file_name(default_saved_image_file_name(&item))
        .set_title(crate::i18n::clipboard_menu::label(
            crate::i18n::current_language(&app),
            crate::i18n::clipboard_menu::Key::SaveImage,
        ));

    if let Some(initial_dir) = resolve_export_initial_dir(&app) {
        dialog = dialog.set_directory(initial_dir);
    }

    let Some(target_path) = dialog.blocking_save_file() else {
        return Ok(None);
    };

    let target = target_path
        .into_path()
        .map_err(|err| AppError::Clipboard(format!("save path is invalid: {err}")))?;
    let source_for_copy = source.clone();
    let target_for_copy = target.clone();

    tauri::async_runtime::spawn_blocking(move || std::fs::copy(source_for_copy, target_for_copy))
        .await
        .map_err(|err| AppError::Clipboard(format!("save image task join failed: {err}")))?
        .map_err(|err| AppError::Clipboard(format!("save image failed: {err}")))?;

    if let Some(parent) = target.parent() {
        remember_export_parent_dir(&app, parent);
        register_exported_dir(parent);
    }

    target
        .to_str()
        .map(str::to_owned)
        .map(Some)
        .ok_or_else(|| AppError::Clipboard("save path is not valid utf-8".to_owned()))
}

/// `get_file_icon_path` 的返回：icon 绝对路径 + 文件当前是否存在于磁盘。
/// 前端据 `exists = false` 给已删除的文件显示弱化样式 / 提示。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIconResult {
    /// icon 文件磁盘绝对路径；抽取失败 / 路径已删除且未缓存时为 `None`。
    pub icon_path: Option<String>,
    /// 当前路径是否仍存在于磁盘。
    pub exists: bool,
}

/// 偏好页来源应用列表项：在 DB 模型基础上补齐前端可直接渲染的 icon 绝对路径。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardAppView {
    pub id: String,
    pub name: String,
    pub icon_file: Option<String>,
    pub icon_path: Option<String>,
    pub platform: Platform,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const PREVIEW_FILE_ENTRY_LIMIT: usize = 64;

/// 预览窗口专用 payload：只暴露 Content Viewer 渲染所需的归一化字段。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPreviewPayload {
    pub id: String,
    pub kind: ClipboardKind,
    pub sub_kind: Option<ClipboardSubKind>,
    pub updated_at: DateTime<Utc>,
    /// 预览窗口展示用纯文本。HTML / RTF 条目返回 `search_text`，不返回富文本源。
    pub text: Option<String>,
    pub image_path: Option<String>,
    pub image_width: Option<i64>,
    pub image_height: Option<i64>,
    pub size: Option<i64>,
    pub is_sensitive: bool,
    pub image_exists: bool,
    pub files: Vec<ClipboardPreviewFileEntry>,
    pub total_files: usize,
}

/// 预览窗口里的单个文件条目，比列表卡片保留更多文件并带上 size。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPreviewFileEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub is_image: bool,
    pub exists: bool,
    pub size: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_path: Option<String>,
}

/// 获取文件类型 icon 的磁盘绝对路径，供前端 FilesCard 渲染。
///
/// 懒加载：缓存 miss 时，若路径存在则抽取 icon 并缓存；路径已删除则 `iconPath = None`（前端显示弱化态）。
/// `file_types` 来自 `clipboard_items.file_types`（如 "d,f,f"），`index` 为路径在列表中的索引（0-based）。
#[tauri::command]
pub async fn get_file_icon_path(
    db: State<'_, DatabaseState>,
    file_icon_store: State<'_, FileIconStore>,
    path: String,
    file_types: Option<String>,
    index: usize,
) -> Result<FileIconResult> {
    let pool = db.pool().await;
    let (icon_path, exists) =
        resolve_file_icon_path(&pool, &file_icon_store, &path, file_types.as_deref(), index)
            .await?;

    Ok(FileIconResult { icon_path, exists })
}

/// 读取单条剪贴板记录的完整预览 payload。
///
/// 列表查询会裁剪 text content；预览必须走完整记录，再按 Content Viewer 的三类视图归一化。
#[tauri::command]
pub async fn get_clipboard_preview_payload(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    image_store: State<'_, ImageStore>,
    file_icon_store: State<'_, FileIconStore>,
    item_id: String,
) -> Result<Option<ClipboardPreviewPayload>> {
    let pool = db.pool().await;
    let Some(item) = find_item_by_id(&pool, &item_id).await? else {
        return Ok(None);
    };

    let redact_sensitive = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .sensitive
        .redact_secrets;
    let payload = build_clipboard_preview_payload(
        &pool,
        &image_store,
        &file_icon_store,
        item,
        redact_sensitive,
    )
    .await?;
    Ok(Some(payload))
}

/// 播放一次复制成功提示音，用于偏好设置页试听。
#[tauri::command]
pub async fn play_copy_sound() {
    crate::clipboard::play_copy_sound();
}

/// 把指定历史记录写回系统剪贴板（不触发模拟粘贴）。
/// `plain = true` 强制纯文本，剥离 HTML/RTF。
///
/// `ClipboardContext` 是 `!Send`，写回逻辑在 `clipboard::write_to_clipboard` 内同步完成，
/// 之后无 await，命令 future 仍满足 `Send`。
#[tauri::command]
pub async fn write_to_clipboard(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    id: String,
    plain: bool,
) -> Result<()> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;

    let settings = app.state::<SettingsStore>().snapshot();
    let write_plain =
        should_write_plain_for_copy(plain, item.kind, settings.clipboard.content.copy_plain);
    let hide_after_copy = settings.clipboard.content.copy_then_hide_window;

    crate::clipboard::write_to_clipboard(&store, guard.inner().as_ref(), &item, write_plain)?;
    mark_item_reused_if_enabled(&app, &pool, &id, item.kind).await?;

    if hide_after_copy {
        hide_clipboard_window_after_copy(&app);
    }

    Ok(())
}

/// 「点击列表项 → 自动粘贴」的组合命令：写回剪贴板 + 隐藏剪贴板窗口 + 触发系统级粘贴。
///
/// 窗口已是非激活面板（macOS NSPanel `nonactivating_panel` / Windows `focusable=false`），
/// show 时不会把前台 App 推走，前台焦点始终在用户原窗口。
/// macOS 上 panel 会成为 key window，CGEvent ⌘V 若不先 hide 会被 panel 自己吞掉，
/// hide 后插入 50ms 让 panel 真正 order_out（hide_window 是 run_on_main_thread 异步派发，
/// 右键菜单触发时主线程仍在处理菜单关闭，不等会出现 ⌘V 早于 hide 完成的竞态）。
#[tauri::command]
pub async fn paste_clipboard_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    id: String,
    plain: bool,
) -> Result<()> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;

    let settings = app.state::<SettingsStore>().snapshot();
    let write_plain = should_write_plain_for_paste(
        plain,
        item.kind,
        settings.clipboard.content.paste_plain,
        settings.clipboard.content.paste_files_as_path,
    );

    crate::clipboard::write_to_clipboard(&store, guard.inner().as_ref(), &item, write_plain)?;
    mark_item_reused_if_enabled(&app, &pool, &id, item.kind).await?;

    if window::is_clipboard_window_pinned() {
        // 固定时窗口保持可见：macOS 上 panel 仍是 key window 会吞掉 ⌘V，需先 resign key
        // 让键焦点回到前台 App 的窗口；Windows 剪贴板窗口 focusable=false，无需处理。
        #[cfg(target_os = "macos")]
        if let Err(err) = window::macos::resign_clipboard_panel_key(&app) {
            log::warn!("resign clipboard panel key before paste failed: {err:?}");
        }
    } else if let Err(err) = window::hide_window(&app, CLIPBOARD_WINDOW_LABEL) {
        log::warn!("hide clipboard window before paste failed: {err:?}");
    }

    // hide / resign 都是 run_on_main_thread 异步派发；不等一拍，simulate_paste 的 ⌘V
    // 会赶在 panel 真正 order_out / 让出 key 前命中 panel 自己（webview 吞掉）。
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    crate::keystroke::simulate_paste()?;

    // 固定窗口下粘贴完把 key 拿回来，让用户继续用键盘 / 列表操作；
    // 再等一拍让 ⌘V 事件被目标 App 消费完，避免 make_key 抢回焦点把按键吞回 panel。
    if window::is_clipboard_window_pinned() {
        #[cfg(target_os = "macos")]
        {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            if let Err(err) = window::macos::make_clipboard_panel_key(&app) {
                log::warn!("restore clipboard panel key after paste failed: {err:?}");
            }
        }
    }

    Ok(())
}

/// 计算复制写回是否强制走纯文本；默认复制纯文本只作用于文本记录。
fn should_write_plain_for_copy(force_plain: bool, kind: ClipboardKind, copy_plain: bool) -> bool {
    force_plain || kind == ClipboardKind::Text && copy_plain
}

/// 计算粘贴写回是否强制走纯文本；文本去格式与文件路径粘贴分别由各自设置控制。
fn should_write_plain_for_paste(
    force_plain: bool,
    kind: ClipboardKind,
    paste_plain: bool,
    paste_files_as_path: bool,
) -> bool {
    force_plain
        || kind == ClipboardKind::Text && paste_plain
        || kind == ClipboardKind::Files && paste_files_as_path
}

/// 按设置决定是否把复制 / 粘贴历史记录计为一次复用。
async fn mark_item_reused_if_enabled(
    app: &AppHandle,
    pool: &SqlitePool,
    id: &str,
    kind: ClipboardKind,
) -> Result<()> {
    let settings = app.state::<SettingsStore>().snapshot();
    if !settings.clipboard.content.update_on_reuse {
        return Ok(());
    }

    increment_item_use_count(pool, id).await?;
    if let Err(err) = app.emit(
        CLIPBOARD_UPDATED_EVENT,
        serde_json::json!({
            "id": id,
            "kind": kind,
            "deduplicated": true,
        }),
    ) {
        log::warn!("emit {CLIPBOARD_UPDATED_EVENT} after item reuse failed: {err}");
    }

    Ok(())
}

/// 从历史复制后按设置隐藏剪贴板窗口；固定状态下尊重用户显式 pin。
fn hide_clipboard_window_after_copy(app: &AppHandle) {
    if window::is_clipboard_window_pinned() {
        return;
    }

    if let Err(err) = window::hide_window(app, CLIPBOARD_WINDOW_LABEL) {
        log::warn!("hide clipboard window after copy failed: {err:?}");
    }
}

/// 列表查询命令（薄封装）：参数缺省时走 Rust 端默认（limit=20, offset=0, updatedAtDesc）；
/// `keyword` 非空时由 `query_items` 内部自动委派 FTS5。
/// 返回 [`ClipboardItemPage`]：顶页项 + 同过滤下的总数 + `hasMore`，
/// 供前端一次 IPC 同时拿到「列表 / Footer 总数 / 是否还有下一页」。
/// 顺带把 `source_app_icon_file` 解析为绝对路径写到 `source_app_icon_path`，
/// 前端无需再拉 `get_clipboard_app_icon_path`。
#[tauri::command]
pub async fn list_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    image_store: State<'_, ImageStore>,
    app_icon_store: State<'_, AppIconStore>,
    file_icon_store: State<'_, FileIconStore>,
    query: Option<ClipboardItemQuery>,
) -> Result<ClipboardItemPage> {
    let pool = db.pool().await;
    let q = query.unwrap_or_default();
    let (mut items, total) = crate::db::items::query_items_page(&pool, &q).await?;
    let now = Local::now();
    let settings = app.state::<SettingsStore>().snapshot();
    let file_entry_limit = settings.clipboard.display.file_entry_limit();
    let redact_sensitive = settings.clipboard.sensitive.redact_secrets;
    for item in &mut items {
        attach_image_thumbnail_path(&image_store, item).await?;
        attach_source_app_icon_path(&app_icon_store, item);
        attach_file_entries(&pool, &file_icon_store, item, file_entry_limit).await?;
        attach_color_preview(item);
        attach_display_created_at(item, &now);
        redact_sensitive_list_item(item, redact_sensitive);
        item.available_actions = compute_available_actions(item);
    }
    let has_more = q.offset + (items.len() as i64) < total;
    Ok(ClipboardItemPage {
        list: items,
        total,
        has_more,
    })
}

/// 单条查询命令：监听到 `clipboard://updated` 后前端按 id 拉单条，
/// 避免事件驱动刷新时整页 refetch。不存在返回 `None`，前端按需降级。
///
/// 这里故意走列表视图（text 类型 content 置空）保持与列表查询同款裁剪；
/// 需要完整 content 的写回/预览走各自专用命令。
#[tauri::command]
pub async fn get_clipboard_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    image_store: State<'_, ImageStore>,
    app_icon_store: State<'_, AppIconStore>,
    file_icon_store: State<'_, FileIconStore>,
    id: String,
) -> Result<Option<ClipboardItem>> {
    let pool = db.pool().await;
    let mut item = find_item_for_list_by_id(&pool, &id).await?;
    if let Some(item) = item.as_mut() {
        let settings = app.state::<SettingsStore>().snapshot();
        let file_entry_limit = settings.clipboard.display.file_entry_limit();
        let redact_sensitive = settings.clipboard.sensitive.redact_secrets;
        attach_image_thumbnail_path(&image_store, item).await?;
        attach_source_app_icon_path(&app_icon_store, item);
        attach_file_entries(&pool, &file_icon_store, item, file_entry_limit).await?;
        attach_color_preview(item);
        attach_display_created_at(item, &Local::now());
        redact_sensitive_list_item(item, redact_sensitive);
        item.available_actions = compute_available_actions(item);
    }
    Ok(item)
}

/// 为 image 条目补齐缩略图绝对路径，前端可直接渲染。
/// 历史脏数据（非 `<hash>.png`）或缩略图生成失败时降级为 `None`，不影响列表返回。
async fn attach_image_thumbnail_path(store: &ImageStore, item: &mut ClipboardItem) -> Result<()> {
    if item.kind != ClipboardKind::Image {
        return Ok(());
    }

    if validate_image_file_name(&item.content).is_err() {
        item.image_thumbnail_path = None;
        return Ok(());
    }

    let file_name = item.content.clone();
    let thumb_path = store.thumbnail_path(&file_name);
    let thumb_exists = thumb_path.exists();

    let immediate_path = if thumb_exists {
        thumb_path
    } else {
        store.origin_path(&file_name)
    };

    item.image_thumbnail_path = immediate_path.to_str().map(str::to_owned);

    // 缩略图不存在时后台异步预热，避免把大图缩放阻塞在列表/单条查询的返回路径上。
    if !thumb_exists {
        let store = store.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(err) = store.ensure_thumbnail(&file_name) {
                log::warn!("ensure image thumbnail failed for {:?}: {err}", file_name);
            }
        });
    }

    Ok(())
}

/// 把 `clipboard_apps.icon_file` 解析为磁盘绝对路径写回 [`ClipboardItem::source_app_icon_path`]，
/// utf-8 转换失败时直接置 `None`（前端可降级到首字母占位）。
fn attach_source_app_icon_path(store: &AppIconStore, item: &mut ClipboardItem) {
    item.source_app_icon_path = item
        .source_app_icon_file
        .as_deref()
        .and_then(|name| store.icon_path(name).to_str().map(str::to_owned));
}

/// 把来源应用 DB 模型转换为偏好页列表可直接渲染的视图模型。
fn build_clipboard_app_view(store: &AppIconStore, app: ClipboardApp) -> ClipboardAppView {
    let icon_path = app
        .icon_file
        .as_deref()
        .and_then(|name| store.icon_path(name).to_str().map(str::to_owned));

    ClipboardAppView {
        id: app.id,
        name: app.name,
        icon_file: app.icon_file,
        icon_path,
        platform: app.platform,
        created_at: app.created_at,
        updated_at: app.updated_at,
    }
}

/// 仅当 `sub_kind = Color` 时，把 `summary`（或 `content` 兜底）规范化为可信 CSS 颜色串
/// 写入 `color_preview`，前端无需再自行校验即可塞 `style.background`。
fn attach_color_preview(item: &mut ClipboardItem) {
    if item.sub_kind != Some(ClipboardSubKind::Color) {
        return;
    }

    let source = item.summary.as_deref().unwrap_or(&item.content);
    item.color_preview = sanitize_css_color(source);
}

/// 按当前设置对敏感文本列表项返回脱敏摘要，避免前端列表暴露完整凭据。
fn redact_sensitive_list_item(item: &mut ClipboardItem, redact_sensitive: bool) {
    if !redact_sensitive || !item.is_sensitive || item.kind != ClipboardKind::Text {
        return;
    }

    if let Some(summary) = item.summary.as_mut() {
        *summary = mask_sensitive_text(summary);
    }
    item.color_preview = None;
}

/// 生成敏感文本遮罩：每行保留头尾少量字符，中间以星号替换。
fn mask_sensitive_text(text: &str) -> String {
    text.split('\n')
        .map(mask_sensitive_line)
        .collect::<Vec<_>>()
        .join("\n")
}

/// 遮罩单行敏感文本；短文本全量替换，长文本保留前后 4 个字符。
fn mask_sensitive_line(line: &str) -> String {
    const VISIBLE_EDGE_CHARS: usize = 4;
    const MAX_MASK_CHARS: usize = 8;

    let chars: Vec<char> = line.chars().collect();
    let len = chars.len();
    if len == 0 {
        return String::new();
    }
    if len <= VISIBLE_EDGE_CHARS * 2 {
        return "*".repeat(len);
    }

    let head = chars[..VISIBLE_EDGE_CHARS].iter().collect::<String>();
    let tail = chars[len - VISIBLE_EDGE_CHARS..].iter().collect::<String>();
    let mask_len = (len - VISIBLE_EDGE_CHARS * 2).min(MAX_MASK_CHARS);

    [head, "*".repeat(mask_len), tail].concat()
}

/// 返回预览 payload 的文本子类型；脱敏展示时敏感内容强制按纯文本展示。
fn preview_sub_kind(item: &ClipboardItem, redact_sensitive: bool) -> Option<ClipboardSubKind> {
    if redact_sensitive && item.is_sensitive && item.kind == ClipboardKind::Text {
        return None;
    }

    item.sub_kind
}

/// 返回预览窗口展示用文本；HTML / RTF 使用 OS 提供的纯文本表示，避免前端渲染富文本源。
fn preview_text(item: &ClipboardItem, redact_sensitive: bool) -> String {
    let source = match item.sub_kind {
        Some(ClipboardSubKind::Html | ClipboardSubKind::Rtf) => {
            item.search_text.as_deref().unwrap_or(&item.content)
        }
        _ => &item.content,
    };

    if redact_sensitive && item.is_sensitive {
        return mask_sensitive_text(source);
    }

    source.to_owned()
}

/// 把 `created_at`（UTC）按本地时区做三档展示格式化：
/// 今天 → `HH:mm:ss`，今年内 → `MM-DD HH:mm`，跨年 → `YYYY-MM-DD HH:mm`。
/// `now` 由调用方在批处理外取一次，避免列表内逐条 syscall。
fn attach_display_created_at(item: &mut ClipboardItem, now: &chrono::DateTime<Local>) {
    item.display_created_at = format_display_timestamp(item.created_at, now);
}

fn format_display_timestamp(ts: DateTime<Utc>, now: &chrono::DateTime<Local>) -> String {
    let local = ts.with_timezone(&Local);
    let today = now.date_naive() == local.date_naive();
    let same_year = now.year() == local.year();

    if today {
        local.format("%H:%M").to_string()
    } else if same_year {
        local.format("%m-%d %H:%M").to_string()
    } else {
        local.format("%Y-%m-%d %H:%M").to_string()
    }
}

/// 按 `kind` / `sub_kind` 计算右键菜单可用动作，按建议展示顺序返回。
/// 前端只负责把每个动作映射成 `MenuItemOptions`（文案 + 快捷键），
/// 不再自行判定「能否打开链接 / 是否文件可揭示」等业务规则。
fn compute_available_actions(item: &ClipboardItem) -> Vec<ClipboardAction> {
    let mut actions = Vec::with_capacity(10);

    actions.push(ClipboardAction::Paste);

    match item.kind {
        ClipboardKind::Text => actions.push(ClipboardAction::PasteAsPlainText),
        ClipboardKind::Files => actions.push(ClipboardAction::PasteAsPath),
        ClipboardKind::Image => {}
    }

    actions.push(ClipboardAction::Copy);
    if item.kind == ClipboardKind::Text && !item.is_sensitive {
        actions.push(ClipboardAction::EditText);
        actions.push(ClipboardAction::TransformText);
        actions.push(ClipboardAction::ShowQrCode);
    }
    let is_viewable_image = item.kind == ClipboardKind::Image
        || item.files_preview_kind == Some(FilesPreviewKind::ImagePreview);
    if is_viewable_image {
        actions.push(ClipboardAction::ViewImage);
        #[cfg(target_os = "windows")]
        actions.push(ClipboardAction::OcrImage);
        actions.push(ClipboardAction::DecodeQr);
    }
    if item.kind == ClipboardKind::Image {
        actions.push(ClipboardAction::SaveImage);
    }

    match item.sub_kind {
        Some(ClipboardSubKind::Url) => actions.push(ClipboardAction::OpenLink),
        Some(ClipboardSubKind::Email) => actions.push(ClipboardAction::SendEmail),
        _ => {}
    }

    let can_reveal =
        item.kind == ClipboardKind::Files || item.sub_kind == Some(ClipboardSubKind::Path);
    if can_reveal {
        #[cfg(target_os = "macos")]
        actions.push(ClipboardAction::RevealInFinder);
        #[cfg(target_os = "windows")]
        actions.push(ClipboardAction::RevealInExplorer);
    }

    actions.push(ClipboardAction::ToggleFavorite);
    actions.push(ClipboardAction::TogglePinned);
    actions.push(ClipboardAction::EditNote);
    actions.push(ClipboardAction::Delete);

    actions
}

/// 生成图片另存为对话框默认文件名。
fn default_saved_image_file_name(item: &ClipboardItem) -> String {
    let local = item.created_at.with_timezone(&Local);

    format!("KlipKit-image-{}.png", local.format("%Y%m%d-%H%M%S"))
}

/// 保存文件对话框会短暂转移焦点；期间暂停剪贴板窗口失焦/外部点击自动隐藏。
struct ClipboardAutoHideSuspendGuard;

impl ClipboardAutoHideSuspendGuard {
    fn new() -> Self {
        window::set_clipboard_window_auto_hide_suspended(true);

        Self
    }
}

impl Drop for ClipboardAutoHideSuspendGuard {
    fn drop(&mut self) {
        window::set_clipboard_window_auto_hide_suspended(false);
    }
}

/// 为 files 条目按设置组装前若干项 [`FileEntry`]：
/// 路径 / 文件名 / 目录标记 / 图片标记 / icon 绝对路径，前端直接渲染。
/// 非 files 条目或无路径时保持 `file_entries = None`。
async fn attach_file_entries(
    pool: &SqlitePool,
    store: &FileIconStore,
    item: &mut ClipboardItem,
    limit: usize,
) -> Result<()> {
    if item.kind != ClipboardKind::Files {
        return Ok(());
    }

    let paths: Vec<&str> = item
        .content
        .split('\n')
        .filter(|p| !p.is_empty())
        .take(limit)
        .collect();
    if paths.is_empty() {
        return Ok(());
    }

    let types: Vec<&str> = item
        .file_types
        .as_deref()
        .unwrap_or("")
        .split(',')
        .collect();

    let mut entries = Vec::with_capacity(paths.len());
    for (index, path) in paths.iter().enumerate() {
        let (icon_path, exists) =
            resolve_file_icon_path(pool, store, path, item.file_types.as_deref(), index).await?;
        let is_dir = types.get(index).copied() == Some("d");
        let name = std::path::Path::new(path)
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| (*path).to_owned());
        let is_image = !is_dir && is_image_path(path);

        entries.push(FileEntry {
            path: (*path).to_owned(),
            name,
            is_dir,
            is_image,
            exists,
            icon_path,
        });
    }

    item.file_entries = Some(entries);
    item.files_preview_kind = Some(match item.file_entries.as_deref() {
        Some([only]) if only.is_image && only.exists => {
            crate::db::models::FilesPreviewKind::ImagePreview
        }
        _ => crate::db::models::FilesPreviewKind::List,
    });
    Ok(())
}

/// 将完整 `ClipboardItem` 转为预览窗口的轻量数据模型。
async fn build_clipboard_preview_payload(
    pool: &SqlitePool,
    image_store: &ImageStore,
    file_icon_store: &FileIconStore,
    item: ClipboardItem,
    redact_sensitive: bool,
) -> Result<ClipboardPreviewPayload> {
    let mut text = None;
    let mut image_path = None;
    let mut image_exists = false;
    let mut files = Vec::new();
    let mut total_files = 0;

    match item.kind {
        ClipboardKind::Text => {
            text = Some(preview_text(&item, redact_sensitive));
        }
        ClipboardKind::Image => {
            validate_image_file_name(&item.content)?;
            let path = image_store.origin_path(&item.content);
            image_exists = path.exists();
            image_path = Some(path_to_string(&path, "image path")?);
        }
        ClipboardKind::Files => {
            total_files = count_file_paths(&item.content);
            files = build_preview_file_entries(pool, file_icon_store, &item).await?;
        }
    }
    let preview_sub_kind = preview_sub_kind(&item, redact_sensitive);

    Ok(ClipboardPreviewPayload {
        id: item.id,
        kind: item.kind,
        sub_kind: preview_sub_kind,
        updated_at: item.updated_at,
        text,
        image_path,
        image_width: item.width,
        image_height: item.height,
        size: item.size,
        is_sensitive: item.is_sensitive,
        image_exists,
        files,
        total_files,
    })
}

/// 解析 files 类型记录中的路径列表，最多返回前 64 项以控制 IPC 与 icon 抽取成本。
async fn build_preview_file_entries(
    pool: &SqlitePool,
    store: &FileIconStore,
    item: &ClipboardItem,
) -> Result<Vec<ClipboardPreviewFileEntry>> {
    let paths: Vec<&str> = item
        .content
        .split('\n')
        .filter(|path| !path.is_empty())
        .take(PREVIEW_FILE_ENTRY_LIMIT)
        .collect();

    let mut entries = Vec::with_capacity(paths.len());
    for (index, path) in paths.iter().enumerate() {
        let (icon_path, exists) =
            resolve_file_icon_path(pool, store, path, item.file_types.as_deref(), index).await?;
        let path_obj = Path::new(path);
        let is_dir = resolve_preview_file_is_dir(path_obj, item.file_types.as_deref(), index);
        let is_image = !is_dir && is_image_path(path);
        let size = resolve_preview_file_size(path_obj, is_dir);
        let name = path_obj
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| (*path).to_owned());

        entries.push(ClipboardPreviewFileEntry {
            path: (*path).to_owned(),
            name,
            is_dir,
            is_image,
            exists,
            size,
            icon_path,
        });
    }

    Ok(entries)
}

/// 统计 files payload 中的有效路径数量。
fn count_file_paths(content: &str) -> usize {
    content.split('\n').filter(|path| !path.is_empty()).count()
}

/// 解析文件是否为目录：存在时信任实时 metadata，缺失时回退到入库时保存的 file_types。
fn resolve_preview_file_is_dir(path: &Path, file_types: Option<&str>, index: usize) -> bool {
    if let Ok(metadata) = path.metadata() {
        return metadata.is_dir();
    }

    file_types
        .and_then(|types| types.split(',').nth(index))
        .map(|file_type| file_type == "d")
        .unwrap_or(false)
}

/// 解析普通文件大小；目录或缺失路径不显示 size。
fn resolve_preview_file_size(path: &Path, is_dir: bool) -> Option<i64> {
    if is_dir {
        return None;
    }

    path.metadata().ok().map(|metadata| metadata.len() as i64)
}

/// 将本地路径转为 UTF-8 字符串，失败时返回面向用户的 clipboard 错误。
fn path_to_string(path: &Path, label: &str) -> Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::Clipboard(format!("{label} is not valid utf-8")))
}

/// 与前端 `utils/is.ts` 的 `isImage` 同义：按扩展名（大小写不敏感）判断常见图片格式。
fn is_image_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return false;
    };

    matches!(
        ext.to_ascii_lowercase().as_str(),
        "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "avif"
            | "gif"
            | "svg"
            | "bmp"
            | "ico"
            | "tif"
            | "tiff"
            | "heic"
            | "apng"
    )
}

/// 解析文件 icon 路径：优先命中缓存，未命中时在路径存在的前提下抽取并落盘缓存。
/// 返回 `(icon_path, exists)`，其中 `icon_path` 可能为 `None`（抽取失败或已删除且无缓存）。
async fn resolve_file_icon_path(
    pool: &SqlitePool,
    file_icon_store: &FileIconStore,
    path: &str,
    file_types: Option<&str>,
    index: usize,
) -> Result<(Option<String>, bool)> {
    let path_obj = Path::new(path);
    let exists = path_obj.exists();
    let platform = if cfg!(target_os = "macos") {
        Platform::Macos
    } else {
        Platform::Windows
    };

    let is_directory = file_types
        .and_then(|types| types.split(',').nth(index))
        .map(|t| t == "d");

    let cache_key = if is_directory == Some(true) {
        crate::clipboard::DIR_CACHE_KEY.to_string()
    } else {
        // 路径存在时实时判断（覆盖入库后类型变化的情况）；已删除时按扩展名推断。
        crate::clipboard::get_icon_cache_key(path_obj)
    };

    // DB 命中后还要确认 icon 文件仍在磁盘上：用户清缓存 / 手动删 file-icons 目录后，
    // 表里的 <hash>.png 映射就成了死引用，落到前端 convertFileSrc 会 404。缺了就当 miss 重抽。
    if let Some(icon_file) = crate::db::file_icons::get_icon(pool, &cache_key, platform).await? {
        let icon_path = file_icon_store.icon_path(&icon_file);
        if icon_path.exists() {
            return Ok((icon_path.to_str().map(str::to_owned), exists));
        }
    }

    if !exists {
        return Ok((None, false));
    }

    let path_for_extract = path_obj.to_path_buf();
    let png_bytes = tauri::async_runtime::spawn_blocking(move || {
        crate::clipboard::icon_png(&path_for_extract, None)
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("icon extract task join failed: {err}")))?;

    let Some(png) = png_bytes else {
        return Ok((None, exists));
    };

    let icon_file = file_icon_store.store(&png)?;
    crate::db::file_icons::upsert_icon(pool, &cache_key, platform, &icon_file).await?;

    let icon_path = file_icon_store.icon_path(&icon_file);
    Ok((icon_path.to_str().map(str::to_owned), exists))
}

/// 按 id 列表批量取来源应用——前端渲染卡片时一次性补齐图标/名称。
#[tauri::command]
pub async fn list_clipboard_apps(
    db: State<'_, DatabaseState>,
    ids: Vec<String>,
) -> Result<Vec<crate::db::models::ClipboardApp>> {
    let pool = db.pool().await;
    crate::db::apps::list_apps_by_ids(&pool, &ids).await
}

/// 列出已有剪贴板记录实际引用过的来源应用，供主列表来源筛选使用。
#[tauri::command]
pub async fn list_clipboard_source_apps(
    app_icon_store: State<'_, AppIconStore>,
    db: State<'_, DatabaseState>,
) -> Result<Vec<ClipboardAppView>> {
    let pool = db.pool().await;
    let apps = crate::db::apps::list_referenced_apps(&pool).await?;

    Ok(apps
        .into_iter()
        .map(|app| build_clipboard_app_view(&app_icon_store, app))
        .collect())
}

/// 列出可过滤应用：DB 已知应用加上本次运行中枚举到的临时应用。
#[tauri::command]
pub async fn list_all_apps(
    app_icon_store: State<'_, AppIconStore>,
    db: State<'_, DatabaseState>,
    registry: State<'_, AppsRegistry>,
) -> Result<Vec<ClipboardAppView>> {
    let pool = db.pool().await;
    let running_apps = refresh_running_apps(registry.inner().clone()).await?;
    let known_apps = crate::db::apps::list_all_apps(&pool).await?;
    let mut apps = merge_clipboard_apps(known_apps, running_apps);

    sort_clipboard_apps(&mut apps);
    Ok(apps
        .into_iter()
        .map(|app| build_clipboard_app_view(&app_icon_store, app))
        .collect())
}

/// 从用户手动选择的应用路径写入来源应用注册表。
#[tauri::command]
pub async fn add_clipboard_app_from_path(
    app_icon_store: State<'_, AppIconStore>,
    registry: State<'_, AppsRegistry>,
    path: String,
) -> Result<ClipboardAppView> {
    let app = add_app_from_path(registry.inner().clone(), path).await?;

    Ok(build_clipboard_app_view(&app_icon_store, app))
}

/// 删除未被历史记录引用的来源应用，通常用于从忽略列表移除手动/默认物化应用。
#[tauri::command]
pub async fn delete_unreferenced_clipboard_apps(
    registry: State<'_, AppsRegistry>,
    ids: Vec<String>,
) -> Result<Vec<String>> {
    delete_unreferenced_apps(registry.inner().clone(), ids).await
}

/// 合并 DB 已知应用与运行中临时应用，同 id 时保留 DB 行。
fn merge_clipboard_apps(
    known_apps: Vec<ClipboardApp>,
    running_apps: Vec<ClipboardApp>,
) -> Vec<ClipboardApp> {
    let mut merged = HashMap::with_capacity(known_apps.len() + running_apps.len());

    for app in running_apps {
        merged.insert(app.id.clone(), app);
    }
    for mut app in known_apps {
        if app.icon_file.is_none() {
            app.icon_file = merged
                .get(&app.id)
                .and_then(|running| running.icon_file.clone());
        }
        merged.insert(app.id.clone(), app);
    }

    merged.into_values().collect()
}

/// 按名称和 id 稳定排序来源应用列表。
fn sort_clipboard_apps(apps: &mut [ClipboardApp]) {
    apps.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
}

/// 归一化分组名称，保证持久化前去除首尾空白并限制长度。
fn normalize_group_name(name: &str) -> Result<String> {
    let normalized = name.trim();
    if normalized.is_empty() {
        return Err(AppError::Clipboard("分组名称不能为空".to_owned()));
    }

    if normalized.chars().count() > MAX_GROUP_NAME_CHARS {
        return Err(AppError::Clipboard("分组名称不能超过 32 个字符".to_owned()));
    }

    Ok(normalized.to_owned())
}

/// 归一化分组图标；空值回退到默认预设图标，自定义 SVG 做基础校验。
fn normalize_group_icon(icon: &str) -> Result<String> {
    let normalized = icon.trim();
    if normalized.is_empty() {
        return Ok(DEFAULT_CLIPBOARD_GROUP_ICON.to_owned());
    }

    if normalized.len() > MAX_GROUP_ICON_BYTES {
        return Err(AppError::Clipboard("SVG 图标不能超过 256 KB".to_owned()));
    }

    if normalized.starts_with("<svg") {
        normalize_group_svg(normalized)?;
    }

    Ok(normalized.to_owned())
}

/// 校验自定义 SVG 图标的基础形态。
fn normalize_group_svg(icon: &str) -> Result<()> {
    let normalized = icon.trim_start();
    if !normalized.starts_with("<svg") {
        return Err(AppError::Clipboard("请选择有效的 SVG 图标".to_owned()));
    }

    let lower = normalized.to_ascii_lowercase();
    if lower.contains("<script") || lower.contains("<foreignobject") {
        return Err(AppError::Clipboard(
            "SVG 图标不能包含脚本或 foreignObject".to_owned(),
        ));
    }

    Ok(())
}

/// 广播自定义分组变更，打开的前端窗口据此刷新分组列表。
fn emit_clipboard_groups_updated(app: &AppHandle) {
    if let Err(err) = app.emit(CLIPBOARD_GROUPS_UPDATED_EVENT, ()) {
        log::warn!("emit clipboard groups updated failed: {err}");
    }
}

/// 列出全部分组（薄封装），供前端构建分组 tab 栏。
/// 按 `sort_order` 升序，同序按 `created_at` 兜底。
#[tauri::command]
pub async fn list_clipboard_groups(db: State<'_, DatabaseState>) -> Result<Vec<ClipboardGroup>> {
    let pool = db.pool().await;
    crate::db::groups::list_groups(&pool).await
}

/// 新建自定义剪贴板分组。
#[tauri::command]
pub async fn create_clipboard_group(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    input: ClipboardGroupInput,
) -> Result<ClipboardGroup> {
    let pool = db.pool().await;
    let name = normalize_group_name(&input.name)?;
    let icon = normalize_group_icon(&input.icon)?;
    let now = Utc::now();
    let group = ClipboardGroup {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        icon,
        is_hidden: input.is_hidden,
        sort_order: crate::db::groups::next_group_sort_order(&pool).await?,
        item_count: 0,
        created_at: now,
        updated_at: now,
    };

    crate::db::groups::insert_group(&pool, &group).await?;
    emit_clipboard_groups_updated(&app);

    Ok(group)
}

/// 更新自定义剪贴板分组名称、图标和显示状态。
#[tauri::command]
pub async fn update_clipboard_group(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
    input: ClipboardGroupInput,
) -> Result<()> {
    let pool = db.pool().await;
    let name = normalize_group_name(&input.name)?;
    let icon = normalize_group_icon(&input.icon)?;

    crate::db::groups::update_group(&pool, &id, &name, &icon, input.is_hidden).await?;
    emit_clipboard_groups_updated(&app);

    Ok(())
}

/// 批量更新自定义剪贴板分组排序和显示状态。
#[tauri::command]
pub async fn update_clipboard_groups_layout(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    input: ClipboardGroupLayoutInput,
) -> Result<()> {
    let pool = db.pool().await;

    crate::db::groups::update_group_layout(&pool, &input.order, &input.visible_ids).await?;
    emit_clipboard_groups_updated(&app);

    Ok(())
}

/// 删除自定义剪贴板分组。
#[tauri::command]
pub async fn delete_clipboard_group(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
) -> Result<()> {
    let pool = db.pool().await;

    crate::db::groups::delete_group(&pool, &id).await?;
    emit_clipboard_groups_updated(&app);

    Ok(())
}

/// 将自定义分组内的图片和文件记录导出到用户选择的本地目录下的同名子文件夹。
#[tauri::command]
pub async fn save_clipboard_group_to_local(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
) -> Result<SaveClipboardGroupResult> {
    let lang = crate::i18n::current_language(&app);
    let pool = db.pool().await;

    let Some(group) = crate::db::groups::find_group_by_id(&pool, &id).await? else {
        return Err(AppError::Clipboard(
            crate::i18n::commands::label(lang, crate::i18n::commands::Key::ClipboardGroupNotFound)
                .to_owned(),
        ));
    };

    let sort = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .content
        .sort;
    let items = crate::db::items::list_group_media_items(&pool, &id, sort).await?;
    if items.is_empty() {
        return Ok(SaveClipboardGroupResult::empty());
    }

    let _auto_hide_guard = ClipboardAutoHideSuspendGuard::new();
    let mut dialog = app
        .dialog()
        .file()
        .set_can_create_directories(true)
        .set_title(crate::i18n::commands::label(
            lang,
            crate::i18n::commands::Key::SaveGroupDialogTitle,
        ));

    if let Some(initial_dir) = resolve_export_initial_dir(&app) {
        dialog = dialog.set_directory(initial_dir);
    }

    let Some(target_dir) = dialog.blocking_pick_folder() else {
        return Ok(SaveClipboardGroupResult::cancelled());
    };

    let target_parent = target_dir
        .into_path()
        .map_err(|err| AppError::Clipboard(format!("save path is invalid: {err}")))?;
    remember_export_parent_dir(&app, &target_parent);

    let group_name = group.name;
    let store_for_export = store.inner().clone();
    let use_note_as_filename = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .content
        .export_use_note_as_filename;

    let summary = tauri::async_runtime::spawn_blocking(move || {
        export_group_media_to_dir_with_options(
            &group_name,
            &items,
            &store_for_export,
            &target_parent,
            use_note_as_filename,
        )
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("save group task join failed: {err}")))??;

    if summary.exported_images == 0 && summary.exported_files == 0 {
        return Err(AppError::Clipboard(
            crate::i18n::commands::label(
                lang,
                crate::i18n::commands::Key::GroupExportSourcesMissing,
            )
            .to_owned(),
        ));
    }

    let exported_dir = summary
        .path
        .as_deref()
        .ok_or_else(|| AppError::Clipboard("export path missing".to_owned()))?;
    register_exported_dir(exported_dir);

    let export_path = exported_dir
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::Clipboard("save path is not valid utf-8".to_owned()))?;

    Ok(SaveClipboardGroupResult {
        status: SaveClipboardGroupStatus::Saved,
        path: Some(export_path),
        exported_images: summary.exported_images,
        exported_files: summary.exported_files,
        skipped_count: summary.skipped_count,
    })
}

/// 将多选勾选记录中的图片和文件导出到用户选择的本地文件夹。
#[tauri::command]
pub async fn save_clipboard_items_to_local(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    ids: Vec<String>,
    sort: Option<ClipboardItemSort>,
) -> Result<SaveClipboardGroupResult> {
    if ids.is_empty() {
        return Ok(SaveClipboardGroupResult::empty());
    }

    let lang = crate::i18n::current_language(&app);
    let pool = db.pool().await;
    let effective_sort = sort.unwrap_or_else(|| {
        app.state::<SettingsStore>()
            .snapshot()
            .clipboard
            .content
            .sort
    });
    let items = list_media_items_by_ids(&pool, &ids, effective_sort).await?;
    if items.is_empty() {
        return Ok(SaveClipboardGroupResult::empty());
    }

    let _auto_hide_guard = ClipboardAutoHideSuspendGuard::new();
    let mut dialog = app
        .dialog()
        .file()
        .set_can_create_directories(true)
        .set_title(crate::i18n::commands::label(
            lang,
            crate::i18n::commands::Key::SaveGroupDialogTitle,
        ));

    if let Some(initial_dir) = resolve_export_initial_dir(&app) {
        dialog = dialog.set_directory(initial_dir);
    }

    let Some(target_dir) = dialog.blocking_pick_folder() else {
        return Ok(SaveClipboardGroupResult::cancelled());
    };

    let target_parent = target_dir
        .into_path()
        .map_err(|err| AppError::Clipboard(format!("save path is invalid: {err}")))?;
    remember_export_parent_dir(&app, &target_parent);

    let folder_name = format!("KlipKit-{}", Local::now().format("%Y%m%d-%H%M%S"));
    let store_for_export = store.inner().clone();
    let use_note_as_filename = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .content
        .export_use_note_as_filename;

    let summary = tauri::async_runtime::spawn_blocking(move || {
        export_group_media_to_dir_with_options(
            &folder_name,
            &items,
            &store_for_export,
            &target_parent,
            use_note_as_filename,
        )
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("save items task join failed: {err}")))??;

    if summary.exported_images == 0 && summary.exported_files == 0 {
        return Err(AppError::Clipboard(
            crate::i18n::commands::label(
                lang,
                crate::i18n::commands::Key::SelectedExportSourcesMissing,
            )
            .to_owned(),
        ));
    }

    let exported_dir = summary
        .path
        .as_deref()
        .ok_or_else(|| AppError::Clipboard("export path missing".to_owned()))?;
    register_exported_dir(exported_dir);

    let export_path = exported_dir
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::Clipboard("save path is not valid utf-8".to_owned()))?;

    Ok(SaveClipboardGroupResult {
        status: SaveClipboardGroupStatus::Saved,
        path: Some(export_path),
        exported_images: summary.exported_images,
        exported_files: summary.exported_files,
        skipped_count: summary.skipped_count,
    })
}

/// 打开本次会话中实际导出过的目录或定位其中的单图文件。
#[tauri::command]
pub async fn open_exported_directory(app: AppHandle, path: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;

    let lang = crate::i18n::current_language(&app);
    let target = Path::new(&path);
    if !is_authorized_export_path(target) {
        return Err(AppError::Clipboard(
            crate::i18n::commands::label(lang, crate::i18n::commands::Key::ExportDirectoryNotFound)
                .to_owned(),
        ));
    }

    if target.is_file() {
        app.opener()
            .reveal_item_in_dir(&path)
            .map_err(|err| AppError::Clipboard(err.to_string()))
    } else {
        app.opener()
            .open_path(&path, None::<&str>)
            .map_err(|err| AppError::Clipboard(err.to_string()))
    }
}

/// 批量将多条剪贴板记录移动到指定自定义分组，或传入空值将其设为未分组；不刷新 `updated_at`。
#[tauri::command]
pub async fn update_clipboard_items_group(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    ids: Vec<String>,
    group_id: Option<String>,
) -> Result<u64> {
    let lang = crate::i18n::current_language(&app);
    let pool = db.pool().await;
    let normalized = normalize_optional_group_id(group_id);
    if let Some(target_id) = normalized.as_deref() {
        if crate::db::groups::find_group_by_id(&pool, target_id)
            .await?
            .is_none()
        {
            return Err(AppError::Clipboard(
                crate::i18n::commands::label(
                    lang,
                    crate::i18n::commands::Key::ClipboardGroupNotFound,
                )
                .to_owned(),
            ));
        }
    }

    let affected = update_items_group(&pool, &ids, normalized.as_deref()).await?;
    if affected > 0 {
        emit_clipboard_groups_updated(&app);
    }
    Ok(affected)
}

/// 批量设置多条剪贴板记录的收藏状态。
#[tauri::command]
pub async fn set_clipboard_items_favorite(
    db: State<'_, DatabaseState>,
    ids: Vec<String>,
    is_favorite: bool,
) -> Result<u64> {
    let pool = db.pool().await;
    set_items_favorite(&pool, &ids, is_favorite).await
}

/// 读取用户通过 Tauri dialog 选择的 SVG 文件内容，供前端作为自定义分组图标保存。
#[tauri::command]
pub async fn import_clipboard_group_svg(path: String) -> Result<String> {
    let path = Path::new(&path);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension != "svg" {
        return Err(AppError::Clipboard("请选择 SVG 文件".to_owned()));
    }

    let bytes = std::fs::read(path)
        .map_err(|err| AppError::Clipboard(format!("无法读取 SVG 文件：{err}")))?;
    if bytes.len() > MAX_GROUP_ICON_BYTES {
        return Err(AppError::Clipboard("SVG 文件不能超过 256 KB".to_owned()));
    }

    let icon = String::from_utf8(bytes)
        .map_err(|_| AppError::Clipboard("SVG 文件必须是 UTF-8 文本".to_owned()))?;
    normalize_group_svg(&icon)?;

    Ok(icon)
}

/// 翻转收藏状态（薄封装）。前端在调用前/后做乐观更新；这里不返回新状态，
/// 失败时前端按需回滚 / 重拉单条。
#[tauri::command]
pub async fn toggle_clipboard_item_favorite(
    db: State<'_, DatabaseState>,
    id: String,
) -> Result<bool> {
    let pool = db.pool().await;
    crate::db::items::toggle_item_favorite(&pool, &id).await
}

/// 翻转置顶状态（薄封装）。不更新 `updated_at`，避免污染最近使用排序。
#[tauri::command]
pub async fn toggle_clipboard_item_pinned(
    db: State<'_, DatabaseState>,
    id: String,
) -> Result<bool> {
    let pool = db.pool().await;
    crate::db::items::toggle_item_pinned(&pool, &id).await
}

/// 轻量查询当前过滤条件下的条目标识与保护状态，供多选全选与跨页范围选择使用。
#[tauri::command]
pub async fn list_clipboard_item_selection_entries(
    db: State<'_, DatabaseState>,
    query: Option<ClipboardItemQuery>,
) -> Result<Vec<ClipboardItemSelectionEntry>> {
    let pool = db.pool().await;
    list_item_selection_entries(&pool, &query.unwrap_or_default()).await
}

/// 删除单条记录（薄封装）。若删的是图片记录，连带删除其落盘文件（原图 + 缩略图）。
async fn purge_images_if_unreferenced(
    pool: &SqlitePool,
    store: &ImageStore,
    candidates: &[String],
) -> Result<()> {
    if candidates.is_empty() {
        return Ok(());
    }
    let orphan_images = unreferenced_image_files(pool, candidates).await?;
    for file_name in &orphan_images {
        if let Err(err) = store.remove(file_name) {
            log::warn!("remove unreferenced image {file_name} failed: {err}");
        }
    }
    Ok(())
}

fn remove_ids_from_paste_stack(app: &AppHandle, stack: &PasteStackState, ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    let before = stack.snapshot();
    if before.items.is_empty() {
        return;
    }
    let mut latest = None;
    for id in ids {
        latest = Some(stack.remove_item(id));
    }
    if let Some(snapshot) = latest {
        if snapshot.count != before.count {
            crate::clipboard::emit_paste_stack_updated(app, &snapshot);
        }
    }
}

/// 软删除单条剪贴板记录（移入回收站，保留图片落盘文件等待 7 天后或手动清空时再清理）。
#[tauri::command]
pub async fn delete_clipboard_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
    id: String,
) -> Result<()> {
    let pool = db.pool().await;
    if soft_delete_item(&pool, &id).await? {
        remove_ids_from_paste_stack(&app, stack.inner(), std::slice::from_ref(&id));
        emit_clipboard_groups_updated(&app);
    }
    Ok(())
}

/// 批量软删除指定 id 列表对应的剪贴板记录（移入回收站）。
#[tauri::command]
pub async fn delete_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
    ids: Vec<String>,
) -> Result<u64> {
    let pool = db.pool().await;
    let moved = soft_delete_items(&pool, &ids).await?;

    if !moved.is_empty() {
        remove_ids_from_paste_stack(&app, stack.inner(), &moved);
        emit_clipboard_groups_updated(&app);
    }

    Ok(moved.len() as u64)
}

/// 从回收站还原指定 id 列表条目并广播列表与分组刷新事件。
#[tauri::command]
pub async fn restore_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    ids: Vec<String>,
) -> Result<Vec<String>> {
    let pool = db.pool().await;
    let restored = restore_deleted_items(&pool, &ids).await?;
    if !restored.is_empty() {
        if let Err(err) = app.emit(
            CLIPBOARD_UPDATED_EVENT,
            serde_json::json!({
                "restored": restored.len(),
            }),
        ) {
            log::warn!("emit {CLIPBOARD_UPDATED_EVENT} after restore failed: {err}");
        }
        emit_clipboard_groups_updated(&app);
    }
    Ok(restored)
}

/// 分页获取回收站条目列表，并解析缩略图路径、脱敏遮罩与删除时间文案。
#[tauri::command]
pub async fn list_trashed_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<TrashedClipboardItemPage> {
    let pool = db.pool().await;
    let redact_sensitive = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .sensitive
        .redact_secrets;
    let (mut list, total) =
        list_trashed_items(&pool, limit.unwrap_or(50), offset.unwrap_or(0)).await?;
    let now = Local::now();

    for item in &mut list {
        item.display_deleted_at = format_display_timestamp(item.deleted_at, &now);
        if redact_sensitive && item.is_sensitive && item.kind == ClipboardKind::Text {
            item.content = mask_sensitive_text(&item.content);
            if let Some(summary) = item.summary.as_mut() {
                *summary = mask_sensitive_text(summary);
            }
        }
        if item.kind == ClipboardKind::Image && validate_image_file_name(&item.content).is_ok() {
            let thumb = store.thumbnail_path(&item.content);
            let chosen = if thumb.exists() {
                thumb
            } else {
                store.origin_path(&item.content)
            };
            item.image_thumbnail_path = chosen.to_str().map(str::to_owned);
        }
    }

    Ok(TrashedClipboardItemPage { list, total })
}

/// 获取回收站中的条目数量，供 UI 徽标展示。
#[tauri::command]
pub async fn count_trashed_clipboard_items(db: State<'_, DatabaseState>) -> Result<i64> {
    let pool = db.pool().await;
    count_trashed_items(&pool).await
}

/// 彻底删除回收站中指定的条目，并在确认无其他引用后删除落盘图片。
#[tauri::command]
pub async fn purge_trashed_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    ids: Vec<String>,
) -> Result<u64> {
    let pool = db.pool().await;
    let outcome = purge_trashed_items(&pool, &ids).await?;
    purge_images_if_unreferenced(&pool, store.inner(), &outcome.image_files).await?;
    if outcome.removed > 0 {
        emit_clipboard_groups_updated(&app);
    }
    Ok(outcome.removed)
}

/// 一键清空回收站内全部条目并清理不再被引用的图片资源。
#[tauri::command]
pub async fn empty_clipboard_trash(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
) -> Result<u64> {
    let pool = db.pool().await;
    let outcome = empty_trash(&pool).await?;
    purge_images_if_unreferenced(&pool, store.inner(), &outcome.image_files).await?;
    if outcome.removed > 0 {
        emit_clipboard_groups_updated(&app);
    }
    Ok(outcome.removed)
}

/// 清空全部活动历史记录，并清理已无引用（包括回收站）的图片资源。完成后广播列表刷新事件。
#[tauri::command]
pub async fn clear_clipboard_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    stack: State<'_, PasteStackState>,
    delete_favorites: bool,
    delete_pinned: bool,
) -> Result<u64> {
    let pool = db.pool().await;
    let outcome = clear_items(&pool, delete_favorites, delete_pinned).await?;
    purge_images_if_unreferenced(&pool, store.inner(), &outcome.image_files).await?;

    let stack_items = stack.snapshot().items;
    if !stack_items.is_empty() {
        let surviving: HashSet<String> =
            list_items_by_ids(&pool, &stack_items, ClipboardItemSort::UpdatedAt)
                .await?
                .into_iter()
                .map(|it| it.id)
                .collect();
        let gone: Vec<String> = stack_items
            .into_iter()
            .filter(|id| !surviving.contains(id))
            .collect();
        remove_ids_from_paste_stack(&app, stack.inner(), &gone);
    }

    if let Err(err) = app.emit(
        CLIPBOARD_UPDATED_EVENT,
        serde_json::json!({
            "cleanup": outcome.removed,
        }),
    ) {
        log::warn!("emit {CLIPBOARD_UPDATED_EVENT} after clear failed: {err}");
    }
    if outcome.removed > 0 {
        emit_clipboard_groups_updated(&app);
    }

    Ok(outcome.removed)
}

/// 更新备注（薄封装）。`note = None` 或空串清空备注；空串归一化为 None，
/// 保证「无备注」在库里只有一种表示（NULL），避免后续筛选/展示判别两套逻辑。
///
/// 备注更新结果：归一化后的备注串（去前后空白；纯空白返回 `None`）+ 是否触发 auto-favorite。
/// 前端用 `note` 直接回填本地镜像，避免「输入 `   ` 时前端镜像非空但 DB 为 NULL」的漂移。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoteResult {
    pub note: Option<String>,
    pub auto_favorited: bool,
}

/// 写入备注；`note` 由 Rust 统一 trim + 空串归一化为 NULL。
/// auto-favorite：写入非空备注时，若 `settings.clipboard.content.autoFavorite` 开启，
/// 顺带把 `is_favorite` 置为 true（已收藏的无变化；清空备注不触发）。
#[tauri::command]
pub async fn update_clipboard_item_note(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
    note: Option<String>,
) -> Result<UpdateNoteResult> {
    let pool = db.pool().await;
    let normalized = note.as_deref().and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    crate::db::items::update_item_note(&pool, &id, normalized).await?;

    let mut auto_favorited = false;
    if normalized.is_some() {
        let auto_favorite = app
            .try_state::<crate::settings::SettingsStore>()
            .map(|s| s.snapshot().clipboard.content.auto_favorite)
            .unwrap_or(false);
        if auto_favorite {
            crate::db::items::mark_item_favorite(&pool, &id).await?;
            auto_favorited = true;
        }
    }
    Ok(UpdateNoteResult {
        note: normalized.map(str::to_owned),
        auto_favorited,
    })
}

fn normalize_optional_group_id(group_id: Option<String>) -> Option<String> {
    group_id.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

/// 更新条目所属分组；传入空值时移出分组（设为未分组）。
#[tauri::command]
pub async fn update_clipboard_item_group(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
    group_id: Option<String>,
) -> Result<()> {
    let lang = crate::i18n::current_language(&app);
    let pool = db.pool().await;
    let normalized = normalize_optional_group_id(group_id);
    if let Some(target_id) = normalized.as_deref() {
        if crate::db::groups::find_group_by_id(&pool, target_id)
            .await?
            .is_none()
        {
            return Err(AppError::Clipboard(
                crate::i18n::commands::label(
                    lang,
                    crate::i18n::commands::Key::ClipboardGroupNotFound,
                )
                .to_owned(),
            ));
        }
    }

    crate::db::items::update_item_group(&pool, &id, normalized.as_deref()).await?;
    emit_clipboard_groups_updated(&app);
    Ok(())
}

/// 打开条目 URL：按 `id` 取完整 `content`，trim 后用系统默认浏览器/邮件 client 打开。
/// `mailto = true` 时自动补 `mailto:` 前缀，供右键菜单「发送邮件」复用。
/// 仅适用于 text 类条目；files 类调用方应改用 `reveal_clipboard_item`。
#[tauri::command]
pub async fn open_clipboard_item_link(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
    mailto: bool,
) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;

    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;

    let value = item.content.trim();
    if value.is_empty() {
        return Ok(());
    }

    let url = if mailto {
        format!("mailto:{value}")
    } else if value.starts_with("www.") {
        format!("https://{value}")
    } else {
        value.to_owned()
    };

    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|err| AppError::Clipboard(err.to_string()))
}

/// 在系统文件管理器中显示条目对应文件：files 类取第一条路径，text 类（subKind=path）按 trim 后的字面量。
#[tauri::command]
pub async fn reveal_clipboard_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    id: String,
) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;

    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;

    let target = if item.kind == ClipboardKind::Files {
        item.content
            .split('\n')
            .find(|s| !s.is_empty())
            .unwrap_or("")
            .to_owned()
    } else {
        item.content.trim().to_owned()
    };

    if target.is_empty() {
        return Ok(());
    }

    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|err| AppError::Clipboard(err.to_string()))
}

/// 独立图片查看器窗口专用数据模型（兼容 `kind = image` 与单图片 `files` 条目）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageViewerPayload {
    pub id: String,
    pub kind: ClipboardKind,
    pub image_path: String,
    pub file_name: String,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub size: Option<i64>,
    pub is_favorite: bool,
    pub is_pinned: bool,
    pub image_exists: bool,
    pub display_created_at: String,
    pub source_app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

fn resolve_viewable_image_path(
    item: &ClipboardItem,
    store: &ImageStore,
) -> Result<(PathBuf, String)> {
    match item.kind {
        ClipboardKind::Image => {
            validate_image_file_name(&item.content)?;
            let path = store.origin_path(&item.content);
            Ok((path, item.content.clone()))
        }
        ClipboardKind::Files => {
            let paths: Vec<&str> = item
                .content
                .split('\n')
                .filter(|line| !line.is_empty())
                .collect();
            if paths.len() == 1 && is_image_path(paths[0]) {
                let path = PathBuf::from(paths[0]);
                let name = path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .map(str::to_owned)
                    .unwrap_or_else(|| paths[0].to_owned());
                return Ok((path, name));
            }
            Err(AppError::Clipboard(
                "clipboard item is not a single viewable image".to_owned(),
            ))
        }
        ClipboardKind::Text => Err(AppError::Clipboard(
            "text item cannot be opened in image viewer".to_owned(),
        )),
    }
}

/// 获取独立图片查看器当前（或指定）条目的原图路径与元信息。
#[tauri::command]
pub async fn get_image_viewer_item(
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    item_id: Option<String>,
) -> Result<Option<ImageViewerPayload>> {
    let target_id = item_id
        .and_then(|id| {
            let trimmed = id.trim().to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        })
        .or_else(window::current_image_viewer_item_id);
    let Some(target_id) = target_id else {
        return Ok(None);
    };

    let pool = db.pool().await;
    let Some(item) = find_item_by_id(&pool, &target_id).await? else {
        return Ok(None);
    };
    Ok(Some(
        assemble_image_viewer_payload(&pool, store.inner(), item).await?,
    ))
}

async fn assemble_image_viewer_payload(
    pool: &SqlitePool,
    store: &ImageStore,
    mut item: ClipboardItem,
) -> Result<ImageViewerPayload> {
    attach_display_created_at(&mut item, &Local::now());

    let (path, file_name) = resolve_viewable_image_path(&item, store)?;
    let image_exists = path.is_file();
    let image_path = path_to_string(&path, "image path")?;

    let mut width = item.width;
    let mut height = item.height;
    let mut size = item.size;
    if image_exists {
        if size.is_none() {
            size = std::fs::metadata(&path).ok().map(|meta| meta.len() as i64);
        }
        if width.is_none() || height.is_none() {
            if let Ok((w, h)) = image::image_dimensions(&path) {
                width = Some(w as i64);
                height = Some(h as i64);
            }
        }
    }

    let source_app_name = match item.source_app_id.as_deref() {
        Some(app_id) => crate::db::apps::find_app_by_id(pool, app_id)
            .await
            .ok()
            .flatten()
            .map(|app| app.name),
        None => None,
    };

    Ok(ImageViewerPayload {
        id: item.id,
        kind: item.kind,
        image_path,
        file_name,
        width,
        height,
        size,
        is_favorite: item.is_favorite,
        is_pinned: item.is_pinned,
        image_exists,
        display_created_at: item.display_created_at,
        source_app_name,
        note: item.note,
        group_id: item.group_id,
    })
}

/// 离线识别图片条目（或单图文件条目）中的文字，并可选自动复制到系统剪贴板。
#[tauri::command]
pub async fn recognize_clipboard_image_text(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    id: String,
    copy_to_clipboard: Option<bool>,
) -> Result<String> {
    let lang = crate::i18n::current_language(&app);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&db, &store, &guard, &id, copy_to_clipboard);
        return Err(AppError::Clipboard(
            crate::i18n::commands::label(lang, crate::i18n::commands::Key::OcrNotSupported)
                .to_owned(),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        let pool = db.pool().await;
        let item = find_item_by_id(&pool, &id)
            .await?
            .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
        let (path, _) = resolve_viewable_image_path(&item, &store)?;
        if !path.is_file() {
            return Err(AppError::Clipboard(
                crate::i18n::commands::label(lang, crate::i18n::commands::Key::DragImageMissing)
                    .to_owned(),
            ));
        }

        let text = recognize_image_text(&path).await?;
        if copy_to_clipboard.unwrap_or(false) && !text.is_empty() {
            write_plain_text_to_clipboard(guard.inner().as_ref(), &text)?;
        }
        Ok(text)
    }
}

/// 把纯文本直接写回系统剪贴板并登记回环抑制。
/// 当 `is_replay = true`（如复用已有历史文本或查看二维码原文）时，即使「记录软件内复制」开启也永不重复入库；
/// 当 `is_replay = false/None`（默认：OCR、取色转换、文本合并/清洗、图片 Base64 等派生输出）时，遵循「记录软件内复制」设置。
#[tauri::command]
pub async fn copy_plain_text_to_clipboard(
    guard: State<'_, Arc<WritebackGuard>>,
    text: String,
    is_replay: Option<bool>,
) -> Result<()> {
    write_plain_text_to_clipboard_with_mode(
        guard.inner().as_ref(),
        &text,
        is_replay.unwrap_or(false),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextTransformKind {
    TrimWhitespace,
    CollapseBlankLines,
    ToUpperCase,
    ToLowerCase,
    JsonPretty,
    JsonMinify,
    UrlEncode,
    UrlDecode,
    Base64Encode,
    Base64Decode,
    DedupeLines,
    SortLinesAsc,
    SortLinesDesc,
    ExtractUrls,
    ExtractIps,
    ExtractEmails,
    StripHtmlMarkdown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StitchDirection {
    Vertical,
    Horizontal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageCropMode {
    Copy,
    SaveAsNew,
    ExportFile,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCropResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub width: u32,
    pub height: u32,
}

/// 临时明文查看单条脱敏历史文本（不修改库里的敏感标记）。
#[tauri::command]
pub async fn reveal_sensitive_clipboard_item_text(
    db: State<'_, DatabaseState>,
    id: String,
) -> Result<Option<String>> {
    let pool = db.pool().await;
    let Some(item) = find_item_by_id(&pool, &id).await? else {
        return Ok(None);
    };
    if item.kind != ClipboardKind::Text {
        return Ok(None);
    }
    Ok(Some(preview_text(&item, false)))
}

async fn persist_edited_text_item(
    app: &AppHandle,
    pool: &SqlitePool,
    image_store: &ImageStore,
    app_icon_store: &AppIconStore,
    file_icon_store: &FileIconStore,
    id: &str,
    new_text: &str,
) -> Result<ClipboardItem> {
    let settings = app.state::<SettingsStore>().snapshot();
    let sub_kind = crate::clipboard::detect_text_sub_kind(new_text);
    let summary_str: String = new_text.chars().take(256).collect();
    let size = new_text.len() as i64;
    let is_sensitive = crate::clipboard::contains_secret_with_custom(
        new_text,
        &settings.clipboard.sensitive.custom_patterns,
    );

    update_item_content(
        pool,
        UpdateItemContentInput {
            id,
            content: new_text,
            sub_kind,
            search_text: Some(new_text),
            summary: Some(summary_str.as_str()),
            size,
            is_sensitive,
        },
    )
    .await?;

    if let Err(err) = app.emit(
        CLIPBOARD_UPDATED_EVENT,
        serde_json::json!({ "id": id, "updated": true }),
    ) {
        log::warn!("emit {CLIPBOARD_UPDATED_EVENT} after text edit failed: {err}");
    }

    let mut updated = find_item_for_list_by_id(pool, id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let file_entry_limit = settings.clipboard.display.file_entry_limit();
    let redact_sensitive = settings.clipboard.sensitive.redact_secrets;
    attach_image_thumbnail_path(image_store, &mut updated).await?;
    attach_source_app_icon_path(app_icon_store, &mut updated);
    attach_file_entries(pool, file_icon_store, &mut updated, file_entry_limit).await?;
    attach_color_preview(&mut updated);
    attach_display_created_at(&mut updated, &Local::now());
    redact_sensitive_list_item(&mut updated, redact_sensitive);
    updated.available_actions = compute_available_actions(&updated);
    Ok(updated)
}

/// 就地编辑文本条目的内容，同步更新子类型、摘要、FTS5 索引与敏感检测标记。
#[tauri::command]
pub async fn update_clipboard_item_text(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    image_store: State<'_, ImageStore>,
    app_icon_store: State<'_, AppIconStore>,
    file_icon_store: State<'_, FileIconStore>,
    id: String,
    text: String,
) -> Result<ClipboardItem> {
    if text.trim().is_empty() {
        return Err(AppError::Clipboard(
            "clipboard text cannot be empty".to_owned(),
        ));
    }
    let pool = db.pool().await;
    persist_edited_text_item(
        &app,
        &pool,
        &image_store,
        &app_icon_store,
        &file_icon_store,
        &id,
        &text,
    )
    .await
}

/// 对文本条目执行常见快速转换并就地保存。
#[tauri::command]
pub async fn transform_clipboard_item_text(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    image_store: State<'_, ImageStore>,
    app_icon_store: State<'_, AppIconStore>,
    file_icon_store: State<'_, FileIconStore>,
    id: String,
    mode: TextTransformKind,
) -> Result<ClipboardItem> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    if item.kind != ClipboardKind::Text {
        return Err(AppError::Clipboard(
            "only text items can be transformed".to_owned(),
        ));
    }

    let source = preview_text(&item, false);
    let transformed = apply_text_transform(&source, mode)?;
    persist_edited_text_item(
        &app,
        &pool,
        &image_store,
        &app_icon_store,
        &file_icon_store,
        &id,
        &transformed,
    )
    .await
}

fn apply_text_transform(input: &str, mode: TextTransformKind) -> Result<String> {
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

    match mode {
        TextTransformKind::TrimWhitespace => Ok(input
            .lines()
            .map(str::trim)
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_owned()),
        TextTransformKind::CollapseBlankLines => {
            let normalized = input.replace("\r\n", "\n");
            let mut out = Vec::new();
            let mut prev_blank = false;
            for line in normalized.split('\n') {
                let is_blank = line.trim().is_empty();
                if is_blank {
                    if !prev_blank && !out.is_empty() {
                        out.push(String::new());
                    }
                    prev_blank = true;
                } else {
                    out.push(line.to_owned());
                    prev_blank = false;
                }
            }
            while out.last().is_some_and(String::is_empty) {
                out.pop();
            }
            Ok(out.join("\n"))
        }
        TextTransformKind::ToUpperCase => Ok(input.to_uppercase()),
        TextTransformKind::ToLowerCase => Ok(input.to_lowercase()),
        TextTransformKind::JsonPretty => {
            let value: serde_json::Value = serde_json::from_str(input.trim())
                .map_err(|err| AppError::Clipboard(format!("invalid JSON: {err}")))?;
            serde_json::to_string_pretty(&value)
                .map_err(|err| AppError::Clipboard(format!("format JSON failed: {err}")))
        }
        TextTransformKind::JsonMinify => {
            let value: serde_json::Value = serde_json::from_str(input.trim())
                .map_err(|err| AppError::Clipboard(format!("invalid JSON: {err}")))?;
            serde_json::to_string(&value)
                .map_err(|err| AppError::Clipboard(format!("minify JSON failed: {err}")))
        }
        TextTransformKind::UrlEncode => Ok(percent_encode_utf8(input)),
        TextTransformKind::UrlDecode => percent_decode_utf8(input),
        TextTransformKind::Base64Encode => Ok(BASE64_STANDARD.encode(input.as_bytes())),
        TextTransformKind::Base64Decode => {
            let bytes = BASE64_STANDARD
                .decode(input.trim().as_bytes())
                .map_err(|err| AppError::Clipboard(format!("invalid Base64: {err}")))?;
            String::from_utf8(bytes).map_err(|err| {
                AppError::Clipboard(format!("decoded Base64 is not UTF-8 text: {err}"))
            })
        }
        TextTransformKind::DedupeLines => {
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for line in input.replace("\r\n", "\n").split('\n') {
                if seen.insert(line.to_owned()) {
                    out.push(line.to_owned());
                }
            }
            Ok(out.join("\n"))
        }
        TextTransformKind::SortLinesAsc | TextTransformKind::SortLinesDesc => {
            let normalized = input.replace("\r\n", "\n");
            let mut lines: Vec<&str> = normalized.split('\n').collect();
            lines.sort_unstable();
            if mode == TextTransformKind::SortLinesDesc {
                lines.reverse();
            }
            Ok(lines.join("\n"))
        }
        TextTransformKind::ExtractUrls => {
            extract_unique_matches(input, url_extract_regex(), true, "no URLs found in text")
        }
        TextTransformKind::ExtractIps => extract_unique_matches(
            input,
            ip_extract_regex(),
            false,
            "no IP addresses found in text",
        ),
        TextTransformKind::ExtractEmails => extract_unique_matches(
            input,
            email_extract_regex(),
            false,
            "no email addresses found in text",
        ),
        TextTransformKind::StripHtmlMarkdown => Ok(strip_html_and_markdown(input)),
    }
}

/// 纯内存中预览文本清洗/转换结果，不写入数据库（供编辑弹窗预览撤销栈复用）。
#[tauri::command]
pub fn preview_transform_text(text: String, mode: TextTransformKind) -> Result<String> {
    apply_text_transform(&text, mode)
}

fn url_extract_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"https?://[^\s<>"'{}|\\^`\[\]]+"#).expect("valid url regex"))
}

fn ip_extract_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b",
        )
        .expect("valid ipv4 regex")
    })
}

fn email_extract_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
            .expect("valid email regex")
    })
}

fn trim_url_trailing_punct(mut s: &str) -> &str {
    loop {
        if let Some(stripped) = s.strip_suffix(['.', ',', ';', ':', '!', '?', '\'', '"']) {
            s = stripped;
            continue;
        }
        if s.ends_with(')') && s.matches(')').count() > s.matches('(').count() {
            s = &s[..s.len() - 1];
            continue;
        }
        if s.ends_with(']') && s.matches(']').count() > s.matches('[').count() {
            s = &s[..s.len() - 1];
            continue;
        }
        break;
    }
    s
}

fn extract_unique_matches(
    input: &str,
    re: &Regex,
    clean_url: bool,
    empty_err: &str,
) -> Result<String> {
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for m in re.find_iter(input) {
        let token = if clean_url {
            trim_url_trailing_punct(m.as_str())
        } else {
            m.as_str()
        };
        if !token.is_empty() && seen.insert(token.to_owned()) {
            results.push(token.to_owned());
        }
    }
    if results.is_empty() {
        return Err(AppError::Clipboard(empty_err.to_owned()));
    }
    Ok(results.join("\n"))
}

fn strip_html_and_markdown(input: &str) -> String {
    static SCRIPT_RE: OnceLock<Regex> = OnceLock::new();
    static STYLE_RE: OnceLock<Regex> = OnceLock::new();
    static BLOCK_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    static MD_IMG_RE: OnceLock<Regex> = OnceLock::new();
    static MD_LINK_RE: OnceLock<Regex> = OnceLock::new();
    static MD_FENCE_RE: OnceLock<Regex> = OnceLock::new();
    static MD_CODE_RE: OnceLock<Regex> = OnceLock::new();
    static MD_BOLD_STAR_RE: OnceLock<Regex> = OnceLock::new();
    static MD_BOLD_UNDER_RE: OnceLock<Regex> = OnceLock::new();
    static MD_STRIKE_RE: OnceLock<Regex> = OnceLock::new();
    static MD_HEADING_RE: OnceLock<Regex> = OnceLock::new();
    static MD_QUOTE_RE: OnceLock<Regex> = OnceLock::new();
    static MD_LIST_RE: OnceLock<Regex> = OnceLock::new();
    static MULTI_NL_RE: OnceLock<Regex> = OnceLock::new();

    let mut s = input.replace("\r\n", "\n");
    s = SCRIPT_RE
        .get_or_init(|| Regex::new(r"(?is)<script\b[^>]*>.*?</script>").expect("script regex"))
        .replace_all(&s, "")
        .into_owned();
    s = STYLE_RE
        .get_or_init(|| Regex::new(r"(?is)<style\b[^>]*>.*?</style>").expect("style regex"))
        .replace_all(&s, "")
        .into_owned();
    s = BLOCK_TAG_RE
        .get_or_init(|| {
            Regex::new(r"(?is)</?(?:br|hr|p|div|li|tr|h[1-6]|blockquote|section|article)\b[^>]*>")
                .expect("block tag regex")
        })
        .replace_all(&s, "\n")
        .into_owned();
    s = TAG_RE
        .get_or_init(|| Regex::new(r"<[^>]+>").expect("tag regex"))
        .replace_all(&s, "")
        .into_owned();

    s = s
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'");

    s = MD_IMG_RE
        .get_or_init(|| Regex::new(r"!\[([^\]]*)\]\([^)]+\)").expect("md img regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_LINK_RE
        .get_or_init(|| Regex::new(r"\[([^\]]+)\]\([^)]+\)").expect("md link regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_FENCE_RE
        .get_or_init(|| Regex::new(r"(?m)^[ \t]*```[^\n]*$").expect("md fence regex"))
        .replace_all(&s, "")
        .into_owned();
    s = MD_CODE_RE
        .get_or_init(|| Regex::new(r"`([^`\n]+)`").expect("md code regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_BOLD_STAR_RE
        .get_or_init(|| Regex::new(r"\*{1,3}([^*\n]+)\*{1,3}").expect("md bold star regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_BOLD_UNDER_RE
        .get_or_init(|| Regex::new(r"_{1,3}([^_\n]+)_{1,3}").expect("md bold under regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_STRIKE_RE
        .get_or_init(|| Regex::new(r"~~([^~\n]+)~~").expect("md strike regex"))
        .replace_all(&s, "$1")
        .into_owned();
    s = MD_HEADING_RE
        .get_or_init(|| Regex::new(r"(?m)^[ \t]*#{1,6}[ \t]+").expect("md heading regex"))
        .replace_all(&s, "")
        .into_owned();
    s = MD_QUOTE_RE
        .get_or_init(|| Regex::new(r"(?m)^[ \t]*>[ \t]?").expect("md quote regex"))
        .replace_all(&s, "")
        .into_owned();
    s = MD_LIST_RE
        .get_or_init(|| Regex::new(r"(?m)^[ \t]*(?:[-*+]|\d+\.)[ \t]+").expect("md list regex"))
        .replace_all(&s, "")
        .into_owned();

    let trimmed_lines: Vec<&str> = s.lines().map(str::trim_end).collect();
    let joined = trimmed_lines.join("\n");
    MULTI_NL_RE
        .get_or_init(|| Regex::new(r"\n{3,}").expect("multi nl regex"))
        .replace_all(&joined, "\n\n")
        .trim()
        .to_owned()
}

fn percent_encode_utf8(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let is_unreserved =
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn percent_decode_utf8(input: &str) -> Result<String> {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0usize;
    while i < raw.len() {
        if raw[i] == b'%' {
            if i + 2 >= raw.len() {
                return Err(AppError::Clipboard(
                    "incomplete percent-encoding escape".to_owned(),
                ));
            }
            let hex = std::str::from_utf8(&raw[i + 1..i + 3])
                .map_err(|_| AppError::Clipboard("invalid percent-encoding bytes".to_owned()))?;
            let byte = u8::from_str_radix(hex, 16)
                .map_err(|_| AppError::Clipboard(format!("invalid percent-encoding %{hex}")))?;
            out.push(byte);
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8(out)
        .map_err(|err| AppError::Clipboard(format!("decoded URL is not valid UTF-8: {err}")))
}

/// 将多选条目中的文本与文件路径按指定分隔符合并复制（可选紧接着自动粘贴）。
#[tauri::command]
pub async fn merge_clipboard_items_text(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    guard: State<'_, Arc<WritebackGuard>>,
    ids: Vec<String>,
    separator: Option<String>,
    paste: Option<bool>,
) -> Result<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    let pool = db.pool().await;
    let items = list_items_by_ids(&pool, &ids, ClipboardItemSort::UpdatedAt).await?;
    let by_id: HashMap<String, ClipboardItem> =
        items.into_iter().map(|it| (it.id.clone(), it)).collect();

    let mut parts = Vec::new();
    for id in &ids {
        let Some(item) = by_id.get(id) else {
            continue;
        };
        if item.is_sensitive {
            continue;
        }
        match item.kind {
            ClipboardKind::Text => {
                let text = preview_text(item, false);
                if !text.trim().is_empty() {
                    parts.push(text);
                }
            }
            ClipboardKind::Files => {
                if !item.content.trim().is_empty() {
                    parts.push(item.content.clone());
                }
            }
            ClipboardKind::Image => {}
        }
    }

    if parts.is_empty() {
        return Err(AppError::Clipboard(
            "selected items do not contain mergeable non-sensitive text".to_owned(),
        ));
    }

    let sep = separator.unwrap_or_else(|| "\n".to_owned());
    let merged = parts.join(&sep);
    write_plain_text_to_clipboard(guard.inner().as_ref(), &merged)?;

    let count = parts.len();
    if paste.unwrap_or(false) {
        if window::is_clipboard_window_pinned() {
            #[cfg(target_os = "macos")]
            let _ = window::macos::resign_clipboard_panel_key(&app);
        } else {
            let _ = window::hide_window(&app, CLIPBOARD_WINDOW_LABEL);
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        crate::keystroke::simulate_paste()?;
        #[cfg(target_os = "macos")]
        if window::is_clipboard_window_pinned() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            let _ = window::macos::make_clipboard_panel_key(&app);
        }
    }

    Ok(count)
}

async fn save_and_export_text_items(
    app: &AppHandle,
    stem_raw: &str,
    items: Vec<crate::db::items::ExportTextItemRow>,
    format: TextExportFormat,
) -> Result<Option<TextExportSummary>> {
    if items.is_empty() {
        return Ok(None);
    }

    let ext = match format {
        TextExportFormat::Markdown => "md",
        TextExportFormat::PlainText => "txt",
    };
    let safe_stem: String = stem_raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed_stem = safe_stem.trim();
    let final_stem = if trimmed_stem.is_empty() {
        "KlipKit"
    } else {
        trimmed_stem
    };
    let default_name = format!(
        "{}-{}.{}",
        final_stem,
        Local::now().format("%Y%m%d-%H%M"),
        ext
    );

    let _auto_hide_guard = ClipboardAutoHideSuspendGuard::new();
    let mut dialog = app
        .dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter(ext.to_uppercase(), &[ext]);
    if let Some(dir) = resolve_export_initial_dir(app) {
        dialog = dialog.set_directory(dir);
    }

    let Some(target_file) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let target_path = target_file
        .into_path()
        .map_err(|err| AppError::Clipboard(format!("invalid export file path: {err}")))?;
    if let Some(parent) = target_path.parent() {
        remember_export_parent_dir(app, parent);
    }

    let title = stem_raw.to_owned();
    let summary = tauri::async_runtime::spawn_blocking(move || {
        export_group_texts_to_file(&title, &items, &target_path, format)
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("export texts task join failed: {err}")))??;

    Ok(Some(summary))
}

/// 将指定分组（或全部历史）中的非敏感文本导出为 Markdown / 纯文本文件。
#[tauri::command]
pub async fn export_clipboard_group_texts_to_file(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    group_id: Option<String>,
    group_name: Option<String>,
    format: TextExportFormat,
) -> Result<Option<TextExportSummary>> {
    let pool = db.pool().await;
    let items = crate::db::items::list_group_text_items(&pool, group_id.as_deref()).await?;
    if items.is_empty() {
        return Ok(None);
    }

    let resolved_name = match (group_name, group_id.as_deref()) {
        (Some(name), _) if !name.trim().is_empty() => name,
        (_, Some(gid)) => crate::db::groups::find_group_by_id(&pool, gid)
            .await?
            .map(|g| g.name)
            .unwrap_or_else(|| "KlipKit".to_owned()),
        _ => "KlipKit".to_owned(),
    };

    save_and_export_text_items(&app, &resolved_name, items, format).await
}

/// 将当前多选条目中的非敏感文本（按传入顺序）导出为单个 Markdown / 纯文本文件。
#[tauri::command]
pub async fn export_clipboard_items_texts_to_file(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    ids: Vec<String>,
    format: TextExportFormat,
) -> Result<Option<TextExportSummary>> {
    let pool = db.pool().await;
    let items = list_text_items_by_ids(&pool, &ids).await?;
    if items.is_empty() {
        return Ok(None);
    }
    save_and_export_text_items(&app, "KlipKit-selection", items, format).await
}

/// 将当前配置中的自动归类规则批量回溯应用到现有活动历史条目，返回实际调整分组的条目数。
#[tauri::command]
pub async fn apply_auto_group_rules_to_history(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    only_ungrouped: Option<bool>,
) -> Result<u64> {
    let rules = app
        .state::<SettingsStore>()
        .snapshot()
        .clipboard
        .auto_group_rules;
    if rules.is_empty() {
        return Ok(0);
    }

    let pool = db.pool().await;
    let valid_groups: HashSet<String> = crate::db::groups::list_groups(&pool)
        .await?
        .into_iter()
        .map(|g| g.id)
        .collect();
    if valid_groups.is_empty() {
        return Ok(0);
    }

    let only_ungrouped = only_ungrouped.unwrap_or(true);
    let items = list_active_items_for_auto_group(&pool, only_ungrouped).await?;
    let mut grouped_ids: HashMap<String, Vec<String>> = HashMap::new();
    for item in items {
        let Some(target_gid) = match_auto_group_rule(&rules, &item, item.source_app_id.as_deref())
        else {
            continue;
        };
        if !valid_groups.contains(&target_gid) {
            continue;
        }
        if item.group_id.as_deref() == Some(target_gid.as_str()) {
            continue;
        }
        grouped_ids.entry(target_gid).or_default().push(item.id);
    }

    let mut total_updated = 0u64;
    for (group_id, item_ids) in grouped_ids {
        total_updated += update_items_group(&pool, &item_ids, Some(&group_id)).await?;
    }

    if total_updated > 0 {
        emit_clipboard_groups_updated(&app);
        if let Err(err) = app.emit(
            CLIPBOARD_UPDATED_EVENT,
            serde_json::json!({
                "autoGrouped": total_updated,
            }),
        ) {
            log::warn!("emit {CLIPBOARD_UPDATED_EVENT} after auto-group failed: {err}");
        }
    }

    Ok(total_updated)
}

/// 按当前筛选与排序列出图片查看器可前后翻页的条目 ID 序列。
#[tauri::command]
pub async fn list_image_viewer_ids(
    db: State<'_, DatabaseState>,
    query: Option<ClipboardItemQuery>,
) -> Result<Vec<String>> {
    let pool = db.pool().await;
    let effective_query = query
        .or_else(window::current_image_viewer_query)
        .unwrap_or_default();
    let candidates = list_viewable_image_candidates(&pool, &effective_query).await?;
    Ok(candidates
        .into_iter()
        .filter(|c| {
            c.kind == ClipboardKind::Image
                || (c.kind == ClipboardKind::Files && single_image_file_path(&c.content).is_some())
        })
        .map(|c| c.id)
        .collect())
}

/// 水平或垂直翻转图片查看器里的图片。
/// - 原生截图：生成翻转后的新 PNG 并就地更新原条目的文件引用与尺寸。
/// - 单图文件：无损另存为一条新的截图历史以免破坏磁盘源文件，并返回新条目载荷。
#[tauri::command]
pub async fn flip_clipboard_image_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
    horizontal: bool,
) -> Result<ImageViewerPayload> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let (src_path, _) = resolve_viewable_image_path(&item, &store)?;

    let flipped_payload = tauri::async_runtime::spawn_blocking(move || -> Result<ImagePayload> {
        let img = decode_image_to_rgba(&src_path)?;
        let transformed = if horizontal { img.fliph() } else { img.flipv() };
        let bytes = crate::clipboard::compress_image_payload(
            &ImagePayload {
                bytes: {
                    let mut out = Vec::new();
                    transformed
                        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
                        .map_err(|err| AppError::Clipboard(err.to_string()))?;
                    out
                },
                width: transformed.width(),
                height: transformed.height(),
            },
            0,
        )?;
        Ok(bytes)
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("flip image join failed: {err}")))??;

    let stored = store.store(&flipped_payload)?;
    let _ = store.ensure_thumbnail(&stored.file_name);

    let result_id = if item.kind == ClipboardKind::Image {
        let old_file_name = item.content.clone();
        let replaced = update_item_compressed_image(
            &pool,
            &item.id,
            &stored.file_name,
            stored.size,
            stored.width,
            stored.height,
        )
        .await?;
        if !replaced {
            return Err(AppError::Clipboard(
                "flipped image matches an existing item in clipboard history".to_owned(),
            ));
        }
        if old_file_name != stored.file_name {
            let still_used: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM clipboard_items WHERE kind = 'image' AND content = ? LIMIT 1",
            )
            .bind(&old_file_name)
            .fetch_optional(&pool)
            .await
            .map_err(anyhow::Error::from)?;
            if still_used.is_none() {
                let _ = store.remove(&old_file_name);
            }
        }
        if let Err(err) = app.emit(
            CLIPBOARD_UPDATED_EVENT,
            serde_json::json!({ "id": item.id, "updated": true }),
        ) {
            log::warn!("emit clipboard updated after flip failed: {err}");
        }
        item.id
    } else {
        let now = Utc::now();
        let new_item = ClipboardItem {
            id: uuid::Uuid::new_v4().to_string(),
            kind: ClipboardKind::Image,
            sub_kind: None,
            group_id: item.group_id.clone(),
            source_app_id: item.source_app_id.clone(),
            content: stored.file_name.clone(),
            content_hash: content_hash(ClipboardKind::Image, &stored.file_name),
            search_text: None,
            summary: None,
            file_types: None,
            size: Some(stored.size),
            width: Some(stored.width),
            height: Some(stored.height),
            use_count: 1,
            is_favorite: false,
            is_pinned: false,
            is_sensitive: false,
            platform: if cfg!(target_os = "macos") {
                Platform::Macos
            } else {
                Platform::Windows
            },
            note: item.note.clone(),
            created_at: now,
            updated_at: now,
            source_app_name: None,
            source_app_icon_file: None,
            source_app_icon_path: None,
            image_thumbnail_path: None,
            file_entries: None,
            files_preview_kind: None,
            available_actions: Vec::new(),
            color_preview: None,
            display_created_at: String::new(),
        };
        let res = persist_and_notify(&app, &pool, &new_item, None).await?;
        res.id
    };

    let updated_item = find_item_by_id(&pool, &result_id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {result_id}")))?;
    assemble_image_viewer_payload(&pool, store.inner(), updated_item).await
}

async fn read_image_item_data_url(
    pool: &SqlitePool,
    store: &ImageStore,
    id: &str,
) -> Result<String> {
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

    let item = find_item_by_id(pool, id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let (path, _) = resolve_viewable_image_path(&item, store)?;
    if !path.is_file() {
        return Err(AppError::Clipboard(format!(
            "image file does not exist: {}",
            path.display()
        )));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    let mime = match ext.as_deref() {
        Some("jpg" | "jpeg") => "jpeg",
        Some("webp") => "webp",
        Some("gif") => "gif",
        Some("svg") => "svg+xml",
        Some("bmp") => "bmp",
        Some("ico") => "x-icon",
        _ => "png",
    };

    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let bytes = std::fs::read(&path)
            .map_err(|err| AppError::Clipboard(format!("read image failed: {err}")))?;
        let encoded = BASE64_STANDARD.encode(&bytes);
        Ok(format!("data:image/{mime};base64,{encoded}"))
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("encode base64 join failed: {err}")))?
}

/// 读取图片条目并编码为 `data:image/<mime>;base64,...`，供图片查看器在 asset 协议加载失败时兜底渲染。
#[tauri::command]
pub async fn read_clipboard_image_data_url(
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
) -> Result<String> {
    let pool = db.pool().await;
    read_image_item_data_url(&pool, store.inner(), &id).await
}

/// 将图片编码为 `data:image/<mime>;base64,...` 写入剪贴板，返回字符长度。
#[tauri::command]
pub async fn copy_clipboard_image_base64(
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    id: String,
) -> Result<usize> {
    let pool = db.pool().await;
    let data_url = read_image_item_data_url(&pool, store.inner(), &id).await?;
    let len = data_url.len();
    write_plain_text_to_clipboard(guard.inner().as_ref(), &data_url)?;
    Ok(len)
}

/// 使用系统默认图片查看器 / 关联应用打开图片文件。
#[tauri::command]
pub async fn open_image_in_default_app(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;

    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let (path, _) = resolve_viewable_image_path(&item, &store)?;
    if !path.is_file() {
        return Err(AppError::Clipboard(format!(
            "image file does not exist: {}",
            path.display()
        )));
    }
    let path_str = path_to_string(&path, "image path")?;
    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|err| AppError::Other(anyhow::anyhow!("open image with default app: {err}")))
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

const MAX_STITCH_CANVAS_SIDE: u32 = 16_384;
const MAX_STITCH_CANVAS_PIXELS: u64 = 100_000_000;
const MAX_ENCODED_IMAGE_BYTES: usize = 64 * 1024 * 1024;

struct SourceImageMeta {
    group_id: Option<String>,
    source_app_id: Option<String>,
    note: Option<String>,
}

fn save_bytes_via_dialog(
    app: &AppHandle,
    default_name: &str,
    filter_label: &str,
    extensions: &[&str],
    bytes: &[u8],
) -> Result<Option<PathBuf>> {
    let _auto_hide_guard = ClipboardAutoHideSuspendGuard::new();
    let mut dialog = app
        .dialog()
        .file()
        .set_file_name(default_name)
        .add_filter(filter_label, extensions);
    if let Some(dir) = resolve_export_initial_dir(app) {
        dialog = dialog.set_directory(dir);
    }
    let Some(target) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let target_path = target
        .into_path()
        .map_err(|err| AppError::Clipboard(format!("invalid export path: {err}")))?;
    if let Some(parent) = target_path.parent() {
        remember_export_parent_dir(app, parent);
    }
    std::fs::write(&target_path, bytes)
        .map_err(|err| AppError::Clipboard(format!("write exported file failed: {err}")))?;
    Ok(Some(target_path))
}

struct GeneratedImageOutput<'a> {
    png_bytes: Vec<u8>,
    width: u32,
    height: u32,
    mode: ImageCropMode,
    export_prefix: &'a str,
    source_meta: Option<SourceImageMeta>,
}

async fn handle_generated_image_output(
    app: &AppHandle,
    pool: &SqlitePool,
    store: &ImageStore,
    guard: &WritebackGuard,
    output: GeneratedImageOutput<'_>,
) -> Result<ImageCropResult> {
    let GeneratedImageOutput {
        png_bytes,
        width,
        height,
        mode,
        export_prefix,
        source_meta,
    } = output;
    match mode {
        ImageCropMode::Copy => {
            write_image_bytes_to_clipboard(guard, &png_bytes)?;
            Ok(ImageCropResult {
                item_id: None,
                path: None,
                width,
                height,
            })
        }
        ImageCropMode::SaveAsNew => {
            let payload = ImagePayload {
                bytes: png_bytes,
                width,
                height,
            };
            let stored = store.store(&payload)?;
            let _ = store.ensure_thumbnail(&stored.file_name);
            let now = Utc::now();
            let (group_id, source_app_id, note) = match source_meta {
                Some(meta) => (meta.group_id, meta.source_app_id, meta.note),
                None => (None, None, None),
            };
            let new_item = ClipboardItem {
                id: uuid::Uuid::new_v4().to_string(),
                kind: ClipboardKind::Image,
                sub_kind: None,
                group_id,
                source_app_id,
                content: stored.file_name.clone(),
                content_hash: content_hash(ClipboardKind::Image, &stored.file_name),
                search_text: None,
                summary: None,
                file_types: None,
                size: Some(stored.size),
                width: Some(stored.width),
                height: Some(stored.height),
                use_count: 1,
                is_favorite: false,
                is_pinned: false,
                is_sensitive: false,
                platform: if cfg!(target_os = "macos") {
                    Platform::Macos
                } else {
                    Platform::Windows
                },
                note,
                created_at: now,
                updated_at: now,
                source_app_name: None,
                source_app_icon_file: None,
                source_app_icon_path: None,
                image_thumbnail_path: None,
                file_entries: None,
                files_preview_kind: None,
                available_actions: Vec::new(),
                color_preview: None,
                display_created_at: String::new(),
            };
            let res = persist_and_notify(app, pool, &new_item, None).await?;
            Ok(ImageCropResult {
                item_id: Some(res.id),
                path: None,
                width,
                height,
            })
        }
        ImageCropMode::ExportFile => {
            let default_name = format!(
                "KlipKit-{}-{}.png",
                export_prefix,
                Local::now().format("%Y%m%d-%H%M%S")
            );
            let path = save_bytes_via_dialog(app, &default_name, "PNG", &["png"], &png_bytes)?
                .and_then(|p| p.to_str().map(str::to_owned));
            Ok(ImageCropResult {
                item_id: None,
                path,
                width,
                height,
            })
        }
    }
}

fn decode_base64_image_bytes(encoded_base64: &str) -> Result<Vec<u8>> {
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

    let raw = encoded_base64
        .split_once(";base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(encoded_base64)
        .trim();
    if raw.is_empty() {
        return Err(AppError::Clipboard(
            "image base64 payload is empty".to_owned(),
        ));
    }
    let bytes = BASE64_STANDARD
        .decode(raw.as_bytes())
        .map_err(|err| AppError::Clipboard(format!("invalid image base64: {err}")))?;
    if bytes.len() > MAX_ENCODED_IMAGE_BYTES {
        return Err(AppError::Clipboard(
            "image payload exceeds 64 MB limit".to_owned(),
        ));
    }
    Ok(bytes)
}

fn stitch_rgba_images(
    images: &[image::RgbaImage],
    direction: StitchDirection,
) -> Result<(Vec<u8>, u32, u32)> {
    if images.len() < 2 {
        return Err(AppError::Clipboard(
            "at least 2 images are required for stitching".to_owned(),
        ));
    }

    let (canvas_w, canvas_h) = match direction {
        StitchDirection::Vertical => {
            let w = images.iter().map(|img| img.width()).max().unwrap_or(0);
            let h = images
                .iter()
                .try_fold(0u32, |acc, img| acc.checked_add(img.height()))
                .ok_or_else(|| AppError::Clipboard("stitched image height overflows".to_owned()))?;
            (w, h)
        }
        StitchDirection::Horizontal => {
            let w = images
                .iter()
                .try_fold(0u32, |acc, img| acc.checked_add(img.width()))
                .ok_or_else(|| AppError::Clipboard("stitched image width overflows".to_owned()))?;
            let h = images.iter().map(|img| img.height()).max().unwrap_or(0);
            (w, h)
        }
    };

    if canvas_w == 0 || canvas_h == 0 {
        return Err(AppError::Clipboard(
            "cannot stitch empty zero-dimension image".to_owned(),
        ));
    }
    if canvas_w > MAX_STITCH_CANVAS_SIDE
        || canvas_h > MAX_STITCH_CANVAS_SIDE
        || (canvas_w as u64) * (canvas_h as u64) > MAX_STITCH_CANVAS_PIXELS
    {
        return Err(AppError::Clipboard(format!(
            "stitched image size {canvas_w}x{canvas_h} exceeds safe limit"
        )));
    }

    let mut canvas = image::RgbaImage::new(canvas_w, canvas_h);
    let mut cursor: u32 = 0;
    for img in images {
        let (x, y) = match direction {
            StitchDirection::Vertical => {
                let x = ((canvas_w - img.width()) / 2) as i64;
                let y = cursor as i64;
                cursor += img.height();
                (x, y)
            }
            StitchDirection::Horizontal => {
                let x = cursor as i64;
                let y = ((canvas_h - img.height()) / 2) as i64;
                cursor += img.width();
                (x, y)
            }
        };
        image::imageops::overlay(&mut canvas, img, x, y);
    }

    let png_bytes = encode_dynamic_image_best_png(&image::DynamicImage::ImageRgba8(canvas))?;
    Ok((png_bytes, canvas_w, canvas_h))
}

/// 将多个选中的图片（含单图片 files 条目）按垂直或水平方向拼接为长图，支持复制/存为新条目/导出 PNG。
#[tauri::command]
pub async fn stitch_clipboard_images(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    ids: Vec<String>,
    direction: StitchDirection,
    mode: ImageCropMode,
) -> Result<ImageCropResult> {
    if ids.len() < 2 {
        return Err(AppError::Clipboard(
            "please select at least 2 images to stitch".to_owned(),
        ));
    }
    if ids.len() > 32 {
        return Err(AppError::Clipboard(
            "cannot stitch more than 32 images at once".to_owned(),
        ));
    }

    let pool = db.pool().await;
    let items = list_media_items_by_ids(&pool, &ids, ClipboardItemSort::UpdatedAt).await?;
    let by_id: HashMap<String, ClipboardItem> =
        items.into_iter().map(|it| (it.id.clone(), it)).collect();

    let mut source_paths = Vec::with_capacity(ids.len());
    for id in &ids {
        let Some(item) = by_id.get(id) else {
            continue;
        };
        if let Ok((path, _)) = resolve_viewable_image_path(item, &store) {
            source_paths.push(path);
        }
    }
    if source_paths.len() < 2 {
        return Err(AppError::Clipboard(
            "selected items must contain at least 2 valid viewable images".to_owned(),
        ));
    }

    let (png_bytes, width, height) = tauri::async_runtime::spawn_blocking(move || {
        let mut decoded = Vec::with_capacity(source_paths.len());
        for path in &source_paths {
            let dyn_img = decode_image_to_rgba(path)?;
            decoded.push(dyn_img.to_rgba8());
        }
        stitch_rgba_images(&decoded, direction)
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("stitch images join failed: {err}")))??;

    handle_generated_image_output(
        &app,
        &pool,
        store.inner(),
        guard.inner().as_ref(),
        GeneratedImageOutput {
            png_bytes,
            width,
            height,
            mode,
            export_prefix: "stitch",
            source_meta: None,
        },
    )
    .await
}

/// 将图片查看器前端烘焙好的标注 PNG 数据保存到剪贴板 / 存为新历史条目 / 导出本地文件。
#[tauri::command]
pub async fn save_annotated_clipboard_image(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    source_item_id: String,
    png_base64: String,
    mode: ImageCropMode,
) -> Result<ImageCropResult> {
    let png_bytes = decode_base64_image_bytes(&png_base64)?;
    let (validated_bytes, width, height) = tauri::async_runtime::spawn_blocking(move || {
        let decoded = image::load_from_memory_with_format(&png_bytes, image::ImageFormat::Png)
            .map_err(|err| AppError::Clipboard(format!("invalid annotated PNG payload: {err}")))?;
        let w = decoded.width();
        let h = decoded.height();
        Ok::<_, AppError>((png_bytes, w, h))
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("decode annotated PNG join failed: {err}")))??;

    let pool = db.pool().await;
    let source_meta = find_item_by_id(&pool, &source_item_id)
        .await?
        .map(|it| SourceImageMeta {
            group_id: it.group_id,
            source_app_id: it.source_app_id,
            note: it.note,
        });

    handle_generated_image_output(
        &app,
        &pool,
        store.inner(),
        guard.inner().as_ref(),
        GeneratedImageOutput {
            png_bytes: validated_bytes,
            width,
            height,
            mode,
            export_prefix: "annotated",
            source_meta,
        },
    )
    .await
}

/// 将前端 canvas 转码后的 PNG / JPG / WebP 字节保存到用户选择的目标路径。
#[tauri::command]
pub async fn save_encoded_image_to_file(
    app: AppHandle,
    format: String,
    encoded_base64: String,
    file_name_stem: Option<String>,
) -> Result<Option<String>> {
    let normalized_ext = match format.trim().to_ascii_lowercase().as_str() {
        "png" => "png",
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        other => {
            return Err(AppError::Clipboard(format!(
                "unsupported image export format: {other}"
            )))
        }
    };

    let bytes = decode_base64_image_bytes(&encoded_base64)?;
    let valid_magic = match normalized_ext {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(b"\xFF\xD8\xFF"),
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    };
    if !valid_magic {
        return Err(AppError::Clipboard(format!(
            "encoded bytes do not match {normalized_ext} header"
        )));
    }

    let raw_stem = file_name_stem
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("KlipKit-image");
    let safe_stem: String = raw_stem
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let default_name = format!(
        "{}-{}.{}",
        safe_stem.trim(),
        Local::now().format("%Y%m%d-%H%M%S"),
        normalized_ext
    );

    let filter_label = normalized_ext.to_uppercase();
    let path = save_bytes_via_dialog(
        &app,
        &default_name,
        &filter_label,
        &[normalized_ext],
        &bytes,
    )?
    .and_then(|p| p.to_str().map(str::to_owned));
    Ok(path)
}

/// 对图片条目执行矩形区域无损裁剪，并支持复制到剪贴板 / 存为新记录 / 导出到本地 PNG。
#[tauri::command]
pub async fn crop_clipboard_image_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    id: String,
    rect: ImageCropRect,
    mode: ImageCropMode,
) -> Result<ImageCropResult> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let (src_path, _) = resolve_viewable_image_path(&item, &store)?;

    let (png_bytes, cw, ch) = tauri::async_runtime::spawn_blocking(move || {
        crate::clipboard::crop_image_file_to_png_bytes(
            &src_path,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
        )
    })
    .await
    .map_err(|err| AppError::Clipboard(format!("crop image join failed: {err}")))??;

    handle_generated_image_output(
        &app,
        &pool,
        store.inner(),
        guard.inner().as_ref(),
        GeneratedImageOutput {
            png_bytes,
            width: cw,
            height: ch,
            mode,
            export_prefix: "crop",
            source_meta: Some(SourceImageMeta {
                group_id: item.group_id,
                source_app_id: item.source_app_id,
                note: item.note,
            }),
        },
    )
    .await
}

/// 离线识别图片中全部二维码文本内容。
#[tauri::command]
pub async fn decode_clipboard_image_qr(
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    id: String,
) -> Result<Vec<String>> {
    let pool = db.pool().await;
    let item = find_item_by_id(&pool, &id)
        .await?
        .ok_or_else(|| AppError::Clipboard(format!("clipboard item not found: {id}")))?;
    let (path, _) = resolve_viewable_image_path(&item, &store)?;
    tauri::async_runtime::spawn_blocking(move || decode_qr_from_image(&path))
        .await
        .map_err(|err| AppError::Clipboard(format!("QR decode task failed: {err}")))?
}

/// 查询当前剪贴板监听暂停状态与到期时间。
#[tauri::command]
pub async fn get_clipboard_listen_status(
    pause: State<'_, WatcherPause>,
) -> Result<ListenStatusPayload> {
    Ok(pause.status())
}

/// 暂停剪贴板监听；传 `minutes` 则到点自动恢复，否则永久暂停直至手动恢复。
#[tauri::command]
pub async fn pause_clipboard_listen(
    app: AppHandle,
    pause: State<'_, WatcherPause>,
    minutes: Option<u64>,
) -> Result<ListenStatusPayload> {
    match minutes {
        Some(m) if m > 0 => pause.pause_for_minutes(&app, m),
        _ => pause.pause_indefinitely(&app),
    }
    Ok(pause.status())
}

/// 恢复剪贴板监听。
#[tauri::command]
pub async fn resume_clipboard_listen(
    app: AppHandle,
    pause: State<'_, WatcherPause>,
) -> Result<ListenStatusPayload> {
    pause.resume(&app);
    Ok(pause.status())
}

/// 读取顺序粘贴队列（Paste Stack）当前状态。
#[tauri::command]
pub async fn get_paste_stack_state(
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
) -> Result<PasteStackSnapshot> {
    let mut snapshot = stack.snapshot();
    if !snapshot.items.is_empty() {
        let pool = db.pool().await;
        snapshot = enrich_paste_stack_snapshot(&pool, snapshot).await;
    }
    Ok(snapshot)
}

/// 切换顺序粘贴队列开关或出栈模式（`fifo: true` 先进先出 / `false` 后进先出）。
#[tauri::command]
pub async fn set_paste_stack_config(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
    enabled: Option<bool>,
    fifo: Option<bool>,
) -> Result<PasteStackSnapshot> {
    if let Some(flag) = enabled {
        stack.set_enabled(flag);
    }
    if let Some(is_fifo) = fifo {
        stack.set_fifo(is_fifo);
    }
    let mut snapshot = stack.snapshot();
    if !snapshot.items.is_empty() {
        let pool = db.pool().await;
        snapshot = enrich_paste_stack_snapshot(&pool, snapshot).await;
    }
    crate::clipboard::emit_paste_stack_updated(&app, &snapshot);
    Ok(snapshot)
}

/// 将指定记录 ID 序列追加到顺序粘贴队列并激活监听录制。
#[tauri::command]
pub async fn enqueue_paste_stack_items(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
    ids: Vec<String>,
) -> Result<PasteStackSnapshot> {
    let mut snapshot = stack.push_items(&ids);
    if !snapshot.items.is_empty() {
        let pool = db.pool().await;
        snapshot = enrich_paste_stack_snapshot(&pool, snapshot).await;
    }
    crate::clipboard::emit_paste_stack_updated(&app, &snapshot);
    Ok(snapshot)
}

/// 清空顺序粘贴队列。
#[tauri::command]
pub async fn clear_paste_stack(
    app: AppHandle,
    stack: State<'_, PasteStackState>,
) -> Result<PasteStackSnapshot> {
    let snapshot = stack.clear();
    crate::clipboard::emit_paste_stack_updated(&app, &snapshot);
    Ok(snapshot)
}

/// 从顺序粘贴队列移除指定记录。
#[tauri::command]
pub async fn remove_paste_stack_item(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    stack: State<'_, PasteStackState>,
    id: String,
) -> Result<PasteStackSnapshot> {
    let mut snapshot = stack.remove_item(&id);
    if !snapshot.items.is_empty() {
        let pool = db.pool().await;
        snapshot = enrich_paste_stack_snapshot(&pool, snapshot).await;
    }
    crate::clipboard::emit_paste_stack_updated(&app, &snapshot);
    Ok(snapshot)
}

/// 从顺序粘贴队列取出下一条记录写回剪贴板并执行粘贴。
#[tauri::command]
pub async fn paste_next_from_stack(
    app: AppHandle,
    db: State<'_, DatabaseState>,
    store: State<'_, ImageStore>,
    guard: State<'_, Arc<WritebackGuard>>,
    stack: State<'_, PasteStackState>,
) -> Result<Option<String>> {
    let pool = db.pool().await;
    let (item_opt, snapshot) =
        crate::clipboard::pop_next_existing_item(stack.inner(), &pool).await?;
    crate::clipboard::emit_paste_stack_updated(&app, &snapshot);
    let Some(item) = item_opt else {
        return Ok(None);
    };

    let settings = app.state::<SettingsStore>().snapshot();
    crate::clipboard::write_to_clipboard(
        store.inner(),
        guard.inner().as_ref(),
        &item,
        settings.clipboard.content.paste_plain,
    )?;
    mark_item_reused_if_enabled(&app, &pool, &item.id, item.kind).await?;

    if window::is_clipboard_window_pinned() {
        #[cfg(target_os = "macos")]
        let _ = window::macos::resign_clipboard_panel_key(&app);
    } else {
        let _ = window::hide_window(&app, CLIPBOARD_WINDOW_LABEL);
    }
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::keystroke::simulate_paste()?;
    #[cfg(target_os = "macos")]
    if window::is_clipboard_window_pinned() {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let _ = window::macos::make_clipboard_panel_key(&app);
    }

    Ok(Some(item.id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::items::content_hash;
    use crate::db::models::Platform;
    use chrono::Utc;

    fn text_item(sub_kind: Option<ClipboardSubKind>, is_sensitive: bool) -> ClipboardItem {
        let content = "<b>secret</b>".to_owned();

        ClipboardItem {
            id: "item".to_owned(),
            kind: ClipboardKind::Text,
            sub_kind,
            group_id: None,
            source_app_id: None,
            content_hash: content_hash(ClipboardKind::Text, &content),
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
            is_sensitive,
            platform: Platform::Macos,
            note: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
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

    fn image_item() -> ClipboardItem {
        let content = "abcdef0123.png".to_owned();
        let mut item = text_item(None, false);

        item.kind = ClipboardKind::Image;
        item.content_hash = content_hash(ClipboardKind::Image, &content);
        item.content = content;
        item
    }

    #[test]
    fn copy_plain_default_only_affects_text_items() {
        assert!(should_write_plain_for_copy(
            false,
            ClipboardKind::Text,
            true
        ));
        assert!(!should_write_plain_for_copy(
            false,
            ClipboardKind::Files,
            true
        ));
        assert!(!should_write_plain_for_copy(
            false,
            ClipboardKind::Image,
            true
        ));
        assert!(!should_write_plain_for_copy(
            false,
            ClipboardKind::Text,
            false
        ));
    }

    #[test]
    fn force_plain_copy_overrides_item_kind() {
        assert!(should_write_plain_for_copy(
            true,
            ClipboardKind::Files,
            false
        ));
        assert!(should_write_plain_for_copy(
            true,
            ClipboardKind::Image,
            false
        ));
    }

    #[test]
    fn paste_plain_defaults_follow_item_kind() {
        assert!(should_write_plain_for_paste(
            false,
            ClipboardKind::Text,
            true,
            false,
        ));
        assert!(should_write_plain_for_paste(
            false,
            ClipboardKind::Files,
            false,
            true,
        ));
        assert!(!should_write_plain_for_paste(
            false,
            ClipboardKind::Files,
            true,
            false,
        ));
        assert!(!should_write_plain_for_paste(
            false,
            ClipboardKind::Image,
            true,
            true,
        ));
    }

    #[test]
    fn force_plain_paste_overrides_item_kind() {
        assert!(should_write_plain_for_paste(
            true,
            ClipboardKind::Image,
            false,
            false,
        ));
    }

    #[test]
    fn mask_sensitive_text_replaces_middle_with_stars() {
        assert_eq!(
            mask_sensitive_text("sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890"),
            "sk-a********7890"
        );
    }

    #[test]
    fn mask_sensitive_text_replaces_short_lines_fully() {
        assert_eq!(mask_sensitive_text("secret"), "******");
    }

    #[test]
    fn mask_sensitive_text_masks_each_line() {
        assert_eq!(
            mask_sensitive_text("abcd1234xyz\nshort"),
            "abcd***4xyz\n*****"
        );
    }

    #[test]
    fn redact_sensitive_list_item_masks_summary_when_enabled() {
        let mut item = text_item(None, true);
        item.summary = Some("sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890".to_owned());

        redact_sensitive_list_item(&mut item, true);

        assert_eq!(item.summary.as_deref(), Some("sk-a********7890"));
    }

    #[test]
    fn redact_sensitive_list_item_keeps_summary_when_disabled() {
        let mut item = text_item(None, true);
        item.summary = Some("sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890".to_owned());

        redact_sensitive_list_item(&mut item, false);

        assert_eq!(
            item.summary.as_deref(),
            Some("sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890")
        );
    }

    #[test]
    fn preview_sub_kind_drops_sensitive_text_subtype_when_redacted() {
        let item = text_item(Some(ClipboardSubKind::Html), true);

        assert_eq!(preview_sub_kind(&item, true), None);
    }

    #[test]
    fn preview_sub_kind_keeps_sensitive_text_subtype_when_not_redacted() {
        let item = text_item(Some(ClipboardSubKind::Html), true);

        assert_eq!(preview_sub_kind(&item, false), Some(ClipboardSubKind::Html));
    }

    #[test]
    fn preview_sub_kind_keeps_regular_text_subtype() {
        let item = text_item(Some(ClipboardSubKind::Html), false);

        assert_eq!(preview_sub_kind(&item, true), Some(ClipboardSubKind::Html));
    }

    #[test]
    fn preview_text_keeps_plain_text_content() {
        let mut item = text_item(None, false);
        item.content = "plain text".to_owned();

        assert_eq!(preview_text(&item, false), "plain text");
    }

    #[test]
    fn preview_text_uses_search_text_for_html() {
        let mut item = text_item(Some(ClipboardSubKind::Html), false);
        item.content = "<b>Hello</b> World".to_owned();
        item.search_text = Some("Hello World".to_owned());

        assert_eq!(preview_text(&item, false), "Hello World");
    }

    #[test]
    fn preview_text_uses_search_text_for_rtf() {
        let mut item = text_item(Some(ClipboardSubKind::Rtf), false);
        item.content = r"{\rtf1 Hello World}".to_owned();
        item.search_text = Some("Hello World".to_owned());

        assert_eq!(preview_text(&item, false), "Hello World");
    }

    #[test]
    fn preview_text_masks_sensitive_plain_source() {
        let mut item = text_item(Some(ClipboardSubKind::Html), true);
        item.content = "<b>sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890</b>".to_owned();
        item.search_text = Some("sk-abcdefghijklmnopqrstuvwxyzABCDE1234567890".to_owned());

        assert_eq!(preview_text(&item, true), "sk-a********7890");
    }

    #[test]
    fn image_actions_include_save_image() {
        let actions = compute_available_actions(&image_item());

        assert!(actions.contains(&ClipboardAction::ViewImage));
        assert!(actions.contains(&ClipboardAction::SaveImage));
        assert!(actions.contains(&ClipboardAction::DecodeQr));
        if cfg!(target_os = "windows") {
            assert!(actions.contains(&ClipboardAction::OcrImage));
        }
    }

    #[test]
    fn text_actions_do_not_include_save_image() {
        let actions = compute_available_actions(&text_item(None, false));

        assert!(!actions.contains(&ClipboardAction::SaveImage));
        assert!(actions.contains(&ClipboardAction::EditText));
        assert!(actions.contains(&ClipboardAction::TransformText));
        assert!(actions.contains(&ClipboardAction::ShowQrCode));
    }

    #[test]
    fn apply_text_transform_covers_formatting_and_encoding_roundtrips() {
        assert_eq!(
            apply_text_transform("  a  \n  b  \n", TextTransformKind::TrimWhitespace).unwrap(),
            "a\nb"
        );
        assert_eq!(
            apply_text_transform(
                "line1\n\n\nline2\n\n",
                TextTransformKind::CollapseBlankLines
            )
            .unwrap(),
            "line1\n\nline2"
        );
        assert_eq!(
            apply_text_transform(r#"{"b":1,"a":2}"#, TextTransformKind::JsonPretty).unwrap(),
            "{\n  \"a\": 2,\n  \"b\": 1\n}"
        );
        assert_eq!(
            apply_text_transform("{\n  \"a\": 1\n}", TextTransformKind::JsonMinify).unwrap(),
            r#"{"a":1}"#
        );
        let encoded_url =
            apply_text_transform("hello 世界!", TextTransformKind::UrlEncode).unwrap();
        assert_eq!(
            apply_text_transform(&encoded_url, TextTransformKind::UrlDecode).unwrap(),
            "hello 世界!"
        );
        let b64 = apply_text_transform("KlipKit", TextTransformKind::Base64Encode).unwrap();
        assert_eq!(b64, "S2xpcEtpdA==");
        assert_eq!(
            apply_text_transform(&b64, TextTransformKind::Base64Decode).unwrap(),
            "KlipKit"
        );
    }

    #[test]
    fn accepts_plain_png_file_name() {
        assert!(validate_image_file_name("abcdef0123.png").is_ok());
    }

    #[test]
    fn rejects_traversal_and_subpaths() {
        for bad in [
            "",
            "evil.txt",
            "../secret.png",
            "..\\secret.png",
            "sub/dir.png",
            "a/b.png",
            "/abs.png",
            "name..png", // 含 ".." 序列，保守拒绝
        ] {
            assert!(
                validate_image_file_name(bad).is_err(),
                "should reject: {bad:?}"
            );
        }
    }

    #[test]
    fn extended_text_transforms_handle_lines_entities_and_extraction() {
        assert_eq!(
            apply_text_transform("b\na\nb\nc\na", TextTransformKind::DedupeLines).unwrap(),
            "b\na\nc"
        );
        assert_eq!(
            apply_text_transform("c\na\nb", TextTransformKind::SortLinesAsc).unwrap(),
            "a\nb\nc"
        );
        assert_eq!(
            apply_text_transform("a\nc\nb", TextTransformKind::SortLinesDesc).unwrap(),
            "c\nb\na"
        );
        assert_eq!(
            apply_text_transform(
                "Visit (https://example.com/a_(b)), or http://foo.bar/x; repeat https://example.com/a_(b).",
                TextTransformKind::ExtractUrls
            )
            .unwrap(),
            "https://example.com/a_(b)\nhttp://foo.bar/x"
        );
        assert_eq!(
            apply_text_transform(
                "hosts 192.168.1.1, 999.0.0.1, 10.0.0.2 and 192.168.1.1",
                TextTransformKind::ExtractIps
            )
            .unwrap(),
            "192.168.1.1\n10.0.0.2"
        );
        assert_eq!(
            apply_text_transform(
                "Contact a@b.com or User+1@Sub.Example.org & a@b.com",
                TextTransformKind::ExtractEmails
            )
            .unwrap(),
            "a@b.com\nUser+1@Sub.Example.org"
        );
        assert_eq!(
            apply_text_transform(
                "# Title\n<p>Hello <b>world</b> &amp; [docs](https://a.test)</p>\n- **item** `code`",
                TextTransformKind::StripHtmlMarkdown
            )
            .unwrap(),
            "Title\n\nHello world & docs\n\nitem code"
        );
    }

    #[test]
    fn stitch_rgba_images_lays_out_vertical_and_horizontal() {
        let img1 = image::RgbaImage::from_pixel(10, 20, image::Rgba([255, 0, 0, 255]));
        let img2 = image::RgbaImage::from_pixel(30, 12, image::Rgba([0, 255, 0, 255]));

        let (v_bytes, vw, vh) =
            stitch_rgba_images(&[img1.clone(), img2.clone()], StitchDirection::Vertical).unwrap();
        assert_eq!((vw, vh), (30, 32));
        assert!(!v_bytes.is_empty());

        let (h_bytes, hw, hh) =
            stitch_rgba_images(&[img1, img2], StitchDirection::Horizontal).unwrap();
        assert_eq!((hw, hh), (40, 20));
        assert!(!h_bytes.is_empty());
    }
}
