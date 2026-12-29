pub mod clipboard;
pub mod config;
pub mod crypto;
pub mod diagnostics;
pub mod net;
pub mod protocol;
pub mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("流匣桌面端启动失败");
}

#[cfg(test)]
mod tests {
    #[test]
    fn test_crate_compiles() {
        assert_eq!(env!("CARGO_PKG_NAME"), "liuxia-desktop");
    }
}
