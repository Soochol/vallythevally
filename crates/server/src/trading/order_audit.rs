use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use contract::audit::{OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, IdempotencyKey, OrderNo, OrderPrice, OrderVenue};
use contract::SymbolCode;
use domain::Venue;

use super::journal::Journal;
use super::orders::{PlacedOrder, Work};
use super::request::OrderPricing;
use super::service::Trading;
use crate::api::{OrderCommandState, OrderRejectReason, OrderSide};
use crate::clock::Clock;
use crate::key_owner_client::contract_broker;
use crate::kiwoom::rest::Priority;
use crate::order_audit::{AuditFailure, AuditedIntent, IntentFence, OrderAuditClient, OrderAuditMode, SendPermit};

const SHORT_COMMAND_PREFIX: &str = "app-order-";
const MIN_KEY_LEN: usize = 16;
const PRE_ORDER_FLUSH_TIMEOUT_SECS: i64 = 2;
const RETRY_BACKOFF_SECS: &[i64] = &[1, 2, 4, 8, 16, 30];

pub(super) enum IntentDecision {
    Permit(SendPermit),
    DuplicateExisting(PlacedOrder),
    DuplicateUnknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FlushOutcome {
    Clean,
    RetryableFailure,
    Stopped,
}

#[derive(Default)]
pub(super) struct AuditOutbox {
    draining: tokio::sync::Mutex<()>,
    retry_active: AtomicBool,
    wake: tokio::sync::Notify,
}

impl AuditOutbox {
    async fn flush_once(&self, client: &OrderAuditClient, journal: &Journal, clock: &Clock) -> FlushOutcome {
        let _guard = self.draining.lock().await;
        let pending = match journal.pending_audit_reports().await {
            Ok(pending) => pending,
            Err(error) => {
                tracing::warn!(%error, "밀린 주문 감사 결과를 읽지 못했습니다");
                return FlushOutcome::RetryableFailure;
            }
        };
        for command in pending {
            let Some((key, result)) = audit_key(&command.command_id).zip(outbox_result(&command)) else {
                if let Err(error) = journal.mark_audit_reported(&command.command_id, clock.now().unix()).await {
                    tracing::warn!(%error, "보고할 수 없는 감사 항목을 정리하지 못했습니다");
                    return FlushOutcome::RetryableFailure;
                }
                continue;
            };
            match client.record_result(key, result).await {
                Ok(()) => {
                    if let Err(error) = journal.mark_audit_reported(&command.command_id, clock.now().unix()).await {
                        tracing::warn!(%error, "감사 보고 완료 표시를 저널에 쓰지 못했습니다");
                        return FlushOutcome::RetryableFailure;
                    }
                }
                Err(AuditFailure::ResultAlreadyDecided | AuditFailure::IntentNotFound) => {
                    if let Err(error) = journal.mark_audit_reported(&command.command_id, clock.now().unix()).await {
                        tracing::warn!(%error, "서버가 이미 정한 주문 결과의 보고 완료 표시를 저널에 쓰지 못했습니다");
                        return FlushOutcome::RetryableFailure;
                    }
                }
                Err(AuditFailure::NotSignedIn) => return FlushOutcome::Stopped,
                Err(failure) => {
                    tracing::warn!(?failure, "주문 결과를 서버에 기록하지 못했습니다. 다시 시도합니다");
                    return if failure.is_retryable() { FlushOutcome::RetryableFailure } else { FlushOutcome::Stopped };
                }
            }
        }
        FlushOutcome::Clean
    }

