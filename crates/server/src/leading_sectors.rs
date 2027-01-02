use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{KstDate, Symbol, Venue};
use shared_data::SharedData;
use shared_data::file_stamp::{FileStamp, read_path_stamp};
use shared_data::leading_sectors::{latest_day_path, latest_intraday_path, read_day, read_intraday};

use crate::api::{ApiErrorCode, IntradaySectorsDay, KstDate as ContractDate, LeadingSectorMember, LeadingSectors, LeadingSectorsDay, Quote, UnixSeconds};
use crate::calendar::shown_trading_day;
use crate::collected_host::CollectedHost;
use crate::heatmap_board::shared::quotes;
use crate::http::{ApiFailure, AppState, venue_param};
use crate::symbols::Directory;

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/heatmap/leading-sectors", get(leading_sectors::<H>)).layer(Extension(Arc::new(DayCaches::default())))
}

struct CachedDay<T> {
    path: PathBuf,
    stamp: FileStamp,
    day: Arc<T>,
}

struct DayCache<T> {
    held: Mutex<Option<CachedDay<T>>>,
}

impl<T> Default for DayCache<T> {
    fn default() -> Self {
        Self { held: Mutex::new(None) }
    }
}

impl<T> DayCache<T> {
    fn read(&self, path: io::Result<Option<PathBuf>>, parse: fn(&Path) -> io::Result<T>) -> Result<Option<Arc<T>>, String> {
        let Some(path) = path.map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        let Some(stamp) = read_path_stamp(&path)? else {
            return Ok(None);
        };
        let mut held = self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(cached) = held.as_ref()
            && cached.path == path
            && cached.stamp == stamp
        {
            return Ok(Some(Arc::clone(&cached.day)));
        }
        let day = Arc::new(parse(&path).map_err(|error| format!("{}: {error}", path.display()))?);
        *held = Some(CachedDay { path, stamp, day: Arc::clone(&day) });
        Ok(Some(day))
    }
}

#[derive(Default)]
struct DayCaches {
    evening: DayCache<LeadingSectorsDay>,
    intraday: DayCache<IntradaySectorsDay>,
}

struct StoredDays {
    evening: Option<Arc<LeadingSectorsDay>>,
    intraday: Option<Arc<IntradaySectorsDay>>,
}

impl DayCaches {
    fn latest(&self, shared_dir: &Path, today: KstDate) -> Result<StoredDays, String> {
        let evening = self.evening.read(latest_day_path(shared_dir, today), read_day)?;
        let intraday = self.intraday.read(latest_intraday_path(shared_dir, today), read_intraday).unwrap_or_else(|detail| {
            tracing::error!(reason = %detail, "장중 주도섹터를 읽지 못했습니다");
            None
        });
        Ok(StoredDays { evening, intraday })
    }
}

fn left_after_evening(mut intraday: IntradaySectorsDay, evening: Option<&LeadingSectorsDay>) -> Option<IntradaySectorsDay> {
    if let Some(evening) = evening.filter(|evening| evening.date == intraday.date) {
        intraday.sectors.retain(|sector| sector.reason.is_some() && evening.sectors.iter().all(|settled| settled.name != sector.name));
    }
    (!intraday.sectors.is_empty()).then_some(intraday)
}

async fn leading_sectors<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(caches): Extension<Arc<DayCaches>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<LeadingSectors>, H::Failure> {
    st.answer(async {
        let venue = venue_param(&query)?.unwrap_or(Venue::Combined);
        let now = st.clock().now();
        let today = now.kst_date();
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(nothing_found(today));
        };
        let stored = tokio::task::spawn_blocking(move || caches.latest(&shared_dir, today))
            .await
            .map_err(|error| unreadable(error.to_string()))?
            .map_err(unreadable)?;
        if stored.evening.is_none() && stored.intraday.is_none() {
            return Ok(nothing_found(today));
        }
        let shown_day = shown_trading_day(st.collector_paths(), now).await;
        let mut latest = stored.evening.as_deref().cloned();
        let mut intraday = stored
            .intraday
            .filter(|day| day.date.0 == shown_day)
            .and_then(|day| left_after_evening(IntradaySectorsDay::clone(&day), latest.as_ref()));
        let shared = st.services().shared_data;
        let directory = st.listing();
        let is_today = latest.as_ref().is_some_and(|day| day.date.0 == today);
        if let Some(day) = latest.as_mut().filter(|_| is_today) {
            let members = day.sectors.iter_mut().flat_map(|sector| &mut sector.members).collect();
            show_current_quotes(members, &mut day.as_of, shared, venue, directory.as_deref());
        }
        if let Some(day) = intraday.as_mut().filter(|day| day.date.0 == today) {
            let members = day.sectors.iter_mut().flat_map(|sector| &mut sector.members).collect();
            show_current_quotes(members, &mut day.as_of, shared, venue, directory.as_deref());
        }
        let is_shown_day = latest.as_ref().is_some_and(|day| day.date.0 == shown_day);
        Ok(LeadingSectors { today: ContractDate(today), is_today, is_shown_day, latest, intraday })
    })
    .await
    .map(Json)
}

fn nothing_found(today: KstDate) -> LeadingSectors {
    LeadingSectors { today: ContractDate(today), is_today: false, is_shown_day: false, latest: None, intraday: None }
}

fn unreadable(detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "주도섹터를 읽지 못했습니다");
    ApiFailure::new(ApiErrorCode::Internal, "주도섹터를 읽지 못했습니다")
}

fn show_current_quotes(members: Vec<&mut LeadingSectorMember>, as_of: &mut UnixSeconds, shared: &SharedData, venue: Venue, directory: Option<&Directory>) {
    let wanted: Vec<Symbol> = members.iter().filter_map(|member| Symbol::parse(&member.symbol.0).ok()).collect();
    let current = quotes(shared, &wanted, venue, directory);
    for member in members {
        if let Some(quote) = Symbol::parse(&member.symbol.0).ok().and_then(|symbol| current.quotes.get(&symbol)) {
            show_quote(member, quote);
        }
    }
    if let Some(quoted_at) = current.as_of {
        *as_of = quoted_at;
    }
}

fn show_quote(member: &mut LeadingSectorMember, quote: &Quote) {
    member.price = quote.price;
    member.change_rate = quote.change_rate;
    if let Some(traded) = quote.traded_million_won {
        member.traded_million_won = traded;
    }
    let base = quote.price - quote.change;
    if let Some(high) = quote.high.filter(|_| base > 0.0) {
        member.high_rate = (high / base - 1.0) * 100.0;
    }
}