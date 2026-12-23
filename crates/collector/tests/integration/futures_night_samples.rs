use std::collections::{HashMap, VecDeque};
use std::io::{Cursor, Write};
use std::path::Path;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::response::Json;
use broker_io::kis::auth::{KisAuth, KisCredentials};
use broker_io::kis::futures_master::{
    FuturesContract, FuturesMasterDownload, FuturesMasterError, load_kospi200_futures_master, select_contract_at,
};
use broker_io::kis::futures_night::NIGHT_FUTURES_TR_ID;
use broker_io::kis::stream::{Connector, Socket};
use broker_io::kis::transport::{
    HttpRequest as KisRequest, HttpResponse as KisResponse, Transport as KisTransport, TransportError as KisTransportError,
};
use browser_contract::{Broker as ApiBroker, Market as ApiMarket};
use collector::shared::{ConnectorFactory, NightFuturesCollector, active_night_session_start_day, run_night_session};
use domain::KstDate;
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures::future::BoxFuture;
use futures::{Sink, Stream, StreamExt};
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::config::Secret;
use server::kiwoom_themes::CatalogStore;
use server::market_overview::snapshot_store::{SnapshotMetric, SnapshotScope, SnapshotStore, StoredSnapshot};
use server::market_overview::{MarketOverview, OverviewHost, Sample, SampleBook, SampleValue, intraday_flow_card};
use server::market_source::IndexFutures;
use server::screener::Screener;
use server::shared_data::{SAMPLES_FOLDER, SharedData};
use server::symbols::SymbolDirectory;
use shared_data::CollectorPaths;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const KIS_APP_KEY: &str = "FAKE-KIS-APPKEY-night-futures";
const KIS_APP_SECRET: &str = "FAKE-KIS-SECRET-night-futures";
const APPROVAL_KEY: &str = "FAKE-KIS-APPROVAL-night-futures";
const WAIT: Duration = Duration::from_secs(10);
const NIGHT_FIELDS_PER_RECORD: usize = 49;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn credentials() -> KisCredentials {
    KisCredentials {
        app_key: Secret::new(KIS_APP_KEY.to_owned()),
        app_secret: Secret::new(KIS_APP_SECRET.to_owned()),
    }
}

fn synthetic_master_zip() -> Vec<u8> {
    let text = [
        "1|A01612|KR4A01612000|KOSPI200 F 202612|0|0.00|1|2001|KOSPI200",
        "1|A01703|KR4A01703000|KOSPI200 F 202703|0|0.00|2|2001|KOSPI200",
    ]
    .join("\r\n");
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        writer.start_file("fo_idx_code_mts.mst", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(text.as_bytes()).unwrap();
        writer.finish().unwrap();
    }
    cursor.into_inner()
}

struct FakeMaster {
    archive: Vec<u8>,
}

impl FuturesMasterDownload for FakeMaster {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
        let bytes = self.archive.clone();
        Box::pin(async move { Ok(bytes) })
    }
}

#[derive(Default)]
struct FakeApprovalTransport;

impl KisTransport for FakeApprovalTransport {
    fn send(&self, request: KisRequest) -> BoxFuture<'static, Result<KisResponse, KisTransportError>> {
        let reply = if request.path == "/oauth2/Approval" {
            Ok(KisResponse {
                status: 200,
                tr_cont: None,
                body: json!({ "approval_key": APPROVAL_KEY }).to_string(),
            })
        } else {
            Ok(KisResponse {
                status: 404,
                tr_cont: None,
                body: json!({ "rt_cd": "1", "msg_cd": "EGW00000", "msg1": "unexpected" }).to_string(),
            })
        };
        Box::pin(async move { reply })
    }
}

struct ChannelSocket {
    incoming: UnboundedReceiver<Result<Message, WsError>>,
    outgoing: UnboundedSender<Message>,
}

impl Stream for ChannelSocket {
    type Item = Result<Message, WsError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.incoming).poll_next(cx)
    }
}

impl Sink<Message> for ChannelSocket {
    type Error = WsError;

    fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn start_send(self: Pin<&mut Self>, message: Message) -> Result<(), Self::Error> {
        self.outgoing.unbounded_send(message).map_err(|_| WsError::ConnectionClosed)
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.outgoing.close_channel();
        Poll::Ready(Ok(()))
    }
}

struct Peer {
    to_client: UnboundedSender<Result<Message, WsError>>,
    from_client: UnboundedReceiver<Message>,
}

impl Peer {
    fn say(&self, text: &str) {
        self.to_client.unbounded_send(Ok(Message::Text(text.into()))).unwrap();
    }

