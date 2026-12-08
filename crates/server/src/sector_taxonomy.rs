use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use crate::api::Market;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SectorRole {
    Industry,
    PartOf(&'static str),
    Bundle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SectorEntry {
    pub market: Market,
    pub common: &'static str,
    pub kis: Option<&'static str>,
    pub role: SectorRole,
    pub name: &'static str,
}

const SECTOR_ENTRIES: &[SectorEntry] = &[
    SectorEntry { market: Market::Kospi, common: "005", kis: Some("0005"), role: SectorRole::Industry, name: "음식료/담배" },
    SectorEntry { market: Market::Kospi, common: "006", kis: Some("0006"), role: SectorRole::Industry, name: "섬유/의류" },
    SectorEntry { market: Market::Kospi, common: "007", kis: Some("0007"), role: SectorRole::Industry, name: "종이/목재" },
    SectorEntry { market: Market::Kospi, common: "008", kis: Some("0008"), role: SectorRole::Industry, name: "화학" },
    SectorEntry { market: Market::Kospi, common: "009", kis: Some("0009"), role: SectorRole::Industry, name: "제약" },
    SectorEntry { market: Market::Kospi, common: "010", kis: Some("0010"), role: SectorRole::Industry, name: "비금속" },
    SectorEntry { market: Market::Kospi, common: "011", kis: Some("0011"), role: SectorRole::Industry, name: "금속" },
    SectorEntry { market: Market::Kospi, common: "012", kis: Some("0012"), role: SectorRole::Industry, name: "기계/장비" },
    SectorEntry { market: Market::Kospi, common: "013", kis: Some("0013"), role: SectorRole::Industry, name: "전기/전자" },
    SectorEntry { market: Market::Kospi, common: "014", kis: Some("0014"), role: SectorRole::Industry, name: "의료/정밀기기" },
    SectorEntry { market: Market::Kospi, common: "015", kis: Some("0015"), role: SectorRole::Industry, name: "운송장비/부품" },
    SectorEntry { market: Market::Kospi, common: "016", kis: Some("0016"), role: SectorRole::Industry, name: "유통" },
    SectorEntry { market: Market::Kospi, common: "017", kis: Some("0017"), role: SectorRole::Industry, name: "전기/가스" },
    SectorEntry { market: Market::Kospi, common: "018", kis: Some("0018"), role: SectorRole::Industry, name: "건설" },
    SectorEntry { market: Market::Kospi, common: "019", kis: Some("0019"), role: SectorRole::Industry, name: "운송/창고" },
    SectorEntry { market: Market::Kospi, common: "020", kis: Some("0020"), role: SectorRole::Industry, name: "통신" },
    SectorEntry { market: Market::Kospi, common: "021", kis: Some("0021"), role: SectorRole::Industry, name: "금융" },
    SectorEntry { market: Market::Kospi, common: "026", kis: Some("0026"), role: SectorRole::Industry, name: "일반서비스" },
    SectorEntry { market: Market::Kospi, common: "028", kis: Some("0028"), role: SectorRole::Industry, name: "부동산" },
    SectorEntry { market: Market::Kospi, common: "029", kis: Some("0029"), role: SectorRole::Industry, name: "IT 서비스" },
    SectorEntry { market: Market::Kospi, common: "030", kis: Some("0030"), role: SectorRole::Industry, name: "오락/문화" },
    SectorEntry { market: Market::Kospi, common: "024", kis: Some("0024"), role: SectorRole::PartOf("021"), name: "증권" },
    SectorEntry { market: Market::Kospi, common: "025", kis: Some("0025"), role: SectorRole::PartOf("021"), name: "보험" },
    SectorEntry { market: Market::Kospi, common: "002", kis: Some("0002"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kospi, common: "003", kis: Some("0003"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kospi, common: "004", kis: Some("0004"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kospi, common: "027", kis: Some("0027"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kospi, common: "604", kis: Some("0163"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kospi, common: "605", kis: Some("0164"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "103", kis: Some("1006"), role: SectorRole::Industry, name: "일반서비스" },
    SectorEntry { market: Market::Kosdaq, common: "107", kis: Some("1010"), role: SectorRole::Industry, name: "건설" },
    SectorEntry { market: Market::Kosdaq, common: "108", kis: Some("1011"), role: SectorRole::Industry, name: "유통" },
    SectorEntry { market: Market::Kosdaq, common: "110", kis: Some("1013"), role: SectorRole::Industry, name: "운송/창고" },
    SectorEntry { market: Market::Kosdaq, common: "111", kis: Some("1014"), role: SectorRole::Industry, name: "금융" },
    SectorEntry { market: Market::Kosdaq, common: "115", kis: Some("1019"), role: SectorRole::Industry, name: "음식료/담배" },
    SectorEntry { market: Market::Kosdaq, common: "116", kis: Some("1020"), role: SectorRole::Industry, name: "섬유/의류" },
    SectorEntry { market: Market::Kosdaq, common: "117", kis: Some("1021"), role: SectorRole::Industry, name: "종이/목재" },
    SectorEntry { market: Market::Kosdaq, common: "118", kis: Some("1022"), role: SectorRole::Industry, name: "출판/매체복제" },
    SectorEntry { market: Market::Kosdaq, common: "119", kis: Some("1023"), role: SectorRole::Industry, name: "화학" },
    SectorEntry { market: Market::Kosdaq, common: "120", kis: Some("1024"), role: SectorRole::Industry, name: "제약" },
    SectorEntry { market: Market::Kosdaq, common: "121", kis: Some("1025"), role: SectorRole::Industry, name: "비금속" },
    SectorEntry { market: Market::Kosdaq, common: "122", kis: Some("1026"), role: SectorRole::Industry, name: "금속" },
    SectorEntry { market: Market::Kosdaq, common: "123", kis: Some("1027"), role: SectorRole::Industry, name: "기계/장비" },
    SectorEntry { market: Market::Kosdaq, common: "124", kis: Some("1028"), role: SectorRole::Industry, name: "전기/전자" },
    SectorEntry { market: Market::Kosdaq, common: "125", kis: Some("1029"), role: SectorRole::Industry, name: "의료/정밀기기" },
    SectorEntry { market: Market::Kosdaq, common: "126", kis: Some("1030"), role: SectorRole::Industry, name: "운송장비/부품" },
    SectorEntry { market: Market::Kosdaq, common: "127", kis: Some("1031"), role: SectorRole::Industry, name: "기타제조" },
    SectorEntry { market: Market::Kosdaq, common: "128", kis: Some("1032"), role: SectorRole::Industry, name: "통신" },
    SectorEntry { market: Market::Kosdaq, common: "129", kis: Some("1033"), role: SectorRole::Industry, name: "IT 서비스" },
    SectorEntry { market: Market::Kosdaq, common: "141", kis: Some("1015"), role: SectorRole::Industry, name: "오락/문화" },
    SectorEntry { market: Market::Kosdaq, common: "106", kis: Some("1009"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "138", kis: Some("1002"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "139", kis: Some("1003"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "140", kis: Some("1004"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "142", kis: Some("1042"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "143", kis: Some("1043"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "144", kis: Some("1044"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "145", kis: Some("1045"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "150", kis: None, role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "151", kis: Some("1049"), role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "160", kis: None, role: SectorRole::Bundle, name: "" },
    SectorEntry { market: Market::Kosdaq, common: "165", kis: None, role: SectorRole::Bundle, name: "" },
];

fn entry_by_common(market: Market, code: &str) -> Option<&'static SectorEntry> {
    SECTOR_ENTRIES.iter().find(|entry| entry.market == market && entry.common == code)
}

fn entry_by_kis(market: Market, kis_code: &str) -> Option<&'static SectorEntry> {
    SECTOR_ENTRIES.iter().find(|entry| entry.market == market && entry.kis == Some(kis_code))
}

pub fn sector_role(market: Market, code: &str) -> Option<SectorRole> {
    entry_by_common(market, code).map(|entry| entry.role)
}

pub fn sector_name(market: Market, code: &str) -> Option<&'static str> {
    entry_by_common(market, code)
        .filter(|entry| !entry.name.is_empty())
        .map(|entry| entry.name)
}

pub fn tracked_sector_codes(market: Market) -> impl Iterator<Item = &'static str> {
    SECTOR_ENTRIES
        .iter()
        .filter(move |entry| entry.market == market && matches!(entry.role, SectorRole::Industry | SectorRole::PartOf(_)))
        .map(|entry| entry.common)
}

pub(crate) fn warn_unknown_once(market: Market, code: &str) {
    static WARNED: OnceLock<Mutex<HashSet<(Market, String)>>> = OnceLock::new();
    let seen = WARNED.get_or_init(|| Mutex::new(HashSet::new()));
    let mut guard = seen.lock().unwrap_or_else(|e| e.into_inner());
    if guard.insert((market, code.to_owned())) {
        tracing::warn!(?market, code, "업종 분류 표에 없는 지수 코드를 제외했습니다");
    }
}

pub fn kis_to_common_sector_code(market: Market, kis_code: &str) -> Option<&'static str> {
    entry_by_kis(market, kis_code).map(|entry| entry.common)
}

pub fn tracked_kis_sector_code(market: Market, kis_code: &str) -> Option<&'static str> {
    match entry_by_kis(market, kis_code) {
        Some(entry) => matches!(entry.role, SectorRole::Industry | SectorRole::PartOf(_)).then_some(entry.common),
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
    fn single_table_has_unique_codes_names_and_kis_mappings() {
        for market in [Market::Kospi, Market::Kosdaq] {
            let entries: Vec<&SectorEntry> = SECTOR_ENTRIES.iter().filter(|entry| entry.market == market).collect();
            let common_set: HashSet<&str> = entries.iter().map(|entry| entry.common).collect();
            assert_eq!(common_set.len(), entries.len());
            let kis_entries: Vec<&str> = entries.iter().filter_map(|entry| entry.kis).collect();
            let kis_set: HashSet<&str> = kis_entries.iter().copied().collect();
            assert_eq!(kis_set.len(), kis_entries.len());

            for entry in &entries {
                match entry.role {
                    SectorRole::Industry | SectorRole::PartOf(_) => {
                        let kis = entry.kis.expect("tracked sector must define a KIS code");
                        assert_eq!(tracked_kis_sector_code(market, kis), Some(entry.common));
                        assert_eq!(kis_to_common_sector_code(market, kis), Some(entry.common));
                        assert_eq!(sector_name(market, entry.common), Some(entry.name));
                        assert!(!entry.name.is_empty());
                    }
                    SectorRole::Bundle => {
                        if let Some(kis) = entry.kis {
                            assert_eq!(tracked_kis_sector_code(market, kis), None);
                            assert_eq!(kis_to_common_sector_code(market, kis), Some(entry.common));
                        }
                    }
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
        assert_eq!(sector_name(Market::Kospi, "013"), Some("전기/전자"));
        assert_eq!(sector_name(Market::Kosdaq, "129"), Some("IT 서비스"));
    }
}
