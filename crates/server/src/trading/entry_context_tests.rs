use std::num::NonZeroU64;
use std::path::Path;

use axum::http::StatusCode;
use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use serde_json::json;

use super::entry_context::{Entry, EntryContextStore, Measured, entry_contexts, first_buys, measure};
use super::entry_intraday_tests::NoMinutes;
use super::history::StoredExecutions;
use super::tests::{get, history_fixture_with, kt00007_row};
use crate::api::{self, EntryContextState, Market, OrderSide, TradingExecution, TradingExecutionDay, Venue};
use crate::db::AppDb;
use crate::kiwoom::rest::testing::ok;
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::screener::memory::Edition;
use crate::screener::store::{DayBar, Store, Write};

const SHARES: u64 = 1_000_000;

pub(super) fn weekdays_ending(last: KstDate, count: usize) -> Vec<KstDate> {
    let mut days: Vec<KstDate> = std::iter::successors(Some(last), |d| Some(d.add_days(-1))).filter(|d| !matches!(d.weekday(), domain::Weekday::Sat | domain::Weekday::Sun)).take(count).collect();
    days.reverse();
    days
}

#[derive(Clone, Copy)]
pub(super) struct Won {
    open: u64,
    high: u64,
    low: u64,
    close: u64,
    volume: u64,
    traded_million: u64,
}

pub(super) fn rising(base: u64, step: u64, i: usize) -> Won {
    let close = base + step * i as u64;
    Won { open: close - step / 2, high: close + 2 * step, low: close - 3 * step, close, volume: 1_000 + i as u64, traded_million: 100 + i as u64 }
}

fn price(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

pub(super) fn fill_store(store: &Store, code: &str, days: &[KstDate], bars: &[Won]) {
    let code = StockCode::parse(code).unwrap();
    store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(SHARES) }]).unwrap();
    let rows: Vec<DayBar> = days
        .iter()
        .zip(bars)
        .map(|(&day, b)| DayBar { day, ohlcv: Ohlcv::try_new(price(b.open), price(b.high), price(b.low), price(b.close), Volume(b.volume)).unwrap(), traded: MillionWon(b.traded_million) })
        .collect();
    store.write(&[Write::Extend { code, bars: rows, reached_origin: true }]).unwrap();
    store.extend_calendar(days).unwrap();
    let index: Vec<(KstDate, u64)> = days.iter().enumerate().map(|(i, &d)| (d, 250_000 + 100 * i as u64)).collect();
    store.write_index_days("001", &index).unwrap();
    store.set_last_day(*days.last().unwrap()).unwrap();
}

pub(super) fn screener(dir: &Path, code: &str, days: &[KstDate], bars: &[Won]) -> Store {
    let store = Store::open(&dir.join("screener.duckdb")).unwrap();
    fill_store(&store, code, days, bars);
    store
}

pub(super) fn edition_of(code: &str, days: &[KstDate], bars: &[Won]) -> (tempfile::TempDir, Edition) {
    let dir = tempfile::tempdir().unwrap();
    let store = screener(dir.path(), code, days, bars);
    let edition = Edition::load(&store).unwrap();
    (dir, edition)
}

fn entry(day: KstDate, price: u64, venue: Venue) -> Entry {
    Entry { day, order_no: "0001".into(), code: "300000".into(), name: "가상".into(), time: "09:30:00".into(), price, venue }
}

pub(super) fn rising_edition(count: usize) -> (tempfile::TempDir, Edition, Vec<KstDate>) {
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), count);
    let bars: Vec<Won> = (0..count).map(|i| rising(10_000, 10, i)).collect();
    let (dir, edition) = edition_of("300000", &days, &bars);
    (dir, edition, days)
}

fn mean(values: impl Iterator<Item = f64>) -> f64 {
    let all: Vec<f64> = values.collect();
    all.iter().sum::<f64>() / all.len() as f64
}

