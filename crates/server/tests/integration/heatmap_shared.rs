use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, Market, Symbol, SymbolInfo, SymbolKind};
use futures::future::BoxFuture;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{HeatmapTheme, HeatmapThemes, Revision, SymbolCode};
use server::app::{ApplicationInputs, application};
use market_time::{Clock, kst};
use server::config::Secret;
use server::heatmap_board::board_within;
use server::heatmap_flow::flow_within;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::shared_data::{Broker, DataKind, FeedWriter, Header, IndexRow, LiveCombinedPrice, LivePricesBody, LiveStockPrices, LiveVenuePrice, MinuteBar, MinuteInstrument, MinuteVenue, SnapshotBody, SnapshotRow, SourceKey, ThemeEntry, ThemesBody, live_price_path, minute_path, price_table, replace_snapshot_at, write_snapshot};
use server::symbols::{Directory, SymbolDirectory};
use tower::ServiceExt;

fn day() -> KstDate {
    KstDate::new(2026, 11, 19).unwrap()
}

fn unix(h: u32, m: u32, s: u32) -> i64 {
    kst(day(), h, m, s).unix()
}

#[derive(Clone, Default)]
struct Kiwoom {
    calls: Arc<Mutex<Vec<(String, String)>>>,
}

impl Kiwoom {
    fn calls_of(&self, api_id: &str) -> Vec<String> {
        self.calls.lock().unwrap().iter().filter(|(api, _)| api == api_id).map(|(_, code)| code.clone()).collect()
    }

