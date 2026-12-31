use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, Volume, Weekday};
use duckdb::{Config, Connection};
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::api::{ExcludeKind, Market, Screen, ScreenerHistoryRequest, ScreenerLiveRequest, ScreenerResult};
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MemoryClosedProvider};
use server::screener::period::MinutePeriod;
use server::screener::store::{DayBar, Store, Write};
use server::screener::{CustomTuning, IndicatorSources, Screener};
use server::shared_data::{
    DataKind, Header, LiveQuoteCellWriter, MICRO_LIVE_FORMAT_VERSION, MicroLiveRow, MicroLiveSnapshot, MinuteBar, MinuteInstrument, MinuteVenue, QuoteCell, SharedData, SnapshotBody,
    SnapshotRow, daily_micro_path, write_micro_live, write_snapshot,
};

const DAYS: usize = 30;
const TODAY: usize = DAYS - 1;
const LISTED_STOCKS: usize = 40;
const LATE_LISTED: [&str; 2] = ["610001", "610002"];
const LATE_STORED: &str = "610003";
const UNCOLLECTED: [&str; 2] = ["620001", "620002"];
const MICRO_FROM: usize = 23;
const UP: &str = "up = close > sma(close, 2)\n";

struct Dice(u64);

impl Dice {
    fn roll(&mut self, below: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % below
    }
}

fn weekdays() -> Vec<KstDate> {
    let through = KstDate::new(2026, 12, 3).unwrap();
    let all: Vec<KstDate> = std::iter::successors(KstDate::new(2025, 1, 1), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect();
    all[all.len() - DAYS..].to_vec()
}

#[derive(Clone)]
struct Fixture {
    code: String,
    shares: u64,
    first_bar: usize,
    closes: Vec<u64>,
    volumes: Vec<u64>,
    etf: bool,
    listed: usize,
}

#[derive(Clone, Copy)]
struct Flow {
    program_million: i64,
    whale_million: i64,
    vi: u32,
}

struct Rig {
    _dir: tempfile::TempDir,
    shared_dir: PathBuf,
    shared: Arc<SharedData>,
    screener: Arc<Screener>,
    days: Vec<KstDate>,
    stocks: Vec<Fixture>,
    flows: BTreeMap<(String, usize), Flow>,
}

fn fixtures() -> Vec<Fixture> {
    let mut dice = Dice(7);
    let walk = |code: String, first_bar: usize, listed: usize, etf: bool, dice: &mut Dice| {
        let mut close = 8_000 + dice.roll(40) * 100;
        let closes = (0..DAYS)
            .map(|_| {
                close = (close + dice.roll(9) * 100).saturating_sub(400).max(1_000);
                close
            })
            .collect();
        let volumes = (0..DAYS).map(|_| 100 + dice.roll(900)).collect();
        Fixture { code, shares: 100_000 + dice.roll(20) * 100_000, first_bar, closes, volumes, etf, listed }
    };
    let mut stocks: Vec<Fixture> = (0..LISTED_STOCKS).map(|i| walk(format!("{}", 600_000 + i), 0, 0, false, &mut dice)).collect();
    stocks.extend(LATE_LISTED.map(|code| walk(code.to_owned(), DAYS - 4, DAYS - 4, false, &mut dice)));
    stocks.push(walk(LATE_STORED.to_owned(), DAYS - 4, 0, false, &mut dice));
    stocks.extend(UNCOLLECTED.map(|code| walk(code.to_owned(), 0, 0, true, &mut dice)));
    stocks
}

fn minute_bar(symbol: &str, minute: u16, close: f64, volume: i64) -> MinuteBar {
    MinuteBar {
        symbol: symbol.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute,
        open: close,
        high: close,
        low: close,
        close,
        volume,
        value: close as i64 * volume,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec: u32::from(minute) * 60 + 280,
    }
}

fn write_micro_day(shared_dir: &Path, date: u32, rows: &[(&str, Flow)]) {
    let path = daily_micro_path(shared_dir, date);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let config = Config::default().enable_autoload_extension(false).unwrap();
    let conn = Connection::open_in_memory_with_flags(config).unwrap();
    conn.execute_batch(
        "CREATE TABLE tmp_micro (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);",
    )
    .unwrap();
    let mut appender = conn.appender("tmp_micro").unwrap();
    for &(code, flow) in rows {
        appender
            .append_row(duckdb::params![date as i32, code, flow.whale_million * 1_000_000, flow.program_million * 1_000_000, 0i32, 0i64, 0i32, flow.vi as i32, 0i32])
            .unwrap();
    }
    appender.flush().unwrap();
    drop(appender);
    let escaped = path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("COPY tmp_micro TO '{escaped}' (FORMAT PARQUET);")).unwrap();
}

fn yyyymmdd(day: KstDate) -> u32 {
    day.yyyymmdd().parse().unwrap()
}

fn write_live_micro(shared_dir: &Path, today: KstDate, key: &str, at_ms: i64, rows: impl Iterator<Item = (String, Flow)>) {
    let rows = rows
        .map(|(code, flow)| (code, MicroLiveRow { program_net_won: flow.program_million * 1_000_000, program_recv_ms: at_ms, whale_net_won: flow.whale_million * 1_000_000, vi_count: flow.vi }))
        .collect();
    write_micro_live(shared_dir, &MicroLiveSnapshot { format_version: MICRO_LIVE_FORMAT_VERSION, date: yyyymmdd(today), key: key.to_owned(), updated_at_ms: at_ms, rows }).unwrap();
}

