use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use duckdb::types::Value;
use duckdb::{Connection, params};

use crate::api::ExcludeKind;
use crate::kiwoom::wire::MillionWon;
use crate::shared_data::MicroLiveRow;

use super::write::{list_daily_micro_parquet_files, load_daily_micro_files};
use super::{
    DailyMicroProgramRow, DayBar, LISTING_LOST, ListedMeta, MicroFiles, MicroSums, RecentCloses, RecentDatedCloses, RefetchSummary, RefetchTarget, Store,
    StoreError, Summary, Tail, UNCONFIRMED_ON, date_from_yyyymmdd, date_of, date_value, exclusion_mask, load_mismatches, market_of, price_of,
    stock_code, yyyymmdd,
};

impl Store {
    pub(in crate::screener) fn collection_targets(&self) -> Result<(u64, Vec<StockCode>), StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT code FROM listed ORDER BY code")?;
        let codes = stmt.query_map([], |row| row.get::<_, String>(0))?.map(|row| stock_code(&row?)).collect::<Result<Vec<_>, _>>()?;
        Ok((self.generation.load(Ordering::SeqCst), codes))
    }

    pub(in crate::screener) fn reader_at_generation(&self) -> Result<(u64, Connection), StoreError> {
        let conn = self.open_conn()?;
        Ok((self.generation.load(Ordering::SeqCst), conn.try_clone()?))
    }

    pub fn summary(&self) -> Result<Summary, StoreError> {
        let conn = self.read_conn()?;
        let last_day = conn.query_row("SELECT last_day FROM store_meta", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of);
        let (listed, complete, unconfirmed) = conn.query_row(
            &format!(
                "SELECT count(*) FILTER (WHERE NOT unconfirmed), count(*) FILTER (WHERE complete AND NOT unconfirmed), count(*) FILTER (WHERE unconfirmed)
                 FROM (SELECT coalesce(history.complete, false) AS complete, $1 IS NOT NULL AND listed.code IN ({UNCONFIRMED_ON}) AS unconfirmed
                       FROM listed LEFT JOIN history USING (code))"
            ),
            params![last_day.map_or(Value::Null, date_value)],
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?, row.get::<_, u32>(2)?)),
        )?;
        let listing_lost = conn.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?;
        Ok(Summary { last_day, listed, complete, unconfirmed, listing_lost })
    }

    pub fn listing_lost(&self) -> Result<bool, StoreError> {
        Ok(self.read_conn()?.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?)
    }

    pub fn tails(&self) -> Result<Vec<Tail>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT listed.code, listed.listed_on, last.day, last.close FROM listed
             LEFT JOIN (SELECT code, max(day) AS day, arg_max(close, day) AS close FROM daily GROUP BY code) AS last USING (code)
             ORDER BY listed.code",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i32>>(1)?, row.get::<_, Option<i32>>(2)?, row.get::<_, Option<u64>>(3)?)))?;
        rows.map(|row| {
            let (code, listed_on, day, close) = row?;
            let last = match (day, close) {
                (Some(day), Some(close)) => Some((date_of(day), price_of(close)?)),
                _ => None,
            };
            Ok(Tail { code: stock_code(&code)?, listed_on: listed_on.map(date_of), last })
        })
        .collect()
    }

    pub fn listed_meta(&self) -> Result<Vec<ListedMeta>, StoreError> {
        let conn = self.read_conn()?;
        let etf_etn_mask = exclusion_mask(&[ExcludeKind::Etf, ExcludeKind::Etn]);
        let mut stmt = conn.prepare("SELECT code, name, market, listed_shares, excludable_as FROM listed ORDER BY code")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<u64>>(3)?, row.get::<_, u16>(4)?))
        })?;
        rows.map(|row| {
            let (code, name, market, listed_shares, excludable_as) = row?;
            Ok(ListedMeta {
                code: stock_code(&code)?,
                name,
                market: market_of(&market)?,
                listed_shares: listed_shares.and_then(NonZeroU64::new),
                is_etf_etn: (excludable_as & etf_etn_mask) != 0,
            })
        })
        .collect()
    }

    pub fn daily_codes(&self) -> Result<Vec<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT DISTINCT code FROM daily ORDER BY code")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| stock_code(&row?)).collect()
    }

    pub fn complete_clean_codes(&self) -> Result<HashSet<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let full_refetch: bool = conn.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        if full_refetch {
            return Ok(HashSet::new());
        }
        let mut stmt = conn.prepare(
            "SELECT h.code
             FROM history AS h
             WHERE h.complete = true
               AND h.refetch = false
               AND h.code NOT IN (SELECT code FROM refetch_mismatches)",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| stock_code(&row?)).collect()
    }

    pub fn recent_trading_days(&self, count: usize) -> Result<Vec<KstDate>, StoreError> {
        if count == 0 {
            return Ok(Vec::new());
        }
        let conn = self.read_conn()?;
        let Some(latest_day) = anchored_latest_day(&conn)? else {
            return Ok(Vec::new());
        };
        let mut stmt = conn.prepare("SELECT DISTINCT day FROM daily WHERE day <= ? ORDER BY day DESC LIMIT ?")?;
        let rows = stmt.query_map(params![date_value(latest_day), count as u64], |row| row.get::<_, i32>(0))?;
        let mut days = rows.map(|row| Ok(date_of(row?))).collect::<Result<Vec<_>, StoreError>>()?;
        days.reverse();
        Ok(days)
    }

    pub fn recent_closes(&self, codes: &[StockCode], count: usize) -> Result<RecentCloses, StoreError> {
        let dated = self.fetch_recent_dated_closes(codes, count, true)?;
        let closes = dated
            .closes
            .into_iter()
            .map(|(code, pairs)| (code, pairs.into_iter().map(|(_, close)| close).collect()))
            .collect();
        Ok(RecentCloses { latest_day: dated.latest_day, closes })
    }

    pub fn recent_dated_closes(&self, codes: &[StockCode], count: usize) -> Result<RecentDatedCloses, StoreError> {
        self.fetch_recent_dated_closes(codes, count, false)
    }

    pub fn average_traded(&self, codes: &[StockCode], count: usize) -> Result<HashMap<StockCode, MillionWon>, StoreError> {
        let conn = self.read_conn()?;
        let Some(latest_day) = anchored_latest_day(&conn)?.filter(|_| !codes.is_empty() && count > 0) else {
            return Ok(HashMap::new());
        };
        let code_list = sql_code_list(&unique_code_list(codes));
        let mut stmt = conn.prepare(&format!(
            "SELECT code, CAST(round(avg(traded_million_won)) AS UBIGINT) FROM daily WHERE code IN ({code_list}) AND day IN (SELECT DISTINCT day FROM daily WHERE day <= ? ORDER BY day DESC LIMIT ?) GROUP BY code"
        ))?;
        let rows = stmt.query_map(params![date_value(latest_day), count as u64], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?)))?;
        rows.map(|row| {
            let (code, traded) = row?;
            Ok((stock_code(&code)?, MillionWon(traded)))
        })
        .collect()
    }

    fn fetch_recent_dated_closes(
        &self,
        codes: &[StockCode],
        count: usize,
        require_latest_day: bool,
    ) -> Result<RecentDatedCloses, StoreError> {
        let conn = self.read_conn()?;
        let Some(latest_day) = anchored_latest_day(&conn)? else {
            return Ok(RecentDatedCloses { latest_day: None, closes: HashMap::new() });
        };
        if codes.is_empty() || count == 0 {
            return Ok(RecentDatedCloses { latest_day: Some(latest_day), closes: HashMap::new() });
        }
        let cutoff_raw: Option<i32> = conn.query_row(
            "SELECT min(day) FROM (SELECT DISTINCT day FROM daily WHERE day <= ? ORDER BY day DESC LIMIT ?)",
            params![date_value(latest_day), count as u64],
            |row| row.get(0),
        )?;
        let Some(cutoff_raw) = cutoff_raw else {
            return Ok(RecentDatedCloses { latest_day: Some(latest_day), closes: HashMap::new() });
        };
        let cutoff_day = date_of(cutoff_raw);
        let unique = unique_code_list(codes);
        let mut closes = query_recent_dated_window(&conn, &unique, Some(cutoff_day), latest_day, true, count)?;
        if require_latest_day {
            closes.retain(|_, list| list.first().is_some_and(|(day, _)| *day == latest_day));
        }
        let incomplete: Vec<StockCode> = if require_latest_day {
            closes.iter().filter(|(_, list)| list.len() < count).map(|(code, _)| *code).collect()
        } else {
            unique.iter().copied().filter(|code| closes.get(code).map_or(0, Vec::len) < count).collect()
        };
        if !incomplete.is_empty() {
            let has_older: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM daily WHERE day < ?)", params![date_value(cutoff_day)], |row| row.get(0))?;
            if has_older {
                let older = query_recent_dated_window(&conn, &incomplete, None, cutoff_day, false, count)?;
                for (code, extra) in older {
                    let entry = closes.entry(code).or_default();
                    let need = count.saturating_sub(entry.len());
                    entry.extend(extra.into_iter().take(need));
                }
            }
        }
        Ok(RecentDatedCloses { latest_day: Some(latest_day), closes })
    }

    pub fn bars_from(&self, code: StockCode, from: KstDate) -> Result<Vec<DayBar>, StoreError> {
        self.bars_between(code, from, KstDate::from_days_since_epoch(i64::from(i32::MAX)))
    }

    pub fn bars_between(&self, code: StockCode, from: KstDate, to: KstDate) -> Result<Vec<DayBar>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT day, open, high, low, close, volume, traded_million_won FROM daily WHERE code = ? AND day >= ? AND day <= ? ORDER BY day")?;
        let rows = stmt.query_map(params![code.as_str(), date_value(from), date_value(to)], |row| {
            Ok((row.get::<_, i32>(0)?, [row.get::<_, u64>(1)?, row.get(2)?, row.get(3)?, row.get(4)?], row.get::<_, u64>(5)?, row.get::<_, u64>(6)?))
        })?;
        rows.map(|row| {
            let (day, [o, h, l, c], v, traded) = row?;
            let ohlcv = Ohlcv::try_new(price_of(o)?, price_of(h)?, price_of(l)?, price_of(c)?, Volume(v)).map_err(|e| StoreError(format!("저장된 봉이 틀렸습니다({code:?}): {e}")))?;
            Ok(DayBar { day: date_of(day), ohlcv, traded: MillionWon(traded) })
        })
        .collect()
    }

    pub fn last_bar_day(&self, code: StockCode) -> Result<Option<KstDate>, StoreError> {
        let conn = self.read_conn()?;
        let day: Option<i32> = conn.query_row("SELECT max(day) FROM daily WHERE code = ?", params![code.as_str()], |row| row.get(0))?;
        Ok(day.map(date_of))
    }

    pub fn calendar_last_day(&self) -> Result<Option<KstDate>, StoreError> {
        Ok(self.read_conn()?.query_row("SELECT max(day) FROM calendar", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of))
    }

    pub fn index_last_day(&self, index_code: &str) -> Result<Option<KstDate>, StoreError> {
        let day: Option<i32> = self.read_conn()?.query_row("SELECT max(day) FROM index_daily WHERE index_code = ?", params![index_code], |row| row.get(0))?;
        Ok(day.map(date_of))
    }

    pub(in crate::screener) fn refetch_queue(&self, include_mismatches: bool) -> Result<Vec<RefetchTarget>, StoreError> {
        let conn = self.read_conn()?;
        let sql = if include_mismatches {
            "SELECT code, observed_day, base_centi FROM (
                 SELECT rc.code, rc.observed_day, rc.base_centi FROM refetch_checks AS rc JOIN listed USING (code)
                 UNION ALL
                 SELECT rm.code, rm.observed_day, rm.base_centi FROM refetch_mismatches AS rm JOIN listed USING (code) WHERE rm.code NOT IN (SELECT code FROM refetch_checks)
             ) ORDER BY code"
        } else {
            "SELECT rc.code, rc.observed_day, rc.base_centi FROM refetch_checks AS rc JOIN listed USING (code) ORDER BY rc.code"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i32>>(1)?, row.get::<_, Option<u64>>(2)?)))?;
        rows.map(|row| {
            let (code, observed_day, base_centi) = row?;
            Ok(RefetchTarget { code: stock_code(&code)?, observed_day: observed_day.map(date_of), base_centi })
        })
        .collect()
    }

    pub fn refetch_summary(&self) -> Result<RefetchSummary, StoreError> {
        let conn = self.read_conn()?;
        let full_refetch: bool = conn.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        let pending_codes = {
            let mut stmt = conn.prepare("SELECT rc.code FROM refetch_checks AS rc JOIN listed USING (code) ORDER BY rc.code")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.map(|row| stock_code(&row?)).collect::<Result<Vec<_>, _>>()?
        };
        let persistent_mismatches = load_mismatches(&conn)?;
        Ok(RefetchSummary { pending_codes, full_refetch, persistent_mismatches })
    }

    pub fn backfill_queue(&self, target: KstDate) -> Result<Vec<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT listed.code FROM listed LEFT JOIN history USING (code)
             WHERE NOT coalesce(listed.listed_on > ?, false)
               AND listed.code NOT IN (SELECT code FROM refetch_mismatches)
               AND (coalesce(history.refetch, false) OR (NOT coalesce(history.complete, false) AND listed.code IN (SELECT code FROM daily WHERE day = ?)))
             ORDER BY listed.code",
        )?;
        let rows = stmt.query_map(params![date_value(target), date_value(target)], |row| row.get::<_, String>(0))?;
        rows.map(|code| stock_code(&code?)).collect()
    }

    pub(in crate::screener) fn micro_windows(
        &self,
        as_of: KstDate,
        days_list: &[u32],
        live_today: Option<&HashMap<StockCode, MicroLiveRow>>,
        shared_dir: Option<&Path>,
    ) -> Result<HashMap<u32, HashMap<StockCode, MicroSums>>, StoreError> {
        if days_list.is_empty() {
            return Ok(HashMap::new());
        }
        let max_days = days_list.iter().copied().max().unwrap_or(0) as usize;
        if max_days == 0 {
            return Ok(days_list.iter().map(|&days| (days, HashMap::new())).collect());
        }
        let as_of_date = yyyymmdd(as_of);
        let conn = self.read_conn()?;
        let mut trading_days = {
            let mut cal_stmt = conn.prepare(
                "SELECT day FROM (
                     SELECT day FROM calendar WHERE day <= ?
                     UNION
                     SELECT DISTINCT day FROM daily WHERE day <= ?
                 )
                 ORDER BY day DESC
                 LIMIT ?",
            )?;
            let rows = cal_stmt.query_map(params![date_value(as_of), date_value(as_of), max_days as i64], |row| row.get::<_, i32>(0))?;
            rows.map(|row| row.map(date_of)).collect::<Result<Vec<_>, _>>()?
        };
        if trading_days.first() != Some(&as_of) {
            trading_days.insert(0, as_of);
            trading_days.truncate(max_days);
        }
        let mut by_days = HashMap::with_capacity(days_list.len());
        let mut window_starts: Vec<(u32, i32)> = Vec::with_capacity(days_list.len());
        for &days in days_list {
            if by_days.insert(days, HashMap::new()).is_some() {
                continue;
            }
            if let Some(&start_day) = (days as usize).checked_sub(1).and_then(|idx| trading_days.get(idx).or_else(|| trading_days.last())) {
                window_starts.push((days, yyyymmdd(start_day)));
            }
        }
        let Some(min_start) = window_starts.iter().map(|&(_, start)| start).min() else {
            return Ok(by_days);
        };
        let overlay = self.micro_overlay(&conn, min_start, as_of_date, live_today, shared_dir)?;
        let query_sql = format!(
            "SELECT symbol, COALESCE(CAST(sum(program_net_won) AS BIGINT), 0), COALESCE(CAST(sum(whale_net_won) AS BIGINT), 0), COALESCE(CAST(sum(vi_count) AS BIGINT), 0)
             FROM daily_micro
             WHERE date >= ? AND date <= ?{}
             GROUP BY symbol",
            not_on(&overlay.skipped)
        );
        let mut stmt = conn.prepare(&query_sql)?;
        for (days, start_date) in window_starts {
            let rows = stmt.query_map(params![start_date, as_of_date], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?))
            })?;
            let mut sums = HashMap::new();
            for row in rows {
                let (symbol, program_net_won, whale_net_won, vi_count) = row?;
                if let Ok(code) = StockCode::parse(&symbol) {
                    sums.insert(code, micro_sums(program_net_won, whale_net_won, vi_count));
                }
            }
            for (_, added) in overlay.added.iter().filter(|&&(date, _)| date >= start_date) {
                for (code, row) in added {
                    let entry = sums.entry(*code).or_insert(MicroSums {
                        program_net_won: 0,
                        whale_net_won: 0,
                        vi_count: 0,
                    });
                    entry.program_net_won += row.program_net_won;
                    entry.whale_net_won += row.whale_net_won;
                    entry.vi_count = entry.vi_count.saturating_add(row.vi_count);
                }
            }
            by_days.insert(days, sums);
        }
        Ok(by_days)
    }

    pub(in crate::screener) fn micro_refresh(
        &self,
        held: &MicroFiles,
        as_of: KstDate,
        live_today: Option<&HashMap<StockCode, MicroLiveRow>>,
        shared_dir: Option<&Path>,
    ) -> Result<MicroRefresh, StoreError> {
        let as_of_date = yyyymmdd(as_of);
        let conn = self.read_conn()?;
        let overlay = self.micro_overlay(&conn, 0, as_of_date, live_today, shared_dir)?;
        let stored_files = load_daily_micro_files(&conn)?;
        let changed: Vec<i32> = stored_files.iter().filter(|&(date, file)| *date <= as_of_date && !overlay.skipped.contains(date) && held.get(date) != Some(file)).map(|(&date, _)| date).collect();
        let gone = held.keys().copied().filter(|date| !stored_files.contains_key(date));
        let outdated = gone.chain(overlay.skipped.iter().copied()).chain(changed.iter().copied()).map(date_from_yyyymmdd).collect::<Result<HashSet<_>, _>>()?;
        let mut rows = if changed.is_empty() { Vec::new() } else { Self::micro_rows_on(&conn, &changed)? };
        for (date, added) in overlay.added {
            let day = date_from_yyyymmdd(date)?;
            rows.extend(added.into_iter().map(|(code, sums)| (day, code, sums)));
        }
        Ok(MicroRefresh { outdated, rows })
    }

    fn micro_rows_on(conn: &Connection, dates: &[i32]) -> Result<Vec<(KstDate, StockCode, MicroSums)>, StoreError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT date, symbol, COALESCE(CAST(program_net_won AS BIGINT), 0), COALESCE(CAST(whale_net_won AS BIGINT), 0), COALESCE(CAST(vi_count AS BIGINT), 0)
             FROM daily_micro
             WHERE date IN ({})",
            date_list(dates.iter())
        ))?;
        let stored = stmt.query_map([], |row| {
            Ok((row.get::<_, i32>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?))
        })?;
        let mut rows = Vec::new();
        for row in stored {
            let (date, symbol, program_net_won, whale_net_won, vi_count) = row?;
            if let Ok(code) = StockCode::parse(&symbol) {
                rows.push((date_from_yyyymmdd(date)?, code, micro_sums(program_net_won, whale_net_won, vi_count)));
            }
        }
        Ok(rows)
    }

    fn micro_overlay(
        &self,
        conn: &Connection,
        from_date: i32,
        as_of_date: i32,
        live_today: Option<&HashMap<StockCode, MicroLiveRow>>,
        shared_dir: Option<&Path>,
    ) -> Result<MicroOverlay, StoreError> {
        let (ignored_db_dates, changed_parquets) = if self.read_only
            && let Some(dir) = shared_dir
        {
            diff_read_only_daily_micro(conn, dir)?
        } else {
            (HashSet::new(), HashMap::new())
        };
        let mut added = Vec::new();
        let mut overlay_has_as_of = false;
        let mut parquet_dates: Vec<(i32, &PathBuf)> = changed_parquets
            .iter()
            .filter_map(|(date, path)| (*date >= from_date && *date <= as_of_date).then_some((*date, path)))
            .collect();
        parquet_dates.sort_unstable_by_key(|(date, _)| *date);
        for (date, path) in parquet_dates {
            match read_parquet_micro_sums(conn, path) {
                Ok(rows) => {
                    if date == as_of_date && !rows.is_empty() {
                        overlay_has_as_of = true;
                    }
                    added.push((date, rows));
                }
                Err(error) => {
                    tracing::warn!(date, path = %path.display(), %error, "손상된 일별 미시 parquet 파일을 건너뜁니다");
                }
            }
        }
        if let Some(live_rows) = live_today
            && !live_rows.is_empty()
        {
            let db_has_as_of = !ignored_db_dates.contains(&as_of_date)
                && conn.query_row("SELECT EXISTS(SELECT 1 FROM daily_micro WHERE date = ?)", params![as_of_date], |row| row.get::<_, bool>(0))?;
            if !db_has_as_of && !overlay_has_as_of {
                let live = live_rows.iter().map(|(&code, live)| (code, MicroSums {
                    program_net_won: i128::from(live.program_net_won),
                    whale_net_won: i128::from(live.whale_net_won),
                    vi_count: live.vi_count,
                }));
                added.push((as_of_date, live.collect()));
            }
        }
        Ok(MicroOverlay { skipped: ignored_db_dates, added })
    }

    pub fn daily_micro_program_series(
        &self,
        code: StockCode,
        from: Option<KstDate>,
        to: Option<KstDate>,
    ) -> Result<Vec<DailyMicroProgramRow>, StoreError> {
        if let (Some(start), Some(end)) = (from, to)
            && start > end
        {
            return Ok(Vec::new());
        }
        let from_int = from.map_or(i32::MIN, yyyymmdd);
        let to_int = to.map_or(i32::MAX, yyyymmdd);
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT date, COALESCE(program_net_won, 0), COALESCE(program_share_bps, 0)
             FROM daily_micro
             WHERE symbol = ? AND date >= ? AND date <= ?
             ORDER BY date ASC",
        )?;
        let rows = stmt.query_map(params![code.as_str(), from_int, to_int], |row| {
            Ok((row.get::<_, i32>(0)?, row.get::<_, i64>(1)?, row.get::<_, i32>(2)?))
        })?;
        rows.map(|row| {
            let (raw_date, program_net_won, program_share_bps) = row?;
            Ok(DailyMicroProgramRow {
                date: date_from_yyyymmdd(raw_date)?,
                program_net_won,
                program_share_bps,
            })
        })
        .collect()
    }

    pub fn has_daily_micro_for_symbol(&self, code: StockCode) -> Result<bool, StoreError> {
        let conn = self.read_conn()?;
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM daily_micro WHERE symbol = ?)",
            params![code.as_str()],
            |row| row.get(0),
        )?)
    }
}

