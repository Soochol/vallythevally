use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::utils::config::WindowConfig;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

pub const MAIN_WINDOW: &str = "main";
pub const DEFAULT_APP_URL: &str = "https://tikk.trading/";
pub const APP_URL_OVERRIDE: &str = "TIKK_DESKTOP_APP_URL";
pub const VAULT_URL_OVERRIDE: &str = "TIKK_DESKTOP_VAULT_URL";
pub const USER_AGENT_PRODUCT: &str = "TikkDesktop";
pub const WEBVIEW_LNA_BROWSER_ARGS: &str = "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksForWorkers";
pub const CONNECTION_FAILED_MESSAGE: &str = "서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.";

static NEXT_CHILD_WINDOW: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NavigationAction {
    Allow,
    OpenExternal,
    Deny,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NavigationPolicy {
    app_url: Url,
    vault_origin: Option<String>,
}

impl NavigationPolicy {
    pub fn resolve() -> Self {
        let app_override = std::env::var(APP_URL_OVERRIDE).ok();
        let vault_override = std::env::var(VAULT_URL_OVERRIDE).ok();
        Self::from_overrides(app_override.as_deref(), vault_override.as_deref(), cfg!(debug_assertions))
    }

    pub fn from_overrides(app_override: Option<&str>, vault_override: Option<&str>, allow_override: bool) -> Self {
        let app_url = resolve_app_url_from(app_override, allow_override).unwrap_or_else(|error| {
            eprintln!("[shell] {error}");
            Url::parse(DEFAULT_APP_URL).expect("기본 앱 주소가 올바릅니다")
        });
        let vault_origin = resolve_vault_origin_from(&app_url, vault_override, allow_override);
        Self { app_url, vault_origin }
    }

    pub fn app_url(&self) -> &Url {
        &self.app_url
    }

    pub fn vault_origin(&self) -> Option<&str> {
        self.vault_origin.as_deref()
    }

    pub fn decide_navigation(&self, target: &Url, allow_vault_subframe: bool) -> NavigationAction {
        if is_local_shell_url(target) || target.as_str() == "about:blank" || same_origin(&self.app_url, target) {
            return NavigationAction::Allow;
        }
        if allow_vault_subframe && self.vault_origin.as_deref() == Some(target.origin().ascii_serialization().as_str()) {
            return NavigationAction::Allow;
        }
        if is_web_scheme(target) {
            return NavigationAction::OpenExternal;
        }
        NavigationAction::Deny
    }

    pub fn decide_new_window(&self, target: &Url) -> NavigationAction {
        if same_origin(&self.app_url, target) {
            return NavigationAction::Allow;
        }
        if is_web_scheme(target) {
            return NavigationAction::OpenExternal;
        }
        NavigationAction::Deny
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ConnectionStatus {
    Connecting,
    Connected,
    Failed { message: String },
}

#[derive(Clone)]
pub struct ConnectionCell(Arc<Mutex<ConnectionStatus>>);

impl Default for ConnectionCell {
    fn default() -> Self {
        Self::connecting()
    }
}

impl ConnectionCell {
    pub fn connecting() -> Self {
        Self(Arc::new(Mutex::new(ConnectionStatus::Connecting)))
    }

    pub fn get(&self) -> ConnectionStatus {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    pub fn mark_connecting(&self) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = ConnectionStatus::Connecting;
    }

    pub fn mark_connected(&self) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = ConnectionStatus::Connected;
    }

    pub fn mark_failed(&self) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = ConnectionStatus::Failed { message: CONNECTION_FAILED_MESSAGE.to_string() };
    }
}

pub fn user_agent_token(version: &str) -> String {
    format!("{USER_AGENT_PRODUCT}/{version}")
}

pub fn append_user_agent(base: Option<&str>, version: &str) -> String {
    let token = user_agent_token(version);
    match base.map(str::trim).filter(|value| !value.is_empty()) {
        Some(current) if current.split_whitespace().any(|part| part == token) => current.to_string(),
        Some(current) => format!("{current} {token}"),
        None => token,
    }
}

pub fn is_local_shell_url(url: &Url) -> bool {
    url.scheme() == "tauri" || (is_web_scheme(url) && url.host_str() == Some("tauri.localhost"))
}

pub fn should_show_connection_error(failing_uri: Option<&str>, is_cancelled: bool, policy: &NavigationPolicy) -> bool {
    if is_cancelled {
        return false;
    }
    let Some(raw) = failing_uri else {
        return false;
    };
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    !is_local_shell_url(&url) && same_origin(&policy.app_url, &url)
}

pub fn resolve_app_url_from(override_value: Option<&str>, allow_override: bool) -> Result<Url, String> {
    if allow_override && let Some(raw) = override_value.map(str::trim).filter(|value| !value.is_empty()) {
        let parsed = Url::parse(raw).map_err(|error| format!("{APP_URL_OVERRIDE} 주소가 올바르지 않습니다: {error}"))?;
        if !is_web_scheme(&parsed) || parsed.host_str().is_none() {
            return Err(format!("{APP_URL_OVERRIDE}는 http 또는 https 주소여야 합니다: {raw}"));
        }
        return Ok(parsed);
    }
    Url::parse(DEFAULT_APP_URL).map_err(|error| error.to_string())
}

fn resolve_vault_origin_from(app_url: &Url, override_value: Option<&str>, allow_override: bool) -> Option<String> {
    if allow_override
        && let Some(raw) = override_value.map(str::trim).filter(|value| !value.is_empty())
        && let Ok(parsed) = Url::parse(raw)
        && is_web_scheme(&parsed)
        && parsed.host_str().is_some()
    {
        return Some(parsed.origin().ascii_serialization());
    }
    let host = app_url.host_str()?;
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() {
        return None;
    }
    let mut vault = app_url.clone();
    let _ = vault.set_host(Some(&format!("vault.{host}")));
    Some(vault.origin().ascii_serialization())
}

fn is_web_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn same_origin(left: &Url, right: &Url) -> bool {
    left.origin() == right.origin()
}

pub fn open_main_window(app: &AppHandle, policy: NavigationPolicy) -> Result<(), String> {
    register_debug_remote_capability(app, &policy)?;
    let config = main_window_config(app)?;
    let version = app.package_info().version.to_string();
    let connection = app.state::<ConnectionCell>().inner().clone();
    let builder = WebviewWindowBuilder::from_config(app, &config).map_err(|error| error.to_string())?;
    let window = attach_window_guards(builder, app, &policy, &version, Some(connection.clone())).build().map_err(|error| error.to_string())?;
    let start_page = window.url().ok();
    configure_main_webview(&window, policy, connection, start_page, version)
}

pub fn focus_window(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(debug_assertions)]
fn register_debug_remote_capability(app: &AppHandle, policy: &NavigationPolicy) -> Result<(), String> {
    let default = Url::parse(DEFAULT_APP_URL).expect("기본 앱 주소가 올바릅니다");
    if same_origin(&default, policy.app_url()) {
        return Ok(());
    }
    let pattern = format!("{}/*", policy.app_url().origin().ascii_serialization());
    let capability = serde_json::json!({
        "identifier": "remote-debug",
        "windows": [MAIN_WINDOW, "window-*"],
        "local": false,
        "remote": { "urls": [pattern] },
        "permissions": ["allow-begin-login", "allow-shell-info"]
    })
    .to_string();
    app.add_capability(capability).map_err(|error| error.to_string())
}

#[cfg(not(debug_assertions))]
fn register_debug_remote_capability(_app: &AppHandle, _policy: &NavigationPolicy) -> Result<(), String> {
    Ok(())
}

fn main_window_config(app: &AppHandle) -> Result<WindowConfig, String> {
    app.config().app.windows.iter().find(|window| window.label == MAIN_WINDOW).cloned().ok_or_else(|| format!("{MAIN_WINDOW} 창 설정이 없습니다"))
}

fn attach_window_guards<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    app: &AppHandle,
    policy: &NavigationPolicy,
    version: &str,
    connection: Option<ConnectionCell>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let nav_app = app.clone();
    let nav_policy = policy.clone();
    let new_app = app.clone();
    let new_policy = policy.clone();
    let new_version = version.to_string();
    let builder = builder
        .additional_browser_args(WEBVIEW_LNA_BROWSER_ARGS)
        .on_navigation(move |url| handle_navigation(&nav_app, &nav_policy, url))
        .on_new_window(move |url, features| handle_new_window(&new_app, &new_policy, &new_version, url, features));
    if let Some(connection) = connection {
        let load_policy = policy.clone();
        builder.on_page_load(move |_window, payload| {
            if payload.event() == PageLoadEvent::Finished && same_origin(load_policy.app_url(), payload.url()) {
                connection.mark_connected();
            }
        })
    } else {
        builder
    }
}

