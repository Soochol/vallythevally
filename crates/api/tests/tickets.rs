mod common;

use api::config::CellPlan;
use common::{Device, Harness, Options};
use contract::session::{ApiErrorBody, LoginProvider, SessionView};
use contract::ticket::{Audience, CellId, TicketError, TicketGrant, TicketTarget};
use reqwest::Method;

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

async fn session(browser: &mut common::Browser) -> reqwest::Response {
    let url = format!("{}/v1/session", browser.base);
    browser.get(&url).await
}

async fn bound_browser(harness: &Harness, subject: &str, device: &Device) -> common::Browser {
    let mut browser = harness.login("google", subject).await;
    let bound = browser.post("/v1/device-key", &device.binding(harness.now_ms())).await;
    assert_eq!(bound.status(), 200);
    browser
}

async fn grant(browser: &mut common::Browser, body: &str) -> TicketGrant {
    let response = browser.post("/v1/tickets", body).await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

#[tokio::test]
async fn login_sets_a_host_only_session_cookie_and_reports_the_session() {
    let harness = Harness::start().await;
    for provider in ["google", "naver"] {
        let mut browser = harness.login(provider, &format!("{provider}-subject")).await;
        let session_cookie = browser.set_cookies.iter().find(|line| line.starts_with("tikk_session=")).unwrap().clone();
        assert!(session_cookie.contains("HttpOnly") && session_cookie.contains("SameSite=Lax") && session_cookie.contains("Path=/"));
        assert!(!browser.cookies.keys().any(|name| name.starts_with("tikk_login_")));
        let view: SessionView = session(&mut browser).await.json().await.unwrap();
        assert_eq!(view.provider, LoginProvider::parse(provider).unwrap());
        assert_eq!(view.created_at, common::START_SECS);
        assert!(!view.device_key_bound);
    }
    let response = harness.browser().get(&format!("{}/v1/session", harness.base)).await;
    assert_eq!(error_code(response).await, (401, "unauthorized".to_owned()));
}

#[tokio::test]
async fn a_callback_without_the_login_cookie_is_refused() {
    let harness = Harness::start().await;
    let mut starter = harness.browser();
    let start = starter.get(&format!("{}/v1/auth/google/start", harness.base)).await;
    let idp = starter.get(common::location(&start).as_str()).await;
    let callback = common::location(&idp);
    let mut stranger = harness.browser();
    let response = stranger.get(callback.as_str()).await;
    assert_eq!(response.status(), 400);
    assert!(stranger.cookies.is_empty());
}

#[tokio::test]
async fn the_account_limit_stops_new_accounts_but_not_existing_ones() {
    let harness = Harness::start_with(Options { max_accounts: 1, ..Options::default() }).await;
    harness.login("google", "first").await;
    let mut second = harness.browser();
    let landing = harness.login_into(&mut second, "google", "second").await;
    assert_eq!(landing, format!("{}/?login=error&reason=account_limit", harness.base));
    assert!(!second.cookies.contains_key("tikk_session"));
    harness.login("google", "first").await;
}

#[tokio::test]
async fn ticket_requests_without_a_valid_device_signature_are_refused() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = harness.login("google", "signer").await;
    let now = harness.now_ms();
    let unbound = browser.post("/v1/tickets", &device.ticket_request(Audience::Rt, now)).await;
    assert_eq!(error_code(unbound).await, (409, "device_key_required".to_owned()));
    assert_eq!(browser.post("/v1/device-key", &device.binding(now)).await.status(), 200);
    let unsigned = browser.post("/v1/tickets", r#"{"audience":"rt","signedAtMs":1800000000000}"#).await;
    assert_eq!(error_code(unsigned).await, (400, "invalid_request".to_owned()));
    let zero_signature = format!(r#"{{"audience":"rt","signedAtMs":{now},"signature":"{}"}}"#, "A".repeat(86));
    assert_eq!(error_code(browser.post("/v1/tickets", &zero_signature).await).await, (401, "bad_signature".to_owned()));
    let stranger = Device::new();
    assert_eq!(error_code(browser.post("/v1/tickets", &stranger.ticket_request(Audience::Rt, now)).await).await, (401, "bad_signature".to_owned()));
    let swapped = device.ticket_request(Audience::Rt, now).replace(r#""audience":"rt""#, r#""audience":"gw""#);
    assert_eq!(error_code(browser.post("/v1/tickets", &swapped).await).await, (401, "bad_signature".to_owned()));
    let stale = device.ticket_request(Audience::Rt, now - 30_001);
    assert_eq!(error_code(browser.post("/v1/tickets", &stale).await).await, (401, "stale_signature".to_owned()));
    let future = device.ticket_request(Audience::Rt, now + 5_001);
    assert_eq!(error_code(browser.post("/v1/tickets", &future).await).await, (401, "stale_signature".to_owned()));
    let smuggled = device.ticket_request(Audience::Rt, now).replace('}', r#","accountId":"AAAAAAAAAAAAAAAAAAAAAA"}"#);
    assert_eq!(error_code(browser.post("/v1/tickets", &smuggled).await).await, (400, "invalid_request".to_owned()));
    let accepted = device.ticket_request(Audience::Rt, now);
    assert_eq!(browser.post("/v1/tickets", &accepted).await.status(), 200);
    assert_eq!(error_code(browser.post("/v1/tickets", &accepted).await).await, (409, "replayed_signature".to_owned()));
    let older = device.ticket_request(Audience::Rt, now - 1);
    assert_eq!(error_code(browser.post("/v1/tickets", &older).await).await, (409, "replayed_signature".to_owned()));
}

#[tokio::test]
async fn ticket_requests_need_a_session_and_the_app_origin() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut anonymous = harness.browser();
    assert_eq!(error_code(anonymous.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms())).await).await, (401, "unauthorized".to_owned()));
    let mut browser = bound_browser(&harness, "origin", &device).await;
    let foreign = browser.send_from(Method::POST, "/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms()), "https://evil.example").await;
    assert_eq!(error_code(foreign).await, (403, "forbidden".to_owned()));
}

#[tokio::test]
async fn issued_tickets_verify_only_for_their_audience_cell_and_lifetime() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "verifier", &device).await;
    let now_ms = harness.now_ms();
    let now = now_ms / 1000;
    let rt = grant(&mut browser, &device.ticket_request(Audience::Rt, now_ms)).await;
    assert_eq!((rt.audience, rt.cell, rt.expires_at), (Audience::Rt, None, now + 60));
    let rt_claims = harness.ticket_key.verify(rt.ticket.expose(), TicketTarget::Rt, now).unwrap();
    assert_eq!(rt_claims.device_key(), device.public_key().fingerprint());
    assert_eq!(harness.ticket_key.verify(rt.ticket.expose(), TicketTarget::Rt, now + 59).map(|claims| claims.account()), Ok(rt_claims.account()));
    assert_eq!(harness.ticket_key.verify(rt.ticket.expose(), TicketTarget::Rt, now + 60), Err(TicketError::Expired));
    assert_eq!(harness.ticket_key.verify(rt.ticket.expose(), TicketTarget::Gw(CellId(0)), now), Err(TicketError::WrongAudience));

    let gw = grant(&mut browser, &device.ticket_request(Audience::Gw, now_ms + 1)).await;
    let cell = gw.cell.unwrap();
    let gw_claims = harness.ticket_key.verify(gw.ticket.expose(), TicketTarget::Gw(cell), now).unwrap();
    assert_eq!(gw_claims.account(), rt_claims.account());
    assert_ne!(gw_claims.ticket_id(), rt_claims.ticket_id());
    assert_eq!(harness.ticket_key.verify(gw.ticket.expose(), TicketTarget::Rt, now), Err(TicketError::WrongAudience));
    assert_eq!(harness.ticket_key.verify(gw.ticket.expose(), TicketTarget::Gw(CellId(cell.0 + 1)), now), Err(TicketError::WrongCell));

    harness.clock.advance_ms(60_000);
    assert_eq!(harness.ticket_key.verify(gw.ticket.expose(), TicketTarget::Gw(cell), harness.now_ms() / 1000), Err(TicketError::Expired));
    let fresh = grant(&mut browser, &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    assert_eq!(fresh.cell, Some(cell));
    assert!(harness.ticket_key.verify(fresh.ticket.expose(), TicketTarget::Gw(cell), harness.now_ms() / 1000).is_ok());

    let published: serde_json::Value = browser.get(&format!("{}/v1/ticket-key", harness.base)).await.json().await.unwrap();
    assert_eq!(published["publicKey"], harness.ticket_key.to_base64url());
}

#[tokio::test]
async fn ticket_text_is_not_printed_by_debug() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "debug", &device).await;
    let rt = grant(&mut browser, &device.ticket_request(Audience::Rt, harness.now_ms())).await;
    assert!(!format!("{rt:?}").contains(rt.ticket.expose()));
}

