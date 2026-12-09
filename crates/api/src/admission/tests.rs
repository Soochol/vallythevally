use super::*;
use crate::clock::ManualClock;
use crate::config::{ApiConfig, CellPlan, GatewayTickets, GoogleConfig, IdpUrl, PublicUrl};
use crate::connector::{ConnectorFailure, ConnectorFuture, ConnectorIdentity, ConnectorVerifier};
use crate::script_assist::Assist;
use crate::script_assist::config::{AssistConfig, PUBLIC_DAY_CALLS, PUBLIC_MIN_ACCOUNT_AGE_SECS, PUBLIC_MONTH_CALLS};
use crate::secrets::Secret;
use crate::store::{GroupCommit, Store};
use account_server::fake_idp::{ClientCredentials, FakeIdp};
use contract::session::LoginProvider;
use contract::ticket::TicketSigner;
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use server::script_assist::pricing::TokenUse;
use server::script_assist::provider::{Answer, Provider, ProviderFailure, Reply};
use std::collections::HashSet;
use std::sync::Arc;

const START_MS: i64 = 1_800_000_000_000;
const TOKEN: &str = "synthetic-internal-token-0123456789abcdef";
const VAULT: &str = "https://vault.tikk.test";
const IP_HEADER: &str = "cf-connecting-ip";

struct SubjectIsToken;

impl ConnectorVerifier for SubjectIsToken {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a> {
        Box::pin(async move {
            if token.is_empty() {
                return Err(ConnectorFailure::Rejected);
            }
            Ok(ConnectorIdentity { provider: LoginProvider::Google, subject: token.to_owned() })
        })
    }
}

struct Server {
    base: String,
    clock: Arc<ManualClock>,
    store: Store,
    idp: FakeIdp,
    http: reqwest::Client,
    _folder: tempfile::TempDir,
}

struct AlwaysAnswers;

impl Provider for AlwaysAnswers {
    fn ask<'a>(&'a self, _body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            let source = "strategy(\"고친 전략\")\nbuy(when=close > open)\nstop_loss(10)\n";
            Ok(Reply { answer: Answer::Code(source.to_owned()), tokens: TokenUse { input: 10, cache_read: 0, cache_write: 0, output: 10 }, model: None })
        })
    }
}

async fn server(guard: Option<GuardSettings>) -> Server {
    server_full(guard, 10, PUBLIC_MIN_ACCOUNT_AGE_SECS, None).await
}

async fn server_with_cap(guard: Option<GuardSettings>, max_accounts: u32, min_account_age_secs: i64) -> Server {
    server_full(guard, max_accounts, min_account_age_secs, None).await
}

struct FailingGateway;

impl crate::accumulate::AccumulateGateway for FailingGateway {
    fn run(&self, _request: contract::accumulate::AccumulateRunRequest) -> BoxFuture<'_, Result<contract::accumulate::AccumulateRunReply, String>> {
        Box::pin(async { Err("down".to_owned()) })
    }

    fn revoke(&self, _account: AccountId, _cell: contract::ticket::CellId) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async { Err("down".to_owned()) })
    }
}

async fn server_full(guard: Option<GuardSettings>, max_accounts: u32, min_account_age_secs: i64, gateway: Option<Arc<dyn crate::accumulate::AccumulateGateway>>) -> Server {
    let idp_clock = Arc::new(account_server::ManualClock::new(account_server::UnixSeconds(START_MS / 1000)));
    let idp = FakeIdp::start(ClientCredentials { id: "google-client".into(), secret: "google-secret".into() }, ClientCredentials { id: "naver-client".into(), secret: "naver-secret".into() }, idp_clock).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let config = ApiConfig {
        public_url: PublicUrl::parse(&base).unwrap(),
        google: Some(GoogleConfig {
            client_id: "google-client".into(),
            client_secret: Secret::new("google-secret"),
            authorize_url: IdpUrl::parse(&idp.url("/google/authorize")).unwrap(),
            token_url: IdpUrl::parse(&idp.url("/google/token")).unwrap(),
        }),
        naver: None,
        cells: CellPlan::new(1, 10).unwrap(),
        max_accounts,
        pending_login_limit: 100,
        vault_origin: Some(VAULT.to_owned()),
        internal_token: Some(Secret::new(TOKEN)),
        catalog_editors: HashSet::new(),
        catalog_token: None,
        operator: crate::config::OperatorConfig::default(),
        accumulate: crate::settings::ScheduledRuns::Off,
        gateway_tickets: GatewayTickets::On,
    };
    let scratch = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/tmp");
    std::fs::create_dir_all(&scratch).unwrap();
    let folder = tempfile::Builder::new().prefix("api-admission-").tempdir_in(scratch).unwrap();
    let store = Store::sqlite(&folder.path().join("api.db"), GroupCommit::On { wait: std::time::Duration::ZERO }).await.unwrap();
    let clock = Arc::new(ManualClock::new(START_MS));
    let signer = TicketSigner::from_seed(&[7; 32]).unwrap();
    let mut assist_config = AssistConfig::default();
    assist_config.settings.key = Some(server::config::Secret::new("sk-ant-synthetic".to_owned()));
    assist_config.settings.min_interval_secs = 0;
    assist_config.min_account_age_secs = min_account_age_secs;
    let assist = Assist::with_provider(assist_config, Some(Arc::new(AlwaysAnswers)), clock.clone());
    let extras = crate::Extras { reads: None, gateway, shutdown: tokio::sync::watch::channel(false).1, assist, connector: Some(Arc::new(SubjectIsToken)) };
    let app = match guard {
        Some(guard) => crate::router_with_guard(config, store.clone(), signer, clock.clone(), extras, guard),
        None => crate::router_with_assist(config, store.clone(), signer, clock.clone(), extras),
    };
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    Server { base, clock, store, idp, http, _folder: folder }
}

