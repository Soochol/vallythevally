use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use domain::{KstDate, KstTime, TimeOfDay};

const SCRIPT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../deploy/collector-restart");

struct Sandbox {
    folder: tempfile::TempDir,
}

fn write_executable(path: &Path, body: &str) {
    std::fs::write(path, format!("#!/bin/sh\n{body}")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

impl Sandbox {
    fn new() -> Sandbox {
        let folder = tempfile::tempdir().unwrap();
        let stubs = folder.path().join("stubs");
        std::fs::create_dir(&stubs).unwrap();
        let calls = folder.path().join("calls");
        write_executable(&stubs.join("sleep"), "exit 0\n");
        write_executable(&stubs.join("systemctl"), &format!("echo \"systemctl $*\" >> '{}'\n", calls.display()));
        write_executable(&stubs.join("systemd-run"), &format!("echo \"systemd-run $*\" >> '{}'\n", calls.display()));
        let data = folder.path().join("data");
        std::fs::create_dir_all(data.join("calendar")).unwrap();
        let cache = r#"{"version":1,"year":2026,"fetched_at_unix_ms":1700000000000,"holidays":[{"date":20261225,"name":"기독탄신일"}]}"#;
        std::fs::write(data.join("calendar/holidays-2026.json"), cache).unwrap();
        Sandbox { folder }
    }

    fn calls(&self) -> Vec<String> {
        std::fs::read_to_string(self.folder.path().join("calls")).map(|text| text.lines().map(str::to_owned).collect()).unwrap_or_default()
    }

    fn run_at(&self, date: &str, hour: u32, minute: u32) -> Output {
        self.run_with(date, hour, minute, &[])
    }

    fn run_with(&self, date: &str, hour: u32, minute: u32, arguments: &[&str]) -> Output {
        let now = KstTime::from_kst_civil(KstDate::parse_yyyymmdd(date).unwrap(), TimeOfDay::hms(hour, minute, 0).unwrap()).unix();
        let wrapper = self.folder.path().join("stubs/collector");
        let binary = env!("CARGO_BIN_EXE_collector");
        write_executable(&wrapper, &format!("case \"$1\" in restart-window) exec '{binary}' \"$@\" --now {now} ;; *) exec '{binary}' \"$@\" ;; esac\n"));
        let path = format!("{}:{}", self.folder.path().join("stubs").display(), std::env::var("PATH").unwrap());
        Command::new(SCRIPT)
            .args(arguments)
            .env("PATH", path)
            .env("HOME", self.folder.path())
            .env("VALLY_COLLECTOR_BIN", &wrapper)
            .env("VALLY_SYSTEMD_USER_DIR", self.folder.path().join("units"))
            .env("VALLY_DATA", self.folder.path().join("data"))
            .env("VALLY_COLLECTOR_STABLE_SECONDS", "1")
            .output()
            .unwrap()
    }
}

fn write_rest_keys(home: &Path) {
    let config = home.join(".config/vally");
    std::fs::create_dir_all(&config).unwrap();
    let entry = |name: &str, role: &str| {
        let app_key = format!("FAKE-APPKEY-{name}");
        let secret = config.join(format!("{name}.env"));
        std::fs::write(&secret, format!("VALLY_COLLECTOR_APP_KEY={app_key}\nVALLY_COLLECTOR_APP_SECRET=FAKE-SECRET-VALUE-7777\n")).unwrap();
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
        serde_json::json!({"name": name, "active": true, "role": role, "broker": "kiwoom", "app_key_hash": broker_io::kiwoom::token_file::credential_id(&app_key), "secret_file": secret})
    };
    let keys = serde_json::json!({"version": 2, "keys": [entry("collect-01", "collect"), entry("spare-01", "spare"), entry("rest-01", "rest")]});
    std::fs::write(config.join("collector-keys.json"), keys.to_string()).unwrap();
}

#[test]
fn the_check_keeps_its_verdict_and_warns_on_stderr_while_shared_jobs_are_off() {
    let sandbox = Sandbox::new();
    write_rest_keys(sandbox.folder.path());
    let missing = sandbox.run_with("20261124", 23, 0, &["--check"]);
    assert!(missing.status.success(), "{}", String::from_utf8_lossy(&missing.stderr));
    let stdout = String::from_utf8_lossy(&missing.stdout);
    let stderr = String::from_utf8_lossy(&missing.stderr);
    assert!(stdout.starts_with("now\t") && !stdout.contains("공용"), "판정 출력은 그대로다: {stdout}");
    assert!(stderr.contains("경고") && stderr.contains("no_file") && stderr.contains("collector-shared.json"), "{stderr}");
    assert!(sandbox.calls().is_empty(), "검사는 아무것도 재시작하지 않는다: {:?}", sandbox.calls());

    let assignment = sandbox.folder.path().join(".config/vally/collector-shared.json");
    std::fs::write(&assignment, serde_json::json!({"version": 1, "jobs": {"probe": {"keys": ["rest-01"], "options": {"calls_per_tr": 2}}}}).to_string()).unwrap();
    let on = sandbox.run_with("20261124", 23, 0, &["--check"]);
    assert!(on.status.success());
    assert!(String::from_utf8_lossy(&on.stdout).starts_with("now\t"));
    assert!(on.stderr.is_empty(), "{}", String::from_utf8_lossy(&on.stderr));

    std::fs::write(&assignment, serde_json::json!({"version": 1, "jobs": {"probe": {"keys": ["collect-01"]}}}).to_string()).unwrap();
    let wrong = sandbox.run_with("20261124", 23, 0, &["--check"]);
    assert!(wrong.status.success());
    assert!(String::from_utf8_lossy(&wrong.stderr).contains("unusable"), "{}", String::from_utf8_lossy(&wrong.stderr));
}

#[test]
fn the_check_without_home_keeps_its_verdict_and_exit_code() {
    let sandbox = Sandbox::new();
    let wrapper = sandbox.folder.path().join("stubs/collector");
    write_executable(&wrapper, &format!("exec '{}' \"$@\"\n", env!("CARGO_BIN_EXE_collector")));
    let output = Command::new(SCRIPT)
        .arg("--check")
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap())
        .env("XDG_CONFIG_HOME", sandbox.folder.path().join("config"))
        .env("VALLY_COLLECTOR_BIN", &wrapper)
        .env("VALLY_DATA", sandbox.folder.path().join("data"))
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stderr}");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.starts_with("now\t") || stdout.starts_with("wait\t"), "{stdout}");
    assert!(stderr.contains("HOME이 없어 공용 자료 설정을 검사하지 못했습니다"), "{stderr}");
}

