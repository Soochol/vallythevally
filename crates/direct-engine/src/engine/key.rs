use std::collections::{HashMap, HashSet};

use broker_core::limit::RateWindows;
use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::BrokerKey;
use contract::gateway::{AccountUpdate, BrokerAccountRef, BrokerSessionState, BuyingPower, CreditBuyingPower, GatewayErrorCode, OrderNo};
use contract::secret::SecretText;
use domain::KstTime;
use kis_core::auth::{MIN_ISSUE_INTERVAL_MS, approval_request_body, parse_approval_response, parse_token_response, token_request_body};
use kis_core::error::{Category as KisCategory, judge_issue as kis_judge_issue};
use kis_core::wire::{KIS_APPROVAL_PATH, KIS_FILL_NOTICE_TR, KIS_TOKEN_PATH};
use kis_core::ws::{KisWsFrame, NoticeCipher, fill_notice_subscribe_message, parse_ws_frame as kis_parse_ws_frame};
use kiwoom_core::api_id::Endpoint;
use kiwoom_core::error::{Category, CodeKey, Failure, judge};
use kiwoom_core::realtime::{RealItem, quote_data, to_market_data};
use kiwoom_core::wire::{AccountKind, TokenResponse, WsControl, account_reg_message, parse_kst_datetime};
use kiwoom_core::ws::{AccountFrame, WsFrame, login_message, parse_ws_frame};
use toss_core::auth::{parse_token_response as toss_parse_token_response, token_request_body as toss_token_request_body};
use toss_core::error::{TossErrorCategory, classify_http_error as toss_classify_http_error, classify_ws_error as toss_classify_ws_error};
use toss_core::wire::TOSS_TOKEN_PATH;
use toss_core::ws::{TossWsFrame, parse_ws_frame as toss_parse_ws_frame};

use crate::call::{HttpCall, HttpHeader, HttpResult, Output};
use crate::event::{EngineEvent, KeyView};
use crate::market::{Market, Refusal};
use crate::toss_market::TossWsSession;

use super::origin::OriginShelf;
use super::reads::Purpose;
use super::{Engine, Pending, REFUSED_SYMBOL_RETRY_MS, TOKEN_REFRESH_MARGIN_MS};

const KIS_TOKEN_API_ID: &str = "oauth2_token";
const KIS_APPROVAL_API_ID: &str = "oauth2_approval";
const TOSS_TOKEN_API_ID: &str = "oauth2_token";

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

#[derive(Clone, Copy)]
pub(super) enum Drain {
    Key(KeyId),
    IpScoped,
}

#[derive(Clone, Copy)]
pub(super) enum BuyingPowerState {
    Fresh(BuyingPower),
    Deducted { cash_won: u64 },
    NeedsRefresh,
}

pub(super) struct Entry {
    pub(super) key: BrokerKey,
    pub(super) phase: KeyPhase,
    pub(super) shown: Option<KeyView>,
    pub(super) market: Market,
    pub(super) toss_ws: TossWsSession,
    pub(super) toss_account_seq: Option<i64>,
    pub(super) windows: RateWindows,
    pub(super) origins: OriginShelf,
    pub(super) buying_powers: HashMap<SymbolCode, BuyingPowerState>,
    pub(super) order_accept_seq: u64,
    pub(super) credit_buying_powers: HashMap<SymbolCode, CreditBuyingPower>,
    pub(super) kis_credit_orders: HashSet<OrderNo>,
    pub(super) kis_approval: Option<SecretText>,
    pub(super) kis_cipher: Option<NoticeCipher>,
}

impl Entry {
    pub(super) fn deduct_buying_power(&mut self, spent: u64, symbol: &SymbolCode) {
        self.order_accept_seq = self.order_accept_seq.wrapping_add(1);
        for state in self.buying_powers.values_mut() {
            match state {
                BuyingPowerState::Fresh(power) => {
                    *state = BuyingPowerState::Deducted { cash_won: power.cash_won.saturating_sub(spent) };
                }
                BuyingPowerState::Deducted { cash_won } => {
                    *cash_won = cash_won.saturating_sub(spent);
                }
                BuyingPowerState::NeedsRefresh => {}
            }
        }
        self.credit_buying_powers.remove(symbol);
    }

    pub(super) fn invalidate_buying_power(&mut self) {
        self.order_accept_seq = self.order_accept_seq.wrapping_add(1);
        for state in self.buying_powers.values_mut() {
            *state = BuyingPowerState::NeedsRefresh;
        }
        self.credit_buying_powers.clear();
    }

