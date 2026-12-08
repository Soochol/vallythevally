use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use tokio::sync::Semaphore;
use collector::finalize::{fill_manifest, store_dir};
use collector::warm::{ALERT_COMMAND_VARIABLE, FailureKind, R2_CONFIG_VARIABLE, R2Bucket, UploadReport, move_sealed_days, upload_sealed_days};
use serde_json::json;
use server::collected_store::warm::WARM_ROOT_MARK_FILE_NAME;
use sha2::{Digest, Sha256};
use tempfile::{TempDir, tempdir};

const OLD: u32 = 20_261_110;
const NEW: u32 = 20_261_111;
const KEY_ID: &str = "synthetic-key-id";
const SECRET: &str = "synthetic-secret-value";
const FILES: [&str; 2] = ["0B/000.parquet", "0D/001.parquet"];

#[derive(Default)]
struct Remote {
    objects: BTreeMap<String, Vec<u8>>,
    requests: Vec<Seen>,
    failures: VecDeque<(String, StatusCode)>,
    locked: bool,
    corrupting: Option<String>,
    holding: Option<Held>,
}

#[derive(Clone)]
struct Held {
    key_part: String,
    arrived: Arc<Semaphore>,
    release: Arc<Semaphore>,
}

struct Seen {
    method: Method,
    key: String,
    headers: HeaderMap,
    body_sha256: String,
}

#[derive(Clone)]
struct FakeR2 {
    remote: Arc<Mutex<Remote>>,
    endpoint: String,
}

