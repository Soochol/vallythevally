use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use collector::collect::session::WallClock;
use collector::protocol::KeyName;
use collector::shared::snapshot::SnapshotJob;
use collector::shared::{LiveTapConfig, LiveTapFeed, LiveTapWorker, LoopStats, Market, Slice, spawn_live_tap};
use domain::{KstDate, Venue};
use market_time::{Clock, kst};
use serde_json::{Value, json};
use shared_data::{DataKind, Header, LiveStockPrices, SharedData, SharedDataSettings, SnapshotBody, SnapshotRow, live_price_path, read_own_live_prices, write_snapshot};
use tokio::time::sleep;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use crate::shared_snapshot::{FakeKiwoom, Folder, STOCKS, at, code_of, job_loop, rest_of};

const DATE: u32 = 20261118;

fn key() -> KeyName {
    KeyName::parse("collect-01").unwrap()
}

fn unix(hour: u32, minute: u32, second: u32) -> i64 {
    at(DATE, hour, minute, second).unix()
}

fn unix_on(date: u32, hour: u32, minute: u32, second: u32) -> i64 {
    kst(KstDate::parse_yyyymmdd(&date.to_string()).unwrap(), hour, minute, second).unix()
}

fn trade(code: &str, time: &str, price: &str, change: &str, volume: &str, exchange: &str) -> Value {
    json!({"type": "0B", "item": format!("{code}_AL"), "values": {
        "20": time, "10": price, "11": change, "13": volume, "14": "61", "15": "+10", "16": "+10100", "17": "+12400", "18": "-9900", "9081": exchange
    }})
}

fn frame(entries: &[Value]) -> Utf8Bytes {
    Utf8Bytes::from(json!({"trnm": "REAL", "data": entries}).to_string())
}

fn tap(config: LiveTapConfig, clock: &Clock) -> (LiveTapFeed, LiveTapWorker) {
    spawn_live_tap(config, key(), Arc::new(clock.clone())).unwrap()
}

fn offer(feed: &LiveTapFeed, clock: &Clock, entries: &[Value]) {
    feed.offer_frame(WallClock::now_ms(clock), &frame(entries));
}

async fn record(shared: &Path, date: u32, time: (u32, u32, u32), entries: &[Value]) -> Vec<LiveStockPrices> {
    let clock = Clock::frozen(kst(KstDate::parse_yyyymmdd(&date.to_string()).unwrap(), time.0, time.1, time.2));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(shared.to_path_buf(), &key()), &clock);
    offer(&feed, &clock, entries);
    drop(feed);
    worker.finish().await;
    stored(shared, date)
}

fn stored(shared: &Path, date: u32) -> Vec<LiveStockPrices> {
    read_own_live_prices(shared, &date.to_string(), key().as_str()).map(|body| body.stocks).unwrap_or_default()
}

fn row(code: &str, traded_at: i64) -> SnapshotRow {
    SnapshotRow { code: code.into(), day: DATE.to_string(), current_won: 10_000, base_won: 9_900, open_won: 9_950, high_won: 10_050, low_won: 9_800, volume: 1_000, traded_million_won: 10, traded_at: Some(traded_at) }
}

fn write_venues(shared: &Path, as_of: i64, rows: &[SnapshotRow]) {
    for kind in [DataKind::SnapshotKrx, DataKind::SnapshotCombined, DataKind::SnapshotNxt] {
        let header = Header::new(kind, KstDate::parse_yyyymmdd(&DATE.to_string()).unwrap(), as_of, as_of, Vec::new());
        let body = SnapshotBody { closing: false, requested: rows.len() as u32, missing: 0, stocks: rows.to_vec(), indices: Vec::new() };
        write_snapshot(shared, header, body).unwrap();
    }
}

async fn polled(shared: &Path) -> Arc<SharedData> {
    let data = SharedData::new();
    data.poll_once(shared).await;
    data
}

fn row_of(data: &SharedData, venue: Venue, code: &str) -> SnapshotRow {
    data.price_table(venue).expect("가격표").stocks[code].clone()
}

