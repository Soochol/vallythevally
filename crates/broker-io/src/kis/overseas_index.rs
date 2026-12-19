use browser_contract::market_overview::{GlobalIndexId, GlobalIndexQuote};
use browser_contract::{ApiErrorReason, UnixSeconds};
use domain::KstDate;
use serde::Deserialize;

use super::api::KisApiId;
use super::rest::{KisRequest, KisRest};
use super::wire::{date_of, failure_of, kis_priority, one_or_many, parse_body};
use crate::market_source::{Priority, SourceError};

const DAILY_LOOKBACK_DAYS: i64 = 14;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OverseasIndexTarget {
    pub id: GlobalIndexId,
    pub market_div: &'static str,
    pub code: &'static str,
}

pub const OVERSEAS_INDEX_TARGETS: [OverseasIndexTarget; 6] = [
    OverseasIndexTarget { id: GlobalIndexId::Nasdaq, market_div: "N", code: "COMP" },
    OverseasIndexTarget { id: GlobalIndexId::Sp500, market_div: "N", code: "SPX" },
    OverseasIndexTarget { id: GlobalIndexId::Dow, market_div: "N", code: ".DJI" },
    OverseasIndexTarget { id: GlobalIndexId::Sox, market_div: "N", code: "SOX" },
    OverseasIndexTarget { id: GlobalIndexId::Vix, market_div: "N", code: "VIX" },
    OverseasIndexTarget { id: GlobalIndexId::UsdKrw, market_div: "X", code: "FX@KRW" },
];

pub struct KisOverseasIndices {
    rest: KisRest,
}

impl KisOverseasIndices {
    pub fn new(rest: KisRest) -> Self {
        KisOverseasIndices { rest }
    }

    pub async fn fetch_one(
        &self,
        target: OverseasIndexTarget,
        today: KstDate,
        now: UnixSeconds,
        priority: Priority,
    ) -> Result<Option<GlobalIndexQuote>, SourceError> {
        match self.fetch_minute(target, now, priority).await {
            Ok(Some(quote)) => Ok(Some(quote)),
            Ok(None) => self.fetch_daily(target, today, now, priority).await,
            Err(error) if blocks_fallback(&error) => Err(error),
            Err(error) => {
                tracing::debug!(id = ?target.id, code = target.code, %error, "해외 지수 분봉 응답을 받지 못해 일봉으로 조회합니다");
                self.fetch_daily(target, today, now, priority).await
            }
        }
    }

    async fn fetch_minute(
        &self,
        target: OverseasIndexTarget,
        now: UnixSeconds,
        priority: Priority,
    ) -> Result<Option<GlobalIndexQuote>, SourceError> {
        let query = vec![
            ("FID_COND_MRKT_DIV_CODE", target.market_div.to_owned()),
            ("FID_INPUT_ISCD", target.code.to_owned()),
            ("FID_HOUR_CLS_CODE", "0".to_owned()),
            ("FID_PW_DATA_INCU_YN", "Y".to_owned()),
        ];
        let page = self
            .rest
            .call(KisRequest::new(KisApiId::OverseasIndexMinuteChart, query, kis_priority(priority)))
            .await
            .map_err(|error| failure_of(&error))?;
        let body: OverseasIndexChartBody = parse_body(KisApiId::OverseasIndexMinuteChart, &page)?;
        Ok(body.output1.first().and_then(|summary| quote_from_summary(target.id, summary, now)))
    }

    async fn fetch_daily(
        &self,
        target: OverseasIndexTarget,
        today: KstDate,
        now: UnixSeconds,
        priority: Priority,
    ) -> Result<Option<GlobalIndexQuote>, SourceError> {
        let query = vec![
            ("FID_COND_MRKT_DIV_CODE", target.market_div.to_owned()),
            ("FID_INPUT_ISCD", target.code.to_owned()),
            ("FID_INPUT_DATE_1", today.add_days(-DAILY_LOOKBACK_DAYS).yyyymmdd()),
            ("FID_INPUT_DATE_2", today.yyyymmdd()),
            ("FID_PERIOD_DIV_CODE", "D".to_owned()),
        ];
        let page = self
            .rest
            .call(KisRequest::new(KisApiId::OverseasIndexDailyChart, query, kis_priority(priority)))
            .await
            .map_err(|error| failure_of(&error))?;
        let body: OverseasIndexChartBody = parse_body(KisApiId::OverseasIndexDailyChart, &page)?;
        if let Some(quote) = body.output1.first().and_then(|summary| quote_from_summary(target.id, summary, now)) {
            return Ok(Some(quote));
        }
        let summary_prev_close = body.output1.first().and_then(|summary| positive_decimal(&summary.ovrs_nmix_prdy_clpr));
        Ok(quote_from_daily_rows(target.id, &body.output2, summary_prev_close, now))
    }
}

