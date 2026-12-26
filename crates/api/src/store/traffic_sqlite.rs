use super::sqlite::{SqliteStore, decode_error, encode_error};
use super::sqlite_writer::Verdict;

const KEPT_MINUTES: i64 = 30 * 24 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TrafficMinute {
    pub minute: i64,
    pub connections: Option<u32>,
    pub visitor_connections: Option<u32>,
    pub refused_connections: Option<u64>,
    pub refused_reads: Option<u64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct TrafficBucket {
    pub connections: Option<u32>,
    pub visitor_connections: Option<u32>,
    pub refused_connections: Option<u64>,
    pub refused_reads: Option<u64>,
}

type BucketRow = (i64, Option<i64>, Option<i64>, Option<i64>, Option<i64>);

fn narrowed<T: TryFrom<i64>>(value: Option<i64>) -> Result<Option<T>, sqlx::Error>
where
    T::Error: std::error::Error + Send + Sync + 'static,
{
    value.map(T::try_from).transpose().map_err(decode_error)
}

impl SqliteStore {
    pub(crate) async fn record_traffic(&self, row: TrafficMinute) -> Result<(), sqlx::Error> {
        let refused_connections = row.refused_connections.map(i64::try_from).transpose().map_err(encode_error)?;
        let refused_reads = row.refused_reads.map(i64::try_from).transpose().map_err(encode_error)?;
        self.relaxed(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO ops_traffic_minutes (minute, connections, visitor_connections, refused_connections, refused_reads) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (minute) DO NOTHING")
                    .bind(row.minute)
                    .bind(row.connections.map(i64::from))
                    .bind(row.visitor_connections.map(i64::from))
                    .bind(refused_connections)
                    .bind(refused_reads)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("DELETE FROM ops_traffic_minutes WHERE minute <= $1").bind(row.minute - KEPT_MINUTES).execute(&mut *connection).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub(crate) async fn traffic_buckets(&self, from_minute: i64, end_minute: i64, step_minutes: i64) -> Result<Vec<TrafficBucket>, sqlx::Error> {
        let rows: Vec<BucketRow> = sqlx::query_as("SELECT (minute - $1) / $3 AS slot, MAX(connections), MAX(visitor_connections), SUM(refused_connections), SUM(refused_reads) FROM ops_traffic_minutes WHERE minute >= $1 AND minute < $2 GROUP BY slot")
            .bind(from_minute)
            .bind(end_minute)
            .bind(step_minutes)
            .fetch_all(&self.readers)
            .await?;
        let slots = usize::try_from((end_minute - from_minute + step_minutes - 1) / step_minutes).map_err(decode_error)?;
        let mut buckets = vec![TrafficBucket::default(); slots];
        for (slot, connections, visitor_connections, refused_connections, refused_reads) in rows {
            let slot = usize::try_from(slot).map_err(decode_error)?;
            buckets[slot] = TrafficBucket {
                connections: narrowed(connections)?,
                visitor_connections: narrowed(visitor_connections)?,
                refused_connections: narrowed(refused_connections)?,
                refused_reads: narrowed(refused_reads)?,
            };
        }
        Ok(buckets)
    }
}
