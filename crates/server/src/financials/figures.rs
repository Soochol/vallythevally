use std::collections::BTreeMap;

use domain::KstDate;

use crate::{api::{self, AnnouncedProfit, CompanyFigures, CompanyFiguresPage, FinancialValueStatus as Status, SymbolCode}, market_source::ScreenerListing};
use super::{announcements::{Announcement, announces_monthly, first_announcements}, calculate::{Amount, Calculation, Concept, amount, annual, end, months, number, quarter}, client::field, company_records::{ReadSnapshot, filing_title}, model::{Account, Basis, Collection, FactPeriod, Report, REPORT_CODES}, reporting_month};

pub(super) const WON: &str = "KRW";
const LEAST_PRECISE_EARNINGS: f64 = 20.0;
const COMPANY_DIGITS: usize = 5;
const CUMULATIVE_MONTHS: [i32; 4] = [3, 6, 9, 12];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Span { Quarter, Year }

pub(super) fn won(result: Calculation) -> Option<Amount> {
    result.ok().filter(|amount| amount.currency == WON && amount.value.is_finite())
}

fn order(report: &Report) -> Option<usize> {
    REPORT_CODES.iter().position(|code| *code == report.report_code)
}

struct Wording { about: &'static [&'static str], other: &'static [&'static str], other_unless_bought: &'static [&'static str] }

const BOUGHT: [&str; 2] = ["취득", "매입"];

fn wording(concept: Concept) -> Option<Wording> {
    match concept {
        Concept::DividendsPaid => Some(Wording { about: &["배당"], other: &["수취", "수령", "수입", "수익", "종속기업"], other_unless_bought: &[] }),
        Concept::TreasuryPurchases => Some(Wording { about: &["자기주식", "자사주"], other: &["종속기업"], other_unless_bought: &["처분", "소각"] }),
        _ => None,
    }
}

fn has_standard_id(account: &Account) -> bool {
    let id = field(&account.fields, "account_id");
    ["ifrs-full_", "ifrs_", "dart_"].iter().any(|prefix| id.starts_with(prefix))
}

fn is_plainly_absent(report: &Report, concept: Concept) -> bool {
    let (Some(wording), Some(statement)) = (wording(concept), report.statement.data.as_ref()) else { return false; };
    !statement.accounts.iter().filter(|account| field(&account.fields, "sj_div") == "CF" && !has_standard_id(account)).any(|account| {
        let name = field(&account.fields, "account_nm");
        let says = |words: &[&str]| words.iter().any(|word| name.contains(word));
        says(wording.about) && !says(wording.other) && (says(&BOUGHT) || !says(wording.other_unless_bought))
    })
}

fn paid_so_far(report: &Report, collection: &Collection, concept: Concept) -> Option<f64> {
    let cash = won(amount(report, collection, Concept::OperatingCashFlow, false))?;
    let FactPeriod::Duration { start, end } = &cash.period else { return None; };
    if !months(start, end, CUMULATIVE_MONTHS[order(report)?]) { return None; }
    match amount(report, collection, concept, false) {
        Ok(paid) if paid.currency == WON && paid.period == cash.period => Some(paid.value.abs()),
        Err(gap) if gap.status == Status::MissingItem && is_plainly_absent(report, concept) => Some(0.0),
        _ => None,
    }
}

fn paid(report: &Report, collection: &Collection, concept: Concept, span: Span) -> Option<f64> {
    let total = paid_so_far(report, collection, concept)?;
    let order = order(report)?;
    if span == Span::Year || order == 0 { return Some(total); }
    let before = collection.reports.values().find(|other| other.business_year == report.business_year && other.report_code == REPORT_CODES[order - 1])?;
    if before.statement.data.as_ref()?.basis != report.statement.data.as_ref()?.basis { return None; }
    Some(total - paid_so_far(before, collection, concept)?)
}

fn flow(report: &Report, collection: &Collection, concept: Concept, span: Span) -> Option<Amount> {
    won(match span { Span::Quarter => quarter(report, collection, concept), Span::Year => annual(report, collection, concept) })
}

fn owner_share(report: &Report, owners: Concept, whole: Concept) -> Concept {
    let Some(statement) = report.statement.data.as_ref() else { return owners; };
    let names_owners = statement.accounts.iter().any(|account| owners.matches(account));
    if statement.basis == Basis::OFS && !names_owners { whole } else { owners }
}

fn profit_concept(report: &Report) -> Concept { owner_share(report, Concept::OwnerProfit, Concept::Profit) }

fn title_of<'a>(report: &Report, collection: &'a Collection) -> Option<&'a str> {
    let receipt = report.statement.data.as_ref()?.accounts.first().map(|account| field(&account.fields, "rcept_no"))?;
    Some(filing_title(field(collection.disclosures.iter().find(|row| field(row, "rcept_no") == receipt)?, "report_nm")))
}

fn closing_day(title: &str) -> Option<KstDate> {
    KstDate::parse_yyyymmdd(&format!("{}01", reporting_month(title)?.replace('-', ""))).map(KstDate::last_of_month)
}

fn announced_on(report: &Report, collection: &Collection, announced: &[Announcement]) -> Option<api::KstDate> {
    if announces_monthly(announced) { return None; }
    let closed = closing_day(title_of(report, collection)?)?;
    let disclosed = first_disclosed_on(report, collection)?.0;
    first_announcements(announced).map(|one| one.announced_on).filter(|day| *day > closed && *day <= disclosed).min().map(api::KstDate)
}

