use super::ai::AiQuotaKey;
use super::session_cache::Forget;
use super::sqlite::{SqliteStore, account_id, corrupt, decode_error};
use super::sqlite_writer::Verdict;
use super::{IdentityEntry, SignupGate, SignupSettings, TermsVersion};
use crate::app_login::AppHandoff;
use crate::secrets::random_bytes;
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use sqlx::{Row, SqliteConnection};

pub(crate) const LOGIN_OFFER_SECONDS: i64 = 10 * 60;

const FIND_IDENTITY: &str = "SELECT i.account_id FROM identities i WHERE i.provider = $1 AND i.subject = $2 AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = i.account_id)";
const FIND_OFFER: &str = "SELECT provider, subject, email, nickname, return_to, app_handoff FROM login_offers WHERE offer_hash = $1 AND expires_at > $2";
const FIND_EXTERNAL_CANDIDATES: &str = "SELECT i.account_id, i.provider FROM accounts a JOIN identities i ON i.account_id = a.id WHERE lower(a.email) = $1 AND i.provider <> $2 AND NOT EXISTS (SELECT 1 FROM identities taken WHERE taken.account_id = a.id AND taken.provider = $2) AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = a.id)";
const FIND_EMAIL_CANDIDATES: &str = "SELECT i.account_id, i.provider FROM identities i WHERE i.provider = 'email' AND i.subject = $1 AND NOT EXISTS (SELECT 1 FROM identities taken WHERE taken.account_id = i.account_id AND taken.provider = $2) AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = i.account_id)";

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct VerifiedMethod {
    pub(crate) provider: LoginProvider,
    pub(crate) subject: String,
}

#[derive(Clone)]
pub(crate) struct SignupRules {
    pub(crate) now: i64,
    pub(crate) default_max_accounts: u32,
    pub(crate) terms_version: TermsVersion,
}

#[derive(Clone)]
pub(crate) struct Arrival {
    pub(crate) method: VerifiedMethod,
    pub(crate) email: Option<String>,
    pub(crate) nickname: Option<String>,
    pub(crate) return_to: String,
    pub(crate) app_handoff: Option<String>,
    pub(crate) offer_hash: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Arrived {
    Account(AccountId),
    Offered,
    Paused,
    Full,
}

pub(crate) enum Linking {
    Linked(AccountId),
    OfferGone,
    OtherAccount,
}

pub(crate) struct LoginOffer {
    pub(crate) method: VerifiedMethod,
    pub(crate) email: String,
    pub(crate) nickname: Option<String>,
    pub(crate) return_to: String,
    pub(crate) app_handoff: Option<String>,
    candidates: Vec<(AccountId, LoginProvider)>,
}

impl LoginOffer {
    pub(crate) fn candidate_providers(&self) -> Vec<LoginProvider> {
        [LoginProvider::Email, LoginProvider::Google, LoginProvider::Naver].into_iter().filter(|provider| self.candidates.iter().any(|(_, candidate)| candidate == provider)).collect()
    }
}

impl From<IdentityEntry> for Arrived {
    fn from(entry: IdentityEntry) -> Self {
        match entry {
            IdentityEntry::Existing(account) | IdentityEntry::Created(account) => Arrived::Account(account),
            IdentityEntry::Paused => Arrived::Paused,
            IdentityEntry::Full => Arrived::Full,
        }
    }
}

async fn identity_in(connection: &mut SqliteConnection, method: &VerifiedMethod) -> Result<Option<AccountId>, sqlx::Error> {
    let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND_IDENTITY).bind(method.provider.as_str()).bind(&method.subject).fetch_optional(connection).await?;
    Ok(existing.and_then(account_id))
}