#[test]
fn daily_values_come_from_bars_before_the_entry_and_the_entry_price() {
    let (_dir, edition, days) = rising_edition(151);
    let close = |i: usize| (10_000 + 10 * i) as f64;
    let measured = measure(&edition, &entry(days[150], 11_500, Venue::Krx));
    let daily = &measured.daily;
    assert_eq!(daily.state, EntryContextState::Measured);
    assert_eq!(daily.prev_close, Some(11_490.0));
    assert_eq!(daily.prev_open, Some(11_485.0));
    assert_eq!(daily.day_open, Some(11_495.0), "그날 시가는 진입 전에 정해진 값이다");
    assert_eq!(daily.recent_closes, vec![11_460.0, 11_470.0, 11_480.0, 11_490.0]);
    assert_eq!(daily.ma5, Some(11_480.0), "전일까지 4일 종가 + 진입가");
    assert_eq!(daily.ma20, Some(mean((131..150).map(close).chain([11_500.0]))));
    assert_eq!(daily.ma120, Some(mean((31..150).map(close).chain([11_500.0]))));
    assert_eq!(daily.prev_ma20, Some(mean((130..150).map(close))));
    assert_eq!(daily.prev_ma60, Some(mean((90..150).map(close))));
    assert_eq!(daily.prev_ma120, Some(mean((30..150).map(close))));
    assert_eq!((daily.high60d, daily.low60d), (Some(11_510.0), Some(10_870.0)));
    assert_eq!(daily.low5d, Some(11_420.0));
    assert_eq!((daily.high52w, daily.low52w), (Some(11_510.0), Some(9_970.0)), "그날 고가는 쓰지 않는다");
    assert!(daily.vah.is_some() && daily.poc.is_some() && daily.val.is_some());

    let size = &measured.size;
    assert_eq!(size.state, EntryContextState::Measured);
    assert_eq!(size.market_cap_won, Some(11_490.0 * SHARES as f64), "전일 종가 × 지금 상장주식수");
    assert_eq!(size.avg_value_won20d, Some(mean((130..150).map(|i| (100 + i) as f64)) * 1_000_000.0));
    assert_eq!(size.market, Some(Market::Kospi));

    assert_eq!(measured.volume.prev_volume, Some(1_149));
    assert_eq!(measured.volume.avg_volume20d, Some(mean((129..149).map(|i| (1_000 + i) as f64))), "전일 앞 20관측일");

    let market = &measured.market;
    assert_eq!(market.state, EntryContextState::Measured);
    assert_eq!(market.index_code.as_deref(), Some("001"));
    assert_eq!(market.index_prev_close, Some(2_649.0));
    assert_eq!(market.index_ma20, Some(2_639.5));
    assert_eq!((market.index_ma5, market.index_ma5_prev), (Some(2_647.0), Some(2_646.0)));
}

#[test]
fn the_value_area_sits_where_most_of_the_volume_traded() {
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 121);
    let bars: Vec<Won> = (0..121)
        .map(|i| match i {
            0..20 => Won { open: 1_000, high: 1_100, low: 900, close: 1_000, volume: 10, traded_million: 1 },
            _ => Won { open: 1_000, high: 1_000, low: 1_000, close: 1_000, volume: 1_000, traded_million: 1 },
        })
        .collect();
    let (_dir, edition) = edition_of("300000", &days, &bars);
    let daily = measure(&edition, &entry(days[120], 1_000, Venue::Krx)).daily;
    assert_eq!((daily.val, daily.poc, daily.vah), (Some(1_000.0), Some(1_002.5), Some(1_005.0)), "120관측일을 40칸으로 나눈 한 칸(5원)에 거래량 70%가 몰렸다");
}

#[test]
fn a_young_listing_reports_insufficient_history_with_the_values_it_has() {
    let (_dir, edition, days) = rising_edition(31);
    let measured = measure(&edition, &entry(days[30], 10_300, Venue::Krx));
    assert_eq!(measured.daily.state, EntryContextState::InsufficientHistory);
    assert!(measured.daily.ma20.is_some());
    assert_eq!((measured.daily.ma60, measured.daily.ma120, measured.daily.vah), (None, None, None));
    assert_eq!(measured.size.state, EntryContextState::Measured);
    assert_eq!(measured.volume.state, EntryContextState::Measured);
}

