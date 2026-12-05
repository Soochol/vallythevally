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
async fn profile_values_are_kept_per_account_and_google_carries_none() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("star@example.test");
    let mut naver = harness.login("naver", "someone").await;
    let mut google = harness.login("google", "someone").await;
    let google_view = session_of(&harness, &mut google).await;
    assert_eq!((google_view.nickname, google_view.email), (None, None));
    assert_eq!(session_of(&harness, &mut naver).await.email.as_deref(), Some("star@example.test"));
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
