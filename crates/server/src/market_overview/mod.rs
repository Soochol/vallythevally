mod breadth;
pub mod broker_book;
mod cards;
mod credit;
pub mod derived;
pub mod disclosures;
use crate::api::market_overview as dto;
mod events;
mod fear_greed;
mod featured;
pub mod futures_days;
mod global_indices;
mod intraday;
mod us_index_futures;
mod calendar;
mod kiwoom_overview;
mod list_cache;
mod net_leaders;
pub mod pro;
pub mod rrg;
mod sampler;
mod samples;
pub mod sector_rrg;
mod sector_taxonomy;
mod session;
mod shared;
pub mod snapshot_store;
mod stock_quotes;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode};

use crate::api::{Broker, Market};
use crate::clock::Clock;
use crate::financials::store::MarketDisclosure;
use crate::http::AppState;
use crate::kiwoom_themes::CatalogStore;
use crate::market_source::route::Picked;
use crate::market_source::{FuturesFlowSource, GenerationTicket, OverviewSource, SourceGeneration};
use crate::screener::Screener;
use crate::shared_data::{CollectorPaths, FuturesDaysBoard, SharedData};
use crate::symbols::SymbolDirectory;
use snapshot_store::SnapshotStore;

pub use cards::{CardEnv, StreakFilter, flow_card, index_card, sectors_card, streaks_card, turnover_card};
pub use intraday::intraday_flow_card;
pub use dto::*;
pub use featured::{FetchedFeatured, fetch_featured};
pub use futures_days::{FUTURES_DAYS_FILE, FUTURES_DAYS_FOLDER, FuturesDayRecord, MAX_RETAINED_DAYS, confirm_futures_day, ledger_path, parse_records, read_records, record_day};
pub use kiwoom_overview::KiwoomOverview;
pub use net_leaders::{NetLeaderAsk, fetch_net_leaders, net_leader_range};
pub use sampler::{futures as futures_sample, investors as investor_sample, next_snapshot_save_at, program as program_sample, run_snapshot_saver_step, start};
pub use samples::{Sample, SampleBook, SampleValue};
pub use sector_taxonomy::filter_sectors_card;
pub use session::{
    SAMPLE_INTERVAL_SECS, futures_night_start_day, futures_price_open_at, is_futures_close_confirm_window, is_futures_night_minute, is_futures_night_open_for_start_day,
    is_futures_price_sampling_minute, is_futures_sampling_minute, is_sampling_minute, minute_floor, observation_day, phase, phase_at,
};

const INDEX_QUOTE_TTL_SECS: i64 = 60;
const INDEX_INVESTOR_TTL_SECS: i64 = 60;
const LIVE_NXT_TRADE_TTL_SECS: i64 = 60;

