use std::io::Write;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use contract::SymbolCode;
use contract::device::DeviceKeyFingerprint;
use contract::feed::{FeedChannel, FeedClientMessage, FeedServerMessage, FeedVenue, PrintVenue, Sequence, SourceState, TradePrint, TradeSide};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use contract::ticket::{AccountId, Audience, TicketClaims, TicketHolder, TicketId, TicketSigner};
use domain::{KstDate, KstTime, TimeOfDay};
use feed_hub::{ConnId, ConnectionLimits, Hub, HubConfig, Now, Outbox, UPKEEP_INTERVAL, router, spawn_hub};
use feed_ingest::tap::SOURCE_LOG_WINDOW;
use feed_ingest::{IngestCommand, KeyName, TapConfig, TapKeyPlan, TapPlan, spawn_tap};
use futures_util::{SinkExt, StreamExt};
use market_time::Clock;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpSocket, UnixListener};
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use crate::tap_signal;

const NOW: i64 = 1_800_000_000;

struct Fixed;

impl Now for Fixed {
    fn unix_secs(&self) -> i64 {
        NOW
    }
}

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn keep_second_dispatcher_alive() {
    static SECOND: OnceLock<tracing::Dispatch> = OnceLock::new();
    SECOND.get_or_init(|| tracing::Dispatch::new(tracing_subscriber::registry()));
}

fn dispatch_for(filter: &str, captured: &Captured) -> tracing::Dispatch {
    keep_second_dispatcher_alive();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(filter))
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    tracing::Dispatch::new(subscriber)
}

fn run_with_logs<F, Fut>(filter: &str, body: F) -> String
where
    F: FnOnce(Captured) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let captured = Captured::default();
    let dispatch = dispatch_for(filter, &captured);
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    tracing::dispatcher::with_default(&dispatch, || {
        runtime.block_on(body(captured.clone()));
    });
    captured.text()
}

async fn wait_log(captured: &Captured, predicate: impl Fn(&str) -> bool) -> String {
    timeout(Duration::from_secs(5), async {
        loop {
            let text = captured.text();
            if predicate(&text) {
                return text;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("기대한 로그가 나오지 않았다:\n{}", captured.text()))
}

fn matching_lines<'a>(logs: &'a str, needle: &str) -> Vec<&'a str> {
    logs.lines().filter(|line| line.contains(needle)).collect()
}

fn ticket_for(signer: &TicketSigner, account: AccountId) -> String {
    let claims = TicketClaims::new(Audience::Rt, TicketHolder::Account { account, device_key: DeviceKeyFingerprint::from_bytes([2; 32]) }, TicketId::from_bytes([3; 16]), NOW).unwrap();
    signer.sign(&claims)
}

async fn connect_status(base: &str, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let request = format!("{base}/v1/feed?ticket={ticket}").into_client_request().unwrap();
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
        Err(error) => panic!("{error}"),
    }
}

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn start_time() -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap())
}

const TAP_FRAME: u8 = 0;
const TAP_LINK_UP: u8 = 1;
const TAP_LINK_DOWN: u8 = 2;

fn tap_record(recv_ms: i64, kind: u8, payload: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&u32::try_from(9 + payload.len()).unwrap().to_le_bytes());
    bytes.extend_from_slice(&recv_ms.to_le_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(payload.as_bytes());
    bytes
}

fn trade_frame(item: &str, hhmmss: &str, price: u32) -> String {
    serde_json::json!({
        "trnm": "REAL",
        "data": [{
            "type": "0B",
            "item": format!("{item}_AL"),
            "values": {"20": hhmmss, "10": price.to_string(), "15": "+5", "13": "100", "9081": "KRX", "11": "0"}
        }]
    })
    .to_string()
}

struct WorkDir(PathBuf);

