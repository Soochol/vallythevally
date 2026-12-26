use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use domain::KstDate;
use server::financials::client::Client;
use server::financials::model::{Failure, Interrupt};
use shared_data::{DataKind, SNAPSHOT_EXTENSION, SnapshotBody, SymbolsBody, newest_file, read_snapshot};

use super::filings::{Filing, filings, readable};
use super::html::{between, text_of};
use super::zone::{Zone, at};

const LOOKBACK_DAYS: i64 = 45;
const MAX_PAGES: u64 = 300;
const EXCHANGE_DETAIL_TYPES: [&str; 2] = ["I001", "I003"];
const LISTED_CLASSES: [&str; 2] = ["Y", "K"];
const PREVIEW_REPORTS: [&str; 2] = ["결산실적공시예고", "결산실적공시예고(안내공시)"];
const BRIEFING_REPORTS: [&str; 2] = ["기업설명회(IR)개최", "기업설명회(IR)개최(안내공시)"];
const SUPERSEDED_REMARK: char = '정';
const SOURCE: &str = "DART";
const LARGE_MARKET_CAP_MILLION_WON: u64 = 10_000_000;

const PREVIEW_ANCHOR: &str = "결산대상기간 시작일";
const KOSPI_BRIEFING_ANCHOR: &str = "1. 일시 및 장소 일시 ";
const KOSDAQ_BRIEFING_ANCHOR: &str = "1. 일시 행사일";

