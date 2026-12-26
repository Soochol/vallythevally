use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use serde_json::{Value, json};

use super::ledger::{Admission, AssistLedger, AttemptOutcome, Charge, LedgerFailure, Pacing, QuotaKey, QuotaScope, Refusal, ReservationId, Spend};
use super::pricing::{self, TokenUse};
use super::provider::{Answer, Anthropic, Provider, ProviderFailure, Reply};
use super::sqlite_ledger::SqliteLedger;
use super::usage::{AssistLimits, AssistSpent, AssistUsage};
use super::*;
use crate::config::Secret;

const GOOD: &str = "strategy(\"고친 전략\")\nbuy(when=close > sma(close, 20))\nstop_loss(10)\n";
const BAD: &str = "strategy(\"고친 전략\")\nbuy(when=close > smaa(close, 20))\n";
const CURRENT: &str = "strategy(\"지금 전략\")\nbuy(when=close > open)\nstop_loss(8)\n";

type Hook = Box<dyn FnMut() + Send>;

struct Scripted {
    replies: Mutex<VecDeque<Result<Reply, ProviderFailure>>>,
    bodies: Mutex<Vec<Value>>,
    on_ask: Mutex<Option<Hook>>,
}

impl Scripted {
    fn new(replies: Vec<Result<Reply, ProviderFailure>>) -> Arc<Scripted> {
        Arc::new(Scripted { replies: Mutex::new(replies.into()), bodies: Mutex::new(Vec::new()), on_ask: Mutex::new(None) })
    }

    fn bodies(&self) -> Vec<Value> {
        self.bodies.lock().unwrap().clone()
    }

    fn during_each_ask(&self, hook: impl FnMut() + Send + 'static) {
        *self.on_ask.lock().unwrap() = Some(Box::new(hook));
    }
}

impl Provider for Scripted {
    fn ask<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            self.bodies.lock().unwrap().push(body.clone());
            if let Some(hook) = self.on_ask.lock().unwrap().as_mut() {
                hook();
            }
            self.replies.lock().unwrap().pop_front().expect("정한 답보다 많이 물었다")
        })
    }
}

fn tokens(input: u64, output: u64) -> TokenUse {
    TokenUse { input, cache_read: 0, cache_write: 0, output }
}

fn code(source: &str, input: u64, output: u64) -> Result<Reply, ProviderFailure> {
    Ok(Reply { answer: Answer::Code(source.into()), tokens: tokens(input, output), model: None })
}

fn at(y: i32, m: u8, d: u8, h: u32, min: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(h, min, s).unwrap())
}

struct Bench {
    _dir: tempfile::TempDir,
    db: AppDb,
    service: Arc<AssistService>,
    ledger: Arc<SqliteLedger>,
    provider: Arc<Scripted>,
    now: Arc<Mutex<KstTime>>,
}

struct Run {
    events: Vec<AssistEvent>,
    response: ScriptAssistResponse,
}

impl Bench {
    async fn new(settings: AssistSettings, replies: Vec<Result<Reply, ProviderFailure>>) -> Bench {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        let provider = Scripted::new(replies);
        let ledger = Arc::new(SqliteLedger::new(db.clone(), settings.limits, settings.min_interval_secs));
        let service = Arc::new(AssistService::with_provider(settings, Some(provider.clone() as Arc<dyn Provider>)));
        Bench { _dir: dir, db, service, ledger, provider, now: Arc::new(Mutex::new(at(2026, 12, 1, 10, 0, 0))) }
    }

    fn clock(&self) -> AssistClock {
        let now = self.now.clone();
        Arc::new(move || *now.lock().unwrap())
    }

    fn request(sentence: &str) -> ScriptAssistRequest {
        ScriptAssistRequest { source: CURRENT.into(), sentence: sentence.into(), mode: ScriptAssistMode::Edit }
    }

    async fn start(&self, user: &str, sentence: &str) -> Result<Started, StartFailure> {
        self.service.start(self.ledger.clone(), QuotaKey::new(user), Bench::request(sentence), self.clock()).await
    }

    async fn try_ask(&self, user: &str, sentence: &str) -> Result<Run, AssistRefusal> {
        let started = match self.start(user, sentence).await {
            Ok(started) => started,
            Err(StartFailure::Refused(refusal)) => return Err(refusal),
            Err(StartFailure::Invalid(message)) => panic!("요청이 틀렸다: {message}"),
            Err(StartFailure::Ledger(error)) => panic!("원장 오류: {error}"),
        };
        let (sender, mut receiver) = mpsc::channel(32);
        let response = started.run(sender).await;
        let mut events = Vec::new();
        while let Ok(event) = receiver.try_recv() {
            events.push(event);
        }
        Ok(Run { events, response })
    }

