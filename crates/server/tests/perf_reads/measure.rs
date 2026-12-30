use std::ffi::OsString;
use std::io::Read as _;
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use flate2::read::GzDecoder;
use reqwest::header;
use serde_json::Value;
use server::kiwoom::link::LinkState;

use crate::common::{ScriptedTransport, Server};
use crate::logs::Logs;
use crate::scene::{Launch, SCENES};
use crate::table::{After, Read};

const AGAIN_CALLS: usize = 7;
const READY_LIMIT: Duration = Duration::from_secs(60);
const READY_POLL: Duration = Duration::from_millis(5);
const SCREENER_WARMED: &str = "조건검색 메모리 판을 올렸습니다";
const WATCH_SETTLE: Duration = Duration::from_millis(100);
const TEST_TIME_LIMIT_SECS: &str = "3600";
const SHOWN_BODY_CHARS: usize = 600;

pub struct Sample {
    pub spawned: Duration,
    pub first: Duration,
    pub again: Duration,
}

pub async fn measure(seed: &Path, read: &Read, logs: &Logs) -> Result<Sample, String> {
    let started = Instant::now();
    let run_dir = seed.join("run");
    let _ = std::fs::remove_dir_all(&run_dir);
    std::fs::DirBuilder::new().mode(0o700).create(&run_dir).unwrap();
    let mut launch = Launch { transport: ScriptedTransport::new(), kis: None, run_dir, overrides: service_settings(), ready: Vec::new() };
    for scene in SCENES {
        (scene.arm)(seed, read, &mut launch);
    }
    logs.clear();
    let overrides: Vec<(&str, &std::ffi::OsStr)> = launch.overrides.iter().map(|(key, value)| (*key, value.as_os_str())).collect();
    let (kis, kis_feed) = launch.kis.take().map(|kis| (kis.transport, kis.feed)).unzip();
    let server = Server::spawn_with_kis_feed(&launch.transport, kis, kis_feed, &launch.run_dir.join("server.lock"), &launch.run_dir, &overrides);
    let address = server.addr().await;
    ready(&server, &launch, logs).await?;
    if let Some(after) = &read.after {
        settle(&format!("http://{address}"), after).await?;
    }
    let spawned = started.elapsed();
    let outcome = time(&format!("http://{address}"), read).await;
    if let Some(unscripted) = launch.transport.seen.unscripted_message() {
        return Err(unscripted);
    }
    if let Some(api_id) = read.asks_broker.as_ref().filter(|api_id| !launch.transport.api_ids().contains(api_id)) {
        return Err(format!("{api_id} 요청 없이 저장 자료로 답했습니다"));
    }
    server.stop().await;
    outcome.map(|(first, again)| Sample { spawned, first, again })
}

fn service_settings() -> Vec<(&'static str, OsString)> {
    vec![
        ("KIWOOM_SEND_SPACING_MILLIS", "0".into()),
        ("SERVER_RUNTIME_THREADS", std::thread::available_parallelism().unwrap().to_string().into()),
        ("VALLY_DUCKDB_THREADS", server::config::DEFAULT_DUCKDB_THREADS.to_string().into()),
        ("VALLY_TEST_TIME_LIMIT_SECS", TEST_TIME_LIMIT_SECS.into()),
    ]
}

async fn ready(server: &Server, launch: &Launch, logs: &Logs) -> Result<(), String> {
    let _waiting = server.waiting("서버 준비");
    let started = Instant::now();
    while !(matches!(server.link_state(), LinkState::Connected) && (logs.contains(SCREENER_WARMED) || server.logs().contains(SCREENER_WARMED)) && launch.ready.iter().all(|flag| flag.load(Ordering::SeqCst))) {
        if started.elapsed() > READY_LIMIT || matches!(server.link_state(), LinkState::Failed(_)) {
            return Err(format!("서버가 {}초 안에 준비되지 않았습니다. 연결 상태 {:?}, 대본에 없는 요청 {:?}\n{}{}", READY_LIMIT.as_secs(), server.link_state(), launch.transport.seen.unscripted.lock().unwrap(), server.logs(), logs.text()));
        }
        tokio::time::sleep(READY_POLL).await;
    }
    if !launch.ready.is_empty() {
        tokio::time::sleep(WATCH_SETTLE).await;
    }
    Ok(())
}

