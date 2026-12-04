use crate::input::Date;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Board {
    #[default]
    Kospi,
    Kosdaq,
    Etf,
}

const UNIFIED_TICK_DATE: (u32, u32, u32) = (2023, 1, 25);
const ETF_ONE_WON_DATE: (u32, u32, u32) = (2023, 12, 11);

const UNIFIED: [(f64, f64); 6] = [
    (2_000.0, 1.0),
    (5_000.0, 5.0),
    (20_000.0, 10.0),
    (50_000.0, 50.0),
    (200_000.0, 100.0),
    (500_000.0, 500.0),
];

const LEGACY_KOSPI: [(f64, f64); 6] = [
    (1_000.0, 1.0),
    (5_000.0, 5.0),
    (10_000.0, 10.0),
    (50_000.0, 50.0),
    (100_000.0, 100.0),
    (500_000.0, 500.0),
];

const LEGACY_KOSDAQ: [(f64, f64); 4] = [
    (1_000.0, 1.0),
    (5_000.0, 5.0),
    (10_000.0, 10.0),
    (50_000.0, 50.0),
];

const SNAP_EPS: f64 = 1e-11;

fn lookup(price: f64, bands: &[(f64, f64)], top: f64) -> f64 {
    for &(limit, step) in bands {
        if price < limit {
            return step;
        }
    }
    top
}

fn on_or_after(date: Date, (y, m, d): (u32, u32, u32)) -> bool {
    Date::from_ymd(y, m, d).is_some_and(|from| date.day_only() >= from)
}

pub fn tick_size(price: f64, date: Date, board: Board) -> f64 {
    match board {
        Board::Etf => {
            if on_or_after(date, ETF_ONE_WON_DATE) && price < 2_000.0 {
                1.0
            } else {
                5.0
            }
        }
        Board::Kospi | Board::Kosdaq if on_or_after(date, UNIFIED_TICK_DATE) => lookup(price, &UNIFIED, 1_000.0),
        Board::Kospi => lookup(price, &LEGACY_KOSPI, 1_000.0),
        Board::Kosdaq => lookup(price, &LEGACY_KOSDAQ, 100.0),
    }
}

pub fn round_up(price: f64, date: Date, board: Board) -> f64 {
    if !price.is_finite() || price <= 0.0 {
        return price;
    }
    let step = tick_size(price, date, board);
    let q = price / step;
    let nearest = q.round();
    if (q - nearest).abs() <= SNAP_EPS * q.abs().max(1.0) {
        return nearest * step;
    }
    q.ceil() * step
}

pub fn round_down(price: f64, date: Date, board: Board) -> f64 {
    if !price.is_finite() || price <= 0.0 {
        return price;
    }
    let step = tick_size(price, date, board);
    let q = price / step;
    let nearest = q.round();
    if (q - nearest).abs() <= SNAP_EPS * q.abs().max(1.0) {
        let snapped = nearest * step;
        return if snapped > 0.0 { snapped } else { price };
    }
    let floored = q.floor() * step;
    if floored > 0.0 { floored } else { price }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: u32, m: u32, d: u32) -> Date {
        Date::from_ymd(y, m, d).unwrap()
    }

    #[test]
    fn unified_table_applies_to_kospi_and_kosdaq_from_2023_01_25() {
        let on_day = day(2023, 1, 25);
        let cases = [
            (1.0, 1.0),
            (1_999.0, 1.0),
            (2_000.0, 5.0),
            (4_995.0, 5.0),
            (5_000.0, 10.0),
            (19_990.0, 10.0),
            (20_000.0, 50.0),
            (49_950.0, 50.0),
            (50_000.0, 100.0),
            (199_900.0, 100.0),
            (200_000.0, 500.0),
            (499_500.0, 500.0),
            (500_000.0, 1_000.0),
            (1_000_000.0, 1_000.0),
        ];
        for board in [Board::Kospi, Board::Kosdaq] {
            for (price, expected) in cases {
                assert_eq!(tick_size(price, on_day, board), expected, "{board:?} {price}");
            }
        }
    }

    #[test]
    fn legacy_tables_differ_between_kospi_and_kosdaq_before_2023_01_25() {
        let before = day(2023, 1, 24);
        let kospi = [
            (999.0, 1.0),
            (1_000.0, 5.0),
            (1_999.0, 5.0),
            (4_995.0, 5.0),
            (5_000.0, 10.0),
            (9_990.0, 10.0),
            (10_000.0, 50.0),
            (49_950.0, 50.0),
            (50_000.0, 100.0),
            (99_900.0, 100.0),
            (100_000.0, 500.0),
            (499_500.0, 500.0),
            (500_000.0, 1_000.0),
        ];
        for (price, expected) in kospi {
            assert_eq!(tick_size(price, before, Board::Kospi), expected, "kospi {price}");
        }
        let kosdaq = [
            (999.0, 1.0),
            (1_000.0, 5.0),
            (4_995.0, 5.0),
            (5_000.0, 10.0),
            (9_990.0, 10.0),
            (10_000.0, 50.0),
            (49_950.0, 50.0),
            (50_000.0, 100.0),
            (100_000.0, 100.0),
            (600_000.0, 100.0),
        ];
        for (price, expected) in kosdaq {
            assert_eq!(tick_size(price, before, Board::Kosdaq), expected, "kosdaq {price}");
        }
        assert_eq!(tick_size(150_000.0, before.at_minute(15 * 60).unwrap(), Board::Kospi), 500.0);
        assert_eq!(tick_size(150_000.0, day(2023, 1, 25).at_minute(9 * 60).unwrap(), Board::Kospi), 100.0);
    }

    #[test]
    fn etf_ticks_split_under_two_thousand_from_2023_12_11() {
        assert_eq!(tick_size(1_500.0, day(2023, 12, 10), Board::Etf), 5.0);
        assert_eq!(tick_size(1_999.0, day(2023, 12, 11), Board::Etf), 1.0);
        assert_eq!(tick_size(2_000.0, day(2023, 12, 11), Board::Etf), 5.0);
        assert_eq!(tick_size(600_000.0, day(2024, 6, 1), Board::Etf), 5.0);
    }

    #[test]
    fn rounding_goes_up_for_buys_down_for_sells_and_absorbs_float_dust() {
        let d = day(2024, 1, 2);
        assert_eq!(round_up(10_001.0, d, Board::Kospi), 10_010.0);
        assert_eq!(round_down(10_009.0, d, Board::Kospi), 10_000.0);
        assert_eq!(round_up(10_000.0, d, Board::Kospi), 10_000.0);
        assert_eq!(round_down(10_000.0, d, Board::Kospi), 10_000.0);
        assert_eq!(round_up(10_000.0 * (1.0 + 0.001), d, Board::Kospi), 10_010.0);
        assert_eq!(round_down(10_000.0 * (1.0 - 0.001), d, Board::Kospi), 9_990.0);
        assert_eq!(round_up(4_996.0, d, Board::Kospi), 5_000.0);
        assert_eq!(round_down(4_999.0, d, Board::Kospi), 4_995.0);
        assert_eq!(round_up(49_960.0, d, Board::Kospi), 50_000.0);
        assert_eq!(round_down(50_040.0, d, Board::Kospi), 50_000.0);
        assert_eq!(round_down(0.4, d, Board::Kospi), 0.4);
    }
}
