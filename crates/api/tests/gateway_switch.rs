mod common;

use api::config::GatewayTickets;
use api::settings::Settings;
use common::{Browser, Device, Harness, Options};
use contract::session::ApiErrorBody;
use contract::ticket::{Audience, CellId, TicketGrant};
use std::collections::HashMap;

fn settings_values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DEV_MEMORY_STORE", "1"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ];
    base.iter().chain(extra).map(|(key, value)| (key.to_string(), value.to_string())).collect()
}

async fn bound_browser(harness: &Harness, subject: &str, device: &Device) -> Browser {
    let mut browser = harness.login("google", subject).await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    browser
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

#[test]
fn the_gateway_switch_defaults_to_off_and_takes_only_on_or_off() {
    let default = Settings::from_values(&settings_values(&[])).map_err(|error| error.to_string()).unwrap();
    assert_eq!(default.config.gateway_tickets, GatewayTickets::Off);
    let on = Settings::from_values(&settings_values(&[("TIKK_API_GATEWAY", "on")])).map_err(|error| error.to_string()).unwrap();
    assert_eq!(on.config.gateway_tickets, GatewayTickets::On);
    let off = Settings::from_values(&settings_values(&[("TIKK_API_GATEWAY", "off")])).map_err(|error| error.to_string()).unwrap();
    assert_eq!(off.config.gateway_tickets, GatewayTickets::Off);
    let refused = Settings::from_values(&settings_values(&[("TIKK_API_GATEWAY", "drain")])).err().unwrap();
    assert_eq!(refused.to_string(), "TIKK_API_GATEWAY는 on 또는 off여야 합니다");
}

#[tokio::test]
async fn with_the_switch_on_a_gateway_ticket_is_issued_with_a_cell_as_before() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "gateway-on", &device).await;
    let response = browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    assert_eq!(response.status(), 200);
    let grant: TicketGrant = response.json().await.unwrap();
    assert_eq!((grant.audience, grant.cell.is_some()), (Audience::Gw, true));
}

#[tokio::test]
async fn with_the_switch_off_a_gateway_ticket_is_refused_but_a_realtime_ticket_still_issues() {
    let harness = Harness::start_with(Options { gateway_tickets: GatewayTickets::Off, ..Options::default() }).await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "gateway-off", &device).await;
    let account = {
        let view: contract::session::SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
        view.account
    };
    let refused = browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    assert_eq!(error_code(refused).await, (503, "gateway_off".to_owned()));
    assert_eq!(harness.store.assigned_cell(account).await.unwrap(), None, "막힌 발급은 셀을 배정하지 않는다");
    harness.clock.advance_ms(1_000);
    let realtime = browser.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms())).await;
    assert_eq!(realtime.status(), 200);
    assert_eq!(realtime.json::<TicketGrant>().await.unwrap().cell, None::<CellId>);
}

#[tokio::test]
async fn the_refusal_message_has_no_vendor_or_internal_names() {
    let harness = Harness::start_with(Options { gateway_tickets: GatewayTickets::Off, ..Options::default() }).await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "gateway-words", &device).await;
    let refused = browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    let body: ApiErrorBody = refused.json().await.unwrap();
    assert_eq!(body.message, "지금은 이 연결을 열 수 없습니다");
    assert!(!body.message.contains("키움") && !body.message.contains("게이트웨이"));
}

#[tokio::test]
async fn flipping_the_switch_back_on_restores_gateway_tickets_without_touching_the_data() {
    let harness = Harness::start_with(Options { gateway_tickets: GatewayTickets::Off, ..Options::default() }).await;
    let device = Device::new();
    let mut browser = bound_browser(&harness, "gateway-revert", &device).await;
    let refused = browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    assert_eq!(refused.status(), 503);
    let restored = harness.second_instance_with(|config| config.gateway_tickets = GatewayTickets::On).await;
    let mut on_browser = browser.on(restored);
    harness.clock.advance_ms(1_000);
    let response = on_browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, harness.now_ms())).await;
    assert_eq!(response.status(), 200);
    assert!(response.json::<TicketGrant>().await.unwrap().cell.is_some());
}
