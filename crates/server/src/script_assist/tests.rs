use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use serde_json::{Value, json};

use super::provider::{Answer, Anthropic, Provider, ProviderFailure, Reply, Tokens};
use super::usage::{AssistLimits, AssistSpent};
use super::*;
use crate::config::Secret;

const GOOD: &str = "strategy(\"고친 전략\")\nbuy(when=close > sma(close, 20))\nstop_loss(10)\n";
const BAD: &str = "strategy(\"고친 전략\")\nbuy(when=close > smaa(close, 20))\n";
const CURRENT: &str = "strategy(\"지금 전략\")\nbuy(when=close > open)\nstop_loss(8)\n";

struct Scripted {
    replies: Mutex<VecDeque<Result<Reply, ProviderFailure>>>,
    bodies: Mutex<Vec<Value>>,
}

impl Scripted {
    fn new(replies: Vec<Result<Reply, ProviderFailure>>) -> Arc<Scripted> {
        Arc::new(Scripted { replies: Mutex::new(replies.into()), bodies: Mutex::new(Vec::new()) })
    }

    fn bodies(&self) -> Vec<Value> {
        self.bodies.lock().unwrap().clone()
    }
}

impl Provider for Scripted {
    fn ask<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            self.bodies.lock().unwrap().push(body.clone());
            self.replies.lock().unwrap().pop_front().expect("정한 답보다 많이 물었다")
        })
    }
}

fn code(source: &str, input: u64, output: u64) -> Result<Reply, ProviderFailure> {
    Ok(Reply { answer: Answer::Code(source.into()), tokens: Tokens { input, output } })
}

fn at(y: i32, m: u8, d: u8, h: u32, min: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(h, min, s).unwrap())
}

struct Bench {
    _dir: tempfile::TempDir,
    db: AppDb,
    service: AssistService,
    provider: Arc<Scripted>,
    now: Arc<Mutex<KstTime>>,
}

impl Bench {
    async fn new(settings: AssistSettings, replies: Vec<Result<Reply, ProviderFailure>>) -> Bench {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let provider = Scripted::new(replies);
        let service = AssistService::with_provider(settings, Some(provider.clone() as Arc<dyn Provider>));
        Bench { _dir: dir, db, service, provider, now: Arc::new(Mutex::new(at(2026, 12, 1, 10, 0, 0))) }
    }

