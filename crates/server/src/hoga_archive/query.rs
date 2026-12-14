use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::path::Path;

use domain::{BookSideLevel, KstDate, StockCode, TimeOfDay};
use duckdb::{Connection, params};
use hoga_format::{Span, Stream, StreamKind};

use crate::api;
use crate::clock::kst;
use crate::collected::kind::CollectedTradeTick;
use crate::collected_store::{CollectedStore, StoreReadError, all_files_exist, file_exists, path_str};
use crate::market_source::stream::{Exchange, TradeSide};
use crate::micro_events::{StoredBook, StoredTrade};
use crate::shared_data::{Ladder, LevelQty, QuoteDay, QuoteMinute, VenueQuote};

use super::{
    SNAPSHOTS_FILE, TRADES_FILE, day_minute_to_hhmmss_mmm, hhmmss_mmm_to_day_ms, hhmmss_mmm_to_sec,
    read_meta_previous_close, read_meta_regular_session_close_ms,
};

const SPAN_MINUTES: u16 = 5;
const KRX_VENUE_CODE: i64 = 1;

const DAY_BOOK_QUERY: &str = "
WITH parsed AS (
    SELECT
        CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER) AS minute,
        ts_ms, seq,
        ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
        ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
        bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
        bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10,
        tot_ask, tot_bid,
        row_number() OVER (
            PARTITION BY CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER)
            ORDER BY ts_ms DESC, seq DESC
        ) AS rn
    FROM read_parquet($1)
    WHERE ts_ms >= 0 AND (ts_ms // 10000000) < 24 AND ((ts_ms // 100000) % 100) < 60
)
SELECT
    minute,
    ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
    ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
    bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
    bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10,
    tot_ask, tot_bid
FROM parsed
WHERE rn = 1
ORDER BY minute ASC
";

