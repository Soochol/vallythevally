use std::collections::HashMap;
use std::fs::{self, File, FileTimes};
use std::future::Future;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use futures::stream::{self, StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};

use super::manifest::{DayManifest, ManifestEntry};
use super::r2::{R2Bucket, credentials_directory, sha256_hex};

pub const CACHE_MARK_FILE_NAME: &str = ".vally-warm-cache";
pub const CACHE_FILE_NAME: &str = "cache.json";
const CACHE_FORMAT_VERSION: u32 = 1;
pub const READER_CREDENTIAL_NAME: &str = "warm-r2-read";
#[cfg(unix)]
const READER_VISIBLE_MODE: u32 = 0o644;
const STORE_FOLDER: &str = "store";
const PARALLEL_FETCHES: usize = 8;
const FETCH_WORKERS: usize = 2;
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Serialize, Deserialize)]
struct CacheFile {
    format_version: u32,
    r2_config: PathBuf,
}

struct CachedDay {
    root: PathBuf,
    day_dir: PathBuf,
    date: u32,
}

type Buckets = Mutex<HashMap<PathBuf, (Option<SystemTime>, Arc<R2Bucket>)>>;

pub fn cache_file_bytes(r2_config: &Path) -> Vec<u8> {
    let file = CacheFile { format_version: CACHE_FORMAT_VERSION, r2_config: r2_config.to_path_buf() };
    let mut bytes = serde_json::to_vec_pretty(&file).expect("캐시 표지는 UTF-8 경로면 JSON이 된다");
    bytes.push(b'\n');
    bytes
}

pub fn is_cache_root(root: &Path) -> bool {
    root.join(CACHE_MARK_FILE_NAME).exists() || root.join(CACHE_FILE_NAME).exists()
}

pub(crate) fn note_use(path: &Path) {
    if CachedDay::holding_file(path).is_none() {
        return;
    }
    if let Err(error) = File::open(path).and_then(|file| file.set_times(FileTimes::new().set_accessed(SystemTime::now()))) {
        tracing::warn!(path = %path.display(), %error, "캐시 파일을 읽은 시각을 남기지 못해 먼저 비워질 수 있습니다");
    }
}

struct Missing {
    bucket: Arc<R2Bucket>,
    day_dir: PathBuf,
    date: u32,
    entry: ManifestEntry,
}

pub(crate) fn fetch_files(paths: &[&Path]) -> Vec<Result<bool, String>> {
    let mut results: Vec<Result<bool, String>> = Vec::with_capacity(paths.len());
    let mut wanted = Vec::new();
    for (slot, path) in paths.iter().enumerate() {
        results.push(match missing_listed(path) {
            Ok(Some(missing)) => {
                wanted.push((slot, missing));
                Ok(true)
            }
            Ok(None) => Ok(false),
            Err(error) => Err(error),
        });
    }
    if wanted.is_empty() {
        return results;
    }
    let slots: Vec<usize> = wanted.iter().map(|(slot, _)| *slot).collect();
    let fetched = block_on_fetch_runtime(|| {
        stream::iter(wanted)
            .map(|(slot, missing)| async move { (slot, fetch_entry_once(&missing).await) })
            .buffer_unordered(PARALLEL_FETCHES)
            .collect::<Vec<_>>()
    });
    match fetched {
        Ok(fetched) => {
            for (slot, outcome) in fetched {
                if let Err(error) = outcome {
                    results[slot] = Err(error);
                }
            }
        }
        Err(error) => {
            for slot in slots {
                results[slot] = Err(error.clone());
            }
        }
    }
    results
}

fn missing_listed(path: &Path) -> Result<Option<Missing>, String> {
    let Some((day, relative)) = CachedDay::holding_file(path) else { return Ok(None) };
    let Some(entry) = day.listed(|entry| entry.path == relative)?.pop() else { return Ok(None) };
    Ok(Some(Missing { bucket: bucket_of(&day.root)?, day_dir: day.day_dir, date: day.date, entry }))
}

