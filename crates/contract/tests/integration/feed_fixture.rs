use std::collections::BTreeSet;

use contract::feed::{
    BrokerRow, BrokersState, FEED_HEADER_BYTES, FeedBody, FeedChannel, FeedFrame, FeedVenue, FrameKind, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, MAX_PROGRAM_ROWS_PER_FRAME,
    MAX_VI_ROWS_PER_FRAME, MAX_WHALE_EVENTS_PER_FRAME, MAX_WHALE_SUMMARIES_PER_FRAME, ProgramRow, Sequence, SymbolId, ViDirection, ViFrame, ViMarket, ViRow, WHALE_ROW_BYTES, WhaleFrame, WhaleRow,
    MAX_WHALE_TIERS, WhaleSide, WhaleSummaryRow, WhaleTierRow,
};
use contract::{DecodeError, EncodeError};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    hex: String,
    frame: FeedFrame,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
}

fn fixtures() -> Vec<Case> {
    serde_json::from_str(include_str!("../../../../web/src/feed/frames.fixture.json")).unwrap()
}

fn fixture(name: &str) -> Case {
    fixtures().into_iter().find(|case| case.name == name).unwrap()
}

#[test]
fn web_frame_fixture_matches_the_rust_encoding() {
    let cases = fixtures();
    assert!(cases.len() >= 17);
    let mut channels = BTreeSet::new();
    for case in cases {
        channels.insert(case.frame.body.channel());
        let bytes = case.frame.to_bytes().unwrap();
        assert_eq!(bytes.len(), case.frame.encoded_len(), "{}", case.name);
        assert_eq!(hex(&bytes), case.hex, "{}", case.name);
        assert_eq!(FeedFrame::decode(&unhex(&case.hex)).unwrap(), case.frame, "{}", case.name);
        for cut in 0..bytes.len() {
            assert_eq!(FeedFrame::decode(&bytes[..cut]), Err(DecodeError::Truncated), "{} {cut}바이트 잘림", case.name);
        }
        let mut longer = bytes;
        longer.push(0);
        assert_eq!(FeedFrame::decode(&longer), Err(DecodeError::TrailingBytes), "{}", case.name);
    }
    assert_eq!(channels, FeedChannel::ALL.into_iter().collect());
}

