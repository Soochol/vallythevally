use domain::{KstTime, StockCode, Symbol, Venue, Volume};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api_id::ApiId;
use crate::market::{MarketRequest, MillionWon, WON_PER_MILLION_U64, decimal, optional};
use crate::realtime::kiwoom_stock_code;
use crate::wire::{WireError, parse_kst_datetime, signed, unsigned};

#[derive(Serialize)]
pub struct StockQuotes {
    stk_cd: String,
}

impl StockQuotes {
    pub const MAX: usize = 100;

    pub fn new(codes: &[StockCode], venue: Venue) -> Option<Self> {
        (1..=Self::MAX).contains(&codes.len()).then(|| StockQuotes {
            stk_cd: codes.iter().map(|c| kiwoom_stock_code(*c, venue)).collect::<Vec<_>>().join("|"),
        })
    }

    pub fn of_venues(rows: &[(StockCode, Venue)]) -> Option<Self> {
        (1..=Self::MAX).contains(&rows.len()).then(|| StockQuotes {
            stk_cd: rows.iter().map(|(c, v)| kiwoom_stock_code(*c, *v)).collect::<Vec<_>>().join("|"),
        })
    }
}

impl MarketRequest for StockQuotes {
    const API_ID: ApiId = ApiId::Ka10095;
    type Response = StockQuotesResponse;
}

#[derive(Debug, Deserialize)]
pub struct StockQuotesResponse {
    #[serde(default, deserialize_with = "quote_rows")]
    pub atn_stk_infr: Vec<QuoteRow>,
}

