use crate::support;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, KstTime, Market, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use market_time::Clock;
use server::config::Secret;
use server::http::router;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::symbols::{Directory, SymbolDirectory};
use support::{Call, ScriptedReply, ScriptedTransport};
use tower::ServiceExt;

const MONDAY: u8 = 9;

fn at(day: u8, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
}

struct Harness {
    fake: ScriptedTransport,
    app: Router,
    state: Arc<server::http::AppState>,
    clock: Clock,
    rest: KiwoomRest,
    sampler: Option<tokio::task::JoinHandle<()>>,
    _tmp: tempfile::TempDir,
}

impl Drop for Harness {
    fn drop(&mut self) {
        if let Some(sampler) = &self.sampler {
            sampler.abort();
        }
    }
}

impl Harness {
    async fn start(clock_at: KstTime, connected: bool) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::frozen(clock_at);
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let listed = |code: &str, name: &str, kind: SymbolKind| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: name.into(), kind, market: Market::Kospi, nxt_enabled: true };
        symbols.replace(Directory::build(vec![listed("005930", "삼성전자", SymbolKind::Common), listed("000660", "SK하이닉스", SymbolKind::Common), listed("069500", "KODEX 200", SymbolKind::Etf)]));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let state = application(ApplicationInputs { rest: rest.clone(), clock: clock.clone(), symbols, db, screener_store: store, stream: (stream, events), static_dir: tmp.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(if connected { Access::Open } else { Access::Closed });
        let app = router(state.clone());
        tokio::time::pause();
        Harness { fake, app, state, clock, rest, sampler: None, _tmp: tmp }
    }

    async fn start_with_samples(clock_at: KstTime, samples: &Path) -> Harness {
        let h = Harness::start_sampled(clock_at, samples).await;
        h.script_market_overview();
        h.settle().await;
        h
    }

    async fn start_sampled(clock_at: KstTime, samples: &Path) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::frozen(clock_at);
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::with_send_spacing(fake.transport(), auth, clock.clone(), Duration::from_millis(260));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let state = application(ApplicationInputs { rest: rest.clone(), clock: clock.clone(), symbols: Arc::new(SymbolDirectory::default()), db, screener_store: store, stream: (stream, events), static_dir: tmp.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(Access::Open);
        let app = router(state.clone());
        tokio::time::pause();
        let sampler = Some(server::market_overview::start(state.clone(), samples.to_owned()));
        Harness { fake, app, state, clock, rest, sampler, _tmp: tmp }
    }

    fn script_market_overview(&self) {
        self.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893"), ("013_AL", "전기전자", "-100", "+50", "+25"), ("101_AL", "종합(KOSDAQ)", "+11", "-22", "+33")]));
        self.fake.respond_with("ka90005", 200, program_minutes(&[("103905", "+345603"), ("103859", "+342625")]));
    }

    async fn settle(&self) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    async fn minute(&self) {
        self.clock.jump(60);
        self.settle().await;
        self.until_quiet().await;
    }

    async fn until_quiet(&self) {
        let mut last = usize::MAX;
        for _ in 0..600 {
            let now = self.fake.requests();
            if now == last {
                return;
            }
            last = now;
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        panic!("요청이 멈추지 않습니다");
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }

    async fn ok_from_storage(&self, path: &str) -> Value {
        let (release, held) = std::sync::mpsc::channel::<()>();
        let (running, started) = tokio::sync::oneshot::channel();
        let holder = tokio::task::spawn_blocking(move || {
            let _ = running.send(());
            let _ = held.recv();
        });
        started.await.unwrap();
        let body = self.ok(path).await;
        drop(release);
        holder.await.unwrap();
        body
    }

    async fn ok(&self, path: &str) -> Value {
        let (status, body) = self.get(path).await;
        assert_eq!(status, 200, "{body}");
        body
    }

    fn calls(&self, api_id: &str) -> Vec<Call> {
        self.fake.calls().into_iter().filter(|c| c.api_id == api_id).collect()
    }

    fn market_calls(&self) -> Vec<Call> {
        self.fake.calls().into_iter().filter(|c| c.api_id != "au10001").collect()
    }
}

fn sector_flows(rows: &[(&str, &str, &str, &str, &str)]) -> Value {
    let rows: Vec<_> = rows.iter().map(|(code, name, individual, foreign, institution)| json!({"inds_cd": code, "inds_nm": name, "cur_prc": "+658091", "flu_rt": "349", "ind_netprps": individual, "frgnr_netprps": foreign, "orgn_netprps": institution})).collect();
    json!({"inds_netprps": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn institution_detail_columns(base: i64) -> Value {
    let column = |offset: i64| (base + offset).to_string();
    json!({
        "sc_netprps": column(1), "invtrt_netprps": column(2), "endw_netprps": column(3), "samo_fund_netprps": column(4), "insrnc_netprps": column(5),
        "bank_netprps": column(6), "jnsinkm_netprps": column(7), "natn_netprps": column(8), "etc_corp_netprps": column(9)
    })
}

fn with_institution_detail(mut body: Value, code: &str, base: i64) -> Value {
    let row = body["inds_netprps"].as_array_mut().unwrap().iter_mut().find(|r| r["inds_cd"] == code).unwrap();
    row.as_object_mut().unwrap().extend(institution_detail_columns(base).as_object().unwrap().clone());
    body
}

fn program_minutes(rows: &[(&str, &str)]) -> Value {
    let rows: Vec<_> = rows.iter().map(|(time, total)| json!({"cntr_tm": time, "dfrt_trde_netprps": "+20885", "ndiffpro_trde_netprps": "+324718", "all_netprps": total})).collect();
    json!({"prm_trde_trnsn": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn program_days(rows: &[(&str, &str)]) -> Value {
    let rows: Vec<_> = rows.iter().map(|(day, total)| json!({"cntr_tm": format!("{day}000000"), "dfrt_trde_netprps": "100", "ndiffpro_trde_netprps": "--250", "all_netprps": total})).collect();
    json!({"prm_trde_trnsn": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn index_days(rows: &[(&str, &str)]) -> Value {
    let rows: Vec<_> = rows.iter().map(|(day, traded)| json!({"dt": day, "cur_prc": "505969", "open_pric": "505969", "high_pric": "505969", "low_pric": "505969", "trde_qty": "1", "trde_prica": traded})).collect();
    json!({"inds_dt_pole_qry": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn all_indices(whole: (&str, &str)) -> Value {
    json!({"all_inds_idex": [
        {"stk_cd": whole.0, "stk_nm": whole.1, "cur_prc": "-6613.59", "flu_rt": "-0.67", "rising": "410", "stdns": "52", "fall": "+498", "upl": "3", "lst": "0", "trde_prica": "13,485,976"},
        {"stk_cd": "013", "stk_nm": "전기전자", "cur_prc": "+3100.50", "flu_rt": "+1.25", "trde_prica": "4000000"},
        {"stk_cd": "603", "stk_nm": "VKOSPI", "cur_prc": "+17.20", "flu_rt": "+1.50", "trde_prica": "0"}
    ], "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn streaks() -> Value {
    let row = |code: &str, name: &str, foreign_days: &str, institution_days: &str| json!({
        "stk_cd": code, "stk_nm": name, "frgnr_cont_netprps_dys": foreign_days, "frgnr_cont_netprps_qty": foreign_days, "frgnr_cont_netprps_amt": "--940483",
        "orgn_cont_netprps_dys": institution_days, "orgn_cont_netprps_qty": "55", "orgn_cont_netprps_amt": "1000", "prid_stkpc_flu_rt": "-1.25"
    });
    json!({"orgn_frgnr_cont_trde_prst": [row("005930_AL", "삼성전자", "-2", "7"), row("069500", "KODEX 200", "-9", "9"), row("000660", "SK하이닉스", "3", "-4")], "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn refused() -> Value {
    json!({"return_code": 2, "return_msg": "[1511:필수]"})
}

#[tokio::test]
async fn the_index_card_carries_levels_breadth_volatility_and_the_response_time() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893"), ("013_AL", "전기전자", "-100", "+50", "+25")]));
    let body = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(
        body,
        json!({
            "context": {"market": "kospi", "phase": "regular", "receivedAt": at(MONDAY, 10, 0, 0).unix(), "source": "kiwoom"},
            "index": {"status": "ok", "value": {
                "code": "001", "name": "종합(KOSPI)", "level": 6613.59, "changeRate": -0.67,
                "breadth": {"rising": 410, "flat": 52, "falling": 498, "upperLimit": 3, "lowerLimit": 0},
                "tradeValueEok": 134859.76,
                "volatility": {"level": 17.2, "changeRate": 1.5}
            }},
            "investors": {"status": "ok", "value": {
                "individualEok": -8787,
                "foreignEok": 6473,
                "institutionEok": 1893
            }}
        })
    );
    assert_eq!(h.calls("ka20003")[0].body, json!({"mrkt_tp": "0", "inds_cd": "001"}));
    assert_eq!(h.calls("ka20003")[0].path, "/api/dostk/sect");
    assert_eq!(h.calls("ka10051")[0].body, json!({"mrkt_tp": "0", "amt_qty_tp": "0", "base_dt": "20261109", "stex_tp": "3"}));
}

#[tokio::test]
async fn the_kosdaq_argument_reaches_every_tr_body() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("101", "종합(KOSDAQ)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("101_AL", "종합(KOSDAQ)", "1", "2", "3")]));
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "7")]));
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "100")]));
    h.fake.respond_with("ka10131", 200, streaks());
    let index = h.ok("/api/market-overview/index?market=kosdaq").await;
    assert_eq!(index["index"]["value"]["code"], "101");
    h.ok("/api/market-overview/sectors?market=kosdaq").await;
    h.ok("/api/market-overview/flow?market=kosdaq&period=5").await;
    h.ok("/api/market-overview/turnover?market=kosdaq&period=5").await;
    h.ok("/api/market-overview/streaks?market=kosdaq").await;
    let body = |api_id: &str| h.calls(api_id).into_iter().next().unwrap_or_else(|| panic!("{api_id}를 부르지 않았습니다")).body;
    assert_eq!(body("ka20003"), json!({"mrkt_tp": "1", "inds_cd": "101"}));
    assert_eq!(body("ka10051"), json!({"mrkt_tp": "1", "amt_qty_tp": "0", "base_dt": "20261109", "stex_tp": "3"}));
    assert_eq!(body("ka90010"), json!({"date": "20261109", "amt_qty_tp": "1", "mrkt_tp": "P101_AL02", "min_tic_tp": "1", "stex_tp": "3"}));
    assert_eq!(body("ka20006"), json!({"inds_cd": "101", "base_dt": "20261109"}));
    let streak_bodies: Vec<_> = h.calls("ka10131").into_iter().map(|c| c.body["netslmt_tp"].as_str().unwrap().to_owned()).collect();
    assert_eq!(streak_bodies.len(), 2);
    assert!(streak_bodies.contains(&"1".to_owned()) && streak_bodies.contains(&"2".to_owned()));
    assert!(h.calls("ka10131").iter().all(|c| c.body["mrkt_tp"] == "101" && c.path == "/api/dostk/frgnistt"));
}

#[tokio::test]
async fn the_sectors_card_joins_returns_and_flows_by_code_and_keeps_the_whole_market_row_apart() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893"), ("013_AL", "전기전자", "-100", "+50", "+25")]));
    let body = h.ok("/api/market-overview/sectors?market=kospi").await;
    assert_eq!(body["sectors"]["value"], json!([{"code": "013", "name": "전기전자", "level": 3100.5, "changeRate": 1.25, "tradeValueEok": 40000.0, "partOf": null}]));
    assert_eq!(
        body["flows"]["value"],
        json!([
            {"code": "001", "name": "종합(KOSPI)", "wholeMarket": true, "individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893},
            {"code": "013", "name": "전기전자", "wholeMarket": false, "individualEok": -100, "foreignEok": 50, "institutionEok": 25}
        ])
    );
}

#[tokio::test]
async fn a_tr_that_fails_makes_only_its_own_part_an_error() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, refused());
    let body = h.ok("/api/market-overview/sectors?market=kospi").await;
    assert_eq!(body["sectors"]["status"], "ok");
    assert_eq!(body["flows"]["status"], "failed");
    assert!(body["flows"]["error"]["code"].is_string(), "{body}");
    assert!(body["context"]["receivedAt"].is_i64(), "다른 구역의 응답 시각은 남는다: {body}");
    let index = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(index["index"]["status"], "ok", "다른 칸은 그대로다");
    assert_eq!(index["investors"]["status"], "failed", "{index}");
    assert!(index["investors"]["error"]["code"].is_string(), "{index}");
    assert!(index["context"]["receivedAt"].is_i64(), "{index}");
}

#[tokio::test]
async fn the_flow_card_reads_each_trading_day_and_past_days_are_asked_once() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "9"), ("20261106", "8"), ("20261105", "7"), ("20261104", "6"), ("20261103", "5"), ("20261102", "4")]));
    let day = |n: i64| ScriptedReply { status: 200, body: sector_flows(&[("001_AL", "종합(KOSPI)", &format!("{}", n * 10), &format!("-{n}"), "5")]), delay: Duration::ZERO };
    h.fake.script("ka10051", (1..=5).map(day).collect());
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800"), ("20261105", "700"), ("20261104", "600"), ("20261103", "500"), ("20261102", "400")]));
    let body = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(body["period"], "5");
    let investors = body["investors"]["value"].as_array().unwrap();
    assert_eq!(investors.iter().map(|d| d["date"].as_str().unwrap()).collect::<Vec<_>>(), ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"]);
    assert_eq!(investors[0], json!({"date": "2026-11-03", "individualEok": 10, "foreignEok": -1, "institutionEok": 5}));
    let asked: Vec<_> = h.calls("ka10051").iter().map(|c| c.body["base_dt"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, ["20261103", "20261104", "20261105", "20261106", "20261109"]);
    let program = body["program"]["value"].as_array().unwrap();
    assert_eq!(program.last().unwrap(), &json!({"date": "2026-11-09", "arbitrageEok": 1.0, "nonArbitrageEok": -2.5, "totalEok": 9.0}));
    assert_eq!(program.len(), 5);
    h.fake.script("ka10051", vec![ScriptedReply { status: 200, body: sector_flows(&[("001_AL", "종합(KOSPI)", "999", "999", "999")]), delay: Duration::ZERO }]);
    let again = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    let asked_again = h.calls("ka10051").len() - asked.len();
    assert_eq!(asked_again, 1, "끝난 날은 캐시에서 읽고 오늘만 다시 묻는다");
    assert_eq!(again["investors"]["value"][0], investors[0]);
    assert_eq!(again["investors"]["value"][4]["individualEok"], 999);
}

#[tokio::test]
async fn the_turnover_card_lists_the_last_days_in_eok() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "30000000"), ("20261106", "20000000"), ("20261105", "10000000")]));
    let body = h.ok("/api/market-overview/turnover?market=kospi&period=60").await;
    assert_eq!(body["days"]["value"], json!([{"date": "2026-11-05", "tradeValueEok": 100000.0}, {"date": "2026-11-06", "tradeValueEok": 200000.0}, {"date": "2026-11-09", "tradeValueEok": 300000.0}]));
    assert_eq!(h.calls("ka20006")[0].body, json!({"inds_cd": "001", "base_dt": "20261109"}));
}

