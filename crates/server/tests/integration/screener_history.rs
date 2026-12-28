use crate::common;

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume, Weekday};
use futures::TryStreamExt;
use indicators::MaMethod;
use market_time::Clock;
use serde_json::{Value, json};
use server::api::{
    self, BarField, Bound, Condition, Market, MinuteBarMode, PriceField, RecentBars, Screen, ScreenPeriod,
    ScreenerHistoryRequest, ScreenerHistorySort, Side,
};
use server::bars::BarService;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::rest::testing::FakeTransport;
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::{IndicatorSources, Screener};
use server::screener::store::{DayBar, Store, Write};
use server::symbols::SymbolDirectory;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection as _, Row as _, SqliteConnection};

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
            ("200020".into(), days[9].to_string()),
            ("200010".into(), days[9].to_string()),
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
    assert_eq!(body["error"]["message"], "과거 날짜에는 실행할 수 없는 조건이 있습니다");
    let refused = body["refused"].as_array().unwrap();
    assert_eq!(refused.len(), 4, "{body}");
    assert_eq!(refused[0]["target"], json!({"kind": "condition", "index": 0}));
    assert_eq!(refused[1]["target"], json!({"kind": "condition", "index": 3}));
    assert_eq!(refused[2]["target"], json!({"kind": "condition", "index": 4}));
    assert_eq!(refused[3]["target"], json!({"kind": "condition", "index": 5}));

    let allowed_screen = simple_screen(
        json!([{"kind": "market_cap", "min": 40_000_000_000.0, "max": null}]),
        json!(["etf", "preferred"]),
    );
    let (ok_status, ok_body) = session
        .api
        .post("history", json!({"screen": allowed_screen, "from": days[0].to_string(), "to": days[9].to_string()}))
        .await;
    assert_eq!(ok_status, 200, "{ok_body}");
    assert_eq!(ok_body["skippedExcludes"], json!([]));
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
async fn history_skips_status_excludes_while_keeping_kind_excludes_and_today_run_still_applies_them() {
    let days = open_days(day(2026, 1, 2), 6);
    let normal = stock("200010", "보통주", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    let mut managed = stock("200020", "관리주", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    managed.audit_info = "관리종목".into();
    let mut halted = stock("200030", "정지주", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    halted.audit_info = "거래정지".into();
    let mut etf = stock("200040", "KODEX시험", days.iter().map(|&d| bar(d, 50_000, 1_000)).collect());
    etf.market_code = "8".into();
    let session = loaded(KrxMarket {
        days: days.clone(),
        stocks: vec![normal, managed, halted, etf],
    })
    .await;

    let with_status_excludes = simple_screen(
        json!([{"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 40_000.0, "max": null}]),
        json!(["etf", "managed", "trading_halted"]),
    );
    let with_kind_only = simple_screen(
        json!([{"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 40_000.0, "max": null}]),
        json!(["etf"]),
    );

    let (hist_status, hist_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": with_status_excludes,
                "from": days[0].to_string(),
                "to": days[5].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(hist_status, 200, "{hist_body}");
    assert_eq!(hist_body["skippedExcludes"], json!(["managed", "trading_halted"]));

    let (kind_status, kind_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": with_kind_only,
                "from": days[0].to_string(),
                "to": days[5].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(kind_status, 200, "{kind_body}");
    assert_eq!(kind_body["skippedExcludes"], json!([]));
    assert_eq!(hist_body["rows"], kind_body["rows"]);

    let hist_syms: Vec<&str> = hist_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["symbol"].as_str().unwrap())
        .collect();
    assert_eq!(hist_syms, vec!["200010", "200020", "200030"]);

    let (run_status, run_body) = session.api.post("run", with_status_excludes).await;
    assert_eq!(run_status, 200, "{run_body}");
    let run_syms: Vec<&str> = run_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["symbol"].as_str().unwrap())
        .collect();
    assert_eq!(run_syms, vec!["200010"]);
}

#[tokio::test]
async fn history_evaluates_weekly_monthly_and_mixed_daily_weekly_conditions() {
    let w1 = open_days(day(2026, 1, 5), 5);
    let w2 = open_days(day(2026, 1, 12), 5);
    let feb = open_days(day(2026, 2, 2), 5);
    let mut days = Vec::new();
    days.extend_from_slice(&w1);
    days.extend_from_slice(&w2);
    days.extend_from_slice(&feb);

    let mut bars_a = Vec::new();
    let mut bars_b = Vec::new();
    for &d in &w1 {
        bars_a.push(candle(d, [10_000, 10_000, 9_900, 10_000], 1_000));
        bars_b.push(candle(d, [10_000, 10_000, 9_900, 10_000], 1_000));
    }
    bars_a.push(candle(w2[0], [9_800, 9_900, 9_700, 9_800], 1_000));
    bars_a.push(candle(w2[1], [9_900, 10_500, 9_800, 10_400], 1_000));
    bars_a.push(candle(w2[2], [10_400, 11_200, 10_300, 11_000], 5_000));
    bars_a.push(candle(w2[3], [11_000, 11_500, 10_900, 11_400], 5_000));
    bars_a.push(candle(w2[4], [11_400, 11_600, 11_200, 11_500], 2_000));
    bars_a.push(candle(feb[0], [11_500, 11_500, 11_400, 11_500], 1_000));
    bars_a.push(candle(feb[1], [11_500, 12_500, 11_400, 12_400], 2_000));
    bars_a.push(candle(feb[2], [12_400, 13_000, 12_300, 12_900], 2_000));
    bars_a.push(candle(feb[3], [12_900, 13_200, 12_800, 13_100], 2_000));
    bars_a.push(candle(feb[4], [13_100, 13_300, 13_000, 13_200], 2_000));

    for &d in &w2 {
        bars_b.push(candle(d, [9_500, 9_600, 9_400, 9_500], 1_000));
    }
    for &d in &feb {
        bars_b.push(candle(d, [9_500, 9_600, 9_400, 9_500], 1_000));
    }

    let session = loaded(KrxMarket {
        days: days.clone(),
        stocks: vec![stock("200010", "주월봉통과", bars_a), stock("200020", "미달종목", bars_b)],
    })
    .await;

    let weekly_screen = simple_screen(
        json!([{"kind": "new_high", "period": "W", "recentBars": 1, "field": "high", "n": 2}]),
        json!([]),
    );
    let (w_status, w_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": weekly_screen,
                "from": w2[0].to_string(),
                "to": w2[4].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(w_status, 200, "{w_body}");
    let w_pairs: Vec<(&str, &str)> = w_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["symbol"].as_str().unwrap(), r["day"].as_str().unwrap()))
        .collect();
    let expected_w2_1 = w2[1].to_string();
    assert_eq!(w_pairs, vec![("200010", expected_w2_1.as_str())], "{w_body}");

    let monthly_screen = simple_screen(
        json!([{"kind": "new_high", "period": "M", "recentBars": 1, "field": "high", "n": 2}]),
        json!([]),
    );
    let (m_status, m_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": monthly_screen,
                "from": feb[0].to_string(),
                "to": feb[4].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(m_status, 200, "{m_body}");
    let m_pairs: Vec<(&str, &str)> = m_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["symbol"].as_str().unwrap(), r["day"].as_str().unwrap()))
        .collect();
    let expected_feb_1 = feb[1].to_string();
    assert_eq!(m_pairs, vec![("200010", expected_feb_1.as_str())], "{m_body}");

    let mixed_screen = simple_screen(
        json!([
            {"kind": "new_high", "period": "W", "recentBars": 1, "field": "high", "n": 2},
            {"kind": "value_range", "period": "D", "recentBars": 1, "field": "volume", "min": 4_000.0, "max": null}
        ]),
        json!([]),
    );
    let (x_status, x_body) = session
        .api
        .post(
            "history",
            json!({
                "screen": mixed_screen,
                "from": w2[0].to_string(),
                "to": w2[4].to_string(),
                "sort": "day_asc"
            }),
        )
        .await;
    assert_eq!(x_status, 200, "{x_body}");
    let x_pairs: Vec<(&str, &str)> = x_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["symbol"].as_str().unwrap(), r["day"].as_str().unwrap()))
        .collect();
    let expected_w2_2 = w2[2].to_string();
    assert_eq!(x_pairs, vec![("200010", expected_w2_2.as_str())], "{x_body}");
}

#[tokio::test]
async fn volume_pivot_breakout_options_work_in_both_today_run_and_history_run() {
    let days = open_days(day(2026, 2, 2), 9);
    let bars_hit = vec![
        candle(days[0], [10_000, 10_000, 9_900, 10_000], 100),
        candle(days[1], [10_000, 10_200, 9_900, 10_100], 200),
        candle(days[2], [10_100, 10_300, 10_000, 10_200], 300),
        candle(days[3], [10_200, 20_000, 10_200, 19_500], 10_000),
        candle(days[4], [19_000, 19_500, 18_500, 19_000], 3_000),
        candle(days[5], [19_500, 21_000, 19_500, 20_500], 20_000),
        candle(days[6], [20_500, 21_500, 20_400, 21_200], 5_000),
        candle(days[7], [21_200, 21_800, 21_000, 21_400], 4_000),
        candle(days[8], [21_400, 22_000, 21_200, 21_800], 3_000),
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
        candle(days[8], [25_000, 26_000, 24_800, 25_500], 3_000),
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
                "to": days[8].to_string()
            }),
        )
        .await;
    assert_eq!(hist_status, 200, "{hist_body}");
    let hist_pairs: Vec<(&str, &str)> = hist_body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["symbol"].as_str().unwrap(), r["day"].as_str().unwrap()))
        .collect();
    let expected_day_8 = days[8].to_string();
    let expected_day_6 = days[6].to_string();
    assert_eq!(
        hist_pairs,
        vec![
            ("200010", expected_day_8.as_str()),
            ("200010", expected_day_6.as_str()),
        ],
        "{hist_body}"
    );
}

const BENCH_DUCKDB_BATCH_STOCKS: usize = 500;

fn bench_cache_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("workspace root")
        .join("target")
        .join("bench-history.duckdb")
}

