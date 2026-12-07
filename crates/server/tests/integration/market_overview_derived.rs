use crate::support;

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use axum::{Extension, Router, body::Body, http::Request};
use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Volume};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{ExcludeKind, Market};
use server::app::{ApplicationInputs, application};
use server::clock::Clock;
use server::config::Secret;
use server::http::{AppState, PublicRoute, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::market_overview::derived::{DerivedInputs, StockCatalog, TodayOverlay, attribution_of, derive_market_snapshot, histogram_of, ma_thrust_of, venue_share_of};
use server::market_overview::{MarketOverviewPhase, MarketOverviewScope};
use server::screener::store::{DayBar, ListedMeta, Write};
use server::shared_data::{Broker, DataKind, Header, IndexRow, Loaded, SnapshotBody, SnapshotRow, SourceKey, write_snapshot};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const AS_OF: i64 = 1_794_186_000;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
}

fn row(code: &str, day_str: &str, current_won: u64, base_won: u64, traded_million_won: u64) -> SnapshotRow {
    SnapshotRow {
        code: code.to_owned(),
        day: day_str.to_owned(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 10_000,
        traded_million_won,
        traded_at: Some(AS_OF),
    }
}

fn write_board(dir: &Path, kind: DataKind, obs_day: KstDate, as_of: i64, stocks: Vec<SnapshotRow>, indices: Vec<IndexRow>) {
    let requested = stocks.len() as u32;
    let header = Header::new(kind, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot(dir, header, SnapshotBody { closing: false, requested, missing: 0, stocks, indices }).unwrap();
}

fn price_won(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

fn trading_days_ending(last: KstDate, count: usize) -> Vec<KstDate> {
    let mut days = Vec::with_capacity(count);
    let mut cursor = last;
    while days.len() < count {
        if !matches!(cursor.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
            days.push(cursor);
        }
        cursor = KstDate::from_days_since_epoch(cursor.days_since_epoch() - 1);
    }
    days.reverse();
    days
}

struct Harness {
    fake: ScriptedTransport,
    state: Arc<AppState>,
    app: Router,
    operator: Router,
    shared: PathBuf,
    store_path: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start(clock_at: KstTime, listed: Vec<ScreenerListing>, bars: Vec<Write>) -> Harness {
        Harness::start_with(clock_at, listed, bars, None, true).await
    }

    async fn start_with(clock_at: KstTime, listed: Vec<ScreenerListing>, bars: Vec<Write>, last_day: Option<KstDate>, populate_symbols: bool) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::fake(clock_at);
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        if populate_symbols {
            let symbol_infos: Vec<SymbolInfo> = listed
                .iter()
                .map(|item| SymbolInfo {
                    symbol: Symbol::Stock(item.code),
                    name: item.name.clone(),
                    kind: if item.excludable_as.contains(&ExcludeKind::Etf) {
                        SymbolKind::Etf
                    } else if item.excludable_as.contains(&ExcludeKind::Etn) {
                        SymbolKind::Etn
                    } else {
                        SymbolKind::Common
                    },
                    market: match item.market {
                        Market::Kospi => domain::Market::Kospi,
                        Market::Kosdaq => domain::Market::Kosdaq,
                    },
                    nxt_enabled: true,
                })
                .collect();
            symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
        }
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store_path = tmp.path().join("screener.duckdb");
        let store = crate::support::template_db::open_screener_store(&store_path);
        if !listed.is_empty() {
            store.replace_listing(&listed).unwrap();
        }
        if !bars.is_empty() {
            store.write(&bars).unwrap();
        }
        if let Some(day) = last_day {
            store.set_last_day(day).unwrap();
        }
        let state = application(ApplicationInputs {
            rest: rest.clone(),
            clock: clock.clone(),
            symbols,
            db,
            screener_store: store,
            stream: (stream, events),
            static_dir: tmp.path().to_owned(),
            screener_update_on_connect: false,
        });
        rest.set_access(Access::Open);
        let shared = tmp.path().join("shared");
        state.shared_data.enable(shared.clone());
        let operator = router(state.clone());
        let app = server::market_overview::routes().layer(Extension(PublicRoute)).with_state(state.clone());
        Harness { fake, state, app, operator, shared, store_path, _tmp: tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    async fn get_operator(&self, path: &str) -> (u16, Value) {
        let response = self.operator.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    fn broker_calls(&self) -> usize {
        self.fake.calls().len()
    }
}

fn listing(code: &str, name: &str, market: Market, shares: u64, excludable_as: Vec<ExcludeKind>) -> ScreenerListing {
    ScreenerListing {
        code: StockCode::parse(code).unwrap(),
        name: name.to_owned(),
        listed_on: Some(day(2020, 1, 2)),
        excludable_as,
        market,
        listed_shares: NonZeroU64::new(shares),
    }
}

fn bar_series(code: &str, days: &[KstDate], closes_won: &[u64]) -> Write {
    let bars = days
        .iter()
        .zip(closes_won)
        .map(|(&bar_day, &won)| {
            let price = price_won(won);
            DayBar { day: bar_day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(10) }
        })
        .collect();
    Write::Replace { code: StockCode::parse(code).unwrap(), bars }
}

#[test]
fn histogram_places_every_boundary_into_nine_buckets_and_skips_zero_base() {
    let rows = [
        row("000001", "20261109", 8_900, 10_000, 10),
        row("000002", "20261109", 9_000, 10_000, 10),
        row("000003", "20261109", 9_400, 10_000, 10),
        row("000004", "20261109", 9_700, 10_000, 10),
        row("000005", "20261109", 9_900, 10_000, 10),
        row("000006", "20261109", 10_000, 10_000, 10),
        row("000007", "20261109", 10_100, 10_000, 10),
        row("000008", "20261109", 10_300, 10_000, 10),
        row("000009", "20261109", 10_700, 10_000, 10),
        row("000010", "20261109", 11_000, 10_000, 10),
        row("000011", "20261109", 5_000, 0, 10),
    ];
    let refs: Vec<&SnapshotRow> = rows.iter().collect();
    let buckets = histogram_of(&refs);
    assert_eq!(buckets.len(), 9);
    let counts: Vec<u32> = buckets.iter().map(|b| b.count).collect();
    assert_eq!(counts, [2, 1, 1, 1, 1, 1, 1, 1, 1]);
    let total_share: f64 = buckets.iter().map(|b| b.share_pct).sum();
    assert!((total_share - 100.0).abs() < 1e-9);
    assert_eq!(buckets[0].label, "≤-10%");
    assert_eq!(buckets[4].label, "-0.5~+0.5%");
    assert_eq!(buckets[8].label, "≥+10%");
}

#[test]
fn venue_share_computes_exact_eok_and_ratios() {
    let krx = [row("005930", "20261109", 50_000, 50_000, 7_500), row("000660", "20261109", 100_000, 100_000, 2_500)];
    let nxt = [row("005930", "20261109", 50_000, 50_000, 2_500)];
    let krx_refs: Vec<&SnapshotRow> = krx.iter().collect();
    let nxt_refs: Vec<&SnapshotRow> = nxt.iter().collect();
    let share = venue_share_of(&krx_refs, &nxt_refs);
    assert!((share.krx_trade_value_eok - 100.0).abs() < 1e-9);
    assert!((share.nxt_trade_value_eok - 25.0).abs() < 1e-9);
    assert!((share.krx_ratio_pct - 80.0).abs() < 1e-9);
    assert!((share.nxt_ratio_pct - 20.0).abs() < 1e-9);
}

#[test]
fn attribution_matches_hand_calculated_points_and_top_two_concentration() {
    let rows = [
        row("005930", "20261109", 110, 100, 100),
        row("000660", "20261109", 105, 100, 100),
        row("035420", "20261109", 95, 100, 100),
    ];
    let refs: Vec<&SnapshotRow> = rows.iter().collect();
    let mut shares = HashMap::new();
    shares.insert(StockCode::parse("005930").unwrap(), 1_000_000);
    shares.insert(StockCode::parse("000660").unwrap(), 1_000_000);
    shares.insert(StockCode::parse("035420").unwrap(), 1_000_000);
    let mut names = HashMap::new();
    names.insert(StockCode::parse("005930").unwrap(), "삼성전자".to_owned());
    names.insert(StockCode::parse("000660").unwrap(), "SK하이닉스".to_owned());
    names.insert(StockCode::parse("035420").unwrap(), "NAVER".to_owned());
    let index_base = 3_000.0;
    let index_level = 3_100.0;
    let index_change_rate = (index_level - index_base) / index_base * 100.0;
    let attr = attribution_of(Market::Kospi, index_level, index_change_rate, &refs, &shares, &names).unwrap();
    assert_eq!(attr.market, Market::Kospi);
    assert!((attr.index_change_points - 100.0).abs() < 1e-9);
    assert_eq!(attr.top_positive.len(), 2);
    assert_eq!(attr.top_negative.len(), 1);
    assert_eq!(attr.top_positive[0].code.0, "005930");
    assert!((attr.top_positive[0].points - 100.0).abs() < 1e-9);
    assert!((attr.top_positive[0].cap_delta_eok - 0.1).abs() < 1e-9);
    assert_eq!(attr.top_positive[1].code.0, "000660");
    assert!((attr.top_positive[1].points - 50.0).abs() < 1e-9);
    assert_eq!(attr.top_negative[0].code.0, "035420");
    assert!((attr.top_negative[0].points + 50.0).abs() < 1e-9);
    let sum_points: f64 = attr.top_positive.iter().chain(&attr.top_negative).map(|r| r.points).sum();
    assert!((sum_points - attr.index_change_points).abs() < 1e-9);
    assert!((attr.top_two_concentration_pct - 75.0).abs() < 1e-9);
}

#[test]
fn ma_thrust_computes_exact_percentages_and_history_with_today_append() {
    let last_bar_day = day(2026, 11, 6);
    let today_day = day(2026, 11, 9);
    let all_days = trading_days_ending(last_bar_day, 220);
    let days = all_days[200..].to_vec();
    let c1 = StockCode::parse("005930").unwrap();
    let c2 = StockCode::parse("000660").unwrap();
    let mut closes = HashMap::new();
    let mut s1: Vec<(KstDate, Price)> = all_days.iter().rev().map(|&d| (d, price_won(100))).collect();
    s1[0].1 = price_won(110);
    let mut s2: Vec<(KstDate, Price)> = all_days.iter().rev().map(|&d| (d, price_won(100))).collect();
    s2[0].1 = price_won(90);
    closes.insert(c1, s1);
    closes.insert(c2, s2);
    let mut today_prices = HashMap::new();
    today_prices.insert(c1, price_won(120));
    today_prices.insert(c2, price_won(120));
    let thrust = ma_thrust_of(&closes, &today_prices, Some(last_bar_day), &days, TodayOverlay::Append(today_day)).unwrap();
    assert_eq!(thrust.total_stocks, 2);
    assert_eq!(thrust.as_of.map(|d| d.0), Some(today_day));
    assert!((thrust.above_5_pct - 100.0).abs() < 1e-9);
    assert!((thrust.above_20_pct - 100.0).abs() < 1e-9);
    assert!((thrust.above_60_pct - 100.0).abs() < 1e-9);
    assert!((thrust.above_200_pct - 100.0).abs() < 1e-9);
    assert_eq!(thrust.history_20d.len(), 20);
    assert_eq!(thrust.history_20d.last().unwrap().date.0, today_day);
    assert!((thrust.history_20d.last().unwrap().above_20_pct - 100.0).abs() < 1e-9);
    assert_eq!(thrust.history_20d[18].date.0, last_bar_day);
    assert!((thrust.history_20d[18].above_20_pct - 50.0).abs() < 1e-9);
}

#[tokio::test]
async fn derived_endpoint_serves_all_four_parts_scopes_properly_and_makes_zero_broker_calls() {
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 220);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
        listing("069500", "KODEX 200", Market::Kospi, 500_000, vec![ExcludeKind::Etf]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let flat_100 = vec![100u64; 220];
    let mut rising_100 = vec![100u64; 220];
    *rising_100.last_mut().unwrap() = 110;
    let mut falling_100 = vec![100u64; 220];
    *falling_100.last_mut().unwrap() = 90;
    let bars = vec![
        bar_series("005930", &days, &rising_100),
        bar_series("000660", &days, &falling_100),
        bar_series("069500", &days, &rising_100),
        bar_series("247540", &days, &flat_100),
    ];
    let h = Harness::start(at(today, 10, 0, 0), listed, bars).await;
    let indices = vec![
        IndexRow { code: "001".into(), name: "코스피".into(), level: 2_600.0, change_rate: 4.0, trade_million_won: 0 },
        IndexRow { code: "101".into(), name: "코스닥".into(), level: 840.0, change_rate: 5.0, trade_million_won: 0 },
    ];
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        AS_OF,
        vec![
            row("005930", "20261109", 110, 100, 6_000),
            row("000660", "20261109", 95, 100, 4_000),
            row("069500", "20261109", 120, 100, 2_000),
            row("247540", "20261109", 105, 100, 3_000),
        ],
        indices,
    );
    write_board(
        &h.shared,
        DataKind::SnapshotKrx,
        today,
        AS_OF,
        vec![
            row("005930", "20261109", 110, 100, 5_000),
            row("000660", "20261109", 95, 100, 3_000),
            row("247540", "20261109", 105, 100, 2_000),
        ],
        vec![],
    );
    write_board(
        &h.shared,
        DataKind::SnapshotNxt,
        today,
        AS_OF,
        vec![
            row("005930", "20261109", 110, 100, 1_500),
            row("247540", "20261109", 105, 100, 500),
        ],
        vec![],
    );
    h.poll().await;

    let (status, all) = h.get("/api/market-overview/derived").await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(all["scope"], "all");
    assert_eq!(all["phase"], "regular");
    assert_eq!(all["receivedAt"], AS_OF);
    let hist_all: u64 = all["histogram"]["value"].as_array().unwrap().iter().map(|b| b["count"].as_u64().unwrap()).sum();
    assert_eq!(hist_all, 3, "ETF 069500 is excluded from breadth histogram: {all}");
    assert_eq!(all["venueShare"]["status"], "ok");
    assert!((all["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 100.0).abs() < 1e-9);
    assert!((all["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    let krx_pct = all["venueShare"]["value"]["krxRatioPct"].as_f64().unwrap();
    let nxt_pct = all["venueShare"]["value"]["nxtRatioPct"].as_f64().unwrap();
    assert!((krx_pct + nxt_pct - 100.0).abs() < 1e-9);
    assert_eq!(all["attribution"]["status"], "ok");
    assert_eq!(all["attribution"]["value"]["market"], "kospi");
    assert_eq!(all["attribution"]["value"]["topPositive"][0]["code"], "005930");
    assert_eq!(all["attribution"]["value"]["topNegative"][0]["code"], "000660");
    assert_eq!(all["maThrust"]["status"], "ok");
    assert_eq!(all["maThrust"]["value"]["totalStocks"], 3);
    assert_eq!(all["maThrust"]["value"]["asOf"], "2026-11-09");
    assert_eq!(all["maThrust"]["value"]["history20d"].as_array().unwrap().len(), 20);
    assert!((all["maThrust"]["value"]["above20Pct"].as_f64().unwrap() - 200.0 / 3.0).abs() < 1e-6);

    let (status, kospi) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200, "{kospi}");
    assert_eq!(kospi["scope"], "kospi");
    let hist_kospi: u64 = kospi["histogram"]["value"].as_array().unwrap().iter().map(|b| b["count"].as_u64().unwrap()).sum();
    assert_eq!(hist_kospi, 2);
    assert_eq!(kospi["maThrust"]["value"]["totalStocks"], 2);
    assert!((kospi["maThrust"]["value"]["above20Pct"].as_f64().unwrap() - 50.0).abs() < 1e-9);
    assert!((kospi["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 80.0).abs() < 1e-9);
    assert!((kospi["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 15.0).abs() < 1e-9);

    let (status, kosdaq) = h.get("/api/market-overview/derived?scope=kosdaq").await;
    assert_eq!(status, 200, "{kosdaq}");
    assert_eq!(kosdaq["scope"], "kosdaq");
    let hist_kosdaq: u64 = kosdaq["histogram"]["value"].as_array().unwrap().iter().map(|b| b["count"].as_u64().unwrap()).sum();
    assert_eq!(hist_kosdaq, 1);
    assert_eq!(kosdaq["attribution"]["value"]["market"], "kosdaq");
    assert_eq!(kosdaq["attribution"]["value"]["topPositive"][0]["code"], "247540");
    assert_eq!(kosdaq["maThrust"]["value"]["totalStocks"], 1);
    assert!((kosdaq["maThrust"]["value"]["above20Pct"].as_f64().unwrap() - 100.0).abs() < 1e-9);
    assert!((kosdaq["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    assert!((kosdaq["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 5.0).abs() < 1e-9);

    let (op_status, op_all) = h.get_operator("/api/market-overview/derived?scope=all").await;
    assert_eq!(op_status, 200, "{op_all}");
    assert_eq!(op_all["venueShare"]["status"], "ok");
    assert_eq!(op_all["attribution"]["status"], "ok");

    let (bad_status, bad_body) = h.get("/api/market-overview/derived?scope=unknown").await;
    assert_eq!((bad_status, bad_body["error"]["code"].as_str()), (400, Some("bad_request")));
    assert_eq!(h.broker_calls(), 0);
    let _ = &h.store_path;
}

#[tokio::test]
async fn missing_nxt_snapshot_and_empty_bar_store_degrade_per_part_without_broker_calls() {
    let today = day(2026, 11, 9);
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![])];
    let h = Harness::start(at(today, 10, 0, 0), listed, vec![]).await;
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        AS_OF,
        vec![row("005930", "20261109", 105, 100, 1_000)],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2_600.0, change_rate: 1.0, trade_million_won: 0 }],
    );
    write_board(
        &h.shared,
        DataKind::SnapshotKrx,
        today,
        AS_OF,
        vec![row("005930", "20261109", 105, 100, 1_000)],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["histogram"]["status"], "ok");
    assert_eq!(body["attribution"]["status"], "ok");
    assert_eq!(body["venueShare"]["status"], "failed");
    assert_eq!(body["venueShare"]["error"]["code"], "not_prepared");
    assert_eq!(body["maThrust"]["status"], "failed");
    assert_eq!(body["maThrust"]["error"]["code"], "not_prepared");
    assert_eq!(h.broker_calls(), 0);
}

#[tokio::test]
async fn empty_shared_boards_fail_all_parts_cleanly_with_null_received_at() {
    let today = day(2026, 11, 9);
    let h = Harness::start(at(today, 10, 0, 0), vec![], vec![]).await;
    let (status, body) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["receivedAt"], json!(null));
    assert_eq!(body["histogram"]["status"], "failed");
    assert_eq!(body["venueShare"]["status"], "failed");
    assert_eq!(body["attribution"]["status"], "failed");
    assert_eq!(body["maThrust"]["status"], "failed");
    assert_eq!(h.broker_calls(), 0);
}

struct SyntheticFixture {
    combined: Loaded<SnapshotBody>,
    krx: Loaded<SnapshotBody>,
    nxt: Loaded<SnapshotBody>,
    catalog: StockCatalog,
    closes: HashMap<StockCode, Vec<(KstDate, Price)>>,
    last_day: KstDate,
    trading_days: Vec<KstDate>,
}

fn synthetic_2600_fixture() -> SyntheticFixture {
    let last_day = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let all_days = trading_days_ending(last_day, 220);
    let trading_days = all_days[200..].to_vec();
    let mut listed = Vec::with_capacity(2_600);
    let mut combined_rows = Vec::with_capacity(2_600);
    let mut krx_rows = Vec::with_capacity(2_600);
    let mut nxt_rows = Vec::with_capacity(800);
    let mut closes = HashMap::with_capacity(2_600);
    for idx in 0..2_600u32 {
        let code_str = format!("{:06}", 100_000 + idx);
        let code = StockCode::parse(&code_str).unwrap();
        let market = if idx < 900 { Market::Kospi } else { Market::Kosdaq };
        listed.push(ListedMeta {
            code,
            name: format!("종목{idx:04}"),
            market,
            listed_shares: NonZeroU64::new(10_000_000 + u64::from(idx) * 1_000),
            is_etf_etn: false,
        });
        let base = 10_000 + u64::from(idx % 500) * 100;
        let delta_pct = (idx as i64 % 25) - 12;
        let current = ((base as i64 * (100 + delta_pct)) / 100).max(100) as u64;
        combined_rows.push(row(&code_str, "20261109", current, base, 500 + u64::from(idx)));
        krx_rows.push(row(&code_str, "20261109", current, base, 400 + u64::from(idx)));
        if idx < 800 {
            nxt_rows.push(row(&code_str, "20261109", current, base, 100 + u64::from(idx)));
        }
        let series: Vec<(KstDate, Price)> = all_days
            .iter()
            .rev()
            .enumerate()
            .map(|(offset, &d)| (d, price_won(base + ((offset as u64 + u64::from(idx)) % 15) * 10)))
            .collect();
        closes.insert(code, series);
    }
    let catalog = StockCatalog::from_listed(&listed);
    let indices = vec![
        IndexRow { code: "001".into(), name: "코스피".into(), level: 2_650.0, change_rate: 1.2, trade_million_won: 0 },
        IndexRow { code: "101".into(), name: "코스닥".into(), level: 850.0, change_rate: 0.8, trade_million_won: 0 },
    ];
    let make_loaded = |kind: DataKind, stocks: Vec<SnapshotRow>, idxs: Vec<IndexRow>| Loaded {
        header: Header::new(kind, today, AS_OF, AS_OF, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]),
        body: SnapshotBody { closing: false, requested: stocks.len() as u32, missing: 0, stocks, indices: idxs },
    };
    SyntheticFixture {
        combined: make_loaded(DataKind::SnapshotCombined, combined_rows, indices),
        krx: make_loaded(DataKind::SnapshotKrx, krx_rows, vec![]),
        nxt: make_loaded(DataKind::SnapshotNxt, nxt_rows, vec![]),
        catalog,
        closes,
        last_day,
        trading_days,
    }
}

#[test]
fn derive_market_snapshot_over_2600_stocks_is_correct_and_fast() {
    let f = synthetic_2600_fixture();
    let started = Instant::now();
    let card = derive_market_snapshot(&DerivedInputs {
        scope: MarketOverviewScope::All,
        phase: MarketOverviewPhase::Regular,
        combined: Some(&f.combined),
        krx: Some(&f.krx),
        nxt: Some(&f.nxt),
        overview_index: None,
        catalog: &f.catalog,
        closes: &f.closes,
        latest_day: Some(f.last_day),
        trading_days: &f.trading_days,
    });
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    match card.histogram {
        server::market_overview::MarketOverviewPart::Ok { value } => {
            let total: u32 = value.iter().map(|b| b.count).sum();
            assert_eq!(total, 2_600);
        }
        server::market_overview::MarketOverviewPart::Failed { error } => panic!("histogram failed: {error:?}"),
    }
    match card.ma_thrust {
        server::market_overview::MarketOverviewPart::Ok { value } => {
            assert_eq!(value.total_stocks, 2_600);
            assert_eq!(value.history_20d.len(), 20);
        }
        server::market_overview::MarketOverviewPart::Failed { error } => panic!("ma_thrust failed: {error:?}"),
    }
    assert!(elapsed_ms < 250.0, "2,600-stock debug derivation took {elapsed_ms:.2} ms");
}

#[test]
#[ignore]
fn perf_derive_market_snapshot_2600_stocks_p95_under_15ms() {
    let f = synthetic_2600_fixture();
    let iterations = 40;
    let mut samples_ms = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let started = Instant::now();
        let card = derive_market_snapshot(&DerivedInputs {
            scope: MarketOverviewScope::All,
            phase: MarketOverviewPhase::Regular,
            combined: Some(&f.combined),
            krx: Some(&f.krx),
            nxt: Some(&f.nxt),
            overview_index: None,
            catalog: &f.catalog,
            closes: &f.closes,
            latest_day: Some(f.last_day),
            trading_days: &f.trading_days,
        });
        std::hint::black_box(card);
        samples_ms.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    samples_ms.sort_by(f64::total_cmp);
    let p50 = samples_ms[iterations / 2];
    let p95 = samples_ms[(iterations * 95) / 100];
    let max = *samples_ms.last().unwrap();
    println!("derive_market_snapshot(2600 stocks): p50={p50:.3}ms p95={p95:.3}ms max={max:.3}ms");
    assert!(p95 <= 15.0, "p95 {p95:.3}ms exceeded 15ms budget");
}

#[tokio::test]
async fn untraded_zero_current_price_rows_do_not_corrupt_histogram_and_attribution() {
    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
    ];
    let h = Harness::start_with(at(today, 8, 15, 0), listed, vec![], None, true).await;
    let indices = vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2_500.0, change_rate: 0.0, trade_million_won: 0 }];
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        AS_OF,
        vec![
            row("005930", "20261109", 10_000, 10_000, 500),
            SnapshotRow {
                code: "000660".to_owned(),
                day: "20261109".to_owned(),
                current_won: 0,
                base_won: 10_000,
                open_won: 0,
                high_won: 0,
                low_won: 0,
                volume: 0,
                traded_million_won: 0,
                traded_at: None,
            },
        ],
        indices,
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200);
    let buckets = body["histogram"]["value"].as_array().unwrap();
    assert_eq!(buckets[0]["label"], "≤-10%");
    assert_eq!(buckets[0]["count"], 0);
    assert!(body["attribution"]["value"]["topNegative"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn partial_write_ahead_of_last_day_and_halted_stock_are_retained_in_ma_thrust() {
    let days = trading_days_ending(day(2026, 11, 9), 21);
    let d19 = days[19];
    let d20 = days[20];
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
        listing("035420", "NAVER", Market::Kospi, 1_000_000, vec![]),
    ];
    let flat_20 = vec![100u64; 20];
    let h = Harness::start_with(
        at(d20, 16, 0, 0),
        listed,
        vec![
            bar_series("005930", &days, &[100u64; 21]),
            bar_series("000660", &days[..20], &flat_20),
            bar_series("035420", &days[..20], &flat_20),
        ],
        Some(d19),
        true,
    )
    .await;
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        d20,
        AS_OF,
        vec![
            row("005930", &d20.yyyymmdd(), 110, 100, 1_000),
            row("000660", &d20.yyyymmdd(), 110, 100, 1_000),
            row("035420", &d20.yyyymmdd(), 110, 100, 1_000),
        ],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200);
    assert_eq!(body["maThrust"]["value"]["totalStocks"], 3);
}

#[tokio::test]
async fn trading_halt_gap_does_not_shift_ma_thrust_history_dates() {
    let days = trading_days_ending(day(2026, 11, 6), 22);
    let d19 = days[19];
    let d20 = days[20];
    let d21 = days[21];
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
    ];
    let mut samsung_closes = vec![100u64; 22];
    samsung_closes[21] = 200;
    let mut hynix_days: Vec<KstDate> = days[..20].to_vec();
    hynix_days.push(d21);
    let mut hynix_closes = vec![100u64; 21];
    hynix_closes[19] = 200;
    hynix_closes[20] = 200;

    let h = Harness::start_with(
        at(d21, 16, 0, 0),
        listed,
        vec![
            bar_series("005930", &days, &samsung_closes),
            bar_series("000660", &hynix_days, &hynix_closes),
        ],
        Some(d21),
        true,
    )
    .await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200);
    let history = body["maThrust"]["value"]["history20d"].as_array().unwrap();
    let point_d19 = history.iter().find(|p| p["date"] == d19.to_string()).unwrap();
    let point_d20 = history.iter().find(|p| p["date"] == d20.to_string()).unwrap();
    assert!((point_d19["above20Pct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((point_d20["above20Pct"].as_f64().unwrap() - 0.0).abs() < 1e-6);
}

#[tokio::test]
async fn today_overlay_append_does_not_leak_to_scope_with_zero_today_quotes() {
    let days = trading_days_ending(day(2026, 11, 6), 20);
    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let mut kosdaq_closes = vec![100u64; 20];
    kosdaq_closes[19] = 110;
    let h = Harness::start_with(
        at(today, 9, 5, 0),
        listed,
        vec![
            bar_series("005930", &days, &[100u64; 20]),
            bar_series("247540", &days, &kosdaq_closes),
        ],
        Some(days[19]),
        true,
    )
    .await;
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        AS_OF,
        vec![row("005930", "20261109", 120, 100, 1_000)],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kosdaq").await;
    assert_eq!(status, 200);
    assert_eq!(body["maThrust"]["value"]["asOf"], "2026-11-06");
}

#[tokio::test]
async fn empty_catalog_with_single_market_scope_fails_histogram_and_venue_share() {
    let today = day(2026, 11, 9);
    let h = Harness::start_with(at(today, 10, 0, 0), vec![], vec![], None, false).await;
    let stocks = vec![row("005930", "20261109", 110, 100, 5_000)];
    write_board(&h.shared, DataKind::SnapshotCombined, today, AS_OF, stocks.clone(), vec![]);
    write_board(&h.shared, DataKind::SnapshotKrx, today, AS_OF, stocks.clone(), vec![]);
    write_board(&h.shared, DataKind::SnapshotNxt, today, AS_OF, stocks, vec![]);
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200);
    assert_eq!(body["histogram"]["status"], "failed");
    assert_eq!(body["histogram"]["error"]["code"], "not_prepared");
    assert_eq!(body["venueShare"]["status"], "failed");
    assert_eq!(body["venueShare"]["error"]["code"], "not_prepared");
}

#[test]
fn attribution_rejects_non_finite_and_invalid_index_inputs() {
    let rows = [row("005930", "20261109", 110, 100, 100)];
    let refs: Vec<&SnapshotRow> = rows.iter().collect();
    let mut shares = HashMap::new();
    shares.insert(StockCode::parse("005930").unwrap(), 1_000_000);
    let mut names = HashMap::new();
    names.insert(StockCode::parse("005930").unwrap(), "삼성전자".to_owned());

    assert!(attribution_of(Market::Kospi, f64::NAN, 1.0, &refs, &shares, &names).is_none());
    assert!(attribution_of(Market::Kospi, f64::INFINITY, 1.0, &refs, &shares, &names).is_none());
    assert!(attribution_of(Market::Kospi, 0.0, 1.0, &refs, &shares, &names).is_none());
    assert!(attribution_of(Market::Kospi, 2_500.0, f64::NAN, &refs, &shares, &names).is_none());
    assert!(attribution_of(Market::Kospi, 2_500.0, f64::INFINITY, &refs, &shares, &names).is_none());
    assert!(attribution_of(Market::Kospi, 2_500.0, -100.0, &refs, &shares, &names).is_none());
}

#[tokio::test]
async fn daily_bars_backfill_histogram_when_combined_snapshot_is_missing() {
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
    ];
    let mut up = vec![100u64; 20];
    up[19] = 104;
    let mut down = vec![100u64; 20];
    down[19] = 97;
    let h = Harness::start(at(today, 10, 0, 0), listed, vec![bar_series("005930", &days, &up), bar_series("000660", &days, &down)]).await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["histogram"]["status"], "ok");
    let total: u64 = body["histogram"]["value"].as_array().unwrap().iter().map(|b| b["count"].as_u64().unwrap()).sum();
    assert_eq!(total, 2);
}

#[tokio::test]
async fn minute_book_fills_venue_share_when_venue_snapshots_are_absent() {
    use server::shared_data::{MinuteBar, MinuteInstrument, MinuteTrade, MinuteVenue, minute_path};

    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let h = Harness::start(at(today, 10, 30, 0), listed, vec![]).await;
    let path = minute_path(&h.shared, &today.yyyymmdd(), "collect-01");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let header = Header::new(DataKind::Minute, today, AS_OF, AS_OF, vec![SourceKey { key_name: "collect-01".into(), broker: Broker::Kiwoom }]);
    let bars = [
        MinuteBar::started_by("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, MinuteTrade { price: 70_000.0, volume: 100_000, value: 8_000_000_000, sec: 32_410 }),
        MinuteBar::started_by("005930", MinuteInstrument::Stock, Some(MinuteVenue::Nxt), 540, MinuteTrade { price: 70_000.0, volume: 20_000, value: 2_000_000_000, sec: 32_410 }),
        MinuteBar::started_by("247540", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, MinuteTrade { price: 100_000.0, volume: 30_000, value: 3_000_000_000, sec: 32_415 }),
        MinuteBar::started_by("247540", MinuteInstrument::Stock, Some(MinuteVenue::Nxt), 540, MinuteTrade { price: 100_000.0, volume: 10_000, value: 1_000_000_000, sec: 32_415 }),
    ];
    let mut lines = serde_json::to_string(&header).unwrap();
    lines.push('\n');
    for bar in &bars {
        lines.push_str(&serde_json::to_string(bar).unwrap());
        lines.push('\n');
    }
    std::fs::write(&path, lines).unwrap();
    h.poll().await;

    let (status, all) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(all["venueShare"]["status"], "ok");
    assert!((all["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 110.0).abs() < 1e-9);
    assert!((all["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 30.0).abs() < 1e-9);
    assert_eq!(h.broker_calls(), 0);

    let (status, kospi) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200, "{kospi}");
    assert!((kospi["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 80.0).abs() < 1e-9);
    assert!((kospi["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    assert_eq!(h.broker_calls(), 0);
}

#[tokio::test]
async fn direct_mode_without_shared_data_resolves_attribution_and_venue_share_from_live_kiwoom_and_persists() {
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let mut up = vec![100u64; 20];
    up[19] = 110;
    let mut down = vec![100u64; 20];
    down[19] = 95;

    let fake = ScriptedTransport::new();
    fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {
                    "stk_cd": "001",
                    "stk_nm": "종합(KOSPI)",
                    "cur_prc": "2650.00",
                    "flu_rt": "+1.20",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "700000"
                },
                {
                    "stk_cd": "101",
                    "stk_nm": "종합(KOSDAQ)",
                    "cur_prc": "850.00",
                    "flu_rt": "+0.80",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "300000"
                }
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );
    fake.respond_with(
        "ka10095",
        200,
        json!({
            "atn_stk_infr": [
                {"stk_cd": "005930_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "110", "base_pric": "100", "open_pric": "100", "high_pric": "110", "low_pric": "100", "trde_qty": "1000", "trde_prica": "200000"},
                {"stk_cd": "247540_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "95", "base_pric": "100", "open_pric": "100", "high_pric": "100", "low_pric": "95", "trde_qty": "500", "trde_prica": "50000"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );

    let clock = Clock::fake(at(today, 10, 15, 0));
    let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
    let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let symbol_infos: Vec<SymbolInfo> = listed
        .iter()
        .map(|item| SymbolInfo {
            symbol: Symbol::Stock(item.code),
            name: item.name.clone(),
            kind: SymbolKind::Common,
            market: match item.market {
                Market::Kospi => domain::Market::Kospi,
                Market::Kosdaq => domain::Market::Kosdaq,
            },
            nxt_enabled: true,
        })
        .collect();
    symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::support::template_db::open_app_db(&tmp.path().join("vally.db")).await;
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, events) = tokio::sync::mpsc::channel(1);
    let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
    store.replace_listing(&listed).unwrap();
    store.write(&[bar_series("005930", &days, &up), bar_series("247540", &days, &down)]).unwrap();
    let state = application(ApplicationInputs {
        rest: rest.clone(),
        clock: clock.clone(),
        symbols,
        db,
        screener_store: store,
        stream: (stream, events),
        static_dir: tmp.path().to_owned(),
        screener_update_on_connect: false,
    });
    rest.set_access(Access::Open);
    let app = router(state.clone());

    let get = |path: &'static str| {
        let app = app.clone();
        async move {
            let response = app.oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
            let status = response.status().as_u16();
            let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (status, body)
        }
    };

    let (status, all) = get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(all["attribution"]["status"], "ok", "{all}");
    assert_eq!(all["attribution"]["value"]["topPositive"][0]["code"], "005930");
    assert_eq!(all["venueShare"]["status"], "ok", "{all}");
    assert!((all["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 10_000.0).abs() < 1e-9);
    assert!((all["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 2_500.0).abs() < 1e-9);
    assert!((all["venueShare"]["value"]["krxRatioPct"].as_f64().unwrap() - 80.0).abs() < 1e-9);
    let quotes_after_all = fake.calls().iter().filter(|c| c.api_id == "ka10095").count();
    assert_eq!(quotes_after_all, 1);

    let (status, kospi) = get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200, "{kospi}");
    assert!((kospi["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 7_000.0).abs() < 1e-9);
    assert!((kospi["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 2_000.0).abs() < 1e-9);
    let quotes_after_kospi = fake.calls().iter().filter(|c| c.api_id == "ka10095").count();
    assert_eq!(quotes_after_kospi, 1);

    rest.set_access(Access::Closed);
    clock.jump(120);
    let (status, fallback) = get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{fallback}");
    assert_eq!(fallback["venueShare"]["status"], "ok");
    assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-09");
    assert_eq!(fallback["attribution"]["status"], "ok");
    assert_eq!(fallback["attribution"]["value"]["snapshotDay"], "2026-11-06");
}

#[tokio::test]
async fn direct_mode_with_passive_shared_snapshots_uses_live_fallback_instead_of_stale_bins() {
    let stale_day = day(2026, 11, 5);
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let mut up = vec![100u64; 20];
    up[19] = 110;
    let mut down = vec![100u64; 20];
    down[19] = 95;

    let fake = ScriptedTransport::new();
    fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {
                    "stk_cd": "001",
                    "stk_nm": "종합(KOSPI)",
                    "cur_prc": "2650.00",
                    "flu_rt": "+1.20",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "700000"
                },
                {
                    "stk_cd": "101",
                    "stk_nm": "종합(KOSDAQ)",
                    "cur_prc": "850.00",
                    "flu_rt": "+0.80",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "300000"
                }
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );
    fake.respond_with(
        "ka10095",
        200,
        json!({
            "atn_stk_infr": [
                {"stk_cd": "005930_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "110", "base_pric": "100", "open_pric": "100", "high_pric": "110", "low_pric": "100", "trde_qty": "1000", "trde_prica": "200000"},
                {"stk_cd": "247540_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "95", "base_pric": "100", "open_pric": "100", "high_pric": "100", "low_pric": "95", "trde_qty": "500", "trde_prica": "50000"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );

    let clock = Clock::fake(at(today, 10, 15, 0));
    let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
    let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let symbol_infos: Vec<SymbolInfo> = listed
        .iter()
        .map(|item| SymbolInfo {
            symbol: Symbol::Stock(item.code),
            name: item.name.clone(),
            kind: SymbolKind::Common,
            market: match item.market {
                Market::Kospi => domain::Market::Kospi,
                Market::Kosdaq => domain::Market::Kosdaq,
            },
            nxt_enabled: true,
        })
        .collect();
    symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::support::template_db::open_app_db(&tmp.path().join("vally.db")).await;
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, events) = tokio::sync::mpsc::channel(1);
    let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
    store.replace_listing(&listed).unwrap();
    store.write(&[bar_series("005930", &days, &up), bar_series("247540", &days, &down)]).unwrap();
    let state = application(ApplicationInputs {
        rest: rest.clone(),
        clock: clock.clone(),
        symbols,
        db,
        screener_store: store,
        stream: (stream, events),
        static_dir: tmp.path().to_owned(),
        screener_update_on_connect: false,
    });
    rest.set_access(Access::Open);

    let passive_dir = tmp.path().join("passive-shared");
    let stale_ts = at(stale_day, 15, 30, 0).unix();
    write_board(
        &passive_dir,
        DataKind::SnapshotCombined,
        stale_day,
        stale_ts,
        vec![row("005930", "20261105", 90, 100, 100)],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2_000.0, change_rate: -3.0, trade_million_won: 0 }],
    );
    write_board(&passive_dir, DataKind::SnapshotKrx, stale_day, stale_ts, vec![row("005930", "20261105", 90, 100, 100)], vec![]);
    write_board(&passive_dir, DataKind::SnapshotNxt, stale_day, stale_ts, vec![row("005930", "20261105", 90, 100, 900)], vec![]);
    state.shared_data.poll_once(&passive_dir).await;
    assert!(!state.shared_data.is_enabled());

    let app = router(state.clone());
    let response = app
        .oneshot(Request::get("/api/market-overview/derived?scope=all").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["venueShare"]["status"], "ok", "{body}");
    assert!((body["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 10_000.0).abs() < 1e-9, "{body}");
    assert!((body["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 2_500.0).abs() < 1e-9, "{body}");
    assert!(body["venueShare"]["value"].get("snapshotDay").is_none(), "{body}");
}

#[tokio::test]
async fn shared_mode_rejects_stale_previous_day_derived_snapshots_on_weekday() {
    let yesterday = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![])];
    let h = Harness::start(at(today, 10, 0, 0), listed, vec![]).await;
    let stale_ts = at(yesterday, 15, 30, 0).unix();
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        yesterday,
        stale_ts,
        vec![row("005930", "20261106", 110, 100, 1_000)],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2_600.0, change_rate: 1.0, trade_million_won: 0 }],
    );
    write_board(&h.shared, DataKind::SnapshotKrx, yesterday, stale_ts, vec![row("005930", "20261106", 110, 100, 5_000)], vec![]);
    write_board(&h.shared, DataKind::SnapshotNxt, yesterday, stale_ts, vec![row("005930", "20261106", 110, 100, 1_000)], vec![]);
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["venueShare"]["status"], "failed", "{body}");
    assert_eq!(body["attribution"]["status"], "failed", "{body}");
    assert_eq!(body["histogram"]["status"], "failed", "{body}");
}

#[test]
fn derive_market_snapshot_rejects_mismatched_krx_and_nxt_observation_days() {
    let yesterday = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let krx = Loaded {
        header: Header::new(DataKind::SnapshotKrx, yesterday, AS_OF - 86_400, AS_OF - 86_400, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]),
        body: SnapshotBody {
            closing: true,
            requested: 1,
            missing: 0,
            stocks: vec![row("005930", "20261106", 50_000, 50_000, 5_000)],
            indices: vec![],
        },
    };
    let nxt = Loaded {
        header: Header::new(DataKind::SnapshotNxt, today, AS_OF, AS_OF, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]),
        body: SnapshotBody {
            closing: false,
            requested: 1,
            missing: 0,
            stocks: vec![row("005930", "20261109", 50_500, 50_000, 300)],
            indices: vec![],
        },
    };
    let catalog = StockCatalog::default();
    let closes = HashMap::new();
    let card = derive_market_snapshot(&DerivedInputs {
        scope: MarketOverviewScope::All,
        phase: MarketOverviewPhase::PreMarket,
        combined: None,
        krx: Some(&krx),
        nxt: Some(&nxt),
        overview_index: None,
        catalog: &catalog,
        closes: &closes,
        latest_day: None,
        trading_days: &[],
    });
    match card.venue_share {
        server::market_overview::MarketOverviewPart::Failed { error } => {
            assert_eq!(error.code, server::api::ApiErrorCode::NotPrepared);
        }
        server::market_overview::MarketOverviewPart::Ok { value } => {
            panic!("expected NotPrepared for mismatched venue days, got {value:?}");
        }
    }
}

#[tokio::test]
async fn operator_falls_back_to_live_kiwoom_when_shared_dir_has_no_snapshots_while_public_makes_zero_calls() {
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let mut up = vec![100u64; 20];
    up[19] = 110;
    let mut down = vec![100u64; 20];
    down[19] = 95;

    let h = Harness::start(at(today, 10, 15, 0), listed, vec![bar_series("005930", &days, &up), bar_series("247540", &days, &down)]).await;
    h.fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {
                    "stk_cd": "001",
                    "stk_nm": "종합(KOSPI)",
                    "cur_prc": "2650.00",
                    "flu_rt": "+1.20",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "700000"
                },
                {
                    "stk_cd": "101",
                    "stk_nm": "종합(KOSDAQ)",
                    "cur_prc": "850.00",
                    "flu_rt": "+0.80",
                    "rising": "400",
                    "stdns": "50",
                    "fall": "350",
                    "upl": "2",
                    "lst": "1",
                    "trde_prica": "300000"
                }
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );
    h.fake.respond_with(
        "ka10095",
        200,
        json!({
            "atn_stk_infr": [
                {"stk_cd": "005930_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "110", "base_pric": "100", "open_pric": "100", "high_pric": "110", "low_pric": "100", "trde_qty": "1000", "trde_prica": "200000"},
                {"stk_cd": "247540_NX", "dt": "20261109", "cntr_tm": "101500", "cur_prc": "95", "base_pric": "100", "open_pric": "100", "high_pric": "100", "low_pric": "95", "trde_qty": "500", "trde_prica": "50000"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );

    let (pub_status, pub_body) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(pub_status, 200, "{pub_body}");
    assert_eq!(pub_body["venueShare"]["status"], "failed", "{pub_body}");
    assert_eq!(pub_body["attribution"]["status"], "failed", "{pub_body}");
    assert_eq!(h.broker_calls(), 0);

    let (op_status, op_body) = h.get_operator("/api/market-overview/derived?scope=all").await;
    assert_eq!(op_status, 200, "{op_body}");
    assert_eq!(op_body["attribution"]["status"], "ok", "{op_body}");
    assert_eq!(op_body["attribution"]["value"]["topPositive"][0]["code"], "005930");
    assert_eq!(op_body["venueShare"]["status"], "ok", "{op_body}");
    assert!((op_body["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 10_000.0).abs() < 1e-9);
    assert!((op_body["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 2_500.0).abs() < 1e-9);
    assert!(h.broker_calls() > 0);
}

#[tokio::test]
async fn premarket_derived_uses_nxt_histogram_universe_nxt_only_venue_share_and_previous_close_attribution_base() {
    let today = day(2026, 11, 9);
    let days = trading_days_ending(day(2026, 11, 6), 25);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 100_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 100_000, vec![]),
        listing("035420", "NAVER", Market::Kospi, 100_000, vec![]),
    ];
    let bars = vec![
        bar_series("005930", &days, &vec![100; days.len()]),
        bar_series("000660", &days, &vec![100; days.len()]),
        bar_series("035420", &days, &vec![100; days.len()]),
    ];
    let h = Harness::start(at(today, 8, 30, 0), listed, bars).await;
    let as_of = at(today, 8, 30, 0).unix();
    write_board(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        as_of,
        vec![
            row("005930", "20261109", 106, 100, 12_000),
            row("000660", "20261109", 97, 100, 8_000),
            row("035420", "20261109", 100, 100, 0),
        ],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 3000.0, change_rate: 5.0, trade_million_won: 0 }],
    );
    write_board(
        &h.shared,
        DataKind::SnapshotKrx,
        today,
        as_of,
        vec![
            row("005930", "20261109", 100, 100, 0),
            row("000660", "20261109", 100, 100, 0),
            row("035420", "20261109", 100, 100, 0),
        ],
        vec![],
    );
    write_board(
        &h.shared,
        DataKind::SnapshotNxt,
        today,
        as_of,
        vec![
            row("005930", "20261109", 106, 100, 12_000),
            row("000660", "20261109", 97, 100, 8_000),
        ],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=kospi").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["phase"], "preMarket");
    assert_eq!(body["histogramBasis"], "nxtPreMarket");
    let total_hist: u64 = body["histogram"]["value"].as_array().unwrap().iter().map(|b| b["count"].as_u64().unwrap()).sum();
    assert_eq!(total_hist, 2, "장전 히스토그램 모수는 NXT 대상 종목만 포함한다: {body}");
    let flat_bucket = body["histogram"]["value"].as_array().unwrap().iter().find(|b| b["label"] == "-0.5~+0.5%").unwrap();
    assert_eq!(flat_bucket["count"], 0, "비NXT 0% 종목이 보합 구간에 쌓이지 않는다: {body}");

    assert_eq!(body["venueShare"]["status"], "ok", "{body}");
    assert_eq!(body["venueShare"]["value"]["krxTradeValueEok"], 0.0);
    assert_eq!(body["venueShare"]["value"]["nxtTradeValueEok"], 200.0);
    assert_eq!(body["venueShare"]["value"]["nxtRatioPct"], 100.0);

    assert_eq!(body["attribution"]["status"], "ok", "{body}");
    assert_eq!(body["attribution"]["value"]["basis"], "nxtPreMarket");
    assert_eq!(body["attribution"]["value"]["indexChangePoints"], 0.0);
    let top_pos_points = body["attribution"]["value"]["topPositive"][0]["points"].as_f64().unwrap();
    assert!((top_pos_points - 60.0).abs() < 1e-6, "전일 종가 지수(3000) 기준 기여도를 계산해야 한다: {top_pos_points}");
}
