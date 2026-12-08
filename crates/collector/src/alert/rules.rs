use collector::keys::KeyRole;
use collector::protocol::SourcePhase;
use collector::supervise::{DaemonStatus, DayPhase, KeyState, ObservationVerdict};
use domain::KstTime;

use super::schedule::is_quiet_window;

pub const DEFAULT_HALT_SECS: i64 = 180;
pub const DEFAULT_HALT_RATIO: f64 = 1.0;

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
                    "[수집기] 실시간 시세가 {stalled_minutes}분째 들어오지 않습니다 | 수신 세션 {receiving}/{total} | 마지막 프레임 {last} | 시각 {now}"
                )
            }
            OpsAlertKind::RealtimeRecovered { receiving, total } => {
                format!("[수집기] 실시간 시세가 회복됐습니다 | 수신 세션 {receiving}/{total} | 시각 {now}")
            }
            OpsAlertKind::UpstreamDown { lanes_down } => {
                format!("[수집기] 시세 원천이 응답하지 않습니다 | 중단 차선 {lanes_down}개 | 시각 {now}")
            }
            OpsAlertKind::UpstreamRecovered => {
                format!("[수집기] 시세 원천이 회복됐습니다 | 시각 {now}")
            }
        }
    }
}

pub struct OpsAlertEvaluator {
    thresholds: AlertThresholds,
    stalled_since: Option<KstTime>,
    last_frame_at: Option<KstTime>,
    realtime_alerted: bool,
    upstream_outage_active: bool,
}

impl OpsAlertEvaluator {
    pub fn new(thresholds: AlertThresholds) -> Self {
        Self {
            thresholds,
            stalled_since: None,
            last_frame_at: None,
            realtime_alerted: false,
            upstream_outage_active: false,
        }
    }

    pub fn evaluate(&mut self, now: KstTime, snapshot: &SessionSnapshot) -> Vec<OpsAlertKind> {
        if snapshot.collecting_receiving_frames > 0 {
            self.last_frame_at = Some(now);
        }
        if is_quiet_window(now, snapshot.phase, snapshot.observation) {
            self.stalled_since = None;
            self.realtime_alerted = false;
            self.upstream_outage_active = false;
            return Vec::new();
        }

        let mut alerts = Vec::new();

        if snapshot.collecting_total > 0 {
            let stalled_count = snapshot.collecting_total.saturating_sub(snapshot.collecting_receiving_frames);
            let ratio = stalled_count as f64 / snapshot.collecting_total as f64;
            if ratio >= self.thresholds.halt_ratio {
                let since = *self.stalled_since.get_or_insert(now);
                let elapsed = now.unix().saturating_sub(since.unix());
                if !self.realtime_alerted && elapsed >= self.thresholds.halt_duration_secs {
                    self.realtime_alerted = true;
                    alerts.push(OpsAlertKind::RealtimeHalted {
                        stalled_minutes: (elapsed / 60).max(1),
                        receiving: snapshot.collecting_receiving_frames,
                        total: snapshot.collecting_total,
                        last_frame_at: self.last_frame_at,
                    });
                }
            } else {
                self.stalled_since = None;
                if self.realtime_alerted {
                    self.realtime_alerted = false;
                    alerts.push(OpsAlertKind::RealtimeRecovered {
                        receiving: snapshot.collecting_receiving_frames,
                        total: snapshot.collecting_total,
                    });
                }
            }
        }

        if self.thresholds.emit_upstream {
            match snapshot.upstream_phase {
                Some(SourcePhase::Outage) if !self.upstream_outage_active => {
                    self.upstream_outage_active = true;
                    alerts.push(OpsAlertKind::UpstreamDown { lanes_down: snapshot.lanes_down });
                }
                Some(SourcePhase::Up) if self.upstream_outage_active => {
                    self.upstream_outage_active = false;
                    alerts.push(OpsAlertKind::UpstreamRecovered);
                }
                _ => {}
            }
        }

        alerts
    }
}
