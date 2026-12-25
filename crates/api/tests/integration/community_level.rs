use crate::common;

use api::community::level::level_for_score;
use api::community::model::{CommunityProfileResponse, MyLevelResponse};
use common::{Browser, Harness};
use contract::session::SessionView;
use contract::ticket::AccountId;
use domain::{KstDate, KstTime, TimeOfDay};
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::collections::HashMap;

struct LevelArena {
    harness: Harness,
    base: String,
    operator: Browser,
    alice: Browser,
    bob: Browser,
    operator_account: AccountId,
    alice_account: AccountId,
}

async fn pool_of(harness: &Harness) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap()).foreign_keys(true)).await.unwrap()
}

async fn session_of(browser: &mut Browser, base: &str) -> SessionView {
    browser.get(&format!("{base}/v1/session")).await.json().await.unwrap()
}

async fn set_nickname(browser: &mut Browser, nickname: &str) {
    let response = browser.send(Method::PUT, "/v1/profile/nickname", &json!({ "nickname": nickname }).to_string()).await;
    assert_eq!(response.status(), 200);
}

fn advance_to_kst(harness: &Harness, date: KstDate, time: TimeOfDay) {
    let target_ms = KstTime::from_kst_civil(date, time).unix() * 1_000;
    let delta_ms = target_ms - harness.now_ms();
    assert!(delta_ms >= 0, "target {date} {time} must not precede current clock");
    harness.clock.advance_ms(delta_ms);
}

async fn level_arena() -> LevelArena {
    let harness = Harness::start().await;
    harness.idp.set_nickname("");
    let mut operator = harness.login("google", "lvl-op").await;
    let mut alice = harness.login("google", "lvl-alice").await;
    let mut bob = harness.login("google", "lvl-bob").await;
    let operator_account = session_of(&mut operator, &harness.base).await.account;
    let alice_account = session_of(&mut alice, &harness.base).await.account;
    let _ = session_of(&mut bob, &harness.base).await;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(operator_account);
        })
        .await;
    LevelArena {
        operator: operator.on(base.clone()),
        alice: alice.on(base.clone()),
        bob: bob.on(base.clone()),
        operator_account,
        alice_account,
        base,
        harness,
    }
}

