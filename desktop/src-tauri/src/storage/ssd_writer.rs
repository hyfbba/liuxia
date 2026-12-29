use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

pub const PART_SUFFIX: &str = ".liuxia.part";
const DISK_HEADROOM_BYTES: u64 = 100 * 1024 * 1024;
const EXTENDED_PATH_THRESHOLD: usize = 240;

static SLEEP_GUARD_STATE: Mutex<usize> = Mutex::new(0);
static SLEEP_GUARD_COUNT: AtomicUsize = AtomicUsize::new(0);

#[cfg(test)]
type SleepCallRecord = (thread::ThreadId, Option<String>, bool);
#[cfg(test)]
static SLEEP_TEST_LOCK: std::sync::RwLock<()> = std::sync::RwLock::new(());
#[cfg(test)]
static SLEEP_CALL_LOG: Mutex<Vec<SleepCallRecord>> = Mutex::new(Vec::new());

/// Holds a shared barrier so async transfer tests that exercise `SleepGuard` do not
/// race against the exclusive global-counter assertions in `test_sleep_guard_*`.
#[cfg(test)]
pub(crate) fn sleep_guard_test_shared_lock() -> std::sync::RwLockReadGuard<'static, ()> {
    SLEEP_TEST_LOCK
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn sanitize_rel_path(rel: &str) -> Result<PathBuf, String> {
    if rel.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    if rel.starts_with('/') || rel.starts_with('\\') {
        return Err("文件路径不能为绝对路径".to_string());
    }
    let bytes = rel.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("文件路径不能包含盘符前缀".to_string());
    }
    if rel.contains(':') {
        return Err("文件路径不能包含冒号或 NTFS 备用数据流".to_string());
    }

    let mut clean = PathBuf::new();
    for raw_segment in rel.split(['/', '\\']) {
        if raw_segment.is_empty() || raw_segment == "." {
            continue;
        }
        if raw_segment == ".." {
            return Err("文件路径不能包含上级目录跳转 (..)".to_string());
        }

        let replaced: String = raw_segment
            .chars()
            .map(|c| {
                if matches!(c, '<' | '>' | '"' | '|' | '?' | '*') || (c as u32) <= 0x1F {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let trimmed = replaced.trim_end_matches(['.', ' ']);
        if trimmed.is_empty() {
            return Err("文件路径包含无效名称".to_string());
        }

        let stem = trimmed.split('.').next().unwrap_or("").trim_end_matches(' ');
        let final_segment = if is_windows_reserved_name(stem) {
            format!("_{trimmed}")
        } else {
            trimmed.to_string()
        };
        clean.push(final_segment);
    }

    if clean.as_os_str().is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    Ok(clean)
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches_numbered_device(&upper, "COM")
        || matches_numbered_device(&upper, "LPT")
}

fn matches_numbered_device(upper: &str, prefix: &str) -> bool {
    let Some(rest) = upper.strip_prefix(prefix) else {
        return false;
    };
    matches!(rest.as_bytes(), [b'1'..=b'9'])
}

#[cfg(windows)]
pub fn to_windows_extended_path(path: &Path) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    let raw_wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if is_extended_or_device_prefix(&raw_wide) || raw_wide.len() <= EXTENDED_PATH_THRESHOLD {
        return path.to_path_buf();
    }

    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let normalized = normalize_absolute_components(&abs);
    let mut wide: Vec<u16> = normalized
        .as_os_str()
        .encode_wide()
        .map(|ch| if ch == b'/' as u16 { b'\\' as u16 } else { ch })
        .collect();
    if is_extended_or_device_prefix(&wide) {
        return PathBuf::from(OsString::from_wide(&wide));
    }

    let mut prefixed = Vec::with_capacity(wide.len() + 8);
    if wide.len() >= 2 && wide[0] == b'\\' as u16 && wide[1] == b'\\' as u16 {
        prefixed.extend(r"\\?\UNC\".encode_utf16());
        wide.drain(..2);
        prefixed.extend(wide);
    } else {
        prefixed.extend(r"\\?\".encode_utf16());
        prefixed.extend(wide);
    }
    PathBuf::from(OsString::from_wide(&prefixed))
}

#[cfg(windows)]
fn is_extended_or_device_prefix(wide: &[u16]) -> bool {
    let ext: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    let dev: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'.' as u16, b'\\' as u16];
    wide.starts_with(&ext) || wide.starts_with(&dev)
}

#[cfg(windows)]
fn normalize_absolute_components(path: &Path) -> PathBuf {
    use std::path::Component;

    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[cfg(not(windows))]
pub fn to_windows_extended_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

fn candidate_path(target: &Path, attempt: u64) -> PathBuf {
    if attempt == 0 {
        return target.to_path_buf();
    }
    let Some(file_name) = target.file_name() else {
        return target.to_path_buf();
    };
    let name_path = Path::new(file_name);
    let stem = name_path
        .file_stem()
        .map(|s| s.to_string_lossy())
        .unwrap_or_else(|| file_name.to_string_lossy());
    let next_name = match name_path.extension() {
        Some(ext) => format!("{stem} ({attempt}).{}", ext.to_string_lossy()),
        None => format!("{stem} ({attempt})"),
    };
    target.with_file_name(next_name)
}

pub fn resolve_conflict_path(target: &Path) -> PathBuf {
    for attempt in 0u64.. {
        let candidate = candidate_path(target, attempt);
        match fs::symlink_metadata(to_windows_extended_path(&candidate)) {
            Ok(_) => {
                if attempt == u64::MAX {
                    return candidate;
                }
            }
            Err(err) if err.kind() == ErrorKind::NotFound => return candidate,
            Err(_) => return candidate,
        }
    }
    target.to_path_buf()
}

#[cfg(windows)]
fn rename_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS};
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let from_wide: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to_wide: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();

    // SAFETY: both slices are NUL-terminated UTF-16 buffers valid for the duration of the call.
    // flags = 0 omits MOVEFILE_REPLACE_EXISTING so MoveFileExW fails atomically on collision
    // across NTFS, FAT32, and exFAT without any TOCTOU window.
    let ok = unsafe { MoveFileExW(from_wide.as_ptr(), to_wide.as_ptr(), 0) };
    if ok != 0 {
        return Ok(());
    }

    let err = std::io::Error::last_os_error();
    if matches!(
        err.raw_os_error(),
        Some(code) if code == ERROR_ALREADY_EXISTS as i32 || code == ERROR_FILE_EXISTS as i32
    ) {
        return Err(std::io::Error::new(ErrorKind::AlreadyExists, err));
    }
    Err(err)
}

#[cfg(not(windows))]
fn rename_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::hard_link(from, to)?;
    let _ = fs::remove_file(from);
    Ok(())
}

