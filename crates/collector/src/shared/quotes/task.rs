use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::KstDate;
use shared_data::minute_closed::{KRX_REGULAR_OPEN_MINUTE, is_krx_regular_minute};
use shared_data::{
    CurrentQuoteCells, CurrentQuotes, LiveQuoteCellWriter, LiveQuoteWriter, QUOTE_CELL_LIVE_RETAIN_DAYS, QuoteCell, QuoteCellFeedLine, QuoteMinute, SCREENER_QUOTE_MAX_MINUTE,
    live_quote_cell_root,
};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use crate::shared::TapParseStats;
use super::lag::{LATE_SECS, LateWatch, QuoteLagMeter};
use super::read::{mentions_quote_type, read_books};
use super::state::{Applied, LiveQuotes};
use crate::collect::link::Events;
use crate::collect::session::WallClock;
use crate::kst::KstTime;
use crate::protocol::{KeyName, QuoteLagMinute};
use crate::shared::lane::{BlockingStore, Frame, LaneFeed, LaneItem, LaneQueue, LinkChange, REPORT_EVERY, delayed_interval, finish_task, lane};

pub const FLUSH_EVERY: Duration = Duration::from_secs(5);
const DATE_FOLDER_LEN: usize = 8;

#[derive(Debug, Default)]
pub struct QuoteStats {
    books: AtomicU64,
    too_late: AtomicU64,
    dropped: Arc<AtomicU64>,
    store_errors: AtomicU64,
    skipped: AtomicU64,
    unreadable: AtomicU64,
    minutes: AtomicU64,
    gaps: AtomicU64,
    flushes: watch::Sender<u64>,
}

impl QuoteStats {
    pub fn books(&self) -> u64 {
        self.books.load(Ordering::Relaxed)
    }

    pub fn too_late(&self) -> u64 {
        self.too_late.load(Ordering::Relaxed)
    }

    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn store_errors(&self) -> u64 {
        self.store_errors.load(Ordering::Relaxed)
    }

    pub fn watch_flushes(&self) -> watch::Receiver<u64> {
        self.flushes.subscribe()
    }

