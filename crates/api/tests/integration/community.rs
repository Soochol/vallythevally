use crate::common;

use api::clock::Clock;
use api::community::policy::DISCLAIMER;
use common::{Browser, Harness};
use contract::audit::{AuditEvent, AuditPage};
use contract::session::SessionView;
use contract::ticket::AccountId;
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;

struct Arena {
    harness: Harness,
    base: String,
    operator: Browser,
    alice: Browser,
    bob: Browser,
    carol: Browser,
    dave: Browser,
    operator_account: AccountId,
    alice_account: AccountId,
    bob_account: AccountId,
}

async fn session_of(browser: &mut Browser, base: &str) -> SessionView {
    browser.get(&format!("{base}/v1/session")).await.json().await.unwrap()
}

async fn set_nickname(browser: &mut Browser, nickname: &str) -> reqwest::Response {
    browser.send(Method::PUT, "/v1/profile/nickname", &json!({ "nickname": nickname }).to_string()).await
}

async fn arena() -> Arena {
    let harness = Harness::start().await;
    harness.idp.set_nickname("");
    let mut operator = harness.login("google", "comm-op").await;
    let mut alice = harness.login("google", "comm-alice").await;
    let mut bob = harness.login("google", "comm-bob").await;
    let carol = harness.login("naver", "comm-carol").await;
    let dave = harness.login("naver", "comm-dave").await;
    let operator_account = session_of(&mut operator, &harness.base).await.account;
    let alice_account = session_of(&mut alice, &harness.base).await.account;
    let bob_account = session_of(&mut bob, &harness.base).await.account;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(operator_account);
        })
        .await;
    Arena {
        operator: operator.on(base.clone()),
        alice: alice.on(base.clone()),
        bob: bob.on(base.clone()),
        carol: carol.on(base.clone()),
        dave: dave.on(base.clone()),
        operator_account,
        alice_account,
        bob_account,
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
    raw.extend_from_slice(&png_chunk(b"eXIf", b"Exif\0\0SecretPngGps37.5665"));
    raw.extend_from_slice(&png_chunk(b"tEXt", b"Software\0SecretPngCam"));
    raw.extend_from_slice(&png_chunk(b"IDAT", &[10, 20, 30, 40]));
    raw.extend_from_slice(&png_chunk(b"IEND", &[]));
    raw
}

pub(crate) fn sample_jpeg_with_exif() -> Vec<u8> {
    let mut raw = vec![0xFF, 0xD8];
    let exif = b"Exif\0\0CanonEOSR5-GPS-37.5665N-126.9780E";
    raw.extend_from_slice(&[0xFF, 0xE1]);
    raw.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    raw.extend_from_slice(exif);
    let com = b"PrivatePhotographerNote";
    raw.extend_from_slice(&[0xFF, 0xFE]);
    raw.extend_from_slice(&((com.len() + 2) as u16).to_be_bytes());
    raw.extend_from_slice(com);
    raw.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x40, 0x00, 0x80, 0x01, 0x01, 0x11, 0x00]);
    raw.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
    raw.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0x56]);
    raw.extend_from_slice(&[0xFF, 0xD9]);
    raw
}

async fn upload_raw_image(browser: &mut Browser, content_type: &str, bytes: Vec<u8>) -> reqwest::Response {
    let mut req = browser
        .http
        .post(format!("{}/v1/community/images", browser.base))
        .header("origin", &browser.base)
        .header("content-type", content_type)
        .body(bytes);
    let cookies: Vec<String> = browser.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
    if !cookies.is_empty() {
        req = req.header("cookie", cookies.join("; "));
    }
    req.send().await.unwrap()
}

pub(crate) async fn open_sse(browser: &Browser, path: &str, last_event_id: Option<i64>) -> reqwest::Response {
    let mut req = browser.http.get(format!("{}{path}", browser.base));
    let cookies: Vec<String> = browser.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
    if !cookies.is_empty() {
        req = req.header("cookie", cookies.join("; "));
    }
    if let Some(id) = last_event_id {
        req = req.header("last-event-id", id.to_string());
    }
    let response = req.send().await.unwrap();
    assert_eq!(response.status(), 200);
    response
}

pub(crate) async fn read_sse_frame(response: &mut reqwest::Response, buf: &mut String) -> (Option<String>, Option<String>, String) {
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
            if event.is_some() || !data_lines.is_empty() {
                return (id, event, data_lines.join("\n"));
            }
            continue;
        }
        let next = tokio::time::timeout(Duration::from_secs(5), response.chunk())
            .await
            .expect("SSE 시간 초과")
            .unwrap()
            .expect("SSE 종료");
        buf.push_str(&String::from_utf8_lossy(&next));
    }
}

