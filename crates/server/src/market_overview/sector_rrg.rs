use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use domain::{Feed, IndexCode, KstDate};

use super::dto::{MarketOverviewPart, MarketOverviewRrgSeries, MarketOverviewScope, MarketOverviewSector};
use super::rrg::{MAX_SERIES_DAYS, classify_quadrant, rrg_trajectory_of, sort_series};
use super::sector_taxonomy::{is_tracked_sector, tracked_sector_codes};
use crate::api::Market;
use crate::history::{DataKind as HistoryDataKind, HistoryReader, SeriesRead};
use crate::shared_data::{Loaded, OverviewBody};

pub const MIN_SECTOR_DAYS: usize = 15;
const HISTORY_LOOKBACK_CALENDAR_DAYS: i64 = 120;
const RETAINED_BARS_PER_CODE: usize = 40;

#[derive(Debug, Clone, Default)]
pub struct SectorDailyCloses {
    pub by_code: HashMap<IndexCode, Vec<(KstDate, f64)>>,
}

impl SectorDailyCloses {
    pub fn is_empty(&self) -> bool {
        self.by_code.is_empty()
    }
}

pub fn build_sector_rrg_series(
    scope: MarketOverviewScope,
    sector_closes: &SectorDailyCloses,
    overview_board: Option<&Loaded<OverviewBody>>,
) -> Vec<MarketOverviewRrgSeries> {
    if sector_closes.is_empty() {
        return Vec::new();
    }
    let markets: &[Market] = match scope {
        MarketOverviewScope::All => &[Market::Kospi, Market::Kosdaq],
        MarketOverviewScope::Kospi => &[Market::Kospi],
        MarketOverviewScope::Kosdaq => &[Market::Kosdaq],
    };
    let board_day = overview_board.and_then(|loaded| KstDate::parse_yyyymmdd(&loaded.header.observation_date));
    let mut out = Vec::with_capacity(44);
    let mut aligned_dates = Vec::with_capacity(MAX_SERIES_DAYS);
    let mut aligned_sector = Vec::with_capacity(MAX_SERIES_DAYS);
    let mut aligned_bench = Vec::with_capacity(MAX_SERIES_DAYS);

    for &market in markets {
        let bench_code = match market {
            Market::Kospi => IndexCode::KOSPI,
            Market::Kosdaq => IndexCode::KOSDAQ,
        };
        let Some(bench_stored) = sector_closes.by_code.get(&bench_code) else {
            continue;
        };
        let mut bench_axis: Vec<(KstDate, f64)> = bench_stored
            .iter()
            .copied()
            .filter(|&(_, close)| close > 0.0 && close.is_finite())
            .collect();
        let Some(&(last_bench_day, _)) = bench_axis.last() else {
            continue;
        };

        let board_bench_level = overview_board
            .and_then(|loaded| loaded.body.market(market).index.as_ref())
            .and_then(|card| match &card.index {
                MarketOverviewPart::Ok { value } if value.level > 0.0 && value.level.is_finite() => Some(value.level),
                _ => None,
            });
        let board_is_fresh = board_day.is_some_and(|day| day >= last_bench_day);
        let overlay_day = match (board_day, board_bench_level) {
            (Some(today), Some(level)) if today > last_bench_day => {
                bench_axis.push((today, level));
                Some(today)
            }
            (Some(today), Some(level)) if today == last_bench_day => {
                if let Some(last) = bench_axis.last_mut() {
                    last.1 = level;
                }
                Some(today)
            }
            (Some(today), None) if today == last_bench_day => Some(today),
            _ => None,
        };
        if bench_axis.len() > MAX_SERIES_DAYS {
            let drop_count = bench_axis.len() - MAX_SERIES_DAYS;
            bench_axis.drain(..drop_count);
        }

        let board_sectors: HashMap<&str, &MarketOverviewSector> = overview_board
            .and_then(|loaded| loaded.body.market(market).sectors.as_ref())
            .and_then(|card| match &card.sectors {
                MarketOverviewPart::Ok { value } => Some(
                    value
                        .iter()
                        .filter(|sector| is_tracked_sector(market, &sector.code))
                        .map(|sector| (sector.code.as_str(), sector))
                        .collect(),
                ),
                _ => None,
            })
            .unwrap_or_default();

        for raw_code in tracked_sector_codes(market) {
            let Ok(index_code) = IndexCode::parse(raw_code) else {
                continue;
            };
            let stored = sector_closes.by_code.get(&index_code).map(Vec::as_slice).unwrap_or(&[]);
            let board_sector = board_sectors.get(raw_code).copied();
            let today_sector_level = overlay_day.and_then(|day| {
                board_sector
                    .filter(|sector| sector.level > 0.0 && sector.level.is_finite())
                    .map(|sector| (day, sector.level))
            });

            aligned_dates.clear();
            aligned_sector.clear();
            aligned_bench.clear();
            let mut pos = 0usize;
            for &(day, bench_close) in &bench_axis {
                let sector_close = if let Some((ov_day, ov_level)) = today_sector_level
                    && ov_day == day
                {
                    Some(ov_level)
                } else {
                    while pos < stored.len() && stored[pos].0 < day {
                        pos += 1;
                    }
                    if pos < stored.len() && stored[pos].0 == day {
                        let val = stored[pos].1;
                        (val > 0.0 && val.is_finite()).then_some(val)
                    } else {
                        None
                    }
                };
                if let Some(val) = sector_close {
                    aligned_dates.push(day);
                    aligned_sector.push(val);
                    aligned_bench.push(bench_close);
                }
            }

            if aligned_dates.len() < MIN_SECTOR_DAYS {
                continue;
            }
            let points = rrg_trajectory_of(&aligned_dates, &aligned_sector, &aligned_bench);
            let Some(last) = points.last() else {
                continue;
            };
            let change_rate = board_sector
                .filter(|_| board_is_fresh)
                .map(|sector| sector.change_rate)
                .filter(|rate| rate.is_finite())
                .unwrap_or_else(|| close_change_rate(&aligned_sector));
            let base_name = board_sector
                .map(|sector| sector.name.as_str())
                .unwrap_or_else(|| fallback_sector_name(raw_code));

            out.push(MarketOverviewRrgSeries {
                code: raw_code.to_owned(),
                name: scoped_sector_name(scope, market, base_name),
                quadrant: classify_quadrant(last.rs_ratio, last.rs_momentum),
                change_rate: if change_rate.is_finite() { change_rate } else { 0.0 },
                member_count: 0,
                points,
            });
        }
    }

    sort_series(&mut out);
    out
}

