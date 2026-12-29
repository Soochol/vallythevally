use std::collections::{BTreeMap, BTreeSet, HashSet};

use broker_core::seats::BookVenue;
use contract::SymbolCode;
use domain::{IndexCode, Symbol, Venue};
use kiwoom_core::realtime::{MARKET_TYPES, REG_BATCH, RealType, Registrations, VI_ITEM, kiwoom_stock_code, reg_message, remove_message, vi_reg_message};
use kiwoom_core::wire::WsControl;

pub const CONTROL_TIMEOUT_MS: i64 = 10_000;
pub const RATE_LIMIT_PAUSE_MS: i64 = 1_000;
pub const VI_RETRY_MS: i64 = 60_000;
pub const DETAIL_GRACE_MS: i64 = 30_000;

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
    RegVenue(BookVenue, Symbol),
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
            Control::RegVenue(venue, symbol) => reg_message(&BTreeSet::from([(RealType::book(Venue::from(*venue)), *symbol)])),
            Control::Remove(kind, symbols) => remove_message(*kind, symbols),
            Control::Vi => vi_reg_message(),
        }
    }

    fn apply(self, accepted: &mut Registrations, vi_accepted: &mut bool) {
        match self {
            Control::Vi => *vi_accepted = true,
            Control::Reg(registrations) => accepted.extend(registrations),
            Control::RegVenue(venue, symbol) => {
                accepted.insert((RealType::book(Venue::from(venue)), symbol));
            }
            Control::Remove(kind, symbols) => accepted.retain(|(registered, symbol)| !(*registered == kind && symbols.contains(symbol))),
        }
    }
}

#[derive(Default)]
pub struct Market {
    desired: BTreeSet<Symbol>,
    detailed: BTreeSet<Symbol>,
    leaving_detail: BTreeMap<Symbol, i64>,
    venue_books: BTreeSet<(BookVenue, Symbol)>,
    direct_venue_books: BTreeSet<(Symbol, Venue)>,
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

    pub fn set_detailed(&mut self, detailed: &BTreeSet<Symbol>, now_ms: i64) -> bool {
        if self.detailed == *detailed {
            return false;
        }
        for &symbol in self.detailed.difference(detailed) {
            self.leaving_detail.insert(symbol, now_ms + DETAIL_GRACE_MS);
        }
        self.leaving_detail.retain(|symbol, _| !detailed.contains(symbol));
        self.detailed = detailed.clone();
        true
    }

    fn receives(&self, kind: RealType, symbol: Symbol) -> bool {
        kind.serves(symbol) && (matches!(kind, RealType::Trade | RealType::Index) || self.detailed.contains(&symbol) || self.leaving_detail.contains_key(&symbol))
    }

    pub fn want_venue_book(&mut self, code: &SymbolCode, venue: BookVenue) {
        if let Some(Symbol::Stock(stock)) = Market::parse_symbol(code) {
            self.items.insert(kiwoom_stock_code(stock, Venue::from(venue)));
            self.venue_books.insert((venue, Symbol::Stock(stock)));
        }
    }

    pub fn unwant_venue_book(&mut self, code: &SymbolCode, venue: BookVenue) {
        if let Some(Symbol::Stock(stock)) = Market::parse_symbol(code) {
            let domain_venue = Venue::from(venue);
            self.items.remove(&kiwoom_stock_code(stock, domain_venue));
            self.venue_books.remove(&(venue, Symbol::Stock(stock)));
            self.direct_venue_books.remove(&(Symbol::Stock(stock), domain_venue));
        }
    }

    pub fn mark_direct_venue_book(&mut self, symbol: Symbol, venue: Venue) {
        self.direct_venue_books.insert((symbol, venue));
    }

    pub fn has_direct_venue_book(&self, symbol: Symbol, venue: Venue) -> bool {
        self.direct_venue_books.contains(&(symbol, venue))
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
        self.direct_venue_books.clear();
        self.vi_accepted = false;
        self.vi_retry_ms = None;
        self.inflight = None;
    }

    pub fn deadline_ms(&self) -> Option<i64> {
        match &self.inflight {
            Some(inflight) => Some(inflight.due_ms),
            None => {
                let vi_at_ms = self.vi_retry_ms.filter(|_| self.vi_wanted && !self.vi_accepted);
                vi_at_ms.into_iter().chain(self.leaving_detail.values().copied()).min()
            }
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
            Control::RegVenue(venue, symbol) => Refusal::GaveUpVenue(symbol, venue),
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
        self.leaving_detail.retain(|_, until_ms| *until_ms > now_ms);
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
            [BookVenue::Krx, BookVenue::Nxt].into_iter().find_map(|venue| {
                let kind = RealType::book(Venue::from(venue));
                let gone: BTreeSet<Symbol> = self.accepted.iter().filter(|(registered, symbol)| *registered == kind && !self.venue_books.contains(&(venue, *symbol))).map(|&(_, symbol)| symbol).collect();
                (!gone.is_empty()).then_some(Control::Remove(kind, gone))
            })
        };
        let combined_reg = || {
            let (detailed, light): (Vec<Symbol>, Vec<Symbol>) = self.desired.iter().partition(|symbol| self.detailed.contains(symbol));
            let added: Registrations = detailed
                .into_iter()
                .chain(light)
                .flat_map(|symbol| MARKET_TYPES.into_iter().filter(move |&kind| self.receives(kind, symbol)).map(move |kind| (kind, symbol)))
                .filter(|pair| !self.accepted.contains(pair))
                .take(REG_BATCH)
                .collect();
            (!added.is_empty()).then_some(Control::Reg(added))
        };
        let venue_reg = || {
            self.venue_books
                .iter()
                .copied()
                .find(|&(venue, symbol)| !self.accepted.contains(&(RealType::book(Venue::from(venue)), symbol)))
                .map(|(venue, symbol)| Control::RegVenue(venue, symbol))
        };
        let detail_removal = || {
            MARKET_TYPES.into_iter().find_map(|kind| {
                let gone: BTreeSet<Symbol> = self.accepted.iter().filter(|&&(registered, symbol)| registered == kind && !self.receives(kind, symbol)).map(|&(_, symbol)| symbol).collect();
                (!gone.is_empty()).then_some(Control::Remove(kind, gone))
            })
        };
        combined_removal.or_else(venue_removal).or_else(combined_reg).or_else(venue_reg).or_else(detail_removal).or_else(|| vi_due.then_some(Control::Vi))
    }
}
