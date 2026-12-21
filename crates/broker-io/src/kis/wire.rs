use domain::{KstDate, TimeOfDay};
use serde::{Deserialize, Deserializer};

use super::api::KisApiId;
use super::error::Category;
use super::rest::{KisError, KisPage, Priority as KisPriority};
use browser_contract::{ApiErrorCode, ApiErrorReason};
use crate::market_source::{Priority, SourceError, SourceFailure};

pub fn kis_priority(priority: Priority) -> KisPriority {
    match priority {
        Priority::Order => KisPriority::Order,
        Priority::Screen => KisPriority::Screen,
        Priority::ScreenBulk => KisPriority::ScreenBulk,
        Priority::Recovery => KisPriority::Recovery,
        Priority::Background => KisPriority::Background,
    }
}

pub fn clock_of(text: &str) -> Option<TimeOfDay> {
    let text = text.trim();
    (text.len() == 6 && text.bytes().all(|b| b.is_ascii_digit())).then(|| TimeOfDay::hms(text[0..2].parse().ok()?, text[2..4].parse().ok()?, text[4..6].parse().ok()?))?
}

pub fn date_of(text: &str) -> Option<KstDate> {
    KstDate::parse_yyyymmdd(text.trim())
}

pub fn centi(text: &str) -> Option<u64> {
    let text: String = text.trim().chars().filter(|c| *c != ',').collect();
    let (whole_part, fraction) = text.split_once('.').unwrap_or((text.as_str(), ""));
    if whole_part.is_empty() && fraction.is_empty() || !whole_part.bytes().chain(fraction.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits: Vec<u64> = fraction.bytes().map(|b| u64::from(b - b'0')).collect();
    let hundredths = digits.first().copied().unwrap_or(0) * 10 + digits.get(1).copied().unwrap_or(0) + u64::from(digits.get(2).copied().unwrap_or(0) >= 5);
    let whole_part: u64 = if whole_part.is_empty() { 0 } else { whole_part.parse().ok()? };
    whole_part.checked_mul(100)?.checked_add(hundredths)
}

pub fn whole(text: &str) -> Option<u64> {
    centi(text).and_then(|c| c.checked_add(50)).map(|c| c / 100)
}

pub fn signed_whole(text: &str) -> Option<i64> {
    let text = text.trim();
    match text.strip_prefix('-') {
        Some(rest) => whole(rest).and_then(|n| i64::try_from(n).ok()).map(|n| -n),
        None => whole(text.strip_prefix('+').unwrap_or(text)).and_then(|n| i64::try_from(n).ok()),
    }
}

pub fn float(text: &str) -> Option<f64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = if trimmed.contains(',') {
        let cleaned: String = trimmed.chars().filter(|c| *c != ',').collect();
        cleaned.parse::<f64>().ok()
    } else {
        trimmed.parse::<f64>().ok()
    };
    parsed.filter(|v| v.is_finite())
}

pub fn one_or_many<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany<T> {
        Many(Vec<T>),
        One(T),
    }
    Ok(match Option::<OneOrMany<T>>::deserialize(deserializer)? {
        Some(OneOrMany::Many(rows)) => rows,
        Some(OneOrMany::One(row)) => vec![row],
        None => Vec::new(),
    })
}

pub fn parse_body<T: for<'de> Deserialize<'de>>(api: KisApiId, page: &KisPage) -> Result<T, SourceError> {
    serde_json::from_str(&page.body).map_err(|e| {
        tracing::error!(tr_id = api.tr_id(), error = %e, "한투 응답을 읽지 못했습니다");
        SourceError::Malformed(format!("한투 응답을 읽지 못했습니다({})", api.tr_id()))
    })
}

fn reason_of(category: Category) -> ApiErrorReason {
    match category {
        Category::RateLimited => ApiErrorReason::RateLimited,
        Category::TokenInvalid => ApiErrorReason::TokenInvalid,
        Category::IssueLimited => ApiErrorReason::IssueInterval,
        Category::BusinessRejected => ApiErrorReason::BusinessRejected,
        Category::AuthBlocked => ApiErrorReason::AuthBlocked,
        Category::Transient => ApiErrorReason::KiwoomUnreachable,
        Category::Unknown | Category::SeatsExceeded | Category::InUseElsewhere => ApiErrorReason::UnknownFailure,
    }
}

pub fn failure_of(error: &KisError) -> SourceError {
    let unavailable = |reason| SourceFailure::new(ApiErrorCode::KiwoomUnavailable, reason, error.to_string());
    let failure = match error {
        KisError::Failed(failure) => unavailable(reason_of(failure.category())),
        KisError::PathClosed { failure, until } => SourceFailure { retry_at: Some(*until), ..unavailable(reason_of(failure.category())) },
        KisError::Stopped(failure) if matches!(failure.category(), Category::AuthBlocked | Category::TokenInvalid) => {
            SourceFailure { code: ApiErrorCode::KiwoomAuthFailed, reason: ApiErrorReason::AuthBlocked, manual_action_required: true, ..unavailable(ApiErrorReason::AuthBlocked) }
        }
        KisError::Stopped(_) => unavailable(ApiErrorReason::UnknownFailure),
        KisError::Gated { until } => SourceFailure { retry_at: Some(*until), ..unavailable(ApiErrorReason::IssueInterval) },
        KisError::TokenFile(_) => SourceFailure { code: ApiErrorCode::KiwoomAuthFailed, manual_action_required: true, ..unavailable(ApiErrorReason::TokenFile) },
        KisError::TokenNotSupplied => unavailable(ApiErrorReason::TokenInvalid),
        KisError::Transport(transport) => unavailable(if transport.timed_out { ApiErrorReason::KiwoomTimeout } else { ApiErrorReason::KiwoomUnreachable }),
        KisError::BadTokenResponse => unavailable(ApiErrorReason::Protocol),
        KisError::QueueGone => unavailable(ApiErrorReason::KiwoomUnreachable),
    };
    SourceError::Failed(failure)
}

#[cfg(test)]
mod tests {
    use domain::KstTime;

    use super::*;

    #[test]
    fn numbers_are_read_in_centi_and_whole_units() {
        assert_eq!(centi("71000"), Some(7_100_000));
        assert_eq!(centi("2705.38"), Some(270_538));
        assert_eq!(centi("2705.385"), Some(270_539));
        assert_eq!(centi("1,234.5"), Some(123_450));
        assert_eq!(centi(""), None);
        assert_eq!(centi("-3"), None);
        assert_eq!(centi("abc"), None);
        assert_eq!(whole("5421.00"), Some(5_421));
        assert_eq!(signed_whole("-1103.4"), Some(-1_103));
        assert_eq!(signed_whole("+1,200"), Some(1_200));
        assert_eq!(signed_whole("+"), None);
        assert_eq!(float("12.50"), Some(12.5));
        assert_eq!(float("1,234.50"), Some(1_234.5));
        assert_eq!(float(""), None);
    }

    #[test]
    fn a_closed_path_tells_when_to_ask_again() {
        let failure = crate::kis::error::judge_market(502, "").unwrap();
        let until = KstTime::from_unix(1_794_152_040);
        let SourceError::Failed(shown) = failure_of(&KisError::PathClosed { failure, until }) else { panic!("실패다") };
        assert_eq!((shown.reason, shown.retry_at), (ApiErrorReason::KiwoomUnreachable, Some(until)));
    }
}