fn behind_ingress(legal_ready: bool) -> GuardSettings {
    GuardSettings { client_ip_header: Some(HeaderName::from_static(IP_HEADER)), legal_ready }
}

impl Server {
    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http.request(method, format!("{}{path}", self.base))
    }

    async fn app_login(&self, subject: &str) -> reqwest::Response {
        self.request(Method::POST, "/v1/session/connector").bearer_auth(subject).send().await.unwrap()
    }

    async fn cookie(&self, subject: &str) -> String {
        let response = self.app_login(subject).await;
        assert_eq!(response.status(), 200);
        let body: Value = response.json().await.unwrap();
        format!("tikk_session={}", body["sessionToken"].as_str().unwrap())
    }

    async fn account(&self, cookie: &str) -> AccountId {
        let body: Value = self.request(Method::GET, "/v1/session").header("cookie", cookie).send().await.unwrap().json().await.unwrap();
        AccountId::from_base64url(body["account"].as_str().unwrap()).unwrap()
    }

    async fn write(&self, method: Method, path: &str, cookie: &str, origin: &str) -> reqwest::Response {
        self.request(method, path).header("cookie", cookie).header("origin", origin).header("content-type", "application/json").body("{}").send().await.unwrap()
    }

    async fn statuses(&self, count: usize, method: Method, path: &str, cookie: &str) -> Vec<u16> {
        let mut statuses = Vec::new();
        for _ in 0..count {
            statuses.push(self.write(method.clone(), path, cookie, &self.base).await.status().as_u16());
        }
        statuses
    }

    async fn operator(&self, body: Value) -> reqwest::Response {
        self.request(Method::POST, "/internal/v1/signup").bearer_auth(TOKEN).body(body.to_string()).send().await.unwrap()
    }

    async fn signup_view(&self) -> Value {
        self.request(Method::GET, "/internal/v1/signup").bearer_auth(TOKEN).send().await.unwrap().json().await.unwrap()
    }

    async fn web_login_landing(&self, subject: &str) -> String {
        self.idp.set_subject(subject);
        let start = self.request(Method::GET, "/v1/auth/google/start").send().await.unwrap();
        let cookie = start.headers()["set-cookie"].to_str().unwrap().split(';').next().unwrap().to_owned();
        let authorize = start.headers()["location"].to_str().unwrap().to_owned();
        let consent = self.http.get(authorize).send().await.unwrap();
        let callback = consent.headers()["location"].to_str().unwrap().to_owned();
        let done = self.http.get(callback).header("cookie", cookie).send().await.unwrap();
        done.headers()["location"].to_str().unwrap().to_owned()
    }

    async fn ask(&self, cookie: &str) -> (u16, Value) {
        let body = json!({"source": "strategy(\"지금\")\nbuy(when=close > open)\n", "sentence": "손절 10%", "mode": "edit"}).to_string();
        let response = self.request(Method::POST, "/api/script/assist").header("cookie", cookie).header("origin", &self.base).header("content-type", "application/json").body(body).send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn set_ai_limits(&self, body: Value) -> reqwest::Response {
        self.request(Method::POST, "/internal/v1/ai/limits").bearer_auth(TOKEN).body(body.to_string()).send().await.unwrap()
    }

    async fn visit_as(&self, path: &str, address: &str) -> reqwest::Response {
        self.request(Method::GET, path).header(IP_HEADER, address).send().await.unwrap()
    }
}

async fn code_of(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap();
    (status, body["code"].as_str().unwrap_or_default().to_owned())
}

fn limited_after(statuses: &[u16], allowed: usize) {
    assert!(statuses[..allowed].iter().all(|status| *status != 429), "{statuses:?}");
    assert!(statuses[allowed..].iter().all(|status| *status == 429), "{statuses:?}");
}

