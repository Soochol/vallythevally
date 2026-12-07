use std::collections::BTreeSet;

use domain::{Feed, KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use sqlx::{Row, SqliteConnection};

use super::codec::{PooledDecoder, encode_minute_day};
use super::open::HistoryWriter;
use super::read::fetch_stored_venues;
use super::schema::{day_to_int, i64_to_u64, int_to_day, kind_to_int, u64_to_i64, venue_to_int};
use super::types::{
    AdjustmentRatio, AdjustmentState, DataKind, HistoryError, MinuteBar, MinuteDay, RebuildPlan, Series,
};
use super::write::{
    PreparedDailyRow, PreparedFill, PreparedMinuteRow, insert_daily_row, insert_minute_row, prepare_daily_row,
    prepare_fill,
};

struct RawVenueWork {
    venue_int: i64,
    to_scale: Vec<(KstDate, i64, Vec<u8>)>,
    new_minutes: Vec<(i64, MinuteDay)>,
    daily_rows: Vec<PreparedDailyRow>,
    minute_fill: Option<PreparedFill>,
    daily_fill: Option<PreparedFill>,
}

struct PreparedVenueRebuild {
    venue_int: i64,
    minute_rows: Vec<PreparedMinuteRow>,
    daily_rows: Vec<PreparedDailyRow>,
    minute_fill: Option<PreparedFill>,
    daily_fill: Option<PreparedFill>,
}

fn scale_price(price: Price, ratio: AdjustmentRatio) -> Result<Price, HistoryError> {
    let num = u128::from(ratio.num());
    let den = u128::from(ratio.den());
    let scaled = (u128::from(price.centi()) * num + den / 2) / den;
    let clamped = scaled.max(1);
    let centi = u64::try_from(clamped).map_err(|_| HistoryError::IntegerOutOfRange("scaled_price"))?;
    Price::from_centi(centi).ok_or_else(|| HistoryError::Corrupt("scaled price was zero".to_owned()))
}

fn scale_volume(volume: u64, ratio: AdjustmentRatio) -> Result<u64, HistoryError> {
    let num = u128::from(ratio.num());
    let den = u128::from(ratio.den());
    let scaled = (u128::from(volume) * den + num / 2) / num;
    u64::try_from(scaled).map_err(|_| HistoryError::IntegerOutOfRange("scaled_volume"))
}

fn scale_minute_day(day: &MinuteDay, ratio: AdjustmentRatio) -> Result<MinuteDay, HistoryError> {
    let mut bars = Vec::with_capacity(day.bars().len());
    for bar in day.bars() {
        let ohlcv = bar.ohlcv();
        let open = scale_price(ohlcv.open(), ratio)?;
        let high = scale_price(ohlcv.high(), ratio)?;
        let low = scale_price(ohlcv.low(), ratio)?;
        let close = scale_price(ohlcv.close(), ratio)?;
        let volume = scale_volume(ohlcv.volume().0, ratio)?;
        let scaled_ohlcv = Ohlcv::try_new(open, high, low, close, Volume(volume))
            .map_err(|e| HistoryError::Corrupt(format!("scaled ohlcv invariant failed: {e}")))?;
        bars.push(MinuteBar::new(bar.minute(), scaled_ohlcv, bar.traded_won()));
    }
    MinuteDay::new(day.day(), bars)
}

fn encode_rebuild_venues(
    symbol: String,
    ratio: AdjustmentRatio,
    work: Vec<RawVenueWork>,
) -> Result<Vec<PreparedVenueRebuild>, HistoryError> {
    let mut decoder = PooledDecoder::checkout()?;
    let mut prepared = Vec::with_capacity(work.len());
    for item in work {
        let mut minute_rows = Vec::with_capacity(item.to_scale.len() + item.new_minutes.len());
        for (day, expected_bars, body) in item.to_scale {
            let decoded = decoder.decode_with_count(day, expected_bars, &body)?;
            let scaled = scale_minute_day(&decoded, ratio)?;
            let encoded = encode_minute_day(&scaled)?;
            let bars = i64::try_from(scaled.bars().len())
                .map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
            minute_rows.push(PreparedMinuteRow {
                symbol: symbol.clone(),
                venue: item.venue_int,
                day: day_to_int(day)?,
                bars,
                body: encoded,
            });
        }
        for (day_int, minute_day) in item.new_minutes {
            let encoded = encode_minute_day(&minute_day)?;
            let bars = i64::try_from(minute_day.bars().len())
                .map_err(|_| HistoryError::IntegerOutOfRange("minute_days.bars"))?;
            minute_rows.push(PreparedMinuteRow {
                symbol: symbol.clone(),
                venue: item.venue_int,
                day: day_int,
                bars,
                body: encoded,
            });
        }
        prepared.push(PreparedVenueRebuild {
            venue_int: item.venue_int,
            minute_rows,
            daily_rows: item.daily_rows,
            minute_fill: item.minute_fill,
            daily_fill: item.daily_fill,
        });
    }
    Ok(prepared)
}

async fn read_adjustment_row(
    conn: &mut SqliteConnection,
    code: StockCode,
    day: KstDate,
    day_int: i64,
) -> Result<AdjustmentRatio, HistoryError> {
    let row = sqlx::query(
        "SELECT ratio_num, ratio_den, rebuilt_on
         FROM adjustment_events
         WHERE symbol = ? AND day = ?",
    )
    .bind(code.as_str())
    .bind(day_int)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Err(HistoryError::UnknownAdjustment { code, day });
    };
    let num = i64_to_u64(row.get("ratio_num"), "adjustment_events.ratio_num")?;
    let den = i64_to_u64(row.get("ratio_den"), "adjustment_events.ratio_den")?;
    let ratio = AdjustmentRatio::new(num, den)
        .map_err(|e| HistoryError::Corrupt(format!("invalid adjustment ratio: {e}")))?;
    if let Some(rebuilt_raw) = row.get::<Option<i64>, _>("rebuilt_on") {
        let rebuilt_on = int_to_day(rebuilt_raw, "adjustment_events.rebuilt_on")?;
        return Err(HistoryError::AlreadyRebuilt { code, day, rebuilt_on });
    }
    Ok(ratio)
}

