#[test]
fn the_core_sources_use_no_runtime_clock_io_or_secret_text() {
    let sources = [
        ("lib.rs", include_str!("../../src/lib.rs")),
        ("account.rs", include_str!("../../src/account.rs")),
        ("api_id.rs", include_str!("../../src/api_id.rs")),
        ("auth.rs", include_str!("../../src/auth.rs")),
        ("classify.rs", include_str!("../../src/classify.rs")),
        ("error.rs", include_str!("../../src/error.rs")),
        ("order.rs", include_str!("../../src/order.rs")),
        ("query.rs", include_str!("../../src/query.rs")),
        ("wire.rs", include_str!("../../src/wire.rs")),
        ("ws.rs", include_str!("../../src/ws.rs")),
    ];
    for (name, source) in sources {
        let production = source.split("#[cfg(test)]").next().unwrap();
        for banned in ["tokio", "reqwest", "Instant", "SystemTime", "std::fs", "std::env", "println!", "eprintln!", "dbg!", "SecretText", "Secret<", "app_secret"] {
            assert!(!production.contains(banned), "{name}: {banned}");
        }
        if name != "auth.rs" {
            assert!(!production.contains("access_token"), "{name}: access_token");
        }
    }
}