    async fn ask(&self, user: &str, sentence: &str) -> ScriptAssistResponse {
        self.try_ask(user, sentence).await.unwrap_or_else(|refusal| panic!("거절당했다: {refusal:?}")).response
    }

    fn pass(&self, secs: i64) {
        let mut now = self.now.lock().unwrap();
        *now = now.plus_secs(secs);
    }

    async fn spent(&self, user: &str) -> AssistSpent {
        let today = self.now.lock().unwrap().kst_date();
        usage::spent(&self.db, user, today).await.unwrap()
    }
}

fn quick() -> AssistSettings {
    AssistSettings { min_interval_secs: 0, ..AssistSettings::default() }
}

fn user_text(body: &Value) -> String {
    body["messages"][0]["content"].as_str().unwrap().to_string()
}

#[test]
fn the_instructions_come_from_the_language_spec_and_leave_out_features_not_yet_built() {
    let system = prompt::system_prompt();
    for entry in script::catalog::ENTRIES.iter().filter(|e| e.kind != script::catalog::EntryKind::Keyword && script::catalog::Mode::Strategy.unavailable(e.name).is_none()) {
        assert!(system.contains(&format!("`{}", entry.name)), "지시문에 `{}`이 없다", entry.name);
    }
    for taught in ["## 1. 한 장 예시", "## 3. 받는 문법", "### 4.1 이름을 밝혀 막는 다섯 가지", "## 5. 파이썬과 뜻이 다른 곳 세 가지", "## 6. 계열", "## 7. 내장 함수", "## 8. 전략 함수", "`import`는 쓸 수 없습니다", "미래참조입니다", "`defined(x)`"] {
        assert!(system.contains(taught), "지시문에 {taught:?}가 없다");
    }
    for taught in ["`tf(period, 식)`", "`rank_top(x, n)`", "`rank_pct(x)`", "`universe(markets=", "`for i in range(3):`", "### 3.0 `for`·`if` 문장", "`add_position(", "`rebalance(", "`size_risk(", "`size_volatility(", "`fills(volume_share=", "`holdout(pct)`", "지수 종가", "`program_net`", "`market_cap`", "`cum_day(x)`", "`since(c, x)`", "`obv()`", "`adx(n=14)`", "`beta(a, b, n)`", "`poc(n=60)`"] {
        assert!(system.contains(taught), "지시문에 {taught:?}가 없다");
    }
    for later in ["## 9. 체결 규칙", "## 10. 한도", "## 13. LLM 지시문"] {
        assert!(!system.contains(later), "지시문에 아직 없는 기능이나 다른 절 {later:?}가 들어갔다");
    }
}

#[test]
fn the_request_body_carries_only_the_instructions_the_code_and_the_sentence() {
    let system = prompt::system_prompt();
    let errors = vec!["2줄 16칸: `smaa`라는 이름이 없습니다. `sma`를 뜻했나요?".to_string()];
    let turn = prompt::Turn { current: Some(CURRENT), sentence: "손절 10%로 바꾸고 20일선 위에서만 사줘", failed: Some(prompt::Failed { source: BAD, errors: &errors }) };
    let body = prompt::request_body("claude-haiku-5-5", 4_000, true, &system, &turn);
    let mut keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["fallbacks", "max_tokens", "messages", "model", "output_config", "system"]);
    assert_eq!((body["model"].as_str(), body["max_tokens"].as_u64(), body["fallbacks"].as_str()), (Some("claude-haiku-5-5"), Some(4_000), Some("default")));
    assert_eq!(body["system"], json!([{ "type": "text", "text": system, "cache_control": { "type": "ephemeral" } }]));
    assert_eq!(body["messages"].as_array().unwrap().len(), 1, "이전 대화는 보내지 않는다");
    assert_eq!(body["messages"][0]["role"], "user");
    assert_eq!(
        user_text(&body),
        "[지금 코드]\n```python\nstrategy(\"지금 전략\")\nbuy(when=close > open)\nstop_loss(8)\n```\n\n[이번에 한 말]\n손절 10%로 바꾸고 20일선 위에서만 사줘\n\n[직전 답이 컴파일 검사에서 떨어졌다. 오류를 고친 코드 전체를 다시 돌려준다]\n```python\nstrategy(\"고친 전략\")\nbuy(when=close > smaa(close, 20))\n```\n- 2줄 16칸: `smaa`라는 이름이 없습니다. `sma`를 뜻했나요?\n"
    );
    assert_eq!(body["output_config"], json!({ "effort": "low", "format": { "type": "json_schema", "schema": { "type": "object", "properties": { "source": { "type": "string" } }, "required": ["source"], "additionalProperties": false } } }));
    let fresh = prompt::request_body("m", 10, false, &system, &prompt::Turn { current: None, sentence: "골든크로스에 사", failed: None });
    assert!(fresh.get("fallbacks").is_none());
    assert_eq!(user_text(&fresh), "[지금 코드]\n없음. 새 전략을 쓴다.\n\n[이번에 한 말]\n골든크로스에 사\n");
}

