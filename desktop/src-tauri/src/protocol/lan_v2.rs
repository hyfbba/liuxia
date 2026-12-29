use crate::net::trust::{derive_sas_6, DeviceIdentity, TrustStore, TrustedPeer};
use crate::storage::resume_ledger::{ResumeEntry, ResumeLedger, CHECKPOINT_BLOCK_BYTES};
use crate::storage::ssd_writer::{
    check_disk_headroom, compute_merkle_root, sanitize_rel_path, to_windows_extended_path,
    SleepGuard, SsdPartWriter, PART_SUFFIX,
};
use rand::RngCore;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls13_signature, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{
    CertificateError, ClientConfig, DigitallySignedStruct, DistinguishedName, Error as TlsError,
    PeerMisbehaved, ServerConfig, SignatureScheme,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use socket2::SockRef;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch, Mutex as AsyncMutex};
use tokio::task::{JoinHandle, JoinSet};
use tokio_rustls::{TlsAcceptor, TlsConnector, TlsStream};
use url::Url;
use uuid::Uuid;

pub const DEFAULT_TCP_PORT: u16 = 45881;
pub const MAX_DATA_CHUNK_BYTES: usize = 256 * 1024;
pub const MAX_CONTROL_FRAME_BYTES: usize = 1024 * 1024;
pub const MAX_CLIPBOARD_BYTES: usize = 256 * 1024;
pub const DEFAULT_BLOCK_SIZE: u64 = CHECKPOINT_BLOCK_BYTES;
pub const DEFAULT_SPEEDTEST_MB: u32 = 64;
pub const MIN_SPEEDTEST_MB: u32 = 4;
pub const MAX_SPEEDTEST_MB: u32 = 128;

const MAX_DATA_FRAME_PAYLOAD_BYTES: usize = MAX_DATA_CHUNK_BYTES + 64;
const FILE_DATA_PREFIX_LEN: usize = 12; // [4B fileId BE][8B offset BE]
const BLOCK_HASH_PAYLOAD_LEN: usize = 40; // [4B fileId BE][4B blockIndex BE][32B sha256]
const MAX_ALLOWED_BLOCK_SIZE: u64 = 256 * 1024 * 1024;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(1200);
const CONNECT_STAGGER: Duration = Duration::from_millis(50);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const PING_INTERVAL: Duration = Duration::from_secs(25);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(66);
const SOCKET_BUF_BYTES: usize = 4 * 1024 * 1024;
const DATA_CHANNEL_CAPACITY: usize = 4;
const MAX_PIN_ATTEMPTS: u32 = 5;
const PIN_LOCKOUT_DURATION: Duration = Duration::from_secs(30);

const FRAME_HELLO: u8 = 0x01;
const FRAME_PAIR_REQ: u8 = 0x02;
const FRAME_PAIR_ACK: u8 = 0x03;
const FRAME_TRANSFER_OFFER: u8 = 0x10;
const FRAME_TRANSFER_ACCEPT: u8 = 0x11;
const FRAME_TRANSFER_REJECT: u8 = 0x12;
const FRAME_TRANSFER_CANCEL: u8 = 0x13;
const FRAME_FILE_DATA: u8 = 0x20;
const FRAME_BLOCK_HASH: u8 = 0x21;
const FRAME_FILE_END: u8 = 0x22;
const FRAME_FILE_ACK: u8 = 0x23;
const FRAME_CLIPBOARD_SYNC: u8 = 0x30;
const FRAME_PING: u8 = 0x40;
const FRAME_PONG: u8 = 0x41;
const FRAME_SPEEDTEST_REQ: u8 = 0x50;
const FRAME_SPEEDTEST_DATA: u8 = 0x51;

