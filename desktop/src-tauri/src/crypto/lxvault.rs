use aes_gcm::aead::{Aead, AeadInPlace, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use pbkdf2::pbkdf2_hmac;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const LXVAULT_MAGIC: &[u8; 4] = b"LXV1";
pub const LXVAULT_VERSION: u8 = 1;
pub const LXVAULT_PBKDF2_ITERATIONS: u32 = 200_000;
pub const LXVAULT_DEFAULT_CHUNK_SIZE: u32 = 64 * 1024;

const META_AAD: &[u8] = b"LXV1:META";
const FIXED_HEADER_LEN: usize = 41;
const GCM_TAG_LEN: usize = 16;
const MIN_CHUNK_SIZE: u32 = 16;
const MAX_CHUNK_SIZE: u32 = 64 * 1024 * 1024;
const MAX_META_LEN: u32 = 16 * 1024 * 1024;
const STREAM_IO_BUF_BYTES: usize = 2 * 1024 * 1024;
const MAX_FILENAME_CHARS: usize = 200;
const FALLBACK_FILENAME: &str = "未命名文件";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultMeta {
    pub file_name: String,
    pub mime_type: String,
    pub original_size: u64,
}

struct ParsedHeader {
    salt: [u8; 16],
    base_nonce: [u8; 12],
    chunk_size: u32,
    meta_len: usize,
}

struct PartFileGuard {
    path: PathBuf,
    armed: bool,
}

impl PartFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PartFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn derive_chunk_nonce(base_nonce: &[u8; 12], counter: u32) -> [u8; 12] {
    let mut nonce = *base_nonce;
    let low = u32::from_be_bytes([nonce[8], nonce[9], nonce[10], nonce[11]]);
    nonce[8..12].copy_from_slice(&(low ^ counter).to_be_bytes());
    nonce
}

fn make_chunk_aad(chunk_index: u32, is_final: bool) -> [u8; 9] {
    let mut aad = [0u8; 9];
    aad[0..4].copy_from_slice(LXVAULT_MAGIC);
    aad[4..8].copy_from_slice(&chunk_index.to_be_bytes());
    aad[8] = u8::from(is_final);
    aad
}

fn derive_cipher(password: &str, salt: &[u8; 16]) -> Aes256Gcm {
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(
        password.as_bytes(),
        salt,
        LXVAULT_PBKDF2_ITERATIONS,
        &mut key,
    );
    Aes256Gcm::new_from_slice(&key).expect("AES-256-GCM key length is always 32 bytes")
}

fn encode_meta_json(meta: &VaultMeta) -> Result<Vec<u8>, String> {
    let normalized = VaultMeta {
        file_name: meta.file_name.clone(),
        mime_type: if meta.mime_type.is_empty() {
            "application/octet-stream".to_string()
        } else {
            meta.mime_type.clone()
        },
        original_size: meta.original_size,
    };
    serde_json::to_vec(&normalized).map_err(|err| format!("序列化加密包元信息失败：{err}"))
}

fn parse_fixed_header(header: &[u8; FIXED_HEADER_LEN], total_len: u64) -> Result<ParsedHeader, String> {
    if &header[0..4] != LXVAULT_MAGIC {
        return Err("文件格式不匹配，不是流匣加密包（.lxvault）".to_string());
    }
    let version = header[4];
    if version != LXVAULT_VERSION {
        return Err(format!("不支持的加密包版本：{version}"));
    }

    let mut salt = [0u8; 16];
    salt.copy_from_slice(&header[5..21]);
    let mut base_nonce = [0u8; 12];
    base_nonce.copy_from_slice(&header[21..33]);

    let chunk_size = u32::from_be_bytes([header[33], header[34], header[35], header[36]]);
    let meta_len = u32::from_be_bytes([header[37], header[38], header[39], header[40]]);
    if !(MIN_CHUNK_SIZE..=MAX_CHUNK_SIZE).contains(&chunk_size)
        || meta_len < GCM_TAG_LEN as u32
        || meta_len > MAX_META_LEN
    {
        return Err("加密包元数据长度异常".to_string());
    }

    match (FIXED_HEADER_LEN as u64).checked_add(meta_len as u64) {
        Some(meta_end) if meta_end <= total_len => {}
        _ => return Err("加密包元数据长度异常".to_string()),
    }

    Ok(ParsedHeader {
        salt,
        base_nonce,
        chunk_size,
        meta_len: meta_len as usize,
    })
}

fn write_header(
    out: &mut impl Write,
    salt: &[u8; 16],
    base_nonce: &[u8; 12],
    chunk_size: u32,
    enc_meta: &[u8],
) -> Result<u64, String> {
    let meta_len: u32 = enc_meta
        .len()
        .try_into()
        .map_err(|_| "加密包元数据长度超出限制".to_string())?;
    let mut header = [0u8; FIXED_HEADER_LEN];
    header[0..4].copy_from_slice(LXVAULT_MAGIC);
    header[4] = LXVAULT_VERSION;
    header[5..21].copy_from_slice(salt);
    header[21..33].copy_from_slice(base_nonce);
    header[33..37].copy_from_slice(&chunk_size.to_be_bytes());
    header[37..41].copy_from_slice(&meta_len.to_be_bytes());

    out.write_all(&header)
        .map_err(|err| format!("写入加密包头失败：{err}"))?;
    out.write_all(enc_meta)
        .map_err(|err| format!("写入加密包元信息失败：{err}"))?;
    Ok(FIXED_HEADER_LEN as u64 + enc_meta.len() as u64)
}

fn decrypt_meta(
    cipher: &Aes256Gcm,
    base_nonce: &[u8; 12],
    enc_meta: &[u8],
) -> Result<VaultMeta, String> {
    let nonce = derive_chunk_nonce(base_nonce, 0);
    let plain_meta = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: enc_meta,
                aad: META_AAD,
            },
        )
        .map_err(|_| "口令错误或加密包头已被篡改".to_string())?;
    serde_json::from_slice::<VaultMeta>(&plain_meta)
        .map_err(|_| "口令错误或加密包头已被篡改".to_string())
}