#[tokio::test]
async fn long_periods_start_from_the_live_sixty_days_and_name_the_asked_period() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "30000000"), ("20261106", "20000000")]));
    for period in ["120", "1y", "3y", "5y"] {
        let body = h.ok(&format!("/api/market-overview/turnover?market=kospi&period={period}")).await;
        assert_eq!(body["period"], period);
        assert_eq!(body["days"]["value"].as_array().unwrap().len(), 2);
    }
    assert_eq!(h.calls("ka20006").iter().filter(|call| call.body["base_dt"] == "20261109").count(), h.calls("ka20006").len());
}

#[tokio::test]
async fn flow_periods_20d_to_5y_carry_daily_institution_detail_from_live_and_ledger() {
    use server::api::market_overview::MarketInstitutionDetailEok;
    use server::shared_data::flow_days::{FlowDayRecord, FlowDetail, FlowInvestors, FlowProgram, ledger_path, merge_days};

    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    let shared_dir = tempfile::tempdir().unwrap();
    let ledger_detail = MarketInstitutionDetailEok {
        financial_investment: 51,
        investment_trust: 52,
        pension_fund: 53,
        private_fund: 54,
        insurance: 55,
        bank: 56,
        other_financial: 57,
        state: 58,
        other_corporation: 59,
    };
    let older_with_detail = FlowDayRecord {
        investors: Some(FlowInvestors { individual_eok: -10, foreign_eok: 20, institution_eok: -10, institution_detail: FlowDetail::Available(ledger_detail) }),
        program: Some(FlowProgram { arbitrage_eok: 3.0, non_arbitrage_eok: -1.0, total_eok: 2.0 }),
        trade_value_eok: Some(80_000.0),
        ..FlowDayRecord::blank(server::api::Market::Kospi, KstDate::new(2026, 11, 5).unwrap())
    };
    let older_without_detail = FlowDayRecord {
        investors: Some(FlowInvestors { individual_eok: 5, foreign_eok: -5, institution_eok: 0, institution_detail: FlowDetail::Unavailable }),
        program: Some(FlowProgram { arbitrage_eok: 1.0, non_arbitrage_eok: 2.0, total_eok: 3.0 }),
        trade_value_eok: Some(70_000.0),
        ..FlowDayRecord::blank(server::api::Market::Kospi, KstDate::new(2026, 11, 4).unwrap())
    };
    merge_days(&ledger_path(shared_dir.path()), [older_without_detail, older_with_detail]).unwrap();
    h.state.shared_data.enable(shared_dir.path().to_path_buf());
    h.state.shared_data.poll_once(shared_dir.path()).await;

    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "30000000"), ("20261106", "20000000")]));
    let live_flows = with_institution_detail(sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]), "001_AL", 100);
    h.fake.respond_with("ka10051", 200, live_flows);
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800")]));

    let expected_live_detail = json!({
        "financialInvestment": 101, "investmentTrust": 102, "pensionFund": 103, "privateFund": 104,
        "insurance": 105, "bank": 106, "otherFinancial": 107, "state": 108, "otherCorporation": 109
    });
    let expected_ledger_detail = json!({
        "financialInvestment": 51, "investmentTrust": 52, "pensionFund": 53, "privateFund": 54,
        "insurance": 55, "bank": 56, "otherFinancial": 57, "state": 58, "otherCorporation": 59
    });

    for period in ["10", "20", "60"] {
        let body = h.ok(&format!("/api/market-overview/flow?market=kospi&period={period}")).await;
        assert_eq!(body["period"], period);
        let rows = body["investors"]["value"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{period}");
        for row in rows {
            assert_eq!(row["institutionDetailEok"], expected_live_detail, "{period} live row");
        }
    }

    for period in ["120", "1y", "3y", "5y"] {
        let body = h.ok(&format!("/api/market-overview/flow?market=kospi&period={period}")).await;
        assert_eq!(body["period"], period);
        let rows = body["investors"]["value"].as_array().unwrap();
        assert_eq!(rows.len(), 4, "{period}");
        assert_eq!(rows[0]["date"], "2026-11-04");
        assert!(rows[0].get("institutionDetailEok").is_none(), "{period} unavailable ledger row omits detail");
        assert_eq!(rows[1]["date"], "2026-11-05");
        assert_eq!(rows[1]["institutionDetailEok"], expected_ledger_detail, "{period} ledger row carries detail");
        assert_eq!(rows[2]["date"], "2026-11-06");
        assert_eq!(rows[2]["institutionDetailEok"], expected_live_detail, "{period} live row carries detail");
        assert_eq!(rows[3]["date"], "2026-11-09");
        assert_eq!(rows[3]["institutionDetailEok"], expected_live_detail, "{period} today live row carries detail");
    }
}

