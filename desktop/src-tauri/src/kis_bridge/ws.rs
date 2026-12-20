use super::guard::{extract_ws_bearer_header, extract_ws_ticket_protocol};
use super::response::plain_response;
use super::{BridgeState, BridgeTarget, UPSTREAM_CONNECT_TIMEOUT, format_ws_log};
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::header::{AUTHORIZATION, CONNECTION, HeaderValue, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_PROTOCOL, UPGRADE};
use http::{Method, Request, Response, StatusCode};
use http_body_util::Full;
use hyper::body::Incoming;
use hyper_util::rt::TokioIo;
use std::sync::Arc;
use std::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use tokio_tungstenite::{WebSocketStream, connect_async};

enum WsUpstreamAuth {
    None,
    Bearer(HeaderValue),
}

pub(super) async fn handle_ws_upgrade(req: Request<Incoming>, target: BridgeTarget, state: Arc<BridgeState>) -> Response<Full<Bytes>> {
    let broker = target.broker();
    let origin = state.allowed_origin.as_str();
    if req.method() != Method::GET {
        return plain_response(StatusCode::METHOD_NOT_ALLOWED, "허용되지 않은 메서드입니다", Some((broker, origin)));
    }
    let Some(selected_protocol) = extract_ws_ticket_protocol(req.headers(), &state.ticket) else {
        return plain_response(StatusCode::UNAUTHORIZED, "입장권이 맞지 않습니다", Some((broker, origin)));
    };
    let upstream_auth = match target {
        BridgeTarget::Kis(_) => WsUpstreamAuth::None,
        BridgeTarget::Toss => {
            let Some(bearer_header) = extract_ws_bearer_header(req.headers()) else {
                return plain_response(StatusCode::UNAUTHORIZED, "인증 토큰이 없습니다", Some((broker, origin)));
            };
            WsUpstreamAuth::Bearer(bearer_header)
        }
    };
    let is_upgrade = req
        .headers()
        .get(UPGRADE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let Some(ws_key) = req.headers().get(SEC_WEBSOCKET_KEY).and_then(|value| value.to_str().ok()).map(str::to_string) else {
        return plain_response(StatusCode::BAD_REQUEST, "WebSocket 요청이 올바르지 않습니다", Some((broker, origin)));
    };
    if !is_upgrade {
        return plain_response(StatusCode::BAD_REQUEST, "WebSocket 업그레이드가 필요합니다", Some((broker, origin)));
    }
    let started = Instant::now();
    let upstream_url = state.targets.ws_url(target).to_string();
    let Ok(mut upstream_request) = upstream_url.into_client_request() else {
        (state.log)(&format_ws_log(target, "error", started.elapsed().as_millis()));
        return plain_response(StatusCode::BAD_GATEWAY, "상류 주소가 올바르지 않습니다", Some((broker, origin)));
    };
    if let WsUpstreamAuth::Bearer(authorization) = upstream_auth {
        upstream_request.headers_mut().insert(AUTHORIZATION, authorization);
    }
    let upstream_connect = tokio::time::timeout(UPSTREAM_CONNECT_TIMEOUT, connect_async(upstream_request)).await;
    let Ok(Ok((upstream_ws, _))) = upstream_connect else {
        (state.log)(&format_ws_log(target, "error", started.elapsed().as_millis()));
        return plain_response(StatusCode::BAD_GATEWAY, "상류 연결에 실패했습니다", Some((broker, origin)));
    };
    let accept_key = derive_accept_key(ws_key.as_bytes());
    let log = state.log.clone();
    (log)(&format_ws_log(target, "open", started.elapsed().as_millis()));
    let upgrade = hyper::upgrade::on(req);
    tauri::async_runtime::spawn(async move {
        if let Ok(upgraded) = upgrade.await {
            let client_ws = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
            relay_websockets(client_ws, upstream_ws).await;
        }
        (log)(&format_ws_log(target, "closed", started.elapsed().as_millis()));
    });
    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(UPGRADE, "websocket")
        .header(CONNECTION, "Upgrade")
        .header(SEC_WEBSOCKET_ACCEPT, accept_key)
        .header(SEC_WEBSOCKET_PROTOCOL, selected_protocol)
        .body(Full::new(Bytes::new()))
        .unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR, "응답을 만들 수 없습니다", Some((broker, origin))))
}

async fn relay_websockets<A, B>(client_ws: WebSocketStream<A>, upstream_ws: WebSocketStream<B>)
where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();
    let client_to_upstream = async {
        while let Some(Ok(message)) = client_rx.next().await {
            let closing = message.is_close();
            if upstream_tx.send(message).await.is_err() || closing {
                break;
            }
        }
        let _ = upstream_tx.close().await;
    };
    let upstream_to_client = async {
        while let Some(Ok(message)) = upstream_rx.next().await {
            let closing = message.is_close();
            if client_tx.send(message).await.is_err() || closing {
                break;
            }
        }
        let _ = client_tx.close().await;
    };
    futures_util::future::select(std::pin::pin!(client_to_upstream), std::pin::pin!(upstream_to_client)).await;
}
