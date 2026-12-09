use super::order_intents::{NewOrderIntent, OrderDiagnosticOutcome, OrderIntentOutcome, OrderLedgerRead, OrderResultOutcome, OrderSendStartOutcome, Settlement, answer_left_ms, answer_overdue_before, command_text, diagnostics_with, needs_fence, push_claimed, result_text, window_start};
use super::audit_sqlite::append_audit_in;
use super::sqlite::SqliteStore;
use super::sqlite_writer::Verdict;
use contract::audit::{AuditEvent, OrderAuditOrigin, OrderAuditResult, OrderIntentKind};
use contract::device::DeviceKeyFingerprint;
use contract::gateway::IdempotencyKey;
use contract::order_diagnostic::OrderDiagnostic;
use contract::orders_user::{OrderIntentOpen, OrderLedgerResult};
use contract::ticket::AccountId;
use sqlx::{Row, SqliteConnection};

const INSERT_INTENT: &str = "INSERT INTO order_intents (account_id, idempotency_key, broker, broker_account, command, origin, at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)";

const MIRROR_INTENT: &str = "INSERT INTO order_intents (account_id, idempotency_key, broker, broker_account, command, origin, at_ms, send_started_at_ms)
    SELECT $1, $2, $3, $4, $5, $6, $7, $7 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1)
    ON CONFLICT (account_id, idempotency_key) DO NOTHING";

const BUMP_VERSION: &str = "UPDATE accounts SET order_version = order_version + 1 WHERE id = $1";

const LAPSE: &str = "UPDATE order_intents SET lapsed = TRUE WHERE account_id = $1 AND result IS NULL AND kind = 'place' AND NOT lapsed AND at_ms < $2";

const MARK_SEND_STARTED: &str = "UPDATE order_intents SET send_started_at_ms = $3
    WHERE account_id = $1 AND idempotency_key = $2 AND result IS NULL AND NOT lapsed AND at_ms >= $4 AND send_started_at_ms IS NULL";

const MARK_UNKNOWN_REPORTED: &str = "UPDATE order_intents SET unknown_reported = TRUE
    WHERE account_id = $1 AND idempotency_key = $2 AND result IS NULL AND kind = 'place' AND NOT lapsed AND NOT unknown_reported";

const HELD_DIAGNOSTICS: &str = "SELECT diagnostics FROM order_intents WHERE account_id = $1 AND idempotency_key = $2";

const KEEP_DIAGNOSTICS: &str = "UPDATE order_intents SET diagnostics = $3 WHERE account_id = $1 AND idempotency_key = $2";

const OPEN_FOR_SEND: &str = "SELECT result IS NULL AND NOT lapsed AND at_ms >= $3 FROM order_intents WHERE account_id = $1 AND idempotency_key = $2";

const LEDGER: &str = "SELECT a.order_version, i.origin, i.idempotency_key, i.command, i.at_ms, i.result, i.settled_at_ms, i.send_started_at_ms, i.unknown_reported
    FROM accounts a
    LEFT JOIN order_intents i ON i.account_id = a.id
        AND ((i.result IS NULL AND i.kind = 'place' AND NOT i.lapsed) OR (i.result IS NOT NULL AND (i.settled_at_ms >= $2 OR i.idempotency_key IN (SELECT value FROM json_each($3)))))
    WHERE a.id = $1
    ORDER BY i.at_ms, i.idempotency_key";

fn encode_error(error: serde_json::Error) -> sqlx::Error {
    sqlx::Error::Encode(Box::new(error))
}

fn decode_error(message: String) -> sqlx::Error {
    sqlx::Error::Decode(message.into())
}

fn parse_result(text: &str) -> Result<OrderAuditResult, sqlx::Error> {
    serde_json::from_str(text).map_err(|error| decode_error(format!("주문 결과를 읽을 수 없다: {error}")))
}

fn parse_kind(text: &str) -> Result<OrderIntentKind, sqlx::Error> {
    OrderIntentKind::parse(text).ok_or_else(|| decode_error(format!("알 수 없는 주문 종류: {text}")))
}

