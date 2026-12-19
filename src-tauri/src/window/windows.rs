//! Windows 窗口管理：剪贴板窗口默认不可聚焦，输入控件编辑期间临时恢复可聚焦。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsWindow, SetForegroundWindow};

use super::{
    get_window, is_clipboard_window_pinned, CLIPBOARD_WINDOW_LABEL, IMAGE_VIEWER_WINDOW_LABEL,
    ONBOARDING_WINDOW_LABEL, PREFERENCE_WINDOW_LABEL, UPDATE_WINDOW_LABEL,
};
use crate::core::Result;
use crate::{keyboard, mouse};

static PRE_EDIT_FOREGROUND_HWND: Mutex<Option<isize>> = Mutex::new(None);
static CLIPBOARD_WINDOW_EDITING: AtomicBool = AtomicBool::new(false);

/// 返回剪贴板窗口当前是否处于可聚焦输入编辑态。
pub fn is_clipboard_window_editing() -> bool {
    CLIPBOARD_WINDOW_EDITING.load(Ordering::Relaxed)
}

fn any_secondary_blocking_window_visible(app_handle: &AppHandle) -> bool {
    [
        PREFERENCE_WINDOW_LABEL,
        IMAGE_VIEWER_WINDOW_LABEL,
        ONBOARDING_WINDOW_LABEL,
        UPDATE_WINDOW_LABEL,
    ]
    .iter()
    .any(|label| {
        app_handle
            .get_webview_window(label)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false)
    })
}

/// 统一同步 Windows 全局导航键盘钩子：
/// 仅当剪贴板主窗口可见、未固定、未处于编辑态、且没有其它交互窗口（偏好设置/图片查看器/引导/更新）可见时才启用。
pub fn sync_clipboard_navigation_keys(app_handle: &AppHandle) {
    let clipboard_visible = app_handle
        .get_webview_window(CLIPBOARD_WINDOW_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    let should_enable = clipboard_visible
        && !is_clipboard_window_pinned()
        && !is_clipboard_window_editing()
        && !any_secondary_blocking_window_visible(app_handle);

    if should_enable {
        keyboard::enable_navigation_keys(app_handle);
    } else {
        keyboard::disable_navigation_keys();
    }
}

pub fn show_window(app_handle: &AppHandle, label: &str) -> Result<()> {
    let window = get_window(app_handle, label)?;
    if label == CLIPBOARD_WINDOW_LABEL {
        CLIPBOARD_WINDOW_EDITING.store(false, Ordering::Relaxed);
        window
            .set_focusable(false)
            .map_err(|e| anyhow::anyhow!(e))?;
        clear_pre_edit_foreground();
    }

    if let Err(err) = window.unminimize() {
        log::warn!("unminimize window failed for {label}: {err}");
    }
    window.show().map_err(|e| anyhow::anyhow!(e))?;

    if label == CLIPBOARD_WINDOW_LABEL {
        mouse::enable_outside_click_hide(app_handle);
    } else {
        if let Err(err) = window.set_focus() {
            log::warn!("focus window failed for {label}: {err}");
        }
        bring_window_to_front(&window);
    }

    sync_clipboard_navigation_keys(app_handle);
    Ok(())
}

/// 将次级窗口提到 Z 序最前；当窗口本身未开启置顶且剪贴板主窗口处于置顶/无焦点状态时，
/// 仅靠 `set_focus` 可能被前台锁忽略，短切 TOPMOST/NOTOPMOST 可稳定拉到前排。
fn bring_window_to_front(window: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };

    if window.is_always_on_top().unwrap_or(false) {
        return;
    }

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0 as isize);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        let _ = SetWindowPos(
            hwnd,
            HWND_NOTOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
    }
}

pub fn set_clipboard_window_editing(app_handle: &AppHandle, editing: bool) -> Result<()> {
    let window = get_window(app_handle, CLIPBOARD_WINDOW_LABEL)?;
    let raw_hwnd = window.hwnd().map_err(|e| anyhow::anyhow!(e))?;
    let hwnd = HWND(raw_hwnd.0 as isize);

    CLIPBOARD_WINDOW_EDITING.store(editing, Ordering::Relaxed);

    if editing {
        remember_pre_edit_foreground(hwnd);
        sync_clipboard_navigation_keys(app_handle);
        window.set_focusable(true).map_err(|e| anyhow::anyhow!(e))?;
        window.set_focus().map_err(|e| anyhow::anyhow!(e))?;

        return Ok(());
    }

    let should_restore_foreground = unsafe { GetForegroundWindow() == hwnd };
    window
        .set_focusable(false)
        .map_err(|e| anyhow::anyhow!(e))?;

    if window.is_visible().unwrap_or(false) {
        mouse::enable_outside_click_hide(app_handle);
    }
    sync_clipboard_navigation_keys(app_handle);

    if should_restore_foreground {
        restore_pre_edit_foreground(hwnd);
    } else {
        clear_pre_edit_foreground();
    }

    Ok(())
}