#[derive(Debug, Clone, Copy)]
pub struct IndexQuoteSnapshot {
    pub level: f64,
    pub change_rate: f64,
    pub trade_value_eok: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct CachedIndexQuote {
    pub fetched_at: KstTime,
    pub phase: MarketOverviewPhase,
    pub quote: IndexQuoteSnapshot,
}

#[derive(Default)]
struct IndexQuotes {
    observation_day: Option<KstDate>,
    phase: Option<MarketOverviewPhase>,
    filled_in: Option<GenerationTicket>,
    entries: HashMap<(Broker, Market), CachedIndexQuote>,
}

#[derive(Clone, Copy)]
pub struct IndexInvestorEntry {
    pub requested_at: KstTime,
    pub completed_at: KstTime,
    pub phase: MarketOverviewPhase,
    pub broker: Broker,
    pub market: Market,
    pub flow: MarketOverviewInvestorFlow,
    pub started: GenerationTicket,
}

#[derive(Clone, Copy)]
struct CachedIndexInvestors {
    fetched_at: KstTime,
    phase: MarketOverviewPhase,
    flow: MarketOverviewInvestorFlow,
}

#[derive(Default)]
struct IndexInvestors {
    observation_day: Option<KstDate>,
    phase: Option<MarketOverviewPhase>,
    filled_in: Option<GenerationTicket>,
    entries: HashMap<(Broker, Market), CachedIndexInvestors>,
}

#[derive(Clone)]
pub(crate) struct CachedNxtTrade {
    pub(crate) fetched_at: KstTime,
    pub(crate) phase: MarketOverviewPhase,
    pub(crate) million_won_by_code: Arc<HashMap<StockCode, u64>>,
}

#[derive(Default)]
struct LiveNxtTradeState {
    observation_day: Option<KstDate>,
    phase: Option<MarketOverviewPhase>,
    filled_in: Option<GenerationTicket>,
    cached: Option<CachedNxtTrade>,
}

#[derive(Default)]
pub(crate) struct LiveNxtTradeCache {
    state: Mutex<LiveNxtTradeState>,
    flight: tokio::sync::Mutex<()>,
}

impl LiveNxtTradeCache {
    pub(crate) fn get_fresh(&self, now: KstTime, phase: MarketOverviewPhase, generation: GenerationTicket) -> Option<CachedNxtTrade> {
        let mut state = self.state.lock().expect("NXT 거래대금 캐시 잠금");
        state.roll(now, phase, generation);
        state
            .cached
            .as_ref()
            .filter(|entry| entry.phase == phase && (0..LIVE_NXT_TRADE_TTL_SECS).contains(&(now.unix() - entry.fetched_at.unix())))
            .cloned()
    }

    pub(crate) fn store(&self, now: KstTime, phase: MarketOverviewPhase, generation: GenerationTicket, started: GenerationTicket, million_won_by_code: Arc<HashMap<StockCode, u64>>) {
        let mut state = self.state.lock().expect("NXT 거래대금 캐시 잠금");
        state.roll(now, phase, generation);
        if started == generation {
            state.cached = Some(CachedNxtTrade { fetched_at: now, phase, million_won_by_code });
        }
    }

    pub(crate) async fn lock_flight(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.flight.lock().await
    }
}

impl LiveNxtTradeState {
    fn roll(&mut self, now: KstTime, phase: MarketOverviewPhase, generation: GenerationTicket) {
        let day = observation_day(now);
        if self.observation_day != Some(day) || self.phase != Some(phase) || self.filled_in != Some(generation) {
            self.observation_day = Some(day);
            self.phase = Some(phase);
            self.filled_in = Some(generation);
            self.cached = None;
        }
    }
}

pub fn routes<H: OverviewHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/market-overview/index", get(cards::index::<H>))
        .route("/api/market-overview/sectors", get(cards::sectors::<H>))
        .route("/api/market-overview/flow", get(cards::flow::<H>))
        .route("/api/market-overview/flow/intraday", get(intraday::intraday_flow::<H>))
        .route("/api/market-overview/turnover", get(cards::turnover::<H>))
        .route("/api/market-overview/credit", get(credit::credit::<H>))
        .route("/api/market-overview/streaks", get(cards::streaks::<H>))
        .route("/api/market-overview/breadth", get(breadth::breadth::<H>))
        .route("/api/market-overview/fear-greed", get(fear_greed::fear_greed::<H>))
        .route("/api/market-overview/derived", get(derived::derived::<H>))
        .route("/api/market-overview/pro", get(pro::pro::<H>))
        .route("/api/market-overview/themes", get(events::themes::<H>))
        .route("/api/market-overview/net-leaders", get(net_leaders::net_leaders::<H>))
        .route("/api/market-overview/featured", get(featured::featured::<H>))
        .route("/api/market-overview/global-indices", get(global_indices::global_indices::<H>))
        .route("/api/market-overview/us-index-futures", get(us_index_futures::us_index_futures::<H>))
        .route("/api/market-overview/calendar", get(calendar::market_calendar::<H>))
}

