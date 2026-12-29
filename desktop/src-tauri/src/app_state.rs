use crate::clipboard::{ClipEntry, ClipboardService};
use crate::config::{AppConfig, ColorMode};
use crate::net::discovery::{DiscoveredPeer, DiscoveryService};
use crate::net::nic::enumerate_physical_lan_nics;
use crate::net::trust::{DeviceIdentity, TrustStore, TrustedPeer};
use crate::protocol::lan_v2::{IncomingOfferEvent, LanV2Node, TransferProgress};
use crate::protocol::legacy_http::{LegacyHttpClient, LegacyTarget};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;

pub const PROGRESS_THROTTLE_MS: u64 = 66; // ~15 Hz
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

pub const EVENT_TRANSFER_PROGRESS: &str = "liuxia://transfer-progress";
pub const EVENT_PEERS_UPDATED: &str = "liuxia://peers-updated";
pub const EVENT_CLIPBOARD_UPDATED: &str = "liuxia://clipboard-updated";
pub const EVENT_INCOMING_OFFER: &str = "liuxia://incoming-offer";
pub const EVENT_SAS_PROMPT: &str = "liuxia://sas-prompt";
pub const EVENT_NATIVE_DROP: &str = "liuxia://native-drop";
pub const EVENT_SESSION_UPDATED: &str = "liuxia://session-updated";
pub const EVENT_VAULT_PROGRESS: &str = "liuxia://vault-progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    DestroyToTray,
    ExitApp,
}