#[test]
fn a_fill_outside_the_adjusted_daily_range_is_held_as_a_price_basis_mismatch() {
    let (_dir, edition, days) = rising_edition(151);
    let split_before = measure(&edition, &entry(days[150], 57_500, Venue::Krx));
    assert_eq!(split_before.daily.state, EntryContextState::PriceBasisMismatch);
    let krx_outside = measure(&edition, &entry(days[150], 11_530, Venue::Krx));
    assert_eq!(krx_outside.daily.state, EntryContextState::PriceBasisMismatch, "KRX 체결은 그날 KRX 일봉 고저 안이어야 한다");
    let nxt_after_hours = measure(&edition, &entry(days[150], 11_530, Venue::Nxt));
    assert_eq!(nxt_after_hours.daily.state, EntryContextState::Measured, "NXT 체결은 KRX 고저 밖일 수 있어 가격제한폭으로만 본다");
    let not_yet_stored = measure(&edition, &entry(days[150].add_days(3), 11_600, Venue::Krx));
    assert_eq!(not_yet_stored.daily.state, EntryContextState::Measured, "그날 일봉이 아직 없으면 가격제한폭으로 본다");
    assert_eq!(not_yet_stored.daily.prev_close, Some(11_500.0));
}

#[test]
fn a_symbol_outside_the_screener_is_not_collected_on_every_axis() {
    let (_dir, edition, days) = rising_edition(151);
    let measured = measure(&edition, &Entry { code: "999999".into(), ..entry(days[150], 11_500, Venue::Krx) });
    let states = [measured.daily.state, measured.size.state, measured.volume.state, measured.market.state];
    assert_eq!(states, [EntryContextState::SymbolNotCollected; 4]);
}

pub(super) fn fill(order_no: &str, code: &str, side: OrderSide, price: u64, time: &str) -> TradingExecution {
    TradingExecution { order_no: order_no.into(), code: code.into(), name: "가상".into(), side, quantity: 1, price, time: time.into(), venue: Venue::Krx }
}

#[test]
fn each_buy_order_enters_once_at_its_earliest_fill() {
    let day = KstDate::new(2026, 11, 5).unwrap();
    let days = vec![TradingExecutionDay {
        day: api::KstDate(day),
        executions: vec![
            fill("0001", "300000", OrderSide::Buy, 1_010, "09:31:00"),
            fill("0001", "300000", OrderSide::Buy, 1_000, "09:30:00"),
            fill("0002", "300000", OrderSide::Sell, 1_100, "10:00:00"),
            fill("0003", "300001", OrderSide::Buy, 2_000, "11:00:00"),
        ],
    }];
    let entries = first_buys(&days);
    assert_eq!(entries.iter().map(|e| (e.order_no.as_str(), e.price, e.time.as_str())).collect::<Vec<_>>(), vec![("0001", 1_000, "09:30:00"), ("0003", 2_000, "11:00:00")]);
}

pub(super) fn executions(day: KstDate, price: u64) -> StoredExecutions {
    StoredExecutions {
        account_ref: "acct".into(),
        from: day,
        to: day,
        days: vec![TradingExecutionDay { day: api::KstDate(day), executions: vec![fill("0001", "300000", OrderSide::Buy, price, "09:30:00")] }],
    }
}

pub(super) async fn stored_rows(db: &AppDb) -> Vec<(String, String)> {
    sqlx::query_as("SELECT day, context_json FROM trading_entry_contexts ORDER BY day").fetch_all(db.read()).await.unwrap()
}

#[tokio::test]
async fn closed_days_are_kept_and_reused_until_the_daily_history_changes() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = EntryContextStore::new(db.clone());
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let today = day.add_days(3);

    let first = entry_contexts(&store, &edition, &NoMinutes, executions(day, 11_500), today).await.unwrap();
    assert_eq!(first.items[0].daily.ma5, Some(11_480.0));
    let rows = stored_rows(&db).await;
    assert_eq!(rows.len(), 1, "닫힌 날은 한 번 계산해 저장한다");

    let mut kept: Measured = serde_json::from_str(&rows[0].1).unwrap();
    kept.daily.ma5 = Some(1.0);
    let mut tx = db.begin_write().await.unwrap();
    sqlx::query("UPDATE trading_entry_contexts SET context_json = ?").bind(serde_json::to_string(&kept).unwrap()).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    let reused = entry_contexts(&store, &edition, &NoMinutes, executions(day, 11_500), today).await.unwrap();
    assert_eq!(reused.items[0].daily.ma5, Some(1.0), "저장한 값을 다시 계산하지 않고 읽는다");

    let adjusted: Vec<Won> = (0..151).map(|i| rising(5_000, 5, i)).collect();
    let (_adir, refetched) = edition_of("300000", &days, &adjusted);
    let recomputed = entry_contexts(&store, &refetched, &NoMinutes, executions(day, 5_750), today).await.unwrap();
    assert_eq!(recomputed.items[0].daily.prev_close, Some(5_745.0), "수정주가로 다시 받은 종목은 새로 계산한다");
    let rewritten: Measured = serde_json::from_str(&stored_rows(&db).await[0].1).unwrap();
    assert_eq!(rewritten.daily.prev_close, Some(5_745.0));
}

