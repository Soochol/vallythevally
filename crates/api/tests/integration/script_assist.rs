use crate::common;

use api::script_assist::config::AssistConfig;
use api::settings::Settings;
use common::{AssistSetup, Browser, Harness, Options};
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use server::config::Secret;
use server::script_assist::pricing::TokenUse;
use server::script_assist::provider::{Answer, Provider, ProviderFailure, Reply};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

pub(crate) const GOOD: &str = "strategy(\"고친 전략\")\nbuy(when=close > sma(close, 20))\nstop_loss(10)\n";
pub(crate) const BAD: &str = "strategy(\"고친 전략\")\nbuy(when=close > smaa(close, 20))\n";
const CURRENT: &str = "strategy(\"지금 전략\")\nbuy(when=close > open)\nstop_loss(8)\n";
pub(crate) const OPERATOR_KEY: &str = "sk-ant-test-operator-key-must-not-leak";
const NEXT_MIDNIGHT: &str = "2027-01-16T00:00:00+09:00";
const NEXT_MONTH: &str = "2027-02-01T00:00:00+09:00";

pub(crate) struct Fake {
    replies: Mutex<VecDeque<Result<Reply, ProviderFailure>>>,
    calls: AtomicUsize,
    pub(crate) entered: Notify,
    gate: Option<Notify>,
    aborted: AtomicUsize,
}

struct Unfinished<'a> {
    aborted: &'a AtomicUsize,
    finished: bool,
}

impl Drop for Unfinished<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.aborted.fetch_add(1, Ordering::SeqCst);
        }
    }
}

impl Fake {
    pub(crate) fn new(replies: Vec<Result<Reply, ProviderFailure>>) -> Arc<Fake> {
        Arc::new(Fake { replies: Mutex::new(replies.into()), calls: AtomicUsize::new(0), entered: Notify::new(), gate: None, aborted: AtomicUsize::new(0) })
    }

    pub(crate) fn gated(replies: Vec<Result<Reply, ProviderFailure>>) -> Arc<Fake> {
        Arc::new(Fake { replies: Mutex::new(replies.into()), calls: AtomicUsize::new(0), entered: Notify::new(), gate: Some(Notify::new()), aborted: AtomicUsize::new(0) })
    }

    pub(crate) fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn aborted(&self) -> usize {
        self.aborted.load(Ordering::SeqCst)
    }

    pub(crate) fn release(&self) {
        if let Some(gate) = &self.gate {
            gate.notify_one();
        }
    }
}

impl Provider for Fake {
    fn ask<'a>(&'a self, _body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            let mut unfinished = Unfinished { aborted: &self.aborted, finished: false };
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.entered.notify_one();
            if let Some(gate) = &self.gate {
                gate.notified().await;
            }
            unfinished.finished = true;
            self.replies.lock().unwrap().pop_front().expect("정한 답보다 많이 물었다")
        })
    }
}

pub(crate) fn code(source: &str) -> Result<Reply, ProviderFailure> {
    Ok(Reply { answer: Answer::Code(source.to_owned()), tokens: TokenUse { input: 1_000, cache_read: 0, cache_write: 0, output: 500 }, model: None })
}

pub(crate) fn config() -> AssistConfig {
    let mut config = AssistConfig::default();
    config.settings.key = Some(Secret::new(OPERATOR_KEY.to_owned()));
    config.settings.min_interval_secs = 0;
    config
}

pub(crate) async fn harness(config: AssistConfig, provider: Option<Arc<dyn Provider>>) -> Harness {
    Harness::start_with(Options { assist: Some(AssistSetup { config, provider }), ..Options::default() }).await
}

pub(crate) fn ask_body(sentence: &str) -> String {
    json!({"source": CURRENT, "sentence": sentence, "mode": "edit"}).to_string()
}

pub(crate) fn frames(text: &str) -> Vec<(String, Value)> {
    text.split("\n\n")
        .filter_map(|block| {
            let event = block.lines().find_map(|line| line.strip_prefix("event:"))?.trim().to_owned();
            let data = block.lines().find_map(|line| line.strip_prefix("data:"))?.trim();
            Some((event, serde_json::from_str(data).unwrap()))
        })
        .collect()
}

