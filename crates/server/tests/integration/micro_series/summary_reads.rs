use std::path::Path;
use std::sync::Arc;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, TimeOfDay, Weekday};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::collected::kind::{Brokers, CollectedKind, ProgramFlow, TradeTicks};
use server::collected_host::{CollectedHost, CollectedServices, SourceBudget};
use server::http::{ApiFailure, AppState, SourceReads};
use server::market_source::OverviewSource;
use server::market_source::route::Picked;
use server::market_source::stream::TradeSide;
use server::micro_series::routes_for;
use server::screener::Screener;
use server::shared_data::CollectorPaths;
use server::shared_data::micro_minutes::{
    self, COL_MINUTE, COL_SYMBOL, ColumnType, DEFAULT_BUCKETS, DayBounds, METADATA_BUCKETS, METADATA_FORMAT_VERSION, MicroMinuteRow,
    SCHEMA_COLUMNS, StockMinuteFolder,
};
use server::symbols::Directory;
use tower::ServiceExt;

use super::{CLOSED, Harness, TODAY, at_sec, date_of, program_sql, tick_flow_row, tick_sql, with_duckdb, write_complete, write_parquet};

fn broker_sql(recv_ms: i64, buy_qty: u64, sell_qty: u64, foreign_est: Option<i64>) -> String {
    let mut cols = vec!["'005930_AL' AS symbol".to_owned(), format!("{recv_ms}::BIGINT AS recv_ms")];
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

fn write_micro_minutes_parquet_with_options(
    shared_dir: &Path,
    date: KstDate,
    symbol: &str,
    rows: &[MicroMinuteRow],
    buckets: usize,
    format_version: Option<&str>,
    include_buckets_meta: bool,
) {
    let date_str = format_date_yyyymmdd(date);
    let path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, symbol, buckets);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let cols = SCHEMA_COLUMNS
        .iter()
        .map(|col| {
            let ty = match col.data_type {
                ColumnType::Utf8 => "VARCHAR",
                ColumnType::Int32 => "INTEGER",
                ColumnType::Int64 => "BIGINT",
            };
            format!("{} {ty}", col.name)
        })
        .collect::<Vec<_>>()
        .join(", ");
    let mut kv_pairs = Vec::new();
    if let Some(version) = format_version {
        kv_pairs.push(format!("'{METADATA_FORMAT_VERSION}': '{version}'"));
    }
    if include_buckets_meta {
        kv_pairs.push(format!("'{METADATA_BUCKETS}': '{buckets}'"));
    }
    let kv_clause = if kv_pairs.is_empty() {
        String::new()
    } else {
        format!(", KV_METADATA {{ {} }}", kv_pairs.join(", "))
    };
    let escaped = path.to_string_lossy().replace('\'', "''");
    with_duckdb(|conn| {
        conn.execute_batch(&format!("CREATE OR REPLACE TEMP TABLE rows ({cols});")).unwrap();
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
        conn.execute_batch(&format!(
            "COPY (SELECT * FROM rows ORDER BY {COL_SYMBOL}, {COL_MINUTE}) TO '{escaped}' (FORMAT PARQUET, COMPRESSION ZSTD{kv_clause});"
        ))
        .unwrap();
    });
}

fn write_micro_minutes_parquet(shared_dir: &Path, date: KstDate, symbol: &str, rows: &[MicroMinuteRow], format_version: Option<&str>) {
    write_micro_minutes_parquet_with_options(shared_dir, date, symbol, rows, DEFAULT_BUCKETS, format_version, true);
}