impl FakeR2 {
    async fn start() -> FakeR2 {
        let remote = Arc::new(Mutex::new(Remote::default()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().fallback(serve).with_state(remote.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        FakeR2 { remote, endpoint }
    }

    fn remote(&self) -> std::sync::MutexGuard<'_, Remote> {
        self.remote.lock().unwrap()
    }

    fn keys(&self) -> Vec<String> {
        self.remote().objects.keys().cloned().collect()
    }

    fn put_order(&self) -> Vec<String> {
        self.remote().requests.iter().filter(|seen| seen.method == Method::PUT).map(|seen| seen.key.clone()).collect()
    }

    fn config(&self, folder: &Path, bucket: &str) -> PathBuf {
        let path = folder.join(format!("r2-{bucket}"));
        write_config(&path, &format!("endpoint={}\nbucket={bucket}\naccess_key_id={KEY_ID}\nsecret_access_key={SECRET}\n", self.endpoint), 0o600);
        path
    }
}

async fn serve(State(remote): State<Arc<Mutex<Remote>>>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let key = uri.path().trim_start_matches('/').to_string();
    let held = remote.lock().unwrap().holding.clone().filter(|held| key.contains(&held.key_part));
    if let Some(held) = held {
        held.arrived.add_permits(1);
        held.release.acquire().await.unwrap().forget();
        held.release.add_permits(1);
    }
    let mut remote = remote.lock().unwrap();
    remote.requests.push(Seen { method: method.clone(), key: key.clone(), headers: headers.clone(), body_sha256: sha256(&body) });
    if let Some(index) = remote.failures.iter().position(|(part, _)| key.contains(part.as_str())) {
        let (_, status) = remote.failures.remove(index).unwrap();
        return (status, "<Error><Code>Injected</Code></Error>").into_response();
    }
    if method == Method::PUT {
        if remote.objects.contains_key(&key) && remote.locked {
            return (StatusCode::CONFLICT, "<Error><Code>ObjectLockedByBucketPolicy</Code></Error>").into_response();
        }
        if remote.objects.contains_key(&key) && headers.get(header::IF_NONE_MATCH).is_some_and(|value| value == "*") {
            return StatusCode::PRECONDITION_FAILED.into_response();
        }
        let mut stored = body.to_vec();
        if remote.corrupting.as_deref().is_some_and(|part| key.contains(part)) {
            stored[0] ^= 1;
        }
        remote.objects.insert(key, stored);
        return StatusCode::OK.into_response();
    }
    match remote.objects.get(&key) {
        Some(object) => object.clone().into_response(),
        None => (StatusCode::NOT_FOUND, "<Error><Code>NoSuchKey</Code></Error>").into_response(),
    }
}

struct Site {
    data: TempDir,
    config: TempDir,
}

impl Site {
    fn with_days(days: &[u32]) -> Site {
        let site = Site { data: tempdir().unwrap(), config: tempdir().unwrap() };
        for &date in days {
            seal(site.data.path(), date, "rows");
        }
        site
    }

    fn bucket(&self, r2: &FakeR2, name: &str) -> R2Bucket {
        R2Bucket::load(&r2.config(self.config.path(), name)).unwrap().unwrap().with_retry_pause(Duration::ZERO)
    }

    async fn upload(&self, r2: &FakeR2) -> UploadReport {
        upload_sealed_days(self.data.path(), &self.bucket(r2, "sealed"), None).await.unwrap()
    }

    fn receipt(&self, date: u32) -> PathBuf {
        self.data.path().join("store/uploads").join(format!("{date}.json"))
    }
}

fn seal(data: &Path, date: u32, label: &str) {
    let day = store_dir(data, date);
    let mut verified = Vec::new();
    for path in FILES {
        let rows = format!("{label} of {date} {path}");
        fs::create_dir_all(day.join(path).parent().unwrap()).unwrap();
        fs::write(day.join(path), &rows).unwrap();
        verified.push(json!({"path": path, "rows": 1, "bytes": rows.len()}));
    }
    fs::write(day.join("verify.json"), json!({"passed": true, "files": verified}).to_string()).unwrap();
    fs::write(day.join("complete.json"), json!({"format_version": 1, "date": date, "verify": {"passed": true}}).to_string()).unwrap();
    fill_manifest(data, date).unwrap();
}

fn object(bucket: &str, date: u32, path: &str) -> String {
    format!("{bucket}/store/v1/{date}/{path}")
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn write_config(path: &Path, text: &str, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

fn failed_days(report: &UploadReport) -> Vec<u32> {
    report.failed.iter().map(|failure| failure.date).collect()
}

fn failed_kinds(report: &UploadReport) -> Vec<FailureKind> {
    report.failed.iter().map(|failure| failure.kind).collect()
}

#[tokio::test]
async fn every_file_goes_up_signed_and_conditional_with_the_manifest_last_and_only_once() {
    let site = Site::with_days(&[OLD, NEW]);
    let r2 = FakeR2::start().await;

    let report = site.upload(&r2).await;

    assert_eq!((report.uploaded.clone(), failed_days(&report)), (vec![NEW, OLD], Vec::new()));
    for date in [OLD, NEW] {
        for path in FILES.into_iter().chain(["complete.json", "verify.json", "manifest.json"]) {
            assert_eq!(r2.remote().objects[&object("sealed", date, path)], fs::read(store_dir(site.data.path(), date).join(path)).unwrap(), "{date} {path}");
        }
        assert!(site.receipt(date).is_file());
    }
    let puts = r2.put_order();
    assert_eq!(puts.len(), 10);
    assert_eq!(puts[4], object("sealed", NEW, "manifest.json"));
    assert_eq!(puts[9], object("sealed", OLD, "manifest.json"));
    for seen in r2.remote().requests.iter().filter(|seen| seen.method == Method::PUT) {
        assert_eq!(seen.headers[header::IF_NONE_MATCH], "*");
        assert_eq!(seen.headers["x-amz-content-sha256"], seen.body_sha256.as_str());
        let authorization = seen.headers[header::AUTHORIZATION].to_str().unwrap();
        assert!(authorization.starts_with(&format!("AWS4-HMAC-SHA256 Credential={KEY_ID}/")), "{authorization}");
        assert!(authorization.contains("/auto/s3/aws4_request,SignedHeaders=host;if-none-match;x-amz-content-sha256;x-amz-date,"));
        assert!(!authorization.contains(SECRET));
    }
    let requests = r2.remote().requests.len();
    let again = site.upload(&r2).await;
    assert_eq!((again.uploaded, again.failed), (Vec::new(), Vec::new()));
    assert_eq!(r2.remote().requests.len(), requests);
}

#[tokio::test]
async fn objects_left_by_an_earlier_attempt_are_checked_instead_of_overwritten() {
    for locked in [false, true] {
        let site = Site::with_days(&[NEW]);
        let r2 = FakeR2::start().await;
        r2.remote().locked = locked;
        let early = fs::read(store_dir(site.data.path(), NEW).join(FILES[0])).unwrap();
        r2.remote().objects.insert(object("sealed", NEW, FILES[0]), early);

        let report = site.upload(&r2).await;

        assert_eq!((report.uploaded, report.failed), (vec![NEW], Vec::new()), "locked={locked}");
        assert_eq!(r2.keys().len(), 5);
    }
}

#[tokio::test]
async fn an_object_with_other_content_fails_the_day_and_is_left_as_it_is() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    r2.remote().objects.insert(object("sealed", NEW, FILES[1]), b"someone else".to_vec());

    let report = site.upload(&r2).await;

    assert_eq!((failed_days(&report), failed_kinds(&report)), (vec![NEW], vec![FailureKind::OverwriteRefused]));
    assert_eq!(r2.remote().objects[&object("sealed", NEW, FILES[1])], b"someone else");
    assert!(!r2.remote().objects.contains_key(&object("sealed", NEW, "manifest.json")));
    assert!(!site.receipt(NEW).exists());
}

#[tokio::test]
async fn a_day_sealed_again_with_other_content_adds_nothing_to_the_uploaded_one() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    site.upload(&r2).await;
    fs::remove_dir_all(store_dir(site.data.path(), NEW)).unwrap();
    seal(site.data.path(), NEW, "rewritten");
    let before = r2.remote().objects.clone();
    let requests = r2.remote().requests.len();

    let report = site.upload(&r2).await;

    assert_eq!((failed_days(&report), failed_kinds(&report)), (vec![NEW], vec![FailureKind::OverwriteRefused]));
    assert_eq!(r2.remote().objects, before);
    assert_eq!(r2.remote().requests.len(), requests + 1);
}

#[tokio::test]
async fn a_day_that_no_longer_matches_its_manifest_sends_nothing() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let file = store_dir(site.data.path(), NEW).join(FILES[1]);
    let mut bytes = fs::read(&file).unwrap();
    bytes[0] ^= 1;
    fs::write(&file, bytes).unwrap();

    let report = site.upload(&r2).await;

    assert_eq!((failed_days(&report), failed_kinds(&report)), (vec![NEW], vec![FailureKind::LocalDay]));
    assert_eq!(r2.put_order(), Vec::<String>::new());
}

#[tokio::test]
async fn a_stored_object_that_does_not_read_back_the_same_is_not_counted_as_uploaded() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    r2.remote().corrupting = Some(FILES[0].to_string());

