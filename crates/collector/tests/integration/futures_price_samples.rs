use std::io::{Cursor, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use broker_io::kis::api::KisApiId;
use broker_io::kis::auth::KisAuth;
use broker_io::kis::futures_master::{FuturesMasterDownload, FuturesMasterError};
use broker_io::kis::rest::KisRest;
use broker_io::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kis::transport::{HttpRequest as KisRequest, HttpResponse as KisResponse, Transport as KisTransport, TransportError as KisTransportError};
use browser_contract::Market as ApiMarket;
use collector::protocol::KeyName;
use collector::shared::{IntradaySamplesJob, JobCall, Market, SharedJob, Slice};
use domain::{KstDate, KstTime};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::config::{KisCredentials, Secret};
use server::market_overview::{Sample, SampleValue};
use server::market_source::IndexFutures;
use shared_data::Broker;

const KIS_APP_KEY: &str = "FAKE-KIS-APPKEY-futures-samples";
const KIS_APP_SECRET: &str = "FAKE-KIS-SECRET-futures-samples";

fn day() -> KstDate {
    KstDate::new(2026, 12, 9).unwrap()
}

fn at(h: u32, m: u32) -> KstTime {
    kst(day(), h, m, 0)
}

fn synthetic_master_zip() -> Vec<u8> {
    let text = [
        "1|A01612|KR4A01612000|KOSPI200 F 202612|0|0.00|1|2001|KOSPI200",
        "1|A01703|KR4A01703000|KOSPI200 F 202703|0|0.00|2|2001|KOSPI200",
    ]
    .join("\r\n");
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        writer.start_file("fo_idx_code_mts.mst", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(text.as_bytes()).unwrap();
        writer.finish().unwrap();
    }
    cursor.into_inner()
}

struct FakeMaster {
    archive: Vec<u8>,
}

impl FuturesMasterDownload for FakeMaster {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
        let bytes = self.archive.clone();
        Box::pin(async move { Ok(bytes) })
    }
}

struct RecordedCall {
    tr_id: Option<String>,
}

#[derive(Clone, Default)]
struct FakeKis {
    calls: Arc<Mutex<Vec<RecordedCall>>>,
    fail_price_500: Arc<AtomicBool>,
    empty_price_output: Arc<AtomicBool>,
    empty_minute_output: Arc<AtomicBool>,
}

impl FakeKis {
    fn count_tr(&self, tr_id: &str) -> usize {
        self.calls.lock().unwrap().iter().filter(|call| call.tr_id.as_deref() == Some(tr_id)).count()
    }
}

impl KisTransport for FakeKis {
    fn send(&self, request: KisRequest) -> BoxFuture<'static, Result<KisResponse, KisTransportError>> {
        let tr_id = request.header("tr_id").map(str::to_owned);
        self.calls.lock().unwrap().push(RecordedCall { tr_id });
        let (status, body) = if request.path == KisApiId::InvestorTimeByMarket.path() {
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "msg1": "정상처리 되었습니다.",
                    "output": [{
                        "prsn_ntby_tr_pbmn": "-243000",
                        "frgn_ntby_tr_pbmn": "385000",
                        "orgn_ntby_tr_pbmn": "-142000",
                        "prsn_ntby_qty": "-2271",
                        "frgn_ntby_qty": "3598",
                        "orgn_ntby_qty": "-1327"
                    }]
                })
                .to_string(),
            )
        } else if request.path == KisApiId::ProgramToday.path() {
            (
                200,
                json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output": [{"bsop_hour": "100000", "whol_smtn_ntby_tr_pbmn": "10000"}]
                })
                .to_string(),
            )
        } else if request.path == KisApiId::FuturesPrice.path() {
            if self.fail_price_500.load(Ordering::SeqCst) {
                (500, "internal server error".to_owned())
            } else if self.empty_price_output.load(Ordering::SeqCst) {
                (200, json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}}).to_string())
            } else {
                (
                    200,
                    json!({
                        "rt_cd": "0",
                        "msg_cd": "MCA00000",
                        "output1": {
                            "futs_prpr": "365.50",
                            "futs_sdpr": "362.00",
                            "mrkt_basis": "0.42",
                            "hts_otst_stpl_qty": "312450",
                            "acml_vol": "128900"
                        }
                    })
                    .to_string(),
                )
            }
        } else if request.path == KisApiId::FuturesMinuteChart.path() {
            if self.empty_minute_output.load(Ordering::SeqCst) {
                (200, json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}, "output2": []}).to_string())
            } else {
                (
                    200,
                    json!({
                        "rt_cd": "0",
                        "msg_cd": "MCA00000",
                        "output1": {"futs_sdpr": "362.00"},
                        "output2": [
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "085000", "futs_prpr": "365.50", "cntg_vol": "500"},
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "084900", "futs_prpr": "365.20", "cntg_vol": "490"},
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "084800", "futs_prpr": "364.80", "cntg_vol": "480"},
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "084700", "futs_prpr": "364.40", "cntg_vol": "470"},
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "084600", "futs_prpr": "364.00", "cntg_vol": "460"},
                            {"stck_bsop_date": "20261209", "stck_cntg_hour": "084500", "futs_prpr": "363.50", "cntg_vol": "450"}
                        ]
                    })
                    .to_string(),
                )
            }
        } else {
            (200, json!({"rt_cd": "1", "msg_cd": "EGW00000", "msg1": "시험용 거절"}).to_string())
        };
        Box::pin(async move { Ok(KisResponse { status, tr_cont: None, body }) })
    }
}

