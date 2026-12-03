use std::collections::BTreeMap;
use std::io::{ErrorKind, Read};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::api::{KiwoomEnvironment, MarginPolicy};
use crate::kiwoom::key_file::KeyId;
use crate::kiwoom::private_file::{FileError, PrivateFile, parse_stamped, render_stamped};

pub const ORDER_SWITCH_FILE_NAME: &str = "kiwoom-orders.json";
const UNOWNED_LEGACY_KEY: &str = "market";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchRecord {
    pub enabled: bool,
    pub salt: String,
    #[serde(default)]
    pub account_ref: Option<String>,
    #[serde(default, rename = "accountNumberTail")]
    pub account_tail: Option<String>,
    #[serde(default, rename = "accountTail", skip_serializing_if = "Option::is_none")]
    pub legacy_product_tail: Option<String>,
    #[serde(default)]
    pub confirm_won: Option<u64>,
    #[serde(default)]
    pub cap_won: Option<u64>,
    #[serde(default)]
    pub margin_policy: MarginPolicy,
}

impl SwitchRecord {
    fn is_usable(&self) -> bool {
        !self.salt.is_empty() && !(self.enabled && (self.account_ref.is_none() || (self.account_tail.is_none() && self.legacy_product_tail.is_none())))
    }
}

#[derive(Serialize, Deserialize)]
struct KeyedRecords {
    keys: BTreeMap<String, SwitchRecord>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum StoredRecords {
    Keyed(KeyedRecords),
    Legacy(SwitchRecord),
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    inode: u64,
    len: u64,
    modified: (i64, i64),
    changed: (i64, i64),
    mode: u32,
    dir_mode: u32,
}

impl FileStamp {
    fn from_metadata(file_meta: &std::fs::Metadata, dir_meta: &std::fs::Metadata) -> Option<Self> {
        let mode = file_meta.permissions().mode() & 0o777;
        let dir_mode = dir_meta.permissions().mode() & 0o777;
        if (mode & 0o077) != 0 || (dir_mode & 0o077) != 0 {
            return None;
        }
        Some(FileStamp {
            inode: file_meta.ino(),
            len: file_meta.len(),
            modified: (file_meta.mtime(), file_meta.mtime_nsec()),
            changed: (file_meta.ctime(), file_meta.ctime_nsec()),
            mode,
            dir_mode,
        })
    }
}

struct CachedFile {
    stamp: Option<FileStamp>,
    legacy_key: String,
    records: BTreeMap<String, SwitchRecord>,
}

enum StampProbe {
    Valid(Option<FileStamp>),
    NeedsRead,
}

fn probe_stamp_sync(path: &Path, dir: &Path) -> StampProbe {
    let file_meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return StampProbe::Valid(None),
        Err(_) => return StampProbe::NeedsRead,
    };
    let Ok(dir_meta) = std::fs::metadata(dir) else { return StampProbe::NeedsRead };
    match FileStamp::from_metadata(&file_meta, &dir_meta) {
        Some(stamp) => StampProbe::Valid(Some(stamp)),
        None => StampProbe::NeedsRead,
    }
}

async fn probe_stamp_async(path: &Path, dir: &Path) -> StampProbe {
    let file_meta = match tokio::fs::metadata(path).await {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return StampProbe::Valid(None),
        Err(_) => return StampProbe::NeedsRead,
    };
    let Ok(dir_meta) = tokio::fs::metadata(dir).await else { return StampProbe::NeedsRead };
    match FileStamp::from_metadata(&file_meta, &dir_meta) {
        Some(stamp) => StampProbe::Valid(Some(stamp)),
        None => StampProbe::NeedsRead,
    }
}

enum Backing {
    File { file: PrivateFile, environment: KiwoomEnvironment, cache: Mutex<Option<CachedFile>> },
    Memory(Mutex<BTreeMap<String, SwitchRecord>>),
}

pub struct SwitchStore {
    backing: Backing,
    legacy_owner: Mutex<Option<KeyId>>,
    writing: Mutex<()>,
}

impl SwitchStore {
    pub fn file(file: PrivateFile, environment: KiwoomEnvironment) -> SwitchStore {
        SwitchStore { backing: Backing::File { file, environment, cache: Mutex::new(None) }, legacy_owner: Mutex::new(None), writing: Mutex::new(()) }
    }

