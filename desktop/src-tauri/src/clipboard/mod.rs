use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_CLIPBOARD_BYTES: usize = 256 * 1024;
pub const MAX_CLIPBOARD_HISTORY: usize = 30;
pub const ANTI_ECHO_WINDOW_MS: i64 = 3_000;
pub const PRIVACY_CLIPBOARD_FORMATS: [&str; 2] = [
    "ExcludeClipboardContentFromMonitorProcessing",
    "CanIncludeInClipboardHistory",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipEntry {
    pub id: String,
    pub sender: String,
    pub text: String,
    pub ts_ms: i64,
    pub is_local: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteClipOutcome {
    pub entry: Option<ClipEntry>,
    pub should_write_os: bool,
}

pub struct ClipboardPolicyEngine {
    auto_sync: bool,
    history: VecDeque<ClipEntry>,
    last_remote_hash: Option<([u8; 32], i64)>,
    last_local_hash: Option<([u8; 32], i64)>,
}

fn hash_text(text: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    h.finalize().into()
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl ClipboardPolicyEngine {
    pub fn new(auto_sync: bool) -> Self {
        Self {
            auto_sync,
            history: VecDeque::with_capacity(MAX_CLIPBOARD_HISTORY),
            last_remote_hash: None,
            last_local_hash: None,
        }
    }

    pub fn set_auto_sync(&mut self, enabled: bool) {
        self.auto_sync = enabled;
    }

    pub fn is_auto_sync(&self) -> bool {
        self.auto_sync
    }

    pub fn mark_os_write(&mut self, text: &str, now_ms: i64) {
        self.last_remote_hash = Some((hash_text(text), now_ms));
    }

    pub fn on_local_capture(
        &mut self,
        text: String,
        is_sensitive: bool,
        now_ms: i64,
    ) -> Option<ClipEntry> {
        if !self.auto_sync || is_sensitive || text.trim().is_empty() || text.len() > MAX_CLIPBOARD_BYTES {
            return None;
        }
        let digest = hash_text(&text);
        if let Some((prev, ts)) = self.last_remote_hash {
            if prev == digest && now_ms.saturating_sub(ts) <= ANTI_ECHO_WINDOW_MS {
                return None;
            }
        }
        if let Some((prev, ts)) = self.last_local_hash {
            if prev == digest && now_ms.saturating_sub(ts) <= ANTI_ECHO_WINDOW_MS {
                return None;
            }
        }
        self.last_local_hash = Some((digest, now_ms));
        let entry = ClipEntry {
            id: Uuid::new_v4().to_string(),
            sender: "本机电脑".to_string(),
            text,
            ts_ms: now_ms,
            is_local: true,
        };
        self.push_entry(entry.clone());
        Some(entry)
    }

    pub fn record_manual_local(&mut self, text: String, now_ms: i64) -> Result<ClipEntry, String> {
        if text.trim().is_empty() {
            return Err("剪贴板内容为空，无法发送".to_string());
        }
        if text.len() > MAX_CLIPBOARD_BYTES {
            return Err("剪贴板文本超过 256 KB 上限，请改用文件快传".to_string());
        }
        self.last_local_hash = Some((hash_text(&text), now_ms));
        let entry = ClipEntry {
            id: Uuid::new_v4().to_string(),
            sender: "本机电脑".to_string(),
            text,
            ts_ms: now_ms,
            is_local: true,
        };
        self.push_entry(entry.clone());
        Ok(entry)
    }

    pub fn on_remote_receive(
        &mut self,
        sender: String,
        text: String,
        now_ms: i64,
    ) -> RemoteClipOutcome {
        if text.trim().is_empty() || text.len() > MAX_CLIPBOARD_BYTES {
            return RemoteClipOutcome {
                entry: None,
                should_write_os: false,
            };
        }
        let should_write_os = self.auto_sync;
        if should_write_os {
            self.last_remote_hash = Some((hash_text(&text), now_ms));
        }
        let entry = ClipEntry {
            id: Uuid::new_v4().to_string(),
            sender: if sender.trim().is_empty() {
                "局域网设备".to_string()
            } else {
                sender
            },
            text,
            ts_ms: now_ms,
            is_local: false,
        };
        self.push_entry(entry.clone());
        RemoteClipOutcome {
            entry: Some(entry),
            should_write_os,
        }
    }

    pub fn list_history(&self) -> Vec<ClipEntry> {
        self.history.iter().cloned().collect()
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
    }

    fn push_entry(&mut self, entry: ClipEntry) {
        self.history.push_front(entry);
        while self.history.len() > MAX_CLIPBOARD_HISTORY {
            self.history.pop_back();
        }
    }
}

pub struct ClipboardService {
    engine: Arc<Mutex<ClipboardPolicyEngine>>,
    hwnd: Arc<AtomicIsize>,
    shutdown_requested: Arc<AtomicBool>,
    ready_signal: Arc<(Mutex<bool>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl ClipboardService {
    pub fn new(auto_sync: bool) -> Self {
        Self {
            engine: Arc::new(Mutex::new(ClipboardPolicyEngine::new(auto_sync))),
            hwnd: Arc::new(AtomicIsize::new(0)),
            shutdown_requested: Arc::new(AtomicBool::new(false)),
            ready_signal: Arc::new((Mutex::new(false), Condvar::new())),
            worker: Mutex::new(None),
        }
    }

    pub fn set_auto_sync(&self, enabled: bool) {
        if let Ok(mut guard) = self.engine.lock() {
            guard.set_auto_sync(enabled);
        }
    }

    pub fn list_history(&self) -> Vec<ClipEntry> {
        self.engine
            .lock()
            .map(|g| g.list_history())
            .unwrap_or_default()
    }

    pub fn clear_history(&self) {
        if let Ok(mut guard) = self.engine.lock() {
            guard.clear_history();
        }
    }

    pub fn record_local_manual_send(&self, text: String) -> Result<ClipEntry, String> {
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| "剪贴板状态锁异常".to_string())?;
        guard.record_manual_local(text, now_epoch_ms())
    }

    pub fn on_remote_clip(&self, sender: String, text: String) -> Option<ClipEntry> {
        let outcome = {
            let mut guard = self.engine.lock().ok()?;
            guard.on_remote_receive(sender, text, now_epoch_ms())
        };
        if outcome.should_write_os {
            if let Some(ref entry) = outcome.entry {
                let _ = write_os_clipboard_text(&entry.text);
            }
        }
        outcome.entry
    }

    pub fn copy_to_os_clipboard(&self, text: &str) -> Result<(), String> {
        if text.len() > MAX_CLIPBOARD_BYTES {
            return Err("剪贴板文本超过 256 KB 上限".to_string());
        }
        if let Ok(mut guard) = self.engine.lock() {
            guard.mark_os_write(text, now_epoch_ms());
        }
        write_os_clipboard_text(text)
    }

    pub fn read_os_clipboard_text(&self) -> Result<String, String> {
        let (text, is_sensitive) = read_os_clipboard_with_privacy()?;
        if is_sensitive {
            return Err("当前剪贴板内容来自密码管理器隐私保护区，已跳过读取".to_string());
        }
        if text.trim().is_empty() {
            return Err("电脑当前剪贴板为空或不是文本内容".to_string());
        }
        if text.len() > MAX_CLIPBOARD_BYTES {
            return Err("当前剪贴板文本超过 256 KB 上限".to_string());
        }
        Ok(text)
    }

    pub fn start_win32_listener(&self, on_local_send: Arc<dyn Fn(ClipEntry) + Send + Sync>) {
        #[cfg(windows)]
        {
            let mut slot = match self.worker.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if slot.is_some() {
                return;
            }
            self.shutdown_requested.store(false, Ordering::SeqCst);
            if let Ok(mut ready) = self.ready_signal.0.lock() {
                *ready = false;
            }
            let engine = Arc::clone(&self.engine);
            let hwnd_holder = Arc::clone(&self.hwnd);
            let shutdown_req = Arc::clone(&self.shutdown_requested);
            let ready_sig = Arc::clone(&self.ready_signal);
            if let Ok(handle) = std::thread::Builder::new()
                .name("liuxia-clipboard-monitor".to_string())
                .spawn(move || {
                    win32_impl::run_message_loop(
                        engine,
                        hwnd_holder,
                        shutdown_req,
                        ready_sig,
                        on_local_send,
                    );
                })
            {
                *slot = Some(handle);
            }
        }
        #[cfg(not(windows))]
        {
            let _ = on_local_send;
        }
    }

    pub fn shutdown(&self) {
        self.shutdown_requested.store(true, Ordering::SeqCst);
        #[cfg(windows)]
        {
            // Wait until message loop thread either initialized HWND or aborted on shutdown_requested
            let (lock, cvar) = &*self.ready_signal;
            if let Ok(mut ready) = lock.lock() {
                let has_worker = self.worker.lock().map(|w| w.is_some()).unwrap_or(false);
                if has_worker {
                    while !*ready {
                        let res = cvar.wait_timeout(ready, std::time::Duration::from_millis(500));
                        match res {
                            Ok((guard, timeout)) => {
                                ready = guard;
                                if timeout.timed_out() {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
            let raw_hwnd = self.hwnd.swap(0, Ordering::SeqCst);
            if raw_hwnd != 0 {
                win32_impl::post_quit(raw_hwnd);
            }
        }
        if let Ok(mut slot) = self.worker.lock() {
            if let Some(handle) = slot.take() {
                let _ = handle.join();
            }
        }
        self.clear_history();
    }
}

impl Drop for ClipboardService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(windows)]
fn read_os_clipboard_with_privacy() -> Result<(String, bool), String> {
    win32_impl::read_clipboard_text_and_privacy()
}

#[cfg(not(windows))]
fn read_os_clipboard_with_privacy() -> Result<(String, bool), String> {
    Err("当前平台不支持 Windows 剪贴板读取".to_string())
}

#[cfg(windows)]
fn write_os_clipboard_text(text: &str) -> Result<(), String> {
    win32_impl::write_clipboard_text(text)
}

#[cfg(not(windows))]
fn write_os_clipboard_text(_text: &str) -> Result<(), String> {
    Err("当前平台不支持 Windows 剪贴板写入".to_string())
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{GlobalFree, HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData,
        IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
        RemoveClipboardFormatListener, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        GetWindowLongPtrW, PostMessageW, RegisterClassW, SetWindowLongPtrW, TranslateMessage,
        GWLP_USERDATA, HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WM_QUIT, WNDCLASSW,
    };

    const CF_UNICODETEXT: u32 = 13;

    struct HookContext {
        engine: Arc<Mutex<ClipboardPolicyEngine>>,
        on_local_send: Arc<dyn Fn(ClipEntry) + Send + Sync>,
    }

    fn wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn open_clipboard_retry() -> Result<(), String> {
        for _ in 0..4 {
            // SAFETY: Win32 OpenClipboard(0) opens clipboard for current task.
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(12));
        }
        Err("剪贴板正被其他程序占用，请稍后重试".to_string())
    }

    fn is_sensitive_clipboard_open() -> bool {
        let exclude_name = wide_null(PRIVACY_CLIPBOARD_FORMATS[0]);
        let history_name = wide_null(PRIVACY_CLIPBOARD_FORMATS[1]);
        // SAFETY: RegisterClipboardFormatW accepts valid NUL-terminated UTF-16 string.
        let fmt_exclude = unsafe { RegisterClipboardFormatW(exclude_name.as_ptr()) };
        if fmt_exclude != 0 && unsafe { IsClipboardFormatAvailable(fmt_exclude) } != 0 {
            return true;
        }
        // SAFETY: Check CanIncludeInClipboardHistory DWORD == 0 (fail-closed if undersized).
        let fmt_history = unsafe { RegisterClipboardFormatW(history_name.as_ptr()) };
        if fmt_history != 0 && unsafe { IsClipboardFormatAvailable(fmt_history) } != 0 {
            let handle = unsafe { GetClipboardData(fmt_history) };
            if !handle.is_null() {
                let size = unsafe { GlobalSize(handle) };
                if size < std::mem::size_of::<u32>() {
                    return true;
                }
                let ptr = unsafe { GlobalLock(handle) };
                if !ptr.is_null() {
                    let allow = unsafe { std::ptr::read_unaligned(ptr as *const u32) };
                    unsafe { GlobalUnlock(handle) };
                    if allow == 0 {
                        return true;
                    }
                }
            }
        }
        false
    }

    pub fn read_clipboard_text_and_privacy() -> Result<(String, bool), String> {
        open_clipboard_retry()?;
        struct ClipGuard;
        impl Drop for ClipGuard {
            fn drop(&mut self) {
                unsafe {
                    CloseClipboard();
                }
            }
        }
        let _guard = ClipGuard;

        if is_sensitive_clipboard_open() {
            return Ok((String::new(), true));
        }
        if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) } == 0 {
            return Ok((String::new(), false));
        }
        let handle = unsafe { GetClipboardData(CF_UNICODETEXT) };
        if handle.is_null() {
            return Ok((String::new(), false));
        }
        let locked = unsafe { GlobalLock(handle) };
        if locked.is_null() {
            return Err("无法锁定系统剪贴板数据".to_string());
        }
        let alloc_bytes = unsafe { GlobalSize(handle) };
        let max_units = (alloc_bytes / 2).min(MAX_CLIPBOARD_BYTES + 2);
        let ptr_u16 = locked as *const u16;
        let mut len = 0usize;
        while len < max_units {
            let unit = unsafe { *ptr_u16.add(len) };
            if unit == 0 {
                break;
            }
            len += 1;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr_u16, len) };
        let text = String::from_utf16_lossy(slice);
        unsafe { GlobalUnlock(handle) };
        Ok((text, false))
    }

    pub fn write_clipboard_text(text: &str) -> Result<(), String> {
        let wide = wide_null(text);
        let byte_len = wide.len() * std::mem::size_of::<u16>();
        open_clipboard_retry()?;
        struct ClipGuard;
        impl Drop for ClipGuard {
            fn drop(&mut self) {
                unsafe {
                    CloseClipboard();
                }
            }
        }
        let _guard = ClipGuard;

        if unsafe { EmptyClipboard() } == 0 {
            return Err("清空系统剪贴板失败".to_string());
        }
        let hmem = unsafe { GlobalAlloc(GMEM_MOVEABLE, byte_len) };
        if hmem.is_null() {
            return Err("分配剪贴板共享内存失败".to_string());
        }
        let locked = unsafe { GlobalLock(hmem) };
        if locked.is_null() {
            unsafe { GlobalFree(hmem) };
            return Err("锁定剪贴板共享内存失败".to_string());
        }
        unsafe {
            ptr::copy_nonoverlapping(wide.as_ptr(), locked as *mut u16, wide.len());
            GlobalUnlock(hmem);
        }
        let res = unsafe { SetClipboardData(CF_UNICODETEXT, hmem) };
        if res.is_null() {
            unsafe { GlobalFree(hmem) };
            return Err("写入系统剪贴板失败".to_string());
        }
        Ok(())
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_CLIPBOARDUPDATE {
            let raw_ctx = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const HookContext;
            if !raw_ctx.is_null() {
                let ctx = &*raw_ctx;
                let auto_on = ctx
                    .engine
                    .lock()
                    .map(|g| g.is_auto_sync())
                    .unwrap_or(false);
                if auto_on {
                    if let Ok((text, is_sensitive)) = read_clipboard_text_and_privacy() {
                        let maybe = ctx
                            .engine
                            .lock()
                            .ok()
                            .and_then(|mut g| g.on_local_capture(text, is_sensitive, now_epoch_ms()));
                        if let Some(entry) = maybe {
                            (ctx.on_local_send)(entry);
                        }
                    }
                }
            }
            return 0;
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn post_quit(raw_hwnd: isize) {
        unsafe {
            PostMessageW(raw_hwnd as HWND, WM_QUIT, 0, 0);
        }
    }

    pub fn run_message_loop(
        engine: Arc<Mutex<ClipboardPolicyEngine>>,
        hwnd_holder: Arc<AtomicIsize>,
        shutdown_requested: Arc<AtomicBool>,
        ready_signal: Arc<(Mutex<bool>, Condvar)>,
        on_local_send: Arc<dyn Fn(ClipEntry) + Send + Sync>,
    ) {
        let signal_ready = || {
            let (lock, cvar) = &*ready_signal;
            if let Ok(mut ready) = lock.lock() {
                *ready = true;
                cvar.notify_all();
            }
        };

        if shutdown_requested.load(Ordering::SeqCst) {
            signal_ready();
            return;
        }
        let class_name = wide_null("LiuXiaClipboardMonitorClass");
        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: ptr::null_mut(),
            hIcon: ptr::null_mut(),
            hCursor: ptr::null_mut(),
            hbrBackground: ptr::null_mut(),
            lpszMenuName: ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        unsafe {
            RegisterClassW(&wc);
        }
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class_name.as_ptr(),
                class_name.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if hwnd.is_null() {
            signal_ready();
            return;
        }
        let boxed = Box::new(HookContext {
            engine,
            on_local_send,
        });
        let raw_ctx = Box::into_raw(boxed);
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw_ctx as isize);
            AddClipboardFormatListener(hwnd);
        }
        hwnd_holder.store(hwnd as isize, Ordering::SeqCst);
        signal_ready();

        if !shutdown_requested.load(Ordering::SeqCst) {
            let mut msg: MSG = unsafe { std::mem::zeroed() };
            while unsafe { GetMessageW(&mut msg, ptr::null_mut(), 0, 0) } > 0 {
                if shutdown_requested.load(Ordering::SeqCst) {
                    break;
                }
                unsafe {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }

        hwnd_holder.store(0, Ordering::SeqCst);
        unsafe {
            RemoveClipboardFormatListener(hwnd);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            DestroyWindow(hwnd);
            drop(Box::from_raw(raw_ctx));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clipboard_policy_respects_auto_sync_off_and_anti_echo() {
        let mut engine = ClipboardPolicyEngine::new(false);
        let out_off = engine.on_remote_receive("手机".into(), "hello".into(), 10_000);
        assert!(out_off.entry.is_some());
        assert!(!out_off.should_write_os);
        assert_eq!(engine.list_history().len(), 1);

        engine.set_auto_sync(true);
        let out_on = engine.on_remote_receive("手机".into(), "sync-text".into(), 20_000);
        assert!(out_on.entry.is_some());
        assert!(out_on.should_write_os);

        // Echo within 3000ms must be suppressed
        assert!(engine
            .on_local_capture("sync-text".into(), false, 22_500)
            .is_none());
        // After 3000ms window, identical text is allowed again
        assert!(engine
            .on_local_capture("sync-text".into(), false, 23_001)
            .is_some());

        // Reject > 256 KB
        let huge = "a".repeat(MAX_CLIPBOARD_BYTES + 1);
        assert!(engine.on_local_capture(huge.clone(), false, 30_000).is_none());
        let huge_remote = engine.on_remote_receive("手机".into(), huge, 30_001);
        assert!(huge_remote.entry.is_none());
        assert!(!huge_remote.should_write_os);

        // Cap at 30 items
        for i in 0..40 {
            engine.on_remote_receive("手机".into(), format!("item-{i}"), 40_000 + i * 10);
        }
        assert_eq!(engine.list_history().len(), MAX_CLIPBOARD_HISTORY);
        assert_eq!(engine.list_history()[0].text, "item-39");
    }

    #[test]
    fn test_clipboard_privacy_formats_skip_sensitive_capture() {
        assert!(PRIVACY_CLIPBOARD_FORMATS.contains(&"ExcludeClipboardContentFromMonitorProcessing"));
        assert!(PRIVACY_CLIPBOARD_FORMATS.contains(&"CanIncludeInClipboardHistory"));
        let mut engine = ClipboardPolicyEngine::new(true);
        assert!(engine
            .on_local_capture("SuperSecretPassword!".into(), true, 10_000)
            .is_none());
        assert!(engine.list_history().is_empty());
    }

    #[test]
    fn test_clipboard_service_start_and_immediate_shutdown_never_deadlocks() {
        for _ in 0..5 {
            let svc = ClipboardService::new(false);
            svc.start_win32_listener(Arc::new(|_| {}));
            svc.shutdown();
        }
    }
}
