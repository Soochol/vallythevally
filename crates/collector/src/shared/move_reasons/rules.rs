use std::collections::HashSet;

use browser_contract::NewsItem;
use shared_data::move_reasons::is_theme_overview_name;

use super::model::{MoveDirection, NewsReason, NewsSourceKind};
use super::text::{
    ONE_CHAR_PARTICLES, TWO_CHAR_PARTICLES, ascii_uppercase, collapse_whitespace, count_signed_percentages,
    extract_first_bold_text, extract_html_cells, extract_html_rows, extract_stock_code_from_cell,
    find_ignoring_spaces, find_signed_percentages, rfind_ignoring_spaces, has_non_common_bracketed_code, is_hangul, non_empty_plain,
    starts_with_non_word, strip_prefix_ascii_ci,
};
pub use super::text::{StockNameIndex, html_to_plain_text};

const NOISE_PATTERNS_UPPER: &[&str] = &[
    "상위 20종목", "상위 10종목", "상위 30종목", "상위종목", "상위 종목",
    "상승률 상위", "하락률 상위", "등락률 상위", "거래대금 상위", "거래량 상위",
    "외국계 순매수", "외국인 순매수", "기관 순매수", "순매수 상위", "순매도 상위",
    "동시호가 특이 종목", "동시호가 특이종목", "개장 시황", "개장시황", "마감시황", "마감 시황",
    "장중 시황", "장중시황", "증시요약(1)", "증시요약(2)", "증시요약(5)",
    "증시요약(7)", "증시요약(8)", "증시요약(9)", "증시요약(10)",
    "기술적 분석 특징주", "기술적분석 특징주", "골든크로스", "데드크로스", "이동평균",
    "볼린저", "이격도", "RSI", "MACD", "스토캐스틱", "신고가", "신저가",
    "거래량 급증", "연속 상승", "연속 하락", "소폭 상승세", "소폭 하락세",
    "급등 출발", "급락 출발", "상승폭 확대", "하락폭 확대",
    "장중수급포착", "장중 수급포착", "수급포착", "상한가 진입", "하한가 진입", "VI 발동",
];

const UP_DIRECTION_TOKENS: &[&str] = &[
    "상한가", "초강세", "급반등", "수직상승", "상승 전환", "강보합", "급등세", "상승세", "강세",
    "급등", "폭등", "상승", "반등", "오름세", "오르며", "올라", "치솟", "랠리", "껑충", "들썩",
    "↑", "▲",
];

const DOWN_DIRECTION_TOKENS: &[&str] = &[
    "하한가", "초약세", "급반락", "하락 전환", "약보합", "급락세", "하락세", "약세", "급락",
    "폭락", "하락", "반락", "내림세", "내려", "떨어", "추락", "곤두박질", "미끄러", "주저앉",
    "털썩", "↓", "▼",
];

const GROUP_HEADLINE_MARKERS: &[&str] = &[
    "관련주", "수혜주", "대장주", "테마주", "테마", "업종", "섹터", "소부장", "지주사", "밸류업",
    "조선주", "방산주", "반도체주", "원전주", "바이오주", "양자보안주", "2차전지주", "이차전지주",
    "전력기기주", "전력주", "로봇주", "항공주", "해운주", "화장품주", "엔터주", "게임주",
    "금융주", "은행주", "증권주", "보험주", "건설주", "철강주", "화학주", "제약주",
    "자동차주", "통신주", "음식료주", "우주항공주", "AI주", "비만치료제",
];

const CAUSE_NOUNS: &[&str] = &[
    "기대", "기대감", "우려", "소식", "수혜", "영향", "여파", "전망", "수주", "계약", "발표", "효과", "호재", "악재",
    "실적", "승인", "허가", "체결", "결정", "공시",
];

const HEADLINE_FILLERS: &[&str] = &[
    "장중", "장 초반", "장초반", "장 막판", "개장 직후", "개장 초반", "프리마켓서", "프리마켓에서", "프리마켓",
    "애프터마켓서", "애프터마켓에서", "애프터마켓", "소폭", "대폭", "동반", "연일", "일제히", "나란히",
    "이틀 연속", "사흘 연속", "나흘 연속", "이틀째", "사흘째", "나흘째", "흐름", "공모가 대비", "전일 대비", "전날 대비",
];

const DISCLOSURE_EXCLUDES: &[&str] = &[
    "주주총회소집", "주주총회결과", "기업설명회", "(IR)", "유동성공급계약", "가격제한폭 확대요건",
];

const DISCLOSURE_DOWN_PATTERNS: &[&str] = &[
    "공급계약 해지", "공급계약해지", "계약해지", "계약 해지",
    "투자경고종목", "투자위험종목", "단기과열종목", "공매도 과열종목", "공매도과열종목",
    "유상증자", "전환사채", "신주인수권부사채", "소송등의제기", "소송 등의 제기",
    "영업정지", "횡령", "배임", "감사의견 거절", "감사의견거절", "감사의견 한정", "감사의견한정",
    "의견거절", "관리종목", "상장폐지", "불성실공시",
    "임상시험 중단", "임상 중단", "임상 실패", "임상시험 실패",
];

