use crate::common;

use api::store::Store;
use common::{Browser, Harness};
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};

const PROVIDER_NAME: &str = "홍길동";

pub(crate) async fn set_nickname(browser: &mut Browser, nickname: &str) -> u16 {
    browser.send(Method::PUT, "/v1/profile/nickname", &json!({ "nickname": nickname }).to_string()).await.status().as_u16()
}

pub(crate) async fn database(harness: &Harness) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap())).await.unwrap()
}

async fn read(browser: &mut Browser, path: &str) -> Value {
    let url = format!("{}{path}", browser.base);
    let response = browser.get(&url).await;
    assert_eq!(response.status(), 200, "{path}");
    response.json().await.unwrap()
}

async fn created(browser: &mut Browser, path: &str, body: Value) -> Value {
    let response = browser.post(path, &body.to_string()).await;
    assert_eq!(response.status(), 201, "{path}");
    response.json().await.unwrap()
}

async fn chat(browser: &mut Browser, body: &str) -> Value {
    created(browser, "/v1/community/chat", json!({ "body": body })).await["message"].clone()
}

async fn account(browser: &mut Browser) -> String {
    read(browser, "/v1/session").await["account"].as_str().unwrap().to_owned()
}

struct Written {
    harness: Harness,
    author: Browser,
    reader: Browser,
    author_account: String,
    post_id: String,
}

async fn written_under(nickname: &str) -> Written {
    let harness = Harness::start().await;
    harness.idp.set_nickname(PROVIDER_NAME);
    let mut author = harness.login("google", "nick-author").await;
    let mut reader = harness.login("google", "nick-reader").await;
    assert_eq!(set_nickname(&mut author, nickname).await, 200);
    assert_eq!(set_nickname(&mut reader, "읽는이").await, 200);
    let author_account = account(&mut author).await;
    let post_id = created(&mut author, "/v1/community/posts", json!({ "title": "제목", "body": "본문" })).await["post"]["id"].as_str().unwrap().to_owned();
    created(&mut author, &format!("/v1/community/posts/{post_id}/comments"), json!({ "body": "댓글" })).await;
    let said = chat(&mut author, "첫 말").await["id"].as_i64().unwrap();
    created(&mut reader, "/v1/community/chat", json!({ "body": "답장", "replyToId": said })).await;
    Written { harness, author, reader, author_account, post_id }
}

async fn names_shown(written: &mut Written) -> Vec<String> {
    let chats = read(&mut written.reader, "/v1/community/chat").await;
    let posts = read(&mut written.reader, "/v1/community/posts?kind=all").await;
    let detail = read(&mut written.reader, &format!("/v1/community/posts/{}", written.post_id)).await;
    let profile = read(&mut written.reader, &format!("/v1/community/profiles/{}", written.author_account)).await;
    [
        &chats["messages"][0]["authorName"],
        &chats["messages"][1]["replyTo"]["authorName"],
        &posts["posts"][0]["authorName"],
        &detail["post"]["authorName"],
        &detail["comments"][0]["authorName"],
        &profile["displayName"],
    ]
    .map(|name| name.as_str().unwrap().to_owned())
    .to_vec()
}

#[tokio::test]
async fn another_account_sees_only_the_chosen_nickname_and_never_the_provider_name() {
    let mut written = written_under("schu").await;
    assert_eq!(names_shown(&mut written).await, vec!["schu"; 6]);

    let muting = written.reader.post("/v1/community/mutes", &json!({ "accountId": written.author_account }).to_string()).await;
    assert_eq!(muting.status(), 204);
    let mutes = read(&mut written.reader, "/v1/community/mutes").await;
    assert_eq!(mutes["mutes"][0]["displayName"], "schu");

    let unmuting = written.reader.send(Method::DELETE, &format!("/v1/community/mutes/{}", written.author_account), "{}").await;
    assert_eq!(unmuting.status(), 204);
    let paths = ["/v1/community/chat", "/v1/community/posts?kind=all", "/v1/community/mutes", "/v1/community/inbox"];
    let detail = format!("/v1/community/posts/{}", written.post_id);
    let profile = format!("/v1/community/profiles/{}", written.author_account);
    for path in paths.into_iter().chain([detail.as_str(), profile.as_str()]) {
        let body = read(&mut written.reader, path).await.to_string();
        assert!(!body.contains(PROVIDER_NAME), "{path}: {body}");
    }

    let session = read(&mut written.author, "/v1/session").await;
    assert_eq!((&session["nickname"], &session["chosenNickname"]), (&json!(PROVIDER_NAME), &json!("schu")));
}

