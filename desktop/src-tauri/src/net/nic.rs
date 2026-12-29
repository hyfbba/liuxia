use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::net::Ipv4Addr;

const VIRTUAL_ADAPTER_KEYWORDS: &[&str] = &[
    "vethernet",
    "wsl",
    "vmware",
    "virtualbox",
    "tailscale",
    "zerotier",
    "clash",
    "mihomo",
    "wintun",
    "tap-windows",
    "docker",
    "hyper-v",
];

const MAX_CANDIDATE_NICS: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NicKind {
    Ethernet,
    Wifi,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanNic {
    pub name: String,
    pub description: String,
    pub ip: Ipv4Addr,
    pub netmask: Ipv4Addr,
    pub broadcast: Ipv4Addr,
    pub link_speed_mbps: u64,
    pub kind: NicKind,
}

/// Strictly accepts only RFC 1918 private LAN IPv4 addresses (`10.0.0.0/8`,
/// `172.16.0.0/12`, `192.168.0.0/16`), rejecting loopback, link-local,
/// proxy TUN (`198.18.0.0/15`), multicast, and public IPv4 ranges.
pub fn is_private_lan_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
}

/// Returns true when the adapter friendly name or description matches known
/// virtual, container, hypervisor, or VPN/proxy tunnel interfaces.
pub fn is_virtual_adapter_label(name: &str, description: &str) -> bool {
    let name_lower = name.to_ascii_lowercase();
    let desc_lower = description.to_ascii_lowercase();
    VIRTUAL_ADAPTER_KEYWORDS
        .iter()
        .any(|kw| name_lower.contains(kw) || desc_lower.contains(kw))
}

fn nic_rank_tier(nic: &LanNic) -> u8 {
    match (nic.kind, nic.link_speed_mbps) {
        (NicKind::Ethernet, speed) if speed >= 1_000 => 4,
        (NicKind::Wifi, speed) if speed >= 433 => 3,
        (NicKind::Wifi, _) => 2,
        (NicKind::Ethernet, _) => 1,
        (NicKind::Other, _) => 0,
    }
}

