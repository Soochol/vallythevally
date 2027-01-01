use std::collections::{HashMap, HashSet};
use std::ops::Range;

use super::model::MoveDirection;

pub(super) const TWO_CHAR_PARTICLES: &[&str] = &[
    "에서", "으로", "까지", "부터", "이나", "이랑", "마저", "조차", "밖에", "처럼", "보다",
];

pub(super) const ONE_CHAR_PARTICLES: &[&str] = &[
    "은", "는", "이", "가", "을", "를", "도", "의", "와", "과", "에", "로", "만", "랑",
];

#[derive(Debug, Clone)]
struct StockEntry {
    code: String,
    upper_name: String,
}

struct NameHit {
    span: Range<usize>,
    code: String,
}

const BRACKETED_CODE_LEN: usize = 8;

#[derive(Debug, Clone)]
pub struct StockNameIndex {
    entries: Vec<StockEntry>,
    code_to_name: HashMap<String, String>,
}

const EVERYDAY_WORD_NAMES: &[&str] = &[
    "대상", "전방", "남성", "태양", "대교", "대동", "선진", "진도", "나노", "레이", "야스", "모비스", "배럴", "레몬",
    "동서", "동방", "성우", "영광", "보령", "신원", "유신", "진영", "유니크", "이지스", "노을", "캐리", "러셀", "조비",
    "우리로", "코디", "포톤", "오로라", "핑거", "제우스", "머큐리",
];

impl StockNameIndex {
    pub fn build(stocks: &[(String, String)]) -> Self {
        Self::build_from_iter(stocks.iter().map(|(c, n)| (c.as_str(), n.as_str())))
    }

    pub fn build_from_map(stocks: &HashMap<String, String>) -> Self {
        Self::build_from_iter(stocks.iter().map(|(c, n)| (c.as_str(), n.as_str())))
    }

    fn build_from_iter<'a>(stocks: impl IntoIterator<Item = (&'a str, &'a str)>) -> Self {
        let mut entries = Vec::new();
        let mut code_to_name = HashMap::new();
        for (code, name) in stocks {
            let trimmed_code = code.trim();
            let trimmed_name = name.trim();
            if trimmed_code.is_empty() || trimmed_name.is_empty() {
                continue;
            }
            code_to_name.insert(trimmed_code.to_owned(), trimmed_name.to_owned());
            entries.push(StockEntry { code: trimmed_code.to_owned(), upper_name: ascii_uppercase(trimmed_name) });
        }
        entries.sort_by(|a, b| b.upper_name.len().cmp(&a.upper_name.len()).then_with(|| a.code.cmp(&b.code)));
        Self { entries, code_to_name }
    }

    pub fn contains_code(&self, code: &str) -> bool {
        self.code_to_name.contains_key(code)
    }

    pub fn name_of(&self, code: &str) -> Option<&str> {
        self.code_to_name.get(code).map(String::as_str)
    }

    pub fn match_text(&self, text: &str) -> Vec<String> {
        let mut hits = self.name_hits(text);
        hits.sort_by(|a, b| a.span.start.cmp(&b.span.start).then_with(|| a.code.cmp(&b.code)));
        let mut seen = HashSet::new();
        hits.into_iter().map(|hit| hit.code).filter(|code| seen.insert(code.clone())).collect()
    }

    pub(super) fn without_names(&self, text: &str) -> String {
        let mut hits = self.name_hits(text);
        hits.sort_by_key(|hit| hit.span.start);
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0;
        for hit in hits {
            if hit.span.start < cursor {
                continue;
            }
            out.push_str(&text[cursor..hit.span.start]);
            out.push(' ');
            cursor = hit.span.end;
        }
        out.push_str(&text[cursor..]);
        out
    }

    fn name_hits(&self, text: &str) -> Vec<NameHit> {
        let upper = ascii_uppercase(text);
        let mut used = vec![false; upper.len()];
        let mut hits: Vec<NameHit> = Vec::new();

        for (pos, code) in find_bracketed_codes(&upper) {
            if self.code_to_name.contains_key(&code) {
                hits.push(NameHit { span: pos..pos + BRACKETED_CODE_LEN, code });
            }
        }

        for entry in &self.entries {
            let needle = entry.upper_name.as_str();
            if needle.is_empty() {
                continue;
            }
            let mut offset = 0;
            while let Some(rel) = upper[offset..].find(needle) {
                let start = offset + rel;
                let end = start + needle.len();
                if !used[start..end].iter().any(|&flag| flag)
                    && has_left_boundary(&upper, start)
                    && has_right_boundary(&upper, end)
                    && (!EVERYDAY_WORD_NAMES.contains(&needle) || stands_as_listed_name(&upper, start, end))
                {
                    used[start..end].fill(true);
                    hits.push(NameHit { span: start..end, code: entry.code.clone() });
                }
                offset = next_char_boundary(&upper, start);
            }
        }

        hits
    }
}

