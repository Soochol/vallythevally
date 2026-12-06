use domain::{Feed, KstDate, Venue};

pub const SCHEMA_VERSION: i64 = 1;
pub const PAGE_SIZE: u32 = 16_384;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum HistoryVenue {
    Krx = 0,
    Nxt = 1,
    Combined = 2,
    Index = 3,
}

impl HistoryVenue {
    pub const fn as_i64(self) -> i64 {
        self as i64
    }

    pub const fn from_i64(value: i64) -> Option<Self> {
        match value {
            0 => Some(Self::Krx),
            1 => Some(Self::Nxt),
            2 => Some(Self::Combined),
            3 => Some(Self::Index),
            _ => None,
        }
    }

    pub const fn from_venue(venue: Venue) -> Self {
        match venue {
            Venue::Krx => Self::Krx,
            Venue::Nxt => Self::Nxt,
            Venue::Combined => Self::Combined,
        }
    }

    pub const fn from_feed(feed: Feed) -> Self {
        match feed {
            Feed::Stock(_, venue) => Self::from_venue(venue),
            Feed::Index(_) => Self::Index,
        }
    }

    pub const fn to_venue(self) -> Option<Venue> {
        match self {
            Self::Krx => Some(Venue::Krx),
            Self::Nxt => Some(Venue::Nxt),
            Self::Combined => Some(Venue::Combined),
            Self::Index => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum DataKind {
    Minute = 0,
    Daily = 1,
    Investor = 2,
    Program = 3,
    StockDay = 4,
}

impl DataKind {
    pub const ALL: [DataKind; 5] = [
        DataKind::Minute,
        DataKind::Daily,
        DataKind::Investor,
        DataKind::Program,
        DataKind::StockDay,
    ];

    pub const fn as_i64(self) -> i64 {
        self as i64
    }

    pub const fn from_i64(value: i64) -> Option<Self> {
        match value {
            0 => Some(Self::Minute),
            1 => Some(Self::Daily),
            2 => Some(Self::Investor),
            3 => Some(Self::Program),
            4 => Some(Self::StockDay),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum InvestorSide {
    Buy = 1,
    Sell = 2,
}

impl InvestorSide {
    pub const fn as_i64(self) -> i64 {
        self as i64
    }

    pub const fn from_i64(value: i64) -> Option<Self> {
        match value {
            1 => Some(Self::Buy),
            2 => Some(Self::Sell),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum InvestorUnit {
    Amount = 1,
    Quantity = 2,
}

impl InvestorUnit {
    pub const fn as_i64(self) -> i64 {
        self as i64
    }

    pub const fn from_i64(value: i64) -> Option<Self> {
        match value {
            1 => Some(Self::Amount),
            2 => Some(Self::Quantity),
            _ => None,
        }
    }
}

pub fn day_to_int(date: KstDate) -> i64 {
    i64::from(date.year()) * 10_000 + i64::from(date.month()) * 100 + i64::from(date.day())
}

pub fn int_to_day(value: i64) -> Option<KstDate> {
    if !(10_000..=99_991_231).contains(&value) {
        return None;
    }
    let year = i32::try_from(value / 10_000).ok()?;
    let month = u8::try_from((value / 100) % 100).ok()?;
    let day = u8::try_from(value % 100).ok()?;
    KstDate::new(year, month, day)
}

pub const SCHEMA_STATEMENTS: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS minute_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        day INTEGER NOT NULL,
        bars INTEGER NOT NULL,
        body BLOB NOT NULL,
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS idx_minute_days_venue_day ON minute_days (venue, day)",
    "CREATE TABLE IF NOT EXISTS daily_bars (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        day INTEGER NOT NULL,
        open INTEGER,
        high INTEGER,
        low INTEGER,
        close INTEGER NOT NULL,
        volume INTEGER,
        traded_won INTEGER,
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS investor_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        day INTEGER NOT NULL,
        side INTEGER NOT NULL,
        unit INTEGER NOT NULL,
        individual INTEGER,
        foreign_ INTEGER,
        institution INTEGER,
        fin_invest INTEGER,
        insurance INTEGER,
        trust INTEGER,
        etc_fin INTEGER,
        bank INTEGER,
        pension INTEGER,
        private_fund INTEGER,
        nation INTEGER,
        etc_corp INTEGER,
        domestic_foreign INTEGER,
        PRIMARY KEY (symbol, venue, day, side, unit)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS program_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        day INTEGER NOT NULL,
        buy_qty INTEGER,
        sell_qty INTEGER,
        buy_won INTEGER,
        sell_won INTEGER,
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS stock_days (
        symbol TEXT NOT NULL,
        day INTEGER NOT NULL,
        foreign_shares INTEGER,
        foreign_weight_bp INTEGER,
        credit_balance_bp INTEGER,
        PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS seals (
        kind INTEGER PRIMARY KEY,
        sealed_through INTEGER NOT NULL
    )",
    "CREATE TABLE IF NOT EXISTS fill_progress (
        kind INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        filled_from INTEGER,
        earliest INTEGER,
        rebuilding INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (kind, symbol, venue)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS adjustment_events (
        symbol TEXT NOT NULL,
        day INTEGER NOT NULL,
        ratio_num INTEGER NOT NULL,
        ratio_den INTEGER NOT NULL,
        found_on INTEGER NOT NULL,
        rebuilt_on INTEGER,
        PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS store_meta (
        schema_version INTEGER NOT NULL
    )",
];

#[cfg(test)]
mod tests {
    use domain::{IndexCode, StockCode};

    use super::*;

    #[test]
    fn enum_integer_conversions_round_trip_and_reject_unknown() {
        for venue in [HistoryVenue::Krx, HistoryVenue::Nxt, HistoryVenue::Combined, HistoryVenue::Index] {
            assert_eq!(HistoryVenue::from_i64(venue.as_i64()), Some(venue));
        }
        assert_eq!(HistoryVenue::from_i64(-1), None);
        assert_eq!(HistoryVenue::from_i64(4), None);

        for venue in Venue::ALL {
            let history = HistoryVenue::from_venue(venue);
            assert_eq!(history.to_venue(), Some(venue));
            let feed = Feed::Stock(StockCode::parse("005930").unwrap(), venue);
            assert_eq!(HistoryVenue::from_feed(feed), history);
        }
        assert_eq!(HistoryVenue::from_feed(Feed::Index(IndexCode::KOSPI)), HistoryVenue::Index);
        assert_eq!(HistoryVenue::Index.to_venue(), None);

        for kind in DataKind::ALL {
            assert_eq!(DataKind::from_i64(kind.as_i64()), Some(kind));
        }
        assert_eq!(DataKind::from_i64(-1), None);
        assert_eq!(DataKind::from_i64(5), None);

        for side in [InvestorSide::Buy, InvestorSide::Sell] {
            assert_eq!(InvestorSide::from_i64(side.as_i64()), Some(side));
        }
        assert_eq!(InvestorSide::from_i64(0), None);
        assert_eq!(InvestorSide::from_i64(3), None);

        for unit in [InvestorUnit::Amount, InvestorUnit::Quantity] {
            assert_eq!(InvestorUnit::from_i64(unit.as_i64()), Some(unit));
        }
        assert_eq!(InvestorUnit::from_i64(0), None);
        assert_eq!(InvestorUnit::from_i64(3), None);
    }

    #[test]
    fn day_int_round_trips_and_rejects_invalid_dates() {
        let samples = [
            (KstDate::new(2024, 2, 29).unwrap(), 20_240_229),
            (KstDate::new(2026, 1, 1).unwrap(), 20_260_101),
            (KstDate::new(2026, 12, 31).unwrap(), 20_261_231),
        ];
        for (date, expected) in samples {
            assert_eq!(day_to_int(date), expected);
            assert_eq!(int_to_day(expected), Some(date));
        }
        for bad in [-20_260_101, -1, 0, 101, 20_260_001, 20_261_301, 20_260_229, 20_260_431, 100_000_101] {
            assert_eq!(int_to_day(bad), None, "{bad}");
        }
    }
}
