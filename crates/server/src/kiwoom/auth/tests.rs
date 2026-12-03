use super::*;
use crate::clock::kst;
use domain::KstDate;

const KEY: &str = "FAKE-APPKEY-auth-3333";
const SECRET: &str = "FAKE-SECRET-auth-4444";
const TOKEN: &str = "FAKE-TOKEN-auth-5555";

fn d(day: u8) -> KstDate {
    KstDate::new(2026, 11, day).unwrap()
}

fn auth() -> KiwoomAuth {
    KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), None)
}

fn resp(token: &str, expires: &str) -> TokenResponse {
    TokenResponse { token: token.into(), expires_dt: expires.into() }
}

fn failure_8050() -> Failure {
    crate::kiwoom::error::judge(crate::kiwoom::api::ApiId::Au10001, 200, r#"{"return_code": 3, "return_msg": "[8050:지정단말기]"}"#).unwrap_err()
}

#[test]
fn debug_has_no_secrets() {
    let a = auth();
    a.record_issued(resp(TOKEN, "20261110090000"), kst(d(9), 9, 0, 0)).unwrap();
    let dbg = format!("{a:?}");
    for s in [KEY, SECRET, TOKEN] {
        assert!(!dbg.contains(s), "{dbg}");
    }
    let body = a.begin_issue(kst(d(9), 9, 0, 0)).unwrap();
    assert!(body.expose().contains(KEY));
    assert_eq!(format!("{body:?}"), "[가림]");
}

#[test]
fn issue_body_shape() {
    let v: serde_json::Value = serde_json::from_str(auth().begin_issue(kst(d(9), 9, 0, 0)).unwrap().expose()).unwrap();
    assert_eq!(v, serde_json::json!({"grant_type": "client_credentials", "appkey": KEY, "secretkey": SECRET}));
}

#[test]
fn expiry_margin_and_generations() {
    let a = auth();
    let now = kst(d(9), 9, 0, 0);
    assert!(a.needs_issue(now));
    let g1 = a.record_issued(resp(TOKEN, "20261110090000"), now).unwrap();
    assert_eq!(a.current(now).unwrap().1, g1);
    assert!(a.current(kst(d(10), 8, 50, 0)).is_some());
    assert!(a.current(kst(d(10), 8, 50, 1)).is_none(), "만료 10분 전부터는 다시 발급");
    let g2 = a.record_issued(resp("t2", "20261110090000"), now).unwrap();
    assert!(g2 > g1);
    assert!(a.record_issued(resp("", "20261110090000"), now).is_err());
    assert!(a.record_issued(resp("t", "bad"), now).is_err());
}

#[test]
fn invalidate_only_marks_the_seen_generation() {
    let a = auth();
    let t0 = kst(d(9), 9, 0, 0);
    let g1 = a.record_issued(resp(TOKEN, "20261110090000"), t0).unwrap();
    a.invalidate(g1).unwrap();
    assert!(a.current(t0).is_none());
    let g2 = a.record_issued(resp("t2", "20261110090000"), t0).unwrap();
    a.invalidate(g1).unwrap();
    assert_eq!(a.current(t0).unwrap().1, g2, "옛 세대의 무효는 새 토큰을 건드리지 않는다");
    let rejected = crate::kiwoom::error::judge(crate::kiwoom::api::ApiId::Ka10081, 200, r#"{"return_code": 3, "return_msg": "[8001:앱키]"}"#).unwrap_err();
    a.halt(rejected.clone(), t0);
    assert!(!a.needs_issue(t0) && a.current(t0).is_none());
    assert_eq!(a.invalidate(g2), Err(AuthError::Halted(Halt::Rejected(rejected))));
}

#[test]
fn issue_requests_are_ten_minutes_apart() {
    let a = auth();
    let t0 = kst(d(9), 9, 0, 0);
    assert_eq!(a.issue_blocked_until(t0), None);
    a.begin_issue(t0).unwrap();
    assert_eq!(a.issue_blocked_until(t0.plus_secs(599)), Some(t0.plus_secs(600)), "실패한 요청도 센다");
    assert_eq!(a.issue_blocked_until(t0.plus_secs(600)), None);
}

#[test]
fn a_restart_keeps_the_token_and_the_last_request_time() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    first.begin_issue(t0).unwrap();
    first.record_issued(resp(TOKEN, "20261110090000"), t0.plus_secs(1)).unwrap();
    drop(first);

    let again = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    let later = t0.plus_secs(300);
    assert_eq!(again.current(later).map(|(t, g)| (t.expose().clone(), g)), Some((TOKEN.to_owned(), TokenGen(1))));
    assert!(!again.needs_issue(later));
    assert_eq!(again.issue_blocked_until(later), Some(t0.plus_secs(600)));
    assert!(again.current(kst(d(10), 8, 50, 1)).is_none(), "파일의 만료 시각을 따른다");
    assert!(!again.due_daily_reissue(kst(d(9), 20, 4, 0)) && again.due_daily_reissue(kst(d(9), 20, 5, 0)), "발급 시각도 이어진다");
}

#[test]
fn daily_reissue_after_2005_only_for_older_tokens() {
    let a = auth();
    a.record_issued(resp(TOKEN, "20261110090000"), kst(d(9), 9, 0, 0)).unwrap();
    assert!(!a.due_daily_reissue(kst(d(9), 20, 4, 59)));
    assert!(a.due_daily_reissue(kst(d(9), 20, 5, 0)));
    a.record_issued(resp("t2", "20261110200500"), kst(d(9), 20, 5, 1)).unwrap();
    assert!(!a.due_daily_reissue(kst(d(9), 20, 15, 0)));
    assert!(a.due_daily_reissue(kst(d(10), 20, 5, 0)));
}

#[test]
fn a_keyless_auth_keeps_the_request_time_and_cannot_issue() {
    let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let t0 = kst(d(9), 9, 0, 0);
    file.save(&Saved { credential: Some(credential_id(KEY)), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
    let a = KiwoomAuth::keyless(Some(file));
    assert!(!a.has_credentials());
    assert_eq!(a.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
    assert_eq!(a.begin_issue(t0.plus_secs(60)).unwrap_err(), BeginIssueError::NoKey);
}

#[test]
fn replacing_the_key_drops_the_old_token_and_keeps_the_request_time() {
    let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    let t0 = kst(d(9), 9, 0, 0);
    a.begin_issue(t0).unwrap();
    a.record_issued(resp(TOKEN, "20991231000000"), t0).unwrap();
    assert!(a.current(t0).is_some());
    a.replace_credentials(Secret::new("FAKE-APPKEY-other".into()), Secret::new("other-secret".into()));
    assert!(a.current(t0).is_none(), "앱키가 바뀌면 이전 토큰은 쓰지 않는다");
    assert_eq!(a.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
    let body: serde_json::Value = serde_json::from_str(a.begin_issue(t0.plus_secs(700)).unwrap().expose()).unwrap();
    assert_eq!(body["appkey"], "FAKE-APPKEY-other");
    a.clear_credentials();
    assert!(!a.has_credentials() && a.current(t0).is_none());
    assert_eq!(a.issue_blocked_until(t0.plus_secs(710)), Some(t0.plus_secs(1300)));
}

#[test]
fn a_token_from_another_app_key_is_dropped_with_its_request_time_and_an_unknown_ones_time_is_kept() {
    let t0 = kst(d(9), 9, 0, 0);
    for (credential, kept) in [(Some(credential_id("FAKE-APPKEY-other")), false), (None, true)] {
        let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let token = SavedToken { value: TOKEN.into(), expires_dt: "20991231000000".into(), issued_at: t0.unix() };
        file.save(&Saved { credential: credential.clone(), token: Some(token), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
        let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        let later = t0.plus_secs(60);
        assert!(a.current(later).is_none(), "{credential:?}");
        assert_eq!(a.issue_blocked_until(later), kept.then(|| t0.plus_secs(600)), "{credential:?}");
    }
}

#[test]
fn records_follow_the_app_key_across_token_files() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    first.begin_issue(t0).unwrap();
    first.halt(failure_8050(), t0);
    drop(first);

    let other_file = TokenFile::new(path.with_file_name("token.other.json"), &lock);
    let moved = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(other_file));
    assert_eq!(moved.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)), "다른 토큰 파일로 옮겨도 발급 간격이 따라온다");
    assert!(moved.halted().is_some_and(|halt| halt.is_8050()), "8050 차단도 따라온다");

    let stranger = KiwoomAuth::new(Secret::new("FAKE-APPKEY-stranger".into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    assert_eq!(stranger.issue_blocked_until(t0.plus_secs(60)), None, "같은 파일을 받아도 다른 앱키는 남의 기록을 보지 않는다");
    assert!(stranger.halted().is_none());
}

#[test]
fn an_old_block_without_an_app_key_belongs_to_whoever_holds_the_file_and_a_named_one_does_not() {
    let t0 = kst(d(9), 9, 0, 0);
    let block = |credential: Option<String>| SavedAuthBlock { detail: CodeKey::Rest(8050), credential, at: t0.unix() };
    for (owner, blocked) in [(None, true), (Some(credential_id(KEY)), true), (Some(credential_id("FAKE-APPKEY-other")), false)] {
        let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        file.save(&Saved { auth_block: Some(block(owner.clone())), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
        let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        assert_eq!(a.halted().is_some(), blocked, "{owner:?}");
    }
}

#[test]
fn records_read_from_an_old_token_file_are_kept_for_the_app_key_after_the_file_is_overwritten() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let block = SavedAuthBlock { detail: CodeKey::Rest(8050), credential: Some(credential_id(KEY)), at: t0.unix() };
    file.save(&Saved { credential: Some(credential_id(KEY)), last_request_at: t0.unix(), auth_block: Some(block), ..Saved::default() }).unwrap();
    let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    assert!(first.halted().is_some_and(|halt| halt.is_8050()));
    first.clear_credentials();
    drop(first);

    let again = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    assert!(again.halted().is_some_and(|halt| halt.is_8050()), "옛 파일을 비워도 앱키의 8050 차단은 남는다");
    assert_eq!(again.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
}

#[tokio::test]
async fn async_auth_file_operations_persist_token_disconnect_and_halt() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    let expected_gen = auth.rebind_gen();
    let _body = auth.begin_issue_guarded_async(t0, expected_gen, || true).await.unwrap();
    let generation = auth.record_issued_async(resp("FAKE-ASYNC-TOKEN", "20261110090000"), t0).await.unwrap();
    assert_eq!(generation, TokenGen(1));
    auth.keep_disconnected_async().await;
    assert!(auth.kept_disconnected());
    let pending = auth.halt_in_memory(failure_8050(), t0).unwrap();
    auth.persist_auth_block_async(pending).await;
    drop(auth);

    let reopened = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path.clone(), &lock)));
    assert!(reopened.kept_disconnected());
    assert!(reopened.halted().is_some_and(|halt| halt.is_8050()));
    reopened.release_8050();
    reopened.clear_connect_records_async().await;
    drop(reopened);

    let after_clear = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    assert!(!after_clear.kept_disconnected());
    assert!(after_clear.halted().is_none());
    assert_eq!(after_clear.current(t0).map(|(token, _)| token.expose().clone()), Some("FAKE-ASYNC-TOKEN".to_owned()));
}

#[tokio::test]
async fn clear_connect_records_does_not_erase_8050_restored_or_halted_concurrently() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    auth.halt(failure_8050(), t0);
    let halted = auth.halted().unwrap();
    auth.release_8050();
    let epoch = auth.record_epoch();
    auth.restore_halt(halted);
    auth.clear_connect_records_if_unchanged_async(epoch, || true).await;
    assert!(auth.halted().is_some_and(|halt| halt.is_8050()));
    drop(auth);

    let reopened = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    assert!(reopened.halted().is_some_and(|halt| halt.is_8050()));
}

#[tokio::test]
async fn guarded_begin_issue_rejects_rebound_halted_cooldown_and_closed_access() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    let gen_before = auth.rebind_gen();
    let other_file = TokenFile::new(path.with_file_name("token.k2.json"), &lock);
    let k2 = KiwoomAuth::new(Secret::new("FAKE-APPKEY-k2".into()), Secret::new("FAKE-SECRET-k2".into()), Some(other_file.clone()));
    k2.begin_issue(t0).unwrap();
    k2.halt(failure_8050(), t0);
    drop(k2);

    auth.rebind(Some((Secret::new("FAKE-APPKEY-k2".into()), Secret::new("FAKE-SECRET-k2".into()), Some(other_file.clone()))));
    assert_eq!(auth.begin_issue_guarded_async(t0.plus_secs(60), gen_before, || true).await, Err(BeginIssueError::Aborted));

    let gen_k2 = auth.rebind_gen();
    assert_eq!(auth.begin_issue_guarded_async(t0.plus_secs(60), gen_k2, || false).await, Err(BeginIssueError::Aborted));
    assert!(matches!(auth.begin_issue_guarded_async(t0.plus_secs(60), gen_k2, || true).await, Err(BeginIssueError::Halted(halt)) if halt.is_8050()));

    auth.release_8050();
    assert_eq!(auth.begin_issue_guarded_async(t0.plus_secs(60), gen_k2, || true).await, Err(BeginIssueError::IssueInterval(t0.plus_secs(600))));
    assert_eq!(auth.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
}

#[tokio::test]
async fn pending_auth_block_persists_for_original_key_even_after_clear_or_rebind() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    let pending = auth.halt_in_memory(failure_8050(), t0).unwrap();
    let cleared = auth.take_clear_credentials();
    auth.finish_clear_credentials(cleared);
    auth.persist_auth_block_async(pending).await;
    drop(auth);

    let reopened = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
    assert!(reopened.halted().is_some_and(|halt| halt.is_8050()));
}

#[tokio::test]
async fn disconnect_by_user_persists_even_when_non_auth_blocked_or_8050_halt_races() {
    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    let t0 = kst(d(9), 9, 0, 0);
    let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
    let (epoch, previous) = auth.mark_disconnected_in_memory().unwrap();
    let non_8050 = crate::kiwoom::error::judge(
        crate::kiwoom::api::Endpoint::ISSUE,
        200,
        r#"{"return_code":3,"return_msg":"[8005]Token이 유효하지 않습니다"}"#,
    )
    .unwrap_err();
    let _ = auth.halt_in_memory(non_8050, t0);
    auth.persist_disconnected_async(epoch, previous).await;
    drop(auth);

    let reopened = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path.clone(), &lock)));
    assert!(reopened.kept_disconnected());

    let (_dir2, lock2, file2) = crate::kiwoom::token_file::testing::temp_token_file();
    let path2 = file2.path().to_owned();
    let auth2 = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file2));
    let (epoch2, previous2) = auth2.mark_disconnected_in_memory().unwrap();
    let pending = auth2.halt_in_memory(failure_8050(), t0).unwrap();
    auth2.persist_disconnected_async(epoch2, previous2).await;
    auth2.persist_auth_block_async(pending).await;
    drop(auth2);

    let reopened2 = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path2, &lock2)));
    assert!(reopened2.kept_disconnected());
    assert!(reopened2.halted().is_some_and(|halt| halt.is_8050()));
}

