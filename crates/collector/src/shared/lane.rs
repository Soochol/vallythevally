use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Instant, Interval, MissedTickBehavior, interval_at, timeout};
use tokio_tungstenite::tungstenite::Utf8Bytes;

pub(crate) const INPUT_CAPACITY: usize = 16_384;
pub(crate) const REPORT_EVERY: Duration = Duration::from_secs(60);
pub(crate) const DRAIN_LIMIT: Duration = Duration::from_secs(5);

pub(crate) fn delayed_interval(every: Duration) -> Interval {
    let mut interval = interval_at(Instant::now() + every, every);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    interval
}

pub(crate) async fn finish_task(task: JoinHandle<()>, timeout_message: &str) {
    let abort = task.abort_handle();
    if timeout(DRAIN_LIMIT, task).await.is_err() {
        abort.abort();
        tracing::warn!("{timeout_message}");
    }
}

pub(crate) struct BlockingStore<S>(Option<S>);

impl<S: Send + 'static> BlockingStore<S> {
    pub(crate) fn new(store: S) -> BlockingStore<S> {
        BlockingStore(Some(store))
    }

    pub(crate) async fn run<T: Send + 'static>(
        &mut self,
        work: impl FnOnce(&mut S) -> T + Send + 'static,
        panic_message: &str,
    ) -> Option<T> {
        let mut store = self.0.take()?;
        match tokio::task::spawn_blocking(move || {
            let output = work(&mut store);
            (store, output)
        })
        .await
        {
            Ok((store, output)) => {
                self.0 = Some(store);
                Some(output)
            }
            Err(error) => {
                tracing::error!(%error, "{panic_message}");
                None
            }
        }
    }
}

pub(crate) struct Frame {
    pub(crate) recv_ms: i64,
    pub(crate) text: Utf8Bytes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LinkChange {
    pub(crate) recv_ms: i64,
    pub(crate) live: bool,
}

pub(crate) enum LaneItem {
    Frame(Frame),
    Link(LinkChange),
}

struct PlacedLink {
    frames_before: u64,
    change: LinkChange,
}

#[derive(Clone)]
pub(crate) struct LaneFeed {
    frames: mpsc::Sender<Frame>,
    links: mpsc::UnboundedSender<PlacedLink>,
    accepted: Arc<AtomicU64>,
    dropped: Arc<AtomicU64>,
}

impl LaneFeed {
    pub(crate) fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        match self.frames.try_send(Frame { recv_ms, text: text.clone() }) {
            Ok(()) => self.accepted.fetch_add(1, Ordering::Release),
            Err(_) => self.dropped.fetch_add(1, Ordering::Relaxed),
        };
    }

    pub(crate) fn link(&self, recv_ms: i64, live: bool) {
        let frames_before = self.accepted.load(Ordering::Acquire);
        let _ = self.links.send(PlacedLink { frames_before, change: LinkChange { recv_ms, live } });
    }
}

pub(crate) struct LaneQueue {
    frames: mpsc::Receiver<Frame>,
    links: mpsc::UnboundedReceiver<PlacedLink>,
    next_frame: Option<Frame>,
    next_link: Option<PlacedLink>,
    delivered: u64,
}

pub(crate) fn lane(dropped: Arc<AtomicU64>) -> (LaneFeed, LaneQueue) {
    let (frames_tx, frames) = mpsc::channel(INPUT_CAPACITY);
    let (links_tx, links) = mpsc::unbounded_channel();
    (
        LaneFeed { frames: frames_tx, links: links_tx, accepted: Arc::new(AtomicU64::new(0)), dropped },
        LaneQueue { frames, links, next_frame: None, next_link: None, delivered: 0 },
    )
}

impl LaneQueue {
    pub(crate) async fn recv(&mut self) -> Option<LaneItem> {
        loop {
            if let Some(item) = self.try_next() {
                return Some(item);
            }
            tokio::select! {
                frame = self.frames.recv() => match frame {
                    Some(frame) => self.next_frame = Some(frame),
                    None => return self.recv_last_link().await,
                },
                Some(link) = self.links.recv(), if self.next_link.is_none() => self.next_link = Some(link),
            }
        }
    }

    pub(crate) fn try_next(&mut self) -> Option<LaneItem> {
        if self.next_frame.is_none() {
            self.next_frame = self.frames.try_recv().ok();
        }
        if let Some(change) = self.take_due_link() {
            return Some(LaneItem::Link(change));
        }
        let frame = self.next_frame.take().or_else(|| self.frames.try_recv().ok())?;
        self.delivered += 1;
        Some(LaneItem::Frame(frame))
    }

