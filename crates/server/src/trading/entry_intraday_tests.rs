use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use domain::{IndexCode, KstDate, StockCode};
use futures::FutureExt;
use futures::future::BoxFuture;

use super::entry_context::{BROKER_SERIES_PER_REQUEST, entry_contexts};
use super::entry_context_tests::{executions, fill, fresh_store, rising, rising_edition, screener, stored_rows, weekdays_ending};
use super::entry_intraday::{BookLine, BookRead, CollectedDay, DayValues, IntradayFeed, Minute, MinuteRead, ProgramPoint, Series, index_change_pct, plan_books, program_at, read_minute_day, up_to_entry, volume_before};
use super::history::StoredExecutions;
use crate::api::{self, EntryContextState, EntrySource, OrderSide, TradingExecutionDay};
use crate::screener::memory::Edition;

pub(super) struct NoMinutes;

impl IntradayFeed for NoMinutes {
    fn collected_minutes<'a>(&'a self, _day: KstDate, _wanted: &'a HashSet<Series>, _read: MinuteRead) -> BoxFuture<'a, Result<CollectedDay, String>> {
        async { Ok(CollectedDay::default()) }.boxed()
    }

    fn books<'a>(&'a self, _day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>> {
        async move { Ok(vec![BookRead::DayNotCollected; wanted.len()]) }.boxed()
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
    values: HashMap<KstDate, HashMap<StockCode, Vec<(u16, f64)>>>,
    books: HashMap<StockCode, BookRead>,
    broker_calls: Mutex<Vec<(Series, KstDate)>>,
}

impl FakeFeed {
    fn calls(&self) -> Vec<(Series, KstDate)> {
        self.broker_calls.lock().unwrap().clone()
    }
}

impl IntradayFeed for FakeFeed {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, read: MinuteRead) -> BoxFuture<'a, Result<CollectedDay, String>> {
        let series = wanted.iter().filter_map(|s| self.collected.get(&(day, *s)).map(|m| (*s, m.clone()))).collect();
        let values = self.values.get(&day).filter(|_| read == MinuteRead::WithValues).map(day_values);
        async move { Ok(CollectedDay { series, values }) }.boxed()
    }

    fn books<'a>(&'a self, _day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>> {
        let reads = wanted.iter().map(|(code, _)| self.books.get(code).cloned().unwrap_or(BookRead::DayNotCollected)).collect();
        async move { Ok(reads) }.boxed()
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

fn day_values(minutes: &HashMap<StockCode, Vec<(u16, f64)>>) -> DayValues {
    DayValues::from_minutes(minutes.iter().map(|(code, points)| (*code, points.iter().copied().collect())).collect())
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
    let day_read = read_minute_day(dir.path(), day, &HashSet::from([stock, index]), MinuteRead::WithValues).unwrap();
    let read = &day_read.series;
    let bars = &read[&stock];
    assert_eq!(bars.iter().map(|m| (m.minute, m.volume)).collect::<Vec<_>>(), vec![(540, 10.0), (541, 4.0)], "같은 파일의 뒤 줄이 앞 줄을 대신하고, 파일 사이 같은 분은 합친다");
    assert_eq!(read[&index][0].close, 2_500.0);
    assert_eq!(read.len(), 2);
    let values = day_read.values.unwrap();
    let rank = values.rank(StockCode::parse("999999").unwrap(), 542).unwrap();
    assert_eq!((rank.rank, rank.ranked), (2, 2), "전 종목 거래대금은 통합 거래소만 같은 파일 뒤 줄로, 파일 사이는 더해 센다(300000은 1,012 + 412)");
    let absent = read_minute_day(dir.path(), day.add_days(1), &HashSet::from([stock]), MinuteRead::WithValues).unwrap();
    assert!(absent.series.is_empty() && absent.values.is_none());
    let empty_folder = dir.path().join("minute").join("20261106");
    std::fs::create_dir_all(&empty_folder).unwrap();
    std::fs::write(empty_folder.join("k1.jsonl"), [header.to_owned(), line("001", "index", None, 540, 2_500.0, 0)].join("\n")).unwrap();
    let index_only = read_minute_day(dir.path(), KstDate::new(2026, 11, 6).unwrap(), &HashSet::from([index]), MinuteRead::WithValues).unwrap();
    assert!(index_only.values.is_none(), "종목 분봉이 하나도 없는 날은 순위를 수집 전으로 둔다");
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

#[test]
fn the_value_rank_counts_stocks_that_traded_more_before_the_entry_minute() {
    let code = |c: &str| StockCode::parse(c).unwrap();
    let values = day_values(&HashMap::from([
        (code("300000"), vec![(530, 9e12), (540, 50.0), (545, 1e9)]),
        (code("300001"), vec![(540, 80.0)]),
        (code("300002"), vec![(541, 40.0)]),
        (code("300003"), vec![(545, 99.0)]),
    ]));
    let rank = values.rank(code("300000"), 543).unwrap();
    assert_eq!((rank.rank, rank.ranked), (2, 3), "09:00 앞 분과 진입 분 뒤는 세지 않고, 그때까지 거래가 없던 종목은 순위에서 뺀다");
    assert_eq!(values.rank(code("300002"), 543).map(|r| r.rank), Some(3), "같은 분의 순위표를 다시 쓴다");
    assert!(values.rank(code("300003"), 543).is_none());
    assert!(values.rank(code("399999"), 543).is_none());
    assert!(values.has(code("300003")) && !values.has(code("399999")));
}

#[test]
fn the_book_is_the_last_collected_line_received_before_the_fill_second() {
    let dir = tempfile::tempdir().unwrap();
    let day = KstDate::new(2026, 11, 23).unwrap();
    let at = |h: u32, m: u32, sec: u32| crate::clock::kst(day, h, m, sec).unix() * 1000;
    let folder = dir.path().join("store").join("20261123");
    std::fs::create_dir_all(&folder).unwrap();
    let stock_json = |code: &str, registered: bool| serde_json::json!({"code": code, "planned": true, "key": "collect-01", "excluded": !registered, "suspended": false, "registered": registered, "received": registered, "messages": 5, "gaps": [{"from_ms": at(9, 1, 0), "to_ms": at(9, 2, 0)}], "handoff": null});
    let complete = serde_json::json!({"format_version": 1, "date": 20_261_123, "verify": {"passed": true}, "plan": null, "raw_files": {"collect-01/0900-000.jsonl.zst": 10}, "stocks": [stock_json("005930", true), stock_json("000660", false)]});
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
    let store = crate::collected_store::CollectedStore::new();
    let (_, state) = store.load_day_index(dir.path(), "20261123").unwrap();
    let crate::collected_store::DayIndexState::Ready(index) = state else { panic!("저장소 날짜를 읽지 못했다") };
    let book = |recv_ms: i64, best_ask: i64, qty: i64| {
        let mut columns = vec!["'005930_AL' AS symbol".to_owned(), format!("{recv_ms}::BIGINT AS recv_ms")];
        for level in 0..10 {
            columns.push(format!("({})::BIGINT AS f{}", -(best_ask + level * 100), 41 + level));
            columns.push(format!("({})::BIGINT AS f{}", -(best_ask - 100 - level * 100), 51 + level));
            columns.push(format!("{}::BIGINT AS f{}", qty + level, 61 + level));
            columns.push(format!("{}::BIGINT AS f{}", qty * 2 + level, 71 + level));
        }
        columns.push(format!("{}::BIGINT AS f121", qty * 10));
        columns.push(format!("{}::BIGINT AS f125", qty * 20));
        format!("SELECT {}", columns.join(", "))
    };
    let path = folder.join("0D").join(crate::collected_store::bucket_file_name("005930_AL", index.buckets));
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let empty = format!("SELECT '005930_AL' AS symbol, {}::BIGINT AS recv_ms, {}, 0::BIGINT AS f121, 0::BIGINT AS f125", at(9, 2, 40), (41..=80).map(|f| format!("0::BIGINT AS f{f}")).collect::<Vec<_>>().join(", "));
    let selects = [book(at(9, 0, 10), 70_000, 10), book(at(9, 0, 10), 71_000, 10), book(at(9, 0, 50), 71_100, 20), book(at(9, 2, 30), 71_300, 40), empty];
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)", selects.join(" UNION ALL "), path.display())).unwrap();

    let samsung = StockCode::parse("005930").unwrap();
    let wanted = [(samsung, at(9, 0, 50)), (samsung, at(9, 3, 0)), (samsung, at(8, 59, 0)), (StockCode::parse("000660").unwrap(), at(9, 3, 0)), (samsung, at(9, 2, 10)), (samsung, at(9, 20, 0))];
    let reads = plan_books(&store, dir.path(), day, &wanted).read(&store);
    let BookRead::Found(BookLine { recv_ms, asks, bids, ask_total, bid_total }) = &reads[0] else { panic!("{:?}", reads[0]) };
    assert_eq!(*recv_ms, at(9, 0, 10), "체결 초에 받은 호가는 체결 직전이 아니다");
    assert_eq!(asks[0][0], 71_000, "같은 시각에 받은 줄이 여럿이면 파일에 나중에 쓰인 줄이다");
    assert_eq!((asks[0], bids[0], asks.len(), bids.len()), ([71_000, 10], [70_900, 20], 10, 10));
    assert_eq!((*ask_total, *bid_total), (100, 200));
    assert!(matches!(&reads[1], BookRead::Found(line) if line.recv_ms == at(9, 2, 30)), "가격이 빈 호가 줄은 건너뛴다: {:?}", reads[1]);
    assert_eq!(reads[2], BookRead::NoLineBefore);
    assert_eq!(reads[3], BookRead::SymbolNotCollected);
    assert_eq!(reads[4], BookRead::CollectionGap, "직전 호가와 체결 사이에 수집이 끊겼으면 그 호가를 쓰지 않는다");
    assert_eq!(reads[5], BookRead::CollectionGap, "수집이 끝난 뒤의 체결도 쓰지 않는다");
    assert_eq!(plan_books(&store, dir.path(), day.add_days(1), &wanted[..1]).read(&store), vec![BookRead::DayNotCollected]);
    let broken = dir.path().join("store").join("20261124");
    std::fs::create_dir_all(&broken).unwrap();
    std::fs::write(broken.join("complete.json"), "{not json").unwrap();
    assert_eq!(plan_books(&store, dir.path(), day.add_days(1), &wanted[..1]).read(&store), vec![BookRead::Unreadable], "날짜 하나가 깨져도 오류로 전체를 멈추지 않는다");
}

#[test]
fn a_collected_stock_without_a_book_line_is_a_gap_only_when_collection_broke_before_the_fill() {
    let dir = tempfile::tempdir().unwrap();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let at = |h: u32, m: u32| crate::clock::kst(day, h, m, 0).unix() * 1000;
    let folder = dir.path().join("store").join("20261125");
    std::fs::create_dir_all(&folder).unwrap();
    let stock_json = |code: &str, key: &str, gaps: serde_json::Value| serde_json::json!({"code": code, "key": key, "registered": true, "received": true, "gaps": gaps, "handoff": null});
    let stocks = [
        stock_json("005930", "collect-01", serde_json::json!([{"from_ms": at(9, 1), "to_ms": at(9, 2)}])),
        stock_json("000660", "collect-01", serde_json::json!([])),
        stock_json("035720", "collect-02", serde_json::json!([])),
    ];
    let complete = serde_json::json!({"format_version": 1, "raw_files": {"collect-01/1530-000.jsonl.zst": 10}, "stocks": stocks});
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
    let store = crate::collected_store::CollectedStore::new();
    let code = |c: &str| StockCode::parse(c).unwrap();
    let wanted = [(code("005930"), at(9, 5)), (code("000660"), at(9, 5)), (code("035720"), at(9, 5)), (code("068270"), at(9, 5))];
    let plan = plan_books(&store, dir.path(), day, &wanted);
    assert!(!plan.needs_query(), "호가 파일이 하나도 없으면 조회 허가도 연결도 쓰지 않는다");
    assert_eq!(plan.read(&store), vec![BookRead::CollectionGap, BookRead::NoLineBefore, BookRead::CollectionGap, BookRead::SymbolNotCollected]);
    assert!(!plan_books(&store, dir.path(), day, &[]).needs_query());
}

#[tokio::test]
async fn the_book_and_value_rank_land_on_each_entry() {
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let code = StockCode::parse("300000").unwrap();
    let line = BookLine { recv_ms: crate::clock::kst(day, 9, 29, 58).unix() * 1000, asks: vec![[11_510, 300]], bids: vec![[11_500, 100]], ask_total: 3_000, bid_total: 1_000 };
    let mut feed = FakeFeed { books: HashMap::from([(code, BookRead::Found(line))]), ..FakeFeed::default() };
    feed.values.insert(day, HashMap::from([(code, vec![(540, 5e9)]), (StockCode::parse("300001").unwrap(), vec![(541, 9e9)])]));
    let (_dir, db, store) = fresh_store().await;
    let result = entry_contexts(&store, &edition, &feed, executions(day, 11_500), day.add_days(3)).await.unwrap();
    let item = &result.items[0];
    assert_eq!((item.book.state, item.book.ask_total, item.book.snapshot_age_ms), (EntryContextState::Measured, Some(3_000), Some(2_000)));
    assert_eq!((item.volume.rank_state, item.volume.value_rank_to_entry, item.volume.ranked_stocks), (EntryContextState::Measured, Some(2), Some(2)));
    assert_eq!(stored_rows(&db).await.len(), 1);

    let (_dir2, _db2, store2) = fresh_store().await;
    let bare = entry_contexts(&store2, &edition, &NoMinutes, executions(day, 11_500), day.add_days(3)).await.unwrap();
    assert_eq!((bare.items[0].book.state, bare.items[0].volume.rank_state), (EntryContextState::BeforeCollection, EntryContextState::BeforeCollection));
}

#[tokio::test]
async fn a_recent_day_whose_book_is_not_in_the_store_yet_is_asked_again() {
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let (_dir, db, store) = fresh_store().await;
    entry_contexts(&store, &edition, &NoMinutes, executions(day, 11_500), day.add_days(1)).await.unwrap();
    assert!(stored_rows(&db).await.is_empty(), "수집 정리가 끝나지 않았을 수 있는 최근 날은 저장하지 않는다");
    let code = StockCode::parse("300000").unwrap();
    let line = BookLine { recv_ms: crate::clock::kst(day, 9, 29, 0).unix() * 1000, asks: vec![[11_510, 1]], bids: vec![[11_500, 1]], ask_total: 1, bid_total: 1 };
    let mut later = FakeFeed { books: HashMap::from([(code, BookRead::Found(line))]), ..FakeFeed::default() };
    later.values.insert(day, HashMap::from([(code, vec![(540, 1e9)])]));
    let again = entry_contexts(&store, &edition, &later, executions(day, 11_500), day.add_days(1)).await.unwrap();
    assert_eq!((again.items[0].book.state, again.items[0].volume.rank_state), (EntryContextState::Measured, EntryContextState::Measured));

    let (_dir2, db2, store2) = fresh_store().await;
    entry_contexts(&store2, &edition, &NoMinutes, executions(day, 11_500), day.add_days(10)).await.unwrap();
    assert_eq!(stored_rows(&db2).await.len(), 1, "수집 전 날이 오래됐으면 수집 전으로 저장한다");
}

#[tokio::test]
async fn an_unreadable_book_day_is_not_kept() {
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let code = StockCode::parse("300000").unwrap();
    let feed = FakeFeed { books: HashMap::from([(code, BookRead::Unreadable)]), ..FakeFeed::default() };
    let (_dir, db, store) = fresh_store().await;
    let result = entry_contexts(&store, &edition, &feed, executions(day, 11_500), day.add_days(10)).await.unwrap();
    assert_eq!(result.items[0].book.state, EntryContextState::BeforeCollection);
    assert!(stored_rows(&db).await.is_empty());
}

#[tokio::test]
async fn a_book_reply_shorter_than_the_question_is_not_kept() {
    struct ShortBooks;
    impl IntradayFeed for ShortBooks {
        fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, read: MinuteRead) -> BoxFuture<'a, Result<CollectedDay, String>> {
            NoMinutes.collected_minutes(day, wanted, read)
        }

        fn books<'a>(&'a self, _day: KstDate, _wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>> {
            async { Ok(Vec::new()) }.boxed()
        }

        fn broker_minutes(&self, series: Series, day: KstDate, from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>> {
            NoMinutes.broker_minutes(series, day, from)
        }

        fn program(&self, code: StockCode, day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>> {
            NoMinutes.program(code, day)
        }
    }
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let (_dir, db, store) = fresh_store().await;
    let result = entry_contexts(&store, &edition, &ShortBooks, executions(day, 11_500), day.add_days(10)).await.unwrap();
    let item = &result.items[0];
    assert_eq!(item.book.state, EntryContextState::BeforeCollection);
    assert_ne!(item.intraday.state, EntryContextState::InsufficientHistory, "호가 답이 모자란 것을 시각을 못 읽은 진입으로 다루지 않는다");
    assert!(stored_rows(&db).await.is_empty());
}

#[tokio::test]
async fn an_entry_with_an_unreadable_time_marks_every_intraday_axis_and_is_kept_once() {
    let (_edir, edition, days) = rising_edition(151);
    let day = days[150];
    let (_dir, db, store) = fresh_store().await;
    let mut odd = executions(day, 11_500);
    odd.days[0].executions[0].time = "?".into();
    let result = entry_contexts(&store, &edition, &NoMinutes, odd, day.add_days(10)).await.unwrap();
    let item = &result.items[0];
    let states = [item.intraday.state, item.flow.state, item.book.state, item.volume.intraday_state, item.volume.rank_state, item.market.intraday_state];
    assert_eq!(states, [EntryContextState::InsufficientHistory; 6], "모든 분 단위 축을 잴 수 없음으로 두고 계산 대기로 남기지 않는다");
    assert_eq!(stored_rows(&db).await.len(), 1);
}

#[test]
fn entry_books_recover_after_another_read_invalidates_the_database() {
    use crate::hoga_archive::query::{QuoteDayError, read_quote_day};
    let dir = tempfile::tempdir().unwrap();
    let day = KstDate::new(2026, 11, 23).unwrap();
    let at = |h: u32, m: u32, sec: u32| crate::clock::kst(day, h, m, sec).unix() * 1000;
    let folder = dir.path().join("store").join("20261123");
    std::fs::create_dir_all(&folder).unwrap();
    let stock_json = serde_json::json!({"code": "005930", "planned": true, "key": "collect-01", "excluded": false, "suspended": false, "registered": true, "received": true, "messages": 5, "gaps": [], "handoff": null});
    let complete = serde_json::json!({"format_version": 1, "date": 20_261_123, "verify": {"passed": true}, "plan": null, "raw_files": {"collect-01/0900-000.jsonl.zst": 10}, "stocks": [stock_json]});
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
    let store = crate::collected_store::CollectedStore::new();
    let (_, state) = store.load_day_index(dir.path(), "20261123").unwrap();
    let crate::collected_store::DayIndexState::Ready(index) = state else { panic!() };
    let mut columns = vec!["'005930_AL' AS symbol".to_owned(), format!("{}::BIGINT AS recv_ms", at(9, 0, 10))];
    for level in 0..10 {
        columns.push(format!("({})::BIGINT AS f{}", -(71_000 + level * 100), 41 + level));
        columns.push(format!("({})::BIGINT AS f{}", -(70_900 - level * 100), 51 + level));
        columns.push(format!("{}::BIGINT AS f{}", 10 + level, 61 + level));
        columns.push(format!("{}::BIGINT AS f{}", 20 + level, 71 + level));
    }
    columns.push("100::BIGINT AS f121".to_owned());
    columns.push("200::BIGINT AS f125".to_owned());
    let path = folder.join("0D").join(crate::collected_store::bucket_file_name("005930_AL", index.buckets));
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY (SELECT {}) TO '{}' (FORMAT parquet)", columns.join(", "), path.display())).unwrap();
    let samsung = StockCode::parse("005930").unwrap();
    let wanted = [(samsung, at(9, 0, 50))];
    let found = |reads: &[BookRead]| matches!(reads[0], BookRead::Found(_));
    assert!(found(&plan_books(&store, dir.path(), day, &wanted).read(&store)), "before damage");

    let snaps = dir.path().join("hp");
    std::fs::create_dir_all(&snaps).unwrap();
    let mut cols = vec!["(90000000 + i)::BIGINT AS ts_ms".to_owned(), "i::INTEGER AS seq".to_owned()];
    for level in 1..=10 { cols.push(format!("{}::INTEGER AS ask_p{level}", if level == 1 { 76_100 } else { 0 })); }
    for level in 1..=10 { cols.push(format!("{}::BIGINT AS ask_q{level}", if level == 1 { "(100 + i)".to_owned() } else { "0".to_owned() })); }
    for level in 1..=10 { cols.push(format!("{}::INTEGER AS bid_p{level}", if level == 1 { 76_000 } else { 0 })); }
    for level in 1..=10 { cols.push(format!("{}::BIGINT AS bid_q{level}", if level == 1 { "(200 + i)".to_owned() } else { "0".to_owned() })); }
    cols.push("100::BIGINT AS tot_ask".to_owned());
    cols.push("200::BIGINT AS tot_bid".to_owned());
    let snap_file = snaps.join("snapshots.parquet");
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY (SELECT {} FROM range(3000) rows(i)) TO '{}' (FORMAT parquet)", cols.join(", "), snap_file.display())).unwrap();
    let good = std::fs::read(&snap_file).unwrap();
    let footer_len = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
    let invalidated = (good.len() - 8 - footer_len..good.len() - 8).filter(|&at| good[at] == 0x16 || good[at] == 0x26).any(|at| {
        let mut bytes = good.clone();
        bytes[at + 1] = 0x37;
        std::fs::write(&snap_file, &bytes).unwrap();
        matches!(read_quote_day(&store, &snaps), Err(QuoteDayError::Corrupt(reason)) if reason.contains("INTERNAL Error"))
    });
    assert!(invalidated, "no invalidating damage");

    for call in 0..5 {
        let reads = plan_books(&store, dir.path(), day, &wanted).read(&store);
        assert!(found(&reads), "call {call}: {reads:?}");
    }
}
