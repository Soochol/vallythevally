use super::model::{ChatEraseScope, PostCategory, PostKind};

pub const DISCLAIMER: &str = "사용자 의견이며 투자 권유가 아닙니다";
pub const WITHDRAWN_AUTHOR_NAME: &str = "탈퇴한 사용자";

pub const NICKNAME_MIN_CHARS: usize = 1;
pub const NICKNAME_MAX_CHARS: usize = 12;

pub const ANALYSIS_TITLE_MAX_CHARS: usize = 60;
pub const ANALYSIS_BODY_MAX_CHARS: usize = 5_000;
pub const ANALYSIS_MAX_SYMBOLS: usize = 3;
pub const ANALYSIS_MAX_IMAGES: usize = 4;

pub const SYMBOL_NOTE_BODY_MAX_CHARS: usize = 500;
pub const SYMBOL_NOTE_MAX_IMAGES: usize = 1;

pub const COMMENT_BODY_MAX_CHARS: usize = 1_000;

pub const CHAT_BODY_MAX_CHARS: usize = 300;
pub const CHAT_IMAGE_MAX_BYTES: i64 = 2 * 1024 * 1024;
pub const CHAT_IMAGES_PER_DAY: i64 = 30;
pub const CHAT_IMAGE_EXCERPT: &str = "그림";
pub const CHAT_REPLY_EXCERPT_MAX_CHARS: usize = 80;
pub const CHAT_COOLDOWN_MS: i64 = 3_000;
pub const CHAT_RETENTION_MS: i64 = 7 * 86_400_000;
pub const CHAT_SELF_DELETE_WINDOW_MS: i64 = 120_000;
pub const CHAT_ERASE_MAX_IDS: usize = 200;
pub const CHAT_ERASE_RECENT_HOURS: [i64; 2] = [1, 24];
pub const CHAT_ERASE_OLDER_DAYS: [i64; 2] = [1, 3];

pub const REPORT_REASON_MAX_CHARS: usize = 300;
pub const REPORT_AUTO_FOLD_THRESHOLD: i64 = 3;
pub const REPORT_RETENTION_MS: i64 = 365 * 86_400_000;

pub const BROADCAST_TITLE_MAX_CHARS: usize = 100;
pub const BROADCAST_BODY_MAX_CHARS: usize = 5_000;
pub const DEFAULT_BROADCAST_HOURS: i64 = 24 * 7;
pub const MAX_BROADCAST_HOURS: i64 = 24 * 90;
pub const PINNED_NOTICE_LIMIT: i64 = 3;

pub const SANCTION_REASON_MAX_CHARS: usize = 300;

const RESERVED_NICKNAME_TOKENS: &[&str] = &[
    "운영",
    "운영자",
    "운영진",
    "관리자",
    "어드민",
    "admin",
    "tikk",
    "티크",
    "retrading",
    "리트레이딩",
    "탈퇴한사용자",
];

const FORBIDDEN_URL_TOKENS: &[&str] = &["open.kakao.com", "t.me/"];
const FORBIDDEN_SOLICITATION_TOKENS: &[&str] = &["리딩방", "유료추천", "수익보장"];

pub struct ValidatedPost {
    pub kind: PostKind,
    pub category: PostCategory,
    pub title: String,
    pub body: String,
    pub symbols: Vec<String>,
    pub image_ids: Vec<String>,
}

fn fold_fullwidth_ascii(ch: char) -> char {
    match ch {
        '\u{FF10}'..='\u{FF19}' => char::from_u32(ch as u32 - 0xFF10 + '0' as u32).unwrap_or(ch),
        '\u{FF21}'..='\u{FF3A}' => char::from_u32(ch as u32 - 0xFF21 + 'A' as u32).unwrap_or(ch),
        '\u{FF41}'..='\u{FF5A}' => char::from_u32(ch as u32 - 0xFF41 + 'a' as u32).unwrap_or(ch),
        other => other,
    }
}

pub(crate) fn comparable_text(raw: &str) -> String {
    raw.chars()
        .map(fold_fullwidth_ascii)
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn validate_nickname(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if !(NICKNAME_MIN_CHARS..=NICKNAME_MAX_CHARS).contains(&count) {
        return Err("닉네임은 1자 이상 12자 이하여야 합니다");
    }
    if trimmed.chars().any(char::is_control) {
        return Err("닉네임에 제어 문자를 넣을 수 없습니다");
    }
    let normalized = comparable_text(trimmed);
    if normalized.is_empty() {
        return Err("닉네임에는 글자나 숫자가 하나 이상 있어야 합니다");
    }
    if RESERVED_NICKNAME_TOKENS.iter().any(|token| normalized.contains(token)) {
        return Err("사용할 수 없는 예약 닉네임입니다");
    }
    Ok(trimmed.to_owned())
}

pub fn validate_symbol(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim().to_ascii_uppercase();
    if trimmed.len() != 6 || !trimmed.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err("종목 코드는 영문·숫자 6자리여야 합니다");
    }
    Ok(trimmed)
}