pub(super) async fn enter_identity_in(connection: &mut SqliteConnection, method: &VerifiedMethod, rules: &SignupRules) -> Result<IdentityEntry, sqlx::Error> {
    if let Some(account) = identity_in(connection, method).await? {
        return Ok(IdentityEntry::Existing(account));
    }
    let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton = 1").fetch_optional(&mut *connection).await?;
    let signup = match row {
        None => SignupSettings::default(),
        Some((gate, max_accounts)) => SignupSettings {
            gate: SignupGate::parse(&gate).ok_or_else(|| corrupt("service_settings.signup"))?,
            max_accounts: max_accounts.map(u32::try_from).transpose().map_err(decode_error)?,
        },
    };
    if signup.gate == SignupGate::Paused {
        return Ok(IdentityEntry::Paused);
    }
    let max_accounts = signup.max_accounts.unwrap_or(rules.default_max_accounts);
    let accounts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&mut *connection).await?;
    if accounts >= i64::from(max_accounts) {
        return Ok(IdentityEntry::Full);
    }
    let account = AccountId::from_bytes(random_bytes());
    let email = (method.provider == LoginProvider::Email).then_some(method.subject.as_str());
    sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key, terms_version, terms_accepted_at, email) VALUES ($1, $2, $3, $4, $5, $3, $6)")
        .bind(account.as_bytes().as_slice())
        .bind(method.provider.as_str())
        .bind(rules.now)
        .bind(AiQuotaKey::derive(method.provider, &method.subject).as_bytes().as_slice())
        .bind(rules.terms_version.as_str())
        .bind(email)
        .execute(&mut *connection)
        .await?;
    insert_identity_in(connection, method, account).await?;
    Ok(IdentityEntry::Created(account))
}

async fn insert_identity_in(connection: &mut SqliteConnection, method: &VerifiedMethod, account: AccountId) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)")
        .bind(method.provider.as_str())
        .bind(&method.subject)
        .bind(account.as_bytes().as_slice())
        .execute(connection)
        .await?;
    Ok(())
}

async fn candidates_in(connection: &mut SqliteConnection, offered: LoginProvider, email: &str) -> Result<Vec<(AccountId, LoginProvider)>, sqlx::Error> {
    let statement = if offered == LoginProvider::Email { FIND_EXTERNAL_CANDIDATES } else { FIND_EMAIL_CANDIDATES };
    let rows = sqlx::query(statement).bind(email.to_ascii_lowercase()).bind(offered.as_str()).fetch_all(connection).await?;
    rows.into_iter()
        .map(|row| {
            let account = account_id(row.get("account_id")).ok_or_else(|| corrupt("identities.account_id"))?;
            let provider = LoginProvider::parse(row.get::<&str, _>("provider")).ok_or_else(|| corrupt("identities.provider"))?;
            Ok((account, provider))
        })
        .collect()
}

pub(super) async fn arrive_in(connection: &mut SqliteConnection, arrival: &Arrival, rules: &SignupRules) -> Result<Arrived, sqlx::Error> {
    if let Some(account) = identity_in(connection, &arrival.method).await? {
        return Ok(Arrived::Account(account));
    }
    if let Some(email) = arrival.email.as_deref()
        && !candidates_in(connection, arrival.method.provider, email).await?.is_empty()
    {
        sqlx::query("INSERT INTO login_offers (offer_hash, provider, subject, email, nickname, return_to, app_handoff, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)")
            .bind(&arrival.offer_hash)
            .bind(arrival.method.provider.as_str())
            .bind(&arrival.method.subject)
            .bind(email)
            .bind(arrival.nickname.as_deref())
            .bind(&arrival.return_to)
            .bind(arrival.app_handoff.as_deref())
            .bind(AppHandoff::ends_by(arrival.app_handoff.as_deref(), rules.now + LOGIN_OFFER_SECONDS))
            .execute(&mut *connection)
            .await?;
        return Ok(Arrived::Offered);
    }
    Ok(enter_identity_in(connection, &arrival.method, rules).await?.into())
}

fn offer_from(row: sqlx::sqlite::SqliteRow) -> Result<LoginOffer, sqlx::Error> {
    let provider = LoginProvider::parse(row.get::<&str, _>("provider")).ok_or_else(|| corrupt("login_offers.provider"))?;
    Ok(LoginOffer {
        method: VerifiedMethod { provider, subject: row.get("subject") },
        email: row.get("email"),
        nickname: row.get("nickname"),
        return_to: row.get("return_to"),
        app_handoff: row.get("app_handoff"),
        candidates: Vec::new(),
    })
}

