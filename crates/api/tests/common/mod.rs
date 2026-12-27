#![allow(dead_code)]
use fake_idp::{ClientCredentials, FakeIdp};
use api::Secret;
use api::clock::ManualClock;
use api::config::{ApiConfig, GoogleConfig, IdpUrl, NaverConfig, PublicUrl};
use api::store::{GroupCommit, Store};
use contract::device::{DeviceKeyBinding, DevicePublicKey, DeviceSignature};
use contract::ticket::{AccountId, Audience, TicketPublicKey, TicketRequest, TicketSigner};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
use std::collections::{BTreeMap, HashSet};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use url::Url;

pub const START_SECS: i64 = 1_800_000_000;
pub const GOOGLE_SECRET: &str = "google-secret-must-not-leak-7f3a";
pub const NAVER_SECRET: &str = "naver-secret-must-not-leak-91bc";
pub const TICKET_SEED: [u8; 32] = [7; 32];

pub const GROUP_COMMIT: GroupCommit = GroupCommit::On { wait: std::time::Duration::ZERO };

pub struct TestDatabase(tempfile::TempDir);

impl TestDatabase {
    pub fn sqlite_path(&self) -> Option<PathBuf> {
        Some(self.0.path().join("api.db"))
    }
}

pub struct TestStore {
    store: Store,
    pub database: TestDatabase,
}

impl std::ops::Deref for TestStore {
    type Target = Store;

    fn deref(&self) -> &Store {
        &self.store
    }
}

pub async fn sqlite_store() -> TestStore {
    let folder = tempfile::Builder::new().prefix("api-store-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let database = TestDatabase(folder);
    let store = Store::sqlite(&database.sqlite_path().unwrap(), GROUP_COMMIT).await.unwrap();
    TestStore { store, database }
}

pub async fn fresh_store() -> TestStore {
    sqlite_store().await
}

pub struct Harness {
    pub clock: Arc<ManualClock>,
    pub idp: FakeIdp,
    pub base: String,
    pub ticket_key: TicketPublicKey,
    pub config: ApiConfig,
    pub store: Store,
    pub database: TestDatabase,
    pub server: tokio::task::JoinHandle<()>,
    pub assist_slots: Arc<tokio::sync::Semaphore>,
}

pub const VAULT_ORIGIN: &str = "https://vault.tikk.test";
pub const INTERNAL_TOKEN: &str = "synthetic-internal-token-0123456789abcdef";
pub const CATALOG_TOKEN: &str = "synthetic-catalog-token-fedcba9876543210";

pub struct Options {
    pub max_accounts: u32,
    pub reads: Option<std::sync::Arc<shared_reads::Reads>>,
    pub shutdown: Option<tokio::sync::watch::Receiver<bool>>,
    pub catalog_editors: HashSet<AccountId>,
    pub catalog_token: Option<String>,
    pub assist: Option<AssistSetup>,
    pub connector: Option<Arc<dyn api::connector::ConnectorVerifier>>,
    pub guard: Option<api::admission::GuardSettings>,
    pub mail: Option<api::mail::EmailDelivery>,
    pub visitor_access: browser_contract::VisitorAccess,
}

pub struct AssistSetup {
    pub config: api::script_assist::config::AssistConfig,
    pub provider: Option<Arc<dyn server::script_assist::provider::Provider>>,
}

impl Default for Options {
    fn default() -> Self {
        Options { max_accounts: 100, reads: None, shutdown: None, catalog_editors: HashSet::new(), catalog_token: None, assist: None, connector: None, guard: None, mail: None, visitor_access: Default::default() }
    }
}

impl Harness {
    pub async fn start() -> Harness {
        Harness::start_with(Options::default()).await
    }

    pub async fn start_with(options: Options) -> Harness {
        let idp_clock = Arc::new(fake_idp::ManualClock::new(fake_idp::UnixSeconds(START_SECS)));
        let idp = FakeIdp::start(
            ClientCredentials { id: "google-client".into(), secret: GOOGLE_SECRET.into() },
            ClientCredentials { id: "naver-client".into(), secret: NAVER_SECRET.into() },
            idp_clock,
        )
        .await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let config = ApiConfig {
            public_url: PublicUrl::parse(&base).unwrap(),
            google: Some(GoogleConfig {
                client_id: "google-client".into(),
                client_secret: Secret::new(GOOGLE_SECRET),
                authorize_url: IdpUrl::parse(&idp.url("/google/authorize")).unwrap(),
                token_url: IdpUrl::parse(&idp.url("/google/token")).unwrap(),
            }),
            naver: Some(NaverConfig {
                client_id: "naver-client".into(),
                client_secret: Secret::new(NAVER_SECRET),
                authorize_url: IdpUrl::parse(&idp.url("/naver/authorize")).unwrap(),
                token_url: IdpUrl::parse(&idp.url("/naver/token")).unwrap(),
                profile_url: IdpUrl::parse(&idp.url("/naver/profile")).unwrap(),
            }),
            max_accounts: options.max_accounts,
            pending_login_limit: 100,
            vault_origin: Some(VAULT_ORIGIN.to_owned()),
            internal_token: Some(Secret::new(INTERNAL_TOKEN)),
            catalog_editors: options.catalog_editors,
            operator: Default::default(),
            catalog_token: options.catalog_token.map(Secret::new),
            visitor_access: options.visitor_access,
        };
        let clock = Arc::new(ManualClock::new(START_SECS * 1000));
        let signer = TicketSigner::from_seed(&TICKET_SEED).unwrap();
        let ticket_key = signer.public_key();
        let TestStore { store, database } = fresh_store().await;
        let mut stop = options.shutdown.clone().unwrap_or_else(|| tokio::sync::watch::channel(false).1);
        let assist = options.assist.map_or_else(api::script_assist::Assist::disabled, |setup| api::script_assist::Assist::with_provider(setup.config, setup.provider, clock.clone()));
        let assist_slots = assist.slots();
        let extras = api::Extras { reads: options.reads, shutdown: options.shutdown.unwrap_or_else(|| tokio::sync::watch::channel(false).1), assist, connector: options.connector, mail: options.mail };
        let app = match options.guard {
            Some(guard) => api::router_with_guard(config.clone(), store.clone(), signer, clock.clone(), extras, guard),
            None => api::router_with_assist(config.clone(), store.clone(), signer, clock.clone(), extras),
        };
        let server = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    if stop.wait_for(|stop| *stop).await.is_err() {
                        std::future::pending::<()>().await;
                    }
                })
                .await
                .unwrap()
        });
        Harness { clock, idp, base, ticket_key, config, store, database, server, assist_slots }
    }

    pub async fn second_instance_base(&self) -> String {
        self.second_instance_with(|_| {}).await
    }

    pub async fn second_instance_with(&self, mutate: impl FnOnce(&mut ApiConfig)) -> String {
        let store = self.store.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let mut config = self.config.clone();
        config.public_url = PublicUrl::parse(&base).unwrap();
        mutate(&mut config);
        let app = api::router_with_reads(config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), self.clock.clone(), None);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        base
    }

    pub fn now_ms(&self) -> i64 {
        use api::clock::Clock;
        self.clock.now_ms()
    }

    pub fn browser(&self) -> Browser {
        Browser { http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap(), base: self.base.clone(), cookies: BTreeMap::new(), set_cookies: Vec::new() }
    }

    pub async fn login(&self, provider: &str, subject: &str) -> Browser {
        let mut browser = self.browser();
        let landing = self.login_into(&mut browser, provider, subject).await;
        assert_eq!(landing, format!("{}/", self.base));
        browser
    }

    pub async fn login_into(&self, browser: &mut Browser, provider: &str, subject: &str) -> String {
        self.idp.set_subject(subject);
        let start = browser.get(&format!("{}/v1/auth/{provider}/start", self.base)).await;
        let authorize = location(&start);
        let idp = browser.get(authorize.as_str()).await;
        let callback = location(&idp);
        let done = browser.get(callback.as_str()).await;
        location(&done).to_string()
    }
}

