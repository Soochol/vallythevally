use super::*;

pub(super) const KEY: &str = "FAKE-APPKEY-cfg-1111";
pub(super) const SECRET: &str = "FAKE-SECRET-cfg-2222";

pub(super) const REAL: [(&str, &str); 2] = [("VALLY_KIWOOM_BASE_URL", "https://api.kiwoom.com"), ("VALLY_KIWOOM_WS_URL", "wss://api.kiwoom.com:10000/api/dostk/websocket")];

pub(super) fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

pub(super) fn lock() -> Result<PathBuf, ConfigError> {
    Ok(PathBuf::from("/nonexistent/test.lock"))
}

pub(super) fn token() -> Result<PathBuf, ConfigError> {
    Ok(PathBuf::from("/nonexistent/token.json"))
}

pub(super) fn key() -> Result<PathBuf, ConfigError> {
    Ok(PathBuf::from("/nonexistent/kiwoom-key.json"))
}

#[test]
fn ai_settings_default_to_the_approved_model_and_limits_and_keep_the_operator_key_out_of_debug_output() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    let assist = &config.assist;
    assert!(assist.key.is_none());
    assert_eq!((assist.model.as_str(), assist.base_url.as_str(), assist.fallbacks, assist.max_output, assist.min_interval_secs), ("claude-haiku-5-5", "https://api.anthropic.com", false, 4_000, 5));
    assert_eq!((assist.attempt_timeout_secs, assist.request_deadline_secs), (40, 90));
    assert_eq!(assist.limits, crate::script_assist::usage::AssistLimits { day_calls: 30, month_calls: 300, day_tokens: 300_000, month_tokens: 3_000_000 });
    let mut process = vars(&REAL);
    process.extend(vars(&[("ANTHROPIC_API_KEY", "FAKE-anthropic-cfg"), ("VALLY_LLM_MODEL", "claude-haiku-5-5"), ("VALLY_LLM_DAY_CALLS", "10"), ("VALLY_LLM_MONTH_TOKENS", "1_000_000"), ("VALLY_LLM_FALLBACKS", "off")]));
    let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!((config.assist.model.as_str(), config.assist.limits.day_calls, config.assist.limits.month_tokens, config.assist.fallbacks), ("claude-haiku-5-5", 10, 1_000_000, false));
    assert_eq!(config.assist.key.as_ref().map(|k| k.expose().as_str()), Some("FAKE-anthropic-cfg"));
    assert!(!format!("{config:?}").contains("FAKE-anthropic-cfg"));
    let mut sonnet = vars(&REAL);
    sonnet.extend(vars(&[("VALLY_LLM_MODEL", "claude-sonnet-5-5")]));
    let (config, _) = Config::from_vars(file.clone(), sonnet, lock, token, key).unwrap();
    assert!(config.assist.fallbacks, "fallback을 지원하는 모델은 기본으로 켠다");
    for (name, value) in [
        ("VALLY_LLM_BASE_URL", "https://example.com"),
        ("VALLY_LLM_DAY_CALLS", "-1"),
        ("VALLY_LLM_MAX_OUTPUT", "0"),
        ("VALLY_LLM_FALLBACKS", "maybe"),
        ("VALLY_LLM_FALLBACKS", "default"),
        ("VALLY_LLM_MODEL", "a b"),
        ("VALLY_LLM_MODEL", "claude-mystery-9"),
        ("VALLY_LLM_ATTEMPT_TIMEOUT_SECS", "4"),
        ("VALLY_LLM_REQUEST_DEADLINE_SECS", "96"),
        ("VALLY_LLM_REQUEST_DEADLINE_SECS", "30"),
    ] {
        let mut process = vars(&REAL);
        process.insert(name.into(), value.into());
        assert!(Config::from_vars(file.clone(), process, lock, token, key).is_err(), "{name}={value}");
    }
}

#[test]
fn a_fake_clock_never_runs_against_the_real_ai_server() {
    let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1"), ("VALLY_CLOCK_START", "20261109090000"), ("ANTHROPIC_API_KEY", "FAKE-anthropic-cfg")];
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let refused = Config::from_vars(file.clone(), vars(&loopback), lock, token, key).unwrap_err();
    assert!(refused.0.contains("VALLY_CLOCK_START는 실제 AI 서버와 함께 쓸 수 없습니다"), "{refused}");
    let mut process = vars(&loopback);
    process.insert("VALLY_LLM_BASE_URL".into(), "http://127.0.0.1:9/".into());
    let (config, _) = Config::from_vars(file, process, lock, token, key).unwrap();
    assert_eq!(config.assist.base_url, "http://127.0.0.1:9");
}

