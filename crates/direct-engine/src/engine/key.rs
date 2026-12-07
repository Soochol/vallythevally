use broker_core::limit::{KIS_SENDS_PER_WINDOW, RateWindows};
use broker_core::seats::{BlockReason, KeyId, KeyState};
use contract::Broker;
use contract::envelope::BrokerKey;
use contract::gateway::{AccountUpdate, BrokerAccountRef, BrokerSessionState, GatewayErrorCode, OrderNo};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use domain::KstTime;
use kis_core::auth::{MIN_ISSUE_INTERVAL_MS, approval_request_body, parse_approval_response, parse_token_response, token_request_body};
use kis_core::error::{Category as KisCategory, judge_issue as kis_judge_issue};
use kis_core::wire::{KIS_APPROVAL_PATH, KIS_FILL_NOTICE_TR, KIS_TOKEN_PATH};
use kis_core::ws::{KisWsFrame, NoticeCipher, fill_notice_subscribe_message, parse_ws_frame as kis_parse_ws_frame};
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

const KIS_TOKEN_API_ID: &str = "oauth2_token";
const KIS_APPROVAL_API_ID: &str = "oauth2_approval";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ParkReason {
    Unsupported,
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
    Disabled,
    Approving { call: u64 },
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
    pub(super) windows: RateWindows,
    pub(super) kis_state: KeyState,
    pub(super) kis_approval: Option<SecretText>,
    pub(super) kis_cipher: Option<NoticeCipher>,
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
                    SocketPhase::Live if self.key.broker == Broker::Kiwoom => self.market.deadline_ms(),
                    SocketPhase::Live | SocketPhase::Disabled | SocketPhase::Approving { .. } | SocketPhase::Opening | SocketPhase::LoggingIn | SocketPhase::Registering => None,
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

fn non_empty_hts_id(key: &BrokerKey) -> Option<&str> {
    key.hts_id.as_deref().map(str::trim).filter(|id| !id.is_empty())
}

impl Engine {
    pub(super) fn set_host_capabilities(&mut self, now_ms: i64, kis: bool, out: &mut Vec<Output>) {
        if self.capabilities.kis == kis {
            return;
        }
        self.capabilities.kis = kis;
        let kis_ids: Vec<KeyId> = self.keys.iter().filter(|(_, entry)| entry.key.broker == Broker::Kis).map(|(id, _)| *id).collect();
        for id in kis_ids {
            if kis {
                if self.usable(id) {
                    self.enter(now_ms, id, PhaseTarget::Issue, out);
                } else {
                    let reason = self.park_reason_for(id);
                    self.enter(now_ms, id, PhaseTarget::Parked(reason), out);
                }
            } else {
                self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Unsupported), out);
            }
        }
    }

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
                let call = {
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
                    match entry.key.broker {
                        Broker::Kiwoom => {
                            let body = kiwoom_core::wire::issue_request_body(entry.key.app_key.expose(), entry.key.app_secret.expose());
                            HttpCall::kiwoom(call_id, Endpoint::ISSUE.path().to_owned(), Endpoint::ISSUE.as_str().to_owned(), None, SecretText::new(body), None, None)
                        }
                        Broker::Kis => {
                            let body = token_request_body(entry.key.app_key.expose(), entry.key.app_secret.expose());
                            HttpCall::kis_post(call_id, KIS_TOKEN_PATH.to_owned(), KIS_TOKEN_API_ID.to_owned(), None, Vec::new(), SecretText::new(body), None)
                        }
                    }
                };
                self.pending.insert(call_id, Pending::Token(id));
                out.push(Output::Http(call));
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
                let broker = match self.keys.get(&id) {
                    Some(entry) => entry.key.broker,
                    None => return,
                };
                match broker {
                    Broker::Kiwoom => {
                        let ask = {
                            let Some(entry) = self.keys.get_mut(&id) else { return };
                            let ask = self.learn_account && entry.key.account_no.is_none();
                            entry.phase = KeyPhase::Authed { token, refresh, socket: SocketPhase::Opening, account: AccountPhase::Known };
                            ask
                        };
                        out.push(Output::WsOpen { key: id, broker: Broker::Kiwoom });
                        if ask {
                            self.ask_account(now_ms, id, out);
                        }
                    }
                    Broker::Kis => {
                        let wants_socket = self.keys.get(&id).is_some_and(|entry| non_empty_hts_id(&entry.key).is_some());
                        if let Some(entry) = self.keys.get_mut(&id) {
                            entry.phase = KeyPhase::Authed { token, refresh, socket: SocketPhase::Disabled, account: AccountPhase::Known };
                        }
                        if wants_socket {
                            self.start_kis_approval(id, out);
                        }
                    }
                }
            }
        }
    }

    fn start_kis_approval(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let call_id = self.fresh_id();
        let body = {
            let Some(entry) = self.keys.get_mut(&id) else { return };
            let KeyPhase::Authed { socket, .. } = &mut entry.phase else { return };
            *socket = SocketPhase::Approving { call: call_id };
            entry.kis_approval = None;
            entry.kis_cipher = None;
            approval_request_body(entry.key.app_key.expose(), entry.key.app_secret.expose())
        };
        self.pending.insert(call_id, Pending::Approval(id));
        out.push(Output::Http(HttpCall::kis_post(call_id, KIS_APPROVAL_PATH.to_owned(), KIS_APPROVAL_API_ID.to_owned(), None, Vec::new(), SecretText::new(body), None)));
    }

    fn leave_phase(&mut self, id: KeyId, out: &mut Vec<Output>) {
        self.revoke_pending(id);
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
                if let SocketPhase::Approving { call } = socket {
                    self.pending.remove(call);
                }
                if !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. }) {
                    out.push(Output::WsClose { key: id });
                }
                entry.market.reset();
                entry.kis_approval = None;
                entry.kis_cipher = None;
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
        if self.keys.contains_key(&id) {
            return;
        }
        let broker = key.broker;
        let initially_disabled = self.pending_disabled.remove(&id);
        let initial_phase = if broker == Broker::Kis && !self.capabilities.kis { KeyPhase::Parked(ParkReason::Unsupported) } else { KeyPhase::Parked(ParkReason::Idle) };
        let windows = match broker {
            Broker::Kiwoom => RateWindows::default(),
            Broker::Kis => RateWindows::new(KIS_SENDS_PER_WINDOW),
        };
        let kis_state = if initially_disabled { KeyState::Disabled } else { KeyState::Active };
        self.keys.insert(id, Entry { key, phase: initial_phase, shown: None, market: Market::default(), windows, kis_state, kis_approval: None, kis_cipher: None });
        match broker {
            Broker::Kiwoom => {
                if initially_disabled {
                    let _ = self.pool.set_disabled(id, true);
                }
                let plan = self.pool.add_key(id);
                self.apply_plan(now_ms, plan, out);
            }
            Broker::Kis => {}
        }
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
        self.pending_disabled.remove(&id);
        let broker = self.keys.get(&id).map(|entry| entry.key.broker);
        if broker.is_some() {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
            self.keys.remove(&id);
        }
        if broker == Some(Broker::Kiwoom) || self.pool.key_state(&id).is_some() {
            let plan = self.pool.remove_key(id);
            self.apply_plan(now_ms, plan, out);
        }
    }

    pub(super) fn set_key_disabled(&mut self, now_ms: i64, id: KeyId, disabled: bool, out: &mut Vec<Output>) {
        match self.keys.get(&id).map(|entry| entry.key.broker) {
            None => {
                if disabled {
                    self.pending_disabled.insert(id);
                } else {
                    self.pending_disabled.remove(&id);
                }
            }
            Some(Broker::Kis) => {
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.kis_state = if disabled {
                        KeyState::Disabled
                    } else if entry.kis_state == KeyState::Disabled {
                        KeyState::Active
                    } else {
                        entry.kis_state
                    };
                }
                if disabled {
                    self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
                } else if !self.usable(id) {
                    let reason = self.park_reason_for(id);
                    self.enter(now_ms, id, PhaseTarget::Parked(reason), out);
                } else if self.keys.get(&id).is_some_and(|entry| matches!(entry.phase, KeyPhase::Parked(_))) {
                    self.enter(now_ms, id, PhaseTarget::Issue, out);
                }
            }
            Some(Broker::Kiwoom) => {
                let plan = self.pool.set_disabled(id, disabled);
                if disabled {
                    self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
                } else if self.keys.get(&id).is_some_and(|entry| matches!(entry.phase, KeyPhase::Parked(_))) {
                    self.enter(now_ms, id, PhaseTarget::Issue, out);
                }
                self.apply_plan(now_ms, plan, out);
            }
        }
    }

    pub(super) fn retry_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        match self.keys.get_mut(&id) {
            Some(entry) if entry.key.broker == Broker::Kis => {
                if matches!(entry.kis_state, KeyState::Blocked { .. }) {
                    entry.kis_state = KeyState::Active;
                }
                if self.usable(id) {
                    self.enter(now_ms, id, PhaseTarget::Issue, out);
                }
            }
            _ => {
                let plan = self.pool.unblock_key(id);
                self.apply_plan(now_ms, plan, out);
                self.enter(now_ms, id, PhaseTarget::Issue, out);
            }
        }
    }

    pub(super) fn reconnect(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let plan = self.pool.reconnect();
        self.apply_plan(now_ms, plan, out);
        let ids: Vec<KeyId> = self.keys.iter().filter(|(_, entry)| entry.key.broker == Broker::Kiwoom).map(|(id, _)| *id).collect();
        for id in ids {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
    }

    pub(super) fn halt(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let ids: Vec<KeyId> = self.keys.iter().filter(|(_, entry)| entry.key.broker == Broker::Kiwoom).map(|(id, _)| *id).collect();
        for id in ids {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::IpRegistrationNeeded), out);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::AuthBlocked }));
        }
        let mut kept_orders = Vec::with_capacity(self.queued.len());
        let mut drop_orders = Vec::new();
        for item in std::mem::take(&mut self.queued) {
            if self.keys.get(&item.1.key).is_none_or(|entry| entry.key.broker == Broker::Kiwoom) {
                drop_orders.push(item.1);
            } else {
                kept_orders.push(item);
            }
        }
        self.queued = kept_orders;
        for sent in drop_orders {
            self.unsent(sent.idempotency, GatewayErrorCode::AuthBlocked, out);
        }
        let mut kept_reads = Vec::with_capacity(self.queued_reads.len());
        let mut drop_reads = Vec::new();
        for item in std::mem::take(&mut self.queued_reads) {
            if self.keys.get(&item.1.key).is_none_or(|entry| entry.key.broker == Broker::Kiwoom) {
                drop_reads.push(item.1);
            } else {
                kept_reads.push(item);
            }
        }
        self.queued_reads = kept_reads;
        for read in drop_reads {
            if !matches!(read.purpose, Purpose::Account) {
                self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, out);
            }
        }
    }

    pub(super) fn block(&mut self, now_ms: i64, id: KeyId, reason: BlockReason, out: &mut Vec<Output>) {
        let Some(broker) = self.keys.get(&id).map(|entry| entry.key.broker) else { return };
        let park = match reason {
            BlockReason::InUseElsewhere => ParkReason::InUseElsewhere,
            BlockReason::TokenRejected => ParkReason::TokenRejected,
            BlockReason::TokenLost => ParkReason::TokenLost,
        };
        let state = if reason == BlockReason::InUseElsewhere { BrokerSessionState::KeyInUseElsewhere } else { BrokerSessionState::AuthBlocked };
        match broker {
            Broker::Kiwoom => {
                let plan = self.pool.block_key(id, reason, now_ms);
                self.enter(now_ms, id, PhaseTarget::Parked(park), out);
                out.push(Output::Event(EngineEvent::Session { key: id, state }));
                self.apply_plan(now_ms, plan, out);
            }
            Broker::Kis => {
                if let Some(entry) = self.keys.get_mut(&id)
                    && entry.kis_state == KeyState::Active
                {
                    entry.kis_state = KeyState::Blocked { reason, since_ms: now_ms };
                }
                self.enter(now_ms, id, PhaseTarget::Parked(park), out);
                out.push(Output::Event(EngineEvent::Session { key: id, state }));
            }
        }
    }

    pub(super) fn reject_ip(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if !self.keys.get(&id).is_some_and(|entry| entry.key.broker == Broker::Kiwoom) {
            return;
        }
        let plan = self.pool.ip_rejected(id, now_ms);
        self.apply_plan(now_ms, plan, out);
    }

    pub(super) fn token_reply(&mut self, now_ms: i64, id: KeyId, call_id: u64, result: HttpResult, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let (broker, matches_call) = match self.keys.get(&id) {
            Some(entry) => {
                let matches_call = match &entry.phase {
                    KeyPhase::Issuing { call } => *call == call_id,
                    KeyPhase::Authed { refresh: TokenRefresh::Refreshing { call, .. }, .. } => *call == call_id,
                    _ => false,
                };
                (entry.key.broker, matches_call)
            }
            None => return,
        };
        if !matches_call {
            return;
        }
        match broker {
            Broker::Kiwoom => self.kiwoom_token_reply(now_ms, id, result, out),
            Broker::Kis => self.kis_token_reply(now_ms, id, result, out),
        }
    }

    fn kiwoom_token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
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

    fn kis_token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
        let failure = match result {
            HttpResult::Answered { status, body, .. } => match kis_judge_issue(status, &body) {
                None => match parse_token_response(&body, now_ms) {
                    Some(issued) => {
                        let refresh = TokenRefresh::Scheduled {
                            at_ms: (issued.expires_ms - TOKEN_REFRESH_MARGIN_MS).max(now_ms + self.retry_ms),
                            expires_ms: issued.expires_ms,
                        };
                        self.enter(now_ms, id, PhaseTarget::Authed { token: SecretText::new(issued.token().expose().clone()), refresh }, out);
                        return;
                    }
                    None => None,
                },
                Some(failure) => Some(failure),
            },
            HttpResult::Failed { .. } => None,
        };
        let category = failure.as_ref().map(|failure| failure.category());
        let delay_ms = if category == Some(KisCategory::IssueLimited) { MIN_ISSUE_INTERVAL_MS } else { self.retry_ms };
        let still_valid_until = match self.keys.get(&id).map(|entry| &entry.phase) {
            Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { expires_ms, .. }, .. }) => Some(*expires_ms),
            _ => None,
        };
        let transient = !matches!(category, Some(KisCategory::AuthBlocked | KisCategory::TokenInvalid));
        if transient && let Some(expires_ms) = still_valid_until.filter(|expires_ms| now_ms + delay_ms < *expires_ms) {
            if let Some(entry) = self.keys.get_mut(&id)
                && let KeyPhase::Authed { refresh, .. } = &mut entry.phase
            {
                *refresh = TokenRefresh::Scheduled { at_ms: now_ms + delay_ms, expires_ms };
            }
            return;
        }
        match category {
            Some(KisCategory::AuthBlocked | KisCategory::TokenInvalid) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            _ if self.retry_token => self.enter(now_ms, id, PhaseTarget::Backoff { until: now_ms + delay_ms }, out),
            _ => self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Idle), out),
        }
    }

    pub(super) fn approval_reply(&mut self, now_ms: i64, id: KeyId, call_id: u64, result: HttpResult, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let waiting = matches!(self.keys.get(&id).map(|entry| &entry.phase), Some(KeyPhase::Authed { socket: SocketPhase::Approving { call }, .. }) if *call == call_id);
        if !waiting {
            return;
        }
        let failure = match result {
            HttpResult::Answered { status, body, .. } => match kis_judge_issue(status, &body) {
                None => match parse_approval_response(&body) {
                    Some(approval) => {
                        if let Some(entry) = self.keys.get_mut(&id)
                            && let KeyPhase::Authed { socket, .. } = &mut entry.phase
                        {
                            entry.kis_approval = Some(SecretText::new(approval.expose().clone()));
                            *socket = SocketPhase::Opening;
                            out.push(Output::WsOpen { key: id, broker: Broker::Kis });
                        }
                        return;
                    }
                    None => None,
                },
                Some(failure) => Some(failure),
            },
            HttpResult::Failed { .. } => None,
        };
        let category = failure.as_ref().map(|failure| failure.category());
        match category {
            Some(KisCategory::AuthBlocked | KisCategory::TokenInvalid) => self.block(now_ms, id, BlockReason::TokenRejected, out),
            _ => {
                let delay_ms = if category == Some(KisCategory::IssueLimited) { MIN_ISSUE_INTERVAL_MS } else { self.retry_ms };
                if let Some(entry) = self.keys.get_mut(&id)
                    && let KeyPhase::Authed { socket, .. } = &mut entry.phase
                {
                    *socket = SocketPhase::Backoff { until: now_ms + delay_ms };
                    out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
                }
            }
        }
    }

    pub(super) fn reopen_socket(&mut self, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let broker = match self.keys.get(&id) {
            Some(entry) if matches!(entry.phase, KeyPhase::Authed { socket: SocketPhase::Backoff { .. }, .. }) => entry.key.broker,
            _ => return,
        };
        match broker {
            Broker::Kiwoom => {
                if let Some(entry) = self.keys.get_mut(&id)
                    && let KeyPhase::Authed { socket, .. } = &mut entry.phase
                {
                    *socket = SocketPhase::Opening;
                    out.push(Output::WsOpen { key: id, broker: Broker::Kiwoom });
                }
            }
            Broker::Kis => self.start_kis_approval(id, out),
        }
    }

    pub(super) fn close_authed_socket(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. })
        {
            out.push(Output::WsClose { key: id });
            entry.market.reset();
            entry.kis_approval = None;
            entry.kis_cipher = None;
            *socket = SocketPhase::Backoff { until: now_ms + self.retry_ms };
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
        }
    }

    pub(super) fn ws_opened(&mut self, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        match (&entry.key.broker, &mut entry.phase) {
            (Broker::Kiwoom, KeyPhase::Authed { token, socket: socket @ SocketPhase::Opening, .. }) if usable => {
                *socket = SocketPhase::LoggingIn;
                out.push(Output::WsSend { key: id, text: SecretText::new(login_message(token.expose()).expose().to_owned()) });
            }
            (Broker::Kis, KeyPhase::Authed { socket: socket @ SocketPhase::Opening, .. }) if usable => {
                let message = entry
                    .kis_approval
                    .as_ref()
                    .zip(non_empty_hts_id(&entry.key))
                    .map(|(approval, hts_id)| fill_notice_subscribe_message(approval.expose(), hts_id));
                match message {
                    Some(text) => {
                        *socket = SocketPhase::Registering;
                        out.push(Output::WsSend { key: id, text: SecretText::new(text.expose().to_owned()) });
                    }
                    None => out.push(Output::WsClose { key: id }),
                }
            }
            (_, KeyPhase::Authed { socket: SocketPhase::LoggingIn | SocketPhase::Registering | SocketPhase::Live, .. }) if usable => {}
            _ => out.push(Output::WsClose { key: id }),
        }
    }

    pub(super) fn ws_closed(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. })
        {
            entry.market.reset();
            entry.kis_approval = None;
            entry.kis_cipher = None;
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
        match entry.key.broker {
            Broker::Kiwoom => {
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
            Broker::Kis => self.kis_ws_frame(now_ms, id, text, out),
        }
    }

    fn kis_ws_frame(&mut self, now_ms: i64, id: KeyId, text: &str, out: &mut Vec<Output>) {
        let frame = {
            let Some(entry) = self.keys.get(&id) else { return };
            kis_parse_ws_frame(text, entry.kis_cipher.as_ref())
        };
        match frame {
            KisWsFrame::Ping => out.push(Output::WsSend { key: id, text: SecretText::new(text.to_owned()) }),
            KisWsFrame::Registered { tr_id, cipher, .. } if tr_id == KIS_FILL_NOTICE_TR => {
                let Some(entry) = self.keys.get_mut(&id) else { return };
                if cipher.is_some() {
                    entry.kis_cipher = cipher;
                }
                if let KeyPhase::Authed { socket, .. } = &mut entry.phase
                    && *socket == SocketPhase::Registering
                {
                    *socket = SocketPhase::Live;
                    out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Connected }));
                }
            }
            KisWsFrame::Rejected { failure, .. } => match failure.category() {
                KisCategory::InUseElsewhere => self.block(now_ms, id, BlockReason::InUseElsewhere, out),
                KisCategory::AuthBlocked | KisCategory::TokenInvalid => self.block(now_ms, id, BlockReason::TokenRejected, out),
                _ => self.close_authed_socket(now_ms, id, out),
            },
            KisWsFrame::Notices(notices) => {
                let Some(account) = self.keys.get(&id).and_then(|entry| entry.key.account_no.clone()) else { return };
                let target = BrokerAccountRef { broker: Broker::Kis, broker_account: account };
                for notice in notices.iter().filter(|notice| notice.matches_account(&target)) {
                    let order_no = OrderNo::parse(&notice.order_no).ok();
                    self.book.wake_account(&target, order_no.as_ref(), now_ms);
                    out.push(Output::Event(EngineEvent::Account { target: target.clone(), update: AccountUpdate::OrderChanged { order_no, filled_quantity: notice.quantity } }));
                }
            }
            KisWsFrame::Registered { .. } | KisWsFrame::Undecryptable | KisWsFrame::Other => {}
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
