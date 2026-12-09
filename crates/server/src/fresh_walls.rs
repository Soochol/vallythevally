use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{FRESH_WALL_DEFAULT_WINDOW_MS, FreshWall, FreshWallChange, FreshWallConfig, FreshWallTracker, KstDate, KstTime, MicroSide, StockCode, Symbol};

use crate::api;
use crate::clock::kst;
use crate::collected::Collected;
use crate::collected_store::{CollectedStore, DayIndexState, FileStamp, StampLru, all_files_exist, bucket_file_name, file_exists, read_stamp};
use crate::collected_host::CollectedHost;
use crate::hoga_archive::{ArchiveDayLookup, SNAPSHOTS_FILE, query::{StoredDayStream, read_stored_books_and_trades}};
use crate::http::{ApiFailure, AppState};
use crate::micro_events::{StoredBook, StoredTrade, crossed_gap, normalize_gaps, query_books, query_trades};
use crate::shared_data::{CollectorPaths, FlowRow};

pub const FRESH_WALL_TYPE_CODE: &str = "FW";
pub const FRESH_WALL_FIDS: [u32; 11] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
pub const MIN_WINDOW_MINUTES: i64 = 1;
pub const MAX_WINDOW_MINUTES: i64 = 120;
const MINUTE_MS: i64 = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreshWallPoint {
    pub recv_ms: i64,
    pub qty: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FreshWallSpan {
    pub wall: FreshWall,
    pub ended_ms: Option<i64>,
    pub points: Vec<FreshWallPoint>,
}

impl From<FreshWallSpan> for api::FreshWallSpan {
    fn from(span: FreshWallSpan) -> Self {
        Self {
            wall: span.wall.into(),
            ended_ms: span.ended_ms,
            points: span.points.into_iter().map(|point| api::FreshWallPoint { recv_ms: point.recv_ms, qty: point.qty }).collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreshWallRow {
    pub recv_ms: i64,
    pub change: FreshWallChange,
}

pub fn change_to_flow_row(recv_ms: i64, change: FreshWallChange) -> FlowRow {
    let (kind, recv_ms, wall) = match change {
        FreshWallChange::Appeared(wall) => ("A", recv_ms, wall),
        FreshWallChange::Changed(wall) => ("C", recv_ms, wall),
        FreshWallChange::Ended { wall, ended_ms } => ("E", ended_ms, wall),
    };
    let side = match wall.side {
        MicroSide::Ask => "A",
        MicroSide::Bid => "B",
    };
    FlowRow {
        recv_ms,
        values: [
            kind.to_owned(),
            side.to_owned(),
            wall.id.to_string(),
            wall.low_won.to_string(),
            wall.high_won.to_string(),
            wall.born_ms.to_string(),
            wall.added_from_ms.to_string(),
            wall.added_to_ms.to_string(),
            wall.qty.to_string(),
            wall.peak_qty.to_string(),
            wall.level_median_qty.to_string(),
        ]
        .into_iter()
        .map(Some)
        .collect(),
    }
}

pub fn change_from_fields(recv_ms: i64, field: impl Fn(u32) -> Option<String>) -> Option<FreshWallRow> {
    let text = |fid: u32| field(fid).map(|raw| raw.trim().to_owned());
    let number = |fid: u32| text(fid)?.parse::<i64>().ok();
    let unsigned = |fid: u32| text(fid)?.parse::<u64>().ok();
    let side = match text(2)?.as_str() {
        "A" => MicroSide::Ask,
        "B" => MicroSide::Bid,
        _ => return None,
    };
    let wall = FreshWall {
        id: u32::try_from(unsigned(3)?).ok()?,
        side,
        low_won: unsigned(4)?,
        high_won: unsigned(5)?,
        born_ms: number(6)?,
        added_from_ms: number(7)?,
        added_to_ms: number(8)?,
        qty: unsigned(9)?,
        peak_qty: unsigned(10)?,
        level_median_qty: unsigned(11)?,
    };
    let change = match text(1)?.as_str() {
        "A" => FreshWallChange::Appeared(wall),
        "C" => FreshWallChange::Changed(wall),
        "E" => FreshWallChange::Ended { wall, ended_ms: recv_ms },
        _ => return None,
    };
    Some(FreshWallRow { recv_ms, change })
}

pub fn store_day_spans(
    store: &CollectedStore,
    day_dir: &Path,
    date: KstDate,
    stock_code: &str,
    buckets: u64,
    gaps_ms: &[(i64, i64)],
    config: FreshWallConfig,
) -> Result<Vec<FreshWallSpan>, String> {
    let symbol = format!("{stock_code}_AL");
    let bucket_file = bucket_file_name(&symbol, buckets);
    let book_path = day_dir.join("0D").join(&bucket_file);
    let trade_path = day_dir.join("0B").join(&bucket_file);
    let [has_books, has_trades] = all_files_exist([&book_path, &trade_path])?;
    if !has_books {
        return Ok(Vec::new());
    }
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    let day_end_ms = day_start_ms + 86_400_000;
    let (books, trades) = store.read(|conn| {
        let books = query_books(conn, &book_path, &symbol, day_start_ms, day_end_ms)?;
        let trades = if has_trades {
            query_trades(conn, &trade_path, &symbol, day_start_ms, day_end_ms)?
        } else {
            Vec::new()
        };
        Ok::<_, String>((books, trades))
    })?;
    Ok(replay(&books, &trades, gaps_ms, config))
}

pub fn spans_from_rows(rows: &[FreshWallRow]) -> Vec<FreshWallSpan> {
    let mut spans = SpanBook::default();
    for row in rows {
        spans.apply(row.recv_ms, [row.change]);
    }
    spans.spans
}

fn replay(books: &[StoredBook], trades: &[StoredTrade], gaps_ms: &[(i64, i64)], config: FreshWallConfig) -> Vec<FreshWallSpan> {
    let gaps = normalize_gaps(gaps_ms);
    let mut gap_idx = 0usize;
    let mut prev_ms: Option<i64> = None;
    let mut tracker = FreshWallTracker::new(config);
    let mut spans = SpanBook::default();
    let mut trade_idx = 0usize;
    for book in books {
        while trade_idx < trades.len() && trades[trade_idx].recv_ms <= book.recv_ms {
            let trade = &trades[trade_idx];
            if crossed_gap(&gaps, &mut gap_idx, prev_ms, trade.recv_ms) {
                spans.apply(trade.recv_ms, tracker.reset(trade.recv_ms));
            }
            tracker.on_trade(trade.recv_ms, trade.price_won, trade.signed_qty);
            prev_ms = Some(trade.recv_ms);
            trade_idx += 1;
        }
        if crossed_gap(&gaps, &mut gap_idx, prev_ms, book.recv_ms) {
            spans.apply(book.recv_ms, tracker.reset(book.recv_ms));
        }
        spans.apply(book.recv_ms, tracker.on_book(book.recv_ms, &book.asks, &book.bids));
        prev_ms = Some(book.recv_ms);
    }
    spans.spans
}

#[derive(Default)]
struct SpanBook {
    spans: Vec<FreshWallSpan>,
    index: HashMap<u32, usize>,
}

impl SpanBook {
    fn apply(&mut self, recv_ms: i64, changes: impl IntoIterator<Item = FreshWallChange>) {
        for change in changes {
            match change {
                FreshWallChange::Appeared(wall) => {
                    self.index.insert(wall.id, self.spans.len());
                    self.spans.push(FreshWallSpan { wall, ended_ms: None, points: vec![FreshWallPoint { recv_ms, qty: wall.qty }] });
                }
                FreshWallChange::Changed(wall) => self.update(wall, recv_ms, None),
                FreshWallChange::Ended { wall, ended_ms } => self.update(wall, ended_ms, Some(ended_ms)),
            }
        }
    }

    fn update(&mut self, wall: FreshWall, recv_ms: i64, ended_ms: Option<i64>) {
        let Some(&at) = self.index.get(&wall.id) else {
            return;
        };
        let span = &mut self.spans[at];
        span.wall = wall;
        span.ended_ms = ended_ms;
        span.points.push(FreshWallPoint { recv_ms, qty: wall.qty });
    }
}

type SpanCache = StampLru<Arc<Vec<FreshWallSpan>>>;
type ArchiveStreamCache = StampLru<Arc<StoredDayStream>>;
const ARCHIVE_STREAM_CACHE_CAPACITY: usize = 8;

pub struct FreshWallService {
    store: Arc<CollectedStore>,
    cache: Mutex<SpanCache>,
    archive_streams: Mutex<ArchiveStreamCache>,
    archive_parquet_reads: AtomicUsize,
}

pub struct FreshWallDay {
    pub source: api::BrokerDaySource,
    pub window_ms: i64,
    pub spans: Vec<FreshWallSpan>,
}

enum CacheLookup {
    Hit(Arc<Vec<FreshWallSpan>>),
    Miss,
    NotCollected,
}

enum ArchiveCacheLookup {
    Hit(Arc<Vec<FreshWallSpan>>),
    StreamHit { stream: Arc<StoredDayStream>, stamp: FileStamp },
    Miss { hogaplay_dir: PathBuf, stamp: FileStamp },
    NotCollected,
}

impl FreshWallService {
    pub fn new(store: Arc<CollectedStore>) -> Arc<Self> {
        Arc::new(Self {
            store,
            cache: Mutex::new(StampLru::new()),
            archive_streams: Mutex::new(StampLru::with_capacity(ARCHIVE_STREAM_CACHE_CAPACITY)),
            archive_parquet_reads: AtomicUsize::new(0),
        })
    }

    pub fn archive_parquet_reads(&self) -> usize {
        self.archive_parquet_reads.load(Ordering::Relaxed)
    }

    pub async fn day_walls(
        self: &Arc<Self>,
        collected: &Arc<Collected>,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        window_ms: i64,
        now: KstTime,
    ) -> Result<FreshWallDay, String> {
        let date_str = format_yyyymmdd(date);
        if let Some(dir) = paths.hoga_dir().map(Path::to_path_buf) {
            let cache_key = (stock.as_str().to_owned(), format!("store:{date_str}:{window_ms}"));
            let cached = {
                let service = Arc::clone(self);
                let dir_check = dir.clone();
                let date_check = date_str.clone();
                let key_check = cache_key.clone();
                tokio::task::spawn_blocking(move || service.lookup(&dir_check, &date_check, &key_check))
                    .await
                    .map_err(|e| format!("호가 벽 캐시 확인 작업이 멈췄습니다: {e}"))??
            };
            let found = match cached {
                CacheLookup::Hit(spans) => Some(spans),
                CacheLookup::Miss => {
                    let permit = self.store.acquire_permit().await.map_err(|e| format!("호가 벽 조회 허가를 얻지 못했습니다: {e}"))?;
                    let service = Arc::clone(self);
                    let date_owned = date_str.clone();
                    let stock_str = stock.as_str().to_owned();
                    tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        service.compute(&dir, date, &date_owned, &stock_str, window_ms, &cache_key)
                    })
                    .await
                    .map_err(|e| format!("호가 벽 계산 작업이 멈췄습니다: {e}"))??
                }
                CacheLookup::NotCollected => None,
            };
            if let Some(spans) = found {
                return Ok(FreshWallDay { source: api::BrokerDaySource::Store, window_ms, spans: (*spans).clone() });
            }
        }
        if let Some(archive_dir) = paths.archive_dir().map(Path::to_path_buf) {
            let stream_key = (stock.as_str().to_owned(), date_str.clone());
            let cache_key = (stock.as_str().to_owned(), format!("archive:{date_str}:{window_ms}"));
            let cached = {
                let service = Arc::clone(self);
                let dir_check = archive_dir.clone();
                let date_check = date_str.clone();
                let stock_str = stock.as_str().to_owned();
                let stream_key_check = stream_key.clone();
                let key_check = cache_key.clone();
                tokio::task::spawn_blocking(move || service.lookup_archive(&dir_check, &date_check, &stock_str, &stream_key_check, &key_check))
                    .await
                    .map_err(|e| format!("아카이브 호가 벽 캐시 확인 작업이 멈췄습니다: {e}"))??
            };
            let found = match cached {
                ArchiveCacheLookup::Hit(spans) => Some(spans),
                ArchiveCacheLookup::StreamHit { stream, stamp } => {
                    let service = Arc::clone(self);
                    tokio::task::spawn_blocking(move || service.replay_cached_archive(stream, stamp, window_ms, &cache_key))
                        .await
                        .map_err(|e| format!("아카이브 호가 벽 재계산 작업이 멈췄습니다: {e}"))?
                }
                ArchiveCacheLookup::Miss { hogaplay_dir, stamp } => {
                    let permit = self.store.acquire_permit().await.map_err(|e| format!("아카이브 호가 벽 조회 허가를 얻지 못했습니다: {e}"))?;
                    let service = Arc::clone(self);
                    let load_stamp = stamp.clone();
                    let stream = tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        service.load_archive_stream(&hogaplay_dir, load_stamp, date, &stream_key)
                    })
                    .await
                    .map_err(|e| format!("아카이브 호가 벽 읽기 작업이 멈췄습니다: {e}"))??;
                    match stream {
                        Some(stream) => {
                            let service = Arc::clone(self);
                            tokio::task::spawn_blocking(move || service.replay_cached_archive(stream, stamp, window_ms, &cache_key))
                                .await
                                .map_err(|e| format!("아카이브 호가 벽 계산 작업이 멈췄습니다: {e}"))?
                        }
                        None => None,
                    }
                }
                ArchiveCacheLookup::NotCollected => None,
            };
            if let Some(spans) = found {
                return Ok(FreshWallDay { source: api::BrokerDaySource::Store, window_ms, spans: (*spans).clone() });
            }
        }
        if date <= now.kst_date() {
            let slice = collected.fresh_wall_day(paths, stock, date, &date_str, None, now).await?;
            if slice.source != api::BrokerDaySource::None {
                return Ok(FreshWallDay { source: slice.source, window_ms: FRESH_WALL_DEFAULT_WINDOW_MS, spans: spans_from_rows(&slice.snapshots) });
            }
        }
        Ok(FreshWallDay { source: api::BrokerDaySource::None, window_ms, spans: Vec::new() })
    }

    fn lookup_archive(
        &self,
        archive_dir: &Path,
        date_str: &str,
        stock_str: &str,
        stream_key: &(String, String),
        cache_key: &(String, String),
    ) -> Result<ArchiveCacheLookup, String> {
        let ArchiveDayLookup::Found { hogaplay_dir, stamp } = self.store.archive().lookup_day(archive_dir, date_str, stock_str)? else {
            return Ok(ArchiveCacheLookup::NotCollected);
        };
        if let Some(spans) = self.cache.lock().expect("fresh walls cache").get(cache_key, &stamp) {
            return Ok(ArchiveCacheLookup::Hit(spans));
        }
        if let Some(stream) = self.archive_streams.lock().expect("fresh walls archive stream cache").get(stream_key, &stamp) {
            return Ok(ArchiveCacheLookup::StreamHit { stream, stamp });
        }
        if !file_exists(&hogaplay_dir.join(SNAPSHOTS_FILE))? {
            return Ok(ArchiveCacheLookup::NotCollected);
        }
        Ok(ArchiveCacheLookup::Miss { hogaplay_dir, stamp })
    }

    fn load_archive_stream(
        &self,
        hogaplay_dir: &Path,
        stamp: FileStamp,
        date: KstDate,
        stream_key: &(String, String),
    ) -> Result<Option<Arc<StoredDayStream>>, String> {
        if let Some(stream) = self.archive_streams.lock().expect("fresh walls archive stream cache").get(stream_key, &stamp) {
            return Ok(Some(stream));
        }
        let Some(stream) = read_stored_books_and_trades(&self.store, hogaplay_dir, date)? else {
            return Ok(None);
        };
        self.archive_parquet_reads.fetch_add(1, Ordering::Relaxed);
        let shared = Arc::new(stream);
        self.archive_streams
            .lock()
            .expect("fresh walls archive stream cache")
            .insert(stream_key.clone(), stamp, Arc::clone(&shared));
        Ok(Some(shared))
    }

    fn replay_cached_archive(
        &self,
        stream: Arc<StoredDayStream>,
        stamp: FileStamp,
        window_ms: i64,
        cache_key: &(String, String),
    ) -> Option<Arc<Vec<FreshWallSpan>>> {
        if let Some(spans) = self.cache.lock().expect("fresh walls cache").get(cache_key, &stamp) {
            return Some(spans);
        }
        let config = FreshWallConfig::default().with_window_ms(window_ms);
        let spans = Arc::new(replay(&stream.books, &stream.trades, &[], config));
        self.cache.lock().expect("fresh walls cache").insert(cache_key.clone(), stamp, Arc::clone(&spans));
        Some(spans)
    }

    fn lookup(&self, dir: &Path, date_str: &str, cache_key: &(String, String)) -> Result<CacheLookup, String> {
        let Some(stamp) = read_stamp(dir, date_str)? else {
            return Ok(CacheLookup::NotCollected);
        };
        if let Some(spans) = self.cache.lock().expect("fresh walls cache").get(cache_key, &stamp) {
            return Ok(CacheLookup::Hit(spans));
        }
        match self.store.load_day_index(dir, date_str) {
            Ok((_, DayIndexState::Ready(index))) if index.stocks.contains_key(&cache_key.0) => Ok(CacheLookup::Miss),
            Ok(_) => Ok(CacheLookup::NotCollected),
            Err(reason) => {
                tracing::warn!(date = %date_str, reason = %reason, "complete.json을 읽지 못해 호가 벽 저장소 조회를 건너뜁니다");
                Ok(CacheLookup::NotCollected)
            }
        }
    }

    fn compute(
        &self,
        dir: &Path,
        date: KstDate,
        date_str: &str,
        stock_str: &str,
        window_ms: i64,
        cache_key: &(String, String),
    ) -> Result<Option<Arc<Vec<FreshWallSpan>>>, String> {
        let (Some(stamp), DayIndexState::Ready(index)) = (match self.store.load_day_index(dir, date_str) {
            Ok(loaded) => loaded,
            Err(reason) => {
                tracing::warn!(date = %date_str, reason = %reason, "complete.json을 읽지 못해 호가 벽 저장소 조회를 건너뜁니다");
                return Ok(None);
            }
        }) else {
            return Ok(None);
        };
        if let Some(spans) = self.cache.lock().expect("fresh walls cache").get(cache_key, &stamp) {
            return Ok(Some(spans));
        }
        let Some(coverage) = index.stocks.get(stock_str) else {
            return Ok(None);
        };
        let day_dir = crate::collected_store::warm::day_dir(dir, date_str);
        let config = FreshWallConfig::default().with_window_ms(window_ms);
        let spans = Arc::new(store_day_spans(&self.store, &day_dir, date, stock_str, index.buckets, &coverage.gaps, config)?);
        self.cache.lock().expect("fresh walls cache").insert(cache_key.clone(), stamp, Arc::clone(&spans));
        Ok(Some(spans))
    }
}