    let report = site.upload(&r2).await;

    assert_eq!(failed_days(&report), [NEW]);
    assert!(!site.receipt(NEW).exists());
    assert!(!r2.remote().objects.contains_key(&object("sealed", NEW, "manifest.json")));
}

#[tokio::test]
async fn passing_errors_are_retried_and_a_lasting_one_does_not_stop_the_other_days() {
    let site = Site::with_days(&[OLD, NEW]);
    let r2 = FakeR2::start().await;
    r2.remote().failures.extend([
        (format!("{NEW}/{}", FILES[0]), StatusCode::SERVICE_UNAVAILABLE),
        (format!("{NEW}/{}", FILES[0]), StatusCode::TOO_MANY_REQUESTS),
    ]);
    r2.remote().failures.extend(std::iter::repeat_n((format!("{OLD}/{}", FILES[0]), StatusCode::INTERNAL_SERVER_ERROR), 3));

    let report = site.upload(&r2).await;

    assert_eq!((report.uploaded.clone(), failed_days(&report)), (vec![NEW], vec![OLD]));
    assert_eq!(failed_kinds(&report), [FailureKind::Unavailable]);
    assert!(report.failed[0].detail.contains("HTTP 500 Injected"), "{}", report.failed[0].detail);
    assert!(r2.remote().failures.is_empty());
    let retried = site.upload(&r2).await;
    assert_eq!((retried.uploaded, retried.failed), (vec![OLD], Vec::new()));
}

#[tokio::test]
async fn a_refused_request_is_not_retried() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    r2.remote().failures.push_back(("manifest.json".to_string(), StatusCode::FORBIDDEN));

    let report = site.upload(&r2).await;

    assert_eq!((failed_days(&report), failed_kinds(&report)), (vec![NEW], vec![FailureKind::Rejected]));
    assert_eq!(r2.remote().requests.len(), 1);
}

