use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use broker_core::capability::reject_unsupported;
use broker_core::account::kst_day_text;
use broker_core::judge::{ABSENT_RECHECK_MS, MAX_PROBE_FAILURES, PROBE_RETRY_MS, Verdict, judge as judge_placed, resolved_outcome};
use broker_core::ledger::{OrderBook, OrderState, Phase, Unresolved};
use broker_core::limit::{Priority, RateWindows};
use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus, SeatPlan, SeatPool};
use contract::SymbolCode;
use contract::Broker;
use contract::envelope::BrokerKey;
use contract::audit::OrderResolvedBy;
use contract::gateway::{AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OpenOrder, OrderCommand, OrderNo, OrderPrice};
use contract::secret::SecretText;
use kiwoom_core::account::{KIWOOM_ACCOUNT_NUMBER_BODY, KIWOOM_BALANCE_BODY, KIWOOM_OPEN_ORDERS_BODY, KiwoomAccountNumber, KiwoomBalancePage, KiwoomBuyingPage, KiwoomFillsPage, KiwoomOpenOrdersPage, KiwoomOrderAck, kiwoom_balance, kiwoom_buying_power, kiwoom_buying_power_body, kiwoom_fills, kiwoom_fills_body, kiwoom_holdings, kiwoom_open_orders, kiwoom_order_origins};
use kiwoom_core::api_id::{ApiId, Endpoint, TradingApiId};
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, CodeKey, Failure, judge};
use kiwoom_core::order::{amend_request, cancel_request, place_request};
use domain::KstTime;
use contract::ingest::MarketData;
use kiwoom_core::realtime::{RealItem, to_market_data};
use kiwoom_core::wire::{AccountKind, TokenResponse, WsControl, account_reg_message, parse_kst_datetime};
use kiwoom_core::ws::{AccountFrame, WsFrame, login_message, parse_ws_frame};
use serde::de::DeserializeOwned;

use crate::call::{FailStage, HttpCall, HttpResult, Output};
use crate::command::{AccountQuery, Command, RevivedOrder};
use crate::event::{BlockView, EngineEvent, KeyView, PoolView, RestOutcome, RestRefusal};
use crate::input::Input;
use crate::market::Market;

pub const RETRY_MS: i64 = 5_000;
pub const TOKEN_REFRESH_MARGIN_MS: i64 = 300_000;
pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
pub const MAX_READ_PAGES: usize = 20;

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
    asking_account: bool,
    account_retry_at_ms: Option<i64>,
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

struct Read {
    key: KeyId,
    api: TradingApiId,
    body: String,
    cursor: Option<String>,
    bodies: Vec<String>,
    seen: HashSet<String>,
    resends: u8,
    purpose: Purpose,
}

enum Purpose {
    Account,
    Query { request: u64, query: AccountQuery, account: BrokerAccountNo },
    Origin { idempotency: IdempotencyKey, command: OrderCommand },
    Open { entry: IdempotencyKey },
    Fills { entry: IdempotencyKey, open: Vec<OpenOrder> },
}

