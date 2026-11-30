use std::collections::BTreeMap;
use std::path::Path;

use sqlx::{Row, SqlitePool, sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions}};

use super::model::{Collection, Failure, Security};

const READ_CONNECTIONS: u32 = 4;

#[derive(Debug, Clone)]
pub struct SecurityDisclosures {
    pub stock_code: String,
    pub company_name: String,
    pub disclosures: Vec<BTreeMap<String, String>>,
}

#[derive(Clone)]
pub struct Store(SqlitePool);

impl Store {
    pub async fn open(path: &Path) -> Result<Self, Failure> {
        Self::open_with(SqliteConnectOptions::new().filename(path).create_if_missing(true)).await
    }

    pub async fn open_for_collection(path: &Path) -> Result<Self, Failure> {
        Self::open_with(SqliteConnectOptions::new().filename(path).create_if_missing(true).journal_mode(SqliteJournalMode::Wal)).await
    }

    pub async fn open_read_only(path: &Path) -> Result<Option<Self>, Failure> {
        if !tokio::fs::try_exists(path).await.map_err(|_| Failure::Storage)? { return Ok(None); }
        let options = SqliteConnectOptions::new().filename(path).read_only(true).create_if_missing(false);
        let pool = SqlitePoolOptions::new().max_connections(READ_CONNECTIONS).connect_with(options).await.map_err(|_| Failure::Storage)?;
        Ok(Some(Self(pool)))
    }

    pub fn path(&self) -> std::path::PathBuf {
        self.0.connect_options().get_filename().to_owned()
    }