fn build_kis_rest(fake: &FakeKis, clock: &Clock, root: &Path) -> KisRest {
    let token_path = root.join("state/kis-token.json");
    let now = clock.now();
    TokenFile::new(token_path.clone())
        .save(&Saved {
            credential: Some(credential_id(KIS_APP_KEY)),
            token: Some(SavedToken { value: "FAKE-KIS-TOKEN".into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
            last_request_at: now.unix() - 3600,
            disconnected: None,
        })
        .unwrap();
    let transport: Arc<dyn KisTransport> = Arc::new(fake.clone());
    KisRest::new(
        transport.clone(),
        KisAuth::new(KisCredentials { app_key: Secret::new(KIS_APP_KEY.into()), app_secret: Secret::new(KIS_APP_SECRET.into()) }, token_path, transport, clock.clone()),
    )
}

async fn tick(job: &IntradaySamplesJob, rest: &KisRest, shared: &Path, clock: &Clock) {
    let key = KeyName::parse("rest-kis").unwrap();
    let peers = [Broker::Kiwoom, Broker::Kis];
    job.run(JobCall {
        observation_date: day(),
        slice: Slice { index: 1, count: 2 },
        peers: &peers,
        period: std::time::Duration::from_secs(60),
        market: Market::Kis(Some(rest)),
        shared_dir: shared,
        key: &key,
        clock,
        options: &Value::Null,
    })
    .await
    .unwrap();
}

fn read_samples(shared: &Path) -> Vec<Sample> {
    let path = shared.join("market-samples/20261209.jsonl");
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str::<Sample>(l).unwrap()).collect()
}

#[tokio::test]
async fn daytime_window_samples_0845_to_1545_deduplicates_and_stops_price_calls_at_1546() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    let clock = Clock::fake(at(8, 44));
    let kis = FakeKis::default();
    let rest = build_kis_rest(&kis, &clock, dir.path());
    let job = IntradaySamplesJob::with_master(Arc::new(FakeMaster { archive: synthetic_master_zip() }));

    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 0);
    assert_eq!(kis.count_tr("FHPTJ04030000"), 0);

    clock.jump(60);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 1);
    assert_eq!(kis.count_tr("FHKIF03020200"), 0);

    clock.jump(60);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 2);
    assert_eq!(kis.count_tr("FHKIF03020200"), 0);

    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 2, "같은 08:46 틱에서는 현재가를 다시 묻지 않는다");

    let to_1545 = at(15, 45).unix() - clock.now().unix();
    clock.jump(to_1545);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 3);

    let price_calls_at_1545 = kis.count_tr("FHMIF10000000");
    let minute_calls_at_1545 = kis.count_tr("FHKIF03020200");
    let flow_calls_at_1545 = kis.count_tr("FHPTJ04030000");

    clock.jump(60);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), price_calls_at_1545, "15:46에는 선물 현재가를 부르지 않는다");
    assert_eq!(kis.count_tr("FHKIF03020200"), minute_calls_at_1545, "15:46에는 선물 분봉을 부르지 않는다");
    assert_eq!(kis.count_tr("FHPTJ04030000"), flow_calls_at_1545 + 1, "15:46에도 선물 수급은 계속 수신한다");

    let samples = read_samples(&shared);
    let price_times: Vec<i64> = samples
        .iter()
        .filter(|s| matches!(s.value, SampleValue::FuturesPrice { index: IndexFutures::Kospi200, .. }))
        .map(|s| s.at)
        .collect();
    assert!(price_times.contains(&at(8, 45).unix()));
    assert_eq!(price_times.iter().filter(|&&t| t == at(8, 46).unix()).count(), 1);
    assert!(price_times.contains(&at(15, 45).unix()));
    assert!(!price_times.contains(&at(15, 46).unix()));
}

