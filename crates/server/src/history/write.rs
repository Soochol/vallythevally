use domain::{Feed, KstDate, StockCode, Venue};
use sqlx::SqliteConnection;

use super::codec::encode_minute_day;
use super::open::{HistoryReader, HistoryWriter};
use super::schema::{
    day_to_int, feed_key, int_to_day, kind_to_int, opt_u64_to_i64, series_key, side_to_int, u64_to_i64, unit_to_int,
    venue_to_int,
};
use super::types::{
    CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryError, InvestorDay, MinuteDay, ProgramDay,
    Series,
};

const MAX_ENCODE_THREADS: usize = 8;
const PARALLEL_ENCODE_THRESHOLD: usize = 16;

pub(super) struct PreparedMinuteRow {
    pub(super) symbol: String,
    pub(super) venue: i64,
    pub(super) day: i64,
    pub(super) bars: i64,
    pub(super) body: Vec<u8>,
}

pub(super) struct PreparedDailyRow {
    pub(super) symbol: String,
    pub(super) venue: i64,
    pub(super) day: i64,
    pub(super) open: i64,
    pub(super) high: i64,
    pub(super) low: i64,
    pub(super) close: i64,
    pub(super) volume: i64,
    pub(super) traded_won: Option<i64>,
}

struct PreparedInvestorRow {
    symbol: String,
    venue: i64,
    day: i64,
    side: i64,
    unit: i64,
    flows: [Option<i64>; 13],
}

struct PreparedProgramRow {
    symbol: String,
    venue: i64,
    day: i64,
    buy_qty: Option<i64>,
    sell_qty: Option<i64>,
    buy_won: Option<i64>,
    sell_won: Option<i64>,
}

struct PreparedForeignRow {
    symbol: String,
    day: i64,
    shares: i64,
    weight_bp: i64,
}

struct PreparedCreditRow {
    symbol: String,
    day: i64,
    balance_bp: i64,
}

pub(super) struct PreparedFill {
    pub(super) kind: i64,
    pub(super) symbol: String,
    pub(super) venue: i64,
    pub(super) filled_from: i64,
    pub(super) earliest: Option<i64>,
}

pub(super) fn prepare_fill(series: Series, bound: FillBound) -> Result<PreparedFill, HistoryError> {
    let (kind, symbol, venue) = series_key(series);
    let filled_from = day_to_int(bound.filled_from)?;
    let earliest = bound.earliest.map(day_to_int).transpose()?;
    Ok(PreparedFill {
        kind,
        symbol,
        venue,
        filled_from,
        earliest,
    })
}

pub(super) fn prepare_daily_row(feed: Feed, bar: &DailyBar) -> Result<PreparedDailyRow, HistoryError> {
    let (symbol, venue) = feed_key(feed);
    let ohlcv = bar.ohlcv;
    Ok(PreparedDailyRow {
        symbol,
        venue,
        day: day_to_int(bar.day)?,
        open: u64_to_i64(ohlcv.open().centi(), "daily_bars.open")?,
        high: u64_to_i64(ohlcv.high().centi(), "daily_bars.high")?,
        low: u64_to_i64(ohlcv.low().centi(), "daily_bars.low")?,
        close: u64_to_i64(ohlcv.close().centi(), "daily_bars.close")?,
        volume: u64_to_i64(ohlcv.volume().0, "daily_bars.volume")?,
        traded_won: opt_u64_to_i64(bar.traded_won, "daily_bars.traded_won")?,
    })
}

fn prepare_investor_row(code: StockCode, venue: Venue, row: &InvestorDay) -> Result<PreparedInvestorRow, HistoryError> {
    let f = row.flows;
    Ok(PreparedInvestorRow {
        symbol: code.as_str().to_owned(),
        venue: venue_to_int(venue),
        day: day_to_int(row.day)?,
        side: side_to_int(row.side),
        unit: unit_to_int(row.unit),
        flows: [
            opt_u64_to_i64(f.individual, "investor_days.individual")?,
            opt_u64_to_i64(f.foreign, "investor_days.foreign_")?,
            opt_u64_to_i64(f.institution, "investor_days.institution")?,
            opt_u64_to_i64(f.fin_invest, "investor_days.fin_invest")?,
            opt_u64_to_i64(f.insurance, "investor_days.insurance")?,
            opt_u64_to_i64(f.trust, "investor_days.trust")?,
            opt_u64_to_i64(f.etc_fin, "investor_days.etc_fin")?,
            opt_u64_to_i64(f.bank, "investor_days.bank")?,
            opt_u64_to_i64(f.pension, "investor_days.pension")?,
            opt_u64_to_i64(f.private_fund, "investor_days.private_fund")?,
            opt_u64_to_i64(f.nation, "investor_days.nation")?,
            opt_u64_to_i64(f.etc_corp, "investor_days.etc_corp")?,
            opt_u64_to_i64(f.domestic_foreign, "investor_days.domestic_foreign")?,
        ],
    })
}

