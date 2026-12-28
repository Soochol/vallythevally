use contract::device::{DeviceKeyBinding, DeviceKeyFingerprint, DevicePublicKey, DeviceSignature, SignatureAgeError, check_signed_at};
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken, EnvelopeError, EnvelopeNonce, KeyBundle, KeyBundleError, RecipientKeyId, SealPurpose, SealedEnvelope, TokenProof, VaultReturnKey, ENVELOPE_MAX_LIFETIME_SECS};
use contract::feed::*;
use contract::gateway::*;
use contract::ingest::{DemandKey, MarketData};
use contract::secret::SecretText;
use contract::ticket::*;
use contract::{Broker, DecodeError, EncodeError, SymbolCode};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

fn symbol(code: &str) -> SymbolCode {
    SymbolCode::parse(code).unwrap()
}

fn frames() -> Vec<FeedFrame> {
    vec![
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Krx,
            symbol: SymbolId(7),
            sequence: Sequence(u64::MAX - 1),
            body: FeedBody::Trades(vec![
                TradePrint { at_ms: 1_764_460_800_123, price: 71_500, quantity: 12, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: Some(11_234), same_time_ratio_centi: Some(9_395) },
                TradePrint { at_ms: 1_764_460_800_124, price: 71_400, quantity: u32::MAX, side: TradeSide::Sell, venue: PrintVenue::Nxt, strength_centi: Some(u32::MAX), same_time_ratio_centi: None },
                TradePrint { at_ms: -1, price: 0, quantity: 0, side: TradeSide::Unknown, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: Some(0) },
            ]),
        },
        FeedFrame { kind: FrameKind::Snapshot, venue: FeedVenue::Combined, symbol: SymbolId(0), sequence: Sequence(0), body: FeedBody::Trades(vec![]) },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Nxt,
            symbol: SymbolId(u32::MAX),
            sequence: Sequence(42),
            body: FeedBody::Book(BookState {
                at_ms: 1_764_460_800_000,
                asks: (0..10).map(|i| BookLevel { price: 71_600 + i * 100, quantity: u64::from(i) * 1000 }).collect(),
                bids: vec![BookLevel { price: 71_500, quantity: u64::MAX }],
                total_ask_quantity: 123_456,
                total_bid_quantity: 654_321,
                expected: Some(ExpectedFill { price: 71_550, quantity: 9_876 }),
                extracted_range: None,
            }),
        },
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Krx,
            symbol: SymbolId(3),
            sequence: Sequence(9),
            body: FeedBody::Quote(QuoteState {
                at_ms: 1_764_460_800_000,
                price: 71_500,
                previous_close: 70_000,
                open: 70_100,
                high: 72_000,
                low: 69_900,
                volume: 12_345_678,
                traded_won: 880_000_000_000,
            }),
        },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Combined,
            symbol: SymbolId(5),
            sequence: Sequence(11),
            body: FeedBody::Bars(MinuteBars {
                covered_from_ms: 1_764_460_830_000,
                bars: (0..MAX_MINUTE_BARS as i64).map(|i| MinuteBar { start_ms: 1_764_460_800_000 + i * MINUTE_MS, open: 71_000, high: 72_000, low: 70_000, close: 71_500, volume: u64::MAX - i as u64 }).collect(),
            }),
        },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Combined,
            symbol: SymbolId(101),
            sequence: Sequence(12),
            body: FeedBody::Index(IndexState { at_ms: 1_764_460_800_000, level_centi: 254_321, change_centi: Some(-1_234), cumulative_volume: 456_789_012 }),
        },
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Combined,
            symbol: SymbolId(7),
            sequence: Sequence(13),
            body: FeedBody::Program(vec![
                ProgramRow { at_ms: 1_764_460_800_000, price: Some(71_500), sell_qty: 100, sell_amount_mw: 7, buy_qty: 200, buy_amount_mw: 14, net_qty: 100, net_qty_change: -50, net_amount_mw: 7, net_amount_change_mw: -3 },
                ProgramRow { at_ms: 1_764_460_801_000, price: None, sell_qty: 0, sell_amount_mw: 0, buy_qty: 0, buy_amount_mw: 0, net_qty: -1, net_qty_change: -2, net_amount_mw: -3, net_amount_change_mw: -4 },
            ]),
        },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Combined,
            symbol: SymbolId(7),
            sequence: Sequence(14),
            body: FeedBody::Brokers(BrokersState {
                at_ms: 1_764_460_800_000,
                sells: vec![BrokerRow { code: "001".to_owned(), name: "미래에셋".to_owned(), cumulative_qty: 120_000, change_qty: -4_500 }],
                buys: vec![BrokerRow { code: "044".to_owned(), name: "JP모간".to_owned(), cumulative_qty: 230_000, change_qty: 8_200 }],
                foreign_net: Some(-50_000),
                foreign_change: Some(1_000),
            }),
        },
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Combined,
            symbol: SymbolId(7),
            sequence: Sequence(15),
            body: FeedBody::AfterHours(AfterHoursState { at_ms: 1_764_460_800_000, total_ask: 12_345, total_bid: 67_890 }),
        },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Combined,
            symbol: SymbolId(999),
            sequence: Sequence(16),
            body: FeedBody::Vi(ViFrame {
                reset: true,
                rows: vec![
                    ViRow { code: "005930".to_owned(), market: ViMarket::Krx, active: true, direction: Some(ViDirection::Up), trigger_price: Some(78_500), base: Some(71_000), triggered_at_ms: Some(1_764_460_800_000), released_at_ms: None },
                    ViRow { code: "000660".to_owned(), market: ViMarket::Nxt, active: false, direction: None, trigger_price: None, base: None, triggered_at_ms: None, released_at_ms: Some(1_764_460_920_000) },
                ],
            }),
        },
        FeedFrame {
            kind: FrameKind::Snapshot,
            venue: FeedVenue::Combined,
            symbol: SymbolId(1000),
            sequence: Sequence(17),
            body: FeedBody::Whales(WhaleFrame {
                reset: true,
                watched_count: 2_650,
                events: vec![
                    WhaleRow { id: 1, at: 1_795_000_010, code: "005930".to_owned(), side: WhaleSide::Buy, price: 71_500, quantity: 3_000, amount_won: 214_500_000 },
                    WhaleRow { id: 2, at: 1_795_000_011, code: "000660".to_owned(), side: WhaleSide::Sell, price: 180_000, quantity: 1_000, amount_won: 180_000_000 },
                ],
                summaries: vec![
                    WhaleSummaryRow { code: "005930".to_owned(), buy_count: 1, sell_count: 0, buy_won: 214_500_000, sell_won: 0, max_buy_won: 214_500_000, max_sell_won: 0, last_price: 71_500, last_at: 1_795_000_010, tiers: vec![
                        WhaleTierRow { min_won: 30_000_000, buy_count: 1, sell_count: 0, buy_won: 214_500_000, sell_won: 0, last_at: 1_795_000_010 },
                        WhaleTierRow { min_won: 50_000_000, buy_count: 1, sell_count: 0, buy_won: 214_500_000, sell_won: 0, last_at: 1_795_000_010 },
                    ] },
                    WhaleSummaryRow { code: "000660".to_owned(), buy_count: 0, sell_count: 1, buy_won: 0, sell_won: 180_000_000, max_buy_won: 0, max_sell_won: 180_000_000, last_price: 180_000, last_at: 1_795_000_011, tiers: vec![] },
                ],
            }),
        },
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Krx,
            symbol: SymbolId(8),
            sequence: Sequence(43),
            body: FeedBody::Book(BookState {
                at_ms: 1_764_460_800_500,
                asks: vec![BookLevel { price: 71_600, quantity: 10 }],
                bids: vec![BookLevel { price: 71_500, quantity: 20 }],
                total_ask_quantity: 10,
                total_bid_quantity: 20,
                expected: None,
                extracted_range: Some(BookRange { max_ask: Some(72_500), min_bid: Some(70_600) }),
            }),
        },
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Combined,
            symbol: SymbolId(7),
            sequence: Sequence(44),
            body: FeedBody::Expected(ExpectedState { at_ms: 1_764_460_800_000, price: 71_500, previous_close: 71_000 }),
        },
    ]
}

#[test]
fn feed_frames_round_trip_and_report_their_exact_length() {
    for frame in frames() {
        let bytes = frame.to_bytes().unwrap();
        assert_eq!(bytes.len(), frame.encoded_len());
        assert_eq!(FeedFrame::decode(&bytes).unwrap(), frame);
        let header = FeedHeader::decode(&bytes).unwrap();
        assert_eq!((header.kind, header.key, header.sequence), (frame.kind, frame.key(), frame.sequence));
    }
}

