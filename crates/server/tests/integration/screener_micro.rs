use crate::common;

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::Path;
use std::time::Duration;

use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use duckdb::{Config, Connection};
use serde_json::{Value, json};
use market_time::Clock;
use server::shared_data::{
    Broker, DataKind, Header, MICRO_LIVE_FORMAT_VERSION, MicroLiveRow, MicroLiveSnapshot, SharedData, SnapshotBody, SnapshotRow, SourceKey, daily_micro_dir, daily_micro_path, data_path,
    write_micro_live, write_snapshot_at,
};

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(day: KstDate, hhmm: &str) -> String {
    format!("{}{hhmm}00", day.yyyymmdd())
}

fn open_days(from: KstDate, through: KstDate) -> Vec<KstDate> {
    std::iter::successors(Some(from), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect()
}

fn bar(day: KstDate, price: u64, volume: u64) -> KrxBar {
    KrxBar { day, open: price, high: price, low: price, close: price, volume, traded_million_won: price * volume / 1_000_000, base: price, adjustment_rate: None }
}

fn stock(code: &str, bars: Vec<KrxBar>) -> KrxStock {
    KrxStock {
        code: code.into(),
        name: format!("가상{code}"),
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

struct MicroRow<'a> {
    symbol: &'a str,
    whale_net_won: i64,
    program_net_won: i64,
    vi_count: i32,
}

fn write_micro_parquet(shared_dir: &Path, date: u32, rows: &[MicroRow<'_>]) {
    let path = daily_micro_path(shared_dir, date);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let config = Config::default().enable_autoload_extension(false).unwrap();
    let conn = Connection::open_in_memory_with_flags(config).unwrap();
    conn.execute_batch(
        "CREATE TABLE tmp_micro (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);",
    )
    .unwrap();
    let mut appender = conn.appender("tmp_micro").unwrap();
    for row in rows {
        appender
            .append_row(duckdb::params![date as i32, row.symbol, row.whale_net_won, row.program_net_won, 1_000i32, 0i64, 0i32, row.vi_count, 0i32])
            .unwrap();
    }
    appender.flush().unwrap();
    drop(appender);
    let escaped = path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("COPY tmp_micro TO '{escaped}' (FORMAT PARQUET);")).unwrap();
}

struct Api {
    client: reqwest::Client,
    base: String,
}

impl Api {
    async fn of(server: &Server) -> Api {
        Api { client: common::http_client(), base: format!("http://{}", server.addr().await) }
    }

    async fn status(&self) -> Value {
        self.client.get(format!("{}/api/screener/status", self.base)).send().await.unwrap().json().await.unwrap()
    }

    async fn start_update(&self) {
        let resp = self
            .client
            .post(format!("{}/api/screener/update", self.base))
            .json(&json!({"full": false}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 200);
    }

    async fn wait_until_idle(&self) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let status = self.status().await;
            if status["update"].is_null() && status["lastDay"].is_string() {
                return;
            }
            assert!(tokio::time::Instant::now() < deadline, "업데이트가 끝나지 않았습니다: {status}");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    async fn run(&self, conditions: Vec<Value>) -> Value {
        let screen = json!({"id": "S-micro", "name": "미시 조건식", "markets": [], "exclude": [], "conditions": conditions});
        let resp = self
            .client
            .post(format!("{}/api/screener/run", self.base))
            .json(&screen)
            .send()
            .await
            .unwrap();
        let status = resp.status();
        let body: Value = resp.json().await.unwrap();
        assert_eq!(status, 200, "실행 실패: {body}");
        body
    }
}

#[tokio::test]
async fn screener_ingests_daily_micro_and_evaluates_program_whale_vi_and_new_high_together() {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 6));
    let today = *days.last().unwrap();
    let alpha_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 10_000 + i as u64 * 100, 10_000)).collect();
    let beta_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 20_000 - i as u64 * 100, 10_000)).collect();
    let gamma_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 15_000 + i as u64 * 100, 10_000)).collect();

    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days,
        stocks: vec![stock("100010", alpha_bars), stock("100020", beta_bars), stock("100030", gamma_bars)],
    });

    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    let shared = hoga.join("shared");
    fs::create_dir_all(&hoga).unwrap();

    let clock_start = at(today, "2030");
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&clock_start)),
            ("VALLY_HOGA_DATA_DIR", hoga.as_os_str()),
        ],
    );
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;

    let empty_fallback = api
        .run(vec![json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(empty_fallback["rows"].as_array().unwrap().len(), 0);

    write_micro_parquet(
        &shared,
        20_261_104,
        &[
            MicroRow { symbol: "100010", whale_net_won: 300_000_000, program_net_won: 400_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 900_000_000, program_net_won: 800_000_000, vi_count: 2 },
            MicroRow { symbol: "100030", whale_net_won: -200_000_000, program_net_won: 100_000_000, vi_count: 0 },
        ],
    );
    write_micro_parquet(
        &shared,
        20_261_105,
        &[
            MicroRow { symbol: "100010", whale_net_won: 500_000_000, program_net_won: 600_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 200_000_000, program_net_won: 500_000_000, vi_count: 0 },
            MicroRow { symbol: "100030", whale_net_won: 100_000_000, program_net_won: -50_000_000, vi_count: 1 },
        ],
    );
    write_micro_parquet(
        &shared,
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 400_000_000, program_net_won: 700_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 100_000_000, program_net_won: 300_000_000, vi_count: 0 },
            MicroRow { symbol: "100030", whale_net_won: 50_000_000, program_net_won: 50_000_000, vi_count: 0 },
        ],
    );

    let two_day_prog = api
        .run(vec![json!({"kind": "program_net_buy", "days": 2, "minMillionWon": 1_000.0, "maxMillionWon": null})])
        .await;
    let rows = two_day_prog["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["symbol"], json!("100010"));
    assert_eq!(rows[0]["programNetMillionWon"], json!(1_300));
    assert_eq!(rows[0]["whaleNetMillionWon"], json!(400));
    assert_eq!(rows[0]["viCount"], json!(1));

    let three_day_prog = api
        .run(vec![json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 1_500.0, "maxMillionWon": null})])
        .await;
    let symbols: Vec<&str> = three_day_prog["rows"].as_array().unwrap().iter().map(|r| r["symbol"].as_str().unwrap()).collect();
    assert_eq!(symbols, vec!["100010", "100020"]);

    let combined = api
        .run(vec![
            json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 5}),
            json!({"kind": "program_net_buy", "days": 3, "minMillionWon": 1_500.0, "maxMillionWon": null}),
            json!({"kind": "whale_net_buy", "days": 3, "minMillionWon": 1_000.0, "maxMillionWon": null}),
            json!({"kind": "vi_triggered", "days": 3, "minCount": 3}),
        ])
        .await;
    let combined_rows = combined["rows"].as_array().unwrap();
    assert_eq!(combined_rows.len(), 1);
    assert_eq!(combined_rows[0]["symbol"], json!("100010"));
    assert_eq!(combined_rows[0]["programNetMillionWon"], json!(1_700));
    assert_eq!(combined_rows[0]["whaleNetMillionWon"], json!(1_200));
    assert_eq!(combined_rows[0]["viCount"], json!(3));

    let plain_high = api
        .run(vec![json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 5})])
        .await;
    let plain_rows = plain_high["rows"].as_array().unwrap();
    assert_eq!(plain_rows.len(), 2);
    assert_eq!(plain_rows[0]["symbol"], json!("100010"));
    assert_eq!(plain_rows[0]["programNetMillionWon"], json!(700));
    assert_eq!(plain_rows[0]["whaleNetMillionWon"], json!(400));
    assert_eq!(plain_rows[0]["viCount"], json!(1));
    assert_eq!(plain_rows[1]["symbol"], json!("100030"));
    assert_eq!(plain_rows[1]["programNetMillionWon"], json!(50));
    assert_eq!(plain_rows[1]["whaleNetMillionWon"], json!(50));
    assert_eq!(plain_rows[1]["viCount"], json!(0));

    write_micro_parquet(
        &shared,
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 400_000_000, program_net_won: 700_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 100_000_000, program_net_won: 300_000_000, vi_count: 0 },
            MicroRow { symbol: "100030", whale_net_won: 2_000_000_000, program_net_won: 2_500_000_000, vi_count: 4 },
        ],
    );
    let refreshed = api
        .run(vec![
            json!({"kind": "whale_net_buy", "days": 1, "minMillionWon": 1_500.0, "maxMillionWon": null}),
            json!({"kind": "vi_triggered", "days": 1, "minCount": 4}),
        ])
        .await;
    let refreshed_rows = refreshed["rows"].as_array().unwrap();
    assert_eq!(refreshed_rows.len(), 1);
    assert_eq!(refreshed_rows[0]["symbol"], json!("100030"));
    assert_eq!(refreshed_rows[0]["whaleNetMillionWon"], json!(2_000));
    assert_eq!(refreshed_rows[0]["viCount"], json!(4));

    server.stop().await;
}

