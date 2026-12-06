use std::collections::BTreeMap;

use domain::{Feed, KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection};

use super::codec::{checkout_decoder, decode_minute_day_with_count, return_decoder};
use super::open::HistoryReader;
use super::schema::{
    day_to_int, feed_key, i64_to_u64, int_to_day, int_to_kind, int_to_side, int_to_unit, kind_to_int,
    minute_venue_to_int, opt_i64_to_u64, parse_feed, parse_stock_code, series_key, venue_to_int,
};
use super::types::{
    AdjustmentRatio, BasisPoints, CreditDay, DailyBar, DataKind, ForeignHoldingDay, HistoryError, InvestorDay,
    InvestorFlows, MinuteDay, MinuteVenue, PendingAdjustment, ProgramDay, Series, SeriesRead,
};

const INLINE_DECODE_THRESHOLD: usize = 16;
const PARALLEL_SERIES_DECODE_THRESHOLD: usize = 64;
const MAX_SERIES_DECODE_THREADS: usize = 4;
const MAX_DECODE_THREADS: usize = 8;

async fn judge_series_tx(
    conn: &mut SqliteConnection,
    series: Series,
) -> Result<Option<(KstDate, KstDate)>, HistoryError> {
    let (kind_int, symbol, venue_int) = series_key(series);
    let check_pending = matches!(series, Series::Minute(Feed::Stock(..)) | Series::Daily(Feed::Stock(..)));
    let row = sqlx::query(
        "SELECT
           (SELECT filled_from FROM fill_progress WHERE kind = ? AND symbol = ? AND venue = ?) AS filled_from,
           (SELECT sealed_through FROM seals WHERE kind = ?) AS sealed_through,
           (CASE WHEN ? THEN EXISTS (SELECT 1 FROM adjustment_events WHERE symbol = ? AND rebuilt_on IS NULL) ELSE 0 END) AS has_pending",
    )
    .bind(kind_int)
    .bind(&symbol)
    .bind(venue_int)
    .bind(kind_int)
    .bind(check_pending)
    .bind(&symbol)
    .fetch_one(&mut *conn)
    .await?;

    let Some(filled_from_raw) = row.get::<Option<i64>, _>("filled_from") else {
        return Ok(None);
    };
    let Some(sealed_raw) = row.get::<Option<i64>, _>("sealed_through") else {
        return Ok(None);
    };
    if row.get::<bool, _>("has_pending") {
        return Ok(None);
    }

    let filled_from = int_to_day(filled_from_raw, "fill_progress.filled_from")?;
    let sealed_through = int_to_day(sealed_raw, "seals.sealed_through")?;
    if filled_from > sealed_through {
        return Ok(None);
    }

    Ok(Some((filled_from, sealed_through)))
}

fn decode_minute_rows(rows: Vec<SqliteRow>) -> Result<Vec<MinuteDay>, HistoryError> {
    if rows.len() < PARALLEL_SERIES_DECODE_THRESHOLD {
        let mut out = Vec::with_capacity(rows.len());
        for row in &rows {
            let day = int_to_day(row.get::<i64, usize>(0), "minute_days.day")?;
            let expected_bars: i64 = row.get(1);
            let body: &[u8] = row.get(2);
            out.push(decode_minute_day_with_count(day, expected_bars, body)?);
        }
        return Ok(out);
    }

    let threads = std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .min(MAX_SERIES_DECODE_THREADS)
        .min(rows.len())
        .max(1);
    let chunk_size = rows.len().div_ceil(threads);
    let chunk_results = std::thread::scope(|scope| {
        let handles: Vec<_> = rows
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    let mut decoder = checkout_decoder()?;
                    let mut part = Vec::with_capacity(chunk.len());
                    let res = (|| {
                        for row in chunk {
                            let day = int_to_day(row.get::<i64, usize>(0), "minute_days.day")?;
                            let expected_bars: i64 = row.get(1);
                            let body: &[u8] = row.get(2);
                            part.push(decoder.decode_with_count(day, expected_bars, body)?);
                        }
                        Ok::<_, HistoryError>(part)
                    })();
                    return_decoder(decoder);
                    res
                })
            })
            .collect();
        let mut results = Vec::with_capacity(handles.len());
        for handle in handles {
            match handle.join() {
                Ok(res) => results.push(res),
                Err(_) => results.push(Err(HistoryError::Codec("minute decode worker panicked".to_owned()))),
            }
        }
        results
    });

    let mut out = Vec::with_capacity(rows.len());
    for part in chunk_results {
        out.extend(part?);
    }
    Ok(out)
}

