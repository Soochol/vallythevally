use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::KstTime;
use tokio::sync::watch;

use super::auth::{DAILY_REISSUE_AT, Halt, TokenGen};
use super::error::Category;
use super::rest::{Access, GateCause, KiwoomError, KiwoomRest, Priority};
use crate::clock::{Clock, next_daily};
use crate::config::Secret;
pub use crate::market_source::link::{ConnectStep, LinkFailure, LinkState, Problem};
use crate::market_source::link::{DAILY_TOKEN_GIVE_UP_AT, Flight, LinkEngine, ReissueAttempt, Stale, retry_reissue_until, spawn_halt_watcher, spawn_token_refresher};
use crate::screener::Screener;
use crate::symbols::SymbolDirectory;

const SYMBOL_LIST_RETRY: Duration = Duration::from_secs(10);
const MIN_RECONNECT_GAP_SECS: i64 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Attempt {
    Requested,
    AfterInterruption,
}

impl Attempt {
    fn access(self) -> Access {
        match self {
            Attempt::Requested => Access::Connecting,
            Attempt::AfterInterruption => Access::Reconnecting,
        }
    }
}

fn failure_of(error: &KiwoomError) -> LinkFailure {
    failure_retrying_at(error, error.retry_at())
}

fn failure_retrying_at(error: &KiwoomError, retry_at: Option<KstTime>) -> LinkFailure {
    let problem = match error {
        KiwoomError::Gated { cause: GateCause::IssueInterval, .. } => Problem::IssueIntervalWait,
        KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } => match f.category() {
            Category::AuthIndeterminate => Problem::AuthUncertain,
            Category::UpstreamDown => Problem::UpstreamNotAnswering,
            _ => Problem::Network,
        },
        KiwoomError::Failed(f) | KiwoomError::Stopped(f) => match f.category() {
            Category::AuthBlocked if f.detail() == Some(super::error::CodeKey::Rest(8050)) => Problem::AuthBlocked8050,
            Category::AuthBlocked => Problem::KeyNeedsCheck,
            Category::AuthIndeterminate | Category::TokenInvalid => Problem::AuthUncertain,
            Category::RateLimit => Problem::Network,
            Category::Transient | Category::UpstreamDown => Problem::UpstreamNotAnswering,
            _ => Problem::PathStopped,
        },
        KiwoomError::TokenFile(_) => Problem::TokenFileUnusable,
        KiwoomError::Interrupted { .. } => Problem::UpstreamNotAnswering,
        KiwoomError::NotConnected => Problem::Network,
    };
    LinkFailure { problem, retry_at, message: error.user_message_retrying_at(retry_at) }
}

enum Decision {
    Done(LinkState),
    WaitUntil(KstTime),
    Proceed { has_token: bool },
}

struct MarketData {
    symbols: Arc<SymbolDirectory>,
    screener: Arc<Screener>,
    update_on_start: bool,
}

struct Inner {
    rest: KiwoomRest,
    market: Option<MarketData>,
    market_duty: AtomicBool,
    clock: Clock,
    engine: LinkEngine<bool>,
    released_halt: Mutex<Option<(Halt, Option<TokenGen>)>>,
}

#[derive(Clone)]
pub struct Link(Arc<Inner>);

impl Link {
    pub fn new(rest: KiwoomRest, symbols: Arc<SymbolDirectory>, screener: Arc<Screener>, clock: Clock, update_on_start: bool) -> Link {
        Link::with_market(rest, Some(MarketData { symbols, screener, update_on_start }), clock)
    }

    pub fn account_only(rest: KiwoomRest, clock: Clock) -> Link {
        Link::with_market(rest, None, clock)
    }

    fn with_market(rest: KiwoomRest, market: Option<MarketData>, clock: Clock) -> Link {
        rest.set_access(Access::Closed);
        rest.auth().keep_token_until_daily_renewal();
        let link = Link(Arc::new(Inner {
            rest,
            market,
            market_duty: AtomicBool::new(true),
            clock,
            engine: LinkEngine::new(LinkState::Disconnected),
            released_halt: Mutex::new(None),
        }));
        link.0.engine.set(link.resting_state());
        link.watch_halts();
        link.keep_token_fresh();
        link
    }

    fn watch_halts(&self) {
        let halted = self.0.rest.auth().watch_halted();
        spawn_halt_watcher(Arc::downgrade(&self.0), halted, |inner| Link(inner).stop_for_halt());
    }

