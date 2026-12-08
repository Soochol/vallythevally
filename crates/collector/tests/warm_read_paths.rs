use std::collections::BTreeMap;
use std::fs::{self, File, FileTimes};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, SystemTime};

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{Request, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use collector::calendar::Day;
use collector::finalize::{DEFAULT_SPILL_BUDGET_BYTES, Options, fill_manifest, finalize_day, store_dir};
use collector::keys::KeyRole;
use collector::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, write_plan};
use collector::protocol::KeyName;
use collector::raw_write::{RawLine, RawWriter};
use collector::warm::{CACHE_CAPACITY_VARIABLE, CACHE_DIR_VARIABLE, CacheReport, LOCAL_KEEP_DAYS_VARIABLE, R2_CONFIG_VARIABLE, R2Bucket, move_sealed_days, sync_cache, trim_local_days, upload_sealed_days};
use http_body_util::BodyExt;
use serde_json::{Map, Value, json};
use server::clock::{Clock, kst};
use server::collected_store::manifest::day_files;
use server::collected_store::remote::{CACHE_FILE_NAME, CACHE_MARK_FILE_NAME};
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, day_names, warm_root};
use shared_reads::{Reads, ReadsConfig};
use tempfile::{TempDir, tempdir};
use tower::ServiceExt;

const MOVED: u32 = 20_261_116;
const KEPT: u32 = 20_261_117;
const SYMBOL: &str = "005930_AL";
const PLENTY: u64 = 1 << 40;
const SECRET: &str = "synthetic-secret-value";
const SYNTHETIC_FILES: [&str; 3] = ["0B/000.parquet", "0B/001.parquet", "0D/000.parquet"];

fn frame(type_code: &str, values: Map<String, Value>) -> String {
    json!({"trnm": "REAL", "data": [{"type": type_code, "item": SYMBOL, "values": values}]}).to_string()
}

fn text_values(pairs: &[(u32, String)]) -> Map<String, Value> {
    pairs.iter().map(|(fid, value)| (fid.to_string(), Value::String(value.clone()))).collect()
}

fn book(time: &str, wall: bool) -> String {
    let mut pairs = vec![(21, time.to_owned())];
    for level in 0..10u32 {
        let extra = if wall && (3..6).contains(&level) { 2_500 } else { 0 };
        pairs.push((41 + level, format!("+{}", 18_340 + 10 * level)));
        pairs.push((61 + level, (500 + extra).to_string()));
        pairs.push((51 + level, format!("+{}", 18_330 - 10 * level)));
        pairs.push((71 + level, "500".to_owned()));
    }
    frame("0D", text_values(&pairs))
}

