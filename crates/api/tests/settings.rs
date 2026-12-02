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
