mod common;

use api::store::{IdentityEntry, SignupGate, SignupSettings, TERMS_VERSION_MAX_CHARS, TermsAcceptance, TermsVersion};
use common::TestStore;
use contract::session::LoginProvider;

async fn walk_signup_and_terms(store: TestStore) {
    assert_eq!(store.signup_settings().await.unwrap(), SignupSettings { gate: SignupGate::Open, max_accounts: None });
    for settings in [SignupSettings { gate: SignupGate::Paused, max_accounts: Some(0) }, SignupSettings { gate: SignupGate::Open, max_accounts: Some(500) }, SignupSettings { gate: SignupGate::Open, max_accounts: None }] {
        store.set_signup_settings(settings, 5).await.unwrap();
        assert_eq!(store.signup_settings().await.unwrap(), settings);
    }

    assert_eq!(store.account_count().await.unwrap(), 0);
    let version = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(first) = store.enter_identity(LoginProvider::Google, "first", 100, 10, &version).await.unwrap() else { panic!("새 계정이어야 한다") };
    let IdentityEntry::Created(second) = store.enter_identity(LoginProvider::Google, "second", 200, 10, &version).await.unwrap() else { panic!("새 계정이어야 한다") };
    assert_eq!(store.account_count().await.unwrap(), 2);
    assert_eq!(store.account_created_at(first).await.unwrap(), Some(100));

    let later = TermsVersion::parse("2027-01-01").unwrap();
    assert_eq!(store.enter_identity(LoginProvider::Google, "first", 400, 10, &later).await.unwrap(), IdentityEntry::Existing(first));
    assert_eq!(store.terms_acceptance(first).await.unwrap(), Some(TermsAcceptance { version: version.clone(), accepted_at: 100 }));
    assert_eq!(store.terms_acceptance(second).await.unwrap(), Some(TermsAcceptance { version: version.clone(), accepted_at: 200 }));

    store.delete_account(first).await.unwrap();
    assert_eq!(store.account_count().await.unwrap(), 1);
    assert_eq!(store.account_created_at(first).await.unwrap(), None);
    assert_eq!(store.terms_acceptance(first).await.unwrap(), None);
}

#[tokio::test]
async fn signup_settings_and_terms_acceptance_round_trip_in_the_default_store() {
    walk_signup_and_terms(common::fresh_store().await).await;
}

#[tokio::test]
async fn signup_settings_and_terms_acceptance_round_trip_in_the_memory_store() {
    walk_signup_and_terms(common::memory_store()).await;
}

#[test]
fn a_terms_version_is_short_printable_text() {
    assert!(TermsVersion::parse(&"가".repeat(TERMS_VERSION_MAX_CHARS)).is_some());
    for bad in [String::new(), "a".repeat(TERMS_VERSION_MAX_CHARS + 1), "v1\n".to_owned()] {
        assert!(TermsVersion::parse(&bad).is_none(), "{bad:?}");
    }
}
