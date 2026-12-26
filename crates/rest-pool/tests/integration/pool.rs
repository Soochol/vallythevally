use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, StockCode, Venue};
use futures::future::{BoxFuture, join_all};
use rest_pool::{CoolingCause, Health, LaneId, PoolError, PoolSettings, RestPool};
use broker_io::kiwoom::api::{StockList, StockQuotes};
use broker_io::kiwoom::rest::{ContKey, KiwoomError, MergeScope, Priority};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use super::support::{clock_on, pool_of, token_of, token_path, unpaced_pool_of, write_token, write_token_file};
use tokio::time::{Instant, sleep};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reply {
    Answer,
    Continues,
    ServerError,
    TokenInvalid,
    AuthBlocked,
    BadRequest,
    Unsupported,
    Malformed,
    Maintenance,
}

#[derive(Debug, Clone)]
struct Sent {
    token: String,
    cont: Option<String>,
    at: Instant,
}

struct FakeKiwoom {
    replies: Mutex<HashMap<String, Reply>>,
    sent: Mutex<Vec<Sent>>,
    latency: Duration,
    slow: Mutex<HashMap<String, Duration>>,
    revoked: Arc<Mutex<HashSet<String>>>,
}

impl FakeKiwoom {
    fn reply(&self, token: &str, reply: Reply) {
        self.replies.lock().unwrap().insert(token.to_owned(), reply);
    }

    fn slow_down(&self, token: &str, latency: Duration) {
        self.slow.lock().unwrap().insert(token.to_owned(), latency);
    }

    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }

    fn sent_by_token(&self) -> BTreeMap<String, usize> {
        let mut counts = BTreeMap::new();
        for sent in self.sent() {
            *counts.entry(sent.token).or_insert(0) += 1;
        }
        counts
    }
}

fn respond(status: u16, body: serde_json::Value, next: Option<&str>) -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse { status, next_key: next.map(str::to_owned), body: body.to_string() })
}

impl Transport for FakeKiwoom {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let token = req.token.map(|token| token.expose().clone()).unwrap_or_default();
        let reply = self.replies.lock().unwrap().get(&token).copied().unwrap_or(Reply::Answer);
        let req_token = token.clone();
        self.sent.lock().unwrap().push(Sent { token, cont: req.cont.map(|cont| cont.as_str().to_owned()), at: Instant::now() });
        let answer = serde_json::json!({"return_code": 0, "return_msg": "정상", "atn_stk_infr": []});
        let response = match reply {
            Reply::Answer => respond(200, answer, None),
            Reply::Continues => respond(200, answer, Some("next-1")),
            Reply::ServerError => respond(500, serde_json::json!({"return_code": 1, "return_msg": "합성 서버 오류"}), None),
            Reply::TokenInvalid => respond(200, serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}), None),
            Reply::AuthBlocked => respond(200, serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}), None),
            Reply::Unsupported => respond(200, serde_json::json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"}), None),
            Reply::Malformed => respond(200, serde_json::json!({"weird": 1}), None),
            Reply::Maintenance => Ok(HttpResponse { status: 200, next_key: None, body: "<html><body>시스템 점검 중입니다</body></html>".to_owned() }),
            Reply::BadRequest => respond(200, serde_json::json!({"return_code": 2, "return_msg": "입력 값 오류[1511:필수 입력 값에 값이 존재하지 않습니다]"}), None),
        };
        let latency = self.slow.lock().unwrap().get(&req_token).copied().unwrap_or(self.latency);
        let revoked = self.revoked.clone();
        Box::pin(async move {
            sleep(latency).await;
            if revoked.lock().unwrap().contains(&req_token) {
                return respond(200, serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}), None);
            }
            response
        })
    }
}

struct Harness {
    root: tempfile::TempDir,
    pool: Arc<RestPool>,
    kiwoom: Arc<FakeKiwoom>,
    clock: market_time::Clock,
}

impl Harness {
    fn start(lanes: usize, latency: Duration, settings: PoolSettings) -> Harness {
        let root = tempfile::tempdir().unwrap();
        let kiwoom = Arc::new(FakeKiwoom { replies: Mutex::default(), sent: Mutex::default(), latency, slow: Mutex::default(), revoked: Arc::default() });
        let clock = clock_on(KstDate::new(2026, 12, 2).unwrap());
        let pool = Arc::new(pool_of(root.path(), lanes, true, kiwoom.clone(), clock.clone(), settings));
        Harness { root, pool, kiwoom, clock }
    }

    fn opened(lanes: usize, latency: Duration, settings: PoolSettings) -> Harness {
        let harness = Harness::start(lanes, latency, settings);
        harness.pool.refresh_tokens();
        harness
    }

