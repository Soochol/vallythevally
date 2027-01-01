use crate::common;

use api::config::{DEFAULT_OPS_HUB_LIMITS_INTERVAL, DEFAULT_OPS_HUB_TIMEOUT, OperatorConfig};
use api::store::{SettingsEditor, SignupGate, SignupSettings, Store};
use axum::Json;
use axum::extract::Request;
use axum::middleware::{Next, from_fn};
use browser_contract::VisitorAccess;
use common::{Browser, Device, Harness, START_SECS, TICKET_SEED};
use contract::audit::{AuditEvent, AuditPage};
use contract::device::DeviceKeyFingerprint;
use contract::ingest::HubId;
use contract::ops::{OpsCell, OpsConnectionUse, OpsRealtimeLimits, OpsServiceSettings, OpsStatus};
use contract::ticket::{AccountId, TicketSigner};
use feed_hub::{ConnectionLimits, HubConfig, SystemNow, spawn_hub};
use reqwest::Method;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::borrow::Cow;
use std::net::SocketAddr;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::sync::{Semaphore, mpsc, oneshot, watch};
use tokio::task::JoinHandle;

const SETTINGS: &str = "/v1/ops/service-settings";
const LIMITS: &str = "/v1/ops/realtime-limits";
const STATUS: &str = "/v1/ops/status";
const BOOT: OpsRealtimeLimits = OpsRealtimeLimits { max_connections: 40, max_visitor_connections: 15 };
const CHOSEN: OpsRealtimeLimits = OpsRealtimeLimits { max_connections: 60, max_visitor_connections: 20 };
const OTHER: OpsRealtimeLimits = OpsRealtimeLimits { max_connections: 500, max_visitor_connections: 200 };
const NEVER_AGAIN: Duration = Duration::from_secs(3600);
const SOON: Duration = Duration::from_millis(50);

pub(crate) struct Hub {
    pub(crate) addr: SocketAddr,
    writes: Arc<AtomicUsize>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl Hub {
    pub(crate) async fn start() -> Hub {
        Hub::start_at("127.0.0.1:0".parse().unwrap()).await
    }

    pub(crate) async fn start_at(addr: SocketAddr) -> Hub {
        let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (_ingest, ingest_rx) = mpsc::channel(8);
        let (demand_tx, _demand) = mpsc::channel(8);
        let (handle, _hub_task) = spawn_hub(HubId(1), HubConfig::default(), ingest_rx, demand_tx);
        let limits = ConnectionLimits {
            max_connections: NonZeroUsize::new(BOOT.max_connections as usize).unwrap(),
            max_visitor_connections: NonZeroUsize::new(BOOT.max_visitor_connections as usize),
            ..ConnectionLimits::default()
        };
        let writes = Arc::new(AtomicUsize::new(0));
        let counted = writes.clone();
        let app = feed_hub::router(handle, TicketSigner::from_seed(&TICKET_SEED).unwrap().public_key(), SystemNow, limits).layer(from_fn(move |request: Request, next: Next| {
            if request.method() != axum::http::Method::GET {
                counted.fetch_add(1, Ordering::SeqCst);
            }
            next.run(request)
        }));
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = stopped.await;
                })
                .await
                .unwrap()
        });
        Hub { addr, writes, stop, task }
    }

    pub(crate) fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub(crate) async fn stop(self) -> SocketAddr {
        self.stop.send(()).unwrap();
        self.task.await.unwrap();
        self.addr
    }
}

async fn in_use(addr: SocketAddr) -> OpsRealtimeLimits {
    let health: serde_json::Value = reqwest::Client::builder().no_proxy().build().unwrap().get(format!("http://{addr}/internal/v1/health")).send().await.unwrap().json().await.unwrap();
    let number = |name: &str| u32::try_from(health[name].as_u64().unwrap()).unwrap();
    OpsRealtimeLimits { max_connections: number("maxConnections"), max_visitor_connections: number("maxVisitorConnections") }
}

async fn wait_until_in_use(addr: SocketAddr, expected: OpsRealtimeLimits) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while in_use(addr).await != expected {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("허브에 {expected:?}가 적용되지 않았다"));
}

pub(crate) struct Staff {
    pub(crate) harness: Harness,
    pub(crate) operator: Browser,
    pub(crate) account: AccountId,
}

pub(crate) async fn staff() -> Staff {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let account = AccountId::from_base64url(&common::account_of(&mut operator).await).unwrap();
    Staff { harness, operator, account }
}

