use std::fmt;
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::Response;

pub const MIN_SLOW_THRESHOLD_MS: u64 = 1;
pub const MIN_SLOW_THRESHOLD: Duration = Duration::from_millis(MIN_SLOW_THRESHOLD_MS);
pub const DEFAULT_SLOW_THRESHOLD: Duration = Duration::from_millis(1_000);
pub const MAX_SLOW_THRESHOLD_MS: u64 = 3_600_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpLogConfigError(pub String);

impl fmt::Display for HttpLogConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for HttpLogConfigError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HttpLogConfig {
    slow_threshold: Duration,
}

impl HttpLogConfig {
    pub fn new(slow_threshold: Duration) -> Result<Self, HttpLogConfigError> {
        if slow_threshold < MIN_SLOW_THRESHOLD || slow_threshold > Duration::from_millis(MAX_SLOW_THRESHOLD_MS) {
            return Err(HttpLogConfigError(format!(
                "slow threshold must be between {MIN_SLOW_THRESHOLD_MS}ms and {MAX_SLOW_THRESHOLD_MS}ms: {slow_threshold:?}"
            )));
        }
        Ok(Self { slow_threshold })
    }

    pub fn from_millis(ms: u64) -> Result<Self, HttpLogConfigError> {
        Self::new(Duration::from_millis(ms))
    }

    pub fn slow_threshold(self) -> Duration {
        self.slow_threshold
    }
}

