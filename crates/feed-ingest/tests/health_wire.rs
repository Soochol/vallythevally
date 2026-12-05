use std::sync::Arc;

use contract::Broker;
use domain::{KstDate, KstTime, Weekday};
use feed_ingest::health_wire::{MinuteDemand, WireConfig, WireReport, in_session_hours, spawn};
use feed_ingest::{DemandSample, HandoverOutcome, IngestCommand, KeyName, LaneState, SessionSignal};
use server::clock::{Clock, kst};
use server::market_source::health::HealthPhase;
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, sleep};

fn monday() -> KstDate {
    KstDate::new(2026, 12, 7).unwrap()
}

fn weekdays(date: KstDate) -> bool {
    !matches!(date.weekday(), Weekday::Sat | Weekday::Sun)
}

struct Rig {
    signals: mpsc::Sender<SessionSignal>,
    outcomes: mpsc::Sender<HandoverOutcome>,
    commands: mpsc::Receiver<IngestCommand>,
    report: watch::Receiver<WireReport>,
}

fn rig(at: KstTime) -> Rig {
    let (signals, signal_rx) = mpsc::channel(64);
    let (outcomes, outcome_rx) = mpsc::channel(8);
    let (command_tx, commands) = mpsc::channel(64);
    let (report, _task) = spawn(WireConfig::new(Clock::fake(at), Arc::new(weekdays)), signal_rx, outcome_rx, command_tx);
    Rig { signals, outcomes, commands, report }
}

impl Rig {
    async fn lane(&self, broker: Broker, name: &str, standby: bool, state: LaneState) {
        self.signals.send(SessionSignal::Lane { broker, key: KeyName(name.into()), standby, state }).await.unwrap();
        sleep(Duration::from_millis(1)).await;
    }

    fn commands(&mut self) -> Vec<IngestCommand> {
        std::iter::from_fn(|| self.commands.try_recv().ok()).collect()
    }

    fn phases(&mut self, broker: Broker) -> Vec<HealthPhase> {
        self.commands()
            .into_iter()
            .filter_map(|command| match command {
                IngestCommand::Health { broker: seen, phase } if seen == broker => Some(phase),
                _ => None,
            })
            .collect()
    }
}

fn at(h: u32, m: u32, s: u32) -> KstTime {
    kst(monday(), h, m, s)
}

#[test]
fn session_hours_are_trading_days_from_0750_until_2000() {
    let day = |hms: (u32, u32, u32)| in_session_hours(at(hms.0, hms.1, hms.2), &weekdays);
    assert!(!day((7, 49, 59)));
    assert!(day((7, 50, 0)));
    assert!(day((19, 59, 59)));
    assert!(!day((20, 0, 0)));
    assert!(!in_session_hours(kst(KstDate::new(2026, 12, 5).unwrap(), 10, 0, 0), &weekdays));
}

#[tokio::test(start_paused = true)]
async fn one_lane_down_for_twenty_seconds_or_two_lanes_down_at_once_declare_an_outage() {
    let mut rig = rig(at(10, 0, 0));
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Up).await;
    rig.lane(Broker::Kiwoom, "live-2", false, LaneState::Up).await;
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![HealthPhase::Suspect]);
    sleep(Duration::from_secs(10)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![]);
    sleep(Duration::from_secs(12)).await;
    assert_eq!(rig.phases(Broker::Kiwoom).first(), Some(&HealthPhase::Outage));

    let mut quick = self::rig(at(10, 0, 0));
    quick.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    quick.lane(Broker::Kiwoom, "live-2", false, LaneState::Down).await;
    assert_eq!(quick.phases(Broker::Kiwoom), vec![HealthPhase::Suspect, HealthPhase::Outage]);
}

#[tokio::test(start_paused = true)]
async fn a_short_disconnect_that_comes_back_never_leaves_suspect() {
    let mut rig = rig(at(10, 0, 0));
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    sleep(Duration::from_secs(8)).await;
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Up).await;
    sleep(Duration::from_secs(60)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![HealthPhase::Suspect, HealthPhase::Up]);
}

