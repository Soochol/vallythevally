use std::fmt;
use std::time::Duration;

use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion};
use domain::{KstDate, KstTime};
use shared_data::MarketCalendarFeedId;

use super::html::{between, text_of};
use super::zone::{Zone, at};

const USER_AGENT: &str = "Mozilla/5.0";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PageError {
    Status(u16),
    Transport(String),
    Changed(&'static str),
}

impl fmt::Display for PageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PageError::Status(status) => write!(f, "HTTP {status}"),
            PageError::Transport(message) => write!(f, "전송 실패: {message}"),
            PageError::Changed(what) => write!(f, "페이지 모양이 달라졌습니다: {what}"),
        }
    }
}

type Parser = fn(&str) -> Result<Vec<MarketCalendarEvent>, PageError>;

#[derive(Debug, Clone)]
pub struct Page {
    pub feed: MarketCalendarFeedId,
    pub url: String,
    pub parse: Parser,
}

pub fn official_pages() -> Vec<Page> {
    let page = |feed, url: &str, parse: Parser| Page { feed, url: url.to_owned(), parse };
    vec![
        page(MarketCalendarFeedId::Bea, "https://apps.bea.gov/API/signup/release_dates.json", parse_bea),
        page(MarketCalendarFeedId::Census, "https://www.census.gov/economic-indicators/calendar-listview.html", parse_census),
        page(MarketCalendarFeedId::Fed, "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", parse_fed),
        page(MarketCalendarFeedId::Ecb, "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html", parse_ecb),
    ]
}

pub struct PageClient {
    http: reqwest::Client,
}

impl PageClient {
    pub fn new() -> Result<PageClient, reqwest::Error> {
        Ok(PageClient { http: reqwest::Client::builder().user_agent(USER_AGENT).timeout(REQUEST_TIMEOUT).build()? })
    }

    pub async fn fetch(&self, page: &Page) -> Result<Vec<MarketCalendarEvent>, PageError> {
        let transport = |error: reqwest::Error| PageError::Transport(error.without_url().to_string());
        let response = self.http.get(&page.url).send().await.map_err(transport)?;
        if !response.status().is_success() {
            return Err(PageError::Status(response.status().as_u16()));
        }
        let body = response.bytes().await.map_err(transport)?;
        (page.parse)(&String::from_utf8_lossy(&body))
    }
}

fn released(time: KstTime, region: MarketCalendarRegion, kind: MarketCalendarKind, importance: MarketCalendarImportance, name: String, source: &str) -> MarketCalendarEvent {
    MarketCalendarEvent { day: ContractDate(time.kst_date()), timing: at(time), region, kind, importance, name, expected: false, source: source.to_owned(), market_cap_million_won: None }
}

fn months_before(month: u8, back: u8) -> u8 {
    (month + 11 - back) % 12 + 1
}

fn non_empty(events: Vec<MarketCalendarEvent>, what: &'static str) -> Result<Vec<MarketCalendarEvent>, PageError> {
    if events.is_empty() { Err(PageError::Changed(what)) } else { Ok(events) }
}

fn utc_instant(text: &str) -> Option<KstTime> {
    let (date, clock) = text.split_once('T')?;
    let clock = clock.strip_suffix("+00:00").or_else(|| clock.strip_suffix('Z'))?;
    let day = KstDate::parse_yyyymmdd(&date.replace('-', ""))?;
    let mut parts = clock.split(':').map(str::parse::<u32>);
    let (hour, minute) = (parts.next()?.ok()?, parts.next()?.ok()?);
    (hour < 24 && minute < 60).then(|| Zone::Utc.time(day, hour, minute))
}

fn gross_domestic_product(month: u8) -> (String, MarketCalendarImportance) {
    let quarter = (months_before(month, 1) - 1) / 3 + 1;
    match month % 3 {
        1 => (format!("{quarter}분기 GDP 속보"), MarketCalendarImportance::High),
        2 => (format!("{}분기 GDP 잠정", (months_before(month, 2) - 1) / 3 + 1), MarketCalendarImportance::Normal),
        _ => (format!("{}분기 GDP 확정", (months_before(month, 3) - 1) / 3 + 1), MarketCalendarImportance::Low),
    }
}

pub fn parse_bea(body: &str) -> Result<Vec<MarketCalendarEvent>, PageError> {
    let schedule: serde_json::Value = serde_json::from_str(body).map_err(|_| PageError::Changed("BEA JSON"))?;
    let mut events = Vec::new();
    for release in ["Gross Domestic Product", "Personal Income and Outlays", "U.S. International Trade in Goods and Services"] {
        let dates = schedule[release]["release_dates"].as_array().ok_or(PageError::Changed("BEA 발표 이름"))?;
        for time in dates.iter().filter_map(|date| utc_instant(date.as_str()?)) {
            let month = time.kst_date().month();
            let (name, importance) = match release {
                "Gross Domestic Product" => gross_domestic_product(month),
                "Personal Income and Outlays" => (format!("{}월 PCE 물가", months_before(month, 1)), MarketCalendarImportance::High),
                _ => (format!("{}월 무역수지", months_before(month, 2)), MarketCalendarImportance::Low),
            };
            events.push(released(time, MarketCalendarRegion::Us, MarketCalendarKind::Indicator, importance, name, "미국 경제분석국"));
        }
    }
    non_empty(events, "BEA 발표 날짜")
}