async fn lapse_in(connection: &mut SqliteConnection, owner: &[u8], now_ms: i64) -> Result<(), sqlx::Error> {
    let expired = sqlx::query(LAPSE).bind(owner).bind(window_start(now_ms)).execute(&mut *connection).await?;
    if expired.rows_affected() > 0 {
        sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
    }
    Ok(())
}

struct LedgerRows {
    read: OrderLedgerRead,
    expired_open: bool,
}

async fn ledger_in(executor: impl sqlx::SqliteExecutor<'_>, owner: &[u8], asked: &[String], now_ms: i64) -> Result<LedgerRows, sqlx::Error> {
    let since_ms = window_start(now_ms);
    let asked_keys = serde_json::to_string(asked).map_err(encode_error)?;
    let rows = sqlx::query(LEDGER).bind(owner).bind(since_ms).bind(asked_keys).fetch_all(executor).await?;
    let mut read = OrderLedgerRead::default();
    let mut expired_open = false;
    let mut settled = Vec::new();
    for row in rows {
        read.snapshot.version = row.try_get("order_version")?;
        let Some(key) = row.try_get::<Option<String>, _>("idempotency_key")? else { continue };
        let idempotency_key = IdempotencyKey::parse(&key).map_err(|_| decode_error(format!("주문 멱등 키 모양이 맞지 않는다: {key}")))?;
        if let Some(result) = row.try_get::<Option<String>, _>("result")? {
            let result = parse_result(&result)?;
            if let Some(settled_at_ms) = row.try_get::<Option<i64>, _>("settled_at_ms")?.filter(|at| *at >= since_ms) {
                settled.push((settled_at_ms, key.clone(), result.clone()));
            }
            if asked.contains(&key) {
                read.results.push(OrderLedgerResult { idempotency_key, result });
            }
            continue;
        }
        let at_ms: i64 = row.try_get("at_ms")?;
        if at_ms < since_ms {
            expired_open = true;
            continue;
        }
        let origin: String = row.try_get("origin")?;
        let command: String = row.try_get("command")?;
        read.snapshot.open.push(OrderIntentOpen {
            origin: OrderAuditOrigin::parse(&origin).ok_or_else(|| decode_error(format!("알 수 없는 주문 출처: {origin}")))?,
            idempotency_key,
            command: serde_json::from_str(&command).map_err(|error| decode_error(format!("주문 명령을 읽을 수 없다: {error}")))?,
            at_ms,
            send_started: row.try_get::<Option<i64>, _>("send_started_at_ms")?.is_some(),
            unknown_reported: row.try_get("unknown_reported")?,
            answer_left_ms: Some(answer_left_ms(at_ms, now_ms)),
        });
    }
    settled.sort_by(|(a_at, a_key, _), (b_at, b_key, _)| (a_at, a_key).cmp(&(b_at, b_key)));
    for (_, _, result) in &settled {
        push_claimed(&mut read.snapshot.claimed, result);
    }
    Ok(LedgerRows { read, expired_open })
}

async fn intent_row_in(connection: &mut SqliteConnection, owner: &[u8], key: &IdempotencyKey) -> Result<Option<(OrderIntentKind, Option<OrderAuditResult>)>, sqlx::Error> {
    let row: Option<(Option<String>, String)> =
        sqlx::query_as("SELECT result, kind FROM order_intents WHERE account_id = $1 AND idempotency_key = $2").bind(owner).bind(key.as_str()).fetch_optional(&mut *connection).await?;
    let Some((settled, kind)) = row else { return Ok(None) };
    Ok(Some((parse_kind(&kind)?, settled.as_deref().map(parse_result).transpose()?)))
}

async fn settle_row_in(connection: &mut SqliteConnection, owner: &[u8], key: &IdempotencyKey, result: &OrderAuditResult, at_ms: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE order_intents SET result = $1, settled_at_ms = $2 WHERE account_id = $3 AND idempotency_key = $4").bind(result_text(result)).bind(at_ms).bind(owner).bind(key.as_str()).execute(&mut *connection).await?;
    sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
    Ok(())
}

