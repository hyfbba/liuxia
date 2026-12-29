use crate::net::nic::{enumerate_physical_lan_nics, is_private_lan_ipv4, LanNic};
use crate::net::trust::DeviceIdentity;
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, SockRef, Socket, Type};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DISCOVERY_UDP_PORT: u16 = 45880;
pub const DISCOVERY_MCAST_ADDR: Ipv4Addr = Ipv4Addr::new(239, 255, 88, 77);
pub const MAX_DISCOVERY_PACKET_BYTES: usize = 512;
pub const ACTIVE_ANNOUNCE_INTERVAL_MS: u64 = 3_000;
pub const ACTIVE_PEER_TTL_MS: i64 = 12_000;
pub const STANDBY_ANNOUNCE_INTERVAL_MS: u64 = 15_000;
pub const STANDBY_PEER_TTL_MS: i64 = 45_000;
pub const MAX_PEERS: usize = 64;

const PROTOCOL_VERSION: u8 = 2;
const DEFAULT_PLATFORM: &str = "windows";
const DEFAULT_CAPS: &[&str] = &["folder", "resume64m", "clipboard", "tls13"];
const MDNS_SERVICE_TYPE: &str = "_liuxia._tcp.local.";
const MAX_LAN_IPS: usize = 3;
const MAX_DEVICE_ID_BYTES: usize = 128;
const MAX_PLATFORM_BYTES: usize = 32;
const MAX_CAPS: usize = 16;
const MAX_CAP_BYTES: usize = 32;
const SOCKET_READ_TIMEOUT: Duration = Duration::from_millis(250);
const UDP_RECV_BUF_BYTES: usize = 2048;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPeer {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub tcp_port: u16,
    pub cert_fp16: String,
    pub lan_ips: Vec<Ipv4Addr>,
    pub caps: Vec<String>,
    pub last_seen_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiscoveryPacket {
    Announce(DiscoveredPeer),
    Bye { device_id: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WirePacket {
    v: u8,
    #[serde(rename = "type")]
    packet_type: String,
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    tcp_port: Option<u16>,
    #[serde(default)]
    cert_fp: Option<String>,
    #[serde(default)]
    lan_ips: Option<Vec<String>>,
    #[serde(default)]
    caps: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WireAnnounce<'a> {
    v: u8,
    #[serde(rename = "type")]
    packet_type: &'a str,
    id: &'a str,
    name: &'a str,
    platform: &'a str,
    tcp_port: u16,
    cert_fp: &'a str,
    lan_ips: &'a [String],
    caps: &'a [&'a str],
}

#[derive(Debug, Serialize)]
struct WireBye<'a> {
    v: u8,
    #[serde(rename = "type")]
    packet_type: &'a str,
    id: &'a str,
}

/// Validates an incoming UDP discovery packet.
/// Rejects oversized (`> 512` bytes), non-UTF-8, malformed JSON, wrong version,
/// control-char IDs, self-echo (`id == self_id`), and announcements with no
/// valid RFC 1918 private LAN IPv4 addresses.
pub fn parse_and_validate_packet(
    bytes: &[u8],
    self_id: &str,
    now_ms: i64,
) -> Option<DiscoveryPacket> {
    if bytes.is_empty() || bytes.len() > MAX_DISCOVERY_PACKET_BYTES {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    let packet: WirePacket = serde_json::from_str(text).ok()?;
    if packet.v != PROTOCOL_VERSION {
        return None;
    }

    let raw_id = packet.id.trim();
    if raw_id.is_empty()
        || raw_id.len() > MAX_DEVICE_ID_BYTES
        || raw_id.chars().any(char::is_control)
        || raw_id == self_id.trim()
    {
        return None;
    }
    let device_id = raw_id.to_string();

    match packet.packet_type.as_str() {
        "BYE" => Some(DiscoveryPacket::Bye { device_id }),
        "ANNOUNCE" => {
            let tcp_port = packet.tcp_port.filter(|&port| port > 0)?;
            let cert_fp16 = packet.cert_fp?.trim().to_ascii_lowercase();
            if !is_valid_cert_fp(&cert_fp16) {
                return None;
            }
            let platform = sanitize_text(&packet.platform?);
            if platform.is_empty() || platform.len() > MAX_PLATFORM_BYTES {
                return None;
            }
            let name = sanitize_text(&packet.name?);
            if name.is_empty() {
                return None;
            }

            let lan_ips = filter_private_lan_ip_strings(packet.lan_ips?);
            if lan_ips.is_empty() {
                return None;
            }

            let caps = packet
                .caps
                .unwrap_or_default()
                .into_iter()
                .map(|c| sanitize_text(&c))
                .filter(|c| !c.is_empty() && c.len() <= MAX_CAP_BYTES)
                .take(MAX_CAPS)
                .collect();

            Some(DiscoveryPacket::Announce(DiscoveredPeer {
                device_id,
                name,
                platform,
                tcp_port,
                cert_fp16,
                lan_ips,
                caps,
                last_seen_ms: now_ms,
            }))
        }
        _ => None,
    }
}

/// Encodes a LAN v2 `ANNOUNCE` packet guaranteed to be valid UTF-8 JSON within
/// `MAX_DISCOVERY_PACKET_BYTES` (512 bytes), cleanly truncating `name` at UTF-8
/// character boundaries if required.
pub fn encode_announce_packet(
    self_id: &str,
    name: &str,
    tcp_port: u16,
    cert_fp16: &str,
    lan_ips: &[Ipv4Addr],
) -> Result<Vec<u8>, String> {
    let id = self_id.trim();
    if id.is_empty() || id.len() > MAX_DEVICE_ID_BYTES || id.chars().any(char::is_control) {
        return Err("无效的本机设备 ID".to_string());
    }
    if tcp_port == 0 {
        return Err("无效的监听端口".to_string());
    }
    let fp = cert_fp16.trim().to_ascii_lowercase();
    if !is_valid_cert_fp(&fp) {
        return Err("无效的证书指纹".to_string());
    }

    let valid_ips = filter_and_dedup_private_ips(lan_ips);
    if valid_ips.is_empty() {
        return Err("没有可用的局域网 IPv4 地址".to_string());
    }
    let ip_strings: Vec<String> = valid_ips.iter().map(Ipv4Addr::to_string).collect();

    let clean_name = sanitize_text(name);
    let base_name = if clean_name.is_empty() {
        "流匣桌面端"
    } else {
        clean_name.as_str()
    };

    let serialize = |candidate_name: &str| -> Result<Vec<u8>, String> {
        let wire = WireAnnounce {
            v: PROTOCOL_VERSION,
            packet_type: "ANNOUNCE",
            id,
            name: candidate_name,
            platform: DEFAULT_PLATFORM,
            tcp_port,
            cert_fp: &fp,
            lan_ips: &ip_strings,
            caps: DEFAULT_CAPS,
        };
        serde_json::to_vec(&wire).map_err(|err| format!("序列化发现报文失败: {err}"))
    };

    let full = serialize(base_name)?;
    if full.len() <= MAX_DISCOVERY_PACKET_BYTES {
        return Ok(full);
    }

    let chars: Vec<char> = base_name.chars().collect();
    let mut low = 0usize;
    let mut high = chars.len();
    let mut best: Option<Vec<u8>> = None;

    while low <= high {
        let mid = low + (high - low) / 2;
        let mut candidate: String = chars[..mid].iter().collect();
        if mid > 0 {
            candidate.push('…');
        }
        let encoded = serialize(&candidate)?;
        if encoded.len() <= MAX_DISCOVERY_PACKET_BYTES {
            best = Some(encoded);
            if mid == chars.len() {
                break;
            }
            low = mid + 1;
        } else if mid == 0 {
            break;
        } else {
            high = mid - 1;
        }
    }

    best.ok_or_else(|| "发现报文基础字段超出 512 字节上限".to_string())
}

pub fn encode_bye_packet(self_id: &str) -> Result<Vec<u8>, String> {
    let id = self_id.trim();
    if id.is_empty() || id.len() > MAX_DEVICE_ID_BYTES || id.chars().any(char::is_control) {
        return Err("无效的本机设备 ID".to_string());
    }
    let bytes = serde_json::to_vec(&WireBye {
        v: PROTOCOL_VERSION,
        packet_type: "BYE",
        id,
    })
    .map_err(|err| format!("序列化下线报文失败: {err}"))?;
    if bytes.len() > MAX_DISCOVERY_PACKET_BYTES {
        return Err("下线报文超出 512 字节上限".to_string());
    }
    Ok(bytes)
}

#[derive(Debug, Default)]
pub struct PeerTable {
    peers: BTreeMap<String, DiscoveredPeer>,
}

impl PeerTable {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains(&self, device_id: &str) -> bool {
        self.peers.contains_key(device_id)
    }

    /// Inserts or refreshes a peer, returning `true` when the peer is newly
    /// added or any user-visible metadata changed. Enforces `MAX_PEERS` by
    /// pruning expired entries using the active TTL first.
    pub fn upsert(&mut self, peer: DiscoveredPeer) -> bool {
        let now_ms = peer.last_seen_ms;
        self.upsert_with_ttl(peer, now_ms, false)
    }

    /// Inserts or refreshes a peer with an explicit clock and cadence mode.
    /// When the table is at `MAX_PEERS`, expired entries are pruned first; if
    /// still full, new peers are ignored and `false` is returned while updates
    /// to existing peers continue to succeed.
    pub fn upsert_with_ttl(
        &mut self,
        peer: DiscoveredPeer,
        now_ms: i64,
        standby: bool,
    ) -> bool {
        if let Some(existing) = self.peers.get_mut(&peer.device_id) {
            let changed = existing.name != peer.name
                || existing.platform != peer.platform
                || existing.tcp_port != peer.tcp_port
                || existing.cert_fp16 != peer.cert_fp16
                || existing.lan_ips != peer.lan_ips
                || existing.caps != peer.caps;
            existing.last_seen_ms = existing.last_seen_ms.max(peer.last_seen_ms);
            if changed {
                existing.name = peer.name;
                existing.platform = peer.platform;
                existing.tcp_port = peer.tcp_port;
                existing.cert_fp16 = peer.cert_fp16;
                existing.lan_ips = peer.lan_ips;
                existing.caps = peer.caps;
            }
            changed
        } else {
            if self.peers.len() >= MAX_PEERS {
                self.prune_expired(now_ms, standby);
                if self.peers.len() >= MAX_PEERS {
                    return false;
                }
            }
            self.peers.insert(peer.device_id.clone(), peer);
            true
        }
    }

    pub fn remove(&mut self, device_id: &str) -> bool {
        self.peers.remove(device_id).is_some()
    }

    pub fn prune_expired(&mut self, now_ms: i64, standby: bool) -> bool {
        let ttl_ms = if standby {
            STANDBY_PEER_TTL_MS
        } else {
            ACTIVE_PEER_TTL_MS
        };
        let before = self.peers.len();
        self.peers
            .retain(|_, peer| now_ms.saturating_sub(peer.last_seen_ms) < ttl_ms);
        self.peers.len() != before
    }

    pub fn list_sorted(&self) -> Vec<DiscoveredPeer> {
        let mut list: Vec<DiscoveredPeer> = self.peers.values().cloned().collect();
        list.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.device_id.cmp(&b.device_id))
        });
        list
    }
}