pub fn location(response: &reqwest::Response) -> Url {
    assert_eq!(response.status(), 302, "리다이렉트여야 한다");
    Url::parse(response.headers()["location"].to_str().unwrap()).unwrap()
}

pub struct Browser {
    pub http: reqwest::Client,
    pub base: String,
    pub cookies: BTreeMap<String, String>,
    pub set_cookies: Vec<String>,
}

impl Browser {
    pub fn on(&self, base: String) -> Browser {
        Browser { http: self.http.clone(), base, cookies: self.cookies.clone(), set_cookies: Vec::new() }
    }

    fn cookie_line(&self) -> String {
        self.cookies.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join("; ")
    }

    fn remember(&mut self, response: &reqwest::Response) {
        for value in response.headers().get_all("set-cookie") {
            let line = value.to_str().unwrap().to_owned();
            let (name, cookie_value) = line.split(';').next().unwrap().split_once('=').unwrap();
            if cookie_value.is_empty() {
                self.cookies.remove(name);
            } else {
                self.cookies.insert(name.to_owned(), cookie_value.to_owned());
            }
            self.set_cookies.push(line);
        }
    }

    pub async fn get_from(&mut self, url: &str, origin: &str) -> reqwest::Response {
        let mut request = self.http.get(url).header("origin", origin);
        if !self.cookies.is_empty() {
            request = request.header("cookie", self.cookie_line());
        }
        request.send().await.unwrap()
    }

    pub async fn get(&mut self, url: &str) -> reqwest::Response {
        let mut request = self.http.get(url);
        if url.starts_with(&self.base) && !self.cookies.is_empty() {
            request = request.header("cookie", self.cookie_line());
        }
        let response = request.send().await.unwrap();
        if url.starts_with(&self.base) {
            self.remember(&response);
        }
        response
    }

