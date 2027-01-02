use crate::common;

use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;
use std::time::Duration;

use api::admission::GuardSettings;
use api::read_limit::{VISITOR_OPERATOR_READ_BURST, VISITOR_SHARED_READ_BURST};
use api::settings::Settings;
use axum::Router;
use browser_contract::VisitorAccess;
use common::{Harness, Options, TICKET_SEED};
use contract::ticket::{TicketGrant, TicketHolder, TicketSigner, TicketTarget, VisitorAddress};
use domain::{KstDate, KstTime, TimeOfDay};
use futures_util::{SinkExt, StreamExt};
use reqwest::Method;
use shared_data::{Broker, DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
use shared_reads::{QuerySettings, Reads, ReadsConfig};

const DAY: &str = "20261109";
const IP_HEADER: &str = "x-test-client-ip";

pub(crate) struct Front {
    pub(crate) harness: Harness,
    pub(crate) reads: std::sync::Arc<Reads>,
    _shared: tempfile::TempDir,
    _sockets: tempfile::TempDir,
}

fn serve_fake_query_pool(socket: &Path) {
    let listener = tokio::net::UnixListener::bind(socket).unwrap();
    let app = Router::new().fallback(|| async { axum::Json(serde_json::json!({})) });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
}

pub(crate) async fn front(visitor_access: VisitorAccess, client_ip_header: bool) -> Front {
    let shared = tempfile::Builder::new().prefix("api-visitor").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let sockets = tempfile::Builder::new().prefix("vis").tempdir_in("/tmp").unwrap();
    let socket = sockets.path().join("q.sock");
    serve_fake_query_pool(&socket);
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let header = Header::new(DataKind::Symbols, day, 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let row = ListedRow { code: "005930".into(), name: "삼성전자".into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() };
    write_snapshot_at(data_path(shared.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![row] }).unwrap();
    let operator = server::shared_reads::ScreenerStore::open(&shared.path().join("operator.duckdb")).unwrap();
    let screener_copy = shared.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();
    let query = QuerySettings { socket, per_second: 1_000, burst: 1_000 };
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: Some(shared.path().join("financials.db")), screener_db: Some(screener_copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: Some(query), latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(shared.path()).await;
    let guard = client_ip_header.then(|| GuardSettings { client_ip_header: Some(IP_HEADER.parse().unwrap()), legal_ready: false });
    let harness = Harness::start_with(Options { reads: Some(reads.clone()), visitor_access, guard, ..Options::default() }).await;
    Front { harness, reads, _shared: shared, _sockets: sockets }
}

struct Stranger {
    http: reqwest::Client,
    base: String,
    address: Option<String>,
}

impl Stranger {
    fn new(front: &Front, address: Option<&str>) -> Stranger {
        Stranger { http: reqwest::Client::new(), base: front.harness.base.clone(), address: address.map(str::to_owned) }
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let request = self.http.request(method, format!("{}{path}", self.base));
        match &self.address {
            Some(address) => request.header(IP_HEADER, address),
            None => request,
        }
    }

    async fn status(&self, method: &str, path: &str) -> u16 {
        let request = match method {
            "GET" => self.request(Method::GET, path),
            other => self.request(Method::from_bytes(other.as_bytes()).unwrap(), path).header("origin", &self.base).header("content-type", "application/json").body("{}"),
        };
        request.send().await.unwrap().status().as_u16()
    }

    async fn get(&self, path: &str) -> u16 {
        self.status("GET", path).await
    }

    fn ticket_request(&self, origin: &str, content_type: &str, body: &str) -> reqwest::RequestBuilder {
        self.request(Method::POST, "/v1/visitor-tickets").header("origin", origin).header("content-type", content_type).body(body.to_owned())
    }

    async fn ask_ticket(&self) -> reqwest::Response {
        self.ticket_request(&self.base, "application/json", "{}").send().await.unwrap()
    }
}

pub(crate) const CHART_READS: [&str; 20] = [
    "/api/symbols?q=%EC%82%BC%EC%84%B1",
    "/api/symbols/005930",
    "/api/bars?symbol=005930&period=D",
    "/api/bars/jump?symbol=005930&period=1m&at=1794186000",
    "/api/quotes?symbols=005930",
    "/api/symbols/005930/quote-totals?period=15m",
    "/api/symbols/005930/program-series?period=15m",
    "/api/symbols/005930/day-summary?venue=combined",
    "/api/symbols/005930/krx-close",
    "/api/symbols/005930/after-hours?date=20261109&session=close",
    "/api/symbols/005930/fundamentals",
    "/api/symbols/005930/financials",
    "/api/symbols/005930/tick-cvd?period=15m",
    "/api/symbols/005930/tape-velocity?period=15m",
    "/api/symbols/005930/foreign-broker-series?period=15m",
    "/api/symbols/005930/investor-net-shares?from=20261102&to=20261109",
    "/api/symbols/005930/move-reason",
    "/api/symbols/005930/move-reasons/history",
    "/api/symbols/005930/story",
    "/api/symbols/IDX:001",
];

pub(crate) const REALTIME_READS: [&str; 14] = [
    "/api/symbols/005930/order-book?venue=combined",
    "/api/symbols/005930/quote-depth?period=15m",
    "/api/symbols/005930/trades?venue=combined",
    "/api/symbols/005930/trades/older?venue=combined&untilSec=1794186000&minWon=0&limit=10",
    "/api/symbols/005930/program-trades",
    "/api/symbols/005930/fresh-walls?date=20261109&windowMin=5",
    "/api/symbols/005930/expected-history?venue=combined",
    "/api/book-replay/access",
    "/api/symbols/005930/book-replay?date=20261106",
    "/api/symbols/005930/book-replay/days",
    "/api/symbols/005930/book-replay/meta?date=20261106",
    "/api/symbols/005930/book-replay/span?date=20261106&startMinute=540",
    "/api/symbols/005930/book-replay/trades-day?date=20261106",
    "/api/symbols/005930/book-replay/program?date=20261106",
];

const ALWAYS_CLOSED: [(&str, &str); 43] = [
    ("GET", "/api/book-replay/catalog"),
    ("GET", "/api/symbols/005930/book-replay/trades"),
    ("GET", "/api/premarket/snapshot"),
    ("GET", "/api/symbols/005930/premarket/days"),
    ("GET", "/api/symbols/005930/premarket/compare"),
    ("GET", "/api/symbols/005930/brokers"),
    ("GET", "/api/symbols/005930/brokers/days"),
    ("GET", "/api/symbols/005930/investor-days"),
    ("GET", "/api/symbols/005930/investor-sides"),
    ("GET", "/api/symbols/005930/foreign-holdings"),
    ("GET", "/api/symbols/005930/micro-events"),
    ("GET", "/api/symbols/005930/volume-profile"),
    ("GET", "/api/watch/micro?symbols=005930"),
    ("GET", "/api/whales/flow?minWon=50000000"),
    ("GET", "/api/whales/lines?minWon=50000000&symbols=005930"),
    ("POST", "/api/rankings/flow"),
    ("GET", "/api/screener/status"),
    ("POST", "/api/screener/run"),
    ("POST", "/api/screener/live"),
    ("POST", "/api/screener/history"),
    ("POST", "/api/screener/funnel"),
    ("POST", "/api/screener/lines"),
    ("GET", "/api/backtest/vi?code=005930&from=2026-11-02&to=2026-11-09"),
    ("POST", "/api/backtest/run"),
    ("POST", "/api/backtest/verdict"),
    ("POST", "/api/backtest/candidates"),
    ("POST", "/api/backtest/timing"),
    ("POST", "/api/backtest/trace"),
    ("POST", "/api/backtest/sweep"),
    ("POST", "/api/backtest/from-screen"),
    ("POST", "/api/patterns/similar"),
    ("GET", "/api/news?symbol=005930"),
    ("GET", "/api/news/article?id=a1"),
    ("GET", "/api/move-reasons?direction=up&limit=5"),
    ("GET", "/api/kiwoom-themes"),
    ("GET", "/api/heatmap/flow"),
    ("GET", "/api/heatmap/board"),
    ("GET", "/v1/documents/layouts"),
    ("GET", "/v1/documents/layouts/home"),
    ("GET", "/v1/document-changes"),
    ("GET", "/v1/orders/ledger"),
    ("POST", "/v1/orders/intent"),
    ("POST", "/v1/tickets"),
];

const PUBLIC_HOME_READS: [(&str, &str); 10] = [
    ("GET", "/api/symbols/005930"),
    ("GET", "/api/bars?symbol=IDX:001"),
    ("GET", "/api/quotes?symbols=IDX:001,IDX:101"),
    ("POST", "/api/rankings"),
    ("GET", "/api/heatmap/board?source=recommended"),
    ("GET", "/api/heatmap/leading-sectors"),
    ("GET", "/api/move-reasons?direction=up&kind=news&day=latest"),
    ("GET", "/api/watch/day?symbols=005930"),
    ("GET", "/api/market-overview/featured"),
    ("GET", "/api/etf/river"),
];

async fn assert_public_home_reads_pass(stranger: &Stranger) {
    for (method, path) in PUBLIC_HOME_READS {
        assert_ne!(stranger.status(method, path).await, 401, "{method} {path}");
    }
}

async fn server_mode(stranger: &Stranger) -> String {
    stranger.request(Method::GET, "/api/server-mode").send().await.unwrap().text().await.unwrap()
}

async fn assert_no_visitor_ticket_route(stranger: &Stranger) {
    let refused = stranger.ask_ticket().await;
    let unknown = stranger.request(Method::POST, "/v1/no-such-route").header("origin", &stranger.base).header("content-type", "application/json").body("{}").send().await.unwrap();
    assert_eq!((refused.status(), unknown.status()), (reqwest::StatusCode::NOT_FOUND, reqwest::StatusCode::NOT_FOUND));
    assert_eq!(refused.text().await.unwrap(), unknown.text().await.unwrap());
    assert_eq!(stranger.get("/v1/visitor-tickets").await, 404);
}

#[tokio::test]
async fn with_the_switches_off_the_server_answers_as_it_did_before() {
    let front = front(VisitorAccess::Closed, false).await;
    let stranger = Stranger::new(&front, None);
    assert_eq!(server_mode(&stranger).await, r#"{"mode":"public","marketClosedToday":false}"#);
    for path in ["/api/bars?symbol=005930&period=D", "/api/quotes?symbols=005930", "/api/symbols?q=a", "/api/symbols/005930/order-book"] {
        assert_eq!(stranger.get(path).await, 401, "{path}");
    }
    for path in CHART_READS.iter().chain(&REALTIME_READS).filter(|path| !matches!(**path, "/api/symbols/005930" | "/api/symbols/IDX:001")) {
        assert_eq!(stranger.get(path).await, 401, "{path}");
    }
    assert_eq!(stranger.status("POST", "/api/screener/condition-code").await, 401);
    assert_public_home_reads_pass(&stranger).await;
    assert_no_visitor_ticket_route(&stranger).await;
}

#[tokio::test]
async fn charts_only_opens_chart_reads_and_refuses_the_book_the_tape_and_the_ticket() {
    let front = front(VisitorAccess::Charts, false).await;
    let stranger = Stranger::new(&front, None);
    assert_eq!(server_mode(&stranger).await, r#"{"mode":"public","marketClosedToday":false,"visitorAccess":"charts"}"#);
    for path in CHART_READS {
        let status = stranger.get(path).await;
        assert!(status != 401 && status != 429, "{path} {status}");
    }
    assert_eq!(stranger.get("/api/bars?symbol=005930&period=D").await, 200);
    let condition_code = stranger.status("POST", "/api/screener/condition-code").await;
    assert!(condition_code != 401 && condition_code != 429, "{condition_code}");
    for path in REALTIME_READS {
        assert_eq!(stranger.get(path).await, 401, "{path}");
    }
    assert_public_home_reads_pass(&stranger).await;
    assert_no_visitor_ticket_route(&stranger).await;
}

#[tokio::test]
async fn both_switches_open_the_realtime_reads() {
    let front = front(VisitorAccess::Realtime, false).await;
    let stranger = Stranger::new(&front, None);
    assert_eq!(server_mode(&stranger).await, r#"{"mode":"public","marketClosedToday":false,"visitorAccess":"realtime"}"#);
    for path in CHART_READS.iter().chain(&REALTIME_READS) {
        let status = stranger.get(path).await;
        assert!(status != 401 && status != 429, "{path} {status}");
    }
    assert_eq!(stranger.get("/api/symbols/005930/order-book?venue=combined").await, 200);
    assert_eq!(stranger.get("/api/symbols/005930/trades?venue=combined").await, 200);
}

#[tokio::test]
async fn everything_that_saves_or_belongs_to_an_account_stays_401_with_both_switches_on() {
    let front = front(VisitorAccess::Realtime, false).await;
    let stranger = Stranger::new(&front, None);
    for (method, path) in ALWAYS_CLOSED {
        assert_eq!(stranger.status(method, path).await, 401, "{method} {path}");
    }
}

fn signer() -> TicketSigner {
    TicketSigner::from_seed(&TICKET_SEED).unwrap()
}

fn visitor_of(front: &Front, grant: &TicketGrant) -> VisitorAddress {
    let claims = front.harness.ticket_key.verify(grant.ticket.expose(), TicketTarget::Rt, front.harness.now_ms() / 1000).unwrap();
    match claims.holder() {
        TicketHolder::Visitor(address) => address,
        holder => panic!("방문자 입장권이어야 한다: {holder:?}"),
    }
}

async fn granted(front: &Front, stranger: &Stranger) -> (TicketGrant, VisitorAddress) {
    let response = stranger.ask_ticket().await;
    assert_eq!(response.status(), 200);
    let grant: TicketGrant = response.json().await.unwrap();
    let address = visitor_of(front, &grant);
    (grant, address)
}

#[tokio::test]
async fn a_visitor_ticket_names_the_network_by_a_secret_digest_and_opens_the_hub() {
    let front = front(VisitorAccess::Realtime, true).await;
    let v4: IpAddr = "203.0.113.7".parse().unwrap();
    let (grant, address) = granted(&front, &Stranger::new(&front, Some("203.0.113.7"))).await;
    assert_eq!(grant.expires_at, front.harness.now_ms() / 1000 + 60);
    assert_eq!(address, signer().visitor_address(v4));
    let (_, same_network) = granted(&front, &Stranger::new(&front, Some("2001:db8:1:2::1"))).await;
    let (_, neighbour) = granted(&front, &Stranger::new(&front, Some("2001:db8:1:2:ffff:ffff:ffff:ffff"))).await;
    let (_, other_network) = granted(&front, &Stranger::new(&front, Some("2001:db8:1:3::1"))).await;
    assert_eq!(same_network, neighbour);
    assert_ne!(same_network, other_network);

    let (_ingest, ingest_rx) = tokio::sync::mpsc::channel(8);
    let (demand_tx, _demand) = tokio::sync::mpsc::channel(8);
    let (hub, _task) = feed_hub::spawn_hub(contract::ingest::HubId(1), feed_hub::HubConfig::default(), ingest_rx, demand_tx);
    let app = feed_hub::router(hub, front.harness.ticket_key, FixedNow(front.harness.now_ms() / 1000), feed_hub::ConnectionLimits::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (mut socket, _) = tokio_tungstenite::connect_async(format!("{base}/v1/feed?ticket={}", grant.ticket.expose())).await.unwrap();
    let first = tokio::time::timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert_eq!(first.to_text().unwrap(), r#"{"type":"symbol_limit","symbols":2}"#);
    socket.send(tokio_tungstenite::tungstenite::Message::Text(r#"{"type":"subscribe","channel":"trades","venue":"combined","symbol":"005930"}"#.into())).await.unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert!(reply.to_text().unwrap().contains(r#""type":"subscribed""#), "{reply:?}");
}

struct FixedNow(i64);

impl feed_hub::Now for FixedNow {
    fn unix_secs(&self) -> i64 {
        self.0
    }
}

#[tokio::test]
async fn without_a_client_address_every_visitor_counts_as_one() {
    let front = front(VisitorAccess::Realtime, false).await;
    let (_, first) = granted(&front, &Stranger::new(&front, None)).await;
    let (_, second) = granted(&front, &Stranger::new(&front, Some("203.0.113.7"))).await;
    assert_eq!((first, second), (signer().visitor_address("127.0.0.1".parse().unwrap()), first));
}

#[tokio::test]
async fn a_visitor_ticket_is_only_for_a_same_origin_json_request() {
    let front = front(VisitorAccess::Realtime, true).await;
    let stranger = Stranger::new(&front, Some("203.0.113.7"));
    let origin = front.harness.base.clone();
    for (origin, content_type, body) in [("https://evil.example", "application/json", "{}"), (origin.as_str(), "text/plain", "{}"), (origin.as_str(), "application/json", r#"{"audience":"rt"}"#), (origin.as_str(), "application/json", "")] {
        assert_eq!(stranger.ticket_request(origin, content_type, body).send().await.unwrap().status(), 404, "{origin} {content_type} {body}");
    }
    assert_eq!(stranger.ask_ticket().await.status(), 200);
}

#[tokio::test]
async fn visitor_tickets_are_limited_per_address() {
    let front = front(VisitorAccess::Realtime, true).await;
    let busy = Stranger::new(&front, Some("203.0.113.7"));
    for _ in 0..30 {
        assert_eq!(busy.ask_ticket().await.status(), 200);
    }
    assert_eq!(busy.ask_ticket().await.status(), 429);
    assert_eq!(Stranger::new(&front, Some("203.0.113.8")).ask_ticket().await.status(), 200);
    front.harness.clock.advance_ms(1_000);
    assert_eq!(busy.ask_ticket().await.status(), 200);
    assert_eq!(busy.ask_ticket().await.status(), 429);
}

async fn admitted(stranger: &Stranger, path: &str, attempts: i64) -> usize {
    let mut passed = 0;
    for _ in 0..attempts {
        if stranger.get(path).await != 429 {
            passed += 1;
        }
    }
    passed
}

#[tokio::test]
async fn each_address_refills_ten_source_reads_and_fifteen_shared_reads_a_second() {
    let front = front(VisitorAccess::Charts, true).await;
    for (path, burst, per_second, first, neighbour, elsewhere) in [
        ("/api/bars?symbol=005930&period=D", VISITOR_OPERATOR_READ_BURST, 10, "2001:db8:1:2::1", "2001:db8:1:2::2", "198.51.100.1"),
        ("/api/symbols/005930", VISITOR_SHARED_READ_BURST, 15, "203.0.113.7", "203.0.113.7", "203.0.113.8"),
    ] {
        let visitor = Stranger::new(&front, Some(first));
        assert_eq!(admitted(&visitor, path, burst).await, burst as usize, "{path}");
        assert_eq!(Stranger::new(&front, Some(neighbour)).get(path).await, 429, "{path}");
        assert_eq!(Stranger::new(&front, Some(elsewhere)).get(path).await, 200, "{path}");
        front.harness.clock.advance_ms(1_000);
        assert_eq!(admitted(&visitor, path, per_second + 5).await, per_second as usize, "{path}");
    }
}

fn first_screen(symbol: &str) -> Vec<(&'static str, String)> {
    let mut reads = vec![("POST", "/api/rankings".to_owned())];
    reads.extend(symbol_change(symbol));
    reads
}

fn symbol_change(symbol: &str) -> Vec<(&'static str, String)> {
    let of = |rest: &str| ("GET", format!("/api/symbols/{symbol}{rest}"));
    let bars = |period: &str| ("GET", format!("/api/bars?symbol={symbol}&period={period}"));
    vec![
        bars("D"),
        bars("15m"),
        ("GET", format!("/api/quotes?symbols={symbol}")),
        of("/day-summary?venue=combined"),
        of("/day-summary?venue=krx"),
        of("/krx-close"),
        of("/fundamentals"),
        of("/program-series?period=15m"),
        of("/order-book?venue=combined"),
        of("/trades?venue=combined"),
        of("/program-trades"),
        of(""),
        ("GET", format!("/api/symbol-logos?symbols={symbol}")),
        of("/quote-totals?period=15m"),
        of("/expected-history?venue=combined"),
        of("/after-hours?date=20261109&session=close"),
        of("/move-reason"),
        of("/move-reasons/history"),
        of("/tape-velocity?period=15m"),
    ]
}

async fn refused_in(stranger: &Stranger, reads: Vec<(&'static str, String)>) -> Vec<String> {
    let mut refused = Vec::new();
    for (method, path) in reads {
        if stranger.status(method, &path).await == 429 {
            refused.push(path);
        }
    }
    refused
}

#[tokio::test]
async fn opening_the_screen_and_changing_the_symbol_ten_times_is_never_refused_even_in_one_instant() {
    let front = front(VisitorAccess::Realtime, false).await;
    let stranger = Stranger::new(&front, None);
    let mut refused = refused_in(&stranger, first_screen("005930")).await;
    for n in 0..10 {
        refused.extend(refused_in(&stranger, symbol_change(&format!("{:06}", n + 1))).await);
    }
    assert_eq!(refused, Vec::<String>::new());
}

#[tokio::test]
async fn the_ip_request_gate_stays_out_of_the_way_when_the_symbol_changes_twice_a_second() {
    let front = front(VisitorAccess::Realtime, true).await;
    let stranger = Stranger::new(&front, Some("203.0.113.7"));
    let mut refused = refused_in(&stranger, first_screen("005930")).await;
    for n in 0..10 {
        front.harness.clock.advance_ms(500);
        refused.extend(refused_in(&stranger, symbol_change(&format!("{:06}", n + 1))).await);
    }
    assert_eq!(refused, Vec::<String>::new());
}

fn settings_values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.test"),
        ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"),
        ("TIKK_API_TICKET_SEED", "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "google-client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "synthetic-google-secret"),
    ];
    base.iter().chain(extra).map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
}

#[test]
fn the_two_switches_make_one_level_and_default_to_closed() {
    const CHARTS: &str = "TIKK_API_VISITOR_CHARTS";
    const REALTIME: &str = "TIKK_API_VISITOR_REALTIME";
    let read = |extra: &[(&str, &str)]| {
        let settings = Settings::from_values(&settings_values(extra)).unwrap();
        (settings.config.visitor_access, settings.visitor_realtime_without_charts)
    };
    assert_eq!(read(&[]), (VisitorAccess::Closed, false));
    assert_eq!(read(&[(CHARTS, "0"), (REALTIME, "")]), (VisitorAccess::Closed, false));
    assert_eq!(read(&[(CHARTS, "1")]), (VisitorAccess::Charts, false));
    assert_eq!(read(&[(CHARTS, "1"), (REALTIME, "1")]), (VisitorAccess::Realtime, false));
    assert_eq!(read(&[(REALTIME, "1")]), (VisitorAccess::Closed, true));
    for name in [CHARTS, REALTIME] {
        let refused = Settings::from_values(&settings_values(&[(name, "on")])).err().map(|error| error.0);
        assert!(refused.as_deref().is_some_and(|message| message.contains(name)), "{name} {refused:?}");
    }
}
