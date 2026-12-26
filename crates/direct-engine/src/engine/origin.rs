use broker_core::account::OrderOrigin;
use broker_core::seats::KeyId;
use contract::Broker;
use contract::SymbolCode;
use contract::gateway::{GatewayErrorCode, IdempotencyKey, OrderCommand, OrderNo, OrderPrice};
use kis_core::account::{KisOpenOrdersPage, kis_account_parts, kis_order_origins};
use kis_core::order::{amend_request as kis_amend_request, cancel_request as kis_cancel_request};
use kiwoom_core::account::{KIWOOM_OPEN_ORDERS_BODY, KiwoomOpenOrdersPage, kiwoom_order_origins};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::order::{amend_request, cancel_request};

use crate::call::Output;
use crate::command::AccountQuery;

use super::orders::{Outbound, OutboundApi};
use super::reads::{Purpose, Read, pages};
use super::{Engine, ORIGIN_REUSE_MS, Pending};

pub(super) struct Change {
    pub(super) idempotency: IdempotencyKey,
    pub(super) command: OrderCommand,
}

impl Change {
    fn original(&self) -> Option<(&OrderNo, &SymbolCode)> {
        match &self.command {
            OrderCommand::Amend { original_order_no, symbol, .. } | OrderCommand::Cancel { original_order_no, symbol, .. } => Some((original_order_no, symbol)),
            OrderCommand::Place { .. } => None,
        }
    }
}

pub(super) fn names(changes: &[Option<OrderNo>], number: &OrderNo) -> bool {
    changes.iter().any(|changed| changed.as_ref().is_none_or(|changed| changed == number))
}

fn listed_origins(broker: Broker, bodies: &[String]) -> Option<Vec<OrderOrigin>> {
    match broker {
        Broker::Kiwoom => pages::<KiwoomOpenOrdersPage>(bodies).and_then(|pages| kiwoom_order_origins(&pages).ok()),
        Broker::Kis => pages::<KisOpenOrdersPage>(bodies).and_then(|pages| kis_order_origins(&pages).ok()),
        Broker::Toss => None,
    }
}

pub(super) struct Sharers {
    pub(super) asked: Vec<Change>,
    pub(super) joined: Vec<Change>,
    changed_meanwhile: Vec<Option<OrderNo>>,
}

impl Sharers {
    pub(super) fn into_changes(self) -> impl Iterator<Item = Change> {
        self.asked.into_iter().chain(self.joined)
    }
}

#[derive(Default)]
pub(super) struct OriginShelf {
    rows: Vec<OrderOrigin>,
    until_ms: i64,
}

impl OriginShelf {
    fn stock(&mut self, now_ms: i64, rows: Vec<OrderOrigin>) {
        self.rows = rows;
        self.until_ms = now_ms + ORIGIN_REUSE_MS;
    }

    fn take(&mut self, now_ms: i64, original: &OrderNo, symbol: &SymbolCode) -> Option<OrderOrigin> {
        if now_ms >= self.until_ms {
            return None;
        }
        let at = self.rows.iter().position(|row| row.order_no == *original && row.symbol == *symbol)?;
        Some(self.rows.swap_remove(at))
    }

    fn forget(&mut self, changed: Option<&OrderNo>) {
        match changed {
            Some(changed) => self.rows.retain(|row| row.order_no != *changed),
            None => self.rows.clear(),
        }
    }
}

impl Engine {
    pub(super) fn forget_origin(&mut self, owner: KeyId, changed: Option<&OrderNo>) {
        if let Some(entry) = self.keys.get_mut(&owner) {
            entry.origins.forget(changed);
        }
        if let Some(sharers) = self.shared_origin_read(owner) {
            sharers.changed_meanwhile.push(changed.cloned());
        }
        self.spoil_open_listings(owner, changed);
    }

    pub(super) fn spoil_open_listings(&mut self, owner: KeyId, changed: Option<&OrderNo>) {
        let sent = self.pending.values_mut().filter_map(|pending| match pending {
            Pending::Read(read) => Some(&mut **read),
            _ => None,
        });
        let waiting = self.queued_reads.iter_mut().map(|(_, read)| read);
        for read in sent.chain(waiting).filter(|read| read.key == owner) {
            if let Purpose::Query { query: AccountQuery::OpenOrders, changed_meanwhile, .. } = &mut read.purpose {
                changed_meanwhile.push(changed.cloned());
            }
        }
    }

    pub(super) fn shelve_listing(&mut self, now_ms: i64, owner: KeyId, broker: Broker, changed_meanwhile: &[Option<OrderNo>], bodies: &[String]) {
        if changed_meanwhile.contains(&None) {
            return;
        }
        let Some(entry) = self.keys.get_mut(&owner).filter(|entry| entry.socket_is_live()) else { return };
        let Some(mut origins) = listed_origins(broker, bodies) else { return };
        origins.retain(|origin| !names(changed_meanwhile, &origin.order_no));
        entry.origins.stock(now_ms, origins);
    }

    pub(super) fn change_order(&mut self, now_ms: i64, owner: KeyId, change: Change, out: &mut Vec<Output>) {
        if let Some(origin) = self.shelved_origin(now_ms, owner, &change) {
            return self.send_change(now_ms, owner, false, &origin, change, out);
        }
        match self.shared_origin_read(owner) {
            Some(sharers) => sharers.joined.push(change),
            None => self.read_origins(now_ms, owner, vec![change], out),
        }
    }

    fn shelved_origin(&mut self, now_ms: i64, owner: KeyId, change: &Change) -> Option<OrderOrigin> {
        let (original, symbol) = change.original()?;
        let entry = self.keys.get_mut(&owner).filter(|entry| entry.socket_is_live())?;
        entry.origins.take(now_ms, original, symbol)
    }

