mod credit_sell;
mod diagnose;
mod history;
mod key;
mod lifecycle;
mod market_rest;
mod orders;
mod origin;
mod reads;
mod reconcile;
mod toss;
mod view;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

use broker_core::ledger::OrderBook;
use broker_core::seats::{BlockReason, BookVenue, KeyId, SeatPlan, SeatPool, TossSeatPool, VenueBook};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::{BrokerAccountRef, IdempotencyKey, same_account_digits};
use contract::secret::SecretText;
use domain::{Symbol, Venue};
use kiwoom_core::api_id::ApiId;
use kiwoom_core::error::judge;
use serde::{Deserialize, Serialize};

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::Command;
use crate::event::{EngineEvent, PoolView, RestOutcome, RestRefusal};
use crate::input::Input;
use crate::market::Market;

use self::key::{AccountPhase, Entry, KeyPhase, PhaseTarget, SocketPhase, TokenRefresh};
use self::lifecycle::{KeyStates, Rejection};
use self::market_rest::{MarketJob, MarketRest};
use self::orders::Outbound;
use self::reads::Read;
use self::reconcile::IdempotentRetry;
use self::view::pool_view;

pub const RETRY_MS: i64 = 5_000;
pub const REFUSED_SYMBOL_RETRY_MS: i64 = 60_000;
pub const TOKEN_REFRESH_MARGIN_MS: i64 = 300_000;
pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;

struct WantedSymbols {
    symbols: Vec<SymbolCode>,
    held: Vec<SymbolCode>,
    book_symbols: Vec<SymbolCode>,
    windows: Option<usize>,
    venue_books: Vec<VenueBook>,
}
pub const MAX_READ_PAGES: usize = 20;
pub const MAX_UNSENT_MEMORY: usize = 1_024;
pub const ORIGIN_REUSE_MS: i64 = 5_000;

enum Pending {
    Rest { request: u64, key: KeyId, api: ApiId },
    Token(KeyId),
    Approval(KeyId),
    Order(Outbound),
    IdempotentRetry(IdempotentRetry),
    Read(Box<Read>),
    Market(Box<MarketJob>),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilities {
    #[serde(default)]
    pub kis: bool,
    #[serde(default)]
    pub toss: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub retry_ms: i64,
    pub retry_token: bool,
    pub learn_account: bool,
    pub capabilities: HostCapabilities,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy { retry_ms: RETRY_MS, retry_token: true, learn_account: true, capabilities: HostCapabilities::default() }
    }
}

pub struct Engine {
    retry_ms: i64,
    retry_token: bool,
    learn_account: bool,
    states: KeyStates,
    toss_seats: TossSeatPool,
    toss_seat_owner: Option<KeyId>,
    last_want_symbols: Vec<SymbolCode>,
    last_want_held: Vec<SymbolCode>,
    last_want_books: HashSet<SymbolCode>,
    direct_venue_books: HashMap<(Symbol, Venue), KeyId>,
    vi_wanted: bool,
    keys: BTreeMap<KeyId, Entry>,
    book: OrderBook<(), ()>,
    pending: HashMap<u64, Pending>,
    queued: Vec<(i64, Outbound)>,
    queued_reads: Vec<(i64, Read)>,
    market_rest: MarketRest,
    waiters: HashMap<IdempotencyKey, u32>,
    unsent: VecDeque<IdempotencyKey>,
    unmarked: HashSet<IdempotencyKey>,
    confirm_high_values: HashMap<IdempotencyKey, bool>,
    next_id: u64,
    shown_pool: PoolView,
    shown_overflow: Vec<SymbolCode>,
    ignored_non_place_revivals: u64,
}

impl Engine {
    pub fn new(now_ms: i64) -> Engine {
        Engine::with_policy(now_ms, Policy::default())
    }