pub fn check_forbidden_content(text: &str) -> Result<(), &'static str> {
    let lower = text.to_lowercase();
    if FORBIDDEN_URL_TOKENS.iter().any(|token| lower.contains(token)) {
        return Err("외부 메신저 링크는 올릴 수 없습니다");
    }
    let compact: String = lower.chars().filter(|ch| !ch.is_whitespace()).collect();
    if FORBIDDEN_SOLICITATION_TOKENS.iter().any(|token| compact.contains(token)) {
        return Err("리딩방·유료 추천·수익 보장 문구는 올릴 수 없습니다");
    }
    if contains_korean_mobile_phone(text) {
        return Err("전화번호는 올릴 수 없습니다");
    }
    Ok(())
}

fn contains_korean_mobile_phone(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0;
    while index + 2 < chars.len() {
        let preceded_by_digit = index > 0 && chars[index - 1].is_ascii_digit();
        if !preceded_by_digit && chars[index] == '0' && chars[index + 1] == '1' && chars[index + 2] == '0' {
            let mut cursor = index + 3;
            let mut digits = 0usize;
            while cursor < chars.len() {
                let ch = chars[cursor];
                if ch.is_ascii_digit() {
                    digits += 1;
                    cursor += 1;
                } else if matches!(ch, '-' | ' ' | '.' | '\u{00A0}') {
                    cursor += 1;
                } else {
                    break;
                }
            }
            if digits == 7 || digits == 8 {
                return true;
            }
        }
        index += 1;
    }
    false
}

fn dedupe_ordered(items: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if !out.contains(&item) {
            out.push(item);
        }
    }
    out
}

pub fn validate_user_post(
    kind: PostKind,
    category: Option<PostCategory>,
    title: &str,
    body: &str,
    symbols: &[String],
    image_ids: &[String],
) -> Result<ValidatedPost, &'static str> {
    if kind == PostKind::Notice {
        return Err("공지는 운영자만 작성할 수 있습니다");
    }
    let clean_title = title.trim();
    let clean_body = body.trim();
    let mut normalized_symbols = Vec::with_capacity(symbols.len());
    for symbol in symbols {
        normalized_symbols.push(validate_symbol(symbol)?);
    }
    let symbols = dedupe_ordered(normalized_symbols);
    let image_ids = dedupe_ordered(image_ids.iter().map(|id| id.trim().to_owned()).filter(|id| !id.is_empty()).collect());

    let category = match kind {
        PostKind::Analysis => {
            let title_chars = clean_title.chars().count();
            if !(1..=ANALYSIS_TITLE_MAX_CHARS).contains(&title_chars) {
                return Err("제목은 1자 이상 60자 이하여야 합니다");
            }
            if clean_title.chars().any(char::is_control) {
                return Err("제목에 제어 문자를 넣을 수 없습니다");
            }
            let body_chars = clean_body.chars().count();
            if !(1..=ANALYSIS_BODY_MAX_CHARS).contains(&body_chars) {
                return Err("본문은 1자 이상 5000자 이하여야 합니다");
            }
            if symbols.len() > ANALYSIS_MAX_SYMBOLS {
                return Err("종목 태그는 최대 3개까지 붙일 수 있습니다");
            }
            if image_ids.len() > ANALYSIS_MAX_IMAGES {
                return Err("이미지는 최대 4장까지 첨부할 수 있습니다");
            }
            let cat = category.unwrap_or(PostCategory::Analysis);
            if !cat.is_analysis_board_category() {
                return Err("허용하지 않는 게시판 분류입니다");
            }
            cat
        }
        PostKind::SymbolNote => {
            if !clean_title.is_empty() {
                return Err("종목 글은 제목을 비워 두어야 합니다");
            }
            let body_chars = clean_body.chars().count();
            if !(1..=SYMBOL_NOTE_BODY_MAX_CHARS).contains(&body_chars) {
                return Err("종목 글은 1자 이상 500자 이하여야 합니다");
            }
            if symbols.len() != 1 {
                return Err("종목 글은 종목을 정확히 1개 지정해야 합니다");
            }
            if image_ids.len() > SYMBOL_NOTE_MAX_IMAGES {
                return Err("종목 글은 이미지를 최대 1장까지 첨부할 수 있습니다");
            }
            PostCategory::SymbolNote
        }
        PostKind::Notice => unreachable!(),
    };

    check_forbidden_content(clean_title)?;
    check_forbidden_content(clean_body)?;

    Ok(ValidatedPost {
        kind,
        category,
        title: clean_title.to_owned(),
        body: clean_body.to_owned(),
        symbols,
        image_ids,
    })
}