impl Default for HttpLogConfig {
    fn default() -> Self {
        Self { slow_threshold: DEFAULT_SLOW_THRESHOLD }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RequestDecision {
    Skip,
    Track { suppress_cancel: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WarnReason {
    SlowAndServerError,
    ServerError,
    Slow,
}

impl WarnReason {
    fn as_str(&self) -> &'static str {
        match self {
            WarnReason::SlowAndServerError => "slow_5xx",
            WarnReason::ServerError => "5xx",
            WarnReason::Slow => "slow",
        }
    }

    fn message(&self) -> &'static str {
        match self {
            WarnReason::SlowAndServerError => "느린 HTTP 5xx 응답",
            WarnReason::ServerError => "HTTP 5xx 응답",
            WarnReason::Slow => "느린 HTTP 응답",
        }
    }
}

struct InFlight {
    method: Method,
    path: String,
    started: tokio::time::Instant,
    slow_threshold: Duration,
    suppress_cancel: bool,
}

struct RequestGuard(Option<InFlight>);

impl RequestGuard {
    fn complete(&mut self) -> Option<InFlight> {
        self.0.take()
    }
}

impl Drop for RequestGuard {
    fn drop(&mut self) {
        let Some(flight) = self.0.take() else {
            return;
        };
        let elapsed = flight.started.elapsed();
        if std::thread::panicking() {
            tracing::warn!(
                method = %flight.method,
                path = flight.path.as_str(),
                elapsed_ms = elapsed_ms(elapsed),
                panicked = true,
                "HTTP 요청 처리 중 패닉이 발생했습니다"
            );
            return;
        }
        if !flight.suppress_cancel && elapsed >= flight.slow_threshold {
            tracing::warn!(
                method = %flight.method,
                path = flight.path.as_str(),
                elapsed_ms = elapsed_ms(elapsed),
                cancelled = true,
                "느린 HTTP 요청이 응답 전에 취소되었습니다"
            );
        }
    }
}

fn is_api_path(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

fn is_ws_path(path: &str) -> bool {
    path == "/api/ws" || path.starts_with("/api/ws/")
}

fn media_type_essence(raw: &str) -> &str {
    raw.split(';').next().map_or("", str::trim)
}

fn accepts_event_stream(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .any(|raw| raw.split(',').any(|range| media_type_essence(range).eq_ignore_ascii_case("text/event-stream")))
}

fn is_event_stream_response(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|raw| media_type_essence(raw).eq_ignore_ascii_case("text/event-stream"))
}

fn classify_request(path: &str, headers: &HeaderMap) -> RequestDecision {
    if !is_api_path(path) || is_ws_path(path) {
        RequestDecision::Skip
    } else {
        RequestDecision::Track { suppress_cancel: accepts_event_stream(headers) }
    }
}

fn classify_response(status: StatusCode, headers: &HeaderMap, elapsed: Duration, slow_threshold: Duration) -> Option<WarnReason> {
    if status == StatusCode::SWITCHING_PROTOCOLS {
        return None;
    }
    if !status.is_server_error() && is_event_stream_response(headers) {
        return None;
    }
    match (status.is_server_error(), elapsed >= slow_threshold) {
        (true, true) => Some(WarnReason::SlowAndServerError),
        (true, false) => Some(WarnReason::ServerError),
        (false, true) => Some(WarnReason::Slow),
        (false, false) => None,
    }
}

fn elapsed_ms(elapsed: Duration) -> u64 {
    u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
}

pub async fn observe(State(config): State<HttpLogConfig>, request: Request, next: Next) -> Response {
    let RequestDecision::Track { suppress_cancel } = classify_request(request.uri().path(), request.headers()) else {
        return next.run(request).await;
    };
    let mut guard = RequestGuard(Some(InFlight {
        method: request.method().clone(),
        path: request.uri().path().to_owned(),
        started: tokio::time::Instant::now(),
        slow_threshold: config.slow_threshold(),
        suppress_cancel,
    }));
    let response = next.run(request).await;
    if let Some(flight) = guard.complete() {
        let elapsed = flight.started.elapsed();
        let status = response.status();
        if let Some(reason) = classify_response(status, response.headers(), elapsed, flight.slow_threshold) {
            tracing::warn!(
                method = %flight.method,
                path = flight.path.as_str(),
                status = status.as_u16(),
                elapsed_ms = elapsed_ms(elapsed),
                reason = reason.as_str(),
                "{}",
                reason.message()
            );
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::body::Body;
    use axum::http::{HeaderValue, Request as HttpRequest};
    use axum::middleware::from_fn_with_state;
    use axum::response::IntoResponse;
    use axum::routing::{delete, get, post};
    use tower::ServiceExt;
    use tracing_subscriber::Layer;
    use tracing_subscriber::layer::SubscriberExt;

    use super::*;

    #[derive(Clone, Default)]
    struct Captured(Arc<Mutex<Vec<u8>>>);

    impl Captured {
        fn text(&self) -> String {
            String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
        }

        fn warn_lines(&self) -> Vec<String> {
            self.text()
                .lines()
                .filter(|line| line.contains("WARN"))
                .map(str::to_owned)
                .collect()
        }
    }

    impl Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn capture_guard() -> (Captured, tracing::subscriber::DefaultGuard) {
        let out = Captured::default();
        let writer = out.clone();
        let subscriber = tracing_subscriber::registry().with(
            tracing_subscriber::fmt::layer()
                .with_writer(move || writer.clone())
                .with_ansi(false)
                .with_filter(tracing_subscriber::EnvFilter::new("warn")),
        );
        let guard = tracing::subscriber::set_default(subscriber);
        (out, guard)
    }

    #[test]
    fn config_validates_threshold_bounds() {
        assert_eq!(HttpLogConfig::default().slow_threshold(), DEFAULT_SLOW_THRESHOLD);
        for invalid in [
            Duration::ZERO,
            Duration::from_nanos(1),
            Duration::from_micros(999),
            Duration::from_millis(MAX_SLOW_THRESHOLD_MS + 1),
        ] {
            let err = HttpLogConfig::new(invalid).expect_err(&format!("{invalid:?}"));
            assert!(!err.to_string().contains("VALLY_HTTP_SLOW_MS"), "{err}");
        }
        assert_eq!(
            HttpLogConfig::new(MIN_SLOW_THRESHOLD).unwrap().slow_threshold(),
            Duration::from_millis(MIN_SLOW_THRESHOLD_MS)
        );
        assert_eq!(
            HttpLogConfig::new(Duration::from_millis(MAX_SLOW_THRESHOLD_MS)).unwrap().slow_threshold(),
            Duration::from_millis(MAX_SLOW_THRESHOLD_MS)
        );
        assert!(HttpLogConfig::from_millis(0).is_err());
        assert!(HttpLogConfig::from_millis(MAX_SLOW_THRESHOLD_MS + 1).is_err());
        assert_eq!(
            HttpLogConfig::from_millis(MIN_SLOW_THRESHOLD_MS).unwrap().slow_threshold(),
            MIN_SLOW_THRESHOLD
        );
        assert_eq!(
            HttpLogConfig::from_millis(MAX_SLOW_THRESHOLD_MS).unwrap().slow_threshold(),
            Duration::from_millis(MAX_SLOW_THRESHOLD_MS)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn fast_2xx_and_4xx_api_requests_emit_no_warn() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(500)).unwrap();
        let app = Router::new()
            .route(
                "/api/ok",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    StatusCode::OK
                }),
            )
            .route(
                "/api/missing",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(499)).await;
                    StatusCode::NOT_FOUND
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let ok = app.clone().oneshot(HttpRequest::builder().uri("/api/ok").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let not_found = app.oneshot(HttpRequest::builder().uri("/api/missing").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());
    }

    #[tokio::test(start_paused = true)]
    async fn slow_2xx_api_request_emits_slow_warn() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(500)).unwrap();
        let app = Router::new()
            .route(
                "/api/slow",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    StatusCode::OK
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let resp = app.oneshot(HttpRequest::builder().uri("/api/slow").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        let line = &warns[0];
        assert!(line.contains("method=GET"), "{line}");
        assert!(line.contains("path=\"/api/slow\""), "{line}");
        assert!(line.contains("status=200"), "{line}");
        assert!(line.contains("elapsed_ms=500"), "{line}");
        assert!(line.contains("reason=\"slow\""), "{line}");
    }

    #[tokio::test(start_paused = true)]
    async fn fast_5xx_api_request_emits_5xx_warn() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(500)).unwrap();
        let app = Router::new()
            .route("/api/fail", post(|| async { StatusCode::SERVICE_UNAVAILABLE }))
            .layer(from_fn_with_state(config, observe));

        let resp = app
            .oneshot(HttpRequest::builder().method(Method::POST).uri("/api/fail").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        let line = &warns[0];
        assert!(line.contains("method=POST"), "{line}");
        assert!(line.contains("path=\"/api/fail\""), "{line}");
        assert!(line.contains("status=503"), "{line}");
        assert!(line.contains("elapsed_ms=0"), "{line}");
        assert!(line.contains("reason=\"5xx\""), "{line}");
    }

    #[tokio::test(start_paused = true)]
    async fn slow_5xx_api_request_emits_slow_5xx_warn() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(500)).unwrap();
        let app = Router::new()
            .route(
                "/api/slow-fail",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(750)).await;
                    StatusCode::INTERNAL_SERVER_ERROR
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let resp = app.oneshot(HttpRequest::builder().uri("/api/slow-fail").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        let line = &warns[0];
        assert!(line.contains("method=GET"), "{line}");
        assert!(line.contains("path=\"/api/slow-fail\""), "{line}");
        assert!(line.contains("status=500"), "{line}");
        assert!(line.contains("elapsed_ms=750"), "{line}");
        assert!(line.contains("reason=\"slow_5xx\""), "{line}");
    }

    #[tokio::test(start_paused = true)]
    async fn non_api_routes_emit_no_warn_even_when_slow_or_500() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(100)).unwrap();
        let slow_500 = || async {
            tokio::time::sleep(Duration::from_millis(250)).await;
            StatusCode::INTERNAL_SERVER_ERROR
        };
        let app = Router::new()
            .route("/", get(slow_500))
            .route("/assets/app.js", get(slow_500))
            .route("/v1/auth", get(slow_500))
            .route("/api-other/check", get(slow_500))
            .layer(from_fn_with_state(config, observe));