impl WorkDir {
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn work_dir(name: &str) -> WorkDir {
    let dir = Path::new("/tmp").join(format!("fhlog{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("hub-tap-v1")).unwrap();
    assert!(dir.join("hub-tap-v1").join("live-1.sock").as_os_str().len() < 108, "소켓 경로가 너무 길다");
    WorkDir(dir)
}

#[test]
fn global_cap_rejection_logs_counts_without_ticket_secrets() {
    let signer = TicketSigner::from_seed(&[5; 32]).unwrap();
    let ticket_b = ticket_for(&signer, AccountId::from_bytes([2; 16]));
    let ticket_c = ticket_for(&signer, AccountId::from_bytes([3; 16]));

    let logs = run_with_logs("warn", |captured| {
        let ticket_b = ticket_b.clone();
        let ticket_c = ticket_c.clone();
        async move {
            let (_ingest, ingest_rx) = mpsc::channel(16);
            let (demand_tx, _demand_rx) = mpsc::channel(16);
            let (hub, _task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
            let limits = ConnectionLimits { max_connections: NonZeroUsize::new(1).unwrap(), max_connections_per_account: NonZeroUsize::new(5).unwrap(), ..ConnectionLimits::default() };
            let app = router(hub, signer.public_key(), Fixed, limits);
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("ws://{}", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

            let first = connect_status(&base, &ticket_for(&signer, AccountId::from_bytes([1; 16]))).await.unwrap();
            let mut over_b = connect_status(&base, &ticket_b).await.unwrap();
            assert!(matches!(over_b.next().await, Some(Ok(Message::Close(Some(frame)))) if u16::from(frame.code) == 4029));
            let mut over_c = connect_status(&base, &ticket_c).await.unwrap();
            assert!(matches!(over_c.next().await, Some(Ok(Message::Close(Some(frame)))) if u16::from(frame.code) == 4029));

            let _ = wait_log(&captured, |text| text.contains("rejected=2")).await;
            drop(first);
        }
    });

    assert!(logs.contains("전체 동시 접속 상한에 닿아 연결을 거절했다"), "{logs}");
    assert!(logs.contains("active=1") && logs.contains("max_connections=1"), "{logs}");
    assert!(logs.contains("rejected=1") && logs.contains("rejected=2"), "{logs}");
    assert!(!logs.contains(&ticket_b) && !logs.contains(&ticket_c), "{logs}");
}

#[test]
fn websocket_close_logs_code_reason_and_duration_without_secrets() {
    let signer = TicketSigner::from_seed(&[5; 32]).unwrap();
    let account_normal = AccountId::from_bytes([0x11; 16]);
    let account_drop = AccountId::from_bytes([0x22; 16]);
    let account_slow = AccountId::from_bytes([0x33; 16]);
    let ticket_normal = ticket_for(&signer, account_normal);
    let ticket_drop = ticket_for(&signer, account_drop);
    let ticket_slow = ticket_for(&signer, account_slow);

    let logs = run_with_logs("info", |captured| {
        let ticket_normal = ticket_normal.clone();
        let ticket_drop = ticket_drop.clone();
        let ticket_slow = ticket_slow.clone();
        async move {
            let (ingest, ingest_rx) = mpsc::channel(256);
            let (demand_tx, _demand_rx) = mpsc::channel(64);
            let config = HubConfig { outbox_bytes: 1_024, slow_flushes: 1, ..HubConfig::default() };
            let (hub, _task) = spawn_hub(HubId(7), config, ingest_rx, demand_tx);
            let limits = ConnectionLimits { max_connections: NonZeroUsize::new(10).unwrap(), max_connections_per_account: NonZeroUsize::new(1).unwrap(), ..ConnectionLimits::default() };
            let app = router(hub.clone(), signer.public_key(), Fixed, limits);

            let server_socket = TcpSocket::new_v4().unwrap();
            server_socket.set_send_buffer_size(4_096).unwrap();
            server_socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
            let listener = server_socket.listen(16).unwrap();
            let addr = listener.local_addr().unwrap();
            let base = format!("ws://{addr}");
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

            let mut normal = connect_status(&base, &ticket_normal).await.unwrap();
            let mut over_limit = connect_status(&base, &ticket_normal).await.unwrap();
            let rejected = timeout(Duration::from_secs(5), over_limit.next()).await.unwrap().unwrap().unwrap();
            assert!(matches!(rejected, Message::Close(Some(frame)) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));
            let _ = wait_log(&captured, |text| matching_lines(text, "브라우저 WebSocket 연결이 종료됐다").len() == 1).await;

            normal.close(Some(CloseFrame { code: CloseCode::Normal, reason: "bye\nFAKE INFO injected".into() })).await.unwrap();
            let _ = wait_log(&captured, |text| matching_lines(text, "브라우저 WebSocket 연결이 종료됐다").len() == 2).await;

            let dropped = connect_status(&base, &ticket_drop).await.unwrap();
            drop(dropped);
            let _ = wait_log(&captured, |text| matching_lines(text, "브라우저 WebSocket 연결이 종료됐다").len() == 3).await;

            let client_socket = TcpSocket::new_v4().unwrap();
            client_socket.set_recv_buffer_size(4_096).unwrap();
            let stream = client_socket.connect(addr).await.unwrap();
            let request = format!("{base}/v1/feed?ticket={ticket_slow}").into_client_request().unwrap();
            let (mut slow, _) = tokio_tungstenite::client_async(request, stream).await.unwrap();
            let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: code("005930"), resume_after: None, resume_epoch: None };
            slow.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
            let reply = timeout(Duration::from_secs(5), slow.next()).await.unwrap().unwrap().unwrap();
            let Message::Text(text) = reply else { panic!("{reply:?}") };
            assert!(matches!(serde_json::from_str::<FeedServerMessage>(&text).unwrap(), FeedServerMessage::Subscribed { .. }));

            let mut seq = 0u32;
            while hub.stats().status().connections > 0 {
                let prints: Vec<TradePrint> = (0..1_000)
                    .map(|n| TradePrint { at_ms: i64::from(seq * 1_000 + n), price: 70_000, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None })
                    .collect();
                seq += 1;
                ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Combined, prints } }).await.unwrap();
                tokio::time::sleep(UPKEEP_INTERVAL).await;
                assert!(seq < 40, "느린 소비자 종료가 일어나지 않았다");
            }

            let closed = timeout(Duration::from_secs(5), async {
                while let Some(Ok(message)) = slow.next().await {
                    if let Message::Close(frame) = message {
                        return frame;
                    }
                }
                None
            })
            .await
            .unwrap();
            assert!(matches!(closed, Some(frame) if u16::from(frame.code) == 4008 && frame.reason.as_str() == "slow_consumer"));
            let _ = wait_log(&captured, |text| matching_lines(text, "브라우저 WebSocket 연결이 종료됐다").len() == 4).await;
        }
    });

    let close_lines = matching_lines(&logs, "브라우저 WebSocket 연결이 종료됐다");
    assert_eq!(close_lines.len(), 4, "{logs}");
    assert_eq!(logs.lines().count(), 4, "multiline close reason must not forge log lines:\n{logs}");
    assert!(close_lines[0].contains("INFO") && close_lines[0].contains("code=4029") && close_lines[0].contains("reason=\"connection_limit\"") && close_lines[0].contains("duration_ms=0"), "{}", close_lines[0]);
    assert!(close_lines[1].contains("INFO") && close_lines[1].contains("code=1000") && close_lines[1].contains("reason=\"bye\\nFAKE INFO injected\"") && close_lines[1].contains("duration_ms="), "{}", close_lines[1]);
    assert!(close_lines[2].contains("INFO") && close_lines[2].contains("code=none") && close_lines[2].contains("reason=") && close_lines[2].contains("duration_ms="), "{}", close_lines[2]);
    assert!(close_lines[3].contains("INFO") && close_lines[3].contains("code=4008") && close_lines[3].contains("reason=\"slow_consumer\"") && close_lines[3].contains("duration_ms="), "{}", close_lines[3]);

    for secret in [
        ticket_normal,
        ticket_drop,
        ticket_slow,
        format!("{account_normal:?}"),
        format!("{account_drop:?}"),
        format!("{account_slow:?}"),
        "1111111111111111".to_owned(),
        "2222222222222222".to_owned(),
        "3333333333333333".to_owned(),
    ] {
        assert!(!logs.contains(&secret), "secret leaked ({secret}):\n{logs}");
    }
}

#[test]
fn tap_socket_reconnect_logs_once_per_reconnect() {
    let logs = run_with_logs("info", |captured| async move {
        let dir = work_dir("reconnect");
        let listener = UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();

        let (outlet, _events) = mpsc::channel(64);
        let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: vec![code("005930")], carries_index: false, carries_vi: false }] };
        let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
        let mut config = TapConfig::new(dir.path().to_path_buf());
        config.reconnect = Duration::from_millis(20);
        config.ingest.always.clear();
        let (_commands, _tap, progress) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);

        let (first, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
        tap_signal::serving(&progress, "live-1").await;
        assert!(matching_lines(&captured.text(), "시세 탭 소켓에 재연결했다").is_empty(), "{}", captured.text());

        drop(first);
        let (_second, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
        let _ = wait_log(&captured, |text| text.contains("시세 탭 소켓에 재연결했다")).await;
    });

    let lines = matching_lines(&logs, "시세 탭 소켓에 재연결했다");
    assert_eq!(lines.len(), 1, "{logs}");
    assert!(lines[0].contains("INFO") && lines[0].contains("key=live-1") && lines[0].contains("reason=eof") && lines[0].contains("attempts=1"), "{}", lines[0]);
}