#[tokio::test]
async fn requests_and_operator_notices_are_signed_with_the_chosen_nickname() {
    let harness = Harness::start().await;
    harness.idp.set_nickname(PROVIDER_NAME);
    let mut operator = harness.login("google", "nick-operator").await;
    let operator_account = common::account_of(&mut operator).await;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(contract::ticket::AccountId::from_base64url(&operator_account).unwrap());
        })
        .await;
    let mut operator = operator.on(base);

    let unnamed = created(&mut operator, "/v1/requests", json!({ "kind": "feature", "body": "이름 없이" })).await.to_string();
    assert!(!unnamed.contains(PROVIDER_NAME), "{unnamed}");

    assert_eq!(set_nickname(&mut operator, "schu").await, 200);
    harness.clock.advance_ms(60_000);
    let named = created(&mut operator, "/v1/requests", json!({ "kind": "feature", "body": "이름 있게" })).await.to_string();
    assert!(named.contains("schu") && !named.contains(PROVIDER_NAME), "{named}");

    created(&mut operator, "/v1/ops/broadcasts", json!({ "kind": "both", "severity": "normal", "title": "공지", "body": "내용" })).await;
    let posts = read(&mut operator, "/v1/community/posts?kind=all").await;
    assert_eq!(posts["notices"][0]["authorName"], "schu");
}

#[tokio::test]
async fn the_chosen_nickname_is_still_used_after_logging_in_again_with_the_provider() {
    let harness = Harness::start().await;
    harness.idp.set_nickname(PROVIDER_NAME);
    let mut first = harness.login("google", "nick-keep").await;
    assert_eq!(set_nickname(&mut first, "schu").await, 200);
    let owner = account(&mut first).await;
    assert_eq!(first.post("/v1/session/logout", "{}").await.status(), 204);

    let mut again = harness.login("google", "nick-keep").await;
    assert_eq!(chat(&mut again, "다시 왔어요").await["authorName"], "schu");

    sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ('naver', 'nick-keep-naver', $1)")
        .bind(contract::ticket::AccountId::from_base64url(&owner).unwrap().as_bytes().as_slice())
        .execute(&database(&harness).await)
        .await
        .unwrap();

    let mut by_naver = harness.login("naver", "nick-keep-naver").await;
    let session = read(&mut by_naver, "/v1/session").await;
    assert_eq!((&session["account"], &session["provider"], &session["chosenNickname"]), (&json!(owner), &json!("naver"), &json!("schu")));
    harness.clock.advance_ms(3_000);
    assert_eq!(chat(&mut by_naver, "네이버로 왔어요").await["authorName"], "schu");
}

#[tokio::test]
async fn an_account_with_only_a_provider_name_must_choose_a_nickname_before_writing() {
    let written = written_under("schu").await;
    let mut newcomer = written.harness.login("google", "nick-newcomer").await;
    assert_eq!(read(&mut newcomer, "/v1/session").await["nickname"], PROVIDER_NAME);
    let comments = format!("/v1/community/posts/{}/comments", written.post_id);
    for (path, body) in [
        ("/v1/community/chat", json!({ "body": "안녕하세요" })),
        ("/v1/community/posts", json!({ "title": "제목", "body": "본문" })),
        (comments.as_str(), json!({ "body": "댓글" })),
    ] {
        let response = newcomer.post(path, &body.to_string()).await;
        assert_eq!(response.status(), 400, "{path}");
        assert_eq!(response.json::<Value>().await.unwrap()["code"], "nickname_required", "{path}");
    }
}

async fn save_screen_state(browser: &mut Browser, state: Value) {
    let response = browser.send(Method::PUT, "/v1/documents/settings/main", &json!({ "readVersion": 0, "body": state }).to_string()).await;
    assert_eq!(response.status(), 200);
}

