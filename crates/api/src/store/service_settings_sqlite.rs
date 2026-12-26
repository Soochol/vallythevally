use super::audit_sqlite::append_audit_in;
use super::sqlite::{SqliteStore, corrupt, decode_error};
use super::sqlite_writer::Verdict;
use super::{SignupGate, SignupSettings};
use contract::audit::AuditEvent;
use contract::device::DeviceKeyFingerprint;
use contract::ops::{OpsAssistCalls, OpsAssistChange, OpsAssistSettings, OpsFeedLimits, OpsMailLimit, OpsRealtimeLimits, OpsSignup, VisitorAccess};
use contract::ticket::AccountId;
use sqlx::SqliteConnection;
use std::sync::{Arc, PoisonError, RwLock};

#[derive(Debug, Clone, Copy, Default)]
pub struct SignupSettingsChange {
    pub gate: Option<SignupGate>,
    pub max_accounts: Option<Option<u32>>,
}

impl SignupSettingsChange {
    fn applied_to(self, current: SignupSettings) -> SignupSettings {
        SignupSettings { gate: self.gate.unwrap_or(current.gate), max_accounts: self.max_accounts.unwrap_or(current.max_accounts) }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AssistOverride {
    pub enabled: Option<bool>,
    pub daily_budget_micros: Option<i64>,
}

impl AssistOverride {
    pub(crate) fn over(self, configured: OpsAssistSettings) -> OpsAssistSettings {
        OpsAssistSettings {
            enabled: configured.enabled && self.enabled.unwrap_or(true),
            daily_budget_micros: self.daily_budget_micros.unwrap_or(configured.daily_budget_micros),
        }
    }

    fn changed_by(self, change: OpsAssistChange) -> AssistOverride {
        AssistOverride { enabled: change.enabled.or(self.enabled), daily_budget_micros: change.daily_budget_micros.or(self.daily_budget_micros) }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SettingsEditor {
    pub account: AccountId,
    pub device_key: Option<DeviceKeyFingerprint>,
}

#[derive(Clone, Default)]
pub(super) struct VisitorAccessCell(Arc<RwLock<Option<VisitorAccess>>>);

impl VisitorAccessCell {
    pub(super) fn get(&self) -> Option<VisitorAccess> {
        *self.0.read().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn set(&self, access: Option<VisitorAccess>) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = access;
    }
}

pub(super) async fn signup_settings_in(connection: &mut SqliteConnection) -> Result<SignupSettings, sqlx::Error> {
    let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    let Some((signup, max_accounts)) = row else { return Ok(SignupSettings::default()) };
    Ok(SignupSettings {
        gate: SignupGate::parse(&signup).ok_or_else(|| corrupt("service_settings.signup"))?,
        max_accounts: max_accounts.map(u32::try_from).transpose().map_err(decode_error)?,
    })
}

pub(super) async fn visitor_access_in(connection: &mut SqliteConnection) -> Result<Option<VisitorAccess>, sqlx::Error> {
    let stored: Option<Option<String>> = sqlx::query_scalar("SELECT visitor_access FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    stored.flatten().map(|text| VisitorAccess::parse(&text).ok_or_else(|| corrupt("service_settings.visitor_access"))).transpose()
}

async fn realtime_limits_in(connection: &mut SqliteConnection) -> Result<Option<OpsRealtimeLimits>, sqlx::Error> {
    let row: Option<(Option<i64>, Option<i64>)> = sqlx::query_as("SELECT max_connections, max_visitor_connections FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    let Some((Some(max_connections), Some(max_visitor_connections))) = row else { return Ok(None) };
    Ok(Some(OpsRealtimeLimits {
        max_connections: u32::try_from(max_connections).map_err(decode_error)?,
        max_visitor_connections: u32::try_from(max_visitor_connections).map_err(decode_error)?,
    }))
}

async fn assist_override_in(connection: &mut SqliteConnection) -> Result<AssistOverride, sqlx::Error> {
    let row: Option<(Option<bool>, Option<i64>)> = sqlx::query_as("SELECT assist_enabled, assist_daily_budget_micros FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    Ok(row.map_or_else(AssistOverride::default, |(enabled, daily_budget_micros)| AssistOverride { enabled, daily_budget_micros }))
}

async fn feed_limits_in(connection: &mut SqliteConnection) -> Result<Option<OpsFeedLimits>, sqlx::Error> {
    let row: Option<(Option<u32>, Option<u32>, Option<u32>)> = sqlx::query_as("SELECT visitor_symbols, visitor_connections_per_address, connections_per_account FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    let Some((Some(visitor_symbols), Some(visitor_connections_per_address), Some(connections_per_account))) = row else { return Ok(None) };
    Ok(Some(OpsFeedLimits { visitor_symbols, visitor_connections_per_address, connections_per_account }))
}

async fn assist_calls_in(connection: &mut SqliteConnection) -> Result<Option<OpsAssistCalls>, sqlx::Error> {
    let row: Option<(Option<u32>, Option<u32>)> = sqlx::query_as("SELECT assist_day_calls, assist_month_calls FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    let Some((Some(day_calls), Some(month_calls))) = row else { return Ok(None) };
    Ok(Some(OpsAssistCalls { day_calls, month_calls }))
}

async fn mail_limit_in(connection: &mut SqliteConnection) -> Result<Option<OpsMailLimit>, sqlx::Error> {
    let stored: Option<Option<u32>> = sqlx::query_scalar("SELECT mail_daily_limit FROM service_settings WHERE singleton = 1").fetch_optional(connection).await?;
    Ok(stored.flatten().map(|daily_limit| OpsMailLimit { daily_limit }))
}

async fn write_signup_in(connection: &mut SqliteConnection, settings: SignupSettings, now: i64) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at) VALUES (1, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET signup = EXCLUDED.signup, max_accounts = EXCLUDED.max_accounts, updated_at = EXCLUDED.updated_at")
        .bind(settings.gate.as_str())
        .bind(settings.max_accounts.map(i64::from))
        .bind(now)
        .execute(connection)
        .await?;
    Ok(())
}

async fn record_change_in(connection: &mut SqliteConnection, account: AccountId, now_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
    sqlx::query_scalar::<_, i64>("SELECT 1 FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_one(&mut *connection).await?;
    append_audit_in(connection, account, now_ms, device_key, event).await
}

impl SqliteStore {
    pub fn visitor_access(&self) -> Option<VisitorAccess> {
        self.visitor_access.get()
    }

    pub async fn set_visitor_access(&self, access: VisitorAccess, configured: VisitorAccess, account: AccountId, device_key: Option<DeviceKeyFingerprint>, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = visitor_access_in(connection).await?;
                if stored == Some(access) {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, visitor_access) VALUES (1, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET visitor_access = EXCLUDED.visitor_access, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(access.as_str())
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, account, now_ms, device_key, AuditEvent::VisitorAccessChanged { from: stored.unwrap_or(configured), to: access }).await?;
                Ok(Verdict::CommitAndShow((), access))
            })
        })
        .await
    }

    pub async fn realtime_limits(&self) -> Result<Option<OpsRealtimeLimits>, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        realtime_limits_in(&mut connection).await
    }

    pub async fn set_realtime_limits(&self, limits: OpsRealtimeLimits, configured: OpsRealtimeLimits, editor: SettingsEditor, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = realtime_limits_in(connection).await?;
                if stored == Some(limits) {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, max_connections, max_visitor_connections) VALUES (1, $1, $2, $3, $4) ON CONFLICT (singleton) DO UPDATE SET max_connections = EXCLUDED.max_connections, max_visitor_connections = EXCLUDED.max_visitor_connections, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(i64::from(limits.max_connections))
                    .bind(i64::from(limits.max_visitor_connections))
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, editor.account, now_ms, editor.device_key, AuditEvent::RealtimeLimitsChanged { from: stored.unwrap_or(configured), to: limits }).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn feed_limits(&self) -> Result<Option<OpsFeedLimits>, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        feed_limits_in(&mut connection).await
    }

    pub async fn set_feed_limits(&self, limits: OpsFeedLimits, configured: OpsFeedLimits, editor: SettingsEditor, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = feed_limits_in(connection).await?;
                if stored == Some(limits) {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, visitor_symbols, visitor_connections_per_address, connections_per_account) VALUES (1, $1, $2, $3, $4, $5) ON CONFLICT (singleton) DO UPDATE SET visitor_symbols = EXCLUDED.visitor_symbols, visitor_connections_per_address = EXCLUDED.visitor_connections_per_address, connections_per_account = EXCLUDED.connections_per_account, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(limits.visitor_symbols)
                    .bind(limits.visitor_connections_per_address)
                    .bind(limits.connections_per_account)
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, editor.account, now_ms, editor.device_key, AuditEvent::FeedLimitsChanged { from: stored.unwrap_or(configured), to: limits }).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn assist_calls(&self) -> Result<Option<OpsAssistCalls>, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        assist_calls_in(&mut connection).await
    }

    pub async fn set_assist_calls(&self, calls: OpsAssistCalls, configured: OpsAssistCalls, editor: SettingsEditor, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = assist_calls_in(connection).await?;
                if stored == Some(calls) {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, assist_day_calls, assist_month_calls) VALUES (1, $1, $2, $3, $4) ON CONFLICT (singleton) DO UPDATE SET assist_day_calls = EXCLUDED.assist_day_calls, assist_month_calls = EXCLUDED.assist_month_calls, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(calls.day_calls)
                    .bind(calls.month_calls)
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, editor.account, now_ms, editor.device_key, AuditEvent::AssistCallsChanged { from: stored.unwrap_or(configured), to: calls }).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn mail_limit(&self) -> Result<Option<OpsMailLimit>, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        mail_limit_in(&mut connection).await
    }

    pub async fn set_mail_limit(&self, limit: OpsMailLimit, configured: OpsMailLimit, editor: SettingsEditor, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = mail_limit_in(connection).await?;
                if stored == Some(limit) {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, mail_daily_limit) VALUES (1, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET mail_daily_limit = EXCLUDED.mail_daily_limit, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(limit.daily_limit)
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, editor.account, now_ms, editor.device_key, AuditEvent::MailLimitChanged { from: stored.unwrap_or(configured), to: limit }).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn assist_override(&self) -> Result<AssistOverride, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        assist_override_in(&mut connection).await
    }

    pub async fn change_assist_settings(&self, change: OpsAssistChange, configured: OpsAssistSettings, editor: SettingsEditor, now_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let stored = assist_override_in(connection).await?;
                let next = stored.changed_by(change);
                if stored == next {
                    return Ok(Verdict::Commit(()));
                }
                sqlx::query("INSERT INTO service_settings (singleton, signup, updated_at, assist_enabled, assist_daily_budget_micros) VALUES (1, $1, $2, $3, $4) ON CONFLICT (singleton) DO UPDATE SET assist_enabled = EXCLUDED.assist_enabled, assist_daily_budget_micros = EXCLUDED.assist_daily_budget_micros, updated_at = EXCLUDED.updated_at")
                    .bind(SignupGate::default().as_str())
                    .bind(now_ms.div_euclid(1000))
                    .bind(next.enabled)
                    .bind(next.daily_budget_micros)
                    .execute(&mut *connection)
                    .await?;
                record_change_in(connection, editor.account, now_ms, editor.device_key, AuditEvent::AssistSettingsChanged { from: stored.over(configured), to: next.over(configured) }).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn signup_settings(&self) -> Result<SignupSettings, sqlx::Error> {
        let mut connection = self.readers.acquire().await?;
        signup_settings_in(&mut connection).await
    }

    pub async fn set_signup_settings(&self, settings: SignupSettings, now: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                write_signup_in(connection, settings, now).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn change_signup_settings(&self, change: SignupSettingsChange, configured_max_accounts: u32, refused: impl Fn(SignupSettings) -> bool + Send + 'static, editor: Option<SettingsEditor>, now_ms: i64) -> Result<Option<SignupSettings>, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let current = signup_settings_in(connection).await?;
                let next = change.applied_to(current);
                if refused(next) {
                    return Ok(Verdict::Rollback(None));
                }
                if current == next {
                    return Ok(Verdict::Commit(Some(next)));
                }
                write_signup_in(connection, next, now_ms.div_euclid(1000)).await?;
                if let Some(SettingsEditor { account, device_key }) = editor {
                    let shown = |settings: SignupSettings| OpsSignup { gate: settings.gate, max_accounts: settings.max_accounts.unwrap_or(configured_max_accounts) };
                    record_change_in(connection, account, now_ms, device_key, AuditEvent::SignupChanged { from: shown(current), to: shown(next) }).await?;
                }
                Ok(Verdict::Commit(Some(next)))
            })
        })
        .await
    }
}
