mod bars;
mod history;
mod intraday;

use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use browser_contract::InvestorUnit;
use contract::Broker;
use contract::secret::SecretText;
use kiwoom_core::api_id::ApiId;
use kiwoom_core::error::{Category, judge};
use serde::Serialize;

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::MarketQuery;
use crate::event::{EngineEvent, MarketQueryError, MarketQueryOutcome};

use super::key::{Drain, KeyPhase};
use super::lifecycle::Rejection;
use super::{Engine, ORDER_RATE_LIMIT_RESENDS, Pending};

use self::bars::{BarsCache, BarsJob, BarsRequest};
use self::history::{ForeignHoldingsJob, InvestorHistoryJob, InvestorKind, KiwoomThemeMembersJob, KiwoomThemesJob};
use self::intraday::{DaySummaryJob, FundamentalsJob, OrderBookJob, ProgramTradesJob, TradesJob};

#[derive(Clone)]
pub(super) struct MarketHttpSpec {
    pub(super) api: ApiId,
    pub(super) body: String,
    pub(super) continue_key: Option<String>,
    pub(super) priority: Priority,
    pub(super) pin_key: Option<KeyId>,
}

pub(super) struct MarketAnswer {
    pub(super) key: KeyId,
    pub(super) body: String,
    pub(super) next_key: Option<String>,
    pub(super) continues_without_key: bool,
}

pub(super) enum JobStep {
    Call(MarketHttpSpec),
    Done(Result<String, MarketQueryError>),
}

enum JobState {
    Bars(Box<BarsJob>),
    Trades(Box<TradesJob>),
    OrderBook(OrderBookJob),
    DaySummary(DaySummaryJob),
    Fundamentals(FundamentalsJob),
    ProgramTrades(Box<ProgramTradesJob>),
    ForeignHoldings(Box<ForeignHoldingsJob>),
    InvestorHistory(Box<InvestorHistoryJob>),
    KiwoomThemes(Box<KiwoomThemesJob>),
    KiwoomThemeMembers(Box<KiwoomThemeMembersJob>),
}

impl JobState {
    fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer, usable_keys: &[KeyId], cache: &mut BarsCache) -> JobStep {
        match self {
            JobState::Bars(job) => job.on_answer(now_ms, answer, usable_keys, cache),
            JobState::Trades(job) => job.on_answer(answer),
            JobState::OrderBook(job) => job.on_answer(answer),
            JobState::DaySummary(job) => job.on_answer(answer),
            JobState::Fundamentals(job) => job.on_answer(answer),
            JobState::ProgramTrades(job) => job.on_answer(answer),
            JobState::ForeignHoldings(job) => job.on_answer(answer),
            JobState::InvestorHistory(job) => job.on_answer(now_ms, answer),
            JobState::KiwoomThemes(job) => job.on_answer(now_ms, answer),
            JobState::KiwoomThemeMembers(job) => job.on_answer(now_ms, answer),
        }
    }

    fn on_kiwoom_error(&mut self, now_ms: i64, category: Category, usable_keys: &[KeyId], cache: &mut BarsCache) -> JobStep {
        match self {
            JobState::Bars(job) => job.on_kiwoom_error(now_ms, category, usable_keys, cache),
            JobState::ProgramTrades(job) => job.on_day_error(map_category_error(category)),
            _ => JobStep::Done(Err(map_category_error(category))),
        }
    }
}

pub(super) struct MarketJob {
    pub(super) request: u64,
    pub(super) seq: u64,
    pub(super) last_key: Option<KeyId>,
    pub(super) last_spec: Option<MarketHttpSpec>,
    pub(super) resends: u8,
    pub(super) revoked: bool,
    pub(super) cancelled: bool,
    state: JobState,
}

struct QueuedMarketJob {
    wake_at: i64,
    priority: Priority,
    seq: u64,
    spec: MarketHttpSpec,
    job: MarketJob,
}

#[derive(Default)]
pub(super) struct MarketRest {
    next_seq: u64,
    rr_cursor: usize,
    queued: Vec<QueuedMarketJob>,
    bars_cache: BarsCache,
}

impl MarketRest {
    pub(super) fn next_wake_ms(&self) -> Option<i64> {
        self.queued.iter().map(|item| item.wake_at).min()
    }

    fn fresh_seq(&mut self) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        seq
    }
}

pub(super) fn encode_json<T: Serialize>(value: &T) -> Result<String, MarketQueryError> {
    serde_json::to_string(value).map_err(|_| MarketQueryError::BrokerUnavailable)
}

