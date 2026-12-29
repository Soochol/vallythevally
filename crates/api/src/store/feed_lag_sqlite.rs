use super::sqlite::{SqliteStore, decode_error};
use super::sqlite_writer::Verdict;
use super::traffic_sqlite::KEPT_MINUTES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct QuoteLagRow {
    pub minute: i64,
    pub key_name: String,
    pub books: u32,
    pub median_secs: u32,
    pub max_secs: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ProbeMinute {
    pub slowest_ms: Option<u32>,
    pub lost: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct NetworkMinute {
    pub minute: i64,
    pub gateway: ProbeMinute,
    pub internet: ProbeMinute,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct QuoteLagBucket {
    pub median_secs: Option<u32>,
    pub max_secs: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct NetworkBucket {
    pub gateway_ms: Option<u32>,
    pub gateway_lost: Option<u32>,
    pub internet_ms: Option<u32>,
    pub internet_lost: Option<u32>,
}

#[derive(sqlx::FromRow)]
struct Slotted<T> {
    slot: i64,
    #[sqlx(flatten)]
    bucket: T,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct MinuteSpan {
    pub from: i64,
    pub end: i64,
    pub step: i64,
}

impl MinuteSpan {
    fn filled<T: Copy + Default>(self, rows: Vec<Slotted<T>>) -> Result<Vec<T>, sqlx::Error> {
        let length = usize::try_from((self.end - self.from + self.step - 1) / self.step).map_err(decode_error)?;
        let mut buckets = vec![T::default(); length];
        for row in rows {
            buckets[usize::try_from(row.slot).map_err(decode_error)?] = row.bucket;
        }
        Ok(buckets)
    }
}

impl SqliteStore {
    pub(crate) async fn record_quote_lag(&self, rows: Vec<QuoteLagRow>) -> Result<(), sqlx::Error> {
        let Some(newest) = rows.iter().map(|row| row.minute).max() else { return Ok(()) };
        self.relaxed(move |connection| {
            Box::pin(async move {
                for row in rows {
                    sqlx::query("INSERT INTO ops_quote_lag_minutes (minute, key_name, books, median_secs, max_secs) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (minute, key_name) DO NOTHING")
                        .bind(row.minute)
                        .bind(row.key_name)
                        .bind(row.books)
                        .bind(row.median_secs)
                        .bind(row.max_secs)
                        .execute(&mut *connection)
                        .await?;
                }
                sqlx::query("DELETE FROM ops_quote_lag_minutes WHERE minute <= $1").bind(newest - KEPT_MINUTES).execute(&mut *connection).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub(crate) async fn record_network(&self, row: NetworkMinute) -> Result<(), sqlx::Error> {
        self.relaxed(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO ops_network_minutes (minute, gateway_ms, gateway_lost, internet_ms, internet_lost) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (minute) DO NOTHING")
                    .bind(row.minute)
                    .bind(row.gateway.slowest_ms)
                    .bind(row.gateway.lost)
                    .bind(row.internet.slowest_ms)
                    .bind(row.internet.lost)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("DELETE FROM ops_network_minutes WHERE minute <= $1").bind(row.minute - KEPT_MINUTES).execute(&mut *connection).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub(crate) async fn quote_lag_buckets(&self, span: MinuteSpan) -> Result<Vec<QuoteLagBucket>, sqlx::Error> {
        let rows = sqlx::query_as("SELECT (minute - $1) / $3 AS slot, MAX(median_secs) AS median_secs, MAX(max_secs) AS max_secs FROM ops_quote_lag_minutes WHERE minute >= $1 AND minute < $2 GROUP BY slot")
            .bind(span.from)
            .bind(span.end)
            .bind(span.step)
            .fetch_all(&self.readers)
            .await?;
        span.filled(rows)
    }

    pub(crate) async fn network_buckets(&self, span: MinuteSpan) -> Result<Vec<NetworkBucket>, sqlx::Error> {
        let rows = sqlx::query_as("SELECT (minute - $1) / $3 AS slot, MAX(gateway_ms) AS gateway_ms, SUM(gateway_lost) AS gateway_lost, MAX(internet_ms) AS internet_ms, SUM(internet_lost) AS internet_lost FROM ops_network_minutes WHERE minute >= $1 AND minute < $2 GROUP BY slot")
            .bind(span.from)
            .bind(span.end)
            .bind(span.step)
            .fetch_all(&self.readers)
            .await?;
        span.filled(rows)
    }
}