type PeersChangedCallback = Arc<dyn Fn(Vec<DiscoveredPeer>) + Send + Sync>;

struct DiscoveryInner {
    identity: DeviceIdentity,
    tcp_port: u16,
    device_name: Mutex<String>,
    standby: AtomicBool,
    stopped: AtomicBool,
    announce_now: AtomicBool,
    peers: Mutex<PeerTable>,
    notify_lock: Mutex<()>,
    cached_nics: Mutex<Vec<LanNic>>,
    send_lock: Mutex<()>,
    on_peers_changed: PeersChangedCallback,
    socket: UdpSocket,
    mdns_daemon: Option<ServiceDaemon>,
    mdns_fullname: Mutex<Option<String>>,
}

pub struct DiscoveryService {
    inner: Arc<DiscoveryInner>,
    workers: Mutex<Vec<JoinHandle<()>>>,
}

impl DiscoveryService {
    pub fn start(
        identity: DeviceIdentity,
        device_name: String,
        tcp_port: u16,
        on_peers_changed: PeersChangedCallback,
    ) -> Result<Self, String> {
        if tcp_port == 0 {
            return Err("监听端口不能为 0".to_string());
        }
        let socket = create_discovery_udp_socket()?;
        let initial_nics = enumerate_physical_lan_nics();
        let mut joined_ifaces = HashSet::new();
        join_multicast_on_nics(&socket, &initial_nics, &mut joined_ifaces);

        let mdns_daemon = ServiceDaemon::new().ok();
        let clean_name = normalize_display_name(&device_name);
        let mdns_fullname = mdns_daemon
            .as_ref()
            .and_then(|daemon| register_mdns_service(daemon, &identity, &clean_name, tcp_port, &initial_nics));

        let inner = Arc::new(DiscoveryInner {
            identity,
            tcp_port,
            device_name: Mutex::new(clean_name),
            standby: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            announce_now: AtomicBool::new(true),
            peers: Mutex::new(PeerTable::new()),
            notify_lock: Mutex::new(()),
            cached_nics: Mutex::new(initial_nics),
            send_lock: Mutex::new(()),
            on_peers_changed,
            socket,
            mdns_daemon,
            mdns_fullname: Mutex::new(mdns_fullname),
        });

        let mut workers = Vec::new();
        let udp_inner = Arc::clone(&inner);
        let udp_handle = thread::Builder::new()
            .name("liuxia-discovery-udp".to_string())
            .spawn(move || run_udp_loop(udp_inner, joined_ifaces))
            .map_err(|err| format!("启动 UDP 发现线程失败: {err}"))?;
        workers.push(udp_handle);

        if let Some(daemon) = inner.mdns_daemon.as_ref() {
            if let Ok(receiver) = daemon.browse(MDNS_SERVICE_TYPE) {
                let mdns_inner = Arc::clone(&inner);
                if let Ok(mdns_handle) = thread::Builder::new()
                    .name("liuxia-discovery-mdns".to_string())
                    .spawn(move || run_mdns_loop(mdns_inner, receiver))
                {
                    workers.push(mdns_handle);
                }
            }
        }

        Ok(Self {
            inner,
            workers: Mutex::new(workers),
        })
    }