struct Seen {
    calls: usize,
    per_tick: Vec<usize>,
    tables: Vec<(Venue, usize, SnapshotRow, SnapshotRow)>,
}

impl Seen {
    fn at(&self, venue: Venue) -> &(Venue, usize, SnapshotRow, SnapshotRow) {
        self.tables.iter().find(|(seen, ..)| *seen == venue).expect("거래소마다 표를 본다")
    }
}

async fn a_trading_minute(with_prices: bool) -> Seen {
    let folder = Folder::with_listing(&[DATE]);
    let shared = folder.shared();
    let clock = Clock::fake(at(DATE, 10, 0, 0));
    let fake = FakeKiwoom::new();
    let (job, stats) = (Arc::new(SnapshotJob::default()), LoopStats::default());
    let rest = rest_of(&fake, &clock);
    let snapshots = job_loop(&job, DATE, Slice::WHOLE, Value::Null);
    let data = SharedData::with_clock(clock.clone());
    let poller = data.start(Some(&SharedDataSettings { dir: shared.clone(), poll: Duration::from_secs(1) })).unwrap();
    let mut config = LiveTapConfig::for_shared_dir(shared.clone(), &key());
    if !with_prices {
        config.prices = None;
    }
    let (feed, worker) = tap(config, &clock);
    let traded = code_of(10);
    let quiet = code_of(11);
    let mut tables = Vec::new();
    let scenario = async {
        sleep(Duration::from_secs(5)).await;
        offer(&feed, &clock, &[trade(&traded, "100005", "+12345", "+2345", "5000", "KRX")]);
        sleep(Duration::from_secs(5)).await;
        for venue in Venue::ALL {
            let table = data.price_table(venue).expect("가격표");
            tables.push((venue, table.stocks.len(), table.stocks[&traded].clone(), table.stocks.get(&quiet).unwrap_or(&table.stocks[&traded]).clone()));
        }
        sleep(Duration::from_secs(50)).await;
    };
    let snapshot_key = key();
    tokio::select! {
        _ = snapshots.run(Market::Kiwoom(&rest), &snapshot_key, &shared, &clock, &stats) => {}
        _ = scenario => {}
    }
    poller.abort();
    drop(feed);
    worker.finish().await;
    Seen { calls: fake.total(), per_tick: fake.per_tick(), tables }
}

#[tokio::test(start_paused = true)]
async fn a_live_trade_reaches_the_price_table_within_five_seconds_and_adds_no_kiwoom_request() {
    let with = a_trading_minute(true).await;
    let without = a_trading_minute(false).await;

    let (_, count, traded, quiet) = with.at(Venue::Combined);
    assert_eq!(*count, STOCKS, "표에는 전 종목이 있다");
    assert_eq!(
        (traded.current_won, traded.base_won, traded.open_won, traded.high_won, traded.low_won, traded.volume, traded.traded_million_won, traded.traded_at),
        (12_345, 10_000, 10_100, 12_400, 9_900, 5_000, 61, Some(unix(10, 0, 5)))
    );
    assert_eq!((quiet.current_won, quiet.volume, quiet.traded_at), (10_011, 1_011, Some(unix(10, 0, 0))), "받지 않는 종목은 전 종목 시세의 값");
    let (_, count, traded, _) = with.at(Venue::Krx);
    assert_eq!((*count, traded.current_won, traded.base_won, traded.volume), (STOCKS, 12_345, 10_000, 1_010));
    let (_, count, traded, _) = with.at(Venue::Nxt);
    assert_eq!((*count, traded.current_won), (STOCKS / 2, 10_010), "KRX 체결은 NXT를 바꾸지 않는다");

    assert_eq!(without.at(Venue::Combined).2.current_won, 10_010, "실시간 가격 조각이 없으면 전 종목 시세 그대로");
    assert!(with.calls > 0);
    assert_eq!((with.calls, &with.per_tick), (without.calls, &without.per_tick), "가격표는 키움 조회를 늘리지 않는다");
}

