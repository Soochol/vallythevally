use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use domain::KstTime;
use serde::{Deserialize, Serialize};

use super::format::{Broker, DataKind, Header};
use super::parts::{Part, PartFolder, read_part};
use browser_contract::{self as api, BalanceSort, ExpectedSort, Excludes, Market, NetDirection, Percent, Ranking, RankingFigures, RankingInvestor, RankingMarket, SymbolCode, TradeUnit, TradingSession, Venue, ViewSpan, Won};

pub const DEFAULT_PAGES: u8 = 5;
pub const DEFAULT_PERIOD_SECS: u64 = 10;

pub fn condition_key(ranking: &Ranking) -> String {
    let mut body = serde_json::to_value(ranking).expect("순위 요청은 언제나 직렬화된다");
    if let serde_json::Value::Object(fields) = &mut body {
        fields.remove("excludes");
    }
    body.to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedRankingRow {
    pub code: SymbolCode,
    pub name: String,
    pub price: Option<Won>,
    pub change_rate: Option<Percent>,
    pub figures: RankingFigures,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceivedRanking {
    pub rows: Vec<SharedRankingRow>,
    pub pages: u8,
    pub end: bool,
    pub limited: bool,
    pub received_at: i64,
    pub broker: Broker,
    #[serde(default)]
    pub page_rows: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ConditionState {
    Ready,
    Failed { at: i64, message: String },
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionEntry {
    pub key: String,
    pub state: ConditionState,
    pub last: Option<ReceivedRanking>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingsPartBody {
    pub period_secs: u64,
    pub pages: u8,
    pub conditions: Vec<ConditionEntry>,
}

pub fn part_path(dir: &Path, observation_date: &str, key_name: &str) -> PathBuf {
    dir.join(DataKind::Rankings.folder()).join(observation_date).join(format!("{key_name}.json"))
}

pub fn default_rankings() -> Vec<Ranking> {
    let excludes = Excludes { etf_etn: false, preferred: false };
    let venue = Venue::Combined;
    let all_markets = [RankingMarket::All, RankingMarket::Kospi, RankingMarket::Kosdaq];
    let listed_markets = [Market::Kospi, Market::Kosdaq];
    let mut rankings = Vec::new();
    for market in all_markets {
        rankings.extend([
            Ranking::TradeAmount { market, venue, excludes, exclude_managed: false },
            Ranking::TradeVolume { market, venue, session: TradingSession::All, excludes, exclude_managed: false },
            Ranking::Turnover { market, venue, excludes, exclude_managed: false },
            Ranking::VolumeSurge { market, venue, baseline: api::SurgeBaseline::PreviousDay, sort: api::SurgeSort::SurgeRate, excludes, exclude_managed: false },
            Ranking::Gainers { market, venue, include_limit: true, min_trade_amount: api::MinTradeAmount::Any, excludes, exclude_managed: false },
            Ranking::Losers { market, venue, include_limit: true, min_trade_amount: api::MinTradeAmount::Any, excludes, exclude_managed: false },
            Ranking::Expected { market, venue, sort: ExpectedSort::Gainers, excludes, exclude_managed: false },
            Ranking::InvestorNetBuy { market, investor: RankingInvestor::Foreign, direction: NetDirection::NetBuy, unit: TradeUnit::Amount, excludes },
            Ranking::ForeignStreak { market, venue, direction: NetDirection::NetBuy, excludes },
            Ranking::CreditRatio { market, venue, excludes, exclude_managed: false },
        ]);
    }
    for market in listed_markets {
        rankings.push(Ranking::Program { market, venue, direction: NetDirection::NetBuy, excludes });
        rankings.push(Ranking::BidAskBalance { market, venue, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false });
    }
    rankings.push(Ranking::MostViewed { span: ViewSpan::Minute1, excludes });
    rankings
}

#[derive(Debug, Clone, PartialEq)]
pub struct MergedCondition {
    pub state: ConditionState,
    pub last: Option<ReceivedRanking>,
    pub part_key: String,
    pub part_as_of: i64,
    pub period_secs: u64,
    pub pages: u8,
}

impl MergedCondition {
    pub fn is_stale(&self, now: KstTime) -> bool {
        now.unix() - self.part_as_of > i64::try_from(self.period_secs.saturating_mul(2)).unwrap_or(i64::MAX)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MergedRankings {
    pub observation_date: String,
    pub parts: Vec<Header>,
    by_condition: HashMap<String, MergedCondition>,
}

impl MergedRankings {
    pub fn find(&self, ranking: &Ranking, pages: u8) -> Option<&MergedCondition> {
        self.by_condition.get(&condition_key(ranking)).filter(|found| found.pages >= pages)
    }

    pub fn len(&self) -> usize {
        self.by_condition.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_condition.is_empty()
    }
}

impl ReceivedRanking {
    pub fn covers(&self, pages: u8) -> bool {
        self.end || self.pages >= pages
    }

    pub fn first_pages(&self, wanted: u8) -> Option<FirstPages<'_>> {
        let pages = self.pages.min(wanted);
        if pages == self.pages {
            return Some(FirstPages { rows: &self.rows, pages, end: self.end });
        }
        let counts = self.page_rows.get(..usize::from(pages))?;
        let rows = self.rows.get(..counts.iter().map(|count| *count as usize).sum())?;
        Some(FirstPages { rows, pages, end: false })
    }
}

pub struct FirstPages<'a> {
    pub rows: &'a [SharedRankingRow],
    pub pages: u8,
    pub end: bool,
}

pub fn to_api_broker(broker: Broker) -> api::Broker {
    match broker {
        Broker::Kiwoom => api::Broker::Kiwoom,
        Broker::Kis => api::Broker::Kis,
    }
}

fn merge(observation_date: String, parts: &[Arc<Part<RankingsPartBody>>]) -> MergedRankings {
    let mut candidates: HashMap<String, Vec<MergedCondition>> = HashMap::new();
    for part in parts {
        for entry in &part.body.conditions {
            candidates.entry(entry.key.clone()).or_default().push(MergedCondition {
                state: entry.state.clone(),
                last: entry.last.clone(),
                part_key: part.key_name.clone(),
                part_as_of: part.header.as_of,
                period_secs: part.body.period_secs,
                pages: part.body.pages,
            });
        }
    }
    let by_condition = candidates
        .into_iter()
        .filter_map(|(key, held)| {
            let mut newest = held.iter().reduce(|best, next| if next.part_as_of > best.part_as_of { next } else { best })?.clone();
            let pages = newest.pages;
            newest.last = held.iter().filter_map(|condition| condition.last.as_ref()).filter(|last| last.covers(pages)).max_by_key(|last| last.received_at).cloned();
            Some((key, newest))
        })
        .collect();
    MergedRankings { observation_date, parts: parts.iter().map(|part| part.header.clone()).collect(), by_condition }
}

pub struct RankingsBoard {
    current: RwLock<Option<Arc<MergedRankings>>>,
    folder: PartFolder<RankingsPartBody>,
}

impl Default for RankingsBoard {
    fn default() -> Self {
        RankingsBoard::new()
    }
}

impl RankingsBoard {
    pub fn new() -> Self {
        RankingsBoard { current: RwLock::new(None), folder: PartFolder::new(DataKind::Rankings, "순위 조각을 읽지 못해 이전 조각을 둡니다") }
    }

    pub fn current(&self) -> Option<Arc<MergedRankings>> {
        self.current.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn errors(&self) -> u64 {
        self.folder.errors()
    }

    pub fn age_secs(&self, now: KstTime) -> Option<i64> {
        let merged = self.current()?;
        merged.parts.iter().map(|header| now.unix() - header.as_of).min()
    }

    pub fn poll(&self, dir: &Path) {
        let Some(changed) = self.folder.poll(dir) else { return };
        let merged = (!changed.parts.is_empty()).then(|| Arc::new(merge(changed.observation_date, &changed.parts)));
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = merged;
    }
}

pub fn read_own_part(dir: &Path, observation_date: &str, key_name: &str) -> Option<RankingsPartBody> {
    read_part(&part_path(dir, observation_date, key_name), DataKind::Rankings, key_name).ok().map(|part| part.body)
}

pub fn broker_of_part(header: &Header) -> Option<Broker> {
    header.sources.first().map(|source| source.broker)
}
