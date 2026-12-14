use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use crate::shared::TapParseStats;
use super::read::{RawWhaleTrade, Reading, mentions_whale_trade_type, read_whales};
use super::store::{PendingWhale, WhaleStore};
use crate::kst::KstTime;
use crate::shared::live_tap::{BlockingStore, INPUT_CAPACITY, REPORT_EVERY, delayed_interval, finish_task};

pub const FLUSH_EVERY: Duration = Duration::from_millis(250);
const MAX_PENDING_PER_DATE: usize = 65_536;

#[derive(Debug, Default)]
pub struct WhaleStats {
    dropped: AtomicU64,
    whales: AtomicU64,
    below_threshold: AtomicU64,
    unsigned: AtomicU64,
    skipped: AtomicU64,
    unreadable: AtomicU64,
    lines: AtomicU64,
    store_errors: AtomicU64,
}

impl WhaleStats {
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn whales(&self) -> u64 {
        self.whales.load(Ordering::Relaxed)
    }

    pub fn unsigned(&self) -> u64 {
        self.unsigned.load(Ordering::Relaxed)
    }

    pub fn lines(&self) -> u64 {
        self.lines.load(Ordering::Relaxed)
    }

    pub fn store_errors(&self) -> u64 {
        self.store_errors.load(Ordering::Relaxed)
    }

    fn add(counter: &AtomicU64, count: u64) {
        counter.fetch_add(count, Ordering::Relaxed);
    }
}

struct Frame {
    recv_ms: i64,
    text: Utf8Bytes,
}

#[derive(Clone)]
pub struct WhaleFeed {
    input: mpsc::Sender<Frame>,
    stats: Arc<WhaleStats>,
}

impl WhaleFeed {
    pub fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if !mentions_whale_trade_type(text.as_str()) {
            return;
        }
        if self.input.try_send(Frame { recv_ms, text: text.clone() }).is_err() {
            WhaleStats::add(&self.stats.dropped, 1);
        }
    }
}

pub struct WhaleWorker {
    task: JoinHandle<()>,
    stats: Arc<WhaleStats>,
}

impl WhaleWorker {
    pub fn stats(&self) -> Arc<WhaleStats> {
        self.stats.clone()
    }

    pub async fn finish(self) {
        finish_task(self.task, "공용 고래 로그 쓰기가 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub fn spawn(store: Box<dyn WhaleStore>) -> (WhaleFeed, WhaleWorker) {
    spawn_counted(store, Arc::new(TapParseStats::default()))
}

pub(crate) fn spawn_counted(store: Box<dyn WhaleStore>, parse_stats: Arc<TapParseStats>) -> (WhaleFeed, WhaleWorker) {
    let (input, frames) = mpsc::channel(INPUT_CAPACITY);
    let stats = Arc::new(WhaleStats::default());
    let task = tokio::spawn(run(frames, store, stats.clone(), parse_stats));
    (WhaleFeed { input, stats: stats.clone() }, WhaleWorker { task, stats })
}

pub(crate) struct Aggregator {
    store: BlockingStore<Box<dyn WhaleStore>>,
    pending: BTreeMap<u32, Vec<PendingWhale>>,
    stats: Arc<WhaleStats>,
    parse_stats: Arc<TapParseStats>,
}

async fn run(mut frames: mpsc::Receiver<Frame>, store: Box<dyn WhaleStore>, stats: Arc<WhaleStats>, parse_stats: Arc<TapParseStats>) {
    let mut flush = delayed_interval(FLUSH_EVERY);
    let mut report = delayed_interval(REPORT_EVERY);
    let mut aggregator = Aggregator::with_counter(store, stats, parse_stats);
    loop {
        tokio::select! {
            received = frames.recv() => match received {
                Some(frame) => aggregator.take(frame),
                None => break,
            },
            _ = flush.tick() => {
                aggregator.take_queued(&mut frames);
                aggregator.flush().await;
            }
            _ = report.tick() => aggregator.report(),
        }
    }
    aggregator.flush().await;
    aggregator.finish().await;
}

impl Aggregator {
    pub(crate) fn new(store: Box<dyn WhaleStore>, stats: Arc<WhaleStats>) -> Aggregator {
        Aggregator { store: BlockingStore::new(store), pending: BTreeMap::new(), stats, parse_stats: Arc::new(TapParseStats::default()) }
    }

    fn with_counter(store: Box<dyn WhaleStore>, stats: Arc<WhaleStats>, parse_stats: Arc<TapParseStats>) -> Aggregator {
        Aggregator { store: BlockingStore::new(store), pending: BTreeMap::new(), stats, parse_stats }
    }

    pub(crate) fn record_dropped(&self, count: u64) {
        WhaleStats::add(&self.stats.dropped, count);
    }

    pub(crate) fn record_reading(&self, reading: Reading) {
        WhaleStats::add(&self.stats.whales, reading.whales);
        WhaleStats::add(&self.stats.below_threshold, reading.below_threshold);
        WhaleStats::add(&self.stats.unsigned, reading.unsigned);
        WhaleStats::add(&self.stats.skipped, reading.skipped);
    }

    pub(crate) fn record_unreadable(&self) {
        WhaleStats::add(&self.stats.unreadable, 1);
    }

    pub(crate) fn push_whale(&mut self, recv_ms: i64, trade: RawWhaleTrade<'_>) {
        let date = KstTime::from_unix_ms(recv_ms).date;
        let bucket = self.pending.entry(date).or_default();
        if bucket.len() >= MAX_PENDING_PER_DATE {
            WhaleStats::add(&self.stats.dropped, 1);
            return;
        }
        bucket.push(to_pending(recv_ms, trade));
    }

    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut dyn WhaleStore) -> T + Send + 'static) -> Option<T> {
        self.store
            .run(move |store| work(store.as_mut()), "공용 고래 로그 파일 작업이 멈춰 이 자식의 고래 기록을 그만둡니다")
            .await
    }

