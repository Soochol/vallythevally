use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::envelope::BrokerKey;
use contract::gateway::{AccountUpdate, BrokerAccountRef, BrokerSessionState, GatewayErrorCode, OrderNo};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use domain::KstTime;
use kiwoom_core::api_id::Endpoint;
use kiwoom_core::error::{Category, CodeKey, Failure, judge};
use kiwoom_core::realtime::{RealItem, to_market_data};
use kiwoom_core::wire::{AccountKind, TokenResponse, WsControl, account_reg_message, parse_kst_datetime};
use kiwoom_core::ws::{AccountFrame, WsFrame, login_message, parse_ws_frame};

use crate::call::{HttpCall, HttpResult, Output};
use crate::event::{EngineEvent, KeyView};
use crate::market::Market;

use super::{Engine, Pending};

pub(super) enum Token {
    Absent,
    Ready { value: SecretText, expires_ms: Option<i64> },
    Retry { at_ms: i64 },
    Rejected,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Socket {
    Closed,
    Opening,
    LoggingIn,
    Registering,
    Live,
}

pub(super) struct Entry {
    pub(super) key: BrokerKey,
    pub(super) token: Token,
    pub(super) issuing: bool,
    pub(super) asking_account: bool,
    pub(super) account_retry_at_ms: Option<i64>,
    pub(super) socket: Socket,
    pub(super) socket_retry_at_ms: Option<i64>,
    pub(super) shown: Option<KeyView>,
    pub(super) market: Market,
}

impl Engine {
    pub(super) fn add_key(&mut self, now_ms: i64, id: KeyId, key: BrokerKey, out: &mut Vec<Output>) {
        if key.broker != Broker::Kiwoom {
            out.push(Output::Event(EngineEvent::Key { key: id, view: KeyView::Unsupported }));
            return;
        }
        self.keys.entry(id).or_insert(Entry { key, token: Token::Absent, issuing: false, asking_account: false, account_retry_at_ms: None, socket: Socket::Closed, socket_retry_at_ms: None, shown: None, market: Market::default() });
        let plan = self.pool.add_key(id);
        self.apply_plan(now_ms, plan, out);
        self.issue_token(id, out);
    }

    pub(super) fn halt(&mut self, now_ms: i64, out: &mut Vec<Output>) {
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

    pub(super) fn close_socket(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if let Some(entry) = self.keys.get_mut(&id) {
            if entry.socket != Socket::Closed {
                out.push(Output::WsClose { key: id });
            }
            entry.socket = Socket::Closed;
            entry.socket_retry_at_ms = None;
            entry.market.reset();
        }
    }

    pub(super) fn drop_session(&mut self, id: KeyId, out: &mut Vec<Output>) {
        self.close_socket(id, out);
        if let Some(entry) = self.keys.get_mut(&id) {
            entry.token = Token::Absent;
        }
    }

    pub(super) fn block(&mut self, now_ms: i64, id: KeyId, reason: BlockReason, out: &mut Vec<Output>) {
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

    pub(super) fn reject_ip(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let plan = self.pool.ip_rejected(id, now_ms);
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn issue_token(&mut self, id: KeyId, out: &mut Vec<Output>) {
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

    pub(super) fn token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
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

    pub(super) fn ws_opened(&mut self, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        let Token::Ready { value, .. } = &entry.token else {
            entry.socket = Socket::Closed;
            out.push(Output::WsClose { key: id });
            return;
        };
        entry.socket = Socket::LoggingIn;
        out.push(Output::WsSend { key: id, text: SecretText::new(login_message(value.expose())) });
    }

    pub(super) fn ws_closed(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        entry.socket = Socket::Closed;
        entry.market.reset();
        if usable && matches!(entry.token, Token::Ready { .. }) {
            entry.socket_retry_at_ms = Some(now_ms + self.retry_ms);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
        }
    }

    pub(super) fn ws_frame(&mut self, now_ms: i64, id: KeyId, text: &str, out: &mut Vec<Output>) {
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
}
