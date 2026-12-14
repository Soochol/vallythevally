use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use domain::{IndexCode, KstDate, KstTime, Market, Price, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Venue, Volume};
use tokio::sync::{mpsc, watch};

use super::*;
use crate::api::{ServerMessage, WhaleSide};
use crate::bars::BarService;
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::rest::KiwoomRest;
use crate::kiwoom::rest::testing::FakeTransport;
use crate::kiwoom::stream::KiwoomStream;
use crate::kiwoom::transport::TransportError;
use crate::market::hub::MarketHub;
use crate::market::outbox::{Outbox, WHALE_PENDING_CAPACITY};
use crate::market_source::stream::{Exchange, RealTick, StreamEvent, TradeSide};
use crate::shared_data::{
    CollectorPaths, FlowLinkEvent, FlowLinkLine, KeyedWhaleRecord, WhaleLogSide, WhaleLogVenue, WhaleLogWriter, flow_links_path, local_whale_log_path, read_whale_log_file, whale_log_path,
};
use crate::symbols::{Directory, SymbolDirectory};

fn kst(year: i32, month: u8, day: u8, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(year, month, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
}

fn log_record(seq: u64, at_ms: i64, sec: u32, symbol: &str, side: WhaleLogSide, price_won: i64, qty: u64) -> WhaleLogRecord {
    WhaleLogRecord {
        seq,
        at_ms,
        sec,
        symbol: symbol.to_owned(),
        side,
        price_won,
        qty,
        amount_won: price_won * qty as i64,
        venue: WhaleLogVenue::Krx,
    }
}

fn append_link_line(shared_dir: &Path, day: &str, key: &str, at: KstTime, event: FlowLinkEvent) {
    let path = flow_links_path(shared_dir, day, key);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut file = OpenOptions::new().create(true).append(true).open(&path).unwrap();
    let line = FlowLinkLine { t: at.unix() * 1_000, event };
    serde_json::to_writer(&mut file, &line).unwrap();
    file.write_all(b"\n").unwrap();
    file.flush().unwrap();
}

fn spawn_test_hub_with_symbols(clock: Clock, symbols: Arc<SymbolDirectory>) -> (HubHandle, mpsc::Sender<StreamEvent>) {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| Err(TransportError::refused())));
    let rest = KiwoomRest::new(Arc::new(fake), KiwoomAuth::keyless(None), clock.clone());
    let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
    let (stream, _desired) = KiwoomStream::detached();
    let (event_tx, event_rx) = mpsc::channel(64);
    let hub = MarketHub::spawn(bars, Arc::new(stream), event_rx, clock);
    (hub, event_tx)
}

fn spawn_test_hub(clock: Clock) -> (HubHandle, mpsc::Sender<StreamEvent>) {
    spawn_test_hub_with_symbols(clock, Arc::new(SymbolDirectory::default()))
}

fn stock_tick(code: &str, h: u32, m: u32, s: u32, price_won: u64, qty: u64, side: Option<TradeSide>) -> RealTick {
    RealTick {
        symbol: Symbol::Stock(StockCode::parse(code).unwrap()),
        hhmmss: TimeOfDay::hms(h, m, s).unwrap(),
        price: Price::from_centi(price_won * 100).unwrap(),
        qty: Volume(qty),
        exchange: Some(Exchange::Krx),
        day: None,
        strength_centi: None,
        same_time_ratio_centi: None,
        side,
    }
}

fn next_whale_snapshot(outbox: &Outbox) -> Option<(Vec<crate::api::WhaleEvent>, Vec<crate::api::WhaleStockSummary>, u32)> {
    let mut last = None;
    for msg in outbox.take(false).messages {
        if let ServerMessage::WhaleSnapshot { events, summaries, watched_count } = msg {
            last = Some((events, summaries, watched_count));
        }
    }
    last
}

#[test]
fn observation_day_keeps_previous_day_before_0745_and_switches_at_0745() {
    assert_eq!(whale_observation_day(kst(2026, 12, 3, 0, 0, 0)), KstDate::new(2026, 12, 2).unwrap());
    assert_eq!(whale_observation_day(kst(2026, 12, 3, 7, 44, 59)), KstDate::new(2026, 12, 2).unwrap());
    assert_eq!(whale_observation_day(kst(2026, 12, 3, 7, 45, 0)), KstDate::new(2026, 12, 3).unwrap());
    assert_eq!(whale_observation_day(kst(2026, 12, 3, 15, 30, 0)), KstDate::new(2026, 12, 3).unwrap());
}