    fn keep_token_fresh(&self) {
        spawn_token_refresher(
            Arc::downgrade(&self.0),
            self.0.clock.clone(),
            |inner| next_daily(inner.clock.now(), DAILY_REISSUE_AT),
            |inner| Box::pin(async move { Link(inner).refresh_token_if_due().await }),
        );
    }

    async fn refresh_token_if_due(&self) {
        if self.settled().await != LinkState::Connected || self.0.rest.halted().is_some() || !self.0.rest.auth().due_daily_reissue(self.0.clock.now()) {
            return;
        }
        let now = self.0.clock.now();
        let cutoff = KstTime::from_kst_civil(now.kst_date(), DAILY_REISSUE_AT);
        let deadline = next_daily(now, DAILY_TOKEN_GIVE_UP_AT);
        let ok = retry_reissue_until(&self.0.clock, deadline, || self.is_connected(), || {
            let rest = self.0.rest.clone();
            Box::pin(async move {
                if rest.auth().renewed_for_a_day_since(cutoff) {
                    return ReissueAttempt::Done;
                }
                match rest.renew_token().await {
                    Ok(_) if rest.auth().renewed_for_a_day_since(cutoff) => ReissueAttempt::Done,
                    Ok(_) => {
                        tracing::warn!(expires_at = ?rest.auth().token_expires_at(), "20:05에 받은 토큰의 만료가 밀리지 않았습니다. 발급 간격 뒤에 다시 받습니다");
                        ReissueAttempt::RetryAt(cutoff)
                    }
                    Err(e) => match e.retry_at() {
                        Some(at) => {
                            tracing::warn!(error = %e, %at, "20:05 토큰 발급에 실패했습니다. 그 시각에 다시 받습니다");
                            ReissueAttempt::RetryAt(at)
                        }
                        None => {
                            tracing::error!(error = %e, "20:05 토큰 발급에 실패했습니다. 다시 받지 않습니다");
                            ReissueAttempt::Stop
                        }
                    },
                }
            })
        })
        .await;
        if !ok && self.is_connected() && self.0.clock.now() >= deadline {
            tracing::error!("20:05 토큰 발급이 07:45까지 실패했습니다");
        }
    }

    fn halted_state(&self) -> Option<LinkState> {
        self.0.rest.auth().halted().map(|halt| LinkState::Failed(failure_of(&halt.into())))
    }

    fn stop_for_halt(&self) {
        self.0.engine.stop_for_halt(|| self.halted_state(), || self.0.rest.set_access(Access::Closed));
    }

    pub fn set_market_duty(&self, on: bool) {
        self.0.market_duty.store(on, Ordering::Relaxed);
    }

    fn has_market_duty(&self) -> bool {
        self.0.market.is_some() && self.0.market_duty.load(Ordering::Relaxed)
    }

    pub fn state(&self) -> LinkState {
        self.0.engine.state()
    }

    pub fn subscribe(&self) -> watch::Receiver<LinkState> {
        self.0.engine.subscribe()
    }

    pub async fn settled(&self) -> LinkState {
        self.0.engine.settled().await
    }

    pub fn is_connected(&self) -> bool {
        self.0.engine.is_connected()
    }

    pub fn needs_acknowledgement(&self) -> bool {
        self.0.rest.auth().halted().is_some_and(|halt| halt.needs_acknowledgement())
    }

    fn resting_state(&self) -> LinkState {
        let auth = self.0.rest.auth();
        if !auth.has_credentials() {
            return LinkState::NoKey;
        }
        match auth.halted() {
            Some(halt) => LinkState::Failed(failure_of(&halt.into())),
            None => LinkState::Disconnected,
        }
    }

    fn abandon_connect(&self, then: impl FnOnce()) {
        self.0.engine.abandon(|| {
            self.restore_unsent_halt();
            then();
        });
    }

    fn set(&self, state: LinkState) {
        self.0.engine.set(state);
    }

    fn restore_unsent_halt(&self) -> bool {
        let released = self.0.released_halt.lock().expect("멈춤 해제 잠금").take();
        let auth = self.0.rest.auth();
        match released {
            Some((halt, generation_at_release)) if auth.issued_generation() == generation_at_release => {
                auth.restore_halt(halt);
                auth.halted().is_some_and(|halt| halt.needs_acknowledgement())
            }
            _ => false,
        }
    }