    async fn ask(&self, user: &str, sentence: &str) -> ScriptAssistResponse {
        let now = self.now.clone();
        let request = ScriptAssistRequest { source: CURRENT.into(), sentence: sentence.into(), mode: ScriptAssistMode::Edit };
        self.service.assist(&self.db, user, move || *now.lock().unwrap(), &request).await.unwrap()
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
    for entry in script::catalog::ENTRIES.iter().filter(|e| e.kind != script::catalog::EntryKind::Keyword) {
        assert!(system.contains(&format!("`{}", entry.name)), "지시문에 `{}`이 없다", entry.name);
    }
    for taught in ["## 1. 한 장 예시", "## 3. 받는 문법", "### 4.1 이름을 밝혀 막는 다섯 가지", "## 5. 파이썬과 뜻이 다른 곳 세 가지", "## 6. 계열", "## 7. 내장 함수", "## 8. 전략 함수", "`import`는 쓸 수 없습니다", "미래참조입니다", "`defined(x)`"] {
        assert!(system.contains(taught), "지시문에 {taught:?}가 없다");
    }
    for taught in ["`tf(period, 식)`", "`rank_top(x, n)`", "`rank_pct(x)`", "`universe(markets=", "`for i in range(3):`", "### 3.0 `for`·`if` 문장", "`add_position(", "`rebalance(", "`size_risk(", "`size_volatility(", "`fills(volume_share=", "`holdout(pct)`", "지수 종가", "`program_net`", "`market_cap`"] {
        assert!(system.contains(taught), "지시문에 {taught:?}가 없다");
    }
    for later in ["## 9. 체결 규칙", "## 10. 한도", "## 13. LLM 지시문", "`obv`"] {
        assert!(!system.contains(later), "지시문에 아직 없는 기능이나 다른 절 {later:?}가 들어갔다");
    }
}

#[test]
fn the_request_body_carries_only_the_instructions_the_code_and_the_sentence() {
    let system = prompt::system_prompt();
    let errors = vec!["2줄 16칸: `smaa`라는 이름이 없습니다. `sma`를 뜻했나요?".to_string()];
    let turn = prompt::Turn { current: Some(CURRENT), sentence: "손절 10%로 바꾸고 20일선 위에서만 사줘", failed: Some(prompt::Failed { source: BAD, errors: &errors }) };
    let body = prompt::request_body("claude-sonnet-5-5", 4_000, true, &system, &turn);
    let mut keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["fallbacks", "max_tokens", "messages", "model", "output_config", "system"]);
    assert_eq!((body["model"].as_str(), body["max_tokens"].as_u64(), body["fallbacks"].as_str()), (Some("claude-sonnet-5-5"), Some(4_000), Some("default")));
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

#[tokio::test]
async fn compiling_code_is_returned_and_the_call_and_tokens_are_counted_for_the_account() {
    let bench = Bench::new(quick(), vec![code(GOOD, 5_000, 300)]).await;
    match bench.ask("acct-a", "손절 10%로 바꾸고 20일선 위에서만 사줘").await {
        ScriptAssistResponse::Done { source, attempts, usage } => {
            assert_eq!((source.as_str(), attempts), (GOOD, 1));
            assert_eq!(usage.spent, AssistSpent { day_calls: 1, month_calls: 1, day_tokens: 5_300, month_tokens: 5_300 });
            assert_eq!(usage.limits, DEFAULT_LIMITS);
        }
        other => panic!("코드가 돌아와야 한다: {other:?}"),
    }
    assert_eq!(bench.spent("acct-b").await, AssistSpent::default(), "다른 계정 사용량과 섞이지 않는다");
    let rows: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('llm_usage') ORDER BY cid").fetch_all(bench.db.read()).await.unwrap();
    assert_eq!(rows, ["user_id", "day", "calls", "input_tokens", "output_tokens"], "사용량 저장소에는 말·코드·응답 본문을 두지 않는다");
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
    let ScriptAssistResponse::Limited { reason, retry_at, usage } = bench.ask("acct-a", "셋").await else { panic!("한도에 걸린다") };
    assert_eq!((reason.as_str(), retry_at.as_str(), usage.spent.day_calls), ("오늘 AI 요청 2회를 다 썼습니다", "2026-12-02 00:00", 2));
    assert_eq!(bench.provider.bodies().len(), 2, "한도에 걸리면 LLM을 부르지 않는다");
    assert!(matches!(bench.ask("acct-b", "다른 계정").await, ScriptAssistResponse::Done { .. }), "한도는 계정마다 따로다");
    bench.pass(14 * 3600);
    assert_eq!(bench.spent("acct-a").await, AssistSpent { day_calls: 0, month_calls: 2, day_tokens: 0, month_tokens: 22 }, "KST 자정에 하루 사용량이 비고 달 사용량은 남는다");
}

#[tokio::test]
async fn a_retry_that_would_cross_the_limit_is_not_sent() {
    let settings = AssistSettings { limits: AssistLimits { day_calls: 1, ..DEFAULT_LIMITS }, ..quick() };
    let bench = Bench::new(settings, vec![code(BAD, 10, 1)]).await;
    let ScriptAssistResponse::Failed { reason, attempts, .. } = bench.ask("acct-a", "하나").await else { panic!("다시 묻지 못한다") };
    assert_eq!(attempts, 1);
    assert!(reason.starts_with("오늘 AI 요청 1회를 다 썼습니다"), "{reason}");
    assert_eq!(bench.provider.bodies().len(), 1);
}

#[tokio::test]
async fn the_monthly_token_limit_resets_on_the_first_of_the_month() {
    let settings = AssistSettings { limits: AssistLimits { month_tokens: 1_000, ..DEFAULT_LIMITS }, ..quick() };
    let bench = Bench::new(settings, vec![code(GOOD, 900, 200), code(GOOD, 10, 1)]).await;
    *bench.now.lock().unwrap() = at(2026, 11, 30, 23, 0, 0);
    assert!(matches!(bench.ask("acct-a", "하나").await, ScriptAssistResponse::Done { .. }));
    let ScriptAssistResponse::Limited { reason, retry_at, .. } = bench.ask("acct-a", "둘").await else { panic!("달 토큰 한도") };
    assert_eq!((reason.as_str(), retry_at.as_str()), ("이번 달 AI 토큰 1000개를 다 썼습니다", "2026-12-01 00:00"));
    bench.pass(3600);
    assert!(matches!(bench.ask("acct-a", "셋").await, ScriptAssistResponse::Done { .. }), "새 달에는 다시 묻는다");
}

#[tokio::test]
async fn an_account_override_replaces_the_server_default() {
    let bench = Bench::new(quick(), vec![]).await;
    let mut tx = bench.db.begin_write().await.unwrap();
    sqlx::query("INSERT INTO llm_limits (user_id, day_calls) VALUES ('acct-a', 0)").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    let ScriptAssistResponse::Limited { usage, .. } = bench.ask("acct-a", "하나").await else { panic!("계정 한도 0") };
    assert_eq!(usage.limits, AssistLimits { day_calls: 0, ..DEFAULT_LIMITS });
}

#[tokio::test]
async fn requests_closer_than_the_minimum_interval_are_refused() {
    let settings = AssistSettings { min_interval_secs: 5, ..AssistSettings::default() };
    let bench = Bench::new(settings, vec![code(GOOD, 10, 1), code(GOOD, 10, 1)]).await;
    assert!(matches!(bench.ask("acct-a", "하나").await, ScriptAssistResponse::Done { .. }));
    bench.pass(2);
    let ScriptAssistResponse::Limited { reason, retry_at, .. } = bench.ask("acct-a", "둘").await else { panic!("간격") };
    assert_eq!((reason.as_str(), retry_at.as_str()), ("AI 요청은 5초에 한 번입니다", "2026-12-01 10:00"));
    bench.pass(3);
    assert!(matches!(bench.ask("acct-a", "셋").await, ScriptAssistResponse::Done { .. }));
}

#[tokio::test]
async fn provider_failures_and_refusals_apply_nothing() {
    let bench = Bench::new(quick(), vec![Err(ProviderFailure::Unreachable), Ok(Reply { answer: Answer::Refused, tokens: Tokens { input: 7, output: 0 } })]).await;
    let ScriptAssistResponse::Unavailable { reason } = bench.ask("acct-a", "하나").await else { panic!("연결 실패") };
    assert_eq!(reason, "LLM 서버에 닿지 못했습니다");
    assert_eq!(bench.spent("acct-a").await, AssistSpent::default(), "답이 없으면 사용량이 늘지 않는다");
    let ScriptAssistResponse::Failed { reason, .. } = bench.ask("acct-a", "둘").await else { panic!("거절") };
    assert_eq!(reason, "AI가 이 요청에는 답하지 않았습니다");
    assert_eq!(bench.spent("acct-a").await.day_tokens, 7);
}

#[tokio::test]
async fn without_an_operator_key_the_service_is_off() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let service = AssistService::new(AssistSettings::default());
    assert!(!service.enabled());
    let request = ScriptAssistRequest { source: String::new(), sentence: "하나".into(), mode: ScriptAssistMode::New };
    let reply = service.assist(&db, "acct-a", || at(2026, 12, 1, 9, 0, 0), &request).await.unwrap();
    assert!(matches!(reply, ScriptAssistResponse::Unavailable { .. }));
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
    let provider = Anthropic::new(&base, Secret::new("FAKE-operator-key".into()), true);
    let body = prompt::request_body("claude-sonnet-5-5", 4_000, true, "지시문", &prompt::Turn { current: None, sentence: "하나", failed: None });
    let reply = provider.ask(&body).await.unwrap();
    assert_eq!(reply, Reply { answer: Answer::Code(GOOD.into()), tokens: Tokens { input: 2_540, output: 30 } });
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