fn write_day(data: &Path, date: u32) {
    let key = KeyName::parse("k1").unwrap();
    let plan = PlanFile {
        format_version: 1,
        date,
        created_at: "2026-11-16T07:00:00+09:00".to_owned(),
        input: InputSummary { active_keys: 1, universe_replaced: None },
        keys: vec![KeyShare {
            name: key.clone(),
            role: KeyRole::Collecting,
            app_key_hash: "hash-k1".to_owned(),
            stocks: vec!["005930".to_owned()],
            sector_codes: Vec::new(),
            market_types: MARKET_TYPES.to_vec(),
            rest_jobs: Vec::new(),
            load: 0,
        }],
        excluded: Vec::new(),
        excluded_sectors: Vec::new(),
        unregistered: Vec::new(),
        alerts: Vec::new(),
    };
    write_plan(data, &plan).unwrap();
    let day = Day::from_yyyymmdd(date).unwrap();
    let mut writer = RawWriter::for_key(data, key);
    let mut write = |recv_ms: i64, text: &str| writer.write(&RawLine::Frame { recv_ms, text }).unwrap();
    for second in 0..60i64 {
        let recv_ms = day.unix_ms_at_kst(8, 50) + second * 1000;
        let time = format!("0850{second:02}");
        write(recv_ms, &frame("0H", text_values(&[(20, time), (10, "+18400".to_owned()), (11, "+100".to_owned()), (12, "+0.55".to_owned()), (15, "1000".to_owned()), (13, "1000".to_owned())])));
    }
    for second in 0..150i64 {
        let recv_ms = day.unix_ms_at_kst(9, 30) + second * 1000;
        let time = format!("093{}{:02}", second / 60, second % 60);
        write(recv_ms, &book(&time, (60..120).contains(&second)));
        write(recv_ms + 100, &frame("0B", text_values(&[(20, time.clone()), (10, "+18340".to_owned()), (15, if (140..145).contains(&second) { "+3000" } else { "+10" }.to_owned()), (13, "100000".to_owned()), (228, "120.00".to_owned()), (9081, "KRX".to_owned())])));
        write(recv_ms + 200, &frame("0w", text_values(&[(20, time), (10, "+18340".to_owned()), (210, (second * 10).to_string()), (212, second.to_string()), (202, "1".to_owned()), (206, "2".to_owned())])));
    }
    write(day.unix_ms_at_kst(9, 33), &frame("0F", text_values(&[(141, "한국".to_owned()), (161, "100".to_owned()), (146, "001".to_owned()), (151, "서울".to_owned()), (171, "200".to_owned()), (156, "002".to_owned())])));
    writer.close().unwrap();
    let options = Options { data_dir: data.to_path_buf(), date, threads: 2, buckets: 4, verify_only: false, spill_budget_bytes: DEFAULT_SPILL_BUDGET_BYTES };
    assert!(finalize_day(&options).unwrap().passed);
}

fn router(data: &Path, shared: &Path) -> Router {
    let config = ReadsConfig {
        shared_dir: shared.to_path_buf(),
        poll: Duration::from_secs(60),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: Some(data.to_path_buf()),
        archive_dir: None,
        query: None,
        latest_reuse: Duration::from_secs(3),
    };
    Reads::new(&config, Clock::fake(kst(domain::KstDate::new(2026, 11, 18).unwrap(), 10, 0, 0))).unwrap().router(None)
}

async fn get(router: &Router, path: &str) -> (u16, Value) {
    let response = router.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status().as_u16();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let mut body: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(format!("{} bytes", bytes.len())));
    if let Some(object) = body.as_object_mut() {
        object.remove("cursor");
    }
    (status, body)
}

fn moved_day_reads() -> Vec<(String, Option<&'static str>)> {
    let day = domain::KstDate::new(2026, 11, 16).unwrap();
    let range = format!("from={}&to={}", kst(day, 8, 0, 0).unix(), kst(day, 16, 0, 0).unix());
    vec![
        ("/api/symbols/005930/book-replay/days".to_owned(), Some("/days")),
        (format!("/api/symbols/005930/book-replay/meta?date={MOVED}"), Some("/minutes")),
        (format!("/api/symbols/005930/book-replay?date={MOVED}"), Some("/books")),
        (format!("/api/symbols/005930/book-replay/span?date={MOVED}&startMinute=570"), None),
        (format!("/api/symbols/005930/fresh-walls?date={MOVED}"), Some("/walls")),
        (format!("/api/symbols/005930/micro-events?date={MOVED}"), Some("/events")),
        (format!("/api/premarket/snapshot?date={MOVED}"), Some("/rows")),
        (format!("/api/symbols/005930/program-series?period=1m&{range}"), Some("/points")),
        (format!("/api/symbols/005930/tick-cvd?period=1m&{range}"), Some("/points")),
        (format!("/api/symbols/005930/brokers?date={MOVED}"), Some("/snapshots")),
    ]
}

fn latest_day_reads() -> Vec<(String, Option<&'static str>)> {
    vec![
        ("/api/symbols/005930/program-series?period=1m".to_owned(), Some("/points")),
        ("/api/symbols/005930/tick-cvd?period=1m".to_owned(), Some("/points")),
    ]
}

fn every_read() -> Vec<(String, Option<&'static str>)> {
    moved_day_reads().into_iter().chain(latest_day_reads()).collect()
}

