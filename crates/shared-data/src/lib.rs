mod board;
pub mod credit_days;
mod day_ledger;
mod feed;
pub mod file_stamp;
mod format;
pub mod flow_days;
pub mod futures_days;
mod global_indices;
mod jsonl;
pub mod krx_minutes;
pub mod leading_sectors;
mod live_prices;
mod market_calendar;
mod market_breadth;
mod market_lists;
mod micro_live;
pub mod micro_minutes;
mod minute;
pub mod minute_closed;
pub mod move_reasons;
pub mod quote_cell;
mod quote_cell_book;
mod quote_minutes;
mod rankings;
mod overview;
mod parts;
mod snapshot;
mod symbol_flow;
mod symbols;
mod themes;
mod trade_minute;
mod us_index_futures;
mod vi;
mod whales;
pub mod whale_tail;
mod write;

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

pub use board::{Board, read_snapshot};
pub use feed::Feed;
pub use format::{Broker, DataKind, FORMAT_VERSION, Header, Loaded, Probe, ProbeBody, ProbeItem, FEED_EXTENSION, SNAPSHOT_EXTENSION, SourceKey, data_path, newest_file};
pub use global_indices::GlobalIndicesBody;
pub use us_index_futures::UsIndexFuturesBody;
pub use market_calendar::{MarketCalendarBody, MarketCalendarFeed, MarketCalendarFeedId};
pub use market_breadth::{MarketBreadthBody, breadth_minute, count_rates, day_rate};
pub use market_lists::{MarketFeaturedBody, MarketNetLeadersBody};
pub use micro_live::{
    DAILY_MICRO_LIVE_FOLDER, DailyMicroLive, DailyMicroStamp, MICRO_LIVE_FORMAT_VERSION, MicroLiveCache, MicroLiveRow, MicroLiveSnapshot, MicroLiveVersion, daily_micro_dir_fingerprint,
    daily_micro_live_dir, daily_micro_live_path, kst_date_yyyymmdd, read_micro_live_file, write_micro_live,
};
pub use minute::{CELL_MINUTES, MinuteBar, MinuteBarKey, MinuteBook, MinuteCell, MinuteCells, MinuteInstrument, MinuteSeries, MinuteTrade, MinuteVenue, minute_path};
pub use minute_closed::{
    CLOSED_MINUTE_FORMAT_VERSION, ClosedBar, ClosedDayBars, ClosedMinutePeriod, ClosedPeriodDays, ClosedVolume, aggregate_day, available_days, closed_day_dir as closed_minute_day_dir,
    closed_period_path, closed_root, decode_day, encode_day, read_day, read_period, read_period_before,
};
pub use quote_cell::{
    ALL_COLUMNS_MASK, CLOSED_QUOTE_FORMAT_VERSION, COL_ASK_PRICE_WON, COL_ASK_QTY, COL_BID_PRICE_WON, COL_BID_QTY, COL_TOT_ASK, COL_TOT_BID, ClosedDayQuotes, ClosedQuotePeriodDays,
    CurrentQuoteCellEntry, CurrentQuoteCells, LiveQuoteCellWriter, PEAK_COLUMNS_MASK, PeakColumns, QUOTE_CELL_CURRENT_FILE, QUOTE_CELL_LIVE_RETAIN_DAYS, QuoteCell, QuoteCellFeedLine,
    QuoteColumnGroup, SCREENER_QUOTE_MAX_MINUTE, TOTAL_COLUMNS_MASK, TotalColumns, aggregate_quote_cells, aggregate_quote_day, available_closed_quote_days, closed_quote_file_name,
    closed_quote_path, decode_quote_day, decode_quote_day_columns, encode_quote_day, extract_day_quote_cells, extract_screener_day_quote_cells, fold_quote_cell, live_quote_cell_current_path,
    live_quote_cell_day_dir, live_quote_cell_feed_path, live_quote_cell_root, merge_minute_quote_cell, quote_period_stamps_before, read_closed_quote_day, read_closed_quote_day_columns,
    read_closed_quote_day_stamp, read_closed_quote_period, read_closed_quote_period_before, read_live_quote_cell_current, read_live_quote_cell_feed,
};
pub use quote_cell_book::{KrxQuoteCellSnapshot, KrxStockQuoteCells, QuoteCellBook};
pub use quote_minutes::{
    BOOK_DEPTH, BookLevel, BookRow, ClosedQuotes, CurrentQuotes, Ladder, LadderBandTotals, LevelQty, LiveQuoteWriter, QuoteDay, QuoteMinute, QuoteMinuteBuilder, SideBandTotals, VenueQuote, closed_day_dir, live_day_dir,
    live_quote_days_for_stock, live_quote_stock_keys, quote_days, read_closed_quotes_file, read_quote_day, write_closed_quotes,
};
pub use snapshot::{IndexRow, SnapshotBody, SnapshotRow, snapshot_kind};
pub use rankings::{
    ConditionEntry, ConditionState, DEFAULT_PAGES, DEFAULT_PERIOD_SECS, FirstPages, MergedCondition, MergedRankings, RankingsBoard, RankingsPartBody, ReceivedRanking, SharedRankingRow, broker_of_part,
    condition_key, default_rankings, part_path, read_own_part, to_api_broker,
};
pub use write::{FeedWriter, replace_snapshot_at, write_snapshot, write_snapshot_at};
pub use live_prices::{LiveCombinedPrice, LivePriceBoard, LivePricesBody, LiveStockPrices, LiveVenuePrice, MergedLivePrices, PriceTable, live_price_path, price_table, read_own_live_prices};
pub use overview::{CardSlot, CardValue, CreditDaysBoard, DaySamples, FlowDaysBoard, FuturesDaysBoard, Ledger, LedgerBoard, MadeCard, MarketCards, OverviewBody, SAMPLES_FOLDER, Sample, SampleBoard, SampleValue, filter_market_samples, sample_day_of_file};
pub use symbol_flow::{
    FLOW_FORMAT_VERSION, FlowBlock, FlowCursor, FlowDescription, FlowLinkEvent, FlowLinkLine, FlowRow, FlowWriter, SYMBOL_FLOW_FOLDER, complete_jsonl_prefix, flow_folder, flow_links_dir,
    flow_links_path, flow_path, read_flow_links,
};
pub use symbols::{ListedRow, SymbolsBody};
pub use themes::{IntradayThemesBody, ThemeEntry, ThemesBody};
pub use trade_minute::{TradeMinuteLine, read_trade_minute_file, trade_minute_path};
pub use vi::{ViEventRow, ViEventsBody};
pub use whales::{
    KeyedWhaleRecord, WHALES_FOLDER, WHALE_MIN_AMOUNT_WON, WHALE_RETENTION_DAYS, WhaleDayPoll, WhaleDayTailer, WhaleLogCursor, WhaleLogPoll, WhaleLogRecord, WhaleLogSide, WhaleLogVenue,
    WhaleLogWriter, list_whale_key_files, local_whale_log_path, prune_old_whale_dirs, prune_old_whale_files, read_whale_log_file, whale_log_path, whales_day_dir, whales_root_dir,
};

