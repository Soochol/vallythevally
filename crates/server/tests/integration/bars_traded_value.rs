use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::{ScriptedTransport, Server};
use domain::{BarSession, Feed, IndexCode, KstDate, Market, Period, Price, SeriesKey, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Venue, Volume};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::api::{Bar, ServerMessage};
use server::bars::BarService;
use server::config::Secret;
use server::kiwoom::api::ApiId;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market::SubId;
use server::market::hub::MarketHub;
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
    for _ in 0..100 {
        let resp = client.get(format!("{base}/api/bars?{query}")).send().await.unwrap();
        let body: Value = serde_json::from_str(&resp.text().await.unwrap()).unwrap();
        if body["error"]["reason"] != "symbol_list_loading" {
            return body["bars"].as_array().unwrap_or_else(|| panic!("{body}")).clone();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("종목 목록을 받지 못했습니다: {query}");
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

struct DayCharts;

impl Transport for DayCharts {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let body = if req.api_id == ApiId::Au10001 {
            json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})
        } else {
            let row = |dt: &str| json!({"dt": dt, "open_pric": "70000", "high_pric": "70000", "low_pric": "70000", "cur_prc": "70000", "trde_qty": "100", "trde_prica": "7"});
            match req.api_id.market() {
                Some(ApiId::Ka10081) => json!({"return_code": 0, "stk_dt_pole_chart_qry": [row("20261109")]}),
                Some(ApiId::Ka20006) => json!({"return_code": 0, "inds_dt_pole_qry": [row("20261109")]}),
                Some(ApiId::Ka10095) => json!({"return_code": 0, "atn_stk_infr": []}),
                other => panic!("unexpected api id: {other:?}"),
            }
        };
        let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
        Box::pin(async move { Ok(response) })
    }
}

#[tokio::test(start_paused = true)]
async fn the_live_day_bar_grows_from_the_kiwoom_value_and_a_bar_started_by_trades_has_none() {
    let day = KstDate::new(2026, 11, 9).unwrap();
    let clock = Clock::fake(kst(day, 10, 0, 0));
    let rest = KiwoomRest::new(Arc::new(DayCharts), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse("005930").unwrap(), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
    let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
    let (stream, _desired) = KiwoomStream::detached();
    let (events, rx) = mpsc::channel(64);
    let hub = MarketHub::spawn(bars, Arc::new(stream), rx, clock.clone());
    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    let code = StockCode::parse("005930").unwrap();
    let samsung = Feed::Stock(code, Venue::Combined);
    for (id, feed) in [("stock-day", samsung), ("index-day", Feed::Index(IndexCode::KOSPI))] {
        hub.subscribe(conn, SubId(id.into()), SeriesKey::new(feed, Period::Day, BarSession::All));
    }
    tokio::time::sleep(Duration::from_secs(10)).await;
    let _ = outbox.take(true);

    for (symbol, exchange) in [(Symbol::Stock(code), Some(Exchange::Krx)), (Symbol::Index(IndexCode::KOSPI), None)] {
        let tick = RealTick {
            symbol,
            hhmmss: TimeOfDay::hms(10, 0, 0).unwrap(),
            price: Price::from_centi(7_000_000).unwrap(),
            qty: Volume(3),
            exchange,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        };
        events.try_send(StreamEvent::Tick { tick, received_at: clock.now() }).unwrap();
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    let live: Vec<(String, Bar)> = outbox
        .take(true)
        .messages
        .into_iter()
        .filter_map(|message| match message {
            ServerMessage::Bar { sub, bar, .. } => Some((sub, bar)),
            _ => None,
        })
        .collect();
    let traded = |id: &str| live.iter().find(|(sub, _)| sub == id).map(|(_, bar)| (bar.v, bar.a));
    assert_eq!(traded("stock-day"), Some((103, Some(7_210_000))), "{live:?}");
    assert_eq!(traded("index-day"), Some((103, None)), "{live:?}");
}
