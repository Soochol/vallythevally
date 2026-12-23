use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};

use contract::SymbolCode;
use contract::feed::{ExpectedState, ViDirection as ContractViDirection, ViMarket as ContractViMarket, ViRow};
use contract::ingest::MarketData;
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Venue, resolve_trade_time};
use browser_contract as api;
use broker_io::market::expected_history::exchange_matches_market;
use broker_io::market::quote_venue;
use broker_io::market::vi::{BaseAfterRelease, ViBoard};
use broker_io::market_source::stream::{BookSnapshot, Exchange, ExpectedQuote, ExpectedTrade};
use broker_io::market_source::vi::{ViAlert, ViMarket, ViSignal};

const BOOK_VENUES: [Venue; 3] = [Venue::Combined, Venue::Krx, Venue::Nxt];

#[derive(Debug, Clone, Default)]
pub struct NxtListing(Arc<RwLock<HashSet<StockCode>>>);

impl NxtListing {
    pub fn replace(&self, listed: impl IntoIterator<Item = StockCode>) {
        *self.0.write().expect("NXT 목록 잠금") = listed.into_iter().collect();
    }

    pub fn contains(&self, code: StockCode) -> bool {
        self.0.read().expect("NXT 목록 잠금").contains(&code)
    }
}

#[derive(Debug, Default)]
pub struct ExpectedCarry {
    listing: NxtListing,
    vi: ViBoard,
    last_expected: HashMap<(StockCode, Venue), (ExpectedTrade, KstTime)>,
    last_books: HashMap<(StockCode, Venue), (BookSnapshot, KstTime)>,
    last_fill: HashMap<(StockCode, Exchange), KstTime>,
    nxt_seen: HashSet<StockCode>,
    day: Option<KstDate>,
}

fn vi_market_matches_venue(market: ViMarket, venue: Venue) -> bool {
    match venue {
        Venue::Combined => true,
        Venue::Krx => market == ViMarket::Krx,
        Venue::Nxt => market == ViMarket::Nxt,
    }
}

fn won_f64(price: f64) -> u32 {
    if !price.is_finite() || price <= 0.0 {
        0
    } else if price >= f64::from(u32::MAX) {
        u32::MAX
    } else {
        price.round() as u32
    }
}

fn vi_row_from_state(state: api::ViState) -> ViRow {
    ViRow {
        code: state.symbol.0,
        market: match state.market {
            api::ViMarket::Krx => ContractViMarket::Krx,
            api::ViMarket::Nxt => ContractViMarket::Nxt,
        },
        active: state.active,
        direction: state.direction.map(|direction| match direction {
            api::ViDirection::Up => ContractViDirection::Up,
            api::ViDirection::Down => ContractViDirection::Down,
        }),
        trigger_price: state.trigger_price.map(won_f64),
        base: state.base.map(won_f64),
        triggered_at_ms: state.triggered_at.map(|at| at.0.saturating_mul(1000)),
        released_at_ms: state.released_at.map(|at| at.0.saturating_mul(1000)),
    }
}

impl ExpectedCarry {
    pub fn new(listing: NxtListing) -> ExpectedCarry {
        ExpectedCarry { listing, ..ExpectedCarry::default() }
    }

    fn vi_row(&self, code: StockCode, market: ViMarket) -> Option<ViRow> {
        self.vi.state(code, market).map(vi_row_from_state)
    }

    fn vi_rows(&self) -> Vec<ViRow> {
        self.vi.states().into_iter().map(vi_row_from_state).collect()
    }

    pub fn vi_snapshot(&mut self, now: KstTime) -> MarketData {
        let _ = self.settle(now);
        MarketData::Vi { reset: true, rows: self.vi_rows() }
    }

    pub fn is_stale_day(&self, at: KstTime) -> bool {
        self.day.is_some_and(|day| at.kst_date() < day)
    }

    pub fn settle(&mut self, now: KstTime) -> Option<MarketData> {
        let today = now.kst_date();
        match self.day {
            Some(day) if today > day => {
                self.day = Some(today);
                self.vi.clear();
                self.last_expected.clear();
                self.last_books.clear();
                self.last_fill.clear();
                self.nxt_seen.clear();
                return Some(MarketData::Vi { reset: true, rows: Vec::new() });
            }
            Some(day) if today < day => return None,
            None => self.day = Some(today),
            Some(_) => {}
        }
        let expired = self.vi.expire(now);
        if expired.is_empty() {
            return None;
        }
        let rows = expired.into_iter().filter_map(|(code, market)| self.vi_row(code, market)).collect();
        Some(MarketData::Vi { reset: false, rows })
    }

    fn nxt_enabled(&self, code: StockCode) -> bool {
        self.nxt_seen.contains(&code) || self.listing.contains(code)
    }

    pub fn reset_books(&mut self) {
        self.last_expected.clear();
        self.last_books.clear();
    }

    pub fn on_tick(&mut self, code: StockCode, exchange: Option<Exchange>, hhmmss: TimeOfDay, received_at: KstTime) {
        if self.is_stale_day(received_at) {
            return;
        }
        let Ok(at) = resolve_trade_time(received_at, hhmmss) else { return };
        if let Some(exchange) = exchange {
            if exchange == Exchange::Nxt {
                self.nxt_seen.insert(code);
            }
            self.last_fill.entry((code, exchange)).and_modify(|prev| *prev = (*prev).max(at)).or_insert(at);
        }
    }