    fn total(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
}

fn minute_row(time: &str, close: u64) -> Value {
    json!({"cntr_tm": time, "open_pric": close.to_string(), "high_pric": close.to_string(), "low_pric": close.to_string(), "cur_prc": close.to_string(), "trde_qty": "10"})
}

impl Transport for Kiwoom {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let reply = |body: Value| {
            let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
            Box::pin(async move { Ok(response) }) as BoxFuture<'static, _>
        };
        let api_id = req.api_id.as_str().to_owned();
        if api_id == "au10001" {
            return reply(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"}));
        }
        let body: Value = serde_json::from_str(req.body.expose()).unwrap();
        let raw_codes: Vec<String> = body["stk_cd"].as_str().or(body["inds_cd"].as_str()).unwrap_or("").split('|').map(str::to_owned).collect();
        let code = raw_codes.iter().map(|c| c.split('_').next().unwrap()).collect::<Vec<_>>().join(",");
        self.calls.lock().unwrap().push((api_id.clone(), code));
        match api_id.as_str() {
            "ka10095" => reply(json!({"return_code": 0, "return_msg": "정상적으로 처리되었습니다", "atn_stk_infr": raw_codes.iter().map(|c| kiwoom_quote_row(c)).collect::<Vec<_>>()})),
            "ka10080" => {
                let rows = [("20261119090300", 10_500), ("20261119090000", 10_500), ("20261118153000", 10_000)].map(|(time, close)| minute_row(time, close));
                reply(json!({"return_code": 0, "return_msg": "정상적으로 처리되었습니다", "stk_min_pole_chart_qry": rows}))
            }
            "ka90001" => reply(json!({"return_code": 0, "thema_grp": []})),
            "ka20006" => {
                let rows = [("20261119", "270000"), ("20261118", "260000")].map(|(dt, close)| json!({"dt": dt, "cur_prc": close, "open_pric": close, "high_pric": close, "low_pric": close, "trde_qty": "5", "trde_prica": "9"}));
                reply(json!({"return_code": 0, "return_msg": "정상적으로 처리되었습니다", "inds_dt_pole_qry": rows}))
            }
            _ => reply(json!({"return_code": 0})),
        }
    }
}

fn kiwoom_quote_row(raw: &str) -> Value {
    json!({"stk_cd": raw, "stk_nm": raw, "cur_prc": "77000", "base_pric": "70000", "pred_pre": "7000", "pred_pre_sig": "2", "flu_rt": "0", "trde_qty": "100",
           "trde_prica": "900", "open_pric": "1", "high_pric": "1", "low_pric": "1", "close_pric": "1", "cntr_tm": "100000", "dt": "20261119", "upl_pric": "1", "lst_pric": "1"})
}

struct Harness {
    state: Arc<AppState>,
    rest: KiwoomRest,
    app: Router,
    kiwoom: Kiwoom,
    shared: PathBuf,
    _tmp: tempfile::TempDir,
}

const LISTED: [(&str, &str, bool); 5] = [("005930", "삼성전자", true), ("000660", "SK하이닉스", true), ("042700", "한미반도체", false), ("069500", "KODEX 200", false), ("035420", "NAVER", true)];

impl Harness {
    async fn start(shared: bool) -> Harness {
        let clock = Clock::fake(kst(day(), 10, 1, 0));
        let kiwoom = Kiwoom::default();
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(Arc::new(kiwoom.clone()), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let info = |(code, name, nxt_enabled): &(&str, &str, bool)| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: (*name).to_owned(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: *nxt_enabled };
        symbols.replace(Directory::build(LISTED.iter().map(info).collect()));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let state = application(ApplicationInputs { rest: rest.clone(), clock: clock.clone(), symbols, db, screener_store: store, stream: (stream, events), static_dir: tmp.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(Access::Open);
        let shared_dir = tmp.path().join("shared");
        if shared {
            state.shared_data.enable(shared_dir.clone());
        }
        Harness { app: router(state.clone()), state, rest, kiwoom, shared: shared_dir, _tmp: tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn send(&self, method: &str, uri: &str, body: Option<Value>) -> (u16, Value) {
        let request = Request::builder().method(method).uri(uri).header("content-type", "application/json");
        let request = request.body(body.map_or_else(Body::empty, |b| Body::from(b.to_string()))).unwrap();
        let response = self.app.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }

    async fn themes(&self, themes: Value) {
        let (status, body) = self.send("PUT", "/api/heatmap/themes", Some(json!({"themes": themes, "revision": 1}))).await;
        assert_eq!(status, 200, "{body}");
    }

    async fn ok(&self, uri: &str) -> Value {
        let (status, body) = self.send("GET", uri, None).await;
        assert_eq!(status, 200, "{uri}: {body}");
        body
    }
}

fn sources() -> Vec<SourceKey> {
    vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]
}

fn row(code: &str, current: u64, base: u64, traded_million: u64) -> SnapshotRow {
    SnapshotRow { code: code.into(), day: "20261119".into(), current_won: current, base_won: base, open_won: base, high_won: current.max(base), low_won: current.min(base), volume: 100, traded_million_won: traded_million, traded_at: Some(unix(9, 59, 0)) }
}

fn kospi() -> IndexRow {
    IndexRow { code: "001".into(), name: "코스피".into(), level: 2_650.0, change_rate: 1.0, trade_million_won: 0 }
}

fn write_board(dir: &Path, kind: DataKind, as_of: i64, stocks: Vec<SnapshotRow>, indices: Vec<IndexRow>) {
    let requested = stocks.len() as u32;
    write_snapshot(dir, Header::new(kind, day(), as_of, as_of, sources()), SnapshotBody { closing: false, requested, missing: 0, stocks, indices }).unwrap();
}

fn write_boards(dir: &Path) {
    write_board(dir, DataKind::SnapshotKrx, unix(10, 0, 0), vec![row("005930", 51_000, 50_000, 5_000), row("000660", 109_000, 100_000, 50), row("042700", 99_000, 100_000, 30)], vec![kospi()]);
    write_board(dir, DataKind::SnapshotCombined, unix(10, 0, 30), vec![row("005930", 51_000, 50_000, 5_000), row("000660", 109_000, 100_000, 50), row("042700", 98_000, 100_000, 30)], vec![kospi()]);
    write_board(dir, DataKind::SnapshotNxt, unix(10, 0, 45), vec![row("005930", 51_500, 50_000, 700)], vec![kospi()]);
}

fn bar(symbol: &str, venue: Option<MinuteVenue>, minute: u16, close: f64, value: i64, first_sec: u32, last_sec: u32) -> MinuteBar {
    let instrument = if venue.is_some() { MinuteInstrument::Stock } else { MinuteInstrument::Index };
    MinuteBar { symbol: symbol.into(), instrument, venue, minute, open: close, high: close, low: close, close, volume: 10, value, trades: 1, first_sec, last_sec }
}

fn write_minutes(dir: &Path, key: &str, bars: &[MinuteBar]) {
    let header = Header::new(DataKind::Minute, day(), unix(10, 0, 0), unix(10, 0, 0), sources());
    let mut writer = FeedWriter::open_at(&minute_path(dir, "20261119", key), header).unwrap();
    for bar in bars {
        writer.append(bar).unwrap();
    }
    writer.sync().unwrap();
}

fn krx(symbol: &str, minute: u16, close: f64, value: i64, first_sec: u32, last_sec: u32) -> MinuteBar {
    bar(symbol, Some(MinuteVenue::Krx), minute, close, value, first_sec, last_sec)
}

fn write_two_key_minutes(dir: &Path) {
    write_minutes(
        dir,
        "collect-01",
        &[
            krx("005930", 540, 50_500.0, 1_000_000, 32_400, 32_430),
            krx("005930", 544, 51_000.0, 2_000_000, 32_640, 32_680),
            krx("005930", 545, 51_500.0, 500_000, 32_700, 32_710),
            krx("000660", 541, 101_000.0, 10_000_000, 32_460, 32_490),
            bar("001", None, 541, 2_680.0, 0, 32_460, 32_490),
            bar("005930", Some(MinuteVenue::Nxt), 541, 51_500.0, 700_000, 32_460, 32_490),
            bar("042700", Some(MinuteVenue::Combined), 541, 99_000.0, 1_000_000, 32_460, 32_490),
        ],
    );
    write_minutes(dir, "collect-02", &[krx("005930", 545, 52_000.0, 700_000, 32_720, 32_740), krx("000660", 546, 98_000.0, 5_000_000, 32_760, 32_790)]);
}

fn rounded(rate: f64) -> f64 {
    (rate * 10_000.0).round() / 10_000.0
}

fn query(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

fn chip_theme() -> Value {
    json!([{"id": "CHIP", "name": "반도체", "symbols": ["005930", "000660", "042700", "999990"]}])
}

#[tokio::test]
async fn the_board_reads_each_venues_snapshot_and_never_calls_kiwoom() {
    let h = Harness::start(true).await;
    h.themes(chip_theme()).await;
    write_boards(&h.shared);
    h.poll().await;

    let krx = h.ok("/api/heatmap/board?venue=krx").await;
    let chip = &krx["themes"][0];
    let weighted = rounded((2.0 * 5_000.0 + 9.0 * 50.0 - 1.0 * 30.0) / 5_080.0);
    assert_eq!(chip["summary"], json!({"weightedRate": weighted, "tradedMillionWon": 5_080, "rising": 2, "flat": 0, "falling": 1, "leader": "000660"}));
    assert_eq!(
        chip["members"],
        json!([
            {"symbol": "005930", "name": "삼성전자", "price": 51_000.0, "changeRate": 2.0, "tradedMillionWon": 5_000},
            {"symbol": "000660", "name": "SK하이닉스", "price": 109_000.0, "changeRate": 9.0, "tradedMillionWon": 50},
            {"symbol": "042700", "name": "한미반도체", "price": 99_000.0, "changeRate": -1.0, "tradedMillionWon": 30},
        ])
    );
    assert_eq!(chip["missing"], json!(["999990"]));
    assert_eq!(krx["asOf"], unix(10, 0, 0));

    let nxt = h.ok("/api/heatmap/board?venue=nxt").await;
    let members = &nxt["themes"][0]["members"];
    assert_eq!(members[0], json!({"symbol": "005930", "name": "삼성전자", "price": 51_500.0, "changeRate": 3.0, "tradedMillionWon": 700}), "NXT 종목은 NXT 판에서");
    assert_eq!(members[1], json!({"symbol": "042700", "name": "한미반도체", "price": 98_000.0, "changeRate": -2.0, "tradedMillionWon": 30}), "NXT 비대상은 통합 판에서");
    assert_eq!(nxt["themes"][0]["missing"], json!(["000660", "999990"]), "NXT 판에 없는 NXT 종목은 빠진 것");
    assert_eq!(nxt["asOf"], unix(10, 0, 45));

    let combined = h.ok("/api/heatmap/board").await;
    assert_eq!(combined["asOf"], unix(10, 0, 30));
    assert_eq!(h.kiwoom.total(), 0);
}

#[tokio::test]
async fn the_kiwoom_source_board_reads_the_shared_theme_file_and_the_server_does_not_collect_it() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    let themes = ThemesBody { themes: vec![ThemeEntry { code: "319".into(), name: "조선".into(), members: vec!["005930".into(), "000660".into()] }] };
    write_snapshot(&h.shared, Header::new(DataKind::KiwoomThemes, day(), unix(8, 31, 0), unix(8, 31, 0), sources()), themes).unwrap();
    h.poll().await;
    server::kiwoom_themes::start_collection(h.state.clone(), h.shared.join("local-catalog"));
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
    tokio::time::sleep(Duration::from_millis(50)).await;

    let board = h.ok("/api/heatmap/board?source=kiwoom&venue=krx").await;
    assert_eq!(board["catalog"], json!({"date": "2026-11-19", "collectedAt": unix(8, 31, 0), "themes": 1, "state": "ready"}));
    assert_eq!(board["themes"][0]["id"], "kiwoom-319");
    assert_eq!(board["themes"][0]["members"].as_array().unwrap().len(), 2);
    assert_eq!(h.kiwoom.total(), 0, "08:30이 지난 10시에도 서버는 테마를 받지 않는다");
}

#[tokio::test]
async fn without_the_variable_the_server_still_collects_the_themes_itself() {
    let h = Harness::start(false).await;
    server::kiwoom_themes::start_collection(h.state.clone(), h._tmp.path().join("catalog"));
    for _ in 0..100 {
        tokio::task::yield_now().await;
        if !h.kiwoom.calls_of("ka90001").is_empty() {
            break;
        }
    }
    assert!(!h.kiwoom.calls_of("ka90001").is_empty());
}

#[tokio::test]
async fn the_public_entry_functions_read_only_the_shared_data() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    write_two_key_minutes(&h.shared);
    h.poll().await;
    let mine = HeatmapThemes { themes: vec![HeatmapTheme { id: "CHIP".into(), name: "반도체".into(), symbols: ["005930", "000660", "IDX:001"].map(|c| SymbolCode(c.into())).to_vec() }], revision: Revision(0) };
    let Ok(board) = board_within(&h.state, &query(&[("venue", "krx")]), mine).await else { panic!("보드를 만들지 못했다") };
    assert_eq!(board.themes[0].members.len(), 3);
    let index = &board.themes[0].members[2];
    assert_eq!((index.symbol.0.as_str(), index.change_rate, index.traded_million_won), ("IDX:001", 1.0, None), "지수 멤버는 스냅샷의 지수 행에서");
    assert_eq!(board.as_of, Some(server::api::UnixSeconds(unix(10, 0, 0))));

    let allowed: HashSet<Symbol> = ["005930", "000660", "035420"].iter().map(|c| Symbol::parse(c).unwrap()).collect();
    let Ok(series) = flow_within(&h.state, &query(&[("symbols", "005930,000660,035420,042700"), ("venue", "krx")]), &allowed).await else { panic!("흐름을 만들지 못했다") };
    assert_eq!(series.used.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), ["005930", "000660"]);
    assert_eq!(series.not_collected, vec![SymbolCode("035420".into())], "분봉이 없는 종목은 채우지 않고 알린다");
    assert_eq!(series.not_in_themes, vec![SymbolCode("042700".into())]);
    assert_eq!(h.kiwoom.total(), 0);
}

#[tokio::test]
async fn the_flow_is_computed_from_trade_sums_across_two_key_files_and_grows_with_the_files() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    write_two_key_minutes(&h.shared);
    h.poll().await;

    let flow = h.ok("/api/heatmap/flow?symbols=005930,000660&venue=krx").await;
    let first = (2.0 * 3_000_000.0 + 1.0 * 10_000_000.0) / 13_000_000.0;
    let second = (4.0 * 4_200_000.0 - 2.0 * 15_000_000.0) / 19_200_000.0;
    assert_eq!(flow["points"], json!([{"t": unix(9, 0, 0), "rate": rounded(first)}, {"t": unix(9, 5, 0), "rate": rounded(second)}]));
    assert_eq!(flow["used"], json!(["005930", "000660"]));
    assert_eq!((flow["missing"].clone(), flow["notCollected"].clone()), (json!([]), json!([])));
    assert_eq!(flow["asOf"], unix(9, 6, 30), "읽은 줄의 가장 늦은 시각");

    write_minutes(&h.shared, "collect-01", &[krx("005930", 550, 53_000.0, 1_000_000, 32_995, 33_020)]);
    let before = h.ok("/api/heatmap/flow?symbols=005930,000660&venue=krx").await;
    assert_eq!(before["points"], flow["points"], "다음 폴링 전에는 그대로");
    h.poll().await;
    let grown = h.ok("/api/heatmap/flow?symbols=005930,000660&venue=krx").await;
    let third = (6.0 * 5_200_000.0 - 2.0 * 15_000_000.0) / 20_200_000.0;
    assert_eq!(grown["points"][2], json!({"t": unix(9, 10, 0), "rate": rounded(third)}));
    assert_eq!(grown["asOf"], unix(9, 10, 20));
    assert_eq!(h.kiwoom.total(), 0);
}

#[tokio::test]
async fn nxt_requests_use_the_nxt_series_and_base_and_non_nxt_symbols_fall_back_to_combined() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    write_two_key_minutes(&h.shared);
    h.poll().await;