#[test]
fn feed_frame_layout_is_little_endian_with_a_sixteen_byte_header() {
    let frame = FeedFrame { kind: FrameKind::Delta, venue: FeedVenue::Krx, symbol: SymbolId(0x0102_0304), sequence: Sequence(5), body: FeedBody::Trades(vec![]) };
    assert_eq!(frame.to_bytes().unwrap(), vec![3, 2, 1, 1, 4, 3, 2, 1, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
}

#[test]
fn legacy_v2_trade_frames_decode_without_strength() {
    let mut v2 = vec![2, 2, 1, 0, 7, 0, 0, 0, 42, 0, 0, 0, 0, 0, 0, 0, 1, 0];
    v2.extend_from_slice(&1_795_000_000_123_i64.to_le_bytes());
    v2.extend_from_slice(&70_100_u32.to_le_bytes());
    v2.extend_from_slice(&3_u32.to_le_bytes());
    v2.push(TradeSide::Buy.wire());
    v2.push(PrintVenue::Krx.wire());
    let decoded = FeedFrame::decode(&v2).unwrap();
    assert_eq!(
        decoded,
        FeedFrame {
            kind: FrameKind::Delta,
            venue: FeedVenue::Combined,
            symbol: SymbolId(7),
            sequence: Sequence(42),
            body: FeedBody::Trades(vec![TradePrint {
                at_ms: 1_795_000_000_123,
                price: 70_100,
                quantity: 3,
                side: TradeSide::Buy,
                venue: PrintVenue::Krx,
                strength_centi: None,
                same_time_ratio_centi: None,
            }]),
        },
    );
    assert_eq!(FeedFrame::decode(&v2[..v2.len() - 1]), Err(DecodeError::Truncated));

    let mut v2_book = frames()[2].to_bytes().unwrap();
    v2_book[0] = 2;
    assert_eq!(FeedFrame::decode(&v2_book).unwrap(), frames()[2]);

    let mut zero_flags = frames()[0].to_bytes().unwrap();
    let base = FEED_HEADER_BYTES + 2 + 18;
    zero_flags[base] = 0;
    zero_flags[base + 1..base + 5].copy_from_slice(&99_999_u32.to_le_bytes());
    zero_flags[base + 5..base + 9].copy_from_slice(&88_888_u32.to_le_bytes());
    let zero_decoded = FeedFrame::decode(&zero_flags).unwrap();
    let FeedBody::Trades(prints) = zero_decoded.body else { panic!("trades expected") };
    assert_eq!((prints[0].strength_centi, prints[0].same_time_ratio_centi), (None, None));
}

#[test]
fn every_truncated_feed_frame_is_rejected() {
    for frame in frames() {
        let bytes = frame.to_bytes().unwrap();
        for cut in 0..bytes.len() {
            assert_eq!(FeedFrame::decode(&bytes[..cut]), Err(DecodeError::Truncated), "{cut}바이트에서 잘린 프레임");
        }
        let mut longer = bytes.clone();
        longer.push(0);
        assert_eq!(FeedFrame::decode(&longer), Err(DecodeError::TrailingBytes));
    }
}

#[test]
fn unknown_feed_tags_are_rejected() {
    let bytes = frames()[0].to_bytes().unwrap();
    let cases = [
        (0, 9, DecodeError::UnknownVersion(9)),
        (1, 7, DecodeError::UnknownTag { field: "kind", value: 7 }),
        (2, 12, DecodeError::UnknownTag { field: "channel", value: 12 }),
        (3, 9, DecodeError::UnknownTag { field: "venue", value: 9 }),
        (FEED_HEADER_BYTES + 2 + 16, 9, DecodeError::UnknownTag { field: "side", value: 9 }),
        (FEED_HEADER_BYTES + 2 + 18, 4, DecodeError::UnknownTag { field: "tradeFlags", value: 4 }),
    ];
    for (offset, value, expected) in cases {
        let mut broken = bytes.clone();
        broken[offset] = value;
        assert_eq!(FeedFrame::decode(&broken), Err(expected));
    }
}

#[test]
fn feed_limits_hold_on_both_sides() {
    let too_deep = FeedFrame {
        kind: FrameKind::Snapshot,
        venue: FeedVenue::Krx,
        symbol: SymbolId(1),
        sequence: Sequence(1),
        body: FeedBody::Book(BookState { at_ms: 0, asks: vec![BookLevel { price: 1, quantity: 1 }; 11], bids: vec![], total_ask_quantity: 0, total_bid_quantity: 0, expected: None, extracted_range: None }),
    };
    assert_eq!(too_deep.to_bytes(), Err(EncodeError::TooMany { field: "asks", count: 11, max: MAX_BOOK_LEVELS }));
    let mut bytes = frames()[2].to_bytes().unwrap();
    bytes[FEED_HEADER_BYTES + 24] = 11;
    assert_eq!(FeedFrame::decode(&bytes), Err(DecodeError::TooMany { field: "asks", count: 11, max: MAX_BOOK_LEVELS }));
    let too_many = FeedFrame { body: FeedBody::Trades(vec![TradePrint { at_ms: 0, price: 1, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None }; MAX_TRADES_PER_FRAME + 1]), ..frames()[0].clone() };
    assert!(matches!(too_many.to_bytes(), Err(EncodeError::TooMany { field: "trades", .. })));
    let FeedBody::Bars(bars) = frames()[4].body.clone() else { panic!() };
    let too_many_bars = FeedFrame { body: FeedBody::Bars(MinuteBars { bars: [bars.bars.clone(), vec![bars.bars[0]]].concat(), ..bars }), ..frames()[4].clone() };
    assert!(matches!(too_many_bars.to_bytes(), Err(EncodeError::TooMany { field: "bars", .. })));
    let mut bytes = frames()[4].to_bytes().unwrap();
    bytes[FEED_HEADER_BYTES + 8] = MAX_MINUTE_BARS as u8 + 1;
    assert_eq!(FeedFrame::decode(&bytes), Err(DecodeError::TooMany { field: "bars", count: MAX_MINUTE_BARS + 1, max: MAX_MINUTE_BARS }));
    let mut bytes = frames()[2].to_bytes().unwrap();
    let flag = bytes.len() - 13;
    bytes[flag] = 2;
    assert_eq!(FeedFrame::decode(&bytes), Err(DecodeError::UnknownTag { field: "expected", value: 2 }));
    let mut bytes = frames()[0].to_bytes().unwrap();
    bytes[FEED_HEADER_BYTES + 2 + 17] = 3;
    assert_eq!(FeedFrame::decode(&bytes), Err(DecodeError::UnknownTag { field: "printVenue", value: 3 }));
}

#[test]
fn feed_control_messages_round_trip_as_json() {
    let messages = [
        FeedClientMessage::Subscribe { channel: FeedChannel::Book, venue: FeedVenue::Krx, symbol: symbol("005930"), resume_after: Some(Sequence(41)), resume_epoch: Some(3) },
        FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: symbol("IDX:001"), resume_after: None, resume_epoch: None },
        FeedClientMessage::Unsubscribe { channel: FeedChannel::Quote, venue: FeedVenue::Nxt, symbol: symbol("0000J0") },
    ];
    for message in messages {
        let text = serde_json::to_string(&message).unwrap();
        assert_eq!(serde_json::from_str::<FeedClientMessage>(&text).unwrap(), message);
    }
    let subscribe = r#"{"type":"subscribe","channel":"book","venue":"krx","symbol":"005930","resumeAfter":41,"resumeEpoch":3}"#;
    assert_eq!(serde_json::to_string(&serde_json::from_str::<FeedClientMessage>(subscribe).unwrap()).unwrap(), subscribe);
    let server = FeedServerMessage::Subscribed { channel: FeedChannel::Book, venue: FeedVenue::Krx, symbol: symbol("005930"), symbol_id: SymbolId(7), epoch: 3 };
    assert_eq!(serde_json::to_string(&server).unwrap(), r#"{"type":"subscribed","channel":"book","venue":"krx","symbol":"005930","symbolId":7,"epoch":3}"#);
    let rejected = FeedServerMessage::Rejected { channel: FeedChannel::Program, venue: FeedVenue::Nxt, symbol: symbol("005930"), reason: FeedRejectReason::UnsupportedStream };
    let rejected_text = serde_json::to_string(&rejected).unwrap();
    assert_eq!(rejected_text, r#"{"type":"rejected","channel":"program","venue":"nxt","symbol":"005930","reason":"unsupported_stream"}"#);
    assert_eq!(serde_json::from_str::<FeedServerMessage>(&rejected_text).unwrap(), rejected);
    let not_collected = FeedServerMessage::Rejected { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: symbol("005930"), reason: FeedRejectReason::NotCollected };
    let not_collected_text = serde_json::to_string(&not_collected).unwrap();
    assert_eq!(not_collected_text, r#"{"type":"rejected","channel":"trades","venue":"combined","symbol":"005930","reason":"not_collected"}"#);
    assert_eq!(serde_json::from_str::<FeedServerMessage>(&not_collected_text).unwrap(), not_collected);
    let closing = FeedServerMessage::Closing { reason: FeedCloseReason::ConnectionLimit };
    let closing_text = serde_json::to_string(&closing).unwrap();
    assert_eq!(closing_text, r#"{"type":"closing","reason":"connection_limit"}"#);
    assert_eq!(serde_json::from_str::<FeedServerMessage>(&closing_text).unwrap(), closing);
    assert!(serde_json::from_str::<FeedClientMessage>(r#"{"type":"subscribe","channel":"book","venue":"krx","symbol":"005930;"}"#).is_err());
}

#[test]
fn market_data_keys_bind_the_new_channels_to_combined_and_vi_all() {
    let cases = [
        (MarketData::Index { symbol: symbol("IDX:001"), state: IndexState { at_ms: 1, level_centi: 250_000, change_centi: None, cumulative_volume: 10 } }, DemandKey { symbol: symbol("IDX:001"), channel: FeedChannel::Index, venue: FeedVenue::Combined }),
        (MarketData::Program { symbol: symbol("005930"), rows: vec![] }, DemandKey { symbol: symbol("005930"), channel: FeedChannel::Program, venue: FeedVenue::Combined }),
        (MarketData::Brokers { symbol: symbol("005930"), state: BrokersState { at_ms: 1, sells: vec![], buys: vec![], foreign_net: None, foreign_change: None } }, DemandKey { symbol: symbol("005930"), channel: FeedChannel::Brokers, venue: FeedVenue::Combined }),
        (MarketData::AfterHours { symbol: symbol("005930"), state: AfterHoursState { at_ms: 1, total_ask: 1, total_bid: 2 } }, DemandKey { symbol: symbol("005930"), channel: FeedChannel::AfterHours, venue: FeedVenue::Combined }),
        (MarketData::Vi { reset: true, rows: vec![] }, DemandKey::vi()),
        (MarketData::Expected { symbol: symbol("005930"), state: ExpectedState { at_ms: 1, price: 71_500, previous_close: 71_000 } }, DemandKey { symbol: symbol("005930"), channel: FeedChannel::Expected, venue: FeedVenue::Combined }),
        (MarketData::Whales { reset: true, watched_count: 0, events: vec![], summaries: vec![] }, DemandKey::whales()),
    ];
    for (data, expected) in cases {
        assert_eq!(data.key(), expected);
    }
    assert_eq!(DemandKey::vi(), DemandKey { symbol: symbol(VI_STREAM_SYMBOL), channel: FeedChannel::Vi, venue: FeedVenue::Combined });
    assert_eq!(DemandKey::whales(), DemandKey { symbol: symbol(WHALE_STREAM_SYMBOL), channel: FeedChannel::Whales, venue: FeedVenue::Combined });
}

#[test]
fn supported_stream_rules_validate_channels_venues_and_shapes() {
    for channel in [FeedChannel::Trades, FeedChannel::Book, FeedChannel::Quote, FeedChannel::Bars] {
        for venue in FeedVenue::ALL {
            assert!(is_supported_stream(channel, venue, &symbol("005930")));
            assert!(!is_supported_stream(channel, venue, &symbol("IDX:001")));
            assert!(!is_supported_stream(channel, venue, &symbol(VI_STREAM_SYMBOL)));
            assert!(!is_supported_stream(channel, venue, &symbol(WHALE_STREAM_SYMBOL)));
        }
    }
    for channel in [FeedChannel::Program, FeedChannel::Brokers, FeedChannel::AfterHours, FeedChannel::Expected] {
        assert!(is_supported_stream(channel, FeedVenue::Combined, &symbol("005930")));
        assert!(!is_supported_stream(channel, FeedVenue::Krx, &symbol("005930")));
        assert!(!is_supported_stream(channel, FeedVenue::Nxt, &symbol("005930")));
        assert!(!is_supported_stream(channel, FeedVenue::Combined, &symbol("IDX:001")));
        assert!(!is_supported_stream(channel, FeedVenue::Combined, &symbol(VI_STREAM_SYMBOL)));
        assert!(!is_supported_stream(channel, FeedVenue::Combined, &symbol(WHALE_STREAM_SYMBOL)));
    }
    assert!(is_supported_stream(FeedChannel::Index, FeedVenue::Combined, &symbol("IDX:001")));
    assert!(!is_supported_stream(FeedChannel::Index, FeedVenue::Krx, &symbol("IDX:001")));
    assert!(!is_supported_stream(FeedChannel::Index, FeedVenue::Combined, &symbol(WHALE_STREAM_SYMBOL)));
    assert!(is_supported_stream(FeedChannel::Vi, FeedVenue::Combined, &symbol(VI_STREAM_SYMBOL)));
    assert!(!is_supported_stream(FeedChannel::Vi, FeedVenue::Krx, &symbol(VI_STREAM_SYMBOL)));
    assert!(!is_supported_stream(FeedChannel::Vi, FeedVenue::Combined, &symbol(WHALE_STREAM_SYMBOL)));
    assert!(is_supported_stream(FeedChannel::Whales, FeedVenue::Combined, &symbol(WHALE_STREAM_SYMBOL)));
    assert!(!is_supported_stream(FeedChannel::Whales, FeedVenue::Krx, &symbol(WHALE_STREAM_SYMBOL)));
    assert!(!is_supported_stream(FeedChannel::Whales, FeedVenue::Nxt, &symbol(WHALE_STREAM_SYMBOL)));
    assert!(!is_supported_stream(FeedChannel::Whales, FeedVenue::Combined, &symbol("005930")));
    assert!(!is_supported_stream(FeedChannel::Whales, FeedVenue::Combined, &symbol(VI_STREAM_SYMBOL)));
}

#[test]
fn broker_name_preserves_leading_utf8_bom() {
    let frame = FeedFrame {
        kind: FrameKind::Snapshot,
        venue: FeedVenue::Combined,
        symbol: SymbolId(1),
        sequence: Sequence(1),
        body: FeedBody::Brokers(BrokersState {
            at_ms: 1_764_460_800_000,
            sells: vec![BrokerRow { code: "001".into(), name: "\u{FEFF}키움증권".into(), cumulative_qty: 10, change_qty: 1 }],
            buys: Vec::new(),
            foreign_net: None,
            foreign_change: None,
        }),
    };
    let encoded = frame.to_bytes().unwrap();
    assert_eq!(FeedFrame::decode(&encoded).unwrap(), frame);
}

fn account(byte: u8) -> AccountId {
    AccountId::from_bytes([byte; 16])
}

fn device(byte: u8) -> DeviceKeyFingerprint {
    DeviceKeyFingerprint::from_bytes([byte; 32])
}

fn signer(byte: u8) -> TicketSigner {
    TicketSigner::from_seed(&[byte; 32]).unwrap()
}

const NOW: i64 = 1_764_460_800;

fn rt_claims() -> TicketClaims {
    TicketClaims::new(Audience::Rt, holder(1, 2), TicketId::from_bytes([9; 16]), NOW).unwrap()
}

#[test]
fn tickets_round_trip_through_signature_and_text() {
    let claims = rt_claims();
    assert_eq!(TicketClaims::from_bytes(&claims.to_bytes()).unwrap(), claims);
    assert_eq!(claims.expires_at() - claims.issued_at(), TICKET_LIFETIME_SECS);
    let text = signer(1).sign(&claims);
    assert!(text.len() <= TICKET_TEXT_MAX_BYTES);
    let verified = signer(1).public_key().verify(&text, TicketTarget::Rt, NOW + 59).unwrap();
    assert_eq!(verified, claims);
    assert_eq!(verified.holder(), holder(1, 2));
}

#[test]
fn tickets_reject_expiry_audience_forgery_and_tampering() {
    let claims = rt_claims();
    let text = signer(1).sign(&claims);
    let key = signer(1).public_key();
    assert_eq!(key.verify(&text, TicketTarget::Rt, NOW + 60), Err(TicketError::Expired));
    assert_eq!(key.verify(&text, TicketTarget::Rt, NOW - 6), Err(TicketError::NotYetValid));
    assert_eq!(key.verify(&text, TicketTarget::Rt, i64::MIN), Err(TicketError::NotYetValid));
    assert_eq!(key.verify(&text, TicketTarget::Rt, i64::MAX), Err(TicketError::Expired));
    assert_eq!(signer(2).public_key().verify(&text, TicketTarget::Rt, NOW), Err(TicketError::BadSignature));
    let (claims_text, signature_text) = text.split_once('.').unwrap();
    let mut bytes = claims.to_bytes();
    bytes[5] ^= 1;
    let tampered = format!("{}.{signature_text}", base64url(&bytes));
    assert_eq!(key.verify(&tampered, TicketTarget::Rt, NOW), Err(TicketError::BadSignature));
    assert!(matches!(key.verify(claims_text, TicketTarget::Rt, NOW), Err(TicketError::Malformed(_))));
    assert!(matches!(key.verify(&"a".repeat(TICKET_TEXT_MAX_BYTES + 1), TicketTarget::Rt, NOW), Err(TicketError::Malformed(_))));
}

#[test]
fn ticket_shape_rejects_legacy_gateway_tags_and_excess_lifetime() {
    let id = TicketId::from_bytes([0; 16]);
    let rt = TicketClaims::new(Audience::Rt, holder(1, 1), id, NOW).unwrap();
    let mut legacy_gw = rt.to_bytes();
    legacy_gw[1] = 2;
    assert_eq!(TicketClaims::from_bytes(&legacy_gw), Err(TicketError::Malformed(DecodeError::UnknownTag { field: "audience", value: 2 })));
    let mut with_cell = rt.to_bytes();
    with_cell[2] = 1;
    assert_eq!(TicketClaims::from_bytes(&with_cell), Err(TicketError::Malformed(DecodeError::UnknownTag { field: "cell", value: 1 })));
    assert_eq!(TicketClaims::from_bytes(&rt.to_bytes()).unwrap(), rt);
    let mut long_lived = rt.to_bytes();
    long_lived[TICKET_CLAIMS_BYTES - 8..].copy_from_slice(&(NOW + 61).to_le_bytes());
    assert_eq!(TicketClaims::from_bytes(&long_lived), Err(TicketError::LifetimeTooLong));
    long_lived[TICKET_CLAIMS_BYTES - 16..TICKET_CLAIMS_BYTES - 8].copy_from_slice(&i64::MIN.to_le_bytes());
    long_lived[TICKET_CLAIMS_BYTES - 8..].copy_from_slice(&i64::MAX.to_le_bytes());
    assert_eq!(TicketClaims::from_bytes(&long_lived), Err(TicketError::LifetimeTooLong));
    assert_eq!(TicketClaims::new(Audience::Rt, holder(1, 1), id, i64::MAX), Err(TicketError::LifetimeTooLong));
}

fn holder(account_byte: u8, device_byte: u8) -> TicketHolder {
    TicketHolder::Account { account: account(account_byte), device_key: device(device_byte) }
}

fn visitor_claims() -> TicketClaims {
    TicketClaims::new(Audience::Rt, TicketHolder::Visitor(VisitorAddress::from_bytes([4; 16])), TicketId::from_bytes([9; 16]), NOW).unwrap()
}

#[test]
fn an_account_ticket_keeps_the_bytes_that_running_hubs_already_read() {
    let claims = TicketClaims::new(Audience::Rt, holder(1, 2), TicketId::from_bytes([9; 16]), 1_764_460_800).unwrap();
    let hex: String = claims.to_bytes().iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(hex, "01010000000101010101010101010101010101010102020202020202020202020202020202020202020202020202020202020202020909090909090909090909090909090900892b69000000003c892b6900000000");
    assert_eq!(
        signer(1).sign(&claims),
        "AQEAAAABAQEBAQEBAQEBAQEBAQEBAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIJCQkJCQkJCQkJCQkJCQkJAIkraQAAAAA8iStpAAAAAA.RP8idH2VqCUFMCLcGbuUCnY-YKKxYOTA9rGc9iBvxHDVXkhB03JaDCM4xFSCy5vDQXuSzK5cDlvKxf8hvjzxDg"
    );
}

#[test]
fn a_visitor_ticket_is_version_two_and_round_trips_through_its_signature() {
    let claims = visitor_claims();
    let bytes = claims.to_bytes();
    assert_eq!((bytes[0], bytes.len()), (VISITOR_TICKET_VERSION, VISITOR_TICKET_CLAIMS_BYTES));
    let verified = signer(1).public_key().verify(&signer(1).sign(&claims), TicketTarget::Rt, NOW).unwrap();
    assert_eq!(verified, claims);
    assert_eq!(verified.holder(), TicketHolder::Visitor(VisitorAddress::from_bytes([4; 16])));
}

#[test]
fn a_ticket_whose_shape_does_not_match_its_version_is_refused() {
    let mut account_as_visitor = rt_claims().to_bytes();
    account_as_visitor[0] = VISITOR_TICKET_VERSION;
    assert!(matches!(TicketClaims::from_bytes(&account_as_visitor), Err(TicketError::Malformed(_))));
    let mut visitor_as_account = visitor_claims().to_bytes();
    visitor_as_account[0] = TICKET_VERSION;
    assert!(matches!(TicketClaims::from_bytes(&visitor_as_account), Err(TicketError::Malformed(_))));
    let mut unknown = visitor_claims().to_bytes();
    unknown[0] = 3;
    assert_eq!(TicketClaims::from_bytes(&unknown), Err(TicketError::Malformed(DecodeError::UnknownVersion(3))));
}

#[test]
fn a_visitor_address_is_stable_for_one_address_and_seed_and_hides_the_address() {
    let ip: std::net::IpAddr = "203.0.113.7".parse().unwrap();
    let again = TicketSigner::from_seed(&[1; 32]).unwrap();
    assert_eq!(signer(1).visitor_address(ip), again.visitor_address(ip));
    assert_ne!(signer(1).visitor_address(ip), signer(1).visitor_address("203.0.113.8".parse().unwrap()));
    assert_ne!(signer(1).visitor_address(ip), signer(2).visitor_address(ip));
    assert!(!signer(1).visitor_address(ip).as_bytes().windows(4).any(|window| window == [203, 0, 113, 7]));
}

fn base64url(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

struct TestDevice {
    pair: EcdsaKeyPair,
    rng: SystemRandom,
}

impl TestDevice {
    fn new() -> TestDevice {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
        TestDevice { pair, rng }
    }

    fn public_key(&self) -> DevicePublicKey {
        DevicePublicKey::parse(self.pair.public_key().as_ref()).unwrap()
    }

    fn sign(&self, message: &str) -> DeviceSignature {
        let signature = self.pair.sign(&self.rng, message.as_bytes()).unwrap();
        DeviceSignature::from_bytes(signature.as_ref().try_into().unwrap())
    }
}

fn place_order() -> SignedOrder {
    SignedOrder {
        device_key: DevicePublicKey::parse(&[4; 65]).unwrap(),
        command: OrderCommand::Place {
            target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1234567890").unwrap() },
            symbol: symbol("005930"),
            side: OrderSide::Buy,
            venue: OrderVenue::Krx,
            price: OrderPrice::Limit { price: 71_500 },
            quantity: 10,
            funding: OrderFunding::Cash,
        },
        idempotency_key: IdempotencyKey::parse("01JD2X6Y8Z9A0B1C2D3E4F5G6H").unwrap(),
        signed_at_ms: NOW * 1000,
        signature: DeviceSignature::from_bytes([0; 64]),
    }
}

#[test]
fn device_signatures_bind_the_exact_order_text() {
    let device = TestDevice::new();
    let key = device.public_key();
    let mut order = place_order();
    assert_eq!(order.signing_input(), "tikk-order-v1\n01JD2X6Y8Z9A0B1C2D3E4F5G6H\n1764460800000\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nlimit:71500\n10");
    order.signature = device.sign(&order.signing_input());
    assert!(key.verify(order.signing_input().as_bytes(), &order.signature));
    let round_tripped: SignedOrder = serde_json::from_str(&serde_json::to_string(&order).unwrap()).unwrap();
    assert_eq!(round_tripped, order);
    assert!(key.verify(round_tripped.signing_input().as_bytes(), &round_tripped.signature));
    let mut changed = order.clone();
    if let OrderCommand::Place { quantity, .. } = &mut changed.command {
        *quantity = 11;
    }
    assert!(!key.verify(changed.signing_input().as_bytes(), &changed.signature));
    assert!(!TestDevice::new().public_key().verify(order.signing_input().as_bytes(), &order.signature));
    assert_eq!(key.fingerprint(), DevicePublicKey::parse(key.as_bytes()).unwrap().fingerprint());
    assert_ne!(key.fingerprint(), TestDevice::new().public_key().fingerprint());
}

#[test]
fn ticket_requests_and_switches_have_fixed_signing_text() {
    assert_eq!(TicketRequest::signing_input(Audience::Rt, 5), "tikk-ticket-request-v1\nrt\n5");
    assert_eq!(SignedOrderSwitch::signing_input(true, 5), "tikk-order-switch-v1\non\n5");
    let key = IdempotencyKey::parse("order-key-000000001").unwrap();
    assert_eq!(SignedOrderResolution::signing_input_of(&key, None, 7), "tikk-order-resolve-v1\norder-key-000000001\nnone\n7");
    assert_eq!(SignedOrderResolution::signing_input_of(&key, Some(&OrderNo::parse("0000123").unwrap()), 7), "tikk-order-resolve-v1\norder-key-000000001\n0000123\n7");
    let cancel = OrderCommand::Cancel {
        target: BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse("50012345-01").unwrap() },
        symbol: symbol("005930"),
        original_order_no: OrderNo::parse("0000123").unwrap(),
        quantity: None,
    };
    assert_eq!(cancel.signing_input(&IdempotencyKey::parse("aaaaaaaaaaaaaaaa").unwrap(), 1), "tikk-order-v1\naaaaaaaaaaaaaaaa\n1\nkis\n50012345-01\ncancel\n005930\n0000123\nall");
    assert_eq!(check_signed_at(1_000, 31_000), Ok(()));
    assert_eq!(check_signed_at(1_000, 31_001), Err(SignatureAgeError::Stale));
    assert_eq!(check_signed_at(10_001, 5_000), Err(SignatureAgeError::FromFuture));
    assert_eq!(check_signed_at(i64::MIN, 1_764_460_800_000), Err(SignatureAgeError::Stale));
    assert_eq!(check_signed_at(i64::MAX, i64::MAX), Ok(()));
    assert_eq!(check_signed_at(i64::MAX, 0), Err(SignatureAgeError::FromFuture));
    assert!(DevicePublicKey::parse(&[2; 65]).is_none());
}

#[test]
fn gateway_messages_round_trip_as_json() {
    let calls = [
        GatewayCall::Order { order: place_order() },
        GatewayCall::Balance { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1").unwrap() } },
        GatewayCall::CreditBuyingPower { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1").unwrap() }, symbol: symbol("005930"), price: 71_500 },
        GatewayCall::Lease { until: LeaseUntil::MarketClose },
        GatewayCall::Detach,
    ];
    for call in calls {
        let text = serde_json::to_string(&call).unwrap();
        assert_eq!(serde_json::from_str::<GatewayCall>(&text).unwrap(), call);
    }
    let response = GatewayResponse {
        id: RequestId(4),
        outcome: GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::KeyInUse, retry_at_ms: None, manual_action_required: false } },
    };
    let text = serde_json::to_string(&response).unwrap();
    assert_eq!(text, r#"{"id":4,"outcome":{"status":"err","error":{"code":"key_in_use","manualActionRequired":false}}}"#);
    assert_eq!(serde_json::from_str::<GatewayResponse>(&text).unwrap(), response);
}

#[test]
fn requests_refuse_an_account_field() {
    let smuggled = [
        r#"{"type":"holdings","target":{"broker":"kiwoom","brokerAccount":"1"},"accountId":"AAAAAAAAAAAAAAAAAAAAAA"}"#,
        r#"{"type":"balance","target":{"broker":"kiwoom","brokerAccount":"1"},"accountId":"x"}"#,
        r#"{"type":"balance","target":{"broker":"kiwoom","brokerAccount":"1","tenant":"x"}}"#,
    ];
    for text in smuggled {
        assert!(serde_json::from_str::<GatewayCall>(text).is_err(), "{text}");
    }
    assert!(serde_json::from_str::<FeedClientMessage>(r#"{"type":"unsubscribe","channel":"book","venue":"krx","symbol":"005930","accountId":"x"}"#).is_err());
    let signature = "A".repeat(86);
    let clean = format!(r#"{{"audience":"rt","signedAtMs":1,"signature":"{signature}"}}"#);
    assert!(serde_json::from_str::<TicketRequest>(&clean).is_ok());
    let smuggled = format!(r#"{{"audience":"rt","signedAtMs":1,"signature":"{signature}","accountId":"x"}}"#);
    assert!(serde_json::from_str::<TicketRequest>(&smuggled).is_err());
}

#[test]
fn checked_text_fields_reject_bad_values() {
    assert!(BrokerAccountNo::parse("12a").is_err());
    assert!(BrokerAccountNo::parse("").is_err());
    assert!(IdempotencyKey::parse("short").is_err());
    assert!(IdempotencyKey::parse(&"k".repeat(65)).is_err());
    assert!(OrderNo::parse("12 3").is_err());
    assert!(SymbolCode::parse("005930\n").is_err());
    assert!(SymbolCode::parse("ABCDEFGHIJKLM").is_err());
}

fn envelope() -> SealedEnvelope {
    SealedEnvelope {
        purpose: SealPurpose::TokensToVault,
        recipient: RecipientKeyId(0),
        expires_at: NOW + 60,
        nonce: EnvelopeNonce::from_bytes([7; 16]),
        enc: [4; 65],
        ciphertext: (0..=255).collect(),
    }
}

#[test]
fn envelopes_round_trip_and_reject_truncation() {
    let sealed = envelope();
    let bytes = sealed.to_bytes().unwrap();
    assert_eq!(SealedEnvelope::from_bytes(&bytes).unwrap(), sealed);
    for retired_tag in [1u8, 3] {
        let mut legacy = bytes.clone();
        legacy[1] = retired_tag;
        assert_eq!(SealedEnvelope::from_bytes(&legacy), Err(EnvelopeError::Malformed(DecodeError::UnknownTag { field: "purpose", value: retired_tag })));
    }
    for cut in 0..bytes.len() {
        assert!(SealedEnvelope::from_bytes(&bytes[..cut]).is_err(), "{cut}바이트에서 잘린 봉투");
    }
    let mut suite = bytes.clone();
    suite[2] = 0x20;
    assert_eq!(SealedEnvelope::from_bytes(&suite), Err(EnvelopeError::UnsupportedSuite));
    let mut longer = bytes;
    longer.push(0);
    assert_eq!(SealedEnvelope::from_bytes(&longer), Err(EnvelopeError::Malformed(DecodeError::TrailingBytes)));
}

#[test]
fn envelope_aad_binds_account_device_expiry_nonce_and_purpose() {
    let sealed = envelope();
    let base = sealed.aad(account(1), device(2));
    assert_ne!(base, sealed.aad(account(3), device(2)));
    assert_ne!(base, sealed.aad(account(1), device(3)));
    for other in [
        SealedEnvelope { expires_at: sealed.expires_at + 1, ..sealed.clone() },
        SealedEnvelope { nonce: EnvelopeNonce::from_bytes([8; 16]), ..sealed.clone() },
        SealedEnvelope { recipient: RecipientKeyId(3), ..sealed.clone() },
    ] {
        assert_ne!(base, other.aad(account(1), device(2)));
    }
}

#[test]
fn envelopes_expire_and_cannot_be_dated_far_ahead() {
    let sealed = envelope();
    assert_eq!(sealed.check(SealPurpose::TokensToVault, NOW), Ok(()));
    assert_eq!(sealed.check(SealPurpose::TokensToVault, NOW + 60), Err(EnvelopeError::Expired));
    let far = SealedEnvelope { expires_at: NOW + ENVELOPE_MAX_LIFETIME_SECS + 1, ..sealed };
    assert_eq!(far.check(SealPurpose::TokensToVault, NOW), Err(EnvelopeError::LifetimeTooLong));
}

fn key(app_key: &str) -> BrokerKey {
    BrokerKey { broker: Broker::Kiwoom, label: "주계좌".to_owned(), app_key: SecretText::new(app_key.to_owned()), app_secret: SecretText::new("synthetic-secret".to_owned()), hts_id: None, account_no: None }
}

#[test]
fn key_bundles_round_trip_and_validate() {
    let first = key("synthetic-app-key-1");
    let bundle = KeyBundle {
        tokens: vec![BrokerToken { broker: Broker::Kiwoom, key_fingerprint: first.fingerprint(), access_token: SecretText::new("synthetic-token".to_owned()), approval_key: None, expires_at: NOW + 3600, proof: TokenProof::from_bytes([6; 32]) }],
        keys: vec![first, key("synthetic-app-key-2")],
        token_return_key: VaultReturnKey::from_bytes([4; 65]),
    };
    assert_eq!(bundle.validate(), Ok(()));
    let text = serde_json::to_string(&bundle).unwrap();
    assert_eq!(serde_json::from_str::<KeyBundle>(&text).unwrap(), bundle);
    let duplicate = KeyBundle { keys: vec![key("same"), key("same")], tokens: vec![], ..bundle.clone() };
    assert_eq!(duplicate.validate(), Err(KeyBundleError::DuplicateKey));
    let orphan = KeyBundle { keys: vec![key("other")], ..bundle.clone() };
    assert_eq!(orphan.validate(), Err(KeyBundleError::TokenWithoutKey));
    assert_eq!(KeyBundle { keys: vec![], tokens: vec![], ..bundle.clone() }.validate(), Err(KeyBundleError::Empty));
    assert_ne!(BrokerKeyFingerprint::of(Broker::Kiwoom, &SecretText::new("k".to_owned())), BrokerKeyFingerprint::of(Broker::Kis, &SecretText::new("k".to_owned())));
}

#[test]
fn sequences_stop_at_the_end_instead_of_wrapping() {
    assert_eq!(Sequence(1).next(), Some(Sequence(2)));
    assert_eq!(Sequence(u64::MAX).next(), None);
}

#[test]
fn secrets_never_print() {
    let grant = TicketGrant { ticket: SecretText::new("synthetic.bearer".to_owned()), audience: Audience::Rt, expires_at: NOW + 60 };
    assert!(!format!("{grant:?}").contains("synthetic.bearer"));
    assert_eq!(serde_json::to_string(&grant).unwrap(), r#"{"ticket":"synthetic.bearer","audience":"rt","expiresAt":1764460860}"#);
    let bundle_key = key("synthetic-app-key-9");
    let printed = format!("{bundle_key:?}");
    assert!(!printed.contains("synthetic-app-key-9"));
    assert!(!printed.contains("synthetic-secret"));
}

#[test]
fn device_key_binding_proves_possession_of_the_key() {
    let device = TestDevice::new();
    let public_key = device.public_key();
    let signed_at_ms = NOW * 1000;
    let binding = DeviceKeyBinding { public_key, signed_at_ms, signature: device.sign(&DeviceKeyBinding::signing_input(&public_key, signed_at_ms)) };
    assert_eq!(binding.verified_key(), Some(public_key));
    let text = serde_json::to_string(&binding).unwrap();
    assert_eq!(serde_json::from_str::<DeviceKeyBinding>(&text).unwrap().verified_key(), Some(public_key));
    let other = TestDevice::new().public_key();
    assert_eq!(DeviceKeyBinding { public_key: other, ..binding.clone() }.verified_key(), None);
    assert_eq!(DeviceKeyBinding { signed_at_ms: signed_at_ms + 1, ..binding.clone() }.verified_key(), None);
    let mut not_a_point = *public_key.as_bytes();
    not_a_point[0] = 2;
    assert_eq!(DeviceKeyBinding { public_key: DevicePublicKey::from_bytes(not_a_point), ..binding }.verified_key(), None);
}

fn audit_chain() -> Vec<contract::audit::AuditRecord> {
    use contract::audit::{AuditEntry, AuditEvent, AuditHash, AuditRecord, OrderAuditResult};
    use contract::session::LoginProvider;
    let events = [
        AuditEvent::Login { provider: LoginProvider::Google },
        AuditEvent::DeviceKeyBound,
        AuditEvent::OrderIntent { idempotency_key: place_order().idempotency_key, command: place_order().command },
        AuditEvent::OrderResult { idempotency_key: place_order().idempotency_key, result: OrderAuditResult::Accepted { order_no: OrderNo::parse("0001").unwrap() } },
        AuditEvent::Logout,
    ];
    let mut prev = AuditHash::GENESIS;
    let mut records = Vec::new();
    for (index, event) in events.into_iter().enumerate() {
        let seq = index as i64 + 1;
        let device_key = (seq > 1).then(|| device(9));
        let record = AuditRecord::seal(prev, &AuditEntry { seq, at_ms: NOW * 1000 + seq, device_key, event });
        prev = record.hash;
        records.push(record);
    }
    records
}

#[test]
fn audit_chains_verify_from_genesis_and_across_pages() {
    use contract::audit::{AuditHash, verify_chain};
    let records = audit_chain();
    let head = verify_chain(AuditHash::GENESIS, 0, &records).unwrap();
    assert_eq!(head, records.last().unwrap().hash);
    let middle = verify_chain(AuditHash::GENESIS, 0, &records[..2]).unwrap();
    assert_eq!(verify_chain(middle, 2, &records[2..]).unwrap(), head);
    assert_eq!(records[2].entry().unwrap().device_key, Some(device(9)));
    let text: Vec<contract::audit::AuditRecord> = serde_json::from_str(&serde_json::to_string(&records).unwrap()).unwrap();
    assert_eq!(text, records);
}

#[test]
fn audit_chains_reveal_edits_removals_and_reordering() {
    use contract::audit::{AuditHash, AuditRecord, ChainBreak, verify_chain};
    let records = audit_chain();
    let mut edited = records.clone();
    edited[2].entry = edited[2].entry.replace("\"quantity\":10", "\"quantity\":99");
    assert_ne!(edited[2].entry, records[2].entry);
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &edited), Err(ChainBreak::Hash { index: 2 }));
    let mut removed = records.clone();
    removed.remove(1);
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &removed), Err(ChainBreak::Sequence { index: 1 }));
    let mut swapped = records.clone();
    swapped.swap(1, 2);
    assert!(verify_chain(AuditHash::GENESIS, 0, &swapped).is_err());
    let mut resealed = records.clone();
    let mut forged = resealed[1].entry().unwrap();
    forged.event = contract::audit::AuditEvent::Logout;
    resealed[1] = AuditRecord::seal(resealed[1].prev_hash, &forged);
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &resealed), Err(ChainBreak::Link { index: 2 }));
    let mut renumbered = records.clone();
    let mut wrong = renumbered[0].entry().unwrap();
    wrong.seq = 7;
    renumbered[0] = AuditRecord { seq: 1, ..AuditRecord::seal(AuditHash::GENESIS, &wrong) };
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &renumbered), Err(ChainBreak::Entry { index: 0 }));
    assert_eq!(verify_chain(AuditHash::from_bytes([1; 32]), 0, &records), Err(ChainBreak::Link { index: 0 }));
}

#[test]
fn an_audit_chain_still_verifies_over_a_retired_event_type() {
    use contract::audit::{AuditHash, AuditRecord, verify_chain};
    let entry = r#"{"seq":1,"atMs":5000,"event":{"type":"accumulate_lease","expiresAtMs":null}}"#.to_owned();
    let retired = AuditRecord { seq: 1, prev_hash: AuditHash::GENESIS, hash: AuditHash::chain(AuditHash::GENESIS, &entry), entry };
    assert!(retired.entry().is_err());
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, std::slice::from_ref(&retired)), Ok(retired.hash));
}

#[test]
fn an_hts_id_belongs_only_to_a_kis_key_and_is_short_alphanumeric() {
    let kis = |hts_id: Option<&str>| BrokerKey { broker: Broker::Kis, label: "한투".to_owned(), app_key: SecretText::new("synthetic-kis".to_owned()), app_secret: SecretText::new("synthetic-secret".to_owned()), hts_id: hts_id.map(str::to_owned), account_no: None };
    let bundle = |key: BrokerKey| KeyBundle { keys: vec![key], tokens: Vec::new(), token_return_key: VaultReturnKey::from_bytes([4; 65]) };
    assert_eq!(bundle(kis(Some("trader01"))).validate(), Ok(()));
    assert_eq!(bundle(kis(None)).validate(), Ok(()));
    for bad in ["", "has space", "abcdefghijklmnopq", "한글"] {
        assert_eq!(bundle(kis(Some(bad))).validate(), Err(KeyBundleError::BadHtsId), "{bad}");
    }
    assert_eq!(bundle(BrokerKey { hts_id: Some("trader01".to_owned()), ..key("synthetic-app-key-1") }).validate(), Err(KeyBundleError::BadHtsId));
    let text = serde_json::to_string(&kis(Some("trader01"))).unwrap();
    assert!(text.contains(r#""htsId":"trader01""#));
    assert!(!serde_json::to_string(&kis(None)).unwrap().contains("htsId"));
}

#[test]
fn a_kis_key_may_carry_its_ten_digit_account_number() {
    let kis = |account: Option<&str>| BrokerKey { broker: Broker::Kis, label: "한투".to_owned(), app_key: SecretText::new("synthetic-kis".to_owned()), app_secret: SecretText::new("synthetic-secret".to_owned()), hts_id: None, account_no: account.map(|text| BrokerAccountNo::parse(text).unwrap()) };
    let bundle = |key: BrokerKey| KeyBundle { keys: vec![key], tokens: Vec::new(), token_return_key: VaultReturnKey::from_bytes([4; 65]) };
    assert_eq!(bundle(kis(Some("12345678-01"))).validate(), Ok(()));
    assert_eq!(bundle(kis(Some("1234567801"))).validate(), Ok(()));
    for bad in ["123", "12345678901", "1234-5678"] {
        assert_eq!(bundle(kis(Some(bad))).validate(), Err(KeyBundleError::BadAccountNo), "{bad}");
    }
    assert_eq!(bundle(BrokerKey { account_no: Some(BrokerAccountNo::parse("1234567801").unwrap()), ..key("synthetic-app-key-1") }).validate(), Err(KeyBundleError::BadAccountNo));
}

#[test]
fn amend_and_market_signing_inputs_are_fixed_text_shared_with_the_web() {
    let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1234567890").unwrap() };
    let key = IdempotencyKey::parse("cmd-0000000000000001").unwrap();
    let amend = OrderCommand::Amend { target: target.clone(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("0000123").unwrap(), price: OrderPrice::Limit { price: 70000 }, quantity: 3 };
    assert_eq!(amend.signing_input(&key, 7), "tikk-order-v1\ncmd-0000000000000001\n7\nkiwoom\n1234567890\namend\n005930\n0000123\nlimit:70000\n3");
    let market = OrderCommand::Place { target: target.clone(), symbol: SymbolCode::parse("000660").unwrap(), side: OrderSide::Sell, venue: OrderVenue::Sor, price: OrderPrice::Market, quantity: 2, funding: OrderFunding::Cash };
    let stop = OrderCommand::Place { target: target.clone(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 }, quantity: 10, funding: OrderFunding::Cash };
    assert_eq!(stop.signing_input(&key, 8), "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nstop_limit:197000:198000\n10");
    assert_eq!(serde_json::to_string(&OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 }).unwrap(), r#"{"kind":"stop_limit","trigger":197000,"limit":198000}"#);
    let stop_amend = OrderCommand::Amend { target: target.clone(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("0000123").unwrap(), price: OrderPrice::StopLimit { trigger: 176_000, limit: 175_000 }, quantity: 3 };
    assert_eq!(stop_amend.signing_input(&key, 7), "tikk-order-v1\ncmd-0000000000000001\n7\nkiwoom\n1234567890\namend\n005930\n0000123\nstop_limit:176000:175000\n3");
    assert_eq!(market.signing_input(&key, 8), "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n000660\nsell\nsor\nmarket\n2");
    assert!(!serde_json::to_string(&market).unwrap().contains("funding"));
    let credit = OrderCommand::Place { target: target.clone(), symbol: SymbolCode::parse("000660").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 2, funding: OrderFunding::Credit };
    assert_eq!(credit.signing_input(&key, 8), "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n000660\nbuy\nkrx\nlimit:70000\n2\ncredit");
    let credit_json = serde_json::to_string(&credit).unwrap();
    assert!(credit_json.contains(r#""funding":"credit""#));
    assert_eq!(serde_json::from_str::<OrderCommand>(&credit_json).unwrap(), credit);
    let cash_margin = OrderCommand::Place { target: target.clone(), symbol: SymbolCode::parse("000660").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 2, funding: OrderFunding::CashMargin };
    assert_eq!(cash_margin.signing_input(&key, 8), "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n000660\nbuy\nkrx\nlimit:70000\n2\ncash_margin");
    let cash_margin_json = serde_json::to_string(&cash_margin).unwrap();
    assert!(cash_margin_json.contains(r#""funding":"cash_margin""#));
    assert_eq!(serde_json::from_str::<OrderCommand>(&cash_margin_json).unwrap(), cash_margin);
    for (funding, text) in [(OrderFunding::Cash, "cash"), (OrderFunding::CashMargin, "cash_margin"), (OrderFunding::Credit, "credit")] {
        assert_eq!(serde_json::to_string(&funding).unwrap(), format!("\"{text}\""));
        assert_eq!(serde_json::from_str::<OrderFunding>(&format!("\"{text}\"")).unwrap(), funding);
    }
    assert!(OrderFunding::Cash.is_cash() && !OrderFunding::CashMargin.is_cash() && !OrderFunding::Credit.is_cash());
    assert!(OrderFunding::Credit.is_credit() && !OrderFunding::Cash.is_credit() && !OrderFunding::CashMargin.is_credit());
    let partial = OrderCommand::Cancel { target, symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("0000123").unwrap(), quantity: Some(4) };
    assert_eq!(partial.signing_input(&key, 9), "tikk-order-v1\ncmd-0000000000000001\n9\nkiwoom\n1234567890\ncancel\n005930\n0000123\n4");
    assert_eq!(SignedOrderSwitch::signing_input(false, 10), "tikk-order-switch-v1\noff\n10");
}

#[test]
fn buying_power_cash_margin_limit_reflects_margin_availability_and_credit_power_round_trips() {
    let base = BuyingPower {
        cash_won: 1_000_000,
        cash_quantity: 10,
        margin_won: Some(2_500_000),
        margin_quantity: Some(25),
        deposit_won: Some(1_000_000),
        unpaid_won: 0,
        stock_rate_centi: Some(4_000),
        account_rate_centi: Some(4_000),
        applied_rate_centi: Some(4_000),
    };
    assert!(base.margin_available());
    assert_eq!((base.cash_margin_limit_won(), base.cash_margin_limit_quantity()), (2_500_000, 25));

    let full_account = BuyingPower { account_rate_centi: Some(10_000), ..base };
    assert!(!full_account.margin_available());
    assert_eq!((full_account.cash_margin_limit_won(), full_account.cash_margin_limit_quantity()), (1_000_000, 10));

    let full_applied = BuyingPower { applied_rate_centi: Some(10_000), ..base };
    assert!(!full_applied.margin_available());
    assert_eq!((full_applied.cash_margin_limit_won(), full_applied.cash_margin_limit_quantity()), (1_000_000, 10));

    let no_margin = BuyingPower { margin_won: None, margin_quantity: None, account_rate_centi: None, ..base };
    assert!(!no_margin.margin_available());
    assert_eq!((no_margin.cash_margin_limit_won(), no_margin.cash_margin_limit_quantity()), (1_000_000, 10));

    let no_margin_qty = BuyingPower { margin_quantity: None, ..base };
    assert!(!no_margin_qty.margin_available());
    assert_eq!((no_margin_qty.cash_margin_limit_won(), no_margin_qty.cash_margin_limit_quantity()), (1_000_000, 10));

    let kis_margin = BuyingPower { account_rate_centi: None, applied_rate_centi: None, ..base };
    assert!(kis_margin.margin_available());
    assert_eq!((kis_margin.cash_margin_limit_won(), kis_margin.cash_margin_limit_quantity()), (2_500_000, 25));

    let kis_margin_not_above_cash = BuyingPower { margin_won: Some(1_000_000), margin_quantity: Some(10), account_rate_centi: None, applied_rate_centi: None, ..base };
    assert!(!kis_margin_not_above_cash.margin_available());
    assert_eq!((kis_margin_not_above_cash.cash_margin_limit_won(), kis_margin_not_above_cash.cash_margin_limit_quantity()), (1_000_000, 10));

    let credit = CreditBuyingPower { eligible: true, amount_won: 3_000_000, quantity: 40, deposit_rate_centi: Some(4_500), reason: None };
    let reply = GatewayReply::CreditBuyingPower { power: credit.clone() };
    let text = serde_json::to_string(&reply).unwrap();
    assert_eq!(serde_json::from_str::<GatewayReply>(&text).unwrap(), reply);
    assert!(!text.contains("reason"));
    let ineligible = CreditBuyingPower { eligible: false, amount_won: 0, quantity: 0, deposit_rate_centi: None, reason: Some("신용불가".into()) };
    assert_eq!(serde_json::from_str::<CreditBuyingPower>(&serde_json::to_string(&ineligible).unwrap()).unwrap(), ineligible);
}

#[test]
fn heatmap_themes_is_a_singleton_document_that_holds_the_largest_theme_set() {
    use contract::documents::{DocumentKind, SINGLETON_DOCUMENT_ID};
    let kind = DocumentKind::HeatmapThemes;
    assert_eq!(DocumentKind::parse("heatmap_themes"), Some(kind));
    assert!(kind.accepts_id(SINGLETON_DOCUMENT_ID));
    assert!(!kind.accepts_id("other"));
    assert!(kind.body_limit() >= setup::HEATMAP_THEMES_LIMIT, "{} < {}", kind.body_limit(), setup::HEATMAP_THEMES_LIMIT);
}

#[test]
fn similar_patterns_are_documents_keyed_by_pattern_id_under_the_setup_limits() {
    use contract::documents::{DocumentKind, MAX_SIMILAR_PATTERNS};
    let kind = DocumentKind::SimilarPatterns;
    assert_eq!(DocumentKind::parse("similar_patterns"), Some(kind));
    assert_eq!(kind.wire_name(), "similar_patterns");
    assert!(kind.accepts_id("p-1_A") && !kind.accepts_id("main/x") && !kind.accepts_id("bad id") && !kind.accepts_id("") && !kind.accepts_id(&"a".repeat(65)));
    assert_eq!(kind.body_limit(), setup::SIMILAR_PATTERN_LIMIT);
    assert_eq!((kind.max_live_documents(), MAX_SIMILAR_PATTERNS), (Some(setup::MAX_SIMILAR_PATTERNS), setup::MAX_SIMILAR_PATTERNS));
    assert_eq!(DocumentKind::Layouts.max_live_documents(), None);
}

#[test]
fn strategies_are_documents_keyed_by_a_short_id_with_a_count_cap() {
    use contract::documents::{DocumentKind, MAX_STRATEGIES};
    let kind = DocumentKind::Strategies;
    assert_eq!(DocumentKind::parse("strategies"), Some(kind));
    assert!(kind.accepts_id("S1_a-b") && !kind.accepts_id("main x") && !kind.accepts_id(&"a".repeat(65)) && !kind.accepts_id(""));
    assert_eq!(kind.body_limit(), setup::STRATEGY_LIMIT, "코드 둘과 JSON 겹따옴표를 담는다");
    assert_eq!((kind.max_live_documents(), DocumentKind::Layouts.max_live_documents()), (Some(MAX_STRATEGIES), None));
}

#[test]
fn custom_indicators_are_documents_keyed_by_a_short_id_with_the_setup_limits() {
    use contract::documents::{DocumentKind, MAX_CUSTOM_INDICATORS};
    let kind = DocumentKind::CustomIndicators;
    assert_eq!(DocumentKind::parse("custom_indicators"), Some(kind));
    assert_eq!(kind.wire_name(), "custom_indicators");
    assert!(kind.accepts_id("I1_a-b") && !kind.accepts_id("main x") && !kind.accepts_id(&"a".repeat(65)) && !kind.accepts_id(""));
    assert_eq!(kind.body_limit(), setup::CUSTOM_INDICATOR_LIMIT);
    assert_eq!((kind.max_live_documents(), MAX_CUSTOM_INDICATORS), (Some(setup::MAX_CUSTOM_INDICATORS), setup::MAX_CUSTOM_INDICATORS));
}

#[test]
fn heatmap_catalog_types_round_trip_and_reject_unknown_fields() {
    use contract::audit::AuditEvent;
    use contract::heatmap_catalog::{CatalogConflict, CatalogReasonSource, CatalogSymbolReason, CatalogTheme, CatalogThemeChange, HeatmapCatalog, HeatmapCatalogChanges, HeatmapCatalogPublish};
    use contract::session::{LoginProvider, SessionView};

    let catalog = HeatmapCatalog {
        version: 3,
        updated_at_ms: 1_764_460_800_000,
        themes: vec![CatalogTheme { id: "t-001".into(), name: "반도체".into(), symbols: vec![symbol("005930"), symbol("000660")] }],
    };
    let catalog_json = serde_json::to_string(&catalog).unwrap();
    assert_eq!(serde_json::from_str::<HeatmapCatalog>(&catalog_json).unwrap(), catalog);
    assert_eq!(HeatmapCatalog::empty(), HeatmapCatalog { version: 0, updated_at_ms: 0, themes: Vec::new() });

    let publish = HeatmapCatalogPublish { base_version: 3, themes: catalog.themes.clone(), note: Some("12월 정리".into()), reasons: Vec::new() };
    let publish_json = serde_json::to_string(&publish).unwrap();
    assert!(!publish_json.contains("reasons"));
    assert_eq!(serde_json::from_str::<HeatmapCatalogPublish>(&publish_json).unwrap(), publish);
    let without_note = r#"{"baseVersion":0,"themes":[]}"#;
    assert_eq!(serde_json::from_str::<HeatmapCatalogPublish>(without_note).unwrap(), HeatmapCatalogPublish { base_version: 0, themes: Vec::new(), note: None, reasons: Vec::new() });
    assert!(serde_json::from_str::<HeatmapCatalogPublish>(r#"{"baseVersion":0,"themes":[],"extra":true}"#).is_err());
    assert!(serde_json::from_str::<HeatmapCatalogPublish>(r#"{"baseVersion":0,"themes":[{"id":"t-1","name":"반도체","symbols":["005930"],"extra":1}]}"#).is_err());

    let reason_with_source = CatalogSymbolReason {
        theme: "반도체".into(),
        symbol: symbol("005930"),
        reason: "HBM4 수주 확대".into(),
        source: Some(CatalogReasonSource { name: "전자공시".into(), url: "https://dart.fss.or.kr/example".into() }),
    };
    let reason_without_source = CatalogSymbolReason {
        theme: "반도체".into(),
        symbol: symbol("000660"),
        reason: "메모리 업황 개선".into(),
        source: None,
    };
    let publish_with_reasons = HeatmapCatalogPublish {
        base_version: 3,
        themes: catalog.themes.clone(),
        note: Some("자동 반영".into()),
        reasons: vec![reason_with_source.clone(), reason_without_source.clone()],
    };
    let publish_with_reasons_json = serde_json::to_string(&publish_with_reasons).unwrap();
    assert!(publish_with_reasons_json.contains(r#""reasons":"#));
    assert!(!serde_json::to_string(&reason_without_source).unwrap().contains("source"));
    assert_eq!(serde_json::from_str::<HeatmapCatalogPublish>(&publish_with_reasons_json).unwrap(), publish_with_reasons);
    assert!(serde_json::from_str::<CatalogSymbolReason>(r#"{"theme":"반도체","symbol":"005930","reason":"이유","extra":1}"#).is_err());
    assert!(serde_json::from_str::<CatalogReasonSource>(r#"{"name":"뉴스","url":"https://example.test","extra":1}"#).is_err());

    let changes = HeatmapCatalogChanges {
        since: 2,
        version: 4,
        updated_at_ms: 1_764_460_900_000,
        added_themes: vec![CatalogTheme { id: "t-002".into(), name: "원전".into(), symbols: vec![symbol("034020")] }],
        removed_themes: vec![CatalogTheme { id: "t-009".into(), name: "구테마".into(), symbols: vec![symbol("000020")] }],
        changed_themes: vec![CatalogThemeChange { name: "반도체".into(), added: vec![symbol("042700")], removed: vec![symbol("000660")] }],
        reasons: vec![reason_with_source, reason_without_source],
    };
    let changes_json = serde_json::to_string(&changes).unwrap();
    assert_eq!(serde_json::from_str::<HeatmapCatalogChanges>(&changes_json).unwrap(), changes);
    assert!(serde_json::from_str::<HeatmapCatalogChanges>(r#"{"since":1,"version":2,"updatedAtMs":3,"addedThemes":[],"removedThemes":[],"changedThemes":[],"reasons":[],"extra":1}"#).is_err());
    assert!(serde_json::from_str::<CatalogThemeChange>(r#"{"name":"반도체","added":[],"removed":[],"extra":1}"#).is_err());

    let conflict = CatalogConflict { code: "version_conflict".into(), latest: catalog };
    assert_eq!(serde_json::from_str::<CatalogConflict>(&serde_json::to_string(&conflict).unwrap()).unwrap(), conflict);

    let event = AuditEvent::HeatmapCatalogPublished { version: 4, themes: 51, symbols: 469, added: 3, removed: 1, changed: 5 };
    let event_json = serde_json::to_string(&event).unwrap();
    assert_eq!(event_json, r#"{"type":"heatmap_catalog_published","version":4,"themes":51,"symbols":469,"added":3,"removed":1,"changed":5}"#);
    assert_eq!(serde_json::from_str::<AuditEvent>(&event_json).unwrap(), event);

    let legacy_session = format!(r#"{{"account":"{}","provider":"google","createdAt":10,"deviceKeyBound":true}}"#, account(1).to_base64url());
    let decoded: SessionView = serde_json::from_str(&legacy_session).unwrap();
    assert_eq!(decoded, SessionView { account: account(1), provider: LoginProvider::Google, linked_providers: Vec::new(), created_at: 10, device_key_bound: true, catalog_editor: false, roles: Vec::new(), nickname: None, chosen_nickname: None, email: None });

    let with_profile = format!(r#"{{"account":"{}","provider":"naver","createdAt":10,"deviceKeyBound":false,"catalogEditor":false,"nickname":"별빛","email":"person@example.test"}}"#, account(1).to_base64url());
    let decoded: SessionView = serde_json::from_str(&with_profile).unwrap();
    assert_eq!((decoded.nickname.as_deref(), decoded.email.as_deref()), (Some("별빛"), Some("person@example.test")));
}

#[test]
fn audit_chain_accepts_legacy_gateway_ticket_refusal_without_issuing_gw_tickets() {
    use contract::audit::{AuditEntry, AuditEvent, AuditHash, AuditRecord, verify_chain};
    use contract::ticket::{Audience, TicketRequest};

    assert!(serde_json::from_str::<Audience>(r#""gw""#).is_err());
    assert!(serde_json::from_str::<TicketRequest>(r#"{"audience":"gw","signedAtMs":1000,"signature":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}"#).is_err());

    let legacy_entry = r#"{"seq":1,"atMs":1000,"event":{"type":"ticket_refused","audience":"gw"}}"#;
    let first = AuditRecord { seq: 1, prev_hash: AuditHash::GENESIS, hash: AuditHash::chain(AuditHash::GENESIS, legacy_entry), entry: legacy_entry.to_owned() };
    let second = AuditRecord::seal(first.hash, &AuditEntry { seq: 2, at_ms: 2_000, device_key: None, event: AuditEvent::TicketRefused { audience: Audience::Rt.into() } });
    let records = [first.clone(), second.clone()];

    assert_eq!(first.entry().unwrap().seq, 1);
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &records), Ok(second.hash));
}