fn unique_code_list(codes: &[StockCode]) -> Vec<StockCode> {
    let mut unique = codes.to_vec();
    unique.sort_unstable();
    unique.dedup();
    unique
}

fn sql_code_list(codes: &[StockCode]) -> String {
    let mut out = String::with_capacity(codes.len().saturating_mul(9));
    for (index, code) in codes.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('\'');
        out.push_str(code.as_str());
        out.push('\'');
    }
    out
}

fn collect_close_rows<I>(rows: I) -> Result<HashMap<StockCode, Vec<(KstDate, Price)>>, StoreError>
where
    I: Iterator<Item = Result<(String, i32, u64), duckdb::Error>>,
{
    let mut result: HashMap<StockCode, Vec<(KstDate, Price)>> = HashMap::new();
    let mut current: Option<(StockCode, Vec<(KstDate, Price)>)> = None;
    for row in rows {
        let (code_str, day, close) = row?;
        let code = stock_code(&code_str)?;
        let item = (date_of(day), price_of(close)?);
        match current.as_mut() {
            Some((prev_code, list)) if *prev_code == code => list.push(item),
            _ => {
                if let Some((prev_code, list)) = current.replace((code, vec![item])) {
                    result.insert(prev_code, list);
                }
            }
        }
    }
    if let Some((prev_code, list)) = current {
        result.insert(prev_code, list);
    }
    Ok(result)
}

