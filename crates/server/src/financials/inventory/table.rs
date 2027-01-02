use crate::api::{InventoryParts, InventorySegment};
use super::markup::tables;
use super::Inventory;

const TOTALS: [&str; 9] = ["계", "소계", "합계", "총계", "총합계", "재고자산합계", "재고자산계", "재고자산", "누계"];
const RATIOS: [&str; 4] = ["%", "회전", "비율", "구성비"];
const IN_TRANSIT: &str = "미착";
const MATERIALS: [&str; 12] = ["원재료", "원부재료", "원부자재", "부재료", "원자재", "부자재", "저장품", "소모품", "포장재", "재료", "원료", "연료"];
const IN_PROGRESS: [&str; 7] = ["반제품", "재공품", "반성품", "미성공사", "미완성", "가공중", "재공"];
const FINISHED: [&str; 4] = ["제품", "상품", "완성", "적송품"];
const ADJUSTMENTS: [&str; 4] = ["조정", "미실현", "내부거래", "상계"];
const UNITS: [f64; 4] = [1.0, 1_000.0, 1_000_000.0, 100_000_000.0];
const STATEMENT_ROUNDING: f64 = 500_000.0;
const WIDEST_GAP: f64 = 0.01;
const MOST_LABEL_COLUMNS: usize = 3;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind { Total, Finished, InProgress, Materials, Other }

#[derive(Clone, Copy)]
enum Column { First, Last }

struct Line { segment: String, kind: Kind, value: f64 }

fn squeezed(label: &str) -> String {
    let mut text = label.trim();
    let numbered = text.trim_start_matches(|letter: char| letter.is_ascii_digit());
    if numbered.len() < text.len() && let Some(rest) = numbered.strip_prefix(['.', ')']) { text = rest; }
    let mut kept = String::new();
    while let Some(open) = text.find('(') {
        let Some(length) = text[open..].find(')') else { break; };
        let is_footnote = text[open + 1..open + length].chars().all(|letter| letter.is_ascii_digit() || matches!(letter, '주' | '*' | ' '));
        kept.push_str(if is_footnote { &text[..open] } else { &text[..=open + length] });
        text = &text[open + length + 1..];
    }
    kept.push_str(text);
    kept.chars().filter(|letter| !letter.is_whitespace() && !matches!(letter, '·' | 'ㆍ' | '*')).collect()
}

fn readable(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    let is_spaced_out = words.len() > 1 && words.iter().all(|word| word.chars().count() == 1);
    words.join(if is_spaced_out { "" } else { " " })
}

fn number(text: &str) -> Option<f64> {
    let text: String = text.chars().filter(|letter| !letter.is_whitespace() && *letter != ',').collect();
    if matches!(text.as_str(), "-" | "–" | "―" | "─") { return Some(0.0); }
    let digits = text.trim_start_matches(['(', '△', '▲', '-', '−']);
    let is_negative = digits.len() < text.len();
    let digits = digits.strip_suffix(')').unwrap_or(digits);
    if !digits.starts_with(|letter: char| letter.is_ascii_digit()) || !digits.chars().all(|letter| letter.is_ascii_digit() || letter == '.') { return None; }
    digits.parse::<f64>().ok().map(|value| if is_negative { -value } else { value })
}

fn kind(label: &str) -> Kind {
    if TOTALS.contains(&label) { return Kind::Total; }
    if label.contains(IN_TRANSIT) { return Kind::Materials; }
    let rest = IN_PROGRESS.iter().fold(label.to_owned(), |text, word| text.replace(word, ""));
    let says = |words: &[&str]| words.iter().any(|word| rest.contains(word));
    match (rest.len() < label.len(), says(&MATERIALS), says(&FINISHED)) {
        (true, false, false) => Kind::InProgress,
        (false, true, false) => Kind::Materials,
        (false, false, true) => Kind::Finished,
        _ => Kind::Other,
    }
}

fn is_item_name(label: &str) -> bool {
    let words = IN_PROGRESS.iter().chain(&MATERIALS).chain(&FINISHED);
    let rest = words.fold(label.to_owned(), |text, word| text.replace(word, ""));
    rest.len() < label.len() && rest.chars().all(|letter| matches!(letter, '및' | '/' | ',' | '등'))
}

