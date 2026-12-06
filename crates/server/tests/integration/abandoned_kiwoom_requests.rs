use crate::common;

use std::path::{Path, PathBuf};
use std::time::Duration;

use common::support::{Hold, fixture};
use common::{ScriptedTransport, Server};
use server::kiwoom::api::ApiId;
use server::kiwoom::link::LinkState;
use server::kiwoom::rest::QueueDepth;

const CLOCK_START: &str = "20261108100000";
const ISSUE_INTERVAL_JUMP_SECS: i64 = 601;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const FIRST_BOOK: &str = "/api/symbols/005930/order-book?venue=krx";
const SECOND_BOOK: &str = "/api/symbols/005930/order-book?venue=combined";

struct Running {
    _tmp: tempfile::TempDir,
    fake: ScriptedTransport,
    server: Server,
    client: reqwest::Client,
    base: String,
}

struct QueueHold {
    hold: Hold,
    refresh: tokio::task::JoinHandle<Result<server::kiwoom::auth::TokenGen, server::kiwoom::rest::KiwoomError>>,
}

impl QueueHold {
    async fn release(self) {
        self.hold.release();
        tokio::time::timeout(REQUEST_TIMEOUT, self.refresh).await.expect("토큰 갱신이 끝나지 않았다").unwrap().unwrap();
    }
}

async fn start_connected() -> Running {
    let tmp = tempfile::tempdir().unwrap();
    let lock: PathBuf = tmp.path().join("run/server.lock");
    let dist: &Path = &tmp.path().join("dist");
    std::fs::create_dir_all(dist).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html>").unwrap();
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10004", 200, fixture("ka10004_005930_AL"));
    let pairs = [("VALLY_KIWOOM_CONNECT", "off"), ("VALLY_CLOCK_START", CLOCK_START)];
    let overrides: Vec<_> = pairs.iter().map(|(key, value)| (*key, std::ffi::OsStr::new(*value))).collect();
    let server = Server::spawn_with(&fake, &lock, dist, &overrides);
    let base = format!("http://{}", server.addr().await);
    let client = reqwest::Client::builder().no_proxy().connect_timeout(REQUEST_TIMEOUT).build().unwrap();
    assert_eq!(server.connect(false).await, LinkState::Connected);
    Running { _tmp: tmp, fake, server, client, base }
}

impl Running {
    async fn pause_queue(&self) -> QueueHold {
        self.server.clock().jump(ISSUE_INTERVAL_JUMP_SECS);
        let hold = self.fake.hold("token refresh", |call| call.api_id == "au10001");
        let rest = self.server.rest();
        let refresh = tokio::spawn(async move { rest.issue_token().await });
        hold.arrived().await;
        QueueHold { hold, refresh }
    }

    fn ask(&self, path: &'static str) -> tokio::task::JoinHandle<u16> {
        let client = self.client.clone();
        let url = format!("{}{path}", self.base);
        tokio::spawn(async move { client.get(url).send().await.unwrap().status().as_u16() })
    }

    fn books_asked(&self) -> Vec<String> {
        self.fake.calls().into_iter().filter(|c| c.api_id == "ka10004").map(|c| c.body["stk_cd"].as_str().unwrap().to_owned()).collect()
    }

    async fn wait_for_queue(&self, expected: QueueDepth) {
        self.server.wait_until(&format!("호가 대기열 상태 {expected:?}"), || self.server.rest().queue_depth(ApiId::Ka10004) == expected).await;
    }
}

async fn answered(request: tokio::task::JoinHandle<u16>) -> u16 {
    tokio::time::timeout(REQUEST_TIMEOUT, request).await.expect("응답이 오지 않았다").unwrap()
}

#[tokio::test]
async fn a_request_the_client_dropped_while_it_waited_in_the_queue_is_never_sent() {
    let running = start_connected().await;
    let paused = running.pause_queue().await;
    let first = running.ask(FIRST_BOOK);
    running.wait_for_queue(QueueDepth { queued: 1, abandoned: 0 }).await;
    let dropped = running.ask(SECOND_BOOK);
    running.wait_for_queue(QueueDepth { queued: 2, abandoned: 0 }).await;
    assert!(running.books_asked().is_empty(), "대기열이 막혀 있어 첫 요청도 아직 나가지 않았다");
    dropped.abort();
    let _ = dropped.await;
    running.wait_for_queue(QueueDepth { queued: 2, abandoned: 1 }).await;
    paused.release().await;
    assert_eq!(answered(first).await, 200);
    running.wait_for_queue(QueueDepth { queued: 0, abandoned: 0 }).await;
    assert_eq!(running.books_asked(), ["005930"], "끊긴 요청은 대기열이 풀려도 나가지 않는다");
    running.server.stop().await;
}

#[tokio::test]
async fn the_same_request_kept_by_the_client_is_sent_after_the_spacing() {
    let running = start_connected().await;
    let paused = running.pause_queue().await;
    let first = running.ask(FIRST_BOOK);
    running.wait_for_queue(QueueDepth { queued: 1, abandoned: 0 }).await;
    let kept = running.ask(SECOND_BOOK);
    running.wait_for_queue(QueueDepth { queued: 2, abandoned: 0 }).await;
    assert!(running.books_asked().is_empty(), "대기열이 막혀 있어 요청이 아직 나가지 않았다");
    paused.release().await;
    assert_eq!((answered(first).await, answered(kept).await), (200, 200));
    let mut asked = running.books_asked();
    asked.sort();
    assert_eq!(asked, ["005930", "005930_AL"]);
    running.server.stop().await;
}
