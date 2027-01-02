use std::{collections::BTreeMap, num::NonZeroU64};

use domain::{KstDate, StockCode};
use server::financials::{announcements::Announcement, earnings::Earnings};
use server::api::{CompanyFigures, CompanyFiguresPage, Market};
use server::market_source::ScreenerListing;
use server::financials::{company_records::{ReadSnapshot, ReadState}, figures::{company_figures, listed_shares}, model::{Account, Basis, Collection, FactPeriod, Fetch, Report, Statement, Verification}};

const RECEIPT: &str = "20250331000001";

struct Row { id: &'static str, name: &'static str, section: &'static str, amount: f64 }

fn cash(id: &'static str, name: &'static str, amount: f64) -> Row { Row { id, name, section: "CF", amount } }

fn account(row: &Row, period: FactPeriod, currency: &str) -> Account {
    let fields = [("account_id", row.id.to_owned()), ("account_nm", row.name.to_owned()), ("sj_div", row.section.to_owned()), ("currency", currency.to_owned()), ("rcept_no", RECEIPT.to_owned()), ("thstrm_amount", row.amount.to_string())].into_iter().map(|(key, value)| (key.to_owned(), value)).collect::<BTreeMap<_, _>>();
    Account { fields, current_period: Verification::Verified { period, context_id: "context".into(), source_file: "statement.xbrl".into(), receipt: RECEIPT.into() }, cumulative_period: Verification::Unverified("amount_missing".into()) }
}

fn report(code: &str, end: &str, currency: &str, rows: &[Row]) -> Report {
    let quarter_start = match code { "11013" | "11011" => "2024-01-01", "11012" => "2024-04-01", _ => "2024-07-01" };
    let accounts = rows.iter().map(|row| {
        let period = match row.section {
            "BS" => FactPeriod::Instant { date: end.into() },
            "CF" => FactPeriod::Duration { start: "2024-01-01".into(), end: end.into() },
            _ => FactPeriod::Duration { start: quarter_start.into(), end: end.into() },
        };
        account(row, period, currency)
    }).collect();
    Report { statement_request: None, business_year: 2024, report_code: code.into(), statement: Fetch { data: Some(Statement { basis: Basis::CFS, accounts, source_failure: None, source_revision: 0 }), checked_at: Some(100), last_success_at: Some(100), ..Default::default() }, dividends: Fetch::default() }
}

struct Told { amount: f64, nine_months: Option<f64>, year_before: f64, nine_months_before: f64 }

fn income_report(year: i32, order: usize, told: Told) -> Report {
    let (code, close, started) = [("11013", "03-31", "01-01"), ("11012", "06-30", "04-01"), ("11014", "09-30", "07-01"), ("11011", "12-31", "01-01")][order];
    let text = |value: f64| value.to_string();
    let prior = if order == 3 { "frmtrm_amount" } else { "frmtrm_q_amount" };
    let fields = [("account_id", "dart_OperatingIncomeLoss".to_owned()), ("account_nm", "영업이익".to_owned()), ("sj_div", "IS".to_owned()), ("currency", "KRW".to_owned()), ("rcept_no", RECEIPT.to_owned()), ("thstrm_amount", text(told.amount)), ("thstrm_add_amount", told.nine_months.map_or(String::new(), text)), (prior, text(told.year_before)), ("frmtrm_add_amount", text(told.nine_months_before))].into_iter().map(|(key, value)| (key.to_owned(), value)).collect();
    let verified = |start: &str| Verification::Verified { period: FactPeriod::Duration { start: format!("{year}-{start}"), end: format!("{year}-{close}") }, context_id: "context".into(), source_file: "statement.xbrl".into(), receipt: RECEIPT.into() };
    let cumulative_period = if order == 3 { Verification::Unverified("amount_missing".into()) } else { verified("01-01") };
    let account = Account { fields, current_period: verified(started), cumulative_period };
    Report { business_year: year, statement: Fetch { data: Some(Statement { basis: Basis::CFS, accounts: vec![account], source_failure: None, source_revision: 0 }), checked_at: Some(100), last_success_at: Some(100), ..Default::default() }, ..report(code, "2024-03-31", "KRW", &[]) }
}

fn restated(reports: Vec<Report>) -> Vec<(i32, Option<u8>, Option<f64>)> {
    page(reports).restated.into_iter().map(|one| (one.year, one.quarter, one.value)).collect()
}

fn split_company(with_next_year: bool) -> Vec<Report> {
    let mut reports = vec![
        income_report(2024, 2, Told { amount: 30.0, nine_months: Some(90.0), year_before: 0.0, nine_months_before: 0.0 }),
        income_report(2024, 3, Told { amount: 120.0, nine_months: None, year_before: 0.0, nine_months_before: 0.0 }),
        income_report(2025, 2, Told { amount: 70.0, nine_months: Some(180.0), year_before: 30.0, nine_months_before: 90.0 }),
        income_report(2025, 3, Told { amount: 205.0, nine_months: None, year_before: 100.0, nine_months_before: 0.0 }),
    ];
    if with_next_year { reports.push(income_report(2026, 2, Told { amount: 64.0, nine_months: Some(190.0), year_before: 63.0, nine_months_before: 154.0 })); }
    reports
}

#[test]
fn a_later_report_corrects_the_quarters_it_tells_again() {
    assert_eq!(restated(split_company(true)), [(2024, None, Some(100.0)), (2025, Some(3), Some(63.0)), (2025, Some(4), Some(51.0))]);
}

#[test]
fn a_fourth_quarter_made_from_two_bases_is_unknown_until_the_nine_months_are_told_again() {
    assert_eq!(restated(split_company(false)), [(2024, None, Some(100.0)), (2025, Some(4), None)]);
}

#[test]
fn a_second_change_at_year_end_is_not_mixed_with_the_nine_months_of_the_first() {
    let reports = vec![
        income_report(2025, 2, Told { amount: 30.0, nine_months: Some(90.0), year_before: 0.0, nine_months_before: 0.0 }),
        income_report(2025, 3, Told { amount: 120.0, nine_months: None, year_before: 0.0, nine_months_before: 0.0 }),
        income_report(2026, 2, Told { amount: 35.0, nine_months: Some(95.0), year_before: 27.0, nine_months_before: 80.0 }),
        income_report(2026, 3, Told { amount: 70.0, nine_months: None, year_before: 60.0, nine_months_before: 0.0 }),
    ];
    assert_eq!(restated(reports), [(2025, Some(3), Some(27.0)), (2025, None, Some(60.0)), (2026, Some(4), None)]);
}

#[test]
fn a_report_that_tells_only_cumulative_amounts_does_not_correct_a_quarter() {
    let from_january = |year: i32, amount: f64, year_before: f64| {
        let mut report = income_report(year, 1, Told { amount, nine_months: Some(amount), year_before, nine_months_before: year_before });
        let account = &mut report.statement.data.as_mut().unwrap().accounts[0];
        account.current_period = account.cumulative_period.clone();
        report
    };
    let first = |year: i32, amount: f64, year_before: f64| income_report(year, 0, Told { amount, nine_months: Some(amount), year_before, nine_months_before: year_before });
    assert_eq!(restated(vec![first(2024, 100.0, 90.0), from_january(2024, 200.0, 180.0), first(2025, 150.0, 100.0), from_january(2025, 330.0, 200.0)]), []);
}

#[test]
fn numbers_told_the_same_way_again_are_not_corrections() {
    let reports = vec![income_report(2024, 2, Told { amount: 30.0, nine_months: Some(90.0), year_before: 0.0, nine_months_before: 0.0 }), income_report(2025, 2, Told { amount: 40.0, nine_months: Some(99.0), year_before: 30.1, nine_months_before: 90.0 })];
    assert_eq!(restated(reports), []);
}

#[test]
fn listed_shares_add_the_preferred_shares_of_the_same_company() {
    let listed = |code: &str, shares: u64| ScreenerListing { code: StockCode::parse(code).unwrap(), name: code.into(), listed_on: None, excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(shares) };
    let listing = [listed("005930", 100), listed("005935", 20), listed("000660", 7), listed("000665", 0)];
    assert_eq!((listed_shares("005930", &listing), listed_shares("005935", &listing)), (Some(120.0), Some(120.0)));
    assert_eq!((listed_shares("000660", &listing), listed_shares("035420", &listing)), (None, None));
}

fn page(reports: Vec<Report>) -> CompanyFiguresPage {
    let mut collection = Collection::default();
    collection.disclosures.push([("rcept_no".into(), RECEIPT.into()), ("rcept_dt".into(), "20250331".into())].into_iter().collect());
    for report in reports { collection.reports.insert(format!("{}/{}", report.business_year, report.report_code), report); }
    company_figures("005930", &ReadSnapshot { state: ReadState::Ready, security: None, collection, failure: None, reason: None }, &[])
}

fn first_quarter(extra: Vec<Row>) -> Report {
    let mut rows = vec![cash("ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동현금흐름", 100.0), cash("ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "유형자산의 취득", -40.0)];
    rows.extend(extra);
    report("11013", "2024-03-31", "KRW", &rows)
}

fn half_year(extra: Vec<Row>) -> Report {
    let mut rows = vec![cash("ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동현금흐름", 250.0), cash("ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "유형자산의 취득", 100.0)];
    rows.extend(extra);
    report("11012", "2024-06-30", "KRW", &rows)
}

fn second_quarter(page: &CompanyFiguresPage) -> &CompanyFigures { page.quarters.iter().find(|row| row.quarter == Some(2)).unwrap() }

#[test]
fn cumulative_cash_rows_become_quarters_whatever_sign_the_company_used() {
    let page = page(vec![first_quarter(vec![]), half_year(vec![])]);
    let quarter = second_quarter(&page);
    assert_eq!((quarter.operating_cash_flow, quarter.capital_spending), (Some(150.0), Some(60.0)));
    assert_eq!(quarter.disclosed_at.map(|day| day.0.to_string()).as_deref(), Some("2025-03-31"));
    assert!(page.years.is_empty());
}

#[test]
fn a_payment_with_no_row_is_zero_but_an_unrecognised_row_is_unknown() {
    let bought = |amount| cash("dart_AcquisitionOfTreasuryShares", "자기주식의 취득", amount);
    let first_time = page(vec![first_quarter(vec![]), half_year(vec![bought(-30.0)])]);
    assert_eq!(second_quarter(&first_time).treasury_purchases, Some(30.0));
    assert_eq!(second_quarter(&first_time).dividends_paid, Some(0.0));
    let unrecognised = page(vec![first_quarter(vec![cash("-표준계정코드 미사용-", "자기주식 취득", -5.0)]), half_year(vec![bought(-30.0)])]);
    assert_eq!(second_quarter(&unrecognised).treasury_purchases, None);
    let only_received = page(vec![first_quarter(vec![cash("ifrs-full_DividendsReceivedClassifiedAsOperatingActivities", "배당금 수취", 7.0)])]);
    assert_eq!(only_received.quarters[0].dividends_paid, Some(0.0));
    let only_sold = page(vec![first_quarter(vec![cash("dart_DispositionOfTreasuryShares", "자기주식의 처분", 7.0), cash("-표준계정코드 미사용-", "자기주식의 처분", 2.0)])]);
    assert_eq!(only_sold.quarters[0].treasury_purchases, Some(0.0));
    let bought_to_cancel = page(vec![first_quarter(vec![cash("-표준계정코드 미사용-", "소각 목적 자기주식의 취득", -50.0)])]);
    assert_eq!(bought_to_cancel.quarters[0].treasury_purchases, None);
}

#[test]
fn a_corrected_report_keeps_the_day_it_was_first_disclosed() {
    let filed = |receipt: &str, day: &str, title: &str| [("rcept_no".into(), receipt.into()), ("rcept_dt".into(), day.into()), ("report_nm".into(), title.into())].into_iter().collect();
    let mut collection = Collection { disclosures: vec![filed(RECEIPT, "20250331", "[기재정정]분기보고서 (2024.03)"), filed("20240515000001", "20240515", "분기보고서 (2024.03)"), filed("20240101000001", "20240101", "분기보고서 (2023.09)")], ..Default::default() };
    collection.reports.insert("2024/11013".into(), first_quarter(vec![]));
    let page = company_figures("005930", &ReadSnapshot { state: ReadState::Ready, security: None, collection, failure: None, reason: None }, &[]);
    assert_eq!(page.quarters[0].disclosed_at.map(|day| day.0.to_string()).as_deref(), Some("2024-05-15"));
}

#[test]
fn a_quarter_carries_the_day_its_earnings_were_first_announced() {
    let day = |text: &str| KstDate::parse_yyyymmdd(text).unwrap();
    let filed = |receipt: &str, day: &str, title: &str| [("rcept_no".into(), receipt.into()), ("rcept_dt".into(), day.into()), ("report_nm".into(), title.into())].into_iter().collect();
    let announced_at = |days: &[&str]| {
        let announced: Vec<_> = days.iter().map(|text| Announcement { receipt_no: (*text).into(), announced_on: day(text), is_consolidated: true, is_correction: false, earnings: None }).collect();
        let mut collection = Collection { disclosures: vec![filed(RECEIPT, "20240515", "분기보고서 (2024.03)")], ..Default::default() };
        collection.reports.insert("2024/11013".into(), first_quarter(vec![]));
        let page = company_figures("005930", &ReadSnapshot { state: ReadState::Ready, security: None, collection, failure: None, reason: None }, &announced);
        page.quarters[0].announced_at.map(|day| day.0.yyyymmdd())
    };
    assert_eq!(announced_at(&["20240109", "20240405", "20240430", "20240705"]).as_deref(), Some("20240405"));
    assert_eq!(announced_at(&["20240109", "20240705"]), None);
    let monthly = ["20240109", "20240208", "20240308", "20240408", "20240508", "20240610"];
    assert_eq!(announced_at(&monthly), None);
}

#[test]
fn separate_statements_use_the_whole_profit_and_equity() {
    let rows = || vec![Row { id: "ifrs-full_ProfitLoss", name: "당기순이익", section: "IS", amount: 10_000.0 }, Row { id: "ifrs-full_BasicEarningsLossPerShare", name: "기본주당이익", section: "IS", amount: 100.0 }, Row { id: "ifrs-full_Equity", name: "자본총계", section: "BS", amount: 70_000.0 }];
    let mut separate = first_quarter(rows());
    separate.statement.data.as_mut().unwrap().basis = Basis::OFS;
    let found = page(vec![separate]);
    assert_eq!((found.quarters[0].owner_profit, found.quarters[0].owner_equity, found.share_count), (Some(10_000.0), Some(70_000.0), Some(100.0)));
    let consolidated = page(vec![first_quarter(rows())]);
    assert_eq!((consolidated.quarters[0].owner_profit, consolidated.quarters[0].owner_equity, consolidated.share_count), (None, None, None));
}

#[test]
fn a_missing_earlier_report_leaves_the_quarter_unknown() {
    let page = page(vec![half_year(vec![])]);
    let quarter = second_quarter(&page);
    assert_eq!((quarter.operating_cash_flow, quarter.capital_spending), (None, None));
}

#[test]
fn shares_come_from_the_newest_profit_per_share() {
    let earned = |profit, each| vec![Row { id: "ifrs-full_ProfitLossAttributableToOwnersOfParent", name: "지배기업 소유주지분", section: "IS", amount: profit }, Row { id: "ifrs-full_BasicEarningsLossPerShare", name: "기본주당이익", section: "IS", amount: each }];
    let mut newest = half_year(earned(-30_000.0, -150.0));
    for account in &mut newest.statement.data.as_mut().unwrap().accounts {
        if account.fields["account_nm"] == "기본주당이익" { account.current_period = Verification::Unverified("matching_context_missing".into()); }
    }
    let found = page(vec![first_quarter(earned(10_000.0, 100.0)), newest]);
    assert_eq!(found.share_count, Some(200.0));
    assert_eq!(second_quarter(&found).owner_profit, Some(-30_000.0));
    let imprecise = page(vec![first_quarter(earned(10_000.0, 100.0)), half_year(earned(700.0, 3.0))]);
    assert_eq!(imprecise.share_count, Some(100.0));
}

#[test]
fn foreign_currency_statements_give_no_won_figures() {
    let page = page(vec![report("11013", "2024-03-31", "USD", &[cash("ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동현금흐름", 100.0)])]);
    assert_eq!((page.quarters[0].operating_cash_flow, page.quarters[0].dividends_paid), (None, None));
}

#[test]
fn an_announced_profit_is_placed_in_its_quarter_and_the_consolidated_one_wins() {
    let day = |text: &str| KstDate::parse_yyyymmdd(text).unwrap();
    let announced = |receipt: &str, on: &str, is_consolidated: bool, starts: &str, ends: &str, profit: f64| Announcement { receipt_no: receipt.into(), announced_on: day(on), is_consolidated, is_correction: receipt == "2", earnings: Some(Earnings { starts_on: day(starts), ends_on: day(ends), operating_profit: Some(profit) }) };
    let mut collection = Collection::default();
    collection.disclosures.push([("rcept_no".into(), RECEIPT.into()), ("rcept_dt".into(), "20240515".into()), ("report_nm".into(), "분기보고서 (2024.03)".into())].into_iter().collect());
    collection.reports.insert("2024/11013".into(), first_quarter(vec![]));
    let given = [
        announced("1", "20240705", true, "20240401", "20240630", 10.0),
        announced("2", "20240731", true, "20240401", "20240630", 11.0),
        announced("3", "20240731", false, "20240401", "20240630", 5.0),
        announced("4", "20240810", true, "20240701", "20240731", 1.0),
        announced("5", "20250108", true, "20241001", "20241231", 20.0),
    ];
    let page = company_figures("005930", &ReadSnapshot { state: ReadState::Ready, security: None, collection, failure: None, reason: None }, &given);
    let told: Vec<_> = page.announced_profits.iter().map(|one| (one.year, one.quarter, one.announced_at.0.yyyymmdd(), one.operating_profit, one.receipt_no.as_str())).collect();
    assert_eq!(told, [(2024, 2, "20240705".to_owned(), 11.0, "2"), (2024, 4, "20250108".to_owned(), 20.0, "5")]);
}
