use std::collections::HashMap;
use std::sync::Mutex;

use domain::{KstDate, KstTime};
use futures::future::BoxFuture;
use serde::Serialize;
use serde::de::DeserializeOwned;

use super::dto::{MarketOverviewPhase, MarketOverviewScope};
use super::session::premarket_open_at;
use crate::api::Market;
use crate::db::AppDb;

pub const SNAPSHOT_SAVE_INTERVAL_SECS: i64 = 5 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapshotMetric {
    VenueShare,
    Attribution,
    SessionDna,
    BrokerBook,
    IntradayFlow,
}

impl SnapshotMetric {
    pub const fn as_str(self) -> &'static str {
        match self {
            SnapshotMetric::VenueShare => "venue_share",
            SnapshotMetric::Attribution => "attribution",
            SnapshotMetric::SessionDna => "session_dna",
            SnapshotMetric::BrokerBook => "broker_book",
            SnapshotMetric::IntradayFlow => "intraday_flow",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapshotScope {
    All,
    Kospi,
    Kosdaq,
}

impl SnapshotScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            SnapshotScope::All => "all",
            SnapshotScope::Kospi => "kospi",
            SnapshotScope::Kosdaq => "kosdaq",
        }
    }

    pub const fn from_scope(scope: MarketOverviewScope) -> SnapshotScope {
        match scope {
            MarketOverviewScope::All => SnapshotScope::All,
            MarketOverviewScope::Kospi => SnapshotScope::Kospi,
            MarketOverviewScope::Kosdaq => SnapshotScope::Kosdaq,
        }
    }

    pub const fn from_market(market: Market) -> SnapshotScope {
        match market {
            Market::Kospi => SnapshotScope::Kospi,
            Market::Kosdaq => SnapshotScope::Kosdaq,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StoredSnapshot<T> {
    pub trading_day: KstDate,
    pub saved_at: i64,
    pub value: T,
}

#[derive(Debug, Clone, Copy)]
struct LastSaved {
    trading_day: KstDate,
    saved_at: i64,
    phase: MarketOverviewPhase,
}

#[derive(Default)]
pub struct SnapshotThrottle {
    entries: Mutex<HashMap<(SnapshotMetric, SnapshotScope), LastSaved>>,
}

fn phase_rank(phase: MarketOverviewPhase, at: KstTime, trading_day: KstDate) -> u8 {
    match phase {
        MarketOverviewPhase::Closed if at < premarket_open_at(trading_day) => 0,
        MarketOverviewPhase::PreMarket => 1,
        MarketOverviewPhase::Regular => 2,
        MarketOverviewPhase::AfterMarket => 3,
        MarketOverviewPhase::Closed => 4,
    }
}

fn is_phase_transition(last: LastSaved, now: KstTime, next: MarketOverviewPhase, trading_day: KstDate) -> bool {
    phase_rank(next, now, trading_day) > phase_rank(last.phase, KstTime::from_unix(last.saved_at), last.trading_day)
}

impl SnapshotThrottle {
    pub fn should_save(
        &self,
        metric: SnapshotMetric,
        scope: SnapshotScope,
        trading_day: KstDate,
        now: KstTime,
        phase: MarketOverviewPhase,
        force: bool,
    ) -> bool {
        let entries = self.entries.lock().expect("스냅샷 쓰로틀 잠금");
        let Some(last) = entries.get(&(metric, scope)) else {
            return true;
        };
        if trading_day < last.trading_day {
            return false;
        }
        if trading_day > last.trading_day || force {
            return true;
        }
        if is_phase_transition(*last, now, phase, trading_day) {
            return true;
        }
        now.unix().saturating_sub(last.saved_at) >= SNAPSHOT_SAVE_INTERVAL_SECS
    }

    pub fn mark_saved(
        &self,
        metric: SnapshotMetric,
        scope: SnapshotScope,
        trading_day: KstDate,
        now: KstTime,
        phase: MarketOverviewPhase,
    ) {
        let mut entries = self.entries.lock().expect("스냅샷 쓰로틀 잠금");
        entries.insert((metric, scope), LastSaved { trading_day, saved_at: now.unix(), phase });
    }
}

fn parse_iso_date(raw: &str) -> Option<KstDate> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i32 = raw[0..4].parse().ok()?;
    let month: u8 = raw[5..7].parse().ok()?;
    let day: u8 = raw[8..10].parse().ok()?;
    KstDate::new(year, month, day)
}

#[derive(Debug, Clone, Copy)]
pub struct PersistParams {
    pub metric: SnapshotMetric,
    pub scope: SnapshotScope,
    pub trading_day: KstDate,
    pub now: KstTime,
    pub phase: MarketOverviewPhase,
    pub force: bool,
}

pub trait SnapshotStore: Send + Sync {
    fn save(&self, metric: SnapshotMetric, scope: SnapshotScope, trading_day: KstDate, saved_at: i64, payload: String) -> BoxFuture<'_, bool>;
    fn load(&self, metric: SnapshotMetric, scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>>;
}

impl SnapshotStore for AppDb {
    fn save(&self, metric: SnapshotMetric, scope: SnapshotScope, trading_day: KstDate, saved_at: i64, payload: String) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            let day_str = trading_day.to_string();
            let mut tx = match self.begin_write().await {
                Ok(tx) => tx,
                Err(error) => {
                    tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "시장 종합 스냅샷 쓰기 트랜잭션을 열지 못했습니다");
                    return false;
                }
            };
            let result = sqlx::query(
                "INSERT INTO market_overview_snapshots (metric, scope_key, trading_day, saved_at, payload) \
                 VALUES (?, ?, ?, ?, ?) \
                 ON CONFLICT(metric, scope_key) DO UPDATE SET \
                   trading_day = excluded.trading_day, \
                   saved_at = excluded.saved_at, \
                   payload = excluded.payload \
                 WHERE excluded.trading_day >= market_overview_snapshots.trading_day",
            )
            .bind(metric.as_str())
            .bind(scope.as_str())
            .bind(&day_str)
            .bind(saved_at)
            .bind(&payload)
            .execute(&mut *tx)
            .await;
            if let Err(error) = result {
                tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "시장 종합 스냅샷을 저장하지 못했습니다");
                return false;
            }
            if let Err(error) = tx.commit().await {
                tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "시장 종합 스냅샷 커밋에 실패했습니다");
                return false;
            }
            true
        })
    }

    fn load(&self, metric: SnapshotMetric, scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>> {
        Box::pin(async move {
            let row: Option<(String, i64, String)> = match sqlx::query_as(
                "SELECT trading_day, saved_at, payload FROM market_overview_snapshots WHERE metric = ? AND scope_key = ?",
            )
            .bind(metric.as_str())
            .bind(scope.as_str())
            .fetch_optional(self.read())
            .await
            {
                Ok(row) => row,
                Err(error) => {
                    tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "시장 종합 스냅샷을 읽지 못했습니다");
                    return None;
                }
            };
            let (day_raw, saved_at, payload) = row?;
            let Some(trading_day) = parse_iso_date(&day_raw) else {
                tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), day = %day_raw, "저장된 스냅샷 날짜 형식이 올바르지 않습니다");
                return None;
            };
            Some(StoredSnapshot { trading_day, saved_at, value: payload })
        })
    }
}

