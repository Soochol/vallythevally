use std::borrow::Cow;
use std::sync::Arc;
use std::time::Duration;

use api::mail::EmailDelivery;
use api::script_assist::config::AssistConfig;
use api::store::ai::{AiLimitOverride, AiTier};
use api::store::{SettingsEditor, SignupGate, SignupSettings, Store};
use axum::routing::{get, put};
use contract::audit::{AuditEvent, AuditPage};
use contract::device::DeviceKeyFingerprint;
use contract::ops::{OpsAssistCalls, OpsFeedLimits, OpsMailControl, OpsMailLimit, OpsRealtimeLimits, OpsServiceSettings, USAGE_CEILINGS};
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;
use server::script_assist::provider::Provider;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{ConnectOptions, Connection};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::common::{self, Browser, Device, START_SECS, TICKET_SEED};
use crate::email_login::{Outbox, Recorder};
use crate::realtime_limits::{Hub, Staff, staff};
use crate::script_assist::{Fake, GOOD, ask_body, code, config, refusal, result_of};

const SETTINGS: &str = "/v1/ops/service-settings";
const FEED: &str = "/v1/ops/feed-limits";
const CALLS: &str = "/v1/ops/assist-calls";
const MAIL: &str = "/v1/ops/mail-limit";
const REALTIME: &str = "/v1/ops/realtime-limits";
const NEVER_AGAIN: Duration = Duration::from_secs(3600);
const SOON: Duration = Duration::from_millis(50);
const BOOT_FEED: OpsFeedLimits = OpsFeedLimits { visitor_symbols: 2, visitor_connections_per_address: 10, connections_per_account: 5 };
const CHOSEN_FEED: OpsFeedLimits = OpsFeedLimits { visitor_symbols: 4, visitor_connections_per_address: 7, connections_per_account: 3 };
const REALTIME_CHOSEN: OpsRealtimeLimits = OpsRealtimeLimits { max_connections: 60, max_visitor_connections: 20 };

#[derive(Default)]
struct Server {
    hub: Option<String>,
    interval: Option<Duration>,
    assist: Option<AssistConfig>,
    provider: Option<Arc<Fake>>,
    mail: Option<u32>,
}

struct Api {
    operator: Browser,
    base: String,
    sent: Arc<Outbox>,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl Api {
    async fn stop(self) {
        self.stop.send(true).unwrap();
        self.task.await.unwrap();
    }
}

async fn api(staff: &Staff, server: Server) -> Api {
    let store = Store::sqlite(&staff.harness.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut api_config = staff.harness.config.clone();
    api_config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    api_config.operator.accounts.insert(staff.account);
    api_config.operator.feed_internal_url = server.hub.map(|hub| api::config::parse_feed_internal_url(&hub).unwrap());
    api_config.operator.hub_limits_interval = server.interval.unwrap_or(NEVER_AGAIN);
    let (stop, mut stopped) = watch::channel(false);
    let assist_config = server.assist.unwrap_or_else(|| AssistConfig::from_values(&Default::default()).unwrap());
    let assist = api::script_assist::Assist::with_provider(assist_config, server.provider.map(|fake| fake as Arc<dyn Provider>), staff.harness.clock.clone());
    let sent = Arc::new(Outbox::default());
    let mail = server.mail.map(|daily_limit| EmailDelivery { mailer: Arc::new(Recorder(sent.clone())), daily_limit });
    let extras = api::Extras { reads: None, shutdown: stopped.clone(), assist, connector: None, mail };
    let app = api::router_with_assist(api_config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), staff.harness.clock.clone(), extras);
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await
            .unwrap()
    });
    Api { operator: staff.operator.on(base.clone()), base, sent, stop, task }
}

fn with_hub(hub: &Hub) -> Server {
    Server { hub: Some(hub.url()), ..Server::default() }
}

fn with_keys() -> Server {
    Server { assist: Some(config()), provider: Some(Fake::new(vec![])), mail: Some(300), ..Server::default() }
}

