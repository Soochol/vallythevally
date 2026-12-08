use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::{Notify, Semaphore};

pub(crate) struct PauseGate {
    arrived: Notify,
    has_arrived: AtomicBool,
    released: Semaphore,
}

impl PauseGate {
    pub(crate) fn new() -> (Arc<Self>, Pause) {
        let gate = Arc::new(Self { arrived: Notify::new(), has_arrived: AtomicBool::new(false), released: Semaphore::new(0) });
        (gate.clone(), Pause(gate))
    }

    pub(crate) fn is_released(&self) -> bool {
        self.released.is_closed()
    }

    pub(crate) fn arrive(&self) {
        self.has_arrived.store(true, Ordering::SeqCst);
        self.arrived.notify_waiters();
    }

    pub(crate) async fn wait_for_release(&self) {
        let _ = self.released.acquire().await;
    }
}

pub struct Pause(Arc<PauseGate>);

impl Pause {
    pub async fn arrived(&self) {
        loop {
            let notified = self.0.arrived.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.0.has_arrived.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
        }
    }

    pub fn release(&self) {
        self.0.released.close();
    }
}

impl Drop for Pause {
    fn drop(&mut self) {
        self.release();
    }
}