fn handle_navigation(app: &AppHandle, policy: &NavigationPolicy, url: &Url) -> bool {
    match policy.decide_navigation(url, cfg!(target_os = "linux")) {
        NavigationAction::Allow => true,
        NavigationAction::OpenExternal => {
            open_in_browser(app, url);
            false
        }
        NavigationAction::Deny => false,
    }
}

fn handle_new_window(app: &AppHandle, policy: &NavigationPolicy, version: &str, url: Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    match policy.decide_new_window(&url) {
        NavigationAction::Allow => create_child_window(app, policy, version, features),
        NavigationAction::OpenExternal => {
            open_in_browser(app, &url);
            NewWindowResponse::Deny
        }
        NavigationAction::Deny => NewWindowResponse::Deny,
    }
}

fn create_child_window(app: &AppHandle, policy: &NavigationPolicy, version: &str, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    let label = format!("window-{}", NEXT_CHILD_WINDOW.fetch_add(1, Ordering::Relaxed));
    let blank = Url::parse("about:blank").expect("about:blank 주소가 올바릅니다");
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank)).window_features(features);
    match attach_window_guards(builder, app, policy, version, None).build() {
        Ok(window) => {
            let _ = configure_child_webview(&window, version.to_string());
            NewWindowResponse::Create { window }
        }
        Err(error) => {
            eprintln!("[shell] 새 창을 열 수 없습니다: {error}");
            NewWindowResponse::Deny
        }
    }
}

