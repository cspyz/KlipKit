mod app_store;
mod apps_registry;
mod auto_group;
mod cleanup;
mod detect;
mod export;
mod file_icon_store;
mod guard;
mod icon;
mod ingest;
mod ocr;
mod paste_stack;
mod payload;
mod qr;
mod read;
mod secrets;
mod sound;
mod source;
mod storage;
mod watcher;
mod write;

pub use app_store::AppIconStore;
pub use apps_registry::{
    add_app_from_path, delete_unreferenced_apps, refresh_running_apps, AppsRegistry,
};
pub use auto_group::match_auto_group_rule;
pub use detect::{detect_text_sub_kind, sanitize_css_color};
pub use export::{
    export_group_media_to_dir_with_options, export_group_texts_to_file, is_authorized_export_path,
    register_exported_dir, remember_export_parent_dir, resolve_export_initial_dir,
    SaveClipboardGroupResult, SaveClipboardGroupStatus, TextExportFormat, TextExportSummary,
};
pub use file_icon_store::FileIconStore;
pub use guard::WritebackGuard;
pub use icon::{get_icon_cache_key, icon_png, DIR_CACHE_KEY};
#[cfg(test)]
pub use ingest::build_item;
pub use ingest::build_item_with_settings;
pub use ocr::recognize_image_text;
pub use paste_stack::{
    emit_updated as emit_paste_stack_updated, enrich_snapshot as enrich_paste_stack_snapshot,
    pop_next_existing_item, PasteStackSnapshot, PasteStackState,
};
pub use payload::{ClipboardPayload, ImagePayload, TextPayload};
pub use qr::decode_qr_from_image;
pub use read::ClipboardReader;
pub use secrets::contains_secret_with_custom;
pub use sound::play_copy_sound;
pub use source::detect_frontmost;
pub use storage::{
    compress_image_payload, compress_png_bytes, crop_image_file_to_png_bytes, decode_image_to_rgba,
    encode_dynamic_image_best_png, scan_orphan_image_files, single_image_file_path,
    validate_image_file_name, ImageStore, StoredImage,
};
pub use watcher::{
    init, materialize_source, persist_and_notify, ListenStatusPayload, WatcherPause,
};
pub use write::{
    write_image_bytes_to_clipboard, write_plain_text_to_clipboard,
    write_plain_text_to_clipboard_with_mode, write_to_clipboard,
};

#[cfg(test)]
pub(crate) mod test_lock {
    use std::sync::{Mutex, MutexGuard};

    /// 系统剪贴板是单一全局资源，触碰它的测试不能并行（否则相互覆盖内容而 flaky）。
    /// 这些测试统一持有此锁串行执行，即使用默认多线程 runner 也稳定。
    static LOCK: Mutex<()> = Mutex::new(());

    /// 获取串行锁。即便上一个持锁测试 panic 导致锁中毒，也恢复使用——
    /// 锁仅用于串行化，内部 `()` 无状态可破坏。
    pub fn serial() -> MutexGuard<'static, ()> {
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
