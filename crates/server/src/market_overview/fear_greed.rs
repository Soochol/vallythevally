use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::response::Json;
use domain::{Feed, IndexCode, KstDate, StockCode, Venue};

use super::OverviewHost;
use super::derived::{StockCatalog, host_store_snapshot};
use super::dto::*;
use crate::api;
use crate::file_stamp::{DbStamp, db_stamp};
use crate::history::{DailyBar, HistoryError, HistoryReader, ReusedReader, SeriesRead, shared_history_path};
use crate::http::ApiFailure;
use crate::shared_data::credit_days::CreditDayRecord;

const DAYS_SHOWN: usize = 246;
const RANKED_DAYS: usize = 250;
const YEAR_BARS: usize = 250;
const TREND_DAYS: usize = 125;
const MONTH_DAYS: usize = 20;
const WEEK_DAYS: usize = 5;
const RISING_MONEY_WEIGHT: f64 = 0.1;
const TRADING_DAYS_A_YEAR: f64 = 252.0;
const LOOKBACK_CALENDAR_DAYS: i64 = 1_200;
const LEVERAGED_ETF: &str = "122630";
const INVERSE_ETF: &str = "252670";
const TREASURY_ETF: &str = "148070";

type Daily = Vec<Option<f64>>;

#[derive(Debug, Clone, Copy, Default)]
struct DayTally {
    compared: u32,
    new_highs: u32,
    new_lows: u32,
    rising_won: f64,
    falling_won: f64,
}

