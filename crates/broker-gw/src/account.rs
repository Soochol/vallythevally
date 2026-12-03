use contract::SymbolCode;
use contract::gateway::{AccountBalance, BrokerAccountNo, BuyingPower, Fill, Holding, OpenOrder, OrderNo, OrderPrice, OrderSide, OrderVenue};
use serde::Deserialize;

pub const KIWOOM_BALANCE_BODY: &str = r#"{"qry_tp":"2","dmst_stex_tp":"KRX"}"#;
pub const KIWOOM_OPEN_ORDERS_BODY: &str = r#"{"all_stk_tp":"0","trde_tp":"0","stk_cd":"","stex_tp":"0"}"#;
pub const KIWOOM_ACCOUNT_NUMBER_BODY: &str = "{}";
const KST_OFFSET_MS: i64 = 9 * 3_600_000;
const DAY_MS: i64 = 86_400_000;
const KIS_MARKET_ORDER: &str = "01";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreadable(pub &'static str);

fn integer(text: &str) -> Result<i64, Unreadable> {
    text.trim().parse::<i64>().map_err(|_| Unreadable("숫자가 아닌 값"))
}

fn unsigned(text: &str) -> Result<u64, Unreadable> {
    u64::try_from(integer(text)?).map_err(|_| Unreadable("음수 수량·금액"))
}

fn won(text: &str) -> Result<u32, Unreadable> {
    let whole = text.trim().split_once('.').map_or(text.trim(), |(whole, _)| whole);
    u32::try_from(integer(whole)?.unsigned_abs()).map_err(|_| Unreadable("가격이 너무 큼"))
}

fn small(value: u64) -> Result<u32, Unreadable> {
    u32::try_from(value).map_err(|_| Unreadable("수량이 너무 큼"))
}

fn stock_code(text: &str) -> Result<SymbolCode, Unreadable> {
    let text = text.trim();
    let bare = if text.len() == 7 && matches!(text.as_bytes()[0], b'A' | b'J' | b'Q') { &text[1..] } else { text };
    SymbolCode::parse(bare).map_err(|_| Unreadable("종목코드"))
}

fn order_no(text: &str) -> Result<OrderNo, Unreadable> {
    let text = text.trim();
    let digits = !text.is_empty() && text.len() <= 10 && text.bytes().all(|b| b.is_ascii_digit());
    if digits { OrderNo::parse(text).map_err(|_| Unreadable("주문번호")) } else { Err(Unreadable("주문번호")) }
}

fn side_from_labels(labels: &[&str]) -> Result<OrderSide, Unreadable> {
    let joined = labels.concat();
    if joined.contains("매도") {
        Ok(OrderSide::Sell)
    } else if joined.contains("매수") {
        Ok(OrderSide::Buy)
    } else {
        Err(Unreadable("매매구분"))
    }
}

fn kis_side(code: &str) -> Result<OrderSide, Unreadable> {
    match code.trim() {
        "01" => Ok(OrderSide::Sell),
        "02" => Ok(OrderSide::Buy),
        _ => Err(Unreadable("매도매수구분")),
    }
}

pub fn clock_ms_on_day_of(hhmmss: &str, now_ms: i64) -> Result<i64, Unreadable> {
    let text = hhmmss.trim();
    if text.len() != 6 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Unreadable("주문 시각"));
    }
    let part = |range: std::ops::Range<usize>| text[range].parse::<i64>().unwrap_or(0);
    let (hour, minute, second) = (part(0..2), part(2..4), part(4..6));
    if hour > 23 || minute > 59 || second > 59 {
        return Err(Unreadable("주문 시각"));
    }
    let day_start = (now_ms + KST_OFFSET_MS).div_euclid(DAY_MS) * DAY_MS - KST_OFFSET_MS;
    Ok(day_start + ((hour * 60 + minute) * 60 + second) * 1000)
}

fn holding(symbol: &str, quantity: &str, sellable: &str, average: &str, current: &str, profit: &str, credit: bool) -> Result<Option<Holding>, Unreadable> {
    let quantity = unsigned(quantity)?;
    if quantity == 0 {
        return Ok(None);
    }
    let sellable_quantity = unsigned(sellable)?;
    if sellable_quantity > quantity {
        return Err(Unreadable("매매가능수량이 보유수량보다 큼"));
    }
    let current_price = won(current)?;
    let evaluation_won = i64::from(current_price).checked_mul(i64::try_from(quantity).map_err(|_| Unreadable("수량이 너무 큼"))?).ok_or(Unreadable("평가금액이 너무 큼"))?;
    Ok(Some(Holding { symbol: stock_code(symbol)?, quantity, sellable_quantity, average_price: won(average)?, current_price, evaluation_won, profit_won: integer(profit)?, credit }))
}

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
    Ok(AccountBalance { purchase_won: integer(&first.tot_pur_amt)?, evaluation_won: integer(&first.tot_evlt_amt)?, profit_won: integer(&first.tot_evlt_pl)? })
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
            && text.replace('-', "") != account.as_str().replace('-', "")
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
}

