use crate::common;

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::num::NonZeroU64;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume, Weekday};
use serde_json::{Value, json};
use server::api::{ExcludeKind, Market, MinuteSession, Screen, ScreenPeriod};
use market_time::{Clock, kst};
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MemoryClosedProvider};
use server::screener::period::MinutePeriod;
use server::screener::store::{DayBar, Store, Write};
use server::shared_data::{DataKind, FeedWriter, Header, MinuteBar, MinuteInstrument, MinuteVenue, SharedData, SnapshotBody, SnapshotRow, minute_path, write_snapshot};

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(day: KstDate, hhmmss: &str) -> String {
    format!("{}{hhmmss}", day.yyyymmdd())
}

fn last_open_days(count: usize, through: KstDate) -> Vec<KstDate> {
    let all: Vec<KstDate> = std::iter::successors(Some(day(2025, 1, 1)), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect();
    all[all.len() - count..].to_vec()
}

fn flat_bar(day: KstDate, close: u64) -> KrxBar {
    KrxBar { day, open: close, high: close, low: close, close, volume: 1_000, traded_million_won: 10, base: close, adjustment_rate: None }
}

fn minute_bar(symbol: &str, minute: u16, close: f64, volume: i64, value: i64, last_sec: u32) -> MinuteBar {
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
        value,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec,
    }
}

fn write_minute_feed(dir: &Path, date: KstDate, bars: &[MinuteBar]) {
    let header = Header::new(DataKind::Minute, date, 1, 1, Vec::new());
    let mut writer = FeedWriter::open_at(&minute_path(dir, &date.yyyymmdd(), "k1"), header).unwrap();
    for bar in bars {
        writer.append(bar).unwrap();
    }
}

fn snapshot_row(code: &str, on: KstDate, close: u64, at_unix: i64) -> SnapshotRow {
    SnapshotRow {
        code: code.to_owned(),
        day: on.yyyymmdd(),
        current_won: close,
        base_won: close,
        open_won: close,
        high_won: close,
        low_won: close,
        volume: 1_000,
        traded_million_won: 100,
        traded_at: Some(at_unix),
    }
}