pub fn decide_close_action(close_to_tray: bool) -> CloseAction {
    if close_to_tray {
        CloseAction::DestroyToTray
    } else {
        CloseAction::ExitApp
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub summary: String,
}

fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn parse_github_release_json(
    raw_json: &str,
    current_version: &str,
) -> Result<ReleaseCheckResult, String> {
    #[derive(Deserialize)]
    struct GhRelease {
        tag_name: String,
        html_url: Option<String>,
        name: Option<String>,
    }

    let parsed: GhRelease =
        serde_json::from_str(raw_json).map_err(|err| format!("解析版本信息失败：{err}"))?;
    let latest_clean = parsed
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let current_clean = current_version
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let has_update = match (
        parse_semver_tuple(&latest_clean),
        parse_semver_tuple(&current_clean),
    ) {
        (Some(latest), Some(cur)) => latest > cur,
        _ => latest_clean != current_clean,
    };
    let release_url = parsed
        .html_url
        .filter(|u| u.starts_with("https://"))
        .unwrap_or_else(|| "https://github.com/hyfbba/liuxia/releases".to_string());
    let summary = if has_update {
        format!(
            "发现新版本 v{}（{}）",
            latest_clean,
            parsed.name.unwrap_or_else(|| parsed.tag_name.clone())
        )
    } else {
        format!("当前 v{} 已是最新版本", current_clean)
    };
    Ok(ReleaseCheckResult {
        current_version: current_clean,
        latest_version: latest_clean,
        has_update,
        release_url,
        summary,
    })
}

pub struct ProgressThrottler {
    last_emit_ms: HashMap<String, u64>,
}

impl Default for ProgressThrottler {
    fn default() -> Self {
        Self::new()
    }
}

impl ProgressThrottler {
    pub fn new() -> Self {
        Self {
            last_emit_ms: HashMap::new(),
        }
    }

    pub fn should_emit(&mut self, transfer_id: &str, status: &str, now_ms: u64) -> bool {
        let is_terminal = matches!(
            status,
            "completed" | "failed" | "cancelled" | "paused" | "rejected"
        );
        if is_terminal {
            self.last_emit_ms.remove(transfer_id);
            return true;
        }
        match self.last_emit_ms.get(transfer_id).copied() {
            None => {
                self.last_emit_ms.insert(transfer_id.to_string(), now_ms);
                true
            }
            Some(prev) if now_ms.saturating_sub(prev) >= PROGRESS_THROTTLE_MS => {
                self.last_emit_ms.insert(transfer_id.to_string(), now_ms);
                true
            }
            Some(_) => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSessionSummary {
    pub mode: String,
    pub peer_device_id: Option<String>,
    pub peer_name: Option<String>,
    pub peer_platform: Option<String>,
    pub address: Option<String>,
    pub rtt_ms: Option<u64>,
    pub trusted: bool,
}

impl Default for ActiveSessionSummary {
    fn default() -> Self {
        Self {
            mode: "none".to_string(),
            peer_device_id: None,
            peer_name: None,
            peer_platform: None,
            address: None,
            rtt_ms: None,
            trusted: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalQrInfo {
    pub qr_uri: String,
    pub pin: String,
    pub ips: Vec<String>,
    pub tcp_port: u16,
    pub cert_fp16: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SasPromptEvent {
    pub device_id: String,
    pub peer_name: String,
    pub sas_6: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDropEvent {
    pub window_label: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultProgressEvent {
    pub operation: String,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub config: AppConfig,
    pub device_id: String,
    pub cert_fp16: String,
    pub tcp_port: u16,
    pub portable_mode: bool,
    pub data_dir: String,
    pub peers: Vec<DiscoveredPeer>,
    pub trusted_peers: Vec<TrustedPeer>,
    pub active_session: ActiveSessionSummary,
    pub transfers: Vec<TransferProgress>,
    pub clipboard: Vec<ClipEntry>,
    pub pending_offers: Vec<IncomingOfferEvent>,
    pub pending_sas: Vec<SasPromptEvent>,
    pub memory_mb: f64,
    pub app_version: String,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub portable_mode: bool,
    pub exe_path: PathBuf,
    pub config: Mutex<AppConfig>,
    pub identity: DeviceIdentity,
    pub trust_store: Arc<Mutex<TrustStore>>,
    pub lan_v2: Arc<LanV2Node>,
    pub discovery: Mutex<Option<DiscoveryService>>,
    pub clipboard: Arc<ClipboardService>,
    pub legacy_session: tokio::sync::Mutex<Option<(LegacyTarget, LegacyHttpClient)>>,
    pub active_peer_id: Mutex<Option<String>>,
    pub active_legacy_summary: Mutex<Option<ActiveSessionSummary>>,
    pub peer_meta: Mutex<HashMap<String, (String, String, Option<u64>)>>,
    pub transfers: Mutex<HashMap<String, TransferProgress>>,
    pub throttler: Mutex<ProgressThrottler>,
    pub pending_offers: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    pub pending_offer_events: Mutex<HashMap<String, IncomingOfferEvent>>,
    pub pending_sas: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    pub pending_sas_events: Mutex<HashMap<String, SasPromptEvent>>,
    pub current_pin: Mutex<String>,
    pub app_handle: AppHandle,
}

impl AppState {
    pub fn emit_if_ui_open<S: Serialize + Clone>(&self, event: &str, payload: S) {
        if !self.app_handle.webview_windows().is_empty() {
            let _ = self.app_handle.emit(event, payload);
        }
    }

    pub fn record_transfer_progress(&self, progress: TransferProgress) {
        let now = now_epoch_ms();
        let transfer_id = progress.transfer_id.clone();
        let status = progress.status.clone();
        if let Ok(mut map) = self.transfers.lock() {
            map.insert(transfer_id.clone(), progress.clone());
            if map.len() > 64 {
                if let Some(oldest_done) = map
                    .iter()
                    .find(|(_, v)| matches!(v.status.as_str(), "completed" | "failed" | "cancelled"))
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_done);
                }
            }
        }
        let should = self
            .throttler
            .lock()
            .map(|mut t| t.should_emit(&transfer_id, &status, now))
            .unwrap_or(true);
        if should {
            self.emit_if_ui_open(EVENT_TRANSFER_PROGRESS, progress);
        }
    }

    pub fn active_session_summary(&self) -> ActiveSessionSummary {
        if let Ok(guard) = self.active_legacy_summary.lock() {
            if let Some(ref legacy) = *guard {
                return legacy.clone();
            }
        }
        let peer_id = self.active_peer_id.lock().ok().and_then(|g| g.clone());
        if let Some(id) = peer_id {
            let connected = self.lan_v2.connected_peer_ids();
            if connected.iter().any(|c| c == &id) {
                let (name, platform, rtt_ms) = self
                    .peer_meta
                    .lock()
                    .ok()
                    .and_then(|m| m.get(&id).cloned())
                    .unwrap_or_else(|| ("局域网设备".to_string(), "windows".to_string(), None));
                let trusted = self
                    .trust_store
                    .lock()
                    .ok()
                    .map(|s| s.list_peers().iter().any(|p| p.device_id == id))
                    .unwrap_or(false);
                return ActiveSessionSummary {
                    mode: "lan_v2".to_string(),
                    peer_device_id: Some(id),
                    peer_name: Some(name),
                    peer_platform: Some(platform),
                    address: None,
                    rtt_ms,
                    trusted,
                };
            }
        }
        ActiveSessionSummary::default()
    }

    pub fn local_qr_info(&self) -> LocalQrInfo {
        let nics = enumerate_physical_lan_nics();
        let ips_v4: Vec<std::net::Ipv4Addr> = nics.iter().map(|n| n.ip).collect();
        let pin = self
            .current_pin
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let qr_uri = self.lan_v2.build_qr(&ips_v4).unwrap_or_default();
        LocalQrInfo {
            qr_uri,
            pin,
            ips: ips_v4.iter().map(|ip| ip.to_string()).collect(),
            tcp_port: self.lan_v2.local_port(),
            cert_fp16: self.identity.cert_fp16.clone(),
        }
    }

    pub fn bootstrap_state(&self) -> BootstrapState {
        let config = self.config.lock().map(|g| g.clone()).unwrap_or_default();
        let peers = self
            .discovery
            .lock()
            .ok()
            .and_then(|d| d.as_ref().map(|s| s.list_peers()))
            .unwrap_or_default();
        let trusted_peers = self
            .trust_store
            .lock()
            .map(|s| s.list_peers())
            .unwrap_or_default();
        let transfers = self
            .transfers
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        BootstrapState {
            config,
            device_id: self.identity.device_id.clone(),
            cert_fp16: self.identity.cert_fp16.clone(),
            tcp_port: self.lan_v2.local_port(),
            portable_mode: self.portable_mode,
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            peers,
            trusted_peers,
            active_session: self.active_session_summary(),
            transfers,
            clipboard: self.clipboard.list_history(),
            pending_offers: self
                .pending_offer_events
                .lock()
                .map(|m| m.values().cloned().collect())
                .unwrap_or_default(),
            pending_sas: self
                .pending_sas_events
                .lock()
                .map(|m| m.values().cloned().collect())
                .unwrap_or_default(),
            memory_mb: get_process_memory_mb(),
            app_version: APP_VERSION.to_string(),
        }
    }

    pub fn refresh_discovery_standby(&self) {
        let has_windows = !self.app_handle.webview_windows().is_empty();
        if let Ok(guard) = self.discovery.lock() {
            if let Some(ref svc) = *guard {
                svc.set_standby_mode(!has_windows);
            }
        }
    }

    pub fn register_incoming_offer(&self, offer: IncomingOfferEvent, tx: oneshot::Sender<bool>) {
        if let Ok(mut pending) = self.pending_offers.lock() {
            pending.insert(offer.transfer_id.clone(), tx);
        }
        if let Ok(mut events) = self.pending_offer_events.lock() {
            events.insert(offer.transfer_id.clone(), offer.clone());
        }
        // Wake main window if hidden in tray; BootstrapState also hydrates pending offers once mounted.
        if self.app_handle.get_webview_window("main").is_none() {
            let _ = show_or_create_main_window(&self.app_handle);
        }
        let _ = self.app_handle.emit(EVENT_INCOMING_OFFER, offer);
    }

    pub fn register_sas_prompt(
        &self,
        device_id: String,
        peer_name: String,
        sas_6: String,
        tx: oneshot::Sender<bool>,
    ) {
        let prompt = SasPromptEvent {
            device_id: device_id.clone(),
            peer_name,
            sas_6,
        };
        if let Ok(mut pending) = self.pending_sas.lock() {
            pending.insert(device_id.clone(), tx);
        }
        if let Ok(mut events) = self.pending_sas_events.lock() {
            events.insert(device_id, prompt.clone());
        }
        if self.app_handle.get_webview_window("main").is_none() {
            let _ = show_or_create_main_window(&self.app_handle);
        }
        let _ = self.app_handle.emit(EVENT_SAS_PROMPT, prompt);
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut guard) = self.discovery.lock() {
            if let Some(svc) = guard.take() {
                svc.shutdown();
            }
        }
        self.clipboard.shutdown();
        let node = Arc::clone(&self.lan_v2);
        tauri::async_runtime::block_on(async move {
            node.shutdown().await;
        });
    }
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn apply_window_material(window: &WebviewWindow, cfg: &AppConfig) {
    #[cfg(windows)]
    {
        if cfg.mica_enabled {
            let dark_opt = match cfg.color_mode {
                ColorMode::Dark => Some(true),
                ColorMode::Light => Some(false),
                ColorMode::System => None,
            };
            let _ = window_vibrancy::apply_mica(window, dark_opt);
        } else {
            let _ = window_vibrancy::clear_mica(window);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, cfg);
    }
}

pub fn attach_window_handlers(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            if label == "main" {
                let close_to_tray = app
                    .try_state::<Arc<AppState>>()
                    .and_then(|s| s.config.lock().ok().map(|c| c.close_to_tray))
                    .unwrap_or(true);
                match decide_close_action(close_to_tray) {
                    CloseAction::DestroyToTray => {
                        api.prevent_close();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.destroy();
                        }
                        if let Some(state) = app.try_state::<Arc<AppState>>() {
                            state.refresh_discovery_standby();
                        }
                    }
                    CloseAction::ExitApp => {
                        api.prevent_close();
                        graceful_exit(&app);
                    }
                }
            } else if label == "mini" {
                api.prevent_close();
                if let Some(w) = app.get_webview_window("mini") {
                    let _ = w.destroy();
                }
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    if let Ok(mut cfg) = state.config.lock() {
                        cfg.mini_window_enabled = false;
                        let _ = crate::config::save_atomic(&state.data_dir, &cfg);
                    }
                    state.refresh_discovery_standby();
                }
            }
        }
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            let str_paths: Vec<String> = paths
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            if !str_paths.is_empty() {
                let _ = app.emit(
                    EVENT_NATIVE_DROP,
                    NativeDropEvent {
                        window_label: label.clone(),
                        paths: str_paths,
                    },
                );
            }
        }
        _ => {}
    });
}

pub fn show_or_create_main_window(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("main") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if let Some(state) = app.try_state::<Arc<AppState>>() {
            state.refresh_discovery_standby();
        }
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("流匣")
        .inner_size(920.0, 620.0)
        .min_inner_size(820.0, 560.0)
        .decorations(false)
        .transparent(true)
        .center()
        .build()
        .map_err(|err| format!("重建主窗口失败：{err}"))?;

    if let Some(state) = app.try_state::<Arc<AppState>>() {
        if let Ok(cfg) = state.config.lock() {
            apply_window_material(&window, &cfg);
        }
        state.refresh_discovery_standby();
    }
    attach_window_handlers(&window);
    let _ = window.set_focus();
    Ok(())
}

pub fn set_mini_window_visible(app: &AppHandle, show: bool) -> Result<bool, String> {
    if !show {
        if let Some(existing) = app.get_webview_window("mini") {
            let _ = existing.destroy();
        }
        if let Some(state) = app.try_state::<Arc<AppState>>() {
            if let Ok(mut cfg) = state.config.lock() {
                cfg.mini_window_enabled = false;
                let _ = crate::config::save_atomic(&state.data_dir, &cfg);
            }
            state.refresh_discovery_standby();
        }
        return Ok(false);
    }

    if let Some(existing) = app.get_webview_window("mini") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(true);
    }

    let window =
        WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html#/mini".into()))
            .title("流匣速传")
            .inner_size(280.0, 120.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .build()
            .map_err(|err| format!("创建迷你投递小窗失败：{err}"))?;

    if let Some(state) = app.try_state::<Arc<AppState>>() {
        if let Ok(mut cfg) = state.config.lock() {
            cfg.mini_window_enabled = true;
            apply_window_material(&window, &cfg);
            let _ = crate::config::save_atomic(&state.data_dir, &cfg);
        }
        state.refresh_discovery_standby();
    }
    attach_window_handlers(&window);
    Ok(true)
}

pub fn graceful_exit(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        state.shutdown_all();
    }
    app.exit(0);
}

pub fn get_process_memory_mb() -> f64 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;

        let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
        counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = unsafe {
            K32GetProcessMemoryInfo(
                GetCurrentProcess(),
                &mut counters as *mut PROCESS_MEMORY_COUNTERS,
                counters.cb,
            )
        };
        if ok != 0 {
            return (counters.WorkingSetSize as f64) / (1024.0 * 1024.0);
        }
    }
    0.0
}

