use super::key_owner::{KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerPrior, KeyOwnerRequest, KeyOwnerTransition, key_owner_stale};
use super::order_intents::window_start;
use super::sqlite::{SqliteStore, account_id};
use super::sqlite_writer::Verdict;
use contract::Broker;
use contract::key_owner::{KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace, KeyOwnerView};
use contract::ticket::AccountId;
use sqlx::{Row, SqliteConnection};

fn decode_error(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(message.into())
}

fn account_of(bytes: Vec<u8>) -> Result<AccountId, sqlx::Error> {
    account_id(bytes).ok_or_else(|| decode_error("키 주인 계정 길이가 16바이트가 아니다"))
}

fn place_of(text: &str) -> Result<KeyOwnerPlace, sqlx::Error> {
    KeyOwnerPlace::parse(text).ok_or_else(|| decode_error("키 주인 자리 값을 알 수 없다"))
}

fn broker_of(wire: i64) -> Result<Broker, sqlx::Error> {
    contract::broker_profile::BROKER_PROFILES.iter().find(|profile| i64::from(profile.wire) == wire).map(|profile| profile.broker).ok_or_else(|| decode_error("키 주인 증권사 값을 알 수 없다"))
}

async fn claim_in(connection: &mut SqliteConnection, request: KeyOwnerRequest, now_ms: i64) -> Result<Verdict<KeyOwnerClaimOutcome>, sqlx::Error> {
    let broker = i64::from(request.broker.wire());
    let held = sqlx::query("SELECT account_id, place, holder, claimed_at_ms, beat_at_ms FROM key_owners WHERE broker = $1 AND key_fingerprint = $2")
        .bind(broker)
        .bind(request.key_fingerprint.as_str())
        .fetch_optional(&mut *connection)
        .await?;
    let (transition, claimed_at_ms) = match held {
        None => (KeyOwnerTransition::Opened, now_ms),
        Some(row) => {
            let account = account_of(row.get("account_id"))?;
            let place = place_of(row.get::<&str, _>("place"))?;
            let same_account = account == request.account;
            if same_account && row.get::<&str, _>("holder") == request.holder.as_str() {
                (KeyOwnerTransition::Refreshed, row.get("claimed_at_ms"))
            } else {
                let stale = key_owner_stale(row.get("beat_at_ms"), now_ms);
                if !(stale || request.takeover && same_account) {
                    return Ok(Verdict::Rollback(KeyOwnerClaimOutcome::Held { account, place, since_ms: row.get("claimed_at_ms") }));
                }
                (KeyOwnerTransition::Replaced(KeyOwnerPrior { account, place, stale }), now_ms)
            }
        }
    };
    sqlx::query("INSERT INTO key_owners (broker, key_fingerprint, account_id, place, holder, device_fingerprint, claimed_at_ms, beat_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (broker, key_fingerprint) DO UPDATE SET account_id = EXCLUDED.account_id, place = EXCLUDED.place, holder = EXCLUDED.holder, device_fingerprint = EXCLUDED.device_fingerprint, claimed_at_ms = EXCLUDED.claimed_at_ms, beat_at_ms = EXCLUDED.beat_at_ms")
        .bind(broker)
        .bind(request.key_fingerprint.as_str())
        .bind(request.account.as_bytes().as_slice())
        .bind(request.place.label())
        .bind(request.holder.as_str())
        .bind(request.device_key.map(|key| key.to_base64url()))
        .bind(claimed_at_ms)
        .bind(now_ms)
        .execute(&mut *connection)
        .await?;
    Ok(Verdict::Commit(KeyOwnerClaimOutcome::Owned(transition)))
}

enum Beat {
    Current { order_version: i64, expired_open: bool },
    TakenOver,
    NotOwner,
}

impl SqliteStore {
    pub async fn claim_key_owner(&self, request: KeyOwnerRequest, now_ms: i64) -> Result<KeyOwnerClaimOutcome, sqlx::Error> {
        self.synced(move |connection| Box::pin(claim_in(connection, request, now_ms))).await
    }

