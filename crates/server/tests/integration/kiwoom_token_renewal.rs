use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, KstTime};
use futures::future::BoxFuture;
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::config::Secret;
use server::instance::InstanceLock;
use server::kiwoom::api::StockList;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::link::{Link, LinkState};
use server::kiwoom::rest::{KiwoomError, KiwoomRest, MergeScope, Priority};
use server::kiwoom::token_file::TokenFile;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};

const DAY_SECS: i64 = 24 * 60 * 60;
const ISSUE_INTERVAL_SECS: i64 = 10 * 60;
const SAME_TOKEN_ABOVE_SECS: i64 = 5 * 60;
const MAINTENANCE_PAGE: &str = "<html>MAINTENANCE</html>";

fn at(day: u8, hour: u32, minute: u32) -> KstTime {
    kst(KstDate::new(2026, 11, day).unwrap(), hour, minute, 0)
}

fn dt(time: KstTime) -> String {
    let secs = time.kst_time_of_day().secs();
    format!("{}{:02}{:02}{:02}", time.kst_date().yyyymmdd(), secs / 3600, secs / 60 % 60, secs % 60)
}

fn in_market_hours(time: KstTime) -> bool {
    (8 * 3600..20 * 3600).contains(&time.kst_time_of_day().secs())
}

#[derive(Clone)]
struct IssuedToken {
    value: String,
    expires: KstTime,
    revoked: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Fault {
    Unreachable,
    AnswerLost,
    Maintenance,
}

struct Outage {
    api: &'static str,
    fault: Fault,
    from: KstTime,
    until: KstTime,
}

struct Sent {
    api: String,
    token: Option<String>,
    at: KstTime,
}

struct Kiwoom {
    clock: Clock,
    outages: Vec<Outage>,
    tokens: Mutex<Vec<IssuedToken>>,
    sent: Mutex<Vec<Sent>>,
}

impl Kiwoom {
    fn issue(&self, now: KstTime) -> Value {
        let mut tokens = self.tokens.lock().unwrap();
        let kept = tokens.iter().find(|token| !token.revoked && token.expires.unix() - now.unix() > SAME_TOKEN_ABOVE_SECS).cloned();
        let token = kept.unwrap_or_else(|| {
            let token = IssuedToken { value: format!("FAKE-TOKEN-{}", tokens.len() + 1), expires: now.plus_secs(DAY_SECS), revoked: false };
            tokens.push(token.clone());
            token
        });
        json!({"return_code": 0, "return_msg": "정상", "token": token.value, "expires_dt": dt(token.expires)})
    }

    fn revoke(&self, value: &str) -> Value {
        self.tokens.lock().unwrap().iter_mut().filter(|token| token.value == value).for_each(|token| token.revoked = true);
        json!({"return_code": 0, "return_msg": "정상"})
    }

    fn accepts(&self, value: &str, now: KstTime) -> bool {
        self.tokens.lock().unwrap().iter().any(|token| token.value == value && !token.revoked && now < token.expires)
    }

    fn times_of(&self, api: &str) -> Vec<KstTime> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.api == api).map(|sent| sent.at).collect()
    }

    fn market_tokens_between(&self, from: KstTime, until: KstTime) -> Vec<String> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.at >= from && sent.at < until).filter_map(|sent| sent.token.clone()).collect()
    }
}

struct Wire(Arc<Kiwoom>);

