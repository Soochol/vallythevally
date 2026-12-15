use contract::SymbolCode;
use contract::gateway::{Holding, OrderNo, OrderSide, OrderVenue};

pub const KST_OFFSET_MS: i64 = 9 * 3_600_000;

pub const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreadable(pub &'static str);

pub fn integer(text: &str) -> Result<i64, Unreadable> {
    text.trim().parse::<i64>().map_err(|_| Unreadable("숫자가 아닌 값"))
}

pub fn unsigned(text: &str) -> Result<u64, Unreadable> {
    u64::try_from(integer(text)?).map_err(|_| Unreadable("음수 수량·금액"))
}

pub fn won(text: &str) -> Result<u32, Unreadable> {
    let whole = text.trim().split_once('.').map_or(text.trim(), |(whole, _)| whole);
    u32::try_from(integer(whole)?.unsigned_abs()).map_err(|_| Unreadable("가격이 너무 큼"))
}

pub fn small(value: u64) -> Result<u32, Unreadable> {
    u32::try_from(value).map_err(|_| Unreadable("수량이 너무 큼"))
}

pub fn stock_code(text: &str) -> Result<SymbolCode, Unreadable> {
    let text = text.trim();
    let bare = if text.len() == 7 && matches!(text.as_bytes()[0], b'A' | b'J' | b'Q') { &text[1..] } else { text };
    SymbolCode::parse(bare).map_err(|_| Unreadable("종목코드"))
}

pub fn order_no(text: &str) -> Result<OrderNo, Unreadable> {
    let text = text.trim();
    let digits = !text.is_empty() && text.len() <= 10 && text.bytes().all(|b| b.is_ascii_digit());
    if digits { OrderNo::parse(text).map_err(|_| Unreadable("주문번호")) } else { Err(Unreadable("주문번호")) }
}

pub fn side_from_labels(labels: &[&str]) -> Result<OrderSide, Unreadable> {
    let joined = labels.concat();
    if joined.contains("매도") {
        Ok(OrderSide::Sell)
    } else if joined.contains("매수") {
        Ok(OrderSide::Buy)
    } else {
        Err(Unreadable("매매구분"))
    }
}

pub fn clock_ms_on_day_of(hhmmss: &str, now_ms: i64) -> Result<i64, Unreadable> {
    let text = hhmmss.trim();
    if text.len() != 6 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Unreadable("주문 시각"));
    }
    let part = |range: std::ops::Range<usize>| text[range].parse::<i64>().unwrap_or(0);
    let (hour, minute, second) = (part(0..2), part(2..4), part(4..6));
    if hour > 23 || minute > 59 || second > 59 {
        return Err(Unreadable("주문 시각"));
    }
    let day_start = (now_ms + KST_OFFSET_MS).div_euclid(DAY_MS) * DAY_MS - KST_OFFSET_MS;
    Ok(day_start + ((hour * 60 + minute) * 60 + second) * 1000)
}

pub fn parse_loan_date(text: &str) -> Option<String> {
    let trimmed = text.trim();
    let valid = trimmed.len() == 8 && trimmed.bytes().all(|b| b.is_ascii_digit()) && trimmed != "00000000";
    valid.then(|| trimmed.to_owned())
}

pub struct HoldingFields<'a> {
    pub symbol: &'a str,
    pub quantity: &'a str,
    pub sellable: &'a str,
    pub average: &'a str,
    pub current: &'a str,
    pub profit: &'a str,
    pub credit: bool,
    pub loan_date: Option<String>,
}

pub fn holding(fields: HoldingFields<'_>) -> Result<Option<Holding>, Unreadable> {
    let quantity = unsigned(fields.quantity)?;
    if quantity == 0 {
        return Ok(None);
    }
    let sellable_quantity = unsigned(fields.sellable)?;
    if sellable_quantity > quantity {
        return Err(Unreadable("매매가능수량이 보유수량보다 큼"));
    }
    let current_price = won(fields.current)?;
    let evaluation_won = i64::from(current_price).checked_mul(i64::try_from(quantity).map_err(|_| Unreadable("수량이 너무 큼"))?).ok_or(Unreadable("평가금액이 너무 큼"))?;
    Ok(Some(Holding { symbol: stock_code(fields.symbol)?, quantity, sellable_quantity, average_price: won(fields.average)?, current_price, evaluation_won, profit_won: integer(fields.profit)?, credit: fields.credit, loan_date: fields.loan_date }))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderOrigin {
    pub order_no: OrderNo,
    pub symbol: SymbolCode,
    pub remaining: u32,
    pub route: &'static str,
    pub branch: Option<String>,
    pub credit: bool,
}

pub fn non_negative(text: &str) -> Result<u64, Unreadable> {
    integer(text).map(|value| u64::try_from(value).unwrap_or(0))
}

pub fn percent_centi(text: &str) -> Option<u32> {
    let text = text.trim();
    let end = text.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(text.len());
    let value = text[..end].parse::<f64>().ok().filter(|value| value.is_finite() && *value >= 0.0)?;
    u32::try_from((value * 100.0).round() as i64).ok()
}

pub fn fill_venue(labels: &[&str]) -> Result<OrderVenue, Unreadable> {
    for label in labels.iter().map(|label| label.trim()) {
        match label {
            "0" | "통합" | "SOR" => return Ok(OrderVenue::Sor),
            "1" | "KRX" => return Ok(OrderVenue::Krx),
            "2" | "NXT" => return Ok(OrderVenue::Nxt),
            _ => {}
        }
    }
    Err(Unreadable("거래소구분"))
}

pub fn clock_ms_any(text: &str, now_ms: i64) -> Result<i64, Unreadable> {
    let digits: String = text.trim().chars().filter(|c| *c != ':').collect();
    clock_ms_on_day_of(digits.get(..6).unwrap_or(&digits), now_ms)
}

pub fn kst_noon_ms(day: domain::KstDate) -> i64 {
    domain::KstTime::from_kst_civil(day, domain::TimeOfDay::hms(12, 0, 0).expect("정오")).unix() * 1000
}

pub fn kst_day_text(now_ms: i64) -> String {
    domain::KstTime::from_unix(now_ms.div_euclid(1000)).kst_date().yyyymmdd()
}

pub fn venue_code(venue: contract::gateway::OrderVenue) -> &'static str {
    match venue {
        contract::gateway::OrderVenue::Krx => "KRX",
        contract::gateway::OrderVenue::Nxt => "NXT",
        contract::gateway::OrderVenue::Sor => "SOR",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_loan_date_accepts_eight_digits_except_all_zeros() {
        assert_eq!(parse_loan_date("20261215"), Some("20261215".into()));
        assert_eq!(parse_loan_date(" 20261215 "), Some("20261215".into()));
        assert_eq!(parse_loan_date("00000000"), None);
        assert_eq!(parse_loan_date(""), None);
        assert_eq!(parse_loan_date("2026-12-15"), None);
        assert_eq!(parse_loan_date("2026121"), None);
        assert_eq!(parse_loan_date("202612150"), None);
        assert_eq!(parse_loan_date("2026121a"), None);
    }
}
