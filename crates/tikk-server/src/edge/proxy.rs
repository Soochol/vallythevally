use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::http::header::{CONNECTION, HOST, PROXY_AUTHENTICATE, PROXY_AUTHORIZATION, TE, TRAILER, TRANSFER_ENCODING, UPGRADE};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode, Uri, Version};
use axum::response::{IntoResponse, Response};
use hyper::client::conn::http1::SendRequest;
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;

const IDLE_LIMIT: usize = 32;
const CONNECT_LIMIT: Duration = Duration::from_secs(3);
const KEEP_ALIVE: HeaderName = HeaderName::from_static("keep-alive");
const HOP_BY_HOP: [HeaderName; 8] = [CONNECTION, KEEP_ALIVE, PROXY_AUTHENTICATE, PROXY_AUTHORIZATION, TE, TRAILER, TRANSFER_ENCODING, UPGRADE];
const FORWARDING_CLAIMS: [&str; 4] = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"];
const IP_HEADERS: [&str; 2] = ["x-tikk-client-ip", "cf-connecting-ip"];

pub fn client_ip(headers: &HeaderMap, name: &HeaderName) -> Option<IpAddr> {
    let line = headers.get_all(name).iter().next_back()?.to_str().ok()?;
    line.rsplit(',').next()?.trim().parse::<IpAddr>().ok().map(|address| address.to_canonical())
}

fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let listed: Vec<HeaderName> = headers.get_all(CONNECTION).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).filter_map(|option| HeaderName::from_bytes(option.trim().as_bytes()).ok()).collect();
    for name in HOP_BY_HOP.iter().chain(listed.iter()) {
        headers.remove(name);
    }
}

fn closes_connection(headers: &HeaderMap) -> bool {
    headers.get_all(CONNECTION).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).any(|option| option.trim().eq_ignore_ascii_case("close"))
}

pub fn rewrite(request: Request<Body>, client_ip_header: &HeaderName) -> Request<Body> {
    let (mut parts, body) = request.into_parts();
    let address = client_ip(&parts.headers, client_ip_header);
    let host = parts.headers.get(HOST).cloned().or_else(|| parts.uri.authority().and_then(|authority| HeaderValue::from_str(authority.as_str()).ok()));
    strip_hop_by_hop(&mut parts.headers);
    for name in FORWARDING_CLAIMS.into_iter().chain(IP_HEADERS) {
        parts.headers.remove(name);
    }
    parts.headers.remove(client_ip_header);
    if let Some(address) = address
        && let Ok(value) = HeaderValue::from_str(&address.to_string())
    {
        for name in IP_HEADERS.into_iter().map(HeaderName::from_static).chain([client_ip_header.clone()]) {
            parts.headers.insert(name, value.clone());
        }
    }
    if let Some(host) = host {
        parts.headers.insert(HOST, host);
    }
    parts.uri = parts.uri.path_and_query().and_then(|target| target.as_str().parse::<Uri>().ok()).unwrap_or_else(|| Uri::from_static("/"));
    parts.version = Version::HTTP_11;
    Request::from_parts(parts, body)
}

enum Attempt {
    Unsent(Box<Request<Body>>),
    Failed(String),
}

pub struct Upstream {
    address: SocketAddr,
    idle: Mutex<Vec<SendRequest<Body>>>,
}

impl Upstream {
    pub fn new(address: SocketAddr) -> Upstream {
        Upstream { address, idle: Mutex::new(Vec::new()) }
    }

    pub async fn forward(&self, request: Request<Body>) -> Response {
        match self.send(request).await {
            Ok(response) => response,
            Err(error) => {
                tracing::warn!(%error, upstream = %self.address, "account 라우터에 넘기지 못했다");
                StatusCode::BAD_GATEWAY.into_response()
            }
        }
    }

    async fn send(&self, request: Request<Body>) -> Result<Response, String> {
        let mut request = request;
        while let Some(sender) = self.ready_connection() {
            match self.attempt(sender, request).await {
                Ok(response) => return Ok(response),
                Err(Attempt::Unsent(unsent)) => request = *unsent,
                Err(Attempt::Failed(error)) => return Err(error),
            }
        }
        let sender = self.connect().await?;
        match self.attempt(sender, request).await {
            Ok(response) => Ok(response),
            Err(Attempt::Unsent(_)) => Err("새 연결에서 요청이 나가지 못했다".to_owned()),
            Err(Attempt::Failed(error)) => Err(error),
        }
    }

    fn ready_connection(&self) -> Option<SendRequest<Body>> {
        let mut idle = self.idle.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        idle.retain(|sender| !sender.is_closed());
        let position = idle.iter().position(|sender| sender.is_ready())?;
        Some(idle.swap_remove(position))
    }

    async fn connect(&self) -> Result<SendRequest<Body>, String> {
        let stream = tokio::time::timeout(CONNECT_LIMIT, TcpStream::connect(self.address)).await.map_err(|_| "연결 시간이 지났다".to_owned())?.map_err(|error| error.to_string())?;
        let (sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(|error| error.to_string())?;
        tokio::spawn(connection);
        Ok(sender)
    }

    fn keep(&self, sender: SendRequest<Body>) {
        let mut idle = self.idle.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !sender.is_closed() && idle.len() < IDLE_LIMIT {
            idle.push(sender);
        }
    }

    async fn attempt(&self, mut sender: SendRequest<Body>, request: Request<Body>) -> Result<Response, Attempt> {
        match sender.try_send_request(request).await {
            Ok(answered) => {
                let (mut parts, body) = answered.into_parts();
                if !closes_connection(&parts.headers) {
                    self.keep(sender);
                }
                strip_hop_by_hop(&mut parts.headers);
                Ok(Response::from_parts(parts, Body::new(body)))
            }
            Err(mut failure) => match failure.take_message() {
                Some(unsent) => Err(Attempt::Unsent(Box::new(unsent))),
                None => Err(Attempt::Failed(failure.into_error().to_string())),
            },
        }
    }
}
