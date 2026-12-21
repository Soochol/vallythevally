use contract::DecodeError;
use contract::feed::{
    BOOK_RANGE_FRAME_VERSION, BookLevel, BookRange, BookState, FEED_FRAME_VERSION, FeedBody, FeedFrame, FeedVenue, FrameKind, PrintVenue, Sequence, SymbolId, TradePrint, TradeSide, WHALE_FRAME_VERSION,
};

#[test]
fn whale_frames_use_their_own_version_and_the_previous_layout_decodes_without_tiers() {
    let legacy = "03020a00e80300005b00000000000000005a0a000001000300000000000000d486fd6a0000000030303539333002e8160100d00700000000000080f482080000000001003030353933300100000001000000a002c90c0000000080f4820800000000a002c90c0000000080f4820800000000e8160100d486fd6a00000000";
    let bytes: Vec<u8> = (0..legacy.len()).step_by(2).map(|at| u8::from_str_radix(&legacy[at..at + 2], 16).unwrap()).collect();
    assert_eq!(bytes[0], FEED_FRAME_VERSION);
    let decoded = FeedFrame::decode(&bytes).unwrap();
    let FeedBody::Whales(whales) = &decoded.body else { panic!("whales expected") };
    assert_eq!((whales.summaries[0].buy_won, whales.summaries[0].sell_won), (214_500_000, 142_800_000));
    assert!(whales.summaries[0].tiers.is_empty());
    assert_eq!(decoded.to_bytes().unwrap()[0], WHALE_FRAME_VERSION);

    let mut trades = sample_trade_frame().to_bytes().unwrap();
    assert_eq!(trades[0], FEED_FRAME_VERSION);
    trades[0] = WHALE_FRAME_VERSION;
    assert_eq!(FeedFrame::decode(&trades), Err(DecodeError::UnknownVersion(WHALE_FRAME_VERSION)));
}

#[test]
fn book_range_frames_use_version_five_and_validate_flags_and_channel() {
    let make = |extracted_range| FeedFrame {
        kind: FrameKind::Delta,
        venue: FeedVenue::Krx,
        symbol: SymbolId(9),
        sequence: Sequence(100),
        body: FeedBody::Book(BookState {
            at_ms: 1_764_460_800_000,
            asks: vec![BookLevel { price: 71_600, quantity: 5 }],
            bids: vec![BookLevel { price: 71_500, quantity: 7 }],
            total_ask_quantity: 5,
            total_bid_quantity: 7,
            expected: None,
            extracted_range,
        }),
    };

    let plain = make(None);
    let plain_bytes = plain.to_bytes().unwrap();
    assert_eq!(plain_bytes[0], FEED_FRAME_VERSION);
    let empty_range_bytes = make(Some(BookRange { max_ask: None, min_bid: None })).to_bytes().unwrap();
    assert_eq!(empty_range_bytes, plain_bytes);
    assert_eq!(FeedFrame::decode(&empty_range_bytes).unwrap(), plain);

    for (range, expected_extra) in [
        (BookRange { max_ask: Some(72_500), min_bid: None }, 5usize),
        (BookRange { max_ask: None, min_bid: Some(70_600) }, 5usize),
        (BookRange { max_ask: Some(72_500), min_bid: Some(70_600) }, 9usize),
    ] {
        let frame = make(Some(range));
        let bytes = frame.to_bytes().unwrap();
        assert_eq!(bytes[0], BOOK_RANGE_FRAME_VERSION);
        assert_eq!(bytes.len(), frame.encoded_len());
        assert_eq!(bytes.len(), plain_bytes.len() + expected_extra);
        assert_eq!(FeedFrame::decode(&bytes).unwrap(), frame);
        for cut in 0..bytes.len() {
            assert_eq!(FeedFrame::decode(&bytes[..cut]), Err(DecodeError::Truncated));
        }
    }

    let mut bad_flags = make(Some(BookRange { max_ask: Some(72_500), min_bid: Some(70_600) })).to_bytes().unwrap();
    let flag_offset = plain_bytes.len();
    bad_flags[flag_offset] = 0x04;
    assert_eq!(FeedFrame::decode(&bad_flags), Err(DecodeError::UnknownTag { field: "bookRangeFlags", value: 0x04 }));

    let mut zero_flags = plain_bytes.clone();
    zero_flags[0] = BOOK_RANGE_FRAME_VERSION;
    zero_flags.push(0);
    assert_eq!(FeedFrame::decode(&zero_flags).unwrap(), plain);

    let mut trades = sample_trade_frame().to_bytes().unwrap();
    trades[0] = BOOK_RANGE_FRAME_VERSION;
    assert_eq!(FeedFrame::decode(&trades), Err(DecodeError::UnknownVersion(BOOK_RANGE_FRAME_VERSION)));
}

fn sample_trade_frame() -> FeedFrame {
    FeedFrame {
        kind: FrameKind::Delta,
        venue: FeedVenue::Combined,
        symbol: SymbolId(42),
        sequence: Sequence(7),
        body: FeedBody::Trades(vec![TradePrint {
            at_ms: 1_764_460_800_123,
            price: 71_500,
            quantity: 120,
            side: TradeSide::Buy,
            venue: PrintVenue::Krx,
            strength_centi: Some(11_250),
            same_time_ratio_centi: None,
        }]),
    }
}
