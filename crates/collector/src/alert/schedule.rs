use collector::supervise::{DayPhase, ObservationVerdict};
use domain::{KstTime, TimeOfDay, Weekday};

const WEEKDAY_DISCONNECT_START: TimeOfDay = match TimeOfDay::hms(7, 50, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
const WEEKDAY_DISCONNECT_END: TimeOfDay = match TimeOfDay::hms(7, 55, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
const SUNDAY_DISCONNECT_START: TimeOfDay = match TimeOfDay::hms(5, 0, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
const SUNDAY_DISCONNECT_END: TimeOfDay = match TimeOfDay::hms(5, 15, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
const REGULAR_OPEN: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
const REGULAR_CLOSE: TimeOfDay = match TimeOfDay::hms(15, 30, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};

pub fn is_scheduled_disconnect(now: KstTime) -> bool {
    let day = now.kst_date();
    let (start, end) = match day.weekday() {
        Weekday::Sun => (SUNDAY_DISCONNECT_START, SUNDAY_DISCONNECT_END),
        _ => (WEEKDAY_DISCONNECT_START, WEEKDAY_DISCONNECT_END),
    };
    now >= KstTime::from_kst_civil(day, start) && now < KstTime::from_kst_civil(day, end)
}

pub fn is_regular_market_hours(now: KstTime) -> bool {
    let day = now.kst_date();
    if matches!(day.weekday(), Weekday::Sat | Weekday::Sun) {
        return false;
    }
    now >= KstTime::from_kst_civil(day, REGULAR_OPEN) && now <= KstTime::from_kst_civil(day, REGULAR_CLOSE)
}

pub fn is_quiet_window(now: KstTime, phase: DayPhase, observation: Option<ObservationVerdict>) -> bool {
    if is_scheduled_disconnect(now) {
        return true;
    }
    if phase != DayPhase::Collecting {
        return true;
    }
    if observation == Some(ObservationVerdict::NotObserved) {
        return true;
    }
    !is_regular_market_hours(now)
}
