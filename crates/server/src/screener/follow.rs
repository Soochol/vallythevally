use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use super::Screener;

pub const COPY_WATCH: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopyStamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    ino: u64,
}

pub fn copy_stamp(path: &Path) -> Option<CopyStamp> {
    let meta = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    let ino = std::os::unix::fs::MetadataExt::ino(&meta);
    Some(CopyStamp {
        len: meta.len(),
        modified: meta.modified().ok(),
        #[cfg(unix)]
        ino,
    })
}

pub async fn check_and_reopen(screener: &Arc<Screener>, path: &Path, seen: &mut Option<CopyStamp>) -> bool {
    let now = copy_stamp(path);
    if now.is_none() || now == *seen {
        return false;
    }
    let (reopened, target) = (screener.clone(), path.to_path_buf());
    match tokio::task::spawn_blocking(move || reopened.reopen_copy(&target)).await {
        Ok(Ok(())) => {
            *seen = now;
            tracing::info!("스크리너 저장소 사본이 바뀌어 다시 열었다");
            screener.warm_memory();
            true
        }
        Ok(Err(error)) => {
            tracing::warn!(%error, "바뀐 스크리너 저장소 사본을 다시 열지 못했다");
            false
        }
        Err(error) => {
            tracing::warn!(%error, "스크리너 저장소 사본을 다시 여는 작업이 멈췄다");
            false
        }
    }
}

pub fn spawn_copy_watcher(screener: Arc<Screener>, path: PathBuf, interval: Duration) -> tokio::task::JoinHandle<()> {
    let mut seen = if screener.is_configured() {
        screener.warm_memory();
        copy_stamp(&path)
    } else {
        None
    };
    tokio::spawn(async move {
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            check_and_reopen(&screener, &path, &mut seen).await;
        }
    })
}

pub fn spawn_default_copy_watcher(screener: Arc<Screener>, path: PathBuf) -> tokio::task::JoinHandle<()> {
    spawn_copy_watcher(screener, path, COPY_WATCH)
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;
    use std::sync::Arc;
    use std::time::Duration;

    use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume};

    use super::{check_and_reopen, copy_stamp};
    use crate::api::Market;
    use crate::bars::BarService;
    use crate::clock::Clock;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::wire::MillionWon;
    use crate::market_source::ScreenerListing;
    use crate::screener::Screener;
    use crate::screener::store::{DayBar, Store, Write};
    use crate::symbols::SymbolDirectory;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn bar(d: KstDate, close: u64) -> DayBar {
        let p = Price::from_centi(close * 100).unwrap();
        DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) }
    }

    #[tokio::test]
    async fn check_and_reopen_bumps_generation_and_refreshes_memory_edition() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let code = StockCode::parse("005930").unwrap();
        let d1 = day(2026, 11, 5);
        let d2 = day(2026, 11, 6);

        let operator = Store::open(&db).unwrap();
        let listing = vec![ScreenerListing { code, name: "삼성전자".into(), listed_on: Some(d1), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) }];
        operator.replace_listing(&listing).unwrap();
        operator.extend_calendar(&[d1]).unwrap();
        operator.write(&[Write::Replace { code, bars: vec![bar(d1, 10_000)] }]).unwrap();
        operator.set_last_day(d1).unwrap();
        operator.export_copy(&copy).unwrap();

        let clock = Clock::frozen(KstTime::from_kst_civil(d2, TimeOfDay::hms(10, 0, 0).unwrap()));
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("사본 감시는 키움을 부르지 않는다")));
        let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::keyless(None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let bars = Arc::new(BarService::new(rest.clone(), symbols.clone(), clock.clone()));
        let ro_store = Store::open_read_only(&copy).unwrap();
        let screener = Arc::new(Screener::new(ro_store, rest, bars, symbols, clock));

        let mut seen = copy_stamp(&copy);
        let gen_before = screener.store_generation().await.unwrap();
        let edition_before = screener.current_edition().await.unwrap();
        assert_eq!(edition_before.last_day(), Some(d1));
        assert!(!check_and_reopen(&screener, &copy, &mut seen).await);

        operator.extend_calendar(&[d2]).unwrap();
        operator.write(&[Write::Replace { code, bars: vec![bar(d1, 10_000), bar(d2, 11_000)] }]).unwrap();
        operator.set_last_day(d2).unwrap();
        operator.export_copy(&copy).unwrap();

        assert!(check_and_reopen(&screener, &copy, &mut seen).await);
        assert!(screener.store_generation().await.unwrap() > gen_before);
        let edition_after = screener.current_edition().await.unwrap();
        assert_eq!(edition_after.last_day(), Some(d2));
    }
}
