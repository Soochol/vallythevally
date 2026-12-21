use std::path::Path;
use std::sync::{Arc, Barrier};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::Request;
use domain::{KstDate, KstTime, Period, StockCode, TimeOfDay};
use duckdb::{Connection, params};
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

use crate::api::{self, UnixSeconds};
use crate::clock::{Clock, kst};
use crate::collected::kind::{CollectedProgramRow, CollectedTradeTick};
use crate::collected_store::CollectedStore;
use crate::market_source::stream::TradeSide;
use crate::screener::store::DailyMicroProgramRow;
use crate::shared_data::micro_minutes::{
    self, BrokerMinuteSummary, COL_MINUTE, COL_SYMBOL, ColumnType, DEFAULT_BUCKETS, DayBounds, METADATA_BUCKETS,
    METADATA_FORMAT_VERSION, MicroMinuteRow, ProgramMinuteSummary, SCHEMA_COLUMNS, StockMinuteFolder, TickMinuteSummary,
};
use crate::shared_data::{CollectorPaths, SharedData};
use crate::shared_reads::CollectedReads;
use crate::symbols::SymbolDirectory;

use super::aggregate::{merge_program_minutes, merge_tick_minutes};
use super::handlers::format_yyyymmdd;
use super::summary_store::{
    ClosedSummaryRequest, DaySummary, SummaryColumns, SummaryLoadError, latest_summary_day, load_closed_summaries,
    load_closed_summaries_with_hook,
};
use super::*;

fn date(day: u8) -> KstDate {
    KstDate::new(2026, 11, day).unwrap()
}

fn tick(hh: u32, mm: u32, ss: u32, price_won: u64, signed_qty: i64) -> CollectedTradeTick {
    let side = if signed_qty > 0 {
        Some(TradeSide::Buy)
    } else if signed_qty < 0 {
        Some(TradeSide::Sell)
    } else {
        None
    };
    CollectedTradeTick {
        recv_ms: 0,
        hhmmss: TimeOfDay::hms(hh, mm, ss).unwrap(),
        price_won,
        signed_qty,
        side,
        instant_value_thousand_won: None,
        exchange: None,
    }
}

fn program(hh: u32, mm: u32, ss: u32, net_amt: i64, net_qty: i64, buy_amt: u64, sell_amt: u64) -> CollectedProgramRow {
    CollectedProgramRow {
        recv_ms: 0,
        hhmmss: TimeOfDay::hms(hh, mm, ss).unwrap(),
        price_won: Some(70_000),
        sell_qty: 0,
        sell_amount_million_won: sell_amt,
        buy_qty: 0,
        buy_amount_million_won: buy_amt,
        net_buy_qty: net_qty,
        net_buy_qty_change: 0,
        net_buy_amount_million_won: net_amt,
        net_buy_amount_change_million_won: 0,
    }
}