fn query_recent_dated_window(
    conn: &Connection,
    codes: &[StockCode],
    min_day_inclusive: Option<KstDate>,
    max_day: KstDate,
    inclusive_max: bool,
    count: usize,
) -> Result<HashMap<StockCode, Vec<(KstDate, Price)>>, StoreError> {
    if codes.is_empty() || count == 0 {
        return Ok(HashMap::new());
    }
    let op = if inclusive_max { "<=" } else { "<" };
    let min_clause = if min_day_inclusive.is_some() { " AND day >= ?" } else { "" };
    let code_list = sql_code_list(codes);
    let sql = format!(
        "SELECT code, day, close FROM daily WHERE code IN ({code_list}) AND day {op} ?{min_clause} QUALIFY row_number() OVER (PARTITION BY code ORDER BY day DESC) <= ? ORDER BY code, day DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let max_val = date_value(max_day);
    let limit = count as u64;
    let map_row = |row: &duckdb::Row<'_>| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?, row.get::<_, u64>(2)?));
    match min_day_inclusive {
        Some(min_day) => {
            let rows = stmt.query_map(params![max_val, date_value(min_day), limit], map_row)?;
            collect_close_rows(rows)
        }
        None => {
            let rows = stmt.query_map(params![max_val, limit], map_row)?;
            collect_close_rows(rows)
        }
    }
}

struct MicroOverlay {
    skipped: HashSet<i32>,
    added: Vec<(i32, HashMap<StockCode, MicroSums>)>,
}

pub(in crate::screener) struct MicroRefresh {
    pub(in crate::screener) outdated: HashSet<KstDate>,
    pub(in crate::screener) rows: Vec<(KstDate, StockCode, MicroSums)>,
}

fn date_list<'a>(dates: impl Iterator<Item = &'a i32>) -> String {
    let mut sorted: Vec<i32> = dates.copied().collect();
    sorted.sort_unstable();
    sorted.into_iter().map(|date| date.to_string()).collect::<Vec<_>>().join(",")
}

