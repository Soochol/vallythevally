use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;
use tokio::time::Instant;

use super::testing::*;
use super::*;
use super::auth::*;
use super::queue::*;
use super::super::api::TradingApiId;

const SEND_SPACING: Duration = Duration::from_millis(260);
use crate::kiwoom::api::ApiId;
use crate::kiwoom::error::{CONFIRM_WINDOW, CodeKey};
use market_time::kst;
use crate::kiwoom::api::StockList;
use domain::KstDate;

fn rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    KiwoomRest::new(Arc::new(fake.clone()), auth, clock)
}

type Guards = (tempfile::TempDir, crate::instance::InstanceLock);

fn rest_with_saved_token(fake: &Arc<FakeTransport>) -> (KiwoomRest, Guards) {
    use crate::kiwoom::token_file::{Saved, SavedToken, credential_id, testing::temp_token_file};
    let start = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0);
    let (dir, lock, file) = temp_token_file();
    let an_hour_ago = start.unix() - 3600;
    let token = SavedToken { value: "tok-0".into(), expires_dt: "20991231000000".into(), issued_at: an_hour_ago };
    file.save(&Saved { credential: Some(credential_id("k")), token: Some(token), last_request_at: an_hour_ago, ..Saved::default() }).unwrap();
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file));
    (KiwoomRest::new(Arc::new(fake.clone()), auth, Clock::fake(start)), (dir, lock))
}

fn invalid_token() -> Result<HttpResponse, TransportError> {
    ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}), None)
}

fn list_ok() -> Result<HttpResponse, TransportError> {
    ok(json!({"list": [], "return_code": 0, "return_msg": "정상"}), None)
}

/// 요청 본문이 서로 다르도록 mrkt_tp 대신 연속조회 키를 바꿔 쓴다.
fn cont(i: usize) -> ContKey {
    ContKey::new(format!("k{i}"))
}

async fn call_k(rest: &KiwoomRest, i: usize, p: Priority) -> Result<Page<crate::kiwoom::wire::StockListResponse>, KiwoomError> {
    rest.call(&StockList::EXCHANGE, Some(&cont(i)), p, MergeScope::default()).await
}

fn verdict(e: Option<KiwoomError>) -> Option<(Category, Option<CodeKey>)> {
    e.and_then(|e| e.failure().map(|f| (f.category(), f.detail())))
}

fn category(e: Option<KiwoomError>) -> Option<Category> {
    verdict(e).map(|(c, _)| c)
}

fn token_counter() -> impl Fn(&Sent) -> Option<Result<HttpResponse, TransportError>> {
    let n = AtomicUsize::new(0);
    move |s: &Sent| (s.api_id == ApiId::Au10001).then(|| token(n.fetch_add(1, Ordering::SeqCst) + 1))
}

fn assert_at_most_per_second(sent: &[Sent], limit: usize) {
    for (i, a) in sent.iter().enumerate() {
        let in_window = sent[i..].iter().take_while(|b| b.at.duration_since(a.at) <= Duration::from_secs(1)).count();
        assert!(in_window <= limit, "{}번째 전송부터 1초 안에 {in_window}번", i);
    }
}

#[tokio::test(start_paused = true)]
async fn the_window_holds_across_token_retries_and_continuations() {
    let tokens = token_counter();
    let (k3_failures, k5_failures) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let fake = Arc::new(FakeTransport::new(Duration::from_millis(30), move |s| {
        if let Some(t) = tokens(s) {
            return t;
        }
        if s.cont.as_deref() == Some("k3") && k3_failures.fetch_add(1, Ordering::SeqCst) < 1 {
            return status(500, json!({}));
        }
        if s.cont.as_deref() == Some("k5") && k5_failures.fetch_add(1, Ordering::SeqCst) < 1 {
            return status(429, json!({"return_code": 5, "return_msg": "초과[1700:유량=5]"}));
        }
        list_ok()
    }));
    let rest = rest(&fake);
    let calls = (0..12).map(|i| {
        let rest = rest.clone();
        async move { call_k(&rest, i, Priority::Screen).await.map(|_| ()) }
    });
    let results = futures::future::join_all(calls).await;
    assert!(results.iter().all(Result::is_ok), "{results:?}");
    let sent = fake.sent();
    assert_eq!(sent[0].api_id, ApiId::Au10001, "토큰 발급이 먼저 나간다");
    assert_eq!(sent.len(), 1 + 12 + 1 + 1);
    assert_at_most_per_second(&fake.market_sent(), 5);
}

fn basic_info_ok() -> Result<HttpResponse, TransportError> {
    let mut body: serde_json::Value = serde_json::from_str(include_str!("../../../../server/tests/fixtures/kiwoom/ka10001_005930_AL.json")).unwrap();
    body["return_code"] = 0.into();
    body["return_msg"] = "정상".into();
    ok(body, None)
}

fn two_tr_transport(latency: Duration) -> Arc<FakeTransport> {
    let tokens = token_counter();
    Arc::new(FakeTransport::new(latency, move |s| {
        tokens(s).unwrap_or_else(|| if s.api_id == ApiId::Ka10001 { basic_info_ok() } else { list_ok() })
    }))
}

fn rest_in(fake: &Arc<FakeTransport>, environment: KiwoomEnvironment) -> KiwoomRest {
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    KiwoomRest::for_environment(Arc::new(fake.clone()), auth, clock, environment)
}

async fn basic_info(rest: &KiwoomRest, p: Priority) -> Result<(), KiwoomError> {
    let samsung = domain::StockCode::parse("005930").unwrap();
    rest.call(&crate::kiwoom::api::StockBasicInfo::new(samsung), None, p, MergeScope::default()).await.map(drop)
}

fn sent_order(fake: &FakeTransport) -> Vec<String> {
    fake.market_sent().iter().map(|s| s.cont.clone().unwrap_or_else(|| s.api_id.as_str().to_owned())).collect()
}

#[tokio::test(start_paused = true)]
async fn mock_queue_spaces_the_same_tr_by_one_second() {
    let fake = two_tr_transport(Duration::from_millis(10));
    let rest = rest_in(&fake, KiwoomEnvironment::Mock);
    rest.issue_token().await.unwrap();
    let calls = (0..3).map(|i| call_k(&rest, i, Priority::Screen));
    for r in futures::future::join_all(calls).await {
        r.unwrap();
    }
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 3);
    for w in sent.windows(2) {
        assert!(w[1].at.duration_since(w[0].at) >= SEND_WINDOW + WINDOW_MARGIN, "{:?}", w[1].at.duration_since(w[0].at));
    }
}

#[tokio::test(start_paused = true)]
async fn mock_queue_sends_other_trs_while_one_waits() {
    let fake = two_tr_transport(Duration::from_millis(10));
    let rest = rest_in(&fake, KiwoomEnvironment::Mock);
    rest.issue_token().await.unwrap();
    let (a, b, c, d) = tokio::join!(call_k(&rest, 0, Priority::Screen), call_k(&rest, 1, Priority::Screen), basic_info(&rest, Priority::Screen), async {
        let samsung = domain::StockCode::parse("005930").unwrap();
        rest.call(&crate::kiwoom::api::StockBasicInfo::new(samsung), Some(&cont(9)), Priority::Screen, MergeScope::default()).await.map(drop)
    });
    a.unwrap();
    b.unwrap();
    c.unwrap();
    d.unwrap();
    let sent = fake.market_sent();
    let kinds: Vec<_> = sent.iter().map(|s| s.api_id).collect();
    assert_eq!(kinds, [ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10099, ApiId::Ka10001].map(Endpoint::from));
    assert_eq!(sent[1].at, sent[0].at, "기다리는 TR 뒤의 다른 TR은 기다리지 않고 먼저 나간다");
    assert_eq!(sent[2].at.duration_since(sent[0].at), Duration::from_millis(1050));
    assert_eq!(sent[3].at.duration_since(sent[1].at), Duration::from_millis(1050));
}

#[tokio::test(start_paused = true)]
async fn mock_queue_keeps_order_priority() {
    let fake = two_tr_transport(Duration::from_millis(10));
    let rest = rest_in(&fake, KiwoomEnvironment::Mock);
    rest.issue_token().await.unwrap();
    let handles: Vec<_> = [(1, Priority::Background), (0, Priority::Order), (2, Priority::Order)]
        .into_iter()
        .map(|(i, p)| {
            let rest = rest.clone();
            tokio::spawn(async move { call_k(&rest, i, p).await.map(drop) })
        })
        .chain(std::iter::once({
            let rest = rest.clone();
            tokio::spawn(async move { basic_info(&rest, Priority::Screen).await })
        }))
        .collect();
    for h in handles {
        h.await.unwrap().unwrap();
    }
    let sent = fake.market_sent();
    assert_eq!(sent_order(&fake), ["k0", "ka10001", "k2", "k1"]);
    assert_eq!(sent[2].at.duration_since(sent[0].at), Duration::from_millis(1050));
    assert_eq!(sent[3].at.duration_since(sent[2].at), Duration::from_millis(1050));
}

#[tokio::test(start_paused = true)]
async fn the_spacing_knob_queue_spaces_every_send_by_that_interval() {
    let fake = two_tr_transport(Duration::from_millis(10));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = KiwoomRest::with_send_spacing(Arc::new(fake.clone()), auth, clock, SEND_SPACING);
    rest.issue_token().await.unwrap();
    let (a, b, c) = tokio::join!(call_k(&rest, 0, Priority::Screen), basic_info(&rest, Priority::Screen), call_k(&rest, 1, Priority::Screen));
    a.unwrap();
    b.unwrap();
    c.unwrap();
    let sent = fake.sent();
    for w in sent.windows(2) {
        assert_eq!(w[1].at.duration_since(w[0].at), SEND_SPACING, "손잡이 대기열은 토큰 발급과 TR이 달라도 모든 전송 사이를 그 간격으로 띄운다");
    }
}

#[tokio::test(start_paused = true)]
async fn the_spacing_knob_mock_queue_keeps_the_same_tr_second() {
    let fake = two_tr_transport(Duration::from_millis(10));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = KiwoomRest::build(Arc::new(fake.clone()), auth, clock, SEND_SPACING, KiwoomEnvironment::Mock);
    rest.issue_token().await.unwrap();
    let (a, b, c) = tokio::join!(call_k(&rest, 0, Priority::Screen), call_k(&rest, 1, Priority::Screen), basic_info(&rest, Priority::Screen));
    a.unwrap();
    b.unwrap();
    c.unwrap();
    let sent = fake.market_sent();
    let kinds: Vec<_> = sent.iter().map(|s| s.api_id).collect();
    assert_eq!(kinds, [ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10099].map(Endpoint::from));
    assert_eq!(sent[1].at.duration_since(sent[0].at), SEND_SPACING);
    assert!(sent[2].at.duration_since(sent[0].at) >= Duration::from_secs(1));
}

#[tokio::test(start_paused = true)]
async fn screen_goes_before_background() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::from_millis(10), move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let mut handles = Vec::new();
    for (i, p) in [(0, Priority::Background), (1, Priority::Background), (2, Priority::Background), (3, Priority::Screen), (4, Priority::Recovery)] {
        let rest = rest.clone();
        handles.push(tokio::spawn(async move { call_k(&rest, i, p).await.map(|_| ()) }));
    }
    for h in handles {
        h.await.unwrap().unwrap();
    }
    let order: Vec<_> = fake.market_sent().iter().map(|s| s.cont.clone().unwrap()).collect();
    assert_eq!(order, ["k3", "k4", "k0", "k1", "k2"]);
}

#[tokio::test(start_paused = true)]
async fn identical_requests_share_one_send_and_raise_priority() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::from_millis(200), move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let bg = rest.clone();
    let slow = tokio::spawn(async move { call_k(&bg, 9, Priority::Background).await.map(|_| ()) });
    let other = rest.clone();
    let other = tokio::spawn(async move { call_k(&other, 1, Priority::Background).await.map(|_| ()) });
    tokio::task::yield_now().await;
    let (a, b) = tokio::join!(
        call_k(&rest, 9, Priority::Screen),
        call_k(&rest, 9, Priority::Screen)
    );
    assert!(a.is_ok() && b.is_ok());
    slow.await.unwrap().unwrap();
    other.await.unwrap().unwrap();
    let sent = fake.market_sent();
    assert_eq!(sent.iter().filter(|s| s.cont.as_deref() == Some("k9")).count(), 1);
    assert_eq!(sent.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_tr_fails_after_three_and_closes_the_shared_gate_without_pausing_other_trs() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        if let Some(t) = tokens(s) {
            return t;
        }
        if s.cont.as_deref() == Some("k0") {
            return rate_limited();
        }
        list_ok()
    }));
    let rest = rest(&fake);
    let (a, other) = tokio::join!(call_k(&rest, 0, Priority::Screen), tr_call(&rest, ApiId::Ka10001, "other", Priority::Screen));
    assert_eq!(category(a.err()), Some(Category::RateLimit));
    other.unwrap();
    let k0: Vec<_> = fake.market_sent().into_iter().filter(|s| s.cont.as_deref() == Some("k0")).collect();
    assert_eq!(k0.len(), 3);
    assert_eq!(at_ms(&k0, k0[0].at), [0, 1050, 2100], "429 뒤 그 TR의 창이 비는 시각에 같은 요청을 다시 보낸다");
    let ka10001 = fake.market_sent().into_iter().find(|s| s.api_id == ApiId::Ka10001).unwrap();
    assert_eq!(ka10001.at, k0[0].at, "다른 TR은 429를 받은 TR을 기다리지 않는다");
    assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { .. })), "세 번째 429 뒤 공유 관문이 닫힌다");
}

#[tokio::test(start_paused = true)]
async fn the_third_rate_limit_closes_the_gate_for_thirty_seconds() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        if let Some(t) = tokens(s) {
            return t;
        }
        if s.body.contains("\"0\"") {
            return rate_limited();
        }
        list_ok()
    }));
    let rest = rest(&fake);
    let scope = MergeScope::default();
    assert_eq!(category(rest.call(&StockList::EXCHANGE, None, Priority::Screen, scope).await.err()), Some(Category::RateLimit));
    assert!(matches!(rest.call(&StockList::KOSDAQ, None, Priority::Screen, scope).await, Err(KiwoomError::Gated { .. })));
    assert_eq!(fake.market_sent().len(), 3, "세 번째 429 뒤 다른 요청은 관문에서 기다린다");
    tokio::time::sleep(GATE_WAIT).await;
    rest.call(&StockList::KOSDAQ, None, Priority::Screen, scope).await.unwrap();
    let sent = fake.market_sent();
    assert!(sent[3].at.duration_since(sent[2].at) >= GATE_WAIT);
}

#[tokio::test(start_paused = true)]
async fn invalid_token_stops_the_key_without_reissuing_and_only_a_user_connect_issues_a_new_token() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::from_millis(50), move |s| {
        tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { invalid_token() } else { list_ok() })
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let invalid = Some((Category::TokenInvalid, Some(CodeKey::Rest(8005))));
    let (a, b, c) = tokio::join!(
        call_k(&rest, 0, Priority::Screen),
        call_k(&rest, 1, Priority::Screen),
        call_k(&rest, 2, Priority::Background)
    );
    assert_eq!([verdict(a.err()), verdict(b.err()), verdict(c.err())], [invalid, invalid, invalid]);
    assert_eq!(verdict(rest.halted()), invalid);
    assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 0, "토큰 무효 응답은 스스로 다시 발급하지 않는다");
    tokio::time::sleep(Duration::from_secs(24 * 3600)).await;
    assert_eq!(verdict(call_k(&rest, 3, Priority::Screen).await.err()), invalid);
    assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 0, "시계가 흘러도 발급은 0회다");

    rest.auth().release_acknowledged();
    rest.issue_token().await.unwrap();
    assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 1, "사용자가 다시 연결한 뒤에만 발급한다");
    call_k(&rest, 4, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().last().unwrap().token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn invalid_token_halts_everything_after_one_send() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(invalid_token)));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let r = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await;
    let invalid = Some((Category::TokenInvalid, Some(CodeKey::Rest(8005))));
    assert_eq!(verdict(r.err()), invalid);
    assert_eq!(fake.market_sent().len(), 1, "다시 보내지 않는다");
    assert_eq!(fake.sent().len(), 1);
    assert_eq!(verdict(rest.halted()), invalid);
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(verdict(call_k(&rest, 1, Priority::Screen).await.err()), invalid);
    assert_eq!(fake.sent().len(), 1, "멈춘 뒤에는 10분이 지나도 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_blocked_daily_reissue_does_not_fail_requests_that_have_a_valid_token() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    tokio::time::sleep(Duration::from_secs(60)).await;
    let (issue, page) = tokio::join!(rest.issue_token(), call_k(&rest, 0, Priority::Screen));
    assert!(matches!(issue, Err(KiwoomError::Gated { cause: GateCause::IssueInterval, .. })), "{issue:?}");
    assert!(page.is_ok(), "{page:?}");
    assert_eq!(fake.market_sent()[0].token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn no_reissue_within_ten_minutes_of_the_last_issue_request() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = rest(&fake);
    let first_issue = rest.inner.clock.now();
    let until = first_issue.plus_secs(MIN_ISSUE_INTERVAL_SECS);
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    rest.auth().invalidate(TokenGen(1)).unwrap();
    assert_eq!(call_k(&rest, 1, Priority::Screen).await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
    assert_eq!(rest.blocked(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
    assert_eq!(call_k(&rest, 2, Priority::Screen).await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
    assert_eq!(rest.issue_token().await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
    assert_eq!(fake.sent().len(), 2, "발급 한 번, 조회 한 번");

    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(rest.blocked(), None);
    call_k(&rest, 3, Priority::Screen).await.unwrap();
    let issues: Vec<_> = fake.sent().into_iter().filter(|s| s.api_id == ApiId::Au10001).collect();
    assert_eq!(issues.len(), 2);
    assert!(issues[1].at.duration_since(issues[0].at) >= Duration::from_secs(600));
}

#[tokio::test(start_paused = true)]
async fn app_key_rejection_halts_everything() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| ok(json!({"return_code": 3, "return_msg": "인증 실패[8030:투자구분]"}), None))
    }));
    let rest = rest(&fake);
    let rejected = Some((Category::AuthBlocked, Some(CodeKey::Rest(8030))));
    assert_eq!(verdict(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), rejected);
    assert_eq!(verdict(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), rejected);
    assert_eq!(verdict(rest.issue_token().await.err()), rejected);
    assert_eq!(fake.sent().len(), 2, "멈춘 뒤에는 아무것도 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn designated_terminal_rejection_halts_even_on_a_non_200_status() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| status(503, json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기]"})))
    }));
    let rest = rest(&fake);
    let halted = Some((Category::AuthBlocked, Some(CodeKey::Rest(8050))));
    assert_eq!(verdict(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), halted);
    assert_eq!(verdict(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), halted);
    assert_eq!(verdict(rest.issue_token().await.err()), halted);
    assert_eq!(fake.sent().len(), 2, "토큰 한 번, 조회 한 번. 재시도도 재발급도 없다");
}