#[tokio::test(start_paused = true)]
async fn recovery_waits_for_two_quiet_minutes_then_a_completed_handover_and_the_minimum_dwell() {
    let mut rig = rig(at(10, 0, 0));
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    rig.lane(Broker::Kiwoom, "live-2", false, LaneState::Down).await;
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Up).await;
    rig.lane(Broker::Kiwoom, "live-2", false, LaneState::Up).await;
    sleep(Duration::from_secs(10)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![HealthPhase::Suspect, HealthPhase::Outage, HealthPhase::Probing]);
    sleep(Duration::from_secs(110)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![], "안정 시간이 차기 전에는 복귀하지 않는다");
    sleep(Duration::from_secs(15)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![HealthPhase::Recovering]);
    rig.outcomes.send(HandoverOutcome::Completed(Broker::Kiwoom)).await.unwrap();
    sleep(Duration::from_secs(60)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![], "최소 체류 5분 전에는 Up이 되지 않는다");
    sleep(Duration::from_secs(180)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![HealthPhase::Up]);
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_handover_sends_the_broker_back_to_outage() {
    let mut rig = rig(at(10, 0, 0));
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    rig.lane(Broker::Kiwoom, "live-2", false, LaneState::Down).await;
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Up).await;
    sleep(Duration::from_secs(140)).await;
    assert_eq!(rig.phases(Broker::Kiwoom).last(), Some(&HealthPhase::Recovering));
    rig.outcomes.send(HandoverOutcome::TimedOut(Broker::Kiwoom)).await.unwrap();
    sleep(Duration::from_secs(2)).await;
    assert_eq!(rig.phases(Broker::Kiwoom).first(), Some(&HealthPhase::Outage));
}

#[tokio::test(start_paused = true)]
async fn standby_sessions_open_at_0750_and_close_at_2000() {
    let mut rig = rig(at(7, 49, 50));
    assert!(!rig.report.borrow().standby_open);
    sleep(Duration::from_secs(15)).await;
    assert_eq!(rig.commands(), vec![IngestCommand::StandbyHours { open: true }]);
    assert!(rig.report.borrow().standby_open);
    sleep(Duration::from_secs(12 * 3600 + 10 * 60)).await;
    assert_eq!(rig.commands(), vec![IngestCommand::StandbyHours { open: false }]);
}

#[tokio::test(start_paused = true)]
async fn nothing_is_judged_outside_session_hours_and_open_re_asserts_lanes_that_are_still_down() {
    let mut rig = rig(at(7, 40, 0));
    rig.lane(Broker::Kiwoom, "live-1", false, LaneState::Down).await;
    rig.lane(Broker::Kis, "kis-1", true, LaneState::Down).await;
    sleep(Duration::from_secs(300)).await;
    assert_eq!(rig.phases(Broker::Kiwoom), vec![], "장 시간 밖의 끊김은 판정하지 않는다");
    sleep(Duration::from_secs(300)).await;
    let phases = rig.phases(Broker::Kiwoom);
    assert_eq!(phases.first(), Some(&HealthPhase::Suspect), "장이 열릴 때 아직 끊긴 키를 다시 알린다");
    assert_eq!(rig.phases(Broker::Kis), vec![], "닫혀 있던 대기 키의 신호는 버린다");
}

#[tokio::test(start_paused = true)]
async fn a_silent_canary_for_a_minute_marks_the_standby_broker_down_and_a_seen_canary_resets_the_clock() {
    let mut rig = rig(at(10, 0, 0));
    rig.lane(Broker::Kis, "kis-1", true, LaneState::Up).await;
    sleep(Duration::from_secs(50)).await;
    rig.signals.send(SessionSignal::CanarySeen).await.unwrap();
    sleep(Duration::from_secs(55)).await;
    assert_eq!(rig.phases(Broker::Kis), vec![], "본 지 55초 만에는 아직 조용한 게 아니다");
    sleep(Duration::from_secs(10)).await;
    assert_eq!(rig.phases(Broker::Kis), vec![HealthPhase::Suspect]);
    sleep(Duration::from_secs(25)).await;
    assert_eq!(rig.phases(Broker::Kis), vec![HealthPhase::Outage]);
    assert!(rig.report.borrow().canary_quiet_secs.is_some_and(|quiet| quiet >= 60));
}

#[tokio::test(start_paused = true)]
async fn the_report_lists_both_brokers_and_keeps_peak_demand_per_minute() {
    let rig = rig(at(10, 0, 30));
    for (keys, symbols, kis_seats) in [(5, 3, 4), (7, 2, 3)] {
        rig.signals.send(SessionSignal::Demand(DemandSample { keys, symbols, kis_seats })).await.unwrap();
    }
    sleep(Duration::from_secs(2)).await;
    sleep(Duration::from_secs(60)).await;
    rig.signals.send(SessionSignal::Demand(DemandSample { keys: 1, symbols: 1, kis_seats: 1 })).await.unwrap();
    sleep(Duration::from_secs(2)).await;
    let report = rig.report.borrow().clone();
    assert_eq!(report.brokers.iter().map(|broker| format!("{:?}", broker.broker)).collect::<Vec<_>>(), vec!["Kiwoom", "Kis"]);
    let first = at(10, 0, 0).unix();
    assert_eq!(
        report.demand,
        vec![
            MinuteDemand { minute_unix: first, peak_keys: 7, peak_symbols: 3, peak_kis_seats: 4 },
            MinuteDemand { minute_unix: first + 60, peak_keys: 1, peak_symbols: 1, peak_kis_seats: 1 }
        ]
    );
}