#[tokio::test]
async fn days_moved_to_the_warm_root_are_filled_in_from_there() {
    let site = Site::with_days(&[OLD, NEW]);
    let warm = tempdir().unwrap();
    fs::write(warm.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    move_sealed_days(site.data.path(), warm.path(), 1).unwrap();
    let r2 = FakeR2::start().await;

    let report = site.upload(&r2).await;

    assert_eq!((report.uploaded, report.failed), (vec![NEW, OLD], Vec::new()));
    assert!(r2.remote().objects.contains_key(&object("sealed", OLD, FILES[0])));
}

#[tokio::test]
async fn a_day_already_uploaded_is_not_sent_again_after_it_moves() {
    let site = Site::with_days(&[OLD, NEW]);
    let r2 = FakeR2::start().await;
    site.upload(&r2).await;
    let warm = tempdir().unwrap();
    fs::write(warm.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    move_sealed_days(site.data.path(), warm.path(), 1).unwrap();
    let requests = r2.remote().requests.len();

    let report = site.upload(&r2).await;

    assert_eq!((report.uploaded, report.failed), (Vec::new(), Vec::new()));
    assert_eq!(r2.remote().requests.len(), requests);
    fs::remove_file(warm.path().join(WARM_ROOT_MARK_FILE_NAME)).unwrap();
    assert!(site.upload(&r2).await.unreachable_warm_root.is_some());
}

#[tokio::test]
async fn a_day_being_uploaded_is_not_moved_until_its_upload_ends() {
    let site = Site::with_days(&[OLD, NEW]);
    let warm = tempdir().unwrap();
    fs::write(warm.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    let r2 = FakeR2::start().await;
    let held = Held { key_part: format!("{OLD}/"), arrived: Arc::new(Semaphore::new(0)), release: Arc::new(Semaphore::new(0)) };
    r2.remote().holding = Some(held.clone());

    let moving = async {
        held.arrived.acquire().await.unwrap().forget();
        let (data, warm) = (site.data.path().to_path_buf(), warm.path().to_path_buf());
        let handle = tokio::task::spawn_blocking(move || move_sealed_days(&data, &warm, 1).unwrap());
        tokio::time::sleep(Duration::from_millis(300)).await;
        let finished_during_upload = handle.is_finished();
        held.release.add_permits(1);
        (finished_during_upload, handle.await.unwrap())
    };
    let (report, (finished_during_upload, moved)) = tokio::join!(site.upload(&r2), moving);

    assert!(!finished_during_upload);
    assert_eq!((report.uploaded, report.failed), (vec![NEW, OLD], Vec::new()));
    assert_eq!((moved.moved, moved.failed), (vec![OLD], Vec::new()));
}

#[tokio::test]
async fn another_destination_or_a_named_date_is_checked_again() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    site.upload(&r2).await;

    let elsewhere = upload_sealed_days(site.data.path(), &site.bucket(&r2, "other"), None).await.unwrap();
    assert_eq!(elsewhere.uploaded, [NEW]);
    assert!(r2.remote().objects.contains_key(&object("other", NEW, "manifest.json")));

    r2.remote().objects.remove(&object("sealed", NEW, FILES[0]));
    let named = upload_sealed_days(site.data.path(), &site.bucket(&r2, "sealed"), Some(NEW)).await.unwrap();
    assert_eq!((named.uploaded, named.failed), (vec![NEW], Vec::new()));
    assert!(r2.remote().objects.contains_key(&object("sealed", NEW, FILES[0])));
}

async fn command(site: &Site, config: Option<&Path>) -> Output {
    let mut command = tokio::process::Command::new(env!("CARGO_BIN_EXE_collector"));
    command.args(["warm", "upload", "--data"]).arg(site.data.path()).env_remove(R2_CONFIG_VARIABLE).env("RUST_LOG", "trace");
    if let Some(config) = config {
        command.env(R2_CONFIG_VARIABLE, config);
    }
    command.output().await.unwrap()
}

fn said(output: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr))
}

#[tokio::test]
async fn the_command_uploads_without_ever_printing_the_secret() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");

    let output = command(&site, Some(&config)).await;

    assert!(output.status.success(), "{}", said(&output));
    assert!(said(&output).contains("1일 올림"), "{}", said(&output));
    assert_eq!(r2.keys().len(), 5);
    assert!(!said(&output).contains(SECRET) && !said(&output).contains(KEY_ID), "{}", said(&output));
}

