use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Deserialize;
use server::shared_data::MinuteInstrument;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Instant, Interval, MissedTickBehavior, interval_at, timeout};
use tokio_tungstenite::tungstenite::Utf8Bytes;

use super::hub::{self, HubFeed, HubStats, HubTapSetting, HubWorker};
use super::flow::{self, FLOW_KINDS, FileFlowStore, FlowFeed, FlowWorker};
use super::micro::{self, MicroFeed, MicroWorker};
use super::minute::{
    self, FLUSH_EVERY as MINUTE_FLUSH_EVERY, FileMinuteStore, MinuteFeed, MinuteStats, MinuteStore, MinuteWorker,
    read::{RawTick, mentions_minute_type, tick_from_fields},
    task::Aggregator as MinuteAggregator,
};
use super::quotes::{self, QuoteFeed, QuoteWorker};
use super::trade_minute::{
    self, FileTradeMinuteStore, TradeMinuteFeed, TradeMinuteStats, TradeMinuteStore, TradeMinuteWorker,
    read::{RawTrade, trade_from_fields},
    task::{Aggregator as TradeAggregator, TICK_EVERY as TRADE_TICK_EVERY},
};
use super::whales::{
    self, FLUSH_EVERY as WHALE_FLUSH_EVERY, FileWhaleStore, WhaleFeed, WhaleStats, WhaleStore, WhaleWorker,
    read::{ParseOutcome as WhaleParseOutcome, RawWhaleTrade, Reading as WhaleReading, whale_from_fields},
    task::Aggregator as WhaleAggregator,
};
use crate::collect::session::WallClock;
use crate::kst::KstTime;
use crate::protocol::KeyName;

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

pub(crate) fn seconds_of_day(text: &str) -> Option<u32> {
    let text = text.trim();
    if text.len() != 6 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let part = |range: std::ops::Range<usize>| text[range].parse::<u32>().ok();
    let (hour, minute, second) = (part(0..2)?, part(2..4)?, part(4..6)?);
    (hour < 24 && minute < 60 && second < 60).then_some(hour * 3600 + minute * 60 + second)
}

pub(crate) fn unsigned_quantity(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Some(0);
    }
    let magnitude = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    if magnitude.is_empty() || !magnitude.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    magnitude.parse().ok()
}

#[derive(Deserialize)]
struct TradeFrame<'a> {
    #[serde(borrow, default)]
    data: Vec<TradeEntry<'a>>,
}

#[derive(Deserialize)]
struct TradeEntry<'a> {
    #[serde(rename = "type", borrow, default)]
    kind: Cow<'a, str>,
    #[serde(borrow, default)]
    item: Cow<'a, str>,
    #[serde(borrow, default)]
    values: TradeValues<'a>,
}

#[derive(Deserialize, Default)]
struct TradeValues<'a> {
    #[serde(rename = "20", borrow)]
    time: Option<Cow<'a, str>>,
    #[serde(rename = "10", borrow)]
    price: Option<Cow<'a, str>>,
    #[serde(rename = "15", borrow)]
    quantity: Option<Cow<'a, str>>,
    #[serde(rename = "14", borrow)]
    cumulative_value: Option<Cow<'a, str>>,
    #[serde(rename = "9081", borrow)]
    exchange: Option<Cow<'a, str>>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct CombinedReading {
    pub(crate) minute_ticks: u64,
    pub(crate) minute_skipped: u64,
    pub(crate) trades: u64,
    pub(crate) trade_skipped: u64,
    pub(crate) whales: WhaleReading,
}