fn write_summary_parquet(
    shared_dir: &Path,
    day: KstDate,
    symbol: &str,
    rows: &[MicroMinuteRow],
    buckets: usize,
    format_version: Option<&str>,
    include_buckets_meta: bool,
) {
    let date_str = format_yyyymmdd(day);
    let bucket_path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, symbol, buckets);
    std::fs::create_dir_all(bucket_path.parent().unwrap()).unwrap();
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
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!("SET threads = 1; CREATE TABLE rows ({cols});")).unwrap();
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
            .append_row(params![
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
    let escaped = bucket_path.to_str().unwrap().replace('\'', "''");
    conn.execute_batch(&format!(
        "COPY (SELECT * FROM rows ORDER BY {COL_SYMBOL}, {COL_MINUTE}) TO '{escaped}' (FORMAT PARQUET, COMPRESSION ZSTD{kv_clause});"
    ))
    .unwrap();
}

fn sample_row(symbol: &str, minute: i32) -> MicroMinuteRow {
    MicroMinuteRow {
        symbol: symbol.to_owned(),
        minute,
        tick: TickMinuteSummary {
            trades: 3,
            buy_volume: 1500,
            sell_volume: 500,
            total_traded_won: 200_000_000,
            whale_net_won: 150_000_000,
            large_net_won: -50_000_000,
            mid_net_won: 0,
            retail_net_won: 0,
        },
        program: Some(ProgramMinuteSummary {
            net_buy_qty: 300,
            net_buy_million_won: 25,
            buy_million_won: 40,
            sell_million_won: 15,
        }),
        broker: Some(BrokerMinuteSummary {
            foreign_est_net_qty: Some(400),
            top5_foreign_net_qty: 250,
        }),
    }
}

fn test_collected_reads(now: KstTime, paths: CollectorPaths) -> Arc<CollectedReads> {
    let clock = Clock::fake(now);
    let shared = SharedData::with_clock(clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    Arc::new(CollectedReads::new(paths, None, shared, symbols, None, clock))
}

#[test]
fn tick_tier_boundaries_are_exact() {
    assert_eq!(classify_tick_tier(0), TickTier::Retail);
    assert_eq!(classify_tick_tier(4_999_999), TickTier::Retail);
    assert_eq!(classify_tick_tier(5_000_000), TickTier::Mid);
    assert_eq!(classify_tick_tier(29_999_999), TickTier::Mid);
    assert_eq!(classify_tick_tier(30_000_000), TickTier::Large);
    assert_eq!(classify_tick_tier(99_999_999), TickTier::Large);
    assert_eq!(classify_tick_tier(100_000_000), TickTier::Whale);
    assert_eq!(classify_tick_tier(500_000_000), TickTier::Whale);
}

#[test]
fn tick_cvd_accumulates_signed_values_by_tier_and_resets_daily() {
    let day1 = date(23);
    let day2 = date(24);
    let d1_ticks = vec![
        tick(9, 0, 5, 100_000, 1_500),
        tick(9, 0, 10, 10_000, -400),
        tick(9, 1, 20, 50_000, 700),
        tick(9, 1, 45, 10_000, 600),
    ];
    let d2_ticks = vec![tick(9, 0, 1, 100_000, -1_200)];

    let p1 = aggregate_tick_cvd_day(day1, &d1_ticks, Period::M1, None, None);
    let p2 = aggregate_tick_cvd_day(day2, &d2_ticks, Period::M1, None, None);

    assert_eq!(p1.len(), 2);
    assert_eq!(p1[0].t.0, KstTime::from_kst_civil(day1, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
    assert!((p1[0].whale_net_million_won - 150.0).abs() < 1e-9);
    assert!((p1[0].retail_net_million_won - (-4.0)).abs() < 1e-9);
    assert!((p1[0].large_net_million_won - 0.0).abs() < 1e-9);
    assert!((p1[0].mid_net_million_won - 0.0).abs() < 1e-9);

    assert_eq!(p1[1].t.0, KstTime::from_kst_civil(day1, TimeOfDay::hms(9, 1, 0).unwrap()).unix());
    assert!((p1[1].whale_net_million_won - 150.0).abs() < 1e-9);
    assert!((p1[1].large_net_million_won - 35.0).abs() < 1e-9);
    assert!((p1[1].mid_net_million_won - 6.0).abs() < 1e-9);
    assert!((p1[1].retail_net_million_won - (-4.0)).abs() < 1e-9);

    assert_eq!(p2.len(), 1);
    assert!((p2[0].whale_net_million_won - (-120.0)).abs() < 1e-9);
    assert!((p2[0].large_net_million_won - 0.0).abs() < 1e-9);
    assert!((p2[0].mid_net_million_won - 0.0).abs() < 1e-9);
    assert!((p2[0].retail_net_million_won - 0.0).abs() < 1e-9);
}

#[test]
fn program_series_buckets_last_row_and_computes_clamped_share_pct() {
    let day = date(23);
    let rows = vec![
        program(9, 0, 10, 10, 100, 15, 5),
        program(9, 0, 50, 25, 250, 35, 10),
        program(9, 4, 30, 40, 400, 60, 20),
        program(9, 5, 10, 150, 1500, 200, 100),
    ];
    let ticks = vec![tick(9, 0, 5, 100_000, 2_000), tick(9, 5, 5, 100_000, 500)];
    let points = aggregate_program_day(day, &rows, &ticks, Period::M5, None, None);
    assert_eq!(points.len(), 2);

    assert_eq!(points[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
    assert!((points[0].net_buy_amount_million_won - 40.0).abs() < 1e-9);
    assert_eq!(points[0].net_buy_qty, 400);
    assert!((points[0].buy_amount_million_won - 60.0).abs() < 1e-9);
    assert!((points[0].sell_amount_million_won - 20.0).abs() < 1e-9);
    assert!((points[0].program_share_pct.unwrap() - 40.0).abs() < 1e-9);

    assert_eq!(points[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 5, 0).unwrap()).unix());
    assert!((points[1].net_buy_amount_million_won - 150.0).abs() < 1e-9);
    assert!((points[1].program_share_pct.unwrap() - 100.0).abs() < 1e-9);
}

#[test]
fn program_share_is_none_without_ticks() {
    let day = date(23);
    let rows = vec![program(9, 0, 10, 10, 100, 15, 5)];
    let points = aggregate_program_day(day, &rows, &[], Period::M1, None, None);
    assert_eq!(points.len(), 1);
    assert_eq!(points[0].program_share_pct, None);
    assert_eq!(points[0].day_traded_million_won, None);
}

#[test]
fn close_grace_ticks_and_program_rows_fold_into_closing_bar() {
    let day = date(23);
    let ticks = vec![
        tick(19, 59, 45, 100_000, 1_000),
        tick(20, 0, 0, 100_000, 1_200),
        tick(20, 0, 9, 10_000, -300),
        tick(20, 0, 10, 100_000, 1_500),
    ];
    let rows = vec![
        program(19, 59, 30, 50, 500, 80, 30),
        program(20, 0, 3, 75, 750, 110, 35),
        program(20, 0, 9, 90, 900, 130, 40),
    ];

    let m1_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M1, None, None);
    assert_eq!(m1_cvd.len(), 1);
    assert_eq!(m1_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
    assert!((m1_cvd[0].whale_net_million_won - 220.0).abs() < 1e-9);
    assert!((m1_cvd[0].retail_net_million_won - (-3.0)).abs() < 1e-9);

    let m5_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M5, None, None);
    assert_eq!(m5_cvd.len(), 1);
    assert_eq!(m5_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 55, 0).unwrap()).unix());

    let m60_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M60, None, None);
    assert_eq!(m60_cvd.len(), 1);
    assert_eq!(m60_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 0, 0).unwrap()).unix());

    let with_after_grace = aggregate_tick_cvd_day(day, &ticks, Period::M1, None, None);
    assert_eq!(with_after_grace.len(), 2);
    assert_eq!(with_after_grace[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(20, 0, 0).unwrap()).unix());

    let merged_ticks = merge_tick_minutes(day, &bucket_ticks_by_minute(day, &ticks[..1]), &ticks[1..3]);
    assert_eq!(merged_ticks.len(), 1);
    assert_eq!(merged_ticks[0].minute_unix, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
    assert_eq!(merged_ticks[0].whale_won, 220_000_000);
    assert_eq!(merged_ticks[0].retail_won, -3_000_000);

    let m1_prog = aggregate_program_day(day, &rows, &ticks[..3], Period::M1, None, None);
    assert_eq!(m1_prog.len(), 1);
    assert_eq!(m1_prog[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
    assert!((m1_prog[0].net_buy_amount_million_won - 90.0).abs() < 1e-9);
    assert!((m1_prog[0].day_traded_million_won.unwrap() - 223.0).abs() < 1e-9);

    let merged_prog = merge_program_minutes(day, &bucket_program_by_minute(day, &rows[..1]), &rows[1..]);
    assert_eq!(merged_prog.len(), 1);
    assert_eq!(merged_prog[0].minute_unix, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
    assert_eq!(merged_prog[0].net_buy_amount_million_won, 90);
}

#[test]
fn rollup_program_daily_bars_aligns_buckets_and_averages_share_pct() {
    let d_oct30 = KstDate::new(2026, 10, 30).unwrap();
    let d_nov02 = KstDate::new(2026, 11, 2).unwrap();
    let d_nov04 = KstDate::new(2026, 11, 4).unwrap();
    let d_nov09 = KstDate::new(2026, 11, 9).unwrap();

    let rows = vec![
        DailyProgramInput::from_daily_micro(DailyMicroProgramRow { date: d_oct30, program_net_won: -50_000_000, program_share_bps: 0 }),
        DailyProgramInput::from_daily_micro(DailyMicroProgramRow { date: d_nov02, program_net_won: 120_000_000, program_share_bps: 1_000 }),
        DailyProgramInput::from_daily_micro(DailyMicroProgramRow { date: d_nov04, program_net_won: 80_000_000, program_share_bps: 12_500 }),
        DailyProgramInput::from_daily_micro(DailyMicroProgramRow { date: d_nov09, program_net_won: -25_000_000, program_share_bps: 0 }),
    ];

    let daily = rollup_program_daily_bars(&rows, Period::Day);
    assert_eq!(daily.len(), 4);
    assert_eq!(daily[0].t.0, KstTime::from_kst_civil(d_oct30, TimeOfDay::MIDNIGHT).unix());
    assert!((daily[0].net_buy_amount_million_won - (-50.0)).abs() < 1e-9);
    assert_eq!(daily[0].program_share_pct, None);
    assert!((daily[1].program_share_pct.unwrap() - 10.0).abs() < 1e-9);
    assert!((daily[2].program_share_pct.unwrap() - 100.0).abs() < 1e-9);

    let weekly = rollup_program_daily_bars(&rows, Period::Week);
    assert_eq!(weekly.len(), 3);
    assert_eq!(weekly[0].t.0, KstTime::from_kst_civil(KstDate::new(2026, 10, 26).unwrap(), TimeOfDay::MIDNIGHT).unix());
    assert!((weekly[1].net_buy_amount_million_won - 200.0).abs() < 1e-9);
    assert!((weekly[1].program_share_pct.unwrap() - 55.0).abs() < 1e-9);

    let monthly = rollup_program_daily_bars(&rows, Period::Month);
    assert_eq!(monthly.len(), 2);
    assert!((monthly[1].net_buy_amount_million_won - 175.0).abs() < 1e-9);

    assert_eq!(rollup_program_daily_bars(&rows, Period::Quarter).len(), 1);
    assert_eq!(rollup_program_daily_bars(&rows, Period::Year).len(), 1);
    assert!(rollup_program_daily_bars(&rows, Period::M5).is_empty());
}

#[test]
fn rollup_program_daily_bars_merges_live_day_fields() {
    let mon = KstDate::new(2026, 11, 23).unwrap();
    let tue = KstDate::new(2026, 11, 24).unwrap();
    let prog_rows = vec![program(9, 10, 0, 60, 600, 90, 30)];
    let tick_rows = vec![tick(9, 10, 0, 100_000, 3_000)];
    let live = DailyProgramInput::from_live_day(
        tue,
        &bucket_program_by_minute(tue, &prog_rows),
        &bucket_ticks_by_minute(tue, &tick_rows),
    )
    .unwrap();
    let inputs = vec![
        DailyProgramInput::from_daily_micro(DailyMicroProgramRow { date: mon, program_net_won: 40_000_000, program_share_bps: 2_000 }),
        live,
    ];

    let daily = rollup_program_daily_bars(&inputs, Period::Day);
    assert_eq!(daily.len(), 2);
    assert_eq!(daily[1].net_buy_qty, 600);
    assert!((daily[1].program_share_pct.unwrap() - 40.0).abs() < 1e-9);

    let weekly = rollup_program_daily_bars(&inputs, Period::Week);
    assert_eq!(weekly.len(), 1);
    assert!((weekly[0].net_buy_amount_million_won - 100.0).abs() < 1e-9);
    assert!((weekly[0].program_share_pct.unwrap() - 30.0).abs() < 1e-9);
}

#[test]
fn tape_velocity_rolls_up_metrics_and_aligns_mid_bucket_from() {
    let day = date(23);
    let ticks = vec![
        tick(9, 0, 10, 100_000, 100),
        tick(9, 1, 20, 100_000, 200),
        tick(9, 2, 30, 100_000, -100),
        tick(9, 5, 10, 100_000, 300),
    ];
    let minutes = bucket_ticks_by_minute(day, &ticks);
    let mid_from = KstTime::from_kst_civil(day, TimeOfDay::hms(9, 2, 0).unwrap()).unix();
    let points = rollup_tape_velocity_day(&minutes, Period::M5, Some(mid_from), None);
    assert_eq!(points.len(), 2);
    assert_eq!(points[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
    assert!((points[0].tps - (3.0 / 300.0)).abs() < 1e-9);
    assert!((points[0].turnover_million_won - 40.0).abs() < 1e-9);
    assert!((points[0].buy_ratio_pct - 75.0).abs() < 1e-9);
    assert!((points[0].strength.unwrap() - 300.0).abs() < 1e-9);
    assert!((points[1].strength.unwrap() - 500.0).abs() < 1e-9);
}

#[test]
fn foreign_broker_aggregates_fid267_top5_aliases_and_close_grace() {
    assert!(is_foreign_broker_name("모간스탠리"));
    assert!(is_foreign_broker_name("유비에스증권"));
    assert!(is_foreign_broker_name("H S B C"));
    assert!(is_foreign_broker_name("C.L.S.A 증권"));
    assert!(is_foreign_broker_name("소시에테제네랄"));
    assert!(!is_foreign_broker_name("키움증권"));

    let day = date(23);
    let snap = |hh: u32, mm: u32, ss: u32, est: Option<i64>, buy_qty: u64, sell_qty: u64| api::FeedBrokers {
        t: UnixSeconds(KstTime::from_kst_civil(day, TimeOfDay::hms(hh, mm, ss).unwrap()).unix()),
        buys: vec![
            api::FeedBroker { code: "044".into(), name: "모간스탠리".into(), qty: buy_qty, qty_change: 0 },
            api::FeedBroker { code: "050".into(), name: "키움증권".into(), qty: 9999, qty_change: 0 },
        ],
        sells: vec![api::FeedBroker { code: "045".into(), name: "유비에스증권".into(), qty: sell_qty, qty_change: 0 }],
        foreign_est_net_qty: est,
        foreign_est_net_change: None,
    };
    let snapshots = vec![
        snap(9, 0, 10, Some(5_000), 3_000, 1_000),
        snap(9, 3, 20, None, 4_500, 1_500),
        snap(19, 59, 40, Some(8_000), 6_000, 2_000),
        snap(20, 0, 5, Some(9_200), 7_200, 2_000),
    ];
    let points = aggregate_foreign_broker_day(day, &snapshots, Period::M5, None, None);
    assert_eq!(points.len(), 2);
    assert_eq!(points[0].foreign_est_net_qty, Some(5_000));
    assert_eq!(points[0].top5_foreign_net_qty, 3_000);
    assert_eq!(points[1].foreign_est_net_qty, Some(9_200));
    assert_eq!(points[1].top5_foreign_net_qty, 5_200);
}

#[tokio::test]
async fn summary_store_resolves_custom_buckets_and_rejects_missing_metadata() {
    let tmp = tempfile::tempdir().unwrap();
    let store = CollectedStore::new();
    let paths = CollectorPaths::shared_only(tmp.path().to_path_buf());
    let stock = StockCode::parse("005930").unwrap();
    let d_64 = date(20);
    let d_8 = date(21);
    let d_16 = date(22);
    let d_no_buckets_meta = date(23);
    let d_v2 = date(24);

    write_summary_parquet(tmp.path(), d_64, "005930", &[sample_row("005930", 540)], 64, Some("1"), true);
    write_summary_parquet(tmp.path(), d_8, "005930", &[sample_row("005930", 541)], 8, Some("1"), true);
    write_summary_parquet(tmp.path(), d_16, "005930", &[sample_row("005930", 542)], 16, Some("1"), true);
    write_summary_parquet(tmp.path(), d_no_buckets_meta, "005930", &[sample_row("005930", 543)], 64, Some("1"), false);
    write_summary_parquet(tmp.path(), d_v2, "005930", &[sample_row("005930", 544)], 64, Some("2"), true);

    let loaded = load_closed_summaries(ClosedSummaryRequest {
        store: &store,
        paths: &paths,
        stock,
        closed_dates: &[d_64, d_8, d_16, d_no_buckets_meta, d_v2],
        non_closed_days: 0,
        columns: SummaryColumns::Ticks,
        max_raw_days: 31,
    })
    .await
    .unwrap();

    assert!(loaded.ran_duckdb_query);
    for d in [d_64, d_8, d_16] {
        match loaded.days.get(&d).unwrap() {
            DaySummary::Ready(b) => {
                assert!(b.has_symbol_rows, "{d:?}");
                assert_eq!(b.ticks.len(), 1, "{d:?}");
            }
            DaySummary::NoSummary => panic!("{d:?} should load with dynamic buckets"),
        }
    }
    assert!(matches!(loaded.days.get(&d_no_buckets_meta).unwrap(), DaySummary::NoSummary));
    assert!(matches!(loaded.days.get(&d_v2).unwrap(), DaySummary::NoSummary));

    let latest = latest_summary_day(&store, &paths, stock, date(25), SummaryColumns::Ticks).await.unwrap();
    assert_eq!(latest, Some(d_16));
}

#[tokio::test]
async fn summary_store_isolates_corrupt_and_schema_mismatched_files_to_raw_fallback() {
    let tmp = tempfile::tempdir().unwrap();
    let store = CollectedStore::new();
    let paths = CollectorPaths::shared_only(tmp.path().to_path_buf());
    let stock = StockCode::parse("005930").unwrap();
    let d_ok = date(20);
    let d_corrupt = date(21);
    let d_bad_schema = date(22);

    write_summary_parquet(tmp.path(), d_ok, "005930", &[sample_row("005930", 540)], DEFAULT_BUCKETS, Some("1"), true);

    let corrupt_path = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(d_corrupt), "005930", DEFAULT_BUCKETS);
    std::fs::create_dir_all(corrupt_path.parent().unwrap()).unwrap();
    std::fs::write(&corrupt_path, b"not a parquet file").unwrap();

    let bad_schema_path = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(d_bad_schema), "005930", DEFAULT_BUCKETS);
    std::fs::create_dir_all(bad_schema_path.parent().unwrap()).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    let escaped = bad_schema_path.to_str().unwrap().replace('\'', "''");
    conn.execute_batch(&format!(
        "SET threads = 1; COPY (SELECT '005930' AS {COL_SYMBOL}, 540::INTEGER AS {COL_MINUTE}) TO '{escaped}' \
         (FORMAT PARQUET, KV_METADATA {{ '{METADATA_FORMAT_VERSION}': '1', '{METADATA_BUCKETS}': '{DEFAULT_BUCKETS}' }});"
    ))
    .unwrap();

    let loaded = load_closed_summaries(ClosedSummaryRequest {
        store: &store,
        paths: &paths,
        stock,
        closed_dates: &[d_ok, d_corrupt, d_bad_schema],
        non_closed_days: 0,
        columns: SummaryColumns::Ticks,
        max_raw_days: 31,
    })
    .await
    .unwrap();

    match loaded.days.get(&d_ok).unwrap() {
        DaySummary::Ready(b) => assert_eq!(b.ticks.len(), 1),
        DaySummary::NoSummary => panic!("healthy day should remain Ready"),
    }
    assert!(matches!(loaded.days.get(&d_corrupt).unwrap(), DaySummary::NoSummary));
    assert!(matches!(loaded.days.get(&d_bad_schema).unwrap(), DaySummary::NoSummary));
}

#[tokio::test]
async fn aborting_summary_request_keeps_store_permit_held_until_blocking_query_finishes() {
    let tmp = tempfile::tempdir().unwrap();
    let store = CollectedStore::new();
    let paths = CollectorPaths::shared_only(tmp.path().to_path_buf());
    let stock = StockCode::parse("005930").unwrap();
    let d1 = date(20);
    write_summary_parquet(tmp.path(), d1, "005930", &[sample_row("005930", 540)], DEFAULT_BUCKETS, Some("1"), true);

    let held_other_permit = store.acquire_permit().await.unwrap();
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let entered_hook = Arc::clone(&entered);
    let release_hook = Arc::clone(&release);

    let store_task = Arc::clone(&store);
    let paths_task = paths.clone();
    let handle = tokio::spawn(async move {
        let _ = load_closed_summaries_with_hook(
            ClosedSummaryRequest {
                store: &store_task,
                paths: &paths_task,
                stock,
                closed_dates: &[d1],
                non_closed_days: 0,
                columns: SummaryColumns::Ticks,
                max_raw_days: 31,
            },
            Box::new(move || {
                entered_hook.wait();
                release_hook.wait();
            }),
        )
        .await;
    });

    tokio::task::spawn_blocking(move || entered.wait()).await.unwrap();
    handle.abort();
    let _ = handle.await;

    assert!(
        tokio::time::timeout(Duration::from_millis(50), store.acquire_permit()).await.is_err(),
        "permit must remain held while blocking DuckDB task is still running after abort"
    );

    tokio::task::spawn_blocking(move || release.wait()).await.unwrap();
    let reacquired = tokio::time::timeout(Duration::from_secs(2), store.acquire_permit())
        .await
        .expect("permit should be released once blocking task finishes")
        .unwrap();
    drop(reacquired);
    drop(held_other_permit);
}

#[tokio::test]
async fn summary_store_counts_non_closed_days_against_raw_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let store = CollectedStore::new();
    let paths = CollectorPaths::shared_only(tmp.path().to_path_buf());
    let stock = StockCode::parse("005930").unwrap();

    let err = load_closed_summaries(ClosedSummaryRequest {
        store: &store,
        paths: &paths,
        stock,
        closed_dates: &[],
        non_closed_days: 11,
        columns: SummaryColumns::Ticks,
        max_raw_days: 10,
    })
    .await
    .err()
    .unwrap();
    assert!(matches!(err, SummaryLoadError::RawLimitExceeded));
}

#[tokio::test]
async fn multi_day_http_requests_run_single_summary_batch_query() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let end_day = date(23);
    for offset in 0..10 {
        let day = end_day.add_days(-offset);
        let bounds = DayBounds::from_date(day);
        let mut folder = StockMinuteFolder::new();
        let idx = bounds.minute_from_hhmmss(TimeOfDay::hms(9, 0, 5).unwrap());
        folder.add_tick(idx, 100_000, 1_500, Some(TradeSide::Buy));
        folder.set_program(idx, 300, 30, 45, 15);
        folder.add_broker(idx, Some(500), 250);
        write_summary_parquet(&shared_dir, day, "005930", &folder.into_rows("005930"), DEFAULT_BUCKETS, Some("1"), true);
    }

    let host = test_collected_reads(kst(date(24), 10, 0, 0), CollectorPaths::shared_only(shared_dir));
    let cache = Arc::new(MicroSeriesCache::new());
    let app = routes_with_cache::<CollectedReads>(Arc::clone(&cache)).with_state(host);

    let from = kst(end_day.add_days(-9), 0, 0, 0).unix();
    let to = kst(end_day, 23, 59, 59).unix();
    for (expected, endpoint) in [
        (1u64, "tick-cvd"),
        (2, "tape-velocity"),
        (3, "foreign-broker-series"),
        (4, "program-series"),
    ] {
        let path = format!("/api/symbols/005930/{endpoint}?period=1m&from={from}&to={to}");
        let response = app.clone().oneshot(Request::get(&path).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status().as_u16(), 200, "{endpoint}");
        let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["state"], "ready", "{endpoint}");
        assert_eq!(body["points"].as_array().unwrap().len(), 10, "{endpoint}");
        assert_eq!(cache.summary_query_count(), expected, "{endpoint}");
    }
}

