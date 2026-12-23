use super::*;

fn record(recv_ms: i64, kind: TapKind, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    hub_tap::encode_record(&mut bytes, recv_ms, kind, payload);
    bytes
}

#[test]
fn the_decoder_follows_the_documented_byte_table_across_split_reads() {
    let mut bytes = record(0x0102_0304_0506_0708, TapKind::LinkUp, b"");
    bytes.extend(record(-5, TapKind::Frame, "{\"trnm\":\"REAL\"}".as_bytes()));
    bytes.extend(record(9, TapKind::LinkDown, b""));
    assert_eq!(&bytes[..13], [9, 0, 0, 0, 8, 7, 6, 5, 4, 3, 2, 1, 1]);
    let mut decoder = TapDecoder::default();
    let mut seen = Vec::new();
    for chunk in bytes.chunks(5) {
        seen.extend(decoder.push(chunk).unwrap());
    }
    assert_eq!(seen.iter().map(|record| (record.recv_ms, record.kind)).collect::<Vec<_>>(), vec![(0x0102_0304_0506_0708, TapKind::LinkUp), (-5, TapKind::Frame), (9, TapKind::LinkDown)]);
    assert_eq!(seen[1].payload, "{\"trnm\":\"REAL\"}".as_bytes());
}

#[test]
fn the_decoder_refuses_unknown_kinds_and_bad_lengths() {
    let mut bad_kind = record(1, TapKind::Frame, b"");
    bad_kind[12] = 7;
    assert!(TapDecoder::default().push(&bad_kind).is_err());
    assert!(TapDecoder::default().push(&5u32.to_le_bytes()).is_err());
    assert!(TapDecoder::default().push(&u32::MAX.to_le_bytes()).is_err());
}

fn demand(symbol: &str, channel: FeedChannel) -> DemandKey {
    DemandKey { symbol: SymbolCode::parse(symbol).unwrap(), channel, venue: FeedVenue::Combined }
}

fn real(entries: &[(&str, &str)]) -> String {
    let data: Vec<_> = entries.iter().map(|(kind, item)| serde_json::json!({ "type": kind, "item": item, "values": { "20": "broken" } })).collect();
    serde_json::json!({ "trnm": "REAL", "data": data }).to_string()
}

#[test]
fn only_demanded_entries_are_picked_for_parsing() {
    let wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Trades), demand("000660", FeedChannel::Book), demand("IDX:001", FeedChannel::Index), DemandKey::vi()]));
    let text = real(&[
        ("0B", "005930_AL"),
        ("0B", "000660_AL"),
        ("0B", "035420_AL"),
        ("0D", "000660_AL"),
        ("0D", "005930_AL"),
        ("0H", "000660_AL"),
        ("0H", "005930_AL"),
        ("0H", "035420_AL"),
        ("0J", "001"),
        ("0J", "101"),
        ("1h", "005930"),
        ("0w", "005930_AL"),
        ("0E", "005930_AL"),
    ]);
    let picked: Vec<String> = wanted_entries(&text, &wanted).iter().map(|entry| format!("{}:{}", entry.kind, entry.item)).collect();
    assert_eq!(picked, vec!["0B:005930_AL", "0D:000660_AL", "0H:000660_AL", "0H:005930_AL", "0J:001", "1h:005930"]);
}

#[test]
fn frames_that_are_not_real_or_not_json_pick_nothing() {
    let wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Trades)]));
    for text in ["", "not json", r#"{"trnm":"PING"}"#, r#"{"trnm":"REG","return_code":0}"#, r#"{"trnm":"REAL"}"#, r#"[1,2]"#] {
        assert!(wanted_entries(text, &wanted).is_empty(), "{text}");
    }
}

#[test]
fn a_frame_for_nothing_demanded_is_not_interpreted_at_all() {
    let mut interpreter = Interpreter::new();
    let nothing = Wanted::default();
    assert!(interpreter.frame(&real(&[("0B", "005930_AL"), ("0H", "005930_AL")]), &nothing, 1_796_000_000_000).is_empty());
    assert_eq!(interpreter.last_at, None);
}

