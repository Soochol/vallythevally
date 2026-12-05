use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use collector::collect::link::Events;
use collector::collect::session::WallClock;
use collector::protocol::{HubTapLine, KeyName};
use collector::shared::hub::HubStats;
use collector::shared::hub::socket::{DecodedRecord, FORMAT_FOLDER, RecordKind, decode_records, socket_path};
use collector::shared::{HubTapSetting, LiveTapConfig, LiveTapFeed, LiveTapWorker, spawn_live_tap};
use tempfile::tempdir;
use tokio::io::AsyncReadExt;
use tokio::net::UnixStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Utf8Bytes;

const BASE_MS: i64 = 1_795_359_600_000 + 9 * 3_600_000;

struct FixedWall(i64);

impl WallClock for FixedWall {
    fn now_ms(&self) -> i64 {
        self.0
    }
}

fn key() -> KeyName {
    KeyName::parse("k1").unwrap()
}

fn hub_only(dir: &Path) -> LiveTapConfig {
    LiveTapConfig { hub: Some(HubTapSetting { dir: dir.to_path_buf(), events: Events::none() }), ..LiveTapConfig::none() }
}

fn start(dir: &Path) -> (LiveTapFeed, LiveTapWorker, Arc<HubStats>) {
    let (feed, worker) = spawn_live_tap(hub_only(dir), key(), Arc::new(FixedWall(BASE_MS))).unwrap();
    let stats = worker.hub_stats().unwrap();
    (feed, worker, stats)
}

