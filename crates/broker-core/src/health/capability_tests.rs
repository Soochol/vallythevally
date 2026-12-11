use std::time::Duration;

use contract::Broker;
use contract::health::{HealthCause, HealthSource, HealthState};
use contract::key_owner::KeyOwnerFingerprint;

use super::*;

const A: Witness = Witness(1);
const B: Witness = Witness(2);
const C: Witness = Witness(3);

fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn midnight_kst_unix_ms(year: i64, month: i64, day: i64) -> i64 {
    days_from_civil(year, month, day) * 86_400_000 - 9 * 3_600_000
}

const MONDAY: (i64, i64, i64) = (2026, 12, 7);
const SUNDAY: (i64, i64, i64) = (2026, 12, 6);

fn windows_on((year, month, day): (i64, i64, i64)) -> ScheduledWindows {
    ScheduledWindows::kiwoom(WallAnchor::new(Mono::ZERO, midnight_kst_unix_ms(year, month, day)))
}

fn clock(hour: u64, minute: u64, second: u64) -> Mono {
    Mono::from_duration(secs(hour * 3600 + minute * 60 + second))
}

fn no_windows() -> ScheduledWindows {
    ScheduledWindows::none(WallAnchor::new(Mono::ZERO, 0))
}

fn query_at(windows: ScheduledWindows, now: Mono) -> RequestHealth {
    let mut query = RequestHealth::new(Broker::Kiwoom, &QUERY_POLICY, windows, now);
    query.mark_known(now);
    query
}

fn query(t0: Mono) -> RequestHealth {
    query_at(no_windows(), t0)
}

fn weak(query: &mut RequestHealth, witness: Witness, at: Mono) -> RequestVerdict {
    query.observe(Evidence::weak_fault(witness, at), &mut NoJitter)
}

fn strong(query: &mut RequestHealth, witness: Witness, at: Mono) -> RequestVerdict {
    query.observe(Evidence::strong_fault(witness, at), &mut NoJitter)
}

fn served(query: &mut RequestHealth, witness: Witness, at: Mono) -> RequestVerdict {
    query.observe(Evidence::served(witness, at), &mut NoJitter)
}

fn at(span: Duration) -> Mono {
    Mono::from_duration(span)
}

#[test]
fn one_weak_failure_leaves_the_state_alone_permits_one_resend_and_closes_nothing() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    let verdict = weak(&mut query, A, t0);
    assert_eq!(verdict.changed, None);
    assert_eq!(query.state().state, HealthState::Ok);
    let RetryPermit::Granted { after } = verdict.retry else { panic!("{:?}", verdict.retry) };
    assert!(after >= Duration::from_millis(300) && after <= Duration::from_millis(800), "{after:?}");
    assert_eq!(query.admit(A, t0 + secs(1)), Admission::Allow);
    assert_eq!(query.admit(B, t0 + secs(1)), Admission::Allow);
    assert_eq!(query.next_probe_at(), None);
    assert_eq!(weak(&mut query, A, t0 + secs(1)).retry, RetryPermit::Denied);
}

#[test]
fn the_resend_delay_follows_the_injected_randomness_inside_its_range() {
    let t0 = at(secs(100));
    for (unit, expected) in [(0.0, 300), (1.0, 800)] {
        let mut query = query(t0);
        let verdict = query.observe(Evidence::weak_fault(A, t0), &mut || unit);
        assert_eq!(verdict.retry, RetryPermit::Granted { after: Duration::from_millis(expected) });
    }
}

#[test]
fn a_served_answer_gives_the_witness_a_fresh_resend() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    assert!(matches!(weak(&mut query, A, t0).retry, RetryPermit::Granted { .. }));
    assert_eq!(weak(&mut query, A, t0 + secs(1)).retry, RetryPermit::Denied);
    served(&mut query, A, t0 + secs(2));
    assert!(matches!(weak(&mut query, A, t0 + secs(3)).retry, RetryPermit::Granted { .. }));
}

