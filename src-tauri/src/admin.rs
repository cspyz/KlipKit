//! Windows administrator launch support.
//!
//! The persistent setting records intent. The current process token remains the
//! source of truth for whether the app is actually elevated.

#[cfg(target_os = "windows")]
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
use anyhow::Context;
#[cfg(target_os = "windows")]
use serde::Deserialize;

#[cfg(target_os = "windows")]
use crate::core::windows_args;
use crate::core::{AppError, Result};

#[cfg(target_os = "windows")]
const ADMIN_RESTARTED_ARG: &str = "--klipkit-admin-restarted";
#[cfg(target_os = "windows")]
const TASK_NAME: &str = "KlipKitAdmin";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(target_os = "windows")]
const SETTINGS_FILENAME: &str = "settings.json";
#[cfg(target_os = "windows")]
const STORAGE_MANIFEST_FILENAME: &str = "storage.json";
#[cfg(target_os = "windows")]
const DEV_ENV_DIR: &str = "dev";
#[cfg(target_os = "windows")]
const PROD_ENV_DIR: &str = "prod";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminLaunchStatus {
    pub configured: bool,
    pub running_as_admin: bool,
    pub task_ready: bool,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct EarlySettings {
    general: EarlyGeneral,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct EarlyGeneral {
    run_as_admin: bool,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageManifest {
    data_dir: PathBuf,
    environment: String,
    version: u16,
}

pub fn status(configured: bool) -> AdminLaunchStatus {
    AdminLaunchStatus {
        configured,
        running_as_admin: is_running_as_admin(),
        task_ready: is_scheduled_task_ready(),
    }
}

#[cfg(target_os = "windows")]
pub fn is_running_as_admin() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token_handle = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token_handle).is_err() {
            return false;
        }

        let mut elevation = TOKEN_ELEVATION::default();
        let mut return_length = 0_u32;
        let result = GetTokenInformation(
            token_handle,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut return_length,
        );

        let _ = CloseHandle(token_handle);

        result.is_ok() && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_running_as_admin() -> bool {
    false
}

pub fn is_scheduled_task_ready() -> bool {
    #[cfg(target_os = "windows")]
    {
        is_scheduled_task_exists() && is_scheduled_task_path_valid()
    }

    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn sync_scheduled_task(configured: bool) {
    #[cfg(target_os = "windows")]
    {
        if configured && is_running_as_admin() {
            if let Err(err) = create_scheduled_task() {
                log::warn!("sync admin scheduled task failed: {err}");
            }
            return;
        }

        if !configured && is_running_as_admin() {
            if let Err(err) = delete_scheduled_task() {
                log::warn!("delete admin scheduled task failed: {err}");
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = configured;
    }
}

pub fn launch_elevated_current_process() -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        if try_launch_elevated_current_process() {
            return Ok(());
        }

        Err(AppError::Other(anyhow::anyhow!(
            "administrator permission request was cancelled or failed"
        )))
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err(AppError::Other(anyhow::anyhow!(
            "administrator launch is only available on Windows"
        )))
    }
}

pub fn handle_startup_auto_elevation() {
    #[cfg(target_os = "windows")]
    {
        if cfg!(debug_assertions) {
            return;
        }

        let Ok(configured) = early_run_as_admin_enabled() else {
            return;
        };
        if !configured {
            return;
        }

        if is_running_as_admin() {
            if let Err(err) = create_scheduled_task() {
                log::warn!("startup admin scheduled task sync failed: {err}");
            }
            return;
        }

        if has_admin_restart_marker() {
            return;
        }

        if try_launch_elevated_current_process() {
            std::process::exit(0);
        }
    }
}

#[cfg(target_os = "windows")]
fn is_scheduled_task_exists() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let output = Command::new("schtasks")
        .args(["/Query", "/TN", TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    matches!(output, Ok(output) if output.status.success())
}

#[cfg(target_os = "windows")]
fn is_scheduled_task_path_valid() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let Ok(current_exe) = std::env::current_exe() else {
        return false;
    };
    let output = Command::new("schtasks")
        .args(["/Query", "/TN", TASK_NAME, "/XML"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(output) = output else {
        return false;
    };
    if !output.status.success() {
        return false;
    }

    let xml = decode_schtasks_output(&output.stdout);
    is_scheduled_task_xml_valid(&xml, &current_exe)
}

#[cfg(target_os = "windows")]
fn create_scheduled_task() -> Result<()> {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let exe = std::env::current_exe().context("failed to resolve current executable")?;
    let action = scheduled_task_action(&exe);

    let _ = Command::new("schtasks")
        .args(["/Delete", "/TN", TASK_NAME, "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let output = Command::new("schtasks")
        .args([
            "/Create", "/TN", TASK_NAME, "/TR", &action, "/SC", "ONCE", "/ST", "00:00", "/RL",
            "HIGHEST", "/F",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("failed to create administrator launch task")?;

    if !output.status.success() {
        let stderr = decode_schtasks_output(&output.stderr).trim().to_owned();
        let stdout = decode_schtasks_output(&output.stdout).trim().to_owned();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(AppError::Other(anyhow::anyhow!(
            "failed to create administrator launch task: {detail}"
        )));
    }

    let query_output = Command::new("schtasks")
        .args(["/Query", "/TN", TASK_NAME, "/XML"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("failed to query created administrator launch task XML")?;

    if !query_output.status.success() {
        let stderr = decode_schtasks_output(&query_output.stderr)
            .trim()
            .to_owned();
        let stdout = decode_schtasks_output(&query_output.stdout)
            .trim()
            .to_owned();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(AppError::Other(anyhow::anyhow!(
            "failed to read administrator launch task XML: {detail}"
        )));
    }

    let raw_xml = decode_schtasks_output(&query_output.stdout);
    let patched_xml = patch_scheduled_task_xml(&raw_xml);
    let encoded_xml = encode_task_xml_utf16le(&patched_xml);

    let mut temp_file = tempfile::Builder::new()
        .prefix("klipkit-admin-task-")
        .suffix(".xml")
        .tempfile()
        .context("failed to create temporary scheduled task XML file")?;
    temp_file
        .write_all(&encoded_xml)
        .context("failed to write temporary scheduled task XML file")?;
    temp_file
        .flush()
        .context("failed to flush temporary scheduled task XML file")?;

    let xml_path = temp_file.path().to_string_lossy().into_owned();
    let import_output = Command::new("schtasks")
        .args(["/Create", "/TN", TASK_NAME, "/XML", &xml_path, "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("failed to import patched administrator launch task XML")?;

    if !import_output.status.success() {
        let stderr = decode_schtasks_output(&import_output.stderr)
            .trim()
            .to_owned();
        let stdout = decode_schtasks_output(&import_output.stdout)
            .trim()
            .to_owned();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(AppError::Other(anyhow::anyhow!(
            "failed to configure administrator launch task power/instance policy: {detail}"
        )));
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn delete_scheduled_task() -> Result<()> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let _ = Command::new("schtasks")
        .args(["/Delete", "/TN", TASK_NAME, "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("failed to delete administrator launch task")?;

    Ok(())
}

#[cfg(target_os = "windows")]
fn run_via_scheduled_task() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let output = Command::new("schtasks")
        .args(["/Run", "/TN", TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    matches!(output, Ok(output) if output.status.success())
}

#[cfg(target_os = "windows")]
fn try_launch_elevated_current_process() -> bool {
    if can_use_scheduled_task_for_current_args()
        && is_scheduled_task_exists()
        && is_scheduled_task_path_valid()
        && run_via_scheduled_task()
    {
        return true;
    }

    try_launch_with_uac()
}

#[cfg(target_os = "windows")]
fn try_launch_with_uac() -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let params = restart_args()
        .into_iter()
        .map(|arg| windows_args::quote_arg(&arg))
        .collect::<Vec<_>>()
        .join(" ");

    let operation = wide_null("runas");
    let file: Vec<u16> = exe
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let params = wide_null(&params);

    unsafe {
        let result = ShellExecuteW(
            None,
            PCWSTR(operation.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR(std::ptr::null()),
            SW_SHOWNORMAL,
        );

        result.0 as usize > 32
    }
}

#[cfg(target_os = "windows")]
fn early_run_as_admin_enabled() -> Result<bool> {
    let Some(base) = std::env::var_os("LOCALAPPDATA") else {
        return Ok(false);
    };

    let bootstrap = PathBuf::from(base)
        .join("com.cspyz.klipkit")
        .join(env_dir());
    let data_dir = early_data_dir(&bootstrap)?;
    let settings_path = data_dir.join("config").join(SETTINGS_FILENAME);
    if !settings_path.exists() {
        return Ok(false);
    }

    let content = std::fs::read_to_string(&settings_path)
        .with_context(|| format!("failed to read early settings at {settings_path:?}"))?;
    let settings: EarlySettings =
        serde_json::from_str(&content).context("failed to parse early settings")?;

    Ok(settings.general.run_as_admin)
}

#[cfg(target_os = "windows")]
fn early_data_dir(bootstrap: &Path) -> Result<PathBuf> {
    let default = bootstrap.to_path_buf();
    let manifest_path = bootstrap.join(STORAGE_MANIFEST_FILENAME);
    if !manifest_path.exists() {
        return Ok(default);
    }

    let content = std::fs::read_to_string(&manifest_path)
        .with_context(|| format!("failed to read storage manifest at {manifest_path:?}"))?;
    let manifest: StorageManifest =
        serde_json::from_str(&content).context("failed to parse storage manifest")?;
    if manifest.version != 1 || manifest.environment != env_dir() || !manifest.data_dir.exists() {
        return Ok(default);
    }

    Ok(manifest.data_dir)
}

#[cfg(target_os = "windows")]
fn scheduled_task_action(exe: &Path) -> String {
    format!(
        "{} {}",
        windows_args::quote_arg(exe.to_string_lossy()),
        windows_args::quote_arg(ADMIN_RESTARTED_ARG)
    )
}

#[cfg(target_os = "windows")]
fn can_use_scheduled_task_for_current_args() -> bool {
    std::env::args()
        .skip(1)
        .all(|arg| arg == ADMIN_RESTARTED_ARG)
}

#[cfg(target_os = "windows")]
fn has_admin_restart_marker() -> bool {
    std::env::args().any(|arg| arg == ADMIN_RESTARTED_ARG)
}

#[cfg(target_os = "windows")]
fn restart_args() -> Vec<String> {
    let mut args = std::env::args()
        .skip(1)
        .filter(|arg| arg != ADMIN_RESTARTED_ARG)
        .collect::<Vec<_>>();
    args.push(ADMIN_RESTARTED_ARG.to_owned());
    args
}

#[cfg(target_os = "windows")]
fn env_dir() -> &'static str {
    if cfg!(dev) {
        DEV_ENV_DIR
    } else {
        PROD_ENV_DIR
    }
}

#[cfg(target_os = "windows")]
fn wide_null(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
fn decode_schtasks_output(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 2 && bytes[1] == 0 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

#[cfg(target_os = "windows")]
fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(target_os = "windows")]
fn replace_or_insert_xml_setting(xml: &str, tag: &str, desired_value: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    if let Some(start) = xml.find(&open) {
        let value_start = start + open.len();
        if let Some(rel_end) = xml[value_start..].find(&close) {
            let value_end = value_start + rel_end;
            let mut updated = String::with_capacity(xml.len() + desired_value.len());
            updated.push_str(&xml[..value_start]);
            updated.push_str(desired_value);
            updated.push_str(&xml[value_end..]);
            return updated;
        }
    }

    if let Some(settings_end) = xml.find("</Settings>") {
        let mut updated =
            String::with_capacity(xml.len() + open.len() + desired_value.len() + close.len() + 6);
        updated.push_str(&xml[..settings_end]);
        updated.push_str("  ");
        updated.push_str(&open);
        updated.push_str(desired_value);
        updated.push_str(&close);
        updated.push('\n');
        updated.push_str(&xml[settings_end..]);
        return updated;
    }

    xml.to_owned()
}

#[cfg(target_os = "windows")]
fn patch_scheduled_task_xml(xml: &str) -> String {
    let mut patched = xml.to_owned();
    patched = replace_or_insert_xml_setting(&patched, "DisallowStartIfOnBatteries", "false");
    patched = replace_or_insert_xml_setting(&patched, "StopIfGoingOnBatteries", "false");
    patched = replace_or_insert_xml_setting(&patched, "MultipleInstancesPolicy", "Parallel");
    patched = replace_or_insert_xml_setting(&patched, "ExecutionTimeLimit", "PT0S");
    patched
}

#[cfg(target_os = "windows")]
fn encode_task_xml_utf16le(xml: &str) -> Vec<u8> {
    let normalized = xml
        .replace("encoding=\"UTF-8\"", "encoding=\"UTF-16\"")
        .replace("encoding=\"utf-8\"", "encoding=\"UTF-16\"");
    let mut out = Vec::with_capacity(2 + normalized.len() * 2);
    out.extend_from_slice(&[0xFF, 0xFE]);
    for unit in normalized.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

#[cfg(target_os = "windows")]
fn is_scheduled_task_xml_valid(xml: &str, current_exe: &Path) -> bool {
    let lower = xml.to_lowercase();
    let exe_lower = current_exe.to_string_lossy().to_lowercase();
    let exe_escaped = xml_escape(&exe_lower);
    let has_matching_command = lower.contains(&format!("<command>{exe_escaped}</command>"))
        || lower.contains(&format!("<command>\"{exe_escaped}\"</command>"))
        || lower.contains(&format!("<command>{exe_lower}</command>"))
        || lower.contains(&format!("<command>\"{exe_lower}\"</command>"));

    has_matching_command
        && lower.contains("<disallowstartifonbatteries>false</disallowstartifonbatteries>")
        && lower.contains("<stopifgoingonbatteries>false</stopifgoingonbatteries>")
        && lower.contains("<multipleinstancespolicy>parallel</multipleinstancespolicy>")
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const LEGACY_TASK_XML: &str = "\
<?xml version=\"1.0\" encoding=\"UTF-16\"?>
<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>true</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT72H</ExecutionTimeLimit>
  </Settings>
  <Actions Context=\"Author\">
    <Exec>
      <Command>E:\\KlipKit\\KlipKit.exe</Command>
      <Arguments>--klipkit-admin-restarted</Arguments>
    </Exec>
  </Actions>
</Task>";

    #[test]
    fn scheduled_task_xml_disables_battery_limits_and_enables_parallel_instances() {
        let exe = PathBuf::from(r"E:\KlipKit\KlipKit.exe");
        assert!(!is_scheduled_task_xml_valid(LEGACY_TASK_XML, &exe));

        let patched = patch_scheduled_task_xml(LEGACY_TASK_XML);
        assert!(is_scheduled_task_xml_valid(&patched, &exe));
        assert!(patched.contains("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));

        let bytes = encode_task_xml_utf16le(&patched);
        assert_eq!(&bytes[..2], &[0xFF, 0xFE]);
        let round_trip = decode_schtasks_output(&bytes);
        assert!(is_scheduled_task_xml_valid(&round_trip, &exe));
    }

    #[test]
    fn scheduled_task_xml_validation_requires_matching_executable_path() {
        let patched = patch_scheduled_task_xml(LEGACY_TASK_XML);
        let other_exe = PathBuf::from(r"D:\Other\KlipKit.exe");
        assert!(!is_scheduled_task_xml_valid(&patched, &other_exe));
    }
}