pub fn hide_window(app_handle: &AppHandle, label: &str) -> Result<()> {
    let window = get_window(app_handle, label)?;
    window.hide().map_err(|e| anyhow::anyhow!(e))?;
    if label == CLIPBOARD_WINDOW_LABEL {
        CLIPBOARD_WINDOW_EDITING.store(false, Ordering::Relaxed);
        if let Err(err) = window.set_focusable(false) {
            log::warn!("reset clipboard window focusable on hide failed: {err:?}");
        }
        clear_pre_edit_foreground();
        mouse::disable_outside_click_hide();
        crate::menu::context_window::hide(app_handle);
    }
    sync_clipboard_navigation_keys(app_handle);

    Ok(())
}

fn remember_pre_edit_foreground(clipboard_hwnd: HWND) {
    let mut guard = PRE_EDIT_FOREGROUND_HWND
        .lock()
        .expect("pre edit foreground hwnd poisoned");
    if guard.is_some() {
        return;
    }

    let foreground = unsafe { GetForegroundWindow() };
    if foreground.0 == 0 || foreground == clipboard_hwnd {
        return;
    }

    *guard = Some(foreground.0);
}

fn restore_pre_edit_foreground(clipboard_hwnd: HWND) {
    let previous = PRE_EDIT_FOREGROUND_HWND
        .lock()
        .expect("pre edit foreground hwnd poisoned")
        .take();
    let Some(previous) = previous else {
        return;
    };

    let previous_hwnd = HWND(previous);
    if previous_hwnd == clipboard_hwnd || !unsafe { IsWindow(previous_hwnd).as_bool() } {
        return;
    }

    if !unsafe { SetForegroundWindow(previous_hwnd).as_bool() } {
        log::debug!("restore pre-edit foreground window was rejected by Windows");
    }
}

fn clear_pre_edit_foreground() {
    PRE_EDIT_FOREGROUND_HWND
        .lock()
        .expect("pre edit foreground hwnd poisoned")
        .take();
}

pub fn show_taskbar_icon(app_handle: &AppHandle, visible: bool) -> Result<()> {
    let window = get_window(app_handle, CLIPBOARD_WINDOW_LABEL)?;
    window
        .set_skip_taskbar(!visible)
        .map_err(|e| anyhow::anyhow!(e))?;
    Ok(())
}

/// 通过 Win32 分层窗口设置透明度（`percent` 范围 20..=100）；100% 时移除多余分层样式，保持 DirectComposition 快路径。
pub fn set_window_opacity(app_handle: &AppHandle, label: &str, percent: u8) -> Result<()> {
    use windows::Win32::Foundation::{COLORREF, HWND};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos,
        GWL_EXSTYLE, LWA_ALPHA, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, WS_EX_LAYERED,
    };

    let Some(window) = app_handle.get_webview_window(label) else {
        return Ok(());
    };
    let clamped = percent.clamp(20, 100);
    let win_clone = window.clone();

    window
        .run_on_main_thread(move || {
            let Ok(raw_hwnd) = win_clone.hwnd() else {
                return;
            };
            let hwnd = HWND(raw_hwnd.0 as isize);
            unsafe {
                let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let layered = WS_EX_LAYERED.0 as isize;
                if clamped >= 100 {
                    if (ex_style & layered) != 0 {
                        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
                        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style & !layered);
                        let _ = SetWindowPos(
                            hwnd,
                            HWND(0),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_NOZORDER
                                | SWP_NOACTIVATE
                                | SWP_FRAMECHANGED,
                        );
                    }
                    return;
                }

                let alpha = ((u32::from(clamped) * 255) / 100).min(255) as u8;
                if (ex_style & layered) == 0 {
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | layered);
                }
                let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA);
            }
        })
        .map_err(|e| anyhow::anyhow!("set_window_opacity schedule failed: {e}"))?;

    Ok(())
}

/// 静默移动窗口位置而不抢占焦点或重排 Z 序，供边缘贴边停靠使用。
pub fn set_window_position_silently(window: &tauri::WebviewWindow, x: i32, y: i32) -> Result<()> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
    };

    let raw_hwnd = window.hwnd().map_err(|e| anyhow::anyhow!(e))?;
    let hwnd = HWND(raw_hwnd.0 as isize);
    unsafe {
        SetWindowPos(
            hwnd,
            HWND(0),
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        )
        .map_err(|e| anyhow::anyhow!("SetWindowPos silent move failed: {e}"))?;
    }
    Ok(())
}