fn lines(table: &[Vec<String>], column: Column) -> Vec<(String, Line)> {
    table.iter().filter_map(|row| {
        let first = (1..row.len()).find(|index| number(&row[*index]).is_some())?;
        let allowed = match column { Column::First => MOST_LABEL_COLUMNS, Column::Last => 1 };
        let label = &row[first - 1];
        if first > allowed || RATIOS.iter().any(|word| label.contains(word)) { return None; }
        let mut values = row[first..].iter().filter_map(|text| number(text));
        let value = match column { Column::First => values.next()?, Column::Last => values.next_back()? };
        let has_name = first > 1 && number(&row[0]).is_none();
        let (name, label) = (if has_name { row[0].trim() } else { "" }, squeezed(label));
        let kind = kind(&label);
        let group = squeezed(name);
        if is_item_name(&group) { return Some((String::new(), Line { segment: String::new(), kind: if kind == Kind::Total { kind } else { self::kind(&group) }, value })); }
        let is_own_name = has_name && group == label;
        let segment = if is_own_name && kind == Kind::Total { "합계".to_owned() } else if is_own_name { String::new() } else { group };
        Some((name.to_owned(), Line { segment, kind, value }))
    }).collect()
}

fn parts<'a>(lines: impl Iterator<Item = &'a Line>, unit: f64) -> InventoryParts {
    lines.fold(InventoryParts::default(), |mut parts, line| {
        let part = match line.kind { Kind::Finished => &mut parts.finished, Kind::InProgress => &mut parts.in_progress, Kind::Materials => &mut parts.materials, Kind::Other | Kind::Total => &mut parts.other };
        *part += line.value * unit;
        parts
    })
}

fn matches_statement(lines: &[&Line], unit: f64, total: f64) -> bool {
    let gap = (lines.iter().map(|line| line.value).sum::<f64>() * unit - total).abs();
    !lines.is_empty() && gap <= unit * (lines.len() as f64 / 2.0 + 1.0) + STATEMENT_ROUNDING && gap <= total.abs() * WIDEST_GAP
}

fn matches_own_total(lines: &[&Line], segment: &str) -> bool {
    let (totals, items): (Vec<&Line>, Vec<&Line>) = lines.iter().filter(|line| line.segment == segment).partition(|line| line.kind == Kind::Total);
    totals.last().is_some_and(|total| (items.iter().map(|line| line.value).sum::<f64>() - total.value).abs() <= items.len() as f64 / 2.0 + 1.0)
}

fn inventory_in(table: &[Vec<String>], column: Column, total: f64) -> Option<Inventory> {
    let named = lines(table, column);
    let all: Vec<&Line> = named.iter().map(|(_, line)| line).collect();
    let items: Vec<&Line> = all.iter().copied().filter(|line| line.kind != Kind::Total).collect();
    if items.iter().all(|line| line.kind == Kind::Other) { return None; }
    let (whole, split): (Vec<&Line>, Vec<&Line>) = items.iter().partition(|line| TOTALS.contains(&line.segment.as_str()));
    let (unit, chosen) = UNITS.iter().flat_map(|unit| [(*unit, &whole), (*unit, &split)]).find(|(unit, lines)| matches_statement(lines, *unit, total))?;
    let mut segments: Vec<(&str, &str)> = Vec::new();
    for (name, line) in &named {
        let is_segment = !line.segment.is_empty() && !TOTALS.contains(&line.segment.as_str());
        if is_segment && !segments.iter().any(|(known, _)| *known == line.segment) { segments.push((&line.segment, name)); }
    }
    let is_split = segments.len() > 1 && (matches_statement(&split, unit, total) || segments.iter().all(|(segment, _)| matches_own_total(&all, segment)));
    let segments = if is_split { segments } else { Vec::new() };
    let segments: Vec<_> = segments.into_iter().filter(|(segment, _)| !ADJUSTMENTS.iter().any(|word| segment.contains(word))).map(|(segment, name)| InventorySegment { name: readable(name), parts: parts(items.iter().copied().filter(|line| line.segment == segment), unit) }).filter(|segment| segment.parts.total() > 0.0).collect();
    Some(Inventory { whole: parts(chosen.iter().copied(), unit), segments: if segments.len() > 1 { segments } else { Vec::new() } })
}

