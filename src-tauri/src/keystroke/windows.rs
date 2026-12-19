use anyhow::anyhow;
use std::mem::{size_of, zeroed};
use winapi::um::winuser::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL,
    VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN,
    VK_SHIFT,
};

use crate::core::error::Result;

/// V 键的虚拟键码，winapi 未直接导出。
const VK_V: u16 = 0x56;

fn is_vk_down(vk: i32) -> bool {
    ((unsafe { GetAsyncKeyState(vk) } as u16) & 0x8000) != 0
}

fn any_blocking_modifier_down() -> bool {
    [VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
        .into_iter()
        .any(is_vk_down)
}

fn wait_for_hotkey_modifiers_release() {
    for _ in 0..20 {
        if !any_blocking_modifier_down() {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

fn push_key_event(inputs: &mut Vec<INPUT>, vk: i32, key_up: bool) {
    let mut input: INPUT = unsafe { zeroed() };
    input.type_ = INPUT_KEYBOARD;
    unsafe {
        *input.u.ki_mut() = KEYBDINPUT {
            wVk: vk as u16,
            wScan: 0,
            dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
            time: 0,
            dwExtraInfo: 0,
        };
    }
    inputs.push(input);
}

/// 向系统事件队列投递一次 Ctrl+V，模拟「粘贴」。
///
/// 投递前先等待热键修饰键（Shift/Alt/Win）松开，超时仍按住则显式发送 KEYUP 清空修饰态，
/// 避免 `Alt+Shift+V` 之类全局热键与注入的 `Ctrl+V` 叠加成 `Ctrl+Alt+Shift+V` 失效。
pub fn simulate_paste() -> Result<()> {
    wait_for_hotkey_modifiers_release();

    let mut inputs: Vec<INPUT> = Vec::with_capacity(12);
    for vk in [
        VK_LSHIFT, VK_RSHIFT, VK_SHIFT, VK_LMENU, VK_RMENU, VK_MENU, VK_LWIN, VK_RWIN,
    ] {
        if is_vk_down(vk) {
            push_key_event(&mut inputs, vk, true);
        }
    }

    let ctrl_already_down =
        is_vk_down(VK_CONTROL) || is_vk_down(VK_LCONTROL) || is_vk_down(VK_RCONTROL);
    if !ctrl_already_down {
        push_key_event(&mut inputs, VK_CONTROL, false);
    }
    push_key_event(&mut inputs, i32::from(VK_V), false);
    push_key_event(&mut inputs, i32::from(VK_V), true);
    if !ctrl_already_down {
        push_key_event(&mut inputs, VK_CONTROL, true);
    }

    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_mut_ptr(),
            size_of::<INPUT>() as i32,
        )
    };
    if sent as usize != inputs.len() {
        return Err(anyhow!("SendInput injected {sent}/{} events", inputs.len()).into());
    }
    Ok(())
}