async fn my_level(browser: &mut Browser, base: &str) -> MyLevelResponse {
    let response = browser.get(&format!("{base}/v1/community/me/level")).await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn post_comment_count(browser: &mut Browser, base: &str, post_id: &str) -> i64 {
    let response = browser.get(&format!("{base}/v1/community/posts/{post_id}")).await;
    assert_eq!(response.status(), 200);
    let body: Value = response.json().await.unwrap();
    body["post"]["commentCount"].as_i64().unwrap()
}

#[tokio::test]
async fn kst_day_rollover_scoring_daily_cap_and_chat_zero_points() {
    let mut a = level_arena().await;
    let day1 = KstTime::from_unix(a.harness.now_ms() / 1_000).kst_date();
    let day2 = day1.add_days(1);

    advance_to_kst(&a.harness, day1, TimeOfDay::hms(23, 50, 0).unwrap());
    set_nickname(&mut a.alice, "레벨테스터").await;

    let initial = my_level(&mut a.alice, &a.base).await;
    assert!(!initial.is_operator);
    assert_eq!(initial.score, 1);
    assert_eq!(initial.level, Some(2));
    assert_eq!(initial.attendance_days, 1);
    assert_eq!(initial.today_attendance_points, 1);
    assert_eq!(initial.today_attendance_max, 1);
    assert_eq!(initial.today_writing_points, 0);
    assert_eq!(initial.today_writing_max, 3);
    assert_eq!(initial.post_count, 0);
    assert_eq!(initial.comment_count, 0);
    assert_eq!(initial.editor_pick_count, 0);

    let chat_res = a.alice.post("/v1/community/chat", &json!({ "body": "채팅은 점수 없음" }).to_string()).await;
    assert_eq!(chat_res.status(), 201);
    let chat_json: Value = chat_res.json().await.unwrap();
    assert_eq!(chat_json["message"]["authorLevel"], 2);
    assert_eq!(chat_json["message"]["authorAttendanceDays"], 1);

    let after_chat = my_level(&mut a.alice, &a.base).await;
    assert_eq!(after_chat.score, 1);
    assert_eq!(after_chat.today_writing_points, 0);

    let post_res = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "삼성전자 분석", "body": "차트 정리" }).to_string())
        .await;
    assert_eq!(post_res.status(), 201);
    let post_json: Value = post_res.json().await.unwrap();
    let post_id = post_json["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(post_json["post"]["authorLevel"], 3);

    let after_post = my_level(&mut a.alice, &a.base).await;
    assert_eq!(after_post.score, 3);
    assert_eq!(after_post.level, Some(3));
    assert_eq!(after_post.today_writing_points, 2);
    assert_eq!(after_post.post_count, 1);

    let cmt_res = a
        .alice
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "첫 댓글" }).to_string())
        .await;
    assert_eq!(cmt_res.status(), 201);
    let cmt_json: Value = cmt_res.json().await.unwrap();
    assert_eq!(cmt_json["comment"]["authorLevel"], 3);

    let at_cap = my_level(&mut a.alice, &a.base).await;
    assert_eq!(at_cap.score, 4);
    assert_eq!(at_cap.level, Some(3));
    assert_eq!(at_cap.today_writing_points, 3);
    assert_eq!(at_cap.comment_count, 1);

    advance_to_kst(&a.harness, day1, TimeOfDay::hms(23, 59, 0).unwrap());
    let note_res = a
        .alice
        .post(
            "/v1/community/posts",
            &json!({ "kind": "symbol_note", "body": "종목 메모", "symbols": ["005930"] }).to_string(),
        )
        .await;
    assert_eq!(note_res.status(), 201);
    let extra_post = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "추가 글", "body": "상한 초과" }).to_string())
        .await;
    assert_eq!(extra_post.status(), 201);
    let extra_cmt = a
        .alice
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "상한 초과 댓글" }).to_string())
        .await;
    assert_eq!(extra_cmt.status(), 201);

    let still_capped = my_level(&mut a.alice, &a.base).await;
    assert_eq!(still_capped.score, 4);
    assert_eq!(still_capped.today_writing_points, 3);
    assert_eq!(still_capped.post_count, 3);
    assert_eq!(still_capped.comment_count, 2);

    advance_to_kst(&a.harness, day2, TimeOfDay::hms(0, 1, 0).unwrap());
    let next_day_start = my_level(&mut a.alice, &a.base).await;
    assert_eq!(next_day_start.attendance_days, 2);
    assert_eq!(next_day_start.today_attendance_points, 1);
    assert_eq!(next_day_start.today_writing_points, 0);
    assert_eq!(next_day_start.score, 5);
    assert_eq!(next_day_start.level, Some(4));

    let day2_note = a
        .alice
        .post(
            "/v1/community/posts",
            &json!({ "kind": "symbol_note", "body": "둘째날 종목 메모", "symbols": ["000660"] }).to_string(),
        )
        .await;
    assert_eq!(day2_note.status(), 201);
    let day2_post = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "둘째날 분석", "body": "본문" }).to_string())
        .await;
    assert_eq!(day2_post.status(), 201);
    let day2_extra = a
        .alice
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "둘째날 초과 댓글" }).to_string())
        .await;
    assert_eq!(day2_extra.status(), 201);

    let day2_end = my_level(&mut a.alice, &a.base).await;
    assert_eq!(day2_end.today_writing_points, 3);
    assert_eq!(day2_end.score, 8);
    assert_eq!(day2_end.level, Some(5));
}

