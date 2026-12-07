use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, Price, StockCode, Symbol, SymbolKind, Venue};
use futures::future::join_all;

use super::dto::*;
use super::session::{board_matches_day, observation_day, phase_at, regular_open_at};
use super::snapshot_store::{PersistParams, SnapshotMetric, SnapshotScope, load_snapshot, persist_snapshot};
use super::{CachedIndexQuote, IndexQuoteSnapshot, OverviewHost, host_trading_days, overview_source};
use crate::api::{self, ApiErrorCode, ExcludeKind, Market, SymbolCode, UnixSeconds};
use crate::http::{ApiFailure, AppState, SourcePolicy};
use crate::kiwoom::api::StockQuotes;
use crate::kiwoom::rest::{Access, MergeScope};
use crate::market_source::Priority;
use crate::screener::Screener;
use crate::screener::store::ListedMeta;
use crate::shared_data::{DataKind, Loaded, MinuteBook, SnapshotBody, SnapshotRow};
use crate::symbols::Directory;

const MILLION_WON_PER_EOK: f64 = 100.0;
const WON_PER_EOK: f64 = 100_000_000.0;
const ATTRIBUTION_TOP_N: usize = 5;
const MA_HISTORY_DAYS: usize = 20;
const MA_FETCH_CLOSES: usize = 220;
const HISTOGRAM_LABELS: [&str; 9] = [
    "≤-10%",
    "-10~-5%",
    "-5~-2%",
    "-2~-0.5%",
    "-0.5~+0.5%",
    "+0.5~+2%",
    "+2~+5%",
    "+5~+10%",
    "≥+10%",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TodayOverlay {
    Append(KstDate),
    Replace(KstDate),
    None,
}

#[derive(Debug, Default, Clone)]
pub struct StockCatalog {
    pub markets: HashMap<StockCode, Market>,
    pub names: HashMap<StockCode, String>,
    pub listed_shares: HashMap<StockCode, u64>,
    pub excluded: HashSet<StockCode>,
}

impl StockCatalog {
    pub fn from_listed(listed: &[ListedMeta]) -> StockCatalog {
        let mut catalog = StockCatalog {
            markets: HashMap::with_capacity(listed.len()),
            names: HashMap::with_capacity(listed.len()),
            listed_shares: HashMap::with_capacity(listed.len()),
            excluded: HashSet::new(),
        };
        for item in listed {
            catalog.markets.insert(item.code, item.market);
            catalog.names.insert(item.code, item.name.clone());
            if let Some(shares) = item.listed_shares {
                catalog.listed_shares.insert(item.code, shares.get());
            }
            if item.is_etf_etn {
                catalog.excluded.insert(item.code);
            }
        }
        catalog
    }

    pub fn from_directory(directory: &Directory) -> StockCatalog {
        let mut catalog = StockCatalog::default();
        catalog.merge_directory(directory);
        catalog
    }

    pub fn merge_directory(&mut self, directory: &Directory) {
        for item in directory.screener_listing() {
            self.markets.entry(item.code).or_insert(item.market);
            self.names.entry(item.code).or_insert_with(|| item.name.clone());
            if let Some(shares) = item.listed_shares {
                self.listed_shares.entry(item.code).or_insert(shares.get());
            }
            if item.excludable_as.iter().any(|kind| matches!(kind, ExcludeKind::Etf | ExcludeKind::Etn)) {
                self.excluded.insert(item.code);
            }
        }
        for info in directory.all() {
            let Symbol::Stock(code) = info.symbol else { continue };
            self.markets.entry(code).or_insert_with(|| api_market(info.market));
            self.names.entry(code).or_insert_with(|| info.name.clone());
            if matches!(info.kind, SymbolKind::Etf | SymbolKind::Etn) {
                self.excluded.insert(code);
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.markets.is_empty()
    }

    pub fn includes_stock(&self, code: StockCode, scope: MarketOverviewScope) -> bool {
        if self.excluded.contains(&code) {
            return false;
        }
        if self.markets.is_empty() {
            return scope == MarketOverviewScope::All;
        }
        match scope {
            MarketOverviewScope::All => self.markets.contains_key(&code),
            MarketOverviewScope::Kospi => self.markets.get(&code) == Some(&Market::Kospi),
            MarketOverviewScope::Kosdaq => self.markets.get(&code) == Some(&Market::Kosdaq),
        }
    }

    pub fn includes_in_market(&self, code: StockCode, market: Market) -> bool {
        !self.excluded.contains(&code) && self.markets.get(&code) == Some(&market)
    }

    pub fn matches_venue_scope(&self, code: StockCode, scope: MarketOverviewScope) -> bool {
        match scope {
            MarketOverviewScope::All => true,
            MarketOverviewScope::Kospi => self.markets.get(&code) == Some(&Market::Kospi),
            MarketOverviewScope::Kosdaq => self.markets.get(&code) == Some(&Market::Kosdaq),
        }
    }
}

fn api_market(market: domain::Market) -> Market {
    match market {
        domain::Market::Kospi => Market::Kospi,
        domain::Market::Kosdaq => Market::Kosdaq,
    }
}

#[derive(Debug, Default)]
pub struct DerivedStoreSnapshot {
    pub catalog: StockCatalog,
    pub latest_day: Option<KstDate>,
    pub trading_days: Vec<KstDate>,
    pub closes: HashMap<StockCode, Vec<(KstDate, Price)>>,
}

#[derive(Default)]
pub struct DerivedMaCache {
    entry: Mutex<Option<(u64, Arc<DerivedStoreSnapshot>)>>,
}

impl DerivedMaCache {
    pub async fn snapshot(&self, screener: &Screener) -> Arc<DerivedStoreSnapshot> {
        let generation = match screener.store_generation().await {
            Ok(generation) => generation,
            Err(error) => {
                tracing::warn!(%error, "파생 지표용 스크리너 세대를 읽지 못했습니다");
                return Arc::default();
            }
        };
        if let Some((cached, snapshot)) = self.entry.lock().expect("파생 이평선 캐시 잠금").as_ref()
            && *cached == generation
        {
            return snapshot.clone();
        }
        let listed = match screener.listed_meta().await {
            Ok(listed) => listed,
            Err(error) => {
                tracing::warn!(%error, "파생 지표용 상장 목록을 읽지 못했습니다");
                return Arc::default();
            }
        };
        let catalog = StockCatalog::from_listed(&listed);
        let codes: Vec<StockCode> = if !listed.is_empty() {
            listed.iter().filter(|item| !item.is_etf_etn).map(|item| item.code).collect()
        } else {
            match screener.daily_codes().await {
                Ok(codes) => codes,
                Err(error) => {
                    tracing::warn!(%error, "파생 지표용 일봉 종목 목록을 읽지 못했습니다");
                    return Arc::default();
                }
            }
        };
        let recent = match screener.recent_dated_closes(codes, MA_FETCH_CLOSES).await {
            Ok(recent) => recent,
            Err(error) => {
                tracing::warn!(%error, "파생 지표용 최근 종가를 읽지 못했습니다");
                return Arc::default();
            }
        };
        let trading_days = match screener.recent_trading_days(MA_HISTORY_DAYS).await {
            Ok(days) => days,
            Err(error) => {
                tracing::warn!(%error, "파생 지표용 최근 거래일을 읽지 못했습니다");
                Vec::new()
            }
        };
        let snapshot = Arc::new(DerivedStoreSnapshot {
            catalog,
            latest_day: recent.latest_day,
            trading_days,
            closes: recent.closes,
        });
        *self.entry.lock().expect("파생 이평선 캐시 잠금") = Some((generation, snapshot.clone()));
        snapshot
    }
}

pub fn parse_scope(query: &HashMap<String, String>) -> Result<MarketOverviewScope, ApiFailure> {
    match query.get("scope").map(String::as_str) {
        None | Some("all") => Ok(MarketOverviewScope::All),
        Some("kospi") => Ok(MarketOverviewScope::Kospi),
        Some("kosdaq") => Ok(MarketOverviewScope::Kosdaq),
        Some(other) => Err(ApiFailure::bad_request(format!("scope는 all, kospi, kosdaq 중 하나입니다: {other}"))),
    }
}

fn daily_close_snapshot_rows(
    closes: &HashMap<StockCode, Vec<(KstDate, Price)>>,
    latest_day: Option<KstDate>,
    catalog: &StockCatalog,
    scope: MarketOverviewScope,
) -> Vec<SnapshotRow> {
    let Some(last) = latest_day else {
        return Vec::new();
    };
    let day_str = last.yyyymmdd();
    let mut rows = Vec::new();
    for (&code, series) in closes {
        if !catalog.includes_stock(code, scope) || series.len() < 2 || series[0].0 != last {
            continue;
        }
        let current_won = series[0].1.centi() / 100;
        let base_won = series[1].1.centi() / 100;
        if current_won == 0 || base_won == 0 {
            continue;
        }
        rows.push(SnapshotRow {
            code: code.as_str().to_owned(),
            day: day_str.clone(),
            current_won,
            base_won,
            open_won: base_won,
            high_won: current_won.max(base_won),
            low_won: current_won.min(base_won),
            volume: 0,
            traded_million_won: 0,
            traded_at: None,
        });
    }
    rows
}

pub fn histogram_of(rows: &[&SnapshotRow]) -> Vec<MarketOverviewHistogramBucket> {
    let mut counts = [0u32; 9];
    for row in rows {
        if row.base_won == 0 || row.current_won == 0 {
            continue;
        }
        let rate = (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0;
        let bucket = histogram_bucket_index(rate);
        counts[bucket] += 1;
    }
    let total: u32 = counts.iter().sum();
    HISTOGRAM_LABELS
        .iter()
        .zip(counts)
        .map(|(&label, count)| MarketOverviewHistogramBucket {
            label: label.to_owned(),
            count,
            share_pct: if total == 0 { 0.0 } else { f64::from(count) / f64::from(total) * 100.0 },
        })
        .collect()
}

fn histogram_bucket_index(rate: f64) -> usize {
    if rate <= -10.0 {
        0
    } else if rate <= -5.0 {
        1
    } else if rate <= -2.0 {
        2
    } else if rate < -0.5 {
        3
    } else if rate <= 0.5 {
        4
    } else if rate < 2.0 {
        5
    } else if rate < 5.0 {
        6
    } else if rate < 10.0 {
        7
    } else {
        8
    }
}

pub fn venue_share_from_eok(krx_trade_value_eok: f64, nxt_trade_value_eok: f64) -> MarketOverviewVenueShare {
    let total = krx_trade_value_eok + nxt_trade_value_eok;
    let (krx_ratio_pct, nxt_ratio_pct) = if total > 0.0 {
        (krx_trade_value_eok / total * 100.0, nxt_trade_value_eok / total * 100.0)
    } else {
        (0.0, 0.0)
    };
    MarketOverviewVenueShare { krx_trade_value_eok, nxt_trade_value_eok, krx_ratio_pct, nxt_ratio_pct, snapshot_day: None }
}

pub fn venue_share_of(krx_rows: &[&SnapshotRow], nxt_rows: &[&SnapshotRow]) -> MarketOverviewVenueShare {
    let krx_million: u128 = krx_rows.iter().map(|row| u128::from(row.traded_million_won)).sum();
    let nxt_million: u128 = nxt_rows.iter().map(|row| u128::from(row.traded_million_won)).sum();
    let krx_trade_value_eok = krx_million as f64 / MILLION_WON_PER_EOK;
    let nxt_trade_value_eok = nxt_million as f64 / MILLION_WON_PER_EOK;
    venue_share_from_eok(krx_trade_value_eok, nxt_trade_value_eok)
}

pub fn attribution_of(
    market: Market,
    index_level: f64,
    index_change_rate: f64,
    rows: &[&SnapshotRow],
    listed_shares_by_code: &HashMap<StockCode, u64>,
    names_by_code: &HashMap<StockCode, String>,
) -> Option<MarketOverviewAttribution> {
    if !index_level.is_finite() || index_level <= 0.0 || !index_change_rate.is_finite() || index_change_rate <= -100.0 {
        return None;
    }
    let index_base = index_level / (1.0 + index_change_rate / 100.0);
    if !index_base.is_finite() || index_base <= 0.0 {
        return None;
    }
    let index_change_points = index_level - index_base;
    let mut entries: Vec<(StockCode, &SnapshotRow, i128)> = Vec::with_capacity(rows.len());
    let mut total_base_cap_won: u128 = 0;
    for &row in rows {
        if row.base_won == 0 || row.current_won == 0 {
            continue;
        }
        let Ok(code) = StockCode::parse(&row.code) else { continue };
        let Some(&shares) = listed_shares_by_code.get(&code) else { continue };
        if shares == 0 {
            continue;
        }
        total_base_cap_won = total_base_cap_won.saturating_add(u128::from(row.base_won) * u128::from(shares));
        let delta_won = (i128::from(row.current_won) - i128::from(row.base_won)) * i128::from(shares);
        entries.push((code, row, delta_won));
    }
    if total_base_cap_won == 0 {
        return None;
    }
    let total_base_cap_f64 = total_base_cap_won as f64;
    let mut positives: Vec<MarketOverviewAttributionRow> = Vec::new();
    let mut negatives: Vec<MarketOverviewAttributionRow> = Vec::new();
    let mut total_abs_points = 0.0;
    let mut top1_abs = 0.0;
    let mut top2_abs = 0.0;
    for (code, row, delta_won) in entries {
        let points = (delta_won as f64 / total_base_cap_f64) * index_base;
        let abs_points = points.abs();
        total_abs_points += abs_points;
        if abs_points >= top1_abs {
            top2_abs = top1_abs;
            top1_abs = abs_points;
        } else if abs_points > top2_abs {
            top2_abs = abs_points;
        }
        if points == 0.0 {
            continue;
        }
        let change_rate = (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0;
        let cap_delta_eok = delta_won as f64 / WON_PER_EOK;
        let name = names_by_code.get(&code).cloned().unwrap_or_else(|| code.as_str().to_owned());
        let attribution_row = MarketOverviewAttributionRow {
            code: SymbolCode(Symbol::Stock(code).as_wire()),
            name,
            market,
            change_rate,
            points,
            cap_delta_eok,
        };
        if points > 0.0 {
            positives.push(attribution_row);
        } else {
            negatives.push(attribution_row);
        }
    }
    positives.sort_by(|a, b| b.points.total_cmp(&a.points).then_with(|| a.code.0.cmp(&b.code.0)));
    positives.truncate(ATTRIBUTION_TOP_N);
    negatives.sort_by(|a, b| a.points.total_cmp(&b.points).then_with(|| a.code.0.cmp(&b.code.0)));
    negatives.truncate(ATTRIBUTION_TOP_N);
    let top_two_concentration_pct = if total_abs_points > 0.0 {
        (top1_abs + top2_abs) / total_abs_points * 100.0
    } else {
        0.0
    };
    Some(MarketOverviewAttribution {
        market,
        index_change_points,
        top_positive: positives,
        top_negative: negatives,
        top_two_concentration_pct,
        snapshot_day: None,
        basis: None,
    })
}

pub fn ma_thrust_of(
    closes_by_code: &HashMap<StockCode, Vec<(KstDate, Price)>>,
    today_prices: &HashMap<StockCode, Price>,
    latest_day: Option<KstDate>,
    trading_days: &[KstDate],
    overlay: TodayOverlay,
) -> Option<MarketOverviewMaThrust> {
    ma_thrust_for(closes_by_code.iter().map(|(&code, closes)| (code, closes.as_slice())), today_prices, latest_day, trading_days, overlay)
}

pub fn ma_thrust_for<'a>(
    series: impl Iterator<Item = (StockCode, &'a [(KstDate, Price)])>,
    today_prices: &HashMap<StockCode, Price>,
    latest_day: Option<KstDate>,
    trading_days: &[KstDate],
    overlay: TodayOverlay,
) -> Option<MarketOverviewMaThrust> {
    let fallback_day = latest_day.into_iter().collect::<Vec<_>>();
    let effective_days = if trading_days.is_empty() { fallback_day.as_slice() } else { trading_days };
    let days_len = effective_days.len();
    let hist_slots = match overlay {
        TodayOverlay::Append(_) => days_len.min(MA_HISTORY_DAYS.saturating_sub(1)),
        TodayOverlay::Replace(_) | TodayOverlay::None => days_len.min(MA_HISTORY_DAYS),
    };
    let mut total_stocks = 0u32;
    let mut above_counts = [0u32; 4];
    let mut eligible_counts = [0u32; 4];
    let mut hist_above = [0u32; MA_HISTORY_DAYS];
    let mut hist_eligible = [0u32; MA_HISTORY_DAYS];
    for (code, closes) in series {
        if closes.is_empty() {
            continue;
        }
        total_stocks += 1;
        let (first, rest) = match (overlay, today_prices.get(&code).copied()) {
            (TodayOverlay::Append(_), Some(today)) => (today, closes),
            (TodayOverlay::Replace(replace_day), Some(today)) if closes[0].0 == replace_day => (today, &closes[1..]),
            (TodayOverlay::Replace(_), Some(today)) => (today, closes),
            _ => (closes[0].1, &closes[1..]),
        };
        let first_centi = u128::from(first.centi());
        let mut running = first_centi;
        let rest_len = rest.len();
        if rest_len >= 4 {
            let mut i = 0;
            while i < 4 {
                running += u128::from(rest[i].1.centi());
                i += 1;
            }
            eligible_counts[0] += 1;
            if first_centi * 5 > running {
                above_counts[0] += 1;
            }
            if rest_len >= 19 {
                while i < 19 {
                    running += u128::from(rest[i].1.centi());
                    i += 1;
                }
                eligible_counts[1] += 1;
                if first_centi * 20 > running {
                    above_counts[1] += 1;
                }
                if rest_len >= 59 {
                    while i < 59 {
                        running += u128::from(rest[i].1.centi());
                        i += 1;
                    }
                    eligible_counts[2] += 1;
                    if first_centi * 60 > running {
                        above_counts[2] += 1;
                    }
                    if rest_len >= 199 {
                        while i < 199 {
                            running += u128::from(rest[i].1.centi());
                            i += 1;
                        }
                        eligible_counts[3] += 1;
                        if first_centi * 200 > running {
                            above_counts[3] += 1;
                        }
                    }
                }
            }
        }
        if hist_slots > 0 && closes.len() >= 20 {
            let mut pos = 0usize;
            let mut sum20: u128 = 0;
            let mut k = 0usize;
            while k < 20 {
                sum20 += u128::from(closes[k].1.centi());
                k += 1;
            }
            let max_pos = closes.len() - 20;
            let mut offset = 0usize;
            while offset < hist_slots {
                let target_day = effective_days[days_len - 1 - offset];
                while pos < max_pos && closes[pos].0 > target_day {
                    sum20 = sum20 - u128::from(closes[pos].1.centi()) + u128::from(closes[pos + 20].1.centi());
                    pos += 1;
                }
                if closes[pos].0 == target_day {
                    hist_eligible[offset] += 1;
                    if u128::from(closes[pos].1.centi()) * 20 > sum20 {
                        hist_above[offset] += 1;
                    }
                }
                offset += 1;
            }
        }
    }
    if total_stocks == 0 {
        return None;
    }
    let ratio = |above: u32, eligible: u32| if eligible == 0 { 0.0 } else { f64::from(above) / f64::from(eligible) * 100.0 };
    let above_5_pct = ratio(above_counts[0], eligible_counts[0]);
    let above_20_pct = ratio(above_counts[1], eligible_counts[1]);
    let above_60_pct = ratio(above_counts[2], eligible_counts[2]);
    let above_200_pct = ratio(above_counts[3], eligible_counts[3]);
    let mut history_20d = Vec::with_capacity(MA_HISTORY_DAYS);
    for offset in (0..hist_slots).rev() {
        let day = effective_days[days_len - 1 - offset];
        if offset == 0 && matches!(overlay, TodayOverlay::Replace(_)) {
            if eligible_counts[1] > 0 {
                history_20d.push(MarketOverviewMaHistoryPoint { date: api::KstDate(day), above_20_pct });
            }
        } else if hist_eligible[offset] > 0 {
            history_20d.push(MarketOverviewMaHistoryPoint {
                date: api::KstDate(day),
                above_20_pct: ratio(hist_above[offset], hist_eligible[offset]),
            });
        }
    }
    if let TodayOverlay::Append(today_day) = overlay
        && eligible_counts[1] > 0
    {
        history_20d.push(MarketOverviewMaHistoryPoint { date: api::KstDate(today_day), above_20_pct });
    }
    let as_of = match overlay {
        TodayOverlay::Append(day) | TodayOverlay::Replace(day) => Some(api::KstDate(day)),
        TodayOverlay::None => latest_day.map(api::KstDate),
    };
    Some(MarketOverviewMaThrust {
        as_of,
        total_stocks,
        above_5_pct,
        above_20_pct,
        above_60_pct,
        above_200_pct,
        history_20d,
    })
}

pub struct DerivedInputs<'a> {
    pub scope: MarketOverviewScope,
    pub phase: MarketOverviewPhase,
    pub combined: Option<&'a Loaded<SnapshotBody>>,
    pub krx: Option<&'a Loaded<SnapshotBody>>,
    pub nxt: Option<&'a Loaded<SnapshotBody>>,
    pub overview_index: Option<(f64, f64)>,
    pub catalog: &'a StockCatalog,
    pub closes: &'a HashMap<StockCode, Vec<(KstDate, Price)>>,
    pub latest_day: Option<KstDate>,
    pub trading_days: &'a [KstDate],
}

pub fn derive_market_snapshot(inputs: &DerivedInputs<'_>) -> MarketOverviewDerivedCard {
    let DerivedInputs { scope, phase: market_phase, combined, krx, nxt, overview_index, catalog, closes, latest_day, trading_days } = *inputs;
    let received_at = [combined, krx, nxt]
        .into_iter()
        .flatten()
        .map(|loaded| loaded.header.as_of)
        .max()
        .map(UnixSeconds);
    let fallback_rows = if combined.is_none() {
        daily_close_snapshot_rows(closes, latest_day, catalog, scope)
    } else {
        Vec::new()
    };
    let (histogram, histogram_basis) = if scope != MarketOverviewScope::All && catalog.is_empty() {
        (not_prepared("종목 목록이 아직 준비되지 않아 시장별 등락 분포를 계산할 수 없습니다"), None)
    } else {
        let nxt_scoped: Vec<&SnapshotRow> = if market_phase == MarketOverviewPhase::PreMarket {
            nxt.map(|loaded| {
                loaded
                    .body
                    .stocks
                    .iter()
                    .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_stock(code, scope)))
                    .collect()
            })
            .unwrap_or_default()
        } else {
            Vec::new()
        };
        if !nxt_scoped.is_empty() {
            (MarketOverviewPart::Ok { value: histogram_of(&nxt_scoped) }, Some(MarketOverviewBasis::NxtPreMarket))
        } else {
            match combined {
                Some(loaded) => {
                    let scoped: Vec<&SnapshotRow> = loaded
                        .body
                        .stocks
                        .iter()
                        .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_stock(code, scope)))
                        .collect();
                    (MarketOverviewPart::Ok { value: histogram_of(&scoped) }, None)
                }
                None if !fallback_rows.is_empty() => {
                    let refs: Vec<&SnapshotRow> = fallback_rows.iter().collect();
                    (MarketOverviewPart::Ok { value: histogram_of(&refs) }, None)
                }
                None => (not_prepared("통합 시세 스냅샷이 아직 준비되지 않았습니다"), None),
            }
        }
    };
    let venue_share = if scope != MarketOverviewScope::All && catalog.is_empty() {
        not_prepared("종목 목록이 아직 준비되지 않아 시장별 거래소 비중을 계산할 수 없습니다")
    } else {
        match (krx, nxt) {
            (Some(krx_loaded), Some(nxt_loaded)) if matching_venue_day(Some(krx_loaded), Some(nxt_loaded)).is_some() => {
                if scope == MarketOverviewScope::All {
                    let krx_refs: Vec<&SnapshotRow> = krx_loaded.body.stocks.iter().collect();
                    let nxt_refs: Vec<&SnapshotRow> = nxt_loaded.body.stocks.iter().collect();
                    MarketOverviewPart::Ok { value: venue_share_of(&krx_refs, &nxt_refs) }
                } else {
                    let krx_scoped: Vec<&SnapshotRow> = krx_loaded
                        .body
                        .stocks
                        .iter()
                        .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.matches_venue_scope(code, scope)))
                        .collect();
                    let nxt_scoped: Vec<&SnapshotRow> = nxt_loaded
                        .body
                        .stocks
                        .iter()
                        .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.matches_venue_scope(code, scope)))
                        .collect();
                    MarketOverviewPart::Ok { value: venue_share_of(&krx_scoped, &nxt_scoped) }
                }
            }
            (Some(_), Some(_)) => not_prepared("KRX와 NXT 시세 스냅샷의 기준일이 서로 다릅니다"),
            (None, _) => not_prepared("KRX 시세 스냅샷이 아직 준비되지 않았습니다"),
            (_, None) => not_prepared("NXT 시세 스냅샷이 아직 준비되지 않았습니다"),
        }
    };
    let attribution_market = attribution_market_for(scope);
    let attribution = match combined {
        Some(loaded) => match resolve_index_quote(attribution_market, combined, krx, overview_index) {
            None => not_prepared("지수 시세가 아직 준비되지 않았습니다"),
            Some((index_level, index_change_rate)) => {
                let market_rows: Vec<&SnapshotRow> = loaded
                    .body
                    .stocks
                    .iter()
                    .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_in_market(code, attribution_market)))
                    .collect();
                let effective_change_rate = if market_phase == MarketOverviewPhase::PreMarket { 0.0 } else { index_change_rate };
                match attribution_of(
                    attribution_market,
                    index_level,
                    effective_change_rate,
                    &market_rows,
                    &catalog.listed_shares,
                    &catalog.names,
                ) {
                    Some(mut value) => {
                        if market_phase == MarketOverviewPhase::PreMarket {
                            value.basis = Some(MarketOverviewBasis::NxtPreMarket);
                        }
                        MarketOverviewPart::Ok { value }
                    }
                    None => not_prepared("상장주식수 자료가 없어 지수 기여도를 계산할 수 없습니다"),
                }
            }
        },
        None if !fallback_rows.is_empty() => match resolve_index_quote(attribution_market, combined, krx, overview_index) {
            None => not_prepared("지수 시세가 아직 준비되지 않았습니다"),
            Some((index_level, index_change_rate)) => {
                let market_rows: Vec<&SnapshotRow> = fallback_rows
                    .iter()
                    .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_in_market(code, attribution_market)))
                    .collect();
                match attribution_of(
                    attribution_market,
                    index_level,
                    index_change_rate,
                    &market_rows,
                    &catalog.listed_shares,
                    &catalog.names,
                ) {
                    Some(value) => MarketOverviewPart::Ok { value },
                    None => not_prepared("상장주식수 자료가 없어 지수 기여도를 계산할 수 없습니다"),
                }
            }
        },
        None => not_prepared("통합 시세 스냅샷이 아직 준비되지 않았습니다"),
    };
    let (today_prices, overlay) = extract_today_overlay(combined, latest_day, catalog, scope);
    let ma_thrust = match latest_day {
        None => not_prepared("일봉 저장소가 비어 있어 이동평균선 상회 비율을 계산할 수 없습니다"),
        Some(_) => {
            let scoped_series = closes
                .iter()
                .filter(|(code, _)| catalog.includes_stock(**code, scope))
                .map(|(&code, values)| (code, values.as_slice()));
            match ma_thrust_for(scoped_series, &today_prices, latest_day, trading_days, overlay) {
                Some(value) => MarketOverviewPart::Ok { value },
                None => not_prepared("일봉 저장소에 대상 종목 자료가 없습니다"),
            }
        }
    };
    MarketOverviewDerivedCard {
        scope,
        phase: market_phase,
        received_at,
        histogram,
        histogram_basis,
        venue_share,
        attribution,
        ma_thrust,
    }
}