    async fn heard(&mut self) -> Value {
        let message = tokio::time::timeout(WAIT, self.from_client.next())
            .await
            .expect("클라이언트 등록 메시지를 기다리다 시간 초과")
            .expect("클라이언트 연결이 닫혔다");
        let Message::Text(text) = message else {
            panic!("텍스트 메시지가 아니다: {message:?}");
        };
        serde_json::from_str(text.as_str()).unwrap()
    }
}

#[derive(Clone, Default)]
struct ScriptedConnector {
    sockets: Arc<Mutex<VecDeque<Socket>>>,
    attempts: Arc<AtomicUsize>,
}

impl ScriptedConnector {
    fn queue_connection(&self) -> Peer {
        let (to_client, incoming) = unbounded();
        let (outgoing, from_client) = unbounded();
        self.sockets.lock().unwrap().push_back(Box::new(ChannelSocket { incoming, outgoing }));
        Peer { to_client, from_client }
    }

    fn attempts(&self) -> usize {
        self.attempts.load(Ordering::SeqCst)
    }
}

impl Connector for ScriptedConnector {
    fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        let next = self.sockets.lock().unwrap().pop_front();
        Box::pin(async move { next.ok_or(WsError::ConnectionClosed) })
    }
}

fn night_frame(code: &str, hhmmss: &str, vrss: &str, sign: &str, price: &str, volume: &str, open_interest: &str) -> String {
    let mut fields = vec![String::new(); NIGHT_FIELDS_PER_RECORD];
    fields[0] = code.to_owned();
    fields[1] = hhmmss.to_owned();
    fields[2] = vrss.to_owned();
    fields[3] = sign.to_owned();
    fields[5] = price.to_owned();
    fields[10] = volume.to_owned();
    fields[18] = open_interest.to_owned();
    format!("0|{NIGHT_FUTURES_TR_ID}|001|{}", fields.join("^"))
}

fn read_day_samples(shared: &Path, date: KstDate) -> Vec<Sample> {
    let path = shared.join(SAMPLES_FOLDER).join(format!("{}.jsonl", date.yyyymmdd()));
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines().filter(|line| !line.trim().is_empty()).map(|line| serde_json::from_str::<Sample>(line).unwrap()).collect()
}

