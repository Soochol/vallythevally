use std::collections::{BTreeMap, BTreeSet, HashMap};

use broker_core::capability::reject_unsupported;
use broker_core::ledger::{OrderBook, OrderState, Unresolved};
use broker_core::limit::{Priority, RateWindows};
use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus, SeatPlan, SeatPool};
use contract::SymbolCode;
use contract::Broker;
use contract::envelope::BrokerKey;
use contract::gateway::{AccountUpdate, BrokerAccountRef, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo};
use contract::secret::SecretText;
use kiwoom_core::account::KiwoomOrderAck;
use kiwoom_core::api_id::{Endpoint, TradingApiId};
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, CodeKey, Failure, judge};
use kiwoom_core::order::place_request;
use domain::KstTime;
use contract::ingest::MarketData;
use kiwoom_core::realtime::{RealItem, to_market_data};
use kiwoom_core::wire::{AccountKind, TokenResponse, WsControl, account_reg_message, parse_kst_datetime};
use kiwoom_core::ws::{AccountFrame, WsFrame, login_message, parse_ws_frame};

use crate::call::{FailStage, HttpCall, HttpResult, Output};
use crate::command::Command;
use crate::event::{BlockView, EngineEvent, KeyView, PoolView};
use crate::input::Input;
use crate::market::Market;

pub const RETRY_MS: i64 = 5_000;
pub const TOKEN_REFRESH_MARGIN_MS: i64 = 300_000;
pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;

enum Token {
    Absent,
    Ready { value: SecretText, expires_ms: Option<i64> },
    Retry { at_ms: i64 },
    Rejected,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Socket {
    Closed,
    Opening,
    LoggingIn,
    Registering,
    Live,
}

struct Entry {
    key: BrokerKey,
    token: Token,
    issuing: bool,
    socket: Socket,
    socket_retry_at_ms: Option<i64>,
    shown: Option<KeyView>,
    market: Market,
}

struct Outbound {
    idempotency: IdempotencyKey,
    key: KeyId,
    api: TradingApiId,
    body: String,
    sent_at_ms: i64,
    resends: u8,
}

enum Pending {
    Token(KeyId),
    Order(Outbound),
}

pub struct Engine {
    pool: SeatPool,
    keys: BTreeMap<KeyId, Entry>,
    book: OrderBook<(), ()>,
    windows: RateWindows,
    pending: HashMap<u64, Pending>,
    queued: Vec<(i64, Outbound)>,
    waiters: HashMap<IdempotencyKey, u32>,
    next_id: u64,
    switch_on: bool,
    shown_pool: PoolView,
    shown_overflow: Vec<SymbolCode>,
}

fn error(code: GatewayErrorCode) -> GatewayError {
    GatewayError { code, retry_at_ms: None, manual_action_required: false }
}

fn failed(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: error(code) }
}

fn unknown_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, retry_at_ms: None, manual_action_required: true } }
}

fn as_duplicate(outcome: &GatewayOutcome) -> GatewayOutcome {
    match outcome {
        GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, .. } } => GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: true } },
        other => other.clone(),
    }
}

fn pool_view(status: PoolStatus) -> PoolView {
    match status {
        PoolStatus::Running => PoolView::Running,
        PoolStatus::IpRegistrationNeeded { since_ms } => PoolView::IpRegistrationNeeded { since_ms },
    }
}

fn block_view(reason: BlockReason) -> BlockView {
    match reason {
        BlockReason::TokenRejected => BlockView::TokenRejected,
        BlockReason::TokenLost => BlockView::TokenLost,
        BlockReason::InUseElsewhere => BlockView::InUseElsewhere,
    }
}

impl Engine {
    pub fn new(now_ms: i64) -> Engine {
        Engine {
            pool: SeatPool::new(),
            keys: BTreeMap::new(),
            book: OrderBook::new(now_ms),
            windows: RateWindows::default(),
            pending: HashMap::new(),
            queued: Vec::new(),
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
        let queued = self.queued.iter().map(|(at_ms, _)| *at_ms);
        retries.chain(sockets).chain(controls).chain(queued).min()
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
        self.show_keys(&mut out);
        out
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
            Command::RetryKey { id } => {
                let plan = self.pool.unblock_key(id);
                self.apply_plan(now_ms, plan, out);
                self.issue_token(id, out);
            }
            Command::WantSymbols { symbols } => {
                let plan = self.pool.want(symbols);
                self.apply_plan(now_ms, plan, out);
            }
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
        }
    }

