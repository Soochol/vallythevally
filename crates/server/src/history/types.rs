use std::fmt;
use std::io;
use std::num::NonZeroU64;
use std::path::PathBuf;

use domain::{Feed, KstDate, Ohlcv, Period, StockCode, Venue};

use super::schema::day_to_int;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum DataKind {
    Minute,
    Daily,
    Investor,
    Program,
    ForeignHolding,
    Credit,
}

impl DataKind {
    pub const ALL: [DataKind; 6] = [
        DataKind::Minute,
        DataKind::Daily,
        DataKind::Investor,
        DataKind::Program,
        DataKind::ForeignHolding,
        DataKind::Credit,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum MinuteVenue {
    Krx,
    Nxt,
    Combined,
    Index,
}

impl MinuteVenue {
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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Series {
    Minute(Feed),
    Daily(Feed),
    Investor(StockCode, Venue),
    Program(StockCode, Venue),
    ForeignHolding(StockCode),
    Credit(StockCode),
}

impl Series {
    pub const fn kind(self) -> DataKind {
        match self {
            Series::Minute(_) => DataKind::Minute,
            Series::Daily(_) => DataKind::Daily,
            Series::Investor(_, _) => DataKind::Investor,
            Series::Program(_, _) => DataKind::Program,
            Series::ForeignHolding(_) => DataKind::ForeignHolding,
            Series::Credit(_) => DataKind::Credit,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum InvestorSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum InvestorUnit {
    Amount,
    Quantity,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct MinuteOfDay(u16);

impl MinuteOfDay {
    pub fn new(value: u16) -> Result<Self, HistoryError> {
        if value < 1440 {
            Ok(Self(value))
        } else {
            Err(HistoryError::InvalidMinute(value))
        }
    }

    pub const fn get(self) -> u16 {
        self.0
    }

    pub const fn hour(self) -> u8 {
        (self.0 / 60) as u8
    }

    pub const fn minute(self) -> u8 {
        (self.0 % 60) as u8
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteBar {
    minute: MinuteOfDay,
    ohlcv: Ohlcv,
    traded_won: u64,
}

impl MinuteBar {
    pub const fn new(minute: MinuteOfDay, ohlcv: Ohlcv, traded_won: u64) -> Self {
        Self { minute, ohlcv, traded_won }
    }

    pub const fn minute(self) -> MinuteOfDay {
        self.minute
    }

    pub const fn ohlcv(self) -> Ohlcv {
        self.ohlcv
    }

    pub const fn traded_won(self) -> u64 {
        self.traded_won
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinuteDay {
    day: KstDate,
    bars: Vec<MinuteBar>,
}

impl MinuteDay {
    pub fn new(day: KstDate, bars: Vec<MinuteBar>) -> Result<Self, HistoryError> {
        day_to_int(day)?;
        if bars.is_empty() {
            return Err(HistoryError::EmptyMinuteDay(day));
        }
        let mut prev = bars[0].minute();
        for bar in &bars[1..] {
            let next = bar.minute();
            if next <= prev {
                return Err(HistoryError::MinutesNotAscending { prev, next });
            }
            prev = next;
        }
        Ok(Self { day, bars })
    }

    pub(super) fn from_validated(day: KstDate, bars: Vec<MinuteBar>) -> Result<Self, HistoryError> {
        day_to_int(day)?;
        Ok(Self { day, bars })
    }

    pub const fn day(&self) -> KstDate {
        self.day
    }

    pub fn bars(&self) -> &[MinuteBar] {
        &self.bars
    }

    pub fn into_bars(self) -> Vec<MinuteBar> {
        self.bars
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyBar {
    pub day: KstDate,
    pub ohlcv: Ohlcv,
    pub traded_won: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InvestorFlows {
    pub individual: Option<u64>,
    pub foreign: Option<u64>,
    pub institution: Option<u64>,
    pub fin_invest: Option<u64>,
    pub insurance: Option<u64>,
    pub trust: Option<u64>,
    pub etc_fin: Option<u64>,
    pub bank: Option<u64>,
    pub pension: Option<u64>,
    pub private_fund: Option<u64>,
    pub nation: Option<u64>,
    pub etc_corp: Option<u64>,
    pub domestic_foreign: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvestorDay {
    pub day: KstDate,
    pub side: InvestorSide,
    pub unit: InvestorUnit,
    pub flows: InvestorFlows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramDay {
    pub day: KstDate,
    pub buy_qty: Option<u64>,
    pub sell_qty: Option<u64>,
    pub buy_won: Option<u64>,
    pub sell_won: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct BasisPoints(u16);

impl BasisPoints {
    pub fn new(value: u16) -> Result<Self, HistoryError> {
        if value <= 10_000 {
            Ok(Self(value))
        } else {
            Err(HistoryError::BasisPointsOutOfRange(value))
        }
    }

    pub const fn get(self) -> u16 {
        self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForeignHoldingDay {
    pub day: KstDate,
    pub shares: u64,
    pub weight: BasisPoints,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CreditDay {
    pub day: KstDate,
    pub balance_rate: BasisPoints,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AdjustmentRatio {
    num: NonZeroU64,
    den: NonZeroU64,
}

impl AdjustmentRatio {
    pub fn new(num: u64, den: u64) -> Result<Self, HistoryError> {
        let max = i64::MAX as u64;
        let (Some(n), Some(d)) = (NonZeroU64::new(num), NonZeroU64::new(den)) else {
            return Err(HistoryError::InvalidAdjustmentRatio { num, den });
        };
        if num > max || den > max {
            return Err(HistoryError::InvalidAdjustmentRatio { num, den });
        }
        Ok(Self { num: n, den: d })
    }

    pub const fn num(self) -> u64 {
        self.num.get()
    }

    pub const fn den(self) -> u64 {
        self.den.get()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdjustmentState {
    Pending { ratio: AdjustmentRatio, found_on: KstDate },
    Rebuilt { ratio: AdjustmentRatio, found_on: KstDate, rebuilt_on: KstDate },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PendingAdjustment {
    pub code: StockCode,
    pub day: KstDate,
    pub ratio: AdjustmentRatio,
    pub found_on: KstDate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FillBound {
    pub filled_from: KstDate,
    pub earliest: Option<KstDate>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeriesRead<T> {
    History { from: KstDate, through: KstDate, rows: T },
    CurrentPath,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VenueRebuild {
    pub venue: Venue,
    pub minute_days: Vec<MinuteDay>,
    pub minute_fill: Option<FillBound>,
    pub daily_bars: Vec<DailyBar>,
    pub daily_fill: Option<FillBound>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RebuildPlan {
    pub code: StockCode,
    pub adjustment_day: KstDate,
    pub rebuilt_on: KstDate,
    pub scale_minutes_before: Option<KstDate>,
    pub venues: Vec<VenueRebuild>,
}

#[derive(Debug)]
pub enum HistoryError {
    Io(io::Error),
    Sqlx(sqlx::Error),
    DirectoryNotWritable(PathBuf),
    WriterAlreadyRunning { path: PathBuf, pid: Option<u32> },
    UnsupportedSchemaVersion { found: i64, expected: i64 },
    Corrupt(String),
    DayOutOfRange(KstDate),
    InvalidMinute(u16),
    EmptyMinuteDay(KstDate),
    MinutesNotAscending { prev: MinuteOfDay, next: MinuteOfDay },
    BasisPointsOutOfRange(u16),
    InvalidAdjustmentRatio { num: u64, den: u64 },
    IntegerOutOfRange(&'static str),
    UnknownAdjustment { code: StockCode, day: KstDate },
    AlreadyRebuilt { code: StockCode, day: KstDate, rebuilt_on: KstDate },
    NotMinutePeriod(Period),
    DuplicateVenue(Venue),
    IncompleteRebuildVenues { code: StockCode, missing: Vec<Venue> },
    Codec(String),
}

impl fmt::Display for HistoryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            HistoryError::Io(e) => write!(f, "history io error: {e}"),
            HistoryError::Sqlx(e) => write!(f, "history sqlite error: {e}"),
            HistoryError::DirectoryNotWritable(path) => write!(f, "history directory is not writable: {}", path.display()),
            HistoryError::WriterAlreadyRunning { path, pid: Some(pid) } => {
                write!(f, "history writer is already running (pid {pid}, {})", path.display())
            }
            HistoryError::WriterAlreadyRunning { path, pid: None } => {
                write!(f, "history writer is already running (pid unknown, {})", path.display())
            }
            HistoryError::UnsupportedSchemaVersion { found, expected } => {
                write!(f, "unsupported history schema version: found {found}, expected {expected}")
            }
            HistoryError::Corrupt(msg) => write!(f, "corrupt history store: {msg}"),
            HistoryError::DayOutOfRange(day) => write!(f, "date out of history range (1900..=9999): {day}"),
            HistoryError::InvalidMinute(minute) => write!(f, "minute out of range (0..1440): {minute}"),
            HistoryError::EmptyMinuteDay(day) => write!(f, "minute day has no bars: {day}"),
            HistoryError::MinutesNotAscending { prev, next } => {
                write!(f, "minute bars are not strictly ascending: {} -> {}", prev.get(), next.get())
            }
            HistoryError::BasisPointsOutOfRange(bp) => write!(f, "basis points out of range (0..=10000): {bp}"),
            HistoryError::InvalidAdjustmentRatio { num, den } => {
                write!(f, "invalid adjustment ratio: {num}/{den}")
            }
            HistoryError::IntegerOutOfRange(field) => write!(f, "integer out of sqlite i64 range: {field}"),
            HistoryError::UnknownAdjustment { code, day } => {
                write!(f, "unknown adjustment event: {} on {day}", code.as_str())
            }
            HistoryError::AlreadyRebuilt { code, day, rebuilt_on } => {
                write!(f, "adjustment event already rebuilt on {rebuilt_on}: {} on {day}", code.as_str())
            }
            HistoryError::NotMinutePeriod(period) => write!(f, "period is not a minute period: {}", period.as_wire()),
            HistoryError::DuplicateVenue(venue) => write!(f, "duplicate venue in rebuild plan: {}", venue.as_wire()),
            HistoryError::IncompleteRebuildVenues { code, missing } => {
                let list: Vec<&str> = missing.iter().map(|v| v.as_wire()).collect();
                write!(f, "rebuild plan for {} omits stored venues: {}", code.as_str(), list.join(", "))
            }
            HistoryError::Codec(msg) => write!(f, "history codec error: {msg}"),
        }
    }
}

impl std::error::Error for HistoryError {}

impl From<io::Error> for HistoryError {
    fn from(error: io::Error) -> Self {
        HistoryError::Io(error)
    }
}

impl From<sqlx::Error> for HistoryError {
    fn from(error: sqlx::Error) -> Self {
        HistoryError::Sqlx(error)
    }
}
