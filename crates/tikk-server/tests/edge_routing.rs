use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::http::{HeaderMap, Method, Uri};
use axum::response::IntoResponse;
use tikk_server::edge::headers::{self, VaultVariant};
use tikk_server::edge::{EdgeSettings, Site, Target, decide, serve};
use tokio::net::TcpListener;

const APP: &str = "tikk.example";
const VAULT: &str = "vault.tikk.example";
const FEED: &str = "rt.tikk.example";
const DESKTOP_AGENT: &str = "Mozilla/5.0 TikkDesktop/1.2.3-beta";

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }
}

fn raw_request(addr: SocketAddr, method: &str, host: &str, path: &str, extra: &[(&str, &str)], body: &str) -> Reply {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut text = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (name, value) in extra {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    write!(stream, "{text}\r\n{body}").unwrap();
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).unwrap();
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let mut lines = head.lines();
    let status = lines.next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
    let headers = lines.filter_map(|line| line.split_once(':')).map(|(name, value)| (name.trim().to_owned(), value.trim().to_owned())).collect();
    Reply { status, headers, body: body.to_owned() }
}

struct Seen(Arc<Mutex<Vec<String>>>);

async fn fake_account(seen: Arc<Mutex<Vec<String>>>) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = Router::new().fallback(move |method: Method, uri: Uri, headers: HeaderMap, body: Bytes| {
        let seen = seen.clone();
        async move {
            let value = |name: &str| headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("-").to_owned();
            let line = format!("{method} {uri} ip={} cf={} xff={} host={} body={}", value("x-tikk-client-ip"), value("cf-connecting-ip"), value("x-forwarded-for"), value("host"), body.len());
            seen.lock().unwrap().push(line.clone());
            ([("server", "upstream"), ("x-content-type-options", "sniff-me")], line).into_response()
        }
    });
    tokio::spawn(async move { axum::serve(listener, router).await });
    addr
}

struct Fixture {
    addr: SocketAddr,
    seen: Seen,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    _web: tempfile::TempDir,
    _vault: tempfile::TempDir,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.take().map(|stop| stop.send(()));
    }
}

