mod common;

use broker_gw::*;
use common::*;
use contract::Broker;

const T0: i64 = 1_000_000;
const SPAN: i64 = SEND_WINDOW_MS + WINDOW_MARGIN_MS;

fn fill(windows: &mut RateWindows, tr: &str, priority: Priority, at: i64, count: u32) {
    for n in 0..count {
        windows.try_send(tr, priority, at + i64::from(n)).unwrap();
    }
}

#[test]
fn each_tr_sends_five_in_its_last_second_and_waits_for_the_oldest_to_leave() {
    let mut windows = RateWindows::default();
    fill(&mut windows, "ka10081", Priority::Screen, T0, REAL_SENDS_PER_WINDOW);
    assert_eq!(windows.try_send("ka10081", Priority::Screen, T0 + 10), Err(T0 + SPAN));
    assert_eq!(windows.ready_at("ka10081", Priority::Order, T0 + 10), Some(T0 + SPAN));
    assert_eq!(windows.try_send("ka10080", Priority::Screen, T0 + 10), Ok(()));
    assert_eq!(windows.try_send("ka10081", Priority::Screen, T0 + SPAN), Ok(()));
    assert_eq!(windows.try_send("ka10081", Priority::Screen, T0 + SPAN), Err(T0 + 1 + SPAN));
}

#[test]
fn the_four_order_writes_share_one_window() {
    let mut windows = RateWindows::default();
    for (n, tr) in ORDER_WRITE_TRS.iter().enumerate() {
        windows.try_send(tr, Priority::Order, T0 + n as i64).unwrap();
    }
    windows.try_send("kt10000", Priority::Order, T0 + 4).unwrap();
    assert_eq!(windows.try_send("kt10003", Priority::Order, T0 + 5), Err(T0 + SPAN));
    assert_eq!(windows.try_send("kt00018", Priority::Screen, T0 + 5), Ok(()));
}

#[test]
fn background_leaves_two_slots_while_the_screen_uses_the_tr() {
    let mut windows = RateWindows::default();
    windows.try_send("ka10003", Priority::Screen, T0).unwrap();
    fill(&mut windows, "ka10003", Priority::Background, T0 + 1, 2);
    assert_eq!(windows.try_send("ka10003", Priority::Background, T0 + 3), Err(T0 + SPAN));
    fill(&mut windows, "ka10003", Priority::Screen, T0 + 3, 2);
    assert!(windows.try_send("ka10003", Priority::Screen, T0 + 5).is_err());

    let mut quiet = RateWindows::default();
    fill(&mut quiet, "ka10003", Priority::Background, T0, REAL_SENDS_PER_WINDOW);
    assert_eq!(quiet.try_send("ka10003", Priority::Background, T0 + 5), Err(T0 + SPAN));
}

#[test]
fn the_reserve_lifts_ten_seconds_after_the_last_screen_send() {
    let mut windows = RateWindows::default();
    windows.try_send("ka10003", Priority::Screen, T0).unwrap();
    let later = T0 + SCREEN_ACTIVITY_SPAN_MS + 1;
    fill(&mut windows, "ka10003", Priority::Background, later, REAL_SENDS_PER_WINDOW);
    assert!(windows.try_send("ka10003", Priority::Background, later + 5).is_err());
}

#[test]
fn a_rate_limited_reply_holds_only_that_tr_until_the_window_clears() {
    let mut windows = RateWindows::default();
    windows.try_send("ka10080", Priority::Screen, T0).unwrap();
    windows.rate_limited("ka10080", T0 + 20);
    assert_eq!(windows.try_send("ka10080", Priority::Screen, T0 + 30), Err(T0 + SPAN));
    assert_eq!(windows.try_send("ka10081", Priority::Screen, T0 + 30), Ok(()));
    assert_eq!(windows.try_send("ka10080", Priority::Screen, T0 + SPAN), Ok(()));
}

#[test]
fn a_lower_limit_from_the_broker_applies_to_that_tr() {
    let mut windows = RateWindows::default();
    windows.set_limit("ka10080", 1);
    windows.try_send("ka10080", Priority::Screen, T0).unwrap();
    assert_eq!(windows.try_send("ka10080", Priority::Screen, T0 + 1), Err(T0 + SPAN));
}

#[test]
fn idle_windows_are_forgotten() {
    let mut windows = RateWindows::default();
    windows.try_send("ka10080", Priority::Background, T0).unwrap();
    windows.forget_idle(T0 + SPAN);
    assert_eq!(windows.ready_at("ka10080", Priority::Background, T0 + SPAN), None);
}

#[tokio::test]
async fn one_tenant_filling_a_window_does_not_move_another_tenants_send_time() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let (a, b) = (tenant(1, CELL), tenant(2, CELL));
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "a")]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &b, bundle(vec![key(Broker::Kiwoom, "b")]), NOW_MS).await.unwrap();
    let mut guard = cell.lock().unwrap();
    let (ka, kb) = (key(Broker::Kiwoom, "a").fingerprint(), key(Broker::Kiwoom, "b").fingerprint());
    let before = guard.actor(&b).unwrap().limits(&kb).unwrap().ready_at("kt00018", Priority::Screen, T0 + 10);
    fill(guard.actor_mut(&a).unwrap().limits_mut(&ka).unwrap(), "kt00018", Priority::Screen, T0, REAL_SENDS_PER_WINDOW);
    assert!(guard.actor_mut(&a).unwrap().limits_mut(&ka).unwrap().try_send("kt00018", Priority::Screen, T0 + 10).is_err());
    assert_eq!(guard.actor(&b).unwrap().limits(&kb).unwrap().ready_at("kt00018", Priority::Screen, T0 + 10), before);
    assert_eq!(guard.actor_mut(&b).unwrap().limits_mut(&kb).unwrap().try_send("kt00018", Priority::Screen, T0 + 10), Ok(()));
}

#[tokio::test]
async fn two_keys_of_one_tenant_count_their_windows_apart() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let a = tenant(1, CELL);
    let (first, second) = (key(Broker::Kiwoom, "first"), key(Broker::Kiwoom, "second"));
    connect(&cell, &SyntheticBroker::default(), &a, bundle(vec![first.clone(), second.clone()]), NOW_MS).await.unwrap();
    let mut guard = cell.lock().unwrap();
    let actor = guard.actor_mut(&a).unwrap();
    fill(actor.limits_mut(&first.fingerprint()).unwrap(), "kt00018", Priority::Screen, T0, REAL_SENDS_PER_WINDOW);
    actor.limits_mut(&first.fingerprint()).unwrap().rate_limited("ka10080", T0);
    assert_eq!(actor.limits_mut(&second.fingerprint()).unwrap().try_send("kt00018", Priority::Screen, T0 + 10), Ok(()));
    assert_eq!(actor.limits_mut(&second.fingerprint()).unwrap().try_send("ka10080", Priority::Screen, T0 + 10), Ok(()));
}
