use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

use crate::common::support::ScriptedReply;
use crate::market;
use crate::scene::Launch;
use crate::shared_boards::{THEME_MEMBERS, THEMES};
use crate::table::Read;

pub const NEWS_ROWS: usize = 100;
pub const ARTICLE_BYTES: usize = 8_000;
const THEME_ROUTES: &str = "/api/kiwoom-themes";
const NEWS_ROUTES: &str = "/api/news";
const USAGE_ROUTE: &str = "/api/system/kiwoom/usage";

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    if read.route == USAGE_ROUTE {
        let refused = json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다.]"});
        launch.transport.script("ka10001", vec![ScriptedReply { status: 429, body: refused, delay: Duration::ZERO }]);
    }
    if read.route.starts_with(THEME_ROUTES) {
        launch.transport.respond_with("ka90001", 200, theme_groups());
        launch.transport.respond_with("ka90002", 200, theme_members());
    }
    if read.route.starts_with(NEWS_ROUTES) {
        launch.transport.respond_with("ka07020", 200, news_list());
        launch.transport.respond_with("ka07021", 200, news_article());
    }
}

fn theme_groups() -> Value {
    let groups: Vec<Value> = (0..THEMES)
        .map(|theme| json!({"thema_grp_cd": format!("{}", 100 + theme), "thema_nm": format!("가상테마 {theme}"), "stk_num": THEME_MEMBERS.to_string(), "flu_sig": "2", "flu_rt": "+3.21", "rising_stk_num": "30", "fall_stk_num": "20", "dt_prft_rt": "+8.00", "main_stk": "삼성전자,SK하이닉스"}))
        .collect();
    json!({"return_code": 0, "thema_grp": groups})
}

fn theme_members() -> Value {
    let members: Vec<Value> = market::codes()
        .into_iter()
        .take(THEME_MEMBERS)
        .map(|code| json!({"stk_cd": format!("{code}_AL"), "stk_nm": format!("종목 {code}"), "cur_prc": "+91000", "flu_sig": "2", "pred_pre": "+1000", "flu_rt": "+1.11", "acc_trde_qty": "1234567", "dt_prft_rt_n": "+5.10"}))
        .collect();
    json!({"return_code": 0, "flu_rt": "+2.00", "dt_prft_rt": "+9.10", "thema_comp_stk": members})
}

fn news_list() -> Value {
    let rows: Vec<Value> = (0..NEWS_ROWS)
        .map(|row| json!({"ssil": "20261106", "ctim": format!("{:02}{:02}00", 9 + row / 60, row % 60), "nwck": (1_000 + row).to_string(), "nwgbcd": "1", "ngbcd": "01", "stk_cd": "005930", "nwobj": format!("가상 뉴스 제목 {row} 삼성전자 공급계약"), "nwissr": "가상경제", "hnam": "삼성전자"}))
        .collect();
    json!({"return_code": 0, "result_list": rows})
}

fn news_article() -> Value {
    let paragraph = "<p>가상 기사 본문입니다. 합성 자료입니다.</p>";
    json!({"return_code": 0, "nwissr": "가상경제", "nwobj": "가상 뉴스 제목", "nwbdy": paragraph.repeat(ARTICLE_BYTES / paragraph.len())})
}
