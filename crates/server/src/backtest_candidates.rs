use std::collections::HashMap;

use backtest::Strategy;
use serde::Serialize;
use ts_rs::TS;

use crate::backtest_input::{Prepared, compute_signals};
use crate::backtest_run::CachedRun;
use crate::compute_gate::Stop;
use crate::screener::memory::Edition;

pub const MAX_CANDIDATES: usize = 50;

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestCandidate {
    pub code: String,
    pub name: String,
    pub rank: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestCandidates {
    pub day: Option<String>,
    #[ts(type = "number")]
    pub generation: u64,
    pub candidates: Vec<BacktestCandidate>,
}

fn extract(edition: &Edition, prepared: &Prepared<'_>, signals: &[(usize, backtest::Signals)]) -> BacktestCandidates {
    let Some(last_cell) = prepared.calendar.len().checked_sub(1) else {
        return BacktestCandidates { day: None, generation: edition.generation(), candidates: Vec::new() };
    };
    let target = last_cell as u32;
    let day = Some(prepared.calendar[last_cell].to_string());
    let names: HashMap<&str, &str> = edition.stock_names().collect();
    let mut candidates = Vec::new();
    for (s, sig) in signals {
        let days = prepared.days(*s);
        if days.last() != Some(&target) {
            continue;
        }
        let last_i = days.len() - 1;
        if !sig.entry.get(last_i).copied().unwrap_or(false) {
            continue;
        }
        let code = &prepared.codes[*s];
        let name = names.get(code.as_str()).map_or_else(String::new, |n| (*n).to_string());
        let rank = sig.rank.as_ref().and_then(|r| r.get(last_i).copied()).filter(|v| v.is_finite());
        candidates.push(BacktestCandidate { code: code.clone(), name, rank });
    }
    candidates.sort_by(|a, b| {
        let key = |c: &BacktestCandidate| c.rank.unwrap_or(f64::NEG_INFINITY);
        key(b).total_cmp(&key(a)).then_with(|| a.code.cmp(&b.code))
    });
    candidates.truncate(MAX_CANDIDATES);
    BacktestCandidates { day, generation: edition.generation(), candidates }
}

pub(crate) fn compute(edition: &Edition, strategy: &Strategy, cached: Option<&CachedRun>, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<BacktestCandidates, Stop> {
    if let Some(stop) = should_stop() {
        return Err(stop);
    }
    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(Stop::Cancelled) };
    match cached {
        Some(run) => {
            if let Some(stop) = should_stop() {
                return Err(stop);
            }
            Ok(extract(edition, &prepared, &run.signals))
        }
        None => {
            let signals = compute_signals(&prepared, strategy, should_stop)?;
            Ok(extract(edition, &prepared, &signals))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;
    use std::sync::Arc;

    use domain::{KstDate, StockCode};

    use super::*;
    use crate::api::{ExcludeKind, Market};
    use crate::backtest_run::tests::{market, open_days};
    use crate::backtest_run::{BacktestRequest, BacktestService};
    use crate::kiwoom::wire::ScreenerListing;

    #[tokio::test]
    async fn candidates_picks_last_bar_entry_filtered_by_universe_and_sorted_by_rank() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 120);
        let (_dir, store) = market(8, &days);
        let codes: Vec<StockCode> = (0..8).map(|i| StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect();
        let listing: Vec<ScreenerListing> = codes
            .iter()
            .enumerate()
            .map(|(i, &code)| ScreenerListing {
                code,
                name: format!("종목{i}"),
                listed_on: Some(days[0]),
                excludable_as: if i == 1 { vec![ExcludeKind::Etf] } else { vec![] },
                market: if i == 0 { Market::Kosdaq } else { Market::Kospi },
                listed_shares: NonZeroU64::new(1_000_000),
            })
            .collect();
        store.replace_listing(&listing).unwrap();
        let edition = Arc::new(Edition::load(&store).unwrap());
        let service = BacktestService::default();

        let source = "universe(markets=\"kospi\", exclude=\"etf\", where=close > 0)\nbuy(when=close > 0, rank=close)\nsell(when=close < 0)\n";
        let result = service.candidates(edition.clone(), BacktestRequest { source: source.into(), params: vec![], session: None }, "a").await.unwrap();
        assert_eq!(result.day.as_deref(), Some(days.last().unwrap().to_string().as_str()));
        assert_eq!(result.generation, edition.generation());
        assert_eq!(result.candidates.len(), 6, "코스닥 1개와 ETF 1개를 뺀 6개");
        assert!(!result.candidates.iter().any(|c| c.code == "300000" || c.code == "300001"));
        assert!(result.candidates.iter().all(|c| c.name.starts_with("종목") && c.rank.is_some()));
        for pair in result.candidates.windows(2) {
            assert!(pair[0].rank.unwrap() >= pair[1].rank.unwrap());
        }

        let filtered = "universe(where=close > 1e12)\nbuy(when=close > 0, rank=close)\n";
        let empty = service.candidates(edition.clone(), BacktestRequest { source: filtered.into(), params: vec![], session: None }, "a").await.unwrap();
        assert!(empty.candidates.is_empty(), "universe(where=)를 못 지나면 후보에 들지 않는다");

        let unranked = "buy(when=close > 0)\n";
        let by_code = service.candidates(edition, BacktestRequest { source: unranked.into(), params: vec![], session: None }, "a").await.unwrap();
        assert_eq!(by_code.candidates.len(), 8);
        assert!(by_code.candidates.iter().all(|c| c.rank.is_none()));
        let ordered: Vec<&str> = by_code.candidates.iter().map(|c| c.code.as_str()).collect();
        assert_eq!(ordered, ["300000", "300001", "300002", "300003", "300004", "300005", "300006", "300007"]);
    }

    #[tokio::test]
    async fn candidates_caps_at_fifty_and_supports_cross_sectional_rank_and_warm_cache() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 60);
        let (_dir, store) = market(60, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());

        let always = "buy(when=close > 0, rank=roc(close, 5))\n";
        let req = BacktestRequest { source: always.into(), params: vec![], session: None };
        let cold = BacktestService::default();
        let from_cold = cold.candidates(edition.clone(), req.clone(), "a").await.unwrap();
        assert_eq!(from_cold.candidates.len(), MAX_CANDIDATES);

        let warm = BacktestService::default();
        let _ = warm.run(edition.clone(), req.clone(), "a").await.unwrap();
        let from_warm = warm.candidates(edition.clone(), req, "a").await.unwrap();
        assert_eq!(*from_warm, *from_cold);

        let cross = "buy(when=rank_top(close, 7), rank=close)\n";
        let cross_res = cold.candidates(edition.clone(), BacktestRequest { source: cross.into(), params: vec![], session: None }, "a").await.unwrap();
        assert_eq!(cross_res.candidates.len(), 7);

        let minute = "strategy(period=\"60m\")\nbuy(when=close > 0)\n";
        assert!(cold.candidates(edition.clone(), BacktestRequest { source: minute.into(), params: vec![], session: None }, "a").await.is_err());

        let strict = BacktestService::new(1, std::time::Duration::ZERO);
        let relaxed = BacktestService::default();
        let _ = relaxed.run(edition.clone(), BacktestRequest { source: always.into(), params: vec![], session: None }, "a").await.unwrap();
        let err = strict.candidates(edition.clone(), BacktestRequest { source: always.into(), params: vec![], session: None }, "a").await.unwrap_err().into_body();
        assert!(err.message.contains("실행 시간 한도"), "{}", err.message);

        let gated = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT));
        let _ = gated.run(edition.clone(), BacktestRequest { source: always.into(), params: vec![], session: None }, "owner").await.unwrap();
        assert_eq!(gated.recent_count(), 1);
        let held = gated.permits.acquire().await.unwrap();
        let owner_lane = gated.lane("owner:candidates");
        let waiting = tokio::spawn({
            let (gated, edition) = (gated.clone(), edition.clone());
            async move { gated.candidates(edition, BacktestRequest { source: always.into(), params: vec![], session: None }, "owner").await }
        });
        while crate::compute_gate::locked(&owner_lane.current).is_none() {
            tokio::task::yield_now().await;
        }
        assert!(!waiting.is_finished(), "warm 후보 경로도 실행 자리를 기다려야 한다");
        drop(held);
        let after = waiting.await.unwrap().unwrap();
        assert_eq!(after.candidates.len(), MAX_CANDIDATES);

        let lane_gated = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT));
        let _ = lane_gated.run(edition.clone(), BacktestRequest { source: always.into(), params: vec![], session: None }, "same").await.unwrap();
        let held = lane_gated.permits.acquire().await.unwrap();
        let same_lane = lane_gated.lane("same:candidates");
        let older = tokio::spawn({
            let (lane_gated, edition) = (lane_gated.clone(), edition.clone());
            async move { lane_gated.candidates(edition, BacktestRequest { source: always.into(), params: vec![], session: None }, "same").await }
        });
        let older_flag = loop {
            if let Some(flag) = crate::compute_gate::locked(&same_lane.current).clone() {
                break flag;
            }
            tokio::task::yield_now().await;
        };
        let newer = tokio::spawn({
            let (lane_gated, edition) = (lane_gated.clone(), edition.clone());
            async move { lane_gated.candidates(edition, BacktestRequest { source: "buy(when=close > 0)\n".into(), params: vec![], session: None }, "same").await }
        });
        while !older_flag.load(std::sync::atomic::Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
        drop(held);
        let cancelled = older.await.unwrap().unwrap_err().into_body();
        assert_eq!(cancelled.code, crate::api::ApiErrorCode::Conflict, "{}", cancelled.message);
        assert_eq!(newer.await.unwrap().unwrap().candidates.len(), MAX_CANDIDATES);

        let strategy = Strategy::new(script::compile(always).unwrap()).unwrap();
        let dummy = CachedRun { simulation: backtest::Simulation { dates: vec![], equity: vec![], cash: vec![], holdings: vec![], trades: vec![] }, signals: vec![] };
        assert_eq!(compute(&edition, &strategy, Some(&dummy), &|| Some(Stop::TimeLimit)), Err(Stop::TimeLimit));
    }
}
