use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use domain::{KstTime, Venue};
use serde::{Deserialize, Serialize};

use super::format::{DataKind, Loaded};
use super::parts::{Part, PartFolder, read_part};
use super::snapshot::{IndexRow, SnapshotBody, SnapshotRow};

const SNAPSHOT_PERIOD_SECS: i64 = 30;
const CLOCK_SKEW_SECS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LivePricesBody {
    pub stocks: Vec<LiveStockPrices>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveStockPrices {
    pub code: String,
    pub combined: LiveCombinedPrice,
    pub krx: Option<LiveVenuePrice>,
    pub nxt: Option<LiveVenuePrice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveVenuePrice {
    pub current_won: u64,
    pub at: i64,
    pub day_volume: u64,
}

impl LiveVenuePrice {
    pub fn order(&self) -> (i64, u64) {
        (self.at, self.day_volume)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCombinedPrice {
    #[serde(flatten)]
    pub trade: LiveVenuePrice,
    pub base_won: u64,
    pub open_won: Option<u64>,
    pub high_won: Option<u64>,
    pub low_won: Option<u64>,
    pub traded_million_won: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PriceTable {
    pub as_of: i64,
    pub stocks: HashMap<String, SnapshotRow>,
    pub indices: Vec<IndexRow>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergedLivePrices {
    pub observation_date: String,
    newest_part_as_of: i64,
    stocks: HashMap<String, LiveStockPrices>,
}

impl LiveStockPrices {
    fn merge(&mut self, other: &LiveStockPrices) {
        if other.combined.trade.order() > self.combined.trade.order() {
            self.combined = other.combined;
        }
        let newer = |held: Option<LiveVenuePrice>, found: Option<LiveVenuePrice>| [held, found].into_iter().flatten().max_by_key(LiveVenuePrice::order);
        self.krx = newer(self.krx, other.krx);
        self.nxt = newer(self.nxt, other.nxt);
    }

    fn overlay(&self, venue: Venue, row: &mut SnapshotRow, day: &str, snapshot_as_of: i64) -> Option<i64> {
        let exchange = match venue {
            Venue::Combined => return self.combined.overlay(row, day, snapshot_as_of),
            Venue::Krx => self.krx,
            Venue::Nxt => self.nxt,
        };
        let trade = exchange.filter(|trade| row.day == day && supersedes(trade.at, row, snapshot_as_of))?;
        row.current_won = trade.current_won;
        row.traded_at = Some(trade.at);
        Some(trade.at)
    }
}

impl LiveCombinedPrice {
    fn overlay(&self, row: &mut SnapshotRow, day: &str, snapshot_as_of: i64) -> Option<i64> {
        let LiveVenuePrice { current_won, at, day_volume } = self.trade;
        let snapshot_is_later_in_the_same_second = row.traded_at == Some(at) && row.volume > day_volume;
        if snapshot_is_later_in_the_same_second || !supersedes(at, row, snapshot_as_of) {
            return None;
        }
        day.clone_into(&mut row.day);
        row.current_won = current_won;
        row.base_won = self.base_won;
        row.volume = day_volume;
        row.traded_at = Some(at);
        row.open_won = self.open_won.unwrap_or(row.open_won);
        row.high_won = self.high_won.unwrap_or(row.high_won);
        row.low_won = self.low_won.unwrap_or(row.low_won);
        row.traded_million_won = self.traded_million_won.unwrap_or(row.traded_million_won);
        Some(at)
    }
}

fn supersedes(at: i64, row: &SnapshotRow, snapshot_as_of: i64) -> bool {
    match row.traded_at {
        Some(traded_at) if traded_at <= snapshot_as_of + CLOCK_SKEW_SECS && traded_at != at => at > traded_at,
        _ => snapshot_as_of - at < SNAPSHOT_PERIOD_SECS,
    }
}

pub fn price_table(venue: Venue, snapshot: &Loaded<SnapshotBody>, live: Option<&MergedLivePrices>) -> PriceTable {
    let day = snapshot.header.observation_date.as_str();
    let live = live.filter(|live| live.observation_date == day);
    let mut as_of = snapshot.header.as_of;
    let mut stocks = HashMap::with_capacity(snapshot.body.stocks.len());
    for row in &snapshot.body.stocks {
        let Entry::Vacant(slot) = stocks.entry(row.code.clone()) else { continue };
        let mut row = row.clone();
        if let Some(at) = live.and_then(|live| live.stocks.get(&row.code)).and_then(|stock| stock.overlay(venue, &mut row, day, snapshot.header.as_of)) {
            as_of = as_of.max(at);
        }
        slot.insert(row);
    }
    PriceTable { as_of, stocks, indices: snapshot.body.indices.clone() }
}

pub fn live_price_path(dir: &Path, observation_date: &str, key_name: &str) -> PathBuf {
    dir.join(DataKind::LivePrice.folder()).join(observation_date).join(format!("{key_name}.json"))
}

pub fn read_own_live_prices(dir: &Path, observation_date: &str, key_name: &str) -> Result<LivePricesBody, String> {
    read_part(&live_price_path(dir, observation_date, key_name), DataKind::LivePrice, key_name).map(|part| part.body)
}

fn merge(observation_date: String, parts: &[Arc<Part<LivePricesBody>>]) -> Option<MergedLivePrices> {
    let newest_part_as_of = parts.iter().map(|part| part.header.as_of).max()?;
    let mut stocks: HashMap<String, LiveStockPrices> = HashMap::new();
    for stock in parts.iter().flat_map(|part| &part.body.stocks) {
        match stocks.entry(stock.code.clone()) {
            Entry::Vacant(slot) => {
                slot.insert(stock.clone());
            }
            Entry::Occupied(mut held) => held.get_mut().merge(stock),
        }
    }
    Some(MergedLivePrices { observation_date, newest_part_as_of, stocks })
}

pub struct LivePriceBoard {
    current: RwLock<Option<Arc<MergedLivePrices>>>,
    folder: PartFolder<LivePricesBody>,
}

impl Default for LivePriceBoard {
    fn default() -> Self {
        LivePriceBoard::new()
    }
}

impl LivePriceBoard {
    pub fn new() -> Self {
        LivePriceBoard { current: RwLock::new(None), folder: PartFolder::new(DataKind::LivePrice, "실시간 가격 조각을 읽지 못해 이전 조각을 둡니다") }
    }

    pub fn current(&self) -> Option<Arc<MergedLivePrices>> {
        self.current.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn errors(&self) -> u64 {
        self.folder.errors()
    }

    pub fn age_secs(&self, now: KstTime) -> Option<i64> {
        self.current().map(|merged| now.unix() - merged.newest_part_as_of)
    }

    pub fn poll(&self, dir: &Path) {
        let Some(changed) = self.folder.poll(dir) else { return };
        let merged = merge(changed.observation_date, &changed.parts).map(Arc::new);
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = merged;
    }
}

struct Built {
    snapshot: Arc<Loaded<SnapshotBody>>,
    live: Option<Arc<MergedLivePrices>>,
    table: Arc<PriceTable>,
}

#[derive(Default)]
pub(crate) struct PriceTables {
    krx: RwLock<Option<Built>>,
    combined: RwLock<Option<Built>>,
    nxt: RwLock<Option<Built>>,
}

impl PriceTables {
    fn slot(&self, venue: Venue) -> &RwLock<Option<Built>> {
        match venue {
            Venue::Krx => &self.krx,
            Venue::Combined => &self.combined,
            Venue::Nxt => &self.nxt,
        }
    }

    pub(crate) fn current(&self, venue: Venue) -> Option<Arc<PriceTable>> {
        self.slot(venue).read().unwrap_or_else(|e| e.into_inner()).as_ref().map(|built| built.table.clone())
    }

    pub(crate) fn refresh(&self, venue: Venue, snapshot: Option<Arc<Loaded<SnapshotBody>>>, live: Option<Arc<MergedLivePrices>>) {
        let Some(snapshot) = snapshot else { return };
        let unchanged = self.slot(venue).read().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|built| {
            Arc::ptr_eq(&built.snapshot, &snapshot) && match (&built.live, &live) {
                (Some(built), Some(live)) => Arc::ptr_eq(built, live),
                (built, live) => built.is_none() && live.is_none(),
            }
        });
        if unchanged {
            return;
        }
        let table = Arc::new(price_table(venue, &snapshot, live.as_deref()));
        *self.slot(venue).write().unwrap_or_else(|e| e.into_inner()) = Some(Built { snapshot, live, table });
    }
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::{Header, SharedData, replace_snapshot_at, write_snapshot};

    const DAY: &str = "20261224";
    const AS_OF: i64 = 1_798_070_400;

    fn header(kind: DataKind, date: &str, as_of: i64) -> Header {
        Header::new(kind, KstDate::parse_yyyymmdd(date).unwrap(), as_of, as_of, Vec::new())
    }

    fn row(code: &str, traded_at: Option<i64>) -> SnapshotRow {
        SnapshotRow { code: code.into(), day: DAY.into(), current_won: 10_000, base_won: 9_900, open_won: 9_950, high_won: 10_100, low_won: 9_800, volume: 1_000, traded_million_won: 10, traded_at }
    }

    fn write_board(dir: &Path, venue: Venue, as_of: i64, stocks: Vec<SnapshotRow>) {
        let requested = stocks.len() as u32;
        let body = SnapshotBody { closing: false, requested, missing: 0, stocks, indices: Vec::new() };
        write_snapshot(dir, header(crate::snapshot_kind(venue), DAY, as_of), body).unwrap();
    }

    fn write_every_venue(dir: &Path, as_of: i64, rows: &[SnapshotRow]) {
        for venue in Venue::ALL {
            write_board(dir, venue, as_of, rows.to_vec());
        }
    }

    fn venue_price(current_won: u64, at: i64, day_volume: u64) -> LiveVenuePrice {
        LiveVenuePrice { current_won, at, day_volume }
    }

    fn live(code: &str, current_won: u64, at: i64, day_volume: u64) -> LiveStockPrices {
        let combined = LiveCombinedPrice { trade: venue_price(current_won, at, day_volume), base_won: 9_000, open_won: Some(9_100), high_won: Some(11_000), low_won: Some(9_050), traded_million_won: Some(77) };
        LiveStockPrices { code: code.into(), combined, krx: None, nxt: None }
    }

    fn write_live(dir: &Path, date: &str, key: &str, stocks: Vec<LiveStockPrices>) {
        replace_snapshot_at(live_price_path(dir, date, key), header(DataKind::LivePrice, date, AS_OF), LivePricesBody { stocks }).unwrap();
    }

    async fn polled(dir: &Path) -> Arc<SharedData> {
        let data = SharedData::new();
        data.enable(dir.to_path_buf());
        data.poll_once(dir).await;
        data
    }

    fn row_of(data: &SharedData, venue: Venue, code: &str) -> SnapshotRow {
        data.price_table(venue).expect("가격표").stocks[code].clone()
    }

    #[tokio::test]
    async fn a_krx_trade_changes_every_combined_field_but_only_the_price_and_time_of_krx() {
        let tmp = tempfile::tempdir().unwrap();
        let rows = [row("005930", Some(AS_OF - 100)), row("000660", Some(AS_OF - 100))];
        write_every_venue(tmp.path(), AS_OF, &rows);
        let trade = LiveStockPrices { krx: Some(venue_price(10_500, AS_OF + 2, 1_500)), ..live("005930", 10_500, AS_OF + 2, 1_500) };
        write_live(tmp.path(), DAY, "collect-01", vec![trade, live("999999", 1, AS_OF + 2, 1)]);
        let data = polled(tmp.path()).await;

        let combined = row_of(&data, Venue::Combined, "005930");
        assert_eq!(
            combined,
            SnapshotRow { current_won: 10_500, base_won: 9_000, open_won: 9_100, high_won: 11_000, low_won: 9_050, volume: 1_500, traded_million_won: 77, traded_at: Some(AS_OF + 2), ..rows[0].clone() }
        );
        assert_eq!(row_of(&data, Venue::Krx, "005930"), SnapshotRow { current_won: 10_500, traded_at: Some(AS_OF + 2), ..rows[0].clone() });
        assert_eq!(row_of(&data, Venue::Nxt, "005930"), rows[0], "KRX 체결은 NXT를 바꾸지 않는다");
        for venue in Venue::ALL {
            let table = data.price_table(venue).unwrap();
            assert_eq!(table.stocks.len(), 2, "표의 종목은 전 종목 시세의 종목이다");
            assert_eq!(table.stocks["000660"], rows[1], "체결이 없는 종목은 전 종목 시세 그대로");
        }
        assert_eq!(data.price_table(Venue::Combined).unwrap().as_of, AS_OF + 2);
        assert_eq!(data.price_table(Venue::Nxt).unwrap().as_of, AS_OF, "덮은 체결이 없으면 시세의 기준 시각");
    }

    #[tokio::test]
    async fn an_nxt_trade_and_a_trade_without_an_exchange_leave_the_other_venues_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let rows = [row("005930", Some(AS_OF - 100)), row("000660", Some(AS_OF - 100))];
        write_every_venue(tmp.path(), AS_OF, &rows);
        let nxt = LiveStockPrices { nxt: Some(venue_price(10_300, AS_OF + 1, 1_100)), ..live("005930", 10_300, AS_OF + 1, 1_100) };
        write_live(tmp.path(), DAY, "collect-01", vec![nxt, live("000660", 10_400, AS_OF + 1, 1_200)]);
        let data = polled(tmp.path()).await;

        assert_eq!(row_of(&data, Venue::Nxt, "005930").current_won, 10_300);
        assert_eq!(row_of(&data, Venue::Krx, "005930"), rows[0]);
        assert_eq!(row_of(&data, Venue::Combined, "000660").current_won, 10_400);
        assert_eq!(row_of(&data, Venue::Krx, "000660"), rows[1], "거래소 표시가 없는 체결은 통합만");
        assert_eq!(row_of(&data, Venue::Nxt, "000660"), rows[1]);
    }

    #[tokio::test]
    async fn values_the_trade_does_not_carry_stay_as_the_snapshot_has_them() {
        let tmp = tempfile::tempdir().unwrap();
        let rows = [row("005930", Some(AS_OF - 100))];
        write_every_venue(tmp.path(), AS_OF, &rows);
        let mut trade = live("005930", 10_500, AS_OF + 2, 1_500);
        trade.combined = LiveCombinedPrice { open_won: None, high_won: None, low_won: None, traded_million_won: None, ..trade.combined };
        write_live(tmp.path(), DAY, "collect-01", vec![trade]);
        let data = polled(tmp.path()).await;

        let combined = row_of(&data, Venue::Combined, "005930");
        assert_eq!((combined.current_won, combined.open_won, combined.high_won, combined.low_won, combined.traded_million_won), (10_500, 9_950, 10_100, 9_800, 10));
    }

    #[tokio::test]
    async fn an_older_trade_never_covers_a_newer_snapshot_value() {
        let at = AS_OF - 100;
        let cases: [(&str, Option<i64>, i64, bool); 9] = [
            ("체결이 시세의 마지막 체결보다 새것", Some(at - 5), AS_OF, true),
            ("시세의 마지막 체결이 더 새것(끊긴 뒤 새 시세)", Some(at + 5), AS_OF, false),
            ("끊긴 뒤 아직 시세가 체결보다 오래됨", Some(at - 5), at - 1, true),
            ("같은 초, 조회가 그 초 뒤에 시작했는지 모름", Some(at), at + 29, true),
            ("같은 초, 한 주기 뒤에 시작한 조회", Some(at), at + 30, false),
            ("체결 시각이 없는 행, 새 시세", None, at + 30, false),
            ("체결 시각이 없는 행, 아직 오래된 시세", None, at + 29, true),
            ("미래로 적힌 체결 시각, 새 시세", Some(AS_OF + 3_600), at + 30, false),
            ("미래로 적힌 체결 시각, 아직 오래된 시세", Some(AS_OF + 3_600), at + 29, true),
        ];
        for (name, traded_at, as_of, live_wins) in cases {
            let tmp = tempfile::tempdir().unwrap();
            write_every_venue(tmp.path(), as_of, &[row("005930", traded_at)]);
            let trade = LiveStockPrices { krx: Some(venue_price(10_500, at, 1_500)), ..live("005930", 10_500, at, 1_500) };
            write_live(tmp.path(), DAY, "collect-01", vec![trade]);
            let data = polled(tmp.path()).await;
            for venue in [Venue::Combined, Venue::Krx] {
                assert_eq!(row_of(&data, venue, "005930").current_won, if live_wins { 10_500 } else { 10_000 }, "{name} {venue:?}");
            }
        }
    }

    #[tokio::test]
    async fn the_larger_day_volume_wins_within_the_same_second() {
        for (snapshot_volume, live_wins) in [(1_600, false), (1_500, true), (1_400, true)] {
            let tmp = tempfile::tempdir().unwrap();
            write_board(tmp.path(), Venue::Combined, AS_OF + 1, vec![SnapshotRow { volume: snapshot_volume, ..row("005930", Some(AS_OF)) }]);
            write_live(tmp.path(), DAY, "collect-01", vec![live("005930", 10_500, AS_OF, 1_500)]);
            let data = polled(tmp.path()).await;
            let shown = row_of(&data, Venue::Combined, "005930");
            assert_eq!((shown.current_won, shown.volume), if live_wins { (10_500, 1_500) } else { (10_000, snapshot_volume) }, "시세 거래량 {snapshot_volume}");
        }
    }

    #[tokio::test]
    async fn a_snapshot_trade_slightly_ahead_of_as_of_is_not_covered_by_an_older_trade() {
        let tmp = tempfile::tempdir().unwrap();
        write_board(tmp.path(), Venue::Combined, AS_OF, vec![row("005930", Some(AS_OF + 1))]);
        write_live(tmp.path(), DAY, "collect-01", vec![live("005930", 10_500, AS_OF - 20, 900)]);
        let data = polled(tmp.path()).await;
        let shown = row_of(&data, Venue::Combined, "005930");
        assert_eq!((shown.current_won, shown.volume, shown.traded_at), (10_000, 1_000, Some(AS_OF + 1)));
    }

    #[tokio::test]
    async fn fragments_of_another_day_and_venue_rows_of_another_day_are_not_covered() {
        let tmp = tempfile::tempdir().unwrap();
        let yesterdays_row = SnapshotRow { day: "20261223".into(), ..row("005930", Some(AS_OF - 86_400)) };
        write_every_venue(tmp.path(), AS_OF, std::slice::from_ref(&yesterdays_row));
        let trade = LiveStockPrices { krx: Some(venue_price(10_500, AS_OF + 1, 5)), ..live("005930", 10_500, AS_OF + 1, 5) };
        write_live(tmp.path(), "20261223", "collect-01", vec![trade.clone()]);
        let data = polled(tmp.path()).await;
        assert_eq!(row_of(&data, Venue::Combined, "005930"), yesterdays_row, "어제 조각은 오늘 시세를 덮지 않는다");

        write_live(tmp.path(), DAY, "collect-01", vec![trade]);
        data.poll_once(tmp.path()).await;
        let combined = row_of(&data, Venue::Combined, "005930");
        assert_eq!((combined.current_won, combined.base_won, combined.day.as_str()), (10_500, 9_000, DAY), "통합은 기준가까지 오늘 것이다");
        assert_eq!(row_of(&data, Venue::Krx, "005930"), yesterdays_row, "기준가가 전날 것인 행은 덮지 않는다");
    }

    #[tokio::test]
    async fn a_stock_in_two_key_fragments_takes_the_newer_trade_of_each_venue() {
        let tmp = tempfile::tempdir().unwrap();
        write_every_venue(tmp.path(), AS_OF, &[row("005930", Some(AS_OF - 100))]);
        let first = LiveStockPrices { krx: Some(venue_price(10_100, AS_OF + 1, 100)), nxt: Some(venue_price(10_900, AS_OF + 3, 300)), ..live("005930", 10_900, AS_OF + 3, 300) };
        let second = LiveStockPrices { krx: Some(venue_price(10_200, AS_OF + 2, 200)), ..live("005930", 10_200, AS_OF + 3, 299) };
        write_live(tmp.path(), DAY, "collect-01", vec![first]);
        write_live(tmp.path(), DAY, "collect-02", vec![second]);
        let data = polled(tmp.path()).await;

        assert_eq!(row_of(&data, Venue::Combined, "005930").current_won, 10_900, "같은 초면 누적 거래량이 큰 것");
        assert_eq!(row_of(&data, Venue::Krx, "005930").current_won, 10_200);
        assert_eq!(row_of(&data, Venue::Nxt, "005930").current_won, 10_900);
    }

    #[tokio::test]
    async fn the_table_stays_until_a_file_changes_and_a_broken_fragment_keeps_the_last_one() {
        let tmp = tempfile::tempdir().unwrap();
        write_every_venue(tmp.path(), AS_OF, &[row("005930", Some(AS_OF - 100))]);
        write_live(tmp.path(), DAY, "collect-01", vec![live("005930", 10_500, AS_OF + 1, 1_100)]);
        let data = polled(tmp.path()).await;
        let first = data.price_table(Venue::Combined).unwrap();
        data.poll_once(tmp.path()).await;
        assert!(Arc::ptr_eq(&first, &data.price_table(Venue::Combined).unwrap()));

        std::fs::write(live_price_path(tmp.path(), DAY, "collect-01"), "{broken").unwrap();
        data.poll_once(tmp.path()).await;
        assert_eq!(row_of(&data, Venue::Combined, "005930").current_won, 10_500);
        assert_eq!(data.error_count(DataKind::LivePrice), 1);

        write_live(tmp.path(), DAY, "collect-01", vec![live("005930", 10_700, AS_OF + 2, 1_200)]);
        data.poll_once(tmp.path()).await;
        assert_eq!(row_of(&data, Venue::Combined, "005930").current_won, 10_700);
        assert!(data.is_ready(DataKind::LivePrice));
        assert_eq!(data.age_secs(DataKind::LivePrice, KstTime::from_unix(AS_OF + 7)), Some(7));
    }

    #[tokio::test]
    async fn there_is_no_table_before_the_snapshot_and_the_snapshot_alone_is_the_table() {
        let tmp = tempfile::tempdir().unwrap();
        write_live(tmp.path(), DAY, "collect-01", vec![live("005930", 10_500, AS_OF + 1, 1_100)]);
        let data = polled(tmp.path()).await;
        assert!(Venue::ALL.into_iter().all(|venue| data.price_table(venue).is_none()));

        std::fs::remove_file(live_price_path(tmp.path(), DAY, "collect-01")).unwrap();
        let rows = [row("005930", Some(AS_OF - 100))];
        write_board(tmp.path(), Venue::Krx, AS_OF, rows.to_vec());
        data.poll_once(tmp.path()).await;
        assert_eq!(row_of(&data, Venue::Krx, "005930"), rows[0]);
        assert!(data.price_table(Venue::Combined).is_none());
    }
}
