use crate::common;

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::response::IntoResponse;
use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, Ohlcv, Price, StockCode, Volume, Weekday};
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::api::{ExcludeKind, Market, Screen, ScreenerHistoryRequest, ScreenerLiveRequest, ScreenerResult};
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::minute::{ClosedPeriodEdition, MemoryClosedProvider};
use server::screener::period::MinutePeriod;
use server::screener::store::{DayBar, Store, Write};
use server::screener::{CUSTOM_TIME_LIMIT, CustomTuning, HistoryFailure, IndicatorSources, Screener};
use server::shared_data::{DataKind, Header, MinuteBar, MinuteInstrument, MinuteVenue, SharedData, SnapshotBody, SnapshotRow, write_snapshot};
use server::shared_reads::ReadFailure;

const RISING: &str = "500001";
const FALLING: &str = "500002";
const TURNING_UP: &str = "500003";
const TURNING_DOWN: &str = "500004";

const AVERAGES: &str = "fast = sma(close, 2)\nslow = sma(close, 4)\nmid = close == 150\nn = param(2, 1, 8)\nup = close > sma(close, n)\n";

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn weekdays(count: usize, through: KstDate) -> Vec<KstDate> {
    let all: Vec<KstDate> = std::iter::successors(Some(day(2025, 1, 1)), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect();
    all[all.len() - count..].to_vec()
}

fn days() -> Vec<KstDate> {
    weekdays(9, day(2026, 12, 3))
}

fn stored_closes() -> [(&'static str, [u64; 8], u64); 4] {
    [
        (RISING, [100, 110, 120, 130, 140, 150, 160, 170], 180),
        (FALLING, [200, 190, 180, 170, 160, 150, 140, 130], 120),
        (TURNING_UP, [200, 190, 180, 170, 160, 150, 140, 130], 200),
        (TURNING_DOWN, [100, 110, 120, 130, 140, 150, 160, 170], 90),
    ]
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

struct Rig {
    _dir: tempfile::TempDir,
    screener: Arc<Screener>,
    today: KstDate,
}

async fn rig() -> Rig {
    let rig = rig_with_product_time_limit().await;
    rig.screener.tune_custom(CustomTuning { limit: Duration::from_secs(600), history_limit: Duration::from_secs(600), ..CustomTuning::default() });
    rig
}

async fn rig_with_product_time_limit() -> Rig {
    let days = days();
    let (stored_days, today) = (&days[..8], days[8]);
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let mut listing: Vec<ScreenerListing> = stored_closes()
        .iter()
        .map(|&(code, ..)| ScreenerListing { code: StockCode::parse(code).unwrap(), name: format!("종목{code}"), listed_on: Some(stored_days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) })
        .collect();
    let etf = StockCode::parse("500009").unwrap();
    listing.push(ScreenerListing { code: etf, name: "미수집ETF".into(), listed_on: Some(stored_days[0]), excludable_as: vec![ExcludeKind::Etf], market: Market::Kosdaq, listed_shares: NonZeroU64::new(1_000_000) });
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(stored_days).unwrap();
    let bars = |closes: [u64; 8]| {
        stored_days
            .iter()
            .zip(closes)
            .map(|(&d, close)| {
                let p = Price::from_centi(close * 100).unwrap();
                DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) }
            })
            .collect::<Vec<_>>()
    };
    let mut writes: Vec<Write> = stored_closes().iter().map(|&(code, closes, _)| Write::Replace { code: StockCode::parse(code).unwrap(), bars: bars(closes) }).collect();
    writes.push(Write::Replace { code: etf, bars: bars([100; 8]) });
    store.write(&writes).unwrap();
    store.set_last_day(stored_days[7]).unwrap();

    let now = kst(today, 10, 5, 20);
    let shared_dir = dir.path().join("shared");
    let row = |code: &str, base: u64, close: u64| SnapshotRow { code: code.to_owned(), day: today.yyyymmdd(), current_won: close, base_won: base, open_won: close, high_won: close, low_won: close, volume: 1_000, traded_million_won: 100, traded_at: Some(now.unix()) };
    let mut rows: Vec<SnapshotRow> = stored_closes().iter().map(|&(code, closes, close)| row(code, closes[7], close)).collect();
    rows.push(row("500009", 100, 100));
    write_snapshot(&shared_dir, Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()), SnapshotBody { closing: false, requested: 5, missing: 0, indices: vec![], stocks: rows }).unwrap();
    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;
    shared_data.minutes.publish_krx_bars(
        today,
        [(RISING, 900, 500), (FALLING, 901, 100)].map(|(code, price, volume)| (StockCode::parse(code).unwrap(), BTreeMap::from([(600_u16, minute_bar(code, 600, f64::from(price), volume))]))),
    );

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));
    let previous = stored_days[7];
    let closed = [MinutePeriod::M1, MinutePeriod::M5]
        .into_iter()
        .fold(MemoryClosedProvider::default(), |provider, period| provider.with_edition(ClosedPeriodEdition::from_stocks(period, Some(previous), [])));
    screener.set_closed_minute_provider(Arc::new(closed));
    Rig { _dir: dir, screener, today }
}

fn custom_on(period: &str, recent: u32, id: &str, name: &str, test: Value) -> Value {
    json!({"kind": "custom_indicator", "period": period, "recentBars": recent, "indicatorId": id, "output": {"from": "variable", "name": name}, "test": test})
}