    pub fn with_policy(now_ms: i64, policy: Policy) -> Engine {
        Engine {
            retry_ms: policy.retry_ms.max(1),
            retry_token: policy.retry_token,
            learn_account: policy.learn_account,
            states: KeyStates::new(policy.capabilities),
            toss_seats: TossSeatPool::new(),
            toss_seat_owner: None,
            last_want_symbols: Vec::new(),
            last_want_held: Vec::new(),
            last_want_books: HashSet::new(),
            direct_venue_books: HashMap::new(),
            vi_wanted: false,
            keys: BTreeMap::new(),
            book: OrderBook::new(now_ms),
            pending: HashMap::new(),
            queued: Vec::new(),
            queued_reads: Vec::new(),
            market_rest: MarketRest::default(),
            waiters: HashMap::new(),
            unsent: VecDeque::new(),
            unmarked: HashSet::new(),
            confirm_high_values: HashMap::new(),
            next_id: 1,
            shown_pool: PoolView::Running,
            shown_overflow: Vec::new(),
            ignored_non_place_revivals: 0,
        }
    }

    pub fn capabilities(&self) -> HostCapabilities {
        self.states.capabilities()
    }

    pub fn ignored_non_place_revivals(&self) -> u64 {
        self.ignored_non_place_revivals
    }

    pub fn pending_token_key(&self, call_id: u64) -> Option<KeyId> {
        match self.pending.get(&call_id) {
            Some(Pending::Token(key)) => Some(*key),
            _ => None,
        }
    }

    pub fn pool(&self) -> &SeatPool {
        self.states.pool()
    }

    pub fn next_wake_ms(&self) -> Option<i64> {
        let keys = self.keys.values().filter_map(Entry::next_wake_ms);
        let queued = self.queued.iter().map(|(at_ms, _)| *at_ms);
        let queued_reads = self.queued_reads.iter().map(|(at_ms, _)| *at_ms);
        keys.chain(queued)
            .chain(queued_reads)
            .chain(self.market_rest.next_wake_ms())
            .chain(self.book.next_due_ms())
            .chain(self.states.pool().next_readmit_ms())
            .chain(self.states.pool().next_venue_grace_ms())
            .min()
    }

    pub fn step(&mut self, now_ms: i64, input: Input) -> Vec<Output> {
        let mut out = self.begin_step(now_ms);
        match input {
            Input::Command(command) => self.command(now_ms, command, &mut out),
            Input::Http { id, result } => self.http(now_ms, id, result, &mut out),
            Input::WsOpened { key } => self.ws_opened(now_ms, key, &mut out),
            Input::WsFrame { key, text } => return self.step_frame(now_ms, key, &text),
            Input::WsClosed { key } => self.ws_closed(now_ms, key, &mut out),
            Input::Tick => self.tick(now_ms, &mut out),
        }
        self.finish_step(now_ms, out)
    }

    pub fn step_frame(&mut self, now_ms: i64, key: BrokerKeyFingerprint, text: &str) -> Vec<Output> {
        let mut out = self.begin_step(now_ms);
        self.ws_frame(now_ms, key, text, &mut out);
        self.finish_step(now_ms, out)
    }

    fn begin_step(&mut self, now_ms: i64) -> Vec<Output> {
        self.book.touch(now_ms);
        Vec::new()
    }

    fn finish_step(&mut self, now_ms: i64, mut out: Vec<Output>) -> Vec<Output> {
        self.sync_vi(now_ms, &mut out);
        self.show_keys(&mut out);
        out
    }

    fn sync_vi(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let holder = self.vi_wanted.then(|| self.keys.iter().find(|(id, entry)| entry.key.broker == Broker::Kiwoom && entry.socket_is_live() && self.usable(**id)).map(|(id, _)| *id)).flatten();
        for (&id, entry) in &mut self.keys {
            if entry.key.broker != Broker::Kiwoom {
                continue;
            }
            if entry.market.set_vi(holder == Some(id))
                && entry.socket_is_live()
                && let Some(text) = entry.market.next_message(now_ms)
            {
                out.push(Output::WsSend { key: id, text: SecretText::new(text) });
            }
        }
    }

