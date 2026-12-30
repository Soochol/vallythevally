use contract::gateway::{AccountBalance, AccountFunds, BrokerAccountNo, BuyingPower, CreditBuyingPower, Fill, Holding, OpenOrder, OrderNo, OrderPrice, OrderSide, OrderVenue};
use serde::Deserialize;

use broker_core::account::*;

const KIS_MARKET_ORDER: &str = "01";

fn kis_side(code: &str) -> Result<OrderSide, Unreadable> {
    match code.trim() {
        "01" => Ok(OrderSide::Sell),
        "02" => Ok(OrderSide::Buy),
        _ => Err(Unreadable("매도매수구분")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct KisBalancePage {
    #[serde(default)]
    output1: Vec<KisBalanceRow>,
    #[serde(default)]
    output2: Vec<KisBalanceSummary>,
    #[serde(default)]
    pub ctx_area_fk100: String,
    #[serde(default)]
    pub ctx_area_nk100: String,
}

#[derive(Debug, Deserialize, Default)]
struct KisBalanceRow {
    #[serde(default)]
    pdno: String,
    #[serde(default)]
    hldg_qty: String,
    #[serde(default)]
    ord_psbl_qty: String,
    #[serde(default)]
    pchs_avg_pric: String,
    #[serde(default)]
    prpr: String,
    #[serde(default)]
    evlu_pfls_amt: String,
    #[serde(default)]
    loan_amt: String,
    #[serde(default)]
    loan_dt: String,
}

#[derive(Debug, Deserialize, Default)]
struct KisBalanceSummary {
    #[serde(default)]
    pchs_amt_smtl_amt: String,
    #[serde(default)]
    evlu_amt_smtl_amt: String,
    #[serde(default)]
    evlu_pfls_smtl_amt: String,
    #[serde(default)]
    nass_amt: String,
    #[serde(default)]
    dnca_tot_amt: String,
    #[serde(default)]
    nxdy_excc_amt: String,
    #[serde(default)]
    prvs_rcdl_excc_amt: String,
    #[serde(default)]
    tot_loan_amt: String,
}

fn summary_of(pages: &[KisBalancePage]) -> Result<&KisBalanceSummary, Unreadable> {
    pages.first().and_then(|page| page.output2.first()).ok_or(Unreadable("빈 응답"))
}

pub fn kis_balance(pages: &[KisBalancePage]) -> Result<AccountBalance, Unreadable> {
    let summary = summary_of(pages)?;
    Ok(AccountBalance { purchase_won: integer(&summary.pchs_amt_smtl_amt)?, evaluation_won: integer(&summary.evlu_amt_smtl_amt)?, profit_won: integer(&summary.evlu_pfls_smtl_amt)?, asset_won: integer(&summary.nass_amt).ok() })
}

pub fn kis_funds(pages: &[KisBalancePage]) -> Result<AccountFunds, Unreadable> {
    let summary = summary_of(pages)?;
    Ok(AccountFunds {
        deposit_won: integer(&summary.dnca_tot_amt)?,
        next_day_deposit_won: integer(&summary.nxdy_excc_amt)?,
        settled_deposit_won: integer(&summary.prvs_rcdl_excc_amt)?,
        withdrawable_won: None,
        loan_won: non_negative(&summary.tot_loan_amt).ok(),
        collateral_rate_centi: None,
    })
}

pub fn kis_holdings(pages: &[KisBalancePage]) -> Result<Vec<Holding>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.output1) {
        let parsed_loan_date = parse_loan_date(&row.loan_dt);
        let credit = (!row.loan_amt.trim().is_empty() && integer(&row.loan_amt)? != 0) || parsed_loan_date.is_some();
        let loan_date = if credit { parsed_loan_date } else { None };
        if let Some(found) = holding(HoldingFields {
            symbol: &row.pdno,
            quantity: &row.hldg_qty,
            sellable: &row.ord_psbl_qty,
            average: &row.pchs_avg_pric,
            current: &row.prpr,
            profit: &row.evlu_pfls_amt,
            credit,
            loan_date,
        })? {
            out.push(found);
        }
    }
    Ok(out)
}

#[derive(Debug, Deserialize, Default)]
pub struct KisOpenOrdersPage {
    #[serde(default)]
    output: Vec<KisOpenOrderRow>,
    #[serde(default)]
    pub ctx_area_fk100: String,
    #[serde(default)]
    pub ctx_area_nk100: String,
}

#[derive(Debug, Deserialize, Default)]
struct KisOpenOrderRow {
    #[serde(default)]
    odno: String,
    #[serde(default)]
    pdno: String,
    #[serde(default)]
    ord_qty: String,
    #[serde(default)]
    ord_unpr: String,
    #[serde(default)]
    ord_tmd: String,
    #[serde(default)]
    psbl_qty: String,
    #[serde(default)]
    sll_buy_dvsn_cd: String,
    #[serde(default)]
    ord_dvsn_cd: String,
    #[serde(default)]
    ord_gno_brno: String,
    #[serde(default)]
    excg_id_dvsn_cd: String,
}

pub fn kis_open_orders(pages: &[KisOpenOrdersPage], now_ms: i64) -> Result<Vec<OpenOrder>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.output) {
        let (quantity, remaining) = (unsigned(&row.ord_qty)?, unsigned(&row.psbl_qty)?);
        if remaining > quantity {
            return Err(Unreadable("가능수량이 주문수량보다 큼"));
        }
        let limit = won(&row.ord_unpr)?;
        let price = if row.ord_dvsn_cd.trim() == KIS_MARKET_ORDER || limit == 0 { OrderPrice::Market } else { OrderPrice::Limit { price: limit } };
        out.push(OpenOrder { order_no: order_no(&row.odno)?, symbol: stock_code(&row.pdno)?, side: kis_side(&row.sll_buy_dvsn_cd)?, price, quantity: small(quantity)?, remaining_quantity: small(remaining)?, placed_at_ms: clock_ms_on_day_of(&row.ord_tmd, now_ms)?, credit: false, route: None });
    }
    Ok(out)
}

