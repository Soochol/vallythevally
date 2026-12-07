mod key;
mod orders;
mod reads;
mod reconcile;
mod view;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

use broker_core::ledger::OrderBook;
use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus, SeatPlan, SeatPool};
use contract::Broker;
use contract::SymbolCode;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey};
use contract::secret::SecretText;
use kiwoom_core::api_id::ApiId;
use kiwoom_core::error::{Category, CodeKey, judge};
use serde::{Deserialize, Serialize};

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::Command;
use crate::event::{EngineEvent, PoolView, RestOutcome, RestRefusal};
use crate::input::Input;
use crate::market::Market;

use self::key::{AccountPhase, Entry, KeyPhase, ParkReason, PhaseTarget, SocketPhase, TokenRefresh};
use self::orders::Outbound;
use self::reads::Read;
use self::view::pool_view;

pub const RETRY_MS: i64 = 5_000;
pub const TOKEN_REFRESH_MARGIN_MS: i64 = 300_000;
pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
pub const MAX_READ_PAGES: usize = 20;
pub const MAX_UNSENT_MEMORY: usize = 1_024;

enum Pending {
    Rest { request: u64, key: KeyId, api: ApiId },
    Token(KeyId),
    Approval(KeyId),
    Order(Outbound),
    Read(Box<Read>),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilities {
    #[serde(default)]
    pub kis: bool,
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
    capabilities: HostCapabilities,
    vi_wanted: bool,
    pool: SeatPool,
    keys: BTreeMap<KeyId, Entry>,
    pending_disabled: HashSet<KeyId>,
    book: OrderBook<(), ()>,
    pending: HashMap<u64, Pending>,
    queued: Vec<(i64, Outbound)>,
    queued_reads: Vec<(i64, Read)>,
    waiters: HashMap<IdempotencyKey, u32>,
    unsent: VecDeque<IdempotencyKey>,
    unmarked: HashSet<IdempotencyKey>,
    next_id: u64,
    switch_on: bool,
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
            capabilities: policy.capabilities,
            vi_wanted: false,
            pool: SeatPool::new(),
            keys: BTreeMap::new(),
            pending_disabled: HashSet::new(),
            book: OrderBook::new(now_ms),
            pending: HashMap::new(),
            queued: Vec::new(),
            queued_reads: Vec::new(),
            waiters: HashMap::new(),
            unsent: VecDeque::new(),
            unmarked: HashSet::new(),
            next_id: 1,
            switch_on: false,
            shown_pool: PoolView::Running,
            shown_overflow: Vec::new(),
            ignored_non_place_revivals: 0,
        }
    }

    pub fn capabilities(&self) -> HostCapabilities {
        self.capabilities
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

    pub fn order_switch(&self) -> bool {
        self.switch_on
    }

    pub fn pool(&self) -> &SeatPool {
        &self.pool
    }

    pub fn next_wake_ms(&self) -> Option<i64> {
        let keys = self.keys.values().filter_map(Entry::next_wake_ms);
        let queued = self.queued.iter().map(|(at_ms, _)| *at_ms);
        let queued_reads = self.queued_reads.iter().map(|(at_ms, _)| *at_ms);
        keys.chain(queued).chain(queued_reads).chain(self.book.next_due_ms()).min()
    }

    pub fn step(&mut self, now_ms: i64, input: Input) -> Vec<Output> {
        let mut out = Vec::new();
        self.book.touch(now_ms);
        match input {
            Input::Command(command) => self.command(now_ms, command, &mut out),
            Input::Http { id, result } => self.http(now_ms, id, result, &mut out),
            Input::WsOpened { key } => self.ws_opened(key, &mut out),
            Input::WsFrame { key, text } => self.ws_frame(now_ms, key, &text, &mut out),
            Input::WsClosed { key } => self.ws_closed(now_ms, key, &mut out),
            Input::Tick => self.tick(now_ms, &mut out),
        }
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
            Command::SetHostCapabilities { kis } => self.set_host_capabilities(now_ms, kis, out),
            Command::AddKey { id, key } => self.add_key(now_ms, id, key, out),
            Command::RemoveKey { id } => self.remove_key(now_ms, id, out),
            Command::SetKeyDisabled { id, disabled } => self.set_key_disabled(now_ms, id, disabled, out),
            Command::KeyInUseElsewhere { id } => self.block(now_ms, id, BlockReason::InUseElsewhere, out),
            Command::TokenRejected { id } if self.keys.contains_key(&id) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            Command::IpRejected { id } if self.keys.get(&id).is_some_and(|entry| entry.key.broker == Broker::Kiwoom) => self.reject_ip(now_ms, id, out),
            Command::TokenRejected { .. } | Command::IpRejected { .. } => {}
            Command::RetryKey { id } => self.retry_key(now_ms, id, out),
            Command::WantSymbols { symbols } => self.want_symbols(now_ms, symbols, out),
            Command::WantVi { wanted } => self.vi_wanted = wanted,
            Command::CallRest { request, key, api_id, body, continue_key } => self.call_rest(request, key, &api_id, body, continue_key, out),
            Command::Reconnect => self.reconnect(now_ms, out),
            Command::SetOrderSwitch { enabled, signed_at_ms } => {
                if self.book.switch_is_newer(signed_at_ms) && self.book.mark_switch(signed_at_ms) {
                    self.switch_on = enabled;
                }
                out.push(Output::Event(EngineEvent::OrderSwitch { enabled: self.switch_on }));
            }
            Command::PlaceOrder { key, command } => self.place_order(now_ms, key, command, out),
            Command::ResolveOrder { key, order_no } => self.resolve_by_user(key, order_no, out),
            Command::ReviveOrders { orders, claimed } => self.revive(now_ms, orders, claimed, out),
            Command::SyncOrders { orders, claimed, announce } => self.sync_orders(now_ms, orders, claimed, announce, out),
            Command::QueryAccount { request, target, query } => self.query_account(now_ms, request, target, query, out),
        }
    }

    fn want_symbols(&mut self, now_ms: i64, symbols: Vec<SymbolCode>, out: &mut Vec<Output>) {
        let mut valid = Vec::with_capacity(symbols.len());
        let mut invalid = Vec::new();
        let mut seen_valid = BTreeSet::new();
        let mut seen_invalid = BTreeSet::new();
        for code in symbols {
            match Market::parse_symbol(&code) {
                Some(symbol) => {
                    if seen_valid.insert(symbol) {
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
        let plan = self.pool.want(valid);
        self.apply_plan(now_ms, plan, out);
    }

    fn apply_plan(&mut self, now_ms: i64, plan: SeatPlan, out: &mut Vec<Output>) {
        for (symbol, id) in &plan.release {
            if let Some(entry) = self.keys.get_mut(id) {
                entry.market.unwant(symbol);
            }
        }
        for (symbol, id) in &plan.subscribe {
            if let Some(entry) = self.keys.get_mut(id) {
                entry.market.want(symbol);
            }
        }
        let touched: BTreeSet<KeyId> = plan.release.iter().chain(&plan.subscribe).map(|(_, id)| *id).collect();
        let view = pool_view(plan.status);
        let changed = !plan.is_quiet() || view != self.shown_pool || plan.overflow != self.shown_overflow;
        if view != self.shown_pool && matches!(view, PoolView::IpRegistrationNeeded { .. }) {
            self.halt(now_ms, out);
        }
        if changed {
            out.push(Output::Event(EngineEvent::Seats { subscribe: plan.subscribe, release: plan.release, overflow: plan.overflow.clone(), pool: view }));
        }
        self.shown_pool = view;
        self.shown_overflow = plan.overflow;
        for id in touched {
            self.pump_market(now_ms, id, out);
        }
    }

    fn pump_market(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if entry.key.broker != Broker::Kiwoom || !entry.socket_is_live() {
            return;
        }
        if let Some(text) = entry.market.next_message(now_ms) {
            out.push(Output::WsSend { key: id, text: SecretText::new(text) });
        }
    }

    pub(super) fn usable(&self, id: KeyId) -> bool {
        let Some(entry) = self.keys.get(&id) else { return false };
        match entry.key.broker {
            Broker::Kiwoom => self.pool.status() == PoolStatus::Running && self.pool.key_state(&id) == Some(KeyState::Active),
            Broker::Kis => self.capabilities.kis && entry.kis_state == KeyState::Active,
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
            Some(Pending::Read(read)) => self.read_reply(now_ms, *read, result, out),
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
            HttpResult::Answered { status, body, next_key } => {
                if let Err(failure) = judge(api, status, &body) {
                    match failure.category() {
                        Category::AuthBlocked if failure.detail() == Some(CodeKey::Rest(8050)) => self.reject_ip(now_ms, id, out),
                        Category::AuthBlocked => self.block(now_ms, id, BlockReason::TokenRejected, out),
                        Category::TokenInvalid => self.block(now_ms, id, BlockReason::TokenLost, out),
                        _ => {}
                    }
                }
                RestOutcome::Answered { status, body, next_key }
            }
        };
        out.push(Output::Event(EngineEvent::RestResult { request, outcome }));
    }

    fn tick(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        self.book.expire_unresolved(now_ms);
        let held: HashSet<&IdempotencyKey> = self.book.unresolved_keys().collect();
        self.unmarked.retain(|key| held.contains(key));
        for entry in self.keys.values_mut() {
            entry.windows.forget_idle(now_ms);
        }
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.tick_key(now_ms, id, out);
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
    }

    fn tick_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let (backoff_due, market_timed_out, socket_reopen, refresh_due, account_due) = {
            let Some(entry) = self.keys.get(&id) else { return };
            match &entry.phase {
                KeyPhase::Parked(_) | KeyPhase::Issuing { .. } => (false, false, false, false, false),
                KeyPhase::Backoff { until } => (*until <= now_ms, false, false, false, false),
                KeyPhase::Authed { refresh, socket, account, .. } => (
                    false,
                    entry.key.broker == Broker::Kiwoom && *socket == SocketPhase::Live && entry.market.timed_out(now_ms),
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
        if market_timed_out {
            self.close_authed_socket(now_ms, id, out);
        } else if socket_reopen {
            self.reopen_socket(id, out);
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
        self.keys.values().any(|entry| entry.key.broker == target.broker && entry.key.account_no.as_ref().is_some_and(|no| account_matches(no, &target.broker_account)))
    }

    fn owner_for(&self, target: &BrokerAccountRef) -> Option<KeyId> {
        self.keys
            .iter()
            .find(|(id, entry)| entry.key.broker == target.broker && entry.key.account_no.as_ref().is_some_and(|no| account_matches(no, &target.broker_account)) && matches!(entry.phase, KeyPhase::Authed { .. }) && self.usable(**id))
            .map(|(id, _)| *id)
    }

    fn park_reason_for(&self, id: KeyId) -> ParkReason {
        let Some(entry) = self.keys.get(&id) else { return ParkReason::Idle };
        if entry.key.broker == Broker::Kis && !self.capabilities.kis {
            return ParkReason::Unsupported;
        }
        let state = match entry.key.broker {
            Broker::Kiwoom => self.pool.key_state(&id),
            Broker::Kis => Some(entry.kis_state),
        };
        match state {
            Some(KeyState::Disabled) => ParkReason::Disabled,
            Some(KeyState::Blocked { reason: BlockReason::InUseElsewhere, .. }) => ParkReason::InUseElsewhere,
            Some(KeyState::Blocked { reason: BlockReason::TokenRejected, .. }) => ParkReason::TokenRejected,
            Some(KeyState::Blocked { reason: BlockReason::TokenLost, .. }) => ParkReason::TokenLost,
            _ if entry.key.broker == Broker::Kiwoom && self.pool.status() != PoolStatus::Running => ParkReason::IpRegistrationNeeded,
            _ => ParkReason::Idle,
        }
    }
}

pub(super) fn account_matches(left: &BrokerAccountNo, right: &BrokerAccountNo) -> bool {
    left.as_str().bytes().filter(|&b| b != b'-').eq(right.as_str().bytes().filter(|&b| b != b'-'))
}
