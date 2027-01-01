use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::response::Json;
use domain::{IndexCode, KstDate, Price, StockCode};

use super::derived::{DerivedStoreSnapshot, StockCatalog, board_usable_for_phase, host_store_snapshot};
use super::dto::*;
use super::sector_rrg::SectorDailyCloses;
use super::session::{observation_day, phase_at};
use super::{OverviewHost, host_trading_days};
use crate::api::{self, ApiErrorCode, Market, SymbolCode, UnixSeconds};
use crate::http::ApiFailure;
use crate::shared_data::{DataKind, SnapshotBody, SnapshotRow, count_rates, day_rate};

const DAYS_SHOWN: usize = 40;
const MOVERS_SHOWN: usize = 7;
const LARGEST_SHOWN: usize = 50;
const AVERAGE_DAYS: usize = 20;
const HALF_PERCENT_STEPS: usize = 60;

struct DayRates {
    day: KstDate,
    sorted: Vec<f64>,
}

struct HeldDays {
    store: Arc<DerivedStoreSnapshot>,
    days: Arc<Vec<DayRates>>,
}

#[derive(Default)]
pub(crate) struct BreadthDaysCache {
    entry: Mutex<Option<HeldDays>>,
}

impl BreadthDaysCache {
    fn of(&self, store: &Arc<DerivedStoreSnapshot>) -> Arc<Vec<DayRates>> {
        let mut entry = self.entry.lock().expect("등락 분포 지난날 캐시 잠금");
        if let Some(held) = entry.as_ref().filter(|held| Arc::ptr_eq(&held.store, store)) {
            return held.days.clone();
        }
        let days = Arc::new(day_rates(store));
        *entry = Some(HeldDays { store: store.clone(), days: days.clone() });
        days
    }
}

fn is_counted(catalog: &StockCatalog, code: StockCode) -> bool {
    catalog.includes_stock(code, MarketOverviewScope::All)
}

fn day_rates(store: &DerivedStoreSnapshot) -> Vec<DayRates> {
    let mut by_day: BTreeMap<KstDate, Vec<f64>> = BTreeMap::new();
    for (&code, closes) in &store.closes {
        if !is_counted(&store.catalog, code) {
            continue;
        }
        for pair in closes.windows(2).take(DAYS_SHOWN) {
            let (day, close) = pair[0];
            let before = pair[1].1;
            if before.centi() > 0 {
                by_day.entry(day).or_default().push((close.to_f64() / before.to_f64() - 1.0) * 100.0);
            }
        }
    }
    let skipped = by_day.len().saturating_sub(DAYS_SHOWN);
    by_day.into_iter().skip(skipped).map(|(day, rates)| DayRates::new(day, rates)).collect()
}

impl DayRates {
    fn new(day: KstDate, mut rates: Vec<f64>) -> DayRates {
        rates.sort_by(f64::total_cmp);
        DayRates { day, sorted: rates }
    }

    fn at_share(&self, share: f64) -> f64 {
        self.sorted[((self.sorted.len() - 1) as f64 * share).round() as usize]
    }

    fn present(&self, kospi_rate: Option<f64>, kosdaq_rate: Option<f64>) -> Option<MarketBreadthDay> {
        if self.sorted.is_empty() {
            return None;
        }
        let rising = self.sorted.iter().filter(|rate| **rate > 0.0).count();
        Some(MarketBreadthDay {
            date: api::KstDate(self.day),
            p10: self.at_share(0.10),
            p25: self.at_share(0.25),
            median: self.at_share(0.50),
            p75: self.at_share(0.75),
            p90: self.at_share(0.90),
            rising_pct: rising as f64 / self.sorted.len() as f64 * 100.0,
            kospi_rate,
            kosdaq_rate,
        })
    }
}

fn index_rates(closes: &SectorDailyCloses, code: IndexCode) -> HashMap<KstDate, f64> {
    let series = closes.by_code.get(&code).map(Vec::as_slice).unwrap_or_default();
    series.windows(2).filter(|pair| pair[0].1 > 0.0).map(|pair| (pair[1].0, (pair[1].1 / pair[0].1 - 1.0) * 100.0)).collect()
}

fn counted_rows<'a>(body: &'a SnapshotBody, catalog: &StockCatalog, exchange_traded: &HashSet<StockCode>) -> Vec<(StockCode, &'a SnapshotRow, f64)> {
    body.stocks
        .iter()
        .filter_map(|row| Some((StockCode::parse(&row.code).ok()?, row, day_rate(row)?)))
        .filter(|(code, _, _)| is_counted(catalog, *code) && !exchange_traded.contains(code))
        .collect()
}