const DISCLOSURE_UP_PATTERNS: &[&str] = &[
    "단일판매ㆍ공급계약체결", "단일판매·공급계약체결", "공급계약체결", "공급계약 체결",
    "자기주식 취득", "자기주식취득", "자사주 취득", "자사주취득",
    "주식소각", "자기주식 소각", "자기주식소각", "무상증자", "신규시설투자", "신규 시설투자",
    "품목허가", "품목 허가", "기술이전", "기술 이전", "특허취득", "특허 취득",
    "현금ㆍ현물배당", "현금·현물배당", "배당결정", "현금배당", "임상시험",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedNews {
    pub code: String,
    pub direction: MoveDirection,
    pub reason: NewsReason,
}

pub fn is_noise_headline(_press: &str, title: &str) -> bool {
    let upper = ascii_uppercase(title);
    if NOISE_PATTERNS_UPPER.iter().any(|pattern| upper.contains(pattern)) {
        return true;
    }
    count_signed_percentages(title) >= 2
}

pub fn is_infostock_press(press: &str) -> bool {
    press.contains("인포스탁")
}

pub fn is_infostock_featured(press: &str, title: &str) -> bool {
    is_infostock_press(press)
        && !is_noise_headline(press, title)
        && (title.contains("특징주★") || title.contains("특징 종목") || title.contains("특징종목"))
}

pub fn is_surge_summary(press: &str, title: &str) -> bool {
    is_infostock_press(press) && title.contains("증시요약(6)") && title.contains("특징 상한가")
}

pub fn is_infostock_theme(press: &str, title: &str) -> bool {
    is_infostock_press(press)
        && !is_noise_headline(press, title)
        && (title.contains("테마동향") || title.contains("특징 테마") || title.contains("특징테마"))
}

pub fn is_exchange_disclosure(press: &str, _title: &str) -> bool {
    !press.contains("파생상품공시")
        && (press.contains("코스피공시") || press.contains("코스닥공시") || press.contains("코넥스공시"))
}

pub fn is_featured_article(press: &str, title: &str) -> bool {
    !is_infostock_press(press)
        && !is_exchange_disclosure(press, title)
        && !is_noise_headline(press, title)
        && (title.contains("[특징주]") || title.contains("특징주"))
}

pub fn needs_article_body(item: &NewsItem, stock_index: &StockNameIndex) -> bool {
    if is_noise_headline(&item.press_name, &item.title) {
        return false;
    }
    if is_infostock_featured(&item.press_name, &item.title)
        || is_infostock_theme(&item.press_name, &item.title)
        || is_surge_summary(&item.press_name, &item.title)
    {
        return true;
    }
    is_featured_article(&item.press_name, &item.title)
        && stock_index.match_text(&item.title).is_empty()
        && !has_non_common_bracketed_code(&item.title, stock_index)
        && is_group_headline(&item.title)
}

pub fn extract_news_from_item(item: &NewsItem, body_html: Option<&str>, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    if is_noise_headline(&item.press_name, &item.title) {
        return Vec::new();
    }
    if is_infostock_theme(&item.press_name, &item.title) {
        return extract_infostock_theme(item, body_html, stock_index);
    }
    if is_infostock_featured(&item.press_name, &item.title) {
        return extract_infostock_featured(item, body_html, stock_index);
    }
    if is_surge_summary(&item.press_name, &item.title) {
        return extract_surge_summary(item, body_html, stock_index);
    }
    if is_exchange_disclosure(&item.press_name, &item.title) {
        return extract_exchange_disclosure(item, stock_index);
    }
    if is_featured_article(&item.press_name, &item.title) {
        return extract_featured_article(item, body_html, stock_index);
    }
    Vec::new()
}

fn make_news_reason(item: &NewsItem, reason: String, source_kind: NewsSourceKind, theme_name: Option<String>) -> NewsReason {
    NewsReason {
        reason,
        press: item.press_name.clone(),
        article_time: item.time.clone(),
        article_id: item.id.clone(),
        article_title: item.title.clone(),
        source_kind,
        theme_name,
    }
}

fn extract_featured_article(item: &NewsItem, body_html: Option<&str>, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    let cleaned = strip_headline_tags(&item.title);
    let clauses = split_direction_clauses(&cleaned, stock_index);
    let mut results = Vec::new();
    let mut matched_any_in_title = false;

    for (position, clause) in clauses.iter().enumerate() {
        let title_codes = stock_index.match_text(clause);
        if title_codes.is_empty() {
            continue;
        }
        matched_any_in_title = true;
        let Some(direction) = extract_direction(strip_contrast(clause)) else { continue };
        let Some(reason_text) = extract_featured_reason(clause, &title_codes, stock_index)
            .or_else(|| neighbor_clause_reason(&clauses, position, direction, stock_index))
        else {
            continue;
        };
        for code in title_codes {
            results.push(ExtractedNews {
                code,
                direction,
                reason: make_news_reason(item, reason_text.clone(), NewsSourceKind::FeaturedArticle, None),
            });
        }
    }

    if matched_any_in_title || has_non_common_bracketed_code(&item.title, stock_index) || !is_group_headline(&cleaned) {
        return results;
    }
    let Some(direction) = extract_direction(strip_contrast(&cleaned)) else { return results };
    let Some(reason_text) = clauses
        .iter()
        .filter(|clause| agrees_with(clause, direction))
        .find_map(|clause| extract_featured_reason(clause, &[], stock_index))
    else {
        return results;
    };

    let target_codes: Vec<String> = match body_html {
        Some(html) => match_aligned_body_stocks(&html_to_plain_text(html), direction, stock_index),
        None => item.symbols.iter().filter(|code| stock_index.contains_code(code)).cloned().collect(),
    };

    for code in target_codes {
        results.push(ExtractedNews {
            code,
            direction,
            reason: make_news_reason(item, reason_text.clone(), NewsSourceKind::FeaturedArticle, None),
        });
    }
    results
}

fn agrees_with(clause: &str, direction: MoveDirection) -> bool {
    extract_direction(strip_contrast(clause)).is_none_or(|found| found == direction)
}

fn neighbor_clause_reason(clauses: &[String], position: usize, direction: MoveDirection, stock_index: &StockNameIndex) -> Option<String> {
    let reason_of = |clause: &String| {
        (stock_index.match_text(clause).is_empty() && agrees_with(clause, direction))
            .then(|| extract_featured_reason(clause, &[], stock_index))
            .flatten()
    };
    let previous = position.checked_sub(1).and_then(|index| clauses.get(index));
    previous.and_then(reason_of).or_else(|| {
        clauses
            .get(position + 1)
            .and_then(reason_of)
            .filter(|reason| CAUSE_NOUNS.iter().any(|noun| reason.ends_with(noun)))
    })
}

fn match_aligned_body_stocks(plain_body: &str, headline_dir: MoveDirection, stock_index: &StockNameIndex) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut codes = Vec::new();
    for sentence in plain_body.split(['.', '\n']).take(8) {
        let trimmed = sentence.trim();
        if trimmed.is_empty() || trimmed.contains("반면") {
            continue;
        }
        if let Some(dir) = extract_direction(trimmed)
            && dir != headline_dir
        {
            continue;
        }
        for code in stock_index.match_text(trimmed) {
            if seen.insert(code.clone()) {
                codes.push(code);
            }
        }
    }
    codes
}