fn map_category_error(category: Category) -> MarketQueryError {
    match category {
        Category::SymbolMismatch => MarketQueryError::UnknownSymbol,
        Category::InvalidRequest => MarketQueryError::InvalidRequest,
        Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate => MarketQueryError::NotConnected,
        Category::RateLimit => MarketQueryError::RateLimited,
        _ => MarketQueryError::BrokerUnavailable,
    }
}

fn emit_market_result(request: u64, result: Result<String, MarketQueryError>, out: &mut Vec<Output>) {
    let outcome = match result {
        Ok(json) => MarketQueryOutcome::Ok { json },
        Err(reason) => MarketQueryOutcome::Err { reason },
    };
    out.push(Output::Event(EngineEvent::MarketQueryResult { request, outcome }));
}

impl Engine {
    pub(super) fn usable_kiwoom_keys(&self) -> Vec<KeyId> {
        if self.states.awaits_ip_registration(Broker::Kiwoom) {
            return Vec::new();
        }
        self.keys
            .iter()
            .filter(|(id, entry)| entry.key.broker == Broker::Kiwoom && matches!(entry.phase, KeyPhase::Authed { .. }) && self.usable(**id))
            .map(|(id, _)| *id)
            .collect()
    }

    pub(super) fn query_market(&mut self, now_ms: i64, request: u64, query: MarketQuery, out: &mut Vec<Output>) {
        let usable = self.usable_kiwoom_keys();
        let built = match query {
            MarketQuery::Bars { symbol, venue, period, before, limit } => BarsJob::start(
                now_ms,
                BarsRequest { symbol: &symbol, venue, period, before, limit },
                &usable,
                &mut self.market_rest.bars_cache,
            )
            .map(|(job, step)| (JobState::Bars(Box::new(job)), step)),
            MarketQuery::Trades { symbol, venue, limit, pages, min_amount } => {
                TradesJob::start(&symbol, venue, limit, pages, min_amount).map(|(job, spec)| (JobState::Trades(Box::new(job)), JobStep::Call(spec)))
            }
            MarketQuery::OrderBook { symbol, venue } => OrderBookJob::start(&symbol, venue).map(|(job, spec)| (JobState::OrderBook(job), JobStep::Call(spec))),
            MarketQuery::DaySummary { symbol, venue } => DaySummaryJob::start(&symbol, venue).map(|(job, spec)| (JobState::DaySummary(job), JobStep::Call(spec))),
            MarketQuery::Fundamentals { symbol } => FundamentalsJob::start(&symbol).map(|(job, spec)| (JobState::Fundamentals(job), JobStep::Call(spec))),
            MarketQuery::ProgramTrades { symbol, pages } => ProgramTradesJob::start(now_ms, &symbol, pages).map(|(job, spec)| (JobState::ProgramTrades(Box::new(job)), JobStep::Call(spec))),
            MarketQuery::ForeignHoldings { symbol, from, to } => {
                ForeignHoldingsJob::start(&symbol, &from, &to).map(|(job, spec)| (JobState::ForeignHoldings(Box::new(job)), JobStep::Call(spec)))
            }
            MarketQuery::InvestorNetShares { symbol, from, to } => InvestorHistoryJob::start(now_ms, &symbol, &from, &to, InvestorUnit::Shares, InvestorKind::NetShares)
                .map(|(job, step)| (JobState::InvestorHistory(Box::new(job)), step)),
            MarketQuery::InvestorDays { symbol, from, to, unit } => {
                InvestorHistoryJob::start(now_ms, &symbol, &from, &to, unit, InvestorKind::Days).map(|(job, step)| (JobState::InvestorHistory(Box::new(job)), step))
            }
            MarketQuery::KiwoomThemes { period_days, venue } => KiwoomThemesJob::start(period_days, venue).map(|(job, spec)| (JobState::KiwoomThemes(Box::new(job)), JobStep::Call(spec))),
            MarketQuery::KiwoomThemeMembers { code, period_days, venue } => {
                KiwoomThemeMembersJob::start(&code, period_days, venue).map(|(job, spec)| (JobState::KiwoomThemeMembers(Box::new(job)), JobStep::Call(spec)))
            }
        };
        let (state, step) = match built {
            Ok(pair) => pair,
            Err(reason) => return emit_market_result(request, Err(reason), out),
        };
        if usable.is_empty() {
            return emit_market_result(request, Err(MarketQueryError::NotConnected), out);
        }
        match step {
            JobStep::Done(result) => emit_market_result(request, result, out),
            JobStep::Call(spec) => {
                let seq = self.market_rest.fresh_seq();
                let job = MarketJob { request, seq, last_key: None, last_spec: None, resends: 0, revoked: false, cancelled: false, state };
                self.dispatch_market_job(now_ms, job, spec, out);
            }
        }
    }

