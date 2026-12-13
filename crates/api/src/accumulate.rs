use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock, Weak};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::accumulate::{ACCUMULATE_LAST_MINUTE, AccumulateBasis, AccumulateCycle, AccumulateLeaseGrant, AccumulateLeaseView, AccumulateOrderKind, AccumulatePlan, AccumulateRunRecord, AccumulateRunReply, AccumulateRunRequest, AccumulateSkip, SignedAccumulateRule};
use contract::audit::{AuditEvent, OrderAuditOrigin};
use contract::documents::DocumentKind;
use contract::envelope::{LEASE_MAX_LIFETIME_SECS, SealPurpose, SealedEnvelope};
use contract::gateway::{IdempotencyKey, OrderPrice, OrderVenue};
use contract::session::ApiErrorBody;
use contract::ticket::{AccountId, CellId};
use contract::SymbolCode;
use domain::{KstDate, KstTime, TimeOfDay};
use futures_util::StreamExt;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use accumulate_core::{Cycle, DayOfMonth, MonthDay, Weekdays, due_on};

use crate::app::{AppState, Shared, parse_body};
use crate::clock::Clock;
use crate::config::CellPlan;
use crate::error::ApiError;
use crate::store::{AccumulateClaim, CellSlot, ClaimOrigin, ClaimOutcome, Store, StoredLease};

pub const MAX_RUN_HISTORY: usize = 100;
pub const SCHEDULER_TICK: std::time::Duration = std::time::Duration::from_secs(20);
pub const GATEWAY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
pub const RUN_CONCURRENCY: usize = 16;
const ACCUMULATE_BODY_LIMIT: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateClaimRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub plan: AccumulatePlan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAccumulateClaimReply {
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub plan: AccumulatePlan,
    pub idempotency_key: IdempotencyKey,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateReleaseClaimRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateRunRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub reply: AccumulateRunReply,
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/accumulate/lease", get(read_lease).put(grant_lease).delete(end_lease))
        .route("/v1/accumulate/claims", post(claim_app_run).delete(release_app_claim).options(preflight_claims))
        .route("/v1/accumulate/runs", get(runs).post(record_app_run).options(preflight_runs))
        .layer(DefaultBodyLimit::max(ACCUMULATE_BODY_LIMIT))
}

async fn preflight_claims(State(state): Shared, headers: HeaderMap) -> Response {
    let requested = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|value| value.to_str().ok());
    if requested.is_some_and(|method| method.eq_ignore_ascii_case("DELETE")) {
        state.vault_preflight(&headers, "DELETE")
    } else {
        state.vault_preflight(&headers, "POST")
    }
}

async fn preflight_runs(State(state): Shared, headers: HeaderMap) -> Response {
    let requested = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|value| value.to_str().ok());
    if requested.is_some_and(|method| method.eq_ignore_ascii_case("GET")) {
        state.vault_preflight(&headers, "GET")
    } else {
        state.vault_preflight(&headers, "POST")
    }
}

type ClaimSlotKey = (AccountId, String, String);

fn claim_slot_lock(key: ClaimSlotKey) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<std::sync::Mutex<HashMap<ClaimSlotKey, Weak<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let mut map = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    map.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    map.insert(key, Arc::downgrade(&lock));
    lock
}

fn conflict_response(code: &'static str, message: &'static str) -> Response {
    (StatusCode::CONFLICT, Json(ApiErrorBody { code: code.to_owned(), message: message.to_owned() })).into_response()
}

fn require_valid_run_date(run_date: &str) -> Result<(), ApiError> {
    KstDate::parse_yyyymmdd(run_date).map(|_| ()).ok_or_else(|| ApiError::invalid_request("실행 날짜 형식이 맞지 않습니다"))
}

fn lease_view(lease: &StoredLease) -> AccumulateLeaseView {
    AccumulateLeaseView { expires_at_ms: lease.expires_at_ms, device_key: lease.device_key, granted_at_ms: lease.granted_at_ms }
}