    fn schedule_retry(self: &Arc<Self>, client: Arc<OrderAuditClient>, journal: Journal, clock: Clock) {
        if self.retry_active.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            self.wake.notify_one();
            return;
        }
        let outbox = Arc::clone(self);
        tokio::spawn(async move {
            let mut attempt = 0usize;
            loop {
                let delay = RETRY_BACKOFF_SECS[attempt.min(RETRY_BACKOFF_SECS.len() - 1)];
                let deadline = clock.now().plus_secs(delay);
                tokio::select! {
                    () = clock.sleep_until(deadline) => {}
                    () = outbox.wake.notified() => {}
                }
                if !client.signed_in() {
                    outbox.retry_active.store(false, Ordering::SeqCst);
                    return;
                }
                match outbox.flush_once(&client, &journal, &clock).await {
                    FlushOutcome::Clean => {
                        outbox.retry_active.store(false, Ordering::SeqCst);
                        if journal.has_pending_audit_reports().await.unwrap_or(false)
                            && outbox.retry_active.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
                        {
                            attempt = 0;
                            continue;
                        }
                        return;
                    }
                    FlushOutcome::Stopped => {
                        outbox.retry_active.store(false, Ordering::SeqCst);
                        return;
                    }
                    FlushOutcome::RetryableFailure => {
                        attempt = attempt.saturating_add(1);
                    }
                }
            }
        });
    }

    async fn flush_before_order(&self, client: &OrderAuditClient, journal: &Journal, clock: &Clock) -> Result<(), OrderRejectReason> {
        let has_pending = journal.has_pending_audit_reports().await.map_err(|_| OrderRejectReason::NotSent)?;
        if !has_pending {
            return Ok(());
        }
        let deadline = clock.now().plus_secs(PRE_ORDER_FLUSH_TIMEOUT_SECS);
        tokio::select! {
            outcome = self.flush_once(client, journal, clock) => match outcome {
                FlushOutcome::Clean => Ok(()),
                FlushOutcome::RetryableFailure | FlushOutcome::Stopped => Err(OrderRejectReason::NotSent),
            },
            () = clock.sleep_until(deadline) => {
                tracing::warn!("밀린 주문 결과 보고가 제한 시간을 넘어 새 주문을 거절합니다");
                Err(OrderRejectReason::NotSent)
            }
        }
    }
}

pub(super) fn audit_key(command_id: &str) -> Option<IdempotencyKey> {
    let text = if command_id.len() >= MIN_KEY_LEN { command_id.to_owned() } else { format!("{SHORT_COMMAND_PREFIX}{command_id}") };
    IdempotencyKey::parse(&text).ok()
}

fn command_ids_of(key: &IdempotencyKey) -> impl Iterator<Item = &str> {
    std::iter::once(key.as_str()).chain(key.as_str().strip_prefix(SHORT_COMMAND_PREFIX))
}

fn venue_of(venue: Venue) -> OrderVenue {
    match venue {
        Venue::Combined => OrderVenue::Sor,
        Venue::Krx => OrderVenue::Krx,
        Venue::Nxt => OrderVenue::Nxt,
    }
}

fn price_of(price: u64) -> Option<OrderPrice> {
    Some(OrderPrice::Limit { price: u32::try_from(price).ok()? })
}

fn refusal_code(reason: Option<OrderRejectReason>) -> GatewayErrorCode {
    match reason {
        Some(OrderRejectReason::OrdersOff) => GatewayErrorCode::OrderSwitchOff,
        Some(OrderRejectReason::NotConnected) => GatewayErrorCode::NotConnected,
        Some(OrderRejectReason::AuthBlocked) => GatewayErrorCode::AuthBlocked,
        Some(OrderRejectReason::AccountChanged) => GatewayErrorCode::UnknownBrokerAccount,
        Some(OrderRejectReason::UnknownPending) => GatewayErrorCode::UnknownPending,
        Some(OrderRejectReason::NotSent | OrderRejectReason::KiwoomUnavailable) => GatewayErrorCode::BrokerUnavailable,
        _ => GatewayErrorCode::BusinessRejected,
    }
}

fn audit_result(state: OrderCommandState, reason: Option<OrderRejectReason>, order_no: Option<&str>) -> Option<OrderAuditResult> {
    match state {
        OrderCommandState::Accepted => Some(match order_no.and_then(|text| OrderNo::parse(text).ok()) {
            Some(order_no) => OrderAuditResult::Accepted { order_no },
            None => OrderAuditResult::Unknown,
        }),
        OrderCommandState::Rejected => Some(OrderAuditResult::Refused { code: refusal_code(reason) }),
        OrderCommandState::Unknown => Some(OrderAuditResult::Unknown),
        OrderCommandState::Prepared | OrderCommandState::Sending => None,
    }
}

