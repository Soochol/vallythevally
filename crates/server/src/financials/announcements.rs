use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use domain::{KstDate, KstTime, SymbolInfo};
use sqlx::Row;
use tokio::sync::watch;

use super::{Financials, earnings::{Earnings, read_earnings}, filings::{CORRECTIONS, plain_text}, model::{Failure, Interrupt}, schedule::next_check, store::{MarketDisclosure, Store}};

pub(super) const TABLE: &str = "CREATE TABLE IF NOT EXISTS earnings_announcements (receipt_no TEXT PRIMARY KEY, corp_code TEXT NOT NULL, announced_on TEXT NOT NULL, consolidated INTEGER NOT NULL, correction INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER, read_at INTEGER, starts_on TEXT, ends_on TEXT, operating_profit REAL)";
pub(super) const ORDER: &str = "CREATE INDEX IF NOT EXISTS idx_earnings_announcements_corp ON earnings_announcements (corp_code)";
pub(super) const QUARTERS_READ_TABLE: &str = "CREATE TABLE IF NOT EXISTS earnings_announcement_quarters (starts_on TEXT PRIMARY KEY)";

const CONSOLIDATED_TITLE: &str = "연결재무제표기준영업(잠정)실적(공정공시)";
const TITLES: [&str; 2] = ["영업(잠정)실적(공정공시)", CONSOLIDATED_TITLE];
const FAILURES_IN_A_ROW: usize = 3;
const MOST_TRIES: i64 = 5;
const FIRST_WAIT_SECS: i64 = 10 * 60;
const WAIT_GROWTH: i64 = 6;
const DOCUMENTS_A_DAY: i64 = 3_000;
const QUARTERS_KEPT: usize = 21;
const IDLE: Duration = Duration::from_secs(10 * 60);

fn storage(_: sqlx::Error) -> Failure { Failure::Storage }

#[derive(Debug, Clone, Copy)]
pub enum Reading {
    Earnings,
    Filing,
}