fn attribution_market_for(scope: MarketOverviewScope) -> Market {
    match scope {
        MarketOverviewScope::All | MarketOverviewScope::Kospi => Market::Kospi,
        MarketOverviewScope::Kosdaq => Market::Kosdaq,
    }
}

fn index_code_of(market: Market) -> &'static str {
    match market {
        Market::Kospi => "001",
        Market::Kosdaq => "101",
    }
}

fn resolve_index_quote(
    market: Market,
    combined: Option<&Loaded<SnapshotBody>>,
    krx: Option<&Loaded<SnapshotBody>>,
    overview_index: Option<(f64, f64)>,
) -> Option<(f64, f64)> {
    let code = index_code_of(market);
    for loaded in [combined, krx].into_iter().flatten() {
        if let Some(row) = loaded.body.indices.iter().find(|row| row.code == code) {
            return Some((row.level, row.change_rate));
        }
    }
    overview_index
}

pub(crate) fn extract_today_overlay(
    combined: Option<&Loaded<SnapshotBody>>,
    latest_day: Option<KstDate>,
    catalog: &StockCatalog,
    scope: MarketOverviewScope,
) -> (HashMap<StockCode, Price>, TodayOverlay) {
    let Some(loaded) = combined else {
        return (HashMap::new(), TodayOverlay::None);
    };
    let Some(snapshot_day) = KstDate::parse_yyyymmdd(&loaded.header.observation_date) else {
        return (HashMap::new(), TodayOverlay::None);
    };
    let overlay = match latest_day {
        Some(last) if snapshot_day > last => TodayOverlay::Append(snapshot_day),
        Some(last) if snapshot_day == last => TodayOverlay::Replace(snapshot_day),
        _ => return (HashMap::new(), TodayOverlay::None),
    };
    let mut prices = HashMap::with_capacity(loaded.body.stocks.len());
    for row in &loaded.body.stocks {
        if let Ok(code) = StockCode::parse(&row.code)
            && catalog.includes_stock(code, scope)
            && let Some(price) = row.current_won.checked_mul(100).and_then(Price::from_centi)
        {
            prices.insert(code, price);
        }
    }
    if prices.is_empty() {
        return (prices, TodayOverlay::None);
    }
    (prices, overlay)
}

