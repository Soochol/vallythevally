use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Venue, Volume};
use serde_json::{Value, json};

use super::condition_code;
use crate::api::{Broker, Condition, MinuteBarMode, MinuteSession, Screen, ScreenerHistorySort, ScreenerMinuteBasis, ScreenerResult};
use crate::backtest_run::tests::open_days;
use crate::kiwoom::wire::{KrxSummary, KrxSummaryValues, MillionWon, ScreenerListing};
use crate::screener::custom::IndicatorSources;
use crate::screener::engine;
use crate::screener::history::run_history;
use crate::screener::memory::Edition;
use crate::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MinuteContext, today_midnight_unix};
use crate::screener::period::MinutePeriod;
use crate::screener::rules::{RunnableScreen, parse_screen};
use crate::screener::store::{DayBar, Store, Write};
use crate::screener::summary::{CollectionBasis, CollectionId, MissingSummary, StockSummary, SummaryBatch};
use crate::screener::to_code::tests::cases;
use crate::screener::Observation;
use crate::shared_data::{DailyMicroLive, MicroLiveRow, MicroLiveVersion, MinuteBar, MinuteBook, MinuteInstrument, MinuteVenue, daily_micro_dir, kst_date_yyyymmdd};

const STORED_DAYS: usize = 640;

type Won = (u64, u64, u64, u64, u64);

struct Fixture {
    _dir: tempfile::TempDir,
    store: Store,
    edition: Edition,
    days: Vec<KstDate>,
    today: KstDate,
    today_bars: BTreeMap<StockCode, Won>,
}

fn code_of(index: usize) -> StockCode {
    StockCode::parse(&format!("{:06}", 300_000 + index)).unwrap()
}

fn roll(state: &mut u64, below: u64) -> u64 {
    *state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
    (*state >> 33) % below
}

fn next_bar(state: &mut u64, previous: u64) -> Won {
    let moved = |state: &mut u64, from: u64, spread: u64| ((from * (100 - spread + roll(state, 2 * spread + 1)) / 100) / 10 * 10).max(1_000);
    let open = if roll(state, 3) == 0 { previous } else { moved(state, previous, 3) };
    let close = if roll(state, 8) == 0 { open } else { moved(state, previous, 6) };
    let high = open.max(close) + roll(state, 3) * 10;
    let low = open.min(close).saturating_sub(roll(state, 3) * 10);
    let volume = 100 * (1 + roll(state, 60)) * if roll(state, 9) == 0 { 4 } else { 1 };
    (open, high, low, close, volume)
}

fn day_bar(day: KstDate, (open, high, low, close, volume): Won) -> DayBar {
    let price = |won: u64| Price::from_centi(won * 100).unwrap();
    DayBar { day, ohlcv: Ohlcv::try_new(price(open), price(high), price(low), price(close), Volume(volume)).unwrap(), traded: MillionWon(volume * close / 100_000 + 1) }
}

fn missing_days(index: usize, at: usize) -> bool {
    let from_end = STORED_DAYS - 1 - at;
    match index {
        18 => at < STORED_DAYS - 1,
        19 => at < STORED_DAYS - 3,
        20 => at < STORED_DAYS - 8,
        21 => at < STORED_DAYS - 21,
        22 => at < STORED_DAYS - 60,
        23 => at < STORED_DAYS - 130,
        24 => (10..40).contains(&from_end),
        25 => (1..6).contains(&from_end),
        26 => from_end == 0,
        27 => (100..200).contains(&from_end),
        28 => at < STORED_DAYS - 90 || (15..25).contains(&from_end),
        _ => false,
    }
}

fn fixture() -> Fixture {
    let mut days = open_days(KstDate::new(2024, 1, 2).unwrap(), STORED_DAYS + 1);
    let today = days.pop().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_with_threads(&dir.path().join("screener.duckdb"), 1).unwrap();
    let mut listing = Vec::new();
    let mut writes = Vec::new();
    let mut today_bars = BTreeMap::new();
    for index in 0..30 {
        let code = code_of(index);
        let mut state = (index as u64 + 3).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut previous = 5_000 + 1_000 * roll(&mut state, 40);
        let mut bars = Vec::new();
        for (at, &day) in days.iter().enumerate() {
            let bar = next_bar(&mut state, previous);
            previous = bar.3;
            if !missing_days(index, at) {
                bars.push(day_bar(day, bar));
            }
        }
        let listed_on = if index == 24 || index == 27 { days[0] } else { bars[0].day };
        listing.push(ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(listed_on), excludable_as: vec![], market: crate::api::Market::Kospi, listed_shares: std::num::NonZeroU64::new(1_000_000) });
        writes.push(Write::Extend { code, bars, reached_origin: true });
        if index != 29 {
            today_bars.insert(code, next_bar(&mut state, previous));
        }
    }
    store.replace_listing(&listing).unwrap();
    store.write(&writes).unwrap();
    store.extend_calendar(&days).unwrap();
    store.set_last_day(*days.last().unwrap()).unwrap();
    let edition = Edition::load(&store).unwrap();
    Fixture { _dir: dir, store, edition, days, today, today_bars }
}

