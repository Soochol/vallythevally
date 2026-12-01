use crate::input::Date;

const STATUTORY_SALE_TAX: [((u32, u32, u32), f64); 6] = [
    ((2019, 6, 3), 0.0025),
    ((2021, 1, 1), 0.0023),
    ((2023, 1, 1), 0.0020),
    ((2024, 1, 1), 0.0018),
    ((2025, 1, 1), 0.0015),
    ((2026, 1, 1), 0.0020),
];

const BEFORE_JUNE_2019: f64 = 0.0030;

pub fn statutory_sale_tax(date: Date) -> f64 {
    STATUTORY_SALE_TAX
        .iter()
        .rev()
        .find(|((y, m, d), _)| Date::from_ymd(*y, *m, *d).is_some_and(|from| date >= from))
        .map_or(BEFORE_JUNE_2019, |(_, rate)| *rate)
}