pub(crate) fn result_of(text: &str) -> Value {
    frames(text).into_iter().find(|(event, _)| event == "result").expect("result 이벤트").1
}

pub(crate) async fn status(browser: &mut Browser) -> Value {
    let url = format!("{}/api/script/assist", browser.base);
    let response = browser.get(&url).await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

pub(crate) async fn refusal(response: reqwest::Response, expected_status: u16, code: &str) -> Value {
    assert_eq!(response.status(), expected_status);
    let body: Value = response.json().await.unwrap();
    assert_eq!(body["code"], code, "{body}");
    body
}

#[tokio::test]
async fn only_signed_in_accounts_reach_the_assist_route() {
    let harness = harness(config(), Some(Fake::new(vec![]))).await;
    let mut anonymous = harness.browser();
    let url = format!("{}/api/script/assist", anonymous.base);
    assert_eq!(anonymous.get(&url).await.status(), 401);
    assert_eq!(anonymous.post("/api/script/assist", &ask_body("손절 10%")).await.status(), 401);
    let mut alice = harness.login("google", "alice").await;
    let foreign = alice.send_from(reqwest::Method::POST, "/api/script/assist", &ask_body("손절 10%"), "https://evil.example").await;
    assert_eq!(foreign.status(), 403);
}

#[tokio::test]
async fn without_a_key_the_route_reports_off_and_refuses_questions() {
    let harness = harness(AssistConfig::default(), None).await;
    let mut alice = harness.login("google", "alice").await;
    let body = status(&mut alice).await;
    assert_eq!(body["availability"], "disabled");
    assert_eq!(body["usage"], Value::Null);
    let refused = refusal(alice.post("/api/script/assist", &ask_body("손절 10%")).await, 503, "ai_disabled").await;
    assert_eq!(refused["usage"], Value::Null);
}

#[tokio::test]
async fn an_answer_streams_progress_then_a_result_and_counts_one_call() {
    let fake = Fake::new(vec![code(GOOD)]);
    let harness = harness(config(), Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    assert_eq!(status(&mut alice).await["usage"]["spent"]["dayCalls"], 0);
    let response = alice.post("/api/script/assist", &ask_body("손절 10%로")).await;
    assert_eq!(response.status(), 200);
    assert!(response.headers()["content-type"].to_str().unwrap().starts_with("text/event-stream"));
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    let text = response.text().await.unwrap();
    let events: Vec<String> = frames(&text).into_iter().map(|(event, _)| event).collect();
    assert_eq!(events, ["progress", "progress", "result"]);
    let result = result_of(&text);
    assert_eq!((result["kind"].as_str(), result["attempts"].as_u64(), result["source"].as_str()), (Some("done"), Some(1), Some(GOOD)));
    assert_eq!(result["usage"]["spent"]["dayCalls"], 1);
    assert_eq!(result["usage"]["spent"]["dayTokens"], 1_500);
    let after = status(&mut alice).await;
    assert_eq!(after["availability"], "ready");
    assert_eq!(after["usage"]["spent"]["monthCalls"], 1);
    assert_eq!(after["usage"]["limits"]["dayCalls"], 30);
    assert!(!text.contains(OPERATOR_KEY) && !after.to_string().contains(OPERATOR_KEY));
}

#[tokio::test]
async fn each_attempt_counts_so_a_compile_retry_costs_one_more_call() {
    let fake = Fake::new(vec![code(BAD), code(GOOD)]);
    let harness = harness(config(), Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let text = alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    let stages: Vec<Value> = frames(&text).into_iter().filter(|(event, _)| event == "progress").map(|(_, data)| data["stage"].clone()).collect();
    assert_eq!(stages, ["asking", "checking", "retrying", "checking"]);
    let result = result_of(&text);
    assert_eq!((result["kind"].as_str(), result["attempts"].as_u64()), (Some("done"), Some(2)));
    assert_eq!(fake.calls(), 2);
    assert_eq!(status(&mut alice).await["usage"]["spent"]["dayCalls"], 2);
}

#[tokio::test]
async fn the_personal_day_limit_refuses_with_429_and_never_asks_the_provider_again() {
    let fake = Fake::new(vec![code(GOOD)]);
    let mut limited = config();
    limited.settings.limits.day_calls = 1;
    let harness = harness(limited, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    let body = refusal(alice.post("/api/script/assist", &ask_body("한 번 더")).await, 429, "ai_quota_exceeded").await;
    assert_eq!((body["scope"].as_str(), body["retryAt"].as_str()), (Some("dayCalls"), Some(NEXT_MIDNIGHT)));
    assert_eq!(body["usage"]["spent"]["dayCalls"], 1);
    assert_eq!(fake.calls(), 1);
    let mut bob = harness.login("naver", "bob").await;
    assert_eq!(status(&mut bob).await["usage"]["spent"]["dayCalls"], 0);
}

#[tokio::test]
async fn the_month_limit_resets_on_the_first_of_next_month() {
    let mut limited = config();
    limited.settings.limits.month_calls = 1;
    let harness = harness(limited, Some(Fake::new(vec![code(GOOD)]))).await;
    let mut alice = harness.login("google", "alice").await;
    alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    let body = refusal(alice.post("/api/script/assist", &ask_body("한 번 더")).await, 429, "ai_quota_exceeded").await;
    assert_eq!((body["scope"].as_str(), body["retryAt"].as_str()), (Some("monthCalls"), Some(NEXT_MONTH)));
}

#[tokio::test]
async fn a_spent_global_budget_answers_503_and_leaves_the_account_usage_alone() {
    let fake = Fake::new(vec![]);
    let mut tiny = config();
    tiny.daily_budget_micros = 1;
    let harness = harness(tiny, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let body = refusal(alice.post("/api/script/assist", &ask_body("손절 10%로")).await, 503, "ai_budget_exhausted").await;
    assert!(body["message"].as_str().unwrap().contains("내 사용량은 줄지 않았습니다"));
    assert_eq!(body["retryAt"], NEXT_MIDNIGHT);
    assert_eq!(fake.calls(), 0);
    assert_eq!(status(&mut alice).await["usage"]["spent"]["dayCalls"], 0);
}

#[tokio::test]
async fn a_second_question_from_the_same_account_while_one_is_running_gets_409() {
    let fake = Fake::gated(vec![code(GOOD)]);
    let harness = harness(config(), Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let mut second = alice.on(alice.base.clone());
    let running = tokio::spawn(async move { alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap() });
    fake.entered.notified().await;
    refusal(second.post("/api/script/assist", &ask_body("또")).await, 409, "ai_in_flight").await;
    fake.release();
    assert_eq!(result_of(&running.await.unwrap())["kind"], "done");
}

#[tokio::test]
async fn too_many_concurrent_questions_get_503_busy_before_anything_is_reserved() {
    let fake = Fake::gated(vec![code(GOOD)]);
    let mut narrow = config();
    narrow.max_concurrent = 1;
    let harness = harness(narrow, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;
    let running = tokio::spawn(async move { alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap() });
    fake.entered.notified().await;
    refusal(bob.post("/api/script/assist", &ask_body("나도")).await, 503, "ai_busy").await;
    assert_eq!(status(&mut bob).await["usage"]["spent"]["dayCalls"], 0);
    fake.release();
    running.await.unwrap();
    assert_eq!(fake.calls(), 1);
}

#[tokio::test]
async fn a_retry_inside_one_request_is_not_held_to_the_minimum_interval() {
    let fake = Fake::new(vec![code(BAD), code(GOOD)]);
    let mut paced = config();
    paced.settings.min_interval_secs = 5;
    let harness = harness(paced, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let text = alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    let result = result_of(&text);
    assert_eq!((result["kind"].as_str(), result["attempts"].as_u64()), (Some("done"), Some(2)), "{result}");
    refusal(alice.post("/api/script/assist", &ask_body("또")).await, 429, "ai_too_soon").await;
    assert_eq!(fake.calls(), 2);
}

#[tokio::test]
async fn dropped_connections_free_their_slots_at_once_so_a_third_user_is_not_told_busy() {
    let fake = Fake::gated(vec![code(GOOD)]);
    let mut narrow = config();
    narrow.max_concurrent = 2;
    let harness = harness(narrow, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;
    let mut carol = harness.login("google", "carol").await;
    let first = tokio::spawn(async move { alice.post("/api/script/assist", &ask_body("하나")).await.text().await });
    let second = tokio::spawn(async move { bob.post("/api/script/assist", &ask_body("둘")).await.text().await });
    tokio::time::timeout(Duration::from_secs(10), async {
        while fake.calls() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("두 요청이 공급자에 닿는다");
    first.abort();
    second.abort();
    tokio::time::timeout(Duration::from_secs(10), async {
        while fake.aborted() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("끊긴 요청은 공급자 응답을 기다리지 않고 중단된다");
    fake.release();
    let both_slots = harness.assist_slots.acquire_many(2);
    drop(tokio::time::timeout(Duration::from_secs(30), both_slots).await.expect("끊긴 요청이 자리를 푼다").unwrap());
    let third = carol.post("/api/script/assist", &ask_body("셋")).await;
    assert_ne!(third.status(), 503, "끊긴 요청이 자리를 풀어 세 번째 사용자는 ai_busy를 받지 않는다");
    let text = third.text().await.unwrap();
    assert_eq!(result_of(&text)["kind"], "done");
}

#[tokio::test]
async fn repeated_upstream_failures_open_the_breaker_until_the_cooldown_passes() {
    let failing = || Err(ProviderFailure::Rejected { status: 529, retry_after_secs: None });
    let fake = Fake::new(vec![failing(), failing(), code(GOOD)]);
    let mut strict = config();
    strict.breaker_failures = 2;
    strict.breaker_cooldown_secs = 30;
    let harness = harness(strict, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    for _ in 0..2 {
        let text = alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
        assert_eq!(result_of(&text)["kind"], "unavailable");
    }
    let paused = refusal(alice.post("/api/script/assist", &ask_body("손절 10%로")).await, 503, "ai_upstream_paused").await;
    assert_eq!(paused["retryAt"], "2027-01-15T17:00:30+09:00");
    assert_eq!(fake.calls(), 2);
    let during = status(&mut alice).await;
    assert_eq!((during["availability"].as_str(), during["retryAt"].as_str()), (Some("upstreamPaused"), Some("2027-01-15T17:00:30+09:00")));
    harness.clock.advance_ms(31_000);
    assert_eq!(status(&mut alice).await["availability"], "ready");
    let text = alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    assert_eq!(result_of(&text)["kind"], "done");
}

#[tokio::test]
async fn questions_closer_than_the_minimum_interval_get_429_too_soon() {
    let mut spaced = config();
    spaced.settings.min_interval_secs = 5;
    let harness = harness(spaced, Some(Fake::new(vec![code(GOOD), code(GOOD)]))).await;
    let mut alice = harness.login("google", "alice").await;
    alice.post("/api/script/assist", &ask_body("손절 10%로")).await.text().await.unwrap();
    let body = refusal(alice.post("/api/script/assist", &ask_body("또")).await, 429, "ai_too_soon").await;
    assert_eq!(body["retryAt"], "2027-01-15T17:00:05+09:00");
    harness.clock.advance_ms(5_000);
    assert_eq!(alice.post("/api/script/assist", &ask_body("또")).await.status(), 200);
}

#[tokio::test]
async fn a_cancelled_stream_still_settles_the_running_attempt_and_asks_no_further() {
    let fake = Fake::gated(vec![code(BAD), code(GOOD)]);
    let config = config();
    let max_concurrent = u32::try_from(config.max_concurrent).unwrap();
    let harness = harness(config, Some(fake.clone())).await;
    let mut alice = harness.login("google", "alice").await;
    let mut reader = alice.on(alice.base.clone());
    let mut response = alice.post("/api/script/assist", &ask_body("손절 10%로")).await;
    let mut seen = String::new();
    while !seen.contains("asking") {
        seen.push_str(&String::from_utf8_lossy(&response.chunk().await.unwrap().expect("진행 이벤트")));
    }
    drop(response);
    let every_slot = harness.assist_slots.acquire_many(max_concurrent);
    drop(tokio::time::timeout(Duration::from_secs(30), every_slot).await.expect("끊긴 요청이 정산하고 자리를 푼다").unwrap());
    let spent = status(&mut reader).await["usage"]["spent"]["dayCalls"].as_u64().unwrap();
    assert_eq!(spent, 1);
    assert_eq!(fake.calls(), 1);
}

#[tokio::test]
async fn only_this_route_accepts_a_body_up_to_80kb() {
    let harness = harness(config(), Some(Fake::new(vec![]))).await;
    let mut alice = harness.login("google", "alice").await;
    let big = |size: usize| json!({"source": "x".repeat(size), "sentence": "고쳐줘", "mode": "edit"}).to_string();
    let over_source = alice.post("/api/script/assist", &big(70_000)).await;
    assert_eq!(over_source.status(), 400);
    assert_eq!(over_source.json::<Value>().await.unwrap()["message"], "코드가 64KB를 넘습니다");
    assert_eq!(alice.post("/api/script/assist", &big(90_000)).await.status(), 413);
    assert_eq!(alice.post("/v1/device-key", &"x".repeat(5_000)).await.status(), 413);
}

#[tokio::test]
async fn an_empty_sentence_is_a_bad_request_and_charges_nothing() {
    let harness = harness(config(), Some(Fake::new(vec![]))).await;
    let mut alice = harness.login("google", "alice").await;
    assert_eq!(alice.post("/api/script/assist", &ask_body("   ")).await.status(), 400);
    assert_eq!(alice.post("/api/script/assist", "not json").await.status(), 400);
    assert_eq!(status(&mut alice).await["usage"]["spent"]["dayCalls"], 0);
}

fn values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ];
    base.iter().chain(extra).map(|(key, value)| (key.to_string(), value.to_string())).collect()
}

fn rejected(extra: &[(&str, &str)]) -> String {
    match Settings::from_values(&values(extra)) {
        Ok(_) => panic!("설정이 받아들여졌다: {extra:?}"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn the_assist_settings_default_to_haiku_with_the_agreed_limits() {
    let off = Settings::from_values(&values(&[])).unwrap().assist;
    assert!(off.settings.key.is_none());
    let on = Settings::from_values(&values(&[("TIKK_API_ANTHROPIC_API_KEY", OPERATOR_KEY)])).unwrap().assist;
    assert_eq!(on.settings.model, "claude-haiku-5-5");
    assert!(!on.settings.fallbacks);
    assert_eq!((on.settings.limits.day_calls, on.settings.limits.month_calls, on.settings.limits.day_tokens, on.settings.limits.month_tokens), (10, 100, 300_000, 3_000_000));
    assert_eq!((on.daily_budget_micros, on.warn_percent), (10_000_000, 80));
    assert!(!format!("{on:?}").contains(OPERATOR_KEY));
}

#[test]
fn the_assist_settings_reject_inconsistent_values() {
    let key = ("TIKK_API_ANTHROPIC_API_KEY", OPERATOR_KEY);
    assert!(rejected(&[("TIKK_API_AI_DAY_CALLS", "5")]).contains("TIKK_API_ANTHROPIC_API_KEY"));
    assert!(rejected(&[key, ("TIKK_API_AI_FALLBACKS", "1")]).contains("fallback"));
    assert!(rejected(&[key, ("TIKK_API_AI_MODEL", "claude-unknown-9")]).contains("단가표"));
    assert!(rejected(&[key, ("TIKK_API_AI_DAILY_BUDGET_USD", "0")]).contains("TIKK_API_AI_DAILY_BUDGET_USD"));
    assert!(rejected(&[key, ("TIKK_API_AI_BUDGET_WARN_PERCENT", "101")]).contains("TIKK_API_AI_BUDGET_WARN_PERCENT"));
    assert!(rejected(&[key, ("TIKK_API_AI_MAX_CONCURRENT", "0")]).contains("TIKK_API_AI_MAX_CONCURRENT"));
    assert!(rejected(&[key, ("TIKK_API_AI_REQUEST_DEADLINE_SECS", "200")]).contains("마감"));
    let sonnet = Settings::from_values(&values(&[key, ("TIKK_API_AI_MODEL", "claude-sonnet-5-5"), ("TIKK_API_AI_DAILY_BUDGET_USD", "2.5")])).unwrap().assist;
    assert!(sonnet.settings.fallbacks);
    assert_eq!(sonnet.daily_budget_micros, 2_500_000);
}
