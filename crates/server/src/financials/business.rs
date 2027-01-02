use domain::KstTime;
use sqlx::Row;

use super::{calculate::{Concept, number}, client::field, documents::WantedDocument, figures::WON, inventory::markup::decoded, model::{Collection, Failure, REPORT_CODES, Report}, store::Store};

pub(super) const TABLE: &str = "CREATE TABLE IF NOT EXISTS business_reports (corp_code TEXT PRIMARY KEY, business_year INTEGER NOT NULL, quarter INTEGER NOT NULL, receipt_no TEXT NOT NULL, revenue REAL, revenue_before REAL, tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER, read_at INTEGER, body TEXT)";
const TRIES: i64 = 5;
const TRY_AGAIN_SECS: i64 = 24 * 60 * 60;
const WHOLE_YEAR: u8 = 4;
const CHAPTER: &str = "사업의내용";
const NEXT_CHAPTER: [&str; 2] = ["III.", "Ⅲ."];
const SECTIONS: [(&str, usize); 4] = [("사업의개요", 3_000), ("주요제품및서비스", 3_000), ("매출및수주상황", 5_000), ("영업의현황", 3_000)];

#[derive(Debug, Clone, PartialEq)]
pub struct BusinessReport {
    pub corp_code: String,
    pub business_year: i32,
    pub quarter: u8,
    pub receipt_no: String,
    pub revenue: Option<f64>,
    pub revenue_before: Option<f64>,
}

fn storage(_: sqlx::Error) -> Failure { Failure::Storage }

fn business_report(corp: &str, report: &Report) -> Option<BusinessReport> {
    let accounts = &report.statement.data.as_ref()?.accounts;
    let quarter = u8::try_from(REPORT_CODES.iter().position(|code| *code == report.report_code)? + 1).ok()?;
    let receipt_no = accounts.iter().map(|account| field(&account.fields, "rcept_no")).find(|receipt| !receipt.is_empty())?;
    let sales = accounts.iter().find(|account| Concept::Revenue.matches(account) && field(&account.fields, "currency") == WON);
    let (now, before) = if quarter == WHOLE_YEAR { ("thstrm_amount", "frmtrm_amount") } else { ("thstrm_add_amount", "frmtrm_add_amount") };
    let amount = |column: &str| number(field(&sales?.fields, column)).filter(|amount| *amount > 0.0);
    Some(BusinessReport { corp_code: corp.into(), business_year: report.business_year, quarter, receipt_no: receipt_no.into(), revenue: amount(now), revenue_before: amount(before) })
}

pub(super) fn latest_report(corp: &str, collection: &Collection) -> Option<BusinessReport> {
    collection.reports.values().filter_map(|report| business_report(corp, report)).max_by_key(|report| (report.quarter == WHOLE_YEAR, report.business_year, report.quarter))
}

fn rows_of(markup: &str) -> Vec<String> {
    let mut text = String::new();
    let mut rest = markup;
    while let Some(start) = rest.find('<') {
        text.push_str(&rest[..start].replace(['\n', '\r'], " "));
        let Some(length) = rest[start..].find('>') else { rest = ""; break; };
        let tag = rest[start + 1..start + length].to_ascii_lowercase();
        rest = &rest[start + length + 1..];
        text.push_str(match tag.split(|letter: char| letter.is_whitespace()).next().unwrap_or("") {
            "/td" | "/th" | "/te" | "/tu" => " | ",
            "/tr" | "/title" | "/table" => "\n",
            _ => " ",
        });
    }
    text.push_str(rest);
    decoded(&text).lines().map(|line| line.split_whitespace().collect::<Vec<_>>().join(" ").trim_matches([' ', '|']).to_owned()).filter(|line| !line.is_empty()).collect()
}

pub fn business_text(markup: &str) -> Option<String> {
    let chapters = markup.split("<TITLE").skip(1).filter_map(|part| part.split_once('>')?.1.split_once("</TITLE>"));
    let named = chapters.map(|(title, body)| (rows_of(title).join(" "), body));
    let told = named.skip_while(|(title, _)| !title.replace(' ', "").contains(CHAPTER)).take_while(|(title, _)| !NEXT_CHAPTER.iter().any(|mark| title.starts_with(mark)));
    let text = told.filter_map(|(title, body)| {
        let compact = title.replace(' ', "");
        let (_, most) = SECTIONS.into_iter().find(|(name, _)| compact.contains(name))?;
        let body: String = rows_of(body).join("\n").chars().take(most).collect();
        (!body.is_empty()).then(|| format!("[{title}]\n{body}"))
    }).collect::<Vec<_>>().join("\n\n");
    (!text.is_empty()).then_some(text)
}

