use crate::support;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, KstTime, Market, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{self, Excludes, Ranking, RankingMarket, Venue};
use server::app::{ApplicationInputs, application};
use market_time::Clock;
use server::config::Secret;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::market_source::rankings::condition_key;
use server::shared_data::{Broker, ConditionEntry, ConditionState, DataKind, Header, IntradayThemesBody, MarketFeaturedBody, MarketNetLeadersBody, OverviewBody, RankingsPartBody, ReceivedRanking, SAMPLES_FOLDER, SharedRankingRow, SnapshotBody, SnapshotRow, SourceKey, data_path, part_path, write_snapshot_at};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const KEEP_ALL: Excludes = Excludes { etf_etn: false, preferred: false };
const HIDE_ETF_ETN: Excludes = Excludes { etf_etn: true, preferred: false };
const DAY: &str = "20261109";
const RECEIVED_AT: i64 = 1_792_000_000;

fn monday(h: u32, m: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::hms(h, m, 0).unwrap())
}

struct Harness {
    fake: ScriptedTransport,
    state: Arc<AppState>,
    operator: Router,
    public: Router,
    shared: PathBuf,
    clock: Clock,
    tmp: tempfile::TempDir,
}

impl Harness {
    async fn start(shared_dir: bool) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::fake(monday(10, 0));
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
        rest.set_access(Access::Open);
        let shared = tmp.path().join("shared");
        if shared_dir {
            state.shared_data.enable(shared.clone());
        }
        let operator = router(state.clone());
        let public = crate::shared_front::routes(state.clone());
        Harness { fake, state, operator, public, shared, clock, tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    fn kiwoom_calls(&self) -> Vec<String> {
        self.fake.calls().into_iter().map(|call| call.api_id).filter(|id| id != "au10001").collect()
    }

    async fn through(app: &Router, request: Request<Body>) -> (u16, Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }

    async fn rank(&self, app: &Router, ranking: Ranking, pages: u8) -> (u16, Value) {
        let body = json!({"ranking": serde_json::to_value(ranking).unwrap(), "pages": pages, "trigger": "user"});
        Harness::through(app, Request::post("/api/rankings").header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()).await
    }

    async fn get(&self, app: &Router, path: &str) -> (u16, Value) {
        Harness::through(app, Request::get(path).body(Body::empty()).unwrap()).await
    }
}

fn trade_amount(excludes: Excludes) -> Ranking {
    Ranking::TradeAmount { market: RankingMarket::All, venue: Venue::Combined, excludes, exclude_managed: false }
}

fn gainers() -> Ranking {
    Ranking::Gainers { market: RankingMarket::All, venue: Venue::Combined, include_limit: true, min_trade_amount: api::MinTradeAmount::Any, excludes: KEEP_ALL, exclude_managed: false }
}

fn losers() -> Ranking {
    Ranking::Losers { market: RankingMarket::All, venue: Venue::Combined, include_limit: true, min_trade_amount: api::MinTradeAmount::Any, excludes: KEEP_ALL, exclude_managed: false }
}

fn row(code: &str) -> SharedRankingRow {
    serde_json::from_value(json!({"code": code, "name": format!("판{code}"), "price": 1000, "changeRate": 0.5, "figures": {"kind": "tradeAmount", "tradeAmount": 7, "volume": 3, "placesGained": null}})).unwrap()
}

const CODES: [&str; 10] = ["005930", "069500", "000660", "111111", "222222", "333333", "444444", "555555", "666666", "777777"];

fn received(page_rows: Vec<u32>, end: bool, at: i64) -> ReceivedRanking {
    let pages = u8::try_from(page_rows.len()).unwrap();
    let count = page_rows.iter().sum::<u32>() as usize;
    ReceivedRanking { rows: CODES.iter().cycle().take(count).map(|code| row(code)).collect(), pages, end, limited: false, received_at: at, broker: Broker::Kiwoom, page_rows }
}

fn entry(ranking: &Ranking, state: ConditionState, last: Option<ReceivedRanking>) -> ConditionEntry {
    ConditionEntry { key: condition_key(ranking), state, last }
}

fn write_rankings(dir: &Path, conditions: Vec<ConditionEntry>) {
    let header = Header::new(DataKind::Rankings, KstDate::parse_yyyymmdd(DAY).unwrap(), RECEIVED_AT, RECEIVED_AT, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(part_path(dir, DAY, "rest-01"), header, RankingsPartBody { period_secs: 10, pages: 5, conditions }).unwrap();
}

fn headers(next: Option<&str>) -> Value {
    match next {
        Some(key) => json!({"cont-yn": "Y", "next-key": key}),
        None => json!({"cont-yn": "N", "next-key": ""}),
    }
}

fn script_trade_amount(fake: &ScriptedTransport) {
    let rows = [json!({"stk_cd": "005930", "stk_nm": "키움", "now_rank": "1", "pred_rank": "1", "cur_prc": "1000", "flu_rt": "0.5", "now_trde_qty": "10", "trde_prica": "1"})];
    fake.respond_with("ka10032", 200, json!({"_headers": headers(None), "trde_prica_upper": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"}));
}

fn codes_of(page: &Value) -> Vec<&str> {
    page["rows"].as_array().unwrap().iter().map(|row| row["code"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn a_prepared_condition_is_answered_from_the_board_for_every_page_count_up_to_the_boards() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), ConditionState::Ready, Some(received(vec![2, 2, 2, 2, 2], false, RECEIVED_AT)))]);
    h.poll().await;
    for (pages, rows) in [(1u8, 2usize), (2, 4), (5, 10)] {
        let (status, page) = h.rank(&h.operator, trade_amount(KEEP_ALL), pages).await;
        assert_eq!(status, 200, "{page}");
        assert_eq!((page["pages"].as_u64(), page["rows"].as_array().unwrap().len(), page["end"].as_bool(), page["limited"].as_bool()), (Some(u64::from(pages)), rows, Some(false), Some(false)), "{pages}쪽: {page}");
        assert_eq!((page["fetchedAt"].as_i64(), page["source"].as_str(), page["hidden"].as_u64()), (Some(RECEIVED_AT), Some("kiwoom"), Some(0)));
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new(), "판에 있는 조건은 키움을 부르지 않는다");
}

#[tokio::test]
async fn exclude_options_and_hidden_are_applied_by_the_server_on_the_boards_rows() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), ConditionState::Ready, Some(received(vec![2, 2, 2, 2, 2], false, RECEIVED_AT)))]);
    h.poll().await;
    let (_, shown) = h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((codes_of(&shown), shown["hidden"].as_u64()), (vec!["005930", "069500"], Some(0)));
    let (status, hidden) = h.rank(&h.operator, trade_amount(HIDE_ETF_ETN), 1).await;
    assert_eq!(status, 200, "{hidden}");
    assert_eq!((codes_of(&hidden), hidden["hidden"].as_u64(), hidden["rows"][0]["rank"].as_u64()), (vec!["005930"], Some(1), Some(1)));
    assert_eq!(hidden["fetchedAt"].as_i64(), Some(RECEIVED_AT));
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn a_list_that_ended_before_the_boards_pages_answers_end_for_every_larger_request() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), ConditionState::Ready, Some(received(vec![3, 2], true, RECEIVED_AT)))]);
    h.poll().await;
    let (_, page) = h.rank(&h.operator, trade_amount(KEEP_ALL), 5).await;
    assert_eq!((page["pages"].as_u64(), page["rows"].as_array().unwrap().len(), page["end"].as_bool()), (Some(2), 5, Some(true)));
    let (_, first) = h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((first["pages"].as_u64(), first["rows"].as_array().unwrap().len(), first["end"].as_bool()), (Some(1), 3, Some(false)));
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn a_condition_missing_from_the_board_calls_kiwoom_on_the_operator_listener_and_is_not_prepared_on_the_public_one() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&gainers(), ConditionState::Ready, Some(received(vec![2], false, RECEIVED_AT)))]);
    h.poll().await;
    let (status, body) = h.rank(&h.public, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{body}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new(), "공개 리스너는 키움을 부르지 않는다");
    script_trade_amount(&h.fake);
    let (status, page) = h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, codes_of(&page)), (200, vec!["005930"]), "{page}");
    assert_eq!(h.kiwoom_calls(), vec!["ka10032".to_owned()]);
}