pub(crate) fn not_prepared<T>(message: impl Into<String>) -> MarketOverviewPart<T> {
    MarketOverviewPart::Failed {
        error: ApiFailure::new(ApiErrorCode::NotPrepared, message).into_body(),
    }
}

fn max_unix(a: Option<UnixSeconds>, b: Option<UnixSeconds>) -> Option<UnixSeconds> {
    match (a, b) {
        (Some(x), Some(y)) => Some(UnixSeconds(x.0.max(y.0))),
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (None, None) => None,
    }
}

fn board_day(loaded: Option<&Loaded<SnapshotBody>>) -> Option<KstDate> {
    loaded.and_then(|item| KstDate::parse_yyyymmdd(&item.header.observation_date))
}

fn matching_venue_day(krx: Option<&Loaded<SnapshotBody>>, nxt: Option<&Loaded<SnapshotBody>>) -> Option<KstDate> {
    let krx_day = board_day(krx)?;
    let nxt_day = board_day(nxt)?;
    (krx_day == nxt_day).then_some(krx_day)
}

fn is_premarket_board(as_of: i64, source_day: KstDate) -> bool {
    let at = KstTime::from_unix(as_of);
    observation_day(at) == source_day && at < regular_open_at(source_day)
}

fn board_usable_for_phase<T>(
    loaded: &Loaded<T>,
    expected_day: &str,
    allow_previous_day: bool,
    market_phase: MarketOverviewPhase,
) -> bool {
    if !board_matches_day(&loaded.header.observation_date, expected_day, allow_previous_day) {
        return false;
    }
    if market_phase == MarketOverviewPhase::PreMarket {
        return true;
    }
    KstDate::parse_yyyymmdd(&loaded.header.observation_date)
        .is_none_or(|source_day| !is_premarket_board(loaded.header.as_of, source_day))
}