const PROTOCOL_VERSION: u32 = 2;
const DUMMY_SERVER_NAME: &str = "liuxia.local";
const REASON_PAUSED: &str = "PAUSED";
const REASON_CANCELLED: &str = "CANCELLED";
const REASON_REJECTED: &str = "REJECTED";
const REASON_INVALID_PATH: &str = "INVALID_PATH";
const REASON_LOW_DISK: &str = "LOW_DISK";
const REASON_PROTOCOL_ERROR: &str = "PROTOCOL_ERROR";
const REASON_HASH_MISMATCH: &str = "HASH_MISMATCH";
const SEND_LEDGER_PREFIX: &str = "send:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloPayload {
    pub v: u32,
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub hello_nonce_hex: String,
    pub caps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairReqPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sas_confirmed: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairAckPayload {
    pub paired: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sas: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferEntry {
    pub file_id: u32,
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOfferPayload {
    pub transfer_id: String,
    pub root_name: String,
    pub total_bytes: u64,
    pub block_size: u64,
    pub entries: Vec<TransferEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptedEntry {
    pub file_id: u32,
    pub resume_offset: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferAcceptPayload {
    pub transfer_id: String,
    pub accepted: Vec<AcceptedEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferErrorPayload {
    pub transfer_id: String,
    pub reason_code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEndPayload {
    pub file_id: u32,
    pub merkle_root_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub whole_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAckPayload {
    pub file_id: u32,
    pub verified: bool,
    pub saved_rel_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPayload {
    pub msg_id: String,
    pub text: String,
    pub ts_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame {
    Hello(HelloPayload),
    PairReq(PairReqPayload),
    PairAck(PairAckPayload),
    TransferOffer(TransferOfferPayload),
    TransferAccept(TransferAcceptPayload),
    TransferReject(TransferErrorPayload),
    TransferCancel(TransferErrorPayload),
    FileData {
        file_id: u32,
        offset: u64,
        data: Vec<u8>,
    },
    BlockHash {
        file_id: u32,
        block_index: u32,
        sha256: [u8; 32],
    },
    FileEnd(FileEndPayload),
    FileAck(FileAckPayload),
    ClipboardSync(ClipboardPayload),
    Ping(u64),
    Pong(u64),
    SpeedtestReq {
        mb: u32,
    },
    SpeedtestData(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QrTarget {
    pub ips: Vec<Ipv4Addr>,
    pub port: u16,
    pub cert_fp16: String,
    pub pin: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub transfer_id: String,
    pub file_name: String,
    pub direction: String,
    pub bytes_done: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub eta_secs: u64,
    pub status: String,
    pub error: Option<String>,
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingOfferEvent {
    pub transfer_id: String,
    pub peer_device_id: String,
    pub peer_name: String,
    pub root_name: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerHelloInfo {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub cert_sha256: String,
    pub cert_fp16: String,
    pub sas_6: String,
    pub caps: Vec<String>,
    pub trusted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestResult {
    pub bytes: u64,
    pub elapsed_ms: u64,
    pub speed_bps: u64,
}

pub type ProgressCallback = Arc<dyn Fn(TransferProgress) + Send + Sync>;
pub type OfferCallback = Arc<dyn Fn(IncomingOfferEvent, oneshot::Sender<bool>) + Send + Sync>;
pub type ClipboardCallback = Arc<dyn Fn(String, String, i64) + Send + Sync>;
pub type PeerStateCallback = Arc<dyn Fn(String, String, bool, Option<u64>) + Send + Sync>;
pub type SasConfirmCallback =
    Arc<dyn Fn(String, String, String, oneshot::Sender<bool>) + Send + Sync>;

#[derive(Clone, Default)]
pub struct LanV2Callbacks {
    pub on_progress: Option<ProgressCallback>,
    pub on_incoming_offer: Option<OfferCallback>,
    pub on_clipboard: Option<ClipboardCallback>,
    pub on_peer_state: Option<PeerStateCallback>,
    pub on_sas_confirm: Option<SasConfirmCallback>,
}

#[derive(Debug, Clone)]
pub struct LanV2Config {
    pub bind_port: u16,
    pub allow_ephemeral_fallback: bool,
    pub device_name: String,
    pub platform: String,
    pub save_dir: PathBuf,
    pub data_dir: PathBuf,
    pub write_buffer_mb: u8,
    pub block_size: u64,
    pub pairing_pin: Option<String>,
}

impl LanV2Config {
    pub fn new(device_name: impl Into<String>, save_dir: PathBuf, data_dir: PathBuf) -> Self {
        Self {
            bind_port: DEFAULT_TCP_PORT,
            allow_ephemeral_fallback: true,
            device_name: device_name.into(),
            platform: "windows".to_string(),
            save_dir,
            data_dir,
            write_buffer_mb: 4,
            block_size: DEFAULT_BLOCK_SIZE,
            pairing_pin: None,
        }
    }
}

// ---------------------------------------------------------------------------
// Binary wire framing
// ---------------------------------------------------------------------------

fn encode_json<T: Serialize>(value: &T, label: &str) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(value).map_err(|err| format!("序列化 {label} 帧失败：{err}"))?;
    if bytes.len() > MAX_CONTROL_FRAME_BYTES {
        return Err(format!(
            "{label} 控制帧超过长度上限（{} > {MAX_CONTROL_FRAME_BYTES} 字节）",
            bytes.len()
        ));
    }
    Ok(bytes)
}

fn decode_json<T: DeserializeOwned>(payload: &[u8], label: &str) -> Result<T, String> {
    serde_json::from_slice(payload).map_err(|err| format!("解析 {label} 帧失败：{err}"))
}

async fn write_raw_frame<W: AsyncWrite + Unpin>(
    w: &mut W,
    frame_type: u8,
    payload: &[u8],
) -> Result<(), String> {
    let len_u32 = u32::try_from(payload.len()).map_err(|_| "帧长度超出 u32 上限".to_string())?;
    let mut header = [0u8; 5];
    header[0] = frame_type;
    header[1..5].copy_from_slice(&len_u32.to_be_bytes());
    w.write_all(&header)
        .await
        .map_err(|err| format!("写入帧头失败：{err}"))?;
    if !payload.is_empty() {
        w.write_all(payload)
            .await
            .map_err(|err| format!("写入帧载荷失败：{err}"))?;
    }
    w.flush()
        .await
        .map_err(|err| format!("刷新发送流失败：{err}"))?;
    Ok(())
}

pub async fn write_frame<W: AsyncWrite + Unpin>(w: &mut W, frame: &Frame) -> Result<(), String> {
    match frame {
        Frame::Hello(p) => write_raw_frame(w, FRAME_HELLO, &encode_json(p, "HELLO")?).await,
        Frame::PairReq(p) => write_raw_frame(w, FRAME_PAIR_REQ, &encode_json(p, "PAIR_REQ")?).await,
        Frame::PairAck(p) => write_raw_frame(w, FRAME_PAIR_ACK, &encode_json(p, "PAIR_ACK")?).await,
        Frame::TransferOffer(p) => {
            write_raw_frame(w, FRAME_TRANSFER_OFFER, &encode_json(p, "TRANSFER_OFFER")?).await
        }
        Frame::TransferAccept(p) => {
            write_raw_frame(
                w,
                FRAME_TRANSFER_ACCEPT,
                &encode_json(p, "TRANSFER_ACCEPT")?,
            )
            .await
        }
        Frame::TransferReject(p) => {
            write_raw_frame(
                w,
                FRAME_TRANSFER_REJECT,
                &encode_json(p, "TRANSFER_REJECT")?,
            )
            .await
        }
        Frame::TransferCancel(p) => {
            write_raw_frame(
                w,
                FRAME_TRANSFER_CANCEL,
                &encode_json(p, "TRANSFER_CANCEL")?,
            )
            .await
        }
        Frame::FileData {
            file_id,
            offset,
            data,
        } => {
            if data.len() > MAX_DATA_CHUNK_BYTES {
                return Err(format!(
                    "FILE_DATA 数据块超过上限（{} > {MAX_DATA_CHUNK_BYTES} 字节）",
                    data.len()
                ));
            }
            let payload_len = FILE_DATA_PREFIX_LEN + data.len();
            let mut packet = Vec::with_capacity(5 + payload_len);
            packet.push(FRAME_FILE_DATA);
            packet.extend_from_slice(&(payload_len as u32).to_be_bytes());
            packet.extend_from_slice(&file_id.to_be_bytes());
            packet.extend_from_slice(&offset.to_be_bytes());
            packet.extend_from_slice(data);
            w.write_all(&packet)
                .await
                .map_err(|err| format!("写入 FILE_DATA 帧失败：{err}"))?;
            w.flush()
                .await
                .map_err(|err| format!("刷新 FILE_DATA 流失败：{err}"))?;
            Ok(())
        }
        Frame::BlockHash {
            file_id,
            block_index,
            sha256,
        } => {
            let mut payload = [0u8; BLOCK_HASH_PAYLOAD_LEN];
            payload[0..4].copy_from_slice(&file_id.to_be_bytes());
            payload[4..8].copy_from_slice(&block_index.to_be_bytes());
            payload[8..40].copy_from_slice(sha256);
            write_raw_frame(w, FRAME_BLOCK_HASH, &payload).await
        }
        Frame::FileEnd(p) => write_raw_frame(w, FRAME_FILE_END, &encode_json(p, "FILE_END")?).await,
        Frame::FileAck(p) => write_raw_frame(w, FRAME_FILE_ACK, &encode_json(p, "FILE_ACK")?).await,
        Frame::ClipboardSync(p) => {
            if p.text.len() > MAX_CLIPBOARD_BYTES {
                return Err(format!(
                    "剪切板内容超过上限（{} > {MAX_CLIPBOARD_BYTES} 字节）",
                    p.text.len()
                ));
            }
            write_raw_frame(w, FRAME_CLIPBOARD_SYNC, &encode_json(p, "CLIPBOARD_SYNC")?).await
        }
        Frame::Ping(ts) => write_raw_frame(w, FRAME_PING, &ts.to_be_bytes()).await,
        Frame::Pong(ts) => write_raw_frame(w, FRAME_PONG, &ts.to_be_bytes()).await,
        Frame::SpeedtestReq { mb } => {
            write_raw_frame(w, FRAME_SPEEDTEST_REQ, &mb.to_be_bytes()).await
        }
        Frame::SpeedtestData(data) => {
            if data.len() > MAX_DATA_CHUNK_BYTES {
                return Err(format!(
                    "SPEEDTEST_DATA 数据块超过上限（{} > {MAX_DATA_CHUNK_BYTES} 字节）",
                    data.len()
                ));
            }
            write_raw_frame(w, FRAME_SPEEDTEST_DATA, data).await
        }
    }
}

async fn read_frame_opt<R: AsyncRead + Unpin>(r: &mut R) -> Result<Option<Frame>, String> {
    let mut header = [0u8; 5];
    let first_read = r
        .read(&mut header[..1])
        .await
        .map_err(|err| format!("读取帧头失败：{err}"))?;
    if first_read == 0 {
        return Ok(None);
    }
    r.read_exact(&mut header[1..])
        .await
        .map_err(|err| format!("读取帧头不完整：{err}"))?;

    let frame_type = header[0];
    let payload_len = u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize;

    // Strict length validation BEFORE allocating any payload buffer.
    match frame_type {
        FRAME_FILE_DATA => {
            if payload_len < FILE_DATA_PREFIX_LEN || payload_len > MAX_DATA_FRAME_PAYLOAD_BYTES {
                return Err(format!("FILE_DATA 帧长度非法：{payload_len} 字节"));
            }
        }
        FRAME_SPEEDTEST_DATA => {
            if payload_len > MAX_DATA_FRAME_PAYLOAD_BYTES {
                return Err(format!("SPEEDTEST_DATA 帧长度超过上限：{payload_len} 字节"));
            }
        }
        FRAME_BLOCK_HASH => {
            if payload_len != BLOCK_HASH_PAYLOAD_LEN {
                return Err(format!("BLOCK_HASH 帧长度非法：{payload_len} 字节"));
            }
        }
        FRAME_PING | FRAME_PONG => {
            if payload_len != 8 {
                return Err(format!("心跳帧长度非法：{payload_len} 字节"));
            }
        }
        FRAME_SPEEDTEST_REQ => {
            if payload_len != 4 {
                return Err(format!("SPEEDTEST_REQ 帧长度非法：{payload_len} 字节"));
            }
        }
        FRAME_HELLO
        | FRAME_PAIR_REQ
        | FRAME_PAIR_ACK
        | FRAME_TRANSFER_OFFER
        | FRAME_TRANSFER_ACCEPT
        | FRAME_TRANSFER_REJECT
        | FRAME_TRANSFER_CANCEL
        | FRAME_FILE_END
        | FRAME_FILE_ACK
        | FRAME_CLIPBOARD_SYNC => {
            if payload_len > MAX_CONTROL_FRAME_BYTES {
                return Err(format!("控制帧长度超过上限：{payload_len} 字节"));
            }
        }
        other => {
            return Err(format!("未知协议帧类型：0x{other:02x}"));
        }
    }

    let mut payload = vec![0u8; payload_len];
    if payload_len > 0 {
        r.read_exact(&mut payload)
            .await
            .map_err(|err| format!("读取帧载荷失败：{err}"))?;
    }

    let frame = match frame_type {
        FRAME_HELLO => Frame::Hello(decode_json(&payload, "HELLO")?),
        FRAME_PAIR_REQ => Frame::PairReq(decode_json(&payload, "PAIR_REQ")?),
        FRAME_PAIR_ACK => Frame::PairAck(decode_json(&payload, "PAIR_ACK")?),
        FRAME_TRANSFER_OFFER => Frame::TransferOffer(decode_json(&payload, "TRANSFER_OFFER")?),
        FRAME_TRANSFER_ACCEPT => Frame::TransferAccept(decode_json(&payload, "TRANSFER_ACCEPT")?),
        FRAME_TRANSFER_REJECT => Frame::TransferReject(decode_json(&payload, "TRANSFER_REJECT")?),
        FRAME_TRANSFER_CANCEL => Frame::TransferCancel(decode_json(&payload, "TRANSFER_CANCEL")?),
        FRAME_FILE_DATA => {
            let file_id = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
            let offset = u64::from_be_bytes([
                payload[4],
                payload[5],
                payload[6],
                payload[7],
                payload[8],
                payload[9],
                payload[10],
                payload[11],
            ]);
            let data = payload[FILE_DATA_PREFIX_LEN..].to_vec();
            if data.len() > MAX_DATA_CHUNK_BYTES {
                return Err(format!("FILE_DATA 数据块超过上限：{} 字节", data.len()));
            }
            Frame::FileData {
                file_id,
                offset,
                data,
            }
        }
        FRAME_BLOCK_HASH => {
            let file_id = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
            let block_index = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
            let mut sha256 = [0u8; 32];
            sha256.copy_from_slice(&payload[8..40]);
            Frame::BlockHash {
                file_id,
                block_index,
                sha256,
            }
        }
        FRAME_FILE_END => Frame::FileEnd(decode_json(&payload, "FILE_END")?),
        FRAME_FILE_ACK => Frame::FileAck(decode_json(&payload, "FILE_ACK")?),
        FRAME_CLIPBOARD_SYNC => {
            let clip: ClipboardPayload = decode_json(&payload, "CLIPBOARD_SYNC")?;
            if clip.text.len() > MAX_CLIPBOARD_BYTES {
                return Err(format!("剪切板内容超过上限：{} 字节", clip.text.len()));
            }
            Frame::ClipboardSync(clip)
        }
        FRAME_PING => Frame::Ping(u64::from_be_bytes(
            payload.as_slice().try_into().expect("ping length checked"),
        )),
        FRAME_PONG => Frame::Pong(u64::from_be_bytes(
            payload.as_slice().try_into().expect("pong length checked"),
        )),
        FRAME_SPEEDTEST_REQ => Frame::SpeedtestReq {
            mb: u32::from_be_bytes(
                payload
                    .as_slice()
                    .try_into()
                    .expect("speedtest req length checked"),
            ),
        },
        FRAME_SPEEDTEST_DATA => Frame::SpeedtestData(payload),
        _ => unreachable!(),
    };
    Ok(Some(frame))
}

pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> Result<Frame, String> {
    read_frame_opt(r)
        .await?
        .ok_or_else(|| "连接已关闭".to_string())
}

// ---------------------------------------------------------------------------
// QR pairing payload helpers
// ---------------------------------------------------------------------------

pub fn build_qr_payload(ips: &[Ipv4Addr], port: u16, cert_fp16: &str, pin: &str) -> String {
    let ip_list = ips
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let fp = cert_fp16.trim().to_ascii_lowercase();
    let clean_pin = pin.trim();
    format!("liuxia://lan2?ips={ip_list}&port={port}&fp={fp}&pin={clean_pin}")
}

pub fn parse_qr_payload(raw: &str) -> Result<QrTarget, String> {
    let url = Url::parse(raw.trim()).map_err(|err| format!("解析配对二维码链接失败：{err}"))?;
    if url.scheme() != "liuxia" || url.host_str() != Some("lan2") {
        return Err("配对二维码协议不支持（需为 liuxia://lan2）".to_string());
    }

    let mut ips_raw = None;
    let mut port_raw = None;
    let mut fp_raw = None;
    let mut pin_raw = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "ips" => ips_raw = Some(v.into_owned()),
            "port" => port_raw = Some(v.into_owned()),
            "fp" => fp_raw = Some(v.into_owned()),
            "pin" => pin_raw = Some(v.into_owned()),
            _ => {}
        }
    }

    let ips_str = ips_raw.ok_or_else(|| "配对二维码缺少 ips 参数".to_string())?;
    let mut ips = Vec::new();
    for part in ips_str.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let ip: Ipv4Addr = trimmed
            .parse()
            .map_err(|_| format!("配对二维码包含无效 IPv4 地址：{trimmed}"))?;
        ips.push(ip);
    }
    if ips.is_empty() {
        return Err("配对二维码未包含有效局域网地址".to_string());
    }

    let port: u16 = port_raw
        .ok_or_else(|| "配对二维码缺少 port 参数".to_string())?
        .trim()
        .parse()
        .map_err(|_| "配对二维码端口无效".to_string())?;
    if port == 0 {
        return Err("配对二维码端口必须大于 0".to_string());
    }

    let cert_fp16 = fp_raw
        .ok_or_else(|| "配对二维码缺少 fp 参数".to_string())?
        .trim()
        .to_ascii_lowercase();
    if cert_fp16.len() != 16 || !cert_fp16.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("配对二维码证书指纹格式无效（需为 16 位十六进制）".to_string());
    }

    let pin = pin_raw
        .ok_or_else(|| "配对二维码缺少 pin 参数".to_string())?
        .trim()
        .to_string();
    if !is_valid_pin(&pin) {
        return Err("配对二维码配对码格式无效（需为 6 位数字）".to_string());
    }

    Ok(QrTarget {
        ips,
        port,
        cert_fp16,
        pin,
    })
}

fn is_valid_pin(pin: &str) -> bool {
    pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn clamp_speedtest_mb(mb: u32) -> u32 {
    if mb == 0 {
        DEFAULT_SPEEDTEST_MB
    } else {
        mb.clamp(MIN_SPEEDTEST_MB, MAX_SPEEDTEST_MB)
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn generate_pin_6() -> String {
    let mut bytes = [0u8; 4];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let num = u32::from_be_bytes(bytes) % 1_000_000;
    format!("{num:06}")
}

fn generate_nonce_32() -> [u8; 32] {
    let mut nonce = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    nonce
}

// ---------------------------------------------------------------------------
// Mutual TLS 1.3 (rustls + ring) with cryptographic leaf-signature checking
// ---------------------------------------------------------------------------

#[allow(deprecated)]
fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

fn ensure_crypto_provider() {
    let _ = ring_provider().install_default();
}

#[derive(Debug)]
struct Lan2ServerCertVerifier {
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for Lan2ServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        if end_entity.as_ref().is_empty() {
            return Err(TlsError::InvalidCertificate(CertificateError::BadEncoding));
        }
        // Cryptographic proof of leaf key ownership is enforced in verify_tls13_signature,
        // and TOFU fingerprint pinning is enforced immediately post-handshake.
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        Err(TlsError::PeerMisbehaved(
            PeerMisbehaved::SignedHandshakeWithUnadvertisedSigScheme,
        ))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(message, cert, dss, &self.algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algorithms.supported_schemes()
    }
}

#[derive(Debug)]
struct Lan2ClientCertVerifier {
    algorithms: WebPkiSupportedAlgorithms,
}

impl ClientCertVerifier for Lan2ClientCertVerifier {
    fn offer_client_auth(&self) -> bool {
        true
    }

    fn client_auth_mandatory(&self) -> bool {
        true
    }

    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, TlsError> {
        if end_entity.as_ref().is_empty() {
            return Err(TlsError::InvalidCertificate(CertificateError::BadEncoding));
        }
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        Err(TlsError::PeerMisbehaved(
            PeerMisbehaved::SignedHandshakeWithUnadvertisedSigScheme,
        ))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(message, cert, dss, &self.algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algorithms.supported_schemes()
    }
}

fn identity_cert_and_key(
    identity: &DeviceIdentity,
) -> (Vec<CertificateDer<'static>>, PrivateKeyDer<'static>) {
    let certs = vec![CertificateDer::from(identity.cert_der.clone())];
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(identity.key_der.clone()));
    (certs, key)
}

fn build_server_config(identity: &DeviceIdentity) -> Result<Arc<ServerConfig>, String> {
    ensure_crypto_provider();
    let provider = Arc::new(ring_provider());
    let algorithms = provider.signature_verification_algorithms;
    let verifier = Arc::new(Lan2ClientCertVerifier { algorithms });
    let (certs, key) = identity_cert_and_key(identity);
    let cfg = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|err| format!("配置 TLS 1.3 服务端协议版本失败：{err}"))?
        .with_client_cert_verifier(verifier)
        .with_single_cert(certs, key)
        .map_err(|err| format!("配置服务端 mTLS 证书失败：{err}"))?;
    Ok(Arc::new(cfg))
}

fn build_client_config(identity: &DeviceIdentity) -> Result<Arc<ClientConfig>, String> {
    ensure_crypto_provider();
    let provider = Arc::new(ring_provider());
    let algorithms = provider.signature_verification_algorithms;
    let verifier = Arc::new(Lan2ServerCertVerifier { algorithms });
    let (certs, key) = identity_cert_and_key(identity);
    let cfg = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|err| format!("配置 TLS 1.3 客户端协议版本失败：{err}"))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(certs, key)
        .map_err(|err| format!("配置客户端 mTLS 证书失败：{err}"))?;
    Ok(Arc::new(cfg))
}

fn tune_tcp_socket(stream: &TcpStream) {
    let _ = stream.set_nodelay(true);
    let sock = SockRef::from(stream);
    let _ = sock.set_send_buffer_size(SOCKET_BUF_BYTES);
    let _ = sock.set_recv_buffer_size(SOCKET_BUF_BYTES);
}

async fn happy_eyeballs_connect(
    ips: &[Ipv4Addr],
    port: u16,
    connect_timeout: Duration,
) -> Result<TcpStream, String> {
    if ips.is_empty() {
        return Err("目标局域网 IP 列表为空".to_string());
    }
    if port == 0 {
        return Err("目标端口必须大于 0".to_string());
    }

    let mut seen = HashSet::new();
    let unique_ips: Vec<Ipv4Addr> = ips.iter().copied().filter(|ip| seen.insert(*ip)).collect();

    let attempt = async move {
        let mut set = JoinSet::new();
        for (idx, ip) in unique_ips.into_iter().enumerate() {
            let addr = SocketAddr::V4(SocketAddrV4::new(ip, port));
            let delay = CONNECT_STAGGER.saturating_mul(idx as u32);
            set.spawn(async move {
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                TcpStream::connect(addr)
                    .await
                    .map_err(|err| format!("{addr}: {err}"))
            });
        }

        let mut last_err = String::from("未能连接至任何候选地址");
        while let Some(joined) = set.join_next().await {
            match joined {
                Ok(Ok(stream)) => {
                    set.abort_all();
                    tune_tcp_socket(&stream);
                    return Ok(stream);
                }
                Ok(Err(err)) => last_err = err,
                Err(_) => {}
            }
        }
        Err(format!("连接对端失败：{last_err}"))
    };

    tokio::time::timeout(connect_timeout, attempt)
        .await
        .map_err(|_| format!("连接对端超时（{} ms）", connect_timeout.as_millis()))?
}

fn extract_peer_cert_sha256(tls: &TlsStream<TcpStream>) -> Result<String, String> {
    let certs = match tls {
        TlsStream::Client(s) => s.get_ref().1.peer_certificates(),
        TlsStream::Server(s) => s.get_ref().1.peer_certificates(),
    };
    let leaf = certs
        .and_then(|slice| slice.first())
        .ok_or_else(|| "对端未提供 mTLS 1.3 设备证书".to_string())?;
    Ok(sha256_hex(leaf.as_ref()))
}

// ---------------------------------------------------------------------------
// File/folder collection helpers (symlink-safe, POSIX relPath)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct SendFileItem {
    entry: TransferEntry,
    abs_path: PathBuf,
}

fn system_time_to_ms(t: SystemTime) -> i64 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(err) => -(err.duration().as_millis() as i64),
    }
}

fn collect_transfer_entries(paths: &[PathBuf]) -> Result<(String, Vec<SendFileItem>), String> {
    if paths.is_empty() {
        return Err("待发送路径列表不能为空".to_string());
    }

    let mut raw_items: Vec<(String, PathBuf, u64, i64, bool)> = Vec::new();
    let mut root_names = Vec::new();

    for input_path in paths {
        let meta = fs::symlink_metadata(to_windows_extended_path(input_path))
            .map_err(|err| format!("读取待发送路径信息失败 ({}): {err}", input_path.display()))?;
        let file_type = meta.file_type();
        if file_type.is_symlink() {
            continue;
        }
        let base_name = input_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("无法获取路径名称：{}", input_path.display()))?;
        root_names.push(base_name.clone());

        if file_type.is_file() {
            let mtime_ms = meta.modified().map(system_time_to_ms).unwrap_or(0);
            raw_items.push((base_name, input_path.clone(), meta.len(), mtime_ms, false));
        } else if file_type.is_dir() {
            let mut stack: Vec<(PathBuf, String)> = vec![(input_path.clone(), base_name)];
            while let Some((dir_path, rel_dir)) = stack.pop() {
                let dir_meta = fs::symlink_metadata(to_windows_extended_path(&dir_path))
                    .map_err(|err| format!("读取目录信息失败 ({}): {err}", dir_path.display()))?;
                let dir_mtime = dir_meta.modified().map(system_time_to_ms).unwrap_or(0);
                raw_items.push((rel_dir.clone(), dir_path.clone(), 0, dir_mtime, true));

                let read_dir = fs::read_dir(to_windows_extended_path(&dir_path))
                    .map_err(|err| format!("遍历目录失败 ({}): {err}", dir_path.display()))?;
                for child_res in read_dir {
                    let child =
                        child_res.map_err(|err| format!("读取目录项失败：{err}"))?;
                    let child_path = child.path();
                    let child_meta = fs::symlink_metadata(to_windows_extended_path(&child_path))
                        .map_err(|err| {
                            format!("读取文件信息失败 ({}): {err}", child_path.display())
                        })?;
                    let child_ft = child_meta.file_type();
                    if child_ft.is_symlink() {
                        continue;
                    }
                    let child_name = child.file_name().to_string_lossy().to_string();
                    let child_rel = format!("{rel_dir}/{child_name}");
                    if child_ft.is_dir() {
                        stack.push((child_path, child_rel));
                    } else if child_ft.is_file() {
                        let mtime_ms = child_meta.modified().map(system_time_to_ms).unwrap_or(0);
                        raw_items.push((child_rel, child_path, child_meta.len(), mtime_ms, false));
                    }
                }
            }
        }
    }

    if raw_items.is_empty() {
        return Err("没有可发送的普通文件或文件夹（已跳过符号链接）".to_string());
    }

    raw_items.sort_by(|a, b| a.0.cmp(&b.0));
    let root_name = if root_names.len() == 1 {
        root_names.remove(0)
    } else {
        format!("{} 个项目", root_names.len())
    };

    let items = raw_items
        .into_iter()
        .enumerate()
        .map(|(idx, (rel_path, abs_path, size, mtime_ms, is_dir))| SendFileItem {
            entry: TransferEntry {
                file_id: (idx as u32) + 1,
                rel_path,
                size,
                mtime_ms,
                is_dir,
            },
            abs_path,
        })
        .collect();

    Ok((root_name, items))
}

fn path_to_posix_rel(base: &Path, full: &Path) -> String {
    let rel = full.strip_prefix(base).unwrap_or(full);
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn append_part_suffix(final_path: &Path) -> PathBuf {
    let mut os = final_path.as_os_str().to_os_string();
    os.push(PART_SUFFIX);
    PathBuf::from(os)
}

// ---------------------------------------------------------------------------
// Active transfer control, session multiplexing & bounded SSD receiver
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CancelReason {
    Paused,
    Cancelled,
}

#[derive(Clone)]
struct ActiveTransfer {
    device_id: String,
    cancel_tx: watch::Sender<Option<CancelReason>>,
    cancel_flag: Arc<AtomicBool>,
    part_paths: Arc<Mutex<Vec<PathBuf>>>,
    file_ids: Arc<Mutex<Vec<u32>>>,
}

impl ActiveTransfer {
    fn new(device_id: String) -> (Self, watch::Receiver<Option<CancelReason>>) {
        let (cancel_tx, cancel_rx) = watch::channel(None);
        (
            Self {
                device_id,
                cancel_tx,
                cancel_flag: Arc::new(AtomicBool::new(false)),
                part_paths: Arc::new(Mutex::new(Vec::new())),
                file_ids: Arc::new(Mutex::new(Vec::new())),
            },
            cancel_rx,
        )
    }

    fn trigger(&self, reason: CancelReason) {
        self.cancel_flag.store(true, Ordering::SeqCst);
        let _ = self.cancel_tx.send(Some(reason));
    }
}

async fn wait_for_cancel(rx: &mut watch::Receiver<Option<CancelReason>>) -> CancelReason {
    loop {
        if let Some(reason) = *rx.borrow() {
            return reason;
        }
        if rx.changed().await.is_err() {
            return CancelReason::Cancelled;
        }
    }
}

enum OfferResponse {
    Accept(TransferAcceptPayload),
    Reject(TransferErrorPayload),
}

struct SpeedtestWaiter {
    target_bytes: u64,
    received_bytes: u64,
    started_at: Instant,
    done_tx: Option<oneshot::Sender<Result<SpeedtestResult, String>>>,
}

struct PeerSession {
    conn_id: Option<u64>,
    peer_info: PeerHelloInfo,
    writer: Arc<AsyncMutex<WriteHalf<TlsStream<TcpStream>>>>,
    shutdown_tx: watch::Sender<bool>,
    pair_ack_tx: Mutex<Option<oneshot::Sender<PairAckPayload>>>,
    offer_resp_tx: Mutex<HashMap<String, oneshot::Sender<OfferResponse>>>,
    file_ack_tx: Mutex<HashMap<u32, oneshot::Sender<FileAckPayload>>>,
    speedtest: Mutex<Option<SpeedtestWaiter>>,
    ping_sent: Mutex<Option<(u64, Instant)>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl PeerSession {
    async fn send_frame(&self, frame: &Frame) -> Result<(), String> {
        let mut w = self.writer.lock().await;
        match tokio::time::timeout(WRITE_TIMEOUT, write_frame(&mut *w, frame)).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => {
                // Close stream after partial/failed write so framing can never desync.
                self.request_shutdown();
                Err(err)
            }
            Err(_) => {
                self.request_shutdown();
                Err("写入网络帧超时，已断开连接".to_string())
            }
        }
    }

    fn fail_all_waiters(&self, message: &str) {
        if let Some(tx) = self.pair_ack_tx.lock().unwrap().take() {
            let _ = tx.send(PairAckPayload {
                paired: false,
                sas: None,
                error: Some(message.to_string()),
            });
        }
        let offers: Vec<_> = self.offer_resp_tx.lock().unwrap().drain().collect();
        for (transfer_id, tx) in offers {
            let _ = tx.send(OfferResponse::Reject(TransferErrorPayload {
                transfer_id,
                reason_code: "DISCONNECTED".to_string(),
                message: message.to_string(),
            }));
        }
        let acks: Vec<_> = self.file_ack_tx.lock().unwrap().drain().collect();
        for (file_id, tx) in acks {
            let _ = tx.send(FileAckPayload {
                file_id,
                verified: false,
                saved_rel_path: String::new(),
                error: Some(message.to_string()),
            });
        }
        if let Some(mut st) = self.speedtest.lock().unwrap().take() {
            if let Some(tx) = st.done_tx.take() {
                let _ = tx.send(Err(message.to_string()));
            }
        }
    }

    fn request_shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

enum WriterCmd {
    Data {
        offset: u64,
        data: Vec<u8>,
    },
    BlockHash {
        block_index: u32,
        sha256: [u8; 32],
    },
    Finalize {
        merkle_root_sha256: String,
        whole_sha256: Option<String>,
        mtime_ms: Option<i64>,
        reply: oneshot::Sender<Result<PathBuf, String>>,
    },
}

struct ActiveFileReceiver {
    file_id: u32,
    rel_path: String,
    part_path: PathBuf,
    mtime_ms: i64,
    tx: Option<mpsc::Sender<WriterCmd>>,
    err_rx: oneshot::Receiver<String>,
    worker: JoinHandle<()>,
}

struct PendingReceiveFile {
    entry: TransferEntry,
    resume_offset: u64,
    prior_block_hashes: Vec<[u8; 32]>,
}

struct ActiveReceiveOffer {
    transfer_id: String,
    root_name: String,
    total_bytes: u64,
    bytes_done: u64,
    block_size: u64,
    started_at: Instant,
    last_emit: Instant,
    pending_files: HashMap<u32, PendingReceiveFile>,
    current_file: Option<ActiveFileReceiver>,
    transfer: ActiveTransfer,
    cancel_rx: watch::Receiver<Option<CancelReason>>,
    _sleep_guard: SleepGuard,
}

struct PinState {
    pin: Option<String>,
    failed_attempts: u32,
    locked_until: Option<Instant>,
}

struct NodeShared {
    identity: DeviceIdentity,
    trust_store: Arc<Mutex<TrustStore>>,
    resume_ledger: Arc<Mutex<ResumeLedger>>,
    config: LanV2Config,
    callbacks: LanV2Callbacks,
    ping_interval: Duration,
    chunk_delay: Option<Duration>,
    pin_state: Mutex<PinState>,
    sessions: Mutex<HashMap<String, Arc<PeerSession>>>,
    active_transfers: Mutex<HashMap<String, ActiveTransfer>>,
    next_conn_id: std::sync::atomic::AtomicU64,
    inbound_tasks: Mutex<HashMap<u64, JoinHandle<()>>>,
    #[cfg(test)]
    sender_resume_cache_hits: std::sync::atomic::AtomicUsize,
}

impl NodeShared {
    fn is_peer_trusted(&self, device_id: &str, cert_sha256: &str) -> bool {
        self.trust_store
            .lock()
            .unwrap()
            .verify_fingerprint(device_id, cert_sha256)
    }

    fn has_trusted_entry(&self, device_id: &str) -> bool {
        self.trust_store
            .lock()
            .unwrap()
            .list_peers()
            .iter()
            .any(|p| p.device_id == device_id)
    }

    fn peer_auto_accept(&self, device_id: &str, cert_sha256: &str) -> bool {
        let store = self.trust_store.lock().unwrap();
        if !store.verify_fingerprint(device_id, cert_sha256) {
            return false;
        }
        store
            .list_peers()
            .into_iter()
            .find(|p| p.device_id == device_id)
            .map(|p| p.auto_accept)
            .unwrap_or(false)
    }

    fn check_peer_trust_or_reject(&self, device_id: &str, cert_sha256: &str) -> Result<bool, String> {
        if self.has_trusted_entry(device_id) {
            if self.is_peer_trusted(device_id, cert_sha256) {
                Ok(true)
            } else {
                Err("设备证书指纹不匹配，疑似伪造身份，已拒绝连接".to_string())
            }
        } else {
            Ok(false)
        }
    }

    fn record_trusted_peer(&self, hello: &HelloPayload, cert_sha256: &str) -> Result<(), String> {
        let mut store = self.trust_store.lock().unwrap();
        let existing = store
            .list_peers()
            .into_iter()
            .find(|p| p.device_id == hello.device_id);
        let peer = match existing {
            Some(mut prev) => {
                if !prev.cert_sha256.eq_ignore_ascii_case(cert_sha256) {
                    return Err("设备证书指纹不匹配，已拒绝覆盖信任记录".to_string());
                }
                prev.display_name = hello.name.clone();
                prev.platform = hello.platform.clone();
                prev.last_seen_ms = now_ms();
                prev
            }
            None => TrustedPeer {
                device_id: hello.device_id.clone(),
                display_name: hello.name.clone(),
                platform: hello.platform.clone(),
                cert_sha256: cert_sha256.to_ascii_lowercase(),
                auto_accept: false,
                sync_clipboard: false,
                last_seen_ms: now_ms(),
            },
        };
        store.upsert_peer(peer)
    }

    fn verify_and_consume_pin(&self, candidate: &str) -> Result<(), String> {
        let mut state = self.pin_state.lock().unwrap();
        if let Some(until) = state.locked_until {
            if Instant::now() < until {
                return Err("配对码错误次数过多，已锁定 30 秒并自动更换".to_string());
            }
            state.locked_until = None;
        }
        let Some(ref expected) = state.pin else {
            return Err("当前未启用配对码或已失效，请重新生成".to_string());
        };
        if is_valid_pin(candidate) && constant_time_eq(expected.as_bytes(), candidate.as_bytes()) {
            state.pin = None;
            state.failed_attempts = 0;
            state.locked_until = None;
            return Ok(());
        }
        state.failed_attempts = state.failed_attempts.saturating_add(1);
        if state.failed_attempts >= MAX_PIN_ATTEMPTS {
            // Auto-rotate and lock out to block brute-force guessing against the old PIN.
            state.pin = Some(generate_pin_6());
            state.failed_attempts = 0;
            state.locked_until = Some(Instant::now() + PIN_LOCKOUT_DURATION);
            return Err("配对码错误次数过多，已自动更换配对码并锁定 30 秒".to_string());
        }
        Err(format!(
            "配对码不正确（剩余 {} 次机会）",
            MAX_PIN_ATTEMPTS - state.failed_attempts
        ))
    }

    fn can_peer_cancel_transfer(&self, active: &ActiveTransfer, session: &PeerSession) -> bool {
        if active.device_id != session.peer_info.device_id {
            return false;
        }
        if self.has_trusted_entry(&session.peer_info.device_id) {
            self.is_peer_trusted(
                &session.peer_info.device_id,
                &session.peer_info.cert_sha256,
            )
        } else {
            true
        }
    }

    fn emit_progress(&self, progress: TransferProgress) {
        if let Some(ref cb) = self.callbacks.on_progress {
            cb(progress);
        }
    }

    fn emit_peer_state(&self, device_id: &str, name: &str, connected: bool, rtt_ms: Option<u64>) {
        if let Some(ref cb) = self.callbacks.on_peer_state {
            cb(device_id.to_string(), name.to_string(), connected, rtt_ms);
        }
    }

    fn build_hello(&self) -> (HelloPayload, [u8; 32]) {
        let nonce = generate_nonce_32();
        let hello = HelloPayload {
            v: PROTOCOL_VERSION,
            device_id: self.identity.device_id.clone(),
            name: self.config.device_name.clone(),
            platform: self.config.platform.clone(),
            hello_nonce_hex: hex::encode(nonce),
            caps: vec![
                "folder".to_string(),
                "resume64m".to_string(),
                "clipboard".to_string(),
                "tls13".to_string(),
            ],
        };
        (hello, nonce)
    }

    fn register_session(&self, session: Arc<PeerSession>) {
        let prev = self
            .sessions
            .lock()
            .unwrap()
            .insert(session.peer_info.device_id.clone(), Arc::clone(&session));
        if let Some(old) = prev {
            old.fail_all_waiters("已被同一设备的新连接替换");
            old.request_shutdown();
        }
        self.emit_peer_state(
            &session.peer_info.device_id,
            &session.peer_info.name,
            true,
            None,
        );
    }

    fn unregister_session(&self, session: &Arc<PeerSession>) {
        let mut sessions = self.sessions.lock().unwrap();
        let matches = sessions
            .get(&session.peer_info.device_id)
            .map(|cur| Arc::ptr_eq(cur, session))
            .unwrap_or(false);
        if matches {
            sessions.remove(&session.peer_info.device_id);
            drop(sessions);
            self.emit_peer_state(
                &session.peer_info.device_id,
                &session.peer_info.name,
                false,
                None,
            );
        }
    }

}

fn validate_hello(hello: &HelloPayload) -> Result<[u8; 32], String> {
    if hello.v != PROTOCOL_VERSION {
        return Err(format!("不支持的协议版本：{}", hello.v));
    }
    if hello.device_id.trim().is_empty() {
        return Err("对端 deviceId 为空".to_string());
    }
    let decoded = hex::decode(hello.hello_nonce_hex.trim())
        .map_err(|_| "对端 helloNonceHex 格式无效".to_string())?;
    let nonce: [u8; 32] = decoded
        .try_into()
        .map_err(|_| "对端 helloNonceHex 长度必须为 32 字节".to_string())?;
    Ok(nonce)
}

fn compute_speed_and_eta(bytes_done: u64, total_bytes: u64, started_at: Instant) -> (u64, u64) {
    let elapsed_secs = started_at.elapsed().as_secs_f64();
    let speed_bps = if elapsed_secs > 0.001 {
        (bytes_done as f64 / elapsed_secs) as u64
    } else {
        0
    };
    let remaining = total_bytes.saturating_sub(bytes_done);
    let eta_secs = if speed_bps > 0 {
        remaining / speed_bps
    } else {
        0
    };
    (speed_bps, eta_secs)
}

fn spawn_file_writer(
    shared: Arc<NodeShared>,
    transfer_id: String,
    pending: PendingReceiveFile,
    block_size: u64,
    cancel_flag: Arc<AtomicBool>,
) -> Result<ActiveFileReceiver, String> {
    let mut block_hashes_committed: Vec<[u8; 32]> = pending.prior_block_hashes.clone();
    let writer = SsdPartWriter::open(
        &shared.config.save_dir,
        &pending.entry.rel_path,
        pending.entry.size,
        pending.resume_offset,
        pending.prior_block_hashes,
        shared.config.write_buffer_mb,
        block_size,
    )?;
    let part_path = writer.part_path().to_path_buf();
    let (tx, mut rx) = mpsc::channel::<WriterCmd>(DATA_CHANNEL_CAPACITY);
    let (err_tx, err_rx) = oneshot::channel::<String>();
    let file_id = pending.entry.file_id;
    let rel_path = pending.entry.rel_path.clone();
    let expected_size = pending.entry.size;
    let mtime_ms = pending.entry.mtime_ms;
    let save_part_path = part_path.clone();

    let worker = tokio::task::spawn_blocking(move || {
        let mut writer = Some(writer);
        let mut err_tx = Some(err_tx);

        while let Some(cmd) = rx.blocking_recv() {
            if cancel_flag.load(Ordering::Relaxed) {
                drop(writer.take());
                return;
            }
            match cmd {
                WriterCmd::Data { offset, data } => {
                    let Some(ref mut w) = writer else {
                        return;
                    };
                    if let Err(err) = w.write_data(offset, &data) {
                        drop(writer.take());
                        if let Some(sender) = err_tx.take() {
                            let _ = sender.send(err);
                        }
                        return;
                    }
                }
                WriterCmd::BlockHash {
                    block_index,
                    sha256,
                } => {
                    let Some(ref mut w) = writer else {
                        return;
                    };
                    match w.verify_and_commit_block(block_index, sha256) {
                        Ok(actual_hash) => {
                            let verified_bytes = w.bytes_written();
                            if verified_bytes % block_size == 0 {
                                block_hashes_committed.push(actual_hash);
                                let entry = ResumeEntry {
                                    transfer_id: transfer_id.clone(),
                                    file_id,
                                    rel_path: rel_path.clone(),
                                    part_path: save_part_path.clone(),
                                    expected_size,
                                    verified_bytes,
                                    block_hashes: block_hashes_committed.clone(),
                                    updated_at_ms: now_ms(),
                                };
                                if let Err(err) =
                                    shared.resume_ledger.lock().unwrap().record_checkpoint(entry)
                                {
                                    drop(writer.take());
                                    if let Some(sender) = err_tx.take() {
                                        let _ = sender.send(err);
                                    }
                                    return;
                                }
                            }
                        }
                        Err(err) => {
                            // Never retry in-place after block hash mismatch: drop writer and fail.
                            drop(writer.take());
                            if let Some(sender) = err_tx.take() {
                                let _ = sender.send(err);
                            }
                            return;
                        }
                    }
                }
                WriterCmd::Finalize {
                    merkle_root_sha256,
                    whole_sha256,
                    mtime_ms,
                    reply,
                } => {
                    let Some(w) = writer.take() else {
                        let _ = reply.send(Err("写入器已异常关闭".to_string()));
                        return;
                    };
                    let res = w.finalize(&merkle_root_sha256, whole_sha256.as_deref(), mtime_ms);
                    let _ = reply.send(res);
                    return;
                }
            }
        }
        drop(writer.take());
    });

    Ok(ActiveFileReceiver {
        file_id,
        rel_path: pending.entry.rel_path,
        part_path,
        mtime_ms,
        tx: Some(tx),
        err_rx,
        worker,
    })
}

async fn finish_and_drop_receiver(recv: ActiveFileReceiver) {
    drop(recv.tx);
    let _ = recv.worker.await;
}

struct OfferDecisionMsg {
    offer: TransferOfferPayload,
    sanitized_entries: Vec<(TransferEntry, PathBuf)>,
    approved: bool,
}

struct SasDecisionMsg {
    approved: bool,
}

async fn prepare_incoming_offer(
    shared: &Arc<NodeShared>,
    session: &Arc<PeerSession>,
    offer: TransferOfferPayload,
    offer_decision_tx: &mpsc::Sender<OfferDecisionMsg>,
    pending_offer_ids: &mut HashSet<String>,
    shutdown_rx: &watch::Receiver<bool>,
) -> Result<Option<(TransferOfferPayload, Vec<(TransferEntry, PathBuf)>)>, String> {
    if offer.block_size == 0 || offer.block_size > MAX_ALLOWED_BLOCK_SIZE {
        let _ = session
            .send_frame(&Frame::TransferReject(TransferErrorPayload {
                transfer_id: offer.transfer_id,
                reason_code: REASON_PROTOCOL_ERROR.to_string(),
                message: format!("无效校验块大小：{}", offer.block_size),
            }))
            .await;
        return Ok(None);
    }

    let mut sanitized_entries: Vec<(TransferEntry, PathBuf)> =
        Vec::with_capacity(offer.entries.len());
    for entry in &offer.entries {
        match sanitize_rel_path(&entry.rel_path) {
            Ok(safe_rel) => sanitized_entries.push((entry.clone(), safe_rel)),
            Err(err) => {
                let _ = session
                    .send_frame(&Frame::TransferReject(TransferErrorPayload {
                        transfer_id: offer.transfer_id,
                        reason_code: REASON_INVALID_PATH.to_string(),
                        message: format!("拒绝不安全路径 ({})：{err}", entry.rel_path),
                    }))
                    .await;
                return Ok(None);
            }
        }
    }

    let auto_accept = shared.peer_auto_accept(
        &session.peer_info.device_id,
        &session.peer_info.cert_sha256,
    );
    if auto_accept {
        return Ok(Some((offer, sanitized_entries)));
    }

    let Some(ref cb) = shared.callbacks.on_incoming_offer else {
        let _ = session
            .send_frame(&Frame::TransferReject(TransferErrorPayload {
                transfer_id: offer.transfer_id,
                reason_code: REASON_REJECTED.to_string(),
                message: "未获用户确认接收".to_string(),
            }))
            .await;
        return Ok(None);
    };

    let file_count = sanitized_entries.iter().filter(|(e, _)| !e.is_dir).count();
    let (tx, rx) = oneshot::channel();
    cb(
        IncomingOfferEvent {
            transfer_id: offer.transfer_id.clone(),
            peer_device_id: session.peer_info.device_id.clone(),
            peer_name: session.peer_info.name.clone(),
            root_name: offer.root_name.clone(),
            file_count,
            total_bytes: offer.total_bytes,
        },
        tx,
    );
    pending_offer_ids.insert(offer.transfer_id.clone());

    let decision_tx = offer_decision_tx.clone();
    let mut sd = shutdown_rx.clone();
    tokio::spawn(async move {
        let approved = tokio::select! {
            _ = sd.changed() => false,
            res = rx => res.unwrap_or(false),
        };
        if !*sd.borrow() {
            let _ = decision_tx
                .send(OfferDecisionMsg {
                    offer,
                    sanitized_entries,
                    approved,
                })
                .await;
        }
    });
    Ok(None)
}

async fn finalize_incoming_offer(
    shared: &Arc<NodeShared>,
    session: &Arc<PeerSession>,
    offer: TransferOfferPayload,
    sanitized_entries: Vec<(TransferEntry, PathBuf)>,
) -> Result<Option<ActiveReceiveOffer>, String> {
    let shared_prep = Arc::clone(shared);
    let transfer_id_prep = offer.transfer_id.clone();
    let block_size = offer.block_size;

    enum PrepOutcome {
        InvalidPath,
        LowDisk(String),
        Ready {
            accepted: Vec<AcceptedEntry>,
            pending_files: HashMap<u32, PendingReceiveFile>,
            bytes_done_initial: u64,
        },
    }

    let prep = tokio::task::spawn_blocking(move || -> Result<PrepOutcome, String> {
        let mut accepted = Vec::new();
        let mut pending_files = HashMap::new();
        let mut dirs_to_create = Vec::new();
        let mut total_remaining: u64 = 0;
        let mut bytes_done_initial: u64 = 0;

        {
            let ledger = shared_prep.resume_ledger.lock().unwrap();
            for (entry, safe_rel) in sanitized_entries {
                let target_path = shared_prep.config.save_dir.join(&safe_rel);
                if !target_path.starts_with(&shared_prep.config.save_dir) {
                    return Ok(PrepOutcome::InvalidPath);
                }
                if entry.is_dir {
                    dirs_to_create.push(target_path);
                    continue;
                }

                let part_path = append_part_suffix(&target_path);
                let mut resume_offset = 0u64;
                let mut prior_block_hashes = Vec::new();
                if let Some(saved) = ledger.get_entry(&transfer_id_prep, entry.file_id) {
                    let aligned = saved.verified_bytes > 0
                        && saved.verified_bytes <= entry.size
                        && saved.verified_bytes % block_size == 0
                        && saved.block_hashes.len() as u64 == saved.verified_bytes / block_size;
                    let part_matches = saved.part_path == part_path
                        && saved.rel_path == entry.rel_path
                        && saved.expected_size == entry.size;
                    let part_ok = fs::metadata(to_windows_extended_path(&part_path))
                        .map(|m| m.len() >= saved.verified_bytes)
                        .unwrap_or(false);
                    if aligned && part_matches && part_ok {
                        resume_offset = saved.verified_bytes;
                        prior_block_hashes = saved.block_hashes.clone();
                    }
                }

                total_remaining =
                    total_remaining.saturating_add(entry.size.saturating_sub(resume_offset));
                bytes_done_initial = bytes_done_initial.saturating_add(resume_offset);
                accepted.push(AcceptedEntry {
                    file_id: entry.file_id,
                    resume_offset,
                });
                pending_files.insert(
                    entry.file_id,
                    PendingReceiveFile {
                        entry,
                        resume_offset,
                        prior_block_hashes,
                    },
                );
            }
        }

        if let Err(err) = check_disk_headroom(&shared_prep.config.save_dir, total_remaining) {
            return Ok(PrepOutcome::LowDisk(err));
        }

        for dir_path in dirs_to_create {
            fs::create_dir_all(to_windows_extended_path(&dir_path))
                .map_err(|err| format!("创建目标目录失败 ({}): {err}", dir_path.display()))?;
        }

        Ok(PrepOutcome::Ready {
            accepted,
            pending_files,
            bytes_done_initial,
        })
    })
    .await
    .map_err(|_| "准备接收目录线程异常退出".to_string())??;

    let (accepted, pending_files, bytes_done_initial) = match prep {
        PrepOutcome::InvalidPath => {
            let _ = session
                .send_frame(&Frame::TransferReject(TransferErrorPayload {
                    transfer_id: offer.transfer_id,
                    reason_code: REASON_INVALID_PATH.to_string(),
                    message: "目标路径越界，已拒绝接收".to_string(),
                }))
                .await;
            return Ok(None);
        }
        PrepOutcome::LowDisk(err) => {
            let _ = session
                .send_frame(&Frame::TransferReject(TransferErrorPayload {
                    transfer_id: offer.transfer_id,
                    reason_code: REASON_LOW_DISK.to_string(),
                    message: err,
                }))
                .await;
            return Ok(None);
        }
        PrepOutcome::Ready {
            accepted,
            pending_files,
            bytes_done_initial,
        } => (accepted, pending_files, bytes_done_initial),
    };

    let sleep_guard = SleepGuard::acquire();
    let (transfer, cancel_rx) = ActiveTransfer::new(session.peer_info.device_id.clone());
    {
        let mut fids = transfer.file_ids.lock().unwrap();
        fids.extend(pending_files.keys().copied());
    }
    shared
        .active_transfers
        .lock()
        .unwrap()
        .insert(offer.transfer_id.clone(), transfer.clone());

    session
        .send_frame(&Frame::TransferAccept(TransferAcceptPayload {
            transfer_id: offer.transfer_id.clone(),
            accepted,
        }))
        .await?;

    let now = Instant::now();
    shared.emit_progress(TransferProgress {
        transfer_id: offer.transfer_id.clone(),
        file_name: offer.root_name.clone(),
        direction: "receive".to_string(),
        bytes_done: bytes_done_initial,
        total_bytes: offer.total_bytes,
        speed_bps: 0,
        eta_secs: 0,
        status: "transferring".to_string(),
        error: None,
        saved_path: None,
    });

    if pending_files.is_empty() {
        shared
            .active_transfers
            .lock()
            .unwrap()
            .remove(&offer.transfer_id);
        shared.emit_progress(TransferProgress {
            transfer_id: offer.transfer_id,
            file_name: offer.root_name,
            direction: "receive".to_string(),
            bytes_done: offer.total_bytes,
            total_bytes: offer.total_bytes,
            speed_bps: 0,
            eta_secs: 0,
            status: "completed".to_string(),
            error: None,
            saved_path: Some(shared.config.save_dir.to_string_lossy().to_string()),
        });
        return Ok(None);
    }

    Ok(Some(ActiveReceiveOffer {
        transfer_id: offer.transfer_id,
        root_name: offer.root_name,
        total_bytes: offer.total_bytes,
        bytes_done: bytes_done_initial,
        block_size: offer.block_size,
        started_at: now,
        last_emit: now,
        pending_files,
        current_file: None,
        transfer,
        cancel_rx,
        _sleep_guard: sleep_guard,
    }))
}

async fn abort_active_receive(
    shared: &Arc<NodeShared>,
    mut offer: ActiveReceiveOffer,
    reason: CancelReason,
    error_msg: Option<String>,
) {
    offer.transfer.trigger(reason);
    if let Some(recv) = offer.current_file.take() {
        finish_and_drop_receiver(recv).await;
    }
    shared
        .active_transfers
        .lock()
        .unwrap()
        .remove(&offer.transfer_id);
    if reason == CancelReason::Cancelled && error_msg.is_none() {
        let parts: Vec<PathBuf> = offer.transfer.part_paths.lock().unwrap().drain(..).collect();
        let file_ids: Vec<u32> = offer.transfer.file_ids.lock().unwrap().drain(..).collect();
        let tx_id = offer.transfer_id.clone();
        let shared_cln = Arc::clone(shared);
        let _ = tokio::task::spawn_blocking(move || {
            // Remove ledger entries before deleting .part files so the ledger never
            // points at an already-removed file if interrupted mid-cleanup.
            {
                let mut ledger = shared_cln.resume_ledger.lock().unwrap();
                for fid in file_ids {
                    let _ = ledger.remove_entry(&tx_id, fid);
                }
            }
            for part in parts {
                let _ = fs::remove_file(to_windows_extended_path(&part));
            }
        })
        .await;
    }
    let status = if error_msg.is_some() {
        "failed"
    } else if reason == CancelReason::Paused {
        "paused"
    } else {
        "cancelled"
    };
    shared.emit_progress(TransferProgress {
        transfer_id: offer.transfer_id,
        file_name: offer.root_name,
        direction: "receive".to_string(),
        bytes_done: offer.bytes_done,
        total_bytes: offer.total_bytes,
        speed_bps: 0,
        eta_secs: 0,
        status: status.to_string(),
        error: error_msg,
        saved_path: None,
    });
}

async fn fail_receive_with_hash_error(
    shared: &Arc<NodeShared>,
    session: &Arc<PeerSession>,
    offer: ActiveReceiveOffer,
    file_id: u32,
    rel_path: String,
    err: String,
) {
    let _ = session
        .send_frame(&Frame::FileAck(FileAckPayload {
            file_id,
            verified: false,
            saved_rel_path: rel_path,
            error: Some(err.clone()),
        }))
        .await;
    let _ = session
        .send_frame(&Frame::TransferCancel(TransferErrorPayload {
            transfer_id: offer.transfer_id.clone(),
            reason_code: REASON_HASH_MISMATCH.to_string(),
            message: err.clone(),
        }))
        .await;
    abort_active_receive(shared, offer, CancelReason::Paused, Some(err)).await;
}

async fn ensure_receiver_open(
    shared: &Arc<NodeShared>,
    offer: &mut ActiveReceiveOffer,
    file_id: u32,
) -> Result<(), String> {
    if let Some(ref cur) = offer.current_file {
        if cur.file_id == file_id {
            return Ok(());
        }
        return Err(format!("收到乱序文件帧：file_id={file_id}，当前={}", cur.file_id));
    }
    let pending = offer
        .pending_files
        .remove(&file_id)
        .ok_or_else(|| format!("收到未授权或重复的 file_id={file_id}"))?;
    let recv = spawn_file_writer(
        Arc::clone(shared),
        offer.transfer_id.clone(),
        pending,
        offer.block_size,
        Arc::clone(&offer.transfer.cancel_flag),
    )?;
    offer
        .transfer
        .part_paths
        .lock()
        .unwrap()
        .push(recv.part_path.clone());
    offer.current_file = Some(recv);
    Ok(())
}

async fn handle_session_loop(
    shared: Arc<NodeShared>,
    session: Arc<PeerSession>,
    mut reader: ReadHalf<TlsStream<TcpStream>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    // Dedicated reader task makes `handle_session_loop`'s `tokio::select!` 100% cancel-safe:
    // `PING` ticks, local cancels, and UI decision messages can never drop mid-frame TLS bytes.
    let (frame_tx, mut frame_rx) =
        mpsc::channel::<Result<Option<Frame>, String>>(DATA_CHANNEL_CAPACITY);
    let reader_task = tokio::spawn(async move {
        loop {
            let res = read_frame_opt(&mut reader).await;
            let stop = !matches!(res, Ok(Some(_)));
            if frame_tx.send(res).await.is_err() || stop {
                break;
            }
        }
    });

    let (offer_decision_tx, mut offer_decision_rx) = mpsc::channel::<OfferDecisionMsg>(8);
    let (sas_decision_tx, mut sas_decision_rx) = mpsc::channel::<SasDecisionMsg>(4);
    let mut pending_offer_ids: HashSet<String> = HashSet::new();
    let mut active_receive: Option<ActiveReceiveOffer> = None;
    let mut ping_ticker = tokio::time::interval(shared.ping_interval);
    ping_ticker.tick().await; // consume immediate first tick

    loop {
        if *shutdown_rx.borrow() {
            break;
        }

        enum LoopEvent {
            Shutdown,
            PingTick,
            CancelActive(CancelReason),
            OfferDecision(OfferDecisionMsg),
            SasDecision(SasDecisionMsg),
            Frame(Frame),
            Closed,
        }

        let event = tokio::select! {
            _ = shutdown_rx.changed() => LoopEvent::Shutdown,
            reason = async {
                match active_receive.as_mut() {
                    Some(r) => wait_for_cancel(&mut r.cancel_rx).await,
                    None => std::future::pending::<CancelReason>().await,
                }
            } => LoopEvent::CancelActive(reason),
            Some(decision) = offer_decision_rx.recv() => LoopEvent::OfferDecision(decision),
            Some(sas_decision) = sas_decision_rx.recv() => LoopEvent::SasDecision(sas_decision),
            _ = ping_ticker.tick() => LoopEvent::PingTick,
            maybe = frame_rx.recv() => match maybe {
                Some(Ok(Some(frame))) => LoopEvent::Frame(frame),
                _ => LoopEvent::Closed,
            },
        };

        let maybe_frame = match event {
            LoopEvent::Shutdown | LoopEvent::Closed => break,
            LoopEvent::CancelActive(reason) => {
                if let Some(offer) = active_receive.take() {
                    abort_active_receive(&shared, offer, reason, None).await;
                }
                continue;
            }
            LoopEvent::OfferDecision(decision) => {
                if !pending_offer_ids.remove(&decision.offer.transfer_id) {
                    continue;
                }
                if !decision.approved {
                    let _ = session
                        .send_frame(&Frame::TransferReject(TransferErrorPayload {
                            transfer_id: decision.offer.transfer_id,
                            reason_code: REASON_REJECTED.to_string(),
                            message: "未获用户确认接收".to_string(),
                        }))
                        .await;
                    continue;
                }
                if let Some(prev) = active_receive.take() {
                    abort_active_receive(&shared, prev, CancelReason::Paused, None).await;
                }
                match finalize_incoming_offer(
                    &shared,
                    &session,
                    decision.offer,
                    decision.sanitized_entries,
                )
                .await
                {
                    Ok(opt) => active_receive = opt,
                    Err(_) => break,
                }
                continue;
            }
            LoopEvent::SasDecision(decision) => {
                let mut paired = decision.approved;
                let mut err_msg = if paired {
                    None
                } else {
                    Some("未确认 6 位安全核验码".to_string())
                };
                if paired {
                    let hello = HelloPayload {
                        v: PROTOCOL_VERSION,
                        device_id: session.peer_info.device_id.clone(),
                        name: session.peer_info.name.clone(),
                        platform: session.peer_info.platform.clone(),
                        hello_nonce_hex: String::new(),
                        caps: session.peer_info.caps.clone(),
                    };
                    if let Err(err) =
                        shared.record_trusted_peer(&hello, &session.peer_info.cert_sha256)
                    {
                        paired = false;
                        err_msg = Some(err);
                    }
                }
                let _ = session
                    .send_frame(&Frame::PairAck(PairAckPayload {
                        paired,
                        sas: Some(session.peer_info.sas_6.clone()),
                        error: err_msg,
                    }))
                    .await;
                continue;
            }
            LoopEvent::PingTick => {
                let ts = now_ms().max(0) as u64;
                *session.ping_sent.lock().unwrap() = Some((ts, Instant::now()));
                if session.send_frame(&Frame::Ping(ts)).await.is_err() {
                    break;
                }
                continue;
            }
            LoopEvent::Frame(frame) => frame,
        };

        match maybe_frame {
            Frame::Ping(nonce) => {
                if session.send_frame(&Frame::Pong(nonce)).await.is_err() {
                    break;
                }
            }
            Frame::Pong(nonce) => {
                let rtt = {
                    let mut guard = session.ping_sent.lock().unwrap();
                    guard.take().and_then(|(sent_nonce, sent_at)| {
                        if sent_nonce == nonce {
                            Some(sent_at.elapsed().as_millis() as u64)
                        } else {
                            None
                        }
                    })
                };
                if let Some(rtt_ms) = rtt {
                    shared.emit_peer_state(
                        &session.peer_info.device_id,
                        &session.peer_info.name,
                        true,
                        Some(rtt_ms),
                    );
                }
            }
            Frame::PairReq(req) => {
                if shared
                    .check_peer_trust_or_reject(
                        &session.peer_info.device_id,
                        &session.peer_info.cert_sha256,
                    )
                    .is_err()
                {
                    let _ = session
                        .send_frame(&Frame::PairAck(PairAckPayload {
                            paired: false,
                            sas: None,
                            error: Some("设备证书指纹不匹配，已拒绝配对".to_string()),
                        }))
                        .await;
                    break;
                }

                if let Some(pin) = req.pin {
                    let (mut paired, mut err_msg) = match shared.verify_and_consume_pin(&pin) {
                        Ok(()) => (true, None),
                        Err(err) => (false, Some(err)),
                    };
                    if paired {
                        let hello = HelloPayload {
                            v: PROTOCOL_VERSION,
                            device_id: session.peer_info.device_id.clone(),
                            name: session.peer_info.name.clone(),
                            platform: session.peer_info.platform.clone(),
                            hello_nonce_hex: String::new(),
                            caps: session.peer_info.caps.clone(),
                        };
                        if let Err(err) =
                            shared.record_trusted_peer(&hello, &session.peer_info.cert_sha256)
                        {
                            paired = false;
                            err_msg = Some(err);
                        }
                    }
                    let _ = session
                        .send_frame(&Frame::PairAck(PairAckPayload {
                            paired,
                            sas: Some(session.peer_info.sas_6.clone()),
                            error: err_msg,
                        }))
                        .await;
                } else if req.sas_confirmed == Some(true) {
                    match shared.callbacks.on_sas_confirm {
                        Some(ref cb) => {
                            let (tx, rx) = oneshot::channel();
                            cb(
                                session.peer_info.device_id.clone(),
                                session.peer_info.name.clone(),
                                session.peer_info.sas_6.clone(),
                                tx,
                            );
                            let decision_tx = sas_decision_tx.clone();
                            let mut sd = shutdown_rx.clone();
                            tokio::spawn(async move {
                                let approved = tokio::select! {
                                    _ = sd.changed() => false,
                                    res = rx => res.unwrap_or(false),
                                };
                                if !*sd.borrow() {
                                    let _ = decision_tx.send(SasDecisionMsg { approved }).await;
                                }
                            });
                        }
                        None => {
                            let _ = session
                                .send_frame(&Frame::PairAck(PairAckPayload {
                                    paired: false,
                                    sas: Some(session.peer_info.sas_6.clone()),
                                    error: Some("未确认 6 位安全核验码".to_string()),
                                }))
                                .await;
                        }
                    }
                } else {
                    let _ = session
                        .send_frame(&Frame::PairAck(PairAckPayload {
                            paired: false,
                            sas: Some(session.peer_info.sas_6.clone()),
                            error: Some("无效的配对请求".to_string()),
                        }))
                        .await;
                }
            }
            Frame::PairAck(ack) => {
                if let Some(tx) = session.pair_ack_tx.lock().unwrap().take() {
                    let _ = tx.send(ack);
                }
            }
            Frame::ClipboardSync(clip) => {
                if shared.is_peer_trusted(
                    &session.peer_info.device_id,
                    &session.peer_info.cert_sha256,
                ) {
                    if let Some(ref cb) = shared.callbacks.on_clipboard {
                        cb(session.peer_info.device_id.clone(), clip.text, clip.ts_ms);
                    }
                }
            }
            Frame::SpeedtestReq { mb } => {
                if !shared.is_peer_trusted(
                    &session.peer_info.device_id,
                    &session.peer_info.cert_sha256,
                ) {
                    continue;
                }
                let target_mb = clamp_speedtest_mb(mb);
                let writer = Arc::clone(&session.writer);
                let mut sd = shutdown_rx.clone();
                tokio::spawn(async move {
                    let total_bytes = target_mb as u64 * 1024 * 1024;
                    let chunk = vec![0x5Au8; MAX_DATA_CHUNK_BYTES];
                    let mut sent = 0u64;
                    while sent < total_bytes {
                        if *sd.borrow() {
                            break;
                        }
                        let take = (total_bytes - sent).min(MAX_DATA_CHUNK_BYTES as u64) as usize;
                        let mut w = writer.lock().await;
                        if write_raw_frame(&mut *w, FRAME_SPEEDTEST_DATA, &chunk[..take])
                            .await
                            .is_err()
                        {
                            break;
                        }
                        sent += take as u64;
                        tokio::select! {
                            _ = sd.changed() => break,
                            _ = tokio::task::yield_now() => {}
                        }
                    }
                });
            }
            Frame::SpeedtestData(data) => {
                let finished = {
                    let mut guard = session.speedtest.lock().unwrap();
                    if let Some(ref mut st) = *guard {
                        st.received_bytes = st.received_bytes.saturating_add(data.len() as u64);
                        if st.received_bytes >= st.target_bytes {
                            guard.take()
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some(mut st) = finished {
                    let elapsed_ms = st.started_at.elapsed().as_millis() as u64;
                    let elapsed_secs = st.started_at.elapsed().as_secs_f64();
                    let speed_bps = if elapsed_secs > 0.000_001 {
                        (st.received_bytes as f64 / elapsed_secs) as u64
                    } else {
                        0
                    };
                    if let Some(tx) = st.done_tx.take() {
                        let _ = tx.send(Ok(SpeedtestResult {
                            bytes: st.received_bytes,
                            elapsed_ms,
                            speed_bps,
                        }));
                    }
                }
            }
            Frame::TransferOffer(offer) => {
                match prepare_incoming_offer(
                    &shared,
                    &session,
                    offer,
                    &offer_decision_tx,
                    &mut pending_offer_ids,
                    &shutdown_rx,
                )
                .await
                {
                    Ok(Some((ready_offer, sanitized_entries))) => {
                        if let Some(prev) = active_receive.take() {
                            abort_active_receive(&shared, prev, CancelReason::Paused, None).await;
                        }
                        match finalize_incoming_offer(
                            &shared,
                            &session,
                            ready_offer,
                            sanitized_entries,
                        )
                        .await
                        {
                            Ok(opt) => active_receive = opt,
                            Err(_) => break,
                        }
                    }
                    Ok(None) => {}
                    Err(_) => break,
                }
            }
            Frame::TransferAccept(accept) => {
                if let Some(tx) = session
                    .offer_resp_tx
                    .lock()
                    .unwrap()
                    .remove(&accept.transfer_id)
                {
                    let _ = tx.send(OfferResponse::Accept(accept));
                }
            }
            Frame::TransferReject(reject) => {
                if let Some(tx) = session
                    .offer_resp_tx
                    .lock()
                    .unwrap()
                    .remove(&reject.transfer_id)
                {
                    let _ = tx.send(OfferResponse::Reject(reject));
                }
            }
            Frame::TransferCancel(cancel) => {
                let reason = if cancel.reason_code == REASON_PAUSED {
                    CancelReason::Paused
                } else {
                    CancelReason::Cancelled
                };
                pending_offer_ids.remove(&cancel.transfer_id);
                if let Some(tx) = session
                    .offer_resp_tx
                    .lock()
                    .unwrap()
                    .remove(&cancel.transfer_id)
                {
                    let _ = tx.send(OfferResponse::Reject(cancel.clone()));
                }
                let authorized_active = shared
                    .active_transfers
                    .lock()
                    .unwrap()
                    .get(&cancel.transfer_id)
                    .filter(|active| shared.can_peer_cancel_transfer(active, &session))
                    .cloned();
                if let Some(active) = authorized_active {
                    active.trigger(reason);
                }
                if active_receive
                    .as_ref()
                    .map(|r| r.transfer_id == cancel.transfer_id)
                    .unwrap_or(false)
                {
                    let offer = active_receive.take().unwrap();
                    abort_active_receive(&shared, offer, reason, None).await;
                }
            }
            Frame::FileData {
                file_id,
                offset,
                data,
            } => {
                let Some(mut offer) = active_receive.take() else {
                    continue;
                };
                let current_cancel = *offer.cancel_rx.borrow();
                if let Some(reason) = current_cancel {
                    abort_active_receive(&shared, offer, reason, None).await;
                    continue;
                }
                if let Err(err) = ensure_receiver_open(&shared, &mut offer, file_id).await {
                    fail_receive_with_hash_error(&shared, &session, offer, file_id, String::new(), err)
                        .await;
                    continue;
                }

                let chunk_len = data.len() as u64;
                let recv_rel_path = offer.current_file.as_ref().unwrap().rel_path.clone();
                let tx = offer.current_file.as_ref().unwrap().tx.clone().unwrap();
                let err_rx = &mut offer.current_file.as_mut().unwrap().err_rx;
                let cancel_rx = &mut offer.cancel_rx;

                let send_outcome = tokio::select! {
                    reason = wait_for_cancel(cancel_rx) => Err(Some(reason)),
                    err = err_rx => {
                        let msg = err.unwrap_or_else(|_| "写入线程异常退出".to_string());
                        fail_receive_with_hash_error(&shared, &session, offer, file_id, recv_rel_path, msg).await;
                        continue;
                    }
                    res = tx.send(WriterCmd::Data { offset, data }) => {
                        if res.is_ok() {
                            Ok(())
                        } else {
                            Err(None)
                        }
                    }
                };

                match send_outcome {
                    Ok(()) => {
                        offer.bytes_done = offer.bytes_done.saturating_add(chunk_len);
                        if offer.last_emit.elapsed() >= PROGRESS_INTERVAL {
                            let (speed_bps, eta_secs) = compute_speed_and_eta(
                                offer.bytes_done,
                                offer.total_bytes,
                                offer.started_at,
                            );
                            offer.last_emit = Instant::now();
                            shared.emit_progress(TransferProgress {
                                transfer_id: offer.transfer_id.clone(),
                                file_name: offer.root_name.clone(),
                                direction: "receive".to_string(),
                                bytes_done: offer.bytes_done,
                                total_bytes: offer.total_bytes,
                                speed_bps,
                                eta_secs,
                                status: "transferring".to_string(),
                                error: None,
                                saved_path: None,
                            });
                        }
                        active_receive = Some(offer);
                    }
                    Err(Some(reason)) => {
                        abort_active_receive(&shared, offer, reason, None).await;
                    }
                    Err(None) => {
                        let err = offer
                            .current_file
                            .as_mut()
                            .unwrap()
                            .err_rx
                            .try_recv()
                            .unwrap_or_else(|_| "写入目标文件失败".to_string());
                        fail_receive_with_hash_error(
                            &shared,
                            &session,
                            offer,
                            file_id,
                            recv_rel_path,
                            err,
                        )
                        .await;
                    }
                }
            }
            Frame::BlockHash {
                file_id,
                block_index,
                sha256,
            } => {
                let Some(mut offer) = active_receive.take() else {
                    continue;
                };
                if let Err(err) = ensure_receiver_open(&shared, &mut offer, file_id).await {
                    fail_receive_with_hash_error(&shared, &session, offer, file_id, String::new(), err)
                        .await;
                    continue;
                }
                let recv_rel_path = offer.current_file.as_ref().unwrap().rel_path.clone();
                let tx = offer.current_file.as_ref().unwrap().tx.clone().unwrap();
                let cancel_rx = &mut offer.cancel_rx;
                let res = tokio::select! {
                    reason = wait_for_cancel(cancel_rx) => {
                        abort_active_receive(&shared, offer, reason, None).await;
                        continue;
                    }
                    sent = tx.send(WriterCmd::BlockHash { block_index, sha256 }) => sent,
                };
                if res.is_err() {
                    let err = offer
                        .current_file
                        .as_mut()
                        .unwrap()
                        .err_rx
                        .try_recv()
                        .unwrap_or_else(|_| "校验块写入失败".to_string());
                    fail_receive_with_hash_error(
                        &shared,
                        &session,
                        offer,
                        file_id,
                        recv_rel_path,
                        err,
                    )
                    .await;
                    continue;
                }
                active_receive = Some(offer);
            }
            Frame::FileEnd(end) => {
                let Some(mut offer) = active_receive.take() else {
                    continue;
                };
                if let Err(err) = ensure_receiver_open(&shared, &mut offer, end.file_id).await {
                    fail_receive_with_hash_error(
                        &shared,
                        &session,
                        offer,
                        end.file_id,
                        String::new(),
                        err,
                    )
                    .await;
                    continue;
                }
                let mut recv = offer.current_file.take().unwrap();
                let (reply_tx, reply_rx) = oneshot::channel();
                let send_fin = recv.tx.as_ref().unwrap().send(WriterCmd::Finalize {
                    merkle_root_sha256: end.merkle_root_sha256,
                    whole_sha256: end.whole_sha256,
                    mtime_ms: Some(recv.mtime_ms),
                    reply: reply_tx,
                });
                let finalize_res = tokio::select! {
                    reason = wait_for_cancel(&mut offer.cancel_rx) => {
                        drop(recv.tx.take());
                        let _ = recv.worker.await;
                        abort_active_receive(&shared, offer, reason, None).await;
                        continue;
                    }
                    res = send_fin => {
                        if res.is_err() {
                            Err(recv.err_rx.try_recv().unwrap_or_else(|_| "文件收尾校验失败".to_string()))
                        } else {
                            tokio::select! {
                                reason = wait_for_cancel(&mut offer.cancel_rx) => {
                                    drop(recv.tx.take());
                                    let _ = recv.worker.await;
                                    abort_active_receive(&shared, offer, reason, None).await;
                                    continue;
                                }
                                rep = reply_rx => {
                                    rep.unwrap_or_else(|_| Err("写入线程提前退出".to_string()))
                                }
                            }
                        }
                    }
                };
                finish_and_drop_receiver(recv).await;

                match finalize_res {
                    Ok(final_path) => {
                        let shared_rm = Arc::clone(&shared);
                        let tx_rm = offer.transfer_id.clone();
                        let fid_rm = end.file_id;
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = shared_rm
                                .resume_ledger
                                .lock()
                                .unwrap()
                                .remove_entry(&tx_rm, fid_rm);
                        })
                        .await;
                        let saved_rel_path = path_to_posix_rel(&shared.config.save_dir, &final_path);
                        let _ = session
                            .send_frame(&Frame::FileAck(FileAckPayload {
                                file_id: end.file_id,
                                verified: true,
                                saved_rel_path,
                                error: None,
                            }))
                            .await;
                        if offer.pending_files.is_empty() {
                            let (speed_bps, _) = compute_speed_and_eta(
                                offer.bytes_done,
                                offer.total_bytes,
                                offer.started_at,
                            );
                            shared
                                .active_transfers
                                .lock()
                                .unwrap()
                                .remove(&offer.transfer_id);
                            shared.emit_progress(TransferProgress {
                                transfer_id: offer.transfer_id,
                                file_name: offer.root_name,
                                direction: "receive".to_string(),
                                bytes_done: offer.total_bytes,
                                total_bytes: offer.total_bytes,
                                speed_bps,
                                eta_secs: 0,
                                status: "completed".to_string(),
                                error: None,
                                saved_path: Some(final_path.to_string_lossy().to_string()),
                            });
                        } else {
                            active_receive = Some(offer);
                        }
                    }
                    Err(err) => {
                        let _ = session
                            .send_frame(&Frame::FileAck(FileAckPayload {
                                file_id: end.file_id,
                                verified: false,
                                saved_rel_path: String::new(),
                                error: Some(err.clone()),
                            }))
                            .await;
                        abort_active_receive(&shared, offer, CancelReason::Paused, Some(err)).await;
                    }
                }
            }
            Frame::FileAck(ack) => {
                if let Some(tx) = session.file_ack_tx.lock().unwrap().remove(&ack.file_id) {
                    let _ = tx.send(ack);
                }
            }
            Frame::Hello(_) => {
                // Unexpected duplicate HELLO after handshake; ignore safely.
            }
        }
    }

    drop(frame_rx);
    reader_task.abort();
    let _ = reader_task.await;
    pending_offer_ids.clear();
    if let Some(offer) = active_receive.take() {
        abort_active_receive(
            &shared,
            offer,
            CancelReason::Paused,
            Some("连接已断开".to_string()),
        )
        .await;
    }
    session.fail_all_waiters("连接已断开");
    shared.unregister_session(&session);
}

async fn run_inbound_connection(
    conn_id: u64,
    shared: Arc<NodeShared>,
    acceptor: TlsAcceptor,
    stream: TcpStream,
    shutdown_rx: watch::Receiver<bool>,
) {
    tune_tcp_socket(&stream);
    let handshake = async {
        let mut tls = TlsStream::Server(
            acceptor
                .accept(stream)
                .await
                .map_err(|err| format!("服务端 mTLS 1.3 握手失败：{err}"))?,
        );
        let peer_cert_sha256 = extract_peer_cert_sha256(&tls)?;

        let (local_hello, local_nonce) = shared.build_hello();
        write_frame(&mut tls, &Frame::Hello(local_hello)).await?;
        let peer_hello = match read_frame(&mut tls).await? {
            Frame::Hello(h) => h,
            _ => return Err("首帧必须为 HELLO".to_string()),
        };
        let peer_nonce = validate_hello(&peer_hello)?;

        let trusted = match shared.check_peer_trust_or_reject(&peer_hello.device_id, &peer_cert_sha256)
        {
            Ok(t) => t,
            Err(err) => {
                // Consume the client's post-HELLO probe (best effort) before replying with
                // PairAck rejection + TLS close_notify to avoid Windows TCP RST (10053).
                let _ = tokio::time::timeout(Duration::from_millis(100), read_frame(&mut tls)).await;
                let _ = write_frame(
                    &mut tls,
                    &Frame::PairAck(PairAckPayload {
                        paired: false,
                        sas: None,
                        error: Some(err.clone()),
                    }),
                )
                .await;
                let _ = tls.shutdown().await;
                return Err(err);
            }
        };

        let sas_6 = derive_sas_6(
            &shared.identity.cert_sha256,
            &peer_cert_sha256,
            &local_nonce,
            &peer_nonce,
        );
        let peer_info = PeerHelloInfo {
            device_id: peer_hello.device_id,
            name: peer_hello.name,
            platform: peer_hello.platform,
            cert_fp16: peer_cert_sha256[..16].to_string(),
            cert_sha256: peer_cert_sha256,
            sas_6,
            caps: peer_hello.caps,
            trusted,
        };
        Ok((tls, peer_info))
    };

    let Ok(Ok((tls, peer_info))) = tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake).await else {
        return;
    };

    let (reader, writer) = tokio::io::split(tls);
    let (sess_sd_tx, sess_sd_rx) = watch::channel(*shutdown_rx.borrow());
    let session = Arc::new(PeerSession {
        conn_id: Some(conn_id),
        peer_info,
        writer: Arc::new(AsyncMutex::new(writer)),
        shutdown_tx: sess_sd_tx.clone(),
        pair_ack_tx: Mutex::new(None),
        offer_resp_tx: Mutex::new(HashMap::new()),
        file_ack_tx: Mutex::new(HashMap::new()),
        speedtest: Mutex::new(None),
        ping_sent: Mutex::new(None),
        task: Mutex::new(None),
    });
    shared.register_session(Arc::clone(&session));

    // Forward node shutdown into session shutdown and abort when the session ends.
    let mut node_sd = shutdown_rx;
    let sess_sd_fwd = sess_sd_tx;
    let fwd_task = tokio::spawn(async move {
        loop {
            if *node_sd.borrow() {
                let _ = sess_sd_fwd.send(true);
                break;
            }
            tokio::select! {
                _ = sess_sd_fwd.closed() => break,
                res = node_sd.changed() => {
                    if res.is_err() {
                        let _ = sess_sd_fwd.send(true);
                        break;
                    }
                }
            }
        }
    });

    handle_session_loop(shared, session, reader, sess_sd_rx).await;
    fwd_task.abort();
}

fn hash_file_prefix_blocks(
    path: &Path,
    block_size: u64,
    num_blocks: usize,
) -> Result<Vec<[u8; 32]>, String> {
    let mut f = File::open(to_windows_extended_path(path))
        .map_err(|err| format!("打开源文件计算前缀校验块失败 ({}): {err}", path.display()))?;
    let mut hashes = Vec::with_capacity(num_blocks);
    let mut buf = vec![0u8; MAX_DATA_CHUNK_BYTES];
    for idx in 0..num_blocks {
        let mut hasher = Sha256::new();
        let mut remaining = block_size;
        while remaining > 0 {
            let take = remaining.min(buf.len() as u64) as usize;
            let n = f
                .read(&mut buf[..take])
                .map_err(|err| format!("读取第 {idx} 个校验块失败：{err}"))?;
            if n == 0 {
                return Err(format!("源文件在第 {idx} 个校验块处提前结束"));
            }
            hasher.update(&buf[..n]);
            remaining -= n as u64;
        }
        hashes.push(hasher.finalize().into());
    }
    Ok(hashes)
}

// ---------------------------------------------------------------------------
// Public LanV2Node
// ---------------------------------------------------------------------------

pub struct LanV2Node {
    local_port: u16,
    shared: Arc<NodeShared>,
    connector: TlsConnector,
    shutdown_tx: watch::Sender<bool>,
    accept_task: Mutex<Option<JoinHandle<()>>>,
}

impl LanV2Node {
    pub async fn start(
        identity: DeviceIdentity,
        trust_store: Arc<Mutex<TrustStore>>,
        config: LanV2Config,
        callbacks: LanV2Callbacks,
    ) -> Result<Self, String> {
        Self::start_inner(identity, trust_store, config, callbacks, PING_INTERVAL, None).await
    }

    #[cfg(test)]
    async fn start_for_test(
        identity: DeviceIdentity,
        trust_store: Arc<Mutex<TrustStore>>,
        config: LanV2Config,
        callbacks: LanV2Callbacks,
        ping_interval: Duration,
        chunk_delay: Option<Duration>,
    ) -> Result<Self, String> {
        Self::start_inner(identity, trust_store, config, callbacks, ping_interval, chunk_delay).await
    }

    #[cfg(test)]
    fn sender_resume_cache_hits(&self) -> usize {
        self.shared
            .sender_resume_cache_hits
            .load(Ordering::SeqCst)
    }

    async fn start_inner(
        identity: DeviceIdentity,
        trust_store: Arc<Mutex<TrustStore>>,
        config: LanV2Config,
        callbacks: LanV2Callbacks,
        ping_interval: Duration,
        chunk_delay: Option<Duration>,
    ) -> Result<Self, String> {
        if config.block_size == 0 || config.block_size > MAX_ALLOWED_BLOCK_SIZE {
            return Err(format!("无效校验块大小配置：{}", config.block_size));
        }
        fs::create_dir_all(to_windows_extended_path(&config.save_dir))
            .map_err(|err| format!("创建接收保存目录失败 ({}): {err}", config.save_dir.display()))?;
        fs::create_dir_all(to_windows_extended_path(&config.data_dir))
            .map_err(|err| format!("创建数据目录失败 ({}): {err}", config.data_dir.display()))?;

        let server_cfg = build_server_config(&identity)?;
        let client_cfg = build_client_config(&identity)?;
        let acceptor = TlsAcceptor::from(server_cfg);
        let connector = TlsConnector::from(client_cfg);

        let bind_addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, config.bind_port));
        let listener = match TcpListener::bind(bind_addr).await {
            Ok(l) => l,
            Err(_) if config.allow_ephemeral_fallback && config.bind_port != 0 => {
                let fallback = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0));
                TcpListener::bind(fallback)
                    .await
                    .map_err(|err| format!("绑定 LAN v2 监听端口失败：{err}"))?
            }
            Err(err) => return Err(format!("绑定 LAN v2 端口 {} 失败：{err}", config.bind_port)),
        };
        let local_port = listener
            .local_addr()
            .map_err(|err| format!("读取监听端口失败：{err}"))?
            .port();

        let initial_pin = config.pairing_pin.clone();
        let resume_ledger = Arc::new(Mutex::new(ResumeLedger::load_or_default(&config.data_dir)));
        let shared = Arc::new(NodeShared {
            identity,
            trust_store,
            resume_ledger,
            config,
            callbacks,
            ping_interval,
            chunk_delay,
            pin_state: Mutex::new(PinState {
                pin: initial_pin,
                failed_attempts: 0,
                locked_until: None,
            }),
            sessions: Mutex::new(HashMap::new()),
            active_transfers: Mutex::new(HashMap::new()),
            next_conn_id: std::sync::atomic::AtomicU64::new(1),
            inbound_tasks: Mutex::new(HashMap::new()),
            #[cfg(test)]
            sender_resume_cache_hits: std::sync::atomic::AtomicUsize::new(0),
        });

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let shared_accept = Arc::clone(&shared);
        let accept_task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, _peer_addr)) => {
                                let conn_id = shared_accept
                                    .next_conn_id
                                    .fetch_add(1, Ordering::Relaxed);
                                let s = Arc::clone(&shared_accept);
                                let a = acceptor.clone();
                                let sd = shutdown_rx.clone();
                                let handle = tokio::spawn(async move {
                                    run_inbound_connection(conn_id, s, a, stream, sd).await;
                                });
                                let mut tasks = shared_accept.inbound_tasks.lock().unwrap();
                                tasks.retain(|_, h| !h.is_finished());
                                tasks.insert(conn_id, handle);
                            }
                            Err(_) => {
                                if *shutdown_rx.borrow() {
                                    break;
                                }
                                tokio::time::sleep(Duration::from_millis(20)).await;
                            }
                        }
                    }
                }
            }
        });

        Ok(Self {
            local_port,
            shared,
            connector,
            shutdown_tx,
            accept_task: Mutex::new(Some(accept_task)),
        })
    }

    pub fn local_port(&self) -> u16 {
        self.local_port
    }

    pub fn identity(&self) -> &DeviceIdentity {
        &self.shared.identity
    }

    pub fn set_pairing_pin(&self, pin: Option<String>) -> Result<(), String> {
        if let Some(ref p) = pin {
            if !is_valid_pin(p) {
                return Err("配对码必须为 6 位数字".to_string());
            }
        }
        let mut state = self.shared.pin_state.lock().unwrap();
        state.pin = pin;
        state.failed_attempts = 0;
        state.locked_until = None;
        Ok(())
    }

    pub fn rotate_pairing_pin(&self) -> String {
        let pin = generate_pin_6();
        let mut state = self.shared.pin_state.lock().unwrap();
        state.pin = Some(pin.clone());
        state.failed_attempts = 0;
        state.locked_until = None;
        pin
    }

    pub fn build_qr(&self, ips: &[Ipv4Addr]) -> Result<String, String> {
        let pin = {
            let mut state = self.shared.pin_state.lock().unwrap();
            match state.pin.clone() {
                Some(existing) => existing,
                None => {
                    let fresh = generate_pin_6();
                    state.pin = Some(fresh.clone());
                    state.failed_attempts = 0;
                    state.locked_until = None;
                    fresh
                }
            }
        };
        Ok(build_qr_payload(
            ips,
            self.local_port,
            &self.shared.identity.cert_fp16,
            &pin,
        ))
    }

    pub fn connected_peer_ids(&self) -> Vec<String> {
        self.shared
            .sessions
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect()
    }

    pub async fn connect(
        &self,
        ips: &[Ipv4Addr],
        port: u16,
        expected_fp16: Option<&str>,
    ) -> Result<PeerHelloInfo, String> {
        let tcp = happy_eyeballs_connect(ips, port, CONNECT_TIMEOUT).await?;
        let server_name =
            ServerName::try_from(DUMMY_SERVER_NAME).map_err(|_| "内部服务器名无效".to_string())?;

        let handshake = async {
            let mut tls = TlsStream::Client(
                self.connector
                    .connect(server_name, tcp)
                    .await
                    .map_err(|err| format!("客户端 mTLS 1.3 握手失败：{err}"))?,
            );
            let peer_cert_sha256 = extract_peer_cert_sha256(&tls)?;

            if let Some(expected) = expected_fp16 {
                let expected_clean = expected.trim().to_ascii_lowercase();
                if expected_clean.len() != 16
                    || !constant_time_eq(
                        peer_cert_sha256[..16].as_bytes(),
                        expected_clean.as_bytes(),
                    )
                {
                    return Err("对端证书指纹与预期不匹配，已拒绝连接".to_string());
                }
            }

            let (local_hello, local_nonce) = self.shared.build_hello();
            write_frame(&mut tls, &Frame::Hello(local_hello)).await?;
            let peer_hello = match read_frame(&mut tls).await? {
                Frame::Hello(h) => h,
                _ => return Err("首帧必须为 HELLO".to_string()),
            };
            let peer_nonce = validate_hello(&peer_hello)?;
            let trusted = self
                .shared
                .check_peer_trust_or_reject(&peer_hello.device_id, &peer_cert_sha256)?;

            // Confirm the remote peer also accepted HELLO/trust (eliminates post-HELLO race).
            let probe = now_ms().max(0) as u64 ^ u64::from_be_bytes(local_nonce[0..8].try_into().unwrap());
            write_frame(&mut tls, &Frame::Ping(probe)).await?;
            match read_frame(&mut tls).await? {
                Frame::Pong(echo) if echo == probe => {}
                Frame::PairAck(ack) if !ack.paired => {
                    return Err(ack
                        .error
                        .unwrap_or_else(|| "对端拒绝建立连接".to_string()));
                }
                _ => return Err("握手确认失败，对端未正确响应".to_string()),
            }

            let sas_6 = derive_sas_6(
                &self.shared.identity.cert_sha256,
                &peer_cert_sha256,
                &local_nonce,
                &peer_nonce,
            );
            let peer_info = PeerHelloInfo {
                device_id: peer_hello.device_id,
                name: peer_hello.name,
                platform: peer_hello.platform,
                cert_fp16: peer_cert_sha256[..16].to_string(),
                cert_sha256: peer_cert_sha256,
                sas_6,
                caps: peer_hello.caps,
                trusted,
            };
            Ok((tls, peer_info))
        };

        let (tls, peer_info) = tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake)
            .await
            .map_err(|_| "LAN v2 握手超时".to_string())??;

        let (reader, writer) = tokio::io::split(tls);
        let (sess_sd_tx, sess_sd_rx) = watch::channel(*self.shutdown_tx.borrow());
        let session = Arc::new(PeerSession {
            conn_id: None,
            peer_info: peer_info.clone(),
            writer: Arc::new(AsyncMutex::new(writer)),
            shutdown_tx: sess_sd_tx,
            pair_ack_tx: Mutex::new(None),
            offer_resp_tx: Mutex::new(HashMap::new()),
            file_ack_tx: Mutex::new(HashMap::new()),
            speedtest: Mutex::new(None),
            ping_sent: Mutex::new(None),
            task: Mutex::new(None),
        });
        self.shared.register_session(Arc::clone(&session));
        let shared_loop = Arc::clone(&self.shared);
        let session_loop = Arc::clone(&session);
        let handle = tokio::spawn(async move {
            handle_session_loop(shared_loop, session_loop, reader, sess_sd_rx).await;
        });
        *session.task.lock().unwrap() = Some(handle);

        Ok(peer_info)
    }

    pub async fn connect_and_pair_pin(
        &self,
        ips: &[Ipv4Addr],
        port: u16,
        expected_fp16: Option<&str>,
        pin: &str,
    ) -> Result<PeerHelloInfo, String> {
        if !is_valid_pin(pin) {
            return Err("配对码必须为 6 位数字".to_string());
        }
        let mut peer_info = self.connect(ips, port, expected_fp16).await?;
        let was_trusted = peer_info.trusted;
        let session = match self.get_session(&peer_info.device_id) {
            Ok(s) => s,
            Err(err) => {
                if !was_trusted {
                    self.disconnect_peer(&peer_info.device_id).await;
                }
                return Err(err);
            }
        };
        let (tx, rx) = oneshot::channel();
        *session.pair_ack_tx.lock().unwrap() = Some(tx);

        if let Err(err) = session
            .send_frame(&Frame::PairReq(PairReqPayload {
                pin: Some(pin.to_string()),
                sas_confirmed: None,
            }))
            .await
        {
            session.pair_ack_tx.lock().unwrap().take();
            if !was_trusted {
                self.disconnect_peer(&peer_info.device_id).await;
            }
            return Err(err);
        }

        let ack = match tokio::time::timeout(HANDSHAKE_TIMEOUT, rx).await {
            Ok(Ok(a)) => a,
            Ok(Err(_)) => {
                if !was_trusted {
                    self.disconnect_peer(&peer_info.device_id).await;
                }
                return Err("配对通道已关闭".to_string());
            }
            Err(_) => {
                session.pair_ack_tx.lock().unwrap().take();
                if !was_trusted {
                    self.disconnect_peer(&peer_info.device_id).await;
                }
                return Err("等待配对确认超时".to_string());
            }
        };
        if !ack.paired {
            if !was_trusted {
                self.disconnect_peer(&peer_info.device_id).await;
            }
            return Err(ack.error.unwrap_or_else(|| "配对失败".to_string()));
        }

        let hello = HelloPayload {
            v: PROTOCOL_VERSION,
            device_id: peer_info.device_id.clone(),
            name: peer_info.name.clone(),
            platform: peer_info.platform.clone(),
            hello_nonce_hex: String::new(),
            caps: peer_info.caps.clone(),
        };
        if let Err(err) = self
            .shared
            .record_trusted_peer(&hello, &peer_info.cert_sha256)
        {
            if !was_trusted {
                self.disconnect_peer(&peer_info.device_id).await;
            }
            return Err(err);
        }
        peer_info.trusted = true;
        Ok(peer_info)
    }

    pub async fn connect_qr(&self, raw_qr: &str) -> Result<PeerHelloInfo, String> {
        let target = parse_qr_payload(raw_qr)?;
        self.connect_and_pair_pin(
            &target.ips,
            target.port,
            Some(&target.cert_fp16),
            &target.pin,
        )
        .await
    }

    pub async fn pair_with_sas(&self, device_id: &str) -> Result<String, String> {
        let session = self.get_session(device_id)?;
        let (tx, rx) = oneshot::channel();
        *session.pair_ack_tx.lock().unwrap() = Some(tx);
        if let Err(err) = session
            .send_frame(&Frame::PairReq(PairReqPayload {
                pin: None,
                sas_confirmed: Some(true),
            }))
            .await
        {
            session.pair_ack_tx.lock().unwrap().take();
            return Err(err);
        }

        let ack = tokio::time::timeout(Duration::from_secs(30), rx)
            .await
            .map_err(|_| "等待对端确认安全核验码超时".to_string())?
            .map_err(|_| "配对通道已关闭".to_string())?;
        if !ack.paired {
            return Err(ack.error.unwrap_or_else(|| "核验码配对被拒绝".to_string()));
        }

        let hello = HelloPayload {
            v: PROTOCOL_VERSION,
            device_id: session.peer_info.device_id.clone(),
            name: session.peer_info.name.clone(),
            platform: session.peer_info.platform.clone(),
            hello_nonce_hex: String::new(),
            caps: session.peer_info.caps.clone(),
        };
        self.shared
            .record_trusted_peer(&hello, &session.peer_info.cert_sha256)?;
        Ok(session.peer_info.sas_6.clone())
    }

    pub async fn send_paths(&self, device_id: &str, paths: &[PathBuf]) -> Result<String, String> {
        let transfer_id = Uuid::new_v4().to_string();
        self.send_paths_with_id(device_id, paths, transfer_id).await
    }

    pub async fn send_paths_with_id(
        &self,
        device_id: &str,
        paths: &[PathBuf],
        transfer_id: String,
    ) -> Result<String, String> {
        let session = self.get_session(device_id)?;
        let paths_owned = paths.to_vec();
        let (root_name, items) =
            tokio::task::spawn_blocking(move || collect_transfer_entries(&paths_owned))
                .await
                .map_err(|_| "扫描待发送文件线程异常退出".to_string())??;
        let total_bytes: u64 = items
            .iter()
            .filter(|i| !i.entry.is_dir)
            .map(|i| i.entry.size)
            .sum();
        let block_size = self.shared.config.block_size;

        let _sleep_guard = SleepGuard::acquire();
        let (transfer, mut cancel_rx) = ActiveTransfer::new(device_id.to_string());
        let file_ids: Vec<u32> = items
            .iter()
            .filter(|i| !i.entry.is_dir)
            .map(|i| i.entry.file_id)
            .collect();
        *transfer.file_ids.lock().unwrap() = file_ids.clone();
        self.shared
            .active_transfers
            .lock()
            .unwrap()
            .insert(transfer_id.clone(), transfer.clone());

        let result = self
            .run_send_transfer(
                &session,
                &transfer_id,
                &root_name,
                &items,
                total_bytes,
                block_size,
                &transfer.cancel_flag,
                &mut cancel_rx,
            )
            .await;

        self.shared
            .active_transfers
            .lock()
            .unwrap()
            .remove(&transfer_id);
        if result.is_ok() {
            let shared_rm = Arc::clone(&self.shared);
            let send_key = format!("{SEND_LEDGER_PREFIX}{transfer_id}");
            let _ = tokio::task::spawn_blocking(move || {
                let mut ledger = shared_rm.resume_ledger.lock().unwrap();
                for fid in file_ids {
                    let _ = ledger.remove_entry(&send_key, fid);
                }
            })
            .await;
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_send_transfer(
        &self,
        session: &Arc<PeerSession>,
        transfer_id: &str,
        root_name: &str,
        items: &[SendFileItem],
        total_bytes: u64,
        block_size: u64,
        cancel_flag: &Arc<AtomicBool>,
        cancel_rx: &mut watch::Receiver<Option<CancelReason>>,
    ) -> Result<String, String> {
        let (resp_tx, resp_rx) = oneshot::channel();
        session
            .offer_resp_tx
            .lock()
            .unwrap()
            .insert(transfer_id.to_string(), resp_tx);

        let offer = TransferOfferPayload {
            transfer_id: transfer_id.to_string(),
            root_name: root_name.to_string(),
            total_bytes,
            block_size,
            entries: items.iter().map(|i| i.entry.clone()).collect(),
        };
        if let Err(err) = session.send_frame(&Frame::TransferOffer(offer)).await {
            session.offer_resp_tx.lock().unwrap().remove(transfer_id);
            return Err(err);
        }

        let accept = tokio::select! {
            reason = wait_for_cancel(cancel_rx) => {
                session.offer_resp_tx.lock().unwrap().remove(transfer_id);
                return Err(cancel_message(reason));
            }
            resp = resp_rx => {
                match resp.map_err(|_| "等待对端接收响应时连接中断".to_string())? {
                    OfferResponse::Accept(a) => a,
                    OfferResponse::Reject(r) => {
                        return Err(format!("对端拒绝接收：{}", r.message));
                    }
                }
            }
        };

        let resume_map: HashMap<u32, u64> = accept
            .accepted
            .into_iter()
            .map(|a| (a.file_id, a.resume_offset))
            .collect();

        let started_at = Instant::now();
        let mut last_emit = started_at;
        let mut bytes_done: u64 = 0;
        for item in items.iter().filter(|i| !i.entry.is_dir) {
            let resume = resume_map.get(&item.entry.file_id).copied().unwrap_or(0);
            bytes_done = bytes_done.saturating_add(resume.min(item.entry.size));
        }

        self.shared.emit_progress(TransferProgress {
            transfer_id: transfer_id.to_string(),
            file_name: root_name.to_string(),
            direction: "send".to_string(),
            bytes_done,
            total_bytes,
            speed_bps: 0,
            eta_secs: 0,
            status: "transferring".to_string(),
            error: None,
            saved_path: None,
        });

        enum SenderChunk {
            Data { offset: u64, data: Vec<u8> },
            BlockHash { block_index: u32, sha256: [u8; 32] },
            Done {
                merkle_root_sha256: String,
                whole_sha256: Option<String>,
            },
        }

        let send_key = format!("{SEND_LEDGER_PREFIX}{transfer_id}");

        for item in items.iter().filter(|i| !i.entry.is_dir) {
            if let Some(reason) = *cancel_rx.borrow() {
                self.emit_terminal_send(transfer_id, root_name, bytes_done, total_bytes, reason);
                return Err(cancel_message(reason));
            }

            let file_id = item.entry.file_id;
            let file_size = item.entry.size;
            let resume_offset = resume_map.get(&file_id).copied().unwrap_or(0);
            if resume_offset > file_size {
                return Err("对端返回的续传偏移超出源文件大小".to_string());
            }
            if resume_offset > 0 && resume_offset % block_size != 0 {
                return Err("对端返回的续传偏移未对齐到校验块边界".to_string());
            }

            let (ack_tx, ack_rx) = oneshot::channel();
            session.file_ack_tx.lock().unwrap().insert(file_id, ack_tx);

            // Offload prefix hashing, file reads, and sender checkpoint writes to a blocking
            // thread feeding a bounded 4-slot channel (max 1 MiB in-flight).
            let (chunk_tx, mut chunk_rx) =
                mpsc::channel::<Result<SenderChunk, String>>(DATA_CHANNEL_CAPACITY);
            let shared_prod = Arc::clone(&self.shared);
            let abs_path = item.abs_path.clone();
            let rel_path = item.entry.rel_path.clone();
            let send_key_prod = send_key.clone();
            let cancel_flag_prod = Arc::clone(cancel_flag);
            let producer = tokio::task::spawn_blocking(move || {
                let resume_blocks = (resume_offset / block_size) as usize;
                let mut block_hashes: Vec<[u8; 32]> = if resume_blocks == 0 {
                    Vec::new()
                } else {
                    let cached = {
                        let ledger = shared_prod.resume_ledger.lock().unwrap();
                        ledger
                            .get_entry(&send_key_prod, file_id)
                            .filter(|e| {
                                e.expected_size == file_size
                                    && e.rel_path == rel_path
                                    && e.block_hashes.len() >= resume_blocks
                            })
                            .map(|e| e.block_hashes[..resume_blocks].to_vec())
                    };
                    match cached {
                        Some(hashes) => {
                            #[cfg(test)]
                            shared_prod
                                .sender_resume_cache_hits
                                .fetch_add(1, Ordering::SeqCst);
                            hashes
                        }
                        None => match hash_file_prefix_blocks(&abs_path, block_size, resume_blocks)
                        {
                            Ok(hashes) => hashes,
                            Err(err) => {
                                let _ = chunk_tx.blocking_send(Err(err));
                                return;
                            }
                        },
                    }
                };

                let mut whole_hasher = (resume_offset == 0).then(Sha256::new);
                let mut block_hasher = Sha256::new();
                let mut block_bytes = 0u64;
                let mut offset = resume_offset;

                if resume_offset < file_size {
                    let mut f = match File::open(to_windows_extended_path(&abs_path)) {
                        Ok(f) => f,
                        Err(err) => {
                            let _ = chunk_tx.blocking_send(Err(format!(
                                "打开待发送文件失败 ({}): {err}",
                                abs_path.display()
                            )));
                            return;
                        }
                    };
                    if resume_offset > 0 {
                        if let Err(err) = f.seek(SeekFrom::Start(resume_offset)) {
                            let _ = chunk_tx
                                .blocking_send(Err(format!("定位续传偏移失败：{err}")));
                            return;
                        }
                    }

                    let mut read_buf = vec![0u8; MAX_DATA_CHUNK_BYTES];
                    while offset < file_size {
                        if cancel_flag_prod.load(Ordering::Relaxed) {
                            return;
                        }
                        let block_rem = block_size - block_bytes;
                        let file_rem = file_size - offset;
                        let take =
                            (read_buf.len() as u64).min(block_rem).min(file_rem) as usize;
                        let n = match f.read(&mut read_buf[..take]) {
                            Ok(n) => n,
                            Err(err) => {
                                let _ = chunk_tx
                                    .blocking_send(Err(format!("读取待发送文件失败：{err}")));
                                return;
                            }
                        };
                        if n == 0 {
                            let _ = chunk_tx
                                .blocking_send(Err("源文件读取提前结束".to_string()));
                            return;
                        }

                        let chunk = &read_buf[..n];
                        block_hasher.update(chunk);
                        block_bytes += n as u64;
                        if let Some(ref mut wh) = whole_hasher {
                            wh.update(chunk);
                        }

                        if chunk_tx
                            .blocking_send(Ok(SenderChunk::Data {
                                offset,
                                data: chunk.to_vec(),
                            }))
                            .is_err()
                        {
                            return;
                        }
                        offset += n as u64;

                        if block_bytes == block_size {
                            let block_index = block_hashes.len() as u32;
                            let digest: [u8; 32] =
                                std::mem::take(&mut block_hasher).finalize().into();
                            block_bytes = 0;
                            block_hashes.push(digest);

                            let _ = shared_prod.resume_ledger.lock().unwrap().record_checkpoint(
                                ResumeEntry {
                                    transfer_id: send_key_prod.clone(),
                                    file_id,
                                    rel_path: rel_path.clone(),
                                    part_path: abs_path.clone(),
                                    expected_size: file_size,
                                    verified_bytes: (block_index as u64 + 1) * block_size,
                                    block_hashes: block_hashes.clone(),
                                    updated_at_ms: now_ms(),
                                },
                            );

                            if chunk_tx
                                .blocking_send(Ok(SenderChunk::BlockHash {
                                    block_index,
                                    sha256: digest,
                                }))
                                .is_err()
                            {
                                return;
                            }
                        }
                    }
                }

                if block_bytes > 0 || block_hashes.is_empty() {
                    let tail_hash: [u8; 32] = std::mem::take(&mut block_hasher).finalize().into();
                    block_hashes.push(tail_hash);
                }
                let merkle_root_sha256 = compute_merkle_root(&block_hashes);
                let whole_sha256 = whole_hasher.map(|wh| hex::encode(wh.finalize()));
                let _ = chunk_tx.blocking_send(Ok(SenderChunk::Done {
                    merkle_root_sha256,
                    whole_sha256,
                }));
            });

            let end_payload = loop {
                // Check cancellation strictly BETWEEN complete <= 256 KiB frames so no frame
                // is ever truncated mid-write on the persistent TLS stream.
                let cancelled_now = *cancel_rx.borrow();
                if let Some(reason) = cancelled_now {
                    cancel_flag.store(true, Ordering::SeqCst);
                    drop(chunk_rx);
                    let _ = producer.await;
                    session.file_ack_tx.lock().unwrap().remove(&file_id);
                    self.emit_terminal_send(
                        transfer_id,
                        root_name,
                        bytes_done,
                        total_bytes,
                        reason,
                    );
                    return Err(cancel_message(reason));
                }

                let next = tokio::select! {
                    reason = wait_for_cancel(cancel_rx) => {
                        cancel_flag.store(true, Ordering::SeqCst);
                        drop(chunk_rx);
                        let _ = producer.await;
                        session.file_ack_tx.lock().unwrap().remove(&file_id);
                        self.emit_terminal_send(
                            transfer_id,
                            root_name,
                            bytes_done,
                            total_bytes,
                            reason,
                        );
                        return Err(cancel_message(reason));
                    }
                    item = chunk_rx.recv() => item,
                };

                match next {
                    Some(Ok(SenderChunk::Data { offset, data })) => {
                        let chunk_len = data.len() as u64;
                        let frame = Frame::FileData {
                            file_id,
                            offset,
                            data,
                        };
                        if let Err(err) = session.send_frame(&frame).await {
                            cancel_flag.store(true, Ordering::SeqCst);
                            drop(chunk_rx);
                            let _ = producer.await;
                            session.file_ack_tx.lock().unwrap().remove(&file_id);
                            return Err(err);
                        }
                        bytes_done = bytes_done.saturating_add(chunk_len);

                        if let Some(delay) = self.shared.chunk_delay {
                            tokio::time::sleep(delay).await;
                        }

                        if last_emit.elapsed() >= PROGRESS_INTERVAL {
                            let (speed_bps, eta_secs) =
                                compute_speed_and_eta(bytes_done, total_bytes, started_at);
                            last_emit = Instant::now();
                            self.shared.emit_progress(TransferProgress {
                                transfer_id: transfer_id.to_string(),
                                file_name: root_name.to_string(),
                                direction: "send".to_string(),
                                bytes_done,
                                total_bytes,
                                speed_bps,
                                eta_secs,
                                status: "transferring".to_string(),
                                error: None,
                                saved_path: None,
                            });
                        }
                    }
                    Some(Ok(SenderChunk::BlockHash {
                        block_index,
                        sha256,
                    })) => {
                        if let Err(err) = session
                            .send_frame(&Frame::BlockHash {
                                file_id,
                                block_index,
                                sha256,
                            })
                            .await
                        {
                            cancel_flag.store(true, Ordering::SeqCst);
                            drop(chunk_rx);
                            let _ = producer.await;
                            session.file_ack_tx.lock().unwrap().remove(&file_id);
                            return Err(err);
                        }
                    }
                    Some(Ok(SenderChunk::Done {
                        merkle_root_sha256,
                        whole_sha256,
                    })) => {
                        break FileEndPayload {
                            file_id,
                            merkle_root_sha256,
                            whole_sha256,
                        };
                    }
                    Some(Err(err)) => {
                        cancel_flag.store(true, Ordering::SeqCst);
                        drop(chunk_rx);
                        let _ = producer.await;
                        session.file_ack_tx.lock().unwrap().remove(&file_id);
                        return Err(err);
                    }
                    None => {
                        let _ = producer.await;
                        session.file_ack_tx.lock().unwrap().remove(&file_id);
                        return Err("读取源文件线程意外退出".to_string());
                    }
                }
            };

            let _ = producer.await;
            if let Err(err) = session.send_frame(&Frame::FileEnd(end_payload)).await {
                session.file_ack_tx.lock().unwrap().remove(&file_id);
                return Err(err);
            }

            let ack = tokio::select! {
                reason = wait_for_cancel(cancel_rx) => {
                    session.file_ack_tx.lock().unwrap().remove(&file_id);
                    self.emit_terminal_send(transfer_id, root_name, bytes_done, total_bytes, reason);
                    return Err(cancel_message(reason));
                }
                res = ack_rx => res.map_err(|_| "等待文件校验回执时连接中断".to_string())?,
            };
            if !ack.verified {
                return Err(format!(
                    "对端文件校验失败（{}）：{}",
                    item.entry.rel_path,
                    ack.error.unwrap_or_else(|| "未知错误".to_string())
                ));
            }
        }

        let (speed_bps, _) = compute_speed_and_eta(bytes_done, total_bytes, started_at);
        self.shared.emit_progress(TransferProgress {
            transfer_id: transfer_id.to_string(),
            file_name: root_name.to_string(),
            direction: "send".to_string(),
            bytes_done: total_bytes,
            total_bytes,
            speed_bps,
            eta_secs: 0,
            status: "completed".to_string(),
            error: None,
            saved_path: None,
        });
        Ok(transfer_id.to_string())
    }

    fn emit_terminal_send(
        &self,
        transfer_id: &str,
        root_name: &str,
        bytes_done: u64,
        total_bytes: u64,
        reason: CancelReason,
    ) {
        let status = match reason {
            CancelReason::Paused => "paused",
            CancelReason::Cancelled => "cancelled",
        };
        self.shared.emit_progress(TransferProgress {
            transfer_id: transfer_id.to_string(),
            file_name: root_name.to_string(),
            direction: "send".to_string(),
            bytes_done,
            total_bytes,
            speed_bps: 0,
            eta_secs: 0,
            status: status.to_string(),
            error: None,
            saved_path: None,
        });
    }

    pub async fn send_clipboard(&self, device_id: &str, text: &str) -> Result<(), String> {
        if text.len() > MAX_CLIPBOARD_BYTES {
            return Err(format!(
                "剪切板内容超过上限（{} > {MAX_CLIPBOARD_BYTES} 字节）",
                text.len()
            ));
        }
        let session = self.get_session(device_id)?;
        session
            .send_frame(&Frame::ClipboardSync(ClipboardPayload {
                msg_id: Uuid::new_v4().to_string(),
                text: text.to_string(),
                ts_ms: now_ms(),
            }))
            .await
    }

    pub async fn run_speedtest(&self, device_id: &str, mb: u32) -> Result<SpeedtestResult, String> {
        let target_mb = clamp_speedtest_mb(mb);
        let target_bytes = target_mb as u64 * 1024 * 1024;
        let session = self.get_session(device_id)?;
        let (done_tx, done_rx) = oneshot::channel();
        {
            let mut guard = session.speedtest.lock().unwrap();
            if guard.is_some() {
                return Err("当前设备正在进行测速，请稍后再试".to_string());
            }
            *guard = Some(SpeedtestWaiter {
                target_bytes,
                received_bytes: 0,
                started_at: Instant::now(),
                done_tx: Some(done_tx),
            });
        }

        if let Err(err) = session
            .send_frame(&Frame::SpeedtestReq { mb: target_mb })
            .await
        {
            session.speedtest.lock().unwrap().take();
            return Err(err);
        }

        tokio::time::timeout(Duration::from_secs(30), done_rx)
            .await
            .map_err(|_| {
                session.speedtest.lock().unwrap().take();
                "局域网内存测速超时".to_string()
            })?
            .map_err(|_| "测速通道已关闭".to_string())?
    }

    pub async fn pause_transfer(&self, transfer_id: &str) -> Result<(), String> {
        self.stop_transfer(transfer_id, CancelReason::Paused).await
    }

    pub async fn cancel_transfer(&self, transfer_id: &str) -> Result<(), String> {
        self.stop_transfer(transfer_id, CancelReason::Cancelled)
            .await
    }

    async fn stop_transfer(&self, transfer_id: &str, reason: CancelReason) -> Result<(), String> {
        let active = self
            .shared
            .active_transfers
            .lock()
            .unwrap()
            .get(transfer_id)
            .cloned()
            .ok_or_else(|| format!("未找到活跃传输任务：{transfer_id}"))?;
        active.trigger(reason);

        let (reason_code, message) = match reason {
            CancelReason::Paused => (REASON_PAUSED, "传输已暂停"),
            CancelReason::Cancelled => (REASON_CANCELLED, "传输已取消"),
        };

        let maybe_session = self
            .shared
            .sessions
            .lock()
            .unwrap()
            .get(&active.device_id)
            .cloned();
        if let Some(session) = maybe_session {
            let _ = session
                .send_frame(&Frame::TransferCancel(TransferErrorPayload {
                    transfer_id: transfer_id.to_string(),
                    reason_code: reason_code.to_string(),
                    message: message.to_string(),
                }))
                .await;
        }

        if reason == CancelReason::Cancelled {
            // Only remove sender checkpoints immediately here. Receive-side .liuxia.part
            // files and checkpoints are removed by `abort_active_receive` after the
            // blocking writer drops the Windows file handle (avoiding sharing violations).
            let file_ids: Vec<u32> = active.file_ids.lock().unwrap().clone();
            let send_key = format!("{SEND_LEDGER_PREFIX}{transfer_id}");
            let shared_rm = Arc::clone(&self.shared);
            let _ = tokio::task::spawn_blocking(move || {
                let mut ledger = shared_rm.resume_ledger.lock().unwrap();
                for fid in file_ids {
                    let _ = ledger.remove_entry(&send_key, fid);
                }
            })
            .await;
        }
        Ok(())
    }

    pub async fn disconnect_peer(&self, device_id: &str) {
        let session = self.shared.sessions.lock().unwrap().remove(device_id);
        if let Some(s) = session {
            s.fail_all_waiters("已主动断开连接");
            s.request_shutdown();
            let task = s.task.lock().unwrap().take().or_else(|| {
                s.conn_id
                    .and_then(|id| self.shared.inbound_tasks.lock().unwrap().remove(&id))
            });
            if let Some(h) = task {
                let _ = tokio::time::timeout(Duration::from_millis(2000), h).await;
            }
            self.shared
                .emit_peer_state(&s.peer_info.device_id, &s.peer_info.name, false, None);
        }
    }

    pub async fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        let active: Vec<ActiveTransfer> = self
            .shared
            .active_transfers
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect();
        for t in active {
            t.trigger(CancelReason::Paused);
        }

        let accept = self.accept_task.lock().unwrap().take();
        if let Some(h) = accept {
            let _ = tokio::time::timeout(Duration::from_millis(1000), h).await;
        }

        let sessions: Vec<Arc<PeerSession>> = self
            .shared
            .sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, s)| s)
            .collect();
        for s in sessions {
            s.fail_all_waiters("节点已关闭");
            s.request_shutdown();
            let task = s.task.lock().unwrap().take().or_else(|| {
                s.conn_id
                    .and_then(|id| self.shared.inbound_tasks.lock().unwrap().remove(&id))
            });
            if let Some(h) = task {
                let _ = tokio::time::timeout(Duration::from_millis(2000), h).await;
            }
        }

        // Wait for any remaining inbound handshake/session tasks so SleepGuard and
        // SsdPartWriter handles are fully dropped before shutdown() returns.
        let remaining: Vec<JoinHandle<()>> = self
            .shared
            .inbound_tasks
            .lock()
            .unwrap()
            .drain()
            .map(|(_, h)| h)
            .collect();
        for h in remaining {
            let _ = tokio::time::timeout(Duration::from_millis(2000), h).await;
        }
    }

    fn get_session(&self, device_id: &str) -> Result<Arc<PeerSession>, String> {
        self.shared
            .sessions
            .lock()
            .unwrap()
            .get(device_id)
            .cloned()
            .ok_or_else(|| format!("设备当前未连接：{device_id}"))
    }
}