#[derive(Debug, Deserialize, Default)]
struct KisBalanceSummary {
    #[serde(default)]
    pchs_amt_smtl_amt: String,
    #[serde(default)]
    evlu_amt_smtl_amt: String,
    #[serde(default)]
    evlu_pfls_smtl_amt: String,
}

pub fn kis_balance(pages: &[KisBalancePage]) -> Result<AccountBalance, Unreadable> {
    let summary = pages.first().and_then(|page| page.output2.first()).ok_or(Unreadable("빈 응답"))?;
    Ok(AccountBalance { purchase_won: integer(&summary.pchs_amt_smtl_amt)?, evaluation_won: integer(&summary.evlu_amt_smtl_amt)?, profit_won: integer(&summary.evlu_pfls_smtl_amt)? })
}

pub fn kis_holdings(pages: &[KisBalancePage]) -> Result<Vec<Holding>, Unreadable> {
    let mut out = Vec::new();
    for row in pages.iter().flat_map(|page| &page.output1) {
        let credit = !row.loan_amt.trim().is_empty() && integer(&row.loan_amt)? != 0;
        let found = holding(&row.pdno, &row.hldg_qty, &row.ord_psbl_qty, &row.pchs_avg_pric, &row.prpr, &row.evlu_pfls_amt, credit);
        if let Some(found) = if credit { found.ok().flatten() } else { found? } {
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
        out.push(OpenOrder { order_no: order_no(&row.odno)?, symbol: stock_code(&row.pdno)?, side: kis_side(&row.sll_buy_dvsn_cd)?, price, quantity: small(quantity)?, remaining_quantity: small(remaining)?, placed_at_ms: clock_ms_on_day_of(&row.ord_tmd, now_ms)? });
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderOrigin {
    pub order_no: OrderNo,
    pub symbol: SymbolCode,
    pub remaining: u32,
    pub route: &'static str,
    pub branch: Option<String>,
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

pub fn kis_order_origins(pages: &[KisOpenOrdersPage]) -> Result<Vec<OrderOrigin>, Unreadable> {
    pages
        .iter()
        .flat_map(|page| &page.output)
        .map(|row| {
            let route = match row.excg_id_dvsn_cd.trim() {
                "NXT" => "NXT",
                "SOR" => "SOR",
                _ => "KRX",
            };
            let branch = Some(row.ord_gno_brno.trim().to_owned()).filter(|branch| !branch.is_empty()).ok_or(Unreadable("주문 지점"))?;
            Ok(OrderOrigin { order_no: order_no(&row.odno)?, symbol: stock_code(&row.pdno)?, remaining: small(unsigned(&row.psbl_qty)?)?, route, branch: Some(branch) })
        })
        .collect()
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

fn non_negative(text: &str) -> Result<u64, Unreadable> {
    integer(text).map(|value| u64::try_from(value).unwrap_or(0))
}

fn percent_centi(text: &str) -> Option<u32> {
    let text = text.trim();
    let end = text.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(text.len());
    let value = text[..end].parse::<f64>().ok().filter(|value| value.is_finite() && *value >= 0.0)?;
    u32::try_from((value * 100.0).round() as i64).ok()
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
        deposit_won: non_negative(&page.entr)?,
        unpaid_won: non_negative(&page.uncla)?,
        stock_rate_centi: percent_centi(&page.stk_profa_rt),
        account_rate_centi: percent_centi(&page.profa_rt),
        applied_rate_centi,
    })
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
    ord_psbl_cash: String,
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
        deposit_won: non_negative(&output.ord_psbl_cash)?,
        unpaid_won: 0,
        stock_rate_centi: None,
        account_rate_centi: None,
        applied_rate_centi: None,
    })
}

fn fill_venue(labels: &[&str]) -> Result<OrderVenue, Unreadable> {
    for label in labels.iter().map(|label| label.trim()) {
        match label {
            "0" | "통합" | "SOR" => return Ok(OrderVenue::Sor),
            "1" | "KRX" => return Ok(OrderVenue::Krx),
            "2" | "NXT" => return Ok(OrderVenue::Nxt),
            _ => {}
        }
    }
    Err(Unreadable("거래소구분"))
}

fn clock_ms_any(text: &str, now_ms: i64) -> Result<i64, Unreadable> {
    let digits: String = text.trim().chars().filter(|c| *c != ':').collect();
    clock_ms_on_day_of(digits.get(..6).unwrap_or(&digits), now_ms)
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

pub fn kst_noon_ms(day: domain::KstDate) -> i64 {
    domain::KstTime::from_kst_civil(day, domain::TimeOfDay::hms(12, 0, 0).expect("정오")).unix() * 1000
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
        });
    }
    Ok(fills)
}

pub fn kst_day_text(now_ms: i64) -> String {
    domain::KstTime::from_unix(now_ms.div_euclid(1000)).kst_date().yyyymmdd()
}