    fn opened_unpaced(lanes: usize, latency: Duration, settings: PoolSettings) -> Harness {
        let root = tempfile::tempdir().unwrap();
        let kiwoom = Arc::new(FakeKiwoom { replies: Mutex::default(), sent: Mutex::default(), latency, slow: Mutex::default(), revoked: Arc::default() });
        let clock = clock_on(KstDate::new(2026, 12, 2).unwrap());
        let pool = Arc::new(unpaced_pool_of(root.path(), lanes, true, kiwoom.clone(), clock.clone(), settings));
        pool.refresh_tokens();
        Harness { root, pool, kiwoom, clock }
    }

    fn health(&self, lane: usize) -> Health {
        self.pool.report()[lane].health
    }

    async fn call(&self) -> Result<LaneId, PoolError> {
        quote(&self.pool).await
    }
}

fn request() -> StockQuotes {
    request_for(5930)
}

fn request_for(code: usize) -> StockQuotes {
    StockQuotes::new(&[StockCode::parse(&format!("{code:06}")).unwrap()], Venue::Combined).unwrap()
}

async fn quote(pool: &RestPool) -> Result<LaneId, PoolError> {
    pool.call(&request(), Priority::Screen, MergeScope::default()).await.map(|page| page.lane)
}

fn spawn_calls(pool: &Arc<RestPool>, count: usize) -> Vec<tokio::task::JoinHandle<Result<LaneId, PoolError>>> {
    (0..count)
        .map(|index| {
            let pool = pool.clone();
            tokio::spawn(async move { pool.call(&request_for(100 + index), Priority::Screen, MergeScope::default()).await.map(|page| page.lane) })
        })
        .collect()
}

fn remove_token(root: &std::path::Path, lane: usize) {
    std::fs::remove_file(token_path(root, lane)).unwrap();
}

const QUICK: Duration = Duration::from_millis(40);

#[tokio::test(start_paused = true)]
async fn no_lane_answers_before_the_token_files_are_read_and_each_lane_then_sends_its_own_token() {
    let harness = Harness::start(3, QUICK, PoolSettings::default());
    assert_eq!(harness.call().await, Err(PoolError::NoToken));
    assert_eq!(harness.pool.outage(), Some(PoolError::NoToken));
    assert!(harness.kiwoom.sent().is_empty());
    harness.pool.refresh_tokens();
    for _ in 0..3 {
        harness.call().await.unwrap();
    }
    let tokens: HashSet<String> = harness.kiwoom.sent().into_iter().map(|sent| sent.token).collect();
    assert_eq!(tokens, (0..3).map(token_of).collect::<HashSet<_>>());
}

#[tokio::test(start_paused = true)]
async fn concurrent_requests_go_to_the_lane_with_the_fewest_in_flight() {
    let harness = Harness::opened(10, Duration::from_secs(2), PoolSettings::default());
    for call in join_all(spawn_calls(&harness.pool, 10)).await {
        call.unwrap().unwrap();
    }
    let counts = harness.kiwoom.sent_by_token();
    assert_eq!(counts.len(), 10, "{counts:?}");
    assert!(counts.values().all(|count| *count == 1), "{counts:?}");
}

#[tokio::test(start_paused = true)]
async fn fifty_requests_leave_at_once_five_per_lane_and_the_fifty_first_waits_for_its_lanes_window() {
    let harness = Harness::opened(10, Duration::from_secs(3), PoolSettings::default());
    let started = Instant::now();
    let calls = spawn_calls(&harness.pool, 51);
    sleep(Duration::from_millis(100)).await;
    let sent = harness.kiwoom.sent();
    assert_eq!(sent.len(), 50, "창 안의 50건은 기다리지 않는다");
    assert!(sent.iter().all(|sent| sent.at - started < Duration::from_millis(100)));
    assert!(harness.kiwoom.sent_by_token().values().all(|count| *count == 5), "{:?}", harness.kiwoom.sent_by_token());
    for call in join_all(calls).await {
        call.unwrap().unwrap();
    }
    let last = harness.kiwoom.sent().last().unwrap().at - started;
    assert!(last >= Duration::from_millis(1050), "51번째는 그 차선의 창이 빈 뒤에 나간다: {last:?}");
    assert!(harness.pool.report().iter().all(|lane| lane.in_flight == 0));
}

