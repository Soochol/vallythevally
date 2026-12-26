use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use broker_io::instance::LockError;
use broker_io::kiwoom::token_file::credential_id;
use broker_io::kiwoom::token_watch::{TokenChange, TokenFileWatch};
use broker_io::kiwoom::transport::Transport;
use domain::KstTime;
use market_time::Clock;
use tokio::sync::watch;
use tokio::time::{Instant, sleep};

use super::key_desk::KeyDesk;
use super::report::AlertHandle;
use super::settings::{ReissueRound, ScheduleSettings};
use super::{StageResult, date_number, stoppable};
use crate::keys::ActiveKey;
use crate::protocol::KeyName;
use crate::supervise::journal::{Journal, JournalEvent, journal_path};
use crate::supervise::status::AlertKind;
use crate::supervise::tokens::{Issue, KeyTokens, Renewal};

const REVIVAL_CHECK: Duration = Duration::from_secs(60);
const UNUSABLE_BELOW_SECS: i64 = 10 * 60;
const LOCK_RETRY: Duration = Duration::from_secs(1);
const LOCK_PATIENCE: Duration = Duration::from_secs(10 * 60);

pub(super) struct TokenRotation {
    pub(super) keys: Vec<ActiveKey>,
    pub(super) desk: KeyDesk,
    pub(super) transport: Arc<dyn Transport>,
    pub(super) clock: Clock,
    pub(super) schedule: ScheduleSettings,
    pub(super) data_dir: PathBuf,
    pub(super) alerts: AlertHandle,
}

fn failure_of(renewal: &Renewal) -> Option<String> {
    let revoke = renewal.revoke_failure.as_ref().map(|error| format!("토큰을 폐기하지 못했습니다: {error}"));
    let issue = match &renewal.issue {
        Issue::Issued(_) => None,
        Issue::Halted(halted) => Some(format!("토큰을 받을 수 없습니다: {}", halted.text)),
        Issue::Retry(_) => Some("토큰을 받지 못했습니다".to_owned()),
        Issue::UpstreamDown(_) => Some("토큰을 받지 못했습니다: 발급 원천이 응답하지 않습니다".to_owned()),
    };
    let reasons: Vec<String> = [revoke, issue].into_iter().flatten().collect();
    (!reasons.is_empty()).then(|| reasons.join(". "))
}

impl TokenRotation {
    pub(super) async fn run(self, mut shutdown: watch::Receiver<bool>) {
        let _ = self.serve(&mut shutdown).await;
    }

    async fn serve(&self, shutdown: &mut watch::Receiver<bool>) -> StageResult<()> {
        let mut finished_round = None;
        let mut halted = BTreeSet::new();
        loop {
            let due = self.schedule.reissue_round_at(self.clock.now()).filter(|round| finished_round != Some(round.starts));
            if let Some(round) = due {
                self.run_round(round, shutdown).await?;
                finished_round = Some(round.starts);
                halted.clear();
                continue;
            }
            let revive_at = self.revive_one(&mut halted).await;
            let until = revive_at.min(self.schedule.next_reissue_after(self.clock.now()));
            stoppable(shutdown, self.clock.sleep_until(until)).await?;
        }
    }

    async fn run_round(&self, round: ReissueRound, shutdown: &mut watch::Receiver<bool>) -> StageResult<()> {
        let mut last_started: Option<Instant> = None;
        let (lacking, holding): (Vec<&ActiveKey>, Vec<&ActiveKey>) = self.keys.iter().partition(|key| self.lacks_token(key));
        for key in lacking.into_iter().chain(holding) {
            let name = &key.identity.name;
            let lock_deadline = Instant::now() + LOCK_PATIENCE;
            loop {
                let seat = stoppable(shutdown, self.desk.reserve(name)).await?;
                if self.clock.now() >= round.closes {
                    return Ok(());
                }
                let tokens = match self.open(key) {
                    Ok(tokens) => tokens,
                    Err(LockError::Held { .. }) if Instant::now() < lock_deadline => {
                        drop(seat);
                        stoppable(shutdown, sleep(LOCK_RETRY)).await?;
                        continue;
                    }
                    Err(error) => {
                        self.alert(name, round, &format!("잠금을 잡지 못했습니다: {error}"));
                        return Ok(());
                    }
                };
                if let Some(halted) = tokens.halted() {
                    self.alert(name, round, &format!("멈춘 키라 건너뜁니다: {}", halted.text));
                    break;
                }
                if tokens.issued_since(round.starts) {
                    break;
                }
                let spacing_left = last_started.map_or(Duration::ZERO, |at| (at + self.schedule.reissue_spacing).saturating_duration_since(Instant::now()));
                let wait = spacing_left.max(tokens.wait_before_issue());
                if !wait.is_zero() {
                    drop((tokens, seat));
                    stoppable(shutdown, sleep(wait)).await?;
                    continue;
                }
                last_started = Some(Instant::now());
                let renewal = tokens.renew().await;
                self.record(name, &renewal.issue);
                if let Some(reason) = failure_of(&renewal) {
                    self.alert(name, round, &format!("{reason}. 이번 재발급은 여기서 멈춥니다"));
                    return Ok(());
                }
                break;
            }
        }
        Ok(())
    }

