use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use domain::{IndexCode, KstDate, StockCode};
use futures::FutureExt;
use futures::future::BoxFuture;

use super::entry_context::{BROKER_SERIES_PER_REQUEST, entry_contexts};
use super::entry_context_tests::{executions, fill, fresh_store, rising, rising_edition, screener, stored_rows, weekdays_ending};
use super::entry_intraday::{IntradayFeed, Minute, ProgramPoint, Series, index_change_pct, program_at, read_minute_day, up_to_entry, volume_before};
use super::history::StoredExecutions;
use crate::api::{self, EntryContextState, EntrySource, OrderSide, TradingExecutionDay};
use crate::screener::memory::Edition;

pub(super) struct NoMinutes;

impl IntradayFeed for NoMinutes {
    fn collected_minutes<'a>(&'a self, _day: KstDate, _wanted: &'a HashSet<Series>) -> BoxFuture<'a, Result<HashMap<Series, Vec<Minute>>, String>> {
        async { Ok(HashMap::new()) }.boxed()
    }

    fn broker_minutes(&self, _series: Series, _day: KstDate, _from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>> {
        async { Ok(BTreeMap::new()) }.boxed()
    }

    fn program(&self, _code: StockCode, _day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>> {
        async { Ok(None) }.boxed()
    }
}

#[derive(Default)]
struct FakeFeed {
    collected: HashMap<(KstDate, Series), Vec<Minute>>,
    broker: Option<Result<(), String>>,
    broker_days: Vec<KstDate>,
    program: HashMap<KstDate, Vec<ProgramPoint>>,
    broker_calls: Mutex<Vec<(Series, KstDate)>>,
}

impl FakeFeed {
    fn calls(&self) -> Vec<(Series, KstDate)> {
        self.broker_calls.lock().unwrap().clone()
    }
}

impl IntradayFeed for FakeFeed {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>) -> BoxFuture<'a, Result<HashMap<Series, Vec<Minute>>, String>> {
        let found = wanted.iter().filter_map(|s| self.collected.get(&(day, *s)).map(|m| (*s, m.clone()))).collect();
        async move { Ok(found) }.boxed()
    }

