use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use domain::{KstDate, StockCode, Symbol};
use shared_data::move_reasons::history::{HistoryDay, HistoryMove, HistoryReason, history_path, read_history};
use shared_data::move_reasons::{NewsReason, NewsSourceKind, ReasonDetail};

use crate::api;
use crate::collected_host::CollectedHost;
use crate::http::ApiFailure;

use super::{detail_view, direction_view, internal_error, requested_stock};

const DEFAULT_DAYS: usize = 30;
const MAX_DAYS: usize = 100;

#[derive(Debug, Clone, Copy)]
struct HistoryQuery {
    before: KstDate,
    limit: usize,
}

impl HistoryQuery {
    fn parse(query: &HashMap<String, String>, today: KstDate) -> Result<Self, ApiFailure> {
        let before = match query.get("before") {
            None => today,
            Some(raw) => KstDate::parse_yyyymmdd(raw).ok_or_else(|| ApiFailure::bad_request("before는 YYYYMMDD 날짜여야 합니다"))?.min(today),
        };
        let limit = match query.get("limit") {
            None => DEFAULT_DAYS,
            Some(raw) => match raw.parse::<usize>() {
                Ok(parsed) if (1..=MAX_DAYS).contains(&parsed) => parsed,
                _ => return Err(ApiFailure::bad_request(format!("limit은 1에서 {MAX_DAYS} 사이 정수여야 합니다"))),
            },
        };
        Ok(Self { before, limit })
    }
}

pub(super) async fn move_reason_history<H: CollectedHost>(
    State(st): State<Arc<H>>,
    AxumPath(code): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<api::MoveReasonHistory>, H::Failure> {
    st.answer(async {
        let stock = requested_stock(&code)?;
        let range = HistoryQuery::parse(&query, st.clock().now().kst_date())?;
        let days = match st.collector_paths().shared_dir().map(Path::to_path_buf) {
            None => Vec::new(),
            Some(shared_dir) => {
                let path = history_path(&shared_dir, stock.as_str());
                tokio::task::spawn_blocking(move || read_history(&path, range.before, range.limit))
                    .await
                    .map_err(|e| internal_error("등락 이유 이력을 읽는 작업이 중단되었습니다", e.to_string()))?
                    .map_err(|e| internal_error("등락 이유 이력을 읽지 못했습니다", e.to_string()))?
            }
        };
        Ok(history_view(stock, days))
    })
    .await
    .map(Json)
}

fn history_view(stock: StockCode, days: Vec<HistoryDay>) -> api::MoveReasonHistory {
    api::MoveReasonHistory {
        symbol: api::SymbolCode(Symbol::Stock(stock).as_wire()),
        days: days
            .into_iter()
            .map(|day| api::MoveReasonHistoryDay { date: api::KstDate(day.date), moves: day.moves.into_iter().map(move_view).collect() })
            .collect(),
    }
}

fn move_view(moved: HistoryMove) -> api::MoveReasonHistoryMove {
    api::MoveReasonHistoryMove {
        direction: direction_view(moved.direction),
        peak_change_pct: moved.peak_change_pct,
        reasons: moved.reasons.into_iter().map(item_view).collect(),
    }
}

fn item_view(mut reason: HistoryReason) -> api::MoveReasonHistoryItem {
    if let ReasonDetail::News(news) = &mut reason.detail
        && let Some(title) = title_in_place_of_fragment(news)
    {
        news.reason = title;
    }
    api::MoveReasonHistoryItem { since: api::UnixSeconds(reason.first_at), held_secs: reason.held_secs, detail: detail_view(&reason.detail) }
}

pub(super) fn title_in_place_of_fragment(news: &NewsReason) -> Option<String> {
    let title_is_generic = matches!(news.source_kind, NewsSourceKind::InfostockFeatured | NewsSourceKind::InfostockTheme);
    (!title_is_generic && !news.article_title.is_empty() && !is_whole_phrase(&news.reason)).then(|| news.article_title.clone())
}

const LIST_WORDS: [&str; 3] = ["등", "및", "속"];
const FILLER_WORDS: [&str; 11] = ["장", "장중", "초", "초반", "장초반", "후반", "장후반", "한때", "오전", "오후", "현재"];
const DANGLING_WORDS: [&str; 7] = ["대비", "후", "뒤", "연", "속", "등", "및"];
const DANGLING_ENDINGS: [&str; 5] = ["에", "에서", "마켓서", "장서", "거래일만"];
const BARE_WORD_MAX_CHARS: usize = 2;
const MOVEMENT_WORDS: [&str; 12] = ["상한가", "하한가", "급등", "급락", "강세", "약세", "상승", "하락", "폭등", "폭락", "신고가", "신저가"];
const JOINERS: [char; 4] = ['ㆍ', '·', '?', '…'];

fn is_whole_phrase(reason: &str) -> bool {
    let words: Vec<&str> = reason.split_whitespace().collect();
    let (Some(first), Some(last)) = (words.first(), words.last()) else {
        return false;
    };
    !(words.len() == 1 && first.chars().count() <= BARE_WORD_MAX_CHARS
        || LIST_WORDS.contains(first)
        || words.iter().all(|word| FILLER_WORDS.contains(word))
        || DANGLING_WORDS.contains(last)
        || DANGLING_ENDINGS.iter().any(|ending| last.ends_with(ending))
        || starts_with_a_cut_off_move(first)
        || joins_words_with_a_question_mark(reason)
        || has_unbalanced_quotes(reason))
}

fn starts_with_a_cut_off_move(word: &str) -> bool {
    let number_len = word.find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '+' | '-'))).unwrap_or(word.len());
    let after_percentage = word[number_len..].strip_prefix('%').filter(|_| number_len > 0);
    MOVEMENT_WORDS
        .iter()
        .find_map(|movement| word.strip_prefix(movement))
        .or(after_percentage)
        .is_some_and(|rest| rest.starts_with(JOINERS))
}

