use std::collections::HashSet;

use broker_core::account::kst_day_text;
use broker_core::judge::judge as judge_placed;
use broker_core::limit::Priority;
use broker_core::reconcile::{ProbeDecision, apply_verdict};
use broker_core::seats::{BlockReason, KeyId, PoolStatus};
use contract::Broker;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OpenOrder, OrderCommand, OrderPrice};
use contract::secret::SecretText;
use kiwoom_core::account::{KIWOOM_ACCOUNT_NUMBER_BODY, KIWOOM_BALANCE_BODY, KIWOOM_OPEN_ORDERS_BODY, KiwoomAccountNumber, KiwoomBalancePage, KiwoomBuyingPage, KiwoomFillsPage, KiwoomOpenOrdersPage, kiwoom_balance, kiwoom_buying_power, kiwoom_buying_power_body, kiwoom_fills, kiwoom_fills_body, kiwoom_holdings, kiwoom_open_orders, kiwoom_order_origins};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, CodeKey, judge};
use kiwoom_core::order::{amend_request, cancel_request};
use serde::de::DeserializeOwned;

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::AccountQuery;
use crate::event::EngineEvent;

use super::key::{AccountPhase, KeyPhase};
use super::orders::Outbound;
use super::view::failed;
use super::{Engine, MAX_READ_PAGES, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) struct Read {
    pub(super) key: KeyId,
    pub(super) api: TradingApiId,
    pub(super) body: String,
    pub(super) cursor: Option<String>,
    pub(super) bodies: Vec<String>,
    pub(super) seen: HashSet<String>,
    pub(super) resends: u8,
    pub(super) revoked: bool,
    pub(super) purpose: Purpose,
}

pub(super) enum Purpose {
    Account,
    Query { request: u64, query: AccountQuery, account: BrokerAccountNo },
    Origin { idempotency: IdempotencyKey, command: OrderCommand },
    Open { entry: IdempotencyKey },
    Fills { entry: IdempotencyKey, open: Vec<OpenOrder> },
}

struct Origin {
    key: KeyId,
    revoked: bool,
    idempotency: IdempotencyKey,
    command: OrderCommand,
}

impl Read {
    pub(super) fn new(key: KeyId, api: TradingApiId, body: String, purpose: Purpose) -> Read {
        Read { key, api, body, cursor: None, bodies: Vec::new(), seen: HashSet::new(), resends: 0, revoked: false, purpose }
    }
}

