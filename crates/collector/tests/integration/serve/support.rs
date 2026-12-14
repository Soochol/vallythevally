use std::path::Path;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use collector::serve::router;
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;

pub const DATE: &str = "20260720";

pub fn shared_built_day() -> &'static Path {
    crate::span_build::support::shared_built_fixture_day()
}

pub fn copied_built_day() -> TempDir {
    crate::span_build::support::copy_built_fixture_day()
}

pub struct Reply {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().unwrap())
    }
}

pub fn app(data: &Path) -> Router {
    router(data.to_path_buf())
}

pub async fn get(app: &Router, path: &str, accept_encoding: Option<&str>) -> Reply {
    let mut request = Request::builder().uri(path);
    if let Some(value) = accept_encoding {
        request = request.header("accept-encoding", value);
    }
    let response = app.clone().oneshot(request.body(Body::empty()).unwrap()).await.unwrap();
    let (parts, body) = response.into_parts();
    Reply { status: parts.status, headers: parts.headers, body: body.collect().await.unwrap().to_bytes().to_vec() }
}
