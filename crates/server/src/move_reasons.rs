mod history;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol, Venue};
use shared_data::SharedData;
use shared_data::file_stamp::{FileStamp, read_path_stamp};
use shared_data::move_reasons::{MoveDirection, MoveReasonEvent, NewsSourceKind, ReasonDetail, ReasonKind, ThemeSource, events_path, read_events};

use crate::api;
use crate::calendar::shown_trading_day;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};
use crate::symbols::Directory;

const DEFAULT_LIST_LIMIT: usize = 20;
const MAX_LIST_LIMIT: usize = 300;

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/move-reasons", get(move_reasons_list::<H>))
        .route("/api/symbols/{code}/move-reason", get(move_reason::<H>))
        .route("/api/symbols/{code}/move-reasons/history", get(history::move_reason_history::<H>))
}

#[derive(Debug, Clone)]
struct OpenReason {
    since: i64,
    detail: ReasonDetail,
}

#[derive(Debug, Clone, Copy)]
struct RecordedQuote {
    change_pct: f64,
    traded_million_won: u64,
    at: i64,
}

#[derive(Debug, Clone)]
struct ActiveMove {
    direction: MoveDirection,
    quote: RecordedQuote,
    reasons: BTreeMap<ReasonKind, OpenReason>,
}

impl ActiveMove {
    fn ordered_reasons(&self) -> Vec<(ReasonKind, &OpenReason)> {
        let mut items: Vec<(ReasonKind, &OpenReason)> = self.reasons.iter().map(|(kind, reason)| (*kind, reason)).collect();
        items.sort_by_key(|(kind, _)| reason_priority(*kind));
        items
    }

    fn primary_reason(&self) -> Option<&OpenReason> {
        self.reasons.iter().min_by_key(|(kind, _)| reason_priority(**kind)).map(|(_, reason)| reason)
    }

    fn first_since(&self) -> Option<i64> {
        self.reasons.values().map(|reason| reason.since).min()
    }
}

#[derive(Debug, Default, Clone)]
struct StockDay {
    name: Option<String>,
    active: Option<ActiveMove>,
}

