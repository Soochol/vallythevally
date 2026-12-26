use std::collections::BTreeMap;

use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use domain::KstDate;
use serde_json::Value;
use server::financials::client::Client;
use server::financials::model::{Failure, Interrupt};

use super::filings::{Filing, filings, readable};
use super::html::text_of;
use super::zone::{Zone, at};

const FILING_LOOKBACK_DAYS: i64 = 88;
const LISTING_REPORT_LOOKBACK_DAYS: i64 = 21;
const MAX_PAGES: u64 = 50;
const UNLISTED_CLASS: &str = "E";
const SOURCE: &str = "DART";

fn latest_by_company<'a>(filings: impl Iterator<Item = &'a Filing>) -> Vec<&'a Filing> {
    let mut latest: BTreeMap<&str, &Filing> = BTreeMap::new();
    for filing in filings {
        let newest = latest.entry(&filing.corp_code).or_insert(filing);
        if filing.receipt_no > newest.receipt_no {
            *newest = filing;
        }
    }
    latest.into_values().collect()
}

fn offering_company(name: &str) -> (String, bool) {
    match name.strip_suffix("기업인수목적") {
        Some(rest) => (format!("{rest}스팩"), true),
        None => (name.to_owned(), name.contains("스팩")),
    }
}

fn korean_date(text: &str) -> Option<(KstDate, &str)> {
    let (year, rest) = text.split_once('년')?;
    let (month, rest) = rest.split_once('월')?;
    let (day, rest) = rest.split_once('일')?;
    let year = year.trim_matches(|letter: char| !letter.is_ascii_digit());
    Some((KstDate::new(year.parse().ok()?, month.trim().parse().ok()?, day.trim().parse().ok()?)?, rest))
}

fn offering_event(day: KstDate, timing: MarketCalendarTiming, importance: MarketCalendarImportance, name: String, expected: bool) -> MarketCalendarEvent {
    MarketCalendarEvent { day: ContractDate(day), timing, region: MarketCalendarRegion::Korea, kind: MarketCalendarKind::Offering, importance, name, expected, source: SOURCE.to_owned(), market_cap_million_won: None }
}

fn group<'a>(statement: &'a Value, title: &str) -> &'a [Value] {
    statement["group"].as_array().into_iter().flatten().find(|group| group["title"] == title).and_then(|group| group["list"].as_array()).map_or(&[], Vec::as_slice)
}

fn subscription(statement: &Value, company: &str) -> Option<MarketCalendarEvent> {
    let general = group(statement, "일반사항").iter().max_by_key(|row| row["rcept_no"].as_str())?;
    let public_offering = group(statement, "증권의종류").iter().any(|row| row["rcept_no"] == general["rcept_no"] && row["slmthn"].as_str().is_some_and(|method| method.contains("일반공모")));
    if !public_offering {
        return None;
    }
    let (first, last) = general["sbd"].as_str()?.split_once('~')?;
    let ((first, _), (last, _)) = (korean_date(first)?, korean_date(last)?);
    let (name, special_purpose) = offering_company(company);
    let importance = if special_purpose { MarketCalendarImportance::Low } else { MarketCalendarImportance::Normal };
    let timing = MarketCalendarTiming::Through { last_day: ContractDate(last) };
    (first <= last).then(|| offering_event(first, timing, importance, format!("{name} 청약"), false))
}

fn listing(report: &str, company: &str) -> Option<MarketCalendarEvent> {
    const LABEL: &str = "상장일(매매개시일)";
    let text = text_of(report);
    let after = &text[text.find(LABEL)? + LABEL.len()..];
    let (day, rest) = korean_date(after)?;
    let expected = rest.chars().take(12).collect::<String>().contains("예정");
    let (name, special_purpose) = offering_company(company);
    let importance = if special_purpose { MarketCalendarImportance::Normal } else { MarketCalendarImportance::High };
    Some(offering_event(day, at(Zone::Kst.time(day, 9, 0)), importance, format!("{name} 신규상장"), expected))
}

