use std::sync::Arc;
use std::time::{Duration, Instant};

use contract::Broker;
use domain::KstTime;
use kiwoom_core::classify::{kiwoom_fault_evidence, kiwoom_served};
use tokio::sync::{broadcast, watch};

use super::api::Endpoint;
use super::error::Failure;
use crate::alert::{AlertCode, AlertSink, AlertSource, Fingerprint, FormattedMessage, escape_html};
use broker_core::health::{CapState, Evidence, EvidenceStrength, NoJitter};
use contract::health::HealthCause;

use crate::market_source::health::{HealthPhase, HealthState, QueryJitter, QueryJudge, QueryReport, QueryVerdict, UpstreamFault};

const NOTICE_BACKLOG: usize = 16;
const REST_TARGET: &str = "kiwoom-rest";
const CONNECT_REPEAT_WINDOW_SECS: i64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpstreamNotice {
    OutageBegan { at: KstTime },
    OutageEnded { began: KstTime, at: KstTime },
    SchemaBroke { endpoint: Endpoint, at: KstTime, until: KstTime },
}

pub(crate) struct Upstream {
    judge: Option<QueryJudge>,
    epoch: Instant,
    last_unix: Option<i64>,
    elapsed: Duration,
    phase: watch::Sender<HealthPhase>,
    notices: broadcast::Sender<UpstreamNotice>,
    outage_began: Option<KstTime>,
    down_unanswered: bool,
    connect_issue_down: Option<KstTime>,
}

impl Default for Upstream {
    fn default() -> Upstream {
        Upstream {
            judge: None,
            epoch: Instant::now(),
            last_unix: None,
            elapsed: Duration::ZERO,
            phase: watch::channel(HealthPhase::Up).0,
            notices: broadcast::channel(NOTICE_BACKLOG).0,
            outage_began: None,
            down_unanswered: false,
            connect_issue_down: None,
        }
    }
}

impl UpstreamNotice {
    pub fn message(self) -> FormattedMessage {
        match self {
            UpstreamNotice::OutageBegan { at } => alert(
                AlertCode::UpstreamOutage,
                REST_TARGET,
                "키움 REST 응답 끊김",
                &format!("여러 TR이 정상 봉투를 돌려주지 않습니다. 조회는 공유 관문으로 늦추고 확인 요청만 보냅니다\n시작: {at}"),
            ),
            UpstreamNotice::OutageEnded { began, at } => alert(
                AlertCode::IncidentResolved,
                REST_TARGET,
                "키움 REST 응답 회복",
                &format!("2분 동안 정상 봉투로 답했습니다\n시작: {began}\n회복: {at}"),
            ),
            UpstreamNotice::SchemaBroke { endpoint, at, until } => alert(
                AlertCode::SchemaBroken,
                endpoint.as_str(),
                "키움 응답 형식 바뀜",
                &format!("{} 응답 본문이 예상한 모양이 아닙니다. 이 TR만 {until}까지 보내지 않고 그 뒤 확인 요청 하나를 보냅니다\n처음 본 시각: {at}", endpoint.as_str()),
            ),
        }
    }
}

fn alert(code: AlertCode, target: &str, heading: &str, detail: &str) -> FormattedMessage {
    let severity = code.default_severity();
    FormattedMessage {
        html: format!("{} <b>[{}]</b>\n{}", severity.badge(), escape_html(heading), escape_html(detail)),
        plain: format!("[{heading}]\n{detail}"),
        silent: false,
        severity,
        fingerprint: Fingerprint::new(AlertSource::ServerWatch, code, target),
    }
}

pub async fn notify(mut notices: broadcast::Receiver<UpstreamNotice>, sink: Arc<dyn AlertSink>) {
    loop {
        let notice = match notices.recv().await {
            Ok(notice) => notice,
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "키움 REST 상태 알림이 밀려 일부를 건너뜁니다");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => return,
        };
        if let Err(failure) = sink.send(&notice.message()).await {
            tracing::warn!(sink = sink.name(), ?notice, %failure, "키움 REST 상태 알림을 보내지 못했습니다");
        }
    }
}

