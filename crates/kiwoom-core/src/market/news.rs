use std::collections::HashSet;

use browser_contract::{NewsArticle, NewsItem};
use domain::KstDate;
use serde::{Deserialize, Serialize};

use crate::api_id::ApiId;
use crate::market::{MarketRequest, strip_kiwoom_stock_code};

const MAX_NEWS_SYMBOLS: usize = 5;
pub const MAX_NEWS_PART_BYTES: usize = 64;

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

pub fn is_valid_news_part(raw: &str) -> bool {
    !raw.is_empty() && raw.len() <= MAX_NEWS_PART_BYTES && !raw.contains(':') && !raw.chars().any(char::is_control)
}

fn optional_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub fn news_items_from_response(response: NewsListResponse) -> Vec<NewsItem> {
    let mut seen = HashSet::new();
    let mut items = Vec::with_capacity(response.result_list.len());
    for row in response.result_list {
        let ssil = row.ssil.trim();
        let Some(date) = KstDate::parse_yyyymmdd(ssil) else {
            continue;
        };
        let seq = row.nwck.trim();
        let press_code = row.nwgbcd.trim();
        let category_code = row.ngbcd.trim();
        let title = row.nwobj.trim();
        if !is_valid_news_part(seq) || !is_valid_news_part(press_code) || !is_valid_news_part(category_code) || title.is_empty() {
            continue;
        }
        let id = format!("{ssil}:{seq}:{press_code}:{category_code}");
        if !seen.insert(id.clone()) {
            continue;
        }
        items.push(NewsItem {
            id,
            date: browser_contract::KstDate(date),
            time: format_news_time(&row.ctim),
            seq: seq.to_owned(),
            press_code: press_code.to_owned(),
            category_code: category_code.to_owned(),
            press_name: row.nwissr.trim().to_owned(),
            title: title.to_owned(),
            symbols: parse_news_symbols(&row.stk_cd),
            symbol_name: optional_text(&row.hnam),
        });
    }
    items
}

pub fn news_article_from_response(id: String, response: NewsArticleResponse) -> NewsArticle {
    NewsArticle {
        id,
        press_name: optional_text(&response.nwissr),
        title: optional_text(&response.nwobj),
        body_html: response.nwbdy,
    }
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
    fn news_time_and_symbol_helpers_normalize_inputs() {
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

    #[test]
    fn news_part_validation_rejects_empty_long_colon_and_control_chars() {
        assert!(is_valid_news_part("00083000"));
        assert!(is_valid_news_part(&"a".repeat(MAX_NEWS_PART_BYTES)));
        assert!(!is_valid_news_part(""));
        assert!(!is_valid_news_part(&"a".repeat(MAX_NEWS_PART_BYTES + 1)));
        assert!(!is_valid_news_part("24:02"));
        assert!(!is_valid_news_part("24\n02"));
        assert!(!is_valid_news_part("24\r"));
    }

    #[test]
    fn news_items_from_response_normalizes_filters_invalid_rows_and_dedupes() {
        let response = NewsListResponse {
            result_list: vec![
                NewsListRow {
                    ssil: " 20261117 ".into(),
                    ctim: "091530".into(),
                    nwck: " 0001 ".into(),
                    nwgbcd: " 24 ".into(),
                    ngbcd: " 02 ".into(),
                    stk_cd: "005930_AL/000660_NX".into(),
                    nwobj: " Synthetic headline 1 ".into(),
                    nwissr: " PressA ".into(),
                    hnam: " Alpha Corp ".into(),
                },
                NewsListRow {
                    ssil: "20261117".into(),
                    ctim: "091530".into(),
                    nwck: "0001".into(),
                    nwgbcd: "24".into(),
                    ngbcd: "02".into(),
                    stk_cd: "005930".into(),
                    nwobj: "Duplicate row".into(),
                    nwissr: "PressA".into(),
                    hnam: "Alpha Corp".into(),
                },
                NewsListRow {
                    ssil: "20260230".into(),
                    ctim: "091500".into(),
                    nwck: "0002".into(),
                    nwgbcd: "24".into(),
                    ngbcd: "02".into(),
                    stk_cd: "005930".into(),
                    nwobj: "Invalid date".into(),
                    nwissr: "PressA".into(),
                    hnam: String::new(),
                },
                NewsListRow {
                    ssil: "20261117".into(),
                    ctim: "091500".into(),
                    nwck: "bad:seq".into(),
                    nwgbcd: "24".into(),
                    ngbcd: "02".into(),
                    stk_cd: String::new(),
                    nwobj: "Invalid part".into(),
                    nwissr: "PressA".into(),
                    hnam: String::new(),
                },
                NewsListRow {
                    ssil: "20261117".into(),
                    ctim: "091500".into(),
                    nwck: "0003".into(),
                    nwgbcd: "24".into(),
                    ngbcd: "02".into(),
                    stk_cd: String::new(),
                    nwobj: "   ".into(),
                    nwissr: "PressA".into(),
                    hnam: String::new(),
                },
                NewsListRow {
                    ssil: "20261117".into(),
                    ctim: "0910".into(),
                    nwck: "0004".into(),
                    nwgbcd: "24".into(),
                    ngbcd: "02".into(),
                    stk_cd: String::new(),
                    nwobj: "Second valid".into(),
                    nwissr: "PressB".into(),
                    hnam: "  ".into(),
                },
            ],
        };
        let items = news_items_from_response(response);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0], NewsItem {
            id: "20261117:0001:24:02".into(),
            date: browser_contract::KstDate(KstDate::new(2026, 11, 17).unwrap()),
            time: "09:15:30".into(),
            seq: "0001".into(),
            press_code: "24".into(),
            category_code: "02".into(),
            press_name: "PressA".into(),
            title: "Synthetic headline 1".into(),
            symbols: vec!["005930".into(), "000660".into()],
            symbol_name: Some("Alpha Corp".into()),
        });
        assert_eq!(items[1], NewsItem {
            id: "20261117:0004:24:02".into(),
            date: browser_contract::KstDate(KstDate::new(2026, 11, 17).unwrap()),
            time: "09:10:00".into(),
            seq: "0004".into(),
            press_code: "24".into(),
            category_code: "02".into(),
            press_name: "PressB".into(),
            title: "Second valid".into(),
            symbols: Vec::new(),
            symbol_name: None,
        });
    }

    #[test]
    fn news_article_from_response_trims_optional_fields_and_keeps_body_html() {
        let filled = news_article_from_response(
            "20261117:0001:24:02".into(),
            NewsArticleResponse {
                nwissr: " PressA ".into(),
                nwobj: " Headline ".into(),
                nwbdy: "<p>Body</p>".into(),
            },
        );
        assert_eq!(filled, NewsArticle {
            id: "20261117:0001:24:02".into(),
            press_name: Some("PressA".into()),
            title: Some("Headline".into()),
            body_html: "<p>Body</p>".into(),
        });

        let blank = news_article_from_response(
            "20261117:0002:24:02".into(),
            NewsArticleResponse {
                nwissr: "   ".into(),
                nwobj: String::new(),
                nwbdy: String::new(),
            },
        );
        assert_eq!(blank, NewsArticle {
            id: "20261117:0002:24:02".into(),
            press_name: None,
            title: None,
            body_html: String::new(),
        });
    }
}
