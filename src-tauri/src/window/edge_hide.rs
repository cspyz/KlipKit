//! 固定（Pin）状态下的窗口边缘自动贴边收起与悬停展开（Windows）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Manager, PhysicalPosition};

use crate::settings::SettingsStore;

#[cfg(target_os = "windows")]
use super::windows as win_platform;
use super::{is_clipboard_window_pinned, CLIPBOARD_WINDOW_LABEL};

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const POLL_INTERVAL_MS: u64 = 120;
const EDGE_THRESHOLD_PX: i32 = 16;
const PEEK_STRIP_PX: i32 = 6;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const HOVER_REVEAL_MARGIN_PX: i32 = 8;

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DockEdge {
    Left,
    Right,
    Top,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
struct DockedState {
    edge: DockEdge,
    restored_x: i32,
    restored_y: i32,
    tucked_x: i32,
    tucked_y: i32,
    work_left: i32,
    work_top: i32,
    work_right: i32,
    work_bottom: i32,
    width: i32,
    height: i32,
}

static DOCKED_STATE: LazyLock<Mutex<Option<DockedState>>> = LazyLock::new(|| Mutex::new(None));
static MONITOR_SPAWNED: AtomicBool = AtomicBool::new(false);

pub fn init(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    {
        if MONITOR_SPAWNED.swap(true, Ordering::AcqRel) {
            return;
        }
        let app_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(POLL_INTERVAL_MS));
            loop {
                ticker.tick().await;
                tick_windows(&app_handle);
            }
        });
    }

    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

