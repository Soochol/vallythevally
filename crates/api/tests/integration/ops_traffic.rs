use crate::common;

use api::admission::GuardSettings;
use api::clock::{Clock, ManualClock};
use api::store::Store;
use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use common::{Browser, Harness, START_SECS, TICKET_SEED};
use contract::ops::{OpsCell, OpsFeedLag, OpsHubHealth, OpsHubStatus, OpsReadClass, OpsStatus, OpsTapStatus, OpsTraffic, OpsTrafficRange};
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::watch;
use tokio::task::JoinHandle;

const TRAFFIC: &str = "/v1/ops/traffic";
const FEED_LAG: &str = "/v1/ops/feed-lag";
const IP_HEADER: &str = "x-test-client";
const CLIENT_BURST: usize = 200;
const DAY_MINUTES: i64 = 24 * 60;
const KST_OFFSET_MINUTES: i64 = 9 * 60;

#[derive(Debug, Clone, Copy, Default)]
struct Seen {
    connections: u32,
    visitors: u32,
    refused: u64,
    refused_visitors: u64,
}

#[derive(Clone)]
struct Hub {
    seen: Arc<Mutex<Option<Seen>>>,
    asked: Arc<AtomicUsize>,
    url: String,
}

async fn health(State(hub): State<Hub>) -> Response {
    hub.asked.fetch_add(1, Ordering::SeqCst);
    let Some(seen) = *hub.seen.lock().unwrap() else { return StatusCode::INTERNAL_SERVER_ERROR.into_response() };
    let stats = OpsHubStatus {
        connections: seen.connections,
        batches: 0,
        frames_sent: 0,
        frames_dropped: 0,
        tap: OpsTapStatus { plan_loaded: false, collected_symbols: 0, interrupted_streams: 0 },
        whale_source: false,
        received_to_queued: Default::default(),
        queued_to_written: Default::default(),
    };
    axum::Json(OpsHubHealth {
        hub: 1,
        connections: Some(seen.connections),
        max_connections: Some(100),
        rejected_connections: Some(seen.refused),
        visitor_connections: Some(seen.visitors),
        max_visitor_connections: Some(50),
        rejected_visitor_connections: Some(seen.refused_visitors),
        max_visitor_symbols: None,
        max_visitor_connections_per_address: None,
        max_connections_per_account: None,
        stats,
    })
    .into_response()
}

