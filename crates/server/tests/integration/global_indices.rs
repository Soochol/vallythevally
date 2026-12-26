use crate::support;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::{Router, body::Body, http::Request};
use browser_contract::UnixSeconds;
use browser_contract::market_overview::{GlobalIndexId, GlobalIndexQuote, UsIndexFuturesId, UsIndexFuturesQuote};
use domain::{KstDate, KstTime, TimeOfDay};
use http_body_util::BodyExt;
use market_time::Clock;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use server::config::Secret;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::shared_data::{DataKind, GlobalIndicesBody, Header, UsIndexFuturesBody, data_path, write_snapshot_at};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const DAY: &str = "20261218";

fn friday(h: u32, m: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 12, 18).unwrap(), TimeOfDay::hms(h, m, 0).unwrap())
}

fn quote(id: GlobalIndexId, price: f64, change: f64, change_rate: f64, as_of: i64) -> GlobalIndexQuote {
    GlobalIndexQuote { id, price, change, change_rate, as_of: UnixSeconds(as_of) }
}

fn write_indices(dir: &Path, kind: DataKind, as_of: i64, items: Vec<GlobalIndexQuote>) {
    let header = Header::new(kind, KstDate::parse_yyyymmdd(DAY).unwrap(), as_of, as_of, Vec::new());
    write_snapshot_at(data_path(dir, kind, DAY, "json"), header, GlobalIndicesBody { items }).unwrap();
}

fn old_kis_items(as_of: i64) -> Vec<GlobalIndexQuote> {
    vec![
        quote(GlobalIndexId::UsdKrw, 1435.5, 6.5, 0.45, as_of),
        quote(GlobalIndexId::Nasdaq, 19500.25, 120.5, 0.62, as_of),
        quote(GlobalIndexId::Vix, 14.8, 0.0, 0.0, as_of),
    ]
}

fn spot_items(as_of: i64) -> Vec<GlobalIndexQuote> {
    vec![
        quote(GlobalIndexId::Nasdaq, 25187.15, 158.19, 0.632, as_of),
        quote(GlobalIndexId::Sp500, 7430.93, 52.49, 0.7114, as_of),
        quote(GlobalIndexId::Dow, 50539.15, 432.65, 0.8635, as_of),
        quote(GlobalIndexId::Sox, 9743.25, -88.02, -0.8953, as_of),
        quote(GlobalIndexId::Russell2000, 2701.4, 12.62, 0.4694, as_of),
        quote(GlobalIndexId::Vix, 14.82, -0.86, -5.4847, as_of),
    ]
}

fn usd_krw_json(as_of: i64) -> Value {
    json!({"id": "usd_krw", "price": 1435.5, "change": 6.5, "changeRate": 0.45, "asOf": as_of})
}

fn spot_json(as_of: i64) -> Vec<Value> {
    vec![
        json!({"id": "nasdaq", "price": 25187.15, "change": 158.19, "changeRate": 0.632, "asOf": as_of}),
        json!({"id": "sp500", "price": 7430.93, "change": 52.49, "changeRate": 0.7114, "asOf": as_of}),
        json!({"id": "dow", "price": 50539.15, "change": 432.65, "changeRate": 0.8635, "asOf": as_of}),
        json!({"id": "sox", "price": 9743.25, "change": -88.02, "changeRate": -0.8953, "asOf": as_of}),
        json!({"id": "russell2000", "price": 2701.4, "change": 12.62, "changeRate": 0.4694, "asOf": as_of}),
        json!({"id": "vix", "price": 14.82, "change": -0.86, "changeRate": -5.4847, "asOf": as_of}),
    ]
}

struct Harness {
    state: Arc<AppState>,
    operator: Router,
    public: Router,
    shared: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start() -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::fake(friday(10, 0));
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(Vec::new()));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let state = application(ApplicationInputs {
            rest: rest.clone(),
            clock: clock.clone(),
            symbols,
            db,
            screener_store: store,
            stream: (stream, events),
            static_dir: tmp.path().to_owned(),
            screener_update_on_connect: false,
        });
        rest.set_access(Access::Open);
        let shared = tmp.path().join("shared");
        state.shared_data.enable(shared.clone());
        let operator = router(state.clone());
        let public = crate::shared_front::routes(state.clone());
        Harness { state, operator, public, shared, _tmp: tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, app: &Router, path: &str) -> (u16, Value) {
        let response = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }
}

#[tokio::test]
async fn global_indices_serves_only_usd_krw_from_the_old_file_and_then_merges_the_spot_indices() {
    let h = Harness::start().await;
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": null, "items": []}));
    }

    let fx_at = friday(9, 59).unix();
    write_indices(&h.shared, DataKind::GlobalIndices, fx_at, old_kis_items(fx_at));
    h.poll().await;
    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": fx_at, "items": [usd_krw_json(fx_at)]}));
    }

    let spot_at = friday(10, 0).unix();
    write_indices(&h.shared, DataKind::UsSpotIndices, spot_at, spot_items(spot_at));
    h.poll().await;
    let items = [vec![usd_krw_json(fx_at)], spot_json(spot_at)].concat();
    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": spot_at, "items": items}));
    }
}

#[tokio::test]
async fn global_indices_serves_spot_indices_without_usd_krw() {
    let h = Harness::start().await;
    let spot_at = friday(6, 0).unix();
    write_indices(&h.shared, DataKind::UsSpotIndices, spot_at, spot_items(spot_at));
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": spot_at, "items": spot_json(spot_at)}));
    }
}

#[tokio::test]
async fn us_index_futures_returns_empty_before_snapshot_and_serves_items_on_both_listeners() {
    let h = Harness::start().await;
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/us-index-futures").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": null, "items": []}));
    }

    let as_of = friday(9, 50).unix();
    let header = Header::new(DataKind::UsIndexFutures, KstDate::parse_yyyymmdd(DAY).unwrap(), as_of, as_of, Vec::new());
    write_snapshot_at(data_path(&h.shared, DataKind::UsIndexFutures, DAY, "json"), header, UsIndexFuturesBody { items: vec![
        UsIndexFuturesQuote { id: UsIndexFuturesId::Nasdaq100, price: 28122.0, change: 3.75, change_rate: 0.01, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Sp500, price: 7370.25, change: -1.75, change_rate: -0.02, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Dow, price: 49972.0, change: -31.0, change_rate: -0.06, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Russell2000, price: 2705.2, change: -2.2, change_rate: -0.08, as_of: UnixSeconds(as_of) },
    ] }).unwrap();
    h.poll().await;

    let expected = json!({
        "updatedAt": as_of,
        "items": [
            {"id": "nasdaq100", "price": 28122.0, "change": 3.75, "changeRate": 0.01, "asOf": as_of},
            {"id": "sp500", "price": 7370.25, "change": -1.75, "changeRate": -0.02, "asOf": as_of},
            {"id": "dow", "price": 49972.0, "change": -31.0, "changeRate": -0.06, "asOf": as_of},
            {"id": "russell2000", "price": 2705.2, "change": -2.2, "changeRate": -0.08, "asOf": as_of}
        ]
    });
    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/us-index-futures").await;
        assert_eq!(status, 200);
        assert_eq!(body, expected);
    }
}