fn validate_chunk_len(cipher_len: u32, chunk_size: u32, offset: u64, total_len: u64) -> Result<usize, String> {
    if cipher_len < GCM_TAG_LEN as u32 || cipher_len > chunk_size.saturating_add(GCM_TAG_LEN as u32) {
        return Err("加密包数据块长度异常".to_string());
    }
    match offset.checked_add(cipher_len as u64) {
        Some(end) if end <= total_len => Ok(cipher_len as usize),
        _ => Err("加密包数据块不完整（疑似截断）".to_string()),
    }
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM0"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT0"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
            | "CONIN$"
            | "CONOUT$"
            | "CLOCK$"
    )
}

fn truncate_filename_chars(name: &str, max_chars: usize) -> String {
    if name.chars().count() <= max_chars {
        return name.to_string();
    }
    let path = Path::new(name);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);

    if !ext.is_empty() && ext.chars().count() + 2 < max_chars {
        let keep = max_chars - ext.chars().count() - 1;
        let truncated_stem: String = stem.chars().take(keep).collect();
        let trimmed_stem = truncated_stem.trim_end_matches(['.', ' ']);
        if !trimmed_stem.is_empty() {
            return format!("{trimmed_stem}.{ext}");
        }
    }

    name.chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end_matches(['.', ' '])
        .to_string()
}

pub fn sanitize_single_filename(raw: &str) -> String {
    let last_segment = raw
        .split(['/', '\\'])
        .filter(|seg| !seg.is_empty())
        .next_back()
        .unwrap_or("");

    let replaced: String = last_segment
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(
                    c,
                    '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\'
                )
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            {
                '_'
            } else {
                c
            }
        })
        .collect();

    let mut cleaned = replaced
        .trim_start_matches(char::is_whitespace)
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace())
        .to_string();

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return FALLBACK_FILENAME.to_string();
    }

    if is_windows_reserved_name(&cleaned) {
        cleaned = format!("_{cleaned}");
    }

    cleaned = truncate_filename_chars(&cleaned, MAX_FILENAME_CHARS);
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return FALLBACK_FILENAME.to_string();
    }
    if is_windows_reserved_name(&cleaned) {
        cleaned = format!("_{cleaned}");
    }

    cleaned
}

fn format_disambiguated_path(dir: &Path, safe_name: &str, attempt: u32) -> PathBuf {
    if attempt == 0 {
        return dir.join(safe_name);
    }
    let path = Path::new(safe_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(FALLBACK_FILENAME);
    let candidate_name = match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => format!("{stem} ({attempt}).{ext}"),
        _ => format!("{stem} ({attempt})"),
    };
    dir.join(candidate_name)
}

fn create_unique_part_file(dir: &Path, base_name: &str) -> Result<(File, PathBuf), String> {
    let preferred = dir.join(format!("{base_name}.liuxia.part"));
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&preferred)
    {
        Ok(file) => return Ok((file, preferred)),
        Err(err) if err.kind() == ErrorKind::AlreadyExists => {}
        Err(err) => return Err(format!("创建临时文件失败：{err}")),
    }

    for _ in 0..16 {
        let candidate = dir.join(format!("{base_name}.{}.liuxia.part", Uuid::new_v4().simple()));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((file, candidate)),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("创建临时文件失败：{err}")),
        }
    }
    Err("创建临时文件失败：重试次数过多".to_string())
}

#[cfg(windows)]
fn rename_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS};
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let from_wide: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to_wide: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();

    // SAFETY: both slices are NUL-terminated UTF-16 buffers valid for the duration of the call.
    // Passing flags = 0 omits MOVEFILE_REPLACE_EXISTING so MoveFileExW fails atomically on
    // collision across NTFS, FAT32, and exFAT without leaving dangling hard links.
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

