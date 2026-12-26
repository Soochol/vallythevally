use crate::common;

use api::admission::GuardSettings;
use api::mail::{EmailDelivery, LoginMail, LoginMailer, MailFailure, MailFuture, Quota};
use api::store::{SESSION_ABSOLUTE_SECONDS, SignupGate, SignupSettings};
use common::{Browser, Device, Harness, Options, START_SECS, captured_logs, location};
use contract::email_login::{LoginLinkOffer, LoginMethods, LoginProgress, SignupRefusal};
use contract::session::{ApiErrorBody, LoginProvider, SessionView};
use contract::ticket::AccountId;
use reqwest::Method;
use serde_json::json;
use sqlx::Row;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::sync::{Arc, Mutex};
use url::Url;

const CLIENT_IP_HEADER: &str = "cf-connecting-ip";
const CONNECT: &str = "?link";

#[derive(Default)]
pub(crate) struct Outbox {
    sent: Mutex<Vec<Arc<LoginMail>>>,
    failing: Mutex<Option<Quota>>,
}

pub(crate) struct Recorder(pub(crate) Arc<Outbox>);

impl LoginMailer for Recorder {
    fn send(&self, mail: LoginMail) -> MailFuture<'_> {
        Box::pin(async move {
            if let Some(quota) = *self.0.failing.lock().unwrap() {
                return Err(MailFailure { quota, reason: "합성 실패" });
            }
            self.0.sent.lock().unwrap().push(Arc::new(mail));
            Ok(())
        })
    }
}

impl Outbox {
    pub(crate) fn count(&self) -> usize {
        self.sent.lock().unwrap().len()
    }

    fn fail(&self, quota: Option<Quota>) {
        *self.failing.lock().unwrap() = quota;
    }

    fn last(&self) -> Arc<LoginMail> {
        self.sent.lock().unwrap().last().expect("보낸 메일").clone()
    }
}

fn token_of(mail: &LoginMail) -> String {
    mail.link.split_once("/login#token=").expect("조각 토큰 링크").1.to_owned()
}

fn another_code(code: &str) -> String {
    format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000)
}

struct Site {
    harness: Harness,
    outbox: Arc<Outbox>,
}

async fn site() -> Site {
    site_with(300, Options::default()).await
}

async fn site_with(daily_limit: u32, mut options: Options) -> Site {
    let outbox = Arc::new(Outbox::default());
    options.mail = Some(EmailDelivery { mailer: Arc::new(Recorder(outbox.clone())), daily_limit });
    Site { harness: Harness::start_with(options).await, outbox }
}