#[tokio::test]
async fn gateway_cells_fill_least_loaded_first_and_refuse_when_full() {
    let harness = Harness::start_with(Options { cells: CellPlan::new(2, 1).unwrap(), ..Options::default() }).await;
    let mut cells = Vec::new();
    for subject in ["a", "b"] {
        let device = Device::new();
        let mut browser = bound_browser(&harness, subject, &device).await;
        cells.push(grant(&mut browser, &device.ticket_request(Audience::Gw, harness.now_ms())).await.cell.unwrap());
        let again = grant(&mut browser, &device.ticket_request(Audience::Gw, harness.now_ms() + 1)).await;
        assert_eq!(again.cell, cells.last().copied());
    }
    cells.sort();
    assert_eq!(cells, vec![CellId(0), CellId(1)]);
    let device = Device::new();
    let mut third = bound_browser(&harness, "c", &device).await;
    assert_eq!(error_code(third.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await).await, (503, "cells_full".to_owned()));
    assert_eq!(third.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms() + 1)).await.status(), 200);
}

#[tokio::test]
async fn a_session_binds_one_device_key_by_proof_of_possession() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = harness.login("naver", "binder").await;
    let now = harness.now_ms();
    let forged = device.binding(now).replace(&now.to_string(), &(now + 1).to_string());
    assert_eq!(error_code(browser.post("/v1/device-key", &forged).await).await, (401, "bad_signature".to_owned()));
    assert_eq!(error_code(browser.post("/v1/device-key", &device.binding(now - 30_001)).await).await, (401, "stale_signature".to_owned()));
    let bound = browser.post("/v1/device-key", &device.binding(now)).await;
    assert_eq!(bound.status(), 200);
    assert!(bound.json::<SessionView>().await.unwrap().device_key_bound);
    assert_eq!(browser.post("/v1/device-key", &device.binding(now + 1)).await.status(), 200);
    assert_eq!(error_code(browser.post("/v1/device-key", &Device::new().binding(now)).await).await, (409, "device_key_bound".to_owned()));
    assert!(session(&mut browser).await.json::<SessionView>().await.unwrap().device_key_bound);
    let mut other_session = harness.login("naver", "binder").await;
    assert_eq!(other_session.post("/v1/device-key", &Device::new().binding(now)).await.status(), 200);
}

