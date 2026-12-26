use domain::{BarSession, Bucket, Feed, IndexCode, KstDate, KstTime, Ohlcv, Period, Price, StockCode, Symbol, TimeOfDay, Venue, Volume, Won};
use serde::{Deserialize, Serialize};

use crate::api_id::ApiId;
use crate::market::{MarketRequest, WON_PER_MILLION_U64};
pub use crate::market::rollup::{
    MAX_REPEATED_ROLLUP_CURSOR, MAX_STAGNANT_ROLLUP_PAGES, RollupStalled, RollupState, RollupStep, rollup_rows,
};
use crate::realtime::kiwoom_stock_code;
use crate::wire::{WireError, parse_kst_datetime, stock_price, unsigned};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KiwoomChartPeriod {
    Minute(Period),
    Day,
    Week,
    Month,
    Year,
}

pub const fn kiwoom_chart_period(period: Period) -> Option<KiwoomChartPeriod> {
    match period {
        Period::M1 | Period::M3 | Period::M5 | Period::M10 | Period::M15 | Period::M30 | Period::M60 => Some(KiwoomChartPeriod::Minute(period)),
        Period::Day => Some(KiwoomChartPeriod::Day),
        Period::Week => Some(KiwoomChartPeriod::Week),
        Period::Month => Some(KiwoomChartPeriod::Month),
        Period::Year => Some(KiwoomChartPeriod::Year),
        Period::M120 | Period::M240 | Period::Quarter => None,
    }
}

const ADJUSTED_PRICE: &str = "1";

macro_rules! stock_chart {
    ($name:ident, $api:ident, $resp:ty) => {
        #[derive(Serialize)]
        pub struct $name {
            stk_cd: String,
            base_dt: String,
            upd_stkpc_tp: &'static str,
        }
        impl $name {
            pub fn new(code: StockCode, venue: Venue, today: KstDate) -> Self {
                $name { stk_cd: kiwoom_stock_code(code, venue), base_dt: today.yyyymmdd(), upd_stkpc_tp: ADJUSTED_PRICE }
            }
        }
        impl MarketRequest for $name {
            const API_ID: ApiId = ApiId::$api;
            type Response = $resp;
        }
    };
}

macro_rules! index_chart {
    ($name:ident, $api:ident, $resp:ty) => {
        #[derive(Serialize)]
        pub struct $name {
            inds_cd: String,
            base_dt: String,
        }
        impl $name {
            pub fn new(code: IndexCode, today: KstDate) -> Self {
                $name { inds_cd: code.as_str().to_owned(), base_dt: today.yyyymmdd() }
            }
        }
        impl MarketRequest for $name {
            const API_ID: ApiId = ApiId::$api;
            type Response = $resp;
        }
    };
}

stock_chart!(DailyChart, Ka10081, DailyChartResponse);
stock_chart!(WeeklyChart, Ka10082, WeeklyChartResponse);
stock_chart!(MonthlyChart, Ka10083, MonthlyChartResponse);
stock_chart!(YearlyChart, Ka10094, YearlyChartResponse);
stock_chart!(RegularDailyChart, Ka11081, RegularDailyChartResponse);
stock_chart!(RegularWeeklyChart, Ka11082, RegularWeeklyChartResponse);
stock_chart!(RegularMonthlyChart, Ka11083, RegularMonthlyChartResponse);
stock_chart!(RegularYearlyChart, Ka11094, RegularYearlyChartResponse);
index_chart!(IndexDailyChart, Ka20006, IndexDailyChartResponse);
index_chart!(IndexWeeklyChart, Ka20007, IndexWeeklyChartResponse);
index_chart!(IndexMonthlyChart, Ka20008, IndexMonthlyChartResponse);
index_chart!(IndexYearlyChart, Ka20019, IndexYearlyChartResponse);

#[derive(Serialize)]
pub struct MinuteChart {
    stk_cd: String,
    tic_scope: String,
    upd_stkpc_tp: &'static str,
    base_dt: String,
}

impl MinuteChart {
    pub fn new(code: StockCode, venue: Venue, period: Period, today: KstDate) -> Option<Self> {
        Some(MinuteChart {
            stk_cd: kiwoom_stock_code(code, venue),
            tic_scope: tic_scope(period)?,
            upd_stkpc_tp: ADJUSTED_PRICE,
            base_dt: today.yyyymmdd(),
        })
    }
}