fn feed_body(limits: OpsFeedLimits) -> String {
    serde_json::to_string(&limits).unwrap()
}

fn calls(day_calls: u32, month_calls: u32) -> OpsAssistCalls {
    OpsAssistCalls { day_calls, month_calls }
}

fn calls_body(day_calls: u32, month_calls: u32) -> String {
    serde_json::to_string(&calls(day_calls, month_calls)).unwrap()
}

fn mail_body(daily_limit: u32) -> String {
    serde_json::to_string(&OpsMailLimit { daily_limit }).unwrap()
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

async fn post(operator: &mut Browser, path: &str, body: &str) -> OpsServiceSettings {
    settings_of(operator.post(path, body).await).await
}

async fn refused_with(operator: &mut Browser, path: &str, body: &str) -> (u16, String) {
    common::answer(operator.post(path, body).await).await
}

async fn records(browser: &mut Browser) -> Vec<(i64, Option<DeviceKeyFingerprint>, AuditEvent)> {
    let url = format!("{}/v1/audit", browser.base);
    let page: AuditPage = browser.get(&url).await.json().await.unwrap();
    let mut records: Vec<_> = page
        .records
        .iter()
        .map(|record| record.entry().unwrap())
        .filter(|entry| matches!(entry.event, AuditEvent::FeedLimitsChanged { .. } | AuditEvent::AssistCallsChanged { .. } | AuditEvent::MailLimitChanged { .. }))
        .map(|entry| (entry.at_ms, entry.device_key, entry.event))
        .collect();
    records.sort_by_key(|(at_ms, ..)| *at_ms);
    records
}

async fn feed_in_use(hub: &Hub) -> OpsFeedLimits {
    let health: serde_json::Value = reqwest::Client::builder().no_proxy().build().unwrap().get(format!("{}/internal/v1/health", hub.url())).send().await.unwrap().json().await.unwrap();
    let number = |name: &str| u32::try_from(health[name].as_u64().unwrap()).unwrap();
    OpsFeedLimits { visitor_symbols: number("maxVisitorSymbols"), visitor_connections_per_address: number("maxVisitorConnectionsPerAddress"), connections_per_account: number("maxConnectionsPerAccount") }
}

async fn wait_until_feed_in_use(hub: &Hub, expected: OpsFeedLimits) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while feed_in_use(hub).await != expected {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("허브에 {expected:?}가 적용되지 않았다"));
}

#[tokio::test]
async fn an_unchosen_feed_limit_shows_what_the_hub_uses_and_a_saved_one_reaches_it_at_once() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, with_hub(&hub)).await;
    let before = settings(&mut api.operator).await;
    assert_eq!((before.feed_limits, before.usage_ceilings), (Some(BOOT_FEED), USAGE_CEILINGS));

    let answered = post(&mut api.operator, FEED, &feed_body(CHOSEN_FEED)).await;

    assert_eq!(answered.feed_limits, Some(CHOSEN_FEED));
    assert_eq!(feed_in_use(&hub).await, CHOSEN_FEED);
    assert_eq!(settings(&mut api.operator).await, answered);
}

#[tokio::test]
async fn a_restarted_hub_gets_the_saved_feed_limits_again() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, Server { interval: Some(SOON), ..with_hub(&hub) }).await;
    post(&mut api.operator, FEED, &feed_body(CHOSEN_FEED)).await;

    let hub = Hub::start_at(hub.stop().await).await;

    wait_until_feed_in_use(&hub, CHOSEN_FEED).await;
}

#[tokio::test]
async fn a_restarted_api_applies_the_saved_feed_limits_as_soon_as_it_starts() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut first = api(&staff, with_hub(&hub)).await;
    post(&mut first.operator, FEED, &feed_body(CHOSEN_FEED)).await;
    first.stop().await;
    let hub = Hub::start_at(hub.stop().await).await;
    assert_eq!(feed_in_use(&hub).await, BOOT_FEED);

    let _second = api(&staff, with_hub(&hub)).await;

    wait_until_feed_in_use(&hub, CHOSEN_FEED).await;
}