#[tokio::test(start_paused = true)]
async fn bad_requests_are_not_retried() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| match s.cont.as_deref() {
            Some("k0") => ok(json!({"return_code": 2, "return_msg": "입력 값 오류입니다[1511:필수]"}), None),
            Some("k1") => ok(json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1634]"}), None),
            _ => ok(json!({"return_code": 1, "return_msg": "알 수 없음"}), None),
        })
    }));
    let rest = rest(&fake);
    let expected = [
        (Category::InvalidRequest, Some(CodeKey::Rest(1511))),
        (Category::BatchLimit, Some(CodeKey::Rest(1634))),
        (Category::Unknown, None),
    ];
    for (i, want) in expected.into_iter().enumerate() {
        assert_eq!(verdict(call_k(&rest, i, Priority::Screen).await.err()), Some(want), "k{i}");
    }
    assert_eq!(fake.market_sent().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn unsupported_failures_stop_their_path_until_cleared() {
    for (name, reply) in [("미지원 API", json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"}))] {
        let tokens = token_counter();
        let fail = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let fail_clone = fail.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| match s.api_id.market().unwrap() {
                ApiId::Ka10099 if fail_clone.load(Ordering::SeqCst) => ok(reply.clone(), None),
                ApiId::Ka10099 => list_ok(),
                _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
            })
        }));
        let rest = rest(&fake);
        let first = call_k(&rest, 0, Priority::Background).await.unwrap_err();
        assert_eq!(first.failure().map(Failure::category), Some(Category::Unsupported), "{name}: {first:?}");
        assert!(first.manual_action_required(), "{name}: {first:?}");
        assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), first.failure().map(Failure::category), "{name}");
        assert_eq!(fake.market_sent().len(), 1, "{name}: 다시 보내지 않고, 다른 요청도 같은 경로로 보내지 않는다");
        assert!(rest.stopped(ApiId::Ka10099).is_some() && rest.halted().is_none(), "{name}: 그 경로만 멈춘다");
        let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
        rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();
        fail.store(false, Ordering::SeqCst);
        rest.clear_stopped_paths();
        assert!(rest.stopped(ApiId::Ka10099).is_none(), "{name}: 멈춤을 비우면 풀린다");
        call_k(&rest, 2, Priority::Screen).await.unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn unknown_market_failures_close_a_per_path_gate_and_recover_on_probe() {
    for (name, reply) in [
        ("상세 없는 비0", json!({"return_code": 1, "return_msg": "알 수 없음"})),
        ("표에 없는 상세", json!({"return_code": 3, "return_msg": "실패[8100:처음 보는 코드]"})),
    ] {
        let tokens = token_counter();
        let remaining_failures = Arc::new(AtomicUsize::new(4));
        let remaining_clone = remaining_failures.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| match s.api_id.market().unwrap() {
                ApiId::Ka10099 if remaining_clone.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() => ok(reply.clone(), None),
                ApiId::Ka10099 => list_ok(),
                _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
            })
        }));
        let rest = rest(&fake);
        let first = call_k(&rest, 0, Priority::Background).await.unwrap_err();
        assert_eq!(category(Some(first.clone())), Some(Category::Unknown), "{name}");
        assert_eq!(gated_for(&rest, &first), Some(30), "{name}: 첫 실패는 30초 경로 관문을 닫는다");
        assert!(!first.manual_action_required(), "{name}: 전역 멈춤 배너를 띄우지 않는다");
        assert!(first.to_string().contains("확인 요청 하나를 보냅니다") && !first.to_string().contains("다시 켤"), "{name}: {first}");
        assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.halted().is_none(), "{name}");
        assert!(rest.gate_until().is_none(), "{name}: 공유 관문은 닫지 않는다");

        let held_while_closed = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
        assert_eq!(held_while_closed.retry_at(), first.retry_at(), "{name}: 닫힌 동안 같은 경로는 보내지 않는다");
        assert_eq!(fake.market_sent().len(), 1, "{name}");

        let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
        rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();

        let mut waits = Vec::new();
        for (step, sleep_secs) in [(2usize, 30u64), (3, 300), (4, 1800)] {
            tokio::time::sleep(Duration::from_secs(sleep_secs)).await;
            let (probe, waiter) = tokio::join!(call_k(&rest, step, Priority::Screen), call_k(&rest, 100 + step, Priority::Screen));
            let err = probe.unwrap_err();
            assert_eq!(category(Some(err.clone())), Some(Category::Unknown), "{name} step={step}");
            waits.push(gated_for(&rest, &err).unwrap());
            assert!(matches!(waiter, Err(KiwoomError::Gated { .. })), "{name}: 확인 요청이 나가는 동안 다른 요청은 보내지 않는다");
        }
        assert_eq!(waits, [300, 1800, 1800], "{name}: 30초 -> 5분 -> 30분 상한");
        assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 4, "{name}: 첫 실패 1회와 확인 요청 3회만 나간다");

        tokio::time::sleep(Duration::from_secs(1800)).await;
        call_k(&rest, 5, Priority::Screen).await.unwrap();
        call_k(&rest, 6, Priority::Screen).await.unwrap();
        assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 6, "{name}: 확인 요청이 성공하면 경로 관문이 열린다");
    }
}

#[tokio::test(start_paused = true)]
async fn observed_1631_retries_with_backoff_and_never_stops_the_path() {
    let tokens = token_counter();
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_clone = calls.clone();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| {
            if calls_clone.fetch_add(1, Ordering::SeqCst) == 0 {
                ok(json!({"return_code": 7, "return_msg": "일시 오류[1631]"}), None)
            } else {
                list_ok()
            }
        })
    }));
    let rest = rest(&fake);
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 2, "1631은 일시 장애로 백오프 재시도해 복구한다");
    assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.halted().is_none());
}

#[tokio::test(start_paused = true)]
async fn the_same_detail_gets_the_same_handling_on_any_http_status() {
    for http in [200, 403, 429, 500] {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| status(http, json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기]"})))
        }));
        let blocked = rest(&fake);
        assert_eq!(category(call_k(&blocked, 0, Priority::Screen).await.err()), Some(Category::AuthBlocked), "8050 HTTP {http}");
        assert_eq!(fake.sent().len(), 2, "8050 HTTP {http}: 발급 한 번, 조회 한 번");

        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { status(http, json!({"return_code": 3, "return_msg": "[8005:Token이 유효하지 않습니다]"})) } else { list_ok() })
        }));
        let (saved, _guards) = rest_with_saved_token(&fake);
        assert_eq!(category(call_k(&saved, 0, Priority::Screen).await.err()), Some(Category::TokenInvalid), "8005 HTTP {http}");
        let ids: Vec<_> = fake.sent().iter().map(|s| s.api_id).collect();
        assert_eq!(ids, [ApiId::Ka10099], "8005 HTTP {http}: 다시 발급도 다시 보내기도 하지 않는다");

        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| status(http, json!({"return_code": 2, "return_msg": "[1511:필수]"})))
        }));
        let fresh = rest(&fake);
        assert_eq!(category(call_k(&fresh, 0, Priority::Background).await.err()), Some(Category::InvalidRequest), "1511 HTTP {http}");
        assert_eq!(fake.market_sent().len(), 1, "1511 HTTP {http}: 다시 보내지 않는다");
    }
}

#[tokio::test(start_paused = true)]
async fn an_issue_failure_that_is_not_transient_stops_issuing_but_not_requests_with_a_valid_token() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 => ok(json!({"return_code": 1, "return_msg": "알 수 없음"}), None),
        _ => list_ok(),
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(rest.issue_token().await.err()), Some(Category::Unknown));
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(rest.issue_token().await.err()), Some(Category::Unknown));
    let ids: Vec<_> = fake.sent().iter().map(|s| s.api_id).collect();
    assert_eq!(ids, [ApiId::Au10001, ApiId::Ka10099], "발급은 한 번만, 쥐고 있는 토큰의 조회는 계속");
}

#[tokio::test(start_paused = true)]
async fn an_ambiguous_issue_failure_waits_ten_minutes_and_stops_after_the_second() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 => ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8003:토큰 조회 실패]"}), None),
        _ => list_ok(),
    }));
    let rest = rest(&fake);
    assert_eq!(category(call_k(&rest, 0, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
    assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { cause: GateCause::IssueInterval, .. })));
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(call_k(&rest, 2, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(call_k(&rest, 3, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
    assert_eq!(category(rest.blocked()), Some(Category::AuthIndeterminate));
    assert_eq!(fake.sent().len(), 2, "발급 두 번, 그 뒤로는 아무것도 보내지 않는다");
    assert!(rest.halted().is_none());
}

#[tokio::test(start_paused = true)]
async fn a_broken_token_response_waits_the_issue_interval_and_stops_issuing_after_the_second() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 => ok(json!({"return_code": 0, "return_msg": "정상"}), None),
        _ => list_ok(),
    }));
    let rest = rest(&fake);
    let first = rest.issue_token().await.unwrap_err();
    assert!(matches!(&first, KiwoomError::Gated { cause: GateCause::Failure(f), .. } if f.category() == Category::Protocol), "{first:?}");
    assert!(rest.stopped(ApiId::Au10001).is_none());
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert!(matches!(call_k(&rest, 0, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::Protocol));
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), Some(Category::Protocol));
    assert_eq!(fake.sent().len(), 2, "발급 두 번, 그 뒤로는 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_broken_token_response_still_stops_issuing_on_the_second_one_during_an_outage() {
    let issues = Arc::new(AtomicUsize::new(0));
    let counter = issues.clone();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) == 0 => maintenance_page(),
        ApiId::Au10001 => ok(json!({"return_code": 0, "return_msg": "정상"}), None),
        _ => list_ok(),
    }));
    let rest = rest(&fake);
    call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(rest.health().phase, HealthPhase::Suspect);
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), Some(Category::Protocol));
    assert!(rest.stopped(ApiId::Au10001).is_none());
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::Protocol));
    assert_eq!(issues.load(Ordering::SeqCst), 3);
}

#[tokio::test(start_paused = true)]
async fn network_errors_retry_by_priority() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
    let rest = rest(&fake);
    assert_eq!(category(call_k(&rest, 0, Priority::Screen).await.err()), Some(Category::Transient));
    let screen: Vec<_> = fake.market_sent();
    assert_eq!(screen.len(), 2);
    assert!(screen[1].at.duration_since(screen[0].at) >= Duration::from_millis(500));
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
    let rest = super::tests::rest(&fake);
    assert_eq!(category(call_k(&rest, 1, Priority::Background).await.err()), Some(Category::Transient));
    let bg: Vec<_> = fake.market_sent().into_iter().filter(|s| s.cont.as_deref() == Some("k1")).collect();
    assert_eq!(bg.len(), 4);
    let gaps: Vec<u64> = bg.windows(2).map(|w| w[1].at.duration_since(w[0].at).as_secs()).collect();
    assert_eq!(gaps, [1, 2, 4]);
}

fn replies(seq: Vec<Result<HttpResponse, TransportError>>) -> impl Fn(&Sent) -> Result<HttpResponse, TransportError> {
    let tokens = token_counter();
    let n = AtomicUsize::new(0);
    move |s| tokens(s).unwrap_or_else(|| seq.get(n.fetch_add(1, Ordering::SeqCst)).cloned().unwrap_or_else(|| status(500, json!({}))))
}

fn rate_limited() -> Result<HttpResponse, TransportError> {
    status(429, json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:유량=5]"}))
}

fn unavailable() -> Result<HttpResponse, TransportError> {
    status(500, json!({}))
}

fn maintenance_page() -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse { status: 200, next_key: None, body: "<!DOCTYPE html><html><body>시스템 점검 중입니다</body></html>".to_owned() })
}

fn indeterminate() -> Result<HttpResponse, TransportError> {
    ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8003:토큰 조회 실패]"}), None)
}

fn gated_for(rest: &KiwoomRest, e: &KiwoomError) -> Option<i64> {
    matches!(e, KiwoomError::Gated { .. }).then(|| e.retry_at().unwrap().unix() - rest.inner.clock.now().unix())
}

#[tokio::test(start_paused = true)]
async fn one_request_sends_at_most_four_times_on_screen_and_six_otherwise() {
    for (priority, budget) in [(Priority::Screen, 4), (Priority::Background, 6)] {
        let seq = vec![rate_limited(), rate_limited(), unavailable(), unavailable(), unavailable(), unavailable(), unavailable(), unavailable()];
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(seq)));
        let (rest, _guards) = rest_with_saved_token(&fake);
        let err = call_k(&rest, 0, priority).await.unwrap_err();
        assert_eq!(fake.market_sent().len(), budget, "{priority:?}: 한도 초과·일시 장애가 번갈아도 총 전송은 예산까지");
        assert!(gated_for(&rest, &err).is_some(), "{priority:?}: {err:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn exhausted_transient_failures_close_a_shared_gate_for_thirty_seconds() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![unavailable(), unavailable(), list_ok(), list_ok()])));
    let rest = rest(&fake);
    let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &err), Some(30));
    assert_eq!(category(Some(err)), Some(Category::Transient));
    let blocked = call_k(&rest, 1, Priority::Background).await.unwrap_err();
    assert_eq!(blocked.retry_at(), rest.gate_until(), "다른 요청도 같은 관문에서 기다린다");
    assert_eq!(fake.market_sent().len(), 2, "관문이 닫힌 동안 보내지 않는다");
    tokio::time::sleep(Duration::from_secs(30)).await;
    call_k(&rest, 1, Priority::Background).await.unwrap();
    call_k(&rest, 2, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 4, "확인 요청이 성공하면 다시 연다");
}

#[tokio::test(start_paused = true)]
async fn three_failed_checks_stretch_the_gate_to_five_minutes() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![])));
    let rest = rest(&fake);
    call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    let mut waits = Vec::new();
    for i in 1..=4 {
        let wait = rest.gate_until().unwrap().unix() - rest.inner.clock.now().unix();
        tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        let (probe, held) = tokio::join!(call_k(&rest, i, Priority::Screen), call_k(&rest, 100 + i, Priority::Screen));
        waits.push(gated_for(&rest, &probe.unwrap_err()).unwrap());
        assert!(matches!(held, Err(KiwoomError::Gated { .. })), "확인 요청이 나가는 동안 다른 요청은 보내지 않는다");
    }
    assert_eq!(waits, [30, 30, 300, 300]);
    assert_eq!(fake.market_sent().len(), 2 + 4, "확인은 한 번에 하나, 다시 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn only_the_check_request_reopens_the_gate() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::from_secs(1), move |s| {
        tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") { unavailable() } else { list_ok() })
    }));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let failing = rest.clone();
    let failing = tokio::spawn(async move { call_k(&failing, 0, Priority::Screen).await });
    tokio::time::sleep(Duration::from_millis(2000)).await;
    call_k(&rest, 1, Priority::Screen).await.unwrap();
    assert!(matches!(failing.await.unwrap(), Err(KiwoomError::Gated { .. })));
    assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Gated { .. })), "관문이 닫힌 뒤 도착한 다른 성공은 관문을 열지 않는다");
    assert_eq!(fake.market_sent().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn an_ambiguous_auth_failure_on_a_market_request_holds_every_request_for_ten_minutes_then_stops() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![indeterminate(), indeterminate()])));
    let rest = rest(&fake);
    let first = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(category(Some(first.clone())), Some(Category::AuthIndeterminate));
    assert_eq!(gated_for(&rest, &first), Some(MIN_ISSUE_INTERVAL_SECS));
    let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
    assert!(matches!(rest.call(&daily, None, Priority::Screen, MergeScope::default()).await, Err(KiwoomError::Gated { .. })), "다른 API도 같은 자격증명이라 기다린다");
    assert_eq!(fake.market_sent().len(), 1);
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    let second = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
    assert!(matches!(&second, KiwoomError::Stopped(f) if f.category() == Category::AuthIndeterminate), "{second:?}");
    assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(_))));
    assert_eq!(fake.market_sent().len(), 2, "10분 뒤 확인 한 번, 그 뒤로는 사람이 다시 켤 때까지 보내지 않는다");
}