impl Transport for Wire {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let now = self.0.clock.now();
        let api = req.api_id.as_str();
        let body: Value = serde_json::from_str(req.body.expose()).unwrap();
        let token = req.token.as_ref().map(|token| token.expose().clone());
        self.0.sent.lock().unwrap().push(Sent { api: api.to_owned(), token: token.clone(), at: now });
        let fault = self.0.outages.iter().find(|outage| outage.api == api && outage.from <= now && now < outage.until).map(|outage| outage.fault);
        let answer = |body: String| Ok(HttpResponse { status: 200, next_key: None, body });
        let reply = match (fault, api) {
            (Some(Fault::Unreachable), _) => Err(TransportError::refused()),
            (Some(Fault::Maintenance), _) => answer(MAINTENANCE_PAGE.to_owned()),
            (_, "au10001") => answer(self.0.issue(now).to_string()),
            (_, "au10002") => answer(self.0.revoke(body["token"].as_str().unwrap()).to_string()),
            _ if token.is_some_and(|token| self.0.accepts(&token, now)) => answer(json!({"return_code": 0, "return_msg": "정상", "list": []}).to_string()),
            _ => answer(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}).to_string()),
        };
        let reply = if fault == Some(Fault::AnswerLost) { Err(TransportError::refused()) } else { reply };
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            reply
        })
    }
}

struct Desk {
    clock: Clock,
    kiwoom: Arc<Kiwoom>,
    rest: KiwoomRest,
    link: Link,
    _lock: InstanceLock,
    _folder: tempfile::TempDir,
}

impl Desk {
    async fn connected_at(start: KstTime, outages: Vec<Outage>) -> Desk {
        let folder = tempfile::tempdir().unwrap();
        let lock = InstanceLock::acquire(&folder.path().join("server.lock")).unwrap();
        let file = TokenFile::new(folder.path().join("state/vallythevally/token.json"), &lock);
        let clock = Clock::fake(start);
        let kiwoom = Arc::new(Kiwoom { clock: clock.clone(), outages, tokens: Mutex::default(), sent: Mutex::default() });
        let auth = KiwoomAuth::new(Secret::new("FAKE-APPKEY-renewal".into()), Secret::new("FAKE-SECRET-renewal".into()), Some(file));
        let rest = KiwoomRest::new(Arc::new(Wire(kiwoom.clone())), auth, clock.clone());
        let link = Link::account_only(rest.clone(), clock.clone());
        assert_eq!(link.connect(false).await, LinkState::Connected);
        Desk { clock, kiwoom, rest, link, _lock: lock, _folder: folder }
    }

    async fn query(&self) -> Result<(), KiwoomError> {
        self.rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.map(drop)
    }

    async fn query_every_minute_until(&self, end: KstTime) -> Vec<(KstTime, KiwoomError)> {
        let mut failures = Vec::new();
        while self.clock.now() < end {
            let asked_at = self.clock.now();
            if let Err(error) = self.query().await {
                failures.push((asked_at, error));
            }
            self.clock.sleep_until(asked_at.plus_secs(60).min(end)).await;
        }
        failures
    }

    fn expires_at(&self) -> Option<KstTime> {
        self.rest.auth().token_expires_at()
    }
}

#[tokio::test(start_paused = true)]
async fn the_evening_renewal_gives_a_full_day_so_no_token_ends_or_is_issued_in_market_hours() {
    let desk = Desk::connected_at(at(9, 10, 0), Vec::new()).await;
    let mut failures = desk.query_every_minute_until(at(9, 20, 6)).await;
    let renewed_until = desk.expires_at().unwrap();
    let evening_issue = *desk.kiwoom.times_of("au10001").last().unwrap();
    assert_eq!(renewed_until.unix() - evening_issue.unix(), DAY_SECS, "20:05 발급 {evening_issue}의 만료 {renewed_until}");
    assert!(evening_issue >= at(9, 20, 5), "{evening_issue}");

    failures.extend(desk.query_every_minute_until(at(12, 7, 0)).await);
    let first_day_end = at(9, 20, 5);
    let issued: Vec<KstTime> = desk.kiwoom.times_of("au10001").into_iter().filter(|time| *time >= first_day_end && in_market_hours(*time)).collect();
    let expired: Vec<KstTime> = desk.kiwoom.tokens.lock().unwrap().iter().filter(|token| !token.revoked && in_market_hours(token.expires)).map(|token| token.expires).collect();
    assert_eq!((issued, expired), (Vec::new(), Vec::new()), "장중 발급과 장중 만료");
    assert_eq!(failures, Vec::new());
    assert_eq!(desk.link.state(), LinkState::Connected);
}