impl Fixture {
    fn batch(&self, with_today: bool) -> (SummaryBatch, Observation) {
        let stored_day = *self.days.last().unwrap();
        let at = KstTime::from_kst_civil(self.today, TimeOfDay::hms(10, 0, 0).unwrap());
        let stocks = self
            .edition
            .stock_codes()
            .map(|&code| {
                let traded = self.today_bars.get(&code).filter(|_| with_today).map(|&bar| {
                    let day = day_bar(self.today, bar);
                    KrxSummary { day: self.today, trade_time: None, base: day.ohlcv.open(), values: KrxSummaryValues::Traded { ohlcv: day.ohlcv, traded: day.traded } }
                });
                (code, StockSummary { received_at: at, result: traded.ok_or(MissingSummary::OtherDate(stored_day)) })
            })
            .collect::<std::collections::HashMap<_, _>>()
            .into_iter()
            .collect();
        let target = if with_today { self.today } else { stored_day.add_days(1) };
        let batch = SummaryBatch { id: CollectionId::next(), basis: CollectionBasis { generation: self.edition.generation(), update_epoch: 1 }, target, broker: Broker::Kiwoom, venue: Venue::Krx, started_at: at, completed_at: at, stocks };
        let observation = if with_today { Observation::Current } else { Observation::PreviousOnly(stored_day) };
        (batch, observation)
    }

    fn latest(&self, screen: &RunnableScreen, with_today: bool, micro: engine::MicroContext<'_>) -> ScreenerResult {
        let (batch, observation) = self.batch(with_today);
        engine::screen(&self.edition, screen, &batch, observation, &self.store, None, micro).unwrap_or_else(|error| panic!("{}", error.into_body().message))
    }

    fn history(&self, screen: &RunnableScreen, from: KstDate) -> (BTreeSet<(String, String)>, crate::api::ScreenerHistoryExcluded) {
        let result = run_history(&self.edition, screen, from, self.today, ScreenerHistorySort::default(), 50_000, &AtomicBool::new(false), None).unwrap_or_else(|_| panic!("과거 찾기 실패"));
        assert!(!result.truncated);
        (result.rows.iter().map(|row| (row.symbol.0.clone(), row.day.0.to_string())).collect(), result.excluded)
    }
}

fn screen_of(conditions: &[Value]) -> Screen {
    serde_json::from_value(json!({"id": "S1", "name": "대조", "markets": [], "exclude": [], "conditions": conditions})).unwrap_or_else(|error| panic!("{error}: {conditions:?}"))
}

fn basic(conditions: &[Value]) -> RunnableScreen {
    basic_joined(conditions, &[])
}

fn basic_joined(conditions: &[Value], or_with_previous: &[u32]) -> RunnableScreen {
    let screen = Screen { or_with_previous: or_with_previous.to_vec(), ..screen_of(conditions) };
    parse_screen(&screen).unwrap().bind(&IndicatorSources::SignedOut).unwrap().unhurried()
}

fn copied(conditions: &[Value]) -> RunnableScreen {
    copied_joined(conditions, &[])
}

fn copied_joined(conditions: &[Value], or_with_previous: &[u32]) -> RunnableScreen {
    let mut sources = BTreeMap::new();
    let custom: Vec<Value> = conditions
        .iter()
        .enumerate()
        .map(|(index, condition)| {
            let parsed: Condition = serde_json::from_value(condition.clone()).unwrap();
            let code = condition_code(&parsed).unwrap_or_else(|why| panic!("{why}: {condition}"));
            let id = format!("c{index}");
            sources.insert(id.clone(), code.source);
            json!({"kind": "custom_indicator", "period": condition.get("period").cloned().unwrap_or(json!("D")), "recentBars": condition.get("recentBars").cloned().unwrap_or(json!(1)), "indicatorId": id, "output": code.output, "test": {"kind": "holds"}, "copiedFrom": condition})
        })
        .collect();
    let screen = Screen { or_with_previous: or_with_previous.to_vec(), ..screen_of(&custom) };
    parse_screen(&screen).unwrap().bind(&IndicatorSources::Account(sources)).unwrap_or_else(|error| panic!("{}: {conditions:?}", error.into_body().message)).unhurried()
}