impl Engine {
    pub(super) fn query_account(&mut self, now_ms: i64, request: u64, target: BrokerAccountRef, query: AccountQuery, out: &mut Vec<Output>) {
        let mut refuse = |code: GatewayErrorCode| out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code) }));
        if target.broker != Broker::Kiwoom {
            return refuse(GatewayErrorCode::UnknownBrokerAccount);
        }
        if self.pool.status() != PoolStatus::Running {
            return refuse(GatewayErrorCode::AuthBlocked);
        }
        let Some(owner) = self.owner_for(&target) else {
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

    pub(super) fn send_read(&mut self, now_ms: i64, read: Read, out: &mut Vec<Output>) {
        let Some(token) = self.authed_token(read.key).filter(|_| !read.revoked) else {
            return self.read_failed(now_ms, read, GatewayErrorCode::NotConnected, out);
        };
        let priority = if matches!(read.purpose, Purpose::Origin { .. }) { Priority::Order } else { Priority::Recovery };
        if let Err(at_ms) = self.windows.try_send(read.api.as_str(), priority, now_ms) {
            if matches!(read.purpose, Purpose::Account) {
                self.set_account_phase(read.key, AccountPhase::Asking { call: None });
            }
            self.queued_reads.push((at_ms, read));
            return;
        }
        let call_id = self.fresh_id();
        if matches!(read.purpose, Purpose::Account) {
            self.set_account_phase(read.key, AccountPhase::Asking { call: Some(call_id) });
        }
        out.push(Output::Http(HttpCall { id: call_id, path: read.api.path().to_owned(), api_id: read.api.as_str().to_owned(), token: Some(token), body: SecretText::new(read.body.clone()), continue_key: read.cursor.clone(), order_key: None }));
        self.pending.insert(call_id, Pending::Read(read));
    }

    pub(super) fn read_reply(&mut self, now_ms: i64, mut read: Read, result: HttpResult, out: &mut Vec<Output>) {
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
                    if !read.revoked {
                        if failure.detail() == Some(CodeKey::Rest(8050)) {
                            self.reject_ip(now_ms, read.key, out);
                        } else {
                            self.block(now_ms, read.key, BlockReason::TokenRejected, out);
                        }
                    }
                    self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, out);
                }
                Category::TokenInvalid => {
                    if !read.revoked {
                        self.block(now_ms, read.key, BlockReason::TokenLost, out);
                    }
                    self.read_failed(now_ms, read, GatewayErrorCode::TokenInvalid, out);
                }
                category => self.read_failed(now_ms, read, kiwoom_code(category), out),
            },
        }
    }

    fn set_account_phase(&mut self, id: KeyId, next: AccountPhase) {
        if let Some(entry) = self.keys.get_mut(&id)
            && let KeyPhase::Authed { account, .. } = &mut entry.phase
        {
            *account = next;
        }
    }

    pub(super) fn ask_account(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let ready_to_ask = {
            let Some(entry) = self.keys.get_mut(&id) else { return };
            let KeyPhase::Authed { account, .. } = &mut entry.phase else { return };
            if !self.learn_account || entry.key.account_no.is_some() {
                *account = AccountPhase::Known;
                return;
            }
            if matches!(account, AccountPhase::Asking { .. }) {
                return;
            }
            *account = AccountPhase::Asking { call: None };
            true
        };
        if ready_to_ask {
            self.send_read(now_ms, Read::new(id, TradingApiId::Ka00001, KIWOOM_ACCOUNT_NUMBER_BODY.to_owned(), Purpose::Account), out);
        }
    }

    fn account_found(&mut self, now_ms: i64, id: KeyId, bodies: &[String], out: &mut Vec<Output>) {
        let found = pages::<KiwoomAccountNumber>(bodies).and_then(|pages| pages.first().and_then(|page| page.account().ok()));
        let Some(entry) = self.keys.get_mut(&id) else { return };
        let KeyPhase::Authed { account, .. } = &mut entry.phase else { return };
        match found {
            Some(account_no) => {
                *account = AccountPhase::Known;
                if entry.key.account_no.is_none() {
                    entry.key.account_no = Some(account_no.clone());
                    out.push(Output::Event(EngineEvent::KeyAccount { key: id, account: account_no }));
                }
            }
            None => *account = AccountPhase::Backoff { until: now_ms + self.retry_ms },
        }
    }

    pub(super) fn read_failed(&mut self, now_ms: i64, read: Read, code: GatewayErrorCode, out: &mut Vec<Output>) {
        match read.purpose {
            Purpose::Account => self.set_account_phase(read.key, AccountPhase::Backoff { until: now_ms + self.retry_ms }),
            Purpose::Query { request, .. } => out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code) })),
            Purpose::Origin { idempotency, .. } => self.unsent(idempotency, code, out),
            Purpose::Open { entry } | Purpose::Fills { entry, .. } => self.postpone_probe(now_ms, &entry, code, out),
        }
    }

    fn read_done(&mut self, now_ms: i64, read: Read, out: &mut Vec<Output>) {
        let Read { key, bodies, purpose, revoked, .. } = read;
        match purpose {
            Purpose::Account => self.account_found(now_ms, key, &bodies, out),
            Purpose::Query { request, query, account } => {
                let outcome = account_reply(&query, &account, &bodies, now_ms).map_or_else(|| failed(GatewayErrorCode::Unknown), |reply| GatewayOutcome::Ok { reply });
                out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome }));
            }
            Purpose::Origin { idempotency, command } => self.origin_read(now_ms, Origin { key, revoked, idempotency, command }, &bodies, out),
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
                let verdict = judge_placed(&held.command, held.sent_at_ms, &known, &open, &fills);
                let decision = {
                    let Some(held) = self.book.unresolved_mut(&entry) else { return };
                    apply_verdict(held, verdict, now_ms)
                };
                match decision {
                    ProbeDecision::Resolve { order_no, by } => self.resolve(&entry, order_no, by, out),
                    ProbeDecision::Recheck { .. } => {}
                    ProbeDecision::Manual => self.hand_to_user(&entry, out),
                }
            }
        }
    }

    fn origin_read(&mut self, now_ms: i64, origin_of: Origin, bodies: &[String], out: &mut Vec<Output>) {
        let Origin { key, revoked, idempotency, command } = origin_of;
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
        self.send_order(now_ms, Outbound { idempotency, key, api, body: body.to_string(), sent_at_ms: now_ms, resends: 0, place: false, revoked }, out);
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