fn blocks_fallback(error: &SourceError) -> bool {
    match error {
        SourceError::Failed(failure) => matches!(
            failure.reason,
            ApiErrorReason::AuthBlocked
                | ApiErrorReason::TokenInvalid
                | ApiErrorReason::TokenFile
                | ApiErrorReason::IssueInterval
                | ApiErrorReason::RateLimited
        ),
        SourceError::Malformed(_) | SourceError::UnknownSymbol => false,
    }
}

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value }
}

fn parse_decimal(text: &str) -> Option<f64> {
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

fn positive_decimal(text: &str) -> Option<f64> {
    parse_decimal(text).filter(|&v| v > 0.0)
}

fn apply_sign(value: f64, sign: &str) -> f64 {
    let signed = match sign.trim() {
        "1" | "2" => value.abs(),
        "4" | "5" => -value.abs(),
        "3" => 0.0,
        _ => value,
    };
    normalize_zero(signed)
}

fn build_quote(
    id: GlobalIndexId,
    price: f64,
    raw_change: &str,
    raw_sign: &str,
    raw_rate: &str,
    prev_close: Option<f64>,
    as_of: UnixSeconds,
) -> GlobalIndexQuote {
    let change = match parse_decimal(raw_change) {
        Some(raw) => apply_sign(raw, raw_sign),
        None => match prev_close {
            Some(prev) => normalize_zero(price - prev),
            None => 0.0,
        },
    };
    let change_rate = match parse_decimal(raw_rate) {
        Some(raw) => apply_sign(raw, raw_sign),
        None => match prev_close {
            Some(prev) => normalize_zero((change / prev) * 100.0),
            None => 0.0,
        },
    };
    GlobalIndexQuote { id, price, change, change_rate, as_of }
}

fn quote_from_summary(id: GlobalIndexId, summary: &OverseasSummaryRow, as_of: UnixSeconds) -> Option<GlobalIndexQuote> {
    let price = positive_decimal(&summary.ovrs_nmix_prpr)?;
    let prev_close = positive_decimal(&summary.ovrs_nmix_prdy_clpr);
    Some(build_quote(id, price, &summary.ovrs_nmix_prdy_vrss, &summary.prdy_vrss_sign, &summary.prdy_ctrt, prev_close, as_of))
}

fn quote_from_daily_rows(
    id: GlobalIndexId,
    rows: &[OverseasDailyRow],
    fallback_prev_close: Option<f64>,
    as_of: UnixSeconds,
) -> Option<GlobalIndexQuote> {
    let mut valid: Vec<(Option<KstDate>, usize, &OverseasDailyRow, f64)> = rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| {
            let price = positive_decimal(&row.ovrs_nmix_prpr)?;
            Some((date_of(&row.stck_bsop_date), index, row, price))
        })
        .collect();
    if valid.is_empty() {
        return None;
    }
    valid.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let (latest_date, _, latest, price) = valid[0];
    let prev_close = valid
        .iter()
        .skip(1)
        .find(|(date, _, _, _)| match (*date, latest_date) {
            (Some(prev), Some(curr)) => prev < curr,
            (_, None) => true,
            (None, Some(_)) => false,
        })
        .map(|(_, _, _, prev_price)| *prev_price)
        .or(fallback_prev_close);
    Some(build_quote(id, price, &latest.ovrs_nmix_prdy_vrss, &latest.prdy_vrss_sign, &latest.prdy_ctrt, prev_close, as_of))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OverseasIndexChartBody {
    #[serde(deserialize_with = "one_or_many")]
    output1: Vec<OverseasSummaryRow>,
    #[serde(deserialize_with = "one_or_many")]
    output2: Vec<OverseasDailyRow>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OverseasSummaryRow {
    ovrs_nmix_prpr: String,
    ovrs_nmix_prdy_vrss: String,
    prdy_vrss_sign: String,
    prdy_ctrt: String,
    ovrs_nmix_prdy_clpr: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OverseasDailyRow {
    stck_bsop_date: String,
    ovrs_nmix_prpr: String,
    ovrs_nmix_prdy_vrss: String,
    prdy_vrss_sign: String,
    prdy_ctrt: String,
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use domain::{KstDate, KstTime, TimeOfDay};
    use futures::future::BoxFuture;
    use kiwoom_core::secret::Secret;
    use market_time::Clock;
    use serde_json::{Value, json};

    use super::*;
    use crate::kis::auth::{KisAuth, KisCredentials, TokenGen};
    use crate::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        path: &'static str,
        tr_id: Option<String>,
        query: HashMap<String, String>,
    }

    struct FakeTransport {
        calls: Mutex<Vec<RecordedRequest>>,
        replies: Mutex<Vec<(Option<&'static str>, u16, Value)>>,
    }

    impl FakeTransport {
        fn new(replies: Vec<(Option<&'static str>, u16, Value)>) -> Arc<Self> {
            Arc::new(FakeTransport { calls: Mutex::default(), replies: Mutex::new(replies) })
        }

        fn calls(&self) -> Vec<RecordedRequest> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Transport for FakeTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let tr_id = request.header("tr_id").map(str::to_owned);
            let query: HashMap<String, String> = request.query.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect();
            self.calls.lock().unwrap().push(RecordedRequest { path: request.path, tr_id, query });
            let mut replies = self.replies.lock().unwrap();
            let pos = replies
                .iter()
                .position(|(expected_path, _, _)| expected_path.is_none_or(|p| p == request.path))
                .expect("대본에 없는 요청이다");
            let (_, status, body) = replies.remove(pos);
            Box::pin(async move { Ok(HttpResponse { status, tr_cont: None, body: body.to_string() }) })
        }
    }

    fn client(transport: Arc<FakeTransport>) -> (KisOverseasIndices, KstDate, UnixSeconds) {
        let day = KstDate::new(2026, 12, 18).unwrap();
        let now_kst = KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap());
        let clock = Clock::fake(now_kst);
        let auth = KisAuth::supplied(clock);
        auth.record_supplied(
            KisCredentials { app_key: Secret::new("FAKE-KEY".to_owned()), app_secret: Secret::new("FAKE-SECRET".to_owned()) },
            Secret::new("FAKE-TOKEN".to_owned()),
            TokenGen(1),
            now_kst,
            now_kst.plus_secs(3600),
        )
        .unwrap();
        let rest = KisRest::new(transport, auth);
        (KisOverseasIndices::new(rest), day, UnixSeconds(now_kst.unix()))
    }

    #[tokio::test]
    async fn parses_positive_negative_and_flat_signs_from_minute_chart() {
        let transport = FakeTransport::new(vec![
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "ovrs_nmix_prpr": "19500.25",
                        "ovrs_nmix_prdy_vrss": "-120.50",
                        "prdy_vrss_sign": "2",
                        "prdy_ctrt": "-0.62",
                        "ovrs_nmix_prdy_clpr": "19379.75"
                    }
                }),
            ),
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "ovrs_nmix_prpr": "5950.10",
                        "ovrs_nmix_prdy_vrss": "42.30",
                        "prdy_vrss_sign": "5",
                        "prdy_ctrt": "0.71",
                        "ovrs_nmix_prdy_clpr": "5992.40"
                    }
                }),
            ),
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "ovrs_nmix_prpr": "15.20",
                        "ovrs_nmix_prdy_vrss": "0.10",
                        "prdy_vrss_sign": "3",
                        "prdy_ctrt": "0.66",
                        "ovrs_nmix_prdy_clpr": "15.20"
                    }
                }),
            ),
        ]);
        let (indices, day, now) = client(transport.clone());

        let up = indices.fetch_one(OVERSEAS_INDEX_TARGETS[0], day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(up, GlobalIndexQuote { id: GlobalIndexId::Nasdaq, price: 19500.25, change: 120.5, change_rate: 0.62, as_of: now });

        let down = indices.fetch_one(OVERSEAS_INDEX_TARGETS[1], day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(down, GlobalIndexQuote { id: GlobalIndexId::Sp500, price: 5950.1, change: -42.3, change_rate: -0.71, as_of: now });

        let flat = indices.fetch_one(OVERSEAS_INDEX_TARGETS[4], day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(flat, GlobalIndexQuote { id: GlobalIndexId::Vix, price: 15.2, change: 0.0, change_rate: 0.0, as_of: now });

        let calls = transport.calls();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].path, "/uapi/overseas-price/v1/quotations/inquire-time-indexchartprice");
        assert_eq!(calls[0].tr_id.as_deref(), Some("FHKST03030200"));
        assert_eq!(calls[0].query.get("FID_COND_MRKT_DIV_CODE").map(String::as_str), Some("N"));
        assert_eq!(calls[0].query.get("FID_INPUT_ISCD").map(String::as_str), Some("COMP"));
        assert_eq!(calls[0].query.get("FID_HOUR_CLS_CODE").map(String::as_str), Some("0"));
        assert_eq!(calls[0].query.get("FID_PW_DATA_INCU_YN").map(String::as_str), Some("Y"));
    }

    #[tokio::test]
    async fn fetches_usd_krw_with_fx_market_div_and_code() {
        let transport = FakeTransport::new(vec![(
            Some(KisApiId::OverseasIndexMinuteChart.path()),
            200,
            json!({
                "rt_cd": "0",
                "msg_cd": "MCA00000",
                "output1": {
                    "ovrs_nmix_prpr": "1,435.50",
                    "ovrs_nmix_prdy_vrss": "6.50",
                    "prdy_vrss_sign": "2",
                    "prdy_ctrt": "0.45",
                    "ovrs_nmix_prdy_clpr": "1,429.00"
                }
            }),
        )]);
        let (indices, day, now) = client(transport.clone());
        let target = OVERSEAS_INDEX_TARGETS.iter().copied().find(|t| t.id == GlobalIndexId::UsdKrw).unwrap();

        let quote = indices.fetch_one(target, day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(quote, GlobalIndexQuote { id: GlobalIndexId::UsdKrw, price: 1435.5, change: 6.5, change_rate: 0.45, as_of: now });

        let calls = transport.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].query.get("FID_COND_MRKT_DIV_CODE").map(String::as_str), Some("X"));
        assert_eq!(calls[0].query.get("FID_INPUT_ISCD").map(String::as_str), Some("FX@KRW"));
    }

    #[tokio::test]
    async fn falls_back_to_daily_chart_when_minute_chart_returns_empty_or_zero_price() {
        let transport = FakeTransport::new(vec![
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "ovrs_nmix_prpr": "0.0000",
                        "ovrs_nmix_prdy_vrss": "0",
                        "prdy_vrss_sign": "3",
                        "prdy_ctrt": "0"
                    }
                }),
            ),
            (
                Some(KisApiId::OverseasIndexDailyChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "ovrs_nmix_prpr": "43828.06",
                        "ovrs_nmix_prdy_vrss": "86.06",
                        "prdy_vrss_sign": "5",
                        "prdy_ctrt": "0.20",
                        "ovrs_nmix_prdy_clpr": "43914.12"
                    }
                }),
            ),
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}}),
            ),
            (
                Some(KisApiId::OverseasIndexDailyChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {"ovrs_nmix_prpr": ""},
                    "output2": [
                        {"stck_bsop_date": "20261216", "ovrs_nmix_prpr": "5000.00"},
                        {"stck_bsop_date": "20261217", "ovrs_nmix_prpr": "5100.00"}
                    ]
                }),
            ),
        ]);
        let (indices, day, now) = client(transport.clone());

        let dow = indices.fetch_one(OVERSEAS_INDEX_TARGETS[2], day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(dow, GlobalIndexQuote { id: GlobalIndexId::Dow, price: 43828.06, change: -86.06, change_rate: -0.2, as_of: now });

        let sox = indices.fetch_one(OVERSEAS_INDEX_TARGETS[3], day, now, Priority::Background).await.unwrap().unwrap();
        assert_eq!(sox.id, GlobalIndexId::Sox);
        assert_eq!(sox.price, 5100.0);
        assert_eq!(sox.change, 100.0);
        assert!((sox.change_rate - 2.0).abs() < 1e-9);
        assert_eq!(sox.as_of, now);

        let calls = transport.calls();
        assert_eq!(calls.len(), 4);
        assert_eq!(calls[1].path, "/uapi/overseas-price/v1/quotations/inquire-daily-chartprice");
        assert_eq!(calls[1].tr_id.as_deref(), Some("FHKST03030100"));
        assert_eq!(calls[1].query.get("FID_INPUT_DATE_1").map(String::as_str), Some("20261204"));
        assert_eq!(calls[1].query.get("FID_INPUT_DATE_2").map(String::as_str), Some("20261218"));
        assert_eq!(calls[1].query.get("FID_PERIOD_DIV_CODE").map(String::as_str), Some("D"));
    }

    #[tokio::test]
    async fn malformed_or_zero_price_in_both_minute_and_daily_returns_none() {
        let transport = FakeTransport::new(vec![
            (
                Some(KisApiId::OverseasIndexMinuteChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {"ovrs_nmix_prpr": "N/A"}
                }),
            ),
            (
                Some(KisApiId::OverseasIndexDailyChart.path()),
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {"ovrs_nmix_prpr": "0"},
                    "output2": [{"stck_bsop_date": "20261217", "ovrs_nmix_prpr": "-5.0"}]
                }),
            ),
        ]);
        let (indices, day, now) = client(transport);

        let result = indices.fetch_one(OVERSEAS_INDEX_TARGETS[0], day, now, Priority::Background).await.unwrap();
        assert_eq!(result, None);
    }
}