fn commit_part_no_overwrite(
    part_path: &Path,
    dst_dir: &Path,
    safe_name: &str,
    guard: &mut PartFileGuard,
) -> Result<PathBuf, String> {
    let mut attempt: u32 = 0;
    loop {
        let candidate = format_disambiguated_path(dst_dir, safe_name, attempt);
        if candidate.parent() != Some(dst_dir) {
            return Err("目标文件路径越界，已拒绝保存".to_string());
        }
        match rename_no_replace(part_path, &candidate) {
            Ok(()) => {
                guard.disarm();
                return Ok(candidate);
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => {
                attempt = attempt
                    .checked_add(1)
                    .ok_or_else(|| "目标目录同名文件过多，无法保存".to_string())?;
                continue;
            }
            Err(err) => return Err(format!("保存解密文件失败：{err}")),
        }
    }
}

fn read_up_to(reader: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0usize;
    while filled < buf.len() {
        let n = reader.read(&mut buf[filled..])?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    Ok(filled)
}

fn guess_mime_type(file_name: &str) -> &'static str {
    match Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("txt" | "md" | "log" | "csv") => "text/plain",
        Some("json") => "application/json",
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

pub fn encrypt_bytes_deterministic(
    plaintext: &[u8],
    meta: &VaultMeta,
    password: &str,
    salt: [u8; 16],
    base_nonce: [u8; 12],
    chunk_size: u32,
) -> Result<Vec<u8>, String> {
    if password.is_empty() {
        return Err("加密口令不能为空".to_string());
    }
    if !(MIN_CHUNK_SIZE..=MAX_CHUNK_SIZE).contains(&chunk_size) {
        return Err("无效的加密参数：分块大小不合法".to_string());
    }
    if plaintext.len() as u64 != meta.original_size {
        return Err("加密元信息中的文件大小与明文长度不一致".to_string());
    }

    let cipher = derive_cipher(password, &salt);
    let meta_json = encode_meta_json(meta)?;
    let meta_nonce = derive_chunk_nonce(&base_nonce, 0);
    let enc_meta = cipher
        .encrypt(
            Nonce::from_slice(&meta_nonce),
            Payload {
                msg: &meta_json,
                aad: META_AAD,
            },
        )
        .map_err(|_| "加密包元信息加密失败".to_string())?;

    let chunk_size_usize = chunk_size as usize;
    let total_chunks = if plaintext.is_empty() {
        1usize
    } else {
        plaintext.len().div_ceil(chunk_size_usize)
    };
    let estimated_len =
        FIXED_HEADER_LEN + enc_meta.len() + plaintext.len() + total_chunks * (4 + GCM_TAG_LEN) + 4;
    let mut out = Vec::with_capacity(estimated_len);
    write_header(&mut out, &salt, &base_nonce, chunk_size, &enc_meta)?;

    for i in 0..total_chunks {
        let chunk_index: u32 = i
            .try_into()
            .map_err(|_| "加密包分块数量超出限制".to_string())?;
        let counter = chunk_index
            .checked_add(1)
            .ok_or_else(|| "加密包分块数量超出限制".to_string())?;
        let start = i * chunk_size_usize;
        let end = (start + chunk_size_usize).min(plaintext.len());
        let is_final = i == total_chunks - 1;
        let nonce = derive_chunk_nonce(&base_nonce, counter);
        let aad = make_chunk_aad(chunk_index, is_final);

        let cipher_chunk = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &plaintext[start..end],
                    aad: &aad,
                },
            )
            .map_err(|_| "加密数据块失败".to_string())?;
        let cipher_len: u32 = cipher_chunk
            .len()
            .try_into()
            .map_err(|_| "加密数据块长度超出限制".to_string())?;
        out.extend_from_slice(&cipher_len.to_be_bytes());
        out.extend_from_slice(&cipher_chunk);
    }

    out.extend_from_slice(&0u32.to_be_bytes());
    Ok(out)
}

pub fn decrypt_bytes(encrypted: &[u8], password: &str) -> Result<(VaultMeta, Vec<u8>), String> {
    if encrypted.len() < FIXED_HEADER_LEN {
        return Err("无效的流匣加密包：文件头不完整".to_string());
    }
    let header_bytes: &[u8; FIXED_HEADER_LEN] = encrypted[0..FIXED_HEADER_LEN]
        .try_into()
        .expect("slice length matches FIXED_HEADER_LEN");
    let total_len = encrypted.len() as u64;
    let header = parse_fixed_header(header_bytes, total_len)?;

    let cipher = derive_cipher(password, &header.salt);
    let mut offset = FIXED_HEADER_LEN;
    let enc_meta = &encrypted[offset..offset + header.meta_len];
    offset += header.meta_len;

    let meta = decrypt_meta(&cipher, &header.base_nonce, enc_meta)?;
    let mut plaintext = Vec::new();
    let mut chunk_index: u32 = 0;
    let mut saw_end_marker = false;

    while offset + 4 <= encrypted.len() {
        let cipher_len = u32::from_be_bytes([
            encrypted[offset],
            encrypted[offset + 1],
            encrypted[offset + 2],
            encrypted[offset + 3],
        ]);
        offset += 4;
        if cipher_len == 0 {
            saw_end_marker = true;
            break;
        }
        let chunk_len =
            validate_chunk_len(cipher_len, header.chunk_size, offset as u64, total_len)?;
        let cipher_chunk = &encrypted[offset..offset + chunk_len];
        offset += chunk_len;

        let is_final = offset + 4 <= encrypted.len()
            && u32::from_be_bytes([
                encrypted[offset],
                encrypted[offset + 1],
                encrypted[offset + 2],
                encrypted[offset + 3],
            ]) == 0;
        let counter = chunk_index
            .checked_add(1)
            .ok_or_else(|| "加密包分块数量超出限制".to_string())?;
        let nonce = derive_chunk_nonce(&header.base_nonce, counter);
        let aad = make_chunk_aad(chunk_index, is_final);

        let plain_chunk = cipher
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: cipher_chunk,
                    aad: &aad,
                },
            )
            .map_err(|_| "数据完整性校验失败：密文已被篡改或截断".to_string())?;
        plaintext.extend_from_slice(&plain_chunk);
        chunk_index = counter;
    }

    if !saw_end_marker || offset != encrypted.len() || chunk_index == 0 {
        return Err("加密包结尾校验失败：文件被截断或存在多余尾部字节".to_string());
    }
    if plaintext.len() as u64 != meta.original_size {
        return Err("解密后文件大小与元信息不一致".to_string());
    }

    Ok((meta, plaintext))
}

