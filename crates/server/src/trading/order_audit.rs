use std::sync::Arc;

use contract::audit::{OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, IdempotencyKey, OrderNo, OrderPrice, OrderVenue};
use contract::{Broker as ContractBroker, SymbolCode};
use domain::Venue;

use super::journal::Journal;
use super::orders::{Settled, Work};
use super::request::OrderPricing;
use super::service::Trading;
use crate::api::{Broker, OrderCommandState, OrderRejectReason, OrderSide};
use crate::kiwoom::rest::Priority;
use crate::order_audit::{AuditFailure, OrderAuditClient};

const SHORT_COMMAND_PREFIX: &str = "app-order-";
const MIN_KEY_LEN: usize = 16;

pub(super) struct AuditedOrder {
    client: Arc<OrderAuditClient>,
    key: IdempotencyKey,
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

fn contract_broker(broker: Broker) -> ContractBroker {
    match broker {
        Broker::Kiwoom => ContractBroker::Kiwoom,
        Broker::Kis => ContractBroker::Kis,
    }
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

impl Trading {
    fn audit_client(&self) -> Option<Arc<OrderAuditClient>> {
        self.order_audit.get().filter(|client| client.signed_in()).cloned()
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

    pub(super) async fn record_audit_intent(&self, command_id: &str, work: &Work) -> Result<Option<AuditedOrder>, OrderRejectReason> {
        let Some(client) = self.audit_client() else { return Ok(None) };
        let key = audit_key(command_id).ok_or(OrderRejectReason::NotSent)?;
        let command = self.audit_command(command_id, work).await.ok_or(OrderRejectReason::NotSent)?;
        match client.record_intent(command, key.clone()).await {
            Ok(_) => Ok(Some(AuditedOrder { client, key })),
            Err(AuditFailure::UnknownPending) => Err(OrderRejectReason::UnknownPending),
            Err(failure) => {
                tracing::warn!(?failure, "주문 의도를 서버에 기록하지 못해 주문을 보내지 않습니다");
                Err(OrderRejectReason::NotSent)
            }
        }
    }

    pub(super) fn report_audit_result(&self, audited: Option<AuditedOrder>, settled: &Settled) {
        let Some(AuditedOrder { client, key }) = audited else { return };
        let Some(result) = audit_result(settled.state, settled.reason, settled.order_no.as_deref()) else { return };
        tokio::spawn(async move {
            if let Err(failure) = client.record_result(key, result).await {
                tracing::warn!(?failure, "주문 결과를 서버에 기록하지 못했습니다. 다음 되살리기에서 다시 보냅니다");
            }
        });
    }

    pub async fn revive_order_audit(&self) {
        let Some(client) = self.audit_client() else { return };
        revive(&client, &self.journal).await;
    }
}

pub(super) async fn revive(client: &OrderAuditClient, journal: &Journal) {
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
        let result = match (command.state, command.reconciled) {
            (OrderCommandState::Unknown, true) => Some(OrderAuditResult::Resolved { order_no: command.order_no.as_deref().and_then(|text| OrderNo::parse(text).ok()), by: OrderResolvedBy::Probe }),
            (state, _) => audit_result(state, command.reason, command.order_no.as_deref()).filter(|result| !matches!(result, OrderAuditResult::Unknown)),
        };
        let Some(result) = result else { continue };
        if let Err(failure) = client.record_result(order.idempotency_key.clone(), result).await {
            tracing::warn!(?failure, "되살린 주문 결과를 서버에 기록하지 못했습니다");
        }
    }
}