fn holds(recent: u32, name: &str) -> Value {
    custom_on("D", recent, "mine", name, json!({"kind": "holds"}))
}

fn compared(op: &str, against: Value) -> Value {
    custom_on("D", 1, "mine", "fast", json!({"kind": "compare", "op": op, "against": against}))
}

fn slow_line() -> Value {
    json!({"kind": "output", "output": {"from": "variable", "name": "slow"}})
}

fn close_at_least(min: f64) -> Value {
    json!({"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": min, "max": null})
}

fn screen_of(conditions: Vec<Value>) -> Screen {
    serde_json::from_value(json!({"id": "S1", "name": "시험", "markets": [], "exclude": [], "conditions": conditions})).unwrap()
}

fn owned(entries: &[(&str, &str)]) -> IndicatorSources {
    IndicatorSources::Account(entries.iter().map(|&(id, source)| (id.to_owned(), source.to_owned())).collect())
}

fn mine() -> IndicatorSources {
    owned(&[("mine", AVERAGES)])
}

fn codes(result: &ScreenerResult) -> Vec<&str> {
    let mut codes: Vec<&str> = result.rows.iter().map(|row| row.symbol.0.as_str()).collect();
    codes.sort_unstable();
    codes
}

async fn history_of(screener: &Screener, screen: Screen, sources: IndicatorSources, owner: &str) -> (u16, Value) {
    let days = days();
    let request: ScreenerHistoryRequest = serde_json::from_value(json!({"screen": screen, "from": days[0].to_string(), "to": days[8].to_string()})).unwrap();
    match screener.run_history_screen(request, sources, owner).await {
        Ok(result) => (200, serde_json::to_value(result).unwrap()),
        Err(failure) => {
            let response = match failure {
                HistoryFailure::Api(failure) => failure.into_response(),
                refused => refused.into_response(),
            };
            let status = response.status().as_u16();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (status, serde_json::from_slice(&body).unwrap())
        }
    }
}

fn history_rows(body: &Value) -> Vec<(&str, &str)> {
    let mut rows: Vec<(&str, &str)> = body["rows"].as_array().unwrap_or_else(|| panic!("{body}")).iter().map(|row| (row["symbol"].as_str().unwrap(), row["day"].as_str().unwrap())).collect();
    rows.sort_unstable();
    rows
}

async fn refusal(failure: ReadFailure) -> (u16, String) {
    let response = failure.into_response();
    let status = response.status().as_u16();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    (status, body["error"]["message"].as_str().unwrap().to_owned())
}

impl Rig {
    async fn run(&self, conditions: Vec<Value>, sources: IndicatorSources) -> ScreenerResult {
        self.screener.run_shared_with(&screen_of(conditions), sources).await.unwrap()
    }

    async fn refused(&self, conditions: Vec<Value>, sources: IndicatorSources) -> String {
        let (status, message) = refusal(self.screener.run_shared_with(&screen_of(conditions), sources).await.unwrap_err()).await;
        assert_eq!(status, 400, "{message}");
        message
    }
}

#[tokio::test]
async fn the_four_comparisons_and_a_number_pick_the_stocks_whose_lines_do_so_today() {
    let rig = rig().await;
    for (op, wanted) in [("above", vec![RISING, TURNING_UP]), ("below", vec![FALLING, TURNING_DOWN, "500009"]), ("cross_up", vec![TURNING_UP]), ("cross_down", vec![TURNING_DOWN])] {
        let result = rig.run(vec![compared(op, slow_line())], mine()).await;
        let wanted: Vec<&str> = wanted.into_iter().filter(|&code| op != "below" || code != "500009").collect();
        assert_eq!(codes(&result), wanted, "{op}");
    }
    let above_number = rig.run(vec![compared("above", json!({"kind": "value", "value": 170.0}))], mine()).await;
    assert_eq!(codes(&above_number), vec![RISING]);
}

#[tokio::test]
async fn a_param_override_changes_the_judgment_and_a_bad_one_is_refused_with_the_engines_words() {
    let rig = rig().await;
    assert_eq!(codes(&rig.run(vec![holds(1, "up")], mine()).await), vec![RISING, TURNING_UP]);
    let with = |params: Value| {
        let mut condition = holds(1, "up");
        condition["params"] = params;
        vec![condition]
    };
    assert_eq!(codes(&rig.run(with(json!({"n": 1})), mine()).await), Vec::<&str>::new());
    assert_eq!(rig.refused(with(json!({"m": 3})), mine()).await, "조건식 시험의 1번째 조건: 지표 코드에 `m` 숫자 설정이 없습니다.");
    assert_eq!(rig.refused(with(json!({"n": 9})), mine()).await, "조건식 시험의 1번째 조건: `n`의 값 9는 1부터 8까지여야 합니다.");
    assert_eq!(rig.refused(vec![holds(1, "nothing")], mine()).await, "조건식 시험의 1번째 조건: 지표 코드에 `nothing` 변수가 없습니다.");
    let broken = rig.refused(vec![holds(1, "up")], owned(&[("mine", "up = (close\n")])).await;
    assert!(broken.starts_with("조건식 시험의 1번째 조건: 지표 코드에 오류가 있습니다. "), "{broken}");
}