#[test]
fn etf_collection_defaults_to_the_real_source_beside_the_user_db_and_accepts_only_loopback_overrides() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.naver_base_url, "https://stock.naver.com");
    assert!(config.etf_collect);
    assert_eq!(config.etf_pdf_dir, PathBuf::from("isolated/etf-pdf"));
    let mut process = vars(&REAL);
    process.insert("VALLY_ETF_COLLECT".into(), "off".into());
    process.insert("VALLY_NAVER_BASE_URL".into(), "http://127.0.0.1:19/".into());
    process.insert("VALLY_ETF_PDF_DIR".into(), "elsewhere/pdf".into());
    let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert!(!config.etf_collect);
    assert_eq!((config.naver_base_url.as_str(), config.etf_pdf_dir), ("http://127.0.0.1:19", PathBuf::from("elsewhere/pdf")));
    let mut bad_collect = vars(&REAL);
    bad_collect.insert("VALLY_ETF_COLLECT".into(), "yes".into());
    assert!(Config::from_vars(file.clone(), bad_collect, lock, token, key).is_err());
    for endpoint in ["https://example.com", "https://stock.naver.com.evil.test", "http://stock.naver.com"] {
        let mut process = vars(&REAL);
        process.insert("VALLY_NAVER_BASE_URL".into(), endpoint.into());
        assert!(Config::from_vars(file.clone(), process, lock, token, key).is_err(), "{endpoint}");
    }
}

#[test]
fn etf_shares_config_masks_api_key_validates_endpoint_and_bounds_backfill_days() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert!(config.krx_api_key.is_none());
    assert_eq!(config.krx_base_url, "https://data-dbg.krx.co.kr");
    assert_eq!(config.etf_shares_dir, PathBuf::from("isolated/etf-shares"));
    assert_eq!(config.etf_shares_backfill_days, 60);

    let mut process = vars(&REAL);
    process.insert("VALLY_KRX_API_KEY".into(), "krx-secret-value-123".into());
    process.insert("VALLY_KRX_BASE_URL".into(), "http://127.0.0.1:29/".into());
    process.insert("VALLY_ETF_SHARES_DIR".into(), "elsewhere/shares".into());
    process.insert("VALLY_ETF_SHARES_BACKFILL_DAYS".into(), "120".into());
    let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.krx_api_key.as_ref().map(|s| s.expose().as_str()), Some("krx-secret-value-123"));
    assert!(!format!("{config:?}").contains("krx-secret-value-123"));
    assert_eq!(config.krx_base_url, "http://127.0.0.1:29");
    assert_eq!(config.etf_shares_dir, PathBuf::from("elsewhere/shares"));
    assert_eq!(config.etf_shares_backfill_days, 120);

    for bad_days in ["0", "251", "abc"] {
        let mut process = vars(&REAL);
        process.insert("VALLY_ETF_SHARES_BACKFILL_DAYS".into(), bad_days.into());
        assert!(Config::from_vars(file.clone(), process, lock, token, key).is_err(), "{bad_days}");
    }
    for endpoint in ["https://example.com", "http://data-dbg.krx.co.kr", "https://data-dbg.krx.co.kr.evil.test"] {
        let mut process = vars(&REAL);
        process.insert("VALLY_KRX_BASE_URL".into(), endpoint.into());
        assert!(Config::from_vars(file.clone(), process, lock, token, key).is_err(), "{endpoint}");
    }
}

#[test]
fn the_kis_master_source_defaults_to_the_public_download_host_and_accepts_only_loopback_overrides() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(config.kis_master_base_url, KIS_MASTER_BASE_URL);
    let mut process = vars(&REAL);
    process.insert("VALLY_KIS_MASTER_BASE_URL".into(), "http://127.0.0.1:23/".into());
    let (config, _) = Config::from_vars(file.clone(), process, lock, token, key).unwrap();
    assert_eq!(config.kis_master_base_url, "http://127.0.0.1:23");
    for endpoint in ["https://example.com", "http://new.real.download.dws.co.kr", "https://new.real.download.dws.co.kr.evil.test"] {
        let mut process = vars(&REAL);
        process.insert("VALLY_KIS_MASTER_BASE_URL".into(), endpoint.into());
        assert!(Config::from_vars(file.clone(), process, lock, token, key).is_err(), "{endpoint}");
        assert_eq!(resolve_kis_master_base_url(Some(endpoint.into())), KIS_MASTER_BASE_URL);
    }
    assert_eq!(resolve_kis_master_base_url(None), KIS_MASTER_BASE_URL);
    assert_eq!(resolve_kis_master_base_url(Some(String::new())), KIS_MASTER_BASE_URL);
    assert_eq!(resolve_kis_master_base_url(Some("http://127.0.0.1:23/".into())), "http://127.0.0.1:23");
}

