use std::ops::{Deref, DerefMut};

use contract::gateway::{AccountUpdate, GatewayEvent, GatewayOutcome, IdempotencyKey, OrderCommand};

use crate::tenant::TenantCtx;

pub use broker_core::ledger::{MAX_ORDER_RECORDS, ORDER_BOOK_IDLE_MS};
pub(crate) use broker_core::ledger::{Phase, Revival};

type Waiting = tokio::sync::watch::Receiver<Option<GatewayOutcome>>;

pub(crate) type OrderState = broker_core::ledger::OrderState<Waiting>;
pub(crate) type Unresolved = broker_core::ledger::Unresolved<TenantCtx>;

#[derive(Debug)]
pub struct OrderBook {
    ledger: broker_core::ledger::OrderBook<TenantCtx, Waiting>,
    notices: Option<tokio::sync::broadcast::Receiver<GatewayEvent>>,
}

impl Deref for OrderBook {
    type Target = broker_core::ledger::OrderBook<TenantCtx, Waiting>;

    fn deref(&self) -> &Self::Target {
        &self.ledger
    }
}

impl DerefMut for OrderBook {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.ledger
    }
}

impl OrderBook {
    pub(crate) fn new(now_ms: i64) -> OrderBook {
        OrderBook { ledger: broker_core::ledger::OrderBook::new(now_ms), notices: None }
    }

    pub(crate) fn begin(&mut self, key: IdempotencyKey, command: OrderCommand) -> tokio::sync::watch::Sender<Option<GatewayOutcome>> {
        let (done, waiting) = tokio::sync::watch::channel(None);
        self.ledger.begin(key, command, waiting);
        done
    }

    pub(crate) fn watching_notices(&self) -> bool {
        self.notices.is_some()
    }

    pub(crate) fn watch_notices(&mut self, notices: tokio::sync::broadcast::Receiver<GatewayEvent>) {
        self.notices = Some(notices);
    }

    pub(crate) fn wake_on_notices(&mut self, now_ms: i64) {
        let Some(notices) = self.notices.as_mut() else { return };
        loop {
            match notices.try_recv() {
                Ok(GatewayEvent::Account { target, update: AccountUpdate::OrderChanged { order_no, .. } }) => self.ledger.wake_account(&target, order_no.as_ref(), now_ms),
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => self.ledger.wake_all(now_ms),
                Err(tokio::sync::broadcast::error::TryRecvError::Closed) => {
                    self.notices = None;
                    return;
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Empty) => return,
            }
        }
    }
}