    async fn open_with(options: SqliteConnectOptions) -> Result<Self, Failure> {
        let path = options.get_filename().to_owned();
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            tokio::fs::create_dir_all(parent).await.map_err(|_| Failure::Storage)?;
        }
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(options).await.map_err(|_| Failure::Storage)?;
        for query in [
            "CREATE TABLE IF NOT EXISTS securities (stock_code TEXT PRIMARY KEY, body TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS companies (corp_code TEXT PRIMARY KEY, body TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS company_disclosures (corp_code TEXT PRIMARY KEY, disclosures TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS company_disclosures_meta (id INTEGER PRIMARY KEY CHECK(id = 1), backfilled INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0)",
            "CREATE TABLE IF NOT EXISTS financial_requests (job TEXT NOT NULL, request TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(job, request))",
            "CREATE TABLE IF NOT EXISTS financial_update_control (id INTEGER PRIMARY KEY CHECK(id = 1), paused INTEGER NOT NULL)",
            "CREATE TABLE IF NOT EXISTS financial_update (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS financial_stop (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)",
        ] {
            sqlx::query(query).execute(&pool).await.map_err(|_| Failure::Storage)?;
        }
        let backfilled: Option<i64> = sqlx::query_scalar("SELECT backfilled FROM company_disclosures_meta WHERE id = 1")
            .fetch_optional(&pool)
            .await
            .map_err(|_| Failure::Storage)?;
        if backfilled != Some(1) {
            let mut tx = pool.begin().await.map_err(|_| Failure::Storage)?;
            sqlx::query(
                "INSERT OR REPLACE INTO company_disclosures (corp_code, disclosures)
                 SELECT corp_code, d
                 FROM (SELECT corp_code, json_extract(body, '$.disclosures') AS d FROM companies)
                 WHERE d IS NOT NULL AND d != '[]'",
            )
            .execute(&mut *tx)
            .await
            .map_err(|_| Failure::Storage)?;
            sqlx::query(
                "INSERT INTO company_disclosures_meta (id, backfilled, revision) VALUES (1, 1, 1)
                 ON CONFLICT(id) DO UPDATE SET backfilled = 1, revision = revision + 1",
            )
            .execute(&mut *tx)
            .await
            .map_err(|_| Failure::Storage)?;
            tx.commit().await.map_err(|_| Failure::Storage)?;
        }
        Ok(Self(pool))
    }

    pub async fn security(&self, code: &str) -> Result<Option<Security>, Failure> {
        let row = sqlx::query("SELECT body FROM securities WHERE stock_code = ?").bind(code).fetch_optional(&self.0).await.map_err(|_| Failure::Storage)?;
        row.map(|r| serde_json::from_str(r.get::<&str, _>("body")).map_err(|_| Failure::Storage)).transpose()
    }

    pub async fn save_security(&self, security: &Security) -> Result<(), Failure> {
        let body = serde_json::to_string(security).map_err(|_| Failure::Storage)?;
        let mut tx = self.0.begin().await.map_err(|_| Failure::Storage)?;
        let result = sqlx::query(
            "INSERT INTO securities VALUES (?, ?) ON CONFLICT(stock_code) DO UPDATE SET body = excluded.body WHERE body != excluded.body",
        )
        .bind(&security.stock_code)
        .bind(body)
        .execute(&mut *tx)
        .await
        .map_err(|_| Failure::Storage)?;
        if result.rows_affected() > 0 {
            sqlx::query("UPDATE company_disclosures_meta SET revision = revision + 1 WHERE id = 1")
                .execute(&mut *tx)
                .await
                .map_err(|_| Failure::Storage)?;
        }
        tx.commit().await.map_err(|_| Failure::Storage)?;
        Ok(())
    }

    pub async fn collection(&self, corp: &str) -> Result<Collection, Failure> {
        let row = sqlx::query("SELECT body FROM companies WHERE corp_code = ?").bind(corp).fetch_optional(&self.0).await.map_err(|_| Failure::Storage)?;
        row.map(|r| serde_json::from_str(r.get::<&str, _>("body")).map_err(|_| Failure::Storage)).transpose().map(Option::unwrap_or_default)
    }

    pub async fn save(&self, corp: &str, collection: &Collection) -> Result<(), Failure> {
        let body = serde_json::to_string(collection).map_err(|_| Failure::Storage)?;
        let mut tx = self.0.begin().await.map_err(|_| Failure::Storage)?;
        sqlx::query("INSERT INTO companies VALUES (?, ?) ON CONFLICT(corp_code) DO UPDATE SET body = excluded.body")
            .bind(corp)
            .bind(body)
            .execute(&mut *tx)
            .await
            .map_err(|_| Failure::Storage)?;
        let changed = if collection.disclosures.is_empty() {
            sqlx::query("DELETE FROM company_disclosures WHERE corp_code = ?")
                .bind(corp)
                .execute(&mut *tx)
                .await
                .map_err(|_| Failure::Storage)?
                .rows_affected()
        } else {
            let disclosures = serde_json::to_string(&collection.disclosures).map_err(|_| Failure::Storage)?;
            sqlx::query(
                "INSERT INTO company_disclosures (corp_code, disclosures) VALUES (?, ?)
                 ON CONFLICT(corp_code) DO UPDATE SET disclosures = excluded.disclosures
                 WHERE disclosures != excluded.disclosures",
            )
            .bind(corp)
            .bind(disclosures)
            .execute(&mut *tx)
            .await
            .map_err(|_| Failure::Storage)?
            .rows_affected()
        };
        if changed > 0 {
            sqlx::query("UPDATE company_disclosures_meta SET revision = revision + 1 WHERE id = 1")
                .execute(&mut *tx)
                .await
                .map_err(|_| Failure::Storage)?;
        }
        tx.commit().await.map_err(|_| Failure::Storage)?;
        Ok(())
    }

    pub async fn disclosures_revision(&self) -> Result<Option<i64>, Failure> {
        let has_meta: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'company_disclosures_meta'",
        )
        .fetch_optional(&self.0)
        .await
        .map_err(|_| Failure::Storage)?;
        if has_meta.is_none() {
            return Ok(None);
        }
        sqlx::query_scalar("SELECT revision FROM company_disclosures_meta WHERE id = 1 AND backfilled = 1")
            .fetch_optional(&self.0)
            .await
            .map_err(|_| Failure::Storage)
    }

    pub async fn all_security_disclosures_with_meta(&self) -> Result<(Vec<SecurityDisclosures>, Option<i64>), Failure> {
        let revision = self.disclosures_revision().await?;
        let rows = if revision.is_some() {
            sqlx::query(
                "SELECT s.stock_code,
                        COALESCE(json_extract(s.body, '$.company.name'), '') AS company_name,
                        cd.disclosures AS disclosures
                 FROM securities s
                 JOIN company_disclosures cd ON cd.corp_code = json_extract(s.body, '$.company.corp_code')",
            )
            .fetch_all(&self.0)
            .await
            .map_err(|_| Failure::Storage)?
        } else {
            sqlx::query(
                "SELECT s.stock_code,
                        COALESCE(json_extract(s.body, '$.company.name'), '') AS company_name,
                        json_extract(c.body, '$.disclosures') AS disclosures
                 FROM securities s
                 JOIN companies c ON c.corp_code = json_extract(s.body, '$.company.corp_code')",
            )
            .fetch_all(&self.0)
            .await
            .map_err(|_| Failure::Storage)?
        };
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let stock_code: String = row.get("stock_code");
            let company_name: String = row.get("company_name");
            let raw: Option<String> = row.get("disclosures");
            let Some(raw) = raw else { continue };
            if raw.is_empty() || raw == "[]" {
                continue;
            }
            let disclosures: Vec<BTreeMap<String, String>> = serde_json::from_str(&raw).map_err(|_| Failure::Storage)?;
            if !disclosures.is_empty() {
                out.push(SecurityDisclosures { stock_code, company_name, disclosures });
            }
        }
        Ok((out, revision))
    }

    pub async fn all_security_disclosures(&self) -> Result<Vec<SecurityDisclosures>, Failure> {
        self.all_security_disclosures_with_meta().await.map(|(rows, _)| rows)
    }

    pub(super) async fn begin_requests(&self, job: &str) -> Result<(), Failure> {
        sqlx::query("DELETE FROM financial_requests WHERE job != ?").bind(job).execute(&self.0).await.map_err(|_| Failure::Storage)?;
        Ok(())
    }

    pub(super) async fn response(&self, job: &str, request: &str) -> Result<Option<String>, Failure> {
        let row = sqlx::query("SELECT body FROM financial_requests WHERE job = ? AND request = ?").bind(job).bind(request).fetch_optional(&self.0).await.map_err(|_| Failure::Storage)?;
        Ok(row.map(|r| r.get("body")))
    }

    pub(super) async fn save_response(&self, job: &str, request: &str, body: String) -> Result<(), Failure> {
        sqlx::query("INSERT INTO financial_requests VALUES (?, ?, ?) ON CONFLICT(job, request) DO UPDATE SET body = excluded.body").bind(job).bind(request).bind(body).execute(&self.0).await.map_err(|_| Failure::Storage)?;
        Ok(())
    }

    pub(super) fn pool(&self, _: &super::control::ControlTables) -> &SqlitePool { &self.0 }

    pub(super) async fn confirmed_since(&self, corps: &[&str], since: i64) -> Result<bool, Failure> {
        if corps.is_empty() { return Ok(false); }
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM companies WHERE json_type(body, '$.last_checked_at') = 'integer' AND json_extract(body, '$.last_checked_at') >= ");
        query.push_bind(since).push(" AND corp_code IN (");
        let mut list = query.separated(",");
        for corp in corps { list.push_bind(*corp); }
        list.push_unseparated(")");
        let row = query.build().fetch_one(&self.0).await.map_err(|_| Failure::Storage)?;
        Ok(row.get::<i64, _>(0) == corps.len() as i64)
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use sqlx::Connection;

    use super::*;
    use crate::financials::model::{Company, Security};

    #[tokio::test]
    async fn company_disclosures_backfills_legacy_db_avoids_companies_scan_and_tracks_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("financials.db");

        let mut legacy = sqlx::SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).create_if_missing(true)).await.unwrap();
        sqlx::query("CREATE TABLE securities (stock_code TEXT PRIMARY KEY, body TEXT NOT NULL)").execute(&mut legacy).await.unwrap();
        sqlx::query("CREATE TABLE companies (corp_code TEXT PRIMARY KEY, body TEXT NOT NULL)").execute(&mut legacy).await.unwrap();

        let big_padding = "x".repeat(150_000);
        let mut tx = legacy.begin().await.unwrap();
        for idx in 0..120u32 {
            let corp = format!("{:08}", 1000 + idx);
            let stock = format!("{:06}", 10000 + idx);
            let sec = Security {
                stock_code: stock.clone(),
                company: Company { corp_code: corp.clone(), name: format!("회사{idx}"), fiscal_month: Some(12) },
                share_class: None,
                share_class_reason: None,
                evidence: "legacy".into(),
            };
            sqlx::query("INSERT INTO securities VALUES (?, ?)")
                .bind(&stock)
                .bind(serde_json::to_string(&sec).unwrap())
                .execute(&mut *tx)
                .await
                .unwrap();
            let disclosures_json = if idx < 40 {
                format!(r#"[{{"report_nm":"단일판매ㆍ공급계약체결","rcept_no":"20261109{:06}","rcept_dt":"20261109","flr_nm":"회사{idx}","rm":"유"}}]"#, idx)
            } else {
                "[]".to_owned()
            };
            let body = format!(r#"{{"reports":{{"2025-11011":"{big_padding}"}},"disclosures":{disclosures_json}}}"#);
            sqlx::query("INSERT INTO companies VALUES (?, ?)")
                .bind(&corp)
                .bind(body)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();

        let slow_started = Instant::now();
        let slow_rows = sqlx::query(
            "SELECT s.stock_code,
                    COALESCE(json_extract(s.body, '$.company.name'), '') AS company_name,
                    json_extract(c.body, '$.disclosures') AS disclosures
             FROM securities s
             JOIN companies c ON c.corp_code = json_extract(s.body, '$.company.corp_code')
             WHERE json_array_length(c.body, '$.disclosures') > 0",
        )
        .fetch_all(&mut legacy)
        .await
        .unwrap();
        let slow_ms = slow_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(slow_rows.len(), 40);
        drop(legacy);

        let ro_legacy = Store::open_read_only(&path).await.unwrap().unwrap();
        assert_eq!(ro_legacy.disclosures_revision().await.unwrap(), None);
        let legacy_loaded = ro_legacy.all_security_disclosures().await.unwrap();
        assert_eq!(legacy_loaded.len(), 40);
        drop(ro_legacy);

        let migrated = Store::open(&path).await.unwrap();
        let rev1 = migrated.disclosures_revision().await.unwrap().unwrap();
        assert_eq!(rev1, 1);

        let plan_rows = sqlx::query(
            "EXPLAIN QUERY PLAN
             SELECT s.stock_code,
                    COALESCE(json_extract(s.body, '$.company.name'), '') AS company_name,
                    cd.disclosures AS disclosures
             FROM securities s
             JOIN company_disclosures cd ON cd.corp_code = json_extract(s.body, '$.company.corp_code')",
        )
        .fetch_all(&migrated.0)
        .await
        .unwrap();
        let plan_text: String = plan_rows.iter().map(|r| r.get::<String, _>(3)).collect::<Vec<_>>().join(" | ");
        assert!(plan_text.contains("company_disclosures"), "{plan_text}");
        assert!(!plan_text.contains("companies"), "{plan_text}");

        let ro_fast = Store::open_read_only(&path).await.unwrap().unwrap();
        let fast_started = Instant::now();
        let (fast_rows, fast_rev) = ro_fast.all_security_disclosures_with_meta().await.unwrap();
        let fast_ms = fast_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(fast_rows.len(), 40);
        assert_eq!(fast_rev, Some(rev1));
        println!("disclosures benchmark (18MB companies): legacy={slow_ms:.2}ms fast={fast_ms:.2}ms speedup={:.1}x", slow_ms / fast_ms.max(0.001));
        assert!(fast_ms < slow_ms, "fast={fast_ms:.2}ms should beat legacy={slow_ms:.2}ms");

        let unchanged = Collection {
            disclosures: vec![BTreeMap::from([
                ("report_nm".into(), "단일판매ㆍ공급계약체결".into()),
                ("rcept_no".into(), "20261109000000".into()),
                ("rcept_dt".into(), "20261109".into()),
                ("flr_nm".into(), "회사0".into()),
                ("rm".into(), "유".into()),
            ])],
            ..Collection::default()
        };
        migrated.save("00001000", &unchanged).await.unwrap();
        let rev_after_first_save = migrated.disclosures_revision().await.unwrap().unwrap();
        migrated.save("00001000", &unchanged).await.unwrap();
        assert_eq!(migrated.disclosures_revision().await.unwrap().unwrap(), rev_after_first_save);

        migrated.save("00001000", &Collection::default()).await.unwrap();
        assert_eq!(migrated.disclosures_revision().await.unwrap().unwrap(), rev_after_first_save + 1);
        assert_eq!(ro_fast.all_security_disclosures().await.unwrap().len(), 39);
    }
}