    let flow = h.ok("/api/heatmap/flow?symbols=005930&venue=nxt").await;
    assert_eq!(flow["points"], json!([{"t": unix(9, 0, 0), "rate": 3.0}]));
    let fallback = h.ok("/api/heatmap/flow?symbols=042700&venue=nxt").await;
    assert_eq!(fallback["points"], json!([{"t": unix(9, 0, 0), "rate": -1.0}]), "통합 계열 99,000 대 통합 판의 기준가 100,000");
    let index = h.ok("/api/heatmap/flow?symbols=IDX:001").await;
    assert_eq!(index["points"], json!([{"t": unix(9, 0, 0), "rate": rounded((268_000.0 / 262_376.0 - 1.0) * 100.0)}]), "지수의 기준은 행의 수준과 등락률로 거꾸로 구한다");
    assert_eq!(h.kiwoom.total(), 0);
}

#[tokio::test]
async fn the_operator_listener_fills_only_the_symbols_without_collected_minutes_from_kiwoom() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    write_two_key_minutes(&h.shared);
    h.poll().await;

    let flow = h.ok("/api/heatmap/flow?symbols=005930,035420&venue=krx").await;
    assert_eq!(h.kiwoom.calls_of("ka10080"), ["035420"]);
    assert_eq!(h.kiwoom.total(), 1);
    assert_eq!((flow["used"].clone(), flow["notCollected"].clone(), flow["missing"].clone()), (json!(["005930", "035420"]), json!([]), json!([])));
    let first = (2.0 * 3_000_000.0 + 5.0 * 210_000.0) / 3_210_000.0;
    let second = (4.0 * 4_200_000.0 + 5.0 * 210_000.0) / 4_410_000.0;
    assert_eq!(flow["points"], json!([{"t": unix(9, 0, 0), "rate": rounded(first)}, {"t": unix(9, 5, 0), "rate": rounded(second)}]), "키움으로 채운 종목의 가중치도 같은 단위다");
}

