use journal_core::forensics::InstrumentKind;

#[test]
fn every_symbol_kind_the_server_sends_is_accepted() {
    for kind in ["index", "common", "preferred", "etf", "reit", "etn", "infrastructure", "mutualFund"] {
        let parsed = serde_json::from_value::<InstrumentKind>(serde_json::Value::String(kind.to_owned()));
        assert!(parsed.is_ok(), "{kind}: {parsed:?}");
    }
}