    pub fn set_standby_mode(&self, standby: bool) {
        let prev = self.inner.standby.swap(standby, Ordering::SeqCst);
        if prev && !standby {
            self.inner.announce_now.store(true, Ordering::SeqCst);
        }
    }

    pub fn update_device_name(&self, name: String) {
        let clean = normalize_display_name(&name);
        if let Ok(mut guard) = self.inner.device_name.lock() {
            *guard = clean.clone();
        }
        self.inner.announce_now.store(true, Ordering::SeqCst);

        let nics = enumerate_physical_lan_nics();
        if let Ok(mut guard) = self.inner.cached_nics.lock() {
            *guard = nics.clone();
        }
        if let Some(daemon) = self.inner.mdns_daemon.as_ref() {
            let new_fullname =
                register_mdns_service(daemon, &self.inner.identity, &clean, self.inner.tcp_port, &nics);
            if let Ok(mut guard) = self.inner.mdns_fullname.lock() {
                if let Some(old_name) = guard.take() {
                    if new_fullname.as_deref() != Some(old_name.as_str()) {
                        let _ = daemon.unregister(&old_name);
                    }
                }
                *guard = new_fullname;
            }
        }
    }

    pub fn list_peers(&self) -> Vec<DiscoveredPeer> {
        self.inner
            .peers
            .lock()
            .map(|table| table.list_sorted())
            .unwrap_or_default()
    }

    pub fn send_bye(&self) {
        if let Ok(packet) = encode_bye_packet(&self.inner.identity.device_id) {
            let nics = cached_nics_snapshot(&self.inner);
            send_to_lan_targets(&self.inner, &packet, &nics);
        }
    }