impl Hub {
    async fn start() -> Hub {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let hub = Hub { seen: Arc::new(Mutex::new(Some(Seen::default()))), asked: Arc::default(), url };
        let app = Router::new().route("/internal/v1/health", get(health)).with_state(hub.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        hub
    }

    fn shows(&self, seen: Seen) {
        *self.seen.lock().unwrap() = Some(seen);
    }

    fn goes_silent(&self) {
        *self.seen.lock().unwrap() = None;
    }
}

struct Api {
    base: String,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl Api {
    async fn stop(self) {
        self.stop.send(true).unwrap();
        self.task.await.unwrap();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::FromRow)]
struct Row {
    minute: i64,
    connections: Option<i64>,
    visitor_connections: Option<i64>,
    refused_connections: Option<i64>,
    refused_reads: Option<i64>,
}

fn row(minute: i64, connections: Option<i64>, visitor_connections: Option<i64>, refused_connections: Option<i64>, refused_reads: Option<i64>) -> Row {
    Row { minute, connections, visitor_connections, refused_connections, refused_reads }
}

struct Rig {
    harness: Harness,
    clock: Arc<ManualClock>,
    database: PathBuf,
    _folder: tempfile::TempDir,
    hub: Hub,
    operator: Browser,
    account: AccountId,
    collector_socket: Option<PathBuf>,
    internet_probe: Option<SocketAddr>,
}

impl Rig {
    async fn new() -> Rig {
        let harness = Harness::start().await;
        let folder = tempfile::Builder::new().prefix("api-traffic-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        let database = folder.path().join("api.db");
        let operator = harness.browser();
        let account = AccountId::from_bytes([0; 16]);
        let mut rig = Rig { clock: Arc::new(ManualClock::new(START_SECS * 1000)), database, _folder: folder, hub: Hub::start().await, operator, account, collector_socket: None, internet_probe: None, harness };
        let first = rig.serve(None).await;
        rig.operator = rig.login(&first, "operator").await;
        rig.account = AccountId::from_base64url(&common::account_of(&mut rig.operator).await).unwrap();
        first.stop().await;
        rig
    }

    async fn serve(&self, operator: Option<AccountId>) -> Api {
        let store = Store::sqlite(&self.database, common::GROUP_COMMIT).await.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let mut config = self.harness.config.clone();
        config.public_url = api::config::PublicUrl::parse(&base).unwrap();
        config.operator.accounts.extend(operator);
        config.operator.feed_internal_url = operator.map(|_| api::config::parse_feed_internal_url(&self.hub.url).unwrap());
        config.operator.traffic_poll_interval = Duration::from_millis(10);
        config.operator.feed_lag_poll_interval = Duration::from_millis(10);
        config.operator.collector_socket = self.collector_socket.clone();
        config.operator.internet_probe = self.internet_probe;
        let (stop, mut stopped) = watch::channel(false);
        let guard = GuardSettings { client_ip_header: Some(IP_HEADER.parse().unwrap()), legal_ready: false };
        let extras = api::Extras { reads: None, shutdown: stopped.clone(), assist: api::script_assist::Assist::disabled(), connector: None, mail: None };
        let app = api::router_with_guard(config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), self.clock.clone(), extras, guard);
        let task = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = stopped.wait_for(|stop| *stop).await;
                })
                .await
                .unwrap()
        });
        Api { base, stop, task }
    }

    async fn login(&self, api: &Api, subject: &str) -> Browser {
        let mut browser = self.harness.browser().on(api.base.clone());
        self.harness.idp.set_subject(subject);
        let start = browser.get(&format!("{}/v1/auth/google/start", api.base)).await;
        let idp = browser.get(common::location(&start).as_str()).await;
        let done = browser.get(common::location(&idp).as_str()).await;
        assert_eq!(done.status(), 302);
        browser
    }

    async fn start(&mut self) -> Api {
        let asked = self.hub.asked.load(Ordering::SeqCst);
        let api = self.serve(Some(self.account)).await;
        self.operator = self.operator.on(api.base.clone());
        until(|| async { self.hub.asked.load(Ordering::SeqCst) > asked }).await;
        api
    }

    fn minute(&self) -> i64 {
        self.clock.now_secs() / 60
    }

    async fn pass(&self, minutes: i64) -> Row {
        self.clock.advance_ms(minutes * 60_000);
        let written = self.minute() - 1;
        until(|| async { self.rows().await.iter().any(|row| row.minute == written) }).await;
        *self.rows().await.iter().find(|row| row.minute == written).unwrap()
    }

    async fn connection(&self) -> SqliteConnection {
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&self.database).busy_timeout(Duration::from_secs(5))).await.unwrap()
    }

    async fn rows(&self) -> Vec<Row> {
        let mut connection = self.connection().await;
        let rows = sqlx::query_as("SELECT * FROM ops_traffic_minutes ORDER BY minute").fetch_all(&mut connection).await.unwrap();
        connection.close().await.unwrap();
        rows
    }

    async fn insert(&self, rows: &[Row]) {
        let mut connection = self.connection().await;
        for row in rows {
            sqlx::query("INSERT INTO ops_traffic_minutes VALUES ($1, $2, $3, $4, $5)")
                .bind(row.minute)
                .bind(row.connections)
                .bind(row.visitor_connections)
                .bind(row.refused_connections)
                .bind(row.refused_reads)
                .execute(&mut connection)
                .await
                .unwrap();
        }
        connection.close().await.unwrap();
    }

    async fn traffic(&mut self, range: &str) -> OpsTraffic {
        let url = format!("{}{TRAFFIC}?range={range}", self.operator.base);
        let (status, text) = common::answer(self.operator.get(&url).await).await;
        assert_eq!(status, 200, "{text}");
        serde_json::from_str(&text).unwrap()
    }
}

async fn until<F: Future<Output = bool>>(mut done: impl FnMut() -> F) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !done().await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("기다리던 일이 일어나지 않았다");
}

async fn be_refused(api: &Api, times: usize) {
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut refused = 0;
    for _ in 0..CLIENT_BURST + times {
        let response = http.get(format!("{}/v1/session", api.base)).header(IP_HEADER, "203.0.113.7").send().await.unwrap();
        refused += usize::from(response.status() == 429);
    }
    assert_eq!(refused, times);
}

fn midnight_minute(minute: i64) -> i64 {
    (minute + KST_OFFSET_MINUTES).div_euclid(DAY_MINUTES) * DAY_MINUTES - KST_OFFSET_MINUTES
}

