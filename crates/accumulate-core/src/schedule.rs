use std::collections::BTreeSet;

use contract::accumulate::AccumulateRuleId;
use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use serde::{Deserialize, Serialize};

use crate::types::{AtMinute, Cycle, MonthDay, RuleConfig};

const MAX_HOLIDAY_SPAN_DAYS: i64 = 31;
const MAX_NEXT_RUN_SEARCH_DAYS: i64 = 90;

pub const MISSED_CUTOFF_HOUR: u32 = 15;
pub const MISSED_CUTOFF_MINUTE: u32 = 16;
pub const EOD_SETTLE_HOUR: u32 = 15;
pub const EOD_SETTLE_MINUTE: u32 = 40;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Calendar {
    closed_days: BTreeSet<KstDate>,
    open_overrides: BTreeSet<KstDate>,
    extra_closed_days: BTreeSet<KstDate>,
}

impl Calendar {
    pub fn weekend_only() -> Calendar {
        Calendar::default()
    }

    pub fn from_holidays(holidays: impl IntoIterator<Item = KstDate>) -> Calendar {
        Calendar { closed_days: holidays.into_iter().collect(), open_overrides: BTreeSet::new(), extra_closed_days: BTreeSet::new() }
    }

    pub fn with_open_overrides(mut self, open_days: impl IntoIterator<Item = KstDate>) -> Calendar {
        self.open_overrides.extend(open_days);
        self
    }

    pub fn mark_closed(&mut self, day: KstDate) {
        self.extra_closed_days.insert(day);
    }

    pub fn is_trading_day(&self, day: KstDate) -> bool {
        if self.extra_closed_days.contains(&day) {
            return false;
        }
        if self.open_overrides.contains(&day) {
            return true;
        }
        if self.closed_days.contains(&day) {
            return false;
        }
        !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
    }
}

