mod common;

use api::clock::ManualClock;
use api::ops::{OPS_CONCURRENCY, OpsSlots, within_slots};
use api::settings::Settings;
use axum::Router;
use axum::middleware::from_fn_with_state;
use axum::routing::get;
use common::{Browser, Device, Harness, START_SECS};
use contract::audit::{AuditEvent, AuditPage};
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalogPublish};
use contract::ops::{OpsSurface, Role};
use contract::session::SessionView;
use contract::ticket::AccountId;
use contract::SymbolCode;
use reqwest::Method;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Semaphore, mpsc};

const WHOAMI: &str = "/v1/ops/whoami";
const MINUTE_MS: i64 = 60_000;

struct Staff {
    harness: Harness,
    base: String,
    operator: Browser,
    editor: Browser,
    plain: Browser,
    operator_account: AccountId,
}

async fn account_of(harness: &Harness, browser: &mut Browser) -> AccountId {
    session_of(browser, &harness.base).await.account
}

async fn session_of(browser: &mut Browser, base: &str) -> SessionView {
    browser.get(&format!("{base}/v1/session")).await.json().await.unwrap()
}

async fn staff() -> Staff {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let mut editor = harness.login("google", "editor").await;
    let plain = harness.login("naver", "plain").await;
    let operator_account = account_of(&harness, &mut operator).await;
    let editor_account = account_of(&harness, &mut editor).await;
    let base = harness
        .second_instance_with(|config| {
            config.operators.insert(operator_account);
            config.catalog_editors.insert(editor_account);
        })
        .await;
    Staff { operator: operator.on(base.clone()), editor: editor.on(base.clone()), plain: plain.on(base.clone()), operator_account, base, harness }
}

async fn answer(browser: &mut Browser, method: Method, path: &str) -> (u16, String, String) {
    let response = browser.send(method, path, "{}").await;
    let status = response.status().as_u16();
    let content_type = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned();
    (status, content_type, response.text().await.unwrap())
}

#[tokio::test]
async fn the_gate_asks_for_a_session_then_hides_ops_paths_from_everyone_but_operators() {
    let mut staff = staff().await;
    let mut anonymous = staff.harness.browser().on(staff.base.clone());
    assert_eq!(answer(&mut anonymous, Method::GET, WHOAMI).await.0, 401);

    let missing = answer(&mut staff.plain, Method::GET, "/v1/ops/nothing-here").await;
    assert_eq!(missing.0, 404);
    assert_eq!(answer(&mut staff.plain, Method::GET, WHOAMI).await, missing);
    assert_eq!(answer(&mut staff.editor, Method::GET, WHOAMI).await, missing);

    let operator = answer(&mut staff.operator, Method::GET, WHOAMI).await;
    assert_eq!(operator.0, 200);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&operator.2).unwrap(), json!({ "roles": ["operator", "catalog_editor"] }));
}

#[tokio::test]
async fn ops_routes_take_only_reads_and_do_not_reveal_themselves_through_other_methods() {
    let mut staff = staff().await;
    let mut anonymous = staff.harness.browser().on(staff.base.clone());
    for method in [Method::POST, Method::PUT, Method::DELETE, Method::PATCH] {
        assert_eq!(answer(&mut staff.operator, method.clone(), WHOAMI).await.0, 405, "{method}");
        assert_eq!(answer(&mut staff.plain, method.clone(), WHOAMI).await.0, 404, "{method}");
        assert_eq!(answer(&mut anonymous, method.clone(), WHOAMI).await.0, 401, "{method}");
    }
}

#[tokio::test]
async fn an_operator_can_publish_the_catalog_while_an_editor_cannot_open_ops() {
    let mut staff = staff().await;
    let device = Device::new();
    assert_eq!(staff.operator.post("/v1/device-key", &device.binding(staff.harness.now_ms())).await.status(), 200);
    let theme = CatalogTheme { id: "t-1".to_owned(), name: "반도체".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap()] };
    let body = serde_json::to_string(&HeatmapCatalogPublish { base_version: 0, themes: vec![theme], note: None }).unwrap();
    assert_eq!(staff.operator.send(Method::PUT, "/v1/heatmap/catalog", &body).await.status(), 200);
    assert_eq!(staff.plain.send(Method::PUT, "/v1/heatmap/catalog", &body).await.status(), 403);
    assert_eq!(answer(&mut staff.editor, Method::GET, WHOAMI).await.0, 404);
}

#[tokio::test]
async fn the_session_view_lists_roles_and_keeps_the_editor_flag() {
    let mut staff = staff().await;
    let operator = session_of(&mut staff.operator, &staff.base).await;
    assert_eq!((operator.roles, operator.catalog_editor), (vec![Role::Operator, Role::CatalogEditor], true));
    let editor = session_of(&mut staff.editor, &staff.base).await;
    assert_eq!((editor.roles, editor.catalog_editor), (vec![Role::CatalogEditor], true));
    let plain = session_of(&mut staff.plain, &staff.base).await;
    assert_eq!((plain.roles, plain.catalog_editor), (Vec::new(), false));
}