pub(super) fn has_non_common_bracketed_code(text: &str, stock_index: &StockNameIndex) -> bool {
    find_bracketed_codes(&ascii_uppercase(text)).into_iter().any(|(_, code)| !stock_index.contains_code(&code))
}

pub(super) fn find_bracketed_codes(upper: &str) -> Vec<(usize, String)> {
    let bytes = upper.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 7 < bytes.len() {
        let (open, close) = (bytes[i], bytes[i + 7]);
        if (open == b'(' && close == b')') || (open == b'[' && close == b']') {
            let slice = &upper[i + 1..i + 7];
            if is_six_char_code(slice) {
                out.push((i, slice.to_owned()));
                i += 8;
                continue;
            }
        }
        i += 1;
    }
    out
}

pub(super) fn is_six_char_code(s: &str) -> bool {
    s.len() == 6
        && s.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
        && s.bytes().filter(|b| b.is_ascii_digit()).count() >= 4
}

pub(super) fn extract_stock_code_from_cell(cell_html: &str, stock_index: &StockNameIndex) -> Option<String> {
    let upper = ascii_uppercase(cell_html);
    if let Some(pos) = upper.find("CODE=") {
        let code: String = upper[pos + 5..].chars().take(6).collect();
        if is_six_char_code(&code) && stock_index.contains_code(&code) {
            return Some(code);
        }
    }
    let plain = html_to_plain_text(cell_html);
    for (_, code) in find_bracketed_codes(&ascii_uppercase(&plain)) {
        if stock_index.contains_code(&code) {
            return Some(code);
        }
    }
    stock_index.match_text(&plain).into_iter().next()
}

pub(super) fn extract_html_rows(html: &str) -> Vec<String> {
    extract_tag_blocks(html, "tr")
}

pub(super) fn extract_html_cells(row_html: &str) -> Vec<String> {
    let tds = extract_tag_blocks(row_html, "td");
    if !tds.is_empty() { tds } else { extract_tag_blocks(row_html, "th") }
}

pub(super) fn extract_first_bold_text(html: &str) -> Option<String> {
    extract_tag_blocks(html, "b")
        .into_iter()
        .chain(extract_tag_blocks(html, "strong"))
        .map(|inner| html_to_plain_text(&inner))
        .find(|text| !text.is_empty())
}

pub(super) fn non_empty_plain(html: &str) -> Option<String> {
    let plain = html_to_plain_text(html);
    (!plain.is_empty()).then_some(plain)
}

fn extract_tag_blocks(html: &str, tag: &str) -> Vec<String> {
    let lower = ascii_lowercase(html);
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let mut blocks = Vec::new();
    let mut cursor = 0;

    while let Some(rel_open) = lower[cursor..].find(&open_prefix) {
        let open_start = cursor + rel_open;
        let after_name = open_start + open_prefix.len();
        if !matches!(lower.as_bytes().get(after_name).copied(), Some(b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            cursor = after_name;
            continue;
        }
        let Some(rel_gt) = lower[after_name..].find('>') else { break };
        let content_start = after_name + rel_gt + 1;
        let Some(rel_close) = lower[content_start..].find(&close_tag) else { break };
        let content_end = content_start + rel_close;
        blocks.push(html[content_start..content_end].to_owned());
        cursor = content_end + close_tag.len();
    }
    blocks
}

pub fn html_to_plain_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    collapse_whitespace(&decode_html_entities(&out))
}

fn decode_html_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        if let Some(semi) = rest.find(';')
            && let Some(decoded) = decode_single_entity(&rest[1..semi])
        {
            out.push_str(&decoded);
            rest = &rest[semi + 1..];
            continue;
        }
        out.push('&');
        rest = &rest[1..];
    }
    out.push_str(rest);
    out
}

fn decode_single_entity(entity: &str) -> Option<String> {
    match entity {
        "nbsp" => Some(" ".to_owned()),
        "amp" => Some("&".to_owned()),
        "lt" => Some("<".to_owned()),
        "gt" => Some(">".to_owned()),
        "quot" => Some("\"".to_owned()),
        "apos" => Some("'".to_owned()),
        "middot" => Some("·".to_owned()),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32).map(|c| c.to_string())
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string()),
        _ => None,
    }
}