    pub async fn get_signed(&mut self, path: &str, headers: &[(&str, String)]) -> reqwest::Response {
        let mut request = self.http.get(format!("{}{path}", self.base));
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        if !self.cookies.is_empty() {
            request = request.header("cookie", self.cookie_line());
        }
        request.send().await.unwrap()
    }

    pub async fn send(&mut self, method: reqwest::Method, path: &str, body: &str) -> reqwest::Response {
        let origin = self.base.clone();
        self.send_from(method, path, body, &origin).await
    }

    pub async fn send_from(&mut self, method: reqwest::Method, path: &str, body: &str, origin: &str) -> reqwest::Response {
        let mut request = self.http.request(method, format!("{}{path}", self.base)).header("origin", origin).header("content-type", "application/json").body(body.to_owned());
        if !self.cookies.is_empty() {
            request = request.header("cookie", self.cookie_line());
        }
        let response = request.send().await.unwrap();
        self.remember(&response);
        response
    }

    pub async fn send_for_screen(&mut self, method: reqwest::Method, path: &str, body: &str, screen_account: &str) -> reqwest::Response {
        let mut request = self.http.request(method, format!("{}{path}", self.base)).header("origin", self.base.clone()).header("content-type", "application/json").header("x-vally-account", screen_account).body(body.to_owned());
        if !self.cookies.is_empty() {
            request = request.header("cookie", self.cookie_line());
        }
        let response = request.send().await.unwrap();
        self.remember(&response);
        response
    }

    pub async fn post(&mut self, path: &str, body: &str) -> reqwest::Response {
        self.send(reqwest::Method::POST, path, body).await
    }
}

pub async fn answer(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let text = response.text().await.unwrap();
    let code = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|body| body.get("code").and_then(serde_json::Value::as_str).map(str::to_owned));
    (status, code.unwrap_or(text))
}

pub async fn account_of(browser: &mut Browser) -> String {
    let url = format!("{}/v1/session", browser.base);
    let session: serde_json::Value = browser.get(&url).await.json().await.unwrap();
    session["account"].as_str().unwrap().to_owned()
}

pub async fn switched_from_alice_to_bob(harness: &Harness) -> (Browser, String, String) {
    let mut browser = harness.login("google", "alice").await;
    let alice = account_of(&mut browser).await;
    harness.login_into(&mut browser, "naver", "bob").await;
    let bob = account_of(&mut browser).await;
    assert_ne!(alice, bob);
    (browser, alice, bob)
}

pub struct Device {
    pair: EcdsaKeyPair,
    rng: SystemRandom,
}

impl Device {
    pub fn new() -> Device {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        Device { pair: EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap(), rng }
    }

    pub fn public_key(&self) -> DevicePublicKey {
        DevicePublicKey::parse(self.pair.public_key().as_ref()).unwrap()
    }

    pub fn sign(&self, text: &str) -> DeviceSignature {
        DeviceSignature::from_bytes(self.pair.sign(&self.rng, text.as_bytes()).unwrap().as_ref().try_into().unwrap())
    }

    pub fn binding(&self, signed_at_ms: i64) -> String {
        let public_key = self.public_key();
        let binding = DeviceKeyBinding { public_key, signed_at_ms, signature: self.sign(&DeviceKeyBinding::signing_input(&public_key, signed_at_ms)) };
        serde_json::to_string(&binding).unwrap()
    }

    pub fn ticket_request(&self, audience: Audience, signed_at_ms: i64) -> String {
        let request = TicketRequest { audience, signed_at_ms, signature: self.sign(&TicketRequest::signing_input(audience, signed_at_ms)) };
        serde_json::to_string(&request).unwrap()
    }
}

#[derive(Clone)]
pub struct Captured(pub Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub fn captured_logs() -> &'static Captured {
    static LOGS: OnceLock<Captured> = OnceLock::new();
    LOGS.get_or_init(|| {
        let logs = Captured(Arc::default());
        let writer = logs.clone();
        let _ = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || writer.clone()).try_init();
        logs
    })
}

pub async fn without_auto_advance<T>(fut: impl std::future::Future<Output = T>) -> T {
    let (release, held) = std::sync::mpsc::channel::<()>();
    let (running, started) = tokio::sync::oneshot::channel();
    let holder = tokio::task::spawn_blocking(move || {
        let _ = running.send(());
        let _ = held.recv();
    });
    started.await.unwrap();
    let out = fut.await;
    drop(release);
    holder.await.unwrap();
    out
}

const PURGE_HANG_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

pub async fn wait_for_purge(store: &Store, as_of_ms: i64) {
    let mut rounds = store.watch_purge_rounds();
    let (expire, expired) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        std::thread::sleep(PURGE_HANG_LIMIT);
        let _ = expire.send(());
    });
    without_auto_advance(async {
        tokio::select! {
            finished = rounds.wait_for(|finished_as_of_ms| *finished_as_of_ms >= as_of_ms) => {
                finished.unwrap();
            }
            _ = expired => panic!("{as_of_ms} 시각의 만료 정리가 끝나지 않았다"),
        }
    })
    .await;
}