fn census_indicator(name: &str) -> Option<(&'static str, MarketCalendarImportance)> {
    [
        ("Advance Monthly Sales for Retail", "소매판매", MarketCalendarImportance::Normal),
        ("Advance Report on Durable Goods", "내구재 주문", MarketCalendarImportance::Low),
        ("New Residential Construction", "주택착공", MarketCalendarImportance::Low),
        ("New Residential Sales", "신규 주택 판매", MarketCalendarImportance::Low),
    ]
    .into_iter()
    .find(|(prefix, _, _)| name.starts_with(prefix))
    .map(|(_, korean, importance)| (korean, importance))
}

fn census_row(row: &str) -> Option<MarketCalendarEvent> {
    let text = text_of(row.split_once('>')?.1);
    let (korean, importance) = census_indicator(&text)?;
    let codes: Vec<&str> = text.split(' ').filter_map(|word| word.strip_prefix('A')).filter(|code| code.bytes().all(|byte| byte.is_ascii_digit())).collect();
    let release = codes.iter().find(|code| code.len() == 12)?;
    let period = codes.iter().find(|code| code.len() == 6)?;
    let day = KstDate::parse_yyyymmdd(&release[..8])?;
    let (hour, minute) = (release[8..10].parse().ok().filter(|hour| *hour < 24)?, release[10..].parse().ok().filter(|minute| *minute < 60)?);
    let month: u8 = period[4..].parse().ok()?;
    Some(released(Zone::NewYork.time(day, hour, minute), MarketCalendarRegion::Us, MarketCalendarKind::Indicator, importance, format!("{month}월 {korean}"), "미국 인구조사국"))
}

pub fn parse_census(body: &str) -> Result<Vec<MarketCalendarEvent>, PageError> {
    non_empty(body.split("<tr").skip(1).filter_map(census_row).collect(), "인구조사국 일정표")
}

fn month_number(name: &str) -> Option<u8> {
    let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let short = name.trim().get(..3)?.to_ascii_lowercase();
    months.iter().position(|month| *month == short).map(|index| index as u8 + 1)
}

fn fomc_decision_day(year: i32, months: &str, days: &str) -> Option<KstDate> {
    let month = month_number(months.rsplit('/').next()?)?;
    let (_, last) = days.trim_end_matches('*').split_once('-')?;
    KstDate::new(year, month, last.trim().parse().ok()?)
}

pub fn parse_fed(body: &str) -> Result<Vec<MarketCalendarEvent>, PageError> {
    const HEADING: &str = " FOMC Meetings</a>";
    let mut events = Vec::new();
    let mut rest = body;
    while let Some(position) = rest.find(HEADING) {
        let year = rest.get(position.saturating_sub(4)..position).and_then(|year| year.parse::<i32>().ok());
        rest = &rest[position + HEADING.len()..];
        let Some(year) = year else { continue };
        let mut section = &rest[..rest.find(HEADING).unwrap_or(rest.len())];
        while let Some((_, after)) = between(section, "fomc-meeting__month", ">") {
            let Some((months, after)) = between(after, "", "</div>") else { break };
            let Some((_, after)) = between(after, "fomc-meeting__date", ">") else { break };
            let Some((days, after)) = between(after, "", "</div>") else { break };
            section = after;
            if let Some(day) = fomc_decision_day(year, &text_of(months), &text_of(days)) {
                events.push(released(Zone::NewYork.time(day, 14, 0), MarketCalendarRegion::Us, MarketCalendarKind::Rate, MarketCalendarImportance::High, "FOMC 기준금리".to_owned(), "미국 연준"));
            }
        }
    }
    non_empty(events, "연준 회의 일정")
}

fn day_first(text: &str) -> Option<KstDate> {
    let mut parts = text.split('/');
    let (day, month, year) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    KstDate::new(year, month, day)
}

pub fn parse_ecb(body: &str) -> Result<Vec<MarketCalendarEvent>, PageError> {
    let mut events = Vec::new();
    for entry in body.split("<dt>").skip(1) {
        let Some((date, meeting)) = entry.split_once("</dt>") else { continue };
        let meeting = text_of(meeting);
        if !(meeting.contains(": monetary policy meeting") && meeting.contains("followed by press conference")) {
            continue;
        }
        if let Some(day) = day_first(&text_of(date)) {
            events.push(released(Zone::Frankfurt.time(day, 14, 15), MarketCalendarRegion::Europe, MarketCalendarKind::Rate, MarketCalendarImportance::Normal, "ECB 기준금리".to_owned(), "유럽중앙은행"));
        }
    }
    non_empty(events, "ECB 회의 일정")
}

