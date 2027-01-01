mod kis;
mod toss;

use super::guard::{has_allowed_origin, has_valid_rest_ticket, is_safe_path};
use super::*;
use futures_util::{SinkExt, StreamExt};
use http::header::{CONTENT_TYPE, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL};
use http::HeaderMap;
use http_body_util::BodyExt;
use std::sync::Mutex;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::error::{Error as WsError, UrlError};

struct RecordedRequest {
    method: String,
    uri: String,
    headers: Vec<(String, String)>,
    body: String,
}

#[derive(Clone, Default)]
struct RecordedRest {
    entries: Arc<Mutex<Vec<RecordedRequest>>>,
}

struct RecordedWsHandshake {
    headers: Vec<(String, String)>,
}

async fn until_logged(logs: &Mutex<Vec<String>>, start: &str) {
    let logged = tokio::time::timeout(Duration::from_secs(30), async {
        while !logs.lock().unwrap().iter().any(|line| line.starts_with(start)) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });
    assert!(logged.await.is_ok(), "`{start}` 로그가 남지 않았습니다: {:?}", logs.lock().unwrap());
}

async fn spawn_fake_rest() -> (String, RecordedRest) {
    let recorded = RecordedRest::default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let entries = recorded.entries.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let entries = entries.clone();
            tauri::async_runtime::spawn(async move {
                let io = TokioIo::new(stream);
                let service = service_fn(move |req: Request<Incoming>| {
                    let entries = entries.clone();
                    async move {
                        let method = req.method().as_str().to_string();
                        let uri = req.uri().to_string();
                        let headers: Vec<(String, String)> = req
                            .headers()
                            .iter()
                            .map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or("").to_string()))
                            .collect();
                        let body = req.into_body().collect().await.unwrap().to_bytes();
                        let body_text = String::from_utf8_lossy(&body).to_string();
                        entries.lock().unwrap().push(RecordedRequest { method, uri, headers, body: body_text });
                        Ok::<_, Infallible>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header(CONTENT_TYPE, "application/json")
                                .header("tr_cont", "M")
                                .header("tr_id", "TTTC8434R")
                                .header("x-internal-drop", "nope")
                                .body(Full::new(Bytes::from_static(br#"{"rt_cd":"0"}"#)))
                                .unwrap(),
                        )
                    }
                });
                let _ = http1::Builder::new().serve_connection(io, service).await;
            });
        }
    });
    (format!("http://127.0.0.1:{port}"), recorded)
}

async fn spawn_fake_toss_rest() -> (String, RecordedRest) {
    let recorded = RecordedRest::default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let entries = recorded.entries.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let entries = entries.clone();
            tauri::async_runtime::spawn(async move {
                let io = TokioIo::new(stream);
                let service = service_fn(move |req: Request<Incoming>| {
                    let entries = entries.clone();
                    async move {
                        let method = req.method().as_str().to_string();
                        let uri = req.uri().to_string();
                        let headers: Vec<(String, String)> = req
                            .headers()
                            .iter()
                            .map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or("").to_string()))
                            .collect();
                        let body = req.into_body().collect().await.unwrap().to_bytes();
                        let body_text = String::from_utf8_lossy(&body).to_string();
                        entries.lock().unwrap().push(RecordedRequest { method, uri: uri.clone(), headers, body: body_text });
                        let (status, payload) = if uri.contains("conflict") {
                            (StatusCode::CONFLICT, br#"{"code":"DUPLICATE_ORDER","message":"conflict"}"#.as_slice())
                        } else if uri.contains("ratelimit") {
                            (StatusCode::TOO_MANY_REQUESTS, br#"{"code":"RATE_LIMITED","message":"slow down"}"#.as_slice())
                        } else {
                            (StatusCode::OK, br#"{"status":"ok"}"#.as_slice())
                        };
                        Ok::<_, Infallible>(
                            Response::builder()
                                .status(status)
                                .header(CONTENT_TYPE, "application/json")
                                .header("x-request-id", "req-toss-123")
                                .header("x-ratelimit-limit", "100")
                                .header("x-ratelimit-remaining", "99")
                                .header("x-ratelimit-reset", "1700000000")
                                .header("retry-after", "5")
                                .header("www-authenticate", "Bearer realm=\"toss\"")
                                .header("tr_cont", "M")
                                .header("x-internal-drop", "nope")
                                .body(Full::new(Bytes::from_static(payload)))
                                .unwrap(),
                        )
                    }
                });
                let _ = http1::Builder::new().serve_connection(io, service).await;
            });
        }
    });
    (format!("http://127.0.0.1:{port}"), recorded)
}

