use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use contract::device::DeviceKeyFingerprint;
use contract::feed::*;
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use contract::ticket::{AccountId, Audience, CellId, TicketClaims, TicketId, TicketSigner};
use contract::{Broker, SymbolCode};
use domain::{KstDate, KstTime, Price, StockCode, TimeOfDay};
use feed_hub::collected::spawn_collected_watcher;
use feed_hub::{DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT, HubConfig, HubHandle, Now, router, spawn_hub};
use feed_ingest::broker::{BarWants, Normalizer, StreamSession, forward, serves};
use feed_ingest::expected::NxtListing;
use feed_ingest::{IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, SessionEvent, SessionFactory, TapConfig, TapKeyPlan, TapPlan, spawn as spawn_ingest, spawn_tap};
use futures_util::{SinkExt, StreamExt};
use server::clock::Clock;
use server::kiwoom::stream::KiwoomSeats;
use server::market_source::stream::{DesiredFeeds, MarketStream, SeatRules, StreamEvent};
use server::market_source::vi::{ViAlert, ViDirection as SourceViDirection, ViHistory, ViMarket as SourceViMarket, ViSignal};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::{Duration, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

const NOW: i64 = 1_800_000_000;

struct Fixed;

impl Now for Fixed {
    fn unix_secs(&self) -> i64 {
        NOW
    }
}

fn signer() -> TicketSigner {
    TicketSigner::from_seed(&[5; 32]).unwrap()
}

fn ticket(audience: Audience, issued_at: i64) -> String {
    ticket_for(AccountId::from_bytes([1; 16]), audience, issued_at)
}

fn ticket_for(account: AccountId, audience: Audience, issued_at: i64) -> String {
    let cell = (audience == Audience::Gw).then_some(CellId(0));
    let claims = TicketClaims::new(audience, cell, account, DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), issued_at).unwrap();
    signer().sign(&claims)
}

struct Running {
    hub: HubHandle,
    base: String,
    ingest: mpsc::Sender<IngestEvent>,
    demand: mpsc::Receiver<HubDemand>,
}

async fn start() -> Running {
    start_with_limit(DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT).await
}

async fn start_with_limit(max_connections_per_account: usize) -> Running {
    start_with(HubConfig::default(), max_connections_per_account).await
}

async fn start_with(config: HubConfig, max_connections_per_account: usize) -> Running {
    let (ingest, ingest_rx) = mpsc::channel(64);
    let (demand_tx, demand) = mpsc::channel(64);
    let (handle, _task) = spawn_hub(HubId(7), config, ingest_rx, demand_tx);
    let app = router(handle.clone(), signer().public_key(), Fixed, max_connections_per_account);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Running { hub: handle, base, ingest, demand }
}

async fn connect(running: &Running, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    connect_to(&running.base, ticket).await
}

async fn connect_to(base: &str, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let request = format!("{base}/v1/feed?ticket={ticket}").into_client_request().unwrap();
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
        Err(error) => panic!("{error}"),
    }
}

#[tokio::test]
async fn the_feed_needs_a_fresh_rt_ticket() {
    let running = start().await;
    assert_eq!(connect(&running, "not-a-ticket").await.err(), Some(401));
    assert_eq!(connect(&running, &ticket(Audience::Gw, NOW)).await.err(), Some(401));
    assert_eq!(connect(&running, &ticket(Audience::Rt, NOW - 60)).await.err(), Some(401));
    let forged = TicketSigner::from_seed(&[9; 32]).unwrap().sign(&TicketClaims::new(Audience::Rt, None, AccountId::from_bytes([1; 16]), DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), NOW).unwrap());
    assert_eq!(connect(&running, &forged).await.err(), Some(401));
    assert!(connect(&running, &ticket(Audience::Rt, NOW - 59)).await.is_ok());
}