fn write_archive_foreign_brokers(root: &Path, date: &str, symbol: &str, buy_qty: i64, sell_qty: i64) {
    let dir = root.join(date).join(symbol).join("hogaplay");
    std::fs::create_dir_all(&dir).unwrap();
    let sql = format!(
        "SELECT 90500100::BIGINT AS ts_ms, 1::INTEGER AS seq, 'buy' AS side, 1::TINYINT AS rank, '모간스탠리' AS broker, {buy_qty}::INTEGER AS qty_today, 100::INTEGER AS qty_delta \
         UNION ALL \
         SELECT 90500100::BIGINT AS ts_ms, 1::INTEGER AS seq, 'sell' AS side, 1::TINYINT AS rank, '유비에스증권' AS broker, {sell_qty}::INTEGER AS qty_today, 50::INTEGER AS qty_delta"
    );
    with_duckdb(|conn| {
        conn.execute_batch(&format!(
            "COPY ({sql}) TO '{}' (FORMAT parquet)",
            dir.join("brokers.parquet").display()
        ))
        .unwrap();
    });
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
        folder.set_program(minute_idx, net_qty, net_m, buy, sell);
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
async fn micro_minutes_non_v1_and_missing_buckets_meta_fall_back_to_raw_while_custom_buckets_load() {
    let h = Harness::start(true).await;
    let d_v2 = date_of(20);
    let d_no_buckets_meta = date_of(21);
    let d_buckets_8 = date_of(22);
    let d_buckets_16 = date_of(23);

    for (day, qty) in [(d_v2, 1_400i64), (d_no_buckets_meta, 1_600)] {
        let day_str = format_date_yyyymmdd(day);
        write_complete(&h.data, &day_str);
        write_parquet(
            &h.data,
            &day_str,
            TradeTicks::TYPE_CODE,
            "005930_AL",
            &[tick_sql(kst(day, 9, 0, 5).unix() * 1000, "090005", 100_000, qty)],
        );
    }

    let make_rows = |day: KstDate, qty: u64| {
        let mut folder = StockMinuteFolder::new();
        let bounds = DayBounds::from_date(day);
        folder.add_tick(bounds.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap()), 100_000, qty, Some(TradeSide::Buy));
        folder.into_rows("005930")
    };
    write_micro_minutes_parquet_with_options(&h.shared(), d_v2, "005930", &make_rows(d_v2, 9_900), 64, Some("2"), true);
    write_micro_minutes_parquet_with_options(&h.shared(), d_no_buckets_meta, "005930", &make_rows(d_no_buckets_meta, 9_900), 64, Some("1"), false);
    write_micro_minutes_parquet_with_options(&h.shared(), d_buckets_8, "005930", &make_rows(d_buckets_8, 1_800), 8, Some("1"), true);
    write_micro_minutes_parquet_with_options(&h.shared(), d_buckets_16, "005930", &make_rows(d_buckets_16, 2_000), 16, Some("1"), true);

    let from = kst(d_v2, 0, 0, 0).unix();
    let to = kst(d_buckets_16, 23, 59, 59).unix();
    let (status, body) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 4, "{body}");
    assert!((pts[0]["whaleNetMillionWon"].as_f64().unwrap() - 140.0).abs() < 1e-6);
    assert!((pts[1]["whaleNetMillionWon"].as_f64().unwrap() - 160.0).abs() < 1e-6);
    assert!((pts[2]["whaleNetMillionWon"].as_f64().unwrap() - 180.0).abs() < 1e-6);
    assert!((pts[3]["whaleNetMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
}

#[tokio::test]
async fn shared_only_micro_minutes_serves_default_latest_state_watch_micro_and_zero_program_broker_day() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let h = Harness::with_paths(CollectorPaths::shared_only(shared_dir.clone())).await;

    let d_full = date_of(22);
    let d_ticks_only = date_of(23);

    let mut f_full = StockMinuteFolder::new();
    let idx = DayBounds::from_date(d_full).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    f_full.add_tick(idx, 100_000, 1_500, Some(TradeSide::Buy));
    f_full.set_program(idx, 300, 35, 50, 15);
    f_full.add_broker(idx, Some(500), 250);
    write_micro_minutes_parquet(&shared_dir, d_full, "005930", &f_full.into_rows("005930"), Some("1"));

    let mut f_ticks = StockMinuteFolder::new();
    let idx2 = DayBounds::from_date(d_ticks_only).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    f_ticks.add_tick(idx2, 100_000, 2_000, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&shared_dir, d_ticks_only, "005930", &f_ticks.into_rows("005930"), Some("1"));

    let (st_cvd, cvd) = h.get("/api/symbols/005930/tick-cvd?period=1m").await;
    assert_eq!(st_cvd, 200, "{cvd}");
    assert_eq!(cvd["state"], "ready");
    assert_eq!(cvd["points"].as_array().unwrap().len(), 1);
    assert!((cvd["points"][0]["whaleNetMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);

    let from_23 = at_sec(23, 0, 0, 0);
    let to_23 = at_sec(23, 23, 59, 59);
    for endpoint in ["program-series", "foreign-broker-series"] {
        let (st, body) = h.get(&format!("/api/symbols/005930/{endpoint}?period=1m&from={from_23}&to={to_23}")).await;
        assert_eq!(st, 200, "{endpoint}: {body}");
        assert_eq!(body["state"], "ready", "0B-only collected day must report ready on {endpoint}: {body}");
        assert_eq!(body["points"], json!([]));
    }

    let from_20 = at_sec(20, 0, 0, 0);
    let to_20 = at_sec(20, 23, 59, 59);
    let (st_empty_range, empty_range) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from_20}&to={to_20}")).await;
    assert_eq!(st_empty_range, 200, "{empty_range}");
    assert_eq!(empty_range["state"], "ready", "stock collected in micro-minutes on another day must report ready");
    assert_eq!(empty_range["points"], json!([]));

    let (st_watch, watch) = h.get("/api/watch/micro?symbols=005930").await;
    assert_eq!(st_watch, 200, "{watch}");
    assert_eq!(watch["state"], "ready");
    let rows = watch["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{watch}");
    assert!((rows[0]["whaleNetMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
}

#[tokio::test]
async fn foreign_broker_series_falls_back_to_hoga_archive_when_summary_day_has_no_brokers() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let archive_dir = tmp.path().join("archive");
    let closed_date = date_of(23);

    let mut folder = StockMinuteFolder::new();
    let idx = DayBounds::from_date(closed_date).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    folder.add_tick(idx, 100_000, 1_200, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&shared_dir, closed_date, "005930", &folder.into_rows("005930"), Some("1"));
    write_archive_foreign_brokers(&archive_dir, CLOSED, "005930", 5_000, 1_500);

    let paths = CollectorPaths::shared_only(shared_dir).with_archive(Some(archive_dir));
    let h = Harness::with_paths(paths).await;

    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(23, 23, 59, 59);
    let (status, body) = h.get(&format!("/api/symbols/005930/foreign-broker-series?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 1, "{body}");
    assert_eq!(pts[0]["t"], at_sec(23, 9, 5, 0));
    assert_eq!(pts[0]["top5ForeignNetQty"], 3_500);
}

#[tokio::test]
async fn corrupt_summary_day_degrades_only_that_day_to_raw_fallback_without_500() {
    let h = Harness::start(true).await;
    let d_ok = date_of(22);

    let mut f_ok = StockMinuteFolder::new();
    let idx = DayBounds::from_date(d_ok).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    f_ok.add_tick(idx, 100_000, 1_200, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&h.shared(), d_ok, "005930", &f_ok.into_rows("005930"), Some("1"));

    write_complete(&h.data, CLOSED);
    write_parquet(&h.data, CLOSED, TradeTicks::TYPE_CODE, "005930_AL", &[tick_sql(at_sec(23, 9, 0, 5) * 1000, "090005", 100_000, 1_700)]);
    let corrupt_path = micro_minutes::symbol_bucket_path(&h.shared(), CLOSED, "005930", DEFAULT_BUCKETS);
    std::fs::create_dir_all(corrupt_path.parent().unwrap()).unwrap();
    std::fs::write(&corrupt_path, b"corrupted parquet bytes").unwrap();

    let from = at_sec(22, 0, 0, 0);
    let to = at_sec(23, 23, 59, 59);
    let (status, body) = h.get(&format!("/api/symbols/005930/tick-cvd?period=1m&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{body}");
    assert!((pts[0]["whaleNetMillionWon"].as_f64().unwrap() - 120.0).abs() < 1e-6);
    assert!((pts[1]["whaleNetMillionWon"].as_f64().unwrap() - 170.0).abs() < 1e-6);
}

#[tokio::test]
async fn micro_series_enforces_point_budget_raw_day_limit_including_today_and_future_days() {
    let h = Harness::start(true).await;
    let end_day = date_of(23);
    let today = date_of(24);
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

    let future_from = kst(today, 0, 0, 0).unix();
    let future_to = kst(today.add_days(1_600), 23, 59, 59).unix();
    let (s_future, b_future) = h.get(&format!("/api/symbols/005930/tick-cvd?period=60m&from={future_from}&to={future_to}")).await;
    assert_eq!(s_future, 400, "60m future-date range exceeding raw limit must reject: {b_future}");

    let shared_app = routes_for::<SharedBudgetHost>().with_state(Arc::new(SharedBudgetHost(h.state.clone())));
    let from_10d_plus_today = kst(today.add_days(-10), 9, 0, 0).unix();
    let to_today = kst(today, 9, 0, 0).unix();
    let (s_shared_incl_today, b_shared_incl_today) =
        get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=1m&from={from_10d_plus_today}&to={to_today}")).await;
    assert_eq!(s_shared_incl_today, 400, "10 closed raw days + today on shared must reject: {b_shared_incl_today}");

    let from_11d = kst(end_day.add_days(-10), 0, 0, 0).unix();
    let (s_shared_11, b_shared_11) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_11d}&to={to}")).await;
    assert_eq!(s_shared_11, 400, "11 raw closed days on shared should reject: {b_shared_11}");

    let from_10d = kst(end_day.add_days(-9), 0, 0, 0).unix();
    let (s_shared_10, b_shared_10) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_10d}&to={to}")).await;
    assert_eq!(s_shared_10, 200, "10 raw closed days on shared should pass: {b_shared_10}");

    let mut template_folder = StockMinuteFolder::new();
    let template_idx = DayBounds::from_date(end_day).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    template_folder.add_tick(template_idx, 100_000, 1_500, Some(TradeSide::Buy));
    template_folder.set_program(template_idx, 200, 20, 30, 10);
    template_folder.add_broker(template_idx, Some(400), 250);
    let template_rows = template_folder.into_rows("005930");
    let mut first_weekday_file = None;
    for offset in 0..130 {
        let day = end_day.add_days(-offset);
        if matches!(day.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        let dest = micro_minutes::symbol_bucket_path(&h.shared(), &format_date_yyyymmdd(day), "005930", DEFAULT_BUCKETS);
        if let Some(src) = &first_weekday_file {
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(src, &dest).unwrap();
        } else {
            write_micro_minutes_parquet(&h.shared(), day, "005930", &template_rows, Some("1"));
            first_weekday_file = Some(dest);
        }
    }
    let from_130d = kst(end_day.add_days(-129), 0, 0, 0).unix();
    let (s_130_owner, b_130_owner) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_130d}&to={to}")).await;
    assert_eq!(s_130_owner, 200, "130 weekday-only summarized days on 5m owner should pass: {b_130_owner}");
    let (s_130_shared, b_130_shared) = get_json(&shared_app, &format!("/api/symbols/005930/tick-cvd?period=5m&from={from_130d}&to={to}")).await;
    assert_eq!(s_130_shared, 200, "130 weekday-only summarized days on 5m shared should pass: {b_130_shared}");

    let from_139d = kst(end_day.add_days(-138), 0, 0, 0).unix();
    let (s_139, b_139) = h.get(&format!("/api/symbols/005930/tick-cvd?period=5m&from={from_139d}&to={to}")).await;
    assert_eq!(s_139, 400, "139 days on 5m (20,016 pts) should reject: {b_139}");
}

#[tokio::test]
async fn weekday_only_summaries_with_market_holidays_pass_multi_month_ranges_on_all_four_endpoints() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let end_day = date_of(23);
    let holiday_1 = date_of(18);
    let holiday_2 = date_of(19);
    let cal_dir = shared_dir.join("calendar");
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(
        cal_dir.join("holidays-2026.json"),
        r#"{"version":1,"year":2026,"holidays":[{"date":20261118},{"date":20261119}]}"#,
    )
    .unwrap();

    let mut template_folder = StockMinuteFolder::new();
    let idx = DayBounds::from_date(end_day).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    template_folder.add_tick(idx, 100_000, 1_500, Some(TradeSide::Buy));
    template_folder.set_program(idx, 200, 20, 30, 10);
    template_folder.add_broker(idx, Some(400), 250);
    let template_rows = template_folder.into_rows("005930");
    let mut src_file = None;
    for offset in 0..130 {
        let day = end_day.add_days(-offset);
        if matches!(day.weekday(), Weekday::Sat | Weekday::Sun) || day == holiday_1 || day == holiday_2 {
            continue;
        }
        let dest = micro_minutes::symbol_bucket_path(&shared_dir, &format_date_yyyymmdd(day), "005930", DEFAULT_BUCKETS);
        if let Some(src) = &src_file {
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(src, &dest).unwrap();
        } else {
            write_micro_minutes_parquet(&shared_dir, day, "005930", &template_rows, Some("1"));
            src_file = Some(dest);
        }
    }

    let h = Harness::with_paths(CollectorPaths::shared_only(shared_dir)).await;
    let shared_app = routes_for::<SharedBudgetHost>().with_state(Arc::new(SharedBudgetHost(h.state.clone())));
    let to = kst(end_day, 23, 59, 59).unix();

    let from_130d = kst(end_day.add_days(-129), 0, 0, 0).unix();
    let from_120d = kst(end_day.add_days(-119), 0, 0, 0).unix();
    let from_38d = kst(end_day.add_days(-37), 0, 0, 0).unix();
    let from_27d = kst(end_day.add_days(-26), 0, 0, 0).unix();

    for endpoint in ["tick-cvd", "tape-velocity", "foreign-broker-series", "program-series"] {
        let (s1, b1) = h.get(&format!("/api/symbols/005930/{endpoint}?period=5m&from={from_130d}&to={to}")).await;
        assert_eq!(s1, 200, "owner 130d 5m {endpoint}: {b1}");
        assert!(!b1["points"].as_array().unwrap().is_empty(), "owner 130d 5m {endpoint}");

        let (s2, b2) = h.get(&format!("/api/symbols/005930/{endpoint}?period=60m&from={from_120d}&to={to}")).await;
        assert_eq!(s2, 200, "owner 120d 60m {endpoint}: {b2}");

        let (s3, b3) = get_json(&shared_app, &format!("/api/symbols/005930/{endpoint}?period=5m&from={from_38d}&to={to}")).await;
        assert_eq!(s3, 200, "shared 38d 5m {endpoint}: {b3}");

        let (s4, b4) = get_json(&shared_app, &format!("/api/symbols/005930/{endpoint}?period=1m&from={from_27d}&to={to}")).await;
        assert_eq!(s4, 200, "shared 27d 1m with holidays {endpoint}: {b4}");
    }
}

#[tokio::test]
async fn foreign_broker_series_counts_hoga_archive_fallback_days_against_raw_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let archive_dir = tmp.path().join("archive");
    let end_day = date_of(23);

    let mut folder = StockMinuteFolder::new();
    let idx = DayBounds::from_date(end_day).minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
    folder.add_tick(idx, 100_000, 1_200, Some(TradeSide::Buy));
    let ticks_only_rows = folder.into_rows("005930");
    let mut sum_src = None;
    let mut broker_src = None;
    let mut trading_days = Vec::new();
    let mut cursor = end_day;
    while trading_days.len() < 35 {
        if !matches!(cursor.weekday(), Weekday::Sat | Weekday::Sun) {
            let day_str = format_date_yyyymmdd(cursor);
            let dest = micro_minutes::symbol_bucket_path(&shared_dir, &day_str, "005930", DEFAULT_BUCKETS);
            if let Some(src) = &sum_src {
                std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
                std::fs::copy(src, &dest).unwrap();
            } else {
                write_micro_minutes_parquet(&shared_dir, cursor, "005930", &ticks_only_rows, Some("1"));
                sum_src = Some(dest);
            }
            let broker_dest = archive_dir.join(&day_str).join("005930").join("hogaplay").join("brokers.parquet");
            if let Some(src) = &broker_src {
                std::fs::create_dir_all(broker_dest.parent().unwrap()).unwrap();
                std::fs::copy(src, &broker_dest).unwrap();
            } else {
                write_archive_foreign_brokers(&archive_dir, &day_str, "005930", 5_000, 1_500);
                broker_src = Some(broker_dest);
            }
            trading_days.push(cursor);
        }
        cursor = cursor.add_days(-1);
    }

    let paths = CollectorPaths::shared_only(shared_dir).with_archive(Some(archive_dir));
    let h = Harness::with_paths(paths).await;
    let shared_app = routes_for::<SharedBudgetHost>().with_state(Arc::new(SharedBudgetHost(h.state.clone())));
    let to = kst(end_day, 23, 59, 59).unix();

    let from_15_trading = kst(trading_days[14], 0, 0, 0).unix();
    let (s_shared_15, b_shared_15) =
        get_json(&shared_app, &format!("/api/symbols/005930/foreign-broker-series?period=5m&from={from_15_trading}&to={to}")).await;
    assert_eq!(s_shared_15, 400, "shared 15 archive-fallback days must reject: {b_shared_15}");

    let from_10_trading = kst(trading_days[9], 0, 0, 0).unix();
    let (s_shared_10, b_shared_10) =
        get_json(&shared_app, &format!("/api/symbols/005930/foreign-broker-series?period=5m&from={from_10_trading}&to={to}")).await;
    assert_eq!(s_shared_10, 200, "shared 10 archive-fallback days should pass: {b_shared_10}");
    assert_eq!(b_shared_10["points"].as_array().unwrap().len(), 10);

    let from_35_trading = kst(trading_days[34], 0, 0, 0).unix();
    let (s_owner_35, b_owner_35) = h.get(&format!("/api/symbols/005930/foreign-broker-series?period=5m&from={from_35_trading}&to={to}")).await;
    assert_eq!(s_owner_35, 400, "owner 35 archive-fallback days must reject: {b_owner_35}");

    let from_31_trading = kst(trading_days[30], 0, 0, 0).unix();
    let (s_owner_31, b_owner_31) = h.get(&format!("/api/symbols/005930/foreign-broker-series?period=5m&from={from_31_trading}&to={to}")).await;
    assert_eq!(s_owner_31, 200, "owner 31 archive-fallback days should pass: {b_owner_31}");
    assert_eq!(b_owner_31["points"].as_array().unwrap().len(), 31);
}

fn write_corrupt_schema_parquet(shared_dir: &Path, date: KstDate, symbol: &str) {
    let date_str = format_date_yyyymmdd(date);
    let path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, symbol, DEFAULT_BUCKETS);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let escaped = path.to_string_lossy().replace('\'', "''");
    with_duckdb(|conn| {
        conn.execute_batch(&format!(
            "COPY (SELECT '{symbol}'::VARCHAR AS {COL_SYMBOL}, 540::INTEGER AS {COL_MINUTE}) TO '{escaped}' \
             (FORMAT PARQUET, KV_METADATA {{ '{METADATA_FORMAT_VERSION}': '1', '{METADATA_BUCKETS}': '{DEFAULT_BUCKETS}' }});"
        ))
        .unwrap();
    });
}

#[tokio::test]
async fn latest_day_omitted_query_checks_endpoint_columns_and_skips_corrupt_latest_day() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let archive_dir = tmp.path().join("archive");
    let prev_day = date_of(20);
    let latest_day = date_of(23);

    let mut prev_folder = StockMinuteFolder::new();
    let prev_idx = DayBounds::from_date(prev_day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
    prev_folder.set_program(prev_idx, 500, 42, 80, 38);
    write_micro_minutes_parquet(&shared_dir, prev_day, "005930", &prev_folder.into_rows("005930"), Some("1"));
    write_archive_foreign_brokers(&archive_dir, &format_date_yyyymmdd(prev_day), "005930", 5_000, 1_500);

    let mut latest_folder = StockMinuteFolder::new();
    let latest_idx = DayBounds::from_date(latest_day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
    latest_folder.add_tick(latest_idx, 100_000, 1_500, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&shared_dir, latest_day, "005930", &latest_folder.into_rows("005930"), Some("1"));

    let h = Harness::with_paths(CollectorPaths::shared_only(shared_dir).with_archive(Some(archive_dir))).await;

    let (broker_status, broker_body) = h.get("/api/symbols/005930/foreign-broker-series?period=5m").await;
    assert_eq!(broker_status, 200, "{broker_body}");
    assert_eq!(broker_body["state"], "ready");
    assert!(!broker_body["points"].as_array().unwrap().is_empty(), "0B-only latest day must not hide previous hoga_archive day: {broker_body}");

    let (prog_status, prog_body) = h.get("/api/symbols/005930/program-series?period=5m").await;
    assert_eq!(prog_status, 200, "{prog_body}");
    assert_eq!(prog_body["state"], "ready");
    assert!(!prog_body["points"].as_array().unwrap().is_empty(), "0B-only latest day must not hide previous program day: {prog_body}");

    let (watch_status, watch_body) = h.get("/api/watch/micro?symbols=005930").await;
    assert_eq!(watch_status, 200, "{watch_body}");
    let row = &watch_body["rows"][0];
    assert_eq!(row["programNetMillionWon"], json!(42.0), "watch_micro must carry previous day programNetMillionWon: {watch_body}");
    assert_eq!(row["whaleNetMillionWon"], json!(150.0), "watch_micro must keep latest day whaleNetMillionWon: {watch_body}");

    let tmp_corrupt = tempfile::tempdir().unwrap();
    let corrupt_shared = tmp_corrupt.path().join("shared");
    let mut healthy_folder = StockMinuteFolder::new();
    let healthy_idx = DayBounds::from_date(prev_day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
    healthy_folder.add_tick(healthy_idx, 100_000, 2_000, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&corrupt_shared, prev_day, "005930", &healthy_folder.into_rows("005930"), Some("1"));
    write_corrupt_schema_parquet(&corrupt_shared, latest_day, "005930");

    let h_corrupt = Harness::with_paths(CollectorPaths::shared_only(corrupt_shared)).await;
    let (tick_status, tick_body) = h_corrupt.get("/api/symbols/005930/tick-cvd?period=5m").await;
    assert_eq!(tick_status, 200, "{tick_body}");
    assert_eq!(tick_body["state"], "ready");
    assert!(!tick_body["points"].as_array().unwrap().is_empty(), "corrupt latest day must fall back to previous healthy summary day: {tick_body}");
}

#[tokio::test]
async fn corrupt_unrelated_first_bucket_file_does_not_invalidate_custom_bucket_day() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let day = date_of(23);
    let custom_buckets = 8usize;
    let symbols = ["005931", "000660"];
    for symbol in symbols {
        assert_ne!(micro_minutes::bucket_of(symbol, custom_buckets), 0);
        let mut folder = StockMinuteFolder::new();
        let idx = DayBounds::from_date(day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
        folder.add_tick(idx, 100_000, 1_500, Some(TradeSide::Buy));
        folder.set_program(idx, 100, 25, 40, 15);
        write_micro_minutes_parquet_with_options(
            &shared_dir,
            day,
            symbol,
            &folder.into_rows(symbol),
            custom_buckets,
            Some("1"),
            true,
        );
    }

    let corrupt_first = micro_minutes::bucket_path(&shared_dir, &format_date_yyyymmdd(day), 0);
    std::fs::write(&corrupt_first, b"not-a-valid-parquet").unwrap();

    let h = Harness::with_paths(CollectorPaths::shared_only(shared_dir)).await;
    for symbol in symbols {
        let (status, body) = h.get(&format!("/api/symbols/{symbol}/tick-cvd?period=5m")).await;
        assert_eq!(status, 200, "{symbol}: {body}");
        assert_eq!(body["state"], "ready", "{symbol}: {body}");
        assert!(!body["points"].as_array().unwrap().is_empty(), "{symbol} must not fail due to unrelated corrupt 000.parquet: {body}");
    }
    let (watch_status, watch_body) = h.get("/api/watch/micro?symbols=005931,000660").await;
    assert_eq!(watch_status, 200, "{watch_body}");
    assert_eq!(watch_body["rows"].as_array().unwrap().len(), 2, "{watch_body}");
}

#[tokio::test]
async fn owner_server_0b_only_latest_day_does_not_mask_previous_program_broker_or_watch_micro() {
    let h = Harness::start(true).await;
    let prev_day = date_of(22);
    let latest_day = date_of(23);

    let mut prev_folder = StockMinuteFolder::new();
    let prev_idx = DayBounds::from_date(prev_day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
    prev_folder.add_tick(prev_idx, 100_000, 1_000, Some(TradeSide::Buy));
    prev_folder.set_program(prev_idx, 500, 42, 80, 38);
    prev_folder.add_broker(prev_idx, Some(5_000), 1_500);
    write_micro_minutes_parquet(&h.shared(), prev_day, "005930", &prev_folder.into_rows("005930"), Some("1"));

    write_complete(&h.data, CLOSED);
    write_parquet(&h.data, CLOSED, TradeTicks::TYPE_CODE, "005930_AL", &[tick_sql(at_sec(23, 9, 5, 0) * 1000, "090500", 100_000, 1_500)]);
    let mut latest_folder = StockMinuteFolder::new();
    let latest_idx = DayBounds::from_date(latest_day).minute_from_hhmmss(TimeOfDay::hms(9, 5, 0).unwrap());
    latest_folder.add_tick(latest_idx, 100_000, 1_500, Some(TradeSide::Buy));
    write_micro_minutes_parquet(&h.shared(), latest_day, "005930", &latest_folder.into_rows("005930"), Some("1"));

    let (prog_status, prog_body) = h.get("/api/symbols/005930/program-series?period=5m").await;
    assert_eq!(prog_status, 200, "{prog_body}");
    assert_eq!(prog_body["state"], "ready");
    assert!(!prog_body["points"].as_array().unwrap().is_empty(), "owner server 0B-only latest day must not mask previous program day: {prog_body}");

    let (broker_status, broker_body) = h.get("/api/symbols/005930/foreign-broker-series?period=5m").await;
    assert_eq!(broker_status, 200, "{broker_body}");
    assert_eq!(broker_body["state"], "ready");
    assert!(!broker_body["points"].as_array().unwrap().is_empty(), "owner server 0B-only latest day must not mask previous broker day: {broker_body}");

    let (watch_status, watch_body) = h.get("/api/watch/micro?symbols=005930").await;
    assert_eq!(watch_status, 200, "{watch_body}");
    let row = &watch_body["rows"][0];
    assert_eq!(row["programNetMillionWon"], json!(42.0), "owner server watch_micro must keep previous day programNetMillionWon: {watch_body}");
    assert_eq!(row["whaleNetMillionWon"], json!(150.0), "owner server watch_micro must keep latest day whaleNetMillionWon: {watch_body}");
}
