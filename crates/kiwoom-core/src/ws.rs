use std::fmt;

use serde_json::{Value, json};

use crate::error::{WsRejection, judge_ws_ack};
use crate::wire::{AccountFill, AccountKind, WsControl};

#[derive(Clone, PartialEq, Eq)]
pub struct AccountFrame {
    pub kind: AccountKind,
    pub fill: Option<AccountFill>,
    account: String,
}

impl AccountFrame {
    pub fn is_for(&self, account: &str) -> bool {
        self.account.trim().replace('-', "") == account.trim().replace('-', "")
    }
}

impl fmt::Debug for AccountFrame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountFrame").field("kind", &self.kind).field("fill", &self.fill).finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsFrame {
    Ping,
    Ack { control: WsControl, result: Result<(), WsRejection> },
    Account(Vec<AccountFrame>),
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsUnreadable;

pub fn login_message(token: &str) -> String {
    json!({"trnm": "LOGIN", "token": token}).to_string()
}

fn positive(values: &Value, fid: &str) -> Option<u64> {
    let text = match values.get(fid)? {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    text.trim_start_matches(['+', '-']).parse().ok().filter(|quantity| *quantity > 0)
}

fn account_fill(values: &Value) -> Option<AccountFill> {
    let status = values.get("913").and_then(Value::as_str).map(str::trim);
    let quantity = positive(values, "915");
    let cumulative_quantity = positive(values, "911");
    if status != Some("체결") && quantity.is_none() {
        return None;
    }
    let order_no = values.get("9203").and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned);
    Some(AccountFill { order_no, quantity, cumulative_quantity })
}

fn account_frame(entry: &Value) -> Option<AccountFrame> {
    let kind = match entry.get("type").and_then(Value::as_str)? {
        "00" => AccountKind::OrderFill,
        "04" => AccountKind::Balance,
        _ => return None,
    };
    let values = entry.get("values")?;
    let account = values.get("9201").and_then(Value::as_str)?.trim().to_owned();
    let fill = (kind == AccountKind::OrderFill).then(|| account_fill(values)).flatten();
    Some(AccountFrame { kind, fill, account })
}

pub fn parse_ws_frame(text: &str) -> Result<WsFrame, WsUnreadable> {
    let Ok(Value::Object(frame)) = serde_json::from_str::<Value>(text) else { return Err(WsUnreadable) };
    let control = match frame.get("trnm").and_then(Value::as_str).ok_or(WsUnreadable)? {
        "PING" => return Ok(WsFrame::Ping),
        "REAL" => {
            let Some(Value::Array(data)) = frame.get("data") else { return Err(WsUnreadable) };
            let frames: Vec<AccountFrame> = data.iter().filter_map(account_frame).collect();
            return Ok(if frames.is_empty() { WsFrame::Other } else { WsFrame::Account(frames) });
        }
        "LOGIN" => WsControl::Login,
        "REG" => WsControl::Reg,
        "REMOVE" => WsControl::Remove,
        _ => return Ok(WsFrame::Other),
    };
    Ok(WsFrame::Ack { control, result: judge_ws_ack(&frame) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Category;

    #[test]
    fn a_ping_is_read_and_an_unreadable_text_is_refused() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"PING"}"#), Ok(WsFrame::Ping));
        assert_eq!(parse_ws_frame("not json"), Err(WsUnreadable));
        assert_eq!(parse_ws_frame(r#"{"trnm":"REAL"}"#), Err(WsUnreadable));
        assert_eq!(parse_ws_frame(r#"{"trnm":"SOMETHING"}"#), Ok(WsFrame::Other));
    }

    #[test]
    fn an_ack_carries_the_judged_result_and_a_rejection_keeps_its_category() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#), Ok(WsFrame::Ack { control: WsControl::Login, result: Ok(()) }));
        let rejected = parse_ws_frame(r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8005]"}"#).unwrap();
        let WsFrame::Ack { control: WsControl::Login, result: Err(rejection) } = rejected else { panic!("{rejected:?}") };
        assert_eq!(rejection.category, Category::TokenInvalid);
    }

    #[test]
    fn account_frames_keep_the_kind_and_the_fill_and_never_print_the_account() {
        let text = r#"{"trnm":"REAL","data":[
            {"type":"00","item":"","values":{"9201":"1234-5678","9203":"0001","913":"체결","915":"+3","911":"3"}},
            {"type":"04","item":"","values":{"9201":"12345678"}},
            {"type":"0B","item":"005930_AL","values":{"10":"70000"}}]}"#;
        let WsFrame::Account(frames) = parse_ws_frame(text).unwrap() else { panic!() };
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].kind, AccountKind::OrderFill);
        assert_eq!(frames[0].fill, Some(AccountFill { order_no: Some("0001".into()), quantity: Some(3), cumulative_quantity: Some(3) }));
        assert!(frames[0].is_for("12345678") && frames[1].is_for("1234-5678"));
        assert!(!frames[0].is_for("87654321"));
        assert!(!format!("{:?}", frames[0]).contains("5678"));
    }

    #[test]
    fn a_real_frame_without_account_items_is_other_and_an_order_row_without_a_fill_has_none() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{}}]}"#), Ok(WsFrame::Other));
        let WsFrame::Account(frames) = parse_ws_frame(r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"1","913":"접수"}}]}"#).unwrap() else { panic!() };
        assert_eq!(frames[0].fill, None);
    }

    #[test]
    fn the_login_message_carries_the_token_under_the_login_name() {
        assert_eq!(serde_json::from_str::<Value>(&login_message("tok")).unwrap(), json!({"trnm": "LOGIN", "token": "tok"}));
    }
}