enum Plan {
    Direct(TradingApiId, String),
    Lookup,
}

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

    fn add_key(&mut self, now_ms: i64, id: KeyId, key: BrokerKey, out: &mut Vec<Output>) {
        if key.broker != Broker::Kiwoom {
            out.push(Output::Event(EngineEvent::Key { key: id, view: KeyView::Unsupported }));
            return;
        }
        self.keys.entry(id).or_insert(Entry { key, token: Token::Absent, issuing: false, asking_account: false, account_retry_at_ms: None, socket: Socket::Closed, socket_retry_at_ms: None, shown: None, market: Market::default() });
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

    fn halt(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.drop_session(id, out);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::AuthBlocked }));
        }
        self.queued.clear();
        for (_, read) in std::mem::take(&mut self.queued_reads) {
            self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, out);
        }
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
        out.push(Output::Http(HttpCall { id: call_id, path: Endpoint::ISSUE.path().to_owned(), api_id: Endpoint::ISSUE.as_str().to_owned(), token: None, body: SecretText::new(body), continue_key: None }));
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

    fn token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
        if let Some(entry) = self.keys.get_mut(&id) {
            entry.issuing = false;
        }
        let failure = match result {
            HttpResult::Answered { status, body, .. } => match judge(Endpoint::ISSUE, status, &body) {
                Ok(_) => match serde_json::from_str::<TokenResponse>(&body) {
                    Ok(issued) if !issued.token.is_empty() => {
                        self.token_ready(id, issued, out);
                        self.ask_account(now_ms, id, out);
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
                    entry.token = if self.retry_token { Token::Retry { at_ms: now_ms + self.retry_ms } } else { Token::Absent };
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
            entry.socket_retry_at_ms = Some(now_ms + self.retry_ms);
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
                        entry.socket_retry_at_ms = Some(now_ms + self.retry_ms);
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

    fn place_order(&mut self, now_ms: i64, key: IdempotencyKey, command: OrderCommand, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, code| out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: failed(code) }));
        let target = command.target().clone();
        if target.broker != Broker::Kiwoom {
            return refuse(out, GatewayErrorCode::Unsupported);
        }
        if let Err(code) = reject_unsupported(&target.broker.profile().trading, &command) {
            return refuse(out, code);
        }
        let plan = match &command {
            OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
                let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
                Plan::Direct(api, body.to_string())
            }
            OrderCommand::Amend { price: OrderPrice::Limit { .. }, .. } | OrderCommand::Cancel { .. } => Plan::Lookup,
            OrderCommand::Amend { .. } => return refuse(out, GatewayErrorCode::Unsupported),
        };
        let quantity = match &command {
            OrderCommand::Place { quantity, .. } | OrderCommand::Amend { quantity, .. } => Some(*quantity),
            OrderCommand::Cancel { quantity, .. } => *quantity,
        };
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
        if matches!(command, OrderCommand::Place { .. })
            && let Some(manual) = self.book.fence(&target)
        {
            return out.push(Output::Event(EngineEvent::OrderResult { key, outcome: GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: manual } } }));
        }
        if quantity == Some(0) {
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
        self.book.begin(key.clone(), command.clone(), ());
        match plan {
            Plan::Direct(api, body) => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0 }, out),
            Plan::Lookup => self.send_read(now_ms, Read::new(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), Purpose::Origin { idempotency: key, command }), out),
        }
    }

    fn query_account(&mut self, now_ms: i64, request: u64, target: BrokerAccountRef, query: AccountQuery, out: &mut Vec<Output>) {
        let mut refuse = |code: GatewayErrorCode| out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code) }));
        if target.broker != Broker::Kiwoom {
            return refuse(GatewayErrorCode::UnknownBrokerAccount);
        }
        if self.pool.status() != PoolStatus::Running {
            return refuse(GatewayErrorCode::AuthBlocked);
        }
        let owner = self.keys.iter().find(|(id, entry)| entry.key.account_no.as_ref() == Some(&target.broker_account) && matches!(entry.token, Token::Ready { .. }) && self.usable(**id)).map(|(id, _)| *id);
        let Some(owner) = owner else {
            let known = self.keys.values().any(|entry| entry.key.account_no.as_ref() == Some(&target.broker_account));
            return refuse(if known { GatewayErrorCode::NotConnected } else { GatewayErrorCode::UnknownBrokerAccount });
        };
        let (api, body) = match &query {
            AccountQuery::Balance | AccountQuery::Holdings => (TradingApiId::Kt00018, KIWOOM_BALANCE_BODY.to_owned()),
            AccountQuery::OpenOrders => (TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned()),
            AccountQuery::Fills => (TradingApiId::Kt00007, kiwoom_fills_body(&kst_day_text(now_ms))),
            AccountQuery::BuyingPower { symbol, price } => (TradingApiId::Kt00011, kiwoom_buying_power_body(symbol, *price)),
        };
        self.send_read(now_ms, Read::new(owner, api, body, Purpose::Query { request, query, account: target.broker_account }), out);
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
        out.push(Output::Http(HttpCall { id: call_id, path: sent.api.path().to_owned(), api_id: sent.api.as_str().to_owned(), token: Some(token), body: SecretText::new(sent.body.clone()), continue_key: None }));
        self.pending.insert(call_id, Pending::Order(sent));
    }

    fn order_reply(&mut self, now_ms: i64, mut sent: Outbound, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body) = match result {
            HttpResult::Failed { stage: FailStage::Connect, .. } => return self.unsent(sent.idempotency, GatewayErrorCode::BrokerUnavailable, out),
            HttpResult::Failed { .. } => return self.unknown(now_ms, sent, out),
            HttpResult::Answered { status, body, .. } => (status, body),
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
                category => {
                    if let Some(text) = failure.neutral_text() {
                        out.push(Output::Event(EngineEvent::OrderRefusal { key: sent.idempotency.clone(), text: text.to_owned() }));
                    }
                    self.settle(&sent.idempotency, failed(kiwoom_code(category)), out)
                }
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
        if let Some(record) = self.book.record(&sent.idempotency)
            && matches!(record.command, OrderCommand::Place { .. })
        {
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

    fn send_read(&mut self, now_ms: i64, read: Read, out: &mut Vec<Output>) {
        let token = match self.keys.get(&read.key).map(|entry| &entry.token) {
            Some(Token::Ready { value, .. }) if self.usable(read.key) => value.clone(),
            _ => return self.read_failed(now_ms, read, GatewayErrorCode::NotConnected, out),
        };
        let priority = if matches!(read.purpose, Purpose::Origin { .. }) { Priority::Order } else { Priority::Recovery };
        if let Err(at_ms) = self.windows.try_send(read.api.as_str(), priority, now_ms) {
            self.queued_reads.push((at_ms, read));
            return;
        }
        let call_id = self.fresh_id();
        out.push(Output::Http(HttpCall { id: call_id, path: read.api.path().to_owned(), api_id: read.api.as_str().to_owned(), token: Some(token), body: SecretText::new(read.body.clone()), continue_key: read.cursor.clone() }));
        self.pending.insert(call_id, Pending::Read(read));
    }

    fn read_reply(&mut self, now_ms: i64, mut read: Read, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body, next_key) = match result {
            HttpResult::Failed { .. } => return self.read_failed(now_ms, read, GatewayErrorCode::BrokerUnavailable, out),
            HttpResult::Answered { status, body, next_key } => (status, body, next_key),
        };
        match judge(read.api, status, &body) {
            Ok(_) => {
                read.bodies.push(body);
                match next_key {
                    None => self.read_done(now_ms, read, out),
                    Some(next) if read.bodies.len() < MAX_READ_PAGES && read.seen.insert(next.clone()) => {
                        read.cursor = Some(next);
                        read.resends = 0;
                        self.send_read(now_ms, read, out);
                    }
                    Some(_) => self.read_failed(now_ms, read, GatewayErrorCode::Unknown, out),
                }
            }
            Err(failure) => match failure.category() {
                Category::RateLimit if read.resends < ORDER_RATE_LIMIT_RESENDS => {
                    self.windows.rate_limited(read.api.as_str(), now_ms);
                    if let Some(allowance) = failure.rate_allowance() {
                        self.windows.set_limit(read.api.as_str(), allowance);
                    }
                    read.resends += 1;
                    self.send_read(now_ms, read, out);
                }
                Category::AuthBlocked => {
                    if failure.detail() == Some(CodeKey::Rest(8050)) {
                        self.reject_ip(now_ms, read.key, out);
                    } else {
                        self.block(now_ms, read.key, BlockReason::TokenRejected, out);
                    }
                    self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, out);
                }
                Category::TokenInvalid => {
                    self.block(now_ms, read.key, BlockReason::TokenLost, out);
                    self.read_failed(now_ms, read, GatewayErrorCode::TokenInvalid, out);
                }
                category => self.read_failed(now_ms, read, kiwoom_code(category), out),
            },
        }
    }

    fn ask_account(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if !self.learn_account || entry.key.account_no.is_some() || entry.asking_account {
            return;
        }
        entry.asking_account = true;
        entry.account_retry_at_ms = None;
        self.send_read(now_ms, Read::new(id, TradingApiId::Ka00001, KIWOOM_ACCOUNT_NUMBER_BODY.to_owned(), Purpose::Account), out);
    }

    fn account_found(&mut self, now_ms: i64, id: KeyId, bodies: &[String], out: &mut Vec<Output>) {
        let account = pages::<KiwoomAccountNumber>(bodies).and_then(|pages| pages.first().and_then(|page| page.account().ok()));
        let Some(entry) = self.keys.get_mut(&id) else { return };
        entry.asking_account = false;
        match account {
            Some(account) => {
                entry.key.account_no = Some(account.clone());
                out.push(Output::Event(EngineEvent::KeyAccount { key: id, account }));
            }
            None => entry.account_retry_at_ms = Some(now_ms + self.retry_ms),
        }
    }

    fn read_failed(&mut self, now_ms: i64, read: Read, code: GatewayErrorCode, out: &mut Vec<Output>) {
        match read.purpose {
            Purpose::Account => {
                if let Some(entry) = self.keys.get_mut(&read.key) {
                    entry.asking_account = false;
                    entry.account_retry_at_ms = Some(now_ms + self.retry_ms);
                }
            }
            Purpose::Query { request, .. } => out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code) })),
            Purpose::Origin { idempotency, .. } => self.unsent(idempotency, code, out),
            Purpose::Open { entry } | Purpose::Fills { entry, .. } => self.postpone_probe(now_ms, &entry, code, out),
        }
    }

    fn read_done(&mut self, now_ms: i64, read: Read, out: &mut Vec<Output>) {
        let Read { key, bodies, purpose, .. } = read;
        match purpose {
            Purpose::Account => self.account_found(now_ms, key, &bodies, out),
            Purpose::Query { request, query, account } => {
                let outcome = account_reply(&query, &account, &bodies, now_ms).map_or_else(|| failed(GatewayErrorCode::Unknown), |reply| GatewayOutcome::Ok { reply });
                out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome }));
            }
            Purpose::Origin { idempotency, command } => self.origin_read(now_ms, key, idempotency, command, &bodies, out),
            Purpose::Open { entry } => {
                let Some(held) = self.book.unresolved_mut(&entry).map(|held| held.clone()) else { return };
                let open = pages::<KiwoomOpenOrdersPage>(&bodies).and_then(|pages| kiwoom_open_orders(&pages, &held.command.target().broker_account, now_ms).ok());
                let Some(open) = open else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                let fills = Read::new(key, TradingApiId::Kt00007, kiwoom_fills_body(&kst_day_text(now_ms)), Purpose::Fills { entry, open });
                self.send_read(now_ms, fills, out);
            }
            Purpose::Fills { entry, open } => {
                let Some(held) = self.book.unresolved_mut(&entry).map(|held| held.clone()) else { return };
                let fills = pages::<KiwoomFillsPage>(&bodies).and_then(|pages| kiwoom_fills(&pages, now_ms).ok());
                let Some(fills) = fills else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                let known = self.book.known_order_nos();
                match judge_placed(&held.command, held.sent_at_ms, &known, &open, &fills) {
                    Verdict::Found(order_no) => {
                        let by = if held.noticed.as_ref() == Some(&order_no) { OrderResolvedBy::FillNotice } else { OrderResolvedBy::Probe };
                        self.resolve(&entry, Some(order_no), by, out);
                    }
                    Verdict::Absent if held.absent >= 1 => self.resolve(&entry, None, OrderResolvedBy::Probe, out),
                    Verdict::Absent => {
                        if let Some(held) = self.book.unresolved_mut(&entry) {
                            held.absent += 1;
                            held.failures = 0;
                            held.due_ms = now_ms + ABSENT_RECHECK_MS;
                        }
                    }
                    Verdict::Ambiguous => self.hand_to_user(&entry, out),
                }
            }
        }
    }

    fn origin_read(&mut self, now_ms: i64, key: KeyId, idempotency: IdempotencyKey, command: OrderCommand, bodies: &[String], out: &mut Vec<Output>) {
        let origins = pages::<KiwoomOpenOrdersPage>(bodies).and_then(|pages| kiwoom_order_origins(&pages).ok());
        let Some(origins) = origins else { return self.unsent(idempotency, GatewayErrorCode::Unknown, out) };
        let (original, symbol) = match &command {
            OrderCommand::Amend { original_order_no, symbol, .. } | OrderCommand::Cancel { original_order_no, symbol, .. } => (original_order_no, symbol),
            OrderCommand::Place { .. } => return self.unsent(idempotency, GatewayErrorCode::Unsupported, out),
        };
        let Some(origin) = origins.into_iter().find(|origin| origin.order_no == *original && origin.symbol == *symbol) else {
            return self.unsent(idempotency, GatewayErrorCode::BusinessRejected, out);
        };
        let (api, body) = match &command {
            OrderCommand::Amend { price: OrderPrice::Limit { price }, quantity, .. } => amend_request(origin.route, original, symbol, *quantity, *price),
            OrderCommand::Cancel { quantity, .. } => cancel_request(origin.route, original, symbol, quantity.unwrap_or(origin.remaining)),
            _ => return self.unsent(idempotency, GatewayErrorCode::Unsupported, out),
        };
        self.send_order(now_ms, Outbound { idempotency, key, api, body: body.to_string(), sent_at_ms: now_ms, resends: 0 }, out);
    }

    fn start_probe(&mut self, now_ms: i64, entry: Unresolved<()>, out: &mut Vec<Output>) {
        let day = |at_ms: i64| KstTime::from_unix(at_ms.div_euclid(1000)).kst_date();
        if day(entry.sent_at_ms) != day(now_ms) {
            return self.hand_to_user(&entry.key, out);
        }
        let account = &entry.command.target().broker_account;
        let owner = self.keys.iter().find(|(id, held)| held.key.account_no.as_ref() == Some(account) && matches!(held.token, Token::Ready { .. }) && self.usable(**id)).map(|(id, _)| *id);
        let Some(owner) = owner else { return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out) };
        if let Some(held) = self.book.unresolved_mut(&entry.key) {
            held.due_ms = i64::MAX;
        }
        self.send_read(now_ms, Read::new(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), Purpose::Open { entry: entry.key }), out);
    }

    fn postpone_probe(&mut self, now_ms: i64, key: &IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        let never_asked = matches!(code, GatewayErrorCode::NotConnected | GatewayErrorCode::RateLimited);
        let Some(held) = self.book.unresolved_mut(key) else { return };
        if !never_asked {
            held.failures += 1;
        }
        held.due_ms = now_ms + PROBE_RETRY_MS;
        if held.failures >= MAX_PROBE_FAILURES {
            self.hand_to_user(key, out);
        }
    }

    fn hand_to_user(&mut self, key: &IdempotencyKey, out: &mut Vec<Output>) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        if held.phase == Phase::Manual {
            return;
        }
        held.phase = Phase::Manual;
        out.push(Output::Event(EngineEvent::OrderManual { key: key.clone() }));
    }

    fn resolve(&mut self, key: &IdempotencyKey, order_no: Option<OrderNo>, by: OrderResolvedBy, out: &mut Vec<Output>) {
        self.book.release(key);
        self.book.finish(key, resolved_outcome(order_no.as_ref()));
        out.push(Output::Event(EngineEvent::OrderResolved { key: key.clone(), order_no, by }));
    }

    fn resolve_by_user(&mut self, key: IdempotencyKey, order_no: Option<OrderNo>, out: &mut Vec<Output>) {
        if self.book.unresolved_mut(&key).is_none() {
            return out.push(Output::Event(EngineEvent::OrderResult { key, outcome: failed(GatewayErrorCode::BusinessRejected) }));
        }
        self.resolve(&key, order_no, OrderResolvedBy::User, out);
    }

    fn revive(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, out: &mut Vec<Output>) {
        self.book.claim(claimed);
        for order in orders {
            if self.book.record(&order.key).is_some() {
                continue;
            }
            self.book.begin(order.key.clone(), order.command.clone(), ());
            self.book.finish(&order.key, unknown_outcome());
            if matches!(order.command, OrderCommand::Place { .. }) {
                out.push(Output::Event(EngineEvent::OrderUnresolved { key: order.key.clone() }));
                let stale = kst_day_text(order.at_ms) != kst_day_text(now_ms);
                let key = order.key.clone();
                self.book.hold(Unresolved::new((), order.key, order.command, order.at_ms, now_ms));
                if stale {
                    self.hand_to_user(&key, out);
                }
            }
        }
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

fn account_reply(query: &AccountQuery, account: &BrokerAccountNo, bodies: &[String], now_ms: i64) -> Option<GatewayReply> {
    match query {
        AccountQuery::Balance => Some(GatewayReply::Balance { balance: kiwoom_balance(&pages::<KiwoomBalancePage>(bodies)?).ok()? }),
        AccountQuery::Holdings => Some(GatewayReply::Holdings { items: kiwoom_holdings(&pages::<KiwoomBalancePage>(bodies)?).ok()? }),
        AccountQuery::OpenOrders => Some(GatewayReply::OpenOrders { items: kiwoom_open_orders(&pages::<KiwoomOpenOrdersPage>(bodies)?, account, now_ms).ok()? }),
        AccountQuery::Fills => Some(GatewayReply::Fills { items: kiwoom_fills(&pages::<KiwoomFillsPage>(bodies)?, now_ms).ok()? }),
        AccountQuery::BuyingPower { .. } => Some(GatewayReply::BuyingPower { power: kiwoom_buying_power(pages::<KiwoomBuyingPage>(bodies)?.first()?).ok()? }),
    }
}

fn pages<T: DeserializeOwned>(bodies: &[String]) -> Option<Vec<T>> {
    bodies.iter().map(|body| serde_json::from_str(body).ok()).collect()
}

impl Read {
    fn new(key: KeyId, api: TradingApiId, body: String, purpose: Purpose) -> Read {
        Read { key, api, body, cursor: None, bodies: Vec::new(), seen: HashSet::new(), resends: 0, purpose }
    }
}