fn parse_yyyymmdd(raw: i32) -> KstDate {
    let year = raw / 10_000;
    let month = u8::try_from((raw / 100) % 100).unwrap_or_else(|_| panic!("잘못된 월: {raw}"));
    let day = u8::try_from(raw % 100).unwrap_or_else(|_| panic!("잘못된 일: {raw}"));
    KstDate::new(year, month, day).unwrap_or_else(|| panic!("잘못된 날짜: {raw}"))
}

fn remove_duckdb_files(path: &Path) {
    let _ = std::fs::remove_file(path);
    let mut wal = path.as_os_str().to_os_string();
    wal.push(".wal");
    let _ = std::fs::remove_file(wal);
}

fn is_usable_bench_duckdb(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Ok(store) = Store::open_read_only(path) else {
        return false;
    };
    let Ok(summary) = store.summary() else {
        return false;
    };
    summary.last_day.is_some() && summary.listed > 0
}

async fn materialize_bench_duckdb_from_sqlite(sqlite_path: &Path, cache_path: &Path) {
    let tmp_path = cache_path.with_extension("duckdb.tmp");
    remove_duckdb_files(&tmp_path);
    remove_duckdb_files(cache_path);

    let store = Store::open(&tmp_path).expect("벤치 DuckDB 생성");
    let options = SqliteConnectOptions::new().filename(sqlite_path).read_only(true);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .unwrap_or_else(|e| panic!("SQLite 열기 실패({}): {e}", sqlite_path.display()));

    let mut listing = Vec::new();
    let mut calendar = BTreeSet::new();
    let mut batch = Vec::with_capacity(BENCH_DUCKDB_BATCH_STOCKS);
    let mut current: Option<(StockCode, Vec<DayBar>)> = None;
    let mut max_day: Option<KstDate> = None;

    {
        let mut rows = sqlx::query(
            "SELECT symbol, day, open, high, low, close, volume, traded_won \
             FROM daily_bars WHERE venue = 0 ORDER BY symbol, day",
        )
        .fetch(&mut conn);

        while let Some(row) = rows.try_next().await.expect("SQLite 일봉 행 읽기") {
            let symbol: String = row.get(0);
            let day_raw: i32 = row.get(1);
            let open: i64 = row.get(2);
            let high: i64 = row.get(3);
            let low: i64 = row.get(4);
            let close: i64 = row.get(5);
            let volume: i64 = row.get(6);
            let traded_won: Option<i64> = row.get(7);

            let code = StockCode::parse(&symbol).unwrap_or_else(|e| panic!("잘못된 종목코드({symbol}): {e}"));
            let bar_day = parse_yyyymmdd(day_raw);
            let ohlcv = Ohlcv::try_new(
                Price::from_centi(u64::try_from(open).expect("양수 시가")).expect("0이 아닌 시가"),
                Price::from_centi(u64::try_from(high).expect("양수 고가")).expect("0이 아닌 고가"),
                Price::from_centi(u64::try_from(low).expect("양수 저가")).expect("0이 아닌 저가"),
                Price::from_centi(u64::try_from(close).expect("양수 종가")).expect("0이 아닌 종가"),
                Volume(u64::try_from(volume).expect("음수가 아닌 거래량")),
            )
            .expect("유효한 일봉");
            let traded = MillionWon(u64::try_from(traded_won.unwrap_or(0).max(0)).expect("음수가 아닌 거래대금") / 1_000_000);
            let bar = DayBar { day: bar_day, ohlcv, traded };

            calendar.insert(bar_day);
            max_day = Some(max_day.map_or(bar_day, |prev| prev.max(bar_day)));

            match &mut current {
                Some((prev_code, prev_bars)) if *prev_code == code => {
                    prev_bars.push(bar);
                }
                Some(_) => {
                    let (prev_code, prev_bars) = current.replace((code, vec![bar])).expect("이전 종목");
                    listing.push(ScreenerListing {
                        code: prev_code,
                        name: prev_code.as_str().to_owned(),
                        listed_on: prev_bars.first().map(|b| b.day),
                        excludable_as: Vec::new(),
                        market: Market::Kospi,
                        listed_shares: None,
                    });
                    batch.push(Write::Extend { code: prev_code, bars: prev_bars, reached_origin: true });
                    if batch.len() >= BENCH_DUCKDB_BATCH_STOCKS {
                        store.write(&batch).expect("벤치 일봉 배치 쓰기");
                        batch.clear();
                    }
                }
                None => {
                    current = Some((code, vec![bar]));
                }
            }
        }
    }
    conn.close().await.expect("SQLite 연결 닫기");

    if let Some((last_code, last_bars)) = current {
        listing.push(ScreenerListing {
            code: last_code,
            name: last_code.as_str().to_owned(),
            listed_on: last_bars.first().map(|b| b.day),
            excludable_as: Vec::new(),
            market: Market::Kospi,
            listed_shares: None,
        });
        batch.push(Write::Extend { code: last_code, bars: last_bars, reached_origin: true });
    }
    if !batch.is_empty() {
        store.write(&batch).expect("벤치 일봉 마지막 배치 쓰기");
    }

    store.replace_listing(&listing).expect("벤치 종목 목록 쓰기");
    let days: Vec<KstDate> = calendar.into_iter().collect();
    store.extend_calendar(&days).expect("벤치 달력 쓰기");
    store.set_last_day(max_day.expect("최종 거래일")).expect("벤치 최종일 설정");
    drop(store);

    std::fs::rename(&tmp_path, cache_path).expect("벤치 DuckDB 캐시 이동");
}