async fn read_lease(State(state): Shared, headers: HeaderMap) -> Result<Json<AccumulateLeaseView>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let lease = state.store.lease(session.account).await?.filter(|lease| state.clock.now_ms() < lease.expires_at_ms).ok_or_else(ApiError::not_found)?;
    Ok(Json(lease_view(&lease)))
}

async fn grant_lease(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<AccumulateLeaseView>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let device_key = session.device_key.ok_or_else(|| ApiError::invalid_request("기기 키를 먼저 묶어야 합니다"))?;
    let grant: AccumulateLeaseGrant = parse_body(&body)?;
    let now_ms = state.clock.now_ms();
    let envelope = SealedEnvelope::from_base64url(&grant.envelope).map_err(|_| ApiError::invalid_request("임대 봉투 형식이 맞지 않습니다"))?;
    let lifetime_ok = envelope.check(SealPurpose::LeaseToGateway, now_ms.div_euclid(1000)).is_ok() && envelope.expires_at * 1000 == grant.expires_at_ms;
    if !lifetime_ok || grant.expires_at_ms - now_ms > LEASE_MAX_LIFETIME_SECS * 1000 {
        return Err(ApiError::invalid_request("임대 만료는 지금부터 90일 안이어야 합니다"));
    }
    let lease = StoredLease { device_key: device_key.fingerprint(), envelope: grant.envelope, expires_at_ms: grant.expires_at_ms, granted_at_ms: now_ms };
    if state.store.lease(session.account).await?.is_some() {
        revoke_actor(&state, session.account).await.map_err(|_| ApiError::gateway_unavailable())?;
    }
    state.store.put_lease(session.account, lease.clone()).await?;
    state.store.append_audit(session.account, now_ms, Some(lease.device_key), AuditEvent::AccumulateLease { expires_at_ms: Some(lease.expires_at_ms) }).await?;
    Ok(Json(lease_view(&lease)))
}