async fn spawn_ready_micro_server() -> (tempfile::TempDir, std::path::PathBuf, Server, Api) {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 6));
    let today = *days.last().unwrap();
    let alpha_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 10_000 + i as u64 * 100, 10_000)).collect();
    let beta_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 20_000 + i as u64 * 100, 10_000)).collect();

    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days,
        stocks: vec![stock("100010", alpha_bars), stock("100020", beta_bars)],
    });

    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    let shared = hoga.join("shared");
    fs::create_dir_all(&hoga).unwrap();

    let clock_start = at(today, "2030");
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&clock_start)),
            ("VALLY_HOGA_DATA_DIR", hoga.as_os_str()),
        ],
    );
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;
    (dir, shared, server, api)
}

#[tokio::test]
async fn micro_windows_anchor_to_market_trading_days_and_ignore_stale_or_gapped_rows() {
    let (_dir, shared, server, api) = spawn_ready_micro_server().await;

    write_micro_parquet(
        &shared,
        20_261_102,
        &[MicroRow { symbol: "100010", whale_net_won: 900_000_000, program_net_won: 900_000_000, vi_count: 5 }],
    );

    let stale_one_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(stale_one_day["rows"].as_array().unwrap().len(), 0);

    let stale_three_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 3, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(stale_three_day["rows"].as_array().unwrap().len(), 0);

    let stale_five_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(stale_five_day["rows"].as_array().unwrap().len(), 1);
    assert_eq!(stale_five_day["rows"][0]["symbol"], json!("100010"));

    write_micro_parquet(
        &shared,
        20_261_104,
        &[
            MicroRow { symbol: "100010", whale_net_won: 900_000_000, program_net_won: 900_000_000, vi_count: 3 },
            MicroRow { symbol: "100020", whale_net_won: 100_000_000, program_net_won: 100_000_000, vi_count: 1 },
        ],
    );
    write_micro_parquet(
        &shared,
        20_261_105,
        &[MicroRow { symbol: "100020", whale_net_won: 400_000_000, program_net_won: 400_000_000, vi_count: 1 }],
    );
    write_micro_parquet(
        &shared,
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 200_000_000, program_net_won: 200_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 300_000_000, program_net_won: 300_000_000, vi_count: 1 },
        ],
    );

    let gapped_two_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 2, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    let rows = gapped_two_day["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["symbol"], json!("100010"));
    assert_eq!(rows[0]["programNetMillionWon"], json!(200));
    assert_eq!(rows[1]["symbol"], json!("100020"));
    assert_eq!(rows[1]["programNetMillionWon"], json!(700));

    let gapped_threshold = api
        .run(vec![json!({"kind": "program_net_buy", "days": 2, "minMillionWon": 500.0, "maxMillionWon": null})])
        .await;
    let high_rows = gapped_threshold["rows"].as_array().unwrap();
    assert_eq!(high_rows.len(), 1);
    assert_eq!(high_rows[0]["symbol"], json!("100020"));

    server.stop().await;
}