fn read_bench_dataset_stats(path: &Path) -> (u64, u64) {
    let config = duckdb::Config::default()
        .access_mode(duckdb::AccessMode::ReadOnly)
        .expect("읽기 전용 DuckDB 설정")
        .enable_autoload_extension(false)
        .expect("확장 자동 로드 비활성");
    let conn = duckdb::Connection::open_with_flags(path, config).expect("벤치 통계용 DuckDB 열기");
    conn.query_row("SELECT count(DISTINCT code), count(*) FROM daily", [], |row| {
        Ok((row.get::<_, u64>(0)?, row.get::<_, u64>(1)?))
    })
    .expect("벤치 데이터셋 통계 조회")
}

async fn resolve_bench_db_path() -> PathBuf {
    if let Ok(path) = std::env::var("VALLY_BENCH_SCREENER_DB") {
        return PathBuf::from(path);
    }
    let cache_path = bench_cache_path();
    if is_usable_bench_duckdb(&cache_path) {
        return cache_path;
    }
    let sqlite_path = std::env::var("VALLY_BENCH_HISTORY_SQLITE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            panic!(
                "벤치 DB를 찾을 수 없습니다({}). VALLY_BENCH_SCREENER_DB 또는 VALLY_BENCH_HISTORY_SQLITE 환경변수를 설정하세요",
                cache_path.display()
            )
        });
    materialize_bench_duckdb_from_sqlite(&sqlite_path, &cache_path).await;
    cache_path
}

