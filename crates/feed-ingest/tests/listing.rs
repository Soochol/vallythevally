use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, KstTime, Market, StockCode, Symbol, SymbolInfo, SymbolKind};
use feed_ingest::expected::NxtListing;
use feed_ingest::listing::{DirectorySource, RETRY_DELAYS, spawn_refresh};
use market_time::{Clock, kst};
use broker_io::market_source::{Priority, SourceError};
use server::symbols::Directory;
use tokio::time::advance;

fn code(text: &str) -> StockCode {
    StockCode::parse(text).unwrap()
}

fn directory(items: &[(&str, bool)]) -> Directory {
    Directory::build(
        items
            .iter()
            .map(|(text, nxt_enabled)| SymbolInfo {
                symbol: Symbol::Stock(code(text)),
                name: (*text).to_owned(),
                kind: SymbolKind::Common,
                market: Market::Kospi,
                nxt_enabled: *nxt_enabled,
            })
            .collect(),
    )
}

#[derive(Clone)]
struct ScriptedDirectory {
    calls: Arc<Mutex<Vec<(Priority, KstTime)>>>,
    responses: Arc<Mutex<VecDeque<Result<Directory, SourceError>>>>,
    clock: Clock,
}

impl ScriptedDirectory {
    fn new(clock: Clock, responses: impl IntoIterator<Item = Result<Directory, SourceError>>) -> ScriptedDirectory {
        ScriptedDirectory {
            calls: Arc::new(Mutex::new(Vec::new())),
            responses: Arc::new(Mutex::new(responses.into_iter().collect())),
            clock,
        }
    }

    fn calls(&self) -> Vec<(Priority, KstTime)> {
        self.calls.lock().unwrap().clone()
    }
}

impl DirectorySource for ScriptedDirectory {
    async fn directory(&self, priority: Priority) -> Result<Directory, SourceError> {
        self.calls.lock().unwrap().push((priority, self.clock.now()));
        self.responses.lock().unwrap().pop_front().unwrap_or_else(|| Err(SourceError::Malformed("exhausted".into())))
    }
}

async fn settle() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn preloads_only_nxt_stocks_on_start_and_refreshes_after_daily_reset() {
    let day1 = KstDate::new(2026, 11, 30).unwrap();
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let clock = Clock::fake(kst(day1, 7, 44, 0));
    let source = ScriptedDirectory::new(
        clock.clone(),
        [
            Ok(directory(&[("005930", true), ("000660", false)])),
            Ok(directory(&[("005930", false), ("035420", true)])),
            Ok(directory(&[("000660", true)])),
        ],
    );
    let listing = NxtListing::default();
    let task = spawn_refresh(source.clone(), clock.clone(), listing.clone());

    settle().await;
    assert!(listing.contains(code("005930")));
    assert!(!listing.contains(code("000660")));
    assert_eq!(source.calls(), vec![(Priority::Background, kst(day1, 7, 44, 0))]);

    advance(Duration::from_secs(59)).await;
    settle().await;
    assert_eq!(source.calls().len(), 1);

    advance(Duration::from_secs(1)).await;
    settle().await;
    assert!(!listing.contains(code("005930")));
    assert!(listing.contains(code("035420")));
    assert_eq!(source.calls().len(), 2);
    assert_eq!(source.calls()[1], (Priority::Background, kst(day1, 7, 45, 0)));

    advance(Duration::from_secs(24 * 60 * 60)).await;
    settle().await;
    assert!(!listing.contains(code("035420")));
    assert!(listing.contains(code("000660")));
    assert_eq!(source.calls().len(), 3);
    assert_eq!(source.calls()[2], (Priority::Background, kst(day2, 7, 45, 0)));

    task.abort();
}

#[tokio::test(start_paused = true)]
async fn failures_keep_the_previous_listing_and_back_off_one_five_fifteen_minutes() {
    let day = KstDate::new(2026, 11, 30).unwrap();
    let clock = Clock::fake(kst(day, 8, 0, 0));
    let err = || Err(SourceError::Malformed("temporary".into()));
    let source = ScriptedDirectory::new(
        clock.clone(),
        [
            err(),
            err(),
            err(),
            err(),
            Ok(directory(&[("005930", true)])),
        ],
    );
    let listing = NxtListing::default();
    listing.replace([code("035420")]);
    let task = spawn_refresh(source.clone(), clock.clone(), listing.clone());

    settle().await;
    assert_eq!(source.calls().len(), 1);
    assert!(listing.contains(code("035420")));

    for (index, wait) in [RETRY_DELAYS[0], RETRY_DELAYS[1], RETRY_DELAYS[2], RETRY_DELAYS[2]].into_iter().enumerate() {
        advance(wait - Duration::from_secs(1)).await;
        settle().await;
        assert_eq!(source.calls().len(), index + 1);
        assert!(listing.contains(code("035420")));

        advance(Duration::from_secs(1)).await;
        settle().await;
        assert_eq!(source.calls().len(), index + 2);
    }

    assert!(!listing.contains(code("035420")));
    assert!(listing.contains(code("005930")));

    task.abort();
}