async fn prepare_store_and_server(
    stocks: Vec<KrxStock>,
    stored_days: Vec<KstDate>,
    calendar_days: Vec<KstDate>,
) -> (tempfile::TempDir, ScriptedTransport) {
    let fake = ScriptedTransport::new();
    fake.set_krx_market(KrxMarket { days: stored_days.clone(), stocks });
    let dir = tempfile::tempdir().unwrap();
    let first = Server::spawn_with(&fake, &dir.path().join("run/server.lock"), dir.path(), &[("VALLY_CLOCK_START", OsStr::new(&at(*stored_days.last().unwrap(), "203000")))]);
    let base = format!("http://{}/api/screener", first.addr().await);
    let client = reqwest::Client::new();
    client.post(format!("{base}/update")).header("content-type", "application/json").body(json!({"full": false}).to_string()).send().await.unwrap();
    for _ in 0..2_400 {
        let status: Value = serde_json::from_str(&client.get(format!("{base}/status")).send().await.unwrap().text().await.unwrap()).unwrap();
        if status["update"].is_null() && status["lastDay"] == json!(stored_days.last().unwrap().to_string()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    first.stop().await;
    fake.set_krx_market(KrxMarket { days: calendar_days, stocks: vec![] });
    (dir, fake)
}

async fn post_run(server: &Server, screen: &Value) -> (u16, Value) {
    let client = reqwest::Client::new();
    let url = format!("http://{}/api/screener/run", server.addr().await);
    let resp = client.post(url).header("content-type", "application/json").body(screen.to_string()).send().await.unwrap();
    let status = resp.status().as_u16();
    (status, serde_json::from_str(&resp.text().await.unwrap()).unwrap())
}

#[tokio::test]
async fn minute_screen_requires_shared_data_and_checks_staleness_and_confirmed_vs_current() {
    let days = last_open_days(10, day(2026, 12, 3));
    let today = *days.last().unwrap();
    let stored = days[..days.len() - 1].to_vec();
    let common_stock = KrxStock {
        code: "300001".into(),
        name: "보통주A".into(),
        market_code: "0".into(),
        company_class_name: String::new(),
        reg_day: stored[0],
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: stored.iter().map(|&d| flat_bar(d, 10_000)).collect(),
    };
    let etf_stock = KrxStock {
        code: "300002".into(),
        name: "ETF종목".into(),
        market_code: "8".into(),
        company_class_name: String::new(),
        reg_day: stored[0],
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: stored.iter().map(|&d| flat_bar(d, 10_000)).collect(),
    };
    let (dir, fake) = prepare_store_and_server(vec![common_stock, etf_stock], stored, days).await;

    let confirmed_screen = json!({
        "id": "M1",
        "name": "5분봉 거래대금",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 500_000.0, "max": null}]
    });
    let current_screen = json!({
        "id": "M2",
        "name": "5분봉 현재봉",
        "markets": [],
        "exclude": [],
        "minuteBars": "current",
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 500_000.0, "max": null}]
    });

    let without_shared = Server::spawn_with(&fake, &dir.path().join("run/server.lock"), dir.path(), &[("VALLY_CLOCK_START", OsStr::new(&at(today, "100505")))]);
    let (status, body) = post_run(&without_shared, &confirmed_screen).await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["reason"], json!("minute_unavailable"));
    without_shared.stop().await;

    let shared = dir.path().join("shared");
    let now_100505 = kst(today, 10, 5, 5).unix();
    let snap = |stocks: Vec<SnapshotRow>| SnapshotBody { closing: false, requested: stocks.len() as u32, missing: 0, stocks, indices: vec![] };
    write_snapshot(
        &shared,
        Header::new(DataKind::SnapshotKrx, today, now_100505, now_100505, Vec::new()),
        snap(vec![snapshot_row("300001", today, 10_000, now_100505), snapshot_row("300002", today, 10_000, now_100505)]),
    ).unwrap();
    write_minute_feed(
        &shared,
        today,
        &[
            minute_bar("300001", 9 * 60 + 55, 10_000.0, 10, 100_000, 9 * 3600 + 55 * 60 + 30),
            minute_bar("300001", 10 * 60, 10_000.0, 80, 800_000, 10 * 3600 + 4 * 60 + 55),
        ],
    );

    let with_shared = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&at(today, "100505"))),
            ("VALLY_SHARED_DATA_DIR", shared.as_os_str()),
            ("VALLY_SHARED_DATA_POLL_MILLIS", OsStr::new("20")),
        ],
    );

    let mut confirmed_body = Value::Null;
    for _ in 0..200 {
        let (status, body) = post_run(&with_shared, &confirmed_screen).await;
        if status == 200 {
            confirmed_body = body;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(confirmed_body["rows"].as_array().map(Vec::len), Some(0), "10:05:05에는 10:00 5분봉이 아직 미확정이라 09:55 봉(10만원)만 본다: {confirmed_body}");
    assert_eq!(confirmed_body["excluded"]["minuteUncovered"], json!(1));
    assert_eq!(confirmed_body["minuteBasis"]["session"], json!("open"));
    assert_eq!(confirmed_body["minuteBasis"]["periods"][0]["barStart"], json!(kst(today, 9, 55, 0).unix()));
    assert_eq!(confirmed_body["minuteBasis"]["periods"][0]["confirmed"], json!(true));

    let (status, current_body) = post_run(&with_shared, &current_screen).await;
    assert_eq!(status, 200, "{current_body}");
    assert_eq!(current_body["rows"].as_array().map(Vec::len), Some(1), "현재 봉 모드에서는 10:00 5분봉(80만원)을 포함한다: {current_body}");
    assert_eq!(current_body["rows"][0]["symbol"], json!("300001"));
    assert_eq!(current_body["rows"][0]["matchedAt"], json!(kst(today, 10, 0, 0).unix()));
    assert_eq!(current_body["minuteBasis"]["periods"][0]["barStart"], json!(kst(today, 10, 0, 0).unix()));
    assert_eq!(current_body["minuteBasis"]["periods"][0]["confirmed"], json!(false));
    with_shared.stop().await;

    let now_100512 = kst(today, 10, 5, 12).unix();
    write_snapshot(
        &shared,
        Header::new(DataKind::SnapshotKrx, today, now_100512, now_100512, Vec::new()),
        snap(vec![snapshot_row("300001", today, 10_000, now_100512), snapshot_row("300002", today, 10_000, now_100512)]),
    ).unwrap();
    let after_confirm = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&at(today, "100512"))),
            ("VALLY_SHARED_DATA_DIR", shared.as_os_str()),
            ("VALLY_SHARED_DATA_POLL_MILLIS", OsStr::new("20")),
        ],
    );
    let mut after_body = Value::Null;
    for _ in 0..200 {
        let (status, body) = post_run(&after_confirm, &confirmed_screen).await;
        if status == 200 {
            after_body = body;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(after_body["rows"].as_array().map(Vec::len), Some(1), "10:05:12에는 10:00 5분봉이 확정돼 맞는다: {after_body}");
    assert_eq!(after_body["rows"][0]["matchedAt"], json!(kst(today, 10, 0, 0).unix()));
    assert_eq!(after_body["minuteBasis"]["periods"][0]["confirmed"], json!(true));
    after_confirm.stop().await;

    let now_100730 = kst(today, 10, 7, 30).unix();
    write_snapshot(
        &shared,
        Header::new(DataKind::SnapshotKrx, today, now_100730, now_100730, Vec::new()),
        snap(vec![snapshot_row("300001", today, 10_000, now_100730), snapshot_row("300002", today, 10_000, now_100730)]),
    ).unwrap();
    let stale_server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[
            ("VALLY_CLOCK_START", OsStr::new(&at(today, "100730"))),
            ("VALLY_SHARED_DATA_DIR", shared.as_os_str()),
            ("VALLY_SHARED_DATA_POLL_MILLIS", OsStr::new("20")),
        ],
    );
    let mut saw_stale = false;
    for _ in 0..200 {
        let (status, body) = post_run(&stale_server, &confirmed_screen).await;
        if status == 409 && body["error"]["reason"] == json!("stale_data") {
            saw_stale = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(saw_stale, "60초 넘게 새 체결이 없으면 stale_data로 거절해야 한다");
    stale_server.stop().await;
}

#[tokio::test]
async fn calendar_short_circuit_closed_lookback_and_cache_reuse_work_together() {
    let days = last_open_days(5, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();

    let s_pass = StockCode::parse("400001").unwrap();
    let s_short = StockCode::parse("400002").unwrap();
    let s_daily_fail = StockCode::parse("400003").unwrap();
    let s_etf = StockCode::parse("400004").unwrap();
    let listing = vec![
        ScreenerListing { code: s_pass, name: "통과".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
        ScreenerListing { code: s_short, name: "분봉부족".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
        ScreenerListing { code: s_daily_fail, name: "일봉탈락".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
        ScreenerListing { code: s_etf, name: "미수집ETF".into(), listed_on: Some(days[0]), excludable_as: vec![ExcludeKind::Etf], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
    ];
    store.replace_listing(&listing).unwrap();
    let stored_days = &days[..days.len() - 1];
    store.extend_calendar(stored_days).unwrap();
    let mk_daily = |close: u64| stored_days.iter().map(|&d| {
        let p = Price::from_centi(close * 100).unwrap();
        DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) }
    }).collect::<Vec<_>>();
    store.write(&[
        Write::Replace { code: s_pass, bars: mk_daily(20_000) },
        Write::Replace { code: s_short, bars: mk_daily(20_000) },
        Write::Replace { code: s_daily_fail, bars: mk_daily(5_000) },
        Write::Replace { code: s_etf, bars: mk_daily(20_000) },
    ]).unwrap();
    store.set_last_day(prev).unwrap();

    let now = kst(today, 10, 5, 20);
    let clock = Clock::frozen(now);
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 4,
            missing: 0,
            indices: vec![],
            stocks: vec![
                snapshot_row("400001", today, 20_000, now.unix()),
                snapshot_row("400002", today, 20_000, now.unix()),
                snapshot_row("400003", today, 5_000, now.unix()),
                snapshot_row("400004", today, 20_000, now.unix()),
            ],
        },
    ).unwrap();
    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let mut pass_today = BTreeMap::new();
    pass_today.insert(10 * 60, minute_bar("400001", 10 * 60, 21_000.0, 500, 10_500_000, 10 * 3600 + 5 * 60));
    shared_data.minutes.publish_krx_bars(today, [(s_pass, pass_today)]);

    let prev_midnight = KstTime::from_kst_civil(prev, TimeOfDay::MIDNIGHT).unix();
    let closed_starts: Vec<i64> = (0..5).map(|i| prev_midnight + (15 * 60 + i * 5) * 60).collect();
    let closed = ClosedPeriodEdition::from_stocks(
        MinutePeriod::M5,
        Some(prev),
        [ClosedStockBars {
            code: s_pass,
            bar_starts: closed_starts,
            open_won: vec![19_000; 5],
            high_won: vec![19_500; 5],
            low_won: vec![18_900; 5],
            close_won: vec![19_200; 5],
            volume: vec![100; 5],
            value_won: vec![1_920_000; 5],
        }],
    );

    let symbols = Arc::new(server::symbols::SymbolDirectory::default());
    let screener = server::shared_reads::shared_screener(store, symbols, clock);
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));
    screener.set_closed_minute_provider(Arc::new(MemoryClosedProvider::default().with_edition(closed)));

    let screen: Screen = serde_json::from_value(json!({
        "id": "MIX",
        "name": "일봉+5분봉",
        "markets": [],
        "exclude": [],
        "conditions": [
            {"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 10_000.0, "max": null},
            {"kind": "surge", "period": "5m", "recentBars": 1, "field": "volume", "n": 5, "times": 3.0}
        ]
    })).unwrap();

    let first = screener.run_shared(&screen).await.unwrap();
    assert_eq!(first.rows.len(), 1);
    assert_eq!(first.rows[0].symbol.0, "400001");
    assert_eq!(first.rows[0].matched_at.map(|t| t.0), Some(kst(today, 10, 0, 0).unix()));
    assert_eq!(first.excluded.minute_uncovered, 1);
    assert_eq!(first.excluded.history_short, 1, "일봉 탈락 종목(400003)은 단락돼 분봉 이력 부족에서 빼고, 일봉 통과 뒤 분봉 부족인 400002만 센다");
    assert_eq!(first.minute_basis.as_ref().map(|b| b.session), Some(MinuteSession::Open));
    assert_eq!(first.minute_basis.as_ref().unwrap().periods[0].period, ScreenPeriod::M5);

    let second = screener.run_shared(&screen).await.unwrap();
    assert_eq!(second, first);
    let reuse = screener.result_reuse().unwrap();
    assert_eq!((reuse.misses, reuse.hits), (1, 1));
}

#[tokio::test]
async fn shared_screener_reads_closed_minute_editions_from_disk_and_stitches_with_live_book() {
    let days = last_open_days(4, day(2026, 12, 3));
    let d1 = days[days.len() - 3];
    let d2 = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let s_pass = StockCode::parse("410001").unwrap();
    let s_fail = StockCode::parse("410002").unwrap();

    store
        .replace_listing(&[
            ScreenerListing { code: s_pass, name: "통과종목".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
            ScreenerListing { code: s_fail, name: "미달종목".into(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) },
        ])
        .unwrap();
    let stored_days = &days[..days.len() - 1];
    store.extend_calendar(stored_days).unwrap();
    let mk_daily = |close: u64| stored_days.iter().map(|&d| {
        let p = Price::from_centi(close * 100).unwrap();
        DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) }
    }).collect::<Vec<_>>();
    store.write(&[
        Write::Replace { code: s_pass, bars: mk_daily(20_000) },
        Write::Replace { code: s_fail, bars: mk_daily(20_000) },
    ]).unwrap();
    store.set_last_day(d2).unwrap();

    let now = kst(today, 9, 5, 20);
    let clock = Clock::frozen(now);
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 2,
            missing: 0,
            indices: vec![],
            stocks: vec![
                snapshot_row("410001", today, 21_500, now.unix()),
                snapshot_row("410002", today, 19_500, now.unix()),
            ],
        },
    ).unwrap();

    for (closed_day, base_vol) in [(d1, 100), (d2, 100)] {
        let mut per_stock = BTreeMap::new();
        for (sym, close, vol) in [("410001", 20_000.0, base_vol), ("410002", 20_000.0, base_vol)] {
            let mut bars = BTreeMap::new();
            for offset in 0..3_u16 {
                let minute = 15 * 60 + offset * 5;
                bars.insert(minute, minute_bar(sym, minute, close, vol, (close as i64) * vol, u32::from(minute) * 60 + 30));
            }
            per_stock.insert(sym.to_owned(), bars);
        }
        let encoded = server::shared_data::encode_day(&server::shared_data::aggregate_day(
            closed_day,
            server::shared_data::ClosedMinutePeriod::M5,
            &per_stock,
            now.unix(),
        ));
        let path = server::shared_data::closed_period_path(&shared_dir, &closed_day.yyyymmdd(), server::shared_data::ClosedMinutePeriod::M5);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, encoded).unwrap();
    }

    let live_pass = minute_bar("410001", 9 * 60, 21_500.0, 500, 10_750_000, 9 * 3600 + 290);
    let live_fail = minute_bar("410002", 9 * 60, 19_500.0, 100, 1_950_000, 9 * 3600 + 290);
    write_minute_feed(&shared_dir, today, &[live_pass, live_fail]);

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), clock);
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    let screen: Screen = serde_json::from_value(json!({
        "id": "DISK-5M",
        "name": "닫힌 판+오늘 5분봉 급증",
        "markets": [],
        "exclude": [],
        "conditions": [
            {"kind": "surge", "period": "5m", "recentBars": 1, "field": "volume", "n": 6, "times": 3.0}
        ]
    })).unwrap();

    let first = screener.run_shared(&screen).await.unwrap();
    assert_eq!(first.rows.len(), 1);
    assert_eq!(first.rows[0].symbol.0, "410001");
    assert_eq!(first.rows[0].matched_at.map(|t| t.0), Some(kst(today, 9, 0, 0).unix()));
    assert_eq!(first.excluded.history_short, 0);
    assert_eq!(first.minute_basis.as_ref().map(|b| b.session), Some(MinuteSession::Open));
    assert_eq!(first.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(today, 9, 0, 0).unix());

    let second = screener.run_shared(&screen).await.unwrap();
    assert_eq!(second, first);
    assert_eq!(screener.result_reuse().map(|r| (r.misses, r.hits)), Some((1, 1)));
}