fn commit_no_replace(part_path: &Path, desired_target: &Path) -> Result<PathBuf, String> {
    let expected_parent = desired_target.parent();
    let ext_part = to_windows_extended_path(part_path);
    let mut attempt = 0u64;

    loop {
        let candidate = candidate_path(desired_target, attempt);
        if candidate.parent() != expected_parent {
            return Err("目标文件路径越界，已拒绝保存".to_string());
        }
        match rename_no_replace(&ext_part, &to_windows_extended_path(&candidate)) {
            Ok(()) => return Ok(candidate),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => {
                attempt = attempt
                    .checked_add(1)
                    .ok_or_else(|| "目标目录同名文件过多，无法保存".to_string())?;
            }
            Err(err) => {
                return Err(format!(
                    "原子提交目标文件失败 ({}): {err}",
                    candidate.display()
                ));
            }
        }
    }
}

pub fn check_disk_headroom(dir: &Path, required_bytes: u64) -> Result<u64, String> {
    let required_with_headroom = required_bytes
        .checked_add(DISK_HEADROOM_BYTES)
        .ok_or_else(|| {
            format!(
                "目标磁盘剩余空间不足：需要超过 {}，已拒绝接收",
                format_bytes(required_bytes)
            )
        })?;

    let probe_dir = nearest_existing_dir(dir);
    let free_bytes = query_free_disk_bytes(&probe_dir)?;
    if free_bytes < required_with_headroom {
        return Err(format!(
            "目标磁盘剩余空间不足：需要 {}（含 100 MiB 安全预留），当前可用 {}",
            format_bytes(required_with_headroom),
            format_bytes(free_bytes)
        ));
    }
    Ok(free_bytes)
}

fn nearest_existing_dir(dir: &Path) -> PathBuf {
    let mut current = if dir.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        dir.to_path_buf()
    };
    while !to_windows_extended_path(&current).exists() {
        match current.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => current = parent.to_path_buf(),
            _ => {
                return if dir.is_absolute() {
                    current
                } else {
                    PathBuf::from(".")
                };
            }
        }
    }
    current
}

#[cfg(windows)]
fn query_free_disk_bytes(dir: &Path) -> Result<u64, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let extended = to_windows_extended_path(dir);
    let wide: Vec<u16> = extended.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free_available: u64 = 0;

    // SAFETY: wide is a NUL-terminated UTF-16 path and free_available is a valid out pointer.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        let err = std::io::Error::last_os_error();
        return Err(format!("获取目标磁盘剩余空间失败 ({}): {err}", dir.display()));
    }
    Ok(free_available)
}

#[cfg(not(windows))]
fn query_free_disk_bytes(_dir: &Path) -> Result<u64, String> {
    Err("当前平台暂不支持磁盘空间检查".to_string())
}