#[tokio::test]
async fn each_minute_keeps_who_was_connected_and_what_was_refused_in_it() {
    let mut rig = Rig::new().await;
    rig.hub.shows(Seen { connections: 4, visitors: 1, refused: 10, refused_visitors: 20 });
    let api = rig.start().await;
    rig.pass(1).await;
    rig.hub.shows(Seen { connections: 7, visitors: 3, refused: 15, refused_visitors: 22 });
    be_refused(&api, 3).await;

    let busy = rig.minute();
    assert_eq!(rig.pass(1).await, row(busy, Some(7), Some(3), Some(7), Some(3)));
    assert_eq!(rig.pass(1).await, row(busy + 1, Some(7), Some(3), Some(0), Some(0)));

    let shown = rig.traffic("today").await;
    let at = usize::try_from(busy - midnight_minute(busy)).unwrap();
    assert_eq!(shown.connections[at..], [Some(7), Some(7)]);
    assert_eq!(shown.visitor_connections[at..], [Some(3), Some(3)]);
    assert_eq!(shown.refused_connections[at..], [Some(7), Some(0)]);
    assert_eq!(shown.refused_reads[at..], [Some(3), Some(0)]);
    let url = format!("{}/v1/ops/status", rig.operator.base);
    let status: OpsStatus = rig.operator.get(&url).await.json().await.unwrap();
    assert_eq!(status.reads.rejections.iter().find(|rejections| rejections.class == OpsReadClass::ClientIp).unwrap().count, 3);
    assert_eq!(status.reads.rejections.iter().map(|rejections| rejections.count).sum::<u64>(), 3);
    assert!(matches!(status.connections, OpsCell::Known(shown) if shown.rejected == 37 && shown.connections == 7));
}

#[tokio::test]
async fn a_counter_that_starts_over_is_counted_from_zero_and_an_api_restart_does_not_recount_the_total() {
    let mut rig = Rig::new().await;
    rig.hub.shows(Seen { refused: 100, ..Seen::default() });
    let api = rig.start().await;
    rig.pass(1).await;
    rig.hub.shows(Seen { refused: 3, ..Seen::default() });
    assert_eq!(rig.pass(1).await.refused_connections, Some(3));
    rig.hub.shows(Seen { refused: 100, ..Seen::default() });
    assert_eq!(rig.pass(1).await.refused_connections, Some(97));

    api.stop().await;
    let _api = rig.start().await;

    assert_eq!(rig.pass(1).await.refused_connections, Some(0));
    assert!(rig.rows().await.iter().all(|row| row.refused_connections != Some(100)));
}

#[tokio::test]
async fn a_minute_the_hub_did_not_answer_is_unknown_while_read_refusals_are_still_kept() {
    let mut rig = Rig::new().await;
    let api = rig.start().await;
    rig.pass(1).await;
    rig.hub.goes_silent();
    be_refused(&api, 2).await;

    let silent = rig.minute();
    assert_eq!(rig.pass(1).await, row(silent, None, None, None, Some(2)));
    rig.hub.shows(Seen { connections: 5, visitors: 2, refused: 9, refused_visitors: 0 });
    assert_eq!(rig.pass(1).await, row(silent + 1, Some(5), Some(2), None, Some(0)));
    assert_eq!(rig.pass(1).await, row(silent + 2, Some(5), Some(2), Some(0), Some(0)));
}

#[tokio::test]
async fn when_the_clock_skips_minutes_the_refusals_are_unknown() {
    let mut rig = Rig::new().await;
    let api = rig.start().await;
    rig.pass(1).await;
    rig.hub.shows(Seen { connections: 2, visitors: 1, refused: 4, refused_visitors: 0 });
    be_refused(&api, 1).await;

    let after = rig.pass(5).await;

    assert_eq!(after, row(rig.minute() - 1, Some(2), Some(1), None, None));
    assert_eq!(rig.rows().await.len(), 2);
}

#[tokio::test]
async fn records_outlive_the_process_and_only_the_last_thirty_days_are_kept() {
    let mut rig = Rig::new().await;
    let api = rig.start().await;
    rig.hub.shows(Seen { connections: 6, ..Seen::default() });
    let first = rig.minute();
    rig.pass(1).await;
    api.stop().await;

    let _api = rig.start().await;
    let at = usize::try_from(first - midnight_minute(first)).unwrap();
    rig.pass(1).await;
    assert_eq!(rig.traffic("today").await.connections[at], Some(6));

    let kept = 30 * DAY_MINUTES;
    rig.pass(first + kept - rig.minute()).await;
    assert_eq!(rig.rows().await.first().unwrap().minute, first);
    rig.pass(1).await;
    let rows = rig.rows().await;
    assert_eq!(rows.iter().map(|row| row.minute).collect::<Vec<_>>(), [first + 1, first + kept - 1, first + kept]);
}