#[tokio::test]
async fn the_command_does_nothing_until_a_config_file_exists() {
    let site = Site::with_days(&[NEW]);
    let absent = site.config.path().join("absent");

    for config in [None, Some(Path::new("")), Some(absent.as_path())] {
        let output = command(&site, config).await;
        assert!(output.status.success(), "{config:?}: {}", said(&output));
    }
    assert!(!site.data.path().join("store/uploads").exists());
}

#[test]
fn the_unit_speaks_only_for_runs_the_command_could_not_finish() {
    let unit = include_str!("../../../deploy/systemd/vally-warm-upload.service");
    let script = unit.lines().find_map(|line| line.strip_prefix("ExecStopPost=/bin/sh -c '")).unwrap().strip_suffix('\'').unwrap();
    let home = tempdir().unwrap();
    let alerts = Alerts::at(&home.path().join(".local/bin/vally-collector-alert-telegram"));
    let script = script.replace("%t", home.path().to_str().unwrap()).replace("%h", home.path().to_str().unwrap());

    let runs = [("success", "0"), ("exit-code", "1"), ("signal", "KILL"), ("exit-code", "101"), ("exit-code", "1"), ("timeout", "TERM")];
    let sent: Vec<usize> = runs
        .into_iter()
        .map(|(result, exit)| {
            let status = std::process::Command::new("/bin/sh").args(["-c", &script]).env("SERVICE_RESULT", result).env("EXIT_STATUS", exit).status().unwrap();
            assert!(status.success(), "{result} {exit}");
            alerts.sent().len()
        })
        .collect();

    assert_eq!(sent, [0, 0, 1, 1, 1, 2]);
}

struct Alerts {
    sender: PathBuf,
    log: PathBuf,
}

impl Alerts {
    fn at(sender: &Path) -> Alerts {
        let log = sender.with_extension("log");
        fs::create_dir_all(sender.parent().unwrap()).unwrap();
        write_config(sender, &format!("#!/bin/sh\necho \"$1\" >> {}\n", log.display()), 0o700);
        Alerts { sender: sender.to_path_buf(), log }
    }

    fn sent(&self) -> Vec<String> {
        fs::read_to_string(&self.log).map_or_else(|_| Vec::new(), |text| text.lines().map(str::to_string).collect())
    }

    async fn run(&self, site: &Site, config: &Path) -> Vec<String> {
        let before = self.sent().len();
        tokio::process::Command::new(env!("CARGO_BIN_EXE_collector"))
            .args(["warm", "upload", "--data"])
            .arg(site.data.path())
            .env(R2_CONFIG_VARIABLE, config)
            .env(ALERT_COMMAND_VARIABLE, &self.sender)
            .output()
            .await
            .unwrap();
        self.sent().split_off(before)
    }
}

fn damage(site: &Site, date: u32) -> Vec<u8> {
    let file = store_dir(site.data.path(), date).join(FILES[0]);
    let original = fs::read(&file).unwrap();
    let mut damaged = original.clone();
    damaged[0] ^= 1;
    fs::write(&file, damaged).unwrap();
    original
}

#[tokio::test]
async fn a_day_that_keeps_failing_does_not_silence_other_days_or_other_kinds() {
    let site = Site::with_days(&[OLD]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");
    let alerts = Alerts::at(&site.config.path().join("alert"));
    let original = damage(&site, OLD);

    let first = alerts.run(&site, &config).await;
    assert_eq!(first.len(), 1, "{first:?}");
    assert!(first[0].contains("날짜 폴더·디스크 문제: 20261110"), "{first:?}");
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());

    seal(site.data.path(), NEW, "rows");
    damage(&site, NEW);
    let another_day = alerts.run(&site, &config).await;
    assert!(another_day.len() == 1 && another_day[0].contains("20261111") && !another_day[0].contains("20261110"), "{another_day:?}");

    fs::write(store_dir(site.data.path(), OLD).join(FILES[0]), &original).unwrap();
    r2.remote().failures.push_back((format!("{OLD}/manifest.json"), StatusCode::FORBIDDEN));
    let another_kind = alerts.run(&site, &config).await;
    assert!(another_kind.len() == 1 && another_kind[0].contains("R2가 요청을 거절: 20261110"), "{another_kind:?}");
}

