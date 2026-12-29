use crate::config::{backup_corrupt, write_atomic};
use hkdf::Hkdf;
use rcgen::{
    date_time_ymd, CertificateParams, DnType, ExtendedKeyUsagePurpose, KeyPair, KeyUsagePurpose,
    PKCS_ECDSA_P256_SHA256,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const IDENTITY_FILE_NAME: &str = "identity.json";
const TRUSTED_PEERS_FILE_NAME: &str = "trusted_peers.json";
const SAS_HKDF_INFO: &[u8] = b"LIUXIA-LAN2-SAS-V1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceIdentity {
    pub device_id: String,
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub cert_sha256: String,
    pub cert_fp16: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct PersistedIdentity {
    device_id: String,
    cert_der_hex: String,
    key_der_hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedPeer {
    #[serde(alias = "device_id")]
    pub device_id: String,
    #[serde(alias = "display_name")]
    pub display_name: String,
    pub platform: String,
    #[serde(alias = "cert_sha256")]
    pub cert_sha256: String,
    #[serde(alias = "auto_accept")]
    pub auto_accept: bool,
    #[serde(alias = "sync_clipboard")]
    pub sync_clipboard: bool,
    #[serde(alias = "last_seen_ms")]
    pub last_seen_ms: i64,
}

#[derive(Debug, Clone)]
pub struct TrustStore {
    path: PathBuf,
    peers: BTreeMap<String, TrustedPeer>,
}

pub fn load_or_create_identity(data_dir: &Path) -> Result<DeviceIdentity, String> {
    let path = data_dir.join(IDENTITY_FILE_NAME);
    match fs::read_to_string(&path) {
        Ok(raw) => {
            let parsed = (|| -> Result<DeviceIdentity, String> {
                let persisted: PersistedIdentity = serde_json::from_str(&raw)
                    .map_err(|err| format!("解析设备身份文件失败 ({}): {err}", path.display()))?;
                let device_id = persisted.device_id.trim().to_string();
                if device_id.is_empty() {
                    return Err("设备身份文件中的 device_id 为空".to_string());
                }
                let cert_der = hex::decode(persisted.cert_der_hex.trim())
                    .map_err(|err| format!("解析设备证书十六进制失败: {err}"))?;
                let key_der = hex::decode(persisted.key_der_hex.trim())
                    .map_err(|err| format!("解析设备私钥十六进制失败: {err}"))?;
                if cert_der.is_empty() || key_der.is_empty() {
                    return Err("设备证书或私钥为空".to_string());
                }
                let _ = KeyPair::try_from(key_der.as_slice())
                    .map_err(|err| format!("校验设备私钥失败: {err}"))?;

                let cert_sha256 = sha256_hex(&cert_der);
                let cert_fp16 = cert_sha256[..16].to_string();
                Ok(DeviceIdentity {
                    device_id,
                    cert_der,
                    key_der,
                    cert_sha256,
                    cert_fp16,
                })
            })();
            match parsed {
                Ok(id) => Ok(id),
                Err(_) => {
                    let _ = backup_corrupt(&path);
                    create_and_save_identity(&path)
                }
            }
        }
        Err(err) if err.kind() == ErrorKind::NotFound => create_and_save_identity(&path),
        Err(_) => {
            let _ = backup_corrupt(&path);
            create_and_save_identity(&path)
        }
    }
}

fn create_and_save_identity(path: &Path) -> Result<DeviceIdentity, String> {
    let device_id = Uuid::new_v4().to_string();
    let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)
        .map_err(|err| format!("生成 ECDSA P-256 密钥失败: {err}"))?;

    let mut params = CertificateParams::new(vec![format!("{device_id}.liuxia.local")])
        .map_err(|err| format!("初始化证书参数失败: {err}"))?;
    params
        .distinguished_name
        .push(DnType::CommonName, format!("liuxia-{}", &device_id[..8]));
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![
        ExtendedKeyUsagePurpose::ServerAuth,
        ExtendedKeyUsagePurpose::ClientAuth,
    ];

    let (year, month, day) = current_utc_ymd();
    let safe_day = day.min(28);
    params.not_before = date_time_ymd(year - 1, month, safe_day);
    params.not_after = date_time_ymd(year + 10, month, safe_day);

    let cert = params
        .self_signed(&key_pair)
        .map_err(|err| format!("签发设备自签名证书失败: {err}"))?;

    let cert_der = cert.der().to_vec();
    let key_der = key_pair.serialize_der();
    let cert_sha256 = sha256_hex(&cert_der);
    let cert_fp16 = cert_sha256[..16].to_string();

    let persisted = PersistedIdentity {
        device_id: device_id.clone(),
        cert_der_hex: hex::encode(&cert_der),
        key_der_hex: hex::encode(&key_der),
    };
    let json = serde_json::to_vec_pretty(&persisted)
        .map_err(|err| format!("序列化设备身份失败: {err}"))?;
    write_atomic(path, &json)?;

    Ok(DeviceIdentity {
        device_id,
        cert_der,
        key_der,
        cert_sha256,
        cert_fp16,
    })
}

pub fn derive_sas_6(
    cert_sha256_a: &str,
    cert_sha256_b: &str,
    nonce_a: &[u8; 32],
    nonce_b: &[u8; 32],
) -> String {
    let fp_a = cert_sha256_a.trim().to_ascii_lowercase();
    let fp_b = cert_sha256_b.trim().to_ascii_lowercase();
    let ((first_fp, first_nonce), (second_fp, second_nonce)) =
        if (fp_a.as_str(), nonce_a.as_slice()) <= (fp_b.as_str(), nonce_b.as_slice()) {
            ((fp_a.as_str(), nonce_a), (fp_b.as_str(), nonce_b))
        } else {
            ((fp_b.as_str(), nonce_b), (fp_a.as_str(), nonce_a))
        };

    let mut salt = Vec::with_capacity(first_fp.len() + second_fp.len());
    salt.extend_from_slice(first_fp.as_bytes());
    salt.extend_from_slice(second_fp.as_bytes());

    let mut ikm = [0u8; 64];
    ikm[..32].copy_from_slice(first_nonce);
    ikm[32..].copy_from_slice(second_nonce);

    let hk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut okm = [0u8; 4];
    hk.expand(SAS_HKDF_INFO, &mut okm)
        .expect("HKDF-SHA256 expand for 4 bytes never fails");
    let code = u32::from_be_bytes(okm) % 1_000_000;
    format!("{code:06}")
}

impl TrustStore {
    pub fn load_or_default(data_dir: &Path) -> (Self, bool) {
        let path = data_dir.join(TRUSTED_PEERS_FILE_NAME);
        let raw = match fs::read_to_string(&path) {
            Ok(content) => content,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return (
                    Self {
                        path,
                        peers: BTreeMap::new(),
                    },
                    false,
                );
            }
            Err(_) => {
                let _ = backup_corrupt(&path);
                return (
                    Self {
                        path,
                        peers: BTreeMap::new(),
                    },
                    true,
                );
            }
        };

        let Ok(list) = serde_json::from_str::<Vec<TrustedPeer>>(&raw) else {
            let _ = backup_corrupt(&path);
            return (
                Self {
                    path,
                    peers: BTreeMap::new(),
                },
                true,
            );
        };

        let mut peers = BTreeMap::new();
        for mut peer in list {
            peer.device_id = peer.device_id.trim().to_string();
            peer.cert_sha256 = peer.cert_sha256.trim().to_ascii_lowercase();
            if peer.device_id.is_empty() || !is_sha256_hex(&peer.cert_sha256) {
                let _ = backup_corrupt(&path);
                return (
                    Self {
                        path,
                        peers: BTreeMap::new(),
                    },
                    true,
                );
            }
            peers.insert(peer.device_id.clone(), peer);
        }

        (Self { path, peers }, false)
    }

    pub fn upsert_peer(&mut self, mut peer: TrustedPeer) -> Result<(), String> {
        peer.device_id = peer.device_id.trim().to_string();
        peer.cert_sha256 = peer.cert_sha256.trim().to_ascii_lowercase();
        if peer.device_id.is_empty() {
            return Err("设备 ID 不能为空".to_string());
        }
        if !is_sha256_hex(&peer.cert_sha256) {
            return Err("设备证书 SHA-256 指纹格式无效（需为 64 位十六进制）".to_string());
        }

        let mut next = self.peers.clone();
        next.insert(peer.device_id.clone(), peer);
        self.persist_map(&next)?;
        self.peers = next;
        Ok(())
    }

    pub fn verify_fingerprint(&self, device_id: &str, cert_sha256: &str) -> bool {
        let Some(peer) = self.peers.get(device_id.trim()) else {
            return false;
        };
        let normalized = cert_sha256.trim().to_ascii_lowercase();
        constant_time_eq(peer.cert_sha256.as_bytes(), normalized.as_bytes())
    }

    pub fn set_auto_accept(&mut self, device_id: &str, enabled: bool) -> Result<(), String> {
        let key = device_id.trim();
        let mut next = self.peers.clone();
        let Some(peer) = next.get_mut(key) else {
            return Err(format!("未找到信任设备: {key}"));
        };
        peer.auto_accept = enabled;
        self.persist_map(&next)?;
        self.peers = next;
        Ok(())
    }

    pub fn set_sync_clipboard(&mut self, device_id: &str, enabled: bool) -> Result<(), String> {
        let key = device_id.trim();
        let mut next = self.peers.clone();
        let Some(peer) = next.get_mut(key) else {
            return Err(format!("未找到信任设备: {key}"));
        };
        peer.sync_clipboard = enabled;
        self.persist_map(&next)?;
        self.peers = next;
        Ok(())
    }

    pub fn revoke_peer(&mut self, device_id: &str) -> Result<bool, String> {
        let key = device_id.trim();
        if !self.peers.contains_key(key) {
            return Ok(false);
        }
        let mut next = self.peers.clone();
        next.remove(key);
        self.persist_map(&next)?;
        self.peers = next;
        Ok(true)
    }

    pub fn list_peers(&self) -> Vec<TrustedPeer> {
        let mut list: Vec<TrustedPeer> = self.peers.values().cloned().collect();
        list.sort_by(|a, b| {
            b.last_seen_ms
                .cmp(&a.last_seen_ms)
                .then_with(|| a.device_id.cmp(&b.device_id))
        });
        list
    }

    fn persist_map(&self, peers: &BTreeMap<String, TrustedPeer>) -> Result<(), String> {
        let list: Vec<&TrustedPeer> = peers.values().collect();
        let json = serde_json::to_vec_pretty(&list)
            .map_err(|err| format!("序列化信任设备列表失败: {err}"))?;
        write_atomic(&self.path, &json)
    }
}

fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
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

/// Converts current Unix epoch time to UTC `(year, month, day)` using Howard Hinnant's
/// `civil_from_days` algorithm so certificate validity requires no extra datetime crate.
fn current_utc_ymd() -> (i32, u8, u8) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m as u8, d as u8)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("liuxia-test-{}-{}", label, Uuid::new_v4()));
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

    #[test]
    fn test_identity_persists_ecdsa_p256_cert_across_reloads() {
        let dir = TempDirGuard::new("identity");
        let first = load_or_create_identity(dir.path()).expect("create identity");
        assert!(!first.device_id.is_empty());
        assert_eq!(first.cert_sha256.len(), 64);
        assert!(first
            .cert_sha256
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(first.cert_fp16.len(), 16);
        assert_eq!(first.cert_fp16, &first.cert_sha256[..16]);
        assert!(!first.cert_der.is_empty());
        assert!(!first.key_der.is_empty());

        let second = load_or_create_identity(dir.path()).expect("reload identity");
        assert_eq!(second, first);
    }

    #[test]
    fn test_derive_sas_6_is_symmetric_and_6_digits() {
        let fp_a = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let fp_b = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
        let nonce_a = [0x11u8; 32];
        let nonce_b = [0x22u8; 32];

        let sas_ab = derive_sas_6(fp_a, fp_b, &nonce_a, &nonce_b);
        let sas_ba = derive_sas_6(fp_b, fp_a, &nonce_b, &nonce_a);
        assert_eq!(sas_ab, sas_ba);
        assert_eq!(sas_ab.len(), 6);
        assert!(sas_ab.bytes().all(|b| b.is_ascii_digit()));

        let sas_upper = derive_sas_6(&fp_a.to_ascii_uppercase(), fp_b, &nonce_a, &nonce_b);
        assert_eq!(sas_upper, sas_ab);

        let mut nonce_a_changed = nonce_a;
        nonce_a_changed[0] ^= 0x01;
        assert_ne!(derive_sas_6(fp_a, fp_b, &nonce_a_changed, &nonce_b), sas_ab);

        let fp_c = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        assert_ne!(derive_sas_6(fp_a, fp_c, &nonce_a, &nonce_b), sas_ab);
    }

    #[test]
    fn test_trust_store_tofu_and_corrupt_recovery() {
        let dir = TempDirGuard::new("trust");
        let (mut store, recovered) = TrustStore::load_or_default(dir.path());
        assert!(!recovered);
        assert!(store.list_peers().is_empty());

        let fp_ok = "a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718";
        let fp_bad = "0000000000000000000000000000000000000000000000000000000000000000";
        let peer = TrustedPeer {
            device_id: "peer-1".to_string(),
            display_name: "测试手机".to_string(),
            platform: "android".to_string(),
            cert_sha256: fp_ok.to_string(),
            auto_accept: false,
            sync_clipboard: false,
            last_seen_ms: 1700000000000,
        };
        store.upsert_peer(peer).expect("upsert peer");
        assert!(store.verify_fingerprint("peer-1", fp_ok));
        assert!(store.verify_fingerprint("peer-1", &fp_ok.to_ascii_uppercase()));
        assert!(!store.verify_fingerprint("peer-1", fp_bad));
        assert!(!store.verify_fingerprint("unknown", fp_ok));

        store
            .set_auto_accept("peer-1", true)
            .expect("set auto_accept");
        store
            .set_sync_clipboard("peer-1", true)
            .expect("set sync_clipboard");

        let (reloaded, recovered2) = TrustStore::load_or_default(dir.path());
        assert!(!recovered2);
        let peers = reloaded.list_peers();
        assert_eq!(peers.len(), 1);
        assert!(peers[0].auto_accept);
        assert!(peers[0].sync_clipboard);

        let mut store2 = reloaded;
        assert!(store2.revoke_peer("peer-1").expect("revoke existing"));
        assert!(!store2.revoke_peer("peer-1").expect("revoke missing"));
        assert!(store2.list_peers().is_empty());

        let trust_file = dir.path().join("trusted_peers.json");
        fs::write(&trust_file, "{bad-json").expect("write corrupted trust file");
        let (recovered_store, was_recovered) = TrustStore::load_or_default(dir.path());
        assert!(was_recovered);
        assert!(recovered_store.list_peers().is_empty());
        let bak_file = dir.path().join("trusted_peers.json.bak");
        assert!(bak_file.exists());
        assert_eq!(
            fs::read_to_string(&bak_file).expect("read trust bak"),
            "{bad-json"
        );
    }

    #[test]
    fn test_corrupted_identity_recovers_and_backs_up() {
        let dir = std::env::temp_dir().join(format!(
            "liuxia-id-corrupt-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let id_file = dir.join(IDENTITY_FILE_NAME);
        fs::write(&id_file, "{corrupt-identity").expect("write corrupt identity");
        let id = load_or_create_identity(&dir).expect("corrupt identity regenerates");
        assert_eq!(id.cert_sha256.len(), 64);
        assert!(dir.join("identity.json.bak").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