#[tokio::test]
async fn restores_multi_key_collector_logs_on_start_and_tails_incrementally_with_handover_dedup() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let start_time = kst(2026, 12, 3, 9, 5, 0);
    let day_str = "20261203";

    let mut w1 = WhaleLogWriter::open(&whale_log_path(&shared_dir, day_str, "k1")).unwrap();
    let mut w2 = WhaleLogWriter::open(&whale_log_path(&shared_dir, day_str, "k2")).unwrap();
    w1.append_one(&log_record(1, kst(2026, 12, 3, 9, 1, 0).unix() * 1_000, 32_460, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
    w2.append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 30).unix() * 1_000, 32_430, "000660", WhaleLogSide::Sell, 200_000, 200)).unwrap();

    let clock = Clock::frozen(start_time);
    let (hub, _event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir.clone()));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;

    let (events, summaries, _) = next_whale_snapshot(&outbox).expect("initial WhaleSnapshot");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].symbol.0, "005930");
    assert_eq!(events[1].symbol.0, "000660");
    assert_eq!(summaries.len(), 2);

    w1.append_one(&log_record(2, kst(2026, 12, 3, 9, 5, 1).unix() * 1_000, 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
    w2.append_one(&log_record(2, kst(2026, 12, 3, 9, 5, 2).unix() * 1_000, 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();

    let mut received_ticks = Vec::new();
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        for msg in outbox.take(false).messages {
            if let ServerMessage::WhaleTick { event, .. } = msg {
                received_ticks.push(event);
            }
        }
        if !received_ticks.is_empty() {
            break;
        }
    }
    assert_eq!(received_ticks.len(), 1);
    assert_eq!(received_ticks[0].symbol.0, "035420");
    assert_eq!(received_ticks[0].side, WhaleSide::Buy);

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[tokio::test]
async fn local_fallback_persists_signed_trades_restores_after_restart_and_promotes_to_collector() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let t0 = kst(2026, 12, 3, 9, 10, 0);
    let clock = Clock::frozen(t0);

    {
        let (hub, event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

        event_tx.send(StreamEvent::Tick { tick: stock_tick("005930", 9, 10, 0, 75_000, 1_000, None), received_at: t0 }).await.unwrap();
        event_tx.send(StreamEvent::Tick { tick: stock_tick("005930", 9, 10, 0, 75_000, 1_000, Some(TradeSide::Buy)), received_at: t0 }).await.unwrap();
        hub.ping().await;

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    let local_path = local_whale_log_path(&local_dir, "20261203");
    let persisted = read_whale_log_file(&local_path).unwrap();
    assert_eq!(persisted.len(), 1);
    assert_eq!(persisted[0].symbol, "005930");
    assert_eq!(persisted[0].amount_won, 75_000_000);

    let (hub2, _event_tx2) = spawn_test_hub(clock.clone());
    let paths2 = Arc::new(CollectorPathsSlot::new());
    paths2.configure(CollectorPaths::shared_only(shared_dir.clone()));
    let (stop_tx2, stop_rx2) = watch::channel(false);
    let handle2 = start_with_parts(paths2, local_dir.clone(), clock.clone(), hub2.clone(), stop_rx2, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub2.connect(outbox.clone());
    hub2.subscribe_whales(conn);
    hub2.ping().await;
    let (events, summaries, _) = next_whale_snapshot(&outbox).expect("restored local snapshot");
    assert_eq!(events.len(), 1);
    assert_eq!(summaries.len(), 1);

    let mut collector_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
    collector_writer
        .append_batch(&[
            log_record(1, t0.unix() * 1_000, 33_000, "005930", WhaleLogSide::Buy, 75_000, 1_000),
            log_record(2, t0.unix() * 1_000 + 500, 33_001, "000660", WhaleLogSide::Sell, 200_000, 200),
        ])
        .unwrap();

    let mut promoted_snapshot = None;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub2.ping().await;
        if let Some(snap) = next_whale_snapshot(&outbox) {
            promoted_snapshot = Some(snap);
            break;
        }
    }
    let (promoted_events, promoted_summaries, _) = promoted_snapshot.expect("promoted collector snapshot");
    assert_eq!(promoted_events.len(), 2);
    let samsung = promoted_summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
    assert_eq!(samsung.buy_count, 1);
    assert_eq!(samsung.buy_won, 75_000_000);

    let _ = stop_tx2.send(true);
    handle2.finish().await;
}

#[tokio::test]
async fn restart_after_midday_promotion_merges_pre_promotion_local_and_collector_logs() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let day = "20261203";

    let mut local_writer = WhaleLogWriter::open(&local_whale_log_path(&local_dir, day)).unwrap();
    local_writer
        .append_batch(&[
            log_record(1, kst(2026, 12, 3, 9, 5, 0).unix() * 1_000, 32_700, "005930", WhaleLogSide::Buy, 75_000, 1_000),
            log_record(2, kst(2026, 12, 3, 9, 15, 0).unix() * 1_000, 33_300, "000660", WhaleLogSide::Sell, 200_000, 200),
        ])
        .unwrap();
    let mut collector_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, day, "k1")).unwrap();
    collector_writer
        .append_batch(&[
            log_record(1, kst(2026, 12, 3, 9, 15, 1).unix() * 1_000, 33_300, "000660", WhaleLogSide::Sell, 200_000, 200),
            log_record(2, kst(2026, 12, 3, 9, 20, 0).unix() * 1_000, 33_600, "035420", WhaleLogSide::Buy, 250_000, 100),
        ])
        .unwrap();

    let clock = Clock::frozen(kst(2026, 12, 3, 9, 30, 0));
    let (hub, _event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir, clock, hub.clone(), stop_rx, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;

    let (events, summaries, _) = next_whale_snapshot(&outbox).expect("merged restart snapshot");
    assert_eq!(events.len(), 3);
    let symbols: Vec<&str> = events.iter().map(|e| e.symbol.0.as_str()).collect();
    assert_eq!(symbols, vec!["035420", "000660", "005930"]);
    assert_eq!(summaries.len(), 3);
    let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
    assert_eq!(hynix.sell_count, 1);

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[tokio::test]
async fn quiet_period_with_alive_heartbeats_does_not_demote_collector_while_link_down_or_stale_does() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let day = "20261203";
    let t0 = kst(2026, 12, 3, 15, 20, 0);
    let k1_path = whale_log_path(&shared_dir, day, "k1");
    let mut w1 = WhaleLogWriter::open(&k1_path).unwrap();
    w1.append_one(&log_record(1, t0.unix() * 1_000, 55_200, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
    append_link_line(&shared_dir, day, "k1", t0, FlowLinkEvent::Start);
    append_link_line(&shared_dir, day, "k1", t0, FlowLinkEvent::Live);

    let clock = Clock::frozen(t0);
    let (hub, event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir.clone()));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_options(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(15), Duration::from_secs(90)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let _ = outbox.take(false);

    for step in 1..=10 {
        clock.jump(30);
        let at = clock.now();
        append_link_line(&shared_dir, day, "k1", at, FlowLinkEvent::Alive);
        tokio::time::sleep(Duration::from_millis(25)).await;
        hub.ping().await;
        assert!(next_whale_snapshot(&outbox).is_none(), "quiet closing auction step {step} must not demote");
    }

    let down_at = clock.now();
    append_link_line(&shared_dir, day, "k1", down_at, FlowLinkEvent::Down);
    let mut demoted = false;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if next_whale_snapshot(&outbox).is_some() {
            demoted = true;
            break;
        }
    }
    assert!(demoted);

    event_tx
        .send(StreamEvent::Tick { tick: stock_tick("000660", 15, 25, 0, 200_000, 200, Some(TradeSide::Sell)), received_at: down_at })
        .await
        .unwrap();
    hub.ping().await;
    let msgs = outbox.take(false).messages;
    assert!(msgs.iter().any(|m| matches!(m, ServerMessage::WhaleTick { event, .. } if event.symbol.0 == "000660")));

    let live_at = down_at.plus_secs(2);
    clock.jump(2);
    w1.append_one(&log_record(2, live_at.unix() * 1_000, 55_502, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
    let mut tailed_while_down = false;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if outbox.take(false).messages.iter().any(|m| matches!(m, ServerMessage::WhaleTick { event, .. } if event.symbol.0 == "035420")) {
            tailed_while_down = true;
            break;
        }
    }
    assert!(tailed_while_down);
    append_link_line(&shared_dir, day, "k1", live_at, FlowLinkEvent::Live);
    let mut repromoted = None;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if let Some(snap) = next_whale_snapshot(&outbox) {
            repromoted = Some(snap);
            break;
        }
    }
    let (events, summaries, _) = repromoted.expect("repromoted snapshot");
    assert_eq!(events.len(), 3);
    assert_eq!(summaries.len(), 3);

    clock.jump(95);
    let mut stale_demoted = false;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if next_whale_snapshot(&outbox).is_some() {
            stale_demoted = true;
            break;
        }
    }
    assert!(stale_demoted);

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[test]
fn rollover_persists_new_day_local_records_queued_before_reset_and_skips_old_day() {
    let tmp = tempfile::tempdir().unwrap();
    let local_dir = tmp.path().join("local");
    let d1 = KstDate::new(2026, 12, 2).unwrap();
    let d2 = KstDate::new(2026, 12, 3).unwrap();
    let mut state = WhaleSourceState::new(None, local_dir.clone(), d1);

    let rolled = state.rollover(d2, None);
    assert!(rolled);
    state.append_local(vec![
        (d1, log_record(1, kst(2026, 12, 3, 7, 44, 59).unix() * 1_000, 27_899, "005930", WhaleLogSide::Buy, 75_000, 1_000)),
        (d2, log_record(2, kst(2026, 12, 3, 7, 45, 0).unix() * 1_000, 27_900, "000660", WhaleLogSide::Sell, 200_000, 200)),
    ]);
    state.finish();

    let d1_records = read_whale_log_file(&local_whale_log_path(&local_dir, "20261202")).unwrap();
    let d2_records = read_whale_log_file(&local_whale_log_path(&local_dir, "20261203")).unwrap();
    assert!(d1_records.is_empty());
    assert_eq!(d2_records.len(), 1);
    assert_eq!(d2_records[0].symbol, "000660");
    assert_eq!(d2_records[0].amount_won, 40_000_000);
}

#[tokio::test]
async fn rollover_tick_persists_d2_local_trade_without_losing_it() {
    let tmp = tempfile::tempdir().unwrap();
    let local_dir = tmp.path().join("local");
    let t_before = kst(2026, 12, 3, 7, 44, 59);
    let clock = Clock::frozen(t_before);
    let (hub, event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

    clock.jump(906);
    let t_after = clock.now();
    event_tx
        .send(StreamEvent::Tick { tick: stock_tick("000660", 8, 0, 5, 200_000, 200, Some(TradeSide::Sell)), received_at: t_after })
        .await
        .unwrap();
    hub.ping().await;

    let mut persisted = Vec::new();
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        persisted = read_whale_log_file(&local_whale_log_path(&local_dir, "20261203")).unwrap();
        if !persisted.is_empty() {
            break;
        }
    }
    assert_eq!(persisted.len(), 1);
    assert_eq!(persisted[0].symbol, "000660");

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[tokio::test]
async fn double_rollover_and_stale_day_batch_do_not_duplicate_or_pollute_new_day() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let mut day2_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
    day2_writer
        .append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 5).unix() * 1_000, 32_405, "000660", WhaleLogSide::Sell, 200_000, 200))
        .unwrap();

    let clock = Clock::frozen(kst(2026, 12, 3, 7, 44, 59));
    let (hub, _event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(15)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let _ = outbox.take(false);

    clock.jump(1);
    let mut rolled_day2 = None;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if let Some(snap) = next_whale_snapshot(&outbox)
            && !snap.0.is_empty()
        {
            rolled_day2 = Some(snap);
            break;
        }
    }
    assert_eq!(rolled_day2.expect("tick rollover loaded day2").0.len(), 1);

    hub.daily_reset();
    hub.apply_collector_whales(
        KstDate::new(2026, 12, 2).unwrap(),
        vec![KeyedWhaleRecord {
            key: "k1".to_owned(),
            generation: 0,
            record: log_record(99, kst(2026, 12, 2, 15, 0, 0).unix() * 1_000, 54_000, "005930", WhaleLogSide::Buy, 75_000, 1_000),
        }],
        true,
        true,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    hub.ping().await;

    let check_outbox = Outbox::new();
    let check_conn = hub.connect(check_outbox.clone());
    hub.subscribe_whales(check_conn);
    hub.ping().await;
    let (events, summaries, _) = next_whale_snapshot(&check_outbox).expect("day2 snapshot");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].symbol.0, "000660");
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].sell_count, 1);

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[tokio::test]
async fn watched_count_excludes_indices_reports_premarket_collector_and_updates_on_directory_load() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let clock = Clock::frozen(kst(2026, 12, 3, 8, 30, 0));
    let symbols = Arc::new(SymbolDirectory::default());
    let (hub, _event_tx) = spawn_test_hub_with_symbols(clock.clone(), symbols.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir, clock, hub.clone(), stop_rx, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let (_, _, before_count) = next_whale_snapshot(&outbox).expect("initial snapshot");
    assert_eq!(before_count, 0);

    symbols.replace(Directory::build(vec![
        SymbolInfo { symbol: Symbol::Stock(StockCode::parse("005930").unwrap()), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
        SymbolInfo { symbol: Symbol::Stock(StockCode::parse("000660").unwrap()), name: "SK하이닉스".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
    ]));

    let mut after_count = None;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        hub.ping().await;
        if let Some((_, _, count)) = next_whale_snapshot(&outbox) {
            after_count = Some(count);
            break;
        }
    }
    assert_eq!(after_count, Some(2));

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[tokio::test]
async fn local_mode_watched_count_excludes_market_indices_and_pushes_snapshot_on_delayed_directory_load() {
    let clock = Clock::frozen(kst(2026, 12, 3, 9, 5, 0));
    let symbols = Arc::new(SymbolDirectory::default());
    let (hub, _event_tx) = spawn_test_hub_with_symbols(clock, symbols.clone());

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    let s1 = Symbol::Stock(StockCode::parse("005930").unwrap());
    let s2 = Symbol::Stock(StockCode::parse("000660").unwrap());
    hub.watch(conn, vec![Symbol::Index(IndexCode::KOSPI), Symbol::Index(IndexCode::KOSDAQ), s1, s2], Venue::Combined);
    hub.subscribe_whales(conn);
    hub.ping().await;
    let (_, _, initial_count) = next_whale_snapshot(&outbox).expect("initial local snapshot");
    assert_eq!(initial_count, 0);

    symbols.replace(Directory::build(vec![
        SymbolInfo { symbol: Symbol::Index(IndexCode::KOSPI), name: "코스피".into(), kind: SymbolKind::Index, market: Market::Kospi, nxt_enabled: false },
        SymbolInfo { symbol: Symbol::Index(IndexCode::KOSDAQ), name: "코스닥".into(), kind: SymbolKind::Index, market: Market::Kosdaq, nxt_enabled: false },
        SymbolInfo { symbol: s1, name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
        SymbolInfo { symbol: s2, name: "SK하이닉스".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
    ]));

    let mut updated_count = None;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        hub.ping().await;
        if let Some((_, _, count)) = next_whale_snapshot(&outbox) {
            updated_count = Some(count);
            break;
        }
    }
    assert_eq!(updated_count, Some(2));
}

#[tokio::test]
async fn whale_burst_overflows_to_snapshot_without_closing_slow_client_connection() {
    let clock = Clock::frozen(kst(2026, 12, 3, 9, 10, 0));
    let (hub, event_tx) = spawn_test_hub(clock.clone());
    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let _ = outbox.take(false);

    for i in 0..(WHALE_PENDING_CAPACITY + 25) {
        let at = clock.now().plus_secs(i as i64 % 30);
        event_tx
            .send(StreamEvent::Tick {
                tick: stock_tick("005930", 9, 10, (i % 30) as u32, 75_000, 1_000 + i as u64, Some(TradeSide::Buy)),
                received_at: at,
            })
            .await
            .unwrap();
    }
    hub.ping().await;
    let batch = outbox.take(false);
    assert!(!batch.closed);
    assert!(batch.messages.iter().any(|m| matches!(m, ServerMessage::WhaleSnapshot { .. })));
}

#[tokio::test]
async fn rolls_over_at_0745_clears_board_broadcasts_empty_snapshot_and_prunes_old_local_files() {
    let tmp = tempfile::tempdir().unwrap();
    let local_dir = tmp.path().join("local");
    fs::create_dir_all(&local_dir).unwrap();
    for day in [20261124, 20261125, 20261126, 20261127, 20261128, 20261129, 20261130, 20261201, 20261202] {
        fs::write(local_whale_log_path(&local_dir, &day.to_string()), b"").unwrap();
    }
    let mut prev_writer = WhaleLogWriter::open(&local_whale_log_path(&local_dir, "20261202")).unwrap();
    prev_writer
        .append_one(&log_record(1, kst(2026, 12, 2, 14, 0, 0).unix() * 1_000, 50_400, "005930", WhaleLogSide::Buy, 75_000, 1_000))
        .unwrap();

    let before_rollover = kst(2026, 12, 3, 7, 44, 59);
    let clock = Clock::frozen(before_rollover);
    let (hub, _event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let (events, summaries, _) = next_whale_snapshot(&outbox).expect("pre-0745 snapshot from previous day");
    assert_eq!(events.len(), 1);
    assert_eq!(summaries.len(), 1);

    clock.jump(1);
    let mut cleared_snapshot = None;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if let Some(snap) = next_whale_snapshot(&outbox) {
            cleared_snapshot = Some(snap);
            break;
        }
    }
    let (after_events, after_summaries, _) = cleared_snapshot.expect("empty snapshot after 07:45 rollover");
    assert!(after_events.is_empty());
    assert!(after_summaries.is_empty());

    let _ = stop_tx.send(true);
    handle.finish().await;

    let mut remaining: Vec<String> = fs::read_dir(&local_dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    remaining.sort();
    assert_eq!(
        remaining,
        [
            "20261127.jsonl",
            "20261128.jsonl",
            "20261129.jsonl",
            "20261130.jsonl",
            "20261201.jsonl",
            "20261202.jsonl",
        ]
    );
}

#[tokio::test]
async fn daily_reset_switches_collector_tailer_to_new_observation_day() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");

    let mut day1_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261202", "k1")).unwrap();
    day1_writer
        .append_one(&log_record(1, kst(2026, 12, 2, 14, 0, 0).unix() * 1_000, 50_400, "005930", WhaleLogSide::Buy, 75_000, 1_000))
        .unwrap();

    let clock = Clock::frozen(kst(2026, 12, 3, 7, 44, 59));
    let (hub, _event_tx) = spawn_test_hub(clock.clone());
    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(shared_dir.clone()));
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    hub.subscribe_whales(conn);
    hub.ping().await;
    let (events, _, _) = next_whale_snapshot(&outbox).expect("day 1 snapshot");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].symbol.0, "005930");

    clock.jump(1);
    hub.daily_reset();
    hub.ping().await;
    let (cleared_events, cleared_summaries, _) = next_whale_snapshot(&outbox).expect("empty snapshot after daily_reset");
    assert!(cleared_events.is_empty());
    assert!(cleared_summaries.is_empty());

    let mut day2_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
    day2_writer
        .append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 5).unix() * 1_000, 32_405, "000660", WhaleLogSide::Sell, 200_000, 200))
        .unwrap();

    let mut day2_snapshot = None;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(15)).await;
        hub.ping().await;
        if let Some(snap) = next_whale_snapshot(&outbox)
            && !snap.0.is_empty()
        {
            day2_snapshot = Some(snap);
            break;
        }
    }
    let (day2_events, _, _) = day2_snapshot.expect("day 2 collector snapshot");
    assert_eq!(day2_events.len(), 1);
    assert_eq!(day2_events[0].symbol.0, "000660");

    let _ = stop_tx.send(true);
    handle.finish().await;
}

