use std::collections::BTreeMap;

use broker_core::account::{Unreadable, stock_code, unsigned};
use contract::SymbolCode;
use contract::gateway::RealizedSale;
use serde::Deserialize;

pub fn kiwoom_realized_body(from: &str, to: &str) -> String {
    serde_json::json!({"stk_cd": "", "strt_dt": from, "end_dt": to}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomRealizedPage {
    #[serde(default)]
    dt_stk_rlzt_pl: Vec<KiwoomRealizedRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomRealizedRow {
    #[serde(default)]
    dt: String,
    #[serde(default)]
    stk_cd: String,
    #[serde(default)]
    cntr_qty: String,
    #[serde(default)]
    buy_uv: String,
    #[serde(default)]
    cntr_pric: String,
    #[serde(default)]
    tdy_trde_cmsn: String,
    #[serde(default)]
    tdy_trde_tax: String,
}

#[derive(Default)]
struct DaySymbolSum {
    quantity: u64,
    buy: f64,
    sell: f64,
    fee: f64,
    tax: f64,
}

fn amount(text: &str) -> Result<f64, Unreadable> {
    text.trim().parse::<f64>().ok().filter(|value| value.is_finite()).map(f64::abs).ok_or(Unreadable("실현손익 금액"))
}

fn whole_won(value: f64) -> i64 {
    value.round() as i64
}

pub fn kiwoom_realized_sales(pages: &[KiwoomRealizedPage], from: &str, to: &str) -> Result<Vec<RealizedSale>, Unreadable> {
    let mut sums: BTreeMap<(String, String), (SymbolCode, DaySymbolSum)> = BTreeMap::new();
    for row in pages.iter().flat_map(|page| &page.dt_stk_rlzt_pl) {
        let day = row.dt.trim();
        if day < from || day > to {
            continue;
        }
        let symbol = stock_code(&row.stk_cd)?;
        let quantity = unsigned(&row.cntr_qty)?;
        let (_, sum) = sums.entry((day.to_owned(), symbol.as_str().to_owned())).or_insert_with(|| (symbol, DaySymbolSum::default()));
        sum.quantity += quantity;
        sum.buy += quantity as f64 * amount(&row.buy_uv)?;
        sum.sell += quantity as f64 * amount(&row.cntr_pric)?;
        sum.fee += amount(&row.tdy_trde_cmsn)?;
        sum.tax += amount(&row.tdy_trde_tax)?;
    }
    Ok(sums
        .into_iter()
        .map(|((day, _), (symbol, sum))| RealizedSale {
            day,
            symbol,
            quantity: sum.quantity,
            buy_won: whole_won(sum.buy),
            sell_won: whole_won(sum.sell),
            fee_won: whole_won(sum.fee),
            tax_won: whole_won(sum.tax),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn page(rows: serde_json::Value) -> KiwoomRealizedPage {
        serde_json::from_value(json!({ "dt_stk_rlzt_pl": rows })).unwrap()
    }

    fn row(day: &str, code: &str, quantity: &str, buy: &str, sell: &str, fee: &str, tax: &str) -> serde_json::Value {
        json!({"dt": day, "stk_cd": code, "cntr_qty": quantity, "buy_uv": buy, "cntr_pric": sell, "tdy_trde_cmsn": fee, "tdy_trde_tax": tax})
    }

    #[test]
    fn sale_rows_of_one_symbol_and_day_add_up_across_pages_before_rounding() {
        let pages = [
            page(json!([row("20261124", "005930", "3", "70000.4", "71000", "60", "426"), row("20261123", "005930", "1", "70000", "69000", "10", "138")])),
            page(json!([row("20261124", "A005930", "2", "70000.4", "71500", "40", "286"), row("20261124", "000660", "1", "180000", "185000", "50", "370")])),
        ];
        let sales = kiwoom_realized_sales(&pages, "20261101", "20261130").unwrap();
        assert_eq!(sales.iter().map(|sale| (sale.day.as_str(), sale.symbol.as_str())).collect::<Vec<_>>(), [("20261123", "005930"), ("20261124", "000660"), ("20261124", "005930")]);
        let sum = &sales[2];
        assert_eq!((sum.quantity, sum.buy_won, sum.sell_won, sum.fee_won, sum.tax_won), (5, 350_002, 356_000, 100, 712));
    }

    #[test]
    fn a_closed_day_answered_with_the_previous_trading_day_is_dropped() {
        let pages = [page(json!([row("20261224", "005930", "1", "70000", "71000", "20", "142")]))];
        assert!(kiwoom_realized_sales(&pages, "20261225", "20261225").unwrap().is_empty());
    }

    #[test]
    fn an_unreadable_amount_fails_the_whole_answer() {
        assert!(kiwoom_realized_sales(&[page(json!([row("20261124", "005930", "1", "", "71000", "20", "142")]))], "20261101", "20261130").is_err());
    }
}