fn write_closed_period_file(
    shared_dir: &Path,
    date: KstDate,
    period: server::shared_data::ClosedMinutePeriod,
    per_stock: &BTreeMap<String, BTreeMap<u16, MinuteBar>>,
    written_at: i64,
) {
    let encoded = server::shared_data::encode_day(&server::shared_data::aggregate_day(date, period, per_stock, written_at));
    let path = server::shared_data::closed_period_path(shared_dir, &date.yyyymmdd(), period);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, encoded).unwrap();
}

fn open_store_with_flat_stocks(dir: &Path, stored_days: &[KstDate], codes: &[(&str, u64)]) -> Store {
    let store = Store::open(&dir.join("screener.duckdb")).unwrap();
    let listing: Vec<ScreenerListing> = codes
        .iter()
        .map(|&(code, _)| ScreenerListing {
            code: StockCode::parse(code).unwrap(),
            name: format!("종목{code}"),
            listed_on: Some(stored_days[0]),
            excludable_as: vec![],
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(stored_days).unwrap();
    let writes: Vec<Write> = codes
        .iter()
        .map(|&(code, close)| {
            let p = Price::from_centi(close * 100).unwrap();
            let bars = stored_days
                .iter()
                .map(|&d| DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) })
                .collect();
            Write::Replace { code: StockCode::parse(code).unwrap(), bars }
        })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(*stored_days.last().unwrap()).unwrap();
    store
}

#[tokio::test]
async fn closed_day_after_hours_krx_trades_do_not_contaminate_closed_bars_or_trigger_false_matches() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("420001", 20_000)]);

    let now = kst(today, 7, 50, 0);
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, prev, now.unix(), now.unix(), Vec::new()),
        SnapshotBody { closing: true, requested: 1, missing: 0, indices: vec![], stocks: vec![snapshot_row("420001", prev, 20_000, now.unix())] },
    )
    .unwrap();

    let mut per_stock = BTreeMap::new();
    let mut bars = BTreeMap::new();
    bars.insert(15 * 60, minute_bar("420001", 15 * 60, 20_000.0, 100, 2_000_000, 15 * 3600 + 30));
    bars.insert(15 * 60 + 15, minute_bar("420001", 15 * 60 + 15, 20_000.0, 100, 2_000_000, 15 * 3600 + 15 * 60 + 30));
    bars.insert(15 * 60 + 30, minute_bar("420001", 15 * 60 + 30, 20_000.0, 100, 2_000_000, 15 * 3600 + 30 * 60 + 5));
    bars.insert(15 * 60 + 40, minute_bar("420001", 15 * 60 + 40, 35_000.0, 10_000, 350_000_000, 15 * 3600 + 40 * 60 + 5));
    bars.insert(15 * 60 + 59, minute_bar("420001", 15 * 60 + 59, 40_000.0, 10_000, 400_000_000, 15 * 3600 + 59 * 60 + 5));
    per_stock.insert("420001".to_owned(), bars);

    for period in [server::shared_data::ClosedMinutePeriod::M15, server::shared_data::ClosedMinutePeriod::M30, server::shared_data::ClosedMinutePeriod::M60] {
        write_closed_period_file(&shared_dir, prev, period, &per_stock, now.unix());
    }

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    for period_str in ["15m", "30m", "60m"] {
        let screen: Screen = serde_json::from_value(json!({
            "id": format!("AH-{period_str}"),
            "name": "시간외 오염 방지",
            "markets": [],
            "exclude": [],
            "conditions": [{"kind": "value_range", "period": period_str, "recentBars": 1, "field": "close", "min": 25_000.0, "max": null}]
        }))
        .unwrap();
        let res = screener.run_shared(&screen).await.unwrap();
        assert_eq!(res.missing_summary, 0);
        assert!(res.rows.is_empty(), "{period_str}에서 15:40~15:59 시간외 체결이 닫힌 봉을 오염시키면 안 된다: {res:?}");

        let clean_screen: Screen = serde_json::from_value(json!({
            "id": format!("REG-{period_str}"),
            "name": "정규장 종가 확인",
            "markets": [],
            "exclude": [],
            "conditions": [{"kind": "value_range", "period": period_str, "recentBars": 1, "field": "close", "min": 20_000.0, "max": 20_000.0}]
        }))
        .unwrap();
        let clean = screener.run_shared(&clean_screen).await.unwrap();
        assert_eq!(clean.rows.len(), 1, "{period_str} 정규장 종가 20,000원 봉은 정상 매칭돼야 한다: {clean:?}");
    }
}