#[test]
fn the_system_instructions_stay_under_the_token_ceiling_the_hold_assumes() {
    let system = prompt::system_prompt();
    let chars = system.chars().count() as u64;
    assert!(chars * 2 / 3 <= pricing::SYSTEM_TOKENS_CEILING, "지시문이 {chars}자까지 커졌다(1.5자≈1토큰). SYSTEM_TOKENS_CEILING을 함께 고친다");
}

#[test]
fn settings_refuse_unknown_models_and_fallbacks_a_model_cannot_serve() {
    assert!(AssistSettings::default().validate().is_ok());
    assert_eq!((AssistSettings::default().model.as_str(), AssistSettings::default().fallbacks), ("claude-haiku-5-5", false));
    assert!(AssistSettings { fallbacks: true, ..AssistSettings::default() }.validate().is_err(), "Haiku는 서버 측 fallback이 없다");
    assert!(AssistSettings { model: "claude-sonnet-5-5".into(), fallbacks: true, ..AssistSettings::default() }.validate().is_ok());
    assert!(AssistSettings { model: "claude-mystery-9".into(), ..AssistSettings::default() }.validate().is_err());
    assert!(AssistSettings { request_deadline_secs: 96, ..AssistSettings::default() }.validate().is_err());
    assert!(AssistSettings { request_deadline_secs: 30, ..AssistSettings::default() }.validate().is_err());
}