#[test]
fn shared_data_is_off_without_directory_and_needs_absolute_path() {
    let file = BTreeMap::new();
    let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(config.shared_data, None);
    let mut process = vars(&REAL);
    process.insert("VALLY_SHARED_DATA_DIR".into(), "/srv/shared".into());
    let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    let settings = config.shared_data.unwrap();
    assert_eq!((settings.dir, settings.poll), (PathBuf::from("/srv/shared"), Duration::from_millis(1000)));
    process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), "250".into());
    assert_eq!(Config::from_vars(file.clone(), process.clone(), lock, token, key).unwrap().0.shared_data.unwrap().poll, Duration::from_millis(250));
    for bad in ["0", "abc"] {
        process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), bad.into());
        assert!(Config::from_vars(file.clone(), process.clone(), lock, token, key).is_err(), "{bad}");
    }
    process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), "250".into());
    process.insert("VALLY_SHARED_DATA_DIR".into(), "relative/shared".into());
    assert!(Config::from_vars(file, process, lock, token, key).is_err());
}

#[test]
fn hoga_data_dir_is_off_without_directory_and_needs_absolute_path() {
    let file = BTreeMap::new();
    let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(config.hoga_data_dir, None);
    let mut process = vars(&REAL);
    process.insert("VALLY_HOGA_DATA_DIR".into(), "/srv/hoga".into());
    let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.hoga_data_dir, Some(PathBuf::from("/srv/hoga")));
    process.insert("VALLY_HOGA_DATA_DIR".into(), "relative/hoga".into());
    assert!(Config::from_vars(file, process, lock, token, key).is_err());
}

#[test]
fn hoga_archive_dir_is_off_without_directory_and_needs_absolute_path() {
    let file = BTreeMap::new();
    let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(config.hoga_archive_dir, None);
    let mut process = vars(&REAL);
    process.insert("VALLY_HOGA_ARCHIVE_DIR".into(), "/srv/hoga-archive".into());
    let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.hoga_archive_dir, Some(PathBuf::from("/srv/hoga-archive")));
    process.insert("VALLY_HOGA_ARCHIVE_DIR".into(), "relative/archive".into());
    assert!(Config::from_vars(file, process, lock, token, key).is_err());
}

#[test]
fn retired_financial_keys_still_start_with_one_warning_that_names_no_value() {
    let file = vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_DB_PATH", "isolated/user.db"), ("OPENDART_API_KEY", "file-dart-secret")]);
    let mut process = vars(&REAL);
    process.insert("OPENDART_API_KEY".into(), "process-dart-secret".into());
    process.insert("VALLY_FINANCIAL_AUTOMATIC".into(), "off".into());
    process.insert("VALLY_DART_BASE_URL".into(), "https://example.com".into());
    let (config, warnings) = Config::from_vars(file, process, lock, token, key).unwrap();
    let [warning] = warnings.as_slice() else { panic!("{warnings:?}") };
    assert!(warning.contains("OPENDART_API_KEY") && warning.contains("VALLY_FINANCIAL_AUTOMATIC") && warning.contains("VALLY_DART_BASE_URL") && warning.contains("collector financials"));
    assert!(!warning.contains("dart-secret") && !warning.contains("example.com") && !warning.contains("unknown"));
    assert_eq!(config.financial_db_path, PathBuf::from("isolated/financials.db"));
    assert_eq!(config.market_samples_dir, PathBuf::from("isolated/market-samples"));
    assert_eq!(config.kiwoom_themes_dir, PathBuf::from("isolated/kiwoom-themes"));
    assert_eq!(config.whales_dir, PathBuf::from("isolated/whales"));
    assert!(!format!("{config:?}").contains("dart-secret"));
}

#[test]
fn whales_dir_env_overrides_default_beside_db_path() {
    let file = vars(&[
        ("VALLY_KIWOOM_APP_KEY", KEY),
        ("VALLY_KIWOOM_APP_SECRET", SECRET),
        ("VALLY_DB_PATH", "isolated/user.db"),
        ("VALLY_WHALES_DIR", "custom/whales-store"),
    ]);
    let (config, warnings) = Config::from_vars(file, vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.whales_dir, PathBuf::from("custom/whales-store"));
}

#[test]
fn a_config_without_retired_financial_keys_has_no_warning() {
    let (_, warnings) = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
}

