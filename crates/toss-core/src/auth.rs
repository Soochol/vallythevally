use std::fmt;

use serde::Deserialize;

use crate::error::{TossError, TossErrorCategory, classify_http_error};

#[derive(Clone, PartialEq, Eq)]
pub struct TossToken {
    access_token: String,
    pub expires_at_ms: i64,
}

impl TossToken {
    pub fn new(access_token: String, expires_at_ms: i64) -> TossToken {
        TossToken { access_token, expires_at_ms }
    }

    pub fn access_token(&self) -> &str {
        &self.access_token
    }
}

impl fmt::Debug for TossToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TossToken").field("access_token", &"[가림]").field("expires_at_ms", &self.expires_at_ms).finish()
    }
}

fn percent_encode(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    out
}

pub fn token_request_body(client_id: &str, client_secret: &str) -> String {
    format!("grant_type=client_credentials&client_id={}&client_secret={}", percent_encode(client_id), percent_encode(client_secret))
}

#[derive(Deserialize)]
struct TokenReply {
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    expires_in: Option<i64>,
}

pub fn parse_token_response(body: &str, now_ms: i64) -> Result<TossToken, TossError> {
    let parsed: TokenReply = serde_json::from_str(body).map_err(|_| TossError::new(None, TossErrorCategory::Unknown, None, None, None, None))?;
    if parsed.access_token.trim().is_empty() {
        let classified = classify_http_error(401, body);
        if classified.code.is_some() {
            return Err(classified);
        }
        return Err(TossError::new(None, TossErrorCategory::Unknown, None, None, None, None));
    }
    let expires_in = parsed.expires_in.filter(|&secs| secs > 0).ok_or_else(|| TossError::new(None, TossErrorCategory::Unknown, None, None, None, None))?;
    let lifetime_ms = expires_in.checked_mul(1_000).ok_or_else(|| TossError::new(None, TossErrorCategory::Unknown, None, None, None, None))?;
    let expires_at_ms = now_ms.checked_add(lifetime_ms).ok_or_else(|| TossError::new(None, TossErrorCategory::Unknown, None, None, None, None))?;
    Ok(TossToken::new(parsed.access_token, expires_at_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_request_body_form_encodes_reserved_characters() {
        let body = token_request_body("tsck_live_a+b/c=1", "sec&ret%20 ~._-");
        assert_eq!(body, "grant_type=client_credentials&client_id=tsck_live_a%2Bb%2Fc%3D1&client_secret=sec%26ret%2520%20~._-");
    }

    #[test]
    fn parse_token_response_computes_expiry_redacts_debug_and_rejects_invalid_bodies() {
        let token = parse_token_response(r#"{"access_token":"TOK-SECRET-1","token_type":"Bearer","expires_in":86400}"#, 10_000).unwrap();
        assert_eq!(token.access_token(), "TOK-SECRET-1");
        assert_eq!(token.expires_at_ms, 10_000 + 86_400_000);
        assert!(!format!("{token:?}").contains("TOK-SECRET-1"));

        let err = parse_token_response(r#"{"error":"invalid_client","error_description":"bad"}"#, 10_000).unwrap_err();
        assert_eq!(err.category, TossErrorCategory::AuthRejected);

        for bad in [r#"{"access_token":"","expires_in":86400}"#, r#"{"access_token":"TOK","expires_in":0}"#, r#"{"access_token":"TOK"}"#, "not json"] {
            assert!(parse_token_response(bad, 10_000).is_err(), "{bad}");
        }
    }
}
