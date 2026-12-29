use crate::app_state::{
    apply_window_material, decide_close_action, get_process_memory_mb, graceful_exit,
    now_epoch_ms, parse_github_release_json, set_mini_window_visible, show_or_create_main_window,
    sync_windows_autostart, ActiveSessionSummary, AppState, BootstrapState, CloseAction,
    LocalQrInfo, ReleaseCheckResult, VaultProgressEvent, APP_VERSION, EVENT_CLIPBOARD_UPDATED,
    EVENT_SESSION_UPDATED, EVENT_VAULT_PROGRESS,
};
use crate::clipboard::ClipEntry;
use crate::config::{save_atomic, AppConfig};
use crate::crypto::lxvault::{compute_file_sha256, decrypt_file_stream, encrypt_file_stream, VaultMeta};
use crate::diagnostics::{
    request_add_firewall_rule_elevated, run_lan_diagnostics, LanDiagnosticsReport,
};
use crate::net::discovery::DiscoveredPeer;
use crate::net::trust::TrustedPeer;
use crate::protocol::lan_v2::{PeerHelloInfo, TransferProgress};
use crate::protocol::legacy_http::{parse_legacy_url, LegacyFileItem, LegacyHttpClient};
use crate::storage::resume_ledger::{scan_orphan_parts, OrphanPart};
use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEncryptResult {
    pub output_path: String,
    pub bytes_written: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultDecryptResult {
    pub output_path: String,
    pub meta: VaultMeta,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sha256Result {
    pub sha256: String,
    pub file_size: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestSummary {
    pub mbps: f64,
    pub mb_per_sec: f64,
    pub elapsed_ms: u64,
    pub mode: String,
}

#[tauri::command]
pub fn get_bootstrap_state(state: State<'_, Arc<AppState>>) -> BootstrapState {
    state.bootstrap_state()
}

#[tauri::command]
pub fn get_process_memory_mb_cmd() -> f64 {
    get_process_memory_mb()
}

#[tauri::command]
pub fn update_config(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mut next: AppConfig,
) -> Result<AppConfig, String> {
    next.normalize();
    let prev_autostart = state
        .config
        .lock()
        .map(|g| g.autostart)
        .unwrap_or(false);
    if next.autostart != prev_autostart {
        sync_windows_autostart(next.autostart, &state.exe_path)?;
    }

    save_atomic(&state.data_dir, &next)?;
    if let Ok(mut guard) = state.config.lock() {
        *guard = next.clone();
    }
    state.clipboard.set_auto_sync(next.clipboard_auto_sync);
    if let Ok(guard) = state.discovery.lock() {
        if let Some(ref svc) = *guard {
            svc.update_device_name(next.device_name.clone());
        }
    }
    for (_, w) in app.webview_windows() {
        apply_window_material(&w, &next);
    }
    Ok(next)
}

#[tauri::command]
pub fn toggle_mini_window(app: AppHandle, show: Option<bool>) -> Result<bool, String> {
    let target = show.unwrap_or_else(|| app.get_webview_window("mini").is_none());
    set_mini_window_visible(&app, target)
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    show_or_create_main_window(&app)
}

#[tauri::command]
pub fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| format!("最小化窗口失败：{e}"))
}

#[tauri::command]
pub fn toggle_maximize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    let maximized = window
        .is_maximized()
        .map_err(|e| format!("读取窗口状态失败：{e}"))?;
    if maximized {
        window
            .unmaximize()
            .map_err(|e| format!("还原窗口失败：{e}"))
    } else {
        window
            .maximize()
            .map_err(|e| format!("最大化窗口失败：{e}"))
    }
}