fn format_bytes(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    let val = bytes as f64;
    if val >= GIB {
        format!("{:.2} GiB", val / GIB)
    } else if val >= MIB {
        format!("{:.2} MiB", val / MIB)
    } else if val >= KIB {
        format!("{:.2} KiB", val / KIB)
    } else {
        format!("{bytes} B")
    }
}

pub fn compute_merkle_root(block_hashes: &[[u8; 32]]) -> String {
    let mut hasher = Sha256::new();
    for hash in block_hashes {
        hasher.update(hash);
    }
    hex::encode(hasher.finalize())
}

fn append_part_suffix(final_path: &Path) -> PathBuf {
    let mut os = final_path.as_os_str().to_os_string();
    os.push(PART_SUFFIX);
    PathBuf::from(os)
}

pub struct SsdPartWriter {
    file: File,
    final_path: PathBuf,
    part_path: PathBuf,
    expected_size: u64,
    bytes_written: u64,
    block_size: u64,
    buffer: Vec<u8>,
    buffer_limit: usize,
    block_hashes: Vec<[u8; 32]>,
    current_block_hasher: Sha256,
    current_block_bytes: u64,
    whole_hasher: Option<Sha256>,
}

impl SsdPartWriter {
    pub fn open(
        target_dir: &Path,
        rel_path: &str,
        expected_size: u64,
        resume_offset: u64,
        prior_block_hashes: Vec<[u8; 32]>,
        buffer_mb: u8,
        block_size: u64,
    ) -> Result<Self, String> {
        if block_size == 0 {
            return Err("校验块大小必须大于 0".to_string());
        }
        if resume_offset > expected_size {
            return Err("续传偏移超出文件预期大小".to_string());
        }
        if resume_offset > 0 {
            if resume_offset % block_size != 0 {
                return Err("续传偏移未对齐到校验块边界".to_string());
            }
            let expected_blocks = resume_offset / block_size;
            if prior_block_hashes.len() as u64 != expected_blocks {
                return Err("续传块哈希数量与偏移不一致".to_string());
            }
        } else if !prior_block_hashes.is_empty() {
            return Err("从头传输时不应携带历史块哈希".to_string());
        }

        let safe_rel = sanitize_rel_path(rel_path)?;
        let final_path = target_dir.join(&safe_rel);
        if !final_path.starts_with(target_dir) {
            return Err("目标文件路径越界，已拒绝创建".to_string());
        }
        let parent_dir = final_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(target_dir);
        let part_path = append_part_suffix(&final_path);
        let ext_part = to_windows_extended_path(&part_path);

        let file = if resume_offset == 0 {
            check_disk_headroom(parent_dir, expected_size)?;
            fs::create_dir_all(to_windows_extended_path(parent_dir))
                .map_err(|err| format!("创建目标目录失败 ({}): {err}", parent_dir.display()))?;
            let mut f = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(true)
                .open(&ext_part)
                .map_err(|err| format!("创建临时传输文件失败 ({}): {err}", part_path.display()))?;
            if expected_size > 0 {
                if let Err(err) = f.set_len(expected_size) {
                    drop(f);
                    let _ = fs::remove_file(&ext_part);
                    return Err(format!("预分配文件空间失败：{err}"));
                }
            }
            if let Err(err) = f.seek(SeekFrom::Start(0)) {
                drop(f);
                let _ = fs::remove_file(&ext_part);
                return Err(format!("定位临时传输文件失败：{err}"));
            }
            f
        } else {
            let mut f = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&ext_part)
                .map_err(|err| format!("打开续传临时文件失败 ({}): {err}", part_path.display()))?;
            let existing_len = f
                .metadata()
                .map_err(|err| format!("读取续传临时文件信息失败：{err}"))?
                .len();
            if existing_len < resume_offset {
                return Err("续传临时文件小于已验证偏移，无法续传".to_string());
            }
            let extra_needed = expected_size.saturating_sub(existing_len);
            if extra_needed > 0 {
                check_disk_headroom(parent_dir, extra_needed)?;
            }
            // Discard any unverified tail beyond the verified block boundary,
            // then restore expected_size pre-allocation without touching 0..resume_offset.
            f.set_len(resume_offset)
                .map_err(|err| format!("裁剪未校验尾段失败：{err}"))?;
            if expected_size > resume_offset {
                f.set_len(expected_size)
                    .map_err(|err| format!("恢复文件预分配空间失败：{err}"))?;
            }
            f.seek(SeekFrom::Start(resume_offset))
                .map_err(|err| format!("定位续传偏移失败：{err}"))?;
            f
        };

        let buffer_limit = (buffer_mb.clamp(2, 4) as usize) * 1024 * 1024;
        let whole_hasher = (resume_offset == 0).then(Sha256::new);

