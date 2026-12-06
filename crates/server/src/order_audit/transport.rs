use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use crate::config::Secret;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRequest {
    pub method: Method,
    pub path: &'static str,
    pub cookie: Option<Secret<String>>,
    pub bearer: Option<Secret<String>>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreached;

pub trait AuditTransport: Send + Sync {
    fn send(&self, request: AuditRequest) -> BoxFuture<Result<AuditResponse, Unreached>>;
}

pub struct HttpTransport {
    http: reqwest::Client,
    origin: String,
}

impl HttpTransport {
    pub fn new(origin: &str) -> Result<HttpTransport, reqwest::Error> {
        let http = reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT).timeout(REQUEST_TIMEOUT).redirect(reqwest::redirect::Policy::none()).build()?;
        Ok(HttpTransport { http, origin: origin.trim_end_matches('/').to_owned() })
    }
}

impl AuditTransport for HttpTransport {
    fn send(&self, request: AuditRequest) -> BoxFuture<Result<AuditResponse, Unreached>> {
        let url = format!("{}{}", self.origin, request.path);
        let builder = match request.method {
            Method::Get => self.http.get(url),
            Method::Post => self.http.post(url).header(reqwest::header::ORIGIN, &self.origin).header(reqwest::header::CONTENT_TYPE, "application/json"),
        };
        let builder = match request.cookie {
            Some(cookie) => builder.header(reqwest::header::COOKIE, cookie.expose()),
            None => builder,
        };
        let builder = match request.bearer {
            Some(token) => builder.bearer_auth(token.expose()),
            None => builder,
        };
        let builder = match request.body {
            Some(body) => builder.body(body),
            None => builder,
        };
        Box::pin(async move {
            let response = builder.send().await.map_err(|_| Unreached)?;
            let status = response.status().as_u16();
            let body = response.text().await.map_err(|_| Unreached)?;
            Ok(AuditResponse { status, body })
        })
    }
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::http::HeaderMap;
    use axum::routing::{get, post};

    use super::*;

    fn header(headers: &HeaderMap, name: &str) -> String {
        headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("-").to_owned()
    }

    async fn serve() -> String {
        let echo = |headers: HeaderMap, body: String| async move { format!("{}|{}|{}|{body}", header(&headers, "origin"), header(&headers, "cookie"), header(&headers, "authorization")) };
        let app = Router::new().route("/echo", post(echo)).route("/fixed", get(|| async { (axum::http::StatusCode::CONFLICT, "busy") }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        origin
    }

    #[tokio::test]
    async fn a_post_carries_its_own_origin_cookie_bearer_and_body_and_a_status_is_returned_as_is() {
        let origin = serve().await;
        let transport = HttpTransport::new(&format!("{origin}/")).unwrap();
        let echoed = transport.send(AuditRequest { method: Method::Post, path: "/echo", cookie: Some(Secret::new("s=1".to_owned())), bearer: Some(Secret::new("tok".to_owned())), body: Some("{}".into()) }).await.unwrap();
        assert_eq!((echoed.status, echoed.body), (200, format!("{origin}|s=1|Bearer tok|{{}}")));
        let busy = transport.send(AuditRequest { method: Method::Get, path: "/fixed", cookie: None, bearer: None, body: None }).await.unwrap();
        assert_eq!((busy.status, busy.body.as_str()), (409, "busy"));
    }

    #[tokio::test]
    async fn an_unreachable_server_is_unreached_not_a_status() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let transport = HttpTransport::new(&origin).unwrap();
        let outcome = transport.send(AuditRequest { method: Method::Get, path: "/fixed", cookie: None, bearer: None, body: None }).await;
        assert_eq!(outcome, Err(Unreached));
    }
}