async fn mark_unknown_reported_in(connection: &mut SqliteConnection, owner: &[u8], key: &IdempotencyKey) -> Result<(), sqlx::Error> {
    let marked = sqlx::query(MARK_UNKNOWN_REPORTED).bind(owner).bind(key.as_str()).execute(&mut *connection).await?;
    if marked.rows_affected() == 1 {
        sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
    }
    Ok(())
}

async fn settle_in(connection: &mut SqliteConnection, owner: &[u8], key: &IdempotencyKey, result: &OrderAuditResult, at_ms: i64) -> Result<Option<Settlement>, sqlx::Error> {
    let Some((kind, settled)) = intent_row_in(connection, owner, key).await? else { return Ok(None) };
    let settlement = Settlement::of(kind, settled.as_ref(), result);
    if settlement.writes() {
        settle_row_in(connection, owner, key, result, at_ms).await?;
    } else if settlement == Settlement::StayOpen {
        mark_unknown_reported_in(connection, owner, key).await?;
    }
    Ok(Some(settlement))
}

async fn prune_in(connection: &mut SqliteConnection, owner: &[u8], at_ms: i64) -> Result<(), sqlx::Error> {
    lapse_in(connection, owner, at_ms).await?;
    sqlx::query("DELETE FROM order_intents WHERE account_id = $1 AND COALESCE(settled_at_ms, at_ms) < $2").bind(owner).bind(window_start(at_ms)).execute(&mut *connection).await?;
    Ok(())
}

async fn record_intent_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> Result<Verdict<OrderIntentOutcome>, sqlx::Error> {
    prune_in(connection, account.as_bytes().as_slice(), at_ms).await?;
    Ok(Verdict::Commit(judge_intent_in(connection, account, device_key, intent, at_ms).await?))
}

async fn record_intents_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intents: Vec<NewOrderIntent>, at_ms: i64) -> Result<Verdict<Vec<OrderIntentOutcome>>, sqlx::Error> {
    prune_in(connection, account.as_bytes().as_slice(), at_ms).await?;
    let mut outcomes = Vec::with_capacity(intents.len());
    for intent in intents {
        outcomes.push(judge_intent_in(connection, account, device_key, intent, at_ms).await?);
    }
    Ok(Verdict::Commit(outcomes))
}

async fn judge_intent_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> Result<OrderIntentOutcome, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let command = command_text(&intent.command);
    let existing: Option<String> = sqlx::query_scalar("SELECT command FROM order_intents WHERE account_id = $1 AND idempotency_key = $2").bind(owner).bind(intent.key.as_str()).fetch_optional(&mut *connection).await?;
    if let Some(existing) = existing {
        return Ok(if existing == command { OrderIntentOutcome::Duplicate } else { OrderIntentOutcome::Conflict });
    }
    let target = intent.command.target();
    let broker = i64::from(target.broker.wire());
    if needs_fence(OrderIntentKind::of(&intent.command)) {
        let blocked: Option<i64> = sqlx::query_scalar("SELECT 1 FROM order_intents WHERE account_id = $1 AND broker = $2 AND broker_account = $3 AND result IS NULL AND kind = 'place' AND NOT lapsed AND (unknown_reported OR at_ms <= $4) LIMIT 1")
            .bind(owner)
            .bind(broker)
            .bind(target.broker_account.as_str())
            .bind(answer_overdue_before(at_ms))
            .fetch_optional(&mut *connection)
            .await?;
        if blocked.is_some() {
            return Ok(OrderIntentOutcome::UnknownPending);
        }
    }
    sqlx::query(INSERT_INTENT).bind(owner).bind(intent.key.as_str()).bind(broker).bind(target.broker_account.as_str()).bind(&command).bind(intent.origin.label()).bind(at_ms).execute(&mut *connection).await?;
    sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
    let event = AuditEvent::UserOrderIntent { origin: intent.origin, idempotency_key: intent.key, command: intent.command };
    append_audit_in(connection, account, at_ms, device_key, event).await?;
    Ok(OrderIntentOutcome::Recorded)
}