#[tokio::test]
#[ignore]
async fn bench_250_days_single_stock_1m_summary_read() {
    let tmp = tempfile::tempdir().unwrap();
    let store = CollectedStore::new();
    let paths = CollectorPaths::shared_only(tmp.path().to_path_buf());
    let stock = StockCode::parse("005930").unwrap();
    let start = KstDate::new(2026, 1, 1).unwrap();
    let dates: Vec<KstDate> = (0..250).map(|offset| start.add_days(offset)).collect();

    let template_rows: Vec<MicroMinuteRow> = (540..930).map(|minute| sample_row("005930", minute)).collect();
    let first_date = dates[0];
    write_summary_parquet(tmp.path(), first_date, "005930", &template_rows, DEFAULT_BUCKETS, Some("1"), true);
    let first_path = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(first_date), "005930", DEFAULT_BUCKETS);
    for &day in &dates[1..] {
        let dest = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(day), "005930", DEFAULT_BUCKETS);
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::copy(&first_path, &dest).unwrap();
    }

    let mut runs_ms = Vec::with_capacity(5);
    let mut total_minutes = 0usize;
    for _ in 0..5 {
        let started = Instant::now();
        let loaded = load_closed_summaries(ClosedSummaryRequest {
            store: &store,
            paths: &paths,
            stock,
            closed_dates: &dates,
            non_closed_days: 0,
            columns: SummaryColumns::Ticks,
            max_raw_days: 31,
        })
        .await
        .unwrap();
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert!(loaded.ran_duckdb_query);
        total_minutes = loaded
            .days
            .values()
            .map(|day| match day {
                DaySummary::Ready(buckets) => buckets.ticks.len(),
                DaySummary::NoSummary => 0,
            })
            .sum();
        runs_ms.push(elapsed_ms);
    }
    runs_ms.sort_by(|a, b| a.total_cmp(b));
    let median_ms = runs_ms[runs_ms.len() / 2];
    println!(
        "250-day 1m summary read (5 runs): min={:.1} ms median={:.1} ms max={:.1} ms ({total_minutes} minute buckets, 1 query)",
        runs_ms[0],
        median_ms,
        runs_ms[runs_ms.len() - 1]
    );
    assert_eq!(total_minutes, 250 * 390);
    assert!(median_ms <= 500.0, "250일 1분 읽기 중앙값이 500ms를 넘었습니다: {median_ms:.1}ms");
}