#[tokio::test(start_paused = true)]
async fn server_errors_hand_the_request_to_another_lane_and_cool_the_failing_lane() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::ServerError);
    harness.call().await.unwrap();
    let tokens: Vec<String> = harness.kiwoom.sent().into_iter().map(|sent| sent.token).collect();
    assert_eq!(tokens.first(), Some(&token_of(0)));
    assert_eq!(tokens.last(), Some(&token_of(1)));
    assert!(matches!(harness.health(0), Health::Cooling { .. }), "{:?}", harness.health(0));
    let before = harness.kiwoom.sent().len();
    for _ in 0..5 {
        harness.call().await.unwrap();
    }
    let after: Vec<String> = harness.kiwoom.sent()[before..].iter().map(|sent| sent.token.clone()).collect();
    assert!(after.iter().all(|token| *token == token_of(1)), "식는 동안에는 그 차선을 고르지 않는다: {after:?}");
}

#[tokio::test(start_paused = true)]
async fn a_rejected_token_closes_only_its_lane_until_the_daemon_replaces_the_token_file() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::TokenInvalid);
    harness.call().await.expect("8005를 받은 요청은 다른 차선에서 답한다");
    assert_eq!(harness.health(0), Health::NoToken);
    assert_eq!(harness.health(1), Health::Open);
    harness.pool.refresh_tokens();
    assert_eq!(harness.health(0), Health::NoToken, "토큰 파일이 그대로면 닫힌 채 둔다");
    let before = harness.kiwoom.sent().len();
    for _ in 0..4 {
        harness.call().await.unwrap();
    }
    assert!(harness.kiwoom.sent()[before..].iter().all(|sent| sent.token == token_of(1)));

    write_token(harness.root.path(), 0, "FAKE-TOKEN-lane-0-reissued");
    harness.pool.refresh_tokens();
    assert_eq!(harness.health(0), Health::Open);
    let before = harness.kiwoom.sent().len();
    for _ in 0..4 {
        harness.call().await.unwrap();
    }
    assert!(harness.kiwoom.sent()[before..].iter().any(|sent| sent.token == "FAKE-TOKEN-lane-0-reissued"));
}

#[tokio::test(start_paused = true)]
async fn a_call_in_flight_when_its_token_is_revoked_is_answered_by_another_lane_and_the_lane_reopens_with_the_new_token() {
    for seen_before_the_answer in [false, true] {
        let harness = Harness::opened(2, Duration::from_secs(2), PoolSettings::default());
        let calling = tokio::spawn({
            let pool = harness.pool.clone();
            async move { quote(&pool).await }
        });
        sleep(Duration::from_millis(100)).await;
        assert_eq!(harness.kiwoom.sent().last().unwrap().token, token_of(0));
        write_token_file(harness.root.path(), 0, None);
        harness.kiwoom.revoked.lock().unwrap().insert(token_of(0));
        if seen_before_the_answer {
            harness.pool.refresh_tokens();
        }
        calling.await.unwrap().expect("8005를 받은 조회는 다른 차선에서 답한다");
        assert_eq!(harness.kiwoom.sent().last().unwrap().token, token_of(1), "{seen_before_the_answer}");
        assert_eq!(harness.health(0), Health::NoToken, "{seen_before_the_answer}");
        harness.pool.refresh_tokens();
        assert_eq!(harness.health(0), Health::NoToken, "{seen_before_the_answer}");
        write_token(harness.root.path(), 0, "FAKE-TOKEN-lane-0-rotated");
        harness.pool.refresh_tokens();
        assert_eq!(harness.health(0), Health::Open, "{seen_before_the_answer}");
        for _ in 0..4 {
            harness.call().await.unwrap();
        }
        assert!(harness.kiwoom.sent().iter().any(|sent| sent.token == "FAKE-TOKEN-lane-0-rotated"), "{seen_before_the_answer}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_request_the_server_calls_invalid_is_returned_without_trying_another_lane() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::BadRequest);
    let error = harness.call().await.unwrap_err();
    assert!(matches!(error, PoolError::Kiwoom(KiwoomError::Failed(_))), "{error:?}");
    assert_eq!(harness.kiwoom.sent().len(), 1);
    assert_eq!(harness.health(0), Health::Open, "요청 탓이라 차선은 그대로다");
}

#[tokio::test(start_paused = true)]
async fn an_auth_blocked_lane_halts_for_good_and_the_request_is_answered_elsewhere() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::AuthBlocked);
    harness.call().await.unwrap();
    assert_eq!(harness.health(0), Health::Halted);
    write_token(harness.root.path(), 0, "FAKE-TOKEN-lane-0-after-8050");
    harness.pool.refresh_tokens();
    assert_eq!(harness.health(0), Health::Halted);
}

#[tokio::test(start_paused = true)]
async fn when_every_open_lane_is_full_the_pool_answers_busy_and_without_tokens_no_token() {
    let harness = Harness::opened(2, Duration::from_secs(5), PoolSettings { max_in_flight_per_lane: 1, ..PoolSettings::default() });
    let calls = spawn_calls(&harness.pool, 2);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.call().await, Err(PoolError::Busy));
    for call in join_all(calls).await {
        call.unwrap().unwrap();
    }
    for lane in 0..2 {
        remove_token(harness.root.path(), lane);
    }
    harness.pool.refresh_tokens();
    assert_eq!(harness.call().await, Err(PoolError::NoToken));
}