#[test]
fn one_strong_failure_is_down_at_once_and_holds_every_request_until_the_probe() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    let verdict = strong(&mut query, A, t0);
    let down = verdict.changed.unwrap();
    assert_eq!((down.state, down.cause, down.since), (HealthState::Down, HealthCause::Upstream, t0));
    assert_eq!(down.retry_at, Some(t0 + secs(30)));
    assert_eq!(verdict.retry, RetryPermit::Denied);
    for witness in [A, B, C] {
        assert_eq!(query.admit(witness, t0 + secs(29)), Admission::Hold { until: Some(t0 + secs(30)) });
    }
    assert_eq!(query.admit(B, t0 + secs(30)), Admission::Probe);
    assert_eq!(query.admit(A, t0 + secs(30)), Admission::Hold { until: Some(t0 + secs(60)) });
}

#[test]
fn after_a_strong_failure_a_key_sends_at_most_one_confirmation_per_five_minutes_once_the_waits_have_grown() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    strong(&mut query, A, t0);
    let mut probe_at = t0;
    for expected_wait in [30, 60, 120, 300] {
        let before = probe_at + secs(expected_wait - 1);
        assert_eq!(query.next_probe_at(), Some(probe_at + secs(expected_wait)));
        assert!(matches!(query.admit(B, before), Admission::Hold { .. }));
        probe_at += secs(expected_wait);
        assert_eq!(query.admit(B, probe_at), Admission::Probe);
        strong(&mut query, B, probe_at + secs(1));
        probe_at += secs(1);
    }
    assert_eq!(query.next_probe_at(), Some(probe_at + secs(300)));
    let mut grants = 0;
    for offset in 1..300 {
        if query.admit(B, probe_at + secs(offset)) == Admission::Probe {
            grants += 1;
        }
    }
    assert_eq!(grants, 0);
    assert_eq!(query.admit(B, probe_at + secs(300)), Admission::Probe);
}

#[test]
fn spread_shortens_early_waits_but_never_the_longest_one() {
    let t0 = at(secs(100));
    let mut early = query(t0);
    early.observe(Evidence::strong_fault(A, t0), &mut || 0.0);
    assert_eq!(early.next_probe_at(), Some(t0 + Duration::from_millis(24_000)));

    let mut late = query(t0);
    let mut jitter_low = || 0.0;
    late.observe(Evidence::strong_fault(A, t0), &mut jitter_low);
    let mut now = t0;
    for _ in 0..6 {
        now = late.next_probe_at().unwrap();
        assert_eq!(late.admit(B, now), Admission::Probe);
        late.observe(Evidence::strong_fault(B, now), &mut jitter_low);
    }
    assert_eq!(late.next_probe_at(), Some(now + secs(360)));
}

#[test]
fn two_different_witnesses_inside_the_window_are_down_but_far_apart_they_are_not() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    weak(&mut query, A, t0);
    let verdict = weak(&mut query, B, t0 + secs(15));
    assert_eq!(verdict.changed.map(|state| state.state), Some(HealthState::Down));

    let mut apart = self::query(t0);
    weak(&mut apart, A, t0);
    assert_eq!(weak(&mut apart, B, t0 + secs(21)).changed, None);
    assert_eq!(apart.state().state, HealthState::Ok);
}

