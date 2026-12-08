use super::*;

pub(in crate::etf) fn parse_window(query: &HashMap<String, String>) -> Result<u32, ApiFailure> {
    match query.get("window").map(String::as_str) {
        None | Some("5") => Ok(5),
        Some("1") => Ok(1),
        Some("20") => Ok(20),
        Some("60") => Ok(60),
        Some(other) => Err(ApiFailure::bad_request(format!("window는 1, 5, 20, 60 중 하나입니다: {other}"))),
    }
}

pub(in crate::etf) fn parse_direction(query: &HashMap<String, String>) -> Result<EtfFlowDirection, ApiFailure> {
    match query.get("direction").map(String::as_str) {
        None | Some("inflow") => Ok(EtfFlowDirection::Inflow),
        Some("outflow") => Ok(EtfFlowDirection::Outflow),
        Some("all") => Ok(EtfFlowDirection::All),
        Some(other) => Err(ApiFailure::bad_request(format!("direction은 inflow, outflow, all 중 하나입니다: {other}"))),
    }
}

pub(in crate::etf) fn parse_scope(query: &HashMap<String, String>) -> Result<EtfFlowScope, ApiFailure> {
    match query.get("scope").map(String::as_str) {
        None | Some("all") => Ok(EtfFlowScope::All),
        Some("catalog") => Ok(EtfFlowScope::Catalog),
        Some("active") => Ok(EtfFlowScope::Active),
        Some("passive") => Ok(EtfFlowScope::Passive),
        Some(other) => Err(ApiFailure::bad_request(format!("scope는 all, catalog, active, passive 중 하나입니다: {other}"))),
    }
}

pub(in crate::etf) fn parse_sort(query: &HashMap<String, String>) -> Result<EtfFlowSort, ApiFailure> {
    match query.get("sort").map(String::as_str) {
        None | Some("amount") => Ok(EtfFlowSort::Amount),
        Some("flow_ratio") => Ok(EtfFlowSort::FlowRatio),
        Some("share_pct") => Ok(EtfFlowSort::SharePct),
        Some("aum") => Ok(EtfFlowSort::Aum),
        Some("streak") => Ok(EtfFlowSort::Streak),
        Some(other) => Err(ApiFailure::bad_request(format!("sort는 amount, flow_ratio, share_pct, aum, streak 중 하나입니다: {other}"))),
    }
}

pub(in crate::etf) fn parse_limit(query: &HashMap<String, String>) -> Result<usize, ApiFailure> {
    match query.get("limit").map(String::as_str) {
        None => Ok(100),
        Some(text) => match text.parse::<usize>() {
            Ok(n) if (1..=1000).contains(&n) => Ok(n),
            _ => Err(ApiFailure::bad_request(format!("limit는 1~1000 정수입니다: {text}"))),
        },
    }
}

pub(in crate::etf) fn parse_days(query: &HashMap<String, String>) -> Result<usize, ApiFailure> {
    match query.get("days").map(String::as_str) {
        None | Some("60") => Ok(60),
        Some("20") => Ok(20),
        Some("120") => Ok(120),
        Some("250") => Ok(250),
        Some(other) => Err(ApiFailure::bad_request(format!("days는 20, 60, 120, 250 중 하나입니다: {other}"))),
    }
}