#[derive(Clone, Copy)]
enum VenueShareOrigin {
    VenueSnapshots,
    MinuteBars { day: KstDate },
    LiveFallback {
        day: KstDate,
        krx_fetched_at: i64,
        krx_phase: MarketOverviewPhase,
        nxt_fetched_at: i64,
        nxt_phase: MarketOverviewPhase,
    },
}

struct DerivedSnapshotSync<'a> {
    scope: MarketOverviewScope,
    now: KstTime,
    market_phase: MarketOverviewPhase,
    combined: Option<&'a Loaded<SnapshotBody>>,
    krx: Option<&'a Loaded<SnapshotBody>>,
    nxt: Option<&'a Loaded<SnapshotBody>>,
    venue_origin: VenueShareOrigin,
    latest_bar_day: Option<KstDate>,
}

async fn apply_derived_snapshots<H: OverviewHost + ?Sized>(
    host: &H,
    ctx: &DerivedSnapshotSync<'_>,
    card: &mut MarketOverviewDerivedCard,
) {
    let DerivedSnapshotSync { scope, now, market_phase, combined, krx, nxt, venue_origin, latest_bar_day } = *ctx;
    let today = observation_day(now);
    let scope_key = SnapshotScope::from_scope(scope);
    match &mut card.venue_share {
        MarketOverviewPart::Ok { value } => {
            let venue_source = match venue_origin {
                VenueShareOrigin::VenueSnapshots => matching_venue_day(krx, nxt).map(|source_day| {
                    let ready = krx.is_some_and(|loaded| !is_premarket_board(loaded.header.as_of, source_day))
                        && nxt.is_some_and(|loaded| !is_premarket_board(loaded.header.as_of, source_day));
                    (source_day, ready)
                }),
                VenueShareOrigin::MinuteBars { day } => Some((day, day < today || value.krx_trade_value_eok > 0.0)),
                VenueShareOrigin::LiveFallback { day, krx_fetched_at, krx_phase, nxt_fetched_at, nxt_phase } => {
                    let ready = krx_phase == market_phase
                        && nxt_phase == market_phase
                        && krx_phase != MarketOverviewPhase::PreMarket
                        && nxt_phase != MarketOverviewPhase::PreMarket
                        && !is_premarket_board(krx_fetched_at, day)
                        && !is_premarket_board(nxt_fetched_at, day)
                        && (day < today || value.krx_trade_value_eok > 0.0);
                    Some((day, ready))
                }
            };
            if let Some((source_day, source_ready)) = venue_source {
                let persistable = market_phase != MarketOverviewPhase::PreMarket
                    && source_ready
                    && value.krx_trade_value_eok + value.nxt_trade_value_eok > 0.0;
                if persistable {
                    let mut to_save = value.clone();
                    to_save.snapshot_day = None;
                    persist_snapshot(
                        host.overview_snapshots(),
                        &host.overview_book().snapshot_throttle,
                        PersistParams { metric: SnapshotMetric::VenueShare, scope: scope_key, trading_day: source_day, now, phase: market_phase, force: false },
                        &to_save,
                    )
                    .await;
                }
                if source_day < today {
                    value.snapshot_day = Some(api::KstDate(source_day));
                }
            }
        }
        MarketOverviewPart::Failed { error } if error.code == ApiErrorCode::NotPrepared => {
            if let Some(stored) = load_snapshot::<MarketOverviewVenueShare>(host.overview_snapshots(), SnapshotMetric::VenueShare, scope_key).await {
                let mut value = stored.value;
                value.snapshot_day = Some(api::KstDate(stored.trading_day));
                card.venue_share = MarketOverviewPart::Ok { value };
                card.received_at = max_unix(card.received_at, Some(UnixSeconds(stored.saved_at)));
            }
        }
        MarketOverviewPart::Failed { .. } => {}
    }
    match &mut card.attribution {
        MarketOverviewPart::Ok { value } => {
            let source_day = combined.map(|loaded| board_day(Some(loaded)).unwrap_or(today)).or(latest_bar_day);
            if let Some(source_day) = source_day {
                let source_ready = combined.is_none_or(|loaded| !is_premarket_board(loaded.header.as_of, source_day));
                let persistable = market_phase != MarketOverviewPhase::PreMarket
                    && value.basis != Some(MarketOverviewBasis::NxtPreMarket)
                    && source_ready
                    && (!value.top_positive.is_empty() || !value.top_negative.is_empty());
                if persistable {
                    let mut to_save = value.clone();
                    to_save.snapshot_day = None;
                    to_save.basis = None;
                    persist_snapshot(
                        host.overview_snapshots(),
                        &host.overview_book().snapshot_throttle,
                        PersistParams { metric: SnapshotMetric::Attribution, scope: scope_key, trading_day: source_day, now, phase: market_phase, force: false },
                        &to_save,
                    )
                    .await;
                }
                if source_day < today {
                    value.snapshot_day = Some(api::KstDate(source_day));
                }
            }
        }
        MarketOverviewPart::Failed { error } if error.code == ApiErrorCode::NotPrepared => {
            if let Some(stored) = load_snapshot::<MarketOverviewAttribution>(host.overview_snapshots(), SnapshotMetric::Attribution, scope_key).await {
                let mut value = stored.value;
                value.basis = None;
                value.snapshot_day = Some(api::KstDate(stored.trading_day));
                card.attribution = MarketOverviewPart::Ok { value };
                card.received_at = max_unix(card.received_at, Some(UnixSeconds(stored.saved_at)));
            }
        }
        MarketOverviewPart::Failed { .. } => {}
    }
}

