use broker_core::account::{order_no, parse_loan_date, small, stock_code, unsigned, won};
use contract::gateway::{AccountUpdateHolding, AccountUpdateOrder, AccountUpdateOrderState, AfterHoursSession, OrderNo, OrderPrice, OrderSide};
use serde_json::Value;

fn text<'a>(values: &'a Value, fid: &str) -> Option<&'a str> {
    values.get(fid).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty())
}

fn count(values: &Value, fid: &str) -> Option<u64> {
    unsigned(text(values, fid)?).ok()
}

fn original_order_no(values: &Value) -> Option<Option<OrderNo>> {
    match text(values, "904") {
        Some(number) if number.bytes().any(|byte| byte != b'0') => order_no(number).ok().map(Some),
        _ => Some(None),
    }
}

fn order_state(status: &str, kind: &str) -> Option<AccountUpdateOrderState> {
    let cancels = kind.contains("취소");
    let amends = kind.contains("정정");
    match status {
        "접수" if cancels || amends => Some(AccountUpdateOrderState::ChangeRequested),
        "접수" => Some(AccountUpdateOrderState::Accepted),
        "체결" => Some(AccountUpdateOrderState::Filled),
        "확인" if cancels => Some(AccountUpdateOrderState::Cancelled),
        "확인" if amends => Some(AccountUpdateOrderState::Amended),
        "취소" => Some(AccountUpdateOrderState::Cancelled),
        "거부" => Some(AccountUpdateOrderState::Rejected),
        _ => None,
    }
}

fn fill_price(values: &Value) -> Option<u32> {
    won(text(values, "914")?).ok().filter(|price| *price > 0)
}

fn fill_no(values: &Value) -> Option<String> {
    text(values, "909").filter(|number| number.len() <= 20 && number.bytes().all(|byte| byte.is_ascii_digit()) && number.bytes().any(|byte| byte != b'0')).map(str::to_owned)
}

pub(crate) fn account_order(values: &Value) -> Option<AccountUpdateOrder> {
    let quantity = small(count(values, "900")?).ok()?;
    let remaining_quantity = small(count(values, "902")?).ok()?;
    if remaining_quantity > quantity {
        return None;
    }
    let side = match text(values, "907")? {
        "1" => OrderSide::Sell,
        "2" => OrderSide::Buy,
        _ => return None,
    };
    let limit = won(text(values, "901")?).ok()?;
    let label = text(values, "906").unwrap_or_default();
    let price = if label.contains("장후시간외") {
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Post }
    } else if label.contains("장전시간외") {
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre }
    } else if limit == 0 || label.contains("시장가") {
        OrderPrice::Market
    } else {
        OrderPrice::Limit { price: limit }
    };
    let state = order_state(text(values, "913")?, text(values, "905").unwrap_or_default())?;
    let credit = text(values, "905").is_some_and(|s| s.contains("신용")) || !matches!(text(values, "922"), None | Some("0" | "00"));
    Some(AccountUpdateOrder {
        order_no: order_no(text(values, "9203")?).ok()?,
        original_order_no: original_order_no(values)?,
        symbol: stock_code(text(values, "9001")?).ok()?,
        side,
        price,
        quantity,
        remaining_quantity,
        state,
        fill_price: fill_price(values).filter(|_| state == AccountUpdateOrderState::Filled),
        fill_no: fill_no(values).filter(|_| state == AccountUpdateOrderState::Filled),
        credit,
    })
}

pub(crate) fn account_holding(values: &Value) -> Option<AccountUpdateHolding> {
    let credit = !matches!(text(values, "917"), None | Some("0" | "00"));
    let loan_date = if credit { text(values, "916").and_then(parse_loan_date) } else { None };
    let quantity = count(values, "930")?;
    let sellable_quantity = count(values, "933")?;
    if sellable_quantity > quantity {
        return None;
    }
    Some(AccountUpdateHolding { symbol: stock_code(text(values, "9001")?).ok()?, quantity, sellable_quantity, average_price: won(text(values, "931")?).ok()?, credit, loan_date })
}