        Ok(Self {
            file,
            final_path,
            part_path,
            expected_size,
            bytes_written: resume_offset,
            block_size,
            buffer: Vec::with_capacity(buffer_limit),
            buffer_limit,
            block_hashes: prior_block_hashes,
            current_block_hasher: Sha256::new(),
            current_block_bytes: 0,
            whole_hasher,
        })
    }

    pub fn part_path(&self) -> &Path {
        &self.part_path
    }

    pub fn bytes_written(&self) -> u64 {
        self.bytes_written
    }

    pub fn write_data(&mut self, offset: u64, data: &[u8]) -> Result<(), String> {
        if offset != self.bytes_written {
            return Err(format!(
                "写入偏移不连续：期望 {}，实际 {offset}",
                self.bytes_written
            ));
        }
        let new_total = offset
            .checked_add(data.len() as u64)
            .ok_or_else(|| "写入长度溢出".to_string())?;
        if new_total > self.expected_size {
            return Err("写入数据超出文件预期大小".to_string());
        }
        if data.is_empty() {
            return Ok(());
        }

        self.current_block_hasher.update(data);
        self.current_block_bytes += data.len() as u64;
        if let Some(ref mut whole) = self.whole_hasher {
            whole.update(data);
        }
        self.bytes_written = new_total;

        let mut remaining = data;
        while !remaining.is_empty() {
            if self.buffer.is_empty() && remaining.len() >= self.buffer_limit {
                self.file
                    .write_all(&remaining[..self.buffer_limit])
                    .map_err(|err| format!("写入目标文件失败：{err}"))?;
                remaining = &remaining[self.buffer_limit..];
                continue;
            }
            let space = self.buffer_limit - self.buffer.len();
            let take = space.min(remaining.len());
            self.buffer.extend_from_slice(&remaining[..take]);
            remaining = &remaining[take..];
            if self.buffer.len() == self.buffer_limit {
                self.flush_buffer()?;
            }
        }
        Ok(())
    }

    pub fn verify_and_commit_block(
        &mut self,
        block_index: u32,
        expected_sha256: [u8; 32],
    ) -> Result<[u8; 32], String> {
        if block_index as usize != self.block_hashes.len() {
            return Err(format!(
                "校验块索引不匹配：期望 {}，实际 {block_index}",
                self.block_hashes.len()
            ));
        }
        let is_full_block = self.current_block_bytes == self.block_size;
        let is_final_partial =
            self.bytes_written == self.expected_size && self.current_block_bytes > 0;
        if !is_full_block && !is_final_partial {
            return Err(format!(
                "校验块字节数不匹配：当前 {} 字节，块大小 {} 字节",
                self.current_block_bytes, self.block_size
            ));
        }

        // Flush sequential write buffer only — never call per-block fsync.
        self.flush_buffer()?;
        let hasher = std::mem::take(&mut self.current_block_hasher);
        self.current_block_bytes = 0;
        let actual: [u8; 32] = hasher.finalize().into();

        if actual != expected_sha256 {
            return Err(format!(
                "第 {block_index} 个校验块哈希不匹配，期望 {}，实际 {}",
                hex::encode(expected_sha256),
                hex::encode(actual)
            ));
        }
        self.block_hashes.push(actual);
        Ok(actual)
    }

    pub fn finalize(
        mut self,
        expected_merkle: &str,
        expected_whole_sha256: Option<&str>,
        mtime_ms: Option<i64>,
    ) -> Result<PathBuf, String> {
        if self.bytes_written != self.expected_size {
            return Err(format!(
                "接收字节数与预期文件大小不一致：期望 {}，实际 {}",
                self.expected_size, self.bytes_written
            ));
        }

        if self.current_block_bytes > 0 || self.block_hashes.is_empty() {
            let hasher = std::mem::take(&mut self.current_block_hasher);
            let last_hash: [u8; 32] = hasher.finalize().into();
            self.block_hashes.push(last_hash);
            self.current_block_bytes = 0;
        }

        let actual_merkle = compute_merkle_root(&self.block_hashes);
        let expected_trimmed = expected_merkle.trim();
        if !actual_merkle.eq_ignore_ascii_case(expected_trimmed) {
            return Err(format!(
                "文件 Merkle 校验失败：期望 {expected_trimmed}，实际 {actual_merkle}"
            ));
        }

        if let (Some(expected_whole), Some(whole_hasher)) =
            (expected_whole_sha256, self.whole_hasher.take())
        {
            let trimmed_whole = expected_whole.trim();
            if !trimmed_whole.is_empty() {
                let actual_whole = hex::encode(whole_hasher.finalize());
                if !actual_whole.eq_ignore_ascii_case(trimmed_whole) {
                    return Err(format!(
                        "文件 SHA-256 校验失败：期望 {trimmed_whole}，实际 {actual_whole}"
                    ));
                }
            }
        }

        self.commit_file(mtime_ms)
    }

    pub fn finalize_raw(mut self, mtime_ms: Option<i64>) -> Result<(PathBuf, String), String> {
        if self.bytes_written != self.expected_size {
            return Err(format!(
                "接收字节数与预期文件大小不一致：期望 {}，实际 {}",
                self.expected_size, self.bytes_written
            ));
        }
        let whole_hasher = self
            .whole_hasher
            .take()
            .ok_or_else(|| "断点续传模式不支持直接计算整文件 SHA-256".to_string())?;
        let whole_sha256 = hex::encode(whole_hasher.finalize());
        let final_path = self.commit_file(mtime_ms)?;
        Ok((final_path, whole_sha256))
    }

    fn flush_buffer(&mut self) -> Result<(), String> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        self.file
            .write_all(&self.buffer)
            .map_err(|err| format!("刷新顺序写缓冲失败：{err}"))?;
        self.buffer.clear();
        Ok(())
    }

    fn commit_file(mut self, mtime_ms: Option<i64>) -> Result<PathBuf, String> {
        self.flush_buffer()?;
        self.file
            .flush()
            .map_err(|err| format!("刷新文件缓冲失败：{err}"))?;
        self.file
            .sync_data()
            .map_err(|err| format!("同步数据落盘失败：{err}"))?;

        if let Some(ms) = mtime_ms {
            let target_time = if ms >= 0 {
                UNIX_EPOCH.checked_add(Duration::from_millis(ms as u64))
            } else {
                UNIX_EPOCH.checked_sub(Duration::from_millis(ms.unsigned_abs()))
            };
            if let Some(mtime) = target_time {
                let _ = self.file.set_modified(mtime);
            }
        }

        drop(self.file);
        commit_no_replace(&self.part_path, &self.final_path)
    }
}