async fn half_broken_hub(broken: &'static str) -> (String, mpsc::UnboundedReceiver<&'static str>) {
    let (arrived, arrivals) = mpsc::unbounded_channel();
    let route = |path: &'static str| {
        let arrived = arrived.clone();
        put(move || async move {
            arrived.send(path).unwrap();
            if path == broken { axum::http::StatusCode::NOT_FOUND } else { axum::http::StatusCode::OK }
        })
    };
    let app = axum::Router::new()
        .route("/internal/v1/limits", route("limits"))
        .route("/internal/v1/feed-limits", route("feed-limits"))
        .route("/internal/v1/health", get(|| async { axum::http::StatusCode::NOT_FOUND }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, arrivals)
}

async fn choose_both(staff: &Staff) {
    let editor = SettingsEditor { account: staff.account, device_key: None };
    staff.harness.store.set_realtime_limits(REALTIME_CHOSEN, REALTIME_CHOSEN, editor, START_SECS * 1000).await.unwrap();
    staff.harness.store.set_feed_limits(CHOSEN_FEED, BOOT_FEED, editor, START_SECS * 1000).await.unwrap();
}

#[tokio::test]
async fn one_limit_group_the_hub_refuses_does_not_hold_back_the_other() {
    for broken in ["limits", "feed-limits"] {
        let staff = staff().await;
        choose_both(&staff).await;
        let (url, mut arrivals) = half_broken_hub(broken).await;

        let _api = api(&staff, Server { hub: Some(url), interval: Some(SOON), ..Server::default() }).await;

        let mut seen = Vec::new();
        for _ in 0..4 {
            seen.push(tokio::time::timeout(Duration::from_secs(5), arrivals.recv()).await.unwrap().unwrap());
        }
        assert_eq!(seen, ["limits", "feed-limits", "limits", "feed-limits"], "{broken}");
    }
}

#[tokio::test]
async fn only_the_chosen_limit_group_is_sent_to_the_hub() {
    let staff = staff().await;
    staff.harness.store.set_feed_limits(CHOSEN_FEED, BOOT_FEED, SettingsEditor { account: staff.account, device_key: None }, START_SECS * 1000).await.unwrap();
    let (url, mut arrivals) = half_broken_hub("limits").await;

    let _api = api(&staff, Server { hub: Some(url), interval: Some(SOON), ..Server::default() }).await;

    for _ in 0..3 {
        assert_eq!(tokio::time::timeout(Duration::from_secs(5), arrivals.recv()).await.unwrap(), Some("feed-limits"));
    }
}

#[tokio::test]
async fn with_the_hub_down_a_never_chosen_feed_limit_is_not_saved_but_a_chosen_one_is() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let url = hub.url();
    let addr = hub.stop().await;
    let mut api = api(&staff, Server { hub: Some(url), interval: Some(SOON), ..Server::default() }).await;
    assert_eq!(settings(&mut api.operator).await.feed_limits, None);
    assert_eq!(refused_with(&mut api.operator, FEED, &feed_body(CHOSEN_FEED)).await, (503, "hub_limits_unreadable".to_owned()));
    assert_eq!((staff.harness.store.feed_limits().await.unwrap(), records(&mut api.operator).await), (None, Vec::new()));

    staff.harness.store.set_feed_limits(BOOT_FEED, BOOT_FEED, SettingsEditor { account: staff.account, device_key: None }, START_SECS * 1000).await.unwrap();
    assert_eq!(post(&mut api.operator, FEED, &feed_body(CHOSEN_FEED)).await.feed_limits, Some(CHOSEN_FEED));

    let hub = Hub::start_at(addr).await;
    wait_until_feed_in_use(&hub, CHOSEN_FEED).await;
}

async fn ask(user: &mut Browser) -> reqwest::Response {
    user.post("/api/script/assist", &ask_body("손절 10%로")).await
}