fn decode_minute_all_parallel(
    venue_int: i64,
    day: KstDate,
    rows: Vec<SqliteRow>,
) -> Result<Vec<(Feed, MinuteDay)>, HistoryError> {
    let threads = std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .min(MAX_DECODE_THREADS)
        .min(rows.len())
        .max(1);
    let chunk_size = rows.len().div_ceil(threads);
    let chunk_results = std::thread::scope(|scope| {
        let handles: Vec<_> = rows
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    let mut decoder = checkout_decoder()?;
                    let mut part = Vec::with_capacity(chunk.len());
                    let res = (|| {
                        for row in chunk {
                            let symbol: &str = row.get(0);
                            let expected_bars: i64 = row.get(1);
                            let body: &[u8] = row.get(2);
                            let feed = parse_feed(symbol, venue_int)?;
                            let minute_day = decoder.decode_with_count(day, expected_bars, body)?;
                            part.push((feed, minute_day));
                        }
                        Ok::<_, HistoryError>(part)
                    })();
                    return_decoder(decoder);
                    res
                })
            })
            .collect();
        let mut results = Vec::with_capacity(handles.len());
        for handle in handles {
            match handle.join() {
                Ok(res) => results.push(res),
                Err(_) => results.push(Err(HistoryError::Codec("minute decode worker panicked".to_owned()))),
            }
        }
        results
    });

    let mut out = Vec::with_capacity(rows.len());
    for part in chunk_results {
        out.extend(part?);
    }
    Ok(out)
}

fn decode_basis_points(raw: i64, field: &'static str) -> Result<BasisPoints, HistoryError> {
    let val = u16::try_from(raw).map_err(|_| HistoryError::Corrupt(format!("invalid {field}: {raw}")))?;
    BasisPoints::new(val).map_err(|e| HistoryError::Corrupt(format!("invalid {field}: {e}")))
}

fn decode_price(raw: i64, field: &'static str) -> Result<Price, HistoryError> {
    let centi = i64_to_u64(raw, field)?;
    Price::from_centi(centi).ok_or_else(|| HistoryError::Corrupt(format!("zero price in {field}")))
}