#[test]
fn the_same_witness_three_times_is_degraded_for_its_path_only_and_never_down() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    assert_eq!(weak(&mut query, A, t0).changed, None);
    assert_eq!(weak(&mut query, A, t0 + secs(5)).changed, None);
    let degraded = weak(&mut query, A, t0 + secs(10)).changed.unwrap();
    assert_eq!(degraded.state, HealthState::Degraded);
    assert_eq!(query.admit(A, t0 + secs(11)), Admission::Hold { until: Some(t0 + secs(15)) });
    assert_eq!(query.admit(B, t0 + secs(11)), Admission::Allow);
    assert_eq!(query.admit(C, t0 + secs(11)), Admission::Allow);
    assert_eq!(query.admit(A, t0 + secs(15)), Admission::Allow);

    weak(&mut query, A, t0 + secs(15));
    assert_eq!(query.admit(A, t0 + secs(16)), Admission::Hold { until: Some(t0 + secs(30)) });
    weak(&mut query, A, t0 + secs(30));
    assert_eq!(query.admit(A, t0 + secs(31)), Admission::Hold { until: Some(t0 + secs(60)) });
    weak(&mut query, A, t0 + secs(60));
    assert_eq!(query.admit(A, t0 + secs(61)), Admission::Hold { until: Some(t0 + secs(90)) });
    assert_ne!(query.state().state, HealthState::Down);

    let healed = served(&mut query, A, t0 + secs(91)).changed;
    assert_eq!(healed.map(|state| state.state), Some(HealthState::Ok));
    assert_eq!(query.admit(A, t0 + secs(91)), Admission::Allow);
}

#[test]
fn a_degraded_state_ends_when_its_gate_has_passed_without_traffic() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    for offset in [0, 5, 10] {
        weak(&mut query, A, t0 + secs(offset));
    }
    assert_eq!(query.state().state, HealthState::Degraded);
    assert_eq!(query.tick(t0 + secs(14)), None);
    assert_eq!(query.tick(t0 + secs(15)).map(|state| state.state), Some(HealthState::Ok));
}

#[test]
fn one_witness_failing_over_and_over_never_makes_the_shared_state_down() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    let mut now = t0;
    for _ in 0..200 {
        weak(&mut query, A, now);
        assert_ne!(query.state().state, HealthState::Down);
        now += secs(2);
    }
    assert_eq!(query.admit(B, now), Admission::Allow);
    assert_eq!(query.next_probe_at(), None);
}

#[test]
fn a_witness_that_is_not_the_probe_cannot_extend_the_wait_while_down() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    strong(&mut query, A, t0);
    let first_probe = query.next_probe_at().unwrap();
    for offset in 1..30 {
        weak(&mut query, B, t0 + secs(offset));
        strong(&mut query, C, t0 + secs(offset));
        served(&mut query, A, t0 + secs(offset));
    }
    assert_eq!(query.next_probe_at(), Some(first_probe));
    assert_eq!(query.admit(B, first_probe), Admission::Probe);
    strong(&mut query, C, first_probe + secs(1));
    assert_eq!(query.phase(), HealthPhase::Probing);
    served(&mut query, B, first_probe + secs(2));
    assert_eq!(query.state().state, HealthState::Ok);
}

#[test]
fn a_successful_probe_reads_ok_at_once_and_one_weak_failure_while_recovering_does_not_close_the_gate_again() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    strong(&mut query, A, t0);
    assert_eq!(query.admit(B, t0 + secs(30)), Admission::Probe);
    let recovered = served(&mut query, B, t0 + secs(31)).changed.unwrap();
    assert_eq!((recovered.state, recovered.retry_at), (HealthState::Ok, None));
    assert_eq!(query.admit(A, t0 + secs(32)), Admission::Allow);

    let verdict = weak(&mut query, A, t0 + secs(40));
    assert_eq!(verdict.changed, None);
    assert!(matches!(verdict.retry, RetryPermit::Granted { .. }));
    assert_eq!(query.phase(), HealthPhase::Recovering);

    let down_again = strong(&mut query, C, t0 + secs(50)).changed.unwrap();
    assert_eq!(down_again.state, HealthState::Down);
    assert_eq!(down_again.retry_at, Some(t0 + secs(80)));
}

#[test]
fn two_minutes_without_failure_after_the_probe_ends_the_recovery() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    strong(&mut query, A, t0);
    query.admit(B, t0 + secs(30));
    served(&mut query, B, t0 + secs(31));
    query.tick(t0 + secs(31 + 119));
    assert_eq!(query.phase(), HealthPhase::Recovering);
    query.tick(t0 + secs(31 + 120));
    assert_eq!(query.phase(), HealthPhase::Up);
}