#[tokio::test]
async fn compiling_code_is_returned_and_all_four_token_kinds_and_the_cost_are_counted_for_the_account() {
    let reply = Ok(Reply { answer: Answer::Code(GOOD.into()), tokens: TokenUse { input: 1_000, cache_read: 5_000, cache_write: 2_000, output: 300 }, model: Some("claude-haiku-5-5".into()) });
    let bench = Bench::new(quick(), vec![reply]).await;
    match bench.ask("acct-a", "손절 10%로 바꾸고 20일선 위에서만 사줘").await {
        ScriptAssistResponse::Done { source, attempts, usage } => {
            assert_eq!((source.as_str(), attempts), (GOOD, 1));
            assert_eq!(usage.spent, AssistSpent { day_calls: 1, month_calls: 1, day_tokens: 8_300, month_tokens: 8_300 });
            assert_eq!(usage.limits, DEFAULT_LIMITS);
        }
        other => panic!("코드가 돌아와야 한다: {other:?}"),
    }
    let row: (i64, i64, i64, i64, i64) = sqlx::query_as("SELECT input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_micros FROM llm_usage WHERE user_id = 'acct-a'").fetch_one(bench.db.read()).await.unwrap();
    assert_eq!(row, (1_000, 5_000, 2_000, 300, 100 + 50 + 250 + 150));
    assert_eq!(bench.spent("acct-b").await, AssistSpent::default(), "다른 계정 사용량과 섞이지 않는다");
    let columns: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('llm_usage') ORDER BY cid").fetch_all(bench.db.read()).await.unwrap();
    assert_eq!(columns, ["user_id", "day", "calls", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_micros"], "사용량 저장소에는 말·코드·응답 본문을 두지 않는다");
}

#[tokio::test]
async fn the_answering_model_sets_the_price_even_when_a_fallback_replied() {
    let reply = Ok(Reply { answer: Answer::Code(GOOD.into()), tokens: tokens(1_000_000, 1_000_000), model: Some("claude-opus-5-5".into()) });
    let unknown = Ok(Reply { answer: Answer::Code(GOOD.into()), tokens: tokens(1_000_000, 0), model: Some("claude-mystery-9".into()) });
    let bench = Bench::new(AssistSettings { limits: AssistLimits { day_tokens: 100_000_000, month_tokens: 100_000_000, ..DEFAULT_LIMITS }, ..quick() }, vec![reply, unknown]).await;
    bench.ask("acct-a", "하나").await;
    bench.pass(10);
    bench.ask("acct-a", "둘").await;
    let costs: Vec<i64> = sqlx::query_scalar("SELECT cost_micros FROM llm_usage WHERE user_id = 'acct-a'").fetch_all(bench.db.read()).await.unwrap();
    assert_eq!(costs, [4_000_000 + 20_000_000 + 4_000_000], "Opus 답과 모르는 모델 답은 가장 비싼 단가로 센다");
}

#[tokio::test]
async fn progress_events_arrive_in_order_ending_with_the_result() {
    let bench = Bench::new(quick(), vec![code(BAD, 10, 1), code(GOOD, 10, 1)]).await;
    let run = bench.try_ask("acct-a", "20일선 위에서만 사줘").await.unwrap();
    let names: Vec<String> = run
        .events
        .iter()
        .map(|event| match event {
            AssistEvent::Progress(AssistProgress::Asking { attempt }) => format!("asking {attempt}"),
            AssistEvent::Progress(AssistProgress::Checking { attempt }) => format!("checking {attempt}"),
            AssistEvent::Progress(AssistProgress::Retrying { attempt, errors }) => format!("retrying {attempt} {errors}"),
            AssistEvent::Result(ScriptAssistResponse::Done { attempts, .. }) => format!("done {attempts}"),
            AssistEvent::Result(other) => format!("{other:?}"),
        })
        .collect();
    assert_eq!(names, ["asking 1", "checking 1", "retrying 2 1", "checking 2", "done 2"]);
    assert!(matches!(run.response, ScriptAssistResponse::Done { attempts: 2, .. }));
}

#[tokio::test]
async fn code_that_fails_the_compile_check_is_asked_again_with_the_errors_and_each_retry_counts() {
    let bench = Bench::new(quick(), vec![code(BAD, 1_000, 100), code(GOOD, 1_200, 120)]).await;
    let ScriptAssistResponse::Done { source, attempts, usage } = bench.ask("acct-a", "20일선 위에서만 사줘").await else { panic!("두 번째 답은 통과한다") };
    assert_eq!((source.as_str(), attempts, usage.spent.day_calls, usage.spent.day_tokens), (GOOD, 2, 2, 2_420));
    let bodies = bench.provider.bodies();
    assert!(!user_text(&bodies[0]).contains("직전 답"));
    let retry = user_text(&bodies[1]);
    assert!(retry.contains("buy(when=close > smaa(close, 20))") && retry.contains("`smaa`라는 이름이 없습니다"), "재질의에 직전 코드와 오류 문장이 실린다: {retry}");
    assert!(retry.starts_with("[지금 코드]\n```python\nstrategy(\"지금 전략\")"), "재질의도 원래 코드에서 시작한다");
}

#[tokio::test]
async fn after_three_failing_answers_nothing_is_applied() {
    let bench = Bench::new(quick(), vec![code(BAD, 10, 1), code(BAD, 10, 1), code("import os\n", 10, 1)]).await;
    let ScriptAssistResponse::Failed { attempts, diagnostics, usage, reason } = bench.ask("acct-a", "아무거나").await else { panic!("적용하지 않는다") };
    assert_eq!((attempts, usage.spent.day_calls), (3, 3));
    assert!(reason.contains("컴파일 검사"), "{reason}");
    assert!(diagnostics[0].message.contains("`import`는 쓸 수 없습니다"), "마지막 답의 오류를 보인다: {diagnostics:?}");
}

#[tokio::test]
async fn a_spent_daily_limit_refuses_without_calling_until_the_next_kst_midnight() {
    let settings = AssistSettings { limits: AssistLimits { day_calls: 2, ..DEFAULT_LIMITS }, ..quick() };
    let bench = Bench::new(settings, vec![code(GOOD, 10, 1), code(GOOD, 10, 1), code(GOOD, 10, 1)]).await;
    assert!(matches!(bench.ask("acct-a", "하나").await, ScriptAssistResponse::Done { .. }));
    assert!(matches!(bench.ask("acct-a", "둘").await, ScriptAssistResponse::Done { .. }));
    let refusal = bench.try_ask("acct-a", "셋").await.err().expect("한도에 걸린다");
    assert_eq!((refusal.code, refusal.scope, refusal.message.as_str(), refusal.retry_at.as_deref()), (RefusalCode::AiQuotaExceeded, Some(QuotaScope::DayCalls), "오늘 AI 요청 2회를 다 썼습니다", Some("2026-12-02T00:00:00+09:00")));
    assert_eq!(refusal.usage.map(|usage| usage.spent.day_calls), Some(2));
    assert_eq!(refusal.code.status(), 429);
    assert_eq!(bench.provider.bodies().len(), 2, "한도에 걸리면 LLM을 부르지 않는다");
    assert!(matches!(bench.ask("acct-b", "다른 계정").await, ScriptAssistResponse::Done { .. }), "한도는 계정마다 따로다");
    bench.pass(14 * 3600);
    assert_eq!(bench.spent("acct-a").await, AssistSpent { day_calls: 0, month_calls: 2, day_tokens: 0, month_tokens: 22 }, "KST 자정에 하루 사용량이 비고 달 사용량은 남는다");
}

#[tokio::test]
async fn a_retry_that_would_cross_the_limit_is_not_sent_and_ends_as_limited() {
    let settings = AssistSettings { limits: AssistLimits { day_calls: 1, ..DEFAULT_LIMITS }, ..quick() };
    let bench = Bench::new(settings, vec![code(BAD, 10, 1)]).await;
    let ScriptAssistResponse::Limited { code, reason, retry_at, usage } = bench.ask("acct-a", "하나").await else { panic!("다시 묻지 못한다") };
    assert_eq!(code, RefusalCode::AiQuotaExceeded);
    assert!(reason.starts_with("오늘 AI 요청 1회를 다 썼습니다"), "{reason}");
    assert_eq!((retry_at.as_deref(), usage.spent.day_calls), (Some("2026-12-02T00:00:00+09:00"), 1));
    assert_eq!(bench.provider.bodies().len(), 1);
}

#[tokio::test]
async fn the_monthly_token_limit_resets_on_the_first_of_the_month() {
    let settings = AssistSettings { limits: AssistLimits { month_tokens: 1_000, ..DEFAULT_LIMITS }, ..quick() };
    let bench = Bench::new(settings, vec![code(GOOD, 900, 200), code(GOOD, 10, 1)]).await;
    *bench.now.lock().unwrap() = at(2026, 11, 30, 23, 0, 0);
    assert!(matches!(bench.ask("acct-a", "하나").await, ScriptAssistResponse::Done { .. }));
    let refusal = bench.try_ask("acct-a", "둘").await.err().expect("달 토큰 한도");
    assert_eq!((refusal.scope, refusal.message.as_str(), refusal.retry_at.as_deref()), (Some(QuotaScope::MonthTokens), "이번 달 AI 토큰 1000개를 다 썼습니다", Some("2026-12-01T00:00:00+09:00")));
    bench.pass(3600);
    assert!(matches!(bench.ask("acct-a", "셋").await, ScriptAssistResponse::Done { .. }), "새 달에는 다시 묻는다");
}

#[tokio::test]
async fn an_account_override_replaces_the_server_default() {
    let bench = Bench::new(quick(), vec![]).await;
    let mut tx = bench.db.begin_write().await.unwrap();
    sqlx::query("INSERT INTO llm_limits (user_id, day_calls) VALUES ('acct-a', 0)").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    let refusal = bench.try_ask("acct-a", "하나").await.err().expect("계정 한도 0");
    assert_eq!(refusal.usage.map(|usage| usage.limits), Some(AssistLimits { day_calls: 0, ..DEFAULT_LIMITS }));
}

#[tokio::test]
async fn requests_closer_than_the_minimum_interval_are_refused_and_one_account_runs_one_attempt_at_a_time() {
    let settings = AssistSettings { min_interval_secs: 5, ..AssistSettings::default() };
    let bench = Bench::new(settings, vec![code(GOOD, 10, 1), code(GOOD, 10, 1), code(GOOD, 10, 1)]).await;
    assert!(matches!(bench.ask("acct-a", "하나").await, ScriptAssistResponse::Done { .. }));
    bench.pass(2);
    let refusal = bench.try_ask("acct-a", "둘").await.err().expect("간격");
    assert_eq!((refusal.code, refusal.message.as_str(), refusal.retry_at.as_deref()), (RefusalCode::AiTooSoon, "AI 요청은 5초에 한 번입니다", Some("2026-12-01T10:00:05+09:00")));
    bench.pass(3);
    let running = bench.start("acct-a", "셋").await.ok().expect("간격이 지나면 들어간다");
    let busy = bench.try_ask("acct-a", "넷").await.err().expect("진행 중");
    assert_eq!((busy.code, busy.code.status()), (RefusalCode::AiInFlight, 409));
    let (sender, _receiver) = mpsc::channel(32);
    running.run(sender).await;
    bench.pass(10);
    assert!(matches!(bench.ask("acct-a", "다섯").await, ScriptAssistResponse::Done { .. }), "끝나면 다시 들어간다");
}

#[tokio::test]
async fn provider_failures_and_refusals_apply_nothing_new_but_the_attempt_counts() {
    let refused = Ok(Reply { answer: Answer::Refused, tokens: tokens(7, 0), model: None });
    let bench = Bench::new(quick(), vec![Err(ProviderFailure::Unreachable), refused]).await;
    let ScriptAssistResponse::Unavailable { reason } = bench.ask("acct-a", "하나").await else { panic!("연결 실패") };
    assert_eq!(reason, "LLM 서버에 닿지 못했습니다");
    assert_eq!(bench.spent("acct-a").await, AssistSpent { day_calls: 1, month_calls: 1, ..AssistSpent::default() }, "시도는 1회로 세고 토큰은 모른다");
    let ScriptAssistResponse::Failed { reason, .. } = bench.ask("acct-a", "둘").await else { panic!("거절") };
    assert_eq!(reason, "AI가 이 요청에는 답하지 않았습니다");
    assert_eq!(bench.spent("acct-a").await.day_tokens, 7);
}

#[tokio::test]
async fn a_timed_out_attempt_is_charged_the_held_amount_because_the_upstream_may_have_run() {
    let bench = Bench::new(quick(), vec![Err(ProviderFailure::TimedOut)]).await;
    let ScriptAssistResponse::Unavailable { .. } = bench.ask("acct-a", "하나").await else { panic!("시간 초과") };
    let spent = bench.spent("acct-a").await;
    let (hold_tokens, _) = pricing::hold_for(prompt::user_message(&prompt::Turn { current: Some(CURRENT), sentence: "하나", failed: None }).len(), DEFAULT_MAX_OUTPUT, DEFAULT_MODEL, false);
    assert_eq!((spent.day_calls, spent.day_tokens), (1, hold_tokens as u32));
}

#[tokio::test]
async fn the_request_deadline_stops_a_retry_that_cannot_finish_in_time() {
    let bench = Bench::new(quick(), vec![code(BAD, 10, 1), code(BAD, 10, 1), code(GOOD, 10, 1)]).await;
    let now = bench.now.clone();
    bench.provider.during_each_ask(move || {
        let mut at = now.lock().unwrap();
        *at = at.plus_secs(35);
    });
    let ScriptAssistResponse::Failed { reason, attempts, usage, .. } = bench.ask("acct-a", "하나").await else { panic!("마감") };
    assert_eq!((reason.as_str(), attempts, usage.spent.day_calls), ("시간 안에 고치지 못해 적용하지 않았습니다", 2, 2));
    assert_eq!(bench.provider.bodies().len(), 2, "남은 시간이 시도 타임아웃보다 짧으면 세 번째는 묻지 않는다");
}

#[tokio::test]
async fn cancelling_settles_the_attempt_in_flight_and_asks_no_further() {
    let bench = Bench::new(quick(), vec![code(BAD, 100, 10), code(GOOD, 100, 10)]).await;
    let started = bench.start("acct-a", "하나").await.ok().expect("입장");
    let (sender, receiver) = mpsc::channel(32);
    let receiver = Arc::new(Mutex::new(Some(receiver)));
    let held = receiver.clone();
    bench.provider.during_each_ask(move || {
        held.lock().unwrap().take();
    });
    let response = started.run(sender).await;
    assert!(matches!(response, ScriptAssistResponse::Unavailable { .. }));
    assert_eq!(bench.provider.bodies().len(), 1, "취소한 뒤에는 다시 묻지 않는다");
    assert_eq!(bench.spent("acct-a").await, AssistSpent { day_calls: 1, month_calls: 1, day_tokens: 110, month_tokens: 110 }, "이미 보낸 한 번은 사용량에 들어간다");
    bench.pass(10);
    assert!(bench.start("acct-a", "다시").await.is_ok(), "정산이 끝나 진행 중 표시가 풀렸다");
}

#[tokio::test]
async fn a_retry_inside_one_request_is_not_held_to_the_minimum_interval() {
    let bench = Bench::new(AssistSettings::default(), vec![code(BAD, 1_000, 100), code(GOOD, 1_200, 120)]).await;
    let ScriptAssistResponse::Done { attempts, usage, .. } = bench.ask("acct-a", "20일선 위에서만 사줘").await else { panic!("같은 요청의 재시도는 간격에 걸리지 않는다") };
    assert_eq!((attempts, usage.spent.day_calls), (2, 2));
    let Err(refusal) = bench.try_ask("acct-a", "또 물어봐").await else { panic!("새 요청은 최소 간격을 지킨다") };
    assert_eq!(refusal.code, RefusalCode::AiTooSoon);
}

struct Hanging {
    asked: tokio::sync::Notify,
}

impl Provider for Hanging {
    fn ask<'a>(&'a self, _body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            self.asked.notify_one();
            futures::future::pending().await
        })
    }
}