pub(crate) fn minute_venue_share(
    minutes: &MinuteBook,
    catalog: &StockCatalog,
    scope: MarketOverviewScope,
) -> Option<(KstDate, MarketOverviewVenueShare)> {
    let (day, krx_won, nxt_won) = minutes.stock_venue_totals_won(|code| {
        scope == MarketOverviewScope::All || StockCode::parse(code).is_ok_and(|parsed| catalog.matches_venue_scope(parsed, scope))
    })?;
    let krx_eok = krx_won as f64 / WON_PER_EOK;
    let nxt_eok = nxt_won as f64 / WON_PER_EOK;
    (krx_eok + nxt_eok > 0.0).then(|| (day, venue_share_from_eok(krx_eok, nxt_eok)))
}

async fn resolve_live_index_snapshot(
    st: &AppState,
    policy: SourcePolicy,
    market: Market,
    now: KstTime,
    today_open: bool,
    priority: Priority,
) -> Option<CachedIndexQuote> {
    if !policy.allows_live_fallback() {
        return None;
    }
    let requested_phase = phase_at(now, today_open);
    let picked = overview_source(st);
    if let Some(cached) = st.market_overview.cached_index_quote(now, requested_phase, picked.broker, market) {
        return Some(cached);
    }
    if !picked.source.is_open() {
        return None;
    }
    let started = st.market_overview.ticket();
    let snapshot = picked.source.index(market, priority).await.ok()?;
    let quote = IndexQuoteSnapshot {
        level: snapshot.whole.level,
        change_rate: snapshot.whole.change_rate,
        trade_value_eok: snapshot.whole.trade_value_eok,
    };
    let fetched_at = st.clock.now();
    let completed_phase = phase_at(fetched_at, today_open);
    if requested_phase == completed_phase {
        st.market_overview.cache_index_quote(fetched_at, completed_phase, picked.broker, market, quote, started);
    }
    Some(CachedIndexQuote { fetched_at, phase: requested_phase, quote })
}

