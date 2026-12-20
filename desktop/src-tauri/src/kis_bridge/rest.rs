use super::guard::has_valid_rest_ticket;
use super::response::{append_cors_headers, is_forwarded_request_header, is_forwarded_response_header, plain_response, preflight_response};
use super::{BridgeState, BridgeTarget, MAX_REQUEST_BODY_BYTES, MAX_RESPONSE_BODY_BYTES, RestPrefix, format_rest_log};
use bytes::Bytes;
use http::header::CACHE_CONTROL;
use http::{Method, Request, Response, StatusCode};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use std::sync::Arc;
use std::time::Instant;

pub(super) async fn handle_rest(
    req: Request<Incoming>,
    target: BridgeTarget,
    prefix: RestPrefix,
    upstream_path: String,
    state: Arc<BridgeState>,
) -> Response<Full<Bytes>> {
    let broker = target.broker();
    let origin = state.allowed_origin.as_str();
    if req.method() == Method::OPTIONS {
        return preflight_response(broker, origin);
    }
    if req.method() != Method::GET && req.method() != Method::POST {
        return plain_response(StatusCode::METHOD_NOT_ALLOWED, "허용되지 않은 메서드입니다", Some((broker, origin)));
    }
    if !has_valid_rest_ticket(req.headers(), &state.ticket) {
        return plain_response(StatusCode::UNAUTHORIZED, "입장권이 맞지 않습니다", Some((broker, origin)));
    }
    let started = Instant::now();
    let method = req.method().clone();
    let query = req.uri().query().map(str::to_string);
    let request_headers = req.headers().clone();
    let collected = match Limited::new(req.into_body(), MAX_REQUEST_BODY_BYTES).collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(_) => {
            (state.log)(&format_rest_log(target, prefix, StatusCode::PAYLOAD_TOO_LARGE.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::PAYLOAD_TOO_LARGE, "요청 본문이 너무 큽니다", Some((broker, origin)));
        }
    };
    let upstream_url = build_upstream_rest_url(state.targets.rest_base(target), &upstream_path, query.as_deref());
    let mut outbound = state.client.request(method, upstream_url);
    for (name, value) in &request_headers {
        if is_forwarded_request_header(broker, name) {
            outbound = outbound.header(name, value);
        }
    }
    if !collected.is_empty() {
        outbound = outbound.body(collected);
    }
    let upstream_response = match outbound.send().await {
        Ok(response) => response,
        Err(_) => {
            (state.log)(&format_rest_log(target, prefix, StatusCode::BAD_GATEWAY.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::BAD_GATEWAY, "상류 연결에 실패했습니다", Some((broker, origin)));
        }
    };
    let status = upstream_response.status();
    let upstream_headers = upstream_response.headers().clone();
    let response_body = match read_capped_response(upstream_response).await {
        Ok(body) => body,
        Err(_) => {
            (state.log)(&format_rest_log(target, prefix, StatusCode::BAD_GATEWAY.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::BAD_GATEWAY, "상류 응답을 읽지 못했습니다", Some((broker, origin)));
        }
    };
    (state.log)(&format_rest_log(target, prefix, status.as_u16(), started.elapsed().as_millis()));
    let mut builder = Response::builder().status(status).header(CACHE_CONTROL, "no-store");
    for (name, value) in &upstream_headers {
        if is_forwarded_response_header(broker, name) {
            builder = builder.header(name, value);
        }
    }
    builder = append_cors_headers(builder, broker, origin);
    builder.body(Full::new(response_body)).unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR, "응답을 만들 수 없습니다", Some((broker, origin))))
}

async fn read_capped_response(mut response: reqwest::Response) -> Result<Bytes, ()> {
    let mut buffer = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if buffer.len().saturating_add(chunk.len()) > MAX_RESPONSE_BODY_BYTES {
            return Err(());
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(buffer))
}

fn build_upstream_rest_url(base: &str, path: &str, query: Option<&str>) -> String {
    match query {
        Some(query) if !query.is_empty() => format!("{base}{path}?{query}"),
        _ => format!("{base}{path}"),
    }
}
