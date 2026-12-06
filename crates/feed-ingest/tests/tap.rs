use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedVenue, SourceState, TradeSide};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use domain::{KstDate, KstTime, TimeOfDay};
use feed_ingest::tap::{TapDecoder, TapKind};
use feed_ingest::{IngestCommand, KeyName, TapConfig, TapKeyPlan, TapPlan, spawn_tap};
use server::clock::Clock;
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

fn work_dir(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("t").join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("hub-tap-v1")).unwrap();
    assert!(dir.join("hub-tap-v1").join("live-1.sock").as_os_str().len() < 108, "소켓 경로가 너무 길다");
    dir
}

fn record(recv_ms: i64, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&u32::try_from(9 + payload.len()).unwrap().to_le_bytes());
    bytes.extend_from_slice(&recv_ms.to_le_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(payload);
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

fn about_vi(event: &IngestEvent) -> bool {
    match event {
        IngestEvent::Source { key, .. } => key.channel == FeedChannel::Vi,
        IngestEvent::Data { data } => matches!(data, MarketData::Vi { .. }),
    }
}

struct Tap {
    dir: PathBuf,
    commands: mpsc::Sender<IngestCommand>,
    events: mpsc::Receiver<IngestEvent>,
    plan: watch::Sender<Arc<TapPlan>>,
}

fn start(name: &str, plan: TapPlan) -> Tap {
    let dir = work_dir(name);
    let (outlet, events) = mpsc::channel(256);
    let (plan_tx, plan_rx) = watch::channel(Arc::new(plan));
    let mut config = TapConfig::new(dir.clone());
    config.reconnect = Duration::from_millis(20);
    config.ingest.linger = Duration::from_millis(100);
    let (commands, _task) = spawn_tap(config, Clock::fake(start_time()), plan_rx, outlet);
    Tap { dir, commands, events, plan: plan_tx }
}

impl Tap {
    async fn demand(&self, keys: &[DemandKey]) {
        self.commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: keys.to_vec() })).await.unwrap();
    }

    fn listen(&self, key: &str) -> UnixListener {
        UnixListener::bind(self.dir.join("hub-tap-v1").join(format!("{key}.sock"))).unwrap()
    }

    async fn up(&self, key: &str) -> (UnixListener, UnixStream) {
        let listener = self.listen(key);
        let mut stream = accept(&listener).await;
        send(&mut stream, recv_ms(0), 1, "").await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        (listener, stream)
    }

    async fn next(&mut self) -> IngestEvent {
        loop {
            let event = timeout(Duration::from_secs(5), self.events.recv()).await.expect("사건이 오지 않았다").expect("출구가 닫혔다");
            if !about_vi(&event) {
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
            assert!(about_vi(&event), "사건이 없어야 한다: {event:?}");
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
async fn a_dropped_connection_interrupts_and_a_reconnect_restores() {
    let mut tap = start("reconnect", plan(&[("live-1", &["005930"])]));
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
    tokio::time::sleep(Duration::from_millis(100)).await;
    tap.demand(&[trades("005930")]).await;
    assert_eq!(tap.next_source().await, (trades("005930"), SourceState::Interrupted));
}

#[tokio::test]
async fn demand_the_collector_does_not_carry_is_interrupted_and_leaving_demand_restores_the_hubs_memory() {
    let mut tap = start("uncarried", plan(&[("live-1", &["005930"])]));
    let (_listener, _stream) = tap.up("live-1").await;
    let after_hours = DemandKey { symbol: code("005930"), channel: FeedChannel::AfterHours, venue: FeedVenue::Combined };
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
    tokio::time::sleep(Duration::from_millis(100)).await;
    for (offset, text) in golden_frames() {
        send(&mut stream, recv_ms(offset), 0, &text).await;
    }
    let mut lines = Vec::new();
    while let Ok(Some(event)) = timeout(Duration::from_millis(500), tap.events.recv()).await {
        if let IngestEvent::Data { data } = event
            && !matches!(data, MarketData::Vi { .. })
        {
            lines.push(serde_json::to_string(&data).unwrap());
        }
    }
    let actual = lines.join("\n") + "\n";
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/tap_events.jsonl");
    if std::env::var_os("TIKK_WRITE_GOLDEN").is_some() {
        std::fs::write(&path, &actual).unwrap();
    }
    let expected = std::fs::read_to_string(&path).expect("골든 파일이 없다");
    assert!(lines.len() >= 20, "사건이 너무 적다: {}", lines.len());
    assert_eq!(actual, expected);
}
