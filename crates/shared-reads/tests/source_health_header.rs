use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::response::IntoResponse;
use domain::{KstDate, KstTime, TimeOfDay};
use serde_json::json;
use server::clock::Clock;
use shared_reads::{Reads, ReadsConfig};
use tower::ServiceExt;

async fn header_the_browser_gets(pool_header: &'static str) -> Option<String> {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("query.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let app = Router::new().fallback(move || async move { (axum::http::StatusCode::OK, [("x-tikk-source-health", pool_header)], axum::Json(json!({"bars": []}))).into_response() });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let shared = tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let clock = Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd("20261109").unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()));
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: Some(shared_reads::QuerySettings { socket, per_second: 100, burst: 100 }), latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, clock).unwrap();
    let app = reads.router(None).layer(axum::Extension(shared_reads::ReadAccount(contract::ticket::AccountId::from_bytes([1; 16]))));
    let response = app.oneshot(Request::get("/api/bars?symbol=005930&period=D").body(Body::empty()).unwrap()).await.unwrap();
    response.headers().get("x-tikk-source-health").map(|value| value.to_str().unwrap().to_owned())
}

#[tokio::test]
async fn the_source_health_header_the_browser_gets_names_the_primary_source_not_the_broker() {
    assert_eq!(header_the_browser_gets("kiwoom=outage").await.as_deref(), Some("primary=outage"));
    assert_eq!(header_the_browser_gets("kiwoom=recovering;kis=up").await.as_deref(), Some("primary=recovering"));
    assert_eq!(header_the_browser_gets("kis=outage").await, None);
    assert_eq!(header_the_browser_gets("kiwoom=melting").await, None);
}
