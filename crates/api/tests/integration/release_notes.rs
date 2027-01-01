use crate::common;
use crate::community::sample_jpeg_with_exif;

use common::{Browser, CATALOG_TOKEN, Harness, Options};
use reqwest::Method;
use serde_json::{Value, json};

const NOTES: &str = "/v1/release-notes";
const OPS: &str = "/v1/ops/release-notes";

async fn send(browser: &mut Browser, method: Method, path: &str, body: Value) -> u16 {
    browser.send(method, path, &body.to_string()).await.status().as_u16()
}

async fn read(browser: &mut Browser, path: &str) -> Value {
    let response = browser.get(&format!("{}{path}", browser.base)).await;
    assert_eq!(response.status(), 200, "{path}");
    response.json().await.unwrap()
}

fn note(titles: &[&str]) -> Value {
    json!({ "big": true, "items": titles.iter().map(|title| json!({ "kind": "new", "title": title, "body": "설명", "place": "page:heatmap" })).collect::<Vec<_>>() })
}

async fn draft(base: &str, version: &str, token: &str, body: Value) -> u16 {
    from_deploy(base, version, "draft", token, body).await
}

async fn from_deploy(base: &str, version: &str, action: &str, token: &str, body: Value) -> u16 {
    reqwest::Client::new()
        .put(format!("{base}/internal/v1/release-notes/{version}/{action}"))
        .bearer_auth(token)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

async fn send_picture(base: &str, token: &str) -> reqwest::Response {
    reqwest::Client::new()
        .post(format!("{base}/internal/v1/release-notes/images"))
        .bearer_auth(token)
        .header("content-type", "image/jpeg")
        .body(sample_jpeg_with_exif())
        .send()
        .await
        .unwrap()
}

struct Room {
    harness: Harness,
    base: String,
    operator: Browser,
    member: Browser,
}

async fn room() -> Room {
    let harness = Harness::start_with(Options { catalog_token: Some(CATALOG_TOKEN.to_owned()), ..Options::default() }).await;
    let mut operator = harness.login("google", "release-operator").await;
    let member = harness.login("naver", "release-member").await;
    let account = contract::ticket::AccountId::from_base64url(&common::account_of(&mut operator).await).unwrap();
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(account);
        })
        .await;
    harness.clock.advance_ms(60_000);
    Room { operator: operator.on(base.clone()), member: member.on(base.clone()), base, harness }
}

#[tokio::test]
async fn members_see_a_note_only_after_the_operator_publishes_it() {
    let Room { harness: _harness, base, mut operator, mut member } = room().await;
    assert_eq!(draft(&base, "2027.1.2", "wrong-token-wrong-token-wrong-token", note(&["초안"])).await, 401);
    assert_eq!(draft(&base, "2027.1.2", CATALOG_TOKEN, note(&["초안"])).await, 201);
    assert_eq!(read(&mut member, NOTES).await["releases"], json!([]));
    let ops_url = format!("{}{OPS}", member.base);
    assert_eq!(member.get(&ops_url).await.status(), 403);

    assert_eq!(send(&mut operator, Method::PUT, &format!("{OPS}/2027.1.2"), note(&["고친 글"])).await, 204);
    assert_eq!(draft(&base, "2027.1.2", CATALOG_TOKEN, note(&["다시 온 초안"])).await, 200);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/publish"), json!({})).await, 204);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/publish"), json!({})).await, 409);

    let seen = read(&mut member, NOTES).await;
    assert_eq!(seen["releases"][0]["items"][0]["title"], "고친 글");
    assert!(seen["releases"][0]["publishedAtMs"].as_i64() > seen["readThroughMs"].as_i64());

    assert_eq!(send(&mut operator, Method::DELETE, &format!("{OPS}/2027.1.2"), json!({})).await, 404);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/retract"), json!({})).await, 204);
    assert_eq!(read(&mut member, NOTES).await["releases"], json!([]));
    assert_eq!(send(&mut operator, Method::DELETE, &format!("{OPS}/2027.1.2"), json!({})).await, 204);
}

