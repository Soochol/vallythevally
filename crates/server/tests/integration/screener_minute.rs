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
use server::clock::{Clock, kst};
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
    shared_data.poll_reads(&shared_dir).await;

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