#[tokio::test]
async fn pausing_signup_refuses_new_accounts_and_keeps_existing_ones() {
    let server = server(None).await;
    server.cookie("alice").await;
    assert_eq!(server.operator(json!({"signup": "paused"})).await.status(), 200);
    assert_eq!(code_of(server.app_login("bob").await).await, (403, "signup_paused".to_owned()));
    assert_eq!(server.app_login("alice").await.status(), 200);
    assert_eq!(server.web_login_landing("carol").await, format!("{}/?login=error&reason=signup_paused", server.base));
    assert_eq!(server.web_login_landing("alice").await, format!("{}/", server.base));
    assert_eq!(server.operator(json!({"signup": "open"})).await.status(), 200);
    assert_eq!(server.app_login("bob").await.status(), 200);
}

#[tokio::test]
async fn the_stored_cap_overrides_the_configured_one_until_it_is_cleared() {
    let server = server(None).await;
    assert_eq!(server.signup_view().await, json!({"signup": "open", "maxAccounts": 10, "accounts": 0, "legalReady": false}));
    server.cookie("alice").await;
    assert_eq!(server.operator(json!({"maxAccounts": 1})).await.status(), 200);
    assert_eq!(code_of(server.app_login("bob").await).await, (403, "account_limit".to_owned()));
    assert_eq!(server.web_login_landing("bob").await, format!("{}/?login=error&reason=account_limit", server.base));
    server.operator(json!({"signup": "paused"})).await;
    assert_eq!(server.signup_view().await, json!({"signup": "paused", "maxAccounts": 1, "accounts": 1, "legalReady": false}));
    server.operator(json!({"signup": "open", "maxAccounts": null})).await;
    assert_eq!(server.signup_view().await["maxAccounts"], 10);
    assert_eq!(server.app_login("bob").await.status(), 200);
}

