use super::PgStore;
use super::order_intents::window_start;
use super::key_owner::{KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerPrior, KeyOwnerTransition, KeyOwnerRequest, key_owner_stale};
use contract::Broker;
use contract::key_owner::{KEY_OWNER_STALE_AFTER_MS, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace, KeyOwnerView};
use contract::ticket::AccountId;
use sqlx::Row;

const CLAIM_ATTEMPTS: usize = 4;

const CLAIM: &str = "WITH prior AS (
    SELECT account_id, place, holder, beat_at_ms FROM key_owners WHERE broker = $1 AND key_fingerprint = $2
), upsert AS (
    INSERT INTO key_owners AS held (broker, key_fingerprint, account_id, place, holder, device_fingerprint, claimed_at_ms, beat_at_ms)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
    ON CONFLICT (broker, key_fingerprint) DO UPDATE SET
        account_id = EXCLUDED.account_id,
        place = EXCLUDED.place,
        holder = EXCLUDED.holder,
        device_fingerprint = EXCLUDED.device_fingerprint,
        claimed_at_ms = CASE WHEN held.account_id = EXCLUDED.account_id AND held.holder = EXCLUDED.holder THEN held.claimed_at_ms ELSE EXCLUDED.claimed_at_ms END,
        beat_at_ms = EXCLUDED.beat_at_ms
    WHERE (held.account_id = EXCLUDED.account_id AND (held.holder = EXCLUDED.holder OR $8))
        OR held.beat_at_ms < $9
    RETURNING 1 AS claimed
)
SELECT prior.account_id AS prior_account, prior.place AS prior_place, prior.holder AS prior_holder, prior.beat_at_ms AS prior_beat
FROM upsert LEFT JOIN prior ON TRUE";

fn decode_error(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(message.into())
}

fn account_of(bytes: Vec<u8>) -> Result<AccountId, sqlx::Error> {
    bytes.try_into().map(AccountId::from_bytes).map_err(|_| decode_error("키 주인 계정 길이가 16바이트가 아니다"))
}

fn place_of(text: &str) -> Result<KeyOwnerPlace, sqlx::Error> {
    KeyOwnerPlace::parse(text).ok_or_else(|| decode_error("키 주인 자리 값을 알 수 없다"))
}

fn broker_of(wire: i16) -> Result<Broker, sqlx::Error> {
    [Broker::Kiwoom, Broker::Kis].into_iter().find(|broker| i16::from(broker.wire()) == wire).ok_or_else(|| decode_error("키 주인 증권사 값을 알 수 없다"))
}

impl PgStore {
    pub async fn claim_key_owner(&self, request: KeyOwnerRequest, now_ms: i64) -> Result<KeyOwnerClaimOutcome, sqlx::Error> {
        let broker = i16::from(request.broker.wire());
        let device = request.device_key.map(|key| key.to_base64url());
        for _ in 0..CLAIM_ATTEMPTS {
            let claimed = sqlx::query(CLAIM)
                .bind(broker)
                .bind(request.key_fingerprint.as_str())
                .bind(request.account.as_bytes().as_slice())
                .bind(request.place.label())
                .bind(request.holder.as_str())
                .bind(device.as_deref())
                .bind(now_ms)
                .bind(request.takeover)
                .bind(now_ms.saturating_sub(KEY_OWNER_STALE_AFTER_MS))
                .fetch_optional(&self.pool)
                .await?;
            if let Some(row) = claimed {
                return Self::claimed_outcome(&row, &request, now_ms);
            }
            let held = sqlx::query("SELECT account_id, place, claimed_at_ms FROM key_owners WHERE broker = $1 AND key_fingerprint = $2")
                .bind(broker)
                .bind(request.key_fingerprint.as_str())
                .fetch_optional(&self.pool)
                .await?;
            if let Some(row) = held {
                return Ok(KeyOwnerClaimOutcome::Held { account: account_of(row.get("account_id"))?, place: place_of(row.get::<&str, _>("place"))?, since_ms: row.get("claimed_at_ms") });
            }
        }
        Err(sqlx::Error::Protocol("키 주인 표가 claim 도중 계속 바뀌어 결정하지 못했다".into()))
    }

