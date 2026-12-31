use crate::support;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, KstTime, Market, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use http_body_util::BodyExt;
use market_time::Clock;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use server::config::Secret;
use server::http::{AppState, SHARED_SOURCE_FAILURE, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::shared_data::{Broker, DataKind, Header, MarketFeaturedBody, MarketNetLeadersBody, SnapshotBody, SnapshotRow, SourceKey, data_path, write_snapshot_at};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const DAY: &str = "20261109";

fn monday(h: u32, m: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::hms(h, m, 0).unwrap())
}

struct Harness {
    fake: ScriptedTransport,
    state: Arc<AppState>,
    operator: Router,
    public: Router,
    shared: PathBuf,
    _tmp: tempfile::TempDir,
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
        Harness { fake, state, operator, public, shared, _tmp: tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    fn kiwoom_calls(&self) -> Vec<String> {
        self.fake.calls().into_iter().map(|call| call.api_id).filter(|id| id != "au10001").collect()
    }

    async fn get(&self, app: &Router, path: &str) -> (u16, Value) {
        let response = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }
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
    fake.respond_with("ka10058", 200, json!({"invsr_daly_trde_stk": [], "return_code": 0, "return_msg": "정상적으로 처리되었습니다"}));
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
        for bad in ["/api/market-overview/net-leaders", "/api/market-overview/net-leaders?investor=foreignFirm", "/api/market-overview/net-leaders?investor=bogus"] {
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
        let (bad_status, bad_body) = h.get(app, "/api/market-overview/net-leaders?investor=foreignFirm").await;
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
    assert_eq!(h.kiwoom_calls(), ["ka10058"; 4].into_iter().chain(["ka10065"; 4]).collect::<Vec<_>>());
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
                    "error": {"code": "kiwoom_auth_failed", "message": "운영자 인증 실패", "reason": "auth_blocked", "retryAt": null, "manualActionRequired": true}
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

    let (op_status, op_body) = h.get(&h.operator, "/api/market-overview/featured").await;
    assert_eq!(op_status, 200, "{op_body}");
    assert_eq!(op_body["newLow"]["error"]["code"], "kiwoom_auth_failed");
    assert_eq!(op_body["newLow"]["error"]["manualActionRequired"], true);

    let (pub_status, pub_body) = h.get(&h.public, "/api/market-overview/featured").await;
    assert_eq!(pub_status, 200, "{pub_body}");
    assert_eq!(pub_body["newLow"]["error"]["code"], "kiwoom_unavailable");
    assert_eq!(pub_body["newLow"]["error"]["message"], SHARED_SOURCE_FAILURE);
    assert_eq!(pub_body["newLow"]["error"]["manualActionRequired"], false);
    assert_eq!(pub_body["newLow"]["error"]["reason"], Value::Null);

    for body in [&op_body, &pub_body] {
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