fn quote_rows<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<QuoteRow>, D::Error> {
    let rows = Vec::<Value>::deserialize(deserializer)?;
    Ok(rows.into_iter().map(|row| {
        serde_json::from_value(row.clone()).unwrap_or_else(|_| QuoteRow {
            stk_cd: row["stk_cd"].as_str().unwrap_or("").to_owned(),
            ..QuoteRow::default()
        })
    }).collect())
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct QuoteRow {
    pub stk_cd: String,
    pub cur_prc: String,
    pub base_pric: String,
    pub pred_pre_sig: String,
    pub trde_qty: String,
    pub dt: String,
    pub cntr_tm: String,
    pub open_pric: String,
    pub high_pric: String,
    pub low_pric: String,
    pub trde_prica: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StockQuote {
    pub code: StockCode,
    pub venue: Venue,
    pub price_centi: u64,
    pub base_centi: u64,
    pub open_centi: Option<u64>,
    pub high_centi: Option<u64>,
    pub low_centi: Option<u64>,
    pub volume: Volume,
    pub traded: Option<MillionWon>,
    pub at: KstTime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DaySummaryRow {
    pub price_won: Option<u64>,
    pub base_won: Option<u64>,
    pub open_won: Option<u64>,
    pub high_won: Option<u64>,
    pub low_won: Option<u64>,
    pub volume: Option<u64>,
    pub trade_value_won: Option<u64>,
    pub at: Option<KstTime>,
}

impl DaySummaryRow {
    pub fn into_symbol_day_summary(self, code: StockCode, venue: Venue) -> browser_contract::SymbolDaySummary {
        let won = |won: Option<u64>| won.map(|w| w as f64);
        browser_contract::SymbolDaySummary {
            symbol: browser_contract::SymbolCode(Symbol::Stock(code).as_wire()),
            venue: venue.into(),
            price: won(self.price_won),
            previous_close: won(self.base_won),
            open: won(self.open_won),
            high: won(self.high_won),
            low: won(self.low_won),
            volume: self.volume,
            trade_value_won: self.trade_value_won,
            t: self.at.map(|at| browser_contract::UnixSeconds(at.unix())),
        }
    }
}

pub fn quote_row_code(stk_cd: &str) -> Result<(StockCode, Venue), WireError> {
    let (code, venue) = match (stk_cd.strip_suffix("_AL"), stk_cd.strip_suffix("_NX")) {
        (Some(code), _) => (code, Venue::Combined),
        (_, Some(code)) => (code, Venue::Nxt),
        _ => (stk_cd, Venue::Krx),
    };
    let code = StockCode::parse(code).map_err(|e| WireError(format!("{e}: {stk_cd:?}")))?;
    Ok((code, venue))
}

pub fn parse_quotes(body: StockQuotesResponse) -> Vec<StockQuote> {
    parse_quotes_observing(body, |_, _| {}, |_| {})
}

pub fn parse_quotes_observing(
    body: StockQuotesResponse,
    mut on_error: impl FnMut(&QuoteRow, &WireError),
    mut on_sign_mismatch: impl FnMut(&QuoteRow),
) -> Vec<StockQuote> {
    body.atn_stk_infr
        .iter()
        .filter(|r| !r.cur_prc.is_empty() && !r.base_pric.is_empty())
        .filter_map(|r| match parse_quote_row(r, &mut on_sign_mismatch) {
            Ok(q) => Some(q),
            Err(e) => {
                on_error(r, &e);
                None
            }
        })
        .collect()
}

fn parse_quote_row(r: &QuoteRow, on_sign_mismatch: &mut impl FnMut(&QuoteRow)) -> Result<StockQuote, WireError> {
    let (code, venue) = quote_row_code(&r.stk_cd)?;
    let won = |s: &str| unsigned(s)?.checked_mul(100).ok_or_else(|| WireError(format!("가격이 너무 큽니다: {s:?}")));
    let (price_centi, base_centi) = (won(&r.cur_prc)?, won(&r.base_pric)?);
    let at = parse_kst_datetime(&format!("{}{}", r.dt, r.cntr_tm)).ok_or_else(|| WireError(format!("dt·cntr_tm이 시각이 아닙니다: {:?} {:?}", r.dt, r.cntr_tm)))?;
    let computed = price_centi.cmp(&base_centi);
    let signalled = match r.pred_pre_sig.as_str() {
        "1" | "2" => Some(std::cmp::Ordering::Greater),
        "3" => Some(std::cmp::Ordering::Equal),
        "4" | "5" => Some(std::cmp::Ordering::Less),
        _ => None,
    };
    if signalled != Some(computed) {
        on_sign_mismatch(r);
    }
    let opt_won = |s: &str| unsigned(s).ok().filter(|n| *n > 0).and_then(|n| n.checked_mul(100));
    Ok(StockQuote {
        code,
        venue,
        price_centi,
        base_centi,
        open_centi: opt_won(&r.open_pric),
        high_centi: opt_won(&r.high_pric),
        low_centi: opt_won(&r.low_pric),
        volume: Volume(unsigned(&r.trde_qty)?),
        traded: unsigned(&r.trde_prica).ok().map(MillionWon),
        at,
    })
}

pub fn parse_day_summary(body: &StockQuotesResponse, code: StockCode, venue: Venue) -> DaySummaryRow {
    let present = |s: &str| unsigned(s).ok().filter(|n| *n > 0);
    body.atn_stk_infr
        .iter()
        .find(|r| quote_row_code(&r.stk_cd).is_ok_and(|row| row == (code, venue)))
        .map(|r| DaySummaryRow {
            price_won: present(&r.cur_prc),
            base_won: present(&r.base_pric),
            open_won: present(&r.open_pric),
            high_won: present(&r.high_pric),
            low_won: present(&r.low_pric),
            volume: present(&r.trde_qty),
            trade_value_won: present(&r.trde_prica).and_then(|million| million.checked_mul(WON_PER_MILLION_U64)),
            at: parse_kst_datetime(&format!("{}{}", r.dt, r.cntr_tm)),
        })
        .unwrap_or_default()
}

#[derive(Serialize)]
pub struct StockBasicInfo {
    stk_cd: String,
}

impl StockBasicInfo {
    pub fn new(code: StockCode) -> Self {
        StockBasicInfo { stk_cd: kiwoom_stock_code(code, Venue::Combined) }
    }
}

impl MarketRequest for StockBasicInfo {
    const API_ID: ApiId = ApiId::Ka10001;
    type Response = StockBasicInfoResponse;

    fn answers(&self, r: &StockBasicInfoResponse) -> bool {
        match r {
            StockBasicInfoResponse::UnknownSymbol => true,
            StockBasicInfoResponse::Found { kiwoom_code, .. } => *kiwoom_code == self.stk_cd,
        }
    }
}

#[derive(Deserialize)]
pub struct BasicInfoRow {
    stk_cd: String,
    stk_nm: String,
    mac: String,
    flo_stk: String,
    per: String,
    pbr: String,
    roe: String,
    eps: String,
    bps: String,
    for_exh_rt: String,
    #[serde(default)]
    crd_rt: Value,
    #[serde(default)]
    dstr_stk: Value,
    #[serde(default)]
    dstr_rt: Value,
    #[serde(rename = "250hgst")]
    high_250: String,
    #[serde(rename = "250lwst")]
    low_250: String,
    upl_pric: String,
    lst_pric: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct StockFundamentals {
    pub market_cap_won: Option<u64>,
    pub listed_shares: Option<u64>,
    pub floating_shares: Option<u64>,
    pub floating_pct: Option<f64>,
    pub per: Option<f64>,
    pub pbr: Option<f64>,
    pub roe_pct: Option<f64>,
    pub eps_won: Option<i64>,
    pub bps_won: Option<i64>,
    pub foreign_exhaustion_pct: Option<f64>,
    pub credit_rate: Option<f64>,
    pub high_250_won: Option<u64>,
    pub low_250_won: Option<u64>,
    pub upper_limit_won: Option<u64>,
    pub lower_limit_won: Option<u64>,
}

impl StockFundamentals {
    pub fn into_browser_fundamentals(self, code: StockCode) -> browser_contract::Fundamentals {
        browser_contract::Fundamentals {
            symbol: browser_contract::SymbolCode(Symbol::Stock(code).as_wire()),
            market_cap: self.market_cap_won,
            listed_shares: self.listed_shares,
            floating_shares: self.floating_shares,
            floating_rate: self.floating_pct,
            per: self.per,
            pbr: self.pbr,
            roe: self.roe_pct,
            eps: self.eps_won,
            bps: self.bps_won,
            foreign_exhaustion_rate: self.foreign_exhaustion_pct,
            credit_rate: self.credit_rate,
            high52w: self.high_250_won,
            low52w: self.low_250_won,
            upper_limit: self.upper_limit_won,
            lower_limit: self.lower_limit_won,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(try_from = "BasicInfoRow")]
pub enum StockBasicInfoResponse {
    UnknownSymbol,
    Found { kiwoom_code: String, fundamentals: Box<StockFundamentals> },
}

const WON_PER_EOK: u64 = 100_000_000;
const SHARES_PER_FLO_STK_UNIT: u64 = 1_000;
const SHARES_PER_DSTR_STK_UNIT: u64 = 1_000;

impl TryFrom<BasicInfoRow> for StockBasicInfoResponse {
    type Error = WireError;

    fn try_from(r: BasicInfoRow) -> Result<Self, WireError> {
        match (r.stk_cd.is_empty(), r.stk_nm.is_empty()) {
            (true, true) => return Ok(StockBasicInfoResponse::UnknownSymbol),
            (false, false) => {}
            _ => return Err(WireError(format!("종목코드와 종목명 중 하나만 비었습니다: {:?}", r.stk_cd))),
        }
        let scaled = |s: &str, by: u64| optional(s, unsigned)?.map(|n| n.checked_mul(by).ok_or_else(|| WireError(format!("값이 너무 큽니다: {s:?}")))).transpose();
        let fundamentals = StockFundamentals {
            market_cap_won: scaled(&r.mac, WON_PER_EOK)?,
            listed_shares: scaled(&r.flo_stk, SHARES_PER_FLO_STK_UNIT)?,
            floating_shares: r.dstr_stk.as_str().and_then(|s| optional(s, unsigned).ok().flatten()).and_then(|n| n.checked_mul(SHARES_PER_DSTR_STK_UNIT)),
            floating_pct: r.dstr_rt.as_str().and_then(|s| optional(s, decimal).ok().flatten()),
            per: optional(&r.per, decimal)?,
            pbr: optional(&r.pbr, decimal)?,
            roe_pct: optional(&r.roe, decimal)?,
            eps_won: optional(&r.eps, signed)?,
            bps_won: optional(&r.bps, signed)?,
            foreign_exhaustion_pct: optional(&r.for_exh_rt, decimal)?,
            credit_rate: r.crd_rt.as_str().and_then(|s| optional(s, decimal).ok().flatten()),
            high_250_won: optional(&r.high_250, unsigned)?,
            low_250_won: optional(&r.low_250, unsigned)?,
            upper_limit_won: optional(&r.upl_pric, unsigned)?,
            lower_limit_won: optional(&r.lst_pric, unsigned)?,
        };
        Ok(StockBasicInfoResponse::Found { kiwoom_code: r.stk_cd, fundamentals: Box::new(fundamentals) })
    }
}

pub fn parse_fundamentals(code: StockCode, response: StockBasicInfoResponse) -> Option<browser_contract::Fundamentals> {
    match response {
        StockBasicInfoResponse::UnknownSymbol => None,
        StockBasicInfoResponse::Found { fundamentals, .. } => Some(fundamentals.into_browser_fundamentals(code)),
    }
}
