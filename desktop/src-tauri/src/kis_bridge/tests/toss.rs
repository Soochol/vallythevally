use super::super::guard::extract_ws_bearer_header;
use super::super::response::PRIVATE_NETWORK_HEADER;
use super::super::*;
use super::{spawn_fake_toss_rest, spawn_fake_toss_ws, until_logged};
use futures_util::{SinkExt, StreamExt};
use http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL,
};
use http::{HeaderMap, Method};
use std::sync::Mutex;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::error::Error as WsError;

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
            .header(ORIGIN, "https://retrading.io")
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
        wrong_origin.headers_mut().insert(ORIGIN, HeaderValue::from_static("https://retrading.io"));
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
        until_logged(&logs, "[toss-bridge] ws closed ").await;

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