    pub fn shutdown(&self) {
        if self.inner.stopped.swap(true, Ordering::SeqCst) {
            return;
        }

        if let Some(daemon) = self.inner.mdns_daemon.as_ref() {
            if let Ok(mut guard) = self.inner.mdns_fullname.lock() {
                if let Some(fullname) = guard.take() {
                    let _ = daemon.unregister(&fullname);
                }
            }
            let _ = daemon.shutdown();
        }

        if let Ok(mut workers) = self.workers.lock() {
            for handle in workers.drain(..) {
                let _ = handle.join();
            }
        }

        // Send BYE strictly after UDP/mDNS worker threads have stopped so no
        // late ANNOUNCE can overtake BYE on the wire.
        self.send_bye();
    }
}

impl Drop for DiscoveryService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn create_discovery_udp_socket() -> Result<UdpSocket, String> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))
        .map_err(|err| format!("创建 UDP 发现套接字失败: {err}"))?;
    socket
        .set_reuse_address(true)
        .map_err(|err| format!("设置 SO_REUSEADDR 失败: {err}"))?;
    socket
        .set_broadcast(true)
        .map_err(|err| format!("设置 SO_BROADCAST 失败: {err}"))?;
    let _ = socket.set_multicast_loop_v4(false);

    let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_UDP_PORT);
    socket
        .bind(&bind_addr.into())
        .map_err(|err| format!("绑定 UDP 发现端口 {DISCOVERY_UDP_PORT} 失败: {err}"))?;
    socket
        .set_read_timeout(Some(SOCKET_READ_TIMEOUT))
        .map_err(|err| format!("设置 UDP 读超时失败: {err}"))?;

    Ok(socket.into())
}

fn join_multicast_on_nics(
    socket: &UdpSocket,
    nics: &[LanNic],
    joined: &mut HashSet<Ipv4Addr>,
) {
    let mut joined_any = false;
    for nic in nics {
        if joined.contains(&nic.ip) {
            joined_any = true;
            continue;
        }
        if socket
            .join_multicast_v4(&DISCOVERY_MCAST_ADDR, &nic.ip)
            .is_ok()
        {
            joined.insert(nic.ip);
            joined_any = true;
        }
    }
    if !joined_any && !joined.contains(&Ipv4Addr::UNSPECIFIED) {
        if socket
            .join_multicast_v4(&DISCOVERY_MCAST_ADDR, &Ipv4Addr::UNSPECIFIED)
            .is_ok()
        {
            joined.insert(Ipv4Addr::UNSPECIFIED);
        }
    }
}

fn run_udp_loop(inner: Arc<DiscoveryInner>, mut joined_ifaces: HashSet<Ipv4Addr>) {
    let mut recv_buf = [0u8; UDP_RECV_BUF_BYTES];
    let mut last_announce: Option<Instant> = None;

    while !inner.stopped.load(Ordering::SeqCst) {
        let standby = inner.standby.load(Ordering::SeqCst);
        let interval = Duration::from_millis(if standby {
            STANDBY_ANNOUNCE_INTERVAL_MS
        } else {
            ACTIVE_ANNOUNCE_INTERVAL_MS
        });

        let should_announce = inner.announce_now.swap(false, Ordering::SeqCst)
            || last_announce
                .map(|last| last.elapsed() >= interval)
                .unwrap_or(true);

        if should_announce {
            let nics = enumerate_physical_lan_nics();
            if let Ok(mut guard) = inner.cached_nics.lock() {
                *guard = nics.clone();
            }
            join_multicast_on_nics(&inner.socket, &nics, &mut joined_ifaces);
            if let Some(packet) = build_self_announce(&inner, &nics) {
                if !inner.stopped.load(Ordering::SeqCst) {
                    send_to_lan_targets(&inner, &packet, &nics);
                }
            }
            last_announce = Some(Instant::now());
        }

        if inner.stopped.load(Ordering::SeqCst) {
            break;
        }

        if let Ok((len, src)) = inner.socket.recv_from(&mut recv_buf) {
            if let Some(pkt) = parse_and_validate_packet(
                &recv_buf[..len],
                &inner.identity.device_id,
                now_unix_ms(),
            ) {
                handle_discovery_packet(&inner, pkt, Some(src));
            }
        }

        let pruned = inner
            .peers
            .lock()
            .map(|mut table| table.prune_expired(now_unix_ms(), standby))
            .unwrap_or(false);
        if pruned {
            emit_peers_snapshot(&inner);
        }
    }
}

fn run_mdns_loop(inner: Arc<DiscoveryInner>, receiver: mdns_sd::Receiver<ServiceEvent>) {
    let mut fullname_to_id: HashMap<String, String> = HashMap::new();

    while !inner.stopped.load(Ordering::SeqCst) {
        let Ok(event) = receiver.recv_timeout(SOCKET_READ_TIMEOUT) else {
            continue;
        };
        match event {
            ServiceEvent::ServiceResolved(info) => {
                if let Some(peer) = parse_mdns_service(&info, &inner.identity.device_id, now_unix_ms())
                {
                    fullname_to_id.insert(info.get_fullname().to_string(), peer.device_id.clone());
                    handle_discovery_packet(&inner, DiscoveryPacket::Announce(peer), None);
                }
            }
            ServiceEvent::ServiceRemoved(_ty, fullname) => {
                if let Some(device_id) = fullname_to_id.remove(&fullname) {
                    handle_discovery_packet(
                        &inner,
                        DiscoveryPacket::Bye { device_id },
                        None,
                    );
                }
            }
            _ => {}
        }
    }
}

