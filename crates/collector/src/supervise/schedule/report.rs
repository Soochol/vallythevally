use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use server::alert::MarketContext;
use market_time::Clock;
use tokio::sync::watch;

use crate::supervise::journal::kst_stamp;
use crate::supervise::telegram::{AlertTelegram, market_observation, market_phase};
use crate::shared::{SharedJobsCheck, SharedJobsState};
use crate::supervise::query::QueryReport;
use crate::supervise::shared::SharedReport;
use crate::supervise::status::{Alert, AlertKind, DaemonStatus, DayPhase, ObservationDay};
use crate::universe::Diff;

const ALERT_LIMIT: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SharedJobsNotice {
    StatusOnly,
    StatusAndTelegram,
}

pub(super) struct Reporter {
    sender: watch::Sender<DaemonStatus>,
    clock: Clock,
    data_dir: PathBuf,
    date: u32,
    phase: DayPhase,
    universe_changes: Option<Diff>,
    observation_day: Option<ObservationDay>,
    own_alerts: Arc<Mutex<Vec<Alert>>>,
    supervised: Option<DaemonStatus>,
    shared: SharedReport,
    shared_jobs: Option<SharedJobsState>,
    shared_jobs_warning: Option<Alert>,
    announced_shared: Vec<Alert>,
    telegram: Option<AlertTelegram>,
    announced_supervised: Vec<Alert>,
    notes_flushed: bool,
    context: watch::Sender<MarketContext>,
}

fn raised(clock: &Clock, kind: AlertKind, message: String) -> Alert {
    tracing::warn!(?kind, %message, "데몬 경보");
    Alert { at: kst_stamp(clock.now()), kind, message }
}

fn lock(alerts: &Mutex<Vec<Alert>>) -> MutexGuard<'_, Vec<Alert>> {
    alerts.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) struct AlertHandle {
    own_alerts: Arc<Mutex<Vec<Alert>>>,
    sender: watch::Sender<DaemonStatus>,
    clock: Clock,
    telegram: Option<AlertTelegram>,
    context: watch::Receiver<MarketContext>,
}

impl AlertHandle {
    pub(super) fn alert(&self, kind: AlertKind, message: String) {
        let alert = raised(&self.clock, kind, message);
        if let Some(telegram) = &self.telegram {
            let ctx = *self.context.borrow();
            telegram.alert(ctx, &alert);
        }
        let mut own_alerts = lock(&self.own_alerts);
        own_alerts.push(alert.clone());
        self.sender.send_modify(|status| status.alerts.push(alert));
    }
}

impl Reporter {
    pub(super) fn new(clock: Clock, data_dir: PathBuf, date: u32) -> Reporter {
        let sender = watch::channel(DaemonStatus { date, phase: DayPhase::OffHours, ..DaemonStatus::default() }).0;
        Reporter { sender, clock, data_dir, date, phase: DayPhase::OffHours, universe_changes: None, observation_day: None, own_alerts: Arc::default(), supervised: None, shared: SharedReport::default(), shared_jobs: None, shared_jobs_warning: None, announced_shared: Vec::new(), telegram: None, announced_supervised: Vec::new(), notes_flushed: false, context: watch::channel(MarketContext::new(date, market_phase(DayPhase::OffHours), market_observation(None))).0 }
    }

    pub(super) fn use_telegram(&mut self, telegram: Option<AlertTelegram>) {
        self.telegram = telegram;
    }

    fn market_context(&self) -> MarketContext {
        MarketContext::new(self.date, market_phase(self.phase), market_observation(self.observation_day.as_ref()))
    }

    pub(super) fn close_day(&self) {
        if let Some(telegram) = &self.telegram {
            let ctx = self.market_context();
            let status = self.sender.borrow().clone();
            telegram.check_disk(&self.data_dir, ctx);
            telegram.close_day(ctx, &status, &self.data_dir);
        }
    }

    pub(super) fn subscribe(&self) -> watch::Receiver<DaemonStatus> {
        self.sender.subscribe()
    }

