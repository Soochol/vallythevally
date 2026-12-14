use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use super::archive::CLOSE_AFTER_MS_OF_DAY;
use crate::shared::TapParseStats;
use super::read::{RawTick, mentions_minute_type, read_ticks};
use super::state::{Applied, Day, max_sec_for_day};
use super::store::MinuteStore;
use crate::kst::KstTime;
use crate::shared::live_tap::{BlockingStore, INPUT_CAPACITY, REPORT_EVERY, delayed_interval, finish_task};

pub const FLUSH_EVERY: Duration = Duration::from_secs(5);

#[derive(Debug, Default)]
pub struct MinuteStats {
    dropped: AtomicU64,
    ticks: AtomicU64,
    skipped: AtomicU64,
    unreadable: AtomicU64,
    too_late: AtomicU64,
    future: AtomicU64,
    lines: AtomicU64,
    store_errors: AtomicU64,
}

impl MinuteStats {
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn ticks(&self) -> u64 {
        self.ticks.load(Ordering::Relaxed)
    }

    pub fn future(&self) -> u64 {
        self.future.load(Ordering::Relaxed)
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
pub struct MinuteFeed {
    input: mpsc::Sender<Frame>,
    stats: Arc<MinuteStats>,
}

impl MinuteFeed {
    pub fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if !mentions_minute_type(text.as_str()) {
            return;
        }
        if self.input.try_send(Frame { recv_ms, text: text.clone() }).is_err() {
            MinuteStats::add(&self.stats.dropped, 1);
        }
    }
}

pub struct MinuteWorker {
    task: JoinHandle<()>,
    stats: Arc<MinuteStats>,
}

impl MinuteWorker {
    pub fn stats(&self) -> Arc<MinuteStats> {
        self.stats.clone()
    }

    pub async fn finish(self) {
        finish_task(self.task, "분봉 집계가 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub fn spawn(store: Box<dyn MinuteStore>, now_ms: i64) -> (MinuteFeed, MinuteWorker) {
    spawn_counted(store, now_ms, Arc::new(TapParseStats::default()))
}

pub(crate) fn spawn_counted(store: Box<dyn MinuteStore>, now_ms: i64, parse_stats: Arc<TapParseStats>) -> (MinuteFeed, MinuteWorker) {
    let (input, frames) = mpsc::channel(INPUT_CAPACITY);
    let stats = Arc::new(MinuteStats::default());
    let task = tokio::spawn(run(frames, store, stats.clone(), now_ms, parse_stats));
    (MinuteFeed { input, stats: stats.clone() }, MinuteWorker { task, stats })
}

pub(crate) struct Aggregator {
    store: BlockingStore<Box<dyn MinuteStore>>,
    day: Option<Day>,
    as_of_ms: i64,
    last_recv_ms: i64,
    started_now_ms: i64,
    started_at: tokio::time::Instant,
    closed_date: Option<u32>,
    dirty_since_close: bool,
    stats: Arc<MinuteStats>,
    parse_stats: Arc<TapParseStats>,
}

async fn run(mut frames: mpsc::Receiver<Frame>, store: Box<dyn MinuteStore>, stats: Arc<MinuteStats>, now_ms: i64, parse_stats: Arc<TapParseStats>) {
    let mut flush = delayed_interval(FLUSH_EVERY);
    let mut report = delayed_interval(REPORT_EVERY);
    let mut aggregator = Aggregator::with_counter(store, now_ms, stats, parse_stats);
    aggregator.open_day(KstTime::from_unix_ms(now_ms).date).await;
    loop {
        tokio::select! {
            received = frames.recv() => match received {
                Some(frame) => aggregator.take(frame).await,
                None => break,
            },
            _ = flush.tick() => {
                aggregator.take_queued(&mut frames).await;
                aggregator.flush().await;
            }
            _ = report.tick() => aggregator.report(),
        }
    }
    aggregator.flush().await;
    aggregator.finish().await;
}

impl Aggregator {
    pub(crate) fn new(store: Box<dyn MinuteStore>, now_ms: i64, stats: Arc<MinuteStats>) -> Aggregator {
        Aggregator::with_counter(store, now_ms, stats, Arc::new(TapParseStats::default()))
    }

    fn with_counter(store: Box<dyn MinuteStore>, now_ms: i64, stats: Arc<MinuteStats>, parse_stats: Arc<TapParseStats>) -> Aggregator {
        Aggregator {
            store: BlockingStore::new(store),
            day: None,
            as_of_ms: now_ms,
            last_recv_ms: now_ms,
            started_now_ms: now_ms,
            started_at: tokio::time::Instant::now(),
            closed_date: None,
            dirty_since_close: false,
            stats,
            parse_stats,
        }
    }

    fn effective_now_ms(&self) -> i64 {
        let elapsed_ms = self.started_at.elapsed().as_millis().min(i64::MAX as u128) as i64;
        self.as_of_ms.max(self.started_now_ms.saturating_add(elapsed_ms))
    }

    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut dyn MinuteStore) -> T + Send + 'static) -> Option<T> {
        self.store
            .run(move |store| work(store.as_mut()), "분봉 파일 작업이 멈춰 이 자식의 분봉 집계를 그만둡니다")
            .await
    }

