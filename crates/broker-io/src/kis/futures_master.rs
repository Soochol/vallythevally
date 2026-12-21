use std::collections::BTreeMap;
use std::fmt;

use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use futures::future::BoxFuture;

use super::master::{UnpackError, build_master_http_client, fetch_master_archive, unpack_mst_archive};

pub const INDEX_FUTURES_MASTER_ARCHIVE_PATH: &str = "/common/master/fo_idx_code_mts.mst.zip";
pub const NIGHT_ROLLOVER_TIME: TimeOfDay = match TimeOfDay::hms(18, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};

const REQUIRED_COLUMNS: usize = 9;
const PRODUCT_KIND_INDEX_FUTURES: &str = "1";
const KOSPI200_UNDERLYING_CODE: &str = "2001";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FuturesContract {
    pub code: String,
    pub name: String,
    pub year: i32,
    pub month: u8,
    pub expiry: KstDate,
}

impl FuturesContract {
    pub fn month_yyyymm(&self) -> String {
        format!("{:04}{:02}", self.year, self.month)
    }
}

pub fn second_thursday(year: i32, month: u8) -> Option<KstDate> {
    let first = KstDate::new(year, month, 1)?;
    let offset = (Weekday::Thu.days_from_monday() - first.weekday().days_from_monday()).rem_euclid(7);
    let day = u8::try_from(1 + offset + 7).ok()?;
    KstDate::new(year, month, day)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FuturesMasterError {
    Download(String),
    Archive,
    Encoding,
    Empty,
}

impl fmt::Display for FuturesMasterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FuturesMasterError::Download(why) => write!(f, "한투 지수선물 마스터를 받지 못했습니다: {why}"),
            FuturesMasterError::Archive => write!(f, "한투 지수선물 마스터 압축 파일을 열지 못했습니다"),
            FuturesMasterError::Encoding => write!(f, "한투 지수선물 마스터가 cp949 글자가 아닙니다"),
            FuturesMasterError::Empty => write!(f, "한투 지수선물 마스터에 코스피200 선물 종목이 없습니다"),
        }
    }
}

impl std::error::Error for FuturesMasterError {}

pub trait FuturesMasterDownload: Send + Sync + 'static {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>>;
}

pub struct HttpFuturesMasterDownload {
    client: reqwest::Client,
    base_url: String,
}

impl HttpFuturesMasterDownload {
    pub fn new(base_url: String) -> Result<Self, reqwest::Error> {
        let client = build_master_http_client()?;
        Ok(HttpFuturesMasterDownload { client, base_url })
    }
}

impl FuturesMasterDownload for HttpFuturesMasterDownload {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
        let client = self.client.clone();
        let url = format!("{}{INDEX_FUTURES_MASTER_ARCHIVE_PATH}", self.base_url.trim_end_matches('/'));
        Box::pin(async move {
            fetch_master_archive(&client, &url).await.map_err(FuturesMasterError::Download)
        })
    }
}

pub async fn load_kospi200_futures_master(download: &dyn FuturesMasterDownload) -> Result<Vec<FuturesContract>, FuturesMasterError> {
    let archive = download.download_index_futures_master().await?;
    let text = unpack_mst_archive(&archive).map_err(|err| match err {
        UnpackError::Archive => FuturesMasterError::Archive,
        UnpackError::Encoding => FuturesMasterError::Encoding,
    })?;
    parse_kospi200_futures_master(&text)
}

fn contains_mini(text: &str) -> bool {
    text.contains("미니") || text.to_ascii_uppercase().contains("MINI")
}

fn is_kospi200_underlying(code: &str, underlying_code: &str, underlying_name: &str) -> bool {
    underlying_code == KOSPI200_UNDERLYING_CODE
        || underlying_name.contains("코스피200")
        || underlying_name.to_ascii_uppercase().contains("KOSPI200")
        || code.starts_with("101")
        || code.starts_with("A01")
}

fn extract_quarterly_yyyymm(name: &str) -> Option<(i32, u8)> {
    let bytes = name.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i - start != 6 {
            continue;
        }
        let token = &name[start..i];
        let year: i32 = token[0..4].parse().ok()?;
        let month: u8 = token[4..6].parse().ok()?;
        if matches!(month, 3 | 6 | 9 | 12) && second_thursday(year, month).is_some() {
            return Some((year, month));
        }
    }
    None
}