async fn answers(router: &Router, reads: Vec<(String, Option<&'static str>)>) -> Vec<(u16, Value)> {
    let mut answers = Vec::new();
    for (path, rows) in reads {
        let (status, body) = get(router, &path).await;
        assert_eq!(status, 200, "{path}: {body}");
        if let Some(rows) = rows {
            assert!(body.pointer(rows).and_then(Value::as_array).is_some_and(|rows| !rows.is_empty()), "{path}: {body}");
        }
        answers.push((status, body));
    }
    answers
}

#[tokio::test]
async fn a_day_that_only_the_warm_root_holds_answers_like_before_the_move() {
    let data = tempdir().unwrap();
    let archive = tempdir().unwrap();
    fs::write(archive.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    write_day(data.path(), MOVED);
    write_day(data.path(), KEPT);
    let shared = data.path().join("shared");

    let local = router(data.path(), &shared);
    let before = answers(&local, every_read()).await;

    let report = move_sealed_days(data.path(), archive.path(), 1).unwrap();
    assert_eq!((report.moved, report.failed), (vec![MOVED], Vec::new()));
    assert!(!store_dir(data.path(), MOVED).exists());

    let warmed = router(data.path(), &shared);
    let after = answers(&warmed, every_read()).await.into_iter().zip(answers(&local, every_read()).await);
    for (((path, _), earlier), (later, still)) in every_read().into_iter().zip(before).zip(after) {
        assert_eq!(later, earlier, "{path}");
        assert_eq!(still, earlier, "{path}");
    }
}

#[derive(Clone, Default)]
struct Served {
    objects: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
    downloads: Arc<Mutex<Vec<String>>>,
}

struct Vm {
    r2: Served,
    config: PathBuf,
    data: TempDir,
    cache: TempDir,
    _secrets: TempDir,
}

async fn serve(State(served): State<Served>, uri: Uri) -> Response {
    let query = uri.query().unwrap_or_default();
    if query.contains("list-type=2") {
        return one_folder_per_page(&served, query).into_response();
    }
    let key = uri.path().trim_start_matches("/sealed/").to_string();
    served.downloads.lock().unwrap().push(key.clone());
    match served.objects.lock().unwrap().get(&key) {
        Some(object) => object.clone().into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn one_folder_per_page(served: &Served, query: &str) -> String {
    assert!(query.contains("delimiter=%2F") && query.ends_with("prefix=store%2Fv1%2F"), "{query}");
    let folders: std::collections::BTreeSet<String> = served.objects.lock().unwrap().keys().map(|key| key.splitn(4, '/').take(3).collect::<Vec<_>>().join("/") + "/").collect();
    let page: usize = query.strip_prefix("continuation-token=page%3D").and_then(|rest| rest.split('&').next()).map_or(0, |page| page.parse().unwrap());
    let folder = folders.iter().nth(page).map_or(String::new(), |folder| format!("<CommonPrefixes><Prefix>{folder}</Prefix></CommonPrefixes>"));
    let next = if page + 1 < folders.len() { format!("<IsTruncated>true</IsTruncated><NextContinuationToken>page={}</NextContinuationToken>", page + 1) } else { "<IsTruncated>false</IsTruncated>".to_owned() };
    format!("<ListBucketResult><Prefix>store/v1/</Prefix>{folder}{next}</ListBucketResult>")
}

impl Vm {
    fn start() -> Vm {
        let r2 = Served::default();
        let served = r2.clone();
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                sender.send(format!("http://{}", listener.local_addr().unwrap())).unwrap();
                axum::serve(listener, Router::new().fallback(serve).with_state(served)).await.unwrap();
            });
        });
        let endpoint = receiver.recv().unwrap();
        let secrets = tempdir().unwrap();
        let config = secrets.path().join("r2");
        fs::write(&config, format!("endpoint={endpoint}\nbucket=sealed\naccess_key_id=id\nsecret_access_key={SECRET}\n")).unwrap();
        fs::set_permissions(&config, fs::Permissions::from_mode(0o600)).unwrap();
        let cache = tempdir().unwrap();
        fs::write(cache.path().join(CACHE_MARK_FILE_NAME), "").unwrap();
        Vm { r2, config, data: tempdir().unwrap(), cache, _secrets: secrets }
    }

    fn publish(&self, source: &Path, date: u32) {
        let mut objects = self.r2.objects.lock().unwrap();
        for (relative, path) in day_files(&store_dir(source, date)).unwrap() {
            objects.insert(R2Bucket::object_key(date, &relative), fs::read(path).unwrap());
        }
        objects.insert(R2Bucket::object_key(date, "manifest.json"), fs::read(store_dir(source, date).join("manifest.json")).unwrap());
    }

    fn bucket(&self) -> R2Bucket {
        R2Bucket::load(&self.config).unwrap().unwrap().with_retry_pause(Duration::ZERO)
    }

    async fn sync(&self, capacity: u64) -> CacheReport {
        sync_cache(self.data.path(), self.cache.path(), &self.config, &self.bucket(), capacity).await.unwrap()
    }

    fn cached(&self, date: u32, path: &str) -> PathBuf {
        store_dir(self.cache.path(), date).join(path)
    }

    fn downloads(&self) -> Vec<String> {
        self.r2.downloads.lock().unwrap().clone()
    }

    fn parquet_files(&self, date: u32) -> Vec<String> {
        day_files(&store_dir(self.cache.path(), date)).unwrap().into_iter().map(|(relative, _)| relative).filter(|relative| relative.ends_with(".parquet")).collect()
    }
}

