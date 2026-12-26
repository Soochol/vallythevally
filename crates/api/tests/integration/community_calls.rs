use crate::common;

use crate::community::{open_sse, read_sse_frame};
use crate::community_nickname::{database, set_nickname};
use common::{Browser, Harness};
use contract::ticket::AccountId;
use reqwest::Method;
use serde_json::{Value, json};

const DAY_MS: i64 = 86_400_000;

struct Person {
    browser: Browser,
    account: String,
    name: String,
}

async fn join(harness: &Harness, subject: &str, name: &str) -> Person {
    let mut browser = harness.login("google", subject).await;
    assert_eq!(set_nickname(&mut browser, name).await, 200);
    let account = common::account_of(&mut browser).await;
    Person { browser, account, name: name.to_owned() }
}

async fn room() -> (Harness, Person, Person, Person) {
    let harness = Harness::start().await;
    harness.idp.set_nickname("");
    let alice = join(&harness, "call-alice", "앨리스").await;
    let bob = join(&harness, "call-bob", "밥").await;
    let carol = join(&harness, "call-carol", "캐롤").await;
    (harness, alice, bob, carol)
}

fn span(body: &str, target: &Person) -> Value {
    let written = format!("@{}", target.name);
    let start = body[..body.find(&written).unwrap()].chars().count();
    json!({ "accountId": target.account, "start": start, "length": written.chars().count() })
}

async fn send(harness: &Harness, author: &mut Person, body: &str, mentions: Value, reply_to: Option<i64>) -> reqwest::Response {
    harness.clock.advance_ms(3_000);
    author.browser.post("/v1/community/chat", &json!({ "body": body, "mentions": mentions, "replyToId": reply_to }).to_string()).await
}

async fn say(harness: &Harness, author: &mut Person, body: &str, targets: &[&Person], reply_to: Option<i64>) -> i64 {
    let mentions: Vec<Value> = targets.iter().map(|target| span(body, target)).collect();
    let response = send(harness, author, body, json!(mentions), reply_to).await;
    assert_eq!(response.status(), 201, "{body}");
    response.json::<Value>().await.unwrap()["message"]["id"].as_i64().unwrap()
}

async fn unseen(person: &mut Person) -> Vec<i64> {
    let url = format!("{}/v1/community/chat/calls", person.browser.base);
    let response = person.browser.get(&url).await;
    assert_eq!(response.status(), 200);
    serde_json::from_value(response.json::<Value>().await.unwrap()["unseenIds"].clone()).unwrap()
}

async fn message(person: &mut Person, id: i64) -> Value {
    let url = format!("{}/v1/community/chat", person.browser.base);
    let listed = person.browser.get(&url).await.json::<Value>().await.unwrap();
    listed["messages"].as_array().unwrap().iter().find(|message| message["id"] == id).unwrap_or(&Value::Null).clone()
}

async fn mark_seen(person: &mut Person, ids: &[i64]) {
    let response = person.browser.post("/v1/community/chat/calls/seen", &json!({ "ids": ids }).to_string()).await;
    assert_eq!(response.status(), 204);
}

#[tokio::test]
async fn only_the_picked_account_is_called_and_a_typed_name_calls_nobody() {
    let (harness, mut alice, mut bob, mut carol) = room().await;
    assert_eq!(set_nickname(&mut carol.browser, "밥").await, 200);
    carol.name = "밥".to_owned();

    let picked = say(&harness, &mut alice, "@밥 보세요", &[&bob], None).await;
    let typed = say(&harness, &mut alice, "@밥 손으로 친 글", &[], None).await;

    assert_eq!(unseen(&mut bob).await, vec![picked]);
    assert_eq!(unseen(&mut carol).await, Vec::<i64>::new());
    assert_eq!(message(&mut bob, picked).await["callsMe"], true);
    assert_eq!(message(&mut bob, typed).await["callsMe"], false);
    assert_eq!(message(&mut bob, typed).await["mentions"], json!([]));
    assert_eq!(message(&mut carol, picked).await["callsMe"], false);
    assert_eq!(message(&mut alice, picked).await["callsMe"], false);
}