fn gate_wait(rest: &KiwoomRest) -> u64 {
    (rest.gate_until().unwrap().unix() - rest.inner.clock.now().unix()) as u64
}

fn bad_gateway() -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse { status: 502, next_key: None, body: "<html><head><title>502 Bad Gateway</title></head><body>Bad Gateway</body></html>".to_owned() })
}

#[tokio::test(start_paused = true)]
async fn a_single_bad_gateway_page_is_sent_again_after_a_short_pause_and_closes_no_gate() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), list_ok(), list_ok()])));
    let rest = rest(&fake);
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[1].at.duration_since(sent[0].at), CONFIRM_DELAY);
    assert!(rest.gate_until().is_none() && rest.gates().shared.is_none() && rest.health().phase == HealthPhase::Up);
    call_k(&rest, 1, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn other_requests_keep_going_while_the_bad_gateway_one_waits_to_be_sent_again() {
    let tokens = token_counter();
    let first = AtomicUsize::new(0);
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") && first.fetch_add(1, Ordering::SeqCst) == 0 { bad_gateway() } else { list_ok() })
    }));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let waiting = rest.clone();
    let waiting = tokio::spawn(async move { call_k(&waiting, 0, Priority::Screen).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    call_k(&rest, 1, Priority::Screen).await.unwrap();
    assert!(!waiting.is_finished() && rest.gate_until().is_none());
    waiting.await.unwrap().unwrap();
    assert_eq!(fake.market_sent().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_bad_gateway_page_twice_in_a_row_closes_the_shared_gate() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), bad_gateway()])));
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &err), Some(30));
    assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance);
    assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { .. })));
    assert_eq!(fake.market_sent().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_second_tr_failing_inside_the_window_closes_the_gate_without_waiting_for_the_retry() {
    let fake = fake_with(Duration::ZERO, |_| bad_gateway());
    let rest = rest(&fake);
    let (first, second) = tokio::join!(tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen), tr_call(&rest, ApiId::Ka10099, "b", Priority::Screen));
    assert!(matches!(first, Err(KiwoomError::Gated { .. })) && matches!(second, Err(KiwoomError::Gated { .. })));
    assert_eq!(fake.market_sent().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_slow_bad_gateway_answer_to_the_retry_still_closes_the_gate() {
    let fake = fake_with(CONFIRM_WINDOW * 2, |_| bad_gateway());
    let rest = rest(&fake);
    let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert!(matches!(err, KiwoomError::Gated { .. }), "{err:?}");
    assert_eq!(fake.market_sent().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_served_answer_between_two_bad_gateway_pages_leaves_the_gate_open() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") { bad_gateway() } else { list_ok() })
    }));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let failing = rest.clone();
    let failing = tokio::spawn(async move { call_k(&failing, 0, Priority::Screen).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    call_k(&rest, 1, Priority::Screen).await.unwrap();
    let err = failing.await.unwrap().unwrap_err();
    assert!(matches!(&err, KiwoomError::Failed(f) if f.category() == Category::UpstreamDown), "{err:?}");
    assert!(rest.gate_until().is_none());
    call_k(&rest, 2, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 4);
}

fn only_the_daily_chart_is_down() -> (Arc<FakeTransport>, Arc<std::sync::atomic::AtomicBool>) {
    let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let switch = down.clone();
    let fake = fake_with(Duration::ZERO, move |s| if s.api_id == ApiId::Ka10081 && switch.load(Ordering::SeqCst) { bad_gateway() } else { list_ok() });
    (fake, down)
}

fn sends_of(fake: &FakeTransport, api: ApiId) -> usize {
    fake.market_sent().iter().filter(|sent| sent.api_id == api).count()
}

#[tokio::test(start_paused = true)]
async fn a_tr_that_alone_keeps_answering_bad_gateway_is_held_at_its_own_gate_while_others_flow() {
    let (fake, _down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    rest.issue_token().await.unwrap();
    for i in 0..20 {
        let failing = rest.clone();
        let failing = tokio::spawn(async move { tr_call(&failing, ApiId::Ka10081, &format!("chart{i}"), Priority::Screen).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        tr_call(&rest, ApiId::Ka10099, &format!("list{i}"), Priority::Screen).await.unwrap();
        failing.await.unwrap().unwrap_err();
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    assert!(sends_of(&fake, ApiId::Ka10081) <= 4, "{}", sends_of(&fake, ApiId::Ka10081));
    assert_eq!(sends_of(&fake, ApiId::Ka10099), 20);
    let gates = rest.gates();
    assert!(gates.shared.is_none(), "{gates:?}");
    assert_eq!(gates.paths.iter().map(|path| (path.api_id, path.stopped)).collect::<Vec<_>>(), [("ka10081", false)]);
}

#[tokio::test(start_paused = true)]
async fn a_tr_that_was_already_down_when_others_answered_gets_its_own_gate_the_next_time() {
    let (fake, _down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let err = tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &err), Some(30), "다른 답이 하나도 없으면 상류 전체로 본다");
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10099, "probe", Priority::Screen).await.unwrap();
    let err = tr_call(&rest, ApiId::Ka10081, "again", Priority::Screen).await.unwrap_err();
    assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::EndpointDown(_), .. }), "{err:?}");
    assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance);
    assert!(rest.gates().shared.is_none());
    tr_call(&rest, ApiId::Ka10099, "flows", Priority::Screen).await.unwrap();
    assert_eq!(sends_of(&fake, ApiId::Ka10081), 4);
}

#[tokio::test(start_paused = true)]
async fn a_single_tr_gate_probes_once_on_the_outage_waits_and_opens_when_the_tr_answers() {
    let (fake, down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    rest.issue_token().await.unwrap();
    let failing = rest.clone();
    let failing = tokio::spawn(async move { tr_call(&failing, ApiId::Ka10081, "first", Priority::Screen).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    tr_call(&rest, ApiId::Ka10099, "between", Priority::Screen).await.unwrap();
    let mut err = failing.await.unwrap().unwrap_err();
    let mut waits = Vec::new();
    for i in 0..5 {
        let wait = gated_for(&rest, &err).unwrap();
        waits.push(wait);
        tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        let before = sends_of(&fake, ApiId::Ka10081);
        err = tr_call(&rest, ApiId::Ka10081, &format!("probe{i}"), Priority::Screen).await.unwrap_err();
        assert_eq!(sends_of(&fake, ApiId::Ka10081), before + 1);
    }
    assert_eq!(waits, [30, 60, 120, 300, 300]);
    down.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(300)).await;
    tr_call(&rest, ApiId::Ka10081, "healed", Priority::Screen).await.unwrap();
    assert!(rest.gates().paths.is_empty() && rest.gates().shared.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_shared_gate_hands_the_probe_to_another_tr_after_one_tr_fails_it() {
    let (fake, _down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
    tr_call(&rest, ApiId::Ka10099, "waited", Priority::Screen).await.unwrap_err();
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    let before = sends_of(&fake, ApiId::Ka10081);
    let yielded = tr_call(&rest, ApiId::Ka10081, "yielded", Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &yielded), Some(30));
    assert_eq!(sends_of(&fake, ApiId::Ka10081), before, "방금 확인에 실패한 TR은 다른 TR에 차례를 넘긴다");
    tr_call(&rest, ApiId::Ka10099, "takes-the-turn", Priority::Screen).await.unwrap();
    let err = tr_call(&rest, ApiId::Ka10081, "after", Priority::Screen).await.unwrap_err();
    assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::EndpointDown(_), .. }), "{err:?}");
    assert!(rest.gates().shared.is_none());
    tr_call(&rest, ApiId::Ka10099, "flows", Priority::Screen).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_tr_that_failed_the_probe_probes_again_when_the_other_tr_does_not_come_back() {
    let (fake, down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
    tr_call(&rest, ApiId::Ka10099, "waited", Priority::Screen).await.unwrap_err();
    down.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest)) + PROBE_YIELD).await;
    tr_call(&rest, ApiId::Ka10081, "alone", Priority::Screen).await.unwrap();
    assert!(rest.gates().shared.is_none());
}

#[tokio::test(start_paused = true)]
async fn two_requests_of_one_tr_failing_together_wait_for_their_confirmations() {
    let (fake, _down) = only_the_daily_chart_is_down();
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    tr_call(&rest, ApiId::Ka10099, "before", Priority::Screen).await.unwrap();
    let failing = rest.clone();
    let failing = tokio::spawn(async move { tokio::join!(tr_call(&failing, ApiId::Ka10081, "a", Priority::Screen), tr_call(&failing, ApiId::Ka10081, "b", Priority::Screen)) });
    tokio::time::sleep(Duration::from_millis(100)).await;
    tr_call(&rest, ApiId::Ka10099, "between", Priority::Screen).await.unwrap();
    let (first, second) = failing.await.unwrap();
    first.unwrap_err();
    second.unwrap_err();
    let gates = rest.gates();
    assert!(gates.shared.is_none(), "{gates:?}");
    assert_eq!(gates.paths.iter().map(|path| path.api_id).collect::<Vec<_>>(), ["ka10081"]);
}

#[tokio::test(start_paused = true)]
async fn a_second_tr_failing_with_nothing_answered_closes_the_shared_gate_even_after_an_earlier_outage() {
    let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let switch = down.clone();
    let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { bad_gateway() } else { list_ok() });
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    tokio::join!(tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen), tr_call(&rest, ApiId::Ka10099, "b", Priority::Screen)).0.unwrap_err();
    down.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10001, "recovered", Priority::Screen).await.unwrap();
    down.store(true, Ordering::SeqCst);
    tokio::time::sleep(CONFIRM_WINDOW * 2).await;
    tr_call(&rest, ApiId::Ka10081, "again", Priority::Screen).await.unwrap_err();
    assert!(rest.gates().shared.is_none());
    tr_call(&rest, ApiId::Ka10099, "again", Priority::Screen).await.unwrap_err();
    assert!(rest.gates().shared.is_some());
}

#[tokio::test(start_paused = true)]
async fn bad_gateway_pages_far_apart_are_each_a_first_one() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), list_ok(), bad_gateway(), list_ok()])));
    let rest = rest(&fake);
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    tokio::time::sleep(CONFIRM_WINDOW * 2).await;
    call_k(&rest, 1, Priority::Screen).await.unwrap();
    assert!(rest.gate_until().is_none());
    assert_eq!(fake.market_sent().len(), 4);
}

#[tokio::test(start_paused = true)]
async fn maintenance_pages_on_six_trs_stop_no_path_and_probe_on_a_growing_interval() {
    let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let switch = down.clone();
    let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { maintenance_page() } else { list_ok() });
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let trs = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10095, ApiId::Ka20006];
    let results = futures::future::join_all(trs.iter().map(|&api| tr_call(&rest, api, "b", Priority::Screen))).await;
    for (api, result) in trs.iter().zip(&results) {
        let err = result.as_ref().unwrap_err();
        assert!(matches!(err, KiwoomError::Gated { .. }) && !err.manual_action_required(), "{api:?}: {err:?}");
        assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance, "{api:?}");
        assert!(rest.stopped(*api).is_none(), "{api:?}: 점검 응답은 경로를 멈추지 않는다");
    }
    assert!(rest.halted().is_none() && rest.stopped(ApiId::Au10001).is_none() && rest.upstream_down_since().is_some());
    assert!(fake.market_sent().len() <= trs.len());

    let mut waits = Vec::new();
    for i in 0..5 {
        let wait = gate_wait(&rest);
        waits.push(wait);
        tokio::time::sleep(Duration::from_secs(wait - 1)).await;
        let before = fake.market_sent().len();
        assert!(matches!(tr_call(&rest, ApiId::Ka10081, &format!("early{i}"), Priority::Screen).await, Err(KiwoomError::Gated { .. })));
        assert_eq!(fake.market_sent().len(), before, "관문 시각 전에는 키움에 보내지 않는다");
        tokio::time::sleep(Duration::from_secs(1)).await;
        let (probe, held) = tokio::join!(tr_call(&rest, ApiId::Ka10081, &format!("probe{i}"), Priority::Screen), tr_call(&rest, ApiId::Ka10099, &format!("held{i}"), Priority::Screen));
        assert!(matches!(probe, Err(KiwoomError::Gated { .. })) && matches!(held, Err(KiwoomError::Gated { .. })));
        assert_eq!(fake.market_sent().len(), before + 1, "확인 요청 한 건만 보낸다");
    }
    waits.push(gate_wait(&rest));
    assert_eq!(waits, [30, 60, 120, 300, 300, 300], "30초 -> 1분 -> 2분 -> 5분 상한");

    down.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10081, "up", Priority::Screen).await.unwrap();
    tr_call(&rest, ApiId::Ka10099, "up", Priority::Screen).await.unwrap();
    assert!(rest.gate_until().is_none() && rest.health().phase == HealthPhase::Recovering, "확인 요청이 성공하면 관문이 열리고 복구 중으로 간다");
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_and_a_failed_probe_put_kiwoom_in_outage_until_two_clean_minutes_after_the_probe() {
    let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let switch = down.clone();
    let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { maintenance_page() } else { list_ok() });
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let mut notices = rest.upstream_notices();
    let mut phases = rest.watch_health();
    tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen).await.unwrap_err();
    assert_eq!((rest.health().phase, rest.health().witnesses_down), (HealthPhase::Suspect, 1), "TR 하나의 점검 응답만으로는 장애로 보지 않는다");
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
    assert_eq!(rest.health().phase, HealthPhase::Outage, "공유 관문의 확인 요청이 두 번째 증인이다");
    assert_eq!(*phases.borrow_and_update(), HealthPhase::Outage);
    assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageBegan { .. })));

    down.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
    tr_call(&rest, ApiId::Ka10099, "up", Priority::Screen).await.unwrap();
    assert_eq!(rest.health().phase, HealthPhase::Recovering);
    tokio::time::sleep(Duration::from_secs(119)).await;
    assert_eq!(rest.health().phase, HealthPhase::Recovering);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(rest.health().phase, HealthPhase::Up);
    assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageEnded { .. })));
    assert!(notices.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn a_repeated_maintenance_page_on_the_connecting_issue_is_an_outage_but_the_first_and_a_daily_reissue_are_not() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |sent| if sent.api_id == ApiId::Au10001 { maintenance_page() } else { list_ok() }));
    let connecting = rest(&fake);
    let mut notices = connecting.upstream_notices();
    connecting.set_access(Access::Connecting);
    connecting.issue_token().await.unwrap_err();
    assert_eq!(connecting.health().phase, HealthPhase::Suspect, "연결 중 첫 발급 상류 장애는 의심이다");
    assert!(notices.try_recv().is_err());

    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    connecting.issue_token().await.unwrap_err();
    let report = connecting.health();
    assert_eq!(report.phase, HealthPhase::Outage, "다시 연결한 발급도 상류 장애면 장애다");
    assert!(report.next_probe_ms.is_some(), "다음 확인 시각이 잡혀야 다시 연결이 따른다");
    assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageBegan { .. })));

    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    connecting.issue_token().await.unwrap_err();
    assert!(notices.try_recv().is_err(), "같은 장애 동안 알림을 되풀이하지 않는다");

    let connected = rest(&fake);
    connected.issue_token().await.unwrap_err();
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    connected.issue_token().await.unwrap_err();
    assert_eq!(connected.health().phase, HealthPhase::Suspect, "연결된 채 하는 매일 재발급은 되풀이돼도 증인 하나다");
}

#[tokio::test(start_paused = true)]
async fn a_connecting_maintenance_page_long_after_a_disconnected_one_is_a_first_answer_again() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |sent| if sent.api_id == ApiId::Au10001 { maintenance_page() } else { list_ok() }));
    let rest = rest(&fake);
    let mut notices = rest.upstream_notices();
    rest.set_access(Access::Connecting);
    rest.issue_token().await.unwrap_err();
    rest.set_access(Access::Closed);
    rest.set_access(Access::Connecting);
    tokio::time::sleep(Duration::from_secs(601)).await;
    rest.issue_token().await.unwrap_err();
    assert_eq!(rest.health().phase, HealthPhase::Suspect, "사용자가 끊은 뒤의 연결은 새 시작이다");
    assert!(notices.try_recv().is_err());

    tokio::time::sleep(Duration::from_secs(3 * 24 * 3600)).await;
    rest.set_access(Access::Connecting);
    rest.issue_token().await.unwrap_err();
    assert_eq!(rest.health().phase, HealthPhase::Suspect, "사흘 뒤 새 연결의 첫 상류 장애 답은 첫 번째다");
    assert!(notices.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn a_link_closed_by_an_upstream_that_does_not_answer_refuses_with_a_reason_that_saved_bars_can_answer() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = rest(&fake);
    let retry_at = rest.inner.clock.now().plus_secs(600);
    rest.set_access(Access::Interrupted { retry_at: Some(retry_at) });
    let interrupted = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    let shown = interrupted.shown();
    assert_eq!((shown.code, shown.reason, shown.retry_at), (ApiErrorCode::KiwoomUnavailable, ApiErrorReason::UpstreamMaintenance, Some(retry_at)));
    assert!(!shown.manual_action_required);

    rest.set_access(Access::Closed);
    let closed = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
    assert_eq!((closed.clone(), closed.shown().reason), (KiwoomError::NotConnected, ApiErrorReason::NotConnected), "키가 없거나 끈 연결은 그대로 미연결이다");
    assert!(fake.market_sent().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_reconnect_after_an_interruption_lets_its_own_requests_through_while_readers_still_see_the_closed_link() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = rest(&fake);
    rest.set_access(Access::Reconnecting);
    assert_eq!(rest.blocked(), Some(KiwoomError::Interrupted { retry_at: None }), "읽는 쪽은 닫힌 연결로 본다");
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 1, "다시 연결하는 중의 요청은 나간다");

    rest.set_access(Access::Connecting);
    assert_eq!(rest.blocked(), None, "처음 연결하는 중은 읽는 쪽에도 닫히지 않는다");
}

