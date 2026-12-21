use std::collections::{BTreeSet, HashSet};

use broker_core::seats::BookVenue;
use contract::SymbolCode;
use domain::{IndexCode, Symbol, Venue};
use kiwoom_core::realtime::{MARKET_TYPES, REG_BATCH, RealType, Registrations, VI_ITEM, kiwoom_stock_code, reg_message, remove_message, vi_reg_message};
use kiwoom_core::wire::WsControl;

pub const CONTROL_TIMEOUT_MS: i64 = 10_000;
pub const RATE_LIMIT_PAUSE_MS: i64 = 1_000;
pub const VI_RETRY_MS: i64 = 60_000;

const VENUE_BOOK_TYPES: [RealType; 2] = [RealType::BookKrx, RealType::BookNxt];

fn book_venue_real_type(venue: BookVenue) -> RealType {
    match venue {
        BookVenue::Krx => RealType::BookKrx,
        BookVenue::Nxt => RealType::BookNxt,
    }
}

fn real_type_book_venue(kind: RealType) -> Option<BookVenue> {
    match kind {
        RealType::BookKrx => Some(BookVenue::Krx),
        RealType::BookNxt => Some(BookVenue::Nxt),
        _ => None,
    }
}

fn book_venue_domain(venue: BookVenue) -> Venue {
    match venue {
        BookVenue::Krx => Venue::Krx,
        BookVenue::Nxt => Venue::Nxt,
    }
}

pub enum Refusal {
    ResendLater,
    GaveUp(BTreeSet<Symbol>),
    GaveUpVenue(Symbol, BookVenue),
    Unexpected,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Sent,
    Paused,
    Resent,
}

struct Inflight {
    control: Control,
    stage: Stage,
    due_ms: i64,
}

impl Inflight {
    fn awaits(&self, control: WsControl) -> bool {
        self.stage != Stage::Paused && self.control.kind() == control
    }
}

enum Control {
    Reg(Registrations),
    RegVenue(RealType, Symbol),
    Remove(RealType, BTreeSet<Symbol>),
    Vi,
}

impl Control {
    fn kind(&self) -> WsControl {
        match self {
            Control::Reg(_) | Control::RegVenue(..) | Control::Vi => WsControl::Reg,
            Control::Remove(..) => WsControl::Remove,
        }
    }

    fn message(&self) -> String {
        match self {
            Control::Reg(registrations) => reg_message(registrations),
            Control::RegVenue(kind, symbol) => reg_message(&BTreeSet::from([(*kind, *symbol)])),
            Control::Remove(kind, symbols) => remove_message(*kind, symbols),
            Control::Vi => vi_reg_message(),
        }
    }

    fn apply(self, accepted: &mut Registrations, vi_accepted: &mut bool) {
        match self {
            Control::Vi => *vi_accepted = true,
            Control::Reg(registrations) => accepted.extend(registrations),
            Control::RegVenue(kind, symbol) => {
                accepted.insert((kind, symbol));
            }
            Control::Remove(kind, symbols) => accepted.retain(|(registered, symbol)| !(*registered == kind && symbols.contains(symbol))),
        }
    }
}

#[derive(Default)]
pub struct Market {
    desired: BTreeSet<Symbol>,
    venue_books: BTreeSet<(RealType, Symbol)>,
    items: HashSet<String>,
    accepted: Registrations,
    vi_wanted: bool,
    vi_accepted: bool,
    vi_retry_ms: Option<i64>,
    inflight: Option<Inflight>,
}

impl Market {
    pub fn parse_symbol(code: &SymbolCode) -> Option<Symbol> {
        Symbol::parse(code.as_str()).ok().or_else(|| IndexCode::parse(code.as_str()).ok().map(Symbol::Index))
    }

    fn target(code: &SymbolCode) -> Option<(Symbol, String)> {
        match Market::parse_symbol(code)? {
            Symbol::Stock(stock) => Some((Symbol::Stock(stock), kiwoom_stock_code(stock, Venue::Combined))),
            Symbol::Index(index) => Some((Symbol::Index(index), index.as_str().to_owned())),
        }
    }

    pub fn want(&mut self, code: &SymbolCode) {
        if let Some((symbol, item)) = Market::target(code) {
            self.items.insert(item);
            self.desired.insert(symbol);
        }
    }

    pub fn unwant(&mut self, code: &SymbolCode) {
        if let Some((symbol, item)) = Market::target(code) {
            self.items.remove(&item);
            self.desired.remove(&symbol);
        }
    }

    pub fn want_venue_book(&mut self, code: &SymbolCode, venue: BookVenue) {
        if let Some(Symbol::Stock(stock)) = Market::parse_symbol(code) {
            let kind = book_venue_real_type(venue);
            self.items.insert(kiwoom_stock_code(stock, book_venue_domain(venue)));
            self.venue_books.insert((kind, Symbol::Stock(stock)));
        }
    }

    pub fn unwant_venue_book(&mut self, code: &SymbolCode, venue: BookVenue) {
        if let Some(Symbol::Stock(stock)) = Market::parse_symbol(code) {
            let kind = book_venue_real_type(venue);
            self.items.remove(&kiwoom_stock_code(stock, book_venue_domain(venue)));
            self.venue_books.remove(&(kind, Symbol::Stock(stock)));
        }
    }

