use std::sync::Arc;
use std::time::{Duration, Instant};

use contract::Broker;
use domain::KstTime;
use kiwoom_core::classify::{kiwoom_fault_evidence, kiwoom_served};
use tokio::sync::{broadcast, watch};

use super::api::Endpoint;
use super::error::Failure;
use crate::alert::{AlertCode, AlertSink, AlertSource, Fingerprint, FormattedMessage, escape_html};
use crate::market_source::health::{BrokerHealth, HealthPhase, HealthSignal, QueryShadow, REST_POLICY, ShadowJitter, ShadowVerdict, SourceHealthReport, UpstreamFault, Witness};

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
    health: BrokerHealth,
    epoch: Instant,
    last_unix: Option<i64>,
    elapsed: Duration,
    phase: watch::Sender<HealthPhase>,
    notices: broadcast::Sender<UpstreamNotice>,
    outage_began: Option<KstTime>,
    down_unanswered: bool,
    connect_issue_down: Option<KstTime>,
    shadow: Option<QueryShadow>,
}

impl Default for Upstream {
    fn default() -> Upstream {
        let epoch = Instant::now();
        Upstream {
            health: BrokerHealth::new(Broker::Kiwoom, &REST_POLICY, epoch),
            epoch,
            last_unix: None,
            elapsed: Duration::ZERO,
            phase: watch::channel(HealthPhase::Up).0,
            notices: broadcast::channel(NOTICE_BACKLOG).0,
            outage_began: None,
            down_unanswered: false,
            connect_issue_down: None,
            shadow: None,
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

pub(crate) fn witness_of(endpoint: Endpoint) -> Witness {
    let mut bytes = [0u8; 8];
    for (slot, byte) in bytes.iter_mut().zip(endpoint.as_str().bytes()) {
        *slot = byte;
    }
    Witness(u64::from_be_bytes(bytes))
}

impl Upstream {
    fn instant(&mut self, now: KstTime) -> Instant {
        let unix = now.unix();
        let last = self.last_unix.replace(unix).unwrap_or(unix);
        self.elapsed += Duration::from_secs(u64::try_from(unix - last).unwrap_or(0));
        self.epoch + self.elapsed
    }

    pub(crate) fn answered(&mut self, witness: Witness, failure: Option<&Failure>, now: KstTime) {
        self.observe_answer(witness, failure, false, now);
    }

    pub(crate) fn shadow_observe(&mut self, endpoint: Endpoint, failure: Option<&Failure>, shared_probe: bool, jitter: &mut dyn ShadowJitter, now: KstTime) -> Option<ShadowVerdict> {
        let at = self.instant(now);
        let epoch = self.epoch;
        let elapsed_ms = i64::try_from(at.saturating_duration_since(epoch).as_millis()).unwrap_or(i64::MAX);
        let shadow = self.shadow.get_or_insert_with(|| QueryShadow::new(epoch, now.unix().saturating_mul(1000).saturating_sub(elapsed_ms)));
        let at_mono = shadow.mono(at);
        let evidence = match failure {
            None => kiwoom_served(endpoint, at_mono),
            Some(failure) if failure.answered_with_envelope() => kiwoom_served(failure.api_id(), at_mono),
            Some(failure) => kiwoom_fault_evidence(failure, at_mono)?,
        };
        if shared_probe {
            shadow.hold_probe(evidence.witness, at);
        }
        Some(shadow.observe(evidence, jitter))
    }

    pub(crate) fn issue_answered(&mut self, failure: Option<&Failure>, connecting: bool, now: KstTime) {
        let down = failure.is_some_and(|failure| !failure.answered_with_envelope() && failure.category().fault() == Some(UpstreamFault::Down));
        let repeated_while_connecting = connecting && down && self.connect_issue_down.is_some_and(|at| now.unix() - at.unix() <= CONNECT_REPEAT_WINDOW_SECS);
        if connecting {
            self.connect_issue_down = down.then_some(now);
        }
        self.observe_answer(witness_of(Endpoint::ISSUE), failure, repeated_while_connecting, now);
    }

    fn observe_answer(&mut self, witness: Witness, failure: Option<&Failure>, only_witness: bool, now: KstTime) {
        let fault = failure.and_then(|failure| if failure.answered_with_envelope() { None } else { failure.category().fault() });
        let signal = match fault {
            Some(UpstreamFault::Down) if only_witness => HealthSignal::OnlyWitnessDown { witness },
            Some(fault) => HealthSignal::Failed { witness, fault },
            None => HealthSignal::Served { witness },
        };
        match signal {
            HealthSignal::Failed { fault: UpstreamFault::Down, .. } | HealthSignal::OnlyWitnessDown { .. } => self.down_unanswered = true,
            HealthSignal::Served { witness: served } if served != witness_of(Endpoint::ISSUE) => {
                self.down_unanswered = false;
                self.connect_issue_down = None;
            }
            _ => {}
        }
        let at = self.instant(now);
        let moved = self.health.observe(signal, at);
        self.moved(moved, now);
    }

    pub(crate) fn down(&self) -> bool {
        matches!(self.health.phase(), HealthPhase::Outage | HealthPhase::Probing)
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
        self.health.next_probe_at().map(|probe| probe.saturating_duration_since(at))
    }

    pub(crate) fn gate_wait(&mut self, now: KstTime) -> Duration {
        self.probe_in(now).unwrap_or(REST_POLICY.probe_waits[0])
    }

    pub(crate) fn tick(&mut self, now: KstTime) {
        let at = self.instant(now);
        let moved = self.health.tick(at);
        self.moved(moved, now);
    }

    pub(crate) fn schema_broke(&self, endpoint: Endpoint, at: KstTime, until: KstTime) {
        let _ = self.notices.send(UpstreamNotice::SchemaBroke { endpoint, at, until });
    }

    pub(crate) fn report(&mut self, now: KstTime) -> SourceHealthReport {
        self.tick(now);
        let at = self.instant(now);
        self.health.report(at, now.unix().saturating_mul(1000))
    }

    pub(crate) fn watch(&self) -> watch::Receiver<HealthPhase> {
        self.phase.subscribe()
    }

    pub(crate) fn notices(&self) -> broadcast::Receiver<UpstreamNotice> {
        self.notices.subscribe()
    }

    fn moved(&mut self, moved: Option<HealthPhase>, now: KstTime) {
        let Some(phase) = moved else { return };
        self.phase.send_replace(phase);
        match phase {
            HealthPhase::Outage if self.outage_began.is_none() => {
                self.outage_began = Some(now);
                tracing::warn!(phase = phase.label(), "키움 REST가 상류 장애 상태로 들어갑니다");
                let _ = self.notices.send(UpstreamNotice::OutageBegan { at: now });
            }
            HealthPhase::Up => {
                if let Some(began) = self.outage_began.take() {
                    tracing::info!(%began, "키움 REST 상류 장애가 풀렸습니다");
                    let _ = self.notices.send(UpstreamNotice::OutageEnded { began, at: now });
                }
            }
            _ => tracing::info!(phase = phase.label(), "키움 REST 상류 상태가 바뀌었습니다"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alert::{MemorySink, Severity};
    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::error;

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

    #[test]
    fn a_wall_clock_step_back_does_not_stretch_the_shared_gate_wait() {
        let page = error::judge(ApiId::Ka10081, 200, "<html>점검</html>").unwrap_err();
        let started = KstTime::from_unix(1_800_000_000);
        let mut upstream = Upstream::default();
        upstream.tick(started);
        let outage_at = started.plus_secs(7200);
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10081)), Some(&page), outage_at);
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10099)), Some(&page), outage_at.plus_secs(1));
        assert_eq!(upstream.report(outage_at.plus_secs(1)).phase, HealthPhase::Outage);
        let stepped_back = outage_at.plus_secs(2 - 3600);
        let wait = upstream.gate_wait(stepped_back);
        assert!(wait.as_secs() <= 60, "시계가 1시간 되돌려진 뒤 관문 대기 {wait:?}");
        let later = upstream.gate_wait(stepped_back.plus_secs(40));
        assert!(later < wait, "되돌려진 시계가 다시 흐르면 대기도 줄어든다: {wait:?} -> {later:?}");
    }