#[test]
fn channels_the_collector_does_not_carry_are_not_served() {
    assert!(!tap_serves(&demand("005930", FeedChannel::Whales)));
    assert!(tap_serves(&demand("005930", FeedChannel::AfterHours)));
    assert!(tap_serves(&DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Book, venue: FeedVenue::Krx }));
    assert!(tap_serves(&DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Book, venue: FeedVenue::Nxt }));
    assert!(tap_serves(&demand("005930", FeedChannel::Quote)));
    assert!(tap_serves(&DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue: FeedVenue::Krx }));
    assert!(tap_serves(&DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue: FeedVenue::Nxt }));
    assert!(tap_serves(&DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Nxt }));
}

#[test]
fn a_venue_book_demand_takes_only_its_own_side_of_the_combined_frame() {
    let values = serde_json::json!({"21": "093001", "41": "+71100", "61": "30", "6044": "20", "6066": "10", "51": "-71000", "71": "7", "6054": "3", "6076": "4", "121": "30", "125": "7", "6064": "20", "6065": "3", "6086": "10", "6087": "4"});
    let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": "005930_AL", "values": values}]}).to_string();
    for (venue, ask, bid) in [(FeedVenue::Combined, 30, 7), (FeedVenue::Krx, 20, 3), (FeedVenue::Nxt, 10, 4)] {
        let wanted = Wanted::from_demand(&BTreeSet::from([DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Book, venue }]));
        let out = Interpreter::new().frame(&frame, &wanted, 1_796_000_000_000);
        let [MarketData::Book { venue: got, state, .. }] = out.as_slice() else { panic!("{venue:?}: {out:?}") };
        assert_eq!((*got, state.asks[0].quantity, state.bids[0].quantity), (venue, ask, bid));
    }
}

#[test]
fn an_after_hours_demand_turns_a_0e_frame_into_after_hours_market_data() {
    let wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::AfterHours)]));
    let frame = serde_json::json!({
        "trnm": "REAL",
        "data": [
            {"type": "0E", "item": "005930_AL", "values": {"21": "083512", "131": "13770", "135": "0"}},
            {"type": "0E", "item": "000660_AL", "values": {"21": "083512", "131": "1", "135": "1"}}
        ]
    })
    .to_string();
    let mut interpreter = Interpreter::new();
    let out = interpreter.frame(&frame, &wanted, 1_796_000_000_000);
    assert_eq!(out.len(), 1, "{out:?}");
    let MarketData::AfterHours { symbol, state } = &out[0] else { panic!("{out:?}") };
    assert_eq!((symbol.as_str(), state.total_ask, state.total_bid), ("005930", 13_770, 0));
    assert!(Interpreter::new().frame(&frame, &Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Trades)])), 1_796_000_000_000).is_empty());
}