    fn command(&mut self, now_ms: i64, command: Command, out: &mut Vec<Output>) {
        match command {
            Command::SetHostCapabilities { kis, toss } => self.set_host_capabilities(now_ms, kis, toss, out),
            Command::AddKey { id, key } => self.add_key(now_ms, id, key, out),
            Command::RemoveKey { id } => self.remove_key(now_ms, id, out),
            Command::SetKeyDisabled { id, disabled } => self.set_key_disabled(now_ms, id, disabled, out),
            Command::KeyInUseElsewhere { id } => self.block(now_ms, id, BlockReason::InUseElsewhere, out),
            Command::TokenRejected { id } => self.block(now_ms, id, BlockReason::TokenRejected, out),
            Command::IpRejected { id } => self.reject_ip(now_ms, id, out),
            Command::RetryKey { id } => self.retry_key(now_ms, id, out),
            Command::WantSymbols { symbols, held, book_symbols, windows, venue_books } => {
                self.want_symbols(now_ms, WantedSymbols { symbols, held, book_symbols, windows, venue_books }, out)
            }
            Command::WantVi { wanted } => self.vi_wanted = wanted,
            Command::CallRest { request, key, api_id, body, continue_key } => self.call_rest(request, key, &api_id, body, continue_key, out),
            Command::Reconnect => self.reconnect(now_ms, out),
            Command::PlaceOrder { key, command, confirm_high_value } => self.place_order(now_ms, key, command, confirm_high_value, out),
            Command::WithdrawOrder { key } => self.withdraw_order(key, out),
            Command::ResolveOrder { key, order_no } => self.resolve_by_user(key, order_no, out),
            Command::ReviveOrders { orders, claimed } => self.revive(now_ms, orders, claimed, out),
            Command::SyncOrders { orders, claimed, announce } => self.sync_orders(now_ms, orders, claimed, announce, out),
            Command::QueryAccount { request, target, query } => self.query_account(now_ms, request, target, query, out),
            Command::QueryMarket { request, query } => self.query_market(now_ms, request, query, out),
            Command::CancelMarketQuery { request } => self.cancel_market_query(now_ms, request, out),
        }
    }

    fn want_symbols(&mut self, now_ms: i64, wanted: WantedSymbols, out: &mut Vec<Output>) {
        let WantedSymbols { symbols, held, book_symbols, windows, venue_books } = wanted;
        let mut valid = Vec::with_capacity(symbols.len());
        let mut invalid = Vec::new();
        let mut seen_valid = BTreeSet::new();
        let mut seen_invalid = BTreeSet::new();
        let mut valid_windows = 0usize;
        let raw_limit = windows.unwrap_or(usize::MAX);
        for (index, code) in symbols.into_iter().enumerate() {
            match Market::parse_symbol(&code) {
                Some(symbol) => {
                    if seen_valid.insert(symbol) {
                        if index < raw_limit {
                            valid_windows += 1;
                        }
                        valid.push(code);
                    }
                }
                None => {
                    if seen_invalid.insert(code.clone()) {
                        invalid.push(code);
                    }
                }
            }
        }
        if !invalid.is_empty() {
            out.push(Output::Event(EngineEvent::InvalidSymbols { symbols: invalid }));
        }
        let held: Vec<SymbolCode> = held.into_iter().filter(|code| Market::parse_symbol(code).is_some_and(|symbol| seen_valid.insert(symbol))).collect();
        let valid_venue_books: Vec<VenueBook> = venue_books.into_iter().filter(|book| matches!(Market::parse_symbol(&book.symbol), Some(Symbol::Stock(_)))).collect();
        let adjusted_windows = windows.map(|_| valid_windows);
        self.last_want_symbols = valid.clone();
        self.last_want_held = held.clone();
        self.last_want_books = book_symbols.into_iter().collect();
        let plan = self.states.want(valid, held, adjusted_windows, valid_venue_books, now_ms);
        self.reconcile_seats(now_ms, Some(plan), out);
    }