#[tokio::test]
async fn a_symbol_never_collected_stays_out_of_the_flow_without_failing_it() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;
    let allowed: HashSet<Symbol> = [Symbol::parse("069500").unwrap()].into();
    let Ok(series) = flow_within(&h.state, &query(&[("symbols", "069500")]), &allowed).await else { panic!("분봉이 없어도 실패가 아니다") };
    assert_eq!((series.points.len(), series.used.len(), series.missing.len()), (0, 0, 0));
    assert_eq!(series.not_collected, vec![SymbolCode("069500".into())]);
    assert_eq!(series.as_of, None);
}

fn write_yesterdays_krx_board(dir: &Path) {
    let yesterday = day().add_days(-1);
    let stocks = vec![SnapshotRow { day: yesterday.yyyymmdd(), ..row("005930", 50_000, 48_000, 5_000) }];
    let body = SnapshotBody { closing: true, requested: 1, missing: 0, stocks, indices: Vec::new() };
    write_snapshot(dir, Header::new(DataKind::SnapshotKrx, yesterday, unix(15, 30, 0) - 86_400, unix(15, 30, 0) - 86_400, sources()), body).unwrap();
}

#[tokio::test]
async fn a_snapshot_of_another_day_never_supplies_todays_previous_close() {
    let h = Harness::start(true).await;
    write_yesterdays_krx_board(&h.shared);
    write_board(&h.shared, DataKind::SnapshotCombined, unix(10, 0, 30), vec![row("005930", 51_000, 50_000, 5_000)], vec![kospi()]);
    write_two_key_minutes(&h.shared);
    h.poll().await;

    let flow = h.ok("/api/heatmap/flow?symbols=005930,IDX:001&venue=krx").await;
    assert_eq!((flow["used"].clone(), flow["missing"].clone()), (json!(["IDX:001"]), json!(["005930"])), "어제 판의 기준가 48,000으로 5.2083%를 내지 않는다");
    assert_eq!(flow["points"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn the_board_keeps_showing_the_last_snapshot_with_its_own_as_of_until_the_next_days_first_one() {
    let h = Harness::start(true).await;
    h.themes(chip_theme()).await;
    write_boards(&h.shared);
    h.poll().await;

    for (days_later, hour) in [(1, 7), (3, 12)] {
        let target = kst(day().add_days(days_later), hour, 0, 0).unix();
        h.state.clock.jump(target - h.state.clock.now().unix());
        let board = h.ok("/api/heatmap/board?venue=krx").await;
        assert_eq!(board["asOf"], unix(10, 0, 0), "{days_later}일 뒤 {hour}시에도 마지막 판의 기준 시각");
        assert_eq!(board["themes"][0]["members"][0], json!({"symbol": "005930", "name": "삼성전자", "price": 51_000.0, "changeRate": 2.0, "tradedMillionWon": 5_000}));
    }
    assert_eq!(h.kiwoom.total(), 0);
}

fn prices(quotes: &Value) -> Vec<(String, f64, String)> {
    quotes.as_array().unwrap().iter().map(|q| (q["symbol"].as_str().unwrap().to_owned(), q["price"].as_f64().unwrap(), q["venue"].as_str().unwrap_or("").to_owned())).collect()
}

fn priced(rows: &[(&str, f64, &str)]) -> Vec<(String, f64, String)> {
    rows.iter().map(|(code, price, venue)| ((*code).to_owned(), *price, (*venue).to_owned())).collect()
}

fn jump_to(h: &Harness, hour: u32, minute: u32) {
    h.state.clock.jump(unix(hour, minute, 0) - h.state.clock.now().unix());
}

#[tokio::test]
async fn quotes_on_a_fresh_board_come_from_the_shared_snapshot_without_calling_kiwoom() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    let quotes = h.ok("/api/quotes?symbols=005930,000660&venue=krx").await;
    assert_eq!(
        quotes[0],
        json!({"symbol": "005930", "price": 51_000.0, "change": 1_000.0, "changeRate": 2.0, "volume": 100, "t": unix(9, 59, 0), "source": "polled", "venue": "krx", "tradedMillionWon": 5_000, "open": 50_000.0, "high": 51_000.0, "low": 50_000.0})
    );
    assert_eq!(prices(&quotes), priced(&[("005930", 51_000.0, "krx"), ("000660", 109_000.0, "krx")]));
    assert_eq!(h.kiwoom.total(), 0);
}

#[tokio::test]
async fn only_symbols_missing_from_the_board_are_asked_of_kiwoom_and_the_answer_keeps_the_request_order() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    let quotes = h.ok("/api/quotes?symbols=035420,005930,069500").await;
    assert_eq!(h.kiwoom.calls_of("ka10095"), ["035420,069500"]);
    assert_eq!(prices(&quotes), priced(&[("035420", 77_000.0, "combined"), ("005930", 51_000.0, "combined"), ("069500", 77_000.0, "combined")]));
}

#[tokio::test]
async fn a_board_older_than_the_limit_while_its_exchange_trades_is_skipped_for_kiwoom() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    jump_to(&h, 10, 2);
    h.ok("/api/quotes?symbols=005930&venue=krx").await;
    assert_eq!(h.kiwoom.total(), 0, "120초 안");
    jump_to(&h, 10, 3);
    let quotes = h.ok("/api/quotes?symbols=005930&venue=krx").await;
    assert_eq!(h.kiwoom.calls_of("ka10095"), ["005930"], "180초 지난 판은 쓰지 않는다");
    assert_eq!(prices(&quotes), priced(&[("005930", 77_000.0, "krx")]));
}