    pub(crate) async fn open_day(&mut self, date: u32) {
        let loaded = self.with_store(move |store| store.load(date)).await;
        let bars = match loaded {
            Some(Ok(bars)) => bars,
            Some(Err(error)) => {
                tracing::warn!(%error, date, "그날 분봉 파일을 읽지 못해 빈 상태로 시작합니다");
                MinuteStats::add(&self.stats.store_errors, 1);
                Vec::new()
            }
            None => Vec::new(),
        };
        let max_sec = max_sec_for_day(self.effective_now_ms(), date);
        let ignored = bars.iter().filter(|bar| bar.minute > (max_sec / 60) as u16 || bar.last_sec > max_sec).count();
        if ignored > 0 {
            tracing::warn!(date, ignored, max_sec, "현재 시각보다 앞선 저장 분봉을 재시작 시 무시합니다");
        }
        self.day = Some(Day::resumed(date, bars, max_sec));
        self.closed_date = None;
        self.dirty_since_close = false;
        let written_at = self.effective_now_ms().div_euclid(1000);
        if let Some(Err(error)) = self.with_store(move |store| store.backfill_and_prune(date, written_at)).await {
            tracing::warn!(%error, date, "지난 닫힌 분봉을 메우거나 정리하지 못했습니다");
            MinuteStats::add(&self.stats.store_errors, 1);
        }
    }

    pub(crate) async fn prepare_day(&mut self, recv_ms: i64) {
        self.last_recv_ms = recv_ms;
        let new_date = KstTime::from_unix_ms(recv_ms).date;
        let prev_date = self.day.as_ref().map(Day::date);
        if prev_date != Some(new_date) {
            self.flush_dirty().await;
            self.as_of_ms = self.as_of_ms.max(recv_ms);
            if let Some(prev) = prev_date
                && prev < new_date
                && (self.closed_date != Some(prev) || self.dirty_since_close)
            {
                self.close_day(prev).await;
            }
            self.open_day(new_date).await;
        } else {
            self.as_of_ms = self.as_of_ms.max(recv_ms);
        }
    }

    pub(crate) fn apply_tick(&mut self, tick: &RawTick<'_>) {
        let Some(day) = self.day.as_mut() else { return };
        let max_sec = max_sec_for_day(self.last_recv_ms, day.date());
        match day.apply(tick, max_sec) {
            Applied::Counted => MinuteStats::add(&self.stats.ticks, 1),
            Applied::TooLate => MinuteStats::add(&self.stats.too_late, 1),
            Applied::Future => MinuteStats::add(&self.stats.future, 1),
        }
    }

    pub(crate) fn record_skipped(&self, count: u64) {
        MinuteStats::add(&self.stats.skipped, count);
    }

    pub(crate) fn record_unreadable(&self) {
        MinuteStats::add(&self.stats.unreadable, 1);
    }

    pub(crate) fn record_dropped(&self, count: u64) {
        MinuteStats::add(&self.stats.dropped, count);
    }

    async fn take(&mut self, frame: Frame) {
        self.prepare_day(frame.recv_ms).await;
        self.parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
        let read = read_ticks(frame.text.as_str(), |tick| self.apply_tick(&tick));
        match read {
            Ok(reading) => self.record_skipped(reading.skipped),
            Err(_) => self.record_unreadable(),
        }
    }

    async fn take_queued(&mut self, frames: &mut mpsc::Receiver<Frame>) {
        for _ in 0..frames.len() {
            match frames.try_recv() {
                Ok(frame) => self.take(frame).await,
                Err(_) => break,
            }
        }
    }

    pub(crate) async fn flush(&mut self) {
        self.flush_dirty().await;
        self.maybe_close_after_market().await;
    }

