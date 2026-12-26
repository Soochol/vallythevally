use contract::SymbolCode;
use contract::feed::{BookLevel as FeedBookLevel, ExpectedFill, ExpectedState, FeedVenue, PrintVenue, TradePrint, TradeSide as FeedTradeSide};
use contract::ingest::MarketData;
use domain::{IndexCode, KstDate, KstTime, Price, StockCode, Symbol, TimeOfDay, Venue, Volume};
use serde_json::{Value, json};

use crate::error::WsRejection;
use crate::wire::{WireError, WsControl};

use super::*;

fn trade_values(time: &str, price: i64, qty: i64, cumulative: i64, exchange: &str) -> Value {
    json!({"20": time, "10": price.to_string(), "15": qty.to_string(), "13": cumulative.to_string(), "9081": exchange, "11": "0"})
}

fn vi_frame(item: &str, overrides: &[(&str, &str)]) -> Value {
    let mut values = json!({"9001": "005930", "9068": "1", "9069": "1", "9075": "1", "1221": "881000", "1223": "093000", "1224": "000000", "1236": "800000", "1237": "0"});
    for (fid, value) in overrides {
        values[*fid] = json!(value);
    }
    json!({"type": "1h", "item": item, "values": values})
}

#[test]
fn a_1h_frame_becomes_a_vi_event_and_other_codes_are_ignored() {
    let frame = json!({"trnm": "REAL", "data": [
        vi_frame("005930", &[]),
        vi_frame("005930_AL", &[]),
        vi_frame("005930_NX", &[]),
        vi_frame("005930", &[("9068", "4"), ("1236", "0"), ("1237", "0")]),
        vi_frame("005930", &[("9069", "9")]),
        vi_frame("005930", &[("9068", "")]),
        vi_frame("", &[]),
        vi_frame("005930", &[("9068", "2"), ("9069", "2"), ("1236", "0"), ("1224", "093214")]),
    ]});
    let WsFrame::Real(items) = parse_ws_frame(&frame.to_string()).unwrap() else { panic!("REAL이 아니다") };
    let alert = ViAlert {
        code: StockCode::parse("005930").unwrap(),
        market: ViMarket::Krx,
        direction: Some(ViDirection::Up),
        trigger_price: Price::from_centi(88_100_000),
        static_base: Price::from_centi(80_000_000),
        triggered: TimeOfDay::hms(9, 30, 0).unwrap(),
        released: None,
    };
    let nxt = ViAlert { market: ViMarket::Nxt, ..alert };
    let released = ViAlert { direction: Some(ViDirection::Down), static_base: None, released: TimeOfDay::hms(9, 32, 14), ..alert };
    let ignored = || Ok(RealItem::IgnoredVi);
    assert_eq!(items, [Ok(RealItem::Vi(alert)), ignored(), Ok(RealItem::Vi(nxt)), ignored(), ignored(), ignored(), ignored(), Ok(RealItem::Vi(released))]);
}

fn index_values(time: &str, centi: i64, cumulative: i64) -> Value {
    let sign = if centi < 0 { "-" } else { "+" };
    let magnitude = centi.unsigned_abs();
    json!({"20": time, "10": format!("{sign}{}.{:02}", magnitude / 100, magnitude % 100), "13": cumulative.to_string()})
}

#[test]
fn real_0b_reads_values_padded_with_spaces() {
    let mut v = trade_values("093001", 71_200, 15, 100, "KRX");
    v["10"] = " 172500".into();
    v["11"] = " +8100".into();
    v["20"] = " 093001".into();
    v["9081"] = " KRX".into();
    match one("0B", "005930_AL", v) {
        Ok(RealItem::Trade(tick)) => assert_eq!((tick.price.centi(), tick.day.map(|d| d.change_centi), tick.exchange), (17_250_000, Some(810_000), Some(Exchange::Krx))),
        other => panic!("{other:?}"),
    }
}

fn ack(text: &str) -> Result<(), WsRejection> {
    match parse_ws_frame(text).unwrap() {
        WsFrame::Ack { result, .. } => result,
        other => panic!("{other:?}"),
    }
}

fn category(text: &str) -> crate::error::Category {
    ack(text).unwrap_err().category
}