pub(super) fn first_disclosed_on(report: &Report, collection: &Collection) -> Option<api::KstDate> {
    let title = title_of(report, collection)?;
    collection.disclosures.iter().filter(|row| filing_title(field(row, "report_nm")) == title).filter_map(|row| KstDate::parse_yyyymmdd(field(row, "rcept_dt"))).min().map(api::KstDate)
}

fn figures_of(report: &Report, collection: &Collection, announced: &[Announcement], span: Span) -> Option<CompanyFigures> {
    report.statement.data.as_ref()?;
    let quarter = u8::try_from(order(report)? + 1).ok()?;
    let value = |concept| flow(report, collection, concept, span).map(|amount| amount.value);
    Some(CompanyFigures {
        year: report.business_year,
        quarter: (span == Span::Quarter).then_some(quarter),
        announced_at: announced_on(report, collection, announced),
        disclosed_at: first_disclosed_on(report, collection),
        operating_cash_flow: value(Concept::OperatingCashFlow),
        capital_spending: paid(report, collection, Concept::CapitalSpending, span),
        dividends_paid: paid(report, collection, Concept::DividendsPaid, span),
        treasury_purchases: paid(report, collection, Concept::TreasuryPurchases, span),
        owner_profit: value(profit_concept(report)),
        owner_equity: won(amount(report, collection, owner_share(report, Concept::OwnerEquity, Concept::Equity), false)).map(|amount| amount.value),
    })
}

fn earnings_per_share(report: &Report) -> Option<f64> {
    let mut found = report.statement.data.as_ref()?.accounts.iter().filter(|account| Concept::EarningsPerShare.matches(account) && field(&account.fields, "currency") == WON).filter_map(|account| number(field(&account.fields, "thstrm_amount")));
    let each = found.next()?;
    (each.abs() >= LEAST_PRECISE_EARNINGS && found.all(|other| other == each)).then_some(each)
}

fn earning_shares(report: &Report, collection: &Collection) -> Option<(KstDate, f64)> {
    let profit = won(amount(report, collection, profit_concept(report), false))?;
    let shares = profit.value / earnings_per_share(report)?;
    let day = KstDate::parse_yyyymmdd(&end(&profit.period).replace('-', ""))?;
    (shares.is_finite() && shares >= 1.0).then(|| (day, shares.round()))
}

fn quarter_ending(day: KstDate, collection: &Collection) -> Option<(i32, u8)> {
    let (known, closed) = collection.reports.values().find_map(|report| Some((report, closing_day(title_of(report, collection)?)?)))?;
    let months = (day.year() - closed.year()) * 12 + i32::from(day.month()) - i32::from(closed.month());
    if months % 3 != 0 { return None; }
    let quarters = known.business_year * 4 + i32::try_from(order(known)?).ok()? + months / 3;
    Some((quarters.div_euclid(4), u8::try_from(quarters.rem_euclid(4) + 1).ok()?))
}

fn announced_profits(collection: &Collection, announced: &[Announcement]) -> Vec<AnnouncedProfit> {
    let mut found: BTreeMap<(i32, u8), (bool, AnnouncedProfit)> = BTreeMap::new();
    for one in announced {
        let Some(earnings) = one.earnings.filter(|earnings| earnings.covers_one_quarter()) else { continue; };
        let (Some(operating_profit), Some((year, quarter))) = (earnings.operating_profit, quarter_ending(earnings.ends_on, collection)) else { continue; };
        let known = found.get(&(year, quarter));
        if known.is_some_and(|(is_consolidated, _)| *is_consolidated && !one.is_consolidated) { continue; }
        let announced_at = known.map_or(api::KstDate(one.announced_on), |(_, first)| first.announced_at);
        found.insert((year, quarter), (one.is_consolidated, AnnouncedProfit { year, quarter, announced_at, operating_profit, receipt_no: one.receipt_no.clone() }));
    }
    found.into_values().map(|(_, profit)| profit).collect()
}

pub fn listed_shares(symbol: &str, listing: &[ScreenerListing]) -> Option<f64> {
    let company = symbol.get(..COMPANY_DIGITS)?;
    listing.iter().filter(|one| one.code.as_str().starts_with(company)).map(|one| one.listed_shares.map(|shares| shares.get() as f64)).reduce(|sum, shares| Some(sum? + shares?))?
}

pub fn company_figures(symbol: &str, snapshot: &ReadSnapshot, announced: &[Announcement]) -> CompanyFiguresPage {
    let collection = &snapshot.collection;
    let collect = |span: Span| {
        let mut rows: Vec<_> = collection.reports.values().filter(|report| span == Span::Quarter || report.report_code == "11011").filter_map(|report| figures_of(report, collection, announced, span)).collect();
        rows.sort_by_key(|row| (row.year, row.quarter));
        rows
    };
    CompanyFiguresPage {
        symbol: SymbolCode(symbol.into()),
        quarters: collect(Span::Quarter),
        years: collect(Span::Year),
        inventories: Vec::new(),
        announced_profits: announced_profits(collection, announced),
        filings: Vec::new(),
        restated: super::restated::restated_figures(collection),
        share_count: collection.reports.values().filter_map(|report| earning_shares(report, collection)).max_by_key(|(day, _)| *day).map(|(_, shares)| shares),
    }
}
