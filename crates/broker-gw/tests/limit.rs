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