async fn record_result_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> Result<Verdict<OrderResultOutcome>, sqlx::Error> {
    lapse_in(connection, account.as_bytes().as_slice(), at_ms).await?;
    Ok(Verdict::Commit(judge_result_in(connection, account, device_key, key, result, at_ms).await?))
}

async fn record_results_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, results: Vec<(IdempotencyKey, OrderAuditResult)>, at_ms: i64) -> Result<Verdict<Vec<OrderResultOutcome>>, sqlx::Error> {
    lapse_in(connection, account.as_bytes().as_slice(), at_ms).await?;
    let mut outcomes = Vec::with_capacity(results.len());
    for (key, result) in results {
        outcomes.push(judge_result_in(connection, account, device_key, key, result, at_ms).await?);
    }
    Ok(Verdict::Commit(outcomes))
}

async fn judge_result_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> Result<OrderResultOutcome, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let outcome = match settle_in(connection, owner, &key, &result, at_ms).await? {
        None => OrderResultOutcome::NotFound,
        Some(Settlement::Same) => OrderResultOutcome::Recorded,
        Some(Settlement::Conflict) => OrderResultOutcome::Conflict,
        Some(Settlement::Close | Settlement::Replace | Settlement::StayOpen) => {
            append_audit_in(connection, account, at_ms, device_key, AuditEvent::OrderResult { idempotency_key: key, result }).await?;
            OrderResultOutcome::Recorded
        }
    };
    Ok(outcome)
}

async fn record_diagnostic_in(connection: &mut SqliteConnection, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: IdempotencyKey, diagnostic: OrderDiagnostic, at_ms: i64) -> Result<Verdict<OrderDiagnosticOutcome>, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let held: Option<String> = sqlx::query_scalar(HELD_DIAGNOSTICS).bind(owner).bind(key.as_str()).fetch_optional(&mut *connection).await?;
    let Some(held) = held else { return Ok(Verdict::Commit(OrderDiagnosticOutcome::NotFound)) };
    let Some(kept) = diagnostics_with(&held, diagnostic).map_err(encode_error)? else { return Ok(Verdict::Commit(OrderDiagnosticOutcome::Repeated)) };
    sqlx::query(KEEP_DIAGNOSTICS).bind(owner).bind(key.as_str()).bind(kept).execute(&mut *connection).await?;
    append_audit_in(connection, account, at_ms, device_key, AuditEvent::OrderDiagnostic { idempotency_key: key, diagnostic }).await?;
    Ok(Verdict::Commit(OrderDiagnosticOutcome::Recorded))
}

async fn mark_send_started_in(connection: &mut SqliteConnection, account: AccountId, key: IdempotencyKey, at_ms: i64) -> Result<Verdict<OrderSendStartOutcome>, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let since_ms = window_start(at_ms);
    lapse_in(connection, owner, at_ms).await?;
    let marked = sqlx::query(MARK_SEND_STARTED).bind(owner).bind(key.as_str()).bind(at_ms).bind(since_ms).execute(&mut *connection).await?;
    let outcome = if marked.rows_affected() == 1 {
        sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
        OrderSendStartOutcome::Marked
    } else {
        match sqlx::query_scalar::<_, bool>(OPEN_FOR_SEND).bind(owner).bind(key.as_str()).bind(since_ms).fetch_optional(&mut *connection).await? {
            None => OrderSendStartOutcome::NotFound,
            Some(true) => OrderSendStartOutcome::Marked,
            Some(false) => OrderSendStartOutcome::Closed,
        }
    };
    Ok(Verdict::Commit(outcome))
}

