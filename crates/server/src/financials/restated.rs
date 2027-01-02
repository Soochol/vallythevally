use crate::api::{FinancialMetric, KstDate, RestatedFigure};
use super::{calculate::{Amount, Concept, amount, annual, end, number, quarter}, client::field, figures::{first_disclosed_on, won}, model::{Collection, Report, REPORT_CODES}};

const METRICS: [(FinancialMetric, Concept); 2] = [(FinancialMetric::Revenue, Concept::Revenue), (FinancialMetric::OperatingIncome, Concept::OperatingIncome)];
const LEAST_CHANGE: f64 = 0.01;
const SAME_CHANGE: std::ops::RangeInclusive<f64> = 0.5..=3.0;
const YEAR_END: usize = 3;
const NINE_MONTHS: usize = 2;
const QUARTER_COLUMN: &str = "frmtrm_q_amount";
const CUMULATIVE_COLUMN: &str = "frmtrm_add_amount";
const ANNUAL_COLUMN: &str = "frmtrm_amount";

struct Reports<'a> { collection: &'a Collection, concept: Concept }

fn differs(told: f64, retold: f64) -> bool { (retold - told).abs() > told.abs() * LEAST_CHANGE }

fn is_one_year_apart(before: &Amount, after: &Amount) -> bool {
    let year = |amount: &Amount| end(&amount.period).get(..4).and_then(|text| text.parse::<i32>().ok());
    let month = |amount: &Amount| end(&amount.period).get(5..7).map(str::to_owned);
    before.basis == after.basis && month(before) == month(after) && year(before).zip(year(after)).is_some_and(|(before, after)| before + 1 == after)
}

impl<'a> Reports<'a> {
    fn report(&self, year: i32, order: usize) -> Option<&'a Report> {
        self.collection.reports.values().find(|report| report.business_year == year && report.report_code == REPORT_CODES[order])
    }

    fn told(&self, year: i32, order: usize, cumulative: bool) -> Option<Amount> {
        won(amount(self.report(year, order)?, self.collection, self.concept, cumulative))
    }

    fn told_quarter(&self, year: i32, order: usize) -> Option<Amount> {
        won(quarter(self.report(year, order)?, self.collection, self.concept))
    }

    fn told_year(&self, year: i32) -> Option<Amount> {
        won(annual(self.report(year, YEAR_END)?, self.collection, self.concept))
    }

    fn retold(&self, year: i32, order: usize, column: &str) -> Option<f64> {
        let accounts = &self.report(year + 1, order)?.statement.data.as_ref()?.accounts;
        let mut values = accounts.iter().filter(|account| self.concept.matches(account)).map(|account| number(field(&account.fields, column)));
        let first = values.next()??;
        values.all(|value| value == Some(first)).then_some(first)
    }

    fn retold_quarter(&self, year: i32, order: usize) -> Option<(Amount, f64)> {
        let (told, next) = (self.told_quarter(year, order)?, self.told_quarter(year + 1, order)?);
        let is_three_months = self.told(year + 1, order, false)?.period == next.period;
        (is_three_months && is_one_year_apart(&told, &next)).then_some(())?;
        Some((told, self.retold(year, order, QUARTER_COLUMN)?))
    }

    fn retold_nine_months(&self, year: i32) -> Option<(Amount, f64)> {
        let (told, next) = (self.told(year, NINE_MONTHS, true)?, self.told(year + 1, NINE_MONTHS, true)?);
        is_one_year_apart(&told, &next).then_some(())?;
        Some((told, self.retold(year, NINE_MONTHS, CUMULATIVE_COLUMN)?))
    }

    fn retold_year(&self, year: i32) -> Option<(Amount, f64)> {
        let (told, next) = (self.told_year(year)?, self.told_year(year + 1)?);
        is_one_year_apart(&told, &next).then_some(())?;
        Some((told, self.retold(year, YEAR_END, ANNUAL_COLUMN)?))
    }

    fn changed_at_year_end(&self, year: i32) -> bool {
        let change = |pair: Option<(Amount, f64)>| pair.filter(|(told, retold)| differs(told.value, *retold)).map(|(told, retold)| retold - told.value);
        let changes = METRICS.map(|(_, concept)| {
            let reports = Reports { concept, ..*self };
            (change(reports.retold_year(year - 1)), change(reports.retold_nine_months(year - 1)))
        });
        let has_second_change = changes.iter().any(|(whole, nine)| whole.zip(*nine).is_some_and(|(whole, nine)| !SAME_CHANGE.contains(&(whole / nine))));
        has_second_change || changes.iter().any(|(whole, _)| whole.is_some()) && changes.iter().all(|(_, nine)| nine.is_none())
    }

    fn fourth_quarter(&self, year: i32) -> Option<(Option<f64>, &'a Report)> {
        if let (Some((_, whole)), Some((_, nine))) = (self.retold_year(year), self.retold_nine_months(year)) && !self.changed_at_year_end(year + 1) {
            return Some((Some(whole - nine), self.report(year + 1, YEAR_END)?));
        }
        if !self.changed_at_year_end(year) { return None; }
        match self.retold_nine_months(year) {
            Some((_, nine)) => Some((Some(self.told_year(year)?.value - nine), self.report(year + 1, NINE_MONTHS)?)),
            None => Some((None, self.report(year, YEAR_END)?)),
        }
    }

    fn told_on(&self, report: &Report) -> Option<KstDate> { first_disclosed_on(report, self.collection) }

    fn of_year(&self, metric: FinancialMetric, year: i32) -> Vec<RestatedFigure> {
        let row = |quarter: Option<u8>, value: Option<f64>, report: &Report| Some(RestatedFigure { metric, year, quarter, value, disclosed_at: self.told_on(report)? });
        let mut rows = Vec::new();
        for (order, quarter) in (1..=3).enumerate() {
            if let Some((told, retold)) = self.retold_quarter(year, order) && differs(told.value, retold) {
                rows.extend(self.report(year + 1, order).and_then(|report| row(Some(quarter), Some(retold), report)));
            }
        }
        if let (Some(told), Some((value, report))) = (self.told_quarter(year, YEAR_END), self.fourth_quarter(year)) && value.is_none_or(|retold| differs(told.value, retold)) {
            rows.extend(row(Some(4), value, report));
        }
        if let Some((told, retold)) = self.retold_year(year) && differs(told.value, retold) {
            rows.extend(self.report(year + 1, YEAR_END).and_then(|report| row(None, Some(retold), report)));
        }
        rows
    }
}

pub(super) fn restated_figures(collection: &Collection) -> Vec<RestatedFigure> {
    let mut years: Vec<i32> = collection.reports.values().map(|report| report.business_year).collect();
    years.sort_unstable();
    years.dedup();
    METRICS.into_iter().flat_map(|(metric, concept)| {
        let reports = Reports { collection, concept };
        years.iter().flat_map(|year| reports.of_year(metric, *year)).collect::<Vec<_>>()
    }).collect()
}
