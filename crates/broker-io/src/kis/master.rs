use std::fmt;
use std::io::{Cursor, Read};
use std::time::Duration;

use domain::{Listing, ListingRow, StockCode, SymbolInfo, classify};
use futures::future::BoxFuture;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_ARCHIVE_BYTES: usize = 32 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const SHORT_CODE_WIDTH: usize = 9;
const STANDARD_CODE_WIDTH: usize = 12;
const NAME_START: usize = SHORT_CODE_WIDTH + STANDARD_CODE_WIDTH;
const ETN_CODE_PREFIX: char = 'Q';
const SPAC_CLASS_NAME: &str = "스팩";
const FLAG_YES: &str = "Y";
const SHRINK_DENOMINATOR: usize = 2;

const KOSPI_TAIL_WIDTHS: [usize; 70] = [
    2, 1, 4, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 9, 5, 5, 1, 1, 1, 2, 1, 1, 1, 2, 2, 2, 3, 1, 3, 12, 12, 8, 15, 21, 2, 7, 1, 1, 1, 1, 1, 9, 9, 9, 5, 9, 8, 9, 3, 1, 1, 1,
];
const KOSDAQ_TAIL_WIDTHS: [usize; 64] =
    [2, 1, 4, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 9, 5, 5, 1, 1, 1, 2, 1, 1, 1, 2, 2, 2, 3, 1, 3, 12, 12, 8, 15, 21, 2, 7, 1, 1, 1, 1, 9, 9, 9, 5, 9, 8, 9, 3, 1, 1, 1];
const KOSPI_TAIL_CHARS: usize = 227;
const KOSDAQ_TAIL_CHARS: usize = 221;
const GROUP_FIELD: usize = 0;
const KOSPI_SPAC_FIELD: usize = 19;
const KOSDAQ_SPAC_FIELD: usize = 14;
const KOSPI200_SECTOR_FIELD: usize = 8;
const KOSPI_KRX300_FIELD: usize = 57;
const KOSDAQ150_FIELD: usize = 25;
const KOSDAQ_KRX300_FIELD: usize = 52;
const NO_KOSPI200_SECTOR: [&str; 3] = ["", "0", "N"];
const KOSPI200_SIZE: usize = 200;
const KOSDAQ150_SIZE: usize = 150;
const KRX300_SIZE: usize = 300;
const INDEX_SIZE_TOLERANCE: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MasterMarket {
    Kospi,
    Kosdaq,
}

impl MasterMarket {
    pub const ALL: [MasterMarket; 2] = [MasterMarket::Kospi, MasterMarket::Kosdaq];