async fn rig() -> Rig {
    let days = weekdays();
    let today = days[TODAY];
    let prev = days[TODAY - 1];
    let stocks = fixtures();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let listing: Vec<ScreenerListing> = stocks
        .iter()
        .map(|stock| ScreenerListing {
            code: StockCode::parse(&stock.code).unwrap(),
            name: format!("종목{}", stock.code),
            listed_on: Some(days[stock.listed]),
            excludable_as: if stock.etf { vec![ExcludeKind::Etf] } else { vec![] },
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(stock.shares),
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(&days[..TODAY]).unwrap();
    let writes: Vec<Write> = stocks
        .iter()
        .map(|stock| {
            let code = StockCode::parse(&stock.code).unwrap();
            let bars = (stock.first_bar..TODAY)
                .map(|i| {
                    let p = Price::from_centi(stock.closes[i] * 100).unwrap();
                    DayBar { day: days[i], ohlcv: Ohlcv::try_new(p, p, p, p, Volume(stock.volumes[i])).unwrap(), traded: MillionWon(stock.volumes[i]) }
                })
                .collect();
            if stock.code == LATE_STORED { Write::Extend { code, bars, reached_origin: false } } else { Write::Replace { code, bars } }
        })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(prev).unwrap();

    let now = kst(today, 10, 5, 20);
    let at_ms = now.unix() * 1_000;
    let shared_dir = dir.path().join("shared");
    let rows = stocks
        .iter()
        .map(|stock| SnapshotRow {
            code: stock.code.clone(),
            day: today.yyyymmdd(),
            current_won: stock.closes[TODAY],
            base_won: stock.closes[TODAY - 1],
            open_won: stock.closes[TODAY],
            high_won: stock.closes[TODAY],
            low_won: stock.closes[TODAY],
            volume: stock.volumes[TODAY],
            traded_million_won: stock.volumes[TODAY],
            traded_at: Some(now.unix()),
        })
        .collect::<Vec<_>>();
    write_snapshot(&shared_dir, Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()), SnapshotBody { closing: false, requested: rows.len() as u32, missing: 0, stocks: rows, indices: vec![] }).unwrap();

    let mut dice = Dice(11);
    let collected: Vec<&Fixture> = stocks.iter().filter(|stock| !stock.etf).collect();
    let mut quotes = LiveQuoteCellWriter::open(&shared_dir, &today.yyyymmdd(), "k1", now.unix()).unwrap();
    for stock in &collected {
        let cell = QuoteCell { ask_price_won: 20_500, ask_qty: 100, bid_price_won: 19_800, bid_qty: 100, tot_ask: 1_000 + dice.roll(1_000) as u32, tot_bid: 1_000 + dice.roll(1_000) as u32 };
        quotes.append_cell(&stock.code, 10 * 60 + 4, 10 * 3600 + 4 * 60 + 59, cell).unwrap();
    }
    quotes.write_current(&server::shared_data::CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: None }, now.unix()).unwrap();

    let mut flows = BTreeMap::new();
    for (day, &date) in days.iter().enumerate().skip(MICRO_FROM) {
        let mut rows = Vec::new();
        for stock in stocks.iter().filter(|stock| day >= stock.first_bar) {
            if dice.roll(6) == 0 {
                continue;
            }
            let flow = Flow { program_million: dice.roll(1_000) as i64 - 500, whale_million: dice.roll(1_000) as i64 - 500, vi: dice.roll(3) as u32 };
            flows.insert((stock.code.clone(), day), flow);
            rows.push((stock.code.as_str(), flow));
        }
        if day < TODAY {
            write_micro_day(&shared_dir, yyyymmdd(date), &rows);
        }
    }
    write_live_micro(&shared_dir, today, "k1", at_ms, flows.iter().filter(|((_, day), _)| *day == TODAY).map(|((code, _), &flow)| (code.clone(), flow)));

    let shared = SharedData::new();
    shared.enable(shared_dir.clone());
    shared.poll_once(&shared_dir).await;
    let mut live_minutes = Vec::new();
    let mut closed_minutes = Vec::new();
    let prev_open = kst(prev, 15, 0, 0).unix();
    for (i, stock) in collected.iter().enumerate() {
        let mut price = || 8_000 + dice.roll(40) * 100;
        let bars: BTreeMap<u16, MinuteBar> = [9 * 60 + 50, 9 * 60 + 55, 10 * 60].into_iter().map(|minute| (minute as u16, minute_bar(&stock.code, minute as u16, price() as f64, 0))).collect();
        let bars = bars.into_iter().map(|(minute, mut bar)| {
            bar.volume = 100 + dice.roll(400) as i64;
            (minute, bar)
        });
        live_minutes.push((StockCode::parse(&stock.code).unwrap(), bars.collect::<BTreeMap<_, _>>()));
        let count = if i % 7 == 0 { 0 } else { 5 };
        let prices: Vec<u32> = (0..count).map(|_| 8_000 + dice.roll(40) as u32 * 100).collect();
        closed_minutes.push(ClosedStockBars {
            code: StockCode::parse(&stock.code).unwrap(),
            bar_starts: (0..count).map(|n| prev_open + i64::from(n) * 300).collect(),
            open_won: prices.clone(),
            high_won: prices.clone(),
            low_won: prices.clone(),
            close_won: prices,
            volume: (0..count).map(|_| 100 + dice.roll(400)).map(|v| v as _).collect(),
            value_won: (0..count).map(|_| 1_000_000).collect(),
        });
    }
    shared.minutes.publish_krx_bars(today, live_minutes);

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared.clone(), Duration::from_secs(120));
    screener.set_closed_minute_provider(Arc::new(MemoryClosedProvider::default().with_edition(ClosedPeriodEdition::from_stocks(MinutePeriod::M5, Some(prev), closed_minutes))));
    screener.read_daily_micro(shared_dir.clone());
    screener.tune_custom(CustomTuning { limit: Duration::from_secs(600), history_limit: Duration::from_secs(600), ..CustomTuning::default() });
    Rig { _dir: dir, shared_dir, shared, screener, days, stocks, flows }
}

fn mine() -> IndicatorSources {
    IndicatorSources::Account([("mine".to_owned(), UP.to_owned())].into())
}

fn screen_of(conditions: &[Value], or_with_previous: &[u32]) -> Screen {
    serde_json::from_value(json!({"id": "S1", "name": "묶음", "markets": [], "exclude": [], "conditions": conditions, "orWithPrevious": or_with_previous})).unwrap()
}