#[tokio::test(start_paused = true)]
async fn the_gate_report_names_the_shared_gate_and_each_stopped_or_gated_path() {
    let fake = fake_with(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Ka10099 => ok(json!({"list": "not a list", "return_code": 0}), None),
        _ => maintenance_page(),
    });
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen).await.unwrap_err();
    let report = rest.gates();
    let shared_until = rest.gate_until().map(|at| UnixSeconds(at.unix()));
    assert_eq!(report.shared, Some(GateView { reason: ApiErrorReason::UpstreamMaintenance, until: shared_until, probing: false }));
    assert!(report.upstream_down_since.is_none() && shared_until.is_some(), "TR 하나의 점검 응답은 관문만 닫고 장애 시작으로 보지 않는다");
    assert_eq!(rest.health().phase, HealthPhase::Suspect);
    let path_until = report.paths[0].gate.until;
    assert_eq!(report.paths, [PathGateReport { api_id: "ka10099", stopped: false, gate: GateView { reason: ApiErrorReason::Protocol, until: path_until, probing: false } }]);
    assert!(path_until.is_some());
    rest.clear_stopped_paths();
    assert!(rest.gates().paths.is_empty());
}

#[test]
fn user_messages_carry_the_reason_but_never_the_broker_name_its_text_or_a_page_body() {
    let page = error::judge(ApiId::Ka10081, 200, "<!DOCTYPE html><html><body>키움 시스템 점검 MARKER-HTML</body></html>").unwrap_err();
    let echoed = error::judge(ApiId::Ka10081, 200, r#"{"return_code": 20, "return_msg": "MARKER-ECHO 키움 장애 [2000](999999:한투 점검)"}"#).unwrap_err();
    let rejected = error::judge(ApiId::Ka10081, 200, r#"{"return_code": 20, "return_msg": "[2000](571489:합성 MARKER-KNOWN)"}"#).unwrap_err();
    let auth = error::judge(Endpoint::ISSUE, 200, r#"{"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다 MARKER-AUTH]"}"#).unwrap_err();
    let until = KstTime::from_unix(1_800_000_000);
    let errors = [
        KiwoomError::Failed(page.clone()),
        KiwoomError::Gated { until, cause: GateCause::Failure(page) },
        KiwoomError::Failed(echoed.clone()),
        KiwoomError::Stopped(echoed),
        KiwoomError::Failed(rejected),
        KiwoomError::Stopped(auth),
        KiwoomError::Gated { until, cause: GateCause::IssueInterval },
        KiwoomError::NotConnected,
        KiwoomError::Interrupted { retry_at: Some(until) },
        KiwoomError::Interrupted { retry_at: None },
    ];
    for error in &errors {
        let message = error.user_message();
        assert!(!message.is_empty(), "{error:?}");
        for banned in ["키움", "한투", "점검", "장애", "MARKER", "<", "html", "ka1", "au1", "HTTP", "200", "571489", "999999", "8050", "[", "("] {
            assert!(!message.contains(banned), "{banned} in {message:?} ({error:?})");
        }
    }
    assert!(errors[1].user_message().ends_with(&format!("{until}에 다시 시도합니다")), "{}", errors[1].user_message());
    assert!(errors[4].user_message().contains("장이 열리지 않는 날입니다"), "{}", errors[4].user_message());
    assert!(errors[5].user_message().contains("공인 IP"), "{}", errors[5].user_message());
}

#[test]
fn the_outage_wait_spreads_by_at_most_twenty_percent() {
    let wait = Duration::from_secs(300);
    assert_eq!(Jitter::none().spread(wait), wait);
    assert_eq!(Jitter::percent(20).spread(wait), Duration::from_secs(360));
    assert_eq!(Jitter::percent(-90).spread(wait), Duration::from_secs(240));
    for _ in 0..50 {
        assert!((240..=360).contains(&Jitter::random().spread(wait).as_secs()));
    }
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_on_the_issue_request_waits_the_issue_interval_and_never_stops_issuing() {
    let issues = Arc::new(AtomicUsize::new(0));
    let counter = issues.clone();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) < 2 => maintenance_page(),
        ApiId::Au10001 => token(1),
        _ => list_ok(),
    }));
    let rest = rest(&fake);
    for i in 0..2 {
        let err = call_k(&rest, i, Priority::Screen).await.unwrap_err();
        assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::Failure(f), .. } if f.category() == Category::UpstreamDown), "{err:?}");
        assert_eq!(gated_for(&rest, &err), Some(MIN_ISSUE_INTERVAL_SECS));
        assert!(rest.stopped(ApiId::Au10001).is_none() && rest.halted().is_none(), "발급 점검 응답은 반복해도 발급을 멈추지 않는다");
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    }
    call_k(&rest, 2, Priority::Screen).await.unwrap();
    assert_eq!((issues.load(Ordering::SeqCst), fake.market_sent().len()), (3, 1));
}

#[tokio::test(start_paused = true)]
async fn an_ambiguous_auth_failure_that_kiwoom_keeps_answering_after_an_outage_halts() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![maintenance_page(), maintenance_page(), indeterminate(), indeterminate()])));
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    assert_eq!(gated_for(&rest, &call_k(&rest, 0, Priority::Screen).await.unwrap_err()), Some(30));
    assert_eq!(rest.health().phase, HealthPhase::Suspect);
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(gated_for(&rest, &call_k(&rest, 1, Priority::Screen).await.unwrap_err()), Some(MIN_ISSUE_INTERVAL_SECS));
    assert!(!rest.inner.lock().upstream.take_issue_exemption(), "점검이 아닌 형식 맞는 봉투를 받으면 상류 장애 표시를 지운다");
    assert!(rest.halted().is_none());
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthIndeterminate));
    assert!(rest.halted().is_some(), "점검 뒤 인증 불확실이 계속되면 원래대로 멈춘다");
}

#[tokio::test(start_paused = true)]
async fn an_ambiguous_auth_failure_on_the_issue_request_right_after_an_outage_is_waited_out_once_before_the_repeat_policy_counts() {
    let issues = Arc::new(AtomicUsize::new(0));
    let counter = issues.clone();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) == 0 => maintenance_page(),
        ApiId::Au10001 => indeterminate(),
        _ => list_ok(),
    }));
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let wait = Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64);
    for i in 0..3 {
        let err = call_k(&rest, i, Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &err), Some(MIN_ISSUE_INTERVAL_SECS), "{i}: {err:?}");
        assert!(rest.stopped(ApiId::Au10001).is_none() && rest.halted().is_none(), "{i}: 점검 직후 첫 불확실과 그 다음 첫 반복은 발급을 멈추지 않는다");
        tokio::time::sleep(wait).await;
    }
    assert!(matches!(call_k(&rest, 3, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthIndeterminate));
    assert!(rest.stopped(ApiId::Au10001).is_some());
}

#[tokio::test(start_paused = true)]
async fn a_real_auth_failure_after_one_outage_halts_instead_of_probing_forever() {
    let sent = Arc::new(AtomicUsize::new(0));
    let counter = sent.clone();
    let fake = fake_with(Duration::ZERO, move |_| if counter.fetch_add(1, Ordering::SeqCst) < 2 { maintenance_page() } else { indeterminate() });
    let rest = rest(&fake);
    rest.set_jitter(Jitter::none());
    let _ = call_k(&rest, 0, Priority::Screen).await;
    for i in 1..10 {
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64 + 30)).await;
        let _ = call_k(&rest, i, Priority::Screen).await;
    }
    assert!(rest.halted().is_some());
    assert!(fake.market_sent().len() <= 5, "멈춘 뒤에는 확인 요청도 보내지 않는다: {}", fake.market_sent().len());
}

#[tokio::test(start_paused = true)]
async fn an_invalid_token_twice_after_an_outage_halts_everything() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![maintenance_page(), maintenance_page(), invalid_token(), invalid_token(), list_ok()])));
    let (rest, _guards) = rest_with_saved_token(&fake);
    rest.set_jitter(Jitter::none());
    call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::TokenInvalid));
    assert!(rest.halted().is_some());
}

#[tokio::test(start_paused = true)]
async fn a_schema_break_closes_only_its_path_for_thirty_minutes_then_two_hours_then_six() {
    let broken = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let flag = broken.clone();
    let fake = fake_with(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
        ApiId::Ka10099 if flag.load(Ordering::SeqCst) => ok(json!({"list": "not a list", "return_code": 0}), None),
        ApiId::Ka10099 => list_ok(),
        _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
    });
    let rest = rest(&fake);
    let mut notices = rest.upstream_notices();
    let first = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(category(Some(first.clone())), Some(Category::Protocol));
    assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.gate_until().is_none() && !first.manual_action_required());
    let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
    rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();
    let mut waits = vec![gated_for(&rest, &first).unwrap()];
    for i in 1..=3 {
        tokio::time::sleep(Duration::from_secs(*waits.last().unwrap() as u64)).await;
        waits.push(gated_for(&rest, &call_k(&rest, i, Priority::Screen).await.unwrap_err()).unwrap());
    }
    assert_eq!(waits, [1800, 7200, 21600, 21600], "30분 -> 2시간 -> 6시간 상한");
    assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 4);
    assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::SchemaBroke { endpoint, .. }) if endpoint == Endpoint::from(ApiId::Ka10099)));
    assert!(notices.try_recv().is_err(), "같은 형식 깨짐은 첫 번째만 알린다");
    broken.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(21600)).await;
    call_k(&rest, 10, Priority::Screen).await.unwrap();
    broken.store(true, Ordering::SeqCst);
    assert_eq!(gated_for(&rest, &call_k(&rest, 11, Priority::Screen).await.unwrap_err()), Some(1800), "형식이 맞는 응답을 받으면 횟수를 다시 센다");
    assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::SchemaBroke { .. })), "횟수를 다시 센 뒤 깨지면 다시 알린다");
    assert_eq!(rest.health().phase, HealthPhase::Up, "형식 깨짐은 증권사 전체 장애가 아니다");
}

#[tokio::test(start_paused = true)]
async fn concurrent_schema_breaks_on_one_tr_count_as_one_incident() {
    let fake = fake_with(Duration::from_secs(2), move |_| ok(json!({"list": "not a list", "return_code": 0}), None));
    let rest = rest(&fake);
    let start = rest.inner.clock.now();
    let errs = futures::future::join_all((0..3).map(|i| call_k(&rest, i, Priority::Screen))).await;
    assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 3, "세 요청이 관문이 닫히기 전에 모두 나갔다");
    for err in errs.into_iter().map(Result::unwrap_err) {
        let wait = err.retry_at().unwrap().unix() - start.unix();
        assert!((1800..1830).contains(&wait), "첫 사고는 30분 칸 하나만 간다: {wait}초");
    }
    tokio::time::sleep(Duration::from_secs(1830)).await;
    let probe = call_k(&rest, 9, Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &probe), Some(7200), "확인 요청이 실패해야 다음 칸이다");
}

#[tokio::test(start_paused = true)]
async fn unparseable_body_is_a_parse_error() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| ok(json!({"list": "not a list", "return_code": 0}), None))
    }));
    let rest = rest(&fake);
    assert_eq!(category(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), Some(Category::Protocol));
    assert_eq!(category(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), Some(Category::Protocol));
    assert_eq!(fake.market_sent().len(), 1, "형식이 틀린 경로로는 다시 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_schema_failure_keeps_the_http_status_and_return_code_it_received() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| ok(json!({"return_code": 0, "return_msg": "정상"}), None))));
    let rest = rest(&fake);
    let err = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.unwrap_err();
    let f = err.failure().unwrap();
    assert_eq!((f.category(), f.http_status(), f.return_code()), (Category::Protocol, Some(200), Some(0)));
}

#[tokio::test(start_paused = true)]
async fn continuation_headers_round_trip() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| ok(json!({"list": [], "return_code": 0}), (s.cont.is_none()).then_some("NEXT-1")))
    }));
    let rest = rest(&fake);
    let p1 = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.unwrap();
    assert_eq!(p1.next, Some(ContKey::new("NEXT-1")));
    let p2 = rest.call(&StockList::EXCHANGE, p1.next.as_ref(), Priority::Screen, MergeScope::default()).await.unwrap();
    assert_eq!(p2.next, None);
    assert_eq!(fake.market_sent()[1].cont.as_deref(), Some("NEXT-1"));
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_when_the_issue_request_time_cannot_be_saved() {
    let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let state_dir = file.path().parent().unwrap().to_owned();
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file));
    std::fs::create_dir_all(state_dir.parent().unwrap()).unwrap();
    std::fs::write(&state_dir, "디렉터리 자리를 일반 파일이 막는다").unwrap();
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = KiwoomRest::new(Arc::new(fake.clone()), auth, Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0)));
    assert!(rest.issue_token().await.is_err());
    assert!(call_k(&rest, 0, Priority::Screen).await.is_err());
    assert!(rest.issue_token().await.is_err());
    assert_eq!(fake.sent().len(), 0, "{:?}", fake.sent().iter().map(|s| s.api_id).collect::<Vec<_>>());
}
#[test]
fn a_kiwoom_failure_shows_its_code_reason_and_resume_time_from_one_place() {
    use browser_contract::{ApiErrorCode as C, ApiErrorReason as R};
    use crate::kiwoom::error::judge;
    use crate::kiwoom::transport::{Stage, TransportError};
    let rejected = |detail: u16| KiwoomError::Failed(judge(ApiId::Ka10081, 200, &format!(r#"{{"return_code": 3, "return_msg": "실패[{detail}:사유]"}}"#)).unwrap_err());
    let transport = |stage, timed_out| KiwoomError::Failed(Failure::transport(ApiId::Ka10081, TransportError { stage, timed_out }));
    let until = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 10, 0);
    let cases = [
        (rejected(1700), C::KiwoomUnavailable, R::RateLimited),
        (rejected(8005), C::KiwoomAuthFailed, R::TokenInvalid),
        (rejected(8003), C::KiwoomAuthFailed, R::AuthIndeterminate),
        (rejected(1901), C::UnknownSymbol, R::SymbolMismatch),
        (rejected(1501), C::Internal, R::InvalidRequest),
        (rejected(2000), C::KiwoomUnavailable, R::BusinessRejected),
        (transport(Stage::AwaitResponse, true), C::KiwoomUnavailable, R::KiwoomTimeout),
        (transport(Stage::Connect, false), C::KiwoomUnavailable, R::KiwoomUnreachable),
        (KiwoomError::NotConnected, C::KiwoomUnavailable, R::NotConnected),
        (KiwoomError::Gated { until, cause: GateCause::IssueInterval }, C::KiwoomUnavailable, R::IssueInterval),
    ];
    for (error, code, reason) in cases {
        let shown = error.shown();
        assert_eq!((shown.code, shown.reason), (code, reason), "{error}");
        assert_eq!((shown.retry_at, shown.manual_action_required), (error.retry_at(), error.manual_action_required()), "{error}");
    }
    assert_eq!(KiwoomError::Gated { until, cause: GateCause::IssueInterval }.shown().retry_at, Some(until));
}

fn at_ms(sent: &[Sent], origin: Instant) -> Vec<u64> {
    sent.iter().map(|s| s.at.duration_since(origin).as_millis() as u64).collect()
}

fn sent_of(fake: &FakeTransport, api: impl Into<Endpoint>) -> Vec<Sent> {
    let api = api.into();
    fake.market_sent().into_iter().filter(|s| s.api_id == api).collect()
}

fn fake_with(latency: Duration, handler: impl Fn(&Sent) -> Result<HttpResponse, TransportError> + Send + Sync + 'static) -> Arc<FakeTransport> {
    let tokens = token_counter();
    Arc::new(FakeTransport::new(latency, move |s| tokens(s).unwrap_or_else(|| handler(s))))
}

fn limited_with(allowance: Option<u32>) -> Result<HttpResponse, TransportError> {
    let counted = allowance.map(|n| format!(" 유량={n}, API ID=ka10080")).unwrap_or_default();
    status(429, json!({"return_code": 5, "return_msg": format!("허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다.{counted}]")}))
}

type Call<'a> = futures::future::BoxFuture<'a, Result<(), KiwoomError>>;

fn tr_call<'a>(rest: &'a KiwoomRest, api: impl Into<Endpoint>, body: &str, priority: Priority) -> Call<'a> {
    let dispatch = Dispatch { endpoint: api.into(), body: body.to_owned(), cont: None, priority, scope: MergeScope::default() };
    Box::pin(async move { rest.call_endpoint(dispatch, |_: &serde_json::Value| true).await.map(drop) })
}

async fn all_ok(calls: Vec<Call<'_>>) {
    for r in futures::future::join_all(calls).await {
        r.unwrap();
    }
}

async fn real_rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
    let rest = rest_in(fake, KiwoomEnvironment::Real);
    rest.issue_token().await.unwrap();
    rest
}