#[tokio::test]
async fn analysis_post_limits_nickname_policy_disclaimer_and_forbidden_content() {
    let mut a = arena().await;

    let missing_nick = a.alice.post("/v1/community/posts", &json!({ "title": "삼성전자", "body": "차트 정리" }).to_string()).await;
    assert_eq!(missing_nick.status(), 400);
    let err: Value = missing_nick.json().await.unwrap();
    assert_eq!(err["code"], "nickname_required");

    for reserved in ["운영", "운영자", "tikk", "TIKK", "ＴＩＫＫ", "ａｄｍｉｎ", "TIKK_Official", "티크", "admin"] {
        assert_eq!(set_nickname(&mut a.alice, reserved).await.status(), 400, "{reserved}");
    }
    let ok_nick = set_nickname(&mut a.alice, "별빛분석가").await;
    assert_eq!(ok_nick.status(), 200);
    assert_eq!(session_of(&mut a.alice, &a.base).await.chosen_nickname.as_deref(), Some("별빛분석가"));

    assert_eq!(
        a.alice.post("/v1/community/posts", &json!({ "title": "가".repeat(61), "body": "본문" }).to_string()).await.status(),
        400
    );
    assert_eq!(
        a.alice.post("/v1/community/posts", &json!({ "title": "제목", "body": "가".repeat(5001) }).to_string()).await.status(),
        400
    );
    assert_eq!(
        a.alice
            .post("/v1/community/posts", &json!({ "title": "제목", "body": "본문", "symbols": ["005930", "000660", "035420", "035720"] }).to_string())
            .await
            .status(),
        400
    );
    let mut img_ids = Vec::new();
    for _ in 0..5 {
        let up = upload_raw_image(&mut a.alice, "image/png", sample_png_with_exif()).await;
        assert_eq!(up.status(), 201);
        let body: Value = up.json().await.unwrap();
        img_ids.push(body["id"].as_str().unwrap().to_owned());
    }
    assert_eq!(
        a.alice.post("/v1/community/posts", &json!({ "title": "제목", "body": "본문", "imageIds": img_ids }).to_string()).await.status(),
        400
    );

    for forbidden in [
        "https://open.kakao.com/o/xyz",
        "t.me/signal_room",
        "문의 010-1234-5678",
        "무료 리딩방 입장",
        "유료 추천 종목",
        "확정 수익 보장",
    ] {
        assert_eq!(
            a.alice.post("/v1/community/posts", &json!({ "title": "분석", "body": forbidden }).to_string()).await.status(),
            400,
            "{forbidden}"
        );
    }

    let created = a
        .alice
        .post(
            "/v1/community/posts",
            &json!({
                "kind": "analysis",
                "category": "analysis",
                "title": "005930 거래량 패턴 분석",
                "body": "010140 종목과 함께 거래량 추이를 정리합니다.",
                "symbols": ["005930", "010140"],
                "imageIds": &img_ids[..4]
            })
            .to_string(),
        )
        .await;
    assert_eq!(created.status(), 201);
    let payload: Value = created.json().await.unwrap();
    assert_eq!(payload["disclaimer"], DISCLAIMER);
    assert_eq!(payload["post"]["symbols"], json!(["005930", "010140"]));
    assert_eq!(payload["post"]["images"].as_array().unwrap().len(), 4);
    assert_eq!(payload["post"]["authorIsOperator"], false);

    let post_id = payload["post"]["id"].as_str().unwrap();
    let detail: Value = a.alice.get(&format!("{}/v1/community/posts/{post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(detail["disclaimer"], DISCLAIMER);

    assert_eq!(
        a.alice
            .post("/v1/community/posts", &json!({ "kind": "symbol_note", "title": "금지제목", "body": "메모", "symbols": ["005930"] }).to_string())
            .await
            .status(),
        400
    );
    assert_eq!(
        a.alice
            .post("/v1/community/posts", &json!({ "kind": "symbol_note", "body": "가".repeat(501), "symbols": ["005930"] }).to_string())
            .await
            .status(),
        400
    );
    let note = a
        .alice
        .post("/v1/community/posts", &json!({ "kind": "symbol_note", "body": "외국인 수급 강세", "symbols": ["005930"], "imageIds": [&img_ids[0]] }).to_string())
        .await;
    assert_eq!(note.status(), 201);
    let notes_list: Value = a.alice.get(&format!("{}/v1/community/posts?kind=symbol_note&symbol=005930", a.base)).await.json().await.unwrap();
    assert_eq!(notes_list["posts"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn image_upload_strips_jpeg_and_png_exif_metadata() {
    let mut a = arena().await;

    let bad_type = upload_raw_image(&mut a.alice, "image/svg+xml", b"<svg></svg>".to_vec()).await;
    assert_eq!(bad_type.status(), 415);

    let jpeg_up = upload_raw_image(&mut a.alice, "image/jpeg", sample_jpeg_with_exif()).await;
    assert_eq!(jpeg_up.status(), 201);
    let jpeg_meta: Value = jpeg_up.json().await.unwrap();
    assert_eq!(jpeg_meta["mime"], "image/jpeg");
    assert_eq!(jpeg_meta["width"], 128);
    assert_eq!(jpeg_meta["height"], 64);

    let jpeg_get = a.bob.get(&format!("{}{}", a.base, jpeg_meta["url"].as_str().unwrap())).await;
    assert_eq!(jpeg_get.status(), 200);
    assert_eq!(jpeg_get.headers()["x-content-type-options"], "nosniff");
    assert_eq!(jpeg_get.headers()["content-type"], "image/jpeg");
    let jpeg_bytes = jpeg_get.bytes().await.unwrap();
    assert!(jpeg_bytes.starts_with(&[0xFF, 0xD8]));
    assert!(jpeg_bytes.ends_with(&[0xFF, 0xD9]));
    assert!(!jpeg_bytes.windows(4).any(|w| w == b"Exif"));
    assert!(!jpeg_bytes.windows(8).any(|w| w == b"CanonEOS"));
    assert!(!jpeg_bytes.windows(7).any(|w| w == b"Private"));

    let png_up = upload_raw_image(&mut a.alice, "image/png", sample_png_with_exif()).await;
    assert_eq!(png_up.status(), 201);
    let png_meta: Value = png_up.json().await.unwrap();
    let png_get = a.bob.get(&format!("{}{}", a.base, png_meta["url"].as_str().unwrap())).await;
    assert_eq!(png_get.status(), 200);
    assert_eq!(png_get.headers()["x-content-type-options"], "nosniff");
    let png_bytes = png_get.bytes().await.unwrap();
    assert!(png_bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    assert!(!png_bytes.windows(4).any(|w| w == b"Exif" || w == b"eXIf" || w == b"tEXt"));
    assert!(!png_bytes.windows(9).any(|w| w == b"SecretPng"));
}

#[tokio::test]
async fn comments_votes_reports_auto_fold_at_three_and_operator_resolution() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "밥").await.status(), 200);

    let img_up = upload_raw_image(&mut a.alice, "image/png", sample_png_with_exif()).await;
    assert_eq!(img_up.status(), 201);
    let img_meta: Value = img_up.json().await.unwrap();
    let img_id = img_meta["id"].as_str().unwrap().to_owned();
    let img_url = img_meta["url"].as_str().unwrap().to_owned();

    let post: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "실적 정리", "body": "상세 분석 비밀단어XYZ 내용입니다", "imageIds": [&img_id] }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let post_id = post["post"]["id"].as_str().unwrap().to_owned();

    let comment_resp = a.bob.post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "좋은 분석 감사합니다" }).to_string()).await;
    assert_eq!(comment_resp.status(), 201);
    let comment: Value = comment_resp.json().await.unwrap();
    let comment_id = comment["comment"]["id"].as_str().unwrap().to_owned();

    let inbox: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(inbox["unreadCount"], 1);
    assert_eq!(inbox["notifications"][0]["kind"], "reply");
    assert_eq!(a.alice.post("/v1/community/inbox/read", "{}").await.status(), 204);
    let inbox_after: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(inbox_after["unreadCount"], 0);

    let vote1: Value = a.bob.post(&format!("/v1/community/posts/{post_id}/vote"), "{}").await.json().await.unwrap();
    assert_eq!((vote1["voted"].as_bool(), vote1["voteCount"].as_i64()), (Some(true), Some(1)));
    let vote2: Value = a.bob.post(&format!("/v1/community/posts/{post_id}/vote"), "{}").await.json().await.unwrap();
    assert_eq!((vote2["voted"].as_bool(), vote2["voteCount"].as_i64()), (Some(false), Some(0)));

    assert_eq!(a.bob.send(Method::DELETE, &format!("/v1/community/comments/{comment_id}"), "{}").await.status(), 204);

    let r1: Value = a
        .bob
        .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": post_id, "reason": "도배 의심" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!((r1["reportCount"].as_i64(), r1["folded"].as_bool()), (Some(1), Some(false)));

    let dup = a
        .bob
        .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": post_id, "reason": "중복 신고" }).to_string())
        .await;
    assert_eq!(dup.status(), 409);

    let r2: Value = a
        .carol
        .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": post_id, "reason": "광고 의심" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!((r2["reportCount"].as_i64(), r2["folded"].as_bool()), (Some(2), Some(false)));

    let r3: Value = a
        .dave
        .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": post_id, "reason": "부적절" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!((r3["reportCount"].as_i64(), r3["folded"].as_bool()), (Some(3), Some(true)));

    let user_view: Value = a.bob.get(&format!("{}/v1/community/posts/{post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(user_view["post"]["folded"], true);
    assert_eq!(user_view["post"]["body"], "");
    assert_eq!(a.bob.get(&format!("{}{img_url}", a.base)).await.status(), 404);
    assert_eq!(a.operator.get(&format!("{}{img_url}", a.base)).await.status(), 200);

    let probe_body: Value = a.bob.get(&format!("{}/v1/community/posts?q=비밀단어XYZ", a.base)).await.json().await.unwrap();
    assert!(probe_body["posts"].as_array().unwrap().is_empty());
    let probe_title: Value = a.bob.get(&format!("{}/v1/community/posts?q=실적", a.base)).await.json().await.unwrap();
    assert_eq!(probe_title["posts"].as_array().unwrap().len(), 1);
    let op_probe_body: Value = a.operator.get(&format!("{}/v1/community/posts?q=비밀단어XYZ", a.base)).await.json().await.unwrap();
    assert_eq!(op_probe_body["posts"].as_array().unwrap().len(), 1);

    let op_view: Value = a.operator.get(&format!("{}/v1/community/posts/{post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(op_view["post"]["folded"], true);
    assert_eq!(op_view["post"]["body"], "상세 분석 비밀단어XYZ 내용입니다");

    let reports_before_pick: Value = a.operator.get(&format!("{}/v1/ops/community/reports", a.base)).await.json().await.unwrap();
    let post_report = reports_before_pick["reports"].as_array().unwrap().iter().find(|r| r["targetId"] == post_id).unwrap();
    assert_eq!(post_report["targetEditorPick"], false);

    let resolved: Value = a.operator.post(&format!("/v1/ops/community/posts/{post_id}/resolve-reports"), "{}").await.json().await.unwrap();
    assert_eq!(resolved["folded"], false);

    let after_resolve: Value = a.bob.get(&format!("{}/v1/community/posts/{post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(after_resolve["post"]["folded"], false);
    assert_eq!(after_resolve["post"]["body"], "상세 분석 비밀단어XYZ 내용입니다");
    assert_eq!(a.bob.get(&format!("{}{img_url}", a.base)).await.status(), 200);

    let picked: Value = a.operator.post(&format!("/v1/ops/community/posts/{post_id}/pick"), "{}").await.json().await.unwrap();
    assert_eq!(picked["editorPick"], true);
    let reports_after_pick: Value = a.operator.get(&format!("{}/v1/ops/community/reports", a.base)).await.json().await.unwrap();
    let picked_report = reports_after_pick["reports"].as_array().unwrap().iter().find(|r| r["targetId"] == post_id).unwrap();
    assert_eq!(picked_report["targetEditorPick"], true);
    assert_eq!(a.bob.get(&format!("{}/v1/community/posts?feed=picked", a.base)).await.status(), 400);
    assert_eq!(a.bob.get(&format!("{}/v1/community/posts?feed=picks", a.base)).await.status(), 400);
    let board_after_pick: Value = a.bob.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    let picked_post = board_after_pick["posts"].as_array().unwrap().iter().find(|item| item["id"] == post_id).unwrap();
    assert_eq!(picked_post["editorPick"], true);
    let alice_pick_inbox: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert!(alice_pick_inbox["notifications"].as_array().unwrap().iter().any(|item| item["kind"] == "editor_pick"));

    assert_eq!(
        a.bob.post("/v1/community/mutes", &json!({ "accountId": a.alice_account.to_base64url() }).to_string()).await.status(),
        204
    );
    let muted_board: Value = a.bob.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    assert!(muted_board["posts"].as_array().unwrap().is_empty());
    assert_eq!(
        a.bob.send(Method::DELETE, &format!("/v1/community/mutes/{}", a.alice_account.to_base64url()), "{}").await.status(),
        204
    );
    let unmuted_board: Value = a.bob.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    assert_eq!(unmuted_board["posts"].as_array().unwrap().len(), 1);

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/posts/{post_id}"), "{}").await.status(), 204);
    assert_eq!(a.operator.get(&format!("{}{img_url}", a.base)).await.status(), 404);
}

async fn report_target(browser: &mut Browser, target_kind: &str, target_id: &str) {
    let payload = json!({ "targetKind": target_kind, "targetId": target_id, "reason": "부적절" }).to_string();
    assert_eq!(browser.post("/v1/community/reports", &payload).await.status(), 201);
}

async fn review_states(operator: &mut Browser, target_id: &str) -> Vec<(String, Option<String>, Option<i64>)> {
    let url = format!("{}/v1/ops/community/reports", operator.base);
    let listed: Value = operator.get(&url).await.json().await.unwrap();
    listed["reports"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|report| report["targetId"] == target_id)
        .map(|report| {
            (
                report["status"].as_str().unwrap().to_owned(),
                report["reviewedBy"].as_str().map(str::to_owned),
                report["reviewedAtMs"].as_i64(),
            )
        })
        .collect()
}

async fn write_post(browser: &mut Browser, title: &str) -> String {
    let created: Value = browser
        .post("/v1/community/posts", &json!({ "title": title, "body": "본문입니다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    created["post"]["id"].as_str().unwrap().to_owned()
}

async fn write_comment(browser: &mut Browser, post_id: &str, body: &str) -> String {
    let created: Value = browser
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": body }).to_string())
        .await
        .json()
        .await
        .unwrap();
    created["comment"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn operator_reviews_every_open_comment_and_chat_report_even_after_the_target_is_deleted() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "신고대상").await.status(), 200);
    let post_id = write_post(&mut a.alice, "댓글 달릴 글").await;
    let comment_id = write_comment(&mut a.alice, &post_id, "신고될 댓글").await;
    let untouched_id = write_comment(&mut a.alice, &post_id, "남을 댓글").await;
    let deleted_id = write_comment(&mut a.alice, &post_id, "지울 댓글").await;
    let chat: Value = a.alice.post("/v1/community/chat", &json!({ "body": "신고될 채팅" }).to_string()).await.json().await.unwrap();
    let chat_id = chat["message"]["id"].as_i64().unwrap().to_string();
    for (kind, id) in [("comment", &comment_id), ("chat", &chat_id)] {
        report_target(&mut a.bob, kind, id).await;
        report_target(&mut a.carol, kind, id).await;
    }
    report_target(&mut a.bob, "comment", &untouched_id).await;
    report_target(&mut a.bob, "comment", &deleted_id).await;
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/comments/{deleted_id}"), "{}").await.status(), 204);

    let operator_key = a.operator_account.to_base64url();
    for (collection, id, reports) in [("comments", &comment_id, 2), ("chat", &chat_id, 2), ("comments", &deleted_id, 1)] {
        let path = format!("/v1/ops/community/{collection}/{id}/resolve-reports");
        assert_eq!(a.bob.post(&path, "{}").await.status(), 403);
        assert_eq!(review_states(&mut a.operator, id).await, vec![("open".to_owned(), None, None); reports]);

        let reviewed_at_ms = a.harness.clock.now_ms();
        assert_eq!(a.operator.post(&path, "{}").await.status(), 204);
        let reviewed = vec![("reviewed".to_owned(), Some(operator_key.clone()), Some(reviewed_at_ms)); reports];
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);

        a.harness.clock.advance_ms(1_000);
        assert_eq!(a.operator.post(&path, "{}").await.status(), 204);
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);
    }
    assert_eq!(review_states(&mut a.operator, &untouched_id).await, vec![("open".to_owned(), None, None)]);

    let mut anon = a.harness.browser().on(a.base.clone());
    assert_eq!(anon.post(&format!("/v1/ops/community/comments/{untouched_id}/resolve-reports"), "{}").await.status(), 401);
    for path in ["comments/cmt_missing", "chat/999999", "chat/not-a-number"] {
        let missing = a.operator.post(&format!("/v1/ops/community/{path}/resolve-reports"), "{}").await;
        assert_eq!(missing.status(), 404);
        assert_eq!(missing.json::<Value>().await.unwrap()["code"], "not_found");
    }
}

#[tokio::test]
async fn operator_reviews_every_open_report_of_a_deleted_post() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "신고대상").await.status(), 200);
    let by_author = write_post(&mut a.alice, "작성자가 지울 글").await;
    let by_operator = write_post(&mut a.alice, "운영자가 지울 글").await;
    let untouched = write_post(&mut a.alice, "남을 신고의 글").await;
    let unreported = write_post(&mut a.alice, "신고 없이 지울 글").await;
    for id in [&by_author, &by_operator] {
        report_target(&mut a.bob, "post", id).await;
        report_target(&mut a.carol, "post", id).await;
    }
    report_target(&mut a.bob, "post", &untouched).await;
    for id in [&by_author, &untouched, &unreported] {
        assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/posts/{id}"), "{}").await.status(), 204);
    }
    assert_eq!(a.operator.send(Method::DELETE, &format!("/v1/community/posts/{by_operator}"), "{}").await.status(), 204);

    let url = format!("{}/v1/ops/community/reports", a.base);
    let listed: Value = a.operator.get(&url).await.json().await.unwrap();
    for report in listed["reports"].as_array().unwrap() {
        assert_eq!(report["targetPreview"], Value::Null);
    }

    let operator_key = a.operator_account.to_base64url();
    for id in [&by_author, &by_operator] {
        let path = format!("/v1/ops/community/posts/{id}/resolve-reports");
        assert_eq!(a.bob.post(&path, "{}").await.status(), 403);
        assert_eq!(review_states(&mut a.operator, id).await, vec![("open".to_owned(), None, None); 2]);

        let reviewed_at_ms = a.harness.clock.now_ms();
        let resolved = a.operator.post(&path, &json!({ "keepFolded": true }).to_string()).await;
        assert_eq!(resolved.status(), 200);
        assert_eq!(resolved.json::<Value>().await.unwrap()["folded"], false);
        let reviewed = vec![("reviewed".to_owned(), Some(operator_key.clone()), Some(reviewed_at_ms)); 2];
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);

        a.harness.clock.advance_ms(1_000);
        assert_eq!(a.operator.post(&path, "{}").await.status(), 200);
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);
    }
    assert_eq!(review_states(&mut a.operator, &untouched).await, vec![("open".to_owned(), None, None)]);

    for id in [unreported.as_str(), "pst_missing"] {
        let missing = a.operator.post(&format!("/v1/ops/community/posts/{id}/resolve-reports"), "{}").await;
        assert_eq!(missing.status(), 404);
        assert_eq!(missing.json::<Value>().await.unwrap()["code"], "not_found");
    }
}