async fn wait_for_file_lines(shared: &Path, date: KstDate, expected_min: usize) -> Vec<Sample> {
    for _ in 0..200 {
        let samples = read_day_samples(shared, date);
        if samples.len() >= expected_min {
            return samples;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    read_day_samples(shared, date)
}

struct EmptySnapshots;

impl SnapshotStore for EmptySnapshots {
    fn save(&self, _metric: SnapshotMetric, _scope: SnapshotScope, _trading_day: KstDate, _saved_at: i64, _payload: String) -> BoxFuture<'_, bool> {
        Box::pin(async { true })
    }

    fn load(&self, _metric: SnapshotMetric, _scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>> {
        Box::pin(async { None })
    }
}

struct TestOverviewHost {
    clock: Clock,
    shared: Arc<SharedData>,
    symbols: SymbolDirectory,
    book: MarketOverview,
    catalog: CatalogStore,
    snapshots: EmptySnapshots,
}

impl OverviewHost for TestOverviewHost {
    fn overview_clock(&self) -> &Clock {
        &self.clock
    }

    fn overview_shared(&self) -> &SharedData {
        &self.shared
    }

    fn overview_symbols(&self) -> &SymbolDirectory {
        &self.symbols
    }

    fn overview_screener(&self) -> Option<&Screener> {
        None
    }

    fn overview_book(&self) -> &MarketOverview {
        &self.book
    }

    fn overview_catalog(&self) -> &CatalogStore {
        &self.catalog
    }

    fn overview_snapshots(&self) -> &dyn SnapshotStore {
        &self.snapshots
    }

    fn overview_broker(&self) -> ApiBroker {
        ApiBroker::Kis
    }
}

#[tokio::test(start_paused = true)]
async fn ac1_night_session_records_first_tick_updates_minute_leaves_disconnect_gaps_empty_and_crosses_midnight() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    let start_day = day(2026, 12, 9);
    let next_day = day(2026, 12, 10);
    let clock = Clock::frozen(kst(start_day, 18, 0, 5));
    let transport: Arc<dyn KisTransport> = Arc::new(FakeApprovalTransport);
    let auth = KisAuth::for_stream(credentials(), transport, clock.clone());
    let contract = FuturesContract {
        code: "A01612".to_owned(),
        name: "KOSPI200 F 202612".to_owned(),
        year: 2026,
        month: 12,
        expiry: next_day,
    };

    let samples = Arc::new(SampleBook::default());
    samples.open(shared.join(SAMPLES_FOLDER), clock.now()).await;

    let connector = ScriptedConnector::default();
    let mut peer1 = connector.queue_connection();
    let mut peer2 = connector.queue_connection();
    let (_stop, shutdown) = watch::channel(false);

    let session_task = tokio::spawn({
        let samples = Arc::clone(&samples);
        let clock = clock.clone();
        let connector = connector.clone();
        async move {
            run_night_session(start_day, contract, Box::new(connector), auth, &samples, clock, shutdown).await;
        }
    });

    let reg1 = peer1.heard().await;
    assert_eq!(reg1["header"]["tr_type"], "1");
    assert_eq!(reg1["body"]["input"], json!({ "tr_id": NIGHT_FUTURES_TR_ID, "tr_key": "A01612" }));

    peer1.say(&night_frame("A01612", "180005", "0.60", "2", "563.40", "1000", "310000"));
    let immediate = wait_for_file_lines(&shared, start_day, 1).await;
    assert_eq!(immediate.len(), 1);
    assert_eq!(immediate[0].at, kst(start_day, 18, 0, 0).unix());
    match &immediate[0].value {
        SampleValue::FuturesPrice { price, .. } => assert_eq!(*price, 563.40),
        other => panic!("unexpected sample: {other:?}"),
    }

    clock.jump(35);
    peer1.say(&night_frame("A01612", "180040", "1.10", "2", "563.90", "1250", "310100"));
    tokio::time::sleep(Duration::from_millis(50)).await;

    clock.jump(30);
    peer1.say(&night_frame("A01612", "180110", "1.30", "2", "564.10", "1500", "310200"));
    let after_rollover = wait_for_file_lines(&shared, start_day, 2).await;
    assert_eq!(after_rollover.len(), 2);
    assert_eq!(after_rollover[1].at, kst(start_day, 18, 0, 0).unix());
    match &after_rollover[1].value {
        SampleValue::FuturesPrice { price, volume, open_interest, .. } => {
            assert_eq!(*price, 563.90);
            assert_eq!(*volume, Some(1250));
            assert_eq!(*open_interest, Some(310_100));
        }
        other => panic!("unexpected sample: {other:?}"),
    }

    clock.jump(20);
    drop(peer1);
    let after_disconnect = wait_for_file_lines(&shared, start_day, 3).await;
    assert_eq!(after_disconnect.len(), 3);
    assert_eq!(after_disconnect[2].at, kst(start_day, 18, 1, 0).unix());

    for minutes_ahead in [1, 2, 3] {
        clock.jump(60);
        tokio::time::sleep(Duration::from_secs(2)).await;
        let _ = minutes_ahead;
    }

    let reg2 = peer2.heard().await;
    assert_eq!(reg2["header"]["tr_type"], "1");
    assert_eq!(reg2["body"]["input"], json!({ "tr_id": NIGHT_FUTURES_TR_ID, "tr_key": "A01612" }));
    assert_eq!(connector.attempts(), 2);

    clock.jump(45);
    assert_eq!(clock.now(), kst(start_day, 18, 5, 15));
    peer2.say(&night_frame("A01612", "180515", "1.70", "2", "564.50", "2100", "310500"));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let to_midnight_0005 = kst(next_day, 0, 5, 10).unix() - clock.now().unix();
    clock.jump(to_midnight_0005);
    peer2.say(&night_frame("A01612", "000510", "2.40", "2", "565.20", "5200", "311000"));
    let after_midnight = wait_for_file_lines(&shared, start_day, 4).await;
    assert_eq!(after_midnight.len(), 4);
    assert_eq!(after_midnight[3].at, kst(start_day, 18, 5, 0).unix());

    let to_0600 = kst(next_day, 6, 0, 0).unix() - clock.now().unix();
    clock.jump(to_0600);
    peer2.say(&night_frame("A01612", "060000", "3.00", "2", "565.80", "8900", "311500"));
    let after_0600 = wait_for_file_lines(&shared, start_day, 5).await;
    assert_eq!(after_0600.len(), 5);
    assert_eq!(after_0600[4].at, kst(next_day, 0, 5, 0).unix());

    clock.jump(60);
    tokio::time::timeout(WAIT, session_task).await.expect("06:01에 야간 세션이 끝나야 한다").unwrap();

    assert!(!shared.join(SAMPLES_FOLDER).join("20261210.jsonl").exists());
    let all_lines = read_day_samples(&shared, start_day);
    assert_eq!(all_lines.len(), 6);

    let mut by_minute: HashMap<i64, f64> = HashMap::new();
    for sample in &all_lines {
        if let SampleValue::FuturesPrice { index: IndexFutures::Kospi200, price, .. } = sample.value {
            by_minute.insert(sample.at, price);
        }
    }
    assert_eq!(by_minute.get(&kst(start_day, 18, 0, 0).unix()), Some(&563.90));
    assert_eq!(by_minute.get(&kst(start_day, 18, 1, 0).unix()), Some(&564.10));
    assert_eq!(by_minute.get(&kst(start_day, 18, 2, 0).unix()), None);
    assert_eq!(by_minute.get(&kst(start_day, 18, 3, 0).unix()), None);
    assert_eq!(by_minute.get(&kst(start_day, 18, 4, 0).unix()), None);
    assert_eq!(by_minute.get(&kst(start_day, 18, 5, 0).unix()), Some(&564.50));
    assert_eq!(by_minute.get(&kst(next_day, 0, 5, 0).unix()), Some(&565.20));
    assert_eq!(by_minute.get(&kst(next_day, 6, 0, 0).unix()), Some(&565.80));
}

#[tokio::test]
async fn ac6_night_base_price_uses_settlement_price_instead_of_daytime_close() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    let samples_dir = shared.join(SAMPLES_FOLDER);
    std::fs::create_dir_all(&samples_dir).unwrap();

    let start_day = day(2026, 12, 9);
    let next_day = day(2026, 12, 10);
    let daytime_close = Sample {
        at: kst(start_day, 15, 45, 0).unix(),
        received_at: kst(start_day, 15, 45, 0).unix(),
        market: ApiMarket::Kospi,
        value: SampleValue::FuturesPrice {
            index: IndexFutures::Kospi200,
            contract_code: "A01612".to_owned(),
            contract_month: "202612".to_owned(),
            price: 563.10,
            base_price: 560.00,
            basis: Some(0.20),
            open_interest: Some(310_000),
            volume: Some(140_000),
        },
    };
    std::fs::write(samples_dir.join("20261209.jsonl"), format!("{}\n", serde_json::to_string(&daytime_close).unwrap())).unwrap();

    let clock = Clock::frozen(kst(start_day, 18, 5, 0));
    let transport: Arc<dyn KisTransport> = Arc::new(FakeApprovalTransport);
    let auth = KisAuth::for_stream(credentials(), transport, clock.clone());
    let contract = FuturesContract {
        code: "A01612".to_owned(),
        name: "KOSPI200 F 202612".to_owned(),
        year: 2026,
        month: 12,
        expiry: next_day,
    };
    let book = Arc::new(SampleBook::default());
    book.open(samples_dir, clock.now()).await;

    let connector = ScriptedConnector::default();
    let mut peer = connector.queue_connection();
    let (stop, shutdown) = watch::channel(false);

    let session_task = tokio::spawn({
        let book = Arc::clone(&book);
        let clock = clock.clone();
        async move {
            run_night_session(start_day, contract, Box::new(connector), auth, &book, clock, shutdown).await;
        }
    });

    let _ = peer.heard().await;
    peer.say(&night_frame("A01612", "180500", "1.20", "2", "564.00", "3200", "310500"));
    let written = wait_for_file_lines(&shared, start_day, 2).await;
    let _ = stop.send(true);
    session_task.await.unwrap();

    assert_eq!(written.len(), 2);
    match &written[1].value {
        SampleValue::FuturesPrice { price, base_price, basis, .. } => {
            assert_eq!(*price, 564.00);
            assert_eq!(*base_price, 562.80);
            assert_eq!(*basis, None);
        }
        other => panic!("unexpected sample: {other:?}"),
    }

    let shared_data = SharedData::new();
    shared_data.enable(shared.clone());
    shared_data.poll_once(&shared).await;
    let host = TestOverviewHost {
        clock: Clock::frozen(kst(start_day, 18, 6, 0)),
        shared: shared_data,
        symbols: SymbolDirectory::default(),
        book: MarketOverview::default(),
        catalog: CatalogStore::default(),
        snapshots: EmptySnapshots,
    };
    let query = HashMap::from([("market".to_owned(), "kospi".to_owned())]);
    let Json(card) = intraday_flow_card(&host, &query).await.unwrap();

    assert_eq!(card.futures_quote.as_ref().map(|q| q.price), Some(563.10));
    let night = card.futures_night.expect("야간 선물 응답이 있어야 한다");
    assert_eq!(night.quote.base_price, 562.80);
    assert_eq!(night.quote.price, 564.00);
    assert!((night.quote.change - 1.20).abs() < 1e-9);
    assert!((night.quote.change_rate - (1.20 / 562.80 * 100.0)).abs() < 1e-9);
}

