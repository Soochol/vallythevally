use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::config::{KisCredentials, Secret};
use server::kis::api::KisApiId;
use server::kis::auth::KisAuth;
use server::kis::futures_master::{
    FuturesMasterDownload, FuturesMasterError, load_kospi200_futures_master, parse_kospi200_futures_master, second_thursday, select_near_month,
};
use server::kis::futures_price::KisFuturesPrice;
use server::kis::rest::KisRest;
use server::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
use server::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market_source::{FuturesMinuteBar, FuturesPriceQuote, FuturesPriceSource, Priority, SourceError};

const APP_KEY: &str = "FAKE-KIS-APPKEY-futures-price-1";
const APP_SECRET: &str = "FAKE-KIS-SECRET-futures-price-1";
const TOKEN: &str = "FAKE-KIS-TOKEN-futures-price";

#[derive(Clone)]
struct Sent {
    path: &'static str,
    tr_id: Option<String>,
    query: Vec<(String, String)>,
}

impl Sent {
    fn get(&self, name: &str) -> &str {
        self.query.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str()).unwrap_or_else(|| panic!("{name}이 없다: {:?}", self.query))
    }
}

struct FakeKis {
    sent: Mutex<Vec<Sent>>,
    handler: Box<dyn Fn(&Sent) -> HttpResponse + Send + Sync>,
}

impl FakeKis {
    fn new(handler: impl Fn(&Sent) -> HttpResponse + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(FakeKis { sent: Mutex::default(), handler: Box::new(handler) })
    }

    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }
}

impl Transport for FakeKis {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let sent = Sent {
            path: req.path,
            tr_id: req.header("tr_id").map(str::to_owned),
            query: req.query.iter().map(|(n, v)| (n.to_string(), v.clone())).collect(),
        };
        let response = (self.handler)(&sent);
        self.sent.lock().unwrap().push(sent);
        Box::pin(async move { Ok(response) })
    }
}

struct ZipMaster(Vec<u8>);

impl FuturesMasterDownload for ZipMaster {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
        let bytes = self.0.clone();
        Box::pin(async move { Ok(bytes) })
    }
}

fn build_mst_zip(lines: &[&str]) -> Vec<u8> {
    let text = lines.join("\r\n");
    let (encoded, _, had_errors) = encoding_rs::EUC_KR.encode(&text);
    assert!(!had_errors);
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        writer.start_file("fo_idx_code_mts.mst", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(&encoded).unwrap();
        writer.finish().unwrap();
    }
    cursor.into_inner()
}

fn ok(body: Value) -> HttpResponse {
    HttpResponse { status: 200, tr_cont: None, body: body.to_string() }
}