    async fn flush_dirty(&mut self) {
        let Some(day) = self.day.as_ref() else {
            return;
        };
        let bars = day.dirty_bars();
        if bars.is_empty() {
            return;
        }
        let (date, as_of, count) = (day.date(), self.as_of_ms.div_euclid(1000), bars.len() as u64);
        match self.with_store(move |store| store.append(date, &bars, as_of)).await {
            Some(Ok(())) => {
                MinuteStats::add(&self.stats.lines, count);
                if let Some(day) = self.day.as_mut() {
                    day.settle();
                }
                self.dirty_since_close = true;
            }
            Some(Err(error)) => {
                tracing::warn!(%error, date, "분봉을 파일에 덧붙이지 못했습니다. 다음 5초에 다시 시도합니다");
                MinuteStats::add(&self.stats.store_errors, 1);
            }
            None => {}
        }
    }

    async fn close_day(&mut self, date: u32) {
        let written_at = self.effective_now_ms().div_euclid(1000);
        match self.with_store(move |store| store.close_day(date, written_at)).await {
            Some(Ok(())) => {
                self.closed_date = Some(date);
                self.dirty_since_close = false;
            }
            Some(Err(error)) => {
                tracing::warn!(%error, date, "닫힌 분봉 파일을 쓰지 못했습니다");
                MinuteStats::add(&self.stats.store_errors, 1);
            }
            None => {}
        }
    }

    async fn maybe_close_after_market(&mut self) {
        let Some(day_date) = self.day.as_ref().map(Day::date) else {
            return;
        };
        let now_kst = KstTime::from_unix_ms(self.effective_now_ms());
        let past_close = now_kst.date > day_date
            || (now_kst.date == day_date && now_kst.ms_of_day >= CLOSE_AFTER_MS_OF_DAY);
        if !past_close {
            return;
        }
        if self.closed_date != Some(day_date) || self.dirty_since_close {
            self.close_day(day_date).await;
        }
    }

    pub(crate) async fn finish(&mut self) {
        self.maybe_close_after_market().await;
        if let Some(Err(error)) = self.with_store(|store| store.finish()).await {
            tracing::warn!(%error, "분봉 파일을 동기화하지 못했습니다");
        }
    }

    pub(crate) fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            ticks = stats.ticks.load(Ordering::Relaxed),
            lines = stats.lines.load(Ordering::Relaxed),
            dropped = stats.dropped.load(Ordering::Relaxed),
            skipped = stats.skipped.load(Ordering::Relaxed),
            unreadable = stats.unreadable.load(Ordering::Relaxed),
            too_late = stats.too_late.load(Ordering::Relaxed),
            future = stats.future.load(Ordering::Relaxed),
            store_errors = stats.store_errors.load(Ordering::Relaxed),
            "분봉 집계 누계"
        );
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::atomic::AtomicUsize;

    use domain::{KstDate, KstTime as DomainKstTime, TimeOfDay};
    use server::shared_data::{
        ClosedMinutePeriod, DataKind, FeedWriter, Header, MinuteBar, MinuteInstrument, MinuteVenue, minute_closed,
        minute_path,
    };
    use tokio::sync::Notify;

    use super::*;
    use crate::protocol::KeyName;
    use crate::shared::minute::FileMinuteStore;

    fn kst_ms(ymd: &str, h: u32, m: u32, s: u32) -> i64 {
        let date = KstDate::parse_yyyymmdd(ymd).unwrap();
        let tod = TimeOfDay::hms(h, m, s).unwrap();
        DomainKstTime::from_kst_civil(date, tod).unix() * 1000
    }

    fn stock_frame(code: &str, hhmmss: &str, price: u32, qty: u32) -> Utf8Bytes {
        Utf8Bytes::from(format!(
            r#"{{"trnm":"REAL","data":[{{"type":"0B","item":"{code}_AL","values":{{"20":"{hhmmss}","10":"{price}","15":"{qty}","9081":"KRX"}}}}]}}"#
        ))
    }

    struct TrackedStore {
        inner: FileMinuteStore,
        opened: Arc<Notify>,
        appended: Arc<Notify>,
        closed: Arc<Notify>,
        close_count: Arc<AtomicUsize>,
    }

    impl MinuteStore for TrackedStore {
        fn load(&mut self, date: u32) -> io::Result<Vec<MinuteBar>> {
            self.inner.load(date)
        }

        fn append(&mut self, date: u32, bars: &[MinuteBar], as_of: i64) -> io::Result<()> {
            let result = self.inner.append(date, bars, as_of);
            self.appended.notify_one();
            result
        }

        fn finish(&mut self) -> io::Result<()> {
            self.inner.finish()
        }

