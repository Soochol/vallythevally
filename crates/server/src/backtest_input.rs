use std::sync::atomic::{AtomicBool, Ordering};

use backtest::cross::{CrossInput, rank_pct, rank_top};
use backtest::{CrossValues, FrameInput, Stock, Strategy};
use domain::{IndexCode, KstDate};
use script::exec::{Column, MarketColumns};
use script::plan::CrossKind;

use crate::api::{ExcludeKind, Market};
use crate::backtest_run::{Columns, columns, date_of, domain_period};
use crate::compute_gate::Stop;
use crate::screener::memory::{Edition, PeriodBars};

pub(crate) struct Prepared<'e> {
    edition: &'e Edition,
    market_needed: bool,
    pub(crate) bars: &'e PeriodBars,
    pub(crate) calendar: Vec<backtest::Date>,
    pub(crate) codes: Vec<String>,
    pub(crate) stocks: Vec<usize>,
    pub(crate) sale_taxed: Vec<bool>,
    pub(crate) boards: Vec<backtest::Board>,
    base_last: Vec<KstDate>,
    higher: Vec<Higher<'e>>,
}

struct Higher<'e> {
    period: script::program::Period,
    bars: &'e PeriodBars,
    last: Vec<KstDate>,
}

pub(crate) struct MarketData {
    kospi: Vec<f64>,
    kosdaq: Vec<f64>,
    market_cap: Vec<f64>,
    program_net: Vec<f64>,
    whale_net: Vec<f64>,
    vi_count: Vec<f64>,
}

impl MarketData {
    fn of(edition: &Edition, stock: usize, cells: &[u32], last: &[KstDate], close: &[f64]) -> MarketData {
        let index = |code: IndexCode| index_closes(edition, code, last, cells.iter().map(|&c| c as usize));
        let shares = edition.listed_shares(stock).map_or(f64::NAN, |s| s as f64);
        let micro = edition.micro(stock);
        let mut sums: [Vec<f64>; 3] = std::array::from_fn(|_| Vec::with_capacity(cells.len()));
        let mut at = 0;
        for &c in cells {
            let end = last[c as usize];
            let start = (c as usize).checked_sub(1).map(|p| last[p]);
            while at < micro.len() && start.is_some_and(|s| micro[at].0 <= s) {
                at += 1;
            }
            let mut total = [f64::NAN; 3];
            while at < micro.len() && micro[at].0 <= end {
                for (k, slot) in total.iter_mut().enumerate() {
                    let v = micro[at].1[k];
                    if !v.is_nan() {
                        *slot = if slot.is_nan() { v } else { *slot + v };
                    }
                }
                at += 1;
            }
            for (k, column) in sums.iter_mut().enumerate() {
                column.push(total[k]);
            }
        }
        let [program_net, whale_net, vi_count] = sums;
        MarketData { kospi: index(IndexCode::KOSPI), kosdaq: index(IndexCode::KOSDAQ), market_cap: close.iter().map(|c| c * shares).collect(), program_net, whale_net, vi_count }
    }

    fn view(&self) -> MarketColumns<'_> {
        MarketColumns { kospi: &self.kospi, kosdaq: &self.kosdaq, market_cap: &self.market_cap, program_net: &self.program_net, whale_net: &self.whale_net, vi_count: &self.vi_count }
    }
}

pub(crate) struct StockData {
    pub(crate) columns: Columns,
    market: Option<MarketData>,
    frames: Vec<FrameData>,
}

struct FrameData {
    period: script::program::Period,
    columns: Columns,
    market: Option<MarketData>,
    visible: Vec<Option<u32>>,
}

impl StockData {
    pub(crate) fn frames(&self) -> Vec<FrameInput<'_>> {
        self.frames
            .iter()
            .map(|f| {
                let c = &f.columns;
                FrameInput { period: f.period, open: &c.open, high: &c.high, low: &c.low, close: &c.close, volume: &c.volume, value: &c.value, market: f.market.as_ref().map(MarketData::view), visible: &f.visible }
            })
            .collect()
    }
}