fn prepare_program_row(code: StockCode, venue: Venue, row: &ProgramDay) -> Result<PreparedProgramRow, HistoryError> {
    Ok(PreparedProgramRow {
        symbol: code.as_str().to_owned(),
        venue: venue_to_int(venue),
        day: day_to_int(row.day)?,
        buy_qty: opt_u64_to_i64(row.buy_qty, "program_days.buy_qty")?,
        sell_qty: opt_u64_to_i64(row.sell_qty, "program_days.sell_qty")?,
        buy_won: opt_u64_to_i64(row.buy_won, "program_days.buy_won")?,
        sell_won: opt_u64_to_i64(row.sell_won, "program_days.sell_won")?,
    })
}

fn prepare_foreign_row(code: StockCode, row: &ForeignHoldingDay) -> Result<PreparedForeignRow, HistoryError> {
    Ok(PreparedForeignRow {
        symbol: code.as_str().to_owned(),
        day: day_to_int(row.day)?,
        shares: u64_to_i64(row.shares, "foreign_days.shares")?,
        weight_bp: i64::from(row.weight.get()),
    })
}

fn prepare_credit_row(code: StockCode, row: &CreditDay) -> Result<PreparedCreditRow, HistoryError> {
    Ok(PreparedCreditRow {
        symbol: code.as_str().to_owned(),
        day: day_to_int(row.day)?,
        balance_bp: i64::from(row.balance_rate.get()),
    })
}

async fn encode_minute_rows(
    items: Vec<(String, i64, i64, MinuteDay)>,
) -> Result<Vec<PreparedMinuteRow>, HistoryError> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(move || encode_minute_rows_sync(items))
        .await
        .map_err(|e| HistoryError::Codec(format!("minute encode task failed: {e}")))?
}

fn encode_minute_rows_sync(
    items: Vec<(String, i64, i64, MinuteDay)>,
) -> Result<Vec<PreparedMinuteRow>, HistoryError> {
    if items.len() <= PARALLEL_ENCODE_THRESHOLD {
        let mut out = Vec::with_capacity(items.len());
        for (symbol, venue, day, minute_day) in items {
            let bars = i64::try_from(minute_day.bars().len())
                .map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
            let body = encode_minute_day(&minute_day)?;
            out.push(PreparedMinuteRow {
                symbol,
                venue,
                day,
                bars,
                body,
            });
        }
        return Ok(out);
    }

    let threads = std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .min(MAX_ENCODE_THREADS)
        .min(items.len())
        .max(1);
    let chunk_size = items.len().div_ceil(threads);
    let chunk_results = std::thread::scope(|scope| {
        let handles: Vec<_> = items
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    let mut part = Vec::with_capacity(chunk.len());
                    for (symbol, venue, day, minute_day) in chunk {
                        let bars = i64::try_from(minute_day.bars().len())
                            .map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
                        let body = encode_minute_day(minute_day)?;
                        part.push(PreparedMinuteRow {
                            symbol: symbol.clone(),
                            venue: *venue,
                            day: *day,
                            bars,
                            body,
                        });
                    }
                    Ok::<_, HistoryError>(part)
                })
            })
            .collect();
        let mut results = Vec::with_capacity(handles.len());
        for handle in handles {
            match handle.join() {
                Ok(res) => results.push(res),
                Err(_) => results.push(Err(HistoryError::Codec("minute encode worker panicked".to_owned()))),
            }
        }
        results
    });

    let mut out = Vec::with_capacity(items.len());
    for part in chunk_results {
        out.extend(part?);
    }
    Ok(out)
}