impl MarketRequest for MinuteChart {
    const API_ID: ApiId = ApiId::Ka10080;
    type Response = MinuteChartResponse;
}

#[derive(Serialize)]
pub struct RegularMinuteChart {
    stk_cd: String,
    tic_scope: String,
    upd_stkpc_tp: &'static str,
    base_dt: String,
}

impl RegularMinuteChart {
    pub fn new(code: StockCode, venue: Venue, period: Period, today: KstDate) -> Option<Self> {
        Some(RegularMinuteChart {
            stk_cd: kiwoom_stock_code(code, venue),
            tic_scope: tic_scope(period)?,
            upd_stkpc_tp: ADJUSTED_PRICE,
            base_dt: today.yyyymmdd(),
        })
    }
}

impl MarketRequest for RegularMinuteChart {
    const API_ID: ApiId = ApiId::Ka11080;
    type Response = RegularMinuteChartResponse;
}

pub fn uses_regular_chart_tr(feed: Feed, session: BarSession) -> bool {
    BarSession::for_feed(feed, session.is_regular()).is_regular()
}

#[derive(Serialize)]
pub struct IndexMinuteChart {
    inds_cd: String,
    tic_scope: String,
    base_dt: String,
}

impl IndexMinuteChart {
    pub fn new(code: IndexCode, period: Period, base_dt: KstDate) -> Option<Self> {
        Some(IndexMinuteChart { inds_cd: code.as_str().to_owned(), tic_scope: tic_scope(period)?, base_dt: base_dt.yyyymmdd() })
    }
}

impl MarketRequest for IndexMinuteChart {
    const API_ID: ApiId = ApiId::Ka20005;
    type Response = IndexMinuteChartResponse;
}