#[tokio::test]
async fn the_cap_stays_under_a_hundred_until_the_legal_notice_is_filled_in() {
    let unready = server(None).await;
    assert_eq!(code_of(unready.operator(json!({"maxAccounts": 100})).await).await, (409, "legal_not_ready".to_owned()));
    assert_eq!(unready.signup_view().await["maxAccounts"], 10);
    assert_eq!(unready.operator(json!({"maxAccounts": 99})).await.status(), 200);
    assert_eq!(code_of(unready.operator(json!({"signup": "closed"})).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(code_of(unready.operator(json!({"cap": 5})).await).await, (400, "invalid_request".to_owned()));
    let ready = server(Some(behind_ingress(true))).await;
    assert_eq!(ready.operator(json!({"maxAccounts": 1000})).await.status(), 200);
    assert_eq!(ready.signup_view().await["maxAccounts"], 1000);
}

#[tokio::test]
async fn the_signup_route_needs_the_internal_token_and_does_not_answer_through_the_ingress() {
    let server = server(Some(behind_ingress(false))).await;
    assert_eq!(server.request(Method::GET, "/internal/v1/signup").send().await.unwrap().status(), 401);
    assert_eq!(server.request(Method::POST, "/internal/v1/signup").bearer_auth("wrong").body("{}").send().await.unwrap().status(), 401);
    let tunneled = server.request(Method::POST, "/internal/v1/signup").bearer_auth(TOKEN).header(IP_HEADER, "203.0.113.9").body("{}").send().await.unwrap();
    assert_eq!(tunneled.status(), 404);
}

#[tokio::test]
async fn creating_an_account_records_the_terms_version_once() {
    let server = server(None).await;
    let cookie = server.cookie("alice").await;
    let account = server.account(&cookie).await;
    let accepted = server.store.terms_acceptance(account).await.unwrap().unwrap();
    assert_eq!((accepted.version.as_str(), accepted.accepted_at), (signup::TERMS_VERSION, START_MS / 1000));
    server.clock.advance_ms(60_000);
    server.cookie("alice").await;
    assert_eq!(server.store.terms_acceptance(account).await.unwrap().unwrap(), accepted);
    assert_eq!(server.web_login_landing("bob").await, format!("{}/", server.base));
    assert_eq!(server.store.account_count().await.unwrap(), 2);
}

#[tokio::test]
async fn login_start_and_callback_are_limited_per_client_address() {
    let server = server(Some(behind_ingress(false))).await;
    for _ in 0..10 {
        assert_eq!(server.visit_as("/v1/auth/google/start", "203.0.113.1").await.status(), 302);
    }
    let refused = server.visit_as("/v1/session/google/start", "203.0.113.1").await;
    assert_eq!(refused.status(), 429);
    assert_eq!(refused.headers()["retry-after"], "6");
    assert_eq!(refused.headers()["cache-control"], "no-store");
    assert!(refused.text().await.unwrap().contains("요청이 너무 잦습니다"));
    assert_eq!(server.visit_as("/v1/auth/google/start", "203.0.113.2").await.status(), 302);
    for _ in 0..10 {
        assert_eq!(server.visit_as("/v1/auth/google/callback", "203.0.113.1").await.status(), 400);
    }
    assert_eq!(server.visit_as("/v1/auth/google/callback", "203.0.113.1").await.status(), 429);
    assert_eq!(server.request(Method::GET, "/v1/auth/google/start").send().await.unwrap().status(), 302, "헤더 없는 루프백 호출은 IP 한도가 없다");
    server.clock.advance_ms(6_000);
    assert_eq!(server.visit_as("/v1/auth/google/start", "203.0.113.1").await.status(), 302);
}

#[tokio::test]
async fn every_request_from_one_address_shares_a_per_second_budget() {
    let server = server(Some(behind_ingress(false))).await;
    for _ in 0..50 {
        assert_eq!(server.visit_as("/v1/ticket-key", "2001:db8::1").await.status(), 200);
    }
    let refused = server.visit_as("/no-such-route", "2001:db8::1").await;
    assert_eq!(refused.headers()["retry-after"], "1");
    assert_eq!(code_of(refused).await, (429, "rate_limited".to_owned()));
    assert_eq!(server.visit_as("/v1/ticket-key", "203.0.113.5").await.status(), 200);
    server.clock.advance_ms(20);
    assert_eq!(server.visit_as("/v1/ticket-key", "2001:db8::1").await.status(), 200);
}

#[tokio::test]
async fn each_kind_of_account_write_has_its_own_budget() {
    let server = server(Some(GuardSettings::default())).await;
    let alice = server.cookie("alice").await;
    limited_after(&server.statuses(31, Method::PUT, "/v1/documents/layouts/one", &alice).await, 30);
    limited_after(&server.statuses(7, Method::PUT, "/v1/vault-blob", &alice).await, 6);
    limited_after(&server.statuses(13, Method::POST, "/v1/key-owners/claim", &alice).await, 12);
    let mut orders = server.statuses(25, Method::POST, "/v1/orders/intent", &alice).await;
    orders.extend(server.statuses(26, Method::POST, "/v1/orders/result", &alice).await);
    limited_after(&orders, 50);
    assert!(!server.statuses(1, Method::POST, "/v1/key-owners/beat", &alice).await.contains(&429));
    assert_eq!(server.request(Method::GET, "/v1/documents/layouts").header("cookie", &alice).send().await.unwrap().status(), 200);
    let bob = server.cookie("bob").await;
    assert_ne!(server.statuses(1, Method::PUT, "/v1/documents/layouts/one", &bob).await, [429]);
    server.clock.advance_ms(200);
    limited_after(&server.statuses(2, Method::PUT, "/v1/documents/layouts/one", &alice).await, 1);
}

#[tokio::test]
async fn a_batch_call_spends_one_order_write_from_the_budget_single_calls_share() {
    let server = server(Some(GuardSettings::default())).await;
    let alice = server.cookie("alice").await;
    let mut orders = server.statuses(20, Method::POST, "/v1/orders/intents?ledger=1", &alice).await;
    orders.extend(server.statuses(20, Method::POST, "/v1/orders/results?ledger=1", &alice).await);
    orders.extend(server.statuses(11, Method::POST, "/v1/orders/intent", &alice).await);
    limited_after(&orders, 50);
}

#[tokio::test]
async fn account_deletion_attempts_are_limited_per_hour() {
    let server = server_full(Some(GuardSettings::default()), 10, PUBLIC_MIN_ACCOUNT_AGE_SECS, Some(Arc::new(FailingGateway))).await;
    let alice = server.cookie("alice").await;
    let account = server.account(&alice).await;
    server.store.assign_cell(account, CellPlan::new(1, 10).unwrap()).await.unwrap();
    for _ in 0..4 {
        assert_eq!(server.request(Method::DELETE, "/v1/account").header("cookie", &alice).header("origin", &server.base).send().await.unwrap().status(), 415);
    }
    let statuses = server.statuses(4, Method::DELETE, "/v1/account", &alice).await;
    assert_eq!(statuses, [503, 503, 503, 429]);
}

#[tokio::test]
async fn a_foreign_origin_spends_nothing_and_the_vault_origin_can_read_its_refusal() {
    let server = server(Some(GuardSettings::default())).await;
    let alice = server.cookie("alice").await;
    for _ in 0..60 {
        assert_eq!(server.write(Method::POST, "/v1/orders/intent", &alice, "https://evil.example").await.status(), 403);
    }
    for _ in 0..50 {
        assert_ne!(server.write(Method::POST, "/v1/orders/intent", &alice, VAULT).await.status(), 429);
    }
    let refused = server.write(Method::POST, "/v1/orders/intent", &alice, VAULT).await;
    assert_eq!(refused.headers()["access-control-allow-origin"], VAULT);
    assert_eq!(code_of(refused).await, (429, "rate_limited".to_owned()));
}

#[tokio::test]
async fn the_router_without_guard_settings_limits_nothing() {
    let server = server(None).await;
    let alice = server.cookie("alice").await;
    assert!(!server.statuses(40, Method::PUT, "/v1/documents/layouts/one", &alice).await.contains(&429));
}

#[tokio::test]
async fn the_assist_opens_a_day_after_the_account_was_created() {
    let server = server(None).await;
    let cookie = server.cookie("alice").await;
    let (status, refused) = server.ask(&cookie).await;
    assert_eq!((status, refused["code"].as_str(), refused["retryAt"].as_str()), (403, Some("ai_blocked"), Some("2027-01-16T17:00:00+09:00")), "{refused}");
    assert!(refused["message"].as_str().unwrap().contains("24시간"));
    server.clock.advance_ms(PUBLIC_MIN_ACCOUNT_AGE_SECS * 1000 - 1000);
    let cookie = server.cookie("alice").await;
    assert_eq!(server.ask(&cookie).await.0, 403);
    server.clock.advance_ms(1000);
    assert_eq!(server.ask(&cookie).await.0, 200);
}

#[tokio::test]
async fn an_operator_overrides_one_accounts_assist_limits() {
    let server = server(None).await;
    let cookie = server.cookie("alice").await;
    let account = server.account(&cookie).await.to_base64url();
    server.clock.advance_ms(PUBLIC_MIN_ACCOUNT_AGE_SECS * 1000);
    let cookie = server.cookie("alice").await;
    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "blocked"})).await.status(), 204);
    let (status, refused) = server.ask(&cookie).await;
    assert_eq!((status, refused["code"].as_str()), (403, Some("ai_blocked")), "{refused}");
    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "plus", "dayCalls": 1})).await.status(), 204);
    assert_eq!(server.ask(&cookie).await.0, 200);
    let (status, refused) = server.ask(&cookie).await;
    assert_eq!((status, refused["code"].as_str(), refused["scope"].as_str()), (429, Some("ai_quota_exceeded"), Some("dayCalls")), "{refused}");
    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "free"})).await.status(), 204);
    assert_eq!(server.ask(&cookie).await.0, 200);
}

