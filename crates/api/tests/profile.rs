mod common;

use api::store::{AccountProfile, EMAIL_MAX_CHARS, NICKNAME_MAX_CHARS};
use common::{Browser, Harness};
use contract::session::SessionView;

async fn session_of(harness: &Harness, browser: &mut Browser) -> SessionView {
    browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap()
}

#[tokio::test]
async fn a_naver_login_stores_the_nickname_and_email_and_every_login_refreshes_them() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    let mut first = harness.login("naver", "profile-owner").await;
    let created = session_of(&harness, &mut first).await;
    assert_eq!((created.nickname.as_deref(), created.email.as_deref()), (Some("별빛"), Some("star@example.test")));

    harness.idp.set_nickname("달빛");
    harness.idp.set_email("moon@example.test");
    let mut second = harness.login("naver", "profile-owner").await;
    let refreshed = session_of(&harness, &mut second).await;
    assert_eq!(refreshed.account, created.account);
    assert_eq!((refreshed.nickname.as_deref(), refreshed.email.as_deref()), (Some("달빛"), Some("moon@example.test")));
    assert_eq!(session_of(&harness, &mut first).await.nickname.as_deref(), Some("달빛"));
}

#[tokio::test]
async fn a_naver_login_without_consent_still_works_and_clears_what_was_stored() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    harness.login("naver", "withdrawer").await;

    harness.idp.set_nickname("");
    harness.idp.set_email("");
    let mut browser = harness.login("naver", "withdrawer").await;
    let view = session_of(&harness, &mut browser).await;
    assert_eq!((view.nickname, view.email), (None, None));
}

#[tokio::test]
async fn profile_values_are_kept_per_account_without_email_linking() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("네이버별");
    harness.idp.set_email("shared@example.test");
    let mut naver = harness.login("naver", "someone").await;

    harness.idp.set_nickname("구글별");
    harness.idp.set_email("shared@example.test");
    let mut google = harness.login("google", "someone").await;

    harness.idp.set_nickname("다른구글");
    harness.idp.set_email("shared@example.test");
    let mut other_google = harness.login("google", "other-subject").await;

    let naver_view = session_of(&harness, &mut naver).await;
    let google_view = session_of(&harness, &mut google).await;
    let other_google_view = session_of(&harness, &mut other_google).await;
    assert_ne!(naver_view.account, google_view.account);
    assert_ne!(naver_view.account, other_google_view.account);
    assert_ne!(google_view.account, other_google_view.account);
    assert_eq!((naver_view.nickname.as_deref(), naver_view.email.as_deref()), (Some("네이버별"), Some("shared@example.test")));
    assert_eq!((google_view.nickname.as_deref(), google_view.email.as_deref()), (Some("구글별"), Some("shared@example.test")));
    assert_eq!((other_google_view.nickname.as_deref(), other_google_view.email.as_deref()), (Some("다른구글"), Some("shared@example.test")));

    harness.idp.set_nickname("바뀐구글");
    harness.idp.set_email("changed@example.test");
    harness.login("google", "someone").await;
    let naver_after = session_of(&harness, &mut naver).await;
    let google_after = session_of(&harness, &mut google).await;
    assert_eq!((naver_after.nickname.as_deref(), naver_after.email.as_deref()), (Some("네이버별"), Some("shared@example.test")));
    assert_eq!((google_after.nickname.as_deref(), google_after.email.as_deref()), (Some("바뀐구글"), Some("changed@example.test")));
}

#[tokio::test]
async fn a_google_login_requests_profile_email_scope_stores_profile_ignores_picture_and_refreshes() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    harness.idp.set_email_verified(Some(true));
    harness.idp.set_picture("https://example.test/avatar.png");
    let mut first = harness.login("google", "google-owner").await;

    let requests = harness.idp.authorize_requests("google");
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].get("scope").map(String::as_str), Some("openid profile email"));

    let raw_session = first.get(&format!("{}/v1/session", harness.base)).await.text().await.unwrap();
    assert!(!raw_session.contains("picture") && !raw_session.contains("avatar.png"), "{raw_session}");
    let created: SessionView = serde_json::from_str(&raw_session).unwrap();
    assert_eq!((created.nickname.as_deref(), created.email.as_deref()), (Some("별빛"), Some("star@example.test")));

    harness.idp.set_nickname("달빛");
    harness.idp.set_email("moon@example.test");
    harness.idp.set_picture("https://example.test/moon.png");
    let mut second = harness.login("google", "google-owner").await;
    let refreshed = session_of(&harness, &mut second).await;
    assert_eq!(refreshed.account, created.account);
    assert_eq!((refreshed.nickname.as_deref(), refreshed.email.as_deref()), (Some("달빛"), Some("moon@example.test")));
    let first_after = session_of(&harness, &mut first).await;
    assert_eq!((first_after.nickname.as_deref(), first_after.email.as_deref()), (Some("달빛"), Some("moon@example.test")));
}

#[tokio::test]
async fn a_google_login_falls_back_to_given_name_when_name_is_absent_or_blank() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("");
    harness.idp.set_given_name("하늘");
    harness.idp.set_email("sky@example.test");
    let mut browser = harness.login("google", "fallback-owner").await;
    let absent = session_of(&harness, &mut browser).await;
    assert_eq!((absent.nickname.as_deref(), absent.email.as_deref()), (Some("하늘"), Some("sky@example.test")));

    harness.idp.set_nickname("   ");
    harness.idp.set_given_name("  바다  ");
    harness.idp.set_email("sea@example.test");
    let mut again = harness.login("google", "fallback-owner").await;
    let blank = session_of(&harness, &mut again).await;
    assert_eq!(blank.account, absent.account);
    assert_eq!((blank.nickname.as_deref(), blank.email.as_deref()), (Some("바다"), Some("sea@example.test")));

    harness.idp.set_nickname("전체이름");
    harness.idp.set_given_name("이름");
    let mut named = harness.login("google", "fallback-owner").await;
    let preferred = session_of(&harness, &mut named).await;
    assert_eq!(preferred.nickname.as_deref(), Some("전체이름"));
}

