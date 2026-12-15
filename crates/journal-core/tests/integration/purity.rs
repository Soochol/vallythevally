use std::path::Path;

#[test]
fn journal_core_has_no_io_or_runtime_dependencies_in_source_or_manifest() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let manifest = std::fs::read_to_string(manifest_dir.join("Cargo.toml")).unwrap();
    for forbidden in ["tokio", "reqwest", "sqlx", "duckdb"] {
        assert!(!manifest.contains(forbidden), "Cargo.toml에 금지 의존 `{forbidden}`이 있습니다");
    }
    let src_dir = manifest_dir.join("src");
    for entry in std::fs::read_dir(&src_dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|s| s.to_str()) != Some("rs") {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        for forbidden in ["tokio", "reqwest", "Instant", "std::fs", "std::env"] {
            assert!(!text.contains(forbidden), "{}에 금지 심볼 `{forbidden}`이 있습니다", path.display());
        }
    }
}