#[tokio::test]
async fn the_assist_limit_route_refuses_strangers_and_unknown_accounts() {
    let server = server(Some(behind_ingress(false))).await;
    let nobody = AccountId::from_bytes([9; 16]).to_base64url();
    assert_eq!(code_of(server.set_ai_limits(json!({"account": nobody, "tier": "free"})).await).await, (404, "account_not_found".to_owned()));
    assert_eq!(code_of(server.set_ai_limits(json!({"account": nobody, "tier": "gold"})).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(code_of(server.set_ai_limits(json!({"account": "x", "tier": "free"})).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(server.request(Method::POST, "/internal/v1/ai/limits").body("{}").send().await.unwrap().status(), 401);
    let tunneled = server.request(Method::POST, "/internal/v1/ai/limits").bearer_auth(TOKEN).header(IP_HEADER, "203.0.113.9").body("{}").send().await.unwrap();
    assert_eq!(tunneled.status(), 404);
}

#[test]
fn a_keyed_server_starts_with_the_public_assist_policy() {
    let values = |pairs: &[(&str, &str)]| pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect::<HashMap<_, _>>();
    let public = AssistConfig::from_values(&values(&[("TIKK_API_ANTHROPIC_API_KEY", "sk-ant-synthetic")])).unwrap();
    assert_eq!((public.settings.limits.day_calls, public.settings.limits.month_calls), (PUBLIC_DAY_CALLS, PUBLIC_MONTH_CALLS));
    assert_eq!((public.min_account_age_secs, public.daily_budget_micros), (86_400, 10_000_000));
    let raised = AssistConfig::from_values(&values(&[("TIKK_API_ANTHROPIC_API_KEY", "sk-ant-synthetic"), ("TIKK_API_AI_DAY_CALLS", "20")])).unwrap();
    assert_eq!(raised.settings.limits.day_calls, 20);
}

#[test]
fn only_the_named_login_routes_are_classified() {
    assert_eq!(LoginStep::of("/v1/auth/naver/callback"), Some(LoginStep::Callback));
    assert_eq!(LoginStep::of("/v1/session/google/start"), Some(LoginStep::Start));
    assert_eq!(LoginStep::of("/v1/session/connector"), None);
}

#[test]
fn the_client_address_is_the_last_one_the_ingress_wrote() {
    let admission = Admission::limited(behind_ingress(false));
    let mut headers = HeaderMap::new();
    assert_eq!(admission.client_ip(&headers), None);
    headers.append(IP_HEADER, HeaderValue::from_static("198.51.100.1, ::ffff:203.0.113.7"));
    assert_eq!(admission.client_ip(&headers), Some("203.0.113.7".parse().unwrap()));
}

#[test]
fn the_client_address_header_is_trusted_only_on_a_loopback_bind() {
    let values = |pairs: &[(&str, &str)]| pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect::<HashMap<_, _>>();
    let loopback: SocketAddr = "127.0.0.1:8790".parse().unwrap();
    let public: SocketAddr = "0.0.0.0:8790".parse().unwrap();
    let header = values(&[(CLIENT_IP_HEADER_NAME, "CF-Connecting-IP")]);
    assert_eq!(GuardSettings::from_values(&header, loopback).unwrap().client_ip_header, Some(HeaderName::from_static(IP_HEADER)));
    assert!(GuardSettings::from_values(&header, public).is_err());
    assert!(GuardSettings::from_values(&values(&[(CLIENT_IP_HEADER_NAME, "bad header")]), loopback).is_err());
    assert!(!GuardSettings::from_values(&values(&[]), public).unwrap().legal_ready);
    assert!(GuardSettings::from_values(&values(&[(LEGAL_READY_NAME, "1")]), loopback).unwrap().legal_ready);
    assert!(GuardSettings::from_values(&values(&[(LEGAL_READY_NAME, "yes")]), loopback).is_err());
}

#[tokio::test]
async fn clearing_stored_cap_refuses_to_restore_a_hundred_or_more_before_legal_ready() {
    let server = server_with_cap(Some(behind_ingress(false)), 250, PUBLIC_MIN_ACCOUNT_AGE_SECS).await;
    assert_eq!(server.operator(json!({"maxAccounts": 50})).await.status(), 200);
    assert_eq!(code_of(server.operator(json!({"maxAccounts": 100})).await).await, (409, "legal_not_ready".to_owned()));
    assert_eq!(code_of(server.operator(json!({"maxAccounts": null})).await).await, (409, "legal_not_ready".to_owned()));
    assert_eq!(server.signup_view().await["maxAccounts"], 50);
    assert_eq!(server.operator(json!({"signup": "paused"})).await.status(), 200);
}

#[tokio::test]
async fn per_account_assist_limits_show_in_status_refusal_message_and_blocked_availability() {
    let server = server_with_cap(None, 10, 3_600).await;
    let cookie = server.cookie("alice").await;
    let account = server.account(&cookie).await.to_base64url();

    let early_status: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &cookie).send().await.unwrap().json().await.unwrap();
    assert_eq!(early_status["availability"], "blocked", "{early_status}");
    assert!(early_status["retryAt"].as_str().is_some(), "{early_status}");
    let (status, refused) = server.ask(&cookie).await;
    assert_eq!(status, 403);
    assert!(refused["message"].as_str().unwrap().contains("1시간"), "{refused}");

    server.clock.advance_ms(3_600 * 1000);
    let cookie = server.cookie("alice").await;
    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "blocked"})).await.status(), 204);
    let blocked_status: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &cookie).send().await.unwrap().json().await.unwrap();
    assert_eq!(blocked_status["availability"], "blocked", "{blocked_status}");

    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "plus", "dayCalls": 50, "monthCalls": 500})).await.status(), 204);
    let plus_status: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &cookie).send().await.unwrap().json().await.unwrap();
    assert_eq!(plus_status["availability"], "ready", "{plus_status}");
    assert_eq!((plus_status["usage"]["limits"]["dayCalls"].as_u64(), plus_status["usage"]["limits"]["monthCalls"].as_u64()), (Some(50), Some(500)), "{plus_status}");

    assert_eq!(server.set_ai_limits(json!({"account": account, "tier": "plus", "dayCalls": 1})).await.status(), 204);
    assert_eq!(server.ask(&cookie).await.0, 200);
    let (status, limited) = server.ask(&cookie).await;
    assert_eq!(status, 429);
    assert!(limited["message"].as_str().unwrap().contains("1회"), "{limited}");
}

