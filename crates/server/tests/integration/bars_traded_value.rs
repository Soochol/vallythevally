use crate::common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{ScriptedTransport, Server};
use domain::{BarSession, Feed, IndexCode, KstDate, KstTime, Market, Period, Price, SeriesKey, StockCode, Symbol, SymbolInfo, SymbolKind, Venue, Volume};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::api::ServerMessage;
use server::bars::BarService;
use server::config::Secret;
use server::kiwoom::api::ApiId;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market::SubId;
use server::market::hub::{HubHandle, MarketHub};
use server::market::outbox::Outbox;
use server::market_source::stream::{Exchange, RealTick, StreamEvent};
use server::symbols::{Directory, SymbolDirectory};
use tokio::sync::mpsc;

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn static_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dir = root.join("dist");
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
    dir
}

async fn bars_of(client: &reqwest::Client, base: &str, query: &str) -> Vec<Value> {
    let resp = client.get(format!("{base}/api/bars?{query}")).send().await.unwrap();
    let body: Value = serde_json::from_str(&resp.text().await.unwrap()).unwrap();
    body["bars"].as_array().unwrap_or_else(|| panic!("{body}")).clone()
}

fn newest_traded(bars: &[Value]) -> Option<u64> {
    bars.last().unwrap().get("a").map(|a| a.as_u64().unwrap())
}

#[tokio::test]
async fn api_bars_carry_the_traded_value_in_won_only_where_kiwoom_reports_it() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10081", 200, fixture("ka10081_005930_AL"));
    fake.respond_with("ka10082", 200, fixture("ka10082_005930_AL"));
    fake.respond_with("ka10083", 200, fixture("ka10083_005930_AL"));
    fake.respond_with("ka20006", 200, fixture("ka20006_001"));
    fake.respond_with("ka20007", 200, fixture("ka20007_001"));
    fake.respond_with("ka10080", 200, json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": [
        {"cntr_tm": "20261106153000", "open_pric": "70000", "high_pric": "70000", "low_pric": "70000", "cur_prc": "70000", "trde_qty": "100", "trde_prica": "7"}
    ]}));
    let tmp = tempfile::tempdir().unwrap();
    let server = Server::spawn_with(&fake, &tmp.path().join("run/server.lock"), &static_dir(tmp.path()), &[("VALLY_SCREENER_MODE", std::ffi::OsStr::new("copy"))]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();

    for (query, won) in [
        ("symbol=005930&period=D", 10_534_607_000_000),
        ("symbol=005930&period=W", 35_857_157_390_588),
        ("symbol=005930&period=M", 137_832_449_122_528),
        ("symbol=IDX:001&period=D", 28_982_905_000_000),
        ("symbol=IDX:001&period=W", 106_995_734_000_000),
    ] {
        assert_eq!(newest_traded(&bars_of(&client, &base, query).await), Some(won), "{query}");
    }
    let minutes = bars_of(&client, &base, "symbol=005930&period=1m&venue=krx").await;
    assert!(!minutes.is_empty() && minutes.iter().all(|bar| bar.get("a").is_none()), "{minutes:?}");
    server.stop().await;
}

#[tokio::test]
async fn api_bars_leave_out_a_traded_value_that_is_zero_or_empty_while_volume_is_not() {
    let row = |dt: &str, volume: &str, traded: &str| json!({"dt": dt, "open_pric": "70000", "high_pric": "70000", "low_pric": "70000", "cur_prc": "70000", "trde_qty": volume, "trde_prica": traded});
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10081", 200, json!({"return_code": 0, "return_msg": "정상", "stk_dt_pole_chart_qry": [
        row("20261106", "100", "7"), row("20261105", "100", "0"), row("20261104", "100", ""), row("20261103", "0", "0")
    ]}));
    let tmp = tempfile::tempdir().unwrap();
    let server = Server::spawn_with(&fake, &tmp.path().join("run/server.lock"), &static_dir(tmp.path()), &[("VALLY_SCREENER_MODE", std::ffi::OsStr::new("copy"))]);
    let base = format!("http://{}", server.addr().await);
    let bars = bars_of(&common::http_client(), &base, "symbol=005930&period=D").await;
    let traded: Vec<Option<u64>> = bars.iter().map(|bar| bar.get("a").map(|a| a.as_u64().unwrap())).collect();
    assert_eq!(traded, [Some(0), None, None, Some(7_000_000)], "{bars:?}");
    server.stop().await;
}