fn not_on(dates: &HashSet<i32>) -> String {
    if dates.is_empty() { String::new() } else { format!(" AND date NOT IN ({})", date_list(dates.iter())) }
}

fn micro_sums(program_net_won: i64, whale_net_won: i64, vi_count: i64) -> MicroSums {
    MicroSums {
        program_net_won: i128::from(program_net_won),
        whale_net_won: i128::from(whale_net_won),
        vi_count: vi_count.clamp(0, i64::from(u32::MAX)) as u32,
    }
}

fn diff_read_only_daily_micro(conn: &Connection, shared_dir: &Path) -> Result<(HashSet<i32>, HashMap<i32, PathBuf>), StoreError> {
    let files = list_daily_micro_parquet_files(shared_dir)?;
    let existing = load_daily_micro_files(conn)?;
    let present_dates: HashSet<i32> = files.iter().map(|(date, ..)| *date).collect();
    let mut ignored: HashSet<i32> = existing.keys().copied().filter(|date| !present_dates.contains(date)).collect();
    let mut changed = HashMap::new();
    for (date, path, size, mtime_ns) in files {
        if existing.get(&date) != Some(&(size, mtime_ns)) {
            ignored.insert(date);
            changed.insert(date, path);
        }
    }
    Ok((ignored, changed))
}

fn read_parquet_micro_sums(conn: &Connection, path: &Path) -> Result<HashMap<StockCode, MicroSums>, duckdb::Error> {
    let mut stmt = conn.prepare(
        "SELECT symbol, COALESCE(CAST(sum(program_net_won) AS BIGINT), 0), COALESCE(CAST(sum(whale_net_won) AS BIGINT), 0), COALESCE(CAST(sum(vi_count) AS BIGINT), 0)
         FROM read_parquet(?)
         GROUP BY symbol",
    )?;
    let rows = stmt.query_map(params![path.to_string_lossy().as_ref()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?))
    })?;
    let mut sums = HashMap::new();
    for row in rows {
        let (symbol, program_net_won, whale_net_won, vi_count) = row?;
        if let Ok(code) = StockCode::parse(&symbol) {
            sums.insert(code, micro_sums(program_net_won, whale_net_won, vi_count));
        }
    }
    Ok(sums)
}

fn anchored_latest_day(conn: &Connection) -> Result<Option<KstDate>, StoreError> {
    let last_day = conn.query_row("SELECT last_day FROM store_meta", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of);
    if last_day.is_some() {
        return Ok(last_day);
    }
    Ok(conn.query_row("SELECT max(day) FROM daily", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of))
}
