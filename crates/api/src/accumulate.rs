use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use contract::accumulate::{ACCUMULATE_LAST_MINUTE, AccumulateBasis, AccumulateCycle, AccumulateLeaseGrant, AccumulateLeaseView, AccumulateOrderKind, AccumulatePlan, AccumulateRunRecord, AccumulateRunReply, AccumulateRunRequest, AccumulateSkip, SignedAccumulateRule};
use contract::audit::AuditEvent;
use contract::documents::DocumentKind;
use contract::envelope::{LEASE_MAX_LIFETIME_SECS, SealPurpose, SealedEnvelope};
use contract::gateway::{OrderPrice, OrderVenue};
use contract::ticket::{AccountId, CellId};
use contract::SymbolCode;
use domain::{KstDate, KstTime, TimeOfDay};
use futures_util::StreamExt;
use futures_util::future::BoxFuture;
use server::accumulate::{Cycle, DayOfMonth, MonthDay, Weekdays, due_on};

use crate::app::{AppState, Shared, parse_body};
use crate::clock::Clock;
use crate::config::CellPlan;
use crate::error::ApiError;
use crate::store::{CellSlot, Store, StoredLease};

pub const MAX_RUN_HISTORY: usize = 100;
pub const SCHEDULER_TICK: std::time::Duration = std::time::Duration::from_secs(20);
pub const GATEWAY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
pub const RUN_CONCURRENCY: usize = 16;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/accumulate/lease", get(read_lease).put(grant_lease).delete(end_lease))
        .route("/v1/accumulate/runs", get(runs))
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

async fn runs(State(state): Shared, headers: HeaderMap) -> Result<Json<Vec<AccumulateRunRecord>>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    Ok(Json(state.store.accumulate_runs(session.account, MAX_RUN_HISTORY).await?))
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
        AccumulateCycle::Weekly { weekdays } => Cycle::Weekly(Weekdays::from_bits(weekdays)?),
        AccumulateCycle::Monthly { day: Some(day) } => Cycle::Monthly(MonthDay::Day(DayOfMonth::new(day)?)),
        AccumulateCycle::Monthly { day: None } => Cycle::Monthly(MonthDay::Last),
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
}

enum Due {
    Run(Box<AccumulateRunRequest>),
    Skip(AccumulateSkip),
}

impl AccumulateScheduler {
    pub async fn run_due(&self) -> Result<Vec<(AccountId, AccumulateRunRecord)>, sqlx::Error> {
        let now_ms = self.clock.now_ms();
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        let today = now.kst_date();
        if !self.market.is_trading_day(today) {
            return Ok(Vec::new());
        }
        let minute = now.kst_time_of_day().secs() / 60;
        let run_date = today.yyyymmdd();
        let mut due: Vec<(AccountId, Vec<SignedAccumulateRule>)> = Vec::new();
        for (account, document) in self.store.documents_of_kind(DocumentKind::AccumulateRules).await? {
            let Some(signed) = document.body.and_then(|body| serde_json::from_value::<SignedAccumulateRule>(body).ok()) else { continue };
            let rule = &signed.rule;
            let scheduled = server_cycle(rule.cycle).is_some_and(|cycle| due_on(cycle, today, |day| self.market.is_trading_day(day)));
            if !scheduled || u32::from(rule.at_minute) > minute || !rule.active_at(now_ms) || !signed_before(signed.signed_at_ms, today, rule.at_minute) {
                continue;
            }
            if self.store.accumulate_run_recorded(account, rule.id.as_str(), &run_date).await? {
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
        let claimed = self.store.accumulate_claim(account, rule.id.as_str(), run_date).await?;
        let prepared = if minute > u32::from(ACCUMULATE_LAST_MINUTE) && claimed.is_none() { Due::Skip(AccumulateSkip::Missed) } else { self.prepare(account, &signed, run_date, claimed).await? };
        let reply = match prepared {
            Due::Skip(reason) => AccumulateRunReply::Skipped { reason },
            Due::Run(request) => match tokio::time::timeout(GATEWAY_TIMEOUT, self.gateway.run(*request)).await {
                Ok(Ok(reply)) => reply,
                Ok(Err(error)) => {
                    tracing::warn!(%error, rule = rule.id.as_str(), "모으기 실행을 게이트웨이에 보내지 못해 같은 계획으로 다시 보낸다");
                    return Ok(None);
                }
                Err(_) => {
                    tracing::warn!(rule = rule.id.as_str(), "게이트웨이가 제때 답하지 않아 같은 계획으로 다시 보낸다");
                    return Ok(None);
                }
            },
        };
        let record = AccumulateRunRecord { rule_id: rule.id.clone(), run_date: run_date.to_owned(), at_ms: now_ms, reply: reply.clone() };
        if !self.store.record_accumulate_run(account, record.clone()).await? {
            return Ok(None);
        }
        self.store.append_audit(account, now_ms, Some(signed.device_key), AuditEvent::AccumulateRun { rule_id: rule.id.clone(), run_date: run_date.to_owned(), reply }).await?;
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
        let plan = self.store.claim_accumulate_run(account, signed.rule.id.as_str(), run_date, plan, stale, now_ms).await?;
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