    fn add(counter: &AtomicU64, count: u64) {
        counter.fetch_add(count, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct QuoteFeed(LaneFeed);

impl QuoteFeed {
    pub fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if mentions_quote_type(text.as_str()) {
            self.0.offer(recv_ms, text);
        }
    }

    pub fn link(&self, recv_ms: i64, live: bool) {
        self.0.link(recv_ms, live);
    }
}

pub struct QuoteWorker {
    task: JoinHandle<()>,
    stats: Arc<QuoteStats>,
}

impl QuoteWorker {
    pub fn stats(&self) -> Arc<QuoteStats> {
        self.stats.clone()
    }

    pub async fn finish(self) {
        finish_task(self.task, "분 호가 집계가 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub fn spawn(shared_dir: PathBuf, key: KeyName, now_ms: i64) -> (QuoteFeed, QuoteWorker) {
    spawn_inner(shared_dir, key, now_ms, None, Arc::new(TapParseStats::default()), Events::none())
}

pub fn spawn_with_clock(shared_dir: PathBuf, key: KeyName, wall_clock: Arc<dyn WallClock>) -> (QuoteFeed, QuoteWorker) {
    let now_ms = wall_clock.now_ms();
    spawn_inner(shared_dir, key, now_ms, Some(wall_clock), Arc::new(TapParseStats::default()), Events::none())
}

pub(crate) fn spawn_with_clock_counted(
    shared_dir: PathBuf,
    key: KeyName,
    wall_clock: Arc<dyn WallClock>,
    parse_stats: Arc<TapParseStats>,
    events: Events,
) -> (QuoteFeed, QuoteWorker) {
    let now_ms = wall_clock.now_ms();
    spawn_inner(shared_dir, key, now_ms, Some(wall_clock), parse_stats, events)
}

fn spawn_inner(
    shared_dir: PathBuf,
    key: KeyName,
    now_ms: i64,
    wall_clock: Option<Arc<dyn WallClock>>,
    parse_stats: Arc<TapParseStats>,
    events: Events,
) -> (QuoteFeed, QuoteWorker) {
    let stats = Arc::new(QuoteStats::default());
    let (feed, queue) = lane(stats.dropped.clone());
    let store = QuoteStore::new(shared_dir, key);
    let task = tokio::spawn(run(queue, store, stats.clone(), now_ms, wall_clock, parse_stats, events));
    (QuoteFeed(feed), QuoteWorker { task, stats })
}

pub fn prune_old_quote_cell_live_dirs(shared_dir: &Path, current_date: u32) -> io::Result<usize> {
    let root = live_quote_cell_root(shared_dir);
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    let mut dates = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| name.len() == DATE_FOLDER_LEN && KstDate::parse_yyyymmdd(name).is_some()) else {
            continue;
        };
        if entry.file_type()?.is_dir()
            && let Ok(parsed) = name.parse::<u32>()
        {
            dates.push((parsed, entry.path()));
        }
    }
    if !dates.iter().any(|(d, _)| *d == current_date) {
        dates.push((current_date, root.join(current_date.to_string())));
    }
    dates.sort_unstable_by_key(|entry| std::cmp::Reverse(entry.0));
    let mut removed = 0usize;
    for (date, path) in dates.into_iter().skip(QUOTE_CELL_LIVE_RETAIN_DAYS) {
        if date == current_date {
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&path)
            && meta.file_type().is_dir()
        {
            fs::remove_dir_all(&path)?;
            removed += 1;
        }
    }
    Ok(removed)
}

struct OpenDayWriters {
    date: u32,
    quotes: LiveQuoteWriter,
    cells: LiveQuoteCellWriter,
}

struct QuoteStore {
    shared_dir: PathBuf,
    key: KeyName,
    open: Option<OpenDayWriters>,
    pruned_cell_date: Option<u32>,
}

struct FlushResult {
    minutes_written: usize,
    gaps_written: usize,
    quotes_current_written: bool,
    cells_current_written: bool,
    error: Option<io::Error>,
}

impl QuoteStore {
    fn new(shared_dir: PathBuf, key: KeyName) -> QuoteStore {
        QuoteStore { shared_dir, key, open: None, pruned_cell_date: None }
    }

    fn writers_for(&mut self, date: u32, as_of: i64) -> io::Result<&mut OpenDayWriters> {
        if self.open.as_ref().is_none_or(|open| open.date != date) {
            if self.pruned_cell_date != Some(date) {
                if let Err(error) = prune_old_quote_cell_live_dirs(&self.shared_dir, date) {
                    tracing::warn!(%error, date, "오래된 장중 호가 셀 날짜 폴더를 지우지 못했습니다");
                }
                self.pruned_cell_date = Some(date);
            }
            let date_text = date.to_string();
            let quotes = LiveQuoteWriter::open(&self.shared_dir, &date_text, self.key.as_str(), as_of)?;
            let cells = LiveQuoteCellWriter::open(&self.shared_dir, &date_text, self.key.as_str(), as_of)?;
            self.open = Some(OpenDayWriters { date, quotes, cells });
        }
        Ok(self.open.as_mut().expect("방금 열었다"))
    }

    fn load(&mut self, date: u32, as_of: i64) -> io::Result<CurrentQuotes> {
        let result = self.writers_for(date, as_of).and_then(|writers| writers.quotes.load_current());
        if result.is_err() {
            self.open = None;
        }
        result
    }

    fn flush(
        &mut self,
        date: u32,
        as_of: i64,
        pending_minutes: &[(String, QuoteMinute)],
        pending_gaps: &[(u32, u32)],
        current_quotes: Option<&CurrentQuotes>,
        current_cells: Option<&CurrentQuoteCells>,
    ) -> FlushResult {
        let writers = match self.writers_for(date, as_of) {
            Ok(writers) => writers,
            Err(error) => {
                self.open = None;
                return FlushResult {
                    minutes_written: 0,
                    gaps_written: 0,
                    quotes_current_written: false,
                    cells_current_written: false,
                    error: Some(error),
                };
            }
        };
        let mut minutes_written = 0;
        let mut cell_lines = Vec::with_capacity(pending_minutes.len());
        for (code, minute) in pending_minutes {
            if let Err(error) = writers.quotes.append_minute(code, minute) {
                if !cell_lines.is_empty() {
                    let _ = writers.cells.append_cells(&cell_lines);
                }
                self.open = None;
                return FlushResult {
                    minutes_written,
                    gaps_written: 0,
                    quotes_current_written: false,
                    cells_current_written: false,
                    error: Some(error),
                };
            }
            if minute.minute >= KRX_REGULAR_OPEN_MINUTE && minute.minute < SCREENER_QUOTE_MAX_MINUTE {
                let cell = if is_krx_regular_minute(minute.minute) {
                    QuoteCell::from_quote_minute(minute)
                } else {
                    QuoteCell::EMPTY
                };
                cell_lines.push(QuoteCellFeedLine::new(code.clone(), minute.minute, minute.close_sec, cell));
            }
            minutes_written += 1;
        }
        if !cell_lines.is_empty()
            && let Err(error) = writers.cells.append_cells(&cell_lines)
        {
            self.open = None;
            return FlushResult {
                minutes_written: 0,
                gaps_written: 0,
                quotes_current_written: false,
                cells_current_written: false,
                error: Some(error),
            };
        }
        let mut gaps_written = 0;
        for &(from_sec, to_sec) in pending_gaps {
            if let Err(error) = writers.quotes.append_gap(from_sec, to_sec) {
                self.open = None;
                return FlushResult {
                    minutes_written,
                    gaps_written,
                    quotes_current_written: false,
                    cells_current_written: false,
                    error: Some(error),
                };
            }
            gaps_written += 1;
        }
        let mut quotes_current_written = false;
        if let Some(current) = current_quotes {
            if let Err(error) = writers.quotes.write_current(current, as_of) {
                self.open = None;
                return FlushResult {
                    minutes_written,
                    gaps_written,
                    quotes_current_written: false,
                    cells_current_written: false,
                    error: Some(error),
                };
            }
            quotes_current_written = true;
        }
        let mut cells_current_written = false;
        if let Some(cells) = current_cells {
            if let Err(error) = writers.cells.write_current(cells, as_of) {
                self.open = None;
                return FlushResult {
                    minutes_written,
                    gaps_written,
                    quotes_current_written,
                    cells_current_written: false,
                    error: Some(error),
                };
            }
            cells_current_written = true;
        }
        FlushResult { minutes_written, gaps_written, quotes_current_written, cells_current_written, error: None }
    }

    fn sync(&mut self) -> io::Result<()> {
        match self.open.take() {
            Some(writers) => {
                let quotes_result = writers.quotes.sync();
                let cells_result = writers.cells.sync();
                quotes_result.and(cells_result)
            }
            None => Ok(()),
        }
    }
}

struct Aggregator {
    store: BlockingStore<QuoteStore>,
    day: Option<LiveQuotes>,
    now_sec: u32,
    as_of_ms: i64,
    down_since: Option<u32>,
    pending_gaps: Vec<(u32, u32)>,
    published_sealed_minute: Option<u16>,
    wall_clock: Option<Arc<dyn WallClock>>,
    stats: Arc<QuoteStats>,
    parse_stats: Arc<TapParseStats>,
    lag: QuoteLagMeter,
    late: LateWatch,
    events: Events,
}

async fn run(
    mut queue: LaneQueue,
    store: QuoteStore,
    stats: Arc<QuoteStats>,
    now_ms: i64,
    wall_clock: Option<Arc<dyn WallClock>>,
    parse_stats: Arc<TapParseStats>,
    events: Events,
) {
    let mut flush = delayed_interval(FLUSH_EVERY);
    let mut report = delayed_interval(REPORT_EVERY);
    let mut aggregator = Aggregator {
        store: BlockingStore::new(store),
        day: None,
        now_sec: 0,
        as_of_ms: now_ms,
        down_since: None,
        pending_gaps: Vec::new(),
        published_sealed_minute: None,
        wall_clock,
        stats,
        parse_stats,
        lag: QuoteLagMeter::starting_at(now_ms),
        late: LateWatch::default(),
        events,
    };
    aggregator.open_day(KstTime::from_unix_ms(now_ms).date).await;
    loop {
        tokio::select! {
            received = queue.recv() => match received {
                Some(item) => aggregator.take(item).await,
                None => break,
            },
            _ = flush.tick() => {
                aggregator.take_queued(&mut queue).await;
                aggregator.advance_from_wall_clock();
                aggregator.flush().await;
                aggregator.stats.flushes.send_modify(|flushes| *flushes += 1);
            }
            _ = report.tick() => aggregator.report(),
        }
    }
    aggregator.advance_from_wall_clock();
    aggregator.flush().await;
    aggregator.finish().await;
    aggregator.report();
}

impl Aggregator {
    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut QuoteStore) -> T + Send + 'static) -> Option<T> {
        self.store.run(work, "분 호가 파일 작업이 멈춰 이 자식의 분 호가 집계를 그만둡니다").await
    }