#[tokio::test]
async fn seen_state_belongs_to_the_account_and_is_announced_only_to_it() {
    let (harness, mut alice, mut bob, mut carol) = room().await;
    let first = say(&harness, &mut alice, "@밥 하나", &[&bob], None).await;
    let second = say(&harness, &mut alice, "@밥 둘 @캐롤", &[&bob, &carol], None).await;
    assert_eq!(unseen(&mut bob).await, vec![first, second]);

    let mut elsewhere = Person { browser: harness.login("google", "call-bob").await, account: bob.account.clone(), name: bob.name.clone() };
    assert_eq!(unseen(&mut elsewhere).await, vec![first, second]);

    let mut mine = open_sse(&elsewhere.browser, "/v1/live", None).await;
    let mut theirs = open_sse(&carol.browser, "/v1/live", None).await;
    let (mut mine_buffer, mut their_buffer) = (String::new(), String::new());
    read_sse_frame(&mut mine, &mut mine_buffer).await;
    read_sse_frame(&mut theirs, &mut their_buffer).await;

    mark_seen(&mut carol, &[first]).await;
    assert_eq!(unseen(&mut bob).await, vec![first, second]);

    mark_seen(&mut bob, &[first]).await;
    mark_seen(&mut bob, &[first]).await;
    assert_eq!(unseen(&mut elsewhere).await, vec![second]);
    assert_eq!(unseen(&mut carol).await, vec![second]);
    let third = say(&harness, &mut alice, "그냥 말", &[], None).await;

    let (_, event, data) = read_sse_frame(&mut mine, &mut mine_buffer).await;
    assert_eq!((event.as_deref(), serde_json::from_str::<Value>(&data).unwrap()), (Some("chat_calls_seen"), json!({ "ids": [first] })));
    let (_, event, data) = read_sse_frame(&mut mine, &mut mine_buffer).await;
    assert_eq!((event.as_deref(), serde_json::from_str::<Value>(&data).unwrap()["id"].as_i64()), (Some("chat"), Some(third)));
    let (_, event, data) = read_sse_frame(&mut theirs, &mut their_buffer).await;
    assert_eq!((event.as_deref(), serde_json::from_str::<Value>(&data).unwrap()["id"].as_i64()), (Some("chat"), Some(third)));
}

#[tokio::test]
async fn a_reply_calls_its_author_once_and_never_oneself() {
    let (harness, mut alice, mut bob, mut carol) = room().await;
    let original = say(&harness, &mut alice, "원래 말", &[], None).await;

    let reply = say(&harness, &mut bob, "답장", &[], Some(original)).await;
    assert_eq!(unseen(&mut alice).await, vec![reply]);
    assert_eq!(message(&mut alice, reply).await["callsMe"], true);
    assert_eq!(message(&mut carol, reply).await["callsMe"], false);

    let both = say(&harness, &mut carol, "@앨리스 답장이면서 부르기 @앨리스", &[&alice], Some(original)).await;
    assert_eq!(unseen(&mut alice).await, vec![reply, both]);

    let own = "@앨리스 내 말에 내가";
    let mentions = json!([span(own, &alice)]);
    assert_eq!(send(&harness, &mut alice, own, mentions, Some(original)).await.status(), 201);
    assert_eq!(unseen(&mut alice).await, vec![reply, both]);
}

