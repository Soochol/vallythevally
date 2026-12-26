use std::time::Duration;

use domain::{KstDate, KstTime, TimeOfDay};

use crate::finalize::RetentionSettings;

const fn clock_time(hour: u32, minute: u32) -> TimeOfDay {
    match TimeOfDay::hms(hour, minute, 0) {
        Some(time) => time,
        None => unreachable!(),
    }
}

#[derive(Debug, Clone)]
pub struct ScheduleSettings {
    pub judge_at: TimeOfDay,
    pub plan_at: TimeOfDay,
    pub launch_at: TimeOfDay,
    pub close_at: TimeOfDay,
    pub reissue_at: TimeOfDay,
    pub market_open_grace: Duration,
    pub reissue_spacing: Duration,
    pub finalize_threads: usize,
    pub retention: RetentionSettings,
}

impl Default for ScheduleSettings {
    fn default() -> ScheduleSettings {
        ScheduleSettings {
            judge_at: clock_time(7, 20),
            plan_at: clock_time(7, 35),
            launch_at: clock_time(7, 55),
            close_at: clock_time(20, 5),
            reissue_at: clock_time(6, 0),
            market_open_grace: Duration::from_secs(10 * 60),
            reissue_spacing: Duration::from_secs(30),
            finalize_threads: 2,
            retention: RetentionSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayTimes {
    pub judge: KstTime,
    pub plan: KstTime,
    pub launch: KstTime,
    pub close: KstTime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReissueRound {
    pub starts: KstTime,
    pub closes: KstTime,
}

impl ScheduleSettings {
    pub fn check(&self) -> Result<(), String> {
        let ordered = [self.judge_at, self.plan_at, self.launch_at, self.close_at].windows(2).all(|pair| pair[0].secs() < pair[1].secs());
        if !ordered {
            return Err("하루 시각은 판단 < 계획 < 띄우기 < 마감 순서여야 합니다".to_owned());
        }
        if self.reissue_at.secs() >= self.judge_at.secs() {
            return Err("아침 토큰 재발급 시각은 판단 시각보다 앞이어야 합니다".to_owned());
        }
        if self.finalize_threads == 0 {
            return Err("병합 스레드 상한은 1 이상이어야 합니다".to_owned());
        }
        Ok(())
    }

    pub fn times_of(&self, day: KstDate) -> DayTimes {
        let at = |time| KstTime::from_kst_civil(day, time);
        DayTimes { judge: at(self.judge_at), plan: at(self.plan_at), launch: at(self.launch_at), close: at(self.close_at) }
    }

    pub fn reissue_round_at(&self, now: KstTime) -> Option<ReissueRound> {
        let today = now.kst_date();
        let round = |from: KstDate, start, until: KstDate, close| ReissueRound { starts: KstTime::from_kst_civil(from, start), closes: KstTime::from_kst_civil(until, close) };
        [
            round(today.add_days(-1), self.close_at, today, self.reissue_at),
            round(today, self.reissue_at, today, self.judge_at),
            round(today, self.close_at, today.add_days(1), self.reissue_at),
        ]
        .into_iter()
        .find(|round| round.starts <= now && now < round.closes)
    }

    pub fn next_reissue_after(&self, now: KstTime) -> KstTime {
        let today = now.kst_date();
        [(today, self.reissue_at), (today, self.close_at), (today.add_days(1), self.reissue_at)]
            .into_iter()
            .map(|(day, time)| KstTime::from_kst_civil(day, time))
            .find(|start| *start > now)
            .expect("내일 아침 회차는 언제나 지금보다 뒤다")
    }
}

pub fn parse_clock_time(text: &str) -> Option<TimeOfDay> {
    let (hour, minute) = text.split_once(':')?;
    let digits = |part: &str| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_digit());
    if !digits(hour) || !digits(minute) {
        return None;
    }
    TimeOfDay::hms(hour.parse().ok()?, minute.parse().ok()?, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_times_need_two_digit_hours_and_minutes() {
        assert_eq!(parse_clock_time("07:20"), Some(clock_time(7, 20)));
        assert_eq!(parse_clock_time("7:20"), None);
        assert_eq!(parse_clock_time("25:00"), None);
        assert_eq!(parse_clock_time("0720"), None);
    }

    fn at(date: u8, hour: u32, minute: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(2026, 11, date).unwrap(), clock_time(hour, minute))
    }

    fn starts_and_closes(now: KstTime) -> Option<(KstTime, KstTime)> {
        ScheduleSettings::default().reissue_round_at(now).map(|round| (round.starts, round.closes))
    }

    #[test]
    fn a_morning_round_runs_until_the_judge_time_and_an_evening_round_until_the_next_morning() {
        let morning = Some((at(20, 6, 0), at(20, 7, 20)));
        assert_eq!(starts_and_closes(at(20, 6, 0)), morning);
        assert_eq!(starts_and_closes(at(20, 7, 19)), morning);
        assert_eq!(starts_and_closes(at(20, 7, 20)), None);
        assert_eq!(starts_and_closes(at(20, 8, 0)), None);
        assert_eq!(starts_and_closes(at(20, 20, 4)), None);
        let evening = Some((at(20, 20, 5), at(21, 6, 0)));
        assert_eq!(starts_and_closes(at(20, 20, 5)), evening);
        assert_eq!(starts_and_closes(at(20, 23, 59)), evening);
        assert_eq!(starts_and_closes(at(21, 0, 0)), evening, "자정을 넘겨도 전날 저녁 회차다");
        assert_eq!(starts_and_closes(at(21, 5, 59)), evening);
        assert_eq!(starts_and_closes(at(21, 6, 0)), Some((at(21, 6, 0), at(21, 7, 20))));
    }

    #[test]
    fn the_next_round_is_the_first_start_after_now() {
        let schedule = ScheduleSettings::default();
        assert_eq!(schedule.next_reissue_after(at(20, 0, 0)), at(20, 6, 0));
        assert_eq!(schedule.next_reissue_after(at(20, 6, 0)), at(20, 20, 5));
        assert_eq!(schedule.next_reissue_after(at(20, 12, 0)), at(20, 20, 5));
        assert_eq!(schedule.next_reissue_after(at(20, 20, 5)), at(21, 6, 0));
    }

    #[test]
    fn the_morning_reissue_must_come_before_the_judge_time() {
        let late = ScheduleSettings { reissue_at: clock_time(7, 20), ..ScheduleSettings::default() };
        assert!(late.check().is_err());
        let just_before = ScheduleSettings { reissue_at: clock_time(7, 19), ..ScheduleSettings::default() };
        assert!(just_before.check().is_ok());
    }

    #[test]
    fn the_day_must_run_in_order() {
        assert!(ScheduleSettings::default().check().is_ok());
        let backwards = ScheduleSettings { plan_at: clock_time(7, 10), ..ScheduleSettings::default() };
        assert!(backwards.check().is_err());
    }
}
