use super::sqlite::{SqliteStore, active_account_in, decode_error};
use super::sqlite_writer::Verdict;
use contract::ticket::AccountId;
use domain::{KstDate, KstTime};

impl SqliteStore {
    pub async fn record_attendance(&self, account: AccountId, day: KstDate) -> Result<(), sqlx::Error> {
        if self.attendance.contains(account, day) {
            return Ok(());
        }
        let day_number = day.days_since_epoch();
        let recorded = self
            .relaxed(move |connection| {
                Box::pin(async move {
                    let id = account.as_bytes().as_slice();
                    if !active_account_in(connection, id).await? {
                        return Ok(Verdict::Commit(false));
                    }
                    sqlx::query("INSERT INTO account_attendance_days (account_id, day) VALUES ($1, $2) ON CONFLICT (account_id, day) DO NOTHING")
                        .bind(id)
                        .bind(day_number)
                        .execute(&mut *connection)
                        .await?;
                    Ok(Verdict::Commit(true))
                })
            })
            .await?;
        if recorded {
            self.attendance.remember(account, day);
        }
        Ok(())
    }

    pub(super) async fn record_attendance_best_effort(&self, account: AccountId, now_secs: i64) {
        let day = KstTime::from_unix(now_secs).kst_date();
        if let Err(error) = self.record_attendance(account, day).await {
            tracing::warn!(%error, account = %account.to_base64url(), %day, "출석 날짜를 기록하지 못했다");
        }
    }

    pub async fn attendance_days(&self, account: AccountId) -> Result<u64, sqlx::Error> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_attendance_days WHERE account_id = $1")
            .bind(account.as_bytes().as_slice())
            .fetch_one(&self.readers)
            .await?;
        u64::try_from(count).map_err(decode_error)
    }
}