    pub(super) fn clear_buying_power(&mut self) {
        self.order_accept_seq = self.order_accept_seq.wrapping_add(1);
        self.buying_powers.clear();
        self.credit_buying_powers.clear();
    }

    fn reset_socket_state(&mut self) {
        self.market.reset();
        self.toss_ws.reset();
        self.origins = OriginShelf::default();
        self.invalidate_buying_power();
        self.kis_approval = None;
        self.kis_cipher = None;
    }

    pub(super) fn socket_is_live(&self) -> bool {
        matches!(self.phase, KeyPhase::Authed { socket: SocketPhase::Live, .. })
    }

    pub(super) fn socket_timed_out(&self, now_ms: i64) -> bool {
        match self.key.broker {
            Broker::Kiwoom => self.market.timed_out(now_ms),
            Broker::Toss => self.toss_ws.timed_out(now_ms),
            Broker::Kis => false,
        }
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
                    SocketPhase::Live if self.key.broker == Broker::Toss => self.toss_ws.next_wake_ms(),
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
                self.drain_queues(now_ms, Drain::Key(id), fail_code, out);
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
                self.drain_queues(now_ms, Drain::Key(id), GatewayErrorCode::NotConnected, out);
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
                if action && self.keys.get(&id).is_some_and(|entry| entry.key.broker == Broker::Toss) {
                    self.spoil_open_listings(id, None);
                }
                let call_id = self.fresh_id();
                let mut close_toss_ws = false;
                let call = {
                    let Some(entry) = self.keys.get_mut(&id) else { return };
                    if action {
                        if let KeyPhase::Authed { refresh, socket, .. } = &mut entry.phase
                            && let TokenRefresh::Scheduled { expires_ms, .. } = *refresh
                        {
                            *refresh = TokenRefresh::Refreshing { call: call_id, expires_ms };
                            if entry.key.broker == Broker::Toss {
                                if !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. }) {
                                    close_toss_ws = true;
                                }
                                *socket = SocketPhase::Disabled;
                                entry.toss_ws.reset();
                            }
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
                        Broker::Toss => {
                            let body = toss_token_request_body(entry.key.app_key.expose(), entry.key.app_secret.expose());
                            let headers = vec![HttpHeader::new("Content-Type", "application/x-www-form-urlencoded")];
                            HttpCall::toss_post(call_id, TOSS_TOKEN_PATH.to_owned(), TOSS_TOKEN_API_ID.to_owned(), None, headers, SecretText::new(body), None)
                        }
                    }
                };
                if close_toss_ws {
                    out.push(Output::WsClose { key: id });
                }
                self.pending.insert(call_id, Pending::Token(id));
                out.push(Output::Http(call));
            }
            PhaseTarget::Authed { token, refresh } => {
                if !self.usable(id) {
                    return;
                }
                let already_authed = matches!(self.keys.get(&id).map(|entry| &entry.phase), Some(KeyPhase::Authed { .. }));
                if already_authed {
                    let mut reopen_toss = None;
                    let mut close_toss_ws = false;
                    let mut ask_toss_account = false;
                    if let Some(entry) = self.keys.get_mut(&id)
                        && let KeyPhase::Authed { token: slot, refresh: refresh_slot, socket, .. } = &mut entry.phase
                    {
                        *slot = token.clone();
                        *refresh_slot = refresh;
                        if entry.key.broker == Broker::Toss {
                            if entry.toss_account_seq.is_some() {
                                if !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. }) {
                                    close_toss_ws = true;
                                }
                                entry.toss_ws.reset();
                                *socket = SocketPhase::Opening;
                                reopen_toss = Some(token);
                            } else {
                                ask_toss_account = true;
                            }
                        }
                    }
                    if close_toss_ws {
                        out.push(Output::WsClose { key: id });
                    }
                    if let Some(ws_token) = reopen_toss {
                        out.push(Output::WsOpen { key: id, broker: Broker::Toss, token: Some(ws_token) });
                    } else if ask_toss_account {
                        self.ask_account(now_ms, id, out);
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
                        out.push(Output::WsOpen { key: id, broker: Broker::Kiwoom, token: None });
                        if ask {
                            self.ask_account(now_ms, id, out);
                        }
                        self.drain_market_queue(now_ms, out);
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
                    Broker::Toss => {
                        let has_seq = self.keys.get(&id).is_some_and(|entry| entry.toss_account_seq.is_some());
                        let ws_token = token.clone();
                        if let Some(entry) = self.keys.get_mut(&id) {
                            let socket = if has_seq { SocketPhase::Opening } else { SocketPhase::Disabled };
                            entry.phase = KeyPhase::Authed { token, refresh, socket, account: AccountPhase::Known };
                        }
                        if has_seq {
                            out.push(Output::WsOpen { key: id, broker: Broker::Toss, token: Some(ws_token) });
                        } else {
                            self.ask_account(now_ms, id, out);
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
                entry.reset_socket_state();
            }
        }
        entry.clear_buying_power();
        entry.kis_credit_orders.clear();
    }

    pub(super) fn drain_queues(&mut self, now_ms: i64, scope: Drain, code: GatewayErrorCode, out: &mut Vec<Output>) {
        let states = &self.states;
        let covers = |id: KeyId| match scope {
            Drain::Key(key) => id == key,
            Drain::IpScoped => states.ip_scoped(id),
        };
        let (drop_orders, kept_orders): (Vec<_>, Vec<_>) = std::mem::take(&mut self.queued).into_iter().partition(|(_, sent)| covers(sent.key));
        let (drop_reads, kept_reads): (Vec<_>, Vec<_>) = std::mem::take(&mut self.queued_reads).into_iter().partition(|(_, read)| covers(read.key));
        self.queued = kept_orders;
        self.queued_reads = kept_reads;
        for (_, sent) in drop_orders {
            self.drop_queued_order(sent, code, out);
        }
        for (_, read) in drop_reads {
            if !matches!(read.purpose, Purpose::Account) {
                self.read_failed(now_ms, read, code, None, out);
            }
        }
        self.drain_market_queues(now_ms, scope, out);
    }

    fn revoke_pending(&mut self, id: KeyId) {
        for pending in self.pending.values_mut() {
            match pending {
                Pending::Order(sent) if sent.key == id => sent.revoked = true,
                Pending::IdempotentRetry(retry) if retry.owner == id => retry.revoked = true,
                Pending::Read(read) if read.key == id => read.revoked = true,
                _ => {}
            }
        }
    }

    pub(super) fn reissue_expired_token(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        self.leave_phase(id, out);
        if let Some(entry) = self.keys.get_mut(&id) {
            entry.phase = KeyPhase::Parked(ParkReason::Idle);
        }
        self.enter(now_ms, id, PhaseTarget::Issue, out);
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
            Broker::Toss => self.toss_token_reply(now_ms, id, result, out),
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

    fn toss_token_reply(&mut self, now_ms: i64, id: KeyId, result: HttpResult, out: &mut Vec<Output>) {
        let failure = match result {
            HttpResult::Answered { status, body, .. } if (200..300).contains(&status) => match toss_parse_token_response(&body, now_ms) {
                Ok(issued) => {
                    let refresh = TokenRefresh::Scheduled {
                        at_ms: (issued.expires_at_ms - TOKEN_REFRESH_MARGIN_MS).max(now_ms + self.retry_ms),
                        expires_ms: issued.expires_at_ms,
                    };
                    self.enter(now_ms, id, PhaseTarget::Authed { token: SecretText::new(issued.access_token().to_owned()), refresh }, out);
                    return;
                }
                Err(err) => Some(err),
            },
            HttpResult::Answered { status, body, .. } => Some(toss_classify_http_error(status, &body)),
            HttpResult::Failed { .. } => None,
        };
        let category = failure.as_ref().map(|err| err.category);
        let delay_ms = failure.as_ref().and_then(|err| err.retry_after_ms).filter(|&ms| ms > 0).unwrap_or(self.retry_ms);
        let still_valid_until = match self.keys.get(&id).map(|entry| &entry.phase) {
            Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { expires_ms, .. }, .. }) => Some(*expires_ms),
            _ => None,
        };
        let transient = !matches!(category, Some(TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked | TossErrorCategory::AuthRevoked));
        if transient && let Some(expires_ms) = still_valid_until.filter(|expires_ms| now_ms + delay_ms < *expires_ms) {
            if let Some(entry) = self.keys.get_mut(&id)
                && let KeyPhase::Authed { refresh, .. } = &mut entry.phase
            {
                *refresh = TokenRefresh::Scheduled { at_ms: now_ms + delay_ms, expires_ms };
            }
            return;
        }
        match category {
            Some(TossErrorCategory::AuthRevoked) => self.block(now_ms, id, BlockReason::TokenLost, out),
            Some(TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked) => self.block(now_ms, id, BlockReason::TokenRejected, out),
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
                            out.push(Output::WsOpen { key: id, broker: Broker::Kis, token: None });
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
                    out.push(Output::WsOpen { key: id, broker: Broker::Kiwoom, token: None });
                }
            }
            Broker::Kis => self.start_kis_approval(id, out),
            Broker::Toss => {
                if let Some(entry) = self.keys.get_mut(&id)
                    && entry.toss_account_seq.is_some()
                    && let KeyPhase::Authed { token, socket, .. } = &mut entry.phase
                {
                    *socket = SocketPhase::Opening;
                    out.push(Output::WsOpen { key: id, broker: Broker::Toss, token: Some(token.clone()) });
                }
            }
        }
    }

    pub(super) fn close_authed_socket(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        self.spoil_open_listings(id, None);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. })
        {
            *socket = SocketPhase::Backoff { until: now_ms + self.retry_ms };
            out.push(Output::WsClose { key: id });
            entry.reset_socket_state();
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
        }
    }

    pub(super) fn ws_opened(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let usable = self.usable(id);
        let mut flush_toss = false;
        {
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
                (Broker::Toss, KeyPhase::Authed { socket: socket @ SocketPhase::Opening, .. }) if usable => {
                    *socket = SocketPhase::Live;
                    entry.toss_ws.set_account_seq(entry.toss_account_seq);
                    out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Connected }));
                    flush_toss = true;
                }
                (_, KeyPhase::Authed { socket: SocketPhase::LoggingIn | SocketPhase::Registering | SocketPhase::Live, .. }) if usable => {}
                _ => out.push(Output::WsClose { key: id }),
            }
        }
        if flush_toss {
            self.pump_toss_ws(now_ms, id, out);
        }
    }

    pub(super) fn ws_closed(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        self.spoil_open_listings(id, None);
        let usable = self.usable(id);
        let Some(entry) = self.keys.get_mut(&id) else { return };
        if let KeyPhase::Authed { socket, .. } = &mut entry.phase
            && !matches!(socket, SocketPhase::Backoff { .. } | SocketPhase::Disabled | SocketPhase::Approving { .. })
        {
            if usable {
                *socket = SocketPhase::Backoff { until: now_ms + self.retry_ms };
                out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::Reconnecting }));
            }
            entry.reset_socket_state();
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
            Broker::Toss => self.toss_ws_frame(now_ms, id, text, out),
        }
    }

    fn toss_ws_frame(&mut self, now_ms: i64, id: KeyId, text: &str, out: &mut Vec<Output>) {
        match toss_parse_ws_frame(text) {
            TossWsFrame::Pong => {
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.toss_ws.on_pong(now_ms);
                }
            }
            TossWsFrame::Subscriptions { .. } | TossWsFrame::Other => {}
            TossWsFrame::Error { code, message } => match toss_classify_ws_error(&code, &message).category {
                TossErrorCategory::AuthRevoked => {
                    let refreshing = matches!(
                        self.keys.get(&id).map(|entry| &entry.phase),
                        Some(KeyPhase::Authed { refresh: TokenRefresh::Refreshing { .. }, .. })
                    );
                    if !refreshing {
                        self.block(now_ms, id, BlockReason::TokenLost, out);
                    }
                }
                TossErrorCategory::RateLimited => {
                    if let Some(entry) = self.keys.get_mut(&id) {
                        entry.toss_ws.on_rate_limited(now_ms);
                    }
                }
                TossErrorCategory::Transient => self.close_authed_socket(now_ms, id, out),
                _ => {}
            },
            TossWsFrame::PersonalOrder(ev) => {
                let account = self.keys.get(&id).and_then(|entry| {
                    let seq_matches = ev.account_seq.parse::<i64>().ok() == entry.toss_account_seq;
                    seq_matches.then(|| entry.key.account_no.clone()).flatten()
                });
                let Some(account) = account else { return };
                let target = BrokerAccountRef { broker: Broker::Toss, broker_account: account };
                self.book.wake_account(&target, Some(&ev.order_id), now_ms);
                if let Some(entry) = self.keys.get_mut(&id) {
                    entry.invalidate_buying_power();
                }
                out.push(Output::Event(EngineEvent::Account { target, update: ev.to_account_update() }));
            }
            TossWsFrame::Trade(tick) => {
                out.push(Output::Event(EngineEvent::Market { key: id, data: tick.to_market_data(0) }));
            }
            TossWsFrame::OrderBook(book) => {
                out.push(Output::Event(EngineEvent::Market { key: id, data: vec![book.to_market_data(now_ms)] }));
            }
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
                    self.forget_origin(id, order_no.as_ref());
                    if let Some(entry) = self.keys.get_mut(&id) {
                        entry.invalidate_buying_power();
                    }
                    out.push(Output::Event(EngineEvent::Account { target: target.clone(), update: AccountUpdate::OrderChanged { order_no, filled_quantity: notice.quantity, order: None } }));
                }
            }
            KisWsFrame::Registered { .. } | KisWsFrame::Undecryptable | KisWsFrame::Other => {}
        }
    }

    fn market_items(&self, now_ms: i64, id: KeyId, items: &[RealItem], out: &mut Vec<Output>) {
        let received_at = KstTime::from_unix(now_ms.div_euclid(1000));
        let mut data = Vec::with_capacity(items.len());
        for item in items {
            data.extend(to_market_data(item, received_at));
            if let RealItem::Trade(tick) = item {
                data.extend(quote_data(tick, received_at));
            }
        }
        if !data.is_empty() {
            out.push(Output::Event(EngineEvent::Market { key: id, data }));
        }
    }

    fn account_frames(&mut self, now_ms: i64, id: KeyId, frames: &[AccountFrame], out: &mut Vec<Output>) {
        let Some(account) = self.keys.get(&id).and_then(|entry| entry.key.account_no.clone()) else { return };
        let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account };
        for frame in frames.iter().filter(|frame| frame.is_for(target.broker_account.as_str())) {
            let update = match frame.kind {
                AccountKind::Balance => {
                    if let Some(entry) = self.keys.get_mut(&id) {
                        entry.invalidate_buying_power();
                    }
                    AccountUpdate::BalanceChanged { holding: frame.holding.clone() }
                }
                AccountKind::OrderFill => {
                    let order_no = frame.fill.as_ref().and_then(|fill| fill.order_no.as_deref()).and_then(|text| OrderNo::parse(text).ok());
                    self.book.wake_account(&target, order_no.as_ref(), now_ms);
                    let named_order_no = order_no.clone().or_else(|| frame.order.as_ref().map(|order| order.order_no.clone()));
                    self.forget_origin(id, named_order_no.as_ref());
                    if let Some(original) = frame.order.as_ref().and_then(|order| order.original_order_no.as_ref()) {
                        self.forget_origin(id, Some(original));
                    }
                    if let Some(entry) = self.keys.get_mut(&id) {
                        entry.invalidate_buying_power();
                    }
                    AccountUpdate::OrderChanged { order_no, filled_quantity: frame.fill.as_ref().and_then(|fill| fill.quantity), order: frame.order.clone() }
                }
            };
            out.push(Output::Event(EngineEvent::Account { target: target.clone(), update }));
        }
    }

    fn market_control_refused(&mut self, now_ms: i64, id: KeyId, control: WsControl, rate_limited: bool, out: &mut Vec<Output>) {
        let refusal = self.keys.get_mut(&id).filter(|entry| entry.socket_is_live()).map(|entry| entry.market.refused(control, rate_limited, now_ms));
        match refusal {
            Some(Refusal::ResendLater) => {}
            Some(Refusal::GaveUp(symbols)) => {
                let plan = self.states.refuse(id, &symbols, now_ms + REFUSED_SYMBOL_RETRY_MS);
                self.apply_plan(now_ms, plan, out);
                self.pump_market(now_ms, id, out);
            }
            Some(Refusal::Unexpected) | None => self.close_authed_socket(now_ms, id, out),
        }
    }

    fn ws_ack(&mut self, now_ms: i64, id: KeyId, control: WsControl, rejection: Option<(Category, Option<u16>)>, out: &mut Vec<Output>) {
        if let Some((category, detail)) = rejection {
            match category {
                Category::AuthBlocked if detail == Some(8050) => self.reject_ip(now_ms, id, out),
                Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate => self.block(now_ms, id, BlockReason::TokenRejected, out),
                _ => self.market_control_refused(now_ms, id, control, category == Category::RateLimit, out),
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