async fn run(rig: &Rig, conditions: &[Value], or_with_previous: &[u32]) -> ScreenerResult {
    rig.screener.run_shared_with(&screen_of(conditions, or_with_previous), mine()).await.unwrap_or_else(|_| panic!("실행 실패: {conditions:?} {or_with_previous:?}"))
}

async fn live(rig: &Rig, conditions: &[Value], or_with_previous: &[u32]) -> ScreenerResult {
    let request: ScreenerLiveRequest = serde_json::from_value(json!({"screen": screen_of(conditions, or_with_previous), "known": null})).unwrap();
    let reply = rig.screener.live_shared_with(&request, mine()).await.unwrap_or_else(|_| panic!("실시간 실행 실패: {conditions:?} {or_with_previous:?}"));
    reply.result.expect("처음 받는 결과")
}

fn codes(result: &ScreenerResult) -> BTreeSet<String> {
    result.rows.iter().map(|row| row.symbol.0.clone()).collect()
}

fn value_close(period: &str, min: u64, max: Option<u64>) -> Value {
    json!({"kind": "value_range", "period": period, "recentBars": 1, "field": "close", "min": min, "max": max})
}

fn new_high_close(n: u32, recent: u32) -> Value {
    json!({"kind": "new_high", "period": "D", "recentBars": recent, "field": "close", "n": n})
}

fn never() -> Value {
    value_close("D", 90_000_000, None)
}

fn always_daily() -> Value {
    value_close("D", 1, None)
}

fn always_minute() -> Value {
    value_close("5m", 1, None)
}

fn cap(min: u64) -> Value {
    json!({"kind": "market_cap", "min": min, "max": null})
}

fn program(days: u32, min: i64) -> Value {
    json!({"kind": "program_net_buy", "days": days, "minMillionWon": min, "maxMillionWon": null})
}