fn cancel_message(reason: CancelReason) -> String {
    match reason {
        CancelReason::Paused => "传输已暂停".to_string(),
        CancelReason::Cancelled => "传输已取消".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::trust::load_or_create_identity;
    use crate::storage::resume_ledger::ResumeLedger;
    use crate::storage::ssd_writer::PART_SUFFIX;
    use sha2::{Digest, Sha256};
    use std::fs::{self, OpenOptions};
    use std::path::Path;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, UNIX_EPOCH};
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("liuxia-lan2-{label}-{}", Uuid::new_v4()));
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

    fn sha256_file_hex(path: &Path) -> String {
        let bytes = fs::read(path).expect("read file");
        hex::encode(Sha256::digest(&bytes))
    }

    fn make_pattern_bytes(len: usize, seed: u8) -> Vec<u8> {
        (0..len)
            .map(|i| ((i as u64).wrapping_mul(131).wrapping_add(seed as u64) & 0xFF) as u8)
            .collect()
    }

    fn set_mtime_ms(path: &Path, ms: u64) {
        let f = OpenOptions::new().write(true).open(path).expect("open file");
        f.set_modified(UNIX_EPOCH + Duration::from_millis(ms))
            .expect("set mtime");
    }

    fn read_mtime_ms(path: &Path) -> u64 {
        fs::metadata(path)
            .expect("stat file")
            .modified()
            .expect("modified time")
            .duration_since(UNIX_EPOCH)
            .expect("epoch duration")
            .as_millis() as u64
    }

    fn has_any_part_file(dir: &Path) -> bool {
        let mut stack = vec![dir.to_path_buf()];
        while let Some(cur) = stack.pop() {
            let Ok(rd) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in rd.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.ends_with(PART_SUFFIX))
                    .unwrap_or(false)
                {
                    return true;
                }
            }
        }
        false
    }

    fn dir_total_bytes(dir: &Path) -> u64 {
        let mut total = 0u64;
        let mut stack = vec![dir.to_path_buf()];
        while let Some(cur) = stack.pop() {
            let Ok(rd) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in rd.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if let Ok(meta) = fs::metadata(&path) {
                    total += meta.len();
                }
            }
        }
        total
    }

    fn make_node_config(name: &str, root: &Path, block_size: u64) -> (PathBuf, PathBuf, LanV2Config) {
        let data_dir = root.join("data");
        let save_dir = root.join("save");
        fs::create_dir_all(&data_dir).expect("create data dir");
        fs::create_dir_all(&save_dir).expect("create save dir");
        let mut cfg = LanV2Config::new(name, save_dir.clone(), data_dir.clone());
        cfg.bind_port = 0;
        cfg.block_size = block_size;
        (data_dir, save_dir, cfg)
    }

    fn auto_accept_callbacks() -> LanV2Callbacks {
        LanV2Callbacks {
            on_incoming_offer: Some(Arc::new(|_event, tx| {
                let _ = tx.send(true);
            })),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn test_frame_codec_roundtrip_and_oversized_guard() {
        let frames = vec![
            Frame::Hello(HelloPayload {
                v: 2,
                device_id: "dev-a".to_string(),
                name: "台式机".to_string(),
                platform: "windows".to_string(),
                hello_nonce_hex: "11".repeat(32),
                caps: vec!["folder".to_string(), "resume64m".to_string()],
            }),
            Frame::PairReq(PairReqPayload {
                pin: Some("123456".to_string()),
                sas_confirmed: None,
            }),
            Frame::PairAck(PairAckPayload {
                paired: true,
                sas: Some("654321".to_string()),
                error: None,
            }),
            Frame::TransferOffer(TransferOfferPayload {
                transfer_id: "tx-1".to_string(),
                root_name: "album".to_string(),
                total_bytes: 1024,
                block_size: DEFAULT_BLOCK_SIZE,
                entries: vec![
                    TransferEntry {
                        file_id: 1,
                        rel_path: "album/sub".to_string(),
                        size: 0,
                        mtime_ms: 1_767_000_000_000,
                        is_dir: true,
                    },
                    TransferEntry {
                        file_id: 2,
                        rel_path: "album/sub/photo.bin".to_string(),
                        size: 1024,
                        mtime_ms: 1_767_000_000_123,
                        is_dir: false,
                    },
                ],
            }),
            Frame::TransferAccept(TransferAcceptPayload {
                transfer_id: "tx-1".to_string(),
                accepted: vec![AcceptedEntry {
                    file_id: 2,
                    resume_offset: DEFAULT_BLOCK_SIZE,
                }],
            }),
            Frame::TransferReject(TransferErrorPayload {
                transfer_id: "tx-1".to_string(),
                reason_code: "REJECTED".to_string(),
                message: "用户已拒绝接收".to_string(),
            }),
            Frame::TransferCancel(TransferErrorPayload {
                transfer_id: "tx-1".to_string(),
                reason_code: "CANCELLED".to_string(),
                message: "发送端已取消".to_string(),
            }),
            Frame::FileData {
                file_id: 42,
                offset: 123_456_789,
                data: vec![0xA5u8; 4096],
            },
            Frame::BlockHash {
                file_id: 7,
                block_index: 3,
                sha256: [0x5Au8; 32],
            },
            Frame::FileEnd(FileEndPayload {
                file_id: 42,
                merkle_root_sha256: "ab".repeat(32),
                whole_sha256: Some("cd".repeat(32)),
            }),
            Frame::FileAck(FileAckPayload {
                file_id: 42,
                verified: true,
                saved_rel_path: "album/sub/photo.bin".to_string(),
                error: None,
            }),
            Frame::ClipboardSync(ClipboardPayload {
                msg_id: "msg-1".to_string(),
                text: "你好，流匣！".to_string(),
                ts_ms: 1_767_000_000_999,
            }),
            Frame::Ping(0x0102_0304_0506_0708),
            Frame::Pong(0x0807_0605_0403_0201),
            Frame::SpeedtestReq { mb: 64 },
            Frame::SpeedtestData(vec![0x33u8; 16 * 1024]),
        ];

        let mut wire = Vec::new();
        for frame in &frames {
            write_frame(&mut wire, frame).await.expect("write frame");
        }
        let mut cursor = std::io::Cursor::new(wire);
        for expected in &frames {
            let decoded = read_frame(&mut cursor).await.expect("read frame");
            assert_eq!(&decoded, expected);
        }

        // Control frame > 1 MiB rejected before allocating payload bytes.
        let mut oversized_ctrl = Vec::new();
        oversized_ctrl.push(0x01);
        oversized_ctrl.extend_from_slice(&((MAX_CONTROL_FRAME_BYTES as u32) + 1).to_be_bytes());
        let mut ctrl_cursor = std::io::Cursor::new(oversized_ctrl);
        assert!(read_frame(&mut ctrl_cursor).await.is_err());

        // FILE_DATA frame > 256 KiB + 64 B rejected before allocating payload bytes.
        let mut oversized_data = Vec::new();
        oversized_data.push(0x20);
        oversized_data.extend_from_slice(&((MAX_DATA_CHUNK_BYTES as u32) + 65).to_be_bytes());
        let mut data_cursor = std::io::Cursor::new(oversized_data);
        assert!(read_frame(&mut data_cursor).await.is_err());

        // SPEEDTEST_DATA frame > 256 KiB + 64 B rejected before allocating payload bytes.
        let mut oversized_st = Vec::new();
        oversized_st.push(0x51);
        oversized_st.extend_from_slice(&((MAX_DATA_CHUNK_BYTES as u32) + 65).to_be_bytes());
        let mut st_cursor = std::io::Cursor::new(oversized_st);
        assert!(read_frame(&mut st_cursor).await.is_err());
    }

    #[test]
    fn test_qr_payload_roundtrip() {
        let ips = vec![
            Ipv4Addr::new(192, 168, 31, 102),
            Ipv4Addr::new(10, 0, 0, 8),
        ];
        let payload = build_qr_payload(&ips, 45881, "A1B2C3D4E5F60718", "042891");
        assert_eq!(
            payload,
            "liuxia://lan2?ips=192.168.31.102,10.0.0.8&port=45881&fp=a1b2c3d4e5f60718&pin=042891"
        );

        let parsed = parse_qr_payload(&payload).expect("parse valid qr");
        assert_eq!(parsed.ips, ips);
        assert_eq!(parsed.port, 45881);
        assert_eq!(parsed.cert_fp16, "a1b2c3d4e5f60718");
        assert_eq!(parsed.pin, "042891");

        assert!(parse_qr_payload("http://192.168.31.102:45881").is_err());
        assert!(parse_qr_payload("liuxia://lan2?ips=bad&port=45881&fp=a1b2c3d4e5f60718&pin=042891").is_err());
        assert!(parse_qr_payload("liuxia://lan2?ips=192.168.31.102&port=0&fp=a1b2c3d4e5f60718&pin=042891").is_err());
        assert!(parse_qr_payload("liuxia://lan2?ips=192.168.31.102&port=45881&fp=short&pin=042891").is_err());
        assert!(parse_qr_payload("liuxia://lan2?ips=192.168.31.102&port=45881&fp=a1b2c3d4e5f60718&pin=12ab").is_err());
    }

    #[tokio::test]
    async fn test_mtls13_tofu_pairing_and_fingerprint_mismatch_rejection() {
        let root_a = TempDirGuard::new("pair-a");
        let root_b = TempDirGuard::new("pair-b");
        let root_rogue = TempDirGuard::new("pair-rogue");

        let (data_a, _, mut cfg_a) = make_node_config("主机A", root_a.path(), DEFAULT_BLOCK_SIZE);
        let (data_b, _, cfg_b) = make_node_config("主机B", root_b.path(), DEFAULT_BLOCK_SIZE);
        let (data_rogue, _, cfg_rogue) =
            make_node_config("伪造节点", root_rogue.path(), DEFAULT_BLOCK_SIZE);

        cfg_a.pairing_pin = Some("839920".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let mut id_rogue = load_or_create_identity(&data_rogue).expect("id rogue");
        // Rogue presents a different ECDSA P-256 certificate while spoofing B's device_id.
        id_rogue.device_id = id_b.device_id.clone();
        assert_ne!(id_rogue.cert_sha256, id_b.cert_sha256);

        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));
        let trust_rogue = Arc::new(Mutex::new(TrustStore::load_or_default(&data_rogue).0));

        let node_a = LanV2Node::start(
            id_a.clone(),
            Arc::clone(&trust_a),
            cfg_a,
            LanV2Callbacks::default(),
        )
        .await
        .expect("start node a");
        let node_b = LanV2Node::start(
            id_b.clone(),
            Arc::clone(&trust_b),
            cfg_b,
            LanV2Callbacks::default(),
        )
        .await
        .expect("start node b");
        let node_rogue = LanV2Node::start(id_rogue, trust_rogue, cfg_rogue, LanV2Callbacks::default())
            .await
            .expect("start node rogue");

        let loopback = [Ipv4Addr::LOCALHOST];
        let hello_a = node_b
            .connect_and_pair_pin(&loopback, node_a.local_port(), Some(&id_a.cert_fp16), "839920")
            .await
            .expect("pair b -> a with pin");
        assert!(hello_a.trusted);
        assert_eq!(hello_a.device_id, id_a.device_id);
        assert_eq!(hello_a.cert_sha256, id_a.cert_sha256);
        assert!(trust_a
            .lock()
            .unwrap()
            .verify_fingerprint(&id_b.device_id, &id_b.cert_sha256));
        assert!(trust_b
            .lock()
            .unwrap()
            .verify_fingerprint(&id_a.device_id, &id_a.cert_sha256));

        // Reconnect seamlessly without PIN.
        node_b.disconnect_peer(&id_a.device_id).await;
        let reconnect = node_b
            .connect(&loopback, node_a.local_port(), None)
            .await
            .expect("trusted reconnect");
        assert!(reconnect.trusted);
        assert_eq!(reconnect.device_id, id_a.device_id);

        // Rogue identity claiming B's device_id must be rejected on fingerprint mismatch.
        let rogue_res = node_rogue
            .connect(&loopback, node_a.local_port(), None)
            .await;
        assert!(
            rogue_res.is_err(),
            "expected rogue peer to be rejected on fingerprint mismatch"
        );
        let err_msg = rogue_res.unwrap_err();
        assert!(
            err_msg.contains("指纹") || err_msg.contains("拒绝"),
            "unexpected rogue rejection error: {err_msg}"
        );

        node_rogue.shutdown().await;
        node_b.shutdown().await;
        node_a.shutdown().await;
    }

    #[tokio::test]
    async fn test_loopback_nested_folder_transfer_preserves_structure_and_mtime() {
        let _sleep_barrier = crate::storage::ssd_writer::sleep_guard_test_shared_lock();
        let root_src = TempDirGuard::new("folder-src");
        let root_a = TempDirGuard::new("folder-a");
        let root_b = TempDirGuard::new("folder-b");

        let album_dir = root_src.path().join("album");
        let sub_dir = album_dir.join("sub");
        fs::create_dir_all(&sub_dir).expect("create sub dir");

        let photo_path = sub_dir.join("photo.bin");
        let readme_path = album_dir.join("readme.txt");
        let photo_bytes = make_pattern_bytes(600 * 1024 + 37, 0x19);
        let readme_bytes = "流匣嵌套文件夹测试说明\n第二行".as_bytes();
        fs::write(&photo_path, &photo_bytes).expect("write photo");
        fs::write(&readme_path, readme_bytes).expect("write readme");

        let photo_mtime_ms = 1_735_000_123_456u64;
        let readme_mtime_ms = 1_734_500_654_321u64;
        set_mtime_ms(&photo_path, photo_mtime_ms);
        set_mtime_ms(&readme_path, readme_mtime_ms);

        let expected_photo_sha = sha256_file_hex(&photo_path);
        let expected_readme_sha = sha256_file_hex(&readme_path);

        let (data_a, _, cfg_a) = make_node_config("发送端", root_a.path(), 256 * 1024);
        let (data_b, save_b, mut cfg_b) = make_node_config("接收端", root_b.path(), 256 * 1024);
        cfg_b.pairing_pin = Some("112233".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));

        let node_a = LanV2Node::start(
            id_a.clone(),
            trust_a,
            cfg_a,
            LanV2Callbacks::default(),
        )
        .await
        .expect("start sender");
        let node_b = LanV2Node::start(
            id_b.clone(),
            trust_b,
            cfg_b,
            auto_accept_callbacks(),
        )
        .await
        .expect("start receiver");

        node_a
            .connect_and_pair_pin(
                &[Ipv4Addr::LOCALHOST],
                node_b.local_port(),
                Some(&id_b.cert_fp16),
                "112233",
            )
            .await
            .expect("pair sender -> receiver");

        node_a
            .send_paths(&id_b.device_id, &[album_dir])
            .await
            .expect("send nested folder");

        let recv_photo = save_b.join("album").join("sub").join("photo.bin");
        let recv_readme = save_b.join("album").join("readme.txt");
        assert!(recv_photo.exists(), "missing received photo.bin");
        assert!(recv_readme.exists(), "missing received readme.txt");
        assert_eq!(sha256_file_hex(&recv_photo), expected_photo_sha);
        assert_eq!(sha256_file_hex(&recv_readme), expected_readme_sha);
        assert_eq!(read_mtime_ms(&recv_photo), photo_mtime_ms);
        assert_eq!(read_mtime_ms(&recv_readme), readme_mtime_ms);
        assert!(!has_any_part_file(&save_b), "unexpected leftover .liuxia.part");

        node_a.shutdown().await;
        node_b.shutdown().await;
    }

    #[tokio::test]
    async fn test_loopback_interrupted_transfer_resumes_from_block_boundary() {
        let _sleep_barrier = crate::storage::ssd_writer::sleep_guard_test_shared_lock();
        let block_size = 1024 * 1024u64; // 1 MiB test block size
        let root_src = TempDirGuard::new("resume-src");
        let root_a = TempDirGuard::new("resume-a");
        let root_b = TempDirGuard::new("resume-b");

        let src_file = root_src.path().join("big.bin");
        let data = make_pattern_bytes((4 * block_size + 123_456) as usize, 0x77);
        fs::write(&src_file, &data).expect("write source file");
        let expected_sha = sha256_file_hex(&src_file);

        let (data_a, _, cfg_a) = make_node_config("续传发送", root_a.path(), block_size);
        let (data_b, save_b, mut cfg_b) = make_node_config("续传接收", root_b.path(), block_size);
        cfg_b.pairing_pin = Some("445566".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));

        let tx_id = "tx-resume-live".to_string();
        let resume_first_bytes = Arc::new(Mutex::new(None::<u64>));
        let resume_first_cb = Arc::clone(&resume_first_bytes);
        let track_resume = Arc::new(AtomicBool::new(false));
        let track_resume_cb = Arc::clone(&track_resume);
        let tx_id_for_cb = tx_id.clone();
        let cb_a = LanV2Callbacks {
            on_progress: Some(Arc::new(move |p| {
                if track_resume_cb.load(Ordering::SeqCst)
                    && p.transfer_id == tx_id_for_cb
                    && p.direction == "send"
                {
                    let mut slot = resume_first_cb.lock().unwrap();
                    if slot.is_none() {
                        *slot = Some(p.bytes_done);
                    }
                }
            })),
            ..Default::default()
        };

        // Throttle sender chunks slightly so live pause deterministically triggers right
        // after block 0 commits to the receiver's real ResumeLedger.
        let node_a = LanV2Node::start_for_test(
            id_a.clone(),
            trust_a,
            cfg_a,
            cb_a,
            PING_INTERVAL,
            Some(Duration::from_millis(8)),
        )
        .await
        .expect("start sender");
        let node_b = LanV2Node::start_for_test(
            id_b.clone(),
            trust_b,
            cfg_b,
            auto_accept_callbacks(),
            PING_INTERVAL,
            None,
        )
        .await
        .expect("start receiver");

        node_a
            .connect_and_pair_pin(
                &[Ipv4Addr::LOCALHOST],
                node_b.local_port(),
                Some(&id_b.cert_fp16),
                "445566",
            )
            .await
            .expect("pair");

        // Phase 1: Start a REAL live transfer and pause as soon as receiver commits >= 1 block.
        let src_paths = [src_file.clone()];
        let node_a_ref = &node_a;
        let data_b_poll = data_b.clone();
        let tx_poll = tx_id.clone();
        let mut pause_elapsed = Duration::ZERO;
        let send_fut =
            node_a_ref.send_paths_with_id(&id_b.device_id, &src_paths, tx_id.clone());
        let pause_fut = async {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let committed = ResumeLedger::load_or_default(&data_b_poll)
                    .get_entry(&tx_poll, 1)
                    .map(|e| e.verified_bytes)
                    .unwrap_or(0);
                if committed >= block_size {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "timed out waiting for block 0 checkpoint commit"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let t0 = Instant::now();
            node_a_ref
                .pause_transfer(&tx_poll)
                .await
                .expect("pause active transfer");
            pause_elapsed = t0.elapsed();
        };
        let (pause_send_res, _) = tokio::join!(send_fut, pause_fut);
        let pause_err = pause_send_res.expect_err("paused live transfer must return Err");
        assert!(
            pause_err.contains("暂停"),
            "expected pause error message, got: {pause_err}"
        );
        assert!(
            pause_elapsed < Duration::from_millis(500),
            "pause took too long: {pause_elapsed:?}"
        );

        let part_path = save_b.join("big.bin.liuxia.part");
        assert!(part_path.exists(), "paused .liuxia.part must be kept");
        let saved_verified = ResumeLedger::load_or_default(&data_b)
            .get_entry(&tx_id, 1)
            .expect("receiver must keep checkpoint after pause")
            .verified_bytes;
        assert!(saved_verified >= block_size);
        assert_eq!(saved_verified % block_size, 0);
        assert!(saved_verified < data.len() as u64);

        // Phase 2: Disconnect, reconnect, and resume from the real receiver checkpoint.
        node_a.disconnect_peer(&id_b.device_id).await;
        node_a
            .connect(&[Ipv4Addr::LOCALHOST], node_b.local_port(), None)
            .await
            .expect("reconnect for resume");

        track_resume.store(true, Ordering::SeqCst);
        let resumed_id = node_a
            .send_paths_with_id(&id_b.device_id, &src_paths, tx_id.clone())
            .await
            .expect("resume transfer");
        assert_eq!(resumed_id, tx_id);
        assert_eq!(
            *resume_first_bytes.lock().unwrap(),
            Some(saved_verified),
            "sender must resume from exact verified block boundary"
        );
        assert!(
            node_a.sender_resume_cache_hits() >= 1,
            "sender must reuse persisted block hashes with zero disk reread"
        );

        let recv_file = save_b.join("big.bin");
        assert!(recv_file.exists(), "missing resumed file");
        assert_eq!(sha256_file_hex(&recv_file), expected_sha);
        assert!(!part_path.exists(), "resumed .part file should be committed");
        assert!(
            ResumeLedger::load_or_default(&data_b)
                .get_entry(&tx_id, 1)
                .is_none(),
            "receiver resume ledger entry should be removed after commit"
        );
        assert!(
            ResumeLedger::load_or_default(&data_a)
                .get_entry(&format!("send:{tx_id}"), 1)
                .is_none(),
            "sender resume ledger entry should be removed after commit"
        );

        node_a.shutdown().await;
        node_b.shutdown().await;
    }

    #[tokio::test]
    async fn test_cancel_transfer_removes_part_and_blocks_cross_peer_cancel() {
        let _sleep_barrier = crate::storage::ssd_writer::sleep_guard_test_shared_lock();
        let block_size = 1024 * 1024u64;
        let root_src = TempDirGuard::new("cancel-src");
        let root_a = TempDirGuard::new("cancel-a");
        let root_b = TempDirGuard::new("cancel-b");
        let root_c = TempDirGuard::new("cancel-c");

        let src_file = root_src.path().join("cancel_me.bin");
        fs::write(&src_file, make_pattern_bytes((4 * block_size) as usize, 0x55))
            .expect("write cancel file");

        let (data_a, _, cfg_a) = make_node_config("取消发送", root_a.path(), block_size);
        let (data_b, save_b, mut cfg_b) = make_node_config("取消接收", root_b.path(), block_size);
        let (data_c, _, cfg_c) = make_node_config("第三方", root_c.path(), block_size);
        cfg_b.pairing_pin = Some("135790".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let id_c = load_or_create_identity(&data_c).expect("id c");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));
        let trust_c = Arc::new(Mutex::new(TrustStore::load_or_default(&data_c).0));

        let node_a = LanV2Node::start_for_test(
            id_a.clone(),
            trust_a,
            cfg_a,
            LanV2Callbacks::default(),
            PING_INTERVAL,
            Some(Duration::from_millis(12)),
        )
        .await
        .expect("start a");
        let node_b = LanV2Node::start_for_test(
            id_b.clone(),
            trust_b,
            cfg_b,
            auto_accept_callbacks(),
            PING_INTERVAL,
            None,
        )
        .await
        .expect("start b");
        let node_c = LanV2Node::start(id_c.clone(), trust_c, cfg_c, LanV2Callbacks::default())
            .await
            .expect("start c");

        node_a
            .connect_and_pair_pin(
                &[Ipv4Addr::LOCALHOST],
                node_b.local_port(),
                Some(&id_b.cert_fp16),
                "135790",
            )
            .await
            .expect("pair a -> b");
        node_c
            .connect(&[Ipv4Addr::LOCALHOST], node_b.local_port(), None)
            .await
            .expect("connect c -> b");

        let tx_id = "tx-cancel-strict".to_string();
        let paths = [src_file];
        let node_a_ref = &node_a;
        let node_c_ref = &node_c;
        let data_b_poll = data_b.clone();
        let tx_poll = tx_id.clone();
        let b_id_for_c = id_b.device_id.clone();
        let send_fut = node_a_ref.send_paths_with_id(&id_b.device_id, &paths, tx_id.clone());
        let act_fut = async {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let committed = ResumeLedger::load_or_default(&data_b_poll)
                    .get_entry(&tx_poll, 1)
                    .map(|e| e.verified_bytes)
                    .unwrap_or(0);
                if committed >= block_size {
                    break;
                }
                assert!(Instant::now() < deadline, "block 0 checkpoint never arrived");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            // Peer C tries to forge a TransferCancel for A->B's active transfer; must be ignored.
            if let Ok(sess_cb) = node_c_ref.get_session(&b_id_for_c) {
                let _ = sess_cb
                    .send_frame(&Frame::TransferCancel(TransferErrorPayload {
                        transfer_id: tx_poll.clone(),
                        reason_code: REASON_CANCELLED.to_string(),
                        message: "伪造取消".to_string(),
                    }))
                    .await;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
            assert!(
                node_b
                    .shared
                    .active_transfers
                    .lock()
                    .unwrap()
                    .contains_key(&tx_poll),
                "peer C must not be allowed to cancel peer A's active transfer"
            );

            let t0 = Instant::now();
            node_a_ref
                .cancel_transfer(&tx_poll)
                .await
                .expect("cancel active transfer");
            assert!(
                t0.elapsed() < Duration::from_millis(500),
                "cancel took too long"
            );
        };
        let (send_res, _) = tokio::join!(send_fut, act_fut);
        let cancel_err = send_res.expect_err("cancelled transfer must return Err");
        assert!(cancel_err.contains("取消"), "unexpected error: {cancel_err}");

        // Wait briefly for receiver's abort_active_receive to remove ledger entry and .part file.
        let deadline = Instant::now() + Duration::from_secs(2);
        while (has_any_part_file(&save_b)
            || ResumeLedger::load_or_default(&data_b)
                .get_entry(&tx_id, 1)
                .is_some())
            && Instant::now() < deadline
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(
            !has_any_part_file(&save_b),
            "cancelled .liuxia.part must be removed"
        );
        assert!(
            ResumeLedger::load_or_default(&data_b)
                .get_entry(&tx_id, 1)
                .is_none(),
            "cancelled receiver resume ledger entry must be removed"
        );

        node_c.shutdown().await;
        node_a.shutdown().await;
        node_b.shutdown().await;
    }

    #[tokio::test]
    async fn test_concurrent_ping_during_throttled_transfer_keeps_stream_intact() {
        let _sleep_barrier = crate::storage::ssd_writer::sleep_guard_test_shared_lock();
        let root_src = TempDirGuard::new("ping-src");
        let root_a = TempDirGuard::new("ping-a");
        let root_b = TempDirGuard::new("ping-b");

        let src_file = root_src.path().join("stream.bin");
        let payload = make_pattern_bytes(2 * 1024 * 1024 + 55, 0x99);
        fs::write(&src_file, &payload).expect("write stream file");
        let expected_sha = sha256_file_hex(&src_file);

        let (data_a, _, cfg_a) = make_node_config("心跳发送", root_a.path(), 1024 * 1024);
        let (data_b, save_b, mut cfg_b) = make_node_config("心跳接收", root_b.path(), 1024 * 1024);
        cfg_b.pairing_pin = Some("246810".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));

        let rtt_events_a = Arc::new(AtomicUsize::new(0));
        let rtt_a_cb = Arc::clone(&rtt_events_a);
        let cb_a = LanV2Callbacks {
            on_peer_state: Some(Arc::new(move |_id, _name, _connected, rtt| {
                if rtt.is_some() {
                    rtt_a_cb.fetch_add(1, Ordering::SeqCst);
                }
            })),
            ..Default::default()
        };

        let rtt_events_b = Arc::new(AtomicUsize::new(0));
        let rtt_b_cb = Arc::clone(&rtt_events_b);
        let cb_b = LanV2Callbacks {
            on_incoming_offer: Some(Arc::new(|_ev, tx| {
                let _ = tx.send(true);
            })),
            on_peer_state: Some(Arc::new(move |_id, _name, _connected, rtt| {
                if rtt.is_some() {
                    rtt_b_cb.fetch_add(1, Ordering::SeqCst);
                }
            })),
            ..Default::default()
        };

        let node_a = LanV2Node::start_for_test(
            id_a.clone(),
            trust_a,
            cfg_a,
            cb_a,
            Duration::from_millis(15),
            Some(Duration::from_millis(10)),
        )
        .await
        .expect("start a");
        let node_b = LanV2Node::start_for_test(
            id_b.clone(),
            trust_b,
            cfg_b,
            cb_b,
            Duration::from_millis(15),
            None,
        )
        .await
        .expect("start b");

        node_a
            .connect_and_pair_pin(
                &[Ipv4Addr::LOCALHOST],
                node_b.local_port(),
                Some(&id_b.cert_fp16),
                "246810",
            )
            .await
            .expect("pair");

        node_a
            .send_paths(&id_b.device_id, &[src_file])
            .await
            .expect("transfer must survive concurrent PING ticks");

        let recv_file = save_b.join("stream.bin");
        assert!(recv_file.exists());
        assert_eq!(sha256_file_hex(&recv_file), expected_sha);
        assert!(
            rtt_events_a.load(Ordering::SeqCst) >= 1
                && rtt_events_b.load(Ordering::SeqCst) >= 1,
            "expected concurrent PING/PONG RTT events on both peers during transfer"
        );

        node_a.shutdown().await;
        node_b.shutdown().await;
    }

    #[tokio::test]
    async fn test_pair_with_sas_pin_lockout_and_nonblocking_offer_ui() {
        let _sleep_barrier = crate::storage::ssd_writer::sleep_guard_test_shared_lock();
        let root_src = TempDirGuard::new("sas-src");
        let root_a = TempDirGuard::new("sas-a");
        let root_b = TempDirGuard::new("sas-b");
        let root_c = TempDirGuard::new("sas-c");

        let src_file = root_src.path().join("note.txt");
        fs::write(&src_file, b"hello sas").expect("write note");

        let (data_a, _, mut cfg_a) = make_node_config("SAS主机A", root_a.path(), DEFAULT_BLOCK_SIZE);
        let (data_b, save_b, cfg_b) = make_node_config("SAS主机B", root_b.path(), DEFAULT_BLOCK_SIZE);
        let (data_c, _, cfg_c) = make_node_config("爆破测试C", root_c.path(), DEFAULT_BLOCK_SIZE);
        cfg_a.pairing_pin = Some("123456".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let id_c = load_or_create_identity(&data_c).expect("id c");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));
        let trust_c = Arc::new(Mutex::new(TrustStore::load_or_default(&data_c).0));

        let seen_sas_a = Arc::new(Mutex::new(None::<String>));
        let seen_sas_cb = Arc::clone(&seen_sas_a);
        let cb_a = LanV2Callbacks {
            on_sas_confirm: Some(Arc::new(move |_id, _name, sas, tx| {
                *seen_sas_cb.lock().unwrap() = Some(sas);
                let _ = tx.send(true);
            })),
            ..Default::default()
        };

        let (offer_started_tx, offer_started_rx) = oneshot::channel::<()>();
        let offer_started_slot = Arc::new(Mutex::new(Some(offer_started_tx)));
        let (offer_approve_tx, offer_approve_rx) = oneshot::channel::<bool>();
        let offer_approve_slot = Arc::new(Mutex::new(Some(offer_approve_rx)));
        let (clip_tx, clip_rx) = oneshot::channel::<String>();
        let clip_slot = Arc::new(Mutex::new(Some(clip_tx)));
        let cb_b = LanV2Callbacks {
            on_incoming_offer: Some(Arc::new(move |_ev, tx| {
                if let Some(started) = offer_started_slot.lock().unwrap().take() {
                    let _ = started.send(());
                }
                if let Some(approve_rx) = offer_approve_slot.lock().unwrap().take() {
                    tokio::spawn(async move {
                        let decision = approve_rx.await.unwrap_or(false);
                        let _ = tx.send(decision);
                    });
                } else {
                    let _ = tx.send(false);
                }
            })),
            on_clipboard: Some(Arc::new(move |_peer, text, _ts| {
                if let Some(sender) = clip_slot.lock().unwrap().take() {
                    let _ = sender.send(text);
                }
            })),
            ..Default::default()
        };

        let node_a = LanV2Node::start(id_a.clone(), Arc::clone(&trust_a), cfg_a, cb_a)
            .await
            .expect("start a");
        let node_b = LanV2Node::start(id_b.clone(), Arc::clone(&trust_b), cfg_b, cb_b)
            .await
            .expect("start b");
        let node_c = LanV2Node::start(id_c.clone(), trust_c, cfg_c, LanV2Callbacks::default())
            .await
            .expect("start c");

        // 1. Failed PIN pairing cleans up stale untrusted session & 5 failures trigger lockout + rotation.
        for attempt in 1..=5 {
            let res = node_c
                .connect_and_pair_pin(&[Ipv4Addr::LOCALHOST], node_a.local_port(), None, "000000")
                .await;
            assert!(res.is_err(), "wrong PIN attempt {attempt} must fail");
            assert!(
                node_c.connected_peer_ids().is_empty(),
                "stale untrusted session must be removed on failed PIN pairing"
            );
        }
        let locked_res = node_c
            .connect_and_pair_pin(&[Ipv4Addr::LOCALHOST], node_a.local_port(), None, "123456")
            .await;
        let locked_err = locked_res.expect_err("old PIN must be rejected during lockout");
        assert!(
            locked_err.contains("锁定") || locked_err.contains("更换"),
            "unexpected lockout error: {locked_err}"
        );

        // 2. Pair A <-> B via HKDF 6-digit SAS confirmation.
        node_b
            .connect(&[Ipv4Addr::LOCALHOST], node_a.local_port(), None)
            .await
            .expect("connect b -> a");
        let sas_b = node_b
            .pair_with_sas(&id_a.device_id)
            .await
            .expect("pair with sas");
        assert_eq!(sas_b.len(), 6);
        assert_eq!(seen_sas_a.lock().unwrap().as_deref(), Some(sas_b.as_str()));
        assert!(trust_a
            .lock()
            .unwrap()
            .verify_fingerprint(&id_b.device_id, &id_b.cert_sha256));
        assert!(trust_b
            .lock()
            .unwrap()
            .verify_fingerprint(&id_a.device_id, &id_a.cert_sha256));

        // 3. While node_b's incoming offer callback is waiting on user decision, clipboard stays live.
        let node_a_ref = &node_a;
        let send_paths_arr = [src_file];
        let send_fut = node_a_ref.send_paths(&id_b.device_id, &send_paths_arr);
        let ui_fut = async {
            tokio::time::timeout(Duration::from_secs(3), offer_started_rx)
                .await
                .expect("offer callback timeout")
                .expect("offer started dropped");
            node_a_ref
                .send_clipboard(&id_b.device_id, "等待确认时剪贴板仍响应")
                .await
                .expect("send clipboard while offer pending");
            let got_clip = tokio::time::timeout(Duration::from_secs(3), clip_rx)
                .await
                .expect("session loop blocked by pending offer approval!")
                .expect("clip channel dropped");
            assert_eq!(got_clip, "等待确认时剪贴板仍响应");
            let _ = offer_approve_tx.send(true);
        };
        let (send_res, _) = tokio::join!(send_fut, ui_fut);
        send_res.expect("offer accepted after clipboard check");
        assert_eq!(fs::read(save_b.join("note.txt")).expect("read note"), b"hello sas");

        node_c.shutdown().await;
        node_a.shutdown().await;
        node_b.shutdown().await;
    }

    #[tokio::test]
    async fn test_loopback_clipboard_and_ram_speedtest() {
        let root_a = TempDirGuard::new("clip-a");
        let root_b = TempDirGuard::new("clip-b");

        let (data_a, save_a, cfg_a) = make_node_config("剪贴板A", root_a.path(), DEFAULT_BLOCK_SIZE);
        let (data_b, save_b, mut cfg_b) =
            make_node_config("剪贴板B", root_b.path(), DEFAULT_BLOCK_SIZE);
        cfg_b.pairing_pin = Some("998877".to_string());

        let id_a = load_or_create_identity(&data_a).expect("id a");
        let id_b = load_or_create_identity(&data_b).expect("id b");
        let trust_a = Arc::new(Mutex::new(TrustStore::load_or_default(&data_a).0));
        let trust_b = Arc::new(Mutex::new(TrustStore::load_or_default(&data_b).0));

        let (clip_tx, clip_rx) = oneshot::channel::<(String, String, i64)>();
        let clip_tx_slot = Arc::new(Mutex::new(Some(clip_tx)));
        let clip_count = Arc::new(AtomicUsize::new(0));
        let clip_count_cb = Arc::clone(&clip_count);
        let callbacks_b = LanV2Callbacks {
            on_clipboard: Some(Arc::new(move |peer_id, text, ts_ms| {
                clip_count_cb.fetch_add(1, Ordering::SeqCst);
                if let Some(tx) = clip_tx_slot.lock().unwrap().take() {
                    let _ = tx.send((peer_id, text, ts_ms));
                }
            })),
            ..Default::default()
        };

        let node_a = LanV2Node::start(
            id_a.clone(),
            trust_a,
            cfg_a,
            LanV2Callbacks::default(),
        )
        .await
        .expect("start node a");
        let node_b = LanV2Node::start(id_b.clone(), trust_b, cfg_b, callbacks_b)
            .await
            .expect("start node b");

        node_a
            .connect_and_pair_pin(
                &[Ipv4Addr::LOCALHOST],
                node_b.local_port(),
                Some(&id_b.cert_fp16),
                "998877",
            )
            .await
            .expect("pair");

        node_a
            .send_clipboard(&id_b.device_id, "流匣纯内网剪切板测试内容 123")
            .await
            .expect("send clipboard");

        let (from_peer, text, ts_ms) = tokio::time::timeout(Duration::from_secs(3), clip_rx)
            .await
            .expect("clipboard timeout")
            .expect("clipboard channel closed");
        assert_eq!(from_peer, id_a.device_id);
        assert_eq!(text, "流匣纯内网剪切板测试内容 123");
        assert!(ts_ms > 0);
        assert_eq!(clip_count.load(Ordering::SeqCst), 1);

        let before_bytes = dir_total_bytes(&save_a) + dir_total_bytes(&save_b);
        let st = node_a
            .run_speedtest(&id_b.device_id, 32)
            .await
            .expect("run 32 MB ram speedtest");
        let after_bytes = dir_total_bytes(&save_a) + dir_total_bytes(&save_b);

        assert_eq!(st.bytes, 32 * 1024 * 1024);
        assert!(st.speed_bps > 0);
        assert_eq!(before_bytes, 0);
        assert_eq!(after_bytes, 0, "speedtest must perform 0 disk writes");

        node_a.shutdown().await;
        node_b.shutdown().await;
    }
}
