use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use serde::Deserialize;

use super::{
    ChartBody, ChartRow, PriceScale, StockForeignHoldingsResponse, WON_PER_MILLION, WireError, index_price, optional,
    parse_kst_datetime, shares, stock_price, unsigned,
};
use crate::history;

pub const SHARES_PER_THOUSAND: u64 = 1_000;
pub const WON_PER_MILLION_U64: u64 = WON_PER_MILLION as u64;
const SQLITE_MAX_U64: u64 = i64::MAX as u64;

fn checked_sqlite_u64(value: u64, raw: &str) -> Result<u64, WireError> {
    if value > SQLITE_MAX_U64 {
        return Err(WireError(format!("값이 너무 큽니다: {raw:?}")));
    }
    Ok(value)
}

fn strict_price(s: &str, price: fn(&str) -> Result<Price, WireError>) -> Result<Price, WireError> {
    let parsed = price(s)?;
    checked_sqlite_u64(parsed.centi(), s)?;
    Ok(parsed)
}

pub fn strip_kiwoom_stock_code(raw: &str) -> Result<StockCode, WireError> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_suffix("_AL")
        .or_else(|| trimmed.strip_suffix("_NX"))
        .unwrap_or(trimmed);
    StockCode::parse(stripped).map_err(|e| WireError(format!("{e}: {raw:?}")))
}

pub fn parse_percent_basis_points(s: &str) -> Result<history::BasisPoints, WireError> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(WireError(format!("백분율이 아닙니다: {s:?}")));
    }
    let body = trimmed.strip_prefix('+').unwrap_or(trimmed);
    if body.is_empty() {
        return Err(WireError(format!("백분율이 아닙니다: {s:?}")));
    }
    let (whole_str, frac_str) = match body.split_once('.') {
        Some((whole, frac)) => {
            if frac.contains('.') || (whole.is_empty() && frac.is_empty()) {
                return Err(WireError(format!("백분율이 아닙니다: {s:?}")));
            }
            (whole, frac)
        }
        None => (body, ""),
    };
    if !whole_str.bytes().all(|b| b.is_ascii_digit()) || !frac_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(WireError(format!("백분율이 아닙니다: {s:?}")));
    }
    let whole: u32 = if whole_str.is_empty() {
        0
    } else {
        whole_str.parse().map_err(|_| WireError(format!("백분율이 범위를 넘습니다: {s:?}")))?
    };
    if whole > 100 || (whole == 100 && frac_str.bytes().any(|b| b != b'0')) {
        return Err(WireError(format!("백분율이 범위를 넘습니다: {s:?}")));
    }
    let frac_bytes = frac_str.as_bytes();
    let d1 = frac_bytes.first().map_or(0, |&b| u32::from(b - b'0'));
    let d2 = frac_bytes.get(1).map_or(0, |&b| u32::from(b - b'0'));
    let round_up = u32::from(frac_bytes.get(2).is_some_and(|&b| b >= b'5'));
    let total = whole * 100 + d1 * 10 + d2 + round_up;
    let bp = u16::try_from(total).map_err(|_| WireError(format!("백분율이 범위를 넘습니다: {s:?}")))?;
    history::BasisPoints::new(bp).map_err(|e| WireError(e.to_string()))
}

