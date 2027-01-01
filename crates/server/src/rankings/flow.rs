use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::State;
use axum::response::Json;
use axum::routing::post;
use axum::{Extension, Router};
use domain::{KstTime, Market, StockCode, Symbol, SymbolInfo, Venue};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{hidden_by, managed_stocks};
use crate::api::{Excludes, KstDate, MinTradeAmount, Ranking, RankingMarket, SymbolCode, TradingSession};
use crate::collected_host::CollectedHost;
use crate::http::AppState;
use crate::market_source::rankings::condition_key;
use crate::shared_data::{CELL_MINUTES, MinuteCells, SharedData};
use crate::symbols::Directory;
use crate::user_routes::read_json;
use crate::watch_day::{is_shown_day, minute_venue};

pub const FLOW_TOP: usize = 30;
pub const FLOW_DEPTH: usize = 40;
const FRESH_SECS: i64 = 30;
const REQUEST_LIMIT: usize = 4 * 1024;
const WON_PER_MILLION: u64 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RankingFlowRequest {
    pub ranking: Ranking,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RankingFlowLine {
    pub symbol: SymbolCode,
    pub name: String,
    pub change_rate: f64,
    pub ranks: Vec<u8>,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RankingFlowPage {
    pub date: Option<KstDate>,
    pub start_minute: u16,
    pub cell_minutes: u16,
    pub top: u8,
    pub lines: Vec<RankingFlowLine>,
}

#[derive(Debug, Default)]
pub struct RankingFlowBook {
    pages: Mutex<HashMap<String, (i64, Arc<RankingFlowPage>)>>,
}

impl RankingFlowBook {
    fn page(&self, key: String, now: KstTime, build: impl FnOnce() -> RankingFlowPage) -> Arc<RankingFlowPage> {
        let mut pages = self.pages.lock().unwrap_or_else(|e| e.into_inner());
        pages.retain(|_, (built_at, _)| (0..FRESH_SECS).contains(&(now.unix() - *built_at)));
        pages.entry(key).or_insert_with(|| (now.unix(), Arc::new(build()))).1.clone()
    }
}

pub(super) fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/rankings/flow", post(flow::<H>)).layer(Extension(Arc::new(RankingFlowBook::default())))
}

async fn flow<H: CollectedHost>(State(st): State<Arc<H>>, Extension(book): Extension<Arc<RankingFlowBook>>, body: Body) -> Result<Json<Arc<RankingFlowPage>>, H::Failure> {
    st.answer(async {
        let request: RankingFlowRequest = read_json(body, REQUEST_LIMIT, "순위 흐름 요청 본문").await?;
        let now = st.clock().now();
        let trades_today = crate::calendar::is_trading_day_async(st.collector_paths(), now.kst_date()).await;
        let directory = match st.listing() {
            Some(directory) => directory,
            None => st.source_reads().directory().await?,
        };
        Ok(flow_from(&book, st.services().shared_data, &directory, now, trades_today, &request))
    })
    .await
    .map(Json)
}

fn flow_from(book: &RankingFlowBook, data: &SharedData, directory: &Directory, now: KstTime, trades_today: bool, request: &RankingFlowRequest) -> Arc<RankingFlowPage> {
    let empty = RankingFlowPage { date: None, start_minute: 0, cell_minutes: CELL_MINUTES, top: FLOW_TOP as u8, lines: Vec::new() };
    let Some(wanted) = Wanted::of(request.ranking) else { return Arc::new(empty) };
    let Some(day) = data.minutes.day().filter(|day| is_shown_day(*day, now, trades_today)) else { return Arc::new(empty) };
    let key = format!("{}:{}", day.yyyymmdd(), condition_key(&request.ranking));
    book.page(key, now, || {
        let bases = wanted.base_prices(data, &day.yyyymmdd());
        let managed = if wanted.exclude_managed { managed_stocks(directory) } else { HashSet::new() };
        let stocks: Vec<Stock<'_>> = data
            .minutes
            .stock_cells(day, minute_venue(wanted.venue))
            .into_iter()
            .filter_map(|(code, cells)| {
                let info = directory.get(Symbol::Stock(code)).filter(|info| wanted.accepts(info) && !managed.contains(&code))?;
                Some(Stock { info, base_won: *bases.get(&code)?, cells })
            })
            .collect();
        let (start_minute, lines) = lines_of(&stocks, wanted.measure, wanted.min_traded_won);
        RankingFlowPage { date: Some(KstDate(day)), start_minute, lines, ..empty }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Measure {
    TradedWon,
    Volume,
    Rise,
    Fall,
}

struct Wanted {
    measure: Measure,
    market: RankingMarket,
    venue: Venue,
    excludes: Excludes,
    exclude_managed: bool,
    min_traded_won: u64,
}

impl Wanted {
    fn of(ranking: Ranking) -> Option<Wanted> {
        let (measure, market, venue, excludes, exclude_managed, min_trade_amount) = match ranking {
            Ranking::TradeAmount { market, venue, excludes, exclude_managed } => (Measure::TradedWon, market, venue, excludes, exclude_managed, MinTradeAmount::Any),
            Ranking::TradeVolume { market, venue, session: TradingSession::All, excludes, exclude_managed } => (Measure::Volume, market, venue, excludes, exclude_managed, MinTradeAmount::Any),
            Ranking::Gainers { market, venue, include_limit: true, min_trade_amount, excludes, exclude_managed } => (Measure::Rise, market, venue, excludes, exclude_managed, min_trade_amount),
            Ranking::Losers { market, venue, include_limit: true, min_trade_amount, excludes, exclude_managed } => (Measure::Fall, market, venue, excludes, exclude_managed, min_trade_amount),
            _ => return None,
        };
        let min_traded_won = match min_trade_amount {
            MinTradeAmount::Any => 0,
            MinTradeAmount::AtLeast100Million => 100 * WON_PER_MILLION,
            MinTradeAmount::AtLeast1Billion => 1_000 * WON_PER_MILLION,
            MinTradeAmount::AtLeast10Billion => 10_000 * WON_PER_MILLION,
        };
        Some(Wanted { measure, market, venue: venue.into(), excludes, exclude_managed, min_traded_won })
    }

    fn accepts(&self, info: &SymbolInfo) -> bool {
        let in_market = match self.market {
            RankingMarket::All => true,
            RankingMarket::Kospi => info.market == Market::Kospi,
            RankingMarket::Kosdaq => info.market == Market::Kosdaq,
        };
        in_market && !hidden_by(self.excludes, info.kind)
    }

    fn base_prices(&self, data: &SharedData, day: &str) -> HashMap<StockCode, u64> {
        let Some(loaded) = data.snapshot(self.venue).current().filter(|loaded| loaded.header.observation_date == day) else { return HashMap::new() };
        loaded.body.stocks.iter().filter(|row| row.base_won > 0).filter_map(|row| Some((StockCode::parse(&row.code).ok()?, row.base_won))).collect()
    }
}

struct Stock<'a> {
    info: &'a SymbolInfo,
    base_won: u64,
    cells: Arc<MinuteCells>,
}

#[derive(Debug, Clone, Copy)]
struct Progress {
    next_cell: usize,
    close: f64,
    traded_won: u64,
    volume: u64,
}

fn rate(close: f64, base_won: u64) -> f64 {
    ((close / base_won as f64 - 1.0) * 10_000.0).round() / 100.0
}

fn lines_of(stocks: &[Stock<'_>], measure: Measure, min_traded_won: u64) -> (u16, Vec<RankingFlowLine>) {
    let Some(start) = stocks.iter().filter_map(|stock| stock.cells.cells.first()).map(|cell| cell.start_minute).min() else { return (0, Vec::new()) };
    let end = stocks.iter().filter_map(|stock| stock.cells.cells.last()).map(|cell| cell.start_minute).max().unwrap_or(start);
    let slots = usize::from((end - start) / CELL_MINUTES) + 1;
    let mut progress = vec![Progress { next_cell: 0, close: 0.0, traded_won: 0, volume: 0 }; stocks.len()];
    let mut placed: HashMap<usize, (Vec<u8>, Vec<f64>)> = HashMap::new();
    for (slot, minute) in (start..=end).step_by(usize::from(CELL_MINUTES)).enumerate() {
        let mut standing: Vec<(f64, usize)> = Vec::with_capacity(stocks.len());
        for (index, (stock, so_far)) in stocks.iter().zip(&mut progress).enumerate() {
            while let Some(cell) = stock.cells.cells.get(so_far.next_cell).filter(|cell| cell.start_minute <= minute) {
                so_far.close = cell.close;
                so_far.traded_won += cell.traded_won;
                so_far.volume += cell.volume;
                so_far.next_cell += 1;
            }
            if so_far.next_cell > 0 && so_far.traded_won >= min_traded_won {
                standing.push((value_of(measure, stock, so_far), index));
            }
        }
        let place = |(value, index): &(f64, usize)| (Reverse(ordered(if measure == Measure::Fall { -value } else { *value })), stocks[*index].info.symbol);
        if standing.len() > FLOW_DEPTH {
            standing.select_nth_unstable_by_key(FLOW_DEPTH, place);
            standing.truncate(FLOW_DEPTH);
        }
        standing.sort_unstable_by_key(place);
        for (rank, (value, index)) in (1u8..).zip(standing) {
            let (ranks, values) = placed.entry(index).or_insert_with(|| (vec![0; slots], vec![0.0; slots]));
            ranks[slot] = rank;
            values[slot] = value;
        }
    }
    let mut lines: Vec<RankingFlowLine> = placed
        .into_iter()
        .filter(|(_, (ranks, _))| ranks.iter().any(|rank| (1..=FLOW_TOP).contains(&usize::from(*rank))))
        .map(|(index, (ranks, values))| {
            let stock = &stocks[index];
            RankingFlowLine { symbol: SymbolCode(stock.info.symbol.as_wire()), name: stock.info.name.clone(), change_rate: rate(progress[index].close, stock.base_won), ranks, values }
        })
        .collect();
    lines.sort_by(|a, b| a.symbol.0.cmp(&b.symbol.0));
    (start, lines)
}

fn value_of(measure: Measure, stock: &Stock<'_>, so_far: &Progress) -> f64 {
    match measure {
        Measure::TradedWon => so_far.traded_won as f64,
        Measure::Volume => so_far.volume as f64,
        Measure::Rise | Measure::Fall => rate(so_far.close, stock.base_won),
    }
}

fn ordered(value: f64) -> i64 {
    (value * 100.0).round() as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_data::MinuteCell;
    use domain::SymbolKind;

    fn info(code: &str) -> SymbolInfo {
        SymbolInfo { symbol: Symbol::Stock(StockCode::parse(code).unwrap()), name: format!("가상{code}"), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }
    }

    fn stock<'a>(info: &'a SymbolInfo, cells: &[(u16, f64, u64)]) -> Stock<'a> {
        let cells = cells.iter().map(|&(start_minute, close, traded_won)| MinuteCell { start_minute, close, traded_won, volume: traded_won / 10 }).collect();
        Stock { info, base_won: 100, cells: Arc::new(MinuteCells { cells, last_sec: 0 }) }
    }

    fn ranks(lines: &[RankingFlowLine]) -> Vec<(&str, &[u8])> {
        lines.iter().map(|line| (line.symbol.0.as_str(), line.ranks.as_slice())).collect()
    }

    #[test]
    fn amounts_add_up_so_a_late_burst_passes_a_steady_leader() {
        let (steady, late) = (info("000001"), info("000002"));
        let stocks = [stock(&steady, &[(540, 101.0, 500), (545, 101.0, 100)]), stock(&late, &[(550, 110.0, 900)])];
        let (start, lines) = lines_of(&stocks, Measure::TradedWon, 0);
        assert_eq!(start, 540);
        assert_eq!(ranks(&lines), [("000001", &[1, 1, 2][..]), ("000002", &[0, 0, 1][..])]);
        assert_eq!((lines[0].values.clone(), lines[1].change_rate), (vec![500.0, 600.0, 600.0], 10.0));
    }

    #[test]
    fn falls_rank_the_lowest_rate_first_and_small_trades_wait_for_the_minimum() {
        let (deep, shallow) = (info("000001"), info("000002"));
        let stocks = [stock(&deep, &[(540, 80.0, 10), (545, 80.0, 90)]), stock(&shallow, &[(540, 95.0, 100)])];
        let (_, lines) = lines_of(&stocks, Measure::Fall, 100);
        assert_eq!(ranks(&lines), [("000001", &[0, 1][..]), ("000002", &[1, 2][..])]);
        let (_, lines) = lines_of(&stocks, Measure::Rise, 100);
        assert_eq!(ranks(&lines), [("000001", &[0, 2][..]), ("000002", &[1, 1][..])]);
    }

    #[test]
    fn only_stocks_that_reached_the_top_are_kept_and_deep_places_are_blank() {
        let infos: Vec<SymbolInfo> = (1..=45).map(|n| info(&format!("{n:06}"))).collect();
        let stocks: Vec<Stock<'_>> = infos.iter().zip(1u64..).map(|(info, n)| stock(info, &[(540, 100.0, 1_000 - n), (545, 100.0, if n == 45 { 5_000 } else { 1 })])).collect();
        let (_, lines) = lines_of(&stocks, Measure::TradedWon, 0);
        assert_eq!(lines.len(), FLOW_TOP + 1);
        assert_eq!(lines.last().map(|line| line.ranks.clone()), Some(vec![0, 1]));
    }

    #[test]
    fn rankings_without_a_past_have_no_flow() {
        let excludes = Excludes { etf_etn: true, preferred: false };
        let venue = crate::api::Venue::Combined;
        assert!(Wanted::of(Ranking::Turnover { market: RankingMarket::All, venue, excludes, exclude_managed: false }).is_none());
        assert!(Wanted::of(Ranking::TradeVolume { market: RankingMarket::All, venue, session: TradingSession::Regular, excludes, exclude_managed: false }).is_none());
        assert!(Wanted::of(Ranking::TradeAmount { market: RankingMarket::All, venue, excludes, exclude_managed: false }).is_some());
    }

    #[test]
    fn a_page_is_shared_until_it_ages_out() {
        let book = RankingFlowBook::default();
        let page = |start_minute| RankingFlowPage { date: None, start_minute, cell_minutes: CELL_MINUTES, top: 30, lines: Vec::new() };
        let at = |second| crate::clock::kst(domain::KstDate::new(2026, 12, 30).unwrap(), 9, 0, second);
        assert_eq!(book.page("a".into(), at(0), || page(1)).start_minute, 1);
        assert_eq!(book.page("a".into(), at(29), || page(2)).start_minute, 1);
        assert_eq!(book.page("a".into(), at(30), || page(3)).start_minute, 3);
    }
}
