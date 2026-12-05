use std::collections::{BTreeSet, HashSet};

use contract::SymbolCode;
use domain::{StockCode, Symbol, Venue};
use kiwoom_core::realtime::{MARKET_TYPES, REG_BATCH, RealType, Registrations, kiwoom_stock_code, reg_message, remove_message};
use kiwoom_core::wire::WsControl;

pub const CONTROL_TIMEOUT_MS: i64 = 10_000;

enum Control {
    Reg(Registrations),
    Remove(RealType, BTreeSet<Symbol>),
}

impl Control {
    fn kind(&self) -> WsControl {
        match self {
            Control::Reg(_) => WsControl::Reg,
            Control::Remove(..) => WsControl::Remove,
        }
    }

    fn message(&self) -> String {
        match self {
            Control::Reg(registrations) => reg_message(registrations),
            Control::Remove(kind, symbols) => remove_message(*kind, symbols),
        }
    }

    fn apply(self, accepted: &mut Registrations) {
        match self {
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
    inflight: Option<(Control, i64)>,
}

impl Market {
    pub fn want(&mut self, code: &SymbolCode) {
        if let Ok(stock) = StockCode::parse(code.as_str()) {
            self.items.insert(kiwoom_stock_code(stock, Venue::Combined));
            self.desired.insert(Symbol::Stock(stock));
        }
    }

    pub fn unwant(&mut self, code: &SymbolCode) {
        if let Ok(stock) = StockCode::parse(code.as_str()) {
            self.items.remove(&kiwoom_stock_code(stock, Venue::Combined));
            self.desired.remove(&Symbol::Stock(stock));
        }
    }

    pub fn items(&self) -> &HashSet<String> {
        &self.items
    }

    pub fn reset(&mut self) {
        self.accepted.clear();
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
        sent.apply(&mut self.accepted);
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
            let added: Registrations = self.desired.iter().flat_map(|&symbol| MARKET_TYPES.map(|kind| (kind, symbol))).filter(|pair| !self.accepted.contains(pair)).take(REG_BATCH).collect();
            (!added.is_empty()).then_some(Control::Reg(added))
        })
    }
}