        fn close_day(&mut self, date: u32, written_at: i64) -> io::Result<()> {
            let result = self.inner.close_day(date, written_at);
            self.close_count.fetch_add(1, Ordering::SeqCst);
            self.closed.notify_one();
            result
        }

        fn backfill_and_prune(&mut self, today: u32, written_at: i64) -> io::Result<()> {
            let result = self.inner.backfill_and_prune(today, written_at);
            self.opened.notify_one();
            result
        }
    }

    #[tokio::test(start_paused = true)]
    async fn aggregator_backfills_past_days_on_startup() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let prev = KstDate::new(2026, 11, 22).unwrap();
        let header = Header::new(DataKind::Minute, prev, 1_795_300_000, 1_795_300_000, Vec::new());
        let mut writer = FeedWriter::open_at(&minute_path(&shared, "20261122", "k1"), header).unwrap();
        writer
            .append(&MinuteBar {
                symbol: "005930".to_owned(),
                instrument: MinuteInstrument::Stock,
                venue: Some(MinuteVenue::Krx),
                minute: 540,
                open: 70000.0,
                high: 70500.0,
                low: 69900.0,
                close: 70200.0,
                volume: 10,
                value: 702_000,
                trades: 1,
                first_sec: 32401,
                last_sec: 32410,
            })
            .unwrap();
        writer.sync().unwrap();

        let store = Box::new(FileMinuteStore::new(shared.clone(), KeyName::parse("k1").unwrap()));
        let mut agg = Aggregator::new(store, kst_ms("20261123", 9, 0, 0), Arc::new(MinuteStats::default()));
        agg.open_day(20261123).await;
        agg.finish().await;