impl Reading {
    fn days_back(self) -> i64 {
        match self { Self::Earnings => 120, Self::Filing => 10 }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Announcement {
    pub receipt_no: String,
    pub announced_on: KstDate,
    pub is_consolidated: bool,
    pub is_correction: bool,
    pub earnings: Option<Earnings>,
}

struct AnnouncementTitle { is_consolidated: bool, is_correction: bool }

fn announcement_title(title: &str) -> Option<AnnouncementTitle> {
    let title: String = title.split_whitespace().collect();
    let corrected = CORRECTIONS.iter().find_map(|mark| title.strip_prefix(mark));
    let name = corrected.unwrap_or(&title);
    TITLES.contains(&name).then(|| AnnouncementTitle { is_consolidated: name == CONSOLIDATED_TITLE, is_correction: corrected.is_some() })
}

fn waits_for_tomorrow(failure: Failure) -> bool { matches!(failure, Failure::RateLimited | Failure::Authentication) }

fn quarter_start(day: KstDate) -> KstDate {
    let mut start = day.first_of_month();
    while !matches!(start.month(), 1 | 4 | 7 | 10) { start = start.first_of_prev_month(); }
    start
}

fn quarters_until(today: KstDate) -> Vec<(KstDate, KstDate)> {
    std::iter::successors(Some((quarter_start(today), today)), |(start, _)| {
        let end = start.add_days(-1);
        Some((quarter_start(end), end))
    }).take(QUARTERS_KEPT).collect()
}

pub(super) fn first_announcements(announced: &[Announcement]) -> impl Iterator<Item = &Announcement> { announced.iter().filter(|one| !one.is_correction) }

pub(super) fn announces_monthly(announced: &[Announcement]) -> bool {
    let months: BTreeSet<_> = first_announcements(announced).map(|one| one.announced_on.first_of_month()).collect();
    let quarters: BTreeSet<_> = first_announcements(announced).map(|one| quarter_start(one.announced_on)).collect();
    months.len() > quarters.len() * 2
}

impl Store {
    pub async fn save_announcements(&self, disclosures: &[MarketDisclosure], finished_quarter: Option<KstDate>) -> Result<usize, Failure> {
        let mut tx = self.table_pool().begin().await.map_err(storage)?;
        let mut saved = 0;
        for disclosure in disclosures {
            let Some(title) = announcement_title(&disclosure.report_nm) else { continue; };
            sqlx::query("INSERT OR IGNORE INTO earnings_announcements (receipt_no, corp_code, announced_on, consolidated, correction) VALUES (?, ?, ?, ?, ?)")
                .bind(&disclosure.rcept_no).bind(&disclosure.corp_code).bind(&disclosure.rcept_dt).bind(title.is_consolidated).bind(title.is_correction)
                .execute(&mut *tx).await.map_err(storage)?;
            saved += 1;
        }
        if let Some(start) = finished_quarter {
            sqlx::query("INSERT OR IGNORE INTO earnings_announcement_quarters (starts_on) VALUES (?)").bind(start.yyyymmdd()).execute(&mut *tx).await.map_err(storage)?;
        }
        tx.commit().await.map_err(storage)?;
        Ok(saved)
    }

    async fn has_announcements_of(&self, start: KstDate) -> Result<bool, Failure> {
        let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM earnings_announcement_quarters WHERE starts_on = ?").bind(start.yyyymmdd()).fetch_optional(self.table_pool()).await.map_err(storage)?;
        Ok(found.is_some())
    }

    async fn next_unread(&self, reading: Reading, today: KstDate, now: KstTime) -> Result<Option<String>, Failure> {
        let query = match reading {
            Reading::Earnings => "SELECT receipt_no FROM earnings_announcements WHERE read_at IS NULL AND tries < ? AND announced_on >= ? AND (try_at IS NULL OR try_at <= ?) ORDER BY announced_on DESC, receipt_no DESC LIMIT 1",
            Reading::Filing => "SELECT receipt_no FROM notable_filings WHERE read_at IS NULL AND tries < ? AND filed_on >= ? AND (try_at IS NULL OR try_at <= ?) ORDER BY filed_on DESC, receipt_no DESC LIMIT 1",
        };
        sqlx::query_scalar(query).bind(MOST_TRIES).bind(today.add_days(-reading.days_back()).yyyymmdd()).bind(now.unix()).fetch_optional(self.table_pool()).await.map_err(storage)
    }

    async fn save_body(&self, reading: Reading, receipt_no: &str, markup: &str, now: KstTime) -> Result<(), Failure> {
        match reading {
            Reading::Earnings => {
                let earnings = read_earnings(markup);
                sqlx::query("UPDATE earnings_announcements SET read_at = ?, starts_on = ?, ends_on = ?, operating_profit = ? WHERE receipt_no = ?")
                    .bind(now.unix()).bind(earnings.map(|found| found.starts_on.yyyymmdd())).bind(earnings.map(|found| found.ends_on.yyyymmdd())).bind(earnings.and_then(|found| found.operating_profit)).bind(receipt_no)
            }
            Reading::Filing => sqlx::query("UPDATE notable_filings SET read_at = ?, body = ? WHERE receipt_no = ?").bind(now.unix()).bind(plain_text(markup)).bind(receipt_no),
        }.execute(self.table_pool()).await.map_err(storage)?;
        Ok(())
    }

    async fn postpone(&self, reading: Reading, receipt_no: &str, now: KstTime) -> Result<(), Failure> {
        let (counted, postponed) = match reading {
            Reading::Earnings => ("SELECT tries FROM earnings_announcements WHERE receipt_no = ?", "UPDATE earnings_announcements SET tries = tries + 1, try_at = ? WHERE receipt_no = ?"),
            Reading::Filing => ("SELECT tries FROM notable_filings WHERE receipt_no = ?", "UPDATE notable_filings SET tries = tries + 1, try_at = ? WHERE receipt_no = ?"),
        };
        let tries: i64 = sqlx::query_scalar(counted).bind(receipt_no).fetch_one(self.table_pool()).await.map_err(storage)?;
        let wait = (0..tries).fold(FIRST_WAIT_SECS, |wait, _| wait * WAIT_GROWTH);
        sqlx::query(postponed).bind(now.plus_secs(wait).unix()).bind(receipt_no).execute(self.table_pool()).await.map_err(storage)?;
        Ok(())
    }

    async fn bodies_read_since(&self, start: KstTime) -> Result<i64, Failure> {
        sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM earnings_announcements WHERE read_at >= ?1) + (SELECT COUNT(*) FROM notable_filings WHERE read_at >= ?1)").bind(start.unix()).fetch_one(self.table_pool()).await.map_err(storage)
    }

    pub async fn announcements(&self, corp: &str) -> Result<Vec<Announcement>, Failure> {
        if !self.has_table("earnings_announcements").await? { return Ok(Vec::new()); }
        let rows = sqlx::query("SELECT receipt_no, announced_on, consolidated, correction, starts_on, ends_on, operating_profit FROM earnings_announcements WHERE corp_code = ? ORDER BY announced_on, receipt_no").bind(corp).fetch_all(self.table_pool()).await.map_err(storage)?;
        rows.into_iter().map(|row| {
            let day = |name: &str| row.get::<Option<&str>, _>(name).map(|text| KstDate::parse_yyyymmdd(text).ok_or(Failure::Storage)).transpose();
            let earnings = day("starts_on")?.zip(day("ends_on")?).map(|(starts_on, ends_on)| Earnings { starts_on, ends_on, operating_profit: row.get("operating_profit") });
            Ok(Announcement { receipt_no: row.get("receipt_no"), announced_on: day("announced_on")?.ok_or(Failure::Storage)?, is_consolidated: row.get("consolidated"), is_correction: row.get("correction"), earnings })
        }).collect()
    }
}

impl Financials {
    pub async fn read_announcements(&self) -> Result<usize, Failure> {
        let Some(client) = &self.client else { return Ok(0); };
        let store = self.store()?;
        let mut read = 0;
        let now = self.clock.now();
        for (start, end) in quarters_until(now.kst_date()) {
            if store.has_announcements_of(start).await? { continue; }
            if self.control.extra_reading_held(store).await { return Ok(read); }
            let disclosures = match client.fair_disclosures_checked(&start.yyyymmdd(), &end.yyyymmdd(), now.unix(), || self.control.is_paused()).await {
                Ok(disclosures) => disclosures,
                Err(Interrupt::Halt(_)) => return Ok(read),
                Err(Interrupt::Failure(failure)) => return Err(failure),
            };
            read += store.save_announcements(&disclosures, Some(start)).await?;
        }
        Ok(read)
    }