#[tokio::test]
async fn a_disconnect_aborts_the_provider_request_and_charges_the_held_amount() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::test_at(&dir.path().join("vally.db")).await;
    let provider = Arc::new(Hanging { asked: tokio::sync::Notify::new() });
    let settings = quick();
    let ledger = Arc::new(SqliteLedger::new(db.clone(), settings.limits, 0));
    let service = Arc::new(AssistService::with_provider(settings, Some(provider.clone() as Arc<dyn Provider>)));
    let now = at(2026, 12, 1, 10, 0, 0);
    let clock: AssistClock = Arc::new(move || now);
    let started = service.start(ledger.clone(), QuotaKey::new("acct-a"), Bench::request("하나"), clock.clone()).await.ok().expect("입장");
    let (sender, receiver) = mpsc::channel(32);
    let running = tokio::spawn(started.run(sender));
    provider.asked.notified().await;
    drop(receiver);
    let response = tokio::time::timeout(Duration::from_secs(5), running).await.expect("끊기면 공급자 응답을 기다리지 않고 끝난다").unwrap();
    assert!(matches!(response, ScriptAssistResponse::Unavailable { .. }));
    let spent = usage::spent(&db, "acct-a", now.kst_date()).await.unwrap();
    assert_eq!((spent.day_calls, spent.day_tokens > 0), (1, true), "중단한 시도는 예약액을 그대로 청구한다");
    assert!(service.start(ledger, QuotaKey::new("acct-a"), Bench::request("다시"), clock).await.is_ok(), "정산이 끝나 진행 중 표시가 풀렸다");
}

