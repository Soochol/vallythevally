use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedCloseReason, FeedRejectReason, FeedServerMessage, FeedVenue, SourceState, SymbolId};
use feed_hub::close_code;

const FORBIDDEN: [&str; 8] = ["키움", "한투", "한국투자", "8005", "8050", "1904", "점검", "장애"];

fn assert_clean(label: &str, text: &str) {
    for word in FORBIDDEN {
        assert!(!text.contains(word), "{label}에 금지어 {word}가 있다: {text}");
    }
}

#[test]
fn nothing_a_subscriber_can_read_names_a_broker_or_an_outage() {
    let symbol = SymbolCode::parse("005930").unwrap();
    let rejections = [FeedRejectReason::SubscriptionLimit, FeedRejectReason::UnknownSymbol, FeedRejectReason::UnsupportedStream, FeedRejectReason::NotCollected];
    let states = [SourceState::Interrupted, SourceState::Restored];
    let closings = [FeedCloseReason::SlowConsumer, FeedCloseReason::TicketExpired, FeedCloseReason::ServerShutdown, FeedCloseReason::ConnectionLimit];
    let mut messages = Vec::new();
    for reason in rejections {
        messages.push(FeedServerMessage::Rejected { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: symbol.clone(), reason });
    }
    for state in states {
        messages.push(FeedServerMessage::Source { symbol_id: SymbolId(1), channel: FeedChannel::Trades, venue: FeedVenue::Combined, state });
    }
    for reason in closings {
        messages.push(FeedServerMessage::Closing { reason });
    }
    for message in &messages {
        assert_clean("제어 메시지", &serde_json::to_string(message).unwrap());
    }
    for reason in closings {
        let (_, text) = close_code(reason);
        assert_clean("닫기 이유", text);
    }
}