async fn spawn_fake_ws() -> (String, Arc<Mutex<Vec<String>>>) {
    let seen_protocols = Arc::new(Mutex::new(Vec::new()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let protocols = seen_protocols.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let protocols = protocols.clone();
            tauri::async_runtime::spawn(async move {
                #[allow(clippy::result_large_err)]
                let callback = |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
                                resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                    if let Some(proto) = req.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()) {
                        protocols.lock().unwrap().push(proto.to_string());
                    }
                    Ok(resp)
                };
                let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
                    return;
                };
                let _ = ws.send(Message::Text(r#"{"header":{"tr_id":"PINGPONG"}}"#.into())).await;
                while let Some(Ok(message)) = ws.next().await {
                    if let Message::Text(text) = message {
                        let _ = ws.send(Message::Text(format!("echo:{text}").into())).await;
                    } else if message.is_close() {
                        break;
                    }
                }
            });
        }
    });
    (format!("ws://127.0.0.1:{port}"), seen_protocols)
}

async fn spawn_fake_toss_ws() -> (String, Arc<Mutex<Vec<RecordedWsHandshake>>>) {
    let seen_handshakes = Arc::new(Mutex::new(Vec::new()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let handshakes = seen_handshakes.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let handshakes = handshakes.clone();
            tauri::async_runtime::spawn(async move {
                #[allow(clippy::result_large_err)]
                let callback = |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
                                resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                    let headers: Vec<(String, String)> = req
                        .headers()
                        .iter()
                        .map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or("").to_string()))
                        .collect();
                    handshakes.lock().unwrap().push(RecordedWsHandshake { headers });
                    Ok(resp)
                };
                let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
                    return;
                };
                while let Some(Ok(message)) = ws.next().await {
                    if let Message::Text(text) = message {
                        if text.as_str() == "PING" {
                            let _ = ws.send(Message::Text(r#"{"type":"pong"}"#.into())).await;
                        } else if text.as_str() == "trigger-revoke" {
                            let _ = ws.send(Message::Text(r#"{"type":"auth-revoked"}"#.into())).await;
                        } else {
                            let _ = ws.send(Message::Text(format!("toss-echo:{text}").into())).await;
                        }
                    } else if message.is_close() {
                        break;
                    }
                }
            });
        }
    });
    (format!("ws://127.0.0.1:{port}/ws/v1"), seen_handshakes)
}

#[test]
fn release_builds_lock_targets_to_the_kis_and_toss_constants() {
    let locked = BridgeTargets::from_overrides(
        Some("http://127.0.0.1:1111"),
        Some("http://127.0.0.1:2222"),
        Some("ws://127.0.0.1:3333"),
        Some("ws://127.0.0.1:4444"),
        Some("http://127.0.0.1:5555"),
        Some("ws://127.0.0.1:6666/ws/v1"),
        false,
    );
    assert_eq!(locked, BridgeTargets::production());
    assert_eq!(locked.toss_rest, "https://openapi.tossinvest.com");
    assert_eq!(locked.toss_ws, "wss://openapi-ws.tossinvest.com/ws/v1");

    let dev = BridgeTargets::from_overrides(
        Some("http://127.0.0.1:1111/"),
        None,
        Some("ws://127.0.0.1:3333/"),
        None,
        Some("http://127.0.0.1:5555/"),
        Some("ws://127.0.0.1:6666/ws/v1/"),
        true,
    );
    assert_eq!(dev.real_rest, "http://127.0.0.1:1111");
    assert_eq!(dev.mock_rest, MOCK_REST_BASE);
    assert_eq!(dev.real_ws, "ws://127.0.0.1:3333");
    assert_eq!(dev.mock_ws, MOCK_WS_URL);
    assert_eq!(dev.toss_rest, "http://127.0.0.1:5555");
    assert_eq!(dev.toss_ws, "ws://127.0.0.1:6666/ws/v1");
}

