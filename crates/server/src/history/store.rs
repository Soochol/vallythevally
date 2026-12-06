use std::fmt;
use std::io;
use std::path::Path;
use std::time::Duration;

use domain::KstDate;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Row, SqliteConnection};

use super::codec::{CodecError, MinuteBar, MinuteDecoder, encode_minute_day};
use super::schema::{
    DataKind, HistoryVenue, InvestorSide, InvestorUnit, PAGE_SIZE, SCHEMA_STATEMENTS, SCHEMA_VERSION, day_to_int, int_to_day,
};

const READ_POOL_CONNECTIONS: u32 = 4;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub enum HistoryError {
    Io(io::Error),
    Sqlx(sqlx::Error),
    Codec(CodecError),
    UnsupportedSchemaVersion { found: i64, expected: i64 },
    Corrupt(String),
    IntegerOutOfRange(&'static str),
}

impl fmt::Display for HistoryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            HistoryError::Io(e) => write!(f, "history io error: {e}"),
            HistoryError::Sqlx(e) => write!(f, "history sqlite error: {e}"),
            HistoryError::Codec(e) => write!(f, "history codec error: {e}"),
            HistoryError::UnsupportedSchemaVersion { found, expected } => {
                write!(f, "unsupported history schema version: found {found}, expected {expected}")
            }
            HistoryError::Corrupt(msg) => write!(f, "corrupt history store: {msg}"),
            HistoryError::IntegerOutOfRange(field) => write!(f, "integer out of sqlite i64 range: {field}"),
        }
    }
}

impl std::error::Error for HistoryError {}

impl From<io::Error> for HistoryError {
    fn from(error: io::Error) -> Self {
        HistoryError::Io(error)
    }
}

impl From<sqlx::Error> for HistoryError {
    fn from(error: sqlx::Error) -> Self {
        HistoryError::Sqlx(error)
    }
}

