use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use domain::{KstDate, StockCode};
use duckdb::{Connection, params};

use crate::collected_store::warm::day_dir;
use crate::collected_store::{CollectedStore, DayIndexState, FileStamp, StampLru, path_str};
use crate::shared_data::CollectorPaths;

use super::kind::TradeTicks;
use super::store::prepare_day;

const CACHED_DAYS: usize = 512;
const KST_OFFSET_MS: i64 = 9 * 3_600_000;
const DAY_MS: i64 = 86_400_000;
const CLOCK_PATTERN: &str = r"\s*([01][0-9]|2[0-3])[0-5][0-9][0-5][0-9]\s*";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PriceVolume {
    pub price_won: u64,
    pub buy_qty: u64,
    pub sell_qty: u64,
}

pub type DayPriceVolumes = Arc<Vec<PriceVolume>>;

type CacheKey = (String, String);

pub(super) struct PriceVolumeSource {
    cache: Mutex<StampLru<DayPriceVolumes>>,
}

struct UnreadDay {
    date: KstDate,
    key: CacheKey,
    stamp: FileStamp,
    file: Option<(String, PathBuf)>,
}

#[derive(Default)]
struct Lookup {
    ready: BTreeMap<KstDate, DayPriceVolumes>,
    unread: Vec<UnreadDay>,
}

impl PriceVolumeSource {
    pub(super) fn new() -> Self {
        Self { cache: Mutex::new(StampLru::with_capacity(CACHED_DAYS)) }
    }

    pub(super) async fn closed_days(
        self: &Arc<Self>,
        store: &Arc<CollectedStore>,
        paths: &CollectorPaths,
        stock: StockCode,
        dates: Vec<KstDate>,
    ) -> Result<BTreeMap<KstDate, DayPriceVolumes>, String> {
        let Some(dir) = paths.hoga_dir().map(Path::to_path_buf).filter(|_| !dates.is_empty()) else {
            return Ok(BTreeMap::new());
        };
        let Lookup { mut ready, unread } = {
            let (source, store) = (Arc::clone(self), Arc::clone(store));
            tokio::task::spawn_blocking(move || source.look_up(&store, &dir, stock, &dates))
                .await
                .map_err(|e| format!("가격별 체결량 확인 작업이 멈췄습니다: {e}"))??
        };
        if unread.is_empty() {
            return Ok(ready);
        }
        let permit = store.acquire_permit().await.map_err(|e| format!("시세 저장소 조회 허가를 얻지 못했습니다: {e}"))?;
        let (source, store) = (Arc::clone(self), Arc::clone(store));
        let read = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            source.read_and_keep(&store, unread)
        })
        .await
        .map_err(|e| format!("가격별 체결량 조회 작업이 멈췄습니다: {e}"))??;
        ready.extend(read);
        Ok(ready)
    }

    fn look_up(&self, store: &CollectedStore, dir: &Path, stock: StockCode, dates: &[KstDate]) -> Result<Lookup, String> {
        let mut found = Lookup::default();
        for &date in dates {
            let date_str = date.yyyymmdd();
            let Ok((Some(stamp), DayIndexState::Ready(index))) = store.load_day_index(dir, &date_str) else { continue };
            let Some(coverage) = index.stocks.get(stock.as_str()) else { continue };
            let key = (stock.as_str().to_owned(), date_str);
            if let Some(volumes) = self.cache.lock().expect("price volume cache").get(&key, &stamp) {
                found.ready.insert(date, volumes);
                continue;
            }
            let prepared = prepare_day::<TradeTicks>(&day_dir(dir, &key.1), stock.as_str(), index.buckets, &coverage.gaps)?;
            found.unread.push(UnreadDay { date, key, stamp, file: prepared.targets.into_iter().next() });
        }
        Ok(found)
    }

    fn read_and_keep(&self, store: &CollectedStore, unread: Vec<UnreadDay>) -> Result<Vec<(KstDate, DayPriceVolumes)>, String> {
        let mut volumes = store.read(|connection| query_days(connection, &unread))?;
        let mut cache = self.cache.lock().expect("price volume cache");
        Ok(unread
            .into_iter()
            .map(|day| {
                let kept = Arc::new(volumes.remove(&day.date).unwrap_or_default());
                cache.insert(day.key, day.stamp, Arc::clone(&kept));
                (day.date, kept)
            })
            .collect())
    }
}