fn picked(result: &ScreenerResult) -> BTreeSet<(String, String)> {
    result.rows.iter().map(|row| (row.symbol.0.clone(), format!("{:?} {:?}", row.matched_date, row.matched_at))).collect()
}

fn counted(result: &ScreenerResult) -> (u32, u32, u32, u32) {
    (result.excluded.listed_too_short, result.excluded.history_short, result.excluded.unconfirmed, result.excluded.minute_uncovered)
}

const MINUTE_PERIODS: [&str; 7] = ["1m", "3m", "5m", "10m", "15m", "30m", "60m"];

fn closed_count(index: usize) -> usize {
    match index {
        15 => 1,
        16 => 3,
        17 => 9,
        18 => 22,
        19 => 61,
        20 => 131,
        21 | 27 => 0,
        _ => 300,
    }
}

fn minute_data(today: KstDate) -> (MinuteBook, Vec<(MinutePeriod, Arc<ClosedPeriodEdition>)>) {
    let start_of_today = today_midnight_unix(today);
    let mut last_closes = BTreeMap::new();
    let closed = MinutePeriod::ALL
        .into_iter()
        .enumerate()
        .map(|(period_at, period)| {
            let stocks: Vec<ClosedStockBars> = (0..30)
                .map(|index| {
                    let mut state = ((index * 7 + period_at) as u64 + 11).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
                    let mut previous = 5_000 + 1_000 * roll(&mut state, 40);
                    let count = closed_count(index);
                    let bars: Vec<Won> = (0..count)
                        .map(|_| {
                            let bar = next_bar(&mut state, previous);
                            previous = bar.3;
                            bar
                        })
                        .collect();
                    last_closes.insert(index, previous);
                    let won = |take: fn(&Won) -> u64| bars.iter().map(|bar| take(bar) as u32).collect::<Vec<_>>();
                    ClosedStockBars {
                        code: code_of(index),
                        bar_starts: (0..count).map(|at| start_of_today - 3_600 * (count - at) as i64).collect(),
                        open_won: won(|bar| bar.0),
                        high_won: won(|bar| bar.1),
                        low_won: won(|bar| bar.2),
                        close_won: won(|bar| bar.3),
                        volume: bars.iter().map(|bar| bar.4).collect(),
                        value_won: bars.iter().map(|bar| bar.3 * bar.4).collect(),
                    }
                })
                .collect();
            (period, Arc::new(ClosedPeriodEdition::from_stocks(period, Some(today.add_days(-1)), stocks)))
        })
        .collect();
    let book = MinuteBook::new();
    book.publish_krx_bars(
        today,
        (0..30).filter(|&index| index != 26).map(|index| {
            let code = code_of(index);
            let mut state = (index as u64 + 101).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
            let mut previous = last_closes[&index];
            let minutes: BTreeMap<u16, MinuteBar> = (540..=603u16)
                .filter(|&minute| !(usize::from(minute) + index).is_multiple_of(13))
                .map(|minute| {
                    let (open, high, low, close, volume) = next_bar(&mut state, previous);
                    previous = close;
                    let bar = MinuteBar { symbol: code.as_str().to_owned(), instrument: MinuteInstrument::Stock, venue: Some(MinuteVenue::Krx), minute, open: open as f64, high: high as f64, low: low as f64, close: close as f64, volume: volume as i64, value: (close * volume) as i64, trades: 5, first_sec: u32::from(minute) * 60, last_sec: u32::from(minute) * 60 + 40 };
                    (minute, bar)
                })
                .collect();
            (code, minutes)
        }),
    );
    (book, closed)
}

fn on_period(conditions: &[Value], period: &str) -> Vec<Value> {
    conditions
        .iter()
        .map(|condition| {
            let mut condition = condition.clone();
            condition["period"] = json!(period);
            condition
        })
        .collect()
}