#[test]
fn ws_ack_return_code_is_an_int_or_a_numeric_string_and_nothing_else() {
    use crate::error::Category::*;
    assert_eq!(parse_ws_frame(r#"{"trnm":"LOGIN","return_code":0,"return_msg":"","sor_yn":"Y"}"#).unwrap(), WsFrame::Ack { control: WsControl::Login, result: Ok(()) });
    assert_eq!(ack(r#"{"trnm":"REG","return_code":"0","return_msg":""}"#), Ok(()));
    assert_eq!(ack(r#"{"trnm":"REMOVE","return_code":"0000"}"#), Ok(()));
    assert_eq!(category(r#"{"trnm":"REMOVE","return_code":105112,"return_msg":"실시간 항목 해지에 실패했습니다 (ERROR=서비스를 처리하는 중에 오류가 발생했습니다)"}"#), ControlRejected);
    assert_eq!(category(r#"{"trnm":"REG","return_code":"105118","return_msg":"등록 종목이 그룹번호에 등록할 수 있는 허용 개수(200)를 초과했습니다"}"#), RealtimeCapacity);
    assert_eq!(category(r#"{"trnm":"REG","return_code":105115}"#), RealtimeCapacity);
    for missing in [r#"{"trnm":"LOGIN"}"#, r#"{"trnm":"LOGIN","return_code":null}"#, r#"{"trnm":"LOGIN","return_code":""}"#, r#"{"trnm":"LOGIN","return_code":"ok"}"#, r#"{"trnm":"LOGIN","return_code":true}"#, r#"{"trnm":"LOGIN","return_code":0,"return_msg":5}"#] {
        assert_eq!(category(missing), Protocol, "{missing}: 성공이 아니다");
    }
    assert_eq!(category(r#"{"trnm":"LOGIN","return_code":-1}"#), Unknown);
}

#[test]
fn ws_login_token_invalid_is_read_from_the_message() {
    use crate::error::Category::*;
    let code_eq = ack(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"인증에 실패했습니다 (CODE=8005, Token이 유효하지 않습니다)"}"#).unwrap_err();
    assert_eq!((code_eq.category, code_eq.return_code, code_eq.detail), (TokenInvalid, Some(3), Some(8005)));
    assert_eq!(category(r#"{"trnm":"LOGIN","return_code":"3","return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#), TokenInvalid);
    assert_eq!(category(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"(CODE=8103)"}"#), AuthBlocked);
    assert_eq!(category(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"(CODE=80051)"}"#), Unknown, "네 자리가 아니면 상세가 아니다");
}

#[test]
fn ws_frames_other_than_acks() {
    assert_eq!(parse_ws_frame(r#"{"trnm":"PING"}"#).unwrap(), WsFrame::Ping);
    assert_eq!(parse_ws_frame(r#"{"trnm":"SYSTEM","code":"x"}"#).unwrap(), WsFrame::Other("SYSTEM".into()));
    for bad in ["", "[]", "PING", r#"{"return_code":0}"#, r#"{"trnm":"REAL"}"#] {
        assert!(parse_ws_frame(bad).is_err(), "{bad:?}");
    }
}

fn real(kind: &str, item: &str, values: Value) -> Vec<Result<RealItem, WireError>> {
    let text = json!({"trnm": "REAL", "data": [{"type": kind, "name": "", "item": item, "values": values}]}).to_string();
    match parse_ws_frame(&text).unwrap() {
        WsFrame::Real(items) => items,
        other => panic!("{other:?}"),
    }
}

fn one(kind: &str, item: &str, values: Value) -> Result<RealItem, WireError> {
    real(kind, item, values).remove(0)
}

#[test]
fn real_0b_is_a_combined_trade_with_abs_price_and_qty() {
    let code = StockCode::parse("005930").unwrap();
    let day = Some(DayTotals { change_centi: 0, cumulative: Volume(100), traded_million_won: None, open: None, high: None, low: None });
    let tick = |exchange| RealTick { symbol: Symbol::Stock(code), hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(), price: Price::from_centi(7_120_000).unwrap(), qty: Volume(15), exchange, day, strength_centi: None, same_time_ratio_centi: None, side: None };
    let sell = |exchange| RealTick { side: Some(TradeSide::Sell), ..tick(exchange) };
    assert_eq!(one("0B", "005930_AL", trade_values("093001", -71_200, -15, 100, "NXT")), Ok(RealItem::Trade(sell(Some(Exchange::Nxt)))));
    let mut buy = trade_values("093001", 71_200, 15, 100, "KRX");
    buy["15"] = "+15".into();
    assert_eq!(one("0B", "005930_AL", buy), Ok(RealItem::Trade(RealTick { side: Some(TradeSide::Buy), ..tick(Some(Exchange::Krx)) })));
    assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 15, 100, "KRX")), Ok(RealItem::Trade(tick(Some(Exchange::Krx)))));
    assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 15, 100, "1")), Ok(RealItem::Trade(tick(None))));
    assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 0, 100, "KRX")), Ok(RealItem::AuctionOnly));
}

#[test]
fn real_0b_day_totals_are_the_signed_change_and_the_cumulative_volume() {
    let day = |values: Value| match one("0B", "005930_AL", values) {
        Ok(RealItem::Trade(tick)) => tick.day,
        other => panic!("{other:?}"),
    };
    let mut v = trade_values("093001", -193_400, 15, 56_147_847, "KRX");
    v["11"] = "-8100".into();
    assert_eq!(day(v.clone()), Some(DayTotals { change_centi: -810_000, cumulative: Volume(56_147_847), traded_million_won: None, open: None, high: None, low: None }));
    let mut with_value = v.clone();
    with_value["14"] = "123456".into();
    assert_eq!(day(with_value), Some(DayTotals { change_centi: -810_000, cumulative: Volume(56_147_847), traded_million_won: Some(123_456), open: None, high: None, low: None }));
    for (fid, bad) in [("11", "x"), ("13", "")] {
        let mut broken = v.clone();
        broken[fid] = bad.into();
        assert_eq!(day(broken), None, "{fid}={bad:?}: 체결은 그대로 받고 그날 값만 없다");
    }
    v.as_object_mut().unwrap().remove("11");
    assert_eq!(day(v), None);
}

#[test]
fn real_0b_parses_open_high_low_fids_into_day_totals() {
    let day = |values: Value| match one("0B", "005930_AL", values) {
        Ok(RealItem::Trade(tick)) => tick.day,
        other => panic!("{other:?}"),
    };
    let mut signed_and_spaced = trade_values("093001", 71_200, 15, 100, "KRX");
    signed_and_spaced["11"] = "+500".into();
    signed_and_spaced["16"] = " 70500".into();
    signed_and_spaced["17"] = "+71500".into();
    signed_and_spaced["18"] = "-70100".into();
    assert_eq!(
        day(signed_and_spaced),
        Some(DayTotals {
            change_centi: 50_000,
            cumulative: Volume(100),
            traded_million_won: None,
            open: Price::from_centi(7_050_000),
            high: Price::from_centi(7_150_000),
            low: Price::from_centi(7_010_000),
        })
    );
    let mut zero_and_missing = trade_values("093001", 71_200, 15, 100, "KRX");
    zero_and_missing["16"] = "0".into();
    zero_and_missing["17"] = "x".into();
    assert_eq!(
        day(zero_and_missing),
        Some(DayTotals { change_centi: 0, cumulative: Volume(100), traded_million_won: None, open: None, high: None, low: None })
    );
}

#[test]
fn quote_data_builds_combined_and_exchange_quote_states_from_stock_tick() {
    use contract::feed::QuoteState;

    let received = at("20261204", 9, 30, 2);
    let symbol = contract::SymbolCode::parse("005930").unwrap();
    let expected_at_ms = at("20261204", 9, 30, 1).unix() * 1000;
    let combined_state = QuoteState {
        at_ms: expected_at_ms,
        price: 71_200,
        previous_close: 70_000,
        open: 70_500,
        high: 71_500,
        low: 70_100,
        volume: 10_000,
        traded_won: 710_000_000,
    };
    let venue_state = QuoteState {
        at_ms: expected_at_ms,
        price: 71_200,
        previous_close: 70_000,
        open: 0,
        high: 0,
        low: 0,
        volume: 0,
        traded_won: 0,
    };
    let make_values = |exchange: &str| {
        let mut values = trade_values("093001", 71_200, 15, 10_000, exchange);
        values["11"] = "+1200".into();
        values["14"] = "710".into();
        values["16"] = " 70500".into();
        values["17"] = "+71500".into();
        values["18"] = "-70100".into();
        values
    };

    let RealItem::Trade(krx_tick) = one("0B", "005930_AL", make_values("KRX")).unwrap() else { panic!("체결이 아니다") };
    assert_eq!(
        quote_data(&krx_tick, received),
        vec![
            MarketData::Quote { symbol: symbol.clone(), venue: FeedVenue::Combined, state: combined_state },
            MarketData::Quote { symbol: symbol.clone(), venue: FeedVenue::Krx, state: venue_state },
        ]
    );

    let RealItem::Trade(nxt_tick) = one("0B", "005930_AL", make_values("NXT")).unwrap() else { panic!("체결이 아니다") };
    assert_eq!(
        quote_data(&nxt_tick, received),
        vec![
            MarketData::Quote { symbol: symbol.clone(), venue: FeedVenue::Combined, state: combined_state },
            MarketData::Quote { symbol: symbol.clone(), venue: FeedVenue::Nxt, state: venue_state },
        ]
    );

    let RealItem::Trade(unknown_tick) = one("0B", "005930_AL", make_values("1")).unwrap() else { panic!("체결이 아니다") };
    assert_eq!(
        quote_data(&unknown_tick, received),
        vec![MarketData::Quote { symbol, venue: FeedVenue::Combined, state: combined_state }]
    );
}

#[test]
fn real_0b_that_cannot_be_read_is_an_error() {
    let ok = trade_values("093001", 71_200, 15, 100, "KRX");
    assert!(one("0B", "005930", ok.clone()).is_err(), "_AL만 등록한다");
    assert!(one("0B", "00593_AL", ok.clone()).is_err());
    for (fid, bad) in [("20", "093060"), ("20", "9301"), ("10", "0"), ("10", "x"), ("15", "")] {
        let mut v = ok.clone();
        v[fid] = bad.into();
        assert!(one("0B", "005930_AL", v).is_err(), "{fid}={bad:?}");
    }
    let mut no_time = ok.clone();
    no_time.as_object_mut().unwrap().remove("20");
    assert!(one("0B", "005930_AL", no_time).is_err());
}

#[test]
fn real_0j_level_is_a_signed_decimal_and_volume_is_cumulative() {
    let index = IndexCode::KOSPI;
    let at = TimeOfDay::hms(10, 56, 2).unwrap();
    assert_eq!(one("0J", "001", index_values("105602", -505_969, 28_264)), Ok(RealItem::Index { index, hhmmss: at, price: Price::from_centi(505_969).unwrap(), cumulative: 28_264, change_centi: None }));
    let change = |s: &str| match one("0J", "150", json!({"20": "105602", "10": "-1327.93", "11": s, "13": "28264"})) {
        Ok(RealItem::Index { change_centi, .. }) => change_centi,
        other => panic!("{other:?}"),
    };
    assert_eq!((change("-43.69"), change("+0.5"), change("0.00"), change("x")), (Some(-4_369), Some(50), Some(0), None));
    let level = |s: &str| one("0J", "001", json!({"20": "105602", "10": s, "13": "1"})).map(|i| match i {
        RealItem::Index { price, .. } => price.centi(),
        other => panic!("{other:?}"),
    });
    assert_eq!(level("-1327.93"), Ok(132_793));
    assert_eq!(level("+1327.9"), Ok(132_790));
    assert_eq!(level("1327"), Ok(132_700));
    for bad in ["1327.931", "0.00", ".5", "+", "1,327.93", "13a7.93"] {
        assert!(level(bad).is_err(), "{bad:?}");
    }
    assert!(one("0J", "001_AL", index_values("105602", 1, 1)).is_err());
}

#[test]
fn real_frames_keep_each_item_separately() {
    let text = json!({"trnm": "REAL", "data": [
        {"type": "0B", "item": "005930_AL", "values": trade_values("093001", 71_200, 15, 100, "KRX")},
        {"type": "0B", "item": "005930_AL", "values": {"20": "x"}},
        {"type": "0g", "item": "005930_AL", "values": {}},
    ]}).to_string();
    let WsFrame::Real(items) = parse_ws_frame(&text).unwrap() else { panic!() };
    assert!(matches!(items.as_slice(), [Ok(RealItem::Trade(_)), Err(_), Ok(RealItem::OtherType(k))] if k == "0g"));
}

#[test]
fn reg_and_remove_messages() {
    let stock = Symbol::Stock(StockCode::parse("005930").unwrap());
    let both: Registrations = [(RealType::Trade, stock), (RealType::Index, Symbol::Index(IndexCode::KOSPI))].into();
    let v: Value = serde_json::from_str(&reg_message(&both)).unwrap();
    assert_eq!(v, json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": ["005930_AL"], "type": ["0B"]}, {"item": ["001"], "type": ["0J"]}]}));
    let v: Value = serde_json::from_str(&reg_message(&[(RealType::Index, Symbol::Index(IndexCode::KOSDAQ))].into())).unwrap();
    assert_eq!(v["data"], json!([{"item": ["101"], "type": ["0J"]}]), "빈 원소는 넣지 않는다");
    let v: Value = serde_json::from_str(&reg_message(&[(RealType::Book, stock), (RealType::Program, stock), (RealType::Broker, stock)].into())).unwrap();
    assert_eq!(v["data"], json!([{"item": ["005930_AL"], "type": ["0D"]}, {"item": ["005930_AL"], "type": ["0w"]}, {"item": ["005930_AL"], "type": ["0F"]}]));
    let v: Value = serde_json::from_str(&reg_message(&[(RealType::Book, stock), (RealType::AfterHours, stock)].into())).unwrap();
    assert!(v["data"].as_array().unwrap().contains(&json!({"item": ["005930_AL"], "type": ["0E"]})));
    assert_eq!(RealType::AfterHours.as_wire(), "0E");
    let v: Value = serde_json::from_str(&remove_message(RealType::Trade, &[stock].into())).unwrap();
    assert_eq!(v, json!({"trnm": "REMOVE", "grp_no": "1", "data": [{"item": ["005930_AL"], "type": ["0B"]}]}));
}

fn book_values() -> Value {
    let mut values = json!({"21": "093001", "23": "71150", "24": "300", "121": "5100", "125": "4200"});
    for depth in 1..=10_i64 {
        values[(40 + depth).to_string()] = json!(format!("+{}", 71_000 + depth * 100));
        values[(50 + depth).to_string()] = json!(format!("-{}", 71_000 - (depth - 1) * 100));
        values[(60 + depth).to_string()] = json!((100 * depth).to_string());
        values[(70 + depth).to_string()] = json!((10 * depth).to_string());
    }
    values
}

const KRX_ASK_QTY: i64 = 6043;
const KRX_BID_QTY: i64 = 6053;
const NXT_ASK_QTY: i64 = 6065;
const NXT_BID_QTY: i64 = 6075;

fn split_book_values(krx: impl Fn(i64) -> i64, nxt: impl Fn(i64) -> i64) -> Value {
    let mut values = book_values();
    for fid in ["23", "24"] {
        values[fid] = json!("0");
    }
    let mut totals = (0, 0);
    for depth in 1..=10_i64 {
        let (krx_qty, nxt_qty) = (krx(depth), nxt(depth));
        totals = (totals.0 + krx_qty, totals.1 + nxt_qty);
        for (combined, krx_base, nxt_base) in [(60, KRX_ASK_QTY, NXT_ASK_QTY), (70, KRX_BID_QTY, NXT_BID_QTY)] {
            values[(combined + depth).to_string()] = json!((krx_qty + nxt_qty).to_string());
            values[(krx_base + depth).to_string()] = json!(krx_qty.to_string());
            values[(nxt_base + depth).to_string()] = json!(nxt_qty.to_string());
        }
    }
    for (fid, total) in [("121", totals.0 + totals.1), ("125", totals.0 + totals.1), ("6064", totals.0), ("6065", totals.0), ("6086", totals.1), ("6087", totals.1)] {
        values[fid] = json!(total.to_string());
    }
    values
}

fn venue_books(values: Value) -> Vec<(FeedVenue, contract::feed::BookState)> {
    to_market_data(&one("0D", "005930_AL", values).unwrap(), at("20261204", 9, 30, 2))
        .into_iter()
        .map(|data| match data {
            MarketData::Book { venue, state, .. } => (venue, state),
            other => panic!("호가가 아니다: {other:?}"),
        })
        .collect()
}

fn book(result: Result<RealItem, WireError>) -> BookSnapshot {
    match result {
        Ok(RealItem::Book(frame)) => frame.registered,
        other => panic!("호가가 아니다: {other:?}"),
    }
}

fn after_hours(result: Result<RealItem, WireError>) -> AfterHoursTotals {
    match result {
        Ok(RealItem::AfterHours(totals)) => totals,
        other => panic!("시간외 호가가 아니다: {other:?}"),
    }
}

#[test]
fn parses_0e_into_after_hours_totals() {
    let totals = after_hours(one("0E", "005930_AL", json!({"21": "083512", "131": "13770", "132": "+500", "135": "0", "136": "0"})));
    assert_eq!(totals, AfterHoursTotals { symbol: Symbol::Stock(StockCode::parse("005930").unwrap()), hhmmss: TimeOfDay::hms(8, 35, 12).unwrap(), total_ask_qty: Volume(13_770), total_bid_qty: Volume(0) });
    let blank = after_hours(one("0E", "005930_AL", json!({"21": "083512", "131": "13770", "135": ""})));
    assert_eq!((blank.total_ask_qty, blank.total_bid_qty), (Volume(13_770), Volume(0)));
    assert!(one("0E", "005930_AL", json!({"131": "1", "135": "1"})).is_err(), "호가시간이 없다");
    assert!(one("0E", "005930_AL", json!({"21": "8:35", "131": "1", "135": "1"})).is_err(), "호가시간을 읽을 수 없다");
    assert!(one("0E", "005930", json!({"21": "083512", "131": "1", "135": "1"})).is_err(), "_AL이 아니다");
}

#[test]
fn the_book_item_code_says_which_venue_it_is() {
    let samsung = Symbol::Stock(StockCode::parse("005930").unwrap());
    let venue_of = |item: &str| {
        let book = book(one("0D", item, book_values()));
        (book.symbol, book.venue)
    };
    assert_eq!(venue_of("005930_AL"), (samsung, Venue::Combined));
    assert_eq!(venue_of("005930"), (samsung, Venue::Krx));
    assert_eq!(venue_of("005930_NX"), (samsung, Venue::Nxt));
    assert!(one("0E", "005930_NX", json!({"21": "083512", "131": "1", "135": "1"})).is_err(), "0E는 통합 코드만 받는다");
}

#[test]
fn venue_books_register_and_remove_their_own_item_code() {
    let stock = Symbol::Stock(StockCode::parse("005930").unwrap());
    let registrations: Registrations = [(RealType::Trade, stock), (RealType::BookKrx, stock), (RealType::BookNxt, stock), (RealType::AfterHours, stock)].into();
    let v: Value = serde_json::from_str(&reg_message(&registrations)).unwrap();
    assert_eq!(v["data"], json!([
        {"item": ["005930_AL"], "type": ["0B"]},
        {"item": ["005930_AL"], "type": ["0E"]},
        {"item": ["005930"], "type": ["0D"]},
        {"item": ["005930_NX"], "type": ["0D"]},
    ]));
    let v: Value = serde_json::from_str(&remove_message(RealType::BookNxt, &[stock].into())).unwrap();
    assert_eq!(v["data"], json!([{"item": ["005930_NX"], "type": ["0D"]}]));
    assert!(RealType::BookKrx.has_own_code() && RealType::BookNxt.has_own_code() && !RealType::Book.has_own_code());
    assert_eq!((RealType::BookKrx.companion(), RealType::Trade.companion()), (Some(RealType::AfterHours), None));
}

#[test]
fn parses_book_frame_into_ten_levels() {
    let book = book(one("0D", "005930_AL", book_values()));
    let level = |won: u64, qty: u64| Some(BookLevel { price: Price::from_centi(won * 100).unwrap(), qty: Volume(qty) });
    assert_eq!((book.symbol, book.hhmmss), (Symbol::Stock(StockCode::parse("005930").unwrap()), TimeOfDay::hms(9, 30, 1).unwrap()));
    assert_eq!((book.asks[0], book.asks[9]), (level(71_100, 100), level(72_000, 1_000)));
    assert_eq!((book.bids[0], book.bids[9]), (level(71_000, 10), level(70_100, 100)));
    assert_eq!((book.total_ask_qty, book.total_bid_qty), (Volume(5_100), Volume(4_200)));
    assert_eq!(book.expected, Some(ExpectedTrade { price: Price::from_centi(7_115_000).unwrap(), qty: Volume(300) }));
}

#[test]
fn one_combined_book_frame_gives_the_krx_and_nxt_books_without_their_empty_levels() {
    let books = venue_books(split_book_values(|depth| depth * 10, |depth| if depth % 2 == 0 { depth } else { 0 }));
    let [(FeedVenue::Combined, combined), (FeedVenue::Krx, krx), (FeedVenue::Nxt, nxt)] = books.as_slice() else { panic!("{books:?}") };
    let level = |price, quantity| FeedBookLevel { price, quantity };
    assert_eq!((combined.asks.len(), combined.asks[1], combined.total_ask_quantity), (10, level(71_200, 22), 580));
    assert_eq!((krx.asks.len(), krx.asks[0], krx.bids[9]), (10, level(71_100, 10), level(70_100, 100)));
    assert_eq!((krx.total_ask_quantity, krx.total_bid_quantity), (550, 550));
    assert_eq!(nxt.asks, [level(71_200, 2), level(71_400, 4), level(71_600, 6), level(71_800, 8), level(72_000, 10)]);
    assert_eq!(nxt.bids, [level(70_900, 2), level(70_700, 4), level(70_500, 6), level(70_300, 8), level(70_100, 10)]);
    assert_eq!((nxt.total_ask_quantity, nxt.total_bid_quantity), (30, 30));
    assert!(books.iter().all(|(_, state)| state.at_ms == combined.at_ms));
}

#[test]
fn a_venue_without_quantity_is_left_out_until_the_combined_book_is_empty_too() {
    let venues = |values| venue_books(values).into_iter().map(|(venue, state)| (venue, state.asks.len() + state.bids.len())).collect::<Vec<_>>();
    assert_eq!(venues(split_book_values(|depth| depth, |_| 0)), [(FeedVenue::Combined, 20), (FeedVenue::Krx, 20)]);
    assert_eq!(venues(split_book_values(|_| 0, |depth| depth)), [(FeedVenue::Combined, 20), (FeedVenue::Nxt, 20)]);
    let emptied = venue_books(split_book_values(|_| 0, |_| 0));
    assert_eq!(emptied.iter().map(|(venue, _)| *venue).collect::<Vec<_>>(), [FeedVenue::Combined, FeedVenue::Krx, FeedVenue::Nxt]);
    assert!(emptied.iter().all(|(_, state)| *state == emptied[0].1 && state.asks.len() == 10 && state.asks.iter().chain(&state.bids).all(|level| level.quantity == 0)));
    assert_eq!(venues(book_values()), [(FeedVenue::Combined, 20)], "거래소 필드가 없는 메시지");
}

#[test]
fn the_expected_trade_goes_to_the_only_venue_that_quotes() {
    let expected = |krx: i64, nxt: i64| {
        let mut values = split_book_values(|_| krx, |_| nxt);
        values["23"] = json!("71150");
        values["24"] = json!("300");
        venue_books(values).into_iter().map(|(venue, state)| (venue, state.expected.map(|fill| fill.price))).collect::<Vec<_>>()
    };
    assert_eq!(expected(5, 0), [(FeedVenue::Combined, Some(71_150)), (FeedVenue::Krx, Some(71_150))]);
    assert_eq!(expected(0, 5), [(FeedVenue::Combined, Some(71_150)), (FeedVenue::Nxt, Some(71_150))]);
    assert_eq!(expected(5, 5), [(FeedVenue::Combined, Some(71_150)), (FeedVenue::Krx, None), (FeedVenue::Nxt, None)]);
}

#[test]
fn an_unreadable_venue_quantity_keeps_the_combined_book() {
    let mut values = split_book_values(|depth| depth, |depth| depth);
    values["6044"] = json!("?");
    assert_eq!(venue_books(values).into_iter().map(|(venue, _)| venue).collect::<Vec<_>>(), [FeedVenue::Combined, FeedVenue::Nxt]);
}

#[test]
fn a_crossed_book_is_read_as_it_comes() {
    let mut values = book_values();
    values["41"] = json!("+70900");
    values["51"] = json!("-71000");
    let book = book(one("0D", "005930_AL", values));
    assert!(book.bids[0].unwrap().price > book.asks[0].unwrap().price);
}

#[test]
fn book_levels_without_a_price_are_absent_and_expected_values_may_be_zero() {
    let mut values = book_values();
    values["59"] = json!("0");
    values["60"] = json!("");
    values["23"] = json!("0");
    values["24"] = json!("0");
    let book = book(one("0D", "005930_AL", values));
    assert!(book.bids[8].is_none() && book.bids[9].is_none());
    assert!(book.bids[7].is_some() && book.asks.iter().all(Option::is_some));
    assert_eq!(book.expected, None);
}

#[test]
fn a_book_frame_needs_a_time_a_stock_code_and_readable_numbers() {
    let mut no_time = book_values();
    no_time.as_object_mut().unwrap().remove("21");
    assert!(one("0D", "005930_AL", no_time).is_err());
    assert!(one("0D", "5930", book_values()).is_err());
    assert!(one("0D", "005930_XX", book_values()).is_err());
    let mut garbage = book_values();
    garbage["61"] = json!("x");
    assert!(one("0D", "005930_AL", garbage).is_err());
}

#[test]
fn parses_program_frame() {
    let values = json!({"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"});
    let Ok(RealItem::Program(row)) = one("0w", "005930_AL", values) else { panic!() };
    assert_eq!(row, RealProgramTrade {
        symbol: Symbol::Stock(StockCode::parse("005930").unwrap()),
        hhmmss: TimeOfDay::hms(9, 30, 2).unwrap(),
        price: Price::from_centi(7_120_000),
        sell_qty: Volume(100),
        sell_amount_million_won: 7,
        buy_qty: Volume(300),
        buy_amount_million_won: 21,
        net_buy_qty: 200,
        net_buy_qty_change: -5,
        net_buy_amount_million_won: 14,
        net_buy_amount_change_million_won: -1,
    });
    assert!(one("0w", "005930_AL", json!({"10": "71200"})).is_err(), "시각이 없다");
}

#[test]
fn parses_broker_frame_with_member_names() {
    let values = json!({
        "141": "미래에셋", "142": "키움", "146": "001", "147": "002", "161": "5000", "162": "4000", "166": "-30", "167": "+12",
        "151": "삼성", "156": "003", "171": "3000", "176": "9",
        "143": "이름만", "148": "",
    });
    let Ok(RealItem::Broker(snapshot)) = one("0F", "005930_AL", values) else { panic!() };
    let entry = |code: &str, name: &str, cumulative: u64, change: i64| BrokerEntry { member_code: code.into(), member_name: name.into(), cumulative_qty: Volume(cumulative), change_qty: change };
    assert_eq!(snapshot.sells, [entry("001", "미래에셋", 5_000, -30), entry("002", "키움", 4_000, 12)]);
    assert_eq!(snapshot.buys, [entry("003", "삼성", 3_000, 9)]);
    let Ok(RealItem::Broker(empty)) = one("0F", "005930_AL", json!({})) else { panic!() };
    assert!(empty.sells.is_empty() && empty.buys.is_empty());
}

#[test]
fn a_book_frame_with_an_unreadable_expected_quantity_keeps_its_levels() {
    let mut values = book_values();
    values["24"] = json!("x");
    let book = book(one("0D", "005930_AL", values));
    assert_eq!(book.expected, None);
    assert!(book.asks.iter().all(Option::is_some));
}

#[test]
fn a_book_price_sent_as_a_json_number_is_read_not_dropped() {
    let mut values = book_values();
    values["41"] = json!(71_100);
    let book = book(one("0D", "005930_AL", values));
    assert_eq!(book.asks[0].unwrap().price, Price::from_centi(7_110_000).unwrap());
}

#[test]
fn a_book_frame_prefers_fid_291_and_292_over_23_and_24_when_present() {
    let mut values = book_values();
    values["291"] = json!("+71300");
    values["292"] = json!("450");
    let preferred = book(one("0D", "005930_NX", values));
    assert_eq!(preferred.expected, Some(ExpectedTrade { price: Price::from_centi(7_130_000).unwrap(), qty: Volume(450) }));
    let mut zero_291 = book_values();
    zero_291["291"] = json!(" 0");
    zero_291["292"] = json!("0");
    let fallback = book(one("0D", "005930_NX", zero_291));
    assert_eq!(fallback.expected, Some(ExpectedTrade { price: Price::from_centi(7_115_000).unwrap(), qty: Volume(300) }));
}

fn expected_of(item: &str, overrides: &[(&str, Value)]) -> (Option<u32>, Option<u32>) {
    let mut values = book_values();
    for (fid, value) in overrides {
        values[*fid] = value.clone();
    }
    let Ok(RealItem::Book(frame)) = one("0D", item, values) else { panic!("호가가 아닙니다") };
    let won = |price: Price| u32::try_from(price.centi() / 100).unwrap();
    (frame.registered.expected.map(|expected| won(expected.price)), frame.expected_previous_close.map(won))
}

#[test]
fn the_expected_previous_close_comes_from_the_change_fid_paired_with_the_price() {
    let pair_291 = [("291", json!("+71300")), ("292", json!("450")), ("294", json!("+500")), ("200", json!("+900"))];
    assert_eq!(expected_of("005930_AL", &pair_291), (Some(71_300), Some(70_800)));
    let pair_23 = [("294", json!("+500")), ("200", json!("+900"))];
    assert_eq!(expected_of("005930_AL", &pair_23), (Some(71_150), Some(70_250)));
    let empty_291 = [("291", json!(" 0")), ("292", json!("0")), ("294", json!("+500")), ("200", json!("+900"))];
    assert_eq!(expected_of("005930_AL", &empty_291), (Some(71_150), Some(70_250)));
}

#[test]
fn the_expected_change_is_signed_won_and_zero_means_no_change() {
    for (change, previous_close) in [(json!("-350"), 71_500), (json!(" +50"), 71_100), (json!(" 0"), 71_150), (json!("0"), 71_150), (json!(-350), 71_500)] {
        assert_eq!(expected_of("005930_AL", &[("200", change.clone())]), (Some(71_150), Some(previous_close)), "{change}");
    }
}

#[test]
fn an_unusable_expected_change_keeps_the_book_and_the_expected_price() {
    assert_eq!(expected_of("005930_AL", &[]), (Some(71_150), None));
    for change in [json!(""), json!("  "), json!("x"), json!("+71150"), json!("+80000"), json!("9223372036854775807"), Value::Null] {
        assert_eq!(expected_of("005930_AL", &[("200", change.clone())]), (Some(71_150), None), "{change}");
    }
}

#[test]
fn only_a_combined_book_with_an_expected_price_makes_expected_data() {
    let received = at("20261204", 8, 55, 2);
    let expected_data = |item: &str, values: Value| {
        let Ok(RealItem::Book(frame)) = one("0D", item, values) else { panic!("호가가 아닙니다") };
        book_expected_data(&frame, received)
    };
    let mut with_change = book_values();
    with_change["200"] = json!("+150");
    let state = ExpectedState { at_ms: at("20261204", 9, 30, 1).unix() * 1000, price: 71_150, previous_close: 71_000 };
    assert_eq!(expected_data("005930_AL", with_change.clone()), Some(MarketData::Expected { symbol: SymbolCode::parse("005930").unwrap(), state }));
    assert_eq!(expected_data("005930", with_change.clone()), None);
    assert_eq!(expected_data("005930_NX", with_change), None);
    let unknown = ExpectedState { previous_close: 0, ..state };
    assert_eq!(expected_data("005930_AL", book_values()), Some(MarketData::Expected { symbol: SymbolCode::parse("005930").unwrap(), state: unknown }));
    let mut no_expected = book_values();
    no_expected["23"] = json!("0");
    assert_eq!(expected_data("005930_AL", no_expected), None);
}

#[test]
fn a_broker_frame_whose_values_are_not_an_object_is_rejected() {
    assert!(one("0F", "005930_AL", Value::Null).is_err());
    assert!(one("0F", "005930_AL", json!("x")).is_err());
}

fn at(date: &str, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd(date).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
}

#[test]
fn a_trade_becomes_one_combined_print_with_the_exchange_kept_on_the_print() {
    let received = at("20261204", 9, 30, 2);
    let mut values = trade_values("093001", -71_200, -15, 100, "NXT");
    values["228"] = json!("112.34");
    values["851"] = json!("9395");
    let item = one("0B", "005930_AL", values).unwrap();
    let data = to_market_data(&item, received);
    let [MarketData::Trades { symbol, venue, prints }] = data.as_slice() else { panic!("{data:?}") };
    assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Combined));
    assert_eq!(
        prints,
        &[TradePrint {
            at_ms: at("20261204", 9, 30, 1).unix() * 1000,
            price: 71_200,
            quantity: 15,
            side: FeedTradeSide::Sell,
            venue: PrintVenue::Nxt,
            strength_centi: Some(11_234),
            same_time_ratio_centi: Some(9_395),
        }],
    );

    let plain = one("0B", "005930_AL", trade_values("093002", 71_300, 3, 103, "KRX")).unwrap();
    let plain_data = to_market_data(&plain, received);
    let [MarketData::Trades { prints: plain_prints, .. }] = plain_data.as_slice() else { panic!("{plain_data:?}") };
    assert_eq!((plain_prints[0].strength_centi, plain_prints[0].same_time_ratio_centi), (None, None));
}

#[test]
fn a_book_keeps_ten_levels_in_won_and_a_venue_item_is_that_venues_book() {
    let received = at("20261204", 9, 30, 2);
    let item = one("0D", "005930_AL", book_values()).unwrap();
    let data = to_market_data(&item, received);
    let [MarketData::Book { venue: FeedVenue::Combined, state, .. }] = data.as_slice() else { panic!("{data:?}") };
    assert_eq!((state.asks.len(), state.bids.len()), (10, 10));
    assert_eq!(state.asks[0], FeedBookLevel { price: 71_100, quantity: 100 });
    assert_eq!(state.expected, Some(ExpectedFill { price: 71_150, quantity: 300 }));
    for (item, expected) in [("005930", FeedVenue::Krx), ("005930_NX", FeedVenue::Nxt)] {
        let data = to_market_data(&one("0D", item, book_values()).unwrap(), received);
        let [MarketData::Book { venue, .. }] = data.as_slice() else { panic!("{data:?}") };
        assert_eq!(*venue, expected);
    }
}

#[test]
fn program_and_brokers_are_stock_rows_and_other_items_make_nothing() {
    let received = at("20261204", 9, 30, 2);
    let program = one("0w", "005930_AL", json!({"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"})).unwrap();
    let data = to_market_data(&program, received);
    let [MarketData::Program { rows, .. }] = data.as_slice() else { panic!() };
    assert_eq!((rows[0].price, rows[0].net_qty, rows[0].net_qty_change), (Some(71_200), 200, -5));
    let brokers = one("0F", "005930_AL", json!({"141": "미래에셋", "146": "001", "161": "5000", "166": "-30", "267": "1,200", "268": "-3"})).unwrap();
    let data = to_market_data(&brokers, received);
    let [MarketData::Brokers { state, .. }] = data.as_slice() else { panic!() };
    assert_eq!((state.sells.len(), state.sells[0].code.as_str(), state.foreign_net, state.foreign_change), (1, "001", Some(1_200), Some(-3)));
    assert_eq!(state.at_ms, received.unix() * 1000);
    assert!(to_market_data(&RealItem::AuctionOnly, received).is_empty());
}

#[test]
fn an_after_hours_item_becomes_the_totals_stamped_with_its_own_quote_time() {
    let received = at("20261204", 8, 35, 14);
    let item = one("0E", "005930_AL", json!({"21": "083512", "131": "13770", "135": "0"})).unwrap();
    let data = to_market_data(&item, received);
    let [MarketData::AfterHours { symbol, state }] = data.as_slice() else { panic!("{data:?}") };
    assert_eq!((symbol.as_str(), state.at_ms, state.total_ask, state.total_bid), ("005930", at("20261204", 8, 35, 12).unix() * 1000, 13_770, 0));
}

#[test]
fn account_event_debug_never_exposes_account_number() {
    let Ok(RealItem::Account(event)) = one("00", "", json!({"9201": "8123-4567", "9203": "0001", "913": "체결", "915": "+3", "911": "3"})) else { panic!() };
    assert!(!format!("{event:?}").contains("8123"));
    assert!(!format!("{event:?}").contains("4567"));
}

#[test]
fn extracted_books_carry_the_combined_tenth_level_coverage_range() {
    use contract::feed::BookRange as FeedBookRange;

    let full = venue_books(split_book_values(|depth| depth * 10, |depth| if depth % 2 == 0 { depth } else { 0 }));
    let [(FeedVenue::Combined, combined), (FeedVenue::Krx, krx), (FeedVenue::Nxt, nxt)] = full.as_slice() else { panic!("{full:?}") };
    assert_eq!(combined.extracted_range, None);
    let expected = Some(FeedBookRange { max_ask: Some(72_000), min_bid: Some(70_100) });
    assert_eq!(krx.extracted_range, expected);
    assert_eq!(nxt.extracted_range, expected);

    let mut shallow = split_book_values(|depth| if depth <= 8 { depth * 10 } else { 0 }, |depth| if depth <= 5 { depth } else { 0 });
    shallow["50"] = json!("0");
    shallow["60"] = json!("0");
    let shallow_books = venue_books(shallow);
    assert!(shallow_books.iter().all(|(_, state)| state.extracted_range.is_none()));

    let mut ask_only_ten = split_book_values(|depth| depth * 10, |depth| depth);
    ask_only_ten["60"] = json!("0");
    ask_only_ten["80"] = json!("0");
    ask_only_ten["6063"] = json!("0");
    ask_only_ten["6085"] = json!("0");
    let ask_only_books = venue_books(ask_only_ten);
    let [(FeedVenue::Combined, combined), (FeedVenue::Krx, krx), (FeedVenue::Nxt, nxt)] = ask_only_books.as_slice() else { panic!("{ask_only_books:?}") };
    assert_eq!(combined.extracted_range, None);
    assert_eq!(krx.extracted_range, Some(FeedBookRange { max_ask: Some(72_000), min_bid: None }));
    assert_eq!(nxt.extracted_range, Some(FeedBookRange { max_ask: Some(72_000), min_bid: None }));

    let emptied = venue_books(split_book_values(|_| 0, |_| 0));
    assert!(emptied.iter().all(|(_, state)| state.extracted_range.is_none()));

    let received = at("20261204", 9, 30, 2);
    for item in ["005930", "005930_NX"] {
        let data = to_market_data(&one("0D", item, book_values()).unwrap(), received);
        let [MarketData::Book { state, .. }] = data.as_slice() else { panic!("{data:?}") };
        assert_eq!(state.extracted_range, None);
    }
}
