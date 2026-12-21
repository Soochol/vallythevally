pub const MAX_LEVEL: u8 = 50;
pub const DAILY_WRITING_CAP: u64 = 3;
pub const POST_POINTS: u64 = 2;
pub const COMMENT_POINTS: u64 = 1;
pub const SYMBOL_NOTE_POINTS: u64 = 1;
pub const ATTENDANCE_POINTS: u64 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LevelProgress {
    pub level: u8,
    pub score: u64,
    pub current_level_score: u64,
    pub next_level_score: Option<u64>,
    pub points_to_next_level: Option<u64>,
}

impl LevelProgress {
    pub fn from_score(score: u64) -> Self {
        let level = level_for_score(score);
        let current_level_score = required_score_for_level(level);
        let next_level_score = (level < MAX_LEVEL).then(|| required_score_for_level(level + 1));
        let points_to_next_level = next_level_score.map(|next| next.saturating_sub(score));
        Self {
            level,
            score,
            current_level_score,
            next_level_score,
            points_to_next_level,
        }
    }
}

pub fn required_score_for_level(level: u8) -> u64 {
    if level <= 1 {
        return 0;
    }
    let clamped = u64::from(level.min(MAX_LEVEL));
    ((clamped - 1) * (clamped + 2)).div_ceil(4)
}

pub fn level_for_score(score: u64) -> u8 {
    let mut level = 1u8;
    for candidate in 2..=MAX_LEVEL {
        if required_score_for_level(candidate) <= score {
            level = candidate;
        } else {
            break;
        }
    }
    level
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn required_score_matches_closed_form_ceiling_for_all_fifty_levels() {
        assert_eq!(required_score_for_level(0), 0);
        assert_eq!(required_score_for_level(1), 0);
        let mut previous = 0;
        for level in 2..=MAX_LEVEL {
            let n = u64::from(level);
            let numerator = (n - 1) * (n + 2);
            let expected = numerator / 4 + u64::from(!numerator.is_multiple_of(4));
            let actual = required_score_for_level(level);
            assert_eq!(actual, expected, "level {level}");
            assert!(actual > previous, "strictly increasing at level {level}");
            previous = actual;
        }
        assert_eq!(required_score_for_level(MAX_LEVEL + 1), required_score_for_level(MAX_LEVEL));
        assert_eq!(required_score_for_level(u8::MAX), required_score_for_level(MAX_LEVEL));
    }

    #[test]
    fn milestone_thresholds_and_level_boundaries() {
        assert_eq!(required_score_for_level(1), 0);
        assert_eq!(required_score_for_level(10), 27);
        assert_eq!(required_score_for_level(20), 105);
        assert_eq!(required_score_for_level(30), 232);
        assert_eq!(required_score_for_level(40), 410);
        assert_eq!(required_score_for_level(50), 637);

        let cases = [
            (0, 1),
            (26, 9),
            (27, 10),
            (104, 19),
            (105, 20),
            (231, 29),
            (232, 30),
            (409, 39),
            (410, 40),
            (636, 49),
            (637, 50),
            (9999, 50),
            (10000, 50),
        ];
        for (score, expected_level) in cases {
            assert_eq!(level_for_score(score), expected_level, "score {score}");
        }
    }

    #[test]
    fn level_progress_reports_bounds_and_remaining_points() {
        let start = LevelProgress::from_score(0);
        assert_eq!(start, LevelProgress {
            level: 1,
            score: 0,
            current_level_score: 0,
            next_level_score: Some(1),
            points_to_next_level: Some(1),
        });

        let mid = LevelProgress::from_score(25);
        assert_eq!(mid, LevelProgress {
            level: 9,
            score: 25,
            current_level_score: required_score_for_level(9),
            next_level_score: Some(27),
            points_to_next_level: Some(2),
        });

        let cap = LevelProgress::from_score(637);
        assert_eq!(cap, LevelProgress {
            level: 50,
            score: 637,
            current_level_score: 637,
            next_level_score: None,
            points_to_next_level: None,
        });

        let overflow = LevelProgress::from_score(10_000);
        assert_eq!(overflow, LevelProgress {
            level: 50,
            score: 10_000,
            current_level_score: 637,
            next_level_score: None,
            points_to_next_level: None,
        });
    }
}