#[tokio::test]
async fn the_open_day_is_measured_but_not_kept() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = EntryContextStore::new(db.clone());
    let (_edir, edition, days) = rising_edition(151);
    let today = days[150];
    let result = entry_contexts(&store, &edition, &NoMinutes, executions(today, 11_500), today).await.unwrap();
    assert_eq!(result.items.len(), 1);
    assert!(stored_rows(&db).await.is_empty(), "장이 닫히지 않은 날은 저장하지 않는다");
}

#[tokio::test]
async fn the_route_answers_from_stored_executions_and_checks_the_range() {
    let today = KstDate::new(2026, 11, 9).unwrap();
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 150);
    let bars: Vec<Won> = (0..150).map(|i| rising(190_000, 100, i)).collect();
    let dir = tempfile::tempdir().unwrap();
    let store = screener(dir.path(), "000660", &days, &bars);
    let (app, state, _fake, _dir) = history_fixture_with(today, dir, store, move |ord_dt, _| match ord_dt {
        "20261105" => ok(
            json!({"acnt_ord_cntr_prps_dtl": [
                kt00007_row("0020001", "000660", "SK하이닉스", "buy", 5, 204_700, "10:15:00"),
                kt00007_row("0020001", "000660", "SK하이닉스", "buy", 5, 204_600, "10:14:00"),
                kt00007_row("0020002", "000660", "SK하이닉스", "sell", 10, 206_000, "13:00:00"),
            ], "return_code": 0, "return_msg": "정상"}),
            None,
        ),
        _ => ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None),
    })
    .await;

    let (status, empty) = get(&app, "/api/trading/executions/context?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{empty}");
    assert_eq!(empty["items"], json!([]), "체결 이력을 받기 전에는 증권사를 부르지 않고 빈 목록이다");

    let (status, _) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = get(&app, "/api/trading/executions/context?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["from"], "2026-11-02");
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{body}");
    assert_eq!((items[0]["orderNo"].as_str(), items[0]["price"].as_u64(), items[0]["time"].as_str()), (Some("0020001"), Some(204_600), Some("10:14:00")));
    assert_eq!(items[0]["daily"]["state"], "measured", "{body}");
    assert_eq!(items[0]["daily"]["prevClose"], 204_700.0);
    assert_eq!(items[0]["size"]["capBasis"], "current_shares");
    assert_eq!(items[0]["market"]["indexCode"], "001");
    assert_eq!(items[0]["intraday"]["state"], "before_collection", "합성 transport는 분봉을 주지 않는다: {body}");
    assert_eq!(body["pendingDays"], 0);
    assert!(stored_rows(&state.db).await.is_empty(), "증권사 분봉을 받지 못한 진입은 저장하지 않고 다음 요청에 다시 묻는다");

    let (status, _) = get(&app, "/api/trading/executions/context?from=2026-11-09&to=2026-11-02").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(&app, "/api/trading/executions/context?from=2026-11-02").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[test]
fn the_earliest_fill_wins_even_when_time_formats_differ() {
    let day = KstDate::new(2026, 11, 5).unwrap();
    let days = vec![TradingExecutionDay { day: api::KstDate(day), executions: vec![fill("0001", "300000", OrderSide::Buy, 1_000, "093000"), fill("0001", "300000", OrderSide::Buy, 999, "09:29:00")] }];
    assert_eq!(first_buys(&days)[0].price, 999);
}

fn gapped_edition(days: &[KstDate], stock_through: usize, index_through: usize) -> (tempfile::TempDir, Edition) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let code = StockCode::parse("300000").unwrap();
    store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(SHARES) }]).unwrap();
    let rows: Vec<DayBar> = days[..stock_through]
        .iter()
        .enumerate()
        .map(|(i, &day)| {
            let b = rising(10_000, 10, i);
            DayBar { day, ohlcv: Ohlcv::try_new(price(b.open), price(b.high), price(b.low), price(b.close), Volume(b.volume)).unwrap(), traded: MillionWon(b.traded_million) }
        })
        .collect();
    store.write(&[Write::Extend { code, bars: rows, reached_origin: true }]).unwrap();
    store.extend_calendar(days).unwrap();
    let index: Vec<(KstDate, u64)> = days[..index_through].iter().enumerate().map(|(i, &d)| (d, 250_000 + 100 * i as u64)).collect();
    store.write_index_days("001", &index).unwrap();
    store.set_last_day(*days.last().unwrap()).unwrap();
    let edition = Edition::load(&store).unwrap();
    (dir, edition)
}

