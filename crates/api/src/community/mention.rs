use super::model::ChatMentionView;
use super::policy::WITHDRAWN_AUTHOR_NAME;
use contract::ticket::AccountId;
use std::collections::{HashMap, HashSet};

pub const CHAT_MENTION_MAX_ACCOUNTS: usize = 3;

const INVALID_SPAN: &str = "부르기 자리가 맞지 않습니다";
const INVALID_ACCOUNT: &str = "계정 식별자가 맞지 않습니다";
const TOO_MANY_ACCOUNTS: &str = "한 번에 3명까지 부를 수 있습니다";

pub fn validate_mentions(body: &str, requested: &[ChatMentionView]) -> Result<Vec<ChatMentionView>, &'static str> {
    let chars: Vec<char> = body.chars().collect();
    let mut mentions = Vec::with_capacity(requested.len());
    for mention in requested {
        let raw = mention.account_id.as_deref().ok_or(INVALID_ACCOUNT)?;
        let account = AccountId::from_base64url(raw).map_err(|_| INVALID_ACCOUNT)?;
        let end = mention.start.checked_add(mention.length).ok_or(INVALID_SPAN)?;
        if mention.length == 0 || end > chars.len() || chars[mention.start] != '@' {
            return Err(INVALID_SPAN);
        }
        mentions.push(ChatMentionView { start: mention.start, length: mention.length, account_id: Some(account.to_base64url()) });
    }
    mentions.sort_by_key(|mention| mention.start);
    if mentions.windows(2).any(|pair| pair[0].start + pair[0].length > pair[1].start) {
        return Err(INVALID_SPAN);
    }
    if mentions.iter().filter_map(|mention| mention.account_id.as_deref()).collect::<HashSet<_>>().len() > CHAT_MENTION_MAX_ACCOUNTS {
        return Err(TOO_MANY_ACCOUNTS);
    }
    Ok(mentions)
}

pub fn render_mentions(body: &str, stored: &[ChatMentionView], names: &HashMap<String, String>, default_name: &str) -> (String, Vec<ChatMentionView>) {
    let chars: Vec<char> = body.chars().collect();
    let mut rendered = String::with_capacity(body.len());
    let mut mentions = Vec::with_capacity(stored.len());
    let mut copied = 0;
    let mut length = 0;
    for mention in stored {
        let end = mention.start + mention.length;
        if mention.start < copied || end > chars.len() {
            continue;
        }
        rendered.extend(&chars[copied..mention.start]);
        length += mention.start - copied;
        let text = match mention.account_id.as_deref() {
            Some(account) => format!("@{}", names.get(account).map_or(default_name, String::as_str)),
            None => WITHDRAWN_AUTHOR_NAME.to_owned(),
        };
        let text_length = text.chars().count();
        mentions.push(ChatMentionView { start: length, length: text_length, account_id: mention.account_id.clone() });
        rendered.push_str(&text);
        length += text_length;
        copied = end;
    }
    rendered.extend(&chars[copied..]);
    (rendered, mentions)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(byte: u8) -> String {
        AccountId::from_bytes([byte; 16]).to_base64url()
    }

    fn span(start: usize, length: usize, account_id: Option<String>) -> ChatMentionView {
        ChatMentionView { start, length, account_id }
    }

    #[test]
    fn spans_are_accepted_in_code_points_and_returned_in_body_order() {
        let body = "🙂 @가 그리고 @나";
        let accepted = validate_mentions(body, &[span(9, 2, Some(account(2))), span(2, 2, Some(account(1)))]).unwrap();
        assert_eq!(accepted, vec![span(2, 2, Some(account(1))), span(9, 2, Some(account(2)))]);
    }

    #[test]
    fn spans_outside_the_body_overlapping_or_not_at_an_at_sign_are_refused() {
        for bad in [vec![span(0, 0, Some(account(1)))], vec![span(0, 9, Some(account(1)))], vec![span(1, 1, Some(account(1)))], vec![span(usize::MAX, 2, Some(account(1)))], vec![span(0, 4, Some(account(1))), span(3, 2, Some(account(2)))]] {
            assert!(validate_mentions("@ab@cd", &bad).is_err(), "{bad:?}");
        }
        assert!(validate_mentions("@ab", &[span(0, 3, Some("not-an-account".to_owned()))]).is_err());
        assert!(validate_mentions("@ab", &[span(0, 3, None)]).is_err());
    }

    #[test]
    fn a_fourth_distinct_account_is_refused_while_a_repeated_one_counts_once() {
        let body = "@a@b@c@d";
        let three_people = [span(0, 2, Some(account(1))), span(2, 2, Some(account(2))), span(4, 2, Some(account(3))), span(6, 2, Some(account(1)))];
        assert!(validate_mentions(body, &three_people).is_ok());
        let four_people = [span(0, 2, Some(account(1))), span(2, 2, Some(account(2))), span(4, 2, Some(account(3))), span(6, 2, Some(account(4)))];
        assert!(validate_mentions(body, &four_people).is_err());
    }

    #[test]
    fn rendering_puts_current_names_in_place_and_moves_later_spans() {
        let names = HashMap::from([(account(1), "새이름".to_owned())]);
        let (body, mentions) = render_mentions("🙂 @옛 님 @떠난 @곳", &[span(2, 2, Some(account(1))), span(7, 3, None), span(11, 2, Some(account(2)))], &names, "사용자");
        assert_eq!(body, "🙂 @새이름 님 탈퇴한 사용자 @사용자");
        assert_eq!(mentions, vec![span(2, 4, Some(account(1))), span(9, 7, None), span(17, 4, Some(account(2)))]);
    }
}