#[derive(Default)]
struct InvestorDays {
    observation_day: Option<KstDate>,
    filled_in: Option<GenerationTicket>,
    days: HashMap<(Broker, Market, KstDate), MarketOverviewInvestorDay>,
}

#[derive(Default)]
pub struct MarketOverview {
    pub samples: SampleBook,
    investor_days: Mutex<InvestorDays>,
    index_quotes: Mutex<IndexQuotes>,
    index_investors: Mutex<IndexInvestors>,
    pub(crate) live_nxt_trade: LiveNxtTradeCache,
    chosen: Mutex<Option<Arc<dyn OverviewSource>>>,
    chosen_futures: Mutex<Option<Arc<dyn FuturesFlowSource>>>,
    futures_days_root: Mutex<Option<PathBuf>>,
    local_futures_days: Arc<FuturesDaysBoard>,
    generation: SourceGeneration,
    pub(crate) derived_ma_cache: derived::DerivedMaCache,
    breadth_days_cache: breadth::BreadthDaysCache,
    fear_greed_cache: fear_greed::FearGreedCache,
    sector_daily_cache: sector_rrg::SectorDailyCache,
    financial_db_path: Mutex<Option<PathBuf>>,
    disclosure_cache: disclosures::DisclosureCache,
    pub(crate) snapshot_throttle: snapshot_store::SnapshotThrottle,
    pub(crate) net_leaders_cache: net_leaders::NetLeadersCache,
    pub(crate) featured_cache: featured::FeaturedCache,
}

pub trait OverviewHost: Send + Sync + 'static {
    fn overview_clock(&self) -> &Clock;
    fn overview_shared(&self) -> &SharedData;
    fn overview_symbols(&self) -> &SymbolDirectory;
    fn overview_screener(&self) -> Option<&Screener>;
    fn overview_book(&self) -> &MarketOverview;
    fn overview_catalog(&self) -> &CatalogStore;
    fn overview_snapshots(&self) -> &dyn SnapshotStore;
    fn overview_broker(&self) -> Broker;

    fn overview_calendar_paths(&self) -> CollectorPaths {
        CollectorPaths::default()
    }

    fn operator_sources(&self) -> Option<&AppState> {
        None
    }
}

pub(crate) async fn host_is_trading_day<H: OverviewHost + ?Sized>(host: &H, day: KstDate) -> bool {
    crate::calendar::is_trading_day_async(host.overview_calendar_paths(), day).await
}

pub(crate) async fn host_trading_days<H: OverviewHost + ?Sized>(host: &H, now: KstTime) -> (bool, bool) {
    let paths = host.overview_calendar_paths();
    let today = now.kst_date();
    let obs = observation_day(now);
    let today_open = crate::calendar::is_trading_day_async(paths.clone(), today).await;
    let obs_open = if obs == today {
        today_open
    } else {
        crate::calendar::is_trading_day_async(paths, obs).await
    };
    (today_open, obs_open)
}

impl OverviewHost for AppState {
    fn overview_clock(&self) -> &Clock {
        &self.clock
    }

    fn overview_shared(&self) -> &SharedData {
        &self.shared_data
    }

    fn overview_symbols(&self) -> &SymbolDirectory {
        &self.symbols
    }

    fn overview_screener(&self) -> Option<&Screener> {
        Some(&self.screener)
    }

    fn overview_book(&self) -> &MarketOverview {
        &self.market_overview
    }

    fn overview_catalog(&self) -> &CatalogStore {
        &self.kiwoom_catalog
    }

    fn overview_snapshots(&self) -> &dyn SnapshotStore {
        &self.db
    }

    fn overview_broker(&self) -> Broker {
        overview_source(self).broker
    }

    fn overview_calendar_paths(&self) -> CollectorPaths {
        self.collector_paths.snapshot()
    }

    fn operator_sources(&self) -> Option<&AppState> {
        Some(self)
    }
}

pub fn overview_source(st: &AppState) -> Picked<dyn OverviewSource> {
    match st.market_overview.chosen.lock().expect("공급원 잠금").clone() {
        Some(source) => Picked { broker: source.broker(), source },
        None => st.route.overview(),
    }
}