use domain::{Feed as DomainFeed, KstDate, KstTime, Venue};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedDataSettings {
    pub dir: PathBuf,
    pub poll: Duration,
}

pub const DEFAULT_POLL: Duration = Duration::from_millis(1000);
pub const DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT: Duration = Duration::from_secs(120);
pub const DAILY_MICRO_FOLDER: &str = "daily-micro";
const SHARED_FOLDER: &str = "shared";
const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

pub fn fnv1a_bucket(symbol: &str, buckets: usize) -> usize {
    assert!(buckets > 0, "버킷 수는 1 이상이어야 합니다");
    let mut hash = FNV_OFFSET_BASIS;
    for byte in symbol.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    (hash % buckets as u64) as usize
}

pub fn daily_micro_dir(shared_dir: &Path) -> PathBuf {
    shared_dir.join(DAILY_MICRO_FOLDER)
}

pub fn daily_micro_path(shared_dir: &Path, date: u32) -> PathBuf {
    daily_micro_dir(shared_dir).join(format!("{date}.parquet"))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CollectorPaths {
    hoga_dir: Option<PathBuf>,
    shared_dir: Option<PathBuf>,
    archive_dir: Option<PathBuf>,
}

impl CollectorPaths {
    pub fn new(hoga_dir: Option<PathBuf>, shared_dir: Option<PathBuf>) -> Self {
        let shared_dir = shared_dir.or_else(|| hoga_dir.as_ref().map(|dir| dir.join(SHARED_FOLDER)));
        Self { hoga_dir, shared_dir, archive_dir: None }
    }

    pub fn hoga_only(hoga_dir: PathBuf) -> Self {
        Self::new(Some(hoga_dir), None)
    }

    pub fn shared_only(shared_dir: PathBuf) -> Self {
        Self::new(None, Some(shared_dir))
    }

    pub fn archive_only(archive_dir: PathBuf) -> Self {
        Self { hoga_dir: None, shared_dir: None, archive_dir: Some(archive_dir) }
    }

    pub fn with_archive(mut self, archive_dir: Option<PathBuf>) -> Self {
        self.archive_dir = archive_dir;
        self
    }

    pub fn hoga_dir(&self) -> Option<&Path> {
        self.hoga_dir.as_deref()
    }

    pub fn shared_dir(&self) -> Option<&Path> {
        self.shared_dir.as_deref()
    }

    pub fn archive_dir(&self) -> Option<&Path> {
        self.archive_dir.as_deref()
    }
}

#[derive(Default)]
pub struct CollectorPathsSlot {
    paths: OnceLock<CollectorPaths>,
}

impl CollectorPathsSlot {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn configure(&self, paths: CollectorPaths) {
        let _ = self.paths.set(paths);
    }

    pub fn snapshot(&self) -> CollectorPaths {
        self.paths.get().cloned().unwrap_or_default()
    }

    pub fn hoga_dir(&self) -> Option<&Path> {
        self.paths.get().and_then(CollectorPaths::hoga_dir)
    }

    pub fn shared_dir(&self) -> Option<&Path> {
        self.paths.get().and_then(CollectorPaths::shared_dir)
    }

    pub fn archive_dir(&self) -> Option<&Path> {
        self.paths.get().and_then(CollectorPaths::archive_dir)
    }
}

pub struct SharedData {
    pub probe: Board<ProbeBody>,
    pub probe_feed: Feed<ProbeItem>,
    pub kiwoom_themes: Board<ThemesBody>,
    pub intraday_themes: Board<IntradayThemesBody>,
    pub vi_events: Board<ViEventsBody>,
    pub market_overview: Board<OverviewBody>,
    pub market_net_leaders: Board<MarketNetLeadersBody>,
    pub market_featured: Board<MarketFeaturedBody>,
    pub market_breadth: Board<MarketBreadthBody>,
    pub global_indices: Board<GlobalIndicesBody>,
    pub us_index_futures: Board<UsIndexFuturesBody>,
    pub us_spot_indices: Board<GlobalIndicesBody>,
    pub market_calendar: Board<MarketCalendarBody>,
    pub snapshot_krx: Board<SnapshotBody>,
    pub snapshot_combined: Board<SnapshotBody>,
    pub snapshot_nxt: Board<SnapshotBody>,
    pub symbols: Board<SymbolsBody>,
    pub minutes: MinuteBook,
    pub quote_cells: QuoteCellBook,
    dir: OnceLock<PathBuf>,
    snapshot_stale_limit: OnceLock<Duration>,
    pub rankings: RankingsBoard,
    pub live_prices: LivePriceBoard,
    price_tables: live_prices::PriceTables,
    pub market_samples: SampleBoard,
    pub futures_days: FuturesDaysBoard,
    pub flow_days: FlowDaysBoard,
    pub credit_days: CreditDaysBoard,
    pub daily_micro_stamp: DailyMicroStamp,
    finished_polls: tokio::sync::watch::Sender<u64>,
}

impl SharedData {
    pub fn new() -> Arc<Self> {
        Self::with_clock(market_time::Clock::system())
    }

    pub fn with_clock(clock: market_time::Clock) -> Arc<Self> {
        Arc::new(Self {
            probe: Board::new(DataKind::Probe),
            probe_feed: Feed::new(DataKind::Probe),
            snapshot_krx: Board::new(DataKind::SnapshotKrx),
            snapshot_combined: Board::new(DataKind::SnapshotCombined),
            snapshot_nxt: Board::new(DataKind::SnapshotNxt),
            symbols: Board::new(DataKind::Symbols),
            rankings: RankingsBoard::new(),
            live_prices: LivePriceBoard::new(),
            price_tables: Default::default(),
            kiwoom_themes: Board::new(DataKind::KiwoomThemes),
            intraday_themes: Board::new(DataKind::IntradayThemes),
            vi_events: Board::new(DataKind::ViEvents),
            market_overview: Board::new(DataKind::MarketOverview),
            market_net_leaders: Board::new(DataKind::MarketNetLeaders),
            market_featured: Board::new(DataKind::MarketFeatured),
            market_breadth: Board::new(DataKind::MarketBreadth),
            global_indices: Board::new(DataKind::GlobalIndices),
            us_index_futures: Board::new(DataKind::UsIndexFutures),
            us_spot_indices: Board::new(DataKind::UsSpotIndices),
            market_calendar: Board::new(DataKind::MarketCalendar),
            minutes: MinuteBook::new(),
            quote_cells: QuoteCellBook::with_clock(clock),
            market_samples: SampleBoard::new(),
            futures_days: FuturesDaysBoard::new(),
            flow_days: FlowDaysBoard::new(),
            credit_days: CreditDaysBoard::new(),
            daily_micro_stamp: DailyMicroStamp::new(),
            dir: OnceLock::new(),
            snapshot_stale_limit: OnceLock::new(),
            finished_polls: tokio::sync::watch::Sender::default(),
        })
    }

    pub fn enable(&self, dir: PathBuf) {
        let _ = self.dir.set(dir);
    }

    pub fn is_enabled(&self) -> bool {
        self.dir.get().is_some()
    }

    pub fn is_ready(&self, kind: DataKind) -> bool {
        if !self.is_enabled() {
            return false;
        }
        match kind {
            DataKind::Probe => self.probe.current().is_some(),
            DataKind::Symbols => self.symbols.current().is_some(),
            DataKind::KiwoomThemes => self.kiwoom_themes.current().is_some(),
            DataKind::IntradayThemes => self.intraday_themes.current().is_some(),
            DataKind::ViEvents => self.vi_events.current().is_some(),
            DataKind::MarketOverview => self.market_overview.current().is_some(),
            DataKind::MarketNetLeaders => self.market_net_leaders.current().is_some(),
            DataKind::MarketFeatured => self.market_featured.current().is_some(),
            DataKind::MarketBreadth => self.market_breadth.current().is_some(),
            DataKind::GlobalIndices => self.global_indices.current().is_some(),
            DataKind::UsIndexFutures => self.us_index_futures.current().is_some(),
            DataKind::UsSpotIndices => self.us_spot_indices.current().is_some(),
            DataKind::MarketCalendar => self.market_calendar.current().is_some(),
            DataKind::SnapshotKrx => self.snapshot_krx.current().is_some(),
            DataKind::SnapshotCombined => self.snapshot_combined.current().is_some(),
            DataKind::SnapshotNxt => self.snapshot_nxt.current().is_some(),
            DataKind::Minute => self.minutes.day().is_some(),
            DataKind::QuoteCellLive => self.quote_cells.day().is_some(),
            DataKind::Rankings => self.rankings.current().is_some(),
            DataKind::LivePrice => self.live_prices.current().is_some(),
            DataKind::QuoteMinutes | DataKind::TradeMinute | DataKind::MinuteClosed => false,
        }
    }

    pub fn snapshot_ready(&self, venue: Venue) -> bool {
        self.is_ready(snapshot_kind(venue))
    }

    pub fn any_snapshot_ready(&self) -> bool {
        Venue::ALL.into_iter().any(|venue| self.snapshot_ready(venue))
    }

    pub fn snapshot_ready_for_feed(&self, feed: DomainFeed) -> bool {
        match feed {
            DomainFeed::Stock(_, venue) => self.snapshot_ready(venue),
            DomainFeed::Index(_) => self.any_snapshot_ready(),
        }
    }

    pub fn market_samples_ready_for(&self, day: KstDate) -> bool {
        self.is_enabled() && self.market_samples.current().is_some_and(|loaded| loaded.day == day)
    }

    pub fn limit_snapshot_age(&self, limit: Duration) {
        let _ = self.snapshot_stale_limit.set(limit);
    }

    pub fn snapshot_stale_limit(&self) -> Duration {
        self.snapshot_stale_limit.get().copied().unwrap_or(DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT)
    }

    pub fn dir(&self) -> Option<&Path> {
        self.dir.get().map(PathBuf::as_path)
    }

    pub fn snapshot(&self, venue: Venue) -> &Board<SnapshotBody> {
        match venue {
            Venue::Krx => &self.snapshot_krx,
            Venue::Combined => &self.snapshot_combined,
            Venue::Nxt => &self.snapshot_nxt,
        }
    }

    pub fn price_table(&self, venue: Venue) -> Option<Arc<PriceTable>> {
        self.price_tables.current(venue)
    }

    fn refresh_price_tables(&self) {
        let live = self.live_prices.current();
        for venue in Venue::ALL {
            self.price_tables.refresh(venue, self.snapshot(venue).current(), live.clone());
        }
    }

    pub fn start(self: &Arc<Self>, settings: Option<&SharedDataSettings>) -> Option<tokio::task::JoinHandle<()>> {
        let settings = settings?.clone();
        self.enable(settings.dir.clone());
        Some(self.spawn_poller(settings.dir, settings.poll))
    }

    pub fn start_passive(self: &Arc<Self>, dir: PathBuf, poll: Duration) -> tokio::task::JoinHandle<()> {
        self.spawn_poller(dir, poll)
    }

    fn spawn_poller(self: &Arc<Self>, dir: PathBuf, poll: Duration) -> tokio::task::JoinHandle<()> {
        let data = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(poll);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                data.poll_once(&dir).await;
            }
        })
    }

    pub async fn poll_once(self: &Arc<Self>, dir: &std::path::Path) {
        let data = self.clone();
        let dir = dir.to_owned();
        if let Err(e) = tokio::task::spawn_blocking(move || {
            for kind in DataKind::ALL {
                data.poll_kind(kind, &dir);
            }
            data.market_samples.poll(&dir);
            data.futures_days.poll(&dir);
            data.flow_days.poll(&dir);
            data.credit_days.poll(&dir);
            data.daily_micro_stamp.poll(&dir);
            data.refresh_price_tables();
        })
        .await
        {
            tracing::error!(error = %e, "공용 자료 읽기 작업이 멈췄습니다");
        }
        self.finished_polls.send_modify(|polls| *polls += 1);
    }

    pub fn watch_finished_polls(&self) -> tokio::sync::watch::Receiver<u64> {
        self.finished_polls.subscribe()
    }

    fn poll_kind(&self, kind: DataKind, dir: &Path) {
        match kind {
            DataKind::Probe => {
                self.probe.poll(dir);
                self.probe_feed.poll(dir);
            }
            DataKind::Symbols => self.symbols.poll(dir),
            DataKind::KiwoomThemes => self.kiwoom_themes.poll(dir),
            DataKind::IntradayThemes => self.intraday_themes.poll(dir),
            DataKind::ViEvents => self.vi_events.poll(dir),
            DataKind::MarketOverview => self.market_overview.poll(dir),
            DataKind::MarketNetLeaders => self.market_net_leaders.poll(dir),
            DataKind::MarketFeatured => self.market_featured.poll(dir),
            DataKind::MarketBreadth => self.market_breadth.poll(dir),
            DataKind::GlobalIndices => self.global_indices.poll(dir),
            DataKind::UsIndexFutures => self.us_index_futures.poll(dir),
            DataKind::UsSpotIndices => self.us_spot_indices.poll(dir),
            DataKind::MarketCalendar => self.market_calendar.poll(dir),
            DataKind::SnapshotKrx => self.snapshot_krx.poll(dir),
            DataKind::SnapshotCombined => self.snapshot_combined.poll(dir),
            DataKind::SnapshotNxt => self.snapshot_nxt.poll(dir),
            DataKind::Minute => self.minutes.poll(dir),
            DataKind::QuoteCellLive => self.quote_cells.poll(dir),
            DataKind::Rankings => self.rankings.poll(dir),
            DataKind::LivePrice => self.live_prices.poll(dir),
            DataKind::QuoteMinutes | DataKind::TradeMinute | DataKind::MinuteClosed => {}
        }
    }

    pub fn error_count(&self, kind: DataKind) -> u64 {
        match kind {
            DataKind::Probe => self.probe.errors() + self.probe_feed.errors(),
            DataKind::Rankings => self.rankings.errors(),
            DataKind::LivePrice => self.live_prices.errors(),
            DataKind::KiwoomThemes => self.kiwoom_themes.errors(),
            DataKind::IntradayThemes => self.intraday_themes.errors(),
            DataKind::ViEvents => self.vi_events.errors(),
            DataKind::MarketOverview => self.market_overview.errors(),
            DataKind::MarketNetLeaders => self.market_net_leaders.errors(),
            DataKind::MarketFeatured => self.market_featured.errors(),
            DataKind::MarketBreadth => self.market_breadth.errors(),
            DataKind::GlobalIndices => self.global_indices.errors(),
            DataKind::UsIndexFutures => self.us_index_futures.errors(),
            DataKind::UsSpotIndices => self.us_spot_indices.errors(),
            DataKind::MarketCalendar => self.market_calendar.errors(),
            DataKind::SnapshotKrx => self.snapshot_krx.errors(),
            DataKind::SnapshotCombined => self.snapshot_combined.errors(),
            DataKind::SnapshotNxt => self.snapshot_nxt.errors(),
            DataKind::Minute => self.minutes.errors(),
            DataKind::QuoteMinutes => 0,
            DataKind::TradeMinute => 0,
            DataKind::MinuteClosed => 0,
            DataKind::QuoteCellLive => self.quote_cells.errors(),
            DataKind::Symbols => self.symbols.errors(),
        }
    }

    pub fn age_secs(&self, kind: DataKind, now: KstTime) -> Option<i64> {
        match kind {
            DataKind::Probe => self.probe.age_secs(now),
            DataKind::Rankings => self.rankings.age_secs(now),
            DataKind::LivePrice => self.live_prices.age_secs(now),
            DataKind::KiwoomThemes => self.kiwoom_themes.age_secs(now),
            DataKind::IntradayThemes => self.intraday_themes.age_secs(now),
            DataKind::ViEvents => self.vi_events.age_secs(now),
            DataKind::MarketOverview => self.market_overview.age_secs(now),
            DataKind::MarketNetLeaders => self.market_net_leaders.age_secs(now),
            DataKind::MarketFeatured => self.market_featured.age_secs(now),
            DataKind::MarketBreadth => self.market_breadth.age_secs(now),
            DataKind::GlobalIndices => self.global_indices.age_secs(now),
            DataKind::UsIndexFutures => self.us_index_futures.age_secs(now),
            DataKind::UsSpotIndices => self.us_spot_indices.age_secs(now),
            DataKind::MarketCalendar => self.market_calendar.age_secs(now),
            DataKind::SnapshotKrx => self.snapshot_krx.age_secs(now),
            DataKind::SnapshotCombined => self.snapshot_combined.age_secs(now),
            DataKind::SnapshotNxt => self.snapshot_nxt.age_secs(now),
            DataKind::Minute => None,
            DataKind::QuoteMinutes => None,
            DataKind::TradeMinute => None,
            DataKind::MinuteClosed => None,
            DataKind::QuoteCellLive => None,
            DataKind::Symbols => self.symbols.age_secs(now),
        }
    }
}