#[tokio::test]
async fn first_bar_confirm_margin_does_not_cache_empty_result_past_confirm_time() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("430001", 20_000)]);

    let clock = Clock::fake(kst(today, 9, 5, 5));
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, kst(today, 9, 5, 5).unix(), kst(today, 9, 5, 5).unix(), Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 1,
            missing: 0,
            indices: vec![],
            stocks: vec![snapshot_row("430001", today, 20_000, kst(today, 9, 5, 5).unix())],
        },
    )
    .unwrap();

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let code = StockCode::parse("430001").unwrap();
    let mut mins = BTreeMap::new();
    mins.insert(9 * 60, minute_bar("430001", 9 * 60, 20_000.0, 100, 2_000_000, 9 * 3600 + 4 * 60 + 55));
    shared_data.minutes.publish_krx_bars(today, [(code, mins)]);

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), clock.clone());
    screener.read_shared_snapshots(shared_data.clone(), Duration::from_secs(120));

    let screen_5m: Screen = serde_json::from_value(json!({
        "id": "FIRST-5M",
        "name": "첫 5분봉 확정 여유",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 1_000_000.0, "max": null}]
    }))
    .unwrap();
    let before = screener.run_shared(&screen_5m).await.unwrap();
    assert!(before.rows.is_empty());
    assert_eq!(before.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(prev, 15, 30, 0).unix());

    clock.jump(7);
    let after = screener.run_shared(&screen_5m).await.unwrap();
    assert_eq!(after.rows.len(), 1);
    assert_eq!(after.rows[0].symbol.0, "430001");
    assert_eq!(after.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(today, 9, 0, 0).unix());
    assert!(after.minute_basis.as_ref().unwrap().periods[0].confirmed);

    clock.jump(kst(today, 10, 0, 5).unix() - clock.now().unix());
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, kst(today, 10, 0, 5).unix(), kst(today, 10, 0, 5).unix(), Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 1,
            missing: 0,
            indices: vec![],
            stocks: vec![snapshot_row("430001", today, 20_000, kst(today, 10, 0, 5).unix())],
        },
    )
    .unwrap();
    shared_data.poll_once(&shared_dir).await;
    let mut mins_60 = BTreeMap::new();
    mins_60.insert(9 * 60, minute_bar("430001", 9 * 60, 20_000.0, 100, 2_000_000, 9 * 3600 + 59 * 60 + 55));
    shared_data.minutes.publish_krx_bars(today, [(code, mins_60)]);

    let screen_60m: Screen = serde_json::from_value(json!({
        "id": "FIRST-60M",
        "name": "첫 60분봉 확정 여유",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "60m", "recentBars": 1, "field": "traded_value", "min": 1_000_000.0, "max": null}]
    }))
    .unwrap();
    let before_60 = screener.run_shared(&screen_60m).await.unwrap();
    assert!(before_60.rows.is_empty());
    assert_eq!(before_60.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(prev, 15, 0, 0).unix());

    clock.jump(7);
    let after_60 = screener.run_shared(&screen_60m).await.unwrap();
    assert_eq!(after_60.rows.len(), 1);
    assert_eq!(after_60.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(today, 9, 0, 0).unix());
    assert!(after_60.minute_basis.as_ref().unwrap().periods[0].confirmed);
}

#[tokio::test]
async fn confirmed_cache_invalidates_on_partial_closing_flush_and_on_closed_edition_appearance() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("440001", 20_000), ("440002", 20_000)]);

    let clock = Clock::fake(kst(today, 15, 31, 20));
    let shared_dir = dir.path().join("shared");
    let snap_at = kst(today, 15, 30, 10).unix();
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, snap_at, snap_at, Vec::new()),
        SnapshotBody {
            closing: true,
            requested: 2,
            missing: 0,
            indices: vec![],
            stocks: vec![snapshot_row("440001", today, 20_000, snap_at), snapshot_row("440002", today, 20_000, snap_at)],
        },
    )
    .unwrap();

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let s1 = StockCode::parse("440001").unwrap();
    let s2 = StockCode::parse("440002").unwrap();
    let mut b1 = BTreeMap::new();
    b1.insert(15 * 60 + 30, minute_bar("440001", 15 * 60 + 30, 20_000.0, 200, 4_000_000, 15 * 3600 + 30 * 60 + 5));
    shared_data.minutes.publish_krx_bars(today, [(s1, b1.clone())]);

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), clock.clone());
    screener.read_shared_snapshots(shared_data.clone(), Duration::from_secs(120));

    let screen: Screen = serde_json::from_value(json!({
        "id": "CLOSE-FLUSH",
        "name": "종가 분할 플러시",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 1_000_000.0, "max": null}]
    }))
    .unwrap();

    let partial = screener.run_shared(&screen).await.unwrap();
    assert_eq!(partial.rows.iter().map(|r| r.symbol.0.as_str()).collect::<Vec<_>>(), vec!["440001"]);

    let mut b2 = BTreeMap::new();
    b2.insert(15 * 60 + 30, minute_bar("440002", 15 * 60 + 30, 20_000.0, 200, 4_000_000, 15 * 3600 + 30 * 60 + 6));
    shared_data.minutes.publish_krx_bars(today, [(s1, b1), (s2, b2)]);

    let complete = screener.run_shared(&screen).await.unwrap();
    let mut symbols: Vec<&str> = complete.rows.iter().map(|r| r.symbol.0.as_str()).collect();
    symbols.sort_unstable();
    assert_eq!(symbols, vec!["440001", "440002"]);

    let pre_dir = tempfile::tempdir().unwrap();
    let pre_store = open_store_with_flat_stocks(pre_dir.path(), &days[..days.len() - 1], &[("440001", 20_000)]);
    let pre_now = kst(today, 7, 50, 0);
    let pre_shared_dir = pre_dir.path().join("shared");
    write_snapshot(
        &pre_shared_dir,
        Header::new(DataKind::SnapshotKrx, prev, pre_now.unix(), pre_now.unix(), Vec::new()),
        SnapshotBody { closing: true, requested: 1, missing: 0, indices: vec![], stocks: vec![snapshot_row("440001", prev, 20_000, pre_now.unix())] },
    )
    .unwrap();
    let pre_shared = SharedData::new();
    pre_shared.enable(pre_shared_dir.clone());
    pre_shared.poll_once(&pre_shared_dir).await;
    let pre_screener = server::shared_reads::shared_screener(pre_store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(pre_now));
    pre_screener.read_shared_snapshots(pre_shared, Duration::from_secs(120));

    let empty_before = pre_screener.run_shared(&screen).await.unwrap();
    assert!(empty_before.rows.is_empty());
    assert_eq!(empty_before.minute_basis.as_ref().unwrap().periods[0].bar_start.0, kst(prev, 15, 30, 0).unix());

    let mut per_stock = BTreeMap::new();
    let mut prev_bars = BTreeMap::new();
    prev_bars.insert(15 * 60 + 30, minute_bar("440001", 15 * 60 + 30, 20_000.0, 200, 4_000_000, 15 * 3600 + 30 * 60 + 5));
    per_stock.insert("440001".to_owned(), prev_bars);
    write_closed_period_file(&pre_shared_dir, prev, server::shared_data::ClosedMinutePeriod::M5, &per_stock, pre_now.unix());

    let loaded_after = pre_screener.run_shared(&screen).await.unwrap();
    assert_eq!(loaded_after.rows.len(), 1);
    assert_eq!(loaded_after.rows[0].symbol.0, "440001");
}

