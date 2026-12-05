mod common;

use std::sync::Arc;
use std::time::Duration;

use broker_gw::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::gateway::{GatewayCall, GatewayErrorCode, GatewayReply};

fn maintenance() -> Reply {
    (200, None, "<html><body>서비스 점검 중입니다</body></html>".to_owned())
}

async fn balance(desk: &Desk, ctx: &TenantCtx) -> Result<GatewayReply, contract::gateway::GatewayError> {
    desk.call(ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_closes_the_gate_and_later_calls_fail_fast_with_a_retry_time() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", maintenance());
    let first = balance(&desk, &ctx).await.unwrap_err();
    assert_eq!((first.code, first.manual_action_required), (GatewayErrorCode::BrokerUnavailable, false));
    assert_eq!(first.retry_at_ms, Some(desk.now() + 30_000));
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 1);

    tokio::time::advance(Duration::from_secs(10)).await;
    let waiting = balance(&desk, &ctx).await.unwrap_err();
    assert_eq!(waiting.retry_at_ms, first.retry_at_ms);
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 1);

    tokio::time::advance(Duration::from_secs(21)).await;
    assert!(balance(&desk, &ctx).await.is_ok());
    assert!(balance(&desk, &ctx).await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn the_probe_interval_grows_while_the_page_stays_and_only_one_call_probes() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    let mut waits = Vec::new();
    for _ in 0..5 {
        desk.kiwoom.queue("ka00001", maintenance());
        let before = desk.now();
        let error = balance(&desk, &ctx).await.unwrap_err();
        waits.push(error.retry_at_ms.unwrap() - before);
        tokio::time::advance(Duration::from_millis(u64::try_from(error.retry_at_ms.unwrap() - before).unwrap())).await;
    }
    assert_eq!(waits, [30_000, 60_000, 120_000, 300_000, 300_000]);
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 5);
}

#[tokio::test(start_paused = true)]
async fn another_gateway_failure_does_not_close_the_gate() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", (500, None, r#"{"return_code":1,"return_msg":"[9999:알 수 없는 오류]"}"#.to_owned()));
    assert_eq!(balance(&desk, &ctx).await.unwrap_err().retry_at_ms, None);
    assert!(balance(&desk, &ctx).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_gateway_status_with_a_detail_code_follows_the_table_and_does_not_close_the_gate() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", (503, None, r#"{"return_code":1,"return_msg":"[9999:알 수 없는 오류]"}"#.to_owned()));
    assert_eq!(balance(&desk, &ctx).await.unwrap_err().retry_at_ms, None);
    assert!(balance(&desk, &ctx).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_failed_issue_during_maintenance_is_not_retried_for_ten_minutes() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    let keys = || bundle(vec![key(Broker::Kiwoom, "kw")]);
    desk.kiwoom.queue("au10001", maintenance());
    let first = connect(&desk.cell, &desk.transports, &ctx, keys(), desk.now()).await.unwrap_err();
    assert_eq!(first, ConnectError::Broker { code: GatewayErrorCode::BrokerUnavailable, refusal: Some(contract::gateway::BrokerRefusal::BrokerDown) });
    assert_eq!(desk.kiwoom.sent("au10001").len(), 1);

    tokio::time::advance(Duration::from_secs(9 * 60)).await;
    assert_eq!(connect(&desk.cell, &desk.transports, &ctx, keys(), desk.now()).await.unwrap_err(), first);
    assert_eq!(desk.kiwoom.sent("au10001").len(), 1);

    tokio::time::advance(Duration::from_secs(61)).await;
    assert!(connect(&desk.cell, &desk.transports, &ctx, keys(), desk.now()).await.is_ok());
    assert_eq!(desk.kiwoom.sent("au10001").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn another_key_can_still_issue_while_one_key_waits() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    desk.kiwoom.queue("au10001", maintenance());
    assert!(connect(&desk.cell, &desk.transports, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "one")]), desk.now()).await.is_err());
    assert!(connect(&desk.cell, &desk.transports, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "two")]), desk.now()).await.is_ok());
    assert_eq!(desk.kiwoom.sent("au10001").len(), 2);
}

async fn closed_gate_with_the_window_over(desk: &Desk, ctx: &TenantCtx) {
    desk.kiwoom.queue("ka00001", maintenance());
    let first = balance(desk, ctx).await.unwrap_err();
    assert_eq!(first.retry_at_ms, Some(desk.now() + 30_000));
    tokio::time::advance(Duration::from_secs(31)).await;
}