#[test]
fn quote_only_demand_picks_0b_without_0h_and_filters_output_channels() {
    let quote_wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Quote)]));
    let text = real(&[("0B", "005930_AL"), ("0H", "005930_AL"), ("0D", "005930_AL")]);
    let picked: Vec<String> = wanted_entries(&text, &quote_wanted).iter().map(|entry| format!("{}:{}", entry.kind, entry.item)).collect();
    assert_eq!(picked, vec!["0B:005930_AL"]);

    let frame = serde_json::json!({
        "trnm": "REAL",
        "data": [{
            "type": "0B",
            "item": "005930_AL",
            "values": {"20": "093001", "10": "+71200", "11": "+1200", "13": "5000", "14": "350", "15": "+5", "16": "+70500", "17": "+71500", "18": "-70100", "9081": "KRX"}
        }]
    })
    .to_string();
    let recv_ms = 1_796_000_000_000i64;
    let mut quote_interpreter = Interpreter::new();
    let quote_out = quote_interpreter.frame(&frame, &quote_wanted, recv_ms);
    assert_eq!(quote_out.len(), 1);
    let MarketData::Quote { symbol, venue, state } = &quote_out[0] else { panic!("{quote_out:?}") };
    assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Combined));
    assert_eq!((state.price, state.previous_close, state.open, state.high, state.low, state.volume, state.traded_won), (71_200, 70_000, 70_500, 71_500, 70_100, 5_000, 350_000_000));

    let trades_wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Trades)]));
    let mut trades_interpreter = Interpreter::new();
    let trades_out = trades_interpreter.frame(&frame, &trades_wanted, recv_ms);
    assert!(trades_out.iter().all(|data| matches!(data, MarketData::Trades { .. })), "{trades_out:?}");

    let krx_wanted = Wanted::from_demand(&BTreeSet::from([DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue: FeedVenue::Krx }]));
    let nxt_wanted = Wanted::from_demand(&BTreeSet::from([DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue: FeedVenue::Nxt }]));
    let nxt_frame = serde_json::json!({
        "trnm": "REAL",
        "data": [{
            "type": "0B",
            "item": "005930_AL",
            "values": {"20": "093002", "10": "+71800", "11": "+1800", "13": "6500", "14": "460", "15": "+3", "16": "+70500", "17": "+71800", "18": "-70100", "9081": "NXT"}
        }]
    })
    .to_string();

    let mut krx_interpreter = Interpreter::new();
    let krx_from_krx = krx_interpreter.frame(&frame, &krx_wanted, recv_ms);
    assert_eq!(krx_from_krx.len(), 1);
    let MarketData::Quote { symbol, venue, state } = &krx_from_krx[0] else { panic!("{krx_from_krx:?}") };
    assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Krx));
    assert_eq!((state.price, state.previous_close, state.open, state.high, state.low, state.volume, state.traded_won), (71_200, 70_000, 0, 0, 0, 0, 0));
    assert!(krx_interpreter.frame(&nxt_frame, &krx_wanted, recv_ms + 1_000).is_empty());

    let mut nxt_interpreter = Interpreter::new();
    assert!(nxt_interpreter.frame(&frame, &nxt_wanted, recv_ms).is_empty());
    let nxt_from_nxt = nxt_interpreter.frame(&nxt_frame, &nxt_wanted, recv_ms + 1_000);
    assert_eq!(nxt_from_nxt.len(), 1);
    let MarketData::Quote { symbol, venue, state } = &nxt_from_nxt[0] else { panic!("{nxt_from_nxt:?}") };
    assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Nxt));
    assert_eq!((state.price, state.previous_close, state.open, state.high, state.low, state.volume, state.traded_won), (71_800, 70_000, 0, 0, 0, 0, 0));
}

fn kst_ms(hhmmss: &str) -> i64 {
    let field = |from: usize| hhmmss[from..from + 2].parse::<u32>().unwrap();
    let date = domain::KstDate::new(2026, 12, 7).unwrap();
    KstTime::from_kst_civil(date, domain::TimeOfDay::hms(field(0), field(2), field(4)).unwrap()).unix() * 1000
}

fn expected_at(interpreter: &mut Interpreter, wanted: &Wanted, hhmmss: &str) -> Vec<MarketData> {
    let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0H", "item": "005930_AL", "values": {"20": hhmmss, "10": "+71200", "11": "+1200", "13": "40"}}]}).to_string();
    interpreter.frame(&frame, wanted, kst_ms(hhmmss))
}

fn fill_at(interpreter: &mut Interpreter, wanted: &Wanted, hhmmss: &str, exchange: &str) -> Vec<MarketData> {
    let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0B", "item": "005930_AL", "values": {"20": hhmmss, "10": "+71200", "11": "+1200", "13": "5000", "15": "+5", "9081": exchange}}]}).to_string();
    interpreter.frame(&frame, wanted, kst_ms(hhmmss))
}

fn wanted_for(channels: &[FeedChannel]) -> Wanted {
    Wanted::from_demand(&channels.iter().map(|channel| demand("005930", *channel)).collect())
}

fn only_expected(hhmmss: &str) -> Vec<MarketData> {
    vec![MarketData::Expected { symbol: SymbolCode::parse("005930").unwrap(), state: contract::feed::ExpectedState { at_ms: kst_ms(hhmmss), price: 71_200, previous_close: 70_000 } }]
}

fn only_quotes(out: &[MarketData]) -> bool {
    !out.is_empty() && out.iter().all(|data| matches!(data, MarketData::Quote { .. }))
}

