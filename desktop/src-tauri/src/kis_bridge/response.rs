use super::{BrokerPolicy, TICKET_HEADER};
use bytes::Bytes;
use http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS, ACCESS_CONTROL_MAX_AGE, CACHE_CONTROL, CONTENT_TYPE,
    HeaderName, HeaderValue, VARY,
};
use http::{Response, StatusCode};
use http_body_util::Full;

pub(super) const PRIVATE_NETWORK_HEADER: &str = "access-control-allow-private-network";
const ALLOWED_CORS_METHODS: &str = "GET, POST, OPTIONS";

const KIS_FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "content-type",
    "accept",
    "authorization",
    "appkey",
    "appsecret",
    "tr_id",
    "tr_cont",
    "custtype",
    "hashkey",
    "gt_uid",
];

const KIS_FORWARDED_RESPONSE_HEADERS: &[&str] = &["content-type", "tr_cont", "tr_id", "gt_uid"];

const TOSS_FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "content-type",
    "accept",
    "authorization",
    "x-tossinvest-account",
];

const TOSS_FORWARDED_RESPONSE_HEADERS: &[&str] = &[
    "content-type",
    "x-request-id",
    "x-ratelimit-limit",
    "x-ratelimit-remaining",
    "x-ratelimit-reset",
    "retry-after",
    "www-authenticate",
];

fn forwarded_request_headers(broker: BrokerPolicy) -> &'static [&'static str] {
    match broker {
        BrokerPolicy::Kis => KIS_FORWARDED_REQUEST_HEADERS,
        BrokerPolicy::Toss => TOSS_FORWARDED_REQUEST_HEADERS,
    }
}

fn forwarded_response_headers(broker: BrokerPolicy) -> &'static [&'static str] {
    match broker {
        BrokerPolicy::Kis => KIS_FORWARDED_RESPONSE_HEADERS,
        BrokerPolicy::Toss => TOSS_FORWARDED_RESPONSE_HEADERS,
    }
}

fn allowed_cors_headers(broker: BrokerPolicy) -> String {
    forwarded_request_headers(broker).iter().copied().chain([TICKET_HEADER]).collect::<Vec<_>>().join(", ")
}

fn exposed_cors_headers(broker: BrokerPolicy) -> String {
    forwarded_response_headers(broker).join(", ")
}

pub(super) fn is_forwarded_request_header(broker: BrokerPolicy, name: &HeaderName) -> bool {
    forwarded_request_headers(broker).contains(&name.as_str())
}

pub(super) fn is_forwarded_response_header(broker: BrokerPolicy, name: &HeaderName) -> bool {
    forwarded_response_headers(broker).contains(&name.as_str())
}

pub(super) fn preflight_response(broker: BrokerPolicy, origin: &str) -> Response<Full<Bytes>> {
    let mut builder = Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(ACCESS_CONTROL_ALLOW_METHODS, ALLOWED_CORS_METHODS)
        .header(ACCESS_CONTROL_ALLOW_HEADERS, allowed_cors_headers(broker))
        .header(ACCESS_CONTROL_MAX_AGE, "600")
        .header(HeaderName::from_static(PRIVATE_NETWORK_HEADER), "true");
    builder = append_cors_headers(builder, broker, origin);
    builder.body(Full::new(Bytes::new())).expect("고정 preflight 응답")
}

pub(super) fn plain_response(status: StatusCode, message: &'static str, cors: Option<(BrokerPolicy, &str)>) -> Response<Full<Bytes>> {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(CACHE_CONTROL, "no-store");
    if let Some((broker, origin)) = cors {
        builder = append_cors_headers(builder, broker, origin);
    }
    builder.body(Full::new(Bytes::from_static(message.as_bytes()))).expect("고정 텍스트 응답")
}

pub(super) fn append_cors_headers(builder: http::response::Builder, broker: BrokerPolicy, origin: &str) -> http::response::Builder {
    let Ok(origin_value) = HeaderValue::from_str(origin) else {
        return builder;
    };
    builder
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, origin_value)
        .header(VARY, "Origin")
        .header(ACCESS_CONTROL_EXPOSE_HEADERS, exposed_cors_headers(broker))
}