fn close_change_rate(series: &[f64]) -> f64 {
    if series.len() < 2 {
        return 0.0;
    }
    let prev = series[series.len() - 2];
    let curr = series[series.len() - 1];
    if prev > 0.0 && prev.is_finite() && curr.is_finite() {
        let rate = (curr - prev) / prev * 100.0;
        if rate.is_finite() { rate } else { 0.0 }
    } else {
        0.0
    }
}

fn scoped_sector_name(scope: MarketOverviewScope, market: Market, name: &str) -> String {
    if scope != MarketOverviewScope::All {
        return name.to_owned();
    }
    let prefix = match market {
        Market::Kospi => "코스피",
        Market::Kosdaq => "코스닥",
    };
    if name.starts_with(prefix) { name.to_owned() } else { format!("{prefix} {name}") }
}

fn fallback_sector_name(code: &str) -> &'static str {
    match code {
        "005" | "115" => "음식료/담배",
        "006" | "116" => "섬유/의류",
        "007" | "117" => "종이/목재",
        "008" | "119" => "화학",
        "009" | "120" => "제약",
        "010" | "121" => "비금속",
        "011" | "122" => "금속",
        "012" | "123" => "기계/장비",
        "013" | "124" => "전기/전자",
        "014" | "125" => "의료/정밀기기",
        "015" | "126" => "운송장비/부품",
        "016" | "108" => "유통",
        "017" => "전기/가스",
        "018" | "107" => "건설",
        "019" | "110" => "운송/창고",
        "020" | "128" => "통신",
        "021" | "111" => "금융",
        "024" => "증권",
        "025" => "보험",
        "026" | "103" => "일반서비스",
        "028" => "부동산",
        "029" | "129" => "IT 서비스",
        "030" | "141" => "오락/문화",
        "118" => "출판/매체복제",
        "127" => "기타제조",
        _ => "업종",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified_nanos: u128,
    identity: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DbStamp {
    path: PathBuf,
    main: FileStamp,
    wal: Option<FileStamp>,
}

#[cfg(unix)]
fn file_identity(meta: &std::fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::ino(meta)
}

#[cfg(not(unix))]
fn file_identity(_meta: &std::fs::Metadata) -> u64 {
    0
}

async fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some(FileStamp { len: meta.len(), modified_nanos, identity: file_identity(&meta) })
}

async fn db_stamp(path: &Path) -> Option<DbStamp> {
    let main = file_stamp(path).await?;
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal = file_stamp(Path::new(&wal_os)).await;
    Some(DbStamp { path: path.to_owned(), main, wal })
}

struct CachedSectorCloses {
    stamp: DbStamp,
    daily_seal: Option<KstDate>,
    closes: Arc<SectorDailyCloses>,
}

struct OpenReader {
    path: PathBuf,
    main_identity: u64,
    reader: HistoryReader,
}

pub(crate) struct SectorDailyCache {
    cached: Mutex<Option<CachedSectorCloses>>,
    reader: Mutex<Option<OpenReader>>,
    reload_lock: tokio::sync::Mutex<()>,
    warehouse_reads: AtomicU64,
    empty: Arc<SectorDailyCloses>,
}

impl Default for SectorDailyCache {
    fn default() -> Self {
        Self {
            cached: Mutex::new(None),
            reader: Mutex::new(None),
            reload_lock: tokio::sync::Mutex::new(()),
            warehouse_reads: AtomicU64::new(0),
            empty: Arc::new(SectorDailyCloses::default()),
        }
    }
}