fn gaps(times: &[KstTime]) -> Vec<i64> {
    times.windows(2).map(|pair| pair[1].unix() - pair[0].unix()).collect()
}

async fn assert_renewed_and_healthy(desk: &Desk, seed: &str) {
    let expires = desk.expires_at().expect("새 토큰");
    let last_issue = *desk.kiwoom.times_of("au10001").last().unwrap();
    assert_eq!(expires.unix() - last_issue.unix(), DAY_SECS);
    assert!(gaps(&desk.kiwoom.times_of("au10001")).iter().all(|gap| *gap >= ISSUE_INTERVAL_SECS));
    desk.query().await.unwrap();
    let used = desk.kiwoom.market_tokens_between(last_issue.plus_secs(1), desk.clock.now().plus_secs(1));
    assert!(!used.is_empty() && used.iter().all(|token| token != seed), "{used:?}");
    assert_eq!(desk.link.state(), LinkState::Connected);
}

#[tokio::test(start_paused = true)]
async fn a_revoke_whose_answer_is_lost_still_stops_the_old_token_and_issues_a_new_one() {
    let outage = Outage { api: "au10002", fault: Fault::AnswerLost, from: at(9, 20, 5), until: at(9, 20, 6) };
    let desk = Desk::connected_at(at(9, 10, 0), vec![outage]).await;
    let failures = desk.query_every_minute_until(at(9, 21, 0)).await;
    assert_eq!(failures, Vec::new());
    assert_eq!((desk.kiwoom.times_of("au10002").len(), desk.kiwoom.times_of("au10001").len()), (1, 2));
    assert_renewed_and_healthy(&desk, "FAKE-TOKEN-1").await;
}

#[tokio::test(start_paused = true)]
async fn a_revoke_that_never_reached_kiwoom_is_noticed_by_the_unmoved_expiry_and_renewed_after_the_issue_interval() {
    let outage = Outage { api: "au10002", fault: Fault::Unreachable, from: at(9, 20, 5), until: at(9, 20, 6) };
    let desk = Desk::connected_at(at(9, 10, 0), vec![outage]).await;
    let failures = desk.query_every_minute_until(at(9, 21, 0)).await;
    assert_eq!(failures, Vec::new());
    assert_eq!((desk.kiwoom.times_of("au10002").len(), desk.kiwoom.times_of("au10001").len()), (2, 3));
    assert_renewed_and_healthy(&desk, "FAKE-TOKEN-1").await;
}

#[tokio::test(start_paused = true)]
async fn an_issue_that_fails_after_the_revoke_is_retried_alone_and_the_old_token_is_never_sent_again() {
    let outage = Outage { api: "au10001", fault: Fault::Maintenance, from: at(9, 20, 5), until: at(9, 20, 12) };
    let desk = Desk::connected_at(at(9, 10, 0), vec![outage]).await;
    let failures = desk.query_every_minute_until(at(9, 21, 0)).await;
    let revoked_at = desk.kiwoom.times_of("au10002");
    assert_eq!(revoked_at.len(), 1, "다시 폐기하지 않는다: {revoked_at:?}");
    assert_eq!(desk.kiwoom.times_of("au10001").len(), 3, "{:?}", desk.kiwoom.times_of("au10001"));
    let after_revoke = desk.kiwoom.market_tokens_between(revoked_at[0].plus_secs(1), at(9, 21, 0));
    assert!(after_revoke.iter().all(|token| token != "FAKE-TOKEN-1"), "{after_revoke:?}");
    assert!(!failures.is_empty() && failures.iter().all(|(asked_at, _)| *asked_at >= at(9, 20, 5) && *asked_at < at(9, 20, 17)), "{failures:?}");
    assert_renewed_and_healthy(&desk, "FAKE-TOKEN-1").await;
}