    fn add_key(&mut self, now_ms: i64, id: KeyId, key: BrokerKey, out: &mut Vec<Output>) {
        if key.broker != Broker::Kiwoom {
            out.push(Output::Event(EngineEvent::Key { key: id, view: KeyView::Unsupported }));
            return;
        }
        self.keys.entry(id).or_insert(Entry { key, token: Token::Absent, issuing: false, socket: Socket::Closed, socket_retry_at_ms: None, shown: None, market: Market::default() });
        let plan = self.pool.add_key(id);
        self.apply_plan(now_ms, plan, out);
        self.issue_token(id, out);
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
            self.halt(out);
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

    fn halt(&mut self, out: &mut Vec<Output>) {
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.drop_session(id, out);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::AuthBlocked }));
        }
        self.queued.clear();
    }

    fn close_socket(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if let Some(entry) = self.keys.get_mut(&id) {
            if entry.socket != Socket::Closed {
                out.push(Output::WsClose { key: id });
            }
            entry.socket = Socket::Closed;
            entry.socket_retry_at_ms = None;
            entry.market.reset();
        }
    }

    fn drop_session(&mut self, id: KeyId, out: &mut Vec<Output>) {
        self.close_socket(id, out);
        if let Some(entry) = self.keys.get_mut(&id) {
            entry.token = Token::Absent;
        }
    }

    fn block(&mut self, now_ms: i64, id: KeyId, reason: BlockReason, out: &mut Vec<Output>) {
        let plan = self.pool.block_key(id, reason, now_ms);
        self.drop_session(id, out);
        if let Some(entry) = self.keys.get_mut(&id)
            && matches!(reason, BlockReason::TokenRejected)
        {
            entry.token = Token::Rejected;
        }
        let state = if reason == BlockReason::InUseElsewhere { BrokerSessionState::KeyInUseElsewhere } else { BrokerSessionState::AuthBlocked };
        out.push(Output::Event(EngineEvent::Session { key: id, state }));
        self.apply_plan(now_ms, plan, out);
    }

    fn reject_ip(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let plan = self.pool.ip_rejected(id, now_ms);
        self.apply_plan(now_ms, plan, out);
    }

    fn usable(&self, id: KeyId) -> bool {
        self.pool.status() == PoolStatus::Running && self.pool.key_state(&id) == Some(KeyState::Active)
    }

    fn fresh_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn issue_token(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let call_id = self.fresh_id();
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if entry.issuing {
            return;
        }
        entry.issuing = true;
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": entry.key.app_key.expose(), "secretkey": entry.key.app_secret.expose() }).to_string();
        self.pending.insert(call_id, Pending::Token(id));
        out.push(Output::Http(HttpCall { id: call_id, path: Endpoint::ISSUE.path().to_owned(), api_id: Endpoint::ISSUE.as_str().to_owned(), token: None, body: SecretText::new(body) }));
    }

    fn http(&mut self, now_ms: i64, id: u64, result: HttpResult, out: &mut Vec<Output>) {
        match self.pending.remove(&id) {
            Some(Pending::Token(key)) => self.token_reply(now_ms, key, result, out),
            Some(Pending::Order(sent)) => self.order_reply(now_ms, sent, result, out),
            None => {}
        }
    }

    fn token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
        if let Some(entry) = self.keys.get_mut(&id) {
            entry.issuing = false;
        }
        let failure = match result {
            HttpResult::Answered { status, body } => match judge(Endpoint::ISSUE, status, &body) {
                Ok(_) => match serde_json::from_str::<TokenResponse>(&body) {
                    Ok(issued) if !issued.token.is_empty() => {
                        self.token_ready(id, issued, out);
                        return;
                    }
                    _ => None,
                },
                Err(failure) => Some(failure),
            },
            HttpResult::Failed { .. } => None,
        };
        match failure.as_ref().map(Failure::category) {
            Some(Category::AuthBlocked) if failure.as_ref().and_then(Failure::detail) == Some(CodeKey::Rest(8050)) => self.reject_ip(now_ms, id, out),
            Some(Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            _ => {
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.token = Token::Retry { at_ms: now_ms + RETRY_MS };
                }
            }
        }
    }

    fn token_ready(&mut self, id: KeyId, issued: TokenResponse, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        let expires_ms = parse_kst_datetime(&issued.expires_dt).map(|time| time.unix() * 1000);
        entry.token = Token::Ready { value: SecretText::new(issued.token), expires_ms };
        if entry.socket == Socket::Closed {
            entry.socket = Socket::Opening;
            entry.socket_retry_at_ms = None;
            out.push(Output::WsOpen { key: id });
        }
    }

    fn ws_opened(&mut self, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        let Token::Ready { value, .. } = &entry.token else {
            entry.socket = Socket::Closed;
            out.push(Output::WsClose { key: id });
            return;
        };
        entry.socket = Socket::LoggingIn;
        out.push(Output::WsSend { key: id, text: SecretText::new(login_message(value.expose())) });
    }

    fn ws_closed(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        entry.socket = Socket::Closed;
        entry.market.reset();
        if usable && matches!(entry.token, Token::Ready { .. }) {
            entry.socket_retry_at_ms = Some(now_ms + RETRY_MS);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
        }
    }

    fn ws_frame(&mut self, now_ms: i64, id: KeyId, text: &str, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get(&id) else { return };
        let Ok(frame) = parse_ws_frame(text, entry.market.items()) else { return };
        match frame {
            WsFrame::Ping => out.push(Output::WsSend { key: id, text: SecretText::new(text.to_owned()) }),
            WsFrame::Ack { control, result } => self.ws_ack(now_ms, id, control, result.err().map(|rejection| (rejection.category, rejection.detail)), out),
            WsFrame::Real { accounts, market } => {
                self.account_frames(now_ms, id, &accounts, out);
                self.market_items(now_ms, id, &market, out);
            }
            WsFrame::Other => {}
        }
    }

    fn market_items(&self, now_ms: i64, id: KeyId, items: &[RealItem], out: &mut Vec<Output>) {
        let received_at = KstTime::from_unix(now_ms.div_euclid(1000));
        let data: Vec<MarketData> = items.iter().flat_map(|item| to_market_data(item, received_at)).collect();
        if !data.is_empty() {
            out.push(Output::Event(EngineEvent::Market { key: id, data }));
        }
    }

    fn account_frames(&mut self, now_ms: i64, id: KeyId, frames: &[AccountFrame], out: &mut Vec<Output>) {
        let Some(account) = self.keys.get(&id).and_then(|entry| entry.key.account_no.clone()) else { return };
        let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account };
        for frame in frames.iter().filter(|frame| frame.is_for(target.broker_account.as_str())) {
            let update = match frame.kind {
                AccountKind::Balance => AccountUpdate::BalanceChanged,
                AccountKind::OrderFill => {
                    let order_no = frame.fill.as_ref().and_then(|fill| fill.order_no.as_deref()).and_then(|text| OrderNo::parse(text).ok());
                    self.book.wake_account(&target, order_no.as_ref(), now_ms);
                    AccountUpdate::OrderChanged { order_no, filled_quantity: frame.fill.as_ref().and_then(|fill| fill.quantity) }
                }
            };
            out.push(Output::Event(EngineEvent::Account { target: target.clone(), update }));
        }
    }

    fn ws_ack(&mut self, now_ms: i64, id: KeyId, control: WsControl, rejection: Option<(Category, Option<u16>)>, out: &mut Vec<Output>) {
        if let Some((category, detail)) = rejection {
            match category {
                Category::AuthBlocked if detail == Some(8050) => self.reject_ip(now_ms, id, out),
                Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate => self.block(now_ms, id, BlockReason::TokenRejected, out),
                _ => {
                    self.close_socket(id, out);
                    if let Some(entry) = self.keys.get_mut(&id) {
                        entry.socket_retry_at_ms = Some(now_ms + RETRY_MS);
                    }
                    out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
                }
            }
            return;
        }
        let Some(entry) = self.keys.get_mut(&id) else { return };
        match (control, entry.socket) {
            (WsControl::Login, Socket::LoggingIn) => {
                entry.socket = Socket::Registering;
                out.push(Output::WsSend { key: id, text: SecretText::new(account_reg_message()) });
            }
            (WsControl::Reg, Socket::Registering) => {
                entry.socket = Socket::Live;
                out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Connected }));
                self.pump_market(now_ms, id, out);
            }
            (WsControl::Reg | WsControl::Remove, Socket::Live) if entry.market.acked(control) => self.pump_market(now_ms, id, out),
            _ => {}
        }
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
                    entry.socket_retry_at_ms = Some(now_ms + RETRY_MS);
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

    fn place_order(&mut self, now_ms: i64, key: IdempotencyKey, command: OrderCommand, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, code| out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: failed(code) }));
        let target = command.target().clone();
        if target.broker != Broker::Kiwoom {
            return refuse(out, GatewayErrorCode::Unsupported);
        }
        if let Err(code) = reject_unsupported(&target.broker.profile().trading, &command) {
            return refuse(out, code);
        }
        let OrderCommand::Place { symbol, side, venue, price, quantity, .. } = &command else { return refuse(out, GatewayErrorCode::Unsupported) };
        match self.book.record(&key) {
            Some(record) if record.command != command => return refuse(out, GatewayErrorCode::IdempotencyConflict),
            Some(record) => match &record.state {
                OrderState::InFlight(()) => {
                    *self.waiters.entry(key).or_default() += 1;
                    return;
                }
                OrderState::Done(outcome) => {
                    let outcome = as_duplicate(outcome);
                    return out.push(Output::Event(EngineEvent::OrderResult { key, outcome }));
                }
            },
            None => {}
        }
        if !self.switch_on {
            return refuse(out, GatewayErrorCode::OrderSwitchOff);
        }
        if let Some(manual) = self.book.fence(&target) {
            return out.push(Output::Event(EngineEvent::OrderResult { key, outcome: GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: manual } } }));
        }
        if *quantity == 0 {
            return refuse(out, GatewayErrorCode::BusinessRejected);
        }
        if self.pool.status() != PoolStatus::Running {
            return out.push(Output::Event(EngineEvent::OrderResult { key, outcome: GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::AuthBlocked, retry_at_ms: None, manual_action_required: true } } }));
        }
        let owner = self.keys.iter().find(|(id, entry)| entry.key.account_no.as_ref() == Some(&target.broker_account) && self.usable(**id));
        let Some((owner, entry)) = owner else {
            let known = self.keys.values().any(|entry| entry.key.account_no.as_ref() == Some(&target.broker_account));
            return refuse(out, if known { GatewayErrorCode::NotConnected } else { GatewayErrorCode::UnknownBrokerAccount });
        };
        if !matches!(entry.token, Token::Ready { .. }) {
            return refuse(out, GatewayErrorCode::NotConnected);
        }
        let owner = *owner;
        let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
        self.book.begin(key.clone(), command, ());
        self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body: body.to_string(), sent_at_ms: now_ms, resends: 0 }, out);
    }

    fn send_order(&mut self, now_ms: i64, sent: Outbound, out: &mut Vec<Output>) {
        if !self.usable(sent.key) {
            return self.unsent(sent.idempotency, GatewayErrorCode::NotConnected, out);
        }
        let Some(Token::Ready { value, .. }) = self.keys.get(&sent.key).map(|entry| &entry.token) else {
            return self.unsent(sent.idempotency, GatewayErrorCode::NotConnected, out);
        };
        let token = value.clone();
        if let Err(at_ms) = self.windows.try_send(sent.api.as_str(), Priority::Order, now_ms) {
            self.queued.push((at_ms, sent));
            return;
        }
        let call_id = self.fresh_id();
        out.push(Output::Http(HttpCall { id: call_id, path: sent.api.path().to_owned(), api_id: sent.api.as_str().to_owned(), token: Some(token), body: SecretText::new(sent.body.clone()) }));
        self.pending.insert(call_id, Pending::Order(sent));
    }

    fn order_reply(&mut self, now_ms: i64, mut sent: Outbound, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body) = match result {
            HttpResult::Failed { stage: FailStage::Connect, .. } => return self.unsent(sent.idempotency, GatewayErrorCode::BrokerUnavailable, out),
            HttpResult::Failed { .. } => return self.unknown(now_ms, sent, out),
            HttpResult::Answered { status, body } => (status, body),
        };
        match judge(sent.api, status, &body) {
            Ok(_) => match serde_json::from_str::<KiwoomOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                Some(order_no) => self.settle(&sent.idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out),
                None => self.unknown(now_ms, sent, out),
            },
            Err(failure) => match failure.category() {
                Category::RateLimit if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                    self.windows.rate_limited(sent.api.as_str(), now_ms);
                    if let Some(allowance) = failure.rate_allowance() {
                        self.windows.set_limit(sent.api.as_str(), allowance);
                    }
                    sent.resends += 1;
                    self.send_order(now_ms, sent, out);
                }
                Category::UpstreamDown | Category::Transient | Category::Protocol => self.unknown(now_ms, sent, out),
                Category::AuthBlocked => {
                    if failure.detail() == Some(CodeKey::Rest(8050)) {
                        self.reject_ip(now_ms, sent.key, out);
                    } else {
                        self.block(now_ms, sent.key, BlockReason::TokenRejected, out);
                    }
                    self.settle(&sent.idempotency, failed(GatewayErrorCode::AuthBlocked), out);
                }
                Category::TokenInvalid => {
                    self.block(now_ms, sent.key, BlockReason::TokenLost, out);
                    self.settle(&sent.idempotency, failed(GatewayErrorCode::TokenInvalid), out);
                }
                category => self.settle(&sent.idempotency, failed(kiwoom_code(category)), out),
            },
        }
    }

    fn settle(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome, out: &mut Vec<Output>) {
        self.book.finish(key, outcome.clone());
        self.announce(key, outcome, out);
    }

    fn unsent(&mut self, key: IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        self.book.forget(&key);
        self.announce(&key, failed(code), out);
    }

    fn unknown(&mut self, now_ms: i64, sent: Outbound, out: &mut Vec<Output>) {
        if let Some(record) = self.book.record(&sent.idempotency) {
            let command = record.command.clone();
            self.book.hold(Unresolved::new((), sent.idempotency.clone(), command, sent.sent_at_ms, now_ms));
        }
        out.push(Output::Event(EngineEvent::OrderUnresolved { key: sent.idempotency.clone() }));
        self.settle(&sent.idempotency, unknown_outcome(), out);
    }

    fn announce(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome, out: &mut Vec<Output>) {
        for _ in 0..self.waiters.remove(key).unwrap_or(0) {
            out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: as_duplicate(&outcome) }));
        }
        out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome }));
    }

    fn show_keys(&mut self, out: &mut Vec<Output>) {
        let halted = self.pool.status() != PoolStatus::Running;
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            let state = self.pool.key_state(&id);
            let Some(entry) = self.keys.get_mut(&id) else { continue };
            let view = match state {
                Some(KeyState::Disabled) => KeyView::Disabled,
                Some(KeyState::Blocked { reason, since_ms }) => KeyView::Blocked { reason: block_view(reason), since_ms },
                _ if halted => KeyView::Waiting,
                _ => match (&entry.token, entry.issuing) {
                    (Token::Ready { .. }, _) => KeyView::Ready,
                    (_, true) | (Token::Retry { .. }, _) => KeyView::Issuing,
                    _ => KeyView::Waiting,
                },
            };
            if entry.shown != Some(view) {
                entry.shown = Some(view);
                out.push(Output::Event(EngineEvent::Key { key: id, view }));
            }
        }
    }
}
