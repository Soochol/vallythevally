use super::login_sqlite::{Arrival, Arrived, Linking, SignupRules, VerifiedMethod, arrive_in, link_in};
use super::session_cache::Forget;
use super::sqlite::SqliteStore;
use super::sqlite_writer::Verdict;
use crate::app_login::AppHandoff;
use contract::session::LoginProvider;
use sqlx::{Row, SqliteConnection};
use subtle::ConstantTimeEq;

pub(crate) const EMAIL_LOGIN_SECONDS: i64 = 10 * 60;
const HOUR_SECONDS: i64 = 60 * 60;
const DAY_SECONDS: i64 = 24 * HOUR_SECONDS;
const SENDS_PER_EMAIL_HOUR: u32 = 5;
const SENDS_PER_CLIENT_HOUR: u32 = 20;
const WRONG_CODES_PER_REQUEST: i64 = 5;
const WRONG_CODES_PER_EMAIL_DAY: i64 = 10;

const EMAIL_SEND_AT_LIMIT: &str = "SELECT sent_at FROM email_sends WHERE email_hash = $1 AND sent_at > $2 ORDER BY sent_at DESC LIMIT 1 OFFSET $3";
const CLIENT_SEND_AT_LIMIT: &str = "SELECT sent_at FROM email_sends WHERE client_hash = $1 AND sent_at > $2 ORDER BY sent_at DESC LIMIT 1 OFFSET $3";
const SERVER_SEND_AT_LIMIT: &str = "SELECT sent_at FROM email_sends WHERE sent_at > $1 ORDER BY sent_at DESC LIMIT 1 OFFSET $2";