pub fn encrypt_file_stream(
    src: &Path,
    dst: &Path,
    password: &str,
    on_progress: impl Fn(u64, u64),
) -> Result<u64, String> {
    if password.is_empty() {
        return Err("加密口令不能为空".to_string());
    }
    let src_meta = fs::metadata(src).map_err(|err| format!("读取源文件信息失败：{err}"))?;
    if !src_meta.is_file() {
        return Err("加密源文件不是普通文件".to_string());
    }
    let total_size = src_meta.len();
    let file_name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| FALLBACK_FILENAME.to_string());
    let vault_meta = VaultMeta {
        mime_type: guess_mime_type(&file_name).to_string(),
        file_name,
        original_size: total_size,
    };

    let mut salt = [0u8; 16];
    let mut base_nonce = [0u8; 12];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut base_nonce);

    let chunk_size = LXVAULT_DEFAULT_CHUNK_SIZE;
    let chunk_size_usize = chunk_size as usize;
    let cipher = derive_cipher(password, &salt);
    let meta_json = encode_meta_json(&vault_meta)?;
    let meta_nonce = derive_chunk_nonce(&base_nonce, 0);
    let enc_meta = cipher
        .encrypt(
            Nonce::from_slice(&meta_nonce),
            Payload {
                msg: &meta_json,
                aad: META_AAD,
            },
        )
        .map_err(|_| "加密包元信息加密失败".to_string())?;

    let parent_dir = match dst.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if dst.symlink_metadata().is_ok() {
        return Err("目标加密包已存在，已拒绝覆盖".to_string());
    }
    fs::create_dir_all(parent_dir).map_err(|err| format!("创建目标目录失败：{err}"))?;
    let dst_name = dst
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| "无效的目标加密包路径".to_string())?;

    let src_file = File::open(src).map_err(|err| format!("打开源文件失败：{err}"))?;
    let mut reader = BufReader::with_capacity(STREAM_IO_BUF_BYTES, src_file);

    let (part_file, part_path) = create_unique_part_file(parent_dir, &dst_name)?;
    let mut guard = PartFileGuard::new(part_path.clone());
    let mut writer = BufWriter::with_capacity(STREAM_IO_BUF_BYTES, part_file);

    let mut written_bytes = write_header(&mut writer, &salt, &base_nonce, chunk_size, &enc_meta)?;
    let total_chunks = if total_size == 0 {
        1u64
    } else {
        total_size.div_ceil(chunk_size as u64)
    };

    let mut chunk_buf = Vec::with_capacity(chunk_size_usize + GCM_TAG_LEN);
    let mut total_read: u64 = 0;

    for i in 0..total_chunks {
        let chunk_index: u32 = i
            .try_into()
            .map_err(|_| "加密包分块数量超出限制".to_string())?;
        let counter = chunk_index
            .checked_add(1)
            .ok_or_else(|| "加密包分块数量超出限制".to_string())?;

        chunk_buf.resize(chunk_size_usize, 0);
        let n = if total_size == 0 {
            0
        } else {
            read_up_to(&mut reader, &mut chunk_buf)
                .map_err(|err| format!("读取源文件数据失败：{err}"))?
        };
        chunk_buf.truncate(n);
        total_read = total_read
            .checked_add(n as u64)
            .ok_or_else(|| "源文件体积超出限制".to_string())?;

        let is_final = i == total_chunks - 1;
        let nonce = derive_chunk_nonce(&base_nonce, counter);
        let aad = make_chunk_aad(chunk_index, is_final);
        cipher
            .encrypt_in_place(Nonce::from_slice(&nonce), &aad, &mut chunk_buf)
            .map_err(|_| "加密数据块失败".to_string())?;

        let cipher_len: u32 = chunk_buf
            .len()
            .try_into()
            .map_err(|_| "加密数据块长度超出限制".to_string())?;
        writer
            .write_all(&cipher_len.to_be_bytes())
            .map_err(|err| format!("写入加密包数据块长度失败：{err}"))?;
        writer
            .write_all(&chunk_buf)
            .map_err(|err| format!("写入加密包数据块失败：{err}"))?;
        written_bytes += 4 + chunk_buf.len() as u64;
        on_progress(total_read, total_size);
    }

    if total_read != total_size {
        return Err("源文件在加密过程中发生变化，请重试".to_string());
    }
    let mut probe = [0u8; 1];
    if reader
        .read(&mut probe)
        .map_err(|err| format!("校验源文件结尾失败：{err}"))?
        != 0
    {
        return Err("源文件在加密过程中发生变化，请重试".to_string());
    }

    writer
        .write_all(&0u32.to_be_bytes())
        .map_err(|err| format!("写入加密包结束标记失败：{err}"))?;
    written_bytes += 4;

    let inner = writer
        .into_inner()
        .map_err(|err| format!("刷新加密包缓冲失败：{}", err.error()))?;
    inner
        .sync_data()
        .map_err(|err| format!("同步加密包落盘失败：{err}"))?;
    drop(inner);

    match rename_no_replace(&part_path, dst) {
        Ok(()) => {
            guard.disarm();
            Ok(written_bytes)
        }
        Err(err) if err.kind() == ErrorKind::AlreadyExists => {
            Err("目标加密包已存在，已拒绝覆盖".to_string())
        }
        Err(err) => Err(format!("提交加密包文件失败：{err}")),
    }
}