fn optional_scaled_u64(s: &str, factor: u64) -> Result<Option<u64>, WireError> {
    optional(s, unsigned)?
        .map(|n| {
            let scaled = n.checked_mul(factor).ok_or_else(|| WireError(format!("값이 너무 큽니다: {s:?}")))?;
            checked_sqlite_u64(scaled, s)
        })
        .transpose()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedChartRow {
    pub raw_time: String,
    pub reason: WireError,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHistoryChart<T> {
    pub rows: Vec<T>,
    pub dropped: Vec<DroppedChartRow>,
    pub empty_response: bool,
}

fn is_empty_daily_chart_row(r: &ChartRow) -> bool {
    r.dt.trim().is_empty()
        && r.open_pric.trim().is_empty()
        && r.high_pric.trim().is_empty()
        && r.low_pric.trim().is_empty()
        && r.cur_prc.trim().is_empty()
}

fn is_empty_minute_chart_row(r: &ChartRow) -> bool {
    r.cntr_tm.trim().is_empty()
        && r.open_pric.trim().is_empty()
        && r.high_pric.trim().is_empty()
        && r.low_pric.trim().is_empty()
        && r.cur_prc.trim().is_empty()
        && r.trde_qty.trim().is_empty()
}

fn parse_strict_daily_row(r: &ChartRow, price: fn(&str) -> Result<Price, WireError>) -> Result<history::DailyBar, WireError> {
    let day = KstDate::parse_yyyymmdd(r.dt.trim()).ok_or_else(|| WireError(format!("dt가 날짜가 아닙니다: {:?}", r.dt)))?;
    let (o, h, l, c) = (
        strict_price(&r.open_pric, price)?,
        strict_price(&r.high_pric, price)?,
        strict_price(&r.low_pric, price)?,
        strict_price(&r.cur_prc, price)?,
    );
    let v = Volume(checked_sqlite_u64(unsigned(&r.trde_qty)?, &r.trde_qty)?);
    let ohlcv = Ohlcv::try_new(o, h, l, c, v).map_err(|e| WireError(e.to_string()))?;
    let traded_won = optional_scaled_u64(&r.trde_prica, WON_PER_MILLION_U64)?;
    Ok(history::DailyBar { day, ohlcv, traded_won })
}

fn parse_strict_minute_row(
    r: &ChartRow,
    scale: PriceScale,
    price: fn(&str) -> Result<Price, WireError>,
) -> Result<(KstDate, history::MinuteBar), WireError> {
    let dt = parse_kst_datetime(r.cntr_tm.trim()).ok_or_else(|| WireError(format!("cntr_tm이 시각이 아닙니다: {:?}", r.cntr_tm)))?;
    let day = dt.kst_date();
    let minute_raw = u16::try_from(dt.kst_time_of_day().secs() / 60).map_err(|_| WireError(format!("분이 범위를 넘습니다: {:?}", r.cntr_tm)))?;
    let minute = history::MinuteOfDay::new(minute_raw).map_err(|e| WireError(e.to_string()))?;
    let (o, h, l, c) = (
        strict_price(&r.open_pric, price)?,
        strict_price(&r.high_pric, price)?,
        strict_price(&r.low_pric, price)?,
        strict_price(&r.cur_prc, price)?,
    );
    let v = Volume(checked_sqlite_u64(unsigned(&r.trde_qty)?, &r.trde_qty)?);
    let ohlcv = Ohlcv::try_new(o, h, l, c, v).map_err(|e| WireError(e.to_string()))?;
    let traded_won = if !r.trde_prica.trim().is_empty() {
        let scaled = unsigned(&r.trde_prica)?
            .checked_mul(WON_PER_MILLION_U64)
            .ok_or_else(|| WireError(format!("금액이 너무 큽니다: {:?}", r.trde_prica)))?;
        checked_sqlite_u64(scaled, &r.trde_prica)?
    } else if scale == PriceScale::StockWon {
        let computed = u64::try_from((u128::from(c.centi()) * u128::from(v.0)) / 100)
            .map_err(|_| WireError(format!("거래대금이 너무 큽니다: {:?}", r.cntr_tm)))?;
        checked_sqlite_u64(computed, &r.cntr_tm)?
    } else {
        0
    };
    Ok((day, history::MinuteBar::new(minute, ohlcv, traded_won)))
}

pub fn parse_history_daily_bars<B: ChartBody>(body: B) -> ParsedHistoryChart<history::DailyBar> {
    let rows = body.into_rows();
    if rows.is_empty() || rows.iter().all(is_empty_daily_chart_row) {
        return ParsedHistoryChart { rows: Vec::new(), dropped: Vec::new(), empty_response: true };
    }
    let price = match B::SCALE {
        PriceScale::StockWon => stock_price,
        PriceScale::IndexCenti => index_price,
    };
    let mut parsed = Vec::with_capacity(rows.len());
    let mut dropped = Vec::new();
    for r in rows.iter().rev() {
        if is_empty_daily_chart_row(r) {
            continue;
        }
        match parse_strict_daily_row(r, price) {
            Ok(bar) => parsed.push(bar),
            Err(reason) => dropped.push(DroppedChartRow { raw_time: r.dt.clone(), reason }),
        }
    }
    parsed.sort_by_key(|bar| bar.day);
    parsed.dedup_by_key(|bar| bar.day);
    ParsedHistoryChart { rows: parsed, dropped, empty_response: false }
}

pub fn parse_history_minute_bars<B: ChartBody>(body: B) -> ParsedHistoryChart<(KstDate, history::MinuteBar)> {
    let rows = body.into_rows();
    if rows.is_empty() || rows.iter().all(is_empty_minute_chart_row) {
        return ParsedHistoryChart { rows: Vec::new(), dropped: Vec::new(), empty_response: true };
    }
    let price = match B::SCALE {
        PriceScale::StockWon => stock_price,
        PriceScale::IndexCenti => index_price,
    };
    let mut parsed = Vec::with_capacity(rows.len());
    let mut dropped = Vec::new();
    for r in rows.iter().rev() {
        if is_empty_minute_chart_row(r) {
            continue;
        }
        match parse_strict_minute_row(r, B::SCALE, price) {
            Ok(bar) => parsed.push(bar),
            Err(reason) => dropped.push(DroppedChartRow { raw_time: r.cntr_tm.clone(), reason }),
        }
    }
    parsed.sort_by_key(|(day, bar)| (*day, bar.minute()));
    parsed.dedup_by_key(|(day, bar)| (*day, bar.minute()));
    ParsedHistoryChart { rows: parsed, dropped, empty_response: false }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedHistoryRow {
    pub raw_key: String,
    pub reason: WireError,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHistoryRows<T> {
    pub rows: Vec<T>,
    pub dropped: Vec<DroppedHistoryRow>,
    pub empty_response: bool,
}

fn collect_history_rows<R, T>(
    rows: &[R],
    is_empty: impl Fn(&R) -> bool,
    raw_key: impl Fn(&R) -> &str,
    parse: impl Fn(&R) -> Result<T, WireError>,
) -> ParsedHistoryRows<T> {
    if rows.is_empty() || rows.iter().all(&is_empty) {
        return ParsedHistoryRows { rows: Vec::new(), dropped: Vec::new(), empty_response: true };
    }
    let mut parsed = Vec::with_capacity(rows.len());
    let mut dropped = Vec::new();
    for row in rows {
        if is_empty(row) {
            continue;
        }
        match parse(row) {
            Ok(item) => parsed.push(item),
            Err(reason) => dropped.push(DroppedHistoryRow { raw_key: raw_key(row).to_owned(), reason }),
        }
    }
    ParsedHistoryRows { rows: parsed, dropped, empty_response: false }
}

impl StockForeignHoldingsResponse {
    pub fn parse_history_rows(&self) -> ParsedHistoryRows<history::ForeignHoldingDay> {
        collect_history_rows(
            &self.stk_frgnr,
            |r| r.dt.trim().is_empty() && r.poss_stkcnt.trim().is_empty() && r.wght.trim().is_empty(),
            |r| r.dt.as_str(),
            |r| {
                let day = KstDate::parse_yyyymmdd(r.dt.trim()).ok_or_else(|| WireError(format!("dt가 날짜가 아닙니다: {:?}", r.dt)))?;
                Ok(history::ForeignHoldingDay {
                    day,
                    shares: checked_sqlite_u64(shares(&r.poss_stkcnt)?, &r.poss_stkcnt)?,
                    weight: parse_percent_basis_points(&r.wght)?,
                })
            },
        )
    }
}

fn history_investor_scale(unit: history::InvestorUnit) -> u64 {
    match unit {
        history::InvestorUnit::Amount => WON_PER_MILLION_U64,
        history::InvestorUnit::Quantity => 1,
    }
}

fn parse_history_investor_flows(
    fields: [&str; 12],
    domestic_foreign: Option<&str>,
    scale: u64,
) -> Result<history::InvestorFlows, WireError> {
    Ok(history::InvestorFlows {
        individual: optional_scaled_u64(fields[0], scale)?,
        foreign: optional_scaled_u64(fields[1], scale)?,
        institution: optional_scaled_u64(fields[2], scale)?,
        fin_invest: optional_scaled_u64(fields[3], scale)?,
        insurance: optional_scaled_u64(fields[4], scale)?,
        trust: optional_scaled_u64(fields[5], scale)?,
        etc_fin: optional_scaled_u64(fields[6], scale)?,
        bank: optional_scaled_u64(fields[7], scale)?,
        pension: optional_scaled_u64(fields[8], scale)?,
        private_fund: optional_scaled_u64(fields[9], scale)?,
        nation: optional_scaled_u64(fields[10], scale)?,
        etc_corp: optional_scaled_u64(fields[11], scale)?,
        domestic_foreign: match domestic_foreign {
            Some(raw) => optional_scaled_u64(raw, scale)?,
            None => None,
        },
    })
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockInvestorChartResponse {
    stk_invsr_orgn_chart: Vec<StockInvestorChartRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct StockInvestorChartRow {
    dt: String,
    ind_invsr: String,
    frgnr_invsr: String,
    orgn: String,
    fnnc_invt: String,
    insrnc: String,
    invtrt: String,
    etc_fnnc: String,
    bank: String,
    penfnd_etc: String,
    samo_fund: String,
    natn: String,
    etc_corp: String,
    natfor: String,
}

impl StockInvestorChartRow {
    fn base_fields(&self) -> [&str; 12] {
        [
            &self.ind_invsr,
            &self.frgnr_invsr,
            &self.orgn,
            &self.fnnc_invt,
            &self.insrnc,
            &self.invtrt,
            &self.etc_fnnc,
            &self.bank,
            &self.penfnd_etc,
            &self.samo_fund,
            &self.natn,
            &self.etc_corp,
        ]
    }

    fn is_empty_sentinel(&self) -> bool {
        self.dt.trim().is_empty()
            && self.natfor.trim().is_empty()
            && self.base_fields().iter().all(|s| s.trim().is_empty())
    }
}

impl StockInvestorChartResponse {
    pub fn parse_rows(&self, side: history::InvestorSide, unit: history::InvestorUnit) -> ParsedHistoryRows<history::InvestorDay> {
        let scale = history_investor_scale(unit);
        collect_history_rows(
            &self.stk_invsr_orgn_chart,
            StockInvestorChartRow::is_empty_sentinel,
            |r| r.dt.as_str(),
            |r| {
                let day = KstDate::parse_yyyymmdd(r.dt.trim()).ok_or_else(|| WireError(format!("dt가 날짜가 아닙니다: {:?}", r.dt)))?;
                let flows = parse_history_investor_flows(r.base_fields(), Some(&r.natfor), scale)?;
                Ok(history::InvestorDay { day, side, unit, flows })
            },
        )
    }
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct AfterCloseInvestorTradeResponse {
    opaf_invsr_trde: Vec<AfterCloseInvestorRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct AfterCloseInvestorRow {
    stk_cd: String,
    ind_invsr: String,
    frgnr_invsr: String,
    orgn: String,
    fnnc_invt: String,
    insrnc: String,
    invtrt: String,
    etc_fnnc: String,
    bank: String,
    penfnd_etc: String,
    samo_fund: String,
    natn: String,
    etc_corp: String,
}

impl AfterCloseInvestorRow {
    fn base_fields(&self) -> [&str; 12] {
        [
            &self.ind_invsr,
            &self.frgnr_invsr,
            &self.orgn,
            &self.fnnc_invt,
            &self.insrnc,
            &self.invtrt,
            &self.etc_fnnc,
            &self.bank,
            &self.penfnd_etc,
            &self.samo_fund,
            &self.natn,
            &self.etc_corp,
        ]
    }

    fn is_empty_sentinel(&self) -> bool {
        self.stk_cd.trim().is_empty() && self.base_fields().iter().all(|s| s.trim().is_empty())
    }
}

impl AfterCloseInvestorTradeResponse {
    pub fn parse_rows(
        &self,
        day: KstDate,
        side: history::InvestorSide,
        unit: history::InvestorUnit,
    ) -> ParsedHistoryRows<(StockCode, history::InvestorDay)> {
        let scale = history_investor_scale(unit);
        collect_history_rows(
            &self.opaf_invsr_trde,
            AfterCloseInvestorRow::is_empty_sentinel,
            |r| r.stk_cd.as_str(),
            |r| {
                let code = strip_kiwoom_stock_code(&r.stk_cd)?;
                let flows = parse_history_investor_flows(r.base_fields(), None, scale)?;
                Ok((code, history::InvestorDay { day, side, unit, flows }))
            },
        )
    }
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct DailyStockPriceResponse {
    daly_stkpc: Vec<DailyStockPriceRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct DailyStockPriceRow {
    date: String,
    crd_remn_rt: String,
}

impl DailyStockPriceResponse {
    pub fn parse_credit_rows(&self) -> ParsedHistoryRows<history::CreditDay> {
        collect_history_rows(
            &self.daly_stkpc,
            |r| r.date.trim().is_empty() || r.crd_remn_rt.trim().is_empty(),
            |r| r.date.as_str(),
            |r| {
                let day = KstDate::parse_yyyymmdd(r.date.trim()).ok_or_else(|| WireError(format!("date가 날짜가 아닙니다: {:?}", r.date)))?;
                let balance_rate = parse_percent_basis_points(&r.crd_remn_rt)?;
                Ok(history::CreditDay { day, balance_rate })
            },
        )
    }
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockProgramStatusResponse {
    stk_prm_trde_prst: Vec<StockProgramStatusRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct StockProgramStatusRow {
    stk_cd: String,
    buy_cntr_qty: String,
    buy_cntr_amt: String,
    sel_cntr_qty: String,
    sel_cntr_amt: String,
}

impl StockProgramStatusRow {
    fn is_empty_sentinel(&self) -> bool {
        self.stk_cd.trim().is_empty()
            && self.buy_cntr_qty.trim().is_empty()
            && self.buy_cntr_amt.trim().is_empty()
            && self.sel_cntr_qty.trim().is_empty()
            && self.sel_cntr_amt.trim().is_empty()
    }
}

impl StockProgramStatusResponse {
    pub fn parse_rows(&self, day: KstDate) -> ParsedHistoryRows<(StockCode, history::ProgramDay)> {
        collect_history_rows(
            &self.stk_prm_trde_prst,
            StockProgramStatusRow::is_empty_sentinel,
            |r| r.stk_cd.as_str(),
            |r| {
                let code = strip_kiwoom_stock_code(&r.stk_cd)?;
                Ok((
                    code,
                    history::ProgramDay {
                        day,
                        buy_qty: optional_scaled_u64(&r.buy_cntr_qty, SHARES_PER_THOUSAND)?,
                        sell_qty: optional_scaled_u64(&r.sel_cntr_qty, SHARES_PER_THOUSAND)?,
                        buy_won: optional_scaled_u64(&r.buy_cntr_amt, WON_PER_MILLION_U64)?,
                        sell_won: optional_scaled_u64(&r.sel_cntr_amt, WON_PER_MILLION_U64)?,
                    },
                ))
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::kiwoom::wire::{
        DailyChartResponse, IndexDailyChartResponse, IndexMinuteChartResponse, MinuteChartResponse,
        signed, signed_decimal, signed_quantity,
    };

    fn fixture(name: &str) -> String {
        let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
    }

    #[test]
    fn unified_signed_code_and_percent_basis_point_parsers() {
        assert_eq!(signed_quantity("--123"), Ok(-123));
        assert_eq!(signed_quantity("+123"), Ok(123));
        assert_eq!(signed("--123"), Ok(-123));
        assert_eq!(signed("+123"), Ok(123));
        assert!(signed_quantity("").is_err());
        assert!(signed_quantity("--").is_err());

        assert_eq!(signed_decimal("+12.34"), Ok(12.34));
        assert_eq!(signed_decimal("--12.34"), Ok(-12.34));
        assert!(signed_decimal("abc").is_err());

        assert_eq!(strip_kiwoom_stock_code("999999_AL"), Ok(StockCode::parse("999999").unwrap()));
        assert_eq!(strip_kiwoom_stock_code("005930_NX"), Ok(StockCode::parse("005930").unwrap()));
        assert_eq!(strip_kiwoom_stock_code(" 000660 "), Ok(StockCode::parse("000660").unwrap()));
        assert!(strip_kiwoom_stock_code("005930_XX").is_err());
        assert!(strip_kiwoom_stock_code("").is_err());

        assert_eq!(parse_percent_basis_points("9.99").unwrap().get(), 999);
        assert_eq!(parse_percent_basis_points("+12.34").unwrap().get(), 1_234);
        assert_eq!(parse_percent_basis_points("0").unwrap().get(), 0);
        assert_eq!(parse_percent_basis_points("0.00").unwrap().get(), 0);
        assert_eq!(parse_percent_basis_points("9.5").unwrap().get(), 950);
        assert_eq!(parse_percent_basis_points("100.00").unwrap().get(), 10_000);
        assert_eq!(parse_percent_basis_points("100.000").unwrap().get(), 10_000);
        assert_eq!(parse_percent_basis_points("100").unwrap().get(), 10_000);
        for bad in ["-0.01", "-5", "100.004", "100.0001", "100.01", "101", "", " ", "+", ".", "12.3.4", "abc"] {
            assert!(parse_percent_basis_points(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn ka10060_synthetic_fixture_scales_amount_and_preserves_quantity() {
        let body: StockInvestorChartResponse = serde_json::from_str(&fixture("ka10060_synthetic")).unwrap();

        let amount = body.parse_rows(history::InvestorSide::Buy, history::InvestorUnit::Amount);
        assert!(!amount.empty_response);
        assert!(amount.dropped.is_empty());
        assert_eq!(amount.rows.len(), 2);
        assert_eq!(amount.rows[0].day, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(amount.rows[0].side, history::InvestorSide::Buy);
        assert_eq!(amount.rows[0].unit, history::InvestorUnit::Amount);
        assert_eq!(
            amount.rows[0].flows,
            history::InvestorFlows {
                individual: Some(1_250 * WON_PER_MILLION_U64),
                foreign: Some(840 * WON_PER_MILLION_U64),
                institution: Some(410 * WON_PER_MILLION_U64),
                fin_invest: Some(150 * WON_PER_MILLION_U64),
                insurance: Some(25 * WON_PER_MILLION_U64),
                trust: Some(60 * WON_PER_MILLION_U64),
                etc_fin: Some(0),
                bank: Some(12 * WON_PER_MILLION_U64),
                pension: Some(310 * WON_PER_MILLION_U64),
                private_fund: Some(45 * WON_PER_MILLION_U64),
                nation: None,
                etc_corp: Some(18 * WON_PER_MILLION_U64),
                domestic_foreign: Some(9 * WON_PER_MILLION_U64),
            }
        );

        let qty = body.parse_rows(history::InvestorSide::Sell, history::InvestorUnit::Quantity);
        assert!(!qty.empty_response);
        assert!(qty.dropped.is_empty());
        assert_eq!(qty.rows[0].flows.individual, Some(1_250));
        assert_eq!(qty.rows[0].flows.foreign, Some(840));
        assert_eq!(qty.rows[1].flows.domestic_foreign, None);
        assert_eq!(qty.rows[1].flows.nation, Some(2));
    }

    #[test]
    fn ka10066_synthetic_fixture_strips_suffixes_and_leaves_domestic_foreign_none() {
        let body: AfterCloseInvestorTradeResponse = serde_json::from_str(&fixture("ka10066_synthetic")).unwrap();
        let d = KstDate::new(2026, 11, 6).unwrap();

        let parsed = body.parse_rows(d, history::InvestorSide::Buy, history::InvestorUnit::Amount);
        assert!(!parsed.empty_response);
        assert!(parsed.dropped.is_empty());
        assert_eq!(parsed.rows.len(), 3);
        assert_eq!(parsed.rows[0].0, StockCode::parse("005930").unwrap());
        assert_eq!(parsed.rows[0].1.day, d);
        assert_eq!(parsed.rows[0].1.flows.individual, Some(2_100 * WON_PER_MILLION_U64));
        assert_eq!(parsed.rows[0].1.flows.foreign, Some(1_500 * WON_PER_MILLION_U64));
        assert_eq!(parsed.rows[0].1.flows.domestic_foreign, None);
        assert_eq!(parsed.rows[1].0, StockCode::parse("000660").unwrap());
        assert_eq!(parsed.rows[1].1.flows.insurance, None);
        assert_eq!(parsed.rows[2].0, StockCode::parse("035420").unwrap());

        let qty = body.parse_rows(d, history::InvestorSide::Sell, history::InvestorUnit::Quantity);
        assert_eq!(qty.rows[0].1.flows.individual, Some(2_100));
        assert_eq!(qty.rows[1].1.flows.foreign, Some(780));
    }

    #[test]
    fn ka10086_synthetic_fixture_parses_credit_basis_points_only() {
        let body: DailyStockPriceResponse = serde_json::from_str(&fixture("ka10086_synthetic")).unwrap();
        let parsed = body.parse_credit_rows();
        assert!(!parsed.empty_response);
        assert!(parsed.dropped.is_empty());
        assert_eq!(
            parsed.rows,
            vec![
                history::CreditDay {
                    day: KstDate::new(2026, 11, 6).unwrap(),
                    balance_rate: history::BasisPoints::new(999).unwrap(),
                },
                history::CreditDay {
                    day: KstDate::new(2026, 11, 5).unwrap(),
                    balance_rate: history::BasisPoints::new(32).unwrap(),
                },
                history::CreditDay {
                    day: KstDate::new(2026, 11, 4).unwrap(),
                    balance_rate: history::BasisPoints::new(0).unwrap(),
                },
            ]
        );
    }

    #[test]
    fn ka10086_empty_credit_rate_rows_are_skipped_as_sentinels() {
        let all_empty: DailyStockPriceResponse = serde_json::from_value(json!({
            "daly_stkpc": [
                {"date": "20261106", "crd_remn_rt": ""},
                {"date": "20261105", "crd_remn_rt": "   "}
            ]
        }))
        .unwrap();
        let parsed = all_empty.parse_credit_rows();
        assert!(parsed.empty_response);
        assert!(parsed.rows.is_empty());
        assert!(parsed.dropped.is_empty());

        let mixed: DailyStockPriceResponse = serde_json::from_value(json!({
            "daly_stkpc": [
                {"date": "20261106", "crd_remn_rt": "1.25"},
                {"date": "20261105", "crd_remn_rt": ""}
            ]
        }))
        .unwrap();
        let parsed_mixed = mixed.parse_credit_rows();
        assert!(!parsed_mixed.empty_response);
        assert_eq!(parsed_mixed.rows.len(), 1);
        assert!(parsed_mixed.dropped.is_empty());
    }

    #[test]
    fn ka90004_synthetic_fixture_converts_thousand_shares_and_million_won() {
        let body: StockProgramStatusResponse = serde_json::from_str(&fixture("ka90004_synthetic")).unwrap();
        let d = KstDate::new(2026, 11, 6).unwrap();
        let parsed = body.parse_rows(d);
        assert!(!parsed.empty_response);
        assert!(parsed.dropped.is_empty());
        assert_eq!(
            parsed.rows,
            vec![
                (
                    StockCode::parse("005930").unwrap(),
                    history::ProgramDay {
                        day: d,
                        buy_qty: Some(42 * SHARES_PER_THOUSAND),
                        sell_qty: Some(35 * SHARES_PER_THOUSAND),
                        buy_won: Some(812 * WON_PER_MILLION_U64),
                        sell_won: Some(677 * WON_PER_MILLION_U64),
                    },
                ),
                (
                    StockCode::parse("000660").unwrap(),
                    history::ProgramDay {
                        day: d,
                        buy_qty: Some(18 * SHARES_PER_THOUSAND),
                        sell_qty: Some(12 * SHARES_PER_THOUSAND),
                        buy_won: Some(387 * WON_PER_MILLION_U64),
                        sell_won: Some(258 * WON_PER_MILLION_U64),
                    },
                ),
                (
                    StockCode::parse("035420").unwrap(),
                    history::ProgramDay {
                        day: d,
                        buy_qty: Some(5 * SHARES_PER_THOUSAND),
                        sell_qty: None,
                        buy_won: None,
                        sell_won: Some(91 * WON_PER_MILLION_U64),
                    },
                ),
            ]
        );
    }

    #[test]
    fn history_tr_parsers_drop_only_unreadable_rows_and_skip_empty_sentinels() {
        let inv: StockInvestorChartResponse = serde_json::from_value(json!({
            "stk_invsr_orgn_chart": [
                {"dt": "20261106", "ind_invsr": "10", "frgnr_invsr": "20"},
                {"dt": "bad-date", "ind_invsr": "10"},
                {"dt": "20261105", "ind_invsr": "not-a-num"},
                {"dt": "", "ind_invsr": "", "frgnr_invsr": ""}
            ]
        }))
        .unwrap();
        let parsed = inv.parse_rows(history::InvestorSide::Buy, history::InvestorUnit::Quantity);
        assert!(!parsed.empty_response);
        assert_eq!(parsed.rows.len(), 1);
        assert_eq!(parsed.dropped.len(), 2);
        assert_eq!(parsed.dropped[0].raw_key, "bad-date");
        assert_eq!(parsed.dropped[1].raw_key, "20261105");

        let empty_inv: StockInvestorChartResponse = serde_json::from_value(json!({
            "stk_invsr_orgn_chart": [{"dt": "", "ind_invsr": ""}]
        }))
        .unwrap();
        let parsed_empty = empty_inv.parse_rows(history::InvestorSide::Buy, history::InvestorUnit::Quantity);
        assert!(parsed_empty.empty_response);
        assert!(parsed_empty.rows.is_empty());
        assert!(parsed_empty.dropped.is_empty());

        let foreign: StockForeignHoldingsResponse = serde_json::from_value(json!({
            "stk_frgnr": [
                {"dt": "20261106", "poss_stkcnt": "+5000", "wght": "45.93"},
                {"dt": "20261105", "poss_stkcnt": "100", "wght": "101.00"},
                {"dt": "20261104", "poss_stkcnt": "-10", "wght": "1.00"},
                {"dt": "", "poss_stkcnt": "", "wght": ""}
            ]
        }))
        .unwrap();
        let parsed_foreign = foreign.parse_history_rows();
        assert!(!parsed_foreign.empty_response);
        assert_eq!(
            parsed_foreign.rows,
            vec![history::ForeignHoldingDay {
                day: KstDate::new(2026, 11, 6).unwrap(),
                shares: 5_000,
                weight: history::BasisPoints::new(4_593).unwrap(),
            }]
        );
        assert_eq!(parsed_foreign.dropped.len(), 2);

        let credit: DailyStockPriceResponse = serde_json::from_value(json!({
            "daly_stkpc": [
                {"date": "20261106", "crd_remn_rt": "1.25"},
                {"date": "20261105", "crd_remn_rt": "-0.50"},
                {"date": "bad", "crd_remn_rt": "1.00"}
            ]
        }))
        .unwrap();
        let parsed_credit = credit.parse_credit_rows();
        assert_eq!(parsed_credit.rows.len(), 1);
        assert_eq!(parsed_credit.dropped.len(), 2);

        let program: StockProgramStatusResponse = serde_json::from_value(json!({
            "stk_prm_trde_prst": [
                {"stk_cd": "005930_AL", "buy_cntr_qty": "2", "buy_cntr_amt": "3", "sel_cntr_qty": "4", "sel_cntr_amt": "5"},
                {"stk_cd": "005930_XX", "buy_cntr_qty": "2"},
                {"stk_cd": "000660", "buy_cntr_qty": "bad"}
            ]
        }))
        .unwrap();
        let parsed_program = program.parse_rows(KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_program.rows.len(), 1);
        assert_eq!(parsed_program.dropped.len(), 2);
    }

    #[test]
    fn sqlite_i64_max_overflow_drops_only_the_overflowing_row() {
        let above_i64 = (i64::MAX as u64 + 1).to_string();
        let million_overflow = (i64::MAX as u64 / WON_PER_MILLION_U64 + 1).to_string();

        let program: StockProgramStatusResponse = serde_json::from_value(json!({
            "stk_prm_trde_prst": [
                {"stk_cd": "005930", "buy_cntr_qty": "2", "buy_cntr_amt": "3", "sel_cntr_qty": "4", "sel_cntr_amt": "5"},
                {"stk_cd": "000660", "buy_cntr_qty": "2", "buy_cntr_amt": million_overflow, "sel_cntr_qty": "4", "sel_cntr_amt": "5"}
            ]
        }))
        .unwrap();
        let parsed_program = program.parse_rows(KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_program.rows.len(), 1);
        assert_eq!(parsed_program.rows[0].0, StockCode::parse("005930").unwrap());
        assert_eq!(parsed_program.dropped.len(), 1);
        assert_eq!(parsed_program.dropped[0].raw_key, "000660");

        let inv: StockInvestorChartResponse = serde_json::from_value(json!({
            "stk_invsr_orgn_chart": [
                {"dt": "20261106", "ind_invsr": "10"},
                {"dt": "20261105", "ind_invsr": million_overflow}
            ]
        }))
        .unwrap();
        let parsed_inv = inv.parse_rows(history::InvestorSide::Buy, history::InvestorUnit::Amount);
        assert_eq!(parsed_inv.rows.len(), 1);
        assert_eq!(parsed_inv.rows[0].day, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_inv.dropped.len(), 1);
        assert_eq!(parsed_inv.dropped[0].raw_key, "20261105");

        let foreign: StockForeignHoldingsResponse = serde_json::from_value(json!({
            "stk_frgnr": [
                {"dt": "20261106", "poss_stkcnt": "5000", "wght": "10.00"},
                {"dt": "20261105", "poss_stkcnt": above_i64, "wght": "10.00"}
            ]
        }))
        .unwrap();
        let parsed_foreign = foreign.parse_history_rows();
        assert_eq!(parsed_foreign.rows.len(), 1);
        assert_eq!(parsed_foreign.rows[0].day, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_foreign.dropped.len(), 1);
        assert_eq!(parsed_foreign.dropped[0].raw_key, "20261105");

        let daily: DailyChartResponse = serde_json::from_value(json!({
            "stk_dt_pole_chart_qry": [
                {"dt": "20261106", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "50", "trde_prica": "5"},
                {"dt": "20261105", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": above_i64, "trde_prica": "5"},
                {"dt": "20261104", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "50", "trde_prica": million_overflow}
            ]
        }))
        .unwrap();
        let parsed_daily = parse_history_daily_bars(daily);
        assert_eq!(parsed_daily.rows.len(), 1);
        assert_eq!(parsed_daily.rows[0].day, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_daily.dropped.len(), 2);

        let minute: MinuteChartResponse = serde_json::from_value(json!({
            "stk_min_pole_chart_qry": [
                {"cntr_tm": "20261106090200", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "10", "trde_prica": "2"},
                {"cntr_tm": "20261106090100", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "10", "trde_prica": million_overflow},
                {"cntr_tm": "20261106090000", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": above_i64, "trde_prica": "2"}
            ]
        }))
        .unwrap();
        let parsed_minute = parse_history_minute_bars(minute);
        assert_eq!(parsed_minute.rows.len(), 1);
        assert_eq!(parsed_minute.rows[0].1.minute(), history::MinuteOfDay::new(542).unwrap());
        assert_eq!(parsed_minute.dropped.len(), 2);
    }

    #[test]
    fn strict_history_chart_parsers_drop_invalid_rows_and_detect_empty_ka20005() {
        let daily_mix: DailyChartResponse = serde_json::from_value(json!({
            "stk_dt_pole_chart_qry": [
                {"dt": "20261106", "open_pric": "1000", "high_pric": "1200", "low_pric": "900", "cur_prc": "1100", "trde_qty": "50", "trde_prica": "5"},
                {"dt": "20261105", "open_pric": "0", "high_pric": "1200", "low_pric": "900", "cur_prc": "1100", "trde_qty": "50", "trde_prica": "5"},
                {"dt": "20261104", "open_pric": "1000", "high_pric": "900", "low_pric": "1200", "cur_prc": "1100", "trde_qty": "50", "trde_prica": ""},
                {"dt": "bad-date", "open_pric": "1000", "high_pric": "1200", "low_pric": "900", "cur_prc": "1100", "trde_qty": "50", "trde_prica": ""},
                {"dt": "", "open_pric": "", "high_pric": "", "low_pric": "", "cur_prc": "", "trde_qty": "", "trde_prica": ""},
                {"dt": "20261103", "open_pric": "-1000", "high_pric": "+1100", "low_pric": "-950", "cur_prc": "+1050", "trde_qty": "20", "trde_prica": ""}
            ]
        }))
        .unwrap();
        let parsed_daily = parse_history_daily_bars(daily_mix);
        assert!(!parsed_daily.empty_response);
        assert_eq!(parsed_daily.rows.len(), 2);
        assert_eq!(parsed_daily.rows[0].day, KstDate::new(2026, 11, 3).unwrap());
        assert_eq!(parsed_daily.rows[0].traded_won, None);
        assert_eq!(parsed_daily.rows[1].day, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_daily.rows[1].traded_won, Some(5 * WON_PER_MILLION_U64));
        assert_eq!(parsed_daily.dropped.len(), 3);

        let real_bad_index: IndexDailyChartResponse = serde_json::from_str(&fixture("ka20006_001_19961104")).unwrap();
        let strict_index = parse_history_daily_bars(real_bad_index);
        assert!(!strict_index.empty_response);
        assert!(strict_index.dropped.iter().any(|d| d.raw_time == "19961104"));
        assert!(!strict_index.rows.iter().any(|b| b.day == KstDate::new(1996, 11, 4).unwrap()));

        let ka20005_empty: IndexMinuteChartResponse = serde_json::from_value(json!({
            "inds_min_pole_qry": [
                {"cntr_tm": "", "open_pric": "", "high_pric": "", "low_pric": "", "cur_prc": "", "trde_qty": "", "trde_prica": ""}
            ]
        }))
        .unwrap();
        let parsed_empty = parse_history_minute_bars(ka20005_empty);
        assert!(parsed_empty.empty_response);
        assert!(parsed_empty.rows.is_empty());
        assert!(parsed_empty.dropped.is_empty());

        let stock_min: MinuteChartResponse = serde_json::from_value(json!({
            "stk_min_pole_chart_qry": [
                {"cntr_tm": "20261106090200", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "10", "trde_prica": "2"},
                {"cntr_tm": "20261106090100", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "-1000", "trde_qty": "10", "trde_prica": ""},
                {"cntr_tm": "20261106090000", "open_pric": "1000", "high_pric": "900", "low_pric": "1100", "cur_prc": "1000", "trde_qty": "10", "trde_prica": ""},
                {"cntr_tm": "", "open_pric": "", "high_pric": "", "low_pric": "", "cur_prc": "", "trde_qty": "", "trde_prica": ""}
            ]
        }))
        .unwrap();
        let parsed_stock_min = parse_history_minute_bars(stock_min);
        assert!(!parsed_stock_min.empty_response);
        assert_eq!(parsed_stock_min.dropped.len(), 1);
        assert_eq!(parsed_stock_min.rows.len(), 2);
        assert_eq!(parsed_stock_min.rows[0].0, KstDate::new(2026, 11, 6).unwrap());
        assert_eq!(parsed_stock_min.rows[0].1.minute(), history::MinuteOfDay::new(541).unwrap());
        assert_eq!(parsed_stock_min.rows[0].1.traded_won(), 10_000);
        assert_eq!(parsed_stock_min.rows[1].1.minute(), history::MinuteOfDay::new(542).unwrap());
        assert_eq!(parsed_stock_min.rows[1].1.traded_won(), 2 * WON_PER_MILLION_U64);

        let idx_min: IndexMinuteChartResponse = serde_json::from_value(json!({
            "inds_min_pole_qry": [
                {"cntr_tm": "20261106153000", "open_pric": "+505029", "high_pric": "+505969", "low_pric": "+505029", "cur_prc": "-505969", "trde_qty": "35375", "trde_prica": ""}
            ]
        }))
        .unwrap();
        let parsed_idx_min = parse_history_minute_bars(idx_min);
        assert!(!parsed_idx_min.empty_response);
        assert!(parsed_idx_min.dropped.is_empty());
        assert_eq!(parsed_idx_min.rows.len(), 1);
        assert_eq!(parsed_idx_min.rows[0].1.minute(), history::MinuteOfDay::new(930).unwrap());
        assert_eq!(parsed_idx_min.rows[0].1.traded_won(), 0);
    }
}