pub fn read_inventory(markup: &str, total: f64) -> Option<Inventory> {
    if total <= 0.0 { return None; }
    let tables = tables(markup);
    [Column::First, Column::Last].into_iter().find_map(|column| tables.iter().find_map(|table| inventory_in(table, column, total)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn markup(rows: &[&[&str]]) -> String {
        let rows: String = rows.iter().map(|row| format!("<TR>{}</TR>", row.iter().map(|cell| format!("<TD>{cell}</TD>")).collect::<String>())).collect();
        format!("<TABLE><TBODY>{rows}</TBODY></TABLE>")
    }

    fn amounts(parts: &InventoryParts) -> [f64; 4] { [parts.finished, parts.in_progress, parts.materials, parts.other] }

    #[test]
    fn labels_written_in_many_ways_fall_into_four_parts() {
        let of = |label: &str| kind(&squeezed(label));
        for (label, expected) in [
            ("제 품", Kind::Finished), ("제품 및 상품", Kind::Finished), ("2. 상품", Kind::Finished), ("상품(주1)", Kind::Finished), ("완성주택", Kind::Finished),
            ("반제품 및 재공품", Kind::InProgress), ("재 공 품", Kind::InProgress), ("미완성주택", Kind::InProgress),
            ("원 부 재 료", Kind::Materials), ("원재료 / 저장품", Kind::Materials), ("미착상품", Kind::Materials), ("연료 및 재료", Kind::Materials),
            ("용지", Kind::Other), ("제품 및 재공품", Kind::Other), ("소 계", Kind::Total), ("합  계", Kind::Total),
        ] { assert_eq!(of(label), expected, "{label}"); }
        assert_eq!(["(1,234)", "△5", "-7", "-", "8.5", "제3기", "", "4.9%"].map(number), [Some(-1234.0), Some(-5.0), Some(-7.0), Some(0.0), Some(8.5), None, None, None]);
    }

    #[test]
    fn the_first_period_is_split_by_part_and_by_segment_when_it_matches_the_statement() {
        let page = markup(&[
            &["사업부문", "계정과목", "제3기 3분기", "제2기"],
            &["가 부문", "제품", "10", "99"], &["가 부문", "재공품", "20", "99"], &["가 부문", "소 계", "30", "198"],
            &["나 부 문", "원재료", "5", "99"], &["나 부 문", "평가충당금", "(1)", "0"], &["나 부 문", "소 계", "4", "99"],
            &["연결조정", "제품", "(2)", "0"], &["연결조정", "소 계", "(2)", "0"],
            &["총자산대비 재고자산 구성비율(%)", "총자산대비 재고자산 구성비율(%)", "4.9%", "8.1%"],
        ]);
        let found = read_inventory(&page, 32_000_000.0).unwrap();
        assert_eq!(amounts(&found.whole), [8e6, 20e6, 5e6, -1e6]);
        assert_eq!(found.segments.iter().map(|segment| (segment.name.as_str(), amounts(&segment.parts))).collect::<Vec<_>>(), [("가 부문", [10e6, 20e6, 0.0, 0.0]), ("나부문", [0.0, 0.0, 5e6, -1e6])]);
        assert_eq!(read_inventory(&page, 40_000_000.0), None);
    }

    #[test]
    fn segments_that_overlap_are_kept_only_when_each_matches_its_own_total() {
        let page = |own_total: &str| markup(&[
            &["가", "제품", "60"], &["가", "소계", "60"], &["나", "제품", "50"], &["나", "소계", own_total], &["총계", "제품", "100"], &["총계", "소계", "100"],
        ]);
        assert_eq!(read_inventory(&page("50"), 100_000_000.0).unwrap().segments.len(), 2);
        let found = read_inventory(&page("70"), 100_000_000.0).unwrap();
        assert_eq!((found.whole.finished, found.segments.len()), (100e6, 0));
    }

    #[test]
    fn a_valuation_table_gives_the_amount_after_write_downs() {
        let page = markup(&[&["구분", "취득원가", "평가충당금", "장부금액"], &["상품", "1,200", "(200)", "1,000"], &["원재료", "500", "-", "500"], &["합계", "1,700", "(200)", "1,500"]]);
        let found = read_inventory(&page, 1_500_000.0).unwrap();
        assert_eq!(amounts(&found.whole), [1e6, 0.0, 5e5, 0.0]);
        assert!(found.segments.is_empty());
    }

    #[test]
    fn a_first_column_of_item_names_or_row_numbers_is_not_a_segment() {
        let grouped = markup(&[&["제품", "휴대폰", "60"], &["제품", "기타 상품", "10"], &["제품", "소계", "70"], &["원재료", "철판", "40"], &["원재료", "소계", "40"]]);
        let numbered = markup(&[&["1", "제품", "70"], &["2", "원재료", "40"]]);
        for page in [grouped, numbered] {
            let found = read_inventory(&page, 110.0).unwrap();
            assert_eq!((amounts(&found.whole), found.segments.len()), ([70.0, 0.0, 40.0, 0.0], 0));
        }
        let named_after_goods = markup(&[&["석유제품 부문", "제품", "70"], &["원료 사업", "원재료", "40"]]);
        assert_eq!(read_inventory(&named_after_goods, 110.0).unwrap().segments.len(), 2);
    }

    #[test]
    fn a_table_of_something_else_with_the_same_sum_is_not_inventory() {
        assert_eq!(read_inventory(&markup(&[&["현금", "60"], &["매출채권", "40"]]), 100.0), None);
        assert_eq!(read_inventory("", 100.0), None);
    }
}