struct Api {
    store: Store,
    operator: Browser,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl Api {
    async fn stop(self) {
        self.stop.send(true).unwrap();
        self.task.await.unwrap();
    }
}

async fn api(staff: &Staff, hub: &str, interval: Duration) -> Api {
    let store = Store::sqlite(&staff.harness.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap();
    let reads = store.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = staff.harness.config.clone();
    config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    config.operator.accounts.insert(staff.account);
    config.operator.feed_internal_url = Some(api::config::parse_feed_internal_url(hub).unwrap());
    config.operator.hub_limits_interval = interval;
    let (stop, mut stopped) = watch::channel(false);
    let app = api::router_with_shutdown(config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), staff.harness.clock.clone(), None, stopped.clone());
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await
            .unwrap()
    });
    Api { store: reads, operator: staff.operator.on(base), stop, task }
}

fn body(limits: OpsRealtimeLimits) -> String {
    format!(r#"{{"maxConnections":{},"maxVisitorConnections":{}}}"#, limits.max_connections, limits.max_visitor_connections)
}

async fn settings_of(response: reqwest::Response) -> OpsServiceSettings {
    let (status, text) = common::answer(response).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

async fn settings(operator: &mut Browser) -> OpsServiceSettings {
    let url = format!("{}{SETTINGS}", operator.base);
    settings_of(operator.get(&url).await).await
}

async fn choose(operator: &mut Browser, limits: OpsRealtimeLimits) -> OpsServiceSettings {
    settings_of(operator.post(LIMITS, &body(limits)).await).await
}

async fn records(browser: &mut Browser) -> Vec<(i64, Option<DeviceKeyFingerprint>, AuditEvent)> {
    let url = format!("{}/v1/audit", browser.base);
    let page: AuditPage = browser.get(&url).await.json().await.unwrap();
    page.records
        .iter()
        .map(|record| record.entry().unwrap())
        .filter(|entry| matches!(entry.event, AuditEvent::RealtimeLimitsChanged { .. }))
        .map(|entry| (entry.at_ms, entry.device_key, entry.event))
        .collect()
}

async fn shown_use(operator: &mut Browser) -> (OpsCell<OpsConnectionUse>, OpsCell<OpsConnectionUse>) {
    let url = format!("{}{STATUS}", operator.base);
    let status: OpsStatus = operator.get(&url).await.json().await.unwrap();
    (status.connections, status.visitors)
}

fn unused(limits: OpsRealtimeLimits) -> (OpsCell<OpsConnectionUse>, OpsCell<OpsConnectionUse>) {
    let cell = |limit| OpsCell::Known(OpsConnectionUse { connections: 0, limit, rejected: 0 });
    (cell(limits.max_connections), cell(limits.max_visitor_connections))
}

#[tokio::test]
async fn a_saved_limit_reaches_the_hub_and_the_cached_status_at_once() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), NEVER_AGAIN).await;
    let before = settings(&mut api.operator).await;
    assert_eq!((before.realtime_limits, before.realtime_connections_ceiling), (None, 1_000));
    assert_eq!(shown_use(&mut api.operator).await, unused(BOOT));

    let answered = choose(&mut api.operator, CHOSEN).await;

    assert_eq!(answered.realtime_limits, Some(CHOSEN));
    assert_eq!(in_use(hub.addr).await, CHOSEN);
    assert_eq!(shown_use(&mut api.operator).await, unused(CHOSEN));
    assert_eq!(settings(&mut api.operator).await, answered);
}

#[tokio::test]
async fn a_restarted_hub_gets_the_saved_limit_again() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), SOON).await;
    choose(&mut api.operator, CHOSEN).await;

    let hub = Hub::start_at(hub.stop().await).await;

    wait_until_in_use(hub.addr, CHOSEN).await;
}

#[tokio::test]
async fn a_restarted_api_applies_the_saved_limit_as_soon_as_it_starts() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut first = api(&staff, &hub.url(), NEVER_AGAIN).await;
    choose(&mut first.operator, CHOSEN).await;
    first.stop().await;
    let hub = Hub::start_at(hub.stop().await).await;
    assert_eq!(in_use(hub.addr).await, BOOT);

    let _second = api(&staff, &hub.url(), NEVER_AGAIN).await;

    wait_until_in_use(hub.addr, CHOSEN).await;
}

#[test]
fn the_default_interval_reapplies_within_a_minute() {
    assert_eq!(OperatorConfig::default().hub_limits_interval, DEFAULT_OPS_HUB_LIMITS_INTERVAL);
    assert!(DEFAULT_OPS_HUB_LIMITS_INTERVAL + DEFAULT_OPS_HUB_TIMEOUT < Duration::from_secs(60));
}