fn parse_kiwoom_million_won(raw: &str) -> Option<u64> {
    let cleaned: String = raw.trim().trim_start_matches(['+', '-']).chars().filter(|ch| *ch != ',').collect();
    if cleaned.is_empty() {
        return None;
    }
    cleaned.parse::<u64>().ok()
}

async fn fetch_live_nxt_trade_values(
    st: &AppState,
    policy: SourcePolicy,
    directory: Option<&Directory>,
    now: KstTime,
    today_open: bool,
    priority: Priority,
) -> Option<(KstTime, MarketOverviewPhase, Arc<HashMap<StockCode, u64>>)> {
    if !policy.allows_live_fallback() {
        return None;
    }
    let requested_phase = phase_at(now, today_open);
    let generation = st.market_overview.ticket();
    if let Some(cached) = st.market_overview.live_nxt_trade.get_fresh(now, requested_phase, generation) {
        return Some((cached.fetched_at, cached.phase, cached.million_won_by_code));
    }
    let _flight = st.market_overview.live_nxt_trade.lock_flight().await;
    let now_after = st.clock.now();
    let phase_after = phase_at(now_after, today_open);
    let generation_after = st.market_overview.ticket();
    if let Some(cached) = st.market_overview.live_nxt_trade.get_fresh(now_after, phase_after, generation_after) {
        return Some((cached.fetched_at, cached.phase, cached.million_won_by_code));
    }
    let rest = st.route.kiwoom_rest();
    if rest.access() != Access::Open {
        return None;
    }
    let dir = directory?;
    let nxt_codes: Vec<StockCode> = dir
        .all()
        .filter(|info| info.nxt_enabled)
        .filter_map(|info| match info.symbol {
            Symbol::Stock(code) => Some(code),
            Symbol::Index(_) => None,
        })
        .collect();
    if nxt_codes.is_empty() {
        return None;
    }
    let started = st.market_overview.ticket();
    let chunks: Vec<Vec<StockCode>> = nxt_codes.chunks(StockQuotes::MAX).map(|chunk| chunk.to_vec()).collect();
    let calls = chunks.iter().map(|chunk| {
        let rest = rest.clone();
        async move {
            let request = StockQuotes::new(chunk, Venue::Nxt)?;
            rest.call(&request, None, priority, MergeScope::default()).await.ok()
        }
    });
    let pages = join_all(calls).await;
    let mut by_code: HashMap<StockCode, u64> = HashMap::with_capacity(nxt_codes.len());
    for page in pages {
        let page = page?;
        for row in page.body.atn_stk_infr {
            let Some(raw_code) = row.stk_cd.strip_suffix("_NX") else { continue };
            let Ok(code) = StockCode::parse(raw_code) else { continue };
            if let Some(million) = parse_kiwoom_million_won(&row.trde_prica) {
                by_code.insert(code, million);
            }
        }
    }
    let fetched_at = st.clock.now();
    let completed_phase = phase_at(fetched_at, today_open);
    let by_code = Arc::new(by_code);
    if phase_after == completed_phase {
        st.market_overview.live_nxt_trade.store(fetched_at, completed_phase, st.market_overview.ticket(), started, by_code.clone());
    }
    Some((fetched_at, phase_after, by_code))
}

struct LiveVenueShare {
    krx_fetched_at: i64,
    krx_phase: MarketOverviewPhase,
    nxt_fetched_at: i64,
    nxt_phase: MarketOverviewPhase,
    received_at: i64,
    share: MarketOverviewVenueShare,
}

struct LiveVenueRequest<'a> {
    policy: SourcePolicy,
    catalog: &'a StockCatalog,
    directory: Option<&'a Directory>,
    scope: MarketOverviewScope,
    now: KstTime,
    today_open: bool,
    priority: Priority,
}

