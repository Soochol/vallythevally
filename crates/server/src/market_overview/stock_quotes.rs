use std::collections::HashMap;

use domain::{KstTime, StockCode};

use super::derived::board_usable_for_phase;
use super::session::{observation_day, phase_at};
use super::{OverviewHost, host_trading_days};
use crate::shared_data::{DataKind, SharedData};

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct StockQuote {
    pub(crate) price: i64,
    pub(crate) change_rate: f64,
}

#[derive(Default)]
pub(crate) struct StockQuotes {
    by_code: HashMap<StockCode, StockQuote>,
}

impl StockQuotes {
    pub(crate) async fn read<H: OverviewHost + ?Sized>(host: &H, now: KstTime) -> StockQuotes {
        let shared = host.overview_shared();
        if !shared.is_ready(DataKind::SnapshotCombined) {
            return StockQuotes::default();
        }
        let (today_open, obs_open) = host_trading_days(host, now).await;
        StockQuotes::read_with_days(shared, now, today_open, obs_open)
    }

    pub(crate) fn read_with_days(shared: &SharedData, now: KstTime, today_open: bool, obs_open: bool) -> StockQuotes {
        let market_phase = phase_at(now, today_open);
        let expected_day = observation_day(now).yyyymmdd();
        let Some(combined) = shared
            .is_ready(DataKind::SnapshotCombined)
            .then(|| shared.snapshot_combined.current())
            .flatten()
            .filter(|loaded| board_usable_for_phase(loaded, &expected_day, !obs_open, market_phase))
        else {
            return StockQuotes::default();
        };
        let by_code = combined
            .body
            .stocks
            .iter()
            .filter(|row| row.base_won > 0 && row.current_won > 0)
            .filter_map(|row| {
                let code = StockCode::parse(&row.code).ok()?;
                let price = i64::try_from(row.current_won).ok()?;
                let change_rate = (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0;
                change_rate.is_finite().then_some((code, StockQuote { price, change_rate }))
            })
            .collect();
        StockQuotes { by_code }
    }

    pub(crate) fn get(&self, code: StockCode) -> Option<StockQuote> {
        self.by_code.get(&code).copied()
    }
}