#[test]
fn source_state_transitions_log_interrupted_and_restored() {
    let logs = run_with_logs("info", |captured| async move {
        let dir = work_dir("source-single");
        let listener = UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();

        let (outlet, mut events) = mpsc::channel(64);
        let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: vec![code("005930")], carries_index: false, carries_vi: false }] };
        let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
        let mut config = TapConfig::new(dir.path().to_path_buf());
        config.reconnect = Duration::from_millis(20);
        config.ingest.always.clear();
        let (commands, _tap, progress) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);

        let (mut stream, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
        let base_ms = start_time().unix() * 1_000;
        stream.write_all(&tap_record(base_ms, TAP_LINK_UP, "")).await.unwrap();
        tap_signal::link_up(&progress, "live-1").await;

        let keys = vec![DemandKey { symbol: code("005930"), channel: FeedChannel::Trades, venue: FeedVenue::Combined }];
        commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.clone() })).await.unwrap();
        tap_signal::demand_applied(&progress, "live-1", &keys).await;
        stream.write_all(&tap_record(base_ms + 1_000, TAP_FRAME, &trade_frame("005930", "093001", 71_000))).await.unwrap();
        let data = timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
        assert!(matches!(data, IngestEvent::Data { .. }), "{data:?}");
        assert_eq!(timeout(Duration::from_secs(5), events.recv()).await.unwrap(), Some(IngestEvent::FrameEnd { received_at_ms: base_ms + 1_000 }));

        stream.write_all(&tap_record(base_ms + 2_000, TAP_LINK_DOWN, "")).await.unwrap();
        let down = timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
        assert!(matches!(down, IngestEvent::Source { state: SourceState::Interrupted, .. }), "{down:?}");

        tokio::time::pause();
        tokio::time::advance(SOURCE_LOG_WINDOW + Duration::from_millis(50)).await;
        tokio::time::resume();
        let _ = wait_log(&captured, |text| matching_lines(text, "원천 상태가 바뀌었다").len() == 1).await;

        stream.write_all(&tap_record(base_ms + 3_000, TAP_LINK_UP, "")).await.unwrap();
        let up = timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
        assert!(matches!(up, IngestEvent::Source { state: SourceState::Restored, .. }), "{up:?}");

        tokio::time::pause();
        tokio::time::advance(SOURCE_LOG_WINDOW + Duration::from_millis(50)).await;
        tokio::time::resume();
        let _ = wait_log(&captured, |text| matching_lines(text, "원천 상태가 바뀌었다").len() == 2).await;
    });

    let lines = matching_lines(&logs, "원천 상태가 바뀌었다");
    assert_eq!(lines.len(), 2, "{logs}");
    assert!(
        lines[0].contains("INFO")
            && lines[0].contains("state=Interrupted")
            && lines[0].contains("symbol=005930")
            && lines[0].contains("channel=trades")
            && lines[0].contains("key=live-1")
            && lines[0].contains("count=1")
            && lines[0].contains("interrupted=1")
            && lines[0].contains("restored=0"),
        "{}",
        lines[0]
    );
    assert!(
        lines[1].contains("INFO")
            && lines[1].contains("state=Restored")
            && lines[1].contains("symbol=005930")
            && lines[1].contains("channel=trades")
            && lines[1].contains("key=live-1")
            && lines[1].contains("count=1")
            && lines[1].contains("interrupted=0")
            && lines[1].contains("restored=1"),
        "{}",
        lines[1]
    );
}

