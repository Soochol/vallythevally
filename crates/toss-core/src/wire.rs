pub const TOSS_REST_HOST: &str = "https://openapi.tossinvest.com";
pub const TOSS_WS_URL: &str = "wss://openapi-ws.tossinvest.com/ws/v1";
pub const TOSS_TOKEN_PATH: &str = "/oauth2/token";
pub const TOSS_ACCOUNTS_PATH: &str = "/api/v1/accounts";
pub const TOSS_BUYING_POWER_PATH: &str = "/api/v1/buying-power";
pub const TOSS_SELLABLE_QUANTITY_PATH: &str = "/api/v1/sellable-quantity";
pub const TOSS_HOLDINGS_PATH: &str = "/api/v1/holdings";
pub const TOSS_ORDERS_PATH: &str = "/api/v1/orders";

pub const TOSS_HEADER_ACCOUNT: &str = "X-Tossinvest-Account";
pub const TOSS_HEADER_AUTHORIZATION: &str = "Authorization";

pub const TOSS_WS_DECLARE_PER_SEC: u32 = 5;
pub const TOSS_WS_PING_INTERVAL_MS: i64 = 60_000;
pub const TOSS_WS_PONG_TIMEOUT_MS: i64 = 10_000;
pub const TOSS_WS_PING_FRAME: &str = "PING";
pub const TOSS_CLIENT_ORDER_ID_MAX_LEN: usize = 36;
pub const TOSS_CLIENT_ORDER_ID_TTL_MS: i64 = 600_000;

pub fn percent_encode(input: &str) -> String {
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

pub fn order_detail_path(order_id: &str) -> String {
    format!("{TOSS_ORDERS_PATH}/{order_id}")
}

pub fn modify_order_path(order_id: &str) -> String {
    format!("{TOSS_ORDERS_PATH}/{order_id}/modify")
}

pub fn cancel_order_path(order_id: &str) -> String {
    format!("{TOSS_ORDERS_PATH}/{order_id}/cancel")
}

pub fn rest_headers(access_token: &str, account_no: Option<&str>) -> Vec<(&'static str, String)> {
    let mut headers = vec![(TOSS_HEADER_AUTHORIZATION, format!("Bearer {access_token}"))];
    if let Some(account_no) = account_no {
        headers.push((TOSS_HEADER_ACCOUNT, account_no.to_owned()));
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_headers_match_toss_openapi_conventions() {
        assert_eq!(order_detail_path("ord-1"), "/api/v1/orders/ord-1");
        assert_eq!(modify_order_path("ord-1"), "/api/v1/orders/ord-1/modify");
        assert_eq!(cancel_order_path("ord-1"), "/api/v1/orders/ord-1/cancel");
        assert_eq!(
            rest_headers("tok-1", Some("12345678901")),
            vec![("Authorization", "Bearer tok-1".to_owned()), ("X-Tossinvest-Account", "12345678901".to_owned())]
        );
        assert_eq!(rest_headers("tok-1", None), vec![("Authorization", "Bearer tok-1".to_owned())]);
        assert_eq!(percent_encode("a+b/c=1 ~._-"), "a%2Bb%2Fc%3D1%20~._-");
    }
}