#[tokio::test]
async fn a_day_sealed_again_is_reported_once_as_a_refused_overwrite_and_again_only_after_it_was_resolved() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");
    let alerts = Alerts::at(&site.config.path().join("alert"));
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());
    let uploaded = store_dir(site.data.path(), NEW);
    let kept = site.config.path().join("kept");
    fs::rename(&uploaded, &kept).unwrap();
    seal(site.data.path(), NEW, "rewritten");

    let refused = alerts.run(&site, &config).await;
    assert!(refused.len() == 1 && refused[0].contains("덮어쓰기 거부") && refused[0].contains("20261111"), "{refused:?}");
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());

    let rewritten = site.config.path().join("rewritten");
    fs::rename(&uploaded, &rewritten).unwrap();
    fs::rename(&kept, &uploaded).unwrap();
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());
    fs::rename(&uploaded, &kept).unwrap();
    fs::rename(&rewritten, &uploaded).unwrap();
    assert_eq!(alerts.run(&site, &config).await.len(), 1);
}

#[tokio::test]
async fn an_alert_that_could_not_be_sent_is_tried_again_and_setup_failures_are_reported_once() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");
    let alerts = Alerts::at(&site.config.path().join("alert"));
    damage(&site, NEW);

    write_config(&alerts.sender, "#!/bin/sh\nexit 1\n", 0o700);
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());
    let alerts = Alerts::at(&alerts.sender);
    assert_eq!(alerts.run(&site, &config).await.len(), 1);

    write_config(&config, "endpoint=nothing\n", 0o600);
    let setup = alerts.run(&site, &config).await;
    assert!(setup.len() == 1 && setup[0].contains("설정·실행 오류"), "{setup:?}");
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());
}

#[tokio::test]
async fn a_setup_failure_is_reported_again_after_a_run_without_a_config() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");
    let readable_by_others = site.config.path().join("open");
    write_config(&readable_by_others, &fs::read_to_string(&config).unwrap(), 0o644);
    let alerts = Alerts::at(&site.config.path().join("alert"));

    assert_eq!(alerts.run(&site, &readable_by_others).await.len(), 1);
    assert_eq!(alerts.run(&site, &readable_by_others).await, Vec::<String>::new());
    assert_eq!(alerts.run(&site, &site.config.path().join("absent")).await, Vec::<String>::new());
    assert_eq!(alerts.run(&site, &readable_by_others).await.len(), 1);
}

#[tokio::test]
async fn a_run_without_a_config_does_not_forget_which_days_were_reported() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let config = r2.config(site.config.path(), "sealed");
    let alerts = Alerts::at(&site.config.path().join("alert"));
    damage(&site, NEW);

    assert_eq!(alerts.run(&site, &config).await.len(), 1);
    assert_eq!(alerts.run(&site, &site.config.path().join("absent")).await, Vec::<String>::new());
    assert_eq!(alerts.run(&site, &config).await, Vec::<String>::new());
}

#[tokio::test]
async fn an_unsafe_config_is_refused_before_any_request_and_without_echoing_values() {
    let site = Site::with_days(&[NEW]);
    let r2 = FakeR2::start().await;
    let path = site.config.path().join("r2");
    let good = format!("endpoint={}\nbucket=sealed\naccess_key_id={KEY_ID}\nsecret_access_key={SECRET}\n", r2.endpoint);
    let cases = [
        ("open permission", good.clone(), 0o644),
        ("plain remote endpoint", good.replace(&r2.endpoint, "http://example.invalid"), 0o600),
        ("endpoint with a path", good.replace(&r2.endpoint, "https://example.invalid/path"), 0o600),
        ("bucket with a slash", good.replace("bucket=sealed", "bucket=sealed/else"), 0o600),
        ("secret on its own line", good.replace("secret_access_key=", ""), 0o600),
        ("repeated key", format!("{good}bucket=other\n"), 0o600),
        ("missing key", good.replace(&format!("access_key_id={KEY_ID}\n"), ""), 0o600),
    ];
    for (case, text, mode) in cases {
        write_config(&path, &text, mode);
        let output = command(&site, Some(&path)).await;
        assert_eq!(output.status.code(), Some(1), "{case}: {}", said(&output));
        assert!(!said(&output).contains(SECRET), "{case}: {}", said(&output));
    }
    assert!(r2.remote().requests.is_empty());
}