#[tokio::test(start_paused = true)]
async fn one_tr_sends_five_at_once_and_the_sixth_when_its_window_frees() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    all_ok((0..12).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("b{i}"), Priority::Screen)).collect()).await;
    let sent = fake.market_sent();
    assert_eq!(at_ms(&sent, origin), [0, 0, 0, 0, 0, 1050, 1050, 1050, 1050, 1050, 2100, 2100]);
    assert_at_most_per_second(&sent, 5);
}

#[tokio::test(start_paused = true)]
async fn all_three_per_second_trs_start_at_three_without_rejection() {
    let trs = [
        ApiId::Ka10004, ApiId::Ka10060, ApiId::Ka10066, ApiId::Ka10080, ApiId::Ka10081,
        ApiId::Ka10082, ApiId::Ka10083, ApiId::Ka10086, ApiId::Ka10094,
        ApiId::Ka11080, ApiId::Ka11081, ApiId::Ka11082, ApiId::Ka11083, ApiId::Ka11094,
        ApiId::Ka20005, ApiId::Ka20006, ApiId::Ka20007, ApiId::Ka20008, ApiId::Ka20019,
        ApiId::Ka90005, ApiId::Ka90008, ApiId::Ka90010, ApiId::Ka90013,
    ];
    let names: Vec<&str> = trs.iter().map(|api| api.as_str()).collect();
    assert_eq!(names, broker_core::limit::KIWOOM_THREE_PER_SECOND_TRS);
    for api in trs {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        all_ok((0..5).map(|i| tr_call(&rest, api, &format!("b{i}"), Priority::Screen)).collect()).await;
        let sent = fake.market_sent();
        assert_eq!(at_ms(&sent, origin), [0, 0, 0, 1050, 1050], "{}", api.as_str());
        assert_at_most_per_second(&sent, 3);
    }
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_overrides_the_three_per_second_table_up_and_down() {
    for (allowance, expected) in [(2, vec![0, 0, 1050, 1050, 2100]), (4, vec![0, 0, 0, 0, 1050])] {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "seed" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(allowance)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        tr_call(&rest, ApiId::Ka10080, "seed", Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_secs(3)).await;
        let origin = Instant::now();
        all_ok((0..5).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("w{i}"), Priority::Screen)).collect()).await;
        let sent: Vec<_> = sent_of(&fake, ApiId::Ka10080).into_iter().filter(|s| s.at >= origin).collect();
        assert_eq!(at_ms(&sent, origin), expected, "allowance={allowance}");
    }
}

#[tokio::test(start_paused = true)]
async fn mock_environment_keeps_one_per_second_for_both_three_and_five_trs() {
    for api in [ApiId::Ka10081, ApiId::Ka10001] {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = rest_in(&fake, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let origin = Instant::now();
        all_ok((0..3).map(|i| tr_call(&rest, api, &format!("m{i}"), Priority::Screen)).collect()).await;
        let sent = fake.market_sent();
        assert_eq!(at_ms(&sent, origin), [0, 1050, 2100], "{}", api.as_str());
        assert_at_most_per_second(&sent, 1);
    }
}

#[tokio::test(start_paused = true)]
async fn a_full_tr_does_not_hold_back_other_trs_and_keeps_priority_inside_the_tr() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let screen = |i: usize| tr_call(&rest, ApiId::Ka10001, &format!("s{i}"), Priority::Screen);
    let background = |i: usize| tr_call(&rest, ApiId::Ka10001, &format!("b{i}"), Priority::Background);
    let mut calls: Vec<Call> = (1..=5).map(screen).collect();
    calls.extend((1..=5).map(background));
    calls.push(screen(6));
    calls.push(tr_call(&rest, ApiId::Ka10003, "other", Priority::Background));
    all_ok(calls).await;
    let sent = fake.market_sent();
    let order: Vec<_> = sent.iter().map(|s| s.body.clone()).collect();
    assert_eq!(order, ["s1", "s2", "s3", "s4", "s5", "other", "s6", "b1", "b2", "b3", "b4", "b5"]);
    assert_eq!(at_ms(&sent, origin), [0, 0, 0, 0, 0, 0, 1050, 1050, 1050, 2100, 2100, 2100], "화면이 쓰는 TR이라 배경은 창의 3칸까지만 쓴다");
}

#[tokio::test(start_paused = true)]
async fn an_order_goes_before_a_screen_request_of_the_same_tr() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    all_ok((0..4).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("e{i}"), Priority::Screen)).collect()).await;
    tokio::time::sleep(Duration::from_millis(10)).await;
    all_ok(vec![tr_call(&rest, ApiId::Ka10001, "screen", Priority::Screen), tr_call(&rest, ApiId::Ka10001, "order", Priority::Order)]).await;
    let sent = fake.market_sent();
    let last: Vec<_> = sent[4..].iter().map(|s| (s.body.as_str(), s.at.duration_since(origin).as_millis() as u64)).collect();
    assert_eq!(last, [("order", 10), ("screen", 1050)]);
}

async fn call_at(rest: &KiwoomRest, after_ms: u64, api: ApiId, body: &str) -> Result<(), KiwoomError> {
    tokio::time::sleep(Duration::from_millis(after_ms)).await;
    tr_call(rest, api, body, Priority::Screen).await
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_request_is_sent_again_when_its_window_frees_while_other_trs_keep_going() {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::ZERO, move |s| if s.body == "c" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let (a, b, c, d) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 100, ApiId::Ka10080, "b"), call_at(&rest, 200, ApiId::Ka10080, "c"), call_at(&rest, 300, ApiId::Ka10081, "d"));
    a.unwrap();
    b.unwrap();
    c.unwrap();
    d.unwrap();
    let sent = fake.market_sent();
    let timeline: Vec<_> = sent.iter().map(|s| (s.body.as_str(), s.at.duration_since(origin).as_millis() as u64)).collect();
    assert_eq!(timeline, [("a", 0), ("b", 100), ("c", 200), ("d", 300), ("c", 1050)]);
}

async fn window_after_a_limit_response(allowance: Option<u32>) -> (Vec<u64>, Vec<u64>) {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(allowance) } else { list_ok() });
    let rest = real_rest(&fake).await;
    all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("x{i}"), Priority::Screen)).collect()).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let origin = Instant::now();
    let mut calls: Vec<Call> = (0..6).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("w{i}"), Priority::Screen)).collect();
    calls.extend((0..6).map(|i| tr_call(&rest, ApiId::Ka10003, &format!("y{i}"), Priority::Screen)));
    all_ok(calls).await;
    let after = |api: ApiId| at_ms(&sent_of(&fake, api).into_iter().filter(|s| s.at >= origin).collect::<Vec<_>>(), origin);
    (after(ApiId::Ka10001), after(ApiId::Ka10003))
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_with_a_count_changes_only_that_trs_limit() {
    let (limited, other) = window_after_a_limit_response(Some(2)).await;
    assert_eq!(limited, [0, 0, 1050, 1050, 2100, 2100], "유량=2 뒤 그 TR은 최근 1초 2건까지");
    assert_eq!(other, [0, 0, 0, 0, 0, 1050], "다른 TR의 한도는 그대로");
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_without_a_count_keeps_the_limit() {
    let (limited, _) = window_after_a_limit_response(None).await;
    assert_eq!(limited, [0, 0, 0, 0, 0, 1050]);
}

struct Logs;

fn capture_logs() -> Logs {
    crate::kiwoom::stream::tests::install_global_log_capture();
    crate::kiwoom::stream::tests::start_capturing_logs_of_this_thread();
    Logs
}

impl Logs {
    fn text(&self) -> String {
        crate::kiwoom::stream::tests::logs_captured_on_this_thread()
    }

    fn counter_lines(&self) -> Vec<String> {
        self.text().lines().filter(|l| l.contains("키움 대기열 1분 계수")).map(str::to_owned).collect()
    }
}

#[tokio::test(start_paused = true)]
async fn the_queue_logs_per_tr_counts_every_minute_and_skips_idle_trs() {
    let logs = capture_logs();
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::ZERO, move |s| if s.body == "secret-a2" && !limited.swap(true, Ordering::SeqCst) { limited_with(None) } else { list_ok() });
    let rest = real_rest(&fake).await;
    let mut calls: Vec<Call> = (0..6).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("secret-a{i}"), Priority::Screen)).collect();
    calls.push(tr_call(&rest, ApiId::Ka10081, "secret-x", Priority::Screen));
    all_ok(calls).await;
    tokio::time::sleep(Duration::from_secs(61)).await;
    let first = logs.counter_lines();
    let find = |api: &str| first.iter().find(|l| l.contains(&format!("api_id=\"{api}\""))).unwrap_or_else(|| panic!("{api}: {first:?}")).to_owned();
    let numbers = |line: String| line.split(" sent=").nth(1).unwrap().to_owned();
    assert_eq!(numbers(find("ka10001")), "7 rate_limited=1 resent=1 max_wait_ms=1050 max_per_second=5");
    assert_eq!(numbers(find("ka10081")), "1 rate_limited=0 resent=0 max_wait_ms=0 max_per_second=1");
    assert_eq!(numbers(find("au10001")), "1 rate_limited=0 resent=0 max_wait_ms=0 max_per_second=1");
    assert_eq!(first.len(), 3);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(logs.counter_lines().len(), 3, "보낸 것이 없는 1분에는 줄이 없다");
    tr_call(&rest, ApiId::Ka10081, "secret-y", Priority::Screen).await.unwrap();
    tokio::time::sleep(Duration::from_secs(60)).await;
    let all = logs.counter_lines();
    assert_eq!(all.len(), 4, "{all:?}");
    assert!(all[3].contains("api_id=\"ka10081\"") && all[3].contains("sent=1 "), "{}", all[3]);
    let text = logs.text();
    assert!(!text.contains("secret-") && !text.contains("tok-"), "로그에 본문이나 토큰이 없다");
}

struct Timed {
    label: &'static str,
    enqueued_ms: u64,
    done_ms: u64,
}

fn timed<'a>(origin: Instant, label: &'static str, after_ms: u64, call: Call<'a>) -> futures::future::BoxFuture<'a, Timed> {
    Box::pin(async move {
        tokio::time::sleep(Duration::from_millis(after_ms)).await;
        let enqueued_ms = Instant::now().duration_since(origin).as_millis() as u64;
        call.await.unwrap();
        Timed { label, enqueued_ms, done_ms: Instant::now().duration_since(origin).as_millis() as u64 }
    })
}

async fn settled_rest(fake: &Arc<FakeTransport>, shared_spacing: bool) -> KiwoomRest {
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = if shared_spacing {
        KiwoomRest::with_send_spacing(Arc::new(fake.clone()), auth, clock, SEND_SPACING)
    } else {
        KiwoomRest::new(Arc::new(fake.clone()), auth, clock)
    };
    rest.issue_token().await.unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    rest
}

async fn symbol_switch(shared_spacing: bool) -> (Vec<Timed>, usize) {
    let fake = fake_with(Duration::from_millis(30), |_| list_ok());
    let rest = settled_rest(&fake, shared_spacing).await;
    let origin = Instant::now();
    let screen = |label: &'static str, api: Endpoint, body: &'static str, after_ms: u64| timed(origin, label, after_ms, tr_call(&rest, api, body, Priority::Screen));
    let calls = vec![
        screen("ka10081", ApiId::Ka10081.into(), "chart", 0),
        screen("ka10080", ApiId::Ka10080.into(), "minute", 0),
        screen("ka10004", ApiId::Ka10004.into(), "book", 0),
        screen("ka10095", ApiId::Ka10095.into(), "quote", 0),
        screen("ka10003", ApiId::Ka10003.into(), "ticks", 0),
        screen("ka10001", ApiId::Ka10001.into(), "info", 0),
        screen(TradingApiId::BUYABLE_READ.as_str(), TradingApiId::BUYABLE_READ.into(), "buyable", 0),
        screen("ka10095 again", ApiId::Ka10095.into(), "quote", 50),
    ];
    let timeline = futures::future::join_all(calls).await;
    let sends = fake.market_sent().len();
    for t in &timeline {
        println!("종목 전환 {} {:<14} 넣음 {:>5}ms 끝남 {:>5}ms", if shared_spacing { "지금(260ms)" } else { "새 규칙   " }, t.label, t.enqueued_ms, t.done_ms);
    }
    (timeline, sends)
}

#[tokio::test(start_paused = true)]
async fn probe_symbol_switch_before_and_after_the_window_queue() {
    let (before, before_sends) = symbol_switch(true).await;
    let (after, after_sends) = symbol_switch(false).await;
    let slowest = |t: &[Timed]| t.iter().map(|t| t.done_ms).max().unwrap();
    assert!(slowest(&before) > 1500, "지금 동작은 마지막 완료가 1.5초를 넘는다: {}ms", slowest(&before));
    assert_eq!(before_sends, 7, "지금은 아직 줄에 있는 같은 ka10095를 합친다");
    assert_eq!(after_sends, 8);
    for t in &after {
        assert!(t.done_ms - t.enqueued_ms <= 35, "{}: 넣은 뒤 {}ms", t.label, t.done_ms - t.enqueued_ms);
    }
}

async fn seven_trs_with_total_limit(total_limit: Option<u32>) -> (Vec<u64>, Vec<String>) {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let logs = capture_logs();
    let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, total_limit);
    rest.issue_token().await.unwrap();
    let origin = Instant::now();
    let trs = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10004, ApiId::Ka10095, ApiId::Ka10003, ApiId::Ka10001, ApiId::Ka10100];
    all_ok(trs.iter().map(|api| tr_call(&rest, *api, "x", Priority::Screen)).collect()).await;
    tokio::time::sleep(Duration::from_secs(61)).await;
    (at_ms(&fake.market_sent(), origin), logs.counter_lines())
}

#[tokio::test(start_paused = true)]
async fn the_total_window_is_off_by_default_and_seven_trs_go_at_once() {
    let (at, lines) = seven_trs_with_total_limit(None).await;
    assert_eq!(at, [0; 7]);
    assert!(lines.iter().all(|l| !l.contains("max_total_wait_ms")), "{lines:?}");
}

#[tokio::test(start_paused = true)]
async fn with_the_total_window_off_one_tr_stays_at_five_per_window_and_two_trs_do_not_wait() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    all_ok((0..6).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("a{i}"), Priority::Screen)).collect()).await;
    assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 0, 0, 1050]);
    tokio::time::sleep(Duration::from_secs(5)).await;
    let second = Instant::now();
    let both = [ApiId::Ka10001, ApiId::Ka10003].into_iter().flat_map(|api| (0..5).map(move |i| (api, format!("{}{i}", api.as_str()))));
    all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
    let later: Vec<_> = fake.market_sent().into_iter().filter(|s| s.at >= second).collect();
    assert_eq!(at_ms(&later, second), [0; 10]);
}

#[tokio::test(start_paused = true)]
async fn the_public_total_constructor_keeps_any_one_second_within_the_total() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = KiwoomRest::with_total_per_second(Arc::new(fake.clone()), auth, clock, KiwoomEnvironment::Real, Some(5));
    rest.issue_token().await.unwrap();
    let origin = Instant::now();
    let both = [ApiId::Ka10001, ApiId::Ka10004].into_iter().flat_map(|api| (0..5).map(move |i| (api, format!("{}{i}", api.as_str()))));
    all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
    let at = at_ms(&fake.market_sent(), origin);
    assert_eq!(at.len(), 10);
    assert!(at.iter().all(|&a| at.iter().filter(|&&b| b >= a && b < a + 1000).count() <= 5), "{at:?}");
}

#[tokio::test(start_paused = true)]
async fn the_key_peak_counts_every_tr_even_with_the_total_window_off() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let both = [ApiId::Ka10001, ApiId::Ka10004].into_iter().flat_map(|api| (0..3).map(move |i| (api, format!("{}{i}", api.as_str()))));
    all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
    let usage = pass_the_first_minute(&rest).await;
    assert_eq!(row(&usage, ApiId::Ka10001.as_str()).last_minute.max_per_second, 3);
    assert_eq!(row(&usage, ApiId::Ka10004.as_str()).last_minute.max_per_second, 3);
    assert_eq!(usage.last_minute_key_max_per_second, 6);
}

#[tokio::test(start_paused = true)]
async fn the_total_window_sends_five_at_once_and_the_rest_when_it_frees() {
    let (at, lines) = seven_trs_with_total_limit(Some(5)).await;
    assert_eq!(at, [0, 0, 0, 0, 0, 1050, 1050]);
    let waited: Vec<_> = lines.iter().filter(|l| l.contains("max_total_wait_ms=1050")).collect();
    assert_eq!(waited.len(), 2, "{lines:?}");
    assert!(lines.iter().filter(|l| l.contains("au10001")).all(|l| l.contains("max_total_wait_ms=0")), "토큰 발급은 합계에 세지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_resends_when_the_window_of_its_own_send_frees() {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::from_millis(30), move |s| if s.body == "b" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let (a, b) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 1020, ApiId::Ka10080, "b"));
    a.unwrap();
    b.unwrap();
    let timeline: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
    assert_eq!(timeline, [("a".to_owned(), 0), ("b".to_owned(), 1020), ("b".to_owned(), 1050)]);
}

#[tokio::test(start_paused = true)]
async fn a_slow_limit_response_resends_when_it_arrives() {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::from_millis(1200), move |s| if s.body == "a" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let (a, c) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 500, ApiId::Ka10080, "c"));
    a.unwrap();
    c.unwrap();
    let timeline: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
    assert_eq!(timeline, [("a".to_owned(), 0), ("c".to_owned(), 500), ("a".to_owned(), 1200)]);
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_that_arrives_in_a_later_minute_is_still_counted() {
    let logs = capture_logs();
    let fake = fake_with(Duration::from_millis(200), |s| if s.api_id == Endpoint::from(ApiId::Ka10080) { limited_with(None) } else { list_ok() });
    let rest = rest_in(&fake, KiwoomEnvironment::Real);
    rest.issue_token().await.unwrap();
    tokio::time::sleep(Duration::from_millis(57_500)).await;
    tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap_err();
    assert_eq!(fake.market_sent().len(), 3);
    tokio::time::sleep(Duration::from_secs(130)).await;
    let limited: u32 = logs
        .counter_lines()
        .iter()
        .filter(|l| l.contains("api_id=\"ka10080\""))
        .map(|l| l.split(" rate_limited=").nth(1).unwrap().split(' ').next().unwrap().parse::<u32>().unwrap())
        .sum();
    assert_eq!(limited, 3);
}

