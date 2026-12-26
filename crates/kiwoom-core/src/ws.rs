use std::collections::HashSet;
use std::fmt;

use contract::gateway::{AccountUpdateHolding, AccountUpdateOrder, same_account_digits};
use serde_json::{Value, json};

use crate::error::WsRejection;
use crate::realtime::account_detail::{account_holding, account_order};
use crate::realtime::parse::{WsEnvelope, parse_account_event, parse_ws_envelope};
use crate::realtime::{MARKET_TYPES, RealItem, VI_ITEM, VI_REAL_TYPE, parse_real_item};
use crate::secret::{AccountNumber, Secret, SecretString};
use crate::wire::{AccountFill, AccountKind, WsControl};

#[derive(PartialEq, Eq)]
pub struct AccountFrame {
    pub kind: AccountKind,
    pub fill: Option<AccountFill>,
    pub order: Option<AccountUpdateOrder>,
    pub holding: Option<AccountUpdateHolding>,
    account: AccountNumber,
}

impl AccountFrame {
    pub fn is_for(&self, account: &str) -> bool {
        same_account_digits(self.account.expose(), account)
    }
}

impl fmt::Debug for AccountFrame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountFrame").field("kind", &self.kind).field("fill", &self.fill).finish_non_exhaustive()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum WsFrame {
    Ping,
    Ack { control: WsControl, result: Result<(), WsRejection> },
    Real { accounts: Vec<AccountFrame>, market: Vec<RealItem> },
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsUnreadable;

pub fn login_message(token: &str) -> SecretString {
    Secret::new(json!({"trnm": "LOGIN", "token": token}).to_string())
}

