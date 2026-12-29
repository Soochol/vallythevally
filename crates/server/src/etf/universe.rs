use std::collections::HashMap;

use domain::{StockCode, Symbol, SymbolKind};

use super::catalog::{CollectedFund, Fund};
use super::EtfStyle;
use crate::symbols::Directory;

const ENTER_STOCK_BPS: u32 = 8_000;
const STAY_STOCK_BPS: u32 = 7_000;
const LEVERAGED: [&str; 4] = ["레버리지", "인버스", "2X", "곱버스"];
const NOT_STOCK_PICKING: [&str; 7] = ["채권", "혼합", "TDF", "TRF", "자산배분", "금리", "머니마켓"];
const ACTIVE: &str = "액티브";
const COVERED_CALL: &str = "커버드콜";
const ISSUERS_ABSENT_FROM_SNAPSHOT: [(&str, &str); 2] = [("KIWOOM", "키움투자자산운용"), ("아이엠에셋", "아이엠에셋자산운용")];

pub(super) fn stays_domestic(was_domestic: bool, fund: &CollectedFund) -> bool {
    let stock_bps: u32 = fund.holdings.iter().map(|holding| holding.weight_bps).sum();
    stock_bps >= if was_domestic { STAY_STOCK_BPS } else { ENTER_STOCK_BPS }
}

pub(super) fn is_stock_fund_name(name: &str) -> bool {
    !LEVERAGED.iter().chain(&NOT_STOCK_PICKING).any(|word| name.contains(word))
}

pub(super) fn style_of(name: &str) -> EtfStyle {
    if name.contains(ACTIVE) { EtfStyle::Active } else { EtfStyle::Passive }
}

pub(super) fn picks_stocks(fund: &Fund) -> bool {
    fund.style == EtfStyle::Active && !fund.name.contains(COVERED_CALL)
}

fn brand_of(name: &str) -> &str {
    let first = name.split_whitespace().next().unwrap_or(name);
    if first.starts_with("DAISHIN") { "DAISHIN" } else { first }
}

pub(super) struct Issuers(HashMap<String, String>);

impl Issuers {
    pub(super) fn known_from(funds: &[Fund]) -> Issuers {
        let absent = ISSUERS_ABSENT_FROM_SNAPSHOT.iter().map(|(brand, issuer)| ((*brand).to_owned(), (*issuer).to_owned()));
        Issuers(absent.chain(funds.iter().map(|fund| (brand_of(&fund.name).to_owned(), fund.issuer.clone()))).collect())
    }

    pub(super) fn of(&self, name: &str) -> String {
        let brand = brand_of(name);
        self.0.get(brand).cloned().unwrap_or_else(|| brand.to_owned())
    }
}

pub(super) fn listed_etfs(listing: &Directory) -> HashMap<StockCode, &str> {
    listing
        .all()
        .filter(|info| info.kind == SymbolKind::Etf)
        .filter_map(|info| match info.symbol {
            Symbol::Stock(code) => Some((code, info.name.as_str())),
            Symbol::Index(_) => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::etf::catalog::CollectedHolding;

    fn holding_stocks(weight_bps: u32) -> CollectedFund {
        CollectedFund { as_of: KstDate::new(2026, 11, 19).unwrap(), holdings: vec![CollectedHolding { code: StockCode::parse("005930").unwrap(), name: "삼성전자".into(), weight_bps }] }
    }

    #[test]
    fn a_fund_enters_at_eighty_percent_and_leaves_below_seventy() {
        assert!(stays_domestic(false, &holding_stocks(8_000)));
        assert!(!stays_domestic(false, &holding_stocks(7_999)));
        assert!(stays_domestic(true, &holding_stocks(7_000)));
        assert!(!stays_domestic(true, &holding_stocks(6_999)));
    }

    #[test]
    fn names_tell_stock_funds_from_leveraged_and_mixed_ones() {
        for name in ["KODEX 200", "TIGER 200타겟위클리커버드콜", "PLUS K리츠", "RISE AI전력인프라"] {
            assert!(is_stock_fund_name(name), "{name}");
        }
        for name in ["KODEX 레버리지", "KODEX 200선물인버스2X", "1Q 코스닥150채권혼합50액티브", "KODEX 코리아TDF2065액티브 적격", "RISE 글로벌자산배분액티브"] {
            assert!(!is_stock_fund_name(name), "{name}");
        }
    }
}