fn extract_infostock_featured(item: &NewsItem, body_html: Option<&str>, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    let Some(html) = body_html else { return Vec::new() };
    let mut results = Vec::new();
    let mut seen_codes = HashSet::new();
    let mut pending_code: Option<String> = None;

    for row in extract_html_rows(html) {
        let cells = extract_html_cells(&row);
        if cells.len() >= 2 {
            if let Some(code) = extract_stock_code_from_cell(&cells[0], stock_index) {
                if let Some(summary) = extract_first_bold_text(&cells[1]).or_else(|| non_empty_plain(&cells[1])) {
                    push_infostock_featured_hit(&mut results, &mut seen_codes, item, code, &summary, stock_index);
                    pending_code = None;
                } else {
                    pending_code = Some(code);
                }
            } else {
                pending_code = None;
            }
        } else if cells.len() == 1
            && let Some(code) = pending_code.take()
            && let Some(summary) = extract_first_bold_text(&cells[0]).or_else(|| non_empty_plain(&cells[0]))
        {
            push_infostock_featured_hit(&mut results, &mut seen_codes, item, code, &summary, stock_index);
        }
    }
    results
}

fn push_infostock_featured_hit(
    results: &mut Vec<ExtractedNews>,
    seen_codes: &mut HashSet<String>,
    item: &NewsItem,
    code: String,
    summary: &str,
    stock_index: &StockNameIndex,
) {
    if !stock_index.contains_code(&code) {
        return;
    }
    let Some(direction) = extract_direction(summary) else { return };
    let Some(reason_text) = extract_featured_reason(summary, std::slice::from_ref(&code), stock_index) else { return };
    if seen_codes.insert(code.clone()) {
        results.push(ExtractedNews {
            code,
            direction,
            reason: make_news_reason(item, reason_text, NewsSourceKind::InfostockFeatured, None),
        });
    }
}

fn extract_surge_summary(item: &NewsItem, body_html: Option<&str>, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    let Some(html) = body_html else { return Vec::new() };
    let mut seen_codes = HashSet::new();
    extract_html_rows(html)
        .iter()
        .filter_map(|row| {
            let cells = extract_html_cells(row);
            let [stock_cell, _, cause_cell] = cells.as_slice() else { return None };
            let code = extract_stock_code_from_cell(stock_cell, stock_index)?;
            let (_, direction) = find_signed_percentages(&html_to_plain_text(stock_cell)).pop()?;
            let cause = surge_cause(&html_to_plain_text(cause_cell))?;
            seen_codes.insert(code.clone()).then(|| ExtractedNews {
                code,
                direction,
                reason: make_news_reason(item, cause, NewsSourceKind::InfostockFeatured, None),
            })
        })
        .collect()
}

fn surge_cause(cell_text: &str) -> Option<String> {
    let first_clause = find_ignoring_spaces(cell_text, "상한가,").map_or(cell_text, |span| &cell_text[..span.start]);
    let told = ["상한가", "급등"]
        .iter()
        .find_map(|word| rfind_ignoring_spaces(first_clause, word).filter(|span| first_clause[span.end..].trim().is_empty()))
        .map_or(first_clause, |span| &first_clause[..span.start])
        .trim();
    let theme_move = ["테마상승속", "관련주상승속"]
        .iter()
        .filter_map(|phrase| find_ignoring_spaces(told, phrase))
        .min_by_key(|span| span.start);
    let cause = match theme_move {
        Some(span) if !told[span.end..].trim().is_empty() => &told[span.end..],
        Some(span) => rfind_ignoring_spaces(&told[..span.start], "등에").map_or(told, |since| &told[..since.start]),
        None => told,
    };
    let cause = collapse_whitespace(strip_cause_particle(cause.trim()));
    (cause.chars().count() >= 2).then_some(cause)
}

fn strip_cause_particle(text: &str) -> &str {
    if let Some(span) = rfind_ignoring_spaces(text, "등에").filter(|span| span.end == text.len()) {
        return text[..span.start].trim_end();
    }
    [" 속", "에"].iter().find_map(|particle| text.strip_suffix(particle)).unwrap_or(text).trim_end()
}

struct ThemeRowEntry {
    theme_name: String,
    summary: String,
    body_text: String,
}

fn extract_infostock_theme(item: &NewsItem, body_html: Option<&str>, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    let Some(html) = body_html else { return Vec::new() };
    let mut entries: Vec<ThemeRowEntry> = Vec::new();
    let mut in_overview_row = false;

    for row in extract_html_rows(html) {
        let cells = extract_html_cells(&row);
        if cells.len() >= 2 {
            let theme_name = html_to_plain_text(&cells[0]);
            in_overview_row = is_theme_overview_name(&theme_name);
            if in_overview_row || is_theme_table_header(&theme_name) || theme_name.is_empty() {
                continue;
            }
            let summary = extract_first_bold_text(&cells[1]).unwrap_or_default();
            let plain_second = html_to_plain_text(&cells[1]);
            let body_text = if !summary.is_empty() {
                plain_second.replacen(&summary, "", 1).trim().to_owned()
            } else {
                plain_second
            };
            entries.push(ThemeRowEntry { theme_name, summary, body_text });
        } else if cells.len() == 1
            && !in_overview_row
            && let Some(last) = entries.last_mut()
        {
            if last.summary.is_empty()
                && let Some(bold) = extract_first_bold_text(&cells[0])
            {
                last.summary = bold;
            }
            let extra_plain = html_to_plain_text(&cells[0]);
            if !extra_plain.is_empty() {
                if !last.body_text.is_empty() {
                    last.body_text.push(' ');
                }
                last.body_text.push_str(&extra_plain);
            }
        }
    }

    let mut hits = Vec::new();
    for entry in entries {
        let summary_text = if !entry.summary.is_empty() { entry.summary.as_str() } else { entry.body_text.as_str() };
        let Some(direction) = extract_direction(summary_text).or_else(|| extract_direction(&entry.body_text)) else { continue };
        let Some(reason_text) = extract_featured_reason(summary_text, &[], stock_index) else { continue };
        for code in stock_index.match_text(&entry.body_text) {
            hits.push(ExtractedNews {
                code,
                direction,
                reason: make_news_reason(item, reason_text.clone(), NewsSourceKind::InfostockTheme, Some(entry.theme_name.clone())),
            });
        }
    }
    hits
}

