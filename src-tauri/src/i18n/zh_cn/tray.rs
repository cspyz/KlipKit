use crate::i18n::keys::TrayKey as Key;

/// 返回简体中文系统托盘菜单文案。
pub fn label(key: Key) -> &'static str {
    match key {
        Key::Preference => "偏好设置",
        Key::ResumeListening => "恢复监听",
        Key::StopListening => "停止监听",
        Key::Pause5Minutes => "暂停监听 5 分钟",
        Key::Pause15Minutes => "暂停监听 15 分钟",
        Key::OpenSourceAddress => "开源地址",
        Key::CheckForUpdates => "检查更新",
        Key::Version => "版本",
        Key::Relaunch => "重启应用",
        Key::Exit => "退出应用",
    }
}