pub fn validate_comment_body(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if !(1..=COMMENT_BODY_MAX_CHARS).contains(&count) {
        return Err("댓글은 1자 이상 1000자 이하여야 합니다");
    }
    check_forbidden_content(trimmed)?;
    Ok(trimmed.to_owned())
}

pub fn validate_chat_body(raw: &str, has_image: bool) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if has_image && count == 0 {
        return Ok(String::new());
    }
    if !(1..=CHAT_BODY_MAX_CHARS).contains(&count) {
        return Err("채팅은 1자 이상 300자 이하여야 합니다");
    }
    check_forbidden_content(trimmed)?;
    Ok(trimmed.to_owned())
}

pub fn validate_chat_erase_scope(scope: &ChatEraseScope) -> Result<(), &'static str> {
    let allowed = match scope {
        ChatEraseScope::Messages { ids } => (1..=CHAT_ERASE_MAX_IDS).contains(&ids.len()),
        ChatEraseScope::Author { account_id } => !account_id.trim().is_empty(),
        ChatEraseScope::Recent { hours } => CHAT_ERASE_RECENT_HOURS.contains(hours),
        ChatEraseScope::Older { days } => CHAT_ERASE_OLDER_DAYS.contains(days),
        ChatEraseScope::All => true,
    };
    if allowed { Ok(()) } else { Err("지울 채팅의 범위가 맞지 않습니다") }
}

pub fn validate_report_reason(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if !(1..=REPORT_REASON_MAX_CHARS).contains(&count) {
        return Err("신고 사유는 1자 이상 300자 이하여야 합니다");
    }
    Ok(trimmed.to_owned())
}

pub fn validate_sanction_reason(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if !(1..=SANCTION_REASON_MAX_CHARS).contains(&count) {
        return Err("제재 사유는 1자 이상 300자 이하여야 합니다");
    }
    Ok(trimmed.to_owned())
}

pub fn validate_broadcast_content(title: &str, body: &str) -> Result<(String, String), &'static str> {
    let clean_title = title.trim();
    let clean_body = body.trim();
    if !(1..=BROADCAST_TITLE_MAX_CHARS).contains(&clean_title.chars().count()) {
        return Err("제목은 1자 이상 100자 이하여야 합니다");
    }
    if !(1..=BROADCAST_BODY_MAX_CHARS).contains(&clean_body.chars().count()) {
        return Err("본문은 1자 이상 5000자 이하여야 합니다");
    }
    Ok((clean_title.to_owned(), clean_body.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nickname_rejects_reserved_names_and_impersonation_variants() {
        for bad in [
            "",
            "   ",
            "운영",
            "운영자",
            "운 영 진",
            "관리자",
            "어드민",
            "admin",
            "ADMIN_1",
            "ａｄｍｉｎ",
            "tikk",
            "TIKK",
            "ＴＩＫＫ",
            "ＴＩＫＫ＿１",
            "TIKK_Official",
            "티크",
            "티크공식",
            "retrading",
            "ReTrading_Official",
            "리트레이딩",
            "리트레이딩 공식",
            "탈퇴한 사용자",
        ] {
            assert!(validate_nickname(bad).is_err(), "{bad}");
        }
        assert!(validate_nickname(&"가".repeat(13)).is_err());
        assert_eq!(validate_nickname(" 별빛트레이더 ").unwrap(), "별빛트레이더");
        assert_eq!(validate_nickname(&"가".repeat(12)).unwrap().chars().count(), 12);
    }

    #[test]
    fn forbidden_content_blocks_solicitation_links_and_phones_but_allows_stock_codes() {
        for bad in [
            "오픈채팅 https://open.kakao.com/o/abc",
            "텔레그램 t.me/secretroom",
            "연락주세요 010-1234-5678",
            "전화 010 123 4567",
            "문자 01012345678",
            "무료 리딩방 초대",
            "유료 추천 종목",
            "원금 수익 보장 합니다",
        ] {
            assert!(check_forbidden_content(bad).is_err(), "{bad}");
        }
        assert!(check_forbidden_content("010140 삼성중공업 차트 분석입니다").is_ok());
        assert!(check_forbidden_content("005930 수급과 거래량 정리").is_ok());
    }
}
