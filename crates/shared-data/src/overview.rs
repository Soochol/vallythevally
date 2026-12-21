use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use domain::KstDate;
use serde::{Deserialize, Serialize};

use super::board::Signature;
use super::credit_days::CreditDayRecord;
use super::flow_days::FlowDayRecord;
use super::futures_days::FuturesDayRecord;
use browser_contract::market_overview::{
    MarketInstitutionDetailEok, MarketOverviewFlowCard, MarketOverviewIndexCard, MarketOverviewPeriod, MarketOverviewSectorsCard, MarketOverviewStreaksCard, MarketOverviewTurnoverCard,
};
use browser_contract::{IndexFutures, Market};

pub const SAMPLES_FOLDER: &str = "market-samples";
const SAMPLES_EXTENSION: &str = ".jsonl";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SampleValue {
    Investors {
        individual_eok: i64,
        foreign_eok: i64,
        institution_eok: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        institution_detail: Option<MarketInstitutionDetailEok>,
    },
    Program {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        arbitrage_million_won: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        non_arbitrage_million_won: Option<i64>,
        total_million_won: i64,
    },
    Futures {
        index: IndexFutures,
        individual_million_won: i64,
        foreign_million_won: i64,
        institution_million_won: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        individual_contracts: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        foreign_contracts: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        institution_contracts: Option<i64>,
    },
    FuturesPrice {
        index: IndexFutures,
        contract_code: String,
        contract_month: String,
        price: f64,
        base_price: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        basis: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        open_interest: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        volume: Option<i64>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sample {
    pub at: i64,
    pub received_at: i64,
    pub market: Market,
    pub value: SampleValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "card", rename_all = "camelCase")]
pub enum CardValue {
    Index { value: MarketOverviewIndexCard },
    Sectors { value: MarketOverviewSectorsCard },
    Flow { value: MarketOverviewFlowCard },
    Turnover { value: MarketOverviewTurnoverCard },
    Streaks { value: MarketOverviewStreaksCard },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MadeCard {
    pub market: Market,
    pub key_name: String,
    pub made_at: i64,
    pub card: CardValue,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCards {
    pub index: Option<MarketOverviewIndexCard>,
    pub sectors: Option<MarketOverviewSectorsCard>,
    pub flow: Vec<MarketOverviewFlowCard>,
    pub turnover: Vec<MarketOverviewTurnoverCard>,
    pub streaks: Option<MarketOverviewStreaksCard>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewBody {
    pub kospi: MarketCards,
    pub kosdaq: MarketCards,
}

fn period_order(period: MarketOverviewPeriod) -> usize {
    period.days()
}

impl OverviewBody {
    pub fn market(&self, market: Market) -> &MarketCards {
        match market {
            Market::Kospi => &self.kospi,
            Market::Kosdaq => &self.kosdaq,
        }
    }

    fn market_mut(&mut self, market: Market) -> &mut MarketCards {
        match market {
            Market::Kospi => &mut self.kospi,
            Market::Kosdaq => &mut self.kosdaq,
        }
    }

    pub fn newest_cards(cards: impl IntoIterator<Item = MadeCard>) -> Vec<MadeCard> {
        let mut newest: Vec<MadeCard> = Vec::new();
        for card in cards {
            let same = newest.iter().position(|kept| kept.market == card.market && kept.card.slot() == card.card.slot());
            match same {
                Some(index) if newest[index].made_at >= card.made_at => {}
                Some(index) => newest[index] = card,
                None => newest.push(card),
            }
        }
        newest
    }

    pub fn from_cards(cards: impl IntoIterator<Item = MadeCard>) -> OverviewBody {
        let newest = OverviewBody::newest_cards(cards);
        let mut body = OverviewBody::default();
        for made in newest {
            let cards = body.market_mut(made.market);
            match made.card {
                CardValue::Index { value } => cards.index = Some(value),
                CardValue::Sectors { value } => cards.sectors = Some(value),
                CardValue::Flow { value } => cards.flow.push(value),
                CardValue::Turnover { value } => cards.turnover.push(value),
                CardValue::Streaks { value } => cards.streaks = Some(value),
            }
        }
        for market in [Market::Kospi, Market::Kosdaq] {
            let cards = body.market_mut(market);
            cards.flow.sort_by_key(|card| period_order(card.period));
            cards.turnover.sort_by_key(|card| period_order(card.period));
        }
        body
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardSlot {
    Index,
    Sectors,
    Flow(usize),
    Turnover(usize),
    Streaks,
}

impl CardValue {
    pub fn slot(&self) -> CardSlot {
        match self {
            CardValue::Index { .. } => CardSlot::Index,
            CardValue::Sectors { .. } => CardSlot::Sectors,
            CardValue::Flow { value } => CardSlot::Flow(value.period.days()),
            CardValue::Turnover { value } => CardSlot::Turnover(value.period.days()),
            CardValue::Streaks { .. } => CardSlot::Streaks,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DaySamples {
    pub day: KstDate,
    pub samples: Vec<Sample>,
}

impl DaySamples {
    pub fn samples_for(&self, market: Market) -> Vec<Sample> {
        filter_market_samples(&self.samples, market)
    }
}

pub fn filter_market_samples(samples: &[Sample], market: Market) -> Vec<Sample> {
    let mut filtered: Vec<_> = samples.iter().filter(|sample| sample.market == market).cloned().collect();
    filtered.sort_by_key(|sample| sample.at);
    filtered
}

pub fn sample_day_of_file(name: &str) -> Option<KstDate> {
    name.strip_suffix(SAMPLES_EXTENSION).filter(|stem| stem.len() == 8).and_then(KstDate::parse_yyyymmdd)
}

struct SampleSlots {
    newest: Arc<DaySamples>,
    previous: Option<Arc<DaySamples>>,
}

pub struct SampleBoard {
    slots: RwLock<Option<SampleSlots>>,
    seen: Mutex<HashMap<PathBuf, (Signature, Arc<DaySamples>)>>,
    errors: AtomicU64,
}

impl Default for SampleBoard {
    fn default() -> Self {
        SampleBoard::new()
    }
}

impl SampleBoard {
    pub fn new() -> Self {
        SampleBoard { slots: RwLock::new(None), seen: Mutex::new(HashMap::new()), errors: AtomicU64::new(0) }
    }

    pub fn current(&self) -> Option<Arc<DaySamples>> {
        self.slots.read().unwrap_or_else(|e| e.into_inner()).as_ref().map(|slots| slots.newest.clone())
    }

    pub fn latest_before(&self, day: KstDate) -> Option<Arc<DaySamples>> {
        let slots = self.slots.read().unwrap_or_else(|e| e.into_inner());
        let slots = slots.as_ref()?;
        [Some(&slots.newest), slots.previous.as_ref()]
            .into_iter()
            .flatten()
            .find(|loaded| loaded.day < day && !loaded.samples.is_empty())
            .cloned()
    }

    pub fn errors(&self) -> u64 {
        self.errors.load(Ordering::Relaxed)
    }

    pub fn poll(&self, dir: &Path) {
        let files = sample_files(&dir.join(SAMPLES_FOLDER));
        if files.is_empty() {
            return;
        }
        let listed: HashSet<PathBuf> = files.iter().map(|(_, path)| path.clone()).collect();
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).retain(|path, _| listed.contains(path));

        let mut newest: Option<Arc<DaySamples>> = None;
        let mut previous: Option<Arc<DaySamples>> = None;
        for (day, path) in files {
            let Some(loaded) = self.load_file(day, &path) else { continue };
            if newest.is_none() {
                newest = Some(loaded);
            } else if !loaded.samples.is_empty() {
                previous = Some(loaded);
                break;
            }
        }
        if let Some(newest) = newest {
            *self.slots.write().unwrap_or_else(|e| e.into_inner()) = Some(SampleSlots { newest, previous });
        }
    }

    fn load_file(&self, day: KstDate, path: &Path) -> Option<Arc<DaySamples>> {
        let meta = match std::fs::metadata(path) {
            Ok(meta) => meta,
            Err(_) => return self.seen.lock().unwrap_or_else(|e| e.into_inner()).get(path).map(|(_, cached)| cached.clone()),
        };
        let signature = Signature::of(path.to_path_buf(), &meta);
        {
            let seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((saved_sig, cached)) = seen.get(path)
                && saved_sig == &signature
            {
                return Some(cached.clone());
            }
        }
        match std::fs::read_to_string(path) {
            Ok(text) => {
                let loaded = Arc::new(DaySamples { day, samples: self.parse(path, &text) });
                self.seen.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf(), (signature, loaded.clone()));
                Some(loaded)
            }
            Err(e) => {
                self.errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %path.display(), error = %e, "장중 표본 파일을 읽지 못해 이전 표본을 둡니다");
                self.seen.lock().unwrap_or_else(|e| e.into_inner()).get(path).map(|(_, cached)| cached.clone())
            }
        }
    }

    fn parse(&self, path: &Path, text: &str) -> Vec<Sample> {
        let finished = if text.ends_with('\n') { text.len() } else { text.rfind('\n').map_or(0, |end| end + 1) };
        let mut samples = Vec::new();
        for line in text[..finished].lines().filter(|line| !line.trim().is_empty()) {
            match serde_json::from_str::<Sample>(line) {
                Ok(sample) => samples.push(sample),
                Err(e) => {
                    self.errors.fetch_add(1, Ordering::Relaxed);
                    tracing::warn!(path = %path.display(), error = %e, "읽을 수 없는 장중 표본 줄을 건너뜁니다");
                }
            }
        }
        samples
    }
}

fn sample_files(folder: &Path) -> Vec<(KstDate, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut files: Vec<(KstDate, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            Some((sample_day_of_file(&name)?, entry.path()))
        })
        .collect();
    files.sort_by(|(left, _), (right, _)| right.cmp(left));
    files
}

pub trait Ledger: Sized + Send + Sync + 'static {
    const NAME: &'static str;

    fn path(root: &Path) -> PathBuf;
    fn parse(text: &str) -> (Vec<Self>, u64);
}

pub type FuturesDaysBoard = LedgerBoard<FuturesDayRecord>;
pub type FlowDaysBoard = LedgerBoard<FlowDayRecord>;
pub type CreditDaysBoard = LedgerBoard<CreditDayRecord>;

pub struct LedgerBoard<R> {
    current: RwLock<Option<Arc<Vec<R>>>>,
    seen: Mutex<Option<Signature>>,
    errors: AtomicU64,
}

impl<R: Ledger> Default for LedgerBoard<R> {
    fn default() -> Self {
        LedgerBoard::new()
    }
}

impl<R: Ledger> LedgerBoard<R> {
    pub fn new() -> Self {
        LedgerBoard { current: RwLock::new(None), seen: Mutex::new(None), errors: AtomicU64::new(0) }
    }

    pub fn current(&self) -> Option<Arc<Vec<R>>> {
        self.current.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn errors(&self) -> u64 {
        self.errors.load(Ordering::Relaxed)
    }

    pub fn poll(&self, dir: &Path) {
        let path = R::path(dir);
        let meta = match std::fs::metadata(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(e) => {
                self.errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(ledger = R::NAME, path = %path.display(), error = %e, "일별 원장을 확인하지 못해 이전 값을 둡니다");
                return;
            }
        };
        let signature = Signature::of(path.clone(), &meta);
        {
            let seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
            if seen.as_ref() == Some(&signature) {
                return;
            }
        }
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                let (records, parse_errors) = R::parse(&text);
                if parse_errors > 0 {
                    self.errors.fetch_add(parse_errors, Ordering::Relaxed);
                }
                *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(signature);
                *self.current.write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(records));
            }
            Err(e) => {
                self.errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(ledger = R::NAME, path = %path.display(), error = %e, "일별 원장을 읽지 못해 이전 값을 둡니다");
            }
        }
    }

    pub fn clear(&self) {
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn investor_sample(at: i64, foreign_eok: i64) -> Sample {
        Sample {
            at,
            received_at: at + 1,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0, institution_detail: None },
        }
    }

    fn write_day_file(root: &Path, yyyymmdd: &str, samples: &[Sample]) {
        let folder = root.join(SAMPLES_FOLDER);
        std::fs::create_dir_all(&folder).unwrap();
        let body: String = samples.iter().map(|s| format!("{}\n", serde_json::to_string(s).unwrap())).collect();
        std::fs::write(folder.join(format!("{yyyymmdd}.jsonl")), body).unwrap();
    }

    #[test]
    fn sample_board_latest_before_tracks_previous_day_skips_empty_and_ignores_future() {
        let fri = KstDate::new(2026, 11, 6).unwrap();
        let sat = KstDate::new(2026, 11, 7).unwrap();
        let mon = KstDate::new(2026, 11, 9).unwrap();
        let tue = KstDate::new(2026, 11, 10).unwrap();

        let two_days = tempfile::tempdir().unwrap();
        write_day_file(two_days.path(), "20261106", &[investor_sample(100, 400)]);
        write_day_file(two_days.path(), "20261109", &[investor_sample(200, 700)]);
        let board = SampleBoard::new();
        board.poll(two_days.path());
        assert_eq!(board.current().unwrap().day, mon);
        let prev = board.latest_before(mon).unwrap();
        assert_eq!(prev.day, fri);
        assert_eq!(prev.samples.len(), 1);
        assert_eq!(board.latest_before(fri), None);

        let empty_newer = tempfile::tempdir().unwrap();
        write_day_file(empty_newer.path(), "20261106", &[investor_sample(100, 400)]);
        write_day_file(empty_newer.path(), "20261107", &[]);
        write_day_file(empty_newer.path(), "20261109", &[]);
        let board_empty = SampleBoard::new();
        board_empty.poll(empty_newer.path());
        assert_eq!(board_empty.current().unwrap().day, mon);
        assert!(board_empty.current().unwrap().samples.is_empty());
        assert_eq!(board_empty.latest_before(mon).unwrap().day, fri);
        assert_eq!(board_empty.latest_before(sat).unwrap().day, fri);

        let future_only = tempfile::tempdir().unwrap();
        write_day_file(future_only.path(), "20261110", &[investor_sample(300, 900)]);
        let board_future = SampleBoard::new();
        board_future.poll(future_only.path());
        assert_eq!(board_future.current().unwrap().day, tue);
        assert_eq!(board_future.latest_before(mon), None);
        assert_eq!(board_future.latest_before(tue), None);
    }
}