fn extra_cases() -> Vec<(&'static str, Vec<Value>)> {
    let d = |kind: &str, recent: u32, rest: Value| {
        let mut object = rest.as_object().unwrap().clone();
        object.insert("kind".into(), json!(kind));
        object.insert("period".into(), json!("D"));
        object.insert("recentBars".into(), json!(recent));
        Value::Object(object)
    };
    let compare = |bar: Value, test: Value| d("price_compare", 1, json!({"left": "close", "bar": bar, "right": "high", "test": test}));
    vec![
        ("신저 거래량", vec![d("new_low", 1, json!({"field": "volume", "n": 3}))]),
        ("신고 거래대금 최근 3", vec![d("new_high", 3, json!({"field": "traded_value", "n": 2}))]),
        ("값 범위 거래대금 양끝", vec![d("value_range", 1, json!({"field": "traded_value", "min": 100000000.0, "max": 900000000.0}))]),
        ("값 범위 시가 하한", vec![d("value_range", 1, json!({"field": "open", "min": 20000.0, "max": null}))]),
        ("등락률 양끝", vec![d("change", 1, json!({"back": 1, "minPct": -2.0, "maxPct": 2.0}))]),
        ("등락률 3봉 양끝", vec![d("change", 2, json!({"back": 3, "minPct": 1.5, "maxPct": 9.0}))]),
        ("3봉 전보다 0.5% 위", vec![compare(json!({"kind": "ago", "bars": 3}), json!({"kind": "above_by", "pct": 0.5}))]),
        ("직전 고가보다 1% 아래", vec![compare(json!({"kind": "previous"}), json!({"kind": "below_by", "pct": 1.0}))]),
        ("RSI 하향", vec![d("rsi", 5, json!({"length": 9, "test": {"kind": "breakout", "value": 50.0, "direction": "down"}}))]),
        ("MACD 신호선 하향", vec![d("macd", 3, json!({"fast": 5, "slow": 9, "signal": 3, "test": {"kind": "signal_cross", "direction": "down"}}))]),
        ("MACD 신호선 아래", vec![d("macd", 1, json!({"fast": 5, "slow": 9, "signal": 3, "test": {"kind": "vs_signal", "side": "below"}}))]),
        ("MACD 0선 상향", vec![d("macd", 5, json!({"fast": 5, "slow": 9, "signal": 3, "test": {"kind": "zero_breakout", "direction": "up"}}))]),
        ("스토캐스틱 하향", vec![d("stochastic", 3, json!({"k": 5, "d": 3, "smooth": 1, "test": {"kind": "cross", "direction": "down"}}))]),
        ("볼린저 아래 선 상향", vec![d("bollinger", 5, json!({"length": 10, "k": 1.5, "test": {"kind": "cross", "band": "lower", "direction": "up"}}))]),
        ("구름 아래", vec![d("ichimoku", 1, json!({"conversion": 3, "base": 5, "spanB": 9, "displacement": 5, "test": {"kind": "cloud", "side": "below"}}))]),
        ("전환선 하향", vec![d("ichimoku", 3, json!({"conversion": 3, "base": 5, "spanB": 9, "displacement": 1, "test": {"kind": "cross", "direction": "down"}}))]),
        ("데드크로스 종가", vec![d("ma_cross", 3, json!({"method": "ema", "fast": null, "slow": 5, "direction": "down"}))]),
        ("이평 EMA 위 고가", vec![d("ma_position", 1, json!({"field": "high", "method": "ema", "length": 5, "side": "above"}))]),
    ]
}

fn all_cases() -> Vec<(&'static str, Vec<Value>)> {
    cases().into_iter().chain(extra_cases()).collect()
}