#[cfg(test)]
mod tests {
    use super::*;
    use browser_contract::market_overview::MarketCalendarTiming;
    use market_time::kst;

    fn d(year: i32, month: u8, day: u8) -> KstDate {
        KstDate::new(year, month, day).unwrap()
    }

    fn seen(events: &[MarketCalendarEvent]) -> Vec<(&str, KstDate, MarketCalendarTiming)> {
        events.iter().map(|event| (event.name.as_str(), event.day.0, event.timing)).collect()
    }

    #[test]
    fn bea_dates_become_korean_times_with_their_period() {
        let body = r#"{"Gross Domestic Product":{"release_dates":["2026-12-23T13:30:00+00:00","2027-01-28T13:30:00+00:00","2027-02-25T13:30:00+00:00"]},
            "Personal Income and Outlays":{"release_dates":["2027-04-29T12:30:00+00:00"]},
            "U.S. International Trade in Goods and Services":{"release_dates":["2027-01-07T13:30:00+00:00"]}}"#;
        let events = parse_bea(body).unwrap();
        assert_eq!(seen(&events), [
            ("3분기 GDP 확정", d(2026, 12, 23), at(kst(d(2026, 12, 23), 22, 30, 0))),
            ("4분기 GDP 속보", d(2027, 1, 28), at(kst(d(2027, 1, 28), 22, 30, 0))),
            ("4분기 GDP 잠정", d(2027, 2, 25), at(kst(d(2027, 2, 25), 22, 30, 0))),
            ("3월 PCE 물가", d(2027, 4, 29), at(kst(d(2027, 4, 29), 21, 30, 0))),
            ("11월 무역수지", d(2027, 1, 7), at(kst(d(2027, 1, 7), 22, 30, 0))),
        ]);
        assert_eq!(parse_bea("{}"), Err(PageError::Changed("BEA 발표 이름")));
    }

    #[test]
    fn census_rows_keep_only_followed_indicators() {
        let row = |name: &str, release: &str, period: &str| format!("<tr height=\"20\"><td height=\"20\"><a href=\"/x\">{name}</a></td><td>January</td><td class=\"hiden\" >A{release}</td><td class=\"hiden\" >A{period}</td></tr>");
        let body = [row("Advance Monthly Sales for Retail and\n Food Services", "202701150830", "202612"), row("Business Formation Statistics", "202701131000", "202612"), row("New Residential Sales", "202701271000", "202612")].concat();
        assert_eq!(seen(&parse_census(&body).unwrap()), [
            ("12월 소매판매", d(2027, 1, 15), at(kst(d(2027, 1, 15), 22, 30, 0))),
            ("12월 신규 주택 판매", d(2027, 1, 28), at(kst(d(2027, 1, 28), 0, 0, 0))),
        ]);
        assert!(parse_census("<html>점검 중</html>").is_err());
    }

    #[test]
    fn fed_meetings_use_the_second_day_in_korean_time() {
        let meeting = |month: &str, days: &str| format!("<div class=\"fomc-meeting__month col\"><strong>{month}</strong></div><div class=\"fomc-meeting__date col\">{days}</div>");
        let body = format!("<h4><a id=\"1\">2027 FOMC Meetings</a></h4>{}{}{}<h4><a id=\"2\">2026 FOMC Meetings</a></h4>{}", meeting("January", "26-27"), meeting("Apr/May", "30-1*"), meeting("August", "22 (notation vote)"), meeting("December", "8-9*"));
        assert_eq!(seen(&parse_fed(&body).unwrap()).iter().map(|(_, day, timing)| (*day, *timing)).collect::<Vec<_>>(), [
            (d(2027, 1, 28), at(kst(d(2027, 1, 28), 4, 0, 0))),
            (d(2027, 5, 2), at(kst(d(2027, 5, 2), 3, 0, 0))),
            (d(2026, 12, 10), at(kst(d(2026, 12, 10), 4, 0, 0))),
        ]);
    }

    #[test]
    fn ecb_keeps_only_decision_days() {
        let body = "<dl><dt> 03/02/2027 </dt><dd>Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 1)<br></dd><dt>04/02/2027</dt><dd>Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 2), followed by press conference<br></dd><dt>24/02/2027</dt><dd>Governing Council of the ECB: non-monetary policy meeting (virtual)</dd></dl>";
        assert_eq!(seen(&parse_ecb(body).unwrap()), [("ECB 기준금리", d(2027, 2, 4), at(kst(d(2027, 2, 4), 22, 15, 0)))]);
    }
}