    async fn open_day(&mut self, date: u32) {
        let as_of = self.as_of_ms.div_euclid(1000);
        let loaded = self.with_store(move |store| store.load(date, as_of)).await;
        let current = match loaded {
            Some(Ok(current)) => current,
            Some(Err(error)) => {
                tracing::warn!(%error, date, "그날 분 호가 진행 파일을 읽지 못해 빈 상태로 시작합니다");
                QuoteStats::add(&self.stats.store_errors, 1);
                CurrentQuotes::default()
            }
            None => CurrentQuotes::default(),
        };
        self.down_since = current.minutes.values().map(|quote| quote.close_sec).max();
        self.day = Some(LiveQuotes::resumed(date, current));
    }

    async fn ensure_day(&mut self, recv_ms: i64) -> KstTime {
        let kst = KstTime::from_unix_ms(recv_ms);
        if self.day.as_ref().is_none_or(|day| day.date() != kst.date) {
            if let Some(day) = self.day.as_mut() {
                day.finish_all();
            }
            self.flush().await;
            self.finish().await;
            self.now_sec = 0;
            self.down_since = None;
            self.pending_gaps.clear();
            self.late = LateWatch::default();
            self.published_sealed_minute = None;
            self.as_of_ms = recv_ms;
            self.open_day(kst.date).await;
        }
        self.as_of_ms = self.as_of_ms.max(recv_ms);
        kst
    }