#[tokio::test]
async fn an_indicator_condition_mixes_with_other_conditions_and_reports_its_matching_bar() {
    let rig = rig().await;
    let days = days();
    let custom_first = rig.run(vec![holds(5, "mid"), close_at_least(150.0)], mine()).await;
    let line_first = rig.run(vec![close_at_least(150.0), holds(5, "mid")], mine()).await;
    assert_eq!(codes(&custom_first), vec![RISING, TURNING_UP]);
    assert_eq!(codes(&line_first), vec![RISING, TURNING_UP]);
    for (custom, line) in custom_first.rows.iter().zip(&line_first.rows) {
        assert_eq!((custom.matched_date.0, line.matched_date.0), (days[5], rig.today));
        assert_eq!(serde_json::to_value(&custom.signals).unwrap(), json!([{"name": "mid", "period": "D", "date": days[5].to_string()}]));
        assert_eq!(custom.signals, line.signals);
    }
    let two = rig.run(vec![compared("cross_up", slow_line()), holds(5, "mid")], mine()).await;
    assert_eq!(two.rows[0].signals.iter().map(|signal| (signal.name.as_str(), signal.date.0)).collect::<Vec<_>>(), [("fast", rig.today), ("mid", days[5])]);
    for period in ["W", "M"] {
        let open_bar = rig.run(vec![custom_on(period, 1, "mine", "fast", json!({"kind": "compare", "op": "above", "against": {"kind": "value", "value": 0.0}}))], mine()).await;
        assert!(!open_bar.rows.is_empty() && open_bar.rows.iter().all(|row| row.signals[0].date.0 == rig.today), "{period} {:?}", open_bar.rows);
    }
    assert_eq!(codes(&rig.run(vec![close_at_least(190.0), holds(5, "mid")], mine()).await), vec![TURNING_UP]);
}

#[tokio::test]
async fn minute_conditions_judge_todays_bars_count_uncovered_stocks_and_give_the_bar_time() {
    let rig = rig().await;
    let sources = owned(&[("vol", "big = volume > 300\n")]);
    let result = rig.run(vec![custom_on("5m", 1, "vol", "big", json!({"kind": "holds"}))], sources).await;
    let at = kst(rig.today, 10, 0, 0).unix();
    assert_eq!(codes(&result), vec![RISING]);
    assert_eq!(result.rows[0].matched_at.map(|t| t.0), Some(at));
    assert_eq!(serde_json::to_value(&result.rows[0].signals).unwrap(), json!([{"name": "big", "period": "5m", "date": rig.today.to_string(), "at": at}]));
    assert_eq!((result.excluded.minute_uncovered, result.excluded.history_short), (1, 2));
}

#[tokio::test]
async fn a_screen_that_the_engine_cannot_judge_is_refused_with_its_own_words() {
    let rig = rig().await;
    for source in ["up = foreign_net > 0\n", "up = tf(\"1W\", close) > close\n", "up = tf(\"15m\", close) > close\n", "up = symbol(\"005930\", close) > close\n"] {
        let wanted = script::compile_indicator(source).unwrap().unscreenable().unwrap();
        assert_eq!(rig.refused(vec![holds(1, "up")], owned(&[("mine", source)])).await, format!("조건식 시험의 1번째 조건: {wanted}"));
    }
}

#[tokio::test]
async fn program_whale_and_vi_indicators_are_refused_on_week_month_and_minute_bars() {
    let rig = rig().await;
    for source in ["up = program_net > 0\n", "up = sum(whale_net, 3) > 0\n", "up = close > 0\nunused = vi_count\n"] {
        let wanted = script::compile_indicator(source).unwrap().day_only().unwrap();
        for period in ["W", "M", "1m", "5m"] {
            let condition = custom_on(period, 1, "mine", "up", json!({"kind": "holds"}));
            assert_eq!(rig.refused(vec![condition], owned(&[("mine", source)])).await, format!("조건식 시험의 1번째 조건: {wanted}"), "{period} {source}");
        }
        rig.run(vec![holds(1, "up")], owned(&[("mine", source)])).await;
    }
}

#[tokio::test]
async fn a_minute_condition_takes_the_retained_bars_exactly_and_refuses_one_more() {
    let rig = rig().await;
    let source = "n = param(5, 1, 2000)\nbyparam = close > sma(close, n)\nliteral = close > sma(close, 762)\nover = close > sma(close, 763)\nshort = close > sma(close, 10)\n";
    let sources = || owned(&[("mine", source)]);
    let condition = |name: &str, recent: u32, params: Value| {
        let mut condition = custom_on("1m", recent, "mine", name, json!({"kind": "holds"}));
        condition["params"] = params;
        vec![condition]
    };
    let refused = |why: &str| format!("조건식 시험의 1번째 조건: 1분봉 조건은 {why}보다 크게 할 수 없습니다");
    rig.run(condition("byparam", 1, json!({"n": 762})), sources()).await;
    assert_eq!(rig.refused(condition("byparam", 1, json!({"n": 763})), sources()).await, refused("`n`의 값을 762"));
    rig.run(condition("literal", 1, json!({})), sources()).await;
    assert_eq!(rig.refused(condition("over", 1, json!({})), sources()).await, refused("지표 코드 4번째 줄의 봉 수를 762"));
    rig.run(condition("short", 753, json!({})), sources()).await;
    assert_eq!(rig.refused(condition("short", 754, json!({})), sources()).await, refused("최근 봉 수를 753"));
}