    fn open_access(&self, epoch: u64, access: Access) -> Result<(), Stale> {
        self.0.engine.publish(epoch, || {
            if access == Access::Connecting {
                self.0.rest.clear_stopped_paths();
            }
            self.0.rest.set_access(access);
        })
    }

    pub async fn connect(&self, acknowledged: bool) -> LinkState {
        loop {
            let epoch = self.0.engine.epoch();
            let (started_acknowledged, flight) = self.join_or_start(acknowledged);
            let outcome = flight.await;
            let failed_unabandoned = matches!(outcome, LinkState::Failed(_)) && !self.0.engine.aborted(epoch);
            if acknowledged && !started_acknowledged && failed_unabandoned {
                continue;
            }
            return outcome;
        }
    }

    fn join_or_start(&self, acknowledged: bool) -> (bool, Flight) {
        self.0.engine.join_or_start(acknowledged, self.launcher(acknowledged, Attempt::Requested))
    }

    fn launcher(&self, acknowledged: bool, attempt: Attempt) -> impl FnOnce(u64) -> futures::future::BoxFuture<'static, LinkState> + use<> {
        let link = self.clone();
        move |epoch| {
            Box::pin(async move {
                let outcome = link.run_connect(acknowledged, epoch, attempt).await.unwrap_or_else(|Stale| link.state());
                link.0.engine.clear_flight_if_current(epoch);
                outcome
            })
        }
    }

    async fn run_connect(&self, acknowledged: bool, epoch: u64, attempt: Attempt) -> Result<LinkState, Stale> {
        let record_epoch = self.0.rest.auth().record_epoch();
        let outcome = self.connect_steps(acknowledged, epoch, attempt, record_epoch).await;
        let (outcome, pending_clear) = match outcome {
            Ok((LinkState::Connected, pending_clear)) => (Ok(LinkState::Connected), pending_clear),
            other => self.0.engine.with_epoch_lock(epoch, |same_epoch| {
                if same_epoch && self.restore_unsent_halt() {
                    self.0.rest.set_access(Access::Closed);
                    let blocked = self.resting_state();
                    self.set(blocked.clone());
                    return (Ok(blocked), None);
                }
                (other.map(|(state, _)| state), None)
            }),
        };
        if let Some(pending_clear) = pending_clear {
            self.0.rest.auth().persist_cleared_connect_records_async(pending_clear).await;
        }
        outcome
    }

    async fn connect_steps(&self, acknowledged: bool, epoch: u64, attempt: Attempt, record_epoch: u64) -> Result<(LinkState, Option<super::auth::PendingClearConnectRecords>), Stale> {
        let rest = &self.0.rest;
        let auth = rest.auth();
        let has_token = loop {
            match self.decide(acknowledged, epoch)? {
                Decision::Done(state) => return Ok((state, None)),
                Decision::WaitUntil(until) => self.wait_for_issue_interval(until, epoch).await?,
                Decision::Proceed { has_token } => break has_token,
            }
        };
        self.open_access(epoch, attempt.access())?;
        if has_token {
            tracing::info!("파일의 토큰을 다시 씁니다. 발급하지 않습니다");
        } else {
            self.0.engine.step(epoch, LinkState::Connecting(ConnectStep::Token))?;
            if let Err(error) = rest.issue_token().await {
                return self.fail(&error, epoch).map(|state| (state, None));
            }
        }
        if self.has_market_duty() {
            self.0.engine.step(epoch, LinkState::Connecting(ConnectStep::Symbols))?;
            if let Err(error) = self.load_symbols(epoch).await {
                return self.fail(&error, epoch).map(|state| (state, None));
            }
        }
        self.0.engine.step(epoch, LinkState::Connecting(ConnectStep::Realtime))?;
        let mut outcome = LinkState::Connected;
        let mut pending_clear = None;
        self.0.engine.publish(epoch, || {
            if let Some(halt) = auth.halted() {
                outcome = LinkState::Failed(failure_of(&halt.into()));
                rest.set_access(Access::Closed);
            } else {
                self.0.released_halt.lock().expect("멈춤 해제 잠금").take();
                pending_clear = auth.clear_connect_records_in_memory(record_epoch);
                rest.set_access(Access::Open);
            }
            self.set(outcome.clone());
        })?;
        if outcome == LinkState::Connected {
            self.start_screener_update();
        }
        Ok((outcome, pending_clear))
    }

    async fn wait_for_issue_interval(&self, until: KstTime, epoch: u64) -> Result<(), Stale> {
        tokio::select! {
            res = self.0.engine.sleep_until_or_aborted(&self.0.clock, until, epoch) => return res,
            () = self.0.rest.auth().wait_until_usable(&self.0.clock) => {}
        }
        if self.0.engine.aborted(epoch) { Err(Stale) } else { Ok(()) }
    }

    fn decide(&self, acknowledged: bool, epoch: u64) -> Result<Decision, Stale> {
        let auth = self.0.rest.auth();
        if self.0.engine.aborted(epoch) {
            return Err(Stale);
        }
        if self.is_connected() {
            return Ok(Decision::Done(LinkState::Connected));
        }
        self.0.engine.step(epoch, LinkState::Connecting(ConnectStep::CheckingKey))?;
        if !auth.has_credentials() {
            return self.0.engine.finish(epoch, LinkState::NoKey).map(Decision::Done);
        }
        match auth.halted() {
            Some(halt) if halt.needs_acknowledgement() && acknowledged => {
                let now = self.0.clock.now();
                let token_survives = !halt.is_token_rejected() && auth.issued_generation().is_some();
                if !token_survives && let Some(until) = auth.issue_blocked_until(now) {
                    return self.0.engine.finish(epoch, LinkState::Failed(failure_of(&KiwoomError::Gated { until, cause: GateCause::IssueInterval }))).map(Decision::Done);
                }
                self.0.engine.publish(epoch, || {
                    auth.release_acknowledged();
                    *self.0.released_halt.lock().expect("멈춤 해제 잠금") = Some((halt, auth.issued_generation()));
                })?;
            }
            Some(halt) => return self.0.engine.finish(epoch, LinkState::Failed(failure_of(&halt.into()))).map(Decision::Done),
            None => {}
        }
        let now = self.0.clock.now();
        let has_token = auth.current(now).is_some();
        if !has_token && let Some(until) = auth.issue_blocked_until(now) {
            if acknowledged {
                return self.0.engine.finish(epoch, LinkState::Failed(failure_of(&KiwoomError::Gated { until, cause: GateCause::IssueInterval }))).map(Decision::Done);
            }
            self.0.engine.step(epoch, LinkState::Connecting(ConnectStep::IssueInterval(until)))?;
            return Ok(Decision::WaitUntil(until));
        }
        Ok(Decision::Proceed { has_token })
    }

    fn fail(&self, error: &KiwoomError, epoch: u64) -> Result<LinkState, Stale> {
        if matches!(error, KiwoomError::NotConnected) {
            return Err(Stale);
        }
        tracing::warn!(error = %error, "키움에 연결하지 못했습니다");
        let interrupted = error.upstream_not_answering();
        let retry_at = if interrupted { self.reconnect_at(error) } else { error.retry_at() };
        let state = LinkState::Failed(failure_retrying_at(error, retry_at));
        let access = if interrupted { Access::Interrupted { retry_at } } else { Access::Closed };
        self.0.engine.publish(epoch, || {
            self.0.rest.set_access(access);
            self.set(state.clone());
        })?;
        if let Access::Interrupted { retry_at: Some(at) } = access {
            self.reconnect_when_upstream_may_answer(at, epoch);
        }
        Ok(state)
    }

    fn reconnect_at(&self, error: &KiwoomError) -> Option<KstTime> {
        let now = self.0.clock.now();
        let probe = self.0.rest.next_probe_in().map(|wait| now.plus_secs(wait.as_secs() as i64 + 1));
        let issue_interval_end = self.0.rest.auth().issue_blocked_until(now);
        [error.retry_at(), issue_interval_end, probe].into_iter().flatten().max().map(|at| at.max(now.plus_secs(MIN_RECONNECT_GAP_SECS)))
    }

    fn reconnect_when_upstream_may_answer(&self, at: KstTime, epoch: u64) {
        let link = self.clone();
        tokio::spawn(async move {
            if link.0.engine.sleep_until_or_aborted(&link.0.clock, at, epoch).await.is_err() {
                return;
            }
            if matches!(link.0.rest.access(), Access::Interrupted { .. }) {
                tracing::info!(%at, "키움이 응답하지 않아 닫아 둔 연결을 다시 엽니다");
                drop(link.0.engine.join_or_start_in_epoch(epoch, false, link.launcher(false, Attempt::AfterInterruption)));
            }
        });
    }

    async fn load_symbols(&self, epoch: u64) -> Result<(), KiwoomError> {
        loop {
            let Some(market) = &self.0.market else { return Ok(()) };
            let error = match crate::symbols::refresh_symbols(&market.symbols, &self.0.rest, Priority::Screen).await {
                Ok(()) => return Ok(()),
                Err(error) => error,
            };
            if matches!(error, KiwoomError::Gated { cause: GateCause::IssueInterval, .. }) || error.upstream_down() {
                return Err(error);
            }
            let Some(retry_at) = error.retry_at() else {
                tracing::error!(error = %error, "종목 목록을 받지 못했습니다. 다시 받지 않습니다");
                return Err(error);
            };
            let at = crate::app::next_try(&self.0.clock, retry_at, SYMBOL_LIST_RETRY);
            tracing::warn!(error = %error, %at, "종목 목록을 받지 못했습니다. 그 시각에 다시 받습니다");
            if self.0.engine.sleep_until_or_aborted(&self.0.clock, at, epoch).await.is_err() {
                return Err(KiwoomError::NotConnected);
            }
        }
    }

    fn start_screener_update(&self) {
        if !self.has_market_duty() {
            return;
        }
        let Some(market) = &self.0.market else { return };
        if market.screener.is_copy_mode() || !market.screener.is_configured() {
            return;
        }
        let screener = market.screener.clone();
        let update_on_start = market.update_on_start;
        tokio::spawn(async move {
            screener.fill_lost_listing().await;
            if update_on_start {
                screener.update_if_behind().await;
            }
        });
    }

    pub fn connect_at_start(&self) {
        let auth = self.0.rest.auth();
        if !auth.has_credentials() || auth.halted().is_some() {
            return;
        }
        if auth.kept_disconnected() {
            tracing::info!("사용자가 연결을 끊어 둔 키라 켤 때 연결하지 않습니다");
            return;
        }
        tracing::info!("키가 있어 키움에 저절로 연결합니다");
        self.connect_in_background();
    }

    pub fn connect_in_background(&self) {
        drop(self.join_or_start(false));
    }

    pub async fn connect_until_waiting(&self, acknowledged: bool) -> LinkState {
        self.0.engine.connect_until_waiting(self.connect(acknowledged)).await
    }

    pub fn disconnect_by_user(&self) {
        let mut marked = None;
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            marked = self.0.rest.auth().mark_disconnected_in_memory();
            self.set(self.resting_state());
        });
        if let Some((seq, previous)) = marked {
            self.0.rest.auth().persist_disconnected(seq, previous);
        }
    }

    pub async fn disconnect_by_user_async(&self) {
        let mut marked = None;
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            marked = self.0.rest.auth().mark_disconnected_in_memory();
            self.set(self.resting_state());
        });
        if let Some((seq, previous)) = marked {
            self.0.rest.auth().persist_disconnected_async(seq, previous).await;
        }
    }

    pub fn disconnect(&self) {
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            self.set(self.resting_state());
        });
    }

    fn rest_as(&self, state: LinkState) -> LinkState {
        self.set(state.clone());
        state
    }

    pub fn recheck_token_file(&self) -> LinkState {
        match self.0.rest.auth().recheck_token_file() {
            Ok(()) if !self.is_connected() && !matches!(self.state(), LinkState::Connecting(_)) => self.rest_as(self.resting_state()),
            Ok(()) | Err(_) => self.state(),
        }
    }

    pub async fn recheck_token_file_async(&self) -> LinkState {
        match self.0.rest.auth().recheck_token_file_async().await {
            Ok(()) if !self.is_connected() && !matches!(self.state(), LinkState::Connecting(_)) => self.rest_as(self.resting_state()),
            Ok(()) | Err(_) => self.state(),
        }
    }

    pub fn replace_key(&self, app_key: Secret<String>, app_secret: Secret<String>) -> LinkState {
        let auth = self.0.rest.auth();
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            self.0.rest.reset_stopped_paths_for_new_key();
            auth.replace_credentials(app_key, app_secret);
            auth.release_key_rejection();
            self.set(self.resting_state());
        });
        self.state()
    }

    pub fn rebind(&self, identity: Option<(Secret<String>, Secret<String>, Option<super::token_file::TokenFile>)>) -> LinkState {
        let prepared = super::auth::KiwoomAuth::prepare_rebind(identity);
        let _ = self.apply_rebind(prepared, false);
        self.state()
    }

    pub fn rebind_replacing(&self, identity: Option<(Secret<String>, Secret<String>, Option<super::token_file::TokenFile>)>) -> LinkState {
        let prepared = super::auth::KiwoomAuth::prepare_rebind(identity);
        let _ = self.apply_rebind(prepared, true);
        self.state()
    }

    pub(crate) fn apply_rebind(&self, prepared: super::auth::PreparedRebind, carry_records: bool) -> super::auth::DisplacedRecords {
        let mut displaced = None;
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            self.0.rest.reset_stopped_paths_for_new_key();
            displaced = Some(self.0.rest.auth().apply_rebind(prepared, carry_records));
            self.set(self.resting_state());
        });
        displaced.expect("abandon_connect이 한 번 실행한다")
    }

    pub fn record_key_in_token_file(&self) {
        self.0.rest.auth().persist();
    }

    pub(crate) fn take_clear_key(&self) -> super::auth::PendingClearCredentials {
        let mut pending = None;
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            self.0.rest.reset_stopped_paths_for_new_key();
            pending = Some(self.0.rest.auth().take_clear_credentials());
            self.set(self.resting_state());
        });
        pending.expect("abandon_connect이 한 번 실행한다")
    }

    pub(crate) fn release_key(&self) {
        self.abandon_connect(|| {
            self.0.rest.set_access(Access::Closed);
            self.0.rest.reset_stopped_paths_for_new_key();
            drop(self.0.rest.auth().take_clear_credentials());
            self.set(self.resting_state());
        });
    }

    pub(crate) fn finish_clear_key(&self, pending: super::auth::PendingClearCredentials) {
        self.0.rest.auth().finish_clear_credentials(pending);
    }

    pub fn clear_key(&self) -> LinkState {
        let pending = self.take_clear_key();
        self.finish_clear_key(pending);
        self.state()
    }
}