    fn claimed_outcome(row: &sqlx::postgres::PgRow, request: &KeyOwnerRequest, now_ms: i64) -> Result<KeyOwnerClaimOutcome, sqlx::Error> {
        let Some(prior_account) = row.get::<Option<Vec<u8>>, _>("prior_account") else { return Ok(KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Opened)) };
        let prior_account = account_of(prior_account)?;
        let prior_holder: String = row.get("prior_holder");
        if prior_account == request.account && prior_holder == request.holder.as_str() {
            return Ok(KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Refreshed));
        }
        let prior = KeyOwnerPrior { account: prior_account, place: place_of(row.get::<&str, _>("prior_place"))?, stale: key_owner_stale(row.get("prior_beat"), now_ms) };
        Ok(KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Replaced(prior)))
    }

    pub async fn beat_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder, now_ms: i64) -> Result<KeyOwnerBeatOutcome, sqlx::Error> {
        let beat: Option<(Option<i64>, bool)> = sqlx::query_as(
            "UPDATE key_owners SET beat_at_ms = $1 WHERE broker = $2 AND key_fingerprint = $3 AND account_id = $4 AND holder = $5 RETURNING (SELECT order_version FROM accounts WHERE id = $4),
                EXISTS (SELECT 1 FROM order_intents WHERE account_id = $4 AND result IS NULL AND kind = 'place' AND NOT lapsed AND at_ms < $6)",
        )
            .bind(now_ms)
            .bind(i16::from(broker.wire()))
            .bind(key_fingerprint.as_str())
            .bind(account.as_bytes().as_slice())
            .bind(holder.as_str())
            .bind(window_start(now_ms))
            .fetch_optional(&self.pool)
            .await?;
        if let Some((order_version, expired_open)) = beat {
            let order_version = if expired_open { self.lapse_order_ledger(account, now_ms).await? } else { order_version.unwrap_or(0) };
            return Ok(KeyOwnerBeatOutcome::Beat { order_version });
        }
        let held: Option<String> = sqlx::query_scalar("SELECT holder FROM key_owners WHERE broker = $1 AND key_fingerprint = $2 AND account_id = $3")
            .bind(i16::from(broker.wire()))
            .bind(key_fingerprint.as_str())
            .bind(account.as_bytes().as_slice())
            .fetch_optional(&self.pool)
            .await?;
        Ok(if held.is_some() { KeyOwnerBeatOutcome::TakenOver } else { KeyOwnerBeatOutcome::NotOwner })
    }

    pub async fn release_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder) -> Result<Option<KeyOwnerPlace>, sqlx::Error> {
        let place: Option<String> = sqlx::query_scalar("DELETE FROM key_owners WHERE broker = $1 AND key_fingerprint = $2 AND account_id = $3 AND holder = $4 RETURNING place")
            .bind(i16::from(broker.wire()))
            .bind(key_fingerprint.as_str())
            .bind(account.as_bytes().as_slice())
            .bind(holder.as_str())
            .fetch_optional(&self.pool)
            .await?;
        place.as_deref().map(place_of).transpose()
    }

    pub async fn key_owners(&self, account: AccountId) -> Result<Vec<KeyOwnerView>, sqlx::Error> {
        let rows = sqlx::query("SELECT broker, key_fingerprint, place, claimed_at_ms, beat_at_ms FROM key_owners WHERE account_id = $1 ORDER BY broker, key_fingerprint")
            .bind(account.as_bytes().as_slice())
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| {
                Ok(KeyOwnerView {
                    broker: broker_of(row.get("broker"))?,
                    key_fingerprint: KeyOwnerFingerprint::parse(row.get::<&str, _>("key_fingerprint")).map_err(|_| decode_error("키 주인 지문 모양이 맞지 않는다"))?,
                    place: place_of(row.get::<&str, _>("place"))?,
                    since_ms: row.get("claimed_at_ms"),
                    beat_at_ms: row.get("beat_at_ms"),
                })
            })
            .collect()
    }

    pub async fn key_owner_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM key_owners WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&self.pool).await
    }
}
