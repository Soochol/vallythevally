use std::path::Path;

use domain::KstDate;
use serde_json::{Value, json};

use crate::common::ScriptedTransport;
use crate::common::support::fixture;
use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const MINUTES_PER_DAY: usize = 720;
pub const MINUTE_PAGE_ROWS: usize = 900;
pub const DAILY_PAGE_ROWS: usize = 600;
pub const RANKING_ROWS: usize = 100;
const FIRST_MINUTE: usize = 8 * 60;
const JUMP_ROUTE: &str = "/api/bars/jump";
const JUMP_LAST_DAY: (i32, u8, u8) = (2026, 11, 4);
const OLDER_PAGE_KEY: &str = "OLDER";
const CHART_PRICE: u64 = 70_000;

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    let minute_last = if read.route == JUMP_ROUTE { KstDate::new(JUMP_LAST_DAY.0, JUMP_LAST_DAY.1, JUMP_LAST_DAY.2).unwrap() } else { market::last_day() };
    chart(&launch.transport, "ka10080", "stk_min_pole_chart_qry", minute_rows(minute_last));
    chart(&launch.transport, "ka10081", "stk_dt_pole_chart_qry", daily_rows());
    chart(&launch.transport, "ka11081", "result_list", daily_rows());
    launch.transport.respond_with("ka10032", 200, ranking_page());
}

fn chart(transport: &ScriptedTransport, api_id: &str, field: &str, rows: Vec<Value>) {
    let page = |rows: Vec<Value>, more: bool| {
        json!({
            "_headers": {"cont-yn": if more { "Y" } else { "N" }, "next-key": if more { OLDER_PAGE_KEY } else { "" }},
            "return_code": 0,
            "return_msg": "정상적으로 처리되었습니다",
            "stk_cd": market::CHART_CODE,
            field: rows,
        })
    };
    transport.respond_with_for_key(api_id, OLDER_PAGE_KEY, 200, page(Vec::new(), false));
    transport.respond_with(api_id, 200, page(rows, true));
}

fn chart_row(time_field: &str, time: String, index: usize) -> Value {
    let price = CHART_PRICE + (index as u64 * 37) % 900;
    json!({
        time_field: time,
        "cur_prc": price.to_string(),
        "open_pric": (price - 50).to_string(),
        "high_pric": (price + 100).to_string(),
        "low_pric": (price - 100).to_string(),
        "trde_qty": (1_000 + index % 500).to_string(),
        "trde_prica": "100",
        "acc_trde_qty": "1000000",
        "pred_pre": "0",
        "pred_pre_sig": "3",
        "trde_tern_rt": "0.00",
        "upd_rt": "",
        "upd_stkpc_tp": "",
    })
}

fn minute_rows(last: KstDate) -> Vec<Value> {
    let days = market::weekdays_through(last, MINUTE_PAGE_ROWS.div_ceil(MINUTES_PER_DAY));
    days.iter()
        .rev()
        .flat_map(|day| (0..MINUTES_PER_DAY).rev().map(move |minute| (day, FIRST_MINUTE + minute)))
        .take(MINUTE_PAGE_ROWS)
        .enumerate()
        .map(|(index, (day, minute))| chart_row("cntr_tm", format!("{}{:02}{:02}00", day.yyyymmdd(), minute / 60, minute % 60), index))
        .collect()
}

fn daily_rows() -> Vec<Value> {
    market::weekdays_through(market::last_day(), DAILY_PAGE_ROWS).iter().rev().enumerate().map(|(index, day)| chart_row("dt", day.yyyymmdd(), index)).collect()
}

fn ranking_page() -> Value {
    let mut page = fixture("rank_ka10032");
    let template = page["trde_prica_upper"][0].clone();
    page["trde_prica_upper"] = market::codes()
        .into_iter()
        .take(RANKING_ROWS)
        .enumerate()
        .map(|(index, code)| {
            let mut row = template.clone();
            row["stk_cd"] = json!(code);
            row["now_rank"] = json!((index + 1).to_string());
            row["pred_rank"] = json!((index + 1).to_string());
            row
        })
        .collect();
    page
}