const DAY_TRADE_QUERY: &str = "
WITH per_min AS (
    SELECT
        CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER) AS minute,
        max(struct_pack(t := ts_ms, s := seq, p := CAST(price AS BIGINT), q := CAST(qty AS BIGINT), side := CAST(side AS BIGINT)), 10) AS top
    FROM read_parquet($1)
    WHERE ts_ms >= 0
      AND (ts_ms // 10000000) < 24
      AND ((ts_ms // 100000) % 100) < 60
      AND price IS NOT NULL AND price > 0
      AND qty IS NOT NULL AND qty > 0
    GROUP BY 1
),
flat AS (
    SELECT minute, unnest(top) AS item
    FROM per_min
)
SELECT minute, item.t, item.p, item.q, item.side
FROM flat
ORDER BY minute ASC, item.t ASC, item.s ASC
";

const META_BOOK_QUERY: &str = "
WITH parsed AS (
    SELECT
        CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER) AS minute,
        ts_ms, seq,
        tot_ask, tot_bid,
        (CASE WHEN ask_p1 IS NOT NULL AND ask_p1 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p2 IS NOT NULL AND ask_p2 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p3 IS NOT NULL AND ask_p3 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p4 IS NOT NULL AND ask_p4 > 0 THEN 1 ELSE 0 END) AS ask_cnt,
        (CASE WHEN bid_p1 IS NOT NULL AND bid_p1 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p2 IS NOT NULL AND bid_p2 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p3 IS NOT NULL AND bid_p3 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p4 IS NOT NULL AND bid_p4 > 0 THEN 1 ELSE 0 END) AS bid_cnt
    FROM read_parquet($1)
    WHERE ts_ms >= 0 AND (ts_ms // 10000000) < 24 AND ((ts_ms // 100000) % 100) < 60
),
ranked AS (
    SELECT
        minute,
        COUNT(*) OVER (PARTITION BY minute)::BIGINT AS rows,
        tot_ask, tot_bid, ask_cnt, bid_cnt,
        row_number() OVER (PARTITION BY minute ORDER BY ts_ms DESC, seq DESC) AS rn
    FROM parsed
)
SELECT minute, rows, tot_ask, tot_bid, ask_cnt, bid_cnt
FROM ranked
WHERE rn = 1
ORDER BY minute ASC
";

const META_TRADE_QUERY: &str = "
SELECT
    CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER) AS minute,
    COUNT(*)::BIGINT AS rows,
    arg_min(CAST(price AS BIGINT), struct_pack(t := ts_ms, s := seq))::BIGINT AS open_px,
    max(CAST(price AS BIGINT))::BIGINT AS high_px,
    min(CAST(price AS BIGINT))::BIGINT AS low_px,
    arg_max(CAST(price AS BIGINT), struct_pack(t := ts_ms, s := seq))::BIGINT AS close_px,
    sum(CAST(qty AS BIGINT))::BIGINT AS vol,
    sum(CAST(price AS BIGINT) * CAST(qty AS BIGINT))::HUGEINT AS val,
    sum(CASE WHEN side > 0 THEN CAST(qty AS BIGINT) ELSE 0 END)::BIGINT AS buy_qty,
    sum(CASE WHEN side < 0 THEN CAST(qty AS BIGINT) ELSE 0 END)::BIGINT AS sell_qty
FROM read_parquet($1)
WHERE ts_ms >= 0
  AND (ts_ms // 10000000) < 24
  AND ((ts_ms // 100000) % 100) < 60
  AND price IS NOT NULL AND price > 0
  AND qty IS NOT NULL AND qty > 0
GROUP BY 1
ORDER BY 1 ASC
";

const SPAN_BOOK_QUERY: &str = "
WITH carry AS (
    SELECT
        ts_ms, seq,
        ask_p1, ask_p2, ask_p3, ask_p4, ask_p5, ask_p6, ask_p7, ask_p8, ask_p9, ask_p10,
        bid_p1, bid_p2, bid_p3, bid_p4, bid_p5, bid_p6, bid_p7, bid_p8, bid_p9, bid_p10,
        ask_q1, ask_q2, ask_q3, ask_q4, ask_q5, ask_q6, ask_q7, ask_q8, ask_q9, ask_q10,
        bid_q1, bid_q2, bid_q3, bid_q4, bid_q5, bid_q6, bid_q7, bid_q8, bid_q9, bid_q10,
        tot_ask, tot_bid
    FROM read_parquet($1)
    WHERE ts_ms >= 0 AND ts_ms < $2
    ORDER BY ts_ms DESC, seq DESC
    LIMIT 1
),
window_rows AS (
    SELECT
        ts_ms, seq,
        ask_p1, ask_p2, ask_p3, ask_p4, ask_p5, ask_p6, ask_p7, ask_p8, ask_p9, ask_p10,
        bid_p1, bid_p2, bid_p3, bid_p4, bid_p5, bid_p6, bid_p7, bid_p8, bid_p9, bid_p10,
        ask_q1, ask_q2, ask_q3, ask_q4, ask_q5, ask_q6, ask_q7, ask_q8, ask_q9, ask_q10,
        bid_q1, bid_q2, bid_q3, bid_q4, bid_q5, bid_q6, bid_q7, bid_q8, bid_q9, bid_q10,
        tot_ask, tot_bid
    FROM read_parquet($1)
    WHERE ts_ms >= $2 AND ts_ms < $3
)
SELECT
    ts_ms,
    ask_p1, ask_p2, ask_p3, ask_p4, ask_p5, ask_p6, ask_p7, ask_p8, ask_p9, ask_p10,
    bid_p1, bid_p2, bid_p3, bid_p4, bid_p5, bid_p6, bid_p7, bid_p8, bid_p9, bid_p10,
    ask_q1, ask_q2, ask_q3, ask_q4, ask_q5, ask_q6, ask_q7, ask_q8, ask_q9, ask_q10,
    bid_q1, bid_q2, bid_q3, bid_q4, bid_q5, bid_q6, bid_q7, bid_q8, bid_q9, bid_q10,
    tot_ask, tot_bid
FROM (
    SELECT * FROM carry
    UNION ALL
    SELECT * FROM window_rows
)
ORDER BY ts_ms ASC, seq ASC
";

const SPAN_TRADE_QUERY: &str = "
SELECT
    CAST(ts_ms AS BIGINT),
    CAST(price AS BIGINT),
    CAST(qty AS BIGINT),
    CAST(side AS BIGINT)
FROM read_parquet($1)
WHERE ts_ms >= $2
  AND ts_ms < $3
  AND price IS NOT NULL AND price > 0
  AND qty IS NOT NULL AND qty > 0
ORDER BY ts_ms ASC, seq ASC
";

const ALL_TRADE_TICKS_QUERY: &str = "
SELECT
    CAST(ts_ms AS BIGINT),
    CAST(price AS BIGINT),
    CAST(qty AS BIGINT),
    CAST(side AS BIGINT)
FROM read_parquet($1)
WHERE ts_ms >= 0
  AND price IS NOT NULL AND price > 0
  AND qty IS NOT NULL AND qty > 0
ORDER BY ts_ms ASC, seq ASC
";

const ALL_STORED_BOOKS_QUERY: &str = "
SELECT
    CAST(ts_ms AS BIGINT),
    ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
    ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
    bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
    bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10
FROM read_parquet($1)
WHERE ts_ms >= 0
  AND (ts_ms // 10000000) < 24
  AND ((ts_ms // 100000) % 100) < 60
  AND ((ts_ms // 1000) % 100) < 60
ORDER BY ts_ms ASC, seq ASC
";

pub struct ArchiveDayReplayData {
    pub previous_close: Option<u64>,
    pub covered: Vec<[u32; 2]>,
    pub books: Vec<api::BookReplayBook>,
    pub trades: Vec<(u32, u32, u64, i64)>,
}

struct BookMinuteMeta {
    rows: u32,
    total_ask: u64,
    total_bid: u64,
    single_price: bool,
}

struct TradeMinuteMeta {
    rows: u32,
    open: u64,
    high: u64,
    low: u64,
    close: u64,
    volume: u64,
    value: u64,
    buy_qty: u64,
    sell_qty: u64,
}

pub fn read_day_data(store: &CollectedStore, hogaplay_dir: &Path) -> Result<ArchiveDayReplayData, String> {
    let book_path = hogaplay_dir.join(SNAPSHOTS_FILE);
    let trade_path = hogaplay_dir.join(TRADES_FILE);
    let [has_books, has_trades] = all_files_exist([&book_path, &trade_path])?;
    let previous_close = read_meta_previous_close(hogaplay_dir);
    if !has_books && !has_trades {
        return Ok(ArchiveDayReplayData {
            previous_close,
            covered: Vec::new(),
            books: Vec::new(),
            trades: Vec::new(),
        });
    }
    let (books, trades) = store.read(|conn| {
        let books = if has_books { query_day_books(conn, &book_path)? } else { Vec::new() };
        let trades = if has_trades { query_day_trades(conn, &trade_path)? } else { Vec::new() };
        Ok::<_, String>((books, trades))
    })?;
    let covered = contiguous_covered(books.first().map(|b| b.minute), books.last().map(|b| b.minute));
    Ok(ArchiveDayReplayData { previous_close, covered, books, trades })
}

pub fn read_day_meta(store: &CollectedStore, hogaplay_dir: &Path, date_str: &str, stock: StockCode) -> Result<api::BookReplayMeta, String> {
    let book_path = hogaplay_dir.join(SNAPSHOTS_FILE);
    let trade_path = hogaplay_dir.join(TRADES_FILE);
    let [has_books, has_trades] = all_files_exist([&book_path, &trade_path])?;

    let (book_by_min, trade_by_min) = if has_books || has_trades {
        store.read(|conn| {
            let book_by_min = if has_books { query_book_meta(conn, &book_path)? } else { BTreeMap::new() };
            let trade_by_min = if has_trades { query_trade_meta(conn, &trade_path)? } else { BTreeMap::new() };
            Ok::<_, String>((book_by_min, trade_by_min))
        })?
    } else {
        (BTreeMap::new(), BTreeMap::new())
    };

    let covered = contiguous_covered(book_by_min.keys().next().copied(), book_by_min.keys().next_back().copied());
    let mut span_counts: BTreeMap<u32, (u32, u32)> = BTreeMap::new();
    let mut active_minutes: BTreeMap<u32, ()> = BTreeMap::new();

    for (&minute, bm) in &book_by_min {
        active_minutes.insert(minute, ());
        let span_start = (minute / u32::from(SPAN_MINUTES)) * u32::from(SPAN_MINUTES);
        span_counts.entry(span_start).or_default().0 += bm.rows;
    }
    for (&minute, tm) in &trade_by_min {
        active_minutes.insert(minute, ());
        let span_start = (minute / u32::from(SPAN_MINUTES)) * u32::from(SPAN_MINUTES);
        span_counts.entry(span_start).or_default().1 += tm.rows;
    }

    let spans = span_counts
        .into_iter()
        .map(|(start_minute, (book_rows, trade_rows))| api::BookReplaySpanSummary {
            start_minute,
            book_rows,
            trade_rows,
            program_rows: 0,
        })
        .collect();

    let mut minutes = Vec::with_capacity(active_minutes.len());
    let mut cum_vol: u64 = 0;
    let mut cum_val: u64 = 0;
    let mut cum_buy_qty: u64 = 0;
    let mut cum_sell_qty: u64 = 0;
    let mut day_open: Option<u64> = None;
    let mut day_high: Option<u64> = None;
    let mut day_low: Option<u64> = None;

    for minute in active_minutes.into_keys() {
        let bm = book_by_min.get(&minute);
        let tm = trade_by_min.get(&minute);

        if let Some(t) = tm {
            cum_vol = cum_vol.saturating_add(t.volume);
            cum_val = cum_val.saturating_add(t.value);
            cum_buy_qty = cum_buy_qty.saturating_add(t.buy_qty);
            cum_sell_qty = cum_sell_qty.saturating_add(t.sell_qty);
            if day_open.is_none() {
                day_open = Some(t.open);
            }
            day_high = Some(day_high.map_or(t.high, |prev| prev.max(t.high)));
            day_low = Some(day_low.map_or(t.low, |prev| prev.min(t.low)));
        }

        minutes.push(api::BookReplayMinuteCheckpoint {
            minute,
            open: tm.map(|t| t.open),
            high: tm.map(|t| t.high),
            low: tm.map(|t| t.low),
            close: tm.map(|t| t.close),
            volume: tm.map_or(0, |t| t.volume),
            cum_vol,
            cum_val,
            cum_buy_qty,
            cum_sell_qty,
            day_open,
            day_high,
            day_low,
            total_ask: bm.map(|b| b.total_ask),
            total_bid: bm.map(|b| b.total_bid),
            program_net_qty: None,
            program_net_amt_million: None,
            single_price: bm.is_some_and(|b| b.single_price),
        });
    }

    Ok(api::BookReplayMeta {
        symbol: api::SymbolCode(domain::Symbol::Stock(stock).as_wire()),
        date: date_str.to_owned(),
        coverage: api::BookReplayCoverage::Collected,
        resolution: api::BookReplayResolution::Tick,
        span_minutes: u32::from(SPAN_MINUTES),
        previous_close: read_meta_previous_close(hogaplay_dir),
        venue_scope: Some(api::ReplayVenueScope::KrxArchive),
        covered,
        gaps_ms: Vec::new(),
        spans,
        minutes,
    })
}

pub fn read_span(store: &CollectedStore, hogaplay_dir: &Path, date_u32: u32, stock_code: &str, start_minute: u16) -> Result<Span, String> {
    let book_path = hogaplay_dir.join(SNAPSHOTS_FILE);
    let trade_path = hogaplay_dir.join(TRADES_FILE);
    let [has_books, has_trades] = all_files_exist([&book_path, &trade_path])?;
    let from_ts = day_minute_to_hhmmss_mmm(start_minute);
    let to_ts = day_minute_to_hhmmss_mmm(start_minute.saturating_add(SPAN_MINUTES));

    let streams = if has_books || has_trades {
        store.read(|conn| {
            let mut streams = Vec::new();
            if has_books
                && let Some(stream) = query_book_span(conn, &book_path, from_ts, to_ts)?
            {
                streams.push(stream);
            }
            if has_trades
                && let Some(stream) = query_trade_span(conn, &trade_path, from_ts, to_ts)?
            {
                streams.push(stream);
            }
            Ok::<_, String>(streams)
        })?
    } else {
        Vec::new()
    };

    Ok(Span {
        date: date_u32,
        start_minute,
        length_minutes: SPAN_MINUTES,
        symbol: format!("{stock_code}_AL"),
        streams,
    })
}

pub fn read_trade_ticks(store: &CollectedStore, hogaplay_dir: &Path, date: KstDate) -> Result<Vec<CollectedTradeTick>, String> {
    let path = hogaplay_dir.join(TRADES_FILE);
    if !file_exists(&path)? {
        return Ok(Vec::new());
    }
    let path_text = path_str(&path)?;
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    store.read(|conn| query_trade_ticks(conn, path_text, day_start_ms))
}

fn query_trade_ticks(conn: &Connection, path_text: &str, day_start_ms: i64) -> Result<Vec<CollectedTradeTick>, String> {
    let mut stmt = conn.prepare(ALL_TRADE_TICKS_QUERY).map_err(|e| format!("아카이브 체결 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt.query(params![path_text]).map_err(|e| format!("아카이브 체결 조회 실행 실패({path_text}): {e}"))?;

    let mut ticks = Vec::new();
    while let Some(row) = rows.next().map_err(|e| format!("아카이브 체결 행 읽기 실패({path_text}): {e}"))? {
        let ts_ms = row.get::<_, i64>(0).map_err(|e| format!("ts_ms 읽기 실패({path_text}): {e}"))?;
        let Some(day_ms) = hhmmss_mmm_to_day_ms(ts_ms) else {
            continue;
        };
        let price = row.get::<_, i64>(1).map_err(|e| format!("price 읽기 실패({path_text}): {e}"))?;
        let qty = row.get::<_, i64>(2).map_err(|e| format!("qty 읽기 실패({path_text}): {e}"))?;
        let raw_side = row.get::<_, Option<i64>>(3).map_err(|e| format!("side 읽기 실패({path_text}): {e}"))?.unwrap_or(0);
        if price <= 0 || qty <= 0 {
            continue;
        }
        let sec = (day_ms / 1000) as u32;
        let Some(hhmmss) = TimeOfDay::hms(sec / 3600, (sec % 3600) / 60, sec % 60) else {
            continue;
        };
        let (side, signed_qty) = if raw_side > 0 {
            (Some(TradeSide::Buy), qty)
        } else if raw_side < 0 {
            (Some(TradeSide::Sell), -qty)
        } else {
            (None, qty)
        };
        ticks.push(CollectedTradeTick {
            recv_ms: day_start_ms + day_ms,
            hhmmss,
            price_won: price as u64,
            signed_qty,
            side,
            instant_value_thousand_won: None,
            exchange: Some(Exchange::Krx),
        });
    }
    Ok(ticks)
}

pub(crate) struct StoredDayStream {
    pub books: Vec<StoredBook>,
    pub trades: Vec<StoredTrade>,
}

pub(crate) fn read_stored_books_and_trades(
    store: &CollectedStore,
    hogaplay_dir: &Path,
    date: KstDate,
) -> Result<Option<StoredDayStream>, String> {
    let book_path = hogaplay_dir.join(SNAPSHOTS_FILE);
    if !file_exists(&book_path)? {
        return Ok(None);
    }
    let trade_path = hogaplay_dir.join(TRADES_FILE);
    let has_trades = file_exists(&trade_path)?;
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    store.read(|conn| {
        let books = query_stored_books(conn, &book_path, day_start_ms)?;
        let trades = if has_trades {
            query_stored_trades(conn, &trade_path, day_start_ms)?
        } else {
            Vec::new()
        };
        Ok::<_, String>(Some(StoredDayStream { books, trades }))
    })
}

fn query_stored_books(conn: &Connection, path: &Path, day_start_ms: i64) -> Result<Vec<StoredBook>, String> {
    let path_text = path_str(path)?;
    let mut stmt = conn.prepare(ALL_STORED_BOOKS_QUERY).map_err(|e| format!("아카이브 호가 스냅샷 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt.query(params![path_text]).map_err(|e| format!("아카이브 호가 스냅샷 조회 실행 실패({path_text}): {e}"))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| format!("아카이브 호가 스냅샷 행 읽기 실패({path_text}): {e}"))? {
        let ts_ms = row.get::<_, i64>(0).map_err(|e| format!("ts_ms 읽기 실패({path_text}): {e}"))?;
        let Some(day_ms) = hhmmss_mmm_to_day_ms(ts_ms) else {
            continue;
        };
        let mut asks = [BookSideLevel::default(); 10];
        for (level, slot) in asks.iter_mut().enumerate() {
            let price_won = row.get::<_, Option<i64>>(1 + level * 2).map_err(|e| format!("ask_p 읽기 실패({path_text}): {e}"))?.unwrap_or(0).unsigned_abs();
            let qty = row.get::<_, Option<i64>>(2 + level * 2).map_err(|e| format!("ask_q 읽기 실패({path_text}): {e}"))?.unwrap_or(0).max(0) as u64;
            *slot = BookSideLevel { price_won, qty };
        }
        let mut bids = [BookSideLevel::default(); 10];
        for (level, slot) in bids.iter_mut().enumerate() {
            let price_won = row.get::<_, Option<i64>>(21 + level * 2).map_err(|e| format!("bid_p 읽기 실패({path_text}): {e}"))?.unwrap_or(0).unsigned_abs();
            let qty = row.get::<_, Option<i64>>(22 + level * 2).map_err(|e| format!("bid_q 읽기 실패({path_text}): {e}"))?.unwrap_or(0).max(0) as u64;
            *slot = BookSideLevel { price_won, qty };
        }
        out.push(StoredBook { recv_ms: day_start_ms + day_ms, asks, bids });
    }
    Ok(out)
}

fn query_stored_trades(conn: &Connection, path: &Path, day_start_ms: i64) -> Result<Vec<StoredTrade>, String> {
    let path_text = path_str(path)?;
    let mut stmt = conn.prepare(ALL_TRADE_TICKS_QUERY).map_err(|e| format!("아카이브 체결 스냅샷 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt.query(params![path_text]).map_err(|e| format!("아카이브 체결 스냅샷 조회 실행 실패({path_text}): {e}"))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| format!("아카이브 체결 스냅샷 행 읽기 실패({path_text}): {e}"))? {
        let ts_ms = row.get::<_, i64>(0).map_err(|e| format!("ts_ms 읽기 실패({path_text}): {e}"))?;
        let Some(day_ms) = hhmmss_mmm_to_day_ms(ts_ms) else {
            continue;
        };
        let price = row.get::<_, i64>(1).map_err(|e| format!("price 읽기 실패({path_text}): {e}"))?;
        let qty = row.get::<_, i64>(2).map_err(|e| format!("qty 읽기 실패({path_text}): {e}"))?;
        let raw_side = row.get::<_, Option<i64>>(3).map_err(|e| format!("side 읽기 실패({path_text}): {e}"))?.unwrap_or(0);
        if price <= 0 || qty <= 0 {
            continue;
        }
        let signed_qty = if raw_side < 0 { -qty } else { qty };
        out.push(StoredTrade { recv_ms: day_start_ms + day_ms, price_won: price as u64, signed_qty });
    }
    Ok(out)
}

fn query_day_books(conn: &Connection, path: &Path) -> Result<Vec<api::BookReplayBook>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(DAY_BOOK_QUERY).map_err(|e| format!("아카이브 호가 조회 준비 실패({path_s}): {e}"))?;
    let rows = stmt
        .query_map(params![path_s], |row| {
            let minute = row.get::<_, i32>(0)? as u32;
            let mut asks = Vec::with_capacity(10);
            for level in 0..10 {
                let price = row.get::<_, Option<i64>>(1 + level * 2)?.unwrap_or(0).max(0) as u64;
                if price > 0 {
                    let qty = row.get::<_, Option<i64>>(2 + level * 2)?.unwrap_or(0).max(0) as u64;
                    asks.push([price, qty]);
                }
            }
            let mut bids = Vec::with_capacity(10);
            for level in 0..10 {
                let price = row.get::<_, Option<i64>>(21 + level * 2)?.unwrap_or(0).max(0) as u64;
                if price > 0 {
                    let qty = row.get::<_, Option<i64>>(22 + level * 2)?.unwrap_or(0).max(0) as u64;
                    bids.push([price, qty]);
                }
            }
            let total_ask = row.get::<_, Option<i64>>(41)?.unwrap_or(0).max(0) as u64;
            let total_bid = row.get::<_, Option<i64>>(42)?.unwrap_or(0).max(0) as u64;
            Ok(api::BookReplayBook { minute, asks, bids, total_ask, total_bid })
        })
        .map_err(|e| format!("아카이브 호가 조회 실행 실패({path_s}): {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("아카이브 호가 행 읽기 실패({path_s}): {e}"))
}

fn query_day_trades(conn: &Connection, path: &Path) -> Result<Vec<(u32, u32, u64, i64)>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(DAY_TRADE_QUERY).map_err(|e| format!("아카이브 체결 조회 준비 실패({path_s}): {e}"))?;
    let rows = stmt
        .query_map(params![path_s], |row| {
            let minute = row.get::<_, i32>(0)? as u32;
            let ts_ms = row.get::<_, i64>(1)?;
            let price = row.get::<_, i64>(2)?.unsigned_abs();
            let qty = row.get::<_, i64>(3)?.max(0);
            let side = row.get::<_, Option<i64>>(4)?.unwrap_or(0);
            let signed_qty = if side < 0 { -qty } else { qty };
            let time_sec = hhmmss_mmm_to_sec(ts_ms).unwrap_or(minute * 60);
            Ok((minute, time_sec, price, signed_qty))
        })
        .map_err(|e| format!("아카이브 체결 조회 실행 실패({path_s}): {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("아카이브 체결 행 읽기 실패({path_s}): {e}"))
}

fn query_book_meta(conn: &Connection, path: &Path) -> Result<BTreeMap<u32, BookMinuteMeta>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(META_BOOK_QUERY).map_err(|e| format!("아카이브 호가 메타 조회 준비 실패({path_s}): {e}"))?;
    let rows = stmt
        .query_map(params![path_s], |row| {
            let minute = row.get::<_, i32>(0)? as u32;
            let count = row.get::<_, i64>(1)?.max(0).min(i64::from(u32::MAX)) as u32;
            let total_ask = row.get::<_, Option<i64>>(2)?.unwrap_or(0).max(0) as u64;
            let total_bid = row.get::<_, Option<i64>>(3)?.unwrap_or(0).max(0) as u64;
            let ask_cnt = row.get::<_, i32>(4)?;
            let bid_cnt = row.get::<_, i32>(5)?;
            let single_price = ask_cnt > 0 && bid_cnt > 0 && ask_cnt <= 3 && bid_cnt <= 3;
            Ok((minute, BookMinuteMeta { rows: count, total_ask, total_bid, single_price }))
        })
        .map_err(|e| format!("아카이브 호가 메타 조회 실행 실패({path_s}): {e}"))?;
    let mut map = BTreeMap::new();
    for entry in rows {
        let (minute, meta) = entry.map_err(|e| format!("아카이브 호가 메타 행 읽기 실패({path_s}): {e}"))?;
        map.insert(minute, meta);
    }
    Ok(map)
}

fn query_trade_meta(conn: &Connection, path: &Path) -> Result<BTreeMap<u32, TradeMinuteMeta>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(META_TRADE_QUERY).map_err(|e| format!("아카이브 체결 메타 조회 준비 실패({path_s}): {e}"))?;
    let rows = stmt
        .query_map(params![path_s], |row| {
            let minute = row.get::<_, i32>(0)? as u32;
            let count = row.get::<_, i64>(1)?.max(0).min(i64::from(u32::MAX)) as u32;
            let open = row.get::<_, i64>(2)?.unsigned_abs();
            let high = row.get::<_, i64>(3)?.unsigned_abs();
            let low = row.get::<_, i64>(4)?.unsigned_abs();
            let close = row.get::<_, i64>(5)?.unsigned_abs();
            let volume = row.get::<_, i64>(6)?.max(0) as u64;
            let value = row.get::<_, i128>(7)?.clamp(0, i128::from(u64::MAX)) as u64;
            let buy_qty = row.get::<_, i64>(8)?.max(0) as u64;
            let sell_qty = row.get::<_, i64>(9)?.max(0) as u64;
            Ok((minute, TradeMinuteMeta { rows: count, open, high, low, close, volume, value, buy_qty, sell_qty }))
        })
        .map_err(|e| format!("아카이브 체결 메타 조회 실행 실패({path_s}): {e}"))?;
    let mut map = BTreeMap::new();
    for entry in rows {
        let (minute, meta) = entry.map_err(|e| format!("아카이브 체결 메타 행 읽기 실패({path_s}): {e}"))?;
        map.insert(minute, meta);
    }
    Ok(map)
}

fn query_book_span(conn: &Connection, path: &Path, from_ts: i64, to_ts: i64) -> Result<Option<Stream>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(SPAN_BOOK_QUERY).map_err(|e| format!("아카이브 호가 구간 조회 준비 실패({path_s}): {e}"))?;
    let col_count = StreamKind::Book.columns().len();
    let mut columns: Vec<Vec<i64>> = (0..col_count).map(|_| Vec::new()).collect();
    let rows = stmt
        .query_map(params![path_s, from_ts, to_ts], |row| {
            let ts_ms = row.get::<_, i64>(0)?;
            let Some(day_ms) = hhmmss_mmm_to_day_ms(ts_ms) else {
                return Ok(None);
            };
            let mut vals = Vec::with_capacity(col_count);
            vals.push(clamp_i32(day_ms));
            vals.push(day_ms / 1000);
            for i in 0..20 {
                let px = row.get::<_, Option<i64>>(1 + i)?.unwrap_or(0).max(0);
                vals.push(clamp_i32(px));
            }
            for i in 0..22 {
                let qty = row.get::<_, Option<i64>>(21 + i)?.unwrap_or(0).max(0);
                vals.push(clamp_i32(qty));
            }
            Ok(Some(vals))
        })
        .map_err(|e| format!("아카이브 호가 구간 조회 실행 실패({path_s}): {e}"))?;
    for row in rows {
        let Some(vals) = row.map_err(|e| format!("아카이브 호가 구간 행 읽기 실패({path_s}): {e}"))? else {
            continue;
        };
        for (col, val) in columns.iter_mut().zip(vals) {
            col.push(val);
        }
    }
    if columns[0].is_empty() {
        return Ok(None);
    }
    Ok(Some(Stream { kind: StreamKind::Book, columns }))
}

fn query_trade_span(conn: &Connection, path: &Path, from_ts: i64, to_ts: i64) -> Result<Option<Stream>, String> {
    let path_s = path_str(path)?;
    let mut stmt = conn.prepare(SPAN_TRADE_QUERY).map_err(|e| format!("아카이브 체결 구간 조회 준비 실패({path_s}): {e}"))?;
    let mut columns: Vec<Vec<i64>> = (0..5).map(|_| Vec::new()).collect();
    let rows = stmt
        .query_map(params![path_s, from_ts, to_ts], |row| {
            let ts_ms = row.get::<_, i64>(0)?;
            let Some(day_ms) = hhmmss_mmm_to_day_ms(ts_ms) else {
                return Ok(None);
            };
            let price = row.get::<_, i64>(1)?.abs();
            let qty = row.get::<_, i64>(2)?.max(0);
            let side = row.get::<_, Option<i64>>(3)?.unwrap_or(0);
            let signed_qty = if side < 0 { -qty } else { qty };
            Ok(Some([
                clamp_i32(day_ms),
                day_ms / 1000,
                clamp_i32(price),
                clamp_i32(signed_qty),
                KRX_VENUE_CODE,
            ]))
        })
        .map_err(|e| format!("아카이브 체결 구간 조회 실행 실패({path_s}): {e}"))?;
    for row in rows {
        let Some(vals) = row.map_err(|e| format!("아카이브 체결 구간 행 읽기 실패({path_s}): {e}"))? else {
            continue;
        };
        for (col, val) in columns.iter_mut().zip(vals) {
            col.push(val);
        }
    }
    if columns[0].is_empty() {
        return Ok(None);
    }
    Ok(Some(Stream { kind: StreamKind::Trades, columns }))
}

fn contiguous_covered(first: Option<u32>, last: Option<u32>) -> Vec<[u32; 2]> {
    match (first, last) {
        (Some(start), Some(end)) if end >= start => vec![[start, end]],
        _ => Vec::new(),
    }
}

const QUOTE_MINUTES_QUERY: &str = "
WITH parsed AS (
    SELECT
        CAST((ts_ms // 10000000) * 60 + ((ts_ms // 100000) % 100) AS INTEGER) AS minute,
        CAST((ts_ms // 10000000) * 3600 + ((ts_ms // 100000) % 100) * 60 + ((ts_ms // 1000) % 100) AS INTEGER) AS sec,
        ts_ms, seq,
        ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
        ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
        bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
        bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10,
        (CASE WHEN ask_p1 IS NOT NULL AND ask_p1 != 0 AND ask_q1 IS NOT NULL AND ask_q1 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p2 IS NOT NULL AND ask_p2 != 0 AND ask_q2 IS NOT NULL AND ask_q2 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p3 IS NOT NULL AND ask_p3 != 0 AND ask_q3 IS NOT NULL AND ask_q3 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p4 IS NOT NULL AND ask_p4 != 0 AND ask_q4 IS NOT NULL AND ask_q4 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p5 IS NOT NULL AND ask_p5 != 0 AND ask_q5 IS NOT NULL AND ask_q5 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p6 IS NOT NULL AND ask_p6 != 0 AND ask_q6 IS NOT NULL AND ask_q6 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p7 IS NOT NULL AND ask_p7 != 0 AND ask_q7 IS NOT NULL AND ask_q7 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p8 IS NOT NULL AND ask_p8 != 0 AND ask_q8 IS NOT NULL AND ask_q8 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p9 IS NOT NULL AND ask_p9 != 0 AND ask_q9 IS NOT NULL AND ask_q9 > 0 THEN 1 ELSE 0 END
         + CASE WHEN ask_p10 IS NOT NULL AND ask_p10 != 0 AND ask_q10 IS NOT NULL AND ask_q10 > 0 THEN 1 ELSE 0 END) AS ask_cnt,
        (CASE WHEN bid_p1 IS NOT NULL AND bid_p1 != 0 AND bid_q1 IS NOT NULL AND bid_q1 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p2 IS NOT NULL AND bid_p2 != 0 AND bid_q2 IS NOT NULL AND bid_q2 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p3 IS NOT NULL AND bid_p3 != 0 AND bid_q3 IS NOT NULL AND bid_q3 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p4 IS NOT NULL AND bid_p4 != 0 AND bid_q4 IS NOT NULL AND bid_q4 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p5 IS NOT NULL AND bid_p5 != 0 AND bid_q5 IS NOT NULL AND bid_q5 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p6 IS NOT NULL AND bid_p6 != 0 AND bid_q6 IS NOT NULL AND bid_q6 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p7 IS NOT NULL AND bid_p7 != 0 AND bid_q7 IS NOT NULL AND bid_q7 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p8 IS NOT NULL AND bid_p8 != 0 AND bid_q8 IS NOT NULL AND bid_q8 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p9 IS NOT NULL AND bid_p9 != 0 AND bid_q9 IS NOT NULL AND bid_q9 > 0 THEN 1 ELSE 0 END
         + CASE WHEN bid_p10 IS NOT NULL AND bid_p10 != 0 AND bid_q10 IS NOT NULL AND bid_q10 > 0 THEN 1 ELSE 0 END) AS bid_cnt,
        (CASE WHEN ask_p1 IS NOT NULL AND ask_p1 != 0 AND ask_q1 IS NOT NULL AND ask_q1 > 0 THEN CAST(ask_q1 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p2 IS NOT NULL AND ask_p2 != 0 AND ask_q2 IS NOT NULL AND ask_q2 > 0 THEN CAST(ask_q2 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p3 IS NOT NULL AND ask_p3 != 0 AND ask_q3 IS NOT NULL AND ask_q3 > 0 THEN CAST(ask_q3 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p4 IS NOT NULL AND ask_p4 != 0 AND ask_q4 IS NOT NULL AND ask_q4 > 0 THEN CAST(ask_q4 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p5 IS NOT NULL AND ask_p5 != 0 AND ask_q5 IS NOT NULL AND ask_q5 > 0 THEN CAST(ask_q5 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p6 IS NOT NULL AND ask_p6 != 0 AND ask_q6 IS NOT NULL AND ask_q6 > 0 THEN CAST(ask_q6 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p7 IS NOT NULL AND ask_p7 != 0 AND ask_q7 IS NOT NULL AND ask_q7 > 0 THEN CAST(ask_q7 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p8 IS NOT NULL AND ask_p8 != 0 AND ask_q8 IS NOT NULL AND ask_q8 > 0 THEN CAST(ask_q8 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p9 IS NOT NULL AND ask_p9 != 0 AND ask_q9 IS NOT NULL AND ask_q9 > 0 THEN CAST(ask_q9 AS BIGINT) ELSE 0 END
         + CASE WHEN ask_p10 IS NOT NULL AND ask_p10 != 0 AND ask_q10 IS NOT NULL AND ask_q10 > 0 THEN CAST(ask_q10 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p1 IS NOT NULL AND bid_p1 != 0 AND bid_q1 IS NOT NULL AND bid_q1 > 0 THEN CAST(bid_q1 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p2 IS NOT NULL AND bid_p2 != 0 AND bid_q2 IS NOT NULL AND bid_q2 > 0 THEN CAST(bid_q2 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p3 IS NOT NULL AND bid_p3 != 0 AND bid_q3 IS NOT NULL AND bid_q3 > 0 THEN CAST(bid_q3 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p4 IS NOT NULL AND bid_p4 != 0 AND bid_q4 IS NOT NULL AND bid_q4 > 0 THEN CAST(bid_q4 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p5 IS NOT NULL AND bid_p5 != 0 AND bid_q5 IS NOT NULL AND bid_q5 > 0 THEN CAST(bid_q5 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p6 IS NOT NULL AND bid_p6 != 0 AND bid_q6 IS NOT NULL AND bid_q6 > 0 THEN CAST(bid_q6 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p7 IS NOT NULL AND bid_p7 != 0 AND bid_q7 IS NOT NULL AND bid_q7 > 0 THEN CAST(bid_q7 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p8 IS NOT NULL AND bid_p8 != 0 AND bid_q8 IS NOT NULL AND bid_q8 > 0 THEN CAST(bid_q8 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p9 IS NOT NULL AND bid_p9 != 0 AND bid_q9 IS NOT NULL AND bid_q9 > 0 THEN CAST(bid_q9 AS BIGINT) ELSE 0 END
         + CASE WHEN bid_p10 IS NOT NULL AND bid_p10 != 0 AND bid_q10 IS NOT NULL AND bid_q10 > 0 THEN CAST(bid_q10 AS BIGINT) ELSE 0 END) AS level_total
    FROM read_parquet($1)
    WHERE ts_ms >= 0
      AND ts_ms < $2
      AND (ts_ms // 10000000) < 24
      AND ((ts_ms // 100000) % 100) < 60
      AND ((ts_ms // 1000) % 100) < 60
),
ranked AS (
    SELECT
        minute, sec, ask_cnt, bid_cnt, level_total,
        ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
        ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
        bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
        bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10,
        row_number() OVER (PARTITION BY minute ORDER BY ts_ms DESC, seq DESC) AS rn_close,
        row_number() OVER (
            PARTITION BY minute
            ORDER BY (CASE WHEN ask_cnt <= 3 AND bid_cnt <= 3 THEN -1 ELSE level_total END) DESC, ts_ms ASC, seq ASC
        ) AS rn_peak
    FROM parsed
)
SELECT
    minute, sec, rn_close, rn_peak, ask_cnt, bid_cnt, level_total,
    ask_p1, ask_q1, ask_p2, ask_q2, ask_p3, ask_q3, ask_p4, ask_q4, ask_p5, ask_q5,
    ask_p6, ask_q6, ask_p7, ask_q7, ask_p8, ask_q8, ask_p9, ask_q9, ask_p10, ask_q10,
    bid_p1, bid_q1, bid_p2, bid_q2, bid_p3, bid_q3, bid_p4, bid_q4, bid_p5, bid_q5,
    bid_p6, bid_q6, bid_p7, bid_q7, bid_p8, bid_q8, bid_p9, bid_q9, bid_p10, bid_q10
FROM ranked
WHERE rn_close = 1 OR rn_peak = 1
ORDER BY minute ASC
";

const SESSION_CLOSE_SEC: u32 = 20 * 3600;
const DEFAULT_REGULAR_SESSION_CLOSE_TS_MS: i64 = 153_000_000;

struct ArchiveMinuteAcc {
    close_sec: u32,
    single_price: bool,
    close: Ladder,
    peak: Ladder,
}

#[derive(Debug)]
pub enum QuoteDayError {
    Corrupt(String),
    Unavailable(String),
}

const ENVIRONMENT_ERROR_PREFIXES: [&str; 7] = [
    "IO Error: Cannot open file",
    "IO Error: Could not read from file",
    "IO Error: No files found",
    "Out of Memory Error:",
    "Invalid Error: std::bad_alloc",
    "INTERRUPT Error:",
    "FATAL Error:",
];

impl StoreReadError for QuoteDayError {
    fn unavailable(reason: String) -> Self {
        QuoteDayError::Unavailable(reason)
    }

    fn reason(&self) -> Option<&str> {
        match self {
            QuoteDayError::Unavailable(reason) => Some(reason),
            QuoteDayError::Corrupt(_) => None,
        }
    }
}

fn query_failure(context: &str, path: &Path, error: duckdb::Error) -> QuoteDayError {
    let blames_file = matches!(&error, duckdb::Error::DuckDBFailure(_, Some(message)) if !ENVIRONMENT_ERROR_PREFIXES.iter().any(|prefix| message.starts_with(prefix)));
    let reason = format!("{context}({}): {error}", path.display());
    if blames_file && reads_to_the_end(path) { QuoteDayError::Corrupt(reason) } else { QuoteDayError::Unavailable(reason) }
}

fn reads_to_the_end(path: &Path) -> bool {
    std::fs::File::open(path).and_then(|mut file| std::io::copy(&mut file, &mut std::io::sink())).is_ok()
}

fn corrupt_row(column: &str, path: &str, error: duckdb::Error) -> QuoteDayError {
    QuoteDayError::Corrupt(format!("{column} 읽기 실패({path}): {error}"))
}

pub fn read_quote_day(store: &CollectedStore, hogaplay_dir: &Path) -> Result<Option<QuoteDay>, QuoteDayError> {
    let snaps_path = hogaplay_dir.join(SNAPSHOTS_FILE);
    if !file_exists(&snaps_path).map_err(QuoteDayError::Unavailable)? {
        return Ok(None);
    }
    let regular_close_ts_ms = read_meta_regular_session_close_ms(hogaplay_dir)
        .unwrap_or(DEFAULT_REGULAR_SESSION_CLOSE_TS_MS);
    let by_minute = store.read(|conn| query_quote_minutes(conn, &snaps_path, regular_close_ts_ms))?;

    if by_minute.is_empty() {
        return Ok(None);
    }

    let mut minutes = Vec::with_capacity(by_minute.len());
    let mut last_minute = 0u16;
    for (minute, acc) in by_minute {
        last_minute = minute;
        let price_max = merge_price_max_ladders(
            if acc.single_price { None } else { Some(&acc.close) },
            (!acc.peak.is_empty()).then_some(&acc.peak),
        );
        let quote = VenueQuote { close: acc.close, peak: acc.peak, price_max };
        minutes.push(QuoteMinute {
            minute,
            close_sec: acc.close_sec,
            single_price: acc.single_price,
            combined: quote.clone(),
            krx: quote,
            nxt: VenueQuote::default(),
        });
    }

    let mut gaps = Vec::new();
    let after_last = (u32::from(last_minute) + 1) * 60;
    if after_last < SESSION_CLOSE_SEC {
        gaps.push((after_last, SESSION_CLOSE_SEC));
    }

    Ok(Some(QuoteDay { closed: true, minutes, gaps }))
}

fn query_quote_minutes(conn: &Connection, path: &Path, regular_close_ts_ms: i64) -> Result<BTreeMap<u16, ArchiveMinuteAcc>, QuoteDayError> {
    let path_s = path_str(path).map_err(QuoteDayError::Unavailable)?;
    let mut stmt = conn
        .prepare(QUOTE_MINUTES_QUERY)
        .map_err(|e| query_failure("아카이브 분 호가 조회 준비 실패", path, e))?;
    let mut rows = stmt
        .query(params![path_s, regular_close_ts_ms])
        .map_err(|e| query_failure("아카이브 분 호가 조회 실행 실패", path, e))?;

    let mut by_minute: BTreeMap<u16, ArchiveMinuteAcc> = BTreeMap::new();
    while let Some(row) = rows.next().map_err(|e| query_failure("아카이브 분 호가 행 읽기 실패", path, e))? {
        let minute_raw = row.get::<_, i32>(0).map_err(|e| corrupt_row("minute", path_s, e))?;
        let Ok(minute) = u16::try_from(minute_raw) else { continue };
        let sec = row.get::<_, i32>(1).map_err(|e| corrupt_row("sec", path_s, e))?.max(0) as u32;
        let rn_close = row.get::<_, i64>(2).map_err(|e| corrupt_row("rn_close", path_s, e))?;
        let rn_peak = row.get::<_, i64>(3).map_err(|e| corrupt_row("rn_peak", path_s, e))?;
        let ask_cnt = row.get::<_, i64>(4).map_err(|e| corrupt_row("ask_cnt", path_s, e))?;
        let bid_cnt = row.get::<_, i64>(5).map_err(|e| corrupt_row("bid_cnt", path_s, e))?;
        let level_total = row.get::<_, i64>(6).map_err(|e| corrupt_row("level_total", path_s, e))?;
        let single_price = ask_cnt <= 3 && bid_cnt <= 3;

        let mut asks = Vec::with_capacity(10);
        for level in 0..10 {
            let price = row.get::<_, Option<i64>>(7 + level * 2).map_err(|e| corrupt_row("ask_p", path_s, e))?.unwrap_or(0).abs();
            let qty = row.get::<_, Option<i64>>(8 + level * 2).map_err(|e| corrupt_row("ask_q", path_s, e))?.unwrap_or(0).max(0);
            if price > 0 && qty > 0 {
                asks.push(LevelQty(price, qty));
            }
        }
        asks.sort_unstable_by_key(|level| level.0);

        let mut bids = Vec::with_capacity(10);
        for level in 0..10 {
            let price = row.get::<_, Option<i64>>(27 + level * 2).map_err(|e| corrupt_row("bid_p", path_s, e))?.unwrap_or(0).abs();
            let qty = row.get::<_, Option<i64>>(28 + level * 2).map_err(|e| corrupt_row("bid_q", path_s, e))?.unwrap_or(0).max(0);
            if price > 0 && qty > 0 {
                bids.push(LevelQty(price, qty));
            }
        }
        bids.sort_unstable_by_key(|level| Reverse(level.0));

        let ladder = Ladder { asks, bids };
        let entry = by_minute.entry(minute).or_insert_with(|| ArchiveMinuteAcc {
            close_sec: sec,
            single_price,
            close: Ladder::default(),
            peak: Ladder::default(),
        });
        if rn_close == 1 {
            entry.close_sec = sec;
            entry.single_price = single_price;
            entry.close = ladder.clone();
        }
        if rn_peak == 1 && !single_price && level_total > 0 {
            entry.peak = ladder;
        }
    }

    Ok(by_minute)
}

fn merge_price_max_ladders(first: Option<&Ladder>, second: Option<&Ladder>) -> Ladder {
    let mut asks = BTreeMap::<i64, i64>::new();
    let mut bids = BTreeMap::<i64, i64>::new();
    for ladder in [first, second].into_iter().flatten() {
        for &LevelQty(price, qty) in &ladder.asks {
            let entry = asks.entry(price).or_insert(0);
            if qty > *entry {
                *entry = qty;
            }
        }
        for &LevelQty(price, qty) in &ladder.bids {
            let entry = bids.entry(price).or_insert(0);
            if qty > *entry {
                *entry = qty;
            }
        }
    }
    Ladder {
        asks: asks.into_iter().map(|(price, qty)| LevelQty(price, qty)).collect(),
        bids: bids.into_iter().rev().map(|(price, qty)| LevelQty(price, qty)).collect(),
    }
}

fn clamp_i32(value: i64) -> i64 {
    value.clamp(i64::from(i32::MIN), i64::from(i32::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_hogaplay_fixture(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("meta.json"), r#"{"code":"005930","date":"20240827","prev_close":76000}"#).unwrap();
        let conn = CollectedStore::new().connect().unwrap();
        let mut book_rows = Vec::new();
        for (ts_ms, seq, ask1, bid1, qty) in [
            (90050100i64, 1i32, 76100i32, 76000i32, 100i64),
            (90501250i64, 2i32, 76200i32, 76100i32, 250i64),
            (90501500i64, 3i32, 76300i32, 76200i32, 180i64),
        ] {
            let mut cols = vec![format!("{ts_ms}::BIGINT AS ts_ms"), format!("{seq}::INTEGER AS seq")];
            for level in 1..=10 {
                let p = if level <= 4 { ask1 + (level - 1) * 100 } else { 0 };
                cols.push(format!("{p}::INTEGER AS ask_p{level}"));
            }
            for level in 1..=10 {
                let q = if level <= 4 { qty } else { 0 };
                cols.push(format!("{q}::BIGINT AS ask_q{level}"));
            }
            for level in 1..=10 {
                let p = if level <= 4 { bid1 - (level - 1) * 100 } else { 0 };
                cols.push(format!("{p}::INTEGER AS bid_p{level}"));
            }
            for level in 1..=10 {
                let q = if level <= 4 { qty } else { 0 };
                cols.push(format!("{q}::BIGINT AS bid_q{level}"));
            }
            cols.push(format!("{}::BIGINT AS tot_ask", qty * 4));
            cols.push(format!("{}::BIGINT AS tot_bid", qty * 4));
            book_rows.push(format!("SELECT {}", cols.join(", ")));
        }
        conn.execute_batch(&format!(
            "SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)",
            book_rows.join(" UNION ALL "),
            dir.join("snapshots.parquet").display()
        ))
        .unwrap();

        conn.execute_batch(&format!(
            "SET threads = 1; COPY (
                SELECT 90030000::BIGINT AS ts_ms, 1::INTEGER AS seq, 76100::INTEGER AS price, 100::INTEGER AS qty, 1::TINYINT AS side
                UNION ALL
                SELECT 90501200::BIGINT, 2::INTEGER, 76200::INTEGER, 50::INTEGER, 1::TINYINT
                UNION ALL
                SELECT 90501450::BIGINT, 3::INTEGER, 76100::INTEGER, 30::INTEGER, -1::TINYINT
                UNION ALL
                SELECT 90502000::BIGINT, 4::INTEGER, 0::INTEGER, 0::INTEGER, 0::TINYINT
            ) TO '{}' (FORMAT parquet)",
            dir.join("trades.parquet").display()
        ))
        .unwrap();
    }

    fn quote_day_failure(dir: &Path) -> QuoteDayError {
        read_quote_day(&CollectedStore::new(), dir).map(|day| day.map(|day| day.minutes.len())).unwrap_err()
    }

    fn write_many_row_snapshots(dir: &Path) -> Vec<u8> {
        let first_row = book_row_sql(90_000_000, 0, &[(76_100, 100)], &[(76_000, 200)]);
        write_snapshots_parquet(dir, &[format!(
            "SELECT * EXCLUDE (i) REPLACE ((ts_ms + i)::BIGINT AS ts_ms, i::INTEGER AS seq, (ask_q1 + i)::BIGINT AS ask_q1, (bid_q1 + i)::BIGINT AS bid_q1) FROM ({first_row}), range(3000) rows(i)"
        )]);
        std::fs::read(dir.join(SNAPSHOTS_FILE)).unwrap()
    }

    #[test]
    fn quote_day_calls_only_broken_file_contents_corrupt() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("hogaplay");
        let good = write_many_row_snapshots(&hp);
        let snapshots = hp.join(SNAPSHOTS_FILE);
        let overwritten = |from: usize, to: usize, change: fn(u8) -> u8| {
            let mut bytes = good.clone();
            bytes[from..to].iter_mut().for_each(|byte| *byte = change(*byte));
            bytes
        };
        let broken = [
            b"not a parquet file".to_vec(),
            Vec::new(),
            good[..good.len() / 2].to_vec(),
            overwritten(good.len() - 200, good.len() - 8, |_| 0),
            overwritten(4, 400, |_| 0xff),
        ];
        for (case, bytes) in broken.iter().enumerate() {
            std::fs::write(&snapshots, bytes).unwrap();
            let outcome = read_quote_day(&CollectedStore::new(), &hp).map(|day| day.is_some());
            assert!(matches!(outcome, Err(QuoteDayError::Corrupt(_))), "{case}: {outcome:?}");
        }

        write_snapshots_parquet(&hp, &["SELECT 1 AS other_column".to_owned()]);
        let failure = quote_day_failure(&hp);
        assert!(matches!(failure, QuoteDayError::Corrupt(_)), "{failure:?}");

        std::fs::write(&snapshots, &good).unwrap();
        std::fs::set_permissions(&snapshots, std::fs::Permissions::from_mode(0o000)).unwrap();
        let failure = quote_day_failure(&hp);
        assert!(matches!(failure, QuoteDayError::Unavailable(_)), "{failure:?}");

        std::fs::set_permissions(&hp, std::fs::Permissions::from_mode(0o000)).unwrap();
        let failure = quote_day_failure(&hp);
        std::fs::set_permissions(&hp, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(failure, QuoteDayError::Unavailable(_)), "{failure:?}");
    }

    #[test]
    fn quote_day_calls_damaged_page_headers_corrupt() {
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("hogaplay");
        let good = write_many_row_snapshots(&hp);
        let store = CollectedStore::with_threads(1);
        let mut short_reads = 0;
        for at in (4..good.len() - 16).filter(|&at| good[at] == 0x15 && good[at + 2] == 0x15).take(80) {
            let mut bytes = good.clone();
            bytes[at..at + 7].copy_from_slice(&[0x15, 0x00, 0x15, 0xf4, 0xf0, 0xed, 0x01]);
            std::fs::write(hp.join(SNAPSHOTS_FILE), &bytes).unwrap();
            match read_quote_day(&store, &hp) {
                Ok(_) => {}
                Err(QuoteDayError::Corrupt(reason)) => {
                    short_reads += usize::from(reason.contains("Could not read enough bytes"));
                    if short_reads >= 2 {
                        break;
                    }
                }
                Err(failure) => panic!("{at}: {failure:?}"),
            }
        }
        assert!(short_reads > 0, "파일 끝을 넘겨 읽는 손상이 한 번도 나오지 않았다");
    }

    #[test]
    fn a_probed_connection_replaces_a_database_that_a_file_invalidated() {
        let tmp = tempfile::tempdir().unwrap();
        let broken_dir = tmp.path().join("broken");
        let good = write_many_row_snapshots(&broken_dir);
        let footer_len = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
        let store = CollectedStore::new();
        let invalidated = (good.len() - 8 - footer_len..good.len() - 8).filter(|&at| good[at] == 0x16 || good[at] == 0x26).any(|at| {
            let mut bytes = good.clone();
            bytes[at + 1] = 0x37;
            std::fs::write(broken_dir.join(SNAPSHOTS_FILE), &bytes).unwrap();
            matches!(read_quote_day(&store, &broken_dir), Err(QuoteDayError::Corrupt(reason)) if reason.contains("INTERNAL Error"))
        });
        assert!(invalidated, "DuckDB를 무효화하는 손상이 나오지 않았다");

        store.connect_probed().unwrap().execute_batch("SELECT 1").unwrap();
        store.connect().unwrap().execute_batch("SELECT 1").unwrap();
    }

    #[test]
    fn a_file_that_invalidates_duckdb_does_not_break_later_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let broken_dir = tmp.path().join("broken");
        let good_dir = tmp.path().join("good");
        let good = write_many_row_snapshots(&broken_dir);
        write_many_row_snapshots(&good_dir);
        let footer_len = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
        let store = CollectedStore::new();
        let held_before_the_damage = store.connect().unwrap();
        let invalidated = (good.len() - 8 - footer_len..good.len() - 8).filter(|&at| good[at] == 0x16 || good[at] == 0x26).any(|at| {
            let mut bytes = good.clone();
            bytes[at + 1] = 0x37;
            std::fs::write(broken_dir.join(SNAPSHOTS_FILE), &bytes).unwrap();
            match read_quote_day(&store, &broken_dir) {
                Err(QuoteDayError::Corrupt(reason)) => reason.contains("INTERNAL Error"),
                Ok(_) => false,
                Err(failure) => panic!("{at}: {failure:?}"),
            }
        });
        assert!(invalidated, "DuckDB를 무효화하는 손상이 나오지 않았다");
        assert!(held_before_the_damage.execute_batch("SELECT 1").is_err());
        let seven = store.read(|conn| conn.query_row("SELECT 7", [], |row| row.get::<_, i64>(0)).map_err(|e| e.to_string()));
        assert_eq!(seven, Ok(7));
        store.connect().unwrap().execute_batch("SELECT 1").unwrap();

        let path = good_dir.join(SNAPSHOTS_FILE);
        let minutes = store.read_on(held_before_the_damage, |conn| query_quote_minutes(conn, &path, DEFAULT_REGULAR_SESSION_CLOSE_TS_MS)).unwrap();
        assert_eq!(minutes.len(), 1);
        assert_eq!(read_quote_day(&store, &good_dir).unwrap().unwrap().minutes.len(), 1);
    }

    #[test]
    fn reads_meta_span_day_and_ticks_from_hogaplay_fixture() {
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("20240827").join("005930").join("hogaplay");
        write_hogaplay_fixture(&hp);
        let stock = StockCode::parse("005930").unwrap();
        let date = KstDate::new(2024, 8, 27).unwrap();

        let store = CollectedStore::new();
        let meta = read_day_meta(&store, &hp, "20240827", stock).unwrap();
        assert_eq!(meta.venue_scope, Some(api::ReplayVenueScope::KrxArchive));
        assert_eq!(meta.previous_close, Some(76_000));
        assert_eq!(meta.spans.len(), 2);
        assert_eq!(meta.spans[0].start_minute, 540);
        assert_eq!(meta.spans[1].start_minute, 545);
        assert_eq!(meta.spans[1].book_rows, 2);
        assert_eq!(meta.spans[1].trade_rows, 2);

        let span = read_span(&store, &hp, 20240827, "005930", 545).unwrap();
        let encoded = hoga_format::encode(&span).unwrap();
        let decoded = hoga_format::decode(&encoded).unwrap();
        let books = decoded.stream(StreamKind::Book).unwrap();
        assert_eq!(books.rows(), 3);
        assert_eq!(books.column("recv_ms").unwrap()[0], 540 * 60_000 + 50_100);
        assert_eq!(books.column("ask_px1").unwrap()[0], 76_100);
        assert_eq!(books.column("ask_px1").unwrap()[2], 76_300);

        let trades = decoded.stream(StreamKind::Trades).unwrap();
        assert_eq!(trades.rows(), 2);
        assert_eq!(trades.column("qty").unwrap(), &[50, -30]);
        assert_eq!(trades.column("venue").unwrap(), &[1, 1]);

        let day = read_day_data(&store, &hp).unwrap();
        assert_eq!(day.previous_close, Some(76_000));
        assert_eq!(day.covered, vec![[540, 545]]);
        assert_eq!(day.books.len(), 2);
        assert_eq!(day.trades.len(), 3);

        let ticks = read_trade_ticks(&store, &hp, date).unwrap();
        assert_eq!(ticks.len(), 3);
        assert_eq!(ticks[0].exchange, Some(Exchange::Krx));
        assert_eq!(ticks[0].side, Some(TradeSide::Buy));
        assert_eq!(ticks[2].side, Some(TradeSide::Sell));

        let quote_day = read_quote_day(&store, &hp).unwrap().unwrap();
        assert!(quote_day.closed);
        assert_eq!(quote_day.minutes.len(), 2);
        assert_eq!(quote_day.minutes[0].minute, 540);
        assert!(!quote_day.minutes[0].single_price);
        assert_eq!(quote_day.minutes[0].combined.close.ask_total(), 400);
        assert_eq!(quote_day.minutes[0].combined.close.bid_total(), 400);
        assert_eq!(quote_day.minutes[0].krx, quote_day.minutes[0].combined);
        assert!(quote_day.minutes[0].nxt.close.is_empty());
        assert_eq!(quote_day.minutes[1].minute, 545);
        assert_eq!(quote_day.minutes[1].combined.close.ask_total(), 720);
        assert_eq!(quote_day.minutes[1].combined.peak.ask_total(), 1_000);
        assert_eq!(quote_day.gaps, vec![(546 * 60, 20 * 3600)]);
    }

    fn write_snapshots_parquet(dir: &Path, rows: &[String]) {
        std::fs::create_dir_all(dir).unwrap();
        let conn = CollectedStore::new().connect().unwrap();
        conn.execute_batch(&format!(
            "SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)",
            rows.join(" UNION ALL "),
            dir.join("snapshots.parquet").display()
        ))
        .unwrap();
    }

    fn book_row_sql(ts_ms: i64, seq: i32, asks: &[(i32, i64)], bids: &[(i32, i64)]) -> String {
        let mut cols = vec![format!("{ts_ms}::BIGINT AS ts_ms"), format!("{seq}::INTEGER AS seq")];
        for level in 0..10 {
            let p = asks.get(level).map_or(0, |&(price, _)| price);
            cols.push(format!("{p}::INTEGER AS ask_p{}", level + 1));
        }
        for level in 0..10 {
            let q = asks.get(level).map_or(0, |&(_, qty)| qty);
            cols.push(format!("{q}::BIGINT AS ask_q{}", level + 1));
        }
        for level in 0..10 {
            let p = bids.get(level).map_or(0, |&(price, _)| price);
            cols.push(format!("{p}::INTEGER AS bid_p{}", level + 1));
        }
        for level in 0..10 {
            let q = bids.get(level).map_or(0, |&(_, qty)| qty);
            cols.push(format!("{q}::BIGINT AS bid_q{}", level + 1));
        }
        let tot_ask: i64 = asks.iter().map(|&(_, q)| q).sum();
        let tot_bid: i64 = bids.iter().map(|&(_, q)| q).sum();
        cols.push(format!("{tot_ask}::BIGINT AS tot_ask"));
        cols.push(format!("{tot_bid}::BIGINT AS tot_bid"));
        format!("SELECT {}", cols.join(", "))
    }

    #[test]
    fn quote_day_excludes_post_close_reexpansion_while_keeping_replay_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("20240827").join("005930").join("hogaplay");
        let deep_asks = [(76_100, 100), (76_200, 100), (76_300, 100), (76_400, 100)];
        let deep_bids = [(76_000, 150), (75_900, 150), (75_800, 150), (75_700, 150)];
        let auction_asks = [(76_100, 500), (76_200, 500), (76_300, 500), (76_400, 0), (76_500, 0)];
        let auction_bids = [(76_000, 600), (75_900, 600), (75_800, 600), (75_700, 0), (75_600, 0)];
        let sparse_asks = [
            (76_100, 10), (76_200, 10), (76_300, 10), (0, 0), (76_500, 20),
        ];
        write_snapshots_parquet(
            &hp,
            &[
                book_row_sql(151_950_000, 1, &deep_asks, &deep_bids),
                book_row_sql(151_955_000, 2, &sparse_asks, &[]),
                book_row_sql(152_010_000, 3, &auction_asks, &auction_bids),
                book_row_sql(152_955_000, 4, &auction_asks, &auction_bids),
                book_row_sql(153_000_000, 5, &deep_asks, &deep_bids),
                book_row_sql(153_014_200, 6, &deep_asks, &deep_bids),
            ],
        );

        let store = CollectedStore::new();
        let quote_day = read_quote_day(&store, &hp).unwrap().unwrap();
        let minutes: Vec<(u16, bool)> = quote_day.minutes.iter().map(|m| (m.minute, m.single_price)).collect();
        assert_eq!(minutes, vec![(919, false), (920, true), (929, true)]);
        assert_eq!(quote_day.gaps, vec![(930 * 60, 20 * 3600)]);

        let span = read_span(&store, &hp, 20240827, "005930", 930).unwrap();
        let books = span.streams.iter().find(|s| s.kind == StreamKind::Book).unwrap();
        assert_eq!(books.columns[0].len(), 3);
        let day = read_day_data(&store, &hp).unwrap();
        assert_eq!(day.books.last().map(|b| b.minute), Some(930));
    }

    #[test]
    fn quote_day_respects_meta_regular_session_close_on_shifted_session_day() {
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("20241114").join("005930").join("hogaplay");
        std::fs::create_dir_all(&hp).unwrap();
        std::fs::write(
            hp.join("meta.json"),
            r#"{"code":"005930","date":"20241114","regular_session_close_ms":163000000,"prev_close":76000}"#,
        )
        .unwrap();
        let deep_asks = [(76_100, 100), (76_200, 100), (76_300, 100), (76_400, 100)];
        let deep_bids = [(76_000, 150), (75_900, 150), (75_800, 150), (75_700, 150)];
        let auction_asks = [(76_100, 500), (76_200, 500), (76_300, 500)];
        let auction_bids = [(76_000, 600), (75_900, 600), (75_800, 600)];
        write_snapshots_parquet(
            &hp,
            &[
                book_row_sql(153_010_000, 1, &deep_asks, &deep_bids),
                book_row_sql(161_950_000, 2, &deep_asks, &deep_bids),
                book_row_sql(162_510_000, 3, &auction_asks, &auction_bids),
                book_row_sql(163_014_000, 4, &deep_asks, &deep_bids),
            ],
        );

        let store = CollectedStore::new();
        let quote_day = read_quote_day(&store, &hp).unwrap().unwrap();
        let minutes: Vec<(u16, bool)> = quote_day.minutes.iter().map(|m| (m.minute, m.single_price)).collect();
        assert_eq!(minutes, vec![(930, false), (979, false), (985, true)]);
        assert_eq!(quote_day.gaps, vec![(986 * 60, 20 * 3600)]);
    }

    #[test]
    fn reads_stored_books_and_trades_chronologically_and_returns_none_without_snapshots() {
        let tmp = tempfile::tempdir().unwrap();
        let hp = tmp.path().join("20240827").join("005930").join("hogaplay");
        write_hogaplay_fixture(&hp);
        let date = KstDate::new(2024, 8, 27).unwrap();
        let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
        let store = CollectedStore::new();

        let stream = read_stored_books_and_trades(&store, &hp, date).unwrap().unwrap();
        let (books, trades) = (stream.books, stream.trades);
        assert_eq!(books.len(), 3);
        assert_eq!(books[0].recv_ms, day_start_ms + hhmmss_mmm_to_day_ms(90050100).unwrap());
        assert_eq!(books[0].asks[0], BookSideLevel { price_won: 76_100, qty: 100 });
        assert_eq!(books[0].bids[0], BookSideLevel { price_won: 76_000, qty: 100 });
        assert_eq!(books[2].asks[0], BookSideLevel { price_won: 76_300, qty: 180 });
        assert_eq!(trades.len(), 3);
        assert_eq!(trades[0].recv_ms, day_start_ms + hhmmss_mmm_to_day_ms(90030000).unwrap());
        assert_eq!((trades[0].price_won, trades[0].signed_qty), (76_100, 100));
        assert_eq!((trades[2].price_won, trades[2].signed_qty), (76_100, -30));

        let brokers_only = tmp.path().join("20240827").join("000660").join("hogaplay");
        std::fs::create_dir_all(&brokers_only).unwrap();
        std::fs::write(brokers_only.join("brokers.parquet"), b"stub").unwrap();
        assert!(read_stored_books_and_trades(&store, &brokers_only, date).unwrap().is_none());
    }
}
