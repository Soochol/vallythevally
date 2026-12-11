use tikk_server::edge::headers::{golden_lines, golden_text};

const GOLDEN: &str = include_str!("../src/edge/golden/headers.tsv");
const GOLDEN_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/edge/golden/headers.tsv");

#[test]
fn the_policies_match_the_golden_file_the_web_test_compares_byte_for_byte() {
    if std::env::var_os("TIKK_EDGE_WRITE_GOLDEN").is_some() {
        std::fs::write(GOLDEN_PATH, golden_text()).unwrap();
        return;
    }
    assert_eq!(golden_text(), GOLDEN, "edge가 만드는 정책이 달라졌다. 의도한 변경이면 TIKK_EDGE_WRITE_GOLDEN=1로 이 시험을 한 번 돌려 파일을 다시 쓰고 web/src/vault/headers.ts도 맞춘다");
}

#[test]
fn every_policy_names_the_directives_the_browser_needs() {
    let lines = golden_lines();
    let policy = |name: &str| lines.iter().find(|(key, _)| *key == name).unwrap().1.clone();
    for name in ["vaultDocumentWeb", "vaultDocumentApp", "vaultWorkerWeb", "vaultWorkerApp"] {
        assert!(policy(name).starts_with("default-src 'none'"), "{name}");
    }
    assert!(!policy("vaultDocumentWeb").contains("127.0.0.1"));
    assert!(!policy("vaultWorkerWeb").contains("127.0.0.1"));
    assert!(policy("vaultDocumentApp").contains("http://127.0.0.1:* ws://127.0.0.1:*"));
    assert!(policy("app").contains("connect-src 'self' wss://rt.tikk.trading"));
    assert!(policy("app").ends_with("frame-src https://vault.tikk.trading"));
    assert!(!policy("app").contains("require-trusted-types-for"));
}
