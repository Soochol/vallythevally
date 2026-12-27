use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use contract::SymbolCode;
use contract::feed::{ExpectedFill, FeedChannel, FeedVenue, QuoteState, SourceState, TradeSide};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use domain::{KstDate, KstTime, TimeOfDay};
use feed_ingest::tap::{MAX_KEY_NAME_LEN, TapDecoder, TapKind};
use feed_ingest::{IngestCommand, KeyName, TapConfig, TapKeyPlan, TapPlan, TapProgress, spawn_tap};
use market_time::Clock;
use tokio::io::AsyncWriteExt;
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, timeout};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn start_time() -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap())
}

fn recv_ms(offset_secs: i64) -> i64 {
    (start_time().unix() + offset_secs) * 1000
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
    let dir = Path::new("/tmp").join(format!("fi{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("hub-tap-v1")).unwrap();
    assert!(dir.join("hub-tap-v1").join("live-1.sock").as_os_str().len() < 108, "소켓 경로가 너무 길다");
    WorkDir(dir)
}

fn record(recv_ms: i64, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    hub_tap::encode_record(&mut bytes, recv_ms, TapKind::from_code(kind).unwrap(), payload);
    bytes
}

fn trade_frame(item: &str, hhmmss: &str, price: u32, exchange: &str) -> String {
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0B", "item": format!("{item}_AL"), "values": {"20": hhmmss, "10": price.to_string(), "15": "+5", "13": "100", "9081": exchange, "11": "0"}}]}).to_string()
}

fn book_frame(item: &str, hhmmss: &str) -> String {
    let mut values = serde_json::json!({"21": hhmmss, "23": "71150", "24": "300", "121": "5100", "125": "4200"});
    for depth in 1..=10_i64 {
        values[(40 + depth).to_string()] = serde_json::json!(format!("+{}", 71_000 + depth * 100));
        values[(50 + depth).to_string()] = serde_json::json!(format!("-{}", 71_000 - (depth - 1) * 100));
        values[(60 + depth).to_string()] = serde_json::json!((100 * depth).to_string());
        values[(70 + depth).to_string()] = serde_json::json!((10 * depth).to_string());
    }
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": format!("{item}_AL"), "values": values}]}).to_string()
}

fn plan(keys: &[(&str, &[&str])]) -> TapPlan {
    TapPlan {
        keys: keys
            .iter()
            .enumerate()
            .map(|(index, (name, stocks))| TapKeyPlan { name: KeyName((*name).to_owned()), stocks: stocks.iter().map(|stock| code(stock)).collect(), carries_index: index == 0, carries_vi: index == 0 })
            .collect(),
    }
}

fn trades(symbol: &str) -> DemandKey {
    DemandKey { symbol: code(symbol), channel: FeedChannel::Trades, venue: FeedVenue::Combined }
}

fn book(symbol: &str) -> DemandKey {
    DemandKey { symbol: code(symbol), channel: FeedChannel::Book, venue: FeedVenue::Combined }
}

fn quote(symbol: &str) -> DemandKey {
    DemandKey { symbol: code(symbol), channel: FeedChannel::Quote, venue: FeedVenue::Combined }
}

fn about_vi(event: &IngestEvent) -> bool {
    match event {
        IngestEvent::Source { key, .. } => key.channel == FeedChannel::Vi,
        IngestEvent::Data { data } => matches!(data, MarketData::Vi { .. }),
        IngestEvent::FrameEnd { .. } => false,
    }
}

fn is_background(event: &IngestEvent) -> bool {
    about_vi(event) || matches!(event, IngestEvent::FrameEnd { .. })
}

struct Tap {
    dir: WorkDir,
    commands: mpsc::Sender<IngestCommand>,
    events: mpsc::Receiver<IngestEvent>,
    plan: watch::Sender<Arc<TapPlan>>,
    progress: Progress,
}

#[derive(Clone)]
struct Progress(watch::Receiver<TapProgress>);

impl Progress {
    async fn until(&self, what: &str, reached: impl FnMut(&TapProgress) -> bool) {
        let mut progress = self.0.clone();
        if timeout(Duration::from_secs(30), progress.wait_for(reached)).await.is_err() {
            panic!("탭이 {what}에 이르지 않았다: {:?}", self.0.borrow());
        }
    }

    async fn link(&self, key: &str, live: bool) {
        let name = KeyName(key.to_owned());
        self.until("연결 상태 처리", |progress| progress.keys.get(&name).is_some_and(|key| key.live() == Some(live))).await;
    }

    async fn demand(&self, key: &str, wanted: &[DemandKey]) {
        let name = KeyName(key.to_owned());
        self.until("구독 적용", |progress| progress.keys.get(&name).and_then(|key| key.applied_demand()).is_some_and(|applied| wanted.iter().all(|key| applied.contains(key)))).await;
    }
}

fn start(name: &str, plan: TapPlan) -> Tap {
    let dir = work_dir(name);
    let (outlet, events) = mpsc::channel(256);
    let (plan_tx, plan_rx) = watch::channel(Arc::new(plan));
    let mut config = TapConfig::new(dir.path().to_path_buf());
    config.reconnect = Duration::from_millis(20);
    config.ingest.linger = Duration::from_millis(100);
    let (commands, _task, progress) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);
    Tap { dir, commands, events, plan: plan_tx, progress: Progress(progress) }
}

impl Tap {
    async fn demand(&self, keys: &[DemandKey]) {
        self.commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.to_vec() })).await.unwrap();
        self.progress
            .until("구독 적용", |progress| {
                progress.keys.values().filter(|key| key.live().is_some()).all(|key| key.applied_demand().is_some_and(|applied| keys.iter().all(|key| applied.contains(key))))
            })
            .await;
    }

    async fn demand_only(&self, key: &DemandKey) {
        self.demand(std::slice::from_ref(key)).await;
        let only = BTreeSet::from([key.clone(), DemandKey::vi()]);
        self.progress.until("앞선 구독 만료", |progress| progress.keys.values().all(|key| key.applied_demand() == Some(&only))).await;
    }

    async fn replan(&self, plan: TapPlan) {
        let plan = Arc::new(plan);
        self.plan.send_replace(plan.clone());
        self.progress.until("계획 적용", |progress| Arc::ptr_eq(&progress.plan, &plan)).await;
    }

    fn listen(&self, key: &str) -> UnixListener {
        UnixListener::bind(self.dir.path().join("hub-tap-v1").join(format!("{key}.sock"))).unwrap()
    }

    async fn up(&self, key: &str) -> (UnixListener, UnixStream) {
        let listener = self.listen(key);
        let mut stream = accept(&listener).await;
        send(&mut stream, recv_ms(0), 1, "").await;
        self.progress.link(key, true).await;
        (listener, stream)
    }

    async fn next(&mut self) -> IngestEvent {
        loop {
            let event = timeout(Duration::from_secs(5), self.events.recv()).await.expect("사건이 오지 않았다").expect("출구가 닫혔다");
            if !is_background(&event) {
                return event;
            }
        }
    }

    async fn next_source(&mut self) -> (DemandKey, SourceState) {
        loop {
            if let IngestEvent::Source { key, state } = self.next().await {
                return (key, state);
            }
        }
    }

    async fn next_data(&mut self) -> MarketData {
        loop {
            if let IngestEvent::Data { data } = self.next().await {
                return data;
            }
        }
    }

    async fn quiet(&mut self) {
        let end = tokio::time::Instant::now() + Duration::from_millis(300);
        while let Ok(Some(event)) = timeout(end - tokio::time::Instant::now(), self.events.recv()).await {
            assert!(is_background(&event), "사건이 없어야 한다: {event:?}");
        }
    }
}