#[derive(Debug, Clone, Copy)]
struct SnapshotQuote {
    change_pct: f64,
    traded_million_won: u64,
    quote_at: i64,
    as_of: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MoveReasonListQuery {
    direction: MoveDirection,
    limit: usize,
    news_only: bool,
    day: ListedDay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListedDay {
    Today,
    Latest,
}

impl MoveReasonListQuery {
    fn parse(query: &HashMap<String, String>) -> Result<Self, ApiFailure> {
        let direction = match query.get("direction").map(String::as_str) {
            Some("up") => MoveDirection::Up,
            Some("down") => MoveDirection::Down,
            _ => return Err(ApiFailure::bad_request("direction은 up 또는 down이어야 합니다")),
        };
        let limit = match query.get("limit") {
            None => DEFAULT_LIST_LIMIT,
            Some(raw) => match raw.parse::<usize>() {
                Ok(parsed) if (1..=MAX_LIST_LIMIT).contains(&parsed) => parsed,
                _ => return Err(ApiFailure::bad_request(format!("limit은 1에서 {MAX_LIST_LIMIT} 사이 정수여야 합니다"))),
            },
        };
        let news_only = match query.get("kind").map(String::as_str) {
            None => false,
            Some("news") => true,
            Some(_) => return Err(ApiFailure::bad_request("kind는 news여야 합니다")),
        };
        let day = match query.get("day").map(String::as_str) {
            None => ListedDay::Today,
            Some("latest") => ListedDay::Latest,
            Some(_) => return Err(ApiFailure::bad_request("day는 latest여야 합니다")),
        };
        Ok(Self { direction, limit, news_only, day })
    }
}

fn reason_priority(kind: ReasonKind) -> u8 {
    match kind {
        ReasonKind::News => 0,
        ReasonKind::RecommendedTheme => 1,
        ReasonKind::KiwoomTheme => 2,
    }
}

fn parse_stock_code(code: &str) -> Option<StockCode> {
    match Symbol::parse(code) {
        Ok(Symbol::Stock(stock)) => Some(stock),
        _ => None,
    }
}

#[derive(Debug, Default)]
pub struct DayReasons {
    stocks: HashMap<StockCode, StockDay>,
}

impl DayReasons {
    pub fn replay(events: &[MoveReasonEvent]) -> Self {
        let mut stocks: HashMap<StockCode, StockDay> = HashMap::new();
        for event in events {
            match event {
                MoveReasonEvent::ReasonOpened { at, code, name, direction, kind, detail, change_pct, traded_million_won } => {
                    let Some(stock) = parse_stock_code(code) else {
                        continue;
                    };
                    let entry = stocks.entry(stock).or_default();
                    if !name.is_empty() {
                        entry.name = Some(name.clone());
                    }
                    let quote = RecordedQuote { change_pct: *change_pct, traded_million_won: *traded_million_won, at: *at };
                    let active = match &mut entry.active {
                        Some(existing) if existing.direction == *direction => {
                            existing.quote = quote;
                            existing
                        }
                        slot => slot.insert(ActiveMove { direction: *direction, quote, reasons: BTreeMap::new() }),
                    };
                    active.reasons.insert(*kind, OpenReason { since: *at, detail: detail.clone() });
                }
                MoveReasonEvent::ReasonClosed { code, kind, .. } => {
                    let Some(stock) = parse_stock_code(code) else {
                        continue;
                    };
                    if let Some(entry) = stocks.get_mut(&stock)
                        && let Some(active) = &mut entry.active
                    {
                        active.reasons.remove(kind);
                        if active.reasons.is_empty() {
                            entry.active = None;
                        }
                    }
                }
                MoveReasonEvent::MoveObserved { at, code, name, direction, change_pct, traded_million_won } => {
                    let Some(stock) = parse_stock_code(code) else {
                        continue;
                    };
                    let entry = stocks.entry(stock).or_default();
                    if !name.is_empty() {
                        entry.name = Some(name.clone());
                    }
                    if let Some(active) = &mut entry.active
                        && active.direction == *direction
                    {
                        active.quote = RecordedQuote { change_pct: *change_pct, traded_million_won: *traded_million_won, at: *at };
                    }
                }
                MoveReasonEvent::MinuteTick { .. }
                | MoveReasonEvent::InfostockThemeAmbiguous { .. }
                | MoveReasonEvent::TradingPaused { .. }
                | MoveReasonEvent::TradingResumed { .. } => {}
            }
        }
        DayReasons { stocks }
    }

    pub fn view(&self, stock: StockCode) -> api::MoveReasons {
        let symbol = api::SymbolCode(Symbol::Stock(stock).as_wire());
        let Some(active) = self.stocks.get(&stock).and_then(|day| day.active.as_ref()) else {
            return api::MoveReasons { symbol, direction: None, items: Vec::new() };
        };
        let items = active
            .ordered_reasons()
            .into_iter()
            .map(|(_, reason)| api::MoveReasonItem { since: api::UnixSeconds(reason.since), detail: detail_view(&reason.detail) })
            .collect();
        api::MoveReasons { symbol, direction: Some(direction_view(active.direction)), items }
    }

    fn list_view(&self, query: MoveReasonListQuery, day: KstDate, shared: &SharedData, directory: Option<&Directory>) -> api::MoveReasonList {
        let MoveReasonListQuery { direction, limit, news_only, .. } = query;
        let candidates: Vec<(&StockCode, &StockDay, &ActiveMove)> = self
            .stocks
            .iter()
            .filter_map(|(stock, day)| day.active.as_ref().filter(|active| active.direction == direction && (!news_only || active.reasons.contains_key(&ReasonKind::News))).map(|active| (stock, day, active)))
            .collect();
        if candidates.is_empty() {
            return api::MoveReasonList { direction: direction_view(direction), items: Vec::new() };
        }
        let wanted: HashSet<&str> = candidates.iter().map(|(stock, _, _)| stock.as_str()).collect();
        let snapshot_quotes = snapshot_quotes_of(shared, day, &wanted);
        let mut items = Vec::with_capacity(candidates.len());
        for (&stock, day, active) in candidates {
            let (Some(primary_reason), Some(first_since)) = (active.primary_reason(), active.first_since()) else {
                continue;
            };
            let (change_pct, change_pct_at, traded_million_won) = match snapshot_quotes.get(stock.as_str()) {
                Some(snapshot) if snapshot.as_of >= active.quote.at => (snapshot.change_pct, snapshot.quote_at, snapshot.traded_million_won),
                _ => (active.quote.change_pct, active.quote.at, active.quote.traded_million_won),
            };
            if !direction.matches(change_pct) {
                continue;
            }
            let name = day
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .or_else(|| directory.and_then(|dir| dir.get(Symbol::Stock(stock)).map(|info| info.name.clone())))
                .unwrap_or_else(|| stock.as_str().to_owned());
            items.push(api::MoveReasonListEntry {
                symbol: api::SymbolCode(Symbol::Stock(stock).as_wire()),
                name,
                direction: direction_view(direction),
                change_pct,
                change_pct_at: api::UnixSeconds(change_pct_at),
                since: api::UnixSeconds(first_since),
                traded_million_won,
                primary: primary_view(&primary_reason.detail),
            });
        }
        items.sort_by(|a, b| {
            b.change_pct
                .abs()
                .total_cmp(&a.change_pct.abs())
                .then_with(|| a.since.0.cmp(&b.since.0))
                .then_with(|| a.symbol.0.cmp(&b.symbol.0))
        });
        items.truncate(limit);
        api::MoveReasonList { direction: direction_view(direction), items }
    }
}

fn snapshot_quotes_of<'a>(shared: &SharedData, day: KstDate, wanted: &HashSet<&'a str>) -> HashMap<&'a str, SnapshotQuote> {
    let day_str = day.yyyymmdd();
    let mut quotes: HashMap<&'a str, SnapshotQuote> = HashMap::with_capacity(wanted.len());
    for venue in [Venue::Combined, Venue::Krx] {
        let Some(loaded) = shared.snapshot(venue).current() else {
            continue;
        };
        if loaded.header.observation_date != day_str {
            continue;
        }
        let as_of = loaded.header.as_of;
        for row in loaded.body.stocks.iter().rev() {
            if row.day != day_str || row.base_won == 0 || row.current_won == 0 {
                continue;
            }
            let Some(&code) = wanted.get(row.code.as_str()) else {
                continue;
            };
            let quote = SnapshotQuote {
                change_pct: (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0,
                traded_million_won: row.traded_million_won,
                quote_at: row.traded_at.unwrap_or(as_of),
                as_of,
            };
            match quotes.get_mut(code) {
                Some(existing) if as_of > existing.as_of => *existing = quote,
                Some(_) => {}
                None => {
                    quotes.insert(code, quote);
                }
            }
        }
    }
    quotes
}

fn direction_view(direction: MoveDirection) -> api::MoveReasonDirection {
    match direction {
        MoveDirection::Up => api::MoveReasonDirection::Up,
        MoveDirection::Down => api::MoveReasonDirection::Down,
    }
}

fn theme_source_view(source: ThemeSource) -> api::MoveReasonThemeSource {
    match source {
        ThemeSource::Recommended => api::MoveReasonThemeSource::Recommended,
        ThemeSource::Kiwoom => api::MoveReasonThemeSource::Kiwoom,
    }
}

fn primary_view(detail: &ReasonDetail) -> api::MoveReasonPrimary {
    match detail {
        ReasonDetail::News(news) => api::MoveReasonPrimary::News {
            reason: history::title_in_place_of_fragment(news).unwrap_or_else(|| news.reason.clone()),
            press: news.press.clone(),
            article_time: news.article_time.clone(),
            article_date: news.article_date().map(api::KstDate),
            theme_name: news.theme_name.clone(),
            disclosure: news.source_kind == NewsSourceKind::ExchangeDisclosure,
            article_title: (news.source_kind == NewsSourceKind::FeaturedArticle && !news.article_title.is_empty()).then(|| news.article_title.clone()),
        },
        ReasonDetail::Theme(theme) => api::MoveReasonPrimary::Theme {
            source: theme_source_view(theme.source),
            theme_name: theme.theme_name.clone(),
            same_direction_count: u32::try_from(theme.same_dir_count).unwrap_or(u32::MAX),
        },
    }
}

fn detail_view(detail: &ReasonDetail) -> api::MoveReasonDetail {
    match detail {
        ReasonDetail::News(news) => api::MoveReasonDetail::News {
            reason: news.reason.clone(),
            press: news.press.clone(),
            article_time: news.article_time.clone(),
            title: news.article_title.clone(),
            article_date: news.article_date().map(api::KstDate),
            theme_name: news.theme_name.clone(),
        },
        ReasonDetail::Theme(theme) => api::MoveReasonDetail::Theme {
            source: theme_source_view(theme.source),
            theme_name: theme.theme_name.clone(),
            member_count: u32::try_from(theme.peer_count).unwrap_or(u32::MAX),
            same_direction_count: u32::try_from(theme.same_dir_count).unwrap_or(u32::MAX),
            average_change_pct: theme.avg_change_pct,
            peers: theme
                .peers
                .iter()
                .map(|peer| api::MoveReasonPeer { code: peer.code.clone(), name: peer.name.clone(), change_pct: peer.change_pct })
                .collect(),
        },
    }
}

struct CachedDay {
    path: PathBuf,
    stamp: FileStamp,
    reasons: Arc<DayReasons>,
}

#[derive(Default)]
pub struct MoveReasonCache {
    cached: Mutex<Option<CachedDay>>,
    reads: AtomicU64,
}

impl MoveReasonCache {
    pub fn read_count(&self) -> u64 {
        self.reads.load(Ordering::Relaxed)
    }