#[tokio::test]
async fn minute_edition_cache_and_result_cache_invalidate_when_same_date_closed_file_is_resealed() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("450001", 20_000)]);

    let clock = Clock::fake(kst(today, 7, 50, 0));
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, prev, clock.now().unix(), clock.now().unix(), Vec::new()),
        SnapshotBody { closing: true, requested: 1, missing: 0, indices: vec![], stocks: vec![snapshot_row("450001", prev, 20_000, clock.now().unix())] },
    )
    .unwrap();

    let mut low = BTreeMap::new();
    let mut low_bars = BTreeMap::new();
    low_bars.insert(15 * 60 + 30, minute_bar("450001", 15 * 60 + 30, 20_000.0, 10, 200_000, 15 * 3600 + 30 * 60 + 5));
    low.insert("450001".to_owned(), low_bars);
    write_closed_period_file(&shared_dir, prev, server::shared_data::ClosedMinutePeriod::M5, &low, 1_700_000_100);

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), clock.clone());
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    let screen: Screen = serde_json::from_value(json!({
        "id": "RESEAL-5M",
        "name": "같은 날 재마감 무효화",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 1_000_000.0, "max": null}]
    }))
    .unwrap();

    let first = screener.run_shared(&screen).await.unwrap();
    assert!(first.rows.is_empty());

    let mut high = BTreeMap::new();
    let mut high_bars = BTreeMap::new();
    high_bars.insert(15 * 60 + 30, minute_bar("450001", 15 * 60 + 30, 20_000.0, 200, 4_000_000, 15 * 3600 + 30 * 60 + 5));
    high.insert("450001".to_owned(), high_bars);
    write_closed_period_file(&shared_dir, prev, server::shared_data::ClosedMinutePeriod::M5, &high, 1_700_000_200);

    clock.jump(30);
    let second = screener.run_shared(&screen).await.unwrap();
    assert_eq!(second.rows.len(), 1);
    assert_eq!(second.rows[0].symbol.0, "450001");
}

#[tokio::test]
async fn catchup_first_page_adjustment_records_minute_cutoff_and_prevents_split_false_drop() {
    let days = last_open_days(6, day(2026, 12, 3));
    let d_initial = &days[..3];
    let d_gap_prev = days[3];
    let d_target = days[4];
    let today = days[5];

    let pre_split_stock = KrxStock {
        code: "460001".into(),
        name: "액면분할주".into(),
        market_code: "0".into(),
        company_class_name: String::new(),
        reg_day: days[0],
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: d_initial.iter().map(|&d| flat_bar(d, 50_000)).collect(),
    };
    let (dir, fake) = prepare_store_and_server(vec![pre_split_stock], d_initial.to_vec(), days[..5].to_vec()).await;

    let post_split_stock = KrxStock {
        code: "460001".into(),
        name: "액면분할주".into(),
        market_code: "0".into(),
        company_class_name: String::new(),
        reg_day: days[0],
        audit_info: "정상".into(),
        listed_shares: Some(5_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: days[..5].iter().map(|&d| flat_bar(d, 10_000)).collect(),
    };
    fake.set_krx_market(KrxMarket { days: days[..5].to_vec(), stocks: vec![post_split_stock] });

    let updater = Server::spawn_with(&fake, &dir.path().join("run/server.lock"), dir.path(), &[("VALLY_CLOCK_START", OsStr::new(&at(d_target, "203000")))]);
    let base = format!("http://{}/api/screener", updater.addr().await);
    let client = reqwest::Client::new();
    client.post(format!("{base}/update")).header("content-type", "application/json").body(json!({"full": false}).to_string()).send().await.unwrap();
    for _ in 0..2_400 {
        let status: Value = serde_json::from_str(&client.get(format!("{base}/status")).send().await.unwrap().text().await.unwrap()).unwrap();
        if status["update"].is_null() && status["lastDay"] == json!(d_target.to_string()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    updater.stop().await;

    let store = Store::open(&dir.path().join("run/screener.duckdb")).unwrap();
    let shared_dir = dir.path().join("shared");
    let now = kst(today, 9, 5, 20);
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()),
        SnapshotBody { closing: false, requested: 1, missing: 0, indices: vec![], stocks: vec![snapshot_row("460001", today, 10_000, now.unix())] },
    )
    .unwrap();

    let mut pre_split_closed = BTreeMap::new();
    let mut pre_bars = BTreeMap::new();
    pre_bars.insert(15 * 60 + 30, minute_bar("460001", 15 * 60 + 30, 50_000.0, 100, 5_000_000, 15 * 3600 + 30 * 60 + 5));
    pre_split_closed.insert("460001".to_owned(), pre_bars);
    write_closed_period_file(&shared_dir, d_gap_prev, server::shared_data::ClosedMinutePeriod::M5, &pre_split_closed, now.unix());

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;
    let code = StockCode::parse("460001").unwrap();
    let mut today_mins = BTreeMap::new();
    today_mins.insert(9 * 60, minute_bar("460001", 9 * 60, 10_000.0, 100, 1_000_000, 9 * 3600 + 4 * 60 + 55));
    shared_data.minutes.publish_krx_bars(today, [(code, today_mins)]);

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    let crash_screen: Screen = serde_json::from_value(json!({
        "id": "SPLIT-CRASH",
        "name": "분할 급락 오매칭 방지",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "change", "period": "5m", "recentBars": 1, "back": 1, "minPct": null, "maxPct": -50.0}]
    }))
    .unwrap();
    let res = screener.run_shared(&crash_screen).await.unwrap();
    assert!(res.rows.is_empty(), "Catchup::FirstPage 수정주가 교체 후 액면분할 전 닫힌 분봉과 이어져 허위 -80% 급락으로 매칭되면 안 된다: {res:?}");
    assert_eq!(res.excluded.history_short, 1);
}

#[tokio::test]
async fn weekday_holiday_unresolved_observation_runs_minute_screen_on_previous_closed_bars() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let holiday_weekday = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("470001", 20_000)]);

    let now = kst(holiday_weekday, 10, 30, 0);
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, prev, kst(prev, 15, 35, 0).unix(), kst(prev, 15, 35, 0).unix(), Vec::new()),
        SnapshotBody {
            closing: true,
            requested: 1,
            missing: 0,
            indices: vec![],
            stocks: vec![snapshot_row("470001", holiday_weekday, 20_000, kst(prev, 15, 35, 0).unix())],
        },
    )
    .unwrap();

    let mut per_stock = BTreeMap::new();
    let mut prev_bars = BTreeMap::new();
    prev_bars.insert(15 * 60 + 30, minute_bar("470001", 15 * 60 + 30, 20_000.0, 200, 4_000_000, 15 * 3600 + 30 * 60 + 5));
    per_stock.insert("470001".to_owned(), prev_bars);
    write_closed_period_file(&shared_dir, prev, server::shared_data::ClosedMinutePeriod::M5, &per_stock, now.unix());

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    let screen: Screen = serde_json::from_value(json!({
        "id": "HOLIDAY-5M",
        "name": "평일 공휴일 분봉",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 1_000_000.0, "max": null}]
    }))
    .unwrap();

    let res = screener.run_shared(&screen).await.unwrap();
    assert_eq!(res.minute_basis.as_ref().map(|b| b.session), Some(MinuteSession::Holiday));
    assert_eq!(res.rows.len(), 1);
    assert_eq!(res.rows[0].symbol.0, "470001");
}

