use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use domain::{IndexCode, KstDate};

use super::db_stamp::{DbStamp, db_stamp};
use super::dto::{MarketOverviewPart, MarketOverviewRrgSeries, MarketOverviewScope, MarketOverviewSector};
use super::rrg::{MAX_SERIES_DAYS, classify_quadrant, rrg_trajectory_of, sort_series};
use crate::api::Market;
use crate::history::{HistoryReader, IndexDailyFingerprint, IndexDailyLoad};
use crate::sector_taxonomy::{is_tracked_sector, sector_name, tracked_sector_codes};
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
            let overlay_applied = today_sector_level.is_some_and(|(day, _)| aligned_dates.last().copied() == Some(day));
            let change_rate = board_sector
                .filter(|_| overlay_applied)
                .map(|sector| sector.change_rate)
                .filter(|rate| rate.is_finite())
                .unwrap_or_else(|| close_change_rate(&aligned_sector));
            let base_name = board_sector
                .map(|sector| sector.name.as_str())
                .unwrap_or_else(|| sector_name(market, raw_code).unwrap_or("업종"));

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

struct CachedSectorCloses {
    stamp: DbStamp,
    fingerprint: IndexDailyFingerprint,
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
        let previous_fingerprint = {
            let guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
            guard
                .as_ref()
                .filter(|entry| entry.stamp.path == stamp.path && entry.stamp.main.identity == stamp.main.identity)
                .map(|entry| entry.fingerprint.clone())
        };
        let codes = all_rrg_index_codes();
        let loaded = match reader
            .index_daily_closes_if_changed(
                &codes,
                HISTORY_LOOKBACK_CALENDAR_DAYS,
                previous_fingerprint.as_ref(),
            )
            .await
        {
            Ok(loaded) => loaded,
            Err(error) => {
                tracing::warn!(path = %path.display(), ?error, "업종 RRG용 시세 창고 일봉을 읽지 못했습니다");
                let guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
                return guard
                    .as_ref()
                    .filter(|entry| entry.stamp.path == stamp.path)
                    .map(|entry| Arc::clone(&entry.closes))
                    .unwrap_or_else(|| self.empty());
            }
        };
        match loaded {
            IndexDailyLoad::Unchanged => {
                let mut guard = self.cached.lock().expect("업종 일봉 캐시 잠금");
                if let Some(entry) = guard.as_mut() {
                    entry.stamp = stamp;
                    return Arc::clone(&entry.closes);
                }
                self.empty()
            }
            IndexDailyLoad::Loaded { fingerprint, by_code } => {
                let closes = if fingerprint.sealed_through.is_some() {
                    self.warehouse_reads.fetch_add(1, Ordering::Relaxed);
                    let converted = by_code
                        .into_iter()
                        .map(|(code, bars)| {
                            let start = bars.len().saturating_sub(RETAINED_BARS_PER_CODE);
                            let points = bars[start..]
                                .iter()
                                .map(|&(day, price)| (day, price.to_f64()))
                                .collect();
                            (code, points)
                        })
                        .collect();
                    Arc::new(SectorDailyCloses { by_code: converted })
                } else {
                    self.empty()
                };
                *self.cached.lock().expect("업종 일봉 캐시 잠금") = Some(CachedSectorCloses {
                    stamp,
                    fingerprint,
                    closes: Arc::clone(&closes),
                });
                closes
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{Broker, Market};
    use crate::market_overview::dto::{MarketOverviewContext, MarketOverviewPhase, MarketOverviewSectorsCard};
    use crate::shared_data::{DataKind as SharedDataKind, Header, MarketCards};

    fn sample_days(count: usize) -> Vec<KstDate> {
        let mut out = Vec::with_capacity(count);
        let mut cursor = KstDate::new(2026, 10, 1).unwrap();
        while out.len() < count {
            if !matches!(cursor.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
                out.push(cursor);
            }
            cursor = cursor.add_days(1);
        }
        out
    }

    #[test]
    fn missing_board_index_level_does_not_mix_today_change_rate_into_prior_day_trajectory() {
        let days = sample_days(21);
        let stored_days = &days[..20];
        let today = days[20];
        let mut by_code = HashMap::new();
        by_code.insert(
            IndexCode::KOSPI,
            stored_days.iter().enumerate().map(|(i, &d)| (d, 2500.0 + i as f64)).collect(),
        );
        by_code.insert(
            IndexCode::parse("013").unwrap(),
            stored_days.iter().enumerate().map(|(i, &d)| (d, 1000.0 + i as f64 * 10.0)).collect(),
        );
        let closes = SectorDailyCloses { by_code };
        let board = Loaded {
            header: Header::new(SharedDataKind::MarketOverview, today, 1_794_186_000, 1_794_186_000, Vec::new()),
            body: OverviewBody {
                kospi: MarketCards {
                    index: None,
                    sectors: Some(MarketOverviewSectorsCard {
                        context: MarketOverviewContext {
                            market: Market::Kospi,
                            phase: MarketOverviewPhase::Regular,
                            received_at: None,
                            source: Broker::Kiwoom,
                        },
                        sectors: MarketOverviewPart::Ok {
                            value: vec![MarketOverviewSector {
                                code: "013".to_owned(),
                                name: "전기/전자".to_owned(),
                                level: 1300.0,
                                change_rate: 9.99,
                                trade_value_eok: 500.0,
                                part_of: None,
                            }],
                        },
                        flows: MarketOverviewPart::Ok { value: Vec::new() },
                    }),
                    ..MarketCards::default()
                },
                kosdaq: MarketCards::default(),
            },
        };

        let result = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, Some(&board));
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].points.last().unwrap().date.0, stored_days[19]);
        let expected_prior_rate = (1190.0 - 1180.0) / 1180.0 * 100.0;
        assert!(
            (result[0].change_rate - expected_prior_rate).abs() < 1e-6,
            "got {} expected {expected_prior_rate}",
            result[0].change_rate
        );
    }

    #[test]
    fn same_day_board_with_invalid_sector_level_or_missing_index_does_not_mix_board_change_rate() {
        use crate::market_overview::dto::{MarketOverviewBreadth, MarketOverviewIndex, MarketOverviewIndexCard};

        let days = sample_days(20);
        let last_day = days[19];
        let mut by_code = HashMap::new();
        by_code.insert(
            IndexCode::KOSPI,
            days.iter().enumerate().map(|(i, &d)| (d, 2500.0 + i as f64)).collect(),
        );
        by_code.insert(
            IndexCode::parse("013").unwrap(),
            days.iter().enumerate().map(|(i, &d)| (d, 1000.0 + i as f64 * 10.0)).collect(),
        );
        let closes = SectorDailyCloses { by_code };
        let expected_stored_rate = (1190.0 - 1180.0) / 1180.0 * 100.0;

        let make_board = |index: Option<MarketOverviewIndexCard>, sector_level: f64| Loaded {
            header: Header::new(SharedDataKind::MarketOverview, last_day, 1_794_186_000, 1_794_186_000, Vec::new()),
            body: OverviewBody {
                kospi: MarketCards {
                    index,
                    sectors: Some(MarketOverviewSectorsCard {
                        context: MarketOverviewContext {
                            market: Market::Kospi,
                            phase: MarketOverviewPhase::Regular,
                            received_at: None,
                            source: Broker::Kiwoom,
                        },
                        sectors: MarketOverviewPart::Ok {
                            value: vec![MarketOverviewSector {
                                code: "013".to_owned(),
                                name: "전기/전자".to_owned(),
                                level: sector_level,
                                change_rate: 9.99,
                                trade_value_eok: 500.0,
                                part_of: None,
                            }],
                        },
                        flows: MarketOverviewPart::Ok { value: Vec::new() },
                    }),
                    ..MarketCards::default()
                },
                kosdaq: MarketCards::default(),
            },
        };

        let valid_index = MarketOverviewIndexCard {
            context: MarketOverviewContext {
                market: Market::Kospi,
                phase: MarketOverviewPhase::Regular,
                received_at: None,
                source: Broker::Kiwoom,
            },
            index: MarketOverviewPart::Ok {
                value: MarketOverviewIndex {
                    code: "001".to_owned(),
                    name: "코스피".to_owned(),
                    level: 2520.0,
                    change_rate: 0.5,
                    breadth: MarketOverviewBreadth {
                        rising: Some(100),
                        flat: Some(10),
                        falling: Some(90),
                        upper_limit: Some(0),
                        lower_limit: Some(0),
                    },
                    trade_value_eok: 1000.0,
                    volatility: None,
                    basis: None,
                },
            },
            investors: None,
        };

        for bad_level in [0.0, -50.0, f64::NAN] {
            let board = make_board(Some(valid_index.clone()), bad_level);
            let result = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, Some(&board));
            assert_eq!(result.len(), 1);
            assert!(
                (result[0].change_rate - expected_stored_rate).abs() < 1e-6,
                "invalid sector level {bad_level} leaked board change_rate: {}",
                result[0].change_rate
            );
        }

        let missing_index_board = make_board(None, 1300.0);
        let result = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, Some(&missing_index_board));
        assert_eq!(result.len(), 1);
        assert!(
            (result[0].change_rate - expected_stored_rate).abs() < 1e-6,
            "missing index card on same day leaked board change_rate: {}",
            result[0].change_rate
        );
    }
}
