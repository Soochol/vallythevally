#[test]
fn the_core_sources_use_no_runtime_clock_io_or_secret_text() {
    let sources = [
        include_str!("../../src/lib.rs"),
        include_str!("../../src/account.rs"),
        include_str!("../../src/api_id.rs"),
        include_str!("../../src/classify.rs"),
        include_str!("../../src/error/mod.rs"),
        include_str!("../../src/error/table.rs"),
        include_str!("../../src/error/judge.rs"),
        include_str!("../../src/order.rs"),
        include_str!("../../src/realtime/mod.rs"),
        include_str!("../../src/realtime/parse.rs"),
        include_str!("../../src/realtime/market_data.rs"),
        include_str!("../../src/transport.rs"),
        include_str!("../../src/wire.rs"),
        include_str!("../../src/ws.rs"),
    ];
    for source in sources {
        let production = source.split("#[cfg(test)]").next().unwrap();
        for banned in ["tokio", "reqwest", "Instant", "SystemTime", "std::fs", "std::env", "println!", "eprintln!", "dbg!", "SecretText", "Secret<", "access_token", "app_secret"] {
            assert!(!production.contains(banned), "{banned}");
        }
    }
}