fn cooling_until(harness: &Harness) -> Vec<domain::KstTime> {
    harness
        .pool
        .report()
        .iter()
        .map(|lane| match lane.health {
            Health::Cooling { until } => until,
            health => panic!("식는 중이어야 한다: {health:?}"),
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn when_every_lane_cools_the_pool_says_so_with_the_earliest_retry_time_and_not_as_no_token() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::ServerError);
    }
    let first = harness.call().await;
    let until = cooling_until(&harness).into_iter().min().unwrap();
    assert_eq!(first, Err(PoolError::Cooling { until }), "두 차선이 모두 실패한 요청도 풀 상태로 답한다");
    assert_eq!(harness.call().await, Err(PoolError::Cooling { until }));
    assert_eq!(harness.pool.outage(), Some(PoolError::Cooling { until }));
}

#[tokio::test(start_paused = true)]
async fn a_lane_losing_its_token_while_the_other_lane_cools_reports_the_pool_cooling_not_no_token() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::ServerError);
    harness.call().await.unwrap();
    harness.kiwoom.reply(&token_of(1), Reply::TokenInvalid);
    let error = harness.call().await.unwrap_err();
    let outage = harness.pool.outage();
    assert!(matches!(outage, Some(PoolError::Cooling { .. })), "{outage:?}");
    assert_eq!(Some(error), outage, "요청이 받은 오류와 풀 상태가 같다");
}

#[tokio::test(start_paused = true)]
async fn a_lane_losing_its_token_while_the_other_lane_is_full_answers_busy_not_not_connected() {
    let harness = Harness::opened(2, QUICK, PoolSettings { max_in_flight_per_lane: 1, ..PoolSettings::default() });
    harness.kiwoom.slow_down(&token_of(0), Duration::from_secs(5));
    let occupying = spawn_calls(&harness.pool, 1);
    sleep(Duration::from_millis(10)).await;
    harness.kiwoom.reply(&token_of(1), Reply::TokenInvalid);
    assert_eq!(harness.call().await, Err(PoolError::Busy));
    assert_eq!(harness.pool.outage(), None);
    for call in join_all(occupying).await {
        call.unwrap().unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn when_the_retry_lane_also_loses_its_token_the_request_reports_the_pool_state() {
    let harness = Harness::opened(3, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::ServerError);
    harness.call().await.unwrap();
    for lane in 1..3 {
        harness.kiwoom.reply(&token_of(lane), Reply::TokenInvalid);
    }
    let error = harness.call().await.unwrap_err();
    assert!(matches!(error, PoolError::Cooling { .. }), "{error:?}");
    assert_eq!(Some(error), harness.pool.outage());
}

#[tokio::test(start_paused = true)]
async fn two_auth_blocked_lanes_next_to_an_open_one_answer_busy_not_auth_blocked() {
    let harness = Harness::opened(3, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::AuthBlocked);
    }
    assert_eq!(harness.call().await, Err(PoolError::Busy));
    assert_eq!((harness.health(0), harness.health(1), harness.health(2)), (Health::Halted, Health::Halted, Health::Open));
    harness.call().await.expect("남은 차선이 답한다");
}

#[tokio::test(start_paused = true)]
async fn a_path_stopped_on_every_lane_is_reported_as_stopped_not_busy() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::Unsupported);
    }
    let error = harness.call().await.unwrap_err();
    assert!(matches!(error, PoolError::Kiwoom(KiwoomError::Stopped(_))), "{error:?}");
    let again = harness.call().await.unwrap_err();
    assert!(matches!(again, PoolError::Kiwoom(KiwoomError::Stopped(_))), "{again:?}");
    let counts: Vec<(usize, usize)> = harness.pool.report().iter().map(|lane| (lane.stopped_paths, lane.path_gates)).collect();
    assert_eq!(counts, [(1, 0), (1, 0)], "차선마다 멈춘 경로 수를 알린다");
}

