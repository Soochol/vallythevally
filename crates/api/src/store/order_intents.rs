use super::{MemoryStore, Store};
use contract::audit::{AuditEvent, OrderAuditOrigin, OrderAuditResult, OrderIntentKind};
use contract::device::DeviceKeyFingerprint;
use contract::gateway::{IdempotencyKey, OrderCommand, OrderNo};
use contract::order_diagnostic::OrderDiagnostic;
use contract::orders_user::{ORDER_ANSWER_LATEST_MS, OrderIntentOpen, OrderLedgerResult, OrderLedgerSnapshot};
use contract::ticket::AccountId;
use std::collections::HashMap;

pub const ORDER_LEDGER_WINDOW_MS: i64 = contract::audit::UNRESOLVED_ORDER_WINDOW_MS;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderSendStartOutcome {
    Marked,
    Closed,
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderDiagnosticOutcome {
    Recorded,
    Repeated,
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OrderLedgerRead {
    pub snapshot: OrderLedgerSnapshot,
    pub results: Vec<OrderLedgerResult>,
}

impl OrderLedgerRead {
    pub fn result_of(&self, key: &IdempotencyKey) -> Option<&OrderAuditResult> {
        self.results.iter().find(|settled| settled.idempotency_key == *key).map(|settled| &settled.result)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Settlement {
    Close,
    Replace,
    Same,
    Conflict,
    StayOpen,
}

impl Settlement {
    pub(super) fn of(kind: OrderIntentKind, settled: Option<&OrderAuditResult>, incoming: &OrderAuditResult) -> Self {
        match settled {
            None if incoming.settles(kind) => Settlement::Close,
            None => Settlement::StayOpen,
            Some(settled) if settled == incoming => Settlement::Same,
            Some(settled) if incoming.replaces(settled) => Settlement::Replace,
            Some(_) => Settlement::Conflict,
        }
    }

    pub(super) const fn writes(self) -> bool {
        matches!(self, Settlement::Close | Settlement::Replace)
    }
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

pub(super) fn answer_overdue_before(now_ms: i64) -> i64 {
    now_ms.saturating_sub(ORDER_ANSWER_LATEST_MS)
}

pub(super) fn answer_left_ms(at_ms: i64, now_ms: i64) -> i64 {
    at_ms.saturating_add(ORDER_ANSWER_LATEST_MS).saturating_sub(now_ms).max(0)
}

pub(super) fn diagnostics_with(held: &str, diagnostic: OrderDiagnostic) -> Result<Option<String>, serde_json::Error> {
    let mut kept: Vec<OrderDiagnostic> = serde_json::from_str(held)?;
    if kept.contains(&diagnostic) {
        return Ok(None);
    }
    kept.push(diagnostic);
    serde_json::to_string(&kept).map(Some)
}

pub(super) fn window_start(now_ms: i64) -> i64 {
    now_ms.saturating_sub(ORDER_LEDGER_WINDOW_MS)
}

pub(super) fn push_claimed(claimed: &mut Vec<OrderNo>, result: &OrderAuditResult) {
    if let Some(order_no) = result.order_no().filter(|order_no| !claimed.contains(order_no)) {
        claimed.push(order_no.clone());
    }
}

struct IntentRow {
    key: IdempotencyKey,
    origin: OrderAuditOrigin,
    kind: OrderIntentKind,
    command: OrderCommand,
    at_ms: i64,
    result: Option<OrderAuditResult>,
    settled_at_ms: Option<i64>,
    lapsed: bool,
    send_started_at_ms: Option<i64>,
    unknown_reported: bool,
    diagnostics: Vec<OrderDiagnostic>,
}

impl IntentRow {
    fn new(key: IdempotencyKey, origin: OrderAuditOrigin, command: OrderCommand, at_ms: i64) -> Self {
        IntentRow { key, origin, kind: OrderIntentKind::of(&command), command, at_ms, result: None, settled_at_ms: None, lapsed: false, send_started_at_ms: None, unknown_reported: false, diagnostics: Vec::new() }
    }

    fn open_place(&self) -> bool {
        self.result.is_none() && self.kind.is_place() && !self.lapsed
    }

    fn holds_new_orders(&self, now_ms: i64) -> bool {
        self.open_place() && (self.unknown_reported || self.at_ms <= answer_overdue_before(now_ms))
    }

    fn settle(&mut self, result: OrderAuditResult, at_ms: i64) {
        self.result = Some(result);
        self.settled_at_ms = Some(at_ms);
    }
}

type IntentKey = (AccountId, String);

#[derive(Default)]
pub(super) struct OrderTable {
    rows: HashMap<IntentKey, IntentRow>,
    versions: HashMap<AccountId, i64>,
}

impl OrderTable {
    pub(super) fn forget_account(&mut self, account: AccountId) {
        self.rows.retain(|(owner, _), _| *owner != account);
        self.versions.remove(&account);
    }

    pub(super) fn version_of(&self, account: AccountId) -> i64 {
        self.versions.get(&account).copied().unwrap_or(0)
    }

    fn bump(&mut self, account: AccountId) {
        *self.versions.entry(account).or_insert(0) += 1;
    }

    fn lapse(&mut self, account: AccountId, now_ms: i64) {
        let since_ms = window_start(now_ms);
        let mut expired = false;
        for ((owner, _), row) in &mut self.rows {
            if *owner == account && row.open_place() && row.at_ms < since_ms {
                row.lapsed = true;
                expired = true;
            }
        }
        if expired {
            self.bump(account);
        }
    }

    fn prune(&mut self, account: AccountId, now_ms: i64) {
        self.lapse(account, now_ms);
        let since_ms = window_start(now_ms);
        self.rows.retain(|(owner, _), row| *owner != account || row.settled_at_ms.unwrap_or(row.at_ms) >= since_ms);
    }

    fn row_mut(&mut self, account: AccountId, key: &IdempotencyKey) -> Option<&mut IntentRow> {
        self.rows.get_mut(&(account, key.as_str().to_owned()))
    }

    fn settle(&mut self, account: AccountId, key: &IdempotencyKey, result: &OrderAuditResult, at_ms: i64) -> Option<Settlement> {
        let row = self.row_mut(account, key)?;
        let settlement = Settlement::of(row.kind, row.result.as_ref(), result);
        if settlement.writes() {
            row.settle(result.clone(), at_ms);
            self.bump(account);
        } else if settlement == Settlement::StayOpen && row.open_place() && !row.unknown_reported {
            row.unknown_reported = true;
            self.bump(account);
        }
        Some(settlement)
    }

    fn read(&mut self, account: AccountId, asked: &[IdempotencyKey], now_ms: i64) -> OrderLedgerRead {
        self.lapse(account, now_ms);
        let mut open: Vec<&IntentRow> = self.rows.iter().filter(|((owner, _), row)| *owner == account && row.open_place()).map(|(_, row)| row).collect();
        open.sort_by(|a, b| (a.at_ms, a.key.as_str()).cmp(&(b.at_ms, b.key.as_str())));
        let results = asked
            .iter()
            .filter_map(|key| {
                let row = self.rows.get(&(account, key.as_str().to_owned()))?;
                Some(OrderLedgerResult { idempotency_key: key.clone(), result: row.result.clone()? })
            })
            .collect();
        let open = open.into_iter().map(|row| OrderIntentOpen { origin: row.origin, idempotency_key: row.key.clone(), command: row.command.clone(), at_ms: row.at_ms, send_started: row.send_started_at_ms.is_some(), unknown_reported: row.unknown_reported, answer_left_ms: Some(answer_left_ms(row.at_ms, now_ms)) }).collect();
        OrderLedgerRead { snapshot: OrderLedgerSnapshot { version: self.version_of(account), open, claimed: self.claimed(account, now_ms) }, results }
    }

    fn claimed(&self, account: AccountId, now_ms: i64) -> Vec<OrderNo> {
        let since_ms = window_start(now_ms);
        let mut settled: Vec<(i64, &IntentRow)> =
            self.rows.iter().filter(|((owner, _), _)| *owner == account).filter_map(|(_, row)| row.settled_at_ms.filter(|at| *at >= since_ms).map(|at| (at, row))).collect();
        settled.sort_by(|(a_at, a), (b_at, b)| (*a_at, a.key.as_str()).cmp(&(*b_at, b.key.as_str())));
        let mut claimed = Vec::new();
        for (_, row) in settled {
            if let Some(result) = &row.result {
                push_claimed(&mut claimed, result);
            }
        }
        claimed
    }
}

impl Store {
    pub async fn record_order_intents(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intents: Vec<NewOrderIntent>, at_ms: i64) -> Result<Vec<OrderIntentOutcome>, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(store.record_order_intents(account, device_key, intents, at_ms)),
            Store::Postgres(store) => store.record_order_intents(account, device_key, intents, at_ms).await,
            Store::Sqlite(store) => store.record_order_intents(account, device_key, intents, at_ms).await,
        }
    }

    pub async fn record_order_results(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, results: Vec<(IdempotencyKey, OrderAuditResult)>, at_ms: i64) -> Result<Vec<OrderResultOutcome>, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(store.record_order_results(account, device_key, results, at_ms)),
            Store::Postgres(store) => store.record_order_results(account, device_key, results, at_ms).await,
            Store::Sqlite(store) => store.record_order_results(account, device_key, results, at_ms).await,
        }
    }
}

impl MemoryStore {
    fn record_order_intents(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intents: Vec<NewOrderIntent>, at_ms: i64) -> Vec<OrderIntentOutcome> {
        let mut table = self.order_rows();
        table.prune(account, at_ms);
        intents.into_iter().map(|intent| self.judge_order_intent(&mut table, account, device_key, intent, at_ms)).collect()
    }

    pub fn record_order_intent(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> OrderIntentOutcome {
        let mut table = self.order_rows();
        table.prune(account, at_ms);
        self.judge_order_intent(&mut table, account, device_key, intent, at_ms)
    }

    fn judge_order_intent(&self, table: &mut OrderTable, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> OrderIntentOutcome {
        if let Some(existing) = table.rows.get(&(account, intent.key.as_str().to_owned())) {
            return if existing.command == intent.command { OrderIntentOutcome::Duplicate } else { OrderIntentOutcome::Conflict };
        }
        let target = intent.command.target();
        if needs_fence(OrderIntentKind::of(&intent.command)) {
            let blocked = table.rows.iter().any(|((owner, _), row)| *owner == account && row.holds_new_orders(at_ms) && row.command.target() == target);
            if blocked {
                return OrderIntentOutcome::UnknownPending;
            }
        }
        table.rows.insert((account, intent.key.as_str().to_owned()), IntentRow::new(intent.key.clone(), intent.origin, intent.command.clone(), at_ms));
        table.bump(account);
        self.append_audit(account, at_ms, device_key, AuditEvent::UserOrderIntent { origin: intent.origin, idempotency_key: intent.key, command: intent.command });
        OrderIntentOutcome::Recorded
    }

    pub fn record_order_result(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> OrderResultOutcome {
        let mut table = self.order_rows();
        table.lapse(account, at_ms);
        self.judge_order_result(&mut table, account, device_key, key, result, at_ms)
    }

    fn record_order_results(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, results: Vec<(IdempotencyKey, OrderAuditResult)>, at_ms: i64) -> Vec<OrderResultOutcome> {
        let mut table = self.order_rows();
        table.lapse(account, at_ms);
        results.into_iter().map(|(key, result)| self.judge_order_result(&mut table, account, device_key, &key, result, at_ms)).collect()
    }

    fn judge_order_result(&self, table: &mut OrderTable, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> OrderResultOutcome {
        match table.settle(account, key, &result, at_ms) {
            None => OrderResultOutcome::NotFound,
            Some(Settlement::Same) => OrderResultOutcome::Recorded,
            Some(Settlement::Conflict) => OrderResultOutcome::Conflict,
            Some(Settlement::Close | Settlement::Replace | Settlement::StayOpen) => {
                self.append_audit(account, at_ms, device_key, AuditEvent::OrderResult { idempotency_key: key.clone(), result });
                OrderResultOutcome::Recorded
            }
        }
    }

    pub fn mark_order_send_started(&self, account: AccountId, key: &IdempotencyKey, at_ms: i64) -> OrderSendStartOutcome {
        let mut table = self.order_rows();
        table.lapse(account, at_ms);
        let since_ms = window_start(at_ms);
        let Some(row) = table.row_mut(account, key) else { return OrderSendStartOutcome::NotFound };
        if row.result.is_some() || row.lapsed || row.at_ms < since_ms {
            return OrderSendStartOutcome::Closed;
        }
        if row.send_started_at_ms.is_none() {
            row.send_started_at_ms = Some(at_ms);
            table.bump(account);
        }
        OrderSendStartOutcome::Marked
    }

    pub fn record_order_diagnostic(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, diagnostic: OrderDiagnostic, at_ms: i64) -> OrderDiagnosticOutcome {
        let mut table = self.order_rows();
        let Some(row) = table.row_mut(account, key) else { return OrderDiagnosticOutcome::NotFound };
        if row.diagnostics.contains(&diagnostic) {
            return OrderDiagnosticOutcome::Repeated;
        }
        row.diagnostics.push(diagnostic);
        self.append_audit(account, at_ms, device_key, AuditEvent::OrderDiagnostic { idempotency_key: key.clone(), diagnostic });
        OrderDiagnosticOutcome::Recorded
    }

    pub fn record_gateway_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) {
        self.mirror_gateway_order_event(account, at_ms, &event);
        self.append_audit(account, at_ms, device_key, event);
    }

    fn mirror_gateway_order_event(&self, account: AccountId, at_ms: i64, event: &AuditEvent) {
        let mut table = self.order_rows();
        table.lapse(account, at_ms);
        match event {
            AuditEvent::OrderIntent { idempotency_key, command } => {
                if let std::collections::hash_map::Entry::Vacant(slot) = table.rows.entry((account, idempotency_key.as_str().to_owned())) {
                    slot.insert(IntentRow { send_started_at_ms: Some(at_ms), ..IntentRow::new(idempotency_key.clone(), OrderAuditOrigin::Gateway, command.clone(), at_ms) });
                    table.bump(account);
                }
            }
            AuditEvent::OrderResult { idempotency_key, result } => {
                table.settle(account, idempotency_key, result, at_ms);
            }
            _ => {}
        }
    }

    pub fn order_ledger(&self, account: AccountId, asked: &[IdempotencyKey], now_ms: i64) -> OrderLedgerRead {
        self.order_rows().read(account, asked, now_ms)
    }

    pub(super) fn order_version_at(&self, account: AccountId, now_ms: i64) -> i64 {
        let mut table = self.order_rows();
        table.lapse(account, now_ms);
        table.version_of(account)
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
