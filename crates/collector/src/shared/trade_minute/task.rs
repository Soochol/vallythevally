use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use shared_data::TradeMinuteLine;

use super::read::RawTrade;
use super::state::MinuteState;
use super::store::TradeMinuteStore;
use crate::collect::session::WallClock;
use crate::kst::KstTime;
use crate::shared::lane::BlockingStore;

pub(crate) const TICK_EVERY: Duration = Duration::from_secs(1);
const CLOSE_GRACE_MS: u32 = 1_000;
const MS_PER_MINUTE: u32 = 60_000;

#[derive(Debug, Default)]
pub struct TradeMinuteStats {
    dropped: Arc<AtomicU64>,
    trades: AtomicU64,
    skipped: AtomicU64,
    unreadable: AtomicU64,
    too_late: AtomicU64,
    lines: AtomicU64,
    store_errors: AtomicU64,
}

impl TradeMinuteStats {
    pub(crate) fn counting_drops_in(dropped: Arc<AtomicU64>) -> TradeMinuteStats {
        TradeMinuteStats { dropped, ..TradeMinuteStats::default() }
    }

    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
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

pub(crate) struct Aggregator {
    store: BlockingStore<Box<dyn TradeMinuteStore>>,
    wall: Arc<dyn WallClock>,
    state: MinuteState,
    stats: Arc<TradeMinuteStats>,
}

impl Aggregator {
    pub(crate) fn new(store: Box<dyn TradeMinuteStore>, wall: Arc<dyn WallClock>, stats: Arc<TradeMinuteStats>) -> Aggregator {
        Aggregator { store: BlockingStore::new(store), wall, state: MinuteState::default(), stats }
    }

    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut dyn TradeMinuteStore) -> T + Send + 'static) -> Option<T> {
        self.store
            .run(move |store| work(store.as_mut()), "1분 체결 파일 작업이 멈춰 이 자식의 1분 체결 쓰기를 그만둡니다")
            .await
    }

    pub(crate) async fn prepare_frame(&mut self, recv_ms: i64) -> bool {
        let kst = KstTime::from_unix_ms(recv_ms);
        let minute = (kst.ms_of_day / MS_PER_MINUTE) as u16;
        if self.state.is_too_late(kst.date, minute) {
            TradeMinuteStats::add(&self.stats.too_late, 1);
            return false;
        }
        if let Some((open_date, open_minute)) = self.state.open_key()
            && (kst.date, minute) > (open_date, open_minute)
        {
            self.flush_open().await;
            if kst.date != open_date {
                self.state.clear_written();
            }
        }
        self.state.ensure_open(kst.date, minute);
        true
    }

    pub(crate) fn apply_trade(&mut self, trade: RawTrade<'_>) {
        self.state.push(trade.code, trade.sec, trade.price, trade.quantity);
    }

    pub(crate) fn record_read(&self, trades: u64, skipped: u64) {
        TradeMinuteStats::add(&self.stats.trades, trades);
        TradeMinuteStats::add(&self.stats.skipped, skipped);
    }

    pub(crate) fn record_unreadable(&self) {
        TradeMinuteStats::add(&self.stats.unreadable, 1);
    }

    pub(crate) async fn close_if_elapsed(&mut self) {
        if self.state.is_elapsed(self.wall.now_ms(), CLOSE_GRACE_MS) {
            self.flush_open().await;
        }
    }

    async fn flush_open(&mut self) {
        let Some((date, lines)) = self.state.close_open() else {
            return;
        };
        self.write_lines(date, lines).await;
    }

    pub(crate) async fn flush_for_finish(&mut self) {
        let Some((date, lines)) = self.state.flush_for_finish() else {
            return;
        };
        self.write_lines(date, lines).await;
    }

    async fn write_lines(&mut self, date: u32, lines: Vec<(String, TradeMinuteLine)>) {
        if lines.is_empty() {
            return;
        }
        let count = lines.len() as u64;
        match self.with_store(move |store| store.append(date, &lines)).await {
            Some(Ok(())) => {
                TradeMinuteStats::add(&self.stats.lines, count);
                self.state.clear_written();
            }
            Some(Err(error)) => {
                tracing::warn!(%error, date, "1분 체결을 파일에 덧붙이지 못했습니다. 다음 분에 이어 씁니다");
                TradeMinuteStats::add(&self.stats.store_errors, 1);
            }
            None => {}
        }
    }

    pub(crate) async fn finish(&mut self) {
        if let Some(Err(error)) = self.with_store(|store| store.finish()).await {
            tracing::warn!(%error, "1분 체결 파일을 마무리하지 못했습니다");
        }
    }

    pub(crate) fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            trades = stats.trades.load(Ordering::Relaxed),
            lines = stats.lines.load(Ordering::Relaxed),
            dropped = stats.dropped.load(Ordering::Relaxed),
            skipped = stats.skipped.load(Ordering::Relaxed),
            unreadable = stats.unreadable.load(Ordering::Relaxed),
            too_late = stats.too_late.load(Ordering::Relaxed),
            store_errors = stats.store_errors.load(Ordering::Relaxed),
            "1분 체결 쓰기 누계"
        );
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use tokio_tungstenite::tungstenite::Utf8Bytes;

    use super::*;
    use crate::protocol::KeyName;
    use crate::shared::{LiveTapConfig, spawn_live_tap};

    struct FixedWall(i64);

    impl WallClock for FixedWall {
        fn now_ms(&self) -> i64 {
            self.0
        }
    }

    struct PanickingStore;

    impl TradeMinuteStore for PanickingStore {
        fn append(&mut self, _date: u32, _lines: &[(String, TradeMinuteLine)]) -> io::Result<()> {
            panic!("의도된 저장소 패닉")
        }

        fn finish(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_panicking_store_does_not_block_offer_or_finish() {
        let config = LiveTapConfig { trades: Some(Box::new(PanickingStore)), ..LiveTapConfig::none() };
        let (feed, worker) = spawn_live_tap(config, KeyName::parse("k1").unwrap(), Arc::new(FixedWall(1_795_359_600_000))).unwrap();
        let frame = Utf8Bytes::from(r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{"20":"090001","10":"71000","15":"1"}}]}"#);
        feed.offer_frame(1_795_359_600_000 + 9 * 3_600_000, &frame);
        feed.offer_frame(1_795_359_600_000 + 9 * 3_600_000 + 60_000, &frame);
        drop(feed);
        worker.finish().await;
    }
}