pub fn sync_windows_autostart(enabled: bool, exe_path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
            REG_SZ,
        };

        fn wide_null(s: &str) -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(Some(0)).collect()
        }

        let subkey = wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
        let value_name = wide_null("LiuXiaDesktop");
        let mut hkey: HKEY = ptr::null_mut();
        let rc = unsafe { RegCreateKeyW(HKEY_CURRENT_USER, subkey.as_ptr(), &mut hkey) };
        if rc != 0 {
            return Err(format!("打开开机启动注册表项失败（错误码 {rc}）"));
        }
        struct KeyGuard(HKEY);
        impl Drop for KeyGuard {
            fn drop(&mut self) {
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
        let _guard = KeyGuard(hkey);

        if enabled {
            let quoted = format!("\"{}\"", exe_path.to_string_lossy());
            let data = wide_null(&quoted);
            let set_rc = unsafe {
                RegSetValueExW(
                    hkey,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr() as *const u8,
                    (data.len() * std::mem::size_of::<u16>()) as u32,
                )
            };
            if set_rc != 0 {
                return Err(format!("写入开机启动项失败（错误码 {set_rc}）"));
            }
        } else {
            // ERROR_FILE_NOT_FOUND (2) is fine when already absent
            let del_rc = unsafe { RegDeleteValueW(hkey, value_name.as_ptr()) };
            if del_rc != 0 && del_rc != 2 {
                return Err(format!("移除开机启动项失败（错误码 {del_rc}）"));
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (enabled, exe_path);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_progress_throttler_caps_at_15hz_and_flushes_terminal_state() {
        let mut throttler = ProgressThrottler::new();
        let mut emitted = 0usize;
        for i in 0..100u64 {
            if throttler.should_emit("tx-1", "transferring", 1000 + i / 5) {
                emitted += 1;
            }
        }
        assert_eq!(emitted, 1);
        assert!(throttler.should_emit("tx-1", "transferring", 1066));
        assert!(!throttler.should_emit("tx-1", "transferring", 1080));
        assert!(throttler.should_emit("tx-1", "completed", 1081));
        assert!(throttler.should_emit("tx-2", "failed", 1081));
        assert!(throttler.should_emit("tx-3", "cancelled", 1081));
        assert!(throttler.should_emit("tx-4", "paused", 1081));
    }

    #[test]
    fn test_tray_window_policy_destroys_webview_when_close_to_tray_enabled() {
        assert_eq!(decide_close_action(true), CloseAction::DestroyToTray);
        assert_eq!(decide_close_action(false), CloseAction::ExitApp);
    }

    #[test]
    fn test_github_release_parser_compares_semver_cleanly() {
        let json = r#"{
            "tag_name": "v1.1.0",
            "html_url": "https://github.com/hyfbba/liuxia/releases/tag/v1.1.0",
            "name": "流匣 v1.1.0"
        }"#;
        let newer = parse_github_release_json(json, "1.0.0").expect("parse");
        assert!(newer.has_update);
        assert_eq!(newer.latest_version, "1.1.0");

        let same = parse_github_release_json(
            r#"{"tag_name":"v1.0.0","html_url":"https://github.com/hyfbba/liuxia/releases/tag/v1.0.0","name":"v1.0.0"}"#,
            "1.0.0",
        )
        .expect("parse");
        assert!(!same.has_update);
    }

    #[test]
    fn test_ipc_json_uses_camel_case_for_all_bootstrap_structs() {
        let cfg = AppConfig::default();
        let cfg_val = serde_json::to_value(&cfg).expect("serialize config");
        assert!(cfg_val.get("themePreset").is_some(), "AppConfig must serialize camelCase: {cfg_val}");
        assert!(cfg_val.get("saveDir").is_some());
        assert!(cfg_val.get("closeToTray").is_some());
        assert!(cfg_val.get("clipboardAutoSync").is_some());

        let parsed: AppConfig = serde_json::from_str(
            r##"{"deviceName":"测试机","saveDir":"D:\\Recv","themePreset":"pine","customAccentHex":"#1A5D47","colorMode":"dark","micaEnabled":false,"writeBufferMb":2,"conflictPolicy":"ask","closeToTray":false,"miniWindowEnabled":true,"autostart":false,"clipboardAutoSync":true}"##
        ).expect("deserialize camelCase AppConfig");
        assert_eq!(parsed.theme_preset, "pine");
        assert_eq!(parsed.write_buffer_mb, 2);
        assert!(!parsed.close_to_tray);
        assert!(parsed.clipboard_auto_sync);

        let peer = DiscoveredPeer {
            device_id: "d1".into(),
            name: "PC".into(),
            platform: "windows".into(),
            tcp_port: 45881,
            cert_fp16: "0123456789abcdef".into(),
            lan_ips: vec![std::net::Ipv4Addr::new(192, 168, 1, 10)],
            caps: vec!["tls13".into()],
            last_seen_ms: 1,
        };
        let peer_val = serde_json::to_value(&peer).unwrap();
        assert!(peer_val.get("deviceId").is_some());
        assert!(peer_val.get("lanIps").is_some());
        assert!(peer_val.get("tcpPort").is_some());
        assert!(peer_val.get("certFp16").is_some());

        let trusted = TrustedPeer {
            device_id: "d1".into(),
            display_name: "Phone".into(),
            platform: "android".into(),
            cert_sha256: "a".repeat(64),
            auto_accept: true,
            sync_clipboard: true,
            last_seen_ms: 1,
        };
        let trusted_val = serde_json::to_value(&trusted).unwrap();
        assert!(trusted_val.get("displayName").is_some());
        assert!(trusted_val.get("certSha256").is_some());
        assert!(trusted_val.get("autoAccept").is_some());
        assert!(trusted_val.get("syncClipboard").is_some());

        let nic = crate::net::nic::LanNic {
            name: "以太网".into(),
            description: "Realtek".into(),
            ip: std::net::Ipv4Addr::new(192, 168, 1, 2),
            netmask: std::net::Ipv4Addr::new(255, 255, 255, 0),
            broadcast: std::net::Ipv4Addr::new(192, 168, 1, 255),
            link_speed_mbps: 1000,
            kind: crate::net::nic::NicKind::Ethernet,
        };
        let nic_val = serde_json::to_value(&nic).unwrap();
        assert!(nic_val.get("linkSpeedMbps").is_some());

        let orphan = crate::storage::resume_ledger::OrphanPart {
            path: PathBuf::from("a.liuxia.part"),
            size_bytes: 123,
            age_days: 9,
        };
        let orphan_val = serde_json::to_value(&orphan).unwrap();
        assert!(orphan_val.get("sizeBytes").is_some());
        assert!(orphan_val.get("ageDays").is_some());
    }
}