async fn live_venue_share(st: &AppState, req: LiveVenueRequest<'_>) -> Option<LiveVenueShare> {
    let LiveVenueRequest { policy, catalog, directory, scope, now, today_open, priority } = req;
    if !policy.allows_live_fallback() {
        return None;
    }
    let (krx_eok, krx_fetched_at, krx_latest_at, krx_phase) = match scope {
        MarketOverviewScope::All => {
            let (kospi, kosdaq) = tokio::join!(
                resolve_live_index_snapshot(st, policy, Market::Kospi, now, today_open, priority),
                resolve_live_index_snapshot(st, policy, Market::Kosdaq, now, today_open, priority),
            );
            let (kospi, kosdaq) = (kospi?, kosdaq?);
            let phase = if kospi.phase == MarketOverviewPhase::PreMarket || kosdaq.phase == MarketOverviewPhase::PreMarket {
                MarketOverviewPhase::PreMarket
            } else {
                kospi.phase
            };
            (
                kospi.quote.trade_value_eok + kosdaq.quote.trade_value_eok,
                kospi.fetched_at.unix().min(kosdaq.fetched_at.unix()),
                kospi.fetched_at.unix().max(kosdaq.fetched_at.unix()),
                phase,
            )
        }
        MarketOverviewScope::Kospi => {
            let kospi = resolve_live_index_snapshot(st, policy, Market::Kospi, now, today_open, priority).await?;
            let at = kospi.fetched_at.unix();
            (kospi.quote.trade_value_eok, at, at, kospi.phase)
        }
        MarketOverviewScope::Kosdaq => {
            let kosdaq = resolve_live_index_snapshot(st, policy, Market::Kosdaq, now, today_open, priority).await?;
            let at = kosdaq.fetched_at.unix();
            (kosdaq.quote.trade_value_eok, at, at, kosdaq.phase)
        }
    };
    let (nxt_fetched_at, nxt_phase, nxt_by_code) = fetch_live_nxt_trade_values(st, policy, directory, now, today_open, priority).await?;
    let nxt_million: u128 = nxt_by_code
        .iter()
        .filter(|(code, _)| scope == MarketOverviewScope::All || catalog.matches_venue_scope(**code, scope))
        .map(|(_, million)| u128::from(*million))
        .sum();
    let nxt_eok = nxt_million as f64 / MILLION_WON_PER_EOK;
    if !krx_eok.is_finite() || krx_eok < 0.0 || krx_eok + nxt_eok <= 0.0 {
        return None;
    }
    let nxt_at = nxt_fetched_at.unix();
    Some(LiveVenueShare {
        krx_fetched_at,
        krx_phase,
        nxt_fetched_at: nxt_at,
        nxt_phase,
        received_at: krx_latest_at.max(nxt_at),
        share: venue_share_from_eok(krx_eok, nxt_eok),
    })
}

pub(crate) async fn capture_derived_snapshots(st: &AppState, now: KstTime, force: bool) {
    let today = observation_day(now);
    let expected_day = today.yyyymmdd();
    let (today_open, obs_open) = host_trading_days(st, now).await;
    let market_phase = phase_at(now, today_open);
    if market_phase == MarketOverviewPhase::PreMarket {
        return;
    }
    let allow_previous_day = !obs_open;
    let combined = st
        .shared_data
        .is_ready(DataKind::SnapshotCombined)
        .then(|| st.shared_data.snapshot_combined.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let krx = st
        .shared_data
        .is_ready(DataKind::SnapshotKrx)
        .then(|| st.shared_data.snapshot_krx.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let nxt = st
        .shared_data
        .is_ready(DataKind::SnapshotNxt)
        .then(|| st.shared_data.snapshot_nxt.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let venue_day = matching_venue_day(krx.as_deref(), nxt.as_deref());
    let has_minutes = st.shared_data.is_ready(DataKind::Minute)
        && st.shared_data.minutes.day().is_some_and(|day| board_matches_day(&day.yyyymmdd(), &expected_day, allow_previous_day));
    let store_snapshot = st.market_overview.derived_ma_cache.snapshot(&st.screener).await;
    if combined.is_none() && venue_day.is_none() && !has_minutes && store_snapshot.closes.is_empty() {
        return;
    }
    let directory = st.symbols.updates().borrow().clone();
    let fallback_catalog;
    let catalog = if !store_snapshot.catalog.is_empty() {
        &store_snapshot.catalog
    } else if let Some(directory) = directory.as_deref() {
        fallback_catalog = StockCatalog::from_directory(directory);
        &fallback_catalog
    } else {
        &store_snapshot.catalog
    };
    let overview_board = st
        .shared_data
        .is_ready(DataKind::MarketOverview)
        .then(|| st.shared_data.market_overview.current())
        .flatten()
        .filter(|loaded| board_usable_for_phase(loaded, &expected_day, allow_previous_day, market_phase));
    for scope in [MarketOverviewScope::All, MarketOverviewScope::Kospi, MarketOverviewScope::Kosdaq] {
        let scope_key = SnapshotScope::from_scope(scope);
        if scope == MarketOverviewScope::All || !catalog.is_empty() {
            let venue_entry = if let Some(source_day) = venue_day {
                let (krx_loaded, nxt_loaded) = (krx.as_deref().unwrap(), nxt.as_deref().unwrap());
                if !is_premarket_board(krx_loaded.header.as_of, source_day)
                    && !is_premarket_board(nxt_loaded.header.as_of, source_day)
                {
                    let share = if scope == MarketOverviewScope::All {
                        let krx_refs: Vec<&SnapshotRow> = krx_loaded.body.stocks.iter().collect();
                        let nxt_refs: Vec<&SnapshotRow> = nxt_loaded.body.stocks.iter().collect();
                        venue_share_of(&krx_refs, &nxt_refs)
                    } else {
                        let krx_scoped: Vec<&SnapshotRow> = krx_loaded
                            .body
                            .stocks
                            .iter()
                            .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.matches_venue_scope(code, scope)))
                            .collect();
                        let nxt_scoped: Vec<&SnapshotRow> = nxt_loaded
                            .body
                            .stocks
                            .iter()
                            .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.matches_venue_scope(code, scope)))
                            .collect();
                        venue_share_of(&krx_scoped, &nxt_scoped)
                    };
                    (share.krx_trade_value_eok + share.nxt_trade_value_eok > 0.0).then_some((source_day, share))
                } else {
                    None
                }
            } else if has_minutes {
                minute_venue_share(&st.shared_data.minutes, catalog, scope)
                    .filter(|(day, share)| {
                        board_matches_day(&day.yyyymmdd(), &expected_day, allow_previous_day)
                            && (*day < today || share.krx_trade_value_eok > 0.0)
                    })
            } else {
                None
            };
            if let Some((source_day, share)) = venue_entry {
                persist_snapshot(
                    &st.db,
                    &st.market_overview.snapshot_throttle,
                    PersistParams { metric: SnapshotMetric::VenueShare, scope: scope_key, trading_day: source_day, now, phase: market_phase, force },
                    &share,
                )
                .await;
            }
        }
        let attribution_market = attribution_market_for(scope);
        let shared_overview_index = overview_board.as_deref().and_then(|board| {
            let card = board.body.market(attribution_market).index.as_ref()?;
            match &card.index {
                MarketOverviewPart::Ok { value } => Some((value.level, value.change_rate)),
                MarketOverviewPart::Failed { .. } => None,
            }
        });
        let index_quote = match resolve_index_quote(attribution_market, combined.as_deref(), krx.as_deref(), shared_overview_index) {
            Some(found) => Some(found),
            None => {
                let picked = overview_source(st);
                st.market_overview
                    .cached_index_quote(now, market_phase, picked.broker, attribution_market)
                    .map(|cached| (cached.quote.level, cached.quote.change_rate))
            }
        };
        if let Some((index_level, index_change_rate)) = index_quote {
            let fallback_rows = if combined.is_none() {
                daily_close_snapshot_rows(&store_snapshot.closes, store_snapshot.latest_day, catalog, scope)
            } else {
                Vec::new()
            };
            let (market_rows, source_day): (Vec<&SnapshotRow>, Option<KstDate>) = match combined.as_deref() {
                Some(loaded) => {
                    let source_day = board_day(Some(loaded)).unwrap_or(today);
                    if !is_premarket_board(loaded.header.as_of, source_day) {
                        (
                            loaded
                                .body
                                .stocks
                                .iter()
                                .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_in_market(code, attribution_market)))
                                .collect(),
                            Some(source_day),
                        )
                    } else {
                        (Vec::new(), None)
                    }
                }
                None if !fallback_rows.is_empty() => (
                    fallback_rows
                        .iter()
                        .filter(|row| StockCode::parse(&row.code).is_ok_and(|code| catalog.includes_in_market(code, attribution_market)))
                        .collect(),
                    store_snapshot.latest_day,
                ),
                None => (Vec::new(), None),
            };
            if let Some(source_day) = source_day
                && let Some(value) = attribution_of(
                    attribution_market,
                    index_level,
                    index_change_rate,
                    &market_rows,
                    &catalog.listed_shares,
                    &catalog.names,
                )
                && (!value.top_positive.is_empty() || !value.top_negative.is_empty())
            {
                persist_snapshot(
                    &st.db,
                    &st.market_overview.snapshot_throttle,
                    PersistParams { metric: SnapshotMetric::Attribution, scope: scope_key, trading_day: source_day, now, phase: market_phase, force },
                    &value,
                )
                .await;
            }
        }
    }
}