pub(super) async fn fresh_store() -> (tempfile::TempDir, AppDb, EntryContextStore) {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = EntryContextStore::new(db.clone());
    (dir, db, store)
}

#[tokio::test]
async fn a_missing_index_close_on_the_previous_day_is_not_measured_and_not_kept() {
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 151);
    let (_d1, lagging) = gapped_edition(&days, 151, 149);
    let (_dir, db, store) = fresh_store().await;
    let today = days[150].add_days(3);
    let first = entry_contexts(&store, &lagging, &NoMinutes, executions(days[150], 11_500), today).await.unwrap();
    assert_eq!((first.items[0].market.state, first.items[0].market.index_prev_close), (EntryContextState::InsufficientHistory, None), "지난 날의 지수 종가를 전일 값으로 내지 않는다");
    assert!(stored_rows(&db).await.is_empty());
    let (_d2, complete) = gapped_edition(&days, 151, 151);
    let second = entry_contexts(&store, &complete, &NoMinutes, executions(days[150], 11_500), today).await.unwrap();
    assert_eq!(second.items[0].market.index_prev_close, Some(2_649.0));
}

#[tokio::test]
async fn an_entry_whose_day_bar_has_not_arrived_is_not_kept() {
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 151);
    let (_d1, lagging) = gapped_edition(&days, 150, 151);
    let (_dir, db, store) = fresh_store().await;
    let today = days[150].add_days(3);
    entry_contexts(&store, &lagging, &NoMinutes, executions(days[150], 11_530), today).await.unwrap();
    assert!(stored_rows(&db).await.is_empty(), "그날 일봉이 없으면 시가와 가격 기준 판정이 비어 있어 저장하지 않는다");
    let (_d2, complete) = gapped_edition(&days, 151, 151);
    let second = entry_contexts(&store, &complete, &NoMinutes, executions(days[150], 11_530), today).await.unwrap();
    assert_eq!((second.items[0].daily.state, second.items[0].daily.day_open), (EntryContextState::PriceBasisMismatch, Some(11_495.0)));
}

#[tokio::test]
async fn a_kept_context_is_recomputed_when_the_entry_price_differs() {
    let (_edir, edition, days) = rising_edition(151);
    let (_dir, _db, store) = fresh_store().await;
    let today = days[150].add_days(3);
    entry_contexts(&store, &edition, &NoMinutes, executions(days[150], 11_500), today).await.unwrap();
    let again = entry_contexts(&store, &edition, &NoMinutes, executions(days[150], 11_300), today).await.unwrap();
    assert_eq!(again.items[0].daily.ma5, Some((11_460.0 + 11_470.0 + 11_480.0 + 11_490.0 + 11_300.0) / 5.0));
}

#[tokio::test]
async fn insufficient_history_is_not_kept_so_a_backfill_is_seen() {
    let all = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 151);
    let bars: Vec<Won> = (0..151).map(|i| rising(10_000, 10, i)).collect();
    let (_a, young) = edition_of("300000", &all[120..], &bars[120..]);
    let (_b, full) = edition_of("300000", &all, &bars);
    let (_dir, db, store) = fresh_store().await;
    let today = all[150].add_days(3);
    let first = entry_contexts(&store, &young, &NoMinutes, executions(all[150], 11_500), today).await.unwrap();
    assert_eq!(first.items[0].daily.state, EntryContextState::InsufficientHistory);
    assert!(stored_rows(&db).await.is_empty());
    let second = entry_contexts(&store, &full, &NoMinutes, executions(all[150], 11_500), today).await.unwrap();
    assert_eq!(second.items[0].daily.state, EntryContextState::Measured);
}