async fn run_two_year_history_bench(screen: Screen) {
    let db_path = resolve_bench_db_path().await;
    let (stocks, bar_count) = read_bench_dataset_stats(&db_path);
    let store = Store::open_read_only(&db_path).expect("벤치 조건검색 DB 열기");
    let last_day = store.summary().expect("요약").last_day.expect("last_day");
    let from = KstDate::new(last_day.year() - 2, last_day.month(), last_day.day())
        .unwrap_or_else(|| KstDate::new(last_day.year() - 2, 3, 1).unwrap());
    println!("dataset: stocks={stocks}, bars={bar_count}, range={from}..={last_day}");

    let now = KstTime::from_kst_civil(last_day, TimeOfDay::hms(16, 0, 0).unwrap());
    let clock = Clock::frozen(now);
    let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("키움 미호출")));
    let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::keyless(None), clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let bars = Arc::new(BarService::new(rest.clone(), symbols.clone(), clock.clone()));
    let screener = Arc::new(Screener::new(store, rest, bars, symbols, clock));

    let warmup_req = ScreenerHistoryRequest {
        screen: screen.clone(),
        from: api::KstDate(from),
        to: api::KstDate(last_day),
        sort: ScreenerHistorySort::DayDesc,
        limit: None,
    };
    let warmup = screener
        .run_history_screen(warmup_req, IndicatorSources::SignedOut, "bench")
        .await
        .unwrap_or_else(|_| panic!("워밍업 실패"));
    assert!(warmup.total > 0, "워밍업 결과가 비어 있습니다");
    assert!(warmup.symbols > 0, "워밍업 종목 수가 0입니다");

    let mut timings_ms = Vec::with_capacity(7);
    let mut errors = 0usize;
    for run in 1..=7 {
        let req = ScreenerHistoryRequest {
            screen: screen.clone(),
            from: api::KstDate(from),
            to: api::KstDate(last_day),
            sort: ScreenerHistorySort::DayDesc,
            limit: None,
        };
        let started = Instant::now();
        match screener.run_history_screen(req, IndicatorSources::SignedOut, "bench").await {
            Ok(res) => {
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                timings_ms.push(elapsed_ms);
                assert!(res.total > 0, "run {run}: total == 0");
                assert!(res.symbols > 0, "run {run}: symbols == 0");
                assert!(res.excluded.refused.is_empty(), "run {run}: refused conditions");
                println!(
                    "run {run}: {elapsed_ms:.2} ms (total={}, symbols={}, returned={})",
                    res.total,
                    res.symbols,
                    res.rows.len()
                );
            }
            Err(_) => {
                errors += 1;
            }
        }
    }
    assert_eq!(errors, 0, "벤치 실행 중 오류가 발생했습니다");
    let mut sorted = timings_ms.clone();
    sorted.sort_by(f64::total_cmp);
    let min_ms = sorted[0];
    let median_ms = sorted[sorted.len() / 2];
    let max_ms = sorted[sorted.len() - 1];
    println!("summary: min={min_ms:.2} ms, median={median_ms:.2} ms, max={max_ms:.2} ms, range={from}..={last_day}");
    assert!(median_ms <= 2000.0, "중앙값 {median_ms:.2} ms가 2000 ms 예산을 초과했습니다");
}