    fn broker_minutes(&self, series: Series, day: KstDate, from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>> {
        self.broker_calls.lock().unwrap().push((series, day));
        let reply = match self.broker.clone() {
            Some(Err(reason)) => Err(reason),
            _ => Ok(self.broker_days.iter().copied().filter(|d| *d >= from && *d <= day).map(|d| (d, session(10_000.0, 60, 50.0))).collect()),
        };
        async move { reply }.boxed()
    }

    fn program(&self, _code: StockCode, day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>> {
        let points = self.program.get(&day).cloned();
        async move { Ok(points) }.boxed()
    }
}

fn session(base: f64, count: u16, volume: f64) -> Vec<Minute> {
    (0..count).map(|k| {
        let close = base + f64::from(k);
        Minute { minute: 540 + k, high: close + 2.0, low: close - 3.0, close, volume, value: close * volume }
    }).collect()
}

#[test]
fn values_to_entry_use_regular_session_minutes_before_the_entry_minute() {
    let mut minutes = vec![Minute { minute: 500, high: 99_999.0, low: 1.0, close: 50.0, volume: 7.0, value: 350.0 }];
    minutes.extend(session(100.0, 10, 10.0));
    let to_entry = up_to_entry(&minutes, 543, 101.5);
    assert_eq!((to_entry.high, to_entry.low), (104.0, 97.0), "540~542분 봉과 진입가만 본다");
    assert_eq!(to_entry.volume, 30.0);
    assert_eq!(to_entry.vwap, Some(101.0));
    assert_eq!(up_to_entry(&minutes, 540, 101.5).vwap, None, "09:00 첫 분 진입은 VWAP가 없다");
    assert_eq!(volume_before(&minutes, 545), 50.0);
    assert_eq!(index_change_pct(&session(2_002.0, 5, 0.0), 541, 1_001.0), Some(100.0));
    assert_eq!(index_change_pct(&session(2_000.0, 5, 0.0), 540, 1_000.0), None);
}

#[test]
fn program_windows_split_the_cumulative_net_before_the_entry() {
    let at = |secs: u32, net: f64| ProgramPoint { secs, net_won: net };
    let points = vec![at(32_400, 1.0), at(34_000, 5.0), at(35_000, 8.0), at(35_500, 12.0), at(36_500, 30.0)];
    let program = program_at(&points, 36_000);
    assert_eq!(program.to_entry, 12.0);
    assert_eq!(program.last_window, 4.0, "진입 전 10분(35,400~36,000초)");
    assert_eq!(program.previous_window, 7.0, "그 앞 30분(33,600~35,400초)");
    assert_eq!(program.day, Some(30.0));
}

#[test]
fn the_collected_minute_feed_keeps_combined_stock_and_index_bars_and_merges_split_files() {
    let dir = tempfile::tempdir().unwrap();
    let day = KstDate::new(2026, 11, 5).unwrap();
    let folder = dir.path().join("minute").join("20261105");
    std::fs::create_dir_all(&folder).unwrap();
    let line = |symbol: &str, instrument: &str, venue: Option<&str>, minute: u16, close: f64, volume: i64| {
        let venue = venue.map_or(String::new(), |v| format!(",\"venue\":\"{v}\""));
        format!("{{\"symbol\":\"{symbol}\",\"instrument\":\"{instrument}\"{venue},\"minute\":{minute},\"open\":{close},\"high\":{close},\"low\":{close},\"close\":{close},\"volume\":{volume},\"value\":{},\"trades\":1,\"firstSec\":{},\"lastSec\":{}}}", close as i64 * volume, u32::from(minute) * 60, u32::from(minute) * 60 + 30)
    };
    let header = "{\"kind\":\"minute\",\"version\":1}";
    std::fs::write(folder.join("k1.jsonl"), [header.to_owned(), line("300000", "stock", Some("combined"), 540, 100.0, 5), line("300000", "stock", Some("combined"), 540, 101.0, 8), line("300000", "stock", Some("krx"), 540, 999.0, 1), line("001", "index", None, 540, 2_500.0, 0), line("999999", "stock", Some("combined"), 540, 5.0, 5)].join("\n")).unwrap();
    std::fs::write(folder.join("k2.jsonl"), [header.to_owned(), line("300000", "stock", Some("combined"), 540, 102.0, 2), line("300000", "stock", Some("combined"), 541, 103.0, 4)].join("\n")).unwrap();
    let stock = Series::Stock(StockCode::parse("300000").unwrap());
    let index = Series::Index(IndexCode::KOSPI);
    let read = read_minute_day(dir.path(), day, &HashSet::from([stock, index])).unwrap();
    let bars = &read[&stock];
    assert_eq!(bars.iter().map(|m| (m.minute, m.volume)).collect::<Vec<_>>(), vec![(540, 10.0), (541, 4.0)], "같은 파일의 뒤 줄이 앞 줄을 대신하고, 파일 사이 같은 분은 합친다");
    assert_eq!(read[&index][0].close, 2_500.0);
    assert_eq!(read.len(), 2);
    assert!(read_minute_day(dir.path(), day.add_days(1), &HashSet::from([stock])).unwrap().is_empty());
}

fn stock() -> Series {
    Series::Stock(StockCode::parse("300000").unwrap())
}

fn kospi() -> Series {
    Series::Index(IndexCode::KOSPI)
}

#[tokio::test]
async fn collected_minutes_and_program_fill_the_intraday_axes_without_the_broker() {
    let (_edir, edition, days) = rising_edition(151);
    let (day, prev) = (days[150], days[149]);
    let mut feed = FakeFeed::default();
    feed.collected.insert((day, stock()), session(11_400.0, 60, 100.0));
    feed.collected.insert((prev, stock()), session(11_300.0, 60, 40.0));
    feed.collected.insert((day, kospi()), session(2_700.0, 60, 0.0));
    feed.program.insert(day, vec![ProgramPoint { secs: 33_000, net_won: 5e8 }, ProgramPoint { secs: 34_100, net_won: 9e8 }, ProgramPoint { secs: 40_000, net_won: 2e9 }]);
    let (_dir, db, store) = fresh_store().await;
    let result = entry_contexts(&store, &edition, &feed, executions(day, 11_500), day.add_days(3)).await.unwrap();
    let item = &result.items[0];
    assert_eq!((item.intraday.state, item.intraday.source), (EntryContextState::Measured, Some(EntrySource::Collected)));
    assert_eq!((item.intraday.high_to_entry, item.intraday.low_to_entry), (Some(11_500.0), Some(11_397.0)), "09:30 진입은 09:00~09:29 분봉과 진입가로 고저를 잰다");
    assert_eq!((item.volume.volume_to_entry, item.volume.prev_volume_to_same_time), (Some(3_000.0), Some(1_200.0)));
    assert_eq!(item.market.index_change_pct_at_entry.map(|v| (v * 100.0).round() / 100.0), Some(3.02), "09:29 지수 2,729 ÷ 전일 2,649");
    assert_eq!((item.flow.state, item.flow.program_net_won_to_entry, item.flow.program_net_won_day), (EntryContextState::Measured, Some(9e8), Some(2e9)));
    assert_eq!(result.pending_days, 0);
    assert!(feed.calls().is_empty());
    assert_eq!(stored_rows(&db).await.len(), 1);
}

fn spread_buys(days: &[KstDate]) -> StoredExecutions {
    StoredExecutions {
        account_ref: "acct".into(),
        from: days[0],
        to: *days.last().unwrap(),
        days: days
            .iter()
            .enumerate()
            .map(|(k, &day)| TradingExecutionDay { day: api::KstDate(day), executions: vec![fill(&format!("{k:04}"), "300000", OrderSide::Buy, 10_000 + 10 * (145 + k as u64), "09:30:00")] })
            .collect(),
    }
}

#[tokio::test]
async fn the_broker_fills_what_was_not_collected_a_few_series_at_a_time() {
    let (_edir, edition, days) = rising_edition(151);
    let feed = FakeFeed { broker_days: days.clone(), ..FakeFeed::default() };
    let (_dir, db, store) = fresh_store().await;
    let today = days[150].add_days(3);
    let first = entry_contexts(&store, &edition, &feed, spread_buys(&days[145..151]), today).await.unwrap();
    assert_eq!(feed.calls().len(), BROKER_SERIES_PER_REQUEST);
    assert_eq!(first.pending_days, 2, "하루에 종목·지수 두 계열이라 여섯 날 가운데 넷만 채운다");
    let sources: Vec<_> = first.items.iter().map(|i| (i.intraday.state, i.intraday.source)).collect();
    assert_eq!(sources[5], (EntryContextState::Measured, Some(EntrySource::BrokerMinute)), "최근 날부터 채운다");
    assert_eq!(sources[0], (EntryContextState::Pending, None));
    assert_eq!(stored_rows(&db).await.len(), 4, "채우지 못한 날은 저장하지 않는다");

    let second = entry_contexts(&store, &edition, &feed, spread_buys(&days[145..151]), today).await.unwrap();
    assert_eq!(second.pending_days, 0);
    assert_eq!(feed.calls().len(), BROKER_SERIES_PER_REQUEST + 4, "저장한 날은 다시 묻지 않는다");
    assert!(second.items.iter().all(|i| i.intraday.source == Some(EntrySource::BrokerMinute)));
    assert_eq!(stored_rows(&db).await.len(), 6);
}

#[tokio::test]
async fn days_past_the_broker_retention_are_not_asked_and_failures_are_not_kept() {
    let (_edir, edition, days) = rising_edition(151);
    let feed = FakeFeed::default();
    let (_dir, db, store) = fresh_store().await;
    let old = entry_contexts(&store, &edition, &feed, executions(days[150], 11_500), days[150].add_days(400)).await.unwrap();
    assert_eq!(old.items[0].intraday.state, EntryContextState::OutOfRetention);
    assert!(feed.calls().is_empty());
    assert_eq!(stored_rows(&db).await.len(), 1);

    let failing = FakeFeed { broker: Some(Err("끊김".into())), ..FakeFeed::default() };
    let (_dir2, db2, store2) = fresh_store().await;
    let failed = entry_contexts(&store2, &edition, &failing, executions(days[150], 11_500), days[150].add_days(3)).await.unwrap();
    assert_eq!(failed.items[0].intraday.state, EntryContextState::BeforeCollection);
    assert!(stored_rows(&db2).await.is_empty(), "증권사 오류로 비운 값은 다음 요청에 다시 묻는다");
}

#[tokio::test]
async fn daily_program_stands_in_when_the_program_was_not_collected() {
    let days = weekdays_ending(KstDate::new(2026, 11, 6).unwrap(), 151);
    let bars: Vec<_> = (0..151).map(|i| rising(10_000, 10, i)).collect();
    let dir = tempfile::tempdir().unwrap();
    let store = screener(dir.path(), "300000", &days, &bars);
    crate::backtest_run::tests::write_micro(&store, dir.path(), &[(days[150], "300000", 0, 5_000_000_000, 0)]);
    let edition = Edition::load(&store).unwrap();
    let (_sdir, _db, contexts) = fresh_store().await;
    let result = entry_contexts(&contexts, &edition, &NoMinutes, executions(days[150], 11_500), days[150].add_days(3)).await.unwrap();
    let flow = &result.items[0].flow;
    assert_eq!((flow.state, flow.source), (EntryContextState::Approximate, Some(EntrySource::Daily)));
    assert_eq!((flow.program_net_won_day, flow.value_won_day), (Some(5e9), Some(250e6)));
    assert_eq!(flow.program_net_won_to_entry, None, "일 단위로는 진입 전 수급을 잴 수 없다");
}

#[tokio::test]
async fn collected_entry_day_minutes_count_even_without_the_previous_day_file() {
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let mut feed = FakeFeed::default();
    feed.collected.insert((day, stock()), session(11_400.0, 60, 100.0));
    feed.collected.insert((day, kospi()), session(2_700.0, 60, 0.0));

    let (_dir, _db, store) = fresh_store().await;
    let today = entry_contexts(&store, &edition, &feed, executions(day, 11_500), day).await.unwrap();
    let item = &today.items[0];
    assert_eq!((item.intraday.state, item.intraday.source, item.volume.volume_to_entry), (EntryContextState::Measured, Some(EntrySource::Collected), Some(3_000.0)));
    assert_eq!(item.volume.intraday_state, EntryContextState::InsufficientHistory);
    assert!(feed.calls().is_empty(), "오늘은 증권사에 묻지 않는다");

    let (_dir2, db2, store2) = fresh_store().await;
    let old = entry_contexts(&store2, &edition, &feed, executions(day, 11_500), day.add_days(400)).await.unwrap();
    assert_eq!((old.items[0].intraday.state, old.items[0].intraday.source), (EntryContextState::Measured, Some(EntrySource::Collected)));
    assert_eq!(stored_rows(&db2).await.len(), 1);

    let backfill = FakeFeed { collected: feed.collected.clone(), broker_days: days.clone(), ..FakeFeed::default() };
    let (_dir3, _db3, store3) = fresh_store().await;
    let filled = entry_contexts(&store3, &edition, &backfill, executions(day, 11_500), day.add_days(3)).await.unwrap();
    assert_eq!(filled.items[0].intraday.source, Some(EntrySource::Collected), "진입일은 수집 분봉을 쓰고 전일만 증권사로 채운다");
    assert_eq!(filled.items[0].volume.prev_volume_to_same_time, Some(1_500.0));
    assert_eq!(backfill.calls(), vec![(stock(), day)]);
}
