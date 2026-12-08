use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use collector::args::Arguments;
use collector::collect::start::init_logging;
use server::clock::Clock;
use server::etf::{
    AFTER_CLOSE_COLLECT_AT, KrxClient, NaverClient, PdfSchedule, SharesSchedule, StandalonePdfHost, StandaloneSharesHost, run_pdf_loop_until, run_shares_loop_until,
};
use tokio::sync::watch;

async fn forward_termination_signals(stop: watch::Sender<bool>) {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = async {
            if let Some(signal) = term.as_mut() {
                signal.recv().await;
            } else {
                std::future::pending::<()>().await;
            }
        } => {}
    }
    let _ = stop.send(true);
}

use super::config::{RUN_SPEC, RunConfig};
use super::symbols::{POLL_INTERVAL, watch_symbols};

const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);

fn usage_error(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("etf run: {message}");
    ExitCode::from(2)
}

fn failure(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("etf run: {message}");
    ExitCode::FAILURE
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &RUN_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return usage_error(error),
    };
    let config = match RunConfig::load(&arguments) {
        Ok(config) => config,
        Err(message) => return usage_error(message),
    };
    init_logging();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failure(format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    let code = runtime.block_on(async move {
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(forward_termination_signals(stop));
        execute_with_shutdown(config, Clock::system(), POLL_INTERVAL, stopped).await
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}

pub async fn execute_with_shutdown(config: RunConfig, clock: Clock, symbol_poll: Duration, mut stopped: watch::Receiver<bool>) -> ExitCode {
    let RunConfig { pdf_dir, shares_dir, shared_dir, krx_api_key, backfill_days, naver_base_url, krx_base_url, spacing } = config;
    let naver = match NaverClient::new(naver_base_url) {
        Ok(client) => client,
        Err(error) => return failure(format_args!("ETF 구성내역 HTTP 클라이언트를 만들 수 없습니다: {error}")),
    };
    let krx = match krx_api_key {
        Some(key) => match KrxClient::new(krx_base_url, key) {
            Ok(client) => Some(client),
            Err(error) => return failure(format_args!("ETF 좌수 HTTP 클라이언트를 만들 수 없습니다: {error}")),
        },
        None => None,
    };

    let (symbols_rx, symbols_task) = watch_symbols(shared_dir.clone(), symbol_poll, stopped.clone());
    let pdf_host = Arc::new(StandalonePdfHost::new(clock.clone(), symbols_rx));
    let pdf_schedule = PdfSchedule { collect_at: AFTER_CLOSE_COLLECT_AT, spacing };
    let pdf_task = tokio::spawn(run_pdf_loop_until(pdf_host, pdf_dir.clone(), naver, pdf_schedule, stopped.clone()));

    let shares_task = krx.map(|client| {
        let shares_host = Arc::new(StandaloneSharesHost::new(clock.clone()));
        let shares_schedule = SharesSchedule { spacing, skip_market_hours: true };
        tokio::spawn(run_shares_loop_until(shares_host, shares_dir.clone(), client, backfill_days, shares_schedule, stopped.clone()))
    });

    tracing::info!(
        pdf_dir = %pdf_dir.display(),
        shares_dir = %shares_dir.display(),
        shared_dir = %shared_dir.display(),
        shares_enabled = shares_task.is_some(),
        "ETF 원자료 수집 프로세스를 시작했습니다"
    );

    let _ = stopped.wait_for(|stop| *stop).await;
    drain_task(pdf_task).await;
    if let Some(task) = shares_task {
        drain_task(task).await;
    }
    drain_task(symbols_task).await;
    tracing::info!("ETF 원자료 수집 프로세스를 끝냅니다");
    ExitCode::SUCCESS
}

async fn drain_task(mut task: tokio::task::JoinHandle<()>) {
    if tokio::time::timeout(RUNTIME_STOP_LIMIT, &mut task).await.is_err() {
        task.abort();
        let _ = task.await;
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashMap};
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use axum::Router;
    use axum::extract::{Path as AxumPath, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use domain::{KstDate, ListingRow, StockCode};
    use serde_json::{Value, json};
    use server::clock::{Clock, kst};
    use server::etf::{
        EtfBook, EtfDataSource, KrxClient, NaverClient, SharesSchedule, StandalonePdfHost, StandaloneSharesHost, collect_pdf_day, run_shares_loop_until,
    };
    use server::shared_data::{DataKind, Header, ListedRow, SymbolsBody, write_snapshot};
    use tokio::sync::watch;

    use super::*;

    const SECRET_KEY: &str = "krx-collector-test-secret-0042";

    #[derive(Default)]
    struct FakeHttp {
        naver_calls: Mutex<Vec<String>>,
        naver_replies: Mutex<HashMap<String, Result<String, u16>>>,
        krx_calls: Mutex<Vec<(String, Option<String>)>>,
        krx_replies: Mutex<HashMap<String, Result<Value, u16>>>,
    }

    impl FakeHttp {
        fn set_naver(&self, code: &str, as_of: &str) {
            let body = serde_json::to_string(&json!([
                {"itemCode": code, "componentItemCode": "005930", "componentName": "삼성전자", "componentCount": "3", "cuUnitQuantity": "100.0000", "weight": "60.00", "referenceDate": as_of},
                {"itemCode": code, "componentItemCode": "000660", "componentName": "SK하이닉스", "componentCount": "3", "cuUnitQuantity": "50.0000", "weight": "39.00", "referenceDate": as_of},
                {"itemCode": code, "componentItemCode": null, "componentName": "원화현금", "componentCount": "3", "cuUnitQuantity": "-100.0000", "weight": "0.50", "referenceDate": as_of}
            ]))
            .unwrap();
            self.naver_replies.lock().unwrap().insert(code.into(), Ok(body));
        }

        fn set_krx_day(&self, bas_dd: &str, shares: u64) {
            let nav = 40_000u64;
            let close = 40_050u64;
            let body = json!({
                "OutBlock_1": [{
                    "BAS_DD": bas_dd,
                    "ISU_CD": "091160",
                    "ISU_NM": "KODEX 반도체",
                    "TDD_CLSPRC": close.to_string(),
                    "NAV": format!("{nav}.00"),
                    "ACC_TRDVAL": "5000000000",
                    "MKTCAP": (shares * close).to_string(),
                    "INVSTASST_NETASST_TOTAMT": (shares * nav).to_string(),
                    "LIST_SHRS": shares.to_string()
                }]
            });
            self.krx_replies.lock().unwrap().insert(bas_dd.into(), Ok(body));
        }

        fn set_krx_status(&self, bas_dd: &str, status: u16) {
            self.krx_replies.lock().unwrap().insert(bas_dd.into(), Err(status));
        }

        fn naver_count(&self) -> usize {
            self.naver_calls.lock().unwrap().len()
        }

        fn krx_count(&self) -> usize {
            self.krx_calls.lock().unwrap().len()
        }
    }

    async fn naver_handler(State(fake): State<Arc<FakeHttp>>, AxumPath(code): AxumPath<String>) -> Response {
        fake.naver_calls.lock().unwrap().push(code.clone());
        match fake.naver_replies.lock().unwrap().get(&code).cloned() {
            Some(Ok(body)) => ([("content-type", "application/json; charset=utf-8")], body).into_response(),
            Some(Err(status)) => StatusCode::from_u16(status).unwrap().into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    }

    async fn krx_handler(State(fake): State<Arc<FakeHttp>>, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Response {
        let bas_dd = query.get("basDd").cloned().unwrap_or_default();
        let auth = headers.get("AUTH_KEY").and_then(|v| v.to_str().ok()).map(str::to_owned);
        fake.krx_calls.lock().unwrap().push((bas_dd.clone(), auth));
        match fake.krx_replies.lock().unwrap().get(&bas_dd).cloned() {
            Some(Ok(body)) => ([("content-type", "application/json; charset=utf-8")], body.to_string()).into_response(),
            Some(Err(status)) => StatusCode::from_u16(status).unwrap().into_response(),
            None => ([("content-type", "application/json; charset=utf-8")], r#"{"OutBlock_1":[]}"#).into_response(),
        }
    }

    async fn spawn_fake_http() -> (Arc<FakeHttp>, String, tokio::task::JoinHandle<()>) {
        let fake = Arc::new(FakeHttp::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/api/domestic/detail/{code}/ETFComponent", get(naver_handler))
            .route("/svc/apis/etp/etf_bydd_trd", get(krx_handler))
            .with_state(fake.clone());
        let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (fake, base, handle)
    }

    fn write_shared_symbols(shared_dir: &Path, codes: &[&str]) -> SymbolsBody {
        let rows: Vec<ListingRow> = codes
            .iter()
            .map(|code| ListingRow {
                code: (*code).into(),
                name: format!("가상ETF{code}"),
                market_code: "8".into(),
                company_class_name: "ETF".into(),
                nxt_enable: "N".into(),
                reg_day: "20200101".into(),
                audit_info: "정상".into(),
                list_count: "1000000".into(),
            })
            .collect();
        let body = SymbolsBody { rows: rows.iter().map(ListedRow::from).collect() };
        let header = Header {
            format_version: 1,
            kind: DataKind::Symbols,
            observation_date: "20261120".into(),
            as_of: 1_795_100_000,
            written_at: 1_795_100_000,
            sources: vec![],
        };
        write_snapshot(shared_dir, header, &body).unwrap();
        body
    }

    fn write_key_file(dir: &Path, name: &str, mode: u32) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("{SECRET_KEY}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        path
    }

    fn collect_tree_bytes(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
            let Ok(entries) = std::fs::read_dir(dir) else { return };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(base, &path, out);
                } else {
                    let rel = path.strip_prefix(base).unwrap().to_path_buf();
                    out.insert(rel, std::fs::read(&path).unwrap());
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(root, root, &mut out);
        out
    }

    #[tokio::test]
    async fn collector_output_matches_server_path_byte_for_byte() {
        let (fake, base, server_task) = spawn_fake_http().await;
        fake.set_naver("091160", "2026-11-20");
        fake.set_naver("091170", "2026-11-20");
        fake.set_krx_day("20261120", 11_000_000);
        fake.set_krx_day("20261119", 10_000_000);

        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let symbols_body = write_shared_symbols(&shared_dir, &["091160", "091170"]);
        let key_path = write_key_file(tmp.path(), "krx.key", 0o600);

        let now = kst(KstDate::new(2026, 11, 20).unwrap(), 19, 30, 0);

        let collector_pdf = tmp.path().join("collector-pdf");
        let collector_shares = tmp.path().join("collector-shares");
        let raw_args = vec![
            "--pdf-dir".into(),
            collector_pdf.to_string_lossy().into_owned(),
            "--shares-dir".into(),
            collector_shares.to_string_lossy().into_owned(),
            "--shared".into(),
            shared_dir.to_string_lossy().into_owned(),
            "--krx-key".into(),
            key_path.to_string_lossy().into_owned(),
            "--backfill-days".into(),
            "2".into(),
            "--naver-base-url".into(),
            base.clone(),
            "--krx-base-url".into(),
            base.clone(),
            "--spacing-millis".into(),
            "1".into(),
        ];
        let args = Arguments::parse(&raw_args, &RUN_SPEC).unwrap();
        let cfg = RunConfig::load(&args).unwrap();
        let (stop_tx, stop_rx) = watch::channel(false);
        let clock = Clock::frozen(now);
        let task = tokio::spawn(execute_with_shutdown(cfg, clock, Duration::from_millis(10), stop_rx));

        let has_no_tmp = |root: &Path| !collect_tree_bytes(root).keys().any(|p| p.to_string_lossy().contains(".tmp-"));
        for _ in 0..200 {
            let attempts_ready = std::fs::read_to_string(collector_pdf.join("attempts.json"))
                .is_ok_and(|text| text.contains("091170"));
            if attempts_ready
                && collector_pdf.join("pdf/20261120/091170.json").exists()
                && collector_shares.join("days/20261119.json").exists()
                && collector_shares.join("state.json").exists()
                && has_no_tmp(&collector_pdf)
                && has_no_tmp(&collector_shares)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        let _ = stop_tx.send(true);
        assert_eq!(task.await.unwrap(), ExitCode::SUCCESS);

        let server_pdf = tmp.path().join("server-pdf");
        let server_shares = tmp.path().join("server-shares");
        let dir = Arc::new(symbols_body.directory());
        let (_sym_tx, sym_rx) = watch::channel(Some(dir.clone()));
        let server_clock = Clock::frozen(now);
        let pdf_host = StandalonePdfHost::new(server_clock.clone(), sym_rx);
        let naver = NaverClient::new(base.clone()).unwrap();
        assert_eq!(collect_pdf_day(&pdf_host, &server_pdf, &naver, &dir, now.kst_date(), Duration::from_millis(1)).await, 0);

        let shares_host = Arc::new(StandaloneSharesHost::new(server_clock));
        let krx = KrxClient::new(base, server::config::Secret::new(SECRET_KEY.into())).unwrap();
        let (srv_stop_tx, srv_stop_rx) = watch::channel(false);
        let shares_task = tokio::spawn(run_shares_loop_until(
            shares_host,
            server_shares.clone(),
            krx,
            2,
            SharesSchedule { spacing: Duration::from_millis(1), skip_market_hours: false },
            srv_stop_rx,
        ));
        for _ in 0..200 {
            if server_shares.join("days/20261119.json").exists()
                && server_shares.join("state.json").exists()
                && has_no_tmp(&server_shares)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        let _ = srv_stop_tx.send(true);
        shares_task.await.unwrap();

        let collector_pdf_tree = collect_tree_bytes(&collector_pdf);
        let server_pdf_tree = collect_tree_bytes(&server_pdf);
        assert!(!collector_pdf_tree.is_empty());
        assert_eq!(collector_pdf_tree, server_pdf_tree);

        let collector_shares_tree = collect_tree_bytes(&collector_shares);
        let server_shares_tree = collect_tree_bytes(&server_shares);
        assert!(!collector_shares_tree.is_empty());
        assert_eq!(collector_shares_tree, server_shares_tree);

        server_task.abort();
    }

    #[tokio::test]
    async fn collector_is_idempotent_and_resumes_after_partial_failure() {
        let (fake, base, server_task) = spawn_fake_http().await;
        fake.set_naver("091160", "2026-11-20");
        fake.set_naver("091170", "2026-11-20");
        fake.set_krx_day("20261120", 11_000_000);
        fake.set_krx_status("20261119", 500);

        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        write_shared_symbols(&shared_dir, &["091160", "091170"]);
        let key_path = write_key_file(tmp.path(), "krx.key", 0o600);
        let pdf_dir = tmp.path().join("pdf");
        let shares_dir = tmp.path().join("shares");

        let make_config = || {
            let raw = vec![
                "--pdf-dir".into(),
                pdf_dir.to_string_lossy().into_owned(),
                "--shares-dir".into(),
                shares_dir.to_string_lossy().into_owned(),
                "--shared".into(),
                shared_dir.to_string_lossy().into_owned(),
                "--krx-key".into(),
                key_path.to_string_lossy().into_owned(),
                "--backfill-days".into(),
                "2".into(),
                "--naver-base-url".into(),
                base.clone(),
                "--krx-base-url".into(),
                base.clone(),
                "--spacing-millis".into(),
                "1".into(),
            ];
            RunConfig::load(&Arguments::parse(&raw, &RUN_SPEC).unwrap()).unwrap()
        };

        let now = kst(KstDate::new(2026, 11, 20).unwrap(), 19, 30, 0);

        let (stop_tx, stop_rx) = watch::channel(false);
        let run1 = tokio::spawn(execute_with_shutdown(make_config(), Clock::frozen(now), Duration::from_millis(10), stop_rx));
        for _ in 0..200 {
            if fake.naver_count() >= 2 && fake.krx_count() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = stop_tx.send(true);
        assert_eq!(run1.await.unwrap(), ExitCode::SUCCESS);
        assert_eq!(fake.naver_count(), 2);
        assert_eq!(fake.krx_count(), 2);
        assert!(shares_dir.join("days/20261120.json").exists());
        assert!(!shares_dir.join("days/20261119.json").exists());

        fake.set_krx_day("20261119", 10_000_000);
        let (stop_tx, stop_rx) = watch::channel(false);
        let run2 = tokio::spawn(execute_with_shutdown(make_config(), Clock::frozen(now), Duration::from_millis(10), stop_rx));
        for _ in 0..200 {
            if shares_dir.join("days/20261119.json").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = stop_tx.send(true);
        assert_eq!(run2.await.unwrap(), ExitCode::SUCCESS);
        assert_eq!(fake.naver_count(), 2);
        assert_eq!(fake.krx_count(), 3);

        let (stop_tx, stop_rx) = watch::channel(false);
        let run3 = tokio::spawn(execute_with_shutdown(make_config(), Clock::frozen(now), Duration::from_millis(10), stop_rx));
        tokio::time::sleep(Duration::from_millis(100)).await;
        let _ = stop_tx.send(true);
        assert_eq!(run3.await.unwrap(), ExitCode::SUCCESS);
        assert_eq!(fake.naver_count(), 2);
        assert_eq!(fake.krx_count(), 3);

        server_task.abort();
    }

    #[tokio::test]
    async fn fake_clock_does_not_start_collection_during_market_hours_and_runs_after_close() {
        let (fake, base, server_task) = spawn_fake_http().await;
        fake.set_naver("091160", "2026-11-20");
        fake.set_krx_day("20261120", 11_000_000);

        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        write_shared_symbols(&shared_dir, &["091160"]);
        let key_path = write_key_file(tmp.path(), "krx.key", 0o600);
        let pdf_dir = tmp.path().join("pdf");
        let shares_dir = tmp.path().join("shares");

        let raw = vec![
            "--pdf-dir".into(),
            pdf_dir.to_string_lossy().into_owned(),
            "--shares-dir".into(),
            shares_dir.to_string_lossy().into_owned(),
            "--shared".into(),
            shared_dir.to_string_lossy().into_owned(),
            "--krx-key".into(),
            key_path.to_string_lossy().into_owned(),
            "--backfill-days".into(),
            "1".into(),
            "--naver-base-url".into(),
            base.clone(),
            "--krx-base-url".into(),
            base,
            "--spacing-millis".into(),
            "1".into(),
        ];
        let cfg = RunConfig::load(&Arguments::parse(&raw, &RUN_SPEC).unwrap()).unwrap();
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 20).unwrap(), 13, 0, 0));
        let (stop_tx, stop_rx) = watch::channel(false);
        let task = tokio::spawn(execute_with_shutdown(cfg, clock.clone(), Duration::from_millis(10), stop_rx));

        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(fake.naver_count(), 0);
        assert_eq!(fake.krx_count(), 0);

        clock.jump(3 * 60 * 60 + 60);
        for _ in 0..200 {
            if pdf_dir.join("pdf/20261120/091160.json").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert_eq!(fake.naver_count(), 1);
        assert_eq!(fake.krx_count(), 0);

        clock.jump(3 * 60 * 60 + 15 * 60);
        for _ in 0..200 {
            if shares_dir.join("days/20261120.json").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert_eq!(fake.krx_count(), 1);

        let _ = stop_tx.send(true);
        assert_eq!(task.await.unwrap(), ExitCode::SUCCESS);
        server_task.abort();
    }

    #[tokio::test]
    async fn temp_files_in_etf_dirs_are_ignored_by_reader() {
        let tmp = tempfile::tempdir().unwrap();
        let pdf_dir = tmp.path().join("pdf");
        let shares_dir = tmp.path().join("shares");
        std::fs::create_dir_all(pdf_dir.join("pdf/20261120")).unwrap();
        std::fs::create_dir_all(shares_dir.join("days")).unwrap();
        std::fs::write(pdf_dir.join(".attempts.json.tmp-123"), "{broken").unwrap();
        std::fs::write(pdf_dir.join("pdf/20261120/.091160.json.tmp-123"), "{broken").unwrap();
        std::fs::write(shares_dir.join(".state.json.tmp-123"), "{broken").unwrap();
        std::fs::write(shares_dir.join("days/.20261120.json.tmp-123"), "{broken").unwrap();

        let book = EtfBook::default();
        book.read_folders(Some(&pdf_dir), Some(&shares_dir)).await;
        let fund = book.catalog().fund(StockCode::parse("091160").unwrap()).unwrap().clone();
        assert_eq!(fund.status.source, EtfDataSource::Snapshot);
        assert_eq!(book.shares().status().collected_days, 0);
    }

    #[test]
    fn krx_key_file_rejects_open_permissions_and_never_echoes_secret() {
        let tmp = tempfile::tempdir().unwrap();
        let bad_key = write_key_file(tmp.path(), "open.key", 0o644);
        let raw = vec![
            "--pdf-dir".into(),
            tmp.path().join("pdf").to_string_lossy().into_owned(),
            "--shares-dir".into(),
            tmp.path().join("shares").to_string_lossy().into_owned(),
            "--krx-key".into(),
            bad_key.to_string_lossy().into_owned(),
        ];
        let err = RunConfig::load(&Arguments::parse(&raw, &RUN_SPEC).unwrap()).err().unwrap();
        assert!(err.contains("600"), "{err}");
        assert!(!err.contains(SECRET_KEY), "{err}");
    }

    #[tokio::test]
    async fn graceful_shutdown_during_collection_leaves_no_orphan_tmp_files() {
        let (fake, base, server_task) = spawn_fake_http().await;
        let codes = ["091160", "091170", "091180", "091190", "091200"];
        for code in codes {
            fake.set_naver(code, "2026-11-20");
        }
        fake.set_krx_day("20261120", 11_000_000);
        fake.set_krx_day("20261119", 10_000_000);
        fake.set_krx_day("20261118", 9_000_000);

        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        write_shared_symbols(&shared_dir, &codes);
        let key_path = write_key_file(tmp.path(), "krx.key", 0o600);
        let pdf_dir = tmp.path().join("pdf");
        let shares_dir = tmp.path().join("shares");

        let raw = vec![
            "--pdf-dir".into(),
            pdf_dir.to_string_lossy().into_owned(),
            "--shares-dir".into(),
            shares_dir.to_string_lossy().into_owned(),
            "--shared".into(),
            shared_dir.to_string_lossy().into_owned(),
            "--krx-key".into(),
            key_path.to_string_lossy().into_owned(),
            "--backfill-days".into(),
            "3".into(),
            "--naver-base-url".into(),
            base.clone(),
            "--krx-base-url".into(),
            base,
            "--spacing-millis".into(),
            "2".into(),
        ];
        let cfg = RunConfig::load(&Arguments::parse(&raw, &RUN_SPEC).unwrap()).unwrap();
        let now = kst(KstDate::new(2026, 11, 20).unwrap(), 19, 30, 0);
        let (stop_tx, stop_rx) = watch::channel(false);
        let task = tokio::spawn(execute_with_shutdown(cfg, Clock::frozen(now), Duration::from_millis(10), stop_rx));

        for _ in 0..200 {
            if fake.naver_count() >= 1 && fake.krx_count() >= 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let _ = stop_tx.send(true);
        assert_eq!(task.await.unwrap(), ExitCode::SUCCESS);

        for (label, root) in [("pdf", &pdf_dir), ("shares", &shares_dir)] {
            let tree = collect_tree_bytes(root);
            assert!(
                !tree.keys().any(|path| path.to_string_lossy().contains(".tmp-")),
                "{label}에 고아 tmp 파일이 남았다: {:?}",
                tree.keys().collect::<Vec<_>>()
            );
            for (path, bytes) in &tree {
                if path.extension().and_then(|ext| ext.to_str()) == Some("json") {
                    serde_json::from_slice::<Value>(bytes).unwrap_or_else(|e| panic!("{label}/{} JSON 손상: {e}", path.display()));
                }
            }
        }
        server_task.abort();
    }
}