#[tokio::test]
async fn the_streaks_card_splits_by_direction_actor_and_hides_etfs() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka10131", 200, streaks());
    let body = h.ok("/api/market-overview/streaks?market=kospi").await;
    let codes = |side: &str, actor: &str| body[side]["value"][actor].as_array().unwrap().iter().map(|r| r["code"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!((codes("buying", "foreign"), codes("buying", "institution")), (vec!["000660".to_owned()], vec!["005930".to_owned()]));
    assert_eq!((codes("selling", "foreign"), codes("selling", "institution")), (vec!["005930".to_owned()], vec!["000660".to_owned()]));
    assert_eq!(body["selling"]["value"]["foreign"][0], json!({"code": "005930", "name": "삼성전자", "days": -2, "netEok": -9404.83, "netShares": -2, "periodChangeRate": -1.25}));
}

#[tokio::test]
async fn bad_arguments_are_bad_requests_and_cost_no_kiwoom_call() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    for path in ["/api/market-overview/index", "/api/market-overview/index?market=all", "/api/market-overview/flow?market=kospi&period=7", "/api/market-overview/streaks?market=KOSPI"] {
        let (status, body) = h.get(path).await;
        assert_eq!((status, &body["error"]["code"]), (400, &json!("bad_request")), "{path}: {body}");
    }
    assert!(h.market_calls().is_empty());
}

#[tokio::test]
async fn every_response_says_the_market_phase() {
    let h = Harness::start(at(MONDAY, 8, 30, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]));
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "preMarket");
    h.clock.jump(60 * 60);
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "regular");
    h.clock.jump(7 * 60 * 60);
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "afterMarket");
    h.clock.jump(12 * 60 * 60);
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "closed");
}

#[tokio::test]
async fn not_connected_is_an_error_in_every_part_with_no_response_time() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), false).await;
    let body = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(
        (
            body["index"]["status"].as_str(),
            body["index"]["error"]["reason"].as_str(),
            body["investors"]["status"].as_str(),
            body["investors"]["error"]["reason"].as_str(),
            &body["context"]["receivedAt"],
        ),
        (Some("failed"), Some("not_connected"), Some("failed"), Some("not_connected"), &Value::Null)
    );
}

fn minutes_of(body: &Value) -> Vec<i64> {
    body["points"].as_array().unwrap().iter().map(|p| p["at"].as_i64().unwrap()).collect()
}

#[tokio::test]
async fn samples_are_taken_every_minute_of_the_extended_session_for_both_markets() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 7, 58, 30), dir.path()).await;
    h.minute().await;
    assert!(h.market_calls().is_empty(), "07:59에는 거래 시간이 아니다");
    h.minute().await;
    let first = h.market_calls();
    assert_eq!(first.iter().map(|c| c.api_id.as_str()).filter(|id| *id == "ka10051").count(), 2);
    assert_eq!(first.iter().filter(|c| c.api_id == "ka90005").count(), 2);
    let markets = |api_id: &str, key: &str| {
        let mut values: Vec<_> = first.iter().filter(|c| c.api_id == api_id).map(|c| c.body[key].as_str().unwrap().to_owned()).collect();
        values.sort();
        values
    };
    assert_eq!(markets("ka10051", "mrkt_tp"), ["0", "1"]);
    assert_eq!(markets("ka90005", "mrkt_tp"), ["P001_AL01", "P101_AL02"]);
    assert!(first.iter().filter(|c| c.api_id == "ka90005").all(|c| c.body["stex_tp"] == "3"));
    assert!(first.iter().all(|c| c.body.get("base_dt").is_none_or(|d| d == "20261109") && c.body.get("date").is_none_or(|d| d == "20261109")));
    h.minute().await;
    h.minute().await;
    let body = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(minutes_of(&body), [at(MONDAY, 8, 0, 0).unix(), at(MONDAY, 8, 1, 0).unix(), at(MONDAY, 8, 2, 0).unix()]);
    assert_eq!(body["points"][0], json!({"at": at(MONDAY, 8, 0, 0).unix(), "individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893, "programEok": 3456.03, "programArbitrageEok": 208.85, "programNonArbitrageEok": 3247.18}));
    assert_eq!(body["day"], "2026-11-09");
    assert!(body["context"]["receivedAt"].is_i64());
    let kosdaq = h.ok("/api/market-overview/flow/intraday?market=kosdaq").await;
    assert_eq!(kosdaq["points"].as_array().unwrap().len(), 3);
    assert_eq!((&kosdaq["points"][0]["individualEok"], &kosdaq["points"][0]["foreignEok"], &kosdaq["points"][0]["institutionEok"]), (&json!(11), &json!(-22), &json!(33)));
}

#[tokio::test]
async fn intraday_flow_carries_institution_detail_and_program_split_without_more_ka10051_calls() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_sampled(at(MONDAY, 7, 58, 30), dir.path()).await;
    let flows = sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893"), ("101_AL", "종합(KOSDAQ)", "+11", "-22", "+33")]);
    let flows = with_institution_detail(with_institution_detail(flows, "001_AL", 100), "101_AL", -50);
    h.fake.respond_with("ka10051", 200, flows);
    h.fake.respond_with("ka90005", 200, program_minutes(&[("103905", "+345603")]));
    h.settle().await;
    h.minute().await;
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 2, "분마다 시장별 한 번이라 세부 칸을 읽어도 호출 수가 같다");
    let body = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(
        body["points"][0],
        json!({
            "at": at(MONDAY, 8, 0, 0).unix(),
            "individualEok": -8787,
            "foreignEok": 6473,
            "institutionEok": 1893,
            "programEok": 3456.03,
            "institutionDetailEok": {
                "financialInvestment": 101, "investmentTrust": 102, "pensionFund": 103, "privateFund": 104, "insurance": 105,
                "bank": 106, "otherFinancial": 107, "state": 108, "otherCorporation": 109
            },
            "programArbitrageEok": 208.85,
            "programNonArbitrageEok": 3247.18
        })
    );
    let kosdaq = h.ok("/api/market-overview/flow/intraday?market=kosdaq").await;
    assert_eq!(kosdaq["points"][0]["institutionDetailEok"]["financialInvestment"], -49);
    assert_eq!(kosdaq["points"][0]["institutionDetailEok"]["otherCorporation"], -41);
}

#[tokio::test]
async fn no_sample_is_taken_after_the_close_or_before_kiwoom_is_connected() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 15, 29, 30), dir.path()).await;
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 2, "15:30 표본을 받는다");
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 4, "15:31 애프터마켓 표본도 받는다");
    h.clock.jump(at(MONDAY, 19, 58, 30).unix() - h.clock.now().unix());
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 6, "19:59 표본을 받는다");
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 8, "20:00 마감 표본까지 받는다");
    h.minute().await;
    h.clock.jump(3600);
    h.minute().await;
    assert_eq!(h.calls("ka10051").len(), 8, "20:00 거래가 끝난 뒤에는 부르지 않는다");

    let late = tempfile::tempdir().unwrap();
    tokio::time::resume();
    let before = Harness::start_with_samples(at(MONDAY, 10, 0, 30), late.path()).await;
    before.rest.set_access(Access::Closed);
    before.minute().await;
    before.minute().await;
    assert!(before.market_calls().is_empty(), "키움이 연결되기 전에는 부르지 않는다");
    before.rest.set_access(Access::Open);
    before.minute().await;
    assert_eq!(before.calls("ka10051").len(), 2);
}

#[tokio::test]
async fn a_weekend_takes_no_samples() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(14, 9, 59, 30), dir.path()).await;
    h.minute().await;
    h.minute().await;
    assert!(h.market_calls().is_empty());
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