fn sleep_guard_sender() -> Option<&'static mpsc::Sender<bool>> {
    static SENDER: OnceLock<Option<mpsc::Sender<bool>>> = OnceLock::new();
    SENDER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<bool>();
            thread::Builder::new()
                .name("liuxia-sleep-guard".to_string())
                .spawn(move || {
                    while let Ok(inhibit) = rx.recv() {
                        set_system_sleep_inhibited(inhibit);
                    }
                })
                .ok()
                .map(|_| tx)
        })
        .as_ref()
}

pub struct SleepGuard {
    _private: (),
}

impl SleepGuard {
    pub fn acquire() -> Self {
        let mut count = SLEEP_GUARD_STATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let prev = *count;
        *count = prev.saturating_add(1);
        SLEEP_GUARD_COUNT.store(*count, Ordering::SeqCst);
        if prev == 0 {
            if let Some(tx) = sleep_guard_sender() {
                let _ = tx.send(true);
            }
        }
        Self { _private: () }
    }

    pub fn active_count() -> usize {
        SLEEP_GUARD_COUNT.load(Ordering::SeqCst)
    }
}

impl Drop for SleepGuard {
    fn drop(&mut self) {
        let mut count = SLEEP_GUARD_STATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *count == 0 {
            return;
        }
        *count -= 1;
        let next = *count;
        SLEEP_GUARD_COUNT.store(next, Ordering::SeqCst);
        if next == 0 {
            if let Some(tx) = sleep_guard_sender() {
                let _ = tx.send(false);
            }
        }
    }
}

#[cfg(windows)]
fn set_system_sleep_inhibited(inhibit: bool) {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };

    let flags = if inhibit {
        ES_CONTINUOUS | ES_SYSTEM_REQUIRED
    } else {
        ES_CONTINUOUS
    };
    // SAFETY: SetThreadExecutionState accepts bitflags with no pointer arguments.
    unsafe {
        let _ = SetThreadExecutionState(flags);
    }
    #[cfg(test)]
    record_sleep_call_for_test(inhibit);
}

#[cfg(not(windows))]
fn set_system_sleep_inhibited(inhibit: bool) {
    #[cfg(test)]
    record_sleep_call_for_test(inhibit);
    #[cfg(not(test))]
    let _ = inhibit;
}