    fn take(&mut self, frame: Frame) {
        let recv_ms = frame.recv_ms;
        self.parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
        let mut pushed = Vec::new();
        let read = read_whales(frame.text.as_str(), |trade| pushed.push(to_pending(recv_ms, trade)));
        match read {
            Ok(reading) => {
                self.record_reading(reading);
                if !pushed.is_empty() {
                    let date = KstTime::from_unix_ms(recv_ms).date;
                    let bucket = self.pending.entry(date).or_default();
                    let available = MAX_PENDING_PER_DATE.saturating_sub(bucket.len());
                    if pushed.len() > available {
                        let dropped = (pushed.len() - available) as u64;
                        WhaleStats::add(&self.stats.dropped, dropped);
                        pushed.truncate(available);
                    }
                    bucket.extend(pushed);
                }
            }
            Err(_) => self.record_unreadable(),
        }
    }

    fn take_queued(&mut self, frames: &mut mpsc::Receiver<Frame>) {
        for _ in 0..frames.len() {
            match frames.try_recv() {
                Ok(frame) => self.take(frame),
                Err(_) => break,
            }
        }
    }

    pub(crate) async fn flush(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let batches: Vec<(u32, Vec<PendingWhale>)> = std::mem::take(&mut self.pending).into_iter().collect();
        for (date, entries) in batches {
            if entries.is_empty() {
                continue;
            }
            let count = entries.len() as u64;
            let retry_entries = entries.clone();
            match self.with_store(move |store| store.append(date, &entries)).await {
                Some(Ok(())) => WhaleStats::add(&self.stats.lines, count),
                Some(Err(error)) => {
                    tracing::warn!(%error, date, "공용 고래 로그를 파일에 덧붙이지 못했습니다. 다음 주기에 다시 씁니다");
                    WhaleStats::add(&self.stats.store_errors, 1);
                    let bucket = self.pending.entry(date).or_default();
                    let keep = MAX_PENDING_PER_DATE.saturating_sub(bucket.len());
                    let mut combined = retry_entries;
                    combined.truncate(keep);
                    combined.append(bucket);
                    *bucket = combined;
                }
                None => {}
            }
        }
    }

    pub(crate) async fn finish(&mut self) {
        if let Some(Err(error)) = self.with_store(|store| store.finish()).await {
            tracing::warn!(%error, "공용 고래 로그 파일을 마무리하지 못했습니다");
        }
    }