#[tokio::test]
async fn the_days_samples_continue_after_a_restart_and_go_after_the_next_0745() {
    let dir = tempfile::tempdir().unwrap();
    {
        let first = Harness::start_with_samples(at(MONDAY, 9, 59, 30), dir.path()).await;
        first.minute().await;
        first.minute().await;
        assert_eq!(minutes_of(&first.ok("/api/market-overview/flow/intraday?market=kospi").await).len(), 2);
    }
    assert_eq!(files_in(dir.path()), ["20261109.jsonl"]);
    tokio::time::resume();
    let second = Harness::start_with_samples(at(MONDAY, 10, 1, 30), dir.path()).await;
    let carried = second.ok_from_storage("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(minutes_of(&carried), [at(MONDAY, 10, 0, 0).unix(), at(MONDAY, 10, 1, 0).unix()], "다시 켜도 그날 표본이 남는다");
    second.minute().await;
    assert_eq!(minutes_of(&second.ok_from_storage("/api/market-overview/flow/intraday?market=kospi").await).len(), 3, "표본이 이어서 쌓인다");

    second.clock.jump(21 * 60 * 60 + 41 * 60);
    second.minute().await;
    assert_eq!(files_in(dir.path()), ["20261109.jsonl"], "07:44에는 아직 그 관측일이다");
    second.minute().await;
    assert_eq!(files_in(dir.path()), ["20261109.jsonl"], "07:45가 지나도 직전 거래일 표본 파일 1개는 남긴다");
    let next = second.ok_from_storage("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&next["day"], next.get("snapshotDay")), (&json!("2026-11-10"), None));
    assert!(minutes_of(&next).is_empty());
}

#[tokio::test]
async fn intraday_flow_resets_at_0600_on_trading_days_and_falls_back_before_0600_and_on_holidays() {
    let write_day = |shared: &Path, day: &str, samples: &[server::market_overview::Sample]| {
        let folder = shared.join(server::shared_data::SAMPLES_FOLDER);
        std::fs::create_dir_all(&folder).unwrap();
        let text: String = samples.iter().map(|s| format!("{}\n", serde_json::to_string(s).unwrap())).collect();
        std::fs::write(folder.join(format!("{day}.jsonl")), text).unwrap();
    };
    let investor_sample = |t: KstTime, foreign_eok: i64| server::market_overview::Sample {
        at: t.unix(),
        received_at: t.unix(),
        market: server::api::Market::Kospi,
        value: server::market_overview::SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0, institution_detail: None },
    };
    let futures_price_sample = |t: KstTime, price: f64, base_price: f64, basis: Option<f64>| server::market_overview::Sample {
        at: t.unix(),
        received_at: t.unix(),
        market: server::api::Market::Kospi,
        value: server::market_overview::SampleValue::FuturesPrice {
            index: server::market_source::IndexFutures::Kospi200,
            contract_code: "A01612".into(),
            contract_month: "202612".into(),
            price,
            base_price,
            basis,
            open_interest: Some(310_000),
            volume: Some(5_000),
        },
    };

    let shared = tempfile::tempdir().unwrap();
    write_day(shared.path(), "20261106", &[investor_sample(at(6, 15, 30, 0), 300)]);
    let h = Harness::start(at(MONDAY, 5, 59, 0), true).await;
    h.state.shared_data.enable(shared.path().to_path_buf());
    h.state.shared_data.poll_once(shared.path()).await;

    let mon_0559 = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&mon_0559["day"], &mon_0559["snapshotDay"]), (&json!("2026-11-06"), &json!("2026-11-06")));
    assert_eq!(mon_0559["points"][0]["foreignEok"], 300);

    write_day(
        shared.path(),
        "20261109",
        &[
            investor_sample(at(MONDAY, 15, 30, 0), 450),
            futures_price_sample(at(MONDAY, 15, 45, 0), 563.10, 560.00, Some(0.25)),
            futures_price_sample(at(MONDAY, 18, 0, 0), 563.50, 562.80, None),
            futures_price_sample(at(MONDAY + 1, 5, 55, 0), 564.50, 562.80, None),
        ],
    );
    h.state.shared_data.poll_once(shared.path()).await;

    h.clock.jump(at(MONDAY + 1, 5, 59, 0).unix() - h.clock.now().unix());
    let tue_0559 = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&tue_0559["day"], tue_0559.get("snapshotDay")), (&json!("2026-11-09"), None));
    assert_eq!(tue_0559["points"].as_array().unwrap().len(), 2);
    assert_eq!(tue_0559["futuresNight"]["sessionDay"], "2026-11-09");
    assert_eq!(tue_0559["futuresNight"]["quote"]["price"], 564.50);

    h.clock.jump(60);
    let tue_0600 = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&tue_0600["day"], tue_0600.get("snapshotDay")), (&json!("2026-11-10"), None));
    assert_eq!(tue_0600["points"], json!([]));
    assert!(tue_0600.get("futuresQuote").is_none());
    assert_eq!(tue_0600["futuresNight"]["sessionDay"], "2026-11-09");
    assert_eq!(tue_0600["futuresNight"]["quote"]["price"], 564.50);

    h.clock.jump(at(MONDAY + 1, 7, 50, 0).unix() - h.clock.now().unix());
    let tue_0750 = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&tue_0750["day"], tue_0750.get("snapshotDay")), (&json!("2026-11-10"), None));
    assert_eq!(tue_0750["points"], json!([]));
    assert!(tue_0750.get("futuresQuote").is_none());
    assert_eq!(tue_0750["futuresNight"]["sessionDay"], "2026-11-09");
    assert_eq!(tue_0750["futuresNight"]["quote"]["price"], 564.50);

    h.clock.jump(at(MONDAY + 1, 8, 5, 0).unix() - h.clock.now().unix());
    let tue_0805_empty = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&tue_0805_empty["day"], tue_0805_empty.get("snapshotDay")), (&json!("2026-11-10"), None));
    assert_eq!(tue_0805_empty["points"], json!([]));

    write_day(shared.path(), "20261110", &[investor_sample(at(MONDAY + 1, 8, 5, 0), 125)]);
    h.state.shared_data.poll_once(shared.path()).await;
    let tue_0805_live = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&tue_0805_live["day"], tue_0805_live.get("snapshotDay")), (&json!("2026-11-10"), None));
    assert_eq!(minutes_of(&tue_0805_live), [at(MONDAY + 1, 8, 5, 0).unix()]);
    assert_eq!(tue_0805_live["points"][0]["foreignEok"], 125);

    let cal = shared.path().join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261111}]}"#).unwrap();
    h.state.collector_paths.configure(server::shared_data::CollectorPaths::shared_only(shared.path().to_path_buf()));

    h.clock.jump(at(MONDAY + 2, 10, 0, 0).unix() - h.clock.now().unix());
    let weekday_holiday = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&weekday_holiday["day"], &weekday_holiday["snapshotDay"]), (&json!("2026-11-10"), &json!("2026-11-10")));
    assert_eq!(weekday_holiday["points"][0]["foreignEok"], 125);

    h.clock.jump(at(14, 10, 0, 0).unix() - h.clock.now().unix());
    let saturday = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((&saturday["day"], &saturday["snapshotDay"]), (&json!("2026-11-10"), &json!("2026-11-10")));
    assert_eq!(saturday["points"][0]["foreignEok"], 125);

    let year_end = KstDate::new(2026, 12, 31).unwrap();
    let last_trading_close = KstTime::from_kst_civil(year_end.add_days(-1), TimeOfDay::hms(15, 30, 0).unwrap());
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20260101}]}"#).unwrap();
    write_day(shared.path(), "20261230", &[investor_sample(last_trading_close, 700)]);
    h.clock.jump(KstTime::from_kst_civil(year_end, TimeOfDay::hms(13, 0, 0).unwrap()).unix() - h.clock.now().unix());
    h.state.shared_data.poll_once(shared.path()).await;
    let krx_closed = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(krx_closed["context"]["phase"], "closed");
    assert_eq!((&krx_closed["day"], &krx_closed["snapshotDay"]), (&json!("2026-12-30"), &json!("2026-12-30")));
    assert_eq!(krx_closed["points"][0]["foreignEok"], 700);
}

#[tokio::test]
async fn a_restart_drops_older_days_files_and_ignores_a_torn_last_line() {
    let dir = tempfile::tempdir().unwrap();
    let sample = |at: i64| json!({"at": at, "received_at": at, "market": "kospi", "value": {"kind": "investors", "individual_eok": 1, "foreign_eok": 2, "institution_eok": 3}}).to_string();
    std::fs::write(dir.path().join("20261105.jsonl"), format!("{}\n", sample(at(5, 10, 0, 0).unix()))).unwrap();
    std::fs::write(dir.path().join("20261106.jsonl"), format!("{}\n", sample(at(6, 10, 0, 0).unix()))).unwrap();
    std::fs::write(dir.path().join("memo.txt"), "남긴다").unwrap();
    std::fs::write(dir.path().join("20261109.jsonl"), format!("{}\n{{\"at\": 17", sample(at(MONDAY, 10, 0, 0).unix()))).unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 10, 0, 30), dir.path()).await;
    assert_eq!(files_in(dir.path()), ["20261106.jsonl", "20261109.jsonl", "memo.txt"]);
    assert_eq!(minutes_of(&h.ok("/api/market-overview/flow/intraday?market=kospi").await), [at(MONDAY, 10, 0, 0).unix()]);
}

#[tokio::test]
async fn a_tr_failing_one_minute_leaves_that_line_and_the_earlier_samples() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 9, 59, 30), dir.path()).await;
    h.minute().await;
    h.fake.respond_with("ka10051", 200, refused());
    h.minute().await;
    let body = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 2);
    assert_eq!((points[0]["individualEok"].as_i64(), points[0]["programEok"].as_f64()), (Some(-8787), Some(3456.03)));
    assert_eq!((points[1]["individualEok"].is_null(), points[1]["programEok"].as_f64()), (true, Some(3456.03)), "실패한 TR의 값만 비고 다른 TR 값은 그 분에도 남는다");
    h.script_market_overview();
    h.minute().await;
    assert_eq!(h.ok("/api/market-overview/flow/intraday?market=kospi").await["points"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn an_empty_answer_is_not_a_sample() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 9, 59, 30), dir.path()).await;
    h.fake.respond_with("ka10051", 200, json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}));
    h.fake.respond_with("ka90005", 200, json!({"prm_trde_trnsn": [], "return_code": 0, "return_msg": "정상"}));
    h.minute().await;
    assert_eq!(h.ok("/api/market-overview/flow/intraday?market=kospi").await["points"].as_array().unwrap().len(), 0);
    assert_eq!(files_in(dir.path()), Vec::<String>::new());
}

#[tokio::test]
async fn sampling_yields_to_what_the_screen_waits_for() {
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::start_with_samples(at(MONDAY, 9, 59, 30), dir.path()).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.minute().await;
    let before = h.market_calls().len();
    h.clock.jump(60);
    tokio::time::sleep(Duration::from_millis(1)).await;
    h.ok("/api/market-overview/index?market=kospi").await;
    h.until_quiet().await;
    let order: Vec<_> = h.market_calls().into_iter().skip(before).map(|c| c.api_id).collect();
    assert!((5..=6).contains(&order.len()), "{order:?}");
    assert!(order.iter().position(|id| id == "ka20003").unwrap() <= 2, "화면이 기다리는 요청이 뒤쪽 표본 호출보다 먼저 나간다: {order:?}");
}

