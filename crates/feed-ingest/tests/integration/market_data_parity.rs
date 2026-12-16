use contract::feed::FeedVenue;
use contract::ingest::MarketData;
use domain::{KstDate, KstTime, TimeOfDay};
use feed_ingest::SessionEvent;
use feed_ingest::broker::{BarWants, Normalizer};
use feed_ingest::expected::NxtListing;
use kiwoom_core::realtime::{RealItem, WsFrame, parse_ws_frame, to_market_data};
use serde_json::{Value, json};
use broker_io::market_source::stream::StreamEvent;

fn received_at() -> KstTime {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd("20261204").unwrap(), TimeOfDay::hms(9, 30, 2).unwrap())
}

fn real_frame(kind: &str, item: &str, values: Value) -> String {
    json!({"trnm": "REAL", "data": [{"type": kind, "item": item, "values": values}]}).to_string()
}

fn items(text: &str) -> Vec<RealItem> {
    let WsFrame::Real(items) = parse_ws_frame(text).unwrap() else { panic!("REAL 글이 아니다") };
    items.into_iter().map(Result::unwrap).collect()
}

fn book_values() -> Value {
    let mut values = json!({"21": "093001", "23": "71150", "24": "300", "121": "5100", "125": "4200"});
    for depth in 1..=10_i64 {
        values[(40 + depth).to_string()] = json!(format!("+{}", 71_000 + depth * 100));
        values[(50 + depth).to_string()] = json!(format!("-{}", 71_000 - (depth - 1) * 100));
        values[(60 + depth).to_string()] = json!((100 * depth).to_string());
        values[(70 + depth).to_string()] = json!((10 * depth).to_string());
        values[(6043 + depth).to_string()] = json!((60 * depth).to_string());
        values[(6053 + depth).to_string()] = json!((10 * depth).to_string());
        values[(6065 + depth).to_string()] = json!((40 * depth).to_string());
        values[(6075 + depth).to_string()] = json!("0");
    }
    values
}

fn stream_events(item: &RealItem) -> Vec<StreamEvent> {
    match item {
        RealItem::Trade(tick) => vec![StreamEvent::Tick { tick: *tick, received_at: received_at() }],
        RealItem::Book(frame) => frame.books().map(|book| StreamEvent::Book { book: Box::new(*book), received_at: received_at() }).collect(),
        RealItem::Program(row) => vec![StreamEvent::Program { row: *row, received_at: received_at() }],
        RealItem::Broker(snapshot) => vec![StreamEvent::Broker { snapshot: snapshot.clone(), received_at: received_at() }],
        RealItem::AfterHours(totals) => vec![StreamEvent::AfterHours { totals: totals.clone(), received_at: received_at() }],
        other => panic!("{other:?}"),
    }
}

fn ingest_combined(item: &RealItem) -> Vec<MarketData> {
    let mut normalizer = Normalizer::new(BarWants::default(), NxtListing::default());
    stream_events(item)
        .into_iter()
        .flat_map(|event| normalizer.push(event))
        .filter_map(|event| match event {
            SessionEvent::Data(data) => Some(data),
            _ => None,
        })
        .filter(|data| match data {
            MarketData::Trades { venue, .. } => *venue == FeedVenue::Combined,
            MarketData::Quote { .. } => false,
            _ => true,
        })
        .collect()
}

#[test]
fn the_same_raw_frames_become_the_same_market_data_as_the_relay_ingest() {
    let frames = [
        real_frame("0B", "005930_AL", json!({"20": "093001", "10": "-71200", "15": "-15", "13": "100", "9081": "NXT", "11": "0"})),
        real_frame("0B", "005930_AL", json!({"20": "093001", "10": "+71200", "15": "+15", "13": "100", "14": "86000", "9081": "KRX", "11": "+500", "228": "101.5"})),
        real_frame("0B", "000660_AL", json!({"20": "093001", "10": "130000", "15": "7", "13": "7", "9081": "1", "11": "0"})),
        real_frame("0D", "005930_AL", book_values()),
        real_frame("0w", "005930_AL", json!({"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"})),
        real_frame("0E", "005930_AL", json!({"21": "083512", "131": "13770", "135": "0"})),
        real_frame(
            "0F",
            "005930_AL",
            json!({"141": "미래에셋", "142": "키움", "146": "001", "147": "002", "161": "5000", "162": "4000", "166": "-30", "167": "+12", "151": "삼성", "156": "003", "171": "3000", "176": "9", "267": "1,200", "268": "-3"}),
        ),
    ];
    for text in frames {
        for item in items(&text) {
            let relay = ingest_combined(&item);
            assert!(!relay.is_empty(), "{text}");
            assert_eq!(to_market_data(&item, received_at()), relay, "{text}");
        }
    }
}
