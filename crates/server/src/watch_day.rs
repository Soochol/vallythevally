use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::Router;
use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, SymbolCode};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState, venue_param};
use crate::shared_data::{CELL_MINUTES, MinuteCell, MinuteInstrument, MinuteSeries, MinuteVenue, SharedData};

pub const MAX_SYMBOLS: usize = 200;
const FIRST_TRADE_MINUTE: u16 = 8 * 60;
const RATE_DECIMALS: f64 = 100.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchDayLine {
    pub symbol: SymbolCode,
    pub start_minute: u16,
    pub rates: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchDayPage {
    pub date: Option<api::KstDate>,
    pub cell_minutes: u16,
    pub lines: Vec<WatchDayLine>,
}

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/watch/day", get(watch_day::<H>))
}

async fn watch_day<H: CollectedHost>(State(st): State<Arc<H>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<WatchDayPage>, H::Failure> {
    st.answer(async {
        let now = st.clock().now();
        let trades_today = crate::calendar::is_trading_day_async(st.collector_paths(), now.kst_date()).await;
        page_from(st.services().shared_data, now, trades_today, &q)
    })
    .await
    .map(Json)
}

fn page_from(data: &SharedData, now: KstTime, trades_today: bool, q: &HashMap<String, String>) -> Result<WatchDayPage, ApiFailure> {
    let stocks = parse_stocks(q)?;
    let venue = venue_param(q)?.unwrap_or(Venue::Combined);
    let empty = WatchDayPage { date: None, cell_minutes: CELL_MINUTES, lines: Vec::new() };
    let Some(day) = data.minutes.day().filter(|day| is_shown_day(*day, now, trades_today)) else { return Ok(empty) };
    let bases = base_prices(data, venue, day, &stocks);
    let lines = stocks
        .iter()
        .filter_map(|stock| {
            let base = *bases.get(stock)?;
            let series = MinuteSeries { symbol: stock.as_str().to_owned(), instrument: MinuteInstrument::Stock, venue: Some(minute_venue(venue)) };
            line_of(*stock, base, &data.minutes.cells(day, &series)?.cells)
        })
        .collect();
    Ok(WatchDayPage { date: Some(api::KstDate(day)), lines, ..empty })
}

pub(crate) fn is_shown_day(day: KstDate, now: KstTime, trades_today: bool) -> bool {
    let today = now.kst_date();
    day == today || (day < today && (!trades_today || now.unix() < crate::clock::kst(today, 0, 0, 0).unix() + i64::from(FIRST_TRADE_MINUTE) * 60))
}

pub(crate) fn parse_stocks(q: &HashMap<String, String>) -> Result<Vec<StockCode>, ApiFailure> {
    let mut seen = HashSet::new();
    let mut stocks = Vec::new();
    for item in q.get("symbols").map_or("", String::as_str).split(',').filter(|item| !item.is_empty()) {
        let symbol = Symbol::parse(item).map_err(|e| ApiFailure::bad_request(format!("{e}: {item}")))?;
        if let Symbol::Stock(stock) = symbol
            && seen.insert(stock)
        {
            stocks.push(stock);
        }
    }
    if stocks.len() > MAX_SYMBOLS {
        return Err(ApiFailure::bad_request(format!("종목은 한 번에 {MAX_SYMBOLS}개까지입니다")));
    }
    Ok(stocks)
}

pub(crate) fn minute_venue(venue: Venue) -> MinuteVenue {
    match venue {
        Venue::Krx => MinuteVenue::Krx,
        Venue::Nxt => MinuteVenue::Nxt,
        Venue::Combined => MinuteVenue::Combined,
    }
}

fn base_prices(data: &SharedData, venue: Venue, day: KstDate, stocks: &[StockCode]) -> HashMap<StockCode, u64> {
    let Some(loaded) = data.snapshot(venue).current().filter(|loaded| loaded.header.observation_date == day.yyyymmdd()) else { return HashMap::new() };
    let wanted: HashMap<&str, StockCode> = stocks.iter().map(|stock| (stock.as_str(), *stock)).collect();
    loaded.body.stocks.iter().filter(|row| row.base_won > 0).filter_map(|row| Some((*wanted.get(row.code.as_str())?, row.base_won))).collect()
}

fn line_of(stock: StockCode, base_won: u64, cells: &[MinuteCell]) -> Option<WatchDayLine> {
    let first = cells.first()?;
    let last = cells.last()?;
    let mut upcoming = cells.iter().peekable();
    let mut close = first.close;
    let rates = (first.start_minute..=last.start_minute)
        .step_by(usize::from(CELL_MINUTES))
        .map(|minute| {
            while let Some(cell) = upcoming.next_if(|cell| cell.start_minute <= minute) {
                close = cell.close;
            }
            ((close / base_won as f64 - 1.0) * 100.0 * RATE_DECIMALS).round() / RATE_DECIMALS
        })
        .collect();
    Some(WatchDayLine { symbol: SymbolCode(stock.as_str().to_owned()), start_minute: first.start_minute, rates })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;

    fn cell(start_minute: u16, close: f64) -> MinuteCell {
        MinuteCell { start_minute, close, traded_won: 1, volume: 1 }
    }

    fn day(d: u8) -> KstDate {
        KstDate::new(2026, 12, d).unwrap()
    }

    #[test]
    fn a_line_is_the_rate_against_the_previous_close_and_quiet_cells_keep_the_last_price() {
        let line = line_of(StockCode::parse("005930").unwrap(), 10_000, &[cell(540, 10_100.0), cell(555, 9_950.0)]).unwrap();
        assert_eq!((line.start_minute, line.rates), (540, vec![1.0, 1.0, 1.0, -0.5]));
    }

    #[test]
    fn the_last_trading_day_stays_until_trading_begins_again() {
        assert!(is_shown_day(day(30), kst(day(31), 14, 0, 0), false), "휴장일");
        assert!(is_shown_day(day(29), kst(day(30), 7, 59, 0), true), "장 시작 전");
        assert!(!is_shown_day(day(29), kst(day(30), 8, 0, 0), true), "장이 열린 뒤에는 지난 선을 보이지 않는다");
        assert!(is_shown_day(day(30), kst(day(30), 9, 0, 0), true));
    }

    #[test]
    fn indices_are_skipped_and_too_many_stocks_are_refused() {
        let ask = |symbols: String| parse_stocks(&HashMap::from([("symbols".to_owned(), symbols)]));
        assert_eq!(ask("005930,IDX:001,005930".to_owned()).unwrap().len(), 1);
        let many = (0..=MAX_SYMBOLS).map(|n| format!("{n:06}")).collect::<Vec<_>>().join(",");
        assert!(ask(many).is_err());
    }
}
