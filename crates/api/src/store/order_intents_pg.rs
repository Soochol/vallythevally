use super::PgStore;
use super::order_intents::{NewOrderIntent, ORDER_LEDGER_WINDOW_MS, OrderIntentOutcome, OrderResultOutcome, command_text, needs_fence, result_text};
use super::postgres::append_audit_in;
use contract::audit::{AuditEvent, OrderAuditOrigin, OrderAuditResult, OrderIntentKind};
use contract::device::DeviceKeyFingerprint;
use contract::gateway::IdempotencyKey;
use contract::ticket::AccountId;

const INSERT_INTENT: &str = "INSERT INTO order_intents (account_id, idempotency_key, broker, broker_account, command, origin, at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)";

const MIRROR_INTENT: &str = "INSERT INTO order_intents (account_id, idempotency_key, broker, broker_account, command, origin, at_ms)
    SELECT $1, $2, $3, $4, $5, $6, $7 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1)
    ON CONFLICT (account_id, idempotency_key) DO NOTHING";

impl PgStore {
    pub async fn record_order_intent(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> Result<OrderIntentOutcome, sqlx::Error> {
        let owner = account.as_bytes().as_slice();
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE").bind(owner).fetch_optional(&mut *transaction).await?;
        sqlx::query("DELETE FROM order_intents WHERE account_id = $1 AND at_ms < $2").bind(owner).bind(at_ms.saturating_sub(ORDER_LEDGER_WINDOW_MS)).execute(&mut *transaction).await?;
        let command = command_text(&intent.command);
        let existing: Option<String> = sqlx::query_scalar("SELECT command FROM order_intents WHERE account_id = $1 AND idempotency_key = $2").bind(owner).bind(intent.key.as_str()).fetch_optional(&mut *transaction).await?;
        if let Some(existing) = existing {
            transaction.commit().await?;
            return Ok(if existing == command { OrderIntentOutcome::Duplicate } else { OrderIntentOutcome::Conflict });
        }
        let target = intent.command.target();
        let broker = i16::from(target.broker.wire());
        if needs_fence(OrderIntentKind::of(&intent.command)) {
            let blocked: Option<i32> = sqlx::query_scalar(
                "SELECT 1 FROM order_intents WHERE account_id = $1 AND broker = $2 AND broker_account = $3 AND result IS NULL AND kind = 'place' AND at_ms >= $4 LIMIT 1",
            )
                .bind(owner)
                .bind(broker)
                .bind(target.broker_account.as_str())
                .bind(at_ms.saturating_sub(ORDER_LEDGER_WINDOW_MS))
                .fetch_optional(&mut *transaction)
                .await?;
            if blocked.is_some() {
                transaction.commit().await?;
                return Ok(OrderIntentOutcome::UnknownPending);
            }
        }
        sqlx::query(INSERT_INTENT).bind(owner).bind(intent.key.as_str()).bind(broker).bind(target.broker_account.as_str()).bind(&command).bind(intent.origin.label()).bind(at_ms).execute(&mut *transaction).await?;
        let event = AuditEvent::UserOrderIntent { origin: intent.origin, idempotency_key: intent.key, command: intent.command };
        append_audit_in(&mut transaction, account, at_ms, device_key, event).await?;
        transaction.commit().await?;
        Ok(OrderIntentOutcome::Recorded)
    }

    pub async fn record_order_result(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> Result<OrderResultOutcome, sqlx::Error> {
        let owner = account.as_bytes().as_slice();
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE").bind(owner).fetch_optional(&mut *transaction).await?;
        let row: Option<(Option<String>, String)> = sqlx::query_as("SELECT result, kind FROM order_intents WHERE account_id = $1 AND idempotency_key = $2 FOR UPDATE").bind(owner).bind(key.as_str()).fetch_optional(&mut *transaction).await?;
        let Some((settled, raw_kind)) = row else { return Ok(OrderResultOutcome::NotFound) };
        let kind = OrderIntentKind::parse(&raw_kind).ok_or_else(|| sqlx::Error::Decode(format!("알 수 없는 주문 종류: {raw_kind}").into()))?;
        let text = result_text(&result);
        if let Some(settled) = settled {
            return Ok(if settled == text { OrderResultOutcome::Recorded } else { OrderResultOutcome::Conflict });
        }
        if result.settles(kind) {
            sqlx::query("UPDATE order_intents SET result = $1, settled_at_ms = $2 WHERE account_id = $3 AND idempotency_key = $4").bind(&text).bind(at_ms).bind(owner).bind(key.as_str()).execute(&mut *transaction).await?;
        }
        append_audit_in(&mut transaction, account, at_ms, device_key, AuditEvent::OrderResult { idempotency_key: key.clone(), result }).await?;
        transaction.commit().await?;
        Ok(OrderResultOutcome::Recorded)
    }

    pub async fn record_gateway_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE").bind(account.as_bytes().as_slice()).fetch_optional(&mut *transaction).await?;
        mirror_gateway_order_event_in(&mut transaction, account, at_ms, &event).await?;
        append_audit_in(&mut transaction, account, at_ms, device_key, event).await?;
        transaction.commit().await
    }

    pub async fn open_order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE account_id = $1 AND result IS NULL").bind(account.as_bytes().as_slice()).fetch_one(&self.pool).await
    }

    pub async fn order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&self.pool).await
    }
}

async fn mirror_gateway_order_event_in(connection: &mut sqlx::PgConnection, account: AccountId, at_ms: i64, event: &AuditEvent) -> Result<(), sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    match event {
        AuditEvent::OrderIntent { idempotency_key, command } => {
            let target = command.target();
            sqlx::query(MIRROR_INTENT)
                .bind(owner)
                .bind(idempotency_key.as_str())
                .bind(i16::from(target.broker.wire()))
                .bind(target.broker_account.as_str())
                .bind(command_text(command))
                .bind(OrderAuditOrigin::Gateway.label())
                .bind(at_ms)
                .execute(&mut *connection)
                .await?;
        }
        AuditEvent::OrderResult { idempotency_key, result } => {
            let query = match (result.settles(OrderIntentKind::Place), result.settles(OrderIntentKind::Cancel)) {
                (true, true) => Some("UPDATE order_intents SET result = $1, settled_at_ms = $2 WHERE account_id = $3 AND idempotency_key = $4 AND result IS NULL"),
                (false, true) => Some("UPDATE order_intents SET result = $1, settled_at_ms = $2 WHERE account_id = $3 AND idempotency_key = $4 AND result IS NULL AND kind <> 'place'"),
                (false, false) => None,
                (true, false) => Some("UPDATE order_intents SET result = $1, settled_at_ms = $2 WHERE account_id = $3 AND idempotency_key = $4 AND result IS NULL AND kind = 'place'"),
            };
            if let Some(sql) = query {
                sqlx::query(sql).bind(result_text(result)).bind(at_ms).bind(owner).bind(idempotency_key.as_str()).execute(&mut *connection).await?;
            }
        }
        _ => {}
    }
    Ok(())
}