#[test]
fn a_probe_that_never_reports_is_leased_for_thirty_seconds_and_then_handed_to_another() {
    let t0 = at(secs(100));
    let mut query = query(t0);
    strong(&mut query, A, t0);
    assert_eq!(query.admit(B, t0 + secs(30)), Admission::Probe);
    assert_eq!(query.admit(C, t0 + secs(59)), Admission::Hold { until: Some(t0 + secs(60)) });
    assert_eq!(query.admit(C, t0 + secs(60)), Admission::Probe);
}

#[test]
fn a_state_with_no_evidence_is_unknown_until_the_first_answer() {
    let t0 = at(secs(100));
    let mut query = RequestHealth::new(Broker::Kiwoom, &QUERY_POLICY, no_windows(), t0);
    assert_eq!(query.state().state, HealthState::Unknown);
    assert_eq!(weak(&mut query, A, t0).changed, None);
    assert_eq!(served(&mut query, B, t0 + secs(1)).changed.map(|state| state.state), Some(HealthState::Ok));
}

#[test]
fn a_failure_at_07_52_is_paused_and_the_probe_is_allowed_the_moment_the_window_ends() {
    let windows = windows_on(MONDAY);
    let mut query = query_at(windows, clock(7, 40, 0));
    let paused = strong(&mut query, A, clock(7, 52, 0)).changed.unwrap();
    assert_eq!((paused.state, paused.cause), (HealthState::Paused, HealthCause::Scheduled));
    assert_eq!(paused.retry_at, Some(clock(7, 56, 0)));
    assert_eq!(query.admit(B, clock(7, 55, 59)), Admission::Hold { until: Some(clock(7, 56, 0)) });
    assert_eq!(query.admit(B, clock(7, 56, 0)), Admission::Probe);
    let recovered = served(&mut query, B, clock(7, 56, 1)).changed.unwrap();
    assert_eq!(recovered.state, HealthState::Ok);
}

#[test]
fn a_probe_that_fails_right_after_the_window_stays_paused_until_two_minutes_have_passed_and_then_is_down() {
    let mut query = query_at(windows_on(MONDAY), clock(7, 40, 0));
    strong(&mut query, A, clock(7, 52, 0));
    assert_eq!(query.admit(B, clock(7, 56, 0)), Admission::Probe);
    let verdict = strong(&mut query, B, clock(7, 56, 5));
    assert_eq!(verdict.changed.map(|state| (state.state, state.since)), Some((HealthState::Paused, clock(7, 52, 0))));
    assert_eq!(query.state().state, HealthState::Paused);
    assert_eq!(query.next_probe_at(), Some(clock(7, 57, 5)));
    assert_eq!(query.tick(clock(7, 57, 59)).map(|state| (state.state, state.retry_at)), Some((HealthState::Paused, None)));
    let down = query.tick(clock(7, 58, 0)).unwrap();
    assert_eq!((down.state, down.cause), (HealthState::Down, HealthCause::Upstream));
}

#[test]
fn a_failure_after_the_window_and_its_grace_is_down_at_once() {
    let mut query = query_at(windows_on(MONDAY), clock(7, 40, 0));
    let down = strong(&mut query, A, clock(7, 58, 30)).changed.unwrap();
    assert_eq!((down.state, down.cause), (HealthState::Down, HealthCause::Upstream));
    assert_eq!(down.retry_at, Some(clock(7, 59, 0)));
}

#[test]
fn a_failure_inside_the_window_never_closes_ahead_of_time_when_nothing_failed() {
    let mut query = query_at(windows_on(MONDAY), clock(7, 40, 0));
    assert_eq!(query.admit(A, clock(7, 52, 0)), Admission::Allow);
    assert_eq!(query.state().state, HealthState::Ok);
}