#[derive(Clone, Copy)]
struct ChartDay {
    dt: &'static str,
    volume: &'static str,
    traded_million: &'static str,
}

impl ChartDay {
    fn row(self) -> Value {
        json!({"dt": self.dt, "open_pric": "70000", "high_pric": "70000", "low_pric": "70000", "cur_prc": "70000", "trde_qty": self.volume, "trde_prica": self.traded_million})
    }
}

const FRIDAY: ChartDay = ChartDay { dt: "20261106", volume: "200", traded_million: "15" };
const MONDAY: ChartDay = ChartDay { dt: "20261109", volume: "100", traded_million: "9" };

#[derive(Clone)]
struct IndexCharts {
    days: Arc<Mutex<Vec<ChartDay>>>,
    asked: Arc<AtomicUsize>,
    stock_days: Arc<Mutex<Vec<ChartDay>>>,
    stock_asked: Arc<AtomicUsize>,
}

impl IndexCharts {
    fn new(days: &[ChartDay]) -> Self {
        let stock_days = Arc::new(Mutex::new(vec![ChartDay { traded_million: "7", ..MONDAY }]));
        IndexCharts { days: Arc::new(Mutex::new(days.to_vec())), asked: Arc::default(), stock_days, stock_asked: Arc::default() }
    }

    fn set_stock(&self, days: &[ChartDay]) {
        *self.stock_days.lock().unwrap() = days.to_vec();
    }

    fn stock_asked(&self) -> usize {
        self.stock_asked.load(Ordering::SeqCst)
    }

    fn set(&self, days: &[ChartDay]) {
        *self.days.lock().unwrap() = days.to_vec();
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

impl Transport for IndexCharts {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let index_rows = || {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.days.lock().unwrap().iter().map(|day| day.row()).collect::<Vec<_>>()
        };
        let stock_rows = || {
            self.stock_asked.fetch_add(1, Ordering::SeqCst);
            self.stock_days.lock().unwrap().iter().map(|day| day.row()).collect::<Vec<_>>()
        };
        let body = if req.api_id == ApiId::Au10001 {
            json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})
        } else {
            match req.api_id.market() {
                Some(ApiId::Ka10081) => json!({"return_code": 0, "stk_dt_pole_chart_qry": stock_rows()}),
                Some(ApiId::Ka10082) => json!({"return_code": 0, "stk_stk_pole_chart_qry": stock_rows()}),
                Some(ApiId::Ka10083) => json!({"return_code": 0, "stk_mth_pole_chart_qry": stock_rows()}),
                Some(ApiId::Ka10080) => json!({"return_code": 0, "stk_min_pole_chart_qry": []}),
                Some(ApiId::Ka20005) => json!({"return_code": 0, "inds_min_pole_qry": [
                    {"cntr_tm": "20261109100000", "open_pric": "70000", "high_pric": "70000", "low_pric": "70000", "cur_prc": "70000", "trde_qty": "100", "trde_prica": "9"}
                ]}),
                Some(ApiId::Ka20006) => json!({"return_code": 0, "inds_dt_pole_qry": index_rows()}),
                Some(ApiId::Ka20007) => json!({"return_code": 0, "inds_stk_pole_qry": index_rows()}),
                Some(ApiId::Ka20008) => json!({"return_code": 0, "inds_mth_pole_qry": index_rows()}),
                Some(ApiId::Ka10095) => json!({"return_code": 0, "atn_stk_infr": []}),
                other => panic!("unexpected api id: {other:?}"),
            }
        };
        let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
        Box::pin(async move { Ok(response) })
    }
}

const SAMSUNG: &str = "005930";