#[tokio::test]
async fn each_range_starts_at_a_korean_midnight_and_folds_minutes_into_maximums_and_totals() {
    let mut rig = Rig::new().await;
    let _api = rig.start().await;
    let now = rig.minute();
    let today = midnight_minute(now);
    let cases = [(OpsTrafficRange::Today, "today", 0, 1), (OpsTrafficRange::Week, "week", 6, 10), (OpsTrafficRange::Month, "month", 29, 30)];
    let mut rows = vec![row(now, Some(999), Some(999), Some(999), Some(999)), row(today - 29 * DAY_MINUTES - 1, Some(999), Some(999), Some(999), Some(999))];
    for (_, _, days, _) in cases {
        let from = today - days * DAY_MINUTES;
        rows.extend([row(from, Some(3), Some(1), Some(2), None), row(from + 1, Some(9), None, Some(5), None), row(from + 30, Some(4), Some(2), None, Some(1))]);
    }
    rows.sort_by_key(|row| row.minute);
    rows.dedup_by_key(|row| row.minute);
    rig.insert(&rows).await;

    for (range, name, days, step) in cases {
        let shown = rig.traffic(name).await;
        let from = today - days * DAY_MINUTES;
        assert_eq!((shown.range, shown.from, i64::from(shown.step_secs)), (range, from * 60, step * 60), "{name}");
        let length = usize::try_from((now - from + step - 1) / step).unwrap();
        assert!(length <= 2_000);
        let lengths = [shown.connections.len(), shown.visitor_connections.len(), shown.refused_connections.len(), shown.refused_reads.len()];
        assert_eq!(lengths, [length; 4], "{name}");
        let slot = usize::try_from(30 / step).unwrap();
        let first = (shown.connections[0], shown.visitor_connections[0], shown.refused_connections[0], shown.refused_reads[0]);
        let expected = if step == 1 { (Some(3), Some(1), Some(2), None) } else { (Some(9), Some(1), Some(7), None) };
        assert_eq!(first, expected, "{name}");
        assert_eq!((shown.connections[slot], shown.refused_connections[slot], shown.refused_reads[slot]), (Some(4), None, Some(1)), "{name}");
        assert_eq!(shown.connections[slot + 1], None, "{name}");
    }
    let month = rig.traffic("month").await;
    assert!(month.connections.iter().flatten().all(|connections| *connections != 999));
}

#[tokio::test]
async fn a_slot_that_misses_part_of_its_minutes_says_how_many_it_does_not_know() {
    let mut rig = Rig::new().await;
    let _api = rig.start().await;
    let from = midnight_minute(rig.minute()) - DAY_MINUTES;
    let mut rows = vec![row(from, Some(5), Some(1), Some(0), Some(0))];
    rows.extend((1..30).map(|minute| row(from + minute, None, None, None, Some(0))));
    rows.extend((30..60).map(|minute| row(from + minute, Some(2), Some(1), Some(0), Some(0))));
    rig.insert(&rows).await;

    for (range, days, step, expected) in [("month", 28, 30, vec![29, 0, 30]), ("week", 5, 10, vec![9, 10, 10, 0, 0, 0, 10])] {
        let url = format!("{}{TRAFFIC}?range={range}", rig.operator.base);
        let body: serde_json::Value = rig.operator.get(&url).await.json().await.unwrap();
        let first = usize::try_from(days * DAY_MINUTES / step).unwrap();
        let unknown: Vec<i64> = (first..first + expected.len()).map(|slot| body["unknownMinutes"][slot].as_i64().unwrap_or(-1)).collect();
        assert_eq!(unknown, expected, "{range}");
        assert_eq!(body["connections"][first], 5, "{range}");
        assert_eq!(body["unknownMinutes"].as_array().unwrap().len(), body["connections"].as_array().unwrap().len(), "{range}");
    }
}

#[tokio::test]
async fn a_full_day_never_needs_more_than_two_thousand_slots() {
    let mut rig = Rig::new().await;
    let _api = rig.start().await;
    let last_minute = midnight_minute(rig.minute()) + DAY_MINUTES - 1;
    rig.clock.advance_ms((last_minute - rig.minute()) * 60_000);

    for (range, length) in [("today", 1439), ("week", 1008), ("month", 1440)] {
        assert_eq!(rig.traffic(range).await.connections.len(), length, "{range}");
    }
}

