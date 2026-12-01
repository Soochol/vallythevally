pub mod prompt;
pub mod provider;
pub mod usage;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use axum::body::Body;
use axum::extract::State;
use axum::routing::get;
use axum::{Extension, Json, Router};
use domain::KstTime;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api;
use crate::backtest_run::{BacktestDiagnostic, diagnostic};
use crate::config::Secret;
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::user_routes::read_json;
use provider::{Answer, Provider};
use usage::{AssistLimits, AssistUsage};

pub const ATTEMPTS: u32 = 3;
pub const SENTENCE_LIMIT: usize = 1_000;
pub const SOURCE_LIMIT: usize = 64 * 1024;
pub const BODY_LIMIT: usize = SOURCE_LIMIT + 16 * 1024;
pub const LOCAL_USER: &str = "local";
pub const DEFAULT_MODEL: &str = "claude-sonnet-5-5";
pub const OFFICIAL_BASE_URL: &str = "https://api.anthropic.com";
pub const DEFAULT_LIMITS: AssistLimits = AssistLimits { day_calls: 30, month_calls: 300, day_tokens: 300_000, month_tokens: 3_000_000 };
pub const DEFAULT_MAX_OUTPUT: u32 = 4_000;
pub const DEFAULT_MIN_INTERVAL_SECS: i64 = 5;

#[derive(Debug, Clone)]
pub struct AssistSettings {
    pub key: Option<Secret<String>>,
    pub model: String,
    pub base_url: String,
    pub fallbacks: bool,
    pub limits: AssistLimits,
    pub max_output: u32,
    pub min_interval_secs: i64,
}

