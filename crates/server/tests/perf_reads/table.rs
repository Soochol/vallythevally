use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use crate::market;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    pub route: String,
    pub request: String,
    pub body: Option<Value>,
    pub data: String,
    pub after: Option<After>,
    pub asks_broker: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct After {
    pub request: String,
    pub data: String,
}

#[derive(Debug, Deserialize)]
struct Table {
    reads: BTreeMap<String, Read>,
}

const CODES_PLACEHOLDER: &str = "{codes:";

impl Read {
    pub fn target(&self) -> String {
        let Some((head, tail)) = self.request.split_once(CODES_PLACEHOLDER) else { return self.request.clone() };
        let (count, rest) = tail.split_once('}').unwrap_or_else(|| panic!("닫는 괄호가 없습니다: {}", self.request));
        let codes = market::codes().into_iter().take(count.parse().unwrap()).collect::<Vec<_>>();
        format!("{head}{}{rest}", codes.join(","))
    }
}

pub fn selected(wanted: &str) -> Vec<(String, Read)> {
    let table: Table = serde_json::from_str(include_str!("reads.json")).unwrap();
    let wanted: Vec<&str> = wanted.split(',').map(str::trim).filter(|id| !id.is_empty()).collect();
    let unknown: Vec<&&str> = wanted.iter().filter(|id| !table.reads.contains_key(**id)).collect();
    assert!(unknown.is_empty(), "표에 없는 조회입니다: {unknown:?}");
    table.reads.into_iter().filter(|(id, _)| wanted.is_empty() || wanted.contains(&id.as_str())).collect()
}