#[test]
fn new_channel_limits_tags_and_text_checks_hold_on_both_sides() {
    let mut index_bytes = unhex(&fixture("index-snapshot-combined").hex);
    index_bytes[FEED_HEADER_BYTES + 12] = 2;
    assert_eq!(FeedFrame::decode(&index_bytes), Err(DecodeError::UnknownTag { field: "changeCenti", value: 2 }));

    let program_row = ProgramRow { at_ms: 1, price: Some(100), sell_qty: 1, sell_amount_mw: 1, buy_qty: 1, buy_amount_mw: 1, net_qty: 0, net_qty_change: 0, net_amount_mw: 0, net_amount_change_mw: 0 };
    let too_many_program = FeedFrame { kind: FrameKind::Snapshot, venue: FeedVenue::Combined, symbol: SymbolId(1), sequence: Sequence(1), body: FeedBody::Program(vec![program_row; MAX_PROGRAM_ROWS_PER_FRAME + 1]) };
    assert_eq!(too_many_program.to_bytes(), Err(EncodeError::TooMany { field: "program", count: MAX_PROGRAM_ROWS_PER_FRAME + 1, max: MAX_PROGRAM_ROWS_PER_FRAME }));
    let mut program_bytes = unhex(&fixture("program-snapshot-combined").hex);
    program_bytes[FEED_HEADER_BYTES..FEED_HEADER_BYTES + 2].copy_from_slice(&((MAX_PROGRAM_ROWS_PER_FRAME + 1) as u16).to_le_bytes());
    assert_eq!(FeedFrame::decode(&program_bytes), Err(DecodeError::TooMany { field: "program", count: MAX_PROGRAM_ROWS_PER_FRAME + 1, max: MAX_PROGRAM_ROWS_PER_FRAME }));
    let mut program_bad_price = unhex(&fixture("program-snapshot-combined").hex);
    program_bad_price[FEED_HEADER_BYTES + 2 + 8] = 2;
    assert_eq!(FeedFrame::decode(&program_bad_price), Err(DecodeError::UnknownTag { field: "price", value: 2 }));

    let broker_row = BrokerRow { code: "001".to_owned(), name: "미래에셋".to_owned(), cumulative_qty: 1, change_qty: -1 };
    let brokers_frame = |state: BrokersState| FeedFrame { kind: FrameKind::Snapshot, venue: FeedVenue::Combined, symbol: SymbolId(1), sequence: Sequence(1), body: FeedBody::Brokers(state) };
    assert_eq!(
        brokers_frame(BrokersState { at_ms: 1, sells: vec![broker_row.clone(); MAX_BROKER_ROWS + 1], buys: vec![], foreign_net: None, foreign_change: None }).to_bytes(),
        Err(EncodeError::TooMany { field: "sells", count: MAX_BROKER_ROWS + 1, max: MAX_BROKER_ROWS }),
    );
    assert_eq!(
        brokers_frame(BrokersState { at_ms: 1, sells: vec![], buys: vec![broker_row.clone(); MAX_BROKER_ROWS + 1], foreign_net: None, foreign_change: None }).to_bytes(),
        Err(EncodeError::TooMany { field: "buys", count: MAX_BROKER_ROWS + 1, max: MAX_BROKER_ROWS }),
    );
    assert_eq!(
        brokers_frame(BrokersState { at_ms: 1, sells: vec![BrokerRow { code: "123456789".to_owned(), ..broker_row.clone() }], buys: vec![], foreign_net: None, foreign_change: None }).to_bytes(),
        Err(EncodeError::TooMany { field: "brokerCode", count: 9, max: MAX_BROKER_CODE_BYTES }),
    );
    assert_eq!(
        brokers_frame(BrokersState { at_ms: 1, sells: vec![BrokerRow { code: "한글".to_owned(), ..broker_row.clone() }], buys: vec![], foreign_net: None, foreign_change: None }).to_bytes(),
        Err(EncodeError::BadText { field: "brokerCode" }),
    );
    assert_eq!(
        brokers_frame(BrokersState { at_ms: 1, sells: vec![BrokerRow { name: "a".repeat(MAX_BROKER_NAME_BYTES + 1), ..broker_row }], buys: vec![], foreign_net: None, foreign_change: None }).to_bytes(),
        Err(EncodeError::TooMany { field: "brokerName", count: MAX_BROKER_NAME_BYTES + 1, max: MAX_BROKER_NAME_BYTES }),
    );

    let brokers_ok = unhex(&fixture("brokers-snapshot-combined").hex);
    let mut bad_sells = brokers_ok.clone();
    bad_sells[FEED_HEADER_BYTES + 8] = (MAX_BROKER_ROWS + 1) as u8;
    assert_eq!(FeedFrame::decode(&bad_sells), Err(DecodeError::TooMany { field: "sells", count: MAX_BROKER_ROWS + 1, max: MAX_BROKER_ROWS }));
    let mut bad_buys = brokers_ok.clone();
    bad_buys[FEED_HEADER_BYTES + 9] = (MAX_BROKER_ROWS + 1) as u8;
    assert_eq!(FeedFrame::decode(&bad_buys), Err(DecodeError::TooMany { field: "buys", count: MAX_BROKER_ROWS + 1, max: MAX_BROKER_ROWS }));
    let mut bad_code_len = brokers_ok.clone();
    bad_code_len[FEED_HEADER_BYTES + 10] = (MAX_BROKER_CODE_BYTES + 1) as u8;
    assert_eq!(FeedFrame::decode(&bad_code_len), Err(DecodeError::TooMany { field: "brokerCode", count: MAX_BROKER_CODE_BYTES + 1, max: MAX_BROKER_CODE_BYTES }));
    let mut bad_code_ascii = brokers_ok.clone();
    bad_code_ascii[FEED_HEADER_BYTES + 11] = 0x80;
    assert_eq!(FeedFrame::decode(&bad_code_ascii), Err(DecodeError::BadText { field: "brokerCode" }));
    let mut bad_name_len = brokers_ok.clone();
    bad_name_len[FEED_HEADER_BYTES + 14] = (MAX_BROKER_NAME_BYTES + 1) as u8;
    assert_eq!(FeedFrame::decode(&bad_name_len), Err(DecodeError::TooMany { field: "brokerName", count: MAX_BROKER_NAME_BYTES + 1, max: MAX_BROKER_NAME_BYTES }));
    let mut bad_name_utf8 = brokers_ok.clone();
    bad_name_utf8[FEED_HEADER_BYTES + 15] = 0xff;
    bad_name_utf8[FEED_HEADER_BYTES + 16] = 0xfe;
    assert_eq!(FeedFrame::decode(&bad_name_utf8), Err(DecodeError::BadText { field: "brokerName" }));
    let mut bad_foreign = brokers_ok.clone();
    let foreign_offset = bad_foreign.len() - 18;
    bad_foreign[foreign_offset] = 2;
    assert_eq!(FeedFrame::decode(&bad_foreign), Err(DecodeError::UnknownTag { field: "foreignNet", value: 2 }));
    let mut bad_foreign_change = brokers_ok;
    let foreign_change_offset = bad_foreign_change.len() - 9;
    bad_foreign_change[foreign_change_offset] = 2;
    assert_eq!(FeedFrame::decode(&bad_foreign_change), Err(DecodeError::UnknownTag { field: "foreignChange", value: 2 }));

    let vi_row = ViRow { code: "005930".to_owned(), market: ViMarket::Krx, active: true, direction: Some(ViDirection::Up), trigger_price: Some(78_500), base: Some(71_000), triggered_at_ms: Some(1), released_at_ms: None };
    let vi_frame = |rows: Vec<ViRow>| FeedFrame { kind: FrameKind::Snapshot, venue: FeedVenue::Combined, symbol: SymbolId(999), sequence: Sequence(1), body: FeedBody::Vi(ViFrame { reset: true, rows }) };
    assert_eq!(vi_frame(vec![vi_row.clone(); MAX_VI_ROWS_PER_FRAME + 1]).to_bytes(), Err(EncodeError::TooMany { field: "vi", count: MAX_VI_ROWS_PER_FRAME + 1, max: MAX_VI_ROWS_PER_FRAME }));
    for bad_code in ["00593", "0059301", "한글"] {
        assert_eq!(vi_frame(vec![ViRow { code: bad_code.to_owned(), ..vi_row.clone() }]).to_bytes(), Err(EncodeError::BadText { field: "viCode" }), "{bad_code}");
    }

    let vi_ok = unhex(&fixture("vi-delta-combined").hex);
    let mut bad_reset = vi_ok.clone();
    bad_reset[FEED_HEADER_BYTES] = 2;
    assert_eq!(FeedFrame::decode(&bad_reset), Err(DecodeError::UnknownTag { field: "reset", value: 2 }));
    let mut bad_vi_count = vi_ok.clone();
    bad_vi_count[FEED_HEADER_BYTES + 1..FEED_HEADER_BYTES + 3].copy_from_slice(&((MAX_VI_ROWS_PER_FRAME + 1) as u16).to_le_bytes());
    assert_eq!(FeedFrame::decode(&bad_vi_count), Err(DecodeError::TooMany { field: "vi", count: MAX_VI_ROWS_PER_FRAME + 1, max: MAX_VI_ROWS_PER_FRAME }));
    let mut bad_vi_code = vi_ok.clone();
    bad_vi_code[FEED_HEADER_BYTES + 3] = 0xff;
    assert_eq!(FeedFrame::decode(&bad_vi_code), Err(DecodeError::BadText { field: "viCode" }));
    for value in [0, 3] {
        let mut bad_market = vi_ok.clone();
        bad_market[FEED_HEADER_BYTES + 9] = value;
        assert_eq!(FeedFrame::decode(&bad_market), Err(DecodeError::UnknownTag { field: "viMarket", value }));
    }
    let mut bad_active = vi_ok.clone();
    bad_active[FEED_HEADER_BYTES + 10] = 2;
    assert_eq!(FeedFrame::decode(&bad_active), Err(DecodeError::UnknownTag { field: "active", value: 2 }));
    let mut bad_dir = vi_ok.clone();
    bad_dir[FEED_HEADER_BYTES + 11] = 3;
    assert_eq!(FeedFrame::decode(&bad_dir), Err(DecodeError::UnknownTag { field: "viDirection", value: 3 }));
    let mut bad_flags = vi_ok;
    bad_flags[FEED_HEADER_BYTES + 12] = 0x10;
    assert_eq!(FeedFrame::decode(&bad_flags), Err(DecodeError::UnknownTag { field: "viFlags", value: 0x10 }));

    let whale_row = WhaleRow { id: 1, at: 1_795_000_010, code: "005930".to_owned(), side: WhaleSide::Buy, price: 71_500, quantity: 3_000, amount_won: 214_500_000 };
    let whale_summary = WhaleSummaryRow { code: "005930".to_owned(), buy_count: 1, sell_count: 0, buy_won: 214_500_000, sell_won: 0, max_buy_won: 214_500_000, max_sell_won: 0, last_price: 71_500, last_at: 1_795_000_010, tiers: vec![] };
    let whale_frame = |events: Vec<WhaleRow>, summaries: Vec<WhaleSummaryRow>| FeedFrame {
        kind: FrameKind::Snapshot,
        venue: FeedVenue::Combined,
        symbol: SymbolId(1000),
        sequence: Sequence(1),
        body: FeedBody::Whales(WhaleFrame { reset: true, watched_count: 100, events, summaries }),
    };
    assert_eq!(
        whale_frame(vec![whale_row.clone(); MAX_WHALE_EVENTS_PER_FRAME + 1], vec![]).to_bytes(),
        Err(EncodeError::TooMany { field: "whaleEvents", count: MAX_WHALE_EVENTS_PER_FRAME + 1, max: MAX_WHALE_EVENTS_PER_FRAME }),
    );
    assert_eq!(
        whale_frame(vec![], vec![whale_summary.clone(); MAX_WHALE_SUMMARIES_PER_FRAME + 1]).to_bytes(),
        Err(EncodeError::TooMany { field: "whaleSummaries", count: MAX_WHALE_SUMMARIES_PER_FRAME + 1, max: MAX_WHALE_SUMMARIES_PER_FRAME }),
    );
    for bad_code in ["00593", "0059301", "한글"] {
        assert_eq!(whale_frame(vec![WhaleRow { code: bad_code.to_owned(), ..whale_row.clone() }], vec![]).to_bytes(), Err(EncodeError::BadText { field: "whaleCode" }), "{bad_code}");
        assert_eq!(whale_frame(vec![], vec![WhaleSummaryRow { code: bad_code.to_owned(), ..whale_summary.clone() }]).to_bytes(), Err(EncodeError::BadText { field: "whaleCode" }), "{bad_code}");
    }

    let whale_tier = WhaleTierRow { min_won: 30_000_000, buy_count: 1, sell_count: 0, buy_won: 214_500_000, sell_won: 0, last_at: 1_795_000_010 };
    assert_eq!(
        whale_frame(vec![], vec![WhaleSummaryRow { tiers: vec![whale_tier; MAX_WHALE_TIERS + 1], ..whale_summary }]).to_bytes(),
        Err(EncodeError::TooMany { field: "whaleTiers", count: MAX_WHALE_TIERS + 1, max: MAX_WHALE_TIERS }),
    );

    let whale_ok = unhex(&fixture("whales-delta-combined").hex);
    let mut bad_whale_reset = whale_ok.clone();
    bad_whale_reset[FEED_HEADER_BYTES] = 2;
    assert_eq!(FeedFrame::decode(&bad_whale_reset), Err(DecodeError::UnknownTag { field: "reset", value: 2 }));
    let mut bad_event_count = whale_ok.clone();
    bad_event_count[FEED_HEADER_BYTES + 5..FEED_HEADER_BYTES + 7].copy_from_slice(&((MAX_WHALE_EVENTS_PER_FRAME + 1) as u16).to_le_bytes());
    assert_eq!(FeedFrame::decode(&bad_event_count), Err(DecodeError::TooMany { field: "whaleEvents", count: MAX_WHALE_EVENTS_PER_FRAME + 1, max: MAX_WHALE_EVENTS_PER_FRAME }));
    let mut bad_event_code = whale_ok.clone();
    bad_event_code[FEED_HEADER_BYTES + 7 + 16] = 0xff;
    assert_eq!(FeedFrame::decode(&bad_event_code), Err(DecodeError::BadText { field: "whaleCode" }));
    for value in [0, 3] {
        let mut bad_side = whale_ok.clone();
        bad_side[FEED_HEADER_BYTES + 7 + 22] = value;
        assert_eq!(FeedFrame::decode(&bad_side), Err(DecodeError::UnknownTag { field: "whaleSide", value }));
    }
    let summary_count_offset = FEED_HEADER_BYTES + 7 + WHALE_ROW_BYTES;
    let mut bad_summary_count = whale_ok.clone();
    bad_summary_count[summary_count_offset..summary_count_offset + 2].copy_from_slice(&((MAX_WHALE_SUMMARIES_PER_FRAME + 1) as u16).to_le_bytes());
    assert_eq!(FeedFrame::decode(&bad_summary_count), Err(DecodeError::TooMany { field: "whaleSummaries", count: MAX_WHALE_SUMMARIES_PER_FRAME + 1, max: MAX_WHALE_SUMMARIES_PER_FRAME }));
    let mut bad_tier_count = whale_ok.clone();
    bad_tier_count[summary_count_offset + 2 + 58] = (MAX_WHALE_TIERS + 1) as u8;
    assert_eq!(FeedFrame::decode(&bad_tier_count), Err(DecodeError::TooMany { field: "whaleTiers", count: MAX_WHALE_TIERS + 1, max: MAX_WHALE_TIERS }));
    let mut bad_summary_code = whale_ok;
    bad_summary_code[summary_count_offset + 2] = 0xff;
    assert_eq!(FeedFrame::decode(&bad_summary_code), Err(DecodeError::BadText { field: "whaleCode" }));
}