#[test]
fn an_expected_demand_gets_every_0h_price_at_any_hour_and_leaks_no_book_or_trades() {
    let wanted = wanted_for(&[FeedChannel::Quote, FeedChannel::Expected]);
    let mut interpreter = Interpreter::new();
    for hhmmss in ["081000", "083000", "085959", "090010"] {
        assert_eq!(expected_at(&mut interpreter, &wanted, hhmmss), only_expected(hhmmss), "{hhmmss}");
    }
    assert!(only_quotes(&fill_at(&mut interpreter, &wanted, "090020", "KRX")));
    for hhmmss in ["100001", "152000", "153010"] {
        assert_eq!(expected_at(&mut interpreter, &wanted, hhmmss), only_expected(hhmmss), "{hhmmss}");
    }
    assert!(only_quotes(&fill_at(&mut interpreter, &wanted, "153020", "KRX")));
    for hhmmss in ["153100", "153500"] {
        assert_eq!(expected_at(&mut interpreter, &wanted, hhmmss), only_expected(hhmmss), "{hhmmss}");
    }
}

#[test]
fn an_expected_only_demand_parses_0h_alone() {
    let wanted = wanted_for(&[FeedChannel::Expected]);
    let text = real(&[("0B", "005930_AL"), ("0D", "005930_AL"), ("0H", "005930_AL"), ("0H", "000660_AL")]);
    let picked: Vec<String> = wanted_entries(&text, &wanted).iter().map(|entry| format!("{}:{}", entry.kind, entry.item)).collect();
    assert_eq!(picked, vec!["0H:005930_AL"]);
}

#[test]
fn both_auctions_of_a_day_open_from_1000_to_1630_reach_an_expected_demand() {
    let wanted = wanted_for(&[FeedChannel::Quote, FeedChannel::Expected]);
    let mut interpreter = Interpreter::new();
    for hhmmss in ["093500", "095000", "095959"] {
        assert_eq!(expected_at(&mut interpreter, &wanted, hhmmss), only_expected(hhmmss), "{hhmmss}");
    }
    assert!(only_quotes(&fill_at(&mut interpreter, &wanted, "100020", "KRX")));
    for hhmmss in ["162000", "162500"] {
        assert_eq!(expected_at(&mut interpreter, &wanted, hhmmss), only_expected(hhmmss), "{hhmmss}");
    }
}

#[test]
fn an_expected_price_carries_the_previous_close_from_the_change_of_its_0h_frame() {
    let wanted = wanted_for(&[FeedChannel::Expected]);
    let mut interpreter = Interpreter::new();
    for (price, change, expected) in [("+71000", "+500", (71_000, 70_500)), ("-70000", "-500", (70_000, 70_500)), ("71000", "0", (71_000, 71_000)), ("+71000", "+71000", (71_000, 0)), ("+71000", "+72000", (71_000, 0))] {
        let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0H", "item": "005930_AL", "values": {"20": "085500", "10": price, "11": change, "13": "40"}}]}).to_string();
        let out = interpreter.frame(&frame, &wanted, kst_ms("085500"));
        let [MarketData::Expected { state, .. }] = out.as_slice() else { panic!("{price} {change}: {out:?}") };
        assert_eq!((state.price, state.previous_close), expected, "{price} {change}");
    }
}

#[test]
fn a_0h_frame_without_a_price_emits_no_expected_price() {
    let wanted = wanted_for(&[FeedChannel::Expected]);
    let mut interpreter = Interpreter::new();
    for price in ["0", "+0", "-0"] {
        let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0H", "item": "005930_AL", "values": {"20": "085500", "10": price, "11": "-70000", "13": "40"}}]}).to_string();
        assert_eq!(interpreter.frame(&frame, &wanted, kst_ms("085500")), Vec::<MarketData>::new(), "{price}");
    }
    assert_eq!(expected_at(&mut interpreter, &wanted, "085501"), only_expected("085501"));
}

#[test]
fn a_quote_only_demand_gets_no_expected_price() {
    let wanted = wanted_for(&[FeedChannel::Quote]);
    let mut interpreter = Interpreter::new();
    for hhmmss in ["085000", "090010", "095500", "152000", "153010", "162500"] {
        assert!(expected_at(&mut interpreter, &wanted, hhmmss).is_empty(), "{hhmmss}");
    }
}

#[test]
fn key_names_that_cannot_be_a_socket_file_are_refused() {
    assert!(is_valid_key_name("live-1"));
    assert!(is_valid_key_name(&"k".repeat(MAX_KEY_NAME_LEN)));
    assert!(!is_valid_key_name(&"k".repeat(MAX_KEY_NAME_LEN + 1)));
    assert!(!is_valid_key_name("../x"));
    assert!(!is_valid_key_name(""));
}