#[tokio::test]
async fn deleting_daily_micro_files_or_directory_removes_stale_rows() {
    let (_dir, shared, server, api) = spawn_ready_micro_server().await;

    write_micro_parquet(
        &shared,
        20_261_105,
        &[MicroRow { symbol: "100010", whale_net_won: 300_000_000, program_net_won: 400_000_000, vi_count: 1 }],
    );
    write_micro_parquet(
        &shared,
        20_261_106,
        &[MicroRow { symbol: "100010", whale_net_won: 500_000_000, program_net_won: 600_000_000, vi_count: 2 }],
    );

    let initial = api
        .run(vec![json!({"kind": "program_net_buy", "days": 2, "minMillionWon": 900.0, "maxMillionWon": null})])
        .await;
    assert_eq!(initial["rows"].as_array().unwrap().len(), 1);

    fs::remove_file(daily_micro_path(&shared, 20_261_106)).unwrap();
    let after_one_delete = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(after_one_delete["rows"].as_array().unwrap().len(), 0);

    let after_one_delete_two_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 2, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(after_one_delete_two_day["rows"].as_array().unwrap().len(), 1);
    assert_eq!(after_one_delete_two_day["rows"][0]["programNetMillionWon"], json!(400));

    fs::remove_file(daily_micro_path(&shared, 20_261_105)).unwrap();
    let after_empty_dir = api
        .run(vec![json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(after_empty_dir["rows"].as_array().unwrap().len(), 0);

    write_micro_parquet(
        &shared,
        20_261_106,
        &[MicroRow { symbol: "100020", whale_net_won: 500_000_000, program_net_won: 700_000_000, vi_count: 1 }],
    );
    let repopulated = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 500.0, "maxMillionWon": null})])
        .await;
    assert_eq!(repopulated["rows"].as_array().unwrap().len(), 1);
    assert_eq!(repopulated["rows"][0]["symbol"], json!("100020"));

    fs::remove_dir_all(daily_micro_dir(&shared)).unwrap();
    let after_dir_removed = api
        .run(vec![json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(after_dir_removed["rows"].as_array().unwrap().len(), 0);

    server.stop().await;
}

#[tokio::test]
async fn corrupt_daily_micro_parquet_is_skipped_without_failing_healthy_dates() {
    let (_dir, shared, server, api) = spawn_ready_micro_server().await;

    write_micro_parquet(
        &shared,
        20_261_104,
        &[MicroRow { symbol: "100010", whale_net_won: 200_000_000, program_net_won: 300_000_000, vi_count: 1 }],
    );
    write_micro_parquet(
        &shared,
        20_261_105,
        &[MicroRow { symbol: "100010", whale_net_won: 300_000_000, program_net_won: 500_000_000, vi_count: 2 }],
    );
    let corrupt_path = daily_micro_path(&shared, 20_261_106);
    fs::write(&corrupt_path, b"not a valid parquet file").unwrap();

    let with_corrupt = api
        .run(vec![json!({"kind": "program_net_buy", "days": 3, "minMillionWon": 700.0, "maxMillionWon": null})])
        .await;
    let rows = with_corrupt["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["symbol"], json!("100010"));
    assert_eq!(rows[0]["programNetMillionWon"], json!(800));

    write_micro_parquet(
        &shared,
        20_261_106,
        &[MicroRow { symbol: "100020", whale_net_won: 900_000_000, program_net_won: 1_100_000_000, vi_count: 3 }],
    );
    let after_repair = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 1_000.0, "maxMillionWon": null})])
        .await;
    let repaired_rows = after_repair["rows"].as_array().unwrap();
    assert_eq!(repaired_rows.len(), 1);
    assert_eq!(repaired_rows[0]["symbol"], json!("100020"));
    assert_eq!(repaired_rows[0]["programNetMillionWon"], json!(1_100));

    server.stop().await;
}

