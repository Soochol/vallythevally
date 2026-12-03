mod common;

use std::ffi::OsStr;
use std::num::NonZeroU64;
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::time::{Duration, Instant};

use common::support::krx::KrxMarket;
use common::{ScriptedTransport, Server};
use domain::{KstDate, Ohlcv, Price, StockCode, Volume, Weekday};
use serde_json::{Value, json};
use server::api::Market;
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::memory::Edition;
use server::screener::store::{DayBar, Store, Write};

const STOCKS: usize = 3_960;
const HISTORY_BARS: usize = 1_000;
const QUOTES_PER_CALL: usize = 100;
const QUOTE_CALLS_PER_RUN: usize = STOCKS.div_ceil(QUOTES_PER_CALL);
const QUOTE_REPLY_DELAY: Duration = Duration::from_millis(12);
const LIVE_PER_SECOND_LIMIT: usize = 5;
const LIVE_WINDOW_WITH_MARGIN: Duration = Duration::from_millis(1_050);
const CONCURRENT_JUDGMENTS: [usize; 4] = [1, 2, 4, 8];
const JOIN_SETTLE: Duration = Duration::from_secs(1);
const QUOTE_API: &str = "ka10095";

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(day: KstDate, hhmmss: &str) -> String {
    format!("{}{hhmmss}", day.yyyymmdd())
}

fn last_open_days(count: usize, through: KstDate) -> Vec<KstDate> {
    let all: Vec<KstDate> = std::iter::successors(Some(day(2010, 1, 1)), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect();
    all[all.len() - count..].to_vec()
}

fn random_walk(seed: u64, days: &[KstDate]) -> Vec<DayBar> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut next = move |below: u64| {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) % below
    };
    let price = |centi: u64| Price::from_centi(centi).unwrap();
    let mut close = 500_000 + next(5_000_000);
    days.iter()
        .map(|&day| {
            let open = close;
            close = (close * (9_700 + next(601)) / 10_000).max(1_000);
            let high = open.max(close) * (10_000 + next(200)) / 10_000;
            let low = open.min(close) * (10_000 - next(200)) / 10_000;
            let volume = if next(100) == 0 { 0 } else { 1_000 + next(1_000_000) };
            DayBar { day, ohlcv: Ohlcv::try_new(price(open), price(high), price(low), price(close), Volume(volume)).unwrap(), traded: MillionWon(volume * close / 100_000_000) }
        })
        .collect()
}

fn code_of(index: usize) -> String {
    format!("{:05}0", 10_000 + index)
}