#[tokio::test]
async fn subscribing_reports_demand_and_delivers_snapshot_then_deltas() {
    let mut running = start().await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse("005930").unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    let FeedServerMessage::Subscribed { symbol_id, .. } = serde_json::from_str(&text).unwrap() else { panic!("{text}") };
    let demand = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert_eq!(demand, HubDemand { hub: HubId(7), keys: vec![DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Combined }] });

    let print = |n: u32| TradePrint { at_ms: 1, price: 70_000 + n, quantity: 1, side: TradeSide::Sell, venue: PrintVenue::Unknown };
    for n in 0..2 {
        running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print(n)] } }).await.unwrap();
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        let frame = FeedFrame::decode(&bytes).unwrap();
        assert_eq!((frame.symbol, frame.sequence.0), (symbol_id, u64::from(n) + 1));
        assert_eq!(frame.kind, if n == 0 { FrameKind::Snapshot } else { FrameKind::Delta });
        assert!(matches!(&frame.body, FeedBody::Trades(prints) if prints.last() == Some(&print(n))));
    }
}

#[tokio::test]
async fn a_malformed_client_message_ends_the_connection() {
    let running = start().await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    socket.send(Message::Text(r#"{"type":"subscribe","accountId":"x"}"#.into())).await.unwrap();
    let ended = timeout(Duration::from_secs(5), async {
        while let Some(message) = socket.next().await {
            if matches!(message, Ok(Message::Close(_)) | Err(_)) {
                return;
            }
        }
    })
    .await;
    assert!(ended.is_ok());
}

async fn subscribe_trades(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> FeedServerMessage {
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse("005930").unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn connections_over_the_account_limit_close_with_4029_without_dropping_existing_or_other_accounts() {
    let running = start_with_limit(2).await;
    let account_a = AccountId::from_bytes([1; 16]);
    let account_b = AccountId::from_bytes([2; 16]);
    let ticket_a = ticket_for(account_a, Audience::Rt, NOW);
    let ticket_b = ticket_for(account_b, Audience::Rt, NOW);

    let mut first = connect(&running, &ticket_a).await.unwrap();
    let mut second = connect(&running, &ticket_a).await.unwrap();
    assert!(matches!(subscribe_trades(&mut first).await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_trades(&mut second).await, FeedServerMessage::Subscribed { .. }));

    let mut rejected = connect(&running, &ticket_a).await.unwrap();
    let reply = timeout(Duration::from_secs(5), rejected.next()).await.unwrap().unwrap().unwrap();
    let Message::Close(Some(frame)) = reply else { panic!("{reply:?}") };
    assert_eq!((u16::from(frame.code), frame.reason.as_str()), (4029, "connection_limit"));

    let mut other_account = connect(&running, &ticket_b).await.unwrap();
    assert!(matches!(subscribe_trades(&mut other_account).await, FeedServerMessage::Subscribed { .. }));

    let print = TradePrint { at_ms: 10, price: 70_000, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx };
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print] } }).await.unwrap();
    for socket in [&mut first, &mut second, &mut other_account] {
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        assert!(matches!(FeedFrame::decode(&bytes).unwrap().body, FeedBody::Trades(prints) if prints == vec![print]));
    }
}

#[tokio::test]
async fn closing_a_connection_returns_its_account_slot() {
    let mut running = start_with_limit(1).await;
    let ticket = ticket_for(AccountId::from_bytes([7; 16]), Audience::Rt, NOW);

    let mut first = connect(&running, &ticket).await.unwrap();
    assert!(matches!(subscribe_trades(&mut first).await, FeedServerMessage::Subscribed { .. }));
    let initial = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert_eq!(initial.keys.len(), 1);

    let mut over = connect(&running, &ticket).await.unwrap();
    let close = timeout(Duration::from_secs(5), over.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(close, Message::Close(Some(frame)) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));

    first.close(None).await.unwrap();
    drop(first);
    let cleared = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert!(cleared.keys.is_empty());

    let mut next = connect(&running, &ticket).await.unwrap();
    assert!(matches!(subscribe_trades(&mut next).await, FeedServerMessage::Subscribed { .. }));
}

async fn subscribe_to(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, symbol: &str) -> FeedServerMessage {
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse(symbol).unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    next_control(socket).await
}