pub struct KisAccountParts {
    pub cano: String,
    pub product: String,
}

pub fn kis_account_parts(account: &BrokerAccountNo) -> Result<KisAccountParts, Unreadable> {
    let digits: String = account.as_str().chars().filter(|c| *c != '-').collect();
    if digits.len() != 10 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Unreadable("한투 계좌번호는 숫자 10자리다"));
    }
    Ok(KisAccountParts { cano: digits[..8].to_owned(), product: digits[8..].to_owned() })
}

pub fn kis_order_origins(pages: &[KisOpenOrdersPage]) -> Result<Vec<OrderOrigin>, Unreadable> {
    let mut origins = Vec::new();
    for row in pages.iter().flat_map(|page| &page.output) {
        let route = match row.excg_id_dvsn_cd.trim() {
            "KRX" => "KRX",
            "NXT" => "NXT",
            "SOR" => "SOR",
            _ => continue,
        };
        let branch = row.ord_gno_brno.trim();
        if branch.is_empty() {
            continue;
        }
        origins.push(OrderOrigin {
            order_no: order_no(&row.odno)?,
            symbol: stock_code(&row.pdno)?,
            remaining: small(unsigned(&row.psbl_qty)?)?,
            route,
            branch: Some(branch.to_owned()),
            credit: false,
        });
    }
    Ok(origins)
}

#[derive(Debug, Deserialize, Default)]
pub struct KisOrderAck {
    #[serde(default)]
    output: KisOrderOutput,
}

#[derive(Debug, Deserialize, Default)]
struct KisOrderOutput {
    #[serde(default, rename = "ODNO", alias = "odno")]
    odno: String,
}

impl KisOrderAck {
    pub fn order_no(&self) -> Result<OrderNo, Unreadable> {
        order_no(&self.output.odno)
    }
}

pub const KIS_BUYABLE_ORDER_KIND: &str = "01";

#[derive(Debug, Deserialize, Default)]
pub struct KisBuyingPage {
    #[serde(default)]
    output: KisBuyingOutput,
}

#[derive(Debug, Deserialize, Default)]
struct KisBuyingOutput {
    #[serde(default)]
    nrcvb_buy_amt: String,
    #[serde(default)]
    nrcvb_buy_qty: String,
    #[serde(default)]
    max_buy_amt: String,
    #[serde(default)]
    max_buy_qty: String,
}

