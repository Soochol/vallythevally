use broker_core::account::*;
use contract::SymbolCode;
use contract::gateway::{AccountBalance, AccountFunds, AfterHoursSession, BrokerAccountNo, BuyingPower, CreditBuyingPower, Fill, Holding, OpenOrder, OrderNo, OrderPrice, same_account_digits};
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
    #[serde(default)]
    crd_loan_dt: String,
}

pub fn kiwoom_balance(pages: &[KiwoomBalancePage]) -> Result<AccountBalance, Unreadable> {
    let first = pages.first().ok_or(Unreadable("빈 응답"))?;
    Ok(AccountBalance { purchase_won: integer(&first.tot_pur_amt)?, evaluation_won: integer(&first.tot_evlt_amt)?, profit_won: integer(&first.tot_evlt_pl)?, asset_won: integer(&first.prsm_dpst_aset_amt).ok() })
}

pub fn kiwoom_holdings(pages: &[KiwoomBalancePage]) -> Result<Vec<Holding>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.acnt_evlt_remn_indv_tot) {
        let credit = !matches!(row.crd_tp.trim(), "" | "0" | "00");
        let loan_date = if credit { parse_loan_date(&row.crd_loan_dt) } else { None };
        if let Some(found) = holding(HoldingFields {
            symbol: &row.stk_cd,
            quantity: &row.rmnd_qty,
            sellable: &row.trde_able_qty,
            average: &row.pur_pric,
            current: &row.cur_prc,
            profit: &row.evltv_prft,
            credit,
            loan_date,
        })? {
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
    stop_pric: String,
    #[serde(default)]
    oso_qty: String,
    #[serde(default)]
    cntr_qty: String,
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

pub(crate) fn is_stop_limit_label(label: &str) -> bool {
    label.contains("스톱지정가") || label.contains("스톰지정가")
}

pub(crate) fn price_from_label(label: &str, limit: u32) -> OrderPrice {
    if label.contains("장마감후시간외") || label.contains("장후시간외") {
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Post }
    } else if label.contains("장시작전시간외") || label.contains("장전시간외") {
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre }
    } else if label.contains("시장가") || limit == 0 {
        OrderPrice::Market
    } else {
        OrderPrice::Limit { price: limit }
    }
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
        let trigger = if row.stop_pric.trim().is_empty() { 0 } else { won(&row.stop_pric)? };
        let filled = if row.cntr_qty.trim().is_empty() { 0 } else { unsigned(&row.cntr_qty)? };
        let waiting = is_stop_limit_label(&row.trde_tp) && trigger > 0 && limit > 0 && filled == 0;
        let price = if waiting { OrderPrice::StopLimit { trigger, limit } } else { price_from_label(&row.trde_tp, limit) };
        let credit = row.io_tp_nm.contains("신용");
        let route = kiwoom_route(row).and_then(|route| fill_venue(&[route])).ok();
        out.push(OpenOrder { order_no: order_no(&row.ord_no)?, symbol: stock_code(&row.stk_cd)?, side: side_from_labels(&[&row.io_tp_nm, &row.trde_tp])?, price, quantity: small(quantity)?, remaining_quantity: small(remaining)?, placed_at_ms: clock_ms_on_day_of(&row.tm, now_ms)?, credit, route });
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
    pages.iter().flat_map(|page| &page.oso).map(|row| Ok(OrderOrigin { order_no: order_no(&row.ord_no)?, symbol: stock_code(&row.stk_cd)?, remaining: small(unsigned(&row.oso_qty)?)?, route: kiwoom_route(row)?, branch: None, credit: row.io_tp_nm.contains("신용") })).collect()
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

pub fn kiwoom_credit_buying_power_body(symbol: &SymbolCode, price: u32) -> String {
    serde_json::json!({"stk_cd": symbol.as_str(), "uv": price.to_string()}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomCreditBuyingPage {
    #[serde(default)]
    stk_assr_rt: String,
    #[serde(default)]
    stk_assr_rt_nm: String,
    #[serde(default)]
    min_amt: String,
    #[serde(default)]
    min_qty: String,
    #[serde(default)]
    out_alowa: String,
    #[serde(default)]
    out_pos_qty: String,
    #[serde(default)]
    assr_30ord_alow_amt: String,
    #[serde(default)]
    assr_30ord_alowq: String,
    #[serde(default)]
    assr_40ord_alow_amt: String,
    #[serde(default)]
    assr_40ord_alowq: String,
    #[serde(default)]
    assr_50ord_alow_amt: String,
    #[serde(default)]
    assr_50ord_alowq: String,
    #[serde(default)]
    assr_60ord_alow_amt: String,
    #[serde(default)]
    assr_60ord_alowq: String,
}

impl KiwoomCreditBuyingPage {
    fn rate_columns(&self, deposit_centi: u32) -> Option<(&str, &str)> {
        Some(match deposit_centi {
            3000 => (&self.assr_30ord_alow_amt, &self.assr_30ord_alowq),
            4000 => (&self.assr_40ord_alow_amt, &self.assr_40ord_alowq),
            5000 => (&self.assr_50ord_alow_amt, &self.assr_50ord_alowq),
            6000 => (&self.assr_60ord_alow_amt, &self.assr_60ord_alowq),
            _ => return None,
        })
    }
}

pub fn kiwoom_credit_buying_power(page: &KiwoomCreditBuyingPage) -> Result<CreditBuyingPower, Unreadable> {
    let deposit_rate_centi = percent_centi(&page.stk_assr_rt_nm).or_else(|| percent_centi(&page.stk_assr_rt));
    let (amount_won, quantity) = if !page.min_amt.trim().is_empty() {
        (non_negative(&page.min_amt)?, non_negative(&page.min_qty)?)
    } else if !page.out_alowa.trim().is_empty() {
        (non_negative(&page.out_alowa)?, non_negative(&page.out_pos_qty)?)
    } else if let Some((amount, qty)) = deposit_rate_centi.and_then(|rate| page.rate_columns(rate)) {
        (non_negative(amount)?, non_negative(qty)?)
    } else {
        return Err(Unreadable("신용 주문가능금액"));
    };
    Ok(CreditBuyingPower { eligible: true, amount_won, quantity, deposit_rate_centi, reason: None })
}

pub fn kiwoom_credit_eligible_body(symbol: &SymbolCode) -> String {
    serde_json::json!({"stk_cd": symbol.as_str()}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomCreditEligiblePage {
    #[serde(default)]
    crd_alow_yn: String,
}

pub fn kiwoom_credit_eligible(page: &KiwoomCreditEligiblePage) -> (bool, Option<String>) {
    let trimmed = page.crd_alow_yn.trim();
    if trimmed.contains("불가") || matches!(trimmed, "N" | "n" | "0") {
        (false, (!trimmed.is_empty()).then(|| trimmed.to_owned()))
    } else if trimmed.contains("가능") || matches!(trimmed, "Y" | "y" | "1") {
        (true, None)
    } else {
        (false, (!trimmed.is_empty()).then(|| trimmed.to_owned()))
    }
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
            cost: None,
        });
    }
    Ok(fills)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn holdings_keep_credit_loan_date_and_propagate_unreadable_credit_rows() {
        let page: KiwoomBalancePage = serde_json::from_value(json!({
            "acnt_evlt_remn_indv_tot": [
                {"stk_cd": "A005930", "rmnd_qty": "10", "trde_able_qty": "10", "pur_pric": "70000", "cur_prc": "71000", "evltv_prft": "10000", "crd_tp": "00", "crd_loan_dt": "20261201"},
                {"stk_cd": "A000660", "rmnd_qty": "5", "trde_able_qty": "5", "pur_pric": "180000", "cur_prc": "185000", "evltv_prft": "25000", "crd_tp": "03", "crd_loan_dt": "20261210"}
            ]
        })).unwrap();
        let rows = kiwoom_holdings(&[page]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].credit, rows[0].loan_date.as_deref()), (false, None));
        assert_eq!((rows[1].credit, rows[1].loan_date.as_deref()), (true, Some("20261210")));

        let broken: KiwoomBalancePage = serde_json::from_value(json!({
            "acnt_evlt_remn_indv_tot": [
                {"stk_cd": "A000660", "rmnd_qty": "not-a-number", "trde_able_qty": "5", "pur_pric": "180000", "cur_prc": "185000", "evltv_prft": "25000", "crd_tp": "03", "crd_loan_dt": "20261210"}
            ]
        })).unwrap();
        assert!(kiwoom_holdings(&[broken]).is_err());
    }

    #[test]
    fn open_orders_and_origins_mark_credit_rows() {
        let page: KiwoomOpenOrdersPage = serde_json::from_value(json!({
            "oso": [
                {"ord_no": "0001", "stk_cd": "005930", "ord_qty": "5", "ord_pric": "70000", "oso_qty": "5", "io_tp_nm": "+현금매수", "trde_tp": "보통", "tm": "093000", "stex_tp": "1"},
                {"ord_no": "0002", "stk_cd": "000660", "ord_qty": "2", "ord_pric": "180000", "oso_qty": "2", "io_tp_nm": "+신용매수", "trde_tp": "보통", "tm": "093100", "stex_tp": ""}
            ]
        })).unwrap();
        let account = BrokerAccountNo::parse("12345678").unwrap();
        let open = kiwoom_open_orders(&[page], &account, 1_764_460_800_000).unwrap();
        assert_eq!((open[0].credit, open[1].credit), (false, true));
        assert_eq!((open[0].route, open[1].route), (Some(contract::gateway::OrderVenue::Krx), None));

        let page2: KiwoomOpenOrdersPage = serde_json::from_value(json!({
            "oso": [
                {"ord_no": "0001", "stk_cd": "005930", "oso_qty": "5", "io_tp_nm": "+현금매수", "stex_tp": "1"},
                {"ord_no": "0002", "stk_cd": "000660", "oso_qty": "2", "io_tp_nm": "-신용매도", "stex_tp": "2"}
            ]
        })).unwrap();
        let origins = kiwoom_order_origins(&[page2]).unwrap();
        assert_eq!((origins[0].credit, origins[1].credit), (false, true));
    }

    #[test]
    fn a_label_names_the_price_kind_in_both_the_rest_and_the_socket_wording() {
        let post = OrderPrice::AfterHoursClose { session: AfterHoursSession::Post };
        let pre = OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre };
        for label in ["장마감후시간외", "장후시간외"] {
            assert_eq!(price_from_label(label, 0), post, "{label}");
        }
        for label in ["장시작전시간외", "장전시간외"] {
            assert_eq!(price_from_label(label, 0), pre, "{label}");
        }
        assert_eq!(price_from_label("보통(시장가)", 70_000), OrderPrice::Market);
        assert_eq!(price_from_label("보통", 0), OrderPrice::Market);
        assert_eq!(price_from_label("보통", 70_000), OrderPrice::Limit { price: 70_000 });
    }

    #[test]
    fn open_orders_read_after_hours_close_rows_before_the_market_check() {
        let page: KiwoomOpenOrdersPage = serde_json::from_value(json!({
            "oso": [
                {"ord_no": "0001", "stk_cd": "005930", "ord_qty": "5", "ord_pric": "0", "oso_qty": "5", "io_tp_nm": "+현금매수", "trde_tp": "장마감후시간외", "tm": "155000", "stex_tp": "1"},
                {"ord_no": "0002", "stk_cd": "005930", "ord_qty": "5", "ord_pric": "0", "oso_qty": "5", "io_tp_nm": "-현금매도", "trde_tp": "장시작전시간외", "tm": "083500", "stex_tp": "1"}
            ]
        })).unwrap();
        let account = BrokerAccountNo::parse("12345678").unwrap();
        let open = kiwoom_open_orders(&[page], &account, 1_764_460_800_000).unwrap();
        assert_eq!(open[0].price, OrderPrice::AfterHoursClose { session: AfterHoursSession::Post });
        assert_eq!(open[1].price, OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre });
    }

    #[test]
    fn open_orders_read_a_waiting_stop_limit_by_either_label_and_a_fired_one_as_a_limit() {
        let stop = |label: &str, stop_pric: Option<&str>, ord_pric: &str| {
            let mut row = json!({"ord_no": "0001", "stk_cd": "005930", "ord_qty": "5", "ord_pric": ord_pric, "oso_qty": "5", "io_tp_nm": "+현금매수", "trde_tp": label, "tm": "091500", "stex_tp": "1"});
            if let Some(value) = stop_pric {
                row["stop_pric"] = json!(value);
            }
            let page: KiwoomOpenOrdersPage = serde_json::from_value(json!({ "oso": [row] })).unwrap();
            kiwoom_open_orders(&[page], &BrokerAccountNo::parse("12345678").unwrap(), 1_764_460_800_000).unwrap()[0].price
        };
        let waiting = OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 };
        let fired = OrderPrice::Limit { price: 198_000 };
        assert_eq!(stop("스톱지정가", Some("197000"), "198000"), waiting);
        assert_eq!(stop("스톰지정가", Some("0000197000"), "0000198000"), waiting);
        assert_eq!(stop("스톱지정가", Some("-197000"), "+198000"), waiting);
        assert_eq!(stop("스톱지정가", None, "198000"), fired);
        assert_eq!(stop("스톱지정가", Some(""), "198000"), fired);
        assert_eq!(stop("스톱지정가", Some("0000000000"), "198000"), fired);
        assert_eq!(stop("보통", Some("197000"), "198000"), fired);
    }

    #[test]
    fn open_orders_read_a_partly_filled_stop_as_a_fired_limit_and_a_partly_cancelled_one_as_waiting() {
        let read = |filled: &str| {
            let page: KiwoomOpenOrdersPage = serde_json::from_value(json!({"oso": [{"ord_no": "0001", "stk_cd": "005930", "ord_qty": "10", "ord_pric": "198000", "oso_qty": "4", "cntr_qty": filled, "stop_pric": "197000", "io_tp_nm": "+현금매수", "trde_tp": "스톱지정가", "tm": "091500", "stex_tp": "1"}]})).unwrap();
            kiwoom_open_orders(&[page], &BrokerAccountNo::parse("12345678").unwrap(), 1_764_460_800_000).unwrap()[0].price
        };
        assert_eq!(read("6"), OrderPrice::Limit { price: 198_000 });
        assert_eq!(read("0"), OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 });
        assert_eq!(read(""), OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 });
    }

    #[test]
    fn credit_buying_power_prefers_min_then_out_then_deposit_rate_columns() {
        let code = SymbolCode::parse("005930").unwrap();
        assert_eq!(kiwoom_credit_buying_power_body(&code, 70_000), r#"{"stk_cd":"005930","uv":"70000"}"#);
        let with_min: KiwoomCreditBuyingPage = serde_json::from_value(json!({
            "stk_assr_rt_nm": "45%",
            "min_amt": "1400000",
            "min_qty": "20",
            "out_alowa": "2000000",
            "out_pos_qty": "28"
        })).unwrap();
        assert_eq!(
            kiwoom_credit_buying_power(&with_min).unwrap(),
            CreditBuyingPower { eligible: true, amount_won: 1_400_000, quantity: 20, deposit_rate_centi: Some(4_500), reason: None }
        );

        let with_out: KiwoomCreditBuyingPage = serde_json::from_value(json!({
            "stk_assr_rt": "40",
            "out_alowa": "2100000",
            "out_pos_qty": "30"
        })).unwrap();
        assert_eq!(
            kiwoom_credit_buying_power(&with_out).unwrap(),
            CreditBuyingPower { eligible: true, amount_won: 2_100_000, quantity: 30, deposit_rate_centi: Some(4_000), reason: None }
        );

        let with_rate: KiwoomCreditBuyingPage = serde_json::from_value(json!({
            "stk_assr_rt_nm": "50%",
            "assr_50ord_alow_amt": "3500000",
            "assr_50ord_alowq": "50"
        })).unwrap();
        assert_eq!(
            kiwoom_credit_buying_power(&with_rate).unwrap(),
            CreditBuyingPower { eligible: true, amount_won: 3_500_000, quantity: 50, deposit_rate_centi: Some(5_000), reason: None }
        );

        assert!(kiwoom_credit_buying_power(&KiwoomCreditBuyingPage::default()).is_err());
    }

    #[test]
    fn credit_eligibility_reads_korean_and_flag_values() {
        let code = SymbolCode::parse("005930").unwrap();
        assert_eq!(kiwoom_credit_eligible_body(&code), r#"{"stk_cd":"005930"}"#);
        for ok in ["가능", "신용가능", "Y", "y", "1"] {
            let page: KiwoomCreditEligiblePage = serde_json::from_value(json!({"crd_alow_yn": ok})).unwrap();
            assert_eq!(kiwoom_credit_eligible(&page), (true, None), "{ok}");
        }
        for (raw, reason) in [("불가", Some("불가")), ("신용불가(증거금100%)", Some("신용불가(증거금100%)")), ("N", Some("N")), ("0", Some("0")), ("", None), ("미확인", Some("미확인"))] {
            let page: KiwoomCreditEligiblePage = serde_json::from_value(json!({"crd_alow_yn": raw})).unwrap();
            assert_eq!(kiwoom_credit_eligible(&page), (false, reason.map(str::to_owned)), "{raw}");
        }
    }
}
