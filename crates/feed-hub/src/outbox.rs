use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use axum::body::Bytes;
use contract::feed::{FeedCloseReason, FeedServerMessage};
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

const ENCODABLE: &str = "제어 메시지는 늘 JSON이 된다";

#[derive(Default)]
struct ByteCount(usize);

impl io::Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

enum Waiting {
    Control(FeedServerMessage),
    Ready(Outbound),
}

impl Waiting {
    fn len(&self) -> usize {
        match self {
            Waiting::Control(message) => {
                let mut count = ByteCount::default();
                serde_json::to_writer(&mut count, message).expect(ENCODABLE);
                count.0
            }
            Waiting::Ready(item) => item.len(),
        }
    }

    fn encode(self) -> Outbound {
        match self {
            Waiting::Control(message) => Outbound::Text(serde_json::to_string(&message).expect(ENCODABLE)),
            Waiting::Ready(item) => item,
        }
    }
}

struct Slot {
    waiting: Waiting,
    queued_at: Instant,
}

pub(crate) struct Queued {
    pub(crate) item: Outbound,
    pub(crate) queued_at: Instant,
}

const MIN_ADDED_SLOTS: usize = 8;

#[derive(Default)]
struct Queue {
    items: VecDeque<Slot>,
    bytes: usize,
    closed: bool,
}

impl Queue {
    fn push(&mut self, slot: Slot) {
        self.bytes += slot.waiting.len();
        let filled = self.items.len();
        if filled == self.items.capacity() {
            self.items.reserve_exact((filled / 4).max(MIN_ADDED_SLOTS));
        }
        self.items.push_back(slot);
    }

    fn pop(&mut self) -> Option<Queued> {
        let Slot { waiting, queued_at } = self.items.pop_front()?;
        let item = waiting.encode();
        self.bytes -= item.len();
        if self.items.is_empty() {
            self.items = VecDeque::new();
        }
        Some(Queued { item, queued_at })
    }
}

#[derive(Clone, Default)]
pub struct Outbox(Arc<(Mutex<Queue>, Notify)>);

impl Outbox {
    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.0.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn push(&self, item: Outbound) {
        self.enqueue(Waiting::Ready(item));
    }

    pub(crate) fn push_control(&self, message: FeedServerMessage) {
        self.enqueue(Waiting::Control(message));
    }

    fn enqueue(&self, waiting: Waiting) {
        {
            let mut queue = self.queue();
            if queue.closed {
                return;
            }
            queue.closed = matches!(waiting, Waiting::Ready(Outbound::Close(_)));
            queue.push(Slot { waiting, queued_at: Instant::now() });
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