#[tokio::test]
async fn invalid_headers_and_unknown_paths_spend_no_write_budget() {
    let server = server(Some(GuardSettings::default())).await;
    let alice = server.cookie("alice").await;
    for _ in 0..40 {
        assert_eq!(server.request(Method::PUT, "/v1/documents/layouts/one").header("cookie", &alice).header("origin", &server.base).body("{}").send().await.unwrap().status(), 415);
        assert_eq!(server.write(Method::PUT, "/v1/documents/unknown-kind/one", &alice, &server.base).await.status(), 404);
    }
    limited_after(&server.statuses(31, Method::PUT, "/v1/documents/layouts/one", &alice).await, 30);
}

#[tokio::test]
async fn login_start_returns_html_even_under_global_ip_limit_and_all_internal_routes_hide_behind_ingress() {
    let server = server(Some(behind_ingress(false))).await;
    for (method, path) in [
        (Method::GET, "/internal/v1/health"),
        (Method::POST, "/internal/v1/audit"),
        (Method::POST, "/internal/v1/key-owners/claim"),
        (Method::GET, "/internal/v1/orders/unresolved?account=aaaaaaaaaaaaaaaaaaaaaa"),
        (Method::GET, "/internal/v1/gateway/drain-status?since_ms=0"),
        (Method::GET, "/internal/v1/heatmap/catalog"),
        (Method::GET, "/internal/v1/ai/budget"),
    ] {
        let tunneled = server.request(method.clone(), path).bearer_auth(TOKEN).header(IP_HEADER, "203.0.113.9").send().await.unwrap();
        assert_eq!(tunneled.status(), 404, "{method} {path}");
        assert_eq!(tunneled.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"), "{method} {path}");
    }
    for _ in 0..50 {
        assert_eq!(server.visit_as("/v1/ticket-key", "203.0.113.55").await.status(), 200);
    }
    let refused = server.visit_as("/v1/auth/google/start", "203.0.113.55").await;
    assert_eq!(refused.status(), 429);
    assert!(refused.headers()["content-type"].to_str().unwrap().starts_with("text/html"));
    assert!(refused.text().await.unwrap().contains("요청이 너무 잦습니다"));
}

#[tokio::test]
async fn gateway_key_owner_claim_returns_404_while_account_closure_is_in_progress() {
    let server = server(None).await;
    let cookie = server.cookie("closing-http").await;
    let account = server.account(&cookie).await;
    let pool = sqlx::sqlite::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(server._folder.path().join("api.db")).foreign_keys(true)).await.unwrap();
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1)").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    let claim = json!({
        "account": account.to_base64url(),
        "broker": "kiwoom",
        "keyFingerprint": "a".repeat(64),
        "place": "gateway",
        "holder": "b".repeat(32),
        "takeover": false
    });
    let response = server.request(Method::POST, "/internal/v1/key-owners/claim").bearer_auth(TOKEN).header("content-type", "application/json").body(claim.to_string()).send().await.unwrap();
    assert_eq!(response.status(), 404);
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM key_owners WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&pool).await.unwrap();
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn entering_an_identity_creates_account_and_terms_atomically_in_one_transaction() {
    let server = server(None).await;
    let version = crate::store::TermsVersion::parse(signup::TERMS_VERSION).unwrap();
    let before = server.store.storage_stats().unwrap().batches;
    let entered = server.store.enter_identity(LoginProvider::Google, "atomic-signup", START_MS / 1000, 10, &version).await.unwrap();
    let crate::store::IdentityEntry::Created(account) = entered else { panic!("새 계정이어야 한다") };
    assert_eq!(server.store.storage_stats().unwrap().batches - before, 1);
    assert_eq!(server.store.terms_acceptance(account).await.unwrap().unwrap().version, version);

    let pool = sqlx::sqlite::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(server._folder.path().join("api.db")).foreign_keys(true)).await.unwrap();
    sqlx::query("CREATE TRIGGER fail_identity_insert BEFORE INSERT ON identities BEGIN SELECT RAISE(ABORT, 'identity_failed'); END").execute(&pool).await.unwrap();
    assert!(server.store.enter_identity(LoginProvider::Google, "rolled-back", START_MS / 1000, 10, &version).await.is_err());
    sqlx::query("DROP TRIGGER fail_identity_insert").execute(&pool).await.unwrap();
    assert_eq!(server.store.account_count().await.unwrap(), 1);
}

