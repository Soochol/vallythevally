use std::path::Path;

use serde_json::{Value, json};

use crate::replay_day::{self as replay, price_at};
use crate::scene::Launch;
use crate::table::Read;

pub const TAPE_ROWS: usize = 500;
pub const PROGRAM_PAGE_ROWS: usize = 400;
pub const PROGRAM_DAILY_ROWS: usize = 100;
const ROUTE_PREFIXES: [&str; 3] = ["/api/symbols/{code}/trades", "/api/symbols/{code}/order-book", "/api/symbols/{code}/program-"];

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    if !ROUTE_PREFIXES.iter().any(|prefix| read.route.starts_with(prefix)) {
        return;
    }
    launch.transport.respond_with("ka10003", 200, trades());
    launch.transport.respond_with("ka10004", 200, order_book());
    launch.transport.respond_with("ka90008", 200, program_day());
    launch.transport.respond_with("ka90013", 200, program_daily());
}

fn second_of(row: usize) -> usize {
    15 * 3600 + 20 * 60 - row * 4
}

fn last_page(mut body: Value) -> Value {
    body["return_code"] = json!(0);
    body["_headers"] = json!({"cont-yn": "N", "next-key": ""});
    body
}

fn trades() -> Value {
    let rows: Vec<Value> = (0..TAPE_ROWS)
        .map(|row| json!({"tm": replay::hhmmss(second_of(row)), "cur_prc": format!("+{}", price_at(second_of(row))), "pred_pre": "+500", "pre_rt": "+0.71", "cntr_trde_qty": if row % 2 == 0 { "+120" } else { "-80" }, "acc_trde_qty": (1_000_000 - row * 100).to_string(), "cntr_str": "101.50", "stex_tp": "KRX"}))
        .collect();
    last_page(json!({"cntr_infr": rows}))
}

fn order_book() -> Value {
    serde_json::from_str(&std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/kiwoom/ka10004_005930_AL.json")).unwrap()).unwrap()
}

fn program_day() -> Value {
    let rows: Vec<Value> = (0..PROGRAM_PAGE_ROWS)
        .map(|row| json!({"tm": replay::hhmmss(second_of(row)), "cur_prc": format!("+{}", price_at(second_of(row))), "prm_sell_qty": (row * 10).to_string(), "prm_buy_qty": (row * 12).to_string(), "prm_netprps_qty": format!("+{}", row * 2), "prm_sell_amt": (row * 7).to_string(), "prm_buy_amt": (row * 8).to_string(), "prm_netprps_amt": format!("+{row}")}))
        .collect();
    last_page(json!({"stk_tm_prm_trde_trnsn": rows}))
}

fn program_daily() -> Value {
    let days = replay::past_days(PROGRAM_DAILY_ROWS);
    let rows: Vec<Value> = days
        .iter()
        .rev()
        .map(|day| json!({"dt": day.yyyymmdd(), "cur_prc": "+70000", "trde_qty": "1000000", "prm_sell_amt": "2000", "prm_buy_amt": "8000", "prm_netprps_amt": "+6000", "prm_sell_qty": "20000", "prm_buy_qty": "80000", "prm_netprps_qty": "+60000", "stex_tp": "통합"}))
        .collect();
    last_page(json!({"stk_daly_prm_trde_trnsn": rows}))
}
