use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::UNIX_EPOCH;

use domain::{KstDate, StockCode};
use duckdb::types::Value;
use duckdb::{Connection, Transaction, params};

use crate::kiwoom::wire::ScreenerListing;
use crate::shared_data::daily_micro_dir;

use super::{
    DayBar, LISTING_LOST, Listed, MicroFiles, RefetchRequest, RefetchResolution, Store, StoreError, Write, base_moved_centi, date_value, exclusion_mask,
    market_name,
};

const RECORD_LISTING_HISTORY: &str = "
UPDATE listing_history SET delisted_on = coalesce((SELECT max(day) FROM daily WHERE daily.code = listing_history.code), (SELECT last_day FROM store_meta))
WHERE delisted_on IS NULL AND code NOT IN (SELECT code FROM listed);
INSERT OR REPLACE INTO listing_history SELECT code, name, listed_on, excludable_as, market, NULL FROM listed;
";

impl Store {
    pub fn replace_listing(&self, listing: &[ScreenerListing]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM listed", [])?;
        append_listing(&tx, listing)?;
        tx.execute_batch(RECORD_LISTING_HISTORY)?;
        tx.execute("DELETE FROM refetch_checks WHERE code NOT IN (SELECT code FROM listed)", [])?;
        tx.execute("DELETE FROM refetch_mismatches WHERE code NOT IN (SELECT code FROM listed)", [])?;
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn fill_lost_listing(&self, listing: &[ScreenerListing]) -> Result<Listed, StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let lost: bool = tx.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?;
        let listed = match (lost, listing.is_empty()) {
            (false, _) => Listed::Present,
            (true, true) => Listed::Lost,
            (true, false) => {
                append_listing(&tx, listing)?;
                tx.execute_batch(RECORD_LISTING_HISTORY)?;
                Listed::Filled
            }
        };
        tx.commit()?;
        if listed == Listed::Filled {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(listed)
    }

    pub fn write(&self, writes: &[Write]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        for w in writes {
            let (code, bars) = match w {
                Write::Extend { code, bars, reached_origin } => {
                    if let Some(first) = bars.first() {
                        tx.execute("DELETE FROM daily WHERE code = ? AND day >= ?", params![code.as_str(), date_value(first.day)])?;
                    }
                    tx.execute(
                        "INSERT INTO history VALUES (?, ?, false) ON CONFLICT (code) DO UPDATE SET complete = history.complete OR excluded.complete",
                        params![code.as_str(), reached_origin],
                    )?;
                    (code, bars)
                }
                Write::Replace { code, bars } => {
                    tx.execute("DELETE FROM daily WHERE code = ?", params![code.as_str()])?;
                    tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
                    tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
                    tx.execute("INSERT INTO history VALUES (?, true, false) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = false", params![code.as_str()])?;
                    (code, bars)
                }
            };
            let mut appender = tx.appender("daily")?;
            for b in bars {
                let o = &b.ohlcv;
                appender.append_row(params![code.as_str(), date_value(b.day), o.open().centi(), o.high().centi(), o.low().centi(), o.close().centi(), o.volume().0, b.traded.0])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn extend_calendar(&self, days: &[KstDate]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        {
            let mut appender = tx.appender("calendar")?;
            for &day in days {
                appender.append_row(params![date_value(day)])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn write_index_days(&self, index_code: &str, days: &[(KstDate, u64)]) -> Result<(), StoreError> {
        if days.is_empty() {
            return Ok(());
        }
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let first = days.iter().map(|(day, _)| *day).min().expect("비어 있지 않다");
        let last = days.iter().map(|(day, _)| *day).max().expect("비어 있지 않다");
        tx.execute("DELETE FROM index_daily WHERE index_code = ? AND day BETWEEN ? AND ?", params![index_code, date_value(first), date_value(last)])?;
        {
            let mut seen = HashSet::new();
            let mut appender = tx.appender("index_daily")?;
            for &(day, close_centi) in days.iter().rev().filter(|(day, _)| seen.insert(*day)) {
                appender.append_row(params![index_code, date_value(day), close_centi])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_last_day(&self, day: KstDate) -> Result<(), StoreError> {
        let conn = self.open_conn()?;
        conn.execute("UPDATE store_meta SET last_day = ?", params![date_value(day)])?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn mark_refetch(&self) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let running: bool = tx.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        if !running {
            tx.execute("INSERT INTO history SELECT DISTINCT code, false, true FROM listed ON CONFLICT (code) DO UPDATE SET refetch = true", [])?;
            tx.execute("UPDATE store_meta SET full_refetch = true", [])?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn require_refetch(&self, requests: &[RefetchRequest], expected_generation: Option<u64>) -> Result<bool, StoreError> {
        let mut conn = self.open_conn()?;
        if expected_generation.is_some_and(|expected| expected != self.generation.load(Ordering::SeqCst)) {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        for req in requests {
            let observed_day = req.observed_day.map_or(Value::Null, date_value);
            let base_centi = req.base_centi.map_or(Value::Null, Value::UBigInt);
            tx.execute("INSERT INTO history VALUES (?, false, true) ON CONFLICT (code) DO UPDATE SET refetch = true", params![req.code.as_str()])?;
            tx.execute(
                "INSERT INTO refetch_checks VALUES (?, ?, ?) ON CONFLICT (code) DO UPDATE SET observed_day = COALESCE(excluded.observed_day, refetch_checks.observed_day), base_centi = COALESCE(excluded.base_centi, refetch_checks.base_centi)",
                params![req.code.as_str(), observed_day, base_centi],
            )?;
            if let Some(day) = req.observed_day {
                tx.execute(
                    "INSERT INTO minute_adjustments VALUES (?, ?) ON CONFLICT (code) DO UPDATE SET cutoff_day = greatest(minute_adjustments.cutoff_day, excluded.cutoff_day)",
                    params![req.code.as_str(), date_value(day)],
                )?;
            }
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(true)
    }

    pub fn clear_mismatches(&self, codes: &[StockCode], expected_generation: Option<u64>) -> Result<bool, StoreError> {
        if self.read_only {
            return Ok(false);
        }
        let mut conn = self.open_conn()?;
        if expected_generation.is_some_and(|expected| expected != self.generation.load(Ordering::SeqCst)) {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        for code in codes {
            tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
            tx.execute("UPDATE history SET refetch = false WHERE code = ? AND code NOT IN (SELECT code FROM refetch_checks)", params![code.as_str()])?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(true)
    }

    pub(in crate::screener) fn resolve_refetch_replace(
        &self,
        code: StockCode,
        bars: &[DayBar],
        observed_day: Option<KstDate>,
        base_centi: Option<u64>,
        checked_at: i64,
    ) -> Result<RefetchResolution, StoreError> {
        let last_bar_day = bars.last().map(|b| b.day);
        let last_close = bars.last().map(|b| b.ohlcv.close().centi());
        let last_traded_close = bars.iter().rev().find(|b| b.ohlcv.volume().0 > 0).map(|b| b.ohlcv.close().centi());
        let persistent = match (observed_day, base_centi, last_bar_day, last_close) {
            (Some(obs_day), Some(base), Some(last_day), Some(close))
                if last_day < obs_day && base_moved_centi(base, close) && last_traded_close.is_some_and(|traded| base_moved_centi(base, traded)) =>
            {
                Some((obs_day, base, close))
            }
            _ => None,
        };
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM daily WHERE code = ?", params![code.as_str()])?;
        {
            let mut appender = tx.appender("daily")?;
            for b in bars {
                let o = &b.ohlcv;
                appender.append_row(params![code.as_str(), date_value(b.day), o.open().centi(), o.high().centi(), o.low().centi(), o.close().centi(), o.volume().0, b.traded.0])?;
            }
            appender.flush()?;
        }
        tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
        let resolution = match persistent {
            Some((obs_day, base, stored_close)) => {
                tx.execute("INSERT INTO history VALUES (?, true, true) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = true", params![code.as_str()])?;
                tx.execute(
                    "INSERT INTO refetch_mismatches VALUES (?, ?, ?, ?, 1, ?)
                     ON CONFLICT (code) DO UPDATE SET
                         observed_day = excluded.observed_day,
                         base_centi = excluded.base_centi,
                         stored_close_centi = excluded.stored_close_centi,
                         attempts = CASE WHEN refetch_mismatches.observed_day = excluded.observed_day AND refetch_mismatches.base_centi = excluded.base_centi THEN CAST(least(refetch_mismatches.attempts + 1, 65535) AS USMALLINT) ELSE 1 END,
                         last_checked_at = excluded.last_checked_at",
                    params![code.as_str(), date_value(obs_day), base, stored_close, checked_at],
                )?;
                RefetchResolution::PersistentMismatch
            }
            None => {
                tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
                tx.execute("INSERT INTO history VALUES (?, true, false) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = false", params![code.as_str()])?;
                RefetchResolution::Resolved
            }
        };
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(resolution)
    }

    pub(in crate::screener) fn finish_refetch_attempt(&self, code: StockCode) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
        tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn end_full_refetch(&self) -> Result<(), StoreError> {
        let conn = self.open_conn()?;
        conn.execute("UPDATE store_meta SET full_refetch = false", [])?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn ingest_daily_micro(&self, shared_dir: &Path) -> Result<usize, StoreError> {
        if self.read_only {
            return Ok(0);
        }
        let files = list_daily_micro_parquet_files(shared_dir)?;
        let present_dates: HashSet<i32> = files.iter().map(|(date, ..)| *date).collect();

        let mut conn = self.open_conn()?;
        let existing = load_daily_micro_files(&conn)?;
        let mut removed: Vec<i32> = existing.keys().copied().filter(|date| !present_dates.contains(date)).collect();
        removed.sort_unstable();
        let changed: Vec<(i32, PathBuf, u64, i64)> = files
            .into_iter()
            .filter(|(date, _, size, mtime_ns)| existing.get(date) != Some(&(*size, *mtime_ns)))
            .collect();
        if removed.is_empty() && changed.is_empty() {
            return Ok(0);
        }

        let mut updated = 0usize;
        if !removed.is_empty() {
            let tx = conn.transaction()?;
            for date in &removed {
                tx.execute("DELETE FROM daily_micro WHERE date = ?", params![*date])?;
                tx.execute("DELETE FROM daily_micro_files WHERE date = ?", params![*date])?;
            }
            tx.commit()?;
            updated += removed.len();
        }
        for (date, path, size, mtime_ns) in &changed {
            let ingest_result = (|| -> Result<(), duckdb::Error> {
                let tx = conn.transaction()?;
                tx.execute("DELETE FROM daily_micro WHERE date = ?", params![*date])?;
                tx.execute(
                    "INSERT INTO daily_micro (symbol, date, whale_net_won, program_net_won, program_share_bps, foreign_est_net_qty, spoof_cancel_rate_bps, vi_count, vwap_close_gap_bps)
                     SELECT symbol, date, whale_net_won, program_net_won, program_share_bps, foreign_est_net_qty, spoof_cancel_rate_bps, vi_count, vwap_close_gap_bps
                     FROM read_parquet(?)",
                    params![path.to_string_lossy().as_ref()],
                )?;
                tx.execute(
                    "INSERT INTO daily_micro_files VALUES (?, ?, ?) ON CONFLICT (date) DO UPDATE SET size = excluded.size, mtime_ns = excluded.mtime_ns",
                    params![*date, *size, *mtime_ns],
                )?;
                tx.commit()
            })();
            match ingest_result {
                Ok(()) => updated += 1,
                Err(error) => {
                    tracing::warn!(date = *date, path = %path.display(), error = %error, "손상된 일별 미시 parquet 파일을 건너뜁니다");
                }
            }
        }
        if updated > 0 {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(updated)
    }
}

pub(super) fn list_daily_micro_parquet_files(shared_dir: &Path) -> Result<Vec<(i32, PathBuf, u64, i64)>, StoreError> {
    let dir = daily_micro_dir(shared_dir);
    let mut files: Vec<(i32, PathBuf, u64, i64)> = Vec::new();
    match std::fs::read_dir(&dir) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|error| StoreError(format!("{} 항목을 읽을 수 없습니다: {error}", dir.display())))?;
                let name = entry.file_name();
                let Some(name) = name.to_str() else { continue };
                let Some(stem) = name.strip_suffix(".parquet") else { continue };
                if stem.len() != 8 || !stem.bytes().all(|byte| byte.is_ascii_digit()) {
                    continue;
                }
                let Ok(date) = stem.parse::<i32>() else { continue };
                let metadata = match entry.metadata() {
                    Ok(metadata) if metadata.is_file() => metadata,
                    _ => continue,
                };
                let mtime_ns = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |duration| duration.as_nanos().min(i64::MAX as u128) as i64);
                files.push((date, entry.path(), metadata.len(), mtime_ns));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(StoreError(format!("{}를 읽을 수 없습니다: {error}", dir.display()))),
    }
    files.sort_unstable_by_key(|(date, ..)| *date);
    Ok(files)
}

pub(in crate::screener) fn load_daily_micro_files(conn: &Connection) -> Result<MicroFiles, StoreError> {
    let mut stmt = conn.prepare("SELECT date, size, mtime_ns FROM daily_micro_files")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, i32>(0)?, (row.get::<_, u64>(1)?, row.get::<_, i64>(2)?))))?;
    Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
}

fn append_listing(tx: &Transaction, listing: &[ScreenerListing]) -> Result<(), StoreError> {
    let mut seen = HashSet::new();
    let mut appender = tx.appender("listed")?;
    for stock in listing.iter().filter(|s| seen.insert(s.code)) {
        let listed_on = stock.listed_on.map_or(Value::Null, date_value);
        let listed_shares = stock.listed_shares.map(NonZeroU64::get);
        appender.append_row(params![stock.code.as_str(), stock.name, listed_on, exclusion_mask(&stock.excludable_as), market_name(stock.market), listed_shares])?;
    }
    appender.flush()?;
    Ok(())
}