fn emit_peers_snapshot(inner: &DiscoveryInner) {
    // Always acquire `notify_lock` before `peers` and release `peers` before
    // invoking the callback so concurrent UDP/mDNS threads cannot emit stale
    // out-of-order snapshots and callbacks calling `list_peers()` cannot deadlock.
    let Ok(_notify_guard) = inner.notify_lock.lock() else {
        return;
    };
    let snapshot = {
        let Ok(table) = inner.peers.lock() else {
            return;
        };
        table.list_sorted()
    };
    (inner.on_peers_changed)(snapshot);
}

fn cached_nics_snapshot(inner: &DiscoveryInner) -> Vec<LanNic> {
    inner
        .cached_nics
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

fn handle_discovery_packet(
    inner: &DiscoveryInner,
    packet: DiscoveryPacket,
    reply_to: Option<SocketAddr>,
) {
    match packet {
        DiscoveryPacket::Announce(peer) => {
            let standby = inner.standby.load(Ordering::SeqCst);
            let now_ms = now_unix_ms();
            let (is_new, changed) = {
                let Ok(mut table) = inner.peers.lock() else {
                    return;
                };
                let was_present = table.contains(&peer.device_id);
                let changed = table.upsert_with_ttl(peer, now_ms, standby);
                (!was_present && changed, changed)
            };

            if is_new && !inner.stopped.load(Ordering::SeqCst) {
                if let Some(SocketAddr::V4(v4)) = reply_to {
                    if is_private_lan_ipv4(*v4.ip()) {
                        let nics = cached_nics_snapshot(inner);
                        if let Some(reply_pkt) = build_self_announce(inner, &nics) {
                            if !inner.stopped.load(Ordering::SeqCst) {
                                let _send_guard = inner.send_lock.lock();
                                let _ = inner.socket.send_to(&reply_pkt, v4);
                            }
                        }
                    }
                }
            }

            if changed {
                emit_peers_snapshot(inner);
            }
        }
        DiscoveryPacket::Bye { device_id } => {
            let removed = inner
                .peers
                .lock()
                .map(|mut table| table.remove(&device_id))
                .unwrap_or(false);
            if removed {
                emit_peers_snapshot(inner);
            }
        }
    }
}

fn build_self_announce(inner: &DiscoveryInner, nics: &[LanNic]) -> Option<Vec<u8>> {
    let lan_ips: Vec<Ipv4Addr> = nics.iter().map(|nic| nic.ip).collect();
    if lan_ips.is_empty() {
        return None;
    }
    let name = inner
        .device_name
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| "流匣桌面端".to_string());
    encode_announce_packet(
        &inner.identity.device_id,
        &name,
        inner.tcp_port,
        &inner.identity.cert_fp16,
        &lan_ips,
    )
    .ok()
}

fn send_to_lan_targets(inner: &DiscoveryInner, packet: &[u8], nics: &[LanNic]) {
    let mut bcast_targets = HashSet::new();
    for nic in nics {
        if nic.broadcast != nic.ip {
            bcast_targets.insert(nic.broadcast);
        }
    }
    bcast_targets.insert(Ipv4Addr::BROADCAST);

    let Ok(_send_guard) = inner.send_lock.lock() else {
        return;
    };

    for addr in bcast_targets {
        let dest = SocketAddrV4::new(addr, DISCOVERY_UDP_PORT);
        let _ = inner.socket.send_to(packet, dest);
    }

    let sock_ref = SockRef::from(&inner.socket);
    let mcast_dest = SocketAddrV4::new(DISCOVERY_MCAST_ADDR, DISCOVERY_UDP_PORT);
    let mut seen_ifaces = HashSet::new();
    let mut sent_any_mcast = false;
    for nic in nics {
        if seen_ifaces.insert(nic.ip) && sock_ref.set_multicast_if_v4(&nic.ip).is_ok() {
            let _ = inner.socket.send_to(packet, mcast_dest);
            sent_any_mcast = true;
        }
    }
    if !sent_any_mcast {
        let _ = sock_ref.set_multicast_if_v4(&Ipv4Addr::UNSPECIFIED);
        let _ = inner.socket.send_to(packet, mcast_dest);
    }
}

fn register_mdns_service(
    daemon: &ServiceDaemon,
    identity: &DeviceIdentity,
    device_name: &str,
    tcp_port: u16,
    nics: &[LanNic],
) -> Option<String> {
    if nics.is_empty() {
        return None;
    }
    let short_id: String = identity
        .device_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    if short_id.is_empty() {
        return None;
    }
    let instance_name = format!("liuxia-{short_id}");
    let host_name = format!("liuxia-{short_id}.local.");
    let ip_list = nics
        .iter()
        .map(|nic| nic.ip.to_string())
        .collect::<Vec<_>>()
        .join(",");
    // DNS-SD TXT entries (`key=val`) are capped at 255 bytes per entry.
    let txt_name = truncate_utf8_bytes(device_name, 180);
    let caps = DEFAULT_CAPS.join(",");
    let properties = [
        ("v", "2"),
        ("id", identity.device_id.as_str()),
        ("name", txt_name),
        ("platform", DEFAULT_PLATFORM),
        ("fp", identity.cert_fp16.as_str()),
        ("caps", caps.as_str()),
    ];

    let info = ServiceInfo::new(
        MDNS_SERVICE_TYPE,
        &instance_name,
        &host_name,
        ip_list.as_str(),
        tcp_port,
        &properties[..],
    )
    .ok()?;
    let fullname = info.get_fullname().to_string();
    daemon.register(info).ok()?;
    Some(fullname)
}