fn open_in_browser(app: &AppHandle, url: &Url) {
    if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("[shell] 기본 브라우저를 열 수 없습니다({url}): {error}");
    }
}

fn configure_main_webview(
    window: &WebviewWindow,
    policy: NavigationPolicy,
    connection: ConnectionCell,
    start_page: Option<Url>,
    version: String,
) -> Result<(), String> {
    let target = policy.app_url().clone();
    let window_for_hook = window.clone();
    window
        .with_webview(move |platform| {
            apply_platform_user_agent(&platform, &version);
            attach_load_failed_handler(&platform, window_for_hook, policy, connection, start_page);
            navigate_platform_webview(&platform, &target);
        })
        .map_err(|error| error.to_string())
}

fn configure_child_webview(window: &WebviewWindow, version: String) -> Result<(), String> {
    let window_for_close = window.clone();
    window
        .with_webview(move |platform| {
            apply_platform_user_agent(&platform, &version);
            attach_close_handler(&platform, window_for_close);
        })
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "linux")]
fn attach_close_handler(platform: &tauri::webview::PlatformWebview, window: WebviewWindow) {
    use webkit2gtk::glib::object::ObjectExt;
    platform.inner().connect_local("destroy", false, move |_| {
        let _ = window.destroy();
        None
    });
}

#[cfg(not(target_os = "linux"))]
fn attach_close_handler(_platform: &tauri::webview::PlatformWebview, _window: WebviewWindow) {}

#[cfg(target_os = "linux")]
fn apply_platform_user_agent(platform: &tauri::webview::PlatformWebview, version: &str) {
    use webkit2gtk::{SettingsExt, WebViewExt};
    let webview = platform.inner();
    if let Some(settings) = webview.settings() {
        let current = settings.user_agent();
        let updated = append_user_agent(current.as_deref(), version);
        settings.set_user_agent(Some(&updated));
    }
}

#[cfg(target_os = "linux")]
fn navigate_platform_webview(platform: &tauri::webview::PlatformWebview, url: &Url) {
    use webkit2gtk::WebViewExt;
    platform.inner().load_uri(url.as_str());
}