async fn answered(user: &mut Browser) {
    let response = ask(user).await;
    assert_eq!(response.status(), 200);
    assert_eq!(result_of(&response.text().await.unwrap())["kind"], "done");
}

async fn over_quota(user: &mut Browser) {
    refusal(ask(user).await, 429, "ai_quota_exceeded").await;
}

async fn used_today(user: &mut Browser) -> (u64, u64) {
    let status = crate::script_assist::status(user).await;
    (status["usage"]["spent"]["dayCalls"].as_u64().unwrap(), status["usage"]["limits"]["dayCalls"].as_u64().unwrap())
}

#[tokio::test]
async fn new_assist_calls_judge_the_next_question_keep_what_was_used_and_leave_an_account_override_alone() {
    let staff = staff().await;
    let fake = Fake::new(vec![code(GOOD), code(GOOD), code(GOOD)]);
    let mut api = api(&staff, Server { assist: Some(config()), provider: Some(fake.clone()), ..Server::default() }).await;
    let mut alice = staff.harness.login("naver", "alice").await.on(api.base.clone());
    let mut bob = staff.harness.login("naver", "bob").await.on(api.base.clone());
    let bob_account = AccountId::from_base64url(&common::account_of(&mut bob).await).unwrap();
    let key = staff.harness.store.ai_quota_key_of(bob_account).await.unwrap().unwrap();
    let own = AiLimitOverride { tier: AiTier::Free, day_calls: Some(1), month_calls: None, day_tokens: None, month_tokens: None };
    staff.harness.store.ai_set_limits(key, own, staff.harness.now_ms()).await.unwrap();
    answered(&mut alice).await;

    assert_eq!(post(&mut api.operator, CALLS, &calls_body(1, 100)).await.assist_calls, calls(1, 100));

    assert_eq!(used_today(&mut alice).await, (1, 1));
    over_quota(&mut alice).await;
    assert_eq!(fake.calls(), 1);

    post(&mut api.operator, CALLS, &calls_body(2, 100)).await;

    assert_eq!(used_today(&mut alice).await, (1, 2));
    staff.harness.clock.advance_ms(6_000);
    answered(&mut alice).await;
    over_quota(&mut alice).await;
    answered(&mut bob).await;
    assert_eq!(used_today(&mut bob).await, (1, 1));
    over_quota(&mut bob).await;
    assert_eq!(fake.calls(), 3);
}

