use crate::config::{backup_corrupt, write_atomic};
use crate::storage::ssd_writer::{to_windows_extended_path, PART_SUFFIX};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const CHECKPOINT_BLOCK_BYTES: u64 = 64 * 1024 * 1024;
const LEDGER_FILE_NAME: &str = "resume_ledger.json";
const LEDGER_VERSION: u32 = 1;
const SECONDS_PER_DAY: u64 = 86_400;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResumeEntry {
    pub transfer_id: String,
    pub file_id: u32,
    pub rel_path: String,
    pub part_path: PathBuf,
    pub expected_size: u64,
    pub verified_bytes: u64,
    pub block_hashes: Vec<[u8; 32]>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanPart {
    pub path: PathBuf,
    pub size_bytes: u64,
    pub age_days: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LedgerEnvelope {
    version: u32,
    entries: Vec<ResumeEntry>,
}

pub struct ResumeLedger {
    ledger_path: PathBuf,
    entries: Vec<ResumeEntry>,
}

impl ResumeLedger {
    pub fn load_or_default(data_dir: &Path) -> Self {
        let ledger_path = data_dir.join(LEDGER_FILE_NAME);
        let raw = match fs::read_to_string(&ledger_path) {
            Ok(content) => content,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Self {
                    ledger_path,
                    entries: Vec::new(),
                };
            }
            Err(_) => {
                let _ = backup_corrupt(&ledger_path);
                return Self {
                    ledger_path,
                    entries: Vec::new(),
                };
            }
        };

        match serde_json::from_str::<LedgerEnvelope>(&raw) {
            Ok(env) if env.version == LEDGER_VERSION => Self {
                ledger_path,
                entries: env.entries,
            },
            _ => {
                let _ = backup_corrupt(&ledger_path);
                Self {
                    ledger_path,
                    entries: Vec::new(),
                }
            }
        }
    }

    pub fn get_entry(&self, transfer_id: &str, file_id: u32) -> Option<&ResumeEntry> {
        self.entries
            .iter()
            .find(|entry| entry.transfer_id == transfer_id && entry.file_id == file_id)
    }

    pub fn record_checkpoint(&mut self, entry: ResumeEntry) -> Result<(), String> {
        let mut next_entries = self.entries.clone();
        if let Some(slot) = next_entries
            .iter_mut()
            .find(|item| item.transfer_id == entry.transfer_id && item.file_id == entry.file_id)
        {
            *slot = entry;
        } else {
            next_entries.push(entry);
        }

        persist_entries(&self.ledger_path, &next_entries)?;
        self.entries = next_entries;
        Ok(())
    }

    pub fn remove_entry(&mut self, transfer_id: &str, file_id: u32) -> Result<(), String> {
        let Some(pos) = self
            .entries
            .iter()
            .position(|entry| entry.transfer_id == transfer_id && entry.file_id == file_id)
        else {
            return Ok(());
        };

        let mut next_entries = self.entries.clone();
        next_entries.remove(pos);
        persist_entries(&self.ledger_path, &next_entries)?;
        self.entries = next_entries;
        Ok(())
    }
}

fn persist_entries(ledger_path: &Path, entries: &[ResumeEntry]) -> Result<(), String> {
    let payload = LedgerEnvelope {
        version: LEDGER_VERSION,
        entries: entries.to_vec(),
    };
    let json = serde_json::to_vec_pretty(&payload)
        .map_err(|err| format!("序列化续传账本失败：{err}"))?;
    write_atomic(ledger_path, &json)
}

pub fn scan_orphan_parts(save_dir: &Path, older_than_days: u64) -> Vec<OrphanPart> {
    let threshold = Duration::from_secs(older_than_days.saturating_mul(SECONDS_PER_DAY));
    let now = SystemTime::now();
    let mut stack = vec![save_dir.to_path_buf()];
    let mut orphans = Vec::new();

    while let Some(dir) = stack.pop() {
        let Ok(read_dir) = fs::read_dir(to_windows_extended_path(&dir)) else {
            continue;
        };

        for item in read_dir.flatten() {
            let file_name = item.file_name();
            let entry_path = dir.join(&file_name);
            let Ok(meta) = fs::symlink_metadata(to_windows_extended_path(&entry_path)) else {
                continue;
            };
            let file_type = meta.file_type();
            // Do not traverse symlinks/junctions to stay strictly within save_dir.
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                stack.push(entry_path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }

            let is_part = file_name
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(PART_SUFFIX);
            if !is_part {
                continue;
            }

            let Ok(modified) = meta.modified() else {
                continue;
            };
            let Ok(elapsed) = now.duration_since(modified) else {
                continue;
            };
            if elapsed > threshold {
                orphans.push(OrphanPart {
                    path: entry_path,
                    size_bytes: meta.len(),
                    age_days: elapsed.as_secs() / SECONDS_PER_DAY,
                });
            }
        }
    }

    orphans.sort_by(|a, b| b.age_days.cmp(&a.age_days).then_with(|| a.path.cmp(&b.path)));
    orphans
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::time::{Duration, SystemTime};
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("liuxia-ledger-{}-{}", label, Uuid::new_v4()));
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

    fn set_file_mtime(path: &Path, mtime: SystemTime) {
        let file = OpenOptions::new()
            .write(true)
            .open(path)
            .expect("open file to set mtime");
        file.set_modified(mtime).expect("set file modified time");
    }

    #[test]
    fn test_orphan_part_scanner_finds_old_parts_only() {
        let dir = TempDirGuard::new("orphans");
        let nested = dir.path().join("nested").join("sub");
        fs::create_dir_all(&nested).expect("create nested dir");

        let old_part = nested.join("movie.mkv.liuxia.part");
        let recent_part = dir.path().join("active.zip.liuxia.part");
        let old_normal = dir.path().join("keep.mkv");

        fs::write(&old_part, vec![1u8; 4096]).expect("write old part");
        fs::write(&recent_part, vec![2u8; 2048]).expect("write recent part");
        fs::write(&old_normal, vec![3u8; 1024]).expect("write normal file");

        let now = SystemTime::now();
        let nine_days_ago = now - Duration::from_secs(9 * 86_400);
        let two_days_ago = now - Duration::from_secs(2 * 86_400);

        set_file_mtime(&old_part, nine_days_ago);
        set_file_mtime(&recent_part, two_days_ago);
        set_file_mtime(&old_normal, nine_days_ago);

        let orphans = scan_orphan_parts(dir.path(), 7);
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].path, old_part);
        assert_eq!(orphans[0].size_bytes, 4096);
        assert!(
            orphans[0].age_days >= 8,
            "unexpected age_days: {}",
            orphans[0].age_days
        );
    }

    #[test]
    fn test_resume_ledger_persists_reloads_and_removes_entries() {
        let dir = TempDirGuard::new("persist");
        let mut ledger = ResumeLedger::load_or_default(dir.path());
        assert!(ledger.get_entry("tx-1", 7).is_none());

        let hash0 = [0xABu8; 32];
        let entry = ResumeEntry {
            transfer_id: "tx-1".to_string(),
            file_id: 7,
            rel_path: "docs/archive.bin".to_string(),
            part_path: dir.path().join("docs").join("archive.bin.liuxia.part"),
            expected_size: 2 * CHECKPOINT_BLOCK_BYTES,
            verified_bytes: CHECKPOINT_BLOCK_BYTES,
            block_hashes: vec![hash0],
            updated_at_ms: 1_767_000_000_000,
        };
        ledger
            .record_checkpoint(entry.clone())
            .expect("record checkpoint");

        let reloaded = ResumeLedger::load_or_default(dir.path());
        assert_eq!(reloaded.get_entry("tx-1", 7), Some(&entry));

        let mut updated = entry.clone();
        updated.verified_bytes = 2 * CHECKPOINT_BLOCK_BYTES;
        updated.block_hashes.push([0xCDu8; 32]);
        let mut ledger2 = reloaded;
        ledger2
            .record_checkpoint(updated.clone())
            .expect("update checkpoint");
        assert_eq!(ledger2.get_entry("tx-1", 7), Some(&updated));

        ledger2.remove_entry("tx-1", 7).expect("remove entry");
        let reloaded_after_remove = ResumeLedger::load_or_default(dir.path());
        assert!(reloaded_after_remove.get_entry("tx-1", 7).is_none());
    }

    #[test]
    fn test_resume_ledger_recovers_from_corrupt_file() {
        let dir = TempDirGuard::new("corrupt");
        let ledger_path = dir.path().join("resume_ledger.json");
        fs::write(&ledger_path, "{broken-json").expect("write corrupt ledger");

        let ledger = ResumeLedger::load_or_default(dir.path());
        assert!(ledger.get_entry("tx-1", 1).is_none());
        assert!(dir.path().join("resume_ledger.json.bak").exists());
    }
}
