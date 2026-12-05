use std::fmt;

use domain::{KstDate, KstTime, Price, TimeOfDay};
use serde::Deserialize;
use serde_json::{Value, json};

/// au10001 응답. 토큰은 받자마자 `Secret`으로 감싼다(호출자 몫).
#[derive(Deserialize)]
pub struct TokenResponse {
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub expires_dt: String,
}

/// `YYYYMMDDHHMMSS`(KST).
pub fn parse_kst_datetime(s: &str) -> Option<KstTime> {
    if s.len() != 14 || !s.is_ascii() {
        return None;
    }
    let date = KstDate::parse_yyyymmdd(&s[..8])?;
    let n = |r: std::ops::Range<usize>| s[r].parse::<u32>().ok();
    let tod = TimeOfDay::hms(n(8..10)?, n(10..12)?, n(12..14)?)?;
    Some(KstTime::from_kst_civil(date, tod))
}

/// 응답을 기다리는 WebSocket 제어 메시지. 응답에 요청 번호가 없어 `trnm`으로만 짝을 맞춘다(backend.md §5.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsControl {
    Login,
    Reg,
    Remove,
}

impl WsControl {
    pub fn trnm(self) -> &'static str {
        match self {
            WsControl::Login => "LOGIN",
            WsControl::Reg => "REG",
            WsControl::Remove => "REMOVE",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountKind {
    OrderFill,
    Balance,
}

impl AccountKind {
    pub const ALL: [AccountKind; 2] = [AccountKind::OrderFill, AccountKind::Balance];

    pub fn as_wire(self) -> &'static str {
        match self {
            AccountKind::OrderFill => "00",
            AccountKind::Balance => "04",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountFill {
    pub order_no: Option<String>,
    pub quantity: Option<u64>,
    pub cumulative_quantity: Option<u64>,
}

fn account_entry() -> Value {
    json!({"item": [""], "type": AccountKind::ALL.map(AccountKind::as_wire)})
}

pub fn account_reg_message() -> String {
    json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [account_entry()]}).to_string()
}

pub fn account_remove_message() -> String {
    json!({"trnm": "REMOVE", "grp_no": "1", "data": [account_entry()]}).to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WireError(pub String);

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for WireError {}

/// 앞의 `+`/`-`(이중 부호 포함)를 모두 뗀 절댓값.
pub fn unsigned(s: &str) -> Result<u64, WireError> {
    s.trim().trim_start_matches(['+', '-']).parse().map_err(|_| WireError(format!("숫자가 아닙니다: {s:?}")))
}

pub fn signed(s: &str) -> Result<i64, WireError> {
    s.trim().strip_prefix('+').unwrap_or(s.trim()).parse().map_err(|_| WireError(format!("정수가 아닙니다: {s:?}")))
}

pub fn stock_price(s: &str) -> Result<Price, WireError> {
    let won = unsigned(s)?;
    won.checked_mul(100).and_then(Price::from_centi).ok_or_else(|| WireError(format!("가격이 0이거나 너무 큽니다: {s:?}")))
}