    pub fn serves_venue_book(&self, symbol: Symbol, venue: Venue) -> bool {
        match venue {
            Venue::Krx => self.venue_books.contains(&(RealType::BookKrx, symbol)),
            Venue::Nxt => self.venue_books.contains(&(RealType::BookNxt, symbol)),
            Venue::Combined => false,
        }
    }

    pub fn set_vi(&mut self, wanted: bool) -> bool {
        if self.vi_wanted == wanted {
            return false;
        }
        self.vi_wanted = wanted;
        if wanted {
            self.items.insert(VI_ITEM.to_owned());
        } else {
            self.items.remove(VI_ITEM);
        }
        true
    }

    pub fn items(&self) -> &HashSet<String> {
        &self.items
    }

    pub fn reset(&mut self) {
        self.accepted.clear();
        self.vi_accepted = false;
        self.vi_retry_ms = None;
        self.inflight = None;
    }

    pub fn deadline_ms(&self) -> Option<i64> {
        match &self.inflight {
            Some(inflight) => Some(inflight.due_ms),
            None => self.vi_retry_ms.filter(|_| self.vi_wanted && !self.vi_accepted),
        }
    }

    pub fn timed_out(&self, now_ms: i64) -> bool {
        self.inflight.as_ref().is_some_and(|inflight| inflight.stage != Stage::Paused && inflight.due_ms <= now_ms)
    }

    pub fn acked(&mut self, control: WsControl) -> bool {
        let Some(inflight) = self.inflight.take_if(|inflight| inflight.awaits(control)) else { return false };
        inflight.control.apply(&mut self.accepted, &mut self.vi_accepted);
        true
    }

    pub fn refused(&mut self, control: WsControl, rate_limited: bool, now_ms: i64) -> Refusal {
        let Some(inflight) = self.inflight.take_if(|inflight| inflight.awaits(control)) else { return Refusal::Unexpected };
        if rate_limited && inflight.stage == Stage::Sent {
            self.inflight = Some(Inflight { control: inflight.control, stage: Stage::Paused, due_ms: now_ms + RATE_LIMIT_PAUSE_MS });
            return Refusal::ResendLater;
        }
        match inflight.control {
            Control::Reg(registrations) => Refusal::GaveUp(registrations.into_iter().map(|(_, symbol)| symbol).collect()),
            Control::RegVenue(kind, symbol) => match real_type_book_venue(kind) {
                Some(venue) => Refusal::GaveUpVenue(symbol, venue),
                None => Refusal::GaveUp(BTreeSet::new()),
            },
            removal @ Control::Remove(..) => {
                removal.apply(&mut self.accepted, &mut self.vi_accepted);
                Refusal::GaveUp(BTreeSet::new())
            }
            Control::Vi => {
                self.vi_retry_ms = Some(now_ms + VI_RETRY_MS);
                Refusal::GaveUp(BTreeSet::new())
            }
        }
    }

    pub fn next_message(&mut self, now_ms: i64) -> Option<String> {
        if let Some(inflight) = &mut self.inflight {
            if inflight.stage != Stage::Paused || inflight.due_ms > now_ms {
                return None;
            }
            inflight.stage = Stage::Resent;
            inflight.due_ms = now_ms + CONTROL_TIMEOUT_MS;
            return Some(inflight.control.message());
        }
        let control = self.next_control(now_ms)?;
        let message = control.message();
        self.inflight = Some(Inflight { control, stage: Stage::Sent, due_ms: now_ms + CONTROL_TIMEOUT_MS });
        Some(message)
    }

    fn next_control(&self, now_ms: i64) -> Option<Control> {
        let vi_due = self.vi_wanted && !self.vi_accepted && self.vi_retry_ms.is_none_or(|retry_ms| retry_ms <= now_ms);
        let combined_removal = MARKET_TYPES.into_iter().find_map(|kind| {
            let gone: BTreeSet<Symbol> = self.accepted.iter().filter(|(registered, symbol)| *registered == kind && !self.desired.contains(symbol)).map(|&(_, symbol)| symbol).collect();
            (!gone.is_empty()).then_some(Control::Remove(kind, gone))
        });
        let venue_removal = || {
            VENUE_BOOK_TYPES.into_iter().find_map(|kind| {
                let gone: BTreeSet<Symbol> = self.accepted.iter().filter(|(registered, symbol)| *registered == kind && !self.venue_books.contains(&(kind, *symbol))).map(|&(_, symbol)| symbol).collect();
                (!gone.is_empty()).then_some(Control::Remove(kind, gone))
            })
        };
        let combined_reg = || {
            let added: Registrations = self.desired.iter().flat_map(|&symbol| MARKET_TYPES.into_iter().filter(move |kind| kind.serves(symbol)).map(move |kind| (kind, symbol))).filter(|pair| !self.accepted.contains(pair)).take(REG_BATCH).collect();
            (!added.is_empty()).then_some(Control::Reg(added))
        };
        let venue_reg = || self.venue_books.iter().copied().find(|pair| !self.accepted.contains(pair)).map(|(kind, symbol)| Control::RegVenue(kind, symbol));
        combined_removal.or_else(venue_removal).or_else(combined_reg).or_else(venue_reg).or_else(|| vi_due.then_some(Control::Vi))
    }
}