#[cfg(test)]
fn record_sleep_call_for_test(inhibit: bool) {
    let mut log = SLEEP_CALL_LOG
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let current = thread::current();
    log.push((current.id(), current.name().map(str::to_owned), inhibit));
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::time::{Duration, UNIX_EPOCH};
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("liuxia-ssd-{}-{}", label, Uuid::new_v4()));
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

    fn sha256_bytes(data: &[u8]) -> [u8; 32] {
        Sha256::digest(data).into()
    }

    fn contains_cjk(text: &str) -> bool {
        text.chars()
            .any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
    }

    fn deterministic_bytes(len: usize, seed: u8) -> Vec<u8> {
        let mut out = Vec::with_capacity(len);
        let mut state: u32 = 0x1357_9BDF ^ (seed as u32);
        for _ in 0..len {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            out.push((state >> 24) as u8);
        }
        out
    }

    #[test]
    fn test_sanitize_rel_path_blocks_traversal_and_sanitizes_win32_reserved() {
        for bad in [
            "../a",
            "a/../../b",
            "/etc/passwd",
            r"\Windows\System32\cmd.exe",
            r"C:\a",
            "file.txt:ads",
            "sub/file.txt:Zone.Identifier",
            "",
        ] {
            let err = sanitize_rel_path(bad).expect_err(&format!("expected reject for {bad:?}"));
            assert!(contains_cjk(&err), "error must be Simplified Chinese: {err}");
        }

        assert_eq!(
            sanitize_rel_path("a/CON.txt").expect("sanitize CON.txt"),
            PathBuf::from("a").join("_CON.txt")
        );
        assert_eq!(
            sanitize_rel_path("nul").expect("sanitize nul"),
            PathBuf::from("_nul")
        );
        assert_eq!(
            sanitize_rel_path("dir/COM1.log").expect("sanitize COM1.log"),
            PathBuf::from("dir").join("_COM1.log")
        );
        assert_eq!(
            sanitize_rel_path("dir/LPT9").expect("sanitize LPT9"),
            PathBuf::from("dir").join("_LPT9")
        );
        assert_eq!(
            sanitize_rel_path("bad<>name .").expect("sanitize bad chars and trailing dot/space"),
            PathBuf::from("bad__name")
        );
        assert_eq!(
            sanitize_rel_path("a|b?c*d\"e\x01f").expect("sanitize illegal and control chars"),
            PathBuf::from("a_b_c_d_e_f")
        );
    }

    #[test]
    fn test_windows_extended_path_applies_over_240_chars() {
        let short = PathBuf::from(r"C:\Downloads\LiuXia\file.bin");
        assert_eq!(to_windows_extended_path(&short), short);

        let segment = "a".repeat(250);
        let long = PathBuf::from(format!(r"C:\Downloads\{segment}\file.bin"));
        assert!(long.to_string_lossy().len() > 260);

        let extended = to_windows_extended_path(&long);
        let ext_str = extended.to_string_lossy();
        assert!(
            ext_str.starts_with(r"\\?\"),
            "expected \\\\?\\ prefix, got: {ext_str}"
        );
        assert!(ext_str.ends_with(&format!(r"C:\Downloads\{segment}\file.bin")));
        assert_eq!(to_windows_extended_path(&extended), extended);
    }

    #[test]
    fn test_resolve_conflict_path_never_overwrites() {
        let dir = TempDirGuard::new("conflict");
        let base = dir.path().join("report.pdf");
        assert_eq!(resolve_conflict_path(&base), base);

        fs::write(&base, b"v0").expect("write report.pdf");
        assert_eq!(
            resolve_conflict_path(&base),
            dir.path().join("report (1).pdf")
        );

        fs::write(dir.path().join("report (1).pdf"), b"v1").expect("write report (1).pdf");
        assert_eq!(
            resolve_conflict_path(&base),
            dir.path().join("report (2).pdf")
        );

        let part = dir.path().join("pending.liuxia.part");
        fs::write(&part, b"v2").expect("write pending part");
        let err = rename_no_replace(&part, &base).expect_err("must fail atomically on collision");
        assert_eq!(err.kind(), ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&base).expect("read existing v0"), b"v0");
        assert_eq!(fs::read(&part).expect("part intact"), b"v2");
    }

    #[test]
    fn test_disk_headroom_rejects_impossible_size() {
        let dir = TempDirGuard::new("headroom");
        let free = check_disk_headroom(dir.path(), 1024).expect("small size should fit");
        assert!(free >= 1024 + 100 * 1024 * 1024);

        let err = check_disk_headroom(dir.path(), u64::MAX / 2)
            .expect_err("impossible size must be rejected");
        assert!(contains_cjk(&err), "error must be Simplified Chinese: {err}");
        assert!(err.contains("空间"), "unexpected error message: {err}");
    }

    #[test]
    fn test_ssd_writer_preallocates_flushes_and_renames_atomically() {
        let dir = TempDirGuard::new("prealloc");
        let block_size: u64 = 1024 * 1024;
        let payload = deterministic_bytes((block_size as usize) + 300_000, 17);
        let expected_size = payload.len() as u64;

        let hash0 = sha256_bytes(&payload[..block_size as usize]);
        let hash1 = sha256_bytes(&payload[block_size as usize..]);
        let expected_merkle = compute_merkle_root(&[hash0, hash1]);
        let expected_whole = hex::encode(sha256_bytes(&payload));

        // Pre-seed a colliding target file to verify non-overwriting atomic commit.
        let existing_target = dir.path().join("nested").join("video.bin");
        fs::create_dir_all(existing_target.parent().expect("parent")).expect("create parent");
        fs::write(&existing_target, b"existing-do-not-overwrite").expect("seed existing");

        let mut writer = SsdPartWriter::open(
            dir.path(),
            "nested/video.bin",
            expected_size,
            0,
            vec![],
            4,
            block_size,
        )
        .expect("open writer");

        let part_path = writer.part_path().to_path_buf();
        assert!(part_path.starts_with(dir.path().join("nested")));
        assert!(part_path.to_string_lossy().ends_with(".liuxia.part"));
        assert_eq!(
            fs::metadata(&part_path).expect("part metadata").len(),
            expected_size
        );

        let chunk_size = 256 * 1024;
        let mut offset = 0usize;
        while offset < block_size as usize {
            let end = (offset + chunk_size).min(block_size as usize);
            writer
                .write_data(offset as u64, &payload[offset..end])
                .expect("write block 0 chunk");
            offset = end;
        }
        assert_eq!(writer.bytes_written(), block_size);
        let committed0 = writer
            .verify_and_commit_block(0, hash0)
            .expect("commit block 0");
        assert_eq!(committed0, hash0);

        writer
            .write_data(block_size, &payload[block_size as usize..])
            .expect("write trailing partial block");
        assert_eq!(writer.bytes_written(), expected_size);

        let target_mtime_ms: i64 = 1_700_000_000_000;
        let final_path = writer
            .finalize(&expected_merkle, Some(&expected_whole), Some(target_mtime_ms))
            .expect("finalize writer");

        assert_eq!(final_path, dir.path().join("nested").join("video (1).bin"));
        assert!(!part_path.exists());
        assert_eq!(
            fs::read(&existing_target).expect("read existing"),
            b"existing-do-not-overwrite"
        );
        assert_eq!(fs::read(&final_path).expect("read final"), payload);

        let actual_mtime = fs::metadata(&final_path)
            .expect("final metadata")
            .modified()
            .expect("final mtime")
            .duration_since(UNIX_EPOCH)
            .expect("mtime since epoch");
        let expected_mtime = Duration::from_millis(target_mtime_ms as u64);
        let diff = actual_mtime.abs_diff(expected_mtime);
        assert!(
            diff <= Duration::from_secs(2),
            "mtime mismatch: actual={actual_mtime:?} expected={expected_mtime:?}"
        );
    }

    #[test]
    fn test_ssd_writer_finalize_raw_works_for_legacy_http() {
        let dir = TempDirGuard::new("raw");
        let payload = deterministic_bytes(600_000, 42);
        let expected_sha = hex::encode(sha256_bytes(&payload));

        let existing = dir.path().join("photo.jpg");
        fs::write(&existing, b"keep-original").expect("seed existing");

        let mut writer = SsdPartWriter::open(
            dir.path(),
            "photo.jpg",
            payload.len() as u64,
            0,
            vec![],
            2,
            64 * 1024 * 1024,
        )
        .expect("open raw writer");
        let part_path = writer.part_path().to_path_buf();

        for (idx, chunk) in payload.chunks(128 * 1024).enumerate() {
            writer
                .write_data((idx * 128 * 1024) as u64, chunk)
                .expect("write raw chunk");
        }

        let (final_path, actual_sha) = writer
            .finalize_raw(Some(1_710_000_000_000))
            .expect("finalize raw");
        assert_eq!(final_path, dir.path().join("photo (1).jpg"));
        assert_eq!(actual_sha, expected_sha);
        assert!(!part_path.exists());
        assert_eq!(fs::read(&existing).expect("read existing"), b"keep-original");
        assert_eq!(fs::read(&final_path).expect("read raw output"), payload);
    }

    #[test]
    fn test_mid_block_crash_truncates_and_resumes_with_zero_reread() {
        let dir = TempDirGuard::new("resume");
        let block_size: usize = 1024 * 1024;
        let payload = deterministic_bytes(2 * block_size, 99);
        let hash0 = sha256_bytes(&payload[..block_size]);
        let hash1 = sha256_bytes(&payload[block_size..]);
        let expected_merkle = compute_merkle_root(&[hash0, hash1]);

        let mut writer1 = SsdPartWriter::open(
            dir.path(),
            "big.bin",
            payload.len() as u64,
            0,
            vec![],
            2,
            block_size as u64,
        )
        .expect("open initial writer");
        let part_path = writer1.part_path().to_path_buf();

        // Write and commit block 0 (1 MiB verified).
        writer1
            .write_data(0, &payload[..block_size])
            .expect("write block 0");
        assert_eq!(
            writer1
                .verify_and_commit_block(0, hash0)
                .expect("commit block 0"),
            hash0
        );

        // Simulate writing an unverified 256 KiB tail flushed to disk before crashing.
        let dirty_tail = vec![0xEEu8; 256 * 1024];
        writer1
            .write_data(block_size as u64, &dirty_tail)
            .expect("write unverified tail");
        writer1
            .flush_buffer()
            .expect("flush dirty tail to simulate crash");
        drop(writer1);

        // Verify the dirty tail actually landed inside .liuxia.part before resume.
        let crashed_bytes = fs::read(&part_path).expect("read crashed part");
        assert_eq!(&crashed_bytes[block_size..block_size + 16], &[0xEEu8; 16]);

        // Reopen at verified block boundary (1 MiB) with prior hash0 only;
        // dirty tail is truncated away on resume, and block 0 is never re-read.
        let mut writer2 = SsdPartWriter::open(
            dir.path(),
            "big.bin",
            payload.len() as u64,
            block_size as u64,
            vec![hash0],
            2,
            block_size as u64,
        )
        .expect("reopen writer for resume");
        assert_eq!(writer2.bytes_written(), block_size as u64);

        // Verify the unverified dirty tail bytes at block_size were cleared/truncated on reopen.
        let after_reopen = fs::read(&part_path).expect("read part after resume reopen");
        assert_eq!(after_reopen.len(), payload.len());
        assert!(
            after_reopen[block_size..block_size + 256 * 1024]
                .iter()
                .all(|&b| b == 0),
            "unverified tail must be truncated/cleared on resume"
        );

        // Re-stream full block 1 cleanly from block_size boundary (zero re-read of block 0).
        for chunk_idx in 0..4 {
            let start = block_size + chunk_idx * 256 * 1024;
            let end = start + 256 * 1024;
            writer2
                .write_data(start as u64, &payload[start..end])
                .expect("write resumed block 1 chunk");
        }
        assert_eq!(
            writer2
                .verify_and_commit_block(1, hash1)
                .expect("commit block 1"),
            hash1
        );

        let final_path = writer2
            .finalize(&expected_merkle, None, None)
            .expect("finalize resumed file");
        assert!(!part_path.exists());
        assert_eq!(fs::read(&final_path).expect("read resumed output"), payload);
    }

    #[cfg(test)]
    fn wait_for_sleep_calls(expected_len: usize) -> Vec<SleepCallRecord> {
        for _ in 0..200 {
            let log = SLEEP_CALL_LOG
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if log.len() >= expected_len {
                return log[..expected_len].to_vec();
            }
            drop(log);
            thread::sleep(Duration::from_millis(5));
        }
        SLEEP_CALL_LOG
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    #[test]
    fn test_sleep_guard_refcount_balances_cleanly() {
        let _serial = SLEEP_TEST_LOCK
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let start_len = SLEEP_CALL_LOG
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len();
        let baseline = SleepGuard::active_count();
        let g1 = SleepGuard::acquire();
        assert_eq!(SleepGuard::active_count(), baseline + 1);
        let g2 = SleepGuard::acquire();
        assert_eq!(SleepGuard::active_count(), baseline + 2);
        drop(g2);
        assert_eq!(SleepGuard::active_count(), baseline + 1);
        drop(g1);
        assert_eq!(SleepGuard::active_count(), baseline);
        // Drain this test's queued transitions before releasing _serial.
        let calls = wait_for_sleep_calls(start_len + 2);
        assert_eq!(calls.len(), start_len + 2);
        assert!(calls[start_len].2);
        assert!(!calls[start_len + 1].2);
    }

    #[test]
    fn test_sleep_guard_cross_thread_acquire_and_drop_is_safe() {
        let _serial = SLEEP_TEST_LOCK
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(SleepGuard::active_count(), 0);
        let start_len = SLEEP_CALL_LOG
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len();

        let caller_tid = thread::current().id();
        let guard = SleepGuard::acquire();
        assert_eq!(SleepGuard::active_count(), 1);

        let drop_tid = thread::spawn(move || {
            let tid = thread::current().id();
            drop(guard);
            tid
        })
        .join()
        .expect("join sleep guard dropper thread");

        assert_eq!(SleepGuard::active_count(), 0);
        assert_ne!(caller_tid, drop_tid);

        let all_calls = wait_for_sleep_calls(start_len + 2);
        let captured = &all_calls[start_len..];
        assert_eq!(
            captured.len(),
            2,
            "expected acquire(true) and release(false) calls on dedicated thread"
        );
        let (acq_tid, ref acq_name, acq_inhibit) = captured[0];
        let (rel_tid, ref rel_name, rel_inhibit) = captured[1];
        assert!(acq_inhibit);
        assert!(!rel_inhibit);
        assert_eq!(acq_tid, rel_tid, "acquire and release must run on same OS thread");
        assert_ne!(acq_tid, caller_tid);
        assert_ne!(rel_tid, drop_tid);
        assert_eq!(acq_name.as_deref(), Some("liuxia-sleep-guard"));
        assert_eq!(rel_name.as_deref(), Some("liuxia-sleep-guard"));
    }
}