async fn report_authors(operator: &mut Browser, target_id: &str) -> Vec<(Value, Value)> {
    let url = format!("{}/v1/ops/community/reports", operator.base);
    let listed: Value = operator.get(&url).await.json().await.unwrap();
    listed["reports"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|report| report["targetId"] == target_id)
        .map(|report| (report["targetAuthorAccount"].clone(), report["targetAuthorName"].clone()))
        .collect()
}

#[tokio::test]
async fn reports_keep_the_author_after_the_target_is_gone_until_the_author_withdraws() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "신고대상").await.status(), 200);
    let post_id = write_post(&mut a.alice, "지울 글").await;
    let parent_id = write_post(&mut a.alice, "댓글 달릴 글").await;
    let comment_id = write_comment(&mut a.alice, &parent_id, "지울 댓글").await;
    let chat: Value = a.alice.post("/v1/community/chat", &json!({ "body": "만료될 채팅" }).to_string()).await.json().await.unwrap();
    let chat_id = chat["message"]["id"].as_i64().unwrap().to_string();
    let targets = [("post", &post_id), ("comment", &comment_id), ("chat", &chat_id)];
    for (kind, id) in targets {
        report_target(&mut a.bob, kind, id).await;
    }
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/posts/{post_id}"), "{}").await.status(), 204);
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/comments/{comment_id}"), "{}").await.status(), 204);
    a.harness.clock.advance_ms(7 * DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "정리를 일으키는 채팅" }).to_string()).await.status(), 201);
    let listed: Value = a.operator.get(&format!("{}/v1/ops/community/reports", a.base)).await.json().await.unwrap();
    for report in listed["reports"].as_array().unwrap() {
        assert_eq!(report["targetPreview"], Value::Null);
    }

    let account = a.alice_account.to_base64url();
    for (_, id) in targets {
        assert_eq!(report_authors(&mut a.operator, id).await, vec![(json!(account), json!("신고대상"))], "{id}");
    }

    assert_eq!(set_nickname(&mut a.alice, "바꾼이름").await.status(), 200);
    for (_, id) in targets {
        assert_eq!(report_authors(&mut a.operator, id).await, vec![(json!(account), json!("바꾼이름"))], "{id}");
    }

    assert_eq!(a.alice.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    for (_, id) in targets {
        assert_eq!(report_authors(&mut a.operator, id).await, vec![(Value::Null, json!("탈퇴한 사용자"))], "{id}");
    }
}

#[tokio::test]
async fn hiding_a_reported_post_or_comment_reviews_its_reports_and_unhiding_keeps_them_reviewed() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "신고대상").await.status(), 200);
    let post_id = write_post(&mut a.alice, "숨길 글").await;
    let comment_id = write_comment(&mut a.alice, &post_id, "숨길 댓글").await;
    let operator_key = a.operator_account.to_base64url();

    for (kind, collection, id) in [("comment", "comments", &comment_id), ("post", "posts", &post_id)] {
        report_target(&mut a.bob, kind, id).await;
        report_target(&mut a.carol, kind, id).await;
        let path = format!("/v1/ops/community/{collection}/{id}/hide");

        assert_eq!(a.bob.post(&path, &json!({ "hidden": true }).to_string()).await.status(), 403);
        assert_eq!(a.operator.post(&path, &json!({ "hidden": false }).to_string()).await.status(), 200);
        assert_eq!(review_states(&mut a.operator, id).await, vec![("open".to_owned(), None, None); 2]);

        let reviewed_at_ms = a.harness.clock.now_ms();
        assert_eq!(a.operator.post(&path, &json!({ "hidden": true, "reason": "규정 위반" }).to_string()).await.status(), 200);
        let reviewed = vec![("reviewed".to_owned(), Some(operator_key.clone()), Some(reviewed_at_ms)); 2];
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);

        a.harness.clock.advance_ms(1_000);
        assert_eq!(a.operator.post(&path, &json!({ "hidden": false }).to_string()).await.status(), 200);
        assert_eq!(review_states(&mut a.operator, id).await, reviewed);
    }
}

