mod common;

use account_server::fake_idp::Fault;
use api::store::{AccountProfile, EMAIL_MAX_CHARS, EMAIL_MIN_CHARS, FieldUpdate, NICKNAME_MAX_CHARS, NICKNAME_MIN_CHARS, ProfileUpdate};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::{Browser, GOOGLE_SECRET, Harness, location};
use contract::session::SessionView;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

async fn session_of(harness: &Harness, browser: &mut Browser) -> SessionView {
    browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap()
}

async fn google_id_token_claims(harness: &Harness, scope: &str) -> Value {
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let verifier = "direct-scope-test-verifier-0123456789";
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let redirect_uri = "http://callback.test/google";
    let mut authorize = Url::parse(&harness.idp.url("/google/authorize")).unwrap();
    authorize
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", "google-client")
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", scope)
        .append_pair("state", "scope-state")
        .append_pair("nonce", "scope-nonce")
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    let redirect = client.get(authorize.as_str()).send().await.unwrap();
    let callback = location(&redirect);
    let code = callback.query_pairs().find_map(|(key, value)| (key == "code").then(|| value.into_owned())).unwrap();
    let token: Value = client
        .post(harness.idp.url("/google/token"))
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("client_id", "google-client"),
            ("client_secret", GOOGLE_SECRET),
            ("redirect_uri", redirect_uri),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let payload = token["id_token"].as_str().unwrap().split('.').nth(1).unwrap();
    let bytes = URL_SAFE_NO_PAD.decode(payload).unwrap();
    serde_json::from_slice(&bytes).unwrap()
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

    harness.idp.set_nickname("줄\n바꿈");
    harness.idp.set_given_name("");
    harness.idp.set_email("a\u{0}@example.test");
    let mut kept = harness.login("google", "google-cleaner").await;
    let kept_view = session_of(&harness, &mut kept).await;
    assert_eq!(kept_view.nickname.map(|name| name.chars().count()), Some(NICKNAME_MAX_CHARS));
    assert_eq!(kept_view.email, None);

    harness.idp.set_nickname("");
    harness.idp.set_given_name("");
    harness.idp.set_email("");
    let mut cleared_again = harness.login("google", "google-cleaner").await;
    let cleared_again_view = session_of(&harness, &mut cleared_again).await;
    assert_eq!((cleared_again_view.nickname, cleared_again_view.email), (None, None));
}

#[tokio::test]
async fn a_google_login_falls_back_from_unusable_name_to_given_name_and_keeps_stored_nickname_when_both_fail() {
    let harness = Harness::start().await;
    harness.idp.set_email_verified(Some(true));

    harness.idp.set_nickname("줄\n바꿈");
    harness.idp.set_given_name("");
    harness.idp.set_email("fresh@example.test");
    let mut fresh = harness.login("google", "f1-fresh").await;
    let fresh_view = session_of(&harness, &mut fresh).await;
    assert_eq!((fresh_view.nickname, fresh_view.email.as_deref()), (None, Some("fresh@example.test")));

    harness.idp.set_nickname("줄\n바꿈");
    harness.idp.set_given_name("하늘");
    harness.idp.set_email("sky@example.test");
    let mut newline = harness.login("google", "f1-owner").await;
    let newline_view = session_of(&harness, &mut newline).await;
    assert_eq!((newline_view.nickname.as_deref(), newline_view.email.as_deref()), (Some("하늘"), Some("sky@example.test")));

    harness.idp.set_nickname("널\u{0}문자");
    harness.idp.set_given_name("바다");
    let mut nul = harness.login("google", "f1-owner").await;
    let nul_view = session_of(&harness, &mut nul).await;
    assert_eq!(nul_view.nickname.as_deref(), Some("바다"));

    let overlong = "가".repeat(NICKNAME_MAX_CHARS + 1);
    harness.idp.set_nickname(&overlong);
    harness.idp.set_given_name("구름");
    let mut long = harness.login("google", "f1-owner").await;
    let long_view = session_of(&harness, &mut long).await;
    assert_eq!(long_view.nickname.as_deref(), Some("구름"));

    harness.idp.set_nickname("줄\n바꿈");
    harness.idp.set_given_name("");
    let mut invalid_only = harness.login("google", "f1-owner").await;
    assert_eq!(session_of(&harness, &mut invalid_only).await.nickname.as_deref(), Some("구름"));

    harness.idp.set_nickname(&overlong);
    harness.idp.set_given_name("줄\n바꿈");
    let mut both_invalid = harness.login("google", "f1-owner").await;
    assert_eq!(session_of(&harness, &mut both_invalid).await.nickname.as_deref(), Some("구름"));

    harness.idp.set_nickname("   ");
    harness.idp.set_given_name(" \t ");
    let mut both_blank = harness.login("google", "f1-owner").await;
    assert_eq!(session_of(&harness, &mut both_blank).await.nickname.as_deref(), Some("구름"));

    harness.idp.set_nickname("");
    harness.idp.set_given_name("");
    let mut absent = harness.login("google", "f1-owner").await;
    assert_eq!(session_of(&harness, &mut absent).await.nickname, None);
}

