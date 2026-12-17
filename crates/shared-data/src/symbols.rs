use domain::ListingRow;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedRow {
    pub code: String,
    pub name: String,
    pub market_code: String,
    pub company_class_name: String,
    pub nxt_enable: String,
    pub reg_day: String,
    pub audit_info: String,
    #[serde(default)]
    pub state: String,
    pub list_count: String,
}

impl From<&ListingRow> for ListedRow {
    fn from(row: &ListingRow) -> Self {
        ListedRow {
            code: row.code.clone(),
            name: row.name.clone(),
            market_code: row.market_code.clone(),
            company_class_name: row.company_class_name.clone(),
            nxt_enable: row.nxt_enable.clone(),
            reg_day: row.reg_day.clone(),
            audit_info: row.audit_info.clone(),
            state: row.state.clone(),
            list_count: row.list_count.clone(),
        }
    }
}

impl From<&ListedRow> for ListingRow {
    fn from(row: &ListedRow) -> Self {
        ListingRow {
            code: row.code.clone(),
            name: row.name.clone(),
            market_code: row.market_code.clone(),
            company_class_name: row.company_class_name.clone(),
            nxt_enable: row.nxt_enable.clone(),
            reg_day: row.reg_day.clone(),
            audit_info: row.audit_info.clone(),
            state: row.state.clone(),
            list_count: row.list_count.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolsBody {
    pub rows: Vec<ListedRow>,
}

impl SymbolsBody {
    pub fn of(rows: &[ListingRow]) -> SymbolsBody {
        SymbolsBody { rows: rows.iter().map(ListedRow::from).collect() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_written_before_the_state_column_still_reads_with_an_unknown_margin_rate() {
        let old = r#"{"code":"005930","name":"삼성전자","marketCode":"0","companyClassName":"","nxtEnable":"Y","regDay":"19750611","auditInfo":"정상","listCount":"1000"}"#;
        let row: ListedRow = serde_json::from_str(old).unwrap();
        assert_eq!(ListingRow::from(&row).margin_rate(), None);
    }

    #[test]
    fn the_state_label_survives_the_file_in_both_directions() {
        let listed = ListingRow { code: "005930".into(), state: "증거금20%|담보대출|신용가능".into(), ..ListingRow::default() };
        let text = serde_json::to_string(&SymbolsBody::of(std::slice::from_ref(&listed))).unwrap();
        let body: SymbolsBody = serde_json::from_str(&text).unwrap();
        assert_eq!(ListingRow::from(&body.rows[0]), listed);
    }
}