async fn offer_in(connection: &mut SqliteConnection, offer_hash: &[u8], now: i64) -> Result<Option<LoginOffer>, sqlx::Error> {
    let Some(row) = sqlx::query(FIND_OFFER).bind(offer_hash).bind(now).fetch_optional(&mut *connection).await? else { return Ok(None) };
    let mut offer = offer_from(row)?;
    offer.candidates = candidates_in(connection, offer.method.provider, &offer.email).await?;
    Ok((!offer.candidates.is_empty()).then_some(offer))
}

async fn delete_offer_in(connection: &mut SqliteConnection, offer_hash: &[u8]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM login_offers WHERE offer_hash = $1").bind(offer_hash).execute(connection).await?;
    Ok(())
}

pub(super) async fn link_in(connection: &mut SqliteConnection, method: &VerifiedMethod, offer_hash: &[u8], now: i64) -> Result<Linking, sqlx::Error> {
    let Some(offer) = offer_in(connection, offer_hash, now).await? else { return Ok(Linking::OfferGone) };
    if identity_in(connection, &offer.method).await?.is_some() {
        return Ok(Linking::OfferGone);
    }
    let found = identity_in(connection, method).await?;
    let Some(account) = found.filter(|account| offer.candidates.iter().any(|(candidate, _)| candidate == account)) else { return Ok(Linking::OtherAccount) };
    insert_identity_in(connection, &offer.method, account).await?;
    delete_offer_in(connection, offer_hash).await?;
    Ok(Linking::Linked(account))
}

impl SqliteStore {
    pub(crate) async fn arrive(&self, arrival: Arrival, rules: SignupRules) -> Result<Arrived, sqlx::Error> {
        let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND_IDENTITY).bind(arrival.method.provider.as_str()).bind(&arrival.method.subject).fetch_optional(&self.readers).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(Arrived::Account(account));
        }
        self.synced(move |connection| Box::pin(async move { Ok(Verdict::Commit(arrive_in(connection, &arrival, &rules).await?)) })).await
    }

    pub(crate) async fn link_offer(&self, method: VerifiedMethod, offer_hash: Vec<u8>, now: i64) -> Result<Linking, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                Ok(match link_in(connection, &method, &offer_hash, now).await? {
                    Linking::Linked(account) => Verdict::CommitAndForget(Linking::Linked(account), Forget::Account(account)),
                    refused @ (Linking::OfferGone | Linking::OtherAccount) => Verdict::Commit(refused),
                })
            })
        })
        .await
    }

    pub(crate) async fn login_offer(&self, offer_hash: &[u8], now: i64) -> Result<Option<LoginOffer>, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        offer_in(&mut connection, offer_hash, now).await
    }

    pub(crate) async fn accept_offer_as_new_account(&self, offer_hash: Vec<u8>, rules: SignupRules) -> Result<Option<(LoginOffer, Arrived)>, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let Some(offer) = offer_in(connection, &offer_hash, rules.now).await? else { return Ok(Verdict::Rollback(None)) };
                let entry = enter_identity_in(connection, &offer.method, &rules).await?;
                if let IdentityEntry::Paused | IdentityEntry::Full = entry {
                    return Ok(Verdict::Rollback(Some((offer, entry.into()))));
                }
                if let IdentityEntry::Created(account) = entry
                    && offer.method.provider != LoginProvider::Email
                {
                    sqlx::query("UPDATE accounts SET nickname = $2, email = $3 WHERE id = $1").bind(account.as_bytes().as_slice()).bind(offer.nickname.as_deref()).bind(&offer.email).execute(&mut *connection).await?;
                }
                delete_offer_in(connection, &offer_hash).await?;
                Ok(Verdict::Commit(Some((offer, entry.into()))))
            })
        })
        .await
    }
}
