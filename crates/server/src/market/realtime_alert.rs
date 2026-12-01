use std::sync::Arc;

use domain::KstTime;
use tokio::sync::watch;

use crate::alert::{AlertCode, AlertSink, AlertSource, Fingerprint, FormattedMessage, escape_html};
use crate::api::RealtimeState;
use crate::clock::Clock;

const TARGET: &str = "realtime";

fn message(code: AlertCode, heading: &str, detail: &str, now: KstTime) -> FormattedMessage {
    let severity = code.default_severity();
    let stamp = now.to_string();
    FormattedMessage {
        html: format!("{} <b>[{heading}]</b>\n{}\n시각: {stamp}", severity.badge(), escape_html(detail)),
        plain: format!("[{heading}]\n{detail}\n시각: {stamp}"),
        silent: false,
        severity,
        fingerprint: Fingerprint::new(AlertSource::ServerWatch, code, TARGET),
    }
}

pub fn halted_message(now: KstTime) -> FormattedMessage {
    message(AlertCode::RealtimeHalted, "실시간 멈춤", "시세 실시간이 멈췄습니다. 화면의 '실시간 다시 연결'을 누르면 서버를 다시 켜지 않고 다시 연결합니다. 조회는 그대로 됩니다", now)
}

pub fn recovered_message(now: KstTime) -> FormattedMessage {
    message(AlertCode::IncidentResolved, "실시간 다시 연결됨", "멈췄던 시세 실시간이 다시 연결됐습니다", now)
}

pub async fn notify_halts(mut realtime: watch::Receiver<RealtimeState>, sink: Arc<dyn AlertSink>, clock: Clock) {
    let mut halted = *realtime.borrow_and_update() == RealtimeState::Halted;
    while realtime.changed().await.is_ok() {
        let state = *realtime.borrow_and_update();
        let message = match (state, halted) {
            (RealtimeState::Halted, false) => halted_message(clock.now()),
            (RealtimeState::Live, true) => recovered_message(clock.now()),
            (RealtimeState::NotConnected, _) => {
                halted = false;
                continue;
            }
            _ => continue,
        };
        halted = state == RealtimeState::Halted;
        if let Err(failure) = sink.send(&message).await {
            tracing::warn!(sink = sink.name(), ?state, %failure, "실시간 멈춤 알림을 보내지 못했습니다");
        }
    }
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::alert::MemorySink;

    async fn settle() {
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_halt_and_the_recovery_after_it_each_send_one_message() {
        let (state, realtime) = watch::channel(RealtimeState::Live);
        let sink = MemorySink::new();
        let clock = Clock::fake(crate::clock::kst(KstDate::new(2026, 12, 1).unwrap(), 9, 0, 43));
        tokio::spawn(notify_halts(realtime, Arc::new(sink.clone()), clock));
        settle().await;
        for next in [RealtimeState::Reconnecting, RealtimeState::Live, RealtimeState::Halted, RealtimeState::Reconnecting, RealtimeState::Halted, RealtimeState::Reconnecting, RealtimeState::Live, RealtimeState::Reconnecting, RealtimeState::Live] {
            state.send_replace(next);
            settle().await;
        }
        let codes: Vec<AlertCode> = sink.messages().iter().map(|message| message.fingerprint.code).collect();
        assert_eq!(codes, [AlertCode::RealtimeHalted, AlertCode::IncidentResolved]);
        assert!(sink.messages()[0].plain.contains("실시간 멈춤"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_halt_ended_by_disconnecting_sends_no_recovery() {
        let (state, realtime) = watch::channel(RealtimeState::Live);
        let sink = MemorySink::new();
        let clock = Clock::fake(crate::clock::kst(KstDate::new(2026, 12, 1).unwrap(), 9, 0, 43));
        tokio::spawn(notify_halts(realtime, Arc::new(sink.clone()), clock));
        settle().await;
        for next in [RealtimeState::Halted, RealtimeState::NotConnected, RealtimeState::Reconnecting, RealtimeState::Live] {
            state.send_replace(next);
            settle().await;
        }
        let codes: Vec<AlertCode> = sink.messages().iter().map(|message| message.fingerprint.code).collect();
        assert_eq!(codes, [AlertCode::RealtimeHalted]);
    }
}