/// 若窗口当前处于自动贴边隐藏态，立即恢复到原始可见坐标（防止关闭/拖拽/保存几何时记录离屏坐标）。
pub fn ensure_restored(app: &AppHandle) {
    let saved = {
        let mut guard = DOCKED_STATE.lock().unwrap_or_else(|p| p.into_inner());
        guard.take()
    };
    if let Some(docked) = saved {
        if let Some(window) = app.get_webview_window(CLIPBOARD_WINDOW_LABEL) {
            let _ =
                window.set_position(PhysicalPosition::new(docked.restored_x, docked.restored_y));
        }
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
struct RectI32 {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
struct WorkAreaBounds {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

/// 纯几何辅助：判断窗口是否紧贴左/右/上工作区边缘，若命中返回对应收起坐标。
#[allow(dead_code)]
fn compute_tucked_position(win: RectI32, work: WorkAreaBounds) -> Option<(DockEdge, i32, i32)> {
    if win.width <= PEEK_STRIP_PX * 2 || win.height <= PEEK_STRIP_PX * 2 {
        return None;
    }
    if (win.x - work.left).abs() <= EDGE_THRESHOLD_PX {
        return Some((DockEdge::Left, work.left - win.width + PEEK_STRIP_PX, win.y));
    }
    if ((win.x + win.width) - work.right).abs() <= EDGE_THRESHOLD_PX {
        return Some((DockEdge::Right, work.right - PEEK_STRIP_PX, win.y));
    }
    if (win.y - work.top).abs() <= EDGE_THRESHOLD_PX && win.y < work.bottom {
        return Some((DockEdge::Top, win.x, work.top - win.height + PEEK_STRIP_PX));
    }
    None
}

#[cfg(target_os = "windows")]
fn tick_windows(app: &AppHandle) {
    let enabled = app
        .try_state::<SettingsStore>()
        .is_some_and(|s| s.snapshot().clipboard.window.edge_auto_hide);

    if !enabled || !is_clipboard_window_pinned() {
        ensure_restored(app);
        return;
    }

    let Some(window) = app.get_webview_window(CLIPBOARD_WINDOW_LABEL) else {
        let _ = DOCKED_STATE
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        return;
    };

    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        ensure_restored(app);
        return;
    }

    if crate::menu::context_window::is_visible(app)
        || win_platform::is_clipboard_window_editing()
        || !super::should_auto_hide_clipboard_window()
    {
        return;
    }

    let Some((cursor_x, cursor_y)) = cursor_screen_pos() else {
        return;
    };

    let current_docked = { *DOCKED_STATE.lock().unwrap_or_else(|p| p.into_inner()) };

    if let Some(docked) = current_docked {
        let hit_strip = match docked.edge {
            DockEdge::Left => {
                cursor_x >= docked.work_left - HOVER_REVEAL_MARGIN_PX
                    && cursor_x <= docked.work_left + PEEK_STRIP_PX + HOVER_REVEAL_MARGIN_PX
                    && cursor_y >= docked.restored_y - HOVER_REVEAL_MARGIN_PX
                    && cursor_y <= docked.restored_y + docked.height + HOVER_REVEAL_MARGIN_PX
            }
            DockEdge::Right => {
                cursor_x >= docked.work_right - PEEK_STRIP_PX - HOVER_REVEAL_MARGIN_PX
                    && cursor_x <= docked.work_right + HOVER_REVEAL_MARGIN_PX
                    && cursor_y >= docked.restored_y - HOVER_REVEAL_MARGIN_PX
                    && cursor_y <= docked.restored_y + docked.height + HOVER_REVEAL_MARGIN_PX
            }
            DockEdge::Top => {
                cursor_y >= docked.work_top - HOVER_REVEAL_MARGIN_PX
                    && cursor_y <= docked.work_top + PEEK_STRIP_PX + HOVER_REVEAL_MARGIN_PX
                    && cursor_x >= docked.restored_x - HOVER_REVEAL_MARGIN_PX
                    && cursor_x <= docked.restored_x + docked.width + HOVER_REVEAL_MARGIN_PX
            }
        };

        // 如果用户没有悬停边缘提示条，检查窗口是否还停留在 tucked_x/tucked_y。
        if hit_strip {
            ensure_restored(app);
        } else if let Ok(pos) = window.outer_position() {
            if (pos.x - docked.tucked_x).abs() > 32 || (pos.y - docked.tucked_y).abs() > 32 {
                // 用户通过快捷键或代码重置了位置，清掉旧记录。
                let _ = DOCKED_STATE
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .take();
            }
        }
        return;
    }

    let Ok(pos) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let win_w = size.width as i32;
    let win_h = size.height as i32;

    let inside_window = cursor_x >= pos.x - HOVER_REVEAL_MARGIN_PX
        && cursor_x <= pos.x + win_w + HOVER_REVEAL_MARGIN_PX
        && cursor_y >= pos.y - HOVER_REVEAL_MARGIN_PX
        && cursor_y <= pos.y + win_h + HOVER_REVEAL_MARGIN_PX;
    if inside_window {
        return;
    }

    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let work = monitor.work_area();
    let work_left = work.position.x;
    let work_top = work.position.y;
    let work_right = work_left + work.size.width as i32;
    let work_bottom = work_top + work.size.height as i32;

    let Some((edge, tucked_x, tucked_y)) = compute_tucked_position(
        RectI32 {
            x: pos.x,
            y: pos.y,
            width: win_w,
            height: win_h,
        },
        WorkAreaBounds {
            left: work_left,
            top: work_top,
            right: work_right,
            bottom: work_bottom,
        },
    ) else {
        return;
    };

    let _ = win_platform::set_window_position_silently(&window, tucked_x, tucked_y);
    let mut guard = DOCKED_STATE.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(DockedState {
        edge,
        restored_x: pos.x,
        restored_y: pos.y,
        tucked_x,
        tucked_y,
        work_left,
        work_top,
        work_right,
        work_bottom,
        width: win_w,
        height: win_h,
    });
}

#[cfg(target_os = "windows")]
fn cursor_screen_pos() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT::default();
    unsafe { GetCursorPos(&mut pt) }.ok()?;
    Some((pt.x, pt.y))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_tucked_position_detects_left_right_and_top_edges() {
        let work = WorkAreaBounds {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        assert_eq!(
            compute_tucked_position(
                RectI32 {
                    x: 4,
                    y: 120,
                    width: 360,
                    height: 600
                },
                work
            ),
            Some((DockEdge::Left, -360 + PEEK_STRIP_PX, 120))
        );
        assert_eq!(
            compute_tucked_position(
                RectI32 {
                    x: 1558,
                    y: 120,
                    width: 360,
                    height: 600
                },
                work
            ),
            Some((DockEdge::Right, 1920 - PEEK_STRIP_PX, 120))
        );
        assert_eq!(
            compute_tucked_position(
                RectI32 {
                    x: 400,
                    y: 8,
                    width: 360,
                    height: 600
                },
                work
            ),
            Some((DockEdge::Top, 400, -600 + PEEK_STRIP_PX))
        );
        assert_eq!(
            compute_tucked_position(
                RectI32 {
                    x: 400,
                    y: 200,
                    width: 360,
                    height: 600
                },
                work
            ),
            None
        );
    }
}