struct BrokenUsage;

impl AssistLedger for BrokenUsage {
    fn usage<'a>(&'a self, _key: &'a QuotaKey, _now: KstTime) -> BoxFuture<'a, Result<AssistUsage, LedgerFailure>> {
        Box::pin(async { Err(LedgerFailure("relation \"ai_usage_days\" does not exist".into())) })
    }

    fn reserve<'a>(&'a self, _key: &'a QuotaKey, _hold: Hold, _now: KstTime, _pacing: Pacing) -> BoxFuture<'a, Result<Admission, LedgerFailure>> {
        Box::pin(async { Ok(Admission::Held { reservation: ReservationId(1), usage: AssistUsage { spent: AssistSpent::default(), limits: DEFAULT_LIMITS } }) })
    }

    fn settle<'a>(&'a self, _reservation: ReservationId, _spend: Spend, _now: KstTime) -> BoxFuture<'a, Result<(), LedgerFailure>> {
        Box::pin(async { Ok(()) })
    }

    fn budget_state<'a>(&'a self, _now: KstTime) -> BoxFuture<'a, Result<BudgetState, LedgerFailure>> {
        Box::pin(async { Ok(BudgetState::Open) })
    }
}

#[tokio::test]
async fn a_ledger_error_in_the_stream_shows_a_generic_reason_not_the_database_text() {
    let provider = Scripted::new(vec![code(GOOD, 100, 10)]);
    let service = Arc::new(AssistService::with_provider(quick(), Some(provider as Arc<dyn Provider>)));
    let now = at(2026, 12, 1, 10, 0, 0);
    let clock: AssistClock = Arc::new(move || now);
    let started = service.start(Arc::new(BrokenUsage), QuotaKey::new("acct-a"), Bench::request("하나"), clock).await.ok().expect("입장");
    let (sender, _receiver) = mpsc::channel(32);
    let ScriptAssistResponse::Unavailable { reason } = started.run(sender).await else { panic!("원장을 읽지 못했다") };
    assert_eq!(reason, LedgerFailure::USER_REASON);
    assert!(!reason.contains("ai_usage_days"));
}