#[tokio::test]
async fn a_signed_out_visitor_is_told_to_log_in_and_a_screen_without_indicators_needs_nobody() {
    let rig = rig().await;
    let failure = rig.screener.run_shared(&screen_of(vec![holds(1, "up")])).await.unwrap_err();
    assert_eq!(refusal(failure).await, (401, "조건식 시험의 1번째 조건: 내 지표 조건은 로그인해야 찾을 수 있습니다".to_owned()));
    assert_eq!(rig.refused(vec![holds(1, "up")], owned(&[])).await, "조건식 시험의 1번째 조건: 내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요");
    let plain = rig.screener.run_shared(&screen_of(vec![close_at_least(150.0)])).await.unwrap();
    assert_eq!(codes(&plain), vec![RISING, TURNING_UP]);
    assert!(plain.rows.iter().all(|row| row.signals.is_empty()));
}

#[tokio::test]
async fn a_stock_with_fewer_bars_than_the_indicator_needs_is_counted_as_newly_listed() {
    let rig = rig().await;
    let needing = |bars: u32| owned(&[("mine", &format!("up = close >= sma(close, {bars})\n"))]);
    let enough = rig.run(vec![holds(1, "up")], needing(9)).await;
    assert_eq!((enough.excluded.listed_too_short, enough.excluded.history_short, enough.rows.len()), (0, 0, 3));
    let short = rig.run(vec![holds(1, "up")], needing(10)).await;
    assert_eq!((short.excluded.listed_too_short, short.excluded.history_short, short.rows.len()), (5, 0, 0));
}

