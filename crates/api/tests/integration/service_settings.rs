use crate::common;
use crate::visitor::{CHART_READS, Front, REALTIME_READS, front};

use api::admission::GuardSettings;
use api::store::{SettingsEditor, SignupGate, SignupSettings, SignupSettingsChange, Store};
use browser_contract::VisitorAccess;
use common::{Browser, Harness, Options, START_SECS, TICKET_SEED};
use contract::audit::{AuditEvent, AuditPage};
use contract::ops::{OpsAssistControl, OpsServiceSettings, OpsSignup, OpsAssistCalls, OpsMailControl, USAGE_CEILINGS};
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::borrow::Cow;
use std::sync::Arc;

const SETTINGS: &str = "/v1/ops/service-settings";
const ACCESS: &str = "/v1/ops/visitor-access";
const SIGNUP: &str = "/v1/ops/signup";
const TICKETS: &str = "/v1/visitor-tickets";
const LEVELS: [VisitorAccess; 3] = [VisitorAccess::Closed, VisitorAccess::Charts, VisitorAccess::Realtime];
const REFILL_MS: i64 = 60_000;

struct Site {
    base: String,
    operator: Browser,
    operator_account: AccountId,
}

#[derive(Default)]
struct Setup {
    reads: Option<Arc<shared_reads::Reads>>,
    legal_ready: bool,
}

async fn site(harness: &Harness, setup: Setup) -> Site {
    let mut operator = harness.login("google", "operator").await;
    let operator_account = AccountId::from_base64url(&common::account_of(&mut operator).await).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = harness.config.clone();
    config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    config.operator.accounts.insert(operator_account);
    let extras = api::Extras { reads: setup.reads, shutdown: tokio::sync::watch::channel(false).1, assist: api::script_assist::Assist::disabled(), connector: None, mail: None };
    let guard = GuardSettings { client_ip_header: None, legal_ready: setup.legal_ready };
    let app = api::router_with_guard(config, harness.store.clone(), TicketSigner::from_seed(&TICKET_SEED).unwrap(), harness.clock.clone(), extras, guard);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Site { operator: operator.on(base.clone()), operator_account, base }
}

async fn plain_harness() -> Harness {
    Harness::start_with(Options { max_accounts: 10, ..Options::default() }).await
}

async fn settings_of(browser: &mut Browser, response: reqwest::Response) -> OpsServiceSettings {
    let status = response.status();
    let body = response.text().await.unwrap();
    assert_eq!(status, 200, "{} {body}", browser.base);
    serde_json::from_str(&body).unwrap()
}

async fn current(operator: &mut Browser) -> OpsServiceSettings {
    let url = format!("{}{SETTINGS}", operator.base);
    let response = operator.get(&url).await;
    settings_of(operator, response).await
}

