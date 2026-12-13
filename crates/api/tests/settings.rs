use api::settings::{Settings, StoreSetting};
use api::store::GroupCommit;
use std::collections::HashMap;
use std::time::Duration;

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

fn database(extra: &[(&str, &str)]) -> Result<StoreSetting, String> {
    let mut values = values(&[]);
    values.remove("TIKK_API_DEV_MEMORY_STORE");
    values.extend(extra.iter().map(|(key, value)| (key.to_string(), value.to_string())));
    Settings::from_values(&values).map(|settings| settings.store).map_err(|error| error.to_string())
}

#[test]
fn exactly_one_store_is_chosen_and_the_database_file_is_absolute() {
    let path = ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db");
    assert!(matches!(database(&[path]), Ok(StoreSetting::Sqlite { path, .. }) if path == std::path::Path::new("/var/lib/tikk-api/api.db")));
    assert!(matches!(database(&[("TIKK_API_DEV_MEMORY_STORE", "1")]), Ok(StoreSetting::Memory)));
    for both in [&[path, ("TIKK_API_DEV_MEMORY_STORE", "1")][..], &[]] {
        assert!(database(both).err().expect("하나가 아니면 거절한다").contains("TIKK_API_DB_PATH"), "{both:?}");
    }
    assert!(database(&[("TIKK_API_DB_PATH", "api.db")]).err().expect("상대 경로").contains("절대 경로"));
}

#[test]
fn retired_database_url_is_refused_alone_and_alongside_other_store_settings_without_echoing_its_value() {
    let secret_url = "postgres://tikk:super-secret-pg-password@127.0.0.1:5432/tikk";
    for extra in [
        &[("TIKK_API_DATABASE_URL", secret_url)][..],
        &[("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"), ("TIKK_API_DATABASE_URL", secret_url)],
        &[("TIKK_API_DEV_MEMORY_STORE", "1"), ("TIKK_API_DATABASE_URL", secret_url)],
        &[("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"), ("TIKK_API_DATABASE_URL", "")],
    ] {
        let error = database(extra).err().expect("퇴역한 Postgres 주소는 거절한다");
        assert!(error.contains("TIKK_API_DATABASE_URL"), "{error}");
        assert!(!error.contains("super-secret-pg-password") && !error.contains("postgres://"), "{error}");
    }
}

#[test]
fn group_commit_is_on_by_default_and_only_the_database_file_takes_its_knobs() {
    let path = ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db");
    let chosen = |extra: &[(&str, &str)]| match database(&[&[path], extra].concat()) {
        Ok(StoreSetting::Sqlite { group_commit, .. }) => Ok(group_commit),
        Ok(_) => panic!("파일 저장소여야 한다"),
        Err(error) => Err(error),
    };
    let on = |millis| GroupCommit::On { wait: Duration::from_millis(millis) };
    assert_eq!(chosen(&[]), Ok(on(0)));
    assert_eq!(chosen(&[("TIKK_API_DB_GROUP_COMMIT", "on"), ("TIKK_API_DB_GROUP_WAIT_MS", "2")]), Ok(on(2)));
    assert_eq!(chosen(&[("TIKK_API_DB_GROUP_COMMIT", "off")]), Ok(GroupCommit::Off));
    for bad in [&[("TIKK_API_DB_GROUP_COMMIT", "yes")][..], &[("TIKK_API_DB_GROUP_WAIT_MS", "21")], &[("TIKK_API_DB_GROUP_WAIT_MS", "-1")], &[("TIKK_API_DB_GROUP_COMMIT", "off"), ("TIKK_API_DB_GROUP_WAIT_MS", "1")]] {
        assert!(chosen(bad).is_err(), "{bad:?}");
    }
    for name in ["TIKK_API_DB_GROUP_COMMIT", "TIKK_API_DB_GROUP_WAIT_MS"] {
        assert!(refusal(&[(name, "1")]).contains("TIKK_API_DB_PATH"), "{name}");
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
    assert_eq!((query.socket.as_path(), query.per_second, query.burst), (std::path::Path::new("/run/vally/query.sock"), 20, 120));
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
    parsed.insert("TIKK_API_INTERNAL_TOKEN".to_owned(), "internal-token-internal-token-0123456789".to_owned());
    parsed.insert("TIKK_API_CATALOG_EDITORS".to_owned(), String::new());
    parsed.insert("TIKK_API_CATALOG_TOKEN".to_owned(), "catalog-token-catalog-token-9876543210ab".to_owned());
    parsed.insert("TIKK_API_ANTHROPIC_API_KEY".to_owned(), "test-anthropic-key".to_owned());
    let settings = Settings::from_values(&parsed).unwrap();
    assert_eq!(settings.config.gateway_tickets, api::config::GatewayTickets::Off);
    assert_eq!(settings.scheduled_runs, api::settings::ScheduledRuns::Off);
    assert!(settings.gateway_internal_url.is_none());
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

#[test]
fn max_accounts_of_a_hundred_or_more_needs_legal_ready_at_startup() {
    assert!(refusal(&[("TIKK_API_MAX_ACCOUNTS", "100")]).contains("TIKK_API_LEGAL_READY"));
    assert!(refusal(&[("TIKK_API_MAX_ACCOUNTS", "250"), ("TIKK_API_LEGAL_READY", "0")]).contains("TIKK_API_LEGAL_READY"));
    assert_eq!(Settings::from_values(&values(&[("TIKK_API_MAX_ACCOUNTS", "99")])).unwrap().config.max_accounts, 99);
    assert_eq!(Settings::from_values(&values(&[("TIKK_API_MAX_ACCOUNTS", "250"), ("TIKK_API_LEGAL_READY", "1")])).unwrap().config.max_accounts, 250);
}

#[tokio::test]
async fn stored_max_accounts_of_a_hundred_or_more_needs_legal_ready_at_startup() {
    let store = api::store::Store::memory();
    store
        .set_signup_settings(api::store::SignupSettings { gate: api::store::SignupGate::Open, max_accounts: Some(150) }, 1)
        .await
        .unwrap();
    let unready = Settings::from_values(&values(&[("TIKK_API_MAX_ACCOUNTS", "50"), ("TIKK_API_LEGAL_READY", "0")])).unwrap();
    assert!(unready.check_stored_signup(&store).await.unwrap_err().to_string().contains("TIKK_API_LEGAL_READY"));
    let ready = Settings::from_values(&values(&[("TIKK_API_MAX_ACCOUNTS", "50"), ("TIKK_API_LEGAL_READY", "1")])).unwrap();
    ready.check_stored_signup(&store).await.unwrap();
    store
        .set_signup_settings(api::store::SignupSettings { gate: api::store::SignupGate::Open, max_accounts: Some(99) }, 2)
        .await
        .unwrap();
    unready.check_stored_signup(&store).await.unwrap();
}
