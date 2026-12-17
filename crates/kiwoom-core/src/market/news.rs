use domain::KstDate;
use serde::{Deserialize, Serialize};

use crate::api_id::ApiId;
use crate::market::{MarketRequest, strip_kiwoom_stock_code};

const MAX_NEWS_SYMBOLS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewsListRequest {
    ssil: String,
    nwgbcd: String,
    schkwd: String,
    jbbsgb: String,
    stk_cd: String,
}

impl NewsListRequest {
    pub fn new(date_yyyymmdd: impl Into<String>, stock_code: impl Into<String>) -> Self {
        Self {
            ssil: date_yyyymmdd.into(),
            nwgbcd: String::new(),
            schkwd: String::new(),
            jbbsgb: String::new(),
            stk_cd: stock_code.into(),
        }
    }
}

impl MarketRequest for NewsListRequest {
    const API_ID: ApiId = ApiId::Ka07020;
    type Response = NewsListResponse;
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct NewsListResponse {
    pub result_list: Vec<NewsListRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct NewsListRow {
    pub ssil: String,
    pub ctim: String,
    pub nwck: String,
    pub nwgbcd: String,
    pub ngbcd: String,
    pub stk_cd: String,
    pub nwobj: String,
    pub nwissr: String,
    pub hnam: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewsArticleRequest {
    dsgb: String,
    ssil: String,
    nwck: String,
    nwgbcd: String,
    ngbcd: String,
}

impl NewsArticleRequest {
    pub fn new(
        date_yyyymmdd: impl Into<String>,
        seq: impl Into<String>,
        press_code: impl Into<String>,
        category_code: impl Into<String>,
    ) -> Self {
        Self {
            dsgb: String::new(),
            ssil: date_yyyymmdd.into(),
            nwck: seq.into(),
            nwgbcd: press_code.into(),
            ngbcd: category_code.into(),
        }
    }
}

impl MarketRequest for NewsArticleRequest {
    const API_ID: ApiId = ApiId::Ka07021;
    type Response = NewsArticleResponse;
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct NewsArticleResponse {
    pub nwbdy: String,
    pub nwobj: String,
    pub nwissr: String,
}

pub fn parse_news_date(ssil: &str) -> Option<String> {
    KstDate::parse_yyyymmdd(ssil.trim()).map(|date| date.to_string())
}

pub fn format_news_time(ctim: &str) -> String {
    let trimmed = ctim.trim();
    if trimmed.len() == 6 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        format!("{}:{}:{}", &trimmed[..2], &trimmed[2..4], &trimmed[4..6])
    } else if trimmed.len() == 4 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        format!("{}:{}:00", &trimmed[..2], &trimmed[2..4])
    } else {
        trimmed.to_owned()
    }
}

pub fn parse_news_symbols(stk_cd: &str) -> Vec<String> {
    let mut symbols = Vec::new();
    for part in stk_cd.split('/') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(code) = strip_kiwoom_stock_code(trimmed) else {
            continue;
        };
        let value = code.as_str().to_owned();
        if !symbols.contains(&value) {
            symbols.push(value);
            if symbols.len() == MAX_NEWS_SYMBOLS {
                break;
            }
        }
    }
    symbols
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn news_requests_serialize_expected_fields_and_route() {
        let list = NewsListRequest::new("20261117", "");
        assert_eq!(NewsListRequest::API_ID, ApiId::Ka07020);
        assert_eq!(NewsListRequest::API_ID.as_str(), "ka07020");
        assert_eq!(NewsListRequest::API_ID.path(), "/api/dostk/news");
        assert_eq!(
            serde_json::to_value(list).unwrap(),
            json!({"ssil": "20261117", "nwgbcd": "", "schkwd": "", "jbbsgb": "", "stk_cd": ""})
        );

        let scoped = NewsListRequest::new("20261117", "005930");
        assert_eq!(serde_json::to_value(scoped).unwrap()["stk_cd"], json!("005930"));

        let article = NewsArticleRequest::new("20261117", "00083000", "24", "02");
        assert_eq!(NewsArticleRequest::API_ID, ApiId::Ka07021);
        assert_eq!(NewsArticleRequest::API_ID.as_str(), "ka07021");
        assert_eq!(NewsArticleRequest::API_ID.path(), "/api/dostk/news");
        assert_eq!(
            serde_json::to_value(article).unwrap(),
            json!({"dsgb": "", "ssil": "20261117", "nwck": "00083000", "nwgbcd": "24", "ngbcd": "02"})
        );
    }

    #[test]
    fn news_responses_parse_and_default_missing_fields() {
        let list: NewsListResponse = serde_json::from_value(json!({
            "result_list": [{
                "ssil": "20261117",
                "ctim": "091530",
                "nwck": "00000001",
                "nwgbcd": "24",
                "ngbcd": "02",
                "stk_cd": "005930_AL/000660_NX",
                "nwobj": "Synthetic headline 1",
                "nwissr": "SyntheticPress",
                "nwissgb": "1",
                "hnam": "Alpha Corp",
                "nwadgb": "0"
            }]
        }))
        .unwrap();
        assert_eq!(list.result_list.len(), 1);
        assert_eq!(list.result_list[0].nwobj, "Synthetic headline 1");
        assert_eq!(list.result_list[0].nwissr, "SyntheticPress");
        assert_eq!(list.result_list[0].hnam, "Alpha Corp");

        let empty_list: NewsListResponse = serde_json::from_value(json!({})).unwrap();
        assert!(empty_list.result_list.is_empty());

        let blank_row: NewsListResponse = serde_json::from_value(json!({"result_list": [{}]})).unwrap();
        assert_eq!(blank_row.result_list, vec![NewsListRow::default()]);

        let article: NewsArticleResponse = serde_json::from_value(json!({
            "nwbdy": "<p>Synthetic body</p>",
            "nwobj": "Synthetic headline 1",
            "nwissr": "SyntheticPress",
            "nwissgb": "1",
            "nwadgb": "1"
        }))
        .unwrap();
        assert_eq!(article.nwbdy, "<p>Synthetic body</p>");
        assert_eq!(article.nwobj, "Synthetic headline 1");
        assert_eq!(article.nwissr, "SyntheticPress");

        let empty_article: NewsArticleResponse = serde_json::from_value(json!({})).unwrap();
        assert_eq!(empty_article, NewsArticleResponse::default());
    }

    #[test]
    fn news_date_time_and_symbol_helpers_normalize_inputs() {
        assert_eq!(parse_news_date("20261117"), Some("2026-11-17".into()));
        assert_eq!(parse_news_date(" 20240229 "), Some("2024-02-29".into()));
        assert_eq!(parse_news_date("20260230"), None);
        assert_eq!(parse_news_date("2026-11-17"), None);
        assert_eq!(parse_news_date(""), None);

        assert_eq!(format_news_time("091530"), "09:15:30");
        assert_eq!(format_news_time(" 0915 "), "09:15:00");
        assert_eq!(format_news_time(" 09:15 "), "09:15");
        assert_eq!(format_news_time(""), "");

        assert_eq!(
            parse_news_symbols(" 005930_AL / 000660_NX / 005930 / / bad / 035420 / 005380 / 051910 / 068270 "),
            vec!["005930", "000660", "035420", "005380", "051910"]
        );
        assert!(parse_news_symbols(" / ").is_empty());
    }
}
