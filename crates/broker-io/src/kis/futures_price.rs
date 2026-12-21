use std::collections::BTreeMap;

use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use serde::Deserialize;

use super::api::KisApiId;
use super::futures_master::FuturesContract;
use super::rest::{KisRequest, KisRest};
use super::wire::{clock_of, date_of, failure_of, float, kis_priority, one_or_many, parse_body, signed_whole};
use crate::market_source::{FuturesMinuteBackfill, FuturesMinuteBar, FuturesPriceQuote, FuturesPriceSource, Priority, SourceError};

const MAX_MINUTE_PAGES: usize = 8;
const SESSION_OPEN: TimeOfDay = match TimeOfDay::hms(8, 45, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const SESSION_CLOSE: TimeOfDay = match TimeOfDay::hms(15, 45, 0) {
    Some(time) => time,
    None => unreachable!(),
};

pub struct KisFuturesPrice {
    rest: KisRest,
}

impl KisFuturesPrice {
    pub fn new(rest: KisRest) -> Self {
        KisFuturesPrice { rest }
    }
}

impl FuturesPriceSource for KisFuturesPrice {
    fn is_open(&self) -> bool {
        self.rest.auth().halted().is_none()
    }

    fn current_price(&self, contract: &FuturesContract, priority: Priority) -> BoxFuture<'_, Result<FuturesPriceQuote, SourceError>> {
        let code = contract.code.clone();
        let month = contract.month_yyyymm();
        Box::pin(async move {
            let query = vec![("FID_COND_MRKT_DIV_CODE", "F".to_owned()), ("FID_INPUT_ISCD", code.clone())];
            let page = self.rest.call(KisRequest::new(KisApiId::FuturesPrice, query, kis_priority(priority))).await.map_err(|e| failure_of(&e))?;
            let body: FuturesPriceBody = parse_body(KisApiId::FuturesPrice, &page)?;
            let row = body.output1.first().ok_or_else(empty_price_error)?;
            let price = positive_float(&row.futs_prpr).ok_or_else(empty_price_error)?;
            let base_price = positive_float(&row.futs_sdpr).ok_or_else(empty_price_error)?;
            let basis = parse_float(&row.mrkt_basis).or_else(|| parse_float(&row.basis));
            let open_interest = parse_signed_i64(&row.hts_otst_stpl_qty);
            let volume = parse_signed_i64(&row.acml_vol);
            Ok(FuturesPriceQuote { contract_code: code, contract_month: month, price, base_price, basis, open_interest, volume })
        })
    }

    fn minute_bars(&self, contract: &FuturesContract, date: KstDate, up_to: TimeOfDay, priority: Priority) -> BoxFuture<'_, Result<FuturesMinuteBackfill, SourceError>> {
        let code = contract.code.clone();
        Box::pin(async move {
            let mut cursor_time = up_to;
            let mut base_price: Option<f64> = None;
            let mut bars_by_at: BTreeMap<KstTime, FuturesMinuteBar> = BTreeMap::new();

            for _ in 0..MAX_MINUTE_PAGES {
                let query = vec![
                    ("FID_COND_MRKT_DIV_CODE", "F".to_owned()),
                    ("FID_INPUT_ISCD", code.clone()),
                    ("FID_HOUR_CLS_CODE", "60".to_owned()),
                    ("FID_PW_DATA_INCU_YN", "N".to_owned()),
                    ("FID_FAKE_TICK_INCU_YN", "N".to_owned()),
                    ("FID_INPUT_DATE_1", date.yyyymmdd()),
                    ("FID_INPUT_HOUR_1", hhmmss(cursor_time)),
                ];
                let page = self.rest.call(KisRequest::new(KisApiId::FuturesMinuteChart, query, kis_priority(priority))).await.map_err(|e| failure_of(&e))?;
                let body: FuturesMinuteBody = parse_body(KisApiId::FuturesMinuteChart, &page)?;
                if base_price.is_none() {
                    base_price = body
                        .output1
                        .first()
                        .and_then(|summary| positive_float(&summary.futs_sdpr).or_else(|| positive_float(&summary.futs_prdy_clpr)));
                }
                let mut earliest_on_page: Option<TimeOfDay> = None;
                for row in &body.output2 {
                    if date_of(&row.stck_bsop_date) != Some(date) {
                        continue;
                    }
                    let Some(raw_time) = clock_of(&row.stck_cntg_hour) else {
                        continue;
                    };
                    let Some(floored_time) = floor_time_to_minute(raw_time) else {
                        continue;
                    };
                    let Some(price) = positive_float(&row.futs_prpr) else {
                        continue;
                    };
                    earliest_on_page = Some(earliest_on_page.map_or(floored_time, |prev| prev.min(floored_time)));
                    if (SESSION_OPEN..=SESSION_CLOSE).contains(&floored_time) {
                        let at = KstTime::from_kst_civil(date, floored_time);
                        bars_by_at.entry(at).or_insert(FuturesMinuteBar { at, price, volume: parse_signed_i64(&row.cntg_vol) });
                    }
                }
                let Some(earliest) = earliest_on_page else {
                    break;
                };
                if earliest <= SESSION_OPEN {
                    break;
                }
                let Some(next_cursor) = prev_minute(earliest) else {
                    break;
                };
                if next_cursor >= cursor_time {
                    break;
                }
                cursor_time = next_cursor;
            }

            if bars_by_at.is_empty() {
                return Err(empty_minute_error());
            }
            Ok(FuturesMinuteBackfill { base_price, bars: bars_by_at.into_values().collect() })
        })
    }
}

