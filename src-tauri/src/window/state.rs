use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, RwLock};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize};

use crate::core::Result;

const STATE_FILENAME: &str = "window-state.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct WindowStateStore {
    path: RwLock<PathBuf>,
    states: Mutex<HashMap<String, WindowState>>,
}

impl WindowStateStore {
    pub fn new(app: &AppHandle) -> Result<Self> {
        let dir = crate::core::paths::state_dir(app)?;

        fs::create_dir_all(&dir).with_context(|| format!("failed to create dir at {dir:?}"))?;

        let path = dir.join(STATE_FILENAME);

        let states = if path.exists() {
            match fs::read_to_string(&path) {
                Ok(content) => serde_json::from_str(&content).unwrap_or_else(|e| {
                    log::warn!("failed to parse window state at {path:?}, using defaults: {e}");
                    HashMap::new()
                }),
                Err(e) => {
                    log::warn!("failed to read window state at {path:?}, using defaults: {e}");
                    HashMap::new()
                }
            }
        } else {
            HashMap::new()
        };

        log::info!("window state store ready at {path:?}");
        Ok(Self {
            path: RwLock::new(path),
            states: Mutex::new(states),
        })
    }

    pub fn save(&self, label: &str, state: WindowState) -> Result<()> {
        let mut states = self.states.lock().unwrap_or_else(|poisoned| {
            log::error!("window state mutex poisoned on save, recovering");
            poisoned.into_inner()
        });
        states.insert(label.to_owned(), state);
        let json =
            serde_json::to_string_pretty(&*states).context("failed to serialize window states")?;
        let path = self.path();
        fs::write(&path, json)
            .with_context(|| format!("failed to write window state to {:?}", path))?;
        Ok(())
    }

    pub fn get(&self, label: &str) -> Option<WindowState> {
        let states = self.states.lock().unwrap_or_else(|poisoned| {
            log::error!("window state mutex poisoned on get, recovering");
            poisoned.into_inner()
        });
        states.get(label).cloned()
    }

    pub fn remove(&self, label: &str) -> Result<()> {
        let mut states = self.states.lock().unwrap_or_else(|poisoned| {
            log::error!("window state mutex poisoned on remove, recovering");
            poisoned.into_inner()
        });
        if states.remove(label).is_some() {
            let json = serde_json::to_string_pretty(&*states)
                .context("failed to serialize window states")?;
            let path = self.path();
            fs::write(&path, json)
                .with_context(|| format!("failed to write window state to {:?}", path))?;
        }
        Ok(())
    }

    /// 数据目录热切换后重新绑定窗口状态文件，并重新读取新目录里的状态。
    pub fn rebase(&self, app: &AppHandle) -> Result<()> {
        let dir = crate::core::paths::state_dir(app)?;
        fs::create_dir_all(&dir).with_context(|| format!("failed to create dir at {dir:?}"))?;
        let path = dir.join(STATE_FILENAME);
        let next_states = load_states(&path);

        *self.path.write().expect("window state path poisoned") = path;
        *self.states.lock().unwrap_or_else(|poisoned| {
            log::error!("window state mutex poisoned on rebase, recovering");
            poisoned.into_inner()
        }) = next_states;
        Ok(())
    }

    fn path(&self) -> PathBuf {
        self.path
            .read()
            .expect("window state path poisoned")
            .clone()
    }
}