fn bucket_table_sql() -> String {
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
    format!("SET threads = 1; CREATE TABLE rows ({cols});")
}

fn write_bucket_rows_on(conn: &Connection, shared_dir: &Path, day: KstDate, bucket: usize, rows: &[MicroMinuteRow], buckets: usize) {
    let date_str = format_yyyymmdd(day);
    let bucket_path = micro_minutes::bucket_path(shared_dir, &date_str, bucket);
    std::fs::create_dir_all(bucket_path.parent().unwrap()).unwrap();
    conn.execute_batch("DELETE FROM rows;").unwrap();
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
            .append_row(params![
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
    let escaped = bucket_path.to_str().unwrap().replace('\'', "''");
    conn.execute_batch(&format!(
        "COPY (SELECT * FROM rows ORDER BY {COL_SYMBOL}, {COL_MINUTE}) TO '{escaped}' \
         (FORMAT PARQUET, COMPRESSION ZSTD, KV_METADATA {{ '{METADATA_FORMAT_VERSION}': '1', '{METADATA_BUCKETS}': '{buckets}' }});"
    ))
    .unwrap();
}

fn write_bucket_rows(shared_dir: &Path, day: KstDate, bucket: usize, rows: &[MicroMinuteRow], buckets: usize) {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&bucket_table_sql()).unwrap();
    write_bucket_rows_on(&conn, shared_dir, day, bucket, rows, buckets);
}

#[tokio::test]
async fn watch_micro_batches_all_stocks_in_single_summary_load_and_caches_warm_requests() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let latest_day = date(23);
    let older_day = latest_day.add_days(-15);

    let symbols: Vec<String> = (0..40).map(|i| format!("{:06}", 100_000 + i)).collect();
    let mut latest_by_bucket: std::collections::BTreeMap<usize, Vec<MicroMinuteRow>> = std::collections::BTreeMap::new();
    let mut older_by_bucket: std::collections::BTreeMap<usize, Vec<MicroMinuteRow>> = std::collections::BTreeMap::new();
    for (idx, code) in symbols.iter().enumerate() {
        let bucket = micro_minutes::bucket_of(code, DEFAULT_BUCKETS);
        let row = sample_row(code, 540);
        if idx < 30 {
            latest_by_bucket.entry(bucket).or_default().push(row);
        } else {
            older_by_bucket.entry(bucket).or_default().push(row);
        }
    }
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&bucket_table_sql()).unwrap();
    for (bucket, rows) in latest_by_bucket {
        write_bucket_rows_on(&conn, &shared_dir, latest_day, bucket, &rows, DEFAULT_BUCKETS);
    }
    for (bucket, rows) in older_by_bucket {
        write_bucket_rows_on(&conn, &shared_dir, older_day, bucket, &rows, DEFAULT_BUCKETS);
    }

    let host = test_collected_reads(kst(date(24), 10, 0, 0), CollectorPaths::shared_only(shared_dir));
    let cache = Arc::new(MicroSeriesCache::new());
    let app = routes_with_cache::<CollectedReads>(Arc::clone(&cache)).with_state(host);

    let query = format!("/api/watch/micro?symbols={}", symbols.join(","));
    let res1 = app.clone().oneshot(Request::get(&query).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res1.status().as_u16(), 200);
    let body1: Value = serde_json::from_slice(&res1.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body1["state"], "ready");
    assert_eq!(body1["rows"].as_array().unwrap().len(), 40);
    assert_eq!(cache.summary_query_count(), 1);

    let res2 = app.clone().oneshot(Request::get(&query).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res2.status().as_u16(), 200);
    let body2: Value = serde_json::from_slice(&res2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body2, body1);
    assert_eq!(cache.summary_query_count(), 1);
}