#[tokio::test]
async fn broadcasts_auth_audit_dismissal_retraction_and_pinned_notice_cap() {
    let mut a = arena().await;
    let mut anon = a.harness.browser().on(a.base.clone());

    assert_eq!(anon.get(&format!("{}/v1/ops/broadcasts", a.base)).await.status(), 401);
    assert_eq!(anon.post("/v1/ops/broadcasts", &json!({ "kind": "broadcast", "severity": "normal", "title": "t", "body": "b" }).to_string()).await.status(), 401);

    assert_eq!(a.alice.get(&format!("{}/v1/ops/whoami", a.base)).await.status(), 404);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/broadcasts", a.base)).await.status(), 403);
    assert_eq!(a.alice.post("/v1/ops/broadcasts", &json!({ "kind": "broadcast", "severity": "important", "title": "t", "body": "b" }).to_string()).await.status(), 403);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/community/reports", a.base)).await.status(), 403);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/community/sanctions", a.base)).await.status(), 403);

    let too_far_ms = a.harness.clock.now_ms() + 91 * DAY_MS;
    assert_eq!(
        a.operator
            .post(
                "/v1/ops/broadcasts",
                &json!({ "kind": "broadcast", "severity": "normal", "title": "너무 긴 공지", "body": "90일 초과", "visibleUntilMs": too_far_ms }).to_string(),
            )
            .await
            .status(),
        400
    );

    let sent = a
        .operator
        .post(
            "/v1/ops/broadcasts",
            &json!({ "kind": "both", "severity": "important", "title": "긴급 점검 안내", "body": "오후 6시 점검이 있습니다" }).to_string(),
        )
        .await;
    assert_eq!(sent.status(), 201);
    let sent_body: Value = sent.json().await.unwrap();
    let broadcast_id = sent_body["broadcast"]["id"].as_str().unwrap().to_owned();
    let notice_post_id = sent_body["broadcast"]["noticePostId"].as_str().unwrap().to_owned();

    for reporter in [&mut a.alice, &mut a.bob, &mut a.carol] {
        assert_eq!(
            reporter
                .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": notice_post_id, "reason": "공지 신고 시도" }).to_string())
                .await
                .status(),
            400
        );
    }
    let notice_detail: Value = a.alice.get(&format!("{}/v1/community/posts/{notice_post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(notice_detail["post"]["folded"], false);
    assert_eq!(notice_detail["post"]["body"], "오후 6시 점검이 있습니다");

    assert_eq!(a.alice.post(&format!("/v1/ops/broadcasts/{broadcast_id}/retract"), "{}").await.status(), 403);

    let alice_inbox: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(alice_inbox["importantBanner"]["id"], broadcast_id);

    assert_eq!(a.alice.post(&format!("/v1/community/broadcasts/{broadcast_id}/dismiss"), "{}").await.status(), 204);
    let alice_after: Value = a.alice.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert!(alice_after["importantBanner"].is_null());

    let bob_inbox: Value = a.bob.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert_eq!(bob_inbox["importantBanner"]["id"], broadcast_id);

    for idx in 1..=4 {
        let resp = a
            .operator
            .post(
                "/v1/ops/broadcasts",
                &json!({ "kind": "notice", "severity": "normal", "title": format!("공지 {idx}"), "body": format!("내용 {idx}") }).to_string(),
            )
            .await;
        assert_eq!(resp.status(), 201);
        a.harness.clock.advance_ms(1_000);
    }
    let board: Value = a.alice.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    assert_eq!(board["notices"].as_array().unwrap().len(), 3);

    let retracted = a.operator.post(&format!("/v1/ops/broadcasts/{broadcast_id}/retract"), "{}").await;
    assert_eq!(retracted.status(), 200);
    let bob_after_retract: Value = a.bob.get(&format!("{}/v1/community/inbox", a.base)).await.json().await.unwrap();
    assert!(bob_after_retract["importantBanner"].is_null());

    let audit: AuditPage = a.operator.get(&format!("{}/v1/audit", a.base)).await.json().await.unwrap();
    let events: Vec<AuditEvent> = audit.records.into_iter().map(|record| record.entry().unwrap().event).collect();
    assert!(events.iter().any(|event| matches!(event, AuditEvent::BroadcastSent { broadcast_id: id, kind, severity } if id == &broadcast_id && kind == "both" && severity == "important")));
    assert!(events.iter().any(|event| matches!(event, AuditEvent::BroadcastRetracted { broadcast_id: id } if id == &broadcast_id)));
}

#[tokio::test]
async fn chat_cooldown_sse_live_replay_and_seven_day_retention() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "채팅앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "채팅밥").await.status(), 200);

    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "가".repeat(301) }).to_string()).await.status(), 400);

    let mut sse = open_sse(&a.bob, "/v1/live?symbol=005930", None).await;
    let mut buf = String::new();
    let (_, ready_event, ready_data) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(ready_event.as_deref(), Some("ready"));
    let ready_json: Value = serde_json::from_str(&ready_data).unwrap();
    let conn_id = ready_json["connectionId"].as_str().unwrap().to_owned();
    assert_eq!(
        a.bob.post("/v1/live/focus", &json!({ "connectionId": conn_id, "symbol": "000660" }).to_string()).await.status(),
        204
    );

    let chat_list: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert!(chat_list["onlineCount"].as_u64().unwrap() >= 1);

    let first = a.alice.post("/v1/community/chat", &json!({ "body": "첫 번째 메시지" }).to_string()).await;
    assert_eq!(first.status(), 201);
    let first_json: Value = first.json().await.unwrap();
    let first_event_id = first_json["eventId"].as_i64().unwrap();

    let (sse_id, sse_event, sse_data) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(sse_id.as_deref(), Some(first_event_id.to_string().as_str()));
    assert_eq!(sse_event.as_deref(), Some("chat"));
    let delivered: Value = serde_json::from_str(&sse_data).unwrap();
    assert_eq!(delivered["body"], "첫 번째 메시지");

    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "너무 빠른 메시지" }).to_string()).await.status(), 429);
    a.harness.clock.advance_ms(2_999);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "아직 1ms 남음" }).to_string()).await.status(), 429);
    a.harness.clock.advance_ms(1);

    drop(sse);

    let second = a.alice.post("/v1/community/chat", &json!({ "body": "놓친 메시지" }).to_string()).await;
    assert_eq!(second.status(), 201);
    let second_json: Value = second.json().await.unwrap();
    let second_chat_id = second_json["message"]["id"].as_i64().unwrap();
    let second_event_id = second_json["eventId"].as_i64().unwrap();

    let mut sse_replay = open_sse(&a.bob, "/v1/live", Some(first_event_id)).await;
    let mut replay_buf = String::new();
    let (_, ready2, _) = read_sse_frame(&mut sse_replay, &mut replay_buf).await;
    assert_eq!(ready2.as_deref(), Some("ready"));
    let (replayed_id, replayed_event, replayed_data) = read_sse_frame(&mut sse_replay, &mut replay_buf).await;
    assert_eq!(replayed_id.as_deref(), Some(second_event_id.to_string().as_str()));
    assert_eq!(replayed_event.as_deref(), Some("chat"));
    let replayed_json: Value = serde_json::from_str(&replayed_data).unwrap();
    assert_eq!(replayed_json["body"], "놓친 메시지");
    drop(sse_replay);

    let second_chat_id_str = second_chat_id.to_string();
    assert_eq!(
        a.bob.post("/v1/community/reports", &json!({ "targetKind": "chat", "targetId": &second_chat_id_str, "reason": "채팅 신고 1" }).to_string()).await.status(),
        201
    );
    assert_eq!(
        a.carol.post("/v1/community/reports", &json!({ "targetKind": "chat", "targetId": &second_chat_id_str, "reason": "채팅 신고 2" }).to_string()).await.status(),
        201
    );
    let chat_reports: Value = a.operator.get(&format!("{}/v1/ops/community/reports", a.base)).await.json().await.unwrap();
    let chat_report = chat_reports["reports"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["targetKind"] == "chat" && r["targetId"] == second_chat_id_str.as_str())
        .unwrap();
    assert_eq!(chat_report["targetPreview"], "놓친 메시지");
    assert_eq!(chat_report["targetReportCount"], 2);

    let first_chat_id = first_json["message"]["id"].as_i64().unwrap();
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{first_chat_id}"), "{}").await.status(), 204);
    a.harness.clock.advance_ms(121_000);
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{second_chat_id}"), "{}").await.status(), 403);
    assert_eq!(a.operator.send(Method::DELETE, &format!("/v1/community/chat/{second_chat_id}"), "{}").await.status(), 204);

    a.harness.clock.advance_ms(7 * DAY_MS);
    let after_expiry: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert!(after_expiry["messages"].as_array().unwrap().is_empty());

    let fresh_msg = a.alice.post("/v1/community/chat", &json!({ "body": "만료 후 새 메시지" }).to_string()).await;
    assert_eq!(fresh_msg.status(), 201);

    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(a.harness.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages").fetch_one(&pool).await.unwrap();
    assert_eq!(remaining, 1);
    let expired_remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages WHERE id IN ($1, $2)")
        .bind(first_chat_id)
        .bind(second_chat_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(expired_remaining, 0);
}

#[tokio::test]
async fn operator_badge_hide_sanctions_and_account_withdrawal_anonymization() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.operator, "별빛지기").await.status(), 200);
    assert_eq!(set_nickname(&mut a.alice, "일반회원").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "탈퇴예정").await.status(), 200);

    let op_post: Value = a
        .operator
        .post("/v1/community/posts", &json!({ "title": "운영자 분석", "body": "운영 역할 배지 확인" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(op_post["post"]["authorIsOperator"], true);

    let alice_post: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "숨길 글", "body": "본문입니다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let alice_post_id = alice_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(alice_post["post"]["authorIsOperator"], false);

    let hide = a
        .operator
        .post(&format!("/v1/ops/community/posts/{alice_post_id}/hide"), &json!({ "hidden": true, "reason": "규정 위반" }).to_string())
        .await;
    assert_eq!(hide.status(), 200);
    assert_eq!(a.bob.get(&format!("{}/v1/community/posts/{alice_post_id}", a.base)).await.status(), 404);
    let op_hidden: Value = a.operator.get(&format!("{}/v1/community/posts/{alice_post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(op_hidden["post"]["hidden"], true);
    assert_eq!(op_hidden["post"]["hiddenReason"], "규정 위반");

    let s1 = a
        .operator
        .post(
            "/v1/ops/community/sanctions",
            &json!({ "accountId": a.alice_account.to_base64url(), "duration": "1d", "reason": "도배" }).to_string(),
        )
        .await;
    assert_eq!(s1.status(), 201);
    assert_eq!(a.alice.post("/v1/community/posts", &json!({ "title": "차단중", "body": "차단중" }).to_string()).await.status(), 403);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "차단중 채팅" }).to_string()).await.status(), 403);
    assert_eq!(upload_raw_image(&mut a.alice, "image/png", sample_png_with_exif()).await.status(), 403);

    a.harness.clock.advance_ms(DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "1일 해제 후 채팅" }).to_string()).await.status(), 201);

    let s7 = a
        .operator
        .post(
            "/v1/ops/community/sanctions",
            &json!({ "accountId": a.alice_account.to_base64url(), "duration": "7d", "reason": "반복 위반" }).to_string(),
        )
        .await;
    assert_eq!(s7.status(), 201);
    a.harness.clock.advance_ms(6 * DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "6일차 차단" }).to_string()).await.status(), 403);
    a.harness.clock.advance_ms(DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "7일 해제 후 채팅" }).to_string()).await.status(), 201);

    let sp = a
        .operator
        .post(
            "/v1/ops/community/sanctions",
            &json!({ "accountId": a.alice_account.to_base64url(), "duration": "permanent", "reason": "영구 제재" }).to_string(),
        )
        .await;
    assert_eq!(sp.status(), 201);
    let sp_body: Value = sp.json().await.unwrap();
    assert!(sp_body["sanction"]["expiresAtMs"].is_null());
    let sp_id = sp_body["sanction"]["id"].as_str().unwrap().to_owned();
    a.harness.clock.advance_ms(15 * DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "영구 차단" }).to_string()).await.status(), 403);
    assert_eq!(a.operator.send(Method::DELETE, &format!("/v1/ops/community/sanctions/{sp_id}"), "{}").await.status(), 204);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "해제 후 가능" }).to_string()).await.status(), 201);

    let bob_post: Value = a
        .bob
        .post("/v1/community/posts", &json!({ "title": "탈퇴 전 글", "body": "남겨질 글 본문" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let bob_post_id = bob_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.bob.post(&format!("/v1/community/posts/{bob_post_id}/comments"), &json!({ "body": "남겨질 댓글" }).to_string()).await.status(),
        201
    );
    assert_eq!(a.bob.post("/v1/community/chat", &json!({ "body": "남겨질 채팅" }).to_string()).await.status(), 201);

    assert_eq!(a.bob.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    let detail: Value = a.alice.get(&format!("{}/v1/community/posts/{bob_post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(detail["post"]["authorName"], "탈퇴한 사용자");
    assert!(detail["post"]["authorAccount"].is_null());
    assert_eq!(detail["post"]["authorIsOperator"], false);
    assert_eq!(detail["comments"][0]["authorName"], "탈퇴한 사용자");
    assert!(detail["comments"][0]["authorAccount"].is_null());

    let chat_after: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let bob_chat = chat_after["messages"].as_array().unwrap().iter().find(|m| m["body"] == "남겨질 채팅").unwrap();
    assert_eq!(bob_chat["authorName"], "탈퇴한 사용자");
    assert!(bob_chat["accountId"].is_null());
    assert_ne!(a.bob_account, a.operator_account);

    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(a.harness.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();
    let bob_key = a.bob_account.to_base64url();
    let leaked_live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_live_events WHERE target_account = $1 OR instr(payload, $1) > 0")
        .bind(&bob_key)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(leaked_live, 0);
}

#[tokio::test]
async fn unauthenticated_visitors_can_read_community_post_list_only_with_redaction_and_limits() {
    use api::admission::GuardSettings;
    use api::read_limit::SHARED_READ_BURST;
    use axum::http::HeaderName;

    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.operator, "별빛지기").await.status(), 200);
    assert_eq!(set_nickname(&mut a.alice, "익명검증글쓴이").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "익명검증독자").await.status(), 200);

    let op_post: Value = a
        .operator
        .post("/v1/community/posts", &json!({ "title": "운영 공지 분석", "body": "공개 목록에서 운영 배지 확인" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let op_post_id = op_post["post"]["id"].as_str().unwrap().to_owned();

    let normal_post: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "공개 일반 글", "body": "일반 분석 본문입니다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let normal_post_id = normal_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(a.bob.post(&format!("/v1/community/posts/{normal_post_id}/vote"), "{}").await.status(), 200);

    let uploaded: Value = upload_raw_image(&mut a.alice, "image/png", sample_png_with_exif()).await.json().await.unwrap();
    let img_id = uploaded["id"].as_str().unwrap().to_owned();
    let folded_post: Value = a
        .alice
        .post(
            "/v1/community/posts",
            &json!({ "title": "접힌 글 제목", "body": "가려져야할본문토큰9876", "imageIds": [&img_id] }).to_string(),
        )
        .await
        .json()
        .await
        .unwrap();
    let folded_post_id = folded_post["post"]["id"].as_str().unwrap().to_owned();
    for reporter in [&mut a.bob, &mut a.carol, &mut a.dave] {
        let rep = reporter
            .post("/v1/community/reports", &json!({ "targetKind": "post", "targetId": folded_post_id, "reason": "부적절" }).to_string())
            .await;
        assert_eq!(rep.status(), 201);
    }

    let hidden_post: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "숨김 처리 글", "body": "보이면 안 됩니다" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let hidden_post_id = hidden_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/posts/{hidden_post_id}/hide"), &json!({ "hidden": true, "reason": "비공개" }).to_string())
            .await
            .status(),
        200
    );

    let mut stranger = a.harness.browser().on(a.base.clone());
    let list_resp = stranger.get(&format!("{}/v1/community/posts", a.base)).await;
    assert_eq!(list_resp.status(), 200);
    let list: Value = list_resp.json().await.unwrap();
    let posts = list["posts"].as_array().unwrap();
    assert_eq!(list["total"], 3);
    assert_eq!(posts.len(), 3);
    assert!(posts.iter().all(|p| p["id"] != hidden_post_id));

    let normal_view = posts.iter().find(|p| p["id"] == normal_post_id).unwrap();
    assert_eq!(normal_view["body"], "일반 분석 본문입니다");
    assert_eq!(normal_view["authorName"], "익명검증글쓴이");
    assert_eq!(normal_view["authorIsOperator"], false);
    assert!(normal_view["authorAccount"].is_null());
    assert_eq!(normal_view["isMine"], false);
    assert_eq!(normal_view["voted"], false);
    assert_eq!(normal_view["voteCount"], 1);

    let op_view = posts.iter().find(|p| p["id"] == op_post_id).unwrap();
    assert_eq!(op_view["authorName"], "별빛지기");
    assert_eq!(op_view["authorIsOperator"], true);
    assert!(op_view["authorAccount"].is_null());
    assert_eq!(op_view["isMine"], false);

    let folded_view = posts.iter().find(|p| p["id"] == folded_post_id).unwrap();
    assert_eq!(folded_view["folded"], true);
    assert_eq!(folded_view["body"], "");
    assert_eq!(folded_view["images"], json!([]));
    assert!(folded_view["authorAccount"].is_null());
    assert_eq!(folded_view["isMine"], false);
    assert_eq!(folded_view["voted"], false);

    let folded_probe: Value = stranger.get(&format!("{}/v1/community/posts?q=가려져야할본문토큰9876", a.base)).await.json().await.unwrap();
    assert!(folded_probe["posts"].as_array().unwrap().is_empty());

    assert_eq!(stranger.get(&format!("{}/v1/community/posts/{normal_post_id}", a.base)).await.status(), 401);
    assert_eq!(stranger.post("/v1/community/posts", &json!({ "title": "무단", "body": "무단" }).to_string()).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/v1/community/chat", a.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/v1/community/inbox", a.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/v1/live", a.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/v1/community/images/{img_id}", a.base)).await.status(), 401);

    let guard = GuardSettings { client_ip_header: Some(HeaderName::from_static("cf-connecting-ip")), legal_ready: false };
    let guarded = Harness::start_with(common::Options { guard: Some(guard), ..common::Options::default() }).await;
    let mut visitor = guarded.browser();
    for _ in 0..SHARED_READ_BURST {
        assert_eq!(visitor.get_signed("/v1/community/posts", &[("cf-connecting-ip", "203.0.113.20".to_owned())]).await.status(), 200);
    }
    let limited = visitor.get_signed("/v1/community/posts", &[("cf-connecting-ip", "203.0.113.20".to_owned())]).await;
    assert_eq!(limited.status(), 429);
    assert!(limited.headers().get("retry-after").is_some());
    let limited_body: Value = limited.json().await.unwrap();
    assert_eq!(limited_body["code"], "rate_limited", "{limited_body}");
    assert_eq!(visitor.get_signed("/v1/community/posts", &[("cf-connecting-ip", "203.0.113.21".to_owned())]).await.status(), 200);
}

async fn create_post_with_votes(browser: &mut Browser, pool: &SqlitePool, title: &str, votes: i64) -> String {
    let resp = browser
        .post("/v1/community/posts", &json!({ "title": title, "body": "인기 정렬 검증 본문입니다" }).to_string())
        .await;
    assert_eq!(resp.status(), 201);
    let payload: Value = resp.json().await.unwrap();
    let id = payload["post"]["id"].as_str().unwrap().to_owned();
    sqlx::query("UPDATE community_posts SET vote_count = $1 WHERE id = $2")
        .bind(votes)
        .bind(&id)
        .execute(pool)
        .await
        .unwrap();
    id
}

#[tokio::test]
async fn popular_feed_ranks_by_three_day_half_life_and_paginates_stably() {
    use std::collections::HashSet;

    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "인기글작성자").await.status(), 200);

    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(a.harness.database.sqlite_path().unwrap())
            .busy_timeout(Duration::from_secs(5)),
    )
    .await
    .unwrap();

    let old_48 = create_post_with_votes(&mut a.alice, &pool, "19일전-48표", 48).await;

    a.harness.clock.advance_ms(13 * DAY_MS);
    let tie_6d_8 = create_post_with_votes(&mut a.alice, &pool, "6일전-8표", 8).await;

    a.harness.clock.advance_ms(3 * DAY_MS);
    let tie_3d_16 = create_post_with_votes(&mut a.alice, &pool, "3일전-16표", 16).await;
    let tie_3d_4 = create_post_with_votes(&mut a.alice, &pool, "3일전-4표", 4).await;

    a.harness.clock.advance_ms(2 * DAY_MS);
    let fresh_18 = create_post_with_votes(&mut a.alice, &pool, "1일전-18표", 18).await;

    a.harness.clock.advance_ms(DAY_MS);
    let tie_0d_8 = create_post_with_votes(&mut a.alice, &pool, "오늘-8표", 8).await;
    let tie_0d_2 = create_post_with_votes(&mut a.alice, &pool, "오늘-2표", 2).await;

    let ranked_resp = a.bob.get(&format!("{}/v1/community/posts?feed=popular&limit=20&offset=0", a.base)).await;
    assert_eq!(ranked_resp.status(), 200);
    let ranked: Value = ranked_resp.json().await.unwrap();
    let ranked_ids: Vec<String> = ranked["posts"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_owned()).collect();
    assert_eq!(ranked_ids, vec![fresh_18, tie_0d_8, tie_3d_16, tie_0d_2, tie_3d_4, tie_6d_8, old_48]);

    let extra_specs: [(i64, i64); 23] = [
        (0, 0),
        (0, 0),
        (1, 0),
        (1, 1),
        (2, 1),
        (2, 2),
        (3, 3),
        (3, 4),
        (4, 5),
        (4, 6),
        (5, 7),
        (5, 8),
        (6, 9),
        (6, 10),
        (7, 12),
        (7, 15),
        (8, 20),
        (8, 25),
        (9, 0),
        (9, 3),
        (10, 11),
        (10, 14),
        (11, 30),
    ];
    let mut prev_step = 0i64;
    for (idx, (step, votes)) in extra_specs.into_iter().enumerate() {
        if step > prev_step {
            a.harness.clock.advance_ms((step - prev_step) * 3_600_000 * 4);
            prev_step = step;
        }
        create_post_with_votes(&mut a.alice, &pool, &format!("추가글-{idx}"), votes).await;
    }

    let full_resp = a.bob.get(&format!("{}/v1/community/posts?feed=popular&limit=50&offset=0", a.base)).await;
    assert_eq!(full_resp.status(), 200);
    let full: Value = full_resp.json().await.unwrap();
    assert_eq!(full["total"], 30);
    assert_eq!(full["hasMore"], false);
    let expected_ids: Vec<String> = full["posts"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_owned()).collect();
    assert_eq!(expected_ids.len(), 30);

    let mut paged_ids = Vec::new();
    for (page_idx, offset) in [0usize, 10, 20].into_iter().enumerate() {
        if page_idx > 0 {
            a.harness.clock.advance_ms(2 * DAY_MS);
        }
        let resp = a.bob.get(&format!("{}/v1/community/posts?feed=popular&limit=10&offset={offset}", a.base)).await;
        assert_eq!(resp.status(), 200);
        let page: Value = resp.json().await.unwrap();
        assert_eq!(page["total"], 30);
        assert_eq!(page["hasMore"], offset + 10 < 30);
        let ids: Vec<String> = page["posts"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_owned()).collect();
        assert_eq!(ids.len(), 10);
        paged_ids.extend(ids);
    }

    assert_eq!(paged_ids, expected_ids);
    let unique: HashSet<&str> = paged_ids.iter().map(String::as_str).collect();
    assert_eq!(unique.len(), 30);
}

