mod key;
mod orders;
mod reads;
mod reconcile;
mod view;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use broker_core::ledger::OrderBook;
use broker_core::limit::RateWindows;
use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus, SeatPlan, SeatPool};
use contract::SymbolCode;
use contract::gateway::{BrokerAccountRef, BrokerSessionState, IdempotencyKey};
use contract::secret::SecretText;
use kiwoom_core::api_id::ApiId;
use kiwoom_core::error::{Category, CodeKey, judge};

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::Command;
use crate::event::{EngineEvent, PoolView, RestOutcome, RestRefusal};
use crate::input::Input;

use self::key::{Entry, Socket, Token};
use self::orders::Outbound;
use self::reads::Read;
use self::view::pool_view;

pub const RETRY_MS: i64 = 5_000;
pub const TOKEN_REFRESH_MARGIN_MS: i64 = 300_000;
pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
pub const MAX_READ_PAGES: usize = 20;

enum Pending {
    Rest { request: u64, key: KeyId, api: ApiId },
    Token(KeyId),
    Order(Outbound),
    Read(Read),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub retry_ms: i64,
    pub retry_token: bool,
    pub learn_account: bool,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy { retry_ms: RETRY_MS, retry_token: true, learn_account: true }
    }
}

pub struct Engine {
    retry_ms: i64,
    retry_token: bool,
    learn_account: bool,
    vi_wanted: bool,
    pool: SeatPool,
    keys: BTreeMap<KeyId, Entry>,
    book: OrderBook<(), ()>,
    windows: RateWindows,
    pending: HashMap<u64, Pending>,
    queued: Vec<(i64, Outbound)>,
    queued_reads: Vec<(i64, Read)>,
    waiters: HashMap<IdempotencyKey, u32>,
    next_id: u64,
    switch_on: bool,
    shown_pool: PoolView,
    shown_overflow: Vec<SymbolCode>,
}

impl Engine {
    pub fn new(now_ms: i64) -> Engine {
        Engine::with_policy(now_ms, Policy::default())
    }

    pub fn with_policy(now_ms: i64, policy: Policy) -> Engine {
        Engine {
            retry_ms: policy.retry_ms,
            retry_token: policy.retry_token,
            learn_account: policy.learn_account,
            vi_wanted: false,
            pool: SeatPool::new(),
            keys: BTreeMap::new(),
            book: OrderBook::new(now_ms),
            windows: RateWindows::default(),
            pending: HashMap::new(),
            queued: Vec::new(),
            queued_reads: Vec::new(),
            waiters: HashMap::new(),
            next_id: 1,
            switch_on: false,
            shown_pool: PoolView::Running,
            shown_overflow: Vec::new(),
        }
    }

    pub fn order_switch(&self) -> bool {
        self.switch_on
    }

    pub fn pool(&self) -> &SeatPool {
        &self.pool
    }

