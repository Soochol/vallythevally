mod common;

use std::sync::{Arc, Mutex};

use api::admission::GuardSettings;
use common::{Browser, Harness};
use contract::ops::{OpsCell, OpsHubStatus, OpsStatus, OpsTapStatus};
use contract::serving::{AccountRevoker, FeedStatsSource, ServingPorts};
use contract::session::SessionView;
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;

const HUB: OpsHubStatus = OpsHubStatus {
    connections: 7,
    batches: 11,
    frames_sent: 120,
    frames_dropped: 2,
    tap: OpsTapStatus { plan_loaded: true, collected_symbols: 9, interrupted_streams: 1 },
    whale_source: false,
};

#[derive(Default)]
struct Revoked(Mutex<Vec<AccountId>>);

impl AccountRevoker for Revoked {
    fn revoke(&self, account: AccountId) {
        self.0.lock().unwrap().push(account);
    }
}

impl Revoked {
    fn accounts(&self) -> Vec<AccountId> {
        self.0.lock().unwrap().clone()
    }
}

struct InMemoryFeed;

impl FeedStatsSource for InMemoryFeed {
    fn status(&self) -> OpsHubStatus {
        HUB
    }
}

async fn account_of(browser: &mut Browser, base: &str) -> AccountId {
    let session: SessionView = browser.get(&format!("{base}/v1/session")).await.json().await.unwrap();
    session.account
}

async fn instance(harness: &Harness, ports: ServingPorts, operators: &[AccountId]) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = harness.config.clone();
    config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    config.operator.accounts.extend(operators.iter().copied());
    let extras = api::Extras { reads: None, gateway: None, shutdown: tokio::sync::watch::channel(false).1, assist: api::script_assist::Assist::disabled(), connector: None };
    let app = api::router_with_ports(config, harness.store.clone(), TicketSigner::from_seed(&common::TICKET_SEED).unwrap(), harness.clock.clone(), extras, GuardSettings::default(), ports);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

#[tokio::test]
async fn logging_out_tells_the_feed_to_drop_that_accounts_connections() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "reader").await;
    let account = account_of(&mut browser, &harness.base).await;
    let ports = ServingPorts::default();
    let revoked = Arc::new(Revoked::default());
    ports.account_gate.connect(revoked.clone());
    let mut browser = browser.on(instance(&harness, ports, &[]).await);

    assert_eq!(browser.post("/v1/session/logout", "{}").await.status(), 204);

    assert_eq!(revoked.accounts(), vec![account]);
}

#[tokio::test]
async fn deleting_an_account_tells_the_feed_to_drop_its_connections() {
    let harness = Harness::start().await;
    let mut browser = harness.login("naver", "leaver").await;
    let account = account_of(&mut browser, &harness.base).await;
    let ports = ServingPorts::default();
    let revoked = Arc::new(Revoked::default());
    ports.account_gate.connect(revoked.clone());
    let mut browser = browser.on(instance(&harness, ports, &[]).await);

    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    assert_eq!(revoked.accounts(), vec![account]);
}

#[tokio::test]
async fn nothing_is_told_when_the_feed_is_not_in_this_process_or_the_request_failed() {
    let harness = Harness::start().await;
    let browser = harness.login("google", "alone").await;
    let ports = ServingPorts::default();
    let revoked = Arc::new(Revoked::default());
    let separate = instance(&harness, ports.clone(), &[]).await;
    let mut browser = browser.on(separate);

    assert_eq!(browser.post("/v1/session/logout", "{}").await.status(), 204);
    assert!(revoked.accounts().is_empty());

    ports.account_gate.connect(revoked.clone());
    assert_eq!(browser.post("/v1/session/logout", "{}").await.status(), 204);
    assert!(revoked.accounts().is_empty(), "이미 끝난 세션의 로그아웃은 아무 연결도 끊지 않는다");
}

async fn status_of(browser: &mut Browser) -> OpsStatus {
    let response = browser.send(Method::GET, "/v1/ops/status", "{}").await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

#[tokio::test]
async fn operator_status_reads_the_hub_from_memory_while_the_port_is_connected() {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let account = account_of(&mut operator, &harness.base).await;
    let ports = ServingPorts::default();
    let mut operator = operator.on(instance(&harness, ports.clone(), &[account]).await);

    assert_eq!(status_of(&mut operator).await.hub, OpsCell::Unknown, "포트도 주소도 없으면 모른다");

    ports.feed_stats.connect(Arc::new(InMemoryFeed));
    harness.clock.advance_ms(6_000);
    assert_eq!(status_of(&mut operator).await.hub, OpsCell::Known(HUB));

    ports.feed_stats.disconnect();
    harness.clock.advance_ms(6_000);
    assert_eq!(status_of(&mut operator).await.hub, OpsCell::Unknown, "시세 모듈이 내려가면 다시 모른다");
}