fn outbox_result(command: &crate::api::OrderCommand) -> Option<OrderAuditResult> {
    match (command.state, command.reconciled) {
        (OrderCommandState::Unknown, true) => Some(OrderAuditResult::Resolved { order_no: command.order_no.as_deref().and_then(|text| OrderNo::parse(text).ok()), by: OrderResolvedBy::Probe }),
        (state, _) => audit_result(state, command.reason, command.order_no.as_deref()),
    }
}

impl Trading {
    fn audit_client(&self) -> Option<Arc<OrderAuditClient>> {
        match self.order_audit.mode() {
            Some(OrderAuditMode::Client(client)) if client.signed_in() => Some(client),
            _ => None,
        }
    }

    async fn audit_command(&self, command_id: &str, work: &Work) -> Option<contract::gateway::OrderCommand> {
        let number = self.verified(Priority::Order).await.ok()?.number().expose().clone();
        let target = BrokerAccountRef { broker: contract_broker(self.broker()), broker_account: BrokerAccountNo::parse(&number).ok()? };
        let journaled = self.journal.get(command_id).await.ok()??;
        let symbol = |code: &str| SymbolCode::parse(code).ok();
        let original = |order_no: &str| OrderNo::parse(order_no).ok();
        Some(match work {
            Work::Place { code, side, quantity, pricing, venue, .. } => contract::gateway::OrderCommand::Place {
                target,
                symbol: symbol(code.as_str())?,
                side: match side {
                    OrderSide::Buy => contract::gateway::OrderSide::Buy,
                    OrderSide::Sell => contract::gateway::OrderSide::Sell,
                },
                venue: venue_of(*venue),
                price: match pricing {
                    OrderPricing::Limit(price) => price_of(price.get())?,
                    OrderPricing::Market => OrderPrice::Market,
                    OrderPricing::BestLimit => OrderPrice::BestLimit,
                },
                quantity: u32::try_from(quantity.get()).ok()?,
            },
            Work::Modify { order_no, price, .. } => contract::gateway::OrderCommand::Amend { target, symbol: symbol(journaled.code.as_deref()?)?, original_order_no: original(order_no.as_str())?, price: price_of(price.get())?, quantity: u32::try_from(journaled.quantity?).ok()? },
            Work::Cancel { order_no, .. } => contract::gateway::OrderCommand::Cancel { target, symbol: symbol(journaled.code.as_deref()?)?, original_order_no: original(order_no.as_str())?, quantity: journaled.quantity.and_then(|quantity| u32::try_from(quantity).ok()) },
        })
    }

    async fn existing_settled_for_key(&self, key: &IdempotencyKey) -> Option<PlacedOrder> {
        for candidate in command_ids_of(key) {
            if let Ok(Some((command, market_closed))) = self.journal.get_detail(candidate).await
                && matches!(command.state, OrderCommandState::Accepted | OrderCommandState::Rejected | OrderCommandState::Unknown)
            {
                return Some(PlacedOrder { command, market_closed });
            }
        }
        None
    }