    async fn take_frame(&mut self, frame: Frame) {
        let kst = self.ensure_day(frame.recv_ms).await;
        self.report_ended_lag_minute(frame.recv_ms);
        let received_sec = kst.ms_of_day / 1000;
        self.now_sec = self.now_sec.max(received_sec);
        let Some(day) = self.day.as_mut() else {
            return;
        };
        let stats = &self.stats;
        self.parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
        let (lag, late) = (&mut self.lag, &mut self.late);
        let mut late_behind_secs = None;
        let read = read_books(frame.text.as_str(), |code, row| {
            lag.note(received_sec, row.sec);
            late_behind_secs = late.note(frame.recv_ms, received_sec, row.sec).or(late_behind_secs);
            match day.take(code, row) {
                Applied::Counted => QuoteStats::add(&stats.books, 1),
                Applied::TooLate => QuoteStats::add(&stats.too_late, 1),
            }
        });
        match read {
            Ok(reading) => QuoteStats::add(&stats.skipped, reading.skipped),
            Err(_) => QuoteStats::add(&stats.unreadable, 1),
        }
        if let Some(behind_secs) = late_behind_secs {
            self.events.feed_late(behind_secs);
        }
    }

    fn report_ended_lag_minute(&mut self, now_ms: i64) {
        let Some(minute) = self.lag.advance_to(now_ms) else {
            return;
        };
        let QuoteLagMinute { books, median_secs, max_secs, .. } = minute;
        if median_secs >= LATE_SECS {
            tracing::warn!(books, median_secs, max_secs, "1분 호가 지연: 키움 시각보다 늦게 받고 있습니다");
        } else {
            tracing::info!(books, median_secs, max_secs, "1분 호가 지연");
        }
        self.events.quote_lag(minute);
    }