#[tokio::test]
async fn after_its_exchange_closes_todays_last_board_is_used_whatever_its_age() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    jump_to(&h, 18, 30);
    let krx = h.ok("/api/quotes?symbols=005930&venue=krx").await;
    assert_eq!(prices(&krx), priced(&[("005930", 51_000.0, "krx")]), "KRX는 18시에 닫혔다");
    assert_eq!(h.kiwoom.total(), 0);
    h.ok("/api/quotes?symbols=005930").await;
    assert_eq!(h.kiwoom.calls_of("ka10095"), ["005930"], "통합은 20시까지 열려 있어 낡은 판을 쓰지 않는다");

    jump_to(&h, 20, 30);
    let combined = h.ok("/api/quotes?symbols=000660").await;
    assert_eq!(prices(&combined), priced(&[("000660", 109_000.0, "combined")]));
    assert_eq!(h.kiwoom.total(), 1);
}

#[tokio::test]
async fn a_board_of_another_day_is_never_used_for_quotes() {
    let h = Harness::start(true).await;
    write_yesterdays_krx_board(&h.shared);
    h.poll().await;

    let quotes = h.ok("/api/quotes?symbols=005930&venue=krx").await;
    assert_eq!(h.kiwoom.calls_of("ka10095"), ["005930"]);
    assert_eq!(prices(&quotes), priced(&[("005930", 77_000.0, "krx")]));
}

