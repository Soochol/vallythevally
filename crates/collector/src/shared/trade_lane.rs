use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use shared_data::MinuteInstrument;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use super::TapParseStats;
use super::lane::{Frame, LaneFeed, LaneItem, LaneQueue, REPORT_EVERY, delayed_interval, finish_task, lane};
use super::live_price::{
    FLUSH_EVERY as PRICE_FLUSH_EVERY, LivePriceStats, LivePriceStore,
    read::{RawPrice, price_from_fields},
    task::Aggregator as PriceAggregator,
};
use super::minute::{
    FLUSH_EVERY as MINUTE_FLUSH_EVERY, MinuteStats, MinuteStore,
    read::{RawTick, mentions_minute_type, tick_from_fields},
    task::Aggregator as MinuteAggregator,
};
use super::real_frame::{EntryValues, TradeFields, for_each_real_entry};
use super::trade_minute::{
    TradeMinuteStats, TradeMinuteStore,
    read::{RawTrade, trade_from_fields},
    task::{Aggregator as TradeAggregator, TICK_EVERY as TRADE_TICK_EVERY},
};
use super::whales::{
    FLUSH_EVERY as WHALE_FLUSH_EVERY, WhaleStats, WhaleStore,
    read::{ParseOutcome as WhaleParseOutcome, RawWhaleTrade, Reading as WhaleReading, whale_from_fields},
    task::Aggregator as WhaleAggregator,
};
use crate::collect::session::WallClock;
use crate::kst::KstTime;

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
    mut on_price: impl FnMut(RawPrice<'_>),
) -> Result<CombinedReading, serde_json::Error> {
    let mut reading = CombinedReading::default();
    let bad_entries = for_each_real_entry::<TradeFields<'_>, _, _>(
        text,
        |kind, _| kind == "0B" || kind == "0J",
        |kind, item, entry_values| {
            let instrument = if kind == "0B" { MinuteInstrument::Stock } else { MinuteInstrument::Index };
            let values = match entry_values {
                EntryValues::Parsed(values) => values,
                EntryValues::Missing => TradeFields::default(),
                EntryValues::Malformed => {
                    reading.minute_skipped += 1;
                    if instrument == MinuteInstrument::Stock {
                        reading.trade_skipped += 1;
                        reading.whales.skipped += 1;
                    }
                    return;
                }
            };
            let time = values.time.as_deref();
            let price = values.price.as_deref();
            let quantity = values.quantity.as_deref();
            let cumulative_value = values.cumulative_value.as_deref();
            let exchange = values.exchange.as_deref();
            if instrument == MinuteInstrument::Stock {
                if let Some(price) = price_from_fields(item, &values) {
                    on_price(price);
                }
                match trade_from_fields(item, time, price, quantity) {
                    Some(trade) => {
                        reading.trades += 1;
                        on_trade(trade);
                    }
                    None => reading.trade_skipped += 1,
                }
                match whale_from_fields(item, time, price, quantity, exchange) {
                    WhaleParseOutcome::Whale(whale) => {
                        reading.whales.whales += 1;
                        on_whale(whale);
                    }
                    WhaleParseOutcome::BelowThreshold => reading.whales.below_threshold += 1,
                    WhaleParseOutcome::Unsigned => reading.whales.unsigned += 1,
                    WhaleParseOutcome::Skipped => reading.whales.skipped += 1,
                }
            }
            match tick_from_fields(item, instrument, time, price, quantity, cumulative_value, exchange) {
                Some(tick) => {
                    reading.minute_ticks += 1;
                    on_tick(tick);
                }
                None => reading.minute_skipped += 1,
            }
        },
    )?;
    reading.minute_skipped += bad_entries;
    reading.trade_skipped += bad_entries;
    reading.whales.skipped += bad_entries;
    Ok(reading)
}

#[derive(Clone)]
pub(crate) struct TradeFeed(LaneFeed);

impl TradeFeed {
    pub(crate) fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if mentions_minute_type(text.as_str()) {
            self.0.offer(recv_ms, text);
        }
    }
}

pub(crate) struct TradeStores {
    pub(crate) minutes: Option<Box<dyn MinuteStore>>,
    pub(crate) trades: Option<Box<dyn TradeMinuteStore>>,
    pub(crate) whales: Option<Box<dyn WhaleStore>>,
    pub(crate) prices: Option<Box<dyn LivePriceStore>>,
}

impl TradeStores {
    pub(crate) fn is_empty(&self) -> bool {
        self.minutes.is_none() && self.trades.is_none() && self.whales.is_none() && self.prices.is_none()
    }
}

#[derive(Clone)]
pub(crate) struct TradeStats {
    pub(crate) minutes: Arc<MinuteStats>,
    pub(crate) trades: Arc<TradeMinuteStats>,
    pub(crate) whales: Arc<WhaleStats>,
    pub(crate) prices: Arc<LivePriceStats>,
}

pub(crate) struct TradeWorker {
    task: JoinHandle<()>,
    stats: TradeStats,
}

impl TradeWorker {
    pub(crate) fn stats(&self) -> &TradeStats {
        &self.stats
    }

