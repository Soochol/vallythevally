mod common;

use account_server::fake_idp::Fault;
use api::config::PublicUrl;
use api::store::{PENDING_LOGIN_SECONDS, SESSION_ABSOLUTE_SECONDS};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::{Browser, Device, GOOGLE_SECRET, Harness, Options, VAULT_ORIGIN, location};
use contract::audit::{AuditEntry, AuditEvent, AuditPage};
use contract::session::{ApiErrorBody, LoginProvider, SessionView};
use reqwest::Method;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex, OnceLock};
use url::Url;

fn s256(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn query_pairs(url: &Url) -> HashMap<String, String> {
    url.query_pairs().into_owned().collect()
}

fn start_url(base: &str, provider: &str, challenge: &str, port: u16, state: &str) -> String {
    let mut url = Url::parse(&format!("{base}/v1/app-login/start")).unwrap();
    url.query_pairs_mut()
        .append_pair("provider", provider)
        .append_pair("challenge", challenge)
        .append_pair("port", &port.to_string())
        .append_pair("state", state);
    url.into()
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

async fn run_idp_callback(harness: &Harness, browser: &mut Browser, provider: &str, subject: &str, challenge: &str, port: u16, state: &str) -> (Url, String) {
    harness.idp.set_subject(subject);
    let start = browser.get(&start_url(&harness.base, provider, challenge, port, state)).await;
    let authorize = location(&start);
    let idp_response = browser.get(authorize.as_str()).await;
    let callback = location(&idp_response);
    let idp_code = query_pairs(&callback).remove("code").unwrap_or_default();
    let done = browser.get(callback.as_str()).await;
    assert_eq!(done.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
    (location(&done), idp_code)
}

async fn finish_json(browser: &mut Browser, code: &str, verifier: &str) -> reqwest::Response {
    let body = json!({ "code": code, "verifier": verifier }).to_string();
    browser.post("/v1/app-login/finish", &body).await
}

async fn finish_form(browser: &mut Browser, code: &str, verifier: &str) -> reqwest::Response {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("code", code)
        .append_pair("verifier", verifier)
        .finish();
    let response = browser
        .http
        .post(format!("{}/v1/app-login/finish", browser.base))
        .header("origin", &browser.base)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .unwrap();
    for value in response.headers().get_all("set-cookie") {
        let line = value.to_str().unwrap().to_owned();
        let (name, cookie_value) = line.split(';').next().unwrap().split_once('=').unwrap();
        if cookie_value.is_empty() {
            browser.cookies.remove(name);
        } else {
            browser.cookies.insert(name.to_owned(), cookie_value.to_owned());
        }
        browser.set_cookies.push(line);
    }
    response
}

#[derive(Clone)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn captured_logs() -> &'static Captured {
    static LOGS: OnceLock<Captured> = OnceLock::new();
    LOGS.get_or_init(|| {
        let logs = Captured(Arc::default());
        let writer = logs.clone();
        let _ = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || writer.clone()).try_init();
        logs
    })
}

#[tokio::test]
async fn app_login_completes_google_and_naver_flows_with_json_and_form_finish_without_setting_browser_session() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    harness.idp.set_email_verified(Some(true));

    let mut accounts = HashMap::new();
    for (provider, use_form, port) in [("google", false, 41234u16), ("naver", true, 41235u16)] {
        let verifier = format!("verifier-{provider}-0123456789abcdefghijklmnopqrstuvwxyz");
        let challenge = s256(&verifier);
        let state = format!("app-state-{provider}-0123456789");
        let mut system_browser = harness.browser();
        let (done, _) = run_idp_callback(&harness, &mut system_browser, provider, "app-user-1", &challenge, port, &state).await;

        assert_eq!(done.scheme(), "http");
        assert_eq!(done.host_str(), Some("127.0.0.1"));
        assert_eq!(done.port(), Some(port));
        assert_eq!(done.path(), "/done");
        let pairs = query_pairs(&done);
        assert_eq!(pairs.get("state").map(String::as_str), Some(state.as_str()));
        assert!(!pairs.contains_key("error"));
        let code = pairs.get("code").expect("일회용 코드");
        assert_eq!(code.len(), 43);

        assert!(system_browser.cookies.is_empty(), "기본 브라우저에 세션이나 로그인 쿠키가 남지 않아야 한다");
        let browser_session = system_browser.get(&format!("{}/v1/session", harness.base)).await;
        assert_eq!(error_code(browser_session).await, (401, "unauthorized".to_owned()));

        let mut app_window = harness.browser();
        let finished = if use_form { finish_form(&mut app_window, code, &verifier).await } else { finish_json(&mut app_window, code, &verifier).await };
        assert_eq!(finished.status(), 303);
        assert_eq!(finished.headers().get("location").and_then(|value| value.to_str().ok()), Some(format!("{}/", harness.base).as_str()));
        assert_eq!(finished.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
        let session_cookie = app_window.set_cookies.iter().find(|line| line.starts_with("tikk_session=")).expect("세션 쿠키");
        assert!(session_cookie.contains("Path=/"));
        assert!(session_cookie.contains("HttpOnly"));
        assert!(session_cookie.contains("SameSite=Lax"));
        assert!(session_cookie.contains(&format!("Max-Age={SESSION_ABSOLUTE_SECONDS}")));

        let view: SessionView = app_window.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
        assert_eq!(view.provider, LoginProvider::parse(provider).unwrap());
        assert_eq!(view.nickname.as_deref(), Some("별빛"));
        assert_eq!(view.email.as_deref(), Some("star@example.test"));
        assert!(!view.device_key_bound);
        accounts.insert(provider, view.account);

        let device = Device::new();
        assert_eq!(app_window.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
        let audit: AuditPage = app_window.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
        let events: Vec<AuditEvent> = audit.records.iter().map(|record| serde_json::from_str::<AuditEntry>(&record.entry).unwrap().event).collect();
        assert!(events.iter().any(|event| matches!(event, AuditEvent::Login { provider: p } if *p == LoginProvider::parse(provider).unwrap())));

        assert_eq!(app_window.post("/v1/session/logout", "{}").await.status(), 204);
        assert_eq!(app_window.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    }

    assert_ne!(accounts["google"], accounts["naver"]);

    let verifier = "verifier-repeat-0123456789abcdefghijklmnopqrstuvwxyz";
    let mut browser = harness.browser();
    let (done, _) = run_idp_callback(&harness, &mut browser, "google", "app-user-1", &s256(verifier), 41236, "state-repeat-0123456789").await;
    let code = query_pairs(&done).remove("code").unwrap();
    let mut app_window = harness.browser();
    assert_eq!(finish_json(&mut app_window, &code, verifier).await.status(), 303);
    let repeat_view: SessionView = app_window.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(repeat_view.account, accounts["google"]);
}

#[tokio::test]
async fn app_login_code_is_single_use_and_expires_after_sixty_seconds() {
    let harness = Harness::start().await;

    let verifier = "verifier-ttl-valid-0123456789abcdefghijklmnopqrstuvwxyz";
    let mut browser = harness.browser();
    let (done, _) = run_idp_callback(&harness, &mut browser, "google", "ttl-user", &s256(verifier), 42001, "state-ttl-valid-0123456789").await;
    let code = query_pairs(&done).remove("code").unwrap();

    harness.clock.advance_ms(59_000);
    let mut app_window = harness.browser();
    assert_eq!(finish_json(&mut app_window, &code, verifier).await.status(), 303);

    let mut replay_window = harness.browser();
    let replay = finish_json(&mut replay_window, &code, verifier).await;
    assert_eq!(error_code(replay).await, (400, "invalid_grant".to_owned()));
    assert!(replay_window.cookies.is_empty());

    let verifier_expired = "verifier-ttl-expired-0123456789abcdefghijklmnopqrstuvwxyz";
    let mut browser2 = harness.browser();
    let (done2, _) = run_idp_callback(&harness, &mut browser2, "google", "ttl-user", &s256(verifier_expired), 42002, "state-ttl-expired-01234567").await;
    let expired_code = query_pairs(&done2).remove("code").unwrap();

    harness.clock.advance_ms(60_000);
    let mut late_window = harness.browser();
    let late = finish_json(&mut late_window, &expired_code, verifier_expired).await;
    assert_eq!(error_code(late).await, (400, "invalid_grant".to_owned()));

    let late_form_window = harness.browser();
    let late_form = late_form_window
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("origin", &harness.base)
        .header("accept", "text/html,application/xhtml+xml")
        .header("content-type", "application/x-www-form-urlencoded")
        .body(format!("code={expired_code}&verifier={verifier_expired}"))
        .send()
        .await
        .unwrap();
    assert_eq!(late_form.status(), 400);
    assert!(late_form.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").starts_with("text/html"));
    assert_eq!(late_form.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    let html = late_form.text().await.unwrap();
    assert!(html.contains("href=\"/\""));
    assert!(late_window.cookies.is_empty());

    let mut unknown_window = harness.browser();
    let unknown = finish_json(&mut unknown_window, "never-issued-code-0123456789abcdefghijklmno", verifier_expired).await;
    assert_eq!(error_code(unknown).await, (400, "invalid_grant".to_owned()));
    assert!(unknown_window.cookies.is_empty());
}

#[tokio::test]
async fn wrong_pkce_verifier_is_refused_and_burns_the_one_time_code() {
    let harness = Harness::start().await;

    let real_verifier = "real-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
    let wrong_verifier = "wrong-pkce-verifier-0123456789abcdefghijklmnopqrstuvwx";
    let mut browser = harness.browser();
    let (done, _) = run_idp_callback(&harness, &mut browser, "google", "pkce-user", &s256(real_verifier), 42100, "state-pkce-0123456789").await;
    let code = query_pairs(&done).remove("code").unwrap();

    let mut attacker = harness.browser();
    let refused = finish_json(&mut attacker, &code, wrong_verifier).await;
    assert_eq!(error_code(refused).await, (400, "invalid_grant".to_owned()));
    assert!(attacker.cookies.is_empty());

    let mut legitimate = harness.browser();
    let burned = finish_json(&mut legitimate, &code, real_verifier).await;
    assert_eq!(error_code(burned).await, (400, "invalid_grant".to_owned()));
    assert!(legitimate.cookies.is_empty());

    let mut browser2 = harness.browser();
    let (done2, _) = run_idp_callback(&harness, &mut browser2, "naver", "pkce-user-2", &s256(real_verifier), 42101, "state-pkce-short-01234567").await;
    let code2 = query_pairs(&done2).remove("code").unwrap();
    let mut short_window = harness.browser();
    let short_refused = finish_json(&mut short_window, &code2, "too-short-verifier").await;
    assert_eq!(error_code(short_refused).await, (400, "invalid_grant".to_owned()));
    let mut retry_window = harness.browser();
    assert_eq!(error_code(finish_json(&mut retry_window, &code2, real_verifier).await).await, (400, "invalid_grant".to_owned()));
}

#[tokio::test]
async fn start_validates_provider_port_state_and_challenge_and_enforces_pending_limit() {
    let harness = Harness::start().await;
    let verifier = "verifier-validation-0123456789abcdefghijklmnopqrstuvwxyz";
    let challenge = s256(verifier);
    let state = "state-validation-0123456789";
    let mut browser = harness.browser();

    let missing_provider = browser.get(&format!("{}/v1/app-login/start?challenge={challenge}&port=40000&state={state}", harness.base)).await;
    assert_eq!(error_code(missing_provider).await, (400, "invalid_request".to_owned()));

    let unknown_provider = browser.get(&start_url(&harness.base, "github", &challenge, 40000, state)).await;
    assert_eq!(error_code(unknown_provider).await, (404, "provider_not_found".to_owned()));

    let disabled_base = harness.second_instance_with(|config| config.naver = None).await;
    let mut disabled_browser = browser.on(disabled_base.clone());
    let disabled = disabled_browser.get(&start_url(&disabled_base, "naver", &challenge, 40000, state)).await;
    assert_eq!(error_code(disabled).await, (400, "provider_disabled".to_owned()));

    for bad_port in ["", "0", "80", "443", "1023", "65536", "abc", "+40000"] {
        let url = format!("{}/v1/app-login/start?provider=google&challenge={challenge}&port={bad_port}&state={state}", harness.base);
        let response = browser.get(&url).await;
        assert_eq!(error_code(response).await, (400, "invalid_request".to_owned()), "bad port {bad_port:?}");
    }

    for boundary_port in [1024u16, 65535u16] {
        let response = browser.get(&start_url(&harness.base, "google", &challenge, boundary_port, state)).await;
        assert_eq!(response.status(), 302, "boundary port {boundary_port}");
    }

    let short_state = "a".repeat(15);
    let long_state = "a".repeat(129);
    for bad_state in ["", short_state.as_str(), long_state.as_str(), "bad/state/0123456789", "bad state 0123456789"] {
        let mut url = Url::parse(&format!("{}/v1/app-login/start", harness.base)).unwrap();
        url.query_pairs_mut()
            .append_pair("provider", "google")
            .append_pair("challenge", &challenge)
            .append_pair("port", "40000")
            .append_pair("state", bad_state);
        let response = browser.get(url.as_str()).await;
        assert_eq!(error_code(response).await, (400, "invalid_request".to_owned()), "bad state {bad_state:?}");
    }

    let short_challenge = "a".repeat(42);
    let long_challenge = "a".repeat(44);
    let padded_challenge = format!("{}=", "a".repeat(42));
    let plus_challenge = format!("{}+", "a".repeat(42));
    for bad_challenge in ["", short_challenge.as_str(), long_challenge.as_str(), padded_challenge.as_str(), plus_challenge.as_str()] {
        let mut url = Url::parse(&format!("{}/v1/app-login/start", harness.base)).unwrap();
        url.query_pairs_mut()
            .append_pair("provider", "google")
            .append_pair("challenge", bad_challenge)
            .append_pair("port", "40000")
            .append_pair("state", state);
        let response = browser.get(url.as_str()).await;
        assert_eq!(error_code(response).await, (400, "invalid_request".to_owned()), "bad challenge {bad_challenge:?}");
    }

    let duplicate_port = format!("{}/v1/app-login/start?provider=google&challenge={challenge}&port=40000&port=40001&state={state}", harness.base);
    assert_eq!(error_code(browser.get(&duplicate_port).await).await, (400, "invalid_request".to_owned()));

    let tight_base = harness.second_instance_with(|config| config.pending_login_limit = 2).await;
    let mut tight_browser = browser.on(tight_base.clone());
    assert_eq!(tight_browser.get(&start_url(&tight_base, "google", &challenge, 40010, state)).await.status(), 302);
    assert_eq!(tight_browser.get(&start_url(&tight_base, "google", &challenge, 40011, state)).await.status(), 302);
    let busy = tight_browser.get(&start_url(&tight_base, "google", &challenge, 40012, state)).await;
    assert_eq!(busy.status(), 503);
    assert_eq!(busy.headers().get("retry-after").and_then(|value| value.to_str().ok()), Some("60"));

    harness.clock.advance_ms(PENDING_LOGIN_SECONDS * 1000);
    assert_eq!(tight_browser.get(&start_url(&tight_base, "google", &challenge, 40013, state)).await.status(), 302);
}

#[tokio::test]
async fn callback_enforces_login_cookie_expiry_and_forwards_refusals_to_loopback() {
    let harness = Harness::start_with(Options { max_accounts: 1, ..Options::default() }).await;
    let verifier = "verifier-callback-0123456789abcdefghijklmnopqrstuvwxyz";
    let challenge = s256(verifier);

    let mut starter = harness.browser();
    harness.idp.set_subject("first-user");
    let start = starter.get(&start_url(&harness.base, "google", &challenge, 43001, "state-cookie-0123456789")).await;
    let idp_response = starter.get(location(&start).as_str()).await;
    let callback = location(&idp_response);

    let mut stranger = harness.browser();
    assert_eq!(stranger.get(callback.as_str()).await.status(), 400);
    assert!(stranger.cookies.is_empty());

    let wrong_provider = callback.as_str().replace("/v1/auth/google/callback", "/v1/auth/naver/callback");
    assert_eq!(starter.get(&wrong_provider).await.status(), 400);

    let done = starter.get(callback.as_str()).await;
    let done_url = location(&done);
    assert!(query_pairs(&done_url).contains_key("code"));
    assert_eq!(starter.get(callback.as_str()).await.status(), 400);

    let mut expired_starter = harness.browser();
    let start2 = expired_starter.get(&start_url(&harness.base, "google", &challenge, 43002, "state-expired-0123456789")).await;
    let idp2 = expired_starter.get(location(&start2).as_str()).await;
    let callback2 = location(&idp2);
    harness.clock.advance_ms(PENDING_LOGIN_SECONDS * 1000);
    assert_eq!(expired_starter.get(callback2.as_str()).await.status(), 400);

    let mut cancel_browser = harness.browser();
    let start_cancel = cancel_browser.get(&start_url(&harness.base, "google", &challenge, 43003, "state-cancel-0123456789")).await;
    let authorize_cancel = location(&start_cancel);
    let idp_state = query_pairs(&authorize_cancel).remove("state").unwrap();
    let cancelled = cancel_browser.get(&format!("{}/v1/auth/google/callback?error=access_denied&state={idp_state}", harness.base)).await;
    let cancelled_url = location(&cancelled);
    assert_eq!(cancelled_url.host_str(), Some("127.0.0.1"));
    assert_eq!(cancelled_url.port(), Some(43003));
    assert_eq!(cancelled_url.path(), "/done");
    let cancelled_pairs = query_pairs(&cancelled_url);
    assert_eq!(cancelled_pairs.get("error").map(String::as_str), Some("cancelled"));
    assert_eq!(cancelled_pairs.get("state").map(String::as_str), Some("state-cancel-0123456789"));
    assert!(!cancelled_pairs.contains_key("code"));
    assert!(cancel_browser.cookies.is_empty());

    harness.idp.set_fault(Fault::TokenExchangeRejected);
    let mut failed_browser = harness.browser();
    let (failed_url, _) = run_idp_callback(&harness, &mut failed_browser, "google", "first-user", &challenge, 43004, "state-idpfail-0123456789").await;
    let failed_pairs = query_pairs(&failed_url);
    assert_eq!(failed_pairs.get("error").map(String::as_str), Some("idp_failed"));
    assert_eq!(failed_pairs.get("state").map(String::as_str), Some("state-idpfail-0123456789"));
    assert!(!failed_pairs.contains_key("code"));
    assert!(failed_browser.cookies.is_empty());
    harness.idp.set_fault(Fault::None);

    let mut limit_browser = harness.browser();
    let (limited_url, _) = run_idp_callback(&harness, &mut limit_browser, "google", "second-user", &challenge, 43005, "state-limit-0123456789").await;
    let limited_pairs = query_pairs(&limited_url);
    assert_eq!(limited_pairs.get("error").map(String::as_str), Some("account_limit"));
    assert_eq!(limited_pairs.get("state").map(String::as_str), Some("state-limit-0123456789"));
    assert!(!limited_pairs.contains_key("code"));
    assert!(limit_browser.cookies.is_empty());

    let mut existing_browser = harness.browser();
    let (existing_url, _) = run_idp_callback(&harness, &mut existing_browser, "google", "first-user", &challenge, 43006, "state-exist-0123456789").await;
    assert!(query_pairs(&existing_url).contains_key("code"));
}

#[tokio::test]
async fn finish_enforces_same_origin_content_type_body_shape_and_deleted_account() {
    let harness = Harness::start().await;
    let verifier = "verifier-guards-0123456789abcdefghijklmnopqrstuvwxyz";
    let mut browser = harness.browser();
    let (done, _) = run_idp_callback(&harness, &mut browser, "google", "guard-user", &s256(verifier), 44001, "state-guards-0123456789").await;
    let code = query_pairs(&done).remove("code").unwrap();
    let valid_json = json!({ "code": code, "verifier": verifier }).to_string();

    let no_origin = browser
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("content-type", "application/json")
        .body(valid_json.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(no_origin).await, (403, "forbidden".to_owned()));

    for bad_origin in ["https://evil.example", "null", VAULT_ORIGIN] {
        let mut window = harness.browser();
        let refused = window.send_from(Method::POST, "/v1/app-login/finish", &valid_json, bad_origin).await;
        assert_eq!(error_code(refused).await, (403, "forbidden".to_owned()), "bad origin {bad_origin}");
    }

    let plain = browser
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("origin", &harness.base)
        .header("content-type", "text/plain")
        .body(valid_json.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(plain).await, (415, "unsupported_media_type".to_owned()));

    let missing_ct = browser
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("origin", &harness.base)
        .body(valid_json.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(missing_ct).await, (415, "unsupported_media_type".to_owned()));

    let mut bad_body_window = harness.browser();
    assert_eq!(error_code(bad_body_window.post("/v1/app-login/finish", "{").await).await, (400, "invalid_request".to_owned()));
    assert_eq!(error_code(bad_body_window.post("/v1/app-login/finish", &json!({ "code": code, "verifier": verifier, "extra": 1 }).to_string()).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(error_code(bad_body_window.post("/v1/app-login/finish", &json!({ "code": "", "verifier": verifier }).to_string()).await).await, (400, "invalid_request".to_owned()));

    let bad_form = browser
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("origin", &harness.base)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(format!("code={code}&verifier={verifier}&extra=1"))
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(bad_form).await, (400, "invalid_request".to_owned()));

    let dup_form = browser
        .http
        .post(format!("{}/v1/app-login/finish", harness.base))
        .header("origin", &harness.base)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(format!("code={code}&code={code}&verifier={verifier}"))
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(dup_form).await, (400, "invalid_request".to_owned()));

    let huge = "a".repeat(5000);
    let oversized = bad_body_window.post("/v1/app-login/finish", &json!({ "code": code, "verifier": huge }).to_string()).await;
    assert_eq!(error_code(oversized).await, (413, "payload_too_large".to_owned()));

    let mut ok_window = harness.browser();
    assert_eq!(finish_json(&mut ok_window, &code, verifier).await.status(), 303);
    let view: SessionView = ok_window.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();

    let verifier2 = "verifier-deleted-0123456789abcdefghijklmnopqrstuvwxyz";
    let mut browser2 = harness.browser();
    let (done2, _) = run_idp_callback(&harness, &mut browser2, "google", "guard-user", &s256(verifier2), 44002, "state-deleted-0123456789").await;
    let code2 = query_pairs(&done2).remove("code").unwrap();
    harness.store.delete_account(view.account).await.unwrap();

    let mut deleted_window = harness.browser();
    let deleted_finish = finish_json(&mut deleted_window, &code2, verifier2).await;
    assert_eq!(error_code(deleted_finish).await, (400, "invalid_grant".to_owned()));
    assert!(deleted_window.cookies.is_empty());

    assert_eq!(error_code(browser.get(&format!("{}/v1/app-login/finish", harness.base)).await).await, (405, "method_not_allowed".to_owned()));
    assert_eq!(error_code(bad_body_window.post("/v1/app-login/start", "{}").await).await, (405, "method_not_allowed".to_owned()));
}

#[tokio::test]
async fn web_login_and_app_login_coexist_and_https_sets_host_prefixed_secure_cookie() {
    let harness = Harness::start().await;
    let mut web_browser = harness.login("google", "coexist-user").await;
    let web_view: SessionView = web_browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();

    let secure_origin = "https://tikk.trading";
    let secure_base = harness
        .second_instance_with(|config| {
            config.public_url = PublicUrl::parse(secure_origin).unwrap();
        })
        .await;

    let verifier = "verifier-https-0123456789abcdefghijklmnopqrstuvwxyz";
    let challenge = s256(verifier);
    let state = "state-https-0123456789";
    let mut browser = harness.browser().on(secure_base.clone());
    harness.idp.set_subject("coexist-user");
    let start = browser.get(&start_url(&secure_base, "google", &challenge, 45001, state)).await;
    assert!(browser.set_cookies.iter().any(|line| line.starts_with("__Host-tikk_login_") && line.contains("; Secure")));
    let authorize = location(&start);
    assert_eq!(query_pairs(&authorize).get("redirect_uri").map(String::as_str), Some("https://tikk.trading/v1/auth/google/callback"));
    let idp_response = browser.get(authorize.as_str()).await;
    let callback = location(&idp_response);
    let local_callback = format!("{secure_base}{}?{}", callback.path(), callback.query().unwrap_or_default());
    let done = browser.get(&local_callback).await;
    let code = query_pairs(&location(&done)).remove("code").unwrap();

    let mut app_window = harness.browser().on(secure_base.clone());
    let finished = app_window
        .send_from(Method::POST, "/v1/app-login/finish", &json!({ "code": code, "verifier": verifier }).to_string(), secure_origin)
        .await;
    assert_eq!(finished.status(), 303);
    assert_eq!(finished.headers().get("location").and_then(|value| value.to_str().ok()), Some("https://tikk.trading/"));
    let session_cookie = app_window.set_cookies.iter().find(|line| line.starts_with("__Host-tikk_session=")).expect("호스트 고정 세션 쿠키");
    assert!(session_cookie.contains("Path=/"));
    assert!(session_cookie.contains("HttpOnly"));
    assert!(session_cookie.contains("SameSite=Lax"));
    assert!(session_cookie.contains("; Secure"));

    let app_view: SessionView = app_window.get(&format!("{secure_base}/v1/session")).await.json().await.unwrap();
    assert_eq!(app_view.account, web_view.account);
}

#[tokio::test]
async fn app_login_never_logs_codes_verifiers_cookies_or_profile_pii() {
    let logs = captured_logs();
    let harness = Harness::start().await;
    let private_email = "app.secret.person@mail.example.test";
    let private_nickname = "앱비밀닉네임";
    harness.idp.set_email(private_email);
    harness.idp.set_nickname(private_nickname);
    harness.idp.set_email_verified(Some(true));

    let verifier = "super-secret-pkce-verifier-0123456789abcdefghijklmnop";
    let state = "super-secret-app-state-0123456789";
    let mut browser = harness.browser();
    let (done, idp_code) = run_idp_callback(&harness, &mut browser, "google", "secret-app-user", &s256(verifier), 46001, state).await;
    let one_time_code = query_pairs(&done).remove("code").unwrap();

    let mut secrets = vec![
        GOOGLE_SECRET.to_owned(),
        verifier.to_owned(),
        state.to_owned(),
        idp_code,
        one_time_code.clone(),
        private_email.to_owned(),
        private_nickname.to_owned(),
    ];
    secrets.extend(
        browser
            .set_cookies
            .iter()
            .filter_map(|line| line.split(';').next()?.split_once('=').map(|(_, value)| value.to_owned()))
            .filter(|value| !value.is_empty()),
    );

    let mut app_window = harness.browser();
    assert_eq!(finish_json(&mut app_window, &one_time_code, verifier).await.status(), 303);
    secrets.extend(app_window.cookies.values().cloned());

    let audit: serde_json::Value = app_window.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    let audit_text = audit.to_string();
    let log_text = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(log_text.contains("앱 로그인 코드 발급"), "로그가 잡혀야 한다");
    assert!(log_text.contains("앱 로그인"), "로그가 잡혀야 한다");
    for secret in &secrets {
        assert!(!secret.is_empty());
        assert!(!log_text.contains(secret.as_str()), "로그에 비밀값이 남았다");
        assert!(!audit_text.contains(secret.as_str()), "감사 로그에 비밀값이 남았다");
    }
}