#[tokio::test]
async fn a_sample_written_after_a_torn_last_line_survives_the_next_restart() {
    let dir = tempfile::tempdir().unwrap();
    let sample = json!({"at": at(MONDAY, 10, 0, 0).unix(), "received_at": 0, "market": "kospi", "value": {"kind": "investors", "individual_eok": 1, "foreign_eok": 2, "institution_eok": 3}}).to_string();
    std::fs::write(dir.path().join("20261109.jsonl"), format!("{sample}\n{{\"at\": 17")).unwrap();
    {
        let first = Harness::start_with_samples(at(MONDAY, 10, 0, 30), dir.path()).await;
        first.minute().await;
    }
    tokio::time::resume();
    let second = Harness::start_with_samples(at(MONDAY, 10, 1, 30), dir.path()).await;
    let body = second.ok("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(body["points"][1]["individualEok"], -8787, "{body}");
}

#[tokio::test]
async fn index_card_isolates_index_and_investor_failures() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, refused());
    let investors_failed = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(investors_failed["index"]["status"], "ok");
    assert_eq!(investors_failed["investors"]["status"], "failed");
    assert!(investors_failed["context"]["receivedAt"].is_i64());

    h.fake.respond_with("ka20003", 200, refused());
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]));
    let index_failed = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(index_failed["index"]["status"], "failed");
    assert_eq!(index_failed["investors"], json!({"status": "ok", "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}}));
    assert!(index_failed["context"]["receivedAt"].is_i64());
}

#[tokio::test]
async fn index_card_returns_null_investors_without_caching_when_ka10051_is_empty() {
    let h = Harness::start(at(MONDAY, 9, 0, 5), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}));
    let right_at_open = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(right_at_open["context"]["phase"], "regular");
    assert_eq!(right_at_open["investors"], json!({"status": "ok", "value": null}));
    assert_eq!(h.calls("ka10051").len(), 1);

    h.clock.jump(20);
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]));
    let after_populated = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(after_populated["context"]["phase"], "regular");
    assert_eq!(after_populated["investors"], json!({"status": "ok", "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}}));
    assert_eq!(h.calls("ka10051").len(), 2);
}

#[tokio::test]
async fn index_card_caches_investors_for_60s_and_invalidates_on_rollover_and_source_switch() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]));
    let first = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(first["investors"]["value"], json!({"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}));
    assert_eq!(h.calls("ka10051").len(), 1);

    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-100", "+200", "+300")]));
    h.clock.jump(59);
    let cached = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(cached["investors"]["value"], json!({"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}));
    assert_eq!(h.calls("ka10051").len(), 1);

    h.clock.jump(1);
    let refreshed = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(refreshed["investors"]["value"], json!({"individualEok": -100, "foreignEok": 200, "institutionEok": 300}));
    assert_eq!(h.calls("ka10051").len(), 2);

    h.clock.jump(10);
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-1", "+2", "+3")]));
    h.state.market_overview.choose(None);
    let after_switch = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(after_switch["investors"]["value"], json!({"individualEok": -1, "foreignEok": 2, "institutionEok": 3}));
    assert_eq!(h.calls("ka10051").len(), 3);

    let before_rollover = at(MONDAY + 1, 7, 44, 30);
    h.clock.jump(before_rollover.unix() - h.clock.now().unix());
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-50", "+60", "+70")]));
    let pre_roll = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(pre_roll["investors"]["value"], json!({"individualEok": -50, "foreignEok": 60, "institutionEok": 70}));
    assert_eq!(h.calls("ka10051").len(), 4);

    h.clock.jump(30);
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-9", "+8", "+7")]));
    let post_roll = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(post_roll["investors"]["value"], json!({"individualEok": -9, "foreignEok": 8, "institutionEok": 7}));
    assert_eq!(h.calls("ka10051").len(), 5);
    assert_eq!(h.calls("ka10051").last().unwrap().body["base_dt"], "20261110");
}

#[tokio::test]
async fn index_card_uses_previous_observation_day_before_0745_kst() {
    let h = Harness::start(at(MONDAY + 1, 1, 30, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-8787", "+6473", "+1893")]));
    let overnight = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(overnight["investors"]["value"], json!({"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}));
    assert_eq!(h.calls("ka10051")[0].body["base_dt"], "20261109");

    h.clock.jump(at(MONDAY + 1, 7, 45, 0).unix() - h.clock.now().unix());
    let new_day = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(new_day["investors"]["status"], "ok");
    assert_eq!(h.calls("ka10051")[1].body["base_dt"], "20261110");
}

#[tokio::test]
async fn index_investors_inflight_across_0745_rollover_does_not_poison_new_day_cache() {
    let h = Harness::start(at(MONDAY + 1, 7, 44, 59), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-999", "+888", "+777")]));
    let hold = h.fake.hold("ka10051-rollover", |call| call.api_id == "ka10051" && call.body["base_dt"] == "20261109");

    let inflight = tokio::spawn({
        let app = h.app.clone();
        async move {
            let response = app.oneshot(Request::get("/api/market-overview/index?market=kospi").body(Body::empty()).unwrap()).await.unwrap();
            let status = response.status().as_u16();
            let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (status, body)
        }
    });

    hold.arrived().await;
    h.clock.jump(2);
    hold.release();

    let (status, first) = inflight.await.unwrap();
    assert_eq!(status, 200);
    assert_eq!(first["investors"]["value"], json!({"individualEok": -999, "foreignEok": 888, "institutionEok": 777}));

    h.clock.jump(1);
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-11", "+22", "+33")]));
    let after = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(after["investors"]["value"], json!({"individualEok": -11, "foreignEok": 22, "institutionEok": 33}));
    let ka10051_calls = h.calls("ka10051");
    assert_eq!(ka10051_calls.len(), 2);
    assert_eq!(ka10051_calls[0].body["base_dt"], "20261109");
    assert_eq!(ka10051_calls[1].body["base_dt"], "20261110");
}

struct StubFuturesSource;

impl server::market_source::FuturesFlowSource for StubFuturesSource {
    fn is_open(&self) -> bool {
        true
    }

    fn intraday_futures(
        &self,
        _futures: server::market_source::IndexFutures,
        _priority: server::market_source::Priority,
    ) -> futures::future::BoxFuture<'_, Result<Option<server::market_source::FuturesNet>, server::market_source::SourceError>> {
        Box::pin(async { Ok(None) })
    }
}

#[tokio::test]
async fn flow_card_futures_reports_coverage_days_empty_ledger_and_unsupported_without_auxiliary_source() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "9"), ("20261106", "8"), ("20261105", "7"), ("20261104", "6"), ("20261103", "5")]));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "10", "-5", "-5")]));
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800"), ("20261105", "700"), ("20261104", "600"), ("20261103", "500")]));

    let without_source = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(without_source["futures"]["status"], "failed");
    assert_eq!(without_source["futures"]["error"]["reason"], "unsupported_by_source");

    let ledger_root = tempfile::tempdir().unwrap();
    let ledger = server::market_overview::ledger_path(ledger_root.path());
    std::fs::create_dir_all(ledger.parent().unwrap()).unwrap();
    std::fs::write(&ledger, "").unwrap();
    h.state.market_overview.set_futures_days_root(ledger_root.path().to_path_buf());
    h.state.market_overview.choose_futures(Some(Arc::new(StubFuturesSource)));

    let empty_ledger = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(empty_ledger["futures"]["status"], "ok");
    assert_eq!(empty_ledger["futures"]["value"], json!({"index": "kospi200", "days": [], "coverageDays": 0}));

    for (day_num, foreign_million, contracts) in [(4_u8, 120_000_i64, 1120_i64), (5, -80_000, -750), (6, 250_000, 2340)] {
        server::market_overview::record_day(
            &ledger,
            server::market_overview::FuturesDayRecord {
                day: server::api::KstDate(KstDate::new(2026, 11, day_num).unwrap()),
                index: server::market_source::IndexFutures::Kospi200,
                individual_million_won: -foreign_million,
                foreign_million_won: foreign_million,
                institution_million_won: 0,
                individual_contracts: Some(-contracts),
                foreign_contracts: Some(contracts),
                institution_contracts: Some(0),
                closed_at: at(day_num, 16, 10, 0).unix(),
            },
        )
        .unwrap();
    }

    let partial = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(partial["futures"]["status"], "ok");
    assert_eq!(partial["futures"]["value"]["index"], "kospi200");
    assert_eq!(partial["futures"]["value"]["coverageDays"], 3);
    let days = partial["futures"]["value"]["days"].as_array().unwrap();
    assert_eq!(days.len(), 3);
    assert_eq!(
        days[0],
        json!({
            "date": "2026-11-04",
            "individualEok": -1200.0,
            "foreignEok": 1200.0,
            "institutionEok": 0.0,
            "individualContracts": -1120,
            "foreignContracts": 1120,
            "institutionContracts": 0
        })
    );
}

#[tokio::test]
async fn intraday_flow_merges_futures_samples_and_keeps_pre_open_and_close_extension_points() {
    let h = Harness::start(at(MONDAY, 16, 11, 0), true).await;
    let ticket = h.state.market_overview.samples.ticket();
    let now = at(MONDAY, 16, 11, 0);
    let futures_sample = |hour: u32, minute: u32, foreign: i64, contracts: Option<i64>| server::market_overview::Sample {
        at: at(MONDAY, hour, minute, 0).unix(),
        received_at: at(MONDAY, hour, minute, 5).unix(),
        market: server::api::Market::Kospi,
        value: server::market_overview::SampleValue::Futures {
            index: server::market_source::IndexFutures::Kospi200,
            individual_million_won: -foreign,
            foreign_million_won: foreign,
            institution_million_won: 0,
            individual_contracts: contracts.map(|c| -c),
            foreign_contracts: contracts,
            institution_contracts: contracts.map(|_| 0),
        },
    };
    h.state.market_overview.samples.record(now, futures_sample(8, 45, 50_000, Some(450)), ticket).await;
    h.state
        .market_overview
        .samples
        .record(
            now,
            server::market_overview::Sample {
                at: at(MONDAY, 9, 0, 0).unix(),
                received_at: at(MONDAY, 9, 0, 5).unix(),
                market: server::api::Market::Kospi,
                value: server::market_overview::SampleValue::Investors { individual_eok: -100, foreign_eok: 80, institution_eok: 20, institution_detail: None },
            },
            ticket,
        )
        .await;
    h.state.market_overview.samples.record(now, futures_sample(9, 0, 120_000, Some(1100)), ticket).await;
    h.state.market_overview.samples.record(now, futures_sample(15, 45, 385_000, None), ticket).await;
    h.state.market_overview.samples.record(now, futures_sample(16, 10, 390_000, None), ticket).await;
    h.state.market_overview.samples.record(now, futures_sample(16, 11, 395_000, None), ticket).await;

    let body = h.ok("/api/market-overview/flow/intraday?market=kospi").await;
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 4, "08:45, 09:00, 15:45, 16:10만 포함하고 16:11은 제외한다");
    assert_eq!(
        points[0],
        json!({
            "at": at(MONDAY, 8, 45, 0).unix(),
            "individualEok": null,
            "foreignEok": null,
            "institutionEok": null,
            "programEok": null,
            "futuresIndividualEok": -500.0,
            "futuresForeignEok": 500.0,
            "futuresInstitutionEok": 0.0,
            "futuresIndividualContracts": -450,
            "futuresForeignContracts": 450,
            "futuresInstitutionContracts": 0
        })
    );
    assert_eq!(points[1]["foreignEok"], 80);
    assert_eq!(points[1]["futuresForeignEok"], 1200.0);
    assert_eq!(points[1]["futuresForeignContracts"], 1100);
    assert!(points[2]["foreignEok"].is_null());
    assert_eq!(points[2]["futuresForeignEok"], 3850.0);
    assert!(points[2].get("futuresForeignContracts").is_none());
}