#[cfg(test)]
mod collector_paths_tests {
    use super::*;

    #[test]
    fn resolves_shared_from_hoga_when_explicit_shared_is_absent() {
        let paths = CollectorPaths::hoga_only(PathBuf::from("/data/hoga"));
        assert_eq!(paths.hoga_dir(), Some(Path::new("/data/hoga")));
        assert_eq!(paths.shared_dir(), Some(Path::new("/data/hoga/shared")));
    }

    #[test]
    fn explicit_shared_overrides_hoga_shared_subdirectory() {
        let paths = CollectorPaths::new(Some(PathBuf::from("/data/hoga")), Some(PathBuf::from("/srv/shared")));
        assert_eq!(paths.hoga_dir(), Some(Path::new("/data/hoga")));
        assert_eq!(paths.shared_dir(), Some(Path::new("/srv/shared")));
    }

    #[test]
    fn shared_only_leaves_hoga_dir_unset() {
        let paths = CollectorPaths::shared_only(PathBuf::from("/srv/shared"));
        assert_eq!(paths.hoga_dir(), None);
        assert_eq!(paths.shared_dir(), Some(Path::new("/srv/shared")));
    }

    #[test]
    fn empty_slot_reports_none_until_configured() {
        let slot = CollectorPathsSlot::new();
        assert_eq!(slot.hoga_dir(), None);
        assert_eq!(slot.shared_dir(), None);
        assert_eq!(slot.snapshot(), CollectorPaths::default());
        slot.configure(CollectorPaths::hoga_only(PathBuf::from("/data/hoga")));
        assert_eq!(slot.hoga_dir(), Some(Path::new("/data/hoga")));
        assert_eq!(slot.shared_dir(), Some(Path::new("/data/hoga/shared")));
    }