fn kind_of(name: &str) -> Option<ExcludeKind> {
    Some(match name {
        "etf" => ExcludeKind::Etf,
        "etn" => ExcludeKind::Etn,
        "spac" => ExcludeKind::Spac,
        "reit" => ExcludeKind::Reit,
        "preferred" => ExcludeKind::Preferred,
        "infrastructure" => ExcludeKind::Infrastructure,
        "mutual_fund" => ExcludeKind::MutualFund,
        _ => return None,
    })
}

fn market_name(market: Market) -> &'static str {
    match market {
        Market::Kospi => "kospi",
        Market::Kosdaq => "kosdaq",
    }
}

pub(crate) fn in_universe(edition: &Edition, strategy: &Strategy, stock: usize) -> bool {
    let Some(universe) = &strategy.rules().universe else { return true };
    let Some((market, kinds)) = edition.stock_kind(stock) else { return false };
    let excluded = universe.exclude.iter().filter_map(|k| kind_of(k)).any(|kind| kinds & (1 << kind as u16) != 0);
    universe.markets.iter().any(|m| m == market_name(market)) && !excluded
}

pub(crate) fn prepare<'e>(edition: &'e Edition, strategy: &Strategy) -> Option<Prepared<'e>> {
    let period = domain_period(strategy.rules().period)?;
    let bars = edition.period_bars(period)?;
    let base_last = edition.cell_last_days(period);
    let calendar = base_last.iter().copied().map(date_of).collect();
    let codes: Vec<String> = edition.stock_codes().map(|c| c.as_str().to_string()).collect();
    let stocks = (0..codes.len()).filter(|&s| !bars.range(s).is_empty() && in_universe(edition, strategy, s)).collect();
    let mut higher = Vec::new();
    for period in strategy.periods() {
        let domain = domain_period(period)?;
        higher.push(Higher { period, bars: edition.period_bars(domain)?, last: edition.cell_last_days(domain) });
    }
    let exempt = (1u16 << ExcludeKind::Etf as u16) | (1u16 << ExcludeKind::Etn as u16);
    let sale_taxed = (0..codes.len()).map(|s| edition.stock_kind(s).is_none_or(|(_, kinds)| kinds & exempt == 0)).collect();
    let boards = (0..codes.len())
        .map(|s| match edition.stock_kind(s) {
            Some((_, kinds)) if kinds & exempt != 0 => backtest::Board::Etf,
            Some((Market::Kosdaq, _)) => backtest::Board::Kosdaq,
            _ => backtest::Board::Kospi,
        })
        .collect();
    let market_needed = strategy.program().series_used().iter().any(|f| f.is_market());
    Some(Prepared { edition, market_needed, bars, calendar, codes, stocks, sale_taxed, boards, base_last, higher })
}

fn index_closes(edition: &Edition, code: IndexCode, last: &[KstDate], cells: impl IntoIterator<Item = usize>) -> Vec<f64> {
    let (days, code) = (edition.calendar(), code.as_str());
    let mut through = 0;
    cells
        .into_iter()
        .map(|c| {
            while through < days.len() && days[through] <= last[c] {
                through += 1;
            }
            let after = c.checked_sub(1).map(|p| last[p]);
            days[..through].iter().rev().take_while(|d| after.is_none_or(|a| **d > a)).find_map(|&d| edition.index_close(code, d)).unwrap_or(f64::NAN)
        })
        .collect()
}

pub(crate) fn visible(base_cells: &[u32], base_last: &[KstDate], higher_cells: &[u32], higher_last: &[KstDate]) -> Vec<Option<u32>> {
    let mut finished = 0usize;
    base_cells
        .iter()
        .map(|&cell| {
            let day = base_last[cell as usize];
            while finished < higher_cells.len() && higher_last[higher_cells[finished] as usize] < day {
                finished += 1;
            }
            finished.checked_sub(1).map(|at| at as u32)
        })
        .collect()
}