fn seal(data: &Path, date: u32) {
    let day = store_dir(data, date);
    for path in SYNTHETIC_FILES {
        fs::create_dir_all(day.join(path).parent().unwrap()).unwrap();
        fs::write(day.join(path), "1234567890").unwrap();
    }
    let verified: Vec<Value> = SYNTHETIC_FILES.iter().map(|path| json!({"path": path, "rows": 1, "bytes": 10})).collect();
    fs::write(day.join("verify.json"), json!({"passed": true, "files": verified}).to_string()).unwrap();
    fs::write(day.join("complete.json"), json!({"format_version": 1, "date": date, "verify": {"passed": true}}).to_string()).unwrap();
    fill_manifest(data, date).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_day_filled_from_r2_on_first_read_answers_like_the_local_day() {
    let source = tempdir().unwrap();
    write_day(source.path(), MOVED);
    write_day(source.path(), KEPT);
    let local = router(source.path(), &source.path().join("shared"));
    let moved_day = answers(&local, moved_day_reads()).await;
    let latest_day = answers(&local, latest_day_reads()).await;
    let vm = Vm::start();
    vm.publish(source.path(), MOVED);
    vm.publish(source.path(), KEPT);

    let report = vm.sync(PLENTY).await;

    assert_eq!((report.added, report.failed), (vec![MOVED, KEPT], Vec::new()));
    assert_eq!(warm_root(vm.data.path()), Some(fs::canonicalize(vm.cache.path()).unwrap()));
    assert_eq!(day_names(vm.data.path()).unwrap().into_iter().collect::<Vec<_>>(), [MOVED.to_string(), KEPT.to_string()]);
    assert_eq!((vm.parquet_files(MOVED), vm.parquet_files(KEPT)), (Vec::new(), Vec::new()));

    let shared = vm.data.path().join("shared");
    let cold = router(vm.data.path(), &shared);
    for (((path, _), earlier), later) in moved_day_reads().into_iter().zip(&moved_day).zip(answers(&cold, moved_day_reads()).await) {
        assert_eq!(&later, earlier, "{path}");
    }
    let of_moved_day = ["0B/000.parquet", "0D/000.parquet", "0F/000.parquet", "0H/000.parquet", "0w/000.parquet"];
    assert_eq!(vm.parquet_files(MOVED), of_moved_day);
    assert_eq!(vm.parquet_files(KEPT), Vec::<String>::new());

    assert_eq!(answers(&cold, latest_day_reads()).await, latest_day);
    assert_eq!(vm.parquet_files(MOVED), of_moved_day);
    assert_eq!(vm.parquet_files(KEPT), ["0B/000.parquet", "0w/000.parquet"]);

    let downloads = vm.downloads().len();
    let again = router(vm.data.path(), &shared);
    assert_eq!(answers(&again, moved_day_reads()).await, moved_day);
    assert_eq!(answers(&again, latest_day_reads()).await, latest_day);
    assert_eq!(vm.downloads().len(), downloads);
}

#[tokio::test(flavor = "multi_thread")]
async fn past_the_local_window_a_day_listed_in_r2_leaves_the_disk_and_still_answers() {
    let vm = Vm::start();
    write_day(vm.data.path(), MOVED);
    write_day(vm.data.path(), KEPT);
    let shared = vm.data.path().join("shared");
    let before = answers(&router(vm.data.path(), &shared), moved_day_reads()).await;
    vm.publish(vm.data.path(), MOVED);
    vm.publish(vm.data.path(), KEPT);
    vm.sync(PLENTY).await;

    let report = trim_local_days(vm.data.path(), &vm.bucket(), 1).await.unwrap();

    assert_eq!((report.removed, report.failed), (vec![MOVED], Vec::new()));
    assert!(!store_dir(vm.data.path(), MOVED).exists());
    assert!(store_dir(vm.data.path(), KEPT).is_dir());
    for (((path, _), earlier), later) in moved_day_reads().into_iter().zip(&before).zip(answers(&router(vm.data.path(), &shared), moved_day_reads()).await) {
        assert_eq!(&later, earlier, "{path}");
    }
}

#[tokio::test]
async fn a_day_that_r2_does_not_list_or_lists_differently_stays_on_the_disk() {
    let [unlisted, changed, differing, listed, newest] = [20_261_110, 20_261_111, 20_261_112, 20_261_113, 20_261_116];
    let vm = Vm::start();
    for date in [unlisted, changed, differing, listed, newest] {
        seal(vm.data.path(), date);
    }
    assert!(trim_local_days(vm.data.path(), &vm.bucket(), 1).await.is_err());
    for date in [changed, differing, listed, newest] {
        vm.publish(vm.data.path(), date);
    }
    vm.sync(PLENTY).await;
    fs::write(store_dir(vm.data.path(), changed).join(SYNTHETIC_FILES[0]), "0987654321").unwrap();
    let other = store_dir(vm.data.path(), differing).join("manifest.json");
    let relisted = fs::read_to_string(&other).unwrap() + "\n";
    fs::write(&other, relisted).unwrap();

    let report = trim_local_days(vm.data.path(), &vm.bucket(), 1).await.unwrap();

    assert_eq!(report.removed, [listed]);
    assert_eq!(report.failed.iter().map(|(date, _)| *date).collect::<Vec<_>>(), [unlisted, changed, differing]);
    for date in [unlisted, changed, differing, newest] {
        assert!(store_dir(vm.data.path(), date).join(SYNTHETIC_FILES[0]).is_file(), "{date}");
    }
    assert!(!store_dir(vm.data.path(), listed).exists());
}

#[tokio::test]
async fn a_half_removed_day_is_finished_on_the_next_run() {
    let vm = Vm::start();
    seal(vm.data.path(), MOVED);
    vm.publish(vm.data.path(), MOVED);
    vm.sync(PLENTY).await;
    let leftover = vm.data.path().join(format!("store/{MOVED}.moved-1"));
    fs::rename(store_dir(vm.data.path(), MOVED), &leftover).unwrap();
    fs::remove_file(leftover.join("manifest.json")).unwrap();

    let report = trim_local_days(vm.data.path(), &vm.bucket(), 1).await.unwrap();

    assert_eq!((report.cleaned, report.failed), (vec![MOVED], Vec::new()));
    assert!(!leftover.exists());
}

#[tokio::test]
async fn over_capacity_the_least_recently_read_files_go_first_and_listings_stay() {
    let source = tempdir().unwrap();
    seal(source.path(), MOVED);
    let vm = Vm::start();
    vm.publish(source.path(), MOVED);
    vm.sync(PLENTY).await;
    let now = SystemTime::now();
    for (path, minutes_ago) in SYNTHETIC_FILES.into_iter().zip([60, 120, 1]) {
        let cached = vm.cached(MOVED, path);
        fs::create_dir_all(cached.parent().unwrap()).unwrap();
        fs::copy(store_dir(source.path(), MOVED).join(path), &cached).unwrap();
        let used = now - Duration::from_secs(minutes_ago * 60);
        File::open(&cached).unwrap().set_times(FileTimes::new().set_accessed(used)).unwrap();
    }

    let roomy = vm.sync(30).await;
    assert_eq!((roomy.evicted_files, roomy.held_bytes), (0, 30));
    let tight = vm.sync(20).await;
    assert_eq!((tight.evicted_files, tight.held_bytes), (1, 20));
    assert_eq!(vm.parquet_files(MOVED), [SYNTHETIC_FILES[0], SYNTHETIC_FILES[2]]);
    let nothing = vm.sync(1).await;

    assert_eq!((nothing.evicted_files, nothing.held_bytes), (1, 10));
    assert_eq!(vm.parquet_files(MOVED), [SYNTHETIC_FILES[2]]);
    for listing in ["manifest.json", "complete.json", "verify.json"] {
        assert!(vm.cached(MOVED, listing).is_file(), "{listing}");
    }
}

#[tokio::test]
async fn a_day_appears_only_when_its_listing_is_complete_and_holds_up() {
    let source = tempdir().unwrap();
    let [unfinished, damaged, escaping, good] = [20_261_110, 20_261_111, 20_261_112, 20_261_113];
    let vm = Vm::start();
    for date in [unfinished, damaged, escaping, good] {
        seal(source.path(), date);
        vm.publish(source.path(), date);
    }
    {
        let mut objects = vm.r2.objects.lock().unwrap();
        objects.remove(&R2Bucket::object_key(unfinished, "manifest.json"));
        objects.insert(R2Bucket::object_key(damaged, "complete.json"), b"other".to_vec());
        let key = R2Bucket::object_key(escaping, "manifest.json");
        let listing = String::from_utf8(objects[&key].clone()).unwrap().replace("0B/000.parquet", "0B/../../../outside.parquet");
        objects.insert(key, listing.into_bytes());
    }

    let report = vm.sync(PLENTY).await;

    assert_eq!(report.added, [good]);
    assert_eq!(report.failed.iter().map(|(date, _)| *date).collect::<Vec<_>>(), [damaged, escaping]);
    assert_eq!(day_names(vm.data.path()).unwrap().into_iter().collect::<Vec<_>>(), [good.to_string()]);
    let downloads = vm.downloads().len();
    let again = vm.sync(PLENTY).await;
    assert_eq!(again.added, Vec::<u32>::new());
    assert!(!vm.downloads()[downloads..].iter().any(|key| key.contains(&good.to_string())));
}

#[tokio::test]
async fn only_a_marked_folder_of_its_own_becomes_a_cache_and_the_cache_is_never_an_archive() {
    let vm = Vm::start();
    let bucket = vm.bucket();
    let refused = async |data: &Path, cache: &Path| {
        let error = sync_cache(data, cache, &vm.config, &bucket, PLENTY).await.unwrap_err();
        assert!(!cache.join(CACHE_FILE_NAME).exists(), "{error}");
    };
    let marked = |parent: Option<&Path>| {
        let folder = parent.map_or_else(|| tempdir().unwrap(), |parent| tempfile::tempdir_in(parent).unwrap());
        fs::write(folder.path().join(CACHE_MARK_FILE_NAME), "").unwrap();
        folder
    };

    let unmarked = tempdir().unwrap();
    refused(vm.data.path(), unmarked.path()).await;
    let archive = marked(None);
    fs::write(archive.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    refused(vm.data.path(), archive.path()).await;
    let used = marked(None);
    seal(used.path(), MOVED);
    refused(vm.data.path(), used.path()).await;
    assert!(store_dir(used.path(), MOVED).join(SYNTHETIC_FILES[0]).is_file());
    let nested = marked(Some(vm.data.path()));
    refused(vm.data.path(), nested.path()).await;
    let home = tempdir().unwrap();
    let hdd = tempdir().unwrap();
    fs::write(hdd.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    seal(home.path(), MOVED);
    seal(home.path(), KEPT);
    move_sealed_days(home.path(), hdd.path(), 1).unwrap();
    refused(home.path(), marked(None).path()).await;
    assert_eq!(warm_root(home.path()), Some(fs::canonicalize(hdd.path()).unwrap()));

    vm.publish(home.path(), KEPT);
    vm.sync(PLENTY).await;
    let spare = tempdir().unwrap();
    fs::write(spare.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    assert!(move_sealed_days(vm.data.path(), spare.path(), 1).is_err());
    assert_eq!(warm_root(vm.data.path()), Some(fs::canonicalize(vm.cache.path()).unwrap()));
    seal(vm.data.path(), 20_261_118);
    seal(vm.data.path(), 20_261_119);
    fs::write(vm.cache.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    assert!(move_sealed_days(vm.data.path(), vm.cache.path(), 1).is_err());
    assert!(store_dir(vm.data.path(), 20_261_118).is_dir());
    fs::remove_dir_all(vm.data.path().join("store/20261118")).unwrap();
    fs::remove_dir_all(vm.data.path().join("store/20261119")).unwrap();
    let sent = upload_sealed_days(vm.data.path(), &bucket, None).await.unwrap();
    assert_eq!((sent.uploaded, sent.failed), (Vec::new(), Vec::new()));
}

#[tokio::test]
async fn the_cache_command_waits_for_a_folder_and_never_prints_the_secret() {
    let source = tempdir().unwrap();
    seal(source.path(), MOVED);
    let vm = Vm::start();
    vm.publish(source.path(), MOVED);
    let run = |cache: Option<PathBuf>, capacity: &str| {
        let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_collector"));
        command.args(["warm", "cache", "--data"]).arg(vm.data.path()).env_remove(CACHE_DIR_VARIABLE).env_remove(LOCAL_KEEP_DAYS_VARIABLE).env(CACHE_CAPACITY_VARIABLE, capacity).env(R2_CONFIG_VARIABLE, &vm.config);
        if let Some(cache) = cache {
            command.env(CACHE_DIR_VARIABLE, cache);
        }
        let output = command.output().unwrap();
        let said = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert!(!said.contains(SECRET), "{said}");
        (output.status.code(), said)
    };

    assert_eq!(run(None, "").0, Some(0));
    assert_eq!(vm.downloads(), Vec::<String>::new());
    assert_eq!(run(Some(vm.cache.path().to_path_buf()), "0").0, Some(2));
    let (code, said) = run(Some(vm.cache.path().to_path_buf()), "1");

    assert_eq!(code, Some(0), "{said}");
    assert!(vm.cached(MOVED, "complete.json").is_file());
    for readable in [vm.cache.path().join(CACHE_FILE_NAME), vm.data.path().join("store/warm.json")] {
        assert_eq!(fs::metadata(&readable).unwrap().permissions().mode() & 0o777, 0o644, "{}", readable.display());
    }

    seal(vm.data.path(), MOVED);
    seal(vm.data.path(), KEPT);
    let with_window = |window: &str| {
        let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_collector"));
        command.args(["warm", "cache", "--data"]).arg(vm.data.path()).env(CACHE_DIR_VARIABLE, vm.cache.path()).env(R2_CONFIG_VARIABLE, &vm.config).env(LOCAL_KEEP_DAYS_VARIABLE, window);
        command.output().unwrap().status.code()
    };
    assert_eq!(with_window("0"), Some(2));
    assert!(store_dir(vm.data.path(), MOVED).is_dir());
    assert_eq!(with_window("1"), Some(0));
    assert!(!store_dir(vm.data.path(), MOVED).exists());
    assert!(store_dir(vm.data.path(), KEPT).is_dir());
}