#[tokio::test]
async fn restart_backfills_only_missing_minutes_and_preserves_existing_and_live_samples() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    let samples_dir = shared.join("market-samples");
    std::fs::create_dir_all(&samples_dir).unwrap();

    let existing = [
        Sample {
            at: at(8, 45).unix(),
            received_at: at(8, 45).unix(),
            market: ApiMarket::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 363.50,
                base_price: 362.00,
                basis: Some(0.11),
                open_interest: Some(300_000),
                volume: Some(1_000),
            },
        },
        Sample {
            at: at(8, 46).unix(),
            received_at: at(8, 46).unix(),
            market: ApiMarket::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 364.00,
                base_price: 362.00,
                basis: Some(0.12),
                open_interest: Some(301_000),
                volume: Some(2_000),
            },
        },
    ];
    let mut seed = String::new();
    for sample in &existing {
        seed.push_str(&serde_json::to_string(sample).unwrap());
        seed.push('\n');
    }
    std::fs::write(samples_dir.join("20261209.jsonl"), seed).unwrap();

    let clock = Clock::fake(at(8, 50));
    let kis = FakeKis::default();
    let rest = build_kis_rest(&kis, &clock, dir.path());
    let restarted = IntradaySamplesJob::with_master(Arc::new(FakeMaster { archive: synthetic_master_zip() }));

    tick(&restarted, &rest, &shared, &clock).await;

    assert_eq!(kis.count_tr("FHMIF10000000"), 1);
    assert_eq!(kis.count_tr("FHKIF03020200"), 1);

    let price_samples: Vec<Sample> = read_samples(&shared)
        .into_iter()
        .filter(|s| matches!(s.value, SampleValue::FuturesPrice { index: IndexFutures::Kospi200, .. }))
        .collect();
    assert_eq!(price_samples.len(), 6);

    let count_at = |m| price_samples.iter().filter(|s| s.at == at(8, m).unix()).count();
    for m in 45..=50 {
        assert_eq!(count_at(m), 1, "08:{m:02} 표본은 정확히 1건이어야 한다");
    }

    let sample_at = |m| price_samples.iter().find(|s| s.at == at(8, m).unix()).unwrap();
    match &sample_at(50).value {
        SampleValue::FuturesPrice { price, basis, open_interest, volume, .. } => {
            assert_eq!(*price, 365.50);
            assert_eq!(*basis, Some(0.42));
            assert_eq!(*open_interest, Some(312_450));
            assert_eq!(*volume, Some(128_900));
        }
        other => panic!("예상치 못한 표본: {other:?}"),
    }
    for (m, expected_price, expected_vol) in [(47, 364.40, 470), (48, 364.80, 480), (49, 365.20, 490)] {
        match &sample_at(m).value {
            SampleValue::FuturesPrice { price, base_price, basis, open_interest, volume, .. } => {
                assert_eq!(*price, expected_price);
                assert_eq!(*base_price, 362.00);
                assert_eq!(*basis, None);
                assert_eq!(*open_interest, None);
                assert_eq!(*volume, Some(expected_vol));
            }
            other => panic!("예상치 못한 보충 표본: {other:?}"),
        }
    }
}