struct LiveBars {
    clock: Clock,
    events: mpsc::Sender<StreamEvent>,
    outbox: Arc<Outbox>,
    _hub: HubHandle,
}

impl LiveBars {
    async fn following(charts: &IndexCharts, start: KstTime, series: &[(&str, Feed, Period)]) -> Self {
        let clock = Clock::fake(start);
        let rest = KiwoomRest::new(Arc::new(charts.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
        let (stream, _desired) = KiwoomStream::detached();
        let (events, rx) = mpsc::channel(64);
        let hub = MarketHub::spawn(bars, Arc::new(stream), rx, clock.clone());
        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        for (id, feed, period) in series {
            hub.subscribe(conn, SubId((*id).into()), SeriesKey::new(*feed, *period, BarSession::All));
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
        let _ = outbox.take(true);
        LiveBars { clock, events, outbox, _hub: hub }
    }

    fn trade(&self, symbol: Symbol, exchange: Option<Exchange>, qty: u64) {
        self.trade_at_won(symbol, exchange, 70_000, qty);
    }

    fn trade_at_won(&self, symbol: Symbol, exchange: Option<Exchange>, won: u64, qty: u64) {
        let received_at = self.clock.now();
        let tick = RealTick {
            symbol,
            hhmmss: received_at.kst_time_of_day(),
            price: Price::from_centi(won * 100).unwrap(),
            qty: Volume(qty),
            exchange,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        };
        self.events.try_send(StreamEvent::Tick { tick, received_at }).unwrap();
    }

    fn index_trade(&self, qty: u64) {
        self.trade(Symbol::Index(IndexCode::KOSPI), None, qty);
    }

    async fn newest_after(&self, wait: Duration) -> HashMap<String, (u64, Option<u64>)> {
        tokio::time::sleep(wait).await;
        self.outbox
            .take(true)
            .messages
            .into_iter()
            .filter_map(|message| match message {
                ServerMessage::Bar { sub, bar, .. } => Some((sub, (bar.v, bar.a))),
                _ => None,
            })
            .collect()
    }
}

const KOSPI: Feed = Feed::Index(IndexCode::KOSPI);
const SOON: Duration = Duration::from_millis(50);

fn monday(h: u32, m: u32, s: u32) -> KstTime {
    kst(KstDate::new(2026, 11, 9).unwrap(), h, m, s)
}

#[tokio::test(start_paused = true)]
async fn live_bars_grow_stock_value_by_trades_and_index_value_by_volume() {
    let charts = IndexCharts::new(&[MONDAY, ChartDay { dt: "20261030", ..FRIDAY }]);
    let code = StockCode::parse(SAMSUNG).unwrap();
    let series = [
        ("stock-day", Feed::Stock(code, Venue::Combined), Period::Day),
        ("index-day", KOSPI, Period::Day),
        ("index-week", KOSPI, Period::Week),
        ("index-month", KOSPI, Period::Month),
        ("index-minute", KOSPI, Period::M1),
    ];
    let live = LiveBars::following(&charts, monday(10, 0, 0), &series).await;
    live.trade(Symbol::Stock(code), Some(Exchange::Krx), 3);
    live.index_trade(3);
    let bars = live.newest_after(SOON).await;
    assert_eq!(bars["stock-day"], (103, Some(7_210_000)));
    assert_eq!(bars["index-day"], (103, Some(9_270_000)));
    assert_eq!(bars["index-week"], (103, Some(9_270_000)));
    assert_eq!(bars["index-month"], (103, Some(9_270_000)));
    assert_eq!(bars["index-minute"], (103, None));
}

#[tokio::test(start_paused = true)]
async fn an_index_day_opened_before_the_market_takes_its_value_from_kiwoom_after_the_open() {
    let charts = IndexCharts::new(&[FRIDAY]);
    let live = LiveBars::following(&charts, monday(8, 50, 0), &[("index-day", KOSPI, Period::Day)]).await;
    live.clock.sleep_until(monday(9, 0, 5)).await;
    let asked_before_open = charts.asked();
    live.index_trade(0);
    assert_eq!(live.newest_after(SOON).await["index-day"], (0, None));

    charts.set(&[ChartDay { traded_million: "", ..MONDAY }, FRIDAY]);
    for _ in 0..20 {
        live.index_trade(1);
        live.newest_after(Duration::from_secs(1)).await;
    }
    assert_eq!(charts.asked() - asked_before_open, 1);

    charts.set(&[MONDAY, FRIDAY]);
    assert_eq!(live.newest_after(Duration::from_secs(30)).await["index-day"], (100, Some(9_000_000)));
    let asked_until_filled = charts.asked();
    live.index_trade(10);
    assert_eq!(live.newest_after(Duration::from_secs(120)).await["index-day"], (110, Some(9_900_000)));
    assert_eq!(charts.asked(), asked_until_filled);
}

#[tokio::test(start_paused = true)]
async fn an_index_day_is_not_asked_again_when_the_broker_never_sends_its_value() {
    let charts = IndexCharts::new(&[ChartDay { traded_million: "", ..FRIDAY }]);
    let live = LiveBars::following(&charts, monday(8, 50, 0), &[("index-day", KOSPI, Period::Day)]).await;
    live.clock.sleep_until(monday(9, 0, 5)).await;
    let asked_before_open = charts.asked();
    live.index_trade(5);
    assert_eq!(live.newest_after(Duration::from_secs(120)).await["index-day"], (5, None));
    assert_eq!(charts.asked(), asked_before_open);
}

fn samsung() -> Feed {
    Feed::Stock(StockCode::parse(SAMSUNG).unwrap(), Venue::Combined)
}

#[tokio::test(start_paused = true)]
async fn a_stock_bar_started_by_a_trade_sums_price_times_quantity_without_asking_again() {
    let charts = IndexCharts::new(&[FRIDAY]);
    charts.set_stock(&[FRIDAY]);
    let series = [("day", samsung(), Period::Day), ("week", samsung(), Period::Week), ("minute", samsung(), Period::M1)];
    let live = LiveBars::following(&charts, monday(8, 50, 0), &series).await;
    live.clock.sleep_until(monday(9, 0, 5)).await;
    let asked_before_open = charts.stock_asked();

    live.trade_at_won(samsung().symbol(), Some(Exchange::Krx), 70_000, 3);
    let first = live.newest_after(SOON).await;
    assert_eq!((first["day"], first["week"], first["minute"]), ((3, Some(210_000)), (3, Some(210_000)), (3, None)));

    live.trade_at_won(samsung().symbol(), Some(Exchange::Nxt), 71_000, 2);
    let second = live.newest_after(SOON).await;
    assert_eq!((second["day"], second["week"], second["minute"]), ((5, Some(352_000)), (5, Some(352_000)), (5, None)));
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert_eq!(charts.stock_asked(), asked_before_open);
}

#[tokio::test(start_paused = true)]
async fn a_stock_bar_that_may_miss_trades_takes_its_value_from_kiwoom_at_most_every_thirty_seconds() {
    let unpriced = ChartDay { traded_million: "", ..MONDAY };
    let charts = IndexCharts::new(&[FRIDAY]);
    charts.set_stock(&[unpriced, FRIDAY]);
    let live = LiveBars::following(&charts, monday(10, 0, 0), &[("day", samsung(), Period::Day)]).await;

    for _ in 0..20 {
        live.trade(samsung().symbol(), Some(Exchange::Krx), 1);
        live.newest_after(Duration::from_secs(1)).await;
    }
    assert_eq!(charts.stock_asked(), 2);

    charts.set_stock(&[MONDAY, FRIDAY]);
    assert_eq!(live.newest_after(Duration::from_secs(30)).await["day"], (120, Some(9_000_000)));
    let asked_until_filled = charts.stock_asked();
    live.trade_at_won(samsung().symbol(), Some(Exchange::Krx), 71_000, 2);
    assert_eq!(live.newest_after(Duration::from_secs(120)).await["day"], (122, Some(9_142_000)));
    assert_eq!(charts.stock_asked(), asked_until_filled);
}
