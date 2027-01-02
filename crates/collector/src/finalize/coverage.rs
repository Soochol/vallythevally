use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::calendar::Day;
use crate::kst::KstTime;
use crate::plan::PlanFile;
use crate::protocol::{REGISTER_BATCH_SIZE, STOCK_ITEM_SUFFIX};
use crate::raw_read::{RawContent, RawItem, read_day_by_key};
use crate::shared::quotes::lag::late_behind_secs;
use crate::shared::quotes::read::{mentions_quote_type, read_books};
use crate::supervise::{journal_path, read_lossy};

const STOCKS_BATCH_SUFFIX: &str = "-stocks";
const HANDOFF_BATCH_PREFIX: &str = "handoff-";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Gap {
    pub from_ms: i64,
    pub to_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Handoff {
    pub at: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StockCoverage {
    pub code: String,
    pub planned: bool,
    pub key: Option<String>,
    pub excluded: bool,
    pub suspended: bool,
    pub registered: bool,
    pub received: bool,
    pub messages: u64,
    pub gaps: Vec<Gap>,
    pub handoff: Option<Handoff>,
}

impl StockCoverage {
    fn unplanned(code: &str) -> StockCoverage {
        StockCoverage {
            code: code.to_owned(),
            planned: false,
            key: None,
            excluded: false,
            suspended: false,
            registered: false,
            received: false,
            messages: 0,
            gaps: Vec::new(),
            handoff: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JournalFact {
    Handoff { at: String, at_ms: i64, from: String, to: String, stocks: Vec<String> },
    RegisterFailed { id: String, part: u32 },
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct KeyTimeline {
    pub last_ms: i64,
    pub confirmations: Vec<i64>,
    pub gaps: Vec<Gap>,
    pub open_since: Option<i64>,
}

pub type KeyTimelines = BTreeMap<Option<String>, KeyTimeline>;

pub struct CoverageInput<'a> {
    pub plan: Option<&'a PlanFile>,
    pub journal: &'a [JournalFact],
    pub timelines: &'a KeyTimelines,
    pub symbol_messages: &'a BTreeMap<String, u64>,
}

pub fn read_journal(data_dir: &Path, date: u32) -> io::Result<Vec<JournalFact>> {
    let text = match read_lossy(&journal_path(data_dir, date)) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    Ok(text.lines().filter_map(journal_fact).collect())
}

fn journal_fact(line: &str) -> Option<JournalFact> {
    let value: Value = serde_json::from_str(line).ok()?;
    let text = |name: &str| value.get(name).and_then(Value::as_str).map(str::to_owned);
    match value.get("event")?.as_str()? {
        "handoff" => {
            let at = text("at")?;
            let stocks = value.get("stocks")?.as_array()?.iter().filter_map(|stock| stock.as_str().map(str::to_owned)).collect();
            Some(JournalFact::Handoff { at_ms: stamp_unix_ms(&at)?, at, from: text("from")?, to: text("to")?, stocks })
        }
        "register_failed" => Some(JournalFact::RegisterFailed { id: text("id")?, part: u32::try_from(value.get("part")?.as_u64()?).ok()? }),
        _ => None,
    }
}

fn stamp_unix_ms(stamp: &str) -> Option<i64> {
    let number = |range: std::ops::Range<usize>| stamp.get(range)?.parse::<u32>().ok();
    let day = Day::from_ymd(u16::try_from(number(0..4)?).ok()?, u8::try_from(number(5..7)?).ok()?, u8::try_from(number(8..10)?).ok()?)?;
    Some(day.unix_ms_at_kst(number(11..13)?, number(14..16)?) + i64::from(number(17..19)?) * 1000)
}

pub fn read_timelines(data_dir: &Path, date: u32) -> io::Result<KeyTimelines> {
    let mut timelines = KeyTimelines::new();
    for (key, reader) in read_day_by_key(data_dir, date)? {
        timelines.insert(key, timeline_of(reader));
    }
    let day_last_ms = timelines.values().map(|timeline| timeline.last_ms).max().unwrap_or_default();
    for timeline in timelines.values_mut() {
        if let Some(start) = timeline.open_since.take() {
            timeline.gaps.push(Gap { from_ms: start, to_ms: day_last_ms });
        }
    }
    Ok(timelines)
}

fn timeline_of(items: impl Iterator<Item = RawItem>) -> KeyTimeline {
    let mut timeline = KeyTimeline::default();
    let mut down_since: Option<i64> = None;
    let mut saw_real = false;
    let mut seen_any = false;
    let mut last_book: Option<(i64, String)> = None;
    for item in items {
        let RawItem::Record(record) = item else { continue };
        match record.content {
            RawContent::Down { .. } => {
                let lost_from_ms = last_book.take().and_then(|(recv_ms, text)| late_book_ms(recv_ms, &text));
                down_since.get_or_insert(lost_from_ms.unwrap_or(record.recv_ms));
            }
            RawContent::Live => {
                timeline.confirmations.push(record.recv_ms);
                let lost_from_ms = last_book.take().and_then(|(recv_ms, text)| late_book_ms(recv_ms, &text));
                match down_since.take() {
                    Some(start) => timeline.gaps.push(Gap { from_ms: start, to_ms: record.recv_ms }),
                    None if saw_real => timeline.gaps.push(Gap { from_ms: lost_from_ms.unwrap_or(timeline.last_ms), to_ms: record.recv_ms }),
                    None => {}
                }
            }
            RawContent::Frame(text) => match frame_head(&text) {
                FrameHead::Real => {
                    saw_real = true;
                    if mentions_quote_type(&text) {
                        last_book = Some((record.recv_ms, text));
                    }
                }
                FrameHead::AcceptedRegistration => timeline.confirmations.push(record.recv_ms),
                FrameHead::Other => {}
            },
            RawContent::Text(_) => {}
        }
        timeline.last_ms = if seen_any { timeline.last_ms.max(record.recv_ms) } else { record.recv_ms };
        seen_any = true;
    }
    timeline.open_since = down_since;
    timeline
}

fn late_book_ms(recv_ms: i64, text: &str) -> Option<i64> {
    let received_sec = KstTime::from_unix_ms(recv_ms).ms_of_day / 1000;
    let mut book_sec = None;
    read_books(text, |_, row| book_sec = Some(row.sec)).ok()?;
    let behind_secs = late_behind_secs(received_sec, book_sec?)?;
    Some((recv_ms.div_euclid(1000) - i64::from(behind_secs)) * 1000)
}

enum FrameHead {
    Real,
    AcceptedRegistration,
    Other,
}

fn frame_head(text: &str) -> FrameHead {
    #[derive(serde::Deserialize)]
    struct Head {
        trnm: Option<String>,
        return_code: Option<Value>,
    }
    let Ok(head) = serde_json::from_str::<Head>(text) else { return FrameHead::Other };
    let accepted = match &head.return_code {
        Some(Value::Number(code)) => code.as_i64() == Some(0),
        Some(Value::String(code)) => code == "0",
        _ => false,
    };
    match head.trnm.as_deref() {
        Some("REAL") => FrameHead::Real,
        Some("REG") if accepted => FrameHead::AcceptedRegistration,
        _ => FrameHead::Other,
    }
}

pub fn build_coverage(input: &CoverageInput<'_>) -> Vec<StockCoverage> {
    let mut stocks: BTreeMap<String, StockCoverage> = BTreeMap::new();
    if let Some(plan) = input.plan {
        for share in &plan.keys {
            for code in &share.stocks {
                let stock = stocks.entry(code.clone()).or_insert_with(|| StockCoverage::unplanned(code));
                stock.planned = true;
                stock.registered = true;
                stock.key = Some(share.name.as_str().to_owned());
            }
        }
        for code in &plan.excluded {
            let stock = stocks.entry(code.clone()).or_insert_with(|| StockCoverage::unplanned(code));
            stock.planned = true;
            stock.excluded = true;
        }
        for code in &plan.unregistered {
            let stock = stocks.entry(code.clone()).or_insert_with(|| StockCoverage::unplanned(code));
            stock.planned = true;
            stock.suspended = true;
        }
    }
    for code in failed_registrations(input) {
        if let Some(stock) = stocks.get_mut(&code) {
            stock.registered = false;
        }
    }
    let mut handoffs: BTreeMap<String, (String, String, i64)> = BTreeMap::new();
    for fact in input.journal {
        if let JournalFact::Handoff { at, at_ms, from, to, stocks: moved } = fact {
            for code in moved {
                stocks.entry(code.clone()).or_insert_with(|| StockCoverage::unplanned(code)).handoff =
                    Some(Handoff { at: at.clone(), from: from.clone(), to: to.clone() });
                handoffs.insert(code.clone(), (from.clone(), to.clone(), *at_ms));
            }
        }
    }
    for (symbol, messages) in input.symbol_messages {
        let Some(code) = symbol.strip_suffix(STOCK_ITEM_SUFFIX) else { continue };
        let stock = stocks.entry(code.to_owned()).or_insert_with(|| StockCoverage::unplanned(code));
        stock.messages = *messages;
        stock.received = *messages > 0;
    }
    for (code, stock) in &mut stocks {
        stock.gaps = gaps_of(stock, handoffs.get(code), input.timelines);
    }
    stocks.into_values().collect()
}

fn failed_registrations(input: &CoverageInput<'_>) -> Vec<String> {
    let mut failed = Vec::new();
    for fact in input.journal {
        let JournalFact::RegisterFailed { id, part } = fact else { continue };
        let Some(owner) = id.strip_suffix(STOCKS_BATCH_SUFFIX) else { continue };
        let registered: Vec<&String> = match owner.strip_prefix(HANDOFF_BATCH_PREFIX) {
            Some(from) => input
                .journal
                .iter()
                .filter_map(|fact| match fact {
                    JournalFact::Handoff { from: handed_from, stocks, .. } if handed_from == from => Some(stocks),
                    _ => None,
                })
                .flatten()
                .collect(),
            None => input
                .plan
                .iter()
                .flat_map(|plan| &plan.keys)
                .filter(|share| share.name.as_str() == owner)
                .flat_map(|share| &share.stocks)
                .collect(),
        };
        let start = *part as usize * REGISTER_BATCH_SIZE;
        failed.extend(registered.into_iter().skip(start).take(REGISTER_BATCH_SIZE).cloned());
    }
    failed
}

fn gaps_of(stock: &StockCoverage, handoff: Option<&(String, String, i64)>, timelines: &KeyTimelines) -> Vec<Gap> {
    if let Some((from, to, at_ms)) = handoff {
        let at_ms = *at_ms;
        let from_timeline = timelines.get(&Some(from.clone()));
        let to_timeline = timelines.get(&Some(to.clone()));
        let from_last = from_timeline.map_or(at_ms, |timeline| timeline.last_ms);
        let resumed = to_timeline.and_then(|timeline| timeline.confirmations.iter().copied().find(|confirmed| *confirmed >= at_ms));
        let cut = resumed.unwrap_or(i64::MAX);
        let mut gaps: Vec<Gap> = from_timeline
            .into_iter()
            .flat_map(|timeline| &timeline.gaps)
            .filter(|gap| gap.from_ms < cut)
            .map(|gap| Gap { from_ms: gap.from_ms, to_ms: gap.to_ms.min(cut) })
            .collect();
        match (resumed, to_timeline) {
            (Some(resumed), Some(to_timeline)) => {
                if resumed > from_last {
                    gaps.push(Gap { from_ms: from_last, to_ms: resumed });
                }
                gaps.extend(to_timeline.gaps.iter().filter(|gap| gap.to_ms > resumed || gap.from_ms >= resumed).map(|gap| Gap { from_ms: gap.from_ms.max(resumed), to_ms: gap.to_ms }));
            }
            _ => {
                if let Some(day_last_ms) = timelines.values().map(|timeline| timeline.last_ms).max()
                    && from_last < day_last_ms
                {
                    gaps.push(Gap { from_ms: from_last, to_ms: day_last_ms });
                }
            }
        }
        return coalesce(gaps);
    }
    let key = match (&stock.key, stock.planned) {
        (Some(key), _) => Some(key.clone()),
        (None, false) => None,
        (None, true) => return Vec::new(),
    };
    timelines.get(&key).map(|timeline| coalesce(timeline.gaps.clone())).unwrap_or_default()
}

fn coalesce(mut gaps: Vec<Gap>) -> Vec<Gap> {
    gaps.sort_by_key(|gap| (gap.from_ms, gap.to_ms));
    let mut merged: Vec<Gap> = Vec::new();
    for gap in gaps {
        match merged.last_mut() {
            Some(last) if gap.from_ms <= last.to_ms => last.to_ms = last.to_ms.max(gap.to_ms),
            _ => merged.push(gap),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raw_read::RawRecord;

    fn outage_after_a_book_stamped(hhmmss: &str, announced: bool) -> Vec<Gap> {
        let nine_ms = 1_795_359_600_000 + 9 * 3_600_000;
        let record = |after_ms: i64, content: RawContent| RawItem::Record(RawRecord { recv_ms: nine_ms + after_ms, content });
        let book = format!(r#"{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"{hhmmss}","41":"+10100","61":"12"}}}}]}}"#);
        let mut items = vec![record(0, RawContent::Live), record(100_000, RawContent::Frame(book))];
        if announced {
            items.push(record(130_200, RawContent::Down { reason: "끊김".to_owned() }));
        }
        items.push(record(132_400, RawContent::Live));
        let gaps = timeline_of(items.into_iter()).gaps;
        gaps.into_iter().map(|gap| Gap { from_ms: gap.from_ms - nine_ms, to_ms: gap.to_ms - nine_ms }).collect()
    }

    #[test]
    fn an_outage_while_books_were_late_starts_at_the_time_of_the_last_book() {
        assert_eq!(outage_after_a_book_stamped("090109", true), [Gap { from_ms: 69_000, to_ms: 132_400 }]);
        assert_eq!(outage_after_a_book_stamped("090109", false), [Gap { from_ms: 69_000, to_ms: 132_400 }]);
    }

    #[test]
    fn an_outage_while_books_were_on_time_starts_when_the_link_went_down() {
        assert_eq!(outage_after_a_book_stamped("090139", true), [Gap { from_ms: 130_200, to_ms: 132_400 }]);
    }

    #[test]
    fn an_outage_of_the_receiving_key_that_reaches_back_before_the_handoff_is_kept_from_the_resumption() {
        let timeline = |last_ms: i64, confirmations: Vec<i64>, gaps: Vec<Gap>| KeyTimeline { last_ms, confirmations, gaps, open_since: None };
        let mut timelines = KeyTimelines::new();
        timelines.insert(Some("collect-02".to_owned()), timeline(5_000, vec![1_000], Vec::new()));
        timelines.insert(Some("spare-01".to_owned()), timeline(50_000, vec![1_000, 10_000], vec![Gap { from_ms: 9_000, to_ms: 19_000 }]));
        let journal = vec![JournalFact::Handoff {
            at: "2026-11-17T09:00:06+09:00".to_owned(),
            at_ms: 6_000,
            from: "collect-02".to_owned(),
            to: "spare-01".to_owned(),
            stocks: vec!["000050".to_owned()],
        }];
        let stocks = build_coverage(&CoverageInput { plan: None, journal: &journal, timelines: &timelines, symbol_messages: &BTreeMap::new() });
        assert_eq!(stocks[0].gaps, [Gap { from_ms: 5_000, to_ms: 19_000 }]);
    }

    #[test]
    fn unconfirmed_handoff_keeps_source_gaps_and_records_gap_to_day_end() {
        let mut timelines = KeyTimelines::new();
        timelines.insert(
            Some("collect-01".to_owned()),
            KeyTimeline { last_ms: 50_000, confirmations: vec![1_000], gaps: Vec::new(), open_since: None },
        );
        timelines.insert(
            Some("collect-02".to_owned()),
            KeyTimeline {
                last_ms: 5_000,
                confirmations: vec![1_000],
                gaps: vec![Gap { from_ms: 2_000, to_ms: 3_500 }],
                open_since: None,
            },
        );
        timelines.insert(
            Some("spare-01".to_owned()),
            KeyTimeline { last_ms: 3_000, confirmations: vec![1_000], gaps: Vec::new(), open_since: None },
        );
        let journal = vec![JournalFact::Handoff {
            at: "2026-11-17T09:00:06+09:00".to_owned(),
            at_ms: 6_000,
            from: "collect-02".to_owned(),
            to: "spare-01".to_owned(),
            stocks: vec!["000050".to_owned()],
        }];
        let symbol_messages = BTreeMap::new();
        let stocks = build_coverage(&CoverageInput { plan: None, journal: &journal, timelines: &timelines, symbol_messages: &symbol_messages });
        assert_eq!(stocks.len(), 1);
        assert_eq!(stocks[0].gaps, vec![Gap { from_ms: 2_000, to_ms: 3_500 }, Gap { from_ms: 5_000, to_ms: 50_000 }]);
    }

    #[test]
    fn unconfirmed_handoff_without_target_timeline_merges_tail_gap_with_source_gap() {
        let mut timelines = KeyTimelines::new();
        timelines.insert(
            Some("collect-01".to_owned()),
            KeyTimeline { last_ms: 50_000, confirmations: vec![1_000], gaps: Vec::new(), open_since: None },
        );
        timelines.insert(
            Some("collect-02".to_owned()),
            KeyTimeline {
                last_ms: 5_000,
                confirmations: vec![1_000],
                gaps: vec![Gap { from_ms: 4_000, to_ms: 5_000 }],
                open_since: None,
            },
        );
        let journal = vec![JournalFact::Handoff {
            at: "2026-11-17T09:00:06+09:00".to_owned(),
            at_ms: 6_000,
            from: "collect-02".to_owned(),
            to: "spare-01".to_owned(),
            stocks: vec!["000050".to_owned()],
        }];
        let symbol_messages = BTreeMap::new();
        let stocks = build_coverage(&CoverageInput { plan: None, journal: &journal, timelines: &timelines, symbol_messages: &symbol_messages });
        assert_eq!(stocks.len(), 1);
        assert_eq!(stocks[0].gaps, vec![Gap { from_ms: 4_000, to_ms: 50_000 }]);
    }
}
