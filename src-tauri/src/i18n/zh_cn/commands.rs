use crate::i18n::keys::CommandKey as Key;

/// 返回简体中文 Tauri 命令错误根因文案。
pub fn label(key: Key) -> &'static str {
    match key {
        Key::ClipboardGroupNotFound => "分组不存在",
        Key::DragSourceFilesMissing => "拖拽源文件已不存在",
        Key::DragSelectionEmpty => "未找到可拖拽的条目",
        Key::DragImageMissing => "图片文件已不存在",
        Key::DragTextEmpty => "文本内容为空",
        Key::ExportDirectoryNotFound => "导出的文件夹已不存在",
        Key::ExternalUrlUnsupported => "只能打开 http 或 https 开头的链接",
        Key::GroupExportSourcesMissing => "分组内的图片或源文件均已不存在",
        Key::OcrNotSupported => "当前系统不支持离线文字识别",
        Key::SaveGroupDialogTitle => "选择保存位置",
        Key::SelectedExportSourcesMissing => "所选条目中的图片或源文件均已不存在",
    }
}