pub(super) async fn insert_minute_row(conn: &mut SqliteConnection, row: &PreparedMinuteRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO minute_days (symbol, venue, day, bars, body)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.venue)
    .bind(row.day)
    .bind(row.bars)
    .bind(&row.body)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

pub(super) async fn insert_daily_row(conn: &mut SqliteConnection, row: &PreparedDailyRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO daily_bars (symbol, venue, day, open, high, low, close, volume, traded_won)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.venue)
    .bind(row.day)
    .bind(row.open)
    .bind(row.high)
    .bind(row.low)
    .bind(row.close)
    .bind(row.volume)
    .bind(row.traded_won)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn insert_investor_row(conn: &mut SqliteConnection, row: &PreparedInvestorRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO investor_days (
            symbol, venue, day, side, unit,
            individual, foreign_, institution, fin_invest, insurance, trust,
            etc_fin, bank, pension, private_fund, nation, etc_corp, domestic_foreign
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.venue)
    .bind(row.day)
    .bind(row.side)
    .bind(row.unit)
    .bind(row.flows[0])
    .bind(row.flows[1])
    .bind(row.flows[2])
    .bind(row.flows[3])
    .bind(row.flows[4])
    .bind(row.flows[5])
    .bind(row.flows[6])
    .bind(row.flows[7])
    .bind(row.flows[8])
    .bind(row.flows[9])
    .bind(row.flows[10])
    .bind(row.flows[11])
    .bind(row.flows[12])
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn insert_program_row(conn: &mut SqliteConnection, row: &PreparedProgramRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO program_days (symbol, venue, day, buy_qty, sell_qty, buy_won, sell_won)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.venue)
    .bind(row.day)
    .bind(row.buy_qty)
    .bind(row.sell_qty)
    .bind(row.buy_won)
    .bind(row.sell_won)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn insert_foreign_row(conn: &mut SqliteConnection, row: &PreparedForeignRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO foreign_days (symbol, day, shares, weight_bp)
         VALUES (?, ?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.day)
    .bind(row.shares)
    .bind(row.weight_bp)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn insert_credit_row(conn: &mut SqliteConnection, row: &PreparedCreditRow) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT OR REPLACE INTO credit_days (symbol, day, balance_bp)
         VALUES (?, ?, ?)",
    )
    .bind(&row.symbol)
    .bind(row.day)
    .bind(row.balance_bp)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn upsert_extend_fill(conn: &mut SqliteConnection, fill: &PreparedFill) -> Result<(), HistoryError> {
    sqlx::query(
        "INSERT INTO fill_progress (kind, symbol, venue, filled_from, earliest)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(kind, symbol, venue) DO UPDATE SET
           filled_from = MIN(fill_progress.filled_from, excluded.filled_from),
           earliest = CASE
             WHEN fill_progress.earliest IS NULL THEN excluded.earliest
             WHEN excluded.earliest IS NULL THEN fill_progress.earliest
             ELSE MIN(fill_progress.earliest, excluded.earliest)
           END",
    )
    .bind(fill.kind)
    .bind(&fill.symbol)
    .bind(fill.venue)
    .bind(fill.filled_from)
    .bind(fill.earliest)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

enum PreparedBatch {
    Minutes(Vec<PreparedMinuteRow>),
    Daily(Vec<PreparedDailyRow>),
    Investor(Vec<PreparedInvestorRow>),
    Program(Vec<PreparedProgramRow>),
    Foreign(Vec<PreparedForeignRow>),
    Credit(Vec<PreparedCreditRow>),
}

impl HistoryWriter {
    pub fn reader(&self) -> &HistoryReader {
        &self.read
    }

    async fn commit_batch(&self, batch: PreparedBatch, fill: Option<PreparedFill>) -> Result<(), HistoryError> {
        let is_empty = match &batch {
            PreparedBatch::Minutes(v) => v.is_empty(),
            PreparedBatch::Daily(v) => v.is_empty(),
            PreparedBatch::Investor(v) => v.is_empty(),
            PreparedBatch::Program(v) => v.is_empty(),
            PreparedBatch::Foreign(v) => v.is_empty(),
            PreparedBatch::Credit(v) => v.is_empty(),
        };
        if is_empty && fill.is_none() {
            return Ok(());
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        match batch {
            PreparedBatch::Minutes(rows) => {
                for row in &rows {
                    insert_minute_row(&mut tx, row).await?;
                }
            }
            PreparedBatch::Daily(rows) => {
                for row in &rows {
                    insert_daily_row(&mut tx, row).await?;
                }
            }
            PreparedBatch::Investor(rows) => {
                for row in &rows {
                    insert_investor_row(&mut tx, row).await?;
                }
            }
            PreparedBatch::Program(rows) => {
                for row in &rows {
                    insert_program_row(&mut tx, row).await?;
                }
            }
            PreparedBatch::Foreign(rows) => {
                for row in &rows {
                    insert_foreign_row(&mut tx, row).await?;
                }
            }
            PreparedBatch::Credit(rows) => {
                for row in &rows {
                    insert_credit_row(&mut tx, row).await?;
                }
            }
        }
        if let Some(fill) = &fill {
            upsert_extend_fill(&mut tx, fill).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn put_minute_days(&self, feed: Feed, days: &[MinuteDay]) -> Result<(), HistoryError> {
        self.put_minute_days_batch(&[(feed, days)]).await
    }

    pub async fn put_minute_days_batch(&self, items: &[(Feed, &[MinuteDay])]) -> Result<(), HistoryError> {
        let mut to_encode = Vec::new();
        for &(feed, days) in items {
            let (symbol, venue) = feed_key(feed);
            for day in days {
                let day_int = day_to_int(day.day())?;
                to_encode.push((symbol.clone(), venue, day_int, day.clone()));
            }
        }
        let prepared = encode_minute_rows(to_encode).await?;
        self.commit_batch(PreparedBatch::Minutes(prepared), None).await
    }

    pub async fn put_minute_days_and_extend(
        &self,
        feed: Feed,
        days: &[MinuteDay],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::Minute(feed), bound)?;
        let (symbol, venue) = feed_key(feed);
        let mut to_encode = Vec::with_capacity(days.len());
        for day in days {
            let day_int = day_to_int(day.day())?;
            to_encode.push((symbol.clone(), venue, day_int, day.clone()));
        }
        let prepared = encode_minute_rows(to_encode).await?;
        self.commit_batch(PreparedBatch::Minutes(prepared), Some(fill)).await
    }

    pub async fn put_daily_bars(&self, feed: Feed, bars: &[DailyBar]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(bars.len());
        for bar in bars {
            prepared.push(prepare_daily_row(feed, bar)?);
        }
        self.commit_batch(PreparedBatch::Daily(prepared), None).await
    }

    pub async fn put_daily_bars_batch(&self, rows: &[(Feed, DailyBar)]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for (feed, bar) in rows {
            prepared.push(prepare_daily_row(*feed, bar)?);
        }
        self.commit_batch(PreparedBatch::Daily(prepared), None).await
    }

    pub async fn put_daily_bars_and_extend(
        &self,
        feed: Feed,
        bars: &[DailyBar],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::Daily(feed), bound)?;
        let mut prepared = Vec::with_capacity(bars.len());
        for bar in bars {
            prepared.push(prepare_daily_row(feed, bar)?);
        }
        self.commit_batch(PreparedBatch::Daily(prepared), Some(fill)).await
    }

    pub async fn put_investor_days(
        &self,
        code: StockCode,
        venue: Venue,
        rows: &[InvestorDay],
    ) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_investor_row(code, venue, row)?);
        }
        self.commit_batch(PreparedBatch::Investor(prepared), None).await
    }

    pub async fn put_investor_days_batch(&self, rows: &[(StockCode, Venue, InvestorDay)]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for (code, venue, row) in rows {
            prepared.push(prepare_investor_row(*code, *venue, row)?);
        }
        self.commit_batch(PreparedBatch::Investor(prepared), None).await
    }

    pub async fn put_investor_days_and_extend(
        &self,
        code: StockCode,
        venue: Venue,
        rows: &[InvestorDay],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::Investor(code, venue), bound)?;
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_investor_row(code, venue, row)?);
        }
        self.commit_batch(PreparedBatch::Investor(prepared), Some(fill)).await
    }

    pub async fn put_program_days(
        &self,
        code: StockCode,
        venue: Venue,
        rows: &[ProgramDay],
    ) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_program_row(code, venue, row)?);
        }
        self.commit_batch(PreparedBatch::Program(prepared), None).await
    }

    pub async fn put_program_days_batch(&self, rows: &[(StockCode, Venue, ProgramDay)]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for (code, venue, row) in rows {
            prepared.push(prepare_program_row(*code, *venue, row)?);
        }
        self.commit_batch(PreparedBatch::Program(prepared), None).await
    }

    pub async fn put_program_days_and_extend(
        &self,
        code: StockCode,
        venue: Venue,
        rows: &[ProgramDay],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::Program(code, venue), bound)?;
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_program_row(code, venue, row)?);
        }
        self.commit_batch(PreparedBatch::Program(prepared), Some(fill)).await
    }

    pub async fn put_foreign_days(&self, code: StockCode, rows: &[ForeignHoldingDay]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_foreign_row(code, row)?);
        }
        self.commit_batch(PreparedBatch::Foreign(prepared), None).await
    }

    pub async fn put_foreign_days_batch(&self, rows: &[(StockCode, ForeignHoldingDay)]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for (code, row) in rows {
            prepared.push(prepare_foreign_row(*code, row)?);
        }
        self.commit_batch(PreparedBatch::Foreign(prepared), None).await
    }

    pub async fn put_foreign_days_and_extend(
        &self,
        code: StockCode,
        rows: &[ForeignHoldingDay],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::ForeignHolding(code), bound)?;
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_foreign_row(code, row)?);
        }
        self.commit_batch(PreparedBatch::Foreign(prepared), Some(fill)).await
    }

    pub async fn put_credit_days(&self, code: StockCode, rows: &[CreditDay]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_credit_row(code, row)?);
        }
        self.commit_batch(PreparedBatch::Credit(prepared), None).await
    }

    pub async fn put_credit_days_batch(&self, rows: &[(StockCode, CreditDay)]) -> Result<(), HistoryError> {
        let mut prepared = Vec::with_capacity(rows.len());
        for (code, row) in rows {
            prepared.push(prepare_credit_row(*code, row)?);
        }
        self.commit_batch(PreparedBatch::Credit(prepared), None).await
    }

    pub async fn put_credit_days_and_extend(
        &self,
        code: StockCode,
        rows: &[CreditDay],
        bound: FillBound,
    ) -> Result<(), HistoryError> {
        let fill = prepare_fill(Series::Credit(code), bound)?;
        let mut prepared = Vec::with_capacity(rows.len());
        for row in rows {
            prepared.push(prepare_credit_row(code, row)?);
        }
        self.commit_batch(PreparedBatch::Credit(prepared), Some(fill)).await
    }

    pub async fn extend_fill(&self, series: Series, bound: FillBound) -> Result<(), HistoryError> {
        self.extend_fill_batch(&[(series, bound)]).await
    }

    pub async fn extend_fill_batch(&self, items: &[(Series, FillBound)]) -> Result<(), HistoryError> {
        if items.is_empty() {
            return Ok(());
        }
        let mut prepared = Vec::with_capacity(items.len());
        for &(series, bound) in items {
            prepared.push(prepare_fill(series, bound)?);
        }
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        for fill in &prepared {
            upsert_extend_fill(&mut tx, fill).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn advance_seal(&self, kind: DataKind, day: KstDate) -> Result<KstDate, HistoryError> {
        let day_int = day_to_int(day)?;
        let kind_int = kind_to_int(kind);
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT INTO seals (kind, sealed_through) VALUES (?, ?)
             ON CONFLICT(kind) DO UPDATE SET
               sealed_through = MAX(seals.sealed_through, excluded.sealed_through)",
        )
        .bind(kind_int)
        .bind(day_int)
        .execute(&mut *tx)
        .await?;
        let current_raw: i64 = sqlx::query_scalar("SELECT sealed_through FROM seals WHERE kind = ?")
            .bind(kind_int)
            .fetch_one(&mut *tx)
            .await?;
        let sealed = int_to_day(current_raw, "seals.sealed_through")?;
        tx.commit().await?;
        Ok(sealed)
    }
}