#[tokio::test]
async fn editing_the_code_changes_the_result_and_the_live_token_and_accounts_never_share() {
    let rig = rig().await;
    let request = |known| ScreenerLiveRequest { screen: screen_of(vec![holds(1, "up")]), known };
    let high = || owned(&[("mine", "up = close > 150\n")]);
    let low = || owned(&[("mine", "up = close < 150\n")]);
    let reworded = || owned(&[("mine", "up = close > 150\n\n")]);
    let first = rig.screener.live_shared_with(&request(None), high()).await.unwrap();
    assert_eq!(codes(first.result.as_ref().unwrap()), vec![RISING, TURNING_UP]);
    let same = rig.screener.live_shared_with(&request(Some(first.token.clone())), high()).await.unwrap();
    assert_eq!((same.token.clone(), same.result), (first.token.clone(), None));
    let edited = rig.screener.live_shared_with(&request(Some(first.token.clone())), low()).await.unwrap();
    assert_ne!(edited.token, first.token);
    assert_eq!(codes(edited.result.as_ref().unwrap()), vec![FALLING, TURNING_DOWN, "500009"]);
    let touched = rig.screener.live_shared_with(&request(Some(first.token.clone())), reworded()).await.unwrap();
    assert_ne!(touched.token, first.token);
    assert_eq!(codes(&rig.run(vec![holds(1, "up")], high()).await), vec![RISING, TURNING_UP]);
    assert_eq!(codes(&rig.run(vec![holds(1, "up")], low()).await), vec![FALLING, TURNING_DOWN, "500009"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_screen_over_the_time_limit_fails_alone_and_is_not_remembered() {
    let rig = rig_with_product_time_limit().await;
    let slowed = Arc::new(AtomicBool::new(true));
    let (entered, waiting) = std::sync::mpsc::channel::<()>();
    let pace = {
        let slowed = slowed.clone();
        move |id: &str| {
            if id == "slow" && slowed.load(Ordering::SeqCst) {
                let _ = entered.send(());
                std::thread::sleep(Duration::from_millis(1_500));
            }
        }
    };
    rig.screener.tune_custom(CustomTuning { limit: Duration::from_secs(1), pace: Some(Arc::new(pace)), ..CustomTuning::default() });
    let slow_screen = vec![custom_on("D", 1, "slow", "up", json!({"kind": "holds"}))];
    let sources = || owned(&[("slow", "up = close > 150\n"), ("mine", AVERAGES)]);
    let slow = {
        let (screener, screen, sources) = (rig.screener.clone(), screen_of(slow_screen.clone()), sources());
        tokio::spawn(async move { screener.run_shared_with(&screen, sources).await })
    };
    tokio::task::spawn_blocking(move || waiting.recv_timeout(Duration::from_secs(10)).unwrap()).await.unwrap();
    assert_eq!(codes(&rig.run(vec![holds(1, "up")], sources()).await), vec![RISING, TURNING_UP]);
    let (status, message) = refusal(slow.await.unwrap().unwrap_err()).await;
    assert_eq!((status, message.as_str()), (400, "내 지표 계산이 시간 한도 1초를 넘어 이 조건식 찾기를 멈췄습니다. 대상 시장을 좁히거나 지표 코드를 줄이세요"));
    slowed.store(false, Ordering::SeqCst);
    assert_eq!(codes(&rig.run(slow_screen, sources()).await), vec![RISING, TURNING_UP]);
}

#[tokio::test]
async fn the_past_search_returns_the_days_an_indicator_first_matched_with_the_variable_and_bar() {
    let rig = rig().await;
    let days: Vec<String> = days().iter().map(ToString::to_string).collect();
    let (status, body) = history_of(&rig.screener, screen_of(vec![holds(5, "mid"), close_at_least(160.0)]), mine(), "me").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(history_rows(&body), [(RISING, days[6].as_str()), (TURNING_DOWN, days[6].as_str())]);
    for row in body["rows"].as_array().unwrap() {
        assert_eq!(row["signals"], json!([{"name": "mid", "period": "D", "date": days[5]}]));
    }
    let week = custom_on("W", 1, "mine", "fast", json!({"kind": "compare", "op": "above", "against": {"kind": "value", "value": 150.0}}));
    let (status, body) = history_of(&rig.screener, screen_of(vec![week, holds(5, "mid")]), mine(), "me").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(history_rows(&body), [(RISING, days[7].as_str()), (FALLING, days[5].as_str()), (TURNING_UP, days[5].as_str()), (TURNING_DOWN, days[7].as_str())]);
    for row in body["rows"].as_array().unwrap() {
        assert_eq!(row["signals"], json!([{"name": "fast", "period": "W", "date": row["day"]}, {"name": "mid", "period": "D", "date": days[5]}]));
    }
    let (status, body) = history_of(&rig.screener, screen_of(vec![close_at_least(150.0)]), IndicatorSources::SignedOut, "me").await;
    assert_eq!(status, 200, "{body}");
    assert!(body["rows"].as_array().unwrap().iter().all(|row| row.get("signals").is_none()), "{body}");
}

#[tokio::test]
async fn the_past_search_refuses_an_indicator_it_cannot_judge_as_the_latest_search_does() {
    let rig = rig().await;
    let cases = [
        (vec![holds(1, "up")], owned(&[])),
        (vec![holds(1, "up")], owned(&[("other", AVERAGES)])),
        (vec![holds(1, "nothing")], mine()),
        (vec![holds(1, "up")], owned(&[("mine", "up = (close\n")])),
        (vec![holds(1, "up")], IndicatorSources::SignedOut),
    ];
    for (conditions, sources) in cases {
        let latest = refusal(rig.screener.run_shared_with(&screen_of(conditions.clone()), sources.clone()).await.unwrap_err()).await;
        let (status, body) = history_of(&rig.screener, screen_of(conditions), sources, "me").await;
        assert_eq!((status, body["error"]["message"].as_str().unwrap()), (latest.0, latest.1.as_str()), "{body}");
    }
    let (status, body) = history_of(&rig.screener, screen_of(vec![custom_on("5m", 1, "mine", "up", json!({"kind": "holds"}))]), mine(), "me").await;
    assert_eq!((status, body["refused"][0]["reason"].as_str()), (422, Some("분봉 조건은 지난 날짜에는 실행할 수 없습니다")), "{body}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_past_search_over_the_indicator_time_limit_fails_alone() {
    let rig = rig_with_product_time_limit().await;
    let slowed = Arc::new(AtomicBool::new(true));
    let (entered, waiting) = std::sync::mpsc::channel::<()>();
    let pace = {
        let slowed = slowed.clone();
        move |id: &str| {
            if id == "slow" && slowed.load(Ordering::SeqCst) {
                let _ = entered.send(());
                std::thread::sleep(Duration::from_millis(1_500));
            }
        }
    };
    rig.screener.tune_custom(CustomTuning { limit: Duration::from_secs(1), pace: Some(Arc::new(pace)), ..CustomTuning::default() });
    let slow_screen = || screen_of(vec![custom_on("D", 1, "slow", "up", json!({"kind": "holds"}))]);
    let sources = || owned(&[("slow", "up = close > 150\n"), ("mine", AVERAGES)]);
    let slow = {
        let (screener, screen, sources) = (rig.screener.clone(), slow_screen(), sources());
        tokio::spawn(async move { history_of(&screener, screen, sources, "slow").await })
    };
    tokio::task::spawn_blocking(move || waiting.recv_timeout(Duration::from_secs(10)).unwrap()).await.unwrap();
    let (status, body) = history_of(&rig.screener, screen_of(vec![close_at_least(150.0)]), sources(), "other").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(codes(&rig.run(vec![holds(1, "up")], sources()).await), vec![RISING, TURNING_UP]);
    let (status, body) = slow.await.unwrap();
    assert_eq!((status, body["error"]["message"].as_str()), (400, Some("과거 실행 시간 한도 1초를 넘어 실행을 멈췄습니다. 기간이나 종목 범위를 줄이세요")), "{body}");
    slowed.store(false, Ordering::SeqCst);
    let (status, body) = history_of(&rig.screener, slow_screen(), sources(), "slow").await;
    assert_eq!(status, 200, "{body}");
    assert!(!history_rows(&body).is_empty(), "{body}");
}

fn flat_stock(code: &str, days: &[KstDate], closes: &[u64]) -> KrxStock {
    let bars = days.iter().zip(closes).map(|(&day, &price)| KrxBar { day, open: price, high: price, low: price, close: price, volume: 1_000, traded_million_won: 10, base: price, adjustment_rate: None }).collect();
    KrxStock { code: code.into(), name: format!("가상{code}"), market_code: "0".into(), company_class_name: String::new(), reg_day: days[0], audit_info: "정상".into(), listed_shares: Some(1_000_000), quoted: true, daily: DailyAnswer::Bars, bars }
}

struct Operator {
    base: String,
    client: reqwest::Client,
}

impl Operator {
    async fn send(&self, method: reqwest::Method, path: &str, body: Value) -> (u16, Value) {
        let response = self.client.request(method, format!("{}{path}", self.base)).header("content-type", "application/json").body(body.to_string()).send().await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
    }

    async fn save(&self, source: &str, revision: i64) {
        let body = json!({"id": "mine", "name": "내 조건", "source": source, "look": {"place": "price", "plots": []}, "revision": revision, "description": ""});
        let (status, answer) = self.send(reqwest::Method::PUT, "/api/setup/custom-indicators/mine", body).await;
        assert_eq!(status, 200, "{answer}");
    }

    async fn run(&self, conditions: Vec<Value>) -> (u16, Value) {
        self.send(reqwest::Method::POST, "/api/screener/run", serde_json::to_value(screen_of(conditions)).unwrap()).await
    }
}

fn operator_hits(body: &Value) -> Vec<&str> {
    body["rows"].as_array().unwrap_or_else(|| panic!("{body}")).iter().map(|row| row["symbol"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn the_operator_server_reads_its_own_indicators_through_edits_deletion_and_restore() {
    let days = days();
    let market = KrxMarket { days: days.clone(), stocks: vec![flat_stock("500001", &days, &[100, 110, 120, 130, 140, 150, 160, 170, 180]), flat_stock("500002", &days, &[200, 190, 180, 170, 160, 150, 140, 130, 120])] };
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    common::support::template_db::seed_market_store(&dir.path().join("run/screener.duckdb"), &market);
    fake.set_krx_market(market);
    for market_sample in ["ka10051", "ka90005"] {
        fake.respond_with(market_sample, 200, json!({"inds_netprps": [], "prm_trde_trnsn": [], "return_code": 0, "return_msg": "정상"}));
    }
    let clock = format!("{}203000", days[8].yyyymmdd());
    let server = Server::spawn_with(&fake, &dir.path().join("run/server.lock"), dir.path(), &[("VALLY_CLOCK_START", OsStr::new(&clock))]);
    let operator = Operator { base: format!("http://{}", server.addr().await), client: common::http_client() };
    server.wait_for_state(|state| *state == server::kiwoom::link::LinkState::Connected).await;
    server.screener().tune_custom(CustomTuning { limit: Duration::from_secs(600), history_limit: Duration::from_secs(600), ..CustomTuning::default() });
    let condition = || vec![holds(1, "up")];
    let missing = "조건식 시험의 1번째 조건: 내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요";

    let (status, body) = operator.run(condition()).await;
    assert_eq!((status, body["error"]["message"].as_str()), (400, Some(missing)));
    let history = json!({"screen": screen_of(condition()), "from": days[0].to_string(), "to": days[8].to_string()});
    let (status, body) = operator.send(reqwest::Method::POST, "/api/screener/history", history.clone()).await;
    assert_eq!((status, body["error"]["message"].as_str()), (400, Some(missing)), "{body}");
    let from_screen = || operator.send(reqwest::Method::POST, "/api/backtest/from-screen", serde_json::to_value(screen_of(condition())).unwrap());
    let (status, body) = from_screen().await;
    assert_eq!((status, body["kind"].as_str(), &body["leftOut"]), (200, Some("nothing"), &json!([{"condition": 1, "reason": "내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요"}])), "{body}");

    operator.save("up = close > 150\n", 1).await;
    let (status, opened) = from_screen().await;
    assert_eq!((status, opened["kind"].as_str(), &opened["leftOut"]), (200, Some("converted"), &json!([])), "{opened}");
    assert!(opened["source"].as_str().is_some_and(|source| source.contains("c1_up = close > 150")), "{opened}");
    let (status, body) = operator.run(condition()).await;
    assert_eq!((status, operator_hits(&body)), (200, vec!["500001"]), "{body}");
    let (status, body) = operator.send(reqwest::Method::POST, "/api/screener/history", history.clone()).await;
    assert_eq!((status, history_rows(&body)), (200, vec![("500001", days[6].to_string().as_str()), ("500002", days[0].to_string().as_str())]), "{body}");
    assert_eq!(body["rows"][0]["signals"], json!([{"name": "up", "period": "D", "date": days[6].to_string()}]));
    let live = |known: Value| json!({"screen": screen_of(vec![holds(1, "up")]), "known": known});
    let (_, first) = operator.send(reqwest::Method::POST, "/api/screener/live", live(Value::Null)).await;
    operator.save("up = close < 150\n", 2).await;
    let (status, body) = operator.run(condition()).await;
    assert_eq!((status, operator_hits(&body)), (200, vec!["500002"]), "{body}");
    let (_, second) = operator.send(reqwest::Method::POST, "/api/screener/live", live(first["token"].clone())).await;
    assert_ne!(first["token"], second["token"]);
    assert_eq!(operator_hits(&second["result"]), vec!["500002"]);
    let (_, edited) = from_screen().await;
    assert_ne!(edited["fingerprint"], opened["fingerprint"], "{edited}");

    let (status, _) = operator.send(reqwest::Method::DELETE, "/api/setup/custom-indicators/mine", Value::Null).await;
    assert!((200..300).contains(&status), "{status}");
    let (status, body) = operator.run(condition()).await;
    assert_eq!((status, body["error"]["message"].as_str()), (400, Some(missing)));
    operator.save("up = close > 150\n", 3).await;
    let (status, body) = operator.run(condition()).await;
    assert_eq!((status, operator_hits(&body)), (200, vec!["500001"]), "{body}");
}

const BENCH_STOCKS: usize = 4_000;
const BENCH_DAYS: usize = 2_500;
const BENCH_RUNS: usize = 11;
const BENCH_SOURCE: &str = "fast = ema(close, 12)\nslow = ema(close, 26)\nline = fast - slow\nsignal = ema(line, 9)\nhot = cross_up(line, signal) and volume > sma(volume, 20)\n";

fn bench_closes(seed: usize, days: usize) -> Vec<u64> {
    let mut state = (seed as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut close = 5_000 + state % 90_000;
    (0..days)
        .map(|_| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            close = (close * (9_700 + (state >> 33) % 601) / 10_000).clamp(1_000, 500_000);
            close
        })
        .collect()
}

struct BenchStore {
    dir: tempfile::TempDir,
    store: Store,
    codes: Vec<StockCode>,
    last_closes: Vec<u64>,
    last_day: KstDate,
    today: KstDate,
}

fn bench_store() -> BenchStore {
    let through = day(2026, 12, 3);
    let all: Vec<KstDate> = std::iter::successors(Some(day(2014, 1, 1)), |d| Some(d.add_days(1))).take_while(|d| *d <= through).filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)).collect();
    let days = &all[all.len() - BENCH_DAYS - 1..];
    let (stored_days, today) = (&days[..BENCH_DAYS], days[BENCH_DAYS]);
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let codes: Vec<StockCode> = (0..BENCH_STOCKS).map(|i| StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap()).collect();
    let listing: Vec<ScreenerListing> = codes.iter().map(|&code| ScreenerListing { code, name: code.as_str().to_owned(), listed_on: Some(stored_days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) }).collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(stored_days).unwrap();
    let mut last_closes = Vec::with_capacity(BENCH_STOCKS);
    for (k, chunk) in codes.chunks(100).enumerate() {
        let writes: Vec<Write> = chunk
            .iter()
            .enumerate()
            .map(|(i, &code)| {
                let closes = bench_closes(k * 100 + i, BENCH_DAYS);
                last_closes.push(*closes.last().unwrap());
                let bars = stored_days
                    .iter()
                    .zip(closes)
                    .enumerate()
                    .map(|(at, (&day, close))| {
                        let p = |won: u64| Price::from_centi(won * 100).unwrap();
                        DayBar { day, ohlcv: Ohlcv::try_new(p(close), p(close + close / 100), p(close - close / 100), p(close), Volume(1_000 + ((at * 7919 + i * 31) % 90_000) as u64)).unwrap(), traded: MillionWon(100) }
                    })
                    .collect();
                Write::Replace { code, bars }
            })
            .collect();
        store.write(&writes).unwrap();
    }
    store.set_last_day(stored_days[BENCH_DAYS - 1]).unwrap();

    BenchStore { dir, store, codes, last_closes, last_day: stored_days[BENCH_DAYS - 1], today }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "전 종목 4,000 × 일봉 2,500 내 지표 조건 시간 계측: VALLY_CARGO_TARGET_DIR=target/bench CARGO_PROFILE_DEV_OPT_LEVEL=3"]
async fn an_indicator_screen_over_the_whole_market_and_its_history_is_timed_without_reuse() {
    let BenchStore { dir, store, codes, last_closes, today, .. } = bench_store();
    let now = kst(today, 10, 0, 0);
    let shared_dir = dir.path().join("shared");
    let rows: Vec<SnapshotRow> = codes
        .iter()
        .zip(&last_closes)
        .enumerate()
        .map(|(i, (code, &last))| {
            let current = last * (99 + (i % 5) as u64) / 100;
            SnapshotRow { code: code.as_str().to_owned(), day: today.yyyymmdd(), current_won: current, base_won: last, open_won: current, high_won: current, low_won: current, volume: 50_000, traded_million_won: 100, traded_at: Some(now.unix()) }
        })
        .collect();
    write_snapshot(&shared_dir, Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()), SnapshotBody { closing: false, requested: BENCH_STOCKS as u32, missing: 0, indices: vec![], stocks: rows }).unwrap();
    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;
    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));
    let judged = Arc::new(AtomicUsize::new(0));
    let counter = judged.clone();
    screener.tune_custom(CustomTuning { limit: Duration::from_secs(120), pace: Some(Arc::new(move |_| {
        counter.fetch_add(1, Ordering::Relaxed);
    })), ..CustomTuning::default() });

    let screen = screen_of(vec![holds(5, "hot")]);
    let sources = |round: usize| owned(&[("mine", &format!("{BENCH_SOURCE}{}", "\n".repeat(round)))]);
    let warm = Instant::now();
    screener.run_shared_with(&screen, sources(0)).await.unwrap();
    eprintln!("[계측] 첫 실행(메모리 판 올리기 포함) {:.0}ms", warm.elapsed().as_secs_f64() * 1_000.0);
    let mut took = Vec::with_capacity(BENCH_RUNS);
    let mut matched = 0;
    for round in 1..=BENCH_RUNS {
        judged.store(0, Ordering::Relaxed);
        let started = Instant::now();
        let result = screener.run_shared_with(&screen, sources(round)).await.unwrap();
        took.push(started.elapsed().as_secs_f64() * 1_000.0);
        assert_eq!(judged.load(Ordering::Relaxed), BENCH_STOCKS);
        assert_eq!((result.universe as usize, result.excluded.history_short, result.excluded.unconfirmed, result.missing_summary), (BENCH_STOCKS, 0, 0, 0));
        matched = result.rows.len();
    }
    assert!(matched > 0 && matched < BENCH_STOCKS, "{matched}");
    assert_eq!(screener.result_reuse().map(|reuse| reuse.hits), Some(0));
    took.sort_by(f64::total_cmp);
    eprintln!(
        "[계측] 내 지표 변수 5개, 종목 {BENCH_STOCKS} × 일봉 {}(저장 {BENCH_DAYS} + 오늘) = 판정 봉 {}개, 캐시 없이 {BENCH_RUNS}회: 중앙값 {:.0}ms, 최소 {:.0}ms, 최대 {:.0}ms, 맞은 종목 {matched}, 코어 {}",
        BENCH_DAYS + 1,
        BENCH_STOCKS * (BENCH_DAYS + 1),
        took[BENCH_RUNS / 2],
        took[0],
        took[BENCH_RUNS - 1],
        std::thread::available_parallelism().map_or(0, |n| n.get()),
    );
    eprintln!("[계측] 모든 값(ms): {:?}", took.iter().map(|ms| ms.round()).collect::<Vec<_>>());
}

const PAST_BENCH_SOURCE: &str = "배수 = param(1.4, 1, 5, step=0.1, label=\"거래량 배수\")\n이평20 = sma(close, 20)\n이평60 = sma(close, 60)\n이평120 = sma(close, 120)\n정배열 = 이평20 > 이평60 and 이평60 > 이평120\n디데이 = 1 if volume >= shift(volume, 1) * 배수 and shift(volume, 1) > 0 else 0\n돌파 = False\nfor k in range(1, 6):\n    돌파 = 돌파 or (shift(디데이, k) > 0 and high > shift(high, k) and volume > shift(volume, k))\n신호 = 정배열 and 돌파\n";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "전 종목 4,000 × 일봉 2,500 내 지표 과거 찾기 2년 시간 계측: VALLY_CARGO_TARGET_DIR=target/bench CARGO_PROFILE_DEV_OPT_LEVEL=3"]
async fn a_two_year_past_search_with_an_indicator_over_the_whole_market_is_timed() {
    let BenchStore { dir: _dir, store, last_day, today, .. } = bench_store();
    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(kst(today, 10, 0, 0)));
    let judged = Arc::new(AtomicUsize::new(0));
    let counter = judged.clone();
    screener.tune_custom(CustomTuning { limit: CUSTOM_TIME_LIMIT, pace: Some(Arc::new(move |_| {
        counter.fetch_add(1, Ordering::Relaxed);
    })), ..CustomTuning::default() });
    let from = KstDate::new(last_day.year() - 2, last_day.month(), last_day.day()).unwrap();

    for (period, name) in [("D", "일봉"), ("W", "주봉")] {
        let screen = screen_of(vec![custom_on(period, 1, "mine", "신호", json!({"kind": "holds"}))]);
        let request: ScreenerHistoryRequest = serde_json::from_value(json!({"screen": screen, "from": from.to_string(), "to": last_day.to_string()})).unwrap();
        let mut took = Vec::with_capacity(BENCH_RUNS);
        let (mut total, mut symbols, mut returned) = (0, 0, 0);
        for round in 0..=BENCH_RUNS {
            judged.store(0, Ordering::Relaxed);
            let started = Instant::now();
            let Ok(result) = screener.run_history_screen(request.clone(), owned(&[("mine", PAST_BENCH_SOURCE)]), "bench").await else {
                panic!("{name} {round}번째 과거 찾기가 실패했습니다({:.0}ms, 판정 종목 {})", started.elapsed().as_secs_f64() * 1_000.0, judged.load(Ordering::Relaxed));
            };
            let elapsed = started.elapsed().as_secs_f64() * 1_000.0;
            assert_eq!(judged.load(Ordering::Relaxed), BENCH_STOCKS);
            (total, symbols, returned) = (result.total, result.symbols, result.rows.len());
            if round > 0 {
                took.push(elapsed);
            }
        }
        took.sort_by(f64::total_cmp);
        eprintln!(
            "[계측] 과거 찾기 {name} 내 지표 조건, 종목 {BENCH_STOCKS} × 일봉 {BENCH_DAYS}, {from}~{last_day}, {BENCH_RUNS}회: 중앙값 {:.0}ms, 최소 {:.0}ms, 최대 {:.0}ms, 맞은 줄 {total}(돌려준 {returned}), 종목 {symbols}, 코어 {}",
            took[BENCH_RUNS / 2],
            took[0],
            took[BENCH_RUNS - 1],
            std::thread::available_parallelism().map_or(0, |n| n.get()),
        );
        eprintln!("[계측] {name} 모든 값(ms): {:?}", took.iter().map(|ms| ms.round()).collect::<Vec<_>>());
        assert!(total > 0);
        assert!(took[BENCH_RUNS / 2] < 5_000.0);
    }
}