impl HistoryReader {
    pub async fn minute_days_newest_first(
        &self,
        feed: Feed,
        through: KstDate,
        max_days: usize,
    ) -> Result<SeriesRead<Vec<MinuteDay>>, HistoryError> {
        let _ = day_to_int(through)?;
        let (symbol, venue_int) = feed_key(feed);
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::Minute(feed)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_through = through.min(sealed_through);
        if max_days == 0 || eff_through < filled_from {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let limit_i64 = i64::try_from(max_days).unwrap_or(i64::MAX);
        let rows = sqlx::query(
            "SELECT day, bars, body
             FROM minute_days
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day DESC
             LIMIT ?",
        )
        .bind(&symbol)
        .bind(venue_int)
        .bind(day_to_int(filled_from)?)
        .bind(day_to_int(eff_through)?)
        .bind(limit_i64)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let decoded = if rows.len() <= INLINE_DECODE_THRESHOLD {
            decode_minute_rows(rows)?
        } else {
            tokio::task::spawn_blocking(move || decode_minute_rows(rows))
                .await
                .map_err(|e| HistoryError::Codec(format!("minute decode task failed: {e}")))??
        };

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: decoded,
        })
    }

    pub async fn daily_bars(
        &self,
        feed: Feed,
        from: KstDate,
        through: KstDate,
    ) -> Result<SeriesRead<Vec<DailyBar>>, HistoryError> {
        let _ = day_to_int(from)?;
        let _ = day_to_int(through)?;
        let (symbol, venue_int) = feed_key(feed);
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::Daily(feed)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_from = from.max(filled_from);
        let eff_through = through.min(sealed_through);
        if eff_from > eff_through {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let rows = sqlx::query(
            "SELECT day, open, high, low, close, volume, traded_won
             FROM daily_bars
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(&symbol)
        .bind(venue_int)
        .bind(day_to_int(eff_from)?)
        .bind(day_to_int(eff_through)?)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let day = int_to_day(row.get::<i64, _>("day"), "daily_bars.day")?;
            let open = decode_price(row.get("open"), "daily_bars.open")?;
            let high = decode_price(row.get("high"), "daily_bars.high")?;
            let low = decode_price(row.get("low"), "daily_bars.low")?;
            let close = decode_price(row.get("close"), "daily_bars.close")?;
            let volume = Volume(i64_to_u64(row.get("volume"), "daily_bars.volume")?);
            let ohlcv = Ohlcv::try_new(open, high, low, close, volume)
                .map_err(|e| HistoryError::Corrupt(format!("invalid daily_bars ohlcv on {day}: {e}")))?;
            let traded_won = opt_i64_to_u64(row.get("traded_won"), "daily_bars.traded_won")?;
            out.push(DailyBar { day, ohlcv, traded_won });
        }

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: out,
        })
    }

    pub async fn investor_days(
        &self,
        code: StockCode,
        venue: Venue,
        from: KstDate,
        through: KstDate,
    ) -> Result<SeriesRead<Vec<InvestorDay>>, HistoryError> {
        let _ = day_to_int(from)?;
        let _ = day_to_int(through)?;
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::Investor(code, venue)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_from = from.max(filled_from);
        let eff_through = through.min(sealed_through);
        if eff_from > eff_through {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let rows = sqlx::query(
            "SELECT day, side, unit, individual, foreign_, institution, fin_invest, insurance, trust,
                    etc_fin, bank, pension, private_fund, nation, etc_corp, domestic_foreign
             FROM investor_days
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC, side ASC, unit ASC",
        )
        .bind(code.as_str())
        .bind(venue_to_int(venue))
        .bind(day_to_int(eff_from)?)
        .bind(day_to_int(eff_through)?)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(InvestorDay {
                day: int_to_day(row.get::<i64, _>("day"), "investor_days.day")?,
                side: int_to_side(row.get("side"))?,
                unit: int_to_unit(row.get("unit"))?,
                flows: InvestorFlows {
                    individual: opt_i64_to_u64(row.get("individual"), "investor_days.individual")?,
                    foreign: opt_i64_to_u64(row.get("foreign_"), "investor_days.foreign_")?,
                    institution: opt_i64_to_u64(row.get("institution"), "investor_days.institution")?,
                    fin_invest: opt_i64_to_u64(row.get("fin_invest"), "investor_days.fin_invest")?,
                    insurance: opt_i64_to_u64(row.get("insurance"), "investor_days.insurance")?,
                    trust: opt_i64_to_u64(row.get("trust"), "investor_days.trust")?,
                    etc_fin: opt_i64_to_u64(row.get("etc_fin"), "investor_days.etc_fin")?,
                    bank: opt_i64_to_u64(row.get("bank"), "investor_days.bank")?,
                    pension: opt_i64_to_u64(row.get("pension"), "investor_days.pension")?,
                    private_fund: opt_i64_to_u64(row.get("private_fund"), "investor_days.private_fund")?,
                    nation: opt_i64_to_u64(row.get("nation"), "investor_days.nation")?,
                    etc_corp: opt_i64_to_u64(row.get("etc_corp"), "investor_days.etc_corp")?,
                    domestic_foreign: opt_i64_to_u64(row.get("domestic_foreign"), "investor_days.domestic_foreign")?,
                },
            });
        }

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: out,
        })
    }

    pub async fn program_days(
        &self,
        code: StockCode,
        venue: Venue,
        from: KstDate,
        through: KstDate,
    ) -> Result<SeriesRead<Vec<ProgramDay>>, HistoryError> {
        let _ = day_to_int(from)?;
        let _ = day_to_int(through)?;
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::Program(code, venue)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_from = from.max(filled_from);
        let eff_through = through.min(sealed_through);
        if eff_from > eff_through {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let rows = sqlx::query(
            "SELECT day, buy_qty, sell_qty, buy_won, sell_won
             FROM program_days
             WHERE symbol = ? AND venue = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(code.as_str())
        .bind(venue_to_int(venue))
        .bind(day_to_int(eff_from)?)
        .bind(day_to_int(eff_through)?)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(ProgramDay {
                day: int_to_day(row.get::<i64, _>("day"), "program_days.day")?,
                buy_qty: opt_i64_to_u64(row.get("buy_qty"), "program_days.buy_qty")?,
                sell_qty: opt_i64_to_u64(row.get("sell_qty"), "program_days.sell_qty")?,
                buy_won: opt_i64_to_u64(row.get("buy_won"), "program_days.buy_won")?,
                sell_won: opt_i64_to_u64(row.get("sell_won"), "program_days.sell_won")?,
            });
        }

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: out,
        })
    }

    pub async fn foreign_days(
        &self,
        code: StockCode,
        from: KstDate,
        through: KstDate,
    ) -> Result<SeriesRead<Vec<ForeignHoldingDay>>, HistoryError> {
        let _ = day_to_int(from)?;
        let _ = day_to_int(through)?;
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::ForeignHolding(code)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_from = from.max(filled_from);
        let eff_through = through.min(sealed_through);
        if eff_from > eff_through {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let rows = sqlx::query(
            "SELECT day, shares, weight_bp
             FROM foreign_days
             WHERE symbol = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(code.as_str())
        .bind(day_to_int(eff_from)?)
        .bind(day_to_int(eff_through)?)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(ForeignHoldingDay {
                day: int_to_day(row.get::<i64, _>("day"), "foreign_days.day")?,
                shares: i64_to_u64(row.get("shares"), "foreign_days.shares")?,
                weight: decode_basis_points(row.get("weight_bp"), "foreign_days.weight_bp")?,
            });
        }

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: out,
        })
    }

    pub async fn credit_days(
        &self,
        code: StockCode,
        from: KstDate,
        through: KstDate,
    ) -> Result<SeriesRead<Vec<CreditDay>>, HistoryError> {
        let _ = day_to_int(from)?;
        let _ = day_to_int(through)?;
        let mut tx = self.pool.begin().await?;
        let Some((filled_from, sealed_through)) = judge_series_tx(&mut tx, Series::Credit(code)).await? else {
            tx.rollback().await?;
            return Ok(SeriesRead::CurrentPath);
        };
        let eff_from = from.max(filled_from);
        let eff_through = through.min(sealed_through);
        if eff_from > eff_through {
            tx.rollback().await?;
            return Ok(SeriesRead::History {
                from: filled_from,
                through: sealed_through,
                rows: Vec::new(),
            });
        }
        let rows = sqlx::query(
            "SELECT day, balance_bp
             FROM credit_days
             WHERE symbol = ? AND day >= ? AND day <= ?
             ORDER BY day ASC",
        )
        .bind(code.as_str())
        .bind(day_to_int(eff_from)?)
        .bind(day_to_int(eff_through)?)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(CreditDay {
                day: int_to_day(row.get::<i64, _>("day"), "credit_days.day")?,
                balance_rate: decode_basis_points(row.get("balance_bp"), "credit_days.balance_bp")?,
            });
        }

        Ok(SeriesRead::History {
            from: filled_from,
            through: sealed_through,
            rows: out,
        })
    }

    pub async fn minute_day_all(
        &self,
        venue: MinuteVenue,
        day: KstDate,
    ) -> Result<Option<Vec<(Feed, MinuteDay)>>, HistoryError> {
        let day_int = day_to_int(day)?;
        let venue_int = minute_venue_to_int(venue);
        let mut tx = self.pool.begin().await?;
        let sealed_raw: Option<i64> = sqlx::query_scalar("SELECT sealed_through FROM seals WHERE kind = ?")
            .bind(kind_to_int(DataKind::Minute))
            .fetch_optional(&mut *tx)
            .await?;
        let Some(sealed_raw) = sealed_raw else {
            tx.rollback().await?;
            return Ok(None);
        };
        let sealed_through = int_to_day(sealed_raw, "seals.sealed_through")?;
        if day > sealed_through {
            tx.rollback().await?;
            return Ok(None);
        }

        let rows = sqlx::query(
            "SELECT m.symbol, m.bars, m.body
             FROM minute_days m
             INNER JOIN fill_progress fp
               ON fp.kind = ? AND fp.symbol = m.symbol AND fp.venue = m.venue
             WHERE m.venue = ?
               AND m.day = ?
               AND fp.filled_from <= ?
               AND NOT EXISTS (
                 SELECT 1 FROM adjustment_events ae
                 WHERE ae.symbol = m.symbol AND ae.rebuilt_on IS NULL
               )
             ORDER BY m.symbol ASC",
        )
        .bind(kind_to_int(DataKind::Minute))
        .bind(venue_int)
        .bind(day_int)
        .bind(day_int)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;

        let decoded = if rows.len() <= INLINE_DECODE_THRESHOLD {
            let mut out = Vec::with_capacity(rows.len());
            for row in &rows {
                let symbol: &str = row.get(0);
                let expected_bars: i64 = row.get(1);
                let body: &[u8] = row.get(2);
                let feed = parse_feed(symbol, venue_int)?;
                let minute_day = decode_minute_day_with_count(day, expected_bars, body)?;
                out.push((feed, minute_day));
            }
            out
        } else {
            tokio::task::spawn_blocking(move || decode_minute_all_parallel(venue_int, day, rows))
                .await
                .map_err(|e| HistoryError::Codec(format!("minute decode task failed: {e}")))??
        };

        Ok(Some(decoded))
    }

    pub async fn seals(&self) -> Result<BTreeMap<DataKind, KstDate>, HistoryError> {
        let rows = sqlx::query("SELECT kind, sealed_through FROM seals ORDER BY kind ASC")
            .fetch_all(&self.pool)
            .await?;
        let mut out = BTreeMap::new();
        for row in rows {
            let kind = int_to_kind(row.get("kind"))?;
            let day = int_to_day(row.get::<i64, _>("sealed_through"), "seals.sealed_through")?;
            out.insert(kind, day);
        }
        Ok(out)
    }

    pub async fn pending_adjustments(&self) -> Result<Vec<PendingAdjustment>, HistoryError> {
        let rows = sqlx::query(
            "SELECT symbol, day, ratio_num, ratio_den, found_on
             FROM adjustment_events
             WHERE rebuilt_on IS NULL
             ORDER BY symbol ASC, day ASC",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let symbol: String = row.get("symbol");
            let code = parse_stock_code(&symbol)?;
            let day = int_to_day(row.get::<i64, _>("day"), "adjustment_events.day")?;
            let num = i64_to_u64(row.get("ratio_num"), "adjustment_events.ratio_num")?;
            let den = i64_to_u64(row.get("ratio_den"), "adjustment_events.ratio_den")?;
            let ratio = AdjustmentRatio::new(num, den)
                .map_err(|e| HistoryError::Corrupt(format!("invalid adjustment ratio: {e}")))?;
            let found_on = int_to_day(row.get::<i64, _>("found_on"), "adjustment_events.found_on")?;
            out.push(PendingAdjustment { code, day, ratio, found_on });
        }
        Ok(out)
    }
}