async fn restart(harness: &Harness) {
    drop(Store::sqlite(&harness.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap());
    harness.clock.advance_ms(11_000);
}

async fn forget_chosen_nicknames(harness: &Harness) {
    sqlx::query("UPDATE accounts SET chosen_nickname = NULL").execute(&database(harness).await).await.unwrap();
    harness.clock.advance_ms(11_000);
}

#[tokio::test]
async fn a_name_saved_in_my_info_becomes_the_nickname_once_and_renames_what_was_written() {
    let mut written = written_under("예전이름").await;
    forget_chosen_nicknames(&written.harness).await;
    save_screen_state(&mut written.author, json!({ "profile": { "displayName": "  옮긴이름 " } })).await;

    restart(&written.harness).await;
    assert_eq!(read(&mut written.author, "/v1/session").await["chosenNickname"], "옮긴이름");
    assert_eq!(names_shown(&mut written).await, vec!["옮긴이름"; 6]);

    assert_eq!(set_nickname(&mut written.author, "새로고른").await, 200);
    restart(&written.harness).await;
    restart(&written.harness).await;
    assert_eq!(read(&mut written.author, "/v1/session").await["chosenNickname"], "새로고른");
    assert_eq!(names_shown(&mut written).await, vec!["새로고른"; 6]);
}

#[tokio::test]
async fn a_saved_name_the_rules_refuse_or_an_unreadable_screen_state_is_left_alone() {
    let harness = Harness::start().await;
    harness.idp.set_nickname(PROVIDER_NAME);
    let states = [
        json!({ "profile": { "displayName": "가".repeat(13) } }),
        json!({ "profile": { "displayName": "운영자" } }),
        json!({ "profile": { "displayName": 5 } }),
        json!({ "profile": null }),
        json!([1, 2]),
        json!("글자"),
    ];
    let mut browsers = Vec::new();
    for (index, state) in states.into_iter().enumerate() {
        let mut browser = harness.login("google", &format!("nick-odd-{index}")).await;
        save_screen_state(&mut browser, state).await;
        browsers.push(browser);
    }
    let mut broken = harness.login("google", "nick-broken").await;
    save_screen_state(&mut broken, json!({})).await;
    let broken_account = contract::ticket::AccountId::from_base64url(&account(&mut broken).await).unwrap();
    sqlx::query("UPDATE documents SET body = '{not json' WHERE account_id = $1")
        .bind(broken_account.as_bytes().as_slice())
        .execute(&database(&harness).await)
        .await
        .unwrap();
    browsers.push(broken);
    let mut valid = harness.login("google", "nick-valid").await;
    save_screen_state(&mut valid, json!({ "profile": { "displayName": "가".repeat(12) } })).await;

    restart(&harness).await;

    assert_eq!(read(&mut valid, "/v1/session").await["chosenNickname"], "가".repeat(12));
    for mut browser in browsers {
        assert_eq!(read(&mut browser, "/v1/session").await["chosenNickname"], Value::Null);
        let response = browser.post("/v1/community/chat", &json!({ "body": "안녕" }).to_string()).await;
        assert_eq!(response.json::<Value>().await.unwrap()["code"], "nickname_required");
    }
}

#[tokio::test]
async fn renaming_updates_chat_posts_comments_and_reply_heads_already_written() {
    let mut written = written_under("처음이름").await;
    assert_eq!(names_shown(&mut written).await, vec!["처음이름"; 6]);
    assert_eq!(set_nickname(&mut written.author, "바꾼이름").await, 200);
    assert_eq!(names_shown(&mut written).await, vec!["바꾼이름"; 6]);
    let chats = read(&mut written.reader, "/v1/community/chat").await;
    assert_eq!(chats["messages"][1]["authorName"], "읽는이");
}

#[tokio::test]
async fn a_nickname_is_one_to_twelve_characters() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "nick-length").await;
    for accepted in ["가".to_owned(), "가".repeat(12), "🙂a".repeat(6)] {
        assert_eq!(set_nickname(&mut browser, &accepted).await, 200, "{accepted}");
    }
    for refused in [String::new(), "   ".to_owned(), "가".repeat(13)] {
        assert_eq!(set_nickname(&mut browser, &refused).await, 400, "{refused}");
    }
    assert_eq!(read(&mut browser, "/v1/session").await["chosenNickname"], "🙂a".repeat(6));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_name_saved_while_writing_is_on_the_chat_post_and_comment() {
    let Written { harness, author: mut renaming, mut reader, post_id, .. } = written_under("이름0").await;
    let mut chatting = renaming.on(renaming.base.clone());
    let mut posting = renaming.on(renaming.base.clone());
    let mut commenting = renaming.on(renaming.base.clone());
    let comments = format!("/v1/community/posts/{post_id}/comments");
    for round in 1..=20 {
        harness.clock.advance_ms(60_000);
        let name = format!("이름{round}");
        let (renamed, _, post, _) = tokio::join!(
            set_nickname(&mut renaming, &name),
            chat(&mut chatting, "말"),
            created(&mut posting, "/v1/community/posts", json!({ "title": "글", "body": "본문" })),
            created(&mut commenting, &comments, json!({ "body": "댓글" })),
        );
        assert_eq!(renamed, 200);
        let chats = read(&mut reader, "/v1/community/chat").await;
        let detail = read(&mut reader, &format!("/v1/community/posts/{post_id}")).await;
        let written = read(&mut reader, &format!("/v1/community/posts/{}", post["post"]["id"].as_str().unwrap())).await;
        let shown = [
            &chats["messages"].as_array().unwrap().last().unwrap()["authorName"],
            &written["post"]["authorName"],
            &detail["comments"].as_array().unwrap().last().unwrap()["authorName"],
        ];
        assert_eq!(shown, [&json!(name); 3], "round {round}");
    }
}