fn extract_exchange_disclosure(item: &NewsItem, stock_index: &StockNameIndex) -> Vec<ExtractedNews> {
    if DISCLOSURE_EXCLUDES.iter().any(|pattern| item.title.contains(pattern)) {
        return Vec::new();
    }
    let Some(direction) = classify_disclosure_direction(&item.title) else { return Vec::new() };
    let matched_codes = stock_index.match_text(&item.title);
    if matched_codes.is_empty() {
        return Vec::new();
    }
    let Some(reason_text) = extract_disclosure_reason(&item.title, &matched_codes, stock_index) else { return Vec::new() };
    matched_codes
        .into_iter()
        .map(|code| ExtractedNews {
            code,
            direction,
            reason: make_news_reason(item, reason_text.clone(), NewsSourceKind::ExchangeDisclosure, None),
        })
        .collect()
}

fn classify_disclosure_direction(title: &str) -> Option<MoveDirection> {
    if DISCLOSURE_DOWN_PATTERNS.iter().any(|pattern| title.contains(pattern)) {
        return Some(MoveDirection::Down);
    }
    if DISCLOSURE_UP_PATTERNS.iter().any(|pattern| {
        if *pattern == "임상시험" {
            title.contains(pattern)
                && !["중단", "실패", "철회", "취소", "보류"].iter().any(|neg| title.contains(neg))
        } else {
            title.contains(pattern)
        }
    }) {
        return Some(MoveDirection::Up);
    }
    None
}

fn extract_disclosure_reason(title: &str, matched_codes: &[String], stock_index: &StockNameIndex) -> Option<String> {
    let mut text = strip_leading_prefixes(title.trim(), &["(정정)", "[정정]", "(주)", "주식회사"]);
    for code in matched_codes {
        if let Some(name) = stock_index.name_of(code)
            && let Some(rest) = strip_prefix_ascii_ci(text.trim_start(), name)
        {
            text = rest.trim_start().to_owned();
        }
    }
    text = strip_leading_prefixes(&text, &["(주)", "주식회사", "(정정)", "[정정]", "-", ":", ",", "/", "·"]);
    let cleaned = collapse_whitespace(&text);
    (cleaned.chars().count() >= 2).then_some(cleaned)
}

fn strip_leading_prefixes(raw: &str, prefixes: &[&str]) -> String {
    let mut text = raw.trim_start().to_owned();
    loop {
        let trimmed = text.trim_start();
        let Some(rest) = prefixes.iter().find_map(|p| trimmed.strip_prefix(p)) else { break };
        text = rest.trim_start().to_owned();
    }
    text
}

fn extract_direction(text: &str) -> Option<MoveDirection> {
    let mut best: Option<(usize, MoveDirection)> = None;
    let update = |best: &mut Option<(usize, MoveDirection)>, pos: usize, dir: MoveDirection| {
        if best.is_none_or(|(prev_pos, _)| pos > prev_pos) {
            *best = Some((pos, dir));
        }
    };
    for token in UP_DIRECTION_TOKENS {
        if let Some(pos) = text.rfind(token) {
            update(&mut best, pos, MoveDirection::Up);
        }
    }
    for token in DOWN_DIRECTION_TOKENS {
        if let Some(pos) = text.rfind(token) {
            update(&mut best, pos, MoveDirection::Down);
        }
    }
    for (pos, dir) in find_signed_percentages(text) {
        update(&mut best, pos, dir);
    }
    best.map(|(_, dir)| dir)
}

fn split_direction_clauses(text: &str, stock_index: &StockNameIndex) -> Vec<String> {
    let mut parts: Vec<String> = vec![restore_lost_dashes(text)];
    for delim in ["…", "...", " / ", "; ", " 반면 ", "·반면"] {
        parts = parts
            .into_iter()
            .flat_map(|part| part.split(delim).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).collect::<Vec<_>>())
            .collect();
    }
    let mut after_dot = Vec::new();
    for part in parts {
        let dot_pieces: Vec<&str> = part.split('·').map(str::trim).filter(|s| !s.is_empty()).collect();
        if dot_pieces.len() >= 2
            && dot_pieces.iter().all(|piece| !stock_index.match_text(piece).is_empty() && extract_direction(piece).is_some())
        {
            after_dot.extend(dot_pieces.into_iter().map(str::to_owned));
        } else {
            after_dot.push(part);
        }
    }
    let mut expanded = Vec::new();
    for part in after_dot {
        let comma_pieces: Vec<&str> = part.split(", ").map(str::trim).filter(|s| !s.is_empty()).collect();
        if comma_pieces.len() < 2 {
            expanded.push(part);
            continue;
        }
        let mut current = String::new();
        for piece in comma_pieces {
            let starts_new_clause = !current.is_empty()
                && extract_direction(&current).is_some()
                && !stock_index.match_text(piece).is_empty()
                && extract_direction(piece).is_some();
            if starts_new_clause {
                expanded.push(std::mem::take(&mut current));
            }
            if !current.is_empty() {
                current.push_str(", ");
            }
            current.push_str(piece);
        }
        if !current.is_empty() {
            expanded.push(current);
        }
    }
    expanded
}

fn restore_lost_dashes(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    chars
        .iter()
        .enumerate()
        .map(|(index, &ch)| {
            let joins_words = index > 0
                && !chars[index - 1].is_whitespace()
                && chars.get(index + 1).is_some_and(|next| is_hangul(*next) || next.is_ascii_alphanumeric());
            if ch == '?' && joins_words { '…' } else { ch }
        })
        .collect()
}

fn strip_contrast(clause: &str) -> &str {
    ["에도 불구하고 ", "에도 "]
        .iter()
        .find_map(|marker| clause.rfind(marker).map(|pos| clause[pos + marker.len()..].trim_start()))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(clause)
}

fn strip_headline_tags(title: &str) -> String {
    let mut text = title.trim().to_owned();
    for prefix in ["[특징주]", "(특징주)", "특징주★", "★특징주", "[속보]", "[종합]", "(종합)", "[특징주/종합]"] {
        text = text.replace(prefix, " ");
    }
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("특징주") {
        let rest = rest.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '-' | '·' | '|' | ']'));
        return collapse_whitespace(rest);
    }
    collapse_whitespace(trimmed)
}

