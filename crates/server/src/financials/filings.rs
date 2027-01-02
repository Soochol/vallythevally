use domain::KstDate;
use sqlx::Row;

use super::{Financials, inventory::markup::decoded, model::Failure, store::{MarketDisclosure, Store}};

pub(super) const TABLE: &str = "CREATE TABLE IF NOT EXISTS notable_filings (receipt_no TEXT PRIMARY KEY, corp_code TEXT NOT NULL, filed_on TEXT NOT NULL, name TEXT NOT NULL, subsidiary INTEGER NOT NULL, correction INTEGER NOT NULL, stock_code TEXT NOT NULL, title TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER, read_at INTEGER, body TEXT)";
pub(super) const ORDER: &str = "CREATE INDEX IF NOT EXISTS idx_notable_filings_corp ON notable_filings (corp_code, filed_on)";

pub(super) const CORRECTIONS: [&str; 2] = ["[기재정정]", "[정정]"];
const ATTACHMENTS: [&str; 3] = ["[첨부정정]", "[첨부추가]", "[변경등록]"];
const MOST_BODY_CHARS: usize = 4_000;
const UNSHOWN: [&str; 3] = ["style", "script", "title"];
const SUBSIDIARY: [&str; 2] = ["자회사의주요경영사항", "종속회사의주요경영사항"];
const ENDED_BY: [&str; 6] = ["해제", "기각", "취하", "철회", "유예", "제외"];
const CAN_END: [&str; 9] = ["회생절차", "파산 신청", "상장폐지", "상장을 유지할지 심사", "관리종목 지정", "불성실공시법인 지정 예고", "불성실공시법인 지정", "부도", "영업정지"];
const NAMES: [(&str, &str); 59] = [
    ("영업(잠정)실적", "잠정실적 발표"),
    ("매출액또는손익구조", "이익이나 매출이 크게 바뀜"),
    ("횡령", "횡령·배임"),
    ("배임", "횡령·배임"),
    ("회생절차", "회생절차"),
    ("파산", "파산 신청"),
    ("의견거절", "감사의견 거절"),
    ("감사의견", "감사의견"),
    ("상장폐지", "상장폐지"),
    ("상장적격성", "상장을 유지할지 심사"),
    ("관리종목지정", "관리종목 지정"),
    ("불성실공시법인지정예고", "불성실공시법인 지정 예고"),
    ("불성실공시법인지정", "불성실공시법인 지정"),
    ("주권매매거래정지해제", "거래정지 해제"),
    ("주권매매거래정지", "거래정지"),
    ("부도발생", "부도"),
    ("기한의이익상실", "빚을 바로 갚아야 하는 사유 발생"),
    ("영업정지", "영업정지"),
    ("생산중단", "생산 중단"),
    ("생산재개", "생산 재개"),
    ("유무상증자결정", "유상증자와 무상증자 결정"),
    ("유상증자결정", "유상증자 결정"),
    ("무상증자결정", "무상증자 결정"),
    ("전환사채권발행결정", "전환사채 발행 결정"),
    ("신주인수권부사채권발행결정", "신주인수권부사채 발행 결정"),
    ("교환사채권발행결정", "교환사채 발행 결정"),
    ("감자결정", "감자 결정"),
    ("소송등의제기", "소송 제기"),
    ("소송등의판결", "소송 판결"),
    ("중대재해발생", "중대재해 발생"),
    ("벌금등의부과", "벌금·과징금 부과"),
    ("공급계약체결", "공급계약 체결"),
    ("공급계약해지", "공급계약 해지"),
    ("최대주주변경을수반하는", "최대주주가 바뀔 수 있는 계약"),
    ("최대주주변경", "최대주주 변경"),
    ("대표이사변경", "대표이사 변경"),
    ("대표이사(대표집행임원)변경", "대표이사 변경"),
    ("자기주식취득결정", "자사주 매입 결정"),
    ("자기주식처분결정", "자사주 처분 결정"),
    ("자기주식취득신탁계약체결결정", "자사주 매입 신탁계약 결정"),
    ("주식소각결정", "자사주 소각 결정"),
    ("현물배당결정", "배당 결정"),
    ("임상시험", "임상시험"),
    ("품목허가", "품목허가"),
    ("타법인주식및출자증권취득결정", "다른 회사 주식 취득 결정"),
    ("타법인주식및출자증권처분결정", "다른 회사 주식 처분 결정"),
    ("타법인주식및출자증권양수결정", "다른 회사 주식 취득 결정"),
    ("타법인주식및출자증권양도결정", "다른 회사 주식 처분 결정"),
    ("유형자산양수결정", "토지·건물·설비 취득 결정"),
    ("유형자산취득결정", "토지·건물·설비 취득 결정"),
    ("유형자산양도결정", "토지·건물·설비 처분 결정"),
    ("유형자산처분결정", "토지·건물·설비 처분 결정"),
    ("주식배당결정", "주식배당 결정"),
    ("자기전환사채매도결정", "회사가 가진 전환사채 매도 결정"),
    ("신규시설투자", "새 시설 투자"),
    ("회사합병결정", "합병 결정"),
    ("회사분할결정", "분할 결정"),
    ("에대한답변", "소문·보도에 대한 회사 답변"),
    ("투자판단관련주요경영사항", "회사가 알린 주요 경영사항"),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filing {
    pub receipt_no: String,
    pub filed_on: KstDate,
    pub name: String,
    pub is_subsidiary: bool,
    pub is_correction: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct Notable {
    name: String,
    is_subsidiary: bool,
    is_correction: bool,
}

fn storage(_: sqlx::Error) -> Failure { Failure::Storage }

fn notable(title: &str) -> Option<Notable> {
    let title: String = title.chars().filter(|letter| !letter.is_whitespace() && !matches!(letter, 'ㆍ' | '·')).collect();
    if ATTACHMENTS.iter().any(|mark| title.starts_with(mark)) { return None; }
    let (_, name) = NAMES.into_iter().find(|(word, _)| title.contains(word))?;
    let ended = ENDED_BY.into_iter().find(|word| CAN_END.contains(&name) && title.contains(word));
    let name = ended.map_or_else(|| name.to_owned(), |word| format!("{name} {word}"));
    Some(Notable { name, is_subsidiary: SUBSIDIARY.iter().any(|mark| title.contains(mark)), is_correction: CORRECTIONS.iter().any(|mark| title.starts_with(mark)) })
}

pub(super) fn plain_text(markup: &str) -> String {
    let mut text = String::new();
    let mut rest = markup;
    while let Some(start) = rest.find('<') {
        text.push_str(&rest[..start]);
        text.push(' ');
        let Some(length) = rest[start..].find('>') else { rest = ""; break; };
        let tag = rest[start + 1..start + length].to_ascii_lowercase();
        rest = &rest[start + length + 1..];
        if let Some(name) = UNSHOWN.into_iter().find(|name| tag.split_whitespace().next() == Some(name)) {
            rest = [format!("</{name}>"), format!("</{}>", name.to_uppercase())].iter().filter_map(|end| rest.find(end.as_str())).min().map_or("", |end| &rest[end..]);
        }
    }
    text.push_str(rest);
    decoded(&text).split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MOST_BODY_CHARS).collect()
}

impl Store {
    pub async fn save_filings(&self, disclosures: &[MarketDisclosure]) -> Result<(), Failure> {
        let has_any: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM notable_filings)").fetch_one(self.table_pool()).await.map_err(storage)?;
        let earlier = if has_any { Vec::new() } else { self.market_disclosures().await? };
        let mut tx = self.table_pool().begin().await.map_err(storage)?;
        for disclosure in disclosures.iter().chain(&earlier) {
            let Some(found) = notable(&disclosure.report_nm).filter(|_| !disclosure.stock_code.trim().is_empty()) else { continue; };
            sqlx::query("INSERT OR IGNORE INTO notable_filings (receipt_no, corp_code, filed_on, name, subsidiary, correction, stock_code, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                .bind(&disclosure.rcept_no).bind(&disclosure.corp_code).bind(&disclosure.rcept_dt).bind(found.name).bind(found.is_subsidiary).bind(found.is_correction).bind(disclosure.stock_code.trim()).bind(disclosure.report_nm.trim())
                .execute(&mut *tx).await.map_err(storage)?;
        }
        tx.commit().await.map_err(storage)
    }

    pub async fn filings(&self, corp: &str) -> Result<Vec<Filing>, Failure> {
        if !self.has_table("notable_filings").await? { return Ok(Vec::new()); }
        let rows = sqlx::query("SELECT receipt_no, filed_on, name, subsidiary, correction FROM notable_filings WHERE corp_code = ? ORDER BY filed_on, subsidiary, receipt_no").bind(corp).fetch_all(self.table_pool()).await.map_err(storage)?;
        rows.into_iter().map(|row| Ok(Filing { receipt_no: row.get("receipt_no"), filed_on: KstDate::parse_yyyymmdd(row.get("filed_on")).ok_or(Failure::Storage)?, name: row.get("name"), is_subsidiary: row.get("subsidiary"), is_correction: row.get("correction") })).collect()
    }
}

impl Financials {
    pub(super) async fn filings(&self, corp: &str) -> Vec<Filing> {
        let found = async {
            match self.readable().await? { Some(store) => store.filings(corp).await, None => Ok(Vec::new()) }
        }.await;
        found.unwrap_or_else(|failure: Failure| {
            tracing::error!(corp, ?failure, "주요 공시를 읽지 못했습니다");
            Vec::new()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_becomes_a_plain_name_and_says_whose_it_is_and_whether_it_corrects() {
        let told = |title: &str| notable(title).map(|found| (found.name, found.is_subsidiary, found.is_correction));
        assert_eq!(told("단일판매ㆍ공급계약체결(자율공시)"), Some(("공급계약 체결".to_owned(), false, false)));
        assert_eq!(told("주요사항보고서(유상증자결정)"), Some(("유상증자 결정".to_owned(), false, false)));
        assert_eq!(told("유상증자결정(종속회사의주요경영사항)"), Some(("유상증자 결정".to_owned(), true, false)));
        assert_eq!(told("단일판매ㆍ공급계약체결(자회사의 주요경영사항)"), Some(("공급계약 체결".to_owned(), true, false)));
        assert_eq!(told("주권매매거래정지해제              (무상증자)"), Some(("거래정지 해제".to_owned(), false, false)));
        assert_eq!(told("[기재정정]신규시설투자등(자율공시)"), Some(("새 시설 투자".to_owned(), false, true)));
        assert_eq!(told("관리종목지정해제"), Some(("관리종목 지정 해제".to_owned(), false, false)));
        assert_eq!(told("파산신청기각"), Some(("파산 신청 기각".to_owned(), false, false)));
        assert_eq!(told("투자판단관련주요경영사항(임상시험계획승인신청등결정)"), Some(("임상시험".to_owned(), false, false)));
    }

    #[test]
    fn routine_filings_and_added_attachments_are_left_out() {
        for title in ["주요사항보고서(자기주식취득신탁계약해지결정)", "신탁계약해지결과보고서", "최대주주등소유주식변동신고서", "전환청구권행사", "주주총회소집결의", "[첨부추가]주요사항보고서(유상증자결정)"] {
            assert_eq!(notable(title), None, "{title}");
        }
    }

    #[test]
    fn a_body_keeps_only_what_a_reader_sees_and_stops_at_its_limit() {
        assert_eq!(plain_text("<html><STYLE>.a{color:red}</STYLE><body><p>계약&nbsp;금액</p><td>1,000</td>원 &amp; 끝"), "계약 금액 1,000 원 & 끝");
        assert_eq!(plain_text("<style>안 닫힘"), "");
        assert_eq!(plain_text(&"가".repeat(MOST_BODY_CHARS + 10)).chars().count(), MOST_BODY_CHARS);
    }
}
