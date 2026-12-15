use broker_core::account::*;
use contract::SymbolCode;
use contract::gateway::{AccountBalance, AccountFunds, BrokerAccountNo, BuyingPower, Fill, Holding, OpenOrder, OrderNo, OrderPrice, same_account_digits};
use serde::Deserialize;

pub const KIWOOM_BALANCE_BODY: &str = r#"{"qry_tp":"2","dmst_stex_tp":"KRX"}"#;

pub const KIWOOM_FUNDS_BODY: &str = r#"{"qry_tp":"3"}"#;

pub const KIWOOM_OPEN_ORDERS_BODY: &str = r#"{"all_stk_tp":"0","trde_tp":"0","stk_cd":"","stex_tp":"0"}"#;

pub const KIWOOM_ACCOUNT_NUMBER_BODY: &str = "{}";

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomAccountNumber {
    #[serde(rename = "acctNo", default)]
    account: Option<String>,
}

impl KiwoomAccountNumber {
    pub fn account(&self) -> Result<BrokerAccountNo, Unreadable> {
        let digits: String = self.account.as_deref().unwrap_or_default().trim().chars().filter(|c| *c != '-').collect();
        BrokerAccountNo::parse(&digits).map_err(|_| Unreadable("계좌번호"))
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomBalancePage {
    #[serde(default)]
    tot_pur_amt: String,
    #[serde(default)]
    tot_evlt_amt: String,
    #[serde(default)]
    tot_evlt_pl: String,
    #[serde(default)]
    prsm_dpst_aset_amt: String,
    #[serde(default)]
    acnt_evlt_remn_indv_tot: Vec<KiwoomBalanceRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomBalanceRow {
    #[serde(default)]
    stk_cd: String,
    #[serde(default)]
    evltv_prft: String,
    #[serde(default)]
    pur_pric: String,
    #[serde(default)]
    rmnd_qty: String,
    #[serde(default)]
    trde_able_qty: String,
    #[serde(default)]
    cur_prc: String,
    #[serde(default)]
    crd_tp: String,
}

pub fn kiwoom_balance(pages: &[KiwoomBalancePage]) -> Result<AccountBalance, Unreadable> {
    let first = pages.first().ok_or(Unreadable("빈 응답"))?;
    Ok(AccountBalance { purchase_won: integer(&first.tot_pur_amt)?, evaluation_won: integer(&first.tot_evlt_amt)?, profit_won: integer(&first.tot_evlt_pl)?, asset_won: integer(&first.prsm_dpst_aset_amt).ok() })
}

pub fn kiwoom_holdings(pages: &[KiwoomBalancePage]) -> Result<Vec<Holding>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.acnt_evlt_remn_indv_tot) {
        let credit = !matches!(row.crd_tp.trim(), "" | "0" | "00");
        let found = holding(&row.stk_cd, &row.rmnd_qty, &row.trde_able_qty, &row.pur_pric, &row.cur_prc, &row.evltv_prft, credit);
        if let Some(found) = if credit { found.ok().flatten() } else { found? } {
            out.push(found);
        }
    }
    Ok(out)
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomOpenOrdersPage {
    #[serde(default)]
    oso: Vec<KiwoomOpenOrderRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomOpenOrderRow {
    #[serde(default)]
    acnt_no: Option<String>,
    #[serde(default)]
    ord_no: String,
    #[serde(default)]
    stk_cd: String,
    #[serde(default)]
    ord_qty: String,
    #[serde(default)]
    ord_pric: String,
    #[serde(default)]
    oso_qty: String,
    #[serde(default)]
    io_tp_nm: String,
    #[serde(default)]
    trde_tp: String,
    #[serde(default)]
    tm: String,
    #[serde(default)]
    stex_tp: String,
    #[serde(default)]
    stex_tp_txt: String,
    #[serde(default)]
    sor_yn: String,
}

pub fn kiwoom_open_orders(pages: &[KiwoomOpenOrdersPage], account: &BrokerAccountNo, now_ms: i64) -> Result<Vec<OpenOrder>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.oso) {
        if let Some(text) = row.acnt_no.as_deref().map(str::trim).filter(|text| !text.is_empty())
            && !same_account_digits(text, account.as_str())
        {
            return Err(Unreadable("다른 계좌의 미체결"));
        }
        let (quantity, remaining) = (unsigned(&row.ord_qty)?, unsigned(&row.oso_qty)?);
        if remaining > quantity {
            return Err(Unreadable("미체결수량이 주문수량보다 큼"));
        }
        let limit = won(&row.ord_pric)?;
        let market = row.trde_tp.contains("시장가") || limit == 0;
        let price = if market { OrderPrice::Market } else { OrderPrice::Limit { price: limit } };
        out.push(OpenOrder { order_no: order_no(&row.ord_no)?, symbol: stock_code(&row.stk_cd)?, side: side_from_labels(&[&row.io_tp_nm, &row.trde_tp])?, price, quantity: small(quantity)?, remaining_quantity: small(remaining)?, placed_at_ms: clock_ms_on_day_of(&row.tm, now_ms)? });
    }
    Ok(out)
}

fn kiwoom_route(row: &KiwoomOpenOrderRow) -> Result<&'static str, Unreadable> {
    if row.sor_yn.trim() == "Y" {
        return Ok("SOR");
    }
    for label in [row.stex_tp.trim(), row.stex_tp_txt.trim()] {
        match label {
            "0" | "통합" | "SOR" => return Ok("SOR"),
            "1" | "KRX" => return Ok("KRX"),
            "2" | "NXT" => return Ok("NXT"),
            _ => {}
        }
    }
    Err(Unreadable("거래소구분"))
}

