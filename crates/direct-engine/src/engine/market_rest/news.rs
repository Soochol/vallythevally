use std::collections::HashSet;

use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use browser_contract::{NewsArticle, NewsItem, NewsPage};
use domain::KstDate;
use kiwoom_core::market::MarketRequest;
use kiwoom_core::market::news::{NewsArticleRequest, NewsArticleResponse, NewsListRequest, NewsListResponse, format_news_time, parse_news_symbols};

use crate::event::MarketQueryError;

use super::intraday::parse_stock;
use super::{JobStep, MarketAnswer, MarketHttpSpec, encode_json};

const MAX_KEY_BYTES: usize = 64;
const MAX_NEXT_KEY_BYTES: usize = 256;
const MAX_PART_BYTES: usize = 64;

fn parse_yyyymmdd(raw: &str) -> Result<String, MarketQueryError> {
    raw.parse::<browser_contract::KstDate>().map_err(|_| MarketQueryError::InvalidRequest).map(|date| date.0.yyyymmdd())
}

fn validate_part(raw: &str) -> Result<(), MarketQueryError> {
    if raw.is_empty() || raw.len() > MAX_PART_BYTES || raw.contains(':') || raw.chars().any(char::is_control) {
        return Err(MarketQueryError::InvalidRequest);
    }
    Ok(())
}

fn parse_cursor(raw: &str) -> Result<(KeyId, String), MarketQueryError> {
    let (key_str, next_key) = raw.split_once(':').ok_or(MarketQueryError::InvalidRequest)?;
    if key_str.is_empty() || key_str.len() > MAX_KEY_BYTES || !key_str.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(MarketQueryError::InvalidRequest);
    }
    if next_key.is_empty() || next_key.len() > MAX_NEXT_KEY_BYTES || next_key.chars().any(char::is_control) {
        return Err(MarketQueryError::InvalidRequest);
    }
    let key = KeyId::from_base64url(key_str).map_err(|_| MarketQueryError::InvalidRequest)?;
    Ok((key, next_key.to_owned()))
}

fn optional_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) struct NewsListJob {
    sent_next_key: Option<String>,
}

impl NewsListJob {
    pub(super) fn start(date: &str, symbol: Option<&str>, cursor: Option<&str>) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let yyyymmdd = parse_yyyymmdd(date)?;
        let stock_code = match symbol {
            Some(raw) => parse_stock(raw)?.as_str().to_owned(),
            None => String::new(),
        };
        let (pin_key, continue_key) = match cursor {
            Some(raw) => {
                let (key, next_key) = parse_cursor(raw)?;
                (Some(key), Some(next_key))
            }
            None => (None, None),
        };
        let body = serde_json::to_string(&NewsListRequest::new(yyyymmdd, stock_code)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: NewsListRequest::API_ID, body, continue_key: continue_key.clone(), priority: Priority::Screen, pin_key };
        Ok((NewsListJob { sent_next_key: continue_key }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<NewsListResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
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
            if validate_part(seq).is_err() || validate_part(press_code).is_err() || validate_part(category_code).is_err() || title.is_empty() {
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
        let next_cursor = answer
            .next_key
            .as_deref()
            .map(str::trim)
            .filter(|next| !next.is_empty() && Some(*next) != self.sent_next_key.as_deref())
            .map(|next| format!("{}:{next}", answer.key.to_base64url()));
        JobStep::Done(encode_json(&NewsPage { items, next_cursor }))
    }
}

pub(super) struct NewsArticleJob {
    id: String,
}

impl NewsArticleJob {
    pub(super) fn start(date: &str, seq: &str, press_code: &str, category_code: &str) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let yyyymmdd = parse_yyyymmdd(date)?;
        validate_part(seq)?;
        validate_part(press_code)?;
        validate_part(category_code)?;
        let body = serde_json::to_string(&NewsArticleRequest::new(&yyyymmdd, seq, press_code, category_code)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: NewsArticleRequest::API_ID, body, continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((NewsArticleJob { id: format!("{yyyymmdd}:{seq}:{press_code}:{category_code}") }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<NewsArticleResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        let article = NewsArticle {
            id: self.id.clone(),
            press_name: optional_text(&response.nwissr),
            title: optional_text(&response.nwobj),
            body_html: response.nwbdy,
        };
        JobStep::Done(encode_json(&article))
    }
}
