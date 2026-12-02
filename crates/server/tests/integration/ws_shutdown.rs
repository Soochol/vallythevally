use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use server::app::{ApplicationInputs, application};
use server::clock::Clock;
use server::config::Secret;
use server::db::AppDb;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::market_source::stream::StreamEvent;
use server::screener::store::Store;
use server::symbols::SymbolDirectory;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

use crate::support;

struct WsFixture {
    state: Arc<AppState>,
    listener: TcpListener,
    _events: tokio::sync::mpsc::Sender<StreamEvent>,
    _dir: tempfile::TempDir,
}

async fn setup_ws_fixture() -> WsFixture {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("vally.db");
    let screener_path = dir.path().join("screener.duckdb");
    support::template_db::seed_vally_db(&db_path);
    support::template_db::seed_screener_duckdb(&screener_path);
    let db = AppDb::open(&db_path).await.unwrap();
    let screener_store = Store::open(&screener_path).unwrap();
    let transport = support::ScriptedTransport::new();
    let clock = Clock::system();
    let rest = KiwoomRest::new(
        transport.transport(),
        KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None),
        clock.clone(),
    );
    let symbols = Arc::new(SymbolDirectory::default());
    let (stream, _desired) = KiwoomStream::detached();
    let (events, receiver) = tokio::sync::mpsc::channel(16);
    let state = application(ApplicationInputs {
        rest,
        clock,
        symbols,
        db,
        screener_store,
        stream: (stream, receiver),
        static_dir: dir.path().to_path_buf(),
        screener_update_on_connect: false,
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    WsFixture { state, listener, _events: events, _dir: dir }
}

#[tokio::test]
async fn graceful_shutdown_closes_open_websocket_connections_and_completes_promptly() {
    let fixture = setup_ws_fixture().await;
    let addr = fixture.listener.local_addr().unwrap();
    let app = router(fixture.state.clone());
    let mut stopped = fixture.state.subscribe_shutdown();
    let server = tokio::spawn(async move {
        axum::serve(fixture.listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await
    });

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(2), socket.next()).await.unwrap();
    assert!(matches!(initial, Some(Ok(Message::Text(_)))), "unexpected initial frame: {initial:?}");

    fixture.state.begin_shutdown();

    let closed = tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(item) = socket.next().await {
            if matches!(item, Ok(Message::Close(_))) {
                return true;
            }
        }
        false
    })
    .await
    .expect("client must observe close promptly");
    assert!(closed, "expected websocket Close frame on graceful shutdown");

    let serve_result = tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .expect("axum::serve must finish promptly after shutdown")
        .unwrap();
    serve_result.unwrap();
}

#[tokio::test]
async fn websocket_connecting_after_shutdown_started_closes_immediately() {
    let fixture = setup_ws_fixture().await;
    let addr = fixture.listener.local_addr().unwrap();
    let app = router(fixture.state.clone());
    let server = tokio::spawn(async move {
        let _ = axum::serve(fixture.listener, app).await;
    });

    fixture.state.begin_shutdown();

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let first = tokio::time::timeout(Duration::from_secs(2), socket.next())
        .await
        .expect("post-shutdown websocket must close promptly");
    assert!(
        matches!(first, Some(Ok(Message::Close(_))) | None),
        "expected immediate close without normal traffic, got: {first:?}"
    );

    server.abort();
}

#[tokio::test]
async fn shutdown_waits_for_active_websocket_drain_before_returning() {
    let WsFixture { state, listener, _events, _dir } = setup_ws_fixture().await;
    let addr = listener.local_addr().unwrap();
    let app = router(state.clone());
    let mut stopped = state.subscribe_shutdown();
    let serve_state = state.clone();
    let server = tokio::spawn(async move {
        let result = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await;
        serve_state.wait_for_ws_drain(Duration::from_secs(3)).await;
        drop((serve_state, _events, _dir));
        result
    });

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(2), socket.next()).await.unwrap();
    assert!(matches!(initial, Some(Ok(Message::Text(_)))), "unexpected initial frame: {initial:?}");

    for idx in 0..200u32 {
        let payload = serde_json::to_string(&server::api::ClientMessage::Subscribe {
            sub: format!("bad-{idx}"),
            symbol: server::api::SymbolCode("INVALID".into()),
            venue: None,
            period: server::api::Period::Day,
        })
        .unwrap();
        socket.send(Message::Text(payload.into())).await.unwrap();
    }

    state.begin_shutdown();

    let started = std::time::Instant::now();
    let (client_result, server_result) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(item) = socket.next().await {
                match item {
                    Ok(Message::Close(_)) => return Ok(true),
                    Ok(_) => {}
                    Err(err) => return Err(err),
                }
            }
            Ok(false)
        }),
        tokio::time::timeout(Duration::from_secs(3), server),
    );
    let elapsed = started.elapsed();

    let closed = client_result
        .expect("client must finish reading before timeout")
        .expect("client must receive Close without connection reset");
    assert!(closed, "expected websocket Close frame after draining queued responses");
    server_result
        .expect("server shutdown and websocket drain must finish promptly")
        .unwrap()
        .unwrap();
    assert!(elapsed < Duration::from_secs(3), "drain took too long: {elapsed:?}");
}
