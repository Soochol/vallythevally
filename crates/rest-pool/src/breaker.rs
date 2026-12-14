use std::collections::VecDeque;

use domain::{KstDate, KstTime};
use broker_io::kiwoom::error::{Category, CodeKey, Failure};
use broker_io::kiwoom::rest::{GateCause, KiwoomError};

const COOL_DOWN_SECS: i64 = 60;
const TRANSIENT_STREAK_LIMIT: u32 = 3;
const RATE_LIMITED_PER_MINUTE_LIMIT: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Health {
    Open,
    Cooling { until: KstTime },
    Probing,
    NoToken,
    Halted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoolingCause {
    RateLimited,
    UpstreamDown,
    Failing,
}

impl CoolingCause {
    fn of_category(category: Category) -> CoolingCause {
        match category {
            Category::RateLimit => CoolingCause::RateLimited,
            Category::UpstreamDown => CoolingCause::UpstreamDown,
            _ => CoolingCause::Failing,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Admission {
    Room,
    Full,
    Cooling { until: KstTime },
    NoToken,
    Halted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    Answered,
    RequestFault,
    Transient,
    UpstreamDown,
    RateLimited,
    DailyLimited { until: Option<KstTime> },
    Gated { until: KstTime, cause: CoolingCause },
    PathStopped,
    TokenLost,
    Halted,
}

fn is_daily_limit(failure: &Failure) -> bool {
    matches!(failure.detail(), Some(CodeKey::Rest(1701 | 1702)))
}

impl Outcome {
    pub(crate) fn of(result: Result<(), &KiwoomError>) -> Outcome {
        let Err(error) = result else { return Outcome::Answered };
        match error {
            KiwoomError::NotConnected | KiwoomError::Interrupted { .. } | KiwoomError::TokenFile(_) => Outcome::TokenLost,
            KiwoomError::Gated { cause: GateCause::EndpointDown(_), .. } => Outcome::PathStopped,
            KiwoomError::Gated { cause: GateCause::Failure(failure), .. } if failure.policy().stop.closes_path_gate() => Outcome::PathStopped,
            KiwoomError::Gated { until, cause: GateCause::Failure(failure) } if is_daily_limit(failure) => Outcome::DailyLimited { until: Some(*until) },
            KiwoomError::Gated { until, cause } => Outcome::Gated {
                until: *until,
                cause: match cause {
                    GateCause::Failure(failure) | GateCause::EndpointDown(failure) => CoolingCause::of_category(failure.category()),
                    GateCause::IssueInterval => CoolingCause::Failing,
                },
            },
            KiwoomError::Stopped(failure) => match failure.category() {
                Category::AuthBlocked => Outcome::Halted,
                Category::TokenInvalid => Outcome::TokenLost,
                _ => Outcome::PathStopped,
            },
            KiwoomError::Failed(failure) if is_daily_limit(failure) => Outcome::DailyLimited { until: None },
            KiwoomError::Failed(failure) => match failure.category() {
                Category::RateLimit => Outcome::RateLimited,
                Category::UpstreamDown => Outcome::UpstreamDown,
                Category::Transient | Category::AuthIndeterminate => Outcome::Transient,
                Category::TokenInvalid => Outcome::TokenLost,
                Category::AuthBlocked => Outcome::Halted,
                _ => Outcome::RequestFault,
            },
        }
    }

    pub(crate) fn worth_another_lane(self) -> bool {
        !matches!(self, Outcome::Answered | Outcome::RequestFault)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BreakerState {
    Open,
    Cooling {
        until: KstTime,
        cause: CoolingCause,
        daily_limited_on: Option<KstDate>,
    },
    Probing,
    NoToken,
    Halted,
}

#[derive(Debug)]
pub(crate) struct Breaker {
    state: BreakerState,
    transient_streak: u32,
    rate_limited: VecDeque<KstTime>,
}

impl Breaker {
    pub(crate) fn new() -> Breaker {
        Breaker {
            state: BreakerState::NoToken,
            transient_streak: 0,
            rate_limited: VecDeque::new(),
        }
    }

    fn state_at(&self, now: KstTime) -> BreakerState {
        match self.state {
            BreakerState::Cooling { until, .. } if now >= until => BreakerState::Probing,
            state => state,
        }
    }

    pub(crate) fn cooling_cause_at(&self, now: KstTime) -> Option<CoolingCause> {
        match self.state_at(now) {
            BreakerState::Cooling { cause, .. } => Some(cause),
            _ => None,
        }
    }

    pub(crate) fn daily_limited_at(&self, now: KstTime) -> bool {
        matches!(
            self.state_at(now),
            BreakerState::Cooling { daily_limited_on: Some(day), .. } if day == now.kst_date()
        )
    }

    fn cool(&mut self, until: KstTime, cause: CoolingCause, daily_limited: bool, now: KstTime) {
        let today = now.kst_date();
        let existing_same_day_until = match self.state {
            BreakerState::Cooling { until: existing_until, daily_limited_on: Some(day), .. } if day == today => {
                Some(existing_until)
            }
            _ => None,
        };
        self.state = match existing_same_day_until {
            Some(existing_until) => BreakerState::Cooling {
                until: existing_until.max(until),
                cause: CoolingCause::RateLimited,
                daily_limited_on: Some(today),
            },
            None => BreakerState::Cooling {
                until,
                cause: if daily_limited { CoolingCause::RateLimited } else { cause },
                daily_limited_on: daily_limited.then_some(today),
            },
        };
    }

    pub(crate) fn health_at(&self, now: KstTime) -> Health {
        match self.state_at(now) {
            BreakerState::Open => Health::Open,
            BreakerState::Cooling { until, .. } => Health::Cooling { until },
            BreakerState::Probing => Health::Probing,
            BreakerState::NoToken => Health::NoToken,
            BreakerState::Halted => Health::Halted,
        }
    }

    pub(crate) fn admission(&self, now: KstTime, in_flight: usize, max_in_flight: usize) -> Admission {
        match self.health_at(now) {
            Health::Open if in_flight < max_in_flight => Admission::Room,
            Health::Probing if in_flight == 0 => Admission::Room,
            Health::Open | Health::Probing => Admission::Full,
            Health::Cooling { until } => Admission::Cooling { until },
            Health::NoToken => Admission::NoToken,
            Health::Halted => Admission::Halted,
        }
    }

    pub(crate) fn token_present(&mut self, present: bool) {
        self.state = match (self.state, present) {
            (BreakerState::Halted, _) => BreakerState::Halted,
            (BreakerState::NoToken, true) => BreakerState::Open,
            (_, false) => BreakerState::NoToken,
            (state, true) => state,
        };
    }

    pub(crate) fn record(&mut self, outcome: Outcome, now: KstTime) {
        self.state = self.state_at(now);
        match (self.state, outcome) {
            (BreakerState::Halted, _) => return,
            (BreakerState::NoToken, outcome) if outcome != Outcome::Halted => return,
            _ => {}
        }
        let cooled_until = now.plus_secs(COOL_DOWN_SECS);
        match outcome {
            Outcome::Answered | Outcome::RequestFault => {
                self.transient_streak = 0;
                if self.state == BreakerState::Probing {
                    self.state = BreakerState::Open;
                }
            }
            Outcome::PathStopped => {}
            Outcome::Transient | Outcome::UpstreamDown => {
                self.transient_streak += 1;
                if self.state == BreakerState::Probing || self.transient_streak >= TRANSIENT_STREAK_LIMIT {
                    self.transient_streak = 0;
                    let cause = if outcome == Outcome::UpstreamDown { CoolingCause::UpstreamDown } else { CoolingCause::Failing };
                    self.cool(cooled_until, cause, false, now);
                }
            }
            Outcome::RateLimited => {
                self.rate_limited.push_back(now);
                while self.rate_limited.front().is_some_and(|at| now.unix() - at.unix() >= 60) {
                    self.rate_limited.pop_front();
                }
                if self.state == BreakerState::Probing || self.rate_limited.len() > RATE_LIMITED_PER_MINUTE_LIMIT {
                    self.rate_limited.clear();
                    self.cool(cooled_until, CoolingCause::RateLimited, false, now);
                }
            }
            Outcome::DailyLimited { until } => {
                let until = until.map(|u| u.max(now.plus_secs(1))).unwrap_or(cooled_until);
                self.cool(until, CoolingCause::RateLimited, true, now);
            }
            Outcome::Gated { until, cause } => self.cool(until.max(now.plus_secs(1)), cause, false, now),
            Outcome::TokenLost => self.state = BreakerState::NoToken,
            Outcome::Halted => self.state = BreakerState::Halted,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(secs: i64) -> KstTime {
        KstTime::from_unix(1_796_000_000 + secs)
    }

    fn open() -> Breaker {
        let mut breaker = Breaker::new();
        breaker.token_present(true);
        breaker
    }

    fn admits(breaker: &Breaker, now: KstTime, in_flight: usize) -> bool {
        breaker.admission(now, in_flight, 8) == Admission::Room
    }

    #[test]
    fn a_lane_without_a_token_is_never_chosen_until_one_arrives() {
        let mut breaker = Breaker::new();
        assert_eq!(breaker.admission(at(0), 0, 8), Admission::NoToken);
        breaker.token_present(true);
        assert!(admits(&breaker, at(0), 5));
        assert_eq!(breaker.admission(at(0), 8, 8), Admission::Full);
        breaker.token_present(false);
        assert_eq!(breaker.health_at(at(0)), Health::NoToken);
    }

    #[test]
    fn three_transient_failures_in_a_row_cool_the_lane_then_one_probe_reopens_it() {
        let mut breaker = open();
        breaker.record(Outcome::Transient, at(0));
        breaker.record(Outcome::Answered, at(1));
        breaker.record(Outcome::Transient, at(2));
        breaker.record(Outcome::Transient, at(3));
        assert_eq!(breaker.health_at(at(3)), Health::Open, "성공이 끼면 연속이 끊긴다");
        breaker.record(Outcome::Transient, at(4));
        let until = at(4 + COOL_DOWN_SECS);
        assert_eq!(breaker.health_at(at(4)), Health::Cooling { until });
        assert_eq!(breaker.admission(at(63), 0, 8), Admission::Cooling { until });
        assert!(admits(&breaker, at(64), 0));
        assert_eq!(breaker.health_at(at(64)), Health::Probing);
        assert_eq!(breaker.admission(at(64), 1, 8), Admission::Full, "반열림은 한 번에 하나만 보내고 나머지는 바쁨으로 본다");
        breaker.record(Outcome::Answered, at(65));
        assert_eq!(breaker.health_at(at(65)), Health::Open);
    }

    #[test]
    fn a_failed_probe_cools_the_lane_again() {
        let mut breaker = open();
        breaker.record(Outcome::Gated { until: at(30), cause: CoolingCause::UpstreamDown }, at(0));
        assert!(admits(&breaker, at(30), 0));
        breaker.record(Outcome::Transient, at(31));
        assert_eq!(breaker.health_at(at(31)), Health::Cooling { until: at(31 + COOL_DOWN_SECS) });
    }

    #[test]
    fn more_than_ten_rate_limits_in_a_minute_cool_the_lane() {
        let mut breaker = open();
        for second in 0..10 {
            breaker.record(Outcome::RateLimited, at(second * 5));
        }
        assert_eq!(breaker.health_at(at(45)), Health::Open);
        breaker.record(Outcome::RateLimited, at(70));
        assert_eq!(breaker.health_at(at(70)), Health::Open, "1분이 지난 제한 응답은 세지 않는다");
        for second in 71..80 {
            breaker.record(Outcome::RateLimited, at(second));
        }
        assert!(matches!(breaker.health_at(at(79)), Health::Cooling { .. }));
        assert_eq!(breaker.cooling_cause_at(at(79)), Some(CoolingCause::RateLimited));
    }

    #[test]
    fn a_cooling_lane_tells_whether_it_rests_for_the_rate_limit_or_a_silent_upstream() {
        let mut breaker = open();
        assert_eq!(breaker.cooling_cause_at(at(0)), None);
        for second in 0..3 {
            breaker.record(Outcome::UpstreamDown, at(second));
        }
        assert_eq!(breaker.cooling_cause_at(at(2)), Some(CoolingCause::UpstreamDown));
        assert_eq!(breaker.cooling_cause_at(at(2 + COOL_DOWN_SECS)), None, "쉬는 시각이 지나면 원인도 내린다");
        breaker.record(Outcome::Transient, at(2 + COOL_DOWN_SECS));
        assert_eq!(breaker.cooling_cause_at(at(3 + COOL_DOWN_SECS)), Some(CoolingCause::Failing));
        breaker.record(Outcome::Gated { until: at(500), cause: CoolingCause::RateLimited }, at(400));
        assert_eq!(breaker.cooling_cause_at(at(401)), Some(CoolingCause::RateLimited));
    }

    #[test]
    fn a_gate_tells_its_cause_and_a_maintenance_page_is_an_upstream_failure_not_a_plain_transient_one() {
        let page = broker_io::kiwoom::error::judge(broker_io::kiwoom::api::ApiId::Ka10081, 200, "<html>점검</html>").unwrap_err();
        assert_eq!(Outcome::of(Err(&KiwoomError::Failed(page.clone()))), Outcome::UpstreamDown);
        let one_endpoint = KiwoomError::Gated { until: at(30), cause: GateCause::EndpointDown(page.clone()) };
        assert_eq!(Outcome::of(Err(&one_endpoint)), Outcome::PathStopped);
        let gated = KiwoomError::Gated { until: at(30), cause: GateCause::Failure(page) };
        assert_eq!(Outcome::of(Err(&gated)), Outcome::Gated { until: at(30), cause: CoolingCause::UpstreamDown });
        let interval = KiwoomError::Gated { until: at(30), cause: GateCause::IssueInterval };
        assert_eq!(Outcome::of(Err(&interval)), Outcome::Gated { until: at(30), cause: CoolingCause::Failing });
    }

    #[test]
    fn a_halted_lane_stays_halted_even_when_a_new_token_arrives() {
        let mut breaker = open();
        breaker.record(Outcome::Halted, at(0));
        breaker.token_present(true);
        breaker.record(Outcome::Answered, at(1));
        assert_eq!(breaker.health_at(at(1)), Health::Halted);
        assert_eq!(breaker.admission(at(10_000), 0, 8), Admission::Halted);
    }

    #[test]
    fn a_late_answer_from_a_request_sent_before_the_token_vanished_keeps_the_lane_closed() {
        let mut breaker = open();
        breaker.token_present(false);
        for outcome in [Outcome::Answered, Outcome::Gated { until: at(5), cause: CoolingCause::Failing }, Outcome::Transient, Outcome::Transient, Outcome::Transient] {
            breaker.record(outcome, at(1));
        }
        assert_eq!(breaker.health_at(at(1)), Health::NoToken);
        assert!(!admits(&breaker, at(1_000), 0));
        breaker.record(Outcome::Halted, at(2));
        assert_eq!(breaker.health_at(at(2)), Health::Halted);
    }

    #[test]
    fn a_lost_token_closes_the_lane_until_the_token_file_changes() {
        let mut breaker = open();
        breaker.record(Outcome::TokenLost, at(0));
        assert!(!admits(&breaker, at(1_000), 0));
        breaker.token_present(true);
        assert_eq!(breaker.health_at(at(1_000)), Health::Open);
    }

    #[test]
    fn daily_limit_codes_cool_immediately_while_per_second_rate_limit_does_not_mark_daily_limited() {
        let api = broker_io::kiwoom::api::ApiId::Ka10081;
        let err_1700 = broker_io::kiwoom::error::judge(api, 429, r#"{"return_code":5,"return_msg":"[1700:초당 제한]"}"#).unwrap_err();
        let err_1701 = broker_io::kiwoom::error::judge(api, 429, r#"{"return_code":5,"return_msg":"[1701:일일 제한]"}"#).unwrap_err();
        let err_1702 = broker_io::kiwoom::error::judge(api, 429, r#"{"return_code":5,"return_msg":"[1702:일일 제한]"}"#).unwrap_err();

        assert_eq!(Outcome::of(Err(&KiwoomError::Failed(err_1700.clone()))), Outcome::RateLimited);
        assert_eq!(Outcome::of(Err(&KiwoomError::Gated { until: at(30), cause: GateCause::Failure(err_1700) })), Outcome::Gated { until: at(30), cause: CoolingCause::RateLimited });
        assert_eq!(Outcome::of(Err(&KiwoomError::Failed(err_1701.clone()))), Outcome::DailyLimited { until: None });
        assert_eq!(Outcome::of(Err(&KiwoomError::Gated { until: at(30), cause: GateCause::Failure(err_1701) })), Outcome::DailyLimited { until: Some(at(30)) });
        assert_eq!(Outcome::of(Err(&KiwoomError::Failed(err_1702.clone()))), Outcome::DailyLimited { until: None });
        assert_eq!(Outcome::of(Err(&KiwoomError::Gated { until: at(45), cause: GateCause::Failure(err_1702) })), Outcome::DailyLimited { until: Some(at(45)) });

        let mut breaker = open();
        breaker.record(Outcome::DailyLimited { until: None }, at(10));
        assert_eq!(breaker.health_at(at(10)), Health::Cooling { until: at(10 + COOL_DOWN_SECS) });
        assert_eq!(breaker.cooling_cause_at(at(10)), Some(CoolingCause::RateLimited));
        assert!(breaker.daily_limited_at(at(10)));
        assert!(!breaker.daily_limited_at(at(10 + COOL_DOWN_SECS)));

        breaker.record(Outcome::DailyLimited { until: Some(at(100)) }, at(20));
        assert_eq!(breaker.health_at(at(20)), Health::Cooling { until: at(100) });
        assert!(breaker.daily_limited_at(at(99)));
        breaker.record(Outcome::Answered, at(50));
        assert!(breaker.daily_limited_at(at(50)));
        breaker.record(Outcome::Answered, at(100));
        assert_eq!(breaker.health_at(at(100)), Health::Open);
        assert!(!breaker.daily_limited_at(at(100)));

        let mut per_sec = open();
        per_sec.record(Outcome::Gated { until: at(100), cause: CoolingCause::RateLimited }, at(20));
        assert_eq!(per_sec.cooling_cause_at(at(20)), Some(CoolingCause::RateLimited));
        assert!(!per_sec.daily_limited_at(at(20)));
    }

    #[test]
    fn in_flight_completions_after_daily_limit_do_not_clear_daily_limited_flag() {
        let mut breaker = open();
        breaker.record(Outcome::DailyLimited { until: Some(at(200)) }, at(10));
        assert!(breaker.daily_limited_at(at(10)));

        for outcome in [
            Outcome::Answered,
            Outcome::RequestFault,
            Outcome::PathStopped,
            Outcome::Transient,
            Outcome::Transient,
            Outcome::Transient,
            Outcome::UpstreamDown,
            Outcome::UpstreamDown,
            Outcome::UpstreamDown,
            Outcome::RateLimited,
            Outcome::Gated { until: at(250), cause: CoolingCause::Failing },
        ] {
            breaker.record(outcome, at(50));
            assert!(breaker.daily_limited_at(at(50)), "outcome {outcome:?} must not clear daily_limited during Cooling");
            assert_eq!(breaker.cooling_cause_at(at(50)), Some(CoolingCause::RateLimited));
        }
        assert_eq!(breaker.health_at(at(50)), Health::Cooling { until: at(250) });

        for _ in 0..=RATE_LIMITED_PER_MINUTE_LIMIT {
            breaker.record(Outcome::RateLimited, at(60));
            assert!(breaker.daily_limited_at(at(60)));
        }

        assert_eq!(breaker.health_at(at(250)), Health::Probing);
        assert!(!breaker.daily_limited_at(at(250)));
        breaker.record(Outcome::Answered, at(250));
        assert_eq!(breaker.health_at(at(250)), Health::Open);
        assert!(!breaker.daily_limited_at(at(250)));

        let mut rollover = open();
        rollover.record(Outcome::DailyLimited { until: Some(at(100_000)) }, at(10));
        assert!(rollover.daily_limited_at(at(10)));
        assert_eq!(rollover.health_at(at(10 + 86_400)), Health::Cooling { until: at(100_000) });
        assert!(!rollover.daily_limited_at(at(10 + 86_400)));
        rollover.record(Outcome::Gated { until: at(100_100), cause: CoolingCause::UpstreamDown }, at(10 + 86_400));
        assert!(!rollover.daily_limited_at(at(10 + 86_400)));
        assert_eq!(rollover.cooling_cause_at(at(10 + 86_400)), Some(CoolingCause::UpstreamDown));
    }
}