    pub fn load(&self, shared_dir: &Path, date: KstDate) -> Result<Arc<DayReasons>, String> {
        let path = events_path(shared_dir, date);
        let Some(stamp) = read_path_stamp(&path)? else {
            let mut cached = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if cached.as_ref().is_some_and(|day| day.path == path) {
                *cached = None;
            }
            return Ok(Arc::new(DayReasons::default()));
        };
        let mut cached = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(day) = cached.as_ref()
            && day.path == path
            && day.stamp == stamp
        {
            return Ok(Arc::clone(&day.reasons));
        }
        let events = match read_events(&path) {
            Ok(events) => events,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if cached.as_ref().is_some_and(|day| day.path == path) {
                    *cached = None;
                }
                return Ok(Arc::new(DayReasons::default()));
            }
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        self.reads.fetch_add(1, Ordering::Relaxed);
        let reasons = Arc::new(DayReasons::replay(&events));
        *cached = Some(CachedDay { path, stamp, reasons: Arc::clone(&reasons) });
        Ok(reasons)
    }
}

async fn load_reasons_of<H: CollectedHost>(st: &H, day: KstDate) -> Result<Arc<DayReasons>, ApiFailure> {
    let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
        return Ok(Arc::new(DayReasons::default()));
    };
    let cache = Arc::clone(st.services().move_reasons);
    tokio::task::spawn_blocking(move || cache.load(&shared_dir, day))
        .await
        .map_err(|e| internal_error("등락 이유를 읽는 작업이 중단되었습니다", e.to_string()))?
        .map_err(|e| internal_error("등락 이유 기록을 읽지 못했습니다", e))
}