fn up_on(period: &str) -> Value {
    json!({"kind": "custom_indicator", "period": period, "recentBars": 1, "indicatorId": "mine", "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}})
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reads {
    DailyBars,
    MinuteBars,
    Flow,
}

fn mixed_pool() -> Vec<(Value, Reads)> {
    use Reads::{DailyBars, Flow, MinuteBars};
    vec![
        (value_close("D", 9_800, None), DailyBars),
        (new_high_close(5, 3), DailyBars),
        (json!({"kind": "change", "period": "D", "recentBars": 2, "back": 1, "minPct": 1.0, "maxPct": null}), DailyBars),
        (json!({"kind": "surge", "period": "D", "recentBars": 2, "field": "volume", "n": 5, "times": 1.3}), DailyBars),
        (value_close("W", 9_500, None), DailyBars),
        (value_close("5m", 9_800, None), MinuteBars),
        (json!({"kind": "surge", "period": "5m", "recentBars": 2, "field": "volume", "n": 3, "times": 1.1}), MinuteBars),
        (json!({"kind": "quote_totals", "period": "5m", "recentBars": 1, "mode": "buy_dominant", "minRatio": null, "minTotalWon": null}), MinuteBars),
        (up_on("D"), DailyBars),
        (up_on("5m"), MinuteBars),
        (cap(9_000_000_000), Flow),
        (json!({"kind": "rank", "by": "gain", "within": 15}), Flow),
        (json!({"kind": "rank", "by": "volume", "within": 20}), Flow),
        (program(3, 0), Flow),
        (json!({"kind": "whale_net_buy", "days": 1, "minMillionWon": null, "maxMillionWon": 100.0}), Flow),
        (json!({"kind": "vi_triggered", "days": 3, "minCount": 2}), Flow),
    ]
}

struct Alone {
    value: Value,
    reads: Reads,
    matched: BTreeMap<String, Value>,
}

fn groups(count: usize, or_with_previous: &[u32]) -> Vec<std::ops::Range<usize>> {
    let starts: Vec<usize> = (0..count).filter(|&at| !or_with_previous.contains(&(at as u32))).chain([count]).collect();
    starts.windows(2).map(|pair| pair[0]..pair[1]).collect()
}

fn rows_by_code(result: &ScreenerResult) -> BTreeMap<String, Value> {
    result.rows.iter().map(|row| (row.symbol.0.clone(), serde_json::to_value(row).unwrap())).collect()
}

fn expected_rows(alone: &[Alone], chosen: &[usize], or_with_previous: &[u32], codes: &[String], as_of: &str) -> BTreeMap<String, (String, Value, Vec<u32>, Vec<Value>)> {
    let clauses = groups(chosen.len(), or_with_previous);
    let mut expected = BTreeMap::new();
    for code in codes {
        let holds: Vec<bool> = chosen.iter().map(|&k| alone[k].matched.contains_key(code)).collect();
        if !clauses.iter().all(|clause| clause.clone().any(|at| holds[at])) {
            continue;
        }
        let top = |wanted: &[Reads]| (0..chosen.len()).find(|&at| holds[at] && wanted.contains(&alone[chosen[at]].reads)).map(|at| &alone[chosen[at]].matched[code]);
        let date = top(&[Reads::DailyBars, Reads::MinuteBars]).map_or_else(|| as_of.to_owned(), |row| row["matchedDate"].as_str().unwrap().to_owned());
        let time = top(&[Reads::MinuteBars]).map_or(Value::Null, |row| row["matchedAt"].clone());
        let matched = if or_with_previous.is_empty() { Vec::new() } else { (0..chosen.len()).filter(|&at| holds[at]).map(|at| at as u32).collect() };
        let signals = (0..chosen.len()).filter(|&at| holds[at]).filter_map(|at| alone[chosen[at]].matched[code].get("signals")).flat_map(|signals| signals.as_array().unwrap().clone()).collect();
        expected.insert(code.clone(), (date, time, matched, signals));
    }
    expected
}

fn shown_rows(result: &ScreenerResult) -> BTreeMap<String, (String, Value, Vec<u32>, Vec<Value>)> {
    result
        .rows
        .iter()
        .map(|row| {
            let wire = serde_json::to_value(row).unwrap();
            let signals = wire.get("signals").map_or_else(Vec::new, |signals| signals.as_array().unwrap().clone());
            (row.symbol.0.clone(), (wire["matchedDate"].as_str().unwrap().to_owned(), wire["matchedAt"].clone(), row.matched_conditions.clone(), signals))
        })
        .collect()
}

#[tokio::test]
async fn or_groups_of_every_kind_agree_with_the_union_and_intersection_of_single_conditions() {
    let rig = rig().await;
    let codes: Vec<String> = rig.stocks.iter().map(|stock| stock.code.clone()).collect();
    let mut alone = Vec::new();
    let mut as_of = String::new();
    for (value, reads) in mixed_pool() {
        let result = run(&rig, std::slice::from_ref(&value), &[]).await;
        as_of = result.as_of.0.to_string();
        let matched = rows_by_code(&result);
        assert!(!matched.is_empty() && matched.len() < codes.len(), "대조가 뜻있으려면 일부만 맞아야 한다: {value} {}", matched.len());
        alone.push(Alone { value, reads, matched });
    }
    let mut dice = Dice(23);
    let mut nonempty = 0;
    let (mut dated_below_the_first, mut with_groups) = (0, 0);
    for case in 0..240 {
        let size = 2 + dice.roll(4) as usize;
        let mut chosen: Vec<usize> = Vec::new();
        while chosen.len() < size {
            let k = dice.roll(alone.len() as u64) as usize;
            if !chosen.contains(&k) {
                chosen.push(k);
            }
        }
        let or_with_previous: Vec<u32> = (1..size as u32).filter(|_| dice.roll(3) != 0).collect();
        let conditions: Vec<Value> = chosen.iter().map(|&k| alone[k].value.clone()).collect();
        let result = if case % 4 == 0 { live(&rig, &conditions, &or_with_previous).await } else { run(&rig, &conditions, &or_with_previous).await };
        let expected = expected_rows(&alone, &chosen, &or_with_previous, &codes, &as_of);
        assert_eq!(shown_rows(&result), expected, "case {case}: {chosen:?} or={or_with_previous:?}");
        nonempty += usize::from(!expected.is_empty());
        with_groups += usize::from(!or_with_previous.is_empty());
        dated_below_the_first += usize::from(or_with_previous.first() == Some(&1) && alone[chosen[0]].reads != Reads::Flow && expected.values().any(|(_, _, matched, _)| !matched.contains(&0)));
    }
    assert!(nonempty > 120 && with_groups > 150 && dated_below_the_first > 10, "{nonempty} {with_groups} {dated_below_the_first}");
}

#[tokio::test]
async fn the_matched_date_and_bar_come_from_the_topmost_condition_that_actually_holds() {
    let rig = rig().await;
    let upper = new_high_close(5, 4);
    let lower = value_close("D", 9_800, None);
    let by_upper = rows_by_code(&run(&rig, std::slice::from_ref(&upper), &[]).await);
    let by_lower = rows_by_code(&run(&rig, std::slice::from_ref(&lower), &[]).await);
    let grouped = run(&rig, &[upper.clone(), lower.clone()], &[1]).await;
    let mut seen = BTreeSet::new();
    for row in &grouped.rows {
        let code = &row.symbol.0;
        let (source, matched, kind) = match (by_upper.get(code), by_lower.get(code)) {
            (Some(upper), Some(_)) => (upper, vec![0, 1], "both"),
            (Some(upper), None) => (upper, vec![0], "upper"),
            (None, Some(lower)) => (lower, vec![1], "lower"),
            (None, None) => panic!("{code}"),
        };
        assert_eq!((row.matched_date.0.to_string(), row.matched_conditions.clone()), (source["matchedDate"].as_str().unwrap().to_owned(), matched), "{code}");
        if kind != "both" || by_upper[code]["matchedDate"] != by_lower[code]["matchedDate"] {
            seen.insert(kind);
        }
    }
    assert_eq!(seen, BTreeSet::from(["both", "upper", "lower"]));
}

#[tokio::test]
async fn rows_mixing_minute_and_daily_matches_are_ordered_by_matched_day_then_bar_time() {
    let rig = rig().await;
    let recent_minute = json!({"kind": "value_range", "period": "5m", "recentBars": 5, "field": "close", "min": 11_500, "max": null});
    let result = run(&rig, &[recent_minute, value_close("D", 9_800, None)], &[1]).await;
    let order: Vec<(KstDate, Option<i64>)> = result
        .rows
        .iter()
        .map(|row| {
            let at = row.matched_at.map(|at| at.0);
            (at.map_or(row.matched_date.0, |at| KstTime::from_unix(at).kst_date()), at)
        })
        .collect();
    let today = rig.days[TODAY];
    assert!(order.contains(&(today, None)), "오늘 일봉만 맞은 행이 있어야 한다: {order:?}");
    assert!(order.iter().any(|&(day, at)| day < today && at.is_some()), "지난 분봉에 맞은 행이 있어야 한다: {order:?}");
    assert!(order.is_sorted_by(|a, b| a >= b), "{order:?}");
}

#[tokio::test]
async fn an_unjudged_member_is_ignored_when_another_holds_and_counted_once_when_none_does() {
    let rig = rig().await;
    let long_high = new_high_close(20, 1);
    let short: BTreeSet<String> = LATE_LISTED.iter().chain([&LATE_STORED]).map(|code| code.to_string()).collect();

    let with_a_match = run(&rig, &[long_high.clone(), always_daily()], &[1]).await;
    assert!(short.is_subset(&codes(&with_a_match)));
    assert_eq!((with_a_match.excluded.listed_too_short, with_a_match.excluded.history_short), (0, 0));

    for conditions in [[long_high.clone(), never()], [never(), long_high.clone()]] {
        let without_a_match = run(&rig, &conditions, &[1]).await;
        assert!(codes(&without_a_match).is_disjoint(&short));
        assert_eq!((without_a_match.excluded.listed_too_short, without_a_match.excluded.history_short), (2, 1));
    }

    let failing_alone = run(&rig, &[long_high.clone(), never(), cap(90_000_000_000_000)], &[1]).await;
    assert_eq!((failing_alone.excluded.listed_too_short, failing_alone.excluded.history_short), (0, 0));
    let failing_group = run(&rig, &[long_high.clone(), never(), never(), cap(90_000_000_000_000)], &[1, 3]).await;
    assert_eq!((failing_group.excluded.listed_too_short, failing_group.excluded.history_short), (0, 0));

    let uncovered: BTreeSet<String> = UNCOLLECTED.iter().map(|code| code.to_string()).collect();
    for conditions in [[always_minute(), always_daily()], [always_daily(), always_minute()]] {
        let covered_by_other = run(&rig, &conditions, &[1]).await;
        assert!(uncovered.is_subset(&codes(&covered_by_other)));
        assert_eq!(covered_by_other.excluded.minute_uncovered, 0);
    }
    for conditions in [[always_minute(), never()], [never(), always_minute()]] {
        let nothing_else = run(&rig, &conditions, &[1]).await;
        assert!(codes(&nothing_else).is_disjoint(&uncovered));
        assert_eq!(nothing_else.excluded.minute_uncovered, 2);
    }
    let alone = run(&rig, &[always_minute(), always_daily(), never()], &[2]).await;
    assert_eq!(alone.excluded.minute_uncovered, 2);
}

#[tokio::test]
async fn a_standalone_flow_condition_that_fails_keeps_an_unjudged_stock_out_of_the_counts() {
    let rig = rig().await;
    let group = [new_high_close(20, 1), never()];
    let short: Vec<&str> = LATE_LISTED.iter().copied().chain([LATE_STORED]).collect();
    let passes: BTreeSet<String> = codes(&run(&rig, &[program(3, 0)], &[]).await);
    let admitted = |listed: &[&str]| listed.iter().filter(|code| passes.contains(**code)).count() as u32;
    let expected = (admitted(&LATE_LISTED), admitted(&[LATE_STORED]));
    assert!(expected != (2, 1) && admitted(&short) > 0, "흐름 조건이 이력이 짧은 종목 일부만 통과시켜야 한다: {expected:?}");

    let split = run(&rig, &[group[0].clone(), group[1].clone(), program(3, 0)], &[1]).await;
    let split_live = live(&rig, &[group[0].clone(), group[1].clone(), program(3, 0)], &[1]).await;
    let whole = run(&rig, &[group[0].clone(), group[1].clone(), program(3, 0), program(3, 0)], &[1, 3]).await;
    for result in [split, split_live, whole] {
        assert_eq!((result.excluded.listed_too_short, result.excluded.history_short), expected);
    }
}

#[tokio::test]
async fn screens_that_differ_only_in_grouping_do_not_share_results_and_flow_changes_reach_grouped_screens() {
    let rig = rig().await;
    let conditions = [value_close("D", 9_800, None), new_high_close(5, 1), cap(9_000_000_000)];
    let mut seen = Vec::new();
    for joined in [vec![], vec![1], vec![2], vec![1, 2]] {
        let result = run(&rig, &conditions, &joined).await;
        assert_eq!(run(&rig, &conditions, &joined).await, result);
        seen.push(codes(&result));
    }
    assert_eq!(seen.iter().collect::<BTreeSet<_>>().len(), 4, "{seen:?}");

    let flow_only = [never(), program(1, 0)];
    let before = run(&rig, &flow_only, &[1]).await;
    let flow_alone = codes(&run(&rig, &[program(1, 0)], &[]).await);
    assert!(!flow_alone.is_empty());
    assert_eq!(codes(&before), flow_alone);
    assert!(before.rows.iter().all(|row| row.matched_conditions == [1]));
    assert_eq!(codes(&live(&rig, &flow_only, &[1]).await), flow_alone);

    let today = rig.days[TODAY];
    let at_ms = kst(today, 10, 5, 25).unix() * 1_000;
    let flipped = rig.stocks.iter().map(|stock| {
        let program_million = if flow_alone.contains(&stock.code) { -900 } else { 900 };
        (stock.code.clone(), Flow { program_million, whale_million: 0, vi: 0 })
    });
    write_live_micro(&rig.shared_dir, today, "k1", at_ms, flipped);
    rig.shared.poll_once(&rig.shared_dir).await;
    let everyone_else: BTreeSet<String> = rig.stocks.iter().map(|stock| stock.code.clone()).filter(|code| !flow_alone.contains(code)).collect();
    assert_eq!(codes(&run(&rig, &flow_only, &[1]).await), everyone_else);
    assert_eq!(codes(&live(&rig, &flow_only, &[1]).await), everyone_else);
}

const FLOW_ONLY: &str = "buying = count(defined(program_net), 1) > 0 and sum(program_net if defined(program_net) else 0, 1) >= 0\n";
const FLOW_AND_PRICE: &str = "buying = sum(program_net if defined(program_net) else 0, 1) >= 0 and close > 0\n";

fn buying() -> Value {
    json!({"kind": "custom_indicator", "period": "D", "recentBars": 1, "indicatorId": "flow", "output": {"from": "variable", "name": "buying"}, "test": {"kind": "holds"}})
}

async fn buyers(rig: &Rig, source: &str, conditions: &[Value]) -> (BTreeSet<String>, BTreeSet<String>) {
    let sources = || IndicatorSources::Account([("flow".to_owned(), source.to_owned())].into());
    let screen = screen_of(conditions, &[]);
    let ran = rig.screener.run_shared_with(&screen, sources()).await.unwrap_or_else(|_| panic!("실행 실패: {source}"));
    let request: ScreenerLiveRequest = serde_json::from_value(json!({"screen": screen, "known": null})).unwrap();
    let watched = rig.screener.live_shared_with(&request, sources()).await.unwrap_or_else(|_| panic!("실시간 실행 실패: {source}"));
    (codes(&ran), codes(&watched.result.expect("처음 받는 결과")))
}

#[tokio::test]
async fn an_indicator_over_flow_materials_is_not_served_from_a_result_made_before_the_flow_changed() {
    let rig = rig().await;
    let everyone: BTreeSet<String> = rig.stocks.iter().map(|stock| stock.code.clone()).collect();
    let today = rig.days[TODAY];
    let screens: [(&str, Vec<Value>); 3] = [(FLOW_ONLY, vec![buying()]), (FLOW_AND_PRICE, vec![buying()]), (FLOW_ONLY, vec![buying(), program(1, -100_000)])];
    for (round, (source, conditions)) in screens.into_iter().enumerate() {
        let (before, watched_before) = buyers(&rig, source, &conditions).await;
        assert!(!before.is_empty() && before.len() < everyone.len(), "{source} {}", before.len());
        assert_eq!(watched_before, before, "{source}");
        assert_eq!(buyers(&rig, source, &conditions).await.0, before, "{source}");

        let at_ms = kst(today, 10, 5, 25 + round as u32).unix() * 1_000;
        let flipped = rig.stocks.iter().map(|stock| {
            let program_million = if before.contains(&stock.code) { -900 } else { 900 };
            (stock.code.clone(), Flow { program_million, whale_million: 0, vi: 0 })
        });
        write_live_micro(&rig.shared_dir, today, "k1", at_ms, flipped);
        rig.shared.poll_once(&rig.shared_dir).await;
        let (after, watched_after) = buyers(&rig, source, &conditions).await;
        assert!(after.is_disjoint(&before) && !after.is_empty(), "{source}: {after:?}");
        assert_eq!(watched_after, after, "{source}");
    }
}

#[tokio::test]
async fn a_shared_bar_stage_is_reused_across_flow_values_but_not_across_flow_positions() {
    let rig = rig().await;
    let bars = [value_close("D", 9_800, None), never()];
    let first = run(&rig, &[bars[0].clone(), bars[1].clone(), program(1, 0)], &[1]).await;
    assert!(!first.rows.is_empty() && first.rows.iter().all(|row| row.matched_conditions == [0, 2]));
    let after_first = rig.screener.bar_stage_reuse().unwrap();

    let other_value = run(&rig, &[bars[0].clone(), bars[1].clone(), program(1, -200)], &[1]).await;
    assert!(other_value.rows.len() > first.rows.len() && codes(&other_value).is_superset(&codes(&first)));
    assert_eq!(rig.screener.bar_stage_reuse().unwrap().hits, after_first.hits + 1);

    let in_front = run(&rig, &[program(1, 0), bars[0].clone(), bars[1].clone(), always_daily()], &[2]).await;
    let behind = run(&rig, &[bars[0].clone(), bars[1].clone(), always_daily(), program(1, 0)], &[2]).await;
    assert_eq!(codes(&in_front), codes(&first));
    assert_eq!(codes(&behind), codes(&first));
    assert!(in_front.rows.iter().all(|row| row.matched_conditions == [0, 1, 3]));
    assert!(behind.rows.iter().all(|row| row.matched_conditions == [0, 2, 3]));
}

#[derive(Clone, Copy)]
enum Past {
    CloseAtLeast(u64),
    WeekCloseAtLeast(u64),
    NewHigh(usize),
    Up,
    CapAtLeast(u64),
    Program(i64),
}

impl Past {
    fn value(self) -> Value {
        match self {
            Past::CloseAtLeast(min) => value_close("D", min, None),
            Past::WeekCloseAtLeast(min) => value_close("W", min, None),
            Past::NewHigh(n) => new_high_close(n as u32, 1),
            Past::Up => up_on("D"),
            Past::CapAtLeast(min) => cap(min),
            Past::Program(min) => program(1, min),
        }
    }

    fn bars_needed(self) -> usize {
        match self {
            Past::CloseAtLeast(_) | Past::WeekCloseAtLeast(_) => 1,
            Past::NewHigh(n) => n,
            Past::Up => 2,
            Past::CapAtLeast(_) | Past::Program(_) => 0,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Missing {
    NoData,
    HistoryShort,
    ListedTooShort,
}

fn short_of_bars(stock: &Fixture, day: usize, condition: Past) -> Option<Missing> {
    let needed = condition.bars_needed();
    if needed == 0 || matches!(condition, Past::WeekCloseAtLeast(_)) {
        return None;
    }
    if day + 1 < stock.listed + needed {
        return Some(Missing::ListedTooShort);
    }
    (day + 1 - stock.first_bar < needed).then_some(Missing::HistoryShort)
}

fn holds_on(rig: &Rig, stock: &Fixture, day: usize, condition: Past) -> Result<bool, Missing> {
    if let Some(why) = short_of_bars(stock, day, condition) {
        return Err(why);
    }
    let close = stock.closes[day];
    Ok(match condition {
        Past::CloseAtLeast(min) | Past::WeekCloseAtLeast(min) => close >= min,
        Past::NewHigh(n) => close == *stock.closes[day + 1 - n..=day].iter().max().unwrap(),
        Past::Up => 2 * close > close + stock.closes[day - 1],
        Past::CapAtLeast(min) => close * stock.shares >= min,
        Past::Program(min) => {
            if day < MICRO_FROM {
                return Err(Missing::NoData);
            }
            rig.flows.get(&(stock.code.clone(), day)).is_some_and(|flow| flow.program_million >= min)
        }
    })
}

#[derive(Default, Debug, PartialEq, Eq)]
struct PastOutcome {
    rows: BTreeMap<(String, String), (Vec<u32>, usize)>,
    no_data: u32,
    listed_too_short: u32,
    history_short: u32,
}

fn expected_history(rig: &Rig, conditions: &[Past], or_with_previous: &[u32], from: usize) -> PastOutcome {
    let clauses = groups(conditions.len(), or_with_previous);
    let alone: Vec<usize> = clauses.iter().filter(|clause| clause.len() == 1).map(|clause| clause.start).collect();
    let mut outcome = PastOutcome::default();
    for stock in &rig.stocks {
        let first = stock.first_bar.max(from.saturating_sub(1));
        let mut before = false;
        for day in first..TODAY {
            let count = day >= from;
            let judged: Result<Option<Vec<u32>>, Missing> = (|| {
                let standing = alone.iter().filter_map(|&at| short_of_bars(stock, day, conditions[at])).max();
                if let Some(why) = standing {
                    return Err(why);
                }
                if alone.iter().any(|&at| matches!(conditions[at], Past::Program(_)) && day < MICRO_FROM) {
                    return Err(Missing::NoData);
                }
                if !alone.iter().all(|&at| holds_on(rig, stock, day, conditions[at]) == Ok(true)) {
                    return Ok(None);
                }
                let mut matched: Vec<u32> = alone.iter().map(|&at| at as u32).collect();
                let mut unjudged = None;
                for clause in clauses.iter().filter(|clause| clause.len() > 1) {
                    let members: Vec<(usize, Result<bool, Missing>)> = clause.clone().map(|at| (at, holds_on(rig, stock, day, conditions[at]))).collect();
                    let hits: Vec<u32> = members.iter().filter(|(_, held)| *held == Ok(true)).map(|&(at, _)| at as u32).collect();
                    if hits.is_empty() {
                        match members.iter().filter_map(|(_, held)| held.err()).max() {
                            Some(why) => unjudged = unjudged.max(Some(why)),
                            None => return Ok(None),
                        }
                    }
                    matched.extend(hits);
                }
                matched.sort_unstable();
                unjudged.map_or(Ok(Some(matched)), Err)
            })();
            let now = match judged {
                Ok(now) => now,
                Err(why) => {
                    if count {
                        match why {
                            Missing::NoData => outcome.no_data += 1,
                            Missing::ListedTooShort => outcome.listed_too_short += 1,
                            Missing::HistoryShort => outcome.history_short += 1,
                        }
                    }
                    None
                }
            };
            if count
                && !before
                && let Some(matched) = &now
            {
                let matched_up = matched.iter().filter(|&&at| matches!(conditions[at as usize], Past::Up)).count();
                let matched = if or_with_previous.is_empty() { Vec::new() } else { matched.clone() };
                let signals = if or_with_previous.is_empty() { conditions.iter().filter(|c| matches!(c, Past::Up)).count() } else { matched_up };
                outcome.rows.insert((stock.code.clone(), rig.days[day].to_string()), (matched, signals));
            }
            before = now.is_some();
        }
    }
    outcome
}

async fn history(rig: &Rig, conditions: &[Past], or_with_previous: &[u32], from: usize) -> PastOutcome {
    let screen = screen_of(&conditions.iter().map(|c| c.value()).collect::<Vec<_>>(), or_with_previous);
    let request: ScreenerHistoryRequest = serde_json::from_value(json!({"screen": screen, "from": rig.days[from].to_string(), "to": rig.days[TODAY].to_string(), "limit": 50_000})).unwrap();
    let result = match rig.screener.run_history_screen(request, mine(), "operator").await {
        Ok(result) => serde_json::to_value(result).unwrap(),
        Err(_) => panic!("과거 실행 실패"),
    };
    let rows = result["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            let matched = row.get("matchedConditions").map_or_else(Vec::new, |m| m.as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect());
            let signals = row.get("signals").map_or(0, |s| s.as_array().unwrap().len());
            ((row["symbol"].as_str().unwrap().to_owned(), row["day"].as_str().unwrap().to_owned()), (matched, signals))
        })
        .collect();
    let count = |key: &str| result["excluded"][key].as_u64().unwrap_or(0) as u32;
    PastOutcome { rows, no_data: count("noData"), listed_too_short: count("listedTooShort"), history_short: count("historyShort") }
}

#[tokio::test]
async fn past_runs_judge_or_groups_day_by_day_with_their_own_missing_counts() {
    let rig = rig().await;
    run(&rig, &[program(1, 0)], &[]).await;
    let pool = [Past::CloseAtLeast(9_800), Past::WeekCloseAtLeast(9_500), Past::NewHigh(5), Past::NewHigh(20), Past::Up, Past::CapAtLeast(9_000_000_000), Past::Program(0)];
    let mut dice = Dice(31);
    let (mut rows, mut no_data, mut listed, mut history_short) = (0, 0, 0, 0);
    for case in 0..160 {
        let size = 2 + dice.roll(4) as usize;
        let mut chosen: Vec<usize> = Vec::new();
        while chosen.len() < size {
            let k = dice.roll(pool.len() as u64) as usize;
            if !chosen.contains(&k) {
                chosen.push(k);
            }
        }
        let conditions: Vec<Past> = chosen.iter().map(|&k| pool[k]).collect();
        let or_with_previous: Vec<u32> = (1..size as u32).filter(|_| dice.roll(3) != 0).collect();
        let from = [0, 10, 26][case % 3];
        let expected = expected_history(&rig, &conditions, &or_with_previous, from);
        let found = history(&rig, &conditions, &or_with_previous, from).await;
        assert_eq!(found, expected, "case {case}: {chosen:?} or={or_with_previous:?} from={from}");
        rows += expected.rows.len();
        no_data += expected.no_data;
        listed += expected.listed_too_short;
        history_short += expected.history_short;
    }
    assert!(rows > 500 && no_data > 0 && listed > 0 && history_short > 0, "{rows} {no_data} {listed} {history_short}");
}

#[tokio::test]
async fn a_past_run_refuses_a_grouped_condition_it_cannot_judge() {
    let rig = rig().await;
    let conditions = [always_daily(), json!({"kind": "rank", "by": "gain", "within": 10}), always_minute()];
    let request: ScreenerHistoryRequest = serde_json::from_value(json!({"screen": screen_of(&conditions, &[1, 2]), "from": rig.days[0].to_string(), "to": rig.days[TODAY].to_string()})).unwrap();
    let Err(server::screener::HistoryFailure::Refused(refused)) = rig.screener.run_history_screen(request, mine(), "operator").await else { panic!("거절해야 한다") };
    let refused = serde_json::to_value(&refused).unwrap();
    let targets: Vec<u64> = refused["refused"].as_array().unwrap().iter().map(|r| r["target"]["index"].as_u64().unwrap()).collect();
    assert_eq!(targets, [1, 2]);
}

fn funnel_request(conditions: &[Value], or_with_previous: &[u32], past: Option<(KstDate, KstDate)>) -> server::api::ScreenerFunnelRequest {
    let past = past.map(|(from, to)| json!({"from": from.to_string(), "to": to.to_string()}));
    serde_json::from_value(json!({"screen": screen_of(conditions, or_with_previous), "past": past})).unwrap()
}

async fn funnel(rig: &Rig, conditions: &[Value], or_with_previous: &[u32], past: Option<(KstDate, KstDate)>) -> server::api::ScreenerFunnel {
    match rig.screener.funnel(&funnel_request(conditions, or_with_previous, past), mine(), "operator", true).await {
        Ok(funnel) => funnel,
        Err(_) => panic!("조건별 종목 수 실행 실패"),
    }
}

#[tokio::test]
async fn the_funnel_counts_what_is_left_after_each_clause_and_what_one_clause_keeps_out() {
    let rig = rig().await;
    let conditions = [value_close("D", 9_800, None), new_high_close(20, 1), up_on("D"), cap(9_000_000_000)];
    let joined = [2];
    let found = funnel(&rig, &conditions, &joined, None).await;
    let all = codes(&run(&rig, &conditions, &joined).await);
    let first = codes(&run(&rig, &conditions[..1], &[]).await);
    let two = codes(&run(&rig, &conditions[..3], &joined).await);
    let without_first = codes(&run(&rig, &conditions[1..], &[1]).await);
    let without_group = codes(&run(&rig, &[conditions[0].clone(), conditions[3].clone()], &[]).await);
    let shape: Vec<_> = found.steps.iter().map(|step| (step.first, step.last, step.count, step.without)).collect();
    let size = |codes: &BTreeSet<String>| Some(codes.len() as u32);
    assert_eq!(shape, [(0, 0, size(&first), size(&without_first)), (1, 2, size(&two), size(&without_group)), (3, 3, size(&all), size(&two))]);
    for (step, without) in found.steps.iter().zip([&without_first, &without_group, &two]) {
        let near: BTreeSet<String> = step.near.iter().map(|row| row.symbol.0.clone()).collect();
        assert_eq!(near, without.difference(&all).cloned().collect());
    }
    assert!(first.len() > two.len() && without_first.len() > all.len(), "조건마다 걸러지는 종목이 있어야 한다");
}

#[tokio::test]
async fn a_past_funnel_counts_matched_days_without_near_stocks() {
    let rig = rig().await;
    let span = (rig.days[10], rig.days[TODAY]);
    let conditions = [Past::CloseAtLeast(9_800), Past::NewHigh(5)];
    let values: Vec<Value> = conditions.iter().map(|c| c.value()).collect();
    let found = funnel(&rig, &values, &[], Some(span)).await;
    let total = async |chosen: &[Past]| Some(history(&rig, chosen, &[], 10).await.rows.len() as u32);
    let shape: Vec<_> = found.steps.iter().map(|step| (step.count, step.without)).collect();
    assert_eq!(shape, [(total(&conditions[..1]).await, total(&conditions[1..]).await), (total(&conditions).await, total(&conditions[..1]).await)]);
    assert!(found.steps.iter().all(|step| step.near.is_empty()));
    let request = serde_json::from_value(json!({"screen": screen_of(&values, &[]), "from": span.0.to_string(), "to": span.1.to_string(), "limit": 50_000})).unwrap();
    let past = rig.screener.run_history_screen(request, mine(), "operator").await.unwrap_or_else(|_| panic!("과거 실행 실패"));
    let per_day: Vec<_> = past.days.iter().filter(|day| day.count > 0).map(|day| (day.day, day.count)).collect();
    let mut counted = std::collections::BTreeMap::new();
    for row in &past.rows {
        *counted.entry(row.day).or_insert(0u32) += 1;
    }
    assert_eq!(per_day, counted.into_iter().collect::<Vec<_>>());
    assert_eq!(past.days.len(), TODAY - 10, "확정된 거래일은 건수가 없어도 0으로 든다");
    let lone = funnel(&rig, &values[..1], &[], Some(span)).await;
    assert_eq!(lone.steps[0].without, None);
}

#[tokio::test]
async fn day_lines_end_on_the_asked_day_with_the_highest_price_before_it() {
    let rig = rig().await;
    run(&rig, &[always_daily()], &[]).await;
    let day = rig.days[TODAY - 3];
    let code = rig.stocks[0].code.clone();
    let ask = async |level: Value| {
        let request = serde_json::from_value(json!({"rows": [{"symbol": code, "day": day.to_string()}, {"symbol": "999999", "day": day.to_string()}], "level": level})).unwrap();
        rig.screener.day_lines(request).await.unwrap_or_else(|_| panic!("종가 선 실패")).lines
    };
    let lines = ask(json!({"field": "close", "n": 5})).await;
    assert_eq!(lines.len(), 1, "모르는 종목은 뺀다");
    let line = &lines[0];
    assert!(line.last_day.0 <= day && line.closes.len() == line.traded_million_won.len());
    let end = if line.last_day.0 == day { line.closes.len() - 1 } else { line.closes.len() };
    let highest = line.closes[end.saturating_sub(4)..end].iter().copied().fold(f64::MIN, f64::max);
    assert_eq!(line.level, Some(highest));
    assert_eq!(ask(json!({"field": "volume", "n": 5})).await[0].level, None);
    let crowd: Vec<Value> = (0..101).map(|_| json!({"symbol": code, "day": day.to_string()})).collect();
    assert!(rig.screener.day_lines(serde_json::from_value(json!({"rows": crowd})).unwrap()).await.is_err());
}