pub fn kis_buying_power(page: &KisBuyingPage) -> Result<BuyingPower, Unreadable> {
    let output = &page.output;
    let margin = non_negative(&output.max_buy_amt).ok().zip(non_negative(&output.max_buy_qty).ok());
    Ok(BuyingPower {
        cash_won: non_negative(&output.nrcvb_buy_amt)?,
        cash_quantity: non_negative(&output.nrcvb_buy_qty)?,
        margin_won: margin.map(|(amount, _)| amount),
        margin_quantity: margin.map(|(_, quantity)| quantity),
        deposit_won: None,
        unpaid_won: 0,
        stock_rate_centi: None,
        account_rate_centi: None,
        applied_rate_centi: None,
    })
}

#[derive(Debug, Deserialize, Default)]
pub struct KisCreditBuyingPage {
    #[serde(default)]
    output: KisCreditBuyingOutput,
}

#[derive(Debug, Deserialize, Default)]
struct KisCreditBuyingOutput {
    #[serde(default)]
    max_buy_amt: String,
    #[serde(default)]
    max_buy_qty: String,
    #[serde(default, rename = "ord_psbl_cash")]
    _ord_psbl_cash: String,
}

pub fn kis_credit_buying_power(page: &KisCreditBuyingPage) -> Result<CreditBuyingPower, Unreadable> {
    let output = &page.output;
    Ok(CreditBuyingPower {
        eligible: true,
        amount_won: non_negative(&output.max_buy_amt)?,
        quantity: non_negative(&output.max_buy_qty)?,
        deposit_rate_centi: None,
        reason: None,
    })
}

pub fn kis_fill_days(pages: &[KisFillsPage], only_day: Option<domain::KstDate>) -> Result<Vec<contract::gateway::FillDay>, Unreadable> {
    let mut days: std::collections::BTreeMap<String, Vec<KisFillsPage>> = std::collections::BTreeMap::new();
    for page in pages {
        for row in &page.output1 {
            if unsigned(&row.tot_ccld_qty)? == 0 {
                continue;
            }
            let day = match (domain::KstDate::parse_yyyymmdd(row.ord_dt.trim()), only_day) {
                (Some(day), _) => day,
                (None, Some(day)) if row.ord_dt.trim().is_empty() => day,
                _ => return Err(Unreadable("주문 날짜")),
            };
            days.entry(day.yyyymmdd()).or_default().push(KisFillsPage { output1: vec![row.clone()], ctx_area_fk100: String::new(), ctx_area_nk100: String::new() });
        }
    }
    days.into_iter()
        .map(|(day, rows)| {
            let anchor = kst_noon_ms(domain::KstDate::parse_yyyymmdd(&day).ok_or(Unreadable("주문 날짜"))?);
            Ok(contract::gateway::FillDay { day, items: kis_fills(&rows, anchor)? })
        })
        .filter(|day: &Result<contract::gateway::FillDay, Unreadable>| day.as_ref().map_or(true, |day| !day.items.is_empty()))
        .collect()
}

#[derive(Debug, Deserialize, Default)]
pub struct KisFillsPage {
    #[serde(default)]
    output1: Vec<KisFillRow>,
    #[serde(default)]
    pub ctx_area_fk100: String,
    #[serde(default)]
    pub ctx_area_nk100: String,
}

#[derive(Debug, Deserialize, Default, Clone)]
struct KisFillRow {
    #[serde(default)]
    ord_dt: String,
    #[serde(default)]
    odno: String,
    #[serde(default)]
    pdno: String,
    #[serde(default)]
    sll_buy_dvsn_cd: String,
    #[serde(default)]
    tot_ccld_qty: String,
    #[serde(default)]
    avg_prvs: String,
    #[serde(default)]
    ord_tmd: String,
    #[serde(default, rename = "excg_id_dvsn_Cd", alias = "excg_id_dvsn_cd")]
    excg_id_dvsn_cd: String,
}