async fn request_mail(staff: &Staff, base: &str, email: &str) -> u16 {
    let mut browser = staff.harness.browser().on(base.to_owned());
    browser.post("/v1/email-login", &format!(r#"{{"email":"{email}","returnTo":"/"}}"#)).await.status().as_u16()
}

#[tokio::test]
async fn a_new_mail_limit_judges_the_next_send_against_what_the_last_day_already_sent() {
    let staff = staff().await;
    let mut api = api(&staff, Server { mail: Some(5), ..Server::default() }).await;
    assert_eq!(settings(&mut api.operator).await.mail, OpsMailControl { server_configured: true, daily_limit: 5 });
    for index in 0..2 {
        assert_eq!(request_mail(&staff, &api.base, &format!("m-{index}@example.test")).await, 200);
    }

    assert_eq!(post(&mut api.operator, MAIL, &mail_body(2)).await.mail, OpsMailControl { server_configured: true, daily_limit: 2 });
    assert_eq!(request_mail(&staff, &api.base, "m-2@example.test").await, 429);
    assert_eq!(api.sent.count(), 2);

    post(&mut api.operator, MAIL, &mail_body(3)).await;
    assert_eq!(request_mail(&staff, &api.base, "m-2@example.test").await, 200);
    assert_eq!(request_mail(&staff, &api.base, "m-3@example.test").await, 429);
    assert_eq!(api.sent.count(), 3);
}

#[tokio::test]
async fn values_outside_the_range_are_refused_and_leave_the_previous_value_and_the_log() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, Server { hub: Some(hub.url()), ..with_keys() }).await;
    post(&mut api.operator, FEED, &feed_body(CHOSEN_FEED)).await;
    post(&mut api.operator, CALLS, &calls_body(20, 200)).await;
    post(&mut api.operator, MAIL, &mail_body(50)).await;
    let before = (settings(&mut api.operator).await, records(&mut api.operator).await);

    let feed = |visitor_symbols, visitor_connections_per_address, connections_per_account| feed_body(OpsFeedLimits { visitor_symbols, visitor_connections_per_address, connections_per_account });
    let refused = [
        (FEED, "feed_limits_out_of_range", vec![feed(0, 1, 1), feed(101, 1, 1), feed(1, 0, 1), feed(1, 101, 1), feed(1, 1, 0), feed(1, 1, 51), r#"{"visitorSymbols":1}"#.to_owned(), feed(1, 1, 1).replace('}', r#","extra":1}"#), "[".to_owned()]),
        (CALLS, "assist_calls_out_of_range", vec![calls_body(0, 1), calls_body(1001, 2000), calls_body(1, 10001), calls_body(1, 0), calls_body(11, 10), r#"{"dayCalls":-1,"monthCalls":5}"#.to_owned(), r#"{"dayCalls":5}"#.to_owned()]),
        (MAIL, "mail_limit_out_of_range", vec![mail_body(0), mail_body(10001), r#"{"dailyLimit":1.5}"#.to_owned(), "{}".to_owned()]),
    ];
    for (path, code, bodies) in refused {
        for body in bodies {
            assert_eq!(refused_with(&mut api.operator, path, &body).await, (400, code.to_owned()), "{path} {body}");
        }
    }

    assert_eq!((settings(&mut api.operator).await, records(&mut api.operator).await), before);
    assert_eq!(feed_in_use(&hub).await, CHOSEN_FEED);
    post(&mut api.operator, FEED, &feed(100, 100, 50)).await;
    post(&mut api.operator, CALLS, &calls_body(1000, 10000)).await;
    post(&mut api.operator, CALLS, &calls_body(1, 1)).await;
    post(&mut api.operator, MAIL, &mail_body(10000)).await;
}

#[tokio::test]
async fn a_server_without_an_assist_key_or_a_mail_server_shows_the_defaults_and_refuses_the_change() {
    let staff = staff().await;
    let mut api = api(&staff, Server::default()).await;
    let shown = settings(&mut api.operator).await;
    assert_eq!((shown.assist_calls, shown.mail, shown.feed_limits), (calls(10, 100), OpsMailControl { server_configured: false, daily_limit: 300 }, None));

    assert_eq!(refused_with(&mut api.operator, CALLS, &calls_body(1, 1)).await, (409, "assist_key_missing".to_owned()));
    assert_eq!(refused_with(&mut api.operator, MAIL, &mail_body(1)).await, (409, "mail_server_missing".to_owned()));

    assert_eq!(settings(&mut api.operator).await, shown);
    assert_eq!(records(&mut api.operator).await, Vec::new());
}

#[tokio::test]
async fn chosen_values_outlive_a_restart_and_unchosen_ones_follow_the_environment() {
    let staff = staff().await;
    let environment = |day: &str, mail: u32| {
        let values = [("TIKK_API_ANTHROPIC_API_KEY", "sk-ant-synthetic"), ("TIKK_API_AI_DAY_CALLS", day)].map(|(name, value)| (name.to_owned(), value.to_owned()));
        Server { assist: Some(AssistConfig::from_values(&values.into_iter().collect()).unwrap()), provider: Some(Fake::new(vec![])), mail: Some(mail), ..Server::default() }
    };
    let shown = |settings: OpsServiceSettings| (settings.assist_calls, settings.mail.daily_limit);
    let mut first = api(&staff, environment("7", 40)).await;
    assert_eq!(shown(settings(&mut first.operator).await), (calls(7, 100), 40));
    first.stop().await;

    let mut second = api(&staff, environment("8", 41)).await;
    assert_eq!(shown(settings(&mut second.operator).await), (calls(8, 100), 41));
    post(&mut second.operator, CALLS, &calls_body(3, 30)).await;
    post(&mut second.operator, MAIL, &mail_body(12)).await;
    second.stop().await;

    let mut third = api(&staff, environment("9", 42)).await;
    assert_eq!(shown(settings(&mut third.operator).await), (calls(3, 30), 12));
    third.stop().await;

    let mut keyless = api(&staff, Server::default()).await;
    assert_eq!(shown(settings(&mut keyless.operator).await), (calls(3, 30), 12));
}

#[tokio::test]
async fn only_an_operator_on_our_own_page_can_change_a_usage_limit() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, Server { hub: Some(hub.url()), ..with_keys() }).await;
    let mut plain = staff.harness.login("naver", "plain").await.on(api.base.clone());
    let mut anonymous = staff.harness.browser().on(api.base.clone());
    let before = settings(&mut api.operator).await;

    for (path, body) in [(FEED, feed_body(CHOSEN_FEED)), (CALLS, calls_body(3, 30)), (MAIL, mail_body(3))] {
        assert_eq!(anonymous.send(Method::POST, path, &body).await.status(), 401, "{path}");
        assert_eq!(plain.send(Method::POST, path, &body).await.status(), 404, "{path}");
        assert_eq!(api.operator.send_from(Method::POST, path, &body, "https://evil.example").await.status(), 403, "{path}");
        for method in [Method::GET, Method::PUT, Method::DELETE, Method::PATCH] {
            assert_eq!(api.operator.send(method.clone(), path, &body).await.status(), 405, "{method} {path}");
            assert_eq!(plain.send(method.clone(), path, &body).await.status(), 404, "{method} {path}");
            assert_eq!(anonymous.send(method.clone(), path, &body).await.status(), 401, "{method} {path}");
        }
    }

    assert_eq!(settings(&mut api.operator).await, before);
    assert_eq!(feed_in_use(&hub).await, BOOT_FEED);
    assert_eq!(records(&mut api.operator).await, Vec::new());
}

#[tokio::test]
async fn each_change_leaves_one_record_of_who_when_and_both_values_and_a_repeat_leaves_none() {
    let staff = staff().await;
    let hub = Hub::start().await;
    let mut api = api(&staff, Server { hub: Some(hub.url()), ..with_keys() }).await;
    let device = Device::new();
    assert_eq!(api.operator.post("/v1/device-key", &device.binding(staff.harness.now_ms())).await.status(), 200);
    let who = Some(device.public_key().fingerprint());
    staff.harness.store.set_signup_settings(SignupSettings { gate: SignupGate::Open, max_accounts: Some(7) }, START_SECS).await.unwrap();
    let mut expected = Vec::new();

    for (path, body, event) in [
        (FEED, feed_body(CHOSEN_FEED), AuditEvent::FeedLimitsChanged { from: BOOT_FEED, to: CHOSEN_FEED }),
        (CALLS, calls_body(3, 30), AuditEvent::AssistCallsChanged { from: calls(30, 300), to: calls(3, 30) }),
        (MAIL, mail_body(12), AuditEvent::MailLimitChanged { from: OpsMailLimit { daily_limit: 300 }, to: OpsMailLimit { daily_limit: 12 } }),
        (FEED, feed_body(BOOT_FEED), AuditEvent::FeedLimitsChanged { from: CHOSEN_FEED, to: BOOT_FEED }),
        (CALLS, calls_body(4, 40), AuditEvent::AssistCallsChanged { from: calls(3, 30), to: calls(4, 40) }),
        (MAIL, mail_body(13), AuditEvent::MailLimitChanged { from: OpsMailLimit { daily_limit: 12 }, to: OpsMailLimit { daily_limit: 13 } }),
    ] {
        staff.harness.clock.advance_ms(1_234);
        expected.push((staff.harness.now_ms(), who, event));
        post(&mut api.operator, path, &body).await;
        staff.harness.clock.advance_ms(1_000);
        post(&mut api.operator, path, &body).await;
        assert_eq!(records(&mut api.operator).await, expected);
    }

    assert_eq!(staff.harness.store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Open, max_accounts: Some(7) });
    assert_eq!(staff.harness.store.realtime_limits().await.unwrap(), None);
    post(&mut api.operator, REALTIME, r#"{"maxConnections":60,"maxVisitorConnections":20}"#).await;
    post(&mut api.operator, "/v1/ops/signup", r#"{"maxAccounts":9}"#).await;
    let after = settings(&mut api.operator).await;
    assert_eq!((after.feed_limits, after.assist_calls, after.mail.daily_limit), (Some(BOOT_FEED), calls(4, 40), 13));
    let mut plain = staff.harness.login("naver", "plain").await;
    assert_eq!(records(&mut plain).await, Vec::new());
}

#[tokio::test]
async fn the_database_itself_refuses_a_usage_limit_outside_the_range() {
    let staff = staff().await;
    let store = &staff.harness.store;
    let editor = SettingsEditor { account: staff.account, device_key: None };
    let now = START_SECS * 1000;
    for (visitor_symbols, visitor_connections_per_address, connections_per_account) in [(0, 1, 1), (101, 1, 1), (1, 0, 1), (1, 101, 1), (1, 1, 0), (1, 1, 51)] {
        let broken = OpsFeedLimits { visitor_symbols, visitor_connections_per_address, connections_per_account };
        assert!(store.set_feed_limits(broken, BOOT_FEED, editor, now).await.is_err(), "{broken:?}");
    }
    for broken in [calls(0, 1), calls(1001, 2000), calls(1, 10001), calls(11, 10)] {
        assert!(store.set_assist_calls(broken, calls(10, 100), editor, now).await.is_err(), "{broken:?}");
    }
    for daily_limit in [0, 10001] {
        assert!(store.set_mail_limit(OpsMailLimit { daily_limit }, OpsMailLimit { daily_limit: 300 }, editor, now).await.is_err(), "{daily_limit}");
    }
    assert_eq!((store.feed_limits().await.unwrap(), store.assist_calls().await.unwrap(), store.mail_limit().await.unwrap()), (None, None, None));

    let mut database = SqliteConnectOptions::new().filename(staff.harness.database.sqlite_path().unwrap()).connect().await.unwrap();
    for half in ["visitor_symbols = 1", "assist_day_calls = 1", "connections_per_account = 1", "assist_month_calls = 1"] {
        sqlx::query("INSERT OR IGNORE INTO service_settings (singleton, signup, updated_at) VALUES (1, 'open', 1)").execute(&mut database).await.unwrap();
        assert!(sqlx::query(sqlx::AssertSqlSafe(format!("UPDATE service_settings SET {half}"))).execute(&mut database).await.is_err(), "{half}");
    }
}

#[tokio::test]
async fn a_database_made_before_the_usage_limits_keeps_its_service_settings() {
    const BEFORE_USAGE_LIMITS: i64 = 22;
    let folder = tempfile::Builder::new().prefix("api-usage-limits-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
    let mut earlier = SqliteConnection::connect_with(&options).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_USAGE_LIMITS).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at, max_connections, max_visitor_connections, assist_enabled) VALUES (1, 'paused', 33, 1, 20, 5, 0)").execute(&mut earlier).await.unwrap();
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();

    assert_eq!(store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Paused, max_accounts: Some(33) });
    assert_eq!(store.realtime_limits().await.unwrap(), Some(OpsRealtimeLimits { max_connections: 20, max_visitor_connections: 5 }));
    assert_eq!(store.assist_override().await.unwrap().enabled, Some(false));
    assert_eq!((store.feed_limits().await.unwrap(), store.assist_calls().await.unwrap(), store.mail_limit().await.unwrap()), (None, None, None));
}