    pub(super) fn cancel_market_query(&mut self, request: u64, out: &mut Vec<Output>) {
        if let Some(pos) = self.market_rest.queued.iter().position(|item| item.job.request == request) {
            self.market_rest.queued.remove(pos);
            emit_market_result(request, Err(MarketQueryError::Cancelled), out);
            return;
        }
        for pending in self.pending.values_mut() {
            if let Pending::Market(job) = pending
                && job.request == request
                && !job.cancelled
            {
                job.cancelled = true;
                emit_market_result(request, Err(MarketQueryError::Cancelled), out);
                return;
            }
        }
    }

    fn dispatch_market_job(&mut self, now_ms: i64, mut job: MarketJob, spec: MarketHttpSpec, out: &mut Vec<Output>) {
        let usable = self.usable_kiwoom_keys();
        let chosen = match spec.pin_key {
            Some(pinned) => {
                if !usable.contains(&pinned) {
                    return emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
                }
                match self.keys.get_mut(&pinned).map(|entry| entry.windows.try_send(spec.api.as_str(), spec.priority, now_ms)) {
                    Some(Ok(())) => Some(pinned),
                    Some(Err(wake_at)) => {
                        self.market_rest.queued.push(QueuedMarketJob { wake_at, priority: spec.priority, seq: job.seq, spec, job });
                        return;
                    }
                    None => return emit_market_result(job.request, Err(MarketQueryError::NotConnected), out),
                }
            }
            None => {
                if usable.is_empty() {
                    return emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
                }
                let start = self.market_rest.rr_cursor % usable.len();
                let ready = (0..usable.len()).find_map(|offset| {
                    let idx = (start + offset) % usable.len();
                    let id = usable[idx];
                    self.keys
                        .get(&id)
                        .is_some_and(|entry| entry.windows.ready_at(spec.api.as_str(), spec.priority, now_ms).is_none())
                        .then_some((idx, id))
                });
                match ready {
                    Some((idx, id)) => {
                        if let Some(entry) = self.keys.get_mut(&id) {
                            let _ = entry.windows.try_send(spec.api.as_str(), spec.priority, now_ms);
                        }
                        self.market_rest.rr_cursor = (idx + 1) % usable.len();
                        Some(id)
                    }
                    None => {
                        let wake_at = usable
                            .iter()
                            .filter_map(|id| self.keys.get(id).and_then(|entry| entry.windows.ready_at(spec.api.as_str(), spec.priority, now_ms)))
                            .min()
                            .unwrap_or(now_ms + 1);
                        self.market_rest.queued.push(QueuedMarketJob { wake_at, priority: spec.priority, seq: job.seq, spec, job });
                        return;
                    }
                }
            }
        };
        let Some(key_id) = chosen else {
            return emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
        };
        let Some(token) = self.authed_token(key_id) else {
            return emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
        };
        let call_id = self.fresh_id();
        job.last_key = Some(key_id);
        job.last_spec = Some(spec.clone());
        out.push(Output::Http(HttpCall::kiwoom(
            call_id,
            spec.api.path().to_owned(),
            spec.api.as_str().to_owned(),
            Some(token),
            SecretText::new(spec.body),
            spec.continue_key,
            None,
        )));
        self.pending.insert(call_id, Pending::Market(Box::new(job)));
    }

    pub(super) fn drain_market_queue(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        if self.market_rest.queued.is_empty() {
            return;
        }
        let mut waiting = std::mem::take(&mut self.market_rest.queued);
        waiting.sort_by_key(|item| (item.priority, item.seq));
        for item in waiting {
            self.dispatch_market_job(now_ms, item.job, item.spec, out);
        }
    }

    fn refresh_market_wakes(&mut self, now_ms: i64) {
        let usable = self.usable_kiwoom_keys();
        for item in &mut self.market_rest.queued {
            let next = match item.spec.pin_key {
                Some(pinned) => self.keys.get(&pinned).and_then(|entry| entry.windows.ready_at(item.spec.api.as_str(), item.spec.priority, now_ms)),
                None => usable
                    .iter()
                    .filter_map(|id| self.keys.get(id).and_then(|entry| entry.windows.ready_at(item.spec.api.as_str(), item.spec.priority, now_ms)))
                    .min(),
            };
            if let Some(wake_at) = next {
                item.wake_at = wake_at;
            }
        }
    }

