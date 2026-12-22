use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use axum::Router;
use axum::extract::{Path as AxumPath, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol};
use shared_data::file_stamp::{FileStamp, read_path_stamp};
use shared_data::move_reasons::{MoveDirection, MoveReasonEvent, ReasonDetail, ReasonKind, ThemeSource, events_path, read_events};

use crate::api;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/move-reason", get(move_reason::<H>))
}

#[derive(Debug, Clone)]
struct OpenReason {
    since: i64,
    direction: MoveDirection,
    detail: ReasonDetail,
}

#[derive(Debug, Default)]
pub struct DayReasons {
    by_code: HashMap<String, Vec<(ReasonKind, OpenReason)>>,
}

impl DayReasons {
    pub fn replay(events: &[MoveReasonEvent]) -> Self {
        let mut open: BTreeMap<(String, ReasonKind), OpenReason> = BTreeMap::new();
        for event in events {
            match event {
                MoveReasonEvent::ReasonOpened { at, code, direction, kind, detail, .. } => {
                    open.insert((code.clone(), *kind), OpenReason { since: *at, direction: *direction, detail: detail.clone() });
                }
                MoveReasonEvent::ReasonClosed { code, kind, .. } => {
                    open.remove(&(code.clone(), *kind));
                }
                MoveReasonEvent::MinuteTick { .. } | MoveReasonEvent::MoveObserved { .. } | MoveReasonEvent::InfostockThemeAmbiguous { .. } => {}
            }
        }
        let mut by_code: HashMap<String, Vec<(ReasonKind, OpenReason)>> = HashMap::new();
        for ((code, kind), reason) in open {
            by_code.entry(code).or_default().push((kind, reason));
        }
        DayReasons { by_code }
    }

    pub fn view(&self, stock: StockCode) -> api::MoveReasons {
        let symbol = api::SymbolCode(Symbol::Stock(stock).as_wire());
        let Some(open) = self.by_code.get(stock.as_str()) else {
            return api::MoveReasons { symbol, direction: None, items: Vec::new() };
        };
        let direction = open.first().map(|(_, reason)| reason.direction);
        let items = open
            .iter()
            .filter(|(_, reason)| Some(reason.direction) == direction)
            .map(|(_, reason)| api::MoveReasonItem { since: api::UnixSeconds(reason.since), detail: detail_view(&reason.detail) })
            .collect();
        api::MoveReasons { symbol, direction: direction.map(direction_view), items }
    }
}

fn direction_view(direction: MoveDirection) -> api::MoveReasonDirection {
    match direction {
        MoveDirection::Up => api::MoveReasonDirection::Up,
        MoveDirection::Down => api::MoveReasonDirection::Down,
    }
}

fn detail_view(detail: &ReasonDetail) -> api::MoveReasonDetail {
    match detail {
        ReasonDetail::News(news) => api::MoveReasonDetail::News {
            reason: news.reason.clone(),
            press: news.press.clone(),
            article_time: news.article_time.clone(),
            title: news.article_title.clone(),
        },
        ReasonDetail::Theme(theme) => api::MoveReasonDetail::Theme {
            source: match theme.source {
                ThemeSource::Recommended => api::MoveReasonThemeSource::Recommended,
                ThemeSource::Kiwoom => api::MoveReasonThemeSource::Kiwoom,
            },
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

static LAST_READ: LazyLock<Mutex<Option<CachedDay>>> = LazyLock::new(|| Mutex::new(None));

fn day_reasons(shared_dir: &Path, date: KstDate) -> Result<Arc<DayReasons>, String> {
    let path = events_path(shared_dir, date);
    let Some(stamp) = read_path_stamp(&path)? else {
        return Ok(Arc::new(DayReasons::default()));
    };
    let mut cached = LAST_READ.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(day) = cached.as_ref()
        && day.path == path
        && day.stamp == stamp
    {
        return Ok(Arc::clone(&day.reasons));
    }
    let events = match read_events(&path) {
        Ok(events) => events,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Arc::new(DayReasons::default())),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let reasons = Arc::new(DayReasons::replay(&events));
    *cached = Some(CachedDay { path, stamp, reasons: Arc::clone(&reasons) });
    Ok(reasons)
}

async fn move_reason<H: CollectedHost>(State(st): State<Arc<H>>, AxumPath(code): AxumPath<String>) -> Result<Json<api::MoveReasons>, H::Failure> {
    st.answer(async {
        let stock = match Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
            Symbol::Stock(stock) => stock,
            Symbol::Index(_) => return Err(ApiFailure::bad_request("지수에는 등락 이유가 없습니다")),
        };
        let today = st.clock().now().kst_date();
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(DayReasons::default().view(stock));
        };
        let reasons = tokio::task::spawn_blocking(move || day_reasons(&shared_dir, today))
            .await
            .map_err(|e| internal_error("등락 이유를 읽는 작업이 중단되었습니다", e.to_string()))?
            .map_err(|e| internal_error("등락 이유 기록을 읽지 못했습니다", e))?;
        Ok(reasons.view(stock))
    })
    .await
    .map(Json)
}

fn internal_error(context: &str, detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(api::ApiErrorCode::Internal, context)
}