    pub(super) fn apply_plan(&mut self, now_ms: i64, plan: SeatPlan, out: &mut Vec<Output>) {
        self.reconcile_seats(now_ms, Some(plan), out);
    }

    fn clear_toss_seats(&mut self, prev: KeyId, release: &mut Vec<(SymbolCode, KeyId)>, toss_touched: &mut BTreeSet<KeyId>) {
        let cleared = self.toss_seats.clear();
        release.extend(cleared.release_seated.into_iter().map(|symbol| (symbol, prev)));
        if let Some(entry) = self.keys.get_mut(&prev) {
            entry.toss_ws.set_targets(entry.toss_account_seq, Vec::new(), Vec::new());
        }
        toss_touched.insert(prev);
    }

    pub(super) fn reconcile_seats(&mut self, now_ms: i64, kiwoom_plan: Option<SeatPlan>, out: &mut Vec<Output>) {
        let mut kiwoom_touched = BTreeSet::new();
        let (mut subscribe, mut release, kiwoom_overflow, status) = match kiwoom_plan {
            Some(plan) => {
                for (symbol, id) in &plan.release {
                    if let Some(entry) = self.keys.get_mut(id) {
                        entry.market.unwant(symbol);
                    }
                    kiwoom_touched.insert(*id);
                }
                for (book, id) in &plan.release_venue {
                    if let Some(entry) = self.keys.get_mut(id) {
                        entry.market.unwant_venue_book(&book.symbol, book.venue);
                    }
                    if let Some(symbol) = Market::parse_symbol(&book.symbol) {
                        let venue = match book.venue {
                            BookVenue::Krx => Venue::Krx,
                            BookVenue::Nxt => Venue::Nxt,
                        };
                        if self.direct_venue_books.get(&(symbol, venue)) == Some(id) {
                            self.direct_venue_books.remove(&(symbol, venue));
                        }
                    }
                    kiwoom_touched.insert(*id);
                }
                for (symbol, id) in &plan.subscribe {
                    if let Some(entry) = self.keys.get_mut(id) {
                        entry.market.want(symbol);
                    }
                    kiwoom_touched.insert(*id);
                }
                for (book, id) in &plan.subscribe_venue {
                    if let Some(entry) = self.keys.get_mut(id) {
                        entry.market.want_venue_book(&book.symbol, book.venue);
                    }
                    kiwoom_touched.insert(*id);
                }
                (plan.subscribe, plan.release, plan.overflow, plan.status)
            }
            None => (Vec::new(), Vec::new(), self.states.pool().overflow().to_vec(), self.states.pool().status()),
        };
        let mut toss_touched = BTreeSet::new();
        let overflow = if self.states.has_active_kiwoom_key() {
            if let Some(prev) = self.toss_seat_owner.take() {
                self.clear_toss_seats(prev, &mut release, &mut toss_touched);
            }
            kiwoom_overflow
        } else if let Some(owner) = self.states.first_usable_toss_key() {
            if let Some(prev) = self.toss_seat_owner.filter(|&prev| prev != owner) {
                self.clear_toss_seats(prev, &mut release, &mut toss_touched);
            }
            let delta = self.toss_seats.update(&self.last_want_symbols, &self.last_want_held, &self.last_want_books);
            self.toss_seat_owner = Some(owner);
            subscribe.extend(delta.subscribe_seated.into_iter().map(|symbol| (symbol, owner)));
            release.extend(delta.release_seated.into_iter().map(|symbol| (symbol, owner)));
            if let Some(entry) = self.keys.get_mut(&owner) {
                entry.toss_ws.set_targets(entry.toss_account_seq, delta.allocation.trade, delta.allocation.orderbook);
            }
            toss_touched.insert(owner);
            delta.allocation.overflow
        } else {
            if let Some(prev) = self.toss_seat_owner.take() {
                self.clear_toss_seats(prev, &mut release, &mut toss_touched);
            }
            kiwoom_overflow
        };
        let view = pool_view(status);
        let changed = !subscribe.is_empty() || !release.is_empty() || view != self.shown_pool || overflow != self.shown_overflow;
        if view != self.shown_pool && matches!(view, PoolView::IpRegistrationNeeded { .. }) {
            self.halt(now_ms, out);
        }
        if changed {
            out.push(Output::Event(EngineEvent::Seats { subscribe, release, overflow: overflow.clone(), pool: view }));
        }
        self.shown_pool = view;
        self.shown_overflow = overflow;
        for id in kiwoom_touched {
            self.pump_market(now_ms, id, out);
        }
        for id in toss_touched {
            self.pump_toss_ws(now_ms, id, out);
        }
    }