fn joins_words_with_a_question_mark(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    chars.windows(3).any(|w| w[0].is_alphanumeric() && w[1] == '?' && w[2].is_alphanumeric())
}

fn has_unbalanced_quotes(text: &str) -> bool {
    let count = |quote: char| text.matches(quote).count();
    count('\'') % 2 == 1 || count('"') % 2 == 1 || count('‘') != count('’') || count('“') != count('”')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_fragments_are_told_apart_from_whole_phrases() {
        for fragment in [
            "",
            "등 희토류株",
            "등 관련주",
            "상한가ㆍLS에코에너지",
            "상한가?“내년 수익성 개선 기대”",
            "3%·SK하이닉스",
            "韓·페루 협력에 조선주 동반 강세?HD한국조선해양",
            "리벨리온 투자' 검토 소식에 관련주",
            "코스피 8% 폭락에도 대명에너지·금양그린파워·강원에너지 ‘빨간불",
            "장중",
            "장 초반",
            "북미 로봇용 영구자석 수주에 프리마켓서",
            "상장 첫날 공모가 대비",
            "5거래일간 23% 급등 후",
            "비트코인 전량 매각에 3거래일 연",
            "상장",
            "8거래일만",
        ] {
            assert!(!is_whole_phrase(fragment), "{fragment}");
        }
        for phrase in [
            "HBM 공급 계약",
            "100억원 추가 투자 유치 소식",
            "‘CES 2027’ 기대감",
            "단일판매ㆍ공급계약체결",
            "[투자주의]투자경고종목 지정예고",
            "인도네시아 가스전 지분 인수·실적 성장 기대",
            "코스닥 상장 첫날",
            "실적우려",
            "최대주주 312억 매도 소식",
            "자기 전환사채 만기전 취득 결정(제11회차)",
        ] {
            assert!(is_whole_phrase(phrase), "{phrase}");
        }
    }
}