impl Upstream {
    fn instant(&mut self, now: KstTime) -> Instant {
        let unix = now.unix();
        let last = self.last_unix.replace(unix).unwrap_or(unix);
        self.elapsed += Duration::from_secs(u64::try_from(unix - last).unwrap_or(0));
        self.epoch + self.elapsed
    }

    fn judge_at(&mut self, now: KstTime) -> &mut QueryJudge {
        let at = self.instant(now);
        let epoch = self.epoch;
        let elapsed_ms = i64::try_from(at.saturating_duration_since(epoch).as_millis()).unwrap_or(i64::MAX);
        self.judge.get_or_insert_with(|| QueryJudge::new(Broker::Kiwoom, epoch, now.unix().saturating_mul(1000).saturating_sub(elapsed_ms)))
    }

    pub(crate) fn answered(&mut self, endpoint: Endpoint, failure: Option<&Failure>, shared_probe: bool, jitter: &mut dyn QueryJitter, now: KstTime) -> Option<QueryVerdict> {
        let at = self.instant(now);
        let evidence_at = self.judge_at(now).mono(at);
        let evidence = match failure {
            None => kiwoom_served(endpoint, evidence_at),
            Some(failure) if failure.answered_with_envelope() => kiwoom_served(failure.api_id(), evidence_at),
            Some(failure) => kiwoom_fault_evidence(failure, evidence_at)?,
        };
        self.note_answer(failure, endpoint == Endpoint::ISSUE);
        Some(self.judge_evidence(evidence, shared_probe, jitter, now))
    }

    fn note_answer(&mut self, failure: Option<&Failure>, issue: bool) {
        let down = failure.is_some_and(|failure| !failure.answered_with_envelope() && failure.category().fault() == Some(UpstreamFault::Down));
        if down {
            self.down_unanswered = true;
        } else if failure.is_none_or(Failure::answered_with_envelope) && !issue {
            self.down_unanswered = false;
            self.connect_issue_down = None;
        }
    }

    fn judge_evidence(&mut self, evidence: Evidence, shared_probe: bool, jitter: &mut dyn QueryJitter, now: KstTime) -> QueryVerdict {
        let at = self.instant(now);
        let judge = self.judge_at(now);
        if shared_probe {
            judge.hold_probe(evidence.witness, at);
        }
        let verdict = judge.observe(evidence, jitter);
        self.moved(now);
        verdict
    }

    pub(crate) fn issue_answered(&mut self, failure: Option<&Failure>, connecting: bool, now: KstTime) -> Option<QueryVerdict> {
        let down = failure.is_some_and(|failure| !failure.answered_with_envelope() && failure.category().fault() == Some(UpstreamFault::Down));
        let repeated_while_connecting = connecting && down && self.connect_issue_down.is_some_and(|at| now.unix() - at.unix() <= CONNECT_REPEAT_WINDOW_SECS);
        if connecting {
            self.connect_issue_down = down.then_some(now);
        }
        let at = self.instant(now);
        let at_mono = self.judge_at(now).mono(at);
        let evidence = match failure {
            None => kiwoom_served(Endpoint::ISSUE, at_mono),
            Some(failure) if failure.answered_with_envelope() => kiwoom_served(failure.api_id(), at_mono),
            Some(failure) => {
                let evidence = kiwoom_fault_evidence(failure, at_mono)?;
                if repeated_while_connecting { Evidence::strong_fault(evidence.witness, at_mono) } else { Evidence { strength: EvidenceStrength::Weak, ..evidence } }
            }
        };
        self.note_answer(failure, true);
        Some(self.judge_evidence(evidence, false, &mut NoJitter, now))
    }

    pub(crate) fn forget_connect_issue_down(&mut self) {
        self.connect_issue_down = None;
    }

    pub(crate) fn take_issue_exemption(&mut self) -> bool {
        std::mem::take(&mut self.down_unanswered)
    }

