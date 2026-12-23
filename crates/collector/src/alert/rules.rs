use crate::keys::KeyRole;
use crate::protocol::SourcePhase;
use crate::supervise::{DaemonStatus, DayPhase, KeyState, ObservationVerdict};
use domain::KstTime;
use server::alert::{AlertCode, AlertEngine, AlertEvent, AlertSource, DispatchKind, Fingerprint, MarketContext, MarketObservation, MarketPhase, PolicyRule};

use super::schedule::is_quiet_window;

pub const DEFAULT_HALT_SECS: i64 = 180;
pub const DEFAULT_HALT_RATIO: f64 = 1.0;
const ALERT_TARGET: &str = "collector";
const WATCHED_CODES: [AlertCode; 2] = [AlertCode::RealtimeHalted, AlertCode::UpstreamOutage];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AlertThresholds {
    pub halt_duration_secs: i64,
    pub halt_ratio: f64,
    pub emit_upstream: bool,
}

impl Default for AlertThresholds {
    fn default() -> Self {
        Self { halt_duration_secs: DEFAULT_HALT_SECS, halt_ratio: DEFAULT_HALT_RATIO, emit_upstream: true }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub phase: DayPhase,
    pub observation: Option<ObservationVerdict>,
    pub collecting_total: usize,
    pub collecting_receiving_frames: usize,
    pub upstream_phase: Option<SourcePhase>,
    pub lanes_down: usize,
}

impl SessionSnapshot {
    pub fn from_daemon_status(status: &DaemonStatus) -> Self {
        let mut collecting_total = 0usize;
        let mut collecting_receiving_frames = 0usize;
        for key in &status.keys {
            let active_collector = match key.role {
                KeyRole::Collecting => key.state != KeyState::HandedOff,
                KeyRole::Spare => key.state != KeyState::HandedOff && (key.stocks > 0 || key.state == KeyState::Receiving),
                KeyRole::Rest => false,
            };
            if !active_collector {
                continue;
            }
            collecting_total += 1;
            if key.state == KeyState::Receiving && key.messages_per_second.is_some_and(|rate| rate > 0.0) {
                collecting_receiving_frames += 1;
            }
        }
        let source = status.query_pool.as_ref().and_then(|pool| pool.source.as_ref());
        Self {
            phase: status.phase,
            observation: status.observation_day.as_ref().map(|day| day.verdict),
            collecting_total,
            collecting_receiving_frames,
            upstream_phase: source.map(|line| line.phase),
            lanes_down: source.map_or(0, |line| usize::from(line.lanes_down)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpsAlertKind {
    RealtimeHalted {
        stalled_minutes: i64,
        receiving: usize,
        total: usize,
        last_frame_at: Option<KstTime>,
    },
    RealtimeRecovered {
        receiving: usize,
        total: usize,
    },
    UpstreamDown {
        lanes_down: usize,
    },
    UpstreamRecovered,
}

impl OpsAlertKind {
    pub fn format_message(&self, now: KstTime) -> String {
        match self {
            OpsAlertKind::RealtimeHalted { stalled_minutes, receiving, total, last_frame_at } => {
                let last = last_frame_at.map_or_else(|| "기록 없음".to_owned(), |at| at.to_string());
                format!(
                    "[시세 수신] 실시간 시세가 {stalled_minutes}분째 들어오지 않습니다 | 수신 세션 {receiving}/{total} | 마지막 프레임 {last} | 시각 {now}"
                )
            }
            OpsAlertKind::RealtimeRecovered { receiving, total } => {
                format!("[시세 수신] 실시간 시세가 회복됐습니다 | 수신 세션 {receiving}/{total} | 시각 {now}")
            }
            OpsAlertKind::UpstreamDown { lanes_down } => {
                format!("[시세 수신] 시세 원천이 응답하지 않습니다 | 중단 차선 {lanes_down}개 | 시각 {now}")
            }
            OpsAlertKind::UpstreamRecovered => {
                format!("[시세 수신] 시세 원천이 회복됐습니다 | 시각 {now}")
            }
        }
    }
}

pub struct OpsAlertEvaluator {
    thresholds: AlertThresholds,
    stalled_since: Option<KstTime>,
    last_frame_at: Option<KstTime>,
    engine: AlertEngine,
}

impl OpsAlertEvaluator {
    pub fn new(thresholds: AlertThresholds) -> Self {
        let halt = PolicyRule { pending_secs: thresholds.halt_duration_secs.max(0) as u64, backoff_secs: &[], escalate_after_secs: None };
        Self { thresholds, stalled_since: None, last_frame_at: None, engine: AlertEngine::new().with_policy(AlertCode::RealtimeHalted, halt) }
    }

    fn judge(&mut self, code: AlertCode, active: bool, now: KstTime) -> Option<DispatchKind> {
        let event = if active {
            AlertEvent::active(AlertSource::Supervise, code, ALERT_TARGET, "", "")
        } else {
            AlertEvent::resolved(AlertSource::Supervise, code, ALERT_TARGET, "", "")
        };
        let date = now.kst_date().yyyymmdd().parse().unwrap_or_default();
        let context = MarketContext::new(date, MarketPhase::Collecting, MarketObservation::Observed);
        self.engine.evaluate(event, context, now).first().map(|dispatch| dispatch.kind)
    }

    pub fn evaluate(&mut self, now: KstTime, snapshot: &SessionSnapshot) -> Vec<OpsAlertKind> {
        if snapshot.collecting_receiving_frames > 0 {
            self.last_frame_at = Some(now);
        }
        if is_quiet_window(now, snapshot.phase, snapshot.observation) {
            self.stalled_since = None;
            for code in WATCHED_CODES {
                self.engine.retire_silently(&Fingerprint::new(AlertSource::Supervise, code, ALERT_TARGET));
            }
            return Vec::new();
        }

        let mut alerts = Vec::new();
        let (receiving, total) = (snapshot.collecting_receiving_frames, snapshot.collecting_total);

        if total > 0 {
            let stalled = total.saturating_sub(receiving) as f64 / total as f64 >= self.thresholds.halt_ratio;
            let since = if stalled { Some(*self.stalled_since.get_or_insert(now)) } else { self.stalled_since.take() };
            match self.judge(AlertCode::RealtimeHalted, stalled, now) {
                Some(DispatchKind::Fired) => {
                    let elapsed = since.map_or(0, |since| now.unix().saturating_sub(since.unix()));
                    alerts.push(OpsAlertKind::RealtimeHalted { stalled_minutes: (elapsed / 60).max(1), receiving, total, last_frame_at: self.last_frame_at });
                }
                Some(DispatchKind::Resolved) => alerts.push(OpsAlertKind::RealtimeRecovered { receiving, total }),
                _ => {}
            }
        }

        if self.thresholds.emit_upstream {
            let outage = match snapshot.upstream_phase {
                Some(SourcePhase::Outage) => Some(true),
                Some(SourcePhase::Up) => Some(false),
                _ => None,
            };
            match outage.and_then(|outage| self.judge(AlertCode::UpstreamOutage, outage, now)) {
                Some(DispatchKind::Fired) => alerts.push(OpsAlertKind::UpstreamDown { lanes_down: snapshot.lanes_down }),
                Some(DispatchKind::Resolved) => alerts.push(OpsAlertKind::UpstreamRecovered),
                _ => {}
            }
        }

        alerts
    }
}