#[tokio::test(start_paused = true)]
async fn a_probe_answered_with_a_non_maintenance_error_does_not_close_the_next_window() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    closed_gate_with_the_window_over(&desk, &ctx).await;

    desk.kiwoom.queue("ka00001", (500, None, r#"{"return_code":1,"return_msg":"[9999:알 수 없는 오류]"}"#.to_owned()));
    assert_eq!(balance(&desk, &ctx).await.unwrap_err().retry_at_ms, None);
    assert!(balance(&desk, &ctx).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_probe_that_never_reached_the_broker_hands_its_slot_back() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    closed_gate_with_the_window_over(&desk, &ctx).await;

    desk.kiwoom.lost.lock().unwrap().insert("ka00001".to_owned(), 1);
    assert_eq!(balance(&desk, &ctx).await.unwrap_err().retry_at_ms, None);
    assert!(balance(&desk, &ctx).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_probe_hands_its_slot_back() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    closed_gate_with_the_window_over(&desk, &ctx).await;

    desk.kiwoom.hang.lock().unwrap().insert("ka00001".to_owned());
    assert!(tokio::time::timeout(Duration::from_secs(5), balance(&desk, &ctx)).await.is_err());
    desk.kiwoom.hang.lock().unwrap().clear();
    assert!(balance(&desk, &ctx).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 3);
}

#[tokio::test(start_paused = true)]
async fn only_one_call_probes_while_the_probe_is_still_in_flight() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let ctx = tenant(1, CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    closed_gate_with_the_window_over(&desk, &ctx).await;

    desk.kiwoom.hang.lock().unwrap().insert("ka00001".to_owned());
    let (probe, other) = tokio::join!(tokio::time::timeout(Duration::from_secs(5), balance(&desk, &ctx)), async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        balance(&desk, &ctx).await
    });
    assert!(probe.is_err());
    assert_eq!(other.unwrap_err().code, GatewayErrorCode::BrokerUnavailable);
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_success_that_arrives_after_the_gate_closed_does_not_reopen_it() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let (slow, closer, bystander) = (tenant(1, CELL), tenant(2, CELL), tenant(3, CELL));
    for ctx in [&slow, &closer, &bystander] {
        desk.connect(ctx, vec![key(Broker::Kiwoom, &format!("kw{}", ctx.account().as_bytes()[0]))]).await;
    }
    desk.kiwoom.delay_next("ka00001", Duration::from_secs(10));
    let (_, closed) = tokio::join!(balance(&desk, &slow), async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        desk.kiwoom.queue("ka00001", maintenance());
        balance(&desk, &closer).await.unwrap_err()
    });
    let sent_before = desk.kiwoom.sent("ka00001").len();
    let blocked = balance(&desk, &bystander).await.unwrap_err();
    assert_eq!(blocked.retry_at_ms, closed.retry_at_ms);
    assert_eq!(desk.kiwoom.sent("ka00001").len(), sent_before);
}

#[tokio::test(start_paused = true)]
async fn a_slow_failed_issue_measures_the_gate_window_from_when_the_answer_arrived() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let waiting = tenant(2, CELL);
    desk.connect(&waiting, vec![key(Broker::Kiwoom, "two")]).await;
    desk.kiwoom.queue("au10001", maintenance());
    desk.kiwoom.delay_next("au10001", Duration::from_secs(20));
    let started = desk.now();
    assert!(connect(&desk.cell, &desk.transports, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "one")]), started).await.is_err());
    assert_eq!(desk.now(), started + 20_000);
    assert_eq!(balance(&desk, &waiting).await.unwrap_err().retry_at_ms, Some(desk.now() + 30_000));
}

#[tokio::test(start_paused = true)]
async fn a_slow_failed_issue_measures_the_ten_minute_block_from_when_the_answer_arrived() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let keys = || bundle(vec![key(Broker::Kiwoom, "kw")]);
    desk.kiwoom.queue("au10001", maintenance());
    desk.kiwoom.delay_next("au10001", Duration::from_secs(20));
    assert!(connect(&desk.cell, &desk.transports, &tenant(1, CELL), keys(), desk.now()).await.is_err());

    tokio::time::advance(Duration::from_secs(599)).await;
    assert!(connect(&desk.cell, &desk.transports, &tenant(1, CELL), keys(), desk.now()).await.is_err());
    assert_eq!(desk.kiwoom.sent("au10001").len(), 1);

    tokio::time::advance(Duration::from_secs(2)).await;
    assert!(connect(&desk.cell, &desk.transports, &tenant(1, CELL), keys(), desk.now()).await.is_ok());
    assert_eq!(desk.kiwoom.sent("au10001").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_late_maintenance_answer_sent_before_the_gate_closed_does_not_fail_the_probe() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let (slow, closer, prober, after) = (tenant(1, CELL), tenant(2, CELL), tenant(3, CELL), tenant(4, CELL));
    for ctx in [&slow, &closer, &prober, &after] {
        desk.connect(ctx, vec![key(Broker::Kiwoom, &format!("kw{}", ctx.account().as_bytes()[0]))]).await;
    }
    desk.kiwoom.queue("ka00001", maintenance());
    desk.kiwoom.delay_next("ka00001", Duration::from_secs(40));
    let (slow_result, closer_result, prober_result) = tokio::join!(
        balance(&desk, &slow),
        async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            desk.kiwoom.queue("ka00001", maintenance());
            balance(&desk, &closer).await
        },
        async {
            tokio::time::sleep(Duration::from_secs(31)).await;
            desk.kiwoom.delay_next("ka00001", Duration::from_secs(20));
            balance(&desk, &prober).await
        }
    );
    assert!(slow_result.is_err() && closer_result.is_err());
    assert!(prober_result.is_ok(), "확인 요청이 정상 답을 받았으니 관문이 열린다: {prober_result:?}");
    assert!(balance(&desk, &after).await.is_ok(), "확인 요청이 성공한 시각에 관문이 열려 있다");
}

#[tokio::test(start_paused = true)]
async fn a_second_key_measures_its_issue_failure_from_its_own_arrival() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let waiting = tenant(2, CELL);
    desk.connect(&waiting, vec![key(Broker::Kiwoom, "other")]).await;
    let started = desk.now();
    desk.kiwoom.delay_next("au10001", Duration::from_secs(20));
    desk.kiwoom.queue("au10001", (200, None, ok(serde_json::json!({ "token": "SYNTH-KIWOOM-TOKEN", "expires_dt": "20991231235959", "token_type": "bearer" }))));
    desk.kiwoom.queue("au10001", maintenance());
    let result = connect(&desk.cell, &desk.transports, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "one"), key(Broker::Kiwoom, "two")]), started).await;
    assert!(result.is_err());
    let blocked = balance(&desk, &waiting).await.unwrap_err();
    assert_eq!(blocked.retry_at_ms, Some(desk.now() + 30_000), "두 번째 키의 점검 응답이 도착한 시각부터 30초");
}