#[cfg(target_os = "linux")]
fn attach_load_failed_handler(
    platform: &tauri::webview::PlatformWebview,
    window: WebviewWindow,
    policy: NavigationPolicy,
    connection: ConnectionCell,
    start_page: Option<Url>,
) {
    use webkit2gtk::{NetworkError, PolicyError, WebViewExt};
    let webview = platform.inner();
    webview.connect_load_failed(move |_webview, _event, failing_uri, error| {
        let cancelled = error.matches(NetworkError::Cancelled) || error.matches(PolicyError::FrameLoadInterruptedByPolicyChange);
        if should_show_connection_error(Some(failing_uri), cancelled, &policy) {
            connection.mark_failed();
            if let Some(url) = &start_page {
                let _ = window.navigate(url.clone());
            }
            return true;
        }
        false
    });
}

#[cfg(target_os = "windows")]
fn apply_platform_user_agent(platform: &tauri::webview::PlatformWebview, version: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings2;
    use webview2_com::take_pwstr;
    use windows_core::{HSTRING, Interface, PWSTR};

    let controller = platform.controller();
    unsafe {
        if let Ok(webview) = controller.CoreWebView2()
            && let Ok(settings) = webview.Settings()
            && let Ok(settings2) = settings.cast::<ICoreWebView2Settings2>()
        {
            let mut raw = PWSTR::null();
            let current = settings2.UserAgent(&mut raw).ok().map(|()| take_pwstr(raw));
            let updated = append_user_agent(current.as_deref(), version);
            let _ = settings2.SetUserAgent(&HSTRING::from(updated));
        }
    }
}

#[cfg(target_os = "windows")]
fn navigate_platform_webview(platform: &tauri::webview::PlatformWebview, url: &Url) {
    use windows_core::HSTRING;
    let controller = platform.controller();
    unsafe {
        if let Ok(webview) = controller.CoreWebView2() {
            let _ = webview.Navigate(&HSTRING::from(url.as_str()));
        }
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Default)]
struct PendingNavigations {
    entries: VecDeque<(u64, String)>,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl PendingNavigations {
    const MAX_ENTRIES: usize = 64;

    fn record(&mut self, id: u64, uri: String) {
        self.entries.retain(|(existing, _)| *existing != id);
        if self.entries.len() >= Self::MAX_ENTRIES {
            self.entries.pop_front();
        }
        self.entries.push_back((id, uri));
    }

    fn take_or_fallback(&mut self, id: u64, fallback: Option<String>) -> Option<String> {
        if let Some(position) = self.entries.iter().position(|(existing, _)| *existing == id) {
            self.entries.remove(position).map(|(_, uri)| uri)
        } else {
            fallback
        }
    }

    fn remove(&mut self, id: u64) {
        self.entries.retain(|(existing, _)| *existing != id);
    }
}

#[cfg(target_os = "windows")]
fn attach_load_failed_handler(
    platform: &tauri::webview::PlatformWebview,
    window: WebviewWindow,
    policy: NavigationPolicy,
    connection: ConnectionCell,
    start_page: Option<Url>,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED};
    use webview2_com::{NavigationCompletedEventHandler, NavigationStartingEventHandler, take_pwstr};
    use windows_core::{BOOL, PWSTR};