pub mod testing {
    use super::Link;
    use crate::kiwoom::rest::IssuePause;

    pub trait LinkTestSeams {
        fn pause_next_token_issue(&self) -> IssuePause;
    }

    impl LinkTestSeams for Link {
        fn pause_next_token_issue(&self) -> IssuePause {
            self.0.rest.pause_next_issue()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::api::Endpoint;
    use super::super::error::{self, Failure};
    use super::super::transport::TransportError;
    use super::*;

    fn gated(failure: Failure) -> KiwoomError {
        KiwoomError::Gated { until: KstTime::from_unix(1_800_000_000), cause: GateCause::Failure(failure) }
    }

    #[test]
    fn a_gate_closed_by_an_upstream_that_does_not_answer_is_not_a_network_problem_but_a_real_network_failure_is() {
        let maintenance = error::judge(Endpoint::ISSUE, 200, "<html>MARKER</html>").unwrap_err();
        let unreachable = Failure::transport(Endpoint::ISSUE, TransportError::refused());
        assert_eq!(failure_of(&gated(maintenance)).problem, Problem::UpstreamNotAnswering);
        assert_eq!(failure_of(&gated(unreachable)).problem, Problem::Network);
    }

    #[test]
    fn the_failure_names_the_time_it_is_given_instead_of_the_time_the_gate_closed_for() {
        let maintenance = error::judge(Endpoint::ISSUE, 200, "<html>MARKER</html>").unwrap_err();
        let error = gated(maintenance);
        let later = KstTime::from_unix(1_800_000_600);
        let shown = failure_retrying_at(&error, Some(later));
        assert_eq!(shown.retry_at, Some(later));
        assert!(shown.message.contains(&later.to_string()), "{}", shown.message);
        assert!(!shown.message.contains(&KstTime::from_unix(1_800_000_000).to_string()), "{}", shown.message);
    }

    struct TokenOnlyTransport;

    impl super::super::transport::Transport for TokenOnlyTransport {
        fn send(&self, req: super::super::transport::HttpRequest) -> futures::future::BoxFuture<'static, Result<super::super::transport::HttpResponse, TransportError>> {
            assert_eq!(req.api_id, Endpoint::ISSUE);
            let body = r#"{"return_code":0,"return_msg":"ok","token":"FAKE-TOKEN-link","expires_dt":"20261124100000"}"#.to_owned();
            Box::pin(async move { Ok(super::super::transport::HttpResponse { status: 200, next_key: None, body }) })
        }
    }