fn half_percent_counts(rates: impl Iterator<Item = f64>) -> Vec<u32> {
    let mut counts = vec![0; 2 * HALF_PERCENT_STEPS + 1];
    let edge = HALF_PERCENT_STEPS as f64;
    for rate in rates {
        counts[((rate * 2.0).round().clamp(-edge, edge) + edge) as usize] += 1;
    }
    counts
}

fn index_movers(market: Market, change_rate: f64, rows: &[(StockCode, &SnapshotRow, f64)], catalog: &StockCatalog) -> Option<MarketIndexMovers> {
    let sized: Vec<(StockCode, f64, f64)> = rows
        .iter()
        .filter(|(code, _, _)| catalog.markets.get(code) == Some(&market))
        .filter_map(|(code, row, rate)| Some((*code, catalog.listed_shares.get(code)?.get() as f64 * row.base_won as f64, *rate)))
        .collect();
    let whole: f64 = sized.iter().map(|(_, size, _)| size).sum();
    if whole <= 0.0 {
        return None;
    }
    let mut movers: Vec<MarketIndexMover> = sized
        .into_iter()
        .map(|(code, size, rate)| MarketIndexMover {
            code: SymbolCode(code.as_str().to_owned()),
            name: catalog.names.get(&code).cloned().unwrap_or_else(|| code.as_str().to_owned()),
            change_rate: rate,
            index_points_pct: size / whole * rate,
        })
        .collect();
    movers.sort_by(|a, b| b.index_points_pct.total_cmp(&a.index_points_pct));
    let rising = movers.iter().take_while(|mover| mover.index_points_pct > 0.0).take(MOVERS_SHOWN).cloned().collect();
    let falling = movers.iter().rev().take_while(|mover| mover.index_points_pct < 0.0).take(MOVERS_SHOWN).cloned().collect();
    Some(MarketIndexMovers { change_rate, rising, falling })
}

fn largest_stocks(rows: &[(StockCode, &SnapshotRow, f64)], catalog: &StockCatalog) -> Vec<MarketLargeStock> {
    let sized: Vec<(StockCode, Market, u64, &SnapshotRow, f64)> = rows
        .iter()
        .filter_map(|(code, row, rate)| Some((*code, *catalog.markets.get(code)?, catalog.listed_shares.get(code)?.get().saturating_mul(row.current_won), *row, *rate)))
        .collect();
    let mut wholes: HashMap<Market, f64> = HashMap::new();
    for (_, market, size, _, _) in &sized {
        *wholes.entry(*market).or_default() += *size as f64;
    }
    let mut largest: Vec<MarketLargeStock> = sized
        .into_iter()
        .filter(|(_, _, size, _, _)| *size > 0)
        .map(|(code, market, size, row, rate)| MarketLargeStock {
            code: SymbolCode(code.as_str().to_owned()),
            name: catalog.names.get(&code).cloned().unwrap_or_else(|| code.as_str().to_owned()),
            market,
            price: row.current_won,
            change_rate: rate,
            market_cap_won: size,
            market_share_pct: size as f64 / wholes[&market] * 100.0,
            traded_million_won: row.traded_million_won,
        })
        .collect();
    largest.sort_by(|a, b| b.market_cap_won.cmp(&a.market_cap_won).then_with(|| a.code.0.cmp(&b.code.0)));
    largest.truncate(LARGEST_SHOWN);
    largest
}

fn above_average_pct(store: &DerivedStoreSnapshot, today: Option<(KstDate, &HashMap<StockCode, u64>)>) -> Option<f64> {
    let (mut above, mut counted) = (0u32, 0u32);
    for (code, closes) in &store.closes {
        if !is_counted(&store.catalog, *code) {
            continue;
        }
        let current = today.and_then(|(day, prices)| prices.get(code).map(|won| (day, *won as f64)));
        let stored = closes.iter().filter(|(day, _)| current.is_none_or(|(today, _)| *day < today)).map(|(_, close): &(KstDate, Price)| close.to_f64());
        let latest: Vec<f64> = current.map(|(_, won)| won).into_iter().chain(stored).take(AVERAGE_DAYS).collect();
        if latest.len() == AVERAGE_DAYS {
            counted += 1;
            above += u32::from(latest[0] * AVERAGE_DAYS as f64 > latest.iter().sum::<f64>());
        }
    }
    (counted > 0).then(|| f64::from(above) / f64::from(counted) * 100.0)
}