impl From<CodecError> for HistoryError {
    fn from(error: CodecError) -> Self {
        HistoryError::Codec(error)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinuteDay {
    pub day: KstDate,
    pub bars: Vec<MinuteBar>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteDayWrite<'a> {
    pub symbol: &'a str,
    pub venue: HistoryVenue,
    pub day: KstDate,
    pub bars: &'a [MinuteBar],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SymbolMinuteDay {
    pub symbol: String,
    pub bars: Vec<MinuteBar>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyBar {
    pub day: KstDate,
    pub open: Option<u64>,
    pub high: Option<u64>,
    pub low: Option<u64>,
    pub close: u64,
    pub volume: Option<u64>,
    pub traded_won: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyBarWrite<'a> {
    pub symbol: &'a str,
    pub venue: HistoryVenue,
    pub bar: DailyBar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InvestorFlows {
    pub individual: Option<i64>,
    pub foreign: Option<i64>,
    pub institution: Option<i64>,
    pub fin_invest: Option<i64>,
    pub insurance: Option<i64>,
    pub trust: Option<i64>,
    pub etc_fin: Option<i64>,
    pub bank: Option<i64>,
    pub pension: Option<i64>,
    pub private_fund: Option<i64>,
    pub nation: Option<i64>,
    pub etc_corp: Option<i64>,
    pub domestic_foreign: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvestorDay {
    pub day: KstDate,
    pub side: InvestorSide,
    pub unit: InvestorUnit,
    pub flows: InvestorFlows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvestorDayWrite<'a> {
    pub symbol: &'a str,
    pub venue: HistoryVenue,
    pub row: InvestorDay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramDay {
    pub day: KstDate,
    pub buy_qty: Option<i64>,
    pub sell_qty: Option<i64>,
    pub buy_won: Option<i64>,
    pub sell_won: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramDayWrite<'a> {
    pub symbol: &'a str,
    pub venue: HistoryVenue,
    pub row: ProgramDay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StockDay {
    pub day: KstDate,
    pub foreign_shares: Option<i64>,
    pub foreign_weight_bp: Option<i64>,
    pub credit_balance_bp: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StockDayWrite<'a> {
    pub symbol: &'a str,
    pub row: StockDay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FillProgress {
    pub filled_from: Option<KstDate>,
    pub earliest: Option<KstDate>,
    pub rebuilding: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FillProgressWrite<'a> {
    pub kind: DataKind,
    pub symbol: &'a str,
    pub venue: HistoryVenue,
    pub progress: FillProgress,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdjustmentEvent {
    pub symbol: String,
    pub day: KstDate,
    pub ratio_num: i64,
    pub ratio_den: i64,
    pub found_on: KstDate,
    pub rebuilt_on: Option<KstDate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeriesReadRoute {
    History { from: KstDate, through: KstDate },
    CurrentPath,
}

pub fn resolve_series_read(progress: Option<FillProgress>, sealed_through: Option<KstDate>) -> SeriesReadRoute {
    let Some(progress) = progress else {
        return SeriesReadRoute::CurrentPath;
    };
    if progress.rebuilding {
        return SeriesReadRoute::CurrentPath;
    }
    match (progress.filled_from, sealed_through) {
        (Some(from), Some(through)) if from <= through => SeriesReadRoute::History { from, through },
        _ => SeriesReadRoute::CurrentPath,
    }
}

#[derive(Clone)]
pub struct HistoryReader {
    pool: SqlitePool,
}

impl HistoryReader {
    pub async fn open(path: &Path) -> Result<Option<Self>, HistoryError> {
        if !tokio::fs::try_exists(path).await? {
            return Ok(None);
        }
        let reader = Self::open_existing(path).await?;
        Ok(Some(reader))
    }

    async fn open_existing(path: &Path) -> Result<Self, HistoryError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .create_if_missing(false)
            .busy_timeout(BUSY_TIMEOUT);
        let pool = SqlitePoolOptions::new()
            .max_connections(READ_POOL_CONNECTIONS)
            .connect_with(options)
            .await?;
        let mut conn = pool.acquire().await?;
        validate_schema_version(&mut conn).await?;
        drop(conn);
        Ok(Self { pool })
    }

    pub async fn minute_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        through: KstDate,
        limit: usize,
    ) -> Result<Vec<MinuteDay>, HistoryError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let rows = sqlx::query(
            "SELECT day, body FROM minute_days WHERE symbol = ? AND venue = ? AND day <= ? ORDER BY day DESC LIMIT ?",
        )
        .bind(symbol)
        .bind(venue.as_i64())
        .bind(day_to_int(through))
        .bind(limit_i64)
        .fetch_all(&self.pool)
        .await?;

        let mut decoder = MinuteDecoder::new()?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let day = decode_day(row.get::<i64, _>("day"), "minute_days.day")?;
            let body: &[u8] = row.get("body");
            let bars = decoder.decode(body)?;
            out.push(MinuteDay { day, bars });
        }
        Ok(out)
    }

    pub async fn minute_day_all_symbols(&self, venue: HistoryVenue, day: KstDate) -> Result<Vec<SymbolMinuteDay>, HistoryError> {
        let rows = sqlx::query(
            "SELECT symbol, body FROM minute_days WHERE venue = ? AND day = ? ORDER BY symbol ASC",
        )
        .bind(venue.as_i64())
        .bind(day_to_int(day))
        .fetch_all(&self.pool)
        .await?;

        let mut decoder = MinuteDecoder::new()?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let symbol: String = row.get("symbol");
            let body: &[u8] = row.get("body");
            let bars = decoder.decode(body)?;
            out.push(SymbolMinuteDay { symbol, bars });
        }
        Ok(out)
    }

    pub async fn daily_bars(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        from: KstDate,
        through: KstDate,
    ) -> Result<Vec<DailyBar>, HistoryError> {
        if from > through {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT day, open, high, low, close, volume, traded_won
             FROM daily_bars
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(symbol)
        .bind(venue.as_i64())
        .bind(day_to_int(from))
        .bind(day_to_int(through))
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(DailyBar {
                day: decode_day(row.get::<i64, _>("day"), "daily_bars.day")?,
                open: opt_i64_to_u64(row.get("open"), "daily_bars.open")?,
                high: opt_i64_to_u64(row.get("high"), "daily_bars.high")?,
                low: opt_i64_to_u64(row.get("low"), "daily_bars.low")?,
                close: i64_to_u64(row.get("close"), "daily_bars.close")?,
                volume: opt_i64_to_u64(row.get("volume"), "daily_bars.volume")?,
                traded_won: opt_i64_to_u64(row.get("traded_won"), "daily_bars.traded_won")?,
            });
        }
        Ok(out)
    }

    pub async fn investor_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        from: KstDate,
        through: KstDate,
    ) -> Result<Vec<InvestorDay>, HistoryError> {
        if from > through {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT day, side, unit, individual, foreign_, institution, fin_invest, insurance, trust,
                    etc_fin, bank, pension, private_fund, nation, etc_corp, domestic_foreign
             FROM investor_days
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC, side ASC, unit ASC",
        )
        .bind(symbol)
        .bind(venue.as_i64())
        .bind(day_to_int(from))
        .bind(day_to_int(through))
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let side_raw: i64 = row.get("side");
            let side = InvestorSide::from_i64(side_raw)
                .ok_or_else(|| HistoryError::Corrupt(format!("invalid investor side: {side_raw}")))?;
            let unit_raw: i64 = row.get("unit");
            let unit = InvestorUnit::from_i64(unit_raw)
                .ok_or_else(|| HistoryError::Corrupt(format!("invalid investor unit: {unit_raw}")))?;
            out.push(InvestorDay {
                day: decode_day(row.get::<i64, _>("day"), "investor_days.day")?,
                side,
                unit,
                flows: InvestorFlows {
                    individual: row.get("individual"),
                    foreign: row.get("foreign_"),
                    institution: row.get("institution"),
                    fin_invest: row.get("fin_invest"),
                    insurance: row.get("insurance"),
                    trust: row.get("trust"),
                    etc_fin: row.get("etc_fin"),
                    bank: row.get("bank"),
                    pension: row.get("pension"),
                    private_fund: row.get("private_fund"),
                    nation: row.get("nation"),
                    etc_corp: row.get("etc_corp"),
                    domestic_foreign: row.get("domestic_foreign"),
                },
            });
        }
        Ok(out)
    }

    pub async fn program_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        from: KstDate,
        through: KstDate,
    ) -> Result<Vec<ProgramDay>, HistoryError> {
        if from > through {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT day, buy_qty, sell_qty, buy_won, sell_won
             FROM program_days
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(symbol)
        .bind(venue.as_i64())
        .bind(day_to_int(from))
        .bind(day_to_int(through))
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(ProgramDay {
                day: decode_day(row.get::<i64, _>("day"), "program_days.day")?,
                buy_qty: row.get("buy_qty"),
                sell_qty: row.get("sell_qty"),
                buy_won: row.get("buy_won"),
                sell_won: row.get("sell_won"),
            });
        }
        Ok(out)
    }

    pub async fn stock_days(
        &self,
        symbol: &str,
        from: KstDate,
        through: KstDate,
    ) -> Result<Vec<StockDay>, HistoryError> {
        if from > through {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT day, foreign_shares, foreign_weight_bp, credit_balance_bp
             FROM stock_days
             WHERE symbol = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(symbol)
        .bind(day_to_int(from))
        .bind(day_to_int(through))
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(StockDay {
                day: decode_day(row.get::<i64, _>("day"), "stock_days.day")?,
                foreign_shares: row.get("foreign_shares"),
                foreign_weight_bp: row.get("foreign_weight_bp"),
                credit_balance_bp: row.get("credit_balance_bp"),
            });
        }
        Ok(out)
    }

    pub async fn seal(&self, kind: DataKind) -> Result<Option<KstDate>, HistoryError> {
        let raw: Option<i64> = sqlx::query_scalar("SELECT sealed_through FROM seals WHERE kind = ?")
            .bind(kind.as_i64())
            .fetch_optional(&self.pool)
            .await?;
        decode_opt_day(raw, "seals.sealed_through")
    }

    pub async fn fill_progress(
        &self,
        kind: DataKind,
        symbol: &str,
        venue: HistoryVenue,
    ) -> Result<Option<FillProgress>, HistoryError> {
        let row = sqlx::query(
            "SELECT filled_from, earliest, rebuilding FROM fill_progress WHERE kind = ? AND symbol = ? AND venue = ?",
        )
        .bind(kind.as_i64())
        .bind(symbol)
        .bind(venue.as_i64())
        .fetch_optional(&self.pool)
        .await?;

        let Some(row) = row else {
            return Ok(None);
        };
        let filled_from = decode_opt_day(row.get("filled_from"), "fill_progress.filled_from")?;
        let earliest = decode_opt_day(row.get("earliest"), "fill_progress.earliest")?;
        let rebuilding = match row.get::<i64, _>("rebuilding") {
            0 => false,
            1 => true,
            other => return Err(HistoryError::Corrupt(format!("invalid fill_progress.rebuilding: {other}"))),
        };
        Ok(Some(FillProgress {
            filled_from,
            earliest,
            rebuilding,
        }))
    }

    pub async fn series_read_route(
        &self,
        kind: DataKind,
        symbol: &str,
        venue: HistoryVenue,
    ) -> Result<SeriesReadRoute, HistoryError> {
        let progress = self.fill_progress(kind, symbol, venue).await?;
        let sealed = self.seal(kind).await?;
        Ok(resolve_series_read(progress, sealed))
    }

    pub async fn adjustment_events(&self, symbol: &str) -> Result<Vec<AdjustmentEvent>, HistoryError> {
        let rows = sqlx::query(
            "SELECT symbol, day, ratio_num, ratio_den, found_on, rebuilt_on
             FROM adjustment_events
             WHERE symbol = ?
             ORDER BY day ASC",
        )
        .bind(symbol)
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(AdjustmentEvent {
                symbol: row.get("symbol"),
                day: decode_day(row.get::<i64, _>("day"), "adjustment_events.day")?,
                ratio_num: row.get("ratio_num"),
                ratio_den: row.get("ratio_den"),
                found_on: decode_day(row.get::<i64, _>("found_on"), "adjustment_events.found_on")?,
                rebuilt_on: decode_opt_day(row.get("rebuilt_on"), "adjustment_events.rebuilt_on")?,
            });
        }
        Ok(out)
    }
}

#[derive(Clone)]
pub struct HistoryWriter {
    write: SqlitePool,
    read: HistoryReader,
}

impl HistoryWriter {
    pub async fn open(path: &Path) -> Result<Self, HistoryError> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            tokio::fs::create_dir_all(parent).await?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .page_size(PAGE_SIZE)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(BUSY_TIMEOUT);
        let write = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;