fn account_frame(entry: &Value) -> Option<AccountFrame> {
    let event = parse_account_event(entry)?;
    let values = entry.get("values")?;
    let order = (event.kind == AccountKind::OrderFill).then(|| account_order(values)).flatten();
    let holding = (event.kind == AccountKind::Balance).then(|| account_holding(values)).flatten();
    Some(AccountFrame { kind: event.kind, fill: event.fill, order, holding, account: event.account })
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
    match parse_ws_envelope(text).map_err(|_| WsUnreadable)? {
        WsEnvelope::Ping => Ok(WsFrame::Ping),
        WsEnvelope::Ack { control, result } => Ok(WsFrame::Ack { control, result }),
        WsEnvelope::Real(data) => {
            let mut accounts = Vec::new();
            let mut market = Vec::new();
            for entry in &data {
                if let Some(account) = account_frame(entry) {
                    accounts.push(account);
                } else if wanted_market_entry(entry, subscribed)
                    && let Ok(item) = parse_real_item(entry)
                {
                    market.push(item);
                }
            }
            Ok(WsFrame::Real { accounts, market })
        }
        WsEnvelope::Other(_) => Ok(WsFrame::Other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Category;
    use contract::SymbolCode;
    use contract::gateway::{AccountUpdateOrderState, AfterHoursSession, OrderNo, OrderPrice, OrderSide};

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

    fn account_frame_of(kind: &str, values: Value) -> AccountFrame {
        let text = json!({"trnm": "REAL", "data": [{"type": kind, "item": "005930", "values": values}]}).to_string();
        let WsFrame::Real { mut accounts, .. } = parse_ws_frame(&text, &none()).unwrap() else { panic!("{text}") };
        accounts.remove(0)
    }

    fn order_values(status: &str, kind: &str, original: &str) -> Value {
        json!({"9201": "1111111111", "9203": "0000018", "9001": "A005930", "913": status, "900": "10", "901": "60700", "902": "7", "904": original, "905": kind, "906": "보통", "907": "2"})
    }

    fn contract_order(state: AccountUpdateOrderState, original: Option<&str>) -> AccountUpdateOrder {
        AccountUpdateOrder {
            order_no: OrderNo::parse("0000018").unwrap(),
            original_order_no: original.map(|number| OrderNo::parse(number).unwrap()),
            symbol: SymbolCode::parse("005930").unwrap(),
            side: OrderSide::Buy,
            price: OrderPrice::Limit { price: 60_700 },
            quantity: 10,
            remaining_quantity: 7,
            state,
            fill_price: None,
            fill_no: None,
            credit: false,
        }
    }

    fn filled_values() -> Value {
        let mut values = order_values("체결", "+매수", "0000000");
        values["909"] = json!("0001234");
        values["910"] = json!("60600");
        values["911"] = json!("3");
        values["914"] = json!("+60500");
        values["915"] = json!("2");
        values
    }

    #[test]
    fn a_fill_notice_carries_this_execution_price_number_and_quantity() {
        let frame = account_frame_of("00", filled_values());
        let order = frame.order.unwrap();
        assert_eq!((order.fill_price, order.fill_no.as_deref()), (Some(60_500), Some("0001234")));
        assert_eq!(frame.fill.and_then(|fill| fill.quantity), Some(2));
        assert_eq!((order.quantity, order.remaining_quantity), (10, 7));
    }

    #[test]
    fn an_unreadable_execution_field_drops_only_itself() {
        for (fid, bad, price, number) in [("909", "", Some(60_500), None), ("909", "0000000", Some(60_500), None), ("909", "A1", Some(60_500), None), ("914", "", None, Some("0001234")), ("914", "0", None, Some("0001234")), ("914", "x", None, Some("0001234"))] {
            let mut values = filled_values();
            values[fid] = json!(bad);
            let order = account_frame_of("00", values).order.unwrap();
            assert_eq!((order.state, order.fill_price, order.fill_no.as_deref()), (AccountUpdateOrderState::Filled, price, number), "{fid} {bad}");
        }
        let mut accepted = filled_values();
        accepted["913"] = json!("접수");
        let order = account_frame_of("00", accepted).order.unwrap();
        assert_eq!((order.fill_price, order.fill_no), (None, None));
    }

    #[test]
    fn an_order_notice_carries_absolute_values_and_names_what_happened() {
        use AccountUpdateOrderState::*;
        for (status, kind, original, state, named) in [
            ("접수", "+매수", "0000000", Accepted, None),
            ("체결", "+매수", "0000000", Filled, None),
            ("접수", "매수취소", "0000011", ChangeRequested, Some("0000011")),
            ("접수", "매수정정", "0000011", ChangeRequested, Some("0000011")),
            ("확인", "매수취소", "0000011", Cancelled, Some("0000011")),
            ("확인", "매수정정", "0000011", Amended, Some("0000011")),
            ("취소", "+매수", "0000000", Cancelled, None),
            ("거부", "+매수", "0000000", Rejected, None),
        ] {
            let frame = account_frame_of("00", order_values(status, kind, original));
            assert_eq!(frame.order, Some(contract_order(state, named)), "{status} {kind}");
            assert_eq!(frame.holding, None);
        }
        let mut market = order_values("접수", "-매도", "0000000");
        market["901"] = json!("0");
        market["906"] = json!("시장가");
        market["907"] = json!("1");
        let sent = account_frame_of("00", market).order.unwrap();
        assert_eq!((sent.side, sent.price), (OrderSide::Sell, OrderPrice::Market));
    }

    #[test]
    fn an_order_notice_labelled_after_hours_reads_the_session_even_with_a_zero_price() {
        for (label, session) in [("장전시간외", AfterHoursSession::Pre), ("장후시간외", AfterHoursSession::Post)] {
            let mut values = order_values("접수", "+매수", "0000000");
            values["901"] = json!("0");
            values["906"] = json!(label);
            let sent = account_frame_of("00", values).order.unwrap();
            assert_eq!(sent.price, OrderPrice::AfterHoursClose { session }, "{label}");
        }
    }

    #[test]
    fn a_stop_limit_notice_has_no_detail_while_it_may_still_wait_and_reads_as_a_limit_otherwise() {
        use AccountUpdateOrderState::*;
        for label in ["스톱지정가", "스톰지정가"] {
            for (status, kind, original, state) in [("접수", "+매수", "0000000", None), ("확인", "매수정정", "0000011", None), ("체결", "+매수", "0000000", Some(Filled)), ("접수", "매수정정", "0000011", Some(ChangeRequested)), ("확인", "매수취소", "0000011", Some(Cancelled)), ("거부", "+매수", "0000000", Some(Rejected))] {
                let mut values = order_values(status, kind, original);
                values["906"] = json!(label);
                let frame = account_frame_of("00", values);
                assert_eq!(frame.order.map(|order| (order.state, order.price)), state.map(|state| (state, OrderPrice::Limit { price: 60_700 })), "{label} {status} {kind}");
            }
        }
    }

    #[test]
    fn an_order_notice_with_a_missing_or_unreadable_field_has_no_detail() {
        for fid in ["9203", "9001", "913", "900", "901", "902", "907"] {
            let mut values = order_values("접수", "+매수", "0000000");
            values[fid] = json!("");
            assert_eq!(account_frame_of("00", values).order, None, "{fid}");
        }
        for (fid, bad) in [("913", "알 수 없음"), ("913", "확인"), ("902", "11"), ("907", "3"), ("904", "x1"), ("9001", "?")] {
            let mut values = order_values("접수", "+매수", "0000000");
            values[fid] = json!(bad);
            assert_eq!(account_frame_of("00", values).order, None, "{fid} {bad}");
        }
    }

    #[test]
    fn cash_and_credit_balance_notices_carry_holdings_with_credit_flag_and_loan_date() {
        let values = json!({"9201": "1111111111", "9001": "005930", "917": "00", "916": "20261210", "930": "102", "931": "154116", "933": "100"});
        let frame = account_frame_of("04", values.clone());
        assert_eq!(frame.holding, Some(AccountUpdateHolding { symbol: SymbolCode::parse("005930").unwrap(), quantity: 102, sellable_quantity: 100, average_price: 154_116, credit: false, loan_date: None }));
        assert_eq!(frame.order, None);
        let mut credit = values.clone();
        credit["917"] = json!("03");
        assert_eq!(account_frame_of("04", credit).holding, Some(AccountUpdateHolding { symbol: SymbolCode::parse("005930").unwrap(), quantity: 102, sellable_quantity: 100, average_price: 154_116, credit: true, loan_date: Some("20261210".into()) }));
        let mut sold_out = values.clone();
        sold_out["930"] = json!("0");
        sold_out["933"] = json!("0");
        assert_eq!(account_frame_of("04", sold_out).holding.map(|held| held.quantity), Some(0));
        let mut unreadable = values;
        unreadable["933"] = json!("103");
        assert_eq!(account_frame_of("04", unreadable).holding, None);
    }

    #[test]
    fn credit_order_notices_set_credit_from_kind_or_credit_code() {
        let by_kind = account_frame_of("00", order_values("접수", "+신용매수", "0000000")).order.unwrap();
        assert!(by_kind.credit);
        let mut by_code = order_values("접수", "+매수", "0000000");
        by_code["922"] = json!("03");
        assert!(account_frame_of("00", by_code).order.unwrap().credit);
        let mut cash_code = order_values("접수", "+매수", "0000000");
        cash_code["922"] = json!("00");
        assert!(!account_frame_of("00", cash_code).order.unwrap().credit);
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
    fn the_login_message_carries_the_token_and_hides_it_in_debug_and_display() {
        let message = login_message("tok-secret-123");
        assert_eq!(serde_json::from_str::<Value>(message.expose()).unwrap(), json!({"trnm": "LOGIN", "token": "tok-secret-123"}));
        assert!(!format!("{message:?} {message}").contains("tok-secret-123"));
    }
}
