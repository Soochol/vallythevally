use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::KstDate;

use crate::api::{ApiErrorCode, KstDate as WireDate, MarketBrief, MarketBriefBoard, MarketBriefs};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};

const FOLDER: &str = "market-briefs";
const SLOTS: [&str; 3] = ["06", "16", "20"];

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/market-briefs", get(market_briefs::<H>))
}

async fn market_briefs<H: CollectedHost>(State(st): State<Arc<H>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketBriefs>, H::Failure> {
    st.answer(async {
        let wanted = query.get("date").map(|date| date.parse::<WireDate>()).transpose().map_err(ApiFailure::bad_request)?;
        let today = st.clock().now().kst_date();
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(MarketBriefs { date: None, previous: None, next: None, briefs: Vec::new() });
        };
        tokio::task::spawn_blocking(move || briefs_of_day(&shared_dir.join(FOLDER), wanted.map(|date| date.0), today))
            .await
            .map_err(|error| unreadable(error.to_string()))?
            .map_err(|error| unreadable(error.to_string()))
    })
    .await
    .map(Json)
}

fn briefs_of_day(folder: &Path, wanted: Option<KstDate>, today: KstDate) -> io::Result<MarketBriefs> {
    let days = written_days(folder, today)?;
    let date = wanted.or_else(|| days.keys().next_back().copied());
    let Some(day) = date else {
        return Ok(MarketBriefs { date: None, previous: None, next: None, briefs: Vec::new() });
    };
    let mut paths = days.get(&day).cloned().unwrap_or_default();
    paths.sort();
    Ok(MarketBriefs {
        date: Some(WireDate(day)),
        previous: days.range(..day).next_back().map(|(day, _)| WireDate(*day)),
        next: days.keys().copied().find(|other| *other > day).map(WireDate),
        briefs: paths.iter().map(|path| read_brief(path)).collect::<io::Result<_>>()?,
    })
}

fn written_days(folder: &Path, today: KstDate) -> io::Result<BTreeMap<KstDate, Vec<PathBuf>>> {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(error),
    };
    let mut days: BTreeMap<KstDate, Vec<PathBuf>> = BTreeMap::new();
    for entry in entries {
        let path = entry?.path();
        if let Some((day, _)) = day_and_slot(&path).filter(|(day, _)| *day <= today) {
            days.entry(day).or_default().push(path);
        }
    }
    Ok(days)
}

fn day_and_slot(path: &Path) -> Option<(KstDate, &str)> {
    let (day, slot) = path.file_name()?.to_str()?.strip_suffix(".json")?.split_once('-')?;
    SLOTS.contains(&slot).then_some((KstDate::parse_yyyymmdd(day)?, slot))
}

fn read_brief(path: &Path) -> io::Result<MarketBrief> {
    let broken = |detail: String| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {detail}", path.display()));
    let brief: MarketBrief = serde_json::from_slice(&std::fs::read(path)?).map_err(|error| broken(error.to_string()))?;
    if day_and_slot(path) != Some((brief.date.0, slot_of(&brief.board))) {
        return Err(broken("파일 이름과 안의 날짜나 시각이 다릅니다".to_owned()));
    }
    Ok(brief)
}

fn slot_of(board: &MarketBriefBoard) -> &'static str {
    match board {
        MarketBriefBoard::Morning(_) => SLOTS[0],
        MarketBriefBoard::ClosingBell(_) => SLOTS[1],
        MarketBriefBoard::Evening(_) => SLOTS[2],
    }
}

fn unreadable(detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "시황을 읽지 못했습니다");
    ApiFailure::new(ApiErrorCode::Internal, "시황을 읽지 못했습니다")
}
