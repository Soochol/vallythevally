use crate::common;

use std::ffi::OsStr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use serde_json::{Value, json};
use server::api::{
    self, BarField, Bound, Condition, MinuteBarMode, RecentBars, Screen, ScreenPeriod, ScreenerHistoryRequest,
    ScreenerHistorySort,
};
use server::bars::BarService;
use market_time::Clock;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::rest::testing::FakeTransport;
use server::screener::Screener;
use server::screener::store::Store;
use server::symbols::SymbolDirectory;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(day: KstDate, hhmm: &str) -> String {
    format!("{}{hhmm}00", day.yyyymmdd())
}

fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
    std::iter::successors(Some(from), |d| Some(d.add_days(1)))
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .take(count)
        .collect()
}

fn bar(day: KstDate, price: u64, volume: u64) -> KrxBar {
    KrxBar {
        day,
        open: price,
        high: price,
        low: price,
        close: price,
        volume,
        traded_million_won: (price * volume / 1_000_000).max(1),
        base: price,
        adjustment_rate: None,
    }
}

fn candle(day: KstDate, [open, high, low, close]: [u64; 4], volume: u64) -> KrxBar {
    KrxBar {
        day,
        open,
        high,
        low,
        close,
        volume,
        traded_million_won: (close * volume / 1_000_000).max(1),
        base: close,
        adjustment_rate: None,
    }
}

fn stock(code: &str, name: &str, bars: Vec<KrxBar>) -> KrxStock {
    KrxStock {
        code: code.into(),
        name: name.into(),
        market_code: "0".into(),
        company_class_name: String::new(),
        reg_day: bars[0].day,
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars,
    }
}

struct Api {
    client: reqwest::Client,
    base: String,
}

impl Api {
    async fn of(server: &Server) -> Api {
        Api {
            client: common::http_client(),
            base: format!("http://{}/api/screener", server.addr().await),
        }
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        let resp = self
            .client
            .post(format!("{}/{path}", self.base))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap();
        let status = resp.status().as_u16();
        (status, serde_json::from_str(&resp.text().await.unwrap()).unwrap())
    }
}

struct Loaded {
    _fake: ScriptedTransport,
    api: Api,
    _server: Server,
    _dir: tempfile::TempDir,
}

async fn loaded(market: KrxMarket) -> Loaded {
    let today = *market.days.last().unwrap();
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    common::support::template_db::seed_market_store(&dir.path().join("run/screener.duckdb"), &market);
    fake.set_krx_market(market);
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[("VALLY_CLOCK_START", OsStr::new(&at(today, "2030")))],
    );
    let api = Api::of(&server).await;
    server
        .wait_for_state(|state| *state == server::kiwoom::link::LinkState::Connected)
        .await;
    Loaded { _fake: fake, api, _server: server, _dir: dir }
}

fn simple_screen(conditions: Value, exclude: Value) -> Value {
    json!({
        "id": "S1",
        "name": "과거시험",
        "markets": [],
        "exclude": exclude,
        "conditions": conditions
    })
}

