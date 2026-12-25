use crate::shell::{NavigationPolicy, focus_window};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::Bytes;
use http::header::{CACHE_CONTROL, CONNECTION, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS};
use http::{Method, Request, Response, StatusCode};
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;
use tauri::{AppHandle, State, Url, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

const MIN_LOOPBACK_PORT: u16 = 1024;
const MAX_CONCURRENT_CALLBACK_CONNECTIONS: usize = 8;
const LOGIN_TIMEOUT: Duration = Duration::from_secs(600);
const CALLBACK_CONNECTION_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST_BYTES: usize = 8192;
const TOKEN_BYTES: usize = 32;
const START_PATH: &str = "/v1/app-login/start";
const FINISH_PATH: &str = "/v1/app-login/finish";
const DONE_PATH: &str = "/done";

const SUCCESS_HTML: &str = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>로그인 완료</title></head><body><h1>로그인을 마쳤습니다.</h1><p>앱으로 돌아가 주세요.</p></body></html>";
const FAILED_HTML: &str = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>로그인 실패</title></head><body><h1>로그인을 완료하지 못했습니다.</h1><p>앱으로 돌아가 다시 시도해 주세요.</p></body></html>";
const INVALID_HTML: &str = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>잘못된 요청</title></head><body><h1>잘못된 요청입니다.</h1><p>앱에서 다시 로그인해 주세요.</p></body></html>";

const UNSUPPORTED_PROVIDER_ERROR: &str = "지원하지 않는 로그인 방식입니다";
const LOGIN_TIMEOUT_ERROR: &str = "로그인 시간이 만료되었습니다. 다시 시도해 주세요.";
const LOGIN_CANCELLED_ERROR: &str = "로그인을 취소했습니다.";
const LOGIN_FAILED_ERROR: &str = "로그인을 완료하지 못했습니다. 다시 시도해 주세요.";
const BROWSER_OPEN_ERROR: &str = "기본 브라우저를 열 수 없습니다";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoginProvider {
    Google,
    Naver,
    Email,
}

impl LoginProvider {
    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        match raw {
            "google" => Ok(Self::Google),
            "naver" => Ok(Self::Naver),
            "email" => Ok(Self::Email),
            _ => Err(UNSUPPORTED_PROVIDER_ERROR),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Naver => "naver",
            Self::Email => "email",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

impl PkcePair {
    pub fn generate() -> Result<Self, String> {
        let verifier = random_token()?;
        let state = random_token()?;
        let challenge = s256_challenge(&verifier);
        Ok(Self { verifier, challenge, state })
    }
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("난수를 만들 수 없습니다: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn s256_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn build_start_url(app_url: &Url, provider: LoginProvider, challenge: &str, port: u16, state: &str) -> Result<Url, String> {
    if port < MIN_LOOPBACK_PORT {
        return Err("루프백 포트가 허용 범위 밖입니다".to_string());
    }
    let mut url = app_url.join(START_PATH).map_err(|error| error.to_string())?;
    url.set_query(None);
    url.set_fragment(None);
    url.query_pairs_mut()
        .append_pair("provider", provider.as_str())
        .append_pair("challenge", challenge)
        .append_pair("port", &port.to_string())
        .append_pair("state", state);
    Ok(url)
}

pub fn finish_post_script(code: &str, verifier: &str) -> Result<String, String> {
    let encoded_path = serde_json::to_string(FINISH_PATH).map_err(|error| error.to_string())?;
    let encoded_code = serde_json::to_string(code).map_err(|error| error.to_string())?;
    let encoded_verifier = serde_json::to_string(verifier).map_err(|error| error.to_string())?;
    Ok(format!(
        "(() => {{\
            const policy = document.createElement('meta');\
            policy.name = 'referrer';\
            policy.content = 'same-origin';\
            (document.head ?? document.documentElement).appendChild(policy);\
            const form = document.createElement('form');\
            form.method = 'POST';\
            form.action = {encoded_path};\
            form.style.display = 'none';\
            for (const [name, value] of [['code', {encoded_code}], ['verifier', {encoded_verifier}]]) {{\
                const input = document.createElement('input');\
                input.type = 'hidden';\
                input.name = name;\
                input.value = value;\
                form.appendChild(input);\
            }}\
            document.body.appendChild(form);\
            form.submit();\
        }})();"
    ))
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackOutcome {
    Code(String),
    Rejected(String),
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackDecision {
    Finish { status: StatusCode, body: &'static str, outcome: CallbackOutcome },
    Ignore { status: StatusCode, body: &'static str },
}

fn decide_callback(method: &Method, target: &str, expected_state: &str) -> CallbackDecision {
    let invalid = CallbackDecision::Ignore { status: StatusCode::BAD_REQUEST, body: INVALID_HTML };
    if method != Method::GET {
        return CallbackDecision::Ignore { status: StatusCode::METHOD_NOT_ALLOWED, body: INVALID_HTML };
    }
    if !target.starts_with('/') {
        return invalid;
    }
    let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return invalid;
    };
    if parsed.path() != DONE_PATH {
        return CallbackDecision::Ignore { status: StatusCode::NOT_FOUND, body: "" };
    }
    let mut params = HashMap::new();
    for (key, value) in parsed.query_pairs() {
        if params.insert(key.into_owned(), value.into_owned()).is_some() {
            return invalid;
        }
    }
    let Some(state) = params.get("state") else {
        return invalid;
    };
    if !bool::from(state.as_bytes().ct_eq(expected_state.as_bytes())) {
        return invalid;
    }
    if let Some(error) = params.get("error").filter(|value| !value.is_empty()) {
        return CallbackDecision::Finish {
            status: StatusCode::OK,
            body: FAILED_HTML,
            outcome: CallbackOutcome::Rejected(error.clone()),
        };
    }
    if let Some(code) = params.get("code").filter(|value| !value.is_empty()) {
        return CallbackDecision::Finish {
            status: StatusCode::OK,
            body: SUCCESS_HTML,
            outcome: CallbackOutcome::Code(code.clone()),
        };
    }
    invalid
}

async fn bind_loopback_listener() -> Result<(TcpListener, u16), String> {
    let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));
    let listener = TcpListener::bind(addr).await.map_err(|error| format!("루프백 리스너를 열 수 없습니다: {error}"))?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    if port < MIN_LOOPBACK_PORT {
        return Err("루프백 포트가 허용 범위 밖입니다".to_string());
    }
    Ok((listener, port))
}

enum CallbackLoopEvent {
    Accepted(TcpStream),
    Outcome(CallbackOutcome),
}

async fn wait_for_callback(listener: TcpListener, expected_state: &str, timeout: Duration, mut cancel_rx: oneshot::Receiver<()>) -> Result<CallbackOutcome, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    let (outcome_tx, mut outcome_rx) = mpsc::channel::<CallbackOutcome>(4);
    let expected = Arc::<str>::from(expected_state);
    let mut connections = VecDeque::<JoinHandle<()>>::new();
    let result = loop {
        match poll_callback_loop(&listener, deadline, &mut cancel_rx, &mut outcome_rx).await {
            Ok(CallbackLoopEvent::Outcome(outcome)) => break Ok(outcome),
            Ok(CallbackLoopEvent::Accepted(stream)) => {
                connections.retain(|connection| !connection.is_finished());
                if connections.len() >= MAX_CONCURRENT_CALLBACK_CONNECTIONS
                    && let Some(oldest) = connections.pop_front()
                {
                    oldest.abort();
                    let _ = oldest.await;
                }
                let expected = Arc::clone(&expected);
                let tx = outcome_tx.clone();
                connections.push_back(tokio::spawn(async move {
                    if let Some(outcome) = handle_connection(stream, expected).await {
                        let _ = tx.send(outcome).await;
                    }
                }));
            }
            Err(error) => break Err(error),
        }
    };
    for connection in connections {
        connection.abort();
    }
    result
}

async fn poll_callback_loop(
    listener: &TcpListener,
    deadline: tokio::time::Instant,
    cancel_rx: &mut oneshot::Receiver<()>,
    outcome_rx: &mut mpsc::Receiver<CallbackOutcome>,
) -> Result<CallbackLoopEvent, String> {
    let mut timer = std::pin::pin!(tokio::time::sleep_until(deadline));
    let mut cancel = Pin::new(cancel_rx);
    std::future::poll_fn(|cx| {
        if cancel.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err(LOGIN_CANCELLED_ERROR.to_string()));
        }
        if let Poll::Ready(Some(outcome)) = outcome_rx.poll_recv(cx) {
            return Poll::Ready(Ok(CallbackLoopEvent::Outcome(outcome)));
        }
        if timer.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err(LOGIN_TIMEOUT_ERROR.to_string()));
        }
        match listener.poll_accept(cx) {
            Poll::Ready(Ok((stream, _))) => Poll::Ready(Ok(CallbackLoopEvent::Accepted(stream))),
            Poll::Ready(Err(error)) => Poll::Ready(Err(format!("루프백 연결을 받지 못했습니다: {error}"))),
            Poll::Pending => Poll::Pending,
        }
    })
    .await
}