pub fn next_trading_day(date: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> Option<KstDate> {
    (0..=MAX_HOLIDAY_SPAN_DAYS).map(|offset| date.add_days(offset)).find(|candidate| is_trading_day(*candidate))
}

pub fn matches_calendar_day(cycle: Cycle, date: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> bool {
    match cycle {
        Cycle::Daily => is_trading_day(date),
        Cycle::Weekly { weekdays } => weekdays.contains(date.weekday()),
        Cycle::Monthly { day: MonthDay::Day(day) } => date.day() == day.get(),
        Cycle::Monthly { day: MonthDay::Last } => date == date.last_of_month(),
    }
}

pub fn due_on(cycle: Cycle, day: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> bool {
    if !is_trading_day(day) {
        return false;
    }
    if matches!(cycle, Cycle::Daily) {
        return true;
    }
    for back in 0..=MAX_HOLIDAY_SPAN_DAYS {
        let candidate = day.add_days(-back);
        if back > 0 && is_trading_day(candidate) {
            break;
        }
        if matches_calendar_day(cycle, candidate, &is_trading_day) {
            return true;
        }
    }
    false
}

pub fn next_run_date(cycle: Cycle, from_day: KstDate, ran_on_from_day: bool, is_trading_day: impl Fn(KstDate) -> bool) -> Option<KstDate> {
    let start = if ran_on_from_day { from_day.add_days(1) } else { from_day };
    (0..MAX_NEXT_RUN_SEARCH_DAYS).map(|offset| start.add_days(offset)).find(|candidate| due_on(cycle, *candidate, &is_trading_day))
}

pub fn scheduled_time(date: KstDate, at_minute: AtMinute) -> KstTime {
    KstTime::from_kst_civil(date, at_minute.time_of_day())
}

pub fn missed_cutoff(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::hms(MISSED_CUTOFF_HOUR, MISSED_CUTOFF_MINUTE, 0).expect("15:16은 유효한 시각이다"))
}

pub fn eod_settle_time(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::hms(EOD_SETTLE_HOUR, EOD_SETTLE_MINUTE, 0).expect("15:40은 유효한 시각이다"))
}

pub fn next_day_check(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day.add_days(1), TimeOfDay::hms(0, 0, 5).expect("00:00:05는 유효한 시각이다"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "state")]
pub enum RuleScheduleState {
    NotDue,
    Upcoming { at_unix: i64 },
    DueNow,
    Missed,
}

pub fn classify_rule_at(rule: &RuleConfig, now_ms: i64, already_ran_today: bool, is_trading_day: impl Fn(KstDate) -> bool) -> RuleScheduleState {
    if !rule.enabled || already_ran_today || !rule.active_at(now_ms) {
        return RuleScheduleState::NotDue;
    }
    let now = KstTime::from_unix(now_ms.div_euclid(1000));
    let today = now.kst_date();
    if !due_on(rule.cycle, today, is_trading_day) {
        return RuleScheduleState::NotDue;
    }
    let run_at = scheduled_time(today, rule.at_minute);
    if rule.created_at_ms > run_at.unix().saturating_mul(1000) {
        return RuleScheduleState::NotDue;
    }
    if now >= missed_cutoff(today) {
        return RuleScheduleState::Missed;
    }
    if now >= run_at {
        return RuleScheduleState::DueNow;
    }
    RuleScheduleState::Upcoming { at_unix: run_at.unix() }
}

pub fn next_wake_time(rules: &[RuleConfig], already_ran: impl Fn(&AccumulateRuleId) -> bool, has_pending_today: bool, now_ms: i64, is_trading_day: impl Fn(KstDate) -> bool) -> KstTime {
    let now = KstTime::from_unix(now_ms.div_euclid(1000));
    let today = now.kst_date();
    let mut earliest = next_day_check(today);
    if has_pending_today {
        let settle = eod_settle_time(today);
        if now < settle && settle < earliest {
            earliest = settle;
        } else if now >= settle {
            return now;
        }
    }
    for rule in rules {
        match classify_rule_at(rule, now_ms, already_ran(&rule.id), &is_trading_day) {
            RuleScheduleState::DueNow | RuleScheduleState::Missed => return now,
            RuleScheduleState::Upcoming { at_unix } => {
                let candidate = KstTime::from_unix(at_unix);
                if candidate < earliest {
                    earliest = candidate;
                }
            }
            RuleScheduleState::NotDue => {}
        }
    }
    earliest
}

#[cfg(test)]
mod tests {
    use contract::SymbolCode;

    use super::*;
    use crate::types::{Basis, DayOfMonth, OrderKind, RuleMode, Weekdays, Won};

    fn d(y: i32, m: u8, day: u8) -> KstDate {
        KstDate::new(y, m, day).unwrap()
    }

    fn t_ms(y: i32, m: u8, day: u8, h: u32, min: u32, sec: u32) -> i64 {
        KstTime::from_kst_civil(d(y, m, day), TimeOfDay::hms(h, min, sec).unwrap()).unix() * 1000
    }

    fn sample_rule(id: &str, cycle: Cycle, at_minute: AtMinute, created_at_ms: i64, expires_at_ms: i64) -> RuleConfig {
        RuleConfig {
            id: AccumulateRuleId::parse(id).unwrap(),
            symbol: SymbolCode::parse("005930").unwrap(),
            mode: RuleMode::Live,
            basis: Basis::Amount { won: Won(100_000) },
            carry_enabled: false,
            carry_won: Won::ZERO,
            cycle,
            at_minute,
            order_kind: OrderKind::Market,
            price_cap_won: None,
            enabled: true,
            created_at_ms,
            expires_at_ms,
        }
    }

    #[test]
    fn daily_runs_only_on_trading_days() {
        let cal = Calendar::from_holidays([d(2026, 12, 25)]);
        assert!(due_on(Cycle::Daily, d(2026, 12, 24), |day| cal.is_trading_day(day)));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 25), |day| cal.is_trading_day(day)));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 26), |day| cal.is_trading_day(day)));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 27), |day| cal.is_trading_day(day)));
        assert!(due_on(Cycle::Daily, d(2026, 12, 28), |day| cal.is_trading_day(day)));
        assert_eq!(next_run_date(Cycle::Daily, d(2026, 12, 24), true, |day| cal.is_trading_day(day)), Some(d(2026, 12, 28)));
    }

    #[test]
    fn weekly_and_monthly_roll_over_holidays_and_leap_years() {
        let cal = Calendar::from_holidays([d(2026, 12, 25), d(2026, 12, 31), d(2027, 1, 1)]);
        let is_open = |day| cal.is_trading_day(day);
        let fridays = Cycle::Weekly { weekdays: Weekdays::from_weekdays(&[Weekday::Fri]).unwrap() };
        assert!(!due_on(fridays, d(2026, 12, 25), is_open));
        assert!(due_on(fridays, d(2026, 12, 28), is_open));
        assert!(!due_on(fridays, d(2026, 12, 29), is_open));

        let last = Cycle::Monthly { day: MonthDay::Last };
        assert!(!due_on(last, d(2026, 12, 31), is_open));
        assert!(due_on(last, d(2027, 1, 4), is_open));

        let leap_cal = Calendar::weekend_only();
        assert!(!due_on(last, d(2028, 2, 28), |day| leap_cal.is_trading_day(day)));
        assert!(due_on(last, d(2028, 2, 29), |day| leap_cal.is_trading_day(day)));
        assert_eq!(next_run_date(Cycle::Monthly { day: MonthDay::Day(DayOfMonth::new(28).unwrap()) }, d(2026, 11, 28), false, |day| leap_cal.is_trading_day(day)), Some(d(2026, 11, 30)));
    }

    #[test]
    fn calendar_respects_open_overrides_and_dynamic_closed_marks() {
        let mut cal = Calendar::from_holidays([d(2026, 12, 25)]).with_open_overrides([d(2026, 12, 25)]);
        assert!(cal.is_trading_day(d(2026, 12, 25)));
        cal.mark_closed(d(2026, 12, 25));
        assert!(!cal.is_trading_day(d(2026, 12, 25)));
    }

    #[test]
    fn classify_rule_distinguishes_upcoming_due_missed_and_late_creation() {
        let cal = Calendar::weekend_only();
        let is_open = |day| cal.is_trading_day(day);
        let created = t_ms(2027, 1, 17, 10, 0, 0);
        let expires = t_ms(2027, 2, 17, 10, 0, 0);
        let rule = sample_rule("rule-0001", Cycle::Daily, AtMinute::from_hm(9, 30).unwrap(), created, expires);

        assert_eq!(classify_rule_at(&rule, t_ms(2027, 1, 18, 9, 29, 59), false, is_open), RuleScheduleState::Upcoming { at_unix: scheduled_time(d(2027, 1, 18), rule.at_minute).unix() });
        assert_eq!(classify_rule_at(&rule, t_ms(2027, 1, 18, 9, 30, 0), false, is_open), RuleScheduleState::DueNow);
        assert_eq!(classify_rule_at(&rule, t_ms(2027, 1, 18, 15, 15, 59), false, is_open), RuleScheduleState::DueNow);
        assert_eq!(classify_rule_at(&rule, t_ms(2027, 1, 18, 15, 16, 0), false, is_open), RuleScheduleState::Missed);
        assert_eq!(classify_rule_at(&rule, t_ms(2027, 1, 18, 10, 0, 0), true, is_open), RuleScheduleState::NotDue);

        let late_rule = sample_rule("rule-0002", Cycle::Daily, AtMinute::from_hm(9, 30).unwrap(), t_ms(2027, 1, 18, 14, 0, 0), expires);
        assert_eq!(classify_rule_at(&late_rule, t_ms(2027, 1, 18, 14, 5, 0), false, is_open), RuleScheduleState::NotDue);
        assert_eq!(classify_rule_at(&late_rule, t_ms(2027, 1, 18, 15, 20, 0), false, is_open), RuleScheduleState::NotDue);
        assert_eq!(classify_rule_at(&late_rule, t_ms(2027, 1, 19, 9, 30, 0), false, is_open), RuleScheduleState::DueNow);
    }

    #[test]
    fn next_wake_picks_earliest_rule_eod_settlement_or_next_day() {
        let cal = Calendar::weekend_only();
        let is_open = |day| cal.is_trading_day(day);
        let created = t_ms(2027, 1, 17, 10, 0, 0);
        let expires = t_ms(2027, 2, 17, 10, 0, 0);
        let r1 = sample_rule("rule-0001", Cycle::Daily, AtMinute::from_hm(10, 0).unwrap(), created, expires);
        let r2 = sample_rule("rule-0002", Cycle::Daily, AtMinute::from_hm(9, 30).unwrap(), created, expires);
        let rules = [r1.clone(), r2.clone()];

        let wake = next_wake_time(&rules, |_| false, false, t_ms(2027, 1, 18, 9, 0, 0), is_open);
        assert_eq!(wake, scheduled_time(d(2027, 1, 18), AtMinute::from_hm(9, 30).unwrap()));

        let done = [r1.id.clone(), r2.id.clone()];
        let settle_wake = next_wake_time(&rules, |id| done.contains(id), true, t_ms(2027, 1, 18, 11, 0, 0), is_open);
        assert_eq!(settle_wake, eod_settle_time(d(2027, 1, 18)));

        let next_day_wake = next_wake_time(&rules, |id| done.contains(id), false, t_ms(2027, 1, 18, 11, 0, 0), is_open);
        assert_eq!(next_day_wake, next_day_check(d(2027, 1, 18)));
    }
}