#[derive(Default)]
pub struct MemorySnapshots {
    entries: Mutex<HashMap<(SnapshotMetric, SnapshotScope), StoredSnapshot<String>>>,
}

impl SnapshotStore for MemorySnapshots {
    fn save(&self, metric: SnapshotMetric, scope: SnapshotScope, trading_day: KstDate, saved_at: i64, payload: String) -> BoxFuture<'_, bool> {
        let mut entries = self.entries.lock().expect("메모리 스냅샷 잠금");
        let older_than_kept = entries.get(&(metric, scope)).is_some_and(|kept| kept.trading_day > trading_day);
        if !older_than_kept {
            entries.insert((metric, scope), StoredSnapshot { trading_day, saved_at, value: payload });
        }
        Box::pin(std::future::ready(true))
    }

    fn load(&self, metric: SnapshotMetric, scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>> {
        let found = self.entries.lock().expect("메모리 스냅샷 잠금").get(&(metric, scope)).cloned();
        Box::pin(std::future::ready(found))
    }
}

pub async fn persist_snapshot<T: Serialize>(
    store: &dyn SnapshotStore,
    throttle: &SnapshotThrottle,
    params: PersistParams,
    value: &T,
) -> bool {
    let PersistParams { metric, scope, trading_day, now, phase, force } = params;
    if !throttle.should_save(metric, scope, trading_day, now, phase, force) {
        return false;
    }
    let payload = match serde_json::to_string(value) {
        Ok(payload) => payload,
        Err(error) => {
            tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "시장 종합 스냅샷 직렬화에 실패했습니다");
            return false;
        }
    };
    let saved_at = now.unix().max(0);
    if !store.save(metric, scope, trading_day, saved_at, payload).await {
        return false;
    }
    throttle.mark_saved(metric, scope, trading_day, now, phase);
    true
}

