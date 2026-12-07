use std::collections::HashSet;

use broker_core::judge::resolved_outcome;
use broker_core::ledger::{Phase, Unresolved};
use broker_core::reconcile::{FailureDecision, day_changed, record_probe_failure, should_hold_unknown};
use contract::audit::OrderResolvedBy;
use contract::gateway::{GatewayErrorCode, IdempotencyKey, OrderNo};
use kiwoom_core::account::KIWOOM_OPEN_ORDERS_BODY;
use kiwoom_core::api_id::TradingApiId;

use crate::call::Output;
use crate::command::RevivedOrder;
use crate::event::EngineEvent;

use super::reads::{Purpose, Read};
use super::view::unknown_outcome;
use super::Engine;

impl Engine {
    pub(super) fn start_probe(&mut self, now_ms: i64, entry: Unresolved<()>, out: &mut Vec<Output>) {
        if day_changed(entry.sent_at_ms, now_ms) {
            return self.hand_to_user(&entry.key, out);
        }
        let Some(owner) = self.owner_for(entry.command.target()) else {
            return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out);
        };
        if let Some(held) = self.book.unresolved_mut(&entry.key) {
            held.due_ms = i64::MAX;
        }
        self.send_read(now_ms, Read::new(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), Purpose::Open { entry: entry.key }), out);
    }

    pub(super) fn postpone_probe(&mut self, now_ms: i64, key: &IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        if record_probe_failure(held, code, now_ms) == FailureDecision::Manual {
            self.hand_to_user(key, out);
        }
    }

    pub(super) fn hand_to_user(&mut self, key: &IdempotencyKey, out: &mut Vec<Output>) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        if held.phase == Phase::Manual {
            return;
        }
        held.phase = Phase::Manual;
        out.push(Output::Event(EngineEvent::OrderManual { key: key.clone() }));
    }

    pub(super) fn resolve(&mut self, key: &IdempotencyKey, order_no: Option<OrderNo>, by: OrderResolvedBy, out: &mut Vec<Output>) {
        self.book.release(key);
        self.book.finish(key, resolved_outcome(order_no.as_ref()));
        out.push(Output::Event(EngineEvent::OrderResolved { key: key.clone(), order_no, by }));
    }

    pub(super) fn resolve_by_user(&mut self, key: IdempotencyKey, order_no: Option<OrderNo>, out: &mut Vec<Output>) {
        if self.book.unresolved_mut(&key).is_none() {
            return out.push(Output::Event(EngineEvent::OrderOutsideEngine { key }));
        }
        self.resolve(&key, order_no, OrderResolvedBy::User, out);
    }

    pub(super) fn sync_orders(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, out: &mut Vec<Output>) {
        let open: HashSet<&IdempotencyKey> = orders.iter().map(|order| &order.key).collect();
        let closed: Vec<IdempotencyKey> = self.book.unresolved_keys().filter(|key| !open.contains(key)).cloned().collect();
        for key in &closed {
            self.book.release(key);
        }
        self.revive(now_ms, orders, claimed, out);
    }

    pub(super) fn revive(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, out: &mut Vec<Output>) {
        self.book.claim(claimed);
        for order in orders {
            if !should_hold_unknown(&order.command) {
                self.ignored_non_place_revivals += 1;
                continue;
            }
            if self.book.record(&order.key).is_some() {
                continue;
            }
            self.book.begin(order.key.clone(), order.command.clone(), ());
            self.book.finish(&order.key, unknown_outcome());
            out.push(Output::Event(EngineEvent::OrderUnresolved { key: order.key.clone() }));
            let stale = day_changed(order.at_ms, now_ms);
            let key = order.key.clone();
            self.book.hold(Unresolved::new((), order.key, order.command, order.at_ms, now_ms));
            if stale {
                self.hand_to_user(&key, out);
            }
        }
    }
}