pub(crate) fn fetch_folder(folder: &Path) -> Result<(), String> {
    let Some((day, name)) = folder.parent().and_then(CachedDay::at).zip(folder.file_name().and_then(|name| name.to_str())) else {
        return Ok(());
    };
    let prefix = format!("{name}/");
    let mut wanted = day.listed(|entry| entry.path.starts_with(&prefix))?;
    wanted.retain(|entry| {
        let path = day.day_dir.join(&entry.path);
        let present = path.is_file();
        if present {
            note_use(&path);
        }
        !present
    });
    day.fetch(wanted)
}

impl CachedDay {
    fn at(day_dir: &Path) -> Option<CachedDay> {
        let store = day_dir.parent()?;
        if store.file_name()? != STORE_FOLDER {
            return None;
        }
        let root = store.parent()?;
        let date = day_dir.file_name()?.to_str()?.parse().ok()?;
        root.join(CACHE_FILE_NAME).is_file().then(|| CachedDay { root: root.to_path_buf(), day_dir: day_dir.to_path_buf(), date })
    }

    fn holding_file(path: &Path) -> Option<(CachedDay, String)> {
        let name = path.file_name()?.to_str()?;
        let folder = path.parent()?;
        let relative = format!("{}/{name}", folder.file_name()?.to_str()?);
        Some((CachedDay::at(folder.parent()?)?, relative))
    }

    fn listed(&self, wanted: impl Fn(&ManifestEntry) -> bool) -> Result<Vec<ManifestEntry>, String> {
        match DayManifest::read(&self.day_dir) {
            Ok(manifest) => Ok(manifest.files.into_iter().filter(|entry| wanted(entry)).collect()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(format!("{}의 목록을 읽을 수 없습니다: {error}", self.day_dir.display())),
        }
    }

    fn fetch(&self, entries: Vec<ManifestEntry>) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        let bucket = bucket_of(&self.root)?;
        let wanted: Vec<Missing> = entries.into_iter().map(|entry| Missing { bucket: bucket.clone(), day_dir: self.day_dir.clone(), date: self.date, entry }).collect();
        block_on_fetch_runtime(|| async {
            stream::iter(&wanted)
                .map(fetch_entry_once)
                .buffer_unordered(PARALLEL_FETCHES)
                .try_collect::<()>()
                .await
        })?
    }
}

type InFlightMap = Mutex<HashMap<PathBuf, tokio::sync::watch::Sender<Option<Result<(), String>>>>>;

fn in_flight() -> &'static InFlightMap {
    static IN_FLIGHT: OnceLock<InFlightMap> = OnceLock::new();
    IN_FLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

struct InFlightGuard {
    target: PathBuf,
    tx: tokio::sync::watch::Sender<Option<Result<(), String>>>,
    done: bool,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if !self.done {
            in_flight().lock().expect("원격 받기 중복 방지 잠금").remove(&self.target);
            let _ = self.tx.send(Some(Err("원격 파일 받기가 중단되었습니다".to_owned())));
        }
    }
}

async fn fetch_entry_once(missing: &Missing) -> Result<(), String> {
    let target = missing.day_dir.join(&missing.entry.path);
    let (guard, rx) = {
        let mut map = in_flight().lock().expect("원격 받기 중복 방지 잠금");
        if let Some(existing) = map.get(&target) {
            (None, Some(existing.subscribe()))
        } else {
            if target.is_file() {
                note_use(&target);
                return Ok(());
            }
            let (tx, _rx) = tokio::sync::watch::channel(None);
            map.insert(target.clone(), tx.clone());
            (Some(InFlightGuard { target: target.clone(), tx, done: false }), None)
        }
    };
    if let Some(mut rx) = rx {
        while rx.borrow().is_none() {
            if rx.changed().await.is_err() {
                break;
            }
        }
        return rx
            .borrow()
            .clone()
            .unwrap_or_else(|| Err("원격 파일 받기 결과를 받지 못했습니다".to_owned()));
    }
    let mut guard = guard.expect("새 원격 받기 보호자");
    let outcome = fetch_entry(missing).await;
    in_flight().lock().expect("원격 받기 중복 방지 잠금").remove(&guard.target);
    guard.done = true;
    let _ = guard.tx.send(Some(outcome.clone()));
    outcome
}