fn parse_mdns_service(info: &ServiceInfo, self_id: &str, now_ms: i64) -> Option<DiscoveredPeer> {
    let props = info.get_properties();
    if props.get_property_val_str("v") != Some("2") {
        return None;
    }
    let raw_id = props.get_property_val_str("id")?.trim();
    if raw_id.is_empty()
        || raw_id.len() > MAX_DEVICE_ID_BYTES
        || raw_id.chars().any(char::is_control)
        || raw_id == self_id.trim()
    {
        return None;
    }
    let tcp_port = info.get_port();
    if tcp_port == 0 {
        return None;
    }
    let cert_fp16 = props.get_property_val_str("fp")?.trim().to_ascii_lowercase();
    if !is_valid_cert_fp(&cert_fp16) {
        return None;
    }
    let platform = sanitize_text(props.get_property_val_str("platform")?);
    if platform.is_empty() || platform.len() > MAX_PLATFORM_BYTES {
        return None;
    }
    let name = sanitize_text(props.get_property_val_str("name")?);
    if name.is_empty() {
        return None;
    }

    let mut lan_ips: Vec<Ipv4Addr> = info
        .get_addresses_v4()
        .into_iter()
        .copied()
        .filter(|&ip| is_private_lan_ipv4(ip))
        .collect();
    lan_ips.sort();
    lan_ips.dedup();
    lan_ips.truncate(MAX_LAN_IPS);
    if lan_ips.is_empty() {
        return None;
    }

    let caps = props
        .get_property_val_str("caps")
        .map(|raw| {
            raw.split(',')
                .map(sanitize_text)
                .filter(|c| !c.is_empty() && c.len() <= MAX_CAP_BYTES)
                .take(MAX_CAPS)
                .collect()
        })
        .unwrap_or_default();

    Some(DiscoveredPeer {
        device_id: raw_id.to_string(),
        name,
        platform,
        tcp_port,
        cert_fp16,
        lan_ips,
        caps,
        last_seen_ms: now_ms,
    })
}

fn filter_private_lan_ip_strings(raw_ips: Vec<String>) -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    for raw in raw_ips {
        let Ok(ip) = raw.trim().parse::<Ipv4Addr>() else {
            continue;
        };
        if is_private_lan_ipv4(ip) && !out.contains(&ip) {
            out.push(ip);
            if out.len() == MAX_LAN_IPS {
                break;
            }
        }
    }
    out
}

fn filter_and_dedup_private_ips(ips: &[Ipv4Addr]) -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    for &ip in ips {
        if is_private_lan_ipv4(ip) && !out.contains(&ip) {
            out.push(ip);
            if out.len() == MAX_LAN_IPS {
                break;
            }
        }
    }
    out
}

fn is_valid_cert_fp(fp: &str) -> bool {
    !fp.is_empty() && fp.len() <= 64 && fp.bytes().all(|b| b.is_ascii_hexdigit())
}

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

fn sanitize_text(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string()
}