    fn shared_origin_read(&mut self, owner: KeyId) -> Option<&mut Sharers> {
        let sent = self.pending.values_mut().filter_map(|pending| match pending {
            Pending::Read(read) => Some(&mut **read),
            _ => None,
        });
        let waiting = self.queued_reads.iter_mut().map(|(_, read)| read);
        sent.chain(waiting).filter(|read| read.key == owner && !read.revoked).find_map(|read| match &mut read.purpose {
            Purpose::Origin(sharers) => Some(sharers),
            _ => None,
        })
    }

    fn read_origins(&mut self, now_ms: i64, owner: KeyId, asked: Vec<Change>, out: &mut Vec<Output>) {
        let Some(target) = asked.first().map(|change| change.command.target().clone()) else { return };
        let purpose = Purpose::Origin(Sharers { asked, joined: Vec::new(), changed_meanwhile: Vec::new() });
        let read = match target.broker {
            Broker::Kiwoom => Read::kiwoom(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), purpose),
            Broker::Kis => Read::kis_open_orders(owner, kis_account_parts(&target.broker_account).expect("한투 계좌"), purpose),
            Broker::Toss => {
                if let Purpose::Origin(sharers) = purpose {
                    for change in sharers.into_changes() {
                        self.unsent(change.idempotency, GatewayErrorCode::Unsupported, out);
                    }
                }
                return;
            }
        };
        self.send_read(now_ms, read, out);
    }

    pub(super) fn origins_read(&mut self, now_ms: i64, owner: KeyId, revoked: bool, sharers: Sharers, bodies: &[String], out: &mut Vec<Output>) {
        let Some(broker) = sharers.asked.first().map(|change| change.command.target().broker) else { return };
        let Some(mut origins) = listed_origins(broker, bodies) else {
            for change in sharers.into_changes() {
                self.unsent(change.idempotency, GatewayErrorCode::Unknown, out);
            }
            return;
        };
        let Sharers { asked, joined, changed_meanwhile } = sharers;
        let mut sent = Vec::new();
        let mut asked_again = Vec::new();
        let asked = asked.into_iter().map(|change| (change, false));
        for (change, joined) in asked.chain(joined.into_iter().map(|change| (change, true))) {
            let Some((original, symbol)) = change.original() else {
                self.unsent(change.idempotency, GatewayErrorCode::Unsupported, out);
                continue;
            };
            match origins.iter().find(|origin| origin.order_no == *original && origin.symbol == *symbol) {
                _ if joined && names(&changed_meanwhile, original) => asked_again.push(change),
                Some(origin) => {
                    sent.push(Some(origin.order_no.clone()));
                    self.send_change(now_ms, owner, revoked, origin, change, out);
                }
                None if joined => asked_again.push(change),
                None => self.unsent(change.idempotency, GatewayErrorCode::BusinessRejected, out),
            }
        }
        if revoked {
            for change in asked_again {
                self.unsent(change.idempotency, GatewayErrorCode::NotConnected, out);
            }
            return;
        }
        if let Some(entry) = self.keys.get_mut(&owner).filter(|entry| entry.socket_is_live()) {
            origins.retain(|origin| !names(&changed_meanwhile, &origin.order_no) && !names(&sent, &origin.order_no));
            entry.origins.stock(now_ms, origins);
        }
        self.read_origins(now_ms, owner, asked_again, out);
    }

    fn send_change(&mut self, now_ms: i64, key: KeyId, revoked: bool, origin: &OrderOrigin, change: Change, out: &mut Vec<Output>) {
        let original = change.original().map(|(original, _)| original.clone());
        let Change { idempotency, command } = change;
        self.forget_origin(key, original.as_ref());
        let (api, body) = match command.target().broker {
            Broker::Kiwoom => match &command {
                OrderCommand::Amend { original_order_no, symbol, price, quantity, .. } => {
                    let Some((api, body)) = amend_request(origin.route, original_order_no, symbol, *quantity, *price, origin.credit) else {
                        return self.unsent(idempotency, GatewayErrorCode::Unsupported, out);
                    };
                    (OutboundApi::Kiwoom(api), body.to_string())
                }
                OrderCommand::Cancel { original_order_no, symbol, quantity, .. } => {
                    let (api, body) = cancel_request(origin.route, original_order_no, symbol, quantity.unwrap_or(origin.remaining), origin.credit);
                    (OutboundApi::Kiwoom(api), body.to_string())
                }
                _ => return self.unsent(idempotency, GatewayErrorCode::Unsupported, out),
            },
            Broker::Kis => {
                let Ok(parts) = kis_account_parts(&command.target().broker_account) else {
                    return self.unsent(idempotency, GatewayErrorCode::UnknownBrokerAccount, out);
                };
                let built = match &command {
                    OrderCommand::Amend { price: OrderPrice::Limit { price }, quantity, .. } => kis_amend_request(&parts, origin, *quantity, *price),
                    OrderCommand::Cancel { quantity, .. } => kis_cancel_request(&parts, origin, quantity.unwrap_or(origin.remaining)),
                    _ => return self.unsent(idempotency, GatewayErrorCode::Unsupported, out),
                };
                match built {
                    Some((api, body)) => (OutboundApi::Kis(api), body.to_string()),
                    None => return self.unsent(idempotency, GatewayErrorCode::BusinessRejected, out),
                }
            }
            Broker::Toss => return self.unsent(idempotency, GatewayErrorCode::Unsupported, out),
        };
        self.send_order(now_ms, Outbound { idempotency, key, api, body, sent_at_ms: now_ms, resends: 0, place: false, revoked, original, credit_sell: None }, out);
    }
}