async fn progress(response: reqwest::Response) -> LoginProgress {
    let status = response.status().as_u16();
    let text = response.text().await.unwrap();
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

async fn error_of(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

fn is_signed_in(state: &LoginProgress, to: &str) -> bool {
    matches!(state, LoginProgress::SignedIn { return_to } if return_to == to)
}

async fn session_of(browser: &mut Browser) -> Option<SessionView> {
    let url = format!("{}/v1/session", browser.base);
    let response = browser.get(&url).await;
    match response.status().as_u16() {
        200 => Some(response.json().await.unwrap()),
        401 => None,
        status => panic!("세션 응답 {status}"),
    }
}

async fn offer_id(browser: &mut Browser) -> String {
    let url = format!("{}/v1/login-link", browser.base);
    let offer: serde_json::Value = browser.get(&url).await.json().await.unwrap();
    offer["id"].as_str().unwrap_or("1").to_owned()
}

async fn choose(browser: &mut Browser, path: &str) -> reqwest::Response {
    let body = json!({ "id": offer_id(browser).await }).to_string();
    browser.post(path, &body).await
}

async fn offer_of(browser: &mut Browser) -> Option<LoginLinkOffer> {
    let url = format!("{}/v1/login-link", browser.base);
    let response = browser.get(&url).await;
    match response.status().as_u16() {
        200 => Some(response.json().await.unwrap()),
        404 => None,
        status => panic!("연결 제안 응답 {status}"),
    }
}

impl Site {
    async fn request(&self, browser: &mut Browser, email: &str) -> reqwest::Response {
        browser.post("/v1/email-login", &json!({ "email": email, "returnTo": "/chart?symbol=005930" }).to_string()).await
    }

    async fn mail_for(&self, browser: &mut Browser, email: &str) -> Arc<LoginMail> {
        let response = self.request(browser, email).await;
        assert_eq!(response.status(), 200);
        self.outbox.last()
    }

    async fn open_link(&self, browser: &mut Browser, mail: &LoginMail) -> LoginProgress {
        progress(browser.post("/v1/email-login/link", &json!({ "token": token_of(mail) }).to_string()).await).await
    }

    async fn this_device(&self, browser: &mut Browser, mail: &LoginMail) -> LoginProgress {
        progress(browser.post("/v1/email-login/this-device", &json!({ "token": token_of(mail) }).to_string()).await).await
    }

    async fn enter_code(&self, browser: &mut Browser, code: &str) -> LoginProgress {
        progress(browser.post("/v1/email-login/code", &json!({ "code": code }).to_string()).await).await
    }

    async fn sign_in_by_email(&self, email: &str) -> Browser {
        let mut browser = self.harness.browser();
        let mail = self.mail_for(&mut browser, email).await;
        let state = self.open_link(&mut browser, &mail).await;
        assert!(is_signed_in(&state, "/chart?symbol=005930"));
        browser
    }

    fn external_profile(&self, email: &str) {
        self.harness.idp.set_email(email);
        self.harness.idp.set_email_verified(Some(true));
    }

    async fn connect_query(&self, browser: &mut Browser, query: &str) -> String {
        if query == CONNECT { format!("?link={}", offer_id(browser).await) } else { query.to_owned() }
    }

    async fn external(&self, browser: &mut Browser, provider: &str, subject: &str, query: &str) -> String {
        self.harness.idp.set_subject(subject);
        let query = self.connect_query(browser, query).await;
        let start = browser.get(&format!("{}/v1/auth/{provider}/start{query}", self.harness.base)).await;
        let authorize = location(&start);
        if !authorize.path().ends_with("/authorize") {
            return authorize.to_string();
        }
        let idp = browser.get(authorize.as_str()).await;
        let callback = location(&idp);
        let done = browser.get(callback.as_str()).await;
        location(&done).to_string()
    }

    async fn cancelled_external(&self, browser: &mut Browser, provider: &str, query: &str) -> String {
        let query = self.connect_query(browser, query).await;
        let start = browser.get(&format!("{}/v1/auth/{provider}/start{query}", self.harness.base)).await;
        let state = location(&start).query_pairs().find(|(key, _)| key == "state").unwrap().1.into_owned();
        let done = browser.get(&format!("{}/v1/auth/{provider}/callback?error=access_denied&state={state}", self.harness.base)).await;
        location(&done).to_string()
    }

    fn home(&self) -> String {
        format!("{}/", self.harness.base)
    }

    fn login_page(&self) -> String {
        format!("{}/login", self.harness.base)
    }

    fn login_error(&self, reason: &str) -> String {
        format!("{}/login?login=error&reason={reason}", self.harness.base)
    }

    async fn database(&self) -> SqlitePool {
        SqlitePool::connect_with(SqliteConnectOptions::new().filename(self.harness.database.sqlite_path().unwrap())).await.unwrap()
    }

    async fn identities(&self) -> Vec<(String, String, Vec<u8>)> {
        let pool = self.database().await;
        let rows = sqlx::query("SELECT provider, subject, account_id FROM identities ORDER BY provider, subject").fetch_all(&pool).await.unwrap();
        rows.into_iter().map(|row| (row.get(0), row.get(1), row.get(2))).collect()
    }

    async fn accounts(&self) -> Vec<(Vec<u8>, String, Option<String>, Option<String>)> {
        let pool = self.database().await;
        let rows = sqlx::query("SELECT id, provider, nickname, email FROM accounts ORDER BY id").fetch_all(&pool).await.unwrap();
        rows.into_iter().map(|row| (row.get(0), row.get(1), row.get(2), row.get(3))).collect()
    }

    async fn account_of(&self, provider: &str, subject: &str) -> AccountId {
        let found = self.identities().await.into_iter().find(|(p, s, _)| p == provider && s == subject).expect("identity").2;
        AccountId::from_bytes(found.try_into().unwrap())
    }
}

#[tokio::test]
async fn the_requesting_browser_opening_the_link_signs_in_without_a_code_and_returns_to_the_screen() {
    let site = site().await;
    let mut browser = site.harness.browser();
    let requested = site.request(&mut browser, " New.User@Example.TEST ").await;
    assert_eq!(requested.status(), 200);
    assert_eq!(requested.headers()["cache-control"], "no-store");
    assert_eq!(requested.json::<serde_json::Value>().await.unwrap(), json!({ "expiresAt": START_SECS + 600 }));
    let cookie = browser.set_cookies.last().unwrap();
    for attribute in ["tikk_email=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=600"] {
        assert!(cookie.contains(attribute), "{cookie}");
    }
    let mail = site.outbox.last();
    assert_eq!(mail.to, "new.user@example.test");
    assert!(mail.link.starts_with(&format!("{}/login#token=", site.harness.base)));
    assert_eq!(token_of(&mail).len(), 43);
    assert_eq!(mail.subject(), format!("리트레이딩 로그인 {} {}", &mail.code[..3], &mail.code[3..]));
    for body in [mail.text(), mail.html()] {
        assert!(body.contains(&mail.link));
        assert!(body.contains(&format!("{} {}", &mail.code[..3], &mail.code[3..])));
        assert!(body.contains("10분 동안 한 번만 쓸 수 있습니다"));
    }

    assert!(is_signed_in(&site.open_link(&mut browser, &mail).await, "/chart?symbol=005930"));
    assert!(browser.set_cookies.iter().any(|line| line.starts_with("tikk_session=") && line.contains(&format!("Max-Age={SESSION_ABSOLUTE_SECONDS}"))));
    let view = session_of(&mut browser).await.unwrap();
    assert_eq!(view.provider, LoginProvider::Email);
    assert_eq!(view.email.as_deref(), Some("new.user@example.test"));
    assert!(matches!(site.open_link(&mut browser, &mail).await, LoginProgress::Expired));

    let mut again = site.sign_in_by_email("new.user@example.test").await;
    assert_eq!(session_of(&mut again).await.unwrap().account, view.account);
    assert_eq!(site.accounts().await.len(), 1);
}

#[tokio::test]
async fn an_older_link_in_the_requesting_browser_still_signs_in_while_only_the_latest_code_counts() {
    let site = site().await;
    let mut browser = site.harness.browser();
    let first = site.mail_for(&mut browser, "twice@example.test").await;
    let second = site.mail_for(&mut browser, "twice@example.test").await;
    assert_ne!(first.code, second.code);
    assert!(matches!(site.enter_code(&mut browser, &first.code).await, LoginProgress::WrongCode { attempts_left: 4 }));
    assert!(is_signed_in(&site.open_link(&mut browser, &first).await, "/chart?symbol=005930"));
    assert!(is_signed_in(&site.open_link(&mut browser, &second).await, "/chart?symbol=005930"));
    assert!(matches!(site.enter_code(&mut browser, &second.code).await, LoginProgress::Expired));
}

#[tokio::test]
async fn the_code_signs_in_only_the_browser_that_asked_for_it() {
    let site = site().await;
    let mut asking = site.harness.browser();
    let mail = site.mail_for(&mut asking, "code@example.test").await;

    let mut stranger = site.harness.browser();
    assert!(matches!(site.enter_code(&mut stranger, &mail.code).await, LoginProgress::Expired));
    let mut other = site.harness.browser();
    let theirs = site.mail_for(&mut other, "other@example.test").await;
    if theirs.code != mail.code {
        assert!(matches!(site.enter_code(&mut other, &mail.code).await, LoginProgress::WrongCode { .. }));
    }
    assert!(session_of(&mut stranger).await.is_none());
    assert!(session_of(&mut other).await.is_none());

    assert!(is_signed_in(&site.enter_code(&mut asking, &mail.code).await, "/chart?symbol=005930"));
    assert!(session_of(&mut asking).await.is_some());
}

#[tokio::test]
async fn another_browser_is_shown_the_code_and_may_sign_in_itself_without_signing_in_the_requester() {
    let site = site().await;
    let mut asking = site.harness.browser();
    let mail = site.mail_for(&mut asking, "phone@example.test").await;
    let mut phone = site.harness.browser();

    for _ in 0..3 {
        match site.open_link(&mut phone, &mail).await {
            LoginProgress::OtherBrowser { code } => assert_eq!(code, mail.code),
            _ => panic!("다른 브라우저"),
        }
    }
    assert!(phone.cookies.is_empty());
    assert!(session_of(&mut asking).await.is_none());

    assert!(is_signed_in(&site.this_device(&mut phone, &mail).await, "/"));
    assert!(session_of(&mut phone).await.is_some());
    assert!(session_of(&mut asking).await.is_none());
    assert!(matches!(site.open_link(&mut asking, &mail).await, LoginProgress::Expired));
    assert!(matches!(site.enter_code(&mut asking, &mail.code).await, LoginProgress::Expired));
}

#[tokio::test]
async fn reading_the_link_address_without_a_cookie_neither_consumes_it_nor_creates_a_session() {
    let site = site().await;
    let mut asking = site.harness.browser();
    let mail = site.mail_for(&mut asking, "scanner@example.test").await;
    let token = token_of(&mail);

    let scanner = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    for _ in 0..3 {
        for method in [Method::GET, Method::HEAD] {
            for url in [mail.link.clone(), format!("{}/v1/email-login/link?token={token}", site.harness.base), format!("{}/v1/email-login/this-device?token={token}", site.harness.base)] {
                let response = scanner.request(method.clone(), url).send().await.unwrap();
                assert!(response.status().is_client_error());
                assert!(response.headers().get("set-cookie").is_none());
            }
        }
    }
    let forged = asking.send_from(Method::POST, "/v1/email-login/this-device", &json!({ "token": token }).to_string(), "https://evil.example").await;
    assert_eq!(forged.status(), 403);
    let pool = site.database().await;
    let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions").fetch_one(&pool).await.unwrap();
    assert_eq!(sessions, 0);
    assert!(is_signed_in(&site.open_link(&mut asking, &mail).await, "/chart?symbol=005930"));
}

#[tokio::test]
async fn link_and_code_are_refused_after_ten_minutes_and_using_one_ends_the_other() {
    let site = site().await;
    let mut late = site.harness.browser();
    let expired = site.mail_for(&mut late, "late@example.test").await;
    site.harness.clock.advance_ms(600_000);
    assert!(matches!(site.open_link(&mut late, &expired).await, LoginProgress::Expired));
    assert!(matches!(site.enter_code(&mut late, &expired.code).await, LoginProgress::Expired));
    let mut phone = site.harness.browser();
    assert!(matches!(site.open_link(&mut phone, &expired).await, LoginProgress::Expired));
    assert!(matches!(site.this_device(&mut phone, &expired).await, LoginProgress::Expired));

    let mut in_time = site.harness.browser();
    let mail = site.mail_for(&mut in_time, "late@example.test").await;
    site.harness.clock.advance_ms(599_000);
    assert!(is_signed_in(&site.enter_code(&mut in_time, &mail.code).await, "/chart?symbol=005930"));
    assert!(matches!(site.open_link(&mut in_time, &mail).await, LoginProgress::Expired));

    let mut linked = site.harness.browser();
    let mail = site.mail_for(&mut linked, "late@example.test").await;
    assert!(is_signed_in(&site.open_link(&mut linked, &mail).await, "/chart?symbol=005930"));
    assert!(matches!(site.enter_code(&mut linked, &mail.code).await, LoginProgress::Expired));
}

#[tokio::test]
async fn five_wrong_codes_spend_one_request_and_ten_in_a_day_block_numbers_but_not_links() {
    let site = site().await;
    let email = "guess@example.test";
    for (round, blocked_on_last) in [(0, false), (1, true)] {
        let mut browser = site.harness.browser();
        let mail = site.mail_for(&mut browser, email).await;
        let wrong = another_code(&mail.code);
        for left in [4, 3, 2, 1] {
            assert!(matches!(site.enter_code(&mut browser, &wrong).await, LoginProgress::WrongCode { attempts_left } if attempts_left == left), "{round}회차 {left}");
        }
        let fifth = site.enter_code(&mut browser, &wrong).await;
        let spent = site.enter_code(&mut browser, &mail.code).await;
        if blocked_on_last {
            assert!(matches!(fifth, LoginProgress::CodeBlockedToday));
            assert!(matches!(spent, LoginProgress::CodeBlockedToday));
        } else {
            assert!(matches!(fifth, LoginProgress::CodeSpent));
            assert!(matches!(spent, LoginProgress::CodeSpent));
        }
    }

    let mut third = site.harness.browser();
    let mail = site.mail_for(&mut third, email).await;
    assert!(matches!(site.enter_code(&mut third, &mail.code).await, LoginProgress::CodeBlockedToday));
    assert!(session_of(&mut third).await.is_none());
    assert!(is_signed_in(&site.open_link(&mut third, &mail).await, "/chart?symbol=005930"));

    site.harness.clock.advance_ms(24 * 60 * 60 * 1_000);
    let mut next_day = site.harness.browser();
    let mail = site.mail_for(&mut next_day, email).await;
    assert!(is_signed_in(&site.enter_code(&mut next_day, &mail.code).await, "/chart?symbol=005930"));
}

#[tokio::test]
async fn badly_shaped_input_is_refused_without_counting_or_sending() {
    let site = site().await;
    let mut browser = site.harness.browser();
    for email in ["", "name", "name@localhost", "a b@example.test"] {
        assert_eq!(error_of(site.request(&mut browser, email).await).await, (400, "invalid_request".to_owned()), "{email}");
    }
    assert_eq!(site.outbox.count(), 0);
    let mail = site.mail_for(&mut browser, "shape@example.test").await;
    for code in ["", "12345", "1234567", "12a456", "482 913"] {
        let response = browser.post("/v1/email-login/code", &json!({ "code": code }).to_string()).await;
        assert_eq!(response.status(), 400, "{code}");
    }
    assert_eq!(browser.post("/v1/email-login/link", r#"{"token":"short"}"#).await.status(), 400);
    assert!(matches!(site.enter_code(&mut browser, &another_code(&mail.code)).await, LoginProgress::WrongCode { attempts_left: 4 }));
    assert_eq!(browser.send_from(Method::POST, "/v1/email-login", r#"{"email":"shape@example.test","returnTo":"/"}"#, "https://evil.example").await.status(), 403);
}

async fn request_from(site: &Site, email: &str, client: &str) -> u16 {
    reqwest::Client::new()
        .post(format!("{}/v1/email-login", site.harness.base))
        .header("origin", &site.harness.base)
        .header("content-type", "application/json")
        .header(CLIENT_IP_HEADER, client)
        .body(json!({ "email": email, "returnTo": "/" }).to_string())
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

fn behind_ingress() -> Options {
    Options { guard: Some(GuardSettings { client_ip_header: Some(CLIENT_IP_HEADER.parse().unwrap()), legal_ready: true }), ..Options::default() }
}

#[tokio::test]
async fn one_address_receives_at_most_five_mails_an_hour_even_when_asked_at_once() {
    let site = site().await;
    let asks = (0..12).map(|_| {
        let mut browser = site.harness.browser();
        let site = &site;
        async move { site.request(&mut browser, "Flood@example.test").await.status().as_u16() }
    });
    let statuses = futures_util::future::join_all(asks).await;
    assert_eq!(statuses.iter().filter(|status| **status == 200).count(), 5);
    assert_eq!(statuses.iter().filter(|status| **status == 429).count(), 7);
    assert_eq!(site.outbox.count(), 5);

    let mut browser = site.harness.browser();
    site.harness.clock.advance_ms(1_800_000);
    let refused = site.request(&mut browser, "flood@example.test").await;
    assert_eq!(refused.headers()["retry-after"], "1800");
    assert_eq!(error_of(refused).await, (429, "mail_limited".to_owned()));
    assert!(browser.cookies.is_empty());
    site.harness.clock.advance_ms(1_799_000);
    assert_eq!(site.request(&mut browser, "flood@example.test").await.status(), 429);
    site.harness.clock.advance_ms(1_000);
    assert_eq!(site.request(&mut browser, "flood@example.test").await.status(), 200);
    assert_eq!(site.outbox.count(), 6);
}

#[tokio::test]
async fn one_client_sends_at_most_twenty_mails_an_hour_and_an_ipv6_64_counts_as_one_client() {
    let site = site_with(300, behind_ingress()).await;
    for index in 0..20 {
        let client = format!("2001:db8:1:2::{index:x}");
        assert_eq!(request_from(&site, &format!("v6-{index}@example.test"), &client).await, 200, "{index}");
    }
    assert_eq!(request_from(&site, "v6-over@example.test", "2001:db8:1:2:ffff::1").await, 429);
    assert_eq!(site.outbox.count(), 20);
    assert_eq!(request_from(&site, "v6-over@example.test", "2001:db8:1:3::1").await, 200);
    for index in 0..20 {
        assert_eq!(request_from(&site, &format!("v4-{index}@example.test"), "203.0.113.7").await, 200);
    }
    assert_eq!(request_from(&site, "v4-over@example.test", "203.0.113.7").await, 429);
    assert_eq!(request_from(&site, "v4-over@example.test", "203.0.113.8").await, 200);
    assert_eq!(site.outbox.count(), 42);
}

#[tokio::test]
async fn the_whole_server_stops_at_the_configured_daily_limit() {
    let site = site_with(3, Options::default()).await;
    let mut browser = site.harness.browser();
    for index in 0..3 {
        assert_eq!(site.request(&mut browser, &format!("daily-{index}@example.test")).await.status(), 200);
    }
    let refused = site.request(&mut browser, "daily-3@example.test").await;
    assert_eq!(refused.headers()["retry-after"], "86400");
    assert_eq!(error_of(refused).await, (429, "mail_limited".to_owned()));
    assert_eq!(site.outbox.count(), 3);
    site.harness.clock.advance_ms(86_400_000);
    assert_eq!(site.request(&mut browser, "daily-3@example.test").await.status(), 200);
    assert_eq!(site.outbox.count(), 4);
}

#[tokio::test]
async fn a_failed_send_answers_mail_failed_and_leaves_the_earlier_mail_usable() {
    let site = site().await;
    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "failing@example.test").await;
    site.outbox.fail(Some(Quota::Unused));
    assert_eq!(error_of(site.request(&mut browser, "failing@example.test").await).await, (503, "mail_failed".to_owned()));
    let pool = site.database().await;
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM email_logins").fetch_one(&pool).await.unwrap();
    assert_eq!(pending, 1);
    assert!(is_signed_in(&site.enter_code(&mut browser, &mail.code).await, "/chart?symbol=005930"));
}

fn whole_numbers(line: &str) -> impl Iterator<Item = &str> {
    line.split(|c: char| !c.is_ascii_digit() && c != '.').filter_map(|run| run.split('.').next()).filter(|run| !run.is_empty())
}

#[test]
fn a_code_in_a_log_line_is_found_while_a_duration_fraction_is_not() {
    let numbers = |line: &'static str| whole_numbers(line).collect::<Vec<_>>();
    assert_eq!(numbers("code=064333 elapsed=1.064333ms"), ["064333", "1"]);
    assert_eq!(numbers("숫자 064333."), ["064333"]);
}

#[tokio::test]
async fn neither_the_link_token_nor_the_code_is_written_to_the_database_or_the_log() {
    let logs = captured_logs();
    let site = site().await;
    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "secret@example.test").await;
    let token = token_of(&mail);
    let browser_secret = browser.cookies["tikk_email"].clone();
    let database = site.harness.database.sqlite_path().unwrap();
    let assert_absent = |moment: &str| {
        for suffix in ["", "-wal"] {
            let mut path = database.clone().into_os_string();
            path.push(suffix);
            let bytes = std::fs::read(path).unwrap_or_default();
            for secret in [&token, &mail.code, &browser_secret] {
                assert!(!bytes.windows(secret.len()).any(|window| window == secret.as_bytes()), "{moment}: DB{suffix}");
            }
        }
    };
    assert_absent("발급 뒤");

    let mut phone = site.harness.browser();
    assert!(matches!(site.open_link(&mut phone, &mail).await, LoginProgress::OtherBrowser { .. }));
    site.enter_code(&mut browser, &another_code(&mail.code)).await;
    assert!(is_signed_in(&site.open_link(&mut browser, &mail).await, "/chart?symbol=005930"));
    site.outbox.fail(Some(Quota::Unused));
    assert_eq!(site.request(&mut browser, "secret@example.test").await.status(), 503);
    assert_absent("로그인 뒤");

    let written = String::from_utf8_lossy(&logs.0.lock().unwrap()).into_owned();
    assert!(written.contains("로그인 메일을 보내지 못했습니다"));
    assert!(!written.contains(&token));
    assert!(!written.contains(&browser_secret));
    assert!(!written.contains("secret@example.test"));
    let spaced = format!("{} {}", &mail.code[..3], &mail.code[3..]);
    for line in written.lines() {
        let message = line.split_once(' ').map_or(line, |(_, rest)| rest);
        assert!(!whole_numbers(message).any(|run| run == mail.code) && !message.contains(&spaced), "{line}");
    }
}

#[tokio::test]
async fn a_registered_address_and_a_new_one_get_the_same_answer_and_nothing_reveals_an_account_before_verification() {
    let site = site().await;
    site.sign_in_by_email("member@example.test").await;
    site.external_profile("google-member@example.test");
    site.harness.login("google", "google-member").await;

    let mut answers = Vec::new();
    for email in ["member@example.test", "google-member@example.test", "stranger@example.test"] {
        let mut browser = site.harness.browser();
        let response = site.request(&mut browser, email).await;
        let status = response.status().as_u16();
        let mut names: Vec<String> = response.headers().keys().map(|name| name.as_str().to_owned()).collect();
        names.sort();
        answers.push((status, names, response.text().await.unwrap()));
        assert_eq!(browser.cookies.keys().collect::<Vec<_>>(), ["tikk_email"]);
        assert!(offer_of(&mut browser).await.is_none());
        assert_eq!(site.external(&mut browser, "google", "anyone", CONNECT).await, site.login_error("link_expired"));
        let mail = site.outbox.last();
        assert_eq!(mail.connecting, None);
    }
    assert_eq!(answers[0], answers[1]);
    assert_eq!(answers[0], answers[2]);
}

#[tokio::test]
async fn a_verified_new_email_matching_a_google_account_is_offered_the_choice_and_links_only_after_that_login() {
    let site = site().await;
    site.external_profile("Person@Example.test");
    let mut original = site.harness.login("google", "person-google").await;
    let google_account = session_of(&mut original).await.unwrap().account;

    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "person@example.test").await;
    assert!(matches!(site.open_link(&mut browser, &mail).await, LoginProgress::ChooseLink));
    assert!(session_of(&mut browser).await.is_none());
    let offer = offer_of(&mut browser).await.unwrap();
    assert!(offer.verified == LoginProvider::Email && offer.email == "person@example.test" && offer.candidates == [LoginProvider::Google]);
    assert_eq!(site.accounts().await.len(), 1);

    assert_eq!(site.external(&mut browser, "google", "person-google", CONNECT).await, format!("{}chart?symbol=005930", site.home()));
    assert_eq!(session_of(&mut browser).await.unwrap().account, google_account);
    assert!(offer_of(&mut browser).await.is_none());

    let mut by_email = site.sign_in_by_email("person@example.test").await;
    assert_eq!(session_of(&mut by_email).await.unwrap().account, google_account);
    let mut by_google = site.harness.login("google", "person-google").await;
    assert_eq!(session_of(&mut by_google).await.unwrap().account, google_account);
    assert_eq!(site.accounts().await.len(), 1);
}

#[tokio::test]
async fn an_account_made_by_google_shows_the_method_of_each_login_and_every_linked_method() {
    let site = site().await;
    site.external_profile("both@example.test");
    let mut original = site.harness.login("google", "both-google").await;
    let before = session_of(&mut original).await.unwrap();
    assert_eq!((before.provider, before.linked_providers), (LoginProvider::Google, vec![LoginProvider::Google]));

    let mut linking = site.harness.browser();
    let mail = site.mail_for(&mut linking, "both@example.test").await;
    assert!(matches!(site.open_link(&mut linking, &mail).await, LoginProgress::ChooseLink));
    site.external(&mut linking, "google", "both-google", CONNECT).await;

    let linked = vec![LoginProvider::Email, LoginProvider::Google];
    let mut by_email = site.sign_in_by_email("both@example.test").await;
    let view = session_of(&mut by_email).await.unwrap();
    assert_eq!((view.account, view.provider, view.linked_providers), (before.account, LoginProvider::Email, linked.clone()));
    let kept = session_of(&mut original).await.unwrap();
    assert_eq!((kept.provider, kept.linked_providers), (LoginProvider::Google, linked));
}

#[tokio::test]
async fn an_account_made_by_email_shows_the_method_of_each_login_and_every_linked_method() {
    let site = site().await;
    let mut original = site.sign_in_by_email("reverse@example.test").await;
    let before = session_of(&mut original).await.unwrap();
    assert_eq!((before.provider, before.linked_providers), (LoginProvider::Email, vec![LoginProvider::Email]));

    let mut linked = vec![LoginProvider::Email];
    for (provider, subject) in [("google", "reverse-google"), ("naver", "reverse-naver")] {
        site.external_profile("reverse@example.test");
        let mut linking = site.harness.browser();
        assert_eq!(site.external(&mut linking, provider, subject, "").await, site.login_page());
        assert_eq!(choose(&mut linking, "/v1/login-link/email").await.status(), 200);
        let mail = site.outbox.last();
        assert!(is_signed_in(&site.open_link(&mut linking, &mail).await, "/"));
        linked.push(LoginProvider::parse(provider).unwrap());
        let kept = session_of(&mut original).await.unwrap();
        assert_eq!((kept.provider, &kept.linked_providers), (LoginProvider::Email, &linked));

        let mut external = site.harness.login(provider, subject).await;
        let view = session_of(&mut external).await.unwrap();
        assert_eq!((view.account, view.provider, &view.linked_providers), (before.account, LoginProvider::parse(provider).unwrap(), &linked));
    }
}

#[tokio::test]
async fn the_offer_lists_naver_and_a_new_account_can_be_chosen_instead() {
    let site = site().await;
    site.external_profile("two@example.test");
    let mut original = site.harness.login("naver", "two-naver").await;
    let naver_account = session_of(&mut original).await.unwrap().account;

    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "two@example.test").await;
    assert!(matches!(site.enter_code(&mut browser, &mail.code).await, LoginProgress::ChooseLink));
    assert_eq!(offer_of(&mut browser).await.unwrap().candidates, [LoginProvider::Naver]);
    let choice = json!({ "id": offer_id(&mut browser).await }).to_string();
    let chosen = progress(browser.post("/v1/login-link/new-account", &choice).await).await;
    assert!(is_signed_in(&chosen, "/chart?symbol=005930"));
    let view = session_of(&mut browser).await.unwrap();
    assert_ne!(view.account, naver_account);
    assert_eq!(view.email.as_deref(), Some("two@example.test"));
    assert!(offer_of(&mut browser).await.is_none());
    assert!(matches!(progress(browser.post("/v1/login-link/new-account", &choice).await).await, LoginProgress::Expired));
    let mut again = site.sign_in_by_email("two@example.test").await;
    assert_eq!(session_of(&mut again).await.unwrap().account, view.account);
}

#[tokio::test]
async fn a_first_google_or_naver_login_matching_an_email_account_links_after_mail_confirmation() {
    let site = site().await;
    let mut original = site.sign_in_by_email("mailfirst@example.test").await;
    let email_account = session_of(&mut original).await.unwrap().account;

    for (provider, subject) in [("google", "mailfirst-google"), ("naver", "mailfirst-naver")] {
        site.external_profile("MailFirst@example.test");
        let mut browser = site.harness.browser();
        assert_eq!(site.external(&mut browser, provider, subject, "").await, site.login_page());
        assert!(session_of(&mut browser).await.is_none());
        let offer = offer_of(&mut browser).await.unwrap();
        assert!(offer.verified == LoginProvider::parse(provider).unwrap() && offer.candidates == [LoginProvider::Email]);

        let sent = choose(&mut browser, "/v1/login-link/email").await;
        assert_eq!(sent.status(), 200);
        let mail = site.outbox.last();
        assert_eq!(mail.to, "mailfirst@example.test");
        assert_eq!(mail.connecting, LoginProvider::parse(provider));
        let brand = if provider == "google" { "Google" } else { "네이버" };
        assert!(mail.text().contains(brand) && mail.html().contains(brand));

        assert!(is_signed_in(&site.open_link(&mut browser, &mail).await, "/"));
        assert_eq!(session_of(&mut browser).await.unwrap().account, email_account);
        let mut later = site.harness.login(provider, subject).await;
        assert_eq!(session_of(&mut later).await.unwrap().account, email_account);
    }
    let mut by_email = site.sign_in_by_email("mailfirst@example.test").await;
    assert_eq!(session_of(&mut by_email).await.unwrap().account, email_account);
    assert_eq!(site.accounts().await.len(), 1);
}

#[tokio::test]
async fn a_new_external_account_can_be_chosen_over_an_email_account() {
    let site = site().await;
    site.sign_in_by_email("apart@example.test").await;
    site.external_profile("apart@example.test");
    site.harness.idp.set_nickname("별빛");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "naver", "apart-naver", "").await, site.login_page());
    let chosen = progress(choose(&mut browser, "/v1/login-link/new-account").await).await;
    assert!(is_signed_in(&chosen, "/"));
    let view = session_of(&mut browser).await.unwrap();
    assert_eq!((view.provider, view.nickname.as_deref(), view.email.as_deref()), (LoginProvider::Naver, Some("별빛"), Some("apart@example.test")));
    assert_ne!(view.account, site.account_of("email", "apart@example.test").await);
    assert_eq!(site.accounts().await.len(), 2);
}

#[tokio::test]
async fn google_and_naver_with_the_same_email_stay_separate_without_an_offer() {
    let site = site().await;
    site.external_profile("same@example.test");
    let mut google = site.harness.login("google", "same-google").await;
    let mut naver = site.harness.login("naver", "same-naver").await;
    assert_ne!(session_of(&mut google).await.unwrap().account, session_of(&mut naver).await.unwrap().account);
}

#[tokio::test]
async fn a_matching_address_alone_changes_nothing_when_the_confirmation_is_cancelled_or_another_account_signs_in() {
    let site = site().await;
    site.external_profile("victim@example.test");
    site.harness.login("google", "victim-google").await;
    site.external_profile("elsewhere@example.test");
    site.harness.login("google", "unrelated-google").await;
    let identities = site.identities().await;
    let accounts = site.accounts().await;

    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "victim@example.test").await;
    assert!(matches!(site.open_link(&mut browser, &mail).await, LoginProgress::ChooseLink));

    assert_eq!(site.cancelled_external(&mut browser, "google", CONNECT).await, site.login_error("cancelled"));
    site.external_profile("elsewhere@example.test");
    assert_eq!(site.external(&mut browser, "google", "unrelated-google", CONNECT).await, site.login_error("link_mismatch"));
    site.external_profile("victim@example.test");
    assert_eq!(site.external(&mut browser, "google", "never-seen-google", CONNECT).await, site.login_error("link_mismatch"));
    assert_eq!(site.external(&mut browser, "naver", "never-seen-naver", CONNECT).await, site.login_error("link_mismatch"));

    assert!(session_of(&mut browser).await.is_none());
    assert_eq!(site.identities().await, identities);
    assert_eq!(site.accounts().await, accounts);
    assert!(offer_of(&mut browser).await.is_some(), "제안은 남아 다시 고를 수 있다");
}

