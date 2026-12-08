use super::*;
use super::tests::{vars, lock, token, key, account, KEY, SECRET, REAL};

const MOCK_KEY: &str = "FAKE-MOCK-APPKEY-cfg-3333";
const MOCK_SECRET: &str = "FAKE-MOCK-SECRET-cfg-4444";
const MOCK_KEYS: [(&str, &str); 3] = [("VALLY_KIWOOM_ENV", "mock"), ("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY), ("VALLY_KIWOOM_MOCK_APP_SECRET", MOCK_SECRET)];
const MOCK_HOSTS: [(&str, &str); 2] = [("VALLY_KIWOOM_BASE_URL", "https://mockapi.kiwoom.com"), ("VALLY_KIWOOM_WS_URL", "wss://mockapi.kiwoom.com:10000/api/dostk/websocket")];

fn start(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
    Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config)
}

#[test]
fn mock_env_uses_mock_hosts_and_mock_state_paths() {
    let config = start(&MOCK_KEYS).unwrap();
    assert_eq!(config.kiwoom_environment, KiwoomEnvironment::Mock);
    assert_eq!((config.kiwoom_base_url.as_str(), config.kiwoom_ws_url.as_str()), (MOCK_HOSTS[0].1, MOCK_HOSTS[1].1));
    let credentials = config.kiwoom_credentials.as_ref().unwrap();
    assert_eq!((credentials.app_key.expose().as_str(), credentials.app_secret.expose().as_str()), (MOCK_KEY, MOCK_SECRET));
    assert_eq!(config.lock_path, PathBuf::from("/nonexistent/mock/test.lock"));
    assert_eq!(config.token_path, PathBuf::from("/nonexistent/mock/token.json"));
    assert_eq!(config.kiwoom_key_path, PathBuf::from("/nonexistent/mock/kiwoom-key.json"));
    assert_eq!(config.db_path, PathBuf::from("data/mock/vally.db"));
    assert_eq!(config.screener_db_path, PathBuf::from("data/mock/screener.duckdb"));
    assert_eq!(config.financial_db_path, PathBuf::from("data/mock/financials.db"));
    assert_eq!(config.bind.socket_addr(), "127.0.0.1:8081".parse().unwrap());
    assert!(!config.screener_update_on_start);
    assert_eq!(config.account_state_path, None, "모의에서는 기본 계정 상태 파일을 쓰지 않는다");

    let mut explicit = MOCK_KEYS.to_vec();
    explicit.extend([("VALLY_BIND", "127.0.0.1:9"), ("VALLY_DB_PATH", "elsewhere/user.db"), ("VALLY_TOKEN_PATH", "/x/token.json"), ("VALLY_SCREENER_UPDATE_ON_START", "on")]);
    let config = start(&explicit).unwrap();
    assert_eq!(config.bind.socket_addr().port(), 9);
    assert_eq!((config.db_path, config.token_path), (PathBuf::from("elsewhere/user.db"), PathBuf::from("/x/token.json")), "명시한 값이 기본값보다 앞선다");
    assert_eq!(config.financial_db_path, PathBuf::from("elsewhere/financials.db"));
    assert!(config.screener_update_on_start);

    let real = start(&[]).unwrap();
    assert_eq!(real.kiwoom_environment, KiwoomEnvironment::Real);
    assert_eq!((real.kiwoom_base_url.as_str(), real.bind.socket_addr().port(), real.db_path), (KIWOOM_BASE_URL, 8080, PathBuf::from("data/vally.db")));
    assert_eq!(real.lock_path, PathBuf::from("/nonexistent/test.lock"));
    assert!(real.screener_update_on_start);
    assert!(start(&[("VALLY_KIWOOM_ENV", "real")]).is_ok());
    let keyless = start(&[("VALLY_KIWOOM_ENV", "mock")]).unwrap();
    assert!(keyless.kiwoom_credentials.is_none(), "모의도 키 없이 켜진다");
}

#[test]
fn mock_env_refuses_real_keys_and_real_hosts() {
    for real_key in ["VALLY_KIWOOM_APP_KEY", "VALLY_KIWOOM_APP_SECRET"] {
        let mut pairs = MOCK_KEYS.to_vec();
        pairs.push((real_key, "FAKE-REAL-VALUE-must-not-print"));
        let error = start(&pairs).expect_err(real_key).to_string();
        assert!(error.contains(real_key) && !error.contains("FAKE-"), "{error}");
    }
    let mut file_and_process = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY)]), vars(&MOCK_KEYS), lock, token, key, account);
    assert!(file_and_process.is_err(), "설정 파일의 실전 키도 거절한다");
    file_and_process = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", "")]), vars(&MOCK_KEYS), lock, token, key, account);
    assert!(file_and_process.is_ok(), "빈 실전 키 변수는 없는 것과 같다");

    let mut with_real_hosts = MOCK_KEYS.to_vec();
    with_real_hosts.extend(REAL);
    let error = start(&with_real_hosts).expect_err("모의 + 실전 주소").to_string();
    assert!(error.contains("mockapi.kiwoom.com") && !error.contains(MOCK_KEY) && !error.contains(MOCK_SECRET), "{error}");
    let mut one_real = MOCK_KEYS.to_vec();
    one_real.extend([MOCK_HOSTS[0], REAL[1]]);
    assert!(start(&one_real).is_err(), "모의 REST + 실전 WS");

    for half in [&MOCK_KEYS[..2], &[MOCK_KEYS[0], MOCK_KEYS[2]][..]] {
        let error = start(half).expect_err("모의 키는 둘 다 적거나 둘 다 비운다").to_string();
        assert!(error.contains("VALLY_KIWOOM_MOCK_APP_KEY") && !error.contains("FAKE-"), "{error}");
    }
    let mut one_url = MOCK_KEYS.to_vec();
    one_url.push(MOCK_HOSTS[0]);
    assert!(start(&one_url).is_err());
}