#[tokio::test]
async fn nothing_is_sent_to_the_hub_until_a_limit_is_chosen() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), Duration::from_millis(20)).await;

    test_features::idle::until_idle_while(|| api.store.is_reading()).await;

    assert_eq!(hub.writes.load(Ordering::SeqCst), 0);
    assert_eq!(in_use(hub.addr).await, BOOT);
    choose(&mut api.operator, CHOSEN).await;
    assert!(hub.writes.load(Ordering::SeqCst) > 0);
}

#[tokio::test]
async fn a_limit_outside_the_range_is_refused_and_leaves_the_stored_value_the_hub_and_the_log() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), NEVER_AGAIN).await;
    let refused = [
        r#"{"maxConnections":1001,"maxVisitorConnections":1}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":20}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":21}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":0}"#,
        r#"{"maxConnections":0,"maxVisitorConnections":0}"#,
        r#"{"maxConnections":1,"maxVisitorConnections":1}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":-1}"#,
        r#"{"maxConnections":20}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":1,"extra":1}"#,
        "[",
    ];
    for body in refused {
        assert_eq!(common::answer(api.operator.post(LIMITS, body).await).await, (400, "limits_out_of_range".to_owned()), "{body}");
    }
    assert_eq!(settings(&mut api.operator).await.realtime_limits, None);
    assert_eq!((in_use(hub.addr).await, hub.writes.load(Ordering::SeqCst)), (BOOT, 0));
    assert_eq!(records(&mut api.operator).await, Vec::new());

    let lowest = OpsRealtimeLimits { max_connections: 2, max_visitor_connections: 1 };
    let highest = OpsRealtimeLimits { max_connections: 1_000, max_visitor_connections: 999 };
    for accepted in [lowest, highest] {
        assert_eq!(choose(&mut api.operator, accepted).await.realtime_limits, Some(accepted));
        assert_eq!(in_use(hub.addr).await, accepted);
    }
    for body in refused {
        assert_eq!(api.operator.post(LIMITS, body).await.status(), 400, "{body}");
    }
    assert_eq!(settings(&mut api.operator).await.realtime_limits, Some(highest));
    assert_eq!(in_use(hub.addr).await, highest);
    assert_eq!(records(&mut api.operator).await.len(), 2);
}

#[tokio::test]
async fn the_database_itself_refuses_a_visitor_share_that_does_not_fit() {
    let staff = staff().await;
    let editor = SettingsEditor { account: staff.account, device_key: None };
    for broken in [OpsRealtimeLimits { max_connections: 2, max_visitor_connections: 2 }, OpsRealtimeLimits { max_connections: 2, max_visitor_connections: 0 }] {
        assert!(staff.harness.store.set_realtime_limits(broken, BOOT, editor, START_SECS * 1000).await.is_err(), "{broken:?}");
    }
    assert_eq!(staff.harness.store.realtime_limits().await.unwrap(), None);
}

#[tokio::test]
async fn only_an_operator_on_our_own_page_can_change_the_limit() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), NEVER_AGAIN).await;
    let mut plain = staff.harness.login("naver", "plain").await.on(api.operator.base.clone());
    let mut anonymous = staff.harness.browser().on(api.operator.base.clone());
    let valid = body(CHOSEN);

    assert_eq!(anonymous.send(Method::POST, LIMITS, &valid).await.status(), 401);
    assert_eq!(plain.send(Method::POST, LIMITS, &valid).await.status(), 404);
    assert_eq!(api.operator.send_from(Method::POST, LIMITS, &valid, "https://evil.example").await.status(), 403);
    for method in [Method::GET, Method::PUT, Method::DELETE, Method::PATCH] {
        assert_eq!(api.operator.send(method.clone(), LIMITS, &valid).await.status(), 405, "{method}");
        assert_eq!(plain.send(method.clone(), LIMITS, &valid).await.status(), 404, "{method}");
        assert_eq!(anonymous.send(method.clone(), LIMITS, &valid).await.status(), 401, "{method}");
    }

    assert_eq!(settings(&mut api.operator).await.realtime_limits, None);
    assert_eq!((in_use(hub.addr).await, hub.writes.load(Ordering::SeqCst)), (BOOT, 0));
    assert_eq!(records(&mut api.operator).await, Vec::new());
}