#[tokio::test]
async fn a_link_mail_for_an_account_that_stopped_matching_links_nothing() {
    let site = site().await;
    let mut original = site.sign_in_by_email("gone@example.test").await;
    site.external_profile("gone@example.test");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "google", "gone-google", "").await, site.login_page());
    assert_eq!(choose(&mut browser, "/v1/login-link/email").await.status(), 200);
    let mail = site.outbox.last();
    assert_eq!(original.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    assert!(matches!(site.open_link(&mut browser, &mail).await, LoginProgress::Expired));
    assert!(session_of(&mut browser).await.is_none());
    assert!(site.identities().await.is_empty());
    assert!(site.accounts().await.is_empty());
}

#[tokio::test]
async fn only_the_requesting_browser_finishes_a_link_so_opening_the_mail_elsewhere_connects_nothing() {
    let site = site().await;
    let mut victim = site.sign_in_by_email("target@example.test").await;
    let victim_account = session_of(&mut victim).await.unwrap().account;

    site.external_profile("target@example.test");
    let mut attacker = site.harness.browser();
    assert_eq!(site.external(&mut attacker, "naver", "attacker-naver", "").await, site.login_page());
    assert_eq!(choose(&mut attacker, "/v1/login-link/email").await.status(), 200);
    let mail = site.outbox.last();

    let mut victim_phone = site.harness.browser();
    assert!(matches!(site.open_link(&mut victim_phone, &mail).await, LoginProgress::OtherBrowser { .. }));
    assert!(is_signed_in(&site.this_device(&mut victim_phone, &mail).await, "/"));
    assert_eq!(session_of(&mut victim_phone).await.unwrap().account, victim_account);

    assert!(session_of(&mut attacker).await.is_none());
    let identities = site.identities().await;
    assert_eq!(identities.len(), 1);
    assert_eq!(identities[0].0, "email");
}

