use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{KstDate, Symbol, Venue};
use shared_data::SharedData;
use shared_data::file_stamp::{FileStamp, read_path_stamp};
use shared_data::leading_sectors::{latest_day_path, read_day};

use crate::api::{ApiErrorCode, LeadingSectorMember, LeadingSectors, LeadingSectorsDay, Quote};
use crate::calendar::shown_trading_day;
use crate::collected_host::CollectedHost;
use crate::heatmap_board::shared::quotes;
use crate::http::{ApiFailure, AppState, venue_param};
use crate::symbols::Directory;

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/heatmap/leading-sectors", get(leading_sectors::<H>)).layer(Extension(Arc::new(DayCache::default())))
}

struct CachedDay {
    path: PathBuf,
    stamp: FileStamp,
    day: Arc<LeadingSectorsDay>,
}

#[derive(Default)]
struct DayCache {
    held: Mutex<Option<CachedDay>>,
}

impl DayCache {
    fn latest(&self, shared_dir: &Path, today: KstDate) -> Result<Option<Arc<LeadingSectorsDay>>, String> {
        let Some(path) = latest_day_path(shared_dir, today).map_err(|error| format!("{}: {error}", shared_dir.display()))? else {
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
        let day = Arc::new(read_day(&path).map_err(|error| format!("{}: {error}", path.display()))?);
        *held = Some(CachedDay { path, stamp, day: Arc::clone(&day) });
        Ok(Some(day))
    }
}

async fn leading_sectors<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<DayCache>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<LeadingSectors>, H::Failure> {
    st.answer(async {
        let venue = venue_param(&query)?.unwrap_or(Venue::Combined);
        let now = st.clock().now();
        let today = now.kst_date();
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(LeadingSectors { is_today: false, is_shown_day: false, latest: None });
        };
        let day = tokio::task::spawn_blocking(move || cache.latest(&shared_dir, today))
            .await
            .map_err(|error| unreadable(error.to_string()))?
            .map_err(unreadable)?;
        let Some(day) = day else {
            return Ok(LeadingSectors { is_today: false, is_shown_day: false, latest: None });
        };
        let mut day = LeadingSectorsDay::clone(&day);
        let is_today = day.date.0 == today;
        if is_today {
            show_current_quotes(&mut day, st.services().shared_data, venue, st.listing().as_deref());
        }
        let is_shown_day = day.date.0 == shown_trading_day(st.collector_paths(), now).await;
        Ok(LeadingSectors { is_today, is_shown_day, latest: Some(day) })
    })
    .await
    .map(Json)
}

fn unreadable(detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "주도섹터를 읽지 못했습니다");
    ApiFailure::new(ApiErrorCode::Internal, "주도섹터를 읽지 못했습니다")
}

fn show_current_quotes(day: &mut LeadingSectorsDay, shared: &SharedData, venue: Venue, directory: Option<&Directory>) {
    let wanted: Vec<Symbol> = day.sectors.iter().flat_map(|sector| &sector.members).filter_map(|member| Symbol::parse(&member.symbol.0).ok()).collect();
    let current = quotes(shared, &wanted, venue, directory);
    for member in day.sectors.iter_mut().flat_map(|sector| &mut sector.members) {
        if let Some(quote) = Symbol::parse(&member.symbol.0).ok().and_then(|symbol| current.quotes.get(&symbol)) {
            show_quote(member, quote);
        }
    }
    if let Some(as_of) = current.as_of {
        day.as_of = as_of;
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