#[tokio::test]
async fn nxt_quotes_read_the_nxt_board_and_symbols_not_on_nxt_read_the_combined_board() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    let quotes = h.ok("/api/quotes?symbols=005930,042700&venue=nxt").await;
    assert_eq!(prices(&quotes), priced(&[("005930", 51_500.0, "nxt"), ("042700", 98_000.0, "combined")]));
    assert_eq!(h.kiwoom.calls_of("ka10095"), Vec::<String>::new());
}

#[tokio::test]
async fn index_quotes_keep_coming_from_the_daily_bars_even_when_the_board_has_the_index() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;

    let quotes = h.ok("/api/quotes?symbols=IDX:001,005930").await;
    assert_eq!(h.kiwoom.calls_of("ka20006"), ["001"], "지수는 판의 행이 아니라 지수 일봉에서");
    assert_eq!(h.kiwoom.calls_of("ka10095"), Vec::<String>::new());
    assert_eq!(quotes[0]["symbol"], "IDX:001");
    assert_eq!((quotes[0]["price"].clone(), quotes[0]["volume"].clone()), (json!(2_700.0), json!(5)), "판의 2,650이 아니라 일봉 종가와 거래량");
}

#[tokio::test]
async fn without_kiwoom_the_symbols_found_on_the_board_are_still_answered() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;
    h.rest.set_access(Access::Closed);

    let quotes = h.ok("/api/quotes?symbols=035420,005930").await;
    assert_eq!(prices(&quotes), priced(&[("005930", 51_000.0, "combined")]), "판 밖 종목만 빠진다");
    let (status, body) = h.send("GET", "/api/quotes?symbols=035420", None).await;
    assert_eq!((status, body["error"]["reason"].as_str()), (503, Some("not_connected")), "찾은 것이 없으면 실패 그대로: {body}");
}

#[tokio::test]
async fn without_kiwoom_nxt_quotes_still_come_from_the_boards_with_the_loaded_symbol_list() {
    let h = Harness::start(true).await;
    write_boards(&h.shared);
    h.poll().await;
    h.rest.set_access(Access::Closed);

    let quotes = h.ok("/api/quotes?symbols=005930,042700&venue=nxt").await;
    assert_eq!(prices(&quotes), priced(&[("005930", 51_500.0, "nxt"), ("042700", 98_000.0, "combined")]));
}

#[tokio::test]
async fn operator_board_falls_back_to_kiwoom_when_shared_dir_has_no_snapshots_while_public_stays_empty_without_kiwoom() {
    let h = Harness::start(true).await;
    h.themes(chip_theme()).await;
    h.poll().await;

    let mine = HeatmapThemes { themes: vec![HeatmapTheme { id: "CHIP".into(), name: "반도체".into(), symbols: ["005930", "000660"].map(|c| SymbolCode(c.into())).to_vec() }], revision: Revision(0) };
    let Ok(public_board) = board_within(&h.state, &query(&[("venue", "krx")]), mine).await else { panic!("공개 보드가 실패했다") };
    assert!(public_board.themes[0].members.is_empty());
    assert_eq!(public_board.as_of, None);
    assert_eq!(h.kiwoom.total(), 0);

    let operator_board = h.ok("/api/heatmap/board?venue=krx").await;
    assert_eq!(operator_board["themes"][0]["members"].as_array().unwrap().len(), 4, "{operator_board}");
    assert_eq!(operator_board["themes"][0]["members"][0]["price"], 77_000.0);
    assert!(!h.kiwoom.calls_of("ka10095").is_empty());
}

#[tokio::test]
async fn operator_flow_falls_back_to_kiwoom_when_minutes_exist_without_snapshots_while_public_calls_nothing() {
    let h = Harness::start(true).await;
    write_two_key_minutes(&h.shared);
    h.poll().await;

    let allowed: HashSet<Symbol> = [Symbol::parse("005930").unwrap()].into();
    let result = flow_within(&h.state, &query(&[("symbols", "005930"), ("venue", "krx")]), &allowed).await;
    assert!(result.is_err());
    assert_eq!(h.kiwoom.total(), 0);

    let flow = h.ok("/api/heatmap/flow?symbols=005930&venue=krx").await;
    assert_eq!(flow["used"], json!(["005930"]), "{flow}");
    assert_eq!(flow["missing"], json!([]), "{flow}");
    assert_eq!(h.kiwoom.calls_of("ka10080"), ["005930"]);
}

#[tokio::test]
async fn operator_nxt_board_reads_kiwoom_for_symbols_whose_combined_snapshot_is_not_ready() {
    let h = Harness::start(true).await;
    h.themes(chip_theme()).await;
    write_board(&h.shared, DataKind::SnapshotNxt, unix(10, 0, 45), vec![row("005930", 51_500, 50_000, 700)], vec![kospi()]);
    h.poll().await;
    assert!(!h.state.shared_data.is_ready(DataKind::SnapshotCombined));
    let board = h.ok("/api/heatmap/board?venue=nxt").await;
    let members: Vec<&str> = board["themes"][0]["members"].as_array().unwrap().iter().map(|m| m["symbol"].as_str().unwrap()).collect();
    assert!(members.contains(&"005930") && members.contains(&"042700"), "{board}");
    assert!(!h.kiwoom.calls_of("ka10095").is_empty());
}