#[tokio::test]
async fn flow_card_futures_reads_the_collector_ledger_without_auxiliary_source_or_shared_mode() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "9"), ("20261106", "8"), ("20261105", "7"), ("20261104", "6"), ("20261103", "5")]));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "10", "-5", "-5")]));
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800"), ("20261105", "700"), ("20261104", "600"), ("20261103", "500")]));

    let hoga = tempfile::tempdir().unwrap();
    let paths = server::shared_data::CollectorPaths::hoga_only(hoga.path().to_path_buf());
    let shared = paths.shared_dir().unwrap().to_path_buf();
    let ledger = server::market_overview::ledger_path(&shared);
    for (day_num, foreign_million) in [(5_u8, -80_000_i64), (6, 250_000)] {
        server::market_overview::record_day(
            &ledger,
            server::market_overview::FuturesDayRecord {
                day: server::api::KstDate(KstDate::new(2026, 11, day_num).unwrap()),
                index: server::market_source::IndexFutures::Kospi200,
                individual_million_won: -foreign_million,
                foreign_million_won: foreign_million,
                institution_million_won: 0,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
                closed_at: at(day_num, 16, 10, 0).unix(),
            },
        )
        .unwrap();
    }
    h.state.collector_paths.configure(paths);
    h.state.shared_data.poll_once(&shared).await;
    assert!(!h.state.shared_data.is_enabled());

    let card = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(card["futures"]["status"], "ok", "{}", card["futures"]);
    assert_eq!(card["futures"]["value"]["coverageDays"], 2);
    assert_eq!(card["futures"]["value"]["days"][1]["foreignEok"], 2500.0);

    let own_root = tempfile::tempdir().unwrap();
    let own_ledger = server::market_overview::ledger_path(own_root.path());
    std::fs::create_dir_all(own_ledger.parent().unwrap()).unwrap();
    std::fs::write(&own_ledger, "").unwrap();
    h.state.market_overview.set_futures_days_root(own_root.path().to_path_buf());
    h.state.market_overview.choose_futures(Some(Arc::new(StubFuturesSource)));

    let with_source = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(with_source["futures"]["value"]["coverageDays"], 2);
}

#[test]
fn legacy_flow_card_and_intraday_point_json_deserialize_without_futures_fields() {
    let legacy_flow: server::market_overview::MarketOverviewFlowCard = serde_json::from_value(json!({
        "context": {"market": "kospi", "phase": "regular", "receivedAt": 1_790_000_000, "source": "kiwoom"},
        "period": "20",
        "investors": {"status": "ok", "value": []},
        "program": {"status": "ok", "value": []}
    }))
    .unwrap();
    assert!(legacy_flow.futures.is_none());

    let legacy_point: server::market_overview::MarketOverviewIntradayPoint = serde_json::from_value(json!({
        "at": 1_790_000_000,
        "individualEok": -10,
        "foreignEok": 20,
        "institutionEok": -10,
        "programEok": 5.5
    }))
    .unwrap();
    assert!(legacy_point.futures_foreign_eok.is_none());
    assert!(legacy_point.futures_foreign_contracts.is_none());
}

#[tokio::test]
async fn local_futures_days_reuses_futures_days_board_and_counts_io_errors() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "9"), ("20261106", "8"), ("20261105", "7")]));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "10", "-5", "-5")]));
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800"), ("20261105", "700")]));

    let broken_root = tempfile::tempdir().unwrap();
    let ledger = server::market_overview::ledger_path(broken_root.path());
    std::fs::create_dir_all(&ledger).unwrap();
    h.state.market_overview.set_futures_days_root(broken_root.path().to_path_buf());
    h.state.market_overview.choose_futures(Some(Arc::new(StubFuturesSource)));

    let broken = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(broken["futures"]["status"], "failed");
    assert_eq!(h.state.market_overview.local_futures_days().errors(), 1);
}

#[tokio::test]
async fn sectors_card_filters_bundles_and_unknowns_and_tags_part_of_for_live_and_legacy_shared_files() {
    let kospi_codes = [
        "002", "003", "004", "005", "006", "007", "008", "009", "010", "011", "012", "013", "014", "015",
        "016", "017", "018", "019", "020", "021", "024", "025", "026", "027", "028", "029", "030", "604", "605", "999",
    ];
    let kosdaq_codes = [
        "103", "106", "107", "108", "110", "111", "115", "116", "117", "118", "119", "120", "121", "122", "123", "124", "125",
        "126", "127", "128", "129", "138", "139", "140", "141", "142", "143", "144", "145", "150", "151", "160", "165", "998",
    ];

    let make_ka20003 = |whole_code: &str, codes: &[&str]| {
        let mut rows = vec![json!({
            "stk_cd": whole_code, "stk_nm": "종합", "cur_prc": "+2600.00", "flu_rt": "+0.50",
            "rising": "400", "stdns": "50", "fall": "300", "upl": "2", "lst": "0", "trde_prica": "10000000"
        })];
        for (idx, code) in codes.iter().enumerate() {
            rows.push(json!({
                "stk_cd": code, "stk_nm": format!("지수{code}"), "cur_prc": "+1000.00",
                "flu_rt": format!("+{:.2}", (idx % 5) as f64 * 0.3), "trde_prica": "100000"
            }));
        }
        json!({"all_inds_idex": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
    };
    let make_ka10051 = |whole_code: &str, codes: &[&str]| {
        let mut rows = vec![json!({
            "inds_cd": format!("{whole_code}_AL"), "inds_nm": "종합", "cur_prc": "+260000", "flu_rt": "50",
            "ind_netprps": "-100", "frgnr_netprps": "+80", "orgn_netprps": "+20"
        })];
        for code in codes {
            rows.push(json!({
                "inds_cd": format!("{code}_AL"), "inds_nm": format!("지수{code}"), "cur_prc": "+100000", "flu_rt": "10",
                "ind_netprps": "10", "frgnr_netprps": "-5", "orgn_netprps": "-5"
            }));
        }
        json!({"inds_netprps": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
    };

    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, make_ka20003("001", &kospi_codes));
    h.fake.respond_with("ka10051", 200, make_ka10051("001", &kospi_codes));
    let kospi = h.ok("/api/market-overview/sectors?market=kospi").await;
    let kospi_sectors = kospi["sectors"]["value"].as_array().unwrap();
    assert_eq!(kospi_sectors.len(), 23);
    for excluded in ["002", "003", "004", "027", "604", "605", "999"] {
        assert!(!kospi_sectors.iter().any(|row| row["code"] == excluded), "{excluded}는 제외돼야 한다");
    }
    for sub in ["024", "025"] {
        let row = kospi_sectors.iter().find(|row| row["code"] == sub).unwrap();
        assert_eq!(row["partOf"], "021");
    }
    assert!(kospi_sectors.iter().filter(|row| row["code"] != "024" && row["code"] != "025").all(|row| row["partOf"].is_null()));
    let kospi_flows = kospi["flows"]["value"].as_array().unwrap();
    assert!(kospi_flows.iter().any(|row| row["wholeMarket"] == true && row["code"] == "001"));
    assert_eq!(kospi_flows.len(), 24);

    h.fake.respond_with("ka20003", 200, make_ka20003("101", &kosdaq_codes));
    h.fake.respond_with("ka10051", 200, make_ka10051("101", &kosdaq_codes));
    let kosdaq = h.ok("/api/market-overview/sectors?market=kosdaq").await;
    let kosdaq_sectors = kosdaq["sectors"]["value"].as_array().unwrap();
    assert_eq!(kosdaq_sectors.len(), 21);
    for excluded in ["106", "138", "139", "140", "142", "143", "144", "145", "150", "151", "160", "165", "998"] {
        assert!(!kosdaq_sectors.iter().any(|row| row["code"] == excluded), "{excluded}는 제외돼야 한다");
    }
    assert!(kosdaq_sectors.iter().all(|row| row["partOf"].is_null()));
    let kosdaq_flows = kosdaq["flows"]["value"].as_array().unwrap();
    assert!(kosdaq_flows.iter().any(|row| row["wholeMarket"] == true && row["code"] == "101"));
    assert_eq!(kosdaq_flows.len(), 22);

    let shared_dir = h._tmp.path().join("legacy-shared");
    let legacy_body: server::shared_data::OverviewBody = serde_json::from_value(json!({
        "kospi": {
            "index": null,
            "sectors": {
                "context": {"market": "kospi", "phase": "regular", "receivedAt": at(MONDAY, 10, 0, 0).unix(), "source": "kiwoom"},
                "sectors": {
                    "status": "ok",
                    "value": [
                        {"code": "002", "name": "대형주", "level": 3000.0, "changeRate": 1.0, "tradeValueEok": 50000.0},
                        {"code": "027", "name": "제조", "level": 2000.0, "changeRate": 0.5, "tradeValueEok": 40000.0},
                        {"code": "013", "name": "전기/전자", "level": 3100.0, "changeRate": 1.2, "tradeValueEok": 30000.0},
                        {"code": "024", "name": "증권", "level": 1800.0, "changeRate": 2.1, "tradeValueEok": 2000.0},
                        {"code": "999", "name": "미등록", "level": 100.0, "changeRate": 0.0, "tradeValueEok": 10.0}
                    ]
                },
                "flows": {
                    "status": "ok",
                    "value": [
                        {"code": "001", "name": "종합", "wholeMarket": true, "individualEok": -100, "foreignEok": 80, "institutionEok": 20},
                        {"code": "002", "name": "대형주", "wholeMarket": false, "individualEok": -50, "foreignEok": 40, "institutionEok": 10},
                        {"code": "024", "name": "증권", "wholeMarket": false, "individualEok": 5, "foreignEok": -3, "institutionEok": -2}
                    ]
                }
            },
            "flow": [],
            "turnover": [],
            "streaks": null
        },
        "kosdaq": {"index": null, "sectors": null, "flow": [], "turnover": [], "streaks": null}
    }))
    .unwrap();
    let legacy_header = server::shared_data::Header::new(
        server::shared_data::DataKind::MarketOverview,
        KstDate::new(2026, 11, MONDAY).unwrap(),
        at(MONDAY, 10, 0, 0).unix(),
        at(MONDAY, 10, 0, 0).unix(),
        vec![server::shared_data::SourceKey { key_name: "rest-01".into(), broker: server::shared_data::Broker::Kiwoom }],
    );
    server::shared_data::write_snapshot(&shared_dir, legacy_header, legacy_body).unwrap();
    h.state.shared_data.enable(shared_dir.clone());
    h.state.shared_data.poll_once(&shared_dir).await;

    let legacy_res = h.ok("/api/market-overview/sectors?market=kospi").await;
    let legacy_sectors = legacy_res["sectors"]["value"].as_array().unwrap();
    assert_eq!(legacy_sectors.len(), 2);
    assert_eq!(legacy_sectors[0]["code"], "013");
    assert!(legacy_sectors[0]["partOf"].is_null());
    assert_eq!(legacy_sectors[1]["code"], "024");
    assert_eq!(legacy_sectors[1]["partOf"], "021");
    let legacy_flows = legacy_res["flows"]["value"].as_array().unwrap();
    assert_eq!(legacy_flows.len(), 2);
    assert!(legacy_flows.iter().any(|row| row["wholeMarket"] == true && row["code"] == "001"));
    assert!(legacy_flows.iter().any(|row| row["code"] == "024"));
}

#[tokio::test]
async fn live_market_overview_and_server_mode_respect_weekday_holiday_calendar() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "-10", "+20", "-10")]));

    assert_eq!(h.ok("/api/server-mode").await, json!({"mode": "local", "marketClosedToday": false}));
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "regular");

    let shared_dir = tempfile::tempdir().unwrap();
    let cal = shared_dir.path().join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
    h.state.collector_paths.configure(server::shared_data::CollectorPaths::shared_only(shared_dir.path().to_path_buf()));

    assert_eq!(h.ok("/api/server-mode").await, json!({"mode": "local", "marketClosedToday": true, "closedDays": ["20261109"]}));
    assert_eq!(h.ok("/api/market-overview/index?market=kospi").await["context"]["phase"], "closed");
    assert_eq!(h.ok("/api/market-overview/flow/intraday?market=kospi").await["context"]["phase"], "closed");

    std::fs::write(cal.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261109}]}"#).unwrap();
    assert_eq!(h.ok("/api/server-mode").await, json!({"mode": "local", "marketClosedToday": false, "closedDays": ["20261109"], "openOverrides": ["20261109"]}));
}