#[tokio::test]
async fn history_emits_only_first_entry_per_run_checks_prior_bar_and_supports_limit_and_sort() {
    let days = open_days(day(2026, 1, 2), 12);
    let prices_a = [100, 100, 200, 220, 230, 150, 250, 260, 140, 280, 290, 300];
    let prices_b = [500, 500, 500, 100, 100, 600, 650, 100, 100, 700, 100, 100];
    let stock_a = stock("200010", "가종목", days.iter().zip(prices_a).map(|(&d, p)| bar(d, p * 100, 1_000)).collect());
    let stock_b = stock("200020", "나종목", days.iter().zip(prices_b).map(|(&d, p)| bar(d, p * 100, 2_000)).collect());
    let session = loaded(KrxMarket { days: days.clone(), stocks: vec![stock_a, stock_b] }).await;

    let screen = simple_screen(
        json!([{"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 20_000.0, "max": null}]),
        json!([]),
    );

    let (status, full) = session
        .api
        .post(
            "history",
            json!({
                "screen": screen,
                "from": days[3].to_string(),
                "to": days[11].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(status, 200, "{full}");
    assert_eq!(full["from"], days[3].to_string());
    assert_eq!(full["to"], days[11].to_string());
    assert_eq!(full["truncated"], false);
    assert_eq!(full["total"], 4);
    assert_eq!(full["symbols"], 2);

    let pairs: Vec<(String, String)> = full["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["symbol"].as_str().unwrap().to_owned(), r["day"].as_str().unwrap().to_owned()))
        .collect();
    assert_eq!(
        pairs,
        vec![
            ("200020".into(), days[5].to_string()),
            ("200010".into(), days[6].to_string()),
            ("200010".into(), days[9].to_string()),
            ("200020".into(), days[9].to_string()),
        ]
    );

    let (status_lim, limited) = session
        .api
        .post(
            "history",
            json!({
                "screen": screen,
                "from": days[3].to_string(),
                "to": days[11].to_string(),
                "sort": "close_desc",
                "limit": 2
            }),
        )
        .await;
    assert_eq!(status_lim, 200, "{limited}");
    assert_eq!(limited["truncated"], true);
    assert_eq!(limited["total"], 4);
    assert_eq!(limited["symbols"], 2);
    let rows = limited["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["symbol"], "200020");
    assert_eq!(rows[0]["close"], 70_000.0);
    assert_eq!(rows[1]["symbol"], "200020");
    assert_eq!(rows[1]["close"], 60_000.0);

    let (status_name, by_name) = session
        .api
        .post(
            "history",
            json!({
                "screen": screen,
                "from": days[3].to_string(),
                "to": days[11].to_string(),
                "sort": "name_desc"
            }),
        )
        .await;
    assert_eq!(status_name, 200, "{by_name}");
    let names: Vec<&str> = by_name["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["나종목", "나종목", "가종목", "가종목"]);
}

#[tokio::test]
async fn history_validates_date_range_and_limit_bounds() {
    let days = open_days(day(2026, 1, 2), 5);
    let s = stock("200010", "가종목", days.iter().map(|&d| bar(d, 10_000, 1_000)).collect());
    let session = loaded(KrxMarket { days: days.clone(), stocks: vec![s] }).await;
    let screen = simple_screen(json!([]), json!([]));

    let (status_reversed, body_rev) = session
        .api
        .post("history", json!({"screen": screen, "from": "2026-01-10", "to": "2026-01-05"}))
        .await;
    assert_eq!(status_reversed, 400, "{body_rev}");

    let (status_over_2y, body_2y) = session
        .api
        .post("history", json!({"screen": screen, "from": "2024-01-02", "to": "2026-01-03"}))
        .await;
    assert_eq!(status_over_2y, 400, "{body_2y}");

    let (status_leap_ok, body_leap_ok) = session
        .api
        .post("history", json!({"screen": screen, "from": "2024-02-29", "to": "2026-02-28"}))
        .await;
    assert_eq!(status_leap_ok, 200, "{body_leap_ok}");

    let (status_leap_over, body_leap_over) = session
        .api
        .post("history", json!({"screen": screen, "from": "2024-02-29", "to": "2026-03-01"}))
        .await;
    assert_eq!(status_leap_over, 400, "{body_leap_over}");

    let (status_zero_limit, body_zero) = session
        .api
        .post("history", json!({"screen": screen, "from": "2026-01-02", "to": "2026-01-08", "limit": 0}))
        .await;
    assert_eq!(status_zero_limit, 400, "{body_zero}");

    let (status_huge_limit, body_huge) = session
        .api
        .post("history", json!({"screen": screen, "from": "2026-01-02", "to": "2026-01-08", "limit": 50_001}))
        .await;
    assert_eq!(status_huge_limit, 400, "{body_huge}");
}

#[tokio::test]
async fn history_refuses_unsupported_items_with_422_and_allows_static_excludes_market_cap_and_micro() {
    let days = open_days(day(2026, 1, 2), 10);
    let normal = stock("200010", "보통주", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    let mut etf = stock("200020", "KODEX시험", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    etf.market_code = "8".into();
    let session = loaded(KrxMarket { days: days.clone(), stocks: vec![normal, etf] }).await;

    let refused_screen = simple_screen(
        json!([
            {"kind": "rank", "by": "traded_value", "within": 20},
            {"kind": "new_high", "period": "W", "recentBars": 1, "field": "high", "n": 5},
            {"kind": "new_high", "period": "M", "recentBars": 1, "field": "high", "n": 3},
            {"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 1000.0, "max": null},
            {"kind": "quote_wall", "period": "5m", "recentBars": 1, "side": "ask", "basis": "same", "test": "reach", "minWallWon": null},
            {"kind": "quote_totals", "period": "5m", "recentBars": 1, "mode": "buy_dominant", "minRatio": null, "minTotalWon": null}
        ]),
        json!(["managed", "investment_warning", "trading_halted", "etf"]),
    );
    let (status, body) = session
        .api
        .post("history", json!({"screen": refused_screen, "from": days[0].to_string(), "to": days[9].to_string()}))
        .await;
    assert_eq!(status, 422, "{body}");
    let refused = body["refused"].as_array().unwrap();
    assert_eq!(refused.len(), 9, "{body}");
    assert_eq!(refused[0]["target"], json!({"kind": "exclude", "exclude": "managed"}));
    assert_eq!(refused[1]["target"], json!({"kind": "exclude", "exclude": "investment_warning"}));
    assert_eq!(refused[2]["target"], json!({"kind": "exclude", "exclude": "trading_halted"}));
    assert_eq!(refused[3]["target"], json!({"kind": "condition", "index": 0}));
    assert_eq!(refused[4]["target"], json!({"kind": "condition", "index": 1}));
    assert_eq!(refused[5]["target"], json!({"kind": "condition", "index": 2}));
    assert_eq!(refused[6]["target"], json!({"kind": "condition", "index": 3}));
    assert_eq!(refused[7]["target"], json!({"kind": "condition", "index": 4}));
    assert_eq!(refused[8]["target"], json!({"kind": "condition", "index": 5}));

    let allowed_screen = simple_screen(
        json!([{"kind": "market_cap", "min": 40_000_000_000.0, "max": null}]),
        json!(["etf", "preferred"]),
    );
    let (ok_status, ok_body) = session
        .api
        .post("history", json!({"screen": allowed_screen, "from": days[0].to_string(), "to": days[9].to_string()}))
        .await;
    assert_eq!(ok_status, 200, "{ok_body}");
    let syms: Vec<&str> = ok_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["symbol"].as_str().unwrap())
        .collect();
    assert_eq!(syms, vec!["200010"]);

    let micro_screen = simple_screen(
        json!([{"kind": "program_net_buy", "days": 3, "minMillionWon": 100.0, "maxMillionWon": null}]),
        json!([]),
    );
    let (micro_status, micro_body) = session
        .api
        .post("history", json!({"screen": micro_screen, "from": days[0].to_string(), "to": days[9].to_string()}))
        .await;
    assert_eq!(micro_status, 200, "{micro_body}");
    assert_eq!(micro_body["total"], 0);
    assert!(micro_body["excluded"]["noData"].as_u64().unwrap() > 0, "{micro_body}");
}

#[tokio::test]
async fn volume_pivot_breakout_options_work_in_both_today_run_and_history_run() {
    let days = open_days(day(2026, 2, 2), 8);
    let bars_hit = vec![
        candle(days[0], [10_000, 10_000, 9_900, 10_000], 100),
        candle(days[1], [10_000, 10_200, 9_900, 10_100], 200),
        candle(days[2], [10_100, 10_300, 10_000, 10_200], 300),
        candle(days[3], [10_200, 20_000, 10_200, 19_500], 10_000),
        candle(days[4], [19_000, 19_500, 18_500, 19_000], 3_000),
        candle(days[5], [19_500, 21_000, 19_500, 20_500], 20_000),
        candle(days[6], [20_500, 21_500, 20_400, 21_200], 5_000),
        candle(days[7], [21_200, 21_800, 21_000, 21_400], 4_000),
    ];
    let bars_too_far = vec![
        candle(days[0], [10_000, 10_000, 9_900, 10_000], 100),
        candle(days[1], [10_000, 10_200, 9_900, 10_100], 200),
        candle(days[2], [10_100, 10_300, 10_000, 10_200], 300),
        candle(days[3], [10_200, 20_000, 10_200, 19_500], 10_000),
        candle(days[4], [19_000, 19_500, 18_500, 19_000], 3_000),
        candle(days[5], [19_500, 21_000, 19_500, 20_500], 20_000),
        candle(days[6], [20_500, 25_000, 20_400, 24_500], 5_000),
        candle(days[7], [24_500, 25_500, 24_000, 25_000], 4_000),
    ];
    let session = loaded(KrxMarket {
        days: days.clone(),
        stocks: vec![
            stock("200010", "돌파성공", bars_hit),
            stock("200020", "이격초과", bars_too_far),
        ],
    })
    .await;

    let screen = simple_screen(
        json!([{
            "kind": "volume_pivot_breakout",
            "period": "D",
            "recentBars": 1,
            "n": 4,
            "streak": 2,
            "within": 2,
            "closeVsPivotMinPct": 2.0,
            "closeVsPivotMaxPct": 10.0
        }]),
        json!([]),
    );

    let (run_status, run_body) = session.api.post("run", screen.clone()).await;
    assert_eq!(run_status, 200, "{run_body}");
    let run_syms: Vec<&str> = run_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["symbol"].as_str().unwrap())
        .collect();
    assert_eq!(run_syms, vec!["200010"]);

    let (hist_status, hist_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": screen,
                "from": days[0].to_string(),
                "to": days[7].to_string()
            }),
        )
        .await;
    assert_eq!(hist_status, 200, "{hist_body}");
    let hist_rows = hist_body["rows"].as_array().unwrap();
    assert_eq!(hist_rows.len(), 1, "{hist_body}");
    assert_eq!(hist_rows[0]["symbol"], "200010");
    assert_eq!(hist_rows[0]["day"], days[6].to_string());
}

#[tokio::test]
#[ignore]
async fn bench_history_two_years_pivot_breakout_with_options() {
    let db_path = std::env::var("VALLY_BENCH_SCREENER_DB")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/home/dev/vally-data/server/screener.duckdb"));
    let store = Store::open_read_only(&db_path).expect("벤치 스크리너 DB 열기");
    let last_day = store.summary().expect("요약").last_day.expect("last_day");
    let from = KstDate::new(last_day.year() - 2, last_day.month(), last_day.day())
        .unwrap_or_else(|| KstDate::new(last_day.year() - 2, 3, 1).unwrap());

    let now = KstTime::from_kst_civil(last_day, TimeOfDay::hms(16, 0, 0).unwrap());
    let clock = Clock::frozen(now);
    let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("키움 미호출")));
    let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::keyless(None), clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let bars = Arc::new(BarService::new(rest.clone(), symbols.clone(), clock.clone()));
    let screener = Arc::new(Screener::new(store, rest, bars, symbols, clock));

    let screen = Screen {
        id: "BENCH".into(),
        name: "R-T1-T2 벤치".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![
            Condition::VolumePivotBreakout {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                n: 20,
                streak: Some(2),
                within: Some(10),
                close_vs_pivot_min_pct: Some(0.0),
                close_vs_pivot_max_pct: Some(15.0),
            },
            Condition::ValueRange {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                field: BarField::TradedValue,
                min: Bound(Some(5_000_000_000.0)),
                max: Bound(None),
            },
        ],
        minute_bars: MinuteBarMode::Confirmed,
    };

    let warmup_req = ScreenerHistoryRequest {
        screen: screen.clone(),
        from: api::KstDate(from),
        to: api::KstDate(last_day),
        sort: ScreenerHistorySort::DayDesc,
        limit: None,
    };
    let _ = screener
        .run_history_screen(warmup_req, "bench")
        .await
        .unwrap_or_else(|_| panic!("워밍업 실패"));

    let mut timings_ms = Vec::with_capacity(7);
    let mut last_total = 0u32;
    let mut last_symbols = 0u32;
    for run in 1..=7 {
        let req = ScreenerHistoryRequest {
            screen: screen.clone(),
            from: api::KstDate(from),
            to: api::KstDate(last_day),
            sort: ScreenerHistorySort::DayDesc,
            limit: None,
        };
        let started = Instant::now();
        let res = screener
            .run_history_screen(req, "bench")
            .await
            .unwrap_or_else(|_| panic!("벤치 실행 실패"));
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        timings_ms.push(elapsed_ms);
        last_total = res.total;
        last_symbols = res.symbols;
        println!("run {run}: {elapsed_ms:.2} ms (total={}, symbols={}, returned={})", res.total, res.symbols, res.rows.len());
    }
    let mut sorted = timings_ms.clone();
    sorted.sort_by(f64::total_cmp);
    let median = sorted[sorted.len() / 2];
    println!("median: {median:.2} ms, total={last_total}, symbols={last_symbols}, range={from}..={last_day}");
}