async fn next_control(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> FeedServerMessage {
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    serde_json::from_str(&text).unwrap()
}

fn is_rejected(message: &FeedServerMessage, expected: FeedRejectReason) -> bool {
    matches!(message, FeedServerMessage::Rejected { reason, .. } if *reason == expected)
}

#[tokio::test]
async fn an_accounts_symbol_quota_spans_all_its_connections() {
    let running = start_with(HubConfig { account_symbols: 2, ..HubConfig::default() }, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT).await;
    let ticket_a = ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW);
    let ticket_b = ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW);
    let mut first = connect(&running, &ticket_a).await.unwrap();
    let mut second = connect(&running, &ticket_a).await.unwrap();
    let mut other = connect(&running, &ticket_b).await.unwrap();

    assert!(matches!(subscribe_to(&mut first, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_to(&mut second, "000660").await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_to(&mut second, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(is_rejected(&subscribe_to(&mut first, "035420").await, FeedRejectReason::SubscriptionLimit));
    assert!(matches!(subscribe_to(&mut other, "035420").await, FeedServerMessage::Subscribed { .. }));

    second.close(None).await.unwrap();
    drop(second);
    let mut retry = None;
    for _ in 0..50 {
        let reply = subscribe_to(&mut first, "035420").await;
        if matches!(reply, FeedServerMessage::Subscribed { .. }) {
            retry = Some(reply);
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(retry.is_some());
}

#[tokio::test]
async fn the_collector_plan_limits_stocks_and_a_changed_plan_rejects_the_dropped_ones() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("collected-server");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let write = |stocks: &[&str]| {
        let body = serde_json::json!({ "format_version": 1, "date": 20_261_205, "keys": [{ "name": "live-1", "stocks": stocks }] });
        std::fs::write(dir.join("20261205.json.tmp"), body.to_string()).unwrap();
        std::fs::rename(dir.join("20261205.json.tmp"), dir.join("20261205.json")).unwrap();
    };
    write(&["005930", "000660"]);
    let running = start().await;
    let _watcher = spawn_collected_watcher(dir.clone(), || 20_261_205, running.hub.clone(), Duration::from_millis(50)).await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();

    assert!(matches!(subscribe_to(&mut socket, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(is_rejected(&subscribe_to(&mut socket, "035420").await, FeedRejectReason::NotCollected));

    write(&["000660"]);
    let dropped = next_control(&mut socket).await;
    assert!(matches!(&dropped, FeedServerMessage::Rejected { symbol, reason: FeedRejectReason::NotCollected, .. } if symbol.as_str() == "005930"), "{dropped:?}");
}

fn tap_record(recv_ms: i64, kind: u8, payload: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&u32::try_from(9 + payload.len()).unwrap().to_le_bytes());
    bytes.extend_from_slice(&recv_ms.to_le_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(payload.as_bytes());
    bytes
}

async fn next_source_state(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> contract::feed::SourceState {
    loop {
        if let FeedServerMessage::Source { state, channel: FeedChannel::Trades, .. } = next_control(socket).await {
            return state;
        }
    }
}

#[tokio::test]
async fn a_frame_from_the_collector_socket_reaches_a_subscriber_and_link_state_reaches_late_subscribers() {
    use tokio::io::AsyncWriteExt;
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("t").join("e2e");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("hub-tap-v1")).unwrap();
    let listener = tokio::net::UnixListener::bind(dir.join("hub-tap-v1").join("live-1.sock")).unwrap();

    let (ingest_events, ingest_rx) = mpsc::channel(64);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(64);
    let (hub, _hub_task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: vec![SymbolCode::parse("005930").unwrap()], carries_index: true, carries_vi: true }] };
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
    let start = KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap());
    let (commands, _tap) = spawn_tap(TapConfig::new(dir.clone()), Clock::fake(start), plan_rx, ingest_events);
    tokio::spawn(async move {
        while let Some(demand) = demand_rx.recv().await {
            if commands.send(IngestCommand::Demand(demand)).await.is_err() {
                return;
            }
        }
    });
    let app = router(hub, signer().public_key(), Fixed, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT);
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", tcp.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });

    let (mut collector, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
    collector.write_all(&tap_record((start.unix()) * 1000, 1, "")).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut first = connect_to(&base, &ticket(Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_to(&mut first, "005930").await, FeedServerMessage::Subscribed { .. }));
    tokio::time::sleep(Duration::from_millis(300)).await;

    let at = (start.unix() + 1) * 1000;
    let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0B", "item": "005930_AL", "values": {"20": "093001", "10": "71200", "15": "+5", "13": "100", "9081": "KRX", "11": "0"}}]}).to_string();
    collector.write_all(&tap_record(at, 0, &frame)).await.unwrap();
    let message = timeout(Duration::from_secs(5), first.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(bytes) = message else { panic!("{message:?}") };
    let decoded = FeedFrame::decode(&bytes).unwrap();
    assert!(matches!(&decoded.body, FeedBody::Trades(prints) if prints.len() == 1 && prints[0].price == 71_200 && prints[0].quantity == 5), "{decoded:?}");

    collector.write_all(&tap_record(at + 1000, 2, "")).await.unwrap();
    assert_eq!(next_source_state(&mut first).await, contract::feed::SourceState::Interrupted);
    let mut late = connect_to(&base, &ticket_for(AccountId::from_bytes([9; 16]), Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_to(&mut late, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert_eq!(next_source_state(&mut late).await, contract::feed::SourceState::Interrupted);

    collector.write_all(&tap_record(at + 2000, 1, "")).await.unwrap();
    assert_eq!(next_source_state(&mut first).await, contract::feed::SourceState::Restored);
    assert_eq!(next_source_state(&mut late).await, contract::feed::SourceState::Restored);
}

struct BackfillStream {
    desired: watch::Sender<DesiredFeeds>,
    histories: Mutex<VecDeque<Vec<ViAlert>>>,
    answered: AtomicBool,
}

impl BackfillStream {
    fn new(histories: impl IntoIterator<Item = Vec<ViAlert>>) -> BackfillStream {
        BackfillStream {
            desired: watch::channel(DesiredFeeds::new()).0,
            histories: Mutex::new(histories.into_iter().collect()),
            answered: AtomicBool::new(false),
        }
    }
}

impl MarketStream for BackfillStream {
    fn seat_rules(&self) -> Arc<dyn SeatRules> {
        Arc::new(KiwoomSeats)
    }

    fn set_desired(&self, desired: DesiredFeeds) {
        self.desired.send_replace(desired);
    }

    fn watch_desired(&self) -> watch::Receiver<DesiredFeeds> {
        self.desired.subscribe()
    }

    fn vi_history(&self) -> Option<ViHistory> {
        if self.answered.swap(true, Ordering::SeqCst) {
            return None;
        }
        let alerts = self.histories.lock().unwrap().pop_front()?;
        Some(Box::pin(async move { Some(alerts) }))
    }

    fn forget_vi_history(&self) {
        self.answered.store(false, Ordering::SeqCst);
    }
}

type LaneSetup = (mpsc::Receiver<StreamEvent>, Vec<Vec<ViAlert>>);

struct FailoverFactory {
    clock: Clock,
    lanes: Mutex<HashMap<String, LaneSetup>>,
    spare_backfilled: Arc<Notify>,
}

impl SessionFactory for FailoverFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let (rx, histories) = self.lanes.lock().unwrap().remove(&key.name.0).unwrap();
        let stream = Arc::new(BackfillStream::new(histories));
        let wants = BarWants::default();
        let vi_snapshot = Arc::new(Notify::new());
        let normalizer = Normalizer::new(wants.clone(), NxtListing::default());
        let outlet = if key.name.0 == "spare" {
            let (spy_tx, mut spy_rx) = mpsc::channel::<(KeyName, SessionEvent)>(64);
            let notified = self.spare_backfilled.clone();
            tokio::spawn(async move {
                while let Some(item) = spy_rx.recv().await {
                    let has_samsung = matches!(
                        &item.1,
                        SessionEvent::Data(MarketData::Vi { reset: true, rows }) if rows.iter().any(|row| row.code == "005930")
                    );
                    if events.send(item).await.is_err() {
                        return;
                    }
                    if has_samsung {
                        notified.notify_one();
                    }
                }
            });
            spy_tx
        } else {
            events
        };
        forward(key.name.clone(), stream.clone(), rx, outlet, normalizer, vi_snapshot.clone(), self.clock.clone());
        Box::new(StreamSession::new(stream, wants, vi_snapshot))
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        serves(key.broker, demand)
    }
}

async fn next_vi_frame(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> ViFrame {
    timeout(Duration::from_secs(5), async {
        loop {
            let message = socket.next().await.unwrap().unwrap();
            if let Message::Binary(bytes) = message {
                let frame = FeedFrame::decode(&bytes).unwrap();
                if let FeedBody::Vi(vi) = frame.body {
                    return vi;
                }
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn spare_key_reconnect_after_down_backfills_missed_vi_and_delivers_it_through_feed_hub_on_failover() {
    let day = KstDate::new(2026, 11, 30).unwrap();
    let kst = |h, m, s| KstTime::from_kst_civil(day, TimeOfDay::hms(h, m, s).unwrap());
    let alert = ViAlert {
        code: StockCode::parse("005930").unwrap(),
        market: SourceViMarket::Krx,
        direction: Some(SourceViDirection::Up),
        trigger_price: Some(Price::from_centi(8_810_000).unwrap()),
        static_base: Some(Price::from_centi(8_000_000).unwrap()),
        triggered: TimeOfDay::hms(10, 5, 0).unwrap(),
        released: None,
    };

    let clock = Clock::frozen(kst(9, 30, 0));
    let (live_tx, live_rx) = mpsc::channel(64);
    let (spare_tx, spare_rx) = mpsc::channel(64);
    let spare_backfilled = Arc::new(Notify::new());
    let mut lanes = HashMap::new();
    lanes.insert("live".to_owned(), (live_rx, vec![Vec::new()]));
    lanes.insert("spare".to_owned(), (spare_rx, vec![Vec::new(), vec![alert]]));
    let factory = FailoverFactory { clock: clock.clone(), lanes: Mutex::new(lanes), spare_backfilled: spare_backfilled.clone() };

    let (ingest_tx, ingest_rx) = mpsc::channel(64);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(64);
    let keys = vec![
        KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 },
        KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 },
    ];
    let (commands, _ingest_task) = spawn_ingest(IngestConfig::default(), keys, factory, ingest_tx);
    let (hub_handle, _hub_task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    tokio::spawn(async move {
        while let Some(demand) = demand_rx.recv().await {
            if commands.send(IngestCommand::Demand(demand)).await.is_err() {
                return;
            }
        }
    });

    let app = router(hub_handle, signer().public_key(), Fixed, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    live_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();
    spare_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();

    let request = format!("{base}/v1/feed?ticket={}", ticket(Audience::Rt, NOW)).into_client_request().unwrap();
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let subscribe = FeedClientMessage::Subscribe {
        channel: FeedChannel::Vi,
        venue: FeedVenue::Combined,
        symbol: SymbolCode::parse(VI_STREAM_SYMBOL).unwrap(),
        resume_after: None,
        resume_epoch: None,
    };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(reply, Message::Text(text) if matches!(serde_json::from_str::<FeedServerMessage>(&text).unwrap(), FeedServerMessage::Subscribed { .. })));

    let initial = next_vi_frame(&mut socket).await;
    assert!(initial.reset && initial.rows.is_empty());

    spare_tx.send(StreamEvent::Down { at: kst(10, 0, 0) }).await.unwrap();
    clock.jump(2100);
    live_tx.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 5, 1) }).await.unwrap();
    let triggered = next_vi_frame(&mut socket).await;
    assert!(triggered.rows.iter().any(|row| row.code == "005930" && row.active));

    clock.jump(60);
    spare_tx.send(StreamEvent::Live { since: kst(10, 6, 0) }).await.unwrap();
    timeout(Duration::from_secs(5), spare_backfilled.notified()).await.unwrap();

    live_tx.send(StreamEvent::Halted).await.unwrap();
    let takeover = timeout(Duration::from_secs(5), async {
        loop {
            let vi = next_vi_frame(&mut socket).await;
            if vi.reset {
                return vi;
            }
        }
    })
    .await
    .unwrap();
    assert!(
        takeover.rows.iter().any(|row| row.code == "005930" && row.active),
        "spare 키가 Down 뒤 재연결 시 VI 이력을 다시 백필해 승계 스냅샷에 005930을 포함해야 한다: {takeover:?}"
    );
}

#[tokio::test]
async fn whale_producer_delivers_snapshot_delta_and_link_state_through_feed_hub() {
    let dir = std::env::temp_dir().join(format!("tikk-hub-whale-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let day_str = "20261203";
    let t0 = KstTime::from_kst_civil(KstDate::new(2026, 12, 3).unwrap(), TimeOfDay::hms(9, 10, 0).unwrap());
    let mut writer = server::shared_data::WhaleLogWriter::open(&server::shared_data::whale_log_path(&dir, day_str, "k1")).unwrap();
    writer
        .append_one(&server::shared_data::WhaleLogRecord {
            seq: 1,
            at_ms: t0.unix() * 1_000,
            sec: 33_000,
            symbol: "005930".to_owned(),
            side: server::shared_data::WhaleLogSide::Buy,
            price_won: 75_000,
            qty: 2_000,
            amount_won: 150_000_000,
            venue: server::shared_data::WhaleLogVenue::Krx,
        })
        .unwrap();
    let link_path = server::shared_data::flow_links_path(&dir, day_str, "k1");
    std::fs::create_dir_all(link_path.parent().unwrap()).unwrap();
    std::fs::write(&link_path, format!("{{\"t\":{},\"event\":\"live\"}}\n", t0.unix() * 1_000)).unwrap();

    let clock = Clock::frozen(t0);
    let (ingest_tx, ingest_rx) = mpsc::channel(64);
    let (demand_tx, _demand_rx) = mpsc::channel::<HubDemand>(64);
    let _producer = feed_ingest::spawn_whale_producer(dir.clone(), clock.clone(), ingest_tx, Duration::from_millis(10), Duration::from_secs(90));
    let (hub_handle, _hub_task) = spawn_hub(HubId(7), HubConfig { whales_enabled: true, ..HubConfig::default() }, ingest_rx, demand_tx);
    let app = router(hub_handle, signer().public_key(), Fixed, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let request = format!("{base}/v1/feed?ticket={}", ticket(Audience::Rt, NOW)).into_client_request().unwrap();
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let subscribe = FeedClientMessage::Subscribe {
        channel: FeedChannel::Whales,
        venue: FeedVenue::Combined,
        symbol: SymbolCode::parse(WHALE_STREAM_SYMBOL).unwrap(),
        resume_after: None,
        resume_epoch: None,
    };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(reply, Message::Text(text) if matches!(serde_json::from_str::<FeedServerMessage>(&text).unwrap(), FeedServerMessage::Subscribed { .. })));

    let snap: WhaleFrame = timeout(Duration::from_secs(5), async {
        loop {
            if let Message::Binary(bytes) = socket.next().await.unwrap().unwrap()
                && let FeedBody::Whales(frame) = FeedFrame::decode(&bytes).unwrap().body
            {
                return frame;
            }
        }
    })
    .await
    .unwrap();
    assert!(snap.reset);
    assert_eq!(snap.events.len(), 1);
    assert_eq!(snap.events[0].code, "005930");

    clock.jump(95);
    let interrupted = timeout(Duration::from_secs(5), async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap()
                && let FeedServerMessage::Source { channel: FeedChannel::Whales, state, .. } = serde_json::from_str::<FeedServerMessage>(&text).unwrap()
            {
                return state;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(interrupted, SourceState::Interrupted);

    let _ = std::fs::remove_dir_all(&dir);
}