#[tokio::test]
async fn deletion_and_hide_unhide_adjust_score_and_level() {
    let mut a = level_arena().await;
    set_nickname(&mut a.alice, "숨김테스터").await;

    let post_res = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "분석글", "body": "본문 내용" }).to_string())
        .await;
    assert_eq!(post_res.status(), 201);
    let post_id = post_res.json::<Value>().await.unwrap()["post"]["id"].as_str().unwrap().to_owned();

    let cmt_res = a
        .alice
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "댓글 내용" }).to_string())
        .await;
    assert_eq!(cmt_res.status(), 201);
    let comment_id = cmt_res.json::<Value>().await.unwrap()["comment"]["id"].as_str().unwrap().to_owned();

    let baseline = my_level(&mut a.alice, &a.base).await;
    assert_eq!((baseline.score, baseline.level, baseline.post_count, baseline.comment_count), (4, Some(3), 1, 1));
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 1);

    let forbidden = a
        .bob
        .post(&format!("/v1/ops/community/comments/{comment_id}/hide"), &json!({ "hidden": true }).to_string())
        .await;
    assert_eq!(forbidden.status(), 403);

    let hide_post = a
        .operator
        .post(
            &format!("/v1/ops/community/posts/{post_id}/hide"),
            &json!({ "hidden": true, "reason": "임시 숨김" }).to_string(),
        )
        .await;
    assert_eq!(hide_post.status(), 200);
    let after_hide_post = my_level(&mut a.alice, &a.base).await;
    assert_eq!(
        (after_hide_post.score, after_hide_post.level, after_hide_post.today_writing_points, after_hide_post.post_count, after_hide_post.comment_count),
        (2, Some(2), 1, 0, 1)
    );

    let hide_cmt = a
        .operator
        .post(
            &format!("/v1/ops/community/comments/{comment_id}/hide"),
            &json!({ "hidden": true, "reason": "댓글 숨김" }).to_string(),
        )
        .await;
    assert_eq!(hide_cmt.status(), 200);
    let after_hide_cmt = my_level(&mut a.alice, &a.base).await;
    assert_eq!(
        (after_hide_cmt.score, after_hide_cmt.level, after_hide_cmt.today_writing_points, after_hide_cmt.post_count, after_hide_cmt.comment_count),
        (1, Some(2), 0, 0, 0)
    );
    assert_eq!(post_comment_count(&mut a.operator, &a.base, &post_id).await, 0);

    let unhide_cmt = a
        .operator
        .post(&format!("/v1/ops/community/comments/{comment_id}/hide"), &json!({ "hidden": false }).to_string())
        .await;
    assert_eq!(unhide_cmt.status(), 200);
    let after_unhide_cmt = my_level(&mut a.alice, &a.base).await;
    assert_eq!((after_unhide_cmt.score, after_unhide_cmt.today_writing_points, after_unhide_cmt.comment_count), (2, 1, 1));
    assert_eq!(post_comment_count(&mut a.operator, &a.base, &post_id).await, 1);

    let unhide_post = a
        .operator
        .post(&format!("/v1/ops/community/posts/{post_id}/hide"), &json!({ "hidden": false }).to_string())
        .await;
    assert_eq!(unhide_post.status(), 200);
    let after_unhide_post = my_level(&mut a.alice, &a.base).await;
    assert_eq!(
        (after_unhide_post.score, after_unhide_post.level, after_unhide_post.today_writing_points, after_unhide_post.post_count, after_unhide_post.comment_count),
        (4, Some(3), 3, 1, 1)
    );

    let del_cmt = a.alice.send(Method::DELETE, &format!("/v1/community/comments/{comment_id}"), "{}").await;
    assert_eq!(del_cmt.status(), 204);
    let after_del_cmt = my_level(&mut a.alice, &a.base).await;
    assert_eq!((after_del_cmt.score, after_del_cmt.today_writing_points, after_del_cmt.comment_count), (3, 2, 0));
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 0);

    let del_post = a.alice.send(Method::DELETE, &format!("/v1/community/posts/{post_id}"), "{}").await;
    assert_eq!(del_post.status(), 204);
    let after_del_post = my_level(&mut a.alice, &a.base).await;
    assert_eq!((after_del_post.score, after_del_post.level, after_del_post.today_writing_points, after_del_post.post_count), (1, Some(2), 0, 0));
}