#[tokio::test]
async fn logout_and_account_deletion_end_ticket_issuance() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "leaver", &device).await;
    let mut second = bound_browser(&harness, "leaver", &device).await;
    let before_logout = browser.cookies.clone();
    let logout = browser.post("/v1/session/logout", "{}").await;
    assert_eq!(logout.status(), 204);
    assert!(!browser.cookies.contains_key("tikk_session"));
    browser.cookies = before_logout;
    assert_eq!(session(&mut browser).await.status(), 401);
    assert_eq!(second.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms())).await.status(), 200);
    let foreign_delete = second.send_from(Method::DELETE, "/v1/account", "{}", "https://evil.example").await;
    assert_eq!(foreign_delete.status(), 403);
    let before_delete = second.cookies.clone();
    let deleted = second.send(Method::DELETE, "/v1/account", "{}").await;
    assert_eq!(deleted.status(), 204);
    second.cookies = before_delete;
    assert_eq!(error_code(second.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms() + 1)).await).await, (401, "unauthorized".to_owned()));
    let mut again = harness.login("google", "leaver").await;
    let view: SessionView = session(&mut again).await.json().await.unwrap();
    assert!(!view.device_key_bound);
}

#[tokio::test]
async fn sessions_expire_after_idle_time() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "idle").await;
    harness.clock.advance_ms(30 * 24 * 60 * 60 * 1000);
    assert_eq!(session(&mut browser).await.status(), 401);
}