#[tokio::test]
async fn plain_screen_and_update_export_copy_sync_daily_micro_without_micro_conditions() {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 6));
    let today = *days.last().unwrap();
    let alpha_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 10_000 + i as u64 * 100, 10_000)).collect();
    let beta_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 20_000 + i as u64 * 100, 10_000)).collect();

    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days,
        stocks: vec![stock("100010", alpha_bars), stock("100020", beta_bars)],
    });

    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    let shared = hoga.join("shared");
    let copy_path = dir.path().join("screener-copy.duckdb");
    fs::create_dir_all(&hoga).unwrap();

    write_micro_parquet(
        &shared,
        20_261_106,
        &[MicroRow { symbol: "100010", whale_net_won: 300_000_000, program_net_won: 900_000_000, vi_count: 2 }],
    );

    let clock_start = at(today, "2030");
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&clock_start)),
            ("VALLY_HOGA_DATA_DIR", hoga.as_os_str()),
            ("VALLY_SCREENER_COPY_PATH", copy_path.as_os_str()),
        ],
    );
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        if copy_path.exists()
            && let Ok(copy_store) = server::screener::store::Store::open_read_only(&copy_path)
            && let Ok(series) = copy_store.daily_micro_program_series(domain::StockCode::parse("100010").unwrap(), None, None)
            && !series.is_empty()
        {
            assert_eq!(series.len(), 1);
            assert_eq!(series[0].program_net_won, 900_000_000);
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "읽기 전용 사본에 daily_micro가 반영되지 않았습니다");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    write_micro_parquet(
        &shared,
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 350_000_000, program_net_won: 1_200_000_000, vi_count: 3 },
            MicroRow { symbol: "100020", whale_net_won: -150_000_000, program_net_won: -400_000_000, vi_count: 0 },
        ],
    );

    let plain = api
        .run(vec![json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 5})])
        .await;
    let rows = plain["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["symbol"], json!("100010"));
    assert_eq!(rows[0]["programNetMillionWon"], json!(1_200));
    assert_eq!(rows[0]["whaleNetMillionWon"], json!(350));
    assert_eq!(rows[0]["viCount"], json!(3));
    assert_eq!(rows[1]["symbol"], json!("100020"));
    assert_eq!(rows[1]["programNetMillionWon"], json!(-400));
    assert_eq!(rows[1]["whaleNetMillionWon"], json!(-150));
    assert_eq!(rows[1]["viCount"], json!(0));

    server.stop().await;
}

