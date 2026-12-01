use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};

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

#[derive(Default)]
struct Queue {
    items: VecDeque<Outbound>,
    bytes: usize,
    closed: bool,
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
            queue.bytes += item.len();
            queue.items.push_back(item);
        }
        self.0.1.notify_one();
    }

    pub fn pop(&self) -> Option<Outbound> {
        let mut queue = self.queue();
        let item = queue.items.pop_front()?;
        queue.bytes -= item.len();
        Some(item)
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