#[tokio::test]
async fn a_google_login_requires_verified_email_while_keeping_nickname() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("처음");
    harness.idp.set_email("verified@example.test");
    harness.idp.set_email_verified(Some(true));
    let mut verified = harness.login("google", "verify-owner").await;
    let initial = session_of(&harness, &mut verified).await;
    assert_eq!((initial.nickname.as_deref(), initial.email.as_deref()), (Some("처음"), Some("verified@example.test")));

    harness.idp.set_nickname("별빛");
    harness.idp.set_email("unverified@example.test");
    harness.idp.set_email_verified(Some(false));
    let mut unverified = harness.login("google", "verify-owner").await;
    let false_view = session_of(&harness, &mut unverified).await;
    assert_eq!(false_view.account, initial.account);
    assert_eq!((false_view.nickname.as_deref(), false_view.email), (Some("별빛"), None));

    harness.idp.set_nickname("달빛");
    harness.idp.set_email("missing-flag@example.test");
    harness.idp.set_email_verified(None);
    let mut missing = harness.login("google", "verify-owner").await;
    let missing_view = session_of(&harness, &mut missing).await;
    assert_eq!(missing_view.account, initial.account);
    assert_eq!((missing_view.nickname.as_deref(), missing_view.email), (Some("달빛"), None));
}

#[tokio::test]
async fn a_google_login_clears_missing_claims_and_applies_profile_cleaning_rules() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    harness.idp.set_email_verified(Some(true));
    harness.login("google", "google-cleaner").await;

    harness.idp.set_nickname("");
    harness.idp.set_given_name("");
    harness.idp.set_email("");
    let mut cleared = harness.login("google", "google-cleaner").await;
    let cleared_view = session_of(&harness, &mut cleared).await;
    assert_eq!((cleared_view.nickname, cleared_view.email), (None, None));

    harness.idp.set_nickname("   ");
    harness.idp.set_given_name(" \t ");
    harness.idp.set_email("   ");
    let mut whitespace = harness.login("google", "google-cleaner").await;
    let whitespace_view = session_of(&harness, &mut whitespace).await;
    assert_eq!((whitespace_view.nickname, whitespace_view.email), (None, None));

    harness.idp.set_nickname("줄\n바꿈");
    harness.idp.set_given_name("");
    harness.idp.set_email("a\u{0}@example.test");
    let mut control = harness.login("google", "google-cleaner").await;
    let control_view = session_of(&harness, &mut control).await;
    assert_eq!((control_view.nickname, control_view.email), (None, None));

    let overlong_name = "가".repeat(NICKNAME_MAX_CHARS + 1);
    let overlong_email = "a".repeat(EMAIL_MAX_CHARS + 1);
    harness.idp.set_nickname(&overlong_name);
    harness.idp.set_email(&overlong_email);
    let mut overlong = harness.login("google", "google-cleaner").await;
    let overlong_view = session_of(&harness, &mut overlong).await;
    assert_eq!((overlong_view.nickname, overlong_view.email), (None, None));

    let boundary_name = format!("  {}  ", "가".repeat(NICKNAME_MAX_CHARS));
    harness.idp.set_nickname(&boundary_name);
    harness.idp.set_email(" star@example.test ");
    let mut valid = harness.login("google", "google-cleaner").await;
    let valid_view = session_of(&harness, &mut valid).await;
    assert_eq!(valid_view.nickname.map(|name| name.chars().count()), Some(NICKNAME_MAX_CHARS));
    assert_eq!(valid_view.email.as_deref(), Some("star@example.test"));
}

#[tokio::test]
async fn the_profile_goes_away_with_the_account() {
    let harness = Harness::start().await;
    harness.idp.set_email("gone@example.test");
    let mut browser = harness.login("naver", "leaver").await;
    let account = session_of(&harness, &mut browser).await.account;
    harness.store.delete_account(account).await.unwrap();
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    harness.idp.set_email("");
    let mut again = harness.login("naver", "leaver").await;
    assert_ne!(session_of(&harness, &mut again).await.account, account);
}

#[test]
fn profile_fields_are_trimmed_and_unusable_values_are_dropped() {
    let profile = AccountProfile::new(Some("  별빛  ".into()), Some(" star@example.test ".into()));
    assert_eq!((profile.nickname.as_deref(), profile.email.as_deref()), (Some("별빛"), Some("star@example.test")));
    assert_eq!(AccountProfile::new(Some("   ".into()), Some(String::new())), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("줄\n바꿈".into()), Some("a\u{0}@example.test".into())), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("가".repeat(NICKNAME_MAX_CHARS + 1)), Some("a".repeat(EMAIL_MAX_CHARS + 1))), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("가".repeat(NICKNAME_MAX_CHARS)), None).nickname.map(|name| name.chars().count()), Some(NICKNAME_MAX_CHARS));
}

#[test]
fn the_debug_form_of_a_profile_hides_its_values() {
    let profile = AccountProfile::new(Some("별빛".into()), Some("star@example.test".into()));
    let text = format!("{profile:?}");
    assert!(!text.contains("star@example.test") && !text.contains("별빛"), "{text}");
}
