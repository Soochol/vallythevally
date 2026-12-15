use crate::common;

use std::time::Duration;

use common::{ScriptedTransport, Server};
use serde_json::{Value, json};

const REGULAR_CLOSE_AT: i64 = 1_793_946_600;
const LAST_AFTER_MARKET_AT: i64 = 1_793_950_800;

fn minute_row(clock: &str, price: &str) -> Value {
    json!({
        "acc_trde_qty": "33780941",
        "cntr_tm": format!("20261106{clock}"),
        "cur_prc": price,
        "high_pric": price,
        "low_pric": price,
        "open_pric": price,
        "pred_pre": "-12900",
        "pred_pre_sig": "5",
        "trde_qty": "100",
        "upd_rt": "",
        "upd_stkpc_tp": ""
    })
}

fn krx_minutes() -> Value {
    json!({
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
        "stk_cd": "005930",
        "stk_min_pole_chart_qry": [
            minute_row("164000", "+193500"),
            minute_row("160000", "+193000"),
            minute_row("153000", "-188700"),
            minute_row("152900", "-188500"),
            minute_row("151800", "-188300"),
        ]
    })
}

fn static_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dir = root.join("dist");
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
    dir
}

async fn get_after_symbol_list(client: &reqwest::Client, base: &str, path: &str) -> (u16, Value) {
    for _ in 0..100 {
        let resp = client.get(format!("{base}{path}")).send().await.unwrap();
        let status = resp.status().as_u16();
        let body: Value = serde_json::from_str(&resp.text().await.unwrap()).unwrap();
        if body["error"]["reason"] != "symbol_list_loading" {
            return (status, body);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("종목 목록을 받지 못했습니다: {path}");
}

#[tokio::test]
async fn the_krx_one_minute_close_bar_keeps_the_regular_close_while_after_market_trades_continue() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10080", 200, krx_minutes());
    let tmp = tempfile::tempdir().unwrap();
    let server = Server::spawn_with(&fake, &tmp.path().join("run/server.lock"), &static_dir(tmp.path()), &[("VALLY_SCREENER_MODE", std::ffi::OsStr::new("copy"))]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();

    let (status, page) = get_after_symbol_list(&client, &base, "/api/bars?symbol=005930&period=1m&venue=krx&limit=1000").await;
    assert_eq!((status, &page["venue"], &page["period"]), (200, &Value::from("krx"), &Value::from("1m")), "{page}");

    let bars = page["bars"].as_array().expect("봉 목록");
    let close_of = |at: i64| bars.iter().find(|bar| bar["t"] == at).map(|bar| bar["c"].as_f64().unwrap());
    assert_eq!(close_of(REGULAR_CLOSE_AT), Some(188_700.0), "{page}");
    assert_eq!(close_of(LAST_AFTER_MARKET_AT), Some(193_500.0), "{page}");

    let sent: Vec<_> = fake.calls().into_iter().filter(|call| call.api_id == "ka10080").collect();
    assert!(!sent.is_empty() && sent.iter().all(|call| call.body["stk_cd"] == "005930" && call.body["tic_scope"] == "1"), "{sent:?}");
    server.stop().await;
}