fn query_days(connection: &Connection, days: &[UnreadDay]) -> Result<HashMap<KstDate, Vec<PriceVolume>>, String> {
    let mut date_of_file = HashMap::new();
    let mut symbol = None;
    for day in days {
        if let Some((stored_symbol, path)) = &day.file {
            date_of_file.insert(path_str(path)?, day.date);
            symbol = Some(stored_symbol);
        }
    }
    let Some(symbol) = symbol else { return Ok(HashMap::new()) };
    let files = date_of_file.keys().map(|path| format!("'{}'", path.replace('\'', "''"))).collect::<Vec<_>>().join(", ");
    let failed = |e: duckdb::Error| format!("가격별 체결량 조회 실패({files}): {e}");
    let columns = connection
        .prepare(&format!("SELECT DISTINCT name FROM parquet_schema([{files}])"))
        .map_err(failed)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(failed)?;
    let mut statement = connection.prepare(&build_query(&files, &columns)).map_err(failed)?;
    let mut rows = statement.query(params![symbol]).map_err(failed)?;
    let mut by_day: HashMap<KstDate, BTreeMap<u64, PriceVolume>> = HashMap::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let path = row.get::<_, String>(0).map_err(failed)?;
        let day_number = row.get::<_, i64>(1).map_err(failed)?;
        let Some(&date) = date_of_file.get(path.as_str()).filter(|date| date.days_since_epoch() == day_number) else { continue };
        let price_won = row.get::<_, i64>(2).map_err(failed)?.unsigned_abs();
        let buy_qty = saturating_qty(row.get::<_, i128>(3).map_err(failed)?);
        let sell_qty = saturating_qty(row.get::<_, i128>(4).map_err(failed)?);
        let volume = by_day.entry(date).or_default().entry(price_won).or_insert(PriceVolume { price_won, buy_qty: 0, sell_qty: 0 });
        volume.buy_qty = volume.buy_qty.saturating_add(buy_qty);
        volume.sell_qty = volume.sell_qty.saturating_add(sell_qty);
    }
    Ok(by_day.into_iter().map(|(date, prices)| (date, prices.into_values().collect())).collect())
}

fn saturating_qty(sum: i128) -> u64 {
    u64::try_from(sum.max(0)).unwrap_or(u64::MAX)
}

fn build_query(files: &str, columns: &HashSet<String>) -> String {
    let column = |name: &str, kind: &str| if columns.contains(name) { format!("TRY_CAST({name} AS {kind})") } else { format!("CAST(NULL AS {kind})") };
    let (clock, price, qty, plus) = (column("f20", "VARCHAR"), column("f10", "BIGINT"), column("f15", "BIGINT"), column("f15_plus", "BOOLEAN"));
    format!(
        "WITH trades AS (
             SELECT filename AS path, (recv_ms + {KST_OFFSET_MS}) // {DAY_MS} AS day_number, {price} AS price, {qty} AS qty, COALESCE({plus}, false) AS plus
             FROM read_parquet([{files}], filename = true, union_by_name = true)
             WHERE symbol = $1 AND regexp_full_match({clock}, '{CLOCK_PATTERN}')
         )
         SELECT path, day_number, price,
             SUM(CASE WHEN plus THEN qty WHEN qty < 0 THEN 0 ELSE qty // 2 END)::HUGEINT,
             SUM(CASE WHEN plus THEN 0 WHEN qty < 0 THEN -qty::HUGEINT ELSE qty - qty // 2 END)::HUGEINT
         FROM trades
         WHERE price <> 0 AND qty <> 0 AND NOT (plus AND qty < 0)
         GROUP BY path, day_number, price"
    )
}