fn tic_scope(period: Period) -> Option<String> {
    match kiwoom_chart_period(period) {
        Some(KiwoomChartPeriod::Minute(p)) => p.minutes().map(|n| n.to_string()),
        _ => None,
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct ChartRow {
    pub dt: String,
    pub cntr_tm: String,
    pub open_pric: String,
    pub high_pric: String,
    pub low_pric: String,
    pub cur_prc: String,
    pub trde_qty: String,
    pub trde_prica: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriceScale {
    StockWon,
    IndexCenti,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowTime {
    Date,
    DateTime,
}

pub trait ChartBody {
    const SCALE: PriceScale;
    const TIME: RowTime;
    fn into_rows(self) -> Vec<ChartRow>;
}

macro_rules! chart_body {
    ($name:ident, $field:ident, $scale:ident, $time:ident) => {
        #[derive(Debug, Deserialize)]
        pub struct $name {
            $field: Vec<ChartRow>,
        }
        impl ChartBody for $name {
            const SCALE: PriceScale = PriceScale::$scale;
            const TIME: RowTime = RowTime::$time;
            fn into_rows(self) -> Vec<ChartRow> {
                self.$field
            }
        }
    };
}

chart_body!(MinuteChartResponse, stk_min_pole_chart_qry, StockWon, DateTime);
chart_body!(DailyChartResponse, stk_dt_pole_chart_qry, StockWon, Date);
chart_body!(WeeklyChartResponse, stk_stk_pole_chart_qry, StockWon, Date);
chart_body!(MonthlyChartResponse, stk_mth_pole_chart_qry, StockWon, Date);
chart_body!(YearlyChartResponse, stk_yr_pole_chart_qry, StockWon, Date);
chart_body!(IndexMinuteChartResponse, inds_min_pole_qry, IndexCenti, DateTime);
chart_body!(IndexDailyChartResponse, inds_dt_pole_qry, IndexCenti, Date);
chart_body!(IndexWeeklyChartResponse, inds_stk_pole_qry, IndexCenti, Date);
chart_body!(IndexMonthlyChartResponse, inds_mth_pole_qry, IndexCenti, Date);
chart_body!(IndexYearlyChartResponse, inds_yr_pole_qry, IndexCenti, Date);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeriodBar {
    pub bucket: Bucket,
    pub ohlcv: Ohlcv,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClampedBar {
    pub dt: String,
    pub cntr_tm: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChartRows {
    UnknownSymbol,
    Rows(Vec<PeriodBar>),
}

pub fn parse_chart<B: ChartBody>(body: B, period: Period) -> Result<ChartRows, WireError> {
    parse_chart_observing(body, period, |_| {})
}

pub fn parse_chart_observing<B: ChartBody>(body: B, period: Period, mut on_clamped: impl FnMut(&ClampedBar)) -> Result<ChartRows, WireError> {
    let rows = body.into_rows();
    if rows.first().is_some_and(|r| r.dt.is_empty() && r.cntr_tm.is_empty()) {
        return Ok(ChartRows::UnknownSymbol);
    }
    let price = match B::SCALE {
        PriceScale::StockWon => stock_price,
        PriceScale::IndexCenti => index_price,
    };
    let mut bars = rows
        .iter()
        .rev()
        .map(|r| {
            let mut bar = parse_chart_row(r, B::TIME, period, price, &mut on_clamped)?;
            if B::TIME == RowTime::Date {
                bar.ohlcv = bar.ohlcv.with_traded(chart_traded_won(&r.trde_prica, B::SCALE, period, &bar.ohlcv));
            }
            Ok(bar)
        })
        .collect::<Result<Vec<_>, WireError>>()?;
    bars.dedup_by_key(|b| b.bucket);
    Ok(ChartRows::Rows(bars))
}

pub fn parse_chart_row(
    r: &ChartRow,
    time: RowTime,
    period: Period,
    price: fn(&str) -> Result<Price, WireError>,
    on_clamped: &mut impl FnMut(&ClampedBar),
) -> Result<PeriodBar, WireError> {
    let t = match time {
        RowTime::Date => KstDate::parse_yyyymmdd(&r.dt)
            .map(|d| KstTime::from_kst_civil(d, TimeOfDay::MIDNIGHT))
            .ok_or_else(|| WireError(format!("dt가 날짜가 아닙니다: {:?}", r.dt)))?,
        RowTime::DateTime => parse_kst_datetime(&r.cntr_tm).ok_or_else(|| WireError(format!("cntr_tm이 시각이 아닙니다: {:?}", r.cntr_tm)))?,
    };
    let bucket = period.bucket(t);
    let (o, h, l, c) = (price(&r.open_pric)?, price(&r.high_pric)?, price(&r.low_pric)?, price(&r.cur_prc)?);
    let v = Volume(unsigned(&r.trde_qty)?);
    let ohlcv = match Ohlcv::try_new(o, h, l, c, v) {
        Ok(x) => x,
        Err(e) => {
            on_clamped(&ClampedBar { dt: r.dt.clone(), cntr_tm: r.cntr_tm.clone(), reason: e.to_string() });
            spanning(o, h, l, c, v)
        }
    };
    Ok(PeriodBar { bucket, ohlcv })
}

fn chart_traded_won(raw: &str, scale: PriceScale, period: Period, ohlcv: &Ohlcv) -> Option<Won> {
    let amount = unsigned(raw).ok()?;
    let volume = ohlcv.volume().0;
    if amount == 0 || volume == 0 {
        return (amount == 0 && volume == 0).then_some(Won(0));
    }
    let million_won = amount.checked_mul(WON_PER_MILLION_U64).map(Won);
    match scale {
        PriceScale::IndexCenti => million_won.filter(|_| period != Period::Year),
        PriceScale::StockWon if u128::from(amount) * 100_000 > u128::from(ohlcv.close().centi()) * u128::from(volume) => Some(Won(amount)),
        PriceScale::StockWon => million_won,
    }
}

pub fn spanning(o: Price, h: Price, l: Price, c: Price, v: Volume) -> Ohlcv {
    let high = o.max(h).max(l).max(c);
    let low = o.min(h).min(l).min(c);
    Ohlcv::try_new(o, high, low, c, v).expect("넓힌 고가·저가는 언제나 시가·종가를 감싼다")
}

pub fn index_price(s: &str) -> Result<Price, WireError> {
    Price::from_centi(unsigned(s)?).ok_or_else(|| WireError(format!("가격이 0입니다: {s:?}")))
}

fn null_as_empty<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Vec<T>, D::Error> {
    Ok(Option::<Vec<T>>::deserialize(deserializer)?.unwrap_or_default())
}

macro_rules! regular_chart_body {
    ($name:ident, $time:ident) => {
        #[derive(Debug, Default, Deserialize)]
        #[serde(default)]
        pub struct $name {
            #[serde(deserialize_with = "null_as_empty")]
            pub result_list: Vec<ChartRow>,
        }
        impl ChartBody for $name {
            const SCALE: PriceScale = PriceScale::StockWon;
            const TIME: RowTime = RowTime::$time;
            fn into_rows(self) -> Vec<ChartRow> {
                self.result_list
            }
        }
    };
}

regular_chart_body!(RegularMinuteChartResponse, DateTime);
regular_chart_body!(RegularDailyChartResponse, Date);
regular_chart_body!(RegularWeeklyChartResponse, Date);
regular_chart_body!(RegularMonthlyChartResponse, Date);
regular_chart_body!(RegularYearlyChartResponse, Date);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegularCloseRow {
    pub day: KstDate,
    pub close_won: u64,
}

impl RegularCloseRow {
    pub fn into_symbol_krx_close(self, code: StockCode) -> browser_contract::SymbolKrxClose {
        browser_contract::SymbolKrxClose {
            symbol: browser_contract::SymbolCode(Symbol::Stock(code).as_wire()),
            date: Some(browser_contract::KstDate(self.day)),
            price: Some(self.close_won as f64),
        }
    }
}

pub fn parse_regular_close(body: &RegularDailyChartResponse, base_dt: KstDate) -> Option<RegularCloseRow> {
    body.result_list
        .iter()
        .filter_map(|row| {
            let day = KstDate::parse_yyyymmdd(&row.dt)?;
            if day > base_dt {
                return None;
            }
            let close_won = unsigned(&row.cur_prc).ok().filter(|n| *n > 0)?;
            Some(RegularCloseRow { day, close_won })
        })
        .fold(None, |best: Option<RegularCloseRow>, row| match best {
            Some(current) if current.day >= row.day => Some(current),
            _ => Some(row),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tic_scope_maps_only_kiwoom_native_minute_periods() {
        for (period, expected) in [
            (Period::M1, Some("1")),
            (Period::M3, Some("3")),
            (Period::M5, Some("5")),
            (Period::M10, Some("10")),
            (Period::M15, Some("15")),
            (Period::M30, Some("30")),
            (Period::M60, Some("60")),
            (Period::M120, None),
            (Period::M240, None),
            (Period::Day, None),
            (Period::Week, None),
            (Period::Month, None),
            (Period::Quarter, None),
            (Period::Year, None),
        ] {
            assert_eq!(tic_scope(period).as_deref(), expected, "{period:?}");
        }
        let day = KstDate::new(2026, 11, 9).unwrap();
        let stock = StockCode::parse("005930").unwrap();
        for rollup in [Period::M120, Period::M240] {
            assert!(MinuteChart::new(stock, Venue::Combined, rollup, day).is_none());
            assert!(RegularMinuteChart::new(stock, Venue::Combined, rollup, day).is_none());
            assert!(IndexMinuteChart::new(IndexCode::KOSPI, rollup, day).is_none());
        }
        assert!(MinuteChart::new(stock, Venue::Combined, Period::M60, day).is_some());
        assert!(RegularMinuteChart::new(stock, Venue::Combined, Period::M60, day).is_some());
        assert!(IndexMinuteChart::new(IndexCode::KOSPI, Period::M60, day).is_some());
    }

    #[test]
    fn kiwoom_chart_period_classifies_all_periods() {
        for (period, expected) in [
            (Period::M1, Some(KiwoomChartPeriod::Minute(Period::M1))),
            (Period::M3, Some(KiwoomChartPeriod::Minute(Period::M3))),
            (Period::M5, Some(KiwoomChartPeriod::Minute(Period::M5))),
            (Period::M10, Some(KiwoomChartPeriod::Minute(Period::M10))),
            (Period::M15, Some(KiwoomChartPeriod::Minute(Period::M15))),
            (Period::M30, Some(KiwoomChartPeriod::Minute(Period::M30))),
            (Period::M60, Some(KiwoomChartPeriod::Minute(Period::M60))),
            (Period::M120, None),
            (Period::M240, None),
            (Period::Day, Some(KiwoomChartPeriod::Day)),
            (Period::Week, Some(KiwoomChartPeriod::Week)),
            (Period::Month, Some(KiwoomChartPeriod::Month)),
            (Period::Quarter, None),
            (Period::Year, Some(KiwoomChartPeriod::Year)),
        ] {
            assert_eq!(kiwoom_chart_period(period), expected, "{period:?}");
        }
    }
}