#[tokio::test]
async fn hidden_comment_syncs_post_comment_count_without_double_decrement() {
    let mut a = level_arena().await;
    set_nickname(&mut a.alice, "작성자A").await;
    set_nickname(&mut a.bob, "작성자B").await;

    let post_res = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "댓글 수 동기화", "body": "본문" }).to_string())
        .await;
    assert_eq!(post_res.status(), 201);
    let post_id = post_res.json::<Value>().await.unwrap()["post"]["id"].as_str().unwrap().to_owned();

    let cmt1_res = a
        .alice
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "유지 댓글" }).to_string())
        .await;
    assert_eq!(cmt1_res.status(), 201);
    let cmt1_id = cmt1_res.json::<Value>().await.unwrap()["comment"]["id"].as_str().unwrap().to_owned();

    let cmt2_res = a
        .bob
        .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": "숨길 댓글" }).to_string())
        .await;
    assert_eq!(cmt2_res.status(), 201);
    let cmt2_id = cmt2_res.json::<Value>().await.unwrap()["comment"]["id"].as_str().unwrap().to_owned();

    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 2);

    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/comments/{cmt2_id}/hide"), &json!({ "hidden": true, "reason": "도배" }).to_string())
            .await
            .status(),
        200
    );
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 1);

    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/comments/{cmt2_id}/hide"), &json!({ "hidden": true, "reason": "사유 변경" }).to_string())
            .await
            .status(),
        200
    );
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 1);

    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/comments/{cmt2_id}/hide"), &json!({ "hidden": false }).to_string())
            .await
            .status(),
        200
    );
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 2);

    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/comments/{cmt2_id}/hide"), &json!({ "hidden": false }).to_string())
            .await
            .status(),
        200
    );
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 2);

    assert_eq!(
        a.operator
            .post(&format!("/v1/ops/community/comments/{cmt2_id}/hide"), &json!({ "hidden": true }).to_string())
            .await
            .status(),
        200
    );
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 1);

    assert_eq!(a.operator.send(Method::DELETE, &format!("/v1/community/comments/{cmt2_id}"), "{}").await.status(), 204);
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 1);

    assert_eq!(a.alice.send(Method::DELETE, &format!("/v1/community/comments/{cmt1_id}"), "{}").await.status(), 204);
    assert_eq!(post_comment_count(&mut a.alice, &a.base, &post_id).await, 0);
}

#[tokio::test]
async fn pre_attendance_backfill_posts_and_comments_count_without_attendance_rows() {
    let mut a = level_arena().await;
    let pool = pool_of(&a.harness).await;
    let alice_key = a.alice_account.to_base64url();
    let today = KstTime::from_unix(a.harness.now_ms() / 1_000).kst_date();

    for offset in 11..=20 {
        let past_day = today.add_days(-offset);
        let ts_ms = KstTime::from_kst_civil(past_day, TimeOfDay::hms(12, 0, 0).unwrap()).unix() * 1_000;
        let post_id = format!("post_backfill_{offset}");
        sqlx::query(
            "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ($1, 'analysis', 'analysis', '과거 글', '본문', $2, '과거작성자', 0, 0, 0, NULL, 0, NULL, 0, 2, 0, $3, $3)",
        )
        .bind(&post_id)
        .bind(&alice_key)
        .bind(ts_ms)
        .execute(&pool)
        .await
        .unwrap();
        for cmt_idx in 0..2 {
            sqlx::query(
                "INSERT INTO community_comments (id, post_id, body, author_account, author_name_snapshot, hidden, hidden_reason, created_at_ms) VALUES ($1, $2, '과거 댓글', $3, '과거작성자', 0, NULL, $4)",
            )
            .bind(format!("cmt_backfill_{offset}_{cmt_idx}"))
            .bind(&post_id)
            .bind(&alice_key)
            .bind(ts_ms + cmt_idx * 1_000)
            .execute(&pool)
            .await
            .unwrap();
        }
    }

    let notice_ts = KstTime::from_kst_civil(today.add_days(-25), TimeOfDay::hms(12, 0, 0).unwrap()).unix() * 1_000;
    sqlx::query(
        "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ('ntc_zero', 'notice', 'notice', '공지', '점수 없음', $1, '과거작성자', 0, 0, 0, NULL, 0, NULL, 0, 0, 0, $2, $2)",
    )
    .bind(&alice_key)
    .bind(notice_ts)
    .execute(&pool)
    .await
    .unwrap();

    let level = my_level(&mut a.alice, &a.base).await;
    assert_eq!(level.attendance_days, 1);
    assert_eq!(level.score, 31);
    assert_eq!(level.level, Some(10));
    assert_eq!(level.today_writing_points, 0);
    assert_eq!(level.post_count, 10);
    assert_eq!(level.comment_count, 20);
}