#[tokio::test]
async fn intraday_live_micro_overlays_1d_and_nd_and_yields_to_finalized_parquet() {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 9));
    let today = *days.last().unwrap();
    let alpha_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 10_000 + i as u64 * 100, 10_000)).collect();
    let beta_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 20_000 + i as u64 * 100, 10_000)).collect();

    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days,
        stocks: vec![stock("100010", alpha_bars), stock("100020", beta_bars)],
    });

    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    let shared = hoga.join("shared");
    fs::create_dir_all(&hoga).unwrap();

    write_micro_parquet(
        &shared,
        20_261_105,
        &[
            MicroRow { symbol: "100010", whale_net_won: 200_000_000, program_net_won: 500_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 100_000_000, program_net_won: 300_000_000, vi_count: 0 },
        ],
    );
    write_micro_parquet(
        &shared,
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 300_000_000, program_net_won: 400_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: -50_000_000, program_net_won: 100_000_000, vi_count: 1 },
        ],
    );

    let clock_start = at(today, "1100");
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&clock_start)),
            ("VALLY_HOGA_DATA_DIR", hoga.as_os_str()),
        ],
    );
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;

    let before_live = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null})])
        .await;
    assert_eq!(before_live["rows"].as_array().unwrap().len(), 0);

    write_micro_live(
        &shared,
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_109,
            key: "k1".into(),
            updated_at_ms: 1_794_189_600_000,
            rows: BTreeMap::from([(
                "100010".into(),
                MicroLiveRow { program_net_won: 600_000_000, program_recv_ms: 1_794_189_600_000, whale_net_won: 450_000_000, vi_count: 2 },
            )]),
        },
    )
    .unwrap();
    write_micro_live(
        &shared,
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_109,
            key: "k2".into(),
            updated_at_ms: 1_794_189_605_000,
            rows: BTreeMap::from([(
                "100020".into(),
                MicroLiveRow { program_net_won: -200_000_000, program_recv_ms: 1_794_189_605_000, whale_net_won: 0, vi_count: 0 },
            )]),
        },
    )
    .unwrap();

    let plain = api
        .run(vec![json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 5})])
        .await;
    let plain_rows = plain["rows"].as_array().unwrap();
    assert_eq!(plain_rows.len(), 2);
    assert_eq!(plain_rows[0]["symbol"], json!("100010"));
    assert_eq!(plain_rows[0]["programNetMillionWon"], json!(600));
    assert_eq!(plain_rows[0]["whaleNetMillionWon"], json!(450));
    assert_eq!(plain_rows[0]["viCount"], json!(2));
    assert_eq!(plain_rows[1]["symbol"], json!("100020"));
    assert_eq!(plain_rows[1]["programNetMillionWon"], json!(-200));
    assert_eq!(plain_rows[1]["whaleNetMillionWon"], json!(0));
    assert_eq!(plain_rows[1]["viCount"], json!(0));

    let live_one_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 500.0, "maxMillionWon": null})])
        .await;
    let one_day_rows = live_one_day["rows"].as_array().unwrap();
    assert_eq!(one_day_rows.len(), 1);
    assert_eq!(one_day_rows[0]["symbol"], json!("100010"));
    assert_eq!(one_day_rows[0]["programNetMillionWon"], json!(600));

    let live_three_day = api
        .run(vec![
            json!({"kind": "program_net_buy", "days": 3, "minMillionWon": 1_400.0, "maxMillionWon": null}),
            json!({"kind": "whale_net_buy", "days": 3, "minMillionWon": 900.0, "maxMillionWon": null}),
            json!({"kind": "vi_triggered", "days": 3, "minCount": 4}),
        ])
        .await;
    let three_day_rows = live_three_day["rows"].as_array().unwrap();
    assert_eq!(three_day_rows.len(), 1);
    assert_eq!(three_day_rows[0]["symbol"], json!("100010"));
    assert_eq!(three_day_rows[0]["programNetMillionWon"], json!(1_500));
    assert_eq!(three_day_rows[0]["whaleNetMillionWon"], json!(950));
    assert_eq!(three_day_rows[0]["viCount"], json!(4));

    write_micro_parquet(
        &shared,
        20_261_109,
        &[
            MicroRow { symbol: "100010", whale_net_won: 100_000_000, program_net_won: 800_000_000, vi_count: 1 },
            MicroRow { symbol: "100020", whale_net_won: 50_000_000, program_net_won: 150_000_000, vi_count: 0 },
        ],
    );

    let finalized_three_day = api
        .run(vec![json!({"kind": "program_net_buy", "days": 3, "minMillionWon": 1_600.0, "maxMillionWon": null})])
        .await;
    let fin_rows = finalized_three_day["rows"].as_array().unwrap();
    assert_eq!(fin_rows.len(), 1);
    assert_eq!(fin_rows[0]["symbol"], json!("100010"));
    assert_eq!(fin_rows[0]["programNetMillionWon"], json!(1_700));
    assert_eq!(fin_rows[0]["whaleNetMillionWon"], json!(100));
    assert_eq!(fin_rows[0]["viCount"], json!(1));

    server.stop().await;
}

