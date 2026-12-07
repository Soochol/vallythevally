use domain::SymbolKind;

use crate::forensics::FillSide;

const ETF_BANDS: &[(u64, u64, u64)] = &[
    (0, 2_000, 1),
    (2_000, u64::MAX, 5),
];

const STOCK_BANDS: &[(u64, u64, u64)] = &[
    (0, 2_000, 1),
    (2_000, 5_000, 5),
    (5_000, 20_000, 10),
    (20_000, 50_000, 50),
    (50_000, 200_000, 100),
    (200_000, 500_000, 500),
    (500_000, u64::MAX, 1_000),
];

pub fn signed_tick_diff(from_price: u64, to_price: u64, kind: SymbolKind) -> i64 {
    if from_price == to_price {
        return 0;
    }
    if to_price < from_price {
        return -signed_tick_diff(to_price, from_price, kind);
    }
    let bands = match kind {
        SymbolKind::Etf | SymbolKind::Etn => ETF_BANDS,
        SymbolKind::Index
        | SymbolKind::Common
        | SymbolKind::Preferred
        | SymbolKind::Reit
        | SymbolKind::Infrastructure
        | SymbolKind::MutualFund => STOCK_BANDS,
    };
    let mut ticks = 0.0f64;
    for &(lo, hi, step) in bands {
        let start = from_price.max(lo);
        let end = to_price.min(hi);
        if start < end {
            ticks += (end - start) as f64 / step as f64;
        }
    }
    ticks.round() as i64
}

pub fn slippage_ticks(side: FillSide, intended_price: u64, fill_price: u64, kind: SymbolKind) -> i64 {
    match side {
        FillSide::Buy => signed_tick_diff(intended_price, fill_price, kind),
        FillSide::Sell => signed_tick_diff(fill_price, intended_price, kind),
    }
}
