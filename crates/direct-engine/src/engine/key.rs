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

use super::reads::Purpose;
use super::{Engine, Pending, TOKEN_REFRESH_MARGIN_MS};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ParkReason {
    Disabled,
    InUseElsewhere,
    TokenRejected,
    TokenLost,
    IpRegistrationNeeded,
    Idle,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum TokenRefresh {
    Scheduled { at_ms: i64, expires_ms: i64 },
    Refreshing { call: u64, expires_ms: i64 },
    None,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum SocketPhase {
    Opening,
    LoggingIn,
    Registering,
    Live,
    Backoff { until: i64 },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum AccountPhase {
    Known,
    Asking { call: Option<u64> },
    Backoff { until: i64 },
}

pub(super) enum KeyPhase {
    Parked(ParkReason),
    Issuing { call: u64 },
    Backoff { until: i64 },
    Authed { token: SecretText, refresh: TokenRefresh, socket: SocketPhase, account: AccountPhase },
}

pub(super) enum PhaseTarget {
    Parked(ParkReason),
    Issue,
    Backoff { until: i64 },
    Authed { token: SecretText, refresh: TokenRefresh },
}

pub(super) struct Entry {
    pub(super) key: BrokerKey,
    pub(super) phase: KeyPhase,
    pub(super) shown: Option<KeyView>,
    pub(super) market: Market,
}

impl Entry {
    pub(super) fn socket_is_live(&self) -> bool {
        matches!(self.phase, KeyPhase::Authed { socket: SocketPhase::Live, .. })
    }

    pub(super) fn next_wake_ms(&self) -> Option<i64> {
        match &self.phase {
            KeyPhase::Parked(_) | KeyPhase::Issuing { .. } => None,
            KeyPhase::Backoff { until } => Some(*until),
            KeyPhase::Authed { refresh, socket, account, .. } => {
                let refresh_at = match refresh {
                    TokenRefresh::Scheduled { at_ms, .. } => Some(*at_ms),
                    TokenRefresh::Refreshing { .. } | TokenRefresh::None => None,
                };
                let socket_at = match socket {
                    SocketPhase::Backoff { until } => Some(*until),
                    SocketPhase::Live => self.market.deadline_ms(),
                    SocketPhase::Opening | SocketPhase::LoggingIn | SocketPhase::Registering => None,
                };
                let account_at = match account {
                    AccountPhase::Backoff { until } => Some(*until),
                    AccountPhase::Known | AccountPhase::Asking { .. } => None,
                };
                refresh_at.into_iter().chain(socket_at).chain(account_at).min()
            }
        }
    }
}

impl Engine {
    pub(super) fn enter(&mut self, now_ms: i64, id: KeyId, target: PhaseTarget, out: &mut Vec<Output>) {
        if !self.keys.contains_key(&id) {
            return;
        }
        match target {
            PhaseTarget::Parked(reason) => {
                self.leave_phase(id, out);
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.phase = KeyPhase::Parked(reason);
                }
                let fail_code = match reason {
                    ParkReason::IpRegistrationNeeded => GatewayErrorCode::AuthBlocked,
                    _ => GatewayErrorCode::NotConnected,
                };
                self.drain_key_queues(now_ms, id, fail_code, out);
            }
            PhaseTarget::Backoff { until } => {
                if !self.usable(id) {
                    let reason = self.park_reason_for(id);
                    self.enter(now_ms, id, PhaseTarget::Parked(reason), out);
                    return;
                }
                self.leave_phase(id, out);
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.phase = KeyPhase::Backoff { until };
                }
                self.drain_key_queues(now_ms, id, GatewayErrorCode::NotConnected, out);
            }
            PhaseTarget::Issue => {
                if !self.usable(id) {
                    return;
                }
                let action = match self.keys.get(&id).map(|entry| &entry.phase) {
                    Some(KeyPhase::Issuing { .. }) | Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { .. }, .. }) | None => return,
                    Some(KeyPhase::Authed { .. }) => true,
                    Some(KeyPhase::Parked(_) | KeyPhase::Backoff { .. }) => false,
                };
                let call_id = self.fresh_id();
                let body = {
                    let Some(entry) = self.keys.get_mut(&id) else { return };
                    if action {
                        if let KeyPhase::Authed { refresh, .. } = &mut entry.phase
                            && let TokenRefresh::Scheduled { expires_ms, .. } = *refresh
                        {
                            *refresh = TokenRefresh::Refreshing { call: call_id, expires_ms };
                        }
                    } else {
                        entry.phase = KeyPhase::Issuing { call: call_id };
                    }
                    kiwoom_core::wire::issue_request_body(entry.key.app_key.expose(), entry.key.app_secret.expose())
                };
                self.pending.insert(call_id, Pending::Token(id));
                out.push(Output::Http(HttpCall { id: call_id, path: Endpoint::ISSUE.path().to_owned(), api_id: Endpoint::ISSUE.as_str().to_owned(), token: None, body: SecretText::new(body), continue_key: None, order_key: None }));
            }
            PhaseTarget::Authed { token, refresh } => {
                if !self.usable(id) {
                    return;
                }
                let already_authed = matches!(self.keys.get(&id).map(|entry| &entry.phase), Some(KeyPhase::Authed { .. }));
                if already_authed {
                    if let Some(entry) = self.keys.get_mut(&id)
                        && let KeyPhase::Authed { token: slot, refresh: refresh_slot, .. } = &mut entry.phase
                    {
                        *slot = token;
                        *refresh_slot = refresh;
                    }
                    return;
                }
                self.leave_phase(id, out);
                let ask = {
                    let Some(entry) = self.keys.get_mut(&id) else { return };
                    let ask = self.learn_account && entry.key.account_no.is_none();
                    entry.phase = KeyPhase::Authed { token, refresh, socket: SocketPhase::Opening, account: AccountPhase::Known };
                    ask
                };
                out.push(Output::WsOpen { key: id });
                if ask {
                    self.ask_account(now_ms, id, out);
                }
            }
        }
    }

    fn leave_phase(&mut self, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        match &entry.phase {
            KeyPhase::Parked(_) | KeyPhase::Backoff { .. } => {}
            KeyPhase::Issuing { call } => {
                self.pending.remove(call);
            }
            KeyPhase::Authed { refresh, socket, account, .. } => {
                if let TokenRefresh::Refreshing { call, .. } = refresh {
                    self.pending.remove(call);
                }
                if let AccountPhase::Asking { call: Some(call) } = account {
                    self.pending.remove(call);
                }
                if !matches!(socket, SocketPhase::Backoff { .. }) {
                    out.push(Output::WsClose { key: id });
                }
                entry.market.reset();
            }
        }
    }

    fn drain_key_queues(&mut self, now_ms: i64, id: KeyId, code: GatewayErrorCode, out: &mut Vec<Output>) {
        let mut kept_orders = Vec::with_capacity(self.queued.len());
        let mut drop_orders = Vec::new();
        for item in std::mem::take(&mut self.queued) {
            if item.1.key == id {
                drop_orders.push(item.1);
            } else {
                kept_orders.push(item);
            }
        }
        self.queued = kept_orders;
        for sent in drop_orders {
            self.unsent(sent.idempotency, code, out);
        }
        let mut kept_reads = Vec::with_capacity(self.queued_reads.len());
        let mut drop_reads = Vec::new();
        for item in std::mem::take(&mut self.queued_reads) {
            if item.1.key == id {
                drop_reads.push(item.1);
            } else {
                kept_reads.push(item);
            }
        }
        self.queued_reads = kept_reads;
        for read in drop_reads {
            if !matches!(read.purpose, Purpose::Account) {
                self.read_failed(now_ms, read, code, out);
            }
        }
    }

    pub(super) fn add_key(&mut self, now_ms: i64, id: KeyId, key: BrokerKey, out: &mut Vec<Output>) {
        if key.broker != Broker::Kiwoom {
            out.push(Output::Event(EngineEvent::Key { key: id, view: KeyView::Unsupported }));
            return;
        }
        if self.keys.contains_key(&id) {
            return;
        }
        self.keys.insert(id, Entry { key, phase: KeyPhase::Parked(ParkReason::Idle), shown: None, market: Market::default() });
        let plan = self.pool.add_key(id);
        self.apply_plan(now_ms, plan, out);
        if self.usable(id) {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        } else {
            let reason = self.park_reason_for(id);
            if let Some(entry) = self.keys.get_mut(&id) {
                entry.phase = KeyPhase::Parked(reason);
            }
        }
    }

    fn revoke_pending(&mut self, id: KeyId) {
        for pending in self.pending.values_mut() {
            match pending {
                Pending::Order(sent) if sent.key == id => sent.revoked = true,
                Pending::Read(read) if read.key == id => read.revoked = true,
                _ => {}
            }
        }
    }

    pub(super) fn remove_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if self.keys.contains_key(&id) {
            self.revoke_pending(id);
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
            self.keys.remove(&id);
        }
        let plan = self.pool.remove_key(id);
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn set_key_disabled(&mut self, now_ms: i64, id: KeyId, disabled: bool, out: &mut Vec<Output>) {
        let plan = self.pool.set_disabled(id, disabled);
        if disabled {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
        } else if self.keys.get(&id).is_some_and(|entry| matches!(entry.phase, KeyPhase::Parked(_))) {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn retry_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let plan = self.pool.unblock_key(id);
        self.apply_plan(now_ms, plan, out);
        self.enter(now_ms, id, PhaseTarget::Issue, out);
    }

    pub(super) fn reconnect(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let plan = self.pool.reconnect();
        self.apply_plan(now_ms, plan, out);
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
    }

    pub(super) fn halt(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::IpRegistrationNeeded), out);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::AuthBlocked }));
        }
        for (_, sent) in std::mem::take(&mut self.queued) {
            self.unsent(sent.idempotency, GatewayErrorCode::AuthBlocked, out);
        }
        for (_, read) in std::mem::take(&mut self.queued_reads) {
            if !matches!(read.purpose, Purpose::Account) {
                self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, out);
            }
        }
    }

    pub(super) fn block(&mut self, now_ms: i64, id: KeyId, reason: BlockReason, out: &mut Vec<Output>) {
        if !self.keys.contains_key(&id) {
            return;
        }
        let plan = self.pool.block_key(id, reason, now_ms);
        let park = match reason {
            BlockReason::InUseElsewhere => ParkReason::InUseElsewhere,
            BlockReason::TokenRejected => ParkReason::TokenRejected,
            BlockReason::TokenLost => ParkReason::TokenLost,
        };
        self.enter(now_ms, id, PhaseTarget::Parked(park), out);
        let state = if reason == BlockReason::InUseElsewhere { BrokerSessionState::KeyInUseElsewhere } else { BrokerSessionState::AuthBlocked };
        out.push(Output::Event(EngineEvent::Session { key: id, state }));
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn reject_ip(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if !self.keys.contains_key(&id) {
            return;
        }
        let plan = self.pool.ip_rejected(id, now_ms);
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn token_reply(&mut self, now_ms: i64, id: KeyId, call_id: u64, result: HttpResult, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let matches_call = match self.keys.get(&id).map(|entry| &entry.phase) {
            Some(KeyPhase::Issuing { call }) => *call == call_id,
            Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { call, .. }, .. }) => *call == call_id,
            _ => false,
        };
        if !matches_call {
            return;
        }
        let failure = match result {
            HttpResult::Answered { status, body, .. } => match judge(Endpoint::ISSUE, status, &body) {
                Ok(_) => match serde_json::from_str::<TokenResponse>(&body) {
                    Ok(issued) if !issued.token.is_empty() => {
                        let refresh = parse_kst_datetime(&issued.expires_dt).map_or(TokenRefresh::None, |time| {
                            let expires_ms = time.unix() * 1000;
                            TokenRefresh::Scheduled { at_ms: (expires_ms - TOKEN_REFRESH_MARGIN_MS).max(now_ms + self.retry_ms), expires_ms }
                        });
                        self.enter(now_ms, id, PhaseTarget::Authed { token: SecretText::new(issued.token), refresh }, out);
                        return;
                    }
                    _ => None,
                },
                Err(failure) => Some(failure),
            },
            HttpResult::Failed { .. } => None,
        };
        let still_valid_until = match self.keys.get(&id).map(|entry| &entry.phase) {
            Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { expires_ms, .. }, .. }) => Some(*expires_ms),
            _ => None,
        };
        let transient = !matches!(failure.as_ref().map(Failure::category), Some(Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate));
        if transient && let Some(expires_ms) = still_valid_until.filter(|expires_ms| now_ms + self.retry_ms < *expires_ms) {
            if let Some(entry) = self.keys.get_mut(&id)
                && let KeyPhase::Authed { refresh, .. } = &mut entry.phase
            {
                *refresh = TokenRefresh::Scheduled { at_ms: now_ms + self.retry_ms, expires_ms };
            }
            return;
        }
        match failure.as_ref().map(Failure::category) {
            Some(Category::AuthBlocked) if failure.as_ref().and_then(Failure::detail) == Some(CodeKey::Rest(8050)) => self.reject_ip(now_ms, id, out),
            Some(Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            _ if self.retry_token => self.enter(now_ms, id, PhaseTarget::Backoff { until: now_ms + self.retry_ms }, out),
            _ => self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Idle), out),
        }
    }

    pub(super) fn reopen_socket(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && matches!(socket, SocketPhase::Backoff { .. })
        {
            *socket = SocketPhase::Opening;
            out.push(Output::WsOpen { key: id });
        }
    }

    pub(super) fn close_authed_socket(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. })
        {
            out.push(Output::WsClose { key: id });
            entry.market.reset();
            *socket = SocketPhase::Backoff { until: now_ms + self.retry_ms };
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
        }
    }

    pub(super) fn ws_opened(&mut self, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        match &mut entry.phase {
            KeyPhase::Authed { token, socket: socket @ SocketPhase::Opening, .. } if usable => {
                *socket = SocketPhase::LoggingIn;
                out.push(Output::WsSend { key: id, text: SecretText::new(login_message(token.expose()).expose().to_owned()) });
            }
            KeyPhase::Authed { socket: SocketPhase::LoggingIn | SocketPhase::Registering | SocketPhase::Live, .. } if usable => {}
            _ => out.push(Output::WsClose { key: id }),
        }
    }

    pub(super) fn ws_closed(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. })
        {
            entry.market.reset();
            if usable {
                *socket = SocketPhase::Backoff { until: now_ms + self.retry_ms };
                out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
            }
        }
    }

    pub(super) fn ws_frame(&mut self, now_ms: i64, id: KeyId, text: &str, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get(&id) else { return };
        if !matches!(entry.phase, KeyPhase::Authed { socket: SocketPhase::LoggingIn | SocketPhase::Registering | SocketPhase::Live, .. }) {
            return;
        }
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
                _ => self.close_authed_socket(now_ms, id, out),
            }
            return;
        }
        let Some(entry) = self.keys.get_mut(&id) else { return };
        let KeyPhase::Authed { socket, .. } = &mut entry.phase else { return };
        match (control, *socket) {
            (WsControl::Login, SocketPhase::LoggingIn) => {
                *socket = SocketPhase::Registering;
                out.push(Output::WsSend { key: id, text: SecretText::new(account_reg_message()) });
            }
            (WsControl::Reg, SocketPhase::Registering) => {
                *socket = SocketPhase::Live;
                out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Connected }));
                self.pump_market(now_ms, id, out);
            }
            (WsControl::Reg | WsControl::Remove, SocketPhase::Live) if entry.market.acked(control) => self.pump_market(now_ms, id, out),
            _ => {}
        }
    }
}