#[tokio::test(start_paused = true)]
async fn a_malformed_reply_closes_only_that_tr_and_leaves_every_lane_open() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::Malformed);
    }
    let error = harness.call().await.unwrap_err();
    assert!(matches!(error, PoolError::Kiwoom(KiwoomError::Gated { .. })), "{error:?}");
    assert_eq!((harness.health(0), harness.health(1)), (Health::Open, Health::Open), "형식 오류는 차선을 식히지 않는다");
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::Answer);
    }
    let sent_before = harness.kiwoom.sent().len();
    let other_tr = harness.pool.call(&StockList::KOSDAQ, Priority::Screen, MergeScope::default()).await;
    assert!(!matches!(other_tr, Err(PoolError::Cooling { .. })), "{other_tr:?}");
    assert!(harness.kiwoom.sent().len() > sent_before, "다른 TR은 열린 차선으로 나간다");
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_on_every_lane_cools_the_lanes_stops_no_path_and_probes_reopen_them() {
    let harness = Harness::opened(10, QUICK, PoolSettings::default());
    for lane in 0..10 {
        harness.kiwoom.reply(&token_of(lane), Reply::Maintenance);
    }
    while harness.pool.outage().is_none() {
        let error = harness.call().await.unwrap_err();
        assert!(!matches!(error, PoolError::Kiwoom(KiwoomError::Stopped(_))), "점검 응답은 경로를 멈추지 않는다: {error:?}");
    }
    assert_eq!(cooling_until(&harness).len(), 10);
    assert!(harness.pool.report().iter().all(|lane| lane.cooling_cause == Some(CoolingCause::UpstreamDown)), "한도 초과가 아니라 상류 응답 없음으로 쉰다");
    assert_eq!(harness.kiwoom.sent().len(), 20, "차선마다 한 번 보내고 한 번만 확인했다");
    assert!(matches!(harness.call().await, Err(PoolError::Cooling { .. })));
    assert_eq!(harness.kiwoom.sent().len(), 20, "모든 차선이 식는 동안에는 보내지 않는다");
    for lane in 0..10 {
        harness.kiwoom.reply(&token_of(lane), Reply::Answer);
    }
    let latest = cooling_until(&harness).into_iter().max().unwrap();
    sleep(Duration::from_secs((latest.unix() - harness.clock.now().unix()) as u64 + 1)).await;
    assert!((0..10).all(|lane| harness.health(lane) == Health::Probing));
    for _ in 0..10 {
        harness.call().await.unwrap();
    }
    assert!((0..10).all(|lane| harness.health(lane) == Health::Open), "{:?}", harness.pool.report().iter().map(|lane| lane.health).collect::<Vec<_>>());
}

#[tokio::test(start_paused = true)]
async fn two_gated_lanes_next_to_an_open_one_answer_busy_not_their_retry_time() {
    let harness = Harness::opened(3, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::ServerError);
    }
    assert_eq!(harness.call().await, Err(PoolError::Busy));
    assert_eq!(harness.pool.outage(), None);
    harness.call().await.expect("남은 차선이 답한다");
}

#[tokio::test(start_paused = true)]
async fn a_path_stop_on_the_first_lane_outlives_a_lost_token_on_the_retry_lane() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::Unsupported);
    harness.kiwoom.reply(&token_of(1), Reply::TokenInvalid);
    let error = harness.call().await.unwrap_err();
    assert!(matches!(error, PoolError::Kiwoom(KiwoomError::Stopped(_))), "{error:?}");
}

fn spawn_shared(pool: &Arc<RestPool>, code: usize) -> tokio::task::JoinHandle<Result<LaneId, PoolError>> {
    let pool = pool.clone();
    tokio::spawn(async move { pool.call(&request_for(code), Priority::Background, MergeScope::default()).await.map(|page| page.lane) })
}

#[tokio::test(start_paused = true)]
async fn shared_work_gets_its_guaranteed_share_even_when_screen_requests_fill_every_lane_and_the_rest_waits() {
    let harness = Harness::opened(2, Duration::from_secs(5), PoolSettings { max_in_flight_per_lane: 1, ..PoolSettings::default() });
    let screens = spawn_calls(&harness.pool, 2);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.call().await, Err(PoolError::Busy), "화면 요청은 차선 한도까지만 받는다");
    let guaranteed = spawn_shared(&harness.pool, 300);
    let waiting = spawn_shared(&harness.pool, 301);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 3, "보장 몫 한 칸은 꽉 찬 차선에도 들어가고, 넘는 공용 요청은 실패하지 않고 기다린다");
    assert!(!waiting.is_finished());
    guaranteed.await.unwrap().unwrap();
    waiting.await.unwrap().expect("앞의 공용 요청이 끝나면 나간다");
    assert_eq!(harness.kiwoom.sent().len(), 4);
    for call in join_all(screens).await {
        call.unwrap().unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn many_shared_requests_never_crowd_out_screen_requests_and_all_finish() {
    let harness = Harness::opened(1, Duration::from_secs(5), PoolSettings::default());
    let shared: Vec<_> = (0..37).map(|index| spawn_shared(&harness.pool, 400 + index)).collect();
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 2, "공용 요청은 보장 몫(8칸의 15% 올림)만큼만 동시에 나간다");
    let screen = spawn_calls(&harness.pool, 1);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 3, "공용 요청이 줄을 서 있어도 화면 요청은 빈 칸으로 바로 나간다");
    for call in join_all(screen).await {
        call.unwrap().unwrap();
    }
    for call in join_all(shared).await {
        call.unwrap().expect("스냅샷 한 판만큼의 공용 요청이 모두 끝난다");
    }
}