pub fn kiwoom_order_origins(pages: &[KiwoomOpenOrdersPage]) -> Result<Vec<OrderOrigin>, Unreadable> {
    pages.iter().flat_map(|page| &page.oso).map(|row| Ok(OrderOrigin { order_no: order_no(&row.ord_no)?, symbol: stock_code(&row.stk_cd)?, remaining: small(unsigned(&row.oso_qty)?)?, route: kiwoom_route(row)?, branch: None })).collect()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomOrderAck {
    #[serde(default)]
    ord_no: String,
}

impl KiwoomOrderAck {
    pub fn order_no(&self) -> Result<OrderNo, Unreadable> {
        order_no(&self.ord_no)
    }
}

pub fn kiwoom_buying_power_body(symbol: &SymbolCode, price: u32) -> String {
    serde_json::json!({"stk_cd": symbol.as_str(), "uv": price.to_string()}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomBuyingPage {
    #[serde(default)]
    stk_profa_rt: String,
    #[serde(default)]
    profa_rt: String,
    #[serde(default)]
    aplc_rt: String,
    #[serde(default)]
    min_ord_alow_amt: String,
    #[serde(default)]
    min_ord_alowq: String,
    #[serde(default)]
    profa_20ord_alow_amt: String,
    #[serde(default)]
    profa_20ord_alowq: String,
    #[serde(default)]
    profa_30ord_alow_amt: String,
    #[serde(default)]
    profa_30ord_alowq: String,
    #[serde(default)]
    profa_40ord_alow_amt: String,
    #[serde(default)]
    profa_40ord_alowq: String,
    #[serde(default)]
    profa_50ord_alow_amt: String,
    #[serde(default)]
    profa_50ord_alowq: String,
    #[serde(default)]
    profa_60ord_alow_amt: String,
    #[serde(default)]
    profa_60ord_alowq: String,
    #[serde(default)]
    profa_100ord_alow_amt: String,
    #[serde(default)]
    profa_100ord_alowq: String,
    #[serde(default)]
    entr: String,
    #[serde(default)]
    uncla: String,
}

impl KiwoomBuyingPage {
    fn margin_columns(&self, applied_centi: u32) -> Option<(&str, &str)> {
        Some(match applied_centi {
            2000 => (&self.profa_20ord_alow_amt, &self.profa_20ord_alowq),
            3000 => (&self.profa_30ord_alow_amt, &self.profa_30ord_alowq),
            4000 => (&self.profa_40ord_alow_amt, &self.profa_40ord_alowq),
            5000 => (&self.profa_50ord_alow_amt, &self.profa_50ord_alowq),
            6000 => (&self.profa_60ord_alow_amt, &self.profa_60ord_alowq),
            10000 => (&self.profa_100ord_alow_amt, &self.profa_100ord_alowq),
            _ => return None,
        })
    }
}

pub fn kiwoom_buying_power(page: &KiwoomBuyingPage) -> Result<BuyingPower, Unreadable> {
    let applied_rate_centi = percent_centi(&page.aplc_rt);
    let margin = applied_rate_centi.and_then(|rate| page.margin_columns(rate)).and_then(|(amount, quantity)| Some((non_negative(amount).ok()?, non_negative(quantity).ok()?)));
    Ok(BuyingPower {
        cash_won: non_negative(&page.min_ord_alow_amt)?,
        cash_quantity: non_negative(&page.min_ord_alowq)?,
        margin_won: margin.map(|(amount, _)| amount),
        margin_quantity: margin.map(|(_, quantity)| quantity),
        deposit_won: Some(non_negative(&page.entr)?),
        unpaid_won: non_negative(&page.uncla)?,
        stock_rate_centi: percent_centi(&page.stk_profa_rt),
        account_rate_centi: percent_centi(&page.profa_rt),
        applied_rate_centi,
    })
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomFundsPage {
    #[serde(default)]
    entr: String,
    #[serde(default)]
    d1_entra: String,
    #[serde(default)]
    d2_entra: String,
    #[serde(default)]
    pymn_alow_amt: String,
    #[serde(default)]
    loan_sum: String,
    #[serde(default)]
    crd_grnt_rt: String,
}

pub fn kiwoom_funds(page: &KiwoomFundsPage) -> Result<AccountFunds, Unreadable> {
    Ok(AccountFunds {
        deposit_won: integer(&page.entr)?,
        next_day_deposit_won: integer(&page.d1_entra)?,
        settled_deposit_won: integer(&page.d2_entra)?,
        withdrawable_won: integer(&page.pymn_alow_amt).ok(),
        loan_won: non_negative(&page.loan_sum).ok(),
        collateral_rate_centi: percent_centi(&page.crd_grnt_rt),
    })
}

pub fn kiwoom_fills_body(today: &str) -> String {
    serde_json::json!({"ord_dt": today, "qry_tp": "4", "stk_bond_tp": "1", "sell_tp": "0", "stk_cd": "", "fr_ord_no": "", "dmst_stex_tp": "%"}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomFillsPage {
    #[serde(default)]
    acnt_ord_cntr_prps_dtl: Vec<KiwoomFillRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomFillRow {
    #[serde(default)]
    ord_no: String,
    #[serde(default)]
    stk_cd: String,
    #[serde(default)]
    trde_tp: String,
    #[serde(default)]
    io_tp_nm: String,
    #[serde(default)]
    cntr_qty: String,
    #[serde(default)]
    cntr_uv: String,
    #[serde(default)]
    ord_tm: String,
    #[serde(default)]
    cnfm_tm: String,
    #[serde(default)]
    dmst_stex_tp: String,
}

pub fn kiwoom_fills(pages: &[KiwoomFillsPage], now_ms: i64) -> Result<Vec<Fill>, Unreadable> {
    let mut fills = Vec::new();
    for row in pages.iter().flat_map(|page| &page.acnt_ord_cntr_prps_dtl) {
        let quantity = unsigned(&row.cntr_qty)?;
        if quantity == 0 {
            continue;
        }
        let filled_at_ms = clock_ms_any(&row.cnfm_tm, now_ms).or_else(|_| clock_ms_any(&row.ord_tm, now_ms))?;
        fills.push(Fill {
            order_no: order_no(&row.ord_no)?,
            symbol: stock_code(&row.stk_cd)?,
            side: side_from_labels(&[&row.io_tp_nm, &row.trde_tp])?,
            quantity,
            price: won(&row.cntr_uv)?,
            filled_at_ms,
            venue: fill_venue(&[&row.dmst_stex_tp])?,
        });
    }
    Ok(fills)
}