async fn end_lease(State(state): Shared, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    revoke_actor(&state, session.account).await.map_err(|_| ApiError::gateway_unavailable())?;
    if state.store.delete_lease(session.account).await? {
        let device_key = session.device_key.map(|key| key.fingerprint());
        state.store.append_audit(session.account, state.clock.now_ms(), device_key, AuditEvent::AccumulateLease { expires_at_ms: None }).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn revoke_actor(state: &AppState, account: AccountId) -> Result<(), String> {
    revoke_actor_through(&state.store, state.gateway.as_deref(), account).await
}

async fn revoke_actor_through(store: &Store, gateway: Option<&dyn AccumulateGateway>, account: AccountId) -> Result<(), String> {
    let Some(gateway) = gateway else { return Ok(()) };
    let cell = match store.assigned_cell(account).await {
        Ok(Some(cell)) => cell,
        Ok(None) => return Ok(()),
        Err(error) => {
            tracing::warn!(%error, "Actor를 끊을 셀을 찾지 못했다");
            return Err(error.to_string());
        }
    };
    gateway.revoke(account, cell).await.inspect_err(|error| tracing::warn!(%error, "게이트웨이에 Actor 종료를 알리지 못했다"))
}

pub async fn revoke_remaining_leases(store: &Store, gateway: Option<&dyn AccumulateGateway>, clock: &dyn Clock) -> Result<usize, sqlx::Error> {
    let mut revoked = 0;
    for (account, lease) in store.leases().await? {
        if let Err(error) = revoke_actor_through(store, gateway, account).await {
            tracing::warn!(%error, "임대를 끝내며 Actor를 회수하지 못했다. 임대 봉투는 지운다");
        }
        if store.delete_lease(account).await? {
            store.append_audit(account, clock.now_ms(), Some(lease.device_key), AuditEvent::AccumulateLease { expires_at_ms: None }).await?;
            revoked += 1;
        }
    }
    Ok(revoked)
}

async fn runs(State(state): Shared, headers: HeaderMap) -> Response {
    let response = match runs_inner(&state, &headers).await {
        Ok(records) => Json(records).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn runs_inner(state: &AppState, headers: &HeaderMap) -> Result<Vec<AccumulateRunRecord>, ApiError> {
    state.require_optional_app_or_vault_origin(headers)?;
    let (_, session) = state.session(headers).await?;
    Ok(state.store.accumulate_runs(session.account, MAX_RUN_HISTORY).await?)
}

async fn active_rule(state: &AppState, account: AccountId, rule_id: &contract::accumulate::AccumulateRuleId, now_ms: i64) -> Result<SignedAccumulateRule, ApiError> {
    let document = state.store.document(account, DocumentKind::AccumulateRules, rule_id.as_str()).await?.filter(|doc| !doc.deleted).ok_or_else(ApiError::document_not_found)?;
    let signed: SignedAccumulateRule = document
        .body
        .and_then(|value| serde_json::from_value(value).ok())
        .ok_or_else(|| ApiError::invalid_request("모으기 규칙 형식이 맞지 않습니다"))?;
    if signed.rule.id != *rule_id {
        return Err(ApiError::invalid_request("모으기 규칙이 맞지 않습니다"));
    }
    if !signed.rule.active_at(now_ms) {
        return Err(ApiError::invalid_request("만료된 모으기 규칙입니다"));
    }
    Ok(signed)
}

async fn claim_app_run(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match claim_app_run_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn claim_app_run_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateClaimRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 회차를 선점할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;
    if request.plan.venue != OrderVenue::Krx {
        return Err(ApiError::invalid_request("모으기 주문 거래소는 KRX여야 합니다"));
    }
    let now_ms = state.clock.now_ms();
    let signed = active_rule(state, session.account, &request.rule_id, now_ms).await?;
    if signed.rule.order_for(&request.plan).is_err() {
        return Err(ApiError::invalid_request("규칙 범위를 벗어난 모으기 계획입니다"));
    }
    let idempotency_key = signed.rule.run_key(&request.run_date).ok_or_else(|| ApiError::invalid_request("실행 날짜 형식이 맞지 않습니다"))?;

    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    if state.store.accumulate_run_recorded(session.account, request.rule_id.as_str(), &request.run_date).await? {
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let plan = match state.store.claim_accumulate_run(session.account, request.rule_id.as_str(), &request.run_date, AccumulateClaim { plan: request.plan, origin: ClaimOrigin::App, claimant: session.device_key.map(|key| key.fingerprint()) }, None, now_ms).await? {
        ClaimOutcome::Claimed(plan) => plan,
        ClaimOutcome::OwnedByOther(_) => return Ok(conflict_response("already_claimed", "이 회차는 이미 선점되었습니다")),
    };
    Ok(Json(AppAccumulateClaimReply { rule_id: request.rule_id, run_date: request.run_date, plan, idempotency_key }).into_response())
}

async fn release_app_claim(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match release_app_claim_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn release_app_claim_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateReleaseClaimRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 선점을 해제할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;
    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    let released = state.store.release_app_accumulate_claim(session.account, request.rule_id.as_str(), &request.run_date).await?;
    Ok(Json(serde_json::json!({ "released": released })).into_response())
}

async fn record_app_run(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match record_app_run_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn record_app_run_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateRunRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 실행을 기록할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;

    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    let now_ms = state.clock.now_ms();
    if let Some(found) = state
        .store
        .accumulate_runs(session.account, MAX_RUN_HISTORY)
        .await?
        .into_iter()
        .find(|run| run.rule_id == request.rule_id && run.run_date == request.run_date)
    {
        if found.reply == request.reply {
            return Ok(Json(found).into_response());
        }
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let existing_claim = state.store.accumulate_claim(session.account, request.rule_id.as_str(), &request.run_date).await?;
    let app_claimed = existing_claim.is_some_and(|claim| claim.origin == ClaimOrigin::App);
    if !app_claimed {
        active_rule(state, session.account, &request.rule_id, now_ms).await?;
    }
    match &request.reply {
        AccumulateRunReply::Accepted { .. } | AccumulateRunReply::Refused { .. } => {
            if !app_claimed {
                return Ok(conflict_response("claim_required", "앱 선점이 없는 회차는 주문 실행 결과를 기록할 수 없습니다"));
            }
        }
        AccumulateRunReply::Skipped { .. } => {
            if existing_claim.is_some() && !app_claimed {
                return Ok(conflict_response("already_claimed", "서버가 선점한 회차는 앱이 건너뜀으로 기록할 수 없습니다"));
            }
        }
    }
    let record = AccumulateRunRecord { rule_id: request.rule_id, run_date: request.run_date, at_ms: now_ms, reply: request.reply };
    if !state.store.record_accumulate_run(session.account, record.clone()).await? {
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let device_key = session.device_key.map(|key| key.fingerprint());
    state
        .store
        .append_audit(
            session.account,
            now_ms,
            device_key,
            AuditEvent::AccumulateRun { rule_id: record.rule_id.clone(), run_date: record.run_date.clone(), reply: record.reply.clone() },
        )
        .await?;
    Ok(Json(record).into_response())
}

pub fn gateway_from_settings(settings: &crate::settings::Settings) -> Result<Option<Arc<dyn AccumulateGateway>>, reqwest::Error> {
    match (settings.config.gateway_tickets, settings.gateway_internal_url.clone(), settings.config.internal_token.as_ref()) {
        (crate::config::GatewayTickets::On, Some(url), Some(token)) => Ok(Some(Arc::new(HttpGateway::new(url, token.expose().to_owned())?))),
        _ => Ok(None),
    }
}

pub trait AccumulateMarket: Send + Sync {
    fn is_trading_day(&self, day: KstDate) -> bool;
    fn price<'a>(&'a self, symbol: &'a SymbolCode) -> BoxFuture<'a, Option<u64>>;
}

pub trait AccumulateGateway: Send + Sync {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>>;
    fn revoke(&self, account: AccountId, cell: CellId) -> BoxFuture<'_, Result<(), String>>;
}

pub struct ReadsMarket(pub Arc<shared_reads::Reads>);

impl AccumulateMarket for ReadsMarket {
    fn is_trading_day(&self, day: KstDate) -> bool {
        self.0.is_trading_day(day)
    }

    fn price<'a>(&'a self, symbol: &'a SymbolCode) -> BoxFuture<'a, Option<u64>> {
        Box::pin(self.0.latest_price(symbol.as_str()))
    }
}

pub struct HttpGateway {
    url: String,
    token: String,
    client: reqwest::Client,
}

impl HttpGateway {
    pub fn new(url: String, token: String) -> Result<HttpGateway, reqwest::Error> {
        Ok(HttpGateway { url, token, client: reqwest::Client::builder().timeout(GATEWAY_TIMEOUT).build()? })
    }
}

impl AccumulateGateway for HttpGateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        Box::pin(async move {
            let url = format!("{}/internal/v1/accumulate/run", self.url.replace("{cell}", &request.cell.0.to_string()));
            let response = self.client.post(url).bearer_auth(&self.token).json(&request).send().await.map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                return Err(format!("게이트웨이가 {}로 답했다", response.status()));
            }
            response.json().await.map_err(|error| error.to_string())
        })
    }

    fn revoke(&self, account: AccountId, cell: CellId) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async move {
            let url = format!("{}/internal/v1/revoke", self.url.replace("{cell}", &cell.0.to_string()));
            let response = self.client.post(url).bearer_auth(&self.token).json(&contract::accumulate::GatewayRevoke { account }).send().await.map_err(|error| error.to_string())?;
            if response.status().is_success() { Ok(()) } else { Err(format!("게이트웨이가 {}로 답했다", response.status())) }
        })
    }
}

fn server_cycle(cycle: AccumulateCycle) -> Option<Cycle> {
    Some(match cycle {
        AccumulateCycle::Daily => Cycle::Daily,
        AccumulateCycle::Weekly { weekdays } => Cycle::Weekly { weekdays: Weekdays::from_bits(weekdays)? },
        AccumulateCycle::Monthly { day: Some(day) } => Cycle::Monthly { day: MonthDay::Day(DayOfMonth::new(day)?) },
        AccumulateCycle::Monthly { day: None } => Cycle::Monthly { day: MonthDay::Last },
    })
}

pub fn plan_for(rule: &contract::accumulate::AccumulateRule, price: u64) -> Option<AccumulatePlan> {
    if price == 0 || rule.price_cap_won.is_some_and(|cap| price > cap) {
        return None;
    }
    let quantity = match rule.basis {
        AccumulateBasis::Amount { won } => u32::try_from(won / price).ok()?,
        AccumulateBasis::Quantity { shares } => shares,
    };
    let order_price = match rule.order_kind {
        AccumulateOrderKind::Market => OrderPrice::Market,
        AccumulateOrderKind::BestLimit => OrderPrice::BestLimit,
        AccumulateOrderKind::LimitCurrent => OrderPrice::Limit { price: u32::try_from(price).ok()? },
    };
    (quantity > 0).then_some(AccumulatePlan { quantity, price: order_price, reference_price_won: price, venue: OrderVenue::Krx })
}

fn signed_before(signed_at_ms: i64, day: KstDate, at_minute: u16) -> bool {
    let minute = u32::from(at_minute);
    TimeOfDay::hms(minute / 60, minute % 60, 0).is_some_and(|time| signed_at_ms < KstTime::from_kst_civil(day, time).unix() * 1000)
}

pub struct AccumulateScheduler {
    pub store: Store,
    pub market: Arc<dyn AccumulateMarket>,
    pub gateway: Arc<dyn AccumulateGateway>,
    pub clock: Arc<dyn Clock>,
    pub cells: CellPlan,
    recorded_today: std::sync::Mutex<RecordedToday>,
    recorded_lookups: AtomicUsize,
}

#[derive(Default)]
struct RecordedToday {
    run_date: String,
    rules: HashMap<AccountId, HashSet<String>>,
}

enum Due {
    Run(Box<AccumulateRunRequest>),
    Skip(AccumulateSkip),
    ClaimedByApp,
}

impl AccumulateScheduler {
    pub fn new(store: Store, market: Arc<dyn AccumulateMarket>, gateway: Arc<dyn AccumulateGateway>, clock: Arc<dyn Clock>, cells: CellPlan) -> AccumulateScheduler {
        AccumulateScheduler { store, market, gateway, clock, cells, recorded_today: Default::default(), recorded_lookups: AtomicUsize::new(0) }
    }

    pub fn recorded_lookups(&self) -> usize {
        self.recorded_lookups.load(Ordering::Relaxed)
    }

    fn recorded_today(&self) -> std::sync::MutexGuard<'_, RecordedToday> {
        self.recorded_today.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn start_day(&self, run_date: &str) {
        let mut recorded = self.recorded_today();
        if recorded.run_date != run_date {
            recorded.run_date = run_date.to_owned();
            recorded.rules.clear();
        }
    }

    fn known_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) -> bool {
        let recorded = self.recorded_today();
        recorded.run_date == run_date && recorded.rules.get(&account).is_some_and(|rules| rules.contains(rule_id))
    }

    fn remember_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) {
        let mut recorded = self.recorded_today();
        if recorded.run_date == run_date {
            recorded.rules.entry(account).or_default().insert(rule_id.to_owned());
        }
    }

    async fn recorded_in_store(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        self.recorded_lookups.fetch_add(1, Ordering::Relaxed);
        let recorded = self.store.accumulate_run_recorded(account, rule_id, run_date).await?;
        if recorded {
            self.remember_recorded(account, rule_id, run_date);
        }
        Ok(recorded)
    }

    pub async fn run_due(&self) -> Result<Vec<(AccountId, AccumulateRunRecord)>, sqlx::Error> {
        let now_ms = self.clock.now_ms();
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        let today = now.kst_date();
        if !self.market.is_trading_day(today) {
            return Ok(Vec::new());
        }
        let minute = now.kst_time_of_day().secs() / 60;
        let run_date = today.yyyymmdd();
        self.start_day(&run_date);
        let mut due: Vec<(AccountId, Vec<SignedAccumulateRule>)> = Vec::new();
        for (account, document) in self.store.documents_of_kind(DocumentKind::AccumulateRules).await? {
            let Some(signed) = document.body.and_then(|body| serde_json::from_value::<SignedAccumulateRule>(body).ok()) else { continue };
            let rule = &signed.rule;
            let scheduled = server_cycle(rule.cycle).is_some_and(|cycle| due_on(cycle, today, |day| self.market.is_trading_day(day)));
            if !scheduled || u32::from(rule.at_minute) > minute || !rule.active_at(now_ms) || !signed_before(signed.signed_at_ms, today, rule.at_minute) {
                continue;
            }
            if self.known_recorded(account, rule.id.as_str(), &run_date) || self.recorded_in_store(account, rule.id.as_str(), &run_date).await? {
                continue;
            }
            match due.iter_mut().find(|(owner, _)| *owner == account) {
                Some((_, rules)) => rules.push(signed),
                None => due.push((account, vec![signed])),
            }
        }
        let outcomes: Vec<Result<Vec<(AccountId, AccumulateRunRecord)>, sqlx::Error>> = futures_util::stream::iter(due).map(|(account, rules)| self.run_account(account, rules, now_ms, minute, &run_date)).buffer_unordered(RUN_CONCURRENCY).collect().await;
        let mut recorded = Vec::new();
        for outcome in outcomes {
            recorded.extend(outcome?);
        }
        Ok(recorded)
    }

    async fn run_account(&self, account: AccountId, rules: Vec<SignedAccumulateRule>, now_ms: i64, minute: u32, run_date: &str) -> Result<Vec<(AccountId, AccumulateRunRecord)>, sqlx::Error> {
        let mut recorded = Vec::new();
        for signed in rules {
            match self.run_one(account, signed, now_ms, minute, run_date).await {
                Ok(Some(record)) => recorded.push(record),
                Ok(None) => {}
                Err(sqlx::Error::Database(database)) if database.message().contains("account_closing") => break,
                Err(error) => return Err(error),
            }
        }
        Ok(recorded)
    }

    async fn run_one(&self, account: AccountId, signed: SignedAccumulateRule, now_ms: i64, minute: u32, run_date: &str) -> Result<Option<(AccountId, AccumulateRunRecord)>, sqlx::Error> {
        let rule = &signed.rule;
        let slot = claim_slot_lock((account, rule.id.as_str().to_owned(), run_date.to_owned()));
        let request = {
            let _guard = slot.lock().await;
            if self.recorded_in_store(account, rule.id.as_str(), run_date).await? {
                return Ok(None);
            }
            let claimed = self.store.accumulate_claim(account, rule.id.as_str(), run_date).await?;
            if claimed.is_some_and(|claim| claim.origin == ClaimOrigin::App) {
                return Ok(None);
            }
            let server_plan = claimed.map(|claim| claim.plan);
            let due = if minute > u32::from(ACCUMULATE_LAST_MINUTE) && server_plan.is_none() {
                Due::Skip(AccumulateSkip::Missed)
            } else {
                self.prepare(account, &signed, run_date, server_plan).await?
            };
            match due {
                Due::ClaimedByApp => return Ok(None),
                Due::Skip(reason) => return self.record(account, &signed, now_ms, run_date, AccumulateRunReply::Skipped { reason }).await,
                Due::Run(request) => request,
            }
        };
        let reply = match tokio::time::timeout(GATEWAY_TIMEOUT, self.gateway.run(*request)).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(error)) => {
                tracing::warn!(%error, rule = rule.id.as_str(), "모으기 실행을 게이트웨이에 보내지 못해 같은 계획으로 다시 보낸다");
                return Ok(None);
            }
            Err(_) => {
                tracing::warn!(rule = rule.id.as_str(), "게이트웨이가 제때 답하지 않아 같은 계획으로 다시 보낸다");
                return Ok(None);
            }
        };
        let _guard = slot.lock().await;
        self.record(account, &signed, now_ms, run_date, reply).await
    }

    async fn record(&self, account: AccountId, signed: &SignedAccumulateRule, now_ms: i64, run_date: &str, reply: AccumulateRunReply) -> Result<Option<(AccountId, AccumulateRunRecord)>, sqlx::Error> {
        let rule_id = &signed.rule.id;
        let record = AccumulateRunRecord { rule_id: rule_id.clone(), run_date: run_date.to_owned(), at_ms: now_ms, reply: reply.clone() };
        let stored = self.store.record_accumulate_run(account, record.clone()).await?;
        self.remember_recorded(account, rule_id.as_str(), run_date);
        if !stored {
            return Ok(None);
        }
        self.store.append_audit(account, now_ms, Some(signed.device_key), AuditEvent::AccumulateRun { rule_id: rule_id.clone(), run_date: run_date.to_owned(), reply }).await?;
        Ok(Some((account, record)))
    }

    async fn prepare(&self, account: AccountId, signed: &SignedAccumulateRule, run_date: &str, claimed: Option<AccumulatePlan>) -> Result<Due, sqlx::Error> {
        let now_ms = self.clock.now_ms();
        let Some(lease) = self.store.lease(account).await?.filter(|lease| lease.device_key == signed.device_key && lease.expires_at_ms > now_ms) else { return Ok(Due::Skip(AccumulateSkip::NoLease)) };
        let Some(device_key) = self.store.device_key(account, signed.device_key).await? else { return Ok(Due::Skip(AccumulateSkip::BadRule)) };
        let stale = claimed.filter(|plan| signed.rule.order_for(plan).is_err());
        let plan = match claimed.filter(|_| stale.is_none()) {
            Some(plan) => plan,
            None => {
                let Some(price) = self.market.price(&signed.rule.symbol).await else { return Ok(Due::Skip(AccumulateSkip::NoQuote)) };
                let Some(plan) = plan_for(&signed.rule, price) else { return Ok(Due::Skip(AccumulateSkip::OutOfRange)) };
                plan
            }
        };
        let cell: CellId = match self.store.assign_cell(account, self.cells).await? {
            CellSlot::Assigned(cell) => cell,
            CellSlot::Full => return Ok(Due::Skip(AccumulateSkip::CellsFull)),
        };
        let plan = match self.store.claim_accumulate_run(account, signed.rule.id.as_str(), run_date, AccumulateClaim { plan, origin: ClaimOrigin::Server, claimant: None }, stale, now_ms).await? {
            ClaimOutcome::Claimed(plan) => plan,
            ClaimOutcome::OwnedByOther(_) => return Ok(Due::ClaimedByApp),
        };
        Ok(Due::Run(Box::new(AccumulateRunRequest { account, cell, device_key, lease: lease.envelope, rule: signed.clone(), plan, run_date: run_date.to_owned() })))
    }
}

pub fn spawn(scheduler: Arc<AccumulateScheduler>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(SCHEDULER_TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            match scheduler.run_due().await {
                Ok(recorded) if !recorded.is_empty() => tracing::info!(runs = recorded.len(), "모으기 실행을 기록했다"),
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "모으기 예약을 읽지 못했다"),
            }
        }
    })
}
