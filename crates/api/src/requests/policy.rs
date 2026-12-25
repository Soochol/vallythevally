use super::model::{CreateRequestPayload, RequestKind, RequestMessageRole, RequestStatus, ScreenContext};

pub(crate) const REQUEST_BODY_MAX_CHARS: usize = 2_000;
pub(crate) const REQUEST_MAX_IMAGES: usize = 4;
pub(crate) const REQUEST_RATE_LIMIT_MAX: i64 = 10;
pub(crate) const REQUEST_RATE_WINDOW_MS: i64 = 86_400_000;
pub(crate) const REQUEST_RETENTION_MS: i64 = 365 * 86_400_000;
pub(crate) const ORPHAN_IMAGE_RETENTION_MS: i64 = 86_400_000;
pub(crate) const REQUEST_INBOX_KIND: &str = "request_reply";
pub(crate) const OPS_AUTHOR_NAME: &str = "리트레이딩 운영";
pub(crate) const DEFAULT_USER_AUTHOR_NAME: &str = "사용자";
pub(crate) const REQUEST_RATE_LIMIT_MESSAGE: &str = "요청은 24시간에 10건까지 보낼 수 있습니다";
pub(crate) const REQUEST_REPLY_INBOX_TITLE: &str = "요청에 답변이 왔습니다";

const SCREEN_MAX_CHARS: usize = 80;
const BROWSER_MAX_CHARS: usize = 160;
const VIEWPORT_MAX_CHARS: usize = 40;
const APP_VERSION_MAX_CHARS: usize = 80;
const INBOX_PREVIEW_MAX_CHARS: usize = 120;

pub(crate) struct ValidatedCreateRequest {
    pub(crate) kind: RequestKind,
    pub(crate) body: String,
    pub(crate) first_line: String,
    pub(crate) image_ids: Vec<String>,
    pub(crate) screen_context: Option<ScreenContext>,
}

pub(crate) fn validate_body(raw: &str) -> Result<String, &'static str> {
    let normalized = raw.replace("\r\n", "\n");
    let trimmed = normalized.trim();
    let count = trimmed.chars().count();
    if !(1..=REQUEST_BODY_MAX_CHARS).contains(&count) {
        return Err("내용은 1자 이상 2000자 이하여야 합니다");
    }
    if trimmed.chars().any(|ch| ch.is_control() && ch != '\n' && ch != '\t') {
        return Err("내용에 허용하지 않는 제어 문자가 들어 있습니다");
    }
    Ok(trimmed.to_owned())
}

pub(crate) fn extract_first_line(body: &str) -> String {
    body.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .or_else(|| body.lines().next().map(str::trim))
        .unwrap_or("")
        .to_owned()
}

pub(crate) fn inbox_preview(body: &str) -> String {
    extract_first_line(body).chars().take(INBOX_PREVIEW_MAX_CHARS).collect()
}

pub(crate) fn validate_image_ids(ids: &[String]) -> Result<Vec<String>, &'static str> {
    let mut clean = Vec::with_capacity(ids.len());
    for raw in ids {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("이미지 식별자가 비어 있습니다");
        }
        if clean.iter().any(|existing: &String| existing == trimmed) {
            return Err("같은 이미지를 중복해서 첨부할 수 없습니다");
        }
        clean.push(trimmed.to_owned());
    }
    if clean.len() > REQUEST_MAX_IMAGES {
        return Err("이미지는 최대 4장까지 첨부할 수 있습니다");
    }
    Ok(clean)
}

fn validate_context_field(raw: &str, max_chars: usize, message: &'static str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if !(1..=max_chars).contains(&count) {
        return Err(message);
    }
    if trimmed.chars().any(char::is_control) {
        return Err("화면 정보에 제어 문자를 넣을 수 없습니다");
    }
    Ok(trimmed.to_owned())
}

pub(crate) fn validate_screen_context(kind: RequestKind, ctx: Option<ScreenContext>) -> Result<Option<ScreenContext>, &'static str> {
    let Some(raw) = ctx else {
        return Ok(None);
    };
    if kind != RequestKind::Bug {
        return Err("화면 정보는 오류 요청에만 첨부할 수 있습니다");
    }
    Ok(Some(ScreenContext {
        screen: validate_context_field(&raw.screen, SCREEN_MAX_CHARS, "화면 경로는 1자 이상 80자 이하여야 합니다")?,
        browser: validate_context_field(&raw.browser, BROWSER_MAX_CHARS, "브라우저 정보는 1자 이상 160자 이하여야 합니다")?,
        viewport: validate_context_field(&raw.viewport, VIEWPORT_MAX_CHARS, "화면 크기 정보는 1자 이상 40자 이하여야 합니다")?,
        app_version: validate_context_field(&raw.app_version, APP_VERSION_MAX_CHARS, "앱 버전 정보는 1자 이상 80자 이하여야 합니다")?,
    }))
}