#[tokio::test]
async fn muted_author_chat_is_filtered_on_live_sse_and_reconnect_replay() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "차단대상앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "구독자밥").await.status(), 200);
    assert_eq!(set_nickname(&mut a.carol, "정상화자캐롤").await.status(), 200);

    let baseline = a.carol.post("/v1/community/chat", &json!({ "body": "기준선 메시지" }).to_string()).await;
    assert_eq!(baseline.status(), 201);
    let baseline_json: Value = baseline.json().await.unwrap();
    let baseline_event_id = baseline_json["eventId"].as_i64().unwrap();
    a.harness.clock.advance_ms(3_500);

    assert_eq!(
        a.bob.post("/v1/community/mutes", &json!({ "accountId": a.alice_account.to_base64url() }).to_string()).await.status(),
        204
    );

    let mut sse = open_sse(&a.bob, "/v1/live", None).await;
    let mut buf = String::new();
    let (_, ready_event, _) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(ready_event.as_deref(), Some("ready"));

    let muted_msg = a.alice.post("/v1/community/chat", &json!({ "body": "차단된 앨리스의 실시간 메시지" }).to_string()).await;
    assert_eq!(muted_msg.status(), 201);
    let visible_msg = a.carol.post("/v1/community/chat", &json!({ "body": "차단 안 된 캐롤의 실시간 메시지" }).to_string()).await;
    assert_eq!(visible_msg.status(), 201);

    let (_, live_event, live_data) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(live_event.as_deref(), Some("chat"));
    let live_payload: Value = serde_json::from_str(&live_data).unwrap();
    assert_eq!(live_payload["body"], "차단 안 된 캐롤의 실시간 메시지");
    drop(sse);

    let mut sse_replay = open_sse(&a.bob, "/v1/live", Some(baseline_event_id)).await;
    let mut replay_buf = String::new();
    let (_, ready_replay, _) = read_sse_frame(&mut sse_replay, &mut replay_buf).await;
    assert_eq!(ready_replay.as_deref(), Some("ready"));
    let (_, replayed_event, replayed_data) = read_sse_frame(&mut sse_replay, &mut replay_buf).await;
    assert_eq!(replayed_event.as_deref(), Some("chat"));
    let replayed_payload: Value = serde_json::from_str(&replayed_data).unwrap();
    assert_eq!(replayed_payload["body"], "차단 안 된 캐롤의 실시간 메시지");
}

#[tokio::test]
async fn chat_votes_toggle_reject_self_vote_and_broadcast_live_updates() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "투표원작자").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "투표자밥").await.status(), 200);
    assert_eq!(set_nickname(&mut a.carol, "투표자캐롤").await.status(), 200);

    let sent = a.alice.post("/v1/community/chat", &json!({ "body": "추천 테스트 메시지" }).to_string()).await;
    assert_eq!(sent.status(), 201);
    let sent_json: Value = sent.json().await.unwrap();
    let chat_id = sent_json["message"]["id"].as_i64().unwrap();
    assert_eq!(sent_json["message"]["voteCount"], 0);
    assert_eq!(sent_json["message"]["voted"], false);

    let self_vote = a.alice.post(&format!("/v1/community/chat/{chat_id}/vote"), "{}").await;
    assert_eq!(self_vote.status(), 403);
    let self_vote_err: Value = self_vote.json().await.unwrap();
    assert_eq!(self_vote_err["code"], "forbidden");

    let mut sse = open_sse(&a.carol, "/v1/live", None).await;
    let mut buf = String::new();
    let (_, ready_event, _) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(ready_event.as_deref(), Some("ready"));

    let bob_vote = a.bob.post(&format!("/v1/community/chat/{chat_id}/vote"), "{}").await;
    assert_eq!(bob_vote.status(), 200);
    let bob_vote_json: Value = bob_vote.json().await.unwrap();
    assert_eq!((bob_vote_json["voted"].as_bool(), bob_vote_json["voteCount"].as_i64()), (Some(true), Some(1)));

    let (_, vote_event_1, vote_data_1) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(vote_event_1.as_deref(), Some("chat_voted"));
    assert_eq!(serde_json::from_str::<Value>(&vote_data_1).unwrap(), json!({ "id": chat_id, "voteCount": 1 }));

    let bob_list: Value = a.bob.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let bob_msg = bob_list["messages"].as_array().unwrap().iter().find(|m| m["id"] == chat_id).unwrap();
    assert_eq!((bob_msg["voted"].as_bool(), bob_msg["voteCount"].as_i64()), (Some(true), Some(1)));

    let carol_list: Value = a.carol.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let carol_msg = carol_list["messages"].as_array().unwrap().iter().find(|m| m["id"] == chat_id).unwrap();
    assert_eq!((carol_msg["voted"].as_bool(), carol_msg["voteCount"].as_i64()), (Some(false), Some(1)));

    let carol_vote = a.carol.post(&format!("/v1/community/chat/{chat_id}/vote"), "{}").await;
    assert_eq!(carol_vote.status(), 200);
    let carol_vote_json: Value = carol_vote.json().await.unwrap();
    assert_eq!((carol_vote_json["voted"].as_bool(), carol_vote_json["voteCount"].as_i64()), (Some(true), Some(2)));

    let (_, vote_event_2, vote_data_2) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(vote_event_2.as_deref(), Some("chat_voted"));
    assert_eq!(serde_json::from_str::<Value>(&vote_data_2).unwrap(), json!({ "id": chat_id, "voteCount": 2 }));

    let bob_unvote = a.bob.post(&format!("/v1/community/chat/{chat_id}/vote"), "{}").await;
    assert_eq!(bob_unvote.status(), 200);
    let bob_unvote_json: Value = bob_unvote.json().await.unwrap();
    assert_eq!((bob_unvote_json["voted"].as_bool(), bob_unvote_json["voteCount"].as_i64()), (Some(false), Some(1)));

    let (_, vote_event_3, vote_data_3) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(vote_event_3.as_deref(), Some("chat_voted"));
    assert_eq!(serde_json::from_str::<Value>(&vote_data_3).unwrap(), json!({ "id": chat_id, "voteCount": 1 }));
    drop(sse);

    assert_eq!(a.bob.post("/v1/community/chat/999999/vote", "{}").await.status(), 404);
    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{chat_id}"), "{}").await.status(), 204);
    assert_eq!(a.bob.post(&format!("/v1/community/chat/{chat_id}/vote"), "{}").await.status(), 404);
}

