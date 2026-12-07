use api::settings::Settings;
use std::collections::HashMap;

fn values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DEV_MEMORY_STORE", "1"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ];
    base.iter().chain(extra).map(|(key, value)| (key.to_string(), value.to_string())).collect()
}

fn refusal(extra: &[(&str, &str)]) -> String {
    match Settings::from_values(&values(extra)) {
        Ok(_) => panic!("설정이 받아들여졌다: {extra:?}"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn the_operator_kiwoom_key_comes_as_a_pair_with_the_shared_folder() {
    let shared = ("TIKK_API_SHARED_DIR", "/srv/shared");
    let settings = Settings::from_values(&values(&[shared, ("TIKK_API_KIWOOM_APP_KEY", "app"), ("TIKK_API_KIWOOM_APP_SECRET", "hidden")])).unwrap();
    let key = settings.operator_kiwoom.expect("운영자 키");
    assert_eq!((key.app_key.expose(), key.app_secret.expose()), ("app", "hidden"));
    assert!(Settings::from_values(&values(&[shared])).unwrap().operator_kiwoom.is_none());
    assert!(refusal(&[shared, ("TIKK_API_KIWOOM_APP_KEY", "app")]).contains("TIKK_API_KIWOOM_APP_SECRET"));
    assert!(refusal(&[shared, ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]).contains("TIKK_API_KIWOOM_APP_KEY"));
    assert!(refusal(&[("TIKK_API_KIWOOM_APP_KEY", "app"), ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]).contains("TIKK_API_SHARED_DIR"));
}

#[test]
fn the_hoga_folders_are_absolute_and_come_with_the_shared_folder() {
    let shared = ("TIKK_API_SHARED_DIR", "/srv/shared");
    let settings = Settings::from_values(&values(&[shared, ("TIKK_API_HOGA_DIR", "/srv/hoga"), ("TIKK_API_HOGA_ARCHIVE_DIR", "/srv/parquet")])).unwrap();
    let reads = settings.shared_reads.expect("공용 읽기");
    assert_eq!((reads.hoga_dir.as_deref(), reads.archive_dir.as_deref()), (Some(std::path::Path::new("/srv/hoga")), Some(std::path::Path::new("/srv/parquet"))));
    let bare = Settings::from_values(&values(&[shared])).unwrap().shared_reads.expect("공용 읽기");
    assert_eq!((bare.hoga_dir, bare.archive_dir), (None, None));
    for name in ["TIKK_API_HOGA_DIR", "TIKK_API_HOGA_ARCHIVE_DIR"] {
        assert!(refusal(&[shared, (name, "relative/hoga")]).contains("절대 경로"), "{name}");
        assert!(refusal(&[(name, "/srv/hoga")]).contains("TIKK_API_SHARED_DIR"), "{name}");
    }
}

#[test]
fn the_gateway_internal_url_needs_the_internal_token_and_the_shared_folder() {
    assert!(Settings::from_values(&values(&[])).unwrap().gateway_internal_url.is_none());
    assert!(refusal(&[("TIKK_API_GATEWAY_INTERNAL_URL", "http://gw-{cell}:8443")]).contains("TIKK_API_GATEWAY_INTERNAL_URL"));
}

#[test]
fn the_internal_token_and_vault_origin_come_from_the_env_file_values() {
    const TOKEN: &str = "internal-token-internal-token-0123456789";
    let settings = Settings::from_values(&values(&[
        ("TIKK_API_SHARED_DIR", "/srv/shared"),
        ("TIKK_API_INTERNAL_TOKEN", TOKEN),
        ("TIKK_API_VAULT_ORIGIN", "https://vault.tikk.example"),
        ("TIKK_API_GATEWAY_INTERNAL_URL", "http://127.0.0.1:8791"),
    ]))
    .unwrap();
    assert_eq!(settings.config.internal_token.as_ref().map(|token| token.expose()), Some(TOKEN));
    assert_eq!(settings.config.vault_origin.as_deref(), Some("https://vault.tikk.example"));
    assert_eq!(settings.gateway_internal_url.as_deref(), Some("http://127.0.0.1:8791"));
}

#[test]
fn the_query_pool_socket_comes_with_the_shared_folder_and_replaces_the_operator_key() {
    let shared = ("TIKK_API_SHARED_DIR", "/srv/shared");
    let socket = ("TIKK_API_QUERY_SOCKET", "/run/vally/query.sock");
    let reads = Settings::from_values(&values(&[shared, socket])).unwrap().shared_reads.expect("공용 읽기");
    let query = reads.query.expect("조회 풀");
    assert_eq!((query.socket.as_path(), query.per_second, query.burst), (std::path::Path::new("/run/vally/query.sock"), 5, 20));
    let tuned = Settings::from_values(&values(&[shared, socket, ("TIKK_API_QUERY_PER_SECOND", "2"), ("TIKK_API_QUERY_BURST", "4")])).unwrap().shared_reads.unwrap().query.unwrap();
    assert_eq!((tuned.per_second, tuned.burst), (2, 4));
    assert!(Settings::from_values(&values(&[shared])).unwrap().shared_reads.unwrap().query.is_none());
    assert!(refusal(&[shared, socket, ("TIKK_API_KIWOOM_APP_KEY", "app"), ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]).contains("함께 쓰지 않습니다"));
    let secret_left = refusal(&[shared, socket, ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]);
    assert!(secret_left.contains("함께 쓰지 않습니다") && secret_left.contains("TIKK_API_KIWOOM_APP_SECRET"), "{secret_left}");
    assert!(refusal(&[shared, ("TIKK_API_QUERY_PER_SECOND", "2")]).contains("TIKK_API_QUERY_SOCKET"));
    assert!(refusal(&[shared, socket, ("TIKK_API_QUERY_BURST", "0")]).contains("1 이상"));
    assert!(refusal(&[shared, ("TIKK_API_QUERY_SOCKET", "relative.sock")]).contains("절대 경로"));
    assert!(refusal(&[socket]).contains("TIKK_API_SHARED_DIR"));
}

#[test]
fn catalog_editors_and_token_are_validated_at_startup() {
    use contract::ticket::AccountId;
    const INTERNAL: &str = "internal-token-internal-token-0123456789";
    const CATALOG: &str = "catalog-token-catalog-token-9876543210ab";
    let first = AccountId::from_bytes([1; 16]);
    let second = AccountId::from_bytes([2; 16]);
    let list = format!("{}, {}", first.to_base64url(), second.to_base64url());

    let bare = Settings::from_values(&values(&[])).unwrap();
    assert!(bare.config.catalog_editors.is_empty());
    assert!(bare.config.catalog_token.is_none());

    let settings = Settings::from_values(&values(&[
        ("TIKK_API_INTERNAL_TOKEN", INTERNAL),
        ("TIKK_API_CATALOG_TOKEN", CATALOG),
        ("TIKK_API_CATALOG_EDITORS", &list),
    ]))
    .unwrap();
    assert_eq!(settings.config.catalog_editors.len(), 2);
    assert!(settings.config.catalog_editors.contains(&first));
    assert!(settings.config.catalog_editors.contains(&second));
    assert_eq!(settings.config.catalog_token.as_ref().map(|token| token.expose()), Some(CATALOG));

    assert!(refusal(&[("TIKK_API_CATALOG_EDITORS", "not-an-account")]).contains("TIKK_API_CATALOG_EDITORS"));
    assert!(refusal(&[("TIKK_API_CATALOG_EDITORS", &format!("{},", first.to_base64url()))]).contains("TIKK_API_CATALOG_EDITORS"));
    assert!(refusal(&[("TIKK_API_CATALOG_TOKEN", "too-short")]).contains("32자"));
    assert!(refusal(&[("TIKK_API_INTERNAL_TOKEN", INTERNAL), ("TIKK_API_CATALOG_TOKEN", INTERNAL)]).contains("TIKK_API_CATALOG_TOKEN"));
}

#[test]
fn api_env_example_parses_with_gateway_disabled_and_no_gateway_client() {
    let mut parsed = api::settings::parse_env_file(include_str!("../../../deploy/multiuser/api.env.example"));
    parsed.insert("TIKK_API_TICKET_SEED".to_owned(), "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_owned());
    parsed.insert("TIKK_API_CATALOG_EDITORS".to_owned(), String::new());
    parsed.insert("TIKK_API_CATALOG_TOKEN".to_owned(), "catalog-token-catalog-token-9876543210ab".to_owned());
    parsed.insert("TIKK_API_ANTHROPIC_API_KEY".to_owned(), "test-anthropic-key".to_owned());
    let settings = Settings::from_values(&parsed).unwrap();
    assert_eq!(settings.config.gateway_tickets, api::config::GatewayTickets::Off);
    assert_eq!(settings.scheduled_runs, api::settings::ScheduledRuns::Off);
    assert!(settings.gateway_internal_url.is_none());
    assert!(settings.config.internal_token.is_none());
    assert!(api::accumulate::gateway_from_settings(&settings).unwrap().is_none());

    let leftover = Settings::from_values(&values(&[
        ("TIKK_API_SHARED_DIR", "/srv/shared"),
        ("TIKK_API_INTERNAL_TOKEN", "internal-token-internal-token-0123456789"),
        ("TIKK_API_GATEWAY_INTERNAL_URL", "http://127.0.0.1:8791"),
        ("TIKK_API_GATEWAY", "off"),
    ]))
    .unwrap();
    assert!(api::accumulate::gateway_from_settings(&leftover).unwrap().is_none());
}
