use std::future::Future;
use std::time::Duration;

use domain::{StockCode, Symbol};
use market_time::{Clock, next_daily};
use broker_io::market_source::{MarketSource, Priority, SourceError};
use server::shared_reads::DAILY_RESET_AT;
use server::symbols::Directory;
use tokio::task::JoinHandle;

use crate::expected::NxtListing;

pub const RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(60),
    Duration::from_secs(5 * 60),
    Duration::from_secs(15 * 60),
];

pub trait DirectorySource: Send + Sync + 'static {
    fn directory(&self, priority: Priority) -> impl Future<Output = Result<Directory, SourceError>> + Send + '_;
}

impl<S: MarketSource> DirectorySource for S {
    fn directory(&self, priority: Priority) -> impl Future<Output = Result<Directory, SourceError>> + Send + '_ {
        MarketSource::directory(self, priority)
    }
}

pub fn nxt_stocks(directory: &Directory) -> Vec<StockCode> {
    directory
        .all()
        .filter_map(|info| match info.symbol {
            Symbol::Stock(code) if info.nxt_enabled => Some(code),
            _ => None,
        })
        .collect()
}

pub fn spawn_refresh<S: DirectorySource>(source: S, clock: Clock, listing: NxtListing) -> JoinHandle<()> {
    tokio::spawn(run_refresh(source, clock, listing))
}

pub async fn run_refresh<S: DirectorySource>(source: S, clock: Clock, listing: NxtListing) {
    let mut attempt = 0usize;
    let mut next_reset = next_daily(clock.now(), DAILY_RESET_AT);
    loop {
        if clock.now() >= next_reset {
            attempt = 0;
            next_reset = next_daily(clock.now(), DAILY_RESET_AT);
        }
        match source.directory(Priority::Background).await {
            Ok(directory) => {
                let codes = nxt_stocks(&directory);
                tracing::info!(count = codes.len(), "NXT 종목 목록을 갱신했다");
                listing.replace(codes);
                attempt = 0;
                next_reset = next_daily(clock.now(), DAILY_RESET_AT);
                clock.sleep_until(next_reset).await;
            }
            Err(error) => {
                let delay = RETRY_DELAYS[attempt.min(RETRY_DELAYS.len() - 1)];
                attempt = attempt.saturating_add(1);
                let retry_at = clock.now().plus_secs(delay.as_secs() as i64);
                let wake_at = retry_at.min(next_reset);
                tracing::warn!(%error, retry_secs = delay.as_secs(), "NXT 종목 목록을 받지 못해 이전 목록을 유지한다");
                clock.sleep_until(wake_at).await;
            }
        }
    }
}