pub fn parse_kospi200_futures_master(text: &str) -> Result<Vec<FuturesContract>, FuturesMasterError> {
    let mut contracts: BTreeMap<(i32, u8), FuturesContract> = BTreeMap::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let cols: Vec<&str> = line.split('|').collect();
        if cols.len() < REQUIRED_COLUMNS {
            continue;
        }
        if cols[0].trim() != PRODUCT_KIND_INDEX_FUTURES {
            continue;
        }
        let code = cols[1].trim();
        if code.is_empty() {
            continue;
        }
        let name = cols[3].trim();
        if name.contains('-') || name.contains("스프레드") {
            continue;
        }
        let underlying_code = cols[7].trim();
        let underlying_name = cols[8].trim();
        if contains_mini(name) || contains_mini(underlying_name) {
            continue;
        }
        if !is_kospi200_underlying(code, underlying_code, underlying_name) {
            continue;
        }
        let Some((year, month)) = extract_quarterly_yyyymm(name) else {
            continue;
        };
        let Some(expiry) = second_thursday(year, month) else {
            continue;
        };
        contracts.entry((year, month)).or_insert_with(|| FuturesContract {
            code: code.to_owned(),
            name: name.to_owned(),
            year,
            month,
            expiry,
        });
    }
    if contracts.is_empty() {
        return Err(FuturesMasterError::Empty);
    }
    Ok(contracts.into_values().collect())
}

pub fn select_near_month(contracts: &[FuturesContract], day: KstDate) -> Option<&FuturesContract> {
    contracts.iter().filter(|contract| contract.expiry >= day).min_by_key(|contract| (contract.year, contract.month))
}

pub fn futures_contract_day(at: KstTime) -> KstDate {
    if at.kst_time_of_day() >= NIGHT_ROLLOVER_TIME {
        at.kst_date().add_days(1)
    } else {
        at.kst_date()
    }
}