#[tokio::test]
async fn wait_until_usable_wakes_on_issue_rebind_replace_and_recheck() {
    let t0 = kst(d(9), 9, 0, 0);
    let clock = crate::clock::Clock::frozen(t0);
    let auth = auth();
    {
        let waiter = auth.wait_until_usable(&clock);
        tokio::pin!(waiter);
        assert!(futures::poll!(waiter.as_mut()).is_pending());
        auth.record_issued_async(resp(TOKEN, "20261110090000"), t0).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), waiter).await.unwrap();
    }
    tokio::time::timeout(std::time::Duration::from_secs(2), auth.wait_until_usable(&clock)).await.unwrap();

    let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
    let path = file.path().to_owned();
    file.save(&Saved {
        credential: Some(credential_id(KEY)),
        token: Some(SavedToken { value: "FAKE-SAVED".into(), expires_dt: "20261110090000".into(), issued_at: t0.unix() }),
        last_request_at: t0.unix(),
        ..Saved::default()
    })
    .unwrap();
    let auth_rebind = KiwoomAuth::new(Secret::new("FAKE-APPKEY-other".into()), Secret::new("other".into()), None);
    {
        let waiter = auth_rebind.wait_until_usable(&clock);
        tokio::pin!(waiter);
        assert!(futures::poll!(waiter.as_mut()).is_pending());
        auth_rebind.rebind(Some((Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)))));
        tokio::time::timeout(std::time::Duration::from_secs(2), waiter).await.unwrap();
    }

    let (_dir_rep, _lock_rep, file_rep) = crate::kiwoom::token_file::testing::temp_token_file();
    file_rep
        .save(&Saved {
            credential: Some(credential_id("FAKE-APPKEY-other")),
            token: Some(SavedToken { value: "FAKE-REPLACED".into(), expires_dt: "20261110090000".into(), issued_at: t0.unix() }),
            last_request_at: t0.unix(),
            ..Saved::default()
        })
        .unwrap();
    let auth_replace = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file_rep));
    {
        let waiter = auth_replace.wait_until_usable(&clock);
        tokio::pin!(waiter);
        assert!(futures::poll!(waiter.as_mut()).is_pending());
        auth_replace.replace_credentials(Secret::new("FAKE-APPKEY-other".into()), Secret::new("other".into()));
        tokio::time::timeout(std::time::Duration::from_secs(2), waiter).await.unwrap();
    }

    let (_dir_rec, lock_rec, file_rec) = crate::kiwoom::token_file::testing::temp_token_file();
    let path_rec = file_rec.path().to_owned();
    let unreadable = TokenFile::new(path_rec.clone(), &lock_rec);
    unreadable
        .save(&Saved {
            credential: Some(credential_id(KEY)),
            token: Some(SavedToken { value: "FAKE-RECHECK".into(), expires_dt: "20261110090000".into(), issued_at: t0.unix() }),
            last_request_at: t0.unix(),
            ..Saved::default()
        })
        .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path_rec, std::fs::Permissions::from_mode(0o644)).unwrap();
        let auth_recheck = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(unreadable));
        let waiter = auth_recheck.wait_until_usable(&clock);
        tokio::pin!(waiter);
        assert!(futures::poll!(waiter.as_mut()).is_pending());
        std::fs::set_permissions(&path_rec, std::fs::Permissions::from_mode(0o600)).unwrap();
        auth_recheck.recheck_token_file().unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), waiter).await.unwrap();
    }
}