#[tokio::test]
async fn internal_ai_budget_route_reports_today_spend_and_alert_flag() {
    let server = server(Some(behind_ingress(false))).await;
    let initial: Value = server.request(Method::GET, "/internal/v1/ai/budget").bearer_auth(TOKEN).send().await.unwrap().json().await.unwrap();
    assert_eq!((initial["costMicros"].as_i64(), initial["heldMicros"].as_i64(), initial["alerted"].as_bool()), (Some(0), Some(0), Some(false)), "{initial}");
    assert_eq!(server.request(Method::GET, "/internal/v1/ai/budget").send().await.unwrap().status(), 401);
}

#[tokio::test]
async fn head_login_requests_share_the_per_ip_login_budget() {
    let server = server(Some(behind_ingress(false))).await;
    for _ in 0..10 {
        assert_eq!(server.request(Method::HEAD, "/v1/auth/google/start").header(IP_HEADER, "203.0.113.77").send().await.unwrap().status(), 302);
    }
    let refused = server.request(Method::HEAD, "/v1/session/google/start").header(IP_HEADER, "203.0.113.77").send().await.unwrap();
    assert_eq!(refused.status(), 429);
    assert!(refused.headers().contains_key("retry-after"));
    for _ in 0..10 {
        assert_eq!(server.request(Method::HEAD, "/v1/auth/google/callback").header(IP_HEADER, "203.0.113.77").send().await.unwrap().status(), 400);
    }
    assert_eq!(server.request(Method::HEAD, "/v1/auth/google/callback").header(IP_HEADER, "203.0.113.77").send().await.unwrap().status(), 429);
}