#[tokio::test]
#[ignore]
async fn bench_watch_micro_200_stocks_250_days() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let latest_day = KstDate::new(2026, 11, 23).unwrap();
    let old_active_day = latest_day.add_days(-70);

    let symbols: Vec<String> = (0..200).map(|i| format!("{:06}", 100_000 + i)).collect();
    let mut latest_by_bucket: std::collections::BTreeMap<usize, Vec<MicroMinuteRow>> = std::collections::BTreeMap::new();
    let mut old_by_bucket: std::collections::BTreeMap<usize, Vec<MicroMinuteRow>> = std::collections::BTreeMap::new();
    for (idx, code) in symbols.iter().enumerate() {
        let bucket = micro_minutes::bucket_of(code, DEFAULT_BUCKETS);
        if idx < 150 {
            latest_by_bucket.entry(bucket).or_default().push(sample_row(code, 540));
        } else {
            old_by_bucket.entry(bucket).or_default().push(sample_row(code, 540));
        }
    }
    let filler_bucket = micro_minutes::bucket_of("999999", DEFAULT_BUCKETS);
    let filler_row = sample_row("999999", 540);
    let filler_day = latest_day.add_days(-1);
    write_bucket_rows(&shared_dir, filler_day, filler_bucket, &[filler_row], DEFAULT_BUCKETS);
    let filler_src = micro_minutes::bucket_path(&shared_dir, &format_yyyymmdd(filler_day), filler_bucket);

    for offset in 0..250 {
        let day = latest_day.add_days(-offset);
        if day == latest_day {
            for (&bucket, rows) in &latest_by_bucket {
                write_bucket_rows(&shared_dir, day, bucket, rows, DEFAULT_BUCKETS);
            }
        } else if day == old_active_day {
            for (&bucket, rows) in &old_by_bucket {
                write_bucket_rows(&shared_dir, day, bucket, rows, DEFAULT_BUCKETS);
            }
        } else if day != filler_day {
            let dest = micro_minutes::bucket_path(&shared_dir, &format_yyyymmdd(day), filler_bucket);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(&filler_src, &dest).unwrap();
        }
    }

    let host = test_collected_reads(kst(latest_day.add_days(1), 10, 0, 0), CollectorPaths::shared_only(shared_dir));
    let cache = MicroSeriesCache::new();
    let stock_codes: Vec<StockCode> = symbols.iter().map(|s| StockCode::parse(s).unwrap()).collect();

    let started_cold = Instant::now();
    let cold_map = cache
        .load_watch_summaries(host.as_ref(), &host.collector_paths(), &stock_codes, latest_day.add_days(1))
        .await
        .unwrap();
    let cold_ms = started_cold.elapsed().as_secs_f64() * 1000.0;
    let found_count = cold_map.values().filter(|v| v.is_some()).count();

    let started_warm = Instant::now();
    let warm_map = cache
        .load_watch_summaries(host.as_ref(), &host.collector_paths(), &stock_codes, latest_day.add_days(1))
        .await
        .unwrap();
    let warm_ms = started_warm.elapsed().as_secs_f64() * 1000.0;

    println!(
        "watch_micro 200 stocks x 250 days (50 active 70d ago): cold={cold_ms:.1} ms, warm={warm_ms:.1} ms, queries={}, found={found_count}/200",
        cache.summary_query_count()
    );
    assert_eq!(found_count, 200);
    assert_eq!(warm_map.len(), 200);
    assert_eq!(cache.summary_query_count(), 1);
    assert!(cold_ms <= 1_000.0, "200종목 250일 cold 읽기가 1초를 넘었습니다: {cold_ms:.1}ms");
    assert!(warm_ms <= 50.0, "200종목 250일 warm 읽기가 50ms를 넘었습니다: {warm_ms:.1}ms");
}