#[test]
fn delayed_flush_while_links_are_down_does_not_repromote_or_flap_state() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let local_dir = tmp.path().join("local");
    let day = KstDate::new(2026, 12, 3).unwrap();
    let day_str = "20261203";
    let t0 = kst(2026, 12, 3, 10, 0, 0);

    let mut w1 = WhaleLogWriter::open(&whale_log_path(&shared_dir, day_str, "k1")).unwrap();
    w1.append_one(&log_record(1, t0.unix() * 1_000, 36_000, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
    append_link_line(&shared_dir, day_str, "k1", t0, FlowLinkEvent::Start);
    append_link_line(&shared_dir, day_str, "k1", t0, FlowLinkEvent::Live);

    let mut state = WhaleSourceState::new(Some(shared_dir.clone()), local_dir.clone(), day);
    let restored = state.initial_restore(t0);
    assert!(restored.collector_active);
    assert!(state.is_collector_active());

    let down_at = t0.plus_secs(5);
    append_link_line(&shared_dir, day_str, "k1", down_at, FlowLinkEvent::Down);
    assert!(matches!(state.poll_collector(Some(&shared_dir), down_at), CollectorPollOutcome::Demoted));
    assert!(!state.is_collector_active());

    w1.append_one(&log_record(2, down_at.unix() * 1_000, 36_005, "000660", WhaleLogSide::Sell, 200_000, 200)).unwrap();
    let delayed_outcome = state.poll_collector(Some(&shared_dir), down_at.plus_secs(1));
    match delayed_outcome {
        CollectorPollOutcome::Batch { poll, collector_active } => {
            assert_eq!(poll.records.len(), 1);
            assert!(!collector_active);
        }
        _ => panic!("expected inactive Batch for delayed flush"),
    }
    assert!(!state.is_collector_active());
    assert!(matches!(state.poll_collector(Some(&shared_dir), down_at.plus_secs(2)), CollectorPollOutcome::Idle));
}