#[tokio::test]
async fn an_offer_expires_after_ten_minutes_but_stays_while_its_link_mail_is_usable() {
    let site = site().await;
    site.sign_in_by_email("slow@example.test").await;
    site.external_profile("slow@example.test");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "google", "slow-google", "").await, site.login_page());
    site.harness.clock.advance_ms(480_000);
    assert_eq!(choose(&mut browser, "/v1/login-link/email").await.status(), 200);
    let mail = site.outbox.last();
    site.harness.clock.advance_ms(300_000);
    assert!(is_signed_in(&site.open_link(&mut browser, &mail).await, "/"));

    let mut forgotten = site.harness.browser();
    assert_eq!(site.external(&mut forgotten, "naver", "slow-naver", "").await, site.login_page());
    let choice = json!({ "id": offer_id(&mut forgotten).await }).to_string();
    site.harness.clock.advance_ms(600_000);
    assert!(offer_of(&mut forgotten).await.is_none());
    assert_eq!(forgotten.post("/v1/login-link/email", &choice).await.status(), 404);
    assert!(matches!(progress(forgotten.post("/v1/login-link/new-account", &choice).await).await, LoginProgress::Expired));
}

#[tokio::test]
async fn pausing_signup_and_the_account_cap_refuse_new_email_accounts_but_not_returning_ones() {
    let site = site_with(300, Options { max_accounts: 1, ..Options::default() }).await;
    site.sign_in_by_email("first@example.test").await;

    let mut newcomer = site.harness.browser();
    let mail = site.mail_for(&mut newcomer, "second@example.test").await;
    assert!(matches!(site.open_link(&mut newcomer, &mail).await, LoginProgress::Refused { reason: SignupRefusal::AccountLimit }));
    assert!(session_of(&mut newcomer).await.is_none());
    site.sign_in_by_email("first@example.test").await;

    site.harness.store.set_signup_settings(SignupSettings { gate: SignupGate::Paused, max_accounts: Some(100) }, START_SECS).await.unwrap();
    let mail = site.mail_for(&mut newcomer, "second@example.test").await;
    assert!(matches!(site.enter_code(&mut newcomer, &mail.code).await, LoginProgress::Refused { reason: SignupRefusal::SignupPaused }));
    site.sign_in_by_email("first@example.test").await;
    assert_eq!(site.accounts().await.len(), 1);

    site.external_profile("first@example.test");
    let mut external = site.harness.browser();
    assert_eq!(site.external(&mut external, "google", "first-google", "").await, site.login_page());
    let refused = progress(choose(&mut external, "/v1/login-link/new-account").await).await;
    assert!(matches!(refused, LoginProgress::Refused { reason: SignupRefusal::SignupPaused }));
    assert!(offer_of(&mut external).await.is_some());
}

