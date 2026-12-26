use std::borrow::Cow;
use std::sync::Arc;

use api::clock::Clock;
use api::store::{AssistOverride, SignupGate, SignupSettings, Store};
use contract::audit::{AuditEvent, AuditPage};
use contract::device::DeviceKeyFingerprint;
use contract::ops::{OpsAssist, OpsAssistControl, OpsAssistSettings, OpsAssistUsage, OpsCell, OpsServiceSettings, OpsStatus, VisitorAccess};
use contract::ticket::AccountId;
use reqwest::Method;
use server::script_assist::provider::Provider;
use sqlx::{ConnectOptions, Connection, SqliteConnection, sqlite::SqliteConnectOptions};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::common::{self, Browser, Harness, START_SECS, TICKET_SEED};
use crate::script_assist::{BAD, Fake, GOOD, OPERATOR_KEY, ask_body, code, config, refusal, result_of, status};
use api::script_assist::config::AssistConfig;
use contract::ticket::TicketSigner;
use common::Device;

const ASSIST: &str = "/v1/ops/assist";
const SETTINGS: &str = "/v1/ops/service-settings";
const STATUS: &str = "/v1/ops/status";
const QUESTION: &str = "손절 10%로";
const ENV_BUDGET: i64 = 10_000_000;

struct Staff {
    harness: Harness,
    operator: Browser,
    account: AccountId,
}

async fn staff() -> Staff {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let account = AccountId::from_base64url(&common::account_of(&mut operator).await).unwrap();
    Staff { harness, operator, account }
}

struct Api {
    operator: Browser,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl Api {
    async fn stop(self) {
        self.stop.send(true).unwrap();
        self.task.await.unwrap();
    }

    async fn user(&self, staff: &Staff, subject: &str) -> Browser {
        staff.harness.login("naver", subject).await.on(self.operator.base.clone())
    }
}

async fn api(staff: &Staff, config: AssistConfig, provider: Option<Arc<Fake>>) -> Api {
    let store = Store::sqlite(&staff.harness.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut api_config = staff.harness.config.clone();
    api_config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    api_config.operator.accounts.insert(staff.account);
    let (stop, mut stopped) = watch::channel(false);
    let assist = api::script_assist::Assist::with_provider(config, provider.map(|fake| fake as Arc<dyn Provider>), staff.harness.clock.clone());
    let extras = api::Extras { reads: None, shutdown: stopped.clone(), assist, connector: None, mail: None };
    let app = api::router_with_assist(api_config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), staff.harness.clock.clone(), extras);
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await
            .unwrap()
    });
    Api { operator: staff.operator.on(base), stop, task }
}

fn env_budget(daily_budget_micros: i64) -> AssistConfig {
    let mut config = config();
    config.daily_budget_micros = daily_budget_micros;
    config
}

async fn settings_of(response: reqwest::Response) -> OpsServiceSettings {
    let (status, text) = common::answer(response).await;
    assert_eq!(status, 200, "{text}");
    assert!(!text.contains(OPERATOR_KEY));
    serde_json::from_str(&text).unwrap()
}

async fn view(operator: &mut Browser) -> OpsAssistControl {
    let url = format!("{}{SETTINGS}", operator.base);
    settings_of(operator.get(&url).await).await.assist
}

async fn change(operator: &mut Browser, body: &str) -> OpsAssistControl {
    settings_of(operator.post(ASSIST, body).await).await.assist
}

fn control(enabled: bool, daily_budget_micros: i64, key_configured: bool) -> OpsAssistControl {
    OpsAssistControl { enabled, daily_budget_micros, key_configured, daily_budget_ceiling_micros: 100_000_000 }
}

fn chosen(enabled: bool, daily_budget_micros: i64) -> OpsAssistSettings {
    OpsAssistSettings { enabled, daily_budget_micros }
}

async fn shown(operator: &mut Browser) -> OpsAssist {
    let url = format!("{}{STATUS}", operator.base);
    let status: OpsStatus = operator.get(&url).await.json().await.unwrap();
    status.assist
}

fn usage(cell: &OpsCell<OpsAssistUsage>) -> OpsAssistUsage {
    match cell {
        OpsCell::Known(usage) => *usage,
        OpsCell::Unknown => panic!("AI 사용량을 알 수 없다"),
    }
}

async fn records(browser: &mut Browser) -> Vec<(i64, Option<DeviceKeyFingerprint>, AuditEvent)> {
    let url = format!("{}/v1/audit", browser.base);
    let page: AuditPage = browser.get(&url).await.json().await.unwrap();
    page.records
        .iter()
        .map(|record| record.entry().unwrap())
        .filter(|entry| matches!(entry.event, AuditEvent::AssistSettingsChanged { .. }))
        .map(|entry| (entry.at_ms, entry.device_key, entry.event))
        .collect()
}