async fn ops_views(browser: &mut Browser) -> Vec<(i64, OpsSurface)> {
    let url = format!("{}/v1/audit", browser.base);
    let page: AuditPage = browser.get(&url).await.json().await.unwrap();
    page.records
        .iter()
        .filter_map(|record| {
            let entry = record.entry().unwrap();
            match entry.event {
                AuditEvent::OpsViewed { surface } => Some((entry.at_ms, surface)),
                _ => None,
            }
        })
        .collect()
}

async fn settled_views(browser: &mut Browser, at_least: usize) -> Vec<(i64, OpsSurface)> {
    for _ in 0..200 {
        if ops_views(browser).await.len() >= at_least {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    ops_views(browser).await
}

#[tokio::test]
async fn a_view_is_audited_once_an_hour_for_each_session() {
    let mut staff = staff().await;
    let mut other_session = staff.harness.login("google", "operator").await;
    assert_eq!(account_of(&staff.harness, &mut other_session).await, staff.operator_account);
    let mut other_session = other_session.on(staff.base.clone());
    let first_at = staff.harness.now_ms();
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&mut staff.operator, 1).await, vec![(first_at, OpsSurface::Status)]);

    staff.harness.clock.advance_ms(59 * MINUTE_MS);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&mut staff.operator, 1).await, vec![(first_at, OpsSurface::Status)]);

    staff.harness.clock.advance_ms(2 * MINUTE_MS);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    let later = first_at + 61 * MINUTE_MS;
    assert_eq!(settled_views(&mut staff.operator, 2).await, vec![(first_at, OpsSurface::Status), (later, OpsSurface::Status)]);

    assert_eq!(answer(&mut other_session, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&mut staff.operator, 3).await.len(), 3);
}

#[tokio::test]
async fn ops_reads_have_their_own_account_limit() {
    let mut staff = staff().await;
    for _ in 0..api::read_limit::OPS_READ_BURST {
        assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    }
    let refused = answer(&mut staff.operator, Method::GET, WHOAMI).await;
    assert_eq!(refused.0, 429);
    let body: serde_json::Value = serde_json::from_str(&refused.2).unwrap();
    assert!(body["error"]["retryAt"].as_i64().unwrap() > START_SECS);
    staff.harness.clock.advance_ms(500);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
}

#[tokio::test]
async fn a_request_past_the_concurrency_limit_is_refused_at_once() {
    let (entered, mut arrivals) = mpsc::unbounded_channel();
    let release = Arc::new(Semaphore::new(0));
    let handler_release = release.clone();
    let slow = move || {
        let entered = entered.clone();
        let release = handler_release.clone();
        async move {
            entered.send(()).unwrap();
            release.acquire().await.unwrap().forget();
            "done"
        }
    };
    let slots = OpsSlots::new(Arc::new(ManualClock::new(START_SECS * 1000)));
    let app = Router::new().route("/slow", get(slow)).layer(from_fn_with_state(slots, within_slots));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/slow", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let held: Vec<_> = (0..OPS_CONCURRENCY).map(|_| tokio::spawn(reqwest::get(url.clone()))).collect();
    for _ in 0..OPS_CONCURRENCY {
        arrivals.recv().await.unwrap();
    }
    let refused = tokio::time::timeout(Duration::from_secs(5), reqwest::get(url.clone())).await.unwrap().unwrap();
    assert_eq!(refused.status(), 503);
    assert_eq!(refused.headers()["retry-after"], "1");
    let body: serde_json::Value = refused.json().await.unwrap();
    assert_eq!(body["error"]["retryAt"], json!(START_SECS + 1));

    release.add_permits(OPS_CONCURRENCY);
    for request in held {
        assert_eq!(request.await.unwrap().unwrap().status(), 200);
    }
    release.add_permits(1);
    assert_eq!(reqwest::get(url).await.unwrap().status(), 200);
}

#[test]
fn a_broken_operator_list_refuses_to_start() {
    let values = |operators: &str| -> HashMap<String, String> {
        [
            ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
            ("TIKK_API_DEV_MEMORY_STORE", "1"),
            ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
            ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
            ("TIKK_API_OPERATORS", operators),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
    };
    let account = AccountId::from_bytes([3; 16]);
    let settings = Settings::from_values(&values(&account.to_base64url())).unwrap();
    assert!(settings.config.operators.contains(&account));
    assert!(Settings::from_values(&values("")).unwrap().config.operators.is_empty());
    for broken in ["not-an-account".to_owned(), format!("{},", account.to_base64url())] {
        let refusal = Settings::from_values(&values(&broken)).err().expect("기동을 거절해야 한다").to_string();
        assert!(refusal.starts_with("TIKK_API_OPERATORS의 계정 ID 형식이 맞지 않습니다"), "{refusal}");
    }
}