#[tokio::test]
async fn only_operators_learn_the_path_exists_and_only_they_are_told_their_range_is_wrong() {
    let mut rig = Rig::new().await;
    let api = rig.start().await;
    let mut plain = rig.login(&api, "plain").await;
    let mut anonymous = rig.harness.browser().on(api.base.clone());
    for query in ["?range=today", "?range=year", ""] {
        let path = format!("{TRAFFIC}{query}");
        assert_eq!(anonymous.send(Method::GET, &path, "").await.status(), 401, "{path}");
        assert_eq!(plain.send(Method::GET, &path, "").await.status(), 404, "{path}");
    }
    for query in ["?range=year", ""] {
        let path = format!("{TRAFFIC}{query}");
        assert_eq!(common::answer(rig.operator.send(Method::GET, &path, "").await).await, (400, "invalid_request".to_owned()), "{path}");
    }
}

#[tokio::test]
async fn the_record_and_the_answer_carry_counts_only() {
    let mut rig = Rig::new().await;
    let _api = rig.start().await;
    let mut connection = rig.connection().await;
    let columns: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('ops_traffic_minutes') ORDER BY cid").fetch_all(&mut connection).await.unwrap();
    assert_eq!(columns, ["minute", "connections", "visitor_connections", "refused_connections", "refused_reads"]);

    let url = format!("{}{TRAFFIC}?range=today", rig.operator.base);
    let body: serde_json::Value = rig.operator.get(&url).await.json().await.unwrap();
    let mut keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["connections", "from", "range", "refusedConnections", "refusedReads", "stepSecs", "unknownMinutes", "visitorConnections"]);
}

fn daemon_reporting(folder: &std::path::Path, lags: serde_json::Value) -> PathBuf {
    let socket = folder.join("c.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let fixture = format!("{}/../collector/tests/fixtures/status/reply-status.json", env!("CARGO_MANIFEST_DIR"));
    let mut reply: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(fixture).unwrap()).unwrap();
    for (key, lag) in lags.as_array().unwrap().iter().enumerate() {
        reply["status"]["keys"][key]["quote_lag"] = lag.clone();
    }
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(stream);
            stream.read_line(&mut String::new()).await.unwrap();
            let _ = stream.get_mut().write_all(format!("{reply}\n").as_bytes()).await;
        }
    });
    socket
}

async fn feed_lag(rig: &mut Rig, range: &str) -> OpsFeedLag {
    let url = format!("{}{FEED_LAG}?range={range}", rig.operator.base);
    let (status, text) = common::answer(rig.operator.get(&url).await).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn the_most_delayed_connection_of_each_minute_and_the_internet_answer_are_kept() {
    let mut rig = Rig::new().await;
    let folder = tempfile::Builder::new().prefix("lag").tempdir_in("/tmp").unwrap();
    let first = rig.minute();
    let lag = |minute: i64, median_secs: u32, max_secs: u32| serde_json::json!({"minute": minute, "books": 9, "median_secs": median_secs, "max_secs": max_secs});
    rig.collector_socket = Some(daemon_reporting(folder.path(), serde_json::json!([[lag(first + 1, 15, 21), lag(first, 1, 2)], [lag(first + 1, 4, 37)]])));
    let answering = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    rig.internet_probe = Some(answering.local_addr().unwrap());
    let _api = rig.start().await;
    rig.pass(2).await;

    let at = usize::try_from(first - midnight_minute(first)).unwrap();
    until(|| async {
        let mut connection = rig.connection().await;
        let (quotes, networks): (i64, i64) = sqlx::query_as("SELECT (SELECT COUNT(*) FROM ops_quote_lag_minutes), (SELECT COUNT(*) FROM ops_network_minutes)").fetch_one(&mut connection).await.unwrap();
        connection.close().await.unwrap();
        quotes == 3 && networks > 0
    })
    .await;
    let shown = feed_lag(&mut rig, "today").await;
    assert_eq!(shown.median_secs[at..], [Some(1), Some(15)]);
    assert_eq!(shown.max_secs[at..], [Some(2), Some(37)]);
    assert!(shown.internet_ms[at].is_some());
    assert_eq!(shown.internet_lost[at], Some(0));
    assert_eq!(shown.median_secs[..at].iter().flatten().count(), 0);

    let week = feed_lag(&mut rig, "week").await;
    assert_eq!((week.step_secs, week.max_secs.iter().flatten().max()), (600, Some(&37)));
}

#[tokio::test]
async fn only_operators_learn_the_feed_lag_path_exists() {
    let mut rig = Rig::new().await;
    let api = rig.start().await;
    let mut plain = rig.login(&api, "plain").await;
    let path = format!("{FEED_LAG}?range=today");
    assert_eq!(plain.send(Method::GET, &path, "").await.status(), 404);
    assert_eq!(rig.harness.browser().on(api.base.clone()).send(Method::GET, &path, "").await.status(), 401);
    assert_eq!(common::answer(rig.operator.send(Method::GET, &format!("{FEED_LAG}?range=year"), "").await).await.0, 400);
}