#[test]
fn day_lru_touching_oldest_entry_protects_it_from_eviction() {
    let mut lru: DayLru<u32> = DayLru::new();
    for idx in 0..CACHE_CAPACITY {
        lru.insert((format!("{idx:06}"), "20261123".to_owned()), format!("c{idx}"), Arc::new(vec![idx as u32]));
    }
    let oldest = ("000000".to_owned(), "20261123".to_owned());
    let second = ("000001".to_owned(), "20261123".to_owned());
    assert!(lru.get(&oldest).is_some());
    lru.insert(("999999".to_owned(), "20261123".to_owned()), "c_new".to_owned(), Arc::new(vec![999]));
    assert!(lru.get(&oldest).is_some(), "recently accessed oldest key must stay in LRU");
    assert!(lru.get(&second).is_none(), "least recently used key must be evicted");
}

#[tokio::test]
async fn read_candidate_files_aborts_per_file_fallback_immediately_past_max_raw_days() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let end_day = KstDate::new(2026, 11, 23).unwrap();
    let mut closed_dates = Vec::new();
    let mut template: Option<std::path::PathBuf> = None;
    for offset in 0..40 {
        let day = end_day.add_days(-offset);
        let date_str = format_yyyymmdd(day);
        let path = micro_minutes::symbol_bucket_path(&shared_dir, &date_str, "005930", DEFAULT_BUCKETS);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        if let Some(src) = &template {
            std::fs::copy(src, &path).unwrap();
        } else {
            let conn = duckdb::Connection::open_in_memory().unwrap();
            let escaped = path.to_string_lossy().replace('\'', "''");
            conn.execute_batch(&format!(
                "SET threads = 1; \
                 COPY (SELECT '005930'::VARCHAR AS symbol, 540::INTEGER AS minute) TO '{escaped}' \
                 (FORMAT PARQUET, KV_METADATA {{ 'vally.format_version': '1', 'vally.buckets': '{DEFAULT_BUCKETS}' }});"
            ))
            .unwrap();
            template = Some(path);
        }
        closed_dates.push(day);
    }

    let store = Arc::new(crate::collected_store::CollectedStore::new());
    let paths = CollectorPaths::shared_only(shared_dir);
    let probes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let max_raw_days = 10i64;
    let err = summary_store::load_closed_summaries_counting_fallback(
        ClosedSummaryRequest {
            store: &store,
            paths: &paths,
            stock: StockCode::parse("005930").unwrap(),
            closed_dates: &closed_dates,
            non_closed_days: 0,
            columns: SummaryColumns::Ticks,
            max_raw_days,
        },
        Arc::clone(&probes),
    )
    .await;
    assert!(matches!(err, Err(SummaryLoadError::RawLimitExceeded)));
    assert_eq!(
        probes.load(std::sync::atomic::Ordering::Relaxed),
        (max_raw_days as usize) + 1,
        "per-file fallback must abort as soon as raw_days exceeds max_raw_days instead of scanning all 40 files"
    );
}