fn fill_store(path: &Path, days: &[KstDate]) {
    let store = Store::open(path).unwrap();
    let codes: Vec<StockCode> = (0..STOCKS).map(|i| StockCode::parse(&code_of(i)).unwrap()).collect();
    let listing: Vec<ScreenerListing> = codes
        .iter()
        .enumerate()
        .map(|(i, &code)| ScreenerListing {
            code,
            name: format!("가상{}", code.as_str()),
            listed_on: Some(days[0]),
            excludable_as: vec![],
            market: if i % 2 == 0 { Market::Kospi } else { Market::Kosdaq },
            listed_shares: NonZeroU64::new(10_000_000 + i as u64),
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(days).unwrap();
    for (k, chunk) in codes.chunks(100).enumerate() {
        let writes: Vec<Write> = chunk.iter().enumerate().map(|(i, &code)| Write::Replace { code, bars: random_walk((k * 100 + i) as u64, days) }).collect();
        store.write(&writes).unwrap();
    }
    store.set_last_day(*days.last().unwrap()).unwrap();
}

fn quote_row(code: &str, today: KstDate, close: u64) -> Value {
    let bar = common::support::krx::KrxBar { day: today, open: 100, high: close, low: 90, close, volume: 1_000, traded_million_won: 0, base: 100, adjustment_rate: None };
    common::support::summary::row(code, bar, "100000")
}

fn boot(fake: &ScriptedTransport, dir: &Path, clock_start: &str) -> Server {
    Server::spawn_with(fake, &dir.join("run/server.lock"), dir, &[("VALLY_CLOCK_START", OsStr::new(clock_start))])
}

fn new_high(field: &str, n: u32, m: u32) -> Value {
    json!({"kind": "new_high", "period": "D", "field": field, "n": n, "recentBars": m})
}

fn screen_of(conditions: Vec<Value>) -> Value {
    json!({"id": "S1", "name": "계측 조건식", "markets": [], "exclude": [], "conditions": conditions})
}

fn distinct_screen(variant: usize) -> Value {
    screen_of(vec![new_high("high", 100 + 7 * variant as u32, 5), new_high("volume", 20 + variant as u32, 20)])
}

fn no_condition_screen() -> Value {
    screen_of(vec![])
}

struct Api {
    client: reqwest::Client,
    url: String,
}

impl Api {
    async fn of(server: &Server) -> Api {
        Api { client: reqwest::Client::new(), url: format!("http://{}/api/screener/run", server.addr().await) }
    }

    async fn run(&self, screen: &Value) -> (Duration, u16, Value) {
        let started = Instant::now();
        let resp = self.client.post(&self.url).header("content-type", "application/json").body(screen.to_string()).send().await.unwrap();
        let status = resp.status().as_u16();
        let body: Value = serde_json::from_str(&resp.text().await.unwrap()).unwrap();
        (started.elapsed(), status, body)
    }

    async fn run_ok(&self, screen: &Value) -> (Duration, Value) {
        let (took, status, body) = self.run(screen).await;
        assert_eq!(status, 200, "{body}");
        (took, body)
    }
}

fn quote_calls(fake: &ScriptedTransport) -> usize {
    fake.calls().iter().filter(|call| call.api_id == QUOTE_API).count()
}

fn judging_millis(server: &Server, seen: &mut usize) -> Vec<f64> {
    let all: Vec<f64> = server
        .logs()
        .lines()
        .filter_map(|line| line.split("judging_us=").nth(1)?.split_whitespace().next()?.parse::<f64>().ok())
        .map(|micros| micros / 1_000.0)
        .collect();
    let fresh = all[*seen..].to_vec();
    *seen = all.len();
    fresh
}

fn live_quote_time(calls: usize) -> Duration {
    LIVE_WINDOW_WITH_MARGIN * (calls.div_ceil(LIVE_PER_SECOND_LIMIT) as u32 - 1)
}

fn millis(d: Duration) -> f64 {
    d.as_secs_f64() * 1_000.0
}

#[tokio::test]
#[ignore = "4000종목 계측 벤치마크"]
async fn one_screener_run_splits_into_quote_receiving_and_judging_time() {
    let days = last_open_days(HISTORY_BARS, day(2026, 11, 6));
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    std::fs::DirBuilder::new().mode(0o700).create(dir.path().join("run")).unwrap();
    let path = dir.path().join("run/screener.duckdb");
    let stored = days.clone();
    let filling = Instant::now();
    tokio::task::spawn_blocking(move || fill_store(&path, &stored)).await.unwrap();
    eprintln!("[계측] 저장소 {STOCKS}종목 × {HISTORY_BARS}일봉을 {:?}에 채웠다", filling.elapsed());
    let loading_path = dir.path().join("run/screener.duckdb");
    let (loading, edition) = tokio::task::spawn_blocking(move || {
        let store = Store::open(&loading_path).unwrap();
        let started = Instant::now();
        (started, Edition::load(&store).unwrap())
    })
    .await
    .map(|(started, edition)| (started.elapsed(), edition))
    .unwrap();
    eprintln!(
        "[계측] 메모리 판 올리기 {:?}: 종목 {STOCKS} × 일봉 {HISTORY_BARS} = 거래 봉 {}개, 일·주·월봉 열과 종목 표가 쓰는 메모리 {} 바이트({:.1} MiB)",
        loading,
        edition.bar_count(),
        edition.bytes(),
        edition.bytes() as f64 / (1024.0 * 1024.0),
    );
    drop(edition);

    let fake = ScriptedTransport::new();
    fake.set_quote_rows((0..STOCKS).map(|i| quote_row(&code_of(i), today, 100)).collect());
    fake.set_krx_market(KrxMarket { days: days.clone(), stocks: vec![] });
    fake.delay(QUOTE_API, QUOTE_REPLY_DELAY);
    let server = boot(&fake, dir.path(), &at(today, "100000"));
    let api = Api::of(&server).await;

    let mut seen = 0;
    let (first, _) = api.run_ok(&no_condition_screen()).await;
    eprintln!("[계측] 서버를 켠 뒤 첫 실행(메모리 판을 올리는 시간이 들 수 있다): {:.0}ms, 서버가 잰 판정 {:?}ms", millis(first), judging_millis(&server, &mut seen));

    let before = quote_calls(&fake);
    let (collecting_probe, probe) = api.run_ok(&no_condition_screen()).await;
    let calls_per_run = quote_calls(&fake) - before;
    assert_eq!(calls_per_run, QUOTE_CALLS_PER_RUN, "실행 한 번의 StockQuotes 호출 수는 종목 수를 {QUOTES_PER_CALL}으로 나눠 올림한 값이다");
    assert_eq!(probe["universe"], json!(STOCKS));
    assert_eq!(probe["missingSummary"], 0);
    let injected = QUOTE_REPLY_DELAY * calls_per_run as u32;
    assert!(collecting_probe >= injected, "주입한 지연 {injected:?}보다 빠를 수 없다: {collecting_probe:?}");
    judging_millis(&server, &mut seen);

    let before = quote_calls(&fake);
    let (judged_run, result) = api.run_ok(&distinct_screen(0)).await;
    assert_eq!(quote_calls(&fake) - before, QUOTE_CALLS_PER_RUN, "연달아 실행하면 다시 받는다. 호출 수가 두 배다");
    assert_eq!(quote_calls(&fake), 3 * QUOTE_CALLS_PER_RUN);
    assert!(result["rows"].as_array().is_some_and(|rows| !rows.is_empty()), "판정이 실제로 돌았다면 맞는 종목이 있다");
    eprintln!(
        "[계측] 종목 {STOCKS}, 실행당 StockQuotes {calls_per_run}회, 응답당 주입 지연 {QUOTE_REPLY_DELAY:?} → 주입 합 {injected:?}, 시세 받기 실측(조건 없는 실행) {:.0}ms, 실전 대기열(TR당 초당 {LIVE_PER_SECOND_LIMIT}, ADR 0035) 기대 시세 받기 {:?}",
        millis(collecting_probe),
        live_quote_time(calls_per_run) + QUOTE_REPLY_DELAY,
    );
    eprintln!("[계측] 판정(조건 2줄, 서버가 잰 시간) = {:?}ms (전체 실행 {:.0}ms)", judging_millis(&server, &mut seen), millis(judged_run));

    for (round, &concurrent) in CONCURRENT_JUDGMENTS.iter().enumerate() {
        let calls_before = quote_calls(&fake);
        api.run_ok(&no_condition_screen()).await;
        judging_millis(&server, &mut seen);
        let held = fake.hold("수집 합류 대기", |call| call.api_id == QUOTE_API);
        let joining = async {
            held.arrived().await;
            tokio::time::sleep(JOIN_SETTLE).await;
            held.release();
        };
        let runs = futures::future::join_all((0..concurrent).map(|i| {
            let screen = distinct_screen(10 * (round + 1) + i);
            let api = &api;
            async move { api.run_ok(&screen).await }
        }));
        tokio::join!(joining, runs);
        let joined_calls = quote_calls(&fake) - calls_before - QUOTE_CALLS_PER_RUN;
        assert_eq!(joined_calls, QUOTE_CALLS_PER_RUN, "동시 {concurrent}개 실행은 수집 작업 하나를 같이 쓴다. StockQuotes는 한 번분만 간다");
        let each = judging_millis(&server, &mut seen);
        assert_eq!(each.len(), concurrent);
        let slowest = each.iter().cloned().fold(0.0, f64::max);
        eprintln!(
            "[계측] 동시 판정 {concurrent}개(같은 수집 결과를 받아 함께 판정을 시작한다): 판정 하나 평균 {:.0}ms(가장 느린 {slowest:.0}ms), 처리량 {:.2}개/초 (= {concurrent} / 가장 느린 판정)",
            each.iter().sum::<f64>() / each.len() as f64,
            concurrent as f64 / (slowest / 1_000.0),
        );
    }
    server.stop().await;

    for (label, clock) in [("장 마감 뒤 20:30", at(today, "203000")), ("휴장 주말 토요일 10:00", at(day(2026, 11, 7), "100000")), ("휴장 월요일 10:00", at(day(2026, 11, 9), "100000"))] {
        let server = boot(&fake, dir.path(), &clock);
        let api = Api::of(&server).await;
        let before = quote_calls(&fake);
        let (took, status, body) = api.run(&no_condition_screen()).await;
        let calls = quote_calls(&fake) - before;
        assert_eq!((status, calls), (200, QUOTE_CALLS_PER_RUN), "{label}에도 지금 코드는 시세를 다시 받는다: {body}");
        eprintln!("[계측] {label}: 상태 {status}, StockQuotes {calls}회, 실측 {:.0}ms, missingSummary {}, asOf {}, 오류 {}", millis(took), body["missingSummary"], body["asOf"], body["error"]);
        server.stop().await;
    }
}

#[tokio::test]
#[ignore = "분봉 2600종목×780봉 계측 벤치마크"]
async fn minute_screen_over_2600_stocks_meets_time_budget() {
    use std::collections::BTreeMap;
    use std::sync::Arc;
    use domain::{KstTime, TimeOfDay};
    use server::api::{ExcludeKind, Screen};
    use server::clock::{Clock, kst};
    use server::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MemoryClosedProvider};
    use server::screener::period::MinutePeriod;
    use server::shared_data::{DataKind, Header, MinuteBar, MinuteInstrument, MinuteVenue, SharedData, SnapshotBody, SnapshotRow, write_snapshot};

    const COVERED: usize = 2_600;
    const CLOSED_BARS: usize = 780;

    let days = last_open_days(120, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();

    let codes: Vec<StockCode> = (0..STOCKS).map(|i| StockCode::parse(&code_of(i)).unwrap()).collect();
    let listing: Vec<ScreenerListing> = codes
        .iter()
        .enumerate()
        .map(|(i, &code)| ScreenerListing {
            code,
            name: format!("가상{}", code.as_str()),
            listed_on: Some(days[0]),
            excludable_as: if i < COVERED { vec![] } else { vec![ExcludeKind::Etf] },
            market: if i % 2 == 0 { Market::Kospi } else { Market::Kosdaq },
            listed_shares: NonZeroU64::new(10_000_000),
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    let stored_days = &days[..days.len() - 1];
    store.extend_calendar(stored_days).unwrap();
    let mut last_closes_won = vec![50_000_u64; STOCKS];
    for (k, chunk) in codes.chunks(200).enumerate() {
        let writes: Vec<Write> = chunk
            .iter()
            .enumerate()
            .map(|(i, &code)| {
                let idx = k * 200 + i;
                let bars = random_walk(idx as u64, stored_days);
                last_closes_won[idx] = (bars.last().unwrap().ohlcv.close().centi() / 100).max(100);
                Write::Replace { code, bars }
            })
            .collect();
        store.write(&writes).unwrap();
    }
    store.set_last_day(prev).unwrap();

    let build_closed = |period: MinutePeriod| {
        let step_secs = i64::from(period.step()) * 60;
        let base_start = KstTime::from_kst_civil(prev, TimeOfDay::hms(15, 30, 0).unwrap()).unix() - (CLOSED_BARS as i64) * step_secs;
        let stocks = (0..COVERED).map(|i| {
            let mut state = (i as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
            let mut price = 10_000_u32 + ((i as u32 * 37) % 90_000);
            let mut bar_starts = Vec::with_capacity(CLOSED_BARS);
            let mut open_won = Vec::with_capacity(CLOSED_BARS);
            let mut high_won = Vec::with_capacity(CLOSED_BARS);
            let mut low_won = Vec::with_capacity(CLOSED_BARS);
            let mut close_won = Vec::with_capacity(CLOSED_BARS);
            let mut volume = Vec::with_capacity(CLOSED_BARS);
            let mut value_won = Vec::with_capacity(CLOSED_BARS);
            for b in 0..CLOSED_BARS {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                let delta = ((state >> 33) % 201) as i32 - 100;
                let o = price;
                let c = (i32::try_from(o).unwrap() + delta).max(1_000) as u32;
                let h = o.max(c) + 50;
                let l = o.min(c).saturating_sub(50).max(500);
                let v = 500 + ((state >> 20) % 50_000);
                bar_starts.push(base_start + (b as i64) * step_secs);
                open_won.push(o);
                high_won.push(h);
                low_won.push(l);
                close_won.push(c);
                volume.push(v);
                value_won.push(v * u64::from(c));
                price = c;
            }
            ClosedStockBars { code: codes[i], bar_starts, open_won, high_won, low_won, close_won, volume, value_won }
        });
        ClosedPeriodEdition::from_stocks(period, Some(prev), stocks)
    };

    let provider = Arc::new(
        MemoryClosedProvider::default()
            .with_edition(build_closed(MinutePeriod::M5))
            .with_edition(build_closed(MinutePeriod::M15)),
    );

    let now = kst(today, 10, 15, 20);
    let clock = Clock::frozen(now);
    let shared_dir = dir.path().join("shared");
    let snap_rows: Vec<SnapshotRow> = codes
        .iter()
        .enumerate()
        .map(|(i, code)| {
            let base = last_closes_won[i];
            SnapshotRow {
                code: code.as_str().to_owned(),
                day: today.yyyymmdd(),
                current_won: base,
                base_won: base,
                open_won: base,
                high_won: base + 100,
                low_won: base.saturating_sub(100).max(1),
                volume: 10_000,
                traded_million_won: 500,
                traded_at: Some(now.unix()),
            }
        })
        .collect();
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()),
        SnapshotBody { closing: false, requested: snap_rows.len() as u32, missing: 0, stocks: snap_rows, indices: vec![] },
    ).unwrap();
    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let live_entries = (0..COVERED).map(|i| {
        let mut mins = BTreeMap::new();
        for m in 540..615_u16 {
            let close = 50_000.0 + ((i + usize::from(m)) % 500) as f64;
            let vol = if m == 610 { 200_000 } else { 1_000 };
            mins.insert(
                m,
                MinuteBar {
                    symbol: codes[i].as_str().to_owned(),
                    instrument: MinuteInstrument::Stock,
                    venue: Some(MinuteVenue::Krx),
                    minute: m,
                    open: close,
                    high: close + 50.0,
                    low: close - 50.0,
                    close,
                    volume: vol,
                    value: (close as i64) * vol,
                    trades: 10,
                    first_sec: u32::from(m) * 60,
                    last_sec: u32::from(m) * 60 + 50,
                },
            );
        }
        (codes[i], mins)
    });
    shared_data.minutes.publish_krx_bars(today, live_entries);

    let symbols = Arc::new(server::symbols::SymbolDirectory::default());
    let screener = server::shared_reads::shared_screener(store, symbols, clock);
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));
    screener.set_closed_minute_provider(provider);

    let make_screen = |variant: usize| -> Screen {
        serde_json::from_value(json!({
            "id": format!("MIN-{variant}"),
            "name": format!("분봉 계측 {variant}"),
            "markets": [],
            "exclude": [],
            "conditions": [
                {"kind": "ma_position", "period": "5m", "recentBars": 2, "field": "close", "method": "sma", "length": 20 + variant as u16, "side": "above"},
                {"kind": "surge", "period": "15m", "recentBars": 2, "field": "volume", "n": 20 + variant as u32, "times": 1.5}
            ]
        })).unwrap()
    };

    let warm = screener.run_shared(&make_screen(0)).await.unwrap();
    assert_eq!(warm.universe, STOCKS as u32);
    assert_eq!(warm.excluded.minute_uncovered, (STOCKS - COVERED) as u32);

    let t0 = Instant::now();
    let single = screener.run_shared(&make_screen(1)).await.unwrap();
    let single_ms = millis(t0.elapsed());
    assert!(!single.rows.is_empty(), "분봉 2조건 계측에서 맞는 종목이 있어야 한다");
    eprintln!("[분봉 계측] 단건 2조건(5m+15m, {COVERED}종목×{CLOSED_BARS}봉+오늘, 단락 없음): {single_ms:.1}ms, 맞은 종목 {}개, 미수집 {}개", single.rows.len(), single.excluded.minute_uncovered);

    let mut conc_ms: Vec<f64> = futures::future::join_all((0..8).map(|i| {
        let screener = screener.clone();
        let screen = make_screen(10 + i);
        async move {
            let started = Instant::now();
            let res = screener.run_shared(&screen).await.unwrap();
            assert_eq!(res.excluded.minute_uncovered, (STOCKS - COVERED) as u32);
            millis(started.elapsed())
        }
    })).await;
    conc_ms.sort_by(|a, b| a.total_cmp(b));
    let p95 = conc_ms[(conc_ms.len() * 95).div_ceil(100) - 1];
    eprintln!("[분봉 계측] 동시 8개 판정: min={:.1}ms median={:.1}ms p95={p95:.1}ms max={:.1}ms", conc_ms[0], conc_ms[conc_ms.len() / 2], conc_ms[conc_ms.len() - 1]);
}