    pub(super) async fn record_audit_intent(&self, command_id: &str, work: &Work) -> Result<IntentDecision, OrderRejectReason> {
        let client = match self.order_audit.mode() {
            Some(OrderAuditMode::Unavailable) => {
                tracing::warn!("서버에 주문 기록을 남길 수 없어 주문을 보내지 않았습니다");
                return Err(OrderRejectReason::NotSent);
            }
            Some(OrderAuditMode::Client(client)) if client.signed_in() => client,
            _ => return Ok(IntentDecision::Permit(SendPermit::local_only())),
        };
        self.audit_outbox.flush_before_order(&client, &self.journal, &self.clock).await?;
        let key = audit_key(command_id).ok_or(OrderRejectReason::NotSent)?;
        let command = self.audit_command(command_id, work).await.ok_or(OrderRejectReason::NotSent)?;
        match client.record_intent(command, key.clone()).await {
            Ok(IntentFence::Recorded(permit)) => {
                if let Err(error) = self.journal.mark_audit_pending(command_id, self.clock.now().unix()).await {
                    tracing::error!(%error, "감사 대기 표시를 저널에 쓰지 못해 주문을 보내지 않습니다");
                    return Err(OrderRejectReason::NotSent);
                }
                Ok(IntentDecision::Permit(permit))
            }
            Ok(IntentFence::AlreadyRecorded) => match self.existing_settled_for_key(&key).await {
                Some(existing) => Ok(IntentDecision::DuplicateExisting(existing)),
                None => Ok(IntentDecision::DuplicateUnknown),
            },
            Err(AuditFailure::UnknownPending) => Err(OrderRejectReason::UnknownPending),
            Err(failure) => {
                tracing::warn!(?failure, "주문 의도를 서버에 기록하지 못해 주문을 보내지 않습니다");
                Err(OrderRejectReason::NotSent)
            }
        }
    }

    pub(super) fn report_audit_result(&self, audited: Option<AuditedIntent>) {
        let Some(audited) = audited else { return };
        let client = Arc::clone(audited.client());
        let journal = self.journal.clone();
        let outbox = Arc::clone(&self.audit_outbox);
        let clock = self.clock.clone();
        tokio::spawn(async move {
            if outbox.flush_once(&client, &journal, &clock).await == FlushOutcome::RetryableFailure {
                outbox.schedule_retry(client, journal, clock);
            }
        });
    }

    pub async fn revive_order_audit(&self) {
        if let Err(error) = self.ready().await {
            tracing::error!(%error, "명령 저널 복구에 실패해 주문 감사 되살리기를 건너뜁니다");
            return;
        }
        let Some(client) = self.audit_client() else { return };
        revive_and_flush(client, &self.journal, &self.audit_outbox, &self.clock).await;
    }

    pub async fn resolve_outside_engine(&self, event: &direct_engine::EngineEvent, order_no: Option<OrderNo>) -> Result<bool, AuditFailure> {
        let direct_engine::EngineEvent::OrderOutsideEngine { key } = event else {
            return Ok(false);
        };
        let client = self.audit_client().ok_or(AuditFailure::NotSignedIn)?;
        client.resolve_by_user(key.clone(), order_no).await?;
        Ok(true)
    }
}

pub(super) async fn revive_and_flush(client: Arc<OrderAuditClient>, journal: &Journal, outbox: &Arc<AuditOutbox>, clock: &Clock) {
    if outbox.flush_once(&client, journal, clock).await == FlushOutcome::RetryableFailure {
        outbox.schedule_retry(Arc::clone(&client), journal.clone(), clock.clone());
    }
    revive(&client, journal, clock).await;
}

async fn revive(client: &OrderAuditClient, journal: &Journal, clock: &Clock) {
    let open = match client.unresolved().await {
        Ok(open) => open,
        Err(failure) => {
            tracing::warn!(?failure, "서버의 열린 주문 의도를 읽지 못했습니다");
            return;
        }
    };
    for order in open.orders.into_iter().filter(|order| order.origin == OrderAuditOrigin::App) {
        let mut local = None;
        for command_id in command_ids_of(&order.idempotency_key) {
            match journal.get(command_id).await {
                Ok(Some(command)) => {
                    local = Some(command);
                    break;
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(%error, "저널을 읽지 못해 주문 되살리기를 멈춥니다");
                    return;
                }
            }
        }
        let Some(command) = local else { continue };
        let Some(result) = outbox_result(&command).filter(|result| !matches!(result, OrderAuditResult::Unknown)) else { continue };
        match client.record_result(order.idempotency_key.clone(), result).await {
            Ok(()) => {
                if let Err(error) = journal.mark_audit_reported(&command.command_id, clock.now().unix()).await {
                    tracing::warn!(%error, "되살린 주문 결과 보고 표시를 저널에 쓰지 못했습니다");
                }
            }
            Err(failure) => {
                tracing::warn!(?failure, "되살린 주문 결과를 서버에 기록하지 못했습니다");
            }
        }
    }
}
