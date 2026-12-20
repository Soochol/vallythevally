use super::guard::{extract_ws_bearer_header, has_allowed_origin, has_valid_rest_ticket, is_safe_path};
use super::response::PRIVATE_NETWORK_HEADER;
use super::*;
use futures_util::{SinkExt, StreamExt};
use http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL,
};
use http::{HeaderMap, Method};
use http_body_util::BodyExt;
use std::sync::Mutex;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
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
fn rest_bridge_enforces_origin_ticket_prefix_header_allowlist_and_cors() {
    tauri::async_runtime::block_on(async {
        let (real_rest, recorded) = spawn_fake_rest().await;
        let (mock_rest, mock_recorded) = spawn_fake_rest().await;
        let targets = BridgeTargets {
            real_rest,
            mock_rest,
            real_ws: REAL_WS_URL.into(),
            mock_ws: MOCK_WS_URL.into(),
            toss_rest: TOSS_REST_BASE.into(),
            toss_ws: TOSS_WS_URL.into(),
        };
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let log_ref = logs.clone();
        let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())))
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", handle.port());

        let no_origin = client.get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance")).send().await.unwrap();
        assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

        let app_origin = client
            .get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance"))
            .header(ORIGIN, "https://tikk.trading")
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(app_origin.status(), StatusCode::FORBIDDEN);

        let bad_ticket = client
            .get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, "wrong-ticket")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_ticket.status(), StatusCode::UNAUTHORIZED);

        let bad_prefix = client
            .get(format!("{base}/kis/real/rest/internal/nope"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(bad_prefix.status(), StatusCode::FORBIDDEN);

        let bad_method = client
            .delete(format!("{base}/kis/real/rest/uapi/test"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(bad_method.status(), StatusCode::METHOD_NOT_ALLOWED);

        assert!(recorded.entries.lock().unwrap().is_empty(), "거절된 요청은 상류에 닿지 않아야 합니다");

        let preflight = client
            .request(Method::OPTIONS, format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
        assert_eq!(preflight.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), DEFAULT_VAULT_ORIGIN);
        assert_eq!(preflight.headers().get(PRIVATE_NETWORK_HEADER).unwrap(), "true");
        assert_eq!(
            preflight.headers().get("access-control-allow-headers").unwrap(),
            "content-type, accept, authorization, appkey, appsecret, tr_id, tr_cont, custtype, hashkey, gt_uid, x-tikk-bridge-ticket"
        );
        assert_eq!(preflight.headers().get("access-control-expose-headers").unwrap(), "content-type, tr_cont, tr_id, gt_uid");

        let ok = client
            .post(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(CONTENT_TYPE, "application/json")
            .header("appkey", "PS-CANARY-APPKEY-1")
            .header("appsecret", "CANARY-SECRET-1")
            .header("authorization", "Bearer CANARY-TOKEN-1")
            .header("tr_id", "TTTC0012U")
            .header("cookie", "should-not-forward=1")
            .header("x-evil", "strip-me")
            .body(r#"{"PDNO":"005930"}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), DEFAULT_VAULT_ORIGIN);
        assert_eq!(ok.headers().get("tr_cont").unwrap(), "M");
        assert!(ok.headers().get("x-internal-drop").is_none());
        assert_eq!(ok.text().await.unwrap(), r#"{"rt_cd":"0"}"#);

        {
            let seen = recorded.entries.lock().unwrap();
            assert_eq!(seen.len(), 1);
            assert_eq!(seen[0].method, "POST");
            assert_eq!(seen[0].uri, "/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356");
            assert_eq!(seen[0].body, r#"{"PDNO":"005930"}"#);
            let header_names: Vec<&str> = seen[0].headers.iter().map(|(name, _)| name.as_str()).collect();
            assert!(header_names.contains(&"appkey"));
            assert!(header_names.contains(&"appsecret"));
            assert!(header_names.contains(&"authorization"));
            assert!(header_names.contains(&"tr_id"));
            assert!(!header_names.contains(&"cookie"));
            assert!(!header_names.contains(&"origin"));
            assert!(!header_names.contains(&TICKET_HEADER));
            assert!(!header_names.contains(&"x-evil"));
        }

        let mock_ok = client
            .post(format!("{base}/kis/mock/rest/oauth2/tokenP"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(CONTENT_TYPE, "application/json")
            .body(r#"{"grant_type":"client_credentials"}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(mock_ok.status(), StatusCode::OK);
        assert_eq!(mock_recorded.entries.lock().unwrap().len(), 1);
    });
}

#[test]
fn toss_rest_bridge_enforces_origin_ticket_headers_cors_and_status_passthrough() {
    tauri::async_runtime::block_on(async {
        let (toss_rest, recorded) = spawn_fake_toss_rest().await;
        let targets = BridgeTargets {
            real_rest: REAL_REST_BASE.into(),
            mock_rest: MOCK_REST_BASE.into(),
            real_ws: REAL_WS_URL.into(),
            mock_ws: MOCK_WS_URL.into(),
            toss_rest,
            toss_ws: TOSS_WS_URL.into(),
        };
        let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(|_| {})).await.unwrap();
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", handle.port());

        let no_origin = client.get(format!("{base}/toss/rest/api/v1/orders")).send().await.unwrap();
        assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

        let wrong_origin = client
            .get(format!("{base}/toss/rest/api/v1/orders"))
            .header(ORIGIN, "https://tikk.trading")
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_origin.status(), StatusCode::FORBIDDEN);

        let bad_ticket = client
            .get(format!("{base}/toss/rest/api/v1/orders"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, "wrong-ticket")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_ticket.status(), StatusCode::UNAUTHORIZED);

        let bad_prefix = client
            .get(format!("{base}/toss/rest/admin"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(bad_prefix.status(), StatusCode::FORBIDDEN);

        let bad_method = client
            .delete(format!("{base}/toss/rest/api/v1/orders"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .send()
            .await
            .unwrap();
        assert_eq!(bad_method.status(), StatusCode::METHOD_NOT_ALLOWED);

        assert!(recorded.entries.lock().unwrap().is_empty(), "거절된 토스 요청은 상류에 닿지 않아야 합니다");

        let preflight = client
            .request(Method::OPTIONS, format!("{base}/toss/rest/api/v1/orders"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
        assert_eq!(preflight.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), DEFAULT_VAULT_ORIGIN);
        assert_eq!(preflight.headers().get(PRIVATE_NETWORK_HEADER).unwrap(), "true");
        assert_eq!(
            preflight.headers().get("access-control-allow-headers").unwrap(),
            "content-type, accept, authorization, x-tossinvest-account, x-tikk-bridge-ticket"
        );
        assert_eq!(
            preflight.headers().get("access-control-expose-headers").unwrap(),
            "content-type, x-request-id, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, retry-after, www-authenticate"
        );

        let token_res = client
            .post(format!("{base}/toss/rest/oauth2/token"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header("accept", "application/json")
            .body("grant_type=client_credentials&client_id=cid&client_secret=csec")
            .send()
            .await
            .unwrap();
        assert_eq!(token_res.status(), StatusCode::OK);
        assert_eq!(token_res.headers().get(CACHE_CONTROL).unwrap(), "no-store");
        assert_eq!(token_res.headers().get("x-request-id").unwrap(), "req-toss-123");
        assert_eq!(token_res.headers().get("x-ratelimit-limit").unwrap(), "100");
        assert_eq!(token_res.headers().get("x-ratelimit-remaining").unwrap(), "99");
        assert_eq!(token_res.headers().get("x-ratelimit-reset").unwrap(), "1700000000");
        assert_eq!(token_res.headers().get("retry-after").unwrap(), "5");
        assert_eq!(token_res.headers().get("www-authenticate").unwrap(), "Bearer realm=\"toss\"");
        assert!(token_res.headers().get("tr_cont").is_none());
        assert!(token_res.headers().get("x-internal-drop").is_none());

        let order_res = client
            .post(format!("{base}/toss/rest/api/v1/orders?market=KRX"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(CONTENT_TYPE, "application/json")
            .header(AUTHORIZATION, "Bearer toss-jwt-1")
            .header("x-tossinvest-account", "acct-01")
            .header("appkey", "kis-only-drop")
            .header("appsecret", "kis-only-secret")
            .header("tr_id", "kis-only-tr")
            .header(COOKIE, "session=strip")
            .body(r#"{"symbol":"A005930","qty":1}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(order_res.status(), StatusCode::OK);
        assert_eq!(order_res.text().await.unwrap(), r#"{"status":"ok"}"#);

        let conflict = client
            .post(format!("{base}/toss/rest/api/v1/orders/conflict"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(AUTHORIZATION, "Bearer toss-jwt-1")
            .header("x-tossinvest-account", "acct-01")
            .send()
            .await
            .unwrap();
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        assert_eq!(conflict.headers().get("x-request-id").unwrap(), "req-toss-123");
        assert_eq!(conflict.text().await.unwrap(), r#"{"code":"DUPLICATE_ORDER","message":"conflict"}"#);

        let rate_limited = client
            .get(format!("{base}/toss/rest/api/v1/orders/ratelimit"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header(AUTHORIZATION, "Bearer toss-jwt-1")
            .send()
            .await
            .unwrap();
        assert_eq!(rate_limited.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(rate_limited.headers().get("retry-after").unwrap(), "5");
        assert_eq!(rate_limited.text().await.unwrap(), r#"{"code":"RATE_LIMITED","message":"slow down"}"#);

        let seen = recorded.entries.lock().unwrap();
        assert_eq!(seen.len(), 4);
        assert_eq!(seen[0].method, "POST");
        assert_eq!(seen[0].uri, "/oauth2/token");
        assert!(seen[0].headers.iter().any(|(k, v)| k == "content-type" && v == "application/x-www-form-urlencoded"));
        assert_eq!(seen[0].body, "grant_type=client_credentials&client_id=cid&client_secret=csec");

        assert_eq!(seen[1].method, "POST");
        assert_eq!(seen[1].uri, "/api/v1/orders?market=KRX");
        assert_eq!(seen[1].body, r#"{"symbol":"A005930","qty":1}"#);
        let order_headers: Vec<&str> = seen[1].headers.iter().map(|(name, _)| name.as_str()).collect();
        assert!(order_headers.contains(&"content-type"));
        assert!(order_headers.contains(&"authorization"));
        assert!(order_headers.contains(&"x-tossinvest-account"));
        assert!(!order_headers.contains(&TICKET_HEADER));
        assert!(!order_headers.contains(&"origin"));
        assert!(!order_headers.contains(&"cookie"));
        assert!(!order_headers.contains(&"appkey"));
        assert!(!order_headers.contains(&"appsecret"));
        assert!(!order_headers.contains(&"tr_id"));
    });
}

#[test]
fn ws_bridge_enforces_origin_and_ticket_strips_protocol_upstream_and_relays_frames() {
    tauri::async_runtime::block_on(async {
        let (real_ws, seen_protocols) = spawn_fake_ws().await;
        let targets = BridgeTargets {
            real_rest: REAL_REST_BASE.into(),
            mock_rest: MOCK_REST_BASE.into(),
            real_ws,
            mock_ws: MOCK_WS_URL.into(),
            toss_rest: TOSS_REST_BASE.into(),
            toss_ws: TOSS_WS_URL.into(),
        };
        let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(|_| {})).await.unwrap();
        let ws_url = format!("ws://127.0.0.1:{}/kis/real/ws", handle.port());

        let mut wrong_origin = ws_url.clone().into_client_request().unwrap();
        wrong_origin.headers_mut().insert(ORIGIN, HeaderValue::from_static("https://tikk.trading"));
        wrong_origin
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
        assert!(connect_async(wrong_origin).await.is_err());

        let mut wrong_ticket = ws_url.clone().into_client_request().unwrap();
        wrong_ticket.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        wrong_ticket.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static("tikk-bridge.bad"));
        assert!(connect_async(wrong_ticket).await.is_err());

        let expected_proto = format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket());
        let mut valid = ws_url.into_client_request().unwrap();
        valid.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        valid.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&expected_proto).unwrap());
        let (mut ws, response) = connect_async(valid).await.unwrap();
        assert_eq!(response.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()), Some(expected_proto.as_str()));

        let ping = ws.next().await.unwrap().unwrap();
        assert_eq!(ping, Message::Text(r#"{"header":{"tr_id":"PINGPONG"}}"#.into()));
        ws.send(Message::Text("subscribe:H0STCNI0".into())).await.unwrap();
        let echoed = ws.next().await.unwrap().unwrap();
        assert_eq!(echoed, Message::Text("echo:subscribe:H0STCNI0".into()));
        let _ = ws.close(None).await;

        assert!(seen_protocols.lock().unwrap().is_empty(), "입장권이 든 Sec-WebSocket-Protocol을 상류 한투에 넘기면 안 됩니다");
    });
}

#[test]
fn toss_ws_bridge_enforces_ticket_and_bearer_attaches_upstream_auth_and_relays_frames() {
    tauri::async_runtime::block_on(async {
        let (toss_ws, handshakes) = spawn_fake_toss_ws().await;
        let targets = BridgeTargets {
            real_rest: REAL_REST_BASE.into(),
            mock_rest: MOCK_REST_BASE.into(),
            real_ws: REAL_WS_URL.into(),
            mock_ws: MOCK_WS_URL.into(),
            toss_rest: TOSS_REST_BASE.into(),
            toss_ws,
        };
        let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(|_| {})).await.unwrap();
        let ws_url = format!("ws://127.0.0.1:{}/toss/ws", handle.port());
        let expected_ticket_proto = format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket());
        let jwt = "eyJhbGciOiJIUzI1NiJ9.payload.sig";
        let bearer_proto = format!("{WS_BEARER_PREFIX}{jwt}");

        let mut wrong_origin = ws_url.clone().into_client_request().unwrap();
        wrong_origin.headers_mut().insert(ORIGIN, HeaderValue::from_static("https://tikk.trading"));
        wrong_origin
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{expected_ticket_proto}, {bearer_proto}")).unwrap());
        assert!(matches!(connect_async(wrong_origin).await, Err(WsError::Http(resp)) if resp.status() == StatusCode::FORBIDDEN));

        let mut missing_bearer = ws_url.clone().into_client_request().unwrap();
        missing_bearer.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        missing_bearer.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&expected_ticket_proto).unwrap());
        assert!(matches!(connect_async(missing_bearer).await, Err(WsError::Http(resp)) if resp.status() == StatusCode::UNAUTHORIZED));

        let mut empty_bearer = ws_url.clone().into_client_request().unwrap();
        empty_bearer.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        empty_bearer
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{expected_ticket_proto}, {WS_BEARER_PREFIX}")).unwrap());
        assert!(matches!(connect_async(empty_bearer).await, Err(WsError::Http(resp)) if resp.status() == StatusCode::UNAUTHORIZED));

        let mut space_in_bearer = ws_url.clone().into_client_request().unwrap();
        space_in_bearer.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        space_in_bearer
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{expected_ticket_proto}, {WS_BEARER_PREFIX}bad token")).unwrap());
        assert!(matches!(connect_async(space_in_bearer).await, Err(WsError::Http(resp)) if resp.status() == StatusCode::UNAUTHORIZED));

        let mut missing_ticket = ws_url.clone().into_client_request().unwrap();
        missing_ticket.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        missing_ticket.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&bearer_proto).unwrap());
        assert!(matches!(connect_async(missing_ticket).await, Err(WsError::Http(resp)) if resp.status() == StatusCode::UNAUTHORIZED));

        assert!(handshakes.lock().unwrap().is_empty());

        let mut valid = ws_url.clone().into_client_request().unwrap();
        valid.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        valid.headers_mut().insert(COOKIE, HeaderValue::from_static("session=do-not-forward"));
        valid
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{bearer_proto}, {expected_ticket_proto}")).unwrap());
        let (mut ws, response) = connect_async(valid).await.unwrap();
        let echoed_protos: Vec<&str> = response
            .headers()
            .get_all(SEC_WEBSOCKET_PROTOCOL)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(echoed_protos, vec![expected_ticket_proto.as_str()]);
        assert!(!echoed_protos.iter().any(|proto| proto.contains(jwt)));

        ws.send(Message::Text("PING".into())).await.unwrap();
        assert_eq!(ws.next().await.unwrap().unwrap(), Message::Text(r#"{"type":"pong"}"#.into()));

        ws.send(Message::Text("trigger-revoke".into())).await.unwrap();
        assert_eq!(ws.next().await.unwrap().unwrap(), Message::Text(r#"{"type":"auth-revoked"}"#.into()));

        let _ = ws.close(None).await;

        let seen = handshakes.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(seen[0].headers.iter().any(|(k, v)| k == "authorization" && v == &format!("Bearer {jwt}")));
        assert!(!seen[0].headers.iter().any(|(k, _)| k == "sec-websocket-protocol"));
        assert!(!seen[0].headers.iter().any(|(k, _)| k == "origin"));
        assert!(!seen[0].headers.iter().any(|(k, _)| k == "cookie"));
    });
}

#[test]
fn bridge_logs_and_error_bodies_never_record_appkey_secret_token_ticket_or_body() {
    tauri::async_runtime::block_on(async {
        let (real_rest, _) = spawn_fake_rest().await;
        let (real_ws, _) = spawn_fake_ws().await;
        let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);
        let targets = BridgeTargets {
            real_rest,
            mock_rest: format!("http://127.0.0.1:{dead_port}"),
            real_ws,
            mock_ws: format!("ws://127.0.0.1:{dead_port}"),
            toss_rest: format!("http://127.0.0.1:{dead_port}"),
            toss_ws: format!("ws://127.0.0.1:{dead_port}/ws/v1"),
        };
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let log_ref = logs.clone();
        let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())))
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", handle.port());

        let canaries = [
            "PS-CANARY-APPKEY-999",
            "CANARY-APPSECRET-888",
            "CANARY-BEARER-777",
            "CANARY-APPROVAL-666",
            "CANARY-ORDER-BODY-555",
            "50012356",
            handle.ticket(),
        ];

        let ok = client
            .post(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header("appkey", canaries[0])
            .header("appsecret", canaries[1])
            .header("authorization", format!("Bearer {}", canaries[2]))
            .body(format!(r#"{{"note":"{}"}}"#, canaries[4]))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);

        let failed = client
            .post(format!("{base}/kis/mock/rest/oauth2/tokenP"))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, handle.ticket())
            .header("appkey", canaries[0])
            .header("appsecret", canaries[1])
            .body(format!(r#"{{"appkey":"{}","appsecret":"{}"}}"#, canaries[0], canaries[1]))
            .send()
            .await
            .unwrap();
        assert_eq!(failed.status(), StatusCode::BAD_GATEWAY);
        let error_body = failed.text().await.unwrap();

        let mut ws_req = format!("ws://127.0.0.1:{}/kis/real/ws", handle.port()).into_client_request().unwrap();
        ws_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        ws_req
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
        let (mut ws, _) = connect_async(ws_req).await.unwrap();
        let _ = ws.next().await;
        ws.send(Message::Text(format!(r#"{{"approval_key":"{}"}}"#, canaries[3]).into())).await.unwrap();
        let _ = ws.next().await;
        let _ = ws.close(None).await;
        tokio::time::sleep(Duration::from_millis(50)).await;

        let mut dead_ws_req = format!("ws://127.0.0.1:{}/kis/mock/ws", handle.port()).into_client_request().unwrap();
        dead_ws_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        dead_ws_req
            .headers_mut()
            .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
        assert!(connect_async(dead_ws_req).await.is_err());

        let recorded_logs = logs.lock().unwrap();
        assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] rest real /uapi/ status=200 ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] rest mock /oauth2/ status=502 ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] ws real open ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] ws mock error ")), "{recorded_logs:?}");
        for canary in canaries {
            assert!(!error_body.contains(canary), "오류 본문에 비밀값 {canary}가 포함됐습니다: {error_body}");
            for line in recorded_logs.iter() {
                assert!(!line.contains(canary), "로그에 비밀값 {canary}가 포함됐습니다: {line}");
            }
        }
    });
}

#[test]
fn toss_bridge_logs_and_error_bodies_never_record_bearer_secret_ticket_or_bodies() {
    tauri::async_runtime::block_on(async {
        let (toss_rest_ok, _) = spawn_fake_toss_rest().await;
        let (toss_ws_ok, _) = spawn_fake_toss_ws().await;
        let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);

        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let log_ref = logs.clone();
        let ok_targets = BridgeTargets {
            real_rest: REAL_REST_BASE.into(),
            mock_rest: MOCK_REST_BASE.into(),
            real_ws: REAL_WS_URL.into(),
            mock_ws: MOCK_WS_URL.into(),
            toss_rest: toss_rest_ok,
            toss_ws: toss_ws_ok,
        };
        let ok_handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), ok_targets, Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())))
            .await
            .unwrap();

        let log_ref_dead = logs.clone();
        let dead_targets = BridgeTargets {
            real_rest: REAL_REST_BASE.into(),
            mock_rest: MOCK_REST_BASE.into(),
            real_ws: REAL_WS_URL.into(),
            mock_ws: MOCK_WS_URL.into(),
            toss_rest: format!("http://127.0.0.1:{dead_port}"),
            toss_ws: format!("ws://127.0.0.1:{dead_port}/ws/v1"),
        };
        let dead_handle = start_with(
            DEFAULT_VAULT_ORIGIN.to_string(),
            dead_targets,
            Arc::new(move |line| log_ref_dead.lock().unwrap().push(line.to_string())),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let bearer_canary = "TOSS-BEARER-JWT-CANARY-991";
        let secret_canary = "TOSS-CLIENT-SECRET-CANARY-882";
        let account_canary = "TOSS-ACCT-CANARY-773";
        let body_canary = "TOSS-ORDER-BODY-CANARY-664";
        let canaries = [
            bearer_canary,
            secret_canary,
            account_canary,
            body_canary,
            ok_handle.ticket(),
            dead_handle.ticket(),
            "secret-subpath",
            "secret_q=1",
        ];

        let token_ok = client
            .post(format!("http://127.0.0.1:{}/toss/rest/oauth2/token?secret_q=1", ok_handle.port()))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, ok_handle.ticket())
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(format!("grant_type=client_credentials&client_secret={secret_canary}"))
            .send()
            .await
            .unwrap();
        assert_eq!(token_ok.status(), StatusCode::OK);

        let order_ok = client
            .post(format!("http://127.0.0.1:{}/toss/rest/api/v1/secret-subpath?secret_q=1", ok_handle.port()))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, ok_handle.ticket())
            .header(AUTHORIZATION, format!("Bearer {bearer_canary}"))
            .header("x-tossinvest-account", account_canary)
            .body(format!(r#"{{"note":"{body_canary}"}}"#))
            .send()
            .await
            .unwrap();
        assert_eq!(order_ok.status(), StatusCode::OK);

        let rest_fail = client
            .post(format!("http://127.0.0.1:{}/toss/rest/api/v1/secret-subpath?secret_q=1", dead_handle.port()))
            .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
            .header(TICKET_HEADER, dead_handle.ticket())
            .header(AUTHORIZATION, format!("Bearer {bearer_canary}"))
            .header("x-tossinvest-account", account_canary)
            .body(format!(r#"{{"client_secret":"{secret_canary}","body":"{body_canary}"}}"#))
            .send()
            .await
            .unwrap();
        assert_eq!(rest_fail.status(), StatusCode::BAD_GATEWAY);
        let rest_error_body = rest_fail.text().await.unwrap();

        let mut ws_ok_req = format!("ws://127.0.0.1:{}/toss/ws", ok_handle.port()).into_client_request().unwrap();
        ws_ok_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        ws_ok_req.headers_mut().insert(
            SEC_WEBSOCKET_PROTOCOL,
            HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}, {WS_BEARER_PREFIX}{bearer_canary}", ok_handle.ticket())).unwrap(),
        );
        let (mut ws, _) = connect_async(ws_ok_req).await.unwrap();
        ws.send(Message::Text(format!(r#"{{"secret":"{body_canary}"}}"#).into())).await.unwrap();
        let _ = ws.next().await;
        let _ = ws.close(None).await;
        tokio::time::sleep(Duration::from_millis(50)).await;

        let mut ws_dead_req = format!("ws://127.0.0.1:{}/toss/ws", dead_handle.port()).into_client_request().unwrap();
        ws_dead_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        ws_dead_req.headers_mut().insert(
            SEC_WEBSOCKET_PROTOCOL,
            HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}, {WS_BEARER_PREFIX}{bearer_canary}", dead_handle.ticket())).unwrap(),
        );
        let ws_error_body = match connect_async(ws_dead_req).await {
            Err(WsError::Http(resp)) => String::from_utf8_lossy(resp.body().as_deref().unwrap_or(&[])).to_string(),
            other => panic!("예상하지 못한 WS 오류: {other:?}"),
        };

        let recorded_logs = logs.lock().unwrap();
        assert!(recorded_logs.iter().any(|line| line.starts_with("[toss-bridge] rest /oauth2/ status=200 ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[toss-bridge] rest /api/v1/ status=200 ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[toss-bridge] rest /api/v1/ status=502 ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[toss-bridge] ws open ")), "{recorded_logs:?}");
        assert!(recorded_logs.iter().any(|line| line.starts_with("[toss-bridge] ws error ")), "{recorded_logs:?}");

        for canary in canaries {
            assert!(!rest_error_body.contains(canary), "REST 오류 본문에 비밀값 {canary}가 포함됐습니다: {rest_error_body}");
            assert!(!ws_error_body.contains(canary), "WS 오류 본문에 비밀값 {canary}가 포함됐습니다: {ws_error_body}");
            for line in recorded_logs.iter() {
                assert!(!line.contains(canary), "토스 다리 로그에 비밀값 {canary}가 포함됐습니다: {line}");
            }
        }
    });
}

#[test]
fn ws_bearer_extractor_rejects_empty_control_whitespace_and_duplicate_entries() {
    for bad in [
        "",
        "tikk-bearer.",
        "tikk-bearer.has space",
        "tikk-bearer.has\ttab",
        "tikk-bearer.one, tikk-bearer.two",
    ] {
        let mut headers = HeaderMap::new();
        if let Ok(value) = HeaderValue::from_str(bad) {
            headers.insert(SEC_WEBSOCKET_PROTOCOL, value);
        }
        assert!(extract_ws_bearer_header(&headers).is_none(), "잘못된 토큰 헤더가 통과했습니다: {bad:?}");
    }

    let mut headers = HeaderMap::new();
    headers.insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static("tikk-bridge.t1, tikk-bearer.abc.def-123_~"));
    assert_eq!(extract_ws_bearer_header(&headers), Some(HeaderValue::from_static("Bearer abc.def-123_~")));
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

#[test]
fn startup_failure_falls_back_to_none_and_shell_info_reports_no_bridge() {
    let mut logged = Vec::new();
    let bridge = start_optional_with(
        || Err("address in use".to_string()),
        |line| logged.push(line.to_string()),
    );
    assert!(bridge.is_none());
    assert_eq!(logged.len(), 1);
    assert!(logged[0].contains("[kis-bridge]"));

    let without_bridge = serde_json::to_value(shell_info_from("0.1.0".to_string(), bridge.as_ref())).unwrap();
    assert_eq!(
        without_bridge,
        serde_json::json!({
            "version": "0.1.0",
            "kisBridgePort": null,
            "kisBridgeTicket": null,
            "tossBridgePort": null,
            "tossBridgeTicket": null,
        })
    );

    let active = KisBridgeHandle { port: 41234, ticket: "ticket-abc".to_string() };
    let with_bridge = serde_json::to_value(shell_info_from("0.1.0".to_string(), Some(&active))).unwrap();
    assert_eq!(
        with_bridge,
        serde_json::json!({
            "version": "0.1.0",
            "kisBridgePort": 41234,
            "kisBridgeTicket": "ticket-abc",
            "tossBridgePort": 41234,
            "tossBridgeTicket": "ticket-abc",
        })
    );
}
