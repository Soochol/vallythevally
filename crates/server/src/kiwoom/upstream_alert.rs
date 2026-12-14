use std::sync::Arc;

use tokio::sync::broadcast;

use broker_io::kiwoom::upstream::UpstreamNotice;
use crate::alert::{AlertCode, AlertSink, AlertSource, Fingerprint, FormattedMessage, escape_html};

const REST_TARGET: &str = "kiwoom-rest";

pub fn message(notice: UpstreamNotice) -> FormattedMessage {
    match notice {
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
        if let Err(failure) = sink.send(&message(notice)).await {
            tracing::warn!(sink = sink.name(), ?notice, %failure, "키움 REST 상태 알림을 보내지 못했습니다");
        }
    }
}

#[cfg(test)]
mod tests {
    use domain::KstTime;

    use super::*;
    use crate::alert::{MemorySink, Severity};
    use crate::kiwoom::api::{ApiId, Endpoint};

    #[tokio::test]
    async fn each_notice_becomes_one_operator_alert_with_its_own_code_and_target() {
        let (sender, receiver) = broadcast::channel(16);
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
}
