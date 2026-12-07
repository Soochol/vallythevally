mod common;

use account_server::fake_idp::Fault;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::{Device, Harness};
use contract::ticket::{Audience, TicketGrant};
use reqwest::Method;
use serde_json::json;
use std::io::Write;
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn captured_logs() -> &'static Captured {
    static LOGS: OnceLock<Captured> = OnceLock::new();
    LOGS.get_or_init(|| {
        let logs = Captured(Arc::default());
        let writer = logs.clone();
        tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || writer.clone()).init();
        logs
    })
}

async fn postgres_rows(url: &str) -> String {
    let pool = sqlx::PgPool::connect(url).await.unwrap();
    let tables: Vec<String> = sqlx::query_scalar("SELECT tablename::text FROM pg_tables WHERE schemaname = 'public'").fetch_all(&pool).await.unwrap();
    let mut dump = String::new();
    for table in tables {
        let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT row_to_json(t)::text FROM \"{table}\" t"))).fetch_all(&pool).await.unwrap();
        dump.push_str(&rows.join("\n"));
    }
    dump
}

async fn sqlite_rows(path: &std::path::Path) -> String {
    let pool = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(path)).await.unwrap();
    let tables: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").fetch_all(&pool).await.unwrap();
    assert!(tables.iter().any(|table| table == "sessions"), "{tables:?}");
    let mut dump = String::new();
    for table in tables {
        let columns: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info($1)").bind(&table).fetch_all(&pool).await.unwrap();
        for column in columns {
            let cells: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT CASE typeof(\"{column}\") WHEN 'blob' THEN CAST(\"{column}\" AS TEXT) || ' ' || hex(\"{column}\") ELSE CAST(\"{column}\" AS TEXT) END FROM \"{table}\" WHERE \"{column}\" IS NOT NULL"))).fetch_all(&pool).await.unwrap_or_default();
            dump.push_str(&cells.join("\n"));
        }
    }
    dump
}

#[tokio::test]
async fn secrets_never_reach_logs_the_audit_log_or_the_database() {
    let logs = captured_logs();
    let harness = Harness::start().await;
    let device = Device::new();
    let private_email = "private.person@mail.example.test";
    harness.idp.set_email(private_email);
    harness.idp.set_nickname("비밀닉네임");
    let mut secrets = vec![common::GOOGLE_SECRET.to_owned(), common::NAVER_SECRET.to_owned(), URL_SAFE_NO_PAD.encode(common::TICKET_SEED)];

    let mut google = harness.login("google", "secretive").await;
    let mut naver = harness.login("naver", "secretive").await;
    for browser in [&google, &naver] {
        secrets.extend(browser.cookies.values().cloned());
        secrets.extend(browser.set_cookies.iter().filter_map(|line| line.split(';').next()?.split_once('=').map(|(_, value)| value.to_owned())).filter(|value| !value.is_empty()));
    }
    assert_eq!(google.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    for (offset, audience) in [(1, Audience::Rt), (2, Audience::Gw)] {
        let response = google.post("/v1/tickets", &device.ticket_request(audience, harness.now_ms() + offset)).await;
        let grant: TicketGrant = response.json().await.unwrap();
        secrets.push(grant.ticket.expose().to_owned());
    }
    assert_eq!(google.post("/v1/tickets", &Device::new().ticket_request(Audience::Rt, harness.now_ms() + 3)).await.status(), 401);
    let write = google.send(Method::PUT, "/v1/documents/settings/main", &json!({"readVersion": 0, "body": {"theme": "dark"}}).to_string()).await;
    assert_eq!(write.status(), 200);

    let mut failing = harness.browser();
    harness.idp.set_fault(Fault::TokenExchangeRejected);
    let start = failing.get(&format!("{}/v1/auth/google/start", harness.base)).await;
    secrets.extend(failing.cookies.values().cloned());
    let idp = failing.get(common::location(&start).as_str()).await;
    let callback = common::location(&idp);
    let code = callback.query_pairs().find(|(name, _)| name == "code").map(|(_, value)| value.into_owned()).expect("IdP 인가 코드");
    secrets.push(code.clone());
    let refused = failing.get(callback.as_str()).await;
    assert_eq!(common::location(&refused).query(), Some("login=error&reason=idp_failed"));
    harness.idp.set_fault(Fault::None);

    let audit: serde_json::Value = google.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    let audit_text = audit.to_string();
    assert!(audit_text.contains("ticket_refused"));
    assert_eq!(naver.post("/v1/session/logout", "{}").await.status(), 204);
    let database = match &harness.database {
        common::TestDatabase::Postgres(url) => postgres_rows(url).await,
        common::TestDatabase::Sqlite(_) => sqlite_rows(&harness.database.sqlite_path().unwrap()).await,
        common::TestDatabase::Memory => panic!("비밀값 시험은 행이 남는 저장소에서 돈다"),
    };
    assert!(database.contains("google"), "행이 실제로 덤프되어야 한다");
    let log_text = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(log_text.contains("로그인"), "로그가 실제로 잡혀야 한다");
    assert!(log_text.contains("IdP 로그인 실패"));
    assert!(!log_text.contains(private_email), "로그에 이메일이 있다");
    assert!(!audit_text.contains(private_email), "감사 로그에 이메일이 있다");
    assert!(!log_text.contains("비밀닉네임"), "로그에 닉네임이 있다");
    assert!(!audit_text.contains("비밀닉네임"), "감사 로그에 닉네임이 있다");
    secrets.retain(|secret| !secret.is_empty());
    assert!(secrets.contains(&code) && secrets.len() >= 9, "{secrets:?}");
    for secret in &secrets {
        assert!(!log_text.contains(secret.as_str()), "로그에 비밀값이 있다");
        assert!(!audit_text.contains(secret.as_str()), "감사 로그에 비밀값이 있다");
        assert!(!database.contains(secret.as_str()), "DB에 비밀값이 있다");
    }
}