#[tokio::test]
async fn opening_signup_with_a_stored_cap_of_a_hundred_or_more_is_refused_before_legal_ready() {
    let server = server(Some(behind_ingress(false))).await;
    server
        .store
        .set_signup_settings(crate::store::SignupSettings { gate: crate::store::SignupGate::Paused, max_accounts: Some(250) }, START_MS / 1000)
        .await
        .unwrap();
    assert_eq!(code_of(server.operator(json!({"signup": "open"})).await).await, (409, "legal_not_ready".to_owned()));
    assert_eq!(server.operator(json!({"signup": "paused"})).await.status(), 200);
    assert_eq!(server.operator(json!({"signup": "open", "maxAccounts": 50})).await.status(), 200);
}

#[tokio::test]
async fn blocked_tier_precedes_new_account_wait_and_circuit_breaker_on_both_get_and_post() {
    struct AlwaysFails;
    impl Provider for AlwaysFails {
        fn ask<'a>(&'a self, _body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
            Box::pin(async { Err(ProviderFailure::Rejected { status: 500, retry_after_secs: None }) })
        }
    }

    let idp_clock = Arc::new(account_server::ManualClock::new(account_server::UnixSeconds(START_MS / 1000)));
    let idp = FakeIdp::start(ClientCredentials { id: "google-client".into(), secret: "google-secret".into() }, ClientCredentials { id: "naver-client".into(), secret: "naver-secret".into() }, idp_clock).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let config = ApiConfig {
        public_url: PublicUrl::parse(&base).unwrap(),
        google: Some(GoogleConfig {
            client_id: "google-client".into(),
            client_secret: Secret::new("google-secret"),
            authorize_url: IdpUrl::parse(&idp.url("/google/authorize")).unwrap(),
            token_url: IdpUrl::parse(&idp.url("/google/token")).unwrap(),
        }),
        naver: None,
        cells: CellPlan::new(1, 10).unwrap(),
        max_accounts: 10,
        pending_login_limit: 100,
        vault_origin: Some(VAULT.to_owned()),
        internal_token: Some(Secret::new(TOKEN)),
        catalog_editors: HashSet::new(),
        catalog_token: None,
        operator: crate::config::OperatorConfig::default(),
        accumulate: crate::settings::ScheduledRuns::Off,
        gateway_tickets: GatewayTickets::On,
    };
    let scratch = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/tmp");
    std::fs::create_dir_all(&scratch).unwrap();
    let folder = tempfile::Builder::new().prefix("api-blocked-assist-").tempdir_in(scratch).unwrap();
    let store = Store::sqlite(&folder.path().join("api.db"), GroupCommit::On { wait: std::time::Duration::ZERO }).await.unwrap();
    let clock = Arc::new(ManualClock::new(START_MS));
    let signer = TicketSigner::from_seed(&[7; 32]).unwrap();
    let mut assist_config = AssistConfig::default();
    assist_config.settings.key = Some(server::config::Secret::new("sk-ant-synthetic".to_owned()));
    assist_config.settings.min_interval_secs = 0;
    assist_config.min_account_age_secs = 3_600;
    assist_config.breaker_failures = 1;
    assist_config.breaker_cooldown_secs = 600;
    let assist = Assist::with_provider(assist_config, Some(Arc::new(AlwaysFails)), clock.clone());
    let extras = crate::Extras { reads: None, gateway: None, shutdown: tokio::sync::watch::channel(false).1, assist, connector: Some(Arc::new(SubjectIsToken)) };
    let app = crate::router_with_assist(config, store.clone(), signer, clock.clone(), extras);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let server = Server { base, clock, store, idp, http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap(), _folder: folder };

    let alice = server.cookie("alice").await;
    let alice_id = server.account(&alice).await.to_base64url();
    assert_eq!(server.set_ai_limits(json!({"account": alice_id, "tier": "blocked"})).await.status(), 204);

    let get_early: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &alice).send().await.unwrap().json().await.unwrap();
    assert_eq!((get_early["availability"].as_str(), get_early["retryAt"].is_null(), get_early["usage"].is_null()), (Some("blocked"), true, true), "{get_early}");
    let (post_status, post_early) = server.ask(&alice).await;
    assert_eq!((post_status, post_early["code"].as_str(), post_early["retryAt"].is_null()), (403, Some("ai_blocked"), true), "{post_early}");

    let bob = server.cookie("bob").await;
    server.clock.advance_ms(3_600 * 1000);
    let _ = server.ask(&bob).await;
    let bob_status: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &bob).send().await.unwrap().json().await.unwrap();
    assert_eq!(bob_status["availability"], "upstreamPaused", "{bob_status}");

    let get_paused: Value = server.request(Method::GET, "/api/script/assist").header("cookie", &alice).send().await.unwrap().json().await.unwrap();
    assert_eq!((get_paused["availability"].as_str(), get_paused["retryAt"].is_null()), (Some("blocked"), true), "{get_paused}");
    let (post_status, post_paused) = server.ask(&alice).await;
    assert_eq!((post_status, post_paused["code"].as_str(), post_paused["retryAt"].is_null()), (403, Some("ai_blocked"), true), "{post_paused}");
}