#[tokio::test]
async fn more_pages_than_the_board_holds_calls_kiwoom_on_the_operator_listener_and_is_not_prepared_on_the_public_one() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), ConditionState::Ready, Some(received(vec![2, 2, 2, 2, 2], false, RECEIVED_AT)))]);
    h.poll().await;
    let (status, body) = h.rank(&h.public, trade_amount(KEEP_ALL), 6).await;
    assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{body}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
    script_trade_amount(&h.fake);
    let (status, page) = h.rank(&h.operator, trade_amount(KEEP_ALL), 6).await;
    assert_eq!((status, page["fetchedAt"].as_i64().is_some_and(|at| at != RECEIVED_AT)), (200, true), "{page}");
    assert_eq!(h.kiwoom_calls(), vec!["ka10032".to_owned()]);
}

#[tokio::test]
async fn before_the_daemon_wrote_anything_the_public_listener_is_not_prepared_and_the_operator_listener_calls_kiwoom() {
    let h = Harness::start(true).await;
    h.poll().await;
    let (status, body) = h.rank(&h.public, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{body}");
    script_trade_amount(&h.fake);
    assert_eq!(h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await.0, 200);
    assert_eq!(h.kiwoom_calls(), vec!["ka10032".to_owned()]);
}

#[tokio::test]
async fn a_condition_the_daemon_marked_unavailable_gets_the_closed_unsupported_reason_on_both_listeners() {
    let h = Harness::start(true).await;
    write_rankings(&h.shared, vec![entry(&losers(), ConditionState::Unavailable, None)]);
    h.poll().await;
    for app in [&h.operator, &h.public] {
        let (status, body) = h.rank(app, losers(), 1).await;
        assert_eq!((status, body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (400, Some("bad_request"), Some("unsupported_by_source")), "{body}");
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn a_failed_condition_keeps_answering_with_its_previous_value_and_without_one_says_the_collector_failed() {
    let h = Harness::start(true).await;
    let failed = ConditionState::Failed { at: RECEIVED_AT + 10, message: "연속조회 키가 되풀이됐다".into() };
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), failed.clone(), Some(received(vec![2, 2, 2, 2, 2], false, RECEIVED_AT))), entry(&gainers(), failed, None)]);
    h.poll().await;
    let (status, page) = h.rank(&h.public, trade_amount(KEEP_ALL), 2).await;
    assert_eq!((status, page["fetchedAt"].as_i64()), (200, Some(RECEIVED_AT)), "{page}");
    let (status, body) = h.rank(&h.public, gainers(), 1).await;
    assert_eq!((status, body["error"]["code"].as_str()), (503, Some("collector_unavailable")), "{body}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn without_the_variable_the_operator_listener_calls_kiwoom_while_public_stays_not_prepared() {
    let h = Harness::start(false).await;
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), ConditionState::Ready, Some(received(vec![2], false, RECEIVED_AT)))]);
    h.poll().await;
    let (status, body) = h.rank(&h.public, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{body}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
    script_trade_amount(&h.fake);
    let (status, page) = h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, codes_of(&page)), (200, vec!["005930"]), "{page}");
    assert_eq!(h.kiwoom_calls(), vec!["ka10032".to_owned()]);
}

fn context(market: &str) -> Value {
    json!({"market": market, "phase": "regular", "receivedAt": RECEIVED_AT, "source": "kiwoom"})
}

fn ok(value: Value) -> Value {
    json!({"status": "ok", "value": value})
}

fn index_card(market: &str, level: f64) -> Value {
    json!({"context": context(market), "index": ok(json!({"code": "001", "name": "종합", "level": level, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null}))})
}