    pub(super) fn follow_query_pool(&self, mut report: watch::Receiver<QueryReport>) -> tokio::task::JoinHandle<()> {
        let sender = self.sender.clone();
        let telegram = self.telegram.clone();
        let context = self.context.subscribe();
        tokio::spawn(async move {
            loop {
                let latest = Some(report.borrow_and_update().clone());
                if let (Some(telegram), Some(source)) = (&telegram, latest.as_ref().and_then(|latest| latest.source.as_ref())) {
                    let ctx = *context.borrow();
                    telegram.observe_source(ctx, source);
                }
                sender.send_if_modified(|status| std::mem::replace(&mut status.query_pool, latest.clone()) != latest);
                if report.changed().await.is_err() {
                    return;
                }
            }
        })
    }

    pub(super) fn alert_handle(&self) -> AlertHandle {
        AlertHandle { own_alerts: self.own_alerts.clone(), sender: self.sender.clone(), clock: self.clock.clone(), telegram: self.telegram.clone(), context: self.context.subscribe() }
    }

    pub(super) fn begin_day(&mut self, date: u32) {
        self.date = date;
        self.phase = DayPhase::OffHours;
        self.universe_changes = None;
        self.observation_day = None;
        let today = format!("{:04}-{:02}-{:02}", date / 10_000, date / 100 % 100, date % 100);
        lock(&self.own_alerts).retain(|alert| alert.at.starts_with(&today));
        self.supervised = None;
        self.shared = SharedReport::default();
        self.announced_shared.clear();
        self.announced_supervised.clear();
        self.notes_flushed = false;
        self.publish();
        if let Some(telegram) = &self.telegram {
            let ctx = self.market_context();
            telegram.retire_previous_day_incidents(date, &self.data_dir);
            telegram.resolve_pending_crash(ctx);
            telegram.check_disk(&self.data_dir, ctx);
            telegram.tick(ctx);
        }
    }

    pub(super) fn housekeeping(&self) {
        if let Some(telegram) = &self.telegram {
            let ctx = self.market_context();
            telegram.check_disk(&self.data_dir, ctx);
            telegram.tick(ctx);
        }
    }

    pub(super) fn resolve_finalize(&self, date: u32) {
        if let Some(telegram) = &self.telegram {
            telegram.resolve_finalize(self.market_context(), date);
        }
    }

    pub(super) fn current_phase(&self) -> DayPhase {
        self.phase
    }

    pub(super) fn phase(&mut self, phase: DayPhase) {
        self.phase = phase;
        self.publish();
        if let Some(telegram) = &self.telegram {
            let ctx = self.market_context();
            telegram.check_disk(&self.data_dir, ctx);
            telegram.tick(ctx);
        }
    }

    pub(super) fn observation_day(&mut self, observation_day: ObservationDay) {
        self.observation_day = Some(observation_day);
        self.publish();
    }

    pub(super) fn universe_changes(&mut self, diff: Diff) {
        self.universe_changes = Some(diff);
        self.publish();
    }

    pub(super) fn supervised(&mut self, status: DaemonStatus) {
        let ctx = self.market_context();
        if let Some(telegram) = &self.telegram {
            let fresh: Vec<Alert> = status.alerts.iter().filter(|alert| !self.announced_supervised.contains(alert)).cloned().collect();
            for alert in fresh {
                telegram.alert(ctx, &alert);
                self.announced_supervised.push(alert);
            }
            telegram.observe_status(ctx, &status);
            telegram.tick(ctx);
        }
        self.supervised = Some(status);
        self.publish();
        if let Some(telegram) = &self.telegram
            && !self.notes_flushed
        {
            let current = self.sender.borrow().clone();
            telegram.morning_brief(ctx, &current, &self.data_dir);
            self.notes_flushed = true;
        }
    }

    pub(super) fn shared(&mut self, report: SharedReport) {
        let ctx = self.market_context();
        if let Some(telegram) = &self.telegram {
            let fresh: Vec<Alert> = report.alerts.iter().filter(|alert| !self.announced_shared.contains(alert)).cloned().collect();
            for alert in fresh {
                telegram.alert(ctx, &alert);
                self.announced_shared.push(alert);
            }
        }
        self.shared = report;
        self.publish();
    }