#[tokio::test]
async fn each_exchange_keeps_its_own_last_price_and_missing_day_values_stay_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let mut without_day_values = trade("000660", "100003", "-9800", "-100", "300", "NXT");
    for fid in ["14", "16", "17"] {
        without_day_values["values"].as_object_mut().unwrap().remove(fid);
    }
    without_day_values["values"]["18"] = "0".into();
    let stocks = record(
        tmp.path(),
        DATE,
        (10, 0, 5),
        &[
            trade("005930", "100001", "+10500", "+500", "100", "KRX"),
            trade("005930", "100002", "+10600", "+600", "200", "NXT"),
            trade("005930", "100003", "+10700", "+700", "300", "1"),
            without_day_values,
        ],
    )
    .await;

    let [hynix, samsung] = &stocks[..] else { panic!("{stocks:?}") };
    assert_eq!((samsung.code.as_str(), samsung.combined.trade.current_won, samsung.combined.base_won, samsung.combined.trade.at, samsung.combined.trade.day_volume), ("005930", 10_700, 10_000, unix(10, 0, 3), 300));
    assert_eq!((samsung.combined.open_won, samsung.combined.high_won, samsung.combined.low_won, samsung.combined.traded_million_won), (Some(10_100), Some(12_400), Some(9_900), Some(61)));
    assert_eq!(samsung.krx.map(|price| (price.current_won, price.at)), Some((10_500, unix(10, 0, 1))), "거래소 표시가 없는 체결은 통합만 바꾼다");
    assert_eq!(samsung.nxt.map(|price| (price.current_won, price.at)), Some((10_600, unix(10, 0, 2))));
    assert_eq!((hynix.code.as_str(), hynix.combined.trade.current_won, hynix.combined.base_won, hynix.krx), ("000660", 9_800, 9_900, None));
    assert_eq!((hynix.combined.open_won, hynix.combined.high_won, hynix.combined.low_won, hynix.combined.traded_million_won), (None, None, None, None));
}

#[tokio::test]
async fn frames_that_cannot_make_a_price_are_left_out() {
    let tmp = tempfile::tempdir().unwrap();
    let good = trade("005930", "100001", "+10500", "+500", "100", "KRX");
    let changed = |fid: &str, value: Option<&str>| {
        let mut entry = trade("000660", "100001", "+10500", "+500", "100", "KRX");
        let values = entry["values"].as_object_mut().unwrap();
        match value {
            Some(value) => values.insert(fid.to_owned(), value.into()),
            None => values.remove(fid),
        };
        entry
    };
    let mut nxt_item = good.clone();
    nxt_item["item"] = "000660_NX".into();
    let mut plain_item = good.clone();
    plain_item["item"] = "000660".into();
    let mut bad_code = good.clone();
    bad_code["item"] = "00066_AL".into();
    let stocks = record(
        tmp.path(),
        DATE,
        (10, 0, 5),
        &[
            nxt_item,
            plain_item,
            bad_code,
            changed("11", None),
            changed("11", Some("+10500")),
            changed("11", Some("x")),
            changed("13", None),
            changed("15", Some("0")),
            changed("20", Some("9999")),
            changed("10", Some("0")),
            good,
        ],
    )
    .await;
    assert_eq!(stocks.iter().map(|stock| stock.code.as_str()).collect::<Vec<_>>(), ["005930"]);
}

#[tokio::test]
async fn late_and_future_trades_never_replace_a_newer_price() {
    let tmp = tempfile::tempdir().unwrap();
    let clock = Clock::frozen(at(DATE, 10, 0, 30));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    let stats = worker.price_stats().unwrap();
    offer(&feed, &clock, &[trade("005930", "100010", "+10500", "+500", "500", "KRX")]);
    offer(&feed, &clock, &[trade("005930", "100009", "+10100", "+100", "600", "KRX")]);
    offer(&feed, &clock, &[trade("005930", "100010", "+10200", "+200", "499", "KRX")]);
    offer(&feed, &clock, &[trade("005930", "100131", "+10900", "+900", "900", "KRX")]);
    offer(&feed, &clock, &[trade("000660", "100010", "+10500", "+500", "500", "KRX"), trade("000660", "100010", "+10600", "+600", "501", "NXT")]);
    drop(feed);
    worker.finish().await;

    let stocks = stored(tmp.path(), DATE);
    let [hynix, samsung] = &stocks[..] else { panic!("{stocks:?}") };
    assert_eq!((samsung.combined.trade.current_won, samsung.krx.map(|price| price.current_won)), (10_500, Some(10_500)));
    assert_eq!((hynix.combined.trade.current_won, hynix.krx.map(|price| price.current_won), hynix.nxt.map(|price| price.current_won)), (10_600, Some(10_500), Some(10_600)), "같은 초면 누적 거래량 순서");
    assert_eq!((stats.prices(), stats.out_of_order(), stats.future()), (3, 2, 1));
}

