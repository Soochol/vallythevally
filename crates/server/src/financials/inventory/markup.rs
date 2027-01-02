const MOST_SPANNED: usize = 64;

#[derive(Default)]
struct Cell { text: String, columns: usize, rows: usize }

#[derive(Default)]
struct OpenTable { rows: Vec<Vec<Cell>>, cell: Option<Cell> }

impl OpenTable {
    fn close_cell(&mut self) {
        let Some(mut cell) = self.cell.take() else { return; };
        cell.text = cell.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if self.rows.is_empty() { self.rows.push(Vec::new()); }
        self.rows.last_mut().unwrap().push(cell);
    }

    fn open_cell(&mut self, tag: &str) {
        self.close_cell();
        self.cell = Some(Cell { text: String::new(), columns: span(tag, "colspan"), rows: span(tag, "rowspan") });
    }

    fn grid(mut self) -> Vec<Vec<String>> {
        self.close_cell();
        let mut held: Vec<(String, usize)> = Vec::new();
        self.rows.into_iter().map(|row| {
            let mut line = Vec::new();
            let mut cells = row.into_iter();
            loop {
                let column = line.len();
                if let Some((text, left)) = held.get_mut(column).filter(|(_, left)| *left > 0) {
                    *left -= 1;
                    line.push(text.clone());
                    continue;
                }
                let Some(cell) = cells.next() else {
                    if held.iter().skip(column).any(|(_, left)| *left > 0) { line.push(String::new()); continue; }
                    break;
                };
                for offset in 0..cell.columns {
                    line.push(cell.text.clone());
                    if cell.rows > 1 {
                        if held.len() <= column + offset { held.resize(column + offset + 1, (String::new(), 0)); }
                        held[column + offset] = (cell.text.clone(), cell.rows - 1);
                    }
                }
            }
            line
        }).collect()
    }
}

fn span(tag: &str, name: &str) -> usize {
    let value = tag.split_once(name).map_or("", |(_, rest)| rest).trim_start_matches(['=', '"', '\'', ' ']);
    let digits: String = value.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().unwrap_or(1).clamp(1, MOST_SPANNED)
}

pub(in crate::financials) fn decoded(text: &str) -> String {
    [("&nbsp;", " "), ("&#160;", " "), ("&cr;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&middot;", "·"), ("&amp;", "&")].iter().fold(text.to_owned(), |text, (entity, letter)| text.replace(entity, letter))
}

pub fn tables(markup: &str) -> Vec<Vec<Vec<String>>> {
    let mut found = Vec::new();
    let mut open: Vec<OpenTable> = Vec::new();
    let mut rest = markup;
    while let Some(start) = rest.find('<') {
        if let Some(cell) = open.last_mut().and_then(|table| table.cell.as_mut()) { cell.text.push_str(&decoded(&rest[..start])); }
        let Some(length) = rest[start..].find('>') else { break; };
        let tag = rest[start + 1..start + length].to_ascii_lowercase();
        rest = &rest[start + length + 1..];
        let name = tag.split(|letter: char| letter.is_whitespace() || letter == '/').find(|part| !part.is_empty()).unwrap_or("");
        if name == "table" {
            if !tag.starts_with('/') { open.push(OpenTable::default()); }
            else if let Some(table) = open.pop() { found.push(table.grid()); }
            continue;
        }
        let Some(table) = open.last_mut() else { continue; };
        match (name, tag.starts_with('/')) {
            ("tr", false) => { table.close_cell(); table.rows.push(Vec::new()); }
            ("td" | "th" | "te" | "tu", false) => table.open_cell(&tag),
            ("td" | "th" | "te" | "tu" | "tr", true) => table.close_cell(),
            _ => if let Some(cell) = table.cell.as_mut() && matches!(name, "br" | "p") { cell.text.push(' '); },
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spanned_cells_fill_every_row_and_column_they_cover() {
        let found = tables(r#"<P>표</P><TABLE BORDER="1"><TBODY><TR><TH ROWSPAN="2">부문</TH><TH>항목</TH><TH COLSPAN="2">금액</TH></TR><TR><TD>제&nbsp;품</TD><TE ALIGN="RIGHT">1,000</TE><TU>-</TU></TR></TBODY></TABLE>"#);
        assert_eq!(found, [[["부문", "항목", "금액", "금액"], ["부문", "제 품", "1,000", "-"]]]);
    }

    #[test]
    fn a_table_inside_a_cell_is_read_on_its_own_and_a_cut_document_does_not_panic() {
        let found = tables("<table><tr><td>밖<table><tr><td>안</td></tr></table></td><td>1</td></tr></table><table><tr><td rowspan='9'>끝");
        assert_eq!(found, [vec![vec!["안".to_owned()]], vec![vec!["밖".to_owned(), "1".to_owned()]]]);
    }
}