#[tokio::test]
async fn without_an_operator_key_the_service_is_off_and_says_so_instead_of_pretending_the_route_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::test_at(&dir.path().join("vally.db")).await;
    let service = Arc::new(AssistService::new(AssistSettings::default()));
    assert!(!service.enabled());
    let ledger = Arc::new(SqliteLedger::new(db, DEFAULT_LIMITS, 0));
    let clock: AssistClock = Arc::new(|| at(2026, 12, 1, 9, 0, 0));
    let refused = service.start(ledger.clone(), QuotaKey::new("acct-a"), Bench::request("하나"), clock.clone()).await.err();
    let Some(StartFailure::Refused(refusal)) = refused else { panic!("꺼짐") };
    assert_eq!((refusal.code, refusal.code.status()), (RefusalCode::AiDisabled, 503));
    let status = service.status(ledger.as_ref(), &QuotaKey::new("acct-a"), clock(), None).await.unwrap();
    assert_eq!((status.availability, status.usage.is_none(), status.day_reset_at.as_str(), status.month_reset_at.as_str()), (Availability::Disabled, true, "2026-12-02T00:00:00+09:00", "2027-01-01T00:00:00+09:00"));
}

#[tokio::test]
async fn the_status_reports_usage_and_reset_times_when_ready() {
    let bench = Bench::new(quick(), vec![code(GOOD, 10, 1)]).await;
    bench.ask("acct-a", "하나").await;
    let status = bench.service.status(bench.ledger.as_ref(), &QuotaKey::new("acct-a"), bench.clock()(), None).await.unwrap();
    assert_eq!((status.availability, status.usage.map(|usage| usage.spent.day_calls), status.retry_at), (Availability::Ready, Some(1), None));
    let paused = bench.service.status(bench.ledger.as_ref(), &QuotaKey::new("acct-a"), bench.clock()(), Some(at(2026, 12, 1, 10, 1, 0))).await.unwrap();
    assert_eq!((paused.availability, paused.retry_at.as_deref()), (Availability::UpstreamPaused, Some("2026-12-01T10:01:00+09:00")));
}

