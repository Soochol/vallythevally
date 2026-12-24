use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use domain::{KstTime, Symbol, Venue};

use crate::api::{Quote, QuoteSource, SymbolCode, UnixSeconds};
use crate::quotes::{effective_venue, exchange_trades_at};
use crate::shared_data::{Loaded, SharedData, SnapshotBody, SnapshotRow};
use crate::symbols::Directory;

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

fn stock_rows(boards: &[(Venue, Option<Arc<Loaded<SnapshotBody>>>)], usable: impl Fn(Venue, &Loaded<SnapshotBody>) -> bool) -> StockRows<'_> {
    boards
        .iter()
        .filter_map(|(venue, loaded)| loaded.as_deref().filter(|loaded| usable(*venue, loaded)).map(|loaded| (*venue, loaded.header.as_of, loaded.body.stocks.iter().rev().map(|row| (row.code.as_str(), row)).collect())))
        .collect()
}

fn venue_of(symbol: Symbol, requested: Venue, directory: Option<&Directory>) -> Venue {
    let nxt_enabled = directory.and_then(|d| d.get(symbol)).is_some_and(|info| info.nxt_enabled);
    effective_venue(requested, nxt_enabled)
}

fn current_enough(loaded: &Loaded<SnapshotBody>, venue: Venue, now: KstTime, stale_limit: Duration) -> bool {
    let as_of = loaded.header.as_of;
    let within_limit = now.unix() - as_of <= stale_limit.as_secs() as i64;
    KstTime::from_unix(as_of).kst_date() == now.kst_date() && (within_limit || !exchange_trades_at(venue, now.kst_time_of_day()))
}

pub(crate) fn current_stock_quotes(data: &SharedData, wanted: &[Symbol], requested: Venue, directory: Option<&Directory>, now: KstTime, stale_limit: Duration) -> HashMap<Symbol, Quote> {
    let boards = Venue::ALL.map(|venue| (venue, data.snapshot(venue).current()));
    let rows = stock_rows(&boards, |venue, loaded| current_enough(loaded, venue, now, stale_limit));
    wanted
        .iter()
        .filter_map(|symbol| {
            let Symbol::Stock(code) = symbol else { return None };
            let venue = venue_of(*symbol, requested, directory);
            let (_, as_of, by_code) = rows.iter().find(|(v, _, _)| *v == venue)?;
            Some((*symbol, stock_quote(*symbol, venue, by_code.get(code.as_str())?, *as_of)))
        })
        .collect()
}

pub(super) fn snapshot_ready_for(data: &SharedData, symbol: Symbol, requested: Venue, directory: Option<&Directory>) -> bool {
    match symbol {
        Symbol::Stock(_) => data.price_table(venue_of(symbol, requested, directory)).is_some(),
        Symbol::Index(_) => Venue::ALL.into_iter().any(|venue| data.price_table(venue).is_some()),
    }
}

pub(super) struct SharedQuotes {
    pub quotes: HashMap<Symbol, Quote>,
    pub as_of: Option<UnixSeconds>,
}

pub(super) fn quotes(data: &SharedData, wanted: &[Symbol], requested: Venue, directory: Option<&Directory>) -> SharedQuotes {
    let tables = Venue::ALL.map(|venue| (venue, data.price_table(venue)));
    let table_of = |wanted: Venue| tables.iter().find(|(venue, _)| *venue == wanted).and_then(|(_, table)| table.as_deref());
    let mut found = HashMap::with_capacity(wanted.len());
    let mut as_of: Option<i64> = None;
    for symbol in wanted {
        match symbol {
            Symbol::Stock(code) => {
                let venue = venue_of(*symbol, requested, directory);
                let Some((table, row)) = table_of(venue).and_then(|table| table.stocks.get(code.as_str()).map(|row| (table, row))) else { continue };
                as_of = as_of.max(Some(table.as_of));
                found.insert(*symbol, stock_quote(*symbol, venue, row, table.as_of));
            }
            Symbol::Index(code) => {
                let Some((table, row)) = std::iter::once(requested).chain(Venue::ALL).find_map(|venue| table_of(venue).and_then(|table| table.indices.iter().find(|row| row.code == code.as_str()).map(|row| (table, row)))) else { continue };
                as_of = as_of.max(Some(table.as_of));
                let change = if row.change_rate > -100.0 { row.level - row.level / (1.0 + row.change_rate / 100.0) } else { 0.0 };
                found.insert(
                    *symbol,
                    Quote { symbol: SymbolCode(symbol.as_wire()), price: row.level, change, change_rate: row.change_rate, volume: 0, t: UnixSeconds(table.as_of), source: QuoteSource::Polled, venue: None, traded_million_won: None, open: None, high: None, low: None },
                );
            }
        }
    }
    SharedQuotes { quotes: found, as_of: as_of.map(UnixSeconds) }
}
