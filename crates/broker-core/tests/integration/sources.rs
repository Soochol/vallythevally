#[test]
fn the_core_sources_use_no_runtime_clock_io_or_secret_text() {
    let sources = [
        include_str!("../../src/lib.rs"),
        include_str!("../../src/capability.rs"),
        include_str!("../../src/health.rs"),
        include_str!("../../src/judge.rs"),
        include_str!("../../src/ledger.rs"),
        include_str!("../../src/limit.rs"),
        include_str!("../../src/seats.rs"),
    ];
    for source in sources {
        let production = source.split("#[cfg(test)]").next().unwrap();
        for banned in ["tokio", "reqwest", "Instant", "SystemTime", "std::fs", "std::env", "println!", "eprintln!", "dbg!", "SecretText", "access_token", "app_secret"] {
            assert!(!production.contains(banned), "{banned}");
        }
    }
}
