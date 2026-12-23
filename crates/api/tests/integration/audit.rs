use crate::common;

use common::{Browser, Device, Harness};
use contract::audit::{AuditEvent, AuditHash, AuditPage, verify_chain};
use contract::session::LoginProvider;
use contract::ticket::Audience;

async fn page(browser: &mut Browser, query: &str) -> AuditPage {
    let url = format!("{}/v1/audit{query}", browser.base);
    let response = browser.get(&url).await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

#[tokio::test]
async fn a_user_reads_their_own_audit_chain_and_it_verifies() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut laptop = harness.login("google", "audited").await;
    assert_eq!(laptop.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    assert_eq!(laptop.post("/v1/device-key", &device.binding(harness.now_ms() + 1)).await.status(), 200);
    let forged = Device::new().ticket_request(Audience::Rt, harness.now_ms());
    assert_eq!(laptop.post("/v1/tickets", &forged).await.status(), 401);
    let mut phone = harness.login("google", "audited").await;
    assert_eq!(phone.post("/v1/session/logout", "{}").await.status(), 204);
    let mut stranger = harness.login("naver", "someone-else").await;

    let all = page(&mut laptop, "").await;
    assert!(!all.more);
    assert_eq!((all.head_seq, all.head_hash), (5, all.records.last().unwrap().hash));
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &all.records).unwrap(), all.records.last().unwrap().hash);
    let entries: Vec<_> = all.records.iter().map(|record| record.entry().unwrap()).collect();
    assert_eq!(
        entries.iter().map(|entry| entry.event.clone()).collect::<Vec<_>>(),
        vec![
            AuditEvent::Login { provider: LoginProvider::Google },
            AuditEvent::DeviceKeyBound,
            AuditEvent::TicketRefused { audience: Audience::Rt.into() },
            AuditEvent::Login { provider: LoginProvider::Google },
            AuditEvent::Logout,
        ]
    );
    let fingerprint = device.public_key().fingerprint();
    assert_eq!(entries.iter().map(|entry| entry.device_key).collect::<Vec<_>>(), vec![None, Some(fingerprint), Some(fingerprint), None, None]);
    assert!(entries.windows(2).all(|pair| pair[0].at_ms <= pair[1].at_ms));

    let first = page(&mut laptop, "?limit=2").await;
    assert!(first.more);
    let head = verify_chain(AuditHash::GENESIS, 0, &first.records).unwrap();
    let rest = page(&mut laptop, &format!("?after={}", first.cursor)).await;
    assert_eq!(verify_chain(head, first.cursor, &rest.records).unwrap(), all.records.last().unwrap().hash);

    let theirs = page(&mut stranger, "").await;
    assert_eq!(theirs.records.len(), 1);
    assert_eq!(theirs.records[0].entry().unwrap().event, AuditEvent::Login { provider: LoginProvider::Naver });
    verify_chain(AuditHash::GENESIS, 0, &theirs.records).unwrap();
}

#[tokio::test]
async fn logging_out_other_devices_keeps_this_session_and_other_accounts() {
    let harness = Harness::start().await;
    let session = format!("{}/v1/session", harness.base);
    let mut laptop = harness.login("google", "owner").await;
    let mut stolen = harness.login("google", "owner").await;
    let mut stranger = harness.login("naver", "someone-else").await;
    assert_eq!(stolen.get(&session).await.status(), 200);
    assert_eq!(laptop.post("/v1/session/logout-others", "{}").await.status(), 204);
    assert_eq!(stolen.get(&session).await.status(), 401);
    assert_eq!(laptop.get(&session).await.status(), 200);
    assert_eq!(stranger.get(&session).await.status(), 200);
    assert_eq!(stolen.post("/v1/session/logout-others", "{}").await.status(), 401);
    let all = page(&mut laptop, "").await;
    assert_eq!(all.records.last().unwrap().entry().unwrap().event, AuditEvent::OtherSessionsRevoked);
    verify_chain(AuditHash::GENESIS, 0, &all.records).unwrap();
}

#[tokio::test]
async fn only_one_of_two_devices_logging_each_other_out_wins() {
    let harness = Harness::start().await;
    let session = format!("{}/v1/session", harness.base);
    let mut one = harness.login("google", "race").await;
    let mut two = harness.login("google", "race").await;
    assert_eq!((one.get(&session).await.status(), two.get(&session).await.status()), (reqwest::StatusCode::OK, reqwest::StatusCode::OK));
    let (first, second) = tokio::join!(one.post("/v1/session/logout-others", "{}"), two.post("/v1/session/logout-others", "{}"));
    let mut answers = [first.status().as_u16(), second.status().as_u16()];
    let mut alive = [one.get(&session).await.status().as_u16(), two.get(&session).await.status().as_u16()];
    assert_eq!(answers.map(|status| status == 204), alive.map(|status| status == 200));
    answers.sort_unstable();
    alive.sort_unstable();
    assert_eq!((answers, alive), ([204, 401], [200, 401]));
}

#[tokio::test]
async fn a_thief_cannot_use_up_the_owners_logout_others() {
    let harness = Harness::start_with(common::Options { guard: Some(api::admission::GuardSettings::default()), ..common::Options::default() }).await;
    let mut thief = harness.login("google", "owner").await;
    for _ in 0..12 {
        assert_eq!(thief.post("/v1/session/logout-others", "{}").await.status(), 204);
    }
    let mut owner = harness.login("google", "owner").await;
    assert_eq!(owner.post("/v1/session/logout-others", "{}").await.status(), 204);
    assert_eq!(thief.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn the_audit_log_needs_a_session() {
    let harness = Harness::start().await;
    let mut anonymous = harness.browser();
    let url = format!("{}/v1/audit", harness.base);
    assert_eq!(anonymous.get(&url).await.status(), 401);
}

#[tokio::test]
async fn refused_ticket_signatures_are_recorded_once_per_window() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = harness.login("google", "flooded").await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let forger = Device::new();
    for offset in 0..50 {
        assert_eq!(browser.post("/v1/tickets", &forger.ticket_request(Audience::Rt, harness.now_ms() + offset)).await.status(), 401);
    }
    let refused = |page: &AuditPage| page.records.iter().filter(|record| matches!(record.entry().unwrap().event, AuditEvent::TicketRefused { .. })).count();
    assert_eq!(refused(&page(&mut browser, "").await), 1);
    harness.clock.advance_ms(contract::audit::TICKET_REFUSAL_AUDIT_WINDOW_MS);
    assert_eq!(browser.post("/v1/tickets", &forger.ticket_request(Audience::Rt, harness.now_ms())).await.status(), 401);
    let after_window = page(&mut browser, "").await;
    assert_eq!(refused(&after_window), 2);
    verify_chain(AuditHash::GENESIS, 0, &after_window.records).unwrap();
}