    pub fn memory() -> SwitchStore {
        SwitchStore { backing: Backing::Memory(Mutex::new(BTreeMap::new())), legacy_owner: Mutex::new(None), writing: Mutex::new(()) }
    }

    pub fn claim_legacy(&self, key: &KeyId) {
        self.legacy_owner.lock().expect("옛 스위치 주인 잠금").get_or_insert_with(|| key.clone());
        self.invalidate_cache();
        if let Err(e) = self.move_legacy_to_keyed() {
            tracing::warn!(error = %e, "옛 주문 사용 스위치 파일을 키별 칸으로 옮기지 못했습니다");
        }
    }

    fn invalidate_cache(&self) {
        if let Backing::File { cache, .. } = &self.backing {
            *cache.lock().expect("주문 스위치 캐시 잠금") = None;
        }
    }

    fn move_legacy_to_keyed(&self) -> Result<(), FileError> {
        let Backing::File { file, environment, .. } = &self.backing else { return Ok(()) };
        let Some(text) = file.read()? else { return Ok(()) };
        let Ok((stored, StoredRecords::Legacy(_))) = parse_stamped::<StoredRecords>(&text) else { return Ok(()) };
        if stored != *environment {
            return Ok(());
        }
        self.update(|_| {})
    }

    fn legacy_key(&self) -> String {
        self.legacy_owner.lock().expect("옛 스위치 주인 잠금").as_ref().map_or_else(|| UNOWNED_LEGACY_KEY.to_owned(), |key| key.as_str().to_owned())
    }

    fn cached_hit(&self, stamp: Option<FileStamp>, legacy_key: &str) -> Option<BTreeMap<String, SwitchRecord>> {
        let Backing::File { cache, .. } = &self.backing else { return None };
        let guard = cache.lock().expect("주문 스위치 캐시 잠금");
        let entry = guard.as_ref()?;
        (entry.stamp == stamp && entry.legacy_key == legacy_key).then(|| entry.records.clone())
    }

    fn store_cache(&self, stamp: Option<FileStamp>, legacy_key: String, records: BTreeMap<String, SwitchRecord>) {
        if let Backing::File { cache, .. } = &self.backing {
            *cache.lock().expect("주문 스위치 캐시 잠금") = Some(CachedFile { stamp, legacy_key, records });
        }
    }

    fn read_records(&self) -> Result<BTreeMap<String, SwitchRecord>, FileError> {
        let _writing = self.writing.lock().expect("스위치 쓰기 잠금");
        self.read_records_locked()
    }

    fn read_records_locked(&self) -> Result<BTreeMap<String, SwitchRecord>, FileError> {
        match &self.backing {
            Backing::Memory(records) => Ok(records.lock().expect("주문 스위치 잠금").clone()),
            Backing::File { file, environment, .. } => {
                let legacy_key = self.legacy_key();
                if let StampProbe::Valid(stamp) = probe_stamp_sync(file.path(), file.dir())
                    && let Some(cached) = self.cached_hit(stamp, &legacy_key)
                {
                    return Ok(cached);
                }
                let Some((mut opened, file_meta)) = file.open_read_only()? else {
                    self.store_cache(None, legacy_key, BTreeMap::new());
                    return Ok(BTreeMap::new());
                };
                let mut text = String::new();
                opened.read_to_string(&mut text).map_err(|e| file.error(e))?;
                let (stored, records): (KiwoomEnvironment, StoredRecords) = parse_stamped(&text).map_err(|e| file.error(format_args!("JSON {:?} 오류, {}번째 줄", e.classify(), e.line())))?;
                let map = if stored != *environment {
                    BTreeMap::new()
                } else {
                    match records {
                        StoredRecords::Keyed(keyed) => keyed.keys,
                        StoredRecords::Legacy(record) => BTreeMap::from([(legacy_key.clone(), record)]),
                    }
                };
                if let Ok(dir_meta) = std::fs::metadata(file.dir())
                    && let Some(stamp) = FileStamp::from_metadata(&file_meta, &dir_meta)
                {
                    self.store_cache(Some(stamp), legacy_key, map.clone());
                }
                Ok(map)
            }
        }
    }