#[tokio::test(start_paused = true)]
async fn shared_work_in_flight_never_takes_a_screen_slot_on_its_lane() {
    let harness = Harness::opened(1, Duration::from_secs(5), PoolSettings::default());
    let shared: Vec<_> = (0..2).map(|index| spawn_shared(&harness.pool, 500 + index)).collect();
    sleep(Duration::from_millis(10)).await;
    let screens = spawn_calls(&harness.pool, 8);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.call().await, Err(PoolError::Busy), "화면 칸 8개가 모두 찼을 때만 바쁘다");
    for call in join_all(screens).await {
        call.unwrap().expect("공용 2건이 나가 있어도 화면 8건은 모두 받는다");
    }
    for call in join_all(shared).await {
        call.unwrap().unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn with_one_lane_left_the_whole_shared_guarantee_does_not_starve_screens() {
    let harness = Harness::opened(10, Duration::from_secs(5), PoolSettings::default());
    for lane in 1..10 {
        remove_token(harness.root.path(), lane);
    }
    harness.pool.refresh_tokens();
    let shared: Vec<_> = (0..12).map(|index| spawn_shared(&harness.pool, 600 + index)).collect();
    sleep(Duration::from_millis(10)).await;
    let screens = spawn_calls(&harness.pool, 8);
    for call in join_all(screens).await {
        call.unwrap().expect("남은 한 차선의 화면 칸은 공용 보장 몫과 따로 센다");
    }
    for call in join_all(shared).await {
        call.unwrap().unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn shared_requests_waiting_on_another_thread_are_all_woken() {
    let harness = Harness::opened_unpaced(1, Duration::from_millis(5), PoolSettings::default());
    let shared: Vec<_> = (0..12).map(|index| spawn_shared(&harness.pool, 1000 + index)).collect();
    let finished = tokio::time::timeout(Duration::from_secs(20), join_all(shared)).await.expect("자리가 날 때마다 기다리던 공용 요청이 깨어난다");
    assert!(finished.into_iter().all(|call| call.unwrap().is_ok()));
}

#[tokio::test(start_paused = true)]
async fn without_shared_work_screen_requests_use_every_slot() {
    let harness = Harness::opened(2, Duration::from_secs(5), PoolSettings { max_in_flight_per_lane: 2, ..PoolSettings::default() });
    let screens = spawn_calls(&harness.pool, 4);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 4, "공용 몫이 쉬면 화면이 그 칸을 쓴다");
    for call in join_all(screens).await {
        call.unwrap().unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn a_probing_lane_with_its_probe_in_flight_is_busy_and_not_an_outage() {
    let harness = Harness::opened(1, Duration::from_secs(2), PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::ServerError);
    assert!(harness.call().await.is_err());
    let until = cooling_until(&harness)[0];
    harness.kiwoom.reply(&token_of(0), Reply::Answer);
    sleep(Duration::from_secs((until.unix() - harness.clock.now().unix()).max(0) as u64 + 1)).await;
    assert_eq!(harness.pool.outage(), None);
    let probe = spawn_calls(&harness.pool, 1);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.health(0), Health::Probing);
    assert_eq!(harness.call().await, Err(PoolError::Busy), "탐색 하나가 나가 있는 동안은 바쁨이다");
    assert_eq!(harness.pool.outage(), None, "같은 순간 장애로 보지 않는다");
    for call in join_all(probe).await {
        call.unwrap().unwrap();
    }
    assert_eq!(harness.health(0), Health::Open);
}

#[tokio::test(start_paused = true)]
async fn when_every_lane_is_halted_the_pool_reports_halted_and_wakes_its_watchers() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    let watcher = {
        let pool = harness.pool.clone();
        tokio::spawn(async move { pool.until_halted().await })
    };
    harness.kiwoom.reply(&token_of(0), Reply::AuthBlocked);
    harness.call().await.unwrap();
    assert_eq!(harness.pool.outage(), None);
    assert!(!watcher.is_finished(), "한 차선만 멈추면 풀은 멈추지 않는다");
    harness.kiwoom.reply(&token_of(1), Reply::AuthBlocked);
    assert!(harness.call().await.is_err());
    assert_eq!(harness.pool.outage(), Some(PoolError::Halted));
    tokio::time::timeout(Duration::from_secs(1), watcher).await.expect("모든 차선이 멈추면 깨운다").unwrap();
    assert_eq!(harness.call().await, Err(PoolError::Halted));
}

#[tokio::test(start_paused = true)]
async fn a_halted_lane_next_to_a_lane_without_a_token_is_no_token_not_halted() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::AuthBlocked);
    harness.call().await.unwrap();
    remove_token(harness.root.path(), 1);
    harness.pool.refresh_tokens();
    assert_eq!(harness.pool.outage(), Some(PoolError::NoToken), "토큰이 오면 다시 쓸 수 있는 차선이 있다");
}