async fn accept(listener: &UnixListener) -> UnixStream {
    timeout(Duration::from_secs(5), listener.accept()).await.expect("탭이 붙지 않았다").unwrap().0
}

async fn send(stream: &mut UnixStream, recv_ms: i64, kind: u8, payload: &str) {
    stream.write_all(&record(recv_ms, kind, payload.as_bytes())).await.unwrap();
}

#[tokio::test]
async fn a_demanded_frame_becomes_the_same_event_the_key_pool_made() {
    let mut tap = start("frames", plan(&[("live-1", &["005930", "000660"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930"), book("000660")]).await;
    send(&mut stream, recv_ms(1), 0, &trade_frame("005930", "093001", 71_200, "KRX")).await;
    let MarketData::Trades { symbol, venue, prints } = tap.next_data().await else { panic!("체결이 아니다") };
    assert_eq!((symbol.as_str(), venue, prints.len()), ("005930", FeedVenue::Combined, 1));
    assert_eq!((prints[0].price, prints[0].quantity, prints[0].side), (71_200, 5, TradeSide::Buy));
    send(&mut stream, recv_ms(2), 0, &book_frame("000660", "093002")).await;
    let MarketData::Book { symbol, state, .. } = tap.next_data().await else { panic!("호가가 아니다") };
    assert_eq!((symbol.as_str(), state.asks.len(), state.bids.len()), ("000660", 10, 10));
}

#[tokio::test]
async fn a_quote_and_expected_subscription_streams_the_opening_auction_price_without_a_book_or_trades() {
    let mut tap = start("expected", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    let expected = DemandKey { symbol: code("005930"), channel: FeedChannel::Expected, venue: FeedVenue::Combined };
    tap.demand(&[quote("005930"), expected.clone()]).await;
    let opening = (KstTime::from_kst_civil(KstDate::new(2026, 12, 8).unwrap(), TimeOfDay::hms(8, 55, 0).unwrap()).unix()) * 1000;
    send(&mut stream, opening, 0, &expected_frame("005930", "085500", 71_500, 40)).await;
    let data = tap.next_data().await;
    assert_eq!(data.key(), expected);
    let MarketData::Expected { state, .. } = data else { panic!("예상체결가가 아니다: {data:?}") };
    assert_eq!((state.at_ms, state.price, state.previous_close), (opening, 71_500, 71_000));
    tap.quiet().await;
}

#[tokio::test]
async fn frames_for_symbols_nobody_subscribed_to_never_come_out() {
    let mut tap = start("unwanted", plan(&[("live-1", &["005930", "000660"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930")]).await;
    send(&mut stream, recv_ms(1), 0, &trade_frame("000660", "093001", 99_000, "KRX")).await;
    send(&mut stream, recv_ms(1), 0, &book_frame("005930", "093001")).await;
    send(&mut stream, recv_ms(2), 0, &trade_frame("005930", "093002", 71_300, "KRX")).await;
    let MarketData::Trades { symbol, prints, .. } = tap.next_data().await else { panic!("체결이 아니다") };
    assert_eq!((symbol.as_str(), prints[0].price), ("005930", 71_300));
}

#[tokio::test]
async fn link_down_interrupts_only_that_keys_demand_and_link_up_or_data_restores_it() {
    let mut tap = start("link", plan(&[("live-1", &["005930"]), ("live-2", &["000660"])]));
    let (_first, mut one) = tap.up("live-1").await;
    let (_second, mut two) = tap.up("live-2").await;
    tap.demand(&[trades("005930"), trades("000660")]).await;
    send(&mut one, recv_ms(1), 0, &trade_frame("005930", "093001", 71_200, "KRX")).await;
    tap.next_data().await;

    send(&mut one, recv_ms(2), 2, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut two, recv_ms(2), 0, &trade_frame("000660", "093002", 120_000, "KRX")).await;
    tap.next_data().await;
    tap.quiet().await;

    send(&mut one, recv_ms(3), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
}

#[tokio::test]
async fn a_frame_after_link_down_restores_the_stream_before_its_data() {
    let mut tap = start("restore", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930")]).await;
    send(&mut stream, recv_ms(1), 2, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut stream, recv_ms(2), 0, &trade_frame("005930", "093002", 71_400, "KRX")).await;
    assert_eq!(tap.next().await, IngestEvent::Source { key: trades("005930"), state: SourceState::Restored });
    assert!(matches!(tap.next_data().await, MarketData::Trades { .. }));
}

#[tokio::test]
async fn a_missing_socket_means_interrupted_and_the_collector_coming_up_restores() {
    let mut tap = start("absent", plan(&[("live-1", &["005930"])]));
    tap.demand(&[trades("005930")]).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    let listener = tap.listen("live-1");
    let mut stream = accept(&listener).await;
    send(&mut stream, recv_ms(1), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
}

#[tokio::test]
async fn a_frame_older_than_the_link_down_never_restores_the_stream() {
    let mut tap = start("stale", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930")]).await;
    send(&mut stream, recv_ms(5), 2, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut stream, recv_ms(4), 0, &trade_frame("005930", "093004", 71_300, "KRX")).await;
    tap.quiet().await;
    send(&mut stream, recv_ms(6), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
}

#[tokio::test]
async fn a_dropped_connection_interrupts_and_a_reconnect_restores() {
    let mut tap = start("drop", plan(&[("live-1", &["005930"])]));
    let (listener, stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930")]).await;
    tap.quiet().await;
    drop(stream);
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    let mut again = accept(&listener).await;
    send(&mut again, recv_ms(4), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
    send(&mut again, recv_ms(5), 0, &trade_frame("005930", "093005", 71_500, "KRX")).await;
    assert!(matches!(tap.next_data().await, MarketData::Trades { .. }));
}

#[tokio::test]
async fn a_demand_that_arrives_while_a_key_is_down_is_announced_at_once() {
    let mut tap = start("late", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    send(&mut stream, recv_ms(1), 2, "").await;
    tap.progress.link("live-1", false).await;
    tap.demand(&[trades("005930")]).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
}

#[tokio::test]
async fn demand_the_collector_does_not_carry_is_interrupted_and_leaving_demand_restores_the_hubs_memory() {
    let mut tap = start("extra", plan(&[("live-1", &["005930"])]));
    let (_listener, _stream) = tap.up("live-1").await;
    let after_hours = DemandKey { symbol: code("005930"), channel: FeedChannel::Whales, venue: FeedVenue::Combined };
    let uncollected = trades("035420");
    tap.demand(&[after_hours.clone(), uncollected.clone()]).await;
    let mut seen = BTreeSet::new();
    for _ in 0..2 {
        let (key, state) = tap.next_source().await;
        assert_eq!(state, SourceState::Interrupted);
        seen.insert(key);
    }
    assert_eq!(seen, BTreeSet::from([after_hours.clone(), uncollected.clone()]));
    tap.demand(&[]).await;
    let mut cleared = BTreeSet::new();
    for _ in 0..2 {
        let (key, state) = tap.next_source().await;
        assert_eq!(state, SourceState::Restored);
        cleared.insert(key);
    }
    assert_eq!(cleared, seen);
}

#[tokio::test]
async fn data_from_another_key_after_a_handoff_is_accepted_and_restores_the_stream() {
    let mut tap = start("handoff", plan(&[("live-1", &["005930"]), ("live-2", &[])]));
    let (_first, mut one) = tap.up("live-1").await;
    let (_second, mut two) = tap.up("live-2").await;
    tap.demand(&[trades("005930")]).await;
    send(&mut one, recv_ms(1), 2, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut two, recv_ms(2), 0, &trade_frame("005930", "093002", 71_600, "KRX")).await;
    assert_eq!(tap.next().await, IngestEvent::Source { key: trades("005930"), state: SourceState::Restored });
    assert!(matches!(tap.next_data().await, MarketData::Trades { .. }));
    send(&mut one, recv_ms(3), 1, "").await;
    send(&mut one, recv_ms(4), 2, "").await;
    tap.quiet().await;
}

#[tokio::test]
async fn a_new_plan_starts_the_keys_it_adds() {
    let mut tap = start("newplan", plan(&[("live-1", &["005930"])]));
    let (_first, _one) = tap.up("live-1").await;
    tap.demand(&[trades("005930"), trades("000660")]).await;
    assert_eq!(tap.next_source().await, (trades("000660"), SourceState::Interrupted));
    let second = tap.listen("live-2");
    tap.plan.send_replace(Arc::new(plan(&[("live-1", &["005930"]), ("live-2", &["000660"])])));
    let mut two = accept(&second).await;
    send(&mut two, recv_ms(0), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("000660"), SourceState::Restored));
    send(&mut two, recv_ms(1), 0, &trade_frame("000660", "093001", 120_000, "KRX")).await;
    let MarketData::Trades { symbol, .. } = tap.next_data().await else { panic!("체결이 아니다") };
    assert_eq!(symbol.as_str(), "000660");
}

#[tokio::test]
async fn a_corrupt_stream_is_dropped_and_the_tap_reconnects() {
    let mut tap = start("corrupt", plan(&[("live-1", &["005930"])]));
    let (listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[trades("005930")]).await;
    stream.write_all(&[3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).await.unwrap();
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    let mut again = accept(&listener).await;
    send(&mut again, recv_ms(0), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
    send(&mut again, recv_ms(1), 0, &trade_frame("005930", "093001", 71_200, "KRX")).await;
    assert!(matches!(tap.next_data().await, MarketData::Trades { .. }));
}

#[test]
fn the_decoder_type_is_public_for_collector_format_checks() {
    let mut decoder = TapDecoder::default();
    let records = decoder.push(&record(7, 1, b"")).unwrap();
    assert_eq!((records[0].recv_ms, records[0].kind), (7, TapKind::LinkUp));
}

#[tokio::test]
async fn the_first_record_after_connecting_decides_the_state_without_a_flicker() {
    let mut tap = start("first", plan(&[("live-1", &["005930"])]));
    let listener = tap.listen("live-1");
    tap.demand(&[trades("005930")]).await;
    let mut stream = accept(&listener).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut stream, recv_ms(1), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));

    drop(stream);
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    let mut again = accept(&listener).await;
    send(&mut again, recv_ms(2), 2, "").await;
    tap.quiet().await;
    send(&mut again, recv_ms(3), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
}

#[tokio::test]
async fn a_collector_that_sends_no_state_record_is_confirmed_by_any_frame_of_the_key() {
    let mut tap = start("noinit", plan(&[("live-1", &["005930", "000660"])]));
    let listener = tap.listen("live-1");
    tap.demand(&[trades("005930")]).await;
    let mut stream = accept(&listener).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut stream, recv_ms(1), 0, &trade_frame("000660", "093001", 99_000, "KRX")).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
}

#[tokio::test]
async fn a_first_record_stamped_with_an_older_link_change_still_decides_the_state() {
    let mut tap = start("older", plan(&[("live-1", &["005930"])]));
    let listener = tap.listen("live-1");
    tap.demand(&[trades("005930")]).await;
    let mut stream = accept(&listener).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
    send(&mut stream, recv_ms(-600), 1, "").await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Restored));
    send(&mut stream, recv_ms(1), 0, &trade_frame("005930", "093001", 71_200, "KRX")).await;
    assert!(matches!(tap.next_data().await, MarketData::Trades { .. }));
    tap.quiet().await;
}

fn raw_frame(kind: &str, item: &str, values: serde_json::Value) -> String {
    serde_json::json!({"trnm": "REAL", "data": [{"type": kind, "item": item, "values": values}]}).to_string()
}

fn golden_frames() -> Vec<(i64, String)> {
    let trade = |item: &str, time: &str, price: &str, qty: &str, cumulative: &str, exchange: &str| {
        raw_frame("0B", item, serde_json::json!({"20": time, "10": price, "15": qty, "13": cumulative, "9081": exchange, "11": "+500"}))
    };
    vec![
        (1, trade("005930_AL", "093001", "+71200", "+15", "100", "KRX")),
        (2, trade("005930_AL", "093001", "-71100", "-7", "107", "NXT")),
        (3, trade("005930_AL", "093059", "71300", "3", "110", "1")),
        (4, trade("005930_AL", "093101", "71400", "9", "119", "KRX")),
        (5, trade("000660_AL", "093102", "130000", "7", "7", "KRX")),
        (6, book_frame("005930", "093102")),
        (7, raw_frame("0w", "005930_AL", serde_json::json!({"20": "093102", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"}))),
        (
            8,
            raw_frame(
                "0F",
                "005930_AL",
                serde_json::json!({"141": "미래에셋", "142": "키움", "146": "001", "147": "002", "161": "5000", "162": "4000", "166": "-30", "167": "+12", "151": "삼성", "156": "003", "171": "3000", "176": "9", "267": "1,200", "268": "-3"}),
            ),
        ),
        (9, trade("005930_AL", "093103", "71500", "2", "121", "NXT")),
    ]
}

#[tokio::test]
async fn the_tap_path_turns_raw_frames_into_the_recorded_events_byte_for_byte() {
    let mut tap = start("golden", plan(&[("live-1", &["005930", "000660"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    let demand = |symbol: &str, channel: FeedChannel, venue: FeedVenue| DemandKey { symbol: code(symbol), channel, venue };
    tap.demand(&[
        demand("005930", FeedChannel::Trades, FeedVenue::Combined),
        demand("005930", FeedChannel::Trades, FeedVenue::Krx),
        demand("005930", FeedChannel::Trades, FeedVenue::Nxt),
        demand("005930", FeedChannel::Bars, FeedVenue::Combined),
        demand("005930", FeedChannel::Bars, FeedVenue::Krx),
        demand("005930", FeedChannel::Book, FeedVenue::Combined),
        demand("005930", FeedChannel::Program, FeedVenue::Combined),
        demand("005930", FeedChannel::Brokers, FeedVenue::Combined),
        demand("000660", FeedChannel::Trades, FeedVenue::Combined),
    ])
    .await;
    for (offset, text) in golden_frames() {
        send(&mut stream, recv_ms(offset), 0, &text).await;
    }
    let mut lines = Vec::new();
    let last = recv_ms(golden_frames().last().unwrap().0);
    loop {
        match next_any(&mut tap.events).await {
            IngestEvent::FrameEnd { received_at_ms } if received_at_ms == last => break,
            IngestEvent::Data { data } if !matches!(data, MarketData::Vi { .. }) => lines.push(serde_json::to_string(&data).unwrap()),
            _ => {}
        }
    }
    tap.quiet().await;
    let actual = lines.join("\n") + "\n";
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/tap_events.jsonl");
    if std::env::var_os("TIKK_WRITE_GOLDEN").is_some() {
        std::fs::write(&path, &actual).unwrap();
    }
    let expected = std::fs::read_to_string(&path).expect("골든 파일이 없다");
    assert!(lines.len() >= 20, "사건이 너무 적다: {}", lines.len());
    assert_eq!(actual, expected);
}

fn index_demand(symbol: &str) -> DemandKey {
    DemandKey { symbol: code(symbol), channel: FeedChannel::Index, venue: FeedVenue::Combined }
}

fn index_frame(item: &str, hhmmss: &str, level: &str) -> String {
    raw_frame("0J", item, serde_json::json!({"20": hhmmss, "10": level, "11": "+12.30", "13": "150000"}))
}

fn vi_frame(item: &str, hhmmss: &str, trigger_price: u32) -> String {
    raw_frame("1h", item, serde_json::json!({"9068": "1", "9069": "1", "1221": trigger_price.to_string(), "1236": "71000", "1223": hhmmss, "1224": ""}))
}

fn book_frame_without_expected(item: &str, hhmmss: &str) -> String {
    let mut values = serde_json::json!({"21": hhmmss, "121": "5100", "125": "4200"});
    for depth in 1..=10_i64 {
        values[(40 + depth).to_string()] = serde_json::json!(format!("+{}", 71_000 + depth * 100));
        values[(50 + depth).to_string()] = serde_json::json!(format!("-{}", 71_000 - (depth - 1) * 100));
        values[(60 + depth).to_string()] = serde_json::json!((100 * depth).to_string());
        values[(70 + depth).to_string()] = serde_json::json!((10 * depth).to_string());
    }
    raw_frame("0D", &format!("{item}_AL"), values)
}

fn expected_frame(item: &str, hhmmss: &str, price: u32, qty: u64) -> String {
    raw_frame("0H", &format!("{item}_AL"), serde_json::json!({"20": hhmmss, "10": format!("+{price}"), "11": "+500", "13": qty.to_string()}))
}

async fn next_any(events: &mut mpsc::Receiver<IngestEvent>) -> IngestEvent {
    timeout(Duration::from_secs(5), events.recv()).await.expect("사건이 오지 않았다").expect("출구가 닫혔다")
}

async fn next_raw(events: &mut mpsc::Receiver<IngestEvent>) -> IngestEvent {
    loop {
        let event = next_any(events).await;
        if !matches!(event, IngestEvent::FrameEnd { .. }) {
            return event;
        }
    }
}

async fn assert_raw_quiet(events: &mut mpsc::Receiver<IngestEvent>) {
    let end = tokio::time::Instant::now() + Duration::from_millis(200);
    while let Ok(Some(event)) = tokio::time::timeout_at(end, events.recv()).await {
        assert!(matches!(event, IngestEvent::FrameEnd { .. }), "예상치 못한 사건이 왔다: {event:?}");
    }
}

#[tokio::test]
async fn index_and_vi_transfer_to_another_key_when_the_home_key_is_down_and_drop_duplicates_while_live() {
    let mut tap = start("mho", plan(&[("live-1", &["005930"]), ("live-2", &[])]));
    let (_first, mut one) = tap.up("live-1").await;
    let (_second, mut two) = tap.up("live-2").await;
    tap.demand(&[index_demand("IDX:001"), DemandKey::vi()]).await;
    while !matches!(next_raw(&mut tap.events).await, IngestEvent::Data { data: MarketData::Vi { reset: true, .. } }) {}

    send(&mut two, recv_ms(1), 0, &index_frame("001", "093001", "+2600.10")).await;
    send(&mut two, recv_ms(1), 0, &vi_frame("005930", "093001", 75_000)).await;
    assert_raw_quiet(&mut tap.events).await;

    send(&mut one, recv_ms(2), 2, "").await;
    let mut interrupted = BTreeSet::new();
    for _ in 0..2 {
        match next_raw(&mut tap.events).await {
            IngestEvent::Source { key, state: SourceState::Interrupted } => {
                interrupted.insert(key);
            }
            other => panic!("Interrupted를 기대했다: {other:?}"),
        }
    }
    assert_eq!(interrupted, BTreeSet::from([index_demand("IDX:001"), DemandKey::vi()]));

    send(&mut two, recv_ms(3), 0, &index_frame("001", "093003", "+2650.50")).await;
    send(&mut two, recv_ms(4), 0, &vi_frame("005930", "093004", 76_000)).await;
    let mut restored = BTreeSet::new();
    let mut saw_index = false;
    let mut saw_vi = false;
    for _ in 0..4 {
        match next_raw(&mut tap.events).await {
            IngestEvent::Source { key, state: SourceState::Restored } => {
                restored.insert(key);
            }
            IngestEvent::Data { data: MarketData::Index { symbol, state } } => {
                assert_eq!((symbol.as_str(), state.level_centi), ("IDX:001", 265_050));
                saw_index = true;
            }
            IngestEvent::Data { data: MarketData::Vi { reset, rows } } => {
                assert!(!reset);
                assert_eq!(rows.len(), 1);
                assert_eq!((rows[0].code.as_str(), rows[0].trigger_price), ("005930", Some(76_000)));
                saw_vi = true;
            }
            other => panic!("복구·지수·VI 사건을 기대했다: {other:?}"),
        }
    }
    assert_eq!(restored, BTreeSet::from([index_demand("IDX:001"), DemandKey::vi()]));
    assert!(saw_index && saw_vi);

    send(&mut one, recv_ms(5), 1, "").await;
    tap.progress.link("live-1", true).await;
    send(&mut one, recv_ms(6), 0, &index_frame("001", "093006", "+2700.00")).await;
    send(&mut one, recv_ms(6), 0, &vi_frame("005930", "093006", 77_000)).await;
    assert_raw_quiet(&mut tap.events).await;

    tap.replan(plan(&[("live-1", &["005930"]), ("live-2", &[])])).await;
    send(&mut two, recv_ms(7), 0, &index_frame("001", "093007", "+2710.00")).await;
    assert_raw_quiet(&mut tap.events).await;
    send(&mut one, recv_ms(8), 0, &index_frame("001", "093008", "+2720.00")).await;
    match next_raw(&mut tap.events).await {
        IngestEvent::Data { data: MarketData::Index { state, .. } } => assert_eq!(state.level_centi, 272_000),
        other => panic!("계획 우선 뒤 live-1 지수를 기대했다: {other:?}"),
    }
}

#[tokio::test]
async fn expected_trade_0h_synthesizes_onto_a_demanded_book_during_call_auction() {
    let dir = work_dir("exp0h");
    let auction_time = KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(8, 50, 0).unwrap());
    let auction_ms = |offset: i64| (auction_time.unix() + offset) * 1000;
    let (outlet, mut events) = mpsc::channel(256);
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan(&[("live-1", &["005930", "000660"])])));
    let mut config = TapConfig::new(dir.path().to_path_buf());
    config.reconnect = Duration::from_millis(20);
    config.ingest.always.clear();
    let (commands, _task, progress) = spawn_tap(config, Clock::fake(auction_time), plan_rx, outlet);

    let listener = UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();
    let mut stream = accept(&listener).await;
    send(&mut stream, auction_ms(0), 1, "").await;
    let progress = Progress(progress);
    progress.link("live-1", true).await;
    let keys = vec![book("005930")];
    commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.clone() })).await.unwrap();
    progress.demand("live-1", &keys).await;

    send(&mut stream, auction_ms(1), 0, &book_frame_without_expected("005930", "085001")).await;
    let first = next_raw(&mut events).await;
    let IngestEvent::Data { data: MarketData::Book { state, .. } } = first else { panic!("호가가 아니다: {first:?}") };
    assert_eq!(state.expected, None);

    send(&mut stream, auction_ms(2), 0, &expected_frame("000660", "085002", 150_000, 999)).await;
    send(&mut stream, auction_ms(3), 0, &expected_frame("005930", "085003", 72_500, 1_200)).await;
    let synthesized = next_raw(&mut events).await;
    let IngestEvent::Data { data: MarketData::Book { symbol, state, .. } } = synthesized else { panic!("합성 호가가 아니다: {synthesized:?}") };
    assert_eq!(symbol.as_str(), "005930");
    assert_eq!(state.expected, Some(ExpectedFill { price: 72_500, quantity: 1_200 }));
    assert_raw_quiet(&mut events).await;
}

#[tokio::test]
async fn vi_does_not_flicker_before_the_first_link_record_arrives() {
    let mut tap = start("viflick", plan(&[("live-1", &["005930"])]));
    tap.demand(&[DemandKey::vi()]).await;
    assert_eq!(next_raw(&mut tap.events).await, IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Interrupted });

    let listener = tap.listen("live-1");
    let mut stream = accept(&listener).await;
    assert_raw_quiet(&mut tap.events).await;

    send(&mut stream, recv_ms(1), 2, "").await;
    assert_raw_quiet(&mut tap.events).await;

    send(&mut stream, recv_ms(2), 1, "").await;
    assert_eq!(next_raw(&mut tap.events).await, IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Restored });
    match next_raw(&mut tap.events).await {
        IngestEvent::Data { data: MarketData::Vi { reset: true, rows } } => assert!(rows.is_empty()),
        other => panic!("LinkUp 뒤 VI 스냅샷을 기대했다: {other:?}"),
    }
}

#[tokio::test]
async fn a_sixty_four_byte_key_name_connects_and_streams_over_the_shared_codec() {
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let dir = PathBuf::from("/tmp").join(format!("ht{}", std::process::id()));
    let _cleanup = Cleanup(dir.clone());
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join(hub_tap::FORMAT_FOLDER)).unwrap();
    let long_key = "k".repeat(MAX_KEY_NAME_LEN);
    let path = hub_tap::socket_path(&dir, &long_key);
    assert!(path.as_os_str().len() < 108, "소켓 경로 길이: {}", path.as_os_str().len());
    let listener = UnixListener::bind(&path).unwrap();

    let (outlet, mut events) = mpsc::channel(64);
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan(&[(&long_key, &["005930"])])));
    let mut config = TapConfig::new(dir.clone());
    config.reconnect = Duration::from_millis(20);
    config.ingest.always.clear();
    let (commands, task, progress) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);

    let mut stream = accept(&listener).await;
    send(&mut stream, recv_ms(0), 1, "").await;
    let progress = Progress(progress);
    progress.link(&long_key, true).await;
    let keys = vec![trades("005930")];
    commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.clone() })).await.unwrap();
    progress.demand(&long_key, &keys).await;
    send(&mut stream, recv_ms(1), 0, &trade_frame("005930", "093001", 71_800, "KRX")).await;
    let event = next_raw(&mut events).await;
    let IngestEvent::Data { data: MarketData::Trades { symbol, prints, .. } } = event else { panic!("체결이 아니다: {event:?}") };
    assert_eq!((symbol.as_str(), prints[0].price), ("005930", 71_800));
    assert_eq!(next_any(&mut events).await, IngestEvent::FrameEnd { received_at_ms: recv_ms(1) });
    task.abort();
}

#[tokio::test]
async fn a_quote_only_subscription_streams_quote_from_0b_without_trades() {
    let mut tap = start("quote", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    tap.demand(&[quote("005930")]).await;
    let frame = raw_frame(
        "0B",
        "005930_AL",
        serde_json::json!({
            "20": "093001",
            "10": "+71200",
            "11": "+1200",
            "13": "54321",
            "14": "3890",
            "15": "+5",
            "16": "+70500",
            "17": "+71500",
            "18": "-70100",
            "9081": "KRX",
        }),
    );
    send(&mut stream, recv_ms(1), 0, &frame).await;
    let MarketData::Quote { symbol, venue, state } = tap.next_data().await else { panic!("시세가 아니다") };
    assert_eq!((symbol.as_str(), venue), ("005930", FeedVenue::Combined));
    assert_eq!(
        state,
        QuoteState {
            at_ms: recv_ms(1),
            price: 71_200,
            previous_close: 70_000,
            open: 70_500,
            high: 71_500,
            low: 70_100,
            volume: 54_321,
            traded_won: 3_890_000_000,
        }
    );
    tap.quiet().await;
}

#[tokio::test]
async fn an_emptied_combined_book_does_not_make_a_krx_only_stock_look_listed_on_nxt() {
    let dir = work_dir("exempty");
    let auction_time = KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(8, 35, 0).unwrap());
    let auction_ms = |offset: i64| (auction_time.unix() + offset) * 1000;
    let (outlet, mut events) = mpsc::channel(256);
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan(&[("live-1", &["005930"])])));
    let mut config = TapConfig::new(dir.path().to_path_buf());
    config.reconnect = Duration::from_millis(20);
    config.ingest.always.clear();
    let (commands, _task, progress) = spawn_tap(config, Clock::fake(auction_time), plan_rx, outlet);
    let listener = UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();
    let mut stream = accept(&listener).await;
    send(&mut stream, auction_ms(0), 1, "").await;
    let progress = Progress(progress);
    progress.link("live-1", true).await;
    let keys = vec![book("005930")];
    commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.clone() })).await.unwrap();
    progress.demand("live-1", &keys).await;

    let krx_only = |hhmmss: &str, qty: &str| {
        raw_frame("0D", "005930_AL", serde_json::json!({"21": hhmmss, "41": "+71100", "61": qty, "6044": qty, "6066": "0", "51": "-71000", "71": qty, "6054": qty, "6076": "0", "121": qty, "125": qty, "6064": qty, "6065": qty, "6086": "0", "6087": "0"}))
    };
    send(&mut stream, auction_ms(1), 0, &krx_only("083501", "0")).await;
    send(&mut stream, auction_ms(2), 0, &krx_only("083502", "20")).await;
    for total in [0, 20] {
        let event = next_raw(&mut events).await;
        let IngestEvent::Data { data: MarketData::Book { state, .. } } = event else { panic!("호가가 아니다: {event:?}") };
        assert_eq!((state.total_ask_quantity, state.expected), (total, None));
    }
    send(&mut stream, auction_ms(3), 0, &expected_frame("005930", "083503", 72_500, 1_200)).await;
    let event = next_raw(&mut events).await;
    let IngestEvent::Data { data: MarketData::Book { venue, state, .. } } = event else { panic!("합성 호가가 아니다: {event:?}") };
    assert_eq!((venue, state.expected), (FeedVenue::Combined, Some(ExpectedFill { price: 72_500, quantity: 1_200 })));
}

#[tokio::test]
async fn a_venue_book_demand_is_live_and_gets_only_its_own_book() {
    let mut tap = start("bookvenue", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    let krx_book = DemandKey { symbol: code("005930"), channel: FeedChannel::Book, venue: FeedVenue::Krx };
    tap.demand(std::slice::from_ref(&krx_book)).await;
    tap.quiet().await;
    let values = |krx: &str, nxt: &str| {
        serde_json::json!({"21": "093001", "41": "+71100", "61": "30", "6044": krx, "6066": nxt, "51": "-71000", "71": "30", "6054": krx, "6076": nxt, "121": "30", "125": "30", "6064": krx, "6065": krx, "6086": nxt, "6087": nxt})
    };
    send(&mut stream, recv_ms(1), 0, &raw_frame("0D", "005930_AL", values("20", "10"))).await;
    let MarketData::Book { venue, state, .. } = tap.next_data().await else { panic!("호가가 아니다") };
    assert_eq!((venue, state.total_ask_quantity, state.total_bid_quantity), (FeedVenue::Krx, 20, 20));
    send(&mut stream, recv_ms(2), 0, &raw_frame("0D", "005930_AL", values("0", "30"))).await;
    tap.quiet().await;
}

#[tokio::test]
async fn venue_quote_demand_emits_only_matching_exchange_without_combined_volume() {
    let mut tap = start("quotevenue", plan(&[("live-1", &["005930"])]));
    let (_listener, mut stream) = tap.up("live-1").await;
    let krx_quote = DemandKey { symbol: code("005930"), channel: FeedChannel::Quote, venue: FeedVenue::Krx };
    let nxt_quote = DemandKey { symbol: code("005930"), channel: FeedChannel::Quote, venue: FeedVenue::Nxt };

    let krx_frame = raw_frame(
        "0B",
        "005930_AL",
        serde_json::json!({
            "20": "093001",
            "10": "+71200",
            "11": "+1200",
            "13": "54321",
            "14": "3890",
            "15": "+5",
            "16": "+70500",
            "17": "+71500",
            "18": "-70100",
            "9081": "KRX",
        }),
    );
    let nxt_frame = raw_frame(
        "0B",
        "005930_AL",
        serde_json::json!({
            "20": "093002",
            "10": "+71900",
            "11": "+1900",
            "13": "60000",
            "14": "4300",
            "15": "+8",
            "16": "+70500",
            "17": "+71900",
            "18": "-70100",
            "9081": "NXT",
        }),
    );

    tap.demand_only(&krx_quote).await;
    send(&mut stream, recv_ms(1), 0, &nxt_frame).await;
    send(&mut stream, recv_ms(2), 0, &krx_frame).await;
    let MarketData::Quote { symbol, venue, state } = tap.next_data().await else { panic!("시세가 아니다") };
    assert_eq!((symbol.as_str(), venue), ("005930", FeedVenue::Krx));
    assert_eq!(
        state,
        QuoteState {
            at_ms: recv_ms(1),
            price: 71_200,
            previous_close: 70_000,
            open: 0,
            high: 0,
            low: 0,
            volume: 0,
            traded_won: 0,
        }
    );
    tap.quiet().await;

    tap.demand_only(&nxt_quote).await;
    send(&mut stream, recv_ms(3), 0, &krx_frame).await;
    send(&mut stream, recv_ms(4), 0, &nxt_frame).await;
    let MarketData::Quote { symbol, venue, state } = tap.next_data().await else { panic!("시세가 아니다") };
    assert_eq!((symbol.as_str(), venue), ("005930", FeedVenue::Nxt));
    assert_eq!(
        state,
        QuoteState {
            at_ms: recv_ms(2),
            price: 71_900,
            previous_close: 70_000,
            open: 0,
            high: 0,
            low: 0,
            volume: 0,
            traded_won: 0,
        }
    );
    tap.quiet().await;
}