    pub fn next_wake_ms(&self) -> Option<i64> {
        let retries = self.keys.values().filter_map(|entry| match entry.token {
            Token::Retry { at_ms } => Some(at_ms),
            Token::Ready { expires_ms: Some(expires), .. } if !entry.issuing => Some(expires - TOKEN_REFRESH_MARGIN_MS),
            _ => None,
        });
        let sockets = self.keys.values().filter_map(|entry| entry.socket_retry_at_ms);
        let controls = self.keys.values().filter_map(|entry| entry.market.deadline_ms());
        let accounts = self.keys.values().filter_map(|entry| entry.account_retry_at_ms);
        let queued = self.queued.iter().map(|(at_ms, _)| *at_ms);
        let queued_reads = self.queued_reads.iter().map(|(at_ms, _)| *at_ms);
        retries.chain(sockets).chain(controls).chain(accounts).chain(queued).chain(queued_reads).chain(self.book.next_due_ms()).min()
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
        let holder = self.keys.iter().find(|(id, entry)| entry.socket == Socket::Live && self.usable(**id)).map(|(id, _)| *id).filter(|_| self.vi_wanted);
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            let changed = self.keys.get_mut(&id).is_some_and(|entry| entry.market.set_vi(holder == Some(id)));
            if changed {
                self.pump_market(now_ms, id, out);
            }
        }
    }

    fn command(&mut self, now_ms: i64, command: Command, out: &mut Vec<Output>) {
        match command {
            Command::AddKey { id, key } => self.add_key(now_ms, id, key, out),
            Command::RemoveKey { id } => {
                self.close_socket(id, out);
                self.keys.remove(&id);
                let plan = self.pool.remove_key(id);
                self.apply_plan(now_ms, plan, out);
            }
            Command::SetKeyDisabled { id, disabled } => {
                let plan = self.pool.set_disabled(id, disabled);
                if disabled {
                    self.drop_session(id, out);
                } else {
                    self.issue_token(id, out);
                }
                self.apply_plan(now_ms, plan, out);
            }
            Command::KeyInUseElsewhere { id } => self.block(now_ms, id, BlockReason::InUseElsewhere, out),
            Command::TokenRejected { id } if self.keys.contains_key(&id) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            Command::IpRejected { id } if self.keys.contains_key(&id) => self.reject_ip(now_ms, id, out),
            Command::TokenRejected { .. } | Command::IpRejected { .. } => {}
            Command::RetryKey { id } => {
                let plan = self.pool.unblock_key(id);
                self.apply_plan(now_ms, plan, out);
                self.issue_token(id, out);
            }
            Command::WantSymbols { symbols } => {
                let plan = self.pool.want(symbols);
                self.apply_plan(now_ms, plan, out);
            }
            Command::WantVi { wanted } => self.vi_wanted = wanted,
            Command::CallRest { request, key, api_id, body, continue_key } => self.call_rest(request, key, &api_id, body, continue_key, out),
            Command::Reconnect => {
                let plan = self.pool.reconnect();
                self.apply_plan(now_ms, plan, out);
                let ids: Vec<KeyId> = self.keys.keys().copied().collect();
                for id in ids {
                    self.issue_token(id, out);
                }
            }
            Command::SetOrderSwitch { enabled, signed_at_ms } => {
                if self.book.switch_is_newer(signed_at_ms) && self.book.mark_switch(signed_at_ms) {
                    self.switch_on = enabled;
                }
                out.push(Output::Event(EngineEvent::OrderSwitch { enabled: self.switch_on }));
            }
            Command::PlaceOrder { key, command } => self.place_order(now_ms, key, command, out),
            Command::ResolveOrder { key, order_no } => self.resolve_by_user(key, order_no, out),
            Command::ReviveOrders { orders, claimed } => self.revive(now_ms, orders, claimed, out),
            Command::QueryAccount { request, target, query } => self.query_account(now_ms, request, target, query, out),
        }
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
        if entry.socket != Socket::Live {
            return;
        }
        if let Some(text) = entry.market.next_message(now_ms) {
            out.push(Output::WsSend { key: id, text: SecretText::new(text) });
        }
    }

    fn usable(&self, id: KeyId) -> bool {
        self.pool.status() == PoolStatus::Running && self.pool.key_state(&id) == Some(KeyState::Active)
    }

    fn fresh_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn http(&mut self, now_ms: i64, id: u64, result: HttpResult, out: &mut Vec<Output>) {
        match self.pending.remove(&id) {
            Some(Pending::Rest { request, key, api }) => self.rest_reply(now_ms, request, key, api, result, out),
            Some(Pending::Token(key)) => self.token_reply(now_ms, key, result, out),
            Some(Pending::Order(sent)) => self.order_reply(now_ms, sent, result, out),
            Some(Pending::Read(read)) => self.read_reply(now_ms, read, result, out),
            None => {}
        }
    }

    fn call_rest(&mut self, request: u64, id: KeyId, api_id: &str, body: String, continue_key: Option<String>, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, reason: RestRefusal| out.push(Output::Event(EngineEvent::RestResult { request, outcome: RestOutcome::Refused { reason } }));
        let Some(api) = ApiId::from_wire(api_id).filter(|api| *api != ApiId::Au10001) else { return refuse(out, RestRefusal::UnknownApi) };
        let token = match self.keys.get(&id).map(|entry| &entry.token) {
            Some(Token::Ready { value, .. }) if self.usable(id) => value.clone(),
            _ => return refuse(out, RestRefusal::NotConnected),
        };
        let call_id = self.fresh_id();
        out.push(Output::Http(HttpCall { id: call_id, path: api.path().to_owned(), api_id: api.as_str().to_owned(), token: Some(token), body: SecretText::new(body), continue_key }));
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
        self.windows.forget_idle(now_ms);
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            let Some(entry) = self.keys.get_mut(&id) else { continue };
            let due = match entry.token {
                Token::Retry { at_ms } => at_ms <= now_ms,
                Token::Ready { expires_ms: Some(expires), .. } => !entry.issuing && expires - TOKEN_REFRESH_MARGIN_MS <= now_ms,
                _ => false,
            };
            if entry.socket == Socket::Live && entry.market.timed_out(now_ms) {
                self.close_socket(id, out);
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.socket_retry_at_ms = Some(now_ms + self.retry_ms);
                }
                out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
                continue;
            }
            let reopen = entry.socket == Socket::Closed && entry.socket_retry_at_ms.is_some_and(|at_ms| at_ms <= now_ms) && matches!(entry.token, Token::Ready { .. });
            if reopen {
                entry.socket = Socket::Opening;
                entry.socket_retry_at_ms = None;
                out.push(Output::WsOpen { key: id });
            }
            if due {
                self.issue_token(id, out);
            }
            if self.keys.get(&id).is_some_and(|entry| entry.account_retry_at_ms.is_some_and(|at_ms| at_ms <= now_ms) && matches!(entry.token, Token::Ready { .. })) {
                self.ask_account(now_ms, id, out);
            }
        }
        for entry in self.book.due(now_ms) {
            self.start_probe(now_ms, entry, out);
        }
        for (at_ms, read) in std::mem::take(&mut self.queued_reads) {
            if at_ms <= now_ms {
                self.send_read(now_ms, read, out);
            } else {
                self.queued_reads.push((at_ms, read));
            }
        }
        let waiting = std::mem::take(&mut self.queued);
        for (at_ms, sent) in waiting {
            if at_ms <= now_ms {
                self.send_order(now_ms, sent, out);
            } else {
                self.queued.push((at_ms, sent));
            }
        }
    }

    fn owner_for(&self, target: &BrokerAccountRef) -> Option<KeyId> {
        self.keys.iter().find(|(id, entry)| entry.key.account_no.as_ref() == Some(&target.broker_account) && matches!(entry.token, Token::Ready { .. }) && self.usable(**id)).map(|(id, _)| *id)
    }
}