#[tokio::test]
async fn a_deploy_publishes_its_note_at_once_and_never_replaces_one_already_there() {
    let Room { harness: _harness, base, mut operator, mut member } = room().await;
    assert_eq!(from_deploy(&base, "2027.1.2", "publish", "wrong-token-wrong-token-wrong-token", note(&["글"])).await, 401);
    assert_eq!(from_deploy(&base, "2027.1.2", "publish", CATALOG_TOKEN, note(&[])).await, 400);
    assert_eq!(from_deploy(&base, "2027.1.2", "publish", CATALOG_TOKEN, note(&["배포가 쓴 글"])).await, 201);
    let seen = read(&mut member, NOTES).await;
    assert_eq!(seen["releases"][0]["big"], json!(true));
    assert!(seen["releases"][0]["publishedAtMs"].as_i64() > seen["popupThroughMs"].as_i64());

    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/retract"), json!({})).await, 204);
    assert_eq!(from_deploy(&base, "2027.1.2", "publish", CATALOG_TOKEN, note(&["다시 온 글"])).await, 200);
    assert_eq!(read(&mut member, NOTES).await["releases"], json!([]));
}

#[tokio::test]
async fn a_picture_sent_by_a_deploy_is_read_by_members_in_the_published_note() {
    let Room { harness: _harness, base, operator: _operator, mut member } = room().await;
    assert_eq!(send_picture(&base, "wrong-token-wrong-token-wrong-token").await.status(), 401);
    let sent = send_picture(&base, CATALOG_TOKEN).await;
    assert_eq!(sent.status(), 201);
    let id = sent.json::<Value>().await.unwrap()["id"].as_str().unwrap().to_owned();
    let mut pictured = note(&["그림이 있는 글"]);
    pictured["items"][0]["imageId"] = json!(id);
    assert_eq!(from_deploy(&base, "2027.1.2", "publish", CATALOG_TOKEN, pictured).await, 201);
    assert_eq!(read(&mut member, NOTES).await["releases"][0]["items"][0]["imageId"], json!(id));
    let url = format!("{}/v1/release-notes/images/{id}", member.base);
    let picture = member.get(&url).await;
    assert_eq!((picture.status().as_u16(), picture.headers()["content-type"].to_str().unwrap()), (200, "image/jpeg"));
}

#[tokio::test]
async fn closing_the_popup_keeps_the_note_unread_and_marks_never_go_back() {
    let Room { harness, base: _base, mut operator, mut member } = room().await;
    assert_eq!(send(&mut operator, Method::PUT, &format!("{OPS}/2027.1.2"), note(&["글"])).await, 204);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/publish"), json!({})).await, 204);
    let published = read(&mut member, NOTES).await["releases"][0]["publishedAtMs"].as_i64().unwrap();
    harness.clock.advance_ms(1_000);

    assert_eq!(send(&mut member, Method::POST, "/v1/release-notes/marks", json!({ "mark": "popup", "throughMs": published })).await, 204);
    let after_popup = read(&mut member, NOTES).await;
    assert_eq!(after_popup["popupThroughMs"], json!(published));
    assert!(after_popup["readThroughMs"].as_i64().unwrap() < published);

    assert_eq!(send(&mut member, Method::POST, "/v1/release-notes/marks", json!({ "mark": "read", "throughMs": published })).await, 204);
    assert_eq!(send(&mut member, Method::POST, "/v1/release-notes/marks", json!({ "mark": "read", "throughMs": 0 })).await, 204);
    assert_eq!(read(&mut member, NOTES).await["readThroughMs"], json!(published));
}

#[tokio::test]
async fn an_account_made_after_a_note_starts_with_it_already_read() {
    let Room { harness, base, mut operator, member: _member } = room().await;
    assert_eq!(send(&mut operator, Method::PUT, &format!("{OPS}/2027.1.2"), note(&["글"])).await, 204);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.2/publish"), json!({})).await, 204);
    harness.clock.advance_ms(5_000);
    let mut newcomer = harness.login("google", "release-newcomer").await.on(base);
    let seen = read(&mut newcomer, NOTES).await;
    assert!(seen["releases"][0]["publishedAtMs"].as_i64() <= seen["readThroughMs"].as_i64());
}

#[tokio::test]
async fn wrong_versions_and_empty_notes_are_refused() {
    let Room { harness: _harness, base: _base, mut operator, member: _member } = room().await;
    assert_eq!(send(&mut operator, Method::PUT, &format!("{OPS}/0.1.0"), note(&["글"])).await, 400);
    assert_eq!(send(&mut operator, Method::PUT, &format!("{OPS}/2027.1.3"), note(&[])).await, 204);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.3/publish"), json!({})).await, 400);
    assert_eq!(send(&mut operator, Method::POST, &format!("{OPS}/2027.1.9/publish"), json!({})).await, 404);
}
