use std::path::PathBuf;

use domain::{KstDate, KstTime};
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
    missed_day_record: Option<PathBuf>,
}

impl AlertState {
    pub fn recorded_in(path: PathBuf) -> Self {
        let sent_missed_day = std::fs::read_to_string(&path).ok().and_then(|text| KstDate::parse_yyyymmdd(text.trim()));
        AlertState { sent_missed_day, missed_day_record: Some(path), ..AlertState::default() }
    }

    fn record_missed_day(&self, day: KstDate) {
        let Some(path) = &self.missed_day_record else { return };
        if let Err(error) = std::fs::write(path, day.yyyymmdd()) {
            tracing::warn!(path = %path.display(), %error, "스크리너 목표일 경보 발송 기록을 쓰지 못했습니다");
        }
    }

    pub fn observe(&mut self, status: &CopyStatusFile, export_error: Option<&str>, now: KstTime, is_trading_day: impl Fn(KstDate) -> bool) -> Vec<ScreenerAlert> {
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
        if now.kst_time_of_day() >= LATE_TARGET_DEADLINE_AT && self.sent_missed_day != Some(today) && is_trading_day(today) {
            let behind = status.last_day.is_none_or(|last| last.0 < today);
            if behind {
                self.sent_missed_day = Some(today);
                self.record_missed_day(today);
                alerts.push(ScreenerAlert::TargetMissed(today));
            }
        }
        alerts
    }
}

#[cfg(test)]
mod tests {
    use domain::{KstDate, KstTime, TimeOfDay};
    use browser_contract::{KstDate as ApiDate, UnixSeconds};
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
        assert_eq!(alerts.observe(&failed, None, t1, |_| true), vec![ScreenerAlert::UpdateFailed("인증 실패".into())]);
        assert!(alerts.observe(&failed, None, t1, |_| true).is_empty());

        let down = base_status(DaemonRunState::FeedUnavailable { error: "소켓 없음".into() }, Some(d));
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 0), |_| true).is_empty());
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 9), |_| true).is_empty());
        assert_eq!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 10), |_| true), vec![ScreenerAlert::FeedUnavailable("소켓 없음".into())]);
        assert!(alerts.observe(&down, None, kst(2026, 11, 6, 17, 20), |_| true).is_empty());

        let behind = base_status(DaemonRunState::Idle, Some(prev));
        assert_eq!(alerts.observe(&behind, Some("디스크 가득"), kst(2026, 11, 6, 21, 5), |_| true), vec![
            ScreenerAlert::ExportFailed("디스크 가득".into()),
            ScreenerAlert::TargetMissed(d),
        ]);
        assert!(alerts.observe(&behind, Some("디스크 가득"), kst(2026, 11, 6, 21, 10), |_| true).is_empty());
    }

    #[test]
    fn no_target_alert_on_a_weekday_market_holiday_and_one_per_trading_day_even_across_restarts() {
        let christmas = KstDate::new(2026, 12, 25).unwrap();
        let eve = KstDate::new(2026, 12, 24).unwrap();
        let behind = base_status(DaemonRunState::Idle, Some(eve));
        let after_deadline = kst(2026, 12, 25, 21, 5);

        let mut on_holiday = AlertState::default();
        assert!(on_holiday.observe(&behind, None, after_deadline, |day| day != christmas).is_empty());

        let dir = tempfile::tempdir().unwrap();
        let record = dir.path().join("missed-day");
        let mut first = AlertState::recorded_in(record.clone());
        assert_eq!(first.observe(&behind, None, after_deadline, |_| true), vec![ScreenerAlert::TargetMissed(christmas)]);
        let mut restarted = AlertState::recorded_in(record);
        assert!(restarted.observe(&behind, None, kst(2026, 12, 25, 21, 30), |_| true).is_empty());
    }
}