#[tokio::test]
async fn each_change_leaves_one_record_of_who_when_and_both_values_and_a_repeat_leaves_none() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), NEVER_AGAIN).await;
    let device = Device::new();
    assert_eq!(api.operator.post("/v1/device-key", &device.binding(staff.harness.now_ms())).await.status(), 200);
    let who = Some(device.public_key().fingerprint());
    staff.harness.store.set_signup_settings(SignupSettings { gate: SignupGate::Open, max_accounts: Some(7) }, START_SECS).await.unwrap();
    let mut expected = Vec::new();

    for (from, to) in [(BOOT, CHOSEN), (CHOSEN, OTHER)] {
        staff.harness.clock.advance_ms(1_234);
        expected.push((staff.harness.now_ms(), who, AuditEvent::RealtimeLimitsChanged { from, to }));
        choose(&mut api.operator, to).await;
        staff.harness.clock.advance_ms(1_000);
        choose(&mut api.operator, to).await;
        assert_eq!(records(&mut api.operator).await, expected);
    }

    assert_eq!(staff.harness.store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Open, max_accounts: Some(7) });
    assert_eq!(staff.harness.store.visitor_access(), None);
    settings_of(api.operator.post("/v1/ops/visitor-access", r#"{"visitorAccess":"charts"}"#).await).await;
    settings_of(api.operator.post("/v1/ops/signup", r#"{"maxAccounts":9}"#).await).await;
    assert_eq!(settings(&mut api.operator).await.realtime_limits, Some(OTHER));
    let mut plain = staff.harness.login("naver", "plain").await;
    assert_eq!(records(&mut plain).await, Vec::new());
}

#[tokio::test]
async fn with_the_hub_down_a_never_chosen_limit_is_not_saved() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let url = hub.url();
    hub.stop().await;
    let mut api = api(&staff, &url, NEVER_AGAIN).await;

    assert_eq!(common::answer(api.operator.post(LIMITS, &body(CHOSEN)).await).await, (503, "hub_limits_unreadable".to_owned()));

    assert_eq!(settings(&mut api.operator).await.realtime_limits, None);
    assert_eq!(records(&mut api.operator).await, Vec::new());
}

#[tokio::test]
async fn with_the_hub_down_a_chosen_limit_is_saved_and_applied_when_the_hub_returns() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, &hub.url(), SOON).await;
    choose(&mut api.operator, CHOSEN).await;
    let addr = hub.stop().await;

    let answered = choose(&mut api.operator, OTHER).await;

    assert_eq!(answered.realtime_limits, Some(OTHER));
    let changes: Vec<AuditEvent> = records(&mut api.operator).await.into_iter().map(|(_, _, event)| event).collect();
    assert_eq!(changes, vec![AuditEvent::RealtimeLimitsChanged { from: BOOT, to: CHOSEN }, AuditEvent::RealtimeLimitsChanged { from: CHOSEN, to: OTHER }]);
    let hub = Hub::start_at(addr).await;
    wait_until_in_use(hub.addr, OTHER).await;
}

#[tokio::test]
async fn an_older_value_still_on_its_way_never_ends_up_over_a_newer_one() {
    let staff = staff().await;
    let editor = SettingsEditor { account: staff.account, device_key: None };
    staff.harness.store.set_realtime_limits(CHOSEN, BOOT, editor, START_SECS * 1000).await.unwrap();
    let applied = Arc::new(std::sync::Mutex::new(Vec::new()));
    let gate = Arc::new(Semaphore::new(0));
    let (arrived, mut arrivals) = mpsc::unbounded_channel();
    let (landing, held) = (applied.clone(), gate.clone());
    let put = move |Json(limits): Json<OpsRealtimeLimits>| {
        let (landing, held, arrived) = (landing.clone(), held.clone(), arrived.clone());
        async move {
            arrived.send(limits).unwrap();
            if limits == CHOSEN {
                held.acquire().await.unwrap().forget();
            }
            landing.lock().unwrap().push(limits);
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, axum::Router::new().route("/internal/v1/limits", axum::routing::put(put))).await.unwrap() });
    let mut api = api(&staff, &url, NEVER_AGAIN).await;
    assert_eq!(arrivals.recv().await, Some(CHOSEN));

    let choosing = tokio::spawn(async move { choose(&mut api.operator, OTHER).await });
    let overtook = tokio::time::timeout(Duration::from_millis(300), arrivals.recv()).await.is_ok();
    gate.add_permits(1);
    choosing.await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while applied.lock().unwrap().len() < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();

    assert_eq!((overtook, applied.lock().unwrap().clone()), (false, vec![CHOSEN, OTHER]));
}

#[tokio::test]
async fn a_database_made_before_the_realtime_limits_keeps_its_service_settings() {
    const BEFORE_REALTIME_LIMITS: i64 = 20;
    let folder = tempfile::Builder::new().prefix("api-realtime-limits-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
    let mut earlier = SqliteConnection::connect_with(&options).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_REALTIME_LIMITS).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at, visitor_access) VALUES (1, 'paused', 33, 1, 'charts')").execute(&mut earlier).await.unwrap();
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();

    assert_eq!(store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Paused, max_accounts: Some(33) });
    assert_eq!(store.visitor_access(), Some(VisitorAccess::Charts));
    assert_eq!(store.realtime_limits().await.unwrap(), None);
}
