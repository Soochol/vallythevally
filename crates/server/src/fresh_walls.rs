use std::collections::HashMap;
use std::path::Path;

use domain::{FreshWall, FreshWallChange, FreshWallConfig, FreshWallTracker, KstDate};

use crate::clock::kst;
use crate::collected_store::{bucket_file_name, file_exists, open_connection};
use crate::micro_events::{StoredBook, StoredTrade, crossed_gap, normalize_gaps, query_books, query_trades};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreshWallPoint {
    pub recv_ms: i64,
    pub qty: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FreshWallSpan {
    pub wall: FreshWall,
    pub ended_ms: Option<i64>,
    pub points: Vec<FreshWallPoint>,
}

pub fn store_day_spans(
    day_dir: &Path,
    date: KstDate,
    stock_code: &str,
    buckets: u64,
    gaps_ms: &[(i64, i64)],
    config: FreshWallConfig,
) -> Result<Vec<FreshWallSpan>, String> {
    let symbol = format!("{stock_code}_AL");
    let bucket_file = bucket_file_name(&symbol, buckets);
    let book_path = day_dir.join("0D").join(&bucket_file);
    let trade_path = day_dir.join("0B").join(&bucket_file);
    if !file_exists(&book_path)? {
        return Ok(Vec::new());
    }
    let conn = open_connection()?;
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    let day_end_ms = day_start_ms + 86_400_000;
    let books = query_books(&conn, &book_path, &symbol, day_start_ms, day_end_ms)?;
    let trades = if file_exists(&trade_path)? {
        query_trades(&conn, &trade_path, &symbol, day_start_ms, day_end_ms)?
    } else {
        Vec::new()
    };
    Ok(replay(&books, &trades, gaps_ms, config))
}

fn replay(books: &[StoredBook], trades: &[StoredTrade], gaps_ms: &[(i64, i64)], config: FreshWallConfig) -> Vec<FreshWallSpan> {
    let gaps = normalize_gaps(gaps_ms);
    let mut gap_idx = 0usize;
    let mut prev_ms: Option<i64> = None;
    let mut tracker = FreshWallTracker::new(config);
    let mut spans = SpanBook::default();
    let mut trade_idx = 0usize;
    for book in books {
        while trade_idx < trades.len() && trades[trade_idx].recv_ms <= book.recv_ms {
            let trade = &trades[trade_idx];
            if crossed_gap(&gaps, &mut gap_idx, prev_ms, trade.recv_ms) {
                spans.apply(trade.recv_ms, tracker.reset(trade.recv_ms));
            }
            tracker.on_trade(trade.recv_ms, trade.price_won, trade.signed_qty);
            prev_ms = Some(trade.recv_ms);
            trade_idx += 1;
        }
        if crossed_gap(&gaps, &mut gap_idx, prev_ms, book.recv_ms) {
            spans.apply(book.recv_ms, tracker.reset(book.recv_ms));
        }
        spans.apply(book.recv_ms, tracker.on_book(book.recv_ms, &book.asks, &book.bids));
        prev_ms = Some(book.recv_ms);
    }
    spans.spans
}

#[derive(Default)]
struct SpanBook {
    spans: Vec<FreshWallSpan>,
    index: HashMap<u32, usize>,
}

impl SpanBook {
    fn apply(&mut self, recv_ms: i64, changes: Vec<FreshWallChange>) {
        for change in changes {
            match change {
                FreshWallChange::Appeared(wall) => {
                    self.index.insert(wall.id, self.spans.len());
                    self.spans.push(FreshWallSpan { wall, ended_ms: None, points: vec![FreshWallPoint { recv_ms, qty: wall.qty }] });
                }
                FreshWallChange::Changed(wall) => self.update(wall, recv_ms, None),
                FreshWallChange::Ended { wall, ended_ms } => self.update(wall, ended_ms, Some(ended_ms)),
            }
        }
    }

    fn update(&mut self, wall: FreshWall, recv_ms: i64, ended_ms: Option<i64>) {
        let Some(&at) = self.index.get(&wall.id) else {
            return;
        };
        let span = &mut self.spans[at];
        span.wall = wall;
        span.ended_ms = ended_ms;
        span.points.push(FreshWallPoint { recv_ms, qty: wall.qty });
    }
}