#[tokio::test]
async fn futures_price_failure_does_not_fail_job_and_preserves_futures_flow_sampling() {
    for mode in ["http_500", "empty_output1"] {
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        let clock = Clock::fake(at(8, 45));
        let kis = FakeKis::default();
        kis.empty_minute_output.store(true, Ordering::SeqCst);
        if mode == "http_500" {
            kis.fail_price_500.store(true, Ordering::SeqCst);
        } else {
            kis.empty_price_output.store(true, Ordering::SeqCst);
        }
        let rest = build_kis_rest(&kis, &clock, dir.path());
        let job = IntradaySamplesJob::with_master(Arc::new(FakeMaster { archive: synthetic_master_zip() }));

        tick(&job, &rest, &shared, &clock).await;

        let samples = read_samples(&shared);
        assert_eq!(samples.iter().filter(|s| matches!(s.value, SampleValue::Futures { index: IndexFutures::Kospi200, .. })).count(), 1, "{mode}");
        assert_eq!(samples.iter().filter(|s| matches!(s.value, SampleValue::FuturesPrice { .. })).count(), 0, "{mode}");
    }
}

#[tokio::test]
async fn transient_current_price_failure_does_not_latch_backfill_and_recovers_on_next_minute() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    let clock = Clock::fake(at(8, 45));
    let kis = FakeKis::default();
    let rest = build_kis_rest(&kis, &clock, dir.path());
    let job = IntradaySamplesJob::with_master(Arc::new(FakeMaster { archive: synthetic_master_zip() }));

    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 1);
    assert_eq!(kis.count_tr("FHKIF03020200"), 0);

    clock.jump(60);
    kis.empty_price_output.store(true, Ordering::SeqCst);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 2);
    assert_eq!(kis.count_tr("FHKIF03020200"), 0, "현재 분 일시 실패는 분봉 보충을 앞당겨 잠그지 않아야 한다");

    clock.jump(60);
    kis.empty_price_output.store(false, Ordering::SeqCst);
    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 3);
    assert_eq!(kis.count_tr("FHKIF03020200"), 1, "다음 분 틱에서 직전 누락 분을 분봉으로 보충해야 한다");

    let price_samples: Vec<Sample> = read_samples(&shared)
        .into_iter()
        .filter(|s| matches!(s.value, SampleValue::FuturesPrice { index: IndexFutures::Kospi200, .. }))
        .collect();
    assert_eq!(price_samples.len(), 3);
    for m in [45, 46, 47] {
        assert_eq!(
            price_samples.iter().filter(|s| s.at == at(8, m).unix()).count(),
            1,
            "08:{m:02} 선물 가격 표본이 채워져야 한다"
        );
    }
    let backfilled_46 = price_samples.iter().find(|s| s.at == at(8, 46).unix()).unwrap();
    match &backfilled_46.value {
        SampleValue::FuturesPrice { price, base_price, basis, open_interest, volume, .. } => {
            assert_eq!(*price, 364.00);
            assert_eq!(*base_price, 362.00);
            assert_eq!(*basis, None);
            assert_eq!(*open_interest, None);
            assert_eq!(*volume, Some(460));
        }
        other => panic!("예상치 못한 표본: {other:?}"),
    }
}

#[tokio::test]
async fn weekday_holiday_skips_futures_price_polling_and_does_not_write_price_samples() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    let cal_dir = shared.join("calendar");
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(cal_dir.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261209}]}"#).unwrap();

    let clock = Clock::fake(at(9, 0));
    let kis = FakeKis::default();
    let rest = build_kis_rest(&kis, &clock, dir.path());
    let job = IntradaySamplesJob::with_master(Arc::new(FakeMaster { archive: synthetic_master_zip() }));

    tick(&job, &rest, &shared, &clock).await;
    assert_eq!(kis.count_tr("FHMIF10000000"), 0);
    assert_eq!(kis.count_tr("FHKIF03020200"), 0);
    let samples = read_samples(&shared);
    assert_eq!(samples.iter().filter(|s| matches!(s.value, SampleValue::FuturesPrice { .. })).count(), 0);
}