async fn handle_connection(stream: TcpStream, expected_state: Arc<str>) -> Option<CallbackOutcome> {
    let received = Arc::new(Mutex::new(None));
    let outcome_slot = Arc::clone(&received);
    let service = service_fn(move |request: Request<Incoming>| {
        let (status, body) = match decide_callback(request.method(), &request.uri().to_string(), &expected_state) {
            CallbackDecision::Finish { status, body, outcome } => {
                *outcome_slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(outcome);
                (status, body)
            }
            CallbackDecision::Ignore { status, body } => (status, body),
        };
        std::future::ready(Ok::<_, Infallible>(callback_response(status, body)))
    });
    let connection = http1::Builder::new()
        .keep_alive(false)
        .title_case_headers(true)
        .max_buf_size(MAX_REQUEST_BYTES)
        .serve_connection(TokioIo::new(stream), service);
    let _ = tokio::time::timeout(CALLBACK_CONNECTION_TIMEOUT, connection).await;
    received.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take()
}

fn callback_response(status: StatusCode, body: &'static str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/html; charset=utf-8")
        .header(CACHE_CONTROL, "no-store")
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(CONNECTION, "close")
        .body(Full::new(Bytes::from_static(body.as_bytes())))
        .expect("고정 콜백 응답")
}

