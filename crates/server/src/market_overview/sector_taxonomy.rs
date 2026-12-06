use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use super::dto::{MarketOverviewPart, MarketOverviewSector, MarketOverviewSectorFlow, MarketOverviewSectorsCard};
use crate::api::Market;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SectorRole {
    Industry,
    PartOf(&'static str),
    Bundle,
}

const KOSPI_INDUSTRIES: &[&str] = &[
    "005", "006", "007", "008", "009", "010", "011", "012", "013", "014", "015",
    "016", "017", "018", "019", "020", "021", "026", "028", "029", "030",
];
const KOSPI_PARTS: &[(&str, &str)] = &[("024", "021"), ("025", "021")];
const KOSPI_BUNDLES: &[&str] = &["002", "003", "004", "027", "604", "605"];

const KOSDAQ_INDUSTRIES: &[&str] = &[
    "103", "107", "108", "110", "111", "115", "116", "117", "118", "119", "120",
    "121", "122", "123", "124", "125", "126", "127", "128", "129", "141",
];
const KOSDAQ_BUNDLES: &[&str] = &[
    "106", "138", "139", "140", "142", "143", "144", "145", "150", "151", "160", "165",
];

pub fn sector_role(market: Market, code: &str) -> Option<SectorRole> {
    match market {
        Market::Kospi => {
            if KOSPI_INDUSTRIES.contains(&code) {
                return Some(SectorRole::Industry);
            }
            if let Some(&(_, parent)) = KOSPI_PARTS.iter().find(|&&(child, _)| child == code) {
                return Some(SectorRole::PartOf(parent));
            }
            if KOSPI_BUNDLES.contains(&code) {
                return Some(SectorRole::Bundle);
            }
            None
        }
        Market::Kosdaq => {
            if KOSDAQ_INDUSTRIES.contains(&code) {
                return Some(SectorRole::Industry);
            }
            if KOSDAQ_BUNDLES.contains(&code) {
                return Some(SectorRole::Bundle);
            }
            None
        }
    }
}

pub fn tracked_sector_codes(market: Market) -> impl Iterator<Item = &'static str> {
    let (industries, parts): (&[&str], &[(&str, &str)]) = match market {
        Market::Kospi => (KOSPI_INDUSTRIES, KOSPI_PARTS),
        Market::Kosdaq => (KOSDAQ_INDUSTRIES, &[]),
    };
    industries.iter().copied().chain(parts.iter().map(|&(child, _)| child))
}

fn warn_unknown_once(market: Market, code: &str) {
    static WARNED: OnceLock<Mutex<HashSet<(Market, String)>>> = OnceLock::new();
    let seen = WARNED.get_or_init(|| Mutex::new(HashSet::new()));
    let mut guard = seen.lock().unwrap_or_else(|e| e.into_inner());
    if guard.insert((market, code.to_owned())) {
        tracing::warn!(?market, code, "업종 분류 표에 없는 지수 코드를 제외했습니다");
    }
}

pub fn is_tracked_sector(market: Market, code: &str) -> bool {
    match sector_role(market, code) {
        Some(SectorRole::Industry | SectorRole::PartOf(_)) => true,
        Some(SectorRole::Bundle) => false,
        None => {
            warn_unknown_once(market, code);
            false
        }
    }
}

pub fn filter_sectors(market: Market, rows: Vec<MarketOverviewSector>) -> Vec<MarketOverviewSector> {
    rows.into_iter()
        .filter_map(|mut row| match sector_role(market, &row.code) {
            Some(SectorRole::Industry) => {
                row.part_of = None;
                Some(row)
            }
            Some(SectorRole::PartOf(parent)) => {
                row.part_of = Some(parent.to_owned());
                Some(row)
            }
            Some(SectorRole::Bundle) => None,
            None => {
                warn_unknown_once(market, &row.code);
                None
            }
        })
        .collect()
}

pub fn filter_sector_flows(market: Market, rows: Vec<MarketOverviewSectorFlow>) -> Vec<MarketOverviewSectorFlow> {
    rows.into_iter()
        .filter(|row| row.whole_market || is_tracked_sector(market, &row.code))
        .collect()
}

pub fn filter_sectors_card(mut card: MarketOverviewSectorsCard) -> MarketOverviewSectorsCard {
    let market = card.context.market;
    if let MarketOverviewPart::Ok { value } = &mut card.sectors {
        *value = filter_sectors(market, std::mem::take(value));
    }
    if let MarketOverviewPart::Ok { value } = &mut card.flows {
        *value = filter_sector_flows(market, std::mem::take(value));
    }
    card
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn taxonomy_counts_and_disjoint_roles_match_spec() {
        assert_eq!(tracked_sector_codes(Market::Kospi).count(), 23);
        assert_eq!(tracked_sector_codes(Market::Kosdaq).count(), 21);
        assert_eq!(sector_role(Market::Kospi, "021"), Some(SectorRole::Industry));
        assert_eq!(sector_role(Market::Kospi, "024"), Some(SectorRole::PartOf("021")));
        assert_eq!(sector_role(Market::Kospi, "025"), Some(SectorRole::PartOf("021")));
        assert_eq!(sector_role(Market::Kospi, "027"), Some(SectorRole::Bundle));
        assert_eq!(sector_role(Market::Kosdaq, "106"), Some(SectorRole::Bundle));
        assert_eq!(sector_role(Market::Kosdaq, "129"), Some(SectorRole::Industry));
        assert_eq!(sector_role(Market::Kospi, "999"), None);
        assert_eq!(sector_role(Market::Kosdaq, "013"), None);
    }
}