    pub async fn read_bodies(&self, reading: Reading) -> Result<usize, Failure> {
        let Some(client) = &self.client else { return Ok(0); };
        let store = self.store()?;
        let mut read = 0;
        let mut failures = 0;
        loop {
            let now = self.clock.now();
            let day_start = market_time::kst(now.kst_date(), 0, 0, 0);
            if self.control.extra_reading_held(store).await || store.bodies_read_since(day_start).await? >= DOCUMENTS_A_DAY { return Ok(read); }
            let Some(receipt_no) = store.next_unread(reading, now.kst_date(), now).await? else { return Ok(read); };
            match client.document_checked(&receipt_no, || self.control.is_paused()).await {
                Ok(markup) => store.save_body(reading, &receipt_no, &markup, now).await?,
                Err(Interrupt::Halt(_)) => return Ok(read),
                Err(Interrupt::Failure(failure @ (Failure::RateLimited | Failure::Authentication | Failure::Storage))) => return Err(failure),
                Err(Interrupt::Failure(failure)) => {
                    store.postpone(reading, &receipt_no, now).await?;
                    if failure != Failure::SourceUnavailable { failures += 1; }
                    if failures == FAILURES_IN_A_ROW { return Err(failure); }
                    continue;
                }
            }
            read += 1;
            failures = 0;
        }
    }

    async fn catch_up_announcements(&self) -> Result<usize, Failure> {
        let listed = self.read_announcements().await;
        if listed.is_err_and(waits_for_tomorrow) { return listed; }
        let earnings = self.read_bodies(Reading::Earnings).await;
        if earnings.is_err_and(waits_for_tomorrow) { return earnings; }
        let filings = self.read_bodies(Reading::Filing).await;
        Ok(listed? + earnings? + filings?)
    }

    pub fn start_announcements(self: &Arc<Self>, mut listings: watch::Receiver<Option<Vec<SymbolInfo>>>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            while listings.wait_for(Option::is_some).await.is_ok() {
                let mut next = service.clock.now();
                if service.may_write() {
                    match service.catch_up_announcements().await {
                        Ok(0) => {}
                        Ok(read) => tracing::info!(read, "잠정실적 발표와 주요 공시 본문을 받았습니다"),
                        Err(failure) => {
                            tracing::warn!(?failure, "잠정실적 발표나 주요 공시 본문을 받지 못했습니다");
                            if waits_for_tomorrow(failure) { next = next_check(service.clock.now()).plus_secs(IDLE.as_secs() as i64); }
                        }
                    }
                }
                service.clock.sleep_until(next.max(service.clock.now().plus_secs(IDLE.as_secs() as i64))).await;
            }
        })
    }

    pub(super) async fn announcements(&self, corp: &str) -> Vec<Announcement> {
        let found = async {
            match self.readable().await? { Some(store) => store.announcements(corp).await, None => Ok(Vec::new()) }
        }.await;
        found.unwrap_or_else(|failure: Failure| {
            tracing::error!(corp, ?failure, "잠정실적 발표를 읽지 못했습니다");
            Vec::new()
        })
    }
}
