pub mod ledger;
pub mod pricing;
pub mod prompt;
pub mod provider;
pub mod sqlite_ledger;
pub mod stream;
pub mod usage;

use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::{Extension, Json, Router};
use domain::{KstDate, KstTime, TimeOfDay};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use ts_rs::TS;

use crate::api;
use crate::backtest_run::{BacktestDiagnostic, diagnostic};
use crate::config::Secret;
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::user_routes::read_json;
use ledger::{Admission, AssistLedger, AttemptOutcome, BudgetState, Charge, Hold, LedgerFailure, Pacing, QuotaKey, QuotaScope, Refusal, ReservationId, Spend};
use pricing::TokenUse;
use provider::{Answer, Provider, ProviderFailure, Reply};
use sqlite_ledger::SqliteLedger;
use usage::{AssistLimits, AssistUsage};

pub const ATTEMPTS: u32 = 3;
pub const SENTENCE_LIMIT: usize = 1_000;
pub const SOURCE_LIMIT: usize = 64 * 1024;
pub const BODY_LIMIT: usize = SOURCE_LIMIT + 16 * 1024;
pub const LOCAL_USER: &str = "local";
pub const DEFAULT_MODEL: &str = pricing::HAIKU_5_5;
pub const OFFICIAL_BASE_URL: &str = "https://api.anthropic.com";
pub const DEFAULT_LIMITS: AssistLimits = AssistLimits { day_calls: 30, month_calls: 300, day_tokens: 300_000, month_tokens: 3_000_000 };
pub const DEFAULT_MAX_OUTPUT: u32 = 4_000;
pub const DEFAULT_MIN_INTERVAL_SECS: i64 = 5;
pub const DEFAULT_ATTEMPT_TIMEOUT_SECS: u64 = 40;
pub const DEFAULT_REQUEST_DEADLINE_SECS: u64 = 90;
pub const MAX_REQUEST_DEADLINE_SECS: u64 = 95;
pub const KEEPALIVE: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct AssistSettings {
    pub key: Option<Secret<String>>,
    pub model: String,
    pub base_url: String,
    pub fallbacks: bool,
    pub limits: AssistLimits,
    pub max_output: u32,
    pub min_interval_secs: i64,
    pub attempt_timeout_secs: u64,
    pub request_deadline_secs: u64,
}

impl Default for AssistSettings {
    fn default() -> Self {
        AssistSettings {
            key: None,
            model: DEFAULT_MODEL.into(),
            base_url: OFFICIAL_BASE_URL.into(),
            fallbacks: false,
            limits: DEFAULT_LIMITS,
            max_output: DEFAULT_MAX_OUTPUT,
            min_interval_secs: DEFAULT_MIN_INTERVAL_SECS,
            attempt_timeout_secs: DEFAULT_ATTEMPT_TIMEOUT_SECS,
            request_deadline_secs: DEFAULT_REQUEST_DEADLINE_SECS,
        }
    }
}