pub async fn offering_events(client: &Client, today: KstDate) -> Result<Vec<MarketCalendarEvent>, Interrupt> {
    let filings = filings(client, today, "C001", FILING_LOOKBACK_DAYS, MAX_PAGES).await?;
    let mut events = Vec::new();
    let mut skipped = false;
    for company in latest_by_company(filings.iter().filter(|filing| filing.corp_class == UNLISTED_CLASS)) {
        if company.report_name.contains("철회신고서") {
            continue;
        }
        let params = [("corp_code", company.corp_code.clone()), ("bgn_de", today.add_days(-FILING_LOOKBACK_DAYS).yyyymmdd()), ("end_de", today.yyyymmdd())];
        match readable(client.response("estkRs.json", &params).await, &company.receipt_no)? {
            Some(statement) => events.extend(subscription(&statement, &company.corp_name)),
            None => skipped = true,
        }
    }
    let oldest_report = today.add_days(-LISTING_REPORT_LOOKBACK_DAYS).yyyymmdd();
    for report in latest_by_company(filings.iter().filter(|filing| filing.report_name.contains("증권발행실적보고서") && filing.receipt_date >= oldest_report)) {
        match readable(client.archive("document.xml", &[("rcept_no", report.receipt_no.clone())]).await, &report.receipt_no)? {
            Some(files) => events.extend(files.iter().find_map(|(_, markup)| listing(markup, &report.corp_name))),
            None => skipped = true,
        }
    }
    if skipped && events.is_empty() { Err(Failure::InvalidResponse.into()) } else { Ok(events) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use market_time::kst;
    use serde_json::json;

    fn d(year: i32, month: u8, day: u8) -> KstDate {
        KstDate::new(year, month, day).unwrap()
    }

    fn statement(method: &str) -> Value {
        json!({"status": "000", "group": [
            {"title": "일반사항", "list": [{"rcept_no": "20261104000145", "sbd": "2026년 11월 12일 ~ 2026년 11월 13일"}, {"rcept_no": "20261215000498", "sbd": "2027년 01월 13일 ~ 2027년 01월 14일"}]},
            {"title": "증권의종류", "list": [{"rcept_no": "20261215000498", "slmthn": method}, {"rcept_no": "20261104000145", "slmthn": "일반공모"}]}
        ]})
    }

    #[test]
    fn subscription_uses_the_latest_public_offering_statement() {
        let event = subscription(&statement("일반공모"), "가나다").unwrap();
        assert_eq!((event.name.as_str(), event.day.0, event.timing), ("가나다 청약", d(2027, 1, 13), MarketCalendarTiming::Through { last_day: ContractDate(d(2027, 1, 14)) }));
        assert_eq!(event.importance, MarketCalendarImportance::Normal);
        let spac = subscription(&statement("일반공모"), "가나제4호기업인수목적").unwrap();
        assert_eq!((spac.name.as_str(), spac.importance), ("가나제4호스팩 청약", MarketCalendarImportance::Low));
        assert_eq!(subscription(&statement("주주배정"), "가나다"), None);
    }

    #[test]
    fn listing_day_is_read_from_every_written_form() {
        for (written, expected) in [("상장일(매매개시일)</P><P>2026년 12월 24일 (예정)", true), ("3. 상장일(매매개시일) : 2026년 12월 24일(예정)", true), ("상장일(매매개시일) 2026년 12월 24일(목) Ⅴ. 공시 이행상황", false)] {
            let event = listing(&format!("<BODY><P>{written}</P></BODY>"), "가나다").unwrap();
            assert_eq!((event.name.as_str(), event.timing, event.expected), ("가나다 신규상장", at(kst(d(2026, 12, 24), 9, 0, 0)), expected));
        }
        assert_eq!(listing("<P>신주인수권증서 상장일 2026년 12월 24일</P>", "가나다"), None);
    }
}
