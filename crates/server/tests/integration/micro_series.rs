use crate::support;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, Period, TimeOfDay};
use duckdb::Connection;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use server::clock::{Clock, kst};
use server::collected::kind::{Brokers, CollectedKind, CollectedTradeTick, ProgramFlow, TradeTicks};
use server::collected_host::{CollectedHost, CollectedServices, SourceBudget};
use server::config::{KisCredentials, Secret};
use server::http::{ApiFailure, AppState, SourceReads, router};
use server::kis::auth::KisAuth;
use server::kis::overview::KisOverview;
use server::kis::rest::KisRest;
use server::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
use server::kis::transport::{HttpRequest as KisHttpRequest, HttpResponse as KisHttpResponse, Transport as KisTransport, TransportError as KisTransportError};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::Transport;
use server::market_source::OverviewSource;
use server::market_source::route::Picked;
use server::market_source::stream::TradeSide;
use server::micro_series::{MicroSeriesCache, aggregate_tick_cvd_day, routes_with_cache};
use server::screener::Screener;
use server::shared_data::micro_minutes::{
    self, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE, COL_PROGRAM_BUY_MILLION_WON,
    COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON, COL_RETAIL_NET_WON, COL_SELL_VOLUME, COL_SYMBOL,
    COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES, COL_WHALE_NET_WON, DEFAULT_BUCKETS, DayBounds, METADATA_BUCKETS,
    METADATA_FORMAT_VERSION, MicroMinuteRow, ProgramMinuteSummary, StockMinuteFolder,
};
use server::shared_data::{CollectorPaths, FlowDescription, FlowRow, FlowWriter, daily_micro_path, flow_links_path, flow_path};
use server::symbols::{Directory, SymbolDirectory};
use support::{ScriptedReply, ScriptedTransport};
use tower::ServiceExt;

const CLOSED: &str = "20261123";
const TODAY: &str = "20261124";
const BUCKETS: u64 = 64;

fn date_of(day: u8) -> KstDate {
    KstDate::new(2026, 11, day).unwrap()
}

fn at_sec(day: u8, hour: u32, minute: u32, second: u32) -> i64 {
    kst(date_of(day), hour, minute, second).unix()
}

fn bucket_file(symbol: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in symbol.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{:03}.parquet", hash % BUCKETS)
}

fn write_complete(data: &Path, date: &str) {
    let folder = data.join("store").join(date);
    std::fs::create_dir_all(&folder).unwrap();
    let complete = json!({
        "format_version": 1,
        "verify": {"passed": true, "buckets": BUCKETS},
        "raw_files": {"collect-01/0900-000.jsonl.zst": 10},
        "stocks": [{"code": "005930", "key": "collect-01", "registered": true, "received": true, "gaps": [], "handoff": null}],
    });
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
}

fn write_parquet(data: &Path, date: &str, type_code: &str, symbol_bucket: &str, rows: &[String]) {
    let parquet = data.join("store").join(date).join(type_code).join(bucket_file(symbol_bucket));
    std::fs::create_dir_all(parquet.parent().unwrap()).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!("SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)", rows.join(" UNION ALL "), parquet.display()))
        .unwrap();
}

fn tick_sql(recv_ms: i64, hhmmss: &str, price: u64, signed_qty: i64) -> String {
    let f15_plus = signed_qty > 0;
    format!(
        "SELECT '005930_AL' AS symbol, {recv_ms}::BIGINT AS recv_ms, '{hhmmss}' AS f20, {price}::BIGINT AS f10, {signed_qty}::BIGINT AS f15, {f15_plus}::BOOLEAN AS f15_plus, 0::BIGINT AS f1313, 'KRX' AS f9081"
    )
}

fn program_sql(recv_ms: i64, hhmmss: &str, sell_amt: u64, buy_amt: u64, net_qty: i64, net_amt: i64) -> String {
    format!(
        "SELECT '005930_AL' AS symbol, {recv_ms}::BIGINT AS recv_ms, '{hhmmss}' AS f20, 70000::BIGINT AS f10, 100::BIGINT AS f202, {sell_amt}::BIGINT AS f204, 200::BIGINT AS f206, {buy_amt}::BIGINT AS f208, {net_qty}::BIGINT AS f210, 0::BIGINT AS f211, {net_amt}::BIGINT AS f212, 0::BIGINT AS f213"
    )
}

fn tick_flow_row(recv_ms: i64, hhmmss: &str, price: u64, signed_qty: i64) -> FlowRow {
    FlowRow {
        recv_ms,
        values: vec![
            Some(hhmmss.to_owned()),
            Some(price.to_string()),
            Some(format!("{signed_qty:+}")),
            Some("0".to_owned()),
            Some("KRX".to_owned()),
        ],
    }
}

fn program_flow_row(recv_ms: i64, hhmmss: &str, sell_amt: u64, buy_amt: u64, net_qty: i64, net_amt: i64) -> FlowRow {
    FlowRow {
        recv_ms,
        values: vec![
            Some(hhmmss.to_owned()),
            Some("70000".to_owned()),
            Some("100".to_owned()),
            Some(sell_amt.to_string()),
            Some("200".to_owned()),
            Some(buy_amt.to_string()),
            Some(format!("{net_qty:+}")),
            Some("0".to_owned()),
            Some(format!("{net_amt:+}")),
            Some("0".to_owned()),
        ],
    }
}

struct Harness {
    app: Router,
    state: Arc<AppState>,
    clock: Clock,
    data: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start(enabled: bool) -> Harness {
        Self::build(enabled, ScriptedTransport::new().transport(), Access::Closed).await
    }

    async fn with_kiwoom(enabled: bool, transport: Arc<dyn Transport>) -> Harness {
        Self::build(enabled, transport, Access::Open).await
    }

    async fn build(enabled: bool, transport: Arc<dyn Transport>, access: Access) -> Harness {
        let clock = Clock::fake(kst(date_of(24), 10, 0, 0));
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(transport, auth, clock.clone());
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let symbols = Arc::new(SymbolDirectory::default());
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
        rest.set_access(access);
        let data = tmp.path().join("hoga");
        if enabled {
            state.collector_paths.configure(CollectorPaths::hoga_only(data.clone()));
            state.screener.read_daily_micro(data.join("shared"));
        }
        Harness { app: router(state.clone()), state, clock, data, _tmp: tmp }
    }

    fn shared(&self) -> PathBuf {
        self.data.join("shared")
    }

    fn write_daily_micro(&self, date: u32, rows: &[(&str, i64, i32)]) {
        let path = daily_micro_path(&self.shared(), date);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "SET threads = 1;
             CREATE TABLE tmp_micro (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);",
        )
        .unwrap();
        let mut appender = conn.appender("tmp_micro").unwrap();
        for &(symbol, program_net_won, program_share_bps) in rows {
            appender
                .append_row(duckdb::params![date as i32, symbol, 0i64, program_net_won, program_share_bps, 0i64, 0i32, 0i32, 0i32])
                .unwrap();
        }
        appender.flush().unwrap();
        drop(appender);
        let escaped = path.to_string_lossy().replace('\'', "''");
        conn.execute_batch(&format!("COPY tmp_micro TO '{escaped}' (FORMAT parquet);")).unwrap();
    }

    fn write_flow<K: CollectedKind>(&self, date: &str, key: &str, rows: &[FlowRow]) {
        let path = flow_path(&self.shared(), date, K::TYPE_CODE, "005930", key);
        FlowWriter::open(&path, FlowDescription::new(K::TYPE_CODE, "005930", date, key, K::fids()))
            .unwrap()
            .append(rows)
            .unwrap();
    }

    fn write_links(&self, date: &str, key: &str, lines: &[(i64, &str)]) {
        let path = flow_links_path(&self.shared(), date, key);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let text: String = lines.iter().map(|(t, event)| format!("{}\n", json!({"t": t * 1000, "event": event}))).collect();
        std::fs::write(path, text).unwrap();
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap_or(Value::Null))
    }
}

#[tokio::test]
async fn rejects_bad_symbol_index_and_non_intraday_periods() {
    let h = Harness::start(true).await;
    for path in [
        "/api/symbols/bad/tick-cvd?period=1m",
        "/api/symbols/IDX:001/tick-cvd?period=1m",
        "/api/symbols/005930/tick-cvd?period=D",
        "/api/symbols/005930/tick-cvd?period=W",
        "/api/symbols/005930/tick-cvd?period=2m",
        "/api/symbols/005930/tick-cvd",
        "/api/symbols/005930/tick-cvd?period=1m&from=200&to=100",
        "/api/symbols/IDX:001/program-series?period=5m",
        "/api/symbols/IDX:001/program-series?period=D",
        "/api/symbols/005930/program-series?period=2m",
        "/api/symbols/005930/program-series",
        "/api/symbols/005930/program-series?period=D&from=200&to=100",
    ] {
        let (status, body) = h.get(path).await;
        assert_eq!(status, 400, "{path}: {body}");
        assert_eq!(body["error"]["code"], "bad_request", "{path}: {body}");
    }
}