#[test]
fn real_env_refuses_mock_hosts() {
    let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
    pairs.extend(MOCK_HOSTS);
    assert!(start(&pairs).is_err(), "실전 + 모의 주소");
    pairs.push(("VALLY_KIWOOM_ENV", "real"));
    assert!(start(&pairs).is_err());
    let ignored = start(&[("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY), ("VALLY_KIWOOM_MOCK_APP_SECRET", MOCK_SECRET)]).unwrap();
    assert!(ignored.kiwoom_credentials.is_none(), "실전에서는 모의 키 변수를 무시한다");
    let half_mock = start(&[("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY)]);
    assert!(half_mock.is_ok(), "실전에서는 모의 키가 반쪽이어도 무시한다");
}

#[test]
fn only_exact_kiwoom_hosts_are_accepted() {
    let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
    for environment in ["real", "mock"] {
        for (rest, ws) in [("https://openapi.kiwoom.com", "wss://openapi.kiwoom.com:10000/ws"), ("https://kiwoom.com", "wss://kiwoom.com/ws"), ("https://api.kiwoom.com.evil.test", "wss://api.kiwoom.com.evil.test/ws"), ("https://sub.mockapi.kiwoom.com", "wss://sub.mockapi.kiwoom.com/ws")] {
            let error = start(&[("VALLY_KIWOOM_ENV", environment), ("VALLY_KIWOOM_BASE_URL", rest), ("VALLY_KIWOOM_WS_URL", ws)]).expect_err(rest).to_string();
            assert!(error.contains("VALLY_KIWOOM_BASE_URL"), "{error}");
        }
        let mut pairs = vec![("VALLY_KIWOOM_ENV", environment)];
        pairs.extend(loopback);
        assert!(start(&pairs).is_ok(), "루프백은 {environment}에서 된다");
        pairs.push(("VALLY_CLOCK_START", "20261109100000"));
        assert!(start(&pairs).is_ok(), "시험 시계는 루프백과 {environment}에서 뜬다");
    }
    let mut official_with_clock = MOCK_KEYS.to_vec();
    official_with_clock.extend(MOCK_HOSTS);
    assert!(start(&official_with_clock).is_ok());
    official_with_clock.push(("VALLY_CLOCK_START", "20261109100000"));
    assert!(start(&official_with_clock).is_err(), "시험 시계는 모의 공식 주소와도 뜨지 않는다");
}

#[test]
fn mock_env_refuses_the_account_server() {
    let mut pairs = MOCK_KEYS.to_vec();
    pairs.push(("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com"));
    let error = start(&pairs).expect_err("모의 + 계정 서버").to_string();
    assert!(error.contains("VALLY_ACCOUNT_SERVER_URL"), "{error}");
    pairs.push(("VALLY_ACCOUNT_STATE_PATH", "/x/account.json"));
    assert!(start(&pairs).is_err());
    assert!(start(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com")]).is_ok(), "실전은 그대로다");
    let mut empty = MOCK_KEYS.to_vec();
    empty.push(("VALLY_ACCOUNT_SERVER_URL", ""));
    assert!(start(&empty).is_ok());
}

#[test]
fn an_unknown_kiwoom_environment_stops_the_start() {
    for bad in ["", "Mock", "paper", "demo", "REAL", "mock "] {
        let error = start(&[("VALLY_KIWOOM_ENV", bad)]).expect_err(bad).to_string();
        assert!(error.contains("VALLY_KIWOOM_ENV"), "{error}");
    }
}

#[test]
fn the_mock_keys_and_the_environment_are_known_settings() {
    let (_, warnings) = Config::from_vars(vars(&[]), vars(&MOCK_KEYS), lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
}

const KIS_APP_KEY: &str = "FAKE-KIS-APPKEY-cfg-3333";
const KIS_APP_SECRET: &str = "FAKE-KIS-SECRET-cfg-4444";
const KIS_KEYS: [(&str, &str); 2] = [("VALLY_KIS_APP_KEY", KIS_APP_KEY), ("VALLY_KIS_APP_SECRET", KIS_APP_SECRET)];
const KIS_LOOPBACK: [(&str, &str); 2] = [("VALLY_KIS_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIS_WS_URL", "ws://127.0.0.1:6")];

fn start_kis(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
    Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config)
}

#[test]
fn kis_keys_are_both_given_or_both_empty_and_the_error_has_no_value() {
    let config = start_kis(&KIS_KEYS).unwrap();
    let credentials = config.kis_credentials.expect("한투 키");
    assert_eq!((credentials.app_key.expose().as_str(), credentials.app_secret.expose().as_str()), (KIS_APP_KEY, KIS_APP_SECRET));
    assert_eq!((config.kis_base_url.as_str(), config.kis_ws_url.as_str()), (KIS_BASE_URL, KIS_WS_URL));
    assert!(start_kis(&[]).unwrap().kis_credentials.is_none());
    assert!(start_kis(&[("VALLY_KIS_APP_KEY", ""), ("VALLY_KIS_APP_SECRET", "")]).unwrap().kis_credentials.is_none(), "빈 값은 없는 것과 같다");
    for half in [&KIS_KEYS[..1], &KIS_KEYS[1..]] {
        let error = start_kis(half).expect_err("한쪽만").to_string();
        assert!(error.contains("VALLY_KIS_APP_KEY") && !error.contains("FAKE-"), "{error}");
    }
}

#[test]
fn kis_account_number_and_hts_id_come_with_the_kis_key_and_a_bad_shape_names_only_the_variable() {
    let config = start_kis(&[KIS_KEYS[0], KIS_KEYS[1], ("VALLY_KIS_ACCOUNT_NO", "50012356-01"), ("VALLY_KIS_HTS_ID", "fakehts01")]).unwrap();
    assert_eq!(config.kis_account.number.as_ref().map(|number| number.tail()), Some("56".to_owned()));
    assert_eq!(config.kis_account.hts_id.as_ref().map(|id| id.expose().to_owned()), Some("fakehts01".to_owned()));
    assert_eq!(start_kis(&KIS_KEYS).unwrap().kis_account, crate::trading::KisAccountSettings::default());
    let error = start_kis(&[KIS_KEYS[0], KIS_KEYS[1], ("VALLY_KIS_ACCOUNT_NO", "5001235601")]).expect_err("모양이 틀림").to_string();
    assert!(error.contains("VALLY_KIS_ACCOUNT_NO") && !error.contains("5001235601"), "{error}");
    let error = start_kis(&[("VALLY_KIS_ACCOUNT_NO", "50012356-01")]).expect_err("한투 키 없이").to_string();
    assert!(error.contains("VALLY_KIS_ACCOUNT_NO") && !error.contains("50012356"), "{error}");
}

#[test]
fn kis_variables_are_known_settings() {
    let mut pairs = KIS_KEYS.to_vec();
    pairs.extend([("VALLY_KIS_TOKEN_PATH", "/x/kis-token.json")]);
    pairs.extend(KIS_LOOPBACK);
    let (_, warnings) = Config::from_vars(vars(&[]), vars(&pairs), lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn the_mock_process_refuses_kis_keys_without_printing_values() {
    for kis_key in ["VALLY_KIS_APP_KEY", "VALLY_KIS_APP_SECRET"] {
        let mut pairs = MOCK_KEYS.to_vec();
        pairs.push((kis_key, "FAKE-KIS-VALUE-must-not-print"));
        let error = start_kis(&pairs).expect_err(kis_key).to_string();
        assert!(error.contains(kis_key) && !error.contains("FAKE-"), "{error}");
    }
    let mut both = MOCK_KEYS.to_vec();
    both.extend(KIS_KEYS);
    let error = start_kis(&both).expect_err("모의 + 한투 키").to_string();
    assert!(error.contains("VALLY_KIS_APP_KEY") && !error.contains(KIS_APP_KEY) && !error.contains(KIS_APP_SECRET), "{error}");
    let mut empty = MOCK_KEYS.to_vec();
    empty.extend([("VALLY_KIS_APP_KEY", ""), ("VALLY_KIS_APP_SECRET", "")]);
    assert!(start_kis(&empty).is_ok(), "빈 한투 키 변수는 없는 것과 같다");
}

#[test]
fn kis_urls_must_both_be_official_or_both_loopback() {
    let official = [("VALLY_KIS_BASE_URL", KIS_BASE_URL), ("VALLY_KIS_WS_URL", KIS_WS_URL)];
    assert!(start_kis(&official).is_ok());
    let config = start_kis(&KIS_LOOPBACK).unwrap();
    assert_eq!((config.kis_base_url.as_str(), config.kis_ws_url.as_str()), ("http://127.0.0.1:5", "ws://127.0.0.1:6"));
    assert!(start_kis(&KIS_LOOPBACK[..1]).is_err(), "REST 주소만");
    assert!(start_kis(&KIS_LOOPBACK[1..]).is_err(), "WS 주소만");
    assert!(start_kis(&official[..1]).is_err(), "공식 REST만");
    assert!(start_kis(&[KIS_LOOPBACK[0], ("VALLY_KIS_WS_URL", "")]).is_err(), "빈 값");
    assert!(start_kis(&[KIS_LOOPBACK[0], official[1]]).is_err(), "루프백 REST + 공식 WS");
    assert!(start_kis(&[official[0], KIS_LOOPBACK[1]]).is_err(), "공식 REST + 루프백 WS");
}

#[test]
fn kis_urls_that_are_neither_official_nor_loopback_are_refused() {
    let mock_hosts = [("VALLY_KIS_BASE_URL", "https://openapivts.koreainvestment.com:29443"), ("VALLY_KIS_WS_URL", "ws://ops.koreainvestment.com:31000")];
    assert!(start_kis(&mock_hosts).is_err(), "모의투자 주소");
    for (base, ws) in [
        ("https://evil.example.com", KIS_WS_URL),
        ("http://openapi.koreainvestment.com:9443", KIS_WS_URL),
        ("https://user:pass@openapi.koreainvestment.com:9443", KIS_WS_URL),
        (KIS_BASE_URL, "ws://evil.example.com:21000"),
        (KIS_BASE_URL, "wss://ops.koreainvestment.com:21000"),
        ("https://openapi.koreainvestment.com:29443", KIS_WS_URL),
        ("https://openapi.koreainvestment.com", KIS_WS_URL),
        (KIS_BASE_URL, "ws://ops.koreainvestment.com:31000"),
        (KIS_BASE_URL, "ws://ops.koreainvestment.com:21000/extra"),
        ("https://127.0.0.1:5", "ws://127.0.0.1:6"),
        ("http://127.0.0.1:5", "wss://127.0.0.1:6"),
    ] {
        let error = start_kis(&[("VALLY_KIS_BASE_URL", base), ("VALLY_KIS_WS_URL", ws)]).expect_err(base).to_string();
        assert!(error.contains("VALLY_KIS_") && !error.contains("pass"), "{error}");
    }
}

#[test]
fn the_test_clock_starts_only_with_loopback_kis_addresses() {
    let clock = ("VALLY_CLOCK_START", "20261110090000");
    let kiwoom_loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
    let with = |extra: &[(&str, &str)]| {
        let mut pairs = kiwoom_loopback.to_vec();
        pairs.push(clock);
        pairs.extend(extra.iter().copied());
        start_kis(&pairs)
    };
    assert!(with(&[]).is_ok(), "한투를 쓰지 않으면 상관없다");
    assert!(with(&KIS_LOOPBACK).is_ok());
    let mut loopback_with_keys = KIS_KEYS.to_vec();
    loopback_with_keys.extend(KIS_LOOPBACK);
    assert!(with(&loopback_with_keys).is_ok());
    let error = with(&KIS_KEYS).expect_err("공식 한투 키와 시험 시계").to_string();
    assert!(error.contains("VALLY_CLOCK_START") && !error.contains("FAKE-"), "{error}");
    assert!(with(&[("VALLY_KIS_BASE_URL", KIS_BASE_URL), ("VALLY_KIS_WS_URL", KIS_WS_URL)]).is_err(), "공식 한투 주소와 시험 시계");
}

#[test]
fn the_kis_token_file_defaults_beside_the_kiwoom_token_file_and_cannot_be_another_state_file() {
    assert_eq!(start_kis(&KIS_KEYS).unwrap().kis_token_path, Some(PathBuf::from("/nonexistent/kis-token.json")));
    assert_eq!(start_kis(&[]).unwrap().kis_token_path, None, "한투를 쓰지 않으면 경로도 없다");
    let mut explicit = KIS_KEYS.to_vec();
    explicit.push(("VALLY_KIS_TOKEN_PATH", "/x/kis.json"));
    assert_eq!(start_kis(&explicit).unwrap().kis_token_path, Some(PathBuf::from("/x/kis.json")));
    for other in ["VALLY_TOKEN_PATH", "VALLY_KIWOOM_KEY_PATH", "VALLY_LOCK_PATH", "VALLY_DB_PATH", "VALLY_ACCOUNT_STATE_PATH"] {
        let mut same = KIS_KEYS.to_vec();
        same.extend([("VALLY_KIS_TOKEN_PATH", "/x/shared.json"), (other, "/x/shared.json")]);
        let error = start_kis(&same).expect_err(other).to_string();
        assert!(error.contains("VALLY_KIS_TOKEN_PATH"), "{other}: {error}");
    }
}

#[test]
fn watchdog_settings_default_override_disable_and_validate_without_unknown_key_warnings() {
    let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(
        config.watchdog,
        Some(
            crate::watchdog::WatchdogConfig::new(
                crate::watchdog::DEFAULT_INTERVAL,
                crate::watchdog::DEFAULT_TIMEOUT,
                PathBuf::from("/srv/vally/watchdog-dumps"),
            )
            .unwrap()
        )
    );

    let mut custom = vars(&REAL);
    custom.extend(vars(&[
        ("VALLY_WATCHDOG_TIMEOUT_SECS", "45"),
        ("VALLY_WATCHDOG_INTERVAL_SECS", "3"),
        ("VALLY_WATCHDOG_DUMP_DIR", "/tmp/custom-dumps"),
    ]));
    let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(
        config.watchdog,
        Some(
            crate::watchdog::WatchdogConfig::new(
                Duration::from_secs(3),
                Duration::from_secs(45),
                PathBuf::from("/tmp/custom-dumps"),
            )
            .unwrap()
        )
    );

    for disabled in ["0", "off"] {
        let mut off = vars(&REAL);
        off.insert("VALLY_WATCHDOG_TIMEOUT_SECS".into(), disabled.into());
        let (config, warnings) = Config::from_vars(file.clone(), off, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.watchdog, None, "{disabled}");
    }

    let over_timeout = (crate::watchdog::MAX_TIMEOUT_SECS + 1).to_string();
    let over_interval = (crate::watchdog::MAX_INTERVAL_SECS + 1).to_string();
    let u64_max = u64::MAX.to_string();
    for (name, value) in [
        ("VALLY_WATCHDOG_TIMEOUT_SECS", "-1"),
        ("VALLY_WATCHDOG_TIMEOUT_SECS", "abc"),
        ("VALLY_WATCHDOG_TIMEOUT_SECS", over_timeout.as_str()),
        ("VALLY_WATCHDOG_TIMEOUT_SECS", u64_max.as_str()),
        ("VALLY_WATCHDOG_INTERVAL_SECS", "0"),
        ("VALLY_WATCHDOG_INTERVAL_SECS", "-5"),
        ("VALLY_WATCHDOG_INTERVAL_SECS", "abc"),
        ("VALLY_WATCHDOG_INTERVAL_SECS", over_interval.as_str()),
        ("VALLY_WATCHDOG_INTERVAL_SECS", u64_max.as_str()),
    ] {
        let mut bad = vars(&REAL);
        bad.insert(name.into(), value.into());
        let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(&format!("{name}={value}"));
        assert!(err.0.contains("1~3600"), "{name}={value}: {}", err.0);
    }

    let max_timeout = crate::watchdog::MAX_TIMEOUT_SECS.to_string();
    let max_interval = crate::watchdog::MAX_INTERVAL_SECS.to_string();
    let mut at_max = vars(&REAL);
    at_max.extend(vars(&[
        ("VALLY_WATCHDOG_TIMEOUT_SECS", max_timeout.as_str()),
        ("VALLY_WATCHDOG_INTERVAL_SECS", max_interval.as_str()),
    ]));
    let (config, warnings) = Config::from_vars(file.clone(), at_max, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(
        config.watchdog,
        Some(
            crate::watchdog::WatchdogConfig::new(
                Duration::from_secs(crate::watchdog::MAX_INTERVAL_SECS),
                Duration::from_secs(crate::watchdog::MAX_TIMEOUT_SECS),
                PathBuf::from("/srv/vally/watchdog-dumps"),
            )
            .unwrap()
        )
    );

    let mut off_with_bad_interval = vars(&REAL);
    off_with_bad_interval.extend(vars(&[
        ("VALLY_WATCHDOG_TIMEOUT_SECS", "off"),
        ("VALLY_WATCHDOG_INTERVAL_SECS", "0"),
    ]));
    assert!(Config::from_vars(file, off_with_bad_interval, lock, token, key, account).is_err());
}

#[test]
fn duckdb_threads_defaults_overrides_and_rejects_out_of_range_values() {
    let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.duckdb_threads, DEFAULT_DUCKDB_THREADS);

    let mut custom = vars(&REAL);
    custom.insert("VALLY_DUCKDB_THREADS".into(), "2".into());
    let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.duckdb_threads, 2);

    for invalid in ["0", "-2", "65", "abc"] {
        let mut bad = vars(&REAL);
        bad.insert("VALLY_DUCKDB_THREADS".into(), invalid.into());
        let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(invalid);
        assert!(err.0.contains("VALLY_DUCKDB_THREADS"), "{invalid}: {}", err.0);
    }
}

#[test]
fn http_log_settings_default_override_and_validate_without_unknown_key_warnings() {
    let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
    let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.http_log, crate::http_log::HttpLogConfig::default());

    let mut empty = vars(&REAL);
    empty.insert("VALLY_HTTP_SLOW_MS".into(), String::new());
    let (config, warnings) = Config::from_vars(file.clone(), empty, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.http_log, crate::http_log::HttpLogConfig::default());

    let mut custom = vars(&REAL);
    custom.insert("VALLY_HTTP_SLOW_MS".into(), "250".into());
    let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.http_log.slow_threshold(), Duration::from_millis(250));

    let max_ms = crate::http_log::MAX_SLOW_THRESHOLD_MS.to_string();
    let mut at_max = vars(&REAL);
    at_max.insert("VALLY_HTTP_SLOW_MS".into(), max_ms);
    let (config, warnings) = Config::from_vars(file.clone(), at_max, lock, token, key, account).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.http_log.slow_threshold(), Duration::from_millis(crate::http_log::MAX_SLOW_THRESHOLD_MS));

    let over_max = (crate::http_log::MAX_SLOW_THRESHOLD_MS + 1).to_string();
    let u64_max = u64::MAX.to_string();
    for invalid in ["0", "-1", "abc", " 100 ", over_max.as_str(), u64_max.as_str()] {
        let mut bad = vars(&REAL);
        bad.insert("VALLY_HTTP_SLOW_MS".into(), invalid.into());
        let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(invalid);
        assert!(err.0.contains("VALLY_HTTP_SLOW_MS"), "{invalid}: {}", err.0);
    }
}
