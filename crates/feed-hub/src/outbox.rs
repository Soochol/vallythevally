use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use axum::body::Bytes;
use contract::feed::FeedCloseReason;
use tokio::sync::Notify;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outbound {
    Text(String),
    Binary(Bytes),
    Close(FeedCloseReason),
}

impl Outbound {
    fn len(&self) -> usize {
        match self {
            Outbound::Text(text) => text.len(),
            Outbound::Binary(bytes) => bytes.len(),
            Outbound::Close(_) => 0,
        }
    }
}

pub(crate) struct Queued {
    pub(crate) item: Outbound,
    pub(crate) queued_at: Instant,
}

const MIN_ADDED_SLOTS: usize = 8;

#[derive(Default)]
struct Queue {
    items: VecDeque<Queued>,
    bytes: usize,
    closed: bool,
}

impl Queue {
    fn push(&mut self, queued: Queued) {
        self.bytes += queued.item.len();
        let filled = self.items.len();
        if filled == self.items.capacity() {
            self.items.reserve_exact((filled / 4).max(MIN_ADDED_SLOTS));
        }
        self.items.push_back(queued);
    }

    fn pop(&mut self) -> Option<Queued> {
        let queued = self.items.pop_front()?;
        self.bytes -= queued.item.len();
        if self.items.is_empty() {
            self.items = VecDeque::new();
        }
        Some(queued)
    }
}

#[derive(Clone, Default)]
pub struct Outbox(Arc<(Mutex<Queue>, Notify)>);

impl Outbox {
    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.0.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn push(&self, item: Outbound) {
        {
            let mut queue = self.queue();
            if queue.closed {
                return;
            }
            queue.closed = matches!(item, Outbound::Close(_));
            queue.push(Queued { item, queued_at: Instant::now() });
        }
        self.0.1.notify_one();
    }

    pub fn pop(&self) -> Option<Outbound> {
        self.pop_queued().map(|queued| queued.item)
    }

    pub(crate) fn pop_queued(&self) -> Option<Queued> {
        self.queue().pop()
    }

    pub fn bytes(&self) -> usize {
        self.queue().bytes
    }

    pub fn len(&self) -> usize {
        self.queue().items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub async fn ready(&self) {
        self.0.1.notified().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_emptied_outbox_keeps_no_slots() {
        let outbox = Outbox::default();
        for _ in 0..40 {
            outbox.push(Outbound::Text(String::new()));
        }
        assert!(outbox.queue().items.capacity() < 64);
        while outbox.pop().is_some() {}
        assert_eq!(outbox.queue().items.capacity(), 0);
    }
}