fn write(root: &std::path::Path, relative: &str, content: &[u8]) {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn values(web: &std::path::Path, vault: &std::path::Path) -> HashMap<String, String> {
    [
        ("TIKK_SERVER_EDGE_APP_HOST", APP.to_owned()),
        ("TIKK_SERVER_EDGE_VAULT_HOST", VAULT.to_owned()),
        ("TIKK_SERVER_EDGE_FEED_HOST", FEED.to_owned()),
        ("TIKK_SERVER_EDGE_WEB_DIR", web.display().to_string()),
        ("TIKK_SERVER_EDGE_VAULT_CONFIG_DIR", vault.display().to_string()),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect()
}

async fn fixture() -> Fixture {
    let (web, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(web.path(), "index.html", b"<html>index</html>");
    write(web.path(), "favicon.ico", b"ico");
    write(web.path(), "assets/app-1.js", b"console.log(1)");
    write(web.path(), "assets/engine_bg.wasm", b"\0asm");
    write(web.path(), "vault.html", b"<html>vault</html>");
    write(web.path(), "vault-csp.caddy", b"import vault-csp-direct\n");
    write(web.path(), "vault-app-direct", b"on\n");
    write(vault.path(), "vault-config.json", br#"{"v":1}"#);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let account = fake_account(seen.clone()).await;
    let settings = EdgeSettings::from_values(&values(web.path(), vault.path())).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::oneshot::channel();
    tokio::spawn(async move { serve(settings, listener, account, async move { let _ = stopped.await; }).await });
    Fixture { addr, seen: Seen(seen), stop: Some(stop), _web: web, _vault: vault }
}

async fn ask(fixture: &Fixture, method: &'static str, host: &'static str, path: &'static str, extra: &'static [(&'static str, &'static str)], body: &'static str) -> Reply {
    let addr = fixture.addr;
    tokio::task::spawn_blocking(move || raw_request(addr, method, host, path, extra, body)).await.unwrap()
}

async fn get(fixture: &Fixture, host: &'static str, path: &'static str) -> Reply {
    ask(fixture, "GET", host, path, &[], "").await
}

fn app_policy() -> String {
    headers::app_policy(&format!("wss://{FEED}"), &format!("https://{VAULT}"))
}

#[test]
fn the_guard_table_closes_every_path_the_old_front_door_closed() {
    use Target::*;
    use VaultVariant::{App, Web};
    let table = [
        (Site::App, "/", AppPage),
        (Site::App, "/layout/0193abc", AppPage),
        (Site::App, "/assets/app-1.js", AppPage),
        (Site::App, "/v1/session", Account),
        (Site::App, "/v1", Account),
        (Site::App, "/api/symbols/005930", Account),
        (Site::App, "/api", Account),
        (Site::App, "/apis", AppPage),
        (Site::App, "/internal", NotFound),
        (Site::App, "/internal/", NotFound),
        (Site::App, "/internal/v1/health", NotFound),
        (Site::App, "/vault.html", NotFound),
        (Site::App, "/vault-csp.caddy", NotFound),
        (Site::App, "/vault-app-direct", NotFound),
        (Site::App, "/api/../internal/v1/health", NotFound),
        (Site::App, "/api/%2e%2e/internal/v1/health", NotFound),
        (Site::App, "/api/%2E%2E/internal", NotFound),
        (Site::App, "/v1/a%2fb", NotFound),
        (Site::App, "/v1/a\\b", NotFound),
        (Site::App, "/./index.html", NotFound),
        (Site::Vault, "/vault.html", VaultDocument(Web)),
        (Site::Vault, "/vault-config.json", VaultConfig),
        (Site::Vault, "/assets/worker.js", VaultAsset(Web)),
        (Site::Vault, "/assets", NotFound),
        (Site::Vault, "/", NotFound),
        (Site::Vault, "/index.html", NotFound),
        (Site::Vault, "/v1/session", NotFound),
        (Site::Vault, "/api/symbols", NotFound),
        (Site::Vault, "/internal/v1/health", NotFound),
        (Site::Vault, "/vault-csp.caddy", NotFound),
        (Site::Vault, "/app", NotFound),
        (Site::Vault, "/app/", NotFound),
    ];
    for (site, path, expected) in table {
        assert_eq!(decide(site, path, Some("Mozilla/5.0")).target, expected, "{site:?} {path}");
    }
    let desktop = [
        ("/app/vault.html", VaultDocument(App)),
        ("/app/vault-config.json", VaultConfig),
        ("/app/assets/worker.js", VaultAsset(App)),
        ("/app/index.html", NotFound),
        ("/app/v1/session", NotFound),
        ("/app/app/vault.html", NotFound),
        ("/app/../vault.html", NotFound),
    ];
    for (path, expected) in desktop {
        assert_eq!(decide(Site::Vault, path, Some(DESKTOP_AGENT)).target, expected, "{path}");
        assert_eq!(decide(Site::Vault, path, Some("Mozilla/5.0")).target, NotFound, "{path} without the desktop agent");
    }
}

#[test]
fn only_a_whole_desktop_agent_token_opens_the_desktop_scope() {
    for agent in ["TikkDesktop/1", "a TikkDesktop/1.0_x-y b", "TikkDesktop/1\t"] {
        assert_eq!(decide(Site::Vault, "/app/vault.html", Some(agent)).target, Target::VaultDocument(VaultVariant::App), "{agent}");
    }
    for agent in ["TikkDesktop/", "XTikkDesktop/1", "TikkDesktopX/1", "TikkDesktop/1;x", "tikkdesktop/1", ""] {
        assert_eq!(decide(Site::Vault, "/app/vault.html", Some(agent)).target, Target::NotFound, "{agent}");
    }
    assert_eq!(decide(Site::Vault, "/app/vault.html", None).target, Target::NotFound);
    assert!(decide(Site::Vault, "/app/vault.html", None).desktop_scope);
}

#[test]
fn hosts_come_only_from_the_closed_list() {
    let settings = EdgeSettings::from_values(&values(std::path::Path::new("/w"), std::path::Path::new("/v"))).unwrap();
    for (host, site) in [(APP, Some(Site::App)), ("TIKK.example", Some(Site::App)), ("tikk.example:443", Some(Site::App)), ("tikk.example.", Some(Site::App)), ("127.0.0.1:8081", Some(Site::App)), (VAULT, Some(Site::Vault)), (FEED, None), ("evil.example", None), ("tikk.example.evil.example", None), ("", None), ("tikk.example:", None), ("[::1]:80", None)] {
        assert_eq!(settings.site(host), site, "{host}");
    }
}

#[test]
fn settings_refuse_what_the_closed_list_cannot_hold() {
    let base = values(std::path::Path::new("/w"), std::path::Path::new("/v"));
    let changed = |name: &str, value: Option<&str>| {
        let mut values = base.clone();
        match value {
            Some(value) => values.insert(name.to_owned(), value.to_owned()),
            None => values.remove(name),
        };
        EdgeSettings::from_values(&values)
    };
    assert!(changed("TIKK_SERVER_EDGE_APP_HOST", None).unwrap_err().contains("TIKK_SERVER_EDGE_APP_HOST"));
    assert!(changed("TIKK_SERVER_EDGE_WEB_DIR", Some("web")).unwrap_err().contains("절대 경로"));
    assert!(changed("TIKK_SERVER_EDGE_VAULT_HOST", Some(APP)).unwrap_err().contains("같은 호스트"));
    assert!(changed("TIKK_SERVER_EDGE_APP_HOST", Some("tikk.example:443")).is_err());
    assert!(changed("TIKK_SERVER_EDGE_APP_ALIASES", Some(VAULT)).is_err());
    assert!(changed("TIKK_SERVER_EDGE_CLIENT_IP_HEADER", Some("bad header")).is_err());
    assert!(changed("TIKK_SERVER_EDGE_SURPRISE", Some("1")).unwrap_err().contains("모르는"));
    assert!(changed("TIKK_SERVER_EDGE_BIND", Some("127.0.0.1:8780")).is_ok());
}

#[tokio::test]
async fn the_app_host_serves_the_web_folder_from_memory_with_one_policy() {
    let fixture = fixture().await;
    let page = get(&fixture, APP, "/").await;
    assert_eq!((page.status, page.body.as_str()), (200, "<html>index</html>"));
    assert_eq!(page.header("content-security-policy"), Some(app_policy().as_str()));
    assert_eq!(page.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(page.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(page.header("referrer-policy"), Some("no-referrer"));
    assert!(page.header("server").is_none());
    assert_eq!(get(&fixture, APP, "/layout/0193abc").await.body, "<html>index</html>");
    let script = get(&fixture, APP, "/assets/app-1.js").await;
    assert_eq!((script.status, script.header("content-type")), (200, Some("text/javascript; charset=utf-8")));
    assert_eq!(get(&fixture, APP, "/assets/engine_bg.wasm").await.header("content-type"), Some("application/wasm"));
    assert_eq!(get(&fixture, APP, "/favicon.ico").await.status, 200);
    assert_eq!(get(&fixture, APP, "/assets/missing.js").await.status, 404);
    assert_eq!(get(&fixture, APP, "/robots.txt").await.status, 404);
    assert_eq!(get(&fixture, "tikk.example:443", "/").await.status, 200);
    assert_eq!(get(&fixture, "127.0.0.1:8081", "/").await.status, 200);
    let refused = ask(&fixture, "POST", APP, "/", &[], "x").await;
    assert_eq!((refused.status, refused.header("allow")), (405, Some("GET, HEAD")));
    assert_eq!(ask(&fixture, "HEAD", APP, "/", &[], "").await.body, "");
}

#[tokio::test]
async fn the_app_host_never_hands_out_internal_or_vault_paths() {
    let fixture = fixture().await;
    for path in ["/internal", "/internal/", "/internal/v1/health", "/vault.html", "/vault-csp.caddy", "/vault-app-direct", "/api/../internal/v1/health", "/api/%2e%2e/internal/v1/health", "/v1/..%2finternal/v1/health"] {
        let reply = get(&fixture, APP, path).await;
        assert_eq!(reply.status, 404, "{path}");
        assert_eq!(reply.header("x-content-type-options"), Some("nosniff"), "{path}");
    }
    assert_eq!(fixture.seen.0.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn account_paths_are_forwarded_with_the_client_ip_taken_from_the_trusted_header() {
    let fixture = fixture().await;
    let reply = ask(&fixture, "POST", APP, "/v1/session?x=1", &[("X-Tikk-Client-Ip", "198.51.100.7"), ("CF-Connecting-IP", "9.9.9.9"), ("X-Forwarded-For", "8.8.8.8"), ("Connection", "keep-alive, X-Hop"), ("X-Hop", "1")], "hello").await;
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body, format!("POST /v1/session?x=1 ip=198.51.100.7 cf=198.51.100.7 xff=- host={APP} body=5"));
    assert_eq!(reply.header("x-content-type-options"), Some("nosniff"));
    assert!(reply.header("server").is_none());
    let chained = get_with(&fixture, "/api/a", &[("X-Tikk-Client-Ip", "10.0.0.1, 2001:db8::5")]).await;
    assert!(chained.body.contains("ip=2001:db8::5 cf=2001:db8::5"), "{}", chained.body);
    let spoof = get_with(&fixture, "/api/a", &[("CF-Connecting-IP", "9.9.9.9"), ("X-Tikk-Client-Ip", "not an address")]).await;
    assert!(spoof.body.contains("ip=- cf=- xff=-"), "{}", spoof.body);
    let bare = get(&fixture, APP, "/api/b").await;
    assert!(bare.body.contains("ip=- cf=-"), "{}", bare.body);
}

async fn get_with(fixture: &Fixture, path: &'static str, extra: &'static [(&'static str, &'static str)]) -> Reply {
    ask(fixture, "GET", APP, path, extra, "").await
}

#[tokio::test]
async fn many_requests_reuse_the_upstream_without_mixing_answers() {
    let fixture = fixture().await;
    for index in 0..20 {
        let path: &'static str = Box::leak(format!("/api/n/{index}").into_boxed_str());
        let reply = get(&fixture, APP, path).await;
        assert!(reply.body.starts_with(&format!("GET {path} ")), "{}", reply.body);
    }
    assert_eq!(fixture.seen.0.lock().unwrap().len(), 20);
}

#[tokio::test]
async fn the_vault_host_serves_only_its_document_assets_and_config() {
    let fixture = fixture().await;
    let origin = format!("https://{APP}");
    let document = get(&fixture, VAULT, "/vault.html").await;
    assert_eq!((document.status, document.body.as_str()), (200, "<html>vault</html>"));
    assert_eq!(document.header("content-security-policy"), Some(headers::vault_document_policy(&origin, VaultVariant::Web).as_str()));
    assert_eq!(document.header("origin-agent-cluster"), Some("?1"));
    let asset = get(&fixture, VAULT, "/assets/app-1.js").await;
    assert_eq!(asset.header("content-security-policy"), Some(headers::vault_worker_policy(&origin, VaultVariant::Web).as_str()));
    assert!(asset.header("origin-agent-cluster").is_none());
    let config = get(&fixture, VAULT, "/vault-config.json").await;
    assert_eq!((config.status, config.body.as_str()), (200, r#"{"v":1}"#));
    for path in ["/", "/index.html", "/favicon.ico", "/v1/session", "/api/a", "/internal/v1/health", "/vault-csp.caddy", "/vault-app-direct", "/assets/missing.js", "/app", "/app/"] {
        assert_eq!(get(&fixture, VAULT, path).await.status, 404, "{path}");
    }
    assert_eq!(fixture.seen.0.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn the_desktop_scope_answers_only_the_desktop_agent_and_is_never_shared_by_a_cache() {
    let fixture = fixture().await;
    let origin = format!("https://{APP}");
    let agent: &'static [(&'static str, &'static str)] = &[("User-Agent", DESKTOP_AGENT)];
    let document = ask(&fixture, "GET", VAULT, "/app/vault.html", agent, "").await;
    assert_eq!(document.status, 200);
    assert_eq!(document.header("content-security-policy"), Some(headers::vault_document_policy(&origin, VaultVariant::App).as_str()));
    assert_eq!((document.header("cache-control"), document.header("vary")), (Some("private"), Some("User-Agent")));
    assert_eq!(document.header("origin-agent-cluster"), Some("?1"));
    let asset = ask(&fixture, "GET", VAULT, "/app/assets/app-1.js", agent, "").await;
    assert_eq!(asset.header("content-security-policy"), Some(headers::vault_worker_policy(&origin, VaultVariant::App).as_str()));
    assert_eq!(ask(&fixture, "GET", VAULT, "/app/vault-config.json", agent, "").await.body, r#"{"v":1}"#);
    assert_eq!(ask(&fixture, "GET", VAULT, "/app/index.html", agent, "").await.status, 404);
    let browser = get(&fixture, VAULT, "/app/vault.html").await;
    assert_eq!(browser.status, 404);
    assert_eq!((browser.header("cache-control"), browser.header("vary")), (Some("private"), Some("User-Agent")));
}

#[tokio::test]
async fn unknown_and_feed_hosts_are_closed() {
    let fixture = fixture().await;
    for host in [FEED, "evil.example", "tikk.example.evil.example"] {
        assert_eq!(get(&fixture, host, "/").await.status, 404, "{host}");
        assert_eq!(get(&fixture, host, "/v1/feed").await.status, 404, "{host}");
    }
    assert_eq!(fixture.seen.0.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn a_dead_account_router_answers_bad_gateway() {
    let (web, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(web.path(), "index.html", b"x");
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let settings = EdgeSettings::from_values(&values(web.path(), vault.path())).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { serve(settings, listener, closed, std::future::pending()).await });
    let reply = tokio::task::spawn_blocking(move || raw_request(addr, "GET", APP, "/api/a", &[], "")).await.unwrap();
    assert_eq!(reply.status, 502);
}

#[tokio::test]
async fn the_public_listener_refuses_a_non_loopback_bind() {
    let (web, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(web.path(), "index.html", b"x");
    let settings = EdgeSettings::from_values(&values(web.path(), vault.path())).unwrap();
    let listener = TcpListener::bind("0.0.0.0:0").await.unwrap();
    let error = serve(settings, listener, "127.0.0.1:1".parse().unwrap(), std::future::pending()).await.unwrap_err();
    assert!(error.contains("루프백"), "{error}");
}

#[tokio::test]
async fn a_web_folder_without_index_html_stops_the_start() {
    let (web, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let settings = EdgeSettings::from_values(&values(web.path(), vault.path())).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let error = serve(settings, listener, "127.0.0.1:1".parse().unwrap(), std::future::pending()).await.unwrap_err();
    assert!(error.contains("index.html"), "{error}");
}