#[test]
fn secret_never_prints_its_value() {
    let s = Secret::new(KEY.to_owned());
    assert_eq!(format!("{s:?}"), "[가림]");
    assert_eq!(format!("{s}"), "[가림]");
    assert_eq!(s.expose(), KEY);
}

#[test]
fn config_debug_hides_keys() {
    let (c, _) = Config::from_vars(
        vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]),
        vars(&REAL),
        lock,
        token,
        key,
    )
    .unwrap();
    let dbg = format!("{c:?} {c:#?}");
    assert!(!dbg.contains(KEY) && !dbg.contains(SECRET), "{dbg}");
    assert!(dbg.contains("[가림]"));
}

#[test]
fn process_overrides_file_and_defaults_apply() {
    let (c, warnings) = Config::from_vars(
        vars(&[("VALLY_KIWOOM_APP_KEY", "file"), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_BIND", "127.0.0.1:9")]),
        vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5/"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")]),
        lock,
        token,
        key,
    )
    .unwrap();
    assert!(warnings.is_empty());
    assert_eq!(c.kiwoom_credentials.as_ref().unwrap().app_key.expose(), KEY);
    assert_eq!(c.kiwoom_base_url, "http://127.0.0.1:5");
    assert_eq!(c.bind.socket_addr().port(), 9);
    assert_eq!(c.static_dir, PathBuf::from("web/dist"));
    assert_eq!(c.db_path, PathBuf::from("data/vally.db"));
    assert_eq!(c.screener_db_path, PathBuf::from("data/screener.duckdb"));
    assert!(c.screener_update_on_start, "서버를 켤 때 뒤처진 스크리너 저장소를 채우는 것이 기본이다");
    assert_eq!(c.log_filter, "info");
    assert_eq!(c.lock_path, PathBuf::from("/nonexistent/test.lock"));
    assert_eq!(c.token_path, PathBuf::from("/nonexistent/token.json"));
    assert_eq!(c.kiwoom_key_path, PathBuf::from("/nonexistent/kiwoom-key.json"));

    let (c, _) = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(c.bind.socket_addr(), "127.0.0.1:8080".parse().unwrap());
}

#[test]
fn kiwoom_keys_are_optional_but_never_half_given_and_unknown_keys_warn() {
    let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(pairs), BTreeMap::new(), lock, token, key);
    assert!(start(&[("VALLY_KIWOOM_APP_KEY", KEY)]).is_err(), "앱키만");
    assert!(start(&[("VALLY_KIWOOM_APP_SECRET", SECRET)]).is_err(), "시크릿만");
    assert!(start(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", "")]).is_err(), "빈 시크릿");
    assert!(start(&[]).unwrap().0.kiwoom_credentials.is_none(), "키 없이 켜진다");
    let (c, _) = start(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]).unwrap();
    assert_eq!(c.kiwoom_credentials.unwrap().app_secret.expose(), SECRET);
    let (_, warnings) = Config::from_vars(
        vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_BIDN", "x")]),
        vars(&REAL),
        lock,
        token,
        key,
    )
    .unwrap();
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("VALLY_BIDN"));
}

#[test]
fn kiwoom_urls_must_both_be_official_or_both_loopback() {
    let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
    let rest = ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5");
    let ws = ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket");
    let start = |extra: &[(&str, &str)]| Config::from_vars(vars(&keys), vars(extra), lock, token, key);
    let (c, _) = start(&[]).expect("둘 다 비우면 실제 키움");
    assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (REAL[0].1, REAL[1].1));
    assert!(start(&[rest]).is_err(), "루프백 REST만");
    assert!(start(&[ws]).is_err(), "루프백 WS만");
    assert!(start(&REAL[..1]).is_err(), "실제 REST만");
    assert!(start(&REAL[1..]).is_err(), "실제 WS만");
    assert!(start(&[rest, ("VALLY_KIWOOM_WS_URL", "")]).is_err(), "빈 값");
    assert!(start(&[rest, REAL[1]]).is_err(), "루프백 REST + 실제 WS");
    assert!(start(&[REAL[0], ws]).is_err(), "실제 REST + 루프백 WS");
    let (c, _) = start(&[rest, ws]).expect("둘 다 루프백");
    assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (rest.1, ws.1));
    let (c, _) = start(&REAL).expect("둘 다 실제 키움");
    assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (REAL[0].1, REAL[1].1));
}