    async fn read_records_async(self: &Arc<Self>) -> Result<BTreeMap<String, SwitchRecord>, FileError> {
        match &self.backing {
            Backing::Memory(records) => Ok(records.lock().expect("주문 스위치 잠금").clone()),
            Backing::File { file, .. } => {
                let legacy_key = self.legacy_key();
                if let StampProbe::Valid(stamp) = probe_stamp_async(file.path(), file.dir()).await
                    && let Some(cached) = self.cached_hit(stamp, &legacy_key)
                {
                    return Ok(cached);
                }
                self.run_io(SwitchStore::read_records).await
            }
        }
    }

    fn check_loaded(&self, record: Option<SwitchRecord>) -> Result<Option<SwitchRecord>, FileError> {
        let Some(record) = record else { return Ok(None) };
        if !record.is_usable() {
            return Err(self.problem("켜져 있는데 확인한 계좌가 없어 쓰지 않습니다"));
        }
        Ok(Some(record))
    }

    pub fn load(&self, key: &KeyId) -> Result<Option<SwitchRecord>, FileError> {
        let record = self.read_records()?.remove(key.as_str());
        self.check_loaded(record)
    }

    pub fn records(&self) -> Result<Vec<(String, SwitchRecord)>, FileError> {
        Ok(self.read_records()?.into_iter().filter(|(_, record)| record.is_usable()).collect())
    }

    pub fn shared_salt(&self) -> Result<Option<String>, FileError> {
        Ok(self.read_records()?.into_values().map(|record| record.salt).find(|salt| !salt.is_empty()))
    }

    fn problem(&self, what: &str) -> FileError {
        match &self.backing {
            Backing::File { file, .. } => file.error(what),
            Backing::Memory(_) => PrivateFile::new(std::path::PathBuf::from(ORDER_SWITCH_FILE_NAME)).error(what),
        }
    }

    pub fn save(&self, key: &KeyId, record: &SwitchRecord) -> Result<(), FileError> {
        self.update(|records| {
            records.insert(key.as_str().to_owned(), record.clone());
        })
    }

    pub fn clear_key(&self, key: &KeyId) -> Result<(), FileError> {
        let blank = |record: &SwitchRecord| SwitchRecord { enabled: false, salt: record.salt.clone(), account_ref: None, account_tail: None, legacy_product_tail: None, confirm_won: None, cap_won: None, margin_policy: MarginPolicy::default() };
        self.update(|records| {
            if let Some(record) = records.get_mut(key.as_str()) {
                *record = blank(record);
            }
        })
    }

    pub fn clear_except(&self, present: &[KeyId]) -> Result<(), FileError> {
        let is_present = |key: &str| present.iter().any(|present| present.as_str() == key);
        let blank = |record: &SwitchRecord| record.enabled || record.account_ref.is_some() || record.account_tail.is_some() || record.legacy_product_tail.is_some() || record.margin_policy != MarginPolicy::default() || record.confirm_won.is_some() || record.cap_won.is_some();
        if self.read_records()?.iter().all(|(key, record)| is_present(key) || !blank(record)) {
            return Ok(());
        }
        self.update(|records| {
            for (_, record) in records.iter_mut().filter(|(key, _)| !is_present(key)) {
                *record = SwitchRecord { enabled: false, salt: record.salt.clone(), account_ref: None, account_tail: None, legacy_product_tail: None, confirm_won: None, cap_won: None, margin_policy: MarginPolicy::default() };
            }
        })
    }