async fn fetch_entry(missing: &Missing) -> Result<(), String> {
    let Missing { bucket, day_dir, date, entry } = missing;
    let key = R2Bucket::object_key(*date, &entry.path);
    let bytes = tokio::time::timeout(FETCH_TIMEOUT, bucket.download(&key))
        .await
        .map_err(|_| format!("보관 자료 {key}를 {}초 안에 받지 못했습니다", FETCH_TIMEOUT.as_secs()))?
        .map_err(|error| format!("보관 자료를 내려받지 못했습니다: {error}"))?;
    let bytes = bytes.ok_or_else(|| format!("보관 자료 {key}가 R2에 없습니다"))?;
    if bytes.len() as u64 != entry.bytes || sha256_hex(&bytes) != entry.sha256 {
        return Err(format!("내려받은 {key}가 목록과 다릅니다"));
    }
    place(&day_dir.join(&entry.path), &bytes).map_err(|error| format!("{key}를 캐시에 쓰지 못했습니다: {error}"))
}

#[cfg(unix)]
pub fn let_other_users_read(file: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(file, fs::Permissions::from_mode(READER_VISIBLE_MODE))
}

#[cfg(not(unix))]
pub fn let_other_users_read(_file: &Path) -> io::Result<()> {
    Ok(())
}

fn place(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let folder = path.parent().expect("캐시 파일에는 폴더가 있다");
    fs::create_dir_all(folder)?;
    let mut temporary = tempfile::NamedTempFile::new_in(folder)?;
    temporary.write_all(bytes)?;
    let_other_users_read(temporary.path())?;
    temporary.persist(path).map(|_| ()).map_err(|failure| failure.error)
}

fn bucket_of(root: &Path) -> Result<Arc<R2Bucket>, String> {
    static BUCKETS: OnceLock<Buckets> = OnceLock::new();
    let described = |error: String| format!("보관 캐시 {}의 R2 설정을 읽을 수 없습니다: {error}", root.display());
    let bytes = fs::read(root.join(CACHE_FILE_NAME)).map_err(|error| described(error.to_string()))?;
    let file: CacheFile = serde_json::from_slice(&bytes).map_err(|error| described(error.to_string()))?;
    if file.format_version != CACHE_FORMAT_VERSION {
        return Err(described(format!("형식 버전 {}", file.format_version)));
    }
    let config = reader_config(file.r2_config, credentials_directory().as_deref());
    let modified = fs::metadata(&config).and_then(|metadata| metadata.modified()).ok();
    let mut buckets = BUCKETS.get_or_init(Buckets::default).lock().expect("보관 캐시 R2 설정 잠금");
    if let Some((stamp, bucket)) = buckets.get(&config)
        && *stamp == modified
    {
        return Ok(bucket.clone());
    }
    let loaded = R2Bucket::load(&config).map_err(|error| described(error.to_string()))?;
    let bucket = Arc::new(loaded.ok_or_else(|| described("설정 파일이 없습니다".to_string()))?);
    buckets.insert(config, (modified, bucket.clone()));
    Ok(bucket)
}

fn reader_config(recorded: PathBuf, credentials: Option<&Path>) -> PathBuf {
    credentials.map(|folder| folder.join(READER_CREDENTIAL_NAME)).filter(|delivered| delivered.is_file()).unwrap_or(recorded)
}