impl AssistSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !pricing::known(&self.model) {
            return Err(format!("{}는 단가표에 없는 모델입니다. 비용을 셀 수 없어 시작하지 않습니다", self.model));
        }
        if self.fallbacks && !pricing::supports_fallbacks(&self.model) {
            return Err(format!("{}는 서버 측 fallback을 지원하지 않습니다. fallbacks를 끄세요", self.model));
        }
        if self.attempt_timeout_secs < 5 {
            return Err("시도 타임아웃은 5초 이상입니다".into());
        }
        if self.request_deadline_secs < self.attempt_timeout_secs || self.request_deadline_secs > MAX_REQUEST_DEADLINE_SECS {
            return Err(format!("요청 마감은 시도 타임아웃 이상 {MAX_REQUEST_DEADLINE_SECS}초 이하입니다"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ScriptAssistMode {
    New,
    Edit,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScriptAssistRequest {
    pub source: String,
    pub sentence: String,
    pub mode: ScriptAssistMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RefusalCode {
    AiDisabled,
    AiUpstreamPaused,
    AiBusy,
    AiInFlight,
    AiTooSoon,
    AiQuotaExceeded,
    AiBudgetExhausted,
    AiBlocked,
}

impl RefusalCode {
    pub fn status(self) -> u16 {
        match self {
            RefusalCode::AiDisabled | RefusalCode::AiUpstreamPaused | RefusalCode::AiBusy | RefusalCode::AiBudgetExhausted => 503,
            RefusalCode::AiInFlight => 409,
            RefusalCode::AiTooSoon | RefusalCode::AiQuotaExceeded => 429,
            RefusalCode::AiBlocked => 403,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AssistRefusal {
    pub code: RefusalCode,
    pub message: String,
    pub retry_at: Option<String>,
    pub scope: Option<QuotaScope>,
    pub usage: Option<AssistUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "stage", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum AssistProgress {
    Asking { attempt: u32 },
    Checking { attempt: u32 },
    Retrying { attempt: u32, errors: u32 },
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum ScriptAssistResponse {
    Done { source: String, attempts: u32, usage: AssistUsage },
    Failed { reason: String, attempts: u32, diagnostics: Vec<BacktestDiagnostic>, usage: AssistUsage },
    Limited { code: RefusalCode, reason: String, retry_at: Option<String>, usage: AssistUsage },
    Unavailable { reason: String },
}

#[derive(Debug, Clone)]
pub enum AssistEvent {
    Progress(AssistProgress),
    Result(ScriptAssistResponse),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Availability {
    Ready,
    Disabled,
    BudgetExhausted,
    UpstreamPaused,
    Blocked,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScriptAssistStatus {
    pub availability: Availability,
    pub usage: Option<AssistUsage>,
    pub day_reset_at: String,
    pub month_reset_at: String,
    pub retry_at: Option<String>,
}

pub type AssistClock = Arc<dyn Fn() -> KstTime + Send + Sync>;

pub struct AssistService {
    settings: AssistSettings,
    provider: Option<Arc<dyn Provider>>,
    system: String,
}

#[derive(Default)]
pub struct AssistSlot {
    service: OnceLock<Arc<AssistService>>,
    ledger: OnceLock<Arc<SqliteLedger>>,
}

impl AssistSlot {
    pub fn install(&self, service: AssistService) -> bool {
        self.service.set(Arc::new(service)).is_ok()
    }

    pub fn service(&self) -> &Arc<AssistService> {
        self.service.get_or_init(|| Arc::new(AssistService::new(AssistSettings::default())))
    }

    pub fn ledger(&self, db: &AppDb) -> Arc<dyn AssistLedger> {
        let settings = &self.service().settings;
        let ledger: Arc<SqliteLedger> = self.ledger.get_or_init(|| Arc::new(SqliteLedger::new(db.clone(), settings.limits, settings.min_interval_secs))).clone();
        ledger
    }
}

fn failure(error: LedgerFailure) -> ApiFailure {
    tracing::error!(%error, "AI 보조 원장 오류");
    ApiFailure::new(api::ApiErrorCode::Internal, LedgerFailure::USER_REASON)
}

pub fn iso(at: KstTime) -> String {
    let seconds = at.kst_time_of_day().secs();
    format!("{}T{:02}:{:02}:{:02}+09:00", at.kst_date(), seconds / 3600, seconds / 60 % 60, seconds % 60)
}

fn midnight(date: KstDate) -> KstTime {
    KstTime::from_kst_civil(date, TimeOfDay::hms(0, 0, 0).unwrap_or_else(|| TimeOfDay::hms(0, 0, 1).unwrap_or_else(|| unreachable!("자정은 유효한 시각이다"))))
}

pub fn next_day_start(now: KstTime) -> KstTime {
    midnight(now.kst_date().add_days(1))
}

pub fn next_month_start(now: KstTime) -> KstTime {
    midnight(now.kst_date().first_of_next_month())
}

pub enum StartFailure {
    Invalid(String),
    Refused(AssistRefusal),
    Ledger(LedgerFailure),
}

pub struct Started {
    service: Arc<AssistService>,
    ledger: Arc<dyn AssistLedger>,
    key: QuotaKey,
    request: ScriptAssistRequest,
    clock: AssistClock,
    deadline: KstTime,
    first: Option<(ReservationId, Hold)>,
}

struct Attempt {
    reply: Result<Reply, ProviderFailure>,
    latency_ms: u32,
}

impl AssistService {
    pub fn new(settings: AssistSettings) -> AssistService {
        let provider = settings
            .key
            .clone()
            .map(|key| Arc::new(provider::Anthropic::new(&settings.base_url, key, settings.fallbacks, Duration::from_secs(settings.attempt_timeout_secs))) as Arc<dyn Provider>);
        AssistService::with_provider(settings, provider)
    }

    pub fn with_provider(settings: AssistSettings, provider: Option<Arc<dyn Provider>>) -> AssistService {
        AssistService { settings, provider, system: prompt::system_prompt() }
    }

    pub fn enabled(&self) -> bool {
        self.provider.is_some()
    }

    pub fn settings(&self) -> &AssistSettings {
        &self.settings
    }

    pub async fn status(&self, ledger: &dyn AssistLedger, key: &QuotaKey, now: KstTime, upstream_paused_until: Option<KstTime>) -> Result<ScriptAssistStatus, LedgerFailure> {
        let (day_reset_at, month_reset_at) = (iso(next_day_start(now)), iso(next_month_start(now)));
        if !self.enabled() {
            return Ok(ScriptAssistStatus { availability: Availability::Disabled, usage: None, day_reset_at, month_reset_at, retry_at: None });
        }
        let usage = ledger.usage(key, now).await?;
        self.status_with_usage(ledger, usage, now, upstream_paused_until).await
    }

    pub async fn status_with_usage(&self, ledger: &dyn AssistLedger, usage: AssistUsage, now: KstTime, upstream_paused_until: Option<KstTime>) -> Result<ScriptAssistStatus, LedgerFailure> {
        let (day_reset_at, month_reset_at) = (iso(next_day_start(now)), iso(next_month_start(now)));
        if !self.enabled() {
            return Ok(ScriptAssistStatus { availability: Availability::Disabled, usage: None, day_reset_at, month_reset_at, retry_at: None });
        }
        let (availability, retry_at) = match (ledger.budget_state(now).await?, upstream_paused_until) {
            (BudgetState::Exhausted { retry_at }, _) => (Availability::BudgetExhausted, Some(iso(retry_at))),
            (BudgetState::Open, Some(until)) => (Availability::UpstreamPaused, Some(iso(until))),
            (BudgetState::Open, None) => (Availability::Ready, None),
        };
        Ok(ScriptAssistStatus { availability, usage: Some(usage), day_reset_at, month_reset_at, retry_at })
    }

    async fn refusal(&self, ledger: &dyn AssistLedger, key: &QuotaKey, now: KstTime, refusal: &Refusal) -> Result<AssistRefusal, LedgerFailure> {
        let (code, retry_at, scope) = match refusal {
            Refusal::InFlight => (RefusalCode::AiInFlight, None, None),
            Refusal::TooSoon { retry_at } => (RefusalCode::AiTooSoon, Some(*retry_at), None),
            Refusal::Quota { scope, retry_at } => (RefusalCode::AiQuotaExceeded, Some(*retry_at), Some(*scope)),
            Refusal::Budget { retry_at } => (RefusalCode::AiBudgetExhausted, Some(*retry_at), None),
            Refusal::Blocked => (RefusalCode::AiBlocked, None, None),
        };
        let usage = match code {
            RefusalCode::AiQuotaExceeded | RefusalCode::AiBudgetExhausted | RefusalCode::AiTooSoon => Some(ledger.usage(key, now).await?),
            _ => None,
        };
        let message = match (refusal, &usage) {
            (Refusal::InFlight, _) => "이미 AI가 답을 쓰는 중입니다. 끝난 뒤 다시 물어 주세요".to_string(),
            (Refusal::TooSoon { .. }, _) => format!("AI 요청은 {}초에 한 번입니다", self.settings.min_interval_secs),
            (Refusal::Quota { scope, .. }, Some(usage)) => match scope {
                QuotaScope::DayCalls => format!("오늘 AI 요청 {}회를 다 썼습니다", usage.limits.day_calls),
                QuotaScope::DayTokens => format!("오늘 AI 토큰 {}개를 다 썼습니다", usage.limits.day_tokens),
                QuotaScope::MonthCalls => format!("이번 달 AI 요청 {}회를 다 썼습니다", usage.limits.month_calls),
                QuotaScope::MonthTokens => format!("이번 달 AI 토큰 {}개를 다 썼습니다", usage.limits.month_tokens),
            },
            (Refusal::Quota { .. }, None) => "AI 사용 한도를 다 썼습니다".to_string(),
            (Refusal::Budget { .. }, _) => "오늘 AI 보조 예산이 다 찼습니다. 내 사용량은 줄지 않았습니다".to_string(),
            (Refusal::Blocked, _) => "이 계정은 AI 보조를 쓸 수 없습니다".to_string(),
        };
        Ok(AssistRefusal { code, message, retry_at: retry_at.map(iso), scope, usage })
    }

    fn hold_for(&self, current: Option<&str>, sentence: &str, failed: Option<&(String, Vec<String>)>) -> (Hold, serde_json::Value) {
        let turn = prompt::Turn { current, sentence, failed: failed.map(|(source, errors)| prompt::Failed { source, errors }) };
        let body = prompt::request_body(&self.settings.model, self.settings.max_output, self.settings.fallbacks, &self.system, &turn);
        let (tokens, micros) = pricing::hold_for(prompt::user_message(&turn).len(), self.settings.max_output, &self.settings.model, self.settings.fallbacks);
        (Hold { tokens, micros }, body)
    }

    pub async fn start(self: &Arc<Self>, ledger: Arc<dyn AssistLedger>, key: QuotaKey, request: ScriptAssistRequest, clock: AssistClock) -> Result<Started, StartFailure> {
        let now = clock();
        if !self.enabled() {
            return Err(StartFailure::Refused(AssistRefusal { code: RefusalCode::AiDisabled, message: "AI 보조가 꺼져 있습니다".into(), retry_at: None, scope: None, usage: None }));
        }
        let sentence = request.sentence.trim();
        if sentence.is_empty() {
            return Err(StartFailure::Invalid("AI에게 보낼 말이 비었습니다".into()));
        }
        if sentence.chars().count() > SENTENCE_LIMIT {
            return Err(StartFailure::Invalid(format!("AI에게 보낼 말은 {SENTENCE_LIMIT}자까지입니다")));
        }
        if request.source.len() > SOURCE_LIMIT {
            return Err(StartFailure::Invalid("코드가 64KB를 넘습니다".into()));
        }
        let ledger_failure = StartFailure::Ledger;
        if let BudgetState::Exhausted { retry_at } = ledger.budget_state(now).await.map_err(ledger_failure)? {
            let refusal = self.refusal(ledger.as_ref(), &key, now, &Refusal::Budget { retry_at }).await.map_err(StartFailure::Ledger)?;
            return Err(StartFailure::Refused(refusal));
        }
        let current = (request.mode == ScriptAssistMode::Edit).then_some(request.source.as_str());
        let (hold, _) = self.hold_for(current, sentence, None);
        match ledger.reserve(&key, hold, now, Pacing::Enforced).await.map_err(StartFailure::Ledger)? {
            Admission::Held { reservation, .. } => {
                let deadline = now.plus_secs(i64::try_from(self.settings.request_deadline_secs).unwrap_or(i64::MAX));
                Ok(Started { service: self.clone(), ledger, key, request, clock, deadline, first: Some((reservation, hold)) })
            }
            Admission::Refused(refusal) => {
                let refusal = self.refusal(ledger.as_ref(), &key, now, &refusal).await.map_err(StartFailure::Ledger)?;
                Err(StartFailure::Refused(refusal))
            }
        }
    }
}

fn spend_of(model: &str, attempt: u32, outcome: AttemptOutcome, result: &Attempt) -> Spend {
    let attempt_no = u8::try_from(attempt).unwrap_or(3);
    match &result.reply {
        Ok(reply) => {
            let model = reply.model.clone().unwrap_or_else(|| model.to_owned());
            let micros = pricing::cost_micros(&model, reply.tokens);
            Spend { model, charge: Charge::Actual { tokens: reply.tokens, micros }, outcome, attempt: attempt_no, latency_ms: result.latency_ms, upstream_status: Some(200) }
        }
        Err(ProviderFailure::TimedOut) => Spend { model: model.to_owned(), charge: Charge::AsHeld, outcome: AttemptOutcome::Timeout, attempt: attempt_no, latency_ms: result.latency_ms, upstream_status: None },
        Err(error) => {
            let outcome = if outcome == AttemptOutcome::Cancelled { outcome } else { AttemptOutcome::UpstreamError };
            Spend { model: model.to_owned(), charge: Charge::Actual { tokens: TokenUse::default(), micros: 0 }, outcome, attempt: attempt_no, latency_ms: result.latency_ms, upstream_status: error.upstream_status() }
        }
    }
}

impl Started {
    fn now(&self) -> KstTime {
        (self.clock)()
    }

    fn say(events: &mpsc::Sender<AssistEvent>, progress: AssistProgress) {
        let _ = events.try_send(AssistEvent::Progress(progress));
    }

    async fn finish(&self, events: &mpsc::Sender<AssistEvent>, response: ScriptAssistResponse) -> ScriptAssistResponse {
        let _ = events.send(AssistEvent::Result(response.clone())).await;
        response
    }

    fn ledger_unavailable(error: &LedgerFailure) -> ScriptAssistResponse {
        tracing::error!(%error, "AI 보조 원장 오류");
        ScriptAssistResponse::Unavailable { reason: LedgerFailure::USER_REASON.into() }
    }

    async fn usage(&self) -> Result<AssistUsage, LedgerFailure> {
        self.ledger.usage(&self.key, self.now()).await
    }

    async fn failed(&self, events: &mpsc::Sender<AssistEvent>, reason: String, attempts: u32, last: &Option<(String, Vec<String>)>) -> ScriptAssistResponse {
        let diagnostics = last.as_ref().and_then(|(source, _)| script::compile(source).err()).map(|d| d.iter().map(diagnostic).collect()).unwrap_or_default();
        let response = match self.usage().await {
            Ok(usage) => ScriptAssistResponse::Failed { reason, attempts, diagnostics, usage },
            Err(error) => Self::ledger_unavailable(&error),
        };
        self.finish(events, response).await
    }

    pub async fn run(mut self, events: mpsc::Sender<AssistEvent>) -> ScriptAssistResponse {
        let service = self.service.clone();
        let settings = &service.settings;
        let Some(provider) = service.provider.clone() else {
            return self.finish(&events, ScriptAssistResponse::Unavailable { reason: "AI 연결이 설정되지 않았습니다".into() }).await;
        };
        let request = self.request.clone();
        let sentence = request.sentence.trim();
        let current = (request.mode == ScriptAssistMode::Edit).then_some(request.source.as_str());
        let mut failed: Option<(String, Vec<String>)> = None;
        for attempt in 1..=ATTEMPTS {
            let (reservation, body) = match self.first.take() {
                Some((reservation, _)) => (reservation, service.hold_for(current, sentence, None).1),
                None => {
                    let remaining = self.deadline.unix() - self.now().unix();
                    if remaining < i64::try_from(settings.attempt_timeout_secs).unwrap_or(i64::MAX) {
                        return self.failed(&events, "시간 안에 고치지 못해 적용하지 않았습니다".into(), attempt - 1, &failed).await;
                    }
                    if events.is_closed() {
                        return ScriptAssistResponse::Unavailable { reason: "취소했습니다".into() };
                    }
                    let (hold, body) = service.hold_for(current, sentence, failed.as_ref());
                    match self.ledger.reserve(&self.key, hold, self.now(), Pacing::Exempt).await {
                        Ok(Admission::Held { reservation, .. }) => (reservation, body),
                        Ok(Admission::Refused(refusal)) => {
                            let response = match service.refusal(self.ledger.as_ref(), &self.key, self.now(), &refusal).await {
                                Ok(AssistRefusal { code, message, retry_at, usage: Some(usage), .. }) => {
                                    ScriptAssistResponse::Limited { code, reason: format!("{message}. 다시 묻지 못해 코드를 바꾸지 않았습니다"), retry_at, usage }
                                }
                                Ok(AssistRefusal { message, .. }) => ScriptAssistResponse::Unavailable { reason: message },
                                Err(error) => Self::ledger_unavailable(&error),
                            };
                            return self.finish(&events, response).await;
                        }
                        Err(error) => return self.finish(&events, Self::ledger_unavailable(&error)).await,
                    }
                }
            };
            Self::say(&events, match &failed {
                Some((_, errors)) => AssistProgress::Retrying { attempt, errors: u32::try_from(errors.len()).unwrap_or(u32::MAX) },
                None => AssistProgress::Asking { attempt },
            });
            let started = Instant::now();
            let reply = tokio::select! {
                biased;
                reply = provider.ask(&body) => reply,
                () = events.closed() => {
                    let latency_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
                    let spend = Spend { model: settings.model.clone(), charge: Charge::AsHeld, outcome: AttemptOutcome::Cancelled, attempt: u8::try_from(attempt).unwrap_or(3), latency_ms, upstream_status: None };
                    self.settle(reservation, spend).await;
                    return ScriptAssistResponse::Unavailable { reason: "취소했습니다".into() };
                }
            };
            let latency_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
            let attempt_result = Attempt { reply, latency_ms };
            if events.is_closed() {
                self.settle(reservation, spend_of(&settings.model, attempt, AttemptOutcome::Cancelled, &attempt_result)).await;
                return ScriptAssistResponse::Unavailable { reason: "취소했습니다".into() };
            }
            Self::say(&events, AssistProgress::Checking { attempt });
            let reply = match &attempt_result.reply {
                Ok(reply) => reply,
                Err(error) => {
                    tracing::warn!(attempt, failure = ?error, "AI 요청 실패");
                    self.settle(reservation, spend_of(&settings.model, attempt, AttemptOutcome::UpstreamError, &attempt_result)).await;
                    return self.finish(&events, ScriptAssistResponse::Unavailable { reason: error.reason() }).await;
                }
            };
            let (outcome, produced) = match &reply.answer {
                Answer::Code(source) => match script::compile(source) {
                    Ok(_) => (AttemptOutcome::Compiled, Some(Ok(source.clone()))),
                    Err(diagnostics) => (AttemptOutcome::CompileFailed, Some(Err((source.clone(), diagnostics.iter().map(ToString::to_string).collect::<Vec<_>>())))),
                },
                Answer::Refused => (AttemptOutcome::Refused, None),
                Answer::Cut => (AttemptOutcome::Cut, None),
                Answer::Unreadable => (AttemptOutcome::Unreadable, None),
            };
            let spend = spend_of(&settings.model, attempt, outcome, &attempt_result);
            tracing::info!(attempt, model = %spend.model, outcome = ?outcome, input = reply.tokens.input, cache_read = reply.tokens.cache_read, cache_write = reply.tokens.cache_write, output = reply.tokens.output, latency_ms, "AI 요청");
            self.settle(reservation, spend).await;
            match produced {
                Some(Ok(source)) => {
                    let response = match self.usage().await {
                        Ok(usage) => ScriptAssistResponse::Done { source, attempts: attempt, usage },
                        Err(error) => Self::ledger_unavailable(&error),
                    };
                    return self.finish(&events, response).await;
                }
                Some(Err(errors)) => failed = Some(errors),
                None => {
                    let reason = match outcome {
                        AttemptOutcome::Refused => "AI가 이 요청에는 답하지 않았습니다",
                        AttemptOutcome::Cut => "AI의 답이 출력 한도에서 잘렸습니다",
                        _ => "AI의 답에서 코드를 찾지 못했습니다",
                    };
                    return self.failed(&events, reason.into(), attempt, &None).await;
                }
            }
        }
        self.failed(&events, format!("AI가 {ATTEMPTS}번 쓴 코드가 모두 컴파일 검사에서 떨어져 적용하지 않았습니다"), ATTEMPTS, &failed).await
    }

    async fn settle(&self, reservation: ReservationId, spend: Spend) {
        if let Err(error) = self.ledger.settle(reservation, spend, self.now()).await {
            tracing::error!(%error, "AI 사용량을 정산하지 못했습니다");
        }
    }
}

fn user_of(public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>) -> Result<String, ApiFailure> {
    match (public, principal) {
        (Some(_), Some(Extension(principal))) => Ok(principal.account_id),
        (Some(_), None) => Err(ApiFailure::new(api::ApiErrorCode::SignedOut, "로그인한 뒤 AI에게 물을 수 있습니다")),
        (None, _) => Ok(LOCAL_USER.to_string()),
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/script/assist", get(status).post(assist))
}

async fn status(State(st): State<Arc<AppState>>, public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>) -> Result<Json<ScriptAssistStatus>, ApiFailure> {
    let user = user_of(public, principal)?;
    let service = st.assist.service();
    let ledger = st.assist.ledger(&st.db);
    Ok(Json(service.status(ledger.as_ref(), &QuotaKey::new(user), st.clock.now(), None).await.map_err(failure)?))
}

async fn assist(State(st): State<Arc<AppState>>, public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>, body: Body) -> Result<Response, ApiFailure> {
    let user = user_of(public, principal)?;
    let request: ScriptAssistRequest = read_json(body, BODY_LIMIT, "AI 요청 본문").await?;
    let clock = st.clock.clone();
    let now: AssistClock = Arc::new(move || clock.now());
    match st.assist.service().start(st.assist.ledger(&st.db), QuotaKey::new(user), request, now).await {
        Ok(started) => Ok(stream::event_stream(started)),
        Err(StartFailure::Invalid(message)) => Err(ApiFailure::bad_request(message)),
        Err(StartFailure::Refused(refusal)) => Ok(stream::refusal_response(&refusal)),
        Err(StartFailure::Ledger(error)) => Err(failure(error)),
    }
}

#[cfg(test)]
mod tests;