#[test]
fn route_parser_enforces_kis_and_toss_routes_and_rest_prefix_allowlist_without_traversal() {
    assert_eq!(
        parse_route("/kis/real/rest/oauth2/tokenP"),
        Ok(BridgeRoute::Rest {
            target: BridgeTarget::Kis(KisEnv::Real),
            prefix: RestPrefix::Oauth2,
            upstream_path: "/oauth2/tokenP".to_string(),
        })
    );
    assert_eq!(
        parse_route("/kis/mock/rest/uapi/domestic-stock/v1/trading/order-cash"),
        Ok(BridgeRoute::Rest {
            target: BridgeTarget::Kis(KisEnv::Mock),
            prefix: RestPrefix::Uapi,
            upstream_path: "/uapi/domestic-stock/v1/trading/order-cash".to_string(),
        })
    );
    assert_eq!(
        parse_route("/toss/rest/oauth2/token"),
        Ok(BridgeRoute::Rest {
            target: BridgeTarget::Toss,
            prefix: RestPrefix::Oauth2,
            upstream_path: "/oauth2/token".to_string(),
        })
    );
    assert_eq!(
        parse_route("/toss/rest/api/v1/orders"),
        Ok(BridgeRoute::Rest {
            target: BridgeTarget::Toss,
            prefix: RestPrefix::ApiV1,
            upstream_path: "/api/v1/orders".to_string(),
        })
    );
    assert_eq!(parse_route("/kis/real/ws"), Ok(BridgeRoute::Ws { target: BridgeTarget::Kis(KisEnv::Real) }));
    assert_eq!(parse_route("/kis/mock/ws"), Ok(BridgeRoute::Ws { target: BridgeTarget::Kis(KisEnv::Mock) }));
    assert_eq!(parse_route("/toss/ws"), Ok(BridgeRoute::Ws { target: BridgeTarget::Toss }));

    assert_eq!(parse_route("/kis/real/rest/admin/secret"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/kis/real/rest/api/v1/orders"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/kis/real/rest/uapi/../admin"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/kis/real/rest/uapi/%2e%2e/admin"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/kis/real/rest/uapi//double"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/kis/real/rest/uapi/@evil"), Err(StatusCode::FORBIDDEN));

    assert_eq!(parse_route("/toss/rest/admin"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest/uapi/secret"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest/api/v1/../secret"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest/api/v1/%2e%2e/secret"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest/api/v1//double"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest/api/v1/@evil"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/rest"), Err(StatusCode::FORBIDDEN));
    assert_eq!(parse_route("/toss/ws/extra"), Err(StatusCode::NOT_FOUND));
    assert_eq!(parse_route("/other/path"), Err(StatusCode::NOT_FOUND));
}

#[test]
fn wss_tls_support_is_enabled_in_tokio_tungstenite() {
    tauri::async_runtime::block_on(async {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tauri::async_runtime::spawn(async move {
            let _ = listener.accept().await;
        });
        let err = connect_async(format!("wss://127.0.0.1:{port}/ws/v1")).await.unwrap_err();
        assert!(!matches!(err, WsError::Url(UrlError::TlsFeatureNotEnabled)), "wss TLS 기능이 비활성입니다: {err:?}");
    });
}

#[test]
fn path_and_header_guards_reject_encoded_traversal_controls_and_duplicate_headers() {
    for bad in [
        "/uapi/..;/secret",
        "/uapi/%252e%252e/secret",
        "/uapi/a%00b",
        "/uapi/a%0d%0ab",
        "/uapi/%2",
        "/uapi/foo;..",
    ] {
        assert!(!is_safe_path(bad), "위험 경로가 통과했습니다: {bad}");
    }
    assert!(is_safe_path("/uapi/domestic-stock/v1/trading/order-cash"));

    let mut dup_origin = HeaderMap::new();
    dup_origin.append(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
    dup_origin.append(ORIGIN, HeaderValue::from_static("https://evil.example"));
    assert!(!has_allowed_origin(&dup_origin, DEFAULT_VAULT_ORIGIN));

    let mut dup_ticket = HeaderMap::new();
    dup_ticket.append(TICKET_HEADER, HeaderValue::from_static("ticket-1"));
    dup_ticket.append(TICKET_HEADER, HeaderValue::from_static("ticket-2"));
    assert!(!has_valid_rest_ticket(&dup_ticket, "ticket-1"));
}

#[test]
fn accept_loop_survives_transient_error_and_serves_next_connection() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct FlakyAcceptor {
        listener: TcpListener,
        calls: AtomicUsize,
    }

    impl AcceptClient for FlakyAcceptor {
        async fn accept(&self) -> std::io::Result<TcpStream> {
            match self.calls.fetch_add(1, Ordering::SeqCst) {
                0 => Err(std::io::Error::new(std::io::ErrorKind::ConnectionAborted, "transient accept failure")),
                1 => {
                    let (stream, _) = self.listener.accept().await?;
                    Ok(stream)
                }
                _ => std::future::pending().await,
            }
        }
    }

    tauri::async_runtime::block_on(async {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let log_ref = logs.clone();
        let state = Arc::new(BridgeState {
            allowed_origin: DEFAULT_VAULT_ORIGIN.to_string(),
            ticket: "test-ticket".to_string(),
            targets: BridgeTargets::production(),
            client: reqwest::Client::new(),
            log: Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())),
        });
        let handle = tauri::async_runtime::spawn(serve_loop(
            FlakyAcceptor { listener, calls: AtomicUsize::new(0) },
            state,
        ));
        let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().unwrap();
        let response = client
            .get(format!("http://127.0.0.1:{port}/kis/real/rest/uapi/test"))
            .send()
            .await
            .expect("일시적 accept 오류 뒤에도 다음 연결을 받아야 한다");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        handle.abort();
        let recorded = logs.lock().unwrap();
        assert!(recorded.iter().any(|line| line.contains("accept")), "{recorded:?}");
    });
}
