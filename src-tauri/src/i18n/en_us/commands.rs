use crate::i18n::keys::CommandKey as Key;

/// 返回美式英文 Tauri 命令错误根因文案。
pub fn label(key: Key) -> &'static str {
    match key {
        Key::ClipboardGroupNotFound => "Group not found",
        Key::DragSourceFilesMissing => "The dragged source files no longer exist",
        Key::DragSelectionEmpty => "No draggable items found",
        Key::DragImageMissing => "The image file no longer exists",
        Key::DragTextEmpty => "Text content is empty",
        Key::ExportDirectoryNotFound => "The exported folder no longer exists",
        Key::ExternalUrlUnsupported => "Only links starting with http or https can be opened",
        Key::GroupExportSourcesMissing => {
            "All images or source files in this group no longer exist"
        }
        Key::OcrNotSupported => "Offline OCR is only supported on Windows",
        Key::SaveGroupDialogTitle => "Choose Save Location",
        Key::SelectedExportSourcesMissing => {
            "All images or source files in the selected items no longer exist"
        }
    }
}