#[tokio::test]
async fn chat_replies_redact_deleted_and_muted_targets_in_rest_and_live() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "원본앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "답장밥").await.status(), 200);
    assert_eq!(set_nickname(&mut a.carol, "차단캐롤").await.status(), 200);
    assert_eq!(set_nickname(&mut a.dave, "관찰데이브").await.status(), 200);

    let original = a
        .alice
        .post("/v1/community/chat", &json!({ "body": "비밀원문토큰   첫줄\n\n둘째줄" }).to_string())
        .await;
    assert_eq!(original.status(), 201);
    let original_json: Value = original.json().await.unwrap();
    let original_id = original_json["message"]["id"].as_i64().unwrap();
    let original_event_id = original_json["eventId"].as_i64().unwrap();

    let reply_one = a
        .bob
        .post("/v1/community/chat", &json!({ "body": "첫 번째 답장", "replyToId": original_id }).to_string())
        .await;
    assert_eq!(reply_one.status(), 201);
    let reply_one_json: Value = reply_one.json().await.unwrap();
    let reply_one_id = reply_one_json["message"]["id"].as_i64().unwrap();
    assert_eq!(
        reply_one_json["message"]["replyTo"],
        json!({
            "status": "available",
            "id": original_id,
            "authorName": "원본앨리스",
            "excerpt": "비밀원문토큰 첫줄 둘째줄"
        })
    );

    assert_eq!(
        a.carol.post("/v1/community/mutes", &json!({ "accountId": a.alice_account.to_base64url() }).to_string()).await.status(),
        204
    );

    let mut carol_sse = open_sse(&a.carol, "/v1/live", None).await;
    let mut carol_buf = String::new();
    let (_, ready_carol, _) = read_sse_frame(&mut carol_sse, &mut carol_buf).await;
    assert_eq!(ready_carol.as_deref(), Some("ready"));

    a.harness.clock.advance_ms(3_500);
    let reply_two = a
        .bob
        .post("/v1/community/chat", &json!({ "body": "두 번째 답장", "replyToId": original_id }).to_string())
        .await;
    assert_eq!(reply_two.status(), 201);
    let reply_two_json: Value = reply_two.json().await.unwrap();
    let reply_two_id = reply_two_json["message"]["id"].as_i64().unwrap();

    let (_, carol_event, carol_live_data) = read_sse_frame(&mut carol_sse, &mut carol_buf).await;
    assert_eq!(carol_event.as_deref(), Some("chat"));
    assert!(!carol_live_data.contains("원본앨리스"));
    assert!(!carol_live_data.contains("비밀원문토큰"));
    let carol_live_json: Value = serde_json::from_str(&carol_live_data).unwrap();
    assert_eq!(carol_live_json["id"], reply_two_id);
    assert_eq!(carol_live_json["replyTo"], json!({ "status": "unavailable", "id": original_id }));
    assert!(carol_live_json["replyTo"].get("authorName").is_none());
    assert!(carol_live_json["replyTo"].get("excerpt").is_none());
    drop(carol_sse);

    let carol_rest_resp = a.carol.get(&format!("{}/v1/community/chat", a.base)).await;
    let carol_rest_text = carol_rest_resp.text().await.unwrap();
    assert!(!carol_rest_text.contains("원본앨리스"));
    assert!(!carol_rest_text.contains("비밀원문토큰"));
    let carol_rest_json: Value = serde_json::from_str(&carol_rest_text).unwrap();
    let carol_reply = carol_rest_json["messages"].as_array().unwrap().iter().find(|m| m["id"] == reply_one_id).unwrap();
    assert_eq!(carol_reply["replyTo"], json!({ "status": "unavailable", "id": original_id }));

    let carol_reply_to_muted = a
        .carol
        .post("/v1/community/chat", &json!({ "body": "차단 대상에게 답장 시도", "replyToId": original_id }).to_string())
        .await;
    assert_eq!(carol_reply_to_muted.status(), 404);

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{original_id}"), "{}").await.status(), 204);

    let dave_rest_text = a.dave.get(&format!("{}/v1/community/chat", a.base)).await.text().await.unwrap();
    assert!(!dave_rest_text.contains("원본앨리스"));
    assert!(!dave_rest_text.contains("비밀원문토큰"));
    let dave_rest_json: Value = serde_json::from_str(&dave_rest_text).unwrap();
    let dave_reply = dave_rest_json["messages"].as_array().unwrap().iter().find(|m| m["id"] == reply_one_id).unwrap();
    assert_eq!(dave_reply["replyTo"], json!({ "status": "unavailable", "id": original_id }));

    let mut dave_sse = open_sse(&a.dave, "/v1/live", Some(original_event_id)).await;
    let mut dave_buf = String::new();
    let (_, ready_dave, _) = read_sse_frame(&mut dave_sse, &mut dave_buf).await;
    assert_eq!(ready_dave.as_deref(), Some("ready"));
    let (_, dave_event, dave_live_data) = read_sse_frame(&mut dave_sse, &mut dave_buf).await;
    assert_eq!(dave_event.as_deref(), Some("chat"));
    assert!(!dave_live_data.contains("원본앨리스"));
    assert!(!dave_live_data.contains("비밀원문토큰"));
    let dave_live_json: Value = serde_json::from_str(&dave_live_data).unwrap();
    assert_eq!(dave_live_json["id"], reply_one_id);
    assert_eq!(dave_live_json["replyTo"], json!({ "status": "unavailable", "id": original_id }));
    drop(dave_sse);

    let reply_to_deleted = a
        .dave
        .post("/v1/community/chat", &json!({ "body": "삭제 대상에게 답장 시도", "replyToId": original_id }).to_string())
        .await;
    assert_eq!(reply_to_deleted.status(), 404);
}