#[tokio::test]
async fn read_only_copy_serves_post_finalize_parquet_and_next_day_multi_day_window_and_operator_resyncs_copy() {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 9));
    let nov9 = *days.last().unwrap();
    let alpha_bars: Vec<KrxBar> = days.iter().enumerate().map(|(i, &d)| bar(d, 10_000 + i as u64 * 100, 10_000)).collect();

    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days,
        stocks: vec![stock("100010", alpha_bars)],
    });

    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    let shared = hoga.join("shared");
    let copy_path = dir.path().join("screener-copy.duckdb");
    fs::create_dir_all(&hoga).unwrap();

    let clock_start = at(nov9, "2010");
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&clock_start)),
            ("VALLY_HOGA_DATA_DIR", hoga.as_os_str()),
            ("VALLY_SCREENER_COPY_PATH", copy_path.as_os_str()),
        ],
    );
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(copy_store) = server::screener::store::Store::open_read_only(&copy_path)
            && copy_store.summary().is_ok_and(|summary| summary.last_day == Some(nov9))
        {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "초기 읽기 전용 사본에 {nov9} 자료가 반영되지 않았습니다");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let nov9_unix = KstTime::from_kst_civil(nov9, TimeOfDay::hms(15, 30, 0).unwrap()).unix();
    write_micro_live(
        &shared,
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_109,
            key: "k1".into(),
            updated_at_ms: nov9_unix * 1000,
            rows: BTreeMap::from([(
                "100010".into(),
                MicroLiveRow { program_net_won: 500_000_000, program_recv_ms: nov9_unix * 1000, whale_net_won: 200_000_000, vi_count: 1 },
            )]),
        },
    )
    .unwrap();

    let write_krx_snapshot = |target_day: KstDate, unix: i64| {
        let day_str = target_day.yyyymmdd();
        let row = SnapshotRow {
            code: "100010".into(),
            day: day_str.clone(),
            current_won: 12_000,
            base_won: 11_000,
            open_won: 11_100,
            high_won: 12_200,
            low_won: 11_000,
            volume: 20_000,
            traded_million_won: 240,
            traded_at: Some(unix),
        };
        let body = SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![row], indices: Vec::new() };
        let header = Header::new(DataKind::SnapshotKrx, target_day, unix, unix, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
        write_snapshot_at(data_path(&shared, DataKind::SnapshotKrx, &day_str, "json"), header, body).unwrap();
    };

    write_krx_snapshot(nov9, nov9_unix);
    let ro_clock = Clock::frozen(KstTime::from_kst_civil(nov9, TimeOfDay::hms(20, 20, 0).unwrap()));
    let ro_shared = SharedData::with_clock(ro_clock.clone());
    ro_shared.enable(shared.clone());
    ro_shared.poll_reads(&shared).await;
    let ro_store = server::screener::store::Store::open_read_only(&copy_path).unwrap();
    let ro_screener = server::shared_reads::shared_screener(ro_store, std::sync::Arc::new(server::symbols::SymbolDirectory::default()), ro_clock);
    ro_screener.read_shared_snapshots(ro_shared.clone(), Duration::from_secs(3600));
    ro_screener.read_daily_micro(shared.clone());

    let plain_screen: server::api::Screen = serde_json::from_value(json!({
        "id": "S-plain", "name": "신고가", "markets": [], "exclude": [],
        "conditions": [{"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 1}]
    }))
    .unwrap();
    let before_fin = ro_screener.run_shared(&plain_screen).await.unwrap();
    assert_eq!(before_fin.rows[0].program_net_million_won, Some(500));
    assert_eq!(before_fin.rows[0].whale_net_million_won, Some(200));
    assert_eq!(before_fin.rows[0].vi_count, Some(1));

    write_micro_parquet(
        &shared,
        20_261_109,
        &[MicroRow { symbol: "100010", whale_net_won: 140_000_000, program_net_won: 800_000_000, vi_count: 0 }],
    );
    let after_fin = ro_screener.run_shared(&plain_screen).await.unwrap();
    assert_eq!(after_fin.rows[0].program_net_million_won, Some(800));
    assert_eq!(after_fin.rows[0].whale_net_million_won, Some(140));
    assert_eq!(after_fin.rows[0].vi_count, Some(0));

    let nov10 = day(2026, 11, 10);
    let nov10_unix = KstTime::from_kst_civil(nov10, TimeOfDay::hms(10, 0, 0).unwrap()).unix();
    write_krx_snapshot(nov10, nov10_unix);
    write_micro_live(
        &shared,
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_110,
            key: "k1".into(),
            updated_at_ms: nov10_unix * 1000,
            rows: BTreeMap::from([(
                "100010".into(),
                MicroLiveRow { program_net_won: 100_000_000, program_recv_ms: nov10_unix * 1000, whale_net_won: 50_000_000, vi_count: 1 },
            )]),
        },
    )
    .unwrap();
    ro_shared.poll_reads(&shared).await;
    let next_day_store = server::screener::store::Store::open_read_only(&copy_path).unwrap();
    let next_day_clock = Clock::frozen(KstTime::from_kst_civil(nov10, TimeOfDay::hms(10, 0, 0).unwrap()));
    let next_day_screener = server::shared_reads::shared_screener(next_day_store, std::sync::Arc::new(server::symbols::SymbolDirectory::default()), next_day_clock);
    next_day_screener.read_shared_snapshots(ro_shared.clone(), Duration::from_secs(3600));
    next_day_screener.read_daily_micro(shared.clone());

    let two_day_screen: server::api::Screen = serde_json::from_value(json!({
        "id": "S-2d", "name": "2일 프로그램", "markets": [], "exclude": [],
        "conditions": [{"kind": "program_net_buy", "days": 2, "minMillionWon": 850.0, "maxMillionWon": null}]
    }))
    .unwrap();
    let next_day_result = next_day_screener.run_shared(&two_day_screen).await.unwrap();
    assert_eq!(next_day_result.rows.len(), 1);
    assert_eq!(next_day_result.rows[0].program_net_million_won, Some(900));
    assert_eq!(next_day_result.rows[0].whale_net_million_won, Some(50));
    assert_eq!(next_day_result.rows[0].vi_count, Some(1));

    let op_run = api
        .run(vec![json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 1})])
        .await;
    assert_eq!(op_run["rows"][0]["programNetMillionWon"], json!(800));

    let copy_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(copy_store) = server::screener::store::Store::open_read_only(&copy_path)
            && let Ok(series) = copy_store.daily_micro_program_series(domain::StockCode::parse("100010").unwrap(), None, None)
            && series.iter().any(|row| row.date == nov9 && row.program_net_won == 800_000_000)
        {
            break;
        }
        assert!(tokio::time::Instant::now() < copy_deadline, "operator가 새 parquet 적재 후 사본을 갱신하지 않았습니다");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    server.stop().await;
}