pub fn decrypt_file_stream(
    src: &Path,
    dst_dir: &Path,
    password: &str,
    on_progress: impl Fn(u64, u64),
) -> Result<(PathBuf, VaultMeta), String> {
    let src_meta = fs::metadata(src).map_err(|err| format!("读取加密包信息失败：{err}"))?;
    if !src_meta.is_file() {
        return Err("待解密路径不是普通文件".to_string());
    }
    let total_len = src_meta.len();
    if total_len < FIXED_HEADER_LEN as u64 {
        return Err("无效的流匣加密包：文件头不完整".to_string());
    }

    let src_file = File::open(src).map_err(|err| format!("打开加密包失败：{err}"))?;
    let mut reader = BufReader::with_capacity(STREAM_IO_BUF_BYTES, src_file);

    let mut header_bytes = [0u8; FIXED_HEADER_LEN];
    reader
        .read_exact(&mut header_bytes)
        .map_err(|_| "无效的流匣加密包：文件头不完整".to_string())?;
    let header = parse_fixed_header(&header_bytes, total_len)?;

    let cipher = derive_cipher(password, &header.salt);
    let mut enc_meta = vec![0u8; header.meta_len];
    reader
        .read_exact(&mut enc_meta)
        .map_err(|_| "加密包元信息不完整（疑似截断）".to_string())?;
    let mut offset = FIXED_HEADER_LEN as u64 + header.meta_len as u64;

    let meta = decrypt_meta(&cipher, &header.base_nonce, &enc_meta)?;
    let safe_name = sanitize_single_filename(&meta.file_name);

    fs::create_dir_all(dst_dir).map_err(|err| format!("创建目标目录失败：{err}"))?;
    let (part_file, part_path) = create_unique_part_file(dst_dir, &safe_name)?;
    let mut guard = PartFileGuard::new(part_path.clone());
    let mut writer = BufWriter::with_capacity(STREAM_IO_BUF_BYTES, part_file);

    let mut len_buf = [0u8; 4];
    reader
        .read_exact(&mut len_buf)
        .map_err(|_| "加密包结尾校验失败：文件被截断或缺少结束标记".to_string())?;
    offset += 4;
    let mut cipher_len = u32::from_be_bytes(len_buf);
    if cipher_len == 0 {
        return Err("加密包结尾校验失败：缺少数据块".to_string());
    }

    let mut chunk_buf = Vec::with_capacity(header.chunk_size as usize + GCM_TAG_LEN);
    let mut chunk_index: u32 = 0;
    let mut written_bytes: u64 = 0;

    while cipher_len != 0 {
        let chunk_len = validate_chunk_len(cipher_len, header.chunk_size, offset, total_len)?;
        chunk_buf.resize(chunk_len, 0);
        reader
            .read_exact(&mut chunk_buf)
            .map_err(|_| "加密包数据块不完整（疑似截断）".to_string())?;
        offset += chunk_len as u64;

        reader
            .read_exact(&mut len_buf)
            .map_err(|_| "加密包结尾校验失败：文件被截断或缺少结束标记".to_string())?;
        let next_len = u32::from_be_bytes(len_buf);
        offset += 4;

        let is_final = next_len == 0;
        let counter = chunk_index
            .checked_add(1)
            .ok_or_else(|| "加密包分块数量超出限制".to_string())?;
        let nonce = derive_chunk_nonce(&header.base_nonce, counter);
        let aad = make_chunk_aad(chunk_index, is_final);

        cipher
            .decrypt_in_place(Nonce::from_slice(&nonce), &aad, &mut chunk_buf)
            .map_err(|_| "数据完整性校验失败：密文已被篡改或截断".to_string())?;

        writer
            .write_all(&chunk_buf)
            .map_err(|err| format!("写入解密文件失败：{err}"))?;
        written_bytes = written_bytes
            .checked_add(chunk_buf.len() as u64)
            .ok_or_else(|| "解密后文件大小超出限制".to_string())?;
        chunk_index = counter;
        on_progress(offset.min(total_len), total_len);
        cipher_len = next_len;
    }

    let mut extra = [0u8; 1];
    let has_extra = reader
        .read(&mut extra)
        .map_err(|err| format!("校验加密包结尾失败：{err}"))?
        != 0;
    if offset != total_len || has_extra || chunk_index == 0 {
        return Err("加密包结尾校验失败：文件被截断或存在多余尾部字节".to_string());
    }
    if written_bytes != meta.original_size {
        return Err("解密后文件大小与元信息不一致".to_string());
    }

    let inner = writer
        .into_inner()
        .map_err(|err| format!("刷新解密文件缓冲失败：{}", err.error()))?;
    inner
        .sync_data()
        .map_err(|err| format!("同步解密文件落盘失败：{err}"))?;
    drop(inner);

    let final_path = commit_part_no_overwrite(&part_path, dst_dir, &safe_name, &mut guard)?;
    Ok((final_path, meta))
}