#[tokio::test]
async fn a_server_without_mail_settings_offers_only_google_and_naver() {
    let harness = Harness::start().await;
    let mut browser = harness.browser();
    let methods: LoginMethods = browser.get(&format!("{}/v1/login-methods", harness.base)).await.json().await.unwrap();
    assert_eq!(methods.methods, [LoginProvider::Google, LoginProvider::Naver]);
    let refused = browser.post("/v1/email-login", r#"{"email":"off@example.test","returnTo":"/"}"#).await;
    assert_eq!(error_of(refused).await, (400, "provider_disabled".to_owned()));
    let app = browser.get(&format!("{}/v1/app-login/start?provider=email&port=41000&state=state-0123456789abcdef&challenge={}", harness.base, "a".repeat(43))).await;
    assert_eq!(error_of(app).await, (400, "provider_disabled".to_owned()));
    let mut browser = harness.login("google", "no-mail").await;
    assert!(session_of(&mut browser).await.is_some());

    let site = site().await;
    let mut browser = site.harness.browser();
    let methods: LoginMethods = browser.get(&format!("{}/v1/login-methods", site.harness.base)).await.json().await.unwrap();
    assert_eq!(methods.methods, [LoginProvider::Email, LoginProvider::Google, LoginProvider::Naver]);
}

fn s256(verifier: &str) -> String {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

const VERIFIER: &str = "verifier-email-0123456789abcdefghijklmnopqrstuvwxyz";

async fn start_app_email(site: &Site, browser: &mut Browser, state: &str) -> String {
    let url = format!("{}/v1/app-login/start?provider=email&port=41234&state={state}&challenge={}", site.harness.base, s256(VERIFIER));
    let started = location(&browser.get(&url).await);
    assert_eq!(started.path(), "/login");
    started.query_pairs().find(|(key, _)| key == "app").expect("앱 로그인 id").1.into_owned()
}

fn loopback_pairs(state: &LoginProgress) -> std::collections::HashMap<String, String> {
    let LoginProgress::AppHandoff { location } = state else { panic!("앱 넘겨주기") };
    let url = Url::parse(location).unwrap();
    assert_eq!((url.host_str(), url.port(), url.path()), (Some("127.0.0.1"), Some(41234), "/done"));
    url.query_pairs().into_owned().collect()
}

async fn finish_in_app(site: &Site, code: &str) -> SessionView {
    let mut app = site.harness.browser();
    let finished = app.post("/v1/app-login/finish", &json!({ "code": code, "verifier": VERIFIER }).to_string()).await;
    assert_eq!(finished.status(), 303);
    let view = session_of(&mut app).await.unwrap();
    assert_eq!(app.post("/v1/device-key", &Device::new().binding(site.harness.now_ms())).await.status(), 200);
    view
}

fn app_request(email: &str, id: &str) -> String {
    json!({ "email": email, "returnTo": "/", "appLogin": id }).to_string()
}

#[tokio::test]
async fn a_login_started_in_the_desktop_app_finishes_by_email_and_hands_over_to_the_app() {
    let site = site().await;
    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-0123456789").await;

    let mut stranger = site.harness.browser();
    assert_eq!(error_of(stranger.post("/v1/email-login", &app_request("app@example.test", &id)).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(system.post("/v1/email-login", &app_request("app@example.test", "no-such-app-login-id")).await.status(), 400);
    assert_eq!(site.outbox.count(), 0);

    assert_eq!(system.post("/v1/email-login", &app_request("app@example.test", &id)).await.status(), 200);
    assert_eq!(system.post("/v1/email-login", &app_request("app@example.test", &id)).await.status(), 200);
    let mail = site.outbox.last();
    let handed = site.open_link(&mut system, &mail).await;
    let pairs = loopback_pairs(&handed);
    assert_eq!(pairs["state"], "app-state-0123456789");
    assert!(session_of(&mut system).await.is_none(), "기본 브라우저에는 세션을 두지 않는다");
    let view = finish_in_app(&site, &pairs["code"]).await;
    assert_eq!((view.provider, view.email.as_deref()), (LoginProvider::Email, Some("app@example.test")));
}

#[tokio::test]
async fn an_app_login_opened_on_another_device_is_not_handed_to_the_app() {
    let site = site().await;
    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-other-012345").await;
    assert_eq!(system.post("/v1/email-login", &app_request("elsewhere@example.test", &id)).await.status(), 200);
    let mail = site.outbox.last();
    let mut phone = site.harness.browser();
    assert!(is_signed_in(&site.this_device(&mut phone, &mail).await, "/"));
}

#[tokio::test]
async fn an_app_login_that_is_refused_tells_the_app_why() {
    let site = site_with(300, Options { max_accounts: 0, ..Options::default() }).await;
    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-full-012345").await;
    assert_eq!(system.post("/v1/email-login", &app_request("full@example.test", &id)).await.status(), 200);
    let mail = site.outbox.last();
    let pairs = loopback_pairs(&site.open_link(&mut system, &mail).await);
    assert_eq!((pairs["error"].as_str(), pairs["state"].as_str()), ("account_limit", "app-state-full-012345"));
}

#[tokio::test]
async fn an_app_login_keeps_its_handoff_through_both_link_directions() {
    let site = site().await;
    site.external_profile("appjoin@example.test");
    let mut original = site.harness.login("google", "appjoin-google").await;
    let google_account = session_of(&mut original).await.unwrap().account;

    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-link-012345").await;
    assert_eq!(system.post("/v1/email-login", &app_request("appjoin@example.test", &id)).await.status(), 200);
    let mail = site.outbox.last();
    assert!(matches!(site.open_link(&mut system, &mail).await, LoginProgress::ChooseLink));
    let done = Url::parse(&site.external(&mut system, "google", "appjoin-google", CONNECT).await).unwrap();
    assert_eq!((done.host_str(), done.port()), (Some("127.0.0.1"), Some(41234)));
    let code = done.query_pairs().find(|(key, _)| key == "code").unwrap().1.into_owned();
    let view = finish_in_app(&site, &code).await;
    assert_eq!((view.account, view.provider), (google_account, LoginProvider::Google));
    assert!(session_of(&mut system).await.is_none());

    site.external_profile("appjoin@example.test");
    let mut system = site.harness.browser();
    let start = format!("{}/v1/app-login/start?provider=naver&port=41234&state=app-state-naver-01234&challenge={}", site.harness.base, s256(VERIFIER));
    let authorize = location(&system.get(&start).await);
    site.harness.idp.set_subject("appjoin-naver");
    let callback = location(&system.get(authorize.as_str()).await);
    assert_eq!(location(&system.get(callback.as_str()).await).to_string(), site.login_page());
    assert_eq!(choose(&mut system, "/v1/login-link/email").await.status(), 200);
    let mail = site.outbox.last();
    let pairs = loopback_pairs(&site.open_link(&mut system, &mail).await);
    let view = finish_in_app(&site, &pairs["code"]).await;
    assert_eq!((view.account, view.provider), (google_account, LoginProvider::Email));
    assert_eq!(site.account_of("naver", "appjoin-naver").await, google_account);
}

#[tokio::test]
async fn signing_in_ends_only_the_older_requests_for_the_same_address() {
    let site = site().await;
    let mut browser = site.harness.browser();
    let elsewhere = site.mail_for(&mut browser, "one@example.test").await;
    let older = site.mail_for(&mut browser, "two@example.test").await;
    let used = site.mail_for(&mut browser, "two@example.test").await;
    assert!(is_signed_in(&site.open_link(&mut browser, &used).await, "/chart?symbol=005930"));
    assert!(matches!(site.open_link(&mut browser, &older).await, LoginProgress::Expired));
    assert!(is_signed_in(&site.open_link(&mut browser, &elsewhere).await, "/chart?symbol=005930"));
}

#[tokio::test]
async fn a_google_or_naver_login_never_rewrites_the_address_of_an_account_made_by_email() {
    let site = site().await;
    site.sign_in_by_email("mine@example.test").await;
    site.external_profile("mine@example.test");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "naver", "n-mine", "").await, site.login_page());
    assert_eq!(choose(&mut browser, "/v1/login-link/email").await.status(), 200);
    let mail = site.outbox.last();
    assert!(is_signed_in(&site.open_link(&mut browser, &mail).await, "/"));

    site.external_profile("changed@elsewhere.test");
    site.harness.idp.set_nickname("새별");
    let mut later = site.harness.login("naver", "n-mine").await;
    let view = session_of(&mut later).await.unwrap();
    assert_eq!((view.email.as_deref(), view.nickname.as_deref()), (Some("mine@example.test"), Some("새별")));
}

#[tokio::test]
async fn a_mail_that_certainly_never_left_gives_its_slot_back() {
    let site = site_with(7, Options::default()).await;
    let mut browser = site.harness.browser();
    site.outbox.fail(Some(Quota::Unused));
    for attempt in 0..8 {
        assert_eq!(error_of(site.request(&mut browser, "unsent@example.test").await).await, (503, "mail_failed".to_owned()), "{attempt}");
    }
    site.outbox.fail(None);
    for _ in 0..5 {
        assert_eq!(site.request(&mut browser, "unsent@example.test").await.status(), 200);
    }
    assert_eq!(site.request(&mut browser, "unsent@example.test").await.status(), 429);
    assert_eq!(site.outbox.count(), 5);
}

#[tokio::test]
async fn a_mail_the_provider_may_have_counted_keeps_its_slot() {
    let site = site().await;
    let mut browser = site.harness.browser();
    site.outbox.fail(Some(Quota::MayBeUsed));
    for attempt in 0..5 {
        assert_eq!(error_of(site.request(&mut browser, "counted@example.test").await).await, (503, "mail_failed".to_owned()), "{attempt}");
    }
    site.outbox.fail(None);
    assert_eq!(error_of(site.request(&mut browser, "counted@example.test").await).await, (429, "mail_limited".to_owned()));
}

#[tokio::test]
async fn an_offer_whose_accounts_are_all_gone_is_treated_as_no_offer() {
    let site = site().await;
    let mut original = site.sign_in_by_email("closed@example.test").await;
    site.external_profile("closed@example.test");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "google", "closed-google", "").await, site.login_page());
    let choice = json!({ "id": offer_id(&mut browser).await }).to_string();
    assert_eq!(original.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    let sent = site.outbox.count();

    assert!(offer_of(&mut browser).await.is_none());
    assert_eq!(browser.post("/v1/login-link/email", &choice).await.status(), 404);
    assert_eq!(site.outbox.count(), sent);
    assert!(matches!(progress(browser.post("/v1/login-link/new-account", &choice).await).await, LoginProgress::Expired));
    assert!(site.accounts().await.is_empty());
}

#[tokio::test]
async fn confirming_with_google_or_naver_returns_to_the_screen_that_asked_for_the_mail() {
    let site = site().await;
    site.external_profile("back@example.test");
    site.harness.login("google", "back-google").await;
    let mut browser = site.harness.browser();
    let mail = site.mail_for(&mut browser, "back@example.test").await;
    assert!(matches!(site.open_link(&mut browser, &mail).await, LoginProgress::ChooseLink));
    let landed = site.external(&mut browser, "google", "back-google", CONNECT).await;
    assert_eq!(landed, format!("{}/chart?symbol=005930", site.harness.base));
    assert!(session_of(&mut browser).await.is_some());
}

#[tokio::test]
async fn an_offer_that_ran_out_is_reported_as_expired_rather_than_as_the_wrong_account() {
    let site = site().await;
    site.sign_in_by_email("ranout@example.test").await;
    site.external_profile("ranout@example.test");
    let mut browser = site.harness.browser();
    assert_eq!(site.external(&mut browser, "google", "ranout-google", "").await, site.login_page());
    let link = format!("?link={}", offer_id(&mut browser).await);

    site.harness.clock.advance_ms(540_000);
    let start = browser.get(&format!("{}/v1/auth/google/start{link}", site.harness.base)).await;
    let idp = browser.get(location(&start).as_str()).await;
    site.harness.clock.advance_ms(61_000);
    let done = browser.get(location(&idp).as_str()).await;
    assert_eq!(location(&done).to_string(), site.login_error("link_expired"));

    assert_eq!(site.external(&mut browser, "google", "ranout-google", &link).await, site.login_error("link_expired"));
    assert!(session_of(&mut browser).await.is_none());
}

#[tokio::test]
async fn acting_on_an_offer_the_browser_no_longer_holds_never_touches_the_newer_one() {
    let site = site().await;
    site.sign_in_by_email("tab1@example.test").await;
    site.sign_in_by_email("tab2@example.test").await;
    let mut browser = site.harness.browser();
    site.external_profile("tab1@example.test");
    assert_eq!(site.external(&mut browser, "google", "tab1-google", "").await, site.login_page());
    let first = offer_id(&mut browser).await;
    site.external_profile("tab2@example.test");
    assert_eq!(site.external(&mut browser, "google", "tab2-google", "").await, site.login_page());
    let second = offer_id(&mut browser).await;
    assert_ne!(first, second);
    let (sent, accounts) = (site.outbox.count(), site.accounts().await);

    let stale = json!({ "id": first }).to_string();
    assert_eq!(browser.post("/v1/login-link/email", &stale).await.status(), 404);
    assert!(matches!(progress(browser.post("/v1/login-link/new-account", &stale).await).await, LoginProgress::Expired));
    assert_eq!(site.external(&mut browser, "google", "tab1-google", &format!("?link={first}")).await, site.login_error("link_expired"));
    assert_eq!((site.outbox.count(), site.accounts().await), (sent, accounts));

    let fresh = json!({ "id": second }).to_string();
    assert_eq!(browser.post("/v1/login-link/email", &fresh).await.status(), 200);
    assert_eq!(site.outbox.last().to, "tab2@example.test");
}

#[tokio::test]
async fn a_mail_requested_from_the_app_ends_when_the_app_stops_waiting() {
    let site = site().await;
    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-late-012345").await;
    site.harness.clock.advance_ms(590_000);
    let requested = system.post("/v1/email-login", &app_request("late-app@example.test", &id)).await;
    assert_eq!(requested.status(), 200);
    assert_eq!(requested.json::<serde_json::Value>().await.unwrap(), json!({ "expiresAt": START_SECS + 600 }));
    let mail = site.outbox.last();
    site.harness.clock.advance_ms(10_000);
    assert!(matches!(site.enter_code(&mut system, &mail.code).await, LoginProgress::Expired));
    assert!(matches!(site.open_link(&mut system, &mail).await, LoginProgress::Expired));
}

#[tokio::test]
async fn a_link_offer_made_for_the_app_ends_when_the_app_stops_waiting() {
    let site = site().await;
    site.external_profile("app-offer@example.test");
    site.harness.login("google", "app-offer-google").await;

    let mut system = site.harness.browser();
    let id = start_app_email(&site, &mut system, "app-state-offer-01234").await;
    assert_eq!(system.post("/v1/email-login", &app_request("app-offer@example.test", &id)).await.status(), 200);
    let mail = site.outbox.last();
    site.harness.clock.advance_ms(400_000);
    assert!(matches!(site.open_link(&mut system, &mail).await, LoginProgress::ChooseLink));
    site.harness.clock.advance_ms(199_000);
    assert!(offer_of(&mut system).await.is_some());
    site.harness.clock.advance_ms(1_000);
    assert!(offer_of(&mut system).await.is_none());

    site.sign_in_by_email("app-external@example.test").await;
    site.external_profile("app-external@example.test");
    let mut system = site.harness.browser();
    let start = format!("{}/v1/app-login/start?provider=naver&port=41234&state=app-state-external-01&challenge={}", site.harness.base, s256(VERIFIER));
    let authorize = location(&system.get(&start).await);
    site.harness.idp.set_subject("app-external-naver");
    let callback = location(&system.get(authorize.as_str()).await);
    site.harness.clock.advance_ms(300_000);
    assert_eq!(location(&system.get(callback.as_str()).await).to_string(), site.login_page());
    let requested = choose(&mut system, "/v1/login-link/email").await;
    assert_eq!(requested.json::<serde_json::Value>().await.unwrap(), json!({ "expiresAt": site.harness.now_ms() / 1000 + 300 }));
    site.harness.clock.advance_ms(300_000);
    assert!(offer_of(&mut system).await.is_none());
}