#[tokio::test]
async fn muted_deleted_hidden_and_expired_calls_are_not_counted() {
    let (harness, mut alice, mut bob, mut carol) = room().await;
    let original = say(&harness, &mut alice, "원래 말", &[], None).await;
    let muted_mention = say(&harness, &mut bob, "@앨리스 차단될 부르기", &[&alice], None).await;
    let muted_reply = say(&harness, &mut bob, "차단될 답장", &[], Some(original)).await;
    let deleted = say(&harness, &mut carol, "@앨리스 지울 말", &[&alice], None).await;
    let hidden = say(&harness, &mut carol, "@앨리스 숨길 말", &[&alice], None).await;
    let expired = say(&harness, &mut carol, "@앨리스 오래된 말", &[&alice], None).await;
    let kept = say(&harness, &mut carol, "@앨리스 남는 말", &[&alice], None).await;
    assert_eq!(unseen(&mut alice).await, vec![muted_mention, muted_reply, deleted, hidden, expired, kept]);

    let muting = alice.browser.post("/v1/community/mutes", &json!({ "accountId": bob.account }).to_string()).await;
    assert_eq!(muting.status(), 204);
    assert_eq!(unseen(&mut alice).await, vec![deleted, hidden, expired, kept]);

    let deleting = carol.browser.send(Method::DELETE, &format!("/v1/community/chat/{deleted}"), "{}").await;
    assert_eq!(deleting.status(), 204);
    assert_eq!(unseen(&mut alice).await, vec![hidden, expired, kept]);

    let pool = database(&harness).await;
    sqlx::query("UPDATE community_chat_messages SET hidden = 1 WHERE id = $1").bind(hidden).execute(&pool).await.unwrap();
    assert_eq!(unseen(&mut alice).await, vec![expired, kept]);

    sqlx::query("UPDATE community_chat_messages SET created_at_ms = $2 WHERE id = $1").bind(expired).bind(harness.now_ms() - 30 * DAY_MS).execute(&pool).await.unwrap();
    assert_eq!(unseen(&mut alice).await, vec![kept]);
    assert_eq!(message(&mut alice, kept).await["callsMe"], true);
}

#[tokio::test]
async fn three_people_can_be_called_and_a_fourth_or_a_broken_span_is_refused() {
    let (harness, mut alice, mut bob, carol) = room().await;
    let dave = join(&harness, "call-dave", "데이브").await;
    let erin = join(&harness, "call-erin", "이린").await;

    let body = "@밥 @캐롤 @데이브 @이린";
    let four = json!([span(body, &bob), span(body, &carol), span(body, &dave), span(body, &erin)]);
    let bob_account = bob.account.clone();
    let at_bob = |start: usize, length: usize| json!({ "accountId": bob_account, "start": start, "length": length });
    for mentions in [
        four,
        json!([at_bob(0, 2), at_bob(1, 2)]),
        json!([at_bob(0, 5), at_bob(3, 3)]),
        json!([at_bob(0, 99)]),
        json!([at_bob(1, 2)]),
        json!([at_bob(0, 0)]),
        json!([{ "accountId": "not-an-account", "start": 0, "length": 2 }]),
        json!([{ "start": 0, "length": 2 }]),
    ] {
        let response = send(&harness, &mut alice, body, mentions.clone(), None).await;
        assert_eq!(response.status(), 400, "{mentions}");
        assert_eq!(response.json::<Value>().await.unwrap()["code"], "invalid_request", "{mentions}");
    }
    assert_eq!(unseen(&mut bob).await, Vec::<i64>::new());

    let accepted = say(&harness, &mut alice, "@밥 @캐롤 @데이브 그리고 @밥 ", &[&bob, &carol, &dave], None).await;
    assert_eq!(unseen(&mut bob).await, vec![accepted]);
    let twice = json!([at_bob(0, 2), at_bob(3, 2)]);
    let response = send(&harness, &mut alice, "@밥 @밥", twice, None).await;
    assert_eq!(response.status(), 201);
    let repeated = response.json::<Value>().await.unwrap()["message"]["id"].as_i64().unwrap();
    assert_eq!(unseen(&mut bob).await, vec![accepted, repeated]);

    let nobody = json!([{ "accountId": AccountId::from_bytes([9; 16]).to_base64url(), "start": 0, "length": 3 }]);
    let response = send(&harness, &mut alice, "@유령 안녕", nobody, None).await;
    assert_eq!(response.status(), 201);
    let shown = response.json::<Value>().await.unwrap()["message"].clone();
    assert_eq!((&shown["body"], &shown["mentions"]), (&json!("탈퇴한 사용자 안녕"), &json!([{ "start": 0, "length": 7, "accountId": null }])));
}