async fn move_reasons_list<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<api::MoveReasonList>, H::Failure> {
    st.answer(async {
        let parsed = MoveReasonListQuery::parse(&query)?;
        let now = st.clock().now();
        let day = match parsed.day {
            ListedDay::Today => now.kst_date(),
            ListedDay::Latest => shown_trading_day(st.collector_paths(), now).await,
        };
        let reasons = load_reasons_of(st.as_ref(), day).await?;
        let directory = st.listing();
        Ok(reasons.list_view(parsed, day, st.services().shared_data, directory.as_deref()))
    })
    .await
    .map(Json)
}

async fn move_reason<H: CollectedHost>(State(st): State<Arc<H>>, AxumPath(code): AxumPath<String>) -> Result<Json<api::MoveReasons>, H::Failure> {
    st.answer(async {
        let stock = requested_stock(&code)?;
        let today = st.clock().now().kst_date();
        let reasons = load_reasons_of(st.as_ref(), today).await?;
        Ok(reasons.view(stock))
    })
    .await
    .map(Json)
}

fn requested_stock(code: &str) -> Result<StockCode, ApiFailure> {
    match Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(ApiFailure::bad_request("지수에는 등락 이유가 없습니다")),
    }
}

fn internal_error(context: &str, detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(api::ApiErrorCode::Internal, context)
}