    pub fn on_vi(&mut self, signal: &ViSignal, received_at: KstTime) -> Option<MarketData> {
        if self.is_stale_day(received_at) {
            return None;
        }
        let changed = match signal {
            ViSignal::Alert(alert) => self.vi.apply_alert(alert, received_at, BaseAfterRelease::Unknown).then_some((alert.code, alert.market)),
            ViSignal::Reading(reading) => self.vi.apply_reading(reading, received_at).then_some((reading.code, ViMarket::Krx)),
        };
        let (code, market) = changed?;
        let row = self.vi_row(code, market)?;
        Some(MarketData::Vi { reset: false, rows: vec![row] })
    }

    pub fn on_vi_history(&mut self, alerts: &[ViAlert], now: KstTime) -> MarketData {
        let _ = self.settle(now);
        if !self.is_stale_day(now) {
            for alert in alerts {
                self.vi.apply_alert(alert, now, BaseAfterRelease::Unknown);
            }
        }
        MarketData::Vi { reset: true, rows: self.vi_rows() }
    }

    pub fn on_book(&mut self, book: &BookSnapshot, received_at: KstTime) -> BookSnapshot {
        if self.is_stale_day(received_at) {
            return *book;
        }
        let Symbol::Stock(code) = book.symbol else { return *book };
        if book.venue == Venue::Nxt && book.has_quantity() {
            self.nxt_seen.insert(code);
        }
        let nxt_enabled = self.nxt_enabled(code);
        let book_at = resolve_trade_time(received_at, book.hhmmss).unwrap_or(received_at);
        let today_fill = self.last_fill.get(&(code, Exchange::Krx)).copied().filter(|filled| filled.kst_date() == book_at.kst_date());
        let key = (code, book.venue);
        let resolved = if let Some(expected) = book.expected {
            if self.vi.active_accepts_expected(code, book.venue, book_at) {
                self.last_expected.insert(key, (expected, book_at));
            } else {
                self.last_expected.remove(&key);
            }
            *book
        } else if let Some((cached, cached_at)) = self.last_expected.get(&key).copied()
            && cached_at.kst_date() == book_at.kst_date()
            && (quote_venue::same_call_auction_window(book_at.kst_time_of_day(), cached_at.kst_time_of_day(), book.venue, nxt_enabled, today_fill)
                || self.vi.active_accepts_expected(code, book.venue, cached_at))
        {
            BookSnapshot { expected: Some(cached), ..*book }
        } else {
            *book
        };
        self.last_books.insert(key, (resolved, received_at));
        resolved
    }

    fn expected_vi_market(&self, code: StockCode, fallback: Exchange) -> Option<ViMarket> {
        match (self.vi.is_active(code, ViMarket::Krx), self.vi.is_active(code, ViMarket::Nxt)) {
            (true, false) => Some(ViMarket::Krx),
            (false, true) => Some(ViMarket::Nxt),
            (true, true) => Some(match fallback {
                Exchange::Krx => ViMarket::Krx,
                Exchange::Nxt => ViMarket::Nxt,
            }),
            (false, false) => None,
        }
    }

    pub fn expected_price(&self, quote: &ExpectedQuote, received_at: KstTime) -> Option<MarketData> {
        if self.is_stale_day(received_at) {
            return None;
        }
        let at = resolve_trade_time(received_at, quote.hhmmss).ok()?;
        let price = u32::try_from(quote.price.centi() / 100).unwrap_or(u32::MAX);
        let previous_close = i64::try_from(quote.price.centi()).ok().and_then(|price| price.checked_sub(quote.change_centi)).map_or(0, |base| u32::try_from(base / 100).unwrap_or(0));
        let symbol = SymbolCode::parse(&quote.symbol.as_wire()).ok()?;
        Some(MarketData::Expected { symbol, state: ExpectedState { at_ms: at.unix().saturating_mul(1000), price, previous_close } })
    }

    pub fn on_expected(&mut self, quote: &ExpectedQuote, received_at: KstTime) -> Vec<(BookSnapshot, KstTime)> {
        if self.is_stale_day(received_at) {
            return Vec::new();
        }
        let Ok(at) = resolve_trade_time(received_at, quote.hhmmss) else { return Vec::new() };
        let Symbol::Stock(code) = quote.symbol else { return Vec::new() };
        let nxt_enabled = self.nxt_enabled(code);
        let today_fill = |exchange| self.last_fill.get(&(code, exchange)).copied().filter(|filled: &KstTime| filled.kst_date() == at.kst_date());
        let krx_fill = today_fill(Exchange::Krx);
        let from = quote_venue::expected_exchange(nxt_enabled, quote.hhmmss, krx_fill, today_fill(Exchange::Nxt));
        let krx_closed = quote_venue::krx_closed_at(quote.hhmmss, krx_fill);
        let vi_market = self.expected_vi_market(code, from);
        let trade = ExpectedTrade { price: quote.price, qty: quote.expected_qty };
        let mut updated = Vec::new();
        for venue in BOOK_VENUES {
            let vi_matches = vi_market.is_some_and(|market| vi_market_matches_venue(market, venue));
            let auction = quote_venue::call_auction_window(at.kst_time_of_day(), venue, nxt_enabled, krx_closed);
            let auction_matches = auction.is_some_and(|window| exchange_matches_market(Some(from), window.market()));
            if !vi_matches && !auction_matches {
                continue;
            }
            let key = (code, venue);
            self.last_expected.insert(key, (trade, at));
            if let Some((cached, cached_at)) = self.last_books.get(&key).copied()
                && cached_at.kst_date() == at.kst_date()
                && (vi_matches
                    || quote_venue::same_call_auction_window(at.kst_time_of_day(), cached_at.kst_time_of_day(), venue, nxt_enabled, krx_fill))
            {
                let book = BookSnapshot { hhmmss: quote.hhmmss, expected: Some(trade), ..cached };
                self.last_books.insert(key, (book, received_at));
                updated.push((book, received_at));
            }
        }
        updated
    }
}