    async fn run_io<T: Send + 'static>(self: &Arc<Self>, op: impl FnOnce(&Self) -> Result<T, FileError> + Send + 'static) -> Result<T, FileError> {
        if matches!(self.backing, Backing::Memory(_)) {
            return op(self);
        }
        let store = Arc::clone(self);
        tokio::task::spawn_blocking(move || op(&store))
            .await
            .map_err(|e| self.problem(&format!("주문 스위치 파일 작업이 멈췄습니다: {e}")))?
    }

    pub async fn load_async(self: &Arc<Self>, key: &KeyId) -> Result<Option<SwitchRecord>, FileError> {
        let record = self.read_records_async().await?.remove(key.as_str());
        self.check_loaded(record)
    }

    pub async fn shared_salt_async(self: &Arc<Self>) -> Result<Option<String>, FileError> {
        Ok(self.read_records_async().await?.into_values().map(|record| record.salt).find(|salt| !salt.is_empty()))
    }

    pub async fn save_async(self: &Arc<Self>, key: &KeyId, record: &SwitchRecord) -> Result<(), FileError> {
        let key = key.clone();
        let record = record.clone();
        self.run_io(move |store| store.save(&key, &record)).await
    }

    pub async fn clear_key_async(self: &Arc<Self>, key: &KeyId) -> Result<(), FileError> {
        let key = key.clone();
        self.run_io(move |store| store.clear_key(&key)).await
    }

    pub async fn clear_except_async(self: &Arc<Self>, present: &[KeyId]) -> Result<(), FileError> {
        let present = present.to_vec();
        self.run_io(move |store| store.clear_except(&present)).await
    }

    fn update(&self, change: impl FnOnce(&mut BTreeMap<String, SwitchRecord>)) -> Result<(), FileError> {
        let _writing = self.writing.lock().expect("스위치 쓰기 잠금");
        match &self.backing {
            Backing::Memory(slot) => {
                change(&mut slot.lock().expect("주문 스위치 잠금"));
                Ok(())
            }
            Backing::File { file, environment, .. } => {
                self.invalidate_cache();
                let mut records = self.read_records_locked()?;
                if let Some(stored) = file.stored_environment()?
                    && stored != *environment
                {
                    return Err(file.error_for_other_environment(stored, *environment));
                }
                change(&mut records);
                let bytes = render_stamped(*environment, &StoredRecords::Keyed(KeyedRecords { keys: records.clone() }));
                file.write(&bytes)?;
                if let StampProbe::Valid(stamp) = probe_stamp_sync(file.path(), file.dir()) {
                    self.store_cache(stamp, self.legacy_key(), records);
                } else {
                    self.invalidate_cache();
                }
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn key() -> KeyId {
        KeyId::env()
    }

    fn record(enabled: bool) -> SwitchRecord {
        SwitchRecord { enabled, salt: "00ff".into(), account_ref: Some("ref".into()), account_tail: Some("01".into()), legacy_product_tail: None, confirm_won: None, cap_won: None, margin_policy: MarginPolicy::CashOnly }
    }

    fn open_up(path: &std::path::Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn switch_file_is_private() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let path = state.join(ORDER_SWITCH_FILE_NAME);
        let store = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        assert_eq!(store.load(&key()).unwrap(), None);
        store.save(&key(), &record(true)).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&state).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(store.load(&key()).unwrap(), Some(record(true)));

        open_up(&path, 0o644);
        assert!(store.load(&key()).unwrap_err().to_string().contains("chmod 600"));
        assert!(store.save(&key(), &record(false)).is_err());
        open_up(&path, 0o600);
        assert_eq!(store.load(&key()).unwrap(), Some(record(true)), "쓰지 않았으므로 그대로다");

        open_up(&state, 0o755);
        assert!(store.load(&key()).unwrap_err().to_string().contains("chmod 700"));
        assert!(store.save(&key(), &record(false)).is_err());
        open_up(&state, 0o700);
        assert_eq!(store.load(&key()).unwrap(), Some(record(true)));
    }

    #[test]
    fn an_open_directory_blocks_the_first_write_too() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        std::fs::create_dir(&state).unwrap();
        open_up(&state, 0o755);
        let store = SwitchStore::file(PrivateFile::new(state.join(ORDER_SWITCH_FILE_NAME)), KiwoomEnvironment::Real);
        assert!(store.save(&key(), &record(true)).is_err());
        assert!(!state.join(ORDER_SWITCH_FILE_NAME).exists());
    }

    #[test]
    fn an_enabled_switch_without_a_confirmed_account_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = SwitchStore::file(PrivateFile::new(dir.path().join("s").join(ORDER_SWITCH_FILE_NAME)), KiwoomEnvironment::Real);
        store.save(&key(), &SwitchRecord { enabled: true, salt: "00".into(), account_ref: None, account_tail: None, legacy_product_tail: None, confirm_won: None, cap_won: None, margin_policy: MarginPolicy::CashOnly }).unwrap();
        assert!(store.load(&key()).is_err());
    }

    #[test]
    fn a_switch_file_from_the_other_environment_reads_as_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let real = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        real.save(&key(), &record(true)).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("\"environment\":\"real\""));
        let before = std::fs::read(&path).unwrap();

        let mock = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Mock);
        assert_eq!(mock.load(&key()).unwrap(), None, "다른 투자구분의 켜진 스위치는 꺼진 것으로 본다");
        let err = mock.save(&key(), &record(true)).unwrap_err().to_string();
        assert!(err.contains("real") && err.contains("mock"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), before, "쓰지 않았으므로 그대로다");
        assert_eq!(real.load(&key()).unwrap(), Some(record(true)));
    }

    #[test]
    fn a_switch_file_without_the_environment_mark_is_real() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let real = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        real.save(&key(), &record(false)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap().replace("\"environment\":\"real\",", "");
        assert!(!text.contains("environment"));
        std::fs::write(&path, text).unwrap();
        assert_eq!(real.load(&key()).unwrap(), Some(record(false)));
        let mock = SwitchStore::file(PrivateFile::new(path), KiwoomEnvironment::Mock);
        assert_eq!(mock.load(&key()).unwrap(), None);
    }

    #[test]
    fn a_switch_file_without_a_margin_policy_reads_as_cash_only_and_a_saved_policy_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let store = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        store.save(&key(), &record(true)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let without = text.replace(",\"marginPolicy\":\"cash_only\"", "");
        assert_ne!(without, text, "정책 칸을 지웠다: {text}");
        std::fs::write(&path, without).unwrap();
        assert_eq!(store.load(&key()).unwrap().map(|r| r.margin_policy), Some(MarginPolicy::CashOnly));

        store.save(&key(), &SwitchRecord { margin_policy: MarginPolicy::AllowMargin, ..record(true) }).unwrap();
        let reopened = SwitchStore::file(PrivateFile::new(path), KiwoomEnvironment::Real);
        assert_eq!(reopened.load(&key()).unwrap().map(|r| r.margin_policy), Some(MarginPolicy::AllowMargin));
    }

    #[test]
    fn a_switch_file_with_an_unreadable_environment_mark_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real).save(&key(), &record(true)).unwrap();
        let valid = std::fs::read_to_string(&path).unwrap();
        let unknown = valid.replace("\"environment\":\"real\"", "\"environment\":\"paper\"");
        assert_ne!(unknown, valid);
        for content in [unknown, valid[..valid.len() / 2].to_owned()] {
            std::fs::write(&path, &content).unwrap();
            for environment in [KiwoomEnvironment::Real, KiwoomEnvironment::Mock] {
                let store = SwitchStore::file(PrivateFile::new(path.clone()), environment);
                assert!(store.save(&key(), &record(false)).is_err(), "표시를 읽을 수 없으면 쓰지 않는다");
                assert_eq!(std::fs::read_to_string(&path).unwrap(), content, "파일은 그대로다");
            }
        }
    }

    #[test]
    fn a_switch_file_without_the_environment_mark_is_written_by_the_real_process() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let real = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        real.save(&key(), &record(false)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap().replace("\"environment\":\"real\",", "");
        std::fs::write(&path, text).unwrap();
        real.save(&key(), &record(true)).expect("표시 없는 실전 파일에는 실전 프로세스가 쓴다");
        assert_eq!(real.load(&key()).unwrap(), Some(record(true)));
    }

    #[test]
    fn a_legacy_single_record_belongs_to_the_claiming_key_and_the_next_save_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real).save(&key(), &record(false)).unwrap();
        std::fs::write(&path, r#"{"environment":"real","enabled":true,"salt":"00ff","accountRef":"ref","accountNumberTail":"01","marginPolicy":"cash_only"}"#).unwrap();

        let store = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        let k1 = KeyId::numbered(1);
        store.claim_legacy(&k1);
        assert_eq!(store.load(&k1).unwrap(), Some(record(true)));
        assert_eq!(store.load(&key()).unwrap(), None, "다른 키는 옛 기록을 보지 않는다");

        store.save(&key(), &SwitchRecord { account_ref: Some("other".into()), ..record(false) }).unwrap();
        let reopened = SwitchStore::file(PrivateFile::new(path), KiwoomEnvironment::Real);
        assert_eq!(reopened.load(&key()).unwrap().and_then(|r| r.account_ref), Some("other".into()));
        reopened.claim_legacy(&k1);
        assert_eq!(reopened.load(&k1).unwrap(), Some(record(true)), "다른 키를 저장해도 옛 기록은 그 키 것으로 남는다");
    }

    #[test]
    fn records_of_two_keys_are_independent_and_share_one_salt() {
        let store = SwitchStore::memory();
        let (a, b) = (KeyId::numbered(1), KeyId::numbered(2));
        assert_eq!(store.shared_salt().unwrap(), None);
        store.save(&a, &record(true)).unwrap();
        assert_eq!(store.shared_salt().unwrap(), Some("00ff".into()));
        assert_eq!(store.load(&b).unwrap(), None);
        store.save(&b, &SwitchRecord { account_tail: Some("99".into()), ..record(true) }).unwrap();
        store.save(&a, &record(false)).unwrap();
        assert!(!store.load(&a).unwrap().unwrap().enabled);
        assert_eq!(store.load(&b).unwrap().unwrap().account_tail, Some("99".into()));
    }

    #[test]
    fn clearing_the_keys_that_left_the_list_keeps_the_rest_and_the_salt() {
        let store = SwitchStore::memory();
        let (a, b) = (KeyId::numbered(1), KeyId::numbered(2));
        store.save(&a, &record(true)).unwrap();
        store.save(&b, &SwitchRecord { margin_policy: MarginPolicy::AllowMargin, ..record(true) }).unwrap();
        store.clear_except(std::slice::from_ref(&a)).unwrap();
        assert!(store.load(&a).unwrap().unwrap().enabled);
        let left = store.load(&b).unwrap().unwrap();
        assert_eq!((left.enabled, left.account_ref, left.account_tail, left.margin_policy, left.salt), (false, None, None, MarginPolicy::CashOnly, "00ff".to_owned()));
    }

    #[test]
    fn a_legacy_file_is_rewritten_per_key_when_claimed_so_a_later_market_change_cannot_move_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real).save(&key(), &record(false)).unwrap();
        std::fs::write(&path, r#"{"environment":"real","enabled":true,"salt":"00ff","accountRef":"ref","accountNumberTail":"01","marginPolicy":"cash_only"}"#).unwrap();
        let first = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        let k1 = KeyId::numbered(1);
        first.claim_legacy(&k1);
        let restarted = SwitchStore::file(PrivateFile::new(path), KiwoomEnvironment::Real);
        restarted.claim_legacy(&KeyId::numbered(2));
        assert_eq!(restarted.load(&k1).unwrap().map(|r| r.enabled), Some(true));
        assert_eq!(restarted.load(&KeyId::numbered(2)).unwrap(), None);
    }

    #[tokio::test]
    async fn async_file_stamp_cache_tracks_updates_external_edits_and_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let store = Arc::new(SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real));
        assert_eq!(store.load_async(&key()).await.unwrap(), None);
        store.save_async(&key(), &record(true)).await.unwrap();
        assert_eq!(store.load_async(&key()).await.unwrap(), Some(record(true)));
        assert_eq!(store.load_async(&key()).await.unwrap(), Some(record(true)));

        let external = SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real);
        external.save(&key(), &record(false)).unwrap();
        assert_eq!(store.load_async(&key()).await.unwrap(), Some(record(false)));

        open_up(&path, 0o644);
        assert!(store.load_async(&key()).await.unwrap_err().to_string().contains("chmod 600"));
        open_up(&path, 0o600);
        assert_eq!(store.load_async(&key()).await.unwrap(), Some(record(false)));
    }

    #[tokio::test]
    async fn read_records_serializes_with_writing_and_never_poisons_stamp_cache() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let store = Arc::new(SwitchStore::file(PrivateFile::new(path.clone()), KiwoomEnvironment::Real));
        store.save_async(&key(), &record(true)).await.unwrap();
        store.invalidate_cache();

        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let holder_store = Arc::clone(&store);
        let holder_path = path.clone();
        let holder = std::thread::spawn(move || {
            let _writing_guard = holder_store.writing.lock().unwrap();
            let _ = locked_tx.send(());
            let _ = release_rx.recv();
            let external = SwitchStore::file(PrivateFile::new(holder_path), KiwoomEnvironment::Real);
            external.save(&key(), &record(false)).unwrap();
        });
        locked_rx.await.unwrap();

        let reader = tokio::spawn({
            let store = Arc::clone(&store);
            async move { store.load_async(&key()).await }
        });
        tokio::task::yield_now().await;
        assert!(!reader.is_finished());

        release_tx.send(()).unwrap();
        holder.join().unwrap();

        assert_eq!(reader.await.unwrap().unwrap(), Some(record(false)));
        assert_eq!(store.load_async(&key()).await.unwrap(), Some(record(false)));
        assert_eq!(store.load(&key()).unwrap(), Some(record(false)));
    }
}
