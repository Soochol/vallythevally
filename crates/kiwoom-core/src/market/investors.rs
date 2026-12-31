use domain::{KstDate, KstTime, StockCode, TimeOfDay, Venue, Weekday};
use serde::{Deserialize, Serialize};

pub use browser_contract::InvestorUnit;

use crate::api_id::ApiId;
use crate::market::{DayPage, MarketRequest, PageDays, decimal, field, optional_field, page_days, shares, signed_i32};
use crate::realtime::kiwoom_stock_code;
use crate::wire::{signed, unsigned};

const AMOUNT: &str = "1";
const QUANTITY: &str = "2";
const NET_BUYING: &str = "0";
const SINGLE_SHARES: &str = "1";

const SESSION_OPEN_AT: TimeOfDay = match TimeOfDay::hms(8, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};
const SESSION_CLOSE_AT: TimeOfDay = match TimeOfDay::hms(20, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};

#[derive(Serialize)]
pub struct StockForeignHoldings {
    stk_cd: String,
}

impl StockForeignHoldings {
    pub fn new(code: StockCode) -> Self {
        StockForeignHoldings { stk_cd: kiwoom_stock_code(code, Venue::Krx) }
    }
}

impl MarketRequest for StockForeignHoldings {
    const API_ID: ApiId = ApiId::Ka10008;
    type Response = StockForeignHoldingsResponse;
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockForeignHoldingsResponse {
    stk_frgnr: Vec<ForeignHoldingRow>,
}

impl StockForeignHoldingsResponse {
    pub fn rows(&self) -> &[ForeignHoldingRow] {
        &self.stk_frgnr
    }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ForeignHoldingRow {
    dt: String,
    poss_stkcnt: String,
    wght: String,
}

impl ForeignHoldingRow {
    pub fn dt(&self) -> &str {
        &self.dt
    }

    pub fn poss_stkcnt(&self) -> &str {
        &self.poss_stkcnt
    }

    pub fn wght(&self) -> &str {
        &self.wght
    }
}

impl DayPage for StockForeignHoldingsResponse {
    type Day = browser_contract::ForeignHoldingDay;

    fn days(&self) -> PageDays<browser_contract::ForeignHoldingDay> {
        page_days(&self.stk_frgnr, |r| r.dt.as_str(), |day, r| {
            Ok(browser_contract::ForeignHoldingDay {
                day: browser_contract::KstDate(day),
                shares: field("shares", "poss_stkcnt", &r.poss_stkcnt, shares)?,
                weight_pct: field("weightPct", "wght", &r.wght, decimal)?,
            })
        })
    }
}

#[derive(Serialize)]
pub struct StockInvestorDays {
    dt: String,
    stk_cd: String,
    amt_qty_tp: &'static str,
    trde_tp: &'static str,
    unit_tp: &'static str,
}

impl StockInvestorDays {
    pub fn attempts(code: StockCode, anchor: KstDate, today: KstDate, unit: InvestorUnit) -> Vec<Self> {
        let anchors = if anchor < today { vec![anchor, today] } else { vec![anchor] };
        [Venue::Combined, Venue::Krx].into_iter().flat_map(|venue| anchors.iter().map(move |&day| StockInvestorDays::new(code, venue, day, unit)).collect::<Vec<_>>()).collect()
    }

    pub fn new(code: StockCode, venue: Venue, anchor: KstDate, unit: InvestorUnit) -> Self {
        let amt_qty_tp = match unit {
            InvestorUnit::Amount => AMOUNT,
            InvestorUnit::Shares => QUANTITY,
        };
        StockInvestorDays { dt: anchor.yyyymmdd(), stk_cd: kiwoom_stock_code(code, venue), amt_qty_tp, trde_tp: NET_BUYING, unit_tp: SINGLE_SHARES }
    }
}

impl MarketRequest for StockInvestorDays {
    const API_ID: ApiId = ApiId::Ka10059;
    type Response = StockInvestorDaysResponse;
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockInvestorDaysResponse {
    stk_invsr_orgn: Vec<InvestorDayRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct InvestorDayRow {
    dt: String,
    cur_prc: String,
    flu_rt: String,
    acc_trde_qty: String,
    acc_trde_prica: String,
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

impl DayPage for StockInvestorDaysResponse {
    type Day = browser_contract::InvestorDay;

    fn days(&self) -> PageDays<browser_contract::InvestorDay> {
        page_days(&self.stk_invsr_orgn, |r| r.dt.as_str(), |day, r| {
            Ok(browser_contract::InvestorDay {
                day: browser_contract::KstDate(day),
                close_won: optional_field("closeWon", "cur_prc", &r.cur_prc, unsigned)?,
                change_rate_bp: optional_field("changeRateBp", "flu_rt", &r.flu_rt, signed_i32)?,
                volume: optional_field("volume", "acc_trde_qty", &r.acc_trde_qty, unsigned)?,
                turnover_million_won: optional_field("turnoverMillionWon", "acc_trde_prica", &r.acc_trde_prica, unsigned)?,
                individual: field("individual", "ind_invsr", &r.ind_invsr, signed)?,
                foreign: field("foreign", "frgnr_invsr", &r.frgnr_invsr, signed)?,
                institution: field("institution", "orgn", &r.orgn, signed)?,
                financial_investment: field("financialInvestment", "fnnc_invt", &r.fnnc_invt, signed)?,
                insurance: field("insurance", "insrnc", &r.insrnc, signed)?,
                investment_trust: field("investmentTrust", "invtrt", &r.invtrt, signed)?,
                other_financial: field("otherFinancial", "etc_fnnc", &r.etc_fnnc, signed)?,
                bank: field("bank", "bank", &r.bank, signed)?,
                pension_fund: field("pensionFund", "penfnd_etc", &r.penfnd_etc, signed)?,
                private_fund: field("privateFund", "samo_fund", &r.samo_fund, signed)?,
                government: field("government", "natn", &r.natn, signed)?,
                other_corporation: field("otherCorporation", "etc_corp", &r.etc_corp, signed)?,
                domestic_foreign: optional_field("domesticForeign", "natfor", &r.natfor, signed)?,
            })
        })
    }
}

pub fn into_net_shares_history(
    history: browser_contract::DayHistory<browser_contract::InvestorDay>,
) -> browser_contract::DayHistory<browser_contract::InvestorNetSharesDay> {
    browser_contract::DayHistory {
        symbol: history.symbol,
        from: history.from,
        to: history.to,
        coverage: history.coverage,
        days: history.days.into_iter().map(browser_contract::InvestorDay::into_net_shares).collect(),
        source: history.source,
        skipped_days: history.skipped_days,
        undated_rows: history.undated_rows,
        estimated_days: history.estimated_days,
    }
}

pub fn is_intraday_session(now: KstTime) -> bool {
    let time = now.kst_time_of_day();
    !matches!(now.kst_date().weekday(), Weekday::Sat | Weekday::Sun) && (SESSION_OPEN_AT..SESSION_CLOSE_AT).contains(&time)
}