    let controller = platform.controller();
    unsafe {
        let Ok(webview) = controller.CoreWebView2() else {
            return;
        };
        let pending = Arc::new(Mutex::new(PendingNavigations::default()));
        let starting_pending = Arc::clone(&pending);
        let mut starting_token = 0i64;
        let starting_handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut nav_id = 0u64;
            let mut raw = PWSTR::null();
            if args.NavigationId(&mut nav_id).is_ok() && args.Uri(&mut raw).is_ok() {
                let uri = take_pwstr(raw);
                starting_pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).record(nav_id, uri);
            }
            Ok(())
        }));
        let _ = webview.add_NavigationStarting(&starting_handler, &mut starting_token);

        let mut token = 0i64;
        let handler = NavigationCompletedEventHandler::create(Box::new(move |webview, args| {
            let (Some(webview), Some(args)) = (webview, args) else {
                return Ok(());
            };
            let mut nav_id = 0u64;
            let has_nav_id = args.NavigationId(&mut nav_id).is_ok();
            let mut is_success = BOOL::from(true);
            if args.IsSuccess(&mut is_success).is_err() || is_success.as_bool() {
                if has_nav_id {
                    pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(nav_id);
                }
                return Ok(());
            }
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            let cancelled = args.WebErrorStatus(&mut status).is_ok() && status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
            let mut raw = PWSTR::null();
            let source = webview.Source(&mut raw).ok().map(|()| take_pwstr(raw));
            let failing_uri = if has_nav_id {
                pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take_or_fallback(nav_id, source)
            } else {
                source
            };
            if should_show_connection_error(failing_uri.as_deref(), cancelled, &policy) {
                connection.mark_failed();
                if let Some(url) = &start_page {
                    let _ = window.navigate(url.clone());
                }
            }
            Ok(())
        }));
        let _ = webview.add_NavigationCompleted(&handler, &mut token);
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn apply_platform_user_agent(_platform: &tauri::webview::PlatformWebview, _version: &str) {}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn navigate_platform_webview(_platform: &tauri::webview::PlatformWebview, _url: &Url) {}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn attach_load_failed_handler(
    _platform: &tauri::webview::PlatformWebview,
    _window: WebviewWindow,
    _policy: NavigationPolicy,
    _connection: ConnectionCell,
    _start_page: Option<Url>,
) {
}

#[tauri::command]
pub fn connection_status(status: State<ConnectionCell>) -> ConnectionStatus {
    status.get()
}

