use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const THEME_PRESETS: &[&str] = &[
    "obsidian",
    "pine",
    "terracotta",
    "bronze",
    "slate",
    "vermilion",
    "celadon",
    "espresso",
    "olive",
    "plum",
    "custom",
];

const DEFAULT_THEME_PRESET: &str = "obsidian";
const DEFAULT_ACCENT_HEX: &str = "#111113";
const DEFAULT_WRITE_BUFFER_MB: u8 = 4;
const CONFIG_FILE_NAME: &str = "config.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictPolicy {
    Rename,
    Ask,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorMode {
    Light,
    Dark,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(alias = "device_name")]
    pub device_name: String,
    #[serde(alias = "save_dir")]
    pub save_dir: PathBuf,
    #[serde(alias = "theme_preset")]
    pub theme_preset: String,
    #[serde(alias = "custom_accent_hex")]
    pub custom_accent_hex: String,
    #[serde(alias = "color_mode")]
    pub color_mode: ColorMode,
    #[serde(alias = "mica_enabled")]
    pub mica_enabled: bool,
    #[serde(alias = "write_buffer_mb")]
    pub write_buffer_mb: u8,
    #[serde(alias = "conflict_policy")]
    pub conflict_policy: ConflictPolicy,
    #[serde(alias = "close_to_tray")]
    pub close_to_tray: bool,
    #[serde(alias = "mini_window_enabled")]
    pub mini_window_enabled: bool,
    pub autostart: bool,
    #[serde(alias = "clipboard_auto_sync")]
    pub clipboard_auto_sync: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            device_name: default_device_name(),
            save_dir: default_save_dir(),
            theme_preset: DEFAULT_THEME_PRESET.to_string(),
            custom_accent_hex: DEFAULT_ACCENT_HEX.to_string(),
            color_mode: ColorMode::System,
            mica_enabled: true,
            write_buffer_mb: DEFAULT_WRITE_BUFFER_MB,
            conflict_policy: ConflictPolicy::Rename,
            close_to_tray: true,
            mini_window_enabled: false,
            autostart: false,
            clipboard_auto_sync: false,
        }
    }
}

impl AppConfig {
    pub fn normalize(&mut self) {
        let trimmed_name = self.device_name.trim();
        if trimmed_name.is_empty() {
            self.device_name = default_device_name();
        } else if trimmed_name.len() != self.device_name.len() {
            self.device_name = trimmed_name.to_string();
        }

        if self.save_dir.as_os_str().is_empty() {
            self.save_dir = default_save_dir();
        }

        let preset = self.theme_preset.trim().to_ascii_lowercase();
        if THEME_PRESETS.contains(&preset.as_str()) {
            self.theme_preset = preset;
        } else {
            self.theme_preset = DEFAULT_THEME_PRESET.to_string();
        }

        let hex = self.custom_accent_hex.trim();
        if is_valid_hex_color(hex) {
            self.custom_accent_hex = hex.to_string();
        } else {
            self.custom_accent_hex = DEFAULT_ACCENT_HEX.to_string();
        }

        self.write_buffer_mb = match self.write_buffer_mb {
            2 => 2,
            _ => DEFAULT_WRITE_BUFFER_MB,
        };
    }
}

fn default_device_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "流匣电脑".to_string()
}

fn default_save_dir() -> PathBuf {
    for key in ["USERPROFILE", "HOME"] {
        if let Some(home) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            return PathBuf::from(home).join("Downloads").join("LiuXia");
        }
    }
    PathBuf::from("Downloads").join("LiuXia")
}

fn is_valid_hex_color(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

pub fn resolve_data_dir(exe_dir: &Path) -> PathBuf {
    if exe_dir.join("portable.flag").exists() {
        return exe_dir.join("data");
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(local).join("LiuXia");
    }
    if let Some(app_data) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(app_data).join("LiuXia");
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("LiuXia");
    }
    exe_dir.join("data")
}

pub fn load_or_default(data_dir: &Path) -> (AppConfig, bool) {
    let path = data_dir.join(CONFIG_FILE_NAME);
    let raw = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(err) if err.kind() == ErrorKind::NotFound => return (AppConfig::default(), false),
        Err(_) => {
            let _ = backup_corrupt(&path);
            return (AppConfig::default(), true);
        }
    };

    match serde_json::from_str::<AppConfig>(&raw) {
        Ok(mut cfg) => {
            cfg.normalize();
            (cfg, false)
        }
        Err(_) => {
            let _ = backup_corrupt(&path);
            (AppConfig::default(), true)
        }
    }
}

