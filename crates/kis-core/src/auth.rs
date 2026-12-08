use std::fmt;

use domain::{KstDate, KstTime, TimeOfDay};
use serde::{Deserialize, Serialize};

use crate::secret::SecretString;
use crate::wire::KIS_CUSTOMER_TYPE;

pub const MIN_ISSUE_INTERVAL_MS: i64 = 10 * 60 * 1_000;

#[derive(Clone, PartialEq, Eq)]
pub struct IssuedToken {
    token: SecretString,
    pub expires_ms: i64,
}

impl IssuedToken {
    pub fn token(&self) -> &SecretString {
        &self.token
    }
}

impl fmt::Debug for IssuedToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IssuedToken").field("token", &self.token).field("expires_ms", &self.expires_ms).finish()
    }
}

#[derive(Serialize)]
struct TokenRequest<'a> {
    grant_type: &'static str,
    appkey: &'a str,
    appsecret: &'a str,
}

#[derive(Serialize)]
struct ApprovalRequest<'a> {
    grant_type: &'static str,
    appkey: &'a str,
    secretkey: &'a str,
}

#[derive(Deserialize)]
struct TokenReply {
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    access_token_token_expired: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

#[derive(Deserialize)]
struct ApprovalReply {
    #[serde(default)]
    approval_key: String,
}

pub fn token_request_body(app_key: &str, secret: &str) -> String {
    serde_json::to_string(&TokenRequest { grant_type: "client_credentials", appkey: app_key, appsecret: secret }).expect("문자열만 담은 구조체")
}

pub fn approval_request_body(app_key: &str, secret: &str) -> String {
    serde_json::to_string(&ApprovalRequest { grant_type: "client_credentials", appkey: app_key, secretkey: secret }).expect("문자열만 담은 구조체")
}

pub fn parse_kst_datetime(text: &str) -> Option<KstTime> {
    let (date, time) = text.trim().split_once(' ')?;
    let mut date = date.split('-');
    let mut time = time.split(':');
    let year = date.next()?.parse().ok()?;
    let month = date.next()?.parse().ok()?;
    let day = date.next()?.parse().ok()?;
    if date.next().is_some() {
        return None;
    }
    let hour = time.next()?.parse().ok()?;
    let minute = time.next()?.parse().ok()?;
    let second = time.next()?.parse().ok()?;
    if time.next().is_some() {
        return None;
    }
    Some(KstTime::from_kst_civil(KstDate::new(year, month, day)?, TimeOfDay::hms(hour, minute, second)?))
}

pub fn parse_token_response(body: &str, now_ms: i64) -> Option<IssuedToken> {
    let parsed: TokenReply = serde_json::from_str(body).ok()?;
    if parsed.access_token.trim().is_empty() {
        return None;
    }
    let expires_ms = parsed
        .access_token_token_expired
        .as_deref()
        .and_then(parse_kst_datetime)
        .map(|time| time.unix() * 1_000)
        .or_else(|| parsed.expires_in.filter(|secs| *secs > 0).and_then(|secs| secs.checked_mul(1_000)).and_then(|ms| now_ms.checked_add(ms)))?;
    Some(IssuedToken { token: SecretString::new(parsed.access_token), expires_ms })
}

pub fn parse_approval_response(body: &str) -> Option<SecretString> {
    let parsed: ApprovalReply = serde_json::from_str(body).ok()?;
    (!parsed.approval_key.trim().is_empty()).then(|| SecretString::new(parsed.approval_key))
}

pub fn rest_headers(app_key: &str, secret: &str, token: &str, tr_id: &str, next_page: bool) -> Vec<(&'static str, String)> {
    vec![
        ("appkey", app_key.to_owned()),
        ("appsecret", secret.to_owned()),
        ("authorization", format!("Bearer {token}")),
        ("tr_id", tr_id.to_owned()),
        ("custtype", KIS_CUSTOMER_TYPE.to_owned()),
        ("tr_cont", if next_page { "N" } else { "" }.to_owned()),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_and_approval_request_bodies_use_their_own_secret_field_names() {
        let token: serde_json::Value = serde_json::from_str(&token_request_body("KEY-1", "SEC-1")).unwrap();
        assert_eq!(token, serde_json::json!({"grant_type": "client_credentials", "appkey": "KEY-1", "appsecret": "SEC-1"}));
        let approval: serde_json::Value = serde_json::from_str(&approval_request_body("KEY-1", "SEC-1")).unwrap();
        assert_eq!(approval, serde_json::json!({"grant_type": "client_credentials", "appkey": "KEY-1", "secretkey": "SEC-1"}));
    }

    #[test]
    fn kis_token_expiry_prefers_kst_timestamp_and_falls_back_to_expires_in() {
        let expected = KstTime::from_kst_civil(KstDate::new(2026, 11, 23).unwrap(), TimeOfDay::hms(18, 30, 5).unwrap()).unix() * 1_000;
        let dated = parse_token_response(r#"{"access_token":"TOK-1","access_token_token_expired":"2026-11-23 18:30:05","expires_in":10}"#, 1_000).unwrap();
        assert_eq!((dated.token().expose().as_str(), dated.expires_ms), ("TOK-1", expected));
        assert!(!format!("{dated:?}").contains("TOK-1"));
        let relative = parse_token_response(r#"{"access_token":"TOK-2","expires_in":3600}"#, 5_000).unwrap();
        assert_eq!(relative.expires_ms, 5_000 + 3_600_000);
        for bad in [r#"{"access_token":"","expires_in":3600}"#, r#"{"access_token":"TOK-3","expires_in":0}"#, r#"{"access_token":"TOK-3"}"#, "not json"] {
            assert!(parse_token_response(bad, 1_000).is_none(), "{bad}");
        }
    }

    #[test]
    fn approval_key_response_rejects_blank_or_missing_values() {
        let ok = parse_approval_response(r#"{"approval_key":"APPR-1"}"#).unwrap();
        assert_eq!(ok.expose(), "APPR-1");
        assert!(!format!("{ok:?}").contains("APPR-1"));
        for bad in [r#"{"approval_key":""}"#, r#"{"approval_key":"   "}"#, "{}", "nope"] {
            assert!(parse_approval_response(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn kst_datetime_parser_rejects_malformed_dates_and_trailing_parts() {
        assert!(parse_kst_datetime("2026-11-23 18:30:05").is_some());
        for bad in ["", "2026-11-23", "2026/11/23 18:30:05", "2026-13-23 18:30:05", "2026-11-23 25:00:00", "2026-11-23 18:30:05:00"] {
            assert_eq!(parse_kst_datetime(bad), None, "{bad}");
        }
    }

    #[test]
    fn rest_headers_include_credentials_tr_id_customer_type_and_continuation_flag() {
        let first = rest_headers("K", "S", "T", "TTTC8434R", false);
        assert_eq!(first, vec![("appkey", "K".into()), ("appsecret", "S".into()), ("authorization", "Bearer T".into()), ("tr_id", "TTTC8434R".into()), ("custtype", "P".into()), ("tr_cont", "".into())]);
        let next = rest_headers("K", "S", "T", "TTTC8434R", true);
        assert_eq!(next.last(), Some(&("tr_cont", "N".into())));
    }
}
