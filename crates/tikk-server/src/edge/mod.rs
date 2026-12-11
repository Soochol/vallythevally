mod guard;
pub mod headers;
mod proxy;
pub mod settings;
pub mod web;

use std::future::Future;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE, HOST, REFERRER_POLICY, SERVER, USER_AGENT, VARY, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderName, HeaderValue, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use tokio::net::TcpListener;

use crate::compose::EdgeContext;
use headers::VaultVariant;

pub use guard::{Decision, Target, decide};
pub use settings::{EdgeSettings, Site};

const CONTENT_SECURITY_POLICY: HeaderName = HeaderName::from_static("content-security-policy");
const ORIGIN_AGENT_CLUSTER: HeaderName = HeaderName::from_static("origin-agent-cluster");

struct Policies {
    app: HeaderValue,
    vault_document_web: HeaderValue,
    vault_document_app: HeaderValue,
    vault_worker_web: HeaderValue,
    vault_worker_app: HeaderValue,
}

fn policy_value(policy: String) -> Result<HeaderValue, String> {
    HeaderValue::from_str(&policy).map_err(|error| format!("CSP를 헤더로 만들지 못했다: {error}"))
}

impl Policies {
    fn from_settings(settings: &EdgeSettings) -> Result<Policies, String> {
        let origin = settings.app_origin();
        Ok(Policies {
            app: policy_value(headers::app_policy(&settings.feed_origin(), &settings.vault_origin()))?,
            vault_document_web: policy_value(headers::vault_document_policy(&origin, VaultVariant::Web))?,
            vault_document_app: policy_value(headers::vault_document_policy(&origin, VaultVariant::App))?,
            vault_worker_web: policy_value(headers::vault_worker_policy(&origin, VaultVariant::Web))?,
            vault_worker_app: policy_value(headers::vault_worker_policy(&origin, VaultVariant::App))?,
        })
    }

    fn document(&self, variant: VaultVariant) -> &HeaderValue {
        match variant {
            VaultVariant::Web => &self.vault_document_web,
            VaultVariant::App => &self.vault_document_app,
        }
    }

    fn worker(&self, variant: VaultVariant) -> &HeaderValue {
        match variant {
            VaultVariant::Web => &self.vault_worker_web,
            VaultVariant::App => &self.vault_worker_app,
        }
    }
}

struct Edge {
    settings: EdgeSettings,
    snapshot: RwLock<Arc<web::Snapshot>>,
    upstream: proxy::Upstream,
    policies: Policies,
}

impl Edge {
    fn snapshot(&self) -> Arc<web::Snapshot> {
        self.snapshot.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }
}

fn served(file: Option<&web::File>, extra: &[(HeaderName, &HeaderValue)]) -> Response {
    let Some(file) = file else { return StatusCode::NOT_FOUND.into_response() };
    let mut response = Response::new(Body::from(file.bytes.clone()));
    response.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(file.content_type));
    for (name, value) in extra {
        response.headers_mut().insert(name.clone(), (*value).clone());
    }
    response
}

fn static_response(edge: &Edge, decision: &Decision<'_>, method: &Method) -> Response {
    if !matches!(*method, Method::GET | Method::HEAD) {
        let mut refused = StatusCode::METHOD_NOT_ALLOWED.into_response();
        refused.headers_mut().insert(ALLOW, HeaderValue::from_static("GET, HEAD"));
        return refused;
    }
    let snapshot = edge.snapshot();
    let relative = decision.path.trim_start_matches('/');
    let cluster = HeaderValue::from_static("?1");
    match decision.target {
        Target::AppPage => served(snapshot.page(relative), &[(CONTENT_SECURITY_POLICY, &edge.policies.app)]),
        Target::VaultConfig => served(snapshot.vault_config(), &[]),
        Target::VaultAsset(variant) => served(snapshot.file(relative), &[(CONTENT_SECURITY_POLICY, edge.policies.worker(variant))]),
        Target::VaultDocument(variant) => served(snapshot.file("vault.html"), &[(CONTENT_SECURITY_POLICY, edge.policies.document(variant)), (ORIGIN_AGENT_CLUSTER, &cluster)]),
        Target::NotFound | Target::Account => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn answer(edge: &Edge, request: Request<Body>) -> Response {
    let host = request.headers().get(HOST).and_then(|value| value.to_str().ok()).or_else(|| request.uri().host());
    let Some(site) = host.and_then(|host| edge.settings.site(host)) else { return StatusCode::NOT_FOUND.into_response() };
    let user_agent = request.headers().get(USER_AGENT).and_then(|value| value.to_str().ok());
    let path = request.uri().path().to_owned();
    let decision = decide(site, &path, user_agent);
    let mut response = match decision.target {
        Target::NotFound => StatusCode::NOT_FOUND.into_response(),
        Target::Account => edge.upstream.forward(proxy::rewrite(request, &edge.settings.client_ip_header)).await,
        _ => static_response(edge, &decision, request.method()),
    };
    if decision.desktop_scope {
        response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("private"));
        response.headers_mut().insert(VARY, HeaderValue::from_static("User-Agent"));
    }
    response
}

async fn handle(State(edge): State<Arc<Edge>>, request: Request<Body>) -> Response {
    let mut response = answer(&edge, request).await;
    let headers = response.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.remove(SERVER);
    response
}

pub async fn serve(settings: EdgeSettings, listener: TcpListener, account: SocketAddr, shutdown: impl Future<Output = ()> + Send + 'static) -> Result<(), String> {
    let bind = listener.local_addr().map_err(|error| error.to_string())?;
    if !bind.ip().is_loopback() {
        return Err(format!("edge 공개 리스너는 루프백에만 묶는다: {bind}"));
    }
    let (web_dir, vault_config_dir) = (settings.web_dir.clone(), settings.vault_config_dir.clone());
    let snapshot = tokio::task::spawn_blocking(move || web::Snapshot::load(&web_dir, &vault_config_dir)).await.map_err(|error| error.to_string())??;
    tracing::info!(%bind, %account, files = snapshot.file_count(), "edge 시작");
    let edge = Arc::new(Edge { policies: Policies::from_settings(&settings)?, settings, snapshot: RwLock::new(Arc::new(snapshot)), upstream: proxy::Upstream::new(account) });
    let router = Router::new().fallback(handle).with_state(edge);
    axum::serve(listener, router).with_graceful_shutdown(shutdown).await.map_err(|error| error.to_string())
}

pub async fn run(context: EdgeContext) -> Result<(), String> {
    let settings = EdgeSettings::from_values(&context.values)?;
    serve(settings, context.listener, context.account_bind, context.shutdown.requested()).await
}
