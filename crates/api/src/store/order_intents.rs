use super::MemoryStore;
use contract::audit::{AuditEvent, OrderAuditOrigin, OrderAuditResult, OrderIntentKind};
use contract::device::DeviceKeyFingerprint;
use contract::gateway::{IdempotencyKey, OrderCommand};
use contract::ticket::AccountId;
use std::collections::HashMap;

pub const ORDER_LEDGER_WINDOW_MS: i64 = 24 * 3_600_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewOrderIntent {
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub origin: OrderAuditOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderIntentOutcome {
    Recorded,
    Duplicate,
    Conflict,
    UnknownPending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderResultOutcome {
    Recorded,
    NotFound,
    Conflict,
}

pub(super) fn command_text(command: &OrderCommand) -> String {
    serde_json::to_string(command).expect("주문 명령은 늘 JSON이 된다")
}

pub(super) fn result_text(result: &OrderAuditResult) -> String {
    serde_json::to_string(result).expect("주문 결과는 늘 JSON이 된다")
}

pub(super) const fn needs_fence(kind: OrderIntentKind) -> bool {
    kind.is_place()
}

pub(super) const fn row_fences_place(kind: OrderIntentKind, is_open: bool) -> bool {
    is_open && kind.is_place()
}

struct IntentRow {
    origin: OrderAuditOrigin,
    kind: OrderIntentKind,
    broker: u8,
    broker_account: String,
    command: String,
    at_ms: i64,
    result: Option<String>,
}

type IntentKey = (AccountId, String);

#[derive(Default)]
pub(super) struct OrderTable {
    rows: HashMap<IntentKey, IntentRow>,
}

impl OrderTable {
    pub(super) fn forget_account(&mut self, account: AccountId) {
        self.rows.retain(|(owner, _), _| *owner != account);
    }
}

impl MemoryStore {
    pub fn record_order_intent(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> OrderIntentOutcome {
        let mut table = self.order_rows();
        table.rows.retain(|(owner, _), row| *owner != account || row.at_ms >= at_ms.saturating_sub(ORDER_LEDGER_WINDOW_MS));
        let command = command_text(&intent.command);
        if let Some(existing) = table.rows.get(&(account, intent.key.as_str().to_owned())) {
            return if existing.command == command { OrderIntentOutcome::Duplicate } else { OrderIntentOutcome::Conflict };
        }
        let target = intent.command.target();
        let (broker, broker_account) = (target.broker.wire(), target.broker_account.as_str().to_owned());
        let kind = OrderIntentKind::of(&intent.command);
        if needs_fence(kind) {
            let blocked = table.rows.iter().any(|((owner, _), row)| {
                *owner == account
                    && row.broker == broker
                    && row.broker_account == broker_account
                    && row_fences_place(row.kind, row.result.is_none())
                    && at_ms.saturating_sub(row.at_ms) <= ORDER_LEDGER_WINDOW_MS
            });
            if blocked {
                return OrderIntentOutcome::UnknownPending;
            }
        }
        table.rows.insert((account, intent.key.as_str().to_owned()), IntentRow { origin: intent.origin, kind, broker, broker_account, command, at_ms, result: None });
        self.append_audit(account, at_ms, device_key, AuditEvent::UserOrderIntent { origin: intent.origin, idempotency_key: intent.key, command: intent.command });
        OrderIntentOutcome::Recorded
    }

    pub fn record_order_result(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> OrderResultOutcome {
        let mut table = self.order_rows();
        let Some(row) = table.rows.get_mut(&(account, key.as_str().to_owned())) else { return OrderResultOutcome::NotFound };
        let text = result_text(&result);
        if let Some(settled) = &row.result {
            return if *settled == text { OrderResultOutcome::Recorded } else { OrderResultOutcome::Conflict };
        }
        if result.settles(row.kind) {
            row.result = Some(text);
        }
        self.append_audit(account, at_ms, device_key, AuditEvent::OrderResult { idempotency_key: key.clone(), result });
        OrderResultOutcome::Recorded
    }

    pub fn record_gateway_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) {
        self.mirror_gateway_order_event(account, at_ms, &event);
        self.append_audit(account, at_ms, device_key, event);
    }

    fn mirror_gateway_order_event(&self, account: AccountId, at_ms: i64, event: &AuditEvent) {
        let mut table = self.order_rows();
        match event {
            AuditEvent::OrderIntent { idempotency_key, command } => {
                let target = command.target();
                table.rows.entry((account, idempotency_key.as_str().to_owned())).or_insert_with(|| IntentRow {
                    origin: OrderAuditOrigin::Gateway,
                    kind: OrderIntentKind::of(command),
                    broker: target.broker.wire(),
                    broker_account: target.broker_account.as_str().to_owned(),
                    command: command_text(command),
                    at_ms,
                    result: None,
                });
            }
            AuditEvent::OrderResult { idempotency_key, result } => {
                if let Some(row) = table.rows.get_mut(&(account, idempotency_key.as_str().to_owned())).filter(|row| row.result.is_none() && result.settles(row.kind)) {
                    row.result = Some(result_text(result));
                }
            }
            _ => {}
        }
    }

    pub(super) fn open_gateway_intents_since(&self, since_ms: i64) -> u64 {
        self.order_rows().rows.values().filter(|row| row.origin == OrderAuditOrigin::Gateway && row.result.is_none() && row.at_ms >= since_ms).count() as u64
    }

    pub fn open_order_rows_of(&self, account: AccountId) -> usize {
        self.order_rows().rows.iter().filter(|((owner, _), row)| *owner == account && row.result.is_none()).count()
    }

    pub fn order_rows_of(&self, account: AccountId) -> usize {
        self.order_rows().rows.keys().filter(|(owner, _)| *owner == account).count()
    }
}