#[tokio::test]
async fn a_google_login_tolerates_malformed_profile_claims_and_string_email_verified_while_rejecting_bad_required_claims() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email("str@example.test");
    harness.idp.set_google_claim("email_verified", json!("true"));
    let mut verified_str = harness.login("google", "f2-owner").await;
    let verified_view = session_of(&harness, &mut verified_str).await;
    assert_eq!((verified_view.nickname.as_deref(), verified_view.email.as_deref()), (Some("별빛"), Some("str@example.test")));

    for unverified in [json!("false"), json!(1), json!("yes")] {
        harness.idp.clear_google_claims();
        harness.idp.set_email("verified@example.test");
        harness.idp.set_email_verified(Some(true));
        let mut restored = harness.login("google", "f2-owner").await;
        assert_eq!(session_of(&harness, &mut restored).await.email.as_deref(), Some("verified@example.test"));

        harness.idp.set_google_claim("email_verified", unverified);
        let mut cleared = harness.login("google", "f2-owner").await;
        let cleared_view = session_of(&harness, &mut cleared).await;
        assert_eq!((cleared_view.nickname.as_deref(), cleared_view.email), (Some("별빛"), None));
    }

    harness.idp.clear_google_claims();
    harness.idp.set_given_name("하늘");
    harness.idp.set_email("good@example.test");
    harness.idp.set_email_verified(Some(true));
    harness.idp.set_google_claim("name", json!(123));
    let mut non_string_name = harness.login("google", "f2-owner").await;
    let non_string_name_view = session_of(&harness, &mut non_string_name).await;
    assert_eq!((non_string_name_view.nickname.as_deref(), non_string_name_view.email.as_deref()), (Some("하늘"), Some("good@example.test")));

    harness.idp.set_google_claim("given_name", json!(["nope"]));
    let mut non_string_both = harness.login("google", "f2-owner").await;
    let non_string_both_view = session_of(&harness, &mut non_string_both).await;
    assert_eq!((non_string_both_view.nickname.as_deref(), non_string_both_view.email.as_deref()), (Some("하늘"), Some("good@example.test")));

    harness.idp.clear_google_claims();
    harness.idp.set_nickname("달빛");
    harness.idp.set_given_name("");
    harness.idp.set_email_verified(Some(true));
    harness.idp.set_google_claim("email", json!(999));
    let mut non_string_email = harness.login("google", "f2-owner").await;
    let non_string_email_view = session_of(&harness, &mut non_string_email).await;
    assert_eq!((non_string_email_view.nickname.as_deref(), non_string_email_view.email), (Some("달빛"), None));

    harness.idp.clear_google_claims();
    harness.idp.set_email("ok@example.test");
    for fault in [Fault::WrongIssuer, Fault::WrongAudience, Fault::WrongNonce, Fault::ExpiredIdToken] {
        harness.idp.set_fault(fault);
        let mut browser = harness.browser();
        let landing = harness.login_into(&mut browser, "google", "f2-owner").await;
        assert_eq!(Url::parse(&landing).unwrap().query(), Some("login=error&reason=idp_failed"), "{fault:?}");
    }
    harness.idp.set_fault(Fault::None);
}

#[tokio::test]
async fn a_google_login_enforces_email_length_bounds_while_keeping_nickname() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("별빛");
    harness.idp.set_email_verified(Some(true));

    for too_short in ["a", "a@", " a@ "] {
        harness.idp.set_email(too_short);
        let mut browser = harness.login("google", "f3-owner").await;
        let view = session_of(&harness, &mut browser).await;
        assert_eq!((view.nickname.as_deref(), view.email), (Some("별빛"), None), "{too_short:?}");
    }

    harness.idp.set_email("a@b");
    let mut min_valid = harness.login("google", "f3-owner").await;
    let min_view = session_of(&harness, &mut min_valid).await;
    assert_eq!((min_view.nickname.as_deref(), min_view.email.as_deref()), (Some("별빛"), Some("a@b")));

    let max_email = "a".repeat(EMAIL_MAX_CHARS);
    harness.idp.set_email(&max_email);
    let mut max_valid = harness.login("google", "f3-owner").await;
    let max_view = session_of(&harness, &mut max_valid).await;
    assert_eq!((max_view.nickname.as_deref(), max_view.email.as_deref()), (Some("별빛"), Some(max_email.as_str())));

    let overlong_email = "a".repeat(EMAIL_MAX_CHARS + 1);
    harness.idp.set_email(&overlong_email);
    let mut overlong = harness.login("google", "f3-owner").await;
    let overlong_view = session_of(&harness, &mut overlong).await;
    assert_eq!((overlong_view.nickname.as_deref(), overlong_view.email), (Some("별빛"), None));
}