    pub(crate) fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            whales = stats.whales.load(Ordering::Relaxed),
            lines = stats.lines.load(Ordering::Relaxed),
            below_threshold = stats.below_threshold.load(Ordering::Relaxed),
            unsigned = stats.unsigned.load(Ordering::Relaxed),
            dropped = stats.dropped.load(Ordering::Relaxed),
            skipped = stats.skipped.load(Ordering::Relaxed),
            unreadable = stats.unreadable.load(Ordering::Relaxed),
            store_errors = stats.store_errors.load(Ordering::Relaxed),
            "공용 고래 로그 누계"
        );
    }
}

fn to_pending(recv_ms: i64, trade: RawWhaleTrade<'_>) -> PendingWhale {
    PendingWhale {
        at_ms: recv_ms,
        sec: trade.sec,
        symbol: trade.symbol.to_owned(),
        side: trade.side,
        price_won: trade.price_won,
        qty: trade.qty,
        amount_won: trade.amount_won,
        venue: trade.venue,
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::Mutex;

    use server::shared_data::{WhaleLogSide, WhaleLogVenue};

    use super::*;

    type WhaleBatch = (u32, Vec<PendingWhale>);

    struct MemWhaleStore {
        batches: Arc<Mutex<Vec<WhaleBatch>>>,
        fail_first: bool,
        first_failed: Arc<tokio::sync::Notify>,
    }

    impl WhaleStore for MemWhaleStore {
        fn append(&mut self, date: u32, entries: &[PendingWhale]) -> io::Result<()> {
            if self.fail_first {
                self.fail_first = false;
                self.first_failed.notify_one();
                return Err(io::Error::other("일시적 쓰기 오류"));
            }
            self.batches.lock().unwrap().push((date, entries.to_vec()));
            Ok(())
        }

        fn finish(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct PanickingStore;

    impl WhaleStore for PanickingStore {
        fn append(&mut self, _date: u32, _entries: &[PendingWhale]) -> io::Result<()> {
            panic!("의도된 고래 저장소 패닉")
        }

        fn finish(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn batches_whales_retries_after_store_error_and_flushes_on_finish() {
        let batches = Arc::new(Mutex::new(Vec::new()));
        let first_failed = Arc::new(tokio::sync::Notify::new());
        let store = MemWhaleStore { batches: batches.clone(), fail_first: true, first_failed: first_failed.clone() };
        let (feed, worker) = spawn(Box::new(store));
        let stats = worker.stats();
        let recv_ms = 1_796_259_612_340;
        let frame = Utf8Bytes::from(
            r#"{"trnm":"REAL","data":[
                {"type":"0B","item":"005930_AL","values":{"20":"090012","10":"+78200","15":"+1500","9081":"KRX"}},
                {"type":"0B","item":"005930_AL","values":{"20":"090012","10":"78200","15":"1500","9081":"KRX"}},
                {"type":"0B","item":"000660_AL","values":{"20":"090013","10":"-200000","15":"-100","9081":"NXT"}}
            ]}"#,
        );
        feed.offer(recv_ms, &frame);
        first_failed.notified().await;
        drop(feed);
        worker.finish().await;

        assert_eq!(stats.whales(), 2);
        assert_eq!(stats.unsigned(), 1);
        assert_eq!(stats.store_errors(), 1);
        assert_eq!(stats.lines(), 2);

        let written = batches.lock().unwrap();
        assert_eq!(written.len(), 1);
        assert_eq!(written[0].1.len(), 2);
        assert_eq!(written[0].1[0].side, WhaleLogSide::Buy);
        assert_eq!(written[0].1[0].venue, WhaleLogVenue::Krx);
        assert_eq!(written[0].1[1].side, WhaleLogSide::Sell);
        assert_eq!(written[0].1[1].venue, WhaleLogVenue::Nxt);
    }

    #[tokio::test]
    async fn a_panicking_whale_store_does_not_block_offer_or_finish() {
        let (feed, worker) = spawn(Box::new(PanickingStore));
        let frame = Utf8Bytes::from(r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{"20":"090012","10":"+78200","15":"+1500"}}]}"#);
        feed.offer(1_796_259_612_340, &frame);
        drop(feed);
        worker.finish().await;
    }
}