impl Default for AssistSettings {
    fn default() -> Self {
        AssistSettings { key: None, model: DEFAULT_MODEL.into(), base_url: OFFICIAL_BASE_URL.into(), fallbacks: true, limits: DEFAULT_LIMITS, max_output: DEFAULT_MAX_OUTPUT, min_interval_secs: DEFAULT_MIN_INTERVAL_SECS }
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

#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum ScriptAssistResponse {
    Done { source: String, attempts: u32, usage: AssistUsage },
    Failed { reason: String, attempts: u32, diagnostics: Vec<BacktestDiagnostic>, usage: AssistUsage },
    Limited { reason: String, retry_at: String, usage: AssistUsage },
    Unavailable { reason: String },
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScriptAssistStatus {
    pub enabled: bool,
    pub usage: AssistUsage,
}

pub struct AssistService {
    settings: AssistSettings,
    provider: Option<Arc<dyn Provider>>,
    system: String,
    last_request: Mutex<HashMap<String, i64>>,
}

#[derive(Default)]
pub struct AssistSlot(OnceLock<AssistService>);

impl AssistSlot {
    pub fn install(&self, service: AssistService) -> bool {
        self.0.set(service).is_ok()
    }

    pub fn service(&self) -> &AssistService {
        self.0.get_or_init(|| AssistService::new(AssistSettings::default()))
    }
}

fn failure(error: sqlx::Error) -> ApiFailure {
    ApiFailure::new(api::ApiErrorCode::Internal, format!("AI 사용량을 읽거나 적지 못했습니다: {error}"))
}

fn retry_label(at: KstTime) -> String {
    let tod = at.kst_time_of_day().secs();
    format!("{} {:02}:{:02}", at.kst_date(), tod / 3600, tod / 60 % 60)
}

impl AssistService {
    pub fn new(settings: AssistSettings) -> AssistService {
        let provider = settings.key.clone().map(|key| Arc::new(provider::Anthropic::new(&settings.base_url, key, settings.fallbacks)) as Arc<dyn Provider>);
        AssistService::with_provider(settings, provider)
    }

    pub fn with_provider(settings: AssistSettings, provider: Option<Arc<dyn Provider>>) -> AssistService {
        AssistService { settings, provider, system: prompt::system_prompt(), last_request: Mutex::new(HashMap::new()) }
    }

    pub fn enabled(&self) -> bool {
        self.provider.is_some()
    }

    pub async fn usage(&self, db: &AppDb, user: &str, now: KstTime) -> Result<AssistUsage, ApiFailure> {
        let limits = usage::limits_for(db, user, self.settings.limits).await.map_err(failure)?;
        let spent = usage::spent(db, user, now.kst_date()).await.map_err(failure)?;
        Ok(AssistUsage { spent, limits })
    }

    fn claim_turn(&self, user: &str, now: KstTime) -> Option<KstTime> {
        let mut last = self.last_request.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let earliest = last.get(user).map(|at| at + self.settings.min_interval_secs);
        if let Some(earliest) = earliest.filter(|&at| at > now.unix()) {
            return Some(KstTime::from_unix(earliest));
        }
        last.insert(user.to_string(), now.unix());
        None
    }

    pub async fn assist(&self, db: &AppDb, user: &str, now: impl Fn() -> KstTime, request: &ScriptAssistRequest) -> Result<ScriptAssistResponse, ApiFailure> {
        let Some(provider) = self.provider.as_ref() else {
            return Ok(ScriptAssistResponse::Unavailable { reason: "AI 연결이 설정되지 않았습니다".into() });
        };
        let sentence = request.sentence.trim();
        if sentence.is_empty() {
            return Err(ApiFailure::bad_request("AI에게 보낼 말이 비었습니다"));
        }
        if sentence.chars().count() > SENTENCE_LIMIT {
            return Err(ApiFailure::bad_request(format!("AI에게 보낼 말은 {SENTENCE_LIMIT}자까지입니다")));
        }
        if request.source.len() > SOURCE_LIMIT {
            return Err(ApiFailure::bad_request("코드가 64KB를 넘습니다"));
        }
        if let Some(until) = self.claim_turn(user, now()) {
            let usage = self.usage(db, user, now()).await?;
            return Ok(ScriptAssistResponse::Limited { reason: format!("AI 요청은 {}초에 한 번입니다", self.settings.min_interval_secs), retry_at: retry_label(until), usage });
        }
        let current = (request.mode == ScriptAssistMode::Edit).then_some(request.source.as_str());
        let mut failed: Option<(String, Vec<String>)> = None;
        for attempt in 1..=ATTEMPTS {
            let usage = self.usage(db, user, now()).await?;
            if let Some(blocked) = usage::blocked(usage.spent, usage.limits, now()) {
                if attempt == 1 {
                    return Ok(ScriptAssistResponse::Limited { reason: blocked.reason, retry_at: retry_label(blocked.until), usage });
                }
                return self.failed(db, user, &now, format!("{}. 다시 묻지 못해 코드를 바꾸지 않았습니다", blocked.reason), attempt - 1, &failed).await;
            }
            let turn = prompt::Turn { current, sentence, failed: failed.as_ref().map(|(source, errors)| prompt::Failed { source, errors }) };
            let body = prompt::request_body(&self.settings.model, self.settings.max_output, self.settings.fallbacks, &self.system, &turn);
            let reply = match provider.ask(&body).await {
                Ok(reply) => reply,
                Err(error) => {
                    tracing::warn!(attempt, failure = ?error, "AI 요청 실패");
                    return Ok(ScriptAssistResponse::Unavailable { reason: error.reason() });
                }
            };
            usage::record(db, user, now().kst_date(), reply.tokens).await.map_err(failure)?;
            tracing::info!(attempt, input_tokens = reply.tokens.input, output_tokens = reply.tokens.output, "AI 요청");
            let source = match reply.answer {
                Answer::Code(source) => source,
                Answer::Refused => return self.failed(db, user, &now, "AI가 이 요청에는 답하지 않았습니다".into(), attempt, &None).await,
                Answer::Cut => return self.failed(db, user, &now, "AI의 답이 출력 한도에서 잘렸습니다".into(), attempt, &None).await,
                Answer::Unreadable => return self.failed(db, user, &now, "AI의 답에서 코드를 찾지 못했습니다".into(), attempt, &None).await,
            };
            match script::compile(&source) {
                Ok(_) => return Ok(ScriptAssistResponse::Done { source, attempts: attempt, usage: self.usage(db, user, now()).await? }),
                Err(diagnostics) => failed = Some((source, diagnostics.iter().map(ToString::to_string).collect())),
            }
        }
        self.failed(db, user, &now, format!("AI가 {ATTEMPTS}번 쓴 코드가 모두 컴파일 검사에서 떨어져 적용하지 않았습니다"), ATTEMPTS, &failed).await
    }

    async fn failed(&self, db: &AppDb, user: &str, now: &impl Fn() -> KstTime, reason: String, attempts: u32, last: &Option<(String, Vec<String>)>) -> Result<ScriptAssistResponse, ApiFailure> {
        let diagnostics = last.as_ref().and_then(|(source, _)| script::compile(source).err()).map(|d| d.iter().map(diagnostic).collect()).unwrap_or_default();
        Ok(ScriptAssistResponse::Failed { reason, attempts, diagnostics, usage: self.usage(db, user, now()).await? })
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
    let usage = service.usage(&st.db, &user, st.clock.now()).await?;
    Ok(Json(ScriptAssistStatus { enabled: service.enabled(), usage }))
}

async fn assist(State(st): State<Arc<AppState>>, public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>, body: Body) -> Result<Json<ScriptAssistResponse>, ApiFailure> {
    let user = user_of(public, principal)?;
    let request: ScriptAssistRequest = read_json(body, BODY_LIMIT, "AI 요청 본문").await?;
    let clock = st.clock.clone();
    Ok(Json(st.assist.service().assist(&st.db, &user, move || clock.now(), &request).await?))
}

#[cfg(test)]
mod tests;