#[tokio::test]
async fn shared_snapshot_cache_hit_on_writable_store_skips_daily_micro_ingest_until_polled() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    fs::create_dir_all(&shared).unwrap();
    let store_path = dir.path().join("operator.duckdb");
    let store = server::screener::store::Store::open(&store_path).unwrap();
    let nov6 = day(2026, 11, 6);
    let code = domain::StockCode::parse("005930").unwrap();
    store
        .replace_listing(&[server::kiwoom::wire::ScreenerListing {
            code,
            name: "삼성전자".into(),
            listed_on: Some(nov6),
            excludable_as: vec![],
            market: server::api::Market::Kospi,
            listed_shares: std::num::NonZeroU64::new(1_000_000),
        }])
        .unwrap();
    store.extend_calendar(&[nov6]).unwrap();
    let p = domain::Price::from_centi(7_000_000).unwrap();
    store
        .write(&[server::screener::store::Write::Replace {
            code,
            bars: vec![server::screener::store::DayBar {
                day: nov6,
                ohlcv: domain::Ohlcv::try_new(p, p, p, p, domain::Volume(10_000)).unwrap(),
                traded: server::kiwoom::wire::MillionWon(700),
            }],
        }])
        .unwrap();
    store.set_last_day(nov6).unwrap();

    let now_unix = KstTime::from_kst_civil(nov6, TimeOfDay::hms(20, 30, 0).unwrap()).unix();
    let row = SnapshotRow {
        code: "005930".into(),
        day: nov6.yyyymmdd(),
        current_won: 70_000,
        base_won: 70_000,
        open_won: 70_000,
        high_won: 70_000,
        low_won: 70_000,
        volume: 10_000,
        traded_million_won: 700,
        traded_at: Some(now_unix),
    };
    let body = SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![row], indices: Vec::new() };
    let header = Header::new(DataKind::SnapshotKrx, nov6, now_unix, now_unix, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(&shared, DataKind::SnapshotKrx, &nov6.yyyymmdd(), "json"), header, body).unwrap();
    write_micro_parquet(&shared, 20_261_106, &[MicroRow { symbol: "005930", whale_net_won: 100_000_000, program_net_won: 300_000_000, vi_count: 1 }]);

    let clock = Clock::frozen(KstTime::from_kst_civil(nov6, TimeOfDay::hms(20, 30, 0).unwrap()));
    let shared_data = SharedData::with_clock(clock.clone());
    shared_data.enable(shared.clone());
    shared_data.poll_once(&shared).await;

    let screener = server::shared_reads::shared_screener(store, std::sync::Arc::new(server::symbols::SymbolDirectory::default()), clock);
    screener.read_shared_snapshots(shared_data.clone(), Duration::from_secs(3600));
    screener.read_daily_micro(shared.clone());

    let screen: server::api::Screen = serde_json::from_value(json!({
        "id": "S-cache", "name": "캐시 검증", "markets": [], "exclude": [],
        "conditions": [{"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 1}]
    }))
    .unwrap();

    let first = screener.run_shared(&screen).await.unwrap();
    assert_eq!(first.rows[0].program_net_million_won, Some(300));
    let gen_after_first = screener.store_generation().await.unwrap();

    write_micro_parquet(&shared, 20_261_106, &[MicroRow { symbol: "005930", whale_net_won: 100_000_000, program_net_won: 999_000_000, vi_count: 2 }]);
    let cached_hit = screener.run_shared(&screen).await.unwrap();
    assert_eq!(cached_hit.rows[0].program_net_million_won, Some(300));
    assert_eq!(screener.store_generation().await.unwrap(), gen_after_first);
    assert_eq!(screener.result_reuse().unwrap().hits, 1);

    shared_data.poll_once(&shared).await;
    let refreshed = screener.run_shared(&screen).await.unwrap();
    assert_eq!(refreshed.rows[0].program_net_million_won, Some(999));
    assert!(screener.store_generation().await.unwrap() > gen_after_first);
}

#[tokio::test]
async fn a_rank_condition_and_a_program_net_buy_condition_give_the_stocks_that_meet_both_with_the_rank_unchanged() {
    let days = open_days(day(2026, 10, 26), day(2026, 11, 6));
    let today = *days.last().unwrap();
    let traded_on_the_day = |volume: u64| -> Vec<KrxBar> { days.iter().map(|&d| bar(d, 10_000, if d == today { volume } else { 1_000 })).collect() };
    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket {
        days: days.clone(),
        stocks: vec![stock("100010", traded_on_the_day(30_000)), stock("100020", traded_on_the_day(20_000)), stock("100030", traded_on_the_day(10_000))],
    });
    let dir = tempfile::tempdir().unwrap();
    let hoga = dir.path().join("hoga");
    fs::create_dir_all(&hoga).unwrap();
    let clock_start = at(today, "2030");
    let server = Server::spawn_with(&fake, &dir.path().join("run/server.lock"), dir.path(), &[("VALLY_CLOCK_START", OsStr::new(&clock_start)), ("VALLY_HOGA_DATA_DIR", hoga.as_os_str())]);
    let api = Api::of(&server).await;
    api.start_update().await;
    api.wait_until_idle().await;
    write_micro_parquet(
        &hoga.join("shared"),
        20_261_106,
        &[
            MicroRow { symbol: "100010", whale_net_won: 0, program_net_won: 50_000_000, vi_count: 0 },
            MicroRow { symbol: "100020", whale_net_won: 0, program_net_won: 300_000_000, vi_count: 0 },
            MicroRow { symbol: "100030", whale_net_won: 0, program_net_won: 500_000_000, vi_count: 0 },
        ],
    );
    let rank = json!({"kind": "rank", "by": "volume", "within": 2});
    let program = json!({"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null});
    let found = |result: &Value| -> Vec<(String, Value, Value)> {
        result["rows"].as_array().unwrap().iter().map(|r| (r["symbol"].as_str().unwrap().to_owned(), r["ranks"]["volume"].clone(), r["programNetMillionWon"].clone())).collect()
    };

    let by_rank = api.run(vec![rank.clone()]).await;
    assert_eq!(found(&by_rank).iter().map(|row| row.0.as_str()).collect::<Vec<_>>(), ["100010", "100020"]);
    let by_program = api.run(vec![program.clone()]).await;
    assert_eq!(found(&by_program).iter().map(|row| row.0.as_str()).collect::<Vec<_>>(), ["100020", "100030"]);
    let both = api.run(vec![rank, program]).await;
    assert_eq!(found(&both), [("100020".to_owned(), json!(2), json!(300))], "{both}");
    server.stop().await;
}