fn build_price_source(now: KstTime, transport: Arc<FakeKis>) -> (KisFuturesPrice, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let token_path: PathBuf = dir.path().join("state/vallythevally/kis-token.json");
    TokenFile::new(token_path.clone())
        .save(&Saved {
            credential: Some(credential_id(APP_KEY)),
            token: Some(SavedToken { value: TOKEN.into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
            last_request_at: now.unix() - 3600,
            disconnected: None,
        })
        .unwrap();
    let credentials = KisCredentials { app_key: Secret::new(APP_KEY.into()), app_secret: Secret::new(APP_SECRET.into()) };
    let auth = KisAuth::new(credentials, token_path, transport.clone(), Clock::fake(now));
    (KisFuturesPrice::new(KisRest::new(transport, auth)), dir)
}

#[tokio::test]
async fn near_month_resolves_across_second_thursday_rollover_and_queries_current_price_and_minute_backfill() {
    let archive = build_mst_zip(&[
        "1|A01612|KR4A01612000|코스피200 F 202612|0|0.00|1|2001|코스피200",
        "1|A01703|KR4A01703000|코스피200 F 202703|0|0.00|2|2001|코스피200",
        "1|401612|KR4401612000|F 202612-202703|0|0.00|1|2001|코스피200",
        "1|A05612|KR4A05612000|미니코스피200 F 202612|0|0.00|1|2001|미니코스피200",
        "1|A06612|KR4A06612000|코스닥150 F 202612|0|0.00|1|3003|코스닥150",
    ]);
    let contracts = load_kospi200_futures_master(&ZipMaster(archive)).await.unwrap();
    assert_eq!(contracts.len(), 2);
    assert_eq!(second_thursday(2026, 12), KstDate::new(2026, 12, 10));

    let before_expiry = KstDate::new(2026, 12, 9).unwrap();
    let expiry_day = KstDate::new(2026, 12, 10).unwrap();
    let after_expiry = KstDate::new(2026, 12, 11).unwrap();
    let dec_contract = select_near_month(&contracts, before_expiry).unwrap();
    assert_eq!(dec_contract.code, "A01612");
    assert_eq!(select_near_month(&contracts, expiry_day).unwrap().code, "A01612");
    let mar_contract = select_near_month(&contracts, after_expiry).unwrap();
    assert_eq!(mar_contract.code, "A01703");

    let transport = FakeKis::new(|sent| {
        if sent.path == KisApiId::FuturesPrice.path() {
            ok(json!({
                "rt_cd": "0",
                "msg_cd": "MCA00000",
                "output1": {
                    "futs_prpr": "365.45",
                    "futs_sdpr": "362.10",
                    "mrkt_basis": "0.42",
                    "hts_otst_stpl_qty": "312450",
                    "acml_vol": "128900"
                }
            }))
        } else if sent.path == KisApiId::FuturesMinuteChart.path() {
            match sent.get("FID_INPUT_HOUR_1") {
                "084800" => ok(json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {"futs_sdpr": "362.10"},
                    "output2": [
                        {"stck_bsop_date": "20261211", "stck_cntg_hour": "084800", "futs_prpr": "365.45", "cntg_vol": "500"},
                        {"stck_bsop_date": "20261211", "stck_cntg_hour": "084700", "futs_prpr": "365.00", "cntg_vol": "400"}
                    ]
                })),
                "084600" => ok(json!({
                    "rt_cd": "0",
                    "msg_cd": "MCA00000",
                    "output1": {},
                    "output2": [
                        {"stck_bsop_date": "20261211", "stck_cntg_hour": "084600", "futs_prpr": "364.50", "cntg_vol": "300"},
                        {"stck_bsop_date": "20261211", "stck_cntg_hour": "084500", "futs_prpr": "364.00", "cntg_vol": "200"}
                    ]
                })),
                other => panic!("예상치 못한 조회 시각: {other}"),
            }
        } else {
            panic!("예상치 못한 경로: {}", sent.path);
        }
    });
    let (source, _dir) = build_price_source(kst(after_expiry, 8, 48, 0), transport.clone());
    assert!(source.is_open());

    let quote = source.current_price(mar_contract, Priority::Background).await.unwrap();
    assert_eq!(
        quote,
        FuturesPriceQuote {
            contract_code: "A01703".into(),
            contract_month: "202703".into(),
            price: 365.45,
            base_price: 362.10,
            basis: Some(0.42),
            open_interest: Some(312_450),
            volume: Some(128_900),
        }
    );

    let backfill = source.minute_bars(mar_contract, after_expiry, TimeOfDay::hms(8, 48, 0).unwrap(), Priority::Background).await.unwrap();
    assert_eq!(backfill.base_price, Some(362.10));
    assert_eq!(
        backfill.bars,
        vec![
            FuturesMinuteBar { at: kst(after_expiry, 8, 45, 0), price: 364.00, volume: Some(200) },
            FuturesMinuteBar { at: kst(after_expiry, 8, 46, 0), price: 364.50, volume: Some(300) },
            FuturesMinuteBar { at: kst(after_expiry, 8, 47, 0), price: 365.00, volume: Some(400) },
            FuturesMinuteBar { at: kst(after_expiry, 8, 48, 0), price: 365.45, volume: Some(500) },
        ]
    );

    let sent = transport.sent();
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0].tr_id.as_deref(), Some("FHMIF10000000"));
    assert_eq!(sent[0].get("FID_INPUT_ISCD"), "A01703");
    assert_eq!(sent[1].tr_id.as_deref(), Some("FHKIF03020200"));
    assert_eq!(sent[1].get("FID_INPUT_ISCD"), "A01703");
    assert_eq!(sent[2].get("FID_INPUT_HOUR_1"), "084600");
}

#[tokio::test]
async fn empty_price_minute_and_master_responses_all_return_error() {
    let day = KstDate::new(2026, 12, 9).unwrap();
    let empty_archive = build_mst_zip(&[]);
    assert_eq!(load_kospi200_futures_master(&ZipMaster(empty_archive)).await, Err(FuturesMasterError::Empty));
    assert_eq!(parse_kospi200_futures_master(""), Err(FuturesMasterError::Empty));

    let contracts = parse_kospi200_futures_master("1|A01612|KR4A01612000|코스피200 F 202612|0|0.00|1|2001|코스피200").unwrap();
    let contract = &contracts[0];

    let transport = FakeKis::new(|sent| {
        if sent.path == KisApiId::FuturesPrice.path() {
            ok(json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}}))
        } else {
            ok(json!({"rt_cd": "0", "msg_cd": "MCA00000", "output1": {}, "output2": []}))
        }
    });
    let (source, _dir) = build_price_source(kst(day, 9, 0, 0), transport);

    let price_err = source.current_price(contract, Priority::Background).await.unwrap_err();
    assert!(matches!(price_err, SourceError::Malformed(_)), "{price_err:?}");

    let bars_err = source.minute_bars(contract, day, TimeOfDay::hms(9, 0, 0).unwrap(), Priority::Background).await.unwrap_err();
    assert!(matches!(bars_err, SourceError::Malformed(_)), "{bars_err:?}");
}