#[tokio::test(start_paused = true)]
async fn a_continuation_stays_on_the_lane_that_gave_its_key_and_is_lost_when_that_lane_closes() {
    let harness = Harness::opened(3, QUICK, PoolSettings::default());
    for lane in 0..3 {
        harness.kiwoom.reply(&token_of(lane), Reply::Continues);
    }
    let first = harness.pool.call(&request(), Priority::Screen, MergeScope::default()).await.unwrap();
    let next = first.value.next.clone().expect("연속조회 키");
    let lane_token = harness.kiwoom.sent()[0].token.clone();
    for _ in 0..3 {
        let page = harness.pool.call_on(first.lane, &request(), &next, Priority::ScreenBulk, MergeScope::default()).await.unwrap();
        assert_eq!(page.lane, first.lane);
    }
    let continued = &harness.kiwoom.sent()[1..];
    assert!(continued.iter().all(|sent| sent.token == lane_token && sent.cont.as_deref() == Some("next-1")), "{continued:?}");

    let lane = (0..3).find(|lane| token_of(*lane) == lane_token).unwrap();
    remove_token(harness.root.path(), lane);
    harness.pool.refresh_tokens();
    let lost = harness.pool.call_on(first.lane, &request(), &ContKey::new("next-1"), Priority::ScreenBulk, MergeScope::default()).await;
    assert!(matches!(lost, Err(PoolError::LaneLost)), "{lost:?}");
}

#[tokio::test(start_paused = true)]
async fn a_continuation_on_a_cooling_lane_waits_for_it_instead_of_losing_the_cursor() {
    let harness = Harness::opened(2, QUICK, PoolSettings::default());
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::Continues);
    }
    let first = harness.pool.call(&request(), Priority::Screen, MergeScope::default()).await.unwrap();
    let next = first.value.next.clone().expect("연속조회 키");
    let lane_token = harness.kiwoom.sent()[0].token.clone();
    harness.kiwoom.reply(&lane_token, Reply::ServerError);
    let failed = harness.pool.call_on(first.lane, &request(), &next, Priority::ScreenBulk, MergeScope::default()).await;
    let until = match harness.pool.report()[(0..2).find(|lane| token_of(*lane) == lane_token).unwrap()].health {
        Health::Cooling { until } => until,
        health => panic!("식는 중이어야 한다: {health:?}"),
    };
    assert_eq!(failed.map(|page| page.lane), Err(PoolError::Cooling { until }), "차선을 식게 만든 그 호출도 재개 시각과 함께 답한다");
    let cooling = harness.pool.call_on(first.lane, &request(), &next, Priority::ScreenBulk, MergeScope::default()).await;
    assert_eq!(cooling.map(|page| page.lane), Err(PoolError::Cooling { until }), "식는 동안은 그 시각과 함께 답한다");
}