    pub(super) fn pump_market(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if entry.key.broker != Broker::Kiwoom || !entry.socket_is_live() {
            return;
        }
        if let Some(text) = entry.market.next_message(now_ms) {
            out.push(Output::WsSend { key: id, text: SecretText::new(text) });
        }
    }

    pub(super) fn pump_toss_ws(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if entry.key.broker != Broker::Toss || !entry.socket_is_live() {
            return;
        }
        if let Some(text) = entry.toss_ws.flush(now_ms) {
            out.push(Output::WsSend { key: id, text: SecretText::new(text) });
        }
    }

    fn fresh_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn http(&mut self, now_ms: i64, id: u64, result: HttpResult, out: &mut Vec<Output>) {
        match self.pending.remove(&id) {
            Some(Pending::Rest { request, key, api }) => self.rest_reply(now_ms, request, key, api, result, out),
            Some(Pending::Token(key)) => self.token_reply(now_ms, key, id, result, out),
            Some(Pending::Approval(key)) => self.approval_reply(now_ms, key, id, result, out),
            Some(Pending::Order(sent)) => self.order_reply(now_ms, sent, result, out),
            Some(Pending::IdempotentRetry(retry)) => self.idempotent_retry_reply(now_ms, retry, result, out),
            Some(Pending::Read(read)) => self.read_reply(now_ms, *read, result, out),
            Some(Pending::Market(job)) => self.market_reply(now_ms, *job, result, out),
            None => {}
        }
    }

    fn call_rest(&mut self, request: u64, id: KeyId, api_id: &str, body: String, continue_key: Option<String>, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, reason: RestRefusal| out.push(Output::Event(EngineEvent::RestResult { request, outcome: RestOutcome::Refused { reason } }));
        let Some(api) = ApiId::from_wire(api_id).filter(|api| *api != ApiId::Au10001) else { return refuse(out, RestRefusal::UnknownApi) };
        if self.keys.get(&id).is_none_or(|entry| entry.key.broker != Broker::Kiwoom) {
            return refuse(out, RestRefusal::NotConnected);
        }
        let Some(token) = self.authed_token(id) else {
            return refuse(out, RestRefusal::NotConnected);
        };
        let call_id = self.fresh_id();
        out.push(Output::Http(HttpCall::kiwoom(call_id, api.path().to_owned(), api.as_str().to_owned(), Some(token), SecretText::new(body), continue_key, None)));
        self.pending.insert(call_id, Pending::Rest { request, key: id, api });
    }

    fn rest_reply(&mut self, now_ms: i64, request: u64, id: KeyId, api: ApiId, result: HttpResult, out: &mut Vec<Output>) {
        let outcome = match result {
            HttpResult::Failed { timed_out, .. } => RestOutcome::Unreached { timed_out },
            HttpResult::Answered { status, body, next_key, .. } => {
                if let Err(failure) = judge(api, status, &body)
                    && let Some(rejection) = Rejection::kiwoom_call(&failure)
                {
                    self.reject(now_ms, id, rejection, out);
                }
                RestOutcome::Answered { status, body, next_key }
            }
        };
        out.push(Output::Event(EngineEvent::RestResult { request, outcome }));
    }