#[tokio::test]
async fn the_vault_origin_reads_the_session_account_with_credentials_and_other_origins_do_not() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "vault-subject").await;
    let own: SessionView = session(&mut browser).await.json().await.unwrap();
    let url = format!("{}/v1/session", harness.base);
    let from_vault = browser.get_from(&url, common::VAULT_ORIGIN).await;
    assert_eq!(from_vault.headers()["access-control-allow-origin"], common::VAULT_ORIGIN);
    assert_eq!(from_vault.headers()["access-control-allow-credentials"], "true");
    let view: SessionView = from_vault.json().await.unwrap();
    assert_eq!(view.account, own.account);
    let elsewhere = browser.get_from(&url, "https://evil.example").await;
    assert!(elsewhere.headers().get("access-control-allow-origin").is_none());
    let signed_out = harness.browser().get_from(&url, common::VAULT_ORIGIN).await;
    assert_eq!(signed_out.headers()["access-control-allow-origin"], common::VAULT_ORIGIN);
    assert_eq!(error_code(signed_out).await, (401, "unauthorized".to_owned()));
    let other: SessionView = session(&mut harness.login("google", "someone-else").await).await.json().await.unwrap();
    assert_ne!(other.account, own.account);
}

#[test]
fn the_vault_origin_setting_takes_only_a_bare_https_origin() {
    assert_eq!(api::config::parse_vault_origin("https://vault.tikk.trading").unwrap(), "https://vault.tikk.trading");
    assert_eq!(api::config::parse_vault_origin("http://127.0.0.1:9").unwrap(), "http://127.0.0.1:9");
    for bad in ["https://vault.tikk.trading/", "https://vault.tikk.trading/x", "http://vault.tikk.trading", "vault"] {
        assert!(api::config::parse_vault_origin(bad).is_err(), "{bad}");
    }
}

async fn post_internal(harness: &Harness, token: &str, body: &str) -> u16 {
    reqwest::Client::new().post(format!("{}/internal/v1/audit", harness.base)).header("authorization", format!("Bearer {token}")).header("content-type", "application/json").body(body.to_owned()).send().await.unwrap().status().as_u16()
}

#[tokio::test]
async fn the_gateway_appends_order_audit_entries_with_the_internal_token_only() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "audited").await;
    let view: SessionView = session(&mut browser).await.json().await.unwrap();
    let record = |event: serde_json::Value| serde_json::json!({ "account": view.account, "atMs": 1_000, "event": event }).to_string();
    let switch = record(serde_json::json!({ "type": "order_switch", "enabled": true }));
    assert_eq!(post_internal(&harness, "wrong-token-wrong-token-wrong-token-x", &switch).await, 401);
    assert_eq!(post_internal(&harness, "", &switch).await, 401);
    assert_eq!(post_internal(&harness, common::INTERNAL_TOKEN, &record(serde_json::json!({ "type": "logout" }))).await, 400);
    assert_eq!(post_internal(&harness, common::INTERNAL_TOKEN, &switch).await, 204);
    let page: contract::audit::AuditPage = browser.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    assert!(page.records.iter().any(|record| serde_json::from_str::<contract::audit::AuditEntry>(&record.entry).is_ok_and(|entry| entry.event == contract::audit::AuditEvent::OrderSwitch { enabled: true })), "{page:?}");
}

#[test]
fn the_internal_token_setting_needs_32_plain_characters() {
    assert!(api::config::parse_internal_token("short").is_err());
    assert!(api::config::parse_internal_token("has space has space has space has space").is_err());
    assert!(api::config::parse_internal_token("synthetic-internal-token-0123456789abcdef").is_ok());
}