fn format_yyyymmdd(date: KstDate) -> String {
    format!("{:04}{:02}{:02}", date.year(), date.month(), date.day())
}

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/fresh-walls", get(symbol_fresh_walls::<H>))
}

fn parse_window_ms(raw: Option<&str>) -> Result<i64, ApiFailure> {
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Ok(FRESH_WALL_DEFAULT_WINDOW_MS);
    };
    match raw.parse::<i64>() {
        Ok(minutes) if (MIN_WINDOW_MINUTES..=MAX_WINDOW_MINUTES).contains(&minutes) => Ok(minutes * MINUTE_MS),
        _ => Err(ApiFailure::bad_request(format!("window는 {MIN_WINDOW_MINUTES}~{MAX_WINDOW_MINUTES} 사이의 분입니다: {raw}"))),
    }
}

async fn symbol_fresh_walls<H: CollectedHost>(State(st): State<Arc<H>>, AxumPath(code): AxumPath<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::FreshWallsPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let stock = match Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
            Symbol::Stock(stock) => stock,
            Symbol::Index(_) => return Err(ApiFailure::bad_request("지수에는 호가 벽 자료가 없습니다")),
        };
        let window_ms = parse_window_ms(q.get("window").map(String::as_str))?;
        let now = st.clock().now();
        let (date, date_str) = match q.get("date").map(String::as_str).filter(|s| !s.is_empty()) {
            Some(raw) => {
                let parsed = KstDate::parse_yyyymmdd(raw).ok_or_else(|| ApiFailure::bad_request(format!("date는 YYYYMMDD 형식입니다: {raw}")))?;
                (parsed, raw.to_owned())
            }
            None => {
                let today = now.kst_date();
                (today, format_yyyymmdd(today))
            }
        };
        let day = st.services()
            .fresh_walls
            .day_walls(st.services().collected, st.collector_paths(), stock, date, window_ms, now)
            .await
            .map_err(|detail| {
                tracing::error!(reason = %detail, "호가 벽 자료를 읽지 못했습니다");
                ApiFailure::new(api::ApiErrorCode::Internal, "호가 벽 자료를 읽지 못했습니다")
            })?;
        Ok(Json(api::FreshWallsPage {
            symbol: api::SymbolCode(Symbol::Stock(stock).as_wire()),
            date: date_str,
            source: day.source,
            window_ms: day.window_ms,
            walls: day.spans.into_iter().map(Into::into).collect(),
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collected_store::remote::tests::Cache;

    fn wall(id: u32, qty: u64) -> FreshWall {
        FreshWall {
            id,
            side: MicroSide::Bid,
            low_won: 18_300,
            high_won: 18_320,
            born_ms: 1_000,
            added_from_ms: 400,
            added_to_ms: 900,
            qty,
            peak_qty: 7_000,
            level_median_qty: 500,
        }
    }

    fn round_trip(recv_ms: i64, change: FreshWallChange) -> Option<FreshWallRow> {
        let row = change_to_flow_row(recv_ms, change);
        change_from_fields(row.recv_ms, |fid| {
            let index = FRESH_WALL_FIDS.iter().position(|&candidate| candidate == fid)?;
            row.values.get(index).cloned().flatten()
        })
    }

    #[test]
    fn a_cached_day_asks_for_its_book_and_trade_files_together() {
        let cache = Cache::answering_only_a_book_and_trade_pair();
        let date = KstDate::parse_yyyymmdd("20261116").unwrap();

        let _ = store_day_spans(&CollectedStore::new(), &cache.day(), date, "005930", 64, &[], FreshWallConfig::default());

        cache.assert_book_and_trade_were_fetched();
    }

    #[test]
    fn flow_rows_round_trip_every_change_kind() {
        let appeared = FreshWallChange::Appeared(wall(7, 7_000));
        assert_eq!(round_trip(1_000, appeared), Some(FreshWallRow { recv_ms: 1_000, change: appeared }));
        let changed = FreshWallChange::Changed(wall(7, 5_000));
        assert_eq!(round_trip(2_000, changed), Some(FreshWallRow { recv_ms: 2_000, change: changed }));
        let ended = FreshWallChange::Ended { wall: wall(7, 0), ended_ms: 3_000 };
        assert_eq!(round_trip(9_999, ended), Some(FreshWallRow { recv_ms: 3_000, change: ended }));
    }

    #[test]
    fn unknown_kind_or_side_is_not_a_row() {
        assert_eq!(change_from_fields(1, |fid| Some(if fid == 1 { "X".to_owned() } else { "1".to_owned() })), None);
        assert_eq!(change_from_fields(1, |fid| Some(if fid == 2 { "Z".to_owned() } else { "A".to_owned() })), None);
    }

    #[test]
    fn rows_fold_into_spans_with_points_and_end() {
        let rows = [
            FreshWallRow { recv_ms: 1_000, change: FreshWallChange::Appeared(wall(3, 7_000)) },
            FreshWallRow { recv_ms: 2_000, change: FreshWallChange::Changed(wall(3, 5_000)) },
            FreshWallRow { recv_ms: 2_500, change: FreshWallChange::Changed(wall(9, 1)) },
            FreshWallRow { recv_ms: 3_000, change: FreshWallChange::Ended { wall: wall(3, 0), ended_ms: 3_000 } },
        ];
        let spans = spans_from_rows(&rows);
        assert_eq!(spans.len(), 1);
        assert_eq!(spans[0].ended_ms, Some(3_000));
        assert_eq!(spans[0].wall.qty, 0);
        assert_eq!(
            spans[0].points,
            vec![FreshWallPoint { recv_ms: 1_000, qty: 7_000 }, FreshWallPoint { recv_ms: 2_000, qty: 5_000 }, FreshWallPoint { recv_ms: 3_000, qty: 0 }]
        );
    }

    #[test]
    fn window_query_is_minutes_within_bounds() {
        assert_eq!(parse_window_ms(None).ok(), Some(FRESH_WALL_DEFAULT_WINDOW_MS));
        assert_eq!(parse_window_ms(Some("")).ok(), Some(FRESH_WALL_DEFAULT_WINDOW_MS));
        assert_eq!(parse_window_ms(Some("5")).ok(), Some(300_000));
        assert_eq!(parse_window_ms(Some("120")).ok(), Some(7_200_000));
        assert!(parse_window_ms(Some("0")).is_err());
        assert!(parse_window_ms(Some("121")).is_err());
        assert!(parse_window_ms(Some("abc")).is_err());
    }

    #[tokio::test]
    async fn archive_window_recalculation_does_not_block_on_store_permits() {
        let tmp = tempfile::tempdir().unwrap();
        let archive = tmp.path().join("archive");
        let hp = archive.join("20261125").join("005930").join("hogaplay");
        std::fs::create_dir_all(&hp).unwrap();
        let conn = duckdb::Connection::open_in_memory().unwrap();
        let mut cols = vec!["93000000::BIGINT AS ts_ms".to_owned(), "1::INTEGER AS seq".to_owned()];
        for level in 1..=10 {
            cols.push(format!("{}::INTEGER AS ask_p{level}", 18_340 + 10 * (level - 1)));
            cols.push(format!("500::BIGINT AS ask_q{level}"));
            cols.push(format!("{}::INTEGER AS bid_p{level}", 18_330 - 10 * (level - 1)));
            cols.push(format!("500::BIGINT AS bid_q{level}"));
        }
        cols.push("5000::BIGINT AS tot_ask".to_owned());
        cols.push("5000::BIGINT AS tot_bid".to_owned());
        conn.execute_batch(&format!(
            "SET threads = 1; COPY (SELECT {}) TO '{}' (FORMAT parquet)",
            cols.join(", "),
            hp.join("snapshots.parquet").display()
        ))
        .unwrap();

        let store = CollectedStore::new();
        let collected = Collected::new(Arc::clone(&store));
        let service = FreshWallService::new(Arc::clone(&store));
        let paths = CollectorPaths::archive_only(archive);
        let stock = StockCode::parse("005930").unwrap();
        let date = KstDate::parse_yyyymmdd("20261125").unwrap();
        let now = kst(KstDate::parse_yyyymmdd("20261201").unwrap(), 10, 0, 0);

        let first = service.day_walls(&collected, paths.clone(), stock, date, 600_000, now).await.unwrap();
        assert_eq!(first.source, api::BrokerDaySource::Store);
        assert_eq!(service.archive_parquet_reads(), 1);

        let permit_a = store.acquire_permit().await.unwrap();
        let permit_b = store.acquire_permit().await.unwrap();
        let second = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            service.day_walls(&collected, paths, stock, date, 60_000, now),
        )
        .await
        .expect("window change must not wait for store permits")
        .unwrap();
        assert_eq!(second.window_ms, 60_000);
        assert_eq!(service.archive_parquet_reads(), 1);
        drop((permit_a, permit_b));
    }
}