    async fn revive_one(&self, halted: &mut BTreeSet<KeyName>) -> KstTime {
        let now = self.clock.now();
        let mut next = now.plus_secs(REVIVAL_CHECK.as_secs() as i64);
        for key in self.keys_to_revive(halted) {
            let name = &key.identity.name;
            let Some(_seat) = self.desk.try_reserve(name) else { continue };
            let tokens = match self.open(key) {
                Ok(tokens) => tokens,
                Err(error) => {
                    tracing::warn!(key = %name, %error, "잠금을 잡지 못해 토큰을 되살리지 않습니다");
                    continue;
                }
            };
            if tokens.halted().is_some() {
                halted.insert(name.clone());
                continue;
            }
            let wait = tokens.wait_before_issue();
            if !wait.is_zero() {
                next = next.min(now.plus_secs(wait.as_secs() as i64));
                continue;
            }
            let Renewal { revoke_failure, issue } = tokens.renew().await;
            self.record(name, &issue);
            if let Some(error) = revoke_failure {
                tracing::warn!(key = %name, %error, "만료가 가까운 토큰을 폐기하지 못했습니다");
            }
            match issue {
                Issue::Issued(_) => tracing::info!(key = %name, "토큰이 없거나 만료가 가까운 키에 토큰을 다시 받았습니다"),
                Issue::Halted(stopped) => {
                    tracing::warn!(key = %name, reason = %stopped.text, "토큰을 받을 수 없어 다음 정기 재발급까지 되살리지 않습니다");
                    halted.insert(name.clone());
                }
                Issue::Retry(_) | Issue::UpstreamDown(_) => tracing::warn!(key = %name, "토큰을 되살리지 못했습니다"),
            }
            return self.clock.now().plus_secs(self.schedule.reissue_spacing.as_secs().max(1) as i64);
        }
        next
    }

    fn open(&self, key: &ActiveKey) -> Result<KeyTokens, LockError> {
        KeyTokens::open(key, self.transport.clone(), self.clock.clone())
    }

    fn keys_to_revive(&self, halted: &BTreeSet<KeyName>) -> Vec<&ActiveKey> {
        let (lacking, holding): (Vec<&ActiveKey>, Vec<&ActiveKey>) = self.keys.iter().filter(|key| !halted.contains(&key.identity.name)).partition(|key| self.lacks_token(key));
        if !lacking.is_empty() {
            return lacking;
        }
        let one_pass = self.schedule.reissue_spacing * self.keys.len() as u32;
        let ahead = UNUSABLE_BELOW_SECS + (2 * REVIVAL_CHECK + one_pass).as_secs() as i64;
        holding.into_iter().filter(|key| self.expires_within(key, ahead)).collect()
    }

    fn lacks_token(&self, key: &ActiveKey) -> bool {
        self.expires_within(key, UNUSABLE_BELOW_SECS)
    }

    fn expires_within(&self, key: &ActiveKey, secs: i64) -> bool {
        let mut file = TokenFileWatch::new(key.token_path.clone(), credential_id(key.app_key.expose()));
        match file.poll() {
            Ok(TokenChange::Replaced(Some(token))) => token.expires_at.unix() - self.clock.now().unix() < secs,
            _ => true,
        }
    }

    fn alert(&self, key: &KeyName, round: ReissueRound, reason: &str) {
        let starts = round.starts.kst_time_of_day().secs();
        self.alerts.alert(AlertKind::StageFailed, format!("토큰 재발급 {key}({:02}:{:02} 회차): {reason}", starts / 3600, starts / 60 % 60));
    }

    fn record(&self, key: &KeyName, issue: &Issue) {
        let Issue::Issued(generation) = *issue else { return };
        let now = self.clock.now();
        match Journal::open(journal_path(&self.data_dir, date_number(now.kst_date()))) {
            Ok(mut journal) => journal.append(now, &JournalEvent::TokenIssued { key: key.clone(), generation }),
            Err(error) => tracing::warn!(%key, %error, "사건 기록 파일을 열 수 없어 토큰 발급을 기록하지 않습니다"),
        }
    }
}
