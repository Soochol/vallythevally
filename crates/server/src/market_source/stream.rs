use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use domain::{KstTime, Symbol, Venue};
use tokio::sync::watch;

pub use kiwoom_core::realtime::{AfterHoursTotals, BOOK_DEPTH, BookLevel, BookSnapshot, BrokerEntry, BrokerSnapshot, DayTotals, Exchange, ExpectedQuote, ExpectedTrade, RealProgramTrade, RealTick, StreamKind, TradeSide};

use super::vi::{ViHistory, ViSignal};













#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamEvent {
    Tick { tick: RealTick, received_at: KstTime },
    Expected { quote: ExpectedQuote, received_at: KstTime },
    Book { book: Box<BookSnapshot>, received_at: KstTime },
    Program { row: RealProgramTrade, received_at: KstTime },
    Broker { snapshot: BrokerSnapshot, received_at: KstTime },
    AfterHours { totals: AfterHoursTotals, received_at: KstTime },
    Vi { signal: ViSignal, received_at: KstTime },
    SourceSwitched,
    Live { since: KstTime },
    SeatsChanged,
    Down { at: KstTime },
    Idle,
    Halted,
}




pub type DesiredFeeds = BTreeMap<Symbol, BTreeSet<StreamKind>>;

pub fn trades_only(symbols: BTreeSet<Symbol>) -> DesiredFeeds {
    symbols.into_iter().map(|symbol| (symbol, BTreeSet::from([StreamKind::base(symbol)]))).collect()
}

pub trait SeatRules: Send + Sync + 'static {
    fn limit(&self) -> usize;
    fn takes_own_seat(&self, kind: StreamKind) -> bool;
    fn companion(&self, kind: StreamKind) -> Option<StreamKind>;

    fn own_seats(&self, symbol: Symbol, kind: StreamKind) -> BTreeSet<StreamKind> {
        let base = StreamKind::base(symbol);
        std::iter::once(kind).chain(self.companion(kind)).filter(|seat| *seat != base && self.takes_own_seat(*seat)).collect()
    }

    fn seats(&self, desired: &DesiredFeeds) -> usize {
        desired.iter().map(|(symbol, kinds)| 1 + kinds.iter().flat_map(|kind| self.own_seats(*symbol, *kind)).collect::<BTreeSet<_>>().len()).sum()
    }
}

#[derive(Clone)]
pub struct Restart(Arc<watch::Sender<u64>>);

impl Restart {
    pub fn new() -> (Restart, watch::Receiver<u64>) {
        let (sender, receiver) = watch::channel(0);
        (Restart(Arc::new(sender)), receiver)
    }

    pub fn request(&self) {
        self.0.send_modify(|asked| *asked += 1);
    }
}

pub trait MarketStream: Send + Sync + 'static {
    fn seat_rules(&self) -> Arc<dyn SeatRules>;
    fn set_desired(&self, desired: DesiredFeeds);
    fn watch_desired(&self) -> watch::Receiver<DesiredFeeds>;
    fn set_venue(&self, _venue: Venue) {}
    fn vi_history(&self) -> Option<ViHistory> {
        None
    }
    fn forget_vi_history(&self) {}
    fn restart(&self) {}
}