pub fn compute_file_sha256(path: &Path, on_progress: impl Fn(u64, u64)) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|err| format!("读取文件信息失败：{err}"))?;
    if !meta.is_file() {
        return Err("待校验路径不是普通文件".to_string());
    }
    let total_size = meta.len();
    let mut file = File::open(path).map_err(|err| format!("打开待校验文件失败：{err}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; STREAM_IO_BUF_BYTES];
    let mut bytes_read: u64 = 0;

    if total_size == 0 {
        on_progress(0, 0);
        return Ok(hex::encode(hasher.finalize()));
    }

    loop {
        let n = file
            .read(&mut buf)
            .map_err(|err| format!("读取待校验文件失败：{err}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        bytes_read = bytes_read
            .checked_add(n as u64)
            .ok_or_else(|| "待校验文件体积超出限制".to_string())?;
        on_progress(bytes_read.min(total_size), total_size);
    }

    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("liuxia-lxvault-{}-{}", label, Uuid::new_v4()));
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

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenVector {
        format: String,
        version: u8,
        pbkdf2_iterations: u32,
        password: String,
        salt_hex: String,
        base_nonce_hex: String,
        chunk_size: u32,
        meta: VaultMeta,
        plaintext_utf8: String,
        ciphertext_hex: String,
    }

    fn load_golden() -> GoldenVector {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("docs")
            .join("test-vectors")
            .join("lxvault-golden.json");
        let raw = fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read golden vector at {}: {e}", path.display()));
        serde_json::from_str(&raw).expect("parse golden vector JSON")
    }

    fn assert_contains_cjk(msg: &str) {
        assert!(
            msg.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
            "expected Simplified Chinese error message, got: {msg}"
        );
    }

    fn assert_no_part_files(dir: &Path) {
        let leftovers: Vec<String> = fs::read_dir(dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".liuxia.part"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "unexpected .liuxia.part leftovers: {leftovers:?}"
        );
    }

    #[test]
    fn test_golden_vector_encrypt_and_decrypt_byte_exact() {
        let golden = load_golden();
        assert_eq!(golden.format.as_bytes(), LXVAULT_MAGIC);
        assert_eq!(golden.version, LXVAULT_VERSION);
        assert_eq!(golden.pbkdf2_iterations, LXVAULT_PBKDF2_ITERATIONS);

        let salt: [u8; 16] = hex::decode(&golden.salt_hex)
            .expect("decode saltHex")
            .try_into()
            .expect("salt len 16");
        let base_nonce: [u8; 12] = hex::decode(&golden.base_nonce_hex)
            .expect("decode baseNonceHex")
            .try_into()
            .expect("base nonce len 12");

        let encrypted = encrypt_bytes_deterministic(
            golden.plaintext_utf8.as_bytes(),
            &golden.meta,
            &golden.password,
            salt,
            base_nonce,
            golden.chunk_size,
        )
        .expect("encrypt golden vector");

        assert_eq!(hex::encode(&encrypted), golden.ciphertext_hex);

        let (decoded_meta, decoded_plain) =
            decrypt_bytes(&encrypted, &golden.password).expect("decrypt golden vector");
        assert_eq!(decoded_meta, golden.meta);
        assert_eq!(decoded_meta.file_name, "黄金测试.txt");
        assert_eq!(
            String::from_utf8(decoded_plain).expect("utf8 plaintext"),
            "流匣跨端加密黄金向量-LiuXia-v1"
        );
    }

    #[test]
    fn test_empty_file_stream_round_trip() {
        let tmp = TempDirGuard::new("empty");
        let src = tmp.path().join("empty.bin");
        let enc = tmp.path().join("empty.lxvault");
        let out_dir = tmp.path().join("out");
        fs::write(&src, b"").expect("write empty file");
        fs::create_dir_all(&out_dir).expect("create out dir");

        let written = encrypt_file_stream(&src, &enc, "EmptyPass#1", |_, _| {})
            .expect("encrypt empty file");
        let enc_bytes = fs::read(&enc).expect("read encrypted empty file");
        assert_eq!(written, enc_bytes.len() as u64);

        // Header (41B) + encrypted meta + 1 final empty chunk ([u32be 16][16B tag]) + EOF marker (0x00000000)
        assert_eq!(&enc_bytes[..4], LXVAULT_MAGIC);
        assert_eq!(enc_bytes[4], LXVAULT_VERSION);
        let meta_len = u32::from_be_bytes(enc_bytes[37..41].try_into().unwrap()) as usize;
        let after_meta = 41 + meta_len;
        assert_eq!(enc_bytes.len(), after_meta + 4 + 16 + 4);
        assert_eq!(
            u32::from_be_bytes(enc_bytes[after_meta..after_meta + 4].try_into().unwrap()),
            16
        );
        assert_eq!(&enc_bytes[enc_bytes.len() - 4..], &[0, 0, 0, 0]);

        let (out_path, meta) = decrypt_file_stream(&enc, &out_dir, "EmptyPass#1", |_, _| {})
            .expect("decrypt empty file");
        assert_eq!(meta.file_name, "empty.bin");
        assert_eq!(meta.original_size, 0);
        assert_eq!(out_path, out_dir.join("empty.bin"));
        assert_eq!(fs::read(&out_path).expect("read decrypted empty file"), b"");
        assert_no_part_files(&out_dir);

        let sha = compute_file_sha256(&out_path, |_, _| {}).expect("sha256 empty file");
        assert_eq!(
            sha,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn test_wrong_password_truncated_and_trailing_bytes_rejected() {
        let tmp = TempDirGuard::new("tamper");
        let out_dir = tmp.path().join("out");
        fs::create_dir_all(&out_dir).expect("create out dir");

        let meta = VaultMeta {
            file_name: "secret.txt".to_string(),
            mime_type: "text/plain".to_string(),
            original_size: 48,
        };
        let payload = vec![0x42u8; 48];
        let valid = encrypt_bytes_deterministic(
            &payload,
            &meta,
            "CorrectHorseBattery",
            [7u8; 16],
            [9u8; 12],
            16,
        )
        .expect("encrypt payload");

        // 1. Wrong password
        let wrong_pw_err = decrypt_bytes(&valid, "WrongPassword").expect_err("wrong password");
        assert_contains_cjk(&wrong_pw_err);
        let valid_path = tmp.path().join("valid.lxvault");
        fs::write(&valid_path, &valid).expect("write valid");
        let stream_wrong_err =
            decrypt_file_stream(&valid_path, &out_dir, "WrongPassword", |_, _| {})
                .expect_err("stream wrong password");
        assert_contains_cjk(&stream_wrong_err);
        assert_no_part_files(&out_dir);

        // 2. Truncated stream (missing EOF marker / tail bytes)
        let truncated = valid[..valid.len() - 4].to_vec();
        let trunc_err = decrypt_bytes(&truncated, "CorrectHorseBattery").expect_err("truncated");
        assert_contains_cjk(&trunc_err);
        let trunc_path = tmp.path().join("truncated.lxvault");
        fs::write(&trunc_path, &truncated).expect("write truncated");
        let stream_trunc_err =
            decrypt_file_stream(&trunc_path, &out_dir, "CorrectHorseBattery", |_, _| {})
                .expect_err("stream truncated");
        assert_contains_cjk(&stream_trunc_err);
        assert_no_part_files(&out_dir);

        // 3. Extra trailing bytes after 0x00000000 EOF sentinel
        let mut trailing = valid.clone();
        trailing.extend_from_slice(&[0xde, 0xad, 0xbe, 0xef]);
        let trail_err = decrypt_bytes(&trailing, "CorrectHorseBattery").expect_err("trailing");
        assert_contains_cjk(&trail_err);
        let trail_path = tmp.path().join("trailing.lxvault");
        fs::write(&trail_path, &trailing).expect("write trailing");
        let stream_trail_err =
            decrypt_file_stream(&trail_path, &out_dir, "CorrectHorseBattery", |_, _| {})
                .expect_err("stream trailing");
        assert_contains_cjk(&stream_trail_err);
        assert_no_part_files(&out_dir);
    }

    #[test]
    fn test_decrypt_sanitizes_malicious_traversal_and_reserved_filename() {
        let tmp = TempDirGuard::new("sanitize");
        let dst_dir = tmp.path().join("safe_dst");
        fs::create_dir_all(&dst_dir).expect("create safe_dst");

        // Pre-populate existing file to confirm no silent overwrite occurs
        let existing_evil = dst_dir.join("evil.exe");
        fs::write(&existing_evil, b"original-sentinel").expect("write existing evil.exe");

        // Direct sanitizer assertions
        let s_traversal = sanitize_single_filename("../../evil.exe");
        assert!(!s_traversal.contains('/'));
        assert!(!s_traversal.contains('\\'));
        assert!(!s_traversal.contains(".."));
        assert_eq!(s_traversal, "evil.exe");

        let s_win_traversal = sanitize_single_filename(r"..\..\Windows\System32\cmd.exe");
        assert_eq!(s_win_traversal, "cmd.exe");

        let s_reserved = sanitize_single_filename("CON.txt");
        let s_reserved_stem = s_reserved
            .split('.')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        assert_ne!(s_reserved_stem, "CON");
        assert!(!s_reserved.is_empty());

        let s_lpt = sanitize_single_filename("lpt1 .bin");
        let s_lpt_stem = s_lpt
            .split('.')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        assert_ne!(s_lpt_stem, "LPT1");

        let s_ads = sanitize_single_filename("report.txt:hidden.exe");
        assert!(!s_ads.contains(':'));

        let s_ctrl = sanitize_single_filename("bad\0name\r\n<test>?.txt.. ");
        assert!(!s_ctrl.chars().any(|c| c.is_control()));
        assert!(!s_ctrl.contains(['<', '>', ':', '"', '|', '?', '*', '/', '\\']));
        assert!(!s_ctrl.ends_with('.'));
        assert!(!s_ctrl.ends_with(' '));

        let s_dotdot = sanitize_single_filename("..");
        assert!(!s_dotdot.is_empty());
        assert_ne!(s_dotdot, "..");
        assert_ne!(s_dotdot, ".");

        // End-to-end stream decrypt with "../../evil.exe"
        let payload = b"not actually evil";
        let meta_traversal = VaultMeta {
            file_name: "../../evil.exe".to_string(),
            mime_type: "application/octet-stream".to_string(),
            original_size: payload.len() as u64,
        };
        let enc_traversal = encrypt_bytes_deterministic(
            payload,
            &meta_traversal,
            "SafePass!1",
            [1u8; 16],
            [2u8; 12],
            64,
        )
        .expect("encrypt traversal");
        let enc_traversal_path = tmp.path().join("trav.lxvault");
        fs::write(&enc_traversal_path, &enc_traversal).expect("write traversal vault");

        let (saved_path, _) =
            decrypt_file_stream(&enc_traversal_path, &dst_dir, "SafePass!1", |_, _| {})
                .expect("decrypt traversal");
        assert_eq!(saved_path.parent(), Some(dst_dir.as_path()));
        assert_ne!(saved_path, existing_evil);
        assert_eq!(
            saved_path.file_name().and_then(|n| n.to_str()),
            Some("evil (1).exe")
        );
        assert!(!tmp.path().join("evil.exe").exists());
        assert!(!tmp.path().parent().unwrap().join("evil.exe").exists());
        assert_eq!(
            fs::read(&existing_evil).expect("read sentinel"),
            b"original-sentinel"
        );
        assert_eq!(fs::read(&saved_path).expect("read decrypted"), payload);

        // End-to-end stream decrypt with "CON.txt"
        let meta_reserved = VaultMeta {
            file_name: "CON.txt".to_string(),
            mime_type: "text/plain".to_string(),
            original_size: payload.len() as u64,
        };
        let enc_reserved = encrypt_bytes_deterministic(
            payload,
            &meta_reserved,
            "SafePass!1",
            [3u8; 16],
            [4u8; 12],
            64,
        )
        .expect("encrypt reserved");
        let enc_reserved_path = tmp.path().join("con.lxvault");
        fs::write(&enc_reserved_path, &enc_reserved).expect("write reserved vault");

        let (saved_reserved, _) =
            decrypt_file_stream(&enc_reserved_path, &dst_dir, "SafePass!1", |_, _| {})
                .expect("decrypt reserved");
        assert_eq!(saved_reserved.parent(), Some(dst_dir.as_path()));
        let saved_name = saved_reserved
            .file_name()
            .and_then(|n| n.to_str())
            .expect("utf8 name");
        let stem = saved_name
            .split('.')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        assert_ne!(stem, "CON");
        assert_eq!(fs::read(&saved_reserved).expect("read reserved"), payload);
        assert_no_part_files(&dst_dir);
    }

    #[test]
    fn test_streaming_8mb_roundtrip_and_sha256_match() {
        let tmp = TempDirGuard::new("8mb");
        let src = tmp.path().join("payload-8mb.bin");
        let enc = tmp.path().join("payload-8mb.lxvault");
        let out_dir = tmp.path().join("out");
        fs::create_dir_all(&out_dir).expect("create out dir");

        let total_size: usize = 8 * 1024 * 1024;
        let mut state: u64 = 0x517cc1b727220a95;
        let mut expected_hasher = Sha256::new();
        {
            let mut file = fs::File::create(&src).expect("create 8mb src");
            let mut buf = vec![0u8; 64 * 1024];
            let mut written = 0usize;
            while written < total_size {
                for chunk in buf.chunks_exact_mut(8) {
                    state ^= state << 13;
                    state ^= state >> 7;
                    state ^= state << 17;
                    chunk.copy_from_slice(&state.to_le_bytes());
                }
                file.write_all(&buf).expect("write 8mb chunk");
                expected_hasher.update(&buf);
                written += buf.len();
            }
            file.flush().expect("flush 8mb src");
        }
        let expected_sha = hex::encode(expected_hasher.finalize());

        let enc_calls = AtomicU64::new(0);
        let enc_len = encrypt_file_stream(&src, &enc, "Stream8MB!Pass", |done, total| {
            assert!(done <= total);
            enc_calls.fetch_add(1, Ordering::Relaxed);
        })
        .expect("encrypt 8mb");
        assert!(enc_calls.load(Ordering::Relaxed) > 0);
        assert_eq!(enc_len, fs::metadata(&enc).expect("enc meta").len());

        let dec_calls = AtomicU64::new(0);
        let (dec_path, meta) =
            decrypt_file_stream(&enc, &out_dir, "Stream8MB!Pass", |done, total| {
                assert!(done <= total);
                dec_calls.fetch_add(1, Ordering::Relaxed);
            })
            .expect("decrypt 8mb");
        assert!(dec_calls.load(Ordering::Relaxed) > 0);
        assert_eq!(meta.file_name, "payload-8mb.bin");
        assert_eq!(meta.original_size, total_size as u64);
        assert_eq!(dec_path, out_dir.join("payload-8mb.bin"));
        assert_eq!(
            fs::metadata(&dec_path).expect("dec meta").len(),
            total_size as u64
        );

        let src_sha = compute_file_sha256(&src, |_, _| {}).expect("sha256 src");
        let dec_sha = compute_file_sha256(&dec_path, |_, _| {}).expect("sha256 dec");
        assert_eq!(src_sha, expected_sha);
        assert_eq!(dec_sha, expected_sha);
        assert_no_part_files(&out_dir);
    }

    #[test]
    fn test_encrypt_file_stream_refuses_to_overwrite_existing_dst() {
        let tmp = TempDirGuard::new("no-overwrite-enc");
        let src = tmp.path().join("source.txt");
        let dst = tmp.path().join("target.lxvault");
        fs::write(&src, b"new plaintext payload").expect("write src");
        fs::write(&dst, b"existing-vault-sentinel").expect("write existing dst");

        let err = encrypt_file_stream(&src, &dst, "NoOverwrite!1", |_, _| {})
            .expect_err("must refuse to overwrite existing dst");
        assert_contains_cjk(&err);
        assert!(err.contains("已存在"), "unexpected error message: {err}");
        assert_eq!(
            fs::read(&dst).expect("read existing dst"),
            b"existing-vault-sentinel"
        );
        assert_no_part_files(tmp.path());
    }

    #[test]
    fn test_commit_part_no_overwrite_disambiguates_existing_targets() {
        let tmp = TempDirGuard::new("atomic-commit");
        let dst_dir = tmp.path().join("dst");
        fs::create_dir_all(&dst_dir).expect("create dst dir");

        let existing_0 = dst_dir.join("report.txt");
        let existing_1 = dst_dir.join("report (1).txt");
        fs::write(&existing_0, b"v0").expect("write v0");
        fs::write(&existing_1, b"v1").expect("write v1");

        let (mut part_file, part_path) =
            create_unique_part_file(&dst_dir, "report.txt").expect("create part file");
        part_file.write_all(b"v2-new").expect("write part data");
        part_file.flush().expect("flush part");
        drop(part_file);

        // Direct atomic no-replace collision check must fail with AlreadyExists without altering files.
        let collide_err =
            rename_no_replace(&part_path, &existing_0).expect_err("atomic collision must fail");
        assert_eq!(collide_err.kind(), ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&existing_0).expect("read v0 after collide"), b"v0");
        assert_eq!(fs::read(&part_path).expect("part intact after collide"), b"v2-new");

        // commit_part_no_overwrite skips existing report.txt and report (1).txt atomically.
        let mut guard = PartFileGuard::new(part_path.clone());
        let saved = commit_part_no_overwrite(&part_path, &dst_dir, "report.txt", &mut guard)
            .expect("atomic disambiguating commit");
        assert!(!guard.armed);
        assert_eq!(saved, dst_dir.join("report (2).txt"));
        assert!(!part_path.exists());
        assert_eq!(fs::read(&existing_0).expect("read v0"), b"v0");
        assert_eq!(fs::read(&existing_1).expect("read v1"), b"v1");
        assert_eq!(fs::read(&saved).expect("read v2"), b"v2-new");
        assert_no_part_files(&dst_dir);
    }
}