impl Prepared<'_> {
    pub(crate) fn index_closes(&self, code: IndexCode, cells: std::ops::Range<usize>) -> Vec<f64> {
        index_closes(self.edition, code, &self.base_last, cells)
    }

    pub(crate) fn days(&self, stock: usize) -> &[u32] {
        self.bars.cells(self.bars.range(stock))
    }

    pub(crate) fn data(&self, stock: usize) -> StockData {
        let range = self.bars.range(stock);
        let base_cells = self.bars.cells(range.clone());
        let frames = self
            .higher
            .iter()
            .map(|h| {
                let hrange = h.bars.range(stock);
                let shown = visible(base_cells, &self.base_last, h.bars.cells(hrange.clone()), &h.last);
                let c = columns(h.bars, hrange.clone());
                let market = self.market_needed.then(|| MarketData::of(self.edition, stock, h.bars.cells(hrange), &h.last, &c.close));
                FrameData { period: h.period, columns: c, market, visible: shown }
            })
            .collect();
        let c = columns(self.bars, range);
        let market = self.market_needed.then(|| MarketData::of(self.edition, stock, base_cells, &self.base_last, &c.close));
        StockData { columns: c, market, frames }
    }

    pub(crate) fn stock<'a>(&'a self, stock: usize, data: &'a StockData) -> Stock<'a> {
        let c = &data.columns;
        Stock { code: &self.codes[stock], days: self.days(stock), open: &c.open, high: &c.high, low: &c.low, close: &c.close, volume: &c.volume, value: &c.value, market: data.market.as_ref().map(MarketData::view), blocked: None, day_numbers: None }
    }
}