#[test]
fn interpreter_parse_counts_match_baseline_on_fixture() {
    let mut interpreter = Interpreter::new();
    let wanted = Wanted::from_demand(&BTreeSet::from([demand("005930", FeedChannel::Trades)]));
    let fixture = include_str!("../../../collector/tests/fixtures/tap_frames.jsonl");
    let lines: Vec<&str> = fixture.lines().collect();
    let mut recv_ms = 1_796_000_000_000i64;
    for line in &lines {
        let _ = interpreter.frame(line, &wanted, recv_ms);
        recv_ms += 1_000;
    }
    assert_eq!(interpreter.counts, TapParseCounts { envelope: 11, head: 13, value: 4, json_value: 0 });

    let mut single_wanted = Interpreter::new();
    let _ = single_wanted.frame(lines[0], &wanted, 1_796_000_000_000);
    assert_eq!(single_wanted.counts, TapParseCounts { envelope: 1, head: 3, value: 1, json_value: 0 });

    let mut single_unwanted = Interpreter::new();
    let _ = single_unwanted.frame(lines[2], &wanted, 1_796_000_000_000);
    assert_eq!(single_unwanted.counts, TapParseCounts { envelope: 1, head: 1, value: 0, json_value: 0 });
}

#[test]
fn borrowed_parse_real_fields_matches_parse_real_item_on_every_fixture_item() {
    use kiwoom_core::realtime::parse_real_item;

    let fixture = include_str!("../../../collector/tests/fixtures/tap_frames.jsonl");
    let mut checked = 0usize;
    for line in fixture.lines() {
        let Ok(envelope) = serde_json::from_str::<Envelope<'_>>(line) else {
            continue;
        };
        if envelope.trnm != "REAL" {
            continue;
        }
        for raw in envelope.data {
            let raw_text = raw.get();
            let value: serde_json::Value = serde_json::from_str(raw_text).unwrap();
            let expected = parse_real_item(&value).map_err(|err| err.to_string());
            let actual = match serde_json::from_str::<Entry<'_>>(raw_text) {
                Ok(entry) => match entry.values {
                    Some(raw_values) => match serde_json::from_str::<BorrowedValues<'_>>(raw_values.get()) {
                        Ok(values) => parse_real_fields(&entry.kind, &entry.item, &values).map_err(|err| err.to_string()),
                        Err(err) => Err(err.to_string()),
                    },
                    None => Err(format!("{} {}: values가 없습니다", entry.kind, entry.item)),
                },
                Err(err) => Err(err.to_string()),
            };
            match (expected, actual) {
                (Ok(exp), Ok(act)) => assert_eq!(format!("{act:?}"), format!("{exp:?}"), "{raw_text}"),
                (Err(_), Err(_)) => {}
                (exp, act) => panic!("mismatch for {raw_text}: expected={exp:?}, actual={act:?}"),
            }
            checked += 1;
        }
    }
    assert!(checked >= 10);
}

#[test]
fn interpreter_market_data_matches_golden_on_fixture() {
    let wanted = Wanted::from_demand(&BTreeSet::from([
        demand("005930", FeedChannel::Trades),
        demand("005930", FeedChannel::Bars),
        demand("005930", FeedChannel::Book),
        demand("005930", FeedChannel::Program),
        demand("005930", FeedChannel::Brokers),
        demand("000660", FeedChannel::Trades),
        demand("035420", FeedChannel::Trades),
        demand("IDX:001", FeedChannel::Index),
        DemandKey::vi(),
    ]));
    let mut interpreter = Interpreter::new();
    let fixture = include_str!("../../../collector/tests/fixtures/tap_frames.jsonl");
    let mut recv_ms = 1_796_000_000_000i64;
    let mut actual = Vec::new();
    for line in fixture.lines() {
        actual.extend(interpreter.frame(line, &wanted, recv_ms));
        recv_ms += 1_000;
    }
    let expected: Vec<MarketData> = serde_json::from_str(include_str!("../../tests/fixtures/tap_expected_market_data.json")).unwrap();
    assert_eq!(actual, expected);
}