    #[test]
    fn kept_disconnected_is_already_cleared_when_connected_state_is_published() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(1).build().unwrap();
        runtime.block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let lock = crate::instance::InstanceLock::acquire(&dir.path().join("server.lock")).unwrap();
            let path = dir.path().join("state/vallythevally/token.json");
            let file = super::super::token_file::TokenFile::new(path.clone(), &lock);
            let clock = Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 11, 23).unwrap(), 10, 0, 0));
            let auth = super::super::auth::KiwoomAuth::new(Secret::new("FAKE-APPKEY-link".into()), Secret::new("FAKE-SECRET-link".into()), Some(file));
            let rest = KiwoomRest::new(Arc::new(TokenOnlyTransport), auth, clock.clone());
            let link = Link::account_only(rest.clone(), clock);

            assert_eq!(link.connect(false).await, LinkState::Connected);
            link.disconnect_by_user_async().await;
            assert!(rest.auth().kept_disconnected());

            let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
            let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
            let blocker = tokio::task::spawn_blocking(move || {
                let _ = entered_tx.send(());
                let _ = hold_rx.recv();
            });
            entered_rx.recv().unwrap();

            let mut states = link.subscribe();
            let connecting = tokio::spawn({
                let link = link.clone();
                async move { link.connect(false).await }
            });
            states.wait_for(|state| *state == LinkState::Connected).await.unwrap();
            let kept_at_connected = rest.auth().kept_disconnected();

            let _ = hold_tx.send(());
            blocker.await.unwrap();
            assert_eq!(connecting.await.unwrap(), LinkState::Connected);
            assert!(!kept_at_connected, "Connected가 공개된 시점에 kept_disconnected가 남아 있으면 안 된다");

            drop(link);
            drop(rest);
            let reopened = super::super::auth::KiwoomAuth::new(
                Secret::new("FAKE-APPKEY-link".into()),
                Secret::new("FAKE-SECRET-link".into()),
                Some(super::super::token_file::TokenFile::new(path, &lock)),
            );
            assert!(!reopened.kept_disconnected());
        });
    }

    #[test]
    fn user_disconnect_right_after_connected_is_not_overwritten_by_pending_clear_persist() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(1).build().unwrap();
        runtime.block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let lock = crate::instance::InstanceLock::acquire(&dir.path().join("server.lock")).unwrap();
            let path = dir.path().join("state/vallythevally/token.json");
            let file = super::super::token_file::TokenFile::new(path.clone(), &lock);
            let clock = Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 11, 23).unwrap(), 10, 0, 0));
            let auth = super::super::auth::KiwoomAuth::new(Secret::new("FAKE-APPKEY-race".into()), Secret::new("FAKE-SECRET-race".into()), Some(file));
            let rest = KiwoomRest::new(Arc::new(TokenOnlyTransport), auth, clock.clone());
            let link = Link::account_only(rest.clone(), clock);

            assert_eq!(link.connect(false).await, LinkState::Connected);
            link.disconnect_by_user_async().await;
            assert!(rest.auth().kept_disconnected());

            let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
            let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
            let blocker = tokio::task::spawn_blocking(move || {
                let _ = entered_tx.send(());
                let _ = hold_rx.recv();
            });
            entered_rx.recv().unwrap();

            let mut states = link.subscribe();
            let connecting = tokio::spawn({
                let link = link.clone();
                async move { link.connect(false).await }
            });
            states.wait_for(|state| *state == LinkState::Connected).await.unwrap();
            assert!(!rest.auth().kept_disconnected());

            let disconnecting = tokio::spawn({
                let link = link.clone();
                async move { link.disconnect_by_user_async().await }
            });
            tokio::task::yield_now().await;
            assert!(rest.auth().kept_disconnected());

            let _ = hold_tx.send(());
            blocker.await.unwrap();
            assert_eq!(connecting.await.unwrap(), LinkState::Connected);
            disconnecting.await.unwrap();
            assert!(rest.auth().kept_disconnected());

            drop(link);
            drop(rest);
            let reopened = super::super::auth::KiwoomAuth::new(
                Secret::new("FAKE-APPKEY-race".into()),
                Secret::new("FAKE-SECRET-race".into()),
                Some(super::super::token_file::TokenFile::new(path, &lock)),
            );
            assert!(reopened.kept_disconnected());
        });
    }
}