    #[test]
    fn the_phase_after_a_successful_probe_is_not_down_for_reconnect_pacing() {
        let page = error::judge(ApiId::Ka10081, 200, "<html>점검</html>").unwrap_err();
        let mut upstream = Upstream::default();
        let start = KstTime::from_unix(1_800_000_000);
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10081)), Some(&page), start);
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10099)), Some(&page), start.plus_secs(1));
        assert!(upstream.down());
        upstream.answered(Witness::CANARY, None, start.plus_secs(35));
        assert_eq!(upstream.report(start.plus_secs(35)).phase, HealthPhase::Recovering);
        assert!(!upstream.down());
    }

    #[test]
    fn the_first_issue_auth_failure_after_a_down_answer_is_exempt_once_and_a_market_envelope_clears_it() {
        let page = error::judge(ApiId::Ka10081, 200, "<html>점검</html>").unwrap_err();
        let mut upstream = Upstream::default();
        let start = KstTime::from_unix(1_800_000_000);
        assert!(!upstream.take_issue_exemption());
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10081)), Some(&page), start);
        assert!(upstream.take_issue_exemption());
        assert!(!upstream.take_issue_exemption());
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10081)), Some(&page), start.plus_secs(1));
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10099)), None, start.plus_secs(2));
        assert!(!upstream.take_issue_exemption());
        upstream.answered(witness_of(Endpoint::from(ApiId::Ka10081)), Some(&page), start.plus_secs(3));
        upstream.answered(witness_of(Endpoint::ISSUE), None, start.plus_secs(4));
        assert!(upstream.take_issue_exemption(), "발급 응답은 판정 전에 표시를 지우지 않는다");
    }

    #[test]
    fn witnesses_differ_per_endpoint_and_never_collide_with_the_canary() {
        let bars = witness_of(Endpoint::from(ApiId::Ka10081));
        assert_ne!(bars, witness_of(Endpoint::from(ApiId::Ka10099)));
        assert_ne!(bars, witness_of(Endpoint::ISSUE));
        assert_ne!(bars, Witness::CANARY);
    }
}