#[tokio::test]
async fn a_restarted_child_continues_from_its_own_file_of_the_day() {
    let tmp = tempfile::tempdir().unwrap();
    record(tmp.path(), DATE, (10, 0, 5), &[trade("005930", "100001", "+10500", "+500", "100", "KRX")]).await;
    let stocks = record(tmp.path(), DATE, (10, 1, 0), &[trade("000660", "100059", "+10100", "+100", "50", "NXT"), trade("005930", "100000", "+10400", "+400", "90", "KRX")]).await;
    assert_eq!(stocks.iter().map(|stock| (stock.code.as_str(), stock.combined.trade.current_won)).collect::<Vec<_>>(), [("000660", 10_100), ("005930", 10_500)]);

    std::fs::write(live_price_path(tmp.path(), &DATE.to_string(), key().as_str()), "{broken").unwrap();
    let stocks = record(tmp.path(), DATE, (10, 2, 0), &[trade("035420", "100159", "+10300", "+300", "10", "KRX")]).await;
    assert_eq!(stocks.iter().map(|stock| stock.code.as_str()).collect::<Vec<_>>(), ["035420"], "깨진 파일은 버리고 새로 쌓는다");
}

fn date_folders(shared: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(shared.join(DataKind::LivePrice.folder())).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_new_day_starts_empty_and_removes_the_older_day_folders() {
    let tmp = tempfile::tempdir().unwrap();
    record(tmp.path(), 20261117, (10, 0, 5), &[trade("000660", "100001", "+10100", "+100", "50", "KRX")]).await;
    let clock = Clock::frozen(at(DATE, 8, 59, 0));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    offer(&feed, &clock, &[trade("005930", "085859", "+10500", "+500", "1", "NXT")]);
    drop(feed);
    worker.finish().await;

    assert_eq!(date_folders(tmp.path()), [DATE.to_string()]);
    let stocks = stored(tmp.path(), DATE);
    assert_eq!(stocks.iter().map(|stock| (stock.code.as_str(), stock.combined.trade.at)).collect::<Vec<_>>(), [("005930", unix_on(DATE, 8, 58, 59))]);
}

#[tokio::test(start_paused = true)]
async fn a_running_child_moves_to_the_new_day_folder_when_the_date_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let clock = Clock::fake(at(20261117, 19, 59, 0));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    offer(&feed, &clock, &[trade("000660", "195859", "+10100", "+100", "50", "NXT")]);
    sleep(Duration::from_secs(3)).await;
    assert_eq!(date_folders(tmp.path()), ["20261117"]);
    clock.jump(13 * 3600);
    offer(&feed, &clock, &[trade("005930", "085900", "+10500", "+500", "1", "NXT")]);
    sleep(Duration::from_secs(3)).await;
    assert_eq!(date_folders(tmp.path()), [DATE.to_string()]);
    assert_eq!(stored(tmp.path(), DATE).iter().map(|stock| stock.code.clone()).collect::<Vec<_>>(), ["005930"]);
    drop(feed);
    worker.finish().await;
}

fn modified(path: &PathBuf) -> SystemTime {
    std::fs::metadata(path).unwrap().modified().unwrap()
}