#[tauri::command]
pub fn retry_connection(app: AppHandle, status: State<ConnectionCell>, policy: State<NavigationPolicy>) -> Result<(), String> {
    status.mark_connecting();
    let window = app.get_webview_window(MAIN_WINDOW).ok_or_else(|| "앱 창을 찾을 수 없습니다".to_string())?;
    window.navigate(policy.app_url().clone()).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    const FORBIDDEN_COPY_TERMS: &[&str] = &["키움", "한투", "한국투자", "8005", "8050", "1904", "점검", "장애", "게이트웨이"];

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn release_builds_ignore_app_url_overrides_and_stay_on_default_origin() {
        let resolved = resolve_app_url_from(Some("http://127.0.0.1:4173/"), false).unwrap();
        assert_eq!(resolved.as_str(), DEFAULT_APP_URL);
        let policy = NavigationPolicy::from_overrides(Some("http://127.0.0.1:4173/"), Some("http://127.0.0.1:4174/"), false);
        assert_eq!(policy.app_url().as_str(), DEFAULT_APP_URL);
        assert_eq!(policy.vault_origin.as_deref(), Some("https://vault.tikk.trading"));
    }

    #[test]
    fn debug_builds_accept_valid_http_or_https_overrides_and_reject_other_schemes() {
        let resolved = resolve_app_url_from(Some("http://127.0.0.1:4173/home"), true).unwrap();
        assert_eq!(resolved.as_str(), "http://127.0.0.1:4173/home");
        assert!(resolve_app_url_from(Some("file:///etc/passwd"), true).is_err());
        assert!(resolve_app_url_from(Some("javascript:alert(1)"), true).is_err());
        assert!(resolve_app_url_from(Some("not a url"), true).is_err());
    }

    #[test]
    fn navigation_guard_allows_app_and_local_origins_and_routes_external_web_links_to_browser() {
        let policy = NavigationPolicy::from_overrides(None, None, false);
        assert_eq!(policy.decide_navigation(&url("https://tikk.trading/market"), false), NavigationAction::Allow);
        assert_eq!(policy.decide_navigation(&url("tauri://localhost/index.html"), false), NavigationAction::Allow);
        assert_eq!(policy.decide_navigation(&url("http://tauri.localhost/index.html"), false), NavigationAction::Allow);
        assert_eq!(policy.decide_navigation(&url("about:blank"), false), NavigationAction::Allow);
        assert_eq!(policy.decide_navigation(&url("https://example.com/docs"), false), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_navigation(&url("http://127.0.0.1:9999/"), false), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_navigation(&url("https://tikk.trading.evil.test/"), false), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_navigation(&url("file:///etc/passwd"), false), NavigationAction::Deny);
        assert_eq!(policy.decide_navigation(&url("javascript:alert(1)"), false), NavigationAction::Deny);
    }

    #[test]
    fn navigation_guard_permits_vault_origin_only_when_subframe_hook_needs_it() {
        let policy = NavigationPolicy::from_overrides(None, None, false);
        let vault = url("https://vault.tikk.trading/app/vault.html");
        assert_eq!(policy.decide_navigation(&vault, false), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_navigation(&vault, true), NavigationAction::Allow);
        let dev_policy = NavigationPolicy::from_overrides(Some("http://127.0.0.1:4173/"), Some("http://127.0.0.1:4174/"), true);
        assert_eq!(dev_policy.decide_navigation(&url("http://127.0.0.1:4174/app/vault.html"), true), NavigationAction::Allow);
        assert_eq!(dev_policy.decide_navigation(&url("http://127.0.0.1:4175/"), true), NavigationAction::OpenExternal);
    }

    #[test]
    fn new_window_guard_only_allows_same_origin_windows() {
        let policy = NavigationPolicy::from_overrides(None, None, false);
        assert_eq!(policy.decide_new_window(&url("https://tikk.trading/heatmap")), NavigationAction::Allow);
        assert_eq!(policy.decide_new_window(&url("https://vault.tikk.trading/app/vault.html")), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_new_window(&url("https://example.com/")), NavigationAction::OpenExternal);
        assert_eq!(policy.decide_new_window(&url("file:///tmp/a")), NavigationAction::Deny);
    }

    #[test]
    fn user_agent_marker_appends_once_to_existing_browser_user_agent() {
        let base = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/134.0.0.0";
        let marked = append_user_agent(Some(base), "0.1.0");
        assert_eq!(marked, format!("{base} TikkDesktop/0.1.0"));
        assert_eq!(append_user_agent(Some(&marked), "0.1.0"), marked);
        assert_eq!(append_user_agent(None, "0.1.0"), "TikkDesktop/0.1.0");
        assert_eq!(append_user_agent(Some("   "), "0.1.0"), "TikkDesktop/0.1.0");
    }

    #[test]
    fn load_failure_check_ignores_cancellations_and_external_urls() {
        let policy = NavigationPolicy::from_overrides(None, None, false);
        assert!(should_show_connection_error(Some("https://tikk.trading/"), false, &policy));
        assert!(!should_show_connection_error(Some("https://tikk.trading/"), true, &policy));
        assert!(!should_show_connection_error(Some("https://example.com/"), false, &policy));
        assert!(!should_show_connection_error(Some("tauri://localhost/index.html"), false, &policy));
        assert!(!should_show_connection_error(None, false, &policy));
    }

    #[test]
    fn pending_navigations_resolve_failing_remote_uri_over_committed_local_source() {
        let policy = NavigationPolicy::from_overrides(None, None, false);
        let mut navs = PendingNavigations::default();
        navs.record(101, "https://tikk.trading/".to_string());
        let committed_source = Some("http://tauri.localhost/index.html".to_string());
        let target = navs.take_or_fallback(101, committed_source.clone());
        assert_eq!(target.as_deref(), Some("https://tikk.trading/"));
        assert!(should_show_connection_error(target.as_deref(), false, &policy));
        assert_eq!(navs.take_or_fallback(101, committed_source.clone()), committed_source);
    }

    #[test]
    fn connection_guide_copy_has_no_forbidden_public_terms() {
        let ui_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../ui");
        let sources = [
            ("CONNECTION_FAILED_MESSAGE", CONNECTION_FAILED_MESSAGE.to_string()),
            ("index.html", fs::read_to_string(ui_dir.join("index.html")).unwrap()),
            ("start.js", fs::read_to_string(ui_dir.join("start.js")).unwrap()),
        ];
        for (name, text) in sources {
            for forbidden in FORBIDDEN_COPY_TERMS {
                assert!(!text.contains(forbidden), "{name}에 금지 문구 {forbidden}가 들어 있습니다");
            }
        }
    }
}
