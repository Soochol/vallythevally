use std::collections::VecDeque;

use domain::KstTime;
use server::kiwoom::error::Category;
use server::kiwoom::rest::KiwoomError;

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
pub(crate) enum Outcome {
    Answered,
    RequestFault,
    Transient,
    RateLimited,
    Gated { until: KstTime },
    PathStopped,
    TokenLost,
    Halted,
}

impl Outcome {
    pub(crate) fn of(result: Result<(), &KiwoomError>) -> Outcome {
        let Err(error) = result else { return Outcome::Answered };
        match error {
            KiwoomError::NotConnected | KiwoomError::TokenFile(_) => Outcome::TokenLost,
            KiwoomError::Gated { until, .. } => Outcome::Gated { until: *until },
            KiwoomError::Stopped(failure) => match failure.category() {
                Category::AuthBlocked => Outcome::Halted,
                Category::TokenInvalid => Outcome::TokenLost,
                _ => Outcome::PathStopped,
            },
            KiwoomError::Failed(failure) => match failure.category() {
                Category::RateLimit => Outcome::RateLimited,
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

#[derive(Debug)]
pub(crate) struct Breaker {
    health: Health,
    transient_streak: u32,
    rate_limited: VecDeque<KstTime>,
}

impl Breaker {
    pub(crate) fn new() -> Breaker {
        Breaker { health: Health::NoToken, transient_streak: 0, rate_limited: VecDeque::new() }
    }

    pub(crate) fn health(&self) -> Health {
        self.health
    }

    pub(crate) fn admits(&mut self, now: KstTime, in_flight: usize) -> bool {
        if let Health::Cooling { until } = self.health
            && now >= until
        {
            self.health = Health::Probing;
        }
        match self.health {
            Health::Open => true,
            Health::Probing => in_flight == 0,
            Health::Cooling { .. } | Health::NoToken | Health::Halted => false,
        }
    }

    pub(crate) fn token_present(&mut self, present: bool) {
        self.health = match (self.health, present) {
            (Health::Halted, _) => Health::Halted,
            (Health::NoToken, true) => Health::Open,
            (_, false) => Health::NoToken,
            (health, true) => health,
        };
    }

    pub(crate) fn record(&mut self, outcome: Outcome, now: KstTime) {
        match (self.health, outcome) {
            (Health::Halted, _) => return,
            (Health::NoToken, outcome) if outcome != Outcome::Halted => return,
            _ => {}
        }
        let cool = |from: KstTime| Health::Cooling { until: from.plus_secs(COOL_DOWN_SECS) };
        match outcome {
            Outcome::Answered | Outcome::RequestFault => {
                self.transient_streak = 0;
                if self.health == Health::Probing {
                    self.health = Health::Open;
                }
            }
            Outcome::PathStopped => {}
            Outcome::Transient => {
                self.transient_streak += 1;
                if self.health == Health::Probing || self.transient_streak >= TRANSIENT_STREAK_LIMIT {
                    self.transient_streak = 0;
                    self.health = cool(now);
                }
            }
            Outcome::RateLimited => {
                self.rate_limited.push_back(now);
                while self.rate_limited.front().is_some_and(|at| now.unix() - at.unix() >= 60) {
                    self.rate_limited.pop_front();
                }
                if self.health == Health::Probing || self.rate_limited.len() > RATE_LIMITED_PER_MINUTE_LIMIT {
                    self.rate_limited.clear();
                    self.health = cool(now);
                }
            }
            Outcome::Gated { until } => self.health = Health::Cooling { until: until.max(now.plus_secs(1)) },
            Outcome::TokenLost => self.health = Health::NoToken,
            Outcome::Halted => self.health = Health::Halted,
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

    #[test]
    fn a_lane_without_a_token_is_never_chosen_until_one_arrives() {
        let mut breaker = Breaker::new();
        assert!(!breaker.admits(at(0), 0));
        breaker.token_present(true);
        assert!(breaker.admits(at(0), 5));
        breaker.token_present(false);
        assert_eq!(breaker.health(), Health::NoToken);
    }

    #[test]
    fn three_transient_failures_in_a_row_cool_the_lane_then_one_probe_reopens_it() {
        let mut breaker = open();
        breaker.record(Outcome::Transient, at(0));
        breaker.record(Outcome::Answered, at(1));
        breaker.record(Outcome::Transient, at(2));
        breaker.record(Outcome::Transient, at(3));
        assert_eq!(breaker.health(), Health::Open, "성공이 끼면 연속이 끊긴다");
        breaker.record(Outcome::Transient, at(4));
        assert_eq!(breaker.health(), Health::Cooling { until: at(4 + COOL_DOWN_SECS) });
        assert!(!breaker.admits(at(63), 0));
        assert!(breaker.admits(at(64), 0));
        assert_eq!(breaker.health(), Health::Probing);
        assert!(!breaker.admits(at(64), 1), "반열림은 한 번에 하나만 보낸다");
        breaker.record(Outcome::Answered, at(65));
        assert_eq!(breaker.health(), Health::Open);
    }

    #[test]
    fn a_failed_probe_cools_the_lane_again() {
        let mut breaker = open();
        breaker.record(Outcome::Gated { until: at(30) }, at(0));
        assert!(breaker.admits(at(30), 0));
        breaker.record(Outcome::Transient, at(31));
        assert_eq!(breaker.health(), Health::Cooling { until: at(31 + COOL_DOWN_SECS) });
    }

    #[test]
    fn more_than_ten_rate_limits_in_a_minute_cool_the_lane() {
        let mut breaker = open();
        for second in 0..10 {
            breaker.record(Outcome::RateLimited, at(second * 5));
        }
        assert_eq!(breaker.health(), Health::Open);
        breaker.record(Outcome::RateLimited, at(70));
        assert_eq!(breaker.health(), Health::Open, "1분이 지난 제한 응답은 세지 않는다");
        for second in 71..80 {
            breaker.record(Outcome::RateLimited, at(second));
        }
        assert!(matches!(breaker.health(), Health::Cooling { .. }));
    }

    #[test]
    fn a_halted_lane_stays_halted_even_when_a_new_token_arrives() {
        let mut breaker = open();
        breaker.record(Outcome::Halted, at(0));
        breaker.token_present(true);
        breaker.record(Outcome::Answered, at(1));
        assert_eq!(breaker.health(), Health::Halted);
        assert!(!breaker.admits(at(10_000), 0));
    }

    #[test]
    fn a_late_answer_from_a_request_sent_before_the_token_vanished_keeps_the_lane_closed() {
        let mut breaker = open();
        breaker.token_present(false);
        for outcome in [Outcome::Answered, Outcome::Gated { until: at(5) }, Outcome::Transient, Outcome::Transient, Outcome::Transient] {
            breaker.record(outcome, at(1));
        }
        assert_eq!(breaker.health(), Health::NoToken);
        assert!(!breaker.admits(at(1_000), 0));
        breaker.record(Outcome::Halted, at(2));
        assert_eq!(breaker.health(), Health::Halted);
    }

    #[test]
    fn a_lost_token_closes_the_lane_until_the_token_file_changes() {
        let mut breaker = open();
        breaker.record(Outcome::TokenLost, at(0));
        assert!(!breaker.admits(at(1_000), 0));
        breaker.token_present(true);
        assert_eq!(breaker.health(), Health::Open);
    }
}
