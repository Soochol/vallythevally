use crate::common;

use api::clock::{Clock, ManualClock};
use api::config::{ApiConfig, PublicUrl};
use api::store::{IdentityEntry, NewPendingLogin, PENDING_LOGIN_SECONDS, Store, TermsVersion};
use common::{Browser, Harness, START_SECS, TICKET_SEED, without_auto_advance};
use contract::session::{LoginProvider, SessionView};
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;
const YEAR_MS: i64 = 365 * DAY_MS;

struct Arena {
    harness: Harness,
    base: String,
    operator: Browser,
    alice: Browser,
    bob: Browser,
    alice_account: AccountId,
}

async fn session_of(browser: &mut Browser, base: &str) -> SessionView {
    browser.get(&format!("{base}/v1/session")).await.json().await.unwrap()
}

async fn set_nickname(browser: &mut Browser, nickname: &str) {
    let resp = browser.send(Method::PUT, "/v1/profile/nickname", &json!({ "nickname": nickname }).to_string()).await;
    assert_eq!(resp.status(), 200);
}

async fn arena() -> Arena {
    let harness = Harness::start().await;
    harness.idp.set_nickname("");
    let mut operator = harness.login("google", "req-op").await;
    let mut alice = harness.login("google", "req-alice").await;
    let bob = harness.login("google", "req-bob").await;
    let operator_account = session_of(&mut operator, &harness.base).await.account;
    let alice_account = session_of(&mut alice, &harness.base).await.account;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(operator_account);
        })
        .await;
    Arena {
        operator: operator.on(base.clone()),
        alice: alice.on(base.clone()),
        bob: bob.on(base.clone()),
        alice_account,
        base,
        harness,
    }
}

fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&[0u8; 4]);
    out
}

fn sample_png_with_exif() -> Vec<u8> {
    let mut raw = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&32u32.to_be_bytes());
    ihdr[4..8].copy_from_slice(&16u32.to_be_bytes());
    ihdr[8] = 8;
    ihdr[9] = 2;
    raw.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    raw.extend_from_slice(&png_chunk(b"eXIf", b"Exif\0\0SecretReqGps37.5665"));
    raw.extend_from_slice(&png_chunk(b"tEXt", b"Software\0SecretReqCam"));
    raw.extend_from_slice(&png_chunk(b"IDAT", &[10, 20, 30, 40]));
    raw.extend_from_slice(&png_chunk(b"IEND", &[]));
    raw
}

fn sample_jpeg_with_exif() -> Vec<u8> {
    let mut raw = vec![0xFF, 0xD8];
    let exif = b"Exif\0\0CanonReq-GPS-37.5665N";
    raw.extend_from_slice(&[0xFF, 0xE1]);
    raw.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    raw.extend_from_slice(exif);
    raw.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x40, 0x00, 0x80, 0x01, 0x01, 0x11, 0x00]);
    raw.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
    raw.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0x56]);
    raw.extend_from_slice(&[0xFF, 0xD9]);
    raw
}

async fn upload_request_image(browser: &Browser, content_type: &str, bytes: Vec<u8>) -> reqwest::Response {
    let mut req = browser
        .http
        .post(format!("{}/v1/requests/images", browser.base))
        .header("origin", &browser.base)
        .header("content-type", content_type)
        .body(bytes);
    let cookies: Vec<String> = browser.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
    if !cookies.is_empty() {
        req = req.header("cookie", cookies.join("; "));
    }
    req.send().await.unwrap()
}

async fn open_sse(browser: &Browser, path: &str) -> reqwest::Response {
    let mut req = browser.http.get(format!("{}{path}", browser.base));
    let cookies: Vec<String> = browser.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
    if !cookies.is_empty() {
        req = req.header("cookie", cookies.join("; "));
    }
    let response = req.send().await.unwrap();
    assert_eq!(response.status(), 200);
    response
}

async fn read_sse_frame(response: &mut reqwest::Response, buf: &mut String) -> (Option<String>, Option<String>, String) {
    loop {
        if let Some(idx) = buf.find("\n\n") {
            let block = buf[..idx].to_owned();
            buf.drain(..idx + 2);
            let mut id = None;
            let mut event = None;
            let mut data_lines = Vec::new();
            for line in block.lines() {
                if let Some(val) = line.strip_prefix("id:") {
                    id = Some(val.trim().to_owned());
                } else if let Some(val) = line.strip_prefix("event:") {
                    event = Some(val.trim().to_owned());
                } else if let Some(val) = line.strip_prefix("data:") {
                    data_lines.push(val.trim_start().to_owned());
                }
            }
            if id.is_some() || event.is_some() || !data_lines.is_empty() {
                return (id, event, data_lines.join("\n"));
            }
            continue;
        }
        let chunk = tokio::time::timeout(Duration::from_secs(3), response.chunk())
            .await
            .expect("SSE timeout")
            .unwrap()
            .expect("SSE closed early");
        buf.push_str(&String::from_utf8_lossy(&chunk));
    }
}

