pub mod breaker;
pub mod config;
pub mod ledger;
mod limits;

use crate::app::{AppState, Shared, parse_body};
use crate::clock::Clock;
use crate::error::ApiError;
use crate::store::ai::AiLimits;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::response::Response;
use contract::ticket::AccountId;
use axum::routing::get;
use axum::{Json, Router};
use breaker::{Breaker, Guarded};
use config::AssistConfig;
use domain::KstTime;
use ledger::{Budget, StoreLedger, quota_key_text};
use server::script_assist::ledger::QuotaKey;
use server::script_assist::provider::Provider;
use server::script_assist::{AssistClock, AssistRefusal, AssistService, BODY_LIMIT, RefusalCode, ScriptAssistRequest, ScriptAssistStatus, StartFailure, iso, stream};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

const SWEEP_INTERVAL: Duration = Duration::from_secs(60);

pub struct Assist {
    config: AssistConfig,
    service: Arc<AssistService>,
    breaker: Arc<Breaker>,
    permits: Arc<Semaphore>,
}

impl Assist {
    pub fn disabled() -> Assist {
        Assist::with_provider(AssistConfig::default(), None, Arc::new(crate::clock::SystemClock))
    }

    pub fn new(config: AssistConfig, clock: Arc<dyn Clock>) -> Assist {
        let provider = config
            .settings
            .key
            .clone()
            .map(|key| Arc::new(server::script_assist::provider::Anthropic::new(&config.settings.base_url, key, config.settings.fallbacks, Duration::from_secs(config.settings.attempt_timeout_secs))) as Arc<dyn Provider>);
        Assist::with_provider(config, provider, clock)
    }

    pub fn with_provider(config: AssistConfig, provider: Option<Arc<dyn Provider>>, clock: Arc<dyn Clock>) -> Assist {
        let breaker = Arc::new(Breaker::new(config.breaker_failures, config.breaker_cooldown_secs, Arc::new(move || clock.now_secs())));
        let guarded = provider.map(|inner| Arc::new(Guarded::new(inner, breaker.clone())) as Arc<dyn Provider>);
        let service = Arc::new(AssistService::with_provider(config.settings.clone(), guarded));
        let permits = Arc::new(Semaphore::new(config.max_concurrent));
        Assist { config, service, breaker, permits }
    }

    fn ledger(&self, state: &AppState) -> StoreLedger {
        let settings = &self.config.settings;
        let limits = settings.limits;
        let defaults = AiLimits {
            day_calls: i64::from(limits.day_calls),
            month_calls: i64::from(limits.month_calls),
            day_tokens: i64::from(limits.day_tokens),
            month_tokens: i64::from(limits.month_tokens),
            min_interval_ms: settings.min_interval_secs * 1000,
        };
        StoreLedger::new(state.store.clone(), state.clock.clone(), defaults, Budget { daily_micros: self.config.daily_budget_micros, warn_percent: self.config.warn_percent })
    }

    fn paused_until(&self) -> Option<KstTime> {
        self.breaker.paused_until_secs().map(KstTime::from_unix)
    }

    async fn opens_at(&self, state: &AppState, account: AccountId) -> Result<Option<KstTime>, ApiError> {
        if self.config.min_account_age_secs == 0 {
            return Ok(None);
        }
        let created_at = state.store.account_created_at(account).await?.ok_or_else(ApiError::unauthorized)?;
        let opens_at = created_at.saturating_add(self.config.min_account_age_secs);
        Ok((state.clock.now_secs() < opens_at).then(|| KstTime::from_unix(opens_at)))
    }
}

pub(crate) fn spawn_sweeper(state: &Arc<AppState>) {
    let weak = Arc::downgrade(state);
    let mut shutdown = state.shutdown.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(SWEEP_INTERVAL);
        loop {
            tokio::select! {
                _ = ticker.tick() => {}
                stopped = async { shutdown.wait_for(|stop| *stop).await.map(|_| ()) } => {
                    if stopped.is_ok() {
                        return;
                    }
                    std::future::pending::<()>().await;
                }
            }
            let Some(state) = weak.upgrade() else { return };
            if let Err(error) = state.store.ai_expire(state.clock.now_ms()).await {
                tracing::warn!(%error, "AI 보조 만료 예약을 치우지 못했습니다");
            }
        }
    });
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/script/assist", get(status).post(assist)).route_layer(DefaultBodyLimit::max(BODY_LIMIT)).merge(limits::routes())
}

async fn quota_key_of(state: &AppState, headers: &HeaderMap) -> Result<(AccountId, QuotaKey), ApiError> {
    let (_, session) = state.session(headers).await?;
    let key = state.store.ai_quota_key_of(session.account).await.map_err(|error| {
        tracing::error!(%error, "AI 한도 키를 읽지 못했습니다");
        ApiError::internal()
    })?;
    key.map(|key| (session.account, quota_key_text(key))).ok_or_else(ApiError::unauthorized)
}

fn clock_of(state: &AppState) -> AssistClock {
    let clock = state.clock.clone();
    Arc::new(move || KstTime::from_unix(clock.now_secs()))
}

async fn status(State(state): Shared, headers: HeaderMap) -> Result<Json<ScriptAssistStatus>, ApiError> {
    let (_, key) = quota_key_of(&state, &headers).await?;
    let assist = &state.assist;
    let ledger = assist.ledger(&state);
    let now = clock_of(&state)();
    match assist.service.status(&ledger, &key, now, assist.paused_until()).await {
        Ok(status) => Ok(Json(status)),
        Err(error) => {
            tracing::error!(%error, "AI 보조 상태를 읽지 못했습니다");
            Err(ApiError::internal())
        }
    }
}

fn refused(code: RefusalCode, message: &str, retry_at: Option<KstTime>) -> Response {
    stream::refusal_response(&AssistRefusal { code, message: message.to_owned(), retry_at: retry_at.map(iso), scope: None, usage: None })
}

async fn assist(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (account, key) = quota_key_of(&state, &headers).await?;
    let request: ScriptAssistRequest = parse_body(&body)?;
    let assist = &state.assist;
    if !assist.service.enabled() {
        return Ok(refused(RefusalCode::AiDisabled, "AI 보조가 꺼져 있습니다", None));
    }
    if let Some(opens_at) = assist.opens_at(&state, account).await? {
        return Ok(refused(RefusalCode::AiBlocked, "가입한 지 24시간이 지나면 AI 보조를 쓸 수 있습니다", Some(opens_at)));
    }
    if let Some(until) = assist.paused_until() {
        return Ok(refused(RefusalCode::AiUpstreamPaused, "AI 서버가 붐벼 잠시 쉽니다. 내 사용량은 줄지 않았습니다", Some(until)));
    }
    let Ok(permit) = assist.permits.clone().try_acquire_owned() else {
        return Ok(refused(RefusalCode::AiBusy, "지금 AI 요청이 몰려 있습니다. 잠시 뒤 다시 해 보세요. 내 사용량은 줄지 않았습니다", None));
    };
    match assist.service.start(Arc::new(assist.ledger(&state)), key, request, clock_of(&state)).await {
        Ok(started) => Ok(stream::event_stream_holding(started, permit)),
        Err(StartFailure::Invalid(message)) => Err(ApiError::invalid_request_message(message)),
        Err(StartFailure::Refused(refusal)) => Ok(stream::refusal_response(&refusal)),
        Err(StartFailure::Ledger(error)) => {
            tracing::error!(%error, "AI 보조 원장 오류");
            Err(ApiError::internal())
        }
    }
}