    #[tokio::test]
    async fn passive_poll_without_enable_never_reports_kind_ready() {
        let tmp = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 11, 9).unwrap();
        let header = Header::new(DataKind::MarketOverview, day, 1_792_000_000, 1_792_000_000, Vec::new());
        write_snapshot(tmp.path(), header, OverviewBody::default()).unwrap();
        let data = SharedData::new();
        data.poll_once(tmp.path()).await;
        assert!(!data.is_enabled());
        assert!(!data.is_ready(DataKind::MarketOverview));
        data.enable(tmp.path().to_path_buf());
        assert!(data.is_ready(DataKind::MarketOverview));
        assert!(!data.is_ready(DataKind::SnapshotKrx));
        assert!(!data.snapshot_ready(Venue::Krx));
        assert!(!data.market_samples_ready_for(day));
    }

    #[tokio::test]
    async fn quote_cell_live_errors_are_exposed_through_shared_data_error_count() {
        let tmp = tempfile::tempdir().unwrap();
        let date = "20261203";
        let day = KstDate::new(2026, 12, 3).unwrap();
        let feed_path = live_quote_cell_feed_path(tmp.path(), date, "k1");
        let mut writer = LiveQuoteCellWriter::open(tmp.path(), date, "k1", 100).unwrap();
        writer
            .append_cell(
                "005930",
                540,
                540 * 60 + 40,
                QuoteCell { ask_price_won: 70_000, ask_qty: 1_000, bid_price_won: 69_900, bid_qty: 1_000, tot_ask: 5_000, tot_bid: 5_000 },
            )
            .unwrap();
        {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().append(true).open(&feed_path).unwrap();
            writeln!(f, "{{broken-line").unwrap();
        }
        let bad_header_path = live_quote_cell_feed_path(tmp.path(), date, "k2");
        let bad_header = Header::new(DataKind::Minute, day, 100, 100, Vec::new());
        let mut bad_bytes = serde_json::to_vec(&bad_header).unwrap();
        bad_bytes.push(b'\n');
        std::fs::write(&bad_header_path, bad_bytes).unwrap();

        let data = SharedData::new();
        data.enable(tmp.path().to_path_buf());
        data.poll_once(tmp.path()).await;
        assert_eq!(data.error_count(DataKind::QuoteCellLive), 2);
    }
}