#[tokio::test]
async fn ac8_expiry_day_rolls_over_from_near_month_at_1759_to_next_quarterly_at_1800() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    std::fs::create_dir_all(&shared).unwrap();

    let expiry_day = day(2026, 12, 10);
    let master: Arc<dyn FuturesMasterDownload> = Arc::new(FakeMaster { archive: synthetic_master_zip() });
    let contracts = load_kospi200_futures_master(master.as_ref()).await.unwrap();

    let at_1759 = kst(expiry_day, 17, 59, 0);
    let before = select_contract_at(&contracts, at_1759).unwrap();
    assert_eq!((before.code.as_str(), before.month_yyyymm()), ("A01612", "202612".to_owned()));
    assert_eq!(active_night_session_start_day(at_1759, server::calendar::is_weekday), None);

    let clock = Clock::frozen(at_1759);
    let connector = ScriptedConnector::default();
    let mut peer = connector.queue_connection();
    let connector_factory: ConnectorFactory = {
        let connector = connector.clone();
        Arc::new(move || Box::new(connector.clone()))
    };
    let collector = NightFuturesCollector::new(
        shared.clone(),
        CollectorPaths::shared_only(shared.clone()),
        Arc::new(FakeApprovalTransport),
        connector_factory,
        master,
        clock.clone(),
    );

    let (_key_tx, key_rx) = watch::channel(Some(credentials()));
    let (stop, shutdown) = watch::channel(false);
    let task = tokio::spawn(collector.run(key_rx, shutdown));

    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(connector.attempts(), 0);

    clock.jump(60);
    let reg = peer.heard().await;
    assert_eq!(reg["header"]["tr_type"], "1");
    assert_eq!(reg["body"]["input"], json!({ "tr_id": NIGHT_FUTURES_TR_ID, "tr_key": "A01703" }));

    peer.say(&night_frame("A01612", "180005", "0.50", "2", "560.00", "100", "200"));
    peer.say(&night_frame("A01703", "180010", "1.50", "2", "566.50", "900", "150000"));
    let written = wait_for_file_lines(&shared, expiry_day, 1).await;

    let _ = stop.send(true);
    tokio::time::timeout(WAIT, task).await.expect("시세 수신 프로그램이 종료되어야 한다").unwrap();

    assert_eq!(written.len(), 1);
    match &written[0].value {
        SampleValue::FuturesPrice { contract_code, contract_month, price, base_price, .. } => {
            assert_eq!(contract_code, "A01703");
            assert_eq!(contract_month, "202703");
            assert_eq!(*price, 566.50);
            assert_eq!(*base_price, 565.00);
        }
        other => panic!("unexpected sample: {other:?}"),
    }
}