#[tokio::test]
#[ignore]
async fn bench_history_two_years_pivot_breakout_with_options() {
    let screen = Screen {
        id: "BENCH".into(),
        name: "R-T1-T2 벤치".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![
            Condition::VolumePivotBreakout {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                n: 5,
                streak: Some(2),
                within: Some(5),
                close_vs_pivot_min_pct: Some(0.0),
                close_vs_pivot_max_pct: Some(8.0),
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
        or_with_previous: vec![],
    };
    run_two_year_history_bench(screen).await;
}

#[tokio::test]
#[ignore]
async fn bench_history_two_years_pivot_breakout_with_weekly_condition() {
    let screen = Screen {
        id: "BENCH-W".into(),
        name: "R-T1-T2 주봉 벤치".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![
            Condition::VolumePivotBreakout {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                n: 5,
                streak: Some(2),
                within: Some(5),
                close_vs_pivot_min_pct: Some(0.0),
                close_vs_pivot_max_pct: Some(8.0),
            },
            Condition::ValueRange {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                field: BarField::TradedValue,
                min: Bound(Some(5_000_000_000.0)),
                max: Bound(None),
            },
            Condition::MaPosition {
                period: ScreenPeriod::Week,
                recent_bars: RecentBars::try_from(1).unwrap(),
                field: PriceField::Close,
                method: MaMethod::Sma,
                length: 10,
                side: Side::Above,
            },
        ],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    };
    run_two_year_history_bench(screen).await;
}
