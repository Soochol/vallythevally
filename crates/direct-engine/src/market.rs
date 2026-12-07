use std::collections::{BTreeSet, HashSet};

use contract::SymbolCode;
use domain::{IndexCode, Symbol, Venue};
use kiwoom_core::realtime::{MARKET_TYPES, REG_BATCH, RealType, Registrations, VI_ITEM, kiwoom_stock_code, reg_message, remove_message, vi_reg_message};
use kiwoom_core::wire::WsControl;

pub const CONTROL_TIMEOUT_MS: i64 = 10_000;

enum Control {
    Reg(Registrations),
    Remove(RealType, BTreeSet<Symbol>),
    Vi,
}

impl Control {
    fn kind(&self) -> WsControl {
        match self {
            Control::Reg(_) | Control::Vi => WsControl::Reg,
            Control::Remove(..) => WsControl::Remove,
        }
    }

    fn message(&self) -> String {
        match self {
            Control::Reg(registrations) => reg_message(registrations),
            Control::Remove(kind, symbols) => remove_message(*kind, symbols),
            Control::Vi => vi_reg_message(),
        }
    }

    fn apply(self, accepted: &mut Registrations, vi_accepted: &mut bool) {
        match self {
            Control::Vi => *vi_accepted = true,
            Control::Reg(registrations) => accepted.extend(registrations),
            Control::Remove(kind, symbols) => accepted.retain(|(registered, symbol)| !(*registered == kind && symbols.contains(symbol))),
        }
    }
}

#[derive(Default)]
pub struct Market {
    desired: BTreeSet<Symbol>,
    items: HashSet<String>,
    accepted: Registrations,
    vi_wanted: bool,
    vi_accepted: bool,
    inflight: Option<(Control, i64)>,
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
        self.inflight = None;
    }

    pub fn deadline_ms(&self) -> Option<i64> {
        self.inflight.as_ref().map(|(_, deadline_ms)| *deadline_ms)
    }

    pub fn timed_out(&self, now_ms: i64) -> bool {
        self.deadline_ms().is_some_and(|deadline_ms| deadline_ms <= now_ms)
    }

    pub fn acked(&mut self, control: WsControl) -> bool {
        let Some((sent, _)) = self.inflight.take_if(|(sent, _)| sent.kind() == control) else { return false };
        sent.apply(&mut self.accepted, &mut self.vi_accepted);
        true
    }

    pub fn next_message(&mut self, now_ms: i64) -> Option<String> {
        if self.inflight.is_some() {
            return None;
        }
        let control = self.next_control()?;
        let message = control.message();
        self.inflight = Some((control, now_ms + CONTROL_TIMEOUT_MS));
        Some(message)
    }

    fn next_control(&self) -> Option<Control> {
        let removal = MARKET_TYPES.into_iter().find_map(|kind| {
            let gone: BTreeSet<Symbol> = self.accepted.iter().filter(|(registered, symbol)| *registered == kind && !self.desired.contains(symbol)).map(|&(_, symbol)| symbol).collect();
            (!gone.is_empty()).then_some(Control::Remove(kind, gone))
        });
        removal.or_else(|| {
            let added: Registrations = self.desired.iter().flat_map(|&symbol| MARKET_TYPES.into_iter().filter(move |kind| kind.serves(symbol)).map(move |kind| (kind, symbol))).filter(|pair| !self.accepted.contains(pair)).take(REG_BATCH).collect();
            (!added.is_empty()).then_some(Control::Reg(added)).or_else(|| (self.vi_wanted && !self.vi_accepted).then_some(Control::Vi))
        })
    }
}
