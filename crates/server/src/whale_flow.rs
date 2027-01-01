use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Extension, Query, State};
use axum::response::Json;
use axum::routing::get;
use broker_io::market::whale::{WHALE_RECORD_MIN_WON, WHALE_TIER_MIN_WON};
use domain::{KstDate, KstTime, StockCode};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, SymbolCode};
use crate::clock::observation_day;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};
use crate::shared_data::{CELL_MINUTES, WHALE_RETENTION_DAYS, WhaleDayTailer, WhaleLogRecord, WhaleLogSide, list_whale_key_files, read_whale_log_file, whales_day_dir, whales_root_dir};
use crate::watch_day::parse_stocks;

const TIERS: usize = WHALE_TIER_MIN_WON.len() + 1;
const EARLIER_DAYS: usize = WHALE_RETENTION_DAYS - 1;
const FRESH_SECS: i64 = 3;
const HOUR_MINUTES: u16 = 60;
const TEN_MINUTES: u16 = 10;

type TierNets = [i64; TIERS];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleFlowStock {
    pub symbol: SymbolCode,
    #[ts(type = "Array<number>")]
    pub earlier_net_won: Vec<i64>,
    #[ts(type = "number")]
    pub hour_net_won: i64,
    #[ts(type = "number")]
    pub ten_minutes_net_won: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleFlowPage {
    pub earlier_days: Vec<api::KstDate>,
    pub stocks: Vec<WhaleFlowStock>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleDayLine {
    pub symbol: SymbolCode,
    #[ts(type = "Array<number>")]
    pub net_won: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleLinesPage {
    pub start_minute: u16,
    pub end_minute: u16,
    pub cell_minutes: u16,
    pub lines: Vec<WhaleDayLine>,
}

#[derive(Default)]
pub struct WhaleFlowBook {
    days: Mutex<WhaleDays>,
}

impl WhaleFlowBook {
    fn with_days<T>(&self, shared_dir: &Path, now: KstTime, read: impl FnOnce(&mut WhaleDays) -> T) -> T {
        let mut days = self.days.lock().unwrap_or_else(|e| e.into_inner());
        days.refresh(shared_dir, now);
        read(&mut days)
    }
}

#[derive(Default)]
struct WhaleDays {
    today: Option<Today>,
    earlier: BTreeMap<KstDate, HashMap<StockCode, TierNets>>,
    pages: HashMap<usize, Arc<WhaleFlowPage>>,
}

struct Today {
    day: KstDate,
    read_at: i64,
    tailer: WhaleDayTailer,
    generations: HashMap<String, u64>,
    stocks: HashMap<StockCode, BTreeMap<u16, TierNets>>,
    span: Option<(u16, u16)>,
}

impl Today {
    fn new(shared_dir: &Path, day: KstDate, read_at: i64) -> Today {
        let tailer = WhaleDayTailer::new(whales_day_dir(shared_dir, &day.yyyymmdd()));
        Today { day, read_at, tailer, generations: HashMap::new(), stocks: HashMap::new(), span: None }
    }

    fn read_new(&mut self) -> bool {
        let poll = self.tailer.poll();
        let rewritten = poll.records.iter().any(|keyed| self.generations.get(&keyed.key).is_some_and(|known| *known != keyed.generation));
        if rewritten {
            self.tailer.reset_day(self.tailer.day_dir().to_path_buf());
            self.generations.clear();
            self.stocks.clear();
            self.span = None;
        }
        let records = if rewritten { self.tailer.poll().records } else { poll.records };
        let changed = !records.is_empty();
        for keyed in records {
            self.add(&keyed.record);
            self.generations.insert(keyed.key, keyed.generation);
        }
        changed
    }

    fn add(&mut self, record: &WhaleLogRecord) {
        let Ok(stock) = StockCode::parse(&record.symbol) else { return };
        let minute = (record.sec / 60) as u16;
        add_to_tiers(self.stocks.entry(stock).or_default().entry(minute).or_default(), record);
        self.span = Some(self.span.map_or((minute, minute), |(first, last)| (first.min(minute), last.max(minute))));
    }

    fn net_of_last(&self, minutes: u16, cells: &BTreeMap<u16, TierNets>, tier: usize) -> i64 {
        let Some((_, last)) = self.span else { return 0 };
        cells.range((last + 1).saturating_sub(minutes)..).map(|(_, nets)| nets[tier]).sum()
    }
}

impl WhaleDays {
    fn refresh(&mut self, shared_dir: &Path, now: KstTime) {
        let day = observation_day(now);
        if self.today.as_ref().is_none_or(|today| today.day != day) {
            let mut today = Today::new(shared_dir, day, now.unix());
            today.read_new();
            self.today = Some(today);
            self.read_earlier(shared_dir, day);
            self.pages.clear();
            return;
        }
        let Some(today) = self.today.as_mut().filter(|today| !(0..FRESH_SECS).contains(&(now.unix() - today.read_at))) else { return };
        today.read_at = now.unix();
        if today.read_new() {
            self.pages.clear();
        }
    }

    fn read_earlier(&mut self, shared_dir: &Path, today: KstDate) {
        let mut kept = BTreeMap::new();
        for day in recorded_days(shared_dir).into_iter().rev().filter(|day| *day < today) {
            if kept.len() == EARLIER_DAYS {
                break;
            }
            let nets = self.earlier.remove(&day).unwrap_or_else(|| day_nets(&whales_day_dir(shared_dir, &day.yyyymmdd())));
            if !nets.is_empty() {
                kept.insert(day, nets);
            }
        }
        self.earlier = kept;
    }

    fn page(&mut self, tier: usize) -> Arc<WhaleFlowPage> {
        if let Some(page) = self.pages.get(&tier) {
            return page.clone();
        }
        let page = Arc::new(self.build_page(tier));
        self.pages.insert(tier, page.clone());
        page
    }

    fn build_page(&self, tier: usize) -> WhaleFlowPage {
        let earlier_days = self.earlier.keys().map(|day| api::KstDate(*day)).collect();
        let Some(today) = &self.today else { return WhaleFlowPage { earlier_days, stocks: Vec::new() } };
        let mut stocks: Vec<WhaleFlowStock> = today
            .stocks
            .iter()
            .map(|(stock, cells)| WhaleFlowStock {
                symbol: SymbolCode(stock.as_str().to_owned()),
                earlier_net_won: self.earlier.values().map(|nets| nets.get(stock).map_or(0, |nets| nets[tier])).collect(),
                hour_net_won: today.net_of_last(HOUR_MINUTES, cells, tier),
                ten_minutes_net_won: today.net_of_last(TEN_MINUTES, cells, tier),
            })
            .filter(|stock| stock.hour_net_won != 0 || stock.ten_minutes_net_won != 0 || stock.earlier_net_won.iter().any(|won| *won != 0))
            .collect();
        stocks.sort_by(|a, b| a.symbol.0.cmp(&b.symbol.0));
        WhaleFlowPage { earlier_days, stocks }
    }

    fn lines(&self, tier: usize, stocks: &[StockCode]) -> WhaleLinesPage {
        let Some((today, (first, last))) = self.today.as_ref().and_then(|today| Some((today, today.span?))) else {
            return WhaleLinesPage { start_minute: 0, end_minute: 0, cell_minutes: CELL_MINUTES, lines: Vec::new() };
        };
        let start_minute = first - first % CELL_MINUTES;
        let slots = usize::from((last - start_minute) / CELL_MINUTES) + 1;
        let lines = stocks
            .iter()
            .filter_map(|stock| {
                let mut net_won = vec![0; slots];
                for (minute, nets) in today.stocks.get(stock)? {
                    net_won[usize::from((minute - start_minute) / CELL_MINUTES)] += nets[tier];
                }
                for slot in 1..slots {
                    net_won[slot] += net_won[slot - 1];
                }
                Some(WhaleDayLine { symbol: SymbolCode(stock.as_str().to_owned()), net_won })
            })
            .collect();
        WhaleLinesPage { start_minute, end_minute: last + 1, cell_minutes: CELL_MINUTES, lines }
    }
}

fn add_to_tiers(nets: &mut TierNets, record: &WhaleLogRecord) {
    let signed = match record.side {
        WhaleLogSide::Buy => record.amount_won,
        WhaleLogSide::Sell => -record.amount_won,
    };
    for (net, min_won) in nets.iter_mut().zip(tier_min_wons()) {
        if record.amount_won >= min_won {
            *net += signed;
        }
    }
}

fn tier_min_wons() -> impl Iterator<Item = i64> {
    std::iter::once(WHALE_RECORD_MIN_WON).chain(WHALE_TIER_MIN_WON.into_iter().map(i64::from))
}

fn recorded_days(shared_dir: &Path) -> Vec<KstDate> {
    let Ok(entries) = std::fs::read_dir(whales_root_dir(shared_dir)) else { return Vec::new() };
    let mut days: Vec<KstDate> = entries.filter_map(Result::ok).filter_map(|entry| KstDate::parse_yyyymmdd(entry.file_name().to_str()?)).collect();
    days.sort_unstable();
    days
}

fn day_nets(day_dir: &Path) -> HashMap<StockCode, TierNets> {
    let mut nets: HashMap<StockCode, TierNets> = HashMap::new();
    for (_, path) in list_whale_key_files(day_dir) {
        match read_whale_log_file(&path) {
            Ok(records) => {
                for record in &records {
                    if let Ok(stock) = StockCode::parse(&record.symbol) {
                        add_to_tiers(nets.entry(stock).or_default(), record);
                    }
                }
            }
            Err(error) => tracing::warn!(path = %path.display(), %error, "지난 고래 체결 기록을 읽지 못했습니다"),
        }
    }
    nets
}

fn tier_of(q: &HashMap<String, String>) -> Result<usize, ApiFailure> {
    let asked = q.get("minWon").and_then(|raw| raw.parse::<i64>().ok());
    asked.and_then(|won| tier_min_wons().position(|min_won| min_won == won)).ok_or_else(|| ApiFailure::bad_request("고래 기준 금액이 맞지 않습니다"))
}

pub(super) fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/whales/flow", get(flow::<H>)).route("/api/whales/lines", get(lines::<H>)).layer(Extension(Arc::new(WhaleFlowBook::default())))
}

async fn flow<H: CollectedHost>(State(st): State<Arc<H>>, Extension(book): Extension<Arc<WhaleFlowBook>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Arc<WhaleFlowPage>>, H::Failure> {
    st.answer(flow_from(book, st.collector_paths().shared_dir().map(Path::to_path_buf), st.clock().now(), &q)).await.map(Json)
}

async fn lines<H: CollectedHost>(State(st): State<Arc<H>>, Extension(book): Extension<Arc<WhaleFlowBook>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<WhaleLinesPage>, H::Failure> {
    st.answer(lines_from(book, st.collector_paths().shared_dir().map(Path::to_path_buf), st.clock().now(), &q)).await.map(Json)
}

async fn flow_from(book: Arc<WhaleFlowBook>, shared_dir: Option<PathBuf>, now: KstTime, q: &HashMap<String, String>) -> Result<Arc<WhaleFlowPage>, ApiFailure> {
    let tier = tier_of(q)?;
    let Some(shared_dir) = shared_dir else { return Ok(Arc::new(WhaleFlowPage { earlier_days: Vec::new(), stocks: Vec::new() })) };
    read_off_thread(move || book.with_days(&shared_dir, now, |days| days.page(tier))).await
}

async fn lines_from(book: Arc<WhaleFlowBook>, shared_dir: Option<PathBuf>, now: KstTime, q: &HashMap<String, String>) -> Result<WhaleLinesPage, ApiFailure> {
    let tier = tier_of(q)?;
    let stocks = parse_stocks(q)?;
    let Some(shared_dir) = shared_dir else { return Ok(WhaleLinesPage { start_minute: 0, end_minute: 0, cell_minutes: CELL_MINUTES, lines: Vec::new() }) };
    read_off_thread(move || book.with_days(&shared_dir, now, |days| days.lines(tier, &stocks))).await
}

async fn read_off_thread<T: Send + 'static>(read: impl FnOnce() -> T + Send + 'static) -> Result<T, ApiFailure> {
    tokio::task::spawn_blocking(read).await.map_err(|error| ApiFailure::new(api::ApiErrorCode::Internal, format!("고래 체결 기록을 읽지 못했습니다: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;
    use crate::shared_data::{WhaleLogVenue, WhaleLogWriter, whale_log_path};

    const EOK: i64 = 100_000_000;

    fn day(d: u8) -> KstDate {
        KstDate::new(2026, 12, d).unwrap()
    }

    fn stock(code: &str) -> StockCode {
        StockCode::parse(code).unwrap()
    }

    fn append(shared_dir: &Path, day: KstDate, key: &str, trades: &[(u32, &str, i64)]) {
        let mut writer = WhaleLogWriter::open(&whale_log_path(shared_dir, &day.yyyymmdd(), key)).unwrap();
        let mut records: Vec<WhaleLogRecord> = trades
            .iter()
            .map(|&(minute, symbol, signed_won)| WhaleLogRecord {
                seq: 0,
                at_ms: kst(day, 0, 0, 0).unix() * 1_000 + i64::from(minute) * 60_000,
                sec: minute * 60,
                symbol: symbol.to_owned(),
                side: if signed_won > 0 { WhaleLogSide::Buy } else { WhaleLogSide::Sell },
                price_won: 1_000,
                qty: signed_won.unsigned_abs() / 1_000,
                amount_won: signed_won.abs(),
                venue: WhaleLogVenue::Krx,
            })
            .collect();
        writer.append_next_batch(&mut records).unwrap();
    }

    fn tier(min_won: i64) -> usize {
        tier_min_wons().position(|won| won == min_won).unwrap()
    }

    fn figures(page: &WhaleFlowPage) -> Vec<(&str, Vec<i64>, i64, i64)> {
        page.stocks.iter().map(|s| (s.symbol.0.as_str(), s.earlier_net_won.iter().map(|won| won / EOK).collect(), s.hour_net_won / EOK, s.ten_minutes_net_won / EOK)).collect()
    }

    #[test]
    fn recent_nets_count_back_from_the_last_trade_and_the_minimum_leaves_small_trades_out() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), day(30), "k1", &[(540, "005930", 5 * EOK), (900, "005930", -EOK), (955, "005930", 3 * EOK), (955, "005930", EOK / 10)]);
        append(dir.path(), day(30), "k2", &[(959, "000660", -2 * EOK)]);
        let book = WhaleFlowBook::default();
        let page = |min_won| book.with_days(dir.path(), kst(day(30), 16, 0, 0), |days| days.page(tier(min_won)));
        assert_eq!(figures(&page(EOK)), [("000660", vec![], -2, -2), ("005930", vec![], 2, 3)]);
        assert_eq!(page(10_000_000).stocks[1].ten_minutes_net_won, 3 * EOK + EOK / 10);
    }

    #[test]
    fn earlier_days_run_oldest_first_without_today_or_days_that_recorded_nothing() {
        let dir = tempfile::tempdir().unwrap();
        for d in 20..=30 {
            append(dir.path(), day(d), "k1", &[(600, "005930", i64::from(d) * EOK)]);
        }
        std::fs::remove_dir_all(whales_day_dir(dir.path(), &day(27).yyyymmdd())).unwrap();
        std::fs::create_dir_all(whales_day_dir(dir.path(), &day(27).yyyymmdd())).unwrap();
        let book = WhaleFlowBook::default();
        let page = book.with_days(dir.path(), kst(day(30), 16, 0, 0), |days| days.page(0));
        assert_eq!(page.earlier_days, [23, 24, 25, 26, 28, 29].map(|d| api::KstDate(day(d))));
        assert_eq!(figures(&page), [("005930", vec![23, 24, 25, 26, 28, 29], 30, 30)]);
        let next = book.with_days(dir.path(), kst(day(31), 7, 45, 0), |days| {
            days.refresh(dir.path(), kst(day(31), 7, 45, 0));
            days.page(0)
        });
        assert_eq!((next.earlier_days.last(), next.stocks.len()), (Some(&api::KstDate(day(30))), 0));
    }

    #[test]
    fn a_line_adds_up_by_cell_and_later_trades_join_after_the_fresh_window() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), day(30), "k1", &[(541, "005930", 3 * EOK), (552, "005930", -EOK)]);
        let book = WhaleFlowBook::default();
        let lines = |sec| book.with_days(dir.path(), kst(day(30), 9, 20, sec), |days| days.lines(0, &[stock("005930"), stock("000660")]));
        let page = lines(0);
        assert_eq!((page.start_minute, page.end_minute), (540, 553));
        assert_eq!(page.lines, [WhaleDayLine { symbol: SymbolCode("005930".to_owned()), net_won: vec![3 * EOK, 3 * EOK, 2 * EOK] }]);
        append(dir.path(), day(30), "k1", &[(556, "000660", EOK)]);
        assert_eq!(lines(1).lines.len(), 1);
        let later = lines(3);
        assert_eq!(later.lines[0].net_won, [3 * EOK, 3 * EOK, 2 * EOK, 2 * EOK]);
        assert_eq!(later.lines[1].net_won, [0, 0, 0, EOK]);
    }

    #[test]
    fn a_rewritten_log_is_read_again_from_the_start() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), day(30), "k1", &[(541, "005930", 3 * EOK), (542, "005930", 3 * EOK)]);
        let book = WhaleFlowBook::default();
        let net = |sec| book.with_days(dir.path(), kst(day(30), 9, 20, sec), |days| days.page(0).stocks[0].hour_net_won / EOK);
        assert_eq!(net(0), 6);
        std::fs::remove_file(whale_log_path(dir.path(), &day(30).yyyymmdd(), "k1")).unwrap();
        append(dir.path(), day(30), "k1", &[(541, "005930", 4 * EOK)]);
        assert_eq!(net(3), 4);
    }
}
