use super::super::response::PRIVATE_NETWORK_HEADER;
use super::super::*;
use super::{spawn_fake_rest, spawn_fake_ws, until_logged};
use futures_util::{SinkExt, StreamExt};
use http::Method;
use http::header::{ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_TYPE, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL};
use std::sync::Mutex;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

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
            .header(ORIGIN, "https://retrading.io")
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
        wrong_origin.headers_mut().insert(ORIGIN, HeaderValue::from_static("https://retrading.io"));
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
        until_logged(&logs, "[kis-bridge] ws real closed ").await;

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