#[tokio::test(start_paused = true)]
async fn a_continuation_on_a_lane_without_a_token_is_lost_at_once_even_when_the_shared_share_is_full() {
    let harness = Harness::opened(2, Duration::from_secs(5), PoolSettings { max_in_flight_per_lane: 1, ..PoolSettings::default() });
    for lane in 0..2 {
        harness.kiwoom.reply(&token_of(lane), Reply::Continues);
    }
    let first = harness.pool.call(&request(), Priority::Screen, MergeScope::default()).await.unwrap();
    let next = first.value.next.clone().expect("연속조회 키");
    let lane = (0..2).find(|lane| token_of(*lane) == harness.kiwoom.sent()[0].token).unwrap();
    let filling = spawn_shared(&harness.pool, 700);
    sleep(Duration::from_millis(10)).await;
    remove_token(harness.root.path(), lane);
    harness.pool.refresh_tokens();
    let lost = tokio::time::timeout(Duration::from_secs(1), harness.pool.call_on(first.lane, &request(), &next, Priority::Background, MergeScope::default())).await.expect("공용 몫이 비기를 기다리지 않는다");
    assert!(matches!(lost, Err(PoolError::LaneLost)), "{lost:?}");
    let _ = filling.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn shared_work_on_a_pool_without_tokens_fails_at_once_even_when_the_shared_share_is_full() {
    let harness = Harness::opened(1, Duration::from_secs(5), PoolSettings::default());
    let filling: Vec<_> = (0..2).map(|index| spawn_shared(&harness.pool, 800 + index)).collect();
    sleep(Duration::from_millis(10)).await;
    remove_token(harness.root.path(), 0);
    harness.pool.refresh_tokens();
    let refused = tokio::time::timeout(Duration::from_secs(1), harness.pool.call(&request(), Priority::Background, MergeScope::default())).await.expect("공용 몫이 비기를 기다리지 않는다");
    assert_eq!(refused.map(|page| page.lane), Err(PoolError::NoToken));
    for call in join_all(filling).await {
        let _ = call.unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn shared_work_already_waiting_for_the_shared_share_fails_at_once_when_the_last_token_goes() {
    let harness = Harness::opened(1, Duration::from_secs(5), PoolSettings { max_in_flight_per_lane: 1, ..PoolSettings::default() });
    let in_flight = spawn_shared(&harness.pool, 900);
    sleep(Duration::from_millis(10)).await;
    let waiting = spawn_shared(&harness.pool, 901);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 1, "공용 몫이 차서 둘째 요청은 기다린다");
    assert!(!waiting.is_finished());
    remove_token(harness.root.path(), 0);
    harness.pool.refresh_tokens();
    let refused = tokio::time::timeout(Duration::from_secs(1), waiting).await.expect("진행 중 요청이 끝나기를 기다리지 않는다").unwrap();
    assert_eq!(refused, Err(PoolError::NoToken));
    let _ = in_flight.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn two_rejected_tokens_in_a_row_close_the_lane_until_a_good_token_and_do_not_halt_it() {
    let harness = Harness::opened(2, Duration::from_secs(2), PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::TokenInvalid);
    harness.kiwoom.reply("FAKE-TOKEN-lane-0-second", Reply::TokenInvalid);
    let call = {
        let pool = harness.pool.clone();
        tokio::spawn(async move { quote(&pool).await })
    };
    sleep(Duration::from_millis(1000)).await;
    write_token(harness.root.path(), 0, "FAKE-TOKEN-lane-0-second");
    harness.pool.refresh_tokens();
    call.await.unwrap().expect("다른 차선이 답한다");
    assert_eq!(harness.health(0), Health::NoToken);

    write_token(harness.root.path(), 0, "FAKE-TOKEN-lane-0-good");
    harness.pool.refresh_tokens();
    assert_eq!(harness.health(0), Health::Open);
    let before = harness.kiwoom.sent().len();
    for _ in 0..4 {
        harness.call().await.unwrap();
    }
    assert!(harness.kiwoom.sent()[before..].iter().any(|sent| sent.token == "FAKE-TOKEN-lane-0-good"), "새 토큰으로 그 차선이 다시 답한다");
}

#[tokio::test(start_paused = true)]
async fn a_continuation_request_leaves_ahead_of_waiting_shared_work_when_the_total_window_is_full() {
    let harness = Harness::opened(1, QUICK, PoolSettings::default());
    harness.kiwoom.reply(&token_of(0), Reply::Continues);
    let first = harness.pool.call(&request_for(1100), Priority::Background, MergeScope::default()).await.unwrap();
    let next = first.value.next.expect("연속조회 키");
    for index in 1..5 {
        harness.pool.call(&request_for(1100 + index), Priority::Background, MergeScope::default()).await.unwrap();
    }
    let waiting_shared = spawn_shared(&harness.pool, 1105);
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 5, "초당 5건 창이 차서 추가 공용 요청은 다음 창을 기다린다");
    assert!(!waiting_shared.is_finished());

    let continuation = {
        let pool = harness.pool.clone();
        tokio::spawn(async move { pool.call_on(first.lane, &request_for(1106), &next, Priority::ScreenBulk, MergeScope::default()).await.map(|page| page.lane) })
    };
    sleep(Duration::from_millis(10)).await;
    assert_eq!(harness.kiwoom.sent().len(), 5, "창이 열리기 전에는 연속조회도 함께 기다린다");

    assert_eq!(continuation.await.unwrap().unwrap(), first.lane);
    assert_eq!(waiting_shared.await.unwrap().unwrap(), first.lane);

    let sent = harness.kiwoom.sent();
    assert_eq!(sent.len(), 7);
    let tail_conts: Vec<Option<&str>> = sent[5..].iter().map(|entry| entry.cont.as_deref()).collect();
    assert_eq!(tail_conts, [Some("next-1"), None], "사용자 연속조회가 대기하던 공용 요청보다 먼저 나간다");
    assert!(sent[5].at < sent[6].at, "먼저 열린 창 슬롯으로 연속조회가 나가고 공용 요청은 다음 슬롯으로 나간다");
}