#[test]
fn every_basic_condition_and_its_code_pick_the_same_stocks_on_daily_weekly_and_monthly_bars() {
    let fx = fixture();
    let mut differing = Vec::new();
    let mut picking = BTreeMap::new();
    let mut compared = 0;
    for period in ["D", "W", "M"] {
        for (label, conditions) in all_cases() {
            for recent in [None, Some(1), Some(4)] {
                let mut conditions = on_period(&conditions, period);
                if let Some(recent) = recent {
                    conditions.iter_mut().for_each(|condition| condition["recentBars"] = json!(recent));
                }
                let (original, copy) = (basic(&conditions), copied(&conditions));
                for with_today in [false, true] {
                    let want = fx.latest(&original, with_today, engine::MicroContext::default());
                    let got = fx.latest(&copy, with_today, engine::MicroContext::default());
                    compared += 1;
                    if !want.rows.is_empty() {
                        *picking.entry(period).or_insert(0) += 1;
                    }
                    if picked(&want) != picked(&got) || counted(&want) != counted(&got) {
                        differing.push(format!("{label} {period} recent={recent:?} today={with_today}: 조건 {:?} {:?} / 코드 {:?} {:?}", picked(&want), counted(&want), picked(&got), counted(&got)));
                    }
                }
            }
        }
    }
    println!("latest compared={compared} non_empty={picking:?} differing={}", differing.len());
    assert!(differing.is_empty(), "{} / {compared}\n{}", differing.len(), differing.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
    for period in ["D", "W", "M"] {
        assert!(picking[period] * 2 >= compared / 3, "{period} 대조가 헛되지 않으려면 절반 넘게 종목을 골라야 한다: {picking:?}");
    }
}

#[test]
fn every_basic_condition_and_its_code_pick_the_same_stocks_on_minute_bars() {
    let fx = fixture();
    let (book, closed) = minute_data(fx.today);
    let now = KstTime::from_kst_civil(fx.today, TimeOfDay::hms(10, 4, 30).unwrap());
    let mut differing = Vec::new();
    let mut picking = BTreeMap::new();
    let mut compared = 0;
    for period in MINUTE_PERIODS {
        for (label, conditions) in all_cases() {
            for recent in [None, Some(4)] {
                let mut conditions = on_period(&conditions, period);
                if let Some(recent) = recent {
                    conditions.iter_mut().for_each(|condition| condition["recentBars"] = json!(recent));
                }
                let (original, copy) = (basic(&conditions), copied(&conditions));
                for mode in [MinuteBarMode::Confirmed, MinuteBarMode::Current] {
                    let context = MinuteContext {
                        session: MinuteSession::Open,
                        mode,
                        now,
                        today: fx.today,
                        live: book.krx_snapshot(),
                        closed: closed.clone(),
                        requires_quotes: false,
                        quote_live: None,
                        closed_quotes: Vec::new(),
                        basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
                    };
                    let run = |screen: &RunnableScreen| {
                        let (batch, observation) = fx.batch(true);
                        engine::screen(&fx.edition, screen, &batch, observation, &fx.store, Some(&context), engine::MicroContext::default()).unwrap_or_else(|error| panic!("{label} {period}: {}", error.into_body().message))
                    };
                    let (want, got) = (run(&original), run(&copy));
                    compared += 1;
                    if !want.rows.is_empty() {
                        *picking.entry(period).or_insert(0) += 1;
                    }
                    if picked(&want) != picked(&got) || counted(&want) != counted(&got) {
                        differing.push(format!("{label} {period} recent={recent:?} {mode:?}: 조건 {:?} {:?} / 코드 {:?} {:?}", picked(&want), counted(&want), picked(&got), counted(&got)));
                    }
                }
            }
        }
    }
    println!("minute compared={compared} non_empty={picking:?} differing={}", differing.len());
    assert!(differing.is_empty(), "{} / {compared}\n{}", differing.len(), differing.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
    for period in MINUTE_PERIODS {
        assert!(picking[period] * 2 >= compared / 7, "{period} {picking:?}");
    }
}

type MicroRow = (KstDate, StockCode, Option<i64>, Option<i64>, Option<i32>);

const MICRO_DAYS: usize = 150;

fn ingest_micro(store: &Store, shared: &Path, rows: &[MicroRow], ingest: bool) {
    let micro_dir = daily_micro_dir(shared);
    std::fs::create_dir_all(&micro_dir).unwrap();
    let cell = |value: Option<i64>| value.map_or("NULL".to_string(), |value| value.to_string());
    let mut by_date: BTreeMap<u32, Vec<String>> = BTreeMap::new();
    for &(day, symbol, whale, program, vi) in rows {
        let date = kst_date_yyyymmdd(day);
        by_date.entry(date).or_default().push(format!("({date}, '{}', {}, {}, 0, 0, 0, {}, 0)", symbol.as_str(), cell(whale), cell(program), cell(vi.map(i64::from))));
    }
    for (date, values) in by_date {
        let conn = duckdb::Connection::open_in_memory().unwrap();
        let path = micro_dir.join(format!("{date}.parquet")).to_string_lossy().replace('\'', "''");
        conn.execute_batch(&format!(
            "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER); INSERT INTO tmp VALUES {}; COPY tmp TO '{path}' (FORMAT PARQUET);",
            values.join(", ")
        ))
        .unwrap();
    }
    if ingest {
        store.ingest_daily_micro(shared).unwrap();
    }
}

fn micro_day_rows(state: &mut u64, day: KstDate) -> Vec<MicroRow> {
    let mut rows = Vec::new();
    for index in 0..30 {
        if roll(state, 6) == 0 {
            continue;
        }
        let amount = |state: &mut u64| (roll(state, 8) != 0).then(|| (roll(state, 161) as i64 - 80) * 100_000);
        let (whale, program) = (amount(state), amount(state));
        let vi = (roll(state, 8) != 0).then(|| if roll(state, 3) == 0 { 1 + roll(state, 3) as i32 } else { 0 });
        rows.push((day, code_of(index), whale, program, vi));
    }
    rows
}

fn boundary_rows(day: KstDate, rows: &mut Vec<MicroRow>) {
    for (index, won) in [(0, 300_000_i64), (1, 299_999), (2, 300_001), (3, -300_000)] {
        rows.retain(|row| !(row.0 == day && row.1 == code_of(index)));
        rows.push((day, code_of(index), Some(won), Some(won), Some(1)));
    }
}

fn micro_rows_of(fx: &Fixture) -> Vec<MicroRow> {
    let mut state = 0x5EED_u64;
    let mut rows = Vec::new();
    for (at, &day) in fx.days.iter().enumerate().skip(fx.days.len() - MICRO_DAYS) {
        if at == fx.days.len() - 40 {
            continue;
        }
        let mut one = micro_day_rows(&mut state, day);
        if at + 5 >= fx.days.len() {
            boundary_rows(day, &mut one);
        }
        rows.extend(one);
    }
    rows
}

fn live_of(day: KstDate) -> DailyMicroLive {
    let mut state = 0xBEEF_u64;
    let rows = (0..30)
        .filter(|index| index % 4 != 3)
        .map(|index| {
            let amount = |state: &mut u64| (roll(state, 161) as i64 - 80) * 100_000;
            let (program_net_won, whale_net_won) = (amount(&mut state), amount(&mut state));
            (code_of(index), MicroLiveRow { program_net_won, program_recv_ms: 1, whale_net_won, vi_count: roll(&mut state, 3) as u32 })
        })
        .collect();
    DailyMicroLive { version: MicroLiveVersion { date: kst_date_yyyymmdd(day), updated_at_ms: 1, fingerprint: 1 }, rows }
}

fn micro_cases() -> Vec<(String, Vec<Value>, Vec<u32>)> {
    let bounds = [
        (json!(0.0), Value::Null),
        (Value::Null, json!(0.0)),
        (json!(-3.5), json!(12.5)),
        (json!(1.5), Value::Null),
        (Value::Null, json!(1.5)),
        (json!(1.5), json!(1.5)),
        (json!(-20.0), json!(-0.1)),
    ];
    let mut cases = Vec::new();
    for days in [1, 5, 20, 60] {
        for kind in ["program_net_buy", "whale_net_buy"] {
            for (min, max) in &bounds {
                cases.push((format!("{kind} {days} {min} {max}"), vec![json!({"kind": kind, "days": days, "minMillionWon": min, "maxMillionWon": max})], vec![]));
            }
        }
        for count in [1, 4] {
            cases.push((format!("vi {days} {count}"), vec![json!({"kind": "vi_triggered", "days": days, "minCount": count})], vec![]));
        }
    }
    let high = json!({"kind": "new_high", "period": "D", "recentBars": 3, "field": "high", "n": 20});
    let weekly = json!({"kind": "ma_position", "period": "W", "recentBars": 1, "field": "close", "method": "sma", "length": 5, "side": "above"});
    let program = json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 0.0, "maxMillionWon": null});
    let whale = json!({"kind": "whale_net_buy", "days": 3, "minMillionWon": 1.0, "maxMillionWon": null});
    cases.push(("프로그램과 신고가".into(), vec![program.clone(), high.clone()], vec![]));
    cases.push(("프로그램 또는 고래".into(), vec![program.clone(), whale.clone()], vec![1]));
    cases.push(("주봉 이평과 고래".into(), vec![weekly.clone(), whale.clone()], vec![]));
    cases.push(("신고가와 프로그램".into(), vec![high.clone(), program.clone()], vec![]));
    cases.push(("프로그램 또는 신고가".into(), vec![program.clone(), high.clone()], vec![1]));
    cases.push(("주봉 이평과, 고래 또는 신고가".into(), vec![weekly, whale, high], vec![2]));
    cases
}

