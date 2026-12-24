use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use super::read::RawPrice;
use super::state::Day;
use super::store::LivePriceStore;
use crate::collect::session::WallClock;
use crate::kst::KstTime;
use crate::shared::lane::BlockingStore;
use crate::shared::minute::max_sec_for_day;

pub const FLUSH_EVERY: Duration = Duration::from_secs(2);

#[derive(Debug, Default)]
pub struct LivePriceStats {
    prices: AtomicU64,
    out_of_order: AtomicU64,
    future: AtomicU64,
    saves: AtomicU64,
    store_errors: AtomicU64,
}

impl LivePriceStats {
    pub fn prices(&self) -> u64 {
        self.prices.load(Ordering::Relaxed)
    }

    pub fn out_of_order(&self) -> u64 {
        self.out_of_order.load(Ordering::Relaxed)
    }

    pub fn future(&self) -> u64 {
        self.future.load(Ordering::Relaxed)
    }

    pub fn saves(&self) -> u64 {
        self.saves.load(Ordering::Relaxed)
    }

    pub fn store_errors(&self) -> u64 {
        self.store_errors.load(Ordering::Relaxed)
    }

    fn add(counter: &AtomicU64) {
        counter.fetch_add(1, Ordering::Relaxed);
    }
}

pub(crate) struct Aggregator {
    store: BlockingStore<Box<dyn LivePriceStore>>,
    wall: Arc<dyn WallClock>,
    day: Option<Day>,
    stats: Arc<LivePriceStats>,
}

impl Aggregator {
    pub(crate) fn new(store: Box<dyn LivePriceStore>, wall: Arc<dyn WallClock>, stats: Arc<LivePriceStats>) -> Aggregator {
        Aggregator { store: BlockingStore::new(store), wall, day: None, stats }
    }

    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut dyn LivePriceStore) -> T + Send + 'static) -> Option<T> {
        self.store
            .run(move |store| work(store.as_mut()), "실시간 가격 파일 작업이 멈춰 이 자식의 실시간 가격 쓰기를 그만둡니다")
            .await
    }

    pub(crate) async fn prepare_day(&mut self, recv_ms: i64) {
        let date = KstTime::from_unix_ms(recv_ms).date;
        if self.day.as_ref().is_some_and(|day| day.date() == date) {
            return;
        }
        self.flush().await;
        let stocks = match self.with_store(move |store| store.load(date)).await {
            Some(Ok(stocks)) => stocks,
            Some(Err(error)) => {
                tracing::warn!(%error, date, "그날 실시간 가격 파일을 읽지 못해 빈 상태로 시작합니다");
                LivePriceStats::add(&self.stats.store_errors);
                Vec::new()
            }
            None => Vec::new(),
        };
        self.day = Some(Day::resumed(date, stocks));
    }

    pub(crate) fn apply(&mut self, recv_ms: i64, price: &RawPrice<'_>) {
        let Some(day) = self.day.as_mut() else { return };
        if price.sec > max_sec_for_day(recv_ms, day.date()) {
            LivePriceStats::add(&self.stats.future);
            return;
        }
        let midnight = (recv_ms - i64::from(KstTime::from_unix_ms(recv_ms).ms_of_day)).div_euclid(1000);
        match day.apply(price, midnight + i64::from(price.sec)) {
            true => LivePriceStats::add(&self.stats.prices),
            false => LivePriceStats::add(&self.stats.out_of_order),
        }
    }

    pub(crate) async fn flush(&mut self) {
        let Some((date, stocks)) = self.day.as_ref().and_then(|day| Some((day.date(), day.unsaved()?))) else {
            return;
        };
        let written_at = self.wall.now_ms().div_euclid(1000);
        match self.with_store(move |store| store.save(date, stocks, written_at)).await {
            Some(Ok(())) => {
                LivePriceStats::add(&self.stats.saves);
                if let Some(day) = self.day.as_mut() {
                    day.saved();
                }
            }
            Some(Err(error)) => {
                tracing::warn!(%error, date, "실시간 가격을 파일에 쓰지 못했습니다. 다음 차례에 다시 씁니다");
                LivePriceStats::add(&self.stats.store_errors);
            }
            None => {}
        }
    }

    pub(crate) fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            prices = stats.prices(),
            out_of_order = stats.out_of_order(),
            future = stats.future(),
            saves = stats.saves(),
            store_errors = stats.store_errors(),
            "실시간 가격 누계"
        );
    }
}