fn script_path() -> PathBuf {
    PathBuf::from(SCRIPT).canonicalize().unwrap()
}

#[test]
fn the_real_check_decides_between_restart_and_reservation_for_the_script() {
    let inside = Sandbox::new();
    let output = inside.run_at("20261124", 12, 0);
    let wrapper = inside.folder.path().join("stubs/collector");
    let units = inside.folder.path().join("units");
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let calls = inside.calls();
    assert_eq!(calls.len(), 2, "{calls:?}");
    assert_eq!(calls[0], "systemctl --user stop vally-collector-restart.timer");
    assert_eq!(
        calls[1],
        format!("systemd-run --user --unit=vally-collector-restart --on-calendar=2026-11-24 22:05:00 Asia/Seoul --setenv=VALLY_COLLECTOR_SERVICE=vally-collector.service --setenv=VALLY_COLLECTOR_STABLE_SECONDS=1 --setenv=VALLY_COLLECTOR_BIN={} --setenv=VALLY_SYSTEMD_USER_DIR={} --collect {} --scheduled", wrapper.display(), units.display(), script_path().display())
    );

    let outside = Sandbox::new();
    let output = outside.run_at("20261124", 23, 0);
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(outside.calls().contains(&"systemctl --user restart vally-collector.service".to_owned()), "{:?}", outside.calls());

    let holiday = Sandbox::new();
    assert!(holiday.run_at("20261225", 12, 0).status.success());
    assert!(holiday.calls().contains(&"systemctl --user restart vally-collector.service".to_owned()));
}