pub fn futures_flow_source(st: &AppState) -> Option<Arc<dyn FuturesFlowSource>> {
    match st.market_overview.chosen_futures.lock().expect("선물 공급원 잠금").clone() {
        Some(source) => Some(source),
        None => st.route.futures_flow(),
    }
}

impl MarketOverview {
    pub fn with_generation(generation: SourceGeneration) -> MarketOverview {
        MarketOverview {
            samples: SampleBook::with_generation(generation.clone()),
            investor_days: Mutex::default(),
            index_quotes: Mutex::default(),
            index_investors: Mutex::default(),
            live_nxt_trade: LiveNxtTradeCache::default(),
            chosen: Mutex::default(),
            chosen_futures: Mutex::default(),
            futures_days_root: Mutex::default(),
            local_futures_days: Arc::new(FuturesDaysBoard::new()),
            generation,
            derived_ma_cache: derived::DerivedMaCache::default(),
            breadth_days_cache: breadth::BreadthDaysCache::default(),
            fear_greed_cache: fear_greed::FearGreedCache::default(),
            sector_daily_cache: sector_rrg::SectorDailyCache::default(),
            financial_db_path: Mutex::default(),
            disclosure_cache: disclosures::DisclosureCache::default(),
            snapshot_throttle: snapshot_store::SnapshotThrottle::default(),
            net_leaders_cache: net_leaders::NetLeadersCache::default(),
            featured_cache: featured::FeaturedCache::default(),
        }
    }

    pub fn cached_index_quote(&self, now: KstTime, phase: MarketOverviewPhase, broker: Broker, market: Market) -> Option<CachedIndexQuote> {
        let mut cache = self.index_quotes.lock().expect("지수 시세 캐시 잠금");
        cache.roll(now, phase, self.generation.ticket());
        cache
            .entries
            .get(&(broker, market))
            .filter(|entry| entry.phase == phase && (0..INDEX_QUOTE_TTL_SECS).contains(&(now.unix() - entry.fetched_at.unix())))
            .copied()
    }

    pub fn cache_index_quote(&self, now: KstTime, phase: MarketOverviewPhase, broker: Broker, market: Market, quote: IndexQuoteSnapshot, started: GenerationTicket) {
        let mut cache = self.index_quotes.lock().expect("지수 시세 캐시 잠금");
        let current = self.generation.ticket();
        cache.roll(now, phase, current);
        if started == current {
            cache.entries.insert((broker, market), CachedIndexQuote { fetched_at: now, phase, quote });
        }
    }

    pub fn cached_index_investors(&self, now: KstTime, phase: MarketOverviewPhase, broker: Broker, market: Market) -> Option<(MarketOverviewInvestorFlow, KstTime)> {
        let mut cache = self.index_investors.lock().expect("지수 투자자 캐시 잠금");
        cache.roll(now, phase, self.generation.ticket());
        cache
            .entries
            .get(&(broker, market))
            .filter(|entry| entry.phase == phase && (0..INDEX_INVESTOR_TTL_SECS).contains(&(now.unix() - entry.fetched_at.unix())))
            .map(|entry| (entry.flow, entry.fetched_at))
    }

    pub fn cache_index_investors(&self, entry: IndexInvestorEntry) {
        let IndexInvestorEntry { requested_at, completed_at, phase, broker, market, flow, started } = entry;
        let mut cache = self.index_investors.lock().expect("지수 투자자 캐시 잠금");
        let current = self.generation.ticket();
        cache.roll(completed_at, phase, current);
        if started == current && observation_day(requested_at) == observation_day(completed_at) {
            cache.entries.insert((broker, market), CachedIndexInvestors { fetched_at: completed_at, phase, flow });
        }
    }

    pub fn financial_db_path(&self) -> Option<PathBuf> {
        self.financial_db_path.lock().expect("재무 DB 경로 잠금").clone()
    }

