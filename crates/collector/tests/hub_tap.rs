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

fn socket_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("ht").tempdir_in("/tmp").unwrap()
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
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let text = frame(1);
    for number in 0..100_000i64 {
        feed.offer_frame(BASE_MS + number, &text);
        if number % 10_000 == 0 {
            assert_eq!(feed.hub_queued(), Some(0));
        }
    }
    feed.on_link(BASE_MS, true);
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    assert_eq!(feed.hub_queued(), Some(0));
    assert_eq!(stats.snapshot(), HubTapLine { connected: false, sent: 0, dropped: 0, dropped_idle: 100_000 });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_connected_client_receives_every_record_in_order_with_the_original_bytes() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;

    let frames: Vec<Utf8Bytes> = (0..300).map(frame).collect();
    feed.on_link(BASE_MS + 1, false);
    for (number, text) in frames.iter().enumerate().take(151) {
        feed.offer_frame(BASE_MS + 10 + number as i64, text);
    }
    tokio::time::sleep(Duration::from_millis(2)).await;
    feed.on_link(BASE_MS + 5_000, true);
    for (number, text) in frames.iter().enumerate().skip(151) {
        feed.offer_frame(BASE_MS + 10 + number as i64, text);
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
async fn a_client_that_connects_late_first_gets_the_current_link_state() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    feed.on_link(BASE_MS + 10, true);
    feed.offer_frame(BASE_MS + 11, &frame(1));
    feed.on_link(BASE_MS + 20, false);
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    let mut first = connected_client(dir.path(), &stats).await;
    let marker = frame(2);
    feed.offer_frame(BASE_MS + 30, &marker);
    let records = read_records(&mut first, 2).await;
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 20, kind: RecordKind::LinkDown, payload: Vec::new() });
    assert_eq!(records[1], DecodedRecord { recv_ms: BASE_MS + 30, kind: RecordKind::Frame, payload: marker.as_str().as_bytes().to_vec() });

    feed.on_link(BASE_MS + 40, true);
    tokio::time::sleep(Duration::from_millis(3)).await;
    let mut second = UnixStream::connect(socket_path(dir.path(), &key())).await.unwrap();
    let records = read_records(&mut second, 1).await;
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 40, kind: RecordKind::LinkUp, payload: Vec::new() });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_client_that_connects_before_any_link_event_gets_no_link_record() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;
    let marker = frame(3);
    feed.offer_frame(BASE_MS, &marker);
    let records = read_records(&mut client, 1).await;
    assert_eq!(records[0].kind, RecordKind::Frame);
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_client_that_stops_reading_loses_batches_then_the_link_is_cut_after_one_second_and_a_new_client_starts_fresh() {
    let dir = socket_dir();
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
    let dir = socket_dir();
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
    let dir = socket_dir();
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
    let dir = socket_dir();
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

    let dir = socket_dir();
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
    let dir = socket_dir();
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

#[tokio::test(start_paused = true)]
async fn a_link_down_survives_a_brief_wouldblock_batch_drop_and_is_delivered_next() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;

    feed.on_link(BASE_MS + 1, true);
    let initial = read_records(&mut client, 1).await;
    assert_eq!(initial[0], DecodedRecord { recv_ms: BASE_MS + 1, kind: RecordKind::LinkUp, payload: Vec::new() });

    let big = bulky_frame(40_000);
    for _ in 0..200 {
        for _ in 0..8 {
            feed.offer_frame(BASE_MS + 10, &big);
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
        if stats.snapshot().dropped > 0 {
            break;
        }
    }
    let before_down = stats.snapshot();
    assert!(before_down.connected && before_down.dropped > 0, "{before_down:?}");

    feed.on_link(BASE_MS + 500, false);
    for _ in 0..5 {
        for _ in 0..4 {
            feed.offer_frame(BASE_MS + 501, &big);
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    let while_blocked = stats.snapshot();
    assert!(while_blocked.connected && while_blocked.dropped > before_down.dropped, "{while_blocked:?}");

    let mut raw = Vec::new();
    let mut saw_link_down = false;
    for _ in 0..500 {
        let mut chunk = vec![0u8; 262_144];
        match timeout(Duration::from_millis(20), client.read(&mut chunk)).await {
            Ok(Ok(read)) if read > 0 => {
                raw.extend_from_slice(&chunk[..read]);
                if let Ok(records) = decode_records(&raw)
                    && records.iter().any(|record| record.kind == RecordKind::LinkDown && record.recv_ms == BASE_MS + 500)
                {
                    saw_link_down = true;
                    break;
                }
            }
            _ => {}
        }
    }
    assert!(saw_link_down, "짧은 WouldBlock 동안 버려진 묶음 뒤에도 LinkDown이 전달돼야 한다");
    assert!(stats.snapshot().connected);
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_full_data_channel_never_drops_a_link_state_update() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;

    let sample = frame(9);
    for number in 0..20_000i64 {
        feed.offer_frame(BASE_MS + number, &sample);
    }
    assert!(stats.snapshot().dropped > 0, "데이터 채널이 가득 찼어야 한다");
    feed.on_link(BASE_MS + 99_999, false);

    let mut decoder = hub_tap::Decoder::default();
    let mut frames_before_down = 0;
    let mut down = None;
    for _ in 0..200 {
        let mut chunk = vec![0u8; 262_144];
        let read = timeout(Duration::from_secs(5), client.read(&mut chunk)).await.unwrap().unwrap();
        assert!(read > 0);
        for record in decoder.push(&chunk[..read]).unwrap() {
            if record.kind == RecordKind::Frame {
                frames_before_down += 1;
            } else {
                down = Some(record);
            }
        }
        if down.is_some() {
            break;
        }
    }
    assert_eq!(down, Some(DecodedRecord { recv_ms: BASE_MS + 99_999, kind: RecordKind::LinkDown, payload: Vec::new() }));
    assert!(frames_before_down > 0, "가득 찬 채널에 남은 프레임이 링크 끊김보다 먼저 와야 한다");
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn reconnecting_after_a_stall_delivers_the_current_link_state_first() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut first = connected_client(dir.path(), &stats).await;

    feed.on_link(BASE_MS + 1, true);
    let initial = read_records(&mut first, 1).await;
    assert_eq!(initial[0].kind, RecordKind::LinkUp);

    let big = bulky_frame(40_000);
    for _ in 0..200 {
        for _ in 0..8 {
            feed.offer_frame(BASE_MS + 10, &big);
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
        if stats.snapshot().dropped > 0 {
            break;
        }
    }
    feed.on_link(BASE_MS + 900, false);
    tokio::time::sleep(Duration::from_millis(1_200)).await;
    until_connected(&stats, false).await;
    drop(first);

    let mut reconnected = connected_client(dir.path(), &stats).await;
    let records = read_records(&mut reconnected, 1).await;
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 900, kind: RecordKind::LinkDown, payload: Vec::new() });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn frames_queued_before_a_link_down_are_delivered_before_it() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;
    feed.on_link(BASE_MS + 1, true);
    let initial = read_records(&mut client, 1).await;
    assert_eq!(initial[0].kind, RecordKind::LinkUp);

    let early = frame(1);
    let late = frame(2);
    feed.offer_frame(BASE_MS + 10, &early);
    feed.offer_frame(BASE_MS + 11, &late);
    feed.on_link(BASE_MS + 12, false);
    let records = read_records(&mut client, 3).await;
    assert_eq!(records[0], DecodedRecord { recv_ms: BASE_MS + 10, kind: RecordKind::Frame, payload: early.as_str().as_bytes().to_vec() });
    assert_eq!(records[1], DecodedRecord { recv_ms: BASE_MS + 11, kind: RecordKind::Frame, payload: late.as_str().as_bytes().to_vec() });
    assert_eq!(records[2], DecodedRecord { recv_ms: BASE_MS + 12, kind: RecordKind::LinkDown, payload: Vec::new() });
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_backlog_larger_than_one_batch_is_delivered_whole_before_the_link_down() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;
    feed.on_link(BASE_MS + 1, true);
    read_records(&mut client, 1).await;

    for number in 0..1_200 {
        feed.offer_frame(BASE_MS + 10 + number as i64, &frame(number));
    }
    feed.on_link(BASE_MS + 5_000, false);
    let records = read_records(&mut client, 1_201).await;
    assert_eq!(stats.snapshot().dropped, 0);
    assert_eq!(records.iter().position(|record| record.kind == RecordKind::LinkDown), Some(1_200));
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_link_down_lands_between_frames_queued_before_and_after_it() {
    let dir = socket_dir();
    let (feed, worker, stats) = start(dir.path());
    let mut client = connected_client(dir.path(), &stats).await;
    feed.on_link(BASE_MS + 1, true);
    read_records(&mut client, 1).await;

    let before = frame(1);
    let after = frame(2);
    feed.offer_frame(BASE_MS + 10, &before);
    feed.on_link(BASE_MS + 11, false);
    feed.offer_frame(BASE_MS + 12, &after);
    let records = read_records(&mut client, 3).await;
    assert_eq!(records.iter().map(|record| record.kind).collect::<Vec<_>>(), vec![RecordKind::Frame, RecordKind::LinkDown, RecordKind::Frame]);
    assert_eq!(records[0].recv_ms, BASE_MS + 10);
    assert_eq!(records[2].recv_ms, BASE_MS + 12);
    drop(feed);
    worker.finish().await;
}

fn process_cpu_ms() -> f64 {
    let stat = std::fs::read_to_string("/proc/self/stat").unwrap();
    let fields: Vec<&str> = stat[stat.rfind(')').unwrap() + 2..].split_whitespace().collect();
    let ticks: f64 = fields[11].parse::<f64>().unwrap() + fields[12].parse::<f64>().unwrap();
    ticks * 10.0
}

fn thread_cpu_ms() -> f64 {
    let schedstat = std::fs::read_to_string("/proc/thread-self/schedstat").unwrap();
    schedstat.split_whitespace().next().unwrap().parse::<f64>().unwrap() / 1_000_000.0
}

struct Probe {
    offer_wall_ms: f64,
    offer_cpu_ms: f64,
    total_wall_ms: f64,
    process_cpu_ms: f64,
}

async fn probe_run(frames: &[(i64, Utf8Bytes)], mode: Mode) -> Probe {
    const CHUNK_SIZE: usize = 10_000;
    let dir = tempdir().unwrap();
    let hub_dir = socket_dir();
    let mut offering_ms = 0.0;
    let mut offer_cpu_ms = 0.0;
    let mut total_ms = 0.0;
    let cpu_started = process_cpu_ms();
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
        let thread_started = thread_cpu_ms();
        for (recv_ms, text) in chunk {
            feed.offer_frame(*recv_ms, text);
        }
        offer_cpu_ms += thread_cpu_ms() - thread_started;
        offering_ms += started.elapsed().as_secs_f64() * 1000.0;
        drop(feed);
        worker.finish().await;
        total_ms += started.elapsed().as_secs_f64() * 1000.0;
        if let Some(reader) = reader {
            let _ = reader.await;
        }
    }
    Probe { offer_wall_ms: offering_ms, offer_cpu_ms, total_wall_ms: total_ms, process_cpu_ms: process_cpu_ms() - cpu_started }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Off,
    NoClient,
    Connected,
}

type Pick = fn(&Probe) -> f64;

fn lowest(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::INFINITY, f64::min)
}

#[ignore]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hub_tap_perf_probe_50k_frames_with_the_tap_off_idle_and_connected() {
    const TOTAL_FRAMES: usize = 50_000;
    const TRIALS: usize = 7;

    let frames: Vec<(i64, Utf8Bytes)> = (0..TOTAL_FRAMES).map(|number| (BASE_MS + number as i64 * 10, frame(number))).collect();
    let modes = [Mode::Off, Mode::NoClient, Mode::Connected];
    for mode in modes {
        let _ = probe_run(&frames, mode).await;
    }
    let mut runs: Vec<Vec<Probe>> = modes.iter().map(|_| Vec::new()).collect();
    for _ in 0..TRIALS {
        for (mode, results) in modes.iter().zip(&mut runs) {
            results.push(probe_run(&frames, *mode).await);
        }
    }
    let best = |results: &[Probe], pick: Pick| lowest(&results.iter().map(pick).collect::<Vec<_>>());
    let columns: [(&str, Pick); 4] = [
        ("offer_wall_ms", |run| run.offer_wall_ms),
        ("offer_cpu_ms", |run| run.offer_cpu_ms),
        ("total_wall_ms", |run| run.total_wall_ms),
        ("process_cpu_ms", |run| run.process_cpu_ms),
    ];
    for (mode, results) in modes.iter().zip(&runs) {
        let mut line = format!("hub_perf_probe: mode={mode:?} frames={TOTAL_FRAMES} trials={TRIALS} (최솟값)");
        for (name, pick) in columns {
            let (value, base) = (best(results, pick), best(&runs[0], pick));
            line.push_str(&format!(" {name}={value:.1}({:+.1}%)", (value - base) / base * 100.0));
        }
        println!("{line}");
    }
    for (mode, results) in modes.iter().zip(&runs).skip(1) {
        let (value, base) = (best(results, |run| run.total_wall_ms), best(&runs[0], |run| run.total_wall_ms));
        let change = (value - base) / base * 100.0;
        assert!(change <= 10.0, "{mode:?}이 탭 끔보다 총 시간이 10%를 넘게 느리다: {change:.2}%");
    }
}
