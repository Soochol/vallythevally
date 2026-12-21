use crate::support;

use std::path::PathBuf;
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
use server::shared_data::{Broker, DataKind, GlobalIndicesBody, Header, SourceKey, UsIndexFuturesBody, data_path, write_snapshot_at};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const DAY: &str = "20261218";

fn friday(h: u32, m: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 12, 18).unwrap(), TimeOfDay::hms(h, m, 0).unwrap())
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
async fn global_indices_returns_empty_before_snapshot_and_serves_populated_items_after_poll() {
    let h = Harness::start().await;
    h.poll().await;

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, json!({"updatedAt": null, "items": []}));
    }

    let as_of = friday(9, 59).unix();
    let items = vec![
        GlobalIndexQuote { id: GlobalIndexId::UsdKrw, price: 1435.5, change: 6.5, change_rate: 0.45, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Nasdaq, price: 19500.25, change: 120.5, change_rate: 0.62, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Sp500, price: 5950.1, change: -42.3, change_rate: -0.71, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Dow, price: 43828.06, change: -86.06, change_rate: -0.2, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Sox, price: 5120.0, change: 80.0, change_rate: 1.59, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Vix, price: 14.8, change: 0.0, change_rate: 0.0, as_of: UnixSeconds(as_of) },
    ];
    let header = Header::new(
        DataKind::GlobalIndices,
        KstDate::parse_yyyymmdd(DAY).unwrap(),
        as_of,
        as_of,
        vec![SourceKey { key_name: "rest-kis".into(), broker: Broker::Kis }],
    );
    write_snapshot_at(data_path(&h.shared, DataKind::GlobalIndices, DAY, "json"), header, GlobalIndicesBody { items }).unwrap();
    h.poll().await;

    let expected = json!({
        "updatedAt": as_of,
        "items": [
            {"id": "usd_krw", "price": 1435.5, "change": 6.5, "changeRate": 0.45, "asOf": as_of},
            {"id": "nasdaq", "price": 19500.25, "change": 120.5, "changeRate": 0.62, "asOf": as_of},
            {"id": "sp500", "price": 5950.1, "change": -42.3, "changeRate": -0.71, "asOf": as_of},
            {"id": "dow", "price": 43828.06, "change": -86.06, "changeRate": -0.2, "asOf": as_of},
            {"id": "sox", "price": 5120.0, "change": 80.0, "changeRate": 1.59, "asOf": as_of},
            {"id": "vix", "price": 14.8, "change": 0.0, "changeRate": 0.0, "asOf": as_of}
        ]
    });

    for app in [&h.operator, &h.public] {
        let (status, body) = h.get(app, "/api/market-overview/global-indices").await;
        assert_eq!(status, 200);
        assert_eq!(body, expected);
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