pub fn select_contract_at(contracts: &[FuturesContract], at: KstTime) -> Option<&FuturesContract> {
    select_near_month(contracts, futures_contract_day(at))
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};

    use super::*;

    fn row(kind: &str, code: &str, name: &str, underlying_code: &str, underlying_name: &str) -> String {
        format!("{kind}|{code}|KR4{code}000|{name}|0|0.00|1|{underlying_code}|{underlying_name}")
    }

    fn zip_mst(text: &str) -> Vec<u8> {
        let (encoded, _, had_errors) = encoding_rs::EUC_KR.encode(text);
        assert!(!had_errors);
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            writer.start_file("fo_idx_code_mts.mst", zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(&encoded).unwrap();
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    struct StaticDownload(Result<Vec<u8>, FuturesMasterError>);

    impl FuturesMasterDownload for StaticDownload {
        fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
            let reply = self.0.clone();
            Box::pin(async move { reply })
        }
    }

    #[test]
    fn second_thursday_computes_quarterly_expiries_accurately() {
        assert_eq!(second_thursday(2026, 3), KstDate::new(2026, 3, 12));
        assert_eq!(second_thursday(2026, 6), KstDate::new(2026, 6, 11));
        assert_eq!(second_thursday(2026, 9), KstDate::new(2026, 9, 10));
        assert_eq!(second_thursday(2026, 12), KstDate::new(2026, 12, 10));
        assert_eq!(second_thursday(2027, 3), KstDate::new(2027, 3, 11));
        assert_eq!(second_thursday(2026, 10), KstDate::new(2026, 10, 8));
        assert_eq!(second_thursday(2026, 13), None);
    }

    #[test]
    fn parses_alphanumeric_kospi200_contracts_and_filters_spreads_mini_options_and_kosdaq150() {
        let text = [
            row("1", "A01703", "F 202703", "2001", "코스피200"),
            row("1", "A01612", "F 202612", "2001", "코스피200"),
            row("1", "A01612DUP", "F 202612", "2001", "코스피200"),
            row("1", "101V6000", "코스피200 F 202606", "2001", "코스피200"),
            row("1", "101V9000", "코스피200 F 202609", "2001", "코스피200"),
            row("1", "101V3000", "KOSPI200 F 202603", "2001", "KOSPI200"),
            row("1", "401612", "F 202612-202703", "2001", "코스피200"),
            row("1", "401612S", "코스피200 스프레드 202612", "2001", "코스피200"),
            row("1", "A05612", "미니코스피200 F 202612", "2001", "미니코스피200"),
            row("1", "A05703", "MINI F 202703", "2001", "MINI KOSPI200"),
            row("2", "201612350", "C 202612 350.0", "2001", "코스피200"),
            row("3", "301612350", "P 202612 350.0", "2001", "코스피200"),
            row("1", "A06612", "코스닥150 F 202612", "3003", "코스닥150"),
            row("1", "A01610", "F 202610", "2001", "코스피200"),
        ]
        .join("\r\n");

        let contracts = parse_kospi200_futures_master(&text).unwrap();
        let summary: Vec<(&str, String, KstDate)> = contracts.iter().map(|c| (c.code.as_str(), c.month_yyyymm(), c.expiry)).collect();
        assert_eq!(
            summary,
            vec![
                ("101V3000", "202603".into(), KstDate::new(2026, 3, 12).unwrap()),
                ("101V6000", "202606".into(), KstDate::new(2026, 6, 11).unwrap()),
                ("101V9000", "202609".into(), KstDate::new(2026, 9, 10).unwrap()),
                ("A01612", "202612".into(), KstDate::new(2026, 12, 10).unwrap()),
                ("A01703", "202703".into(), KstDate::new(2027, 3, 11).unwrap()),
            ]
        );
    }

    #[test]
    fn select_near_month_holds_through_second_thursday_and_rolls_over_next_day() {
        let text = [
            row("1", "A01612", "F 202612", "2001", "코스피200"),
            row("1", "A01703", "F 202703", "2001", "코스피200"),
        ]
        .join("\n");
        let contracts = parse_kospi200_futures_master(&text).unwrap();

        let day_before = KstDate::new(2026, 12, 9).unwrap();
        let expiry_day = KstDate::new(2026, 12, 10).unwrap();
        let next_day = KstDate::new(2026, 12, 11).unwrap();
        let after_all = KstDate::new(2027, 3, 12).unwrap();

        assert_eq!(select_near_month(&contracts, day_before).map(|c| c.code.as_str()), Some("A01612"));
        assert_eq!(select_near_month(&contracts, expiry_day).map(|c| c.code.as_str()), Some("A01612"));
        assert_eq!(select_near_month(&contracts, next_day).map(|c| c.code.as_str()), Some("A01703"));
        assert_eq!(select_near_month(&contracts, after_all), None);
    }

    #[test]
    fn select_contract_at_rolls_over_at_1800_on_expiry_day_and_keeps_active_contract_otherwise() {
        let text = [
            row("1", "A01612", "F 202612", "2001", "코스피200"),
            row("1", "A01703", "F 202703", "2001", "코스피200"),
        ]
        .join("\n");
        let contracts = parse_kospi200_futures_master(&text).unwrap();
        let at = |y, m, d, h, min| KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(h, min, 0).unwrap());

        assert_eq!(select_contract_at(&contracts, at(2026, 12, 10, 17, 59)).map(|c| (c.code.as_str(), c.month_yyyymm())), Some(("A01612", "202612".into())));
        assert_eq!(select_contract_at(&contracts, at(2026, 12, 10, 18, 0)).map(|c| (c.code.as_str(), c.month_yyyymm())), Some(("A01703", "202703".into())));
        assert_eq!(select_contract_at(&contracts, at(2026, 12, 11, 5, 59)).map(|c| (c.code.as_str(), c.month_yyyymm())), Some(("A01703", "202703".into())));
        assert_eq!(select_contract_at(&contracts, at(2026, 12, 9, 18, 0)).map(|c| (c.code.as_str(), c.month_yyyymm())), Some(("A01612", "202612".into())));
    }

    #[tokio::test]
    async fn load_master_unpacks_cp949_archive_and_rejects_empty_master() {
        let text = [
            row("1", "A01612", "코스피200 F 202612", "2001", "코스피200"),
            row("1", "A01703", "코스피200 F 202703", "2001", "코스피200"),
        ]
        .join("\n");
        let loaded = load_kospi200_futures_master(&StaticDownload(Ok(zip_mst(&text)))).await.unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].code, "A01612");
        assert_eq!(loaded[1].code, "A01703");

        let empty = load_kospi200_futures_master(&StaticDownload(Ok(zip_mst("\n \n")))).await;
        assert_eq!(empty, Err(FuturesMasterError::Empty));
        assert_eq!(parse_kospi200_futures_master(""), Err(FuturesMasterError::Empty));
    }
}
