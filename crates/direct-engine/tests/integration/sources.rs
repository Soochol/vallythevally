const SOURCES: [&str; 20] = [
    include_str!("../../src/lib.rs"),
    include_str!("../../src/call.rs"),
    include_str!("../../src/command.rs"),
    include_str!("../../src/engine/mod.rs"),
    include_str!("../../src/engine/credit_sell.rs"),
    include_str!("../../src/engine/history.rs"),
    include_str!("../../src/engine/key.rs"),
    include_str!("../../src/engine/lifecycle.rs"),
    include_str!("../../src/engine/market_rest/mod.rs"),
    include_str!("../../src/engine/market_rest/bars.rs"),
    include_str!("../../src/engine/market_rest/history.rs"),
    include_str!("../../src/engine/market_rest/intraday.rs"),
    include_str!("../../src/engine/orders.rs"),
    include_str!("../../src/engine/origin.rs"),
    include_str!("../../src/engine/reads.rs"),
    include_str!("../../src/engine/reconcile.rs"),
    include_str!("../../src/engine/view.rs"),
    include_str!("../../src/event.rs"),
    include_str!("../../src/input.rs"),
    include_str!("../../src/market.rs"),
];

#[test]
fn the_engine_sources_use_no_runtime_clock_io_or_trait_object() {
    for source in SOURCES {
        let production = source.split("#[cfg(test)]").next().unwrap();
        for banned in ["tokio", "reqwest", "Instant", "SystemTime", "std::fs", "std::env", "println!", "eprintln!", "dbg!", "dyn "] {
            assert!(!production.contains(banned), "{banned}");
        }
    }
}

#[test]
fn the_events_that_leave_the_engine_have_no_secret_field() {
    let event = include_str!("../../src/event.rs");
    for banned in ["SecretText", "Secret<", "token", "app_key", "app_secret", "BrokerKey "] {
        assert!(!event.contains(banned), "{banned}");
    }
}