fn live(code: &str, current: u64, base: u64, traded_million: u64) -> LiveStockPrices {
    let trade = LiveVenuePrice { current_won: current, at: unix(10, 0, 50), day_volume: 900 };
    let combined = LiveCombinedPrice { trade, base_won: base, open_won: Some(base), high_won: Some(current), low_won: Some(base), traded_million_won: Some(traded_million) };
    LiveStockPrices { code: code.into(), combined, krx: None, nxt: None }
}

fn venue_price(current: u64) -> Option<LiveVenuePrice> {
    Some(LiveVenuePrice { current_won: current, at: unix(10, 0, 50), day_volume: 900 })
}

fn write_live(dir: &Path, key: &str, stocks: Vec<LiveStockPrices>) {
    let header = Header::new(DataKind::LivePrice, day(), unix(10, 0, 50), unix(10, 0, 50), sources());
    replace_snapshot_at(live_price_path(dir, &day().yyyymmdd(), key), header, LivePricesBody { stocks }).unwrap();
}

fn members(board: &Value) -> Vec<(&str, f64, f64, u64)> {
    board["themes"][0]["members"].as_array().unwrap().iter().map(|m| (m["symbol"].as_str().unwrap(), m["price"].as_f64().unwrap(), m["changeRate"].as_f64().unwrap(), m["tradedMillionWon"].as_u64().unwrap())).collect()
}

#[tokio::test]
async fn the_board_shows_each_venues_live_price_while_quotes_and_the_screener_keep_the_snapshot() {
    let h = Harness::start(true).await;
    h.themes(chip_theme()).await;
    write_boards(&h.shared);
    h.poll().await;
    assert_eq!(members(&h.ok("/api/heatmap/board").await)[0], ("005930", 51_000.0, 2.0, 5_000));

    write_live(&h.shared, "collect-01", vec![LiveStockPrices { krx: venue_price(52_000), ..live("005930", 52_000, 50_000, 5_500) }]);
    write_live(&h.shared, "collect-02", vec![LiveStockPrices { nxt: venue_price(99_500), ..live("042700", 99_500, 100_000, 80) }, live("000660", 111_000, 100_000, 60)]);
    h.poll().await;

    let combined = h.ok("/api/heatmap/board").await;
    assert_eq!(members(&combined), [("005930", 52_000.0, 4.0, 5_500), ("000660", 111_000.0, 11.0, 60), ("042700", 99_500.0, -0.5, 80)]);
    assert_eq!(combined["asOf"], unix(10, 0, 50));
    let krx = h.ok("/api/heatmap/board?venue=krx").await;
    assert_eq!(members(&krx), [("005930", 52_000.0, 4.0, 5_000), ("000660", 109_000.0, 9.0, 50), ("042700", 99_000.0, -1.0, 30)], "KRX 체결만 KRX 값을 바꾸고 거래대금은 시세 그대로");
    let nxt = h.ok("/api/heatmap/board?venue=nxt").await;
    assert_eq!(members(&nxt), [("005930", 51_500.0, 3.0, 700), ("042700", 99_500.0, -0.5, 80)], "NXT 비대상은 통합 값, NXT 대상은 NXT 체결만");

    let Ok(public_board) = board_within(&h.state, &query(&[]), HeatmapThemes { themes: vec![HeatmapTheme { id: "CHIP".into(), name: "반도체".into(), symbols: vec![SymbolCode("005930".into())] }], revision: Revision(0) }).await else { panic!("공개 보드가 실패했다") };
    assert_eq!(public_board.themes[0].members[0].price, 52_000.0);

    for (venue, price) in [("combined", 51_000.0), ("krx", 51_000.0), ("nxt", 51_500.0)] {
        let quotes = h.ok(&format!("/api/quotes?symbols=005930&venue={venue}")).await;
        assert_eq!(prices(&quotes), priced(&[("005930", price, venue)]), "스크리너가 읽는 시세는 전 종목 시세 그대로");
    }
    assert_eq!(h.kiwoom.total(), 0);
}

const WHOLE_MARKET: usize = 4_344;
const THEMES: usize = 52;
const THEME_STOCKS: usize = 453;
const LIVE_STOCKS: usize = 450;
const LIVE_KEYS: usize = 3;
const SAMPLES: usize = 201;

fn market_code(index: usize) -> String {
    format!("{:06}", 100_000 + index)
}

fn on_nxt(index: usize) -> bool {
    index.is_multiple_of(6)
}

fn market_row(index: usize) -> SnapshotRow {
    let base = 1_000 + (index as u64 * 7_919) % 400_000;
    let current = base + (index as u64 * 31) % (base / 10 + 1);
    SnapshotRow { code: market_code(index), day: day().yyyymmdd(), current_won: current, base_won: base, open_won: base, high_won: current, low_won: base, volume: 10_000 + (index as u64 * 104_729) % 9_000_000, traded_million_won: (index as u64 * 1_299_709) % 500_000, traded_at: Some(unix(9, 59, 0)) }
}