#[tokio::test]
async fn withdrawal_removes_the_calls_and_leaves_an_unnamed_mention() {
    let (harness, mut alice, mut bob, mut carol) = room().await;
    let original = say(&harness, &mut bob, "원래 말", &[], None).await;
    let mentioned = say(&harness, &mut alice, "🙂 @밥 @캐롤 안녕", &[&bob, &carol], None).await;
    let replied = say(&harness, &mut carol, "답장", &[], Some(mentioned)).await;
    let pool = database(&harness).await;
    let calls_of = |account: String| {
        let pool = pool.clone();
        async move { sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM community_chat_calls WHERE account_id = $1").bind(account).fetch_one(&pool).await.unwrap() }
    };
    assert_eq!((calls_of(bob.account.clone()).await, calls_of(carol.account.clone()).await), (1, 1));

    assert_eq!(bob.browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    assert_eq!((calls_of(bob.account.clone()).await, calls_of(carol.account.clone()).await), (0, 1));
    let shown = message(&mut alice, mentioned).await;
    assert_eq!(shown["body"], "🙂 탈퇴한 사용자 @캐롤 안녕");
    assert_eq!(shown["mentions"], json!([{ "start": 2, "length": 7, "accountId": null }, { "start": 10, "length": 3, "accountId": carol.account }]));
    assert_eq!(message(&mut alice, original).await["accountId"], Value::Null);
    assert_eq!(message(&mut alice, replied).await["replyTo"]["excerpt"], "🙂 탈퇴한 사용자 @캐롤 안녕");
}

#[tokio::test]
async fn a_renamed_target_shows_the_new_name_wherever_the_message_is_read() {
    let (harness, mut alice, mut bob, carol) = room().await;
    let mut operator = harness.login("google", "call-operator").await;
    let operator_account = AccountId::from_base64url(&common::account_of(&mut operator).await).unwrap();
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(operator_account);
        })
        .await;
    let mut operator = operator.on(base);

    let mentioned = say(&harness, &mut alice, "🙂 @밥 님과 @캐롤", &[&bob, &carol], None).await;
    assert_eq!(set_nickname(&mut bob.browser, "새로운밥이름").await, 200);

    let shown = message(&mut alice, mentioned).await;
    assert_eq!(shown["body"], "🙂 @새로운밥이름 님과 @캐롤");
    assert_eq!(shown["mentions"], json!([{ "start": 2, "length": 7, "accountId": bob.account }, { "start": 13, "length": 3, "accountId": carol.account }]));

    let mut stream = open_sse(&bob.browser, "/v1/live", None).await;
    let mut buffer = String::new();
    read_sse_frame(&mut stream, &mut buffer).await;
    let replied = say(&harness, &mut alice, "@밥 이어서", &[], Some(mentioned)).await;
    let live = say(&harness, &mut alice, "👋 @새로운밥이름", &[&Person { browser: bob.browser.on(bob.browser.base.clone()), account: bob.account.clone(), name: "새로운밥이름".to_owned() }], None).await;
    assert_eq!(message(&mut alice, replied).await["replyTo"]["excerpt"], "🙂 @새로운밥이름 님과 @캐롤");
    read_sse_frame(&mut stream, &mut buffer).await;
    let (_, _, data) = read_sse_frame(&mut stream, &mut buffer).await;
    let pushed: Value = serde_json::from_str(&data).unwrap();
    assert_eq!((&pushed["id"], &pushed["body"], &pushed["callsMe"]), (&json!(live), &json!("👋 @새로운밥이름"), &json!(true)));
    assert_eq!(pushed["mentions"], json!([{ "start": 2, "length": 7, "accountId": bob.account }]));

    let report = operator.post("/v1/community/reports", &json!({ "targetKind": "chat", "targetId": mentioned.to_string(), "reason": "확인" }).to_string()).await;
    assert_eq!(report.status(), 201);
    let url = format!("{}/v1/ops/community/reports", operator.base);
    let reports = operator.get(&url).await.json::<Value>().await.unwrap();
    assert_eq!(reports["reports"][0]["targetPreview"], "🙂 @새로운밥이름 님과 @캐롤");
}
