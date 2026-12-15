use contract::SymbolCode;
use serde::Deserialize;

use crate::account::KisAccountParts;
use crate::wire::{KIS_BALANCE_QUERY, KIS_MORE_PAGES, KIS_OPEN_ORDERS_QUERY};

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct KisCursor {
    pub fk100: String,
    pub nk100: String,
}

#[derive(Deserialize, Default)]
struct CursorFields {
    #[serde(default)]
    ctx_area_fk100: String,
    #[serde(default)]
    ctx_area_nk100: String,
}

fn paged_query(account: &KisAccountParts, fixed: &[(&'static str, &str)], cursor: &KisCursor) -> Vec<(&'static str, String)> {
    let mut query = Vec::with_capacity(fixed.len() + 4);
    query.push(("CANO", account.cano.clone()));
    query.push(("ACNT_PRDT_CD", account.product.clone()));
    query.extend(fixed.iter().map(|(k, v)| (*k, (*v).to_owned())));
    query.push(("CTX_AREA_FK100", cursor.fk100.clone()));
    query.push(("CTX_AREA_NK100", cursor.nk100.clone()));
    query
}

pub fn balance_query(account: &KisAccountParts, cursor: &KisCursor) -> Vec<(&'static str, String)> {
    paged_query(account, &KIS_BALANCE_QUERY, cursor)
}

pub fn open_orders_query(account: &KisAccountParts, cursor: &KisCursor) -> Vec<(&'static str, String)> {
    paged_query(account, &KIS_OPEN_ORDERS_QUERY, cursor)
}

pub fn fills_query(account: &KisAccountParts, from_yyyymmdd: &str, to_yyyymmdd: &str, cursor: &KisCursor) -> Vec<(&'static str, String)> {
    let fixed = [
        ("INQR_STRT_DT", from_yyyymmdd),
        ("INQR_END_DT", to_yyyymmdd),
        ("SLL_BUY_DVSN_CD", "00"),
        ("PDNO", ""),
        ("CCLD_DVSN", "01"),
        ("INQR_DVSN", "00"),
        ("INQR_DVSN_3", "00"),
        ("ORD_GNO_BRNO", ""),
        ("ODNO", ""),
        ("INQR_DVSN_1", ""),
        ("EXCG_ID_DVSN_CD", "ALL"),
    ];
    paged_query(account, &fixed, cursor)
}

pub fn buying_power_query(account: &KisAccountParts, symbol: &SymbolCode, price: u32) -> Vec<(&'static str, String)> {
    vec![
        ("CANO", account.cano.clone()),
        ("ACNT_PRDT_CD", account.product.clone()),
        ("PDNO", symbol.as_str().to_owned()),
        ("ORD_UNPR", price.to_string()),
        ("ORD_DVSN", crate::account::KIS_BUYABLE_ORDER_KIND.to_owned()),
        ("CMA_EVLU_AMT_ICLD_YN", "N".to_owned()),
        ("OVRS_ICLD_YN", "N".to_owned()),
    ]
}

pub fn credit_buying_power_query(account: &KisAccountParts, symbol: &SymbolCode, price: u32) -> Vec<(&'static str, String)> {
    vec![
        ("CANO", account.cano.clone()),
        ("ACNT_PRDT_CD", account.product.clone()),
        ("PDNO", symbol.as_str().to_owned()),
        ("ORD_UNPR", price.to_string()),
        ("ORD_DVSN", crate::account::KIS_BUYABLE_ORDER_KIND.to_owned()),
        ("CRDT_TYPE", crate::order::KIS_CREDIT_BUY_TYPE.to_owned()),
        ("CMA_EVLU_AMT_ICLD_YN", "N".to_owned()),
        ("OVRS_ICLD_YN", "N".to_owned()),
    ]
}

pub fn has_more_pages(tr_cont: Option<&str>) -> bool {
    tr_cont.map(str::trim).is_some_and(|flag| KIS_MORE_PAGES.contains(&flag))
}

pub fn page_cursor(body: &str) -> Option<KisCursor> {
    let fields: CursorFields = serde_json::from_str(body).ok()?;
    Some(KisCursor { fk100: fields.ctx_area_fk100, nk100: fields.ctx_area_nk100 })
}

fn percent_encode(text: &str, out: &mut String) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
}

pub fn path_with_query(path: &str, query: &[(&str, String)]) -> String {
    if query.is_empty() {
        return path.to_owned();
    }
    let mut out = String::with_capacity(path.len() + query.len() * 16);
    out.push_str(path);
    for (index, (key, value)) in query.iter().enumerate() {
        out.push(if index == 0 { '?' } else { '&' });
        percent_encode(key, &mut out);
        out.push('=');
        percent_encode(value, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> KisAccountParts {
        KisAccountParts { cano: "50012356".to_owned(), product: "01".to_owned() }
    }

    #[test]
    fn queries_carry_account_fixed_fields_and_cursor() {
        let cursor = KisCursor { fk100: "FK 1".into(), nk100: "NK+2".into() };
        let balance = balance_query(&account(), &cursor);
        assert_eq!(balance.first(), Some(&("CANO", "50012356".into())));
        assert_eq!(balance.last(), Some(&("CTX_AREA_NK100", "NK+2".into())));
        assert!(balance.contains(&("INQR_DVSN", "02".into())));

        let open = open_orders_query(&account(), &KisCursor::default());
        assert!(open.contains(&("INQR_DVSN_1", "0".into())) && open.contains(&("INQR_DVSN_2", "0".into())));

        let fills = fills_query(&account(), "20261207", "20261207", &cursor);
        assert!(fills.contains(&("INQR_STRT_DT", "20261207".into())) && fills.contains(&("EXCG_ID_DVSN_CD", "ALL".into())));

        let buyable = buying_power_query(&account(), &SymbolCode::parse("005930").unwrap(), 70_000);
        assert!(buyable.contains(&("PDNO", "005930".into())) && buyable.contains(&("ORD_UNPR", "70000".into())) && buyable.contains(&("ORD_DVSN", "01".into())));

        let credit_buyable = credit_buying_power_query(&account(), &SymbolCode::parse("005930").unwrap(), 70_000);
        assert!(credit_buyable.contains(&("PDNO", "005930".into())) && credit_buyable.contains(&("ORD_UNPR", "70000".into())) && credit_buyable.contains(&("ORD_DVSN", "01".into())) && credit_buyable.contains(&("CRDT_TYPE", "21".into())));
    }

    #[test]
    fn path_with_query_percent_encodes_spaces_and_reserved_characters() {
        let encoded = path_with_query("/uapi/test", &[("CANO", "50012356".into()), ("CTX_AREA_FK100", "A B+C%D".into())]);
        assert_eq!(encoded, "/uapi/test?CANO=50012356&CTX_AREA_FK100=A%20B%2BC%25D");
        assert_eq!(path_with_query("/uapi/test", &[]), "/uapi/test");
    }

    #[test]
    fn continuation_flag_and_cursor_extraction_match_kis_rules() {
        assert!(has_more_pages(Some("F")) && has_more_pages(Some(" M ")));
        assert!(!has_more_pages(Some("D")) && !has_more_pages(Some("E")) && !has_more_pages(Some("")) && !has_more_pages(None));
        assert_eq!(page_cursor(r#"{"ctx_area_fk100":"FK","ctx_area_nk100":"NK"}"#), Some(KisCursor { fk100: "FK".into(), nk100: "NK".into() }));
        assert_eq!(page_cursor("nope"), None);
    }
}