#[test]
fn the_sunday_window_is_05_00_to_05_15_and_monday_05_10_is_an_ordinary_time() {
    let sunday = windows_on(SUNDAY);
    assert_eq!(sunday.covering_end(clock(5, 10, 0)), Some(clock(5, 16, 0)));
    assert_eq!(sunday.covering_end(clock(7, 52, 0)), None);
    let monday = windows_on(MONDAY);
    assert_eq!(monday.covering_end(clock(5, 10, 0)), None);
    assert_eq!(monday.covering_end(clock(7, 52, 0)), Some(clock(7, 56, 0)));
}

#[test]
fn the_window_edges_carry_sixty_seconds_of_margin_on_both_sides() {
    let monday = windows_on(MONDAY);
    assert_eq!(monday.covering_end(clock(7, 48, 59)), None);
    assert_eq!(monday.covering_end(clock(7, 49, 0)), Some(clock(7, 56, 0)));
    assert_eq!(monday.covering_end(clock(7, 56, 0)), Some(clock(7, 56, 0)));
    assert_eq!(monday.covering_end(clock(7, 56, 1)), None);
}

#[test]
fn the_calendar_follows_the_injected_anchor_across_midnight() {
    let sunday_night = WallAnchor::new(clock(23, 0, 0), midnight_kst_unix_ms(2026, 12, 6) + 23 * 3_600_000);
    let monday_morning = clock(23, 0, 0) + secs(8 * 3600 + 52 * 60);
    assert_eq!(ScheduledWindows::kiwoom(sunday_night).covering_end(monday_morning), Some(monday_morning + secs(4 * 60)));
    let saturday_night = WallAnchor::new(clock(23, 0, 0), midnight_kst_unix_ms(2026, 12, 5) + 23 * 3_600_000);
    let sunday_morning = clock(23, 0, 0) + secs(6 * 3600 + 10 * 60);
    assert_eq!(ScheduledWindows::kiwoom(saturday_night).covering_end(sunday_morning), Some(clock(23, 0, 0) + secs(6 * 3600 + 16 * 60)));
    assert_eq!(ScheduledWindows::kiwoom(saturday_night).covering_end(clock(23, 0, 0) + secs(8 * 3600 + 52 * 60)), None);
}

fn scope_health(now: Mono) -> ScopeHealth {
    let key = KeyOwnerFingerprint::parse(&"ab".repeat(32)).unwrap();
    ScopeHealth::new(HealthScope::keyed(Broker::Kiwoom, key), no_windows(), now)
}

#[test]
fn query_down_changes_neither_stream_nor_trade() {
    let t0 = at(secs(100));
    let mut health = scope_health(t0);
    health.stream().observe(StreamEvent::Connected(t0));
    health.trade().observe(TradeEvent::SessionReady(t0), &mut NoJitter);
    health.query().mark_known(t0);
    let (stream_before, trade_before) = (health.state(HealthCapability::Stream), health.state(HealthCapability::Trade));
    assert_eq!((stream_before.state, trade_before.state), (HealthState::Ok, HealthState::Ok));

    health.query().observe(Evidence::strong_fault(A, t0 + secs(1)), &mut NoJitter);
    assert_eq!(health.state(HealthCapability::Query).state, HealthState::Down);
    assert_eq!(health.tick(t0 + secs(2)), [None, None, None]);
    assert_eq!(health.state(HealthCapability::Stream), stream_before);
    assert_eq!(health.state(HealthCapability::Trade), trade_before);
}

#[test]
fn a_down_stream_and_a_down_trade_do_not_touch_the_query() {
    let t0 = at(secs(100));
    let mut health = scope_health(t0);
    health.query().mark_known(t0);
    health.stream().observe(StreamEvent::Connected(t0));
    health.stream().observe(StreamEvent::Dropped(t0 + secs(1)));
    health.trade().observe(TradeEvent::AuthRejected(t0 + secs(1)), &mut NoJitter);
    assert_eq!(health.state(HealthCapability::Stream).state, HealthState::Down);
    assert_eq!(health.state(HealthCapability::Trade).state, HealthState::Down);
    assert_eq!(health.state(HealthCapability::Query).state, HealthState::Ok);
}