pub(crate) fn validate_create_request(payload: CreateRequestPayload) -> Result<ValidatedCreateRequest, &'static str> {
    let body = validate_body(&payload.body)?;
    let first_line = extract_first_line(&body);
    let image_ids = validate_image_ids(&payload.image_ids)?;
    let screen_context = validate_screen_context(payload.kind, payload.screen_context)?;
    Ok(ValidatedCreateRequest {
        kind: payload.kind,
        body,
        first_line,
        image_ids,
        screen_context,
    })
}

pub(crate) const fn next_status_on_reopen(last_role: RequestMessageRole) -> RequestStatus {
    match last_role {
        RequestMessageRole::Ops => RequestStatus::Answered,
        RequestMessageRole::User => RequestStatus::Waiting,
    }
}

pub(crate) const fn has_unread_reply(last_message_role: RequestMessageRole, last_message_at_ms: i64, user_read_at_ms: i64) -> bool {
    matches!(last_message_role, RequestMessageRole::Ops) && last_message_at_ms > user_read_at_ms
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_context() -> ScreenContext {
        ScreenContext {
            screen: "/chart".to_owned(),
            browser: "Chrome 130".to_owned(),
            viewport: "1440x900".to_owned(),
            app_version: "2026.12.21".to_owned(),
        }
    }

    #[test]
    fn body_validation_normalizes_crlf_and_enforces_limits_and_controls() {
        assert_eq!(validate_body("  첫 줄\r\n\t둘째 줄  ").unwrap(), "첫 줄\n\t둘째 줄");
        assert!(validate_body("").is_err());
        assert!(validate_body("   \r\n\t  ").is_err());
        assert!(validate_body("문자\u{0000}포함").is_err());
        assert!(validate_body("단독\r개행").is_err());
        assert_eq!(validate_body(&"가".repeat(REQUEST_BODY_MAX_CHARS)).unwrap().chars().count(), REQUEST_BODY_MAX_CHARS);
        assert!(validate_body(&"가".repeat(REQUEST_BODY_MAX_CHARS + 1)).is_err());
    }

    #[test]
    fn first_line_skips_blank_lines_and_trims() {
        assert_eq!(extract_first_line("\n  첫 번째 요약  \n둘째 줄"), "첫 번째 요약");
    }

    #[test]
    fn image_ids_rejects_duplicates_empty_and_over_four() {
        assert_eq!(validate_image_ids(&[" rimg_1 ".to_owned(), "rimg_2".to_owned()]).unwrap(), vec!["rimg_1", "rimg_2"]);
        assert!(validate_image_ids(&["rimg_1".to_owned(), "rimg_1".to_owned()]).is_err());
        assert!(validate_image_ids(&["   ".to_owned()]).is_err());
        let five: Vec<String> = (1..=5).map(|n| format!("rimg_{n}")).collect();
        assert!(validate_image_ids(&five).is_err());
    }

    #[test]
    fn screen_context_allowed_only_for_bug_and_validates_fields() {
        assert!(validate_screen_context(RequestKind::Feature, Some(sample_context())).is_err());
        assert!(validate_screen_context(RequestKind::Other, Some(sample_context())).is_err());
        assert!(validate_screen_context(RequestKind::Feature, None).unwrap().is_none());
        assert!(validate_screen_context(RequestKind::Bug, None).unwrap().is_none());
        assert_eq!(validate_screen_context(RequestKind::Bug, Some(sample_context())).unwrap(), Some(sample_context()));

        let mut bad = sample_context();
        bad.viewport = "1440\n900".to_owned();
        assert!(validate_screen_context(RequestKind::Bug, Some(bad)).is_err());
    }

    #[test]
    fn reopen_status_and_unread_reply_follow_state_machine() {
        assert_eq!(next_status_on_reopen(RequestMessageRole::Ops), RequestStatus::Answered);
        assert_eq!(next_status_on_reopen(RequestMessageRole::User), RequestStatus::Waiting);
        assert!(has_unread_reply(RequestMessageRole::Ops, 200, 100));
        assert!(!has_unread_reply(RequestMessageRole::Ops, 100, 100));
        assert!(!has_unread_reply(RequestMessageRole::User, 200, 100));
    }
}