#[test]
fn source_state_transitions_coalesce_within_one_second() {
    let logs = run_with_logs("info", |captured| async move {
        let dir = work_dir("source-coalesce");
        let listener = UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();

        let symbols: Vec<SymbolCode> = (1..=10).map(|n| code(&format!("{n:06}"))).collect();
        let (outlet, mut events) = mpsc::channel(128);
        let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: symbols.clone(), carries_index: false, carries_vi: false }] };
        let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
        let mut config = TapConfig::new(dir.path().to_path_buf());
        config.reconnect = Duration::from_millis(20);
        config.ingest.always.clear();
        let (commands, _tap, progress) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);

        let (mut stream, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
        let base_ms = start_time().unix() * 1_000;
        stream.write_all(&tap_record(base_ms, TAP_LINK_UP, "")).await.unwrap();
        tap_signal::link_up(&progress, "live-1").await;

        let keys: Vec<DemandKey> = symbols
            .iter()
            .flat_map(|symbol| {
                [
                    DemandKey { symbol: symbol.clone(), channel: FeedChannel::Trades, venue: FeedVenue::Combined },
                    DemandKey { symbol: symbol.clone(), channel: FeedChannel::Book, venue: FeedVenue::Combined },
                ]
            })
            .collect();
        commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.clone() })).await.unwrap();
        tap_signal::demand_applied(&progress, "live-1", &keys).await;

        stream.write_all(&tap_record(base_ms + 1_000, TAP_FRAME, &trade_frame("000001", "093001", 71_000))).await.unwrap();
        let data = timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
        assert!(matches!(data, IngestEvent::Data { .. }), "{data:?}");
        assert_eq!(timeout(Duration::from_secs(5), events.recv()).await.unwrap(), Some(IngestEvent::FrameEnd { received_at_ms: base_ms + 1_000 }));

        stream.write_all(&tap_record(base_ms + 2_000, TAP_LINK_DOWN, "")).await.unwrap();
        for _ in 0..20 {
            let event = timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
            assert!(matches!(event, IngestEvent::Source { state: SourceState::Interrupted, .. }), "{event:?}");
        }

        assert!(matching_lines(&captured.text(), "원천 상태가 바뀌었다").is_empty(), "{}", captured.text());
        tokio::time::pause();
        tokio::time::advance(SOURCE_LOG_WINDOW + Duration::from_millis(50)).await;
        tokio::time::resume();

        let _ = wait_log(&captured, |text| text.contains("원천 상태가 바뀌었다")).await;
    });

    let lines = matching_lines(&logs, "원천 상태가 바뀌었다");
    assert_eq!(lines.len(), 1, "{logs}");
    assert!(
        lines[0].contains("INFO")
            && lines[0].contains("state=Interrupted")
            && lines[0].contains("symbol=000001,000002,000003,000004,000005 (+5)")
            && lines[0].contains("channel=trades,book")
            && lines[0].contains("key=live-1")
            && lines[0].contains("count=20")
            && lines[0].contains("interrupted=20")
            && lines[0].contains("restored=0"),
        "{}",
        lines[0]
    );
}