    fn tick(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        self.book.expire_unresolved(now_ms);
        let held: HashSet<IdempotencyKey> = self.book.unresolved_keys().cloned().collect();
        self.unmarked.retain(|key| held.contains(key));
        self.confirm_high_values.retain(|key, _| self.book.in_flight(key) || held.contains(key));
        for entry in self.keys.values_mut() {
            entry.windows.forget_idle(now_ms);
            entry.toss_ws.forget_idle(now_ms);
        }
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.tick_key(now_ms, id, out);
        }
        if let Some(readmitted) = self.states.readmit(now_ms) {
            self.reconcile_seats(now_ms, Some(readmitted), out);
        }
        if let Some(expired) = self.states.expire_venue_grace(now_ms) {
            self.reconcile_seats(now_ms, Some(expired), out);
        }
        for entry in self.book.due(now_ms) {
            self.start_probe(now_ms, entry, out);
        }
        let waiting = std::mem::take(&mut self.queued);
        for (at_ms, sent) in waiting {
            if at_ms <= now_ms {
                self.send_order(now_ms, sent, out);
            } else {
                self.queued.push((at_ms, sent));
            }
        }
        for (at_ms, read) in std::mem::take(&mut self.queued_reads) {
            if at_ms <= now_ms {
                self.send_read(now_ms, read, out);
            } else {
                self.queued_reads.push((at_ms, read));
            }
        }
        self.drain_market_queue(now_ms, out);
    }

    fn tick_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let (backoff_due, socket_timed_out, socket_reopen, refresh_due, account_due) = {
            let Some(entry) = self.keys.get(&id) else { return };
            match &entry.phase {
                KeyPhase::Parked(_) | KeyPhase::Issuing { .. } => (false, false, false, false, false),
                KeyPhase::Backoff { until } => (*until <= now_ms, false, false, false, false),
                KeyPhase::Authed { refresh, socket, account, .. } => (
                    false,
                    *socket == SocketPhase::Live && entry.socket_timed_out(now_ms),
                    matches!(socket, SocketPhase::Backoff { until } if *until <= now_ms),
                    matches!(refresh, TokenRefresh::Scheduled { at_ms, .. } if *at_ms <= now_ms),
                    matches!(account, AccountPhase::Backoff { until } if *until <= now_ms),
                ),
            }
        };
        if backoff_due {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
            return;
        }
        if socket_timed_out {
            self.close_authed_socket(now_ms, id, out);
        } else if socket_reopen {
            self.reopen_socket(id, out);
        } else {
            self.pump_market(now_ms, id, out);
            self.pump_toss_ws(now_ms, id, out);
        }
        if refresh_due {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
        if account_due {
            self.ask_account(now_ms, id, out);
        }
    }

    fn authed_token(&self, id: KeyId) -> Option<SecretText> {
        if !self.usable(id) {
            return None;
        }
        match self.keys.get(&id).map(|entry| &entry.phase) {
            Some(KeyPhase::Authed { token, .. }) => Some(token.clone()),
            _ => None,
        }
    }

    pub(super) fn authed_credentials(&self, id: KeyId) -> Option<(SecretText, SecretText, SecretText)> {
        let token = self.authed_token(id)?;
        let entry = self.keys.get(&id)?;
        Some((entry.key.app_key.clone(), entry.key.app_secret.clone(), token))
    }

    pub(super) fn account_known(&self, target: &BrokerAccountRef) -> bool {
        self.keys.values().any(|entry| entry.key.broker == target.broker && entry.key.account_no.as_ref().is_some_and(|no| same_account_digits(no.as_str(), target.broker_account.as_str())))
    }

    fn owner_for(&self, target: &BrokerAccountRef) -> Option<KeyId> {
        self.keys
            .iter()
            .find(|(id, entry)| {
                entry.key.broker == target.broker
                    && (entry.key.broker != Broker::Toss || entry.toss_account_seq.is_some())
                    && entry.key.account_no.as_ref().is_some_and(|no| same_account_digits(no.as_str(), target.broker_account.as_str()))
                    && matches!(entry.phase, KeyPhase::Authed { .. })
                    && self.usable(**id)
            })
            .map(|(id, _)| *id)
    }
}