impl WantedDocument for BusinessReport {
    fn receipt_no(&self) -> &str { &self.receipt_no }

    async fn next(store: &Store, now: KstTime) -> Result<Option<Self>, Failure> { store.next_business(now).await }

    async fn save(&self, store: &Store, markup: Option<String>, now: KstTime) -> Result<(), Failure> {
        let text = tokio::task::spawn_blocking(move || markup.as_deref().and_then(business_text)).await.map_err(|_| Failure::InvalidResponse)?;
        store.save_business(self, text, now).await
    }

    async fn postpone(&self, store: &Store, now: KstTime) -> Result<(), Failure> {
        let tries: i64 = sqlx::query_scalar("UPDATE business_reports SET tries = tries + 1, try_at = ? WHERE corp_code = ? AND receipt_no = ? RETURNING tries")
            .bind(now.plus_secs(TRY_AGAIN_SECS).unix()).bind(&self.corp_code).bind(&self.receipt_no)
            .fetch_optional(store.table_pool()).await.map_err(storage)?.unwrap_or(0);
        if tries >= TRIES { store.save_business(self, None, now).await } else { Ok(()) }
    }
}

impl Store {
    pub async fn want_business(&self, report: &BusinessReport) -> Result<(), Failure> {
        sqlx::query("INSERT INTO business_reports (corp_code, business_year, quarter, receipt_no, revenue, revenue_before) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(corp_code) DO UPDATE SET business_year = excluded.business_year, quarter = excluded.quarter, receipt_no = excluded.receipt_no, revenue = excluded.revenue, revenue_before = excluded.revenue_before, tries = 0, try_at = NULL, read_at = NULL, body = NULL
            WHERE receipt_no != excluded.receipt_no")
            .bind(&report.corp_code).bind(report.business_year).bind(report.quarter).bind(&report.receipt_no).bind(report.revenue).bind(report.revenue_before)
            .execute(self.table_pool()).await.map_err(storage)?;
        Ok(())
    }

    pub async fn next_business(&self, now: KstTime) -> Result<Option<BusinessReport>, Failure> {
        let row = sqlx::query("SELECT corp_code, business_year, quarter, receipt_no, revenue, revenue_before FROM business_reports WHERE read_at IS NULL AND (try_at IS NULL OR try_at <= ?) ORDER BY corp_code LIMIT 1")
            .bind(now.unix()).fetch_optional(self.table_pool()).await.map_err(storage)?;
        Ok(row.map(|row| BusinessReport { corp_code: row.get("corp_code"), business_year: row.get("business_year"), quarter: row.get("quarter"), receipt_no: row.get("receipt_no"), revenue: row.get("revenue"), revenue_before: row.get("revenue_before") }))
    }

    pub async fn business_body(&self, corp: &str) -> Result<Option<String>, Failure> {
        Ok(sqlx::query_scalar("SELECT body FROM business_reports WHERE corp_code = ?").bind(corp).fetch_optional(self.table_pool()).await.map_err(storage)?.flatten())
    }

    pub(super) async fn businesses_read_since(&self, since: KstTime) -> Result<i64, Failure> {
        sqlx::query_scalar("SELECT COUNT(*) FROM business_reports WHERE read_at >= ?").bind(since.unix()).fetch_one(self.table_pool()).await.map_err(storage)
    }

    async fn save_business(&self, report: &BusinessReport, text: Option<String>, now: KstTime) -> Result<(), Failure> {
        sqlx::query("UPDATE business_reports SET read_at = ?, tries = 0, try_at = NULL, body = ? WHERE corp_code = ? AND receipt_no = ?")
            .bind(now.unix()).bind(text).bind(&report.corp_code).bind(&report.receipt_no)
            .execute(self.table_pool()).await.map_err(storage)?;
        Ok(())
    }
}
