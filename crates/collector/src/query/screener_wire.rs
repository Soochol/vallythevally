use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use serde::{Deserialize, Serialize};
use broker_io::kiwoom::api::StockQuotes;
use broker_io::kiwoom::wire::{KrxDailyRow, KrxDayQuote, MillionWon, WireError};

pub const DAILY_PATH: &str = "/internal/screener/daily";
pub const DAY_QUOTES_PATH: &str = "/internal/screener/day-quotes";
pub const MAX_DAY_QUOTES: usize = StockQuotes::MAX;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DailyCursor {
    pub cont: String,
    pub lane: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DailyQuery {
    pub code: String,
    pub base: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cont: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
}

impl DailyQuery {
    pub fn new(code: StockCode, base: KstDate, cursor: Option<DailyCursor>) -> DailyQuery {
        let (cont, lane) = match cursor {
            Some(cursor) => (Some(cursor.cont), Some(cursor.lane)),
            None => (None, None),
        };
        DailyQuery { code: code.as_str().to_owned(), base: base.yyyymmdd(), cont, lane }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyBar {
    pub day: browser_contract::KstDate,
    pub open_centi: u64,
    pub high_centi: u64,
    pub low_centi: u64,
    pub close_centi: u64,
    pub volume: u64,
    pub traded_million_won: u64,
}

fn price_from_centi(field: &str, centi: u64) -> Result<Price, WireError> {
    Price::from_centi(centi).ok_or_else(|| WireError(format!("{field} 가격이 0입니다")))
}

fn ohlcv_from_centi(open: u64, high: u64, low: u64, close: u64, volume: u64) -> Result<Ohlcv, WireError> {
    Ohlcv::try_new(
        price_from_centi("openCenti", open)?,
        price_from_centi("highCenti", high)?,
        price_from_centi("lowCenti", low)?,
        price_from_centi("closeCenti", close)?,
        Volume(volume),
    )
    .map_err(|error| WireError(error.to_string()))
}

impl From<KrxDailyRow> for DailyBar {
    fn from(row: KrxDailyRow) -> DailyBar {
        DailyBar {
            day: browser_contract::KstDate(row.day),
            open_centi: row.ohlcv.open().centi(),
            high_centi: row.ohlcv.high().centi(),
            low_centi: row.ohlcv.low().centi(),
            close_centi: row.ohlcv.close().centi(),
            volume: row.ohlcv.volume().0,
            traded_million_won: row.traded.0,
        }
    }
}

impl TryFrom<DailyBar> for KrxDailyRow {
    type Error = WireError;

    fn try_from(bar: DailyBar) -> Result<KrxDailyRow, WireError> {
        let ohlcv = ohlcv_from_centi(bar.open_centi, bar.high_centi, bar.low_centi, bar.close_centi, bar.volume)?;
        Ok(KrxDailyRow { day: bar.day.0, ohlcv, traded: MillionWon(bar.traded_million_won) })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DailyPage {
    pub bars: Vec<DailyBar>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<DailyCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DayQuotesRequest {
    pub codes: Vec<String>,
}

impl DayQuotesRequest {
    pub fn from_codes(codes: &[StockCode]) -> DayQuotesRequest {
        DayQuotesRequest { codes: codes.iter().map(|code| code.as_str().to_owned()).collect() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayQuote {
    pub code: String,
    pub day: browser_contract::KstDate,
    pub open_centi: u64,
    pub high_centi: u64,
    pub low_centi: u64,
    pub close_centi: u64,
    pub volume: u64,
    pub traded_million_won: u64,
    pub base_centi: u64,
}

impl From<KrxDayQuote> for DayQuote {
    fn from(quote: KrxDayQuote) -> DayQuote {
        DayQuote {
            code: quote.code.as_str().to_owned(),
            day: browser_contract::KstDate(quote.day),
            open_centi: quote.ohlcv.open().centi(),
            high_centi: quote.ohlcv.high().centi(),
            low_centi: quote.ohlcv.low().centi(),
            close_centi: quote.ohlcv.close().centi(),
            volume: quote.ohlcv.volume().0,
            traded_million_won: quote.traded.0,
            base_centi: quote.base.centi(),
        }
    }
}

impl TryFrom<DayQuote> for KrxDayQuote {
    type Error = WireError;

    fn try_from(quote: DayQuote) -> Result<KrxDayQuote, WireError> {
        let code = StockCode::parse(&quote.code).map_err(|error| WireError(format!("{error}: {:?}", quote.code)))?;
        let ohlcv = ohlcv_from_centi(quote.open_centi, quote.high_centi, quote.low_centi, quote.close_centi, quote.volume)?;
        let base = price_from_centi("baseCenti", quote.base_centi)?;
        Ok(KrxDayQuote { code, day: quote.day.0, ohlcv, traded: MillionWon(quote.traded_million_won), base })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DayQuotesResponse {
    pub quotes: Vec<DayQuote>,
}
