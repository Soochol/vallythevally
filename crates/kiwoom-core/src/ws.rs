use std::collections::HashSet;
use std::fmt;

use serde_json::{Value, json};

use crate::error::{WsRejection, judge_ws_ack};
use crate::realtime::{MARKET_TYPES, RealItem, VI_ITEM, VI_REAL_TYPE, parse_real_item};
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
    Real { accounts: Vec<AccountFrame>, market: Vec<RealItem> },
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

fn wanted_market_entry(entry: &Value, subscribed: &HashSet<String>) -> bool {
    let kind = entry.get("type").and_then(Value::as_str);
    let item = entry.get("item").and_then(Value::as_str);
    match (kind, item) {
        (Some(VI_REAL_TYPE), Some(_)) => subscribed.contains(VI_ITEM),
        (Some(kind), Some(item)) => MARKET_TYPES.iter().any(|real| real.as_wire() == kind) && subscribed.contains(item),
        _ => false,
    }
}

pub fn parse_ws_frame(text: &str, subscribed: &HashSet<String>) -> Result<WsFrame, WsUnreadable> {
    let Ok(Value::Object(frame)) = serde_json::from_str::<Value>(text) else { return Err(WsUnreadable) };
    let control = match frame.get("trnm").and_then(Value::as_str).ok_or(WsUnreadable)? {
        "PING" => return Ok(WsFrame::Ping),
        "REAL" => {
            let Some(Value::Array(data)) = frame.get("data") else { return Err(WsUnreadable) };
            let mut accounts = Vec::new();
            let mut market = Vec::new();
            for entry in data {
                if let Some(account) = account_frame(entry) {
                    accounts.push(account);
                } else if wanted_market_entry(entry, subscribed)
                    && let Ok(item) = parse_real_item(entry)
                {
                    market.push(item);
                }
            }
            return Ok(WsFrame::Real { accounts, market });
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

    fn none() -> HashSet<String> {
        HashSet::new()
    }

    fn only(item: &str) -> HashSet<String> {
        HashSet::from([item.to_owned()])
    }

    #[test]
    fn a_ping_is_read_and_an_unreadable_text_is_refused() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"PING"}"#, &none()), Ok(WsFrame::Ping));
        assert_eq!(parse_ws_frame("not json", &none()), Err(WsUnreadable));
        assert_eq!(parse_ws_frame(r#"{"trnm":"REAL"}"#, &none()), Err(WsUnreadable));
        assert_eq!(parse_ws_frame(r#"{"trnm":"SOMETHING"}"#, &none()), Ok(WsFrame::Other));
    }

    #[test]
    fn an_ack_carries_the_judged_result_and_a_rejection_keeps_its_category() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#, &none()), Ok(WsFrame::Ack { control: WsControl::Login, result: Ok(()) }));
        let rejected = parse_ws_frame(r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8005]"}"#, &none()).unwrap();
        let WsFrame::Ack { control: WsControl::Login, result: Err(rejection) } = rejected else { panic!("{rejected:?}") };
        assert_eq!(rejection.category, Category::TokenInvalid);
    }

    #[test]
    fn account_frames_keep_the_kind_and_the_fill_and_never_print_the_account() {
        let text = r#"{"trnm":"REAL","data":[
            {"type":"00","item":"","values":{"9201":"1234-5678","9203":"0001","913":"체결","915":"+3","911":"3"}},
            {"type":"04","item":"","values":{"9201":"12345678"}},
            {"type":"0B","item":"005930_AL","values":{"10":"70000"}}]}"#;
        let WsFrame::Real { accounts: frames, market } = parse_ws_frame(text, &none()).unwrap() else { panic!() };
        assert!(market.is_empty());
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].kind, AccountKind::OrderFill);
        assert_eq!(frames[0].fill, Some(AccountFill { order_no: Some("0001".into()), quantity: Some(3), cumulative_quantity: Some(3) }));
        assert!(frames[0].is_for("12345678") && frames[1].is_for("1234-5678"));
        assert!(!frames[0].is_for("87654321"));
        assert!(!format!("{:?}", frames[0]).contains("5678"));
    }

    #[test]
    fn an_order_row_without_a_fill_has_none() {
        let WsFrame::Real { accounts, .. } = parse_ws_frame(r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"1","913":"접수"}}]}"#, &none()).unwrap() else { panic!() };
        assert_eq!(accounts[0].fill, None);
    }

    #[test]
    fn only_subscribed_market_items_are_read_and_the_rest_are_dropped_unread() {
        let text = r#"{"trnm":"REAL","data":[
            {"type":"0B","item":"005930_AL","values":{"20":"093001","10":"+70000","15":"+5","13":"5","11":"0"}},
            {"type":"0B","item":"000660_AL","values":{"20":"093001","10":"+130000","15":"+5","13":"5","11":"0"}},
            {"type":"0J","item":"005930_AL","values":{}},
            {"type":"0B","item":"005930_AL","values":{}}]}"#;
        let WsFrame::Real { accounts, market } = parse_ws_frame(text, &only("005930_AL")).unwrap() else { panic!() };
        assert!(accounts.is_empty());
        assert_eq!(market.len(), 1, "구독한 항목 가운데 읽히는 하나만 남는다: {market:?}");
        assert!(matches!(market[0], RealItem::Trade(_)));
        let WsFrame::Real { market, .. } = parse_ws_frame(text, &none()).unwrap() else { panic!() };
        assert!(market.is_empty());
    }

    #[test]
    fn the_login_message_carries_the_token_under_the_login_name() {
        assert_eq!(serde_json::from_str::<Value>(&login_message("tok")).unwrap(), json!({"trnm": "LOGIN", "token": "tok"}));
    }
}
