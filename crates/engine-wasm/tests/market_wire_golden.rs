use contract::ingest::MarketData;
use engine_wasm::market_wire::BatchEncoder;

#[test]
fn encoded_fixture_matches_ts_golden_bytes() {
    let items: Vec<MarketData> = serde_json::from_str(include_str!("fixtures/market_wire_v3.json")).unwrap();
    let expected = include_bytes!("fixtures/market_wire_v3.bin");
    let mut encoder = BatchEncoder::new();
    for item in &items {
        encoder.push(item);
    }
    let batch = encoder.finish();
    assert_eq!(batch.skipped, 0);
    assert_eq!(batch.bytes.as_deref(), Some(expected.as_slice()));
}