struct Inputs {
    days: Vec<KstDate>,
    kospi: Vec<f64>,
    tallies: Vec<DayTally>,
    leveraged_won: Daily,
    inverse_won: Daily,
    treasury: Daily,
    credit_eok: Daily,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Basis {
    price_day: KstDate,
    credit_day: Option<KstDate>,
}

struct Held {
    stamp: DbStamp,
    basis: Basis,
    card: Arc<MarketFearGreedCard>,
}

#[derive(Default)]
pub(crate) struct FearGreedCache {
    held: Mutex<Option<Held>>,
    reader: ReusedReader,
    reload: tokio::sync::Mutex<()>,
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

fn trailing(series: &Daily, at: usize, length: usize) -> Option<Vec<f64>> {
    series[(at + 1).checked_sub(length)?..=at].iter().copied().collect()
}

fn percentile(series: &Daily, at: usize) -> Option<f64> {
    let window = trailing(series, at, RANKED_DAYS)?;
    let current = series[at]?;
    Some(window.iter().filter(|value| **value < current).count() as f64 / (RANKED_DAYS - 1) as f64 * 100.0)
}

fn month_growth(series: &Daily, at: usize) -> Option<f64> {
    let before = series[at.checked_sub(MONTH_DAYS)?]?;
    (before > 0.0).then_some(series[at]? / before - 1.0)
}

fn week_mean(series: &Daily) -> Daily {
    (0..series.len()).map(|at| trailing(series, at, WEEK_DAYS).map(|week| mean(&week))).collect()
}

fn carried_forward(series: &Daily) -> Daily {
    series
        .iter()
        .scan(None, |held, value| {
            *held = value.or(*held);
            Some(*held)
        })
        .collect()
}

fn trend(kospi: &[f64]) -> Daily {
    (0..kospi.len()).map(|at| Some(kospi[at] / mean(&kospi[(at + 1).checked_sub(TREND_DAYS)?..=at]) - 1.0)).collect()
}

fn calmness(kospi: &[f64]) -> Daily {
    (0..kospi.len())
        .map(|at| {
            let squares: Vec<f64> = kospi[at.checked_sub(MONTH_DAYS)?..=at].windows(2).map(|pair| (pair[1] / pair[0]).ln().powi(2)).collect();
            Some(-mean(&squares).sqrt())
        })
        .collect()
}

fn new_high_lead(tallies: &[DayTally]) -> Daily {
    week_mean(&tallies.iter().map(|day| (day.compared > 0).then(|| (f64::from(day.new_highs) - f64::from(day.new_lows)) / f64::from(day.compared))).collect())
}

fn rising_money(tallies: &[DayTally]) -> Daily {
    let mut smoothed: Option<f64> = None;
    tallies
        .iter()
        .map(|day| {
            let whole = day.rising_won + day.falling_won;
            let lead = (whole > 0.0).then(|| (day.rising_won - day.falling_won) / whole)?;
            smoothed = Some(smoothed.map_or(lead, |held| held + (lead - held) * RISING_MONEY_WEIGHT));
            smoothed
        })
        .collect()
}

fn leverage_appetite(leveraged_won: &Daily, inverse_won: &Daily) -> Daily {
    week_mean(&leveraged_won.iter().zip(inverse_won).map(|(up, down)| Some((*up)?).zip(*down).filter(|(up, down)| *up > 0.0 && *down > 0.0).map(|(up, down)| (up / down).ln())).collect())
}

fn stocks_over_treasury(kospi: &[f64], treasury: &Daily) -> Daily {
    let kospi: Daily = kospi.iter().copied().map(Some).collect();
    (0..kospi.len()).map(|at| Some(month_growth(&kospi, at)? - month_growth(treasury, at)?)).collect()
}

fn tenth(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

struct Ingredients {
    trend: Daily,
    new_high_lead: Daily,
    week_highs: Daily,
    week_lows: Daily,
    rising_money: Daily,
    calmness: Daily,
    leverage: Daily,
    over_treasury: Daily,
    credit_growth: Daily,
}

impl Ingredients {
    fn of(inputs: &Inputs) -> Ingredients {
        let credit = carried_forward(&inputs.credit_eok);
        let weekly = |count: fn(&DayTally) -> u32| week_mean(&inputs.tallies.iter().map(|day| Some(f64::from(count(day)))).collect());
        Ingredients {
            trend: trend(&inputs.kospi),
            new_high_lead: new_high_lead(&inputs.tallies),
            week_highs: weekly(|day| day.new_highs),
            week_lows: weekly(|day| day.new_lows),
            rising_money: rising_money(&inputs.tallies),
            calmness: calmness(&inputs.kospi),
            leverage: leverage_appetite(&inputs.leveraged_won, &inputs.inverse_won),
            over_treasury: stocks_over_treasury(&inputs.kospi, &inputs.treasury),
            credit_growth: (0..credit.len()).map(|at| month_growth(&credit, at)).collect(),
        }
    }

    fn scored(&self, at: usize) -> Option<(f64, MarketFearGreedReadings)> {
        let mut ranks = Vec::new();
        let mut rank = |series: &Daily| {
            let rank = percentile(series, at)?;
            ranks.push(rank);
            Some(tenth(rank))
        };
        let mut reading = |series: &Daily, shown: fn(f64) -> f64| Some(MarketFearGreedReading { score: rank(series)?, value: tenth(shown(series[at]?)) });
        let trend_pct = reading(&self.trend, |ratio| ratio * 100.0)?;
        let rising_money_pct = reading(&self.rising_money, |lead| (lead + 1.0) * 50.0)?;
        let volatility_pct = reading(&self.calmness, |calm| -calm * TRADING_DAYS_A_YEAR.sqrt() * 100.0)?;
        let leverage_times = reading(&self.leverage, f64::exp)?;
        let over_treasury_pct = reading(&self.over_treasury, |ratio| ratio * 100.0)?;
        let credit_growth_pct = reading(&self.credit_growth, |ratio| ratio * 100.0)?;
        let new_extremes = MarketFearGreedExtremes { score: rank(&self.new_high_lead)?, highs: tenth(self.week_highs[at]?), lows: tenth(self.week_lows[at]?) };
        Some((mean(&ranks), MarketFearGreedReadings { trend_pct, new_extremes, rising_money_pct, volatility_pct, leverage_times, over_treasury_pct, credit_growth_pct }))
    }
}

fn score_days(inputs: &Inputs) -> Vec<MarketFearGreedDay> {
    let ingredients = Ingredients::of(inputs);
    (inputs.days.len().saturating_sub(DAYS_SHOWN)..inputs.days.len())
        .filter_map(|at| {
            let (score, readings) = ingredients.scored(at)?;
            Some(MarketFearGreedDay { date: api::KstDate(inputs.days[at]), score, kospi: inputs.kospi[at], readings })
        })
        .collect()
}

struct Extremes {
    beats: fn(f64, f64) -> bool,
    waiting: VecDeque<(usize, f64)>,
}

impl Extremes {
    fn new(beats: fn(f64, f64) -> bool) -> Extremes {
        Extremes { beats, waiting: VecDeque::new() }
    }

    fn is_broken_by(&mut self, at: usize, value: f64) -> bool {
        while self.waiting.front().is_some_and(|(held_at, _)| held_at + YEAR_BARS < at) {
            self.waiting.pop_front();
        }
        let broken = self.waiting.front().is_some_and(|(_, held)| (self.beats)(value, *held));
        while self.waiting.back().is_some_and(|(_, held)| !(self.beats)(*held, value)) {
            self.waiting.pop_back();
        }
        self.waiting.push_back((at, value));
        broken
    }
}

fn traded_won(bar: &DailyBar) -> f64 {
    bar.traded_won.filter(|won| *won > 0).map_or_else(|| bar.ohlcv.close().to_f64() * bar.ohlcv.volume().0 as f64, |won| won as f64)
}

fn add_stock(tallies: &mut [DayTally], position: &HashMap<KstDate, usize>, bars: &[DailyBar]) {
    let (mut highs, mut lows) = (Extremes::new(|a, b| a > b), Extremes::new(|a, b| a < b));
    for (at, bar) in bars.iter().enumerate() {
        let new_high = highs.is_broken_by(at, bar.ohlcv.high().to_f64());
        let new_low = lows.is_broken_by(at, bar.ohlcv.low().to_f64());
        let Some(day) = position.get(&bar.day).map(|day| &mut tallies[*day]) else { continue };
        if at >= YEAR_BARS {
            day.compared += 1;
            day.new_highs += u32::from(new_high);
            day.new_lows += u32::from(new_low);
        }
        let Some(before) = at.checked_sub(1).map(|before| bars[before].ohlcv.close()) else { continue };
        if bar.ohlcv.close() > before {
            day.rising_won += traded_won(bar);
        } else if bar.ohlcv.close() < before {
            day.falling_won += traded_won(bar);
        }
    }
}

async fn bars_of(reader: &HistoryReader, feed: Feed, from: KstDate, through: KstDate) -> Result<Vec<DailyBar>, HistoryError> {
    Ok(match reader.daily_bars(feed, from, through).await? {
        SeriesRead::History { rows, .. } => rows,
        SeriesRead::CurrentPath => Vec::new(),
    })
}

fn krx(code: StockCode) -> Feed {
    Feed::Stock(code, Venue::Krx)
}

async fn etf_days(reader: &HistoryReader, code: &str, position: &HashMap<KstDate, usize>, (from, through): (KstDate, KstDate), value: fn(&DailyBar) -> f64) -> Result<Daily, HistoryError> {
    let mut series = vec![None; position.len()];
    let code = StockCode::parse(code).expect("ETF 코드");
    for bar in bars_of(reader, krx(code), from, through).await? {
        if let Some(at) = position.get(&bar.day) {
            series[*at] = Some(value(&bar));
        }
    }
    Ok(series)
}

async fn read_inputs(reader: &HistoryReader, stocks: &[StockCode], credit: &[CreditDayRecord], kospi: Vec<DailyBar>, range: (KstDate, KstDate)) -> Result<Inputs, HistoryError> {
    let days: Vec<KstDate> = kospi.iter().map(|bar| bar.day).collect();
    let position: HashMap<KstDate, usize> = days.iter().enumerate().map(|(at, day)| (*day, at)).collect();
    let mut tallies = vec![DayTally::default(); days.len()];
    for code in stocks {
        add_stock(&mut tallies, &position, &bars_of(reader, krx(*code), range.0, range.1).await?);
    }
    let mut credit_eok: Daily = vec![None; days.len()];
    for record in credit {
        if let Some(at) = position.get(&record.day.0) {
            *credit_eok[*at].get_or_insert(0.0) += record.balance_eok as f64;
        }
    }
    Ok(Inputs {
        kospi: kospi.iter().map(|bar| bar.ohlcv.close().to_f64()).collect(),
        leveraged_won: etf_days(reader, LEVERAGED_ETF, &position, range, traded_won).await?,
        inverse_won: etf_days(reader, INVERSE_ETF, &position, range, traded_won).await?,
        treasury: etf_days(reader, TREASURY_ETF, &position, range, |bar| bar.ohlcv.close().to_f64()).await?,
        days,
        tallies,
        credit_eok,
    })
}

impl FearGreedCache {
    fn card_if(&self, fits: impl Fn(&Held) -> bool) -> Option<Arc<MarketFearGreedCard>> {
        self.held.lock().expect("공포와 탐욕 캐시 잠금").as_ref().filter(|held| fits(held)).map(|held| held.card.clone())
    }

    async fn load(&self, shared_dir: &Path, today: KstDate, catalog: &StockCatalog, credit: &[CreditDayRecord]) -> Result<Option<Arc<MarketFearGreedCard>>, HistoryError> {
        let path = shared_history_path(shared_dir);
        let Some(stamp) = db_stamp(&path).await else { return Ok(None) };
        let credit_day = credit.iter().map(|record| record.day.0).max();
        if let Some(card) = self.card_if(|held| held.stamp == stamp && held.basis.credit_day == credit_day) {
            return Ok(Some(card));
        }
        let _reload = match self.reload.try_lock() {
            Ok(guard) => guard,
            Err(_) => match self.card_if(|_| true) {
                Some(card) => return Ok(Some(card)),
                None => self.reload.lock().await,
            },
        };
        let Some(reader) = self.reader.at(&path).await? else { return Ok(None) };
        let range = (today.add_days(-LOOKBACK_CALENDAR_DAYS), today);
        let kospi = bars_of(&reader, Feed::Index(IndexCode::KOSPI), range.0, range.1).await?;
        let Some(price_day) = kospi.last().map(|bar| bar.day) else { return Ok(None) };
        let basis = Basis { price_day, credit_day };
        if let Some(held) = self.held.lock().expect("공포와 탐욕 캐시 잠금").as_mut().filter(|held| held.basis == basis) {
            held.stamp = stamp;
            return Ok(Some(held.card.clone()));
        }
        let stocks: Vec<StockCode> = catalog.markets.keys().copied().filter(|code| catalog.includes_stock(*code, MarketOverviewScope::All)).collect();
        let started = std::time::Instant::now();
        let inputs = read_inputs(&reader, &stocks, credit, kospi, range).await?;
        let card = Arc::new(MarketFearGreedCard { days: score_days(&inputs) });
        tracing::info!(stocks = stocks.len(), days = card.days.len(), elapsed_ms = started.elapsed().as_millis() as u64, "공포와 탐욕 점수를 다시 계산했습니다");
        if card.days.is_empty() {
            return Ok(None);
        }
        *self.held.lock().expect("공포와 탐욕 캐시 잠금") = Some(Held { stamp, basis, card: card.clone() });
        Ok(Some(card))
    }
}

pub async fn fear_greed<H: OverviewHost>(State(host): State<Arc<H>>) -> Result<Json<MarketFearGreedCard>, ApiFailure> {
    let host = host.as_ref();
    let shared = host.overview_shared();
    let store = host_store_snapshot(host).await;
    let directory_catalog;
    let catalog = if store.catalog.is_empty() {
        directory_catalog = host.overview_symbols().updates().borrow().as_deref().map(StockCatalog::from_directory).unwrap_or_default();
        &directory_catalog
    } else {
        &store.catalog
    };
    let credit = shared.credit_days.current().unwrap_or_default();
    let card = match shared.dir().filter(|_| !catalog.is_empty()) {
        Some(dir) => host.overview_book().fear_greed_cache.load(dir, host.overview_clock().now().kst_date(), catalog, &credit).await.unwrap_or_else(|error| {
            tracing::warn!(?error, "공포와 탐욕 점수에 쓸 일봉을 읽지 못했습니다");
            None
        }),
        None => None,
    };
    card.map(|card| Json(card.as_ref().clone())).ok_or_else(|| crate::shared_reads::not_prepared("공포와 탐욕 점수가 아직 준비되지 않았습니다"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use domain::{Ohlcv, Price, Volume};

    const LENGTH: usize = 420;

    fn day(at: usize) -> KstDate {
        KstDate::new(2025, 1, 1).unwrap().add_days(at as i64)
    }

    fn bar(at: usize, close: u64) -> DailyBar {
        let price = |won: u64| Price::from_centi(won * 100).unwrap();
        DailyBar { day: day(at), ohlcv: Ohlcv::try_new(price(close), price(close + 1), price(close - 1), price(close), Volume(10)).unwrap(), traded_won: Some(close * 10) }
    }

    fn inputs(greed: impl Fn(usize) -> f64) -> Inputs {
        let mut kospi = vec![1_000.0];
        for at in 1..LENGTH {
            let step = if at % 2 == 0 { 0.02 - greed(at) * 0.015 } else { greed(at) * 0.015 - 0.02 };
            kospi.push(kospi[at - 1] * (1.0 + step + greed(at) * 0.004));
        }
        Inputs {
            days: (0..LENGTH).map(day).collect(),
            kospi,
            tallies: (0..LENGTH).map(|at| DayTally { compared: 1_000, new_highs: (greed(at) * 500.0) as u32, new_lows: 100, rising_won: 1.0 + greed(at), falling_won: 1.0 }).collect(),
            leveraged_won: (0..LENGTH).map(|at| Some(1.0 + greed(at))).collect(),
            inverse_won: vec![Some(1.0); LENGTH],
            treasury: vec![Some(100.0); LENGTH],
            credit_eok: (0..LENGTH).map(|at| Some(1_000.0 + greed(at) * 100.0)).collect(),
        }
    }

    #[test]
    fn the_score_is_high_when_every_ingredient_turns_greedy_and_low_when_they_turn_fearful() {
        let turning = LENGTH - 15;
        let latest = |inputs: &Inputs| score_days(inputs).last().unwrap().score;
        assert!(latest(&inputs(|at| if at < turning { 0.3 + (at % 7) as f64 * 0.01 } else { 1.0 })) > 80.0);
        assert!(latest(&inputs(|at| if at < turning { 0.7 + (at % 7) as f64 * 0.01 } else { 0.0 })) < 20.0);
    }

    #[test]
    fn each_reading_shows_the_figure_its_score_was_ranked_by() {
        let shown = score_days(&inputs(|_| 0.5)).last().unwrap().readings;
        assert_eq!((shown.new_extremes.highs, shown.new_extremes.lows), (250.0, 100.0));
        assert_eq!((shown.rising_money_pct.value, shown.leverage_times.value, shown.credit_growth_pct.value), (60.0, 1.5, 0.0));
        let jumped = score_days(&inputs(|at| if at < LENGTH - 1 { 0.0 } else { 1.0 })).last().unwrap().readings;
        assert_eq!((jumped.credit_growth_pct.value, jumped.credit_growth_pct.score), (10.0, 100.0));
    }

    #[test]
    fn a_day_is_left_out_until_every_ingredient_has_a_full_year_to_be_ranked_in() {
        let mut held = inputs(|at| (at % 11) as f64 / 11.0);
        assert_eq!(score_days(&held).first().unwrap().date.0, day(TREND_DAYS + RANKED_DAYS - 2));
        held.treasury[LENGTH - 1] = None;
        assert_eq!(score_days(&held).last().unwrap().date.0, day(LENGTH - 2));
    }

    #[test]
    fn credit_that_arrives_late_keeps_its_last_known_balance() {
        let whole = inputs(|_| 0.5);
        let mut late = inputs(|_| 0.5);
        late.credit_eok[LENGTH - 2..].fill(None);
        assert_eq!(score_days(&late).len(), score_days(&whole).len());
    }

    #[test]
    fn a_stock_counts_as_a_new_high_only_after_a_full_year_of_bars() {
        let position = (0..YEAR_BARS + 2).map(|at| (day(at), at)).collect();
        let mut tallies = vec![DayTally::default(); YEAR_BARS + 2];
        let mut bars: Vec<DailyBar> = (0..=YEAR_BARS).map(|at| bar(at, 100 + at as u64)).collect();
        bars.push(bar(YEAR_BARS + 1, 50));
        add_stock(&mut tallies, &position, &bars);
        let shown = |at: usize| (tallies[at].compared, tallies[at].new_highs, tallies[at].new_lows);
        assert_eq!((shown(YEAR_BARS - 1), shown(YEAR_BARS), shown(YEAR_BARS + 1)), ((0, 0, 0), (1, 1, 0), (1, 0, 1)));
        assert_eq!((tallies[1].rising_won, tallies[1].falling_won), (1_010.0, 0.0));
        assert_eq!((tallies[YEAR_BARS + 1].rising_won, tallies[YEAR_BARS + 1].falling_won), (0.0, 500.0));
    }
}