    async fn take_link(&mut self, change: LinkChange) {
        let kst = self.ensure_day(change.recv_ms).await;
        let sec = kst.ms_of_day / 1000;
        let lost_from_sec = self.late.take_lost_from_sec();
        if !change.live {
            self.down_since.get_or_insert(lost_from_sec.unwrap_or(sec));
            return;
        }
        if let Some(from_sec) = self.down_since.take()
            && sec >= from_sec
        {
            self.pending_gaps.push((from_sec, sec));
        }
    }

    async fn take(&mut self, item: LaneItem) {
        match item {
            LaneItem::Frame(frame) => self.take_frame(frame).await,
            LaneItem::Link(change) => self.take_link(change).await,
        }
    }

    async fn take_queued(&mut self, queue: &mut LaneQueue) {
        for item in queue.take_queued() {
            self.take(item).await;
        }
    }

    fn advance_from_wall_clock(&mut self) {
        let Some(clock) = self.wall_clock.as_ref() else {
            return;
        };
        let clock_ms = clock.now_ms();
        let kst = KstTime::from_unix_ms(clock_ms);
        if self.day.as_ref().is_some_and(|day| day.date() == kst.date) {
            self.now_sec = self.now_sec.max(kst.ms_of_day / 1000);
            self.as_of_ms = self.as_of_ms.max(clock_ms);
        }
        self.report_ended_lag_minute(clock_ms);
    }

    async fn flush(&mut self) {
        let Some(day) = self.day.as_mut() else {
            return;
        };
        day.settle(self.now_sec);
        let pending_minutes = day.pending().to_vec();
        let pending_gaps = self.pending_gaps.clone();
        let sealed_minute = day.sealed_minute();
        let seal_dirty = sealed_minute.is_some() && sealed_minute != self.published_sealed_minute;
        let quotes_dirty = day.is_current_dirty();
        let current_quotes = quotes_dirty.then(|| day.current());
        let current_cells = if quotes_dirty || seal_dirty {
            let snapshot = current_quotes.as_ref().map_or_else(|| day.current(), Clone::clone);
            Some(CurrentQuoteCells::from_current_quotes_with_sealed(&snapshot, sealed_minute))
        } else {
            None
        };
        if pending_minutes.is_empty() && pending_gaps.is_empty() && current_quotes.is_none() && current_cells.is_none() {
            return;
        }
        let date = day.date();
        let as_of = self.as_of_ms.div_euclid(1000);
        let Some(result) = self
            .with_store(move |store| {
                store.flush(date, as_of, &pending_minutes, &pending_gaps, current_quotes.as_ref(), current_cells.as_ref())
            })
            .await
        else {
            return;
        };
        if let Some(day) = self.day.as_mut() {
            day.written(result.minutes_written);
            if result.quotes_current_written {
                day.mark_current_saved();
            }
        }
        if result.cells_current_written {
            self.published_sealed_minute = sealed_minute;
        }
        self.pending_gaps.drain(..result.gaps_written);
        QuoteStats::add(&self.stats.minutes, result.minutes_written as u64);
        QuoteStats::add(&self.stats.gaps, result.gaps_written as u64);
        if let Some(error) = result.error {
            tracing::warn!(%error, date, "분 호가를 파일에 쓰지 못했습니다. 다음 5초에 다시 시도합니다");
            QuoteStats::add(&self.stats.store_errors, 1);
        }
    }

    async fn finish(&mut self) {
        if let Some(Err(error)) = self.with_store(|store| store.sync()).await {
            tracing::warn!(%error, "분 호가 파일을 동기화하지 못했습니다");
        }
    }

    fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            books = stats.books.load(Ordering::Relaxed),
            minutes = stats.minutes.load(Ordering::Relaxed),
            gaps = stats.gaps.load(Ordering::Relaxed),
            dropped = stats.dropped.load(Ordering::Relaxed),
            skipped = stats.skipped.load(Ordering::Relaxed),
            unreadable = stats.unreadable.load(Ordering::Relaxed),
            too_late = stats.too_late.load(Ordering::Relaxed),
            store_errors = stats.store_errors.load(Ordering::Relaxed),
            "분 호가 집계 누계"
        );
    }
}