pub fn save_atomic(data_dir: &Path, cfg: &AppConfig) -> Result<(), String> {
    let mut normalized = cfg.clone();
    normalized.normalize();
    let json = serde_json::to_vec_pretty(&normalized)
        .map_err(|err| format!("序列化配置文件失败: {err}"))?;
    write_atomic(&data_dir.join(CONFIG_FILE_NAME), &json)
}

pub(crate) fn write_atomic(target: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("创建目录失败 ({}): {err}", parent.display()))?;
        }
    }

    let file_name = target
        .file_name()
        .ok_or_else(|| format!("无效文件路径: {}", target.display()))?;
    let tmp_path = target.with_file_name(format!(
        "{}.{}.tmp",
        file_name.to_string_lossy(),
        Uuid::new_v4().simple()
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(data)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败 ({}): {err}", tmp_path.display()));
    }

    if let Err(err) = replace_file(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换文件失败 ({}): {err}", target.display()));
    }

    Ok(())
}

pub(crate) fn backup_corrupt(target: &Path) -> Result<(), String> {
    let Some(file_name) = target.file_name() else {
        return Err(format!("无效文件路径: {}", target.display()));
    };
    let bak_path = target.with_file_name(format!("{}.bak", file_name.to_string_lossy()));

    if replace_file(target, &bak_path).is_ok() {
        return Ok(());
    }

    fs::copy(target, &bak_path)
        .map_err(|err| format!("备份损坏文件失败 ({}): {err}", bak_path.display()))?;
    let _ = fs::remove_file(target);
    Ok(())
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let from_wide: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to_wide: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();

    // SAFETY: both slices are NUL-terminated UTF-16 buffers valid for the duration of the call.
    let ok = unsafe {
        MoveFileExW(
            from_wide.as_ptr(),
            to_wide.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };

    if ok == 0 {
        Err(std::io::Error::last_os_error().to_string())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> Result<(), String> {
    fs::rename(from, to).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("liuxia-test-{}-{}", label, Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn test_portable_flag_selects_local_data_dir() {
        let exe_dir = TempDirGuard::new("portable");
        let expected_local =
            PathBuf::from(std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set")).join("LiuXia");
        assert_eq!(resolve_data_dir(exe_dir.path()), expected_local);

        fs::write(exe_dir.path().join("portable.flag"), b"").expect("write portable.flag");
        assert_eq!(resolve_data_dir(exe_dir.path()), exe_dir.path().join("data"));
    }

    #[test]
    fn test_config_defaults_match_spec() {
        let cfg = AppConfig::default();
        assert_eq!(cfg.theme_preset, "obsidian");
        assert_eq!(cfg.write_buffer_mb, 4);
        assert!(cfg.close_to_tray);
        assert!(!cfg.mini_window_enabled);
        assert!(!cfg.autostart);
        assert!(!cfg.clipboard_auto_sync);
        assert_eq!(cfg.conflict_policy, ConflictPolicy::Rename);
        assert_eq!(cfg.color_mode, ColorMode::System);
        assert!(cfg.mica_enabled);
        assert!(!cfg.device_name.trim().is_empty());
    }

    #[test]
    fn test_corrupted_config_recovers_and_backs_up() {
        let dir = TempDirGuard::new("corrupt-cfg");
        let cfg_path = dir.path().join("config.json");
        fs::write(&cfg_path, "{truncated").expect("write corrupted config");

        let (cfg, recovered) = load_or_default(dir.path());
        assert!(recovered);
        assert_eq!(cfg, AppConfig::default());

        let bak_path = dir.path().join("config.json.bak");
        assert!(bak_path.exists());
        assert_eq!(fs::read_to_string(&bak_path).expect("read bak"), "{truncated");
    }

    #[test]
    fn test_save_atomic_replaces_existing_and_validates_fields() {
        let dir = TempDirGuard::new("save-cfg");
        let mut cfg = AppConfig::default();
        cfg.theme_preset = "pine".to_string();
        cfg.write_buffer_mb = 2;
        save_atomic(dir.path(), &cfg).expect("initial save");

        let (loaded, recovered) = load_or_default(dir.path());
        assert!(!recovered);
        assert_eq!(loaded.theme_preset, "pine");
        assert_eq!(loaded.write_buffer_mb, 2);

        cfg.theme_preset = "neon-ai-blue".to_string();
        cfg.write_buffer_mb = 16;
        cfg.custom_accent_hex = "not-a-hex".to_string();
        save_atomic(dir.path(), &cfg).expect("overwrite save");

        let (loaded2, recovered2) = load_or_default(dir.path());
        assert!(!recovered2);
        assert_eq!(loaded2.theme_preset, "obsidian");
        assert_eq!(loaded2.write_buffer_mb, 4);
        assert_eq!(loaded2.custom_accent_hex, "#111113");
    }
}