fn row(usage: &Usage, api: &str) -> TrUsage {
    usage.trs.iter().find(|tr| tr.api_id == api).unwrap_or_else(|| panic!("{api}: {:?}", usage.trs)).clone()
}

async fn pass_the_first_minute(rest: &KiwoomRest) -> Usage {
    assert_eq!(rest.usage().last_minute_started_at, None, "1분이 지나기 전에는 지난 1분이 없다");
    tokio::time::sleep(COUNTER_REPORT_PERIOD + Duration::from_secs(1)).await;
    rest.usage()
}

#[tokio::test(start_paused = true)]
async fn the_peak_per_second_follows_the_window_for_spaced_and_bursty_sends() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    for i in 0..3 {
        tr_call(&rest, ApiId::Ka10080, &format!("s{i}"), Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    all_ok((0..6).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("b{i}"), Priority::Screen)).collect()).await;
    let usage = pass_the_first_minute(&rest).await;
    assert_eq!(row(&usage, "ka10080").last_minute.max_per_second, 3);
    let burst = row(&usage, "ka10001").last_minute;
    assert_eq!((burst.sent, burst.max_per_second), (6, 5));
    assert!(burst.max_wait > Duration::ZERO);
    assert_eq!(row(&usage, "ka10080").last_minute.max_wait, Duration::ZERO);
}

#[tokio::test(start_paused = true)]
async fn the_last_minute_appears_after_a_minute_stays_put_when_read_and_leaves_the_next_minute_out() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap();
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(rest.usage().last_minute_started_at, None);
    assert_eq!(rest.usage().trs.len(), 0, "지난 1분도 제한 응답도 없으면 줄이 없다");
    tokio::time::sleep(Duration::from_secs(31)).await;
    let first = rest.usage();
    let started = first.last_minute_started_at.expect("1분이 지났다");
    assert_eq!(row(&first, "ka10080").last_minute.sent, 1);
    assert_eq!(rest.usage(), first, "읽어도 값이 지워지지 않는다");
    tr_call(&rest, ApiId::Ka10080, "b", Priority::Screen).await.unwrap();
    tr_call(&rest, ApiId::Ka10081, "c", Priority::Screen).await.unwrap();
    let during = rest.usage();
    assert_eq!(row(&during, "ka10080").last_minute.sent, 1, "그다음 분의 전송은 지난 1분에 섞이지 않는다");
    assert!(during.trs.iter().all(|tr| tr.api_id != "ka10081"));
    assert_eq!(during.last_minute_started_at, Some(started));
    tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
    let second = rest.usage();
    assert_eq!(row(&second, "ka10080").last_minute.sent, 1);
    assert_eq!(row(&second, "ka10081").last_minute.sent, 1);
    assert_eq!(second.last_minute_started_at.map(|t| t.unix() - started.unix()), Some(COUNTER_REPORT_PERIOD.as_secs() as i64));
}

#[tokio::test(start_paused = true)]
async fn totals_since_start_carry_across_minutes_and_count_limit_responses_where_they_arrive() {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::from_millis(200), move |s| if s.api_id == Endpoint::from(ApiId::Ka10080) && !limited.swap(true, Ordering::SeqCst) { limited_with(None) } else { list_ok() });
    let rest = rest_in(&fake, KiwoomEnvironment::Real);
    rest.issue_token().await.unwrap();
    tokio::time::sleep(Duration::from_millis(59_700)).await;
    tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let after_first_minute = rest.usage();
    let tr = row(&after_first_minute, "ka10080");
    assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1));
    assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited), (1, 0), "보낸 분에는 1건, 제한 응답은 아직 안 도착했다");
    assert_eq!(after_first_minute.total_rate_limited, 1);
    tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
    let tr = row(&rest.usage(), "ka10080");
    assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited, tr.last_minute.resent), (1, 1, 1), "제한 응답은 도착한 분에 센다");
    assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1));
    tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
    tr_call(&rest, ApiId::Ka10081, "b", Priority::Screen).await.unwrap();
    let quiet_minute = rest.usage();
    let tr = row(&quiet_minute, "ka10080");
    assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited), (0, 0));
    assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1), "분이 바뀌어도 누적이 이어진다");
    assert_eq!(quiet_minute.trs.iter().map(|t| t.api_id).collect::<Vec<_>>(), ["ka10080"], "지난 1분에 없어도 제한 응답이 있었던 TR은 줄이 남는다");
}

#[tokio::test(start_paused = true)]
async fn a_limit_response_with_a_count_shows_as_that_trs_limit_in_the_usage() {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(2)) } else { list_ok() });
    let rest = real_rest(&fake).await;
    all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("x{i}"), Priority::Screen)).collect()).await;
    tr_call(&rest, ApiId::Ka10001, "y", Priority::Screen).await.unwrap();
    let usage = pass_the_first_minute(&rest).await;
    assert_eq!(row(&usage, "ka10080").limit, 2);
    assert_eq!(row(&usage, "ka10001").limit, REAL_SENDS_PER_WINDOW);
}

#[tokio::test(start_paused = true)]
async fn the_usage_lists_trs_by_api_id_and_carries_no_request_text() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    all_ok(vec![tr_call(&rest, ApiId::Ka10081, "secret-b", Priority::Screen), tr_call(&rest, ApiId::Ka10080, "secret-a", Priority::Screen)]).await;
    let usage = pass_the_first_minute(&rest).await;
    let ids: Vec<_> = usage.trs.iter().map(|tr| tr.api_id).collect();
    assert_eq!(ids, ["au10001", "ka10080", "ka10081"]);
    let text = format!("{usage:?}");
    assert!(!text.contains("secret-") && !text.contains("tok-"), "{text}");
}

type Pending = tokio::task::JoinHandle<Result<(), KiwoomError>>;

fn spawn_call(rest: &KiwoomRest, api: impl Into<Endpoint>, body: &str) -> Pending {
    let (rest, api, body) = (rest.clone(), api.into(), body.to_owned());
    tokio::spawn(async move { tr_call(&rest, api, &body, Priority::Screen).await })
}

async fn leave(pending: Pending) {
    pending.abort();
    let _ = pending.await;
}

fn sent_bodies(fake: &FakeTransport, api: ApiId) -> Vec<String> {
    sent_of(fake, api).into_iter().map(|s| s.body).collect()
}

const SCREEN_TRS: [ApiId; 3] = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10004];

async fn fast_symbol_switch(leave_the_old_symbol: bool) -> (Vec<(String, u64)>, u64) {
    let fake = fake_with(Duration::from_millis(30), |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let mut previous: Vec<Pending> = Vec::new();
    for symbol in 0..15 {
        let current: Vec<Pending> = SCREEN_TRS.iter().map(|api| spawn_call(&rest, *api, &format!("s{symbol:02}"))).collect();
        tokio::task::yield_now().await;
        for old in previous.drain(..) {
            if leave_the_old_symbol {
                leave(old).await;
            } else {
                drop(old);
            }
        }
        previous = current;
        if symbol < 14 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    for last in previous {
        last.await.unwrap().unwrap();
    }
    let done = Instant::now().duration_since(origin).as_millis() as u64;
    let sent = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
    (sent, done)
}

#[tokio::test(start_paused = true)]
async fn probe_fast_symbol_switch_before_and_after_dropping_abandoned_requests() {
    let (kept, kept_done) = fast_symbol_switch(false).await;
    let (dropped, dropped_done) = fast_symbol_switch(true).await;
    for (label, sent, done) in [("버리지 않음", &kept, kept_done), ("떠난 요청 뺌", &dropped, dropped_done)] {
        let last: Vec<_> = sent.iter().filter(|(body, _)| body == "s14").map(|(_, at)| *at).collect();
        println!("빠른 종목 전환 {label}: 전송 {}건, 마지막 종목 전송 {last:?}ms, 마지막 완료 {done}ms", sent.len());
    }
    assert!(kept_done > 2000, "받는 쪽을 버리지 않으면 마지막 완료가 2초를 넘는다: {kept_done}ms");
    assert_eq!(dropped.len(), 12);
    let first_three: Vec<_> = dropped.iter().filter(|(body, _)| body.as_str() < "s03").collect();
    assert_eq!(first_three.len(), 9);
    assert!(dropped.iter().all(|(body, _)| body.as_str() < "s03" || body == "s14"), "4~14번째 종목의 요청은 나가지 않는다: {dropped:?}");
    assert_eq!(dropped.iter().filter(|(body, _)| body == "s14").map(|(_, at)| *at).collect::<Vec<_>>(), [1050; 3]);
    assert_eq!(dropped_done, 1080);
}

async fn full_window_of_ka10080(rest: &KiwoomRest) -> Vec<Pending> {
    let sent = (0..5).map(|i| spawn_call(rest, ApiId::Ka10080, &format!("full{i}"))).collect();
    tokio::task::yield_now().await;
    sent
}

#[tokio::test(start_paused = true)]
async fn a_request_one_window_left_but_another_still_waits_is_sent_for_the_one_that_stays() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    full_window_of_ka10080(&rest).await;
    let leaves = spawn_call(&rest, ApiId::Ka10080, "shared");
    let stays = spawn_call(&rest, ApiId::Ka10080, "shared");
    tokio::time::sleep(Duration::from_millis(100)).await;
    leave(leaves).await;
    stays.await.unwrap().unwrap();
    let shared: Vec<_> = sent_of(&fake, ApiId::Ka10080).into_iter().filter(|s| s.body == "shared").collect();
    assert_eq!(at_ms(&shared, origin), [1050]);
}

#[tokio::test(start_paused = true)]
async fn a_request_whose_waiters_left_after_it_was_sent_is_cleaned_up_and_the_next_one_goes() {
    let fake = fake_with(Duration::from_millis(30), |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let in_flight = spawn_call(&rest, ApiId::Ka10080, "a");
    tokio::time::sleep(Duration::from_millis(10)).await;
    leave(in_flight).await;
    spawn_call(&rest, ApiId::Ka10080, "b").await.unwrap().unwrap();
    assert_eq!(sent_bodies(&fake, ApiId::Ka10080), ["a", "b"]);
    assert_eq!(at_ms(&fake.market_sent(), origin), [0, 10]);
    let again = spawn_call(&rest, ApiId::Ka10080, "a");
    again.await.unwrap().unwrap();
    assert_eq!(sent_bodies(&fake, ApiId::Ka10080), ["a", "b", "a"], "정리됐으니 같은 요청이 새로 나간다");
}

#[tokio::test(start_paused = true)]
async fn a_request_whose_waiters_left_while_it_rests_is_not_sent_again() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let resting = spawn_call(&rest, ApiId::Ka10080, "a");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(fake.market_sent().len(), 1);
    leave(resting).await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(fake.market_sent().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_abandoned_request_does_not_take_a_slot_of_its_tr_window() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let mut staggered = Vec::new();
    for i in 0..5 {
        staggered.push(spawn_call(&rest, ApiId::Ka10001, &format!("w{i}")));
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let abandoned = spawn_call(&rest, ApiId::Ka10001, "abandoned");
    tokio::time::sleep(Duration::from_millis(50)).await;
    let live = spawn_call(&rest, ApiId::Ka10001, "live");
    tokio::time::sleep(Duration::from_millis(50)).await;
    leave(abandoned).await;
    live.await.unwrap().unwrap();
    for done in staggered {
        done.await.unwrap().unwrap();
    }
    let sent = sent_of(&fake, ApiId::Ka10001);
    assert_eq!(sent.iter().map(|s| s.body.as_str()).collect::<Vec<_>>(), ["w0", "w1", "w2", "w3", "w4", "live"]);
    assert_eq!(at_ms(&sent[5..], origin), [1050]);
}

fn spawn_with(rest: &KiwoomRest, api: impl Into<Endpoint>, body: &str, priority: Priority) -> Pending {
    let (rest, api, body) = (rest.clone(), api.into(), body.to_owned());
    tokio::spawn(async move { tr_call(&rest, api, &body, priority).await })
}

async fn finish(pending: Vec<Pending>) {
    for p in pending {
        p.await.unwrap().unwrap();
    }
}

fn sent_at(fake: &FakeTransport, origin: Instant) -> Vec<(String, u64)> {
    fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect()
}

fn timeline(entries: &[(&str, u64)]) -> Vec<(String, u64)> {
    entries.iter().map(|(body, at)| ((*body).to_owned(), *at)).collect()
}

fn backgrounds(rest: &KiwoomRest, count: usize) -> Vec<Pending> {
    (0..count).map(|i| spawn_with(rest, ApiId::Ka10001, &format!("b{i}"), Priority::Background)).collect()
}

#[test]
fn the_reserve_is_two_slots_but_never_the_whole_limit() {
    let reserved: Vec<_> = [5, 4, 3, 2, 1].map(|limit| SendWindow::new(limit).reserved_slots()).into();
    assert_eq!(reserved, [2, 2, 2, 1, 0]);
}

#[tokio::test(start_paused = true)]
async fn background_alone_uses_the_whole_window() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    finish(backgrounds(&rest, 6)).await;
    assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 0, 0, 1050]);
}

#[tokio::test(start_paused = true)]
async fn background_leaves_two_slots_while_the_screen_uses_the_tr() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    finish(backgrounds(&rest, 6)).await;
    assert_eq!(sent_at(&fake, origin), timeline(&[("s", 0), ("b0", 0), ("b1", 0), ("b2", 1050), ("b3", 1050), ("b4", 1050), ("b5", 2100)]));
}

#[tokio::test(start_paused = true)]
async fn screen_requests_use_the_reserved_slots_and_the_third_waits_for_the_window() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    let mut pending = backgrounds(&rest, 6);
    tokio::time::sleep(Duration::from_millis(10)).await;
    pending.extend((0..3).map(|i| spawn_with(&rest, ApiId::Ka10001, &format!("x{i}"), Priority::Screen)));
    finish(pending).await;
    let sent = sent_at(&fake, origin);
    let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
    assert_eq!([at("b0"), at("b1")], [0, 0]);
    assert_eq!([at("x0"), at("x1")], [10, 10], "넣은 시각에 나간다");
    assert_eq!(at("x2"), 1050, "창이 비는 시각에 나간다");
}

#[tokio::test(start_paused = true)]
async fn order_queries_use_the_reserved_slots_too() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    let mut pending = backgrounds(&rest, 4);
    tokio::time::sleep(Duration::from_millis(10)).await;
    pending.extend((0..2).map(|i| spawn_with(&rest, ApiId::Ka10001, &format!("o{i}"), Priority::Order)));
    finish(pending).await;
    let sent = sent_at(&fake, origin);
    let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
    assert_eq!([at("o0"), at("o1")], [10, 10]);
}

#[tokio::test(start_paused = true)]
async fn the_reserve_lifts_ten_seconds_after_the_last_screen_send_and_screen_pays_for_it_once() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    tokio::time::sleep(SCREEN_ACTIVITY_SPAN).await;
    let pending = backgrounds(&rest, 6);
    tokio::time::sleep(Duration::from_millis(10)).await;
    let late_screen = spawn_with(&rest, ApiId::Ka10001, "late", Priority::Screen);
    finish(pending).await;
    late_screen.await.unwrap().unwrap();
    let sent = sent_at(&fake, origin);
    let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
    assert_eq!([at("b0"), at("b1"), at("b2"), at("b3"), at("b4")], [10_000; 5], "10초가 지나면 배경이 다시 5건을 보낸다");
    assert_eq!(at("late"), 11_050, "배경이 5칸을 채운 직후의 화면 요청은 창이 비는 시각까지 기다린다");
}

#[tokio::test(start_paused = true)]
async fn a_reserve_that_ends_before_a_slot_frees_lets_the_request_go_when_it_ends() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    tokio::time::sleep(SCREEN_ACTIVITY_SPAN - Duration::from_millis(100)).await;
    finish(backgrounds(&rest, 4)).await;
    let bodies = sent_at(&fake, origin);
    assert_eq!(bodies, timeline(&[("s", 0), ("b0", 9900), ("b1", 9900), ("b2", 9900), ("b3", 10_000)]));
}