fn index_card_with_investors(market: &str, level: f64) -> Value {
    json!({
        "context": context(market),
        "index": ok(json!({"code": "001", "name": "종합", "level": level, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null})),
        "investors": ok(json!({"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}))
    })
}

fn sectors_card(market: &str) -> Value {
    let code = if market == "kosdaq" { "124" } else { "013" };
    json!({"context": context(market), "sectors": ok(json!([{"code": code, "name": "전기전자", "level": 1.0, "changeRate": 2.0, "tradeValueEok": 3.0, "partOf": null}])), "flows": ok(json!([{"code": code, "name": "전기전자", "wholeMarket": false, "individualEok": 1, "foreignEok": 2, "institutionEok": 3}]))})
}

fn flow_card(market: &str, period: &str, individual: i64) -> Value {
    json!({"context": context(market), "period": period, "investors": ok(json!([{"date": "2026-11-06", "individualEok": individual, "foreignEok": 2, "institutionEok": 3}])), "program": ok(json!([{"date": "2026-11-06", "arbitrageEok": 1.0, "nonArbitrageEok": 2.0, "totalEok": 3.0}]))})
}

fn turnover_card(market: &str, period: &str, value: f64) -> Value {
    json!({"context": context(market), "period": period, "days": ok(json!([{"date": "2026-11-06", "tradeValueEok": value}]))})
}

fn streaks_card(market: &str) -> Value {
    let board = json!({"foreign": [{"code": "005930", "name": "삼성전자", "days": 3, "netEok": 1.0, "netShares": 10, "periodChangeRate": 0.1}], "institution": []});
    json!({"context": context(market), "buying": ok(board), "selling": ok(json!({"foreign": [], "institution": []}))})
}

fn market_cards(market: &str, level: f64) -> Value {
    json!({
        "index": index_card(market, level),
        "sectors": sectors_card(market),
        "flow": [flow_card(market, "5", 5), flow_card(market, "20", 20), flow_card(market, "60", 60)],
        "turnover": [turnover_card(market, "5", 5.0), turnover_card(market, "20", 20.0), turnover_card(market, "60", 60.0)],
        "streaks": streaks_card(market),
    })
}

fn write_overview(dir: &Path, body: Value) {
    let body: OverviewBody = serde_json::from_value(body).unwrap();
    let header = Header::new(DataKind::MarketOverview, KstDate::parse_yyyymmdd(DAY).unwrap(), RECEIVED_AT, RECEIVED_AT, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir, DataKind::MarketOverview, DAY, "json"), header, body).unwrap();
}

#[tokio::test]
async fn the_six_market_overview_cards_come_from_the_board_with_zero_kiwoom_calls() {
    let h = Harness::start(true).await;
    write_overview(&h.shared, json!({"kospi": market_cards("kospi", 2500.0), "kosdaq": market_cards("kosdaq", 800.0)}));
    h.poll().await;
    for app in [&h.operator, &h.public] {
        for (market, level) in [("kospi", 2500.0), ("kosdaq", 800.0)] {
            assert_eq!(h.get(app, &format!("/api/market-overview/index?market={market}")).await, (200, index_card(market, level)));
            assert_eq!(h.get(app, &format!("/api/market-overview/sectors?market={market}")).await, (200, sectors_card(market)));
            assert_eq!(h.get(app, &format!("/api/market-overview/streaks?market={market}")).await, (200, streaks_card(market)));
            for (period, individual, value) in [("5", 5, 5.0), ("20", 20, 20.0), ("60", 60, 60.0)] {
                assert_eq!(h.get(app, &format!("/api/market-overview/flow?market={market}&period={period}")).await, (200, flow_card(market, period, individual)));
                assert_eq!(h.get(app, &format!("/api/market-overview/turnover?market={market}&period={period}")).await, (200, turnover_card(market, period, value)));
            }
        }
        let (_, default_period) = h.get(app, "/api/market-overview/flow?market=kospi").await;
        assert_eq!(default_period["period"], "20");
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    let mut with_investors = market_cards("kospi", 2500.0);
    with_investors["index"] = index_card_with_investors("kospi", 2500.0);
    write_overview(&h.shared, json!({"kospi": with_investors, "kosdaq": market_cards("kosdaq", 800.0)}));
    h.poll().await;
    for app in [&h.operator, &h.public] {
        assert_eq!(h.get(app, "/api/market-overview/index?market=kospi").await, (200, index_card_with_investors("kospi", 2500.0)));
        assert_eq!(h.get(app, "/api/market-overview/index?market=kosdaq").await, (200, index_card("kosdaq", 800.0)));
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn a_failed_part_inside_a_card_fails_only_that_part_and_a_card_the_daemon_has_not_made_is_not_prepared() {
    let h = Harness::start(true).await;
    let mut kospi = market_cards("kospi", 2500.0);
    let error = json!({"code": "kiwoom_unavailable", "message": "키움 조회에 실패했습니다", "reason": "kiwoom_error", "retryAt": null, "manualActionRequired": false});
    kospi["index"]["index"] = json!({"status": "failed", "error": error});
    kospi["sectors"] = Value::Null;
    write_overview(&h.shared, json!({"kospi": kospi, "kosdaq": market_cards("kosdaq", 800.0)}));
    h.poll().await;
    let (status, index) = h.get(&h.operator, "/api/market-overview/index?market=kospi").await;
    assert_eq!((status, index["index"]["status"].as_str(), index["context"]["receivedAt"].as_i64()), (200, Some("failed"), Some(RECEIVED_AT)), "{index}");
    assert_eq!(index["index"]["error"]["code"], "kiwoom_unavailable");
    assert_eq!(h.get(&h.operator, "/api/market-overview/flow?market=kospi&period=5").await, (200, flow_card("kospi", "5", 5)));
    let (status, missing) = h.get(&h.public, "/api/market-overview/sectors?market=kospi").await;
    assert_eq!((status, missing["error"]["code"].as_str()), (404, Some("not_prepared")), "{missing}");
    assert_eq!(h.get(&h.operator, "/api/market-overview/sectors?market=kosdaq").await.0, 200);
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

fn script_market_index(fake: &ScriptedTransport) {
    fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {
                    "stk_cd": "001",
                    "stk_nm": "종합(KOSPI)",
                    "cur_prc": "2650.00",
                    "flu_rt": "+1.25",
                    "rising": "450",
                    "stdns": "50",
                    "fall": "300",
                    "upl": "3",
                    "lst": "1",
                    "trde_prica": "950000"
                }
            ],
            "return_code": 0,
            "return_msg": "정상적으로 처리되었습니다"
        }),
    );
    fake.respond_with(
        "ka10051",
        200,
        json!({
            "inds_netprps": [{"inds_cd": "001_AL", "inds_nm": "종합(KOSPI)", "cur_prc": "+265000", "flu_rt": "125", "ind_netprps": "-8787", "frgnr_netprps": "+6473", "orgn_netprps": "+1893"}],
            "return_code": 0,
            "return_msg": "정상적으로 처리되었습니다"
        }),
    );
}

#[tokio::test]
async fn long_periods_put_the_older_ledger_days_in_front_of_the_shared_sixty_day_card() {
    let h = Harness::start(true).await;
    write_overview(&h.shared, json!({"kospi": market_cards("kospi", 2500.0), "kosdaq": market_cards("kosdaq", 800.0)}));
    let ledger = [
        json!({"day": "2026-11-04", "market": "kospi", "investors": {"individual_eok": 4, "foreign_eok": 0, "institution_eok": 0}, "trade_value_eok": 4.0}),
        json!({"day": "2026-11-05", "market": "kospi", "investors": {"individual_eok": 5, "foreign_eok": 0, "institution_eok": 0}, "trade_value_eok": 5.0}),
        json!({"day": "2026-11-06", "market": "kospi", "investors": {"individual_eok": 999, "foreign_eok": 0, "institution_eok": 0}, "trade_value_eok": 999.0}),
        json!({"day": "2026-11-05", "market": "kosdaq", "trade_value_eok": 7.0}),
    ];
    let folder = h.shared.join("market-flow-days");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("days.jsonl"), ledger.iter().map(|line| format!("{line}\n")).collect::<String>()).unwrap();
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, turnover) = h.get(app, "/api/market-overview/turnover?market=kospi&period=1y").await;
        assert_eq!(status, 200, "{turnover}");
        assert_eq!(turnover["period"], "1y");
        assert_eq!(turnover["days"]["value"], json!([{"date": "2026-11-04", "tradeValueEok": 4.0}, {"date": "2026-11-05", "tradeValueEok": 5.0}, {"date": "2026-11-06", "tradeValueEok": 60.0}]));
        let (status, flow) = h.get(app, "/api/market-overview/flow?market=kospi&period=3y").await;
        assert_eq!(status, 200, "{flow}");
        assert_eq!(flow["period"], "3y");
        let investors: Vec<(&str, i64)> = flow["investors"]["value"].as_array().unwrap().iter().map(|row| (row["date"].as_str().unwrap(), row["individualEok"].as_i64().unwrap())).collect();
        assert_eq!(investors, vec![("2026-11-04", 4), ("2026-11-05", 5), ("2026-11-06", 60)]);
        let (_, kosdaq) = h.get(app, "/api/market-overview/turnover?market=kosdaq&period=120").await;
        assert_eq!(kosdaq["days"]["value"], json!([{"date": "2026-11-05", "tradeValueEok": 7.0}, {"date": "2026-11-06", "tradeValueEok": 60.0}]));
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn the_credit_card_reads_the_credit_ledger_on_both_servers() {
    let h = Harness::start(true).await;
    h.poll().await;
    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/credit?market=kospi").await;
        assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{body}");
    }
    let folder = h.shared.join("market-credit-days");
    std::fs::create_dir_all(&folder).unwrap();
    let ledger = [
        json!({"day": "2026-11-04", "market": "kospi", "balance_eok": 190_000}),
        json!({"day": "2026-11-05", "market": "kospi", "balance_eok": 191_000}),
        json!({"day": "2026-11-05", "market": "kosdaq", "balance_eok": 61_000}),
    ];
    std::fs::write(folder.join("days.jsonl"), ledger.iter().map(|line| format!("{line}\n")).collect::<String>()).unwrap();
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/credit?market=kospi&period=3y").await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body, json!({"market": "kospi", "period": "3y", "days": [{"date": "2026-11-04", "balanceEok": 190_000}, {"date": "2026-11-05", "balanceEok": 191_000}]}));
        let (_, kosdaq) = h.get(app, "/api/market-overview/credit?market=kosdaq").await;
        assert_eq!(kosdaq["period"], "20");
        assert_eq!(kosdaq["days"], json!([{"date": "2026-11-05", "balanceEok": 61_000}]));
        let (status, _) = h.get(app, "/api/market-overview/credit?market=kospi&period=7").await;
        assert_eq!(status, 400);
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn before_the_daemon_wrote_the_overview_public_is_not_prepared_and_operator_falls_back_to_kiwoom() {
    let h = Harness::start(true).await;
    h.poll().await;
    for path in [
        "/api/market-overview/index?market=kospi",
        "/api/market-overview/sectors?market=kospi",
        "/api/market-overview/flow?market=kospi&period=20",
        "/api/market-overview/turnover?market=kospi&period=20",
        "/api/market-overview/streaks?market=kospi",
    ] {
        let (status, body) = h.get(&h.public, path).await;
        assert_eq!((status, body["error"]["code"].as_str()), (404, Some("not_prepared")), "{path}: {body}");
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    script_market_index(&h.fake);
    let (status, body) = h.get(&h.operator, "/api/market-overview/index?market=kospi").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["index"]["status"], "ok", "{body}");
    assert_eq!(body["index"]["value"]["level"], 2650.0);
    assert_eq!(body["index"]["value"]["changeRate"], 1.25);
    assert_eq!(body["investors"], json!({"status": "ok", "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}}));
    let mut calls = h.kiwoom_calls();
    calls.sort();
    assert_eq!(calls, vec!["ka10051".to_owned(), "ka20003".to_owned()]);
}

fn sample_line(at: KstTime, market: &str, value: Value) -> String {
    json!({"at": at.unix(), "received_at": at.unix() + 3, "market": market, "value": value}).to_string()
}

fn write_samples(dir: &Path, day: &str, lines: &[String], torn: Option<&str>) {
    let folder = dir.join(SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let mut text = lines.iter().map(|line| format!("{line}\n")).collect::<String>();
    text.push_str(torn.unwrap_or(""));
    std::fs::write(folder.join(format!("{day}.jsonl")), text).unwrap();
}

#[tokio::test]
async fn intraday_flow_is_read_from_the_days_sample_file_and_skips_a_torn_last_line() {
    let h = Harness::start(true).await;
    write_overview(&h.shared, json!({"kospi": market_cards("kospi", 2500.0), "kosdaq": market_cards("kosdaq", 800.0)}));
    let investors = |individual: i64| json!({"kind": "investors", "individual_eok": individual, "foreign_eok": 2, "institution_eok": 3});
    let program = json!({"kind": "program", "total_million_won": 250});
    write_samples(
        &h.shared,
        DAY,
        &[sample_line(monday(9, 1), "kospi", investors(10)), sample_line(monday(9, 1), "kospi", program), sample_line(monday(9, 2), "kospi", investors(11)), sample_line(monday(9, 1), "kosdaq", investors(99))],
        Some("{\"at\": 17"),
    );
    h.poll().await;
    let (status, flow) = h.get(&h.operator, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{flow}");
    let at = |time: KstTime| time.unix();
    assert_eq!(
        flow["points"],
        json!([
            {"at": at(monday(9, 1)), "individualEok": 10, "foreignEok": 2, "institutionEok": 3, "programEok": 2.5},
            {"at": at(monday(9, 2)), "individualEok": 11, "foreignEok": 2, "institutionEok": 3, "programEok": null},
        ])
    );
    assert_eq!((flow["day"].as_str(), flow["context"]["receivedAt"].as_i64(), flow["context"]["source"].as_str()), (Some("2026-11-09"), Some(at(monday(9, 2)) + 3), Some("kiwoom")));
    let (_, kosdaq) = h.get(&h.public, "/api/market-overview/flow/intraday?market=kosdaq").await;
    assert_eq!(kosdaq["points"].as_array().unwrap().len(), 1);
    write_samples(&h.shared, DAY, &[sample_line(monday(9, 1), "kospi", investors(10)), sample_line(monday(9, 3), "kospi", investors(12))], None);
    h.poll().await;
    let (_, grown) = h.get(&h.operator, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(grown["points"].as_array().unwrap().len(), 2, "{grown}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn a_sample_file_of_another_day_gives_no_points() {
    let h = Harness::start(true).await;
    let fri_at = KstTime::from_kst_civil(KstDate::new(2026, 11, 6).unwrap(), TimeOfDay::hms(9, 1, 0).unwrap());
    write_samples(&h.shared, "20261106", &[sample_line(fri_at, "kospi", json!({"kind": "investors", "individual_eok": 1, "foreign_eok": 2, "institution_eok": 3}))], None);
    h.poll().await;
    let (status, flow) = h.get(&h.operator, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{flow}");
    assert_eq!(flow["day"], "2026-11-06", "{flow}");
    assert_eq!(flow["snapshotDay"], "2026-11-06", "{flow}");
    assert_eq!(
        flow["points"],
        json!([{"at": fri_at.unix(), "individualEok": 1, "foreignEok": 2, "institutionEok": 3, "programEok": null}]),
        "{flow}"
    );

    let future = Harness::start(true).await;
    let tue_at = KstTime::from_kst_civil(KstDate::new(2026, 11, 10).unwrap(), TimeOfDay::hms(9, 1, 0).unwrap());
    write_samples(&future.shared, "20261110", &[sample_line(tue_at, "kospi", json!({"kind": "investors", "individual_eok": 1, "foreign_eok": 2, "institution_eok": 3}))], None);
    future.poll().await;
    let (status, future_flow) = future.get(&future.operator, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!((status, future_flow["points"].clone(), future_flow.get("snapshotDay")), (200, json!([]), None), "{future_flow}");
}

async fn requests_after_a_sampling_minute(shared_dir: bool, with_todays_shared_samples: bool) -> (usize, Harness) {
    let h = Harness::start(shared_dir).await;
    if with_todays_shared_samples {
        write_samples(&h.shared, DAY, &[sample_line(monday(9, 1), "kospi", json!({"kind": "investors", "individual_eok": 1, "foreign_eok": 2, "institution_eok": 3}))], None);
        h.poll().await;
    }
    tokio::time::pause();
    h.fake.respond_with(
        "ka10051",
        200,
        json!({
            "inds_netprps": [{"inds_cd": "001_AL", "inds_nm": "종합(KOSPI)", "cur_prc": "+265000", "flu_rt": "125", "ind_netprps": "+10", "frgnr_netprps": "+20", "orgn_netprps": "-30"}],
            "return_code": 0,
            "return_msg": "ok"
        }),
    );
    h.fake.respond_with("ka90005", 200, json!({"prm_trde_trnsn": [], "return_code": 0, "return_msg": "ok"}));
    let samples = h.tmp.path().join("own-samples");
    let sampler = server::market_overview::start(h.state.clone(), samples);
    tokio::time::sleep(Duration::from_millis(50)).await;
    h.clock.jump(60);
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    sampler.abort();
    let count = h.fake.requests();
    (count, h)
}

#[tokio::test]
async fn the_server_sampler_skips_when_shared_market_samples_for_today_are_ready() {
    let (requests, _) = requests_after_a_sampling_minute(true, true).await;
    assert_eq!(requests, 0);
}

#[tokio::test]
async fn the_server_sampler_falls_back_when_shared_dir_is_set_without_todays_samples() {
    let (requests, h) = requests_after_a_sampling_minute(true, false).await;
    assert!(requests > 0);
    let (status, pub_flow) = h.get(&h.public, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{pub_flow}");
    assert_eq!(pub_flow["points"], json!([]), "{pub_flow}");
    let (status, op_flow) = h.get(&h.operator, "/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{op_flow}");
    assert_eq!(op_flow["points"].as_array().unwrap().len(), 1, "{op_flow}");
    assert_eq!(op_flow["points"][0]["individualEok"], 10);
    assert!(op_flow.get("snapshotDay").is_none(), "{op_flow}");
}

#[tokio::test]
async fn the_server_sampler_runs_as_before_without_the_variable() {
    let (requests, _) = requests_after_a_sampling_minute(false, false).await;
    assert!(requests > 0);
}

#[tokio::test]
async fn a_failed_condition_without_a_previous_value_falls_back_to_kiwoom_only_on_the_operator_listener() {
    let h = Harness::start(true).await;
    let failed = ConditionState::Failed { at: RECEIVED_AT + 10, message: "연속조회 키가 되풀이됐다".into() };
    write_rankings(&h.shared, vec![entry(&trade_amount(KEEP_ALL), failed, None)]);
    h.poll().await;
    let (status, body) = h.rank(&h.public, trade_amount(KEEP_ALL), 1).await;
    assert_eq!((status, body["error"]["code"].as_str()), (503, Some("collector_unavailable")), "{body}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
    script_trade_amount(&h.fake);
    let (status, body) = h.rank(&h.operator, trade_amount(KEEP_ALL), 1).await;
    assert_eq!(status, 200, "{body}");
    assert!(h.kiwoom_calls().iter().any(|id| id == "ka10032"), "{:?}", h.kiwoom_calls());
}

#[tokio::test]
async fn shared_overview_sectors_filters_bundles_on_public_and_shared_reads() {
    let h = Harness::start(true).await;
    let kospi_sectors = json!({
        "context": context("kospi"),
        "sectors": ok(json!([
            {"code": "002", "name": "대형주", "level": 3000.0, "changeRate": 1.0, "tradeValueEok": 50000.0},
            {"code": "027", "name": "제조", "level": 2000.0, "changeRate": 0.5, "tradeValueEok": 40000.0},
            {"code": "013", "name": "전기/전자", "level": 3100.0, "changeRate": 1.2, "tradeValueEok": 30000.0},
            {"code": "024", "name": "증권", "level": 1800.0, "changeRate": 2.1, "tradeValueEok": 2000.0}
        ])),
        "flows": ok(json!([
            {"code": "001", "name": "종합", "wholeMarket": true, "individualEok": -100, "foreignEok": 80, "institutionEok": 20},
            {"code": "002", "name": "대형주", "wholeMarket": false, "individualEok": -50, "foreignEok": 40, "institutionEok": 10},
            {"code": "024", "name": "증권", "wholeMarket": false, "individualEok": 5, "foreignEok": -3, "institutionEok": -2}
        ]))
    });
    let kosdaq_sectors = json!({
        "context": context("kosdaq"),
        "sectors": ok(json!([
            {"code": "106", "name": "제조", "level": 900.0, "changeRate": 0.4, "tradeValueEok": 10000.0},
            {"code": "124", "name": "전기/전자", "level": 800.0, "changeRate": 1.5, "tradeValueEok": 8000.0}
        ])),
        "flows": ok(json!([
            {"code": "101", "name": "종합", "wholeMarket": true, "individualEok": 10, "foreignEok": -5, "institutionEok": -5},
            {"code": "106", "name": "제조", "wholeMarket": false, "individualEok": 4, "foreignEok": -2, "institutionEok": -2},
            {"code": "124", "name": "전기/전자", "wholeMarket": false, "individualEok": 6, "foreignEok": -3, "institutionEok": -3}
        ]))
    });
    let mut kospi = market_cards("kospi", 2500.0);
    kospi["sectors"] = kospi_sectors;
    let mut kosdaq = market_cards("kosdaq", 800.0);
    kosdaq["sectors"] = kosdaq_sectors;
    write_overview(&h.shared, json!({"kospi": kospi, "kosdaq": kosdaq}));
    h.poll().await;

    let (status, pub_kospi) = h.get(&h.public, "/api/market-overview/sectors?market=kospi").await;
    assert_eq!(status, 200, "{pub_kospi}");
    let pub_codes: Vec<(&str, Option<&str>)> = pub_kospi["sectors"]["value"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["code"].as_str().unwrap(), row["partOf"].as_str()))
        .collect();
    assert_eq!(pub_codes, vec![("013", None), ("024", Some("021"))]);
    assert_eq!(pub_kospi["flows"]["value"].as_array().unwrap().len(), 2);

    let shared_query = std::collections::HashMap::from([("market".to_owned(), "kospi".to_owned())]);
    let shared_card = server::shared_reads::overview_sectors(&h.state.shared_data, &shared_query, h.clock.now(), true).unwrap().0;
    let server::market_overview::MarketOverviewPart::Ok { value: shared_sectors } = shared_card.sectors else {
        panic!("expected ok sectors");
    };
    let shared_codes: Vec<(&str, Option<&str>)> = shared_sectors.iter().map(|s| (s.code.as_str(), s.part_of.as_deref())).collect();
    assert_eq!(shared_codes, vec![("013", None), ("024", Some("021"))]);
    let server::market_overview::MarketOverviewPart::Ok { value: shared_flows } = shared_card.flows else {
        panic!("expected ok flows");
    };
    assert_eq!(shared_flows.len(), 2);

    let kosdaq_query = std::collections::HashMap::from([("market".to_owned(), "kosdaq".to_owned())]);
    let kosdaq_card = server::shared_reads::overview_sectors(&h.state.shared_data, &kosdaq_query, h.clock.now(), true).unwrap().0;
    let server::market_overview::MarketOverviewPart::Ok { value: kd_sectors } = kosdaq_card.sectors else {
        panic!("expected ok kosdaq sectors");
    };
    assert_eq!(kd_sectors.iter().map(|s| s.code.as_str()).collect::<Vec<_>>(), vec!["124"]);
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}

#[tokio::test]
async fn shared_overview_recomputes_phase_at_serving_time_on_sunday_and_keeps_friday_received_at() {
    let h = Harness::start(true).await;
    let friday = KstDate::new(2026, 12, 4).unwrap();
    let friday_received = KstTime::from_kst_civil(friday, TimeOfDay::hms(19, 59, 47).unwrap()).unix();
    let mut kospi = market_cards("kospi", 2500.0);
    for key in ["index", "sectors", "streaks"] {
        kospi[key]["context"]["phase"] = json!("afterMarket");
        kospi[key]["context"]["receivedAt"] = json!(friday_received);
    }
    for key in ["flow", "turnover"] {
        for item in kospi[key].as_array_mut().unwrap() {
            item["context"]["phase"] = json!("afterMarket");
            item["context"]["receivedAt"] = json!(friday_received);
        }
    }
    let body: OverviewBody = serde_json::from_value(json!({"kospi": kospi, "kosdaq": market_cards("kosdaq", 800.0)})).unwrap();
    let header = Header::new(DataKind::MarketOverview, friday, friday_received, friday_received, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(&h.shared, DataKind::MarketOverview, "20261204", "json"), header, body).unwrap();
    h.poll().await;

    let sunday = KstTime::from_kst_civil(KstDate::new(2026, 12, 6).unwrap(), TimeOfDay::hms(19, 11, 0).unwrap());
    h.clock.jump(sunday.unix() - h.clock.now().unix());

    for app in [&h.operator, &h.public] {
        for path in [
            "/api/market-overview/index?market=kospi",
            "/api/market-overview/sectors?market=kospi",
            "/api/market-overview/flow?market=kospi&period=20",
            "/api/market-overview/turnover?market=kospi&period=20",
            "/api/market-overview/streaks?market=kospi",
        ] {
            let (status, card) = h.get(app, path).await;
            assert_eq!(status, 200, "{path}: {card}");
            assert_eq!(card["context"]["phase"], "closed", "{path}: {card}");
            assert_eq!(card["context"]["receivedAt"], friday_received, "{path}: {card}");
        }
    }
    assert_eq!(h.get(&h.operator, "/api/server-mode").await, (200, json!({"mode": "local", "marketClosedToday": true})));
}

#[tokio::test]
async fn shared_overview_and_server_mode_report_closed_on_weekday_holiday_from_calendar() {
    let h = Harness::start(true).await;
    h.state.collector_paths.configure(server::shared_data::CollectorPaths::shared_only(h.shared.clone()));
    write_overview(&h.shared, json!({"kospi": market_cards("kospi", 2500.0), "kosdaq": market_cards("kosdaq", 800.0)}));
    h.poll().await;

    assert_eq!(h.get(&h.operator, "/api/server-mode").await, (200, json!({"mode": "local", "marketClosedToday": false})));
    assert_eq!(h.get(&h.public, "/api/market-overview/index?market=kospi").await.1["context"]["phase"], "regular");

    let cal = h.shared.join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();

    for app in [&h.operator, &h.public] {
        let (status, card) = h.get(app, "/api/market-overview/index?market=kospi").await;
        assert_eq!(status, 200, "{card}");
        assert_eq!(card["context"]["phase"], "closed", "{card}");
        assert_eq!(card["context"]["receivedAt"], RECEIVED_AT, "{card}");
    }
    assert_eq!(h.get(&h.operator, "/api/server-mode").await, (200, json!({"mode": "local", "marketClosedToday": true, "closedDays": ["20261109"]})));
}

#[tokio::test]
async fn derived_pro_themes_follow_calendar_on_holiday_weekend_and_open_override() {
    let h = Harness::start(true).await;
    h.state.collector_paths.configure(server::shared_data::CollectorPaths::shared_only(h.shared.clone()));
    let friday = KstDate::new(2026, 11, 6).unwrap();
    let friday_ts = KstTime::from_kst_civil(friday, TimeOfDay::hms(19, 59, 47).unwrap()).unix();
    let write_day = |shared: &Path, day: KstDate, ts: i64| {
        let day_str = day.yyyymmdd();
        let hdr = |kind| Header::new(kind, day, ts, ts, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
        let row = SnapshotRow {
            code: "005930".into(),
            day: day_str.clone(),
            current_won: 70000,
            base_won: 69000,
            open_won: 69500,
            high_won: 70500,
            low_won: 69000,
            volume: 1_000_000,
            traded_million_won: 70_000,
            traded_at: Some(ts),
        };
        let snap = SnapshotBody { closing: true, requested: 1, missing: 0, stocks: vec![row], indices: Vec::new() };
        write_snapshot_at(data_path(shared, DataKind::SnapshotCombined, &day_str, "json"), hdr(DataKind::SnapshotCombined), snap.clone()).unwrap();
        write_snapshot_at(data_path(shared, DataKind::SnapshotKrx, &day_str, "json"), hdr(DataKind::SnapshotKrx), snap.clone()).unwrap();
        write_snapshot_at(data_path(shared, DataKind::SnapshotNxt, &day_str, "json"), hdr(DataKind::SnapshotNxt), snap).unwrap();
        let themes = IntradayThemesBody {
            themes: vec![server::kiwoom_themes::KiwoomTheme {
                code: "100".into(),
                name: "반도체".into(),
                stock_count: 6,
                change_rate: 1.5,
                period_return: 1.4,
                rising: 5,
                falling: 1,
                leaders: vec!["삼성전자".into()],
            }],
            pages: 1,
            complete: true,
            skipped: 0,
        };
        write_snapshot_at(data_path(shared, DataKind::IntradayThemes, &day_str, "json"), hdr(DataKind::IntradayThemes), themes).unwrap();
    };
    write_day(&h.shared, friday, friday_ts);
    let cal = h.shared.join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
    h.poll().await;

    let (status, derived) = h.get(&h.public, "/api/market-overview/derived?scope=all").await;
    assert_eq!((status, derived["phase"].as_str(), derived["venueShare"]["status"].as_str()), (200, Some("closed"), Some("ok")), "{derived}");
    let (status, pro) = h.get(&h.public, "/api/market-overview/pro?scope=all").await;
    assert_eq!((status, pro["phase"].as_str()), (200, Some("closed")), "{pro}");
    assert!(pro.get("sessionDna").is_none(), "{pro}");
    let (status, themes) = h.get(&h.public, "/api/market-overview/themes").await;
    assert_eq!((status, themes["phase"].as_str(), themes["themes"]["status"].as_str()), (200, Some("closed"), Some("ok")), "{themes}");

    let saturday = KstDate::new(2026, 11, 7).unwrap();
    let sat_1000 = KstTime::from_kst_civil(saturday, TimeOfDay::hms(10, 0, 0).unwrap());
    h.clock.jump(sat_1000.unix() - h.clock.now().unix());
    let (status, pro_sat) = h.get(&h.public, "/api/market-overview/pro?scope=all").await;
    assert_eq!((status, pro_sat["phase"].as_str()), (200, Some("closed")), "{pro_sat}");

    std::fs::write(cal.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261107}]}"#).unwrap();
    assert_eq!(h.get(&h.operator, "/api/server-mode").await, (200, json!({"mode": "local", "marketClosedToday": false, "closedDays": ["20261109"], "openOverrides": ["20261107"]})));
    let (status, derived_stale) = h.get(&h.public, "/api/market-overview/derived?scope=all").await;
    assert_eq!(
        (
            status,
            derived_stale["phase"].as_str(),
            derived_stale["histogram"]["status"].as_str(),
            derived_stale["venueShare"]["value"]["snapshotDay"].as_str(),
        ),
        (200, Some("regular"), Some("failed"), Some("2026-11-06")),
        "주말 open override에서 전거래일 보드를 오늘 정규장 라이브로 서빙하면 안 된다: {derived_stale}"
    );
    assert!(derived_stale.get("attribution").is_none(), "{derived_stale}");
    let (status, themes_stale) = h.get(&h.public, "/api/market-overview/themes").await;
    assert_eq!((status, themes_stale["error"]["code"].as_str()), (404, Some("not_prepared")), "{themes_stale}");

    write_day(&h.shared, saturday, sat_1000.unix());
    h.poll().await;
    let (status, derived_open) = h.get(&h.public, "/api/market-overview/derived?scope=all").await;
    assert_eq!(
        (
            status,
            derived_open["phase"].as_str(),
            derived_open["histogram"]["status"].as_str(),
            derived_open["venueShare"]["status"].as_str(),
            derived_open["venueShare"]["value"]["snapshotDay"].is_null(),
        ),
        (200, Some("regular"), Some("ok"), Some("ok"), true),
        "{derived_open}"
    );
    let (status, pro_open) = h.get(&h.public, "/api/market-overview/pro?scope=all").await;
    assert_eq!((status, pro_open["phase"].as_str()), (200, Some("regular")), "{pro_open}");
    let (status, themes_open) = h.get(&h.public, "/api/market-overview/themes").await;
    assert_eq!((status, themes_open["phase"].as_str(), themes_open["themes"]["status"].as_str()), (200, Some("regular"), Some("ok")), "{themes_open}");
}

fn write_combined_quotes(dir: &Path, day: &str, as_of: i64, rows: &[(&str, u64, u64)]) {
    let stocks = rows
        .iter()
        .map(|(code, current_won, base_won)| SnapshotRow {
            code: (*code).to_owned(),
            day: day.to_owned(),
            current_won: *current_won,
            base_won: *base_won,
            open_won: *base_won,
            high_won: (*current_won).max(*base_won),
            low_won: (*current_won).min(*base_won),
            volume: 10_000,
            traded_million_won: 100,
            traded_at: Some(as_of),
        })
        .collect::<Vec<_>>();
    let header = Header::new(DataKind::SnapshotCombined, KstDate::parse_yyyymmdd(day).unwrap(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let body = SnapshotBody { closing: false, requested: stocks.len() as u32, missing: 0, stocks, indices: Vec::new() };
    write_snapshot_at(data_path(dir, DataKind::SnapshotCombined, day, "json"), header, body).unwrap();
}

fn write_net_leaders(dir: &Path, day: &str, as_of: i64, body: Value) {
    let body: MarketNetLeadersBody = serde_json::from_value(body).unwrap();
    let header = Header::new(DataKind::MarketNetLeaders, KstDate::parse_yyyymmdd(day).unwrap(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir, DataKind::MarketNetLeaders, day, "json"), header, body).unwrap();
}

fn write_featured(dir: &Path, day: &str, as_of: i64, body: Value) {
    let body: MarketFeaturedBody = serde_json::from_value(body).unwrap();
    let header = Header::new(DataKind::MarketFeatured, KstDate::parse_yyyymmdd(day).unwrap(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir, DataKind::MarketFeatured, day, "json"), header, body).unwrap();
}

fn script_live_net_leaders(fake: &ScriptedTransport) {
    fake.respond_with(
        "ka10065",
        200,
        json!({
            "opmr_invsr_trde_upper": [{"stk_cd": "005930", "stk_nm": "삼성전자", "sel_qty": "-10", "buy_qty": "+100", "netslmt": "+1,500"}],
            "return_code": 0,
            "return_msg": "정상적으로 처리되었습니다"
        }),
    );
}

fn script_live_featured(fake: &ScriptedTransport) {
    fake.respond_with(
        "ka10017",
        200,
        json!({"updown_pric": [{"stk_cd": "005930", "stk_nm": "삼성전자", "cur_prc": "+71,200", "flu_rt": "+29.98", "cnt": "2"}], "return_code": 0, "return_msg": "ok"}),
    );
    fake.respond_with("ka10016", 200, json!({"ntl_pric": [], "return_code": 0, "return_msg": "ok"}));
    fake.respond_with("ka10023", 200, json!({"trde_qty_sdnin": [], "return_code": 0, "return_msg": "ok"}));
    fake.respond_with("ka10054", 200, json!({"motn_stk": [], "return_code": 0, "return_msg": "ok"}));
}

#[tokio::test]
async fn shared_net_leaders_serve_with_zero_kiwoom_calls_enrich_rates_and_fall_back_when_absent() {
    let h = Harness::start(true).await;
    h.poll().await;

    for app in [&h.operator, &h.public] {
        for bad in ["/api/market-overview/net-leaders", "/api/market-overview/net-leaders?investor=privateFund", "/api/market-overview/net-leaders?investor=bogus"] {
            let (status, body) = h.get(app, bad).await;
            assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{bad}: {body}");
        }
    }
    let (status, missing) = h.get(&h.public, "/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!((status, missing["error"]["code"].as_str()), (404, Some("not_prepared")), "{missing}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    let as_of = monday(9, 59).unix();
    write_combined_quotes(&h.shared, DAY, as_of, &[("005930", 70_000, 68_000), ("000660", 190_000, 200_000)]);
    write_net_leaders(
        &h.shared,
        DAY,
        as_of,
        json!({
            "boards": [{
                "investor": "foreign",
                "receivedAt": as_of,
                "source": "kiwoom",
                "kospi": {
                    "netBuy": [
                        {"code": "005930", "name": "삼성전자", "netEok": 40.0, "changeRate": null},
                        {"code": "035420", "name": "NAVER", "netEok": 12.0, "changeRate": null}
                    ],
                    "netSell": [
                        {"code": "000660", "name": "SK하이닉스", "netEok": -25.0, "changeRate": null}
                    ]
                },
                "kosdaq": {
                    "netBuy": [],
                    "netSell": []
                }
            }]
        }),
    );
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/net-leaders?investor=foreign").await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["investor"], "foreign");
        assert_eq!(body["receivedAt"], as_of);
        assert!((body["kospi"]["netBuy"][0]["changeRate"].as_f64().unwrap() - (70_000.0 - 68_000.0) / 68_000.0 * 100.0).abs() < 1e-9);
        assert_eq!(body["kospi"]["netBuy"][1]["changeRate"], Value::Null);
        assert!((body["kospi"]["netSell"][0]["changeRate"].as_f64().unwrap() - -5.0).abs() < 1e-9);
        let (bad_status, bad_body) = h.get(app, "/api/market-overview/net-leaders?investor=privateFund").await;
        assert_eq!((bad_status, bad_body["error"]["code"].as_str()), (400, Some("bad_request")), "{bad_body}");
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    let (status, missing_investor) = h.get(&h.public, "/api/market-overview/net-leaders?investor=pensionFund").await;
    assert_eq!((status, missing_investor["error"]["code"].as_str()), (404, Some("not_prepared")), "{missing_investor}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    script_live_net_leaders(&h.fake);
    let (status, fallback) = h.get(&h.operator, "/api/market-overview/net-leaders?investor=pensionFund").await;
    assert_eq!(status, 200, "{fallback}");
    assert_eq!(fallback["investor"], "pensionFund");
    assert_eq!(h.kiwoom_calls(), vec!["ka10065", "ka10065", "ka10065", "ka10065"]);
}

#[tokio::test]
async fn shared_featured_serves_with_zero_kiwoom_calls_enriches_vi_quotes_and_falls_back_when_absent() {
    let h = Harness::start(true).await;
    h.poll().await;

    let (status, missing) = h.get(&h.public, "/api/market-overview/featured").await;
    assert_eq!((status, missing["error"]["code"].as_str()), (404, Some("not_prepared")), "{missing}");
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    let as_of = monday(9, 59).unix();
    write_combined_quotes(&h.shared, DAY, as_of, &[("005930", 70_000, 68_000), ("000660", 190_000, 200_000)]);
    let empty_list = json!({"status": "ok", "value": {"total": 0, "truncated": false, "stocks": []}});
    write_featured(
        &h.shared,
        DAY,
        as_of,
        json!({
            "card": {
                "receivedAt": as_of,
                "source": "kiwoom",
                "limitUp": {
                    "status": "ok",
                    "value": {
                        "total": 1,
                        "truncated": false,
                        "stocks": [{"code": "005930", "name": "삼성전자", "price": 71200, "changeRate": 29.98, "note": {"kind": "limitStreak", "days": 2}}]
                    }
                },
                "limitDown": empty_list,
                "newHigh": empty_list,
                "newLow": {
                    "status": "failed",
                    "error": {"code": "kiwoom_unavailable", "message": "조회 실패", "reason": "kiwoom_error", "retryAt": null, "manualActionRequired": false}
                },
                "volumeSurge": empty_list,
                "vi": {
                    "status": "ok",
                    "value": {
                        "total": 2,
                        "truncated": false,
                        "stocks": [
                            {"code": "000660", "name": "SK하이닉스", "price": null, "changeRate": null, "note": {"kind": "vi", "viKind": "dynamic", "at": as_of, "count": 1}},
                            {"code": "035420", "name": "NAVER", "price": null, "changeRate": null, "note": {"kind": "vi", "viKind": "static", "at": as_of, "count": 1}}
                        ]
                    }
                }
            }
        }),
    );
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/featured").await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["receivedAt"], as_of);
        assert_eq!(body["limitUp"]["value"]["stocks"][0]["price"], 71_200);
        assert_eq!(body["limitUp"]["value"]["stocks"][0]["changeRate"], 29.98);
        assert_eq!(body["newLow"]["status"], "failed");
        assert_eq!(body["vi"]["value"]["stocks"][0]["price"], 190_000);
        assert!((body["vi"]["value"]["stocks"][0]["changeRate"].as_f64().unwrap() - -5.0).abs() < 1e-9);
        assert_eq!(body["vi"]["value"]["stocks"][1]["price"], Value::Null);
        assert_eq!(body["vi"]["value"]["stocks"][1]["changeRate"], Value::Null);
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());

    let fallback = Harness::start(true).await;
    fallback.poll().await;
    script_live_featured(&fallback.fake);
    let (status, body) = fallback.get(&fallback.operator, "/api/market-overview/featured").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["limitUp"]["status"], "ok");
    assert_eq!(body["limitUp"]["value"]["total"], 1);
    assert!(!fallback.kiwoom_calls().is_empty());
}

#[tokio::test]
async fn shared_net_leaders_and_featured_reject_previous_day_on_open_day_and_serve_it_on_holiday() {
    let h = Harness::start(true).await;
    h.state.collector_paths.configure(server::shared_data::CollectorPaths::shared_only(h.shared.clone()));
    let friday = KstDate::new(2026, 11, 6).unwrap();
    let friday_ts = KstTime::from_kst_civil(friday, TimeOfDay::hms(19, 55, 0).unwrap()).unix();
    write_net_leaders(
        &h.shared,
        "20261106",
        friday_ts,
        json!({
            "boards": [{
                "investor": "foreign",
                "receivedAt": friday_ts,
                "source": "kiwoom",
                "kospi": {"netBuy": [], "netSell": []},
                "kosdaq": {"netBuy": [], "netSell": []}
            }]
        }),
    );
    let empty_list = json!({"status": "ok", "value": {"total": 0, "truncated": false, "stocks": []}});
    write_featured(
        &h.shared,
        "20261106",
        friday_ts,
        json!({
            "card": {
                "receivedAt": friday_ts,
                "source": "kiwoom",
                "limitUp": empty_list,
                "limitDown": empty_list,
                "newHigh": empty_list,
                "newLow": empty_list,
                "volumeSurge": empty_list,
                "vi": empty_list
            }
        }),
    );
    h.poll().await;

    assert_eq!(h.get(&h.public, "/api/market-overview/net-leaders?investor=foreign").await.0, 404);
    assert_eq!(h.get(&h.public, "/api/market-overview/featured").await.0, 404);

    let cal = h.shared.join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();

    for app in [&h.operator, &h.public] {
        let (net_status, net_body) = h.get(app, "/api/market-overview/net-leaders?investor=foreign").await;
        assert_eq!((net_status, net_body["receivedAt"].as_i64()), (200, Some(friday_ts)), "{net_body}");
        let (feat_status, feat_body) = h.get(app, "/api/market-overview/featured").await;
        assert_eq!((feat_status, feat_body["receivedAt"].as_i64()), (200, Some(friday_ts)), "{feat_body}");
    }
    assert_eq!(h.kiwoom_calls(), Vec::<String>::new());
}