pub(crate) fn read_trade_and_minute_frame(
    text: &str,
    mut on_tick: impl FnMut(RawTick<'_>),
    mut on_trade: impl FnMut(RawTrade<'_>),
    mut on_whale: impl FnMut(RawWhaleTrade<'_>),
) -> Result<CombinedReading, serde_json::Error> {
    let frame: TradeFrame<'_> = serde_json::from_str(text)?;
    let mut reading = CombinedReading::default();
    for entry in &frame.data {
        let time = entry.values.time.as_deref();
        let price = entry.values.price.as_deref();
        let quantity = entry.values.quantity.as_deref();
        let cumulative_value = entry.values.cumulative_value.as_deref();
        let exchange = entry.values.exchange.as_deref();
        let instrument = match entry.kind.as_ref() {
            "0B" => {
                match trade_from_fields(entry.item.as_ref(), time, price, quantity) {
                    Some(trade) => {
                        reading.trades += 1;
                        on_trade(trade);
                    }
                    None => reading.trade_skipped += 1,
                }
                match whale_from_fields(entry.item.as_ref(), time, price, quantity, exchange) {
                    WhaleParseOutcome::Whale(whale) => {
                        reading.whales.whales += 1;
                        on_whale(whale);
                    }
                    WhaleParseOutcome::BelowThreshold => reading.whales.below_threshold += 1,
                    WhaleParseOutcome::Unsigned => reading.whales.unsigned += 1,
                    WhaleParseOutcome::Skipped => reading.whales.skipped += 1,
                }
                MinuteInstrument::Stock
            }
            "0J" => MinuteInstrument::Index,
            _ => continue,
        };
        match tick_from_fields(entry.item.as_ref(), instrument, time, price, quantity, cumulative_value, exchange) {
            Some(tick) => {
                reading.minute_ticks += 1;
                on_tick(tick);
            }
            None => reading.minute_skipped += 1,
        }
    }
    Ok(reading)
}

#[derive(Default)]
pub struct LiveTapConfig {
    pub minutes: Option<Box<dyn MinuteStore>>,
    pub flow: Option<FileFlowStore>,
    pub quotes: Option<PathBuf>,
    pub trades: Option<Box<dyn TradeMinuteStore>>,
    pub micro: Option<FileFlowStore>,
    pub whales: Option<Box<dyn WhaleStore>>,
    pub hub: Option<HubTapSetting>,
}

impl LiveTapConfig {
    pub fn none() -> LiveTapConfig {
        LiveTapConfig::default()
    }

    pub fn for_shared_dir(dir: PathBuf, key: &KeyName) -> LiveTapConfig {
        LiveTapConfig {
            minutes: Some(Box::new(FileMinuteStore::new(dir.clone(), key.clone()))),
            flow: Some(FileFlowStore::new(dir.clone(), key.clone())),
            quotes: Some(dir.clone()),
            trades: Some(Box::new(FileTradeMinuteStore::new(dir.clone(), key.clone()))),
            micro: Some(FileFlowStore::new(dir.clone(), key.clone())),
            whales: Some(Box::new(FileWhaleStore::new(dir, key.clone()))),
            hub: None,
        }
    }

    pub fn with_hub(mut self, hub: Option<HubTapSetting>) -> LiveTapConfig {
        self.hub = hub;
        self
    }

    pub fn is_empty(&self) -> bool {
        self.minutes.is_none()
            && self.flow.is_none()
            && self.quotes.is_none()
            && self.trades.is_none()
            && self.micro.is_none()
            && self.whales.is_none()
            && self.hub.is_none()
    }
}

struct CombinedFrame {
    recv_ms: i64,
    text: Utf8Bytes,
}

#[derive(Clone)]
struct CombinedTradeFeed {
    input: mpsc::Sender<CombinedFrame>,
    dropped: Arc<AtomicU64>,
}

impl CombinedTradeFeed {
    fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if !mentions_minute_type(text.as_str()) {
            return;
        }
        if self.input.try_send(CombinedFrame { recv_ms, text: text.clone() }).is_err() {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[derive(Clone)]
enum TradeLaneFeed {
    Minutes(MinuteFeed),
    Trades(TradeMinuteFeed),
    Combined(CombinedTradeFeed),
}

impl TradeLaneFeed {
    fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        match self {
            TradeLaneFeed::Minutes(feed) => feed.offer(recv_ms, text),
            TradeLaneFeed::Trades(feed) => feed.offer(recv_ms, text),
            TradeLaneFeed::Combined(feed) => feed.offer(recv_ms, text),
        }
    }
}

enum TradeLaneWorker {
    Minutes(MinuteWorker),
    Trades(TradeMinuteWorker),
    Combined(JoinHandle<()>),
}

impl TradeLaneWorker {
    async fn finish(self) {
        match self {
            TradeLaneWorker::Minutes(worker) => worker.finish().await,
            TradeLaneWorker::Trades(worker) => worker.finish().await,
            TradeLaneWorker::Combined(task) => finish_task(task, "분봉·1분 체결 집계가 정한 시간 안에 끝나지 않아 멈춥니다").await,
        }
    }
}

#[derive(Default)]
pub struct TapParseStats {
    pub frames_offered: AtomicU64,
    pub lane_parses: AtomicU64,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct LaneMeasure {
    pub parses: u64,
    pub elapsed_ns: u64,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TapParseMeasure {
    pub frames_offered: u64,
    pub lane_parses: u64,
    pub max_fps: u64,
    pub prefilter_ns: u64,
    pub combined: LaneMeasure,
    pub flow: LaneMeasure,
    pub quotes: LaneMeasure,
    pub micro: LaneMeasure,
}

impl TapParseMeasure {
    pub fn parse_per_frame(&self) -> f64 {
        if self.frames_offered == 0 {
            0.0
        } else {
            self.lane_parses as f64 / self.frames_offered as f64
        }
    }

    pub fn total_parse_ns(&self) -> u64 {
        self.combined.elapsed_ns + self.flow.elapsed_ns + self.quotes.elapsed_ns + self.micro.elapsed_ns
    }

    pub fn parse_ms_per_sec(&self) -> f64 {
        if self.frames_offered == 0 || self.max_fps == 0 {
            0.0
        } else {
            let ns_per_frame = self.total_parse_ns() as f64 / self.frames_offered as f64;
            (self.max_fps as f64 * ns_per_frame) / 1_000_000.0
        }
    }
}

pub fn measure_tap_frames(frames: &[(i64, &str)]) -> TapParseMeasure {
    let mut result = TapParseMeasure::default();
    let compiled_kinds = flow::read::CompiledKind::compile_all(FLOW_KINDS);
    let flow_needles: Vec<String> = FLOW_KINDS.iter().map(|spec| format!("\"{}\"", spec.type_code)).collect();
    let mut second_buckets: std::collections::HashMap<i64, u64> = std::collections::HashMap::new();

    for &(recv_ms, text) in frames {
        result.frames_offered += 1;
        *second_buckets.entry(recv_ms.div_euclid(1000)).or_insert(0) += 1;

        let filter_start = std::time::Instant::now();
        let want_combined = mentions_minute_type(text);
        let want_flow = flow_needles.iter().any(|needle| text.contains(needle.as_str()));
        let want_quotes = quotes::read::mentions_quote_type(text);
        let want_micro = micro::read::mentions_micro_type(text);
        result.prefilter_ns += filter_start.elapsed().as_nanos() as u64;

        if want_combined {
            result.combined.parses += 1;
            let start = std::time::Instant::now();
            let parsed = read_trade_and_minute_frame(
                text,
                |tick| {
                    std::hint::black_box(&tick);
                },
                |trade| {
                    std::hint::black_box(&trade);
                },
                |whale| {
                    std::hint::black_box(&whale);
                },
            );
            let _ = std::hint::black_box(parsed);
            result.combined.elapsed_ns += start.elapsed().as_nanos() as u64;
        }
        if want_flow {
            result.flow.parses += 1;
            let start = std::time::Instant::now();
            let parsed = flow::read::read_rows(text, recv_ms, &compiled_kinds, |extracted| {
                std::hint::black_box(&extracted.symbol);
            });
            let _ = std::hint::black_box(parsed);
            result.flow.elapsed_ns += start.elapsed().as_nanos() as u64;
        }
        if want_quotes {
            result.quotes.parses += 1;
            let start = std::time::Instant::now();
            let parsed = quotes::read::read_books(text, |code, row| {
                std::hint::black_box((code, row));
            });
            let _ = std::hint::black_box(parsed);
            result.quotes.elapsed_ns += start.elapsed().as_nanos() as u64;
        }
        if want_micro {
            result.micro.parses += 1;
            let start = std::time::Instant::now();
            let parsed = micro::read::read_micro_frame(text, |input| {
                std::hint::black_box(&input);
            });
            let _ = std::hint::black_box(parsed);
            result.micro.elapsed_ns += start.elapsed().as_nanos() as u64;
        }
    }

    result.lane_parses = result.combined.parses + result.flow.parses + result.quotes.parses + result.micro.parses;
    result.max_fps = second_buckets.into_values().max().unwrap_or(0);
    result
}

#[derive(Clone)]
pub struct LiveTapFeed {
    trade_lane: Option<TradeLaneFeed>,
    flow: Option<FlowFeed>,
    quotes: Option<QuoteFeed>,
    micro: Option<MicroFeed>,
    whales: Option<WhaleFeed>,
    hub: Option<HubFeed>,
    parse_stats: Arc<TapParseStats>,
}

impl LiveTapFeed {
    pub fn offer_frame(&self, recv_ms: i64, bytes: &Utf8Bytes) {
        self.parse_stats.frames_offered.fetch_add(1, Ordering::Relaxed);
        if let Some(lane) = &self.trade_lane {
            lane.offer(recv_ms, bytes);
        }
        if let Some(flow) = &self.flow {
            flow.offer(recv_ms, bytes);
        }
        if let Some(quotes) = &self.quotes {
            quotes.offer(recv_ms, bytes);
        }
        if let Some(micro) = &self.micro {
            micro.offer(recv_ms, bytes);
        }
        if let Some(whales) = &self.whales {
            whales.offer(recv_ms, bytes);
        }
        if let Some(hub) = &self.hub {
            hub.offer(recv_ms, bytes);
        }
    }

    pub fn on_link(&self, recv_ms: i64, live: bool) {
        if let Some(flow) = &self.flow {
            flow.link(recv_ms, live);
        }
        if let Some(quotes) = &self.quotes {
            if live {
                quotes.link_live(recv_ms);
            } else {
                quotes.link_down(recv_ms);
            }
        }
        if let Some(micro) = &self.micro {
            micro.link(recv_ms, live);
        }
        if let Some(hub) = &self.hub {
            hub.link(recv_ms, live);
        }
    }

    pub fn hub_queued(&self) -> Option<usize> {
        self.hub.as_ref().map(HubFeed::queued)
    }
}

pub struct LiveTapWorker {
    trade_lane: Option<TradeLaneWorker>,
    flow: Option<FlowWorker>,
    quotes: Option<QuoteWorker>,
    micro: Option<MicroWorker>,
    whales: Option<WhaleWorker>,
    hub: Option<HubWorker>,
    parse_stats: Arc<TapParseStats>,
}

impl LiveTapWorker {
    pub fn parse_stats(&self) -> Arc<TapParseStats> {
        self.parse_stats.clone()
    }

    pub fn micro_stats(&self) -> Option<Arc<micro::MicroStats>> {
        self.micro.as_ref().map(MicroWorker::stats)
    }

    pub fn hub_stats(&self) -> Option<Arc<HubStats>> {
        self.hub.as_ref().map(HubWorker::stats)
    }

    pub async fn finish(self) {
        tokio::join!(
            async {
                if let Some(worker) = self.trade_lane {
                    worker.finish().await;
                }
            },
            async {
                if let Some(worker) = self.flow {
                    worker.finish().await;
                }
            },
            async {
                if let Some(worker) = self.quotes {
                    worker.finish().await;
                }
            },
            async {
                if let Some(worker) = self.micro {
                    worker.finish().await;
                }
            },
            async {
                if let Some(worker) = self.whales {
                    worker.finish().await;
                }
            },
            async {
                if let Some(worker) = self.hub {
                    worker.finish().await;
                }
            },
        );
    }
}

pub fn spawn_live_tap(config: LiveTapConfig, key: KeyName, wall_clock: Arc<dyn WallClock>) -> Option<(LiveTapFeed, LiveTapWorker)> {
    if config.is_empty() {
        return None;
    }
    let now_ms = wall_clock.now_ms();
    let parse_stats = Arc::new(TapParseStats::default());
    let (trade_feed, trade_worker, standalone_whales) = match (config.minutes, config.trades, config.whales) {
        (Some(minutes), Some(trades), whales) => {
            let (feed, task) = spawn_combined_trade(minutes, trades, whales, wall_clock.clone(), now_ms, parse_stats.clone());
            (Some(TradeLaneFeed::Combined(feed)), Some(TradeLaneWorker::Combined(task)), None)
        }
        (Some(minutes), None, whales) => {
            let (feed, worker) = minute::task::spawn_counted(minutes, now_ms, parse_stats.clone());
            (Some(TradeLaneFeed::Minutes(feed)), Some(TradeLaneWorker::Minutes(worker)), whales)
        }
        (None, Some(trades), whales) => {
            let (feed, worker) = trade_minute::task::spawn_counted(trades, wall_clock.clone(), parse_stats.clone());
            (Some(TradeLaneFeed::Trades(feed)), Some(TradeLaneWorker::Trades(worker)), whales)
        }
        (None, None, whales) => (None, None, whales),
    };
    let (flow_feed, flow_worker) = match config.flow {
        Some(store) => {
            let (feed, worker) = flow::task::spawn_counted(FLOW_KINDS, store, now_ms, parse_stats.clone());
            (Some(feed), Some(worker))
        }
        None => (None, None),
    };
    let (quote_feed, quote_worker) = match config.quotes {
        Some(shared_dir) => {
            let (feed, worker) = quotes::task::spawn_with_clock_counted(shared_dir, key.clone(), wall_clock.clone(), parse_stats.clone());
            (Some(feed), Some(worker))
        }
        None => (None, None),
    };
    let (micro_feed, micro_worker) = match config.micro {
        Some(store) => {
            let (feed, worker) = micro::task::spawn_counted(store, now_ms, parse_stats.clone());
            (Some(feed), Some(worker))
        }
        None => (None, None),
    };
    let (whale_feed, whale_worker) = match standalone_whales {
        Some(store) => {
            let (feed, worker) = whales::task::spawn_counted(store, parse_stats.clone());
            (Some(feed), Some(worker))
        }
        None => (None, None),
    };
    let (hub_feed, hub_worker) = match config.hub.and_then(|setting| hub::spawn(setting, &key)) {
        Some((feed, worker)) => (Some(feed), Some(worker)),
        None => (None, None),
    };
    Some((
        LiveTapFeed { trade_lane: trade_feed, flow: flow_feed, quotes: quote_feed, micro: micro_feed, whales: whale_feed, hub: hub_feed, parse_stats: parse_stats.clone() },
        LiveTapWorker { trade_lane: trade_worker, flow: flow_worker, quotes: quote_worker, micro: micro_worker, whales: whale_worker, hub: hub_worker, parse_stats },
    ))
}

struct CombinedChannels {
    frames: mpsc::Receiver<CombinedFrame>,
    dropped: Arc<AtomicU64>,
    parse_stats: Arc<TapParseStats>,
}

fn spawn_combined_trade(
    minutes: Box<dyn MinuteStore>,
    trades: Box<dyn TradeMinuteStore>,
    whales: Option<Box<dyn WhaleStore>>,
    wall: Arc<dyn WallClock>,
    now_ms: i64,
    parse_stats: Arc<TapParseStats>,
) -> (CombinedTradeFeed, JoinHandle<()>) {
    let (input, frames) = mpsc::channel(INPUT_CAPACITY);
    let dropped = Arc::new(AtomicU64::new(0));
    let channels = CombinedChannels { frames, dropped: dropped.clone(), parse_stats };
    let task = tokio::spawn(run_combined_trade(channels, minutes, trades, whales, wall, now_ms));
    (CombinedTradeFeed { input, dropped }, task)
}

async fn run_combined_trade(
    channels: CombinedChannels,
    minutes: Box<dyn MinuteStore>,
    trades: Box<dyn TradeMinuteStore>,
    whales: Option<Box<dyn WhaleStore>>,
    wall: Arc<dyn WallClock>,
    now_ms: i64,
) {
    let CombinedChannels { mut frames, dropped, parse_stats } = channels;
    let mut minute_flush = delayed_interval(MINUTE_FLUSH_EVERY);
    let mut trade_tick = delayed_interval(TRADE_TICK_EVERY);
    let mut whale_flush = delayed_interval(WHALE_FLUSH_EVERY);
    let mut report = delayed_interval(REPORT_EVERY);
    let minute_stats = Arc::new(MinuteStats::default());
    let trade_stats = Arc::new(TradeMinuteStats::default());
    let mut minute_agg = MinuteAggregator::new(minutes, now_ms, minute_stats);
    let mut trade_agg = TradeAggregator::new(trades, wall, trade_stats);
    let mut whale_agg = whales.map(|store| WhaleAggregator::new(store, Arc::new(WhaleStats::default())));
    minute_agg.open_day(KstTime::from_unix_ms(now_ms).date).await;

    let drain_queued = |frames: &mut mpsc::Receiver<CombinedFrame>| -> Vec<CombinedFrame> {
        let mut batch = Vec::with_capacity(frames.len());
        for _ in 0..frames.len() {
            match frames.try_recv() {
                Ok(frame) => batch.push(frame),
                Err(_) => break,
            }
        }
        batch
    };

    loop {
        tokio::select! {
            received = frames.recv() => match received {
                Some(frame) => apply_combined_frame(&mut minute_agg, &mut trade_agg, whale_agg.as_mut(), &parse_stats, frame).await,
                None => break,
            },
            _ = trade_tick.tick() => {
                for frame in drain_queued(&mut frames) {
                    apply_combined_frame(&mut minute_agg, &mut trade_agg, whale_agg.as_mut(), &parse_stats, frame).await;
                }
                trade_agg.close_if_elapsed().await;
            }
            _ = whale_flush.tick(), if whale_agg.is_some() => {
                for frame in drain_queued(&mut frames) {
                    apply_combined_frame(&mut minute_agg, &mut trade_agg, whale_agg.as_mut(), &parse_stats, frame).await;
                }
                if let Some(whales) = whale_agg.as_mut() {
                    whales.flush().await;
                }
            }
            _ = minute_flush.tick() => {
                for frame in drain_queued(&mut frames) {
                    apply_combined_frame(&mut minute_agg, &mut trade_agg, whale_agg.as_mut(), &parse_stats, frame).await;
                }
                minute_agg.flush().await;
            }
            _ = report.tick() => {
                let dropped_count = dropped.swap(0, Ordering::Relaxed);
                if dropped_count > 0 {
                    minute_agg.record_dropped(dropped_count);
                    trade_agg.record_dropped(dropped_count);
                    if let Some(whales) = whale_agg.as_ref() {
                        whales.record_dropped(dropped_count);
                    }
                }
                minute_agg.report();
                trade_agg.report();
                if let Some(whales) = whale_agg.as_ref() {
                    whales.report();
                }
            }
        }
    }
    minute_agg.flush().await;
    minute_agg.finish().await;
    trade_agg.flush_for_finish().await;
    trade_agg.finish().await;
    if let Some(mut whales) = whale_agg {
        whales.flush().await;
        whales.finish().await;
    }
}

async fn apply_combined_frame(
    minute_agg: &mut MinuteAggregator,
    trade_agg: &mut TradeAggregator,
    mut whale_agg: Option<&mut WhaleAggregator>,
    parse_stats: &TapParseStats,
    frame: CombinedFrame,
) {
    minute_agg.prepare_day(frame.recv_ms).await;
    let accept_trades = trade_agg.prepare_frame(frame.recv_ms).await;
    let recv_ms = frame.recv_ms;
    parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
    let parsed = read_trade_and_minute_frame(
        frame.text.as_str(),
        |tick| minute_agg.apply_tick(&tick),
        |trade| {
            if accept_trades {
                trade_agg.apply_trade(trade);
            }
        },
        |whale| {
            if let Some(whales) = whale_agg.as_deref_mut() {
                whales.push_whale(recv_ms, whale);
            }
        },
    );
    match parsed {
        Ok(reading) => {
            minute_agg.record_skipped(reading.minute_skipped);
            if accept_trades {
                trade_agg.record_read(reading.trades, reading.trade_skipped);
            }
            if let Some(whales) = whale_agg.as_deref() {
                whales.record_reading(reading.whales);
            }
        }
        Err(_) => {
            minute_agg.record_unreadable();
            if accept_trades {
                trade_agg.record_unreadable();
            }
            if let Some(whales) = whale_agg.as_deref() {
                whales.record_unreadable();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::Mutex;

    use server::shared_data::{MinuteBar, TradeMinuteLine};

    use super::*;

    struct FixedWall(i64);

    impl WallClock for FixedWall {
        fn now_ms(&self) -> i64 {
            self.0
        }
    }

    #[derive(Default)]
    struct MemMinuteStore(Arc<Mutex<Vec<MinuteBar>>>);

    impl MinuteStore for MemMinuteStore {
        fn load(&mut self, _date: u32) -> io::Result<Vec<MinuteBar>> {
            Ok(Vec::new())
        }

        fn append(&mut self, _date: u32, bars: &[MinuteBar], _as_of: i64) -> io::Result<()> {
            self.0.lock().unwrap().extend_from_slice(bars);
            Ok(())
        }

        fn finish(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[derive(Default)]
    struct MemTradeStore(Arc<Mutex<Vec<(String, TradeMinuteLine)>>>);

    impl TradeMinuteStore for MemTradeStore {
        fn append(&mut self, _date: u32, lines: &[(String, TradeMinuteLine)]) -> io::Result<()> {
            self.0.lock().unwrap().extend_from_slice(lines);
            Ok(())
        }

        fn finish(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn seconds_of_day_and_unsigned_quantity_validate_inputs() {
        assert_eq!(seconds_of_day("090001"), Some(9 * 3600 + 1));
        assert_eq!(seconds_of_day(" 153000 "), Some(15 * 3600 + 30 * 60));
        assert_eq!(seconds_of_day("240000"), None);
        assert_eq!(seconds_of_day("096000"), None);
        assert_eq!(seconds_of_day("0900"), None);

        assert_eq!(unsigned_quantity(""), Some(0));
        assert_eq!(unsigned_quantity("-42"), Some(42));
        assert_eq!(unsigned_quantity("+7"), Some(7));
        assert_eq!(unsigned_quantity("abc"), None);
    }

    #[test]
    fn combined_parser_reads_stock_and_index_entries_in_one_pass() {
        let frame = r#"{"trnm":"REAL","data":[
            {"type":"0B","item":"005930_AL","values":{"20":"090001","10":"-71000","15":"-12","9081":"NXT"}},
            {"type":"0J","item":"001","values":{"20":"090002","10":"+2650.5","15":"0","14":"999"}}
        ]}"#;
        let mut ticks = Vec::new();
        let mut trades = Vec::new();
        let mut whales = Vec::new();
        let reading = read_trade_and_minute_frame(
            frame,
            |tick| ticks.push((tick.symbol.to_owned(), tick.instrument, tick.volume)),
            |trade| trades.push((trade.code.to_owned(), trade.price, trade.quantity)),
            |whale| whales.push((whale.symbol.to_owned(), whale.amount_won)),
        )
        .unwrap();
        assert_eq!(
            reading,
            CombinedReading {
                minute_ticks: 2,
                minute_skipped: 0,
                trades: 1,
                trade_skipped: 0,
                whales: WhaleReading { whales: 0, below_threshold: 1, unsigned: 0, skipped: 0 },
            }
        );
        assert_eq!(ticks, [("005930".into(), MinuteInstrument::Stock, 12), ("001".into(), MinuteInstrument::Index, 0)]);
        assert_eq!(trades, [("005930".into(), 71000, -12)]);
        assert!(whales.is_empty());
    }

    #[tokio::test]
    async fn combined_live_tap_feeds_minute_trade_and_whale_stores_from_one_offer() {
        let tmp = tempfile::tempdir().unwrap();
        let base_ms = 1_795_359_600_000 + 9 * 3_600_000;
        let minute_out = Arc::new(Mutex::new(Vec::new()));
        let trade_out = Arc::new(Mutex::new(Vec::new()));
        let key = KeyName::parse("k1").unwrap();
        let config = LiveTapConfig {
            minutes: Some(Box::new(MemMinuteStore(minute_out.clone()))),
            flow: None,
            quotes: None,
            trades: Some(Box::new(MemTradeStore(trade_out.clone()))),
            micro: None,
            whales: Some(Box::new(FileWhaleStore::new(tmp.path().to_owned(), key.clone()))),
            hub: None,
        };
        let (feed, worker) = spawn_live_tap(config, key, Arc::new(FixedWall(base_ms))).unwrap();
        let frame = Utf8Bytes::from(r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{"20":"090001","10":"+71000","15":"-200","9081":"KRX"}}]}"#);
        feed.offer_frame(base_ms + 1_000, &frame);
        drop(feed);
        worker.finish().await;

        assert_eq!(minute_out.lock().unwrap().len(), 2);
        let trade_lines = trade_out.lock().unwrap();
        assert_eq!(trade_lines.len(), 1);
        assert_eq!(trade_lines[0].0, "005930");
        let date = KstTime::from_unix_ms(base_ms + 1_000).date.to_string();
        let whales = server::shared_data::read_whale_log_file(&server::shared_data::whale_log_path(tmp.path(), &date, "k1")).unwrap();
        assert_eq!(whales.len(), 1);
        assert_eq!(whales[0].amount_won, 14_200_000);
    }

    #[tokio::test]
    async fn live_tap_for_shared_dir_persists_signed_whale_trades_only() {
        let tmp = tempfile::tempdir().unwrap();
        let base_ms = 1_795_359_600_000 + 9 * 3_600_000;
        let key = KeyName::parse("k1").unwrap();
        let config = LiveTapConfig { whales: Some(Box::new(FileWhaleStore::new(tmp.path().to_owned(), key.clone()))), ..LiveTapConfig::none() };
        let (feed, worker) = spawn_live_tap(config, key, Arc::new(FixedWall(base_ms))).unwrap();
        let frame = Utf8Bytes::from(
            r#"{"trnm":"REAL","data":[
                {"type":"0B","item":"005930_AL","values":{"20":"090001","10":"+71000","15":"+200","9081":"KRX"}},
                {"type":"0B","item":"005930_AL","values":{"20":"090002","10":"71000","15":"500","9081":"KRX"}},
                {"type":"0B","item":"000660_AL","values":{"20":"090003","10":"+100000","15":"+50","9081":"NXT"}}
            ]}"#,
        );
        feed.offer_frame(base_ms + 1_000, &frame);
        drop(feed);
        worker.finish().await;

        let date = KstTime::from_unix_ms(base_ms + 1_000).date.to_string();
        let path = server::shared_data::whale_log_path(tmp.path(), &date, "k1");
        let records = server::shared_data::read_whale_log_file(&path).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].symbol, "005930");
        assert_eq!(records[0].amount_won, 14_200_000);
        assert_eq!(records[0].seq, 1);
    }

    #[tokio::test]
    async fn tap_parse_stats_match_expected_ratios_for_shared_dir_and_fixture() {
        let base_ms = 1_795_359_600_000 + 9 * 3_600_000;
        let fixture = include_str!("../../tests/fixtures/tap_frames.jsonl");
        let lines: Vec<&str> = fixture.lines().filter(|line| !line.trim().is_empty()).collect();

        let run_case = |subset: &[&str]| {
            let dir = tempfile::tempdir().unwrap();
            let key = KeyName::parse("k1").unwrap();
            let config = LiveTapConfig::for_shared_dir(dir.path().to_owned(), &key);
            let (feed, worker) = spawn_live_tap(config, key, Arc::new(FixedWall(base_ms))).unwrap();
            let stats = worker.parse_stats();
            for (idx, line) in subset.iter().enumerate() {
                feed.offer_frame(base_ms + (idx as i64 + 1) * 1_000, &Utf8Bytes::from(*line));
            }
            drop(feed);
            (worker, stats, dir)
        };

        let (trade_worker, trade_stats, _d1) = run_case(&[lines[0]]);
        trade_worker.finish().await;
        assert_eq!(trade_stats.frames_offered.load(Ordering::Relaxed), 1);
        assert_eq!(trade_stats.lane_parses.load(Ordering::Relaxed), 3);

        let (quote_worker, quote_stats, _d2) = run_case(&[lines[2]]);
        quote_worker.finish().await;
        assert_eq!(quote_stats.frames_offered.load(Ordering::Relaxed), 1);
        assert_eq!(quote_stats.lane_parses.load(Ordering::Relaxed), 2);

        let (all_worker, all_stats, _d3) = run_case(&lines);
        all_worker.finish().await;
        assert_eq!(all_stats.frames_offered.load(Ordering::Relaxed), 11);
        assert_eq!(all_stats.lane_parses.load(Ordering::Relaxed), 16);

        let single_thread_input: Vec<(i64, &str)> = lines
            .iter()
            .enumerate()
            .map(|(idx, line)| (base_ms + (idx as i64 + 1) * 1_000, *line))
            .collect();
        let measured = measure_tap_frames(&single_thread_input);
        assert_eq!(measured.frames_offered, 11);
        assert_eq!(measured.lane_parses, 16);
        assert_eq!(measured.combined.parses, 4);
        assert_eq!(measured.flow.parses, 7);
        assert_eq!(measured.quotes.parses, 1);
        assert_eq!(measured.micro.parses, 4);
    }

    fn collect_seven_lanes(line: &str) -> serde_json::Value {
        let base_ms = 1_796_000_000_000i64;
        let flow_kinds = flow::read::CompiledKind::compile_all(FLOW_KINDS);

        let c_events = std::cell::RefCell::new(Vec::new());
        let combined = match read_trade_and_minute_frame(
            line,
            |tick| c_events.borrow_mut().push(format!("tick:{tick:?}")),
            |trade| c_events.borrow_mut().push(format!("trade:{trade:?}")),
            |whale| c_events.borrow_mut().push(format!("whale:{whale:?}")),
        ) {
            Ok(r) => serde_json::json!({
                "ok": {
                    "events": c_events.into_inner(),
                    "reading": [r.minute_ticks, r.minute_skipped, r.trades, r.trade_skipped, r.whales.whales, r.whales.below_threshold, r.whales.unsigned, r.whales.skipped]
                }
            }),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut m_events = Vec::new();
        let minute = match minute::read::read_ticks(line, |t| m_events.push(format!("{t:?}"))) {
            Ok(r) => serde_json::json!({"ok": {"events": m_events, "reading": [r.ticks, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut t_events = Vec::new();
        let trade_minute = match trade_minute::read::read_trades(line, |t| t_events.push(format!("{t:?}"))) {
            Ok(r) => serde_json::json!({"ok": {"events": t_events, "reading": [r.trades, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut w_events = Vec::new();
        let whales = match whales::read::read_whales(line, |w| w_events.push(format!("{w:?}"))) {
            Ok(r) => serde_json::json!({"ok": {"events": w_events, "reading": [r.whales, r.below_threshold, r.unsigned, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut q_events = Vec::new();
        let quotes = match quotes::read::read_books(line, |c, row| q_events.push(format!("{c}:{row:?}"))) {
            Ok(r) => serde_json::json!({"ok": {"events": q_events, "reading": [r.books, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut u_events = Vec::new();
        let micro = match micro::read::read_micro_frame(line, |u| u_events.push(format!("{u:?}"))) {
            Ok(r) => serde_json::json!({"ok": {"events": u_events, "reading": [r.books, r.trades, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        let mut f_events = Vec::new();
        let flow = match flow::read::read_rows(line, base_ms, &flow_kinds, |e| {
            f_events.push(format!("{}:{}:{}:{:?}", e.type_code, e.raw_item, e.symbol, e.row));
        }) {
            Ok(r) => serde_json::json!({"ok": {"events": f_events, "reading": [r.rows, r.skipped]}}),
            Err(_) => serde_json::json!({"err": true}),
        };

        serde_json::json!({
            "combined": combined,
            "minute": minute,
            "trade_minute": trade_minute,
            "whales": whales,
            "quotes": quotes,
            "micro": micro,
            "flow": flow,
        })
    }

    #[test]
    fn seven_lane_readers_baseline_on_fixture() {
        let fixture = include_str!("../../tests/fixtures/tap_frames.jsonl");
        let actual: Vec<serde_json::Value> = fixture.lines().map(collect_seven_lanes).collect();
        let expected: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../tests/fixtures/lane_reads_baseline.json")).unwrap();
        assert_eq!(actual, expected);
    }
}