async fn ensure_all_stored_venues_covered(
    conn: &mut SqliteConnection,
    code: StockCode,
    covered: &BTreeSet<Venue>,
) -> Result<(), HistoryError> {
    let mut missing = Vec::new();
    for venue in fetch_stored_venues(conn, code).await? {
        if !covered.contains(&venue) {
            missing.push(venue);
        }
    }
    if !missing.is_empty() {
        return Err(HistoryError::IncompleteRebuildVenues { code, missing });
    }
    Ok(())
}

async fn replace_or_delete_fill(
    conn: &mut SqliteConnection,
    kind: DataKind,
    symbol: &str,
    venue: i64,
    fill: Option<&PreparedFill>,
) -> Result<(), HistoryError> {
    match fill {
        Some(fill) => {
            sqlx::query(
                "INSERT OR REPLACE INTO fill_progress (kind, symbol, venue, filled_from, earliest)
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(fill.kind)
            .bind(&fill.symbol)
            .bind(fill.venue)
            .bind(fill.filled_from)
            .bind(fill.earliest)
            .execute(&mut *conn)
            .await?;
        }
        None => {
            sqlx::query("DELETE FROM fill_progress WHERE kind = ? AND symbol = ? AND venue = ?")
                .bind(kind_to_int(kind))
                .bind(symbol)
                .bind(venue)
                .execute(&mut *conn)
                .await?;
        }
    }
    Ok(())
}

impl HistoryWriter {
    pub async fn record_adjustment(
        &self,
        code: StockCode,
        day: KstDate,
        ratio: AdjustmentRatio,
        found_on: KstDate,
    ) -> Result<AdjustmentState, HistoryError> {
        let day_int = day_to_int(day)?;
        let found_on_int = day_to_int(found_on)?;
        let num_int = u64_to_i64(ratio.num(), "adjustment_events.ratio_num")?;
        let den_int = u64_to_i64(ratio.den(), "adjustment_events.ratio_den")?;
        let symbol = code.as_str();

        let _gate = self.write_gate.lock().await;
        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT OR IGNORE INTO adjustment_events (symbol, day, ratio_num, ratio_den, found_on, rebuilt_on)
             VALUES (?, ?, ?, ?, ?, NULL)",
        )
        .bind(symbol)
        .bind(day_int)
        .bind(num_int)
        .bind(den_int)
        .bind(found_on_int)
        .execute(&mut *tx)
        .await?;

        let row = sqlx::query(
            "SELECT ratio_num, ratio_den, found_on, rebuilt_on
             FROM adjustment_events
             WHERE symbol = ? AND day = ?",
        )
        .bind(symbol)
        .bind(day_int)
        .fetch_one(&mut *tx)
        .await?;
        let stored_num = i64_to_u64(row.get("ratio_num"), "adjustment_events.ratio_num")?;
        let stored_den = i64_to_u64(row.get("ratio_den"), "adjustment_events.ratio_den")?;
        let stored_ratio = AdjustmentRatio::new(stored_num, stored_den)
            .map_err(|e| HistoryError::Corrupt(format!("invalid adjustment ratio: {e}")))?;
        let stored_found_on = int_to_day(row.get::<i64, _>("found_on"), "adjustment_events.found_on")?;
        let state = match row.get::<Option<i64>, _>("rebuilt_on") {
            Some(rebuilt_raw) => AdjustmentState::Rebuilt {
                ratio: stored_ratio,
                found_on: stored_found_on,
                rebuilt_on: int_to_day(rebuilt_raw, "adjustment_events.rebuilt_on")?,
            },
            None => AdjustmentState::Pending {
                ratio: stored_ratio,
                found_on: stored_found_on,
            },
        };
        tx.commit().await?;
        Ok(state)
    }

    pub async fn rebuild_series(&self, plan: RebuildPlan) -> Result<(), HistoryError> {
        let adjustment_day_int = day_to_int(plan.adjustment_day)?;
        let rebuilt_on_int = day_to_int(plan.rebuilt_on)?;
        let scale_cutoff_int = plan.scale_minutes_before.map(day_to_int).transpose()?;

        let mut seen_venues = BTreeSet::new();
        for venue_plan in &plan.venues {
            if !seen_venues.insert(venue_plan.venue) {
                return Err(HistoryError::DuplicateVenue(venue_plan.venue));
            }
        }

        let symbol = plan.code.as_str().to_owned();
        let mut raw_work = Vec::with_capacity(plan.venues.len());
        for venue_plan in plan.venues {
            let feed = Feed::Stock(plan.code, venue_plan.venue);
            let venue_int = venue_to_int(venue_plan.venue);
            let minute_fill = venue_plan
                .minute_fill
                .map(|b| prepare_fill(Series::Minute(feed), b))
                .transpose()?;
            let daily_fill = venue_plan
                .daily_fill
                .map(|b| prepare_fill(Series::Daily(feed), b))
                .transpose()?;

            let mut new_minutes = Vec::with_capacity(venue_plan.minute_days.len());
            let mut replaced_days = BTreeSet::new();
            for minute_day in venue_plan.minute_days {
                let day_int = day_to_int(minute_day.day())?;
                replaced_days.insert(day_int);
                new_minutes.push((day_int, minute_day));
            }

            let mut daily_rows = Vec::with_capacity(venue_plan.daily_bars.len());
            for bar in &venue_plan.daily_bars {
                daily_rows.push(prepare_daily_row(feed, bar)?);
            }

            raw_work.push((venue_int, replaced_days, new_minutes, daily_rows, minute_fill, daily_fill));
        }

        let _gate = self.write_gate.lock().await;
        let mut conn = self.write.acquire().await?;
        let ratio = read_adjustment_row(&mut conn, plan.code, plan.adjustment_day, adjustment_day_int).await?;
        ensure_all_stored_venues_covered(&mut conn, plan.code, &seen_venues).await?;

        let mut work_items = Vec::with_capacity(raw_work.len());
        for (venue_int, replaced_days, new_minutes, daily_rows, minute_fill, daily_fill) in raw_work {
            let mut to_scale = Vec::new();
            if let Some(cutoff_int) = scale_cutoff_int {
                let rows = sqlx::query(
                    "SELECT day, bars, body
                     FROM minute_days
                     WHERE symbol = ? AND venue = ? AND day < ?
                     ORDER BY day ASC",
                )
                .bind(&symbol)
                .bind(venue_int)
                .bind(cutoff_int)
                .fetch_all(&mut *conn)
                .await?;
                for row in rows {
                    let day_int: i64 = row.get("day");
                    if replaced_days.contains(&day_int) {
                        continue;
                    }
                    let day = int_to_day(day_int, "minute_days.day")?;
                    let bars: i64 = row.get("bars");
                    let body: Vec<u8> = row.get("body");
                    to_scale.push((day, bars, body));
                }
            }
            work_items.push(RawVenueWork {
                venue_int,
                to_scale,
                new_minutes,
                daily_rows,
                minute_fill,
                daily_fill,
            });
        }
        drop(conn);

        let symbol_for_task = symbol.clone();
        let prepared_venues = tokio::task::spawn_blocking(move || {
            encode_rebuild_venues(symbol_for_task, ratio, work_items)
        })
        .await
        .map_err(|e| HistoryError::Codec(format!("rebuild encode task failed: {e}")))??;

        let mut tx = self.write.begin_with("BEGIN IMMEDIATE").await?;
        let _ = read_adjustment_row(&mut tx, plan.code, plan.adjustment_day, adjustment_day_int).await?;
        ensure_all_stored_venues_covered(&mut tx, plan.code, &seen_venues).await?;

        for venue in &prepared_venues {
            match scale_cutoff_int {
                Some(cutoff_int) => {
                    sqlx::query("DELETE FROM minute_days WHERE symbol = ? AND venue = ? AND day < ?")
                        .bind(&symbol)
                        .bind(venue.venue_int)
                        .bind(cutoff_int)
                        .execute(&mut *tx)
                        .await?;
                }
                None => {
                    sqlx::query("DELETE FROM minute_days WHERE symbol = ? AND venue = ?")
                        .bind(&symbol)
                        .bind(venue.venue_int)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            for row in &venue.minute_rows {
                insert_minute_row(&mut tx, row).await?;
            }

            sqlx::query("DELETE FROM daily_bars WHERE symbol = ? AND venue = ?")
                .bind(&symbol)
                .bind(venue.venue_int)
                .execute(&mut *tx)
                .await?;
            for row in &venue.daily_rows {
                insert_daily_row(&mut tx, row).await?;
            }

            replace_or_delete_fill(&mut tx, DataKind::Minute, &symbol, venue.venue_int, venue.minute_fill.as_ref())
                .await?;
            replace_or_delete_fill(&mut tx, DataKind::Daily, &symbol, venue.venue_int, venue.daily_fill.as_ref())
                .await?;
        }

        let updated = sqlx::query(
            "UPDATE adjustment_events
             SET rebuilt_on = ?
             WHERE symbol = ? AND day = ? AND rebuilt_on IS NULL",
        )
        .bind(rebuilt_on_int)
        .bind(&symbol)
        .bind(adjustment_day_int)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(HistoryError::Corrupt(format!(
                "expected 1 adjustment row updated for {} on {}, got {}",
                symbol,
                plan.adjustment_day,
                updated.rows_affected()
            )));
        }

        tx.commit().await?;
        Ok(())
    }
}