#[tokio::test(start_paused = true)]
async fn lanes_go_screen_then_screen_bulk_then_recovery_then_background() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    finish((0..5).map(|i| spawn_with(&rest, ApiId::Ka10001, &format!("f{i}"), Priority::Screen)).collect()).await;
    tokio::time::sleep(Duration::from_millis(10)).await;
    finish(vec![
        spawn_with(&rest, ApiId::Ka10001, "background", Priority::Background),
        spawn_with(&rest, ApiId::Ka10001, "recovery", Priority::Recovery),
        spawn_with(&rest, ApiId::Ka10001, "bulk", Priority::ScreenBulk),
        spawn_with(&rest, ApiId::Ka10001, "screen", Priority::Screen),
    ])
    .await;
    let sent = sent_at(&fake, origin);
    assert_eq!(sent[5..], timeline(&[("screen", 1050), ("bulk", 1050), ("recovery", 1050), ("background", 2100)])[..]);
}

#[tokio::test(start_paused = true)]
async fn a_screen_request_that_joins_a_waiting_bulk_request_takes_the_reserved_slots() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    let mut pending = backgrounds(&rest, 2);
    tokio::time::sleep(Duration::from_millis(10)).await;
    pending.push(spawn_with(&rest, ApiId::Ka10001, "shared", Priority::ScreenBulk));
    tokio::time::sleep(Duration::from_millis(10)).await;
    pending.push(spawn_with(&rest, ApiId::Ka10001, "shared", Priority::Screen));
    finish(pending).await;
    let shared: Vec<_> = sent_at(&fake, origin).into_iter().filter(|(body, _)| body == "shared").collect();
    assert_eq!(shared, timeline(&[("shared", 20)]));
}

async fn bulk_after_a_limit_response(allowance: u32) -> Vec<u64> {
    let limited = std::sync::atomic::AtomicBool::new(false);
    let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(allowance)) } else { list_ok() });
    let rest = real_rest(&fake).await;
    all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("x{i}"), Priority::Screen)).collect()).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10001, "s", Priority::Screen).await.unwrap();
    finish(backgrounds(&rest, 3)).await;
    let sent = sent_of(&fake, ApiId::Ka10001).into_iter().filter(|s| s.body.starts_with('b')).collect::<Vec<_>>();
    at_ms(&sent, origin)
}

#[tokio::test(start_paused = true)]
async fn the_reserve_follows_a_limit_that_the_response_changed() {
    assert_eq!(bulk_after_a_limit_response(3).await, [1050, 2100, 3150], "유량=3이면 뒤쪽 단계는 창에 1건까지");
    assert_eq!(bulk_after_a_limit_response(2).await, [1050, 2100, 3150], "유량=2면 1건까지");
    assert_eq!(bulk_after_a_limit_response(1).await, [1050, 2100, 3150], "유량=1이면 예약 없이 한도 1건");
    assert_eq!(bulk_after_a_limit_response(4).await, [0, 1050, 1050], "유량=4면 2건까지");
}

async fn total_window_rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, Some(5));
    rest.issue_token().await.unwrap();
    rest
}

const BACKGROUND_TRS: [ApiId; 5] = [ApiId::Ka10081, ApiId::Ka10004, ApiId::Ka10095, ApiId::Ka10003, ApiId::Ka10001];

#[tokio::test(start_paused = true)]
async fn the_total_window_keeps_two_slots_for_screen_sends_on_any_tr() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = total_window_rest(&fake).await;
    let origin = Instant::now();
    tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
    finish(BACKGROUND_TRS.iter().map(|api| spawn_with(&rest, *api, "x", Priority::Background)).collect()).await;
    assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 1050, 1050, 1050]);
}

#[tokio::test(start_paused = true)]
async fn the_total_window_gives_background_all_five_without_screen_sends() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = total_window_rest(&fake).await;
    let origin = Instant::now();
    finish(BACKGROUND_TRS.iter().map(|api| spawn_with(&rest, *api, "x", Priority::Background)).collect()).await;
    assert_eq!(at_ms(&fake.market_sent(), origin), [0; 5]);
}

#[tokio::test(start_paused = true)]
async fn the_spacing_knob_queue_has_no_reserve_but_keeps_the_lane_order() {
    let fake = fake_with(Duration::ZERO, |_| list_ok());
    let rest = settled_rest(&fake, true).await;
    finish(vec![
        spawn_with(&rest, ApiId::Ka10080, "background", Priority::Background),
        spawn_with(&rest, ApiId::Ka10080, "recovery", Priority::Recovery),
        spawn_with(&rest, ApiId::Ka10080, "bulk", Priority::ScreenBulk),
        spawn_with(&rest, ApiId::Ka10080, "screen", Priority::Screen),
    ])
    .await;
    let sent = fake.market_sent();
    assert_eq!(sent.iter().map(|s| s.body.as_str()).collect::<Vec<_>>(), ["screen", "bulk", "recovery", "background"]);
    for w in sent.windows(2) {
        assert_eq!(w[1].at.duration_since(w[0].at), SEND_SPACING);
    }
}

const TRADE_PAGES: usize = 16;

async fn trade_walk_with_a_symbol_switch(later_pages: Priority) -> Vec<(String, u64)> {
    let fake = fake_with(Duration::from_millis(10), |_| list_ok());
    let rest = real_rest(&fake).await;
    let origin = Instant::now();
    let rest = &rest;
    let walk = async {
        for page in 1..=TRADE_PAGES {
            let priority = if page == 1 { Priority::Screen } else { later_pages };
            tr_call(rest, ApiId::Ka10003, &format!("a{page:02}"), priority).await.unwrap();
        }
    };
    let first_page = |body: &'static str, after_ms: u64| async move {
        tokio::time::sleep(Duration::from_millis(after_ms)).await;
        tr_call(rest, ApiId::Ka10003, body, Priority::Screen).await.unwrap();
    };
    tokio::join!(walk, first_page("b01", 300), first_page("c01", 600));
    sent_at(&fake, origin)
}

#[tokio::test(start_paused = true)]
async fn probe_trade_walk_second_pages_before_and_after_screen_bulk() {
    let before = trade_walk_with_a_symbol_switch(Priority::Screen).await;
    let after = trade_walk_with_a_symbol_switch(Priority::ScreenBulk).await;
    for (label, sent) in [("둘째 쪽부터 화면(지금)", &before), ("둘째 쪽부터 화면 뒤쪽", &after)] {
        let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
        println!("체결 연속조회 {label}: A 첫 쪽 {}ms, B 첫 쪽(300ms에 넣음) {}ms, C 첫 쪽(600ms에 넣음) {}ms, A {TRADE_PAGES}쪽 {}ms", at("a01"), at("b01"), at("c01"), at(&format!("a{TRADE_PAGES:02}")));
        println!("체결 연속조회 {label}: 전송 시각 {sent:?}");
    }
    let at = |sent: &[(String, u64)], body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
    assert_eq!([at(&after, "b01"), at(&after, "c01")], [300, 600], "새 동작은 B와 C의 첫 쪽이 넣은 시각에 나간다");
    assert!(at(&before, "b01") >= 1050, "지금 동작은 B의 첫 쪽이 창이 빌 때까지 기다린다: {}ms", at(&before, "b01"));
}

#[tokio::test]
async fn issue_returns_stopped_when_halted_even_if_access_closed_concurrently() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| testing::token(1)));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
    let rest = KiwoomRest::with_send_spacing(Arc::new(fake), auth, clock.clone(), Duration::ZERO);
    rest.set_access(Access::Open);

    let expected_gen = rest.auth().rebind_gen();
    let failure = super::super::error::judge(
        Endpoint::ISSUE,
        200,
        r#"{"return_code":3,"return_msg":"[8050]지정단말기 인증에 실패했습니다"}"#,
    )
    .unwrap_err();
    let _ = rest.auth().halt_in_memory(failure, clock.now());
    rest.set_access(Access::Closed);

    let (tx, rx) = oneshot::channel();
    rest.inner.lock().issue_waiters.push(IssueWaiter { rebind_gen: expected_gen, kind: IssueKind::Plain, reply: tx });
    rest.inner.clone().issue(expected_gen, IssueKind::Plain).await;
    assert!(matches!(rx.await.unwrap(), Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthBlocked));
}

struct GatedIssueTransport {
    first_seen: tokio::sync::Notify,
    first_reply: Mutex<Option<oneshot::Receiver<Result<HttpResponse, TransportError>>>>,
    bodies: Mutex<Vec<String>>,
}

impl Transport for Arc<GatedIssueTransport> {
    fn send(&self, req: HttpRequest) -> futures::future::BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let body = req.body.expose().clone();
        self.bodies.lock().unwrap().push(body.clone());
        let gate = self.first_reply.lock().unwrap().take();
        if let Some(rx) = gate {
            self.first_seen.notify_one();
            Box::pin(async move { rx.await.unwrap() })
        } else {
            let n = if body.contains("KEY-B") { 2 } else { 99 };
            Box::pin(async move { testing::token(n) })
        }
    }
}

#[tokio::test]
async fn stale_key_issue_response_after_rebind_does_not_wake_new_key_waiter() {
    for first_response in [
        testing::token(1),
        status(500, json!({"return_code": 500, "return_msg": "server error"})),
    ] {
        let (tx, rx) = oneshot::channel();
        let transport = Arc::new(GatedIssueTransport {
            first_seen: tokio::sync::Notify::new(),
            first_reply: Mutex::new(Some(rx)),
            bodies: Mutex::new(Vec::new()),
        });
        let auth = KiwoomAuth::new(Secret::new("KEY-A".into()), Secret::new("SEC-A".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::with_send_spacing(Arc::new(transport.clone()), auth, clock.clone(), Duration::ZERO);
        rest.set_access(Access::Open);

        let seen = transport.first_seen.notified();
        let rest_a = rest.clone();
        let task_a = tokio::spawn(async move { rest_a.issue_token().await });
        seen.await;

        rest.auth().rebind(Some((Secret::new("KEY-B".into()), Secret::new("SEC-B".into()), None)));
        let rest_b = rest.clone();
        let task_b = tokio::spawn(async move { rest_b.issue_token().await });
        tokio::task::yield_now().await;

        let _ = tx.send(first_response);

        assert!(matches!(task_a.await.unwrap(), Err(KiwoomError::NotConnected)));
        let gen_b = task_b.await.unwrap().unwrap();
        assert_eq!(gen_b, TokenGen(1));
        let (tok, current_gen) = rest.auth().current(clock.now()).unwrap();
        assert_eq!(tok.expose(), "tok-2");
        assert_eq!(current_gen, TokenGen(1));
        let bodies = transport.bodies.lock().unwrap();
        assert_eq!(bodies.len(), 2);
        assert!(bodies[0].contains("KEY-A"));
        assert!(bodies[1].contains("KEY-B"));
    }
}

#[tokio::test(start_paused = true)]
async fn market_requests_keep_sending_while_issue_is_paused_with_a_valid_token() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let paused = rest.pause_next_issue();
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    paused.arrived().await;
    call_k(&rest, 0, Priority::Screen).await.unwrap();
    assert_eq!(fake.market_sent().len(), 1);
    assert_eq!(fake.market_sent()[0].token.as_deref(), Some("tok-0"));
    assert!(!issue.is_finished());
    paused.release();
    issue.await.unwrap().unwrap();
}

#[tokio::test(start_paused = true)]
async fn closing_access_rejects_queued_market_requests_while_issue_is_on_wire() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let (rest, _guards) = rest_with_saved_token(&fake);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!market.is_finished());
    rest.set_access(Access::Closed);
    assert_eq!(market.await.unwrap().err(), Some(KiwoomError::NotConnected));
    assert_eq!(issue.await.unwrap().err(), Some(KiwoomError::NotConnected));
    assert!(fake.market_sent().is_empty());
    issue_hold.release();
}

#[tokio::test(start_paused = true)]
async fn concurrent_issue_and_market_while_issue_is_on_wire_never_hit_issue_interval() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let rest = rest(&fake);
    let first_issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    let second_issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!first_issue.is_finished());
    assert!(!second_issue.is_finished());
    assert!(!market.is_finished());
    issue_hold.release();
    first_issue.await.unwrap().unwrap();
    second_issue.await.unwrap().unwrap();
    market.await.unwrap().unwrap();
    assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 1);
}

#[tokio::test(start_paused = true)]
async fn blocked_is_none_while_issue_is_on_wire_and_after_success() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let rest = rest(&fake);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    assert_eq!(rest.blocked(), None);
    issue_hold.release();
    issue.await.unwrap().unwrap();
    assert_eq!(rest.blocked(), None);
}

#[tokio::test(start_paused = true)]
async fn blocked_reports_issue_interval_only_after_in_flight_issue_fails() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        if s.api_id == ApiId::Au10001 { Err(TransportError::refused()) } else { list_ok() }
    }));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let rest = rest(&fake);
    let started = rest.inner.clock.now();
    let until = started.plus_secs(MIN_ISSUE_INTERVAL_SECS);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    assert_eq!(rest.blocked(), None);
    issue_hold.release();
    assert!(issue.await.unwrap().is_err());
    assert_eq!(rest.blocked(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
    tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
    assert_eq!(rest.blocked(), None);
}

#[tokio::test(start_paused = true)]
async fn queued_market_requests_wait_while_issue_is_on_wire_and_send_with_new_token() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let (rest, _guards) = rest_with_saved_token(&fake);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(fake.market_sent().is_empty());
    assert!(!market.is_finished());
    issue_hold.release();
    issue.await.unwrap().unwrap();
    market.await.unwrap().unwrap();
    assert_eq!(fake.market_sent().len(), 1);
    assert_eq!(fake.market_sent()[0].token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn superseded_token_8005_after_issue_finishes_retries_with_new_token_without_halting() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { invalid_token() } else { list_ok() })
    }));
    let tr_hold = fake.hold(ApiId::Ka10099.into());
    let (rest, _guards) = rest_with_saved_token(&fake);
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tr_hold.arrived().await;
    rest.issue_token().await.unwrap();
    tr_hold.release();
    market.await.unwrap().unwrap();
    assert!(rest.halted().is_none());
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].token.as_deref(), Some("tok-0"));
    assert_eq!(sent[1].token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn superseded_token_8005_while_issue_is_on_wire_waits_and_retries_with_new_token() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { invalid_token() } else { list_ok() })
    }));
    let tr_hold = fake.hold(ApiId::Ka10099.into());
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let (rest, _guards) = rest_with_saved_token(&fake);
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tr_hold.arrived().await;
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    tr_hold.release();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(fake.market_sent().len(), 1);
    assert!(rest.halted().is_none());
    issue_hold.release();
    issue.await.unwrap().unwrap();
    market.await.unwrap().unwrap();
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].token.as_deref(), Some("tok-0"));
    assert_eq!(sent[1].token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn current_generation_8005_after_superseded_retry_still_halts() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(invalid_token)));
    let tr_hold = fake.hold(ApiId::Ka10099.into());
    let (rest, _guards) = rest_with_saved_token(&fake);
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tr_hold.arrived().await;
    rest.issue_token().await.unwrap();
    tr_hold.release();
    let err = market.await.unwrap().unwrap_err();
    let invalid = Some((Category::TokenInvalid, Some(CodeKey::Rest(8005))));
    assert_eq!(verdict(Some(err)), invalid);
    assert_eq!(verdict(rest.halted()), invalid);
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].token.as_deref(), Some("tok-0"));
    assert_eq!(sent[1].token.as_deref(), Some("tok-1"));
}

#[tokio::test(start_paused = true)]
async fn superseded_token_8005_on_shared_gate_probe_reverts_gate_and_opens_on_retry() {
    let tokens = token_counter();
    let first_fails = AtomicUsize::new(2);
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| {
            if s.token.as_deref() == Some("tok-0") {
                if first_fails.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
                    unavailable()
                } else {
                    invalid_token()
                }
            } else {
                list_ok()
            }
        })
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &err), Some(30));
    tokio::time::sleep(Duration::from_secs(30)).await;
    let tr_hold = fake.hold(ApiId::Ka10099.into());
    let probe = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 1, Priority::Screen).await })
    };
    tr_hold.arrived().await;
    rest.issue_token().await.unwrap();
    tr_hold.release();
    probe.await.unwrap().unwrap();
    assert!(rest.gate_until().is_none());
    assert!(rest.gates().shared.is_none());
    assert!(rest.halted().is_none());
}

#[tokio::test(start_paused = true)]
async fn superseded_token_8005_on_path_gate_probe_reverts_gate_and_opens_on_retry() {
    let tokens = token_counter();
    let first_unknown = AtomicUsize::new(1);
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| {
            if s.token.as_deref() == Some("tok-0") {
                if first_unknown.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
                    ok(json!({"return_code": 1, "return_msg": "알 수 없음"}), None)
                } else {
                    invalid_token()
                }
            } else {
                list_ok()
            }
        })
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
    assert_eq!(gated_for(&rest, &err), Some(30));
    assert_eq!(rest.gates().paths.len(), 1);
    tokio::time::sleep(Duration::from_secs(30)).await;
    let tr_hold = fake.hold(ApiId::Ka10099.into());
    let probe = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 1, Priority::Screen).await })
    };
    tr_hold.arrived().await;
    rest.issue_token().await.unwrap();
    tr_hold.release();
    probe.await.unwrap().unwrap();
    assert!(rest.gates().paths.is_empty());
    assert!(rest.halted().is_none());
}

#[tokio::test(start_paused = true)]
async fn failed_issue_while_valid_token_exists_sends_queued_market_request_with_old_token() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        if s.api_id == ApiId::Au10001 { Err(TransportError::refused()) } else { list_ok() }
    }));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let (rest, _guards) = rest_with_saved_token(&fake);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(fake.market_sent().is_empty());
    issue_hold.release();
    assert!(issue.await.unwrap().is_err());
    market.await.unwrap().unwrap();
    let sent = fake.market_sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].token.as_deref(), Some("tok-0"));
}