const EARNINGS_WORD: &str = "실적";
const PERIOD_WORDS: [&str; 9] = ["분기", "반기", "연간", "결산", "1Q", "2Q", "3Q", "4Q", "실적발표"];
const HOST_WORDS: [&str; 4] = ["증권", "한국거래소", "IR협의회", "코스닥협회"];
const OWN_HOST_PREFIXES: [&str; 3] = ["자사", "당사", "자체"];
const PRIVATE_MEETING_WORDS: [&str; 11] = ["NDR", "NON-DEAL", "NONDEAL", "ROADSHOW", "1:1", "1ON1", "1대1", "ONE-ON-ONE", "ONEONONE", "방문IR", "CORPORATEDAY"];
const GROUP_MEETING_WORDS: [&str; 3] = ["미팅", "면담", "소그룹"];
const RESULTS_PURPOSE_WORD: &str = "실적발표";
const CONFERENCE_CALL_WORDS: [&str; 2] = ["컨퍼런스콜", "CONFERENCECALL"];
const CORRECTED_FILING_DATE_LABEL: &str = "정정관련 공시서류제출일";
const ATTENDANCE_WORDS: [&str; 3] = ["참가", "참석", "참여"];
const ALREADY_DISCLOSED_WORD: &str = "기공시";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Form {
    Preview,
    Briefing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct FiscalQuarter {
    year: i32,
    quarter: u8,
}

impl FiscalQuarter {
    fn containing(year: i32, month: u8) -> FiscalQuarter {
        FiscalQuarter { year, quarter: (month - 1) / 3 + 1 }
    }

    fn ended_before(day: KstDate) -> FiscalQuarter {
        match FiscalQuarter::containing(day.year(), day.month()) {
            FiscalQuarter { year, quarter: 1 } => FiscalQuarter { year: year - 1, quarter: 4 },
            FiscalQuarter { year, quarter } => FiscalQuarter { year, quarter: quarter - 1 },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Announcement {
    quarter: FiscalQuarter,
    day: KstDate,
    time: Option<(u32, u32)>,
    corrects_filing_of: Option<KstDate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reading {
    Earnings(Announcement),
    OtherBriefing,
}

struct Briefing<'a> {
    day: KstDate,
    time: Option<(u32, u32)>,
    purpose: &'a str,
    method: &'a str,
    host: &'a str,
    content: &'a str,
}

struct Candidate<'a> {
    filing: &'a Filing,
    form: Form,
    announcement: Announcement,
}

fn date(word: &str) -> Option<KstDate> {
    KstDate::parse_yyyymmdd(&word.replace('-', ""))
}

fn clock(word: &str) -> Option<(u32, u32)> {
    let (hour, minute) = word.split_once(':')?;
    let (hour, minute) = (hour.parse().ok()?, minute.parse().ok()?);
    (hour < 24 && minute < 60).then_some((hour, minute))
}

fn form_of(report_name: &str) -> Option<Form> {
    let name = report_name.strip_prefix('[').and_then(|rest| rest.split_once(']')).map_or(report_name, |(_, name)| name).trim();
    if PREVIEW_REPORTS.contains(&name) {
        Some(Form::Preview)
    } else {
        BRIEFING_REPORTS.contains(&name).then_some(Form::Briefing)
    }
}

fn preview(text: &str) -> Option<Announcement> {
    let body = &text[text.rfind(PREVIEW_ANCHOR)?..];
    let (_, after_start) = between(body, "종료일", " ")?;
    let end = date(after_start.split_whitespace().next()?)?;
    let day = date(body.split_once("공시예정일")?.1.split_whitespace().next()?)?;
    Some(Announcement { quarter: FiscalQuarter::containing(end.year(), end.month()), day, time: None, corrects_filing_of: None })
}

fn kospi_briefing(body: &str) -> Option<Briefing<'_>> {
    let (when, rest) = between(body, KOSPI_BRIEFING_ANCHOR, " 장소 ")?;
    let (_, rest) = between(rest, "", "3. 개최목적")?;
    let (purpose, rest) = between(rest, "", "4. 개최방법")?;
    let (method, rest) = between(rest, "", "5. 후원기관")?;
    let (host, rest) = between(rest, "", "6. 주요 설명회내용(요약)")?;
    let (content, _) = between(rest, "", "7. 결정일자")?;
    let mut words = when.split_whitespace();
    Some(Briefing { day: date(words.next()?)?, time: words.next().and_then(clock), purpose, method, host, content })
}

fn kosdaq_briefing(body: &str) -> Option<Briefing<'_>> {
    let (when, rest) = between(body, "종료시간", "2. 장소")?;
    let (_, rest) = between(rest, "", "4. 실시목적")?;
    let (purpose, rest) = between(rest, "", "5. 실시방법")?;
    let (method, rest) = between(rest, "", "6. 주요내용")?;
    let (content, rest) = between(rest, "", "7. 후원기관")?;
    let (host, _) = between(rest, "", "8. 개최확정일")?;
    let when = when.replace(" : ", ":");
    let words: Vec<&str> = when.split_whitespace().collect();
    Some(Briefing { day: date(words.first()?)?, time: words.get(2).copied().and_then(clock), purpose, method, host, content })
}

fn squeezed(text: &str) -> String {
    text.chars().filter(|letter| !letter.is_whitespace()).collect::<String>().to_uppercase()
}

fn mentioned_quarters(text: &str) -> Vec<u8> {
    let mut quarters: Vec<u8> = (1..=4).filter(|quarter| text.contains(&format!("{quarter}분기")) || text.contains(&format!("{quarter}Q"))).collect();
    if text.contains("상반기") {
        quarters.push(2);
    }
    quarters
}

fn is_earnings_announcement(briefing: &Briefing<'_>, company: &str, quarter: FiscalQuarter) -> bool {
    let (purpose, method, host) = (squeezed(briefing.purpose), squeezed(briefing.method), squeezed(briefing.host));
    let subject = format!("{purpose} {}", squeezed(briefing.content));
    let says = |text: &str, words: &[&str]| words.iter().any(|word| text.contains(word));
    let self_hosted = OWN_HOST_PREFIXES.iter().any(|prefix| host.starts_with(prefix));
    let hosted_by_others = says(&host, &HOST_WORDS) && !self_hosted && !host.contains(&squeezed(company));
    let mentions = |words: &[&str]| says(&purpose, words) || says(&method, words);
    let own_results_call = self_hosted && (purpose.contains(RESULTS_PURPOSE_WORD) || says(&method, &CONFERENCE_CALL_WORDS));
    let meets_investors = mentions(&PRIVATE_MEETING_WORDS) || (mentions(&GROUP_MEETING_WORDS) && !own_results_call) || says(&purpose, &ATTENDANCE_WORDS) || subject.contains(ALREADY_DISCLOSED_WORD);
    let quarters = mentioned_quarters(&subject);
    subject.contains(EARNINGS_WORD)
        && says(&subject, &PERIOD_WORDS)
        && !hosted_by_others
        && !meets_investors
        && (quarters.is_empty() || quarters.contains(&quarter.quarter))
}

fn briefing(text: &str, company: &str) -> Option<Reading> {
    let briefing = match text.rfind(KOSPI_BRIEFING_ANCHOR) {
        Some(start) => kospi_briefing(&text[start..]),
        None => kosdaq_briefing(&text[text.rfind(KOSDAQ_BRIEFING_ANCHOR)?..]),
    }?;
    let quarter = FiscalQuarter::ended_before(briefing.day);
    Some(if is_earnings_announcement(&briefing, company, quarter) {
        Reading::Earnings(Announcement { quarter, day: briefing.day, time: briefing.time, corrects_filing_of: None })
    } else {
        Reading::OtherBriefing
    })
}

fn read_document(form: Form, markup: &str, company: &str) -> Option<Reading> {
    let text = text_of(markup);
    let reading = match form {
        Form::Preview => preview(&text).map(Reading::Earnings),
        Form::Briefing => briefing(&text, company),
    }?;
    Some(match reading {
        Reading::Earnings(announcement) => Reading::Earnings(Announcement { corrects_filing_of: corrected_filing_date(&text), ..announcement }),
        Reading::OtherBriefing => reading,
    })
}

fn corrected_filing_date(text: &str) -> Option<KstDate> {
    date(text.split_once(CORRECTED_FILING_DATE_LABEL)?.1.split_whitespace().next()?)
}

fn chosen<'a>(candidates: &[Candidate<'a>]) -> Vec<(&'a Filing, Announcement)> {
    let is_correction = |candidate: &Candidate<'_>| candidate.filing.report_name.starts_with('[');
    let correction_key = |candidate: &Candidate<'a>| (candidate.filing.corp_code.as_str(), candidate.form, candidate.announcement.quarter, candidate.announcement.corrects_filing_of);
    let mut latest_corrections = BTreeMap::new();
    for candidate in candidates.iter().filter(|candidate| is_correction(candidate)) {
        let latest: &mut &str = latest_corrections.entry(correction_key(candidate)).or_default();
        *latest = (*latest).max(&candidate.filing.receipt_no);
    }
    let mut quarters: BTreeMap<(&str, FiscalQuarter), Vec<&Candidate<'a>>> = BTreeMap::new();
    for candidate in candidates {
        if !is_correction(candidate) || latest_corrections.get(&correction_key(candidate)) == Some(&candidate.filing.receipt_no.as_str()) {
            quarters.entry((&candidate.filing.corp_code, candidate.announcement.quarter)).or_default().push(candidate);
        }
    }
    quarters
        .into_values()
        .filter_map(|group| {
            let first = group.iter().min_by_key(|candidate| (candidate.form, candidate.announcement.day, candidate.announcement.time.is_none(), candidate.announcement.time))?;
            let time = first.announcement.time.or_else(|| group.iter().filter(|candidate| candidate.announcement.day == first.announcement.day).filter_map(|candidate| candidate.announcement.time).min());
            Some((first.filing, Announcement { time, ..first.announcement }))
        })
        .collect()
}

fn market_caps(shared_dir: &Path) -> BTreeMap<String, u64> {
    let symbols = newest_file(shared_dir, DataKind::Symbols, SNAPSHOT_EXTENSION).and_then(|path| read_snapshot::<SymbolsBody>(&path, DataKind::Symbols).ok());
    let snapshot = newest_file(shared_dir, DataKind::SnapshotKrx, SNAPSHOT_EXTENSION).and_then(|path| read_snapshot::<SnapshotBody>(&path, DataKind::SnapshotKrx).ok());
    let (Some(symbols), Some(snapshot)) = (symbols, snapshot) else { return BTreeMap::new() };
    let prices: BTreeMap<String, u64> = snapshot.body.stocks.into_iter().map(|row| (row.code, if row.current_won > 0 { row.current_won } else { row.base_won })).collect();
    symbols
        .body
        .rows
        .into_iter()
        .filter_map(|row| {
            let shares: u64 = row.list_count.trim().parse().ok()?;
            let million_won = shares.checked_mul(*prices.get(&row.code)?)? / 1_000_000;
            (million_won > 0).then_some((row.code, million_won))
        })
        .collect()
}

fn event_name(company: &str) -> String {
    format!("{company} 실적")
}

fn event(filing: &Filing, announcement: Announcement, market_cap_million_won: Option<u64>) -> MarketCalendarEvent {
    let day = announcement.day;
    let timing = announcement.time.map_or(MarketCalendarTiming::Undecided, |(hour, minute)| at(Zone::Kst.time(day, hour, minute)));
    let large = market_cap_million_won.is_some_and(|cap| cap >= LARGE_MARKET_CAP_MILLION_WON);
    MarketCalendarEvent {
        day: ContractDate(day),
        timing,
        region: MarketCalendarRegion::Korea,
        kind: MarketCalendarKind::Earnings,
        importance: if large { MarketCalendarImportance::Normal } else { MarketCalendarImportance::Low },
        name: event_name(&filing.corp_name),
        expected: true,
        source: SOURCE.to_owned(),
        market_cap_million_won,
    }
}

#[derive(Default)]
pub struct KoreanEarnings {
    read: BTreeMap<String, Reading>,
}

impl KoreanEarnings {
    pub async fn events(&mut self, client: &Client, shared_dir: &Path, today: KstDate, previous: &[MarketCalendarEvent]) -> Result<Vec<MarketCalendarEvent>, Interrupt> {
        let mut listed = Vec::new();
        for detail_type in EXCHANGE_DETAIL_TYPES {
            listed.extend(filings(client, today, detail_type, LOOKBACK_DAYS, MAX_PAGES).await?);
        }
        let wanted: Vec<(&Filing, Form)> = listed
            .iter()
            .filter(|filing| LISTED_CLASSES.contains(&filing.corp_class.as_str()) && !filing.remark.contains(SUPERSEDED_REMARK))
            .filter_map(|filing| Some((filing, form_of(&filing.report_name)?)))
            .collect();
        let receipts: BTreeSet<&str> = wanted.iter().map(|(filing, _)| filing.receipt_no.as_str()).collect();
        self.read.retain(|receipt_no, _| receipts.contains(receipt_no.as_str()));

        let mut candidates = Vec::new();
        let mut skipped = BTreeSet::new();
        let mut any_read = false;
        for (filing, form) in wanted {
            let reading = match self.read.get(&filing.receipt_no) {
                Some(reading) => Some(*reading),
                None => {
                    let markup = readable(client.document(&filing.receipt_no).await, &filing.receipt_no)?;
                    let reading = markup.and_then(|markup| read_document(form, &markup, &filing.corp_name));
                    if let Some(reading) = reading {
                        self.read.insert(filing.receipt_no.clone(), reading);
                    }
                    reading
                }
            };
            match reading {
                Some(Reading::Earnings(announcement)) => candidates.push(Candidate { filing, form, announcement }),
                Some(Reading::OtherBriefing) => {}
                None => {
                    skipped.insert(event_name(&filing.corp_name));
                    continue;
                }
            }
            any_read = true;
        }
        if !skipped.is_empty() && !any_read {
            return Err(Failure::InvalidResponse.into());
        }

        let caps = market_caps(shared_dir);
        let mut events: Vec<MarketCalendarEvent> = chosen(&candidates).into_iter().map(|(filing, announcement)| event(filing, announcement, caps.get(&filing.stock_code).copied())).collect();
        let found: BTreeSet<&str> = events.iter().map(|event| event.name.as_str()).collect();
        let kept: Vec<MarketCalendarEvent> = previous.iter().filter(|event| skipped.contains(&event.name) && !found.contains(event.name.as_str())).cloned().collect();
        events.extend(kept);
        Ok(events)
    }
}