pub(crate) fn parallel<T: Send>(items: &[usize], should_stop: &(dyn Fn() -> Option<Stop> + Sync), work: impl Fn(usize) -> T + Sync) -> Result<Vec<T>, Stop> {
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, 8);
    let chunk = items.len().div_ceil(workers).max(1);
    let stop_seen = AtomicBool::new(false);
    let results: Vec<Option<Vec<T>>> = std::thread::scope(|scope| {
        let handles: Vec<_> = items
            .chunks(chunk)
            .map(|part| {
                let (stop_seen, work) = (&stop_seen, &work);
                scope.spawn(move || {
                    let mut out = Vec::with_capacity(part.len());
                    for &item in part {
                        if stop_seen.load(Ordering::Relaxed) || should_stop().is_some() {
                            stop_seen.store(true, Ordering::Relaxed);
                            return None;
                        }
                        out.push(work(item));
                    }
                    Some(out)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().ok().flatten()).collect()
    });
    if let Some(stop) = should_stop() {
        return Err(stop);
    }
    let mut all = Vec::with_capacity(items.len());
    for part in results {
        all.extend(part.ok_or(Stop::Cancelled)?);
    }
    Ok(all)
}

pub(crate) fn cross_columns(prepared: &Prepared, strategy: &Strategy, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<Vec<Column>>, Stop> {
    let nodes = strategy.cross_nodes();
    let phase: Vec<(Option<CrossValues>, Vec<f64>)> = parallel(&prepared.stocks, should_stop, |s| {
        let data = prepared.data(s);
        let values = strategy.cross_values(&prepared.stock(s, &data), &data.frames()).ok();
        (values, data.columns.volume)
    })?;
    let blank: Vec<Vec<f64>> = prepared.stocks.iter().map(|&s| vec![f64::NAN; prepared.days(s).len()]).collect();
    let counts = strategy.cross_n();
    let mut per_stock: Vec<Vec<Column>> = prepared.stocks.iter().map(|_| Vec::with_capacity(nodes.len())).collect();
    for (k, node) in nodes.iter().enumerate() {
        let inputs: Vec<CrossInput> = prepared
            .stocks
            .iter()
            .enumerate()
            .map(|(i, &s)| {
                let (values, volume) = &phase[i];
                CrossInput {
                    code: &prepared.codes[s],
                    days: prepared.days(s),
                    volume,
                    values: values.as_ref().map_or(&blank[i], |v| &v.values[k]),
                    eligible: values.as_ref().and_then(|v| v.eligible.as_deref()),
                }
            })
            .collect();
        match node.kind {
            CrossKind::Top { .. } => {
                let n = counts.get(k).copied().flatten().unwrap_or(0);
                for (i, column) in rank_top(&inputs, n).into_iter().enumerate() {
                    per_stock[i].push(Column::Condition(column));
                }
            }
            CrossKind::Pct => {
                for (i, column) in rank_pct(&inputs).into_iter().enumerate() {
                    per_stock[i].push(Column::Series(column));
                }
            }
        }
    }
    Ok(per_stock)
}

pub(crate) fn compute_signals(prepared: &Prepared<'_>, strategy: &Strategy, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<(usize, backtest::Signals)>, Stop> {
    let provided = if strategy.has_cross() { Some(cross_columns(prepared, strategy, should_stop)?) } else { None };
    let order: Vec<usize> = (0..prepared.stocks.len()).collect();
    let signals: Vec<(usize, Result<backtest::Signals, backtest::StrategyError>)> = parallel(&order, should_stop, |i| {
        let s = prepared.stocks[i];
        let data = prepared.data(s);
        let cross = provided.as_ref().map_or(&[][..], |p| p[i].as_slice());
        (s, strategy.signals_in(&prepared.stock(s, &data), &data.frames(), cross))
    })?;
    Ok(signals.into_iter().filter_map(|(s, out)| out.ok().map(|sig| (s, sig))).collect())
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;
    use std::sync::Arc;

    use domain::{StockCode, Weekday};

    use super::*;
    use crate::backtest_run::compute;
    use crate::backtest_run::tests::{market, open_days};
    use crate::kiwoom::wire::ScreenerListing;

    fn strategy(source: &str) -> Strategy {
        Strategy::new(script::compile(source).unwrap()).unwrap()
    }

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[test]
    fn a_higher_bar_shows_from_the_first_lower_bar_after_its_last_day() {
        let days: Vec<KstDate> = (2..=13).map(|d| day(2026, 11, d)).filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)).collect();
        let weeks = [day(2026, 11, 6), day(2026, 11, 13)];
        let base_cells: Vec<u32> = (0..days.len() as u32).collect();
        let shown = visible(&base_cells, &days, &[0, 1], &weeks);
        assert_eq!(shown, [None, None, None, None, None, Some(0), Some(0), Some(0), Some(0), Some(0)], "11-06(금)에는 그 주가 아직 안 보이고 11-09(월)부터 보인다");
        let skipped = visible(&base_cells, &days, &[1], &weeks);
        assert_eq!(skipped.iter().filter(|v| v.is_some()).count(), 0, "그 종목의 첫 주봉이 둘째 주면 그 주가 끝나기 전까지는 없다");
    }

    #[test]
    fn rank_top_picks_the_top_of_the_stocks_listed_and_traded_each_day() {
        let days = open_days(day(2024, 1, 2), 120);
        let (_dir, store) = market(9, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let strategy = strategy("buy(when=rank_top(close, 3))\n");
        let prepared = prepare(&edition, &strategy).unwrap();
        let never = || None;
        let columns = cross_columns(&prepared, &strategy, &never).unwrap();
        let mut by_day: std::collections::BTreeMap<u32, Vec<(f64, &str, bool)>> = Default::default();
        for (i, &s) in prepared.stocks.iter().enumerate() {
            let data = prepared.data(s);
            let Column::Condition(top) = &columns[i][0] else { panic!() };
            for (k, &cell) in prepared.days(s).iter().enumerate() {
                if data.columns.volume[k] > 0.0 {
                    by_day.entry(cell).or_default().push((data.columns.close[k], prepared.codes[s].as_str(), top[k]));
                } else {
                    assert!(!top[k], "거래량 0인 날은 순위에 들지 않는다");
                }
            }
        }
        assert!(by_day.len() > 100);
        for (cell, mut stocks) in by_day {
            stocks.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));
            let picked: Vec<bool> = stocks.iter().map(|s| s.2).collect();
            let expected: Vec<bool> = (0..stocks.len()).map(|k| k < 3).collect();
            assert_eq!(picked, expected, "{cell}일");
        }
        let result = compute(&edition, &strategy, &never).unwrap();
        assert!(result.trade_count > 0);
    }

    #[test]
    fn the_universe_filters_markets_kinds_and_bars() {
        let days = open_days(day(2024, 1, 2), 260);
        let (_dir, store) = market(6, &days);
        let codes: Vec<StockCode> = (0..6).map(|i| StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect();
        let listing: Vec<ScreenerListing> = codes
            .iter()
            .enumerate()
            .map(|(i, &code)| ScreenerListing {
                code,
                name: format!("가상{i}"),
                listed_on: Some(days[0]),
                excludable_as: if i == 1 { vec![ExcludeKind::Etf] } else { vec![] },
                market: if i == 0 { Market::Kosdaq } else { Market::Kospi },
                listed_shares: NonZeroU64::new(1_000_000),
            })
            .collect();
        store.replace_listing(&listing).unwrap();
        let edition = Edition::load(&store).unwrap();
        let never = || None;
        let base = "buy(when=close > shift(close, 1))\nsell(when=close < shift(close, 1))\n";
        let stocks = |prefix: &str| compute(&edition, &strategy(&format!("{prefix}{base}")), &never).unwrap().stocks;
        assert_eq!(stocks(""), 6, "universe를 쓰지 않으면 거르지 않는다");
        assert_eq!(stocks("universe()\n"), 5, "기본 exclude는 etf·spac");
        assert_eq!(stocks("universe(markets=\"kosdaq\")\n"), 1);
        assert_eq!(stocks("universe(markets=\"kospi\", exclude=\"\")\n"), 5);
        let none = compute(&edition, &strategy(&format!("universe(where=close > 1e12)\n{base}")), &never).unwrap();
        assert_eq!(none.trade_count, 0, "where가 참인 봉에서만 산다");
    }

    #[test]
    fn tf_runs_over_the_edition_and_a_sweep_cell_of_a_ranked_code_equals_a_single_run() {
        let days = open_days(day(2024, 1, 2), 300);
        let (_dir, store) = market(8, &days);
        let edition = Edition::load(&store).unwrap();
        let never = || None;
        let weekly = strategy("buy(when=close > tf(\"1W\", sma(close, 4)))\nsell(when=close < tf(\"1W\", sma(close, 2)))\nplot(tf(\"1W\", close), \"지난주 종가\")\n");
        let result = compute(&edition, &weekly, &never).unwrap();
        assert!(result.trade_count > 0, "{result:?}");
        let traced = crate::backtest_run::trace(&edition, &weekly, "300000", &never).ok().unwrap();
        assert!(traced.plots[0].values.iter().flatten().count() > 100);
        let source = "k = param(2, 1, 3, step=1)\nbuy(when=rank_top(roc(close, 10), k), rank=roc(close, 10))\ntime_stop(5)\n";
        let program = script::compile(source).unwrap();
        let (_, _, cells) = crate::backtest_sweep::cells(&program, 0, None).unwrap();
        let outcomes = crate::backtest_sweep::run_batch(&edition, &program, &cells, crate::backtest_sweep::SweepSegment::All, &never).unwrap();
        for (cell, outcome) in cells.iter().zip(outcomes) {
            let single = compute(&edition, &Strategy::with_params(program.clone(), &cell.params).unwrap(), &never).unwrap();
            assert_eq!(outcome.unwrap(), single.metrics);
        }
    }

    #[test]
    fn position_rules_run_over_the_edition() {
        let days = open_days(day(2024, 1, 2), 300);
        let (_dir, store) = market(8, &days);
        let edition = Edition::load(&store).unwrap();
        let never = || None;
        let source = "buy(when=close > shift(close, 1), rank=roc(close, 10), max_positions=4, size=size_volatility(20))\nadd_position(when=close > shift(close, 1) * 1.02, size=0.5)\ntake_profit(5, portion=0.5)\ntake_profit(12)\nrebalance(every=\"monthly\", hold=close > sma(close, 10))\n";
        let result = compute(&edition, &strategy(source), &never).unwrap();
        assert!(result.trade_count > 10, "{result:?}");
        assert!(result.trades.iter().any(|t| t.reason == Some(crate::backtest_run::BacktestExitReason::Rebalance)), "리밸런싱 청산이 나온다");
        let risk = compute(&edition, &strategy("buy(when=close > shift(close, 1), max_positions=3, size=size_risk(1, atr(14)))\ntime_stop(5)\n"), &never).unwrap();
        assert!(risk.trade_count > 0);
    }
}