#[test]
fn clock_start_requires_loopback_kiwoom_endpoints() {
    let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_CLOCK_START", "20261109100000")];
    let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
    let (c, _) = Config::from_vars(vars(&keys), vars(&loopback), lock, token, key).unwrap();
    assert_eq!(c.clock_start.map(|t| t.to_string()), Some("2026-11-09 10:00:00 KST".to_owned()));
    assert_eq!(c.kiwoom_ws_url, "ws://127.0.0.1:5/api/dostk/websocket");

    assert!(Config::from_vars(vars(&keys), vars(&REAL), lock, token, key).is_err(), "실제 키움 주소와 함께면 거부");
    let bad = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_CLOCK_START", "2026-11-09")];
    assert!(Config::from_vars(vars(&bad), vars(&loopback), lock, token, key).is_err());

    let (c, _) = Config::from_vars(vars(&keys[..2]), vars(&REAL), lock, token, key).unwrap();
    assert_eq!(c.clock_start, None);
}

#[test]
fn screener_update_on_start_is_on_or_off() {
    let start = |value: &str| Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_SCREENER_UPDATE_ON_START", value)]), vars(&REAL), lock, token, key);
    assert!(start("on").unwrap().0.screener_update_on_start);
    assert!(!start("off").unwrap().0.screener_update_on_start);
    assert!(start("no").is_err());
}

#[test]
fn screener_mode_defaults_to_writer_and_accepts_copy() {
    let mode = |value: Option<&str>| {
        let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        pairs.extend(value.map(|v| ("VALLY_SCREENER_MODE", v)));
        Config::from_vars(vars(&pairs), vars(&REAL), lock, token, key).map(|(config, _)| config.screener_mode)
    };
    assert_eq!(mode(None).unwrap(), ScreenerMode::Writer);
    assert_eq!(mode(Some("")).unwrap(), ScreenerMode::Writer);
    assert_eq!(mode(Some("writer")).unwrap(), ScreenerMode::Writer);
    assert_eq!(mode(Some("copy")).unwrap(), ScreenerMode::Copy);
    assert!(mode(Some("reader")).is_err());
}

#[test]
fn screener_snapshot_stale_limit_defaults_to_two_minutes_and_needs_a_positive_integer() {
    let limit = |value: Option<&str>| {
        let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        pairs.extend(value.map(|v| ("VALLY_SCREENER_SNAPSHOT_STALE_SECS", v)));
        Config::from_vars(vars(&pairs), vars(&REAL), lock, token, key).map(|(config, _)| config.screener_snapshot_stale_limit)
    };
    assert_eq!(limit(None).unwrap(), Duration::from_secs(120));
    assert_eq!(limit(Some("45")).unwrap(), Duration::from_secs(45));
    for bad in ["0", "-5", "abc", "1.5"] {
        assert!(limit(Some(bad)).is_err(), "{bad}");
    }
}

#[test]
fn token_and_key_paths_follow_xdg_state_home_then_home() {
    let os = |s: &str| Some(std::ffi::OsString::from(s));
    let token = |state, home| state_file_path_from(state, home, "token.json", "VALLY_TOKEN_PATH");
    let key = |state, home| state_file_path_from(state, home, "kiwoom-key.json", "VALLY_KIWOOM_KEY_PATH");
    assert_eq!(token(os("/s"), os("/h")).unwrap(), PathBuf::from("/s/vallythevally/token.json"));
    assert_eq!(token(os(""), os("/h")).unwrap(), PathBuf::from("/h/.local/state/vallythevally/token.json"));
    assert_eq!(key(os("/s"), os("/h")).unwrap(), PathBuf::from("/s/vallythevally/kiwoom-key.json"));
    assert_eq!(key(os(""), os("/h")).unwrap(), PathBuf::from("/h/.local/state/vallythevally/kiwoom-key.json"));
    assert!(token(None, None).is_err() && key(None, None).is_err());
}

#[test]
fn bind_is_loopback_only() {
    for ok in ["127.0.0.1:8080", "127.1.2.3:1", "[::1]:8080", "127.0.0.1:0"] {
        assert!(BindAddr::parse(ok).is_ok(), "{ok}");
    }
    for bad in ["0.0.0.0:8080", "192.168.0.2:8080", "[::]:8080", "100.64.0.1:80", "localhost:8080", "127.0.0.1"] {
        assert!(BindAddr::parse(bad).is_err(), "{bad}");
    }
}