#[tokio::test]
async fn operator_and_withdrawn_users_have_null_level_everywhere() {
    let mut a = level_arena().await;
    let op_key = a.operator_account.to_base64url();

    let op_profile_default: CommunityProfileResponse = a
        .alice
        .get(&format!("{}/v1/community/profiles/{op_key}", a.base))
        .await
        .json()
        .await
        .unwrap();
    assert!(op_profile_default.is_operator);
    assert_eq!(op_profile_default.display_name, "리트레이딩 운영");
    assert_eq!(op_profile_default.level, None);
    assert_eq!(op_profile_default.attendance_days, None);
    assert_eq!(op_profile_default.post_count, None);
    assert_eq!(op_profile_default.comment_count, None);
    assert_eq!(op_profile_default.editor_pick_count, None);
    assert_eq!(op_profile_default.active_sanction, None);

    set_nickname(&mut a.operator, "별빛관리").await;
    set_nickname(&mut a.alice, "별빛회원").await;

    let op_level = my_level(&mut a.operator, &a.base).await;
    assert!(op_level.is_operator);
    assert_eq!(op_level.level, None);
    assert_eq!(op_level.score, 0);
    assert_eq!(op_level.next_level_score, None);
    assert_eq!(op_level.points_to_next_level, None);

    let op_post: Value = a
        .operator
        .post("/v1/community/posts", &json!({ "title": "운영 분석", "body": "운영자 글" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let op_post_id = op_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(op_post["post"]["authorIsOperator"], true);
    assert!(op_post["post"]["authorLevel"].is_null());

    let op_cmt: Value = a
        .operator
        .post(&format!("/v1/community/posts/{op_post_id}/comments"), &json!({ "body": "운영자 댓글" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(op_cmt["comment"]["authorIsOperator"], true);
    assert!(op_cmt["comment"]["authorLevel"].is_null());

    let op_chat: Value = a
        .operator
        .post("/v1/community/chat", &json!({ "body": "운영자 채팅" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(op_chat["message"]["authorIsOperator"], true);
    assert!(op_chat["message"]["authorLevel"].is_null());
    assert!(op_chat["message"]["authorAttendanceDays"].is_null());

    let mut leaving = a.harness.login("naver", "lvl-leaving").await;
    let leaving_account = session_of(&mut leaving, &a.harness.base).await.account;
    let leaving_key = leaving_account.to_base64url();
    let mut leaving = leaving.on(a.base.clone());
    set_nickname(&mut leaving, "탈퇴예정").await;

    let leaving_post: Value = leaving
        .post("/v1/community/posts", &json!({ "title": "탈퇴전 글", "body": "남는 글" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let leaving_post_id = leaving_post["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(leaving_post["post"]["authorLevel"], 3);

    let leaving_cmt: Value = leaving
        .post(&format!("/v1/community/posts/{op_post_id}/comments"), &json!({ "body": "탈퇴전 댓글" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(leaving_cmt["comment"]["authorLevel"], 3);

    let leaving_chat: Value = leaving
        .post("/v1/community/chat", &json!({ "body": "탈퇴전 채팅" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(leaving_chat["message"]["authorLevel"], 3);
    assert_eq!(leaving_chat["message"]["authorAttendanceDays"], 1);

    assert_eq!(leaving.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    let missing_profile = a.alice.get(&format!("{}/v1/community/profiles/{leaving_key}", a.base)).await;
    assert_eq!(missing_profile.status(), 404);

    let post_detail: Value = a.alice.get(&format!("{}/v1/community/posts/{leaving_post_id}", a.base)).await.json().await.unwrap();
    assert!(post_detail["post"]["authorAccount"].is_null());
    assert!(post_detail["post"]["authorLevel"].is_null());

    let op_detail: Value = a.alice.get(&format!("{}/v1/community/posts/{op_post_id}", a.base)).await.json().await.unwrap();
    let comments = op_detail["comments"].as_array().unwrap();
    assert_eq!(comments.len(), 2);
    assert!(comments[0]["authorLevel"].is_null());
    assert!(comments[1]["authorAccount"].is_null());
    assert!(comments[1]["authorLevel"].is_null());

    let chat_list: Value = a.alice.get(&format!("{}/v1/community/chat", a.base)).await.json().await.unwrap();
    let messages = chat_list["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    for msg in messages {
        assert!(msg["authorLevel"].is_null());
        assert!(msg["authorAttendanceDays"].is_null());
    }
}

#[tokio::test]
async fn profile_endpoint_counts_editor_picks_mutes_and_sanction_visibility() {
    let mut a = level_arena().await;
    set_nickname(&mut a.alice, "별빛프로필").await;
    set_nickname(&mut a.bob, "구경꾼").await;
    let alice_key = a.alice_account.to_base64url();

    let post1: Value = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "추천될 글", "body": "내용1" }).to_string())
        .await
        .json()
        .await
        .unwrap();
    let post1_id = post1["post"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a.alice.post("/v1/community/posts", &json!({ "title": "둘째 글", "body": "내용2" }).to_string()).await.status(),
        201
    );
    assert_eq!(
        a.alice
            .post(
                "/v1/community/posts",
                &json!({ "kind": "symbol_note", "body": "메모", "symbols": ["005930"] }).to_string(),
            )
            .await
            .status(),
        201
    );
    assert_eq!(
        a.alice.post(&format!("/v1/community/posts/{post1_id}/comments"), &json!({ "body": "댓글1" }).to_string()).await.status(),
        201
    );
    assert_eq!(
        a.alice.post(&format!("/v1/community/posts/{post1_id}/comments"), &json!({ "body": "댓글2" }).to_string()).await.status(),
        201
    );

    let pick_res = a.operator.post(&format!("/v1/ops/community/posts/{post1_id}/pick"), "{}").await;
    assert_eq!(pick_res.status(), 200);

    let sanc_res = a
        .operator
        .post(
            "/v1/ops/community/sanctions",
            &json!({ "accountId": alice_key, "duration": "7d", "reason": "도배" }).to_string(),
        )
        .await;
    assert_eq!(sanc_res.status(), 201);
    let sanction_id = sanc_res.json::<Value>().await.unwrap()["sanction"]["id"].as_str().unwrap().to_owned();

    let user_view_raw: Value = a.bob.get(&format!("{}/v1/community/profiles/{alice_key}", a.base)).await.json().await.unwrap();
    assert_eq!(user_view_raw["accountId"], alice_key);
    assert_eq!(user_view_raw["displayName"], "별빛프로필");
    assert_eq!(user_view_raw["isOperator"], false);
    assert_eq!(user_view_raw["level"], 3);
    assert_eq!(user_view_raw["attendanceDays"], 1);
    assert_eq!(user_view_raw["postCount"], 3);
    assert_eq!(user_view_raw["commentCount"], 2);
    assert_eq!(user_view_raw["editorPickCount"], 1);
    assert!(user_view_raw.get("activeSanction").is_none());

    let op_view_raw: Value = a
        .operator
        .get(&format!("{}/v1/community/profiles/{alice_key}", a.base))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(op_view_raw["level"], 3);
    assert_eq!(op_view_raw["activeSanction"]["id"], sanction_id);
    assert_eq!(op_view_raw["activeSanction"]["duration"], "7d");

    assert_eq!(a.bob.get(&format!("{}/v1/community/profiles/not-valid", a.base)).await.status(), 404);
    let ghost = AccountId::from_bytes([0xAB; 16]).to_base64url();
    assert_eq!(a.bob.get(&format!("{}/v1/community/profiles/{ghost}", a.base)).await.status(), 404);

    assert_eq!(a.bob.post("/v1/community/mutes", &json!({ "accountId": alice_key }).to_string()).await.status(), 204);
    let mutes: Value = a.bob.get(&format!("{}/v1/community/mutes", a.base)).await.json().await.unwrap();
    let mute_items = mutes["mutes"].as_array().unwrap();
    assert_eq!(mute_items.len(), 1);
    assert_eq!(mute_items[0]["accountId"], alice_key);
    assert_eq!(mute_items[0]["level"], 3);
}

#[tokio::test]
async fn batch_hydration_hydrates_twenty_distinct_authors_in_chat_and_comments() {
    let mut a = level_arena().await;
    let pool = pool_of(&a.harness).await;
    set_nickname(&mut a.alice, "게시글주인").await;

    let post_res = a
        .alice
        .post("/v1/community/posts", &json!({ "title": "다수 작성자", "body": "댓글 모음" }).to_string())
        .await;
    assert_eq!(post_res.status(), 201);
    let post_id = post_res.json::<Value>().await.unwrap()["post"]["id"].as_str().unwrap().to_owned();

    let today = KstTime::from_unix(a.harness.now_ms() / 1_000).kst_date();
    let mut expected: HashMap<String, (u8, u64)> = HashMap::new();

    for index in 0..20usize {
        let mut browser = a.harness.login("google", &format!("lvl-batch-{index:02}")).await;
        let account = session_of(&mut browser, &a.harness.base).await.account;
        let mut browser = browser.on(a.base.clone());
        set_nickname(&mut browser, &format!("작성자{index:02}")).await;

        let extra_days = (index as u64) * 5;
        for d in 1..=extra_days {
            let past_day = today.add_days(-(d as i64)).days_since_epoch();
            sqlx::query("INSERT INTO account_attendance_days (account_id, day) VALUES ($1, $2)")
                .bind(account.as_bytes().as_slice())
                .bind(past_day)
                .execute(&pool)
                .await
                .unwrap();
        }

        let cmt = browser
            .post(&format!("/v1/community/posts/{post_id}/comments"), &json!({ "body": format!("댓글 {index}") }).to_string())
            .await;
        assert_eq!(cmt.status(), 201);

        let chat = browser.post("/v1/community/chat", &json!({ "body": format!("채팅 {index}") }).to_string()).await;
        assert_eq!(chat.status(), 201);

        let attendance_days = 1 + extra_days;
        let score = attendance_days + 1;
        let level = level_for_score(score);
        expected.insert(account.to_base64url(), (level, attendance_days));
    }

    let detail: Value = a.bob.get(&format!("{}/v1/community/posts/{post_id}", a.base)).await.json().await.unwrap();
    let comments = detail["comments"].as_array().unwrap();
    assert_eq!(comments.len(), 20);
    for comment in comments {
        let key = comment["authorAccount"].as_str().unwrap();
        let (expected_level, _) = expected[key];
        assert_eq!(comment["authorLevel"], expected_level, "comment author {key}");
    }

    let chat_list: Value = a.bob.get(&format!("{}/v1/community/chat?limit=50", a.base)).await.json().await.unwrap();
    let messages = chat_list["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 20);
    for message in messages {
        let key = message["accountId"].as_str().unwrap();
        let (expected_level, expected_days) = expected[key];
        assert_eq!(message["authorLevel"], expected_level, "chat author {key}");
        assert_eq!(message["authorAttendanceDays"], expected_days, "chat attendance {key}");
    }
}