async fn settle(base: &str, after: &After) -> Result<(), String> {
    let client = reqwest::Client::new();
    let url = format!("{base}{}", after.request);
    let started = Instant::now();
    while let Err(failure) = call(&client, &url, None, &after.data).await {
        if started.elapsed() > READY_LIMIT {
            return Err(format!("먼저 부르는 조회가 {}초 안에 자료를 내지 않았습니다: {failure}", READY_LIMIT.as_secs()));
        }
        tokio::time::sleep(READY_POLL).await;
    }
    Ok(())
}

async fn time(base: &str, read: &Read) -> Result<(Duration, Duration), String> {
    let client = reqwest::Client::new();
    let url = format!("{base}{}", read.target());
    let first = call(&client, &url, read.body.as_ref(), &read.data).await?;
    let mut again = Vec::with_capacity(AGAIN_CALLS);
    for _ in 0..AGAIN_CALLS {
        again.push(call(&client, &url, read.body.as_ref(), &read.data).await?);
    }
    again.sort_unstable();
    Ok((first, again[AGAIN_CALLS / 2]))
}

async fn call(client: &reqwest::Client, url: &str, body: Option<&Value>, data: &str) -> Result<Duration, String> {
    let request = match body {
        None => client.get(url),
        Some(body) => client.post(url).header(header::CONTENT_TYPE, "application/json").body(body.to_string()),
    }
    .header(header::ACCEPT_ENCODING, "gzip");
    let failed = |error: reqwest::Error| format!("요청 실패: {error}");
    let started = Instant::now();
    let response = request.send().await.map_err(failed)?;
    let status = response.status();
    let header_of = |name: header::HeaderName| response.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned();
    let (encoding, kind) = (header_of(header::CONTENT_ENCODING), header_of(header::CONTENT_TYPE));
    let bytes = response.bytes().await.map_err(failed)?;
    let elapsed = started.elapsed();
    let mut raw = Vec::new();
    if encoding == "gzip" {
        GzDecoder::new(bytes.as_ref()).read_to_end(&mut raw).map_err(|error| format!("압축 풀기 실패: {error}"))?;
    } else {
        raw = bytes.to_vec();
    }
    let text = String::from_utf8_lossy(&raw);
    let shown = || text.chars().take(SHOWN_BODY_CHARS).collect::<String>();
    if status != reqwest::StatusCode::OK {
        return Err(format!("응답 {status}: {}", shown()));
    }
    let body = if kind.starts_with("application/octet-stream") {
        span_streams(&raw)?
    } else {
        parse(&kind, &text).map_err(|error| format!("JSON이 아닙니다({error}): {}", shown()))?
    };
    if has_data(body.pointer(data)) {
        Ok(elapsed)
    } else {
        Err(format!("'{data}' 자리에 자료가 없습니다: {}", shown()))
    }
}

fn span_streams(raw: &[u8]) -> Result<Value, String> {
    let span = hoga_format::decode(raw).map_err(|error| format!("호가 구간이 아닙니다: {error}"))?;
    Ok(Value::Object(span.streams.iter().filter(|stream| stream.rows() > 0).map(|stream| (format!("{:?}", stream.kind), stream.rows().into())).collect()))
}

fn parse(kind: &str, text: &str) -> serde_json::Result<Value> {
    if kind.starts_with("application/x-ndjson") {
        text.lines().filter(|line| !line.is_empty()).map(serde_json::from_str).collect::<serde_json::Result<Vec<Value>>>().map(Value::Array)
    } else {
        serde_json::from_str(text)
    }
}

fn has_data(found: Option<&Value>) -> bool {
    match found {
        None | Some(Value::Null) => false,
        Some(Value::Array(rows)) => !rows.is_empty(),
        Some(Value::Object(fields)) => !fields.is_empty(),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Bool(held)) => *held,
        Some(Value::Number(_)) => true,
    }
}