#[test]
fn the_scope_keeps_the_account_only_for_trade() {
    let key = KeyOwnerFingerprint::parse(&"cd".repeat(32)).unwrap();
    let account = contract::gateway::BrokerAccountNo::parse("1234567801").unwrap();
    let scope = HealthScope::keyed(Broker::Kis, key.clone()).with_account(account.clone());
    assert_eq!(scope.of(HealthCapability::Trade).account(), Some(&account));
    assert_eq!(scope.of(HealthCapability::Query).account(), None);
    assert_eq!(scope.of(HealthCapability::Stream), HealthScope::keyed(Broker::Kis, key.clone()));
    assert_eq!(scope.to_source(), HealthSource::Own { key, account: Some(account) });
}

#[test]
fn the_wire_form_uses_wall_clock_times_and_carries_no_broker_name() {
    let t0 = at(secs(100));
    let mut health = scope_health(t0);
    health.stream().observe(StreamEvent::Connected(t0));
    health.query().observe(Evidence::strong_fault(A, t0 + secs(10)), &mut NoJitter);
    let key = health.scope().key().clone();
    let wire = health.to_wire(HealthSource::Own { key, account: None }, t0 + secs(20), 1_000_000);
    assert_eq!(wire.stream.state, HealthState::Ok);
    assert_eq!(wire.query.state, HealthState::Down);
    assert_eq!(wire.query.since, 990_000);
    assert_eq!(wire.query.retry_at, Some(1_020_000));
    assert_eq!(wire.trade.state, HealthState::Unknown);
}

#[test]
fn the_stream_is_ok_while_connected_and_inside_the_silence_limit() {
    let t0 = at(secs(100));
    let mut stream = StreamHealth::new(no_windows(), t0);
    assert_eq!(stream.state().state, HealthState::Unknown);
    assert_eq!(stream.observe(StreamEvent::Connected(t0)).map(|state| state.state), Some(HealthState::Ok));
    assert_eq!(stream.tick(t0 + secs(30)), None);
    assert_eq!(stream.tick(t0 + secs(31)).map(|state| state.state), Some(HealthState::Down));
    assert_eq!(stream.observe(StreamEvent::Frame(t0 + secs(32))).map(|state| state.state), Some(HealthState::Ok));
    assert_eq!(stream.tick(t0 + secs(62)), None);
}

#[test]
fn the_stream_is_down_while_reconnecting_and_ok_again_once_connected() {
    let t0 = at(secs(100));
    let mut stream = StreamHealth::new(no_windows(), t0);
    stream.observe(StreamEvent::Connected(t0));
    assert_eq!(stream.observe(StreamEvent::Dropped(t0 + secs(5))).map(|state| state.state), Some(HealthState::Down));
    assert_eq!(stream.observe(StreamEvent::ConnectFailed(t0 + secs(7))), None);
    assert_eq!(stream.tick(t0 + secs(500)), None);
    assert_eq!(stream.observe(StreamEvent::Connected(t0 + secs(501))).map(|state| state.state), Some(HealthState::Ok));
}

#[test]
fn a_connected_stream_with_no_traffic_expected_stays_ok_while_quiet() {
    let t0 = at(secs(100));
    let mut stream = StreamHealth::new(no_windows(), t0);
    stream.observe(StreamEvent::Connected(t0));
    stream.observe(StreamEvent::TrafficExpected { expected: false, at: t0 + secs(1) });
    assert_eq!(stream.tick(t0 + secs(3600)), None);
    assert_eq!(stream.state().state, HealthState::Ok);
    let resumed = stream.observe(StreamEvent::TrafficExpected { expected: true, at: t0 + secs(3600) });
    assert_eq!(resumed, None);
    assert_eq!(stream.tick(t0 + secs(3631)).map(|state| state.state), Some(HealthState::Down));
}