#[tokio::test]
async fn mute_list_isolation_post_detail_and_operator_mute_rejection() {
    let mut a = arena().await;
    let mut anon = a.harness.browser().on(a.base.clone());
    assert_eq!(anon.get(&format!("{}/v1/community/mutes", a.base)).await.status(), 401);

    assert_eq!(set_nickname(&mut a.alice, "차단목록앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "차단목록밥").await.status(), 200);
    assert_eq!(set_nickname(&mut a.carol, "차단목록캐롤").await.status(), 200);

    let alice_post: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "앨리스 분석글", "body": "앨리스 본문" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let alice_post_id = alice_post["post"]["id"].as_str().unwrap().to_owned();

    let carol_post: Value = a
        .carol
        .post("/v1/community/posts", &json!({ "title": "캐롤 분석글", "body": "캐롤 본문" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let carol_post_id = carol_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.alice.post(&format!("/v1/community/posts/{carol_post_id}/comments"), &json!({ "body": "앨리스 댓글" }).to_string()).await.status(),
        201
    );
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "앨리스 채팅" }).to_string()).await.status(), 201);

    assert_eq!(
        a.bob.post("/v1/community/mutes", &json!({ "accountId": a.operator_account.to_base64url() }).to_string()).await.status(),
        400
    );
    assert_eq!(
        a.bob.post("/v1/community/mutes", &json!({ "accountId": a.bob_account.to_base64url() }).to_string()).await.status(),
        400
    );

    assert_eq!(
        a.bob.post("/v1/community/mutes", &json!({ "accountId": a.alice_account.to_base64url() }).to_string()).await.status(),
        204
    );

    let bob_mutes: Value = a.bob.get(&format!("{}/v1/community/mutes", a.base)).await.json().await.unwrap();
    let bob_mute_list = bob_mutes["mutes"].as_array().unwrap();
    assert_eq!(bob_mute_list.len(), 1);
    assert_eq!(bob_mute_list[0]["accountId"], a.alice_account.to_base64url());
    assert_eq!(bob_mute_list[0]["displayName"], "차단목록앨리스");
    assert!(bob_mute_list[0]["createdAtMs"].as_i64().unwrap() > 0);

    let carol_mutes: Value = a.carol.get(&format!("{}/v1/community/mutes", a.base)).await.json().await.unwrap();
    assert!(carol_mutes["mutes"].as_array().unwrap().is_empty());

    let bob_posts: Value = a.bob.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    assert!(bob_posts["posts"].as_array().unwrap().iter().all(|p| p["id"] != alice_post_id));
    assert_eq!(a.bob.get(&format!("{}/v1/community/posts/{alice_post_id}", a.base)).await.status(), 404);
    let bob_carol_detail: Value = a.bob.get(&format!("{}/v1/community/posts/{carol_post_id}", a.base)).await.json().await.unwrap();
    assert!(bob_carol_detail["comments"].as_array().unwrap().is_empty());
    let bob_chat: Value = a.bob.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert!(bob_chat["messages"].as_array().unwrap().is_empty());

    assert_eq!(
        a.bob.send(Method::DELETE, &format!("/v1/community/mutes/{}", a.alice_account.to_base64url()), "{}").await.status(),
        204
    );
    let bob_mutes_after: Value = a.bob.get(&format!("{}/v1/community/mutes", a.base)).await.json().await.unwrap();
    assert!(bob_mutes_after["mutes"].as_array().unwrap().is_empty());

    let bob_posts_after: Value = a.bob.get(&format!("{}/v1/community/posts", a.base)).await.json().await.unwrap();
    assert!(bob_posts_after["posts"].as_array().unwrap().iter().any(|p| p["id"] == alice_post_id));
    assert_eq!(a.bob.get(&format!("{}/v1/community/posts/{alice_post_id}", a.base)).await.status(), 200);
    let bob_carol_detail_after: Value = a.bob.get(&format!("{}/v1/community/posts/{carol_post_id}", a.base)).await.json().await.unwrap();
    assert_eq!(bob_carol_detail_after["comments"].as_array().unwrap().len(), 1);
    let bob_chat_after: Value = a.bob.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert_eq!(bob_chat_after["messages"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn operator_only_chat_author_sanction_and_non_operator_sanctions_forbidden() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.operator, "별빛지기").await.status(), 200);
    assert_eq!(set_nickname(&mut a.alice, "제재대상앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "일반시청자밥").await.status(), 200);

    let baseline = a.bob.post("/v1/community/chat", &json!({ "body": "제재 기준선" }).to_string()).await;
    assert_eq!(baseline.status(), 201);
    let baseline_event_id = baseline.json::<Value>().await.unwrap()["eventId"].as_i64().unwrap();

    let alice_chat = a.alice.post("/v1/community/chat", &json!({ "body": "제재 전 메시지" }).to_string()).await;
    assert_eq!(alice_chat.status(), 201);
    let alice_chat_id = alice_chat.json::<Value>().await.unwrap()["message"]["id"].as_i64().unwrap();

    let created_sanction = a
        .operator
        .post(
            "/v1/ops/community/sanctions",
            &json!({ "accountId": a.alice_account.to_base64url(), "duration": "7d", "reason": "채팅 제재 시험" }).to_string(),
        )
        .await;
    assert_eq!(created_sanction.status(), 201);
    let sanction_json: Value = created_sanction.json().await.unwrap();
    let sanction_id = sanction_json["sanction"]["id"].as_str().unwrap().to_owned();
    let expected_expires = sanction_json["sanction"]["expiresAtMs"].as_i64().unwrap();

    let op_chat: Value = a.operator.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let op_alice_msg = op_chat["messages"].as_array().unwrap().iter().find(|m| m["id"] == alice_chat_id).unwrap();
    assert_eq!(
        op_alice_msg["authorSanction"],
        json!({ "id": sanction_id, "duration": "7d", "expiresAtMs": expected_expires })
    );

    let mut op_sse = open_sse(&a.operator, "/v1/live", Some(baseline_event_id)).await;
    let mut op_buf = String::new();
    let (_, ready_op, _) = read_sse_frame(&mut op_sse, &mut op_buf).await;
    assert_eq!(ready_op.as_deref(), Some("ready"));
    let (_, op_event, op_live_data) = read_sse_frame(&mut op_sse, &mut op_buf).await;
    assert_eq!(op_event.as_deref(), Some("chat"));
    let op_live_json: Value = serde_json::from_str(&op_live_data).unwrap();
    assert_eq!(op_live_json["id"], alice_chat_id);
    assert_eq!(
        op_live_json["authorSanction"],
        json!({ "id": sanction_id, "duration": "7d", "expiresAtMs": expected_expires })
    );
    drop(op_sse);

    let bob_chat_text = a.bob.get(&format!("{}/v1/community/chat", a.base)).await.text().await.unwrap();
    assert!(!bob_chat_text.contains("authorSanction"));
    let bob_chat: Value = serde_json::from_str(&bob_chat_text).unwrap();
    let bob_alice_msg = bob_chat["messages"].as_array().unwrap().iter().find(|m| m["id"] == alice_chat_id).unwrap();
    assert!(bob_alice_msg.get("authorSanction").is_none());

    let mut bob_sse = open_sse(&a.bob, "/v1/live", Some(baseline_event_id)).await;
    let mut bob_buf = String::new();
    let (_, ready_bob, _) = read_sse_frame(&mut bob_sse, &mut bob_buf).await;
    assert_eq!(ready_bob.as_deref(), Some("ready"));
    let (_, bob_event, bob_live_data) = read_sse_frame(&mut bob_sse, &mut bob_buf).await;
    assert_eq!(bob_event.as_deref(), Some("chat"));
    assert!(!bob_live_data.contains("authorSanction"));
    drop(bob_sse);

    assert_eq!(a.bob.get(&format!("{}/v1/ops/community/sanctions", a.base)).await.status(), 403);
    assert_eq!(
        a.bob
            .post(
                "/v1/ops/community/sanctions",
                &json!({ "accountId": a.alice_account.to_base64url(), "duration": "1d", "reason": "권한 없음" }).to_string(),
            )
            .await
            .status(),
        403
    );
    assert_eq!(
        a.bob.send(Method::DELETE, &format!("/v1/ops/community/sanctions/{sanction_id}"), "{}").await.status(),
        403
    );

    assert_eq!(
        a.operator.send(Method::DELETE, &format!("/v1/ops/community/sanctions/{sanction_id}"), "{}").await.status(),
        204
    );

    let op_chat_after_lift: Value = a.operator.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let op_alice_after = op_chat_after_lift["messages"].as_array().unwrap().iter().find(|m| m["id"] == alice_chat_id).unwrap();
    assert!(op_alice_after.get("authorSanction").is_none());
}

#[tokio::test]
async fn chat_seven_day_retention_and_withdrawal_clean_up_votes_and_replies() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "보존앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "탈퇴투표밥").await.status(), 200);
    assert_eq!(set_nickname(&mut a.carol, "유지투표캐롤").await.status(), 200);

    let m1: Value = a.alice.post("/v1/community/chat", &json!({ "body": "원본 메시지 M1" }).to_string()).await.json().await.unwrap();
    let m1_id = m1["message"]["id"].as_i64().unwrap();
    assert_eq!(a.bob.post("/v1/community/chat", &json!({ "body": "밥의 채팅 M2" }).to_string()).await.status(), 201);
    assert_eq!(a.bob.post(&format!("/v1/community/chat/{m1_id}/vote"), "{}").await.status(), 200);
    assert_eq!(a.carol.post(&format!("/v1/community/chat/{m1_id}/vote"), "{}").await.status(), 200);

    assert_eq!(a.bob.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    let after_withdraw: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let m1_after_withdraw = after_withdraw["messages"].as_array().unwrap().iter().find(|m| m["id"] == m1_id).unwrap();
    assert_eq!(m1_after_withdraw["voteCount"], 1);
    let m2_after_withdraw = after_withdraw["messages"].as_array().unwrap().iter().find(|m| m["body"] == "밥의 채팅 M2").unwrap();
    assert_eq!(m2_after_withdraw["authorName"], "탈퇴한 사용자");
    assert!(m2_after_withdraw["accountId"].is_null());

    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(a.harness.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();
    let bob_votes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_votes WHERE account_id = $1")
        .bind(a.bob_account.to_base64url())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(bob_votes, 0);

    a.harness.clock.advance_ms(4 * DAY_MS);

    let m3: Value = a
        .alice
        .post("/v1/community/chat", &json!({ "body": "답장 메시지 M3", "replyToId": m1_id }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let m3_id = m3["message"]["id"].as_i64().unwrap();
    assert_eq!(a.carol.post(&format!("/v1/community/chat/{m3_id}/vote"), "{}").await.status(), 200);

    a.harness.clock.advance_ms(3 * DAY_MS);

    let pre_purge_list: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let m3_pre_purge = pre_purge_list["messages"].as_array().unwrap().iter().find(|m| m["id"] == m3_id).unwrap();
    assert_eq!(m3_pre_purge["replyTo"]["status"], "unavailable");
    assert!(m3_pre_purge["replyTo"].get("authorName").is_none());
    assert!(m3_pre_purge["replyTo"].get("excerpt").is_none());

    let m4 = a.alice.post("/v1/community/chat", &json!({ "body": "정리 트리거 M4" }).to_string()).await;
    assert_eq!(m4.status(), 201);

    let m1_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages WHERE id = $1").bind(m1_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m1_count, 0);
    let m1_votes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_votes WHERE chat_id = $1").bind(m1_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m1_votes, 0);
    let m3_reply_to: Option<i64> = sqlx::query_scalar("SELECT reply_to_id FROM community_chat_messages WHERE id = $1").bind(m3_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m3_reply_to, None);
    let m3_votes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_votes WHERE chat_id = $1").bind(m3_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m3_votes, 1);

    let mid_list: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let m3_view = mid_list["messages"].as_array().unwrap().iter().find(|m| m["id"] == m3_id).unwrap();
    assert!(m3_view["replyTo"].is_null());
    assert_eq!(m3_view["voteCount"], 1);

    a.harness.clock.advance_ms(4 * DAY_MS - 1);
    let last_moment: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert!(last_moment["messages"].as_array().unwrap().iter().any(|m| m["id"] == m3_id));
    a.harness.clock.advance_ms(1);
    let expired: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert!(!expired["messages"].as_array().unwrap().iter().any(|m| m["id"] == m3_id));
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "최종 정리 M5" }).to_string()).await.status(), 201);

    let m3_count_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages WHERE id = $1").bind(m3_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m3_count_after, 0);
    let m3_votes_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_votes WHERE chat_id = $1").bind(m3_id).fetch_one(&pool).await.unwrap();
    assert_eq!(m3_votes_after, 0);
}

async fn uploaded_image_id(browser: &mut Browser) -> String {
    let uploaded = upload_raw_image(browser, "image/png", sample_png_with_exif()).await;
    assert_eq!(uploaded.status(), 201);
    uploaded.json::<Value>().await.unwrap()["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn chat_image_is_owned_by_the_sender_used_once_and_removed_with_the_message() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "그림앨리스").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "그림밥").await.status(), 200);

    let image_id = uploaded_image_id(&mut a.alice).await;
    let image_path = format!("{}/v1/community/images/{image_id}", a.base);
    let only_image = json!({ "body": "", "imageId": image_id }).to_string();

    assert_eq!(a.bob.post("/v1/community/chat", &only_image).await.status(), 403);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "  " }).to_string()).await.status(), 400);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "", "imageId": "img_없음" }).to_string()).await.status(), 400);

    let sent = a.alice.post("/v1/community/chat", &only_image).await;
    assert_eq!(sent.status(), 201);
    let message = sent.json::<Value>().await.unwrap()["message"].clone();
    let chat_id = message["id"].as_i64().unwrap();
    assert_eq!(message["body"], "");
    assert_eq!(message["image"]["id"], image_id.as_str());
    assert_eq!((message["image"]["width"].as_i64(), message["image"]["height"].as_i64()), (Some(32), Some(16)));
    assert_eq!(a.bob.get(&image_path).await.status(), 200);

    a.harness.clock.advance_ms(3_000);
    assert_eq!(a.alice.post("/v1/community/chat", &only_image).await.status(), 400);

    let reply = a.bob.post("/v1/community/chat", &json!({ "body": "잘 봤습니다", "replyToId": chat_id }).to_string()).await;
    assert_eq!(reply.status(), 201);
    assert_eq!(reply.json::<Value>().await.unwrap()["message"]["replyTo"]["excerpt"], "그림");

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{chat_id}"), "{}").await.status(), 204);
    assert_eq!(a.bob.get(&image_path).await.status(), 404);
}

#[tokio::test]
async fn chat_image_daily_limit_counts_deleted_messages_and_expired_images_are_purged() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "많이올림").await.status(), 200);
    let mut first_image = String::new();
    for index in 0..30 {
        let image_id = uploaded_image_id(&mut a.alice).await;
        let sent = a.alice.post("/v1/community/chat", &json!({ "body": "", "imageId": image_id }).to_string()).await;
        assert_eq!(sent.status(), 201);
        if index == 0 {
            first_image = image_id;
        } else if index == 1 {
            let chat_id = sent.json::<Value>().await.unwrap()["message"]["id"].as_i64().unwrap();
            assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/chat/{chat_id}"), "{}").await.status(), 204);
        }
        a.harness.clock.advance_ms(6_000);
    }
    let one_more = uploaded_image_id(&mut a.alice).await;
    let over_limit = json!({ "body": "", "imageId": one_more }).to_string();
    assert_eq!(a.alice.post("/v1/community/chat", &over_limit).await.status(), 400);
    a.harness.clock.advance_ms(DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &over_limit).await.status(), 201);

    a.harness.clock.advance_ms(7 * DAY_MS);
    assert_eq!(a.alice.post("/v1/community/chat", &json!({ "body": "정리" }).to_string()).await.status(), 201);
    assert_eq!(a.alice.get(&format!("{}/v1/community/images/{first_image}", a.base)).await.status(), 404);
}

async fn say(browser: &mut Browser, body: &str) -> i64 {
    let sent = browser.post("/v1/community/chat", &json!({ "body": body }).to_string()).await;
    assert_eq!(sent.status(), 201, "{body}");
    sent.json::<Value>().await.unwrap()["message"]["id"].as_i64().unwrap()
}

async fn count_scope(operator: &mut Browser, scope: Value) -> Value {
    let counted = operator.post("/v1/ops/community/chat/count", &json!({ "scope": scope }).to_string()).await;
    assert_eq!(counted.status(), 200);
    counted.json().await.unwrap()
}

async fn erase_scope(operator: &mut Browser, scope: Value, as_of_ms: &Value) -> i64 {
    let erased = operator.post("/v1/ops/community/chat/erase", &json!({ "scope": scope, "asOfMs": as_of_ms }).to_string()).await;
    assert_eq!(erased.status(), 200);
    erased.json::<Value>().await.unwrap()["erased"].as_i64().unwrap()
}