#[tokio::test]
async fn ichimoku_cross_needed_bars_includes_displacement_in_validation_and_history_short() {
    let days = last_open_days(4, day(2026, 12, 3));
    let prev = days[days.len() - 2];
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("480001", 20_000)]);

    let now = kst(today, 7, 50, 0);
    let shared_dir = dir.path().join("shared");
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, prev, now.unix(), now.unix(), Vec::new()),
        SnapshotBody { closing: true, requested: 1, missing: 0, indices: vec![], stocks: vec![snapshot_row("480001", prev, 20_000, now.unix())] },
    )
    .unwrap();

    let mut per_stock = BTreeMap::new();
    let mut bars = BTreeMap::new();
    for i in 0..12_u16 {
        let minute = 9 * 60 + i * 5;
        let price = 20_000.0 + f64::from(i) * 100.0;
        bars.insert(minute, minute_bar("480001", minute, price, 100, (price as i64) * 100, u32::from(minute) * 60 + 30));
    }
    per_stock.insert("480001".to_owned(), bars);
    write_closed_period_file(&shared_dir, prev, server::shared_data::ClosedMinutePeriod::M5, &per_stock, now.unix());

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));

    let over_retention: Screen = serde_json::from_value(json!({
        "id": "ICHI-OVER",
        "name": "일목 1m 보관 한도 초과",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "ichimoku",
            "period": "1m",
            "recentBars": 1,
            "conversion": 9,
            "base": 26,
            "spanB": 750,
            "displacement": 26,
            "test": {"kind": "cross", "direction": "up"}
        }]
    }))
    .unwrap();
    let err = screener.run_shared(&over_retention).await.unwrap_err();
    assert_eq!(axum::response::IntoResponse::into_response(err).status(), axum::http::StatusCode::BAD_REQUEST);

    let short_screen: Screen = serde_json::from_value(json!({
        "id": "ICHI-SHORT",
        "name": "일목 교차 이력 부족",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "ichimoku",
            "period": "5m",
            "recentBars": 1,
            "conversion": 3,
            "base": 5,
            "spanB": 10,
            "displacement": 3,
            "test": {"kind": "cross", "direction": "up"}
        }]
    }))
    .unwrap();
    let res = screener.run_shared(&short_screen).await.unwrap();
    assert!(res.rows.is_empty());
    assert_eq!(res.excluded.history_short, 1);
}

