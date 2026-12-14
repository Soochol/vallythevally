use crate::common;

use std::ffi::OsStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{ScriptedTransport, Server};
use server::kiwoom::link::LinkState;

const OFF_HOURS_CLOCK: &str = "20261108020000";

fn static_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dir = root.join("dist");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
    dir
}

fn panic_text(error: tokio::task::JoinError) -> String {
    let payload = error.into_panic();
    payload.downcast_ref::<String>().cloned().or_else(|| payload.downcast_ref::<&str>().map(|text| (*text).to_owned())).unwrap_or_default()
}

#[tokio::test]
async fn a_request_outside_the_script_fails_the_waiting_test_within_seconds() {
    let fake = ScriptedTransport::new();
    let tmp = tempfile::tempdir().unwrap();
    let server = Arc::new(Server::spawn_with(&fake, &tmp.path().join("run/server.lock"), &static_dir(tmp.path()), &[("VALLY_CLOCK_START", OsStr::new(OFF_HOURS_CLOCK))]));
    let base = format!("http://{}", server.addr().await);
    server.wait_for_state(|state| *state == LinkState::Connected).await;

    let started = Instant::now();
    let waiter = {
        let server = server.clone();
        tokio::spawn(async move { server.wait_for_state(|state| *state == LinkState::NoKey).await })
    };
    let _ = reqwest::get(format!("{base}/api/symbols/005930/trades")).await;
    let outcome = tokio::time::timeout(Duration::from_secs(8), waiter).await.expect("대본 밖 요청이 8초 안에 시험을 실패시키지 못했다");
    let message = panic_text(outcome.unwrap_err());
    assert!(message.contains("대본에 없는 요청이 왔습니다") && message.contains("ka10003"), "{message}");
    assert!(started.elapsed() < Duration::from_secs(8), "{:?}", started.elapsed());
}

#[tokio::test]
async fn a_test_that_outlasts_its_real_time_limit_stops_with_what_it_was_waiting_for() {
    let fake = ScriptedTransport::new();
    let tmp = tempfile::tempdir().unwrap();
    let server = Arc::new(Server::spawn_with(&fake, &tmp.path().join("run/server.lock"), &static_dir(tmp.path()), &[("VALLY_TEST_TIME_LIMIT_SECS", OsStr::new("2")), ("VALLY_CLOCK_START", OsStr::new(OFF_HOURS_CLOCK))]));
    server.addr().await;
    server.wait_for_state(|state| *state == LinkState::Connected).await;

    let started = Instant::now();
    let waiter = {
        let server = server.clone();
        tokio::spawn(async move { server.wait_until("오지 않을 일", || false).await })
    };
    let outcome = tokio::time::timeout(Duration::from_secs(8), waiter).await.expect("시간 제한이 시험을 멈추지 못했다");
    let message = panic_text(outcome.unwrap_err());
    assert!(message.contains("실제 시간 2초 안에 끝나지 않았습니다") && message.contains("오지 않을 일"), "{message}");
    assert!(started.elapsed() < Duration::from_secs(8), "{:?}", started.elapsed());
}