#[test]
fn m120_and_m240_align_to_kst_midnight_across_all_micro_series_aggregators() {
    let day = date(23);
    let kst_unix = |hh: u32, mm: u32| KstTime::from_kst_civil(day, TimeOfDay::hms(hh, mm, 0).unwrap()).unix();
    let ticks = vec![
        tick(8, 30, 0, 100_000, 1_000),
        tick(9, 30, 0, 100_000, 1_000),
        tick(10, 30, 0, 100_000, 1_000),
        tick(11, 30, 0, 100_000, 1_000),
        tick(12, 30, 0, 100_000, 1_000),
        tick(14, 30, 0, 100_000, 1_000),
        tick(16, 30, 0, 100_000, 1_000),
        tick(18, 30, 0, 100_000, 1_000),
        tick(19, 59, 0, 100_000, 1_000),
    ];
    let rows = vec![
        program(8, 30, 0, 10, 100, 15, 5),
        program(9, 30, 0, 20, 200, 25, 5),
        program(10, 30, 0, 30, 300, 35, 5),
        program(12, 30, 0, 40, 400, 45, 5),
        program(14, 30, 0, 50, 500, 55, 5),
        program(16, 30, 0, 60, 600, 65, 5),
        program(18, 30, 0, 70, 700, 75, 5),
    ];
    let snap = |hh: u32, mm: u32, est: i64| api::FeedBrokers {
        t: UnixSeconds(kst_unix(hh, mm)),
        buys: vec![api::FeedBroker { code: "044".into(), name: "모간스탠리".into(), qty: est as u64, qty_change: 0 }],
        sells: Vec::new(),
        foreign_est_net_qty: Some(est),
        foreign_est_net_change: None,
    };
    let brokers = vec![
        snap(8, 30, 100),
        snap(9, 30, 200),
        snap(10, 30, 300),
        snap(12, 30, 400),
        snap(14, 30, 500),
        snap(16, 30, 600),
        snap(18, 30, 700),
    ];

    let expected_120 = vec![
        kst_unix(8, 0),
        kst_unix(10, 0),
        kst_unix(12, 0),
        kst_unix(14, 0),
        kst_unix(16, 0),
        kst_unix(18, 0),
    ];
    let expected_240 = vec![kst_unix(8, 0), kst_unix(12, 0), kst_unix(16, 0)];

    let cvd_120 = aggregate_tick_cvd_day(day, &ticks, Period::M120, None, None);
    assert_eq!(cvd_120.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_120);
    assert!((cvd_120[0].whale_net_million_won - 200.0).abs() < 1e-9);
    assert!((cvd_120[1].whale_net_million_won - 400.0).abs() < 1e-9);

    let cvd_240 = aggregate_tick_cvd_day(day, &ticks, Period::M240, None, None);
    assert_eq!(cvd_240.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_240);
    assert!((cvd_240[0].whale_net_million_won - 400.0).abs() < 1e-9);
    assert!((cvd_240[1].whale_net_million_won - 600.0).abs() < 1e-9);
    assert!((cvd_240[2].whale_net_million_won - 900.0).abs() < 1e-9);

    let prog_120 = aggregate_program_day(day, &rows, &ticks, Period::M120, None, None);
    assert_eq!(prog_120.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_120);
    assert!((prog_120[0].net_buy_amount_million_won - 20.0).abs() < 1e-9);
    let prog_240 = aggregate_program_day(day, &rows, &ticks, Period::M240, None, None);
    assert_eq!(prog_240.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_240);
    assert!((prog_240[0].net_buy_amount_million_won - 30.0).abs() < 1e-9);

    let broker_120 = aggregate_foreign_broker_day(day, &brokers, Period::M120, None, None);
    assert_eq!(broker_120.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_120);
    assert_eq!(broker_120[0].foreign_est_net_qty, Some(200));
    let broker_240 = aggregate_foreign_broker_day(day, &brokers, Period::M240, None, None);
    assert_eq!(broker_240.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_240);
    assert_eq!(broker_240[0].foreign_est_net_qty, Some(300));

    let tick_minutes = bucket_ticks_by_minute(day, &ticks);
    let vel_120 = rollup_tape_velocity_day(&tick_minutes, Period::M120, Some(kst_unix(9, 30)), None);
    assert_eq!(vel_120.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_120);
    let vel_240 = rollup_tape_velocity_day(&tick_minutes, Period::M240, Some(kst_unix(11, 30)), None);
    assert_eq!(vel_240.iter().map(|p| p.t.0).collect::<Vec<_>>(), expected_240);
}