#[test]
fn a_stream_drop_inside_the_window_is_paused_and_a_later_one_is_down() {
    let mut stream = StreamHealth::new(windows_on(MONDAY), clock(7, 40, 0));
    stream.observe(StreamEvent::Connected(clock(7, 40, 0)));
    let paused = stream.observe(StreamEvent::Dropped(clock(7, 50, 1))).unwrap();
    assert_eq!((paused.state, paused.cause, paused.retry_at), (HealthState::Paused, HealthCause::Scheduled, Some(clock(7, 56, 0))));
    assert_eq!(stream.tick(clock(7, 57, 59)), None);
    assert_eq!(stream.tick(clock(7, 58, 0)).map(|state| state.state), Some(HealthState::Down));

    let mut later = StreamHealth::new(windows_on(MONDAY), clock(7, 40, 0));
    later.observe(StreamEvent::Connected(clock(7, 40, 0)));
    assert_eq!(later.observe(StreamEvent::Dropped(clock(9, 0, 0))).map(|state| state.state), Some(HealthState::Down));
}

fn trade(now: Mono) -> TradeHealth {
    TradeHealth::new(Broker::Kiwoom, no_windows(), now)
}

#[test]
fn trade_never_asks_for_a_resend_and_never_holds_an_order_back() {
    let t0 = at(secs(100));
    let mut trade = trade(t0);
    trade.observe(TradeEvent::SessionReady(t0), &mut NoJitter);
    assert_eq!(trade.state().state, HealthState::Ok);
    trade.observe(TradeEvent::Order(Evidence::weak_fault(A, t0 + secs(1))), &mut NoJitter);
    assert_eq!(trade.state().state, HealthState::Ok);
    let down = trade.observe(TradeEvent::Order(Evidence::strong_fault(A, t0 + secs(2))), &mut NoJitter).unwrap();
    assert_eq!(down.state, HealthState::Down);
    assert_eq!(down.retry_at, Some(t0 + secs(32)));
}

#[test]
fn a_trade_that_is_down_recovers_when_an_order_after_the_wait_is_served() {
    let t0 = at(secs(100));
    let mut trade = trade(t0);
    trade.observe(TradeEvent::SessionReady(t0), &mut NoJitter);
    trade.observe(TradeEvent::Order(Evidence::strong_fault(A, t0 + secs(1))), &mut NoJitter);
    assert_eq!(trade.tick(t0 + secs(31)).map(|state| (state.state, state.retry_at)), Some((HealthState::Down, None)));
    let ok = trade.observe(TradeEvent::Order(Evidence::served(A, t0 + secs(32))), &mut NoJitter).unwrap();
    assert_eq!(ok.state, HealthState::Ok);
}

#[test]
fn trade_reads_authentication_and_session_and_nothing_else() {
    let t0 = at(secs(100));
    let mut trade = trade(t0);
    trade.observe(TradeEvent::SessionReady(t0), &mut NoJitter);
    let auth = trade.observe(TradeEvent::AuthRejected(t0 + secs(1)), &mut NoJitter).unwrap();
    assert_eq!((auth.state, auth.cause), (HealthState::Down, HealthCause::Auth));
    let session = trade.observe(TradeEvent::SessionLost(t0 + secs(2)), &mut NoJitter);
    assert_eq!(session, None);
    assert_eq!(trade.observe(TradeEvent::AuthRestored(t0 + secs(3)), &mut NoJitter).map(|state| state.cause), Some(HealthCause::Ours));
    assert_eq!(trade.observe(TradeEvent::SessionReady(t0 + secs(4)), &mut NoJitter).map(|state| state.state), Some(HealthState::Ok));
}

#[test]
fn the_older_machine_keeps_its_behaviour_for_the_callers_that_still_use_it() {
    let t0 = Mono::ZERO;
    let mut health = BrokerHealth::new(Broker::Kiwoom, &REST_POLICY, t0);
    health.observe(HealthSignal::Failed { witness: A, fault: UpstreamFault::Down }, t0);
    assert_eq!(health.observe(HealthSignal::Failed { witness: B, fault: UpstreamFault::Down }, t0), Some(HealthPhase::Outage));
    assert_eq!(health.next_probe_at(), Some(t0 + secs(30)));
}