#[tokio::test(start_paused = true)]
async fn failed_issue_without_usable_token_fails_queued_market_requests() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        if s.api_id == ApiId::Au10001 { Err(TransportError::refused()) } else { list_ok() }
    }));
    let issue_hold = fake.hold(Endpoint::ISSUE);
    let rest = rest(&fake);
    let issue = {
        let rest = rest.clone();
        tokio::spawn(async move { rest.issue_token().await })
    };
    issue_hold.arrived().await;
    let market = {
        let rest = rest.clone();
        tokio::spawn(async move { call_k(&rest, 0, Priority::Screen).await })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    issue_hold.release();
    let issue_err = issue.await.unwrap().unwrap_err();
    let market_err = market.await.unwrap().unwrap_err();
    assert_eq!(issue_err, market_err);
    assert_eq!(category(Some(market_err)), Some(Category::Transient));
    assert!(fake.market_sent().is_empty());
}

#[tokio::test(start_paused = true)]
async fn dropping_issue_slot_without_finish_resets_issue_to_idle_and_allows_next_issue() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let rest = rest(&fake);
    {
        let _slot = IssueSlot(rest.inner.clone());
        rest.inner.lock().issue = IssueRun::OnWire { rebind_gen: 0 };
    }
    assert!(rest.inner.lock().issue == IssueRun::Idle);
    let token_gen = rest.issue_token().await.unwrap();
    assert_eq!(token_gen, TokenGen(1));
    assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 1);
}

#[tokio::test(start_paused = true)]
async fn halted_issue_keeps_waiter_until_finish_issue_completes() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| testing::token(1)));
    let rest = rest(&fake);
    let hold = rest.hold_queue();
    let expected_gen = rest.auth().rebind_gen();
    let failure = crate::kiwoom::error::judge(
        Endpoint::ISSUE,
        200,
        r#"{"return_code":3,"return_msg":"[8050]지정단말기 인증에 실패했습니다"}"#,
    )
    .unwrap_err();
    let _ = rest.auth().halt_in_memory(failure, rest.inner.clock.now());
    let slot = IssueSlot(rest.inner.clone());
    let (tx, mut rx) = oneshot::channel();
    {
        let mut q = rest.inner.lock();
        slot.on_wire(&mut q, expected_gen);
        q.issue_waiters.push(IssueWaiter { rebind_gen: expected_gen, kind: IssueKind::Plain, reply: tx });
        q.held = false;
    }
    assert!(matches!(rest.inner.next_step(), super::dispatch::Step::Idle));
    assert_eq!(rest.inner.lock().issue_waiters.len(), 1);
    assert!(rx.try_recv().is_err());

    let q = rest.inner.lock();
    rest.inner.finish_issue_locked(slot, q, expected_gen, &Ok(TokenGen(1)));
    assert!(rest.inner.lock().issue == IssueRun::Idle);
    assert!(matches!(rx.try_recv(), Ok(Err(KiwoomError::Stopped(f))) if f.category() == Category::AuthBlocked));
    drop(hold);
}

#[tokio::test(start_paused = true)]
async fn background_burst_across_four_trs_measures_dispatch_work() {
    let tokens = token_counter();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let trs = [ApiId::Ka10003, ApiId::Ka10095, ApiId::Ka10099, ApiId::Ka10001];
    let hold = rest.hold_queue();
    let mut calls = Vec::with_capacity(200);
    for i in 0..50 {
        for &api in &trs {
            let rest = rest.clone();
            calls.push(tokio::spawn(async move { tr_call(&rest, api, &format!("b-{i:02}"), Priority::Background).await }));
        }
    }
    while trs.iter().any(|&tr| rest.queue_depth(tr).queued < 50) {
        tokio::task::yield_now().await;
    }
    drop(hold);
    for call in calls {
        call.await.unwrap().unwrap();
    }
    assert_eq!(fake.market_sent().len(), 200);
    let (job_visits, window_evals) = rest.dispatch_metrics();
    assert_eq!((job_visits, window_evals), (45600, 892));
}

#[tokio::test(start_paused = true)]
async fn mixed_priority_tr_rate_limit_and_abandoned_script_preserves_sent_order() {
    let tokens = token_counter();
    let limited = AtomicUsize::new(0);
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
        tokens(s).unwrap_or_else(|| {
            if s.body == "k80-s1" && limited.fetch_add(1, Ordering::SeqCst) == 0 {
                rate_limited()
            } else {
                list_ok()
            }
        })
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let hold = rest.hold_queue();
    let spec = [
        (ApiId::Ka10003, "k80-bg0", Priority::Background, false),
        (ApiId::Ka10095, "k81-bg0", Priority::Background, false),
        (ApiId::Ka10003, "k80-ab0", Priority::Screen, true),
        (ApiId::Ka10003, "k80-s0", Priority::Screen, false),
        (ApiId::Ka10003, "k80-s1", Priority::Screen, false),
        (ApiId::Ka10003, "k80-s2", Priority::Screen, false),
        (ApiId::Ka10003, "k80-s3", Priority::Screen, false),
        (ApiId::Ka10003, "k80-s4", Priority::Screen, false),
        (ApiId::Ka10003, "k80-s5", Priority::Screen, false),
        (ApiId::Ka10099, "k99-ord0", Priority::Order, false),
        (ApiId::Ka10001, "k01-sb0", Priority::ScreenBulk, false),
        (ApiId::Ka10095, "k81-ab0", Priority::Recovery, true),
        (ApiId::Ka10095, "k81-rec0", Priority::Recovery, false),
        (ApiId::Ka10003, "k80-rec0", Priority::Recovery, false),
        (ApiId::Ka10099, "k99-ab0", Priority::Background, true),
        (ApiId::Ka10099, "k99-bg0", Priority::Background, false),
        (ApiId::Ka10001, "k01-bg0", Priority::Background, false),
        (ApiId::Ka10003, "k80-bg1", Priority::Background, false),
    ];
    let mut live = Vec::new();
    let mut abandoned = Vec::new();
    for (api, body, priority, drop_it) in spec {
        let rest = rest.clone();
        let handle = tokio::spawn(async move { tr_call(&rest, api, body, priority).await });
        if drop_it {
            abandoned.push(handle);
        } else {
            live.push(handle);
        }
    }
    let expected_queued = [(ApiId::Ka10003, 10), (ApiId::Ka10095, 3), (ApiId::Ka10099, 3), (ApiId::Ka10001, 2)];
    while expected_queued.iter().any(|&(tr, n)| rest.queue_depth(tr).queued < n) {
        tokio::task::yield_now().await;
    }
    for handle in abandoned {
        handle.abort();
        let _ = handle.await;
    }
    while rest.queue_depth(ApiId::Ka10003).abandoned
        + rest.queue_depth(ApiId::Ka10095).abandoned
        + rest.queue_depth(ApiId::Ka10099).abandoned
        + rest.queue_depth(ApiId::Ka10001).abandoned
        < 3
    {
        tokio::task::yield_now().await;
    }
    drop(hold);
    for handle in live {
        handle.await.unwrap().unwrap();
    }
    let sent = fake.market_sent();
    let sent_order: Vec<(ApiId, &str)> = sent.iter().map(|s| (s.api_id.market().unwrap(), s.body.as_str())).collect();
    let expected = [
        (ApiId::Ka10099, "k99-ord0"),
        (ApiId::Ka10003, "k80-s0"),
        (ApiId::Ka10003, "k80-s1"),
        (ApiId::Ka10003, "k80-s2"),
        (ApiId::Ka10003, "k80-s3"),
        (ApiId::Ka10003, "k80-s4"),
        (ApiId::Ka10001, "k01-sb0"),
        (ApiId::Ka10095, "k81-rec0"),
        (ApiId::Ka10095, "k81-bg0"),
        (ApiId::Ka10099, "k99-bg0"),
        (ApiId::Ka10001, "k01-bg0"),
        (ApiId::Ka10003, "k80-s1"),
        (ApiId::Ka10003, "k80-s5"),
        (ApiId::Ka10003, "k80-rec0"),
        (ApiId::Ka10003, "k80-bg0"),
        (ApiId::Ka10003, "k80-bg1"),
    ];
    assert_eq!(sent_order, expected);
}

fn saved_token_value(file: &crate::kiwoom::token_file::TokenFile) -> Option<String> {
    file.load().unwrap().unwrap().token.map(|token| token.value)
}

struct Revocable {
    rest: KiwoomRest,
    fake: Arc<FakeTransport>,
    file: crate::kiwoom::token_file::TokenFile,
    in_file_when_sent: Arc<Mutex<Vec<Option<String>>>>,
    _guards: Guards,
}

fn revocable(answer: impl Fn() -> Result<HttpResponse, TransportError> + Send + Sync + 'static) -> Revocable {
    use crate::kiwoom::token_file::{Saved, SavedToken, credential_id, testing::temp_token_file};
    let start = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0);
    let (dir, lock, file) = temp_token_file();
    let token = SavedToken { value: "tok-0".into(), expires_dt: "20991231000000".into(), issued_at: start.unix() - 3600 };
    file.save(&Saved { credential: Some(credential_id("k")), token: Some(token), last_request_at: start.unix() - 3600, ..Saved::default() }).unwrap();
    let in_file_when_sent: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
    let (watched, seen) = (file.clone(), in_file_when_sent.clone());
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |_| {
        seen.lock().unwrap().push(saved_token_value(&watched));
        answer()
    }));
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file.clone()));
    Revocable { rest: KiwoomRest::new(Arc::new(fake.clone()), auth, Clock::fake(start)), fake, file, in_file_when_sent, _guards: (dir, lock) }
}

fn revoked() -> Result<HttpResponse, TransportError> {
    ok(json!({"return_code": 0, "return_msg": "정상"}), None)
}

fn reopened(file: &crate::kiwoom::token_file::TokenFile) -> KiwoomAuth {
    KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file.clone()))
}

#[tokio::test(start_paused = true)]
async fn a_revoke_saves_a_file_without_the_token_before_the_request_leaves() {
    let Revocable { rest, fake, file, in_file_when_sent, _guards } = revocable(revoked);
    let saved_before = file.load().unwrap().unwrap().last_request_at;
    rest.revoke_token().await.unwrap();
    let sent = fake.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0].api_id, sent[0].token.clone()), (Endpoint::REVOKE, None));
    assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0].body).unwrap(), json!({"appkey": "k", "secretkey": "s", "token": "tok-0"}));
    assert_eq!(*in_file_when_sent.lock().unwrap(), [None], "요청이 나갈 때 파일에는 이미 토큰이 없다");
    assert_eq!(file.load().unwrap().unwrap().last_request_at, saved_before, "폐기는 발급 간격을 건드리지 않는다");
    assert!(rest.auth().current(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0)).is_none());
    rest.revoke_token().await.unwrap();
    assert_eq!(fake.sent().len(), 1, "가진 토큰이 없으면 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_revoke_whose_file_cannot_be_saved_sends_nothing_and_keeps_the_token() {
    use std::os::unix::fs::PermissionsExt;
    let Revocable { rest, fake, file, _guards, .. } = revocable(revoked);
    let folder = file.path().parent().unwrap().to_owned();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    let error = rest.revoke_token().await.unwrap_err();
    assert!(matches!(error, KiwoomError::TokenFile(_)), "{error:?}");
    assert!(fake.sent().is_empty());
    assert!(rest.auth().current(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0)).is_some());
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_token_file_reopened_after_an_interrupted_revoke_has_no_token() {
    let Revocable { rest, fake, file, _guards, .. } = revocable(revoked);
    let held = fake.hold(Endpoint::REVOKE);
    let revoking = tokio::spawn({
        let rest = rest.clone();
        async move { rest.revoke_token().await }
    });
    held.arrived().await;
    revoking.abort();
    let _ = revoking.await;
    let now = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0);
    let auth = reopened(&file);
    assert!(auth.current(now).is_none() && auth.needs_issue(now));
    assert_eq!(saved_token_value(&file), None);
}

#[tokio::test(start_paused = true)]
async fn a_revoke_answered_with_8005_is_done_because_the_token_is_already_dead() {
    let Revocable { rest, file, _guards, .. } = revocable(invalid_token);
    rest.revoke_token().await.unwrap();
    assert!(rest.halted().is_none());
    assert_eq!(saved_token_value(&file), None);
}

#[tokio::test(start_paused = true)]
async fn a_revoke_answered_with_8050_halts_the_key_and_records_it() {
    let Revocable { rest, fake, file, _guards, .. } = revocable(|| ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}), None));
    let error = rest.revoke_token().await.unwrap_err();
    assert!(matches!(error, KiwoomError::Stopped(_)), "{error:?}");
    assert!(reopened(&file).halted().is_some_and(|halt| halt.is_8050()), "다시 열어도 멈춰 있다");
    assert_eq!(fake.sent().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_revoke_that_gets_no_usable_answer_is_an_error_and_is_not_resent_or_gated() {
    let Revocable { rest, fake, _guards, .. } = revocable(|| Err(TransportError::refused()));
    let error = rest.revoke_token().await.unwrap_err();
    assert!(matches!(error, KiwoomError::Failed(_)), "{error:?}");
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert_eq!(fake.sent().len(), 1);
    assert!(rest.halted().is_none() && rest.gate_until().is_none() && rest.stopped(Endpoint::REVOKE).is_none());
}

fn revocable_tokens() -> Arc<FakeTransport> {
    let tokens = token_counter();
    Arc::new(FakeTransport::new(Duration::from_millis(100), move |s| if s.api_id == Endpoint::REVOKE { revoked() } else { tokens(s).unwrap_or_else(list_ok) }))
}

fn sent_apis(fake: &FakeTransport) -> Vec<(Endpoint, Option<String>)> {
    fake.sent().into_iter().map(|s| (s.api_id, s.token)).collect()
}

#[tokio::test(start_paused = true)]
async fn a_renewal_holds_queued_requests_until_the_new_token_and_issues_only_after_the_revoke_is_answered() {
    let fake = revocable_tokens();
    let (rest, _guards) = rest_with_saved_token(&fake);
    let revoke = fake.hold(Endpoint::REVOKE);
    let renewal = tokio::spawn({
        let rest = rest.clone();
        async move { rest.renew_token().await }
    });
    revoke.arrived().await;
    let order = tokio::spawn({
        let rest = rest.clone();
        async move { call_k(&rest, 0, Priority::Order).await.map(drop) }
    });
    let other_issue = tokio::spawn({
        let rest = rest.clone();
        async move { rest.issue_token().await }
    });
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(sent_apis(&fake), [(Endpoint::REVOKE, None)]);
    revoke.release();
    let renewed = renewal.await.unwrap().unwrap();
    assert_eq!(other_issue.await.unwrap().unwrap(), renewed);
    order.await.unwrap().unwrap();
    assert_eq!(sent_apis(&fake), [(Endpoint::REVOKE, None), (Endpoint::ISSUE, None), (ApiId::Ka10099.into(), Some("tok-1".into()))]);
}

#[tokio::test(start_paused = true)]
async fn an_order_answered_8005_because_its_token_was_revoked_is_sent_again_with_the_new_token() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |s| match (s.api_id, s.token.as_deref()) {
        (Endpoint::REVOKE, _) => revoked(),
        (Endpoint::ISSUE, _) => token(1),
        (_, Some("tok-0")) => invalid_token(),
        _ => list_ok(),
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let in_flight = fake.hold(ApiId::Ka10099.into());
    let order = tokio::spawn({
        let rest = rest.clone();
        async move { call_k(&rest, 0, Priority::Order).await.map(drop) }
    });
    in_flight.arrived().await;
    rest.renew_token().await.unwrap();
    in_flight.release();
    order.await.unwrap().unwrap();
    let tokens: Vec<_> = fake.market_sent().into_iter().map(|s| s.token.unwrap()).collect();
    assert_eq!(tokens, ["tok-0", "tok-1"]);
    assert!(rest.halted().is_none());
}

#[tokio::test(start_paused = true)]
async fn a_late_8005_for_a_revoked_token_does_not_halt_the_key_when_the_issue_failed() {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |s| match s.api_id {
        Endpoint::REVOKE => revoked(),
        Endpoint::ISSUE => Err(TransportError::refused()),
        _ => invalid_token(),
    }));
    let (rest, _guards) = rest_with_saved_token(&fake);
    let in_flight = fake.hold(ApiId::Ka10099.into());
    let query = tokio::spawn({
        let rest = rest.clone();
        async move { call_k(&rest, 0, Priority::Screen).await.map(drop) }
    });
    in_flight.arrived().await;
    let failed = rest.renew_token().await.unwrap_err();
    assert!(failed.retry_at().is_some(), "{failed:?}");
    in_flight.release();
    let answer = query.await.unwrap().unwrap_err();
    assert!(matches!(answer, KiwoomError::Gated { .. }), "{answer:?}");
    assert!(rest.halted().is_none());
    assert_eq!(fake.market_sent().len(), 1, "폐기한 토큰을 다시 보내지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_renewal_inside_the_issue_interval_revokes_nothing() {
    let fake = revocable_tokens();
    let rest = rest(&fake);
    rest.issue_token().await.unwrap();
    let error = rest.renew_token().await.unwrap_err();
    assert!(matches!(error, KiwoomError::Gated { cause: GateCause::IssueInterval, .. }), "{error:?}");
    assert_eq!(sent_apis(&fake), [(Endpoint::ISSUE, None)]);
    call_k(&rest, 0, Priority::Screen).await.unwrap();
}