    pub(crate) async fn finish(self) {
        finish_task(self.task, "분봉·1분 체결·고래 집계가 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub(crate) fn spawn(stores: TradeStores, wall: Arc<dyn WallClock>, now_ms: i64, parse_stats: Arc<TapParseStats>) -> (TradeFeed, TradeWorker) {
    let dropped = Arc::new(AtomicU64::new(0));
    let (feed, queue) = lane(dropped.clone());
    let stats = TradeStats {
        minutes: Arc::new(MinuteStats::counting_drops_in(dropped.clone())),
        trades: Arc::new(TradeMinuteStats::counting_drops_in(dropped.clone())),
        whales: Arc::new(WhaleStats::counting_drops_in(dropped)),
        prices: Arc::new(LivePriceStats::default()),
    };
    let lane = TradeLane {
        minutes: stores.minutes.map(|store| MinuteAggregator::new(store, now_ms, stats.minutes.clone())),
        trades: stores.trades.map(|store| TradeAggregator::new(store, wall.clone(), stats.trades.clone())),
        prices: stores.prices.map(|store| PriceAggregator::new(store, wall, stats.prices.clone())),
        whales: stores.whales.map(|store| WhaleAggregator::new(store, stats.whales.clone())),
        parse_stats,
    };
    let task = tokio::spawn(lane.run(queue, now_ms));
    (TradeFeed(feed), TradeWorker { task, stats })
}

struct TradeLane {
    minutes: Option<MinuteAggregator>,
    trades: Option<TradeAggregator>,
    whales: Option<WhaleAggregator>,
    prices: Option<PriceAggregator>,
    parse_stats: Arc<TapParseStats>,
}

impl TradeLane {
    async fn run(mut self, mut queue: LaneQueue, now_ms: i64) {
        let mut minute_flush = delayed_interval(MINUTE_FLUSH_EVERY);
        let mut trade_tick = delayed_interval(TRADE_TICK_EVERY);
        let mut whale_flush = delayed_interval(WHALE_FLUSH_EVERY);
        let mut price_flush = delayed_interval(PRICE_FLUSH_EVERY);
        let mut report = delayed_interval(REPORT_EVERY);
        if let Some(minutes) = self.minutes.as_mut() {
            minutes.open_day(KstTime::from_unix_ms(now_ms).date).await;
        }
        loop {
            tokio::select! {
                received = queue.recv() => match received {
                    Some(item) => self.take(item).await,
                    None => break,
                },
                _ = trade_tick.tick(), if self.trades.is_some() => {
                    self.take_queued(&mut queue).await;
                    if let Some(trades) = self.trades.as_mut() {
                        trades.close_if_elapsed().await;
                    }
                }
                _ = whale_flush.tick(), if self.whales.is_some() => {
                    self.take_queued(&mut queue).await;
                    if let Some(whales) = self.whales.as_mut() {
                        whales.flush().await;
                    }
                }
                _ = minute_flush.tick(), if self.minutes.is_some() => {
                    self.take_queued(&mut queue).await;
                    if let Some(minutes) = self.minutes.as_mut() {
                        minutes.flush().await;
                    }
                }
                _ = price_flush.tick(), if self.prices.is_some() => {
                    self.take_queued(&mut queue).await;
                    if let Some(prices) = self.prices.as_mut() {
                        prices.flush().await;
                    }
                }
                _ = report.tick() => self.report(),
            }
        }
        if let Some(minutes) = self.minutes.as_mut() {
            minutes.flush().await;
            minutes.finish().await;
        }
        if let Some(trades) = self.trades.as_mut() {
            trades.flush_for_finish().await;
            trades.finish().await;
        }
        if let Some(whales) = self.whales.as_mut() {
            whales.flush().await;
            whales.finish().await;
        }
        if let Some(prices) = self.prices.as_mut() {
            prices.flush().await;
        }
        self.report();
    }

    async fn take(&mut self, item: LaneItem) {
        match item {
            LaneItem::Frame(frame) => self.take_frame(frame).await,
            LaneItem::Link(_) => {}
        }
    }

    async fn take_queued(&mut self, queue: &mut LaneQueue) {
        for item in queue.take_queued() {
            self.take(item).await;
        }
    }

    async fn take_frame(&mut self, frame: Frame) {
        let recv_ms = frame.recv_ms;
        if let Some(minutes) = self.minutes.as_mut() {
            minutes.prepare_day(recv_ms).await;
        }
        if let Some(prices) = self.prices.as_mut() {
            prices.prepare_day(recv_ms).await;
        }
        let mut open_trades = None;
        if let Some(trades) = self.trades.as_mut()
            && trades.prepare_frame(recv_ms).await
        {
            open_trades = Some(trades);
        }
        self.parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
        let parsed = read_trade_and_minute_frame(
            frame.text.as_str(),
            |tick| {
                if let Some(minutes) = self.minutes.as_mut() {
                    minutes.apply_tick(&tick);
                }
            },
            |trade| {
                if let Some(trades) = open_trades.as_mut() {
                    trades.apply_trade(trade);
                }
            },
            |whale| {
                if let Some(whales) = self.whales.as_mut() {
                    whales.push_whale(recv_ms, whale);
                }
            },
            |price| {
                if let Some(prices) = self.prices.as_mut() {
                    prices.apply(recv_ms, &price);
                }
            },
        );
        match parsed {
            Ok(reading) => {
                if let Some(minutes) = self.minutes.as_ref() {
                    minutes.record_skipped(reading.minute_skipped);
                }
                if let Some(trades) = open_trades {
                    trades.record_read(reading.trades, reading.trade_skipped);
                }
                if let Some(whales) = self.whales.as_ref() {
                    whales.record_reading(reading.whales);
                }
            }
            Err(_) => {
                if let Some(minutes) = self.minutes.as_ref() {
                    minutes.record_unreadable();
                }
                if let Some(trades) = open_trades {
                    trades.record_unreadable();
                }
                if let Some(whales) = self.whales.as_ref() {
                    whales.record_unreadable();
                }
            }
        }
    }

    fn report(&self) {
        if let Some(minutes) = self.minutes.as_ref() {
            minutes.report();
        }
        if let Some(trades) = self.trades.as_ref() {
            trades.report();
        }
        if let Some(whales) = self.whales.as_ref() {
            whales.report();
        }
        if let Some(prices) = self.prices.as_ref() {
            prices.report();
        }
    }
}