#[tokio::test(start_paused = true)]
async fn the_file_is_written_every_two_seconds_only_when_a_price_changed_and_a_failed_write_is_tried_again() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join(DataKind::LivePrice.folder());
    std::fs::write(&folder, "not a folder").unwrap();
    let clock = Clock::fake(at(DATE, 10, 0, 5));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    let stats = worker.price_stats().unwrap();
    offer(&feed, &clock, &[trade("005930", "100001", "+10500", "+500", "100", "KRX")]);
    sleep(Duration::from_secs(3)).await;
    assert_eq!(stats.saves(), 0);
    assert!(stats.store_errors() >= 1);

    std::fs::remove_file(&folder).unwrap();
    sleep(Duration::from_secs(2)).await;
    assert_eq!(stored(tmp.path(), DATE).len(), 1);
    assert_eq!(stats.saves(), 1);
    let path = live_price_path(tmp.path(), &DATE.to_string(), key().as_str());
    let written = modified(&path);
    sleep(Duration::from_secs(20)).await;
    assert_eq!((stats.saves(), modified(&path)), (1, written), "바뀐 것이 없으면 다시 쓰지 않는다");
    drop(feed);
    worker.finish().await;
}

#[tokio::test]
async fn a_stock_that_stops_arriving_moves_to_the_next_snapshot_without_any_mark() {
    let tmp = tempfile::tempdir().unwrap();
    write_venues(tmp.path(), unix(10, 0, 0), &[row("005930", unix(9, 59, 0)), row("000660", unix(9, 59, 0))]);
    let clock = Clock::frozen(at(DATE, 10, 0, 5));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    offer(&feed, &clock, &[trade("005930", "100005", "+10500", "+500", "2000", "KRX"), trade("000660", "100005", "+10500", "+500", "2000", "KRX")]);
    feed.on_link(WallClock::now_ms(&clock), false);
    drop(feed);
    worker.finish().await;

    let data = polled(tmp.path()).await;
    assert_eq!(row_of(&data, Venue::Combined, "005930").current_won, 10_500, "시세가 체결보다 오래된 동안은 체결 값");

    let newer = SnapshotRow { current_won: 10_800, ..row("005930", unix(10, 0, 20)) };
    let silent = SnapshotRow { current_won: 10_500, ..row("000660", unix(10, 0, 5)) };
    write_venues(tmp.path(), unix(10, 0, 30), &[newer.clone(), silent.clone()]);
    data.poll_once(tmp.path()).await;
    for venue in [Venue::Combined, Venue::Krx] {
        assert_eq!(row_of(&data, venue, "005930"), newer, "더 새 시세를 오래된 체결이 덮지 않는다");
    }
    assert_eq!(row_of(&data, Venue::Combined, "000660").volume, 2_000, "같은 초의 체결은 한 주기 동안 남는다");

    write_venues(tmp.path(), unix(10, 1, 0), &[newer, silent.clone()]);
    data.poll_once(tmp.path()).await;
    assert_eq!(row_of(&data, Venue::Combined, "000660"), silent);
}

#[tokio::test]
async fn a_krx_trade_that_arrives_after_a_later_nxt_trade_still_updates_krx() {
    let tmp = tempfile::tempdir().unwrap();
    write_venues(tmp.path(), unix(10, 0, 0), &[row("005930", unix(9, 59, 0))]);
    let clock = Clock::frozen(at(DATE, 10, 0, 5));
    let (feed, worker) = tap(LiveTapConfig::for_shared_dir(tmp.path().to_path_buf(), &key()), &clock);
    offer(&feed, &clock, &[trade("005930", "100001", "+10500", "+500", "2000", "KRX")]);
    offer(&feed, &clock, &[trade("005930", "100003", "+10700", "+700", "2200", "NXT")]);
    offer(&feed, &clock, &[trade("005930", "100002", "+10600", "+600", "2100", "KRX")]);
    drop(feed);
    worker.finish().await;
    let data = polled(tmp.path()).await;
    let shown = Venue::ALL.map(|venue| (venue, row_of(&data, venue, "005930").current_won));
    for (venue, won) in shown {
        assert_eq!(won, if venue == Venue::Krx { 10_600 } else { 10_700 }, "{venue:?}");
    }
}