async fn answered(user: &mut Browser) {
    let response = user.post("/api/script/assist", &ask_body(QUESTION)).await;
    assert_eq!(response.status(), 200);
    assert_eq!(result_of(&response.text().await.unwrap())["kind"], "done");
}

async fn refused(user: &mut Browser, code: &str) {
    refusal(user.post("/api/script/assist", &ask_body(QUESTION)).await, 503, code).await;
}

#[tokio::test]
async fn turning_it_off_and_on_applies_to_the_next_question_without_a_restart() {
    let staff = staff().await;
    let fake = Fake::new(vec![code(GOOD), code(GOOD)]);
    let mut api = api(&staff, config(), Some(fake.clone())).await;
    let mut alice = api.user(&staff, "alice").await;
    answered(&mut alice).await;

    assert_eq!(change(&mut api.operator, r#"{"enabled":false}"#).await, control(false, ENV_BUDGET, true));
    refused(&mut alice, "ai_disabled").await;
    assert_eq!(status(&mut alice).await["availability"], "disabled");
    assert_eq!(fake.calls(), 1);

    assert_eq!(change(&mut api.operator, r#"{"enabled":true}"#).await, control(true, ENV_BUDGET, true));
    assert_eq!(status(&mut alice).await["availability"], "ready");
    answered(&mut alice).await;
    assert_eq!(fake.calls(), 2);
}

#[tokio::test]
async fn a_question_already_running_finishes_under_the_settings_it_started_with_and_is_charged() {
    for (replies, attempts) in [(vec![code(GOOD)], 1), (vec![code(BAD), code(GOOD)], 2)] {
        let staff = staff().await;
        let fake = Fake::gated(replies);
        let mut api = api(&staff, config(), Some(fake.clone())).await;
        let mut alice = api.user(&staff, "alice").await;
        let running = tokio::spawn(async move { alice.post("/api/script/assist", &ask_body(QUESTION)).await.text().await.unwrap() });
        fake.entered.notified().await;

        change(&mut api.operator, r#"{"enabled":false,"dailyBudgetMicros":1}"#).await;
        fake.release();
        for _ in 1..attempts {
            fake.entered.notified().await;
            fake.release();
        }

        let result = result_of(&running.await.unwrap());
        assert_eq!((result["kind"].as_str(), result["attempts"].as_u64()), (Some("done"), Some(attempts)), "{result}");
        staff.harness.clock.advance_ms(6_000);
        let today = usage(&shown(&mut api.operator).await.today);
        assert_eq!((today.calls, today.held_micros), (i64::try_from(attempts).unwrap(), 0));
        assert!(today.cost_micros > 0);
    }
}

#[tokio::test]
async fn a_new_budget_judges_the_next_question_against_what_was_already_spent() {
    let staff = staff().await;
    let fake = Fake::new(vec![code(GOOD), code(GOOD)]);
    let mut api = api(&staff, config(), Some(fake.clone())).await;
    let mut alice = api.user(&staff, "alice").await;
    answered(&mut alice).await;
    let spent = usage(&shown(&mut api.operator).await.today).cost_micros;
    assert!(spent > 1);

    change(&mut api.operator, &format!(r#"{{"dailyBudgetMicros":{}}}"#, spent - 1)).await;
    assert_eq!(status(&mut alice).await["availability"], "budgetExhausted");
    refused(&mut alice, "ai_budget_exhausted").await;
    assert_eq!(fake.calls(), 1);
    assert_eq!(usage(&shown(&mut api.operator).await.today).cost_micros, spent);

    change(&mut api.operator, r#"{"dailyBudgetMicros":100000000}"#).await;
    answered(&mut alice).await;
    assert_eq!(fake.calls(), 2);
    staff.harness.clock.advance_ms(6_000);
    assert_eq!(usage(&shown(&mut api.operator).await.today).cost_micros, spent * 2);
}

#[tokio::test]
async fn chosen_values_outlive_a_restart_and_unchosen_ones_follow_the_environment() {
    let staff = staff().await;
    let mut first = api(&staff, env_budget(500_000_000), Some(Fake::new(vec![]))).await;
    assert_eq!(view(&mut first.operator).await, control(true, 500_000_000, true));
    change(&mut first.operator, r#"{"enabled":false}"#).await;
    first.stop().await;

    let mut second = api(&staff, env_budget(3_000_000), Some(Fake::new(vec![]))).await;
    assert_eq!(view(&mut second.operator).await, control(false, 3_000_000, true));
    change(&mut second.operator, r#"{"dailyBudgetMicros":2000000}"#).await;
    second.stop().await;

    let fake = Fake::new(vec![]);
    let mut third = api(&staff, env_budget(7_000_000), Some(fake.clone())).await;
    assert_eq!(view(&mut third.operator).await, control(false, 2_000_000, true));
    let mut alice = third.user(&staff, "alice").await;
    refused(&mut alice, "ai_disabled").await;
    assert_eq!(fake.calls(), 0);
    third.stop().await;

    let mut keyless = api(&staff, AssistConfig::default(), None).await;
    assert_eq!(view(&mut keyless.operator).await, control(false, 2_000_000, false));
    let before = records(&mut keyless.operator).await;
    for body in [r#"{"enabled":true}"#, r#"{"enabled":true,"dailyBudgetMicros":4000000}"#] {
        assert_eq!(common::answer(keyless.operator.post(ASSIST, body).await).await, (409, "assist_key_missing".to_owned()), "{body}");
    }
    assert_eq!(view(&mut keyless.operator).await, control(false, 2_000_000, false));
    assert_eq!(records(&mut keyless.operator).await, before);
    assert_eq!(change(&mut keyless.operator, r#"{"enabled":false,"dailyBudgetMicros":4000000}"#).await, control(false, 4_000_000, false));
}

#[tokio::test]
async fn a_budget_outside_the_range_is_refused_and_leaves_the_value_and_the_log() {
    let staff = staff().await;
    let mut api = api(&staff, config(), Some(Fake::new(vec![]))).await;
    change(&mut api.operator, r#"{"dailyBudgetMicros":2000000}"#).await;

    for budget in ["0", "-1", "100000001", "1.5", r#""5""#, "1e30"] {
        let body = format!(r#"{{"enabled":false,"dailyBudgetMicros":{budget}}}"#);
        let response = api.operator.post(ASSIST, &body).await;
        assert_eq!(response.status(), 400, "{body}");
        let error: serde_json::Value = response.json().await.unwrap();
        assert_eq!((error["code"].as_str(), error["message"].as_str()), (Some("assist_budget_out_of_range"), Some("하루 예산은 0달러보다 크고 100달러 이하여야 합니다")), "{body}");
    }
    assert_eq!(view(&mut api.operator).await, control(true, 2_000_000, true));
    assert_eq!(records(&mut api.operator).await.len(), 1);

    for budget in [1, 100_000_000] {
        assert_eq!(change(&mut api.operator, &format!(r#"{{"dailyBudgetMicros":{budget}}}"#)).await, control(true, budget, true));
    }
}

#[tokio::test]
async fn only_an_operator_changes_it_and_each_real_change_leaves_one_record() {
    let staff = staff().await;
    let mut api = api(&staff, config(), Some(Fake::new(vec![]))).await;
    let mut plain = api.user(&staff, "plain").await;
    let mut anonymous = staff.harness.browser().on(api.operator.base.clone());
    let off = r#"{"enabled":false}"#;
    assert_eq!(anonymous.send(Method::POST, ASSIST, off).await.status(), 401);
    assert_eq!(plain.send(Method::POST, ASSIST, off).await.status(), 404);
    assert_eq!(api.operator.send_from(Method::POST, ASSIST, off, "https://evil.example").await.status(), 403);
    for method in [Method::GET, Method::PUT, Method::DELETE, Method::PATCH] {
        assert_eq!(api.operator.send(method.clone(), ASSIST, off).await.status(), 405, "{method}");
        assert_eq!(plain.send(method.clone(), ASSIST, off).await.status(), 404, "{method}");
        assert_eq!(anonymous.send(method.clone(), ASSIST, off).await.status(), 401, "{method}");
    }
    assert_eq!(view(&mut api.operator).await, control(true, ENV_BUDGET, true));
    assert_eq!(records(&mut api.operator).await, Vec::new());

    let device = Device::new();
    assert_eq!(api.operator.post("/v1/device-key", &device.binding(staff.harness.now_ms())).await.status(), 200);
    let who = Some(device.public_key().fingerprint());
    staff.harness.store.set_signup_settings(SignupSettings { gate: SignupGate::Paused, max_accounts: Some(7) }, START_SECS).await.unwrap();
    let mut expected = Vec::new();
    for (body, from, to) in [
        (off, chosen(true, ENV_BUDGET), chosen(false, ENV_BUDGET)),
        (r#"{"dailyBudgetMicros":2500000}"#, chosen(false, ENV_BUDGET), chosen(false, 2_500_000)),
        (r#"{"enabled":true}"#, chosen(false, 2_500_000), chosen(true, 2_500_000)),
    ] {
        staff.harness.clock.advance_ms(1_234);
        expected.push((staff.harness.clock.now_ms(), who, AuditEvent::AssistSettingsChanged { from, to }));
        change(&mut api.operator, body).await;
        staff.harness.clock.advance_ms(1_000);
        change(&mut api.operator, body).await;
        change(&mut api.operator, "{}").await;
        assert_eq!(records(&mut api.operator).await, expected);
    }

    assert_eq!(staff.harness.store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Paused, max_accounts: Some(7) });
    assert_eq!(staff.harness.store.visitor_access(), None);
    assert_eq!(staff.harness.store.realtime_limits().await.unwrap(), None);
    settings_of(api.operator.post("/v1/ops/visitor-access", r#"{"visitorAccess":"charts"}"#).await).await;
    settings_of(api.operator.post("/v1/ops/signup", r#"{"maxAccounts":9}"#).await).await;
    assert_eq!(view(&mut api.operator).await, control(true, 2_500_000, true));
    assert_eq!(records(&mut plain).await, Vec::new());
}

#[tokio::test]
async fn first_choosing_the_environment_value_is_recorded_and_outlives_a_later_environment() {
    let staff = staff().await;
    let mut first = api(&staff, config(), Some(Fake::new(vec![]))).await;
    change(&mut first.operator, r#"{"dailyBudgetMicros":10000000}"#).await;
    let same = chosen(true, ENV_BUDGET);
    assert_eq!(records(&mut first.operator).await, vec![(staff.harness.now_ms(), None, AuditEvent::AssistSettingsChanged { from: same, to: same })]);
    first.stop().await;

    let mut second = api(&staff, env_budget(3_000_000), Some(Fake::new(vec![]))).await;
    assert_eq!(view(&mut second.operator).await, control(true, ENV_BUDGET, true));
}

#[tokio::test]
async fn a_database_made_before_the_assist_settings_keeps_its_service_settings() {
    const BEFORE_ASSIST_SETTINGS: i64 = 21;
    let folder = tempfile::Builder::new().prefix("api-assist-settings-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
    let mut earlier: SqliteConnection = options.connect().await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_ASSIST_SETTINGS).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at, visitor_access, max_connections, max_visitor_connections) VALUES (1, 'paused', 33, 1, 'charts', 20, 5)").execute(&mut earlier).await.unwrap();
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();

    assert_eq!(store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Paused, max_accounts: Some(33) });
    assert_eq!(store.visitor_access(), Some(VisitorAccess::Charts));
    assert_eq!(store.realtime_limits().await.unwrap().map(|limits| (limits.max_connections, limits.max_visitor_connections)), Some((20, 5)));
    assert_eq!(store.assist_override().await.unwrap(), AssistOverride::default());
}

#[tokio::test]
async fn the_status_shows_the_switch_cost_and_budget_together_at_once() {
    let staff = staff().await;
    let mut api = api(&staff, config(), Some(Fake::new(vec![code(GOOD)]))).await;
    let mut alice = api.user(&staff, "alice").await;
    answered(&mut alice).await;
    let before = shown(&mut api.operator).await;
    assert_eq!((before.enabled, before.daily_budget_micros.clone()), (true, OpsCell::Known(ENV_BUDGET)));
    assert!(usage(&before.today).cost_micros > 0);

    change(&mut api.operator, r#"{"enabled":false}"#).await;
    let off = shown(&mut api.operator).await;
    assert_eq!(off, OpsAssist { enabled: false, ..before.clone() });

    change(&mut api.operator, r#"{"dailyBudgetMicros":2000000}"#).await;
    assert_eq!(shown(&mut api.operator).await, OpsAssist { daily_budget_micros: OpsCell::Known(2_000_000), ..off });
}

#[tokio::test]
async fn an_unreadable_choice_fails_closed_without_asking_the_provider() {
    let staff = staff().await;
    let fake = Fake::new(vec![]);
    let mut api = api(&staff, config(), Some(fake.clone())).await;
    let mut alice = api.user(&staff, "alice").await;
    let options = SqliteConnectOptions::new().filename(staff.harness.database.sqlite_path().unwrap());
    let mut broken = options.connect().await.unwrap();
    sqlx::query("ALTER TABLE service_settings RENAME COLUMN assist_enabled TO assist_enabled_gone").execute(&mut broken).await.unwrap();

    let url = format!("{}/api/script/assist", alice.base);
    assert_eq!(alice.get(&url).await.status(), 500);
    assert_eq!(alice.post("/api/script/assist", &ask_body(QUESTION)).await.status(), 500);
    assert_eq!(fake.calls(), 0);
    let assist = shown(&mut api.operator).await;
    assert_eq!((assist.enabled, assist.daily_budget_micros), (false, OpsCell::Unknown));
}