fn frame(number: usize) -> Utf8Bytes {
    Utf8Bytes::from(format!(r#"{{"trnm":"REAL","data":[{{"type":"0B","item":"{:06}_AL","values":{{"20":"090001","10":"+71000","15":"+{number}","9081":"KRX"}}}}]}}"#, number % 1000))
}

fn bulky_frame(bytes: usize) -> Utf8Bytes {
    Utf8Bytes::from(format!(r#"{{"trnm":"REAL","pad":"{}"}}"#, "x".repeat(bytes)))
}

async fn connected_client(dir: &Path, stats: &HubStats) -> UnixStream {
    let client = UnixStream::connect(socket_path(dir, &key())).await.unwrap();
    until_connected(stats, true).await;
    client
}

async fn until_connected(stats: &HubStats, wanted: bool) {
    for _ in 0..5_000 {
        if stats.snapshot().connected == wanted {
            return;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    panic!("연결 상태가 {wanted}가 되지 않았다: {:?}", stats.snapshot());
}

async fn read_records(client: &mut UnixStream, count: usize) -> Vec<DecodedRecord> {
    let mut bytes = Vec::new();
    let mut records = Vec::new();
    while records.len() < count {
        let mut chunk = vec![0u8; 65_536];
        let read = timeout(Duration::from_secs(30), client.read(&mut chunk)).await.expect("레코드를 기다리다 시간이 지났다").unwrap();
        assert!(read > 0, "연결이 먼저 닫혔다");
        bytes.extend_from_slice(&chunk[..read]);
        records = decode_records(&bytes).unwrap_or_default();
    }
    records
}

#[tokio::test(start_paused = true)]
async fn without_a_client_a_hundred_thousand_frames_are_all_dropped_idle_and_nothing_queues() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let text = frame(1);
    for number in 0..100_000i64 {
        feed.offer_frame(BASE_MS + number, &text);
        if number % 10_000 == 0 {
            assert_eq!(feed.hub_queued(), Some(0));
        }
    }
    feed.on_link(BASE_MS, true);
    assert_eq!(feed.hub_queued(), Some(0));
    assert_eq!(stats.snapshot(), HubTapLine { connected: false, sent: 0, dropped: 0, dropped_idle: 100_001 });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_connected_client_receives_every_record_in_order_with_the_original_bytes() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;

    let frames: Vec<Utf8Bytes> = (0..300).map(frame).collect();
    feed.on_link(BASE_MS + 1, false);
    for (number, text) in frames.iter().enumerate() {
        feed.offer_frame(BASE_MS + 10 + number as i64, text);
        if number == 150 {
            feed.on_link(BASE_MS + 5_000, true);
        }
    }
    let records = read_records(&mut client, 302).await;
    assert_eq!(records.len(), 302);
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 1, kind: RecordKind::LinkDown, payload: Vec::new() });
    for number in 0..=150 {
        assert_eq!(records[1 + number].kind, RecordKind::Frame);
        assert_eq!(records[1 + number].recv_ms, BASE_MS + 10 + number as i64);
        assert_eq!(records[1 + number].payload, frames[number].as_str().as_bytes());
    }
    assert_eq!(records[152], DecodedRecord { recv_ms: BASE_MS + 5_000, kind: RecordKind::LinkUp, payload: Vec::new() });
    for number in 151..300 {
        assert_eq!(records[2 + number].kind, RecordKind::Frame);
        assert_eq!(records[2 + number].recv_ms, BASE_MS + 10 + number as i64);
        assert_eq!(records[2 + number].payload, frames[number].as_str().as_bytes());
    }
    assert_eq!(stats.snapshot(), HubTapLine { connected: true, sent: 302, dropped: 0, dropped_idle: 0 });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_client_that_stops_reading_loses_batches_then_the_link_is_cut_after_one_second_and_a_new_client_starts_fresh() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let stalled = connected_client(dir.path(), &stats).await;

    let big = bulky_frame(40_000);
    let mut offered = 0u64;
    for _ in 0..200 {
        for _ in 0..8 {
            feed.offer_frame(BASE_MS, &big);
            offered += 1;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
        if stats.snapshot().dropped > 0 {
            break;
        }
    }
    let blocked = stats.snapshot();
    assert!(blocked.connected && blocked.dropped > 0 && blocked.sent > 0, "{blocked:?}");
    assert!(blocked.sent + blocked.dropped <= offered, "{blocked:?} offered={offered}");

    tokio::time::sleep(Duration::from_millis(900)).await;
    assert!(stats.snapshot().connected, "1초가 안 지났으면 끊지 않는다");
    tokio::time::sleep(Duration::from_millis(300)).await;
    until_connected(&stats, false).await;

    feed.offer_frame(BASE_MS + 1, &big);
    assert_eq!(stats.snapshot().dropped_idle, 1, "끊긴 뒤에는 쌓지 않고 바로 버린다");
    drop(stalled);

    let mut fresh = connected_client(dir.path(), &stats).await;
    let after = stats.snapshot();
    let marker = frame(77);
    feed.offer_frame(BASE_MS + 99, &marker);
    let records = read_records(&mut fresh, 1).await;
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 99, kind: RecordKind::Frame, payload: marker.as_str().as_bytes().to_vec() });
    assert_eq!(stats.snapshot().sent, after.sent + 1);
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_slow_but_moving_client_is_never_cut() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;
    let big = bulky_frame(40_000);
    for _ in 0..40 {
        for _ in 0..8 {
            feed.offer_frame(BASE_MS, &big);
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
        let mut sink = vec![0u8; 150_000];
        let _ = timeout(Duration::from_millis(1), client.read(&mut sink)).await;
        tokio::time::sleep(Duration::from_millis(600)).await;
    }
    let after = stats.snapshot();
    assert!(after.dropped > 0, "막힌 적이 없어 시험이 뜻이 없다: {after:?}");
    assert!(after.connected, "{after:?}");
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_new_client_closes_the_old_connection() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let mut first = connected_client(dir.path(), &stats).await;
    let mut second = UnixStream::connect(socket_path(dir.path(), &key())).await.unwrap();

    let mut buffer = [0u8; 8];
    let ended = timeout(Duration::from_secs(5), first.read(&mut buffer)).await.expect("옛 연결이 닫히지 않았다").unwrap();
    assert_eq!(ended, 0);

    for _ in 0..1_000 {
        feed.offer_frame(BASE_MS, &frame(1));
        tokio::time::sleep(Duration::from_millis(2)).await;
        if stats.snapshot().sent > 0 {
            break;
        }
    }
    let records = read_records(&mut second, 1).await;
    assert_eq!(records[0].kind, RecordKind::Frame);
    assert!(stats.snapshot().connected);
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_client_that_hangs_up_is_noticed_without_any_frame() {
    let dir = tempdir().unwrap();
    let (feed, worker, stats) = start(dir.path());
    let client = connected_client(dir.path(), &stats).await;
    drop(client);
    until_connected(&stats, false).await;
    feed.offer_frame(BASE_MS, &frame(1));
    assert_eq!(stats.snapshot().dropped_idle, 1);
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_socket_folder_and_file_are_private_and_removed_when_the_tap_ends() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir().unwrap();
    let (feed, worker, _stats) = start(dir.path());
    let path = socket_path(dir.path(), &key());
    let folder = dir.path().join(FORMAT_FOLDER);
    assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    drop(feed);
    worker.finish().await;
    assert!(!path.exists());
}

#[tokio::test(start_paused = true)]
async fn a_stale_socket_file_is_replaced_and_an_unusable_folder_leaves_collection_alone() {
    let dir = tempdir().unwrap();
    let folder = dir.path().join(FORMAT_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(socket_path(dir.path(), &key()), b"stale").unwrap();
    let (feed, worker, stats) = start(dir.path());
    let _client = connected_client(dir.path(), &stats).await;
    drop(feed);
    worker.finish().await;

    let blocked = tempdir().unwrap();
    let not_a_folder = blocked.path().join("file");
    std::fs::write(&not_a_folder, b"x").unwrap();
    let (feed, worker) = spawn_live_tap(hub_only(&not_a_folder), key(), Arc::new(FixedWall(BASE_MS))).unwrap();
    assert!(worker.hub_stats().is_none());
    feed.offer_frame(BASE_MS, &frame(1));
    drop(feed);
    worker.finish().await;
}

async fn probe_run(frames: &[(i64, Utf8Bytes)], mode: Mode) -> (f64, f64) {
    const CHUNK_SIZE: usize = 10_000;
    let dir = tempdir().unwrap();
    let hub_dir = tempdir().unwrap();
    let mut offering_ms = 0.0;
    let mut total_ms = 0.0;
    for chunk in frames.chunks(CHUNK_SIZE) {
        let mut config = LiveTapConfig::for_shared_dir(dir.path().to_path_buf(), &key());
        if mode != Mode::Off {
            config.hub = Some(HubTapSetting { dir: hub_dir.path().to_path_buf(), events: Events::none() });
        }
        let (feed, worker) = spawn_live_tap(config, key(), Arc::new(FixedWall(BASE_MS))).unwrap();
        let reader = if mode == Mode::Connected {
            let stats = worker.hub_stats().unwrap();
            let client = connected_client(hub_dir.path(), &stats).await;
            Some(tokio::spawn(async move {
                let mut client = client;
                let mut sink = vec![0u8; 1 << 20];
                while client.read(&mut sink).await.is_ok_and(|read| read > 0) {}
            }))
        } else {
            None
        };
        let started = Instant::now();
        for (recv_ms, text) in chunk {
            feed.offer_frame(*recv_ms, text);
        }
        offering_ms += started.elapsed().as_secs_f64() * 1000.0;
        drop(feed);
        worker.finish().await;
        total_ms += started.elapsed().as_secs_f64() * 1000.0;
        if let Some(reader) = reader {
            let _ = reader.await;
        }
    }
    (offering_ms, total_ms)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Off,
    NoClient,
    Connected,
}

fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    values[values.len() / 2]
}

#[ignore]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hub_tap_perf_probe_50k_frames_with_the_tap_off_idle_and_connected() {
    const TOTAL_FRAMES: usize = 50_000;
    const TRIALS: usize = 5;

    let frames: Vec<(i64, Utf8Bytes)> = (0..TOTAL_FRAMES).map(|number| (BASE_MS + number as i64 * 10, frame(number))).collect();
    for mode in [Mode::Off, Mode::NoClient, Mode::Connected] {
        let _ = probe_run(&frames, mode).await;
    }
    let mut results: Vec<(Mode, Vec<f64>, Vec<f64>)> = [Mode::Off, Mode::NoClient, Mode::Connected].map(|mode| (mode, Vec::new(), Vec::new())).into();
    for _ in 0..TRIALS {
        for (mode, offering, total) in &mut results {
            let (offered_ms, finished_ms) = probe_run(&frames, *mode).await;
            offering.push(offered_ms);
            total.push(finished_ms);
        }
    }
    let base_offer = median(results[0].1.clone());
    let base_total = median(results[0].2.clone());
    for (mode, offering, total) in &results {
        let (offer_median, total_median) = (median(offering.clone()), median(total.clone()));
        println!(
            "hub_perf_probe: mode={mode:?} frames={TOTAL_FRAMES} trials={TRIALS} offer_ms={offer_median:.1} total_ms={total_median:.1} offer_delta_pct={:.2} total_delta_pct={:.2} total_fps={:.0}",
            (offer_median - base_offer) / base_offer * 100.0,
            (total_median - base_total) / base_total * 100.0,
            TOTAL_FRAMES as f64 / (total_median / 1000.0),
        );
    }
    let idle_total = median(results[1].2.clone());
    assert!((idle_total - base_total) / base_total * 100.0 <= 10.0, "탭 켬·연결 없음이 탭 끔보다 10%를 넘게 느리다");
}