fn market_live(index: usize, tick: u64) -> LiveStockPrices {
    let row = market_row(index);
    let trade = LiveVenuePrice { current_won: row.current_won + tick, at: unix(10, 0, 50), day_volume: row.volume + tick };
    let combined = LiveCombinedPrice { trade, base_won: row.base_won, open_won: Some(row.open_won), high_won: Some(row.high_won + tick), low_won: Some(row.low_won), traded_million_won: Some(row.traded_million_won + tick) };
    LiveStockPrices { code: row.code, combined, krx: Some(trade), nxt: on_nxt(index).then_some(trade) }
}

fn write_market_live(dir: &Path, tick: u64) {
    for key in 0..LIVE_KEYS {
        write_live(dir, &format!("collect-{key:02}"), (0..LIVE_STOCKS).filter(|index| index % LIVE_KEYS == key).map(|index| market_live(index, tick)).collect());
    }
}

fn median_and_p95(mut samples: Vec<Duration>) -> String {
    samples.sort_unstable();
    let ms = |at: usize| samples[at].as_secs_f64() * 1_000.0;
    format!("중앙값 {:.2}ms p95 {:.2}ms", ms(samples.len() / 2), ms((samples.len() * 95).div_ceil(100) - 1))
}

async fn board_bytes(app: &Router, encoding: &str) -> Vec<u8> {
    let request = Request::builder().uri("/api/heatmap/board").header("accept-encoding", encoding).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let sent = response.headers().get("content-encoding").map_or("identity", |value| value.to_str().unwrap()).to_owned();
    assert_eq!(sent, encoding);
    response.into_body().collect().await.unwrap().to_bytes().to_vec()
}

#[tokio::test]
#[ignore]
async fn measure_the_board_of_453_stocks_and_the_price_table_rebuild() {
    let h = Harness::start(true).await;
    let info = |index: usize| SymbolInfo { symbol: Symbol::parse(&market_code(index)).unwrap(), name: format!("측정종목{index}"), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: on_nxt(index) };
    h.state.symbols.replace(Directory::build((0..WHOLE_MARKET).map(info).collect()));
    let themes: Vec<Value> = (0..THEMES)
        .map(|theme| json!({"id": format!("T{theme:02}"), "name": format!("측정 테마 {theme}"), "symbols": (0..THEME_STOCKS).filter(|index| index % THEMES == theme).map(market_code).collect::<Vec<_>>()}))
        .collect();
    h.themes(Value::Array(themes)).await;
    for (kind, listed) in [(DataKind::SnapshotKrx, false), (DataKind::SnapshotCombined, false), (DataKind::SnapshotNxt, true)] {
        write_board(&h.shared, kind, unix(10, 0, 30), (0..WHOLE_MARKET).filter(|index| !listed || on_nxt(*index)).map(market_row).collect(), vec![kospi()]);
    }
    write_market_live(&h.shared, 1);
    h.poll().await;

    let board = h.ok("/api/heatmap/board").await;
    let shown: usize = board["themes"].as_array().unwrap().iter().map(|theme| theme["members"].as_array().unwrap().len()).sum();
    assert_eq!((board["themes"].as_array().unwrap().len(), shown, board["asOf"].as_i64()), (THEMES, THEME_STOCKS, Some(unix(10, 0, 50))));

    let raw = board_bytes(&h.app, "identity").await;
    println!("가격표: 통합 {}종목, 실시간 {LIVE_STOCKS}종목(키 {LIVE_KEYS}개), 보드 {THEMES}테마 {shown}칸", h.state.shared_data.price_table(domain::Venue::Combined).unwrap().stocks.len());
    for encoding in ["identity", "gzip", "br"] {
        for _ in 0..10 {
            board_bytes(&h.app, encoding).await;
        }
        let mut samples = Vec::with_capacity(SAMPLES);
        let mut size = 0;
        for _ in 0..SAMPLES {
            let started = std::time::Instant::now();
            size = board_bytes(&h.app, encoding).await.len();
            samples.push(started.elapsed());
        }
        println!("GET /api/heatmap/board {encoding}: {size}바이트, {} ({SAMPLES}회)", median_and_p95(samples));
    }
    println!("zstd 3단계: {}바이트", zstd::encode_all(raw.as_slice(), 3).unwrap().len());

    let data = &h.state.shared_data;
    let live = data.live_prices.current().unwrap();
    let mut samples = Vec::with_capacity(SAMPLES);
    for _ in 0..SAMPLES {
        let started = std::time::Instant::now();
        for venue in domain::Venue::ALL {
            std::hint::black_box(price_table(venue, &data.snapshot(venue).current().unwrap(), Some(&live)));
        }
        samples.push(started.elapsed());
    }
    println!("가격표 세 거래소 다시 만들기: {} ({SAMPLES}회)", median_and_p95(samples));

    let mut samples = Vec::with_capacity(SAMPLES);
    for tick in 0..SAMPLES {
        write_market_live(&h.shared, 2 + tick as u64);
        let started = std::time::Instant::now();
        h.poll().await;
        samples.push(started.elapsed());
    }
    println!("조각이 바뀐 poll_once 한 번(조각 읽기, 가격표 세 개, 다른 자료 확인): {} ({SAMPLES}회)", median_and_p95(samples));
    assert_eq!(h.kiwoom.total(), 0);
}
