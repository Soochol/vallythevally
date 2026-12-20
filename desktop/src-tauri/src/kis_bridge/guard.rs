use super::{BridgeRoute, BridgeTarget, KisEnv, RestPrefix, TICKET_HEADER, WS_BEARER_PREFIX, WS_PROTOCOL_PREFIX};
use http::header::{AsHeaderName, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL};
use http::{HeaderMap, StatusCode};
use percent_encoding::percent_decode_str;
use std::borrow::Cow;
use subtle::ConstantTimeEq;

pub fn parse_route(path: &str) -> Result<BridgeRoute, StatusCode> {
    if path == "/kis/real/ws" {
        return Ok(BridgeRoute::Ws { target: BridgeTarget::Kis(KisEnv::Real) });
    }
    if path == "/kis/mock/ws" {
        return Ok(BridgeRoute::Ws { target: BridgeTarget::Kis(KisEnv::Mock) });
    }
    if path == "/toss/ws" {
        return Ok(BridgeRoute::Ws { target: BridgeTarget::Toss });
    }
    let (target, rest) = if let Some(rest) = path.strip_prefix("/kis/real/rest") {
        (BridgeTarget::Kis(KisEnv::Real), rest)
    } else if let Some(rest) = path.strip_prefix("/kis/mock/rest") {
        (BridgeTarget::Kis(KisEnv::Mock), rest)
    } else if let Some(rest) = path.strip_prefix("/toss/rest") {
        (BridgeTarget::Toss, rest)
    } else {
        return Err(StatusCode::NOT_FOUND);
    };
    let prefix = validate_rest_subpath(target, rest)?;
    Ok(BridgeRoute::Rest { target, prefix, upstream_path: rest.to_string() })
}

fn validate_rest_subpath(target: BridgeTarget, path: &str) -> Result<RestPrefix, StatusCode> {
    if !is_safe_path(path) {
        return Err(StatusCode::FORBIDDEN);
    }
    match target {
        BridgeTarget::Kis(_) => {
            if path.starts_with(RestPrefix::Oauth2.as_str()) {
                Ok(RestPrefix::Oauth2)
            } else if path.starts_with(RestPrefix::Uapi.as_str()) {
                Ok(RestPrefix::Uapi)
            } else {
                Err(StatusCode::FORBIDDEN)
            }
        }
        BridgeTarget::Toss => {
            if path.starts_with(RestPrefix::Oauth2.as_str()) {
                Ok(RestPrefix::Oauth2)
            } else if path.starts_with(RestPrefix::ApiV1.as_str()) {
                Ok(RestPrefix::ApiV1)
            } else {
                Err(StatusCode::FORBIDDEN)
            }
        }
    }
}

fn percent_decode_once(input: &str) -> Option<Cow<'_, str>> {
    let every_escape_is_complete = input
        .split('%')
        .skip(1)
        .all(|tail| tail.as_bytes().get(..2).is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit)));
    if !every_escape_is_complete {
        return None;
    }
    percent_decode_str(input).decode_utf8().ok()
}

fn is_clean_path_pass(path: &str) -> bool {
    if !path.starts_with('/') || path.contains("//") || path.contains('\\') || path.contains('@') {
        return false;
    }
    if path.bytes().any(|byte| byte < 0x20 || byte == 0x7f || byte == b' ') {
        return false;
    }
    for segment in path.split('/') {
        if segment == "." || segment == ".." {
            return false;
        }
        for part in segment.split(';') {
            if part == "." || part == ".." {
                return false;
            }
        }
    }
    true
}

pub(super) fn is_safe_path(path: &str) -> bool {
    if !is_clean_path_pass(path) {
        return false;
    }
    let mut current = path.to_string();
    for _ in 0..4 {
        let Some(decoded) = percent_decode_once(&current) else {
            return false;
        };
        if !is_clean_path_pass(&decoded) {
            return false;
        }
        if decoded == current {
            return true;
        }
        current = decoded.into_owned();
    }
    false
}

pub fn extract_ws_ticket_protocol(headers: &HeaderMap, expected_ticket: &str) -> Option<String> {
    let expected = format!("{WS_PROTOCOL_PREFIX}{expected_ticket}");
    for header in headers.get_all(SEC_WEBSOCKET_PROTOCOL) {
        let Ok(raw) = header.to_str() else {
            continue;
        };
        for item in raw.split(',').map(str::trim) {
            if bool::from(item.as_bytes().ct_eq(expected.as_bytes())) {
                return Some(expected);
            }
        }
    }
    None
}

pub fn extract_ws_bearer_header(headers: &HeaderMap) -> Option<HeaderValue> {
    let mut found: Option<&str> = None;
    for header in headers.get_all(SEC_WEBSOCKET_PROTOCOL) {
        let Ok(raw) = header.to_str() else {
            continue;
        };
        for item in raw.split(',').map(str::trim) {
            let Some(token) = item.strip_prefix(WS_BEARER_PREFIX) else {
                continue;
            };
            if found.is_some() || token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
                return None;
            }
            found = Some(token);
        }
    }
    let token = found?;
    HeaderValue::from_str(&format!("Bearer {token}")).ok()
}

fn single_header(headers: &HeaderMap, name: impl AsHeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?;
    if values.next().is_some() {
        return None;
    }
    first.to_str().ok()
}

pub(super) fn has_valid_rest_ticket(headers: &HeaderMap, expected_ticket: &str) -> bool {
    single_header(headers, TICKET_HEADER).is_some_and(|value| value.trim().as_bytes().ct_eq(expected_ticket.as_bytes()).into())
}

pub(super) fn has_allowed_origin(headers: &HeaderMap, allowed_origin: &str) -> bool {
    single_header(headers, ORIGIN) == Some(allowed_origin)
}