#[test]
fn tailnet_hosts_are_empty_by_default_and_normalized_when_given() {
    let hosts = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&[&REAL[..], pairs].concat()), lock, token, key).map(|(config, _)| config.tailnet_hosts);
    assert_eq!(hosts(&[]).unwrap(), TailnetHosts::default());
    assert_eq!(hosts(&[("VALLY_TAILNET_HOSTS", "")]).unwrap(), TailnetHosts::default());
    assert_eq!(hosts(&[("VALLY_TAILNET_HOSTS", "  ")]).unwrap(), TailnetHosts::default());
    let given = hosts(&[("VALLY_TAILNET_HOSTS", " Server.Example-Tailnet.ts.net , phone.example-tailnet.ts.net ,server.example-tailnet.ts.net")]).unwrap();
    assert_eq!(given, TailnetHosts(vec!["server.example-tailnet.ts.net".into(), "phone.example-tailnet.ts.net".into()]));
    assert!(given.contains("SERVER.example-tailnet.ts.net") && given.contains("phone.example-tailnet.ts.net"));
    assert!(!given.contains("other.example-tailnet.ts.net") && !given.contains("server.example-tailnet.ts.net:443") && !given.contains("server.example-tailnet.ts.net."));
    assert!(!TailnetHosts::default().contains("server.example-tailnet.ts.net"));
}

#[test]
fn tailnet_hosts_reject_everything_but_full_magic_dns_names() {
    for bad in [
        "server.example.com", "server.example-tailnet.ts.net:443", "https://server.example-tailnet.ts.net", "server.example-tailnet.ts.net/path", "*.example-tailnet.ts.net", "*", "100.64.0.1", "127.0.0.1", "[::1]",
        "a.ts.net,,b.example-tailnet.ts.net", "a.example-tailnet.ts.net,", ",a.example-tailnet.ts.net", "ts.net", ".ts.net", "x.ts.net", "-a.example-tailnet.ts.net", "a-.example-tailnet.ts.net", "a..example-tailnet.ts.net", "a b.example-tailnet.ts.net",
        "서버.example-tailnet.ts.net", "server.example-tailnet.ts.net.", "server.example-tailnet.ts.net.evil.example", "server_1.example-tailnet.ts.net", "a.example-tailnet.ts.net a.example-tailnet.ts.net",
    ] {
        assert!(TailnetHosts::parse(bad).is_err(), "{bad}");
    }
    for ok in ["a.b.ts.net", "server.example-tailnet.ts.net", "a1.b-2.c.ts.net"] {
        assert!(TailnetHosts::parse(ok).is_ok(), "{ok}");
    }
    let started = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&[&REAL[..], &[("VALLY_TAILNET_HOSTS", "*.example-tailnet.ts.net")]].concat()), lock, token, key);
    assert!(started.is_err_and(|e| e.0.contains("VALLY_TAILNET_HOSTS")));
}

#[test]
fn tailnet_hosts_accept_explicit_non_443_ports_and_reject_invalid_ports() {
    let parsed = TailnetHosts::parse(" Server.Example-Tailnet.ts.net:8443 , server.example-tailnet.ts.net:8443 , server.example-tailnet.ts.net ").unwrap();
    assert_eq!(parsed, TailnetHosts(vec!["server.example-tailnet.ts.net:8443".into(), "server.example-tailnet.ts.net".into()]));
    assert!(parsed.contains("SERVER.EXAMPLE-TAILNET.TS.NET:8443") && parsed.contains("server.example-tailnet.ts.net"));
    assert!(!parsed.contains("server.example-tailnet.ts.net:443") && !parsed.contains("server.example-tailnet.ts.net:9443"));
    for ok in ["a.b.ts.net:1", "server.example-tailnet.ts.net:8443", "a1.b-2.c.ts.net:65535"] {
        assert!(TailnetHosts::parse(ok).is_ok(), "{ok}");
    }
    for bad in [
        "server.example-tailnet.ts.net:443",
        "server.example-tailnet.ts.net:0",
        "server.example-tailnet.ts.net:08443",
        "server.example-tailnet.ts.net:65536",
        "server.example-tailnet.ts.net:abc",
        "server.example-tailnet.ts.net:8443:8443",
        "server.example-tailnet.ts.net:",
        "server.example-tailnet.ts.net:+8443",
        "server.example-tailnet.ts.net: 8443",
        "server.example-tailnet.ts.net :8443",
        "server.example-tailnet.ts.net:8443/path",
        "https://server.example-tailnet.ts.net:8443",
        "server.example.com:8443",
        "100.64.0.1:8443",
        "server.example-tailnet.ts.net.:8443",
        ":8443",
    ] {
        assert!(TailnetHosts::parse(bad).is_err(), "{bad}");
    }
}