fn extract_featured_reason(clause: &str, matched_codes: &[String], stock_index: &StockNameIndex) -> Option<String> {
    let text = strip_leading_subject(strip_contrast(clause), matched_codes, stock_index);
    let text = strip_trailing_movement_tail(&text);
    let text = strip_trailing_reason_particles(cut_trailing_subject(&text, stock_index));
    let cleaned = close_quotes(&collapse_whitespace(text.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, ',' | '.' | '·' | ':' | ';' | '-' | '!' | '?')
    })));
    if cleaned.chars().count() < 2 || is_only_movement_or_numbers(&cleaned) || names_only_subjects(&cleaned, stock_index) {
        return None;
    }
    Some(cleaned)
}

fn cut_trailing_subject<'a>(text: &'a str, stock_index: &StockNameIndex) -> &'a str {
    text.rmatch_indices(' ')
        .map(|(pos, _)| (text[..pos].trim_end(), &text[pos..]))
        .find(|(cause, rest)| {
            ["에", "속", "으로"].iter().any(|particle| cause.ends_with(particle)) && names_only_subjects(rest, stock_index)
        })
        .map_or(text, |(cause, _)| cause)
}

fn names_only_subjects(text: &str, stock_index: &StockNameIndex) -> bool {
    const LIST_WORDS: &[&str] = &["등", "및", "관련", "업종", "섹터"];
    stock_index
        .without_names(text)
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '·' | '\'' | '"' | '‘' | '’' | '“' | '”' | '(' | ')'))
        .filter(|token| !token.is_empty())
        .all(|token| LIST_WORDS.contains(&token) || is_only_movement_or_numbers(token) || is_stock_group_word(token))
}

fn close_quotes(text: &str) -> String {
    let mut out = text.to_owned();
    for (open, close) in [('‘', '’'), ('“', '”')] {
        let opened = out.matches(open).count();
        let closed = out.matches(close).count();
        if opened > closed {
            out.push(close);
        } else if closed > opened {
            out = out.replacen(close, "", 1);
        }
    }
    for quote in ['\'', '"'] {
        if out.matches(quote).count() % 2 == 1 {
            if out.ends_with(quote) {
                out.pop();
            } else {
                out.push(quote);
            }
        }
    }
    for (open, close) in [('‘', '’'), ('“', '”'), ('\'', '\''), ('"', '"')] {
        if let Some(inner) = out.strip_prefix(open).and_then(|rest| rest.strip_suffix(close))
            && !inner.contains([open, close])
        {
            return inner.trim().to_owned();
        }
    }
    out
}

fn strip_leading_subject(clause: &str, matched_codes: &[String], stock_index: &StockNameIndex) -> String {
    let trimmed = clause.trim();
    if let Some((head, tail)) = trimmed.split_once(',') {
        let head_trimmed = head.trim();
        if (!stock_index.match_text(head_trimmed).is_empty() || is_group_subject(head_trimmed)) && extract_direction(head_trimmed).is_none() {
            return tail.trim().to_owned();
        }
    }
    let mut text = trimmed.to_owned();
    for code in matched_codes {
        if let Some(name) = stock_index.name_of(code)
            && let Some(rest) = strip_prefix_ascii_ci(text.trim_start(), name)
        {
            text = strip_leading_particle_and_sep(rest).to_owned();
        }
    }
    text
}

fn strip_leading_particle_and_sep(raw: &str) -> &str {
    let mut s = raw.trim_start();
    for p in TWO_CHAR_PARTICLES.iter().chain(ONE_CHAR_PARTICLES.iter()) {
        if let Some(rest) = s.strip_prefix(p)
            && starts_with_non_word(rest)
        {
            s = rest.trim_start();
            break;
        }
    }
    s.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ':' | '-' | '·' | '•'))
}

fn strip_trailing_movement_tail(raw: &str) -> String {
    const TAIL_WORDS: &[&str] = &[
        "동반 강세", "동반 약세", "동반 상승", "동반 하락", "동반 급등", "동반 급락",
        "강세 지속", "약세 지속", "상승 전환", "하락 전환", "강세 전환", "약세 전환",
        "상한가 직행", "하한가 직행", "상한가", "하한가", "초강세", "초약세", "급반등", "급반락",
        "수직상승", "급등세", "급락세", "상승세", "하락세", "오름세", "내림세", "강보합", "약보합",
        "강세", "약세", "급등", "급락", "폭등", "폭락", "상승", "하락", "반등", "반락", "랠리",
        "출발", "마감", "전환", "지속", "행진", "↑", "↓", "▲", "▼",
        "‘강세’", "‘약세’", "‘급등’", "‘급락’", "‘상승’", "‘하락’",
        "'강세'", "'약세'", "'급등'", "'급락'", "'상승'", "'하락'",
        "\"강세\"", "\"약세\"", "\"급등\"", "\"급락\"",
    ];

    let mut text = raw.trim().to_owned();
    loop {
        let trimmed = text.trim_end_matches(|c: char| {
            c.is_whitespace() || matches!(c, '.' | ',' | '!' | '?' | '…' | '·' | '\'' | '"' | '’' | '”')
        });
        let mut changed = false;
        if trimmed.len() != text.len() {
            text = trimmed.to_owned();
            changed = true;
        }
        if let Some(stripped) = strip_trailing_percentage(&text) {
            text = stripped;
            continue;
        }
        for word in TAIL_WORDS {
            if let Some(prefix) = text.strip_suffix(word) {
                text = prefix.trim_end().to_owned();
                changed = true;
                break;
            }
        }
        for filler in HEADLINE_FILLERS {
            if let Some(prefix) = text.strip_suffix(filler)
                && (prefix.is_empty() || prefix.ends_with(char::is_whitespace))
            {
                text = prefix.trim_end().to_owned();
                changed = true;
                break;
            }
        }
        if !changed {
            break;
        }
    }
    text
}