#[tokio::test]
async fn flow_card_premarket_uses_confirmed_prior_days_without_failing_when_today_has_no_investor_row() {
    let h = Harness::start(at(MONDAY, 8, 30, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "0"), ("20261106", "8"), ("20261105", "7"), ("20261104", "6"), ("20261103", "5")]));
    let valid = |n: i64| ScriptedReply { status: 200, body: sector_flows(&[("001_AL", "종합(KOSPI)", &format!("{}", n * 10), &format!("-{n}"), "5")]), delay: Duration::ZERO };
    let empty = ScriptedReply { status: 200, body: json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}), delay: Duration::ZERO };
    h.fake.script("ka10051", vec![valid(1), valid(2), valid(3), valid(4), empty]);
    h.fake.respond_with("ka90010", 200, program_days(&[("20261106", "800"), ("20261105", "700"), ("20261104", "600"), ("20261103", "500")]));

    let body = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(body["context"]["phase"], "preMarket");
    assert_eq!(body["investors"]["status"], "ok", "{body}");
    let dates: Vec<&str> = body["investors"]["value"].as_array().unwrap().iter().map(|row| row["date"].as_str().unwrap()).collect();
    assert_eq!(dates, ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);
    let asked: Vec<String> = h.calls("ka10051").iter().map(|c| c.body["base_dt"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, ["20261103", "20261104", "20261105", "20261106"]);
}

#[tokio::test]
async fn flow_card_premarket_fills_full_period_from_confirmed_days_and_regular_omits_unpopulated_today() {
    let h = Harness::start(at(MONDAY, 8, 30, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "0"), ("20261106", "8"), ("20261105", "7"), ("20261104", "6"), ("20261103", "5"), ("20261102", "4")]));
    h.fake.respond_with("ka10051", 200, sector_flows(&[("001_AL", "종합(KOSPI)", "10", "-5", "-5")]));
    h.fake.respond_with("ka90010", 200, program_days(&[("20261106", "800"), ("20261105", "700"), ("20261104", "600"), ("20261103", "500"), ("20261102", "400")]));

    let premarket = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(premarket["investors"]["status"], "ok", "{premarket}");
    let premarket_dates: Vec<&str> = premarket["investors"]["value"].as_array().unwrap().iter().map(|row| row["date"].as_str().unwrap()).collect();
    assert_eq!(premarket_dates, ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);

    h.clock.jump(30 * 60 + 5);
    h.fake.script("ka10051", vec![ScriptedReply { status: 200, body: json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}), delay: Duration::ZERO }]);
    let right_at_open = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(right_at_open["context"]["phase"], "regular");
    assert_eq!(right_at_open["investors"]["status"], "ok", "{right_at_open}");
    let open_dates: Vec<&str> = right_at_open["investors"]["value"].as_array().unwrap().iter().map(|row| row["date"].as_str().unwrap()).collect();
    assert_eq!(open_dates, ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);

    h.clock.jump(60);
    let after_populated = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    let populated_dates: Vec<&str> = after_populated["investors"]["value"].as_array().unwrap().iter().map(|row| row["date"].as_str().unwrap()).collect();
    assert_eq!(populated_dates, ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"]);
}

#[tokio::test]
async fn flow_card_still_fails_with_protocol_when_a_past_confirmed_day_has_no_whole_market_row() {
    let h = Harness::start(at(MONDAY, 10, 0, 0), true).await;
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "9"), ("20261106", "8")]));
    let empty = ScriptedReply { status: 200, body: json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}), delay: Duration::ZERO };
    h.fake.script("ka10051", vec![empty]);
    h.fake.respond_with("ka90010", 200, program_days(&[("20261109", "900"), ("20261106", "800")]));

    let body = h.ok("/api/market-overview/flow?market=kospi&period=5").await;
    assert_eq!(body["investors"]["status"], "failed", "{body}");
    assert_eq!(body["investors"]["error"]["reason"], "protocol", "{body}");
}

#[tokio::test]
async fn index_and_turnover_enrich_premarket_from_nxt_snapshot_without_changing_index_level_or_rate() {
    let h = Harness::start(at(MONDAY, 8, 30, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}));
    h.fake.respond_with("ka20006", 200, index_days(&[("20261109", "0"), ("20261106", "20000000"), ("20261105", "10000000")]));

    let shared = tempfile::tempdir().unwrap();
    h.state.shared_data.enable(shared.path().to_path_buf());
    let obs_day = KstDate::new(2026, 11, MONDAY).unwrap();
    let nxt_as_of = at(MONDAY, 8, 30, 15).unix();
    let header = server::shared_data::Header::new(
        server::shared_data::DataKind::SnapshotNxt,
        obs_day,
        nxt_as_of,
        nxt_as_of,
        vec![server::shared_data::SourceKey { key_name: "rest-01".into(), broker: server::shared_data::Broker::Kiwoom }],
    );
    let nxt_row = |code: &str, current_won: u64, base_won: u64, traded_million_won: u64| server::shared_data::SnapshotRow {
        code: code.to_owned(),
        day: "20261109".to_owned(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 1_000,
        traded_million_won,
        traded_at: Some(nxt_as_of),
    };
    server::shared_data::write_snapshot(
        shared.path(),
        header,
        server::shared_data::SnapshotBody {
            closing: false,
            requested: 3,
            missing: 0,
            stocks: vec![
                nxt_row("005930", 72_000, 70_000, 50_000),
                nxt_row("000660", 190_000, 200_000, 30_000),
                nxt_row("069500", 36_000, 35_000, 10_000),
            ],
            indices: Vec::new(),
        },
    )
    .unwrap();
    h.state.shared_data.poll_once(shared.path()).await;

    let idx = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(idx["context"]["phase"], "preMarket");
    assert_eq!(idx["context"]["receivedAt"], nxt_as_of);
    assert_eq!(idx["index"]["value"]["level"], 6613.59);
    assert_eq!(idx["index"]["value"]["changeRate"], -0.67);
    assert_eq!(idx["index"]["value"]["tradeValueEok"], 900.0);
    assert_eq!(idx["index"]["value"]["breadth"], json!({"rising": 1, "flat": 0, "falling": 1, "upperLimit": null, "lowerLimit": null}));
    assert_eq!(idx["index"]["value"]["basis"], "nxtPreMarket");

    let turnover = h.ok("/api/market-overview/turnover?market=kospi&period=5").await;
    assert_eq!(turnover["basis"], "nxtPreMarket");
    assert_eq!(turnover["days"]["value"], json!([
        {"date": "2026-11-05", "tradeValueEok": 100000.0},
        {"date": "2026-11-06", "tradeValueEok": 200000.0},
        {"date": "2026-11-09", "tradeValueEok": 900.0}
    ]));

    h.fake.respond_with("ka20006", 200, index_days(&[("20261106", "20000000"), ("20261105", "10000000"), ("20261104", "9000000"), ("20261103", "8000000"), ("20261102", "7000000")]));
    let appended = h.ok("/api/market-overview/turnover?market=kospi&period=5").await;
    assert_eq!(appended["basis"], "nxtPreMarket");
    let appended_days = appended["days"]["value"].as_array().unwrap();
    assert_eq!(appended_days.len(), 5);
    assert_eq!(appended_days[0]["date"], "2026-11-03");
    assert_eq!(appended_days[4], json!({"date": "2026-11-09", "tradeValueEok": 900.0}));

    h.clock.jump(30 * 60);
    let regular = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(regular["context"]["phase"], "regular");
    assert!(regular["index"]["value"].get("basis").is_none());
    assert_eq!(regular["index"]["value"]["tradeValueEok"], 134859.76);
}

