use std::collections::BTreeMap;
use std::path::Path;

use server::financials::model::{Account, Basis, Collection, Company, Dividend, FactPeriod, Fetch, REPORT_CODES, Report, Security, Statement, Verification};
use server::financials::store::testing::open_without_fsync;

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const FIRST_YEAR: i32 = 2015;
pub const LAST_YEAR: i32 = 2026;
pub const ACCOUNTS_PER_STATEMENT: usize = 200;
const PUBLISHED_REPORTS_IN_LAST_YEAR: usize = 3;
const DATABASE: &str = "financials.db";
const CORP: &str = "00126380";
const ROUTE_PREFIXES: [&str; 3] = ["/api/symbols/{code}/financials", "/api/symbols/{code}/company-figures", "/api/symbols/{code}/financial-source"];
const CONCEPTS: [(&str, &str, bool); 7] = [
    ("IS", "ifrs-full_Revenue", false),
    ("IS", "dart_OperatingIncomeLoss", false),
    ("IS", "ifrs-full_ProfitLossAttributableToOwnersOfParent", false),
    ("CF", "ifrs-full_CashFlowsFromUsedInInvestingActivities", false),
    ("BS", "ifrs-full_Liabilities", true),
    ("BS", "ifrs-full_Equity", true),
    ("BS", "ifrs-full_EquityAttributableToOwnersOfParent", true),
];

pub fn build(dir: &Path) {
    let path = dir.join(DATABASE);
    std::thread::spawn(move || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(write(&path))).join().unwrap();
}

async fn write(path: &Path) {
    let store = open_without_fsync(path).await.unwrap();
    let security = Security {
        stock_code: market::CHART_CODE.into(),
        company: Company { corp_code: CORP.into(), name: "삼성전자".into(), fiscal_month: Some(12) },
        share_class: Some("보통주".into()),
        share_class_reason: None,
        evidence: "합성".into(),
    };
    store.save_security(&security).await.unwrap();
    store.save(CORP, &collection()).await.unwrap();
    store.close().await;
}

fn collection() -> Collection {
    let mut collection = Collection { last_checked_at: Some(1_793_000_000), last_attempt_at: Some(1_793_000_000), ..Collection::default() };
    for year in FIRST_YEAR..=LAST_YEAR {
        let published = if year == LAST_YEAR { PUBLISHED_REPORTS_IN_LAST_YEAR } else { REPORT_CODES.len() };
        for (quarter, code) in REPORT_CODES.iter().take(published).enumerate() {
            let receipt = format!("{year}{:02}15{:06}", quarter * 3 + 5, year);
            collection.disclosures.push(BTreeMap::from([("rcept_no".into(), receipt.clone()), ("rcept_dt".into(), receipt[..8].into()), ("report_nm".into(), format!("사업보고서 ({year}.{:02})", quarter * 3 + 3))]));
            collection.reports.insert(format!("{year}/{code}"), report(year, quarter, code, &receipt));
        }
    }
    collection
}

fn fetched<T>(data: T) -> Fetch<T> {
    Fetch { data: Some(data), checked_at: Some(1_793_000_000), last_success_at: Some(1_793_000_000), ..Fetch::default() }
}

fn report(year: i32, quarter: usize, code: &str, receipt: &str) -> Report {
    let end = format!("{year}-{}", ["03-31", "06-30", "09-30", "12-31"][quarter]);
    let start = format!("{year}-01-01");
    let accounts = (0..ACCOUNTS_PER_STATEMENT)
        .map(|index| {
            let (section, id, instant) = CONCEPTS.get(index).map_or_else(|| ("BS", format!("dart_Synthetic{index}"), true), |(section, id, instant)| (*section, (*id).to_owned(), *instant));
            let amount = (1_000_000_000_i64 * (quarter as i64 + 1) + index as i64 + i64::from(year)).to_string();
            let fields = BTreeMap::from([
                ("sj_div".into(), section.into()),
                ("account_id".into(), id),
                ("account_nm".into(), format!("가상 계정 {index}")),
                ("rcept_no".into(), receipt.into()),
                ("currency".into(), "KRW".into()),
                ("thstrm_amount".into(), amount.clone()),
                ("thstrm_add_amount".into(), amount),
            ]);
            let period = if instant { FactPeriod::Instant { date: end.clone() } } else { FactPeriod::Duration { start: start.clone(), end: end.clone() } };
            let verified = Verification::Verified { period, context_id: format!("c{index}"), source_file: "statement.xbrl".into(), receipt: receipt.into() };
            Account { fields, current_period: verified.clone(), cumulative_period: verified }
        })
        .collect();
    let dividends = if code == "11011" {
        fetched(vec![Dividend {
            settlement_date: Some(end.clone()),
            period_reason: None,
            fields: BTreeMap::from([("se".into(), "주당 현금배당금(원)".into()), ("thstrm".into(), "1,444".into()), ("rcept_no".into(), receipt.into())]),
            share_class: Some("보통주".into()),
            share_class_reason: None,
        }])
    } else {
        Fetch::default()
    };
    Report { business_year: year, report_code: code.into(), statement: fetched(Statement { basis: Basis::CFS, accounts, source_failure: None, source_revision: 0 }), statement_request: None, dividends }
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if ROUTE_PREFIXES.iter().any(|prefix| read.route.starts_with(prefix)) {
        launch.overrides.push(("VALLY_FINANCIAL_DB_PATH", seed.join(DATABASE).into_os_string()));
    }
}