    pub fn archive_path(self) -> &'static str {
        match self {
            MasterMarket::Kospi => "/common/master/kospi_code.mst.zip",
            MasterMarket::Kosdaq => "/common/master/kosdaq_code.mst.zip",
        }
    }

    fn label(self) -> &'static str {
        match self {
            MasterMarket::Kospi => "코스피",
            MasterMarket::Kosdaq => "코스닥",
        }
    }

    fn tail_widths(self) -> &'static [usize] {
        match self {
            MasterMarket::Kospi => &KOSPI_TAIL_WIDTHS,
            MasterMarket::Kosdaq => &KOSDAQ_TAIL_WIDTHS,
        }
    }

    fn tail_chars(self) -> usize {
        match self {
            MasterMarket::Kospi => KOSPI_TAIL_CHARS,
            MasterMarket::Kosdaq => KOSDAQ_TAIL_CHARS,
        }
    }

    fn spac_field(self) -> usize {
        match self {
            MasterMarket::Kospi => KOSPI_SPAC_FIELD,
            MasterMarket::Kosdaq => KOSDAQ_SPAC_FIELD,
        }
    }

    fn stock_market_code(self) -> &'static str {
        match self {
            MasterMarket::Kospi => "0",
            MasterMarket::Kosdaq => "10",
        }
    }

    fn market_code_of_group(self, group: &str) -> Option<&'static str> {
        match (group, self) {
            ("ST", _) => Some(self.stock_market_code()),
            ("EF", MasterMarket::Kospi) => Some("8"),
            ("EN", MasterMarket::Kospi) => Some("60"),
            ("RT", MasterMarket::Kospi) => Some("6"),
            ("IF", MasterMarket::Kospi) => Some("2"),
            ("MF", MasterMarket::Kospi) => Some("4"),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MasterError {
    Download(MasterMarket, String),
    Archive(MasterMarket),
    Encoding(MasterMarket),
    Columns { market: MasterMarket, line: usize },
    Empty(MasterMarket),
    Shrunk { market: MasterMarket, previous: usize, now: usize },
    IndexSize { index: &'static str, expected: usize, found: usize },
}

impl fmt::Display for MasterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MasterError::Download(market, why) => write!(f, "한투 {} 종목 마스터를 받지 못했습니다: {why}", market.label()),
            MasterError::Archive(market) => write!(f, "한투 {} 종목 마스터 압축 파일을 열지 못했습니다", market.label()),
            MasterError::Encoding(market) => write!(f, "한투 {} 종목 마스터가 cp949 글자가 아닙니다", market.label()),
            MasterError::Columns { market, line } => write!(f, "한투 {} 종목 마스터 {line}번째 줄에 열이 모자랍니다", market.label()),
            MasterError::Empty(market) => write!(f, "한투 {} 종목 마스터에 종목이 없습니다", market.label()),
            MasterError::Shrunk { market, previous, now } => write!(f, "한투 {} 종목 마스터의 종목 수가 {previous}개에서 {now}개로 절반 넘게 줄었습니다", market.label()),
            MasterError::IndexSize { index, expected, found } => write!(f, "한투 종목 마스터의 {index} 종목 수가 {expected}개 안팎이어야 하는데 {found}개입니다"),
        }
    }
}

impl std::error::Error for MasterError {}

pub trait MasterDownload: Send + Sync + 'static {
    fn download(&self, market: MasterMarket) -> BoxFuture<'static, Result<Vec<u8>, MasterError>>;
}

pub struct HttpMasterDownload {
    client: reqwest::Client,
    base_url: String,
}

pub(crate) enum UnpackError {
    Archive,
    Encoding,
}

pub(crate) fn build_master_http_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder().tls_backend_rustls().timeout(DOWNLOAD_TIMEOUT).build().map_err(reqwest::Error::without_url)
}

pub(crate) async fn fetch_master_archive(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "시간 초과".to_owned() } else { "연결 실패".to_owned() })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    let body = response.bytes().await.map_err(|_| "본문 읽기 실패".to_owned())?;
    if body.len() > MAX_ARCHIVE_BYTES {
        return Err("압축 파일이 너무 큽니다".to_owned());
    }
    Ok(body.to_vec())
}

pub(crate) fn unpack_mst_archive(archive: &[u8]) -> Result<String, UnpackError> {
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).map_err(|_| UnpackError::Archive)?;
    for index in 0..zip.len() {
        let file = zip.by_index(index).map_err(|_| UnpackError::Archive)?;
        if !file.name().ends_with(".mst") {
            continue;
        }
        let mut raw = Vec::new();
        file.take(MAX_FILE_BYTES).read_to_end(&mut raw).map_err(|_| UnpackError::Archive)?;
        let (text, _, had_errors) = encoding_rs::EUC_KR.decode(&raw);
        if had_errors {
            return Err(UnpackError::Encoding);
        }
        return Ok(text.into_owned());
    }
    Err(UnpackError::Archive)
}

impl HttpMasterDownload {
    pub fn new(base_url: String) -> Result<Self, reqwest::Error> {
        let client = build_master_http_client()?;
        Ok(HttpMasterDownload { client, base_url })
    }
}