    pub(crate) fn take_queued(&mut self) -> Vec<LaneItem> {
        let waiting = self.frames.len() + usize::from(self.next_frame.is_some());
        let last = self.delivered + waiting as u64;
        let mut items = Vec::with_capacity(waiting);
        while self.delivered < last {
            match self.try_next() {
                Some(item) => items.push(item),
                None => break,
            }
        }
        while let Some(change) = self.take_due_link() {
            items.push(LaneItem::Link(change));
        }
        items
    }

    fn take_due_link(&mut self) -> Option<LinkChange> {
        if self.next_link.is_none() {
            self.next_link = self.links.try_recv().ok();
        }
        self.next_link.take_if(|link| link.frames_before <= self.delivered).map(|link| link.change)
    }

    async fn recv_last_link(&mut self) -> Option<LaneItem> {
        let link = match self.next_link.take() {
            Some(link) => Some(link),
            None => self.links.recv().await,
        };
        link.map(|link| LaneItem::Link(link.change))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, PartialEq, Eq)]
    enum Seen {
        Frame(i64),
        Down(i64),
        Live(i64),
    }

    fn seen(item: LaneItem) -> Seen {
        match item {
            LaneItem::Frame(frame) => Seen::Frame(frame.recv_ms),
            LaneItem::Link(LinkChange { recv_ms, live: false }) => Seen::Down(recv_ms),
            LaneItem::Link(LinkChange { recv_ms, live: true }) => Seen::Live(recv_ms),
        }
    }

    async fn drain(mut queue: LaneQueue) -> Vec<Seen> {
        let mut items = Vec::new();
        while let Some(item) = queue.recv().await {
            items.push(seen(item));
        }
        items
    }

    fn open() -> (LaneFeed, LaneQueue, Arc<AtomicU64>) {
        let dropped = Arc::new(AtomicU64::new(0));
        let (feed, queue) = lane(dropped.clone());
        (feed, queue, dropped)
    }

    const TEXT: Utf8Bytes = Utf8Bytes::from_static("{}");

    #[tokio::test]
    async fn link_changes_come_out_between_the_frames_they_arrived_between() {
        let (feed, queue, _) = open();
        feed.link(1, true);
        feed.offer(2, &TEXT);
        feed.offer(3, &TEXT);
        feed.link(4, false);
        feed.link(5, true);
        feed.offer(6, &TEXT);
        feed.link(7, false);
        drop(feed);
        assert_eq!(drain(queue).await, [Seen::Live(1), Seen::Frame(2), Seen::Frame(3), Seen::Down(4), Seen::Live(5), Seen::Frame(6), Seen::Down(7)]);
    }

    #[tokio::test]
    async fn a_full_queue_drops_and_counts_frames_but_keeps_link_changes_in_place() {
        let (feed, mut queue, dropped) = open();
        for _ in 0..INPUT_CAPACITY + 25 {
            feed.offer(1, &TEXT);
        }
        feed.link(2, false);
        assert_eq!(dropped.load(Ordering::Relaxed), 25);
        assert!(matches!(queue.recv().await, Some(LaneItem::Frame(_))));
        feed.offer(3, &TEXT);
        drop(feed);
        let rest = drain(queue).await;
        assert_eq!(rest.len(), INPUT_CAPACITY + 1);
        assert_eq!(rest[INPUT_CAPACITY - 1..], [Seen::Down(2), Seen::Frame(3)]);
    }

    #[tokio::test]
    async fn taking_the_queue_returns_what_is_waiting_and_the_link_changes_after_it() {
        let (feed, mut queue, _) = open();
        feed.offer(1, &TEXT);
        feed.offer(2, &TEXT);
        feed.link(3, false);
        let taken: Vec<Seen> = queue.take_queued().into_iter().map(seen).collect();
        assert_eq!(taken, [Seen::Frame(1), Seen::Frame(2), Seen::Down(3)]);
        assert!(queue.take_queued().is_empty());
        feed.offer(4, &TEXT);
        drop(feed);
        assert_eq!(drain(queue).await, [Seen::Frame(4)]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_worker_reading_on_another_thread_never_sees_a_link_change_out_of_place() {
        let (feed, queue, dropped) = open();
        let reader = tokio::spawn(drain(queue));
        let expected: Vec<Seen> = (0..4_000).map(|at| if at % 3 == 1 { Seen::Down(at) } else { Seen::Frame(at) }).collect();
        for item in &expected {
            match item {
                Seen::Frame(at) => feed.offer(*at, &TEXT),
                Seen::Down(at) | Seen::Live(at) => feed.link(*at, matches!(item, Seen::Live(_))),
            }
        }
        drop(feed);
        assert_eq!(reader.await.unwrap(), expected);
        assert_eq!(dropped.load(Ordering::Relaxed), 0);
    }
}