        let loaded = minute_closed::read_period(&shared, ClosedMinutePeriod::M1).unwrap();
        assert_eq!(loaded.days.len(), 1);
        assert_eq!(loaded.days[0].date, prev);
        assert_eq!(loaded.days[0].stock_bars("005930").count(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn closes_after_20_00_kst_via_virtual_clock_and_recloses_on_late_tick() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let start_ms = kst_ms("20261123", 19, 59, 50);
        let opened = Arc::new(Notify::new());
        let appended = Arc::new(Notify::new());
        let closed = Arc::new(Notify::new());
        let close_count = Arc::new(AtomicUsize::new(0));
        let store = Box::new(TrackedStore {
            inner: FileMinuteStore::new(shared.clone(), KeyName::parse("k1").unwrap()),
            opened: opened.clone(),
            appended: appended.clone(),
            closed: closed.clone(),
            close_count: close_count.clone(),
        });
        let (feed, worker) = spawn(store, start_ms);
        opened.notified().await;

        feed.offer(start_ms, &stock_frame("005930", "151900", 70000, 10));
        tokio::time::advance(FLUSH_EVERY).await;
        appended.notified().await;
        assert_eq!(close_count.load(Ordering::SeqCst), 0);
        assert!(minute_closed::available_days(&shared, ClosedMinutePeriod::M1).unwrap().is_empty());

        tokio::time::advance(FLUSH_EVERY).await;
        closed.notified().await;
        assert_eq!(close_count.load(Ordering::SeqCst), 1);
        let first_close = minute_closed::read_period(&shared, ClosedMinutePeriod::M1).unwrap();
        assert_eq!(first_close.days.len(), 1);
        assert_eq!(first_close.days[0].stock_bars("005930").count(), 1);

        tokio::time::advance(FLUSH_EVERY).await;
        tokio::task::yield_now().await;
        assert_eq!(close_count.load(Ordering::SeqCst), 1);

        feed.offer(kst_ms("20261123", 20, 0, 8), &stock_frame("005930", "153000", 71000, 20));
        tokio::time::advance(FLUSH_EVERY).await;
        closed.notified().await;
        assert_eq!(close_count.load(Ordering::SeqCst), 2);
        let second_close = minute_closed::read_period(&shared, ClosedMinutePeriod::M1).unwrap();
        assert_eq!(second_close.days.len(), 1);
        assert_eq!(second_close.days[0].stock_bars("005930").count(), 2);

        drop(feed);
        worker.finish().await;
        assert_eq!(close_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn date_rollover_closes_previous_day_before_opening_new_day() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let store = Box::new(FileMinuteStore::new(shared.clone(), KeyName::parse("k1").unwrap()));
        let mut agg = Aggregator::new(store, kst_ms("20261123", 15, 0, 0), Arc::new(MinuteStats::default()));
        agg.open_day(20261123).await;

        agg.take(Frame {
            recv_ms: kst_ms("20261123", 15, 1, 0),
            text: stock_frame("005930", "150100", 70000, 10),
        })
        .await;
        assert!(minute_closed::available_days(&shared, ClosedMinutePeriod::M1).unwrap().is_empty());

        agg.take(Frame {
            recv_ms: kst_ms("20261124", 9, 0, 1),
            text: stock_frame("005930", "090001", 72000, 5),
        })
        .await;
        agg.flush().await;
        agg.finish().await;

        let closed = minute_closed::read_period(&shared, ClosedMinutePeriod::M1).unwrap();
        assert_eq!(closed.days.len(), 1);
        assert_eq!(closed.days[0].date, KstDate::new(2026, 11, 23).unwrap());
        assert_eq!(closed.days[0].stock_bars("005930").map(|bar| bar.close).collect::<Vec<_>>(), vec![70000]);
    }

    #[tokio::test(start_paused = true)]
    async fn future_tick_does_not_poison_newest_minute_for_normal_ticks() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let store = Box::new(FileMinuteStore::new(shared.clone(), KeyName::parse("k1").unwrap()));
        let stats = Arc::new(MinuteStats::default());
        let mut agg = Aggregator::new(store, kst_ms("20261123", 9, 0, 0), stats.clone());
        agg.open_day(20261123).await;

        agg.take(Frame {
            recv_ms: kst_ms("20261123", 9, 0, 10),
            text: stock_frame("005930", "235959", 70000, 10),
        })
        .await;
        agg.take(Frame {
            recv_ms: kst_ms("20261123", 9, 0, 11),
            text: stock_frame("000660", "090011", 100000, 5),
        })
        .await;
        agg.flush().await;
        agg.finish().await;

        assert_eq!(stats.too_late.load(Ordering::Relaxed), 0);
        assert_eq!(stats.future(), 1);
        assert_eq!(stats.ticks(), 1);
        let bars = FileMinuteStore::new(shared, KeyName::parse("k1").unwrap()).load(20261123).unwrap();
        assert!(bars.iter().all(|bar| bar.symbol == "000660"), "{bars:?}");
        assert!(!bars.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn restart_ignores_stored_future_bar_above_current_time() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let day = KstDate::new(2026, 11, 23).unwrap();
        let header = Header::new(DataKind::Minute, day, 1_795_395_600, 1_795_395_600, Vec::new());
        let mut writer = FeedWriter::open_at(&minute_path(&shared, "20261123", "k1"), header).unwrap();
        writer
            .append(&MinuteBar {
                symbol: "005930".to_owned(),
                instrument: MinuteInstrument::Stock,
                venue: Some(MinuteVenue::Krx),
                minute: 23 * 60 + 59,
                open: 70000.0,
                high: 70000.0,
                low: 70000.0,
                close: 70000.0,
                volume: 1,
                value: 70000,
                trades: 1,
                first_sec: 86399,
                last_sec: 86399,
            })
            .unwrap();
        writer.sync().unwrap();

        let store = Box::new(FileMinuteStore::new(shared, KeyName::parse("k1").unwrap()));
        let stats = Arc::new(MinuteStats::default());
        let mut agg = Aggregator::new(store, kst_ms("20261123", 9, 5, 0), stats.clone());
        agg.open_day(20261123).await;
        agg.take(Frame {
            recv_ms: kst_ms("20261123", 9, 5, 10),
            text: stock_frame("000660", "090510", 100000, 5),
        })
        .await;
        assert_eq!(stats.too_late.load(Ordering::Relaxed), 0);
        assert_eq!(stats.ticks(), 1);
        agg.finish().await;
    }

    #[tokio::test(start_paused = true)]
    async fn tolerance_allows_small_clock_lead_and_delayed_ticks_but_skips_beyond_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path().to_path_buf();
        let store = Box::new(FileMinuteStore::new(shared, KeyName::parse("k1").unwrap()));
        let stats = Arc::new(MinuteStats::default());
        let mut agg = Aggregator::new(store, kst_ms("20261123", 9, 5, 0), stats.clone());
        agg.open_day(20261123).await;

        let recv_ms = kst_ms("20261123", 9, 5, 0);
        agg.take(Frame { recv_ms, text: stock_frame("005930", "090600", 70000, 1) }).await;
        agg.take(Frame { recv_ms, text: stock_frame("005930", "090601", 70000, 1) }).await;
        agg.take(Frame { recv_ms, text: stock_frame("000660", "090100", 100000, 1) }).await;
        agg.finish().await;

        assert_eq!(stats.ticks(), 2);
        assert_eq!(stats.future(), 1);
        assert_eq!(stats.too_late.load(Ordering::Relaxed), 0);
    }
}