fn block_on_fetch_runtime<T: Send, F: Future<Output = T>>(work: impl FnOnce() -> F + Send) -> Result<T, String> {
    static RUNTIME: OnceLock<io::Result<tokio::runtime::Runtime>> = OnceLock::new();
    let runtime = RUNTIME
        .get_or_init(|| tokio::runtime::Builder::new_multi_thread().worker_threads(FETCH_WORKERS).thread_name("warm-cache").enable_all().build())
        .as_ref()
        .map_err(|error| format!("보관 자료를 받을 작업자를 띄우지 못했습니다: {error}"))?;
    std::thread::scope(|scope| scope.spawn(|| runtime.block_on(work())).join()).map_err(|_| "보관 자료를 받는 작업이 멈췄습니다".to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::collections::BTreeMap;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::mpsc;

    use axum::Router;
    use axum::extract::State;
    use axum::http::{StatusCode, Uri};
    use axum::response::IntoResponse;

    use super::super::{file_exists, manifest::MANIFEST_FILE_NAME};
    use super::*;

    pub(crate) struct PauseRelease(Arc<tokio::sync::Semaphore>);

    impl PauseRelease {
        pub(crate) fn release(&self) {
            self.0.close();
        }
    }

    impl Drop for PauseRelease {
        fn drop(&mut self) {
            self.release();
        }
    }

    type PauseGate = (tokio::sync::mpsc::UnboundedSender<String>, Arc<tokio::sync::Semaphore>);

    #[derive(Clone, Default)]
    struct Served {
        objects: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
        requests: Arc<Mutex<Vec<String>>>,
        gathering: Arc<Mutex<Option<Arc<tokio::sync::Barrier>>>>,
        gate: Arc<Mutex<Option<PauseGate>>>,
        before_wait_delay: Arc<Mutex<Option<Duration>>>,
    }

    pub(crate) struct Cache {
        folder: tempfile::TempDir,
        served: Served,
    }

    fn fake_r2(served: Served) -> String {
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                sender.send(format!("http://{}", listener.local_addr().unwrap())).unwrap();
                let router = Router::new().fallback(|State(served): State<Served>, uri: Uri| async move {
                    let key = uri.path().trim_start_matches("/sealed/").to_string();
                    served.requests.lock().unwrap().push(key.clone());
                    let gate = served.gate.lock().unwrap().clone();
                    if let Some((entered_tx, release)) = gate {
                        let _ = entered_tx.send(key.clone());
                        let delay = *served.before_wait_delay.lock().unwrap();
                        if let Some(delay) = delay {
                            tokio::time::sleep(delay).await;
                        }
                        let _ = release.acquire().await;
                    }
                    let gathering = served.gathering.lock().unwrap().clone();
                    if let Some(gathering) = gathering
                        && tokio::time::timeout(Duration::from_secs(5), gathering.wait()).await.is_err()
                    {
                        return StatusCode::GONE.into_response();
                    }
                    match served.objects.lock().unwrap().get(&key) {
                        Some(object) => object.clone().into_response(),
                        None => StatusCode::NOT_FOUND.into_response(),
                    }
                });
                axum::serve(listener, router.with_state(served)).await.unwrap();
            });
        });
        receiver.recv().unwrap()
    }

    impl Cache {
        fn holding(files: &[(&str, &str)]) -> Cache {
            let binary: Vec<(&str, &[u8])> = files.iter().map(|(path, content)| (*path, content.as_bytes())).collect();
            Cache::holding_bytes(&binary)
        }

        pub(crate) fn holding_bytes(files: &[(&str, &[u8])]) -> Cache {
            let folder = tempfile::tempdir().unwrap();
            let served = Served::default();
            let config = folder.path().join("r2");
            let endpoint = fake_r2(served.clone());
            fs::write(&config, format!("endpoint={endpoint}\nbucket=sealed\naccess_key_id=id\nsecret_access_key=secret\n")).unwrap();
            fs::set_permissions(&config, fs::Permissions::from_mode(0o600)).unwrap();
            fs::write(folder.path().join(CACHE_FILE_NAME), cache_file_bytes(&config)).unwrap();
            let entries = files
                .iter()
                .map(|(path, content)| {
                    served.objects.lock().unwrap().insert(R2Bucket::object_key(20_261_116, path), content.to_vec());
                    ManifestEntry { path: (*path).to_string(), bytes: content.len() as u64, sha256: sha256_hex(content) }
                })
                .collect();
            let cache = Cache { folder, served };
            fs::create_dir_all(cache.day()).unwrap();
            let manifest = DayManifest { format_version: 1, date: 20_261_116, files: entries };
            fs::write(cache.day().join(MANIFEST_FILE_NAME), manifest.to_bytes()).unwrap();
            cache
        }

        pub(crate) fn root(&self) -> &Path {
            self.folder.path()
        }

        pub(crate) fn pause_requests(&self) -> (tokio::sync::mpsc::UnboundedReceiver<String>, PauseRelease) {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            let release = Arc::new(tokio::sync::Semaphore::new(0));
            *self.served.gate.lock().unwrap() = Some((tx, Arc::clone(&release)));
            (rx, PauseRelease(release))
        }

        pub(crate) fn clear_pause(&self) {
            *self.served.gate.lock().unwrap() = None;
        }

        pub(crate) fn delay_before_release_wait(&self, delay: Duration) {
            *self.served.before_wait_delay.lock().unwrap() = Some(delay);
        }

        pub(crate) fn request_count(&self) -> usize {
            self.served.requests.lock().unwrap().len()
        }

        pub(crate) fn answering_only_a_book_and_trade_pair() -> Cache {
            let cache = Cache::holding(&[("0D/056.parquet", "books"), ("0B/056.parquet", "trades")]);
            cache.answer_only_together(2);
            cache
        }

        fn answer_only_together(&self, requests: usize) {
            *self.served.gathering.lock().unwrap() = Some(Arc::new(tokio::sync::Barrier::new(requests)));
        }

        pub(crate) fn assert_book_and_trade_were_fetched(&self) {
            assert!(self.day().join("0D/056.parquet").is_file());
            assert!(self.day().join("0B/056.parquet").is_file());
        }

        pub(crate) fn day(&self) -> PathBuf {
            self.folder.path().join("store/20261116")
        }

        fn requests(&self) -> Vec<String> {
            let mut requests = self.served.requests.lock().unwrap().clone();
            requests.sort();
            requests
        }
    }

    #[test]
    fn a_listed_file_is_fetched_once_and_an_unlisted_one_is_simply_absent() {
        let cache = Cache::holding(&[("0B/000.parquet", "trades")]);
        let listed = cache.day().join("0B/000.parquet");

        assert_eq!(file_exists(&listed), Ok(true));
        assert_eq!(file_exists(&listed), Ok(true));
        assert_eq!(file_exists(&cache.day().join("0B/001.parquet")), Ok(false));
        assert_eq!(file_exists(&cache.day().join("0D/000.parquet")), Ok(false));

        assert_eq!(fs::read(&listed).unwrap(), b"trades");
        assert_eq!(cache.requests(), ["store/v1/20261116/0B/000.parquet"]);
    }

    #[test]
    fn a_download_that_differs_from_the_listing_or_is_gone_is_an_error_and_leaves_nothing() {
        let cache = Cache::holding(&[("0B/000.parquet", "trades"), ("0D/000.parquet", "books")]);
        cache.served.objects.lock().unwrap().insert("store/v1/20261116/0B/000.parquet".to_string(), b"tradez".to_vec());
        cache.served.objects.lock().unwrap().remove("store/v1/20261116/0D/000.parquet");

        for path in ["0B/000.parquet", "0D/000.parquet"] {
            let path = cache.day().join(path);
            assert!(file_exists(&path).is_err(), "{}", path.display());
            assert!(!path.exists());
            assert!(fs::read_dir(path.parent().unwrap()).map_or(true, |mut entries| entries.next().is_none()));
        }
    }

    #[test]
    fn a_folder_read_fetches_what_is_missing_of_that_type_only() {
        let cache = Cache::holding(&[("0B/000.parquet", "a"), ("0B/001.parquet", "b"), ("0D/000.parquet", "c")]);
        file_exists(&cache.day().join("0B/000.parquet")).unwrap();

        fetch_folder(&cache.day().join("0B")).unwrap();
        fetch_folder(&cache.day().join("0B")).unwrap();

        assert_eq!(cache.requests(), ["store/v1/20261116/0B/000.parquet", "store/v1/20261116/0B/001.parquet"]);
        assert!(cache.day().join("0B/001.parquet").is_file());
        assert!(!cache.day().join("0D").exists());
    }

    #[test]
    fn files_asked_for_together_are_in_flight_together() {
        let cache = Cache::holding(&[("0D/000.parquet", "books"), ("0B/000.parquet", "trades"), ("0w/000.parquet", "program")]);
        cache.answer_only_together(3);
        let paths = ["0D/000.parquet", "0B/000.parquet", "0w/000.parquet", "0B/001.parquet"].map(|path| cache.day().join(path));

        let found = super::super::files_exist(&paths.each_ref().map(PathBuf::as_path));

        assert_eq!(found, [Ok(true), Ok(true), Ok(true), Ok(false)]);
        assert_eq!(cache.requests().len(), 3);
        assert_eq!(fs::metadata(&paths[0]).unwrap().permissions().mode() & 0o777, 0o644);
    }

    #[test]
    fn a_reader_prefers_the_token_systemd_delivered_to_it() {
        let credentials = tempfile::tempdir().unwrap();
        let recorded = PathBuf::from("/home/collector/.config/vally/warm-r2-read");

        assert_eq!(reader_config(recorded.clone(), None), recorded);
        assert_eq!(reader_config(recorded.clone(), Some(credentials.path())), recorded);
        fs::write(credentials.path().join(READER_CREDENTIAL_NAME), "").unwrap();
        assert_eq!(reader_config(recorded, Some(credentials.path())), credentials.path().join(READER_CREDENTIAL_NAME));
    }

    #[test]
    fn reading_a_cached_file_marks_it_used_and_a_plain_folder_is_left_alone() {
        let cache = Cache::holding(&[("0B/000.parquet", "trades")]);
        let cached = cache.day().join("0B/000.parquet");
        file_exists(&cached).unwrap();
        let long_ago = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        File::open(&cached).unwrap().set_times(FileTimes::new().set_accessed(long_ago)).unwrap();
        let plain = tempfile::tempdir().unwrap();
        let local = plain.path().join("store/20261116/0B/000.parquet");
        fs::create_dir_all(local.parent().unwrap()).unwrap();
        fs::write(&local, "trades").unwrap();
        File::open(&local).unwrap().set_times(FileTimes::new().set_accessed(long_ago)).unwrap();

        assert_eq!(file_exists(&cached), Ok(true));
        assert_eq!(file_exists(&local), Ok(true));
        assert_eq!(file_exists(&plain.path().join("store/20261116/0B/001.parquet")), Ok(false));

        assert!(fs::metadata(&cached).unwrap().accessed().unwrap() > long_ago);
        assert_eq!(fs::metadata(&local).unwrap().accessed().unwrap(), long_ago);
    }

    async fn until_someone_awaits_the_fetch(cache: &Cache, target: &Path) {
        let asked = cache.request_count();
        let awaited = tokio::time::timeout(Duration::from_secs(30), async {
            while cache.request_count() == asked && in_flight().lock().unwrap().get(target).is_none_or(|fetch| fetch.receiver_count() == 0) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        });
        awaited.await.expect("같은 파일을 청한 둘째 읽기가 오지 않았다");
    }

    #[tokio::test]
    #[ignore]
    async fn measure_concurrent_same_path_fetches() {
        let cache = Cache::holding(&[("0B/000.parquet", "trades")]);
        let (mut entered, release) = cache.pause_requests();
        let path_a = cache.day().join("0B/000.parquet");
        let path_b = path_a.clone();
        let target = path_a.clone();

        let t1 = tokio::task::spawn_blocking(move || file_exists(&path_a));
        let first_key = entered.recv().await.unwrap();
        assert_eq!(first_key, "store/v1/20261116/0B/000.parquet");

        let t2 = tokio::task::spawn_blocking(move || file_exists(&path_b));
        until_someone_awaits_the_fetch(&cache, &target).await;
        let requests_while_paused = cache.request_count();
        cache.clear_pause();
        release.release();

        assert_eq!(t1.await.unwrap(), Ok(true));
        assert_eq!(t2.await.unwrap(), Ok(true));
        println!("remote_concurrent_same_path: requests={requests_while_paused} total_requests={}", cache.request_count());
    }

    #[tokio::test]
    async fn concurrent_fetches_for_same_path_issue_one_r2_request() {
        let cache = Cache::holding(&[("0B/000.parquet", "trades")]);
        let (mut entered, release) = cache.pause_requests();
        let path_a = cache.day().join("0B/000.parquet");
        let path_b = path_a.clone();
        let target = path_a.clone();

        let t1 = tokio::task::spawn_blocking(move || file_exists(&path_a));
        let first_key = entered.recv().await.unwrap();
        assert_eq!(first_key, "store/v1/20261116/0B/000.parquet");

        let t2 = tokio::task::spawn_blocking(move || file_exists(&path_b));
        until_someone_awaits_the_fetch(&cache, &target).await;
        assert_eq!(cache.request_count(), 1);
        cache.clear_pause();
        release.release();

        assert_eq!(t1.await.unwrap(), Ok(true));
        assert_eq!(t2.await.unwrap(), Ok(true));
        assert_eq!(cache.request_count(), 1);
    }
}