/// Filters out non-RFC1918 and virtual/VPN adapters, ranks physical adapters
/// (`Gigabit+ Ethernet > 5 GHz Wi-Fi > regular Wi-Fi > Fast Ethernet > other`),
/// deduplicates by IP, and returns at most the top 3 candidates.
pub fn rank_and_filter_nics(candidates: Vec<LanNic>) -> Vec<LanNic> {
    let mut filtered: Vec<LanNic> = candidates
        .into_iter()
        .filter(|nic| {
            is_private_lan_ipv4(nic.ip) && !is_virtual_adapter_label(&nic.name, &nic.description)
        })
        .collect();

    filtered.sort_by(|a, b| {
        nic_rank_tier(b)
            .cmp(&nic_rank_tier(a))
            .then_with(|| b.link_speed_mbps.cmp(&a.link_speed_mbps))
            .then_with(|| a.ip.cmp(&b.ip))
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut seen_ips = HashSet::new();
    filtered.retain(|nic| seen_ips.insert(nic.ip));
    filtered.truncate(MAX_CANDIDATE_NICS);
    filtered
}

/// Enumerates active physical RFC 1918 LAN IPv4 interfaces via Win32
/// `GetAdaptersAddresses`, ranked and capped to at most 3 candidates.
#[cfg(windows)]
pub fn enumerate_physical_lan_nics() -> Vec<LanNic> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::null;
    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_INCLUDE_PREFIX, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    const IF_OPER_STATUS_UP: i32 = 1;
    const IF_TYPE_ETHERNET_CSMACD: u32 = 6;
    const IF_TYPE_IEEE80211: u32 = 71;
    const MAX_BUF_BYTES: u32 = 16 * 1024 * 1024;

    let mut buf_len: u32 = 16 * 1024;
    let mut buf: Vec<u64> = Vec::new();
    let mut status = ERROR_BUFFER_OVERFLOW;

    for _ in 0..3 {
        if buf_len == 0 || buf_len > MAX_BUF_BYTES {
            return Vec::new();
        }
        buf.resize((buf_len as usize + 7) / 8, 0);
        let ptr = buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH;
        // SAFETY: `buf` is 8-byte aligned and sized for at least `buf_len` bytes.
        status = unsafe {
            GetAdaptersAddresses(
                AF_INET as u32,
                GAA_FLAG_INCLUDE_PREFIX,
                null::<c_void>(),
                ptr,
                &mut buf_len,
            )
        };
        if status != ERROR_BUFFER_OVERFLOW {
            break;
        }
    }

    if status != NO_ERROR || buf.is_empty() {
        return Vec::new();
    }

    let mut candidates = Vec::new();
    let mut adapter_ptr = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;

    while !adapter_ptr.is_null() {
        // SAFETY: `adapter_ptr` walks the null-terminated linked list populated inside `buf`.
        let adapter = unsafe { &*adapter_ptr };
        if adapter.OperStatus == IF_OPER_STATUS_UP {
            let kind = match adapter.IfType {
                IF_TYPE_ETHERNET_CSMACD => NicKind::Ethernet,
                IF_TYPE_IEEE80211 => NicKind::Wifi,
                _ => NicKind::Other,
            };
            let name = unsafe { pwstr_to_string(adapter.FriendlyName) };
            let description = unsafe { pwstr_to_string(adapter.Description) };
            let link_speed_mbps = if adapter.TransmitLinkSpeed == u64::MAX {
                0
            } else {
                adapter.TransmitLinkSpeed / 1_000_000
            };

            let mut ua_ptr = adapter.FirstUnicastAddress;
            while !ua_ptr.is_null() {
                // SAFETY: `ua_ptr` walks the adapter's unicast address linked list inside `buf`.
                let ua = unsafe { &*ua_ptr };
                if !ua.Address.lpSockaddr.is_null()
                    && usize::try_from(ua.Address.iSockaddrLength)
                        .is_ok_and(|n| n >= size_of::<SOCKADDR_IN>())
                {
                    // SAFETY: Length check above ensures at least `size_of::<SOCKADDR_IN>()` bytes
                    // are readable, and `read_unaligned` avoids assuming `SOCKADDR_IN` alignment.
                    let sockaddr_in = unsafe {
                        std::ptr::read_unaligned(ua.Address.lpSockaddr.cast::<SOCKADDR_IN>())
                    };
                    if sockaddr_in.sin_family == AF_INET {
                        let raw_ip = unsafe { sockaddr_in.sin_addr.S_un.S_addr };
                        let ip = Ipv4Addr::from(raw_ip.to_ne_bytes());
                        let prefix_len = ua.OnLinkPrefixLength.min(32);
                        let mask_u32 = if prefix_len == 0 {
                            0
                        } else {
                            u32::MAX << (32 - prefix_len)
                        };
                        let netmask = Ipv4Addr::from(mask_u32);
                        let broadcast = Ipv4Addr::from(u32::from(ip) | !mask_u32);
                        candidates.push(LanNic {
                            name: name.clone(),
                            description: description.clone(),
                            ip,
                            netmask,
                            broadcast,
                            link_speed_mbps,
                            kind,
                        });
                    }
                }
                ua_ptr = ua.Next;
            }
        }
        adapter_ptr = adapter.Next;
    }

    rank_and_filter_nics(candidates)
}

#[cfg(not(windows))]
pub fn enumerate_physical_lan_nics() -> Vec<LanNic> {
    Vec::new()
}

#[cfg(windows)]
unsafe fn pwstr_to_string(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    const MAX_UTF16_UNITS: usize = 1024;
    let mut len = 0usize;
    while len < MAX_UTF16_UNITS && *ptr.add(len) != 0 {
        len += 1;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    String::from_utf16_lossy(slice)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_nic(
        name: &str,
        description: &str,
        ip: [u8; 4],
        link_speed_mbps: u64,
        kind: NicKind,
    ) -> LanNic {
        LanNic {
            name: name.to_string(),
            description: description.to_string(),
            ip: Ipv4Addr::from(ip),
            netmask: Ipv4Addr::new(255, 255, 255, 0),
            broadcast: Ipv4Addr::new(ip[0], ip[1], ip[2], 255),
            link_speed_mbps,
            kind,
        }
    }

    #[test]
    fn test_nic_filter_drops_virtual_vpn_and_prefers_gigabit_ethernet() {
        assert!(is_private_lan_ipv4(Ipv4Addr::new(192, 168, 31, 10)));
        assert!(is_private_lan_ipv4(Ipv4Addr::new(10, 0, 0, 5)));
        assert!(is_private_lan_ipv4(Ipv4Addr::new(172, 16, 0, 1)));
        assert!(is_private_lan_ipv4(Ipv4Addr::new(172, 31, 255, 254)));

        assert!(!is_private_lan_ipv4(Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(169, 254, 1, 2)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(198, 18, 0, 1)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(198, 19, 255, 254)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(8, 8, 8, 8)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(172, 15, 255, 255)));
        assert!(!is_private_lan_ipv4(Ipv4Addr::new(172, 32, 0, 1)));

        for label in [
            "vEthernet (WSL)",
            "VMware Network Adapter VMnet8",
            "VirtualBox Host-Only Ethernet Adapter",
            "Tailscale Tunnel",
            "ZeroTier Virtual Port",
            "Clash Meta Tunnel",
            "Mihomo TUN",
            "Wintun Userspace Tunnel",
            "TAP-Windows Adapter V9",
            "DockerNAT",
            "Hyper-V Virtual Ethernet Adapter",
        ] {
            assert!(
                is_virtual_adapter_label(label, ""),
                "expected virtual adapter rejected: {label}"
            );
            assert!(
                is_virtual_adapter_label("Ethernet", label),
                "expected virtual description rejected: {label}"
            );
        }

        assert!(!is_virtual_adapter_label(
            "以太网",
            "Realtek Gaming 2.5GbE Family Controller"
        ));
        assert!(!is_virtual_adapter_label(
            "WLAN",
            "Intel(R) Wi-Fi 6E AX211 160MHz"
        ));

        let candidates = vec![
            make_nic(
                "Clash",
                "Mihomo Wintun Tunnel",
                [198, 18, 0, 1],
                1000,
                NicKind::Other,
            ),
            make_nic(
                "vEthernet (WSL)",
                "Hyper-V Virtual Ethernet Adapter",
                [172, 24, 16, 1],
                10000,
                NicKind::Ethernet,
            ),
            make_nic(
                "VMware Network Adapter VMnet8",
                "VMware Virtual Ethernet Adapter",
                [192, 168, 184, 1],
                100,
                NicKind::Ethernet,
            ),
            make_nic(
                "本地连接",
                "Link-local adapter",
                [169, 254, 1, 2],
                1000,
                NicKind::Ethernet,
            ),
            make_nic("Public", "WAN NIC", [8, 8, 8, 8], 1000, NicKind::Ethernet),
            make_nic(
                "WLAN",
                "Intel Wi-Fi 6",
                [192, 168, 31, 50],
                300,
                NicKind::Wifi,
            ),
            make_nic(
                "以太网",
                "Realtek PCIe GbE Family Controller",
                [192, 168, 31, 10],
                1000,
                NicKind::Ethernet,
            ),
            make_nic(
                "WLAN 2",
                "USB 5GHz Wi-Fi",
                [192, 168, 31, 60],
                866,
                NicKind::Wifi,
            ),
            make_nic(
                "USB Ethernet",
                "ASIX USB to Fast Ethernet",
                [10, 10, 0, 2],
                100,
                NicKind::Ethernet,
            ),
            make_nic(
                "Other Physical",
                "Thunderbolt Bridge",
                [10, 10, 0, 3],
                100,
                NicKind::Other,
            ),
        ];

        let ranked = rank_and_filter_nics(candidates);
        assert_eq!(ranked.len(), 3, "should cap to top 3 candidate LAN IPs");
        assert_eq!(ranked[0].ip, Ipv4Addr::new(192, 168, 31, 10));
        assert_eq!(ranked[1].ip, Ipv4Addr::new(192, 168, 31, 60));
        assert_eq!(ranked[2].ip, Ipv4Addr::new(192, 168, 31, 50));
    }
}
