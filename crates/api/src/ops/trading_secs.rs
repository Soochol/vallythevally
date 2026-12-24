use domain::{KstDate, KstTime};
use server::calendar::TradingHours;

const LOOKBACK_SECS: i64 = 14 * 86_400;

pub(super) fn trading_secs_between(from: KstTime, to: KstTime, hours_on: impl Fn(KstDate) -> Option<TradingHours>) -> i64 {
    let from = from.max(to.plus_secs(-LOOKBACK_SECS));
    std::iter::successors(Some(from.kst_date()), |day| Some(day.add_days(1)))
        .take_while(|day| *day <= to.kst_date())
        .filter_map(|day| hours_on(day).map(|hours| (day, hours)))
        .flat_map(|(day, hours)| hours.continuous_trading_windows().into_iter().map(move |(opens, closes)| (KstTime::from_kst_civil(day, opens), KstTime::from_kst_civil(day, closes))))
        .map(|(opens, closes)| (closes.min(to).unix() - opens.max(from).unix()).max(0))
        .sum()
}

#[cfg(test)]
mod tests {
    use domain::{TimeOfDay, Weekday};

    use super::*;

    fn at(day: u8, hour: u32, minute: u32, second: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(2026, 11, day).unwrap(), TimeOfDay::hms(hour, minute, second).unwrap())
    }

    fn weekdays(day: KstDate) -> Option<TradingHours> {
        (!matches!(day.weekday(), Weekday::Sat | Weekday::Sun)).then_some(TradingHours::DEFAULT)
    }

    #[test]
    fn only_the_time_when_trades_arrive_is_counted() {
        let cases = [
            ("장중", at(18, 10, 0, 0), at(18, 10, 5, 0), 300),
            ("개장 동시호가", at(18, 8, 49, 58), at(18, 8, 59, 59), 2),
            ("종가 동시호가와 애프터마켓 대기", at(18, 15, 19, 58), at(18, 15, 39, 59), 2),
            ("장 마감 뒤", at(18, 19, 59, 58), at(18, 23, 0, 0), 2),
            ("장중에 멈춘 채 마감", at(18, 19, 50, 0), at(18, 23, 0, 0), 600),
            ("다음 날 개장 직후", at(18, 20, 0, 0), at(19, 8, 0, 30), 30),
            ("주말", at(20, 20, 0, 0), at(22, 12, 0, 0), 0),
            ("기록 시각이 앞섬", at(18, 10, 0, 5), at(18, 10, 0, 0), 0),
        ];
        for (name, from, to, expected) in cases {
            assert_eq!(trading_secs_between(from, to, weekdays), expected, "{name}");
        }
    }

    #[test]
    fn a_late_opening_day_counts_from_its_own_opening() {
        let csat = |_| TradingHours::new(600, 990);
        assert_eq!(trading_secs_between(at(18, 20, 0, 0), at(19, 9, 59, 0), csat), 0);
        assert_eq!(trading_secs_between(at(18, 20, 0, 0), at(19, 10, 1, 0), csat), 60);
        assert_eq!(trading_secs_between(at(19, 16, 19, 0), at(19, 16, 39, 0), csat), 60);
    }
}
