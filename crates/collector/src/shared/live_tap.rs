use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use tokio_tungstenite::tungstenite::Utf8Bytes;

use super::flow::{self, FLOW_KINDS, FileFlowStore, FlowFeed, FlowWorker};
use super::hub::{self, HubFeed, HubStats, HubTapSetting, HubWorker};
use super::live_price::{FileLivePriceStore, LivePriceStats, LivePriceStore};
use super::micro::{self, MicroFeed, MicroWorker};
use super::minute::{FileMinuteStore, MinuteStats, MinuteStore, read::mentions_minute_type};
use super::quotes::{self, QuoteFeed, QuoteWorker};
use super::trade_lane::{self, TradeFeed, TradeStats, TradeStores, TradeWorker, read_trade_and_minute_frame};
use super::trade_minute::{FileTradeMinuteStore, TradeMinuteStats, TradeMinuteStore};
use super::whales::{FileWhaleStore, WhaleStats, WhaleStore};
use crate::collect::link::Events;
use crate::collect::session::WallClock;
use crate::protocol::KeyName;

#[derive(Default)]
pub struct LiveTapConfig {
    pub minutes: Option<Box<dyn MinuteStore>>,
    pub flow: Option<FileFlowStore>,
    pub quotes: Option<PathBuf>,
    pub trades: Option<Box<dyn TradeMinuteStore>>,
    pub micro: Option<FileFlowStore>,
    pub whales: Option<Box<dyn WhaleStore>>,
    pub prices: Option<Box<dyn LivePriceStore>>,
    pub hub: Option<HubTapSetting>,
    pub events: Events,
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
            whales: Some(Box::new(FileWhaleStore::new(dir.clone(), key.clone()))),
            prices: Some(Box::new(FileLivePriceStore::new(dir, key.clone()))),
            hub: None,
            events: Events::none(),
        }
    }

    pub fn with_events(mut self, events: Events) -> LiveTapConfig {
        self.events = events;
        self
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
            && self.prices.is_none()
            && self.hub.is_none()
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
                |price| {
                    std::hint::black_box(&price);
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
    trades: Option<TradeFeed>,
    flow: Option<FlowFeed>,
    quotes: Option<QuoteFeed>,
    micro: Option<MicroFeed>,
    hub: Option<HubFeed>,
    parse_stats: Arc<TapParseStats>,
}

impl LiveTapFeed {
    pub fn offer_frame(&self, recv_ms: i64, bytes: &Utf8Bytes) {
        self.parse_stats.frames_offered.fetch_add(1, Ordering::Relaxed);
        if let Some(trades) = &self.trades {
            trades.offer(recv_ms, bytes);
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
        if let Some(hub) = &self.hub {
            hub.offer(recv_ms, bytes);
        }
    }

    pub fn on_link(&self, recv_ms: i64, live: bool) {
        if let Some(flow) = &self.flow {
            flow.link(recv_ms, live);
        }
        if let Some(quotes) = &self.quotes {
            quotes.link(recv_ms, live);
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
    trades: Option<TradeWorker>,
    flow: Option<FlowWorker>,
    quotes: Option<QuoteWorker>,
    micro: Option<MicroWorker>,
    hub: Option<HubWorker>,
    parse_stats: Arc<TapParseStats>,
}

impl LiveTapWorker {
    pub fn parse_stats(&self) -> Arc<TapParseStats> {
        self.parse_stats.clone()
    }

    pub fn minute_stats(&self) -> Option<Arc<MinuteStats>> {
        self.trade_stats().map(|stats| stats.minutes.clone())
    }

    pub fn trade_minute_stats(&self) -> Option<Arc<TradeMinuteStats>> {
        self.trade_stats().map(|stats| stats.trades.clone())
    }

    pub fn whale_stats(&self) -> Option<Arc<WhaleStats>> {
        self.trade_stats().map(|stats| stats.whales.clone())
    }

    pub fn price_stats(&self) -> Option<Arc<LivePriceStats>> {
        self.trade_stats().map(|stats| stats.prices.clone())
    }

    fn trade_stats(&self) -> Option<&TradeStats> {
        self.trades.as_ref().map(TradeWorker::stats)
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
                if let Some(worker) = self.trades {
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
    let stores = TradeStores { minutes: config.minutes, trades: config.trades, whales: config.whales, prices: config.prices };
    let (trade_feed, trade_worker) = if stores.is_empty() {
        (None, None)
    } else {
        let (feed, worker) = trade_lane::spawn(stores, wall_clock.clone(), now_ms, parse_stats.clone());
        (Some(feed), Some(worker))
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
            let (feed, worker) = quotes::task::spawn_with_clock_counted(shared_dir, key.clone(), wall_clock.clone(), parse_stats.clone(), config.events);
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
    let (hub_feed, hub_worker) = match config.hub.and_then(|setting| hub::spawn(setting, &key)) {
        Some((feed, worker)) => (Some(feed), Some(worker)),
        None => (None, None),
    };
    Some((
        LiveTapFeed { trades: trade_feed, flow: flow_feed, quotes: quote_feed, micro: micro_feed, hub: hub_feed, parse_stats: parse_stats.clone() },
        LiveTapWorker { trades: trade_worker, flow: flow_worker, quotes: quote_worker, micro: micro_worker, hub: hub_worker, parse_stats },
    ))
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::Mutex;

    use crate::kst::KstTime;
    use crate::protocol::{Event, QuoteLagMinute};
    use crate::shared::real_frame::{seconds_of_day, unsigned_quantity};
    use crate::shared::trade_lane::CombinedReading;
    use crate::shared::whales::read::Reading as WhaleReading;
    use shared_data::{MinuteBar, MinuteInstrument, TradeMinuteLine};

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
            |_| {},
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
    async fn the_minute_a_book_arrived_late_in_is_reported_when_the_next_minute_begins() {
        let tmp = tempfile::tempdir().unwrap();
        let nine_ms = 1_795_359_600_000 + 9 * 3_600_000;
        let (sink, reported) = std::sync::mpsc::channel();
        let config = LiveTapConfig { quotes: Some(tmp.path().to_owned()), ..LiveTapConfig::none() }.with_events(Events::to(sink));
        let (feed, worker) = spawn_live_tap(config, KeyName::parse("k1").unwrap(), Arc::new(FixedWall(nine_ms))).unwrap();
        let book_at = |hhmmss: &str| Utf8Bytes::from(format!(r#"{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"{hhmmss}","41":"+10100","61":"12"}}}}]}}"#));
        feed.offer_frame(nine_ms + 45_000, &book_at("090030"));
        feed.offer_frame(nine_ms + 60_500, &book_at("090100"));
        drop(feed);
        worker.finish().await;

        let reported: Vec<Event> = reported.try_iter().collect();
        assert_eq!(reported, [Event::QuoteLag(QuoteLagMinute { minute: nine_ms / 60_000, books: 1, median_secs: 15, max_secs: 15 })]);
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
            prices: None,
            hub: None,
            events: Events::none(),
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
        let whales = shared_data::read_whale_log_file(&shared_data::whale_log_path(tmp.path(), &date, "k1")).unwrap();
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
        let path = shared_data::whale_log_path(tmp.path(), &date, "k1");
        let records = shared_data::read_whale_log_file(&path).unwrap();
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

    fn collect_lane_reads(line: &str) -> serde_json::Value {
        let base_ms = 1_796_000_000_000i64;
        let flow_kinds = flow::read::CompiledKind::compile_all(FLOW_KINDS);

        let c_events = std::cell::RefCell::new(Vec::new());
        let combined = match read_trade_and_minute_frame(
            line,
            |tick| c_events.borrow_mut().push(format!("tick:{tick:?}")),
            |trade| c_events.borrow_mut().push(format!("trade:{trade:?}")),
            |whale| c_events.borrow_mut().push(format!("whale:{whale:?}")),
            |_| {},
        ) {
            Ok(r) => serde_json::json!({
                "ok": {
                    "events": c_events.into_inner(),
                    "reading": [r.minute_ticks, r.minute_skipped, r.trades, r.trade_skipped, r.whales.whales, r.whales.below_threshold, r.whales.unsigned, r.whales.skipped]
                }
            }),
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
            "quotes": quotes,
            "micro": micro,
            "flow": flow,
        })
    }

    #[test]
    fn lane_readers_match_the_baseline_on_fixture() {
        let fixture = include_str!("../../tests/fixtures/tap_frames.jsonl");
        let actual: Vec<serde_json::Value> = fixture.lines().map(collect_lane_reads).collect();
        let expected: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../tests/fixtures/lane_reads_baseline.json")).unwrap();
        assert_eq!(actual, expected);
    }
}