#[tokio::test]
async fn fake_idp_google_token_emits_profile_and_email_claims_only_for_granted_scopes() {
    let harness = Harness::start().await;
    harness.idp.set_subject("scope-subject");
    harness.idp.set_nickname("별빛");
    harness.idp.set_given_name("하늘");
    harness.idp.set_picture("https://example.test/avatar.png");
    harness.idp.set_email("star@example.test");
    harness.idp.set_email_verified(Some(true));

    let openid = google_id_token_claims(&harness, "openid").await;
    assert_eq!(openid["sub"], "scope-subject");
    assert!(openid.get("name").is_none());
    assert!(openid.get("given_name").is_none());
    assert!(openid.get("picture").is_none());
    assert!(openid.get("email").is_none());
    assert!(openid.get("email_verified").is_none());

    let profile = google_id_token_claims(&harness, "openid profile").await;
    assert_eq!(profile["name"], "별빛");
    assert_eq!(profile["given_name"], "하늘");
    assert_eq!(profile["picture"], "https://example.test/avatar.png");
    assert!(profile.get("email").is_none());
    assert!(profile.get("email_verified").is_none());

    let email = google_id_token_claims(&harness, "openid email").await;
    assert!(email.get("name").is_none());
    assert!(email.get("given_name").is_none());
    assert!(email.get("picture").is_none());
    assert_eq!(email["email"], "star@example.test");
    assert_eq!(email["email_verified"], true);

    let both = google_id_token_claims(&harness, "openid profile email").await;
    assert_eq!(both["name"], "별빛");
    assert_eq!(both["given_name"], "하늘");
    assert_eq!(both["picture"], "https://example.test/avatar.png");
    assert_eq!(both["email"], "star@example.test");
    assert_eq!(both["email_verified"], true);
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
    assert_eq!(NICKNAME_MIN_CHARS, 1);
    assert_eq!(EMAIL_MIN_CHARS, 3);
    let profile = AccountProfile::new(Some("  별빛  ".into()), Some(" star@example.test ".into()));
    assert_eq!((profile.nickname.as_deref(), profile.email.as_deref()), (Some("별빛"), Some("star@example.test")));
    assert_eq!(AccountProfile::new(Some("   ".into()), Some(String::new())), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("줄\n바꿈".into()), Some("a\u{0}@example.test".into())), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("가".repeat(NICKNAME_MAX_CHARS + 1)), Some("a".repeat(EMAIL_MAX_CHARS + 1))), AccountProfile::default());
    assert_eq!(AccountProfile::new(Some("가".repeat(NICKNAME_MAX_CHARS)), None).nickname.map(|name| name.chars().count()), Some(NICKNAME_MAX_CHARS));
    assert_eq!(AccountProfile::new(Some("가".into()), Some("a".into())), AccountProfile { nickname: Some("가".into()), email: None });
    assert_eq!(AccountProfile::new(None, Some("a@".into())), AccountProfile::default());
    assert_eq!(AccountProfile::new(None, Some(" a@ ".into())), AccountProfile::default());
    assert_eq!(AccountProfile::new(None, Some("a@b".into())).email.as_deref(), Some("a@b"));
    let max_email = "a".repeat(EMAIL_MAX_CHARS);
    assert_eq!(AccountProfile::new(None, Some(max_email.clone())).email.as_deref(), Some(max_email.as_str()));
}

#[test]
fn the_debug_form_of_a_profile_hides_its_values() {
    let profile = AccountProfile::new(Some("별빛".into()), Some("star@example.test".into()));
    let text = format!("{profile:?}");
    assert!(!text.contains("star@example.test") && !text.contains("별빛"), "{text}");

    let update = ProfileUpdate { nickname: FieldUpdate::Set("별빛".into()), email: FieldUpdate::Set("star@example.test".into()) };
    let update_text = format!("{update:?}");
    assert!(!update_text.contains("star@example.test") && !update_text.contains("별빛"), "{update_text}");
    assert_eq!(format!("{:?}", FieldUpdate::Clear), "Clear");
    assert_eq!(format!("{:?}", FieldUpdate::Keep), "Keep");
    assert_eq!(format!("{:?}", FieldUpdate::Set("별빛".into())), "Set(***)");
}
