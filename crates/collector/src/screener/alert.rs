use domain::{KstDate, KstTime, Weekday};
use server::screener::status_file::{CopyStatusFile, DaemonRunState};

use super::schedule::LATE_TARGET_DEADLINE_AT;

pub const FEED_UNAVAILABLE_ALERT_SECS: i64 = 10 * 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenerAlert {
    UpdateFailed(String),
    TargetMissed(KstDate),
    ExportFailed(String),
    FeedUnavailable(String),
}

impl ScreenerAlert {
    pub fn message(&self) -> String {
        match self {
            ScreenerAlert::UpdateFailed(error) => format!("[스크리너] 갱신이 실패했습니다: {error}"),
            ScreenerAlert::TargetMissed(day) => format!("[스크리너] 관측일 {day} 21:00까지 목표일 갱신이 끝나지 않았습니다"),
            ScreenerAlert::ExportFailed(error) => format!("[스크리너] 읽기 전용 사본 내보내기에 실패했습니다: {error}"),
            ScreenerAlert::FeedUnavailable(error) => format!("[스크리너] 조회 풀 소켓에 10분 넘게 닿지 않습니다: {error}"),
        }
    }
}

#[derive(Default)]
pub struct AlertState {
    sent_update_failed: bool,
    sent_missed_day: Option<KstDate>,
    sent_export_failed: bool,
    feed_down_since: Option<KstTime>,
    sent_feed_unavailable: bool,
}

impl AlertState {
    pub fn observe(&mut self, status: &CopyStatusFile, export_error: Option<&str>, now: KstTime) -> Vec<ScreenerAlert> {
        let mut alerts = Vec::new();
        match &status.state {
            DaemonRunState::Failed { error } => {
                if !self.sent_update_failed {
                    self.sent_update_failed = true;
                    alerts.push(ScreenerAlert::UpdateFailed(error.clone()));
                }
                self.feed_down_since = None;
                self.sent_feed_unavailable = false;
            }
            DaemonRunState::FeedUnavailable { error } => {
                let since = *self.feed_down_since.get_or_insert(now);
                if !self.sent_feed_unavailable && now.unix() - since.unix() >= FEED_UNAVAILABLE_ALERT_SECS {
                    self.sent_feed_unavailable = true;
                    alerts.push(ScreenerAlert::FeedUnavailable(error.clone()));
                }
            }
            DaemonRunState::Idle | DaemonRunState::Updating { .. } | DaemonRunState::Paused => {
                self.sent_update_failed = false;
                self.feed_down_since = None;
                self.sent_feed_unavailable = false;
            }
        }
        match export_error {
            Some(error) => {
                if !self.sent_export_failed {
                    self.sent_export_failed = true;
                    alerts.push(ScreenerAlert::ExportFailed(error.to_owned()));
                }
            }
            None => {
                self.sent_export_failed = false;
            }
        }
        let today = now.kst_date();
        let is_weekday = !matches!(today.weekday(), Weekday::Sat | Weekday::Sun);
        if is_weekday && now.kst_time_of_day() >= LATE_TARGET_DEADLINE_AT {
            let target = status.need_day.map_or(today, |need| need.0.max(today));
            let behind = status.last_day.is_none_or(|last| last.0 < target);
            if behind && self.sent_missed_day != Some(today) {
                self.sent_missed_day = Some(today);
                alerts.push(ScreenerAlert::TargetMissed(target));
            }
        }
        alerts
    }
}

#[cfg(test)]
mod tests {
    use domain::{KstDate, KstTime, TimeOfDay};
    use server::api::{KstDate as ApiDate, UnixSeconds};
    use server::screener::status_file::{CopyStatusFile, DaemonRunState, RefetchSummaryStatus, STATUS_FILE_VERSION};

    use super::{AlertState, ScreenerAlert};

    fn kst(y: i32, m: u8, d: u8, hh: u32, mm: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(hh, mm, 0).unwrap())
    }

    fn base_status(state: DaemonRunState, last_day: Option<KstDate>) -> CopyStatusFile {
        CopyStatusFile {
            v: STATUS_FILE_VERSION,
            state,
            last_day: last_day.map(ApiDate),
            need_day: None,
            refetch: RefetchSummaryStatus { pending: 0, full: false },
            last_export: None,
            next_check_at: None,
            copy_path: "/tmp/copy.duckdb".into(),
            heartbeat_at: UnixSeconds(1_793_977_200),
        }
    }

    #[test]
    fn alerts_fire_once_per_transition_and_wait_ten_minutes_for_feed_outage() {
        let d = KstDate::new(2026, 11, 6).unwrap();
        let prev = KstDate::new(2026, 11, 5).unwrap();
        let mut alerts = AlertState::default();

        let failed = base_status(DaemonRunState::Failed { error: "인증 실패".into() }, Some(d));
        let t1 = kst(2026, 11, 6, 16, 0);
        assert_eq!(alerts.observe(&failed, None, t1), vec![ScreenerAlert::UpdateFailed("인증 실패".into())]);
        assert!(alerts.observe(&failed, None, t1).is_empty());

        let down = base_status(DaemonRunState::FeedUnavailable { error: "소켓 없음".into() }, Some(d));
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 0)).is_empty());
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 9)).is_empty());
        assert_eq!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 10)), vec![ScreenerAlert::FeedUnavailable("소켓 없음".into())]);
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 20)).is_empty());

        let behind = base_status(DaemonRunState::Idle, Some(prev));
        assert_eq!(alerts.observe(&behind, Some("디스크 가득"), kst(2026, 11, 6, 21, 5)), vec![
            ScreenerAlert::ExportFailed("디스크 가득".into()),
            ScreenerAlert::TargetMissed(d),
        ]);
        assert!(alerts.observe(&behind, Some("디스크 가득"), kst(2026, 11, 6, 21, 10)).is_empty());
    }
}