#[tokio::test]
async fn disabled_and_not_collected_states_return_cleanly() {
    let disabled = Harness::start(false).await;
    for path in [
        "/api/symbols/005930/tick-cvd?period=1m",
        "/api/symbols/005930/program-series?period=1m",
        "/api/symbols/005930/program-series?period=D",
        "/api/symbols/005930/program-series?period=W",
    ] {
        let (status, body) = disabled.get(path).await;
        assert_eq!(status, 200, "{path}: {body}");
        assert_eq!(body["state"], "disabled", "{path}: {body}");
        assert_eq!(body["points"], json!([]));
    }

    let enabled = Harness::start(true).await;
    for path in [
        "/api/symbols/000660/tick-cvd?period=1m",
        "/api/symbols/000660/program-series?period=5m",
        "/api/symbols/000660/program-series?period=D",
        "/api/symbols/000660/program-series?period=M",
    ] {
        let (status, body) = enabled.get(path).await;
        assert_eq!(status, 200, "{path}: {body}");
        assert_eq!(body["state"], "not_collected", "{path}: {body}");
        assert_eq!(body["points"], json!([]));
    }
}

#[tokio::test]
async fn tick_cvd_classifies_exact_boundaries_and_resets_cumulatively_per_day() {
    let h = Harness::start(true).await;
    write_complete(&h.data, CLOSED);
    write_parquet(
        &h.data,
        CLOSED,
        "0B",
        "005930_AL",
        &[
            tick_sql(at_sec(23, 9, 0, 1) * 1000, "090001", 4_999_999, 1),
            tick_sql(at_sec(23, 9, 0, 2) * 1000, "090002", 5_000_000, 1),
            tick_sql(at_sec(23, 9, 0, 3) * 1000, "090003", 29_999_999, -1),
            tick_sql(at_sec(23, 9, 0, 4) * 1000, "090004", 30_000_000, 1),
            tick_sql(at_sec(23, 9, 1, 1) * 1000, "090101", 99_999_999, -1),
            tick_sql(at_sec(23, 9, 1, 2) * 1000, "090102", 100_000_000, 1),
        ],
    );
    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<TradeTicks>(
        TODAY,
        "collect-01",
        &[
            tick_flow_row(at_sec(24, 9, 0, 5) * 1000, "090005", 100_000, -1_500),
            tick_flow_row(at_sec(24, 9, 0, 10) * 1000, "090010", 1_000, 1_000),
        ],
    );

    let from = at_sec(23, 9, 0, 0);
    let to = at_sec(24, 9, 5, 0);
    let (status, body) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 3, "{body}");

    assert_eq!(points[0]["t"], at_sec(23, 9, 0, 0));
    assert!((points[0]["retailNetMillionWon"].as_f64().unwrap() - 4.999_999).abs() < 1e-6);
    assert!((points[0]["midNetMillionWon"].as_f64().unwrap() - (-24.999_999)).abs() < 1e-6);
    assert!((points[0]["largeNetMillionWon"].as_f64().unwrap() - 30.0).abs() < 1e-6);
    assert!((points[0]["whaleNetMillionWon"].as_f64().unwrap() - 0.0).abs() < 1e-6);

    assert_eq!(points[1]["t"], at_sec(23, 9, 1, 0));
    assert!((points[1]["retailNetMillionWon"].as_f64().unwrap() - 4.999_999).abs() < 1e-6);
    assert!((points[1]["midNetMillionWon"].as_f64().unwrap() - (-24.999_999)).abs() < 1e-6);
    assert!((points[1]["largeNetMillionWon"].as_f64().unwrap() - (-69.999_999)).abs() < 1e-6);
    assert!((points[1]["whaleNetMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);

    assert_eq!(points[2]["t"], at_sec(24, 9, 0, 0));
    assert!((points[2]["whaleNetMillionWon"].as_f64().unwrap() - (-150.0)).abs() < 1e-6);
    assert!((points[2]["retailNetMillionWon"].as_f64().unwrap() - 1.0).abs() < 1e-6);
    assert!((points[2]["largeNetMillionWon"].as_f64().unwrap() - 0.0).abs() < 1e-6);
    assert!((points[2]["midNetMillionWon"].as_f64().unwrap() - 0.0).abs() < 1e-6);

    let (status2, body2) = h.get("/api/symbols/005930/tick-cvd?period=5m").await;
    assert_eq!(status2, 200, "{body2}");
    assert_eq!(body2["state"], "ready");
    let latest_pts = body2["points"].as_array().unwrap();
    assert_eq!(latest_pts.len(), 1);
    assert_eq!(latest_pts[0]["t"], at_sec(24, 9, 0, 0));
    assert!((latest_pts[0]["whaleNetMillionWon"].as_f64().unwrap() - (-150.0)).abs() < 1e-6);
}

#[tokio::test]
async fn program_series_buckets_and_computes_program_share_pct() {
    let h = Harness::start(true).await;
    write_complete(&h.data, CLOSED);
    write_parquet(
        &h.data,
        CLOSED,
        "0w",
        "005930_AL",
        &[
            program_sql(at_sec(23, 9, 0, 10) * 1000, "090010", 10, 20, 100, 10),
            program_sql(at_sec(23, 9, 2, 30) * 1000, "090230", 25, 75, 500, 50),
            program_sql(at_sec(23, 9, 5, 10) * 1000, "090510", 100, 300, 2000, 200),
        ],
    );
    write_parquet(
        &h.data,
        CLOSED,
        "0B",
        "005930_AL",
        &[
            tick_sql(at_sec(23, 9, 1, 0) * 1000, "090100", 100_000, 2_000),
            tick_sql(at_sec(23, 9, 5, 0) * 1000, "090500", 100_000, 1_000),
        ],
    );

    let from = at_sec(23, 9, 0, 0);
    let to = at_sec(23, 9, 10, 0);
    let (status, body) = h.get(&format!("/api/symbols/005930/program-series?period=5m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 2, "{body}");

    assert_eq!(points[0]["t"], at_sec(23, 9, 0, 0));
    assert!((points[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert_eq!(points[0]["netBuyQty"], 500);
    assert!((points[0]["buyAmountMillionWon"].as_f64().unwrap() - 75.0).abs() < 1e-6);
    assert!((points[0]["sellAmountMillionWon"].as_f64().unwrap() - 25.0).abs() < 1e-6);
    assert!((points[0]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((points[0]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);

    assert_eq!(points[1]["t"], at_sec(23, 9, 5, 0));
    assert!((points[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((points[1]["programSharePct"].as_f64().unwrap() - 100.0).abs() < 1e-6);
    assert!((points[1]["dayTradedMillionWon"].as_f64().unwrap() - 300.0).abs() < 1e-6);

    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<ProgramFlow>(
        TODAY,
        "collect-01",
        &[program_flow_row(at_sec(24, 9, 0, 20) * 1000, "090020", 15, 45, 300, 30)],
    );
    let (status2, body2) = h.get("/api/symbols/005930/program-series?period=1m").await;
    assert_eq!(status2, 200, "{body2}");
    assert_eq!(body2["state"], "ready");
    let pts2 = body2["points"].as_array().unwrap();
    assert_eq!(pts2.len(), 1);
    assert!((pts2[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 30.0).abs() < 1e-6);
    assert!(pts2[0]["programSharePct"].is_null());
    assert!(pts2[0].get("dayTradedMillionWon").is_none());
}

#[tokio::test]
async fn close_grace_ticks_and_program_rows_fold_across_parquet_and_flow() {
    let h = Harness::start(true).await;
    write_complete(&h.data, CLOSED);
    write_parquet(
        &h.data,
        CLOSED,
        "0B",
        "005930_AL",
        &[
            tick_sql(at_sec(23, 19, 59, 40) * 1000, "195940", 100_000, 1_000),
            tick_sql(at_sec(23, 20, 0, 3) * 1000, "200003", 100_000, 1_500),
        ],
    );
    write_parquet(
        &h.data,
        CLOSED,
        "0w",
        "005930_AL",
        &[
            program_sql(at_sec(23, 19, 59, 45) * 1000, "195945", 20, 50, 300, 30),
            program_sql(at_sec(23, 20, 0, 4) * 1000, "200004", 30, 95, 650, 65),
        ],
    );
    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<TradeTicks>(
        TODAY,
        "collect-01",
        &[tick_flow_row(at_sec(24, 19, 59, 50) * 1000, "195950", 100_000, 1_000)],
    );
    h.write_flow::<ProgramFlow>(
        TODAY,
        "collect-01",
        &[program_flow_row(at_sec(24, 19, 59, 50) * 1000, "195950", 10, 30, 200, 20)],
    );

    let from = at_sec(23, 19, 0, 0);
    let to = at_sec(24, 20, 5, 0);
    let (s_init, _) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(s_init, 200);
    let (sp_init, _) = h.get(&format!("/api/symbols/005930/program-series?period=1m&from={from}&to={to}")).await;
    assert_eq!(sp_init, 200);

    h.write_flow::<TradeTicks>(
        TODAY,
        "collect-01",
        &[tick_flow_row(at_sec(24, 20, 0, 5) * 1000, "200005", 100_000, 2_000)],
    );
    h.write_flow::<ProgramFlow>(
        TODAY,
        "collect-01",
        &[program_flow_row(at_sec(24, 20, 0, 5) * 1000, "200005", 40, 110, 700, 70)],
    );
    h.clock.jump(5);

    for (period, d1_t, d2_t) in [
        ("1m", at_sec(23, 19, 59, 0), at_sec(24, 19, 59, 0)),
        ("5m", at_sec(23, 19, 55, 0), at_sec(24, 19, 55, 0)),
        ("60m", at_sec(23, 19, 0, 0), at_sec(24, 19, 0, 0)),
    ] {
        let (sc, cvd) = h.get(&format!("/api/symbols/005930/tick-cvd?period={period}&from={from}&to={to}")).await;
        assert_eq!(sc, 200, "{period}: {cvd}");
        let cvd_pts = cvd["points"].as_array().unwrap();
        assert_eq!(cvd_pts.len(), 2, "{period}: {cvd}");
        assert_eq!(cvd_pts[0]["t"], d1_t);
        assert!((cvd_pts[0]["whaleNetMillionWon"].as_f64().unwrap() - 250.0).abs() < 1e-6);
        assert_eq!(cvd_pts[1]["t"], d2_t);
        assert!((cvd_pts[1]["whaleNetMillionWon"].as_f64().unwrap() - 300.0).abs() < 1e-6);

        let (sp, prog) = h.get(&format!("/api/symbols/005930/program-series?period={period}&from={from}&to={to}")).await;
        assert_eq!(sp, 200, "{period}: {prog}");
        let prog_pts = prog["points"].as_array().unwrap();
        assert_eq!(prog_pts.len(), 2, "{period}: {prog}");
        assert_eq!(prog_pts[0]["t"], d1_t);
        assert!((prog_pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 65.0).abs() < 1e-6);
        assert!((prog_pts[0]["dayTradedMillionWon"].as_f64().unwrap() - 250.0).abs() < 1e-6);
        assert!((prog_pts[0]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
        assert_eq!(prog_pts[1]["t"], d2_t);
        assert!((prog_pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 70.0).abs() < 1e-6);
        assert!((prog_pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 300.0).abs() < 1e-6);
        assert!((prog_pts[1]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    }
}

#[test]
#[ignore]
fn tick_cvd_aggregates_100k_rows_within_250ms() {
    let day = date_of(23);
    let mut ticks = Vec::with_capacity(100_000);
    for i in 0..100_000usize {
        let secs = 9 * 3600 + (i % (6 * 3600 + 30 * 60)) as u32;
        let hh = secs / 3600;
        let mm = (secs % 3600) / 60;
        let ss = secs % 60;
        let (price, qty) = match i % 4 {
            0 => (70_000, 20),
            1 => (70_000, 150),
            2 => (70_000, 700),
            _ => (70_000, 2_000),
        };
        let signed_qty = if i % 3 == 0 { -qty } else { qty };
        let side = if signed_qty > 0 {
            Some(server::market_source::stream::TradeSide::Buy)
        } else {
            Some(server::market_source::stream::TradeSide::Sell)
        };
        ticks.push(CollectedTradeTick {
            recv_ms: i as i64,
            hhmmss: TimeOfDay::hms(hh, mm, ss).unwrap(),
            price_won: price,
            signed_qty,
            side,
            instant_value_thousand_won: None,
            exchange: None,
        });
    }
    let mut timings_ms = Vec::with_capacity(5);
    let mut last_len = 0usize;
    for _ in 0..5 {
        let started = Instant::now();
        let points = aggregate_tick_cvd_day(day, &ticks, Period::M1, None, None);
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        last_len = points.len();
        timings_ms.push(elapsed_ms);
    }
    timings_ms.sort_by(|a, b| a.total_cmp(b));
    let median = timings_ms[timings_ms.len() / 2];
    println!(
        "tick_cvd 100k rows -> {last_len} 1m points: min={:.3}ms median={:.3}ms max={:.3}ms runs={timings_ms:?}",
        timings_ms[0],
        median,
        timings_ms[timings_ms.len() - 1]
    );
    assert_eq!(last_len, 390);
    assert!(median < 250.0, "median {median:.3}ms exceeded 250ms budget");
}

#[test]
fn unsigned_call_auction_ticks_do_not_skew_cvd_buckets() {
    let day = date_of(23);
    let ticks = vec![
        CollectedTradeTick {
            recv_ms: 1,
            hhmmss: TimeOfDay::hms(9, 0, 0).unwrap(),
            price_won: 100_000,
            signed_qty: 2_000,
            side: None,
            instant_value_thousand_won: None,
            exchange: None,
        },
        CollectedTradeTick {
            recv_ms: 2,
            hhmmss: TimeOfDay::hms(9, 0, 5).unwrap(),
            price_won: 100_000,
            signed_qty: -1_000,
            side: Some(server::market_source::stream::TradeSide::Sell),
            instant_value_thousand_won: None,
            exchange: None,
        },
    ];
    let points = aggregate_tick_cvd_day(day, &ticks, Period::M1, None, None);
    assert_eq!(points.len(), 1);
    assert!((points[0].whale_net_million_won - (-100.0)).abs() < 1e-9);
}

#[tokio::test]
async fn watch_micro_returns_disabled_or_batch_totals_and_validates_limit() {
    let disabled = Harness::start(false).await;
    let (status, body) = disabled.get("/api/watch/micro?symbols=005930,IDX:001").await;
    assert_eq!(status, 200);
    assert_eq!(body["state"], "disabled");
    assert_eq!(body["rows"].as_array().unwrap().len(), 0);

    let harness = Harness::start(true).await;
    write_complete(&harness.data, CLOSED);
    write_parquet(
        &harness.data,
        CLOSED,
        "0B",
        "005930_AL",
        &[
            tick_sql(at_sec(23, 9, 0, 5) * 1000, "090005", 100_000, 1_500),
            tick_sql(at_sec(23, 9, 1, 5) * 1000, "090105", 100_000, -500),
        ],
    );
    write_parquet(
        &harness.data,
        CLOSED,
        "0w",
        "005930_AL",
        &[program_sql(at_sec(23, 9, 0, 10) * 1000, "090010", 120, 480, 3_200, 360)],
    );
    let (status, body) = harness.get("/api/watch/micro?symbols=005930,IDX:001,000660").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let rows = body["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["symbol"], "005930");
    assert!((rows[0]["programNetMillionWon"].as_f64().unwrap() - 360.0).abs() < 1e-6);
    assert!((rows[0]["whaleNetMillionWon"].as_f64().unwrap() - 150.0).abs() < 1e-6);

    let too_many = (0..201).map(|i| format!("{i:06}")).collect::<Vec<_>>().join(",");
    let (status, _) = harness.get(&format!("/api/watch/micro?symbols={too_many}")).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn program_series_daily_and_higher_rollups_span_multi_year_daily_micro() {
    let h = Harness::start(true).await;
    h.write_daily_micro(20_251_230, &[("005930", -100_000_000, 0)]);
    h.write_daily_micro(20_261_102, &[("005930", 150_000_000, 1_200)]);
    h.write_daily_micro(20_261_104, &[("005930", 50_000_000, 2_800)]);
    h.write_daily_micro(20_261_110, &[("005930", -25_000_000, 1_000)]);

    let from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 20).unwrap(), 0, 0, 0).unix();

    let (status, daily) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    assert_eq!(daily["period"], "D");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 4, "{daily}");
    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 12, 30).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-100.0)).abs() < 1e-6);
    assert!(pts[0]["programSharePct"].is_null());
    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 2).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 150.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 12.0).abs() < 1e-6);

    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={from}&to={to}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 3, "{weekly}");
    assert_eq!(wpts[0]["t"], kst(KstDate::new(2025, 12, 29).unwrap(), 0, 0, 0).unix());
    assert!((wpts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-100.0)).abs() < 1e-6);
    assert_eq!(wpts[1]["t"], kst(KstDate::new(2026, 11, 2).unwrap(), 0, 0, 0).unix());
    assert!((wpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((wpts[1]["programSharePct"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(wpts[2]["t"], kst(KstDate::new(2026, 11, 9).unwrap(), 0, 0, 0).unix());
    assert!((wpts[2]["netBuyAmountMillionWon"].as_f64().unwrap() - (-25.0)).abs() < 1e-6);
    assert!((wpts[2]["programSharePct"].as_f64().unwrap() - 10.0).abs() < 1e-6);

    let (sm, monthly) = h.get(&format!("/api/symbols/005930/program-series?period=M&from={from}&to={to}")).await;
    assert_eq!(sm, 200, "{monthly}");
    let mpts = monthly["points"].as_array().unwrap();
    assert_eq!(mpts.len(), 2, "{monthly}");
    assert_eq!(mpts[0]["t"], kst(KstDate::new(2025, 12, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(mpts[1]["t"], kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((mpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 175.0).abs() < 1e-6);

    let (sq, quarterly) = h.get(&format!("/api/symbols/005930/program-series?period=Q&from={from}&to={to}")).await;
    assert_eq!(sq, 200, "{quarterly}");
    let qpts = quarterly["points"].as_array().unwrap();
    assert_eq!(qpts.len(), 2, "{quarterly}");
    assert_eq!(qpts[0]["t"], kst(KstDate::new(2025, 10, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(qpts[1]["t"], kst(KstDate::new(2026, 10, 1).unwrap(), 0, 0, 0).unix());

    let (sy, yearly) = h.get(&format!("/api/symbols/005930/program-series?period=Y&from={from}&to={to}")).await;
    assert_eq!(sy, 200, "{yearly}");
    let ypts = yearly["points"].as_array().unwrap();
    assert_eq!(ypts.len(), 2, "{yearly}");
    assert_eq!(ypts[0]["t"], kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(ypts[1]["t"], kst(KstDate::new(2026, 1, 1).unwrap(), 0, 0, 0).unix());

    let empty_from = kst(KstDate::new(2026, 5, 1).unwrap(), 0, 0, 0).unix();
    let empty_to = kst(KstDate::new(2026, 5, 10).unwrap(), 0, 0, 0).unix();
    let (se, empty_page) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={empty_from}&to={empty_to}")).await;
    assert_eq!(se, 200, "{empty_page}");
    assert_eq!(empty_page["state"], "ready");
    assert_eq!(empty_page["points"], json!([]));
}

#[tokio::test]
async fn program_series_daily_merges_today_live_flow_until_finalized_in_daily_micro() {
    let h = Harness::start(true).await;
    h.write_daily_micro(20_261_123, &[("005930", 120_000_000, 1_500)]);
    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<ProgramFlow>(
        TODAY,
        "collect-01",
        &[program_flow_row(at_sec(24, 9, 5, 0) * 1000, "090500", 20, 80, 600, 60)],
    );
    h.write_flow::<TradeTicks>(
        TODAY,
        "collect-01",
        &[tick_flow_row(at_sec(24, 9, 5, 0) * 1000, "090500", 100_000, 2_000)],
    );

    let (sd, daily) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(sd, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{daily}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 120.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 15.0).abs() < 1e-6);
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], 600);
    assert!((pts[1]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[1]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);

    let week_start = at_sec(23, 0, 0, 0);
    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={week_start}&to={week_start}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 1, "{weekly}");
    assert_eq!(wpts[0]["t"], week_start);
    assert!((wpts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 180.0).abs() < 1e-6);
    assert!((wpts[0]["programSharePct"].as_f64().unwrap() - 32.5).abs() < 1e-6);

    h.write_daily_micro(20_261_124, &[("005930", 75_000_000, 2_500)]);
    let (sf, finalized) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(sf, 200, "{finalized}");
    let fpts = finalized["points"].as_array().unwrap();
    assert_eq!(fpts.len(), 2, "{finalized}");
    assert_eq!(fpts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((fpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 75.0).abs() < 1e-6);
    assert_eq!(fpts[1]["netBuyQty"], 0);
    assert!((fpts[1]["programSharePct"].as_f64().unwrap() - 25.0).abs() < 1e-6);
    assert!(fpts[1].get("dayTradedMillionWon").is_none());
}

fn ka90013_row(
    dt: &str,
    price_vol: (&str, &str),
    amt_million: (&str, &str, &str),
    qty: (&str, &str, &str),
) -> Value {
    json!({
        "dt": dt,
        "cur_prc": price_vol.0,
        "trde_qty": price_vol.1,
        "prm_sell_amt": amt_million.0,
        "prm_buy_amt": amt_million.1,
        "prm_netprps_amt": amt_million.2,
        "prm_sell_qty": qty.0,
        "prm_buy_qty": qty.1,
        "prm_netprps_qty": qty.2,
        "stex_tp": "통합"
    })
}

fn ka90013_page(rows: Vec<Value>, next_key: Option<&str>) -> Value {
    let mut page = json!({
        "stk_daly_prm_trde_trnsn": rows,
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다"
    });
    if let Some(key) = next_key {
        page["_headers"] = json!({"cont-yn": "Y", "next-key": key});
    } else {
        page["_headers"] = json!({"cont-yn": "N", "next-key": ""});
    }
    page
}

fn ka90013_calls(transport: &ScriptedTransport) -> Vec<support::Call> {
    transport.calls().into_iter().filter(|call| call.api_id == "ka90013").collect()
}

struct UnusedKisTransport;

impl KisTransport for UnusedKisTransport {
    fn send(&self, req: KisHttpRequest) -> futures::future::BoxFuture<'static, Result<KisHttpResponse, KisTransportError>> {
        panic!("한투 TR을 호출하면 안 됩니다: {}", req.path);
    }
}

#[tokio::test]
async fn program_series_daily_fetches_ka90013_pages_parses_double_minus_and_reuses_cache_across_timeframes() {
    let transport = ScriptedTransport::new();
    let page1 = ka90013_page(
        vec![
            ka90013_row("20261124", ("+100000", "2000"), ("20", "80", "+60"), ("200", "800", "+600")),
            ka90013_row("20261123", ("-100000", "1000"), ("35", "15", "--20"), ("350", "150", "--200")),
            ka90013_row("20261120", ("0", "0"), ("0", "0", "0"), ("0", "0", "0")),
        ],
        Some("PAGE2"),
    );
    let page2 = ka90013_page(
        vec![
            ka90013_row("20261119", ("-50000", "2000"), ("16", "10", "--6"), ("320", "301", "--19")),
            ka90013_row("20251230", ("+50000", "4000"), ("10", "50", "+40"), ("200", "1000", "+800")),
        ],
        None,
    );
    transport.respond_with("ka90013", 200, page1);
    transport.respond_with_for_key("ka90013", "PAGE2", 200, page2);

    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix();

    let (status, daily) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    assert_eq!(daily["period"], "D");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 5, "{daily}");

    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 12, 30).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 40.0).abs() < 1e-6);
    assert_eq!(pts[0]["netBuyQty"], 800);
    assert!((pts[0]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 30.0).abs() < 1e-6);

    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 19).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - (-6.0)).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], -19);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 26.0).abs() < 1e-6);

    assert_eq!(pts[2]["t"], kst(KstDate::new(2026, 11, 20).unwrap(), 0, 0, 0).unix());
    assert!(pts[2]["programSharePct"].is_null());
    assert!(pts[2].get("dayTradedMillionWon").is_none());

    assert_eq!(pts[3]["t"], kst(KstDate::new(2026, 11, 23).unwrap(), 0, 0, 0).unix());
    assert!((pts[3]["netBuyAmountMillionWon"].as_f64().unwrap() - (-20.0)).abs() < 1e-6);
    assert_eq!(pts[3]["netBuyQty"], -200);
    assert!((pts[3]["dayTradedMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
    assert!((pts[3]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);

    assert_eq!(pts[4]["t"], kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix());
    assert!((pts[4]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[4]["netBuyQty"], 600);
    assert!((pts[4]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[4]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[4]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((pts[4]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);

    let calls = ka90013_calls(&transport);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].body, json!({"amt_qty_tp": "1", "stk_cd": "005930_AL", "date": "20261124"}));
    assert_eq!(calls[0].next_key, None);
    assert_eq!(calls[1].next_key.as_deref(), Some("PAGE2"));

    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={from}&to={to}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 3, "{weekly}");
    assert_eq!(wpts[2]["t"], kst(KstDate::new(2026, 11, 23).unwrap(), 0, 0, 0).unix());
    assert!((wpts[2]["netBuyAmountMillionWon"].as_f64().unwrap() - 40.0).abs() < 1e-6);
    assert_eq!(wpts[2]["netBuyQty"], 400);
    assert!((wpts[2]["dayTradedMillionWon"].as_f64().unwrap() - 300.0).abs() < 1e-6);

    let (sm, monthly) = h.get(&format!("/api/symbols/005930/program-series?period=M&from={from}&to={to}")).await;
    assert_eq!(sm, 200, "{monthly}");
    assert_eq!(monthly["points"].as_array().unwrap().len(), 2);
    assert!((monthly["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 34.0).abs() < 1e-6);

    let (sq, quarterly) = h.get(&format!("/api/symbols/005930/program-series?period=Q&from={from}&to={to}")).await;
    assert_eq!(sq, 200, "{quarterly}");
    assert_eq!(quarterly["points"].as_array().unwrap().len(), 2);

    let (sy, yearly) = h.get(&format!("/api/symbols/005930/program-series?period=Y&from={from}&to={to}")).await;
    assert_eq!(sy, 200, "{yearly}");
    assert_eq!(yearly["points"].as_array().unwrap().len(), 2);

    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_pan_left_fetches_only_missing_older_range_and_stops_when_exhausted() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+70000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261118", ("+70000", "1000"), ("10", "20", "+10"), ("100", "200", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261110", ("+68000", "1000"), ("20", "5", "--15"), ("200", "50", "--150"))],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );

    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let initial_from = kst(KstDate::new(2026, 11, 18).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix();

    let (s1, p1) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={initial_from}&to={to}")).await;
    assert_eq!(s1, 200, "{p1}");
    assert_eq!(p1["points"].as_array().unwrap().len(), 2);
    assert_eq!(ka90013_calls(&transport).len(), 1);
    assert_eq!(ka90013_calls(&transport)[0].body["date"], "20261124");

    let pan_from = kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix();
    let (s2, p2) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={pan_from}&to={to}")).await;
    assert_eq!(s2, 200, "{p2}");
    let pts2 = p2["points"].as_array().unwrap();
    assert_eq!(pts2.len(), 3, "{p2}");
    assert_eq!(pts2[0]["t"], kst(KstDate::new(2026, 11, 10).unwrap(), 0, 0, 0).unix());
    assert!((pts2[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-15.0)).abs() < 1e-6);

    let calls = ka90013_calls(&transport);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].body["date"], "20261117");

    let older_from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let (s3, p3) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={older_from}&to={to}")).await;
    assert_eq!(s3, 200, "{p3}");
    assert_eq!(p3["points"].as_array().unwrap().len(), 3);
    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_refreshes_today_after_ttl_and_overlays_live_symbol_flow() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261124", ("+72500", "2000"), ("15", "65", "+50"), ("150", "650", "+500"))],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );

    let h = Harness::with_kiwoom(true, transport.transport()).await;
    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(24, 0, 0, 0);
    let url = format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}");

    let (s1, p1) = h.get(&url).await;
    assert_eq!(s1, 200, "{p1}");
    assert!((p1["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(14);
    let (s2, p2) = h.get(&url).await;
    assert_eq!(s2, 200, "{p2}");
    assert!((p2["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(1);
    let (s3, p3) = h.get(&url).await;
    assert_eq!(s3, 200, "{p3}");
    assert!((p3["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 2);

    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<ProgramFlow>(
        TODAY,
        "collect-01",
        &[program_flow_row(at_sec(24, 10, 0, 10) * 1000, "100010", 20, 80, 600, 60)],
    );
    h.write_flow::<TradeTicks>(
        TODAY,
        "collect-01",
        &[tick_flow_row(at_sec(24, 10, 0, 10) * 1000, "100010", 100_000, 2_000)],
    );

    let (s4, p4) = h.get(&url).await;
    assert_eq!(s4, 200, "{p4}");
    let pts = p4["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{p4}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-30.0)).abs() < 1e-6);
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], 600);
    assert!((pts[1]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[1]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_falls_back_to_daily_micro_when_overview_source_is_unsupported() {
    let transport = ScriptedTransport::new();
    let h = Harness::with_kiwoom(true, transport.transport()).await;
    h.write_daily_micro(20_261_123, &[("005930", 120_000_000, 1_500)]);

    let now = h.clock.now();
    let token_path = h._tmp.path().join("state/vallythevally/kis-token.json");
    TokenFile::new(token_path.clone())
        .save(&Saved {
            credential: Some(credential_id("FAKE-KIS-KEY")),
            token: Some(SavedToken { value: "FAKE-KIS-TOKEN".into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
            last_request_at: now.unix() - 3600,
            disconnected: None,
        })
        .unwrap();
    let kis_transport: Arc<dyn KisTransport> = Arc::new(UnusedKisTransport);
    let kis_auth = KisAuth::new(
        KisCredentials { app_key: Secret::new("FAKE-KIS-KEY".into()), app_secret: Secret::new("FAKE-KIS-SECRET".into()) },
        token_path,
        kis_transport.clone(),
        h.clock.clone(),
    );
    let kis_source: Arc<dyn OverviewSource> = Arc::new(KisOverview::new(KisRest::new(kis_transport, kis_auth)));
    h.state.market_overview.choose(Some(kis_source));

    let (status, body) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 1, "{body}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 120.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 15.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 0);
}

#[tokio::test]
async fn program_series_daily_disjoint_ranges_preserve_unfetched_middle_gap() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261105", ("+70000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261101", ("+69000", "1000"), ("5", "15", "+10"), ("50", "150", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261123", ("+71000", "1000"), ("10", "40", "+30"), ("100", "400", "+300")),
                        ka90013_row("20261120", ("+70500", "1000"), ("5", "20", "+15"), ("50", "200", "+150")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261116", ("+70500", "1000"), ("8", "50", "+42"), ("80", "500", "+420")),
                        ka90013_row("20261112", ("+70000", "1000"), ("4", "14", "+10"), ("40", "140", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let left_from = kst(date_of(1), 0, 0, 0).unix();
    let left_to = kst(date_of(10), 0, 0, 0).unix();
    let right_from = kst(date_of(20), 0, 0, 0).unix();
    let right_to = kst(date_of(24), 0, 0, 0).unix();
    let mid_from = kst(date_of(12), 0, 0, 0).unix();
    let mid_to = kst(date_of(18), 0, 0, 0).unix();

    let (sl, _) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={left_from}&to={left_to}")).await;
    assert_eq!(sl, 200);
    let (sr, _) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={right_from}&to={right_to}")).await;
    assert_eq!(sr, 200);
    assert_eq!(ka90013_calls(&transport).len(), 2);

    let (sm, mid) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={mid_from}&to={mid_to}")).await;
    assert_eq!(sm, 200, "{mid}");
    assert_eq!(ka90013_calls(&transport).len(), 3);
    let pts = mid["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{mid}");
    assert_eq!(pts[0]["t"], kst(date_of(12), 0, 0, 0).unix());
    assert_eq!(pts[1]["t"], kst(date_of(16), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 42.0).abs() < 1e-6);
}

#[tokio::test]
async fn program_series_daily_refreshes_unconfirmed_intraday_row_after_midnight_before_daily_reset() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+73000", "2000"), ("15", "100", "+85"), ("150", "1000", "+850")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let from = at_sec(23, 0, 0, 0);
    let to = kst(date_of(25), 0, 0, 0).unix();
    let url = format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}");

    let (s1, p1) = h.get(&url).await;
    assert_eq!(s1, 200, "{p1}");
    assert!((p1["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(15 * 3600);
    let (s2, p2) = h.get(&url).await;
    assert_eq!(s2, 200, "{p2}");
    assert_eq!(ka90013_calls(&transport).len(), 2);
    let pts = p2["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{p2}");
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 85.0).abs() < 1e-6);
}

#[tokio::test]
async fn program_series_daily_midflight_clear_does_not_truncate_pan_left_response() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72500", "1000"), ("10", "50", "+40"), ("100", "500", "+400")),
                        ka90013_row("20261118", ("+70000", "1000"), ("20", "30", "+10"), ("200", "300", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261110", ("+68000", "1000"), ("20", "5", "--15"), ("200", "50", "--150"))],
                    None,
                ),
                delay: std::time::Duration::from_millis(60),
            },
        ],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let init_from = kst(date_of(18), 0, 0, 0).unix();
    let init_to = at_sec(24, 0, 0, 0);
    let (s1, p1) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={init_from}&to={init_to}")).await;
    assert_eq!(s1, 200, "{p1}");
    assert_eq!(p1["points"].as_array().unwrap().len(), 2);

    let pan_from = kst(date_of(1), 0, 0, 0).unix();
    let app = h.app.clone();
    let state = h.state.clone();
    let req_task = tokio::spawn(async move {
        let path = format!("/api/symbols/005930/program-series?period=D&from={pan_from}&to={init_to}");
        let response = app.oneshot(Request::get(&path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    });
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    state.daily_program.clear();

    let (s2, p2) = req_task.await.unwrap();
    assert_eq!(s2, 200, "{p2}");
    let pts = p2["points"].as_array().unwrap();
    assert_eq!(pts.len(), 3, "{p2}");
    assert_eq!(pts[0]["t"], kst(date_of(10), 0, 0, 0).unix());
    assert_eq!(pts[1]["t"], kst(date_of(18), 0, 0, 0).unix());
    assert_eq!(pts[2]["t"], at_sec(24, 0, 0, 0));
}

#[tokio::test]
async fn program_series_daily_omitted_from_aligns_to_higher_timeframe_bucket_start() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![ScriptedReply {
            status: 200,
            body: ka90013_page(
                vec![
                    ka90013_row("20261124", ("+72000", "1000"), ("10", "110", "+100"), ("100", "1100", "+1000")),
                    ka90013_row("20251125", ("+65000", "1000"), ("10", "60", "+50"), ("100", "600", "+500")),
                    ka90013_row("20251105", ("+64000", "1000"), ("20", "320", "+300"), ("200", "3200", "+3000")),
                ],
                None,
            ),
            delay: std::time::Duration::ZERO,
        }],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let (status, monthly) = h.get("/api/symbols/005930/program-series?period=M").await;
    assert_eq!(status, 200, "{monthly}");
    let pts = monthly["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{monthly}");
    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 350.0).abs() < 1e-6);
    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
}

fn broker_flow_row(recv_ms: i64, buy_qty: u64, sell_qty: u64, foreign_est: Option<i64>) -> FlowRow {
    let values = Brokers::fids()
        .iter()
        .map(|&fid| match fid {
            141 => Some("유비에스증권".to_owned()),
            146 => Some("045".to_owned()),
            161 => Some(sell_qty.to_string()),
            151 => Some("모간스탠리".to_owned()),
            156 => Some("044".to_owned()),
            171 => Some(buy_qty.to_string()),
            267 => foreign_est.map(|v| format!("{v:+}")),
            _ => None,
        })
        .collect();
    FlowRow { recv_ms, values }
}

#[tokio::test]
async fn tape_velocity_and_foreign_broker_series_handle_disabled_not_collected_and_collected_data() {
    let disabled = Harness::start(false).await;
    let (st_tv, body_tv) = disabled.get("/api/symbols/005930/tape-velocity?period=1m").await;
    assert_eq!(st_tv, 200);
    assert_eq!(body_tv["state"], "disabled");
    let (st_fb, body_fb) = disabled.get("/api/symbols/005930/foreign-broker-series?period=1m").await;
    assert_eq!(st_fb, 200);
    assert_eq!(body_fb["state"], "disabled");

    let (st_daily_tv, _) = disabled.get("/api/symbols/005930/tape-velocity?period=D").await;
    assert_eq!(st_daily_tv, 400);
    let (st_daily_fb, _) = disabled.get("/api/symbols/005930/foreign-broker-series?period=D").await;
    assert_eq!(st_daily_fb, 400);

    let h = Harness::start(true).await;
    let (st_nc_tv, body_nc_tv) = h.get("/api/symbols/005930/tape-velocity?period=1m").await;
    assert_eq!(st_nc_tv, 200);
    assert_eq!(body_nc_tv["state"], "not_collected");
    let (st_nc_fb, body_nc_fb) = h.get("/api/symbols/005930/foreign-broker-series?period=1m").await;
    assert_eq!(st_nc_fb, 200);
    assert_eq!(body_nc_fb["state"], "not_collected");

    write_complete(&h.data, CLOSED);
    write_parquet(
        &h.data,
        CLOSED,
        TradeTicks::TYPE_CODE,
        "005930_AL",
        &[
            tick_sql(at_sec(23, 9, 0, 5) * 1000, "090005", 100_000, 300),
            tick_sql(at_sec(23, 9, 0, 25) * 1000, "090025", 100_000, -100),
        ],
    );

    let tick_flow = flow_path(&h.shared(), TODAY, TradeTicks::TYPE_CODE, "005930", "k1");
    FlowWriter::open(&tick_flow, FlowDescription::new(TradeTicks::TYPE_CODE, "005930", TODAY, "k1", TradeTicks::fids()))
        .unwrap()
        .append(&[tick_flow_row(at_sec(24, 9, 5, 10) * 1000, "090510", 100_000, 200)])
        .unwrap();

    let broker_flow = flow_path(&h.shared(), TODAY, Brokers::TYPE_CODE, "005930", "k1");
    FlowWriter::open(&broker_flow, FlowDescription::new(Brokers::TYPE_CODE, "005930", TODAY, "k1", Brokers::fids()))
        .unwrap()
        .append(&[
            broker_flow_row(at_sec(24, 9, 5, 10) * 1000, 5_000, 1_500, Some(12_000)),
            broker_flow_row(at_sec(24, 9, 6, 15) * 1000, 8_000, 2_000, Some(18_500)),
        ])
        .unwrap();

    let links = flow_links_path(&h.shared(), TODAY, "k1");
    std::fs::create_dir_all(links.parent().unwrap()).unwrap();
    std::fs::write(&links, format!("{{\"t\":{},\"event\":\"live\"}}\n", at_sec(24, 8, 55, 0) * 1000)).unwrap();

    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(24, 23, 59, 59);
    let (st_tv2, tv) = h.get(&format!("/api/symbols/005930/tape-velocity?period=1m&from={from}&to={to}")).await;
    assert_eq!(st_tv2, 200, "{tv}");
    assert_eq!(tv["state"], "ready");
    let tv_pts = tv["points"].as_array().unwrap();
    assert_eq!(tv_pts.len(), 2, "{tv}");
    assert_eq!(tv_pts[0]["t"], at_sec(23, 9, 0, 0));
    assert!((tv_pts[0]["buyRatioPct"].as_f64().unwrap() - 75.0).abs() < 1e-6);
    assert!((tv_pts[0]["strength"].as_f64().unwrap() - 300.0).abs() < 1e-6);
    assert_eq!(tv_pts[1]["t"], at_sec(24, 9, 5, 0));

    let (st_fb2, fb) = h.get(&format!("/api/symbols/005930/foreign-broker-series?period=1m&from={from}&to={to}")).await;
    assert_eq!(st_fb2, 200, "{fb}");
    assert_eq!(fb["state"], "ready");
    let fb_pts = fb["points"].as_array().unwrap();
    assert_eq!(fb_pts.len(), 2, "{fb}");
    assert_eq!(fb_pts[0]["t"], at_sec(24, 9, 5, 0));
    assert_eq!(fb_pts[0]["foreignEstNetQty"], 12_000);
    assert_eq!(fb_pts[0]["top5ForeignNetQty"], 3_500);
    assert_eq!(fb_pts[1]["t"], at_sec(24, 9, 6, 0));
    assert_eq!(fb_pts[1]["foreignEstNetQty"], 18_500);
    assert_eq!(fb_pts[1]["top5ForeignNetQty"], 6_000);
}

fn broker_sql(recv_ms: i64, buy_qty: u64, sell_qty: u64, foreign_est: Option<i64>) -> String {
    let mut cols = vec![format!("'005930_AL' AS symbol"), format!("{recv_ms}::BIGINT AS recv_ms")];
    for &fid in Brokers::fids() {
        let expr = match fid {
            141 => "'유비에스증권'::VARCHAR".to_owned(),
            146 => "'045'::VARCHAR".to_owned(),
            151 => "'모간스탠리'::VARCHAR".to_owned(),
            156 => "'044'::VARCHAR".to_owned(),
            161 => format!("{sell_qty}::BIGINT"),
            171 => format!("{buy_qty}::BIGINT"),
            267 => match foreign_est {
                Some(v) => format!("{v}::BIGINT"),
                None => "CAST(NULL AS BIGINT)".to_owned(),
            },
            142..=160 => "CAST(NULL AS VARCHAR)".to_owned(),
            _ => "CAST(NULL AS BIGINT)".to_owned(),
        };
        cols.push(format!("{expr} AS f{fid}"));
    }
    format!("SELECT {}", cols.join(", "))
}

fn format_date_yyyymmdd(date: KstDate) -> String {
    format!("{:04}{:02}{:02}", date.year(), date.month(), date.day())
}

fn write_micro_minutes_parquet(shared_dir: &Path, date: KstDate, symbol: &str, rows: &[MicroMinuteRow], format_version: Option<&str>) {
    let date_str = format_date_yyyymmdd(date);
    let path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, symbol, DEFAULT_BUCKETS);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!(
        "SET threads = 1;
         CREATE TABLE rows (
            {COL_SYMBOL} VARCHAR NOT NULL,
            {COL_MINUTE} INTEGER NOT NULL,
            {COL_TRADES} BIGINT NOT NULL,
            {COL_BUY_VOLUME} BIGINT NOT NULL,
            {COL_SELL_VOLUME} BIGINT NOT NULL,
            {COL_TOTAL_TRADED_WON} BIGINT NOT NULL,
            {COL_WHALE_NET_WON} BIGINT NOT NULL,
            {COL_LARGE_NET_WON} BIGINT NOT NULL,
            {COL_MID_NET_WON} BIGINT NOT NULL,
            {COL_RETAIL_NET_WON} BIGINT NOT NULL,
            {COL_PROGRAM_NET_BUY_QTY} BIGINT,
            {COL_PROGRAM_NET_BUY_MILLION_WON} BIGINT,
            {COL_PROGRAM_BUY_MILLION_WON} BIGINT,
            {COL_PROGRAM_SELL_MILLION_WON} BIGINT,
            {COL_FOREIGN_EST_NET_QTY} BIGINT,
            {COL_TOP5_FOREIGN_NET_QTY} BIGINT
         );"
    ))
    .unwrap();
    let mut appender = conn.appender("rows").unwrap();
    for row in rows {
        let (p_qty, p_net_m, p_buy_m, p_sell_m) = match row.program {
            Some(p) => (Some(p.net_buy_qty), Some(p.net_buy_million_won), Some(p.buy_million_won), Some(p.sell_million_won)),
            None => (None, None, None, None),
        };
        let (b_est, b_top5) = match row.broker {
            Some(b) => (b.foreign_est_net_qty, Some(b.top5_foreign_net_qty)),
            None => (None, None),
        };
        appender
            .append_row(duckdb::params![
                row.symbol,
                row.minute,
                row.tick.trades,
                row.tick.buy_volume,
                row.tick.sell_volume,
                row.tick.total_traded_won,
                row.tick.whale_net_won,
                row.tick.large_net_won,
                row.tick.mid_net_won,
                row.tick.retail_net_won,
                p_qty,
                p_net_m,
                p_buy_m,
                p_sell_m,
                b_est,
                b_top5,
            ])
            .unwrap();
    }
    appender.flush().unwrap();
    drop(appender);
    let escaped = path.to_string_lossy().replace('\'', "''");
    let kv_clause = match format_version {
        Some(version) => format!(
            ", KV_METADATA {{ '{METADATA_FORMAT_VERSION}': '{version}', '{METADATA_BUCKETS}': '{DEFAULT_BUCKETS}' }}"
        ),
        None => String::new(),
    };
    conn.execute_batch(&format!(
        "COPY (SELECT * FROM rows ORDER BY {COL_SYMBOL}, {COL_MINUTE}) TO '{escaped}' (FORMAT PARQUET, COMPRESSION ZSTD{kv_clause});"
    ))
    .unwrap();
}

struct SharedBudgetHost(Arc<AppState>);

impl CollectedHost for SharedBudgetHost {
    type Failure = ApiFailure;

    fn fail(&self, failure: ApiFailure) -> ApiFailure {
        failure
    }

    fn clock(&self) -> &Clock {
        self.0.clock()
    }

    fn collector_paths(&self) -> CollectorPaths {
        self.0.collector_paths()
    }

    fn services(&self) -> CollectedServices<'_> {
        self.0.services()
    }

    fn listing(&self) -> Option<Arc<Directory>> {
        self.0.listing()
    }

    fn source_reads(&self) -> SourceReads<'_> {
        self.0.source_reads()
    }

    fn source_budget(&self) -> SourceBudget {
        SourceBudget::Shared
    }

    fn overview_source(&self) -> Option<Picked<dyn OverviewSource>> {
        self.0.overview_source()
    }

    fn screener(&self) -> Option<&Screener> {
        self.0.screener()
    }
}

async fn get_json(app: &Router, path: &str) -> (u16, Value) {
    let response = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status().as_u16();
    (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap_or(Value::Null))
}

#[tokio::test]
async fn micro_minutes_summary_matches_raw_store_across_all_four_endpoints_and_periods() {
    let raw_h = Harness::start(true).await;
    let closed_date = date_of(23);
    write_complete(&raw_h.data, CLOSED);

    let tick_specs = [
        (9, 0, 5, "090005", 4_999_999u64, 1i64),
        (9, 0, 15, "090015", 5_000_000, -1),
        (9, 1, 20, "090120", 30_000_000, 1),
        (9, 4, 40, "090440", 100_000_000, 1),
        (9, 5, 10, "090510", 100_000, -1_200),
        (19, 59, 45, "195945", 100_000, 1_000),
        (20, 0, 4, "200004", 100_000, 1_500),
    ];
    let tick_sqls: Vec<String> = tick_specs
        .iter()
        .map(|&(hh, mm, ss, hhmmss, price, qty)| tick_sql(at_sec(23, hh, mm, ss) * 1000, hhmmss, price, qty))
        .collect();
    write_parquet(&raw_h.data, CLOSED, TradeTicks::TYPE_CODE, "005930_AL", &tick_sqls);

    let prog_specs = [
        (9, 0, 10, "090010", 10u64, 25u64, 150i64, 15i64),
        (9, 0, 50, "090050", 15, 45, 300, 30),
        (9, 4, 30, "090430", 25, 75, 500, 50),
        (9, 5, 15, "090515", 100, 260, 1_600, 160),
        (19, 59, 40, "195940", 120, 300, 1_800, 180),
        (20, 0, 4, "200004", 130, 350, 2_200, 220),
    ];
    let prog_sqls: Vec<String> = prog_specs
        .iter()
        .map(|&(hh, mm, ss, hhmmss, sell, buy, net_qty, net_m)| program_sql(at_sec(23, hh, mm, ss) * 1000, hhmmss, sell, buy, net_qty, net_m))
        .collect();
    write_parquet(&raw_h.data, CLOSED, ProgramFlow::TYPE_CODE, "005930_AL", &prog_sqls);

    let broker_specs = [
        (9, 0, 10, 3_000u64, 1_000u64, Some(5_000i64)),
        (9, 0, 40, 4_000, 1_500, None),
        (9, 5, 15, 6_000, 2_000, Some(9_000)),
        (19, 59, 30, 8_000, 2_500, Some(11_000)),
        (20, 0, 4, 9_500, 3_000, None),
    ];
    let broker_sqls: Vec<String> = broker_specs
        .iter()
        .map(|&(hh, mm, ss, buy, sell, est)| broker_sql(at_sec(23, hh, mm, ss) * 1000, buy, sell, est))
        .collect();
    write_parquet(&raw_h.data, CLOSED, Brokers::TYPE_CODE, "005930_AL", &broker_sqls);

    let bounds = DayBounds::from_date(closed_date);
    let mut folder = StockMinuteFolder::new();
    for &(hh, mm, ss, _, price, qty) in &tick_specs {
        let minute_idx = bounds.minute_from_hhmmss(TimeOfDay::hms(hh, mm, ss).unwrap());
        let side = if qty > 0 { Some(TradeSide::Buy) } else { Some(TradeSide::Sell) };
        folder.add_tick(minute_idx, price, qty.unsigned_abs(), side);
    }
    for &(hh, mm, ss, _, sell, buy, net_qty, net_m) in &prog_specs {
        let minute_idx = bounds.minute_from_hhmmss(TimeOfDay::hms(hh, mm, ss).unwrap());
        folder.set_program(minute_idx, ProgramMinuteSummary::from_raw(net_qty, net_m, buy, sell));
    }
    for &(hh, mm, ss, buy, sell, est) in &broker_specs {
        let minute_idx = bounds.minute_from_unix_sec(at_sec(23, hh, mm, ss)).unwrap();
        folder.add_broker(minute_idx, est, buy as i64 - sell as i64);
    }
    let summary_rows = folder.into_rows("005930");

    let summary_h = Harness::start(true).await;
    write_micro_minutes_parquet(&summary_h.shared(), closed_date, "005930", &summary_rows, Some("1"));
    assert!(!summary_h.data.join("store").exists());

    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(23, 23, 59, 59);
    for endpoint in ["tick-cvd", "tape-velocity", "foreign-broker-series", "program-series"] {
        for period in ["1m", "5m", "60m"] {
            let path = format!("/api/symbols/005930/{endpoint}?period={period}&from={from}&to={to}");
            let (raw_status, raw_body) = raw_h.get(&path).await;
            let (sum_status, sum_body) = summary_h.get(&path).await;
            assert_eq!(raw_status, 200, "raw {endpoint} {period}: {raw_body}");
            assert_eq!(sum_status, 200, "summary {endpoint} {period}: {sum_body}");
            assert_eq!(sum_body["state"], "ready", "{endpoint} {period}");
            assert!(!sum_body["points"].as_array().unwrap().is_empty(), "{endpoint} {period}");
            assert_eq!(sum_body, raw_body, "parity mismatch for {endpoint} {period}");
        }
    }
}

#[tokio::test]
async fn micro_minutes_falls_back_to_raw_when_missing_and_keeps_today_on_live_path() {
    let h = Harness::start(true).await;
    let d_raw = date_of(22);
    let d_sum = date_of(23);
    let d_today = date_of(24);
    let d_raw_str = format_date_yyyymmdd(d_raw);

    write_complete(&h.data, &d_raw_str);
    write_parquet(&h.data, &d_raw_str, TradeTicks::TYPE_CODE, "005930_AL", &[tick_sql(at_sec(22, 9, 0, 5) * 1000, "090005", 100_000, 1_100)]);

    let mut folder_sum = StockMinuteFolder::new();
    let bounds_sum = DayBounds::from_date(d_sum);
    folder_sum.add_tick(bounds_sum.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap()), 100_000, 2_200, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&h.shared(), d_sum, "005930", &folder_sum.into_rows("005930"), Some("1"));

    let mut folder_decoy_today = StockMinuteFolder::new();
    let bounds_today = DayBounds::from_date(d_today);
    folder_decoy_today.add_tick(bounds_today.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap()), 100_000, 9_900, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&h.shared(), d_today, "005930", &folder_decoy_today.into_rows("005930"), Some("1"));

    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<TradeTicks>(TODAY, "collect-01", &[tick_flow_row(at_sec(24, 9, 0, 10) * 1000, "090010", 100_000, 3_300)]);

    let from = at_sec(22, 0, 0, 0);
    let to = at_sec(24, 23, 59, 59);
    let (status, body) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 3, "{body}");
    assert_eq!(pts[0]["t"], at_sec(22, 9, 0, 0));
    assert!((pts[0]["whaleNetMillionWon"].as_f64().unwrap() - 110.0).abs() < 1e-6);
    assert_eq!(pts[1]["t"], at_sec(23, 9, 0, 0));
    assert!((pts[1]["whaleNetMillionWon"].as_f64().unwrap() - 220.0).abs() < 1e-6);
    assert_eq!(pts[2]["t"], at_sec(24, 9, 0, 0));
    assert!((pts[2]["whaleNetMillionWon"].as_f64().unwrap() - 330.0).abs() < 1e-6);
}

#[tokio::test]
async fn micro_minutes_empty_stock_day_returns_no_points_and_preserves_state_rule() {
    let h = Harness::start(true).await;
    let closed_date = date_of(23);
    let mut folder = StockMinuteFolder::new();
    let bounds = DayBounds::from_date(closed_date);
    folder.add_tick(bounds.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap()), 100_000, 1_500, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&h.shared(), closed_date, "000660", &folder.into_rows("000660"), Some("1"));

    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(23, 23, 59, 59);
    let (status1, body1) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status1, 200, "{body1}");
    assert_eq!(body1["state"], "not_collected");
    assert_eq!(body1["points"], json!([]));

    write_complete(&h.data, "20261120");
    let (status2, body2) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status2, 200, "{body2}");
    assert_eq!(body2["state"], "ready");
    assert_eq!(body2["points"], json!([]));
}

#[tokio::test]
async fn micro_minutes_non_v1_format_version_falls_back_to_raw() {
    let h = Harness::start(true).await;
    let d_v2 = date_of(22);
    let d_missing_ver = date_of(23);
    let d_v2_str = format_date_yyyymmdd(d_v2);

    write_complete(&h.data, &d_v2_str);
    write_parquet(&h.data, &d_v2_str, TradeTicks::TYPE_CODE, "005930_AL", &[tick_sql(at_sec(22, 9, 0, 5) * 1000, "090005", 100_000, 1_400)]);
    write_complete(&h.data, CLOSED);
    write_parquet(&h.data, CLOSED, TradeTicks::TYPE_CODE, "005930_AL", &[tick_sql(at_sec(23, 9, 0, 5) * 1000, "090005", 100_000, 1_600)]);

    let mut decoy = StockMinuteFolder::new();
    let bounds = DayBounds::from_date(d_v2);
    decoy.add_tick(bounds.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap()), 100_000, 9_900, Some(TradeSide::Buy));
    let decoy_rows = decoy.into_rows("005930");
    write_micro_minutes_parquet(&h.shared(), d_v2, "005930", &decoy_rows, Some("2"));
    write_micro_minutes_parquet(&h.shared(), d_missing_ver, "005930", &decoy_rows, None);

    let from = at_sec(22, 0, 0, 0);
    let to = at_sec(23, 23, 59, 59);
    let (status, body) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{body}");
    assert!((pts[0]["whaleNetMillionWon"].as_f64().unwrap() - 140.0).abs() < 1e-6);
    assert!((pts[1]["whaleNetMillionWon"].as_f64().unwrap() - 160.0).abs() < 1e-6);
}

#[tokio::test]
async fn micro_series_enforces_point_budget_and_raw_fallback_day_limits_for_owner_and_shared() {
    let h = Harness::start(true).await;
    let end_day = date_of(23);
    let to = kst(end_day, 23, 59, 59).unix();

    let from_28d = kst(end_day.add_days(-27), 0, 0, 0).unix();
    for endpoint in ["tick-cvd", "tape-velocity", "foreign-broker-series", "program-series"] {
        let (status, body) = h.get(&format!("/api/symbols/005930/{endpoint}?period=1m&from={from_28d}&to={to}")).await;
        assert_eq!(status, 400, "28d 1m should reject {endpoint}: {body}");
        assert_eq!(body["error"]["code"], "bad_request");
    }

    let from_27d = kst(end_day.add_days(-26), 0, 0, 0).unix();
    let (s_27d, b_27d) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from_27d}&to={to}")).await;
    assert_eq!(s_27d, 200, "27d 1m should pass: {b_27d}");

    let from_32d = kst(end_day.add_days(-31), 0, 0, 0).unix();
    let (s_raw_32, b_raw_32) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_32d}&to={to}")).await;
    assert_eq!(s_raw_32, 400, "32 raw closed days on owner should reject: {b_raw_32}");

    let from_31d = kst(end_day.add_days(-30), 0, 0, 0).unix();
    let (s_raw_31, b_raw_31) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_31d}&to={to}")).await;
    assert_eq!(s_raw_31, 200, "31 raw closed days on owner should pass: {b_raw_31}");

    let shared_app = routes_with_cache::<SharedBudgetHost>(Arc::new(MicroSeriesCache::new()))
        .with_state(Arc::new(SharedBudgetHost(h.state.clone())));
    let from_11d = kst(end_day.add_days(-10), 0, 0, 0).unix();
    let (s_shared_11, b_shared_11) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_11d}&to={to}")).await;
    assert_eq!(s_shared_11, 400, "11 raw closed days on shared should reject: {b_shared_11}");

    let from_10d = kst(end_day.add_days(-9), 0, 0, 0).unix();
    let (s_shared_10, b_shared_10) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_10d}&to={to}")).await;
    assert_eq!(s_shared_10, 200, "10 raw closed days on shared should pass: {b_shared_10}");

    for offset in 0..130 {
        let day = end_day.add_days(-offset);
        std::fs::create_dir_all(micro_minutes::day_dir(&h.shared(), &format_date_yyyymmdd(day))).unwrap();
    }
    let from_130d = kst(end_day.add_days(-129), 0, 0, 0).unix();
    let (s_130_owner, b_130_owner) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_130d}&to={to}")).await;
    assert_eq!(s_130_owner, 200, "130 summarized days on 5m owner should pass: {b_130_owner}");
    let (s_130_shared, b_130_shared) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_130d}&to={to}")).await;
    assert_eq!(s_130_shared, 200, "130 summarized days on 5m shared should pass: {b_130_shared}");

    let from_139d = kst(end_day.add_days(-138), 0, 0, 0).unix();
    let (s_139, b_139) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_139d}&to={to}")).await;
    assert_eq!(s_139, 400, "139 days on 5m (20,016 pts) should reject: {b_139}");
}

#[tokio::test]
async fn micro_minutes_multi_day_request_runs_single_batch_query() {
    let h = Harness::start(true).await;
    let cache = Arc::new(MicroSeriesCache::new());
    let app = routes_with_cache::<AppState>(Arc::clone(&cache)).with_state(h.state.clone());

    let end_day = date_of(23);
    for offset in 0..10 {
        let day = end_day.add_days(-offset);
        let bounds = DayBounds::from_date(day);
        let mut folder = StockMinuteFolder::new();
        let idx = bounds.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
        folder.add_tick(idx, 100_000, 1_500, Some(TradeSide::Buy));
        folder.set_program(idx, ProgramMinuteSummary::from_raw(300, 30, 45, 15));
        folder.add_broker(idx, Some(500), 250);
        write_micro_minutes_parquet(&h.shared(), day, "005930", &folder.into_rows("005930"), Some("1"));
    }

    let from = kst(end_day.add_days(-9), 0, 0, 0).unix();
    let to = kst(end_day, 23, 59, 59).unix();

    for (expected_count, endpoint) in [
        (1u64, "tick-cvd"),
        (2, "tape-velocity"),
        (3, "foreign-broker-series"),
        (4, "program-series"),
    ] {
        let (status, body) = get_json(&app, &format!("/api/symbols/005930/{endpoint}?period=1m&from={from}&to={to}")).await;
        assert_eq!(status, 200, "{endpoint}: {body}");
        assert_eq!(body["state"], "ready", "{endpoint}");
        assert_eq!(body["points"].as_array().unwrap().len(), 10, "{endpoint}: {body}");
        assert_eq!(cache.summary_query_count(), expected_count, "{endpoint} should run exactly one summary query");
    }
}