pub(super) fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_space = true;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

pub(super) fn count_signed_percentages(text: &str) -> usize {
    find_signed_percentages(text).len()
}

pub(super) fn find_signed_percentages(text: &str) -> Vec<(usize, MoveDirection)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let dir = match bytes[i] {
            b'+' => Some(MoveDirection::Up),
            b'-' => Some(MoveDirection::Down),
            _ => None,
        };
        if let Some(dir) = dir {
            let mut j = i + 1;
            let mut has_digit = false;
            let mut saw_dot = false;
            while j < bytes.len() {
                if bytes[j].is_ascii_digit() {
                    has_digit = true;
                    j += 1;
                } else if bytes[j] == b'.' && !saw_dot {
                    saw_dot = true;
                    j += 1;
                } else {
                    break;
                }
            }
            if has_digit && j < bytes.len() && bytes[j] == b'%' {
                out.push((i, dir));
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

pub(super) fn find_ignoring_spaces(text: &str, needle: &str) -> Option<Range<usize>> {
    text.char_indices().find_map(|(start, _)| span_ignoring_spaces(text, start, needle))
}

pub(super) fn rfind_ignoring_spaces(text: &str, needle: &str) -> Option<Range<usize>> {
    text.char_indices().rev().find_map(|(start, _)| span_ignoring_spaces(text, start, needle))
}

fn span_ignoring_spaces(text: &str, start: usize, needle: &str) -> Option<Range<usize>> {
    let mut wanted = needle.chars().peekable();
    for (offset, ch) in text[start..].char_indices() {
        if offset > 0 && ch.is_whitespace() {
            continue;
        }
        if wanted.next() != Some(ch) {
            return None;
        }
        if wanted.peek().is_none() {
            return Some(start..start + offset + ch.len_utf8());
        }
    }
    None
}

pub(super) fn ascii_uppercase(text: &str) -> String {
    text.chars().map(|c| c.to_ascii_uppercase()).collect()
}

pub(super) fn strip_prefix_ascii_ci<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    if text.len() < prefix.len() || !text.is_char_boundary(prefix.len()) {
        return None;
    }
    let head = &text[..prefix.len()];
    head.eq_ignore_ascii_case(prefix).then_some(&text[prefix.len()..])
}

fn ascii_lowercase(text: &str) -> String {
    text.chars().map(|c| c.to_ascii_lowercase()).collect()
}

pub(super) fn is_hangul(ch: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&ch) || ('\u{3131}'..='\u{318E}').contains(&ch)
}

fn is_word_char(ch: char) -> bool {
    is_hangul(ch) || ch.is_ascii_alphanumeric()
}

fn has_left_boundary(text: &str, start: usize) -> bool {
    text[..start].chars().next_back().is_none_or(|ch| !is_word_char(ch))
}

pub(super) fn starts_with_non_word(rest: &str) -> bool {
    rest.chars().next().is_none_or(|ch| !is_word_char(ch))
}

fn has_right_boundary(text: &str, end: usize) -> bool {
    let rest = &text[end..];
    if starts_with_non_word(rest) {
        return true;
    }
    for particle in TWO_CHAR_PARTICLES.iter().chain(ONE_CHAR_PARTICLES.iter()) {
        if let Some(after) = rest.strip_prefix(particle)
            && starts_with_non_word(after)
        {
            return true;
        }
    }
    false
}

fn stands_as_listed_name(text: &str, start: usize, end: usize) -> bool {
    let before = text[..start].trim_end();
    let after = text[end..].trim_start();
    if before.ends_with(']') {
        return true;
    }
    let starts_list = before.is_empty()
        || before.ends_with([',', '·', '/', ')', '▷', '…', '.', '\'', '‘'])
        || before.split_whitespace().next_back() == Some("속");
    let continues_list = after.is_empty()
        || after.starts_with([',', '·', '/', '(', '…', '.', '+', '-', '↑', '↓', '\'', '’'])
        || after.starts_with(|c: char| c.is_ascii_digit())
        || after.split_whitespace().next() == Some("등")
        || after.split_whitespace().next() == Some("등이");
    starts_list && continues_list
}

fn next_char_boundary(text: &str, index: usize) -> usize {
    let mut next = index + 1;
    while next < text.len() && !text.is_char_boundary(next) {
        next += 1;
    }
    next
}