#[tokio::test]
async fn bad_requests_are_refused_before_anything_is_reserved() {
    let bench = Bench::new(quick(), vec![]).await;
    for sentence in ["   ", &"말".repeat(SENTENCE_LIMIT + 1)] {
        assert!(matches!(bench.start("acct-a", sentence).await, Err(StartFailure::Invalid(_))));
    }
    let big = ScriptAssistRequest { source: "x".repeat(SOURCE_LIMIT + 1), sentence: "하나".into(), mode: ScriptAssistMode::Edit };
    assert!(matches!(bench.service.start(bench.ledger.clone(), QuotaKey::new("acct-a"), big, bench.clock()).await, Err(StartFailure::Invalid(_))));
    assert_eq!(bench.spent("acct-a").await, AssistSpent::default());
}

#[tokio::test]
async fn settling_twice_or_an_unknown_reservation_changes_nothing() {
    let bench = Bench::new(quick(), vec![]).await;
    let key = QuotaKey::new("acct-a");
    let Ok(Admission::Held { reservation, .. }) = bench.ledger.reserve(&key, ledger::Hold { tokens: 100, micros: 10 }, bench.clock()(), ledger::Pacing::Enforced).await else { panic!("입장") };
    let spend = Spend { model: "claude-haiku-5-5".into(), charge: Charge::Actual { tokens: tokens(5, 5), micros: 1 }, outcome: AttemptOutcome::Compiled, attempt: 1, latency_ms: 1, upstream_status: Some(200) };
    bench.ledger.settle(reservation, spend.clone(), bench.clock()()).await.unwrap();
    bench.ledger.settle(reservation, spend, bench.clock()()).await.unwrap();
    assert_eq!(bench.spent("acct-a").await.day_calls, 1);
    assert!(matches!(bench.ledger.reserve(&key, ledger::Hold { tokens: 1, micros: 1 }, bench.clock()(), ledger::Pacing::Enforced).await, Ok(Admission::Held { .. } | Admission::Refused(Refusal::TooSoon { .. }))));
}

#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Vec<(HeaderMap, Value)>>>);

async fn fake_messages(State(seen): State<Seen>, headers: HeaderMap, axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
    seen.0.lock().unwrap().push((headers, body));
    axum::Json(json!({
        "id": "msg_fake", "type": "message", "role": "assistant", "model": "claude-sonnet-5-5",
        "content": [{ "type": "thinking", "thinking": "" }, { "type": "text", "text": json!({ "source": GOOD }).to_string() }],
        "stop_reason": "end_turn",
        "usage": { "input_tokens": 40, "output_tokens": 30, "cache_creation_input_tokens": 2000, "cache_read_input_tokens": 500 }
    }))
}

#[tokio::test]
async fn the_anthropic_provider_sends_the_key_only_as_a_header_and_reads_the_answer_and_all_tokens() {
    let seen = Seen::default();
    let app = axum::Router::new().route("/v1/messages", post(fake_messages)).with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let provider = Anthropic::new(&base, Secret::new("FAKE-operator-key".into()), true, Duration::from_secs(5));
    let body = prompt::request_body("claude-sonnet-5-5", 4_000, true, "지시문", &prompt::Turn { current: None, sentence: "하나", failed: None });
    let reply = provider.ask(&body).await.unwrap();
    assert_eq!(reply, Reply { answer: Answer::Code(GOOD.into()), tokens: TokenUse { input: 40, cache_read: 500, cache_write: 2_000, output: 30 }, model: Some("claude-sonnet-5-5".into()) });
    let (headers, sent) = seen.0.lock().unwrap()[0].clone();
    assert_eq!(headers["x-api-key"], "FAKE-operator-key");
    assert_eq!(headers["anthropic-version"], prompt::API_VERSION);
    assert_eq!(headers["anthropic-beta"], prompt::FALLBACK_BETA);
    assert_eq!(sent, body);
    assert!(!sent.to_string().contains("FAKE-operator-key"), "키는 본문에 싣지 않는다");
}

#[test]
fn stop_reasons_other_than_a_finished_answer_give_no_code() {
    let message = |stop: &str, text: &str| serde_json::from_value::<provider::Message>(json!({ "content": [{ "type": "text", "text": text }], "stop_reason": stop, "usage": { "input_tokens": 1, "output_tokens": 2 } })).unwrap().reply().answer;
    assert_eq!(message("refusal", ""), Answer::Refused);
    assert_eq!(message("max_tokens", "{\"source\": \"buy("), Answer::Cut);
    assert_eq!(message("end_turn", "코드입니다"), Answer::Unreadable);
}