impl SqliteStore {
    pub async fn record_order_intent(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> Result<OrderIntentOutcome, sqlx::Error> {
        self.synced(move |connection| Box::pin(record_intent_in(connection, account, device_key, intent, at_ms))).await
    }

    pub async fn record_order_result(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> Result<OrderResultOutcome, sqlx::Error> {
        let key = key.clone();
        self.synced(move |connection| Box::pin(record_result_in(connection, account, device_key, key, result, at_ms))).await
    }

    pub(super) async fn record_order_intents(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intents: Vec<NewOrderIntent>, at_ms: i64) -> Result<Vec<OrderIntentOutcome>, sqlx::Error> {
        self.synced(move |connection| Box::pin(record_intents_in(connection, account, device_key, intents, at_ms))).await
    }

    pub(super) async fn record_order_results(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, results: Vec<(IdempotencyKey, OrderAuditResult)>, at_ms: i64) -> Result<Vec<OrderResultOutcome>, sqlx::Error> {
        self.synced(move |connection| Box::pin(record_results_in(connection, account, device_key, results, at_ms))).await
    }

    pub async fn mark_order_send_started(&self, account: AccountId, key: &IdempotencyKey, at_ms: i64) -> Result<OrderSendStartOutcome, sqlx::Error> {
        let key = key.clone();
        self.synced(move |connection| Box::pin(mark_send_started_in(connection, account, key, at_ms))).await
    }

    pub async fn record_order_diagnostic(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, diagnostic: OrderDiagnostic, at_ms: i64) -> Result<OrderDiagnosticOutcome, sqlx::Error> {
        let key = key.clone();
        self.synced(move |connection| Box::pin(record_diagnostic_in(connection, account, device_key, key, diagnostic, at_ms))).await
    }

    pub async fn record_gateway_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                lapse_in(connection, account.as_bytes().as_slice(), at_ms).await?;
                mirror_gateway_order_event_in(connection, account, at_ms, &event).await?;
                append_audit_in(connection, account, at_ms, device_key, event).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn order_ledger(&self, account: AccountId, asked: &[IdempotencyKey], now_ms: i64) -> Result<OrderLedgerRead, sqlx::Error> {
        let asked: Vec<String> = asked.iter().map(|key| key.as_str().to_owned()).collect();
        let rows = ledger_in(&self.readers, account.as_bytes().as_slice(), &asked, now_ms).await?;
        if !rows.expired_open {
            return Ok(rows.read);
        }
        self.synced(move |connection| {
            Box::pin(async move {
                let owner = account.as_bytes().as_slice();
                lapse_in(connection, owner, now_ms).await?;
                Ok(Verdict::Commit(ledger_in(&mut *connection, owner, &asked, now_ms).await?.read))
            })
        })
        .await
    }

    pub(super) async fn lapse_order_ledger(&self, account: AccountId, now_ms: i64) -> Result<i64, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let owner = account.as_bytes().as_slice();
                lapse_in(connection, owner, now_ms).await?;
                Ok(Verdict::Commit(sqlx::query_scalar("SELECT order_version FROM accounts WHERE id = $1").bind(owner).fetch_one(&mut *connection).await?))
            })
        })
        .await
    }

    pub async fn open_order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE account_id = $1 AND result IS NULL").bind(account.as_bytes().as_slice()).fetch_one(&self.readers).await
    }

    pub async fn order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&self.readers).await
    }
}

async fn mirror_gateway_order_event_in(connection: &mut SqliteConnection, account: AccountId, at_ms: i64, event: &AuditEvent) -> Result<(), sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    match event {
        AuditEvent::OrderIntent { idempotency_key, command } => {
            let target = command.target();
            let inserted = sqlx::query(MIRROR_INTENT)
                .bind(owner)
                .bind(idempotency_key.as_str())
                .bind(i64::from(target.broker.wire()))
                .bind(target.broker_account.as_str())
                .bind(command_text(command))
                .bind(OrderAuditOrigin::Gateway.label())
                .bind(at_ms)
                .execute(&mut *connection)
                .await?;
            if inserted.rows_affected() == 1 {
                sqlx::query(BUMP_VERSION).bind(owner).execute(&mut *connection).await?;
            }
        }
        AuditEvent::OrderResult { idempotency_key, result } => {
            settle_in(connection, owner, idempotency_key, result, at_ms).await?;
        }
        _ => {}
    }
    Ok(())
}