async fn ops_chat_bodies(operator: &mut Browser, query: &str) -> Vec<String> {
    let url = format!("{}/v1/ops/community/chat{query}", operator.base);
    let page: Value = operator.get(&url).await.json().await.unwrap();
    page["messages"].as_array().unwrap().iter().map(|message| message["body"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn operator_erases_chat_by_time_range_without_touching_messages_sent_after_the_count() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "앨리스").await.status(), 200);
    for (body, then_ms) in [("나흘 전", 2 * DAY_MS), ("이틀 전", 36 * 3_600_000), ("열두 시간 전", 12 * 3_600_000 - 1_800_000), ("반 시간 전", 1_800_000)] {
        say(&mut a.alice, body).await;
        a.harness.clock.advance_ms(then_ms);
    }

    for (scope, expected) in [
        (json!({ "kind": "recent", "hours": 1 }), 1),
        (json!({ "kind": "recent", "hours": 24 }), 2),
        (json!({ "kind": "older", "days": 1 }), 2),
        (json!({ "kind": "older", "days": 3 }), 1),
        (json!({ "kind": "all" }), 4),
    ] {
        assert_eq!(count_scope(&mut a.operator, scope.clone()).await["count"], expected, "{scope}");
    }

    let recent = json!({ "kind": "recent", "hours": 1 });
    let counted = count_scope(&mut a.operator, recent.clone()).await;
    a.harness.clock.advance_ms(5_000);
    say(&mut a.alice, "확인하는 사이에 온 말").await;
    assert_eq!(erase_scope(&mut a.operator, recent, &counted["asOfMs"]).await, 1);
    assert_eq!(ops_chat_bodies(&mut a.operator, "").await, ["확인하는 사이에 온 말", "열두 시간 전", "이틀 전", "나흘 전"]);

    let older = json!({ "kind": "older", "days": 3 });
    let counted = count_scope(&mut a.operator, older.clone()).await;
    assert_eq!(erase_scope(&mut a.operator, older, &counted["asOfMs"]).await, 1);
    let all = json!({ "kind": "all" });
    let counted = count_scope(&mut a.operator, all.clone()).await;
    assert_eq!(erase_scope(&mut a.operator, all.clone(), &counted["asOfMs"]).await, 3);
    assert_eq!(erase_scope(&mut a.operator, all, &counted["asOfMs"]).await, 0);
    assert!(ops_chat_bodies(&mut a.operator, "").await.is_empty());

    let audit: AuditPage = a.operator.get(&format!("{}/v1/audit", a.base)).await.json().await.unwrap();
    let events: Vec<AuditEvent> = audit.records.into_iter().map(|record| record.entry().unwrap().event).collect();
    let mut erased: Vec<(String, u32)> = events
        .iter()
        .filter_map(|event| match event {
            AuditEvent::ChatErased { scope, messages } => Some((scope.clone(), *messages)),
            _ => None,
        })
        .collect();
    erased.sort();
    assert_eq!(erased, [("all".to_owned(), 3), ("older_3d".to_owned(), 1), ("recent_1h".to_owned(), 1)]);
}

#[tokio::test]
async fn operator_erases_one_authors_chat_at_once_from_every_screen_and_from_the_database() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "도배꾼").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "밥").await.status(), 200);
    let first = say(&mut a.alice, "광고 하나").await;
    let reply = a.bob.post("/v1/community/chat", &json!({ "body": "그만하세요", "replyToId": first }).to_string()).await;
    assert_eq!(reply.status(), 201);
    a.harness.clock.advance_ms(3_000);
    let second = say(&mut a.alice, "광고 둘").await;
    report_target(&mut a.bob, "chat", &first.to_string()).await;

    assert_eq!(ops_chat_bodies(&mut a.operator, "?q=%EB%8F%84%EB%B0%B0%EA%BE%BC").await, ["광고 둘", "광고 하나"]);
    assert_eq!(ops_chat_bodies(&mut a.operator, "?q=100%25").await, Vec::<String>::new());
    let detail: Value = a.operator.get(&format!("{}/v1/ops/community/chat/{first}", a.base)).await.json().await.unwrap();
    assert_eq!(detail["authorMessageCount"], 2);
    assert_eq!(detail["conversation"].as_array().unwrap().iter().map(|m| m["body"].as_str().unwrap()).collect::<Vec<_>>(), ["광고 하나", "그만하세요", "광고 둘"]);
    assert_eq!(detail["conversation"][0]["reportCount"], 1);

    let mut sse = open_sse(&a.bob, "/v1/live", None).await;
    let mut buf = String::new();
    read_sse_frame(&mut sse, &mut buf).await;
    let scope = json!({ "kind": "author", "accountId": a.alice_account.to_base64url() });
    let counted = count_scope(&mut a.operator, scope.clone()).await;
    assert_eq!((counted["count"].as_i64(), counted["reportedCount"].as_i64()), (Some(2), Some(1)));
    assert_eq!(erase_scope(&mut a.operator, scope, &counted["asOfMs"]).await, 2);
    let (_, event, data) = read_sse_frame(&mut sse, &mut buf).await;
    assert_eq!(event.as_deref(), Some("chat_deleted"));
    assert_eq!(serde_json::from_str::<Value>(&data).unwrap()["ids"], json!([first, second]));

    let seen: Value = a.bob.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    assert_eq!(seen["messages"].as_array().unwrap().len(), 1);
    assert_eq!(seen["messages"][0]["replyTo"]["status"], "unavailable");
    let states = review_states(&mut a.operator, &first.to_string()).await;
    assert!(!states.is_empty() && states.iter().all(|(status, _, _)| status == "reviewed"));
    let reports: Value = a.operator.get(&format!("{}/v1/ops/community/reports", a.base)).await.json().await.unwrap();
    assert!(reports["reports"][0]["targetPreview"].is_null());

    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(a.harness.database.sqlite_path().unwrap()).read_only(true)).await.unwrap();
    let kept: Vec<String> = sqlx::query_scalar("SELECT body FROM community_chat_messages ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(kept, ["", "그만하세요", ""]);
}

#[tokio::test]
async fn erasing_chat_needs_an_operator_and_a_known_range() {
    let mut a = arena().await;
    let body = json!({ "scope": { "kind": "all" } }).to_string();
    let erase = json!({ "scope": { "kind": "all" }, "asOfMs": 0 }).to_string();
    assert_eq!(a.alice.get(&format!("{}/v1/ops/community/chat", a.base)).await.status(), 403);
    assert_eq!(a.alice.get(&format!("{}/v1/ops/community/chat/1", a.base)).await.status(), 403);
    assert_eq!(a.alice.post("/v1/ops/community/chat/count", &body).await.status(), 403);
    assert_eq!(a.alice.post("/v1/ops/community/chat/erase", &erase).await.status(), 403);
    for scope in [
        json!({ "kind": "recent", "hours": 2 }),
        json!({ "kind": "older", "days": 0 }),
        json!({ "kind": "messages", "ids": [] }),
        json!({ "kind": "messages", "ids": (0..201).collect::<Vec<i64>>() }),
        json!({ "kind": "author", "accountId": " " }),
    ] {
        let refused = a.operator.post("/v1/ops/community/chat/erase", &json!({ "scope": scope, "asOfMs": 0 }).to_string()).await;
        assert_eq!(refused.status(), 400, "{scope}");
    }
    let future = json!({ "scope": { "kind": "all" }, "asOfMs": i64::MAX }).to_string();
    assert_eq!(a.operator.post("/v1/ops/community/chat/erase", &future).await.status(), 400);
    assert_eq!(a.operator.get(&format!("{}/v1/ops/community/chat/999", a.base)).await.status(), 404);
}

async fn refused_chat(browser: &mut Browser, body: &str) -> Value {
    let refused = browser.post("/v1/community/chat", &json!({ "body": body }).to_string()).await;
    assert_eq!(refused.status(), 403, "{body}");
    refused.json().await.unwrap()
}

async fn chat_pauses(operator: &mut Browser) -> Vec<Value> {
    let url = format!("{}/v1/ops/community/sanctions", operator.base);
    let page: Value = operator.get(&url).await.json().await.unwrap();
    page["chatPauses"].as_array().unwrap().clone()
}

#[tokio::test]
async fn repeated_chat_is_paused_longer_each_time_and_only_for_chat() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "도배꾼").await.status(), 200);
    assert_eq!(set_nickname(&mut a.bob, "밥").await.status(), 200);
    for body in ["무료 추천방 오세요", "무료추천방 오세요!", "무료 추천방, 오세요"] {
        say(&mut a.alice, body).await;
        a.harness.clock.advance_ms(3_000);
    }
    for (step, pause_ms) in [(1, 60_000), (2, 600_000), (3, 3_600_000)] {
        let refused = refused_chat(&mut a.alice, "무료 추천방 오세요~").await;
        assert_eq!(refused["code"], "chat_paused");
        assert!(refused["message"].as_str().unwrap().starts_with("같은 말을 되풀이해 채팅을 잠시 멈췄습니다."));
        let pauses = chat_pauses(&mut a.operator).await;
        assert_eq!(pauses.len(), step);
        assert_eq!((pauses[0]["step"].as_u64(), pauses[0]["authorName"].as_str(), pauses[0]["active"].as_bool()), (Some(step as u64), Some("도배꾼"), Some(true)));
        assert_eq!(pauses[0]["untilMs"].as_i64().unwrap() - pauses[0]["startedAtMs"].as_i64().unwrap(), pause_ms);
        write_post(&mut a.alice, &format!("글은 쓸 수 있다 {step}")).await;
        a.harness.clock.advance_ms(pause_ms - 1);
        refused_chat(&mut a.alice, "다른 말도 아직 막힌다").await;
        assert_eq!(chat_pauses(&mut a.operator).await.len(), step);
        a.harness.clock.advance_ms(1);
        for _ in 0..if step == 2 { 3 } else { 0 } {
            say(&mut a.alice, "무료 추천방 오세요").await;
            a.harness.clock.advance_ms(3_000);
        }
    }
    say(&mut a.bob, "다른 사람은 그대로 쓴다").await;
    say(&mut a.alice, "풀린 뒤에는 보낼 수 있다").await;
}

#[tokio::test]
async fn bursts_pause_members_but_not_operators_and_a_lifted_pause_is_forgiven() {
    let mut a = arena().await;
    assert_eq!(set_nickname(&mut a.alice, "수다쟁이").await.status(), 200);
    assert_eq!(set_nickname(&mut a.operator, "레오").await.status(), 200);
    for turn in 0..10 {
        say(&mut a.alice, &format!("서로 다른 말 {turn}")).await;
        say(&mut a.operator, "운영자가 되풀이하는 안내").await;
        a.harness.clock.advance_ms(3_000);
    }
    say(&mut a.operator, "운영자가 되풀이하는 안내").await;
    assert!(refused_chat(&mut a.alice, "열한 번째 말").await["message"].as_str().unwrap().starts_with("너무 자주 보내"));

    let id = chat_pauses(&mut a.operator).await[0]["id"].as_str().unwrap().to_owned();
    let path = format!("/v1/ops/community/chat-pauses/{id}");
    assert_eq!(a.bob.send(Method::DELETE, &path, "{}").await.status(), 403);
    assert_eq!(a.operator.send(Method::DELETE, &path, "{}").await.status(), 204);
    assert_eq!(a.operator.send(Method::DELETE, &path, "{}").await.status(), 404);
    for turn in 0..10 {
        say(&mut a.alice, &format!("풀린 뒤의 말 {turn}")).await;
        a.harness.clock.advance_ms(3_000);
    }
    refused_chat(&mut a.alice, "다시 열한 번째 말").await;
    assert_eq!(chat_pauses(&mut a.operator).await[0]["step"], 1);

    a.harness.clock.advance_ms(7 * DAY_MS);
    say(&mut a.alice, "오랜만입니다").await;
    assert!(chat_pauses(&mut a.operator).await.is_empty());
}
