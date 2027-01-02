use domain::KstDate;

use super::inventory::markup::tables;

const UNITS: [(&str, f64); 6] = [("조원", 1e12), ("십억원", 1e9), ("억원", 1e8), ("백만원", 1e6), ("천원", 1e3), ("원", 1.0)];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Earnings {
    pub starts_on: KstDate,
    pub ends_on: KstDate,
    pub operating_profit: Option<f64>,
}

impl Earnings {
    pub fn covers_one_quarter(&self) -> bool {
        self.ends_on == self.ends_on.last_of_month() && self.starts_on == self.ends_on.first_of_prev_month().first_of_prev_month()
    }
}

fn squeezed(text: &str) -> String { text.split_whitespace().collect() }

fn day(text: &str) -> Option<KstDate> { KstDate::parse_yyyymmdd(&text.replace('-', "")) }

fn unit(text: &str) -> Option<f64> {
    let (_, unit) = text.split_once("단위")?;
    let unit = unit.trim_start_matches(':');
    UNITS.into_iter().find(|(name, _)| unit.starts_with(name)).map(|(_, size)| size)
}

fn number(text: &str) -> Option<f64> {
    let digits = text.replace(',', "").replace(['△', '▲', '−'], "-");
    digits.parse::<f64>().ok().filter(|value| value.is_finite())
}

pub fn read_earnings(markup: &str) -> Option<Earnings> {
    let rows: Vec<Vec<String>> = tables(markup).into_iter().flatten().map(|row| row.iter().map(|cell| squeezed(cell)).collect()).collect();
    let (starts_on, ends_on) = rows.iter().rev().filter(|row| row.first().is_some_and(|name| name == "당기실적")).find_map(|row| {
        let mut days = row.iter().filter_map(|cell| day(cell));
        Some((days.next()?, days.next()?))
    })?;
    let size = rows.iter().rev().flatten().find_map(|cell| unit(cell));
    let written = rows.iter().rev().find(|row| row.first().is_some_and(|name| name == "영업이익") && row.get(1).is_some_and(|name| name == "당해실적")).and_then(|row| number(row.get(2)?));
    Some(Earnings { starts_on, ends_on, operating_profit: written.zip(size).map(|(value, size)| (value * size).round()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filing(ends_on: &str, unit: &str, profit: &str) -> String {
        format!(
            "<table><tr><td colspan='4'>실적기간</td></tr><tr><td><span>당기실적</span></td><td>2026-07-01</td><td>~</td><td>{ends_on}</td></tr><tr><td>전기실적</td><td>2026-04-01</td><td>~</td><td>2026-06-30</td></tr></table>
            <table><tr><td colspan='4'>1. 연결실적내용</td><td colspan='5'>단위 : {unit}, %</td></tr><tr><td colspan='2'>구분</td><td>당기실적</td><td>전기실적</td></tr>
            <tr><td rowspan='2'>매출액</td><td>당해실적</td><td>195.00</td><td>171.50</td></tr><tr><td>누계실적</td><td>500</td><td>-</td></tr>
            <tr><td rowspan='2'>영업이익</td><td>당해실적</td><td>{profit}</td><td>89.49</td></tr><tr><td>누계실적</td><td>254</td><td>-</td></tr></table>"
        )
    }

    #[test]
    fn the_quarter_profit_is_read_in_the_unit_the_company_wrote() {
        let read = |unit: &str, profit: &str| read_earnings(&filing("2026-09-30", unit, profit)).unwrap();
        assert_eq!(read("조원", "107.40").operating_profit, Some(107.4e12));
        assert_eq!(read("억원", "7,818").operating_profit, Some(781_800_000_000.0));
        assert_eq!(read("백만원", "-83,333").operating_profit, Some(-83_333_000_000.0));
        assert_eq!(read("백만원", "-").operating_profit, None);
        assert_eq!(read("USD", "12").operating_profit, None);
        assert!(read("조원", "107.40").covers_one_quarter());
    }

    #[test]
    fn a_corrected_filing_gives_the_corrected_profit() {
        let corrected = format!("{}{}", filing("2026-09-30", "백만원", "100,000"), filing("2026-09-30", "억원", "100"));
        assert_eq!(read_earnings(&corrected).unwrap().operating_profit, Some(10_000_000_000.0));
    }

    #[test]
    fn a_monthly_filing_is_not_a_quarter_and_another_document_is_not_earnings() {
        assert!(!read_earnings(&filing("2026-07-31", "백만원", "1")).unwrap().covers_one_quarter());
        assert_eq!(read_earnings("<table><tr><td>계약금액</td><td>1,000</td></tr></table>"), None);
    }
}