#[tokio::test]
async fn premarket_index_clears_previous_day_investors_when_shared_overview_board_is_stale() {
    let h = Harness::start(at(MONDAY, 8, 5, 0), true).await;
    let shared = tempfile::tempdir().unwrap();
    h.state.shared_data.enable(shared.path().to_path_buf());

    let friday = KstDate::new(2026, 11, 6).unwrap();
    let monday = KstDate::new(2026, 11, MONDAY).unwrap();
    let fri_as_of = at(6, 15, 30, 0).unix();
    let mon_as_of = at(MONDAY, 8, 5, 0).unix();
    let sources = vec![server::shared_data::SourceKey { key_name: "rest-01".into(), broker: server::shared_data::Broker::Kiwoom }];

    let stale_overview: server::shared_data::OverviewBody = serde_json::from_value(json!({
        "kospi": {
            "index": {
                "context": {"market": "kospi", "phase": "closed", "receivedAt": fri_as_of, "source": "kiwoom"},
                "index": {
                    "status": "ok",
                    "value": {
                        "code": "001",
                        "name": "코스피",
                        "level": 6613.59,
                        "changeRate": -0.67,
                        "breadth": {"rising": 410, "flat": 52, "falling": 498, "upperLimit": 3, "lowerLimit": 0},
                        "tradeValueEok": 134859.76,
                        "volatility": null
                    }
                },
                "investors": {
                    "status": "ok",
                    "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}
                }
            },
            "turnover": [],
            "flow": []
        },
        "kosdaq": {"turnover": [], "flow": []}
    }))
    .unwrap();
    let overview_header = server::shared_data::Header::new(server::shared_data::DataKind::MarketOverview, friday, fri_as_of, fri_as_of, sources.clone());
    server::shared_data::write_snapshot(shared.path(), overview_header, stale_overview).unwrap();
    h.state.shared_data.poll_once(shared.path()).await;

    let before_nxt = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(before_nxt["context"]["phase"], "preMarket");
    assert_eq!(before_nxt["investors"], json!({"status": "ok", "value": null}), "전일 보드의 마감 수급이 장전에 노출되면 안 된다: {before_nxt}");

    let nxt_header = server::shared_data::Header::new(server::shared_data::DataKind::SnapshotNxt, monday, mon_as_of, mon_as_of, sources);
    let nxt_row = |code: &str, current_won: u64, base_won: u64, traded_million_won: u64| server::shared_data::SnapshotRow {
        code: code.to_owned(),
        day: "20261109".to_owned(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 1_000,
        traded_million_won,
        traded_at: Some(mon_as_of),
    };
    server::shared_data::write_snapshot(
        shared.path(),
        nxt_header,
        server::shared_data::SnapshotBody {
            closing: false,
            requested: 2,
            missing: 0,
            stocks: vec![nxt_row("005930", 72_000, 70_000, 50_000), nxt_row("000660", 190_000, 200_000, 30_000)],
            indices: Vec::new(),
        },
    )
    .unwrap();
    h.state.shared_data.poll_once(shared.path()).await;

    let with_nxt = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(with_nxt["context"]["phase"], "preMarket");
    assert_eq!(with_nxt["context"]["receivedAt"], mon_as_of);
    assert_eq!(with_nxt["index"]["value"]["basis"], "nxtPreMarket");
    assert_eq!(with_nxt["index"]["value"]["tradeValueEok"], 800.0);
    assert_eq!(with_nxt["investors"], json!({"status": "ok", "value": null}), "당일 NXT 지표 옆에 전일 마감 수급이 노출되면 안 된다: {with_nxt}");
}

#[tokio::test]
async fn premarket_index_clears_investors_for_today_dated_board_without_nxt_and_when_index_failed() {
    let h = Harness::start(at(MONDAY, 8, 10, 0), true).await;
    let shared = tempfile::tempdir().unwrap();
    h.state.shared_data.enable(shared.path().to_path_buf());

    let monday = KstDate::new(2026, 11, MONDAY).unwrap();
    let mon_as_of = at(MONDAY, 8, 10, 0).unix();
    let sources = vec![server::shared_data::SourceKey { key_name: "kis-01".into(), broker: server::shared_data::Broker::Kis }];

    let today_kis_board: server::shared_data::OverviewBody = serde_json::from_value(json!({
        "kospi": {
            "index": {
                "context": {"market": "kospi", "phase": "preMarket", "receivedAt": mon_as_of, "source": "kis"},
                "index": {
                    "status": "ok",
                    "value": {
                        "code": "0001",
                        "name": "코스피",
                        "level": 2705.38,
                        "changeRate": -0.67,
                        "breadth": {"rising": 410, "flat": 52, "falling": 498, "upperLimit": 3, "lowerLimit": 0},
                        "tradeValueEok": 134859.76,
                        "volatility": null
                    }
                },
                "investors": {
                    "status": "ok",
                    "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}
                }
            },
            "turnover": [],
            "flow": []
        },
        "kosdaq": {
            "index": {
                "context": {"market": "kosdaq", "phase": "preMarket", "receivedAt": mon_as_of, "source": "kis"},
                "index": {
                    "status": "failed",
                    "error": {"code": "kiwoom_unavailable", "message": "지연", "reason": null, "retryAt": null, "manualActionRequired": false, "linkClosure": "not_closed"}
                },
                "investors": {
                    "status": "ok",
                    "value": {"individualEok": -100, "foreignEok": 60, "institutionEok": 40}
                }
            },
            "turnover": [],
            "flow": []
        }
    }))
    .unwrap();
    let header = server::shared_data::Header::new(server::shared_data::DataKind::MarketOverview, monday, mon_as_of, mon_as_of, sources);
    server::shared_data::write_snapshot(shared.path(), header, today_kis_board).unwrap();
    h.state.shared_data.poll_once(shared.path()).await;

    let kospi = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(kospi["context"]["phase"], "preMarket");
    assert_eq!(kospi["investors"], json!({"status": "ok", "value": null}), "{kospi}");

    let kosdaq = h.ok("/api/market-overview/index?market=kosdaq").await;
    assert_eq!(kosdaq["context"]["phase"], "preMarket");
    assert_eq!(kosdaq["index"]["status"], "failed");
    assert_eq!(kosdaq["investors"], json!({"status": "ok", "value": null}), "{kosdaq}");
}

#[tokio::test]
async fn premarket_index_clears_previous_krx_breadth_when_nxt_has_only_etf_trades() {
    let h = Harness::start(at(MONDAY, 8, 30, 0), true).await;
    h.fake.respond_with("ka20003", 200, all_indices(("001", "종합(KOSPI)")));
    h.fake.respond_with("ka10051", 200, json!({"inds_netprps": [], "return_code": 0, "return_msg": "정상"}));

    let shared = tempfile::tempdir().unwrap();
    h.state.shared_data.enable(shared.path().to_path_buf());
    let obs_day = KstDate::new(2026, 11, MONDAY).unwrap();
    let nxt_as_of = at(MONDAY, 8, 30, 15).unix();
    let header = server::shared_data::Header::new(
        server::shared_data::DataKind::SnapshotNxt,
        obs_day,
        nxt_as_of,
        nxt_as_of,
        vec![server::shared_data::SourceKey { key_name: "rest-01".into(), broker: server::shared_data::Broker::Kiwoom }],
    );
    let etf_row = server::shared_data::SnapshotRow {
        code: "069500".to_owned(),
        day: "20261109".to_owned(),
        current_won: 36_000,
        base_won: 35_000,
        open_won: 35_000,
        high_won: 36_000,
        low_won: 35_000,
        volume: 1_000,
        traded_million_won: 10_000,
        traded_at: Some(nxt_as_of),
    };
    server::shared_data::write_snapshot(
        shared.path(),
        header,
        server::shared_data::SnapshotBody {
            closing: false,
            requested: 1,
            missing: 0,
            stocks: vec![etf_row],
            indices: Vec::new(),
        },
    )
    .unwrap();
    h.state.shared_data.poll_once(shared.path()).await;

    let idx = h.ok("/api/market-overview/index?market=kospi").await;
    assert_eq!(idx["context"]["phase"], "preMarket");
    assert_eq!(idx["index"]["value"]["basis"], "nxtPreMarket");
    assert_eq!(idx["index"]["value"]["tradeValueEok"], 100.0);
    assert_eq!(
        idx["index"]["value"]["breadth"],
        json!({"rising": null, "flat": null, "falling": null, "upperLimit": null, "lowerLimit": null}),
        "{idx}"
    );
}