#[tokio::test]
async fn the_health_route_needs_no_session_and_reports_only_the_wiring() {
    let harness = Harness::start().await;
    let mut stranger = harness.browser();
    let mut health: serde_json::Value = stranger.get(&format!("{}/internal/v1/health", harness.base)).await.json().await.unwrap();
    let storage = health.as_object_mut().unwrap().remove("storage").unwrap();
    assert_eq!(health, serde_json::json!({ "gatewayScheduler": false, "cells": 2 }));
    if harness.database.sqlite_path().is_none() {
        assert_eq!(storage, serde_json::Value::Null);
        return;
    }
    let mut fields: Vec<&str> = storage.as_object().unwrap().keys().map(String::as_str).collect();
    fields.sort_unstable();
    assert_eq!(fields, ["batchJobs", "batches", "busyMicros", "commitMicros", "failedBatches", "instanceId", "jobs", "longestBatchMicros", "occupancyLastMinute", "syncedBatches", "uptimeMicros", "writeWaitMicros"]);
}

#[tokio::test]
async fn server_mode_answers_public_without_a_session() {
    let harness = Harness::start().await;
    let mut stranger = harness.browser();
    let response = stranger.get(&format!("{}/api/server-mode", harness.base)).await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body, serde_json::json!({ "mode": "public", "marketClosedToday": false }));
    let wrong_method = stranger.post("/api/server-mode", "{}").await;
    assert_eq!(wrong_method.status(), 405);
}

#[tokio::test]
async fn browser_session_start_route_completes_google_and_naver_login() {
    let harness = Harness::start().await;
    for provider in ["google", "naver"] {
        harness.idp.set_subject(&format!("session-{provider}-subject"));
        let mut browser = harness.browser();
        let start = browser.get(&format!("{}/v1/session/{provider}/start", harness.base)).await;
        assert_eq!(start.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
        let authorize = common::location(&start);
        assert_eq!(authorize.path(), format!("/{provider}/authorize"));
        let login_cookie = browser.set_cookies.iter().find(|line| line.starts_with("tikk_login_")).unwrap().clone();
        assert!(login_cookie.contains("HttpOnly") && login_cookie.contains("SameSite=Lax") && login_cookie.contains("Path=/"));
        let idp = browser.get(authorize.as_str()).await;
        let callback = common::location(&idp);
        assert_eq!(callback.path(), format!("/v1/auth/{provider}/callback"));
        let done = browser.get(callback.as_str()).await;
        assert_eq!(common::location(&done).as_str(), format!("{}/", harness.base));
        assert!(!browser.cookies.keys().any(|name| name.starts_with("tikk_login_")));
        assert!(browser.cookies.contains_key("tikk_session"));
        let view: SessionView = session(&mut browser).await.json().await.unwrap();
        assert_eq!(view.provider, LoginProvider::parse(provider).unwrap());
        assert_eq!(view.created_at, common::START_SECS);
    }
}

#[tokio::test]
async fn session_view_reflects_catalog_editor_membership() {
    let harness = Harness::start().await;
    let mut editor = harness.login("google", "catalog-editor").await;
    let mut reader = harness.login("google", "catalog-reader").await;
    let editor_view: SessionView = session(&mut editor).await.json().await.unwrap();
    let reader_view: SessionView = session(&mut reader).await.json().await.unwrap();
    assert!(!editor_view.catalog_editor);
    assert!(!reader_view.catalog_editor);

    let editor_base = harness.second_instance_with(|config| {
        config.catalog_editors.insert(editor_view.account);
    }).await;
    let mut editor_on_second = editor.on(editor_base.clone());
    let mut reader_on_second = reader.on(editor_base);
    let view_for_editor: SessionView = session(&mut editor_on_second).await.json().await.unwrap();
    let view_for_reader: SessionView = session(&mut reader_on_second).await.json().await.unwrap();
    assert!(view_for_editor.catalog_editor);
    assert!(!view_for_reader.catalog_editor);

    let device = Device::new();
    let bound: SessionView = editor_on_second.post("/v1/device-key", &device.binding(harness.now_ms())).await.json().await.unwrap();
    assert!(bound.device_key_bound);
    assert!(bound.catalog_editor);
}