fn history_db_path(shared_dir: &Path) -> PathBuf {
    shared_dir.join("history").join("history.db")
}

fn all_rrg_index_codes() -> Vec<IndexCode> {
    let mut codes = Vec::with_capacity(46);
    codes.push(IndexCode::KOSPI);
    codes.push(IndexCode::KOSDAQ);
    for raw in tracked_sector_codes(Market::Kospi).chain(tracked_sector_codes(Market::Kosdaq)) {
        if let Ok(code) = IndexCode::parse(raw) {
            codes.push(code);
        }
    }
    codes
}

impl SectorDailyCache {
    pub(crate) fn empty(&self) -> Arc<SectorDailyCloses> {
        Arc::clone(&self.empty)
    }

    pub(crate) fn warehouse_read_count(&self) -> u64 {
        self.warehouse_reads.load(Ordering::Relaxed)
    }

    fn fast_hit(&self, stamp: &DbStamp) -> Option<Arc<SectorDailyCloses>> {
        let guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
        let entry = guard.as_ref()?;
        if entry.stamp == *stamp {
            return Some(Arc::clone(&entry.closes));
        }
        None
    }

    async fn open_or_reuse_reader(&self, path: &Path, main_identity: u64) -> Option<HistoryReader> {
        if let Some(open) = self.reader.lock().expect("창고 리더 잠금").as_ref()
            && open.path == path
            && open.main_identity == main_identity
        {
            return Some(open.reader.clone());
        }
        let reader = match HistoryReader::open(path).await {
            Ok(Some(reader)) => reader,
            Ok(None) => return None,
            Err(error) => {
                tracing::warn!(path = %path.display(), ?error, "업종 RRG용 시세 창고를 열지 못했습니다");
                return None;
            }
        };
        *self.reader.lock().expect("창고 리더 잠금") = Some(OpenReader {
            path: path.to_owned(),
            main_identity,
            reader: reader.clone(),
        });
        Some(reader)
    }

    pub(crate) async fn load(&self, shared_dir: &Path) -> Arc<SectorDailyCloses> {
        let path = history_db_path(shared_dir);
        let Some(initial_stamp) = db_stamp(&path).await else {
            return self.empty();
        };
        if let Some(closes) = self.fast_hit(&initial_stamp) {
            return closes;
        }
        let _reload = self.reload_lock.lock().await;
        let Some(stamp) = db_stamp(&path).await else {
            return self.empty();
        };
        if let Some(closes) = self.fast_hit(&stamp) {
            return closes;
        }
        let Some(reader) = self.open_or_reuse_reader(&path, stamp.main.identity).await else {
            return self.empty();
        };
        let seals = match reader.seals().await {
            Ok(seals) => seals,
            Err(error) => {
                tracing::warn!(path = %path.display(), ?error, "업종 RRG용 시세 창고 봉인일을 읽지 못했습니다");
                let guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
                return guard
                    .as_ref()
                    .filter(|entry| entry.stamp.path == stamp.path)
                    .map(|entry| Arc::clone(&entry.closes))
                    .unwrap_or_else(|| self.empty());
            }
        };
        let daily_seal = seals.get(&HistoryDataKind::Daily).copied();
        {
            let mut guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
            if let Some(entry) = guard.as_mut()
                && entry.stamp.path == stamp.path
                && entry.stamp.main.identity == stamp.main.identity
                && entry.daily_seal == daily_seal
            {
                entry.stamp = stamp;
                return Arc::clone(&entry.closes);
            }
        }
        let Some(seal_day) = daily_seal else {
            let empty = self.empty();
            *self.cached.lock().expect("업종 일봉 캐시 잠금") = Some(CachedSectorCloses {
                stamp,
                daily_seal: None,
                closes: Arc::clone(&empty),
            });
            return empty;
        };

        self.warehouse_reads.fetch_add(1, Ordering::Relaxed);
        let from = seal_day.add_days(-HISTORY_LOOKBACK_CALENDAR_DAYS);
        let mut by_code = HashMap::with_capacity(46);
        for code in all_rrg_index_codes() {
            match reader.daily_bars(Feed::Index(code), from, seal_day).await {
                Ok(SeriesRead::History { rows, .. }) if !rows.is_empty() => {
                    let start = rows.len().saturating_sub(RETAINED_BARS_PER_CODE);
                    let series: Vec<(KstDate, f64)> = rows[start..]
                        .iter()
                        .map(|bar| (bar.day, bar.ohlcv.close().to_f64()))
                        .collect();
                    by_code.insert(code, series);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(code = code.as_str(), ?error, "업종 일봉을 창고에서 읽지 못했습니다");
                }
            }
        }
        let closes = Arc::new(SectorDailyCloses { by_code });
        *self.cached.lock().expect("업종 일봉 캐시 잠금") = Some(CachedSectorCloses {
            stamp,
            daily_seal: Some(seal_day),
            closes: Arc::clone(&closes),
        });
        closes
    }
}
