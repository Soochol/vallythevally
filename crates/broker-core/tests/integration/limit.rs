use broker_core::limit::*;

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
    fill(&mut windows, "ka10001", Priority::Screen, T0, REAL_SENDS_PER_WINDOW);
    assert_eq!(windows.try_send("ka10001", Priority::Screen, T0 + 10), Err(T0 + SPAN));
    assert_eq!(windows.ready_at("ka10001", Priority::Order, T0 + 10), Some(T0 + SPAN));
    assert_eq!(windows.try_send("ka10003", Priority::Screen, T0 + 10), Ok(()));
    assert_eq!(windows.try_send("ka10001", Priority::Screen, T0 + SPAN), Ok(()));
    assert_eq!(windows.try_send("ka10001", Priority::Screen, T0 + SPAN), Err(T0 + 1 + SPAN));
}

#[test]
fn all_kiwoom_three_per_second_trs_start_at_three() {
    assert_eq!(KIWOOM_THREE_PER_SECOND_TRS.len(), 23);
    for tr in KIWOOM_THREE_PER_SECOND_TRS {
        let mut windows = RateWindows::kiwoom_real();
        fill(&mut windows, tr, Priority::Screen, T0, KIWOOM_THREE_PER_SECOND_LIMIT);
        assert_eq!(windows.try_send(tr, Priority::Screen, T0 + 10), Err(T0 + SPAN), "{tr}");
        assert_eq!(windows.try_send(tr, Priority::Screen, T0 + SPAN), Ok(()), "{tr}");
    }
    assert_eq!(kiwoom_real_limit("ka10001"), REAL_SENDS_PER_WINDOW);
}

#[test]
fn fixed_rate_windows_keep_kis_fifteen_and_single_slot_limits() {
    let mut kis = RateWindows::new(KIS_SENDS_PER_WINDOW);
    fill(&mut kis, KIS_WINDOW, Priority::Screen, T0, KIS_SENDS_PER_WINDOW);
    assert_eq!(kis.try_send(KIS_WINDOW, Priority::Screen, T0 + 20), Err(T0 + SPAN));

    let mut kis_named = RateWindows::new(KIS_SENDS_PER_WINDOW);
    fill(&mut kis_named, "ka10081", Priority::Screen, T0, KIS_SENDS_PER_WINDOW);
    assert_eq!(kis_named.try_send("ka10081", Priority::Screen, T0 + 20), Err(T0 + SPAN));

    let mut single = RateWindows::new(1);
    single.try_send("ka10081", Priority::Screen, T0).unwrap();
    assert_eq!(single.try_send("ka10081", Priority::Screen, T0 + 1), Err(T0 + SPAN));
}

#[test]
fn all_order_writes_share_one_window() {
    let mut windows = RateWindows::default();
    for (n, tr) in ORDER_WRITE_TRS.iter().take(REAL_SENDS_PER_WINDOW as usize).enumerate() {
        windows.try_send(tr, Priority::Order, T0 + n as i64).unwrap();
    }
    for tr in &ORDER_WRITE_TRS[REAL_SENDS_PER_WINDOW as usize..] {
        assert_eq!(windows.try_send(tr, Priority::Order, T0 + 5), Err(T0 + SPAN));
    }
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

#[test]
fn set_limit_overrides_table_values_up_and_down() {
    let mut windows = RateWindows::kiwoom_real();
    windows.set_limit("ka10080", 2);
    fill(&mut windows, "ka10080", Priority::Screen, T0, 2);
    assert_eq!(windows.try_send("ka10080", Priority::Screen, T0 + 10), Err(T0 + SPAN));

    windows.set_limit("ka10081", 4);
    fill(&mut windows, "ka10081", Priority::Screen, T0, 4);
    assert_eq!(windows.try_send("ka10081", Priority::Screen, T0 + 10), Err(T0 + SPAN));
}

#[test]
fn forget_idle_keeps_learned_limits_after_ten_seconds() {
    let mut windows = RateWindows::kiwoom_real();
    windows.set_limit("ka10001", 3);
    windows.try_send("ka10001", Priority::Screen, T0).unwrap();
    windows.set_limit("ka10080", 2);
    windows.try_send("ka10080", Priority::Screen, T0).unwrap();
    windows.set_limit("ka10081", 4);
    windows.try_send("ka10081", Priority::Screen, T0).unwrap();

    let later = T0 + SCREEN_ACTIVITY_SPAN_MS + 1;
    windows.forget_idle(later);

    fill(&mut windows, "ka10001", Priority::Screen, later, 3);
    assert_eq!(windows.try_send("ka10001", Priority::Screen, later + 10), Err(later + SPAN));

    fill(&mut windows, "ka10080", Priority::Screen, later, 2);
    assert_eq!(windows.try_send("ka10080", Priority::Screen, later + 10), Err(later + SPAN));

    fill(&mut windows, "ka10081", Priority::Screen, later, 4);
    assert_eq!(windows.try_send("ka10081", Priority::Screen, later + 10), Err(later + SPAN));
}

#[test]
fn kiwoom_one_per_second_trs_are_capped_per_tr_and_per_key() {
    assert_eq!(KIWOOM_ONE_PER_SECOND_TRS, ["ka07020", "ka07021", "kt00007"]);
    assert_eq!(kiwoom_real_limit("kt00007"), KIWOOM_ONE_PER_SECOND_LIMIT);
    assert_eq!(kiwoom_real_limit("ka07020"), KIWOOM_ONE_PER_SECOND_LIMIT);
    assert_eq!(kiwoom_real_limit("ka07021"), KIWOOM_ONE_PER_SECOND_LIMIT);

    let mut key_a = RateWindows::kiwoom_real();
    let mut key_b = RateWindows::kiwoom_real();

    assert_eq!(key_a.try_send("ka07020", Priority::Screen, T0), Ok(()));
    assert_eq!(key_a.try_send("ka07020", Priority::Screen, T0), Err(T0 + SPAN));
    assert_eq!(key_a.try_send("ka07020", Priority::Screen, T0 + SPAN - 1), Err(T0 + SPAN));
    assert_eq!(key_a.try_send("ka07021", Priority::Screen, T0), Ok(()));
    assert_eq!(key_a.try_send("ka07021", Priority::Screen, T0 + 10), Err(T0 + SPAN));

    assert_eq!(key_b.try_send("ka07020", Priority::Screen, T0), Ok(()));
    assert_eq!(key_b.try_send("ka07020", Priority::Screen, T0), Err(T0 + SPAN));
    assert_eq!(key_b.try_send("ka07021", Priority::Screen, T0), Ok(()));

    assert_eq!(key_a.try_send("ka07020", Priority::Screen, T0 + SPAN), Ok(()));
    assert_eq!(key_a.try_send("ka07021", Priority::Screen, T0 + SPAN), Ok(()));
}