fn load_states(path: &PathBuf) -> HashMap<String, WindowState> {
    if !path.exists() {
        return HashMap::new();
    }

    match fs::read_to_string(path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_else(|e| {
            log::warn!("failed to parse window state at {path:?}, using defaults: {e}");
            HashMap::new()
        }),
        Err(e) => {
            log::warn!("failed to read window state at {path:?}, using defaults: {e}");
            HashMap::new()
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct WindowBoundsSpec {
    min_width: u32,
    min_height: u32,
    default_width: u32,
    default_height: u32,
}

fn window_bounds_spec(label: &str) -> Option<WindowBoundsSpec> {
    match label {
        super::CLIPBOARD_WINDOW_LABEL => Some(WindowBoundsSpec {
            min_width: 410,
            min_height: 440,
            default_width: 410,
            default_height: 600,
        }),
        super::PREFERENCE_WINDOW_LABEL => Some(WindowBoundsSpec {
            min_width: 960,
            min_height: 600,
            default_width: 960,
            default_height: 600,
        }),
        super::IMAGE_VIEWER_WINDOW_LABEL => Some(WindowBoundsSpec {
            min_width: 560,
            min_height: 440,
            default_width: 920,
            default_height: 680,
        }),
        super::UPDATE_WINDOW_LABEL => Some(WindowBoundsSpec {
            min_width: 520,
            min_height: 230,
            default_width: 520,
            default_height: 230,
        }),
        // 临时浮窗与引导窗口不落盘几何状态，避免污染或跨分辨率错位。
        _ => None,
    }
}

fn is_valid_window_state(state: &WindowState, spec: WindowBoundsSpec, scale_factor: f64) -> bool {
    if state.width == 0 || state.height == 0 {
        return false;
    }
    if state.x <= -10_000 || state.y <= -10_000 {
        return false;
    }
    let scale = if scale_factor.is_finite() && scale_factor > 0.25 {
        scale_factor
    } else {
        1.0
    };
    let logical_w = state.width as f64 / scale;
    let logical_h = state.height as f64 / scale;
    let min_w = (spec.min_width as f64) * 0.8;
    let min_h = (spec.min_height as f64) * 0.8;
    logical_w >= min_w && logical_h >= min_h
}

/// 读取窗口当前的实时几何（`outer_position` + `inner_size`）并落盘。
/// 在隐藏 / 关闭 / 退出等可靠生命周期点调用即可捕获用户的移动与缩放。
pub fn save_window_state(app: &AppHandle, label: &str) -> Result<()> {
    let Some(spec) = window_bounds_spec(label) else {
        return Ok(());
    };
    if label == super::IMAGE_VIEWER_WINDOW_LABEL && super::is_image_viewer_pin_mode() {
        return Ok(());
    }

    let window = app
        .get_webview_window(label)
        .ok_or_else(|| anyhow::anyhow!("window not found: {label}"))?;

    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return Ok(());
    }

    let pos = window.outer_position().map_err(|e| anyhow::anyhow!(e))?;
    let size = window.inner_size().map_err(|e| anyhow::anyhow!(e))?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let candidate = WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    };

    if !is_valid_window_state(&candidate, spec, scale) {
        log::warn!(
            "skip saving invalid window state for {label}: {}x{} at ({}, {})",
            candidate.width,
            candidate.height,
            candidate.x,
            candidate.y
        );
        return Ok(());
    }

    let store = app.state::<WindowStateStore>();
    store.save(label, candidate)
}

/// 恢复窗口的尺寸 + 位置。无存档或存档异常时自愈并返回 `Ok(false)`。
///
/// 始终恢复存档尺寸；位置在恢复前校验是否仍位于可用显示器范围内：
/// 若上次所在显示器已被拔出，则 fallback 到当前光标所在屏幕的中心，
/// 避免窗口出现在不可见的虚拟坐标区域。
pub fn restore_window_state(app: &AppHandle, label: &str) -> Result<bool> {
    let Some(spec) = window_bounds_spec(label) else {
        return Ok(false);
    };

    let store = app.state::<WindowStateStore>();
    let Some(state) = store.get(label) else {
        return Ok(false);
    };

    let window = app
        .get_webview_window(label)
        .ok_or_else(|| anyhow::anyhow!("window not found: {label}"))?;
    let scale = window.scale_factor().unwrap_or(1.0);

    if !is_valid_window_state(&state, spec, scale) {
        log::warn!(
            "resetting corrupted window state for {label}: {}x{} at ({}, {})",
            state.width,
            state.height,
            state.x,
            state.y
        );
        if let Err(err) = store.remove(label) {
            log::warn!("failed to remove corrupted window state for {label}: {err}");
        }
        window
            .set_size(tauri::LogicalSize::new(
                f64::from(spec.default_width),
                f64::from(spec.default_height),
            ))
            .map_err(|e| anyhow::anyhow!(e))?;
        super::position::center_on_cursor_monitor(&window)?;
        return Ok(false);
    }

    window
        .set_size(PhysicalSize::new(state.width, state.height))
        .map_err(|e| anyhow::anyhow!(e))?;

    let monitors = window
        .available_monitors()
        .map_err(|e| anyhow::anyhow!(e))?;
    let on_screen = monitors.iter().any(|m| {
        let mx = m.position().x;
        let my = m.position().y;
        let mw = m.size().width as i32;
        let mh = m.size().height as i32;
        state.x >= mx && state.x < mx + mw && state.y >= my && state.y < my + mh
    });

    if on_screen {
        window
            .set_position(PhysicalPosition::new(state.x, state.y))
            .map_err(|e| anyhow::anyhow!(e))?;
    } else {
        super::position::center_on_cursor_monitor(&window)?;
    }

    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_zero_or_minimized_window_states() {
        let pref = window_bounds_spec(super::super::PREFERENCE_WINDOW_LABEL).unwrap();
        assert!(!is_valid_window_state(
            &WindowState {
                x: 1280,
                y: 800,
                width: 0,
                height: 0,
            },
            pref,
            1.0
        ));
        assert!(!is_valid_window_state(
            &WindowState {
                x: -32000,
                y: -32000,
                width: 960,
                height: 600,
            },
            pref,
            1.0
        ));
        assert!(!is_valid_window_state(
            &WindowState {
                x: 100,
                y: 100,
                width: 120,
                height: 80,
            },
            pref,
            1.0
        ));
        assert!(is_valid_window_state(
            &WindowState {
                x: 100,
                y: 100,
                width: 960,
                height: 600,
            },
            pref,
            1.0
        ));
    }

    #[test]
    fn skips_transient_overlay_windows_and_scales_dpi() {
        assert!(window_bounds_spec(super::super::CLIPBOARD_PREVIEW_WINDOW_LABEL).is_none());
        assert!(window_bounds_spec(super::super::ONBOARDING_WINDOW_LABEL).is_none());
        let pref = window_bounds_spec(super::super::PREFERENCE_WINDOW_LABEL).unwrap();
        // 150% DPI 下 1440x900 physical 等于 960x600 logical，合法；960x600 physical 等于 640x400 logical，过小。
        assert!(is_valid_window_state(
            &WindowState {
                x: 200,
                y: 200,
                width: 1440,
                height: 900,
            },
            pref,
            1.5
        ));
        assert!(!is_valid_window_state(
            &WindowState {
                x: 200,
                y: 200,
                width: 960,
                height: 600,
            },
            pref,
            1.5
        ));
    }
}