    pub fn set_financial_db_path(&self, path: Option<PathBuf>) {
        *self.financial_db_path.lock().expect("재무 DB 경로 잠금") = path;
        self.disclosure_cache.clear();
    }

    pub(crate) async fn load_market_disclosures(&self) -> Option<Arc<Vec<MarketDisclosure>>> {
        let path = self.financial_db_path()?;
        self.disclosure_cache.load(&path).await
    }

    pub(crate) async fn load_sector_daily_closes(&self, shared_dir: Option<&std::path::Path>) -> Arc<sector_rrg::SectorDailyCloses> {
        match shared_dir {
            Some(dir) => self.sector_daily_cache.load(dir).await,
            None => self.sector_daily_cache.empty(),
        }
    }

    pub fn sector_daily_warehouse_reads(&self) -> u64 {
        self.sector_daily_cache.warehouse_read_count()
    }

    pub fn ticket(&self) -> GenerationTicket {
        self.generation.ticket()
    }

    pub fn choose(&self, source: Option<Arc<dyn OverviewSource>>) {
        let mut chosen = self.chosen.lock().expect("공급원 잠금");
        self.generation.advance();
        *chosen = source;
    }

    pub fn choose_futures(&self, source: Option<Arc<dyn FuturesFlowSource>>) {
        *self.chosen_futures.lock().expect("선물 공급원 잠금") = source;
    }

    pub fn set_futures_days_root(&self, root: PathBuf) {
        let mut slot = self.futures_days_root.lock().expect("선물 원장 경로 잠금");
        if slot.as_ref() != Some(&root) {
            *slot = Some(root);
            self.local_futures_days.clear();
        }
    }

    pub fn futures_days_root(&self) -> Option<PathBuf> {
        self.futures_days_root.lock().expect("선물 원장 경로 잠금").clone()
    }

    pub fn local_futures_days(&self) -> Arc<FuturesDaysBoard> {
        Arc::clone(&self.local_futures_days)
    }

    pub fn cached_investor_day(&self, now: KstTime, broker: Broker, market: Market, day: KstDate) -> Option<MarketOverviewInvestorDay> {
        let mut cache = self.investor_days.lock().expect("투자자 캐시 잠금");
        cache.roll(now, self.generation.ticket());
        cache.days.get(&(broker, market, day)).cloned()
    }

    pub fn cache_investor_day(&self, now: KstTime, broker: Broker, market: Market, row: MarketOverviewInvestorDay, started: GenerationTicket) {
        let mut cache = self.investor_days.lock().expect("투자자 캐시 잠금");
        let current = self.generation.ticket();
        cache.roll(now, current);
        if started == current {
            cache.days.insert((broker, market, row.date.0), row);
        }
    }
}

impl InvestorDays {
    fn roll(&mut self, now: KstTime, generation: GenerationTicket) {
        let day = observation_day(now);
        if self.observation_day != Some(day) || self.filled_in != Some(generation) {
            self.observation_day = Some(day);
            self.filled_in = Some(generation);
            self.days.clear();
        }
    }
}

impl IndexQuotes {
    fn roll(&mut self, now: KstTime, phase: MarketOverviewPhase, generation: GenerationTicket) {
        let day = observation_day(now);
        if self.observation_day != Some(day) || self.phase != Some(phase) || self.filled_in != Some(generation) {
            self.observation_day = Some(day);
            self.phase = Some(phase);
            self.filled_in = Some(generation);
            self.entries.clear();
        }
    }
}

impl IndexInvestors {
    fn roll(&mut self, now: KstTime, phase: MarketOverviewPhase, generation: GenerationTicket) {
        let day = observation_day(now);
        if self.observation_day != Some(day) || self.phase != Some(phase) || self.filled_in != Some(generation) {
            self.observation_day = Some(day);
            self.phase = Some(phase);
            self.filled_in = Some(generation);
            self.entries.clear();
        }
    }
}