impl MasterDownload for HttpMasterDownload {
    fn download(&self, market: MasterMarket) -> BoxFuture<'static, Result<Vec<u8>, MasterError>> {
        let client = self.client.clone();
        let url = format!("{}{}", self.base_url.trim_end_matches('/'), market.archive_path());
        Box::pin(async move {
            fetch_master_archive(&client, &url).await.map_err(|why| MasterError::Download(market, why))
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MasterCounts {
    pub kospi: usize,
    pub kosdaq: usize,
}

impl MasterCounts {
    fn of(self, market: MasterMarket) -> usize {
        match market {
            MasterMarket::Kospi => self.kospi,
            MasterMarket::Kosdaq => self.kosdaq,
        }
    }

    fn add(&mut self, market: MasterMarket, count: usize) {
        match market {
            MasterMarket::Kospi => self.kospi += count,
            MasterMarket::Kosdaq => self.kosdaq += count,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MasterListing {
    pub stocks: Vec<SymbolInfo>,
    pub counts: MasterCounts,
    pub unrecognized: Vec<String>,
}

pub async fn load_master(download: &dyn MasterDownload, previous: Option<MasterCounts>) -> Result<MasterListing, MasterError> {
    let (kospi, kosdaq) = futures::future::join(download.download(MasterMarket::Kospi), download.download(MasterMarket::Kosdaq)).await;
    let mut listing = MasterListing { stocks: Vec::new(), counts: MasterCounts::default(), unrecognized: Vec::new() };
    for (market, archive) in [(MasterMarket::Kospi, kospi?), (MasterMarket::Kosdaq, kosdaq?)] {
        let rows = parse_master(market, &unpack_master(market, &archive)?)?;
        for row in rows {
            match classify(&row) {
                Listing::Include(info) => {
                    listing.counts.add(market, 1);
                    listing.stocks.push(info);
                }
                Listing::Unknown(why) => listing.unrecognized.push(why),
            }
        }
        if let Some(previous) = previous.map(|counts| counts.of(market)).filter(|previous| listing.counts.of(market) < previous / SHRINK_DENOMINATOR) {
            return Err(MasterError::Shrunk { market, previous, now: listing.counts.of(market) });
        }
    }
    Ok(listing)
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IndexMembers {
    pub kospi200: Vec<StockCode>,
    pub kosdaq150: Vec<StockCode>,
    pub krx300: Vec<StockCode>,
}

impl IndexMembers {
    fn checked(self) -> Result<IndexMembers, MasterError> {
        for (index, expected, found) in [("코스피200", KOSPI200_SIZE, self.kospi200.len()), ("코스닥150", KOSDAQ150_SIZE, self.kosdaq150.len()), ("KRX300", KRX300_SIZE, self.krx300.len())] {
            if found.abs_diff(expected) > INDEX_SIZE_TOLERANCE {
                return Err(MasterError::IndexSize { index, expected, found });
            }
        }
        Ok(self)
    }
}

pub async fn load_index_members(download: &dyn MasterDownload) -> Result<IndexMembers, MasterError> {
    let (kospi, kosdaq) = futures::future::join(download.download(MasterMarket::Kospi), download.download(MasterMarket::Kosdaq)).await;
    let mut members = IndexMembers::default();
    for (market, archive) in [(MasterMarket::Kospi, kospi?), (MasterMarket::Kosdaq, kosdaq?)] {
        for line in master_lines(market, &unpack_master(market, &archive)?)? {
            let Ok(code) = StockCode::parse(&line.code) else { continue };
            let (own_index, in_own_index, krx300_field) = match market {
                MasterMarket::Kospi => (&mut members.kospi200, !NO_KOSPI200_SECTOR.contains(&line.field(KOSPI200_SECTOR_FIELD).as_str()), KOSPI_KRX300_FIELD),
                MasterMarket::Kosdaq => (&mut members.kosdaq150, line.field(KOSDAQ150_FIELD) == FLAG_YES, KOSDAQ_KRX300_FIELD),
            };
            if in_own_index {
                own_index.push(code);
            }
            if line.field(krx300_field) == FLAG_YES {
                members.krx300.push(code);
            }
        }
    }
    members.checked()
}

fn unpack_master(market: MasterMarket, archive: &[u8]) -> Result<String, MasterError> {
    unpack_mst_archive(archive).map_err(|err| match err {
        UnpackError::Archive => MasterError::Archive(market),
        UnpackError::Encoding => MasterError::Encoding(market),
    })
}

struct MasterLine {
    market: MasterMarket,
    code: String,
    name: String,
    tail: Vec<char>,
}

impl MasterLine {
    fn field(&self, field: usize) -> String {
        tail_field(self.market, &self.tail, field)
    }
}

fn master_lines(market: MasterMarket, text: &str) -> Result<Vec<MasterLine>, MasterError> {
    let tail_chars = market.tail_chars();
    let mut lines = Vec::new();
    for (index, line) in text.lines().enumerate().filter(|(_, line)| !line.trim().is_empty()) {
        let chars: Vec<char> = line.chars().collect();
        if chars.len() < NAME_START + tail_chars {
            return Err(MasterError::Columns { market, line: index + 1 });
        }
        let head_end = chars.len() - tail_chars;
        let text_of = |range: std::ops::Range<usize>| chars[range].iter().collect::<String>();
        lines.push(MasterLine { market, code: normalized_code(text_of(0..SHORT_CODE_WIDTH).trim()), name: text_of(NAME_START..head_end).trim().to_owned(), tail: chars[head_end..].to_vec() });
    }
    Ok(lines)
}

pub fn parse_master(market: MasterMarket, text: &str) -> Result<Vec<ListingRow>, MasterError> {
    let mut rows = Vec::new();
    for line in master_lines(market, text)? {
        let Some(market_code) = market.market_code_of_group(line.field(GROUP_FIELD).as_str()) else {
            continue;
        };
        let company_class_name = if line.field(market.spac_field()) == FLAG_YES { SPAC_CLASS_NAME } else { "" };
        rows.push(ListingRow { code: line.code, name: line.name, market_code: market_code.into(), company_class_name: company_class_name.into(), ..ListingRow::default() });
    }
    if rows.is_empty() {
        return Err(MasterError::Empty(market));
    }
    Ok(rows)
}

fn tail_field(market: MasterMarket, tail: &[char], field: usize) -> String {
    let widths = market.tail_widths();
    let start: usize = widths[..field].iter().sum();
    tail.get(start..start + widths[field]).map(|chars| chars.iter().collect::<String>().trim().to_owned()).unwrap_or_default()
}

fn normalized_code(code: &str) -> String {
    match code.strip_prefix(ETN_CODE_PREFIX) {
        Some(rest) if rest.len() == 6 => rest.to_owned(),
        _ => code.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(market: MasterMarket, code: &str, name: &str, group: &str, spac: bool) -> String {
        let mut tail = vec![' '; market.tail_chars()];
        for (i, c) in group.chars().enumerate() {
            tail[i] = c;
        }
        if spac {
            let start: usize = market.tail_widths()[..market.spac_field()].iter().sum();
            tail[start] = 'Y';
        }
        format!("{code:<9}{:<12}{name}{}", "KR7000000000", tail.into_iter().collect::<String>())
    }

    #[test]
    fn a_q_prefixed_etn_code_is_normalized_and_other_codes_are_kept() {
        assert_eq!(normalized_code("Q500061"), "500061");
        assert_eq!(normalized_code("005930"), "005930");
        assert_eq!(normalized_code("Q50006"), "Q50006");
        assert_eq!(normalized_code("0000D0"), "0000D0");
    }

    #[test]
    fn groups_outside_the_directory_are_dropped_and_spacs_are_marked() {
        let text = [
            line(MasterMarket::Kospi, "005930", "삼성전자", "ST", false),
            line(MasterMarket::Kospi, "900110", "해외주식", "FS", false),
            line(MasterMarket::Kospi, "Q500061", "가상 ETN", "EN", false),
            line(MasterMarket::Kospi, "069500", "가상 ETF", "EF", false),
        ]
        .join("\r\n");
        let rows = parse_master(MasterMarket::Kospi, &text).unwrap();
        let seen: Vec<_> = rows.iter().map(|r| (r.code.as_str(), r.name.as_str(), r.market_code.as_str())).collect();
        assert_eq!(seen, [("005930", "삼성전자", "0"), ("500061", "가상 ETN", "60"), ("069500", "가상 ETF", "8")]);
        let spac = parse_master(MasterMarket::Kosdaq, &line(MasterMarket::Kosdaq, "467930", "가상스팩", "ST", true)).unwrap();
        assert_eq!(spac[0].company_class_name, SPAC_CLASS_NAME);
    }

    #[test]
    fn a_short_line_rejects_the_whole_file() {
        let text = format!("{}\n005930 짧은 줄", line(MasterMarket::Kospi, "005930", "삼성전자", "ST", false));
        assert_eq!(parse_master(MasterMarket::Kospi, &text), Err(MasterError::Columns { market: MasterMarket::Kospi, line: 2 }));
        assert_eq!(parse_master(MasterMarket::Kospi, "\n \n"), Err(MasterError::Empty(MasterMarket::Kospi)));
    }

    #[test]
    fn the_column_widths_fill_the_whole_tail() {
        for market in MasterMarket::ALL {
            assert_eq!(market.tail_widths().iter().sum::<usize>(), market.tail_chars(), "{market:?}");
        }
    }

    struct Files {
        kospi: String,
        kosdaq: String,
    }

    impl MasterDownload for Files {
        fn download(&self, market: MasterMarket) -> BoxFuture<'static, Result<Vec<u8>, MasterError>> {
            use std::io::Write;
            let text = match market {
                MasterMarket::Kospi => &self.kospi,
                MasterMarket::Kosdaq => &self.kosdaq,
            };
            let mut archive = Cursor::new(Vec::new());
            let mut writer = zip::ZipWriter::new(&mut archive);
            writer.start_file("code.mst", zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(&encoding_rs::EUC_KR.encode(text).0).unwrap();
            writer.finish().unwrap();
            Box::pin(async move { Ok(archive.into_inner()) })
        }
    }

    fn member_line(market: MasterMarket, code: usize, flags: &[(usize, char)]) -> String {
        let mut chars: Vec<char> = line(market, &format!("{code:06}"), "가상", "ST", false).chars().collect();
        let tail_start = chars.len() - market.tail_chars();
        for (field, flag) in flags {
            let offset: usize = market.tail_widths()[..*field].iter().sum();
            chars[tail_start + offset] = *flag;
        }
        chars.into_iter().collect()
    }

    fn files(kospi200: usize) -> Files {
        let kospi = (0..400).map(|n| member_line(MasterMarket::Kospi, 1_000 + n, &[(KOSPI200_SECTOR_FIELD, if n < kospi200 { 'A' } else { '0' }), (KOSPI_KRX300_FIELD, if n < 220 { 'Y' } else { 'N' })]));
        let kosdaq = (0..300).map(|n| member_line(MasterMarket::Kosdaq, 5_000 + n, &[(KOSDAQ150_FIELD, if n < 150 { 'Y' } else { 'N' }), (KOSDAQ_KRX300_FIELD, if n < 80 { 'Y' } else { 'N' })]));
        Files { kospi: kospi.collect::<Vec<_>>().join("\n"), kosdaq: kosdaq.collect::<Vec<_>>().join("\n") }
    }

    #[tokio::test]
    async fn index_members_are_read_from_their_own_columns_of_both_markets() {
        let members = load_index_members(&files(200)).await.unwrap();
        assert_eq!((members.kospi200.len(), members.kosdaq150.len(), members.krx300.len()), (200, 150, 300));
        assert_eq!((members.kospi200[0].as_str(), members.kosdaq150[149].as_str()), ("001000", "005149"));
        assert_eq!((members.krx300[219].as_str(), members.krx300[220].as_str()), ("001219", "005000"));
    }

    #[tokio::test]
    async fn a_member_count_far_from_the_index_size_rejects_the_file() {
        assert_eq!(load_index_members(&files(0)).await, Err(MasterError::IndexSize { index: "코스피200", expected: 200, found: 0 }));
    }
}