pub async fn load_snapshot<T: DeserializeOwned>(
    store: &dyn SnapshotStore,
    metric: SnapshotMetric,
    scope: SnapshotScope,
) -> Option<StoredSnapshot<T>> {
    let StoredSnapshot { trading_day, saved_at, value: payload } = store.load(metric, scope).await?;
    match serde_json::from_str::<T>(&payload) {
        Ok(value) => Some(StoredSnapshot { trading_day, saved_at, value }),
        Err(error) => {
            tracing::warn!(metric = metric.as_str(), scope = scope.as_str(), %error, "저장된 시장 종합 스냅샷 역직렬화에 실패했습니다");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use domain::TimeOfDay;

    use super::*;
    use crate::market_overview::dto::MarketOverviewVenueShare;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn at(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
    }

    fn sample_venue(krx: f64, nxt: f64) -> MarketOverviewVenueShare {
        MarketOverviewVenueShare {
            krx_trade_value_eok: krx,
            nxt_trade_value_eok: nxt,
            krx_ratio_pct: krx / (krx + nxt) * 100.0,
            nxt_ratio_pct: nxt / (krx + nxt) * 100.0,
            snapshot_day: None,
        }
    }

    #[test]
    fn throttle_debounces_within_interval_and_flushes_on_close_or_new_day() {
        let throttle = SnapshotThrottle::default();
        let d1 = day(2026, 11, 6);
        let d2 = day(2026, 11, 9);
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 10, 0, 0), MarketOverviewPhase::Regular, false));
        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 10, 0, 0), MarketOverviewPhase::Regular);

        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 10, 4, 59), MarketOverviewPhase::Regular, false));
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 10, 5, 0), MarketOverviewPhase::Regular, false));
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 10, 1, 0), MarketOverviewPhase::Regular, true));

        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 15, 29, 0), MarketOverviewPhase::Regular);
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 15, 30, 0), MarketOverviewPhase::AfterMarket, false));
        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 15, 30, 0), MarketOverviewPhase::AfterMarket);
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 15, 32, 0), MarketOverviewPhase::AfterMarket, false));
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 20, 0, 0), MarketOverviewPhase::Closed, false));

        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 8, 59, 0), MarketOverviewPhase::PreMarket);
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 9, 0, 10), MarketOverviewPhase::Regular, false));
        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 9, 1, 0), MarketOverviewPhase::Regular);
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d2, 9, 10, 0), MarketOverviewPhase::Regular, true));
    }

    #[test]
    fn throttle_flushes_immediately_on_preopen_closed_to_premarket_transition() {
        let throttle = SnapshotThrottle::default();
        let d1 = day(2026, 11, 6);
        let d2 = day(2026, 11, 9);
        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 7, 58, 0), MarketOverviewPhase::Closed);
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 7, 59, 0), MarketOverviewPhase::Closed, false));
        assert!(throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d2, at(d2, 8, 0, 0), MarketOverviewPhase::PreMarket, false));

        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 20, 0, 0), MarketOverviewPhase::Closed);
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(d1, 20, 1, 0), MarketOverviewPhase::Closed, false));
        throttle.mark_saved(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(day(2026, 11, 7), 0, 28, 0), MarketOverviewPhase::Closed);
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(day(2026, 11, 7), 0, 30, 0), MarketOverviewPhase::Closed, false));
        assert!(!throttle.should_save(SnapshotMetric::VenueShare, SnapshotScope::All, d1, at(day(2026, 11, 7), 0, 30, 0), MarketOverviewPhase::PreMarket, false));
    }

    #[tokio::test]
    async fn memory_store_keeps_the_newest_trading_day_like_the_sqlite_store() {
        let store = MemorySnapshots::default();
        let d1 = day(2026, 11, 6);
        let d2 = day(2026, 11, 9);
        assert!(load_snapshot::<MarketOverviewVenueShare>(&store, SnapshotMetric::VenueShare, SnapshotScope::All).await.is_none());
        let v1 = sample_venue(800.0, 200.0);
        let v2 = sample_venue(900.0, 100.0);
        let params = |trading_day: KstDate, now: KstTime| PersistParams { metric: SnapshotMetric::VenueShare, scope: SnapshotScope::All, trading_day, now, phase: MarketOverviewPhase::Regular, force: true };
        assert!(persist_snapshot(&store, &SnapshotThrottle::default(), params(d2, at(d2, 10, 0, 0)), &v2).await);
        assert!(persist_snapshot(&store, &SnapshotThrottle::default(), params(d1, at(d2, 10, 1, 0)), &v1).await);
        let kept = load_snapshot::<MarketOverviewVenueShare>(&store, SnapshotMetric::VenueShare, SnapshotScope::All).await.unwrap();
        assert_eq!((kept.trading_day, kept.saved_at, kept.value), (d2, at(d2, 10, 0, 0).unix(), v2));
        assert!(load_snapshot::<MarketOverviewVenueShare>(&store, SnapshotMetric::Attribution, SnapshotScope::All).await.is_none());
    }

    #[tokio::test]
    async fn sqlite_store_persists_loads_updates_monotonically_and_handles_corrupt_payload() {
        let tmp = tempfile::tempdir().unwrap();
        let db = AppDb::open(&tmp.path().join("vally.db")).await.unwrap();
        let throttle = SnapshotThrottle::default();
        let d1 = day(2026, 11, 6);
        let d2 = day(2026, 11, 9);

        assert!(load_snapshot::<MarketOverviewVenueShare>(&db, SnapshotMetric::VenueShare, SnapshotScope::All).await.is_none());

        let v1 = sample_venue(800.0, 200.0);
        assert!(
            persist_snapshot(
                &db,
                &throttle,
                PersistParams { metric: SnapshotMetric::VenueShare, scope: SnapshotScope::All, trading_day: d1, now: at(d1, 15, 30, 0), phase: MarketOverviewPhase::AfterMarket, force: false },
                &v1,
            )
            .await
        );
        let loaded = load_snapshot::<MarketOverviewVenueShare>(&db, SnapshotMetric::VenueShare, SnapshotScope::All).await.unwrap();
        assert_eq!(loaded.trading_day, d1);
        assert_eq!(loaded.saved_at, at(d1, 15, 30, 0).unix());
        assert_eq!(loaded.value, v1);

        let v2 = sample_venue(900.0, 100.0);
        assert!(
            !persist_snapshot(
                &db,
                &throttle,
                PersistParams { metric: SnapshotMetric::VenueShare, scope: SnapshotScope::All, trading_day: d1, now: at(d1, 15, 31, 0), phase: MarketOverviewPhase::AfterMarket, force: false },
                &v2,
            )
            .await
        );
        assert!(
            persist_snapshot(
                &db,
                &throttle,
                PersistParams { metric: SnapshotMetric::VenueShare, scope: SnapshotScope::All, trading_day: d2, now: at(d2, 9, 5, 0), phase: MarketOverviewPhase::Regular, force: false },
                &v2,
            )
            .await
        );
        let loaded2 = load_snapshot::<MarketOverviewVenueShare>(&db, SnapshotMetric::VenueShare, SnapshotScope::All).await.unwrap();
        assert_eq!(loaded2.trading_day, d2);
        assert_eq!(loaded2.value, v2);

        let fresh_throttle = SnapshotThrottle::default();
        assert!(
            persist_snapshot(
                &db,
                &fresh_throttle,
                PersistParams { metric: SnapshotMetric::VenueShare, scope: SnapshotScope::All, trading_day: d1, now: at(d2, 9, 10, 0), phase: MarketOverviewPhase::Regular, force: true },
                &v1,
            )
            .await
        );
        let still_d2 = load_snapshot::<MarketOverviewVenueShare>(&db, SnapshotMetric::VenueShare, SnapshotScope::All).await.unwrap();
        assert_eq!(still_d2.trading_day, d2);
        assert_eq!(still_d2.value, v2);

        let mut tx = db.begin_write().await.unwrap();
        sqlx::query("UPDATE market_overview_snapshots SET payload = '{broken' WHERE metric = 'venue_share' AND scope_key = 'all'")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(load_snapshot::<MarketOverviewVenueShare>(&db, SnapshotMetric::VenueShare, SnapshotScope::All).await.is_none());
    }
}