    pub async fn beat_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder, now_ms: i64) -> Result<KeyOwnerBeatOutcome, sqlx::Error> {
        let (fingerprint, holder) = (key_fingerprint.as_str().to_owned(), holder.as_str().to_owned());
        let beat = self
            .relaxed(move |connection| {
                Box::pin(async move {
                    let owner = account.as_bytes().as_slice();
                    let beaten = sqlx::query("UPDATE key_owners SET beat_at_ms = $1 WHERE broker = $2 AND key_fingerprint = $3 AND account_id = $4 AND holder = $5")
                        .bind(now_ms)
                        .bind(i64::from(broker.wire()))
                        .bind(&fingerprint)
                        .bind(owner)
                        .bind(&holder)
                        .execute(&mut *connection)
                        .await?
                        .rows_affected();
                    if beaten == 1 {
                        let (order_version, expired_open): (i64, bool) = sqlx::query_as("SELECT order_version, EXISTS (SELECT 1 FROM order_intents WHERE account_id = $1 AND result IS NULL AND kind = 'place' AND NOT lapsed AND at_ms < $2) FROM accounts WHERE id = $1")
                            .bind(owner)
                            .bind(window_start(now_ms))
                            .fetch_one(&mut *connection)
                            .await?;
                        return Ok(Verdict::Commit(Beat::Current { order_version, expired_open }));
                    }
                    let held: Option<String> = sqlx::query_scalar("SELECT holder FROM key_owners WHERE broker = $1 AND key_fingerprint = $2 AND account_id = $3")
                        .bind(i64::from(broker.wire()))
                        .bind(&fingerprint)
                        .bind(owner)
                        .fetch_optional(&mut *connection)
                        .await?;
                    Ok(Verdict::Commit(if held.is_some() { Beat::TakenOver } else { Beat::NotOwner }))
                })
            })
            .await?;
        Ok(match beat {
            Beat::Current { order_version, expired_open } => {
                let order_version = if expired_open { self.lapse_order_ledger(account, now_ms).await? } else { order_version };
                KeyOwnerBeatOutcome::Beat { order_version }
            }
            Beat::TakenOver => KeyOwnerBeatOutcome::TakenOver,
            Beat::NotOwner => KeyOwnerBeatOutcome::NotOwner,
        })
    }

    pub async fn release_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder) -> Result<Option<KeyOwnerPlace>, sqlx::Error> {
        let (fingerprint, holder) = (key_fingerprint.as_str().to_owned(), holder.as_str().to_owned());
        self.synced(move |connection| {
            Box::pin(async move {
                let place: Option<String> = sqlx::query_scalar("DELETE FROM key_owners WHERE broker = $1 AND key_fingerprint = $2 AND account_id = $3 AND holder = $4 RETURNING place")
                    .bind(i64::from(broker.wire()))
                    .bind(fingerprint)
                    .bind(account.as_bytes().as_slice())
                    .bind(holder)
                    .fetch_optional(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(place.as_deref().map(place_of).transpose()?))
            })
        })
        .await
    }

    pub async fn key_owners(&self, account: AccountId) -> Result<Vec<KeyOwnerView>, sqlx::Error> {
        let rows = sqlx::query("SELECT broker, key_fingerprint, place, claimed_at_ms, beat_at_ms FROM key_owners WHERE account_id = $1 ORDER BY broker, key_fingerprint")
            .bind(account.as_bytes().as_slice())
            .fetch_all(&self.readers)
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
        sqlx::query_scalar("SELECT COUNT(*) FROM key_owners WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&self.readers).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broker_of_round_trips_every_broker_including_toss_and_rejects_unknown_wires() {
        for broker in [Broker::Kiwoom, Broker::Kis, Broker::Toss] {
            assert_eq!(broker_of(i64::from(broker.wire())).unwrap(), broker);
        }
        assert!(broker_of(0).is_err());
        assert!(broker_of(4).is_err());
    }
}