fn sample_screen_context() -> Value {
    json!({
        "screen": "/chart",
        "browser": "Chrome 131",
        "viewport": "1440x900",
        "appVersion": "2026.12.21"
    })
}

#[tokio::test]
async fn lifecycle_images_ops_queue_inbox_sse_and_status_transitions() {
    let mut a = arena().await;

    let mut uploaded_ids = Vec::new();
    for idx in 0..5 {
        let (ct, bytes) = if idx % 2 == 0 {
            ("image/png", sample_png_with_exif())
        } else {
            ("image/jpeg", sample_jpeg_with_exif())
        };
        let resp = upload_request_image(&a.alice, ct, bytes).await;
        assert_eq!(resp.status(), 201);
        let meta: Value = resp.json().await.unwrap();
        let id = meta["id"].as_str().unwrap().to_owned();
        assert_eq!(meta["url"].as_str().unwrap(), format!("/v1/requests/images/{id}"));
        uploaded_ids.push(id);
    }

    let png_get = a.alice.get(&format!("{}/v1/requests/images/{}", a.base, uploaded_ids[0])).await;
    assert_eq!(png_get.status(), 200);
    assert_eq!(png_get.headers()["content-type"], "image/png");
    assert_eq!(png_get.headers()["x-content-type-options"], "nosniff");
    let png_bytes = png_get.bytes().await.unwrap();
    assert!(!png_bytes.windows(4).any(|w| w == b"Exif" || w == b"eXIf" || w == b"tEXt"));
    assert!(!png_bytes.windows(9).any(|w| w == b"SecretReq"));

    let jpeg_get = a.alice.get(&format!("{}/v1/requests/images/{}", a.base, uploaded_ids[1])).await;
    assert_eq!(jpeg_get.status(), 200);
    assert_eq!(jpeg_get.headers()["content-type"], "image/jpeg");
    let jpeg_bytes = jpeg_get.bytes().await.unwrap();
    assert!(!jpeg_bytes.windows(4).any(|w| w == b"Exif"));
    assert!(!jpeg_bytes.windows(8).any(|w| w == b"CanonReq"));

    let too_many = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "다섯 장 첨부", "imageIds": uploaded_ids }).to_string())
        .await;
    assert_eq!(too_many.status(), 400);

    let duplicate = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "중복 첨부", "imageIds": [&uploaded_ids[0], &uploaded_ids[0]] }).to_string())
        .await;
    assert_eq!(duplicate.status(), 400);

    let cross_attach = a
        .bob
        .post("/v1/requests", &json!({ "kind": "other", "body": "남의 이미지", "imageIds": [&uploaded_ids[0]] }).to_string())
        .await;
    assert_eq!(cross_attach.status(), 400);

    let req1_resp = a
        .alice
        .post(
            "/v1/requests",
            &json!({
                "kind": "feature",
                "body": "차트 단축키 추가 요청\n두 번째 줄 상세 설명",
                "imageIds": &uploaded_ids[..4]
            })
            .to_string(),
        )
        .await;
    assert_eq!(req1_resp.status(), 201);
    let req1: Value = req1_resp.json().await.unwrap();
    let req1_id = req1["id"].as_str().unwrap().to_owned();
    assert_eq!(req1["kind"], "feature");
    assert_eq!(req1["status"], "waiting");
    assert_eq!(req1["firstLine"], "차트 단축키 추가 요청");
    assert_eq!(req1["authorName"], "사용자");
    assert!(req1["screenContext"].is_null());
    assert_eq!(req1["images"].as_array().unwrap().len(), 4);
    assert_eq!(req1["messages"].as_array().unwrap().len(), 1);
    assert_eq!(req1["hasUnreadReply"], false);

    let reuse_attached = a
        .alice
        .post("/v1/requests", &json!({ "kind": "other", "body": "재사용 시도", "imageIds": [&uploaded_ids[0]] }).to_string())
        .await;
    assert_eq!(reuse_attached.status(), 400);

    set_nickname(&mut a.alice, "요청앨리스").await;
    a.harness.clock.advance_ms(5_000);
    let req2_resp = a
        .alice
        .post(
            "/v1/requests",
            &json!({
                "kind": "bug",
                "body": "모바일 스크롤 오류",
                "screenContext": sample_screen_context()
            })
            .to_string(),
        )
        .await;
    assert_eq!(req2_resp.status(), 201);
    let req2: Value = req2_resp.json().await.unwrap();
    let req2_id = req2["id"].as_str().unwrap().to_owned();
    assert_eq!(req2["authorName"], "요청앨리스");
    assert_eq!(req2["screenContext"], sample_screen_context());

    a.harness.clock.advance_ms(5_000);
    let bob_req: Value = a
        .bob
        .post("/v1/requests", &json!({ "kind": "other", "body": "기타 문의드립니다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let bob_req_id = bob_req["id"].as_str().unwrap().to_owned();

    let alice_list: Value = a.alice.get(&format!("{}/v1/requests", a.base)).await.json().await.unwrap();
    assert_eq!(alice_list["unreadCount"], 0);
    let alice_items = alice_list["items"].as_array().unwrap();
    assert_eq!(alice_items.len(), 2);
    assert_eq!(alice_items[0]["id"], req2_id);
    assert_eq!(alice_items[1]["id"], req1_id);
    assert_eq!(alice_items[1]["firstLine"], "차트 단축키 추가 요청");

    let ops_summary: Value = a.operator.get(&format!("{}/v1/ops/requests/summary", a.base)).await.json().await.unwrap();
    assert_eq!(ops_summary["waitingCount"], 3);

    let ops_todo: Value = a.operator.get(&format!("{}/v1/ops/requests", a.base)).await.json().await.unwrap();
    assert_eq!(ops_todo["waitingCount"], 3);
    assert_eq!(ops_todo["totalCount"], 3);
    let todo_ids: Vec<&str> = ops_todo["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(todo_ids, vec![req1_id.as_str(), req2_id.as_str(), bob_req_id.as_str()]);

    let ops_all: Value = a.operator.get(&format!("{}/v1/ops/requests?filter=all", a.base)).await.json().await.unwrap();
    let all_ids: Vec<&str> = ops_all["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(all_ids, vec![bob_req_id.as_str(), req2_id.as_str(), req1_id.as_str()]);

    let mut alice_sse = open_sse(&a.alice, "/v1/live").await;
    let mut alice_buf = String::new();
    let (_, ready_ev, _) = read_sse_frame(&mut alice_sse, &mut alice_buf).await;
    assert_eq!(ready_ev.as_deref(), Some("ready"));

    let mut bob_sse = open_sse(&a.bob, "/v1/live").await;
    let mut bob_buf = String::new();
    let (_, bob_ready, _) = read_sse_frame(&mut bob_sse, &mut bob_buf).await;
    assert_eq!(bob_ready.as_deref(), Some("ready"));

    let reply_resp = a
        .operator
        .post(&format!("/v1/ops/requests/{req1_id}/replies"), &json!({ "body": "단축키 지원 예정입니다.\n다음 배포에 반영합니다." }).to_string())
        .await;
    assert_eq!(reply_resp.status(), 201);
    let replied: Value = reply_resp.json().await.unwrap();
    assert_eq!(replied["status"], "answered");
    assert_eq!(replied["lastMessageRole"], "ops");
    assert_eq!(replied["hasUnreadReply"], true);
    let msgs = replied["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[1]["authorRole"], "ops");
    assert_eq!(msgs[1]["authorName"], "리트레이딩 운영");

    let (_, inbox_ev, inbox_data) = read_sse_frame(&mut alice_sse, &mut alice_buf).await;
    assert_eq!(inbox_ev.as_deref(), Some("inbox"));
    let sse_item: Value = serde_json::from_str(&inbox_data).unwrap();
    assert_eq!(sse_item["kind"], "request_reply");
    assert_eq!(sse_item["refId"], req1_id);
    assert_eq!(sse_item["title"], "요청에 답변이 왔습니다");
    assert_eq!(sse_item["body"], "단축키 지원 예정입니다.");

    assert!(tokio::time::timeout(Duration::from_millis(120), bob_sse.chunk()).await.is_err());

    let alice_inbox: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(alice_inbox["unreadCount"], 1);
    assert_eq!(alice_inbox["notifications"][0]["kind"], "request_reply");
    assert_eq!(alice_inbox["notifications"][0]["refId"], req1_id);

    let alice_list_unread: Value = a.alice.get(&format!("{}/v1/requests", a.base)).await.json().await.unwrap();
    assert_eq!(alice_list_unread["unreadCount"], 1);
    let req1_summary = alice_list_unread["items"].as_array().unwrap().iter().find(|i| i["id"] == req1_id).unwrap();
    assert_eq!(req1_summary["hasUnreadReply"], true);
    assert_eq!(req1_summary["status"], "answered");

    let ops_summary_after_reply: Value = a.operator.get(&format!("{}/v1/ops/requests/summary", a.base)).await.json().await.unwrap();
    assert_eq!(ops_summary_after_reply["waitingCount"], 2);

    assert_eq!(a.alice.post(&format!("/v1/requests/{req1_id}/read"), "{}").await.status(), 204);
    let alice_list_read: Value = a.alice.get(&format!("{}/v1/requests", a.base)).await.json().await.unwrap();
    assert_eq!(alice_list_read["unreadCount"], 0);
    let alice_inbox_read: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(alice_inbox_read["unreadCount"], 0);
    assert!(alice_inbox_read["notifications"][0]["readAtMs"].is_i64());

    a.harness.clock.advance_ms(2_000);
    let followup_resp = a
        .alice
        .post(&format!("/v1/requests/{req1_id}/messages"), &json!({ "body": "혹시 Alt+1도 가능할까요?" }).to_string())
        .await;
    assert_eq!(followup_resp.status(), 201);
    let followup: Value = followup_resp.json().await.unwrap();
    assert_eq!(followup["status"], "waiting");
    assert_eq!(followup["lastMessageRole"], "user");
    assert_eq!(followup["messages"].as_array().unwrap().len(), 3);
    assert_eq!(followup["hasUnreadReply"], false);

    let ops_summary_after_followup: Value = a.operator.get(&format!("{}/v1/ops/requests/summary", a.base)).await.json().await.unwrap();
    assert_eq!(ops_summary_after_followup["waitingCount"], 3);

    a.harness.clock.advance_ms(2_000);
    let done_user_last: Value = a
        .operator
        .post(&format!("/v1/ops/requests/{req1_id}/status"), &json!({ "action": "done" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done_user_last["status"], "done");
    assert!(done_user_last["closedAtMs"].is_i64());

    let reopen_user_last: Value = a
        .operator
        .post(&format!("/v1/ops/requests/{req1_id}/status"), &json!({ "action": "reopen" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(reopen_user_last["status"], "waiting");
    assert!(reopen_user_last["closedAtMs"].is_null());

    a.harness.clock.advance_ms(2_000);
    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/requests/{req1_id}/replies"), &json!({ "body": "Alt+1도 함께 검토하겠습니다" }).to_string())
            .await
            .status(),
        201
    );
    let done_ops_last: Value = a
        .operator
        .send(Method::PATCH, &format!("/v1/ops/requests/{req1_id}/status"), &json!({ "action": "done" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done_ops_last["status"], "done");
    assert!(done_ops_last["closedAtMs"].is_i64());

    let reopen_ops_last: Value = a
        .operator
        .send(Method::PATCH, &format!("/v1/ops/requests/{req1_id}/status"), &json!({ "action": "reopen" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(reopen_ops_last["status"], "answered");
    assert!(reopen_ops_last["closedAtMs"].is_null());
}

#[tokio::test]
async fn bug_screen_context_rules() {
    let mut a = arena().await;

    let bug_with_ctx: Value = a
        .alice
        .post("/v1/requests", &json!({ "kind": "bug", "body": "버그 리포트", "screenContext": sample_screen_context() }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let bug_id = bug_with_ctx["id"].as_str().unwrap().to_owned();
    assert_eq!(bug_with_ctx["screenContext"], sample_screen_context());

    let ops_bug: Value = a.operator.get(&format!("{}/v1/ops/requests/{bug_id}", a.base)).await.json().await.unwrap();
    assert_eq!(ops_bug["screenContext"], sample_screen_context());

    let bug_null_ctx: Value = a
        .alice
        .post("/v1/requests", &json!({ "kind": "bug", "body": "화면 정보 끈 오류", "screenContext": null }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert!(bug_null_ctx["screenContext"].is_null());

    let feature_with_ctx = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "기능 요청", "screenContext": sample_screen_context() }).to_string())
        .await;
    assert_eq!(feature_with_ctx.status(), 400);

    let other_with_ctx = a
        .alice
        .post("/v1/requests", &json!({ "kind": "other", "body": "기타 문의", "screenContext": sample_screen_context() }).to_string())
        .await;
    assert_eq!(other_with_ctx.status(), 400);

    let bad_ctx = a
        .alice
        .post(
            "/v1/requests",
            &json!({
                "kind": "bug",
                "body": "잘못된 화면 정보",
                "screenContext": { "screen": "  ", "browser": "Chrome", "viewport": "100x100", "appVersion": "1.0" }
            })
            .to_string(),
        )
        .await;
    assert_eq!(bad_ctx.status(), 400);
}

#[tokio::test]
async fn authorization_matrix_across_every_route() {
    let mut a = arena().await;

    let img_attached: Value = upload_request_image(&a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let attached_img_id = img_attached["id"].as_str().unwrap().to_owned();
    let img_orphan: Value = upload_request_image(&a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let orphan_img_id = img_orphan["id"].as_str().unwrap().to_owned();

    let created: Value = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "비공개 요청", "imageIds": [&attached_img_id] }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let req_id = created["id"].as_str().unwrap().to_owned();

    let anon = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let unauth_cases: Vec<(Method, String, Option<&str>, Vec<u8>)> = vec![
        (Method::GET, "/v1/requests".to_owned(), None, Vec::new()),
        (Method::POST, "/v1/requests".to_owned(), Some("application/json"), json!({ "kind": "other", "body": "무단" }).to_string().into_bytes()),
        (Method::GET, format!("/v1/requests/{req_id}"), None, Vec::new()),
        (Method::POST, format!("/v1/requests/{req_id}/read"), None, Vec::new()),
        (Method::POST, format!("/v1/requests/{req_id}/messages"), None, Vec::new()),
        (Method::DELETE, format!("/v1/requests/{req_id}"), None, Vec::new()),
        (Method::POST, "/v1/requests/images".to_owned(), Some("image/png"), sample_png_with_exif()),
        (Method::GET, format!("/v1/requests/images/{attached_img_id}"), None, Vec::new()),
        (Method::GET, "/v1/ops/requests".to_owned(), None, Vec::new()),
        (Method::GET, "/v1/ops/requests/summary".to_owned(), None, Vec::new()),
        (Method::GET, format!("/v1/ops/requests/{req_id}"), None, Vec::new()),
        (Method::POST, format!("/v1/ops/requests/{req_id}/replies"), None, Vec::new()),
        (Method::POST, format!("/v1/ops/requests/{req_id}/status"), None, Vec::new()),
        (Method::PATCH, format!("/v1/ops/requests/{req_id}/status"), None, Vec::new()),
    ];
    for (method, path, content_type, body) in unauth_cases {
        let mut req = anon.request(method.clone(), format!("{}{path}", a.base));
        if let Some(ct) = content_type {
            req = req.header("content-type", ct);
        }
        if !body.is_empty() {
            req = req.body(body);
        }
        let resp = req.send().await.unwrap();
        assert_eq!(resp.status(), 401, "expected 401 for unauthenticated {method} {path}");
    }

    assert_eq!(a.alice.get(&format!("{}/v1/ops/requests", a.base)).await.status(), 403);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/requests/summary", a.base)).await.status(), 403);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/requests/{req_id}", a.base)).await.status(), 403);
    assert_eq!(a.alice.post(&format!("/v1/ops/requests/{req_id}/replies"), &json!({ "body": "위장 답변" }).to_string()).await.status(), 403);
    assert_eq!(a.alice.post(&format!("/v1/ops/requests/{req_id}/status"), &json!({ "action": "done" }).to_string()).await.status(), 403);
    assert_eq!(
        a.alice
            .send(Method::PATCH, &format!("/v1/ops/requests/{req_id}/status"), &json!({ "action": "done" }).to_string())
            .await
            .status(),
        403
    );

    let bob_list: Value = a.bob.get(&format!("{}/v1/requests", a.base)).await.json().await.unwrap();
    assert!(bob_list["items"].as_array().unwrap().is_empty());
    assert_eq!(a.bob.get(&format!("{}/v1/requests/{req_id}", a.base)).await.status(), 404);
    assert_eq!(a.bob.post(&format!("/v1/requests/{req_id}/read"), "{}").await.status(), 404);
    assert_eq!(a.bob.post(&format!("/v1/requests/{req_id}/messages"), &json!({ "body": "침입" }).to_string()).await.status(), 404);
    assert_eq!(a.bob.send(Method::DELETE, &format!("/v1/requests/{req_id}"), "{}").await.status(), 404);
    assert_eq!(a.bob.get(&format!("{}/v1/requests/images/{attached_img_id}", a.base)).await.status(), 404);
    assert_eq!(a.bob.get(&format!("{}/v1/requests/images/{orphan_img_id}", a.base)).await.status(), 404);

    assert_eq!(a.operator.get(&format!("{}/v1/requests/images/{attached_img_id}", a.base)).await.status(), 200);
    assert_eq!(a.operator.get(&format!("{}/v1/ops/requests/{req_id}", a.base)).await.status(), 200);
}

#[tokio::test]
async fn delete_request_and_account_closure_erase_all_data() {
    let mut a = arena().await;
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(a.harness.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();

    let img1: Value = upload_request_image(&a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let img1_id = img1["id"].as_str().unwrap().to_owned();
    let req1: Value = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "지울 요청", "imageIds": [&img1_id] }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let req1_id = req1["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/requests/{req1_id}/replies"), &json!({ "body": "답변" }).to_string())
            .await
            .status(),
        201
    );

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/requests/{req1_id}"), "{}").await.status(), 204);
    assert_eq!(a.alice.get(&format!("{}/v1/requests/{req1_id}", a.base)).await.status(), 404);
    assert_eq!(a.alice.get(&format!("{}/v1/requests/images/{img1_id}", a.base)).await.status(), 404);
    assert_eq!(a.operator.get(&format!("{}/v1/requests/images/{img1_id}", a.base)).await.status(), 404);

    let req1_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_requests WHERE id = $1").bind(&req1_id).fetch_one(&pool).await.unwrap();
    let msg1_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_request_messages WHERE request_id = $1").bind(&req1_id).fetch_one(&pool).await.unwrap();
    let img1_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_request_images WHERE id = $1").bind(&img1_id).fetch_one(&pool).await.unwrap();
    let inbox1_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_inbox_items WHERE kind = 'request_reply' AND ref_id = $1")
        .bind(&req1_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!((req1_rows, msg1_rows, img1_rows, inbox1_rows), (0, 0, 0, 0));

    let img2: Value = upload_request_image(&a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let img2_id = img2["id"].as_str().unwrap().to_owned();
    let orphan_img: Value = upload_request_image(&a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let orphan_img_id = orphan_img["id"].as_str().unwrap().to_owned();
    let req2: Value = a
        .alice
        .post("/v1/requests", &json!({ "kind": "bug", "body": "탈퇴 전 요청", "imageIds": [&img2_id] }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let req2_id = req2["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/requests/{req2_id}/replies"), &json!({ "body": "답변입니다" }).to_string())
            .await
            .status(),
        201
    );

    let bob_req: Value = a
        .bob
        .post("/v1/requests", &json!({ "kind": "other", "body": "밥의 요청은 남아야 한다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let bob_req_id = bob_req["id"].as_str().unwrap().to_owned();

    assert_eq!(a.alice.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    let alice_key = a.alice_account.to_base64url();
    let remaining_reqs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_requests WHERE author_account = $1").bind(&alice_key).fetch_one(&pool).await.unwrap();
    let remaining_msgs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_request_messages WHERE request_id = $1").bind(&req2_id).fetch_one(&pool).await.unwrap();
    let remaining_imgs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_request_images WHERE owner_account = $1").bind(&alice_key).fetch_one(&pool).await.unwrap();
    let remaining_subs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_request_submissions WHERE account_id = $1").bind(&alice_key).fetch_one(&pool).await.unwrap();
    let remaining_inbox: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_inbox_items WHERE account_id = $1").bind(&alice_key).fetch_one(&pool).await.unwrap();
    assert_eq!((remaining_reqs, remaining_msgs, remaining_imgs, remaining_subs, remaining_inbox), (0, 0, 0, 0, 0));
    assert_eq!(a.operator.get(&format!("{}/v1/requests/images/{orphan_img_id}", a.base)).await.status(), 404);
    assert_eq!(a.bob.get(&format!("{}/v1/requests/{bob_req_id}", a.base)).await.status(), 200);
}

#[tokio::test]
async fn rate_limit_ten_requests_per_24_hours_survives_deletion_and_resets_after_window() {
    let mut a = arena().await;

    let mut ids = Vec::new();
    for i in 0..10 {
        let resp = a
            .alice
            .post("/v1/requests", &json!({ "kind": "feature", "body": format!("요청 {i}") }).to_string())
            .await;
        assert_eq!(resp.status(), 201, "request {i} should succeed");
        let body: Value = resp.json().await.unwrap();
        ids.push(body["id"].as_str().unwrap().to_owned());
        a.harness.clock.advance_ms(10_000);
    }

    let blocked = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "11번째 요청" }).to_string())
        .await;
    assert_eq!(blocked.status(), 429);
    let retry_after: i64 = blocked.headers()["retry-after"].to_str().unwrap().parse().unwrap();
    assert!(retry_after > 0);
    let blocked_body: Value = blocked.json().await.unwrap();
    assert_eq!(blocked_body["code"], "rate_limited");
    assert_eq!(blocked_body["message"], "요청은 24시간에 10건까지 보낼 수 있습니다");

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/requests/{}", ids[0]), "{}").await.status(), 204);
    let still_blocked = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "삭제 후 재시도" }).to_string())
        .await;
    assert_eq!(still_blocked.status(), 429);

    let bob_ok = a
        .bob
        .post("/v1/requests", &json!({ "kind": "other", "body": "다른 계정은 영향 없음" }).to_string())
        .await;
    assert_eq!(bob_ok.status(), 201);

    let t_first_expires = START_SECS * 1_000 + DAY_MS;
    a.harness.clock.advance_ms(t_first_expires - a.harness.clock.now_ms());
    let allowed = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "24시간 경과 후 요청" }).to_string())
        .await;
    assert_eq!(allowed.status(), 201);

    let blocked_again = a
        .alice
        .post("/v1/requests", &json!({ "kind": "feature", "body": "다시 10건 한도 도달" }).to_string())
        .await;
    assert_eq!(blocked_again.status(), 429);
}

async fn sql_count(pool: &SqlitePool, query: &'static str) -> i64 {
    without_auto_advance(sqlx::query_scalar::<_, i64>(query).fetch_one(pool)).await.unwrap()
}

async fn wait_for_sql_count(pool: &SqlitePool, query: &'static str, expected: i64) {
    for _ in 0..100 {
        if sql_count(pool, query).await == expected {
            return;
        }
        tokio::task::yield_now().await;
        tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(5))).await.unwrap();
    }
    assert_eq!(sql_count(pool, query).await, expected);
}

fn paused_browser(base: &str) -> Browser {
    Browser {
        http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).pool_max_idle_per_host(0).build().unwrap(),
        base: base.to_owned(),
        cookies: BTreeMap::new(),
        set_cookies: Vec::new(),
    }
}

async fn create_account(store: &Store, subject: &str, now_secs: i64) -> AccountId {
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    match store.enter_identity(LoginProvider::Google, subject, now_secs, 100, &terms).await.unwrap() {
        IdentityEntry::Created(account) | IdentityEntry::Existing(account) => account,
        other => panic!("unexpected identity entry: {other:?}"),
    }
}

async fn refresh_session(store: &Store, browser: &mut Browser, account: AccountId, now_secs: i64, serial: &mut u64) {
    *serial += 1;
    let token = format!("req-retention-session-000{:018}", *serial);
    assert_eq!(token.len(), 43);
    without_auto_advance(store.insert_session(&token, account, LoginProvider::Google, now_secs)).await.unwrap();
    browser.cookies.insert("tikk_session".to_owned(), token);
}

#[tokio::test]
async fn purger_expires_done_requests_after_one_year_and_uses_retention_index() {
    let database = common::sqlite_store().await;
    let store: Store = (*database).clone();
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(database.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();
    let clock = Arc::new(ManualClock::new(START_SECS * 1_000));
    let t0 = clock.now_ms();
    let now_secs = clock.now_secs();

    let operator_account = create_account(&store, "req-ret-op", now_secs).await;
    let alice_account = create_account(&store, "req-ret-alice", now_secs).await;

    store
        .insert_pending_login(
            NewPendingLogin {
                idp_state: "req-boot-state-000000000000000000",
                provider: LoginProvider::Google,
                browser_secret: "req-boot-secret-0000000000000000",
                nonce: "req-boot-nonce-00000000000000000",
                idp_code_verifier: None,
            },
            now_secs - PENDING_LOGIN_SECONDS - 1,
            100,
        )
        .await
        .unwrap();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = ApiConfig {
        public_url: PublicUrl::parse(&base).unwrap(),
        google: None,
        naver: None,
        max_accounts: 100,
        pending_login_limit: 100,
        vault_origin: None,
        internal_token: None,
        catalog_editors: Default::default(),
        operator: Default::default(),
        catalog_token: None,
        visitor_access: Default::default(),
    };
    config.operator.accounts.insert(operator_account);

    tokio::time::pause();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let mut server_shutdown = shutdown.clone();
    let app = api::router_with_shutdown(config, store.clone(), TicketSigner::from_seed(&TICKET_SEED).unwrap(), clock.clone(), None, shutdown);
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                if server_shutdown.wait_for(|done| *done).await.is_err() {
                    std::future::pending::<()>().await;
                }
            })
            .await
            .unwrap();
    });
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_millis(1)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM pending_logins", 0).await;

    let plan_rows = without_auto_advance(
        sqlx::query("EXPLAIN QUERY PLAN SELECT EXISTS(SELECT 1 FROM user_requests WHERE status = 'done' AND closed_at_ms IS NOT NULL AND closed_at_ms <= $1)")
            .bind(0_i64)
            .fetch_all(&pool),
    )
    .await
    .unwrap();
    let plan: Vec<String> = plan_rows.into_iter().map(|row| row.try_get::<String, _>("detail").unwrap()).collect();
    assert!(
        plan.iter().any(|detail| detail.contains("idx_user_requests_closed_retention")),
        "expected idx_user_requests_closed_retention in query plan: {plan:?}"
    );

    let mut serial = 0u64;
    let mut operator = paused_browser(&base);
    let mut alice = paused_browser(&base);
    refresh_session(&store, &mut operator, operator_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut alice, alice_account, clock.now_secs(), &mut serial).await;

    let attached_img: Value = without_auto_advance(async {
        let resp = upload_request_image(&alice, "image/png", sample_png_with_exif()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    let attached_img_id = attached_img["id"].as_str().unwrap().to_owned();

    let _orphan_img: Value = without_auto_advance(async {
        let resp = upload_request_image(&alice, "image/png", sample_png_with_exif()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;

    let done_req: Value = without_auto_advance(async {
        let resp = alice.post("/v1/requests", &json!({ "kind": "bug", "body": "완료 후 1년 뒤 삭제될 요청", "imageIds": [&attached_img_id] }).to_string()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    let done_id = done_req["id"].as_str().unwrap().to_owned();

    let waiting_req: Value = without_auto_advance(async {
        let resp = alice.post("/v1/requests", &json!({ "kind": "feature", "body": "대기 중 요청" }).to_string()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    let waiting_id = waiting_req["id"].as_str().unwrap().to_owned();

    let answered_req: Value = without_auto_advance(async {
        let resp = alice.post("/v1/requests", &json!({ "kind": "other", "body": "답변만 온 요청" }).to_string()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    let answered_id = answered_req["id"].as_str().unwrap().to_owned();

    let reopened_req: Value = without_auto_advance(async {
        let resp = alice.post("/v1/requests", &json!({ "kind": "feature", "body": "다시 열린 요청" }).to_string()).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    let reopened_id = reopened_req["id"].as_str().unwrap().to_owned();

    without_auto_advance(async {
        assert_eq!(operator.post(&format!("/v1/ops/requests/{done_id}/replies"), &json!({ "body": "답변 완료" }).to_string()).await.status(), 201);
        assert_eq!(operator.post(&format!("/v1/ops/requests/{answered_id}/replies"), &json!({ "body": "답변만" }).to_string()).await.status(), 201);
    })
    .await;

    let t1 = t0 + 5 * DAY_MS;
    clock.advance_ms(t1 - clock.now_ms());
    refresh_session(&store, &mut operator, operator_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut alice, alice_account, clock.now_secs(), &mut serial).await;

    without_auto_advance(async {
        assert_eq!(operator.post(&format!("/v1/ops/requests/{done_id}/status"), &json!({ "action": "done" }).to_string()).await.status(), 200);
        assert_eq!(operator.post(&format!("/v1/ops/requests/{reopened_id}/status"), &json!({ "action": "done" }).to_string()).await.status(), 200);
        assert_eq!(operator.post(&format!("/v1/ops/requests/{reopened_id}/status"), &json!({ "action": "reopen" }).to_string()).await.status(), 200);
    })
    .await;

    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM user_request_images", 1).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM user_request_submissions", 0).await;
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM user_requests").await, 4);

    clock.advance_ms((t1 + YEAR_MS - 60_000) - clock.now_ms());
    tokio::time::advance(Duration::from_secs(60)).await;
    tokio::task::yield_now().await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(20))).await.unwrap();
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM user_requests").await, 4);
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM user_request_images").await, 1);
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM community_inbox_items WHERE kind = 'request_reply'").await, 2);

    clock.advance_ms((t1 + YEAR_MS + 60_000) - clock.now_ms());
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM user_requests", 3).await;
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM user_request_images").await, 0);
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM community_inbox_items WHERE kind = 'request_reply'").await, 1);

    refresh_session(&store, &mut operator, operator_account, clock.now_secs(), &mut serial).await;
    without_auto_advance(async {
        assert_eq!(operator.get(&format!("{base}/v1/ops/requests/{done_id}")).await.status(), 404);
        assert_eq!(operator.get(&format!("{base}/v1/ops/requests/{waiting_id}")).await.status(), 200);
        assert_eq!(operator.get(&format!("{base}/v1/ops/requests/{answered_id}")).await.status(), 200);
        assert_eq!(operator.get(&format!("{base}/v1/ops/requests/{reopened_id}")).await.status(), 200);
    })
    .await;

    stop.send(true).unwrap();
    server.await.unwrap();
}
