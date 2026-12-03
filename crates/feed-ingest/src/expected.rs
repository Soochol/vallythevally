use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};

use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Venue, resolve_trade_time};
use server::market::vi::{BaseAfterRelease, ViBoard};
use server::market_source::stream::{BookSnapshot, Exchange, ExpectedQuote, ExpectedTrade};
use server::market_source::vi::{ViMarket, ViSignal};
use server::quotes;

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

impl ExpectedCarry {
    pub fn new(listing: NxtListing) -> ExpectedCarry {
        ExpectedCarry { listing, ..ExpectedCarry::default() }
    }

    fn settle(&mut self, now: KstTime) {
        let today = now.kst_date();
        if self.day != Some(today) {
            self.day = Some(today);
            self.vi.clear();
            self.last_expected.clear();
            self.last_books.clear();
            self.last_fill.clear();
        }
        self.vi.expire(now);
    }

    fn nxt_enabled(&self, code: StockCode) -> bool {
        self.nxt_seen.contains(&code) || self.listing.contains(code)
    }

    pub fn reset_books(&mut self) {
        self.last_expected.clear();
        self.last_books.clear();
    }

    pub fn on_tick(&mut self, code: StockCode, exchange: Option<Exchange>, hhmmss: TimeOfDay, received_at: KstTime) {
        self.settle(received_at);
        let Ok(at) = resolve_trade_time(received_at, hhmmss) else { return };
        if let Some(exchange) = exchange {
            if exchange == Exchange::Nxt {
                self.nxt_seen.insert(code);
            }
            self.last_fill.insert((code, exchange), at);
        }
    }

    pub fn on_vi(&mut self, signal: &ViSignal, received_at: KstTime) {
        self.settle(received_at);
        match signal {
            ViSignal::Alert(alert) => {
                self.vi.apply_alert(alert, received_at, BaseAfterRelease::Unknown);
            }
            ViSignal::Reading(reading) => {
                self.vi.apply_reading(reading, received_at);
            }
        }
    }

    pub fn on_book(&mut self, book: &BookSnapshot, received_at: KstTime) -> BookSnapshot {
        self.settle(received_at);
        let Symbol::Stock(code) = book.symbol else { return *book };
        if book.venue == Venue::Nxt && book.asks.iter().chain(&book.bids).any(Option::is_some) {
            self.nxt_seen.insert(code);
        }
        let nxt_enabled = self.nxt_enabled(code);
        let book_at = resolve_trade_time(received_at, book.hhmmss).unwrap_or(received_at);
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
            && (quotes::call_auction_window(book_at.kst_time_of_day(), book.venue, nxt_enabled)
                .is_some_and(|window| quotes::call_auction_window(cached_at.kst_time_of_day(), book.venue, nxt_enabled) == Some(window))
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

    pub fn on_expected(&mut self, quote: &ExpectedQuote, received_at: KstTime) -> Vec<(BookSnapshot, KstTime)> {
        self.settle(received_at);
        let Ok(at) = resolve_trade_time(received_at, quote.hhmmss) else { return Vec::new() };
        let Symbol::Stock(code) = quote.symbol else { return Vec::new() };
        let nxt_enabled = self.nxt_enabled(code);
        let today_fill = |exchange| self.last_fill.get(&(code, exchange)).copied().filter(|filled: &KstTime| filled.kst_date() == at.kst_date());
        let from = quotes::expected_exchange(nxt_enabled, quote.hhmmss, today_fill(Exchange::Krx), today_fill(Exchange::Nxt));
        let vi_market = self.expected_vi_market(code, from);
        let trade = ExpectedTrade { price: quote.price, qty: quote.expected_qty };
        let mut updated = Vec::new();
        for venue in BOOK_VENUES {
            let vi_matches = vi_market.is_some_and(|market| vi_market_matches_venue(market, venue));
            if !quotes::expected_moves_row(venue, from, nxt_enabled, quote.hhmmss) && !vi_matches {
                continue;
            }
            let key = (code, venue);
            self.last_expected.insert(key, (trade, at));
            let auction = quotes::call_auction_window(at.kst_time_of_day(), venue, nxt_enabled);
            if let Some((cached, cached_at)) = self.last_books.get(&key).copied()
                && cached_at.kst_date() == at.kst_date()
                && (vi_matches || auction.is_some_and(|window| quotes::call_auction_window(cached_at.kst_time_of_day(), venue, nxt_enabled) == Some(window)))
            {
                let book = BookSnapshot { hhmmss: quote.hhmmss, expected: Some(trade), ..cached };
                self.last_books.insert(key, (book, received_at));
                updated.push((book, received_at));
            }
        }
        updated
    }
}