#[test]
fn env_file_parsing() {
    let m = parse_env("# c\n\nVALLY_A=1 # 주석\nexport VALLY_B = \"two # words\"\nVALLY_C='x=y'\nVALLY_D=a#b\n").unwrap();
    assert_eq!(m["VALLY_D"], "a#b");
    assert_eq!(m["VALLY_A"], "1");
    assert_eq!(m["VALLY_B"], "two # words");
    assert_eq!(m["VALLY_C"], "x=y");
    assert!(parse_env("NOEQUALS\n").is_err());
    assert!(read_env_file(Path::new("relative/.env")).is_err());
}

#[test]
fn kiwoom_endpoints_are_classified_by_parsed_host_and_local_endpoints_require_loopback() {
    let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
    let start = |rest: &str, ws: &str, clock: bool| {
        let mut process = vars(&[("VALLY_KIWOOM_BASE_URL", rest), ("VALLY_KIWOOM_WS_URL", ws)]);
        if clock {
            process.insert("VALLY_CLOCK_START".into(), "20261109100000".into());
        }
        Config::from_vars(vars(&keys), process, lock, token, key)
    };
    let loopback_rest = "http://127.0.0.1:5";
    let loopback_ws = "ws://127.0.0.1:5/api/dostk/websocket";
    for real_ws in ["wss://API.KIWOOM.COM:10000/api/dostk/websocket", "wss://api.kiwoom.com:10000/api/dostk/websocket?", "wss://api.kiwoom.com./api/dostk/websocket", "wss://mockapi.kiwoom.com:10000/api/dostk/websocket"] {
        assert!(start(loopback_rest, real_ws, true).is_err(), "루프백 REST + 실제 WS: {real_ws}");
        assert!(start(loopback_rest, real_ws, false).is_err(), "루프백 REST + 실제 WS: {real_ws}");
    }
    assert!(start("https://API.kiwoom.com", loopback_ws, true).is_err(), "실제 REST + 루프백 WS");
    assert!(start("https://api.kiwoom.com", "wss://API.KIWOOM.COM:10000/api/dostk/websocket", true).is_err(), "시험 시계 + 실제 키움");
    assert!(start("https://api.kiwoom.com", "wss://API.KIWOOM.COM:10000/api/dostk/websocket", false).is_ok(), "둘 다 실제 키움");
    assert!(start("http://example.com", "ws://example.com/ws", true).is_err(), "시험 주소는 루프백만");
    assert!(start("not a url", loopback_ws, true).is_err());
    assert!(start("http://localhost:5", "ws://[::1]:5/ws", true).is_ok(), "루프백 이름과 IPv6");
}

#[test]
fn the_public_ip_service_is_the_official_https_address_or_a_loopback_http_stand_in() {
    let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key).map(|(config, _)| config.public_ip_url);
    assert_eq!(start(&[]).unwrap(), "https://api.ipify.org");
    assert_eq!(start(&[("VALLY_PUBLIC_IP_URL", "http://127.0.0.1:9/")]).unwrap(), "http://127.0.0.1:9");
    assert_eq!(start(&[("VALLY_PUBLIC_IP_URL", "http://localhost:9")]).unwrap(), "http://localhost:9");
    for refused in ["http://example.com", "https://example.com", "http://user:pw@127.0.0.1:9", "http://127.0.0.1:9/?k=v", "not a url"] {
        let error = start(&[("VALLY_PUBLIC_IP_URL", refused)]).expect_err(refused).to_string();
        assert!(error.contains("VALLY_PUBLIC_IP_URL"), "{error}");
    }
}

