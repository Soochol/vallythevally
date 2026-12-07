mod common;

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
    let forged = Device::new().ticket_request(Audience::Gw, harness.now_ms());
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
            AuditEvent::TicketRefused { audience: Audience::Gw },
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
async fn the_audit_log_needs_a_session() {
    let harness = Harness::start().await;
    let mut anonymous = harness.browser();
    let url = format!("{}/v1/audit", harness.base);
    assert_eq!(anonymous.get(&url).await.status(), 401);
}

#[tokio::test]
async fn postgres_refuses_to_rewrite_or_remove_audit_rows_while_the_account_exists() {
    let harness = Harness::start().await;
    let Some(url) = harness.database.postgres_url() else { return };
    let mut browser = harness.login("google", "immutable").await;
    let pool = sqlx::PgPool::connect(url).await.unwrap();
    let update = sqlx::query("UPDATE audit_log SET entry = '{}'").execute(&pool).await;
    assert!(update.unwrap_err().to_string().contains("덧붙이기만"));
    let delete = sqlx::query("DELETE FROM audit_log").execute(&pool).await;
    assert!(delete.unwrap_err().to_string().contains("지우지 않는다"));
    assert_eq!(page(&mut browser, "").await.records.len(), 1);
    assert_eq!(browser.send(reqwest::Method::DELETE, "/v1/account", "{}").await.status(), 204);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_log").fetch_one(&pool).await.unwrap();
    assert_eq!(left, 0);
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
