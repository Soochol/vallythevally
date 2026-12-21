use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use domain::{KstTime, Symbol, Venue};

use crate::api::{Quote, QuoteSource, SymbolCode, UnixSeconds};
use crate::quotes::{effective_venue, exchange_trades_at};
use crate::shared_data::{Loaded, SharedData, SnapshotBody, SnapshotRow};
use crate::symbols::Directory;

struct Boards {
    loaded: [Option<Arc<Loaded<SnapshotBody>>>; 3],
}

impl Boards {
    fn of(data: &SharedData) -> Boards {
        Boards { loaded: Venue::ALL.map(|venue| data.snapshot(venue).current()) }
    }

    fn at(&self, venue: Venue) -> Option<&Arc<Loaded<SnapshotBody>>> {
        self.loaded[Venue::ALL.iter().position(|v| *v == venue).expect("모든 거래소가 ALL에 있다")].as_ref()
    }
}

fn stock_quote(symbol: Symbol, venue: Venue, row: &SnapshotRow, as_of: i64) -> Quote {
    let change = row.current_won as f64 - row.base_won as f64;
    let present = |won: u64| (won > 0).then_some(won as f64);
    Quote {
        symbol: SymbolCode(symbol.as_wire()),
        price: row.current_won as f64,
        change,
        change_rate: if row.base_won == 0 { 0.0 } else { change / row.base_won as f64 * 100.0 },
        volume: row.volume,
        t: UnixSeconds(row.traded_at.unwrap_or(as_of)),
        source: QuoteSource::Polled,
        venue: Some(venue.into()),
        traded_million_won: Some(row.traded_million_won),
        open: present(row.open_won),
        high: present(row.high_won),
        low: present(row.low_won),
    }
}

type StockRows<'a> = Vec<(Venue, i64, HashMap<&'a str, &'a SnapshotRow>)>;

fn stock_rows(boards: &Boards, usable: impl Fn(Venue, &Loaded<SnapshotBody>) -> bool) -> StockRows<'_> {
    Venue::ALL
        .iter()
        .filter_map(|venue| boards.at(*venue).filter(|loaded| usable(*venue, loaded)).map(|loaded| (*venue, loaded.header.as_of, loaded.body.stocks.iter().rev().map(|row| (row.code.as_str(), row)).collect())))
        .collect()
}

fn stock_of(rows: &StockRows<'_>, symbol: Symbol, requested: Venue, directory: Option<&Directory>) -> Option<(Quote, i64)> {
    let Symbol::Stock(code) = symbol else { return None };
    let nxt_enabled = directory.and_then(|d| d.get(symbol)).is_some_and(|info| info.nxt_enabled);
    let venue = effective_venue(requested, nxt_enabled);
    let (_, as_of, by_code) = rows.iter().find(|(v, _, _)| *v == venue)?;
    let row = by_code.get(code.as_str())?;
    Some((stock_quote(symbol, venue, row, *as_of), *as_of))
}

fn current_enough(loaded: &Loaded<SnapshotBody>, venue: Venue, now: KstTime, stale_limit: Duration) -> bool {
    let as_of = loaded.header.as_of;
    let within_limit = now.unix() - as_of <= stale_limit.as_secs() as i64;
    KstTime::from_unix(as_of).kst_date() == now.kst_date() && (within_limit || !exchange_trades_at(venue, now.kst_time_of_day()))
}

pub(crate) fn current_stock_quotes(data: &SharedData, wanted: &[Symbol], requested: Venue, directory: Option<&Directory>, now: KstTime, stale_limit: Duration) -> HashMap<Symbol, Quote> {
    let boards = Boards::of(data);
    let rows = stock_rows(&boards, |venue, loaded| current_enough(loaded, venue, now, stale_limit));
    wanted.iter().filter_map(|symbol| stock_of(&rows, *symbol, requested, directory).map(|(quote, _)| (*symbol, quote))).collect()
}

pub(super) fn snapshot_ready_for(data: &SharedData, symbol: Symbol, requested: Venue, directory: Option<&Directory>) -> bool {
    match symbol {
        Symbol::Stock(_) => {
            let nxt_enabled = directory.and_then(|d| d.get(symbol)).is_some_and(|info| info.nxt_enabled);
            data.snapshot_ready(effective_venue(requested, nxt_enabled))
        }
        Symbol::Index(_) => data.any_snapshot_ready(),
    }
}

pub(super) struct SharedQuotes {
    pub quotes: HashMap<Symbol, Quote>,
    pub as_of: Option<UnixSeconds>,
}

pub(super) fn quotes(data: &SharedData, wanted: &[Symbol], requested: Venue, directory: Option<&Directory>) -> SharedQuotes {
    let boards = Boards::of(data);
    let rows = stock_rows(&boards, |_, _| true);
    let mut found = HashMap::with_capacity(wanted.len());
    let mut as_of: Option<i64> = None;
    for symbol in wanted {
        match symbol {
            Symbol::Stock(_) => {
                let Some((quote, board_as_of)) = stock_of(&rows, *symbol, requested, directory) else { continue };
                as_of = as_of.max(Some(board_as_of));
                found.insert(*symbol, quote);
            }
            Symbol::Index(code) => {
                let Some((loaded, row)) = std::iter::once(requested).chain(Venue::ALL).find_map(|venue| boards.at(venue).and_then(|loaded| loaded.body.indices.iter().find(|row| row.code == code.as_str()).map(|row| (loaded, row)))) else { continue };
                as_of = as_of.max(Some(loaded.header.as_of));
                let change = if row.change_rate > -100.0 { row.level - row.level / (1.0 + row.change_rate / 100.0) } else { 0.0 };
                found.insert(
                    *symbol,
                    Quote { symbol: SymbolCode(symbol.as_wire()), price: row.level, change, change_rate: row.change_rate, volume: 0, t: UnixSeconds(loaded.header.as_of), source: QuoteSource::Polled, venue: None, traded_million_won: None, open: None, high: None, low: None },
                );
            }
        }
    }
    SharedQuotes { quotes: found, as_of: as_of.map(UnixSeconds) }
}