fn empty_price_error() -> SourceError {
    SourceError::Malformed("한투 지수선물 시세 응답이 비어 있습니다".to_owned())
}

fn empty_minute_error() -> SourceError {
    SourceError::Malformed("한투 지수선물 분봉 응답이 비어 있습니다".to_owned())
}

fn parse_float(text: &str) -> Option<f64> {
    let trimmed = text.trim();
    if trimmed.contains(',') {
        let cleaned: String = trimmed.chars().filter(|c| *c != ',').collect();
        float(&cleaned)
    } else {
        float(trimmed)
    }
}

fn positive_float(text: &str) -> Option<f64> {
    parse_float(text).filter(|&v| v > 0.0)
}

fn parse_signed_i64(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    signed_whole(trimmed.strip_prefix('+').unwrap_or(trimmed))
}

fn hhmmss(time: TimeOfDay) -> String {
    let secs = time.secs();
    format!("{:02}{:02}{:02}", secs / 3600, (secs / 60) % 60, secs % 60)
}

fn floor_time_to_minute(time: TimeOfDay) -> Option<TimeOfDay> {
    let secs = (time.secs() / 60) * 60;
    TimeOfDay::hms(secs / 3600, (secs / 60) % 60, 0)
}

fn prev_minute(time: TimeOfDay) -> Option<TimeOfDay> {
    let secs = time.secs().checked_sub(60)?;
    TimeOfDay::hms(secs / 3600, (secs / 60) % 60, 0)
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FuturesPriceBody {
    #[serde(deserialize_with = "one_or_many")]
    output1: Vec<FuturesPriceRow>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FuturesPriceRow {
    futs_prpr: String,
    futs_sdpr: String,
    mrkt_basis: String,
    basis: String,
    hts_otst_stpl_qty: String,
    acml_vol: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FuturesMinuteBody {
    #[serde(deserialize_with = "one_or_many")]
    output1: Vec<FuturesMinuteSummary>,
    #[serde(deserialize_with = "one_or_many")]
    output2: Vec<FuturesMinuteRow>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FuturesMinuteSummary {
    futs_sdpr: String,
    futs_prdy_clpr: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FuturesMinuteRow {
    stck_bsop_date: String,
    stck_cntg_hour: String,
    futs_prpr: String,
    cntg_vol: String,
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
    use crate::kis::futures_master::second_thursday;
    use crate::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        path: &'static str,
        tr_id: Option<String>,
        query: HashMap<String, String>,
    }

    struct FakeTransport {
        calls: Mutex<Vec<RecordedRequest>>,
        replies: Mutex<Vec<(u16, Value)>>,
    }

    impl FakeTransport {
        fn new(replies: Vec<(u16, Value)>) -> Arc<Self> {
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
            let (status, body) = self.replies.lock().unwrap().remove(0);
            Box::pin(async move { Ok(HttpResponse { status, tr_cont: None, body: body.to_string() }) })
        }
    }

    fn sample_contract() -> FuturesContract {
        FuturesContract {
            code: "A01612".into(),
            name: "코스피200 F 202612".into(),
            year: 2026,
            month: 12,
            expiry: second_thursday(2026, 12).unwrap(),
        }
    }

    fn build_client(transport: Arc<FakeTransport>) -> KisFuturesPrice {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let now = KstTime::from_kst_civil(day, TimeOfDay::hms(10, 5, 0).unwrap());
        let auth = KisAuth::supplied(Clock::fake(now));
        auth.record_supplied(
            KisCredentials { app_key: Secret::new("FAKE-KEY".into()), app_secret: Secret::new("FAKE-SECRET".into()) },
            Secret::new("FAKE-TOKEN".into()),
            TokenGen(1),
            now,
            now.plus_secs(3600),
        )
        .unwrap();
        KisFuturesPrice::new(KisRest::new(transport, auth))
    }

    #[tokio::test]
    async fn current_price_parses_quote_fields_and_basis_fallback() {
        let transport = FakeTransport::new(vec![
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {
                        "futs_prpr": "365.45",
                        "futs_sdpr": "362.10",
                        "mrkt_basis": "0.42",
                        "hts_otst_stpl_qty": "312450",
                        "acml_vol": "128900"
                    }
                }),
            ),
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": [{
                        "futs_prpr": "366.00",
                        "futs_sdpr": "362.10",
                        "mrkt_basis": "",
                        "basis": "-0.15",
                        "hts_otst_stpl_qty": "",
                        "acml_vol": ""
                    }]
                }),
            ),
        ]);
        let client = build_client(transport.clone());
        let contract = sample_contract();

        let quote = client.current_price(&contract, Priority::Background).await.unwrap();
        assert_eq!(
            quote,
            FuturesPriceQuote {
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 365.45,
                base_price: 362.10,
                basis: Some(0.42),
                open_interest: Some(312_450),
                volume: Some(128_900),
            }
        );

        let fallback = client.current_price(&contract, Priority::Background).await.unwrap();
        assert_eq!(fallback.basis, Some(-0.15));
        assert_eq!(fallback.open_interest, None);
        assert_eq!(fallback.volume, None);

        let calls = transport.calls();
        assert_eq!(calls[0].path, "/uapi/domestic-futureoption/v1/quotations/inquire-price");
        assert_eq!(calls[0].tr_id.as_deref(), Some("FHMIF10000000"));
        assert_eq!(calls[0].query.get("FID_COND_MRKT_DIV_CODE").map(String::as_str), Some("F"));
        assert_eq!(calls[0].query.get("FID_INPUT_ISCD").map(String::as_str), Some("A01612"));
    }

    #[tokio::test]
    async fn current_price_rejects_empty_or_zero_responses() {
        let payloads = vec![
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}}),
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": []}),
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {"futs_prpr": "", "futs_sdpr": "362.10"}}),
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {"futs_prpr": "0.00", "futs_sdpr": "362.10"}}),
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {"futs_prpr": "365.45", "futs_sdpr": ""}}),
            json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {"futs_prpr": "365.45", "futs_sdpr": "0"}}),
        ];
        let transport = FakeTransport::new(payloads.into_iter().map(|body| (200, body)).collect());
        let client = build_client(transport);
        let contract = sample_contract();

        for _ in 0..6 {
            let err = client.current_price(&contract, Priority::Background).await.unwrap_err();
            assert!(matches!(err, SourceError::Malformed(_)), "{err:?}");
        }
    }

    #[tokio::test]
    async fn minute_bars_paginates_backwards_floors_minutes_deduplicates_and_rejects_empty() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let transport = FakeTransport::new(vec![
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {"futs_sdpr": "362.10"},
                    "output2": [
                        {"stck_bsop_date": "20261209", "stck_cntg_hour": "084830", "futs_prpr": "364.20", "cntg_vol": "120"},
                        {"stck_bsop_date": "20261209", "stck_cntg_hour": "084800", "futs_prpr": "364.10", "cntg_vol": "100"},
                        {"stck_bsop_date": "20261209", "stck_cntg_hour": "084700", "futs_prpr": "363.80", "cntg_vol": "90"}
                    ]
                }),
            ),
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {},
                    "output2": [
                        {"stck_bsop_date": "20261209", "stck_cntg_hour": "084600", "futs_prpr": "363.50", "cntg_vol": "80"},
                        {"stck_bsop_date": "20261209", "stck_cntg_hour": "084500", "futs_prpr": "363.00", "cntg_vol": "70"},
                        {"stck_bsop_date": "20261208", "stck_cntg_hour": "154500", "futs_prpr": "362.10", "cntg_vol": "50"}
                    ]
                }),
            ),
            (
                200,
                json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}, "output2": []}),
            ),
        ]);
        let client = build_client(transport.clone());
        let contract = sample_contract();

        let backfill = client.minute_bars(&contract, day, TimeOfDay::hms(8, 48, 0).unwrap(), Priority::Background).await.unwrap();
        assert_eq!(backfill.base_price, Some(362.10));
        assert_eq!(backfill.bars.len(), 4);
        let at = |m| KstTime::from_kst_civil(day, TimeOfDay::hms(8, m, 0).unwrap());
        assert_eq!(
            backfill.bars,
            vec![
                FuturesMinuteBar { at: at(45), price: 363.00, volume: Some(70) },
                FuturesMinuteBar { at: at(46), price: 363.50, volume: Some(80) },
                FuturesMinuteBar { at: at(47), price: 363.80, volume: Some(90) },
                FuturesMinuteBar { at: at(48), price: 364.20, volume: Some(120) },
            ]
        );

        let empty_err = client.minute_bars(&contract, day, TimeOfDay::hms(8, 48, 0).unwrap(), Priority::Background).await.unwrap_err();
        assert!(matches!(empty_err, SourceError::Malformed(_)), "{empty_err:?}");

        let calls = transport.calls();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].path, "/uapi/domestic-futureoption/v1/quotations/inquire-time-fuopchartprice");
        assert_eq!(calls[0].tr_id.as_deref(), Some("FHKIF03020200"));
        assert_eq!(calls[0].query.get("FID_INPUT_DATE_1").map(String::as_str), Some("20261209"));
        assert_eq!(calls[0].query.get("FID_INPUT_HOUR_1").map(String::as_str), Some("084800"));
        assert_eq!(calls[1].query.get("FID_INPUT_HOUR_1").map(String::as_str), Some("084600"));
    }
}