struct ActiveLogin {
    id: u64,
    cancel: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct LoginCoordinator {
    next_id: AtomicU64,
    active: Mutex<Option<ActiveLogin>>,
}

impl LoginCoordinator {
    fn register(&self) -> (u64, oneshot::Receiver<()>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        let previous = self.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).replace(ActiveLogin { id, cancel: tx });
        if let Some(previous) = previous {
            let _ = previous.cancel.send(());
        }
        (id, rx)
    }

    fn is_active(&self, id: u64) -> bool {
        self.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref().is_some_and(|active| active.id == id)
    }

    fn clear_if(&self, id: u64) {
        let mut guard = self.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.as_ref().is_some_and(|active| active.id == id) {
            *guard = None;
        }
    }
}

struct ActiveLoginGuard<'a> {
    coordinator: &'a LoginCoordinator,
    id: u64,
}

impl Drop for ActiveLoginGuard<'_> {
    fn drop(&mut self) {
        self.coordinator.clear_if(self.id);
    }
}

#[tauri::command]
pub async fn begin_login(
    app: AppHandle,
    window: WebviewWindow,
    policy: State<'_, NavigationPolicy>,
    coordinator: State<'_, LoginCoordinator>,
    provider: String,
) -> Result<(), String> {
    let provider = LoginProvider::parse(&provider)?;
    let pkce = PkcePair::generate()?;
    let (listener, port) = bind_loopback_listener().await?;
    let start_url = build_start_url(policy.app_url(), provider, &pkce.challenge, port, &pkce.state)?;
    let (id, cancel_rx) = coordinator.register();
    let _guard = ActiveLoginGuard { coordinator: coordinator.inner(), id };
    app.opener().open_url(start_url.as_str(), None::<&str>).map_err(|_| BROWSER_OPEN_ERROR.to_string())?;
    let outcome = wait_for_callback(listener, &pkce.state, LOGIN_TIMEOUT, cancel_rx).await?;
    focus_window(&window);
    match outcome {
        CallbackOutcome::Code(code) => {
            if !coordinator.is_active(id) {
                return Err(LOGIN_CANCELLED_ERROR.to_string());
            }
            let current = window.url().map_err(|error| error.to_string())?;
            if current.origin() != policy.app_url().origin() {
                return Err(LOGIN_FAILED_ERROR.to_string());
            }
            let script = finish_post_script(&code, &pkce.verifier)?;
            if !coordinator.is_active(id) {
                return Err(LOGIN_CANCELLED_ERROR.to_string());
            }
            window.eval(&script).map_err(|error| error.to_string())?;
            Ok(())
        }
        CallbackOutcome::Rejected(_) => Err(LOGIN_FAILED_ERROR.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const FORBIDDEN_COPY_TERMS: &[&str] = &["키움", "한투", "한국투자", "8005", "8050", "1904", "점검", "장애", "게이트웨이"];

    fn is_unreserved(value: &str) -> bool {
        value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~'))
    }

    fn is_base64url(value: &str) -> bool {
        value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    }

    #[test]
    fn provider_parser_accepts_only_google_naver_and_email() {
        assert_eq!(LoginProvider::parse("google"), Ok(LoginProvider::Google));
        assert_eq!(LoginProvider::parse("naver"), Ok(LoginProvider::Naver));
        assert_eq!(LoginProvider::parse("email"), Ok(LoginProvider::Email));
        for provider in [LoginProvider::Google, LoginProvider::Naver, LoginProvider::Email] {
            assert_eq!(LoginProvider::parse(provider.as_str()), Ok(provider));
        }
        assert!(LoginProvider::parse("github").is_err());
        assert!(LoginProvider::parse("").is_err());
    }

    #[test]
    fn pkce_pair_matches_api_contract_format_and_s256_challenge() {
        let pair = PkcePair::generate().unwrap();
        assert!((43..=128).contains(&pair.verifier.len()) && is_unreserved(&pair.verifier));
        assert!((16..=128).contains(&pair.state.len()) && is_unreserved(&pair.state));
        assert_eq!(pair.challenge.len(), 43);
        assert!(is_base64url(&pair.challenge));
        assert_eq!(pair.challenge, s256_challenge(&pair.verifier));
        let other = PkcePair::generate().unwrap();
        assert_ne!(pair.verifier, other.verifier);
        assert_ne!(pair.state, other.state);
    }

    #[test]
    fn start_url_targets_app_origin_with_required_query_parameters() {
        let base = Url::parse("https://retrading.io/home").unwrap();
        let pair = PkcePair::generate().unwrap();
        let url = build_start_url(&base, LoginProvider::Google, &pair.challenge, 41234, &pair.state).unwrap();
        assert_eq!(url.origin().ascii_serialization(), "https://retrading.io");
        assert_eq!(url.path(), START_PATH);
        let params: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(params.get("provider").map(String::as_str), Some("google"));
        assert_eq!(params.get("challenge").map(String::as_str), Some(pair.challenge.as_str()));
        assert_eq!(params.get("port").map(String::as_str), Some("41234"));
        assert_eq!(params.get("state").map(String::as_str), Some(pair.state.as_str()));
        assert!(build_start_url(&base, LoginProvider::Naver, &pair.challenge, 80, &pair.state).is_err());
    }

    #[test]
    fn callback_parser_ignores_non_done_paths_and_mismatched_state_and_accepts_code_or_error() {
        let expected = "valid-state-token-0123456789";
        let get = |target: &str| decide_callback(&Method::GET, target, expected);
        assert!(matches!(get("/favicon.ico"), CallbackDecision::Ignore { status: StatusCode::NOT_FOUND, .. }));
        assert!(matches!(
            decide_callback(&Method::POST, "/done?code=abc&state=valid-state-token-0123456789", expected),
            CallbackDecision::Ignore { status: StatusCode::METHOD_NOT_ALLOWED, .. }
        ));
        assert!(matches!(get("/done?code=abc&state=wrong-state"), CallbackDecision::Ignore { status: StatusCode::BAD_REQUEST, .. }));
        assert!(matches!(
            get("/done?code=abc&code=def&state=valid-state-token-0123456789"),
            CallbackDecision::Ignore { status: StatusCode::BAD_REQUEST, .. }
        ));
        assert!(matches!(
            get("http://127.0.0.1/done?code=abc&state=valid-state-token-0123456789"),
            CallbackDecision::Ignore { status: StatusCode::BAD_REQUEST, .. }
        ));
        assert_eq!(
            get("/done?code=one-time-code&state=valid-state-token-0123456789"),
            CallbackDecision::Finish {
                status: StatusCode::OK,
                body: SUCCESS_HTML,
                outcome: CallbackOutcome::Code("one-time-code".to_string()),
            }
        );
        assert_eq!(
            get("/done?error=access_denied&state=valid-state-token-0123456789"),
            CallbackDecision::Finish {
                status: StatusCode::OK,
                body: FAILED_HTML,
                outcome: CallbackOutcome::Rejected("access_denied".to_string()),
            }
        );
    }

    #[test]
    fn loopback_listener_ignores_decoy_requests_and_resolves_on_valid_state() {
        tauri::async_runtime::block_on(async {
            let (listener, port) = bind_loopback_listener().await.unwrap();
            let state = "state-token-abcdefghijklmnop";
            let (_tx, rx) = oneshot::channel();
            let server = tokio::spawn(async move { wait_for_callback(listener, state, Duration::from_secs(5), rx).await });
            async fn send(port: u16, request: &str) -> String {
                let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                stream.write_all(request.as_bytes()).await.unwrap();
                let mut response = String::new();
                stream.read_to_string(&mut response).await.unwrap();
                response
            }
            let favicon = send(port, "GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
            assert!(favicon.starts_with("HTTP/1.1 404 Not Found"));
            let wrong = send(port, "GET /done?code=evil&state=wrong HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
            assert!(wrong.starts_with("HTTP/1.1 400 Bad Request"));
            let ok = send(port, &format!("GET /done?code=real-code-123&state={state} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")).await;
            assert!(ok.starts_with("HTTP/1.1 200 OK"));
            assert!(ok.contains("Cache-Control: no-store"));
            assert!(ok.contains("앱으로 돌아가 주세요."));
            assert_eq!(server.await.unwrap(), Ok(CallbackOutcome::Code("real-code-123".to_string())));
        });
    }

    #[test]
    fn a_new_login_attempt_cancels_the_previous_listener_immediately() {
        tauri::async_runtime::block_on(async {
            let coordinator = LoginCoordinator::default();
            let (listener, _port) = bind_loopback_listener().await.unwrap();
            let (first_id, first_rx) = coordinator.register();
            let first = tokio::spawn(async move { wait_for_callback(listener, "state-1", Duration::from_secs(30), first_rx).await });
            let (second_id, _second_rx) = coordinator.register();
            assert_eq!(first.await.unwrap(), Err(LOGIN_CANCELLED_ERROR.to_string()));
            coordinator.clear_if(first_id);
            assert!(coordinator.active.lock().unwrap().as_ref().is_some_and(|active| active.id == second_id));
            coordinator.clear_if(second_id);
            assert!(coordinator.active.lock().unwrap().is_none());
        });
    }

    #[test]
    fn stalled_tcp_client_does_not_block_valid_callback_or_cancellation() {
        tauri::async_runtime::block_on(async {
            let (listener, port) = bind_loopback_listener().await.unwrap();
            let (_tx, rx) = oneshot::channel();
            let state = "state-concurrent-123456";
            let server = tokio::spawn(async move { wait_for_callback(listener, state, Duration::from_secs(5), rx).await });
            let _stalled = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            let mut valid = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            valid
                .write_all(format!("GET /done?code=fast-code&state={state} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
                .await
                .unwrap();
            let outcome = tokio::time::timeout(Duration::from_secs(1), server).await.unwrap().unwrap();
            assert_eq!(outcome, Ok(CallbackOutcome::Code("fast-code".to_string())));

            let coordinator = LoginCoordinator::default();
            let (listener2, port2) = bind_loopback_listener().await.unwrap();
            let (first_id, first_rx) = coordinator.register();
            assert!(coordinator.is_active(first_id));
            let server2 = tokio::spawn(async move { wait_for_callback(listener2, "state-cancel-123456", Duration::from_secs(10), first_rx).await });
            let _stalled2 = TcpStream::connect((Ipv4Addr::LOCALHOST, port2)).await.unwrap();
            let (second_id, _second_rx) = coordinator.register();
            assert!(!coordinator.is_active(first_id));
            assert!(coordinator.is_active(second_id));
            let cancelled = tokio::time::timeout(Duration::from_secs(1), server2).await.unwrap().unwrap();
            assert_eq!(cancelled, Err(LOGIN_CANCELLED_ERROR.to_string()));
        });
    }

    #[test]
    fn idle_connections_filling_the_limit_do_not_swallow_the_valid_callback() {
        tauri::async_runtime::block_on(async {
            let (listener, port) = bind_loopback_listener().await.unwrap();
            let (_tx, rx) = oneshot::channel();
            let state = "state-saturated-123456";
            let server = tokio::spawn(async move { wait_for_callback(listener, state, Duration::from_secs(5), rx).await });
            let mut idle = Vec::new();
            for _ in 0..MAX_CONCURRENT_CALLBACK_CONNECTIONS {
                idle.push(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap());
            }
            let mut valid = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            valid
                .write_all(format!("GET /done?code=late-code&state={state} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
                .await
                .unwrap();
            let mut evicted = [0u8; 1];
            let oldest = tokio::time::timeout(Duration::from_secs(1), idle[0].read(&mut evicted)).await;
            let mut response = String::new();
            let _ = tokio::time::timeout(Duration::from_secs(1), valid.read_to_string(&mut response)).await;
            assert!(response.starts_with("HTTP/1.1 200 OK"), "response={response:?}");
            assert!(matches!(oldest, Ok(Ok(0) | Err(_))), "가장 오래된 유휴 연결이 닫혀야 합니다: {oldest:?}");
            let outcome = tokio::time::timeout(Duration::from_secs(1), server).await.unwrap().unwrap();
            assert_eq!(outcome, Ok(CallbackOutcome::Code("late-code".to_string())));
        });
    }

    #[test]
    fn finish_script_encodes_values_as_json_and_posts_to_finish_path() {
        let script = finish_post_script("code'\"\\n", "verifier-abc").unwrap();
        assert!(script.contains(FINISH_PATH));
        assert!(script.contains("form.method = 'POST'"));
        assert!(script.contains("policy.content = 'same-origin'"));
        assert!(script.find("policy.content").unwrap() < script.find("form.submit()").unwrap());
        assert!(script.contains("\"code'\\\"\\\\n\""));
        assert!(script.contains("\"verifier-abc\""));
    }

    #[test]
    fn login_copy_has_no_forbidden_public_terms() {
        let texts = [
            SUCCESS_HTML,
            FAILED_HTML,
            INVALID_HTML,
            UNSUPPORTED_PROVIDER_ERROR,
            LOGIN_TIMEOUT_ERROR,
            LOGIN_CANCELLED_ERROR,
            LOGIN_FAILED_ERROR,
            BROWSER_OPEN_ERROR,
        ];
        for text in texts {
            for forbidden in FORBIDDEN_COPY_TERMS {
                assert!(!text.contains(forbidden), "로그인 문구에 금지 낱말 {forbidden}가 있습니다: {text}");
            }
        }
    }
}