fn strip_trailing_percentage(text: &str) -> Option<String> {
    let trimmed = text.trim_end();
    let without_suffix = trimmed.strip_suffix("%대").or_else(|| trimmed.strip_suffix("%p")).or_else(|| trimmed.strip_suffix('%'))?;
    let bytes = without_suffix.as_bytes();
    let mut start = bytes.len();
    while start > 0 && (bytes[start - 1].is_ascii_digit() || bytes[start - 1] == b'.') {
        start -= 1;
    }
    if start == bytes.len() {
        return None;
    }
    if start > 0 && matches!(bytes[start - 1], b'+' | b'-') {
        start -= 1;
    }
    let before = &without_suffix[..start];
    if before.ends_with(|c: char| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(before.trim_end().to_owned())
}

fn strip_trailing_reason_particles(raw: &str) -> String {
    const SUFFIXES: &[&str] = &["에 힘입어", "힘입어", "영향에", "여파에", "등에", "속에", "으로", "로", "에", "속", "등"];
    let mut text = raw.trim().to_owned();
    for suffix in SUFFIXES {
        if let Some(prefix) = text.strip_suffix(suffix) {
            let candidate = prefix.trim_end();
            if candidate.chars().count() >= 2 {
                text = candidate.to_owned();
                break;
            }
        }
    }
    text
}

fn is_only_movement_or_numbers(text: &str) -> bool {
    strip_trailing_movement_tail(text)
        .chars()
        .all(|c| c.is_whitespace() || c.is_ascii_digit() || matches!(c, '+' | '-' | '.' | '%' | ',' | '·' | '(' | ')'))
}

fn is_group_headline(title: &str) -> bool {
    let cleaned = strip_headline_tags(title);
    let subject = match cleaned.split_once(',') {
        Some((head, _)) if extract_direction(head).is_none() => head.trim(),
        _ => cleaned.as_str(),
    };
    is_group_subject(subject)
}

fn is_group_subject(text: &str) -> bool {
    if GROUP_HEADLINE_MARKERS.iter().any(|marker| text.contains(marker)) {
        return true;
    }
    text.split(|c: char| c.is_whitespace() || matches!(c, ',' | '·' | '[' | ']' | '(' | ')' | ':' | '\'' | '"'))
        .any(is_stock_group_word)
}

fn is_stock_group_word(token: &str) -> bool {
    const NON_GROUP_JU_WORDS: &[&str] = &["우선주", "보통주", "대주주", "자사주", "자기주", "소수주", "신규주"];
    let trimmed = token.trim_end_matches(['들', '가', '는', '은', '도']);
    trimmed.chars().count() >= 3
        && (trimmed.ends_with('株') || (trimmed.ends_with('주') && trimmed.chars().all(is_hangul)))
        && !NON_GROUP_JU_WORDS.contains(&trimmed)
}

fn is_theme_table_header(cell_text: &str) -> bool {
    let compact: String = cell_text.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains("특징테마") || compact.contains("이슈요약") || compact == "테마명" || compact == "테마"
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use domain::KstDate;

    use super::*;

    fn sample_index() -> StockNameIndex {
        StockNameIndex::build(&[
            ("000150".into(), "두산".into()),
            ("034020".into(), "두산에너빌리티".into()),
            ("454910".into(), "두산로보틱스".into()),
            ("034730".into(), "SK".into()),
            ("000660".into(), "SK하이닉스".into()),
            ("001740".into(), "SK네트웍스".into()),
            ("005930".into(), "삼성전자".into()),
            ("012450".into(), "한화에어로스페이스".into()),
        ])
    }

    fn news_item(id: &str, press: &str, title: &str, symbols: &[&str]) -> NewsItem {
        NewsItem {
            id: id.into(),
            date: browser_contract::KstDate(KstDate::new(2026, 11, 23).unwrap()),
            time: "09:15:00".into(),
            seq: "0001".into(),
            press_code: "24".into(),
            category_code: "02".into(),
            press_name: press.into(),
            title: title.into(),
            symbols: symbols.iter().map(|s| (*s).to_owned()).collect(),
            symbol_name: None,
        }
    }

    #[test]
    fn stock_name_index_enforces_longest_match_and_korean_word_boundaries() {
        let index = sample_index();
        assert_eq!(index.match_text("[특징주] 두산에너빌리티, 원전 수주 기대에 5% 급등"), vec!["034020"]);
        assert_eq!(index.match_text("[특징주] 두산로보틱스, 협동로봇 신제품 출시에 강세"), vec!["454910"]);
        assert_eq!(index.match_text("[특징주] 두산2우B, 우선주 강세에 상한가"), Vec::<String>::new());
        assert_eq!(index.match_text("[특징주] 두산에 매수세 유입, 자사주 소각에 강세"), vec!["000150"]);
        assert_eq!(index.match_text("[특징주] SK하이닉스, HBM 수주 확대에 4% 상승"), vec!["000660"]);
        assert_eq!(index.match_text("[특징주] SK네트웍스, AI 사업 재편에 강세"), vec!["001740"]);
        assert_eq!(index.match_text("[특징주] SK, 자사주 소각 결정에 3% 강세"), vec!["034730"]);
        assert_eq!(index.match_text("[특징주] 두산과 SK가 동반 상승"), vec!["000150", "034730"]);
    }

    #[test]
    fn noise_headlines_and_opposite_direction_are_excluded() {
        let index = sample_index();
        for title in [
            "코스피 상승률 상위 20종목",
            "거래대금 상위종목 정리",
            "[인포스탁] 기술적 분석 특징주 - 골든크로스 발생",
            "[특징주] 삼성전자, 소폭 상승세 +3.1%",
            "한국첨단소재(062970) +16.24%, 라온시큐어 +6.59%",
            "증시요약(1) - 코스피 마감시황",
            "장중수급포착 - 삼성전자",
        ] {
            assert!(is_noise_headline("이데일리", title), "{title}");
            let item = news_item("n1", "이데일리", title, &["005930"]);
            assert!(extract_news_from_item(&item, None, &index).is_empty(), "{title}");
        }

        let rising_headline = news_item("n2", "이데일리", "[특징주] 삼성전자, HBM 수주 기대에 5% 급등", &["005930"]);
        let extracted = extract_news_from_item(&rising_headline, None, &index);
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].direction, MoveDirection::Up);
        assert_eq!(extracted[0].reason.reason, "HBM 수주 기대");

        let reversal = news_item("n2b", "이데일리", "[특징주] 삼성전자, 강세 출발 후 차익실현 매물에 반락", &["005930"]);
        let rev_out = extract_news_from_item(&reversal, None, &index);
        assert_eq!(rev_out.len(), 1);
        assert_eq!(rev_out[0].direction, MoveDirection::Down);
    }

    #[test]
    fn split_direction_headlines_and_group_body_skip_contrasting_clauses() {
        let index = sample_index();
        let item = news_item(
            "n3",
            "이데일리",
            "[특징주] 반도체 관세 우려에 삼성전자·SK하이닉스 하락…한화에어로스페이스는 방산 수주에 상승",
            &["005930", "000660", "012450"],
        );
        let by_code: HashMap<_, _> = extract_news_from_item(&item, None, &index)
            .into_iter()
            .map(|e| (e.code, e.direction))
            .collect();
        assert_eq!(by_code.get("005930"), Some(&MoveDirection::Down));
        assert_eq!(by_code.get("000660"), Some(&MoveDirection::Down));
        assert_eq!(by_code.get("012450"), Some(&MoveDirection::Up));

        let comma_item = news_item(
            "n4",
            "이데일리",
            "[특징주] 삼성전자, HBM 수주에 강세, SK하이닉스는 실적 우려에 약세",
            &["005930", "000660"],
        );
        let comma_map: HashMap<_, _> = extract_news_from_item(&comma_item, None, &index)
            .into_iter()
            .map(|e| (e.code, e.direction))
            .collect();
        assert_eq!(comma_map.get("005930"), Some(&MoveDirection::Up));
        assert_eq!(comma_map.get("000660"), Some(&MoveDirection::Down));

        let group_item = news_item("n5", "이데일리", "[특징주] 원전주, 체코 수주 기대감에 강세", &["034020", "005930"]);
        let group_body = "<p>두산에너빌리티가 강세를 보이고 있다. 반면 삼성전자는 차익 매물에 하락했다.</p>";
        let group_hits = extract_news_from_item(&group_item, Some(group_body), &index);
        let group_codes: Vec<&str> = group_hits.iter().map(|h| h.code.as_str()).collect();
        assert_eq!(group_codes, vec!["034020"]);
    }

    #[test]
    fn infostock_featured_and_theme_html_and_disclosures_extract_clean_reasons() {
        let index = sample_index();

        let featured_item = news_item("i1", "인포스탁", "[특징주★] 오전 특징 종목", &[]);
        let featured_html = r#"<table>
            <tr><td rowspan="2"><a href="?code=005930">삼성전자(005930)</a></td><td><b>차세대 AI 메모리 양산 기대감에 상승</b></td></tr>
            <tr><td>상세 본문은 저장하지 않는다.</td></tr>
            <tr><td rowspan="2">SK하이닉스(000660)</td><td><b>외국계 매도 보고서 여파에 하락</b></td></tr>
            <tr><td>상세 본문은 저장하지 않는다.</td></tr>
        </table>"#;
        let featured = extract_news_from_item(&featured_item, Some(featured_html), &index);
        assert_eq!(featured.len(), 2);
        assert_eq!((featured[0].code.as_str(), featured[0].direction, featured[0].reason.reason.as_str()), ("005930", MoveDirection::Up, "차세대 AI 메모리 양산 기대감"));
        assert_eq!((featured[1].code.as_str(), featured[1].direction, featured[1].reason.reason.as_str()), ("000660", MoveDirection::Down, "외국계 매도 보고서"));

        let theme_item = news_item("i2", "인포스탁", "[테마동향] 오전 특징 테마", &[]);
        let theme_html = r#"<table>
            <tr><td>특징 테마</td><td>이 슈 요 약</td></tr>
            <tr><td rowspan="2">원전</td><td><b>체코 원전 본계약 기대감 등에 상승</b></td></tr>
            <tr><td>▷이 같은 소식 속 두산에너빌리티, 두산 등이 상승.</td></tr>
            <tr><td rowspan="2">로봇</td><td><b>로봇 산업 육성 정책 발표에 강세</b></td></tr>
            <tr><td>▷이 같은 소식 속 두산로보틱스, 두산 등이 강세.</td></tr>
        </table>"#;
        let hits = extract_news_from_item(&theme_item, Some(theme_html), &index);
        assert_eq!(hits.len(), 4);
        assert!(hits.iter().any(|h| h.code == "000150" && h.reason.theme_name.as_deref() == Some("원전")));
        assert!(hits.iter().any(|h| h.code == "000150" && h.reason.theme_name.as_deref() == Some("로봇")));

        let up_disc = news_item("d1", "코스피공시", "두산에너빌리티(주) 단일판매ㆍ공급계약체결", &["034020"]);
        let up_res = extract_news_from_item(&up_disc, None, &index);
        assert_eq!(up_res.len(), 1);
        assert_eq!((up_res[0].code.as_str(), up_res[0].direction, up_res[0].reason.reason.as_str()), ("034020", MoveDirection::Up, "단일판매ㆍ공급계약체결"));

        let down_disc = news_item("d2", "코스피공시", "(주)SK 유상증자 결정", &["034730"]);
        let down_res = extract_news_from_item(&down_disc, None, &index);
        assert_eq!((down_res.len(), down_res[0].code.as_str(), down_res[0].direction), (1, "034730", MoveDirection::Down));

        assert!(extract_news_from_item(&news_item("d3", "파생상품공시", "삼성전자 유상증자", &["005930"]), None, &index).is_empty());
        assert!(extract_news_from_item(&news_item("d4", "코스피공시", "삼성전자(주) 기업설명회(IR) 개최", &["005930"]), None, &index).is_empty());
    }

    #[test]
    fn the_surge_summary_table_gives_each_stock_its_own_cause() {
        let index = sample_index();
        let item = news_item("i4", "인포스탁", "증시요약(6) - 특징 상한가 및 급등종목", &["005930"]);
        let row = |code: &str, name: &str, change: &str, streak: &str, cause: &str| {
            format!(r#"<tr><td><b><a href="https://example.test/stockitem?code={code}">{name}<br/>({code})</a><br/>1,000원<br/>(<font>{change}</font>)</b></td><td>{streak}</td><td>{cause}</td></tr>"#)
        };
        let html = format!(
            "<table><tr><td><b>종 목</b></td><td><b>상한가 <br/> 일수</b></td><td><b>사유</b></td></tr><tr></tr>{}{}{}{}{}{}{}{}</table>",
            row("005930", "삼성전자", "+29.87%", "1", "반도체 관련주 상승 속 분기 흑자 전환 모멘텀 지속에 상한가"),
            row("000660", "SK하이닉스", "+29.91%", "1", "신제품 공개 기대감 지속 등에 반도체/ 장비 관련주 상승 속 상 한가"),
            row("034020", "두산에너빌리티", "+27.44%", "", "원전 및 전력설비 테마 상승 속 급등"),
            row("454910", "두산로보틱스", "+29.79%", "3", "공동개발 소식 등에 상한가, 신규 상장 4거래일째 급등"),
            row("012450", "한화에어로스페이스", "+12.02%", "", "방산 테 마 상승속 대규모 수주 결정 등에급등"),
            row("001740", "SK네트웍스", "+16.11%", "", "최대주주 변경 속 급등"),
            row("000150", "두산", "+10.00%", "", "급등"),
            row("999999", "없는종목", "+10.00%", "", "신사업 기대감에 급등"),
        );

        assert!(needs_article_body(&item, &index));
        let hits = extract_news_from_item(&item, Some(&html), &index);

        assert!(hits.iter().all(|hit| hit.direction == MoveDirection::Up && hit.reason.source_kind == NewsSourceKind::InfostockFeatured));
        let found: Vec<(&str, &str)> = hits.iter().map(|hit| (hit.code.as_str(), hit.reason.reason.as_str())).collect();
        assert_eq!(
            found,
            vec![
                ("005930", "분기 흑자 전환 모멘텀 지속"),
                ("000660", "신제품 공개 기대감 지속"),
                ("034020", "원전 및 전력설비 테마 상승"),
                ("454910", "공동개발 소식"),
                ("012450", "대규모 수주 결정"),
                ("001740", "최대주주 변경"),
            ]
        );
    }

    #[test]
    fn the_theme_overview_row_of_an_infostock_theme_table_is_not_a_reason() {
        let index = sample_index();
        let item = news_item("i3", "인포스탁", "증시요약(3) - 특징 테마", &[]);
        let html = r#"<table>
            <tr><td>특징 테마</td><td>이 슈 요 약</td></tr>
            <tr><td rowspan="2">원전</td><td><b>체코 원전 본계약 기대감 등에 상승</b></td></tr>
            <tr><td>▷이 같은 소식 속 두산에너빌리티 등이 상승.</td></tr>
            <tr><td rowspan="2">테마 시황</td><td>▷원전 본계약 기대감 등에 원자력발전 테마 상승. 두산에너빌리티, SK하이닉스 등이 상승.</td></tr>
            <tr><td>▷반면, 삼성전자 등 반도체 관련 테마 하락.</td></tr>
            <tr><td rowspan="2">로봇</td><td><b>로봇 산업 육성 정책 발표에 강세</b></td></tr>
            <tr><td>▷이 같은 소식 속 두산로보틱스 등이 강세.</td></tr>
        </table>"#;

        let hits = extract_news_from_item(&item, Some(html), &index);

        let found: Vec<(&str, Option<&str>, &str)> = hits
            .iter()
            .map(|hit| (hit.code.as_str(), hit.reason.theme_name.as_deref(), hit.reason.reason.as_str()))
            .collect();
        assert_eq!(
            found,
            vec![("034020", Some("원전"), "체코 원전 본계약 기대감"), ("454910", Some("로봇"), "로봇 산업 육성 정책 발표")]
        );
    }

    #[test]
    fn headline_leftovers_are_dropped_and_the_leading_cause_is_used() {
        let index = StockNameIndex::build(&[
            ("005930".into(), "삼성전자".into()),
            ("000660".into(), "SK하이닉스".into()),
            ("005380".into(), "현대차".into()),
            ("000720".into(), "현대건설".into()),
            ("127120".into(), "제이에스링크".into()),
            ("347700".into(), "스피어".into()),
            ("000910".into(), "유니온".into()),
            ("047400".into(), "유니온머티리얼".into()),
        ]);
        let cases = [
            ("[특징주] 현대차, 장중 2%대 강세…이틀 연속 급등 흐름 지속", "005380", None),
            ("[특징주] 현대차, 장 초반 5%대 강세", "005380", None),
            ("[특징주] 美 증시 약세에도 메모리 업황 개선 기대…삼성전자 3%·SK하이닉스 2%↑", "000660", Some("메모리 업황 개선 기대")),
            ("[특징주] 스페이스X 100만기 위성 승인…스피어 등 관련주 급등", "347700", Some("스페이스X 100만기 위성 승인")),
            ("[특징주] 美 대중 반도체 수출통제 강화에 희토류株 '유니온머티리얼·유니온' 급등", "000910", Some("美 대중 반도체 수출통제 강화")),
            ("[특징주] 공공기관 지방이전 기대에 건설주 강세?현대건설 8.67%↑", "000720", Some("공공기관 지방이전 기대")),
            ("[특징주] 제이에스링크, 북미 로봇용 영구자석 수주에 프리마켓서 18%↑", "127120", Some("북미 로봇용 영구자석 수주")),
            ("[특징주] 삼성전자 '리벨리온 투자' 검토 소식에 관련주 급등", "005930", Some("'리벨리온 투자' 검토 소식")),
        ];
        for (title, code, expected) in cases {
            let hits = extract_news_from_item(&news_item("c", "이데일리", title, &[code]), None, &index);
            let reason = hits.iter().find(|hit| hit.code == code).map(|hit| hit.reason.reason.as_str());
            assert_eq!(reason, expected, "{title}");
        }
        assert_eq!(
            extract_featured_reason("1,000억원 규모 주식 소각 결정에 소폭 상승", &[], &index).as_deref(),
            Some("1,000억원 규모 주식 소각 결정")
        );
    }

    #[test]
    fn everyday_word_names_match_only_where_a_stock_name_is_listed() {
        let index = StockNameIndex::build(&[("001680".into(), "대상".into()), ("000720".into(), "현대건설".into())]);
        assert_eq!(index.match_text("지방이전 대상 기관 확정 소식 속 현대건설 등이 상승"), vec!["000720"]);
        assert_eq!(index.match_text("▷이 같은 소식 속 현대건설, 대상 등이 상승"), vec!["000720", "001680"]);
        assert_eq!(index.match_text("[특징주] 대상, 실적 개선에 강세"), vec!["001680"]);
        assert_eq!(index.match_text("규제 대상(001680) 상승"), vec!["001680"]);
    }
}