async fn choose(operator: &mut Browser, access: VisitorAccess) -> OpsServiceSettings {
    let response = operator.post(ACCESS, &format!(r#"{{"visitorAccess":"{}"}}"#, access.as_str())).await;
    settings_of(operator, response).await
}

async fn change_signup(operator: &mut Browser, body: &str) -> OpsServiceSettings {
    let response = operator.post(SIGNUP, body).await;
    settings_of(operator, response).await
}

async fn shown_access(base: &str) -> Option<String> {
    let mode: serde_json::Value = reqwest::get(format!("{base}/api/server-mode")).await.unwrap().json().await.unwrap();
    mode.get("visitorAccess").map(|value| value.as_str().unwrap().to_owned())
}

fn shown(access: VisitorAccess) -> Option<String> {
    (access != VisitorAccess::Closed).then(|| access.as_str().to_owned())
}

async fn changes(operator: &mut Browser) -> Vec<(i64, AuditEvent)> {
    let url = format!("{}/v1/audit", operator.base);
    let page: AuditPage = operator.get(&url).await.json().await.unwrap();
    page.records
        .iter()
        .map(|record| record.entry().unwrap())
        .filter(|entry| matches!(entry.event, AuditEvent::VisitorAccessChanged { .. } | AuditEvent::SignupChanged { .. }))
        .map(|entry| (entry.at_ms, entry.event))
        .collect()
}

#[tokio::test]
async fn a_each_chosen_level_shows_on_the_very_next_server_mode_without_a_restart() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    assert_eq!(shown_access(&site.base).await, None);
    for access in [VisitorAccess::Charts, VisitorAccess::Realtime, VisitorAccess::Closed, VisitorAccess::Realtime] {
        let answered = choose(&mut site.operator, access).await;
        assert_eq!(answered, OpsServiceSettings { visitor_access: access, signup: OpsSignup { gate: SignupGate::Open, max_accounts: 10 }, realtime_limits: None, realtime_connections_ceiling: 1_000, assist: OpsAssistControl { enabled: false, daily_budget_micros: 10_000_000, key_configured: false, daily_budget_ceiling_micros: 100_000_000 }, feed_limits: None, assist_calls: OpsAssistCalls { day_calls: 30, month_calls: 300 }, mail: OpsMailControl { server_configured: false, daily_limit: 300 }, usage_ceilings: USAGE_CEILINGS });
        assert_eq!(shown_access(&site.base).await, shown(access));
        assert_eq!(current(&mut site.operator).await, answered);
    }
}

async fn visitor_statuses(base: &str, paths: &[&str]) -> Vec<u16> {
    let mut statuses = Vec::new();
    for path in paths {
        statuses.push(reqwest::get(format!("{base}{path}")).await.unwrap().status().as_u16());
    }
    statuses
}

async fn asked(base: &str, method: Method, path: &str, body: String) -> (u16, Option<String>, String) {
    let response = reqwest::Client::new().request(method, format!("{base}{path}")).header("origin", base).header("content-type", "application/json").body(body).send().await.unwrap();
    let allow = response.headers().get("allow").map(|value| value.to_str().unwrap().to_owned());
    (response.status().as_u16(), allow, response.text().await.unwrap())
}

async fn assert_visitor_side(base: &str, access: VisitorAccess) {
    let public_home = ["/api/symbols/005930", "/api/symbols/IDX:001"];
    let charts: Vec<&str> = CHART_READS.iter().copied().filter(|path| !public_home.contains(path)).collect();
    for (path, status) in charts.iter().zip(visitor_statuses(base, &charts).await) {
        match access {
            VisitorAccess::Closed => assert_eq!(status, 401, "{access:?} {path}"),
            VisitorAccess::Charts | VisitorAccess::Realtime => assert!(status != 401 && status != 429, "{access:?} {path} {status}"),
        }
    }
    for (path, status) in REALTIME_READS.iter().zip(visitor_statuses(base, &REALTIME_READS).await) {
        match access {
            VisitorAccess::Closed | VisitorAccess::Charts => assert_eq!(status, 401, "{access:?} {path}"),
            VisitorAccess::Realtime => assert!(status != 401 && status != 429, "{access:?} {path} {status}"),
        }
    }
    let ticket = asked(base, Method::POST, TICKETS, "{}".to_owned()).await;
    if access == VisitorAccess::Realtime {
        assert_eq!(ticket.0, 200, "{ticket:?}");
        let read = asked(base, Method::GET, TICKETS, String::new()).await;
        assert_eq!((read.0, read.1.as_deref()), (405, Some("POST")), "{read:?}");
    } else {
        for (method, body) in [(Method::POST, "{}".to_owned()), (Method::POST, "x".repeat(10_000)), (Method::GET, String::new()), (Method::PUT, "{}".to_owned()), (Method::DELETE, String::new()), (Method::OPTIONS, String::new())] {
            let unknown = asked(base, method.clone(), "/v1/no-such-route", body.clone()).await;
            assert_eq!(unknown.0, 404);
            assert_eq!(asked(base, method.clone(), TICKETS, body).await, unknown, "{access:?} {method}");
        }
    }
}

async fn member_reads(member: &mut Browser) -> Vec<(&'static str, u16, String)> {
    let mut answers = Vec::new();
    for path in CHART_READS.iter().chain(&REALTIME_READS) {
        let url = format!("{}{path}", member.base);
        let response = member.get(&url).await;
        let status = response.status().as_u16();
        answers.push((*path, status, response.text().await.unwrap()));
    }
    answers
}

#[tokio::test]
async fn b_each_level_opens_and_refuses_visitor_reads_while_a_member_reads_the_same() {
    let Front { harness, reads, .. } = &front(VisitorAccess::Closed, false).await;
    let mut site = site(harness, Setup { reads: Some(reads.clone()), ..Setup::default() }).await;
    let mut member = harness.login("naver", "member").await.on(site.base.clone());
    let mut seen = Vec::new();
    for access in [VisitorAccess::Realtime, VisitorAccess::Closed, VisitorAccess::Charts, VisitorAccess::Realtime] {
        choose(&mut site.operator, access).await;
        harness.clock.advance_ms(REFILL_MS);
        assert_visitor_side(&site.base, access).await;
        harness.clock.advance_ms(REFILL_MS);
        let answers = member_reads(&mut member).await;
        for (path, status, body) in &answers {
            assert!(![401, 403, 429].contains(status), "{access:?} {path} {status} {body}");
        }
        seen.push(answers);
    }
    for answers in &seen[1..] {
        assert_eq!(answers, &seen[0]);
    }
}

async fn restarted(harness: &Harness, configured: VisitorAccess) -> String {
    let store = Store::sqlite(&harness.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = harness.config.clone();
    config.visitor_access = configured;
    let app = api::router(config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), harness.clock.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

#[tokio::test]
async fn c_a_never_chosen_level_follows_the_configured_value_after_a_restart() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    change_signup(&mut site.operator, r#"{"signup":"paused"}"#).await;
    for configured in LEVELS {
        assert_eq!(shown_access(&restarted(&harness, configured).await).await, shown(configured));
    }
}

#[tokio::test]
async fn c_a_chosen_level_survives_a_restart_and_beats_a_different_configured_value() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    for chosen in LEVELS {
        choose(&mut site.operator, chosen).await;
        for configured in LEVELS {
            assert_eq!(shown_access(&restarted(&harness, configured).await).await, shown(chosen), "chosen {chosen:?} configured {configured:?}");
        }
    }
}

async fn refused(browser: &mut Browser, path: &str, body: &str, origin: &str) -> u16 {
    browser.send_from(Method::POST, path, body, origin).await.status().as_u16()
}

#[tokio::test]
async fn d_a_refused_change_leaves_the_value_and_writes_no_record() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    let mut plain = harness.login("naver", "plain").await.on(site.base.clone());
    let mut anonymous = harness.browser().on(site.base.clone());
    let before = current(&mut site.operator).await;
    let origin = site.base.clone();
    for (path, valid) in [(ACCESS, r#"{"visitorAccess":"realtime"}"#), (SIGNUP, r#"{"signup":"paused","maxAccounts":1}"#)] {
        for (body, from) in [(valid, origin.as_str()), ("{", "https://evil.example")] {
            assert_eq!(refused(&mut anonymous, path, body, from).await, 401, "{path} {from}");
            assert_eq!(refused(&mut plain, path, body, from).await, 404, "{path} {from}");
        }
        assert_eq!(refused(&mut site.operator, path, valid, "https://evil.example").await, 403, "{path}");
    }
    for (path, body) in [(ACCESS, "{}"), (ACCESS, r#"{"visitorAccess":"everything"}"#), (ACCESS, r#"{"visitorAccess":"charts","extra":1}"#), (ACCESS, ""), (SIGNUP, r#"{"signup":"closed"}"#), (SIGNUP, r#"{"maxAccounts":-1}"#), (SIGNUP, "[")] {
        assert_eq!(refused(&mut site.operator, path, body, &origin).await, 400, "{path} {body}");
    }
    assert_eq!(current(&mut site.operator).await, before);
    assert_eq!(shown_access(&site.base).await, None);
    assert_eq!(harness.store.visitor_access(), None);
    assert_eq!(harness.store.signup_settings().await.unwrap(), SignupSettings::default());
    assert_eq!(changes(&mut site.operator).await, Vec::new());
    assert_eq!(changes(&mut plain).await, Vec::new());
}

#[tokio::test]
async fn d_the_settings_paths_stay_hidden_from_everyone_but_operators() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    let mut plain = harness.login("naver", "plain").await.on(site.base.clone());
    let mut anonymous = harness.browser().on(site.base.clone());
    for (path, allowed) in [(SETTINGS, Method::GET), (ACCESS, Method::POST), (SIGNUP, Method::POST)] {
        for method in [Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::PATCH] {
            let response = plain.send(method.clone(), path, "{}").await;
            assert_eq!((response.status().as_u16(), response.headers().get("allow")), (404, None), "{method} {path}");
            assert_eq!(anonymous.send(method.clone(), path, "{}").await.status(), 401, "{method} {path}");
            if method != allowed {
                assert_eq!(site.operator.send(method.clone(), path, "{}").await.status(), 405, "{method} {path}");
            }
        }
    }
}

#[tokio::test]
async fn e_each_change_leaves_one_record_and_a_repeat_leaves_none() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    let mut expected = Vec::new();
    let access = |from, to| AuditEvent::VisitorAccessChanged { from, to };
    for (from, to) in [(VisitorAccess::Closed, VisitorAccess::Closed), (VisitorAccess::Closed, VisitorAccess::Realtime), (VisitorAccess::Realtime, VisitorAccess::Charts)] {
        harness.clock.advance_ms(1_234);
        expected.push((harness.now_ms(), access(from, to)));
        choose(&mut site.operator, to).await;
        harness.clock.advance_ms(1_000);
        choose(&mut site.operator, to).await;
        assert_eq!(changes(&mut site.operator).await, expected);
    }
    let signup = |gate, max_accounts| OpsSignup { gate, max_accounts };
    for (body, from, to) in [
        (r#"{"signup":"paused"}"#, signup(SignupGate::Open, 10), signup(SignupGate::Paused, 10)),
        (r#"{"maxAccounts":5}"#, signup(SignupGate::Paused, 10), signup(SignupGate::Paused, 5)),
        (r#"{"signup":"open","maxAccounts":null}"#, signup(SignupGate::Paused, 5), signup(SignupGate::Open, 10)),
    ] {
        harness.clock.advance_ms(1_234);
        expected.push((harness.now_ms(), AuditEvent::SignupChanged { from, to }));
        change_signup(&mut site.operator, body).await;
        harness.clock.advance_ms(1_000);
        change_signup(&mut site.operator, body).await;
        change_signup(&mut site.operator, "{}").await;
        assert_eq!(changes(&mut site.operator).await, expected);
    }
    assert_eq!(current(&mut site.operator).await.visitor_access, VisitorAccess::Charts);
    let mut other = harness.login("naver", "plain").await;
    assert_eq!(changes(&mut other).await, Vec::new());
}

#[tokio::test]
async fn e_a_change_that_cannot_be_recorded_is_not_made() {
    let harness = plain_harness().await;
    let nobody = AccountId::from_bytes([9; 16]);
    assert!(harness.store.set_visitor_access(VisitorAccess::Realtime, VisitorAccess::Closed, nobody, None, START_SECS * 1000).await.is_err());
    assert!(harness.store.change_signup_settings(SignupSettingsChange { gate: Some(SignupGate::Paused), max_accounts: Some(Some(1)) }, 10, |_| false, Some(SettingsEditor { account: nobody, device_key: None }), START_SECS * 1000).await.is_err());
    assert_eq!(harness.store.visitor_access(), None);
    assert_eq!(harness.store.signup_settings().await.unwrap(), SignupSettings::default());
    assert_eq!(shown_access(&restarted(&harness, VisitorAccess::Closed).await).await, None);
}

#[tokio::test]
async fn f_the_operators_signup_change_applies_to_the_very_next_signup() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    let landing = |subject: &'static str| {
        let harness = &harness;
        async move { harness.login_into(&mut harness.browser(), "google", subject).await }
    };
    let welcomed = format!("{}/", harness.base);

    change_signup(&mut site.operator, r#"{"signup":"paused"}"#).await;
    assert!(landing("first").await.ends_with("reason=signup_paused"));
    change_signup(&mut site.operator, r#"{"signup":"open"}"#).await;
    assert_eq!(landing("first").await, welcomed);
    assert_eq!(change_signup(&mut site.operator, r#"{"maxAccounts":2}"#).await.signup, OpsSignup { gate: SignupGate::Open, max_accounts: 2 });
    assert!(landing("second").await.ends_with("reason=account_limit"));
    change_signup(&mut site.operator, r#"{"maxAccounts":3}"#).await;
    assert_eq!(landing("second").await, welcomed);
}

#[tokio::test]
async fn f_a_cap_of_a_hundred_needs_the_legal_notice() {
    let harness = plain_harness().await;
    let mut unready = site(&harness, Setup::default()).await;
    let before = current(&mut unready.operator).await;
    let response = unready.operator.post(SIGNUP, r#"{"maxAccounts":100}"#).await;
    assert_eq!(response.status(), 409);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["code"], "legal_not_ready");
    assert_eq!(current(&mut unready.operator).await, before);
    assert_eq!(changes(&mut unready.operator).await, Vec::new());
    assert_eq!(change_signup(&mut unready.operator, r#"{"maxAccounts":99}"#).await.signup.max_accounts, 99);

    let mut ready = site(&harness, Setup { legal_ready: true, ..Setup::default() }).await;
    assert_eq!(change_signup(&mut ready.operator, r#"{"maxAccounts":100}"#).await.signup.max_accounts, 100);
    assert_eq!(ready.operator_account, unready.operator_account);
}

#[tokio::test]
async fn a_cap_only_change_never_reopens_a_signup_paused_at_the_same_time() {
    let harness = plain_harness().await;
    let mut pausing = site(&harness, Setup::default()).await;
    let mut capping = site(&harness, Setup::default()).await;
    for round in 0..20 {
        change_signup(&mut pausing.operator, r#"{"signup":"open","maxAccounts":20}"#).await;
        tokio::join!(change_signup(&mut pausing.operator, r#"{"signup":"paused"}"#), change_signup(&mut capping.operator, r#"{"maxAccounts":30}"#));
        assert_eq!(current(&mut pausing.operator).await.signup, OpsSignup { gate: SignupGate::Paused, max_accounts: 30 }, "{round}");
    }
}

#[tokio::test]
async fn choosing_a_level_keeps_the_signup_settings_and_the_other_way_round() {
    let harness = plain_harness().await;
    let mut site = site(&harness, Setup::default()).await;
    choose(&mut site.operator, VisitorAccess::Charts).await;
    assert_eq!(harness.store.signup_settings().await.unwrap(), SignupSettings::default());
    change_signup(&mut site.operator, r#"{"signup":"paused","maxAccounts":7}"#).await;
    harness.store.set_signup_settings(SignupSettings { gate: SignupGate::Open, max_accounts: Some(8) }, START_SECS).await.unwrap();
    assert_eq!(shown_access(&restarted(&harness, VisitorAccess::Closed).await).await, shown(VisitorAccess::Charts));
    choose(&mut site.operator, VisitorAccess::Realtime).await;
    assert_eq!(harness.store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Open, max_accounts: Some(8) });
}

#[tokio::test]
async fn h_a_database_made_before_the_visitor_switch_keeps_its_signup_settings() {
    const BEFORE_VISITOR_ACCESS: i64 = 19;
    let folder = tempfile::Builder::new().prefix("api-visitor-access-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
    let mut earlier = SqliteConnection::connect_with(&options).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_VISITOR_ACCESS).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at) VALUES (1, 'paused', 33, 1)").execute(&mut earlier).await.unwrap();
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();

    assert_eq!(store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Paused, max_accounts: Some(33) });
    assert_eq!(store.visitor_access(), None);
}