        for uri in ["/", "/assets/app.js", "/v1/auth", "/api-other/check"] {
            let resp = app.clone().oneshot(HttpRequest::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR, "{uri}");
        }
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());
    }

    #[tokio::test(start_paused = true)]
    async fn websocket_paths_and_switching_protocols_emit_no_warn() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(100)).unwrap();
        let slow_500 = || async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            StatusCode::INTERNAL_SERVER_ERROR
        };
        let app = Router::new()
            .route("/api/ws", get(slow_500))
            .route("/api/ws/live", get(slow_500))
            .route(
                "/api/switch",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    StatusCode::SWITCHING_PROTOCOLS
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let _ = app.clone().oneshot(HttpRequest::builder().uri("/api/ws").body(Body::empty()).unwrap()).await.unwrap();
        let _ = app.clone().oneshot(HttpRequest::builder().uri("/api/ws/live").body(Body::empty()).unwrap()).await.unwrap();
        let switch = app
            .oneshot(
                HttpRequest::builder()
                    .uri("/api/switch")
                    .header(header::UPGRADE, "websocket")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(switch.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());
    }

    #[tokio::test(start_paused = true)]
    async fn upgrade_websocket_header_on_non_ws_api_routes_still_warns() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(100)).unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let entered_handler = entered.clone();
        let app = Router::new()
            .route(
                "/api/upgrade-slow",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    StatusCode::OK
                }),
            )
            .route("/api/upgrade-5xx", get(|| async { StatusCode::INTERNAL_SERVER_ERROR }))
            .route(
                "/api/upgrade-slow-5xx",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    StatusCode::SERVICE_UNAVAILABLE
                }),
            )
            .route(
                "/api/upgrade-cancel",
                get(move || {
                    let entered = entered_handler.clone();
                    async move {
                        entered.notify_one();
                        std::future::pending::<StatusCode>().await
                    }
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let slow = app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .uri("/api/upgrade-slow")
                    .header(header::UPGRADE, "websocket")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(slow.status(), StatusCode::OK);

        let err = app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .uri("/api/upgrade-5xx")
                    .header(header::UPGRADE, "h2c, WebSocket")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(err.status(), StatusCode::INTERNAL_SERVER_ERROR);

        let slow_err = app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .uri("/api/upgrade-slow-5xx")
                    .header(header::UPGRADE, "websocket")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(slow_err.status(), StatusCode::SERVICE_UNAVAILABLE);

        let cancel_app = app.clone();
        let cancel_task = tokio::spawn(async move {
            let _ = cancel_app
                .oneshot(
                    HttpRequest::builder()
                        .uri("/api/upgrade-cancel")
                        .header(header::UPGRADE, "websocket")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
        });
        entered.notified().await;
        tokio::time::advance(Duration::from_millis(150)).await;
        cancel_task.abort();
        let _ = cancel_task.await;

        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 4, "{}", captured.text());
        assert!(warns[0].contains("path=\"/api/upgrade-slow\""), "{}", warns[0]);
        assert!(warns[0].contains("status=200"), "{}", warns[0]);
        assert!(warns[0].contains("reason=\"slow\""), "{}", warns[0]);
        assert!(warns[1].contains("path=\"/api/upgrade-5xx\""), "{}", warns[1]);
        assert!(warns[1].contains("status=500"), "{}", warns[1]);
        assert!(warns[1].contains("reason=\"5xx\""), "{}", warns[1]);
        assert!(warns[2].contains("path=\"/api/upgrade-slow-5xx\""), "{}", warns[2]);
        assert!(warns[2].contains("status=503"), "{}", warns[2]);
        assert!(warns[2].contains("reason=\"slow_5xx\""), "{}", warns[2]);
        assert!(warns[3].contains("path=\"/api/upgrade-cancel\""), "{}", warns[3]);
        assert!(warns[3].contains("cancelled=true"), "{}", warns[3]);
    }

    #[tokio::test(start_paused = true)]
    async fn panicking_handler_emits_panicked_warn_regardless_of_threshold_and_without_secrets() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(200)).unwrap();
        async fn panic_fast() -> StatusCode {
            tokio::time::sleep(Duration::from_millis(10)).await;
            panic!("fast handler panic")
        }
        async fn panic_slow() -> StatusCode {
            tokio::time::sleep(Duration::from_millis(250)).await;
            panic!("slow handler panic")
        }
        let app = Router::new()
            .route("/api/panic-fast", get(panic_fast))
            .route("/api/panic-slow", get(panic_slow))
            .layer(from_fn_with_state(config, observe));

        let fast_app = app.clone();
        let fast_join = tokio::spawn(async move {
            let _ = fast_app
                .oneshot(
                    HttpRequest::builder()
                        .uri("/api/panic-fast?token=PANIC_SECRET")
                        .header(header::AUTHORIZATION, "Bearer PANIC_AUTH")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
        })
        .await;
        assert!(fast_join.unwrap_err().is_panic());

        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        let fast_line = &warns[0];
        assert!(fast_line.contains("method=GET"), "{fast_line}");
        assert!(fast_line.contains("path=\"/api/panic-fast\""), "{fast_line}");
        assert!(fast_line.contains("elapsed_ms=10"), "{fast_line}");
        assert!(fast_line.contains("panicked=true"), "{fast_line}");
        assert!(!fast_line.contains("cancelled=true"), "{fast_line}");
        for secret in ["PANIC_SECRET", "PANIC_AUTH", "?token="] {
            assert!(!fast_line.contains(secret), "{secret} leaked in {fast_line}");
        }

        let slow_join = tokio::spawn(async move {
            let _ = app
                .oneshot(HttpRequest::builder().uri("/api/panic-slow").body(Body::empty()).unwrap())
                .await;
        })
        .await;
        assert!(slow_join.unwrap_err().is_panic());

        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 2, "{}", captured.text());
        let slow_line = &warns[1];
        assert!(slow_line.contains("method=GET"), "{slow_line}");
        assert!(slow_line.contains("path=\"/api/panic-slow\""), "{slow_line}");
        assert!(slow_line.contains("elapsed_ms=250"), "{slow_line}");
        assert!(slow_line.contains("panicked=true"), "{slow_line}");
        assert!(!slow_line.contains("cancelled=true"), "{slow_line}");
    }

    #[tokio::test(start_paused = true)]
    async fn sse_responses_and_accept_event_stream_cancel_and_5xx_behave_as_expected() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(100)).unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let entered_handler = entered.clone();
        let app = Router::new()
            .route(
                "/api/events",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    ([(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream; charset=utf-8"))], "data: ok\n\n").into_response()
                }),
            )
            .route(
                "/api/events-pending",
                get(move || {
                    let entered = entered_handler.clone();
                    async move {
                        entered.notify_one();
                        std::future::pending::<StatusCode>().await
                    }
                }),
            )
            .route(
                "/api/events-fail",
                get(|| async {
                    (StatusCode::INTERNAL_SERVER_ERROR, [(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))], "{}").into_response()
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let sse_ok = app.clone().oneshot(HttpRequest::builder().uri("/api/events").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(sse_ok.status(), StatusCode::OK);
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());

        let pending_app = app.clone();
        let pending_task = tokio::spawn(async move {
            let _ = pending_app
                .oneshot(
                    HttpRequest::builder()
                        .uri("/api/events-pending")
                        .header(header::ACCEPT, "application/json, Text/Event-Stream; q=0.9")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
        });
        entered.notified().await;
        tokio::time::advance(Duration::from_millis(250)).await;
        pending_task.abort();
        let _ = pending_task.await;
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());

        let sse_err = app
            .oneshot(
                HttpRequest::builder()
                    .uri("/api/events-fail")
                    .header(header::ACCEPT, "text/event-stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sse_err.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        assert!(warns[0].contains("path=\"/api/events-fail\""), "{}", warns[0]);
        assert!(warns[0].contains("status=500"), "{}", warns[0]);
        assert!(warns[0].contains("reason=\"5xx\""), "{}", warns[0]);
    }

    #[tokio::test(start_paused = true)]
    async fn cancelled_api_request_warns_only_at_or_after_threshold() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(200)).unwrap();
        let fast_entered = Arc::new(tokio::sync::Notify::new());
        let fast_entered_handler = fast_entered.clone();
        let slow_entered = Arc::new(tokio::sync::Notify::new());
        let slow_entered_handler = slow_entered.clone();
        let app = Router::new()
            .route(
                "/api/cancel-fast",
                delete(move || {
                    let entered = fast_entered_handler.clone();
                    async move {
                        entered.notify_one();
                        std::future::pending::<StatusCode>().await
                    }
                }),
            )
            .route(
                "/api/cancel-slow",
                delete(move || {
                    let entered = slow_entered_handler.clone();
                    async move {
                        entered.notify_one();
                        std::future::pending::<StatusCode>().await
                    }
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let fast_app = app.clone();
        let fast_task = tokio::spawn(async move {
            let _ = fast_app
                .oneshot(HttpRequest::builder().method(Method::DELETE).uri("/api/cancel-fast").body(Body::empty()).unwrap())
                .await;
        });
        fast_entered.notified().await;
        tokio::time::advance(Duration::from_millis(199)).await;
        fast_task.abort();
        let _ = fast_task.await;
        assert!(captured.warn_lines().is_empty(), "{}", captured.text());

        let slow_task = tokio::spawn(async move {
            let _ = app
                .oneshot(HttpRequest::builder().method(Method::DELETE).uri("/api/cancel-slow").body(Body::empty()).unwrap())
                .await;
        });
        slow_entered.notified().await;
        tokio::time::advance(Duration::from_millis(200)).await;
        slow_task.abort();
        let _ = slow_task.await;
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 1, "{}", captured.text());
        let line = &warns[0];
        assert!(line.contains("method=DELETE"), "{line}");
        assert!(line.contains("path=\"/api/cancel-slow\""), "{line}");
        assert!(line.contains("elapsed_ms=200"), "{line}");
        assert!(line.contains("cancelled=true"), "{line}");
    }

    #[tokio::test(start_paused = true)]
    async fn secret_query_headers_and_body_never_appear_in_logs() {
        let (captured, _guard) = capture_guard();
        let config = HttpLogConfig::new(Duration::from_millis(100)).unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let entered_handler = entered.clone();
        let app = Router::new()
            .route(
                "/api/secret-slow",
                post(|| async {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    StatusCode::OK
                }),
            )
            .route("/api/secret-5xx", post(|| async { StatusCode::INTERNAL_SERVER_ERROR }))
            .route(
                "/api/secret-cancel",
                post(move || {
                    let entered = entered_handler.clone();
                    async move {
                        entered.notify_one();
                        std::future::pending::<StatusCode>().await
                    }
                }),
            )
            .layer(from_fn_with_state(config, observe));

        let build_req = |path: &str| {
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("{path}?token=SECRET_QUERY_TOKEN_123&api_key=SECRET_QUERY_KEY_456"))
                .header(header::AUTHORIZATION, "Bearer SECRET_BEARER_TOKEN_789")
                .header(header::COOKIE, "vally_session=SECRET_COOKIE_012")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"app_secret":"SECRET_BODY_345"}"#))
                .unwrap()
        };

        let _ = app.clone().oneshot(build_req("/api/secret-slow")).await.unwrap();
        let _ = app.clone().oneshot(build_req("/api/secret-5xx")).await.unwrap();
        let cancel_app = app.clone();
        let cancel_task = tokio::spawn(async move {
            let _ = cancel_app.oneshot(build_req("/api/secret-cancel")).await;
        });
        entered.notified().await;
        tokio::time::advance(Duration::from_millis(150)).await;
        cancel_task.abort();
        let _ = cancel_task.await;

        let text = captured.text();
        let warns = captured.warn_lines();
        assert_eq!(warns.len(), 3, "{text}");
        for expected_path in ["/api/secret-slow", "/api/secret-5xx", "/api/secret-cancel"] {
            assert!(text.contains(expected_path), "{expected_path} missing in {text}");
        }
        for secret in [
            "SECRET_QUERY_TOKEN_123",
            "SECRET_QUERY_KEY_456",
            "SECRET_BEARER_TOKEN_789",
            "SECRET_COOKIE_012",
            "SECRET_BODY_345",
            "?token=",
        ] {
            assert!(!text.contains(secret), "{secret} leaked in {text}");
        }
    }
}
