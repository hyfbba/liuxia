use crate::net::nic::is_private_lan_ipv4;
use crate::storage::ssd_writer::{
    sanitize_rel_path, to_windows_extended_path, SleepGuard, SsdPartWriter,
};
use bytes::Bytes;
use futures_util::StreamExt;
use reqwest::header::{CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio_util::io::ReaderStream;
use url::{Host, Url};

const UPLOAD_CHUNK_BYTES: usize = 256 * 1024;
const WRITER_CHANNEL_CAPACITY: usize = 8;
const DEFAULT_BLOCK_SIZE: u64 = 64 * 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 32 * 1024;
const MIN_SPEEDTEST_MB: u32 = 4;
const MAX_SPEEDTEST_MB: u32 = 128;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(15);
const SPEEDTEST_TIMEOUT: Duration = Duration::from_secs(60);
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyTarget {
    pub base_url: String,
    pub host: String,
    pub port: u16,
    pub pin: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyFileItem {
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
    pub size_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegacyMessage {
    pub id: u64,
    pub sender: String,
    pub text: String,
    pub ts: i64,
}

#[derive(Deserialize)]
struct FilesResponse {
    files: Vec<LegacyFileItem>,
}

#[derive(Deserialize)]
struct MessagesResponse {
    messages: Vec<LegacyMessage>,
}

#[derive(Deserialize)]
struct PostMessageResponse {
    status: String,
    id: u64,
}

#[derive(Deserialize)]
struct UploadResponse {
    status: String,
    #[serde(default)]
    size: Option<u64>,
}

fn is_valid_pin(pin: &str) -> bool {
    pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit())
}

fn validate_and_format_host(url: &Url) -> Result<(String, String), String> {
    match url.host() {
        Some(Host::Ipv4(ip)) if is_private_lan_ipv4(ip) || ip.is_loopback() => {
            let s = ip.to_string();
            Ok((s.clone(), s))
        }
        Some(Host::Ipv6(ip)) if ip.is_loopback() => {
            let s = ip.to_string();
            Ok((s.clone(), format!("[{s}]")))
        }
        Some(_) => Err("仅支持局域网私有 IP 或本机回环地址".to_string()),
        None => Err("局域网链接缺少主机地址".to_string()),
    }
}

pub fn parse_legacy_url(raw: &str) -> Result<LegacyTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("局域网链接不能为空".to_string());
    }
    let url = Url::parse(trimmed).map_err(|err| format!("局域网链接格式无效：{err}"))?;
    if url.scheme() != "http" {
        return Err("仅支持 http:// 局域网直连链接".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("局域网链接不能包含用户名或密码".to_string());
    }
    let (host, url_host) = validate_and_format_host(&url)?;
    let port = url
        .port_or_known_default()
        .filter(|&p| p > 0)
        .ok_or_else(|| "局域网链接端口号无效".to_string())?;
    let pin = url
        .query_pairs()
        .find(|(k, _)| k == "pin")
        .map(|(_, v)| v.into_owned())
        .ok_or_else(|| "局域网链接缺少访问码 pin 参数".to_string())?;
    if !is_valid_pin(&pin) {
        return Err("访问码格式无效（需为 6 位数字）".to_string());
    }

    Ok(LegacyTarget {
        base_url: format!("http://{url_host}:{port}"),
        host,
        port,
        pin,
    })
}

fn validate_target(target: &LegacyTarget) -> Result<LegacyTarget, String> {
    if !is_valid_pin(&target.pin) {
        return Err("访问码格式无效（需为 6 位数字）".to_string());
    }
    let base = target.base_url.trim().trim_end_matches('/');
    let probe = format!("{base}/?pin={}", target.pin);
    parse_legacy_url(&probe)
}

fn extract_error_detail(body_text: &str) -> Option<String> {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body_text) {
        if let Some(msg) = val.get("error").and_then(|v| v.as_str()) {
            let clean = msg.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    let clean = body_text.trim();
    if clean.is_empty() || clean.len() > 200 {
        None
    } else {
        Some(clean.to_string())
    }
}

fn map_http_status(action: &str, status: StatusCode, body_text: &str) -> String {
    let detail = extract_error_detail(body_text);
    match status {
        StatusCode::FORBIDDEN => "访问码无效或已过期".to_string(),
        StatusCode::NOT_FOUND => "目标文件或接口不存在".to_string(),
        StatusCode::RANGE_NOT_SATISFIABLE => "断点续传偏移无效，无法续传".to_string(),
        StatusCode::TOO_MANY_REQUESTS => "尝试次数过多，请稍后再试".to_string(),
        StatusCode::SERVICE_UNAVAILABLE => {
            detail.unwrap_or_else(|| "手机端未开启内网接收目录".to_string())
        }
        _ => match detail {
            Some(msg) => format!("{action}失败（HTTP {}）：{msg}", status.as_u16()),
            None => format!("{action}失败（HTTP {}）", status.as_u16()),
        },
    }
}

fn parse_content_range_header(val: &str) -> Option<(u64, u64, u64)> {
    let trimmed = val.trim();
    let (unit, rest) = trimmed.split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (range_part, total_part) = rest.trim().split_once('/')?;
    let (start_str, end_str) = range_part.split_once('-')?;
    let start = start_str.parse::<u64>().ok()?;
    let end = end_str.parse::<u64>().ok()?;
    let total = total_part.parse::<u64>().ok()?;
    if end < start || end >= total {
        return None;
    }
    Some((start, end, total))
}

fn sanitize_single_filename(raw_name: &str) -> Result<String, String> {
    let safe_rel = sanitize_rel_path(raw_name)?;
    if safe_rel.components().count() != 1 {
        return Err("文件名包含非法目录层级".to_string());
    }
    Ok(safe_rel.to_string_lossy().into_owned())
}

enum WriterCmd {
    Write {
        offset: u64,
        data: Bytes,
    },
    Finalize {
        reply: oneshot::Sender<Result<(PathBuf, String), String>>,
    },
}

struct WriterHandle {
    tx: mpsc::Sender<WriterCmd>,
    err_rx: oneshot::Receiver<String>,
    join: JoinHandle<()>,
    part_path: PathBuf,
}

impl WriterHandle {
    async fn open(
        save_dir: PathBuf,
        safe_name: String,
        expected_size: u64,
        buffer_mb: u8,
    ) -> Result<Self, String> {
        let writer = tokio::task::spawn_blocking(move || {
            SsdPartWriter::open(
                &save_dir,
                &safe_name,
                expected_size,
                0,
                Vec::new(),
                buffer_mb,
                DEFAULT_BLOCK_SIZE,
            )
        })
        .await
        .map_err(|err| format!("创建磁盘写入任务失败：{err}"))??;

        let part_path = writer.part_path().to_path_buf();
        let (tx, mut rx) = mpsc::channel::<WriterCmd>(WRITER_CHANNEL_CAPACITY);
        let (err_tx, err_rx) = oneshot::channel::<String>();

        let join = tokio::task::spawn_blocking(move || {
            let mut writer = Some(writer);
            let mut err_tx = Some(err_tx);

            while let Some(cmd) = rx.blocking_recv() {
                match cmd {
                    WriterCmd::Write { offset, data } => {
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
                    WriterCmd::Finalize { reply } => {
                        let Some(w) = writer.take() else {
                            let _ = reply.send(Err("磁盘写入器已关闭".to_string()));
                            return;
                        };
                        let res = w.finalize_raw(None);
                        let _ = reply.send(res);
                        return;
                    }
                }
            }
            drop(writer.take());
        });

        Ok(Self {
            tx,
            err_rx,
            join,
            part_path,
        })
    }

    async fn write(&mut self, offset: u64, data: Bytes) -> Result<(), String> {
        if self
            .tx
            .send(WriterCmd::Write { offset, data })
            .await
            .is_ok()
        {
            return Ok(());
        }
        let writer_err = match (&mut self.err_rx).await {
            Ok(msg) => msg,
            Err(_) => "磁盘写入任务意外退出".to_string(),
        };
        let _ = (&mut self.join).await;
        Err(writer_err)
    }

    async fn finalize(mut self) -> Result<(PathBuf, String), String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .tx
            .send(WriterCmd::Finalize { reply: reply_tx })
            .await
            .is_err()
        {
            let writer_err = match (&mut self.err_rx).await {
                Ok(msg) => msg,
                Err(_) => "磁盘写入任务意外退出".to_string(),
            };
            let _ = self.join.await;
            let _ = remove_part_file_blocking(self.part_path).await;
            return Err(writer_err);
        }

        let result = reply_rx
            .await
            .map_err(|_| "等待文件原子提交结果失败".to_string())
            .and_then(|res| res);
        let _ = self.join.await;
        if result.is_err() {
            let _ = remove_part_file_blocking(self.part_path).await;
        }
        result
    }

    async fn abort_and_cleanup(self) {
        let Self {
            tx,
            join,
            part_path,
            ..
        } = self;
        drop(tx);
        let _ = join.await;
        let _ = remove_part_file_blocking(part_path).await;
    }
}

async fn remove_part_file_blocking(part_path: PathBuf) {
    let _ = tokio::task::spawn_blocking(move || {
        let _ = fs::remove_file(to_windows_extended_path(&part_path));
    })
    .await;
}

#[derive(Clone)]
pub struct LegacyHttpClient {
    target: LegacyTarget,
    client: Client,
}

impl LegacyHttpClient {
    pub fn new(target: LegacyTarget) -> Result<Self, String> {
        let validated = validate_target(&target)?;
        // Enforce .no_proxy() and .tcp_nodelay(true) so system proxies (Clash/V2Ray/Mihomo)
        // never hijack local LAN transfers, and disable redirects so PIN never leaves the LAN host.
        let client = Client::builder()
            .no_proxy()
            .tcp_nodelay(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(|err| format!("初始化局域网 HTTP 客户端失败：{err}"))?;

        Ok(Self {
            target: validated,
            client,
        })
    }

    fn endpoint_url(&self, path: &str, params: &[(&str, &str)]) -> Result<Url, String> {
        let mut url = Url::parse(&self.target.base_url)
            .map_err(|err| format!("构造局域网请求地址失败：{err}"))?;
        url.set_path(path);
        {
            let mut qp = url.query_pairs_mut();
            for (k, v) in params {
                qp.append_pair(k, v);
            }
            qp.append_pair("pin", &self.target.pin);
        }
        Ok(url)
    }

    pub async fn list_files(&self) -> Result<Vec<LegacyFileItem>, String> {
        let url = self.endpoint_url("/files", &[])?;
        let resp = self
            .client
            .get(url)
            .timeout(CONTROL_TIMEOUT)
            .send()
            .await
            .map_err(|err| format!("获取手机文件列表失败：{err}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|err| format!("读取文件列表响应失败：{err}"))?;
        if !status.is_success() {
            return Err(map_http_status("获取文件列表", status, &body));
        }

        let parsed: FilesResponse = serde_json::from_str(&body)
            .map_err(|err| format!("解析手机文件列表 JSON 失败：{err}"))?;
        Ok(parsed.files)
    }

    pub async fn download_file(
        &self,
        item: &LegacyFileItem,
        save_dir: &Path,
        buffer_mb: u8,
        on_progress: impl Fn(u64, u64) + Send + Sync,
    ) -> Result<(PathBuf, String), String> {
        let _sleep_guard = SleepGuard::acquire();
        let safe_name = sanitize_single_filename(&item.name)?;
        let url = self.endpoint_url("/download", &[("id", &item.id)])?;

        let initial_resp = tokio::time::timeout(
            Duration::from_secs(15),
            self.client.get(url.clone()).send(),
        )
        .await
        .map_err(|_| "发起文件下载超时（手机端未响应）".to_string())?
        .map_err(|err| format!("发起文件下载失败：{err}"))?;

        let initial_status = initial_resp.status();
        if initial_status != StatusCode::OK {
            let body = initial_resp.text().await.unwrap_or_default();
            return Err(map_http_status("下载文件", initial_status, &body));
        }

        let total_size = if item.size_bytes == 0 {
            initial_resp.content_length().unwrap_or(0)
        } else {
            if let Some(cl) = initial_resp.content_length() {
                if cl != item.size_bytes {
                    return Err(format!(
                        "文件大小与清单不一致：清单 {} 字节，服务端返回 {cl} 字节",
                        item.size_bytes
                    ));
                }
            }
            item.size_bytes
        };

        let mut writer = WriterHandle::open(
            save_dir.to_path_buf(),
            safe_name.clone(),
            total_size,
            buffer_mb,
        )
        .await?;
        let mut downloaded: u64 = 0;
        let mut range_retried = false;
        let mut stream = initial_resp.bytes_stream();

        on_progress(0, total_size);
        if total_size == 0 {
            return writer.finalize().await;
        }

        loop {
            let disconnect_reason = loop {
                let next_item = match tokio::time::timeout(STREAM_IDLE_TIMEOUT, stream.next()).await
                {
                    Ok(item) => item,
                    Err(_) => break "读取响应流超时".to_string(),
                };

                match next_item {
                    Some(Ok(chunk)) => {
                        if chunk.is_empty() {
                            continue;
                        }
                        let next_total = match downloaded.checked_add(chunk.len() as u64) {
                            Some(val) if val <= total_size => val,
                            _ => {
                                writer.abort_and_cleanup().await;
                                return Err("服务端返回数据超出文件预期大小".to_string());
                            }
                        };
                        if let Err(err) = writer.write(downloaded, chunk).await {
                            writer.abort_and_cleanup().await;
                            return Err(err);
                        }
                        downloaded = next_total;
                        on_progress(downloaded, total_size);
                    }
                    Some(Err(err)) => {
                        break format!("网络流读取中断：{err}");
                    }
                    None => {
                        if downloaded == total_size {
                            return writer.finalize().await;
                        }
                        break format!(
                            "服务端提前关闭连接（已接收 {downloaded}/{total_size} 字节）"
                        );
                    }
                }
            };

            if range_retried || downloaded == 0 {
                writer.abort_and_cleanup().await;
                return Err(format!("下载中断，未接收完整文件：{disconnect_reason}"));
            }
            range_retried = true;

            let range_header = format!("bytes={downloaded}-");
            let retry_resp = match self
                .client
                .get(url.clone())
                .header(RANGE, range_header)
                .send()
                .await
            {
                Ok(resp) => resp,
                Err(err) => {
                    writer.abort_and_cleanup().await;
                    return Err(format!("断点续传重连失败：{err}"));
                }
            };

            match retry_resp.status() {
                StatusCode::PARTIAL_CONTENT => {
                    let content_range = retry_resp
                        .headers()
                        .get(CONTENT_RANGE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let Some((start, end, range_total)) = parse_content_range_header(content_range)
                    else {
                        writer.abort_and_cleanup().await;
                        return Err("服务端返回的 Content-Range 响应头无效".to_string());
                    };
                    if start != downloaded || range_total != total_size {
                        writer.abort_and_cleanup().await;
                        return Err(format!(
                            "断点续传区间不匹配：期望从 {downloaded}/{total_size} 开始，实际 {content_range}"
                        ));
                    }
                    let expected_slice = end - start + 1;
                    if let Some(cl) = retry_resp.content_length() {
                        if cl != expected_slice {
                            writer.abort_and_cleanup().await;
                            return Err("断点续传分片长度与 Content-Range 不一致".to_string());
                        }
                    }
                    stream = retry_resp.bytes_stream();
                }
                StatusCode::OK => {
                    if let Some(cl) = retry_resp.content_length() {
                        if cl != total_size {
                            writer.abort_and_cleanup().await;
                            return Err(format!(
                                "服务端返回完整文件大小不一致：期望 {total_size} 字节，实际 {cl} 字节"
                            ));
                        }
                    }
                    // Server ignored Range and restarted from byte 0; reopen cleanly.
                    writer.abort_and_cleanup().await;
                    writer = WriterHandle::open(
                        save_dir.to_path_buf(),
                        safe_name.clone(),
                        total_size,
                        buffer_mb,
                    )
                    .await?;
                    downloaded = 0;
                    on_progress(0, total_size);
                    stream = retry_resp.bytes_stream();
                }
                other => {
                    let body = retry_resp.text().await.unwrap_or_default();
                    writer.abort_and_cleanup().await;
                    return Err(map_http_status("断点续传下载", other, &body));
                }
            }
        }
    }

    pub async fn upload_file(
        &self,
        local_path: &Path,
        on_progress: impl Fn(u64, u64) + Send + Sync,
    ) -> Result<(), String> {
        let _sleep_guard = SleepGuard::acquire();
        let extended_path = to_windows_extended_path(local_path);
        let file = tokio::fs::File::open(&extended_path)
            .await
            .map_err(|err| format!("打开待上传文件失败 ({}): {err}", local_path.display()))?;
        let meta = file
            .metadata()
            .await
            .map_err(|err| format!("读取待上传文件信息失败：{err}"))?;
        if !meta.is_file() {
            return Err("仅支持上传普通文件".to_string());
        }
        let total_size = meta.len();
        let file_name = local_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "无法获取待上传文件名".to_string())?;

        let url = self.endpoint_url("/upload", &[("name", &file_name)])?;
        on_progress(0, total_size);

        let sent = Arc::new(AtomicU64::new(0));
        let (progress_tx, mut progress_rx) = watch::channel(0u64);
        let progress_stream =
            ReaderStream::with_capacity(file, UPLOAD_CHUNK_BYTES).map(move |chunk_res| {
                if let Ok(ref chunk) = chunk_res {
                    if !chunk.is_empty() {
                        let next = sent.fetch_add(chunk.len() as u64, Ordering::Relaxed)
                            + chunk.len() as u64;
                        let _ = progress_tx.send(next);
                    }
                }
                chunk_res
            });

        let req_fut = self
            .client
            .post(url)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header(CONTENT_LENGTH, total_size)
            .body(reqwest::Body::wrap_stream(progress_stream))
            .send();
        tokio::pin!(req_fut);

        let mut progress_open = true;
        let mut last_reported = 0u64;
        let resp = loop {
            tokio::select! {
                res = &mut req_fut => break res.map_err(|err| format!("上传文件失败：{err}"))?,
                changed = progress_rx.changed(), if progress_open => {
                    if changed.is_ok() {
                        let current = *progress_rx.borrow_and_update();
                        if current > last_reported {
                            last_reported = current;
                            on_progress(current, total_size);
                        }
                    } else {
                        progress_open = false;
                    }
                }
            }
        };

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|err| format!("读取上传响应失败：{err}"))?;
        if !status.is_success() {
            return Err(map_http_status("上传文件", status, &body));
        }

        let parsed: UploadResponse =
            serde_json::from_str(&body).map_err(|err| format!("解析上传响应 JSON 失败：{err}"))?;
        if parsed.status != "ok" {
            return Err("手机端未确认文件上传成功".to_string());
        }
        if let Some(server_size) = parsed.size {
            if server_size != total_size {
                return Err(format!(
                    "上传大小校验不一致：本地 {total_size} 字节，手机端接收 {server_size} 字节"
                ));
            }
        }
        if last_reported < total_size {
            on_progress(total_size, total_size);
        }
        Ok(())
    }

    pub async fn list_messages(&self) -> Result<Vec<LegacyMessage>, String> {
        let url = self.endpoint_url("/messages", &[])?;
        let resp = self
            .client
            .get(url)
            .timeout(CONTROL_TIMEOUT)
            .send()
            .await
            .map_err(|err| format!("获取局域网剪贴板消息失败：{err}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|err| format!("读取剪贴板响应失败：{err}"))?;
        if !status.is_success() {
            return Err(map_http_status("获取剪贴板消息", status, &body));
        }

        let parsed: MessagesResponse = serde_json::from_str(&body)
            .map_err(|err| format!("解析剪贴板消息 JSON 失败：{err}"))?;
        Ok(parsed.messages)
    }

    pub async fn post_message(&self, text: &str) -> Result<u64, String> {
        let clean = text.trim();
        if clean.is_empty() {
            return Err("消息内容不能为空".to_string());
        }
        let payload = serde_json::to_vec(&serde_json::json!({ "text": clean }))
            .map_err(|err| format!("序列化消息失败：{err}"))?;
        if payload.len() > MAX_MESSAGE_BYTES {
            return Err("消息长度超过上限（32 KB）".to_string());
        }

        let url = self.endpoint_url("/message", &[])?;
        let resp = self
            .client
            .post(url)
            .timeout(CONTROL_TIMEOUT)
            .header(CONTENT_TYPE, "application/json; charset=utf-8")
            .header(CONTENT_LENGTH, payload.len())
            .body(payload)
            .send()
            .await
            .map_err(|err| format!("发送局域网剪贴板消息失败：{err}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|err| format!("读取发送消息响应失败：{err}"))?;
        if !status.is_success() {
            return Err(map_http_status("发送剪贴板消息", status, &body));
        }

        let parsed: PostMessageResponse = serde_json::from_str(&body)
            .map_err(|err| format!("解析发送消息响应 JSON 失败：{err}"))?;
        if parsed.status != "ok" {
            return Err("手机端未确认消息接收成功".to_string());
        }
        Ok(parsed.id)
    }

    pub async fn run_speedtest(&self, mb: u32) -> Result<f64, String> {
        let clamped_mb = mb.clamp(MIN_SPEEDTEST_MB, MAX_SPEEDTEST_MB);
        let mb_str = clamped_mb.to_string();
        let url = self.endpoint_url("/speedtest", &[("mb", &mb_str)])?;
        let resp = self
            .client
            .get(url)
            .timeout(SPEEDTEST_TIMEOUT)
            .send()
            .await
            .map_err(|err| format!("发起局域网测速失败：{err}"))?;

        let status = resp.status();
        if status != StatusCode::OK {
            let body = resp.text().await.unwrap_or_default();
            return Err(map_http_status("局域网测速", status, &body));
        }

        let expected_len = resp.content_length();
        let mut stream = resp.bytes_stream();
        let start = Instant::now();
        let mut total_bytes: u64 = 0;

        loop {
            let next_item = tokio::time::timeout(STREAM_IDLE_TIMEOUT, stream.next())
                .await
                .map_err(|_| "局域网测速读取超时".to_string())?;
            match next_item {
                Some(Ok(chunk)) => {
                    total_bytes = total_bytes
                        .checked_add(chunk.len() as u64)
                        .ok_or_else(|| "测速接收字节数溢出".to_string())?;
                }
                Some(Err(err)) => return Err(format!("局域网测速流中断：{err}")),
                None => break,
            }
        }

        if total_bytes == 0 {
            return Err("局域网测速未接收到有效数据".to_string());
        }
        if let Some(expected) = expected_len {
            if total_bytes != expected {
                return Err(format!(
                    "局域网测速中断：预期 {expected} 字节，实际接收 {total_bytes} 字节"
                ));
            }
        }

        let elapsed_secs = start.elapsed().as_secs_f64().max(0.000_001);
        Ok((total_bytes as f64 / (1024.0 * 1024.0)) / elapsed_secs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::ssd_writer::{sleep_guard_test_shared_lock, PART_SUFFIX};
    use sha2::{Digest, Sha256};
    use std::collections::HashMap;
    use std::ffi::OsString;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpStream};
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("liuxia-legacy-{label}-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct ProxyEnvGuard {
        saved: Vec<(&'static str, Option<OsString>)>,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl ProxyEnvGuard {
        fn set_bogus_proxy() -> Self {
            static ENV_LOCK: Mutex<()> = Mutex::new(());
            let lock = ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let keys = [
                "HTTP_PROXY",
                "http_proxy",
                "HTTPS_PROXY",
                "https_proxy",
                "ALL_PROXY",
                "all_proxy",
                "NO_PROXY",
                "no_proxy",
            ];
            let saved = keys
                .iter()
                .map(|&k| (k, std::env::var_os(k)))
                .collect::<Vec<_>>();

            for k in [
                "HTTP_PROXY",
                "http_proxy",
                "HTTPS_PROXY",
                "https_proxy",
                "ALL_PROXY",
                "all_proxy",
            ] {
                std::env::set_var(k, "http://127.0.0.1:1");
            }
            for k in ["NO_PROXY", "no_proxy"] {
                std::env::remove_var(k);
            }

            Self { saved, _lock: lock }
        }
    }

    impl Drop for ProxyEnvGuard {
        fn drop(&mut self) {
            for (k, val) in self.saved.drain(..) {
                match val {
                    Some(v) => std::env::set_var(k, v),
                    None => std::env::remove_var(k),
                }
            }
        }
    }

    #[derive(Clone, Copy)]
    enum DownloadBehavior {
        DropOnceThen206(usize),
        DropOnceThenIgnoreRange200(usize),
        AlwaysDrop(usize),
    }

    struct MockState {
        pin: String,
        download_name: String,
        download_bytes: Vec<u8>,
        download_behavior: DownloadBehavior,
        download_calls: AtomicUsize,
        last_range_header: Mutex<Option<String>>,
        uploaded_name: Mutex<Option<String>>,
        uploaded_content_length: Mutex<Option<String>>,
        uploaded_transfer_encoding: Mutex<Option<String>>,
        uploaded_sha256: Mutex<Option<String>>,
        uploaded_size: Mutex<Option<u64>>,
        messages: Mutex<Vec<LegacyMessage>>,
        next_msg_id: AtomicUsize,
    }

    fn parse_query_map(target: &str) -> (&str, HashMap<String, String>) {
        let (path, query) = match target.split_once('?') {
            Some((p, q)) => (p, q),
            None => (target, ""),
        };
        let map = url::form_urlencoded::parse(query.as_bytes())
            .into_owned()
            .collect::<HashMap<_, _>>();
        (path, map)
    }

    fn parse_range_start(header_val: &str, total: usize) -> Option<usize> {
        let spec = header_val.trim().strip_prefix("bytes=")?;
        let (start_str, end_str) = spec.split_once('-')?;
        if !end_str.is_empty() {
            return None;
        }
        let start = start_str.parse::<usize>().ok()?;
        (start < total).then_some(start)
    }

    async fn write_simple_http(
        stream: &mut TcpStream,
        status: &str,
        content_type: &str,
        body: &[u8],
    ) {
        let header = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(header.as_bytes()).await;
        let _ = stream.write_all(body).await;
        let _ = stream.flush().await;
    }

    async fn handle_mock_conn(stream: TcpStream, state: Arc<MockState>) {
        let mut reader = BufReader::new(stream);
        let mut request_line = String::new();
        if reader.read_line(&mut request_line).await.unwrap_or(0) == 0 {
            return;
        }
        let parts: Vec<&str> = request_line.trim().split(' ').collect();
        if parts.len() < 2 {
            return;
        }
        let method = parts[0].to_ascii_uppercase();
        let target = parts[1];

        let mut headers = HashMap::new();
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).await.unwrap_or(0);
            if n == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }

        let (path, query) = parse_query_map(target);
        if query.get("pin").map(String::as_str) != Some(state.pin.as_str()) {
            let mut stream = reader.into_inner();
            write_simple_http(
                &mut stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "访问码无效".as_bytes(),
            )
            .await;
            return;
        }

        match (method.as_str(), path) {
            ("GET", "/files") => {
                let body = serde_json::json!({
                    "files": [{
                        "id": "f1",
                        "name": state.download_name,
                        "sizeBytes": state.download_bytes.len(),
                        "sizeLabel": format!("{:.1} MB", state.download_bytes.len() as f64 / (1024.0 * 1024.0))
                    }]
                })
                .to_string();
                let mut stream = reader.into_inner();
                write_simple_http(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    body.as_bytes(),
                )
                .await;
            }
            ("GET", "/download") => {
                let call_idx = state.download_calls.fetch_add(1, Ordering::SeqCst);
                let total = state.download_bytes.len();
                let mut stream = reader.into_inner();
                if query.get("id").map(String::as_str) != Some("f1") {
                    write_simple_http(
                        &mut stream,
                        "404 Not Found",
                        "text/plain; charset=utf-8",
                        "文件不存在".as_bytes(),
                    )
                    .await;
                    return;
                }
                if let Some(range) = headers.get("range") {
                    *state.last_range_header.lock().unwrap() = Some(range.clone());
                    match state.download_behavior {
                        DownloadBehavior::DropOnceThen206(_) => {
                            let Some(start) = parse_range_start(range, total) else {
                                let hdr = format!(
                                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                );
                                let _ = stream.write_all(hdr.as_bytes()).await;
                                let _ = stream.flush().await;
                                return;
                            };
                            let end = total - 1;
                            let slice = &state.download_bytes[start..];
                            let hdr = format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{total}\r\nConnection: close\r\n\r\n",
                                slice.len()
                            );
                            let _ = stream.write_all(hdr.as_bytes()).await;
                            let _ = stream.write_all(slice).await;
                            let _ = stream.flush().await;
                        }
                        DownloadBehavior::DropOnceThenIgnoreRange200(_) => {
                            let hdr = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                            );
                            let _ = stream.write_all(hdr.as_bytes()).await;
                            let _ = stream.write_all(&state.download_bytes).await;
                            let _ = stream.flush().await;
                        }
                        DownloadBehavior::AlwaysDrop(cut) => {
                            let Some(start) = parse_range_start(range, total) else {
                                return;
                            };
                            let end = total - 1;
                            let slice = &state.download_bytes[start..];
                            let hdr = format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{total}\r\nConnection: close\r\n\r\n",
                                slice.len()
                            );
                            let _ = stream.write_all(hdr.as_bytes()).await;
                            let take = cut.min(slice.len().saturating_sub(1));
                            let _ = stream.write_all(&slice[..take]).await;
                            let _ = stream.flush().await;
                            drop(stream);
                        }
                    }
                } else {
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    let drop_cut = match state.download_behavior {
                        DownloadBehavior::DropOnceThen206(c)
                        | DownloadBehavior::DropOnceThenIgnoreRange200(c)
                            if call_idx == 0 =>
                        {
                            Some(c)
                        }
                        DownloadBehavior::AlwaysDrop(c) => Some(c),
                        _ => None,
                    };
                    if let Some(cut) = drop_cut.filter(|&c| c > 0 && c < total) {
                        let _ = stream.write_all(&state.download_bytes[..cut]).await;
                        let _ = stream.flush().await;
                        drop(stream);
                    } else {
                        let _ = stream.write_all(&state.download_bytes).await;
                        let _ = stream.flush().await;
                    }
                }
            }
            ("POST", "/upload") => {
                let cl_header = headers.get("content-length").cloned();
                let te_header = headers.get("transfer-encoding").cloned();
                *state.uploaded_content_length.lock().unwrap() = cl_header.clone();
                *state.uploaded_transfer_encoding.lock().unwrap() = te_header;
                *state.uploaded_name.lock().unwrap() = query.get("name").cloned();

                let Some(content_length) = cl_header.and_then(|s| s.parse::<u64>().ok()) else {
                    let mut stream = reader.into_inner();
                    write_simple_http(
                        &mut stream,
                        "400 Bad Request",
                        "application/json; charset=utf-8",
                        r#"{"error":"缺少文件长度信息"}"#.as_bytes(),
                    )
                    .await;
                    return;
                };

                let mut remaining = content_length;
                let mut buf = vec![0u8; 64 * 1024];
                let mut hasher = Sha256::new();
                while remaining > 0 {
                    let want = remaining.min(buf.len() as u64) as usize;
                    match reader.read(&mut buf[..want]).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            hasher.update(&buf[..n]);
                            remaining -= n as u64;
                        }
                    }
                }

                let mut stream = reader.into_inner();
                if remaining != 0 {
                    write_simple_http(
                        &mut stream,
                        "400 Bad Request",
                        "application/json; charset=utf-8",
                        r#"{"error":"传输中断"}"#.as_bytes(),
                    )
                    .await;
                    return;
                }

                let sha = hex::encode(hasher.finalize());
                *state.uploaded_sha256.lock().unwrap() = Some(sha);
                *state.uploaded_size.lock().unwrap() = Some(content_length);

                let resp = serde_json::json!({
                    "status": "ok",
                    "name": query.get("name").cloned().unwrap_or_default(),
                    "size": content_length
                })
                .to_string();
                write_simple_http(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    resp.as_bytes(),
                )
                .await;
            }
            ("GET", "/messages") => {
                let messages = state.messages.lock().unwrap().clone();
                let body = serde_json::json!({ "messages": messages }).to_string();
                let mut stream = reader.into_inner();
                write_simple_http(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    body.as_bytes(),
                )
                .await;
            }
            ("POST", "/message") => {
                let len = headers
                    .get("content-length")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0);
                let mut body = vec![0u8; len];
                let ok = reader.read_exact(&mut body).await.is_ok();
                let mut stream = reader.into_inner();
                if !ok {
                    write_simple_http(
                        &mut stream,
                        "400 Bad Request",
                        "application/json; charset=utf-8",
                        r#"{"error":"消息体读取失败"}"#.as_bytes(),
                    )
                    .await;
                    return;
                }
                let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let text = parsed
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let id = state.next_msg_id.fetch_add(1, Ordering::SeqCst) as u64;
                state.messages.lock().unwrap().insert(
                    0,
                    LegacyMessage {
                        id,
                        sender: "电脑端".to_string(),
                        text,
                        ts: 1_700_000_123,
                    },
                );
                let resp = serde_json::json!({ "status": "ok", "id": id }).to_string();
                write_simple_http(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    resp.as_bytes(),
                )
                .await;
            }
            ("GET", "/speedtest") => {
                let mb = query
                    .get("mb")
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(32)
                    .clamp(4, 128);
                let total_bytes = mb as u64 * 1024 * 1024;
                let mut stream = reader.into_inner();
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {total_bytes}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(hdr.as_bytes()).await;
                let block = vec![0x5Au8; 256 * 1024];
                let mut remaining = total_bytes;
                while remaining > 0 {
                    let take = remaining.min(block.len() as u64) as usize;
                    if stream.write_all(&block[..take]).await.is_err() {
                        break;
                    }
                    remaining -= take as u64;
                }
                let _ = stream.flush().await;
            }
            _ => {
                let mut stream = reader.into_inner();
                write_simple_http(
                    &mut stream,
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    "未找到接口".as_bytes(),
                )
                .await;
            }
        }
    }

    async fn spawn_mock_server(state: Arc<MockState>) -> (u16, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let addr = listener.local_addr().expect("mock local_addr");
        let task = tokio::spawn(async move {
            while let Ok((sock, _)) = listener.accept().await {
                let st = state.clone();
                tokio::spawn(async move {
                    handle_mock_conn(sock, st).await;
                });
            }
        });
        (addr.port(), task)
    }

    fn count_part_files(dir: &Path) -> usize {
        if !dir.exists() {
            return 0;
        }
        std::fs::read_dir(dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(PART_SUFFIX))
            .count()
    }

    #[test]
    fn test_parse_legacy_url_validates_lan_and_pin() {
        let lan = parse_legacy_url("http://192.168.31.232:33183/?pin=839920")
            .expect("valid RFC1918 URL should parse");
        assert_eq!(lan.base_url, "http://192.168.31.232:33183");
        assert_eq!(lan.host, "192.168.31.232");
        assert_eq!(lan.port, 33183);
        assert_eq!(lan.pin, "839920");

        let loopback = parse_legacy_url("  http://127.0.0.1:33183/?pin=123456  ")
            .expect("loopback URL should parse");
        assert_eq!(loopback.base_url, "http://127.0.0.1:33183");
        assert_eq!(loopback.host, "127.0.0.1");
        assert_eq!(loopback.port, 33183);
        assert_eq!(loopback.pin, "123456");

        let ten = parse_legacy_url("http://10.0.0.8:40000/?pin=000001")
            .expect("10.x RFC1918 URL should parse");
        assert_eq!(ten.pin, "000001");

        let one72 = parse_legacy_url("http://172.16.5.9:40000/?pin=654321")
            .expect("172.16.x RFC1918 URL should parse");
        assert_eq!(one72.host, "172.16.5.9");

        for invalid in [
            "",
            "http://192.168.31.232:33183/",
            "http://192.168.31.232:33183/?pin=",
            "http://192.168.31.232:33183/?pin=12345",
            "http://192.168.31.232:33183/?pin=12345a",
            "https://192.168.31.232:33183/?pin=839920",
            "https://example.com:443/?pin=123456",
            "ftp://192.168.31.232:21/?pin=123456",
            "http://8.8.8.8:8080/?pin=123456",
            "http://198.18.0.1:8080/?pin=123456",
            "http://169.254.1.2:8080/?pin=123456",
            "http://example.com:8080/?pin=123456",
            "http://user:pass@192.168.31.232:33183/?pin=839920",
            "http://192.168.31.232:0/?pin=839920",
        ] {
            assert!(
                parse_legacy_url(invalid).is_err(),
                "expected invalid legacy URL rejected: {invalid}"
            );
        }
    }

    #[tokio::test]
    async fn test_legacy_client_bypasses_system_proxy_and_roundtrips_all_endpoints() {
        let _sleep_test_guard = sleep_guard_test_shared_lock();
        let _proxy_guard = ProxyEnvGuard::set_bogus_proxy();

        let download_len = 1_536 * 1024; // 1.5 MiB
        let download_bytes: Vec<u8> = (0..download_len)
            .map(|i| ((i * 37 + 13) % 251) as u8)
            .collect();
        let expected_dl_sha256 = hex::encode(Sha256::digest(&download_bytes));
        let drop_after_bytes = 512 * 1024;

        let state = Arc::new(MockState {
            pin: "839920".to_string(),
            download_name: "测试视频 1.bin".to_string(),
            download_bytes: download_bytes.clone(),
            download_behavior: DownloadBehavior::DropOnceThen206(drop_after_bytes),
            download_calls: AtomicUsize::new(0),
            last_range_header: Mutex::new(None),
            uploaded_name: Mutex::new(None),
            uploaded_content_length: Mutex::new(None),
            uploaded_transfer_encoding: Mutex::new(None),
            uploaded_sha256: Mutex::new(None),
            uploaded_size: Mutex::new(None),
            messages: Mutex::new(vec![LegacyMessage {
                id: 1,
                sender: "手机端".to_string(),
                text: "来自手机的剪贴板".to_string(),
                ts: 1_700_000_000,
            }]),
            next_msg_id: AtomicUsize::new(2),
        });

        let (port, server_task) = spawn_mock_server(state.clone()).await;

        // Confirm default reqwest client (without .no_proxy()) is broken by the bogus proxy.
        let proxied_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .expect("build proxied client");
        assert!(
            proxied_client
                .get(format!("http://127.0.0.1:{port}/files?pin=839920"))
                .send()
                .await
                .is_err(),
            "expected default client without no_proxy() to fail via bogus HTTP_PROXY"
        );

        let target = parse_legacy_url(&format!("http://127.0.0.1:{port}/?pin=839920"))
            .expect("parse mock target");
        let client = LegacyHttpClient::new(target).expect("build legacy client");

        // 1. GET /files
        let files = client.list_files().await.expect("list_files");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].id, "f1");
        assert_eq!(files[0].name, "测试视频 1.bin");
        assert_eq!(files[0].size_bytes, download_len as u64);

        // 2. GET /download with simulated mid-stream drop + 206 Partial Content resume
        let tmp = TempDirGuard::new("roundtrip");
        let save_dir = tmp.path().join("downloads");
        let dl_progress = Arc::new(Mutex::new((0u64, 0u64)));
        let dl_progress_cb = dl_progress.clone();
        let (saved_path, got_sha256) = client
            .download_file(&files[0], &save_dir, 4, move |done, total| {
                *dl_progress_cb.lock().unwrap() = (done, total);
            })
            .await
            .expect("download_file with resume");

        assert_eq!(state.download_calls.load(Ordering::SeqCst), 2);
        assert_eq!(
            state.last_range_header.lock().unwrap().as_deref(),
            Some("bytes=524288-")
        );
        assert_eq!(got_sha256, expected_dl_sha256);
        assert_eq!(
            *dl_progress.lock().unwrap(),
            (download_len as u64, download_len as u64)
        );
        assert_eq!(saved_path, save_dir.join("测试视频 1.bin"));
        let disk_bytes = std::fs::read(&saved_path).expect("read saved file");
        assert_eq!(disk_bytes, download_bytes);
        assert_eq!(
            count_part_files(&save_dir),
            0,
            "expected zero leftover .liuxia.part files"
        );

        // 3. POST /upload streaming 2 MB file with explicit Content-Length
        let upload_path = tmp.path().join("电脑上传 测试.bin");
        let upload_len = 2 * 1024 * 1024usize;
        let upload_bytes: Vec<u8> = (0..upload_len)
            .map(|i| ((i * 53 + 7) % 256) as u8)
            .collect();
        let expected_up_sha256 = hex::encode(Sha256::digest(&upload_bytes));
        std::fs::write(&upload_path, &upload_bytes).expect("write upload source");

        let up_progress = Arc::new(Mutex::new((0u64, 0u64)));
        let up_progress_cb = up_progress.clone();
        client
            .upload_file(&upload_path, move |done, total| {
                *up_progress_cb.lock().unwrap() = (done, total);
            })
            .await
            .expect("upload_file 2MB");

        assert_eq!(
            state.uploaded_name.lock().unwrap().as_deref(),
            Some("电脑上传 测试.bin")
        );
        assert_eq!(
            state.uploaded_content_length.lock().unwrap().as_deref(),
            Some("2097152")
        );
        assert!(
            state.uploaded_transfer_encoding.lock().unwrap().is_none(),
            "expected explicit Content-Length upload without chunked transfer-encoding"
        );
        assert_eq!(
            state.uploaded_size.lock().unwrap().as_ref().copied(),
            Some(upload_len as u64)
        );
        assert_eq!(
            state.uploaded_sha256.lock().unwrap().as_deref(),
            Some(expected_up_sha256.as_str())
        );
        assert_eq!(
            *up_progress.lock().unwrap(),
            (upload_len as u64, upload_len as u64)
        );

        // 4. GET /messages and POST /message
        let msgs_before = client.list_messages().await.expect("list_messages before");
        assert_eq!(msgs_before.len(), 1);
        assert_eq!(msgs_before[0].text, "来自手机的剪贴板");

        let posted_id = client
            .post_message("  来自电脑的消息  ")
            .await
            .expect("post_message");
        assert_eq!(posted_id, 2);

        let msgs_after = client.list_messages().await.expect("list_messages after");
        assert_eq!(msgs_after.len(), 2);
        assert_eq!(msgs_after[0].id, 2);
        assert_eq!(msgs_after[0].text, "来自电脑的消息");

        // 5. GET /speedtest (pure RAM, 0 disk writes)
        let speed_dir = tmp.path().join("speedtest_empty");
        std::fs::create_dir_all(&speed_dir).expect("create speed_dir");
        let mb_per_sec = client.run_speedtest(4).await.expect("run_speedtest");
        assert!(
            mb_per_sec.is_finite() && mb_per_sec > 0.0,
            "expected positive finite MB/s, got {mb_per_sec}"
        );
        assert_eq!(
            std::fs::read_dir(&speed_dir)
                .expect("read speed_dir")
                .count(),
            0
        );

        server_task.abort();
    }

    #[tokio::test]
    async fn test_legacy_client_handles_edge_cases() {
        let _sleep_test_guard = sleep_guard_test_shared_lock();
        let tmp = TempDirGuard::new("edge");

        // Path traversal / nested folder rejection before network hit.
        let payload = vec![0x42u8; 64 * 1024];
        let payload_sha = hex::encode(Sha256::digest(&payload));

        let state_200_retry = Arc::new(MockState {
            pin: "112233".to_string(),
            download_name: "fallback.bin".to_string(),
            download_bytes: payload.clone(),
            download_behavior: DownloadBehavior::DropOnceThenIgnoreRange200(16 * 1024),
            download_calls: AtomicUsize::new(0),
            last_range_header: Mutex::new(None),
            uploaded_name: Mutex::new(None),
            uploaded_content_length: Mutex::new(None),
            uploaded_transfer_encoding: Mutex::new(None),
            uploaded_sha256: Mutex::new(None),
            uploaded_size: Mutex::new(None),
            messages: Mutex::new(Vec::new()),
            next_msg_id: AtomicUsize::new(1),
        });
        let (port_a, task_a) = spawn_mock_server(state_200_retry).await;
        let client_a = LegacyHttpClient::new(
            parse_legacy_url(&format!("http://127.0.0.1:{port_a}/?pin=112233")).unwrap(),
        )
        .unwrap();

        let bad_item = LegacyFileItem {
            id: "f1".to_string(),
            name: "../evil.bin".to_string(),
            size_bytes: payload.len() as u64,
            size_label: "64 KB".to_string(),
        };
        assert!(client_a
            .download_file(&bad_item, tmp.path(), 2, |_, _| {})
            .await
            .is_err());
        let nested_item = LegacyFileItem {
            id: "f1".to_string(),
            name: "sub/evil.bin".to_string(),
            size_bytes: payload.len() as u64,
            size_label: "64 KB".to_string(),
        };
        assert!(client_a
            .download_file(&nested_item, tmp.path(), 2, |_, _| {})
            .await
            .is_err());

        // Range retry returning 200 OK cleanly restarts from offset 0 without corrupting output.
        let ok_item = LegacyFileItem {
            id: "f1".to_string(),
            name: "fallback.bin".to_string(),
            size_bytes: payload.len() as u64,
            size_label: "64 KB".to_string(),
        };
        let (saved, sha) = client_a
            .download_file(&ok_item, &tmp.path().join("retry200"), 2, |_, _| {})
            .await
            .expect("200 OK on Range retry should succeed");
        assert_eq!(sha, payload_sha);
        assert_eq!(std::fs::read(saved).unwrap(), payload);
        assert_eq!(count_part_files(&tmp.path().join("retry200")), 0);

        // Empty and >32 KB message rejected locally.
        assert!(client_a.post_message("   ").await.is_err());
        assert!(client_a.post_message(&"a".repeat(33 * 1024)).await.is_err());

        task_a.abort();

        // Repeated mid-stream disconnect returns error and cleans up .liuxia.part.
        let state_drop = Arc::new(MockState {
            pin: "112233".to_string(),
            download_name: "broken.bin".to_string(),
            download_bytes: payload.clone(),
            download_behavior: DownloadBehavior::AlwaysDrop(16 * 1024),
            download_calls: AtomicUsize::new(0),
            last_range_header: Mutex::new(None),
            uploaded_name: Mutex::new(None),
            uploaded_content_length: Mutex::new(None),
            uploaded_transfer_encoding: Mutex::new(None),
            uploaded_sha256: Mutex::new(None),
            uploaded_size: Mutex::new(None),
            messages: Mutex::new(Vec::new()),
            next_msg_id: AtomicUsize::new(1),
        });
        let (port_b, task_b) = spawn_mock_server(state_drop).await;
        let client_b = LegacyHttpClient::new(
            parse_legacy_url(&format!("http://127.0.0.1:{port_b}/?pin=112233")).unwrap(),
        )
        .unwrap();
        let broken_dir = tmp.path().join("broken");
        let broken_item = LegacyFileItem {
            id: "f1".to_string(),
            name: "broken.bin".to_string(),
            size_bytes: payload.len() as u64,
            size_label: "64 KB".to_string(),
        };
        assert!(client_b
            .download_file(&broken_item, &broken_dir, 2, |_, _| {})
            .await
            .is_err());
        assert_eq!(
            count_part_files(&broken_dir),
            0,
            "failed download must clean up orphaned .liuxia.part"
        );
        task_b.abort();

        // 0-byte download and upload round-trip cleanly.
        let state_empty = Arc::new(MockState {
            pin: "445566".to_string(),
            download_name: "empty.bin".to_string(),
            download_bytes: Vec::new(),
            download_behavior: DownloadBehavior::DropOnceThen206(0),
            download_calls: AtomicUsize::new(0),
            last_range_header: Mutex::new(None),
            uploaded_name: Mutex::new(None),
            uploaded_content_length: Mutex::new(None),
            uploaded_transfer_encoding: Mutex::new(None),
            uploaded_sha256: Mutex::new(None),
            uploaded_size: Mutex::new(None),
            messages: Mutex::new(Vec::new()),
            next_msg_id: AtomicUsize::new(1),
        });
        let (port_c, task_c) = spawn_mock_server(state_empty.clone()).await;
        let client_c = LegacyHttpClient::new(
            parse_legacy_url(&format!("http://127.0.0.1:{port_c}/?pin=445566")).unwrap(),
        )
        .unwrap();
        let empty_item = LegacyFileItem {
            id: "f1".to_string(),
            name: "empty.bin".to_string(),
            size_bytes: 0,
            size_label: "0 B".to_string(),
        };
        let (saved_empty, empty_sha) = client_c
            .download_file(&empty_item, &tmp.path().join("empty"), 2, |_, _| {})
            .await
            .expect("0-byte download");
        assert_eq!(std::fs::read(saved_empty).unwrap().len(), 0);
        assert_eq!(empty_sha, hex::encode(Sha256::digest([])));

        let empty_src = tmp.path().join("upload_empty.bin");
        std::fs::write(&empty_src, []).unwrap();
        client_c
            .upload_file(&empty_src, |_, _| {})
            .await
            .expect("0-byte upload");
        assert_eq!(
            state_empty
                .uploaded_content_length
                .lock()
                .unwrap()
                .as_deref(),
            Some("0")
        );
        task_c.abort();
    }
}
