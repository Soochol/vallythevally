use std::process::ExitCode;

pub mod deliver;
pub mod rules;
pub mod schedule;
pub mod watch;

const USAGE: &str = "사용법: collector alert <test|watch> [...]";

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = raw_arguments.split_first() else {
        eprintln!("alert: {USAGE}");
        return ExitCode::from(2);
    };
    match subcommand.as_str() {
        "test" => watch::run_test(rest),
        "watch" => watch::run_watch(rest),
        unknown => {
            eprintln!("alert: 알 수 없는 하위 명령입니다: {unknown}. {USAGE}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::future::Future;
    use std::os::unix::fs::PermissionsExt;
    use std::pin::Pin;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use crate::keys::KeyRole;
    use crate::protocol::{KeyName, SourcePhase};
    use crate::supervise::{DaemonStatus, DayPhase, KeyState, KeyStatus, ObservationDay, ObservationVerdict, RestProgress};
    use domain::KstDate;
    use market_time::{Clock, kst};
    use tokio::sync::watch;

    use super::deliver::{AlertDeliverer, DELIVERY_TIMEOUT, spawn_delivery};
    use super::rules::{AlertThresholds, OpsAlertEvaluator, OpsAlertKind, SessionSnapshot};
    use super::watch::{run_test_with_env, watch_loop};

    fn live_snapshot(receiving: usize, total: usize, upstream: Option<SourcePhase>, lanes_down: usize) -> SessionSnapshot {
        SessionSnapshot {
            phase: DayPhase::Collecting,
            observation: Some(ObservationVerdict::Observed),
            collecting_total: total,
            collecting_receiving_frames: receiving,
            upstream_phase: upstream,
            lanes_down,
        }
    }

    fn assert_neutral_and_secret_free(text: &str) {
        let lower = text.to_ascii_lowercase();
        for forbidden in ["키움", "한투", "한국투자", "점검", "kiwoom", "kis", "bot_token", "auth_key"] {
            assert!(!lower.contains(forbidden), "금지어 '{forbidden}'가 알림 본문에 포함됨: {text}");
        }
        assert!(text.starts_with("[시세 수신]"), "출처 머리표시 누락: {text}");
    }

    #[test]
    fn market_hours_frame_halt_fires_once_dedups_and_recovers_once() {
        let day = KstDate::new(2026, 11, 20).unwrap();
        let mut eval = OpsAlertEvaluator::new(AlertThresholds { halt_duration_secs: 180, halt_ratio: 1.0, emit_upstream: false });

        assert!(eval.evaluate(kst(day, 9, 10, 0), &live_snapshot(3, 3, None, 0)).is_empty());
        assert!(eval.evaluate(kst(day, 9, 11, 0), &live_snapshot(0, 3, None, 0)).is_empty());
        assert!(eval.evaluate(kst(day, 9, 13, 59), &live_snapshot(0, 3, None, 0)).is_empty());

        let fired = eval.evaluate(kst(day, 9, 14, 0), &live_snapshot(0, 3, None, 0));
        assert_eq!(fired.len(), 1);
        assert!(matches!(fired[0], OpsAlertKind::RealtimeHalted { stalled_minutes: 3, receiving: 0, total: 3, .. }));
        assert_neutral_and_secret_free(&fired[0].format_message(kst(day, 9, 14, 0)));

        assert!(eval.evaluate(kst(day, 9, 15, 0), &live_snapshot(0, 3, None, 0)).is_empty());
        assert!(eval.evaluate(kst(day, 9, 20, 0), &live_snapshot(0, 3, None, 0)).is_empty());

        let recovered = eval.evaluate(kst(day, 9, 21, 0), &live_snapshot(3, 3, None, 0));
        assert_eq!(recovered.len(), 1);
        assert!(matches!(recovered[0], OpsAlertKind::RealtimeRecovered { receiving: 3, total: 3 }));
        assert_neutral_and_secret_free(&recovered[0].format_message(kst(day, 9, 21, 0)));

        assert!(eval.evaluate(kst(day, 9, 22, 0), &live_snapshot(3, 3, None, 0)).is_empty());
    }

    #[test]
    fn off_hours_and_scheduled_disconnect_windows_never_fire() {
        let weekday = KstDate::new(2026, 11, 20).unwrap();
        let saturday = KstDate::new(2026, 11, 21).unwrap();
        let sunday = KstDate::new(2026, 11, 22).unwrap();
        let mut eval = OpsAlertEvaluator::new(AlertThresholds { halt_duration_secs: 60, halt_ratio: 1.0, emit_upstream: true });

        let quiet_cases = [
            (kst(weekday, 7, 50, 0), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(weekday, 7, 54, 59), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(saturday, 7, 52, 0), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(sunday, 5, 0, 0), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(sunday, 5, 14, 59), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(weekday, 8, 55, 0), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (kst(weekday, 15, 31, 0), live_snapshot(0, 3, Some(SourcePhase::Outage), 2)),
            (
                kst(weekday, 10, 0, 0),
                SessionSnapshot { phase: DayPhase::OffHours, observation: Some(ObservationVerdict::Observed), collecting_total: 3, collecting_receiving_frames: 0, upstream_phase: Some(SourcePhase::Outage), lanes_down: 2 },
            ),
            (
                kst(weekday, 10, 5, 0),
                SessionSnapshot { phase: DayPhase::Collecting, observation: Some(ObservationVerdict::NotObserved), collecting_total: 3, collecting_receiving_frames: 0, upstream_phase: Some(SourcePhase::Outage), lanes_down: 2 },
            ),
        ];

        for (at, snap) in quiet_cases {
            assert!(eval.evaluate(at, &snap).is_empty(), "조용한 구간({at})에는 울리면 안 된다");
        }
    }

    #[test]
    fn upstream_phase_flapping_fires_once_on_outage_and_once_on_recovery() {
        let day = KstDate::new(2026, 11, 20).unwrap();
        let mut eval = OpsAlertEvaluator::new(AlertThresholds { halt_duration_secs: 180, halt_ratio: 1.0, emit_upstream: true });

        assert!(eval.evaluate(kst(day, 10, 0, 0), &live_snapshot(3, 3, Some(SourcePhase::Up), 0)).is_empty());
        assert!(eval.evaluate(kst(day, 10, 0, 15), &live_snapshot(3, 3, Some(SourcePhase::Suspect), 1)).is_empty());

        let down = eval.evaluate(kst(day, 10, 0, 30), &live_snapshot(3, 3, Some(SourcePhase::Outage), 2));
        assert_eq!(down, vec![OpsAlertKind::UpstreamDown { lanes_down: 2 }]);
        assert_neutral_and_secret_free(&down[0].format_message(kst(day, 10, 0, 30)));

        for (sec, phase) in [
            (45, SourcePhase::Outage),
            (60, SourcePhase::Probing),
            (75, SourcePhase::Recovering),
            (90, SourcePhase::Outage),
            (105, SourcePhase::Suspect),
            (120, SourcePhase::Outage),
        ] {
            let at = kst(day, 10, 0, 30).plus_secs(sec);
            assert!(eval.evaluate(at, &live_snapshot(3, 3, Some(phase), 2)).is_empty(), "깜빡임({phase:?})에 다시 울리면 안 된다");
        }

        let up = eval.evaluate(kst(day, 10, 5, 0), &live_snapshot(3, 3, Some(SourcePhase::Up), 0));
        assert_eq!(up, vec![OpsAlertKind::UpstreamRecovered]);
        assert_neutral_and_secret_free(&up[0].format_message(kst(day, 10, 5, 0)));

        assert!(eval.evaluate(kst(day, 10, 6, 0), &live_snapshot(3, 3, Some(SourcePhase::Up), 0)).is_empty());
    }

    struct SlowDeliverer {
        delay: Duration,
        calls: Mutex<Vec<String>>,
    }

    impl AlertDeliverer for SlowDeliverer {
        fn deliver(&self, message: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>> {
            let owned = message.to_owned();
            let delay = self.delay;
            Box::pin(async move {
                self.calls.lock().unwrap().push(owned);
                tokio::time::sleep(delay).await;
                Ok(())
            })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn slow_delivery_over_five_seconds_does_not_block_watch_loop() {
        let deliverer = Arc::new(SlowDeliverer { delay: Duration::from_secs(10), calls: Mutex::new(Vec::new()) });
        let day = KstDate::new(2026, 11, 20).unwrap();
        let clock = Clock::fake(kst(day, 10, 0, 0));
        let (stop_tx, stop_rx) = watch::channel(false);

        let started = Instant::now();
        let handle = spawn_delivery(deliverer.clone(), "[시세 수신] 테스트".to_owned(), DELIVERY_TIMEOUT);
        assert!(started.elapsed() < Duration::from_millis(50));

        tokio::time::advance(Duration::from_secs(6)).await;
        handle.await.unwrap();
        assert_eq!(deliverer.calls.lock().unwrap().len(), 1);

        let polls = Arc::new(Mutex::new(0usize));
        let polls_clone = polls.clone();
        let stop_tx_loop = stop_tx.clone();
        let loop_task = tokio::spawn(watch_loop(
            clock.clone(),
            Duration::from_secs(10),
            AlertThresholds { halt_duration_secs: 180, halt_ratio: 1.0, emit_upstream: true },
            move || {
                let mut count = polls_clone.lock().unwrap();
                *count += 1;
                if *count >= 2 {
                    let _ = stop_tx_loop.send(true);
                }
                Box::pin(async { Some(live_snapshot(3, 3, Some(SourcePhase::Outage), 1)) })
            },
            deliverer.clone(),
            stop_rx,
        ));
        tokio::time::advance(Duration::from_secs(15)).await;
        clock.jump(15);
        tokio::time::advance(Duration::from_secs(1)).await;
        loop_task.await.unwrap();
        assert!(*polls.lock().unwrap() >= 2);
    }

    #[test]
    fn test_command_delivers_through_fake_sender_without_real_telegram() {
        let tmp = tempfile::tempdir().unwrap();
        let out_file = tmp.path().join("delivered.txt");
        let sender = tmp.path().join("fake-sender");
        std::fs::write(&sender, format!("#!/bin/sh\nprintf '%s' \"$1\" > \"{}\"\nexit 0\n", out_file.display())).unwrap();
        std::fs::set_permissions(&sender, std::fs::Permissions::from_mode(0o755)).unwrap();

        let args = vec!["--sender".into(), sender.to_string_lossy().into_owned()];
        let code = run_test_with_env(&args, &BTreeMap::new());
        assert_eq!(code, std::process::ExitCode::SUCCESS);
        let delivered = std::fs::read_to_string(&out_file).unwrap();
        assert_neutral_and_secret_free(&delivered);

        let failing = tmp.path().join("failing-sender");
        std::fs::write(&failing, "#!/bin/sh\necho '전송 오류' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&failing, std::fs::Permissions::from_mode(0o755)).unwrap();
        let fail_args = vec!["--sender".into(), failing.to_string_lossy().into_owned()];
        assert_eq!(run_test_with_env(&fail_args, &BTreeMap::new()), std::process::ExitCode::FAILURE);
    }

    fn key_status(name: &str, role: KeyRole, state: KeyState, stocks: usize, rate: Option<f64>) -> KeyStatus {
        KeyStatus {
            name: KeyName::parse(name).unwrap(),
            app_key_hash_prefix: "12345678".to_owned(),
            role,
            state,
            stocks,
            messages_per_second: rate,
            register_failures: 0,
            restarts: 0,
            rest: RestProgress::default(),
            usage: None,
            hub_connected: false,
            hub_sent: 0,
            hub_dropped: 0,
            hub_dropped_idle: 0,
            quote_lag: Vec::new(),
        }
    }

    #[test]
    fn spare_key_after_handoff_is_counted_and_idle_spare_is_ignored() {
        let mut status = DaemonStatus {
            phase: DayPhase::Collecting,
            observation_day: Some(ObservationDay { verdict: ObservationVerdict::Observed, reasons: vec![] }),
            keys: vec![
                key_status("collect-01", KeyRole::Collecting, KeyState::HandedOff, 0, None),
                key_status("spare-01", KeyRole::Spare, KeyState::Receiving, 120, Some(12.5)),
                key_status("spare-02", KeyRole::Spare, KeyState::Waiting, 0, None),
                key_status("rest-01", KeyRole::Rest, KeyState::Receiving, 0, Some(1.0)),
            ],
            ..DaemonStatus::default()
        };
        let active = SessionSnapshot::from_daemon_status(&status);
        assert_eq!((active.collecting_total, active.collecting_receiving_frames), (1, 1));

        status.keys[1].state = KeyState::Disconnected;
        status.keys[1].messages_per_second = Some(0.0);
        let stalled = SessionSnapshot::from_daemon_status(&status);
        assert_eq!((stalled.collecting_total, stalled.collecting_receiving_frames), (1, 0));

        let day = KstDate::new(2026, 11, 20).unwrap();
        let mut eval = OpsAlertEvaluator::new(AlertThresholds { halt_duration_secs: 180, halt_ratio: 1.0, emit_upstream: false });
        assert!(eval.evaluate(kst(day, 10, 0, 0), &stalled).is_empty());
        let fired = eval.evaluate(kst(day, 10, 3, 0), &stalled);
        assert_eq!(fired.len(), 1);
        assert!(matches!(fired[0], OpsAlertKind::RealtimeHalted { receiving: 0, total: 1, .. }));
    }

    #[test]
    fn quiet_window_resets_realtime_and_upstream_alert_state_for_next_trading_day() {
        let day1 = KstDate::new(2026, 11, 20).unwrap();
        let day2 = KstDate::new(2026, 11, 23).unwrap();
        let mut eval = OpsAlertEvaluator::new(AlertThresholds { halt_duration_secs: 180, halt_ratio: 1.0, emit_upstream: true });

        assert!(eval.evaluate(kst(day1, 14, 50, 0), &live_snapshot(0, 2, Some(SourcePhase::Outage), 1)).len() == 1);
        let day1_halt = eval.evaluate(kst(day1, 14, 53, 0), &live_snapshot(0, 2, Some(SourcePhase::Outage), 1));
        assert!(matches!(day1_halt.as_slice(), [OpsAlertKind::RealtimeHalted { .. }]));

        assert!(eval.evaluate(kst(day1, 15, 35, 0), &live_snapshot(0, 2, Some(SourcePhase::Outage), 1)).is_empty());

        let day2_open = eval.evaluate(kst(day2, 9, 0, 0), &live_snapshot(2, 2, Some(SourcePhase::Up), 0));
        assert!(day2_open.is_empty(), "전일 경보 상태가 남아 개장 시 허위 회복 알림이 울리면 안 된다: {day2_open:?}");

        let day2_down = eval.evaluate(kst(day2, 9, 5, 0), &live_snapshot(0, 2, Some(SourcePhase::Outage), 2));
        assert_eq!(day2_down, vec![OpsAlertKind::UpstreamDown { lanes_down: 2 }]);
        let day2_halt = eval.evaluate(kst(day2, 9, 8, 0), &live_snapshot(0, 2, Some(SourcePhase::Outage), 2));
        assert!(matches!(day2_halt.as_slice(), [OpsAlertKind::RealtimeHalted { .. }]));
    }
}