fn assert_same_latest(label: &str, fx: &Fixture, micro: impl Fn() -> engine::MicroContext<'static>, store: &Store, compared: &mut usize, non_empty: &mut usize, differing: &mut Vec<String>) {
    for (name, conditions, joined) in micro_cases() {
        let (original, copy) = (basic_joined(&conditions, &joined), copied_joined(&conditions, &joined));
        for with_today in [false, true] {
            let run = |screen: &RunnableScreen| {
                let (batch, observation) = fx.batch(with_today);
                engine::screen(&fx.edition, screen, &batch, observation, store, None, micro()).unwrap_or_else(|error| panic!("{name}: {}", error.into_body().message))
            };
            let (want, got) = (run(&original), run(&copy));
            *compared += 1;
            *non_empty += usize::from(!want.rows.is_empty());
            if picked(&want) != picked(&got) || counted(&want) != counted(&got) {
                differing.push(format!("{label} {name} today={with_today}: 조건 {:?} {:?} / 코드 {:?} {:?}", picked(&want), counted(&want), picked(&got), counted(&got)));
            }
        }
    }
}

#[test]
fn program_whale_and_vi_conditions_and_their_code_pick_the_same_stocks_from_stored_live_and_changed_files() {
    let mut fx = fixture();
    let shared: &'static Path = Box::leak(fx._dir.path().join("shared").into_boxed_path());
    let mut rows = micro_rows_of(&fx);
    ingest_micro(&fx.store, shared, &rows, true);
    fx.edition = Edition::load(&fx.store).unwrap();
    let live: &'static DailyMicroLive = Box::leak(Box::new(live_of(fx.today)));
    let (mut compared, mut non_empty, mut differing) = (0, 0, Vec::new());

    assert_same_latest("저장", &fx, engine::MicroContext::default, &fx.store, &mut compared, &mut non_empty, &mut differing);
    assert_same_latest("실시간", &fx, || engine::MicroContext { live: Some(live), shared_dir: None }, &fx.store, &mut compared, &mut non_empty, &mut differing);

    let copy = fx._dir.path().join("copy.duckdb");
    fx.store.export_copy(&copy).unwrap();
    let reader = Store::open_read_only(&copy).unwrap();
    let mut state = 0xC0DE_u64;
    let changed_day = fx.days[fx.days.len() - 2];
    let mut changed = micro_day_rows(&mut state, changed_day);
    changed.extend(micro_day_rows(&mut state, *fx.days.last().unwrap()));
    std::thread::sleep(std::time::Duration::from_millis(20));
    ingest_micro(&fx.store, shared, &changed, false);
    assert_same_latest("바뀐 파일", &fx, || engine::MicroContext { live: Some(live), shared_dir: Some(shared) }, &reader, &mut compared, &mut non_empty, &mut differing);

    rows.extend(micro_day_rows(&mut state, fx.today));
    ingest_micro(&fx.store, shared, &rows, true);
    fx.edition = Edition::load(&fx.store).unwrap();
    assert_same_latest("오늘 확정", &fx, || engine::MicroContext { live: Some(live), shared_dir: None }, &fx.store, &mut compared, &mut non_empty, &mut differing);

    let mut late = micro_day_rows(&mut state, changed_day);
    late.extend(micro_day_rows(&mut state, fx.days[fx.days.len() - 41]));
    std::thread::sleep(std::time::Duration::from_millis(20));
    ingest_micro(&fx.store, shared, &late, true);
    assert_same_latest("메모리에 올리기 전", &fx, || engine::MicroContext { live: Some(live), shared_dir: None }, &fx.store, &mut compared, &mut non_empty, &mut differing);
    let refreshed = fx.store.micro_refresh(fx.edition.micro_files(), fx.today, None, None).unwrap();
    assert!(refreshed.rows.iter().all(|(day, ..)| *day == fx.today || late.iter().any(|row| row.0 == *day)));

    println!("micro latest compared={compared} non_empty={non_empty} differing={}", differing.len());
    assert!(differing.is_empty(), "{} / {compared}\n{}", differing.len(), differing.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
    assert!(non_empty * 5 >= compared * 4, "{non_empty}/{compared}");
}

#[test]
fn program_whale_and_vi_conditions_and_their_code_find_the_same_past_days() {
    let mut fx = fixture();
    let shared = fx._dir.path().join("shared");
    ingest_micro(&fx.store, &shared, &micro_rows_of(&fx), true);
    fx.edition = Edition::load(&fx.store).unwrap();
    let from = fx.days[fx.days.len() - MICRO_DAYS - 20];
    let (mut compared, mut non_empty, mut no_data, mut differing) = (0, 0, 0, Vec::new());
    for (name, conditions, joined) in micro_cases() {
        let want = fx.history(&basic_joined(&conditions, &joined), from);
        let got = fx.history(&copied_joined(&conditions, &joined), from);
        compared += 1;
        non_empty += usize::from(!want.0.is_empty());
        no_data += usize::from(want.1.no_data > 0);
        if want != got {
            let only_basic: Vec<_> = want.0.difference(&got.0).take(4).collect();
            let only_code: Vec<_> = got.0.difference(&want.0).take(4).collect();
            differing.push(format!("{name}: 조건만 {only_basic:?} {:?} / 코드만 {only_code:?} {:?}", want.1, got.1));
        }
    }
    println!("micro history compared={compared} non_empty={non_empty} no_data={no_data} differing={}", differing.len());
    assert!(differing.is_empty(), "{} / {compared}\n{}", differing.len(), differing.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
    assert!(non_empty * 5 >= compared * 4 && no_data * 2 >= compared, "{non_empty} {no_data}/{compared}");
}

#[test]
fn every_basic_condition_and_its_code_find_the_same_past_days() {
    let fx = fixture();
    let from = fx.days[fx.days.len() - 120];
    let mut differing = Vec::new();
    let mut non_empty = 0;
    let mut compared = 0;
    for period in ["D", "W", "M"] {
        for (label, conditions) in all_cases() {
            let conditions = on_period(&conditions, period);
            let want = fx.history(&basic(&conditions), from);
            let got = fx.history(&copied(&conditions), from);
            compared += 1;
            non_empty += usize::from(!want.0.is_empty());
            if want != got {
                let only_basic: Vec<_> = want.0.difference(&got.0).take(4).collect();
                let only_code: Vec<_> = got.0.difference(&want.0).take(4).collect();
                differing.push(format!("{label} {period}: 조건만 {only_basic:?} {:?} / 코드만 {only_code:?} {:?}", want.1, got.1));
            }
        }
    }
    println!("history compared={compared} non_empty={non_empty} differing={}", differing.len());
    assert!(differing.is_empty(), "{} / {compared}\n{}", differing.len(), differing.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
    assert!(non_empty * 4 >= compared * 3, "{non_empty}/{compared}");
}

#[test]
fn the_code_ends_on_its_output_line_so_typing_at_the_end_continues_it() {
    for (label, conditions) in all_cases() {
        for condition in conditions {
            let code = condition_code(&serde_json::from_value(condition).unwrap()).unwrap();
            let last = code.source.split('\n').next_back().unwrap();
            assert!(last.starts_with(&format!("{} = ", code.output.name)), "{label}: {last:?}");
        }
    }
}

#[test]
fn a_code_judged_on_flow_finds_the_first_days_of_the_calendar_like_the_condition() {
    let mut fx = fixture();
    let shared = fx._dir.path().join("shared");
    let rows: Vec<MicroRow> = fx.days.iter().take(60).map(|&day| (day, code_of(0), Some(1_000_000), Some(1_000_000), Some(1))).collect();
    ingest_micro(&fx.store, &shared, &rows, true);
    fx.edition = Edition::load(&fx.store).unwrap();
    for condition in [
        json!({"kind": "program_net_buy", "days": 20, "minMillionWon": 0.0, "maxMillionWon": null}),
        json!({"kind": "whale_net_buy", "days": 20, "minMillionWon": 0.0, "maxMillionWon": null}),
        json!({"kind": "vi_triggered", "days": 20, "minCount": 1}),
    ] {
        let conditions = [condition];
        let want = fx.history(&basic(&conditions), fx.days[0]);
        assert!(want.0.iter().any(|(_, day)| *day == fx.days[0].to_string()), "{conditions:?}");
        assert_eq!(want, fx.history(&copied(&conditions), fx.days[0]), "{conditions:?}");
    }
}

#[test]
fn a_flow_code_beside_a_minute_condition_counts_the_same_stocks_without_history() {
    let mut fx = fixture();
    let shared = fx._dir.path().join("shared");
    ingest_micro(&fx.store, &shared, &micro_rows_of(&fx), true);
    fx.edition = Edition::load(&fx.store).unwrap();
    let (book, closed) = minute_data(fx.today);
    let conditions = [
        json!({"kind": "vi_triggered", "days": 3, "minCount": 1}),
        json!({"kind": "ma_position", "period": "60m", "recentBars": 2, "field": "close", "method": "sma", "length": 100, "side": "above"}),
    ];
    let context = MinuteContext {
        session: MinuteSession::Open,
        mode: MinuteBarMode::Confirmed,
        now: KstTime::from_kst_civil(fx.today, TimeOfDay::hms(10, 4, 30).unwrap()),
        today: fx.today,
        live: book.krx_snapshot(),
        closed,
        requires_quotes: false,
        quote_live: None,
        closed_quotes: Vec::new(),
        basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
    };
    let run = |screen: &RunnableScreen| {
        let (batch, observation) = fx.batch(true);
        engine::screen(&fx.edition, screen, &batch, observation, &fx.store, Some(&context), engine::MicroContext::default()).unwrap_or_else(|error| panic!("{}", error.into_body().message))
    };
    let (want, got) = (run(&basic(&conditions)), run(&copied(&conditions)));
    assert!(counted(&want).1 > 0);
    assert_eq!((picked(&want), counted(&want)), (picked(&got), counted(&got)));
}