#[tokio::test]
async fn quote_wall_and_quote_totals_run_over_shared_data_with_watermark_current_and_stale_checks() {
    use server::shared_data::{CurrentQuoteCellEntry, CurrentQuoteCells, LiveQuoteCellWriter, QuoteCell};

    let days = last_open_days(4, day(2026, 12, 3));
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = open_store_with_flat_stocks(dir.path(), &days[..days.len() - 1], &[("500001", 20_000), ("500002", 20_000)]);

    let shared_dir = dir.path().join("shared");
    let now_101015 = kst(today, 10, 10, 15);
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now_101015.unix(), now_101015.unix(), Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 2,
            missing: 0,
            indices: vec![],
            stocks: vec![
                snapshot_row("500001", today, 20_600, now_101015.unix()),
                snapshot_row("500002", today, 20_000, now_101015.unix()),
            ],
        },
    )
    .unwrap();

    let bar_ohlc = |sym: &str, m: u16, o: f64, h: f64, l: f64, c: f64, last_sec: u32| MinuteBar {
        symbol: sym.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute: m,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: 500,
        value: (c as i64) * 500,
        trades: 5,
        first_sec: u32::from(m) * 60,
        last_sec,
    };

    write_minute_feed(
        &shared_dir,
        today,
        &[
            bar_ohlc("500001", 10 * 60, 20_000.0, 20_200.0, 19_900.0, 20_100.0, 10 * 3600 + 290),
            bar_ohlc("500001", 10 * 60 + 5, 20_100.0, 20_700.0, 20_050.0, 20_600.0, 10 * 3600 + 9 * 60 + 55),
            bar_ohlc("500001", 10 * 60 + 10, 20_600.0, 21_200.0, 20_550.0, 21_100.0, 10 * 3600 + 10 * 60 + 10),
            bar_ohlc("500002", 10 * 60, 20_000.0, 20_100.0, 19_900.0, 20_000.0, 10 * 3600 + 290),
            bar_ohlc("500002", 10 * 60 + 5, 20_000.0, 20_100.0, 19_900.0, 20_000.0, 10 * 3600 + 9 * 60 + 55),
        ],
    );

    let mut qwriter = LiveQuoteCellWriter::open(&shared_dir, &today.yyyymmdd(), "k1", now_101015.unix()).unwrap();
    qwriter
        .append_cell(
            "500001",
            10 * 60 + 4,
            10 * 3600 + 4 * 60 + 59,
            QuoteCell { ask_price_won: 20_500, ask_qty: 10_000, bid_price_won: 19_800, bid_qty: 10_000, tot_ask: 80_000, tot_bid: 20_000 },
        )
        .unwrap();
    qwriter
        .append_cell(
            "500002",
            10 * 60 + 4,
            10 * 3600 + 4 * 60 + 59,
            QuoteCell { ask_price_won: 20_500, ask_qty: 1_000, bid_price_won: 19_800, bid_qty: 1_000, tot_ask: 50_000, tot_bid: 50_000 },
        )
        .unwrap();
    qwriter
        .append_cell(
            "500001",
            10 * 60 + 8,
            10 * 3600 + 8 * 60 + 59,
            QuoteCell { ask_price_won: 20_500, ask_qty: 10_000, bid_price_won: 19_900, bid_qty: 10_000, tot_ask: 20_000, tot_bid: 80_000 },
        )
        .unwrap();
    qwriter
        .write_current(
            &CurrentQuoteCells {
                cells: BTreeMap::from([(
                    "500001".to_owned(),
                    CurrentQuoteCellEntry::new(
                        10 * 60 + 10,
                        10 * 3600 + 10 * 60 + 10,
                        QuoteCell { ask_price_won: 21_000, ask_qty: 10_000, bid_price_won: 20_400, bid_qty: 10_000, tot_ask: 15_000, tot_bid: 90_000 },
                    ),
                )]),
                sealed_minute: None,
            },
            now_101015.unix(),
        )
        .unwrap();

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let clock = Clock::frozen(now_101015);
    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), clock.clone());
    screener.read_shared_snapshots(shared_data.clone(), Duration::from_secs(120));

    let wall_confirmed: Screen = serde_json::from_value(json!({
        "id": "QW-CONF",
        "name": "호가벽 확정",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "quote_wall",
            "period": "5m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    }))
    .unwrap();
    let wall_current: Screen = serde_json::from_value(json!({
        "id": "QW-CURR",
        "name": "호가벽 현재",
        "markets": [],
        "exclude": [],
        "minuteBars": "current",
        "conditions": [{
            "kind": "quote_wall",
            "period": "5m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    }))
    .unwrap();
    let totals_flip: Screen = serde_json::from_value(json!({
        "id": "QT-FLIP",
        "name": "총잔량 전환",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "quote_totals",
            "period": "5m",
            "recentBars": 1,
            "mode": "to_buy",
            "minRatio": 1.5,
            "minTotalWon": null
        }]
    }))
    .unwrap();

    let lag_wall = screener.run_shared(&wall_confirmed).await.unwrap();
    assert!(lag_wall.rows.is_empty(), "수위선 10:08이라 10:05 5분봉은 아직 확정되지 않았다");
    assert_eq!(lag_wall.minute_basis.as_ref().and_then(|b| b.quote_watermark), Some(server::api::UnixSeconds(kst(today, 10, 8, 0).unix())));

    let curr_wall = screener.run_shared(&wall_current).await.unwrap();
    assert_eq!(curr_wall.rows.len(), 1);
    assert_eq!(curr_wall.rows[0].symbol.0, "500001");
    assert_eq!(curr_wall.rows[0].matched_at.map(|t| t.0), Some(kst(today, 10, 10, 0).unix()));

    qwriter
        .append_cell(
            "500001",
            10 * 60 + 9,
            10 * 3600 + 9 * 60 + 59,
            QuoteCell { ask_price_won: 20_500, ask_qty: 10_000, bid_price_won: 19_900, bid_qty: 10_000, tot_ask: 20_000, tot_bid: 80_000 },
        )
        .unwrap();
    shared_data.poll_once(&shared_dir).await;

    let ready_wall = screener.run_shared(&wall_confirmed).await.unwrap();
    assert_eq!(ready_wall.rows.len(), 1);
    assert_eq!(ready_wall.rows[0].symbol.0, "500001");
    assert_eq!(ready_wall.rows[0].matched_at.map(|t| t.0), Some(kst(today, 10, 5, 0).unix()));
    assert_eq!(ready_wall.minute_basis.as_ref().and_then(|b| b.quote_watermark), Some(server::api::UnixSeconds(kst(today, 10, 9, 0).unix())));

    let ready_totals = screener.run_shared(&totals_flip).await.unwrap();
    assert_eq!(ready_totals.rows.len(), 1);
    assert_eq!(ready_totals.rows[0].symbol.0, "500001");
    assert_eq!(ready_totals.rows[0].matched_at.map(|t| t.0), Some(kst(today, 10, 5, 0).unix()));

    let ratio_breakout: Screen = serde_json::from_value(json!({
        "id": "QR-DOWN",
        "name": "호가비 하향 돌파",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "quote_ratio",
            "period": "5m",
            "recentBars": 1,
            "test": {"kind": "breakout", "value": 1.0, "direction": "down"},
            "minTotalWon": null
        }]
    }))
    .unwrap();
    let ready_ratio = screener.run_shared(&ratio_breakout).await.unwrap();
    assert_eq!(ready_ratio.rows.len(), 1);
    assert_eq!(ready_ratio.rows[0].symbol.0, "500001");
    assert_eq!(ready_ratio.rows[0].matched_at.map(|t| t.0), Some(kst(today, 10, 5, 0).unix()));

    clock.jump(130);
    let now_stale = clock.now().unix();
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now_stale, now_stale, Vec::new()),
        SnapshotBody {
            closing: false,
            requested: 2,
            missing: 0,
            indices: vec![],
            stocks: vec![
                snapshot_row("500001", today, 20_600, now_stale),
                snapshot_row("500002", today, 20_000, now_stale),
            ],
        },
    )
    .unwrap();
    let mut fresh_mins = BTreeMap::new();
    fresh_mins.insert(10 * 60 + 12, bar_ohlc("500001", 10 * 60 + 12, 20_600.0, 20_700.0, 20_500.0, 20_650.0, 10 * 3600 + 12 * 60 + 20));
    shared_data.minutes.publish_krx_bars(today, [(StockCode::parse("500001").unwrap(), fresh_mins)]);
    shared_data.poll_once(&shared_dir).await;

    let stale_err = screener.run_shared(&wall_confirmed).await.unwrap_err();
    let stale_resp = axum::response::IntoResponse::into_response(stale_err);
    assert_eq!(stale_resp.status(), axum::http::StatusCode::CONFLICT);
    let stale_bytes = http_body_util::BodyExt::collect(stale_resp.into_body()).await.unwrap().to_bytes();
    let stale_json: Value = serde_json::from_slice(&stale_bytes).unwrap();
    assert_eq!(stale_json["error"]["reason"], json!("stale_data"));
}

#[tokio::test]
#[ignore]
async fn a_quote_minute_screen_over_4000_stocks_finishes_within_the_time_budget() {
    let days = last_open_days(12, day(2026, 12, 3));
    let stored_days = &days[..days.len() - 1];
    let prev = *stored_days.last().unwrap();
    let today = *days.last().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();

    let stock_count = 4_000_usize;
    let codes: Vec<StockCode> = (0..stock_count).map(|i| StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap()).collect();
    let listing: Vec<ScreenerListing> = codes
        .iter()
        .map(|&code| ScreenerListing {
            code,
            name: format!("종목{}", code.as_str()),
            listed_on: Some(days[0]),
            excludable_as: vec![],
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(stored_days).unwrap();
    let mk_daily = || {
        stored_days
            .iter()
            .map(|&d| {
                let p = Price::from_centi(20_000 * 100).unwrap();
                DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(20) }
            })
            .collect::<Vec<_>>()
    };
    let writes: Vec<Write> = codes.iter().map(|&code| Write::Replace { code, bars: mk_daily() }).collect();
    store.write(&writes).unwrap();
    store.set_last_day(prev).unwrap();

    let now = kst(today, 10, 30, 15);
    let shared_dir = dir.path().join("shared");
    let snap_rows: Vec<SnapshotRow> = codes.iter().map(|c| snapshot_row(c.as_str(), today, 20_500, now.unix())).collect();
    write_snapshot(
        &shared_dir,
        Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()),
        SnapshotBody { closing: false, requested: stock_count as u32, missing: 0, indices: vec![], stocks: snap_rows },
    )
    .unwrap();

    let shared_data = SharedData::new();
    shared_data.enable(shared_dir.clone());
    shared_data.poll_once(&shared_dir).await;

    let mut live_bars = Vec::with_capacity(stock_count);
    let mut live_quotes = Vec::with_capacity(stock_count);
    for (idx, &code) in codes.iter().enumerate() {
        let mut bm = BTreeMap::new();
        let mut qm = BTreeMap::new();
        for step in 0..18_u16 {
            let m = 9 * 60 + step * 5;
            let o = 20_000.0;
            let h = if idx % 20 == 0 && step == 17 { 20_600.0 } else { 20_200.0 };
            bm.insert(
                m,
                MinuteBar {
                    symbol: code.as_str().to_owned(),
                    instrument: MinuteInstrument::Stock,
                    venue: Some(MinuteVenue::Krx),
                    minute: m,
                    open: o,
                    high: h,
                    low: 19_900.0,
                    close: 20_100.0,
                    volume: 500,
                    value: 10_050_000,
                    trades: 5,
                    first_sec: u32::from(m) * 60,
                    last_sec: u32::from(m) * 60 + 290,
                },
            );
            qm.insert(
                m,
                server::shared_data::QuoteCell {
                    ask_price_won: 20_500,
                    ask_qty: 10_000,
                    bid_price_won: 19_800,
                    bid_qty: 10_000,
                    tot_ask: if step % 2 == 0 { 80_000 } else { 20_000 },
                    tot_bid: if step % 2 == 0 { 20_000 } else { 80_000 },
                },
            );
        }
        live_bars.push((code, bm));
        live_quotes.push((code, qm));
    }
    shared_data.minutes.publish_krx_bars(today, live_bars);
    shared_data.quote_cells.publish_cells(today, Some(10 * 60 + 30), live_quotes);

    let closed_days = &stored_days[stored_days.len().saturating_sub(10)..];
    let bars_per_day = 77_usize;
    let total_closed = closed_days.len() * bars_per_day;
    let closed_stocks: Vec<ClosedStockBars> = codes
        .iter()
        .map(|&code| {
            let mut starts = Vec::with_capacity(total_closed);
            for &d in closed_days {
                let mid = KstTime::from_kst_civil(d, TimeOfDay::MIDNIGHT).unix();
                for b in 0..bars_per_day {
                    starts.push(mid + (9 * 60 + (b as i64) * 5) * 60);
                }
            }
            ClosedStockBars {
                code,
                bar_starts: starts,
                open_won: vec![20_000; total_closed],
                high_won: vec![20_200; total_closed],
                low_won: vec![19_800; total_closed],
                close_won: vec![20_100; total_closed],
                volume: vec![300; total_closed],
                value_won: vec![6_030_000; total_closed],
            }
        })
        .collect();
    let closed_ed = ClosedPeriodEdition::from_stocks(MinutePeriod::M5, Some(prev), closed_stocks);

    let mut qdays = Vec::with_capacity(closed_days.len());
    for &d in closed_days {
        let mut per_stock = BTreeMap::new();
        for &code in &codes {
            let mut qm = BTreeMap::new();
            for b in 0..bars_per_day {
                let m = 9 * 60 + (b as u16) * 5;
                qm.insert(
                    m,
                    server::shared_data::QuoteCell {
                        ask_price_won: 20_500,
                        ask_qty: 10_000,
                        bid_price_won: 19_800,
                        bid_qty: 10_000,
                        tot_ask: 50_000,
                        tot_bid: 30_000,
                    },
                );
            }
            per_stock.insert(code.as_str().to_owned(), qm);
        }
        qdays.push(server::shared_data::aggregate_quote_day(d, server::shared_data::ClosedMinutePeriod::M5, &per_stock, now.unix()));
    }

    let provider = Arc::new(MemoryClosedProvider::default().with_edition(closed_ed).with_quote_days(MinutePeriod::M5, qdays));
    let screener = server::shared_reads::shared_screener(store, Arc::new(server::symbols::SymbolDirectory::default()), Clock::frozen(now));
    screener.read_shared_snapshots(shared_data, Duration::from_secs(120));
    screener.set_closed_minute_provider(provider);

    let wall_screen: Screen = serde_json::from_value(json!({
        "id": "PERF-WALL",
        "name": "4000종목 호가벽",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "quote_wall",
            "period": "5m",
            "recentBars": 3,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    }))
    .unwrap();
    let totals_screen: Screen = serde_json::from_value(json!({
        "id": "PERF-TOT",
        "name": "4000종목 총잔량 전환",
        "markets": [],
        "exclude": [],
        "conditions": [{
            "kind": "quote_totals",
            "period": "5m",
            "recentBars": 3,
            "mode": "to_buy",
            "minRatio": 1.5,
            "minTotalWon": 100_000_000
        }]
    }))
    .unwrap();

    let t0 = std::time::Instant::now();
    let wall_res = screener.run_shared(&wall_screen).await.unwrap();
    let wall_cold_ms = t0.elapsed().as_millis();
    assert_eq!(wall_res.rows.len(), 200);

    let t1 = std::time::Instant::now();
    let totals_res = screener.run_shared(&totals_screen).await.unwrap();
    let totals_cold_ms = t1.elapsed().as_millis();
    assert_eq!(totals_res.rows.len(), stock_count);

    let t2 = std::time::Instant::now();
    let wall_warm = screener.run_shared(&wall_screen).await.unwrap();
    let wall_warm_ms = t2.elapsed().as_millis();
    assert_eq!(wall_warm.rows.len(), 200);

    println!("4000종목 5분봉 호가벽 cold={wall_cold_ms}ms warm={wall_warm_ms}ms / 총잔량전환 cold={totals_cold_ms}ms");
    assert!(wall_cold_ms < 2_000, "호가벽 4000종목 cold 판정이 너무 느리다: {wall_cold_ms}ms");
    assert!(totals_cold_ms < 2_000, "총잔량 4000종목 cold 판정이 너무 느리다: {totals_cold_ms}ms");
}

#[tokio::test]
async fn a_minute_condition_leaves_the_rank_places_of_stocks_it_drops_as_uncovered_untouched() {
    let days = last_open_days(10, day(2026, 12, 3));
    let today = *days.last().unwrap();
    let stored = days[..days.len() - 1].to_vec();
    let flat_stock = |code: &str, market_code: &str| KrxStock {
        code: code.into(),
        name: format!("가상{code}"),
        market_code: market_code.into(),
        company_class_name: String::new(),
        reg_day: stored[0],
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: stored.iter().map(|&d| flat_bar(d, 10_000)).collect(),
    };
    let stocks = vec![flat_stock("300001", "0"), flat_stock("300002", "8"), flat_stock("300003", "0")];
    let (dir, fake) = prepare_store_and_server(stocks, stored, days).await;
    let shared = dir.path().join("shared");
    let now = kst(today, 10, 5, 5).unix();
    let traded = |code: &str, million_won: u64| SnapshotRow { traded_million_won: million_won, ..snapshot_row(code, today, 10_000, now) };
    let stocks = vec![traded("300001", 300), traded("300002", 500), traded("300003", 100)];
    write_snapshot(&shared, Header::new(DataKind::SnapshotKrx, today, now, now, Vec::new()), SnapshotBody { closing: false, requested: 3, missing: 0, stocks, indices: vec![] }).unwrap();
    write_minute_feed(&shared, today, &[minute_bar("300001", 10 * 60, 10_000.0, 80, 800_000, 10 * 3600 + 4 * 60 + 55)]);
    let server = Server::spawn_with(
        &fake,
        &dir.path().join("run/server.lock"),
        dir.path(),
        &[("VALLY_CLOCK_START", OsStr::new(&at(today, "100505"))), ("VALLY_SHARED_DATA_DIR", shared.as_os_str()), ("VALLY_SHARED_DATA_POLL_MILLIS", OsStr::new("20"))],
    );
    let rank = json!({"kind": "rank", "by": "traded_value", "within": 3});
    let minute = json!({"kind": "value_range", "period": "5m", "recentBars": 1, "field": "traded_value", "min": 500_000.0, "max": null});
    let screen = |conditions: Vec<Value>| json!({"id": "M3", "name": "순위와 분봉", "markets": [], "exclude": [], "minuteBars": "current", "conditions": conditions});
    let places = |body: &Value| -> Value { Value::Object(body["rows"].as_array().unwrap().iter().map(|r| (r["symbol"].as_str().unwrap().to_owned(), r["ranks"]["traded_value"].clone())).collect()) };

    let mut rank_only = Value::Null;
    for _ in 0..200 {
        let (status, body) = post_run(&server, &screen(vec![rank.clone()])).await;
        if status == 200 {
            rank_only = body;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(places(&rank_only), json!({"300001": 2, "300002": 1, "300003": 3}), "{rank_only}");
    let (status, with_minute) = post_run(&server, &screen(vec![rank, minute])).await;
    assert_eq!(status, 200, "{with_minute}");
    assert_eq!(with_minute["excluded"]["minuteUncovered"], json!(1), "분봉이 없는 ETF는 결과에서 빠진다");
    assert_eq!(places(&with_minute), json!({"300001": 2}), "빠진 ETF도 순위 자리는 차지한다: {with_minute}");
    server.stop().await;
}
