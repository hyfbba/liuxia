pub mod app_state;
pub mod clipboard;
pub mod config;
pub mod crypto;
pub mod diagnostics;
pub mod net;
pub mod protocol;
pub mod storage;

mod commands;

use crate::app_state::{
    apply_window_material, attach_window_handlers, graceful_exit, set_mini_window_visible,
    show_or_create_main_window, AppState, ProgressThrottler, EVENT_CLIPBOARD_UPDATED,
    EVENT_PEERS_UPDATED, EVENT_SESSION_UPDATED,
};
use crate::clipboard::ClipboardService;
use crate::config::{load_or_default, resolve_data_dir};
use crate::net::discovery::DiscoveryService;
use crate::net::trust::{load_or_create_identity, TrustStore};
use crate::protocol::lan_v2::{LanV2Callbacks, LanV2Config, LanV2Node};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = show_or_create_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_handle = app.handle().clone();
            let exe_path = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("liuxia-desktop.exe"));
            let exe_dir = exe_path
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| PathBuf::from("."));
            let portable_mode = exe_dir.join("portable.flag").exists();
            let data_dir = resolve_data_dir(&exe_dir);
            let _ = std::fs::create_dir_all(&data_dir);

            let (cfg, _) = load_or_default(&data_dir);
            let identity = load_or_create_identity(&data_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let (trust_store, _) = TrustStore::load_or_default(&data_dir);
            let trust_arc = Arc::new(Mutex::new(trust_store));
            let clipboard = Arc::new(ClipboardService::new(cfg.clipboard_auto_sync));

            let state_cell: Arc<OnceLock<Arc<AppState>>> = Arc::new(OnceLock::new());

            let cb_progress_cell = Arc::clone(&state_cell);
            let cb_offer_cell = Arc::clone(&state_cell);
            let cb_clip_cell = Arc::clone(&state_cell);
            let cb_peer_cell = Arc::clone(&state_cell);
            let cb_sas_cell = Arc::clone(&state_cell);

            let callbacks = LanV2Callbacks {
                on_progress: Some(Arc::new(move |progress| {
                    if let Some(st) = cb_progress_cell.get() {
                        st.record_transfer_progress(progress);
                    }
                })),
                on_incoming_offer: Some(Arc::new(move |offer, tx| {
                    if let Some(st) = cb_offer_cell.get() {
                        st.register_incoming_offer(offer, tx);
                    } else {
                        let _ = tx.send(false);
                    }
                })),
                on_clipboard: Some(Arc::new(move |sender_id, text, _ts| {
                    if let Some(st) = cb_clip_cell.get() {
                        let display_name = st
                            .peer_meta
                            .lock()
                            .ok()
                            .and_then(|m| m.get(&sender_id).map(|(n, _, _)| n.clone()))
                            .or_else(|| {
                                st.trust_store.lock().ok().and_then(|ts| {
                                    ts.list_peers()
                                        .into_iter()
                                        .find(|p| p.device_id == sender_id)
                                        .map(|p| p.display_name)
                                })
                            })
                            .unwrap_or(sender_id);
                        let st_bg = Arc::clone(st);
                        tauri::async_runtime::spawn_blocking(move || {
                            if st_bg.clipboard.on_remote_clip(display_name, text).is_some() {
                                st_bg.emit_if_ui_open(
                                    EVENT_CLIPBOARD_UPDATED,
                                    st_bg.clipboard.list_history(),
                                );
                            }
                        });
                    }
                })),
                on_peer_state: Some(Arc::new(move |device_id, name, connected, rtt_ms| {
                    if let Some(st) = cb_peer_cell.get() {
                        if connected {
                            if let Ok(mut meta) = st.peer_meta.lock() {
                                let entry = meta.entry(device_id.clone()).or_insert_with(|| {
                                    (name.clone(), "windows".to_string(), rtt_ms)
                                });
                                entry.0 = name;
                                if rtt_ms.is_some() {
                                    entry.2 = rtt_ms;
                                }
                            }
                            if let Ok(mut active) = st.active_peer_id.lock() {
                                if active.is_none() {
                                    *active = Some(device_id);
                                }
                            }
                        } else if let Ok(mut active) = st.active_peer_id.lock() {
                            if active.as_deref() == Some(device_id.as_str()) {
                                *active = None;
                            }
                        }
                        st.emit_if_ui_open(EVENT_SESSION_UPDATED, st.active_session_summary());
                    }
                })),
                on_sas_confirm: Some(Arc::new(move |device_id, peer_name, sas_6, tx| {
                    if let Some(st) = cb_sas_cell.get() {
                        st.register_sas_prompt(device_id, peer_name, sas_6, tx);
                    } else {
                        let _ = tx.send(false);
                    }
                })),
            };

            let mut lan_cfg = LanV2Config::new(
                cfg.device_name.clone(),
                cfg.save_dir.clone(),
                data_dir.clone(),
            );
            lan_cfg.write_buffer_mb = cfg.write_buffer_mb;
            let lan_node = tauri::async_runtime::block_on(LanV2Node::start(
                identity.clone(),
                Arc::clone(&trust_arc),
                lan_cfg,
                callbacks,
            ))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let initial_pin = lan_node.rotate_pairing_pin();
            let tcp_port = lan_node.local_port();
            let lan_arc = Arc::new(lan_node);

            let disc_cell = Arc::clone(&state_cell);
            let discovery = DiscoveryService::start(
                identity.clone(),
                cfg.device_name.clone(),
                tcp_port,
                Arc::new(move |peers| {
                    if let Some(st) = disc_cell.get() {
                        st.emit_if_ui_open(EVENT_PEERS_UPDATED, peers);
                    }
                }),
            )
            .ok();

            let state = Arc::new(AppState {
                data_dir,
                portable_mode,
                exe_path,
                config: Mutex::new(cfg.clone()),
                identity,
                trust_store: trust_arc,
                lan_v2: lan_arc,
                discovery: Mutex::new(discovery),
                clipboard: Arc::clone(&clipboard),
                legacy_session: tokio::sync::Mutex::new(None),
                active_peer_id: Mutex::new(None),
                active_legacy_summary: Mutex::new(None),
                peer_meta: Mutex::new(HashMap::new()),
                transfers: Mutex::new(HashMap::new()),
                throttler: Mutex::new(ProgressThrottler::new()),
                pending_offers: Mutex::new(HashMap::new()),
                pending_offer_events: Mutex::new(HashMap::new()),
                pending_sas: Mutex::new(HashMap::new()),
                pending_sas_events: Mutex::new(HashMap::new()),
                current_pin: Mutex::new(initial_pin),
                app_handle: app_handle.clone(),
            });
            let _ = state_cell.set(Arc::clone(&state));

            // Start event-driven Win32 clipboard monitor (zero polling, active in tray when auto_sync=true)
            let clip_state = Arc::clone(&state);
            clipboard.start_win32_listener(Arc::new(move |entry| {
                clip_state.emit_if_ui_open(EVENT_CLIPBOARD_UPDATED, clip_state.clipboard.list_history());
                let st = Arc::clone(&clip_state);
                let text = entry.text;
                tauri::async_runtime::spawn(async move {
                    if let Some((_, client)) = st.legacy_session.lock().await.clone() {
                        let _ = client.post_message(&text).await;
                    } else if let Some(peer_id) = st.active_peer_id.lock().ok().and_then(|g| g.clone()) {
                        let _ = st.lan_v2.send_clipboard(&peer_id, &text).await;
                    }
                });
            }));

            app.manage(Arc::clone(&state));

            if let Some(main_win) = app.get_webview_window("main") {
                apply_window_material(&main_win, &cfg);
                attach_window_handlers(&main_win);
            }
            if cfg.mini_window_enabled {
                let _ = set_mini_window_visible(&app_handle, true);
            }

            setup_tray(&app_handle)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::get_process_memory_mb_cmd,
            commands::update_config,
            commands::toggle_mini_window,
            commands::show_main_window,
            commands::minimize_window,
            commands::toggle_maximize_window,
            commands::close_to_tray_or_exit,
            commands::list_peers,
            commands::get_local_qr_info,
            commands::connect_lan_v2_peer,
            commands::start_sas_pairing,
            commands::confirm_pair_sas,
            commands::disconnect_peer,
            commands::connect_legacy_android,
            commands::list_legacy_files,
            commands::download_legacy_file,
            commands::send_paths_to_peer,
            commands::accept_incoming_transfer,
            commands::reject_incoming_transfer,
            commands::pause_transfer,
            commands::cancel_transfer,
            commands::open_save_dir,
            commands::reveal_in_explorer,
            commands::list_clipboard,
            commands::send_current_clipboard,
            commands::send_clipboard_text,
            commands::sync_legacy_clipboard,
            commands::copy_clipboard_entry,
            commands::clear_clipboard,
            commands::vault_encrypt_file,
            commands::vault_decrypt_file,
            commands::verify_file_sha256,
            commands::list_trusted_peers,
            commands::update_trusted_peer,
            commands::revoke_trusted_peer,
            commands::scan_orphan_parts_cmd,
            commands::cleanup_orphan_parts,
            commands::run_lan_diagnostics_cmd,
            commands::add_firewall_rule_elevated,
            commands::run_lan_speedtest,
            commands::check_github_release,
        ])
        .build(tauri::generate_context!())
        .expect("流匣桌面端初始化失败")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                // Keep pure-Rust tray engine alive when all WebView2 windows are destroyed to tray;
                // explicit `app.exit(0)` supplies `code: Some(0)` and exits cleanly.
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open_main", "打开流匣主窗口", true, None::<&str>)?;
    let mini_item = MenuItem::with_id(app, "toggle_mini", "显示/隐藏迷你悬浮窗", true, None::<&str>)?;
    let clip_item = MenuItem::with_id(
        app,
        "send_clip",
        "发送当前剪切板到最近设备",
        true,
        None::<&str>,
    )?;
    let dir_item = MenuItem::with_id(app, "open_dir", "打开接收目录", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit_app", "退出流匣", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open_item, &mini_item, &clip_item, &dir_item, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id("liuxia-tray")
        .tooltip("流匣 · 千兆局域网直传（低内存托盘常驻）")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_main" => {
                let _ = show_or_create_main_window(app);
            }
            "toggle_mini" => {
                let show = app.get_webview_window("mini").is_none();
                let _ = set_mini_window_visible(app, show);
            }
            "send_clip" => {
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    let st = Arc::clone(&state);
                    tauri::async_runtime::spawn(async move {
                        if let Ok(text) = st.clipboard.read_os_clipboard_text() {
                            if st.clipboard.record_local_manual_send(text.clone()).is_ok() {
                                if let Some((_, client)) = st.legacy_session.lock().await.clone() {
                                    let _ = client.post_message(&text).await;
                                } else if let Some(peer_id) =
                                    st.active_peer_id.lock().ok().and_then(|g| g.clone())
                                {
                                    let _ = st.lan_v2.send_clipboard(&peer_id, &text).await;
                                }
                                st.emit_if_ui_open(
                                    EVENT_CLIPBOARD_UPDATED,
                                    st.clipboard.list_history(),
                                );
                            }
                        }
                    });
                }
            }
            "open_dir" => {
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    let _ = commands::open_save_dir(state);
                }
            }
            "quit_app" => {
                graceful_exit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = show_or_create_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn test_crate_compiles() {
        assert_eq!(env!("CARGO_PKG_NAME"), "liuxia-desktop");
    }
}
