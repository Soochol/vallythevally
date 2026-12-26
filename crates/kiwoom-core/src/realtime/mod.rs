pub(crate) mod account_detail;
mod market_data;
pub(crate) mod parse;
#[cfg(test)]
mod tests;

use std::collections::BTreeSet;

use domain::{IndexCode, Price, StockCode, Symbol, TimeOfDay, Venue, Volume};

use crate::error::WsRejection;
use crate::secret::AccountNumber;
use crate::wire::{AccountFill, AccountKind, WireError, WsControl};

pub use market_data::{book_data, book_expected_data, quote_data, to_market_data};
pub use parse::{
    FidText, hhmmss, index_level, level_centi, parse_broker_side, parse_broker_sides, parse_real_fields, parse_real_item, parse_ws_frame, reg_message, remove_message, signed_level_centi, vi_reg_message,
    vi_release_time,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Exchange {
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TradeSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RealTick {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Price,
    pub qty: Volume,
    pub exchange: Option<Exchange>,
    pub day: Option<DayTotals>,
    pub strength_centi: Option<u64>,
    pub same_time_ratio_centi: Option<u64>,
    pub side: Option<TradeSide>,
}

pub const BOOK_DEPTH: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayTotals {
    pub change_centi: i64,
    pub cumulative: Volume,
    pub traded_million_won: Option<u64>,
    pub open: Option<Price>,
    pub high: Option<Price>,
    pub low: Option<Price>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookLevel {
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpectedTrade {
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpectedQuote {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Price,
    pub change_centi: i64,
    pub expected_qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookRange {
    pub max_ask: Option<Price>,
    pub min_bid: Option<Price>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookSnapshot {
    pub symbol: Symbol,
    pub venue: Venue,
    pub hhmmss: TimeOfDay,
    pub asks: [Option<BookLevel>; BOOK_DEPTH],
    pub bids: [Option<BookLevel>; BOOK_DEPTH],
    pub total_ask_qty: Volume,
    pub total_bid_qty: Volume,
    pub expected: Option<ExpectedTrade>,
    pub extracted_range: Option<BookRange>,
}

impl BookSnapshot {
    pub fn has_quantity(&self) -> bool {
        self.asks.iter().chain(&self.bids).flatten().any(|level| level.qty.0 > 0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookFrame {
    pub registered: BookSnapshot,
    pub exchanges: [Option<BookSnapshot>; 2],
    pub expected_previous_close: Option<Price>,
}

impl BookFrame {
    pub fn books(&self) -> impl Iterator<Item = &BookSnapshot> {
        std::iter::once(&self.registered).chain(self.exchanges.iter().flatten())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RealProgramTrade {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Option<Price>,
    pub sell_qty: Volume,
    pub sell_amount_million_won: u64,
    pub buy_qty: Volume,
    pub buy_amount_million_won: u64,
    pub net_buy_qty: i64,
    pub net_buy_qty_change: i64,
    pub net_buy_amount_million_won: i64,
    pub net_buy_amount_change_million_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerEntry {
    pub member_code: String,
    pub member_name: String,
    pub cumulative_qty: Volume,
    pub change_qty: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerSnapshot {
    pub symbol: Symbol,
    pub sells: Vec<BrokerEntry>,
    pub buys: Vec<BrokerEntry>,
    pub foreign_est_net_qty: Option<i64>,
    pub foreign_est_net_change: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AfterHoursTotals {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub total_ask_qty: Volume,
    pub total_bid_qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum StreamKind {
    Trades,
    Index,
    Book(Venue),
    AfterHours,
    Program,
    Brokers,
}

impl StreamKind {
    pub fn base(symbol: Symbol) -> StreamKind {
        match symbol {
            Symbol::Stock(_) => StreamKind::Trades,
            Symbol::Index(_) => StreamKind::Index,
        }
    }

    pub fn serves(self, symbol: Symbol) -> bool {
        match symbol {
            Symbol::Stock(_) => self != StreamKind::Index,
            Symbol::Index(_) => self == StreamKind::Index,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ViMarket {
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViAlert {
    pub code: StockCode,
    pub market: ViMarket,
    pub direction: Option<ViDirection>,
    pub trigger_price: Option<Price>,
    pub static_base: Option<Price>,
    pub triggered: TimeOfDay,
    pub released: Option<TimeOfDay>,
}

pub fn kiwoom_stock_code(code: StockCode, venue: Venue) -> String {
    let suffix = match venue {
        Venue::Combined => "_AL",
        Venue::Krx => "",
        Venue::Nxt => "_NX",
    };
    format!("{}{suffix}", code.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Hash, Eq, PartialOrd, Ord)]
pub enum RealType {
    Trade,
    Index,
    Book,
    Program,
    Broker,
    AfterHours,
    BookKrx,
    BookNxt,
    Expected,
}

impl RealType {
    pub const ALL: [RealType; 9] =
        [RealType::Trade, RealType::Index, RealType::Book, RealType::Program, RealType::Broker, RealType::AfterHours, RealType::BookKrx, RealType::BookNxt, RealType::Expected];

    pub fn book(venue: Venue) -> RealType {
        match venue {
            Venue::Combined => RealType::Book,
            Venue::Krx => RealType::BookKrx,
            Venue::Nxt => RealType::BookNxt,
        }
    }

    pub fn has_own_code(self) -> bool {
        matches!(self, RealType::BookKrx | RealType::BookNxt)
    }

    pub(super) fn item_venue(self) -> Venue {
        match self {
            RealType::BookKrx => Venue::Krx,
            RealType::BookNxt => Venue::Nxt,
            _ => Venue::Combined,
        }
    }

    pub fn of(symbol: Symbol) -> RealType {
        match symbol {
            Symbol::Stock(_) => RealType::Trade,
            Symbol::Index(_) => RealType::Index,
        }
    }

    pub fn serves(self, symbol: Symbol) -> bool {
        match symbol {
            Symbol::Stock(_) => self != RealType::Index,
            Symbol::Index(_) => self == RealType::Index,
        }
    }

    pub fn companion(self) -> Option<RealType> {
        matches!(self, RealType::Book | RealType::BookKrx | RealType::BookNxt).then_some(RealType::AfterHours)
    }

    pub fn as_wire(self) -> &'static str {
        match self {
            RealType::Trade => "0B",
            RealType::Index => "0J",
            RealType::Book | RealType::BookKrx | RealType::BookNxt => "0D",
            RealType::Program => "0w",
            RealType::Broker => "0F",
            RealType::AfterHours => "0E",
            RealType::Expected => "0H",
        }
    }
}

pub type Registrations = BTreeSet<(RealType, Symbol)>;

pub const MARKET_TYPES: [RealType; 6] = [RealType::Trade, RealType::Index, RealType::Book, RealType::Program, RealType::Broker, RealType::AfterHours];

pub const REG_BATCH: usize = 50;

pub const VI_REAL_TYPE: &str = "1h";
pub const VI_ITEM: &str = "";

impl From<StreamKind> for RealType {
    fn from(kind: StreamKind) -> RealType {
        match kind {
            StreamKind::Trades => RealType::Trade,
            StreamKind::Index => RealType::Index,
            StreamKind::Book(venue) => RealType::book(venue),
            StreamKind::AfterHours => RealType::AfterHours,
            StreamKind::Program => RealType::Program,
            StreamKind::Brokers => RealType::Broker,
        }
    }
}

impl From<RealType> for StreamKind {
    fn from(kind: RealType) -> StreamKind {
        match kind {
            RealType::Trade => StreamKind::Trades,
            RealType::Index => StreamKind::Index,
            RealType::Book | RealType::BookKrx | RealType::BookNxt => StreamKind::Book(kind.item_venue()),
            RealType::AfterHours => StreamKind::AfterHours,
            RealType::Program => StreamKind::Program,
            RealType::Broker => StreamKind::Brokers,
            RealType::Expected => StreamKind::Trades,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountEvent {
    pub kind: AccountKind,
    pub account: AccountNumber,
    pub fill: Option<AccountFill>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsFrame {
    Ping,
    Ack { control: WsControl, result: Result<(), WsRejection> },
    Real(Vec<Result<RealItem, WireError>>),
    Other(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RealItem {
    Trade(RealTick),
    AuctionOnly,
    Expected(ExpectedQuote),
    NoExpectedPrice,
    Index { index: IndexCode, hhmmss: TimeOfDay, price: Price, cumulative: u64, change_centi: Option<i64> },
    Book(Box<BookFrame>),
    Program(RealProgramTrade),
    Broker(BrokerSnapshot),
    AfterHours(AfterHoursTotals),
    Vi(ViAlert),
    IgnoredVi,
    Account(AccountEvent),
    OtherType(String),
}