        let mut tx = write.begin_with("BEGIN IMMEDIATE").await?;
        let existed: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table')")
            .fetch_one(&mut *tx)
            .await?;
        if !existed {
            for &statement in SCHEMA_STATEMENTS {
                sqlx::query(statement).execute(&mut *tx).await?;
            }
            sqlx::query("INSERT INTO store_meta (schema_version) VALUES (?)")
                .bind(SCHEMA_VERSION)
                .execute(&mut *tx)
                .await?;
        } else {
            validate_schema_version(&mut tx).await?;
            for &statement in SCHEMA_STATEMENTS {
                sqlx::query(statement).execute(&mut *tx).await?;
            }
        }
        tx.commit().await?;

        let read = HistoryReader::open_existing(path).await?;
        Ok(Self { write, read })
    }

    pub fn reader(&self) -> &HistoryReader {
        &self.read
    }

    pub async fn put_minute_days(&self, rows: &[MinuteDayWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut encoded = Vec::with_capacity(rows.len());
        for row in rows {
            let body = encode_minute_day(row.bars)?;
            let bar_count = i64::try_from(row.bars.len()).map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
            encoded.push((row.symbol, row.venue.as_i64(), day_to_int(row.day), bar_count, body));
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for (symbol, venue, day, bar_count, body) in encoded {
            insert_minute_day_row(&mut tx, symbol, venue, day, bar_count, &body).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn put_daily_bars(&self, rows: &[DailyBarWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for row in rows {
            upsert_daily_bar_tx(&mut tx, row.symbol, row.venue, row.bar).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn put_investor_days(&self, rows: &[InvestorDayWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for row in rows {
            upsert_investor_day_tx(&mut tx, row.symbol, row.venue, row.row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn put_program_days(&self, rows: &[ProgramDayWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for row in rows {
            upsert_program_day_tx(&mut tx, row.symbol, row.venue, row.row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn put_stock_days(&self, rows: &[StockDayWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for row in rows {
            upsert_stock_day_tx(&mut tx, row.symbol, row.row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_minute_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        days: &[MinuteDay],
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM minute_days WHERE symbol = ? AND venue = ?")
            .bind(symbol)
            .bind(venue.as_i64())
            .execute(&mut *tx)
            .await?;
        for day in days {
            let body = encode_minute_day(&day.bars)?;
            let bar_count = i64::try_from(day.bars.len()).map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
            insert_minute_day_row(&mut tx, symbol, venue.as_i64(), day_to_int(day.day), bar_count, &body).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_daily_bars(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        rows: &[DailyBar],
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM daily_bars WHERE symbol = ? AND venue = ?")
            .bind(symbol)
            .bind(venue.as_i64())
            .execute(&mut *tx)
            .await?;
        for &bar in rows {
            upsert_daily_bar_tx(&mut tx, symbol, venue, bar).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_investor_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        rows: &[InvestorDay],
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM investor_days WHERE symbol = ? AND venue = ?")
            .bind(symbol)
            .bind(venue.as_i64())
            .execute(&mut *tx)
            .await?;
        for &row in rows {
            upsert_investor_day_tx(&mut tx, symbol, venue, row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_program_days(
        &self,
        symbol: &str,
        venue: HistoryVenue,
        rows: &[ProgramDay],
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM program_days WHERE symbol = ? AND venue = ?")
            .bind(symbol)
            .bind(venue.as_i64())
            .execute(&mut *tx)
            .await?;
        for &row in rows {
            upsert_program_day_tx(&mut tx, symbol, venue, row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_stock_days(&self, symbol: &str, rows: &[StockDay]) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM stock_days WHERE symbol = ?")
            .bind(symbol)
            .execute(&mut *tx)
            .await?;
        for &row in rows {
            upsert_stock_day_tx(&mut tx, symbol, row).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn advance_seal(&self, kind: DataKind, sealed_through: KstDate) -> Result<KstDate, HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT INTO seals (kind, sealed_through) VALUES (?, ?)
             ON CONFLICT(kind) DO UPDATE SET sealed_through = MAX(seals.sealed_through, excluded.sealed_through)",
        )
        .bind(kind.as_i64())
        .bind(day_to_int(sealed_through))
        .execute(&mut *tx)
        .await?;
        let current: i64 = sqlx::query_scalar("SELECT sealed_through FROM seals WHERE kind = ?")
            .bind(kind.as_i64())
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        decode_day(current, "seals.sealed_through")
    }

    pub async fn upsert_fill_progress(&self, rows: &[FillProgressWrite<'_>]) -> Result<(), HistoryError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for row in rows {
            sqlx::query(
                "INSERT INTO fill_progress (kind, symbol, venue, filled_from, earliest, rebuilding)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(kind, symbol, venue) DO UPDATE SET
                     filled_from = excluded.filled_from,
                     earliest = excluded.earliest,
                     rebuilding = excluded.rebuilding",
            )
            .bind(row.kind.as_i64())
            .bind(row.symbol)
            .bind(row.venue.as_i64())
            .bind(row.progress.filled_from.map(day_to_int))
            .bind(row.progress.earliest.map(day_to_int))
            .bind(i64::from(row.progress.rebuilding))
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn set_rebuilding(
        &self,
        kind: DataKind,
        symbol: &str,
        venue: HistoryVenue,
        rebuilding: bool,
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT INTO fill_progress (kind, symbol, venue, filled_from, earliest, rebuilding)
             VALUES (?, ?, ?, NULL, NULL, ?)
             ON CONFLICT(kind, symbol, venue) DO UPDATE SET rebuilding = excluded.rebuilding",
        )
        .bind(kind.as_i64())
        .bind(symbol)
        .bind(venue.as_i64())
        .bind(i64::from(rebuilding))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn record_adjustment_event(&self, event: &AdjustmentEvent) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT INTO adjustment_events (symbol, day, ratio_num, ratio_den, found_on, rebuilt_on)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(symbol, day) DO UPDATE SET
                 ratio_num = excluded.ratio_num,
                 ratio_den = excluded.ratio_den,
                 found_on = excluded.found_on,
                 rebuilt_on = excluded.rebuilt_on",
        )
        .bind(&event.symbol)
        .bind(day_to_int(event.day))
        .bind(event.ratio_num)
        .bind(event.ratio_den)
        .bind(day_to_int(event.found_on))
        .bind(event.rebuilt_on.map(day_to_int))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn mark_adjustment_rebuilt(
        &self,
        symbol: &str,
        day: KstDate,
        rebuilt_on: KstDate,
    ) -> Result<(), HistoryError> {
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("UPDATE adjustment_events SET rebuilt_on = ? WHERE symbol = ? AND day = ?")
            .bind(day_to_int(rebuilt_on))
            .bind(symbol)
            .bind(day_to_int(day))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}

async fn validate_schema_version(conn: &mut SqliteConnection) -> Result<(), HistoryError> {
    let has_meta: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'store_meta')",
    )
    .fetch_one(&mut *conn)
    .await?;
    if !has_meta {
        return Err(HistoryError::Corrupt("missing store_meta table".to_owned()));
    }
    let versions: Vec<i64> = sqlx::query_scalar("SELECT schema_version FROM store_meta")
        .fetch_all(&mut *conn)
        .await?;
    let [version] = versions.as_slice() else {
        return Err(HistoryError::Corrupt(format!(
            "expected 1 row in store_meta, found {}",
            versions.len()
        )));
    };
    if *version != SCHEMA_VERSION {
        return Err(HistoryError::UnsupportedSchemaVersion {
            found: *version,
            expected: SCHEMA_VERSION,
        });
    }
    Ok(())
}

async fn insert_minute_day_row(
    conn: &mut SqliteConnection,
    symbol: &str,
    venue: i64,
    day: i64,
    bars: i64,
    body: &[u8],
) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO minute_days (symbol, venue, day, bars, body)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(symbol, venue, day) DO UPDATE SET
             bars = excluded.bars,
             body = excluded.body",
    )
    .bind(symbol)
    .bind(venue)
    .bind(day)
    .bind(bars)
    .bind(body)
    .execute(conn)
    .await?;
    Ok(())
}

async fn upsert_daily_bar_tx(
    conn: &mut SqliteConnection,
    symbol: &str,
    venue: HistoryVenue,
    bar: DailyBar,
) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO daily_bars (symbol, venue, day, open, high, low, close, volume, traded_won)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol, venue, day) DO UPDATE SET
             open = excluded.open,
             high = excluded.high,
             low = excluded.low,
             close = excluded.close,
             volume = excluded.volume,
             traded_won = excluded.traded_won",
    )
    .bind(symbol)
    .bind(venue.as_i64())
    .bind(day_to_int(bar.day))
    .bind(opt_u64_to_i64(bar.open, "daily_bars.open")?)
    .bind(opt_u64_to_i64(bar.high, "daily_bars.high")?)
    .bind(opt_u64_to_i64(bar.low, "daily_bars.low")?)
    .bind(u64_to_i64(bar.close, "daily_bars.close")?)
    .bind(opt_u64_to_i64(bar.volume, "daily_bars.volume")?)
    .bind(opt_u64_to_i64(bar.traded_won, "daily_bars.traded_won")?)
    .execute(conn)
    .await?;
    Ok(())
}

async fn upsert_investor_day_tx(
    conn: &mut SqliteConnection,
    symbol: &str,
    venue: HistoryVenue,
    row: InvestorDay,
) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO investor_days (
             symbol, venue, day, side, unit,
             individual, foreign_, institution, fin_invest, insurance, trust,
             etc_fin, bank, pension, private_fund, nation, etc_corp, domestic_foreign
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol, venue, day, side, unit) DO UPDATE SET
             individual = excluded.individual,
             foreign_ = excluded.foreign_,
             institution = excluded.institution,
             fin_invest = excluded.fin_invest,
             insurance = excluded.insurance,
             trust = excluded.trust,
             etc_fin = excluded.etc_fin,
             bank = excluded.bank,
             pension = excluded.pension,
             private_fund = excluded.private_fund,
             nation = excluded.nation,
             etc_corp = excluded.etc_corp,
             domestic_foreign = excluded.domestic_foreign",
    )
    .bind(symbol)
    .bind(venue.as_i64())
    .bind(day_to_int(row.day))
    .bind(row.side.as_i64())
    .bind(row.unit.as_i64())
    .bind(row.flows.individual)
    .bind(row.flows.foreign)
    .bind(row.flows.institution)
    .bind(row.flows.fin_invest)
    .bind(row.flows.insurance)
    .bind(row.flows.trust)
    .bind(row.flows.etc_fin)
    .bind(row.flows.bank)
    .bind(row.flows.pension)
    .bind(row.flows.private_fund)
    .bind(row.flows.nation)
    .bind(row.flows.etc_corp)
    .bind(row.flows.domestic_foreign)
    .execute(conn)
    .await?;
    Ok(())
}

async fn upsert_program_day_tx(
    conn: &mut SqliteConnection,
    symbol: &str,
    venue: HistoryVenue,
    row: ProgramDay,
) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO program_days (symbol, venue, day, buy_qty, sell_qty, buy_won, sell_won)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol, venue, day) DO UPDATE SET
             buy_qty = excluded.buy_qty,
             sell_qty = excluded.sell_qty,
             buy_won = excluded.buy_won,
             sell_won = excluded.sell_won",
    )
    .bind(symbol)
    .bind(venue.as_i64())
    .bind(day_to_int(row.day))
    .bind(row.buy_qty)
    .bind(row.sell_qty)
    .bind(row.buy_won)
    .bind(row.sell_won)
    .execute(conn)
    .await?;
    Ok(())
}

async fn upsert_stock_day_tx(
    conn: &mut SqliteConnection,
    symbol: &str,
    row: StockDay,
) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO stock_days (symbol, day, foreign_shares, foreign_weight_bp, credit_balance_bp)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(symbol, day) DO UPDATE SET
             foreign_shares = excluded.foreign_shares,
             foreign_weight_bp = excluded.foreign_weight_bp,
             credit_balance_bp = excluded.credit_balance_bp",
    )
    .bind(symbol)
    .bind(day_to_int(row.day))
    .bind(row.foreign_shares)
    .bind(row.foreign_weight_bp)
    .bind(row.credit_balance_bp)
    .execute(conn)
    .await?;
    Ok(())
}

fn u64_to_i64(value: u64, field: &'static str) -> Result<i64, HistoryError> {
    i64::try_from(value).map_err(|_| HistoryError::IntegerOutOfRange(field))
}

fn opt_u64_to_i64(value: Option<u64>, field: &'static str) -> Result<Option<i64>, HistoryError> {
    value.map(|v| u64_to_i64(v, field)).transpose()
}

fn i64_to_u64(value: i64, field: &'static str) -> Result<u64, HistoryError> {
    u64::try_from(value).map_err(|_| HistoryError::Corrupt(format!("negative integer in {field}: {value}")))
}

fn opt_i64_to_u64(value: Option<i64>, field: &'static str) -> Result<Option<u64>, HistoryError> {
    value.map(|v| i64_to_u64(v, field)).transpose()
}

fn decode_day(raw: i64, field: &'static str) -> Result<KstDate, HistoryError> {
    int_to_day(raw).ok_or_else(|| HistoryError::Corrupt(format!("invalid day in {field}: {raw}")))
}

fn decode_opt_day(raw: Option<i64>, field: &'static str) -> Result<Option<KstDate>, HistoryError> {
    raw.map(|v| decode_day(v, field)).transpose()
}

#[cfg(test)]
mod tests {
    use std::hint::black_box;
    use std::time::Instant;

    use super::*;

    fn d(y: i32, m: u8, day: u8) -> KstDate {
        KstDate::new(y, m, day).unwrap()
    }

    fn sample_bars(base_price: u64) -> Vec<MinuteBar> {
        vec![
            MinuteBar {
                minute: 540,
                open: base_price,
                high: base_price + 20_000,
                low: base_price - 10_000,
                close: base_price + 10_000,
                volume: 1_500,
                value: ((base_price + 10_000) / 100) * 1_500,
            },
            MinuteBar {
                minute: 541,
                open: base_price + 10_000,
                high: base_price + 30_000,
                low: base_price,
                close: base_price + 20_000,
                volume: 2_000,
                value: ((base_price + 20_000) / 100) * 2_000,
            },
        ]
    }

    #[tokio::test]
    async fn reader_returns_none_for_missing_file_and_writer_sets_pragmas() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("nested/history.db");
        assert!(HistoryReader::open(&path).await.unwrap().is_none());

        let writer = HistoryWriter::open(&path).await.unwrap();
        let page_size: i64 = sqlx::query_scalar("PRAGMA page_size").fetch_one(&writer.write).await.unwrap();
        let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode").fetch_one(&writer.write).await.unwrap();
        let synchronous: i64 = sqlx::query_scalar("PRAGMA synchronous").fetch_one(&writer.write).await.unwrap();
        assert_eq!(page_size, i64::from(PAGE_SIZE));
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
        assert_eq!(synchronous, 1);

        let reader = HistoryReader::open(&path).await.unwrap().expect("file now exists");
        assert_eq!(reader.seal(DataKind::Minute).await.unwrap(), None);

        drop(reader);
        drop(writer);
        HistoryWriter::open(&path).await.expect("reopening existing schema v1 succeeds");
    }

    #[tokio::test]
    async fn schema_version_mismatch_fails_on_both_reader_and_writer() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.db");
        let writer = HistoryWriter::open(&path).await.unwrap();
        sqlx::query("UPDATE store_meta SET schema_version = 99").execute(&writer.write).await.unwrap();
        drop(writer);

        assert!(matches!(
            HistoryReader::open(&path).await,
            Err(HistoryError::UnsupportedSchemaVersion { found: 99, expected: 1 })
        ));
        assert!(matches!(
            HistoryWriter::open(&path).await,
            Err(HistoryError::UnsupportedSchemaVersion { found: 99, expected: 1 })
        ));

        let missing_meta = tmp.path().join("no_meta.db");
        let direct = SqlitePool::connect_with(SqliteConnectOptions::new().filename(&missing_meta).create_if_missing(true))
            .await
            .unwrap();
        sqlx::query("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)").execute(&direct).await.unwrap();
        direct.close().await;

        assert!(matches!(HistoryReader::open(&missing_meta).await, Err(HistoryError::Corrupt(_))));
        assert!(matches!(HistoryWriter::open(&missing_meta).await, Err(HistoryError::Corrupt(_))));
    }

    #[tokio::test]
    async fn minute_days_write_read_isolation_overwrite_and_query_plan() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.db");
        let writer = HistoryWriter::open(&path).await.unwrap();

        let b1 = sample_bars(5_000_000);
        let b2 = sample_bars(5_100_000);
        let b3 = sample_bars(5_200_000);
        let other_venue = sample_bars(6_000_000);
        let other_symbol = sample_bars(7_000_000);

        writer
            .put_minute_days(&[
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Krx, day: d(2026, 11, 2), bars: &b1 },
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Krx, day: d(2026, 11, 4), bars: &b3 },
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Krx, day: d(2026, 11, 3), bars: &b2 },
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Nxt, day: d(2026, 11, 3), bars: &other_venue },
                MinuteDayWrite { symbol: "000660", venue: HistoryVenue::Krx, day: d(2026, 11, 3), bars: &other_symbol },
            ])
            .await
            .unwrap();

        let reader = writer.reader();
        let all = reader.minute_days("005930", HistoryVenue::Krx, d(2026, 11, 5), 10).await.unwrap();
        assert_eq!(
            all,
            vec![
                MinuteDay { day: d(2026, 11, 4), bars: b3.clone() },
                MinuteDay { day: d(2026, 11, 3), bars: b2.clone() },
                MinuteDay { day: d(2026, 11, 2), bars: b1.clone() },
            ]
        );

        let limited = reader.minute_days("005930", HistoryVenue::Krx, d(2026, 11, 3), 1).await.unwrap();
        assert_eq!(limited, vec![MinuteDay { day: d(2026, 11, 3), bars: b2.clone() }]);
        assert!(reader.minute_days("005930", HistoryVenue::Krx, d(2026, 11, 5), 0).await.unwrap().is_empty());

        let day_all = reader.minute_day_all_symbols(HistoryVenue::Krx, d(2026, 11, 3)).await.unwrap();
        assert_eq!(
            day_all,
            vec![
                SymbolMinuteDay { symbol: "000660".to_owned(), bars: other_symbol },
                SymbolMinuteDay { symbol: "005930".to_owned(), bars: b2 },
            ]
        );

        let b3_updated = sample_bars(5_990_000);
        writer
            .put_minute_days(&[MinuteDayWrite {
                symbol: "005930",
                venue: HistoryVenue::Krx,
                day: d(2026, 11, 4),
                bars: &b3_updated,
            }])
            .await
            .unwrap();
        let after = reader.minute_days("005930", HistoryVenue::Krx, d(2026, 11, 4), 1).await.unwrap();
        assert_eq!(after, vec![MinuteDay { day: d(2026, 11, 4), bars: b3_updated }]);

        let plan_rows = sqlx::query(
            "EXPLAIN QUERY PLAN SELECT day, body FROM minute_days WHERE symbol = ? AND venue = ? AND day <= ? ORDER BY day DESC LIMIT ?",
        )
        .bind("005930")
        .bind(HistoryVenue::Krx.as_i64())
        .bind(day_to_int(d(2026, 11, 4)))
        .bind(10i64)
        .fetch_all(&reader.pool)
        .await
        .unwrap();
        let details: Vec<String> = plan_rows.into_iter().map(|r| r.get::<String, _>("detail")).collect();
        let joined = details.join(" | ");
        assert!(joined.contains("SEARCH minute_days USING PRIMARY KEY"), "unexpected plan: {joined}");
        assert!(!joined.contains("TEMP B-TREE"), "unexpected temp b-tree: {joined}");

        let day_plan_rows = sqlx::query(
            "EXPLAIN QUERY PLAN SELECT symbol, body FROM minute_days WHERE venue = ? AND day = ? ORDER BY symbol ASC",
        )
        .bind(HistoryVenue::Krx.as_i64())
        .bind(day_to_int(d(2026, 11, 3)))
        .fetch_all(&reader.pool)
        .await
        .unwrap();
        let day_details: Vec<String> = day_plan_rows.into_iter().map(|r| r.get::<String, _>("detail")).collect();
        let day_joined = day_details.join(" | ");
        assert!(day_joined.contains("idx_minute_days_venue_day"), "unexpected day plan: {day_joined}");
        assert!(!day_joined.contains("TEMP B-TREE"), "unexpected temp b-tree: {day_joined}");
    }

    #[tokio::test]
    async fn daily_investor_program_and_stock_day_tables_round_trip_and_isolate() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.db");
        let writer = HistoryWriter::open(&path).await.unwrap();

        let daily1 = DailyBar {
            day: d(2026, 11, 2),
            open: Some(7_000_000),
            high: Some(7_100_000),
            low: Some(6_950_000),
            close: 7_050_000,
            volume: Some(1_000_000),
            traded_won: Some(70_500_000_000),
        };
        let daily2 = DailyBar {
            day: d(2026, 11, 3),
            open: None,
            high: None,
            low: None,
            close: 7_150_000,
            volume: None,
            traded_won: None,
        };
        writer
            .put_daily_bars(&[
                DailyBarWrite { symbol: "005930", venue: HistoryVenue::Combined, bar: daily2 },
                DailyBarWrite { symbol: "005930", venue: HistoryVenue::Combined, bar: daily1 },
                DailyBarWrite { symbol: "005930", venue: HistoryVenue::Krx, bar: DailyBar { close: 7_990_000, ..daily1 } },
            ])
            .await
            .unwrap();
        assert_eq!(
            writer.reader().daily_bars("005930", HistoryVenue::Combined, d(2026, 11, 1), d(2026, 11, 5)).await.unwrap(),
            vec![daily1, daily2]
        );
        assert!(writer.reader().daily_bars("005930", HistoryVenue::Combined, d(2026, 11, 5), d(2026, 11, 1)).await.unwrap().is_empty());

        let inv_buy = InvestorDay {
            day: d(2026, 11, 2),
            side: InvestorSide::Buy,
            unit: InvestorUnit::Amount,
            flows: InvestorFlows {
                individual: Some(100),
                foreign: Some(-200),
                institution: Some(100),
                fin_invest: Some(10),
                insurance: Some(20),
                trust: Some(30),
                etc_fin: Some(4),
                bank: Some(5),
                pension: Some(15),
                private_fund: Some(6),
                nation: Some(7),
                etc_corp: Some(8),
                domestic_foreign: Some(-5),
            },
        };
        let inv_sell = InvestorDay {
            day: d(2026, 11, 2),
            side: InvestorSide::Sell,
            unit: InvestorUnit::Quantity,
            flows: InvestorFlows { foreign: Some(500), ..InvestorFlows::default() },
        };
        writer
            .put_investor_days(&[
                InvestorDayWrite { symbol: "005930", venue: HistoryVenue::Combined, row: inv_sell },
                InvestorDayWrite { symbol: "005930", venue: HistoryVenue::Combined, row: inv_buy },
            ])
            .await
            .unwrap();
        assert_eq!(
            writer.reader().investor_days("005930", HistoryVenue::Combined, d(2026, 11, 2), d(2026, 11, 2)).await.unwrap(),
            vec![inv_buy, inv_sell]
        );

        let prog = ProgramDay {
            day: d(2026, 11, 2),
            buy_qty: Some(10_000),
            sell_qty: Some(8_000),
            buy_won: Some(700_000_000),
            sell_won: Some(560_000_000),
        };
        writer
            .put_program_days(&[ProgramDayWrite { symbol: "005930", venue: HistoryVenue::Combined, row: prog }])
            .await
            .unwrap();
        assert_eq!(
            writer.reader().program_days("005930", HistoryVenue::Combined, d(2026, 11, 1), d(2026, 11, 3)).await.unwrap(),
            vec![prog]
        );

        let stock1 = StockDay {
            day: d(2026, 11, 2),
            foreign_shares: Some(3_000_000_000),
            foreign_weight_bp: Some(5123),
            credit_balance_bp: Some(85),
        };
        let stock2 = StockDay {
            day: d(2026, 11, 3),
            foreign_shares: Some(3_001_000_000),
            foreign_weight_bp: Some(5125),
            credit_balance_bp: None,
        };
        writer
            .put_stock_days(&[
                StockDayWrite { symbol: "005930", row: stock2 },
                StockDayWrite { symbol: "005930", row: stock1 },
                StockDayWrite { symbol: "000660", row: stock1 },
            ])
            .await
            .unwrap();
        assert_eq!(
            writer.reader().stock_days("005930", d(2026, 11, 1), d(2026, 11, 5)).await.unwrap(),
            vec![stock1, stock2]
        );

        let stock1_updated = StockDay { credit_balance_bp: Some(90), ..stock1 };
        writer.replace_stock_days("005930", &[stock1_updated]).await.unwrap();
        assert_eq!(
            writer.reader().stock_days("005930", d(2026, 11, 1), d(2026, 11, 5)).await.unwrap(),
            vec![stock1_updated]
        );
        assert_eq!(
            writer.reader().stock_days("000660", d(2026, 11, 1), d(2026, 11, 5)).await.unwrap(),
            vec![stock1]
        );
    }

    #[tokio::test]
    async fn replace_rolls_back_atomically_on_mid_transaction_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.db");
        let writer = HistoryWriter::open(&path).await.unwrap();

        let original_day1 = MinuteDay { day: d(2026, 11, 2), bars: sample_bars(5_000_000) };
        let original_day2 = MinuteDay { day: d(2026, 11, 3), bars: sample_bars(5_100_000) };
        writer
            .put_minute_days(&[
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Krx, day: original_day1.day, bars: &original_day1.bars },
                MinuteDayWrite { symbol: "005930", venue: HistoryVenue::Krx, day: original_day2.day, bars: &original_day2.bars },
            ])
            .await
            .unwrap();

        let bad_replacement = vec![
            MinuteDay { day: d(2026, 11, 2), bars: sample_bars(6_000_000) },
            MinuteDay {
                day: d(2026, 11, 3),
                bars: vec![MinuteBar {
                    minute: 540,
                    open: 100,
                    high: 90,
                    low: 95,
                    close: 100,
                    volume: 1,
                    value: 1,
                }],
            },
        ];
        assert!(matches!(
            writer.replace_minute_days("005930", HistoryVenue::Krx, &bad_replacement).await,
            Err(HistoryError::Codec(CodecError::InvalidOhlc { .. }))
        ));

        let preserved = writer.reader().minute_days("005930", HistoryVenue::Krx, d(2026, 11, 10), 10).await.unwrap();
        assert_eq!(preserved, vec![original_day2, original_day1]);

        let old_daily = vec![
            DailyBar { day: d(2026, 11, 2), open: Some(100), high: Some(110), low: Some(90), close: 105, volume: Some(10), traded_won: Some(1_050) },
            DailyBar { day: d(2026, 11, 3), open: Some(105), high: Some(115), low: Some(100), close: 112, volume: Some(12), traded_won: Some(1_344) },
        ];
        writer.replace_daily_bars("005930", HistoryVenue::Combined, &old_daily).await.unwrap();

        sqlx::query(
            "CREATE TRIGGER abort_second_daily BEFORE INSERT ON daily_bars
             WHEN NEW.day = 20261105
             BEGIN SELECT RAISE(ABORT, 'injected mid-replace failure'); END",
        )
        .execute(&writer.write)
        .await
        .unwrap();

        let failing_daily = vec![
            DailyBar { day: d(2026, 11, 4), open: Some(200), high: Some(210), low: Some(190), close: 205, volume: Some(20), traded_won: Some(4_100) },
            DailyBar { day: d(2026, 11, 5), open: Some(205), high: Some(215), low: Some(200), close: 210, volume: Some(25), traded_won: Some(5_250) },
        ];
        assert!(matches!(
            writer.replace_daily_bars("005930", HistoryVenue::Combined, &failing_daily).await,
            Err(HistoryError::Sqlx(_))
        ));

        let daily_after = writer
            .reader()
            .daily_bars("005930", HistoryVenue::Combined, d(2026, 11, 1), d(2026, 11, 10))
            .await
            .unwrap();
        assert_eq!(daily_after, old_daily);
    }

    #[tokio::test]
    async fn seals_fill_progress_adjustments_and_read_route_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.db");
        let writer = HistoryWriter::open(&path).await.unwrap();
        let reader = writer.reader();

        assert_eq!(reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(), SeriesReadRoute::CurrentPath);

        assert_eq!(writer.advance_seal(DataKind::Minute, d(2026, 11, 10)).await.unwrap(), d(2026, 11, 10));
        assert_eq!(writer.advance_seal(DataKind::Minute, d(2026, 11, 5)).await.unwrap(), d(2026, 11, 10));
        assert_eq!(writer.advance_seal(DataKind::Minute, d(2026, 11, 12)).await.unwrap(), d(2026, 11, 12));
        assert_eq!(reader.seal(DataKind::Minute).await.unwrap(), Some(d(2026, 11, 12)));
        assert_eq!(reader.seal(DataKind::Daily).await.unwrap(), None);

        assert_eq!(reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(), SeriesReadRoute::CurrentPath);

        writer.set_rebuilding(DataKind::Minute, "005930", HistoryVenue::Krx, true).await.unwrap();
        assert_eq!(
            reader.fill_progress(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(),
            Some(FillProgress { filled_from: None, earliest: None, rebuilding: true })
        );
        assert_eq!(reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(), SeriesReadRoute::CurrentPath);

        writer
            .upsert_fill_progress(&[FillProgressWrite {
                kind: DataKind::Minute,
                symbol: "005930",
                venue: HistoryVenue::Krx,
                progress: FillProgress {
                    filled_from: Some(d(2025, 1, 2)),
                    earliest: Some(d(2024, 1, 2)),
                    rebuilding: false,
                },
            }])
            .await
            .unwrap();
        assert_eq!(
            reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(),
            SeriesReadRoute::History { from: d(2025, 1, 2), through: d(2026, 11, 12) }
        );

        writer.set_rebuilding(DataKind::Minute, "005930", HistoryVenue::Krx, true).await.unwrap();
        assert_eq!(
            reader.fill_progress(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(),
            Some(FillProgress {
                filled_from: Some(d(2025, 1, 2)),
                earliest: Some(d(2024, 1, 2)),
                rebuilding: true,
            })
        );
        assert_eq!(reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(), SeriesReadRoute::CurrentPath);

        writer.set_rebuilding(DataKind::Minute, "005930", HistoryVenue::Krx, false).await.unwrap();
        assert_eq!(
            reader.series_read_route(DataKind::Minute, "005930", HistoryVenue::Krx).await.unwrap(),
            SeriesReadRoute::History { from: d(2025, 1, 2), through: d(2026, 11, 12) }
        );

        assert_eq!(
            resolve_series_read(
                Some(FillProgress { filled_from: Some(d(2026, 11, 15)), earliest: None, rebuilding: false }),
                Some(d(2026, 11, 12)),
            ),
            SeriesReadRoute::CurrentPath
        );
        assert_eq!(
            resolve_series_read(
                Some(FillProgress { filled_from: Some(d(2026, 11, 12)), earliest: None, rebuilding: false }),
                None,
            ),
            SeriesReadRoute::CurrentPath
        );
        assert_eq!(
            resolve_series_read(
                Some(FillProgress { filled_from: None, earliest: Some(d(2025, 1, 2)), rebuilding: false }),
                Some(d(2026, 11, 12)),
            ),
            SeriesReadRoute::CurrentPath
        );
        assert_eq!(
            resolve_series_read(
                Some(FillProgress { filled_from: Some(d(2026, 11, 12)), earliest: None, rebuilding: false }),
                Some(d(2026, 11, 12)),
            ),
            SeriesReadRoute::History { from: d(2026, 11, 12), through: d(2026, 11, 12) }
        );

        let event = AdjustmentEvent {
            symbol: "005930".to_owned(),
            day: d(2026, 5, 4),
            ratio_num: 1,
            ratio_den: 50,
            found_on: d(2026, 5, 5),
            rebuilt_on: None,
        };
        writer.record_adjustment_event(&event).await.unwrap();
        assert_eq!(reader.adjustment_events("005930").await.unwrap(), vec![event.clone()]);

        writer.mark_adjustment_rebuilt("005930", d(2026, 5, 4), d(2026, 5, 6)).await.unwrap();
        assert_eq!(
            reader.adjustment_events("005930").await.unwrap(),
            vec![AdjustmentEvent { rebuilt_on: Some(d(2026, 5, 6)), ..event }]
        );
    }

    fn summarize_ms(samples: &mut [Duration]) -> (f64, f64, f64) {
        samples.sort();
        let median = samples[samples.len() / 2].as_secs_f64() * 1_000.0;
        let min = samples[0].as_secs_f64() * 1_000.0;
        let max = samples[samples.len() - 1].as_secs_f64() * 1_000.0;
        (median, min, max)
    }

    #[tokio::test]
    #[ignore]
    async fn perf_500_symbols_245_days_minute_warehouse() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history-perf.db");
        let writer = HistoryWriter::open(&path).await.unwrap();

        let symbol_count = 500usize;
        let day_count = 245usize;
        let symbols: Vec<String> = (0..symbol_count).map(|i| format!("{i:06}")).collect();
        let mut days = Vec::with_capacity(day_count);
        let mut cursor = d(2025, 11, 3);
        while days.len() < day_count {
            if !matches!(cursor.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
                days.push(cursor);
            }
            cursor = cursor.add_days(1);
        }
        let last_day = *days.last().unwrap();

        let insert_start = Instant::now();
        let mut total_bars = 0usize;
        for chunk in symbols.chunks(25) {
            let mut batch_bars: Vec<(String, KstDate, Vec<MinuteBar>)> = Vec::with_capacity(chunk.len() * day_count);
            for (offset, symbol) in chunk.iter().enumerate() {
                let sym_id: u64 = symbol.parse().unwrap();
                for (day_idx, &day) in days.iter().enumerate() {
                    let seed = sym_id * 1_000 + day_idx as u64 + offset as u64 + 1;
                    let bars = super::super::codec::synthetic_tick_day(seed, 280);
                    total_bars += bars.len();
                    batch_bars.push((symbol.clone(), day, bars));
                }
            }
            let writes: Vec<MinuteDayWrite<'_>> = batch_bars
                .iter()
                .map(|(symbol, day, bars)| MinuteDayWrite {
                    symbol: symbol.as_str(),
                    venue: HistoryVenue::Krx,
                    day: *day,
                    bars: bars.as_slice(),
                })
                .collect();
            writer.put_minute_days(&writes).await.unwrap();
        }
        let insert_elapsed = insert_start.elapsed();

        let total_encoded_bytes: i64 = sqlx::query_scalar("SELECT SUM(LENGTH(body)) FROM minute_days")
            .fetch_one(&writer.write)
            .await
            .unwrap();
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&writer.write).await.unwrap();
        let db_bytes = std::fs::metadata(&path).unwrap().len();
        let reader = writer.reader();

        let _ = black_box(reader.minute_days("000250", HistoryVenue::Krx, last_day, 245).await.unwrap());
        let _ = black_box(reader.minute_day_all_symbols(HistoryVenue::Krx, last_day).await.unwrap());

        let runs = 11usize;
        let mut read_3d = Vec::with_capacity(runs);
        let mut read_143d = Vec::with_capacity(runs);
        let mut read_245d = Vec::with_capacity(runs);
        let mut read_all_500 = Vec::with_capacity(runs);

        for _ in 0..runs {
            let t0 = Instant::now();
            let r3 = reader.minute_days("000250", HistoryVenue::Krx, last_day, 3).await.unwrap();
            read_3d.push(t0.elapsed());
            assert_eq!(r3.len(), 3);
            let _ = black_box(r3.iter().map(|m| m.bars.len()).sum::<usize>());

            let t1 = Instant::now();
            let r143 = reader.minute_days("000250", HistoryVenue::Krx, last_day, 143).await.unwrap();
            read_143d.push(t1.elapsed());
            assert_eq!(r143.len(), 143);
            let _ = black_box(r143.iter().map(|m| m.bars.len()).sum::<usize>());

            let t2 = Instant::now();
            let r245 = reader.minute_days("000250", HistoryVenue::Krx, last_day, 245).await.unwrap();
            read_245d.push(t2.elapsed());
            assert_eq!(r245.len(), 245);
            let _ = black_box(r245.iter().map(|m| m.bars.len()).sum::<usize>());

            let t3 = Instant::now();
            let all = reader.minute_day_all_symbols(HistoryVenue::Krx, last_day).await.unwrap();
            read_all_500.push(t3.elapsed());
            assert_eq!(all.len(), symbol_count);
            let _ = black_box(all.iter().map(|s| s.bars.len()).sum::<usize>());
        }

        let (m3, min3, max3) = summarize_ms(&mut read_3d);
        let (m143, min143, max143) = summarize_ms(&mut read_143d);
        let (m245, min245, max245) = summarize_ms(&mut read_245d);
        let (mall, minall, maxall) = summarize_ms(&mut read_all_500);

        println!(
            "history perf: symbols={symbol_count} days={day_count} total_bars={total_bars} insert={:.2}s db_mb={:.2} payload_bytes_per_bar={:.2} db_bytes_per_bar={:.2}",
            insert_elapsed.as_secs_f64(),
            db_bytes as f64 / (1024.0 * 1024.0),
            total_encoded_bytes as f64 / total_bars as f64,
            db_bytes as f64 / total_bars as f64,
        );
        println!("  1sym   3d: median={m3:.2}ms (min={min3:.2}ms max={max3:.2}ms)");
        println!("  1sym 143d: median={m143:.2}ms (min={min143:.2}ms max={max143:.2}ms)");
        println!("  1sym 245d: median={m245:.2}ms (min={min245:.2}ms max={max245:.2}ms)");
        println!("500sym   1d: median={mall:.2}ms (min={minall:.2}ms max={maxall:.2}ms)");
    }
}
