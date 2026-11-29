use std::sync::Arc;

use domain::KstTime;

use super::types::{AccumulateRun, Outcome, RuleMode, RunTrigger, SkipReason};
use crate::alert::{AlertCode, AlertSink, AlertSource, Fingerprint, FormattedMessage, escape_html};

fn reason_label(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::Paused => "전체 일시정지",
        SkipReason::AccountUnavailable => "계좌 미연결 · 주문 불가",
        SkipReason::Halted => "거래정지 종목",
        SkipReason::ViActive => "VI 발동 중",
        SkipReason::NoPrice => "현재가 없음",
        SkipReason::OverPriceCap => "매수 상한가 초과",
        SkipReason::UnderOneShare => "1주 미만 예산",
        SkipReason::OverDailyLimit => "일일 한도 초과",
        SkipReason::NeedsConfirmation => "고액 확인 필요",
        SkipReason::InsufficientCash => "예수금 부족",
        SkipReason::Unfilled => "전량 미체결",
        SkipReason::Missed => "예정 시각 지남",
        SkipReason::LiveNotReady => "실주문 미연결",
        SkipReason::BrokerRejected => "증권사 거절",
        SkipReason::UnknownOutcome => "발주 결과 불명",
    }
}

fn mode_label(mode: RuleMode) -> &'static str {
    match mode {
        RuleMode::DryRun => "모의 실행",
        RuleMode::Live => "실주문",
    }
}

pub fn format_alert(run: &AccumulateRun, mode: RuleMode, reason: SkipReason, now: KstTime) -> FormattedMessage {
    let code = if run.outcome == Outcome::Failed { AlertCode::AccumulateFailed } else { AlertCode::AccumulateSkipped };
    let severity = code.default_severity();
    let fingerprint = Fingerprint::new(AlertSource::Accumulate, code, format!("{}:{}", run.rule_id, run.trading_day.yyyymmdd()));
    let heading = if run.outcome == Outcome::Failed { "주식 모으기 실패" } else { "주식 모으기 스킵" };
    let reason_text = reason_label(reason);
    let mode_text = mode_label(mode);
    let stamp = now.to_string();
    let day = run.trading_day.yyyymmdd();
    let badge = severity.badge();

    let html = [
        format!("{badge} <b>[{heading}] {}</b>", escape_html(reason_text)),
        format!("종목: <code>{}</code> · 규칙: <code>{}</code> · {}", escape_html(run.code.as_str()), escape_html(&run.rule_id), escape_html(mode_text)),
        format!("관측일: {day} · 시각: {stamp}"),
    ]
    .join("\n");

    let plain = [
        format!("[{heading}] {reason_text}"),
        format!("종목: {} · 규칙: {} · {mode_text}", run.code.as_str(), run.rule_id),
        format!("관측일: {day} · 시각: {stamp}"),
    ]
    .join("\n");

    FormattedMessage { html, plain, silent: false, severity, fingerprint }
}

pub async fn notify_if_needed(sink: Option<&Arc<dyn AlertSink>>, run: &AccumulateRun, mode: RuleMode, now: KstTime) -> bool {
    if run.trigger == RunTrigger::Manual {
        return false;
    }
    let Some(reason) = run.reason.filter(|reason| reason.should_notify()) else {
        return false;
    };
    let Some(sink) = sink else {
        return false;
    };
    let message = format_alert(run, mode, reason, now);
    match sink.send(&message).await {
        Ok(()) => true,
        Err(failure) => {
            tracing::warn!(sink = sink.name(), rule_id = %run.rule_id, code = run.code.as_str(), %failure, "주식 모으기 텔레그램 알림을 보내지 못했습니다");
            false
        }
    }
}