fn hub_with_ring_resyncs(account: AccountId) -> Hub {
    let mut hub = Hub::new(HubConfig { ring_frames: 4, epoch_seed: 1_000, ..HubConfig::default() });
    for n in 0..10u32 {
        let print = TradePrint { at_ms: i64::from(n), price: 70_000 + n, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None };
        hub.ingest(IngestEvent::Data { data: MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Combined, prints: vec![print] } });
        hub.flush();
    }
    for conn in 1..=3 {
        hub.connect(ConnId(conn), account, Outbox::default());
        hub.client_message(
            ConnId(conn),
            FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: code("005930"), resume_after: Some(Sequence(2)), resume_epoch: Some(1_001) },
        );
        hub.flush();
    }
    hub
}

#[test]
fn ring_overflow_snapshot_resync_logs_summary_without_account_id() {
    let captured = Captured::default();
    let dispatch = dispatch_for("info", &captured);
    let account = AccountId::from_bytes([0xab; 16]);
    std::thread::spawn(move || drop(hub_with_ring_resyncs(account))).join().unwrap();

    tracing::dispatcher::with_default(&dispatch, || {
        let mut hub = hub_with_ring_resyncs(account);
        assert!(matching_lines(&captured.text(), "링 버퍼 초과로 스냅샷을 다시 보냈다").is_empty());
        for _ in 0..7 {
            hub.flush();
        }
    });

    let logs = captured.text();
    let lines = matching_lines(&logs, "링 버퍼 초과로 스냅샷을 다시 보냈다");
    assert_eq!(lines.len(), 1, "{logs}");
    assert!(
        lines[0].contains("INFO")
            && lines[0].contains("symbol=005930")
            && lines[0].contains("channel=trades")
            && lines[0].contains("count=3")
            && lines[0].contains("dropped=24"),
        "{}",
        lines[0]
    );
    assert!(!logs.contains(&format!("{account:?}")) && !logs.contains("abababab"), "{logs}");
}
