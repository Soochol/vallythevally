use super::model::ChatPauseReason;
use super::policy::comparable_text;

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;

pub(crate) const FLOOD_WINDOW_MS: i64 = 10 * MINUTE_MS;
pub(crate) const PAUSE_MEMORY_MS: i64 = 24 * HOUR_MS;
const BURST_WINDOW_MS: i64 = MINUTE_MS;
const BURST_MAX_MESSAGES: usize = 10;
const REPEAT_MAX_MESSAGES: usize = 3;
const REPEAT_MIN_CHARS: usize = 5;

pub(crate) struct SentChat {
    pub(crate) body: String,
    pub(crate) created_at_ms: i64,
}

pub(crate) fn detect_flood(body: &str, recent: &[SentChat], now_ms: i64) -> Option<ChatPauseReason> {
    let text = comparable_text(body);
    if text.chars().count() >= REPEAT_MIN_CHARS {
        let repeated = recent.iter().filter(|sent| now_ms - sent.created_at_ms < FLOOD_WINDOW_MS && comparable_text(&sent.body) == text).count();
        if repeated >= REPEAT_MAX_MESSAGES {
            return Some(ChatPauseReason::Repeat);
        }
    }
    let just_sent = recent.iter().filter(|sent| now_ms - sent.created_at_ms < BURST_WINDOW_MS).count();
    (just_sent >= BURST_MAX_MESSAGES).then_some(ChatPauseReason::Burst)
}

pub(crate) const fn pause_length_ms(step: i64) -> i64 {
    match step {
        ..=1 => MINUTE_MS,
        2 => 10 * MINUTE_MS,
        _ => HOUR_MS,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(body: &str, created_at_ms: i64) -> SentChat {
        SentChat { body: body.to_owned(), created_at_ms }
    }

    #[test]
    fn the_fourth_same_text_in_ten_minutes_is_a_repeat_even_with_other_spacing_and_marks() {
        let recent = [sent("무료 추천방 오세요", 0), sent("무료추천방 오세요!!", 1_000), sent("무료 추천방, 오세요", 2_000)];
        assert_eq!(detect_flood("무료 추천방 오세요~", &recent, FLOOD_WINDOW_MS - 1), Some(ChatPauseReason::Repeat));
        assert_eq!(detect_flood("무료 추천방 오세요~", &recent, FLOOD_WINDOW_MS), None);
        assert_eq!(detect_flood("무료 추천방 오세요~", &recent[1..], 3_000), None);
        assert_eq!(detect_flood("전혀 다른 말입니다", &recent, 3_000), None);
    }

    #[test]
    fn short_replies_and_pictures_without_text_are_never_repeats() {
        for body in ["ㅋㅋㅋㅋ", "네", "", "!!!!!!"] {
            let recent: Vec<SentChat> = (0..5).map(|at| sent(body, at * 10_000)).collect();
            assert_eq!(detect_flood(body, &recent, 60_000), None, "{body}");
        }
    }

    #[test]
    fn the_eleventh_message_in_one_minute_is_a_burst() {
        let recent: Vec<SentChat> = (0..10).map(|at| sent(&format!("서로 다른 말 {at}"), at * 3_000)).collect();
        assert_eq!(detect_flood("또 다른 말", &recent, 30_000), Some(ChatPauseReason::Burst));
        assert_eq!(detect_flood("또 다른 말", &recent, 60_000), None);
        assert_eq!(detect_flood("또 다른 말", &recent[1..], 30_000), None);
    }

    #[test]
    fn pauses_grow_from_a_minute_to_an_hour_and_stay_there() {
        assert_eq!([1, 2, 3, 4].map(pause_length_ms), [MINUTE_MS, 10 * MINUTE_MS, HOUR_MS, HOUR_MS]);
    }
}