    pub(super) fn drain_market_queues(&mut self, scope: Drain, out: &mut Vec<Output>) {
        let usable_left = !self.usable_kiwoom_keys().is_empty();
        let covers = |id: KeyId| match scope {
            Drain::Key(key) => id == key,
            Drain::IpScoped => self.states.ip_scoped(id),
        };
        let (dropped, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.market_rest.queued)
            .into_iter()
            .partition(|item| item.spec.pin_key.is_some_and(&covers) || (item.spec.pin_key.is_none() && !usable_left));
        self.market_rest.queued = kept;
        for item in dropped {
            if !item.job.cancelled {
                emit_market_result(item.job.request, Err(MarketQueryError::NotConnected), out);
            }
        }
        let pending_drop: Vec<u64> = self
            .pending
            .iter()
            .filter_map(|(&call_id, pending)| match pending {
                Pending::Market(job) if job.last_key.is_some_and(&covers) => Some(call_id),
                _ => None,
            })
            .collect();
        for call_id in pending_drop {
            if let Some(Pending::Market(job)) = self.pending.remove(&call_id)
                && !job.cancelled
            {
                emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
            }
        }
    }

    pub(super) fn market_reply(&mut self, now_ms: i64, mut job: MarketJob, result: HttpResult, out: &mut Vec<Output>) {
        let Some(key_id) = job.last_key else {
            if !job.cancelled {
                emit_market_result(job.request, Err(MarketQueryError::BrokerUnavailable), out);
            }
            return;
        };
        let Some(spec) = job.last_spec.clone() else {
            if !job.cancelled {
                emit_market_result(job.request, Err(MarketQueryError::BrokerUnavailable), out);
            }
            return;
        };
        let (status, body, next_key, continues_without_key) = match result {
            HttpResult::Failed { .. } => {
                if job.cancelled {
                    return;
                }
                let step = match &mut job.state {
                    JobState::ProgramTrades(prog) => prog.on_day_error(MarketQueryError::BrokerUnavailable),
                    _ => JobStep::Done(Err(MarketQueryError::BrokerUnavailable)),
                };
                if let JobStep::Done(res) = step {
                    emit_market_result(job.request, res, out);
                }
                return;
            }
            HttpResult::Answered { status, body, next_key, continues_without_key } => (status, body, next_key, continues_without_key),
        };
        match judge(spec.api, status, &body) {
            Err(failure) => match failure.category() {
                Category::RateLimit => {
                    if let Some(entry) = self.keys.get_mut(&key_id) {
                        entry.windows.rate_limited(spec.api.as_str(), now_ms);
                        if let Some(allowance) = failure.rate_allowance() {
                            entry.windows.set_limit(spec.api.as_str(), allowance);
                        }
                    }
                    self.refresh_market_wakes(now_ms);
                    if job.cancelled {
                        return;
                    }
                    if job.resends < ORDER_RATE_LIMIT_RESENDS {
                        job.resends += 1;
                        self.dispatch_market_job(now_ms, job, spec, out);
                    } else {
                        emit_market_result(job.request, Err(MarketQueryError::RateLimited), out);
                    }
                }
                category => match Rejection::kiwoom_call(&failure) {
                    Some(rejection) => {
                        if !job.revoked {
                            self.reject(now_ms, key_id, rejection, out);
                        }
                        if !job.cancelled {
                            emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
                        }
                    }
                    None => {
                        if job.cancelled {
                            return;
                        }
                        let usable = self.usable_kiwoom_keys();
                        match job.state.on_kiwoom_error(now_ms, category, &usable, &mut self.market_rest.bars_cache) {
                            JobStep::Done(res) => emit_market_result(job.request, res, out),
                            JobStep::Call(next_spec) => {
                                job.resends = 0;
                                self.dispatch_market_job(now_ms, job, next_spec, out);
                            }
                        }
                    }
                },
            },
            Ok(_) => {
                if job.cancelled {
                    return;
                }
                job.resends = 0;
                let usable = self.usable_kiwoom_keys();
                let answer = MarketAnswer { key: key_id, body, next_key, continues_without_key };
                match job.state.on_answer(now_ms, answer, &usable, &mut self.market_rest.bars_cache) {
                    JobStep::Done(result) => emit_market_result(job.request, result, out),
                    JobStep::Call(next_spec) => self.dispatch_market_job(now_ms, job, next_spec, out),
                }
            }
        }
    }
}