    pub(crate) fn down_since(&self) -> Option<KstTime> {
        self.outage_began
    }

    pub(crate) fn probe_in(&mut self, now: KstTime) -> Option<Duration> {
        let at = self.instant(now);
        let judge = self.judge.as_ref()?;
        judge.next_probe_at().map(|probe| judge.instant(probe).saturating_duration_since(at))
    }

    pub(crate) fn tick(&mut self, now: KstTime) -> Option<CapState> {
        let at = self.instant(now);
        let changed = self.judge_at(now).tick(at);
        self.moved(now);
        changed
    }

    pub(crate) fn report(&mut self, now: KstTime) -> QueryReport {
        self.tick(now);
        let at = self.instant(now);
        let wall_now_ms = now.unix().saturating_mul(1000);
        let judge = self.judge_at(now);
        let state = judge.state();
        let now_mono = judge.mono(at);
        let wire = state.to_wire(now_mono, wall_now_ms);
        QueryReport { phase: judge.phase(), state: wire.state, cause: wire.cause, since_ms: wire.since, next_probe_ms: wire.retry_at }
    }

    pub(crate) fn schema_broke(&self, endpoint: Endpoint, at: KstTime, until: KstTime) {
        let _ = self.notices.send(UpstreamNotice::SchemaBroke { endpoint, at, until });
    }

    pub(crate) fn watch(&self) -> watch::Receiver<HealthPhase> {
        self.phase.subscribe()
    }

    pub(crate) fn notices(&self) -> broadcast::Receiver<UpstreamNotice> {
        self.notices.subscribe()
    }