pub fn kis_fills(pages: &[KisFillsPage], now_ms: i64) -> Result<Vec<Fill>, Unreadable> {
    let mut fills = Vec::new();
    for row in pages.iter().flat_map(|page| &page.output1) {
        let quantity = unsigned(&row.tot_ccld_qty)?;
        if quantity == 0 {
            continue;
        }
        fills.push(Fill {
            order_no: order_no(&row.odno)?,
            symbol: stock_code(&row.pdno)?,
            side: kis_side(&row.sll_buy_dvsn_cd)?,
            quantity,
            price: won(&row.avg_prvs)?,
            filled_at_ms: clock_ms_any(&row.ord_tmd, now_ms)?,
            venue: fill_venue(&[&row.excg_id_dvsn_cd]).unwrap_or(OrderVenue::Sor),
            cost: None,
        });
    }
    Ok(fills)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn page(rows: serde_json::Value) -> KisOpenOrdersPage {
        serde_json::from_value(json!({ "output": rows })).unwrap()
    }

    #[test]
    fn order_origins_keeps_known_routes_and_skips_blank_branch_or_unknown_exchange() {
        let cases = [
            ("0000101", "91252", "KRX", Some(("KRX", "91252"))),
            ("0000102", " 91253 ", "NXT", Some(("NXT", "91253"))),
            ("0000103", "91254", "SOR", Some(("SOR", "91254"))),
            ("0000104", "", "KRX", None),
            ("0000105", "   ", "NXT", None),
            ("0000106", "91255", "", None),
            ("0000107", "91256", "?", None),
            ("0000108", "91257", "ATS", None),
        ];
        let rows: Vec<_> = cases
            .iter()
            .map(|(odno, branch, exchange, _)| {
                json!({
                    "odno": odno,
                    "pdno": "005930",
                    "psbl_qty": "5",
                    "ord_gno_brno": branch,
                    "excg_id_dvsn_cd": exchange,
                })
            })
            .collect();
        let origins = kis_order_origins(&[page(json!(rows))]).unwrap();
        let got: Vec<(&str, &str, Option<&str>)> = origins.iter().map(|origin| (origin.order_no.as_str(), origin.route, origin.branch.as_deref())).collect();
        let want: Vec<(&str, &str, Option<&str>)> = cases.iter().filter_map(|(odno, _, _, expected)| expected.map(|(route, branch)| (*odno, route, Some(branch)))).collect();
        assert_eq!(got, want);
        assert!(origins.iter().all(|origin| !origin.credit));
    }

    #[test]
    fn holdings_detect_credit_by_loan_amt_or_loan_dt_and_propagate_credit_parse_errors() {
        let page: KisBalancePage = serde_json::from_value(json!({
            "output1": [
                {"pdno": "005930", "hldg_qty": "10", "ord_psbl_qty": "10", "pchs_avg_pric": "70000", "prpr": "71000", "evlu_pfls_amt": "10000", "loan_amt": "0", "loan_dt": "00000000"},
                {"pdno": "000660", "hldg_qty": "4", "ord_psbl_qty": "4", "pchs_avg_pric": "180000", "prpr": "185000", "evlu_pfls_amt": "20000", "loan_amt": "500000", "loan_dt": "20261210"},
                {"pdno": "035420", "hldg_qty": "2", "ord_psbl_qty": "2", "pchs_avg_pric": "200000", "prpr": "205000", "evlu_pfls_amt": "10000", "loan_amt": "0", "loan_dt": "20261212"}
            ]
        })).unwrap();
        let rows = kis_holdings(&[page]).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!((rows[0].credit, rows[0].loan_date.as_deref()), (false, None));
        assert_eq!((rows[1].credit, rows[1].loan_date.as_deref()), (true, Some("20261210")));
        assert_eq!((rows[2].credit, rows[2].loan_date.as_deref()), (true, Some("20261212")));

        let broken: KisBalancePage = serde_json::from_value(json!({
            "output1": [
                {"pdno": "000660", "hldg_qty": "bad", "ord_psbl_qty": "4", "pchs_avg_pric": "180000", "prpr": "185000", "evlu_pfls_amt": "20000", "loan_amt": "500000", "loan_dt": "20261210"}
            ]
        })).unwrap();
        assert!(kis_holdings(&[broken]).is_err());
    }

    #[test]
    fn credit_buying_power_reads_max_buy_amt_and_qty() {
        let page: KisCreditBuyingPage = serde_json::from_value(json!({
            "output": {"max_buy_amt": "2800000", "max_buy_qty": "40", "ord_psbl_cash": "1000000"}
        })).unwrap();
        assert_eq!(
            kis_credit_buying_power(&page).unwrap(),
            CreditBuyingPower { eligible: true, amount_won: 2_800_000, quantity: 40, deposit_rate_centi: None, reason: None }
        );
        assert!(kis_credit_buying_power(&KisCreditBuyingPage::default()).is_err());
    }
}