fn normalize_display_name(name: &str) -> String {
    let cleaned = sanitize_text(name);
    if cleaned.is_empty() {
        "流匣桌面端".to_string()
    } else {
        cleaned
    }
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_discovery_packet_rejects_oversized_malformed_public_ip_and_self() {
        let self_id = "self-device-001";
        let now_ms = 1_700_000_000_000;

        // Oversized > 512 B packet must be rejected
        let oversized = vec![b' '; MAX_DISCOVERY_PACKET_BYTES + 1];
        assert_eq!(parse_and_validate_packet(&oversized, self_id, now_ms), None);

        // Oversized valid JSON > 512 B must also be rejected
        let long_name = "A".repeat(600);
        let oversized_json = format!(
            r#"{{"v":2,"type":"ANNOUNCE","id":"peer-big","name":"{long_name}","platform":"windows","tcpPort":45881,"certFp":"a1b2c3d4e5f60718","lanIps":["192.168.31.20"],"caps":["folder"]}}"#
        );
        assert!(oversized_json.len() > MAX_DISCOVERY_PACKET_BYTES);
        assert_eq!(
            parse_and_validate_packet(oversized_json.as_bytes(), self_id, now_ms),
            None
        );

        // Malformed JSON / invalid UTF-8
        assert_eq!(parse_and_validate_packet(b"{not-json", self_id, now_ms), None);
        assert_eq!(
            parse_and_validate_packet(&[0xff, 0xfe, 0xfd], self_id, now_ms),
            None
        );

        // Wrong protocol version or unknown type
        let wrong_ver = br#"{"v":1,"type":"ANNOUNCE","id":"peer-1","name":"PC","platform":"windows","tcpPort":45881,"certFp":"a1b2c3d4e5f60718","lanIps":["192.168.31.20"],"caps":[]}"#;
        assert_eq!(parse_and_validate_packet(wrong_ver, self_id, now_ms), None);

        let unknown_type = br#"{"v":2,"type":"PING","id":"peer-1"}"#;
        assert_eq!(parse_and_validate_packet(unknown_type, self_id, now_ms), None);

        // Zero port, invalid certFp, or control-char id rejected
        let zero_port = br#"{"v":2,"type":"ANNOUNCE","id":"peer-1","name":"PC","platform":"windows","tcpPort":0,"certFp":"a1b2c3d4e5f60718","lanIps":["192.168.31.20"],"caps":[]}"#;
        assert_eq!(parse_and_validate_packet(zero_port, self_id, now_ms), None);

        let bad_fp = br#"{"v":2,"type":"ANNOUNCE","id":"peer-1","name":"PC","platform":"windows","tcpPort":45881,"certFp":"not-hex!","lanIps":["192.168.31.20"],"caps":[]}"#;
        assert_eq!(parse_and_validate_packet(bad_fp, self_id, now_ms), None);

        let ctrl_id = br#"{"v":2,"type":"BYE","id":"peer\n1"}"#;
        assert_eq!(parse_and_validate_packet(ctrl_id, self_id, now_ms), None);

        // Public-IP only lanIps must be stripped leaving no valid LAN IPs -> None
        let public_only = br#"{"v":2,"type":"ANNOUNCE","id":"peer-pub","name":"Evil","platform":"windows","tcpPort":45881,"certFp":"a1b2c3d4e5f60718","lanIps":["8.8.8.8","198.18.0.1","169.254.1.2","127.0.0.1"],"caps":["folder"]}"#;
        assert_eq!(parse_and_validate_packet(public_only, self_id, now_ms), None);

        // Self-echo must be ignored for both ANNOUNCE and BYE
        let self_announce = format!(
            r#"{{"v":2,"type":"ANNOUNCE","id":"{self_id}","name":"Me","platform":"windows","tcpPort":45881,"certFp":"a1b2c3d4e5f60718","lanIps":["192.168.31.10"],"caps":["tls13"]}}"#
        );
        assert_eq!(
            parse_and_validate_packet(self_announce.as_bytes(), self_id, now_ms),
            None
        );
        let self_bye = format!(r#"{{"v":2,"type":"BYE","id":"{self_id}"}}"#);
        assert_eq!(
            parse_and_validate_packet(self_bye.as_bytes(), self_id, now_ms),
            None
        );

        // Mixed public + valid private IP strips public IP and accepts private IP
        let valid_announce_utf8 = r#"{"v":2,"type":"ANNOUNCE","id":"peer-2","name":"黄的台式机","platform":"windows","tcpPort":45881,"certFp":"A1B2C3D4E5F60718","lanIps":["8.8.8.8","192.168.31.102","10.0.0.8"],"caps":["folder","resume64m","clipboard","tls13"]}"#;
        match parse_and_validate_packet(valid_announce_utf8.as_bytes(), self_id, now_ms) {
            Some(DiscoveryPacket::Announce(peer)) => {
                assert_eq!(peer.device_id, "peer-2");
                assert_eq!(peer.name, "黄的台式机");
                assert_eq!(peer.platform, "windows");
                assert_eq!(peer.tcp_port, 45881);
                assert_eq!(peer.cert_fp16, "a1b2c3d4e5f60718");
                assert_eq!(
                    peer.lan_ips,
                    vec![
                        Ipv4Addr::new(192, 168, 31, 102),
                        Ipv4Addr::new(10, 0, 0, 8)
                    ]
                );
                assert_eq!(
                    peer.caps,
                    vec!["folder", "resume64m", "clipboard", "tls13"]
                );
                assert_eq!(peer.last_seen_ms, now_ms);
            }
            other => panic!("expected Announce, got {other:?}"),
        }

        // Valid BYE packet
        let valid_bye = br#"{"v":2,"type":"BYE","id":"peer-2"}"#;
        assert_eq!(
            parse_and_validate_packet(valid_bye, self_id, now_ms),
            Some(DiscoveryPacket::Bye {
                device_id: "peer-2".to_string()
            })
        );
    }

    #[test]
    fn test_discovery_peer_table_expires_and_honors_bye() {
        let mut table = PeerTable::new();
        let t0 = 10_000;
        let peer_a = DiscoveredPeer {
            device_id: "peer-a".to_string(),
            name: "Alpha".to_string(),
            platform: "windows".to_string(),
            tcp_port: 45881,
            cert_fp16: "0123456789abcdef".to_string(),
            lan_ips: vec![Ipv4Addr::new(192, 168, 31, 20)],
            caps: vec!["folder".to_string()],
            last_seen_ms: t0,
        };
        let peer_b = DiscoveredPeer {
            device_id: "peer-b".to_string(),
            name: "Beta".to_string(),
            platform: "android".to_string(),
            tcp_port: 45881,
            cert_fp16: "fedcba9876543210".to_string(),
            lan_ips: vec![Ipv4Addr::new(192, 168, 31, 21)],
            caps: vec!["tls13".to_string()],
            last_seen_ms: t0,
        };

        assert!(table.upsert(peer_b));
        assert!(table.upsert(peer_a));
        assert_eq!(table.list_sorted().len(), 2);

        // Active TTL = 12s: alive at 11.999s, expired at 12.000s
        assert!(!table.prune_expired(t0 + ACTIVE_PEER_TTL_MS - 1, false));
        assert_eq!(table.list_sorted().len(), 2);

        // Standby TTL = 45s: still alive at 12s and 44.999s, expired at 45s
        assert!(!table.prune_expired(t0 + ACTIVE_PEER_TTL_MS, true));
        assert!(!table.prune_expired(t0 + STANDBY_PEER_TTL_MS - 1, true));
        assert_eq!(table.list_sorted().len(), 2);

        // BYE removes peer-a immediately
        assert!(table.remove("peer-a"));
        assert!(!table.remove("peer-a"));
        let remaining = table.list_sorted();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].device_id, "peer-b");

        // Active prune removes peer-b once >= 12s elapsed
        assert!(table.prune_expired(t0 + ACTIVE_PEER_TTL_MS, false));
        assert!(table.list_sorted().is_empty());

        // Re-insert and verify standby prune removes at 45s
        let peer_c = DiscoveredPeer {
            device_id: "peer-c".to_string(),
            name: "Gamma".to_string(),
            platform: "windows".to_string(),
            tcp_port: 45881,
            cert_fp16: "1111222233334444".to_string(),
            lan_ips: vec![Ipv4Addr::new(192, 168, 31, 22)],
            caps: vec!["tls13".to_string()],
            last_seen_ms: t0,
        };
        assert!(table.upsert(peer_c));
        assert!(table.prune_expired(t0 + STANDBY_PEER_TTL_MS, true));
        assert!(table.list_sorted().is_empty());
    }

    #[test]
    fn test_peer_table_enforces_max_peers_prunes_expired_and_allows_updates() {
        let mut table = PeerTable::new();
        let t0 = 100_000;
        let make_peer = |idx: usize, name: &str, last_seen_ms: i64| DiscoveredPeer {
            device_id: format!("peer-{idx:03}"),
            name: name.to_string(),
            platform: "windows".to_string(),
            tcp_port: 45881,
            cert_fp16: "0123456789abcdef".to_string(),
            lan_ips: vec![Ipv4Addr::new(192, 168, 31, (idx % 200 + 10) as u8)],
            caps: vec!["tls13".to_string()],
            last_seen_ms,
        };

        for idx in 0..MAX_PEERS {
            let last_seen = if idx == 0 { t0 } else { t0 + 5_000 };
            assert!(table.upsert_with_ttl(make_peer(idx, "Peer", last_seen), t0 + 5_000, false));
        }
        assert_eq!(table.list_sorted().len(), MAX_PEERS);

        // With all 64 peers still active at t0 + 11_000, 65th spoofed peer is dropped.
        assert!(!table.upsert_with_ttl(
            make_peer(MAX_PEERS, "Spoofed", t0 + 11_000),
            t0 + 11_000,
            false
        ));
        assert_eq!(table.list_sorted().len(), MAX_PEERS);
        assert!(!table.contains(&format!("peer-{MAX_PEERS:03}")));

        // Updates to an existing peer still succeed when the table is full.
        assert!(table.upsert_with_ttl(
            make_peer(1, "RenamedPeer", t0 + 11_000),
            t0 + 11_000,
            false
        ));
        assert_eq!(
            table
                .list_sorted()
                .iter()
                .find(|p| p.device_id == "peer-001")
                .map(|p| p.name.as_str()),
            Some("RenamedPeer")
        );

        // In standby mode (45s TTL), peer-000 is not expired at t0 + 12_000 so 65th is still dropped.
        assert!(!table.upsert_with_ttl(
            make_peer(MAX_PEERS, "SpoofedStandby", t0 + ACTIVE_PEER_TTL_MS),
            t0 + ACTIVE_PEER_TTL_MS,
            true
        ));
        assert_eq!(table.list_sorted().len(), MAX_PEERS);

        // In active mode (12s TTL), expired peer-000 is pruned first so the new peer fits.
        assert!(table.upsert_with_ttl(
            make_peer(MAX_PEERS, "FreshPeer", t0 + ACTIVE_PEER_TTL_MS),
            t0 + ACTIVE_PEER_TTL_MS,
            false
        ));
        assert_eq!(table.list_sorted().len(), MAX_PEERS);
        assert!(!table.contains("peer-000"));
        assert!(table.contains(&format!("peer-{MAX_PEERS:03}")));
    }

    #[test]
    fn test_encode_announce_packet_stays_within_512_bytes_even_for_long_name() {
        let self_id = "550e8400-e29b-41d4-a716-446655440000";
        let long_name = "流".repeat(200);
        let ips = [
            Ipv4Addr::new(192, 168, 31, 10),
            Ipv4Addr::new(10, 0, 0, 12),
            Ipv4Addr::new(172, 16, 5, 9),
            Ipv4Addr::new(8, 8, 8, 8),
        ];

        let encoded = encode_announce_packet(
            self_id,
            &long_name,
            45881,
            "a1b2c3d4e5f60718",
            &ips,
        )
        .expect("encode long announce");

        assert!(
            encoded.len() <= MAX_DISCOVERY_PACKET_BYTES,
            "encoded length {} exceeds {}",
            encoded.len(),
            MAX_DISCOVERY_PACKET_BYTES
        );
        let utf8 = std::str::from_utf8(&encoded).expect("valid utf-8 json");
        let parsed = parse_and_validate_packet(utf8.as_bytes(), "other-device", 12345)
            .expect("round-trip parse");
        match parsed {
            DiscoveryPacket::Announce(peer) => {
                assert_eq!(peer.device_id, self_id);
                assert!(!peer.name.is_empty());
                assert!(peer.name.chars().all(|c| c == '流' || c == '…'));
                assert_eq!(peer.tcp_port, 45881);
                assert_eq!(peer.cert_fp16, "a1b2c3d4e5f60718");
                assert_eq!(
                    peer.lan_ips,
                    vec![
                        Ipv4Addr::new(192, 168, 31, 10),
                        Ipv4Addr::new(10, 0, 0, 12),
                        Ipv4Addr::new(172, 16, 5, 9),
                    ]
                );
                assert_eq!(
                    peer.caps,
                    vec!["folder", "resume64m", "clipboard", "tls13"]
                );
            }
            other => panic!("expected Announce, got {other:?}"),
        }
    }
}