    pub(super) fn shared_jobs(&mut self, check: SharedJobsCheck, notice: SharedJobsNotice) {
        self.shared_jobs = Some(check.state);
        self.shared_jobs_warning = check.warning.map(|message| {
            tracing::warn!(%message, "공용 자료 일 꺼짐");
            Alert { at: kst_stamp(self.clock.now()), kind: AlertKind::SharedJobsOff, message }
        });
        if let Some(telegram) = self.telegram.as_ref().filter(|_| notice == SharedJobsNotice::StatusAndTelegram) {
            match &self.shared_jobs_warning {
                Some(warning) => telegram.alert(self.market_context(), warning),
                None => telegram.clear_shared_jobs(self.market_context(), matches!(check.state, SharedJobsState::On { .. })),
            }
        }
        self.publish();
    }

    pub(super) fn alert(&mut self, kind: AlertKind, message: String) {
        let alert = raised(&self.clock, kind, message);
        if let Some(telegram) = &self.telegram {
            telegram.alert(self.market_context(), &alert);
        }
        lock(&self.own_alerts).push(alert);
        self.publish();
    }

    fn publish(&self) {
        let (today, keys, supervised_alerts) = match &self.supervised {
            Some(status) => (status.today, status.keys.clone(), status.alerts.clone()),
            None => Default::default(),
        };
        let mut keys = keys;
        keys.extend(self.shared.keys.iter().cloned());
        let own_alerts = lock(&self.own_alerts);
        let mut alerts = own_alerts.clone();
        alerts.extend(supervised_alerts);
        alerts.extend(self.shared.alerts.iter().cloned());
        alerts.sort_by(|first, second| first.at.cmp(&second.at));
        let kept = ALERT_LIMIT - usize::from(self.shared_jobs_warning.is_some());
        let surplus = alerts.len().saturating_sub(kept);
        alerts.drain(..surplus);
        if let Some(warning) = &self.shared_jobs_warning {
            let position = alerts.partition_point(|alert| alert.at <= warning.at);
            alerts.insert(position, warning.clone());
        }
        let status = DaemonStatus {
            date: self.date,
            phase: self.phase,
            today,
            keys,
            universe_changes: self.universe_changes.clone(),
            observation_day: self.observation_day.clone(),
            alerts,
            shared_jobs: self.shared_jobs,
            query_pool: None,
        };
        self.context.send_replace(self.market_context());
        self.sender.send_if_modified(|current| {
            let status = DaemonStatus { query_pool: current.query_pool.clone(), ..status };
            let changed = *current != status;
            if changed {
                *current = status;
            }
            changed
        });
    }
}

#[cfg(test)]
mod tests {
    use domain::KstDate;
    use market_time::kst;

    use super::*;
    use crate::shared::SharedJobsOff;

    #[tokio::test(start_paused = true)]
    async fn the_shared_jobs_warning_stays_in_alerts_while_off_however_many_alerts_follow() {
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 18).unwrap(), 7, 35, 0));
        let mut reporter = Reporter::new(clock.clone(), PathBuf::from("/nonexistent"), 20261118);
        let status = reporter.subscribe();
        let check = SharedJobsCheck { state: SharedJobsState::Off { reason: SharedJobsOff::NoFile }, warning: Some("키 배정표가 없어 공용 자료 일을 돌리지 않습니다".to_owned()) };
        reporter.shared_jobs(check, SharedJobsNotice::StatusAndTelegram);
        clock.jump(60);
        for index in 0..ALERT_LIMIT {
            reporter.alert(AlertKind::RegisterFailed, format!("collect-01 등록 실패 {index}"));
        }
        let now = status.borrow().clone();
        assert_eq!(now.alerts.len(), ALERT_LIMIT);
        assert_eq!(now.alerts.iter().filter(|alert| alert.kind == AlertKind::SharedJobsOff).count(), 1);
        assert_eq!(now.alerts[0].kind, AlertKind::SharedJobsOff, "시각 순서를 지킨다");
    }
}