#[tauri::command]
pub fn close_to_tray_or_exit(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if window.label() == "mini" {
        let _ = set_mini_window_visible(&app, false);
        return Ok(());
    }
    let close_to_tray = state
        .config
        .lock()
        .map(|g| g.close_to_tray)
        .unwrap_or(true);
    match decide_close_action(close_to_tray) {
        CloseAction::DestroyToTray => {
            let _ = window.destroy();
            state.refresh_discovery_standby();
        }
        CloseAction::ExitApp => {
            graceful_exit(&app);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_peers(state: State<'_, Arc<AppState>>) -> Vec<DiscoveredPeer> {
    state
        .discovery
        .lock()
        .ok()
        .and_then(|d| d.as_ref().map(|s| s.list_peers()))
        .unwrap_or_default()
}

#[tauri::command]
pub fn get_local_qr_info(state: State<'_, Arc<AppState>>, rotate_pin: Option<bool>) -> LocalQrInfo {
    if rotate_pin.unwrap_or(false) {
        let new_pin = state.lan_v2.rotate_pairing_pin();
        if let Ok(mut p) = state.current_pin.lock() {
            *p = new_pin;
        }
    }
    state.local_qr_info()
}

#[tauri::command]
pub async fn connect_lan_v2_peer(
    state: State<'_, Arc<AppState>>,
    ips: Vec<String>,
    port: u16,
    expected_fp16: Option<String>,
    pin: Option<String>,
    qr_uri: Option<String>,
) -> Result<PeerHelloInfo, String> {
    let info = if let Some(raw_qr) = qr_uri.filter(|s| !s.trim().is_empty()) {
        state.lan_v2.connect_qr(raw_qr.trim()).await?
    } else {
        let parsed_ips: Vec<Ipv4Addr> = ips
            .iter()
            .filter_map(|s| s.trim().parse::<Ipv4Addr>().ok())
            .collect();
        if parsed_ips.is_empty() {
            return Err("请输入有效的局域网 IPv4 地址".to_string());
        }
        if let Some(pin_code) = pin.filter(|s| !s.trim().is_empty()) {
            state
                .lan_v2
                .connect_and_pair_pin(
                    &parsed_ips,
                    port,
                    expected_fp16.as_deref(),
                    pin_code.trim(),
                )
                .await?
        } else {
            state
                .lan_v2
                .connect(&parsed_ips, port, expected_fp16.as_deref())
                .await?
        }
    };

    // Clear legacy session if switching to LAN v2
    *state.legacy_session.lock().await = None;
    if let Ok(mut leg) = state.active_legacy_summary.lock() {
        *leg = None;
    }
    if let Ok(mut active) = state.active_peer_id.lock() {
        *active = Some(info.device_id.clone());
    }
    if let Ok(mut meta) = state.peer_meta.lock() {
        meta.insert(
            info.device_id.clone(),
            (info.name.clone(), info.platform.clone(), None),
        );
    }
    state.emit_if_ui_open(EVENT_SESSION_UPDATED, state.active_session_summary());
    Ok(info)
}

#[tauri::command]
pub async fn start_sas_pairing(
    state: State<'_, Arc<AppState>>,
    device_id: String,
) -> Result<String, String> {
    let sas = state.lan_v2.pair_with_sas(&device_id).await?;
    state.emit_if_ui_open(EVENT_SESSION_UPDATED, state.active_session_summary());
    Ok(sas)
}

#[tauri::command]
pub fn confirm_pair_sas(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    accept: bool,
) -> Result<(), String> {
    if let Ok(mut evs) = state.pending_sas_events.lock() {
        evs.remove(&device_id);
    }
    let tx = state
        .pending_sas
        .lock()
        .ok()
        .and_then(|mut m| m.remove(&device_id))
        .ok_or_else(|| "当前没有待确认的配对请求".to_string())?;
    let _ = tx.send(accept);
    Ok(())
}

#[tauri::command]
pub async fn disconnect_peer(
    state: State<'_, Arc<AppState>>,
    device_id: Option<String>,
) -> Result<(), String> {
    let target = device_id.or_else(|| state.active_peer_id.lock().ok().and_then(|g| g.clone()));
    if let Some(id) = target {
        state.lan_v2.disconnect_peer(&id).await;
        if let Ok(mut active) = state.active_peer_id.lock() {
            if active.as_deref() == Some(id.as_str()) {
                *active = None;
            }
        }
    }
    *state.legacy_session.lock().await = None;
    if let Ok(mut leg) = state.active_legacy_summary.lock() {
        *leg = None;
    }
    state.emit_if_ui_open(EVENT_SESSION_UPDATED, state.active_session_summary());
    Ok(())
}

#[tauri::command]
pub async fn connect_legacy_android(
    state: State<'_, Arc<AppState>>,
    raw_url: String,
) -> Result<Vec<LegacyFileItem>, String> {
    let target = parse_legacy_url(raw_url.trim())?;
    let client = LegacyHttpClient::new(target.clone())?;
    let files = client.list_files().await?;
    // Disconnect any prior LAN v2 active peer so session state stays unambiguous
    let prev_peer = state.active_peer_id.lock().ok().and_then(|mut g| g.take());
    if let Some(id) = prev_peer {
        state.lan_v2.disconnect_peer(&id).await;
    }
    let summary = ActiveSessionSummary {
        mode: "legacy_http".to_string(),
        peer_device_id: None,
        peer_name: Some(format!("安卓手机（{}）", target.host)),
        peer_platform: Some("android".to_string()),
        address: Some(format!("{}:{}", target.host, target.port)),
        rtt_ms: None,
        trusted: true,
    };
    *state.legacy_session.lock().await = Some((target, client));
    if let Ok(mut leg) = state.active_legacy_summary.lock() {
        *leg = Some(summary.clone());
    }
    state.emit_if_ui_open(EVENT_SESSION_UPDATED, summary);
    Ok(files)
}

#[tauri::command]
pub async fn list_legacy_files(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<LegacyFileItem>, String> {
    let client = state
        .legacy_session
        .lock()
        .await
        .as_ref()
        .map(|(_, c)| c.clone())
        .ok_or_else(|| "尚未连接手机局域网直传地址".to_string())?;
    client.list_files().await
}

#[tauri::command]
pub async fn download_legacy_file(
    state: State<'_, Arc<AppState>>,
    item: LegacyFileItem,
) -> Result<String, String> {
    let client = state
        .legacy_session
        .lock()
        .await
        .as_ref()
        .map(|(_, c)| c.clone())
        .ok_or_else(|| "尚未连接手机局域网直传地址".to_string())?;
    let (save_dir, buffer_mb) = state
        .config
        .lock()
        .map(|c| (c.save_dir.clone(), c.write_buffer_mb))
        .unwrap_or_else(|_| (AppConfig::default().save_dir, 4));
    let tx_id = format!("legacy-dl-{}", uuid::Uuid::new_v4().simple());
    let start_ms = now_epoch_ms();
    let state_arc = Arc::clone(&state);
    let tx_id_cb = tx_id.clone();
    let name_cb = item.name.clone();

    let res = client
        .download_file(&item, &save_dir, buffer_mb, move |done, total| {
            let elapsed_ms = now_epoch_ms().saturating_sub(start_ms).max(1);
            let speed_bps = done.saturating_mul(1000) / elapsed_ms;
            let eta_secs = if speed_bps > 0 && total > done {
                (total - done) / speed_bps
            } else {
                0
            };
            state_arc.record_transfer_progress(TransferProgress {
                transfer_id: tx_id_cb.clone(),
                file_name: name_cb.clone(),
                direction: "receive".to_string(),
                bytes_done: done,
                total_bytes: total,
                speed_bps,
                eta_secs,
                status: "transferring".to_string(),
                error: None,
                saved_path: None,
            });
        })
        .await;

    match res {
        Ok((path, _sha)) => {
            let path_str = path.to_string_lossy().into_owned();
            let elapsed_ms = now_epoch_ms().saturating_sub(start_ms).max(1);
            state.record_transfer_progress(TransferProgress {
                transfer_id: tx_id,
                file_name: item.name,
                direction: "receive".to_string(),
                bytes_done: item.size_bytes,
                total_bytes: item.size_bytes,
                speed_bps: item.size_bytes.saturating_mul(1000) / elapsed_ms,
                eta_secs: 0,
                status: "completed".to_string(),
                error: None,
                saved_path: Some(path_str.clone()),
            });
            Ok(path_str)
        }
        Err(err) => {
            state.record_transfer_progress(TransferProgress {
                transfer_id: tx_id,
                file_name: item.name,
                direction: "receive".to_string(),
                bytes_done: 0,
                total_bytes: item.size_bytes,
                speed_bps: 0,
                eta_secs: 0,
                status: "failed".to_string(),
                error: Some(err.clone()),
                saved_path: None,
            });
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn send_paths_to_peer(
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<String, String> {
    if paths.is_empty() {
        return Err("请先选择或拖入至少一个文件或文件夹".to_string());
    }
    let path_bufs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();

    // If connected to legacy Android v1.3.x HTTP, upload each file directly
    if let Some((_, client)) = state.legacy_session.lock().await.clone() {
        let mut flat_files = Vec::new();
        for p in &path_bufs {
            if p.is_file() {
                flat_files.push(p.clone());
            } else if p.is_dir() {
                return Err("手机当前为旧版纯内网 HTTP 模式，暂仅支持单/多文件直传；文件夹直传需连接 LAN v2 设备".to_string());
            }
        }
        let mut last_id = String::new();
        for file_path in flat_files {
            let file_name = file_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "文件".to_string());
            let total = std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
            let tx_id = format!("legacy-ul-{}", uuid::Uuid::new_v4().simple());
            last_id = tx_id.clone();
            let start_ms = now_epoch_ms();
            let state_cb = Arc::clone(&state);
            let tx_cb = tx_id.clone();
            let name_cb = file_name.clone();
            let res = client
                .upload_file(&file_path, move |done, tot| {
                    let elapsed_ms = now_epoch_ms().saturating_sub(start_ms).max(1);
                    let speed_bps = done.saturating_mul(1000) / elapsed_ms;
                    let eta_secs = if speed_bps > 0 && tot > done {
                        (tot - done) / speed_bps
                    } else {
                        0
                    };
                    state_cb.record_transfer_progress(TransferProgress {
                        transfer_id: tx_cb.clone(),
                        file_name: name_cb.clone(),
                        direction: "send".to_string(),
                        bytes_done: done,
                        total_bytes: tot,
                        speed_bps,
                        eta_secs,
                        status: "transferring".to_string(),
                        error: None,
                        saved_path: None,
                    });
                })
                .await;
            match res {
                Ok(()) => {
                    let elapsed_ms = now_epoch_ms().saturating_sub(start_ms).max(1);
                    state.record_transfer_progress(TransferProgress {
                        transfer_id: tx_id,
                        file_name,
                        direction: "send".to_string(),
                        bytes_done: total,
                        total_bytes: total,
                        speed_bps: total.saturating_mul(1000) / elapsed_ms,
                        eta_secs: 0,
                        status: "completed".to_string(),
                        error: None,
                        saved_path: None,
                    });
                }
                Err(err) => {
                    state.record_transfer_progress(TransferProgress {
                        transfer_id: tx_id,
                        file_name,
                        direction: "send".to_string(),
                        bytes_done: 0,
                        total_bytes: total,
                        speed_bps: 0,
                        eta_secs: 0,
                        status: "failed".to_string(),
                        error: Some(err.clone()),
                        saved_path: None,
                    });
                    return Err(err);
                }
            }
        }
        return Ok(last_id);
    }

    let peer_id = state
        .active_peer_id
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "请先选择或连接一台局域网设备".to_string())?;
    state.lan_v2.send_paths(&peer_id, &path_bufs).await
}

#[tauri::command]
pub fn accept_incoming_transfer(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    if let Ok(mut evs) = state.pending_offer_events.lock() {
        evs.remove(&transfer_id);
    }
    let tx = state
        .pending_offers
        .lock()
        .ok()
        .and_then(|mut m| m.remove(&transfer_id))
        .ok_or_else(|| "该接收请求已过期或已处理".to_string())?;
    let _ = tx.send(true);
    Ok(())
}

#[tauri::command]
pub fn reject_incoming_transfer(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    if let Ok(mut evs) = state.pending_offer_events.lock() {
        evs.remove(&transfer_id);
    }
    let tx = state
        .pending_offers
        .lock()
        .ok()
        .and_then(|mut m| m.remove(&transfer_id))
        .ok_or_else(|| "该接收请求已过期或已处理".to_string())?;
    let _ = tx.send(false);
    Ok(())
}

#[tauri::command]
pub async fn pause_transfer(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    state.lan_v2.pause_transfer(&transfer_id).await
}

#[tauri::command]
pub async fn cancel_transfer(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    state.lan_v2.cancel_transfer(&transfer_id).await
}

#[tauri::command]
pub fn open_save_dir(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let save_dir = state
        .config
        .lock()
        .map(|c| c.save_dir.clone())
        .unwrap_or_else(|_| AppConfig::default().save_dir);
    let _ = std::fs::create_dir_all(&save_dir);
    let mut cmd = Command::new("explorer.exe");
    cmd.arg(&save_dir);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()
        .map_err(|err| format!("打开接收目录失败：{err}"))?;
    Ok(())
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("文件或目录不存在".to_string());
    }
    let mut cmd = Command::new("explorer.exe");
    if target.is_dir() {
        cmd.arg(&target);
    } else {
        cmd.arg(format!("/select,{}", target.to_string_lossy()));
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()
        .map_err(|err| format!("打开资源管理器失败：{err}"))?;
    Ok(())
}

#[tauri::command]
pub fn list_clipboard(state: State<'_, Arc<AppState>>) -> Vec<ClipEntry> {
    state.clipboard.list_history()
}

#[tauri::command]
pub async fn send_current_clipboard(state: State<'_, Arc<AppState>>) -> Result<ClipEntry, String> {
    let text = state.clipboard.read_os_clipboard_text()?;
    send_clipboard_text(state, text).await
}

#[tauri::command]
pub async fn send_clipboard_text(
    state: State<'_, Arc<AppState>>,
    text: String,
) -> Result<ClipEntry, String> {
    let entry = state.clipboard.record_local_manual_send(text.clone())?;
    if let Some((_, client)) = state.legacy_session.lock().await.clone() {
        client.post_message(&text).await?;
    } else if let Some(peer_id) = state.active_peer_id.lock().ok().and_then(|g| g.clone()) {
        state.lan_v2.send_clipboard(&peer_id, &text).await?;
    } else {
        return Err("尚未连接局域网设备，内容已保存在本地内存列表".to_string());
    }
    state.emit_if_ui_open(EVENT_CLIPBOARD_UPDATED, state.clipboard.list_history());
    Ok(entry)
}

#[tauri::command]
pub async fn sync_legacy_clipboard(state: State<'_, Arc<AppState>>) -> Result<Vec<ClipEntry>, String> {
    let client = state
        .legacy_session
        .lock()
        .await
        .as_ref()
        .map(|(_, c)| c.clone())
        .ok_or_else(|| "尚未连接手机局域网直传地址".to_string())?;
    let msgs = client.list_messages().await?;
    let existing = state.clipboard.list_history();
    for m in msgs.into_iter().rev() {
        if m.sender != "电脑端" && !existing.iter().any(|e| e.text == m.text && e.ts_ms == m.ts) {
            state.clipboard.on_remote_clip(m.sender, m.text);
        }
    }
    let list = state.clipboard.list_history();
    state.emit_if_ui_open(EVENT_CLIPBOARD_UPDATED, list.clone());
    Ok(list)
}

#[tauri::command]
pub fn copy_clipboard_entry(state: State<'_, Arc<AppState>>, text: String) -> Result<(), String> {
    state.clipboard.copy_to_os_clipboard(&text)
}

#[tauri::command]
pub fn clear_clipboard(state: State<'_, Arc<AppState>>) {
    state.clipboard.clear_history();
    state.emit_if_ui_open(EVENT_CLIPBOARD_UPDATED, Vec::<ClipEntry>::new());
}

#[tauri::command]
pub async fn vault_encrypt_file(
    state: State<'_, Arc<AppState>>,
    src: String,
    dst: Option<String>,
    password: String,
) -> Result<VaultEncryptResult, String> {
    let src_path = PathBuf::from(&src);
    let dst_path = match dst.filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => {
            let file_name = src_path
                .file_name()
                .ok_or_else(|| "无法识别待加密文件名".to_string())?
                .to_string_lossy();
            let parent = src_path
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| {
                    state
                        .config
                        .lock()
                        .map(|c| c.save_dir.clone())
                        .unwrap_or_else(|_| AppConfig::default().save_dir)
                });
            let mut candidate = parent.join(format!("{file_name}.lxvault"));
            let mut idx = 1u32;
            while candidate.exists() && idx < 10_000 {
                candidate = parent.join(format!("{file_name} ({idx}).lxvault"));
                idx += 1;
            }
            candidate
        }
    };
    let state_cb = Arc::clone(&state);
    let last_emit = Arc::new(AtomicU64::new(0));
    let out_str = dst_path.to_string_lossy().into_owned();
    let bytes_written = tokio::task::spawn_blocking(move || {
        encrypt_file_stream(&src_path, &dst_path, &password, |done, total| {
            let now = now_epoch_ms();
            let prev = last_emit.load(Ordering::Relaxed);
            if done == total || now.saturating_sub(prev) >= 66 {
                last_emit.store(now, Ordering::Relaxed);
                state_cb.emit_if_ui_open(
                    EVENT_VAULT_PROGRESS,
                    VaultProgressEvent {
                        operation: "encrypt".to_string(),
                        done_bytes: done,
                        total_bytes: total,
                    },
                );
            }
        })
    })
    .await
    .map_err(|err| format!("加密任务执行异常：{err}"))??;

    Ok(VaultEncryptResult {
        output_path: out_str,
        bytes_written,
    })
}

#[tauri::command]
pub async fn vault_decrypt_file(
    state: State<'_, Arc<AppState>>,
    src: String,
    dst_dir: Option<String>,
    password: String,
) -> Result<VaultDecryptResult, String> {
    let src_path = PathBuf::from(&src);
    let target_dir = match dst_dir.filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => src_path
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| {
                state
                    .config
                    .lock()
                    .map(|c| c.save_dir.clone())
                    .unwrap_or_else(|_| AppConfig::default().save_dir)
            }),
    };
    let state_cb = Arc::clone(&state);
    let last_emit = Arc::new(AtomicU64::new(0));
    let (out_path, meta) = tokio::task::spawn_blocking(move || {
        decrypt_file_stream(&src_path, &target_dir, &password, |done, total| {
            let now = now_epoch_ms();
            let prev = last_emit.load(Ordering::Relaxed);
            if done == total || now.saturating_sub(prev) >= 66 {
                last_emit.store(now, Ordering::Relaxed);
                state_cb.emit_if_ui_open(
                    EVENT_VAULT_PROGRESS,
                    VaultProgressEvent {
                        operation: "decrypt".to_string(),
                        done_bytes: done,
                        total_bytes: total,
                    },
                );
            }
        })
    })
    .await
    .map_err(|err| format!("解密任务执行异常：{err}"))??;

    Ok(VaultDecryptResult {
        output_path: out_path.to_string_lossy().into_owned(),
        meta,
    })
}

#[tauri::command]
pub async fn verify_file_sha256(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<Sha256Result, String> {
    let target = PathBuf::from(&path);
    let start_ms = now_epoch_ms();
    let state_cb = Arc::clone(&state);
    let last_emit = Arc::new(AtomicU64::new(0));
    let (sha256, file_size) = tokio::task::spawn_blocking(move || {
        let size = std::fs::metadata(&target)
            .map_err(|err| format!("读取文件信息失败：{err}"))?
            .len();
        let digest = compute_file_sha256(&target, |done, total| {
            let now = now_epoch_ms();
            let prev = last_emit.load(Ordering::Relaxed);
            if done == total || now.saturating_sub(prev) >= 66 {
                last_emit.store(now, Ordering::Relaxed);
                state_cb.emit_if_ui_open(
                    EVENT_VAULT_PROGRESS,
                    VaultProgressEvent {
                        operation: "sha256".to_string(),
                        done_bytes: done,
                        total_bytes: total,
                    },
                );
            }
        })?;
        Ok::<(String, u64), String>((digest, size))
    })
    .await
    .map_err(|err| format!("校验任务执行异常：{err}"))??;

    Ok(Sha256Result {
        sha256,
        file_size,
        elapsed_ms: now_epoch_ms().saturating_sub(start_ms).max(1),
    })
}

#[tauri::command]
pub fn list_trusted_peers(state: State<'_, Arc<AppState>>) -> Vec<TrustedPeer> {
    state
        .trust_store
        .lock()
        .map(|s| s.list_peers())
        .unwrap_or_default()
}

#[tauri::command]
pub fn update_trusted_peer(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    auto_accept: bool,
    sync_clipboard: bool,
) -> Result<Vec<TrustedPeer>, String> {
    let mut store = state
        .trust_store
        .lock()
        .map_err(|_| "信任设备库锁异常".to_string())?;
    store.set_auto_accept(&device_id, auto_accept)?;
    store.set_sync_clipboard(&device_id, sync_clipboard)?;
    Ok(store.list_peers())
}

#[tauri::command]
pub async fn revoke_trusted_peer(
    state: State<'_, Arc<AppState>>,
    device_id: String,
) -> Result<Vec<TrustedPeer>, String> {
    state.lan_v2.disconnect_peer(&device_id).await;
    let mut store = state
        .trust_store
        .lock()
        .map_err(|_| "信任设备库锁异常".to_string())?;
    store.revoke_peer(&device_id)?;
    Ok(store.list_peers())
}

#[tauri::command]
pub async fn scan_orphan_parts_cmd(
    state: State<'_, Arc<AppState>>,
    older_than_days: Option<u64>,
) -> Result<Vec<OrphanPart>, String> {
    let save_dir = state
        .config
        .lock()
        .map(|c| c.save_dir.clone())
        .unwrap_or_else(|_| AppConfig::default().save_dir);
    let days = older_than_days.unwrap_or(7);
    tokio::task::spawn_blocking(move || scan_orphan_parts(&save_dir, days))
        .await
        .map_err(|err| format!("扫描未完成残留失败：{err}"))
}

#[tauri::command]
pub async fn cleanup_orphan_parts(
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<usize, String> {
    let save_dir = state
        .config
        .lock()
        .map(|c| c.save_dir.clone())
        .unwrap_or_else(|_| AppConfig::default().save_dir);
    tokio::task::spawn_blocking(move || {
        let canonical_root = std::fs::canonicalize(&save_dir).ok();
        let mut removed = 0usize;
        for raw in paths {
            let p = PathBuf::from(&raw);
            let is_part = p
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase().ends_with(".liuxia.part"))
                .unwrap_or(false);
            if !is_part {
                continue;
            }
            let in_scope = match (&canonical_root, std::fs::canonicalize(&p)) {
                (Some(root), Ok(target)) => target.starts_with(root),
                _ => false,
            };
            if in_scope && std::fs::remove_file(&p).is_ok() {
                removed += 1;
            }
        }
        removed
    })
    .await
    .map_err(|err| format!("清理残留文件失败：{err}"))
}

#[tauri::command]
pub async fn run_lan_diagnostics_cmd(
    state: State<'_, Arc<AppState>>,
) -> Result<LanDiagnosticsReport, String> {
    let tcp_port = state.lan_v2.local_port();
    tokio::task::spawn_blocking(move || run_lan_diagnostics(tcp_port))
        .await
        .map_err(|err| format!("执行局域网体检失败：{err}"))
}

#[tauri::command]
pub fn add_firewall_rule_elevated(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    request_add_firewall_rule_elevated(&state.exe_path, state.lan_v2.local_port())
}

#[tauri::command]
pub async fn run_lan_speedtest(
    state: State<'_, Arc<AppState>>,
    mb: Option<u32>,
) -> Result<SpeedtestSummary, String> {
    let size_mb = mb.unwrap_or(64).clamp(4, 128);
    if let Some((_, client)) = state.legacy_session.lock().await.clone() {
        let start = now_epoch_ms();
        let mb_per_sec = client.run_speedtest(size_mb).await?;
        let elapsed_ms = now_epoch_ms().saturating_sub(start).max(1);
        return Ok(SpeedtestSummary {
            mbps: mb_per_sec * 8.0,
            mb_per_sec,
            elapsed_ms,
            mode: "legacy_http".to_string(),
        });
    }
    let peer_id = state
        .active_peer_id
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "请先连接一台局域网设备后再执行纯内存千兆测速".to_string())?;
    let res = state.lan_v2.run_speedtest(&peer_id, size_mb).await?;
    let mb_per_sec = (res.speed_bps as f64) / (1024.0 * 1024.0);
    Ok(SpeedtestSummary {
        mbps: mb_per_sec * 8.0,
        mb_per_sec,
        elapsed_ms: res.elapsed_ms,
        mode: "lan_v2".to_string(),
    })
}

#[tauri::command]
pub async fn check_github_release() -> Result<ReleaseCheckResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent(format!("LiuXia-Desktop/{APP_VERSION}"))
        .build()
        .map_err(|err| format!("初始化版本检查客户端失败：{err}"))?;
    let resp = client
        .get("https://api.github.com/repos/hyfbba/liuxia/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|err| format!("连接 GitHub 获取版本信息失败：{err}"))?;
    if !resp.status().is_success() {
        return Err(format!("版本检查返回异常状态码：{}", resp.status().as_u16()));
    }
    let body = resp
        .text()
        .await
        .map_err(|err| format!("读取版本响应失败：{err}"))?;
    parse_github_release_json(&body, APP_VERSION)
}
