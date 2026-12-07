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

const KIS_KOSPI_COMMON: &[(&str, &str)] = &[
    ("0002", "002"), ("0003", "003"), ("0004", "004"),
    ("0005", "005"), ("0006", "006"), ("0007", "007"), ("0008", "008"), ("0009", "009"),
    ("0010", "010"), ("0011", "011"), ("0012", "012"), ("0013", "013"), ("0014", "014"),
    ("0015", "015"), ("0016", "016"), ("0017", "017"), ("0018", "018"), ("0019", "019"),
    ("0020", "020"), ("0021", "021"), ("0024", "024"), ("0025", "025"), ("0026", "026"),
    ("0027", "027"), ("0028", "028"), ("0029", "029"), ("0030", "030"),
    ("0163", "604"), ("0164", "605"),
];

const KIS_KOSDAQ_COMMON: &[(&str, &str)] = &[
    ("1002", "138"), ("1003", "139"), ("1004", "140"),
    ("1006", "103"), ("1009", "106"), ("1010", "107"), ("1011", "108"), ("1013", "110"),
    ("1014", "111"), ("1015", "141"), ("1019", "115"), ("1020", "116"), ("1021", "117"),
    ("1022", "118"), ("1023", "119"), ("1024", "120"), ("1025", "121"), ("1026", "122"),
    ("1027", "123"), ("1028", "124"), ("1029", "125"), ("1030", "126"), ("1031", "127"),
    ("1032", "128"), ("1033", "129"),
    ("1042", "142"), ("1043", "143"), ("1044", "144"), ("1045", "145"), ("1049", "151"),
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

pub fn kis_to_common_sector_code(market: Market, kis_code: &str) -> Option<&'static str> {
    let table = match market {
        Market::Kospi => KIS_KOSPI_COMMON,
        Market::Kosdaq => KIS_KOSDAQ_COMMON,
    };
    table.iter().find_map(|&(kis, common)| (kis == kis_code).then_some(common))
}

pub fn tracked_kis_sector_code(market: Market, kis_code: &str) -> Option<&'static str> {
    match kis_to_common_sector_code(market, kis_code) {
        Some(common) => is_tracked_sector(market, common).then_some(common),
        None => {
            warn_unknown_once(market, kis_code);
            None
        }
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

    #[test]
    fn kis_sector_table_covers_every_tracked_sector_uniquely_and_excludes_bundles() {
        for market in [Market::Kospi, Market::Kosdaq] {
            let table = match market {
                Market::Kospi => KIS_KOSPI_COMMON,
                Market::Kosdaq => KIS_KOSDAQ_COMMON,
            };
            let kis_keys: HashSet<&str> = table.iter().map(|&(k, _)| k).collect();
            let common_vals: HashSet<&str> = table.iter().map(|&(_, c)| c).collect();
            assert_eq!(kis_keys.len(), table.len());
            assert_eq!(common_vals.len(), table.len());
            for tracked in tracked_sector_codes(market) {
                let matches: Vec<&str> = table.iter().filter_map(|&(k, c)| (c == tracked).then_some(k)).collect();
                assert_eq!(matches.len(), 1, "{market:?} {tracked}: {matches:?}");
                assert_eq!(tracked_kis_sector_code(market, matches[0]), Some(tracked));
            }
            for &(kis, common) in table {
                let role = sector_role(market, common);
                assert!(role.is_some(), "{market:?} {kis} -> {common}");
                if role == Some(SectorRole::Bundle) {
                    assert_eq!(tracked_kis_sector_code(market, kis), None);
                }
            }
            assert_eq!(kis_to_common_sector_code(market, "9999"), None);
            assert_eq!(tracked_kis_sector_code(market, "9999"), None);
        }
        assert_eq!(tracked_kis_sector_code(Market::Kospi, "0013"), Some("013"));
        assert_eq!(tracked_kis_sector_code(Market::Kospi, "0024"), Some("024"));
        assert_eq!(tracked_kis_sector_code(Market::Kospi, "0027"), None);
        assert_eq!(tracked_kis_sector_code(Market::Kosdaq, "1028"), Some("124"));
        assert_eq!(tracked_kis_sector_code(Market::Kosdaq, "1033"), Some("129"));
        assert_eq!(tracked_kis_sector_code(Market::Kosdaq, "1015"), Some("141"));
        assert_eq!(tracked_kis_sector_code(Market::Kosdaq, "1009"), None);
    }
}