#[tokio::test]
async fn ac9_closed_nights_never_open_websocket_or_write_samples() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    let cal_dir = shared.join("calendar");
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(
        cal_dir.join("holidays-2026.json"),
        r#"{"version":1,"year":2026,"holidays":[{"date":20261209}]}"#,
    )
    .unwrap();
    let calendar_paths = CollectorPaths::shared_only(shared.clone());

    let closed_cases = [
        ("friday_night", day(2026, 12, 11)),
        ("saturday_night", day(2026, 12, 12)),
        ("sunday_night", day(2026, 12, 13)),
        ("weekday_holiday_night", day(2026, 12, 9)),
        ("holiday_eve_night", day(2026, 12, 8)),
    ];

    for (label, date) in closed_cases {
        let now = kst(date, 18, 0, 0);
        assert_eq!(
            active_night_session_start_day(now, |d| server::calendar::is_trading_day(&calendar_paths, d)),
            None,
            "{label}"
        );

        let connector = ScriptedConnector::default();
        let connector_factory: ConnectorFactory = {
            let connector = connector.clone();
            Arc::new(move || Box::new(connector.clone()))
        };
        let collector = NightFuturesCollector::new(
            shared.clone(),
            calendar_paths.clone(),
            Arc::new(FakeApprovalTransport),
            connector_factory,
            Arc::new(FakeMaster { archive: synthetic_master_zip() }),
            Clock::frozen(now),
        );
        let (_key_tx, key_rx) = watch::channel(Some(credentials()));
        let (stop, shutdown) = watch::channel(false);
        let task = tokio::spawn(collector.run(key_rx, shutdown));

        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = stop.send(true);
        tokio::time::timeout(WAIT, task).await.expect("닫힌 밤 시세 수신 프로그램이 종료되어야 한다").unwrap();

        assert_eq!(connector.attempts(), 0, "{label}");
        assert!(read_day_samples(&shared, date).is_empty(), "{label}");
    }
}