pub(crate) async fn host_store_snapshot<H: OverviewHost + ?Sized>(host: &H) -> Arc<DerivedStoreSnapshot> {
    match host.overview_screener() {
        Some(screener) => host.overview_book().derived_ma_cache.snapshot(screener).await,
        None => Arc::default(),
    }
}

pub async fn derived<H: OverviewHost>(
    State(host): State<Arc<H>>,
    policy: SourcePolicy,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<MarketOverviewDerivedCard>, ApiFailure> {
    derived_card(host.as_ref(), policy, &query).await
}

pub async fn derived_card<H: OverviewHost + ?Sized>(
    host: &H,
    policy: SourcePolicy,
    query: &HashMap<String, String>,
) -> Result<Json<MarketOverviewDerivedCard>, ApiFailure> {
    let scope = parse_scope(query)?;
    let now = host.overview_clock().now();
    let (today_open, obs_open) = host_trading_days(host, now).await;
    let market_phase = phase_at(now, today_open);
    let shared = host.overview_shared();
    let operator = host.operator_sources();
    let store_snapshot = host_store_snapshot(host).await;
    let directory = host.overview_symbols().updates().borrow().clone();
    let fallback_catalog;
    let catalog = if !store_snapshot.catalog.is_empty() {
        &store_snapshot.catalog
    } else if let Some(directory) = directory.as_deref() {
        fallback_catalog = StockCatalog::from_directory(directory);
        &fallback_catalog
    } else {
        &store_snapshot.catalog
    };
    let today = observation_day(now);
    let expected_day = today.yyyymmdd();
    let allow_previous_day = !obs_open;
    let combined = shared
        .is_ready(DataKind::SnapshotCombined)
        .then(|| shared.snapshot_combined.current())
        .flatten()
        .filter(|loaded| board_usable_for_phase(loaded, &expected_day, allow_previous_day, market_phase));
    let krx = shared
        .is_ready(DataKind::SnapshotKrx)
        .then(|| shared.snapshot_krx.current())
        .flatten()
        .filter(|loaded| board_usable_for_phase(loaded, &expected_day, allow_previous_day, market_phase));
    let nxt = shared
        .is_ready(DataKind::SnapshotNxt)
        .then(|| shared.snapshot_nxt.current())
        .flatten()
        .filter(|loaded| board_usable_for_phase(loaded, &expected_day, allow_previous_day, market_phase));
    let attribution_market = attribution_market_for(scope);
    let mut overview_index = shared
        .is_ready(DataKind::MarketOverview)
        .then(|| shared.market_overview.current())
        .flatten()
        .filter(|loaded| board_usable_for_phase(loaded, &expected_day, allow_previous_day, market_phase))
        .and_then(|board| {
            let card = board.body.market(attribution_market).index.as_ref()?;
            match &card.index {
                MarketOverviewPart::Ok { value } => Some((value.level, value.change_rate)),
                MarketOverviewPart::Failed { .. } => None,
            }
        });
    if resolve_index_quote(attribution_market, combined.as_deref(), krx.as_deref(), overview_index).is_none() {
        overview_index = match operator {
            Some(st) => resolve_live_index_snapshot(st, policy, attribution_market, now, today_open, Priority::Screen)
                .await
                .map(|cached| (cached.quote.level, cached.quote.change_rate)),
            None => None,
        };
    }
    let mut card = derive_market_snapshot(&DerivedInputs {
        scope,
        phase: market_phase,
        combined: combined.as_deref(),
        krx: krx.as_deref(),
        nxt: nxt.as_deref(),
        overview_index,
        catalog,
        closes: &store_snapshot.closes,
        latest_day: store_snapshot.latest_day,
        trading_days: &store_snapshot.trading_days,
    });
    let mut venue_origin = VenueShareOrigin::VenueSnapshots;
    if matches!(&card.venue_share, MarketOverviewPart::Failed { error } if error.code == ApiErrorCode::NotPrepared)
        && (scope == MarketOverviewScope::All || !catalog.is_empty())
    {
        let minute_share = shared
            .is_ready(DataKind::Minute)
            .then(|| minute_venue_share(&shared.minutes, catalog, scope))
            .flatten()
            .filter(|(day, share)| {
                board_matches_day(&day.yyyymmdd(), &expected_day, allow_previous_day)
                    && (market_phase == MarketOverviewPhase::PreMarket || *day < today || share.krx_trade_value_eok > 0.0)
            });
        let live_share = match (&minute_share, operator) {
            (None, Some(st)) => live_venue_share(
                st,
                LiveVenueRequest { policy, catalog, directory: directory.as_deref(), scope, now, today_open, priority: Priority::Screen },
            )
            .await,
            _ => None,
        };
        if let Some((minute_day, share)) = minute_share {
            card.venue_share = MarketOverviewPart::Ok { value: share };
            venue_origin = VenueShareOrigin::MinuteBars { day: minute_day };
        } else if let Some(live) = live_share {
            card.venue_share = MarketOverviewPart::Ok { value: live.share };
            card.received_at = max_unix(card.received_at, Some(UnixSeconds(live.received_at)));
            venue_origin = VenueShareOrigin::LiveFallback {
                day: today,
                krx_fetched_at: live.krx_fetched_at,
                krx_phase: live.krx_phase,
                nxt_fetched_at: live.nxt_fetched_at,
                nxt_phase: live.nxt_phase,
            };
        }
    }
    apply_derived_snapshots(
        host,
        &DerivedSnapshotSync {
            scope,
            now,
            market_phase,
            combined: combined.as_deref(),
            krx: krx.as_deref(),
            nxt: nxt.as_deref(),
            venue_origin,
            latest_bar_day: store_snapshot.latest_day,
        },
        &mut card,
    )
    .await;
    Ok(Json(card))
}