    fn moved(&mut self, now: KstTime) {
        let Some(judge) = self.judge.as_ref() else { return };
        let (phase, state) = (judge.phase(), judge.state());
        self.phase.send_if_modified(|shown| std::mem::replace(shown, phase) != phase);
        let down = state.state == HealthState::Down && state.cause == HealthCause::Upstream;
        if down && self.outage_began.is_none() {
            self.outage_began = Some(now);
            tracing::warn!(phase = phase.label(), "키움 조회가 상류 장애 상태로 들어갑니다");
            let _ = self.notices.send(UpstreamNotice::OutageBegan { at: now });
        } else if phase == HealthPhase::Up
            && let Some(began) = self.outage_began.take()
        {
            tracing::info!(%began, "키움 조회 상류 장애가 풀렸습니다");
            let _ = self.notices.send(UpstreamNotice::OutageEnded { began, at: now });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alert::{MemorySink, Severity};
    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::error;
    use crate::market_source::health::GateScope;

    #[tokio::test]
    async fn each_notice_becomes_one_operator_alert_with_its_own_code_and_target() {
        let (sender, receiver) = broadcast::channel(NOTICE_BACKLOG);
        let sink = MemorySink::new();
        let task = tokio::spawn(notify(receiver, Arc::new(sink.clone())));
        let began = KstTime::from_unix(1_800_000_000);
        let at = KstTime::from_unix(1_800_000_600);
        for notice in [
            UpstreamNotice::OutageBegan { at: began },
            UpstreamNotice::OutageEnded { began, at },
            UpstreamNotice::SchemaBroke { endpoint: Endpoint::from(ApiId::Ka10099), at, until: KstTime::from_unix(1_800_002_400) },
        ] {
            sender.send(notice).unwrap();
        }
        drop(sender);
        task.await.unwrap();
        let sent: Vec<_> = sink.messages().into_iter().map(|message| (message.fingerprint.code, message.fingerprint.target.clone(), message.severity)).collect();
        assert_eq!(
            sent,
            [
                (AlertCode::UpstreamOutage, REST_TARGET.to_owned(), Severity::P1Critical),
                (AlertCode::IncidentResolved, REST_TARGET.to_owned(), AlertCode::IncidentResolved.default_severity()),
                (AlertCode::SchemaBroken, "ka10099".to_owned(), Severity::P2Warning),
            ]
        );
        assert!(sink.messages()[2].plain.contains("ka10099") && sink.messages()[2].html.contains("<b>"));
    }

    const START: i64 = 1_800_000_000;
    const MONDAY_0752_KST: i64 = 1797202320;

    fn maintenance_page() -> Failure {
        error::judge(ApiId::Ka10081, 200, "<html>점검</html>").unwrap_err()
    }

    fn answer(upstream: &mut Upstream, api: ApiId, failure: Option<&Failure>, shared_probe: bool, at: i64) -> Option<QueryVerdict> {
        upstream.answered(Endpoint::from(api), failure, shared_probe, &mut NoJitter, KstTime::from_unix(at))
    }

    #[test]
    fn a_wall_clock_step_back_does_not_stretch_the_shared_gate_wait() {
        let page = maintenance_page();
        let mut upstream = Upstream::default();
        let outage_at = START + 7200;
        upstream.tick(KstTime::from_unix(START));
        let verdict = answer(&mut upstream, ApiId::Ka10081, Some(&page), false, outage_at).unwrap();
        assert_eq!(verdict.decision.gate, GateScope::Shared);
        let wait = verdict.gate_wait.unwrap();
        assert!(wait.as_secs() <= 40, "{wait:?}");
        let stepped_back = KstTime::from_unix(outage_at + 2 - 3600);
        let after_step = upstream.probe_in(stepped_back).unwrap();
        assert!(after_step.as_secs() <= 60, "시계가 1시간 되돌려진 뒤 관문 대기 {after_step:?}");
        let later = upstream.probe_in(stepped_back.plus_secs(20)).unwrap();
        assert!(later < after_step, "되돌려진 시계가 다시 흐르면 대기도 줄어든다: {after_step:?} -> {later:?}");
    }

    #[test]
    fn a_successful_probe_leaves_the_down_phases_so_nothing_paces_by_it() {
        let page = maintenance_page();
        let mut upstream = Upstream::default();
        answer(&mut upstream, ApiId::Ka10081, Some(&page), false, START).unwrap();
        assert_eq!(upstream.report(KstTime::from_unix(START)).phase, HealthPhase::Outage);
        let wait = upstream.probe_in(KstTime::from_unix(START)).unwrap().as_secs() as i64 + 1;
        answer(&mut upstream, ApiId::Ka10081, None, true, START + wait).unwrap();
        assert_eq!(upstream.report(KstTime::from_unix(START + wait)).phase, HealthPhase::Recovering);
    }

    #[test]
    fn the_first_issue_auth_failure_after_a_down_answer_is_exempt_once_and_a_market_envelope_clears_it() {
        let page = maintenance_page();
        let mut upstream = Upstream::default();
        assert!(!upstream.take_issue_exemption());
        answer(&mut upstream, ApiId::Ka10081, Some(&page), false, START);
        assert!(upstream.take_issue_exemption());
        assert!(!upstream.take_issue_exemption());
        answer(&mut upstream, ApiId::Ka10081, Some(&page), false, START + 1);
        answer(&mut upstream, ApiId::Ka10099, None, false, START + 2);
        assert!(!upstream.take_issue_exemption());
        answer(&mut upstream, ApiId::Ka10081, Some(&page), false, START + 3);
        upstream.issue_answered(None, false, KstTime::from_unix(START + 4));
        assert!(upstream.take_issue_exemption(), "발급 응답은 판정 전에 표시를 지우지 않는다");
    }

    #[test]
    fn a_scheduled_window_failure_is_paused_and_sends_no_outage_notice() {
        let page = maintenance_page();
        let mut upstream = Upstream::default();
        let mut notices = upstream.notices();
        let verdict = answer(&mut upstream, ApiId::Ka10081, Some(&page), false, MONDAY_0752_KST).unwrap();
        assert_eq!(verdict.state.state, HealthState::Paused, "{:?}", verdict.state);
        assert!(notices.try_recv().is_err());
    }
}