#[test]
fn no_other_file_can_be_the_registered_ip_file_next_to_the_key_file() {
    let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key).map(|_| ());
    let beside_key = "/state/vally/kiwoom-ip.json";
    for key_name in ["VALLY_KIWOOM_KEY_PATH", "VALLY_TOKEN_PATH", "VALLY_LOCK_PATH", "VALLY_DB_PATH", "VALLY_SCREENER_DB_PATH", "VALLY_FINANCIAL_DB_PATH"] {
        let pairs = if key_name == "VALLY_KIWOOM_KEY_PATH" { vec![(key_name, beside_key)] } else { vec![("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), (key_name, beside_key)] };
        let error = start(&pairs).expect_err(key_name).to_string();
        assert!(error.contains(key_name) && error.contains("kiwoom-ip.json"), "{error}");
    }
    assert!(start(&[("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), ("VALLY_TOKEN_PATH", "/elsewhere/kiwoom-ip.json")]).is_ok(), "다른 폴더의 같은 이름은 겹치지 않는다");
}

#[test]
fn collector_paths_combines_hoga_shared_and_archive_dirs() {
    let build = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key).unwrap().0.collector_paths();

    let hoga_only = build(&[("VALLY_HOGA_DATA_DIR", "/data/hoga")]);
    assert_eq!(hoga_only, crate::shared_data::CollectorPaths::hoga_only(PathBuf::from("/data/hoga")));

    let shared_only = build(&[("VALLY_SHARED_DATA_DIR", "/data/shared")]);
    assert_eq!(shared_only, crate::shared_data::CollectorPaths::shared_only(PathBuf::from("/data/shared")));

    let combined = build(&[
        ("VALLY_HOGA_DATA_DIR", "/data/hoga"),
        ("VALLY_SHARED_DATA_DIR", "/custom/shared"),
        ("VALLY_HOGA_ARCHIVE_DIR", "/data/archive"),
    ]);
    assert_eq!(
        combined,
        crate::shared_data::CollectorPaths::new(Some(PathBuf::from("/data/hoga")), Some(PathBuf::from("/custom/shared")))
            .with_archive(Some(PathBuf::from("/data/archive")))
    );
}

#[test]
fn etf_call_spacing_override_requires_loopback_naver_and_krx_endpoints() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (default_config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(default_config.etf_call_spacing, crate::etf::PDF_CALL_SPACING);

    let mut both_loopback = vars(&REAL);
    both_loopback.insert("VALLY_NAVER_BASE_URL".into(), "http://127.0.0.1:19".into());
    both_loopback.insert("VALLY_KRX_BASE_URL".into(), "http://127.0.0.1:29".into());
    both_loopback.insert("VALLY_ETF_CALL_SPACING_MILLIS".into(), "5".into());
    let (config, warnings) = Config::from_vars(file.clone(), both_loopback.clone(), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.etf_call_spacing, Duration::from_millis(5));

    for bad in ["0", "-1", "abc"] {
        let mut invalid = both_loopback.clone();
        invalid.insert("VALLY_ETF_CALL_SPACING_MILLIS".into(), bad.into());
        assert!(Config::from_vars(file.clone(), invalid, lock, token, key).is_err(), "{bad}");
    }

    for extra in [
        &[][..],
        &[("VALLY_NAVER_BASE_URL", "http://127.0.0.1:19")][..],
        &[("VALLY_KRX_BASE_URL", "http://127.0.0.1:29")][..],
    ] {
        let mut process = vars(&REAL);
        process.extend(vars(extra));
        process.insert("VALLY_ETF_CALL_SPACING_MILLIS".into(), "5".into());
        let error = Config::from_vars(file.clone(), process, lock, token, key).unwrap_err();
        assert!(error.0.contains("VALLY_ETF_CALL_SPACING_MILLIS"), "{error}");
    }
}

#[test]
fn symbol_ready_wait_override_requires_loopback_kiwoom_endpoints() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (default_config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(default_config.symbol_ready_wait, crate::symbols::READY_WAIT);

    let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
    let mut process = vars(&loopback);
    process.insert("VALLY_SYMBOL_READY_WAIT_MILLIS".into(), "50".into());
    let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(config.symbol_ready_wait, Duration::from_millis(50));

    for bad in ["0", "-1", "abc"] {
        let mut invalid = process.clone();
        invalid.insert("VALLY_SYMBOL_READY_WAIT_MILLIS".into(), bad.into());
        assert!(Config::from_vars(file.clone(), invalid, lock, token, key).is_err(), "{bad}");
    }

    let mut official = vars(&REAL);
    official.insert("VALLY_SYMBOL_READY_WAIT_MILLIS".into(), "50".into());
    let error = Config::from_vars(file, official, lock, token, key).unwrap_err();
    assert!(error.0.contains("VALLY_SYMBOL_READY_WAIT_MILLIS"), "{error}");
}

#[test]
fn kiwoom_themes_collect_defaults_on_and_accepts_only_on_or_off() {
    let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
    let (default_config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key).unwrap();
    assert!(warnings.is_empty());
    assert!(default_config.kiwoom_themes_collect);

    for (raw, expected) in [("", true), ("on", true), ("off", false)] {
        let mut process = vars(&REAL);
        process.insert("VALLY_KIWOOM_THEMES_COLLECT".into(), raw.into());
        let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.kiwoom_themes_collect, expected, "{raw}");
    }

    let mut invalid = vars(&REAL);
    invalid.insert("VALLY_KIWOOM_THEMES_COLLECT".into(), "yes".into());
    let error = Config::from_vars(file, invalid, lock, token, key).unwrap_err();
    assert!(error.0.contains("VALLY_KIWOOM_THEMES_COLLECT"), "{error}");
}