pub(crate) struct NewEmailLogin {
    pub(crate) email: String,
    pub(crate) email_hash: Vec<u8>,
    pub(crate) client_hash: Vec<u8>,
    pub(crate) browser_hash: Vec<u8>,
    pub(crate) link_hash: Vec<u8>,
    pub(crate) code_hash: Vec<u8>,
    pub(crate) return_to: String,
    pub(crate) app_handoff: Option<String>,
    pub(crate) offer_hash: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SendSlot {
    Reserved { expires_at: i64, send: i64 },
    Limited { retry_at: i64 },
}

pub(crate) enum EmailProof {
    Code { browser_hash: Vec<u8>, code_hash: Vec<u8> },
    Link { link_hash: Vec<u8>, browser_hash: Option<Vec<u8>> },
    ThisDevice { link_hash: Vec<u8> },
}

pub(crate) enum EmailVerification {
    Verified { arrived: Arrived, return_to: String, app_handoff: Option<String> },
    OtherBrowser,
    WrongCode { attempts_left: u32 },
    CodeSpent,
    CodeBlockedToday,
    Expired,
}

struct EmailLoginRow {
    id: i64,
    email: String,
    email_hash: Vec<u8>,
    browser_hash: Vec<u8>,
    code_hash: Vec<u8>,
    wrong_codes: i64,
    return_to: String,
    app_handoff: Option<String>,
    offer_hash: Option<Vec<u8>>,
}

fn login_row(row: sqlx::sqlite::SqliteRow) -> EmailLoginRow {
    EmailLoginRow {
        id: row.get("id"),
        email: row.get("email"),
        email_hash: row.get("email_hash"),
        browser_hash: row.get("browser_hash"),
        code_hash: row.get("code_hash"),
        wrong_codes: row.get("wrong_codes"),
        return_to: row.get("return_to"),
        app_handoff: row.get("app_handoff"),
        offer_hash: row.get("offer_hash"),
    }
}

async fn latest_of_browser(connection: &mut SqliteConnection, browser_hash: &[u8], now: i64) -> Result<Option<EmailLoginRow>, sqlx::Error> {
    let row = sqlx::query("SELECT id, email, email_hash, browser_hash, code_hash, wrong_codes, return_to, app_handoff, offer_hash FROM email_logins WHERE browser_hash = $1 AND expires_at > $2 ORDER BY id DESC LIMIT 1")
        .bind(browser_hash)
        .bind(now)
        .fetch_optional(connection)
        .await?;
    Ok(row.map(login_row))
}

async fn by_link(connection: &mut SqliteConnection, link_hash: &[u8], now: i64) -> Result<Option<EmailLoginRow>, sqlx::Error> {
    let row = sqlx::query("SELECT id, email, email_hash, browser_hash, code_hash, wrong_codes, return_to, app_handoff, offer_hash FROM email_logins WHERE link_hash = $1 AND expires_at > $2")
        .bind(link_hash)
        .bind(now)
        .fetch_optional(connection)
        .await?;
    Ok(row.map(login_row))
}

async fn code_failures(connection: &mut SqliteConnection, email_hash: &[u8], now: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM email_code_failures WHERE email_hash = $1 AND failed_at > $2").bind(email_hash).bind(now - DAY_SECONDS).fetch_one(connection).await
}

async fn check_code(connection: &mut SqliteConnection, row: &EmailLoginRow, code_hash: &[u8], now: i64) -> Result<Option<EmailVerification>, sqlx::Error> {
    let failures = code_failures(connection, &row.email_hash, now).await?;
    if failures >= WRONG_CODES_PER_EMAIL_DAY {
        return Ok(Some(EmailVerification::CodeBlockedToday));
    }
    if row.wrong_codes >= WRONG_CODES_PER_REQUEST {
        return Ok(Some(EmailVerification::CodeSpent));
    }
    if bool::from(row.code_hash.ct_eq(code_hash)) {
        return Ok(None);
    }
    sqlx::query("UPDATE email_logins SET wrong_codes = wrong_codes + 1 WHERE id = $1").bind(row.id).execute(&mut *connection).await?;
    sqlx::query("INSERT INTO email_code_failures (email_hash, failed_at) VALUES ($1, $2)").bind(&row.email_hash).bind(now).execute(&mut *connection).await?;
    let left_today = WRONG_CODES_PER_EMAIL_DAY - failures - 1;
    let left_here = WRONG_CODES_PER_REQUEST - row.wrong_codes - 1;
    Ok(Some(if left_today <= 0 {
        EmailVerification::CodeBlockedToday
    } else if left_here <= 0 {
        EmailVerification::CodeSpent
    } else {
        EmailVerification::WrongCode { attempts_left: u32::try_from(left_here.min(left_today)).unwrap_or_default() }
    }))
}

async fn retry_at_in(connection: &mut SqliteConnection, login: &NewEmailLogin, now: i64, daily_limit: u32) -> Result<Option<i64>, sqlx::Error> {
    let email: Option<i64> = sqlx::query_scalar(EMAIL_SEND_AT_LIMIT).bind(&login.email_hash).bind(now - HOUR_SECONDS).bind(SENDS_PER_EMAIL_HOUR - 1).fetch_optional(&mut *connection).await?;
    let client: Option<i64> = sqlx::query_scalar(CLIENT_SEND_AT_LIMIT).bind(&login.client_hash).bind(now - HOUR_SECONDS).bind(SENDS_PER_CLIENT_HOUR - 1).fetch_optional(&mut *connection).await?;
    let server: Option<i64> = sqlx::query_scalar(SERVER_SEND_AT_LIMIT).bind(now - DAY_SECONDS).bind(daily_limit.saturating_sub(1)).fetch_optional(&mut *connection).await?;
    Ok([email.map(|at| at + HOUR_SECONDS), client.map(|at| at + HOUR_SECONDS), server.map(|at| at + DAY_SECONDS)].into_iter().flatten().max())
}

impl SqliteStore {
    pub(crate) async fn reserve_email_login(&self, login: NewEmailLogin, now: i64, daily_limit: u32) -> Result<SendSlot, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                if let Some(retry_at) = retry_at_in(connection, &login, now, daily_limit).await? {
                    return Ok(Verdict::Rollback(SendSlot::Limited { retry_at }));
                }
                let expires_at = AppHandoff::ends_by(login.app_handoff.as_deref(), now + EMAIL_LOGIN_SECONDS);
                let send = sqlx::query("INSERT INTO email_sends (email_hash, client_hash, sent_at) VALUES ($1, $2, $3)").bind(&login.email_hash).bind(&login.client_hash).bind(now).execute(&mut *connection).await?.last_insert_rowid();
                sqlx::query("INSERT INTO email_logins (email, email_hash, browser_hash, link_hash, code_hash, return_to, app_handoff, offer_hash, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)")
                    .bind(&login.email)
                    .bind(&login.email_hash)
                    .bind(&login.browser_hash)
                    .bind(&login.link_hash)
                    .bind(&login.code_hash)
                    .bind(&login.return_to)
                    .bind(login.app_handoff.as_deref())
                    .bind(login.offer_hash.as_deref())
                    .bind(now)
                    .bind(expires_at)
                    .execute(&mut *connection)
                    .await?;
                if let Some(offer_hash) = login.offer_hash.as_deref() {
                    sqlx::query("UPDATE login_offers SET expires_at = MAX(expires_at, $2) WHERE offer_hash = $1").bind(offer_hash).bind(expires_at).execute(&mut *connection).await?;
                }
                Ok(Verdict::Commit(SendSlot::Reserved { expires_at, send }))
            })
        })
        .await
    }

    pub(crate) async fn discard_email_login(&self, link_hash: Vec<u8>, refunded_send: Option<i64>) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM email_logins WHERE link_hash = $1").bind(link_hash).execute(&mut *connection).await?;
                if let Some(send) = refunded_send {
                    sqlx::query("DELETE FROM email_sends WHERE rowid = $1").bind(send).execute(&mut *connection).await?;
                }
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub(crate) async fn verify_email_login(&self, proof: EmailProof, offer_hash: Vec<u8>, rules: SignupRules) -> Result<EmailVerification, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let found = match &proof {
                    EmailProof::Code { browser_hash, .. } => latest_of_browser(connection, browser_hash, rules.now).await?,
                    EmailProof::Link { link_hash, .. } | EmailProof::ThisDevice { link_hash } => by_link(connection, link_hash, rules.now).await?,
                };
                let Some(row) = found else { return Ok(Verdict::Commit(EmailVerification::Expired)) };
                match &proof {
                    EmailProof::Code { code_hash, .. } => {
                        if let Some(refused) = check_code(connection, &row, code_hash, rules.now).await? {
                            return Ok(Verdict::Commit(refused));
                        }
                    }
                    EmailProof::Link { browser_hash, .. } => {
                        if !browser_hash.as_deref().is_some_and(|browser_hash| bool::from(row.browser_hash.ct_eq(browser_hash))) {
                            return Ok(Verdict::Commit(EmailVerification::OtherBrowser));
                        }
                    }
                    EmailProof::ThisDevice { .. } => {}
                }
                let requested_here = !matches!(proof, EmailProof::ThisDevice { .. });
                let method = VerifiedMethod { provider: LoginProvider::Email, subject: row.email.clone() };
                let linking = row.offer_hash.as_deref().filter(|_| requested_here);
                let mut linked = None;
                let arrived = match linking {
                    Some(linking) => match link_in(connection, &method, linking, rules.now).await? {
                        Linking::Linked(account) => {
                            linked = Some(account);
                            Arrived::Account(account)
                        }
                        Linking::OfferGone | Linking::OtherAccount => return Ok(Verdict::Rollback(EmailVerification::Expired)),
                    },
                    None => {
                        let arrival = Arrival {
                            method,
                            email: Some(row.email.clone()),
                            nickname: None,
                            return_to: if requested_here { row.return_to.clone() } else { "/".to_owned() },
                            app_handoff: row.app_handoff.clone().filter(|_| requested_here),
                            offer_hash,
                        };
                        arrive_in(connection, &arrival, &rules).await?
                    }
                };
                sqlx::query("DELETE FROM email_logins WHERE browser_hash = $1 AND email = $2 AND id <= $3").bind(&row.browser_hash).bind(&row.email).bind(row.id).execute(&mut *connection).await?;
                let verified = EmailVerification::Verified {
                    arrived,
                    return_to: if requested_here { row.return_to } else { "/".to_owned() },
                    app_handoff: row.app_handoff.filter(|_| requested_here),
                };
                Ok(match linked {
                    Some(account) => Verdict::CommitAndForget(verified, Forget::Account(account)),
                    None => Verdict::Commit(verified),
                })
            })
        })
        .await
    }
}

pub(super) async fn purge_email_logins_in(connection: &mut SqliteConnection, now: i64) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM email_logins WHERE expires_at <= $1").bind(now).execute(&mut *connection).await?;
    sqlx::query("DELETE FROM login_offers WHERE expires_at <= $1").bind(now).execute(&mut *connection).await?;
    sqlx::query("DELETE FROM email_sends WHERE sent_at <= $1").bind(now - DAY_SECONDS).execute(&mut *connection).await?;
    sqlx::query("DELETE FROM email_code_failures WHERE failed_at <= $1").bind(now - DAY_SECONDS).execute(&mut *connection).await?;
    Ok(())
}
