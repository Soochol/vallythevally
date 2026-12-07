use std::os::unix::fs::PermissionsExt;

use service_env::{bearer_matches, parse_env_file, parse_origin, read_private_file, same_secret};

#[test]
fn env_files_strip_quotes_skip_comments_and_keep_json_whole() {
    let values = parse_env_file("# 주석\nA = 1\nB=\"two words\"\nC='x'\nD={\"a\":\"b=c\"}\nnot a pair\n");
    assert_eq!(values.get("A").map(String::as_str), Some("1"));
    assert_eq!(values.get("B").map(String::as_str), Some("two words"));
    assert_eq!(values.get("C").map(String::as_str), Some("x"));
    assert_eq!(values.get("D").map(String::as_str), Some("{\"a\":\"b=c\"}"));
    assert_eq!(values.len(), 4);
}

#[test]
fn private_files_must_not_be_readable_by_others() {
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = dir.path().join("x.env");
    std::fs::write(&path, "A=1").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(read_private_file(&path).unwrap_err().contains("600"));
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).unwrap();
    assert_eq!(read_private_file(&path).unwrap().as_slice(), b"A=1");
}

#[test]
fn origins_are_bare_https_or_local_http() {
    for good in ["https://tikk.trading", "https://vault.tikk.trading:8443", "http://127.0.0.1:8790", "http://localhost:5173"] {
        assert_eq!(parse_origin(good).as_deref(), Some(good), "{good}");
    }
    for bad in ["http://tikk.trading", "https://tikk.trading/", "https://tikk.trading/app", "tikk.trading", "http://localhost.evil.example", "https://a@b.example", "https://TIKK.trading"] {
        assert_eq!(parse_origin(bad), None, "{bad}");
    }
}

#[test]
fn secrets_compare_whole_and_bearer_needs_the_prefix() {
    assert!(same_secret(b"abc", b"abc"));
    assert!(!same_secret(b"abc", b"abd"));
    assert!(!same_secret(b"abc", b"abcd"));
    assert!(bearer_matches(Some("Bearer token"), "token"));
    assert!(!bearer_matches(Some("token"), "token"));
    assert!(!bearer_matches(None, "token"));
}

#[test]
fn the_deployed_units_start_the_built_binaries_with_their_own_env_and_log_variables() {
    let units = [
        (include_str!("../../../deploy/multiuser/tikk-api.service"), "ExecStart=/opt/tikk/bin/tikk-api", "TIKK_API_ENV_FILE=%d/api.env", "TIKK_API_LOG="),
        (include_str!("../../../deploy/multiuser/tikk-feed@.service"), "ExecStart=/opt/tikk/bin/feed-hub", "TIKK_FEED_ENV_FILE=%d/feed.env", "TIKK_FEED_LOG="),
    ];
    for (unit, start, env, log) in units {
        assert!(unit.lines().any(|line| line == start), "{start}");
        assert!(unit.contains(env) && unit.contains(log) && !unit.contains("RUST_LOG"), "{start}");
    }
    assert!(include_str!("../../api/Cargo.toml").contains("name = \"tikk-api\""));
    assert!(include_str!("../../api/src/main.rs").contains("\"TIKK_API_LOG\""));
}

#[test]
fn api_env_example_disables_gateway_and_drops_retired_gateway_keys() {
    let raw = include_str!("../../../deploy/multiuser/api.env.example");
    let values = parse_env_file(raw);
    assert_eq!(values.get("TIKK_API_GATEWAY").map(String::as_str), Some("off"));
    assert!(!values.contains_key("TIKK_API_GATEWAY_INTERNAL_URL"));
    assert!(!values.contains_key("TIKK_API_INTERNAL_TOKEN"));
    assert!(!raw.contains("TIKK_GW_INTERNAL_TOKEN"));
}
