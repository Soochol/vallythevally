use std::collections::HashMap;

use broker_core::account::*;
use contract::gateway::{Fill, OrderChange, OrderEvent, OrderNo};
use serde::Deserialize;

pub fn kiwoom_order_rows_body(day: &str) -> String {
    serde_json::json!({"ord_dt": day, "qry_tp": "1", "stk_bond_tp": "1", "sell_tp": "0", "stk_cd": "", "fr_ord_no": "", "dmst_stex_tp": "%"}).to_string()
}

pub fn kiwoom_day_fills_body(day: &str) -> String {
    serde_json::json!({"ord_dt": day, "stk_bond_tp": "1", "mrkt_tp": "0", "sell_tp": "0", "qry_tp": "1", "stk_cd": "", "fr_ord_no": "", "dmst_stex_tp": "%"}).to_string()
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomOrderRowsPage {
    #[serde(default)]
    acnt_ord_cntr_prps_dtl: Vec<KiwoomOrderRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomOrderRow {
    #[serde(default)]
    ord_no: String,
    #[serde(default)]
    stk_cd: String,
    #[serde(default)]
    trde_tp: String,
    #[serde(default)]
    io_tp_nm: String,
    #[serde(default)]
    ord_qty: String,
    #[serde(default)]
    ord_uv: String,
    #[serde(default)]
    cnfm_qty: String,
    #[serde(default)]
    acpt_tp: String,
    #[serde(default)]
    ord_tm: String,
    #[serde(default)]
    ori_ord: String,
    #[serde(default)]
    cntr_qty: String,
    #[serde(default)]
    cntr_uv: String,
    #[serde(default)]
    mdfy_cncl: String,
    #[serde(default)]
    cnfm_tm: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct KiwoomDayFillsPage {
    #[serde(default)]
    acnt_ord_cntr_prst_array: Vec<KiwoomDayFillRow>,
}

#[derive(Debug, Deserialize, Default)]
struct KiwoomDayFillRow {
    #[serde(default)]
    ord_no: String,
    #[serde(default)]
    cntr_qty: String,
    #[serde(default)]
    cntr_uv: String,
    #[serde(default)]
    cntr_tm: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RowKind {
    New,
    Amend,
    Cancel,
}

struct TimedFill {
    at_ms: i64,
    price: u32,
    quantity: u64,
}

const NO_ORIGINAL: &str = "0000000";

const REFUSED_LABEL: &str = "거부";

fn blank_as_zero(text: &str) -> &str {
    if text.trim().is_empty() { "0" } else { text }
}

fn row_kind(row: &KiwoomOrderRow) -> RowKind {
    let labels = [row.mdfy_cncl.as_str(), row.io_tp_nm.as_str()].concat();
    if labels.contains("취소") {
        RowKind::Cancel
    } else if labels.contains("정정") {
        RowKind::Amend
    } else {
        RowKind::New
    }
}

fn original_of(row: &KiwoomOrderRow) -> Result<Option<OrderNo>, Unreadable> {
    let text = row.ori_ord.trim();
    if text.is_empty() || text == NO_ORIGINAL { Ok(None) } else { order_no(text).map(Some) }
}

fn timed_fills(pages: &[KiwoomDayFillsPage], day_ms: i64) -> Result<HashMap<String, Vec<TimedFill>>, Unreadable> {
    let mut by_order: HashMap<String, Vec<TimedFill>> = HashMap::new();
    for row in pages.iter().flat_map(|page| &page.acnt_ord_cntr_prst_array) {
        let quantity = unsigned(blank_as_zero(&row.cntr_qty))?;
        if quantity == 0 {
            continue;
        }
        let fill = TimedFill { at_ms: clock_ms_any(&row.cntr_tm, day_ms)?, price: won(&row.cntr_uv)?, quantity };
        by_order.entry(order_no(&row.ord_no)?.as_str().to_owned()).or_default().push(fill);
    }
    Ok(by_order)
}

pub fn fills_at_their_last_dated_time(mut fills: Vec<Fill>, dated: &[KiwoomDayFillsPage], day_ms: i64) -> Vec<Fill> {
    let timed = timed_fills(dated, day_ms).unwrap_or_default();
    let mut filled: HashMap<String, u64> = HashMap::new();
    for fill in &fills {
        *filled.entry(fill.order_no.as_str().to_owned()).or_default() += fill.quantity;
    }
    for fill in &mut fills {
        let order_no = fill.order_no.as_str();
        if let Some(parts) = timed.get(order_no).filter(|parts| Some(&parts.iter().map(|part| part.quantity).sum()) == filled.get(order_no))
            && let Some(last) = parts.iter().map(|part| part.at_ms).max()
        {
            fill.filled_at_ms = last;
        }
    }
    fills
}

pub fn kiwoom_order_events(orders: &[KiwoomOrderRowsPage], fills: &[KiwoomDayFillsPage], day_ms: i64) -> Result<Vec<OrderEvent>, Unreadable> {
    let timed = timed_fills(fills, day_ms).unwrap_or_default();
    let mut events = Vec::new();
    for row in orders.iter().flat_map(|page| &page.acnt_ord_cntr_prps_dtl) {
        let order_no = order_no(&row.ord_no)?;
        let symbol = stock_code(&row.stk_cd)?;
        let side = side_from_labels(&[&row.io_tp_nm, &row.trde_tp])?;
        let ordered_at = clock_ms_any(&row.ord_tm, day_ms)?;
        let settled_at = clock_ms_any(&row.cnfm_tm, day_ms).unwrap_or(ordered_at);
        let asked = unsigned(blank_as_zero(&row.ord_qty))?;
        let confirmed = unsigned(blank_as_zero(&row.cnfm_qty))?;
        let limit = won(blank_as_zero(&row.ord_uv))?;
        let kind = row_kind(row);
        let moved = if confirmed > 0 { confirmed } else { asked };
        let event = |order_no: OrderNo, at_ms: i64, change: OrderChange| OrderEvent { order_no, symbol: symbol.clone(), side, at_ms, change };
        if !row.acpt_tp.contains(REFUSED_LABEL) {
            if kind != RowKind::New
                && let Some(original) = original_of(row)?
            {
                events.push(event(original, settled_at, OrderChange::Withdrawn { quantity: moved }));
            }
            match kind {
                RowKind::New if limit > 0 => events.push(event(order_no.clone(), ordered_at, OrderChange::Placed { price: limit, quantity: asked })),
                RowKind::Amend if limit > 0 => events.push(event(order_no.clone(), settled_at, OrderChange::Placed { price: limit, quantity: moved })),
                _ => {}
            }
        }
        let filled = unsigned(blank_as_zero(&row.cntr_qty))?;
        if filled == 0 {
            continue;
        }
        match timed.get(order_no.as_str()).filter(|parts| parts.iter().map(|part| part.quantity).sum::<u64>() == filled) {
            Some(parts) => events.extend(parts.iter().map(|part| event(order_no.clone(), part.at_ms, OrderChange::Filled { price: part.price, quantity: part.quantity }))),
            None => events.push(event(order_no.clone(), settled_at, OrderChange::Filled { price: won(&row.cntr_uv)?, quantity: filled })),
        }
    }
    events.sort_by_key(|event| event.at_ms);
    Ok(events)
}

#[cfg(test)]
mod tests {
    use contract::gateway::OrderSide;
    use serde_json::{Value, json};

    use crate::account::{KiwoomFillsPage, kiwoom_fills};

    use super::*;

    const DAY_MS: i64 = 1_796_007_600_000;

    fn clock(hhmmss: &str) -> i64 {
        clock_ms_any(hhmmss, DAY_MS).unwrap()
    }

    fn order_rows(rows: Value) -> Vec<KiwoomOrderRowsPage> {
        vec![serde_json::from_value(json!({ "acnt_ord_cntr_prps_dtl": rows })).unwrap()]
    }

    fn fill_rows(rows: Value) -> Vec<KiwoomDayFillsPage> {
        vec![serde_json::from_value(json!({ "acnt_ord_cntr_prst_array": rows })).unwrap()]
    }

    fn told(events: &[OrderEvent]) -> Vec<(&str, i64, OrderChange)> {
        events.iter().map(|event| (event.order_no.as_str(), event.at_ms, event.change)).collect()
    }

    #[test]
    fn a_limit_order_rests_from_its_order_time_and_leaves_at_each_dated_fill() {
        let orders = order_rows(json!([
            {"ord_no": "0000101", "stk_cd": "A328130", "trde_tp": "보통", "io_tp_nm": "현금매수", "ord_qty": "0000000010", "ord_uv": "0000050000", "cnfm_qty": "0000000000", "acpt_tp": "접수", "ord_tm": "09:10:00", "ori_ord": "0000000", "cntr_qty": "0000000010", "cntr_uv": "0000050000", "mdfy_cncl": "", "cnfm_tm": ""}
        ]));
        let fills = fill_rows(json!([
            {"ord_no": "0000101", "cntr_qty": "0000000004", "cntr_uv": "0000050000", "cntr_tm": "09:12:30"},
            {"ord_no": "0000101", "cntr_qty": "0000000006", "cntr_uv": "0000050000", "cntr_tm": "09:15:00"}
        ]));
        let events = kiwoom_order_events(&orders, &fills, DAY_MS).unwrap();
        assert_eq!((events[0].symbol.as_str(), events[0].side), ("328130", OrderSide::Buy));
        assert_eq!(
            told(&events),
            vec![
                ("0000101", clock("091000"), OrderChange::Placed { price: 50_000, quantity: 10 }),
                ("0000101", clock("091230"), OrderChange::Filled { price: 50_000, quantity: 4 }),
                ("0000101", clock("091500"), OrderChange::Filled { price: 50_000, quantity: 6 }),
            ]
        );
    }

    #[test]
    fn a_cancel_row_withdraws_its_original_at_the_confirm_time() {
        let orders = order_rows(json!([
            {"ord_no": "0000201", "stk_cd": "A328130", "io_tp_nm": "현금매도", "ord_qty": "5", "ord_uv": "52000", "acpt_tp": "접수", "ord_tm": "10:00:00", "ori_ord": "0000000", "cntr_qty": "0"},
            {"ord_no": "0000202", "stk_cd": "A328130", "io_tp_nm": "매도취소", "ord_qty": "5", "ord_uv": "0", "cnfm_qty": "5", "acpt_tp": "확인", "ord_tm": "10:03:10", "ori_ord": "0000201", "cntr_qty": "0", "mdfy_cncl": "취소", "cnfm_tm": "10:03:11"}
        ]));
        let events = kiwoom_order_events(&orders, &[], DAY_MS).unwrap();
        assert_eq!(
            told(&events),
            vec![
                ("0000201", clock("100000"), OrderChange::Placed { price: 52_000, quantity: 5 }),
                ("0000201", clock("100311"), OrderChange::Withdrawn { quantity: 5 }),
            ]
        );
        assert_eq!(events[1].side, OrderSide::Sell);
    }

    #[test]
    fn an_amend_row_moves_the_confirmed_quantity_to_its_own_price() {
        let orders = order_rows(json!([
            {"ord_no": "0000301", "stk_cd": "A328130", "io_tp_nm": "현금매수", "ord_qty": "8", "ord_uv": "49000", "acpt_tp": "접수", "ord_tm": "11:00:00", "ori_ord": "0000000", "cntr_qty": "0"},
            {"ord_no": "0000302", "stk_cd": "A328130", "io_tp_nm": "매수정정", "ord_qty": "8", "ord_uv": "49500", "cnfm_qty": "3", "acpt_tp": "확인", "ord_tm": "11:05:00", "ori_ord": "0000301", "cntr_qty": "0", "mdfy_cncl": "정정", "cnfm_tm": ""}
        ]));
        let events = kiwoom_order_events(&orders, &[], DAY_MS).unwrap();
        assert_eq!(
            told(&events),
            vec![
                ("0000301", clock("110000"), OrderChange::Placed { price: 49_000, quantity: 8 }),
                ("0000301", clock("110500"), OrderChange::Withdrawn { quantity: 3 }),
                ("0000302", clock("110500"), OrderChange::Placed { price: 49_500, quantity: 3 }),
            ]
        );
    }

    #[test]
    fn a_fill_without_matching_dated_fills_keeps_the_order_row_time() {
        let orders = order_rows(json!([
            {"ord_no": "0000401", "stk_cd": "A328130", "io_tp_nm": "현금매수", "ord_qty": "4", "ord_uv": "50000", "acpt_tp": "접수", "ord_tm": "13:00:00", "ori_ord": "0000000", "cntr_qty": "4", "cntr_uv": "49900", "cnfm_tm": "13:02:00"}
        ]));
        let short = fill_rows(json!([{"ord_no": "0000401", "cntr_qty": "1", "cntr_uv": "49900", "cntr_tm": "13:01:00"}]));
        let unreadable = fill_rows(json!([{"ord_no": "0000401", "cntr_qty": "4", "cntr_uv": "49900", "cntr_tm": "오후"}]));
        for fills in [Vec::new(), short, unreadable] {
            let events = kiwoom_order_events(&orders, &fills, DAY_MS).unwrap();
            assert_eq!(told(&events)[1], ("0000401", clock("130200"), OrderChange::Filled { price: 49_900, quantity: 4 }));
        }
    }

    #[test]
    fn a_fill_moves_to_its_last_dated_time_only_when_the_quantities_agree() {
        let page: KiwoomFillsPage = serde_json::from_value(json!({"acnt_ord_cntr_prps_dtl": [
            {"ord_no": "0000701", "stk_cd": "A328130", "io_tp_nm": "현금매수", "cntr_qty": "10", "cntr_uv": "50000", "ord_tm": "09:10:00", "cnfm_tm": "", "dmst_stex_tp": "KRX"},
            {"ord_no": "0000702", "stk_cd": "A328130", "io_tp_nm": "현금매수", "cntr_qty": "3", "cntr_uv": "50000", "ord_tm": "09:11:00", "cnfm_tm": "", "dmst_stex_tp": "KRX"},
            {"ord_no": "0000702", "stk_cd": "A328130", "io_tp_nm": "현금매수", "cntr_qty": "2", "cntr_uv": "49950", "ord_tm": "09:11:00", "cnfm_tm": "", "dmst_stex_tp": "NXT"},
            {"ord_no": "0000703", "stk_cd": "A328130", "io_tp_nm": "현금매수", "cntr_qty": "4", "cntr_uv": "50000", "ord_tm": "09:12:00", "cnfm_tm": "", "dmst_stex_tp": "KRX"}
        ]})).unwrap();
        let dated = fill_rows(json!([
            {"ord_no": "0000701", "cntr_qty": "6", "cntr_uv": "50000", "cntr_tm": "09:25:00"},
            {"ord_no": "0000701", "cntr_qty": "4", "cntr_uv": "50000", "cntr_tm": "09:20:00"},
            {"ord_no": "0000702", "cntr_qty": "5", "cntr_uv": "49980", "cntr_tm": "09:30:00"},
            {"ord_no": "0000703", "cntr_qty": "1", "cntr_uv": "50000", "cntr_tm": "09:40:00"}
        ]));
        let fills = fills_at_their_last_dated_time(kiwoom_fills(&[page], DAY_MS).unwrap(), &dated, DAY_MS);
        let times: Vec<i64> = fills.iter().map(|fill| fill.filled_at_ms).collect();
        assert_eq!(times, vec![clock("092500"), clock("093000"), clock("093000"), clock("091200")]);
    }

    #[test]
    fn a_market_order_and_a_refused_order_never_rest() {
        let orders = order_rows(json!([
            {"ord_no": "0000501", "stk_cd": "A328130", "trde_tp": "시장가", "io_tp_nm": "현금매수", "ord_qty": "2", "ord_uv": "0", "acpt_tp": "접수", "ord_tm": "14:00:00", "ori_ord": "0000000", "cntr_qty": "2", "cntr_uv": "50100"},
            {"ord_no": "0000502", "stk_cd": "A328130", "io_tp_nm": "현금매도", "ord_qty": "2", "ord_uv": "99000", "acpt_tp": "거부", "ord_tm": "14:01:00", "ori_ord": "0000000", "cntr_qty": "0"}
        ]));
        let events = kiwoom_order_events(&orders, &[], DAY_MS).unwrap();
        assert_eq!(told(&events), vec![("0000501", clock("140000"), OrderChange::Filled { price: 50_100, quantity: 2 })]);
    }

    #[test]
    fn a_row_without_an_order_time_is_unreadable() {
        let orders = order_rows(json!([{"ord_no": "0000601", "stk_cd": "A328130", "io_tp_nm": "현금매수", "ord_qty": "2", "ord_uv": "50000", "ord_tm": ""}]));
        assert!(kiwoom_order_events(&orders, &[], DAY_MS).is_err());
    }

    #[test]
    fn the_bodies_ask_one_day_in_order_sequence_and_only_dated_fills() {
        let rows: Value = serde_json::from_str(&kiwoom_order_rows_body("20261130")).unwrap();
        assert_eq!((rows["ord_dt"].as_str(), rows["qry_tp"].as_str()), (Some("20261130"), Some("1")));
        let fills: Value = serde_json::from_str(&kiwoom_day_fills_body("20261130")).unwrap();
        assert_eq!((fills["ord_dt"].as_str(), fills["qry_tp"].as_str(), fills["mrkt_tp"].as_str()), (Some("20261130"), Some("1"), Some("0")));
    }
}
