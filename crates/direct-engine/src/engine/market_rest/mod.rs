mod bars;
mod history;
mod intraday;
mod news;

use std::collections::{HashMap, VecDeque};

use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use browser_contract::InvestorUnit;
use contract::Broker;
use contract::secret::SecretText;
use domain::SeriesKey;
use kiwoom_core::api_id::ApiId;
use kiwoom_core::error::{Category, judge};
use serde::Serialize;

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::MarketQuery;
use crate::event::{EngineEvent, MarketQueryError, MarketQueryOutcome};

use super::key::{Drain, KeyPhase};
use super::lifecycle::Rejection;
use super::{Engine, Pending};

use self::bars::{BarsCache, BarsJob, BarsRequest, ParsedBarsRequest};
use self::history::{ForeignHoldingsJob, InvestorHistoryJob, InvestorKind, KiwoomThemeMembersJob, KiwoomThemesJob};
use self::intraday::{DaySummaryJob, FundamentalsJob, KrxCloseJob, OrderBookJob, ProgramTradesJob, TradesJob};
use self::news::{NewsArticleJob, NewsListJob};

const MARKET_RATE_LIMIT_RESENDS: u8 = 2;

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
    KrxClose(KrxCloseJob),
    Fundamentals(FundamentalsJob),
    ProgramTrades(Box<ProgramTradesJob>),
    ForeignHoldings(Box<ForeignHoldingsJob>),
    InvestorHistory(Box<InvestorHistoryJob>),
    KiwoomThemes(Box<KiwoomThemesJob>),
    KiwoomThemeMembers(Box<KiwoomThemeMembersJob>),
    NewsList(NewsListJob),
    NewsArticle(NewsArticleJob),
}

impl JobState {
    fn bars_key(&self) -> Option<SeriesKey> {
        match self {
            JobState::Bars(job) => Some(job.key()),
            _ => None,
        }
    }

    fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer, usable_keys: &[KeyId], cache: &mut BarsCache) -> JobStep {
        match self {
            JobState::Bars(job) => job.on_answer(now_ms, answer, usable_keys, cache),
            JobState::Trades(job) => job.on_answer(answer),
            JobState::OrderBook(job) => job.on_answer(answer),
            JobState::DaySummary(job) => job.on_answer(answer),
            JobState::KrxClose(job) => job.on_answer(answer),
            JobState::Fundamentals(job) => job.on_answer(answer),
            JobState::ProgramTrades(job) => job.on_answer(answer),
            JobState::ForeignHoldings(job) => job.on_answer(answer),
            JobState::InvestorHistory(job) => job.on_answer(now_ms, answer),
            JobState::KiwoomThemes(job) => job.on_answer(now_ms, answer),
            JobState::KiwoomThemeMembers(job) => job.on_answer(now_ms, answer),
            JobState::NewsList(job) => job.on_answer(answer),
            JobState::NewsArticle(job) => job.on_answer(answer),
        }
    }

    fn on_kiwoom_error(&mut self, now_ms: i64, category: Category, cache: &mut BarsCache) -> JobStep {
        match self {
            JobState::Bars(job) => job.on_kiwoom_error(now_ms, category, cache),
            JobState::ProgramTrades(job) => JobStep::Done(job.on_day_error(map_category_error(category))),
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

struct WaitingBars {
    request: u64,
    parsed: ParsedBarsRequest,
}

#[derive(Default)]
pub(super) struct MarketRest {
    next_seq: u64,
    rr_cursor: usize,
    queued: Vec<QueuedMarketJob>,
    active_bars: HashMap<SeriesKey, u64>,
    waiting_bars: HashMap<SeriesKey, VecDeque<WaitingBars>>,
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

    fn pop_waiting_bars(&mut self, key: SeriesKey) -> Option<WaitingBars> {
        let queue = self.waiting_bars.get_mut(&key)?;
        let item = queue.pop_front();
        if queue.is_empty() {
            self.waiting_bars.remove(&key);
        }
        item
    }

    fn cancel_waiting_bars(&mut self, request: u64) -> bool {
        let found = self
            .waiting_bars
            .iter()
            .find_map(|(&key, queue)| queue.iter().position(|item| item.request == request).map(|pos| (key, pos)));
        let Some((key, pos)) = found else {
            return false;
        };
        if let Some(queue) = self.waiting_bars.get_mut(&key) {
            queue.remove(pos);
            if queue.is_empty() {
                self.waiting_bars.remove(&key);
            }
        }
        true
    }

    fn drain_all_waiting_bars(&mut self) -> Vec<WaitingBars> {
        let mut drained: Vec<WaitingBars> = std::mem::take(&mut self.waiting_bars).into_values().flatten().collect();
        drained.sort_by_key(|item| item.request);
        drained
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
        if let MarketQuery::Bars { symbol, venue, period, before, limit, regular_hours } = query {
            let parsed = match ParsedBarsRequest::parse(BarsRequest { symbol: &symbol, venue, period, before, limit, regular_hours }) {
                Ok(parsed) => parsed,
                Err(reason) => return emit_market_result(request, Err(reason), out),
            };
            if self.usable_kiwoom_keys().is_empty() {
                return emit_market_result(request, Err(MarketQueryError::NotConnected), out);
            }
            if self.market_rest.active_bars.contains_key(&parsed.key) {
                self.market_rest.waiting_bars.entry(parsed.key).or_default().push_back(WaitingBars { request, parsed });
                return;
            }
            self.start_bars_query(now_ms, request, parsed, out);
            return;
        }
        let usable = self.usable_kiwoom_keys();
        let built = match query {
            MarketQuery::Bars { .. } => unreachable!(),
            MarketQuery::Trades { symbol, venue, limit, pages, min_amount } => {
                TradesJob::start(&symbol, venue, limit, pages, min_amount).map(|(job, spec)| (JobState::Trades(Box::new(job)), JobStep::Call(spec)))
            }
            MarketQuery::OrderBook { symbol, venue } => OrderBookJob::start(&symbol, venue).map(|(job, spec)| (JobState::OrderBook(job), JobStep::Call(spec))),
            MarketQuery::DaySummary { symbol, venue } => DaySummaryJob::start(&symbol, venue).map(|(job, spec)| (JobState::DaySummary(job), JobStep::Call(spec))),
            MarketQuery::KrxClose { symbol } => KrxCloseJob::start(now_ms, &symbol).map(|(job, spec)| (JobState::KrxClose(job), JobStep::Call(spec))),
            MarketQuery::Fundamentals { symbol } => FundamentalsJob::start(&symbol).map(|(job, spec)| (JobState::Fundamentals(job), JobStep::Call(spec))),
            MarketQuery::ProgramTrades { symbol, pages, cursor } => ProgramTradesJob::start(now_ms, &symbol, pages, cursor.as_deref()).map(|(job, spec)| (JobState::ProgramTrades(Box::new(job)), JobStep::Call(spec))),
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
            MarketQuery::NewsList { date, symbol, cursor } => {
                NewsListJob::start(&date, symbol.as_deref(), cursor.as_deref()).map(|(job, spec)| (JobState::NewsList(job), JobStep::Call(spec)))
            }
            MarketQuery::NewsArticle { date, seq, press_code, category_code } => {
                NewsArticleJob::start(&date, &seq, &press_code, &category_code).map(|(job, spec)| (JobState::NewsArticle(job), JobStep::Call(spec)))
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
                let job = MarketJob { request, seq, last_key: None, last_spec: None, resends: 0, cancelled: false, state };
                self.dispatch_market_job(now_ms, job, spec, out);
            }
        }
    }

    fn start_bars_query(&mut self, now_ms: i64, request: u64, parsed: ParsedBarsRequest, out: &mut Vec<Output>) {
        let usable = self.usable_kiwoom_keys();
        if usable.is_empty() {
            return emit_market_result(request, Err(MarketQueryError::NotConnected), out);
        }
        let (bars_job, step) = match BarsJob::start(now_ms, parsed, &usable, &mut self.market_rest.bars_cache) {
            Ok(pair) => pair,
            Err(reason) => return emit_market_result(request, Err(reason), out),
        };
        match step {
            JobStep::Done(result) => emit_market_result(request, result, out),
            JobStep::Call(spec) => {
                let key = bars_job.key();
                self.market_rest.active_bars.insert(key, request);
                let seq = self.market_rest.fresh_seq();
                let job = MarketJob { request, seq, last_key: None, last_spec: None, resends: 0, cancelled: false, state: JobState::Bars(Box::new(bars_job)) };
                self.dispatch_market_job(now_ms, job, spec, out);
            }
        }
    }

    fn finish_market_job(&mut self, now_ms: i64, job: MarketJob, result: Result<String, MarketQueryError>, out: &mut Vec<Output>) {
        if !job.cancelled {
            emit_market_result(job.request, result, out);
        }
        if let Some(key) = job.state.bars_key() {
            self.release_bars_owner(now_ms, key, job.request, out);
        }
    }

    fn release_bars_owner(&mut self, now_ms: i64, key: SeriesKey, request: u64, out: &mut Vec<Output>) {
        if self.market_rest.active_bars.get(&key) != Some(&request) {
            return;
        }
        self.market_rest.active_bars.remove(&key);
        self.pump_waiting_bars(now_ms, key, out);
    }

    fn pump_waiting_bars(&mut self, now_ms: i64, key: SeriesKey, out: &mut Vec<Output>) {
        while !self.market_rest.active_bars.contains_key(&key) {
            let Some(waiting) = self.market_rest.pop_waiting_bars(key) else {
                return;
            };
            self.start_bars_query(now_ms, waiting.request, waiting.parsed, out);
        }
    }

    pub(super) fn cancel_market_query(&mut self, now_ms: i64, request: u64, out: &mut Vec<Output>) {
        if self.market_rest.cancel_waiting_bars(request) {
            emit_market_result(request, Err(MarketQueryError::Cancelled), out);
            return;
        }
        if let Some(pos) = self.market_rest.queued.iter().position(|item| item.job.request == request) {
            let item = self.market_rest.queued.remove(pos);
            self.finish_market_job(now_ms, item.job, Err(MarketQueryError::Cancelled), out);
            return;
        }
        let mut released_bars = None;
        for pending in self.pending.values_mut() {
            if let Pending::Market(job) = pending
                && job.request == request
                && !job.cancelled
            {
                job.cancelled = true;
                released_bars = job.state.bars_key();
                emit_market_result(request, Err(MarketQueryError::Cancelled), out);
                break;
            }
        }
        if let Some(key) = released_bars {
            self.release_bars_owner(now_ms, key, request, out);
        }
    }

    fn dispatch_market_job(&mut self, now_ms: i64, mut job: MarketJob, spec: MarketHttpSpec, out: &mut Vec<Output>) {
        let usable = self.usable_kiwoom_keys();
        let chosen = match spec.pin_key {
            Some(pinned) => {
                if !usable.contains(&pinned) {
                    return self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out);
                }
                match self.keys.get_mut(&pinned).map(|entry| entry.windows.try_send(spec.api.as_str(), spec.priority, now_ms)) {
                    Some(Ok(())) => Some(pinned),
                    Some(Err(wake_at)) => {
                        self.market_rest.queued.push(QueuedMarketJob { wake_at, priority: spec.priority, seq: job.seq, spec, job });
                        return;
                    }
                    None => return self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out),
                }
            }
            None => {
                if usable.is_empty() {
                    return self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out);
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
            return self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out);
        };
        let Some(token) = self.authed_token(key_id) else {
            return self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out);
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
                Some(pinned) => self.keys.get(&pinned).map(|entry| entry.windows.ready_at(item.spec.api.as_str(), item.spec.priority, now_ms).unwrap_or(now_ms)),
                None => usable
                    .iter()
                    .filter_map(|id| self.keys.get(id).map(|entry| entry.windows.ready_at(item.spec.api.as_str(), item.spec.priority, now_ms).unwrap_or(now_ms)))
                    .min(),
            };
            if let Some(wake_at) = next {
                item.wake_at = wake_at;
            }
        }
    }

    pub(super) fn drain_market_queues(&mut self, now_ms: i64, scope: Drain, out: &mut Vec<Output>) {
        let usable_left = !self.usable_kiwoom_keys().is_empty();
        let covers = |id: KeyId| match scope {
            Drain::Key(key) => id == key,
            Drain::IpScoped => self.states.ip_scoped(id),
        };
        let (dropped, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.market_rest.queued)
            .into_iter()
            .partition(|item| item.spec.pin_key.is_some_and(&covers) || (item.spec.pin_key.is_none() && !usable_left));
        self.market_rest.queued = kept;
        let mut released_bars = Vec::new();
        for item in dropped {
            if !item.job.cancelled {
                emit_market_result(item.job.request, Err(MarketQueryError::NotConnected), out);
            }
            if let Some(key) = item.job.state.bars_key() {
                released_bars.push((key, item.job.request));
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
            if let Some(Pending::Market(job)) = self.pending.remove(&call_id) {
                if !job.cancelled {
                    emit_market_result(job.request, Err(MarketQueryError::NotConnected), out);
                }
                if let Some(key) = job.state.bars_key() {
                    released_bars.push((key, job.request));
                }
            }
        }
        if !usable_left {
            for (key, request) in released_bars {
                if self.market_rest.active_bars.get(&key) == Some(&request) {
                    self.market_rest.active_bars.remove(&key);
                }
            }
            for waiting in self.market_rest.drain_all_waiting_bars() {
                emit_market_result(waiting.request, Err(MarketQueryError::NotConnected), out);
            }
        } else {
            for (key, request) in released_bars {
                self.release_bars_owner(now_ms, key, request, out);
            }
        }
    }

    pub(super) fn market_reply(&mut self, now_ms: i64, mut job: MarketJob, result: HttpResult, out: &mut Vec<Output>) {
        let Some(key_id) = job.last_key else {
            return self.finish_market_job(now_ms, job, Err(MarketQueryError::BrokerUnavailable), out);
        };
        let Some(spec) = job.last_spec.clone() else {
            return self.finish_market_job(now_ms, job, Err(MarketQueryError::BrokerUnavailable), out);
        };
        let (status, body, next_key, continues_without_key) = match result {
            HttpResult::Failed { .. } => {
                if job.cancelled {
                    return;
                }
                let res = match &mut job.state {
                    JobState::ProgramTrades(prog) => prog.on_day_error(MarketQueryError::BrokerUnavailable),
                    _ => Err(MarketQueryError::BrokerUnavailable),
                };
                self.finish_market_job(now_ms, job, res, out);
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
                    if self.market_rest.queued.iter().any(|item| item.wake_at <= now_ms) {
                        self.drain_market_queue(now_ms, out);
                    }
                    if job.cancelled {
                        return;
                    }
                    if job.resends < MARKET_RATE_LIMIT_RESENDS {
                        job.resends += 1;
                        self.dispatch_market_job(now_ms, job, spec, out);
                    } else {
                        self.finish_market_job(now_ms, job, Err(MarketQueryError::RateLimited), out);
                    }
                }
                category => match Rejection::kiwoom_call(&failure) {
                    Some(rejection) => {
                        self.reject(now_ms, key_id, rejection, out);
                        self.finish_market_job(now_ms, job, Err(MarketQueryError::NotConnected), out);
                    }
                    None => {
                        if job.cancelled {
                            return;
                        }
                        match job.state.on_kiwoom_error(now_ms, category, &mut self.market_rest.bars_cache) {
                            JobStep::Done(res) => self.finish_market_job(now_ms, job, res, out),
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
                    JobStep::Done(result) => self.finish_market_job(now_ms, job, result, out),
                    JobStep::Call(next_spec) => self.dispatch_market_job(now_ms, job, next_spec, out),
                }
            }
        }
    }
}