pub async fn breadth<H: OverviewHost>(State(host): State<Arc<H>>) -> Result<Json<MarketBreadthCard>, ApiFailure> {
    let host = host.as_ref();
    let now = host.overview_clock().now();
    let (today_open, observation_open) = host_trading_days(host, now).await;
    let phase = phase_at(now, today_open);
    let shared = host.overview_shared();
    let store = host_store_snapshot(host).await;
    let directory = host.overview_symbols().updates().borrow().clone();
    let directory_catalog = directory.as_deref().map(StockCatalog::from_directory).unwrap_or_default();
    let catalog = if store.catalog.is_empty() { &directory_catalog } else { &store.catalog };
    let expected_day = observation_day(now).yyyymmdd();
    let board = shared
        .is_ready(DataKind::SnapshotKrx)
        .then(|| shared.snapshot_krx.current())
        .flatten()
        .filter(|loaded| phase != MarketOverviewPhase::PreMarket && board_usable_for_phase(loaded, &expected_day, !observation_open, phase));
    let days = host.overview_book().breadth_days_cache.of(&store);
    let index_closes = host.overview_book().load_sector_daily_closes(shared.dir()).await;
    let (kospi_rates, kosdaq_rates) = (index_rates(&index_closes, IndexCode::KOSPI), index_rates(&index_closes, IndexCode::KOSDAQ));
    let mut shown: Vec<MarketBreadthDay> = days.iter().filter_map(|day| day.present(kospi_rates.get(&day.day).copied(), kosdaq_rates.get(&day.day).copied())).collect();

    let live = board.as_deref().and_then(|loaded| Some((KstDate::parse_yyyymmdd(&loaded.header.observation_date)?, loaded)));
    let Some((day, loaded)) = live else {
        if shown.is_empty() {
            return Err(ApiFailure::new(ApiErrorCode::NotPrepared, "등락 분포가 아직 준비되지 않았습니다"));
        }
        return Ok(Json(MarketBreadthCard { phase, received_at: None, today: None, above20_pct: above_average_pct(&store, None), days: shown }));
    };
    let rows = counted_rows(&loaded.body, catalog, &directory_catalog.excluded);
    let index_rate = |code: IndexCode| loaded.body.indices.iter().find(|index| index.code == code.as_str()).map(|index| index.change_rate);
    let (kospi_rate, kosdaq_rate) = (index_rate(IndexCode::KOSPI), index_rate(IndexCode::KOSDAQ));
    shown.retain(|held| held.date.0 < day);
    shown.extend(DayRates::new(day, rows.iter().map(|(_, _, rate)| *rate).collect()).present(kospi_rate, kosdaq_rate));
    let skipped = shown.len().saturating_sub(DAYS_SHOWN);
    shown.drain(..skipped);
    let prices = rows.iter().map(|(code, row, _)| (*code, row.current_won)).collect();
    let samples = shared
        .is_ready(DataKind::MarketBreadth)
        .then(|| shared.market_breadth.current())
        .flatten()
        .filter(|held| held.header.observation_date == loaded.header.observation_date)
        .map(|held| held.body.samples.clone())
        .unwrap_or_default();
    let today = MarketBreadthToday {
        date: api::KstDate(day),
        counts: count_rates(rows.iter().map(|(_, _, rate)| *rate)),
        half_percent_counts: half_percent_counts(rows.iter().map(|(_, _, rate)| *rate)),
        samples,
        kospi: kospi_rate.and_then(|rate| index_movers(Market::Kospi, rate, &rows, catalog)),
        kosdaq: kosdaq_rate.and_then(|rate| index_movers(Market::Kosdaq, rate, &rows, catalog)),
        largest: largest_stocks(&rows, catalog),
    };
    Ok(Json(MarketBreadthCard {
        phase,
        received_at: Some(UnixSeconds(loaded.header.as_of)),
        today: (!rows.is_empty()).then_some(today),
        above20_pct: above_average_pct(&store, Some((day, &prices))),
        days: shown,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::num::NonZeroU64;

    fn code(raw: &str) -> StockCode {
        StockCode::parse(raw).unwrap()
    }

    fn day(at: u8) -> KstDate {
        KstDate::new(2026, 11, at).unwrap()
    }

    fn price(won: u64) -> Price {
        Price::from_centi(won * 100).unwrap()
    }

    fn row(raw: &str, current_won: u64, base_won: u64) -> SnapshotRow {
        SnapshotRow { code: raw.into(), day: "20261110".into(), current_won, base_won, open_won: base_won, high_won: current_won, low_won: base_won, volume: 1, traded_million_won: 1, traded_at: None }
    }

    fn catalog(listed: &[(&str, Market, u64)]) -> StockCatalog {
        let mut catalog = StockCatalog::default();
        for (raw, market, shares) in listed {
            catalog.markets.insert(code(raw), *market);
            catalog.names.insert(code(raw), format!("종목{raw}"));
            catalog.listed_shares.insert(code(raw), NonZeroU64::new(*shares).unwrap());
        }
        catalog
    }

    #[test]
    fn a_stock_moves_the_index_by_its_size_and_only_within_its_own_market() {
        let catalog = catalog(&[("000001", Market::Kospi, 300), ("000002", Market::Kospi, 100), ("000003", Market::Kosdaq, 900)]);
        let held = [row("000001", 99, 100), row("000002", 110, 100), row("000003", 200, 100)];
        let rows: Vec<_> = held.iter().map(|row| (code(&row.code), row, day_rate(row).unwrap())).collect();
        let movers = index_movers(Market::Kospi, 1.7, &rows, &catalog).unwrap();
        let shown = |side: &[MarketIndexMover]| side.iter().map(|mover| (mover.code.0.clone(), (mover.index_points_pct * 100.0).round() / 100.0)).collect::<Vec<_>>();
        assert_eq!(movers.change_rate, 1.7);
        assert_eq!(shown(&movers.rising), vec![("000002".to_owned(), 2.5)]);
        assert_eq!(shown(&movers.falling), vec![("000001".to_owned(), -0.75)]);
    }

    #[test]
    fn the_largest_stocks_come_first_with_their_share_of_their_own_market() {
        let catalog = catalog(&[("000001", Market::Kospi, 300), ("000002", Market::Kospi, 100), ("000003", Market::Kosdaq, 200)]);
        let held = [row("000002", 100, 100), row("000003", 100, 100), row("000001", 100, 80), row("000004", 900, 900)];
        let rows: Vec<_> = held.iter().map(|row| (code(&row.code), row, day_rate(row).unwrap())).collect();
        let largest = largest_stocks(&rows, &catalog);
        let shown: Vec<_> = largest.iter().map(|stock| (stock.code.0.as_str(), stock.market_cap_won, stock.market_share_pct)).collect();
        assert_eq!(shown, vec![("000001", 30_000, 75.0), ("000003", 20_000, 100.0), ("000002", 10_000, 25.0)]);
        assert_eq!((largest[0].name.as_str(), largest[0].price, largest[0].change_rate), ("종목000001", 100, 25.0));
    }

    #[test]
    fn half_percent_steps_run_from_the_lower_limit_to_the_upper_and_hold_rates_beyond_them() {
        let counts = half_percent_counts([-45.0, 0.2, 0.3, 30.0].into_iter());
        assert_eq!(counts.len(), 121);
        assert_eq!((counts[0], counts[60], counts[61], counts[120]), (1, 1, 1, 1));
    }

    #[test]
    fn past_days_are_oldest_first_and_leave_out_exchange_traded_products() {
        let mut catalog = catalog(&[("000001", Market::Kospi, 1), ("000002", Market::Kospi, 1), ("069500", Market::Kospi, 1)]);
        catalog.excluded.insert(code("069500"));
        let closes = HashMap::from([
            (code("000001"), vec![(day(10), price(110)), (day(9), price(100)), (day(6), price(100))]),
            (code("000002"), vec![(day(10), price(90)), (day(9), price(100)), (day(6), price(50))]),
            (code("069500"), vec![(day(10), price(300)), (day(9), price(100))]),
        ]);
        let days = day_rates(&DerivedStoreSnapshot { catalog, closes, ..DerivedStoreSnapshot::default() });
        assert_eq!(days.iter().map(|held| (held.day, held.sorted.len())).collect::<Vec<_>>(), vec![(day(9), 2), (day(10), 2)]);
        let latest = days[1].present(Some(-1.0), None).unwrap();
        assert_eq!((latest.rising_pct, latest.kospi_rate, latest.kosdaq_rate), (50.0, Some(-1.0), None));
        assert!(latest.p10 < -9.9 && latest.p90 > 9.9);
    }

    #[test]
    fn todays_price_replaces_a_stored_close_of_the_same_day_in_the_twenty_day_average() {
        let mut closes: Vec<(KstDate, Price)> = (1..=20).rev().map(|at| (day(at), price(100))).collect();
        closes[0].1 = price(50);
        let store = DerivedStoreSnapshot { catalog: catalog(&[("000001", Market::Kospi, 1)]), closes: HashMap::from([(code("000001"), closes)]), ..DerivedStoreSnapshot::default() };
        assert_eq!(above_average_pct(&store, None), Some(0.0));
        assert_eq!(above_average_pct(&store, Some((day(20), &HashMap::from([(code("000001"), 120)])))), Some(100.0));
    }
}
