use contract::audit::{AuditHash, AuditRecord, ChainBreak, verify_chain};
use contract::ticket::AccountId;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Row, SqliteConnection};
use std::fmt;
use std::path::Path;

const CHAIN_PAGE: i64 = 1_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Verified {
    pub accounts: u64,
    pub audit_records: u64,
    pub closing_accounts: u64,
}

#[derive(Debug)]
pub enum CheckError {
    Integrity(String),
    ForeignKey { table: String },
    Chain { account: String, broken: ChainBreak, after_seq: i64 },
    Head { account: String, recorded_seq: i64, found_seq: i64 },
    Malformed(&'static str),
    Database(sqlx::Error),
}

impl fmt::Display for CheckError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CheckError::Integrity(finding) => write!(f, "integrity_check 실패: {finding}"),
            CheckError::ForeignKey { table } => write!(f, "foreign_key_check 실패: {table}"),
            CheckError::Chain { account, broken, after_seq } => write!(f, "계정 {account}의 감사 사슬이 {after_seq}번 뒤에서 끊겼다: {broken}"),
            CheckError::Head { account, recorded_seq, found_seq } => write!(f, "계정 {account}의 감사 머리가 사슬과 다르다(기록 {recorded_seq}번, 사슬 {found_seq}번)"),
            CheckError::Malformed(column) => write!(f, "{column} 값을 읽지 못했다"),
            CheckError::Database(error) => write!(f, "저장 파일을 읽지 못했다: {error}"),
        }
    }
}

impl std::error::Error for CheckError {}

impl From<sqlx::Error> for CheckError {
    fn from(error: sqlx::Error) -> CheckError {
        CheckError::Database(error)
    }
}

fn hash(bytes: Vec<u8>, column: &'static str) -> Result<AuditHash, CheckError> {
    bytes.try_into().map(AuditHash::from_bytes).map_err(|_| CheckError::Malformed(column))
}

async fn verify_account(connection: &mut SqliteConnection, owner: &[u8], name: &str, recorded_seq: i64, recorded_head: AuditHash) -> Result<u64, CheckError> {
    let mut head = AuditHash::GENESIS;
    let mut seq = 0;
    let mut records_seen = 0;
    loop {
        let rows = sqlx::query("SELECT seq, prev_hash, hash, entry FROM audit_log WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3").bind(owner).bind(seq).bind(CHAIN_PAGE).fetch_all(&mut *connection).await?;
        if rows.is_empty() {
            break;
        }
        let records = rows
            .into_iter()
            .map(|row| Ok(AuditRecord { seq: row.try_get("seq")?, prev_hash: hash(row.try_get("prev_hash")?, "audit_log.prev_hash")?, hash: hash(row.try_get("hash")?, "audit_log.hash")?, entry: row.try_get("entry")? }))
            .collect::<Result<Vec<_>, CheckError>>()?;
        head = verify_chain(head, seq, &records).map_err(|broken| CheckError::Chain { account: name.to_owned(), broken, after_seq: seq })?;
        seq = records.last().map_or(seq, |record| record.seq);
        records_seen += records.len() as u64;
    }
    if seq != recorded_seq || head != recorded_head {
        return Err(CheckError::Head { account: name.to_owned(), recorded_seq, found_seq: seq });
    }
    Ok(records_seen)
}

pub(super) async fn verify_in(connection: &mut SqliteConnection) -> Result<Verified, CheckError> {
    let findings: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&mut *connection).await?;
    if findings != ["ok"] {
        return Err(CheckError::Integrity(findings.join("; ")));
    }
    if let Some(violation) = sqlx::query("PRAGMA foreign_key_check").fetch_optional(&mut *connection).await? {
        return Err(CheckError::ForeignKey { table: violation.try_get(0)? });
    }
    let accounts = sqlx::query("SELECT id, audit_seq, audit_head, EXISTS (SELECT 1 FROM account_closures WHERE account_id = id) AS closing FROM accounts").fetch_all(&mut *connection).await?;
    let mut verified = Verified::default();
    for row in accounts {
        verified.accounts += 1;
        if row.try_get::<bool, _>("closing")? {
            verified.closing_accounts += 1;
            continue;
        }
        let owner: Vec<u8> = row.try_get("id")?;
        let name = <[u8; 16]>::try_from(owner.as_slice()).map(|bytes| AccountId::from_bytes(bytes).to_base64url()).map_err(|_| CheckError::Malformed("accounts.id"))?;
        let head = hash(row.try_get("audit_head")?, "accounts.audit_head")?;
        verified.audit_records += verify_account(connection, &owner, &name, row.try_get("audit_seq")?, head).await?;
    }
    Ok(verified)
}

pub async fn verify_database(path: &Path) -> Result<Verified, CheckError> {
    let mut connection = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path).create_if_missing(false).read_only(true).foreign_keys(true)).await?;
    let mut snapshot = connection.begin().await?;
    let verified = verify_in(&mut snapshot).await?;
    snapshot.commit().await?;
    connection.close().await?;
    Ok(verified)
}
