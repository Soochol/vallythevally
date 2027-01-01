use std::num::NonZeroU64;
use std::sync::{Barrier, Mutex};

use axum::http::{Request, StatusCode};
use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use http_body_util::BodyExt;
use tower::ServiceExt;

use super::*;
use crate::api::{
    ExcludeKind, KstDate as WireDate, Market as Board, SimilarDirectionFilter, SimilarPeriodFilter,
    SimilarScopeFilter, SimilarSlopeFilter, SimilarVolumeFilter, SimilarWindowFilters,
};
use crate::backtest_run::tests::{market, open_days};
use crate::compute_gate::locked;
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::screener::store::{DayBar, Store, Write};

fn load_edition(store: &Store) -> Arc<Edition> {
    Arc::new(Edition::load(store).unwrap())
}

fn bars_request(code: &str, start: KstDate, end: KstDate) -> PatternSimilarRequest {
    PatternSimilarRequest {
        reference: PatternReferenceInput::Bars {
            code: code.to_string(),
            start: WireDate(start),
            end: WireDate(end),
            bar_count: None,
        },
        filters: Some(SimilarWindowFilters::default()),
        until_date: None,
        min_score: Some(0.0),
        max_results: None,
        session: None,
    }
}

fn filters_mut(req: &mut PatternSimilarRequest) -> &mut SimilarWindowFilters {
    req.filters.get_or_insert_with(SimilarWindowFilters::default)
}

fn walk_mixed_markets(stocks: usize, days: &[KstDate]) -> (tempfile::TempDir, Store) {
    let (dir, store) = market(stocks, days);
    let listing: Vec<ScreenerListing> = (0..stocks)
        .map(|i| {
            let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
            let board = if i % 2 == 0 { Board::Kospi } else { Board::Kosdaq };
            ScreenerListing {
                code,
                name: format!("가상{}", code.as_str()),
                listed_on: Some(days[0]),
                excludable_as: vec![],
                market: board,
                listed_shares: NonZeroU64::new(1_000_000),
            }
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    (dir, store)
}

fn synthetic_bars(seed: u64, days: &[KstDate]) -> Vec<DayBar> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut next = move |below: u64| {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) % below
    };
    let mut close = 500_000 + next(500_000);
    days.iter()
        .map(|&day| {
            let open = close;
            close = (close * (9_700 + next(601)) / 10_000).max(10_000);
            let high = open.max(close) * (10_000 + next(120)) / 10_000;
            let low = open.min(close) * (10_000 - next(120)) / 10_000;
            let centi = |v: u64| Price::from_centi(v).unwrap();
            let volume = 2_000 + next(500_000);
            DayBar {
                day,
                ohlcv: Ohlcv::try_new(centi(open), centi(high), centi(low), centi(close), Volume(volume)).unwrap(),
                traded: MillionWon(volume * close / 100_000_000 + 1),
            }
        })
        .collect()
}

fn extend_store(store: &Store, days: &[KstDate]) -> Arc<Edition> {
    let more = open_days(days.last().unwrap().add_days(1), 5);
    let code = StockCode::parse("300000").unwrap();
    store.write(&[Write::Extend { code, bars: synthetic_bars(77, &more), reached_origin: true }]).unwrap();
    store.extend_calendar(&more).unwrap();
    store.set_last_day(*more.last().unwrap()).unwrap();
    load_edition(store)
}

#[tokio::test]
async fn bars_reference_returns_enriched_matches_and_context_bars() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(10, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();

    let mut req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req).align = false;
    filters_mut(&mut req).dir = SimilarDirectionFilter::Any;
    req.min_score = Some(10.0);
    req.max_results = Some(10);

    let resp = service.search(edition.clone(), req, "op").await.unwrap();
    assert!(!resp.cached);
    assert_eq!(resp.generation, edition.generation());
    assert_eq!(resp.last_day, Some(WireDate(days[139])));
    assert_eq!(resp.reference.code.as_deref(), Some("300000"));
    assert_eq!(resp.reference.name.as_deref(), Some("가상300000"));
    assert_eq!(resp.reference.bar_count, 5);
    assert_eq!(resp.reference.features.len(), 5);
    assert_eq!(resp.reference.core_start_index, CONTEXT_BARS as u32);
    assert_eq!(resp.reference.bars.len(), 5 + CONTEXT_BARS);
    assert_eq!(resp.reference.bars[CONTEXT_BARS].date, WireDate(days[100]));
    assert_eq!(resp.reference.bars.last().unwrap().date, WireDate(days[104]));
    assert!(resp.reference.bars.last().unwrap().ma5.is_some());
    assert!(resp.reference.bars.last().unwrap().ma20.is_some());
    assert!(resp.reference.bars.last().unwrap().ma60.is_some());
    assert!(resp.reference.bars.last().unwrap().atr20.is_some());
    assert!(resp.reference.bars.last().unwrap().vma20.is_some());

    assert!(!resp.matches.is_empty());
    assert!(resp.matches.len() <= 10);
    assert!(resp.scanned.total > 0);
    for m in resp.matches.iter() {
        assert_eq!(m.core_start_index, CONTEXT_BARS as u32);
        assert_eq!(m.bars.len(), 5 + CONTEXT_BARS);
        assert_eq!(m.bars[m.core_start_index as usize].date, m.start);
        assert_eq!(m.bars.last().unwrap().date, m.end);
        assert!(m.bars.last().unwrap().ma20.is_some());
    }
}

#[tokio::test]
async fn features_reference_supports_existing_self_exclusion_and_missing_stock() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(8, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();

    let mut seed_req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut seed_req).align = false;
    filters_mut(&mut seed_req).dir = SimilarDirectionFilter::Any;
    seed_req.min_score = Some(0.0);
    let seed = service.search(edition.clone(), seed_req, "op").await.unwrap();

    let excluded_req = PatternSimilarRequest {
        reference: PatternReferenceInput::Features {
            code: Some("300000".into()),
            name: Some("저장종목".into()),
            start: Some(WireDate(days[100])),
            end: Some(WireDate(days[104])),
            market: None,
            exclude_self: Some(true),
            bars: seed.reference.features.clone(),
            frame: seed.reference.frame,
        },
        filters: Some(SimilarWindowFilters {
            align: false,
            dir: SimilarDirectionFilter::Any,
            scope: SimilarScopeFilter::SelfOnly,
            ..SimilarWindowFilters::default()
        }),
        until_date: None,
        min_score: Some(0.0),
        max_results: Some(20),
        session: None,
    };
    let excluded = service.search(edition.clone(), excluded_req, "op").await.unwrap();
    assert_eq!(excluded.reference.bars.len(), 5 + CONTEXT_BARS);
    assert!(excluded.matches.iter().all(|m| !(m.code == "300000" && m.end == WireDate(days[104]))));

    let included_req = PatternSimilarRequest {
        reference: PatternReferenceInput::Features {
            code: Some("300000".into()),
            name: None,
            start: Some(WireDate(days[100])),
            end: Some(WireDate(days[104])),
            market: None,
            exclude_self: Some(false),
            bars: seed.reference.features.clone(),
            frame: seed.reference.frame,
        },
        filters: Some(SimilarWindowFilters {
            align: false,
            dir: SimilarDirectionFilter::Any,
            scope: SimilarScopeFilter::SelfOnly,
            same_dates: true,
            ..SimilarWindowFilters::default()
        }),
        until_date: None,
        min_score: Some(99.0),
        max_results: Some(5),
        session: None,
    };
    let included = service.search(edition.clone(), included_req, "op").await.unwrap();
    assert!(included.matches.iter().any(|m| m.code == "300000" && m.end == WireDate(days[104]) && m.score >= 99.9));

    let missing_stock_req = PatternSimilarRequest {
        reference: PatternReferenceInput::Features {
            code: Some("999999".into()),
            name: Some("상장폐지종목".into()),
            start: Some(WireDate(days[100])),
            end: Some(WireDate(days[104])),
            market: Some(Board::Kospi),
            exclude_self: Some(true),
            bars: seed.reference.features.clone(),
            frame: seed.reference.frame,
        },
        filters: Some(SimilarWindowFilters {
            align: false,
            dir: SimilarDirectionFilter::Any,
            scope: SimilarScopeFilter::Market,
            ..SimilarWindowFilters::default()
        }),
        until_date: None,
        min_score: Some(0.0),
        max_results: Some(10),
        session: None,
    };
    let missing = service.search(edition.clone(), missing_stock_req, "op").await.unwrap();
    assert_eq!(missing.reference.code.as_deref(), Some("999999"));
    assert_eq!(missing.reference.name.as_deref(), Some("상장폐지종목"));
    assert!(missing.reference.bars.is_empty());
    assert_eq!(missing.reference.core_start_index, 0);
    assert!(!missing.matches.is_empty());

    let no_code_req = PatternSimilarRequest {
        reference: PatternReferenceInput::Features {
            code: None,
            name: None,
            start: None,
            end: None,
            market: None,
            exclude_self: None,
            bars: seed.reference.features.clone(),
            frame: seed.reference.frame,
        },
        filters: Some(SimilarWindowFilters {
            align: false,
            dir: SimilarDirectionFilter::Any,
            ..SimilarWindowFilters::default()
        }),
        until_date: None,
        min_score: Some(0.0),
        max_results: Some(10),
        session: None,
    };
    let no_code = service.search(edition, no_code_req, "op").await.unwrap();
    assert!(no_code.reference.code.is_none());
    assert!(no_code.reference.bars.is_empty());
    assert!(!no_code.matches.is_empty());
}

#[tokio::test]
async fn excluded_kinds_are_left_out_of_every_scope_but_the_stock_itself() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 150);
    let (_dir, store) = market(8, &days);
    let listing: Vec<ScreenerListing> = (0..8)
        .map(|i| {
            let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
            let excludable_as = match i {
                0 | 2 => vec![ExcludeKind::Etf],
                1 | 3 => vec![ExcludeKind::Preferred, ExcludeKind::Managed],
                _ => vec![],
            };
            let board = if i < 6 { Board::Kospi } else { Board::Kosdaq };
            ScreenerListing { code, name: format!("가상{i}"), listed_on: Some(days[0]), excludable_as, market: board, listed_shares: NonZeroU64::new(1_000_000) }
        })
        .collect();
    store.replace_listing(&listing).unwrap();
    let edition = load_edition(&store);
    let service = PatternService::default();
    let request = |scope: SimilarScopeFilter, exclude: Vec<ExcludeKind>| {
        let mut request = bars_request("300000", days[100], days[104]);
        request.max_results = Some(MAX_RESULTS_LIMIT);
        *filters_mut(&mut request) = SimilarWindowFilters { align: false, dir: SimilarDirectionFilter::Any, scope, exclude: Some(exclude), ..SimilarWindowFilters::default() };
        request
    };
    let scanned = async |scope, exclude| service.search(edition.clone(), request(scope, exclude), "op").await.unwrap();

    let everything = scanned(SimilarScopeFilter::All, vec![]).await;
    let no_etf = scanned(SimilarScopeFilter::All, vec![ExcludeKind::Etf]).await;
    let neither = scanned(SimilarScopeFilter::All, vec![ExcludeKind::Etf, ExcludeKind::Preferred]).await;
    assert!(everything.scanned.total > no_etf.scanned.total && no_etf.scanned.total > neither.scanned.total);
    assert!(!no_etf.matches.is_empty() && no_etf.matches.iter().all(|m| !["300000", "300002"].contains(&m.code.as_str())));
    assert!(!neither.matches.is_empty() && neither.matches.iter().all(|m| m.code.as_str() >= "300004"));

    let same_market = scanned(SimilarScopeFilter::Market, vec![ExcludeKind::Etf, ExcludeKind::Preferred]).await;
    assert!(!same_market.matches.is_empty() && same_market.matches.iter().all(|m| ["300004", "300005"].contains(&m.code.as_str())));

    let unset = async |code: &str| {
        let mut request = bars_request(code, days[100], days[104]);
        request.max_results = Some(MAX_RESULTS_LIMIT);
        filters_mut(&mut request).align = false;
        filters_mut(&mut request).dir = SimilarDirectionFilter::Any;
        service.search(edition.clone(), request, "op").await.unwrap()
    };
    let from_stock = unset("300004").await;
    assert_eq!(from_stock.exclude, [ExcludeKind::Etf, ExcludeKind::Etn]);
    assert!(!from_stock.matches.is_empty() && from_stock.matches.iter().all(|m| !["300000", "300002"].contains(&m.code.as_str())));
    let from_etf = unset("300000").await;
    assert!(from_etf.exclude.is_empty());
    assert_eq!(from_etf.scanned.total, everything.scanned.total);

    let itself = scanned(SimilarScopeFilter::SelfOnly, vec![ExcludeKind::Etf]).await;
    assert!(!itself.matches.is_empty() && itself.matches.iter().all(|m| m.code == "300000"));

    let refused = service.search(edition.clone(), request(SimilarScopeFilter::All, vec![ExcludeKind::Managed]), "op").await;
    assert!(refused.is_err());
}

#[tokio::test]
async fn cases_sharing_dates_with_the_reference_appear_only_when_asked() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 150);
    let (_dir, store) = walk_mixed_markets(10, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();
    let shares = |m: &PatternMatchItem| m.end.0 >= days[100] && m.start.0 <= days[104];
    let found = async |same_dates| {
        let mut request = bars_request("300000", days[100], days[104]);
        request.until_date = Some(WireDate(days[106]));
        request.max_results = Some(MAX_RESULTS_LIMIT);
        let filters = filters_mut(&mut request);
        filters.align = false;
        filters.dir = SimilarDirectionFilter::Any;
        filters.same_dates = same_dates;
        service.search(edition.clone(), request, "op").await.unwrap()
    };

    let past = found(false).await;
    assert!(!past.matches.is_empty() && !past.matches.iter().any(shares));
    assert!(found(true).await.matches.iter().any(shares));
}

#[tokio::test]
async fn a_reference_past_the_last_day_moves_back_to_the_latest_bars() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 150);
    let later = open_days(days[149].add_days(1), 2);
    let (_dir, store) = market(10, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();
    let mut request = bars_request("300000", days[147], later[1]);
    assert!(service.search(edition.clone(), request.clone(), "op").await.is_err());

    let PatternReferenceInput::Bars { bar_count, .. } = &mut request.reference else { unreachable!() };
    *bar_count = Some(5);
    let moved = service.search(edition.clone(), request, "op").await.unwrap();
    assert_eq!(moved.reference.bar_count, 5);
    assert_eq!(moved.reference.start, Some(WireDate(days[145])));
    assert_eq!(moved.reference.end, Some(WireDate(days[149])));
}

#[tokio::test]
async fn until_date_and_period_and_scope_filters_bound_results() {
    let days = open_days(KstDate::new(2023, 1, 2).unwrap(), 320);
    let (_dir, store) = walk_mixed_markets(10, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();

    let mut early = bars_request("300000", days[280], days[284]);
    early.until_date = Some(WireDate(KstDate::new(2020, 1, 1).unwrap()));
    filters_mut(&mut early).align = false;
    filters_mut(&mut early).dir = SimilarDirectionFilter::Any;
    let early_resp = service.search(edition.clone(), early, "op").await.unwrap();
    assert_eq!(early_resp.scanned.total, 0);
    assert!(early_resp.matches.is_empty());

    let cutoff = days[200];
    let mut bounded = bars_request("300000", days[280], days[284]);
    bounded.until_date = Some(WireDate(cutoff));
    filters_mut(&mut bounded).align = false;
    filters_mut(&mut bounded).dir = SimilarDirectionFilter::Any;
    let bounded_resp = service.search(edition.clone(), bounded, "op").await.unwrap();
    assert!(!bounded_resp.matches.is_empty());
    assert!(bounded_resp.matches.iter().all(|m| m.end <= WireDate(cutoff)));

    let mut one_year = bars_request("300000", days[280], days[284]);
    filters_mut(&mut one_year).align = false;
    filters_mut(&mut one_year).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut one_year).period = SimilarPeriodFilter::OneYear;
    let one_year_resp = service.search(edition.clone(), one_year, "op").await.unwrap();
    let min_one_year = WireDate(days[319 - ONE_YEAR_BARS]);
    assert!(one_year_resp.matches.iter().all(|m| m.end >= min_one_year));

    let mut five_years = bars_request("300000", days[280], days[284]);
    filters_mut(&mut five_years).align = false;
    filters_mut(&mut five_years).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut five_years).period = SimilarPeriodFilter::FiveYears;
    let five_years_resp = service.search(edition.clone(), five_years, "op").await.unwrap();
    assert!(five_years_resp.scanned.total > one_year_resp.scanned.total);

    let mut two_years = bars_request("300000", days[280], days[284]);
    filters_mut(&mut two_years).align = false;
    filters_mut(&mut two_years).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut two_years).period = SimilarPeriodFilter::TwoYears;
    let two_years_resp = service.search(edition.clone(), two_years, "op").await.unwrap();
    assert!(two_years_resp.scanned.total >= one_year_resp.scanned.total);

    let mut three_years = bars_request("300000", days[280], days[284]);
    filters_mut(&mut three_years).align = false;
    filters_mut(&mut three_years).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut three_years).period = SimilarPeriodFilter::ThreeYears;
    let three_years_resp = service.search(edition.clone(), three_years, "op").await.unwrap();
    assert_eq!(three_years_resp.scanned.total, five_years_resp.scanned.total);

    let mut market_scope = bars_request("300000", days[280], days[284]);
    filters_mut(&mut market_scope).align = false;
    filters_mut(&mut market_scope).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut market_scope).scope = SimilarScopeFilter::Market;
    let market_resp = service.search(edition.clone(), market_scope, "op").await.unwrap();
    assert!(!market_resp.matches.is_empty());
    for m in market_resp.matches.iter() {
        let pos = edition.stock_position(&StockCode::parse(&m.code).unwrap()).unwrap();
        assert_eq!(edition.stock_info(pos).unwrap().2, Board::Kospi);
    }

    let mut self_scope = bars_request("300000", days[280], days[284]);
    filters_mut(&mut self_scope).align = false;
    filters_mut(&mut self_scope).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut self_scope).scope = SimilarScopeFilter::SelfOnly;
    let self_resp = service.search(edition.clone(), self_scope, "op").await.unwrap();
    assert!(self_resp.matches.iter().all(|m| m.code == "300000"));

    let missing_self_err = service
        .search(
            edition,
            PatternSimilarRequest {
                reference: PatternReferenceInput::Features {
                    code: Some("999999".into()),
                    name: None,
                    start: None,
                    end: None,
                    market: None,
                    exclude_self: Some(true),
                    bars: five_years_resp.reference.features.clone(),
                    frame: five_years_resp.reference.frame,
                },
                filters: Some(SimilarWindowFilters {
                    scope: SimilarScopeFilter::SelfOnly,
                    ..SimilarWindowFilters::default()
                }),
                until_date: None,
                min_score: None,
                max_results: None,
                session: None,
            },
            "op",
        )
        .await
        .unwrap_err()
        .into_body();
    assert_eq!(missing_self_err.code, api::ApiErrorCode::BadRequest);
}

#[tokio::test]
async fn dtw_volume_direction_and_ma_position_filters_affect_components() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 160);
    let (_dir, store) = market(10, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();

    let mut base = bars_request("300000", days[100], days[104]);
    filters_mut(&mut base).align = false;
    filters_mut(&mut base).dir = SimilarDirectionFilter::Any;
    filters_mut(&mut base).pos = true;
    filters_mut(&mut base).vol = SimilarVolumeFilter::Similar;
    filters_mut(&mut base).dtw = true;
    base.min_score = Some(0.0);
    let resp = service.search(edition.clone(), base, "op").await.unwrap();
    assert!(!resp.matches.is_empty());
    assert!(resp.matches.iter().all(|m| m.components.ma_position.is_some() && m.components.volume.is_some()));

    let mut strict_dir = bars_request("300000", days[100], days[104]);
    filters_mut(&mut strict_dir).align = false;
    filters_mut(&mut strict_dir).dir = SimilarDirectionFilter::All;
    strict_dir.min_score = Some(0.0);
    let strict_resp = service.search(edition, strict_dir, "op").await.unwrap();
    assert!(strict_resp.matches.iter().all(|m| m.dir_mismatches == 0));
}

#[tokio::test]
async fn cache_ignores_session_and_invalidates_on_new_generation() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let service = PatternService::default();
    let before = load_edition(&store);

    let mut req_a = bars_request("300000", days[100], days[104]);
    req_a.session = Some("tab-a".into());
    filters_mut(&mut req_a).align = false;
    filters_mut(&mut req_a).dir = SimilarDirectionFilter::Any;
    let first = service.search(before.clone(), req_a.clone(), "session:tab-a").await.unwrap();
    assert!(!first.cached);
    assert_eq!(service.cached_count(), 1);

    let mut req_b = req_a.clone();
    req_b.session = Some("tab-b".into());
    let second = service.search(before.clone(), req_b, "session:tab-b").await.unwrap();
    assert!(second.cached);
    assert!(Arc::ptr_eq(&first.matches, &second.matches));
    assert!(Arc::ptr_eq(&first.reference, &second.reference));

    let after = extend_store(&store, &days);
    assert!(after.generation() > before.generation());

    let third = service.search(after.clone(), req_a, "session:tab-a").await.unwrap();
    assert!(!third.cached);
    assert_eq!(third.generation, after.generation());
    assert_eq!(third.last_day, after.last_day().map(WireDate));
}

#[tokio::test]
async fn each_edition_owns_its_single_pattern_index_and_queued_request_switches_to_latest() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let older = load_edition(&store);
    let newer = extend_store(&store, &days);
    assert!(newer.generation() > older.generation());

    let service = Arc::new(PatternService::new(1, TIME_LIMIT));
    let mut req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req).align = false;
    filters_mut(&mut req).dir = SimilarDirectionFilter::Any;

    let current = Arc::new(Mutex::new(older.clone()));
    let held = service.permits.acquire().await.unwrap();
    let queued = tokio::spawn({
        let service = service.clone();
        let current = current.clone();
        let mut q_req = req.clone();
        q_req.max_results = Some(10);
        async move {
            let gen_ref = current.clone();
            service
                .search_with(
                    q_req,
                    "queued",
                    move || locked(&gen_ref).generation(),
                    move || {
                        let ed = locked(&current).clone();
                        async move { Ok(ed) }
                    },
                )
                .await
        }
    });

    while older.pattern_index_cell().get().is_none() {
        tokio::task::yield_now().await;
    }
    let permits_seen_during_newer_build = Arc::new(std::sync::atomic::AtomicUsize::new(usize::MAX));
    service.set_build_hook(Some(Arc::new({
        let service = service.clone();
        let seen = permits_seen_during_newer_build.clone();
        move || {
            seen.store(service.permits.available_permits(), Ordering::SeqCst);
        }
    })));
    *locked(&current) = newer.clone();
    drop(held);

    let queued_resp = queued.await.unwrap().unwrap();
    assert_eq!(queued_resp.generation, newer.generation());
    assert_eq!(permits_seen_during_newer_build.load(Ordering::SeqCst), 1);
    let newer_index = newer.pattern_index_cell().get().unwrap();
    let older_index = older.pattern_index_cell().get().unwrap();
    assert_eq!(service.index_build_count(), 2);

    let stale_resp = service.search(older.clone(), req, "stale").await.unwrap();
    assert_eq!(stale_resp.generation, older.generation());
    assert!(Arc::ptr_eq(&older.pattern_index_cell().get().unwrap(), &older_index));
    assert!(Arc::ptr_eq(&newer.pattern_index_cell().get().unwrap(), &newer_index));
    assert_eq!(service.index_build_count(), 2);
}

#[tokio::test]
async fn cancelled_during_edition_reload_returns_conflict_even_when_cached() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let edition = load_edition(&store);
    let service = Arc::new(PatternService::default());

    let mut req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req).align = false;
    filters_mut(&mut req).dir = SimilarDirectionFilter::Any;

    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let older = tokio::spawn({
        let service = service.clone();
        let edition = edition.clone();
        let req = req.clone();
        let entered = entered.clone();
        let release = release.clone();
        let calls = calls.clone();
        async move {
            let generation = edition.generation();
            service
                .search_with(
                    req,
                    "same",
                    move || generation,
                    move || {
                        let n = calls.fetch_add(1, Ordering::SeqCst);
                        let edition = edition.clone();
                        let entered = entered.clone();
                        let release = release.clone();
                        async move {
                            if n == 1 {
                                entered.notify_one();
                                release.notified().await;
                            }
                            Ok(edition)
                        }
                    },
                )
                .await
        }
    });

    entered.notified().await;
    let warmed = service.search(edition.clone(), req.clone(), "other").await.unwrap();
    assert!(!warmed.cached);
    let hit = service.search(edition, req, "same").await.unwrap();
    assert!(hit.cached);
    release.notify_one();

    let older_err = older.await.unwrap().unwrap_err().into_body();
    assert_eq!(older_err.code, api::ApiErrorCode::Conflict);
}

#[tokio::test]
async fn two_queued_requests_never_ping_pong_and_switch_to_newer_edition() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let older = load_edition(&store);
    let newer = extend_store(&store, &days);
    assert!(newer.generation() > older.generation());

    let service = Arc::new(PatternService::new(1, TIME_LIMIT));
    let mut req1 = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req1).align = false;
    filters_mut(&mut req1).dir = SimilarDirectionFilter::Any;
    req1.max_results = Some(10);
    let mut req2 = req1.clone();
    req2.max_results = Some(11);

    let current = Arc::new(Mutex::new(older.clone()));
    let q1_loads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let q2_loads = Arc::new(std::sync::atomic::AtomicUsize::new(0));

    let held = service.permits.acquire().await.unwrap();
    let q1 = tokio::spawn({
        let service = service.clone();
        let current = current.clone();
        let loads = q1_loads.clone();
        async move {
            let gen_ref = current.clone();
            service
                .search_with(
                    req1,
                    "q1",
                    move || locked(&gen_ref).generation(),
                    move || {
                        loads.fetch_add(1, Ordering::SeqCst);
                        let ed = locked(&current).clone();
                        async move { Ok(ed) }
                    },
                )
                .await
        }
    });
    let q2 = tokio::spawn({
        let service = service.clone();
        let current = current.clone();
        let loads = q2_loads.clone();
        async move {
            let gen_ref = current.clone();
            service
                .search_with(
                    req2,
                    "q2",
                    move || locked(&gen_ref).generation(),
                    move || {
                        loads.fetch_add(1, Ordering::SeqCst);
                        let ed = locked(&current).clone();
                        async move { Ok(ed) }
                    },
                )
                .await
        }
    });

    while older.pattern_index_cell().get().is_none() || q1_loads.load(Ordering::SeqCst) < 2 || q2_loads.load(Ordering::SeqCst) < 2 {
        tokio::task::yield_now().await;
    }
    drop(held);

    let r1 = q1.await.unwrap().unwrap();
    assert_eq!(r1.generation, older.generation());
    assert_eq!(q1_loads.load(Ordering::SeqCst), 2);
    assert_eq!(q2_loads.load(Ordering::SeqCst), 2);

    let r2 = q2.await.unwrap().unwrap();
    assert_eq!(r2.generation, older.generation());
    assert_eq!(q2_loads.load(Ordering::SeqCst), 2);

    let mut req3 = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req3).align = false;
    filters_mut(&mut req3).dir = SimilarDirectionFilter::Any;
    req3.max_results = Some(12);
    let mut req4 = req3.clone();
    req4.max_results = Some(13);

    let held2 = service.permits.acquire().await.unwrap();
    let q3 = tokio::spawn({
        let service = service.clone();
        let current = current.clone();
        async move {
            let gen_ref = current.clone();
            service
                .search_with(
                    req3,
                    "q3",
                    move || locked(&gen_ref).generation(),
                    move || {
                        let ed = locked(&current).clone();
                        async move { Ok(ed) }
                    },
                )
                .await
        }
    });
    let q4 = tokio::spawn({
        let service = service.clone();
        let current = current.clone();
        async move {
            let gen_ref = current.clone();
            service
                .search_with(
                    req4,
                    "q4",
                    move || locked(&gen_ref).generation(),
                    move || {
                        let ed = locked(&current).clone();
                        async move { Ok(ed) }
                    },
                )
                .await
        }
    });
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    *locked(&current) = newer.clone();
    drop(held2);

    let r3 = q3.await.unwrap().unwrap();
    let r4 = q4.await.unwrap().unwrap();
    assert_eq!(r3.generation, newer.generation());
    assert_eq!(r4.generation, newer.generation());
}

#[tokio::test]
async fn dropped_cold_caller_keeps_single_detached_index_build_for_followers() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let edition = load_edition(&store);
    let service = Arc::new(PatternService::default());

    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    service.set_build_hook(Some(Arc::new({
        let entered = entered.clone();
        let release = release.clone();
        move || {
            entered.wait();
            release.wait();
        }
    })));

    let mut req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req).align = false;
    filters_mut(&mut req).dir = SimilarDirectionFilter::Any;

    let first = tokio::spawn({
        let (service, edition, req) = (service.clone(), edition.clone(), req.clone());
        async move { service.search(edition, req, "first").await }
    });
    tokio::task::spawn_blocking({
        let entered = entered.clone();
        move || {
            entered.wait();
        }
    })
    .await
    .unwrap();

    first.abort();
    let _ = first.await;

    let second = tokio::spawn({
        let (service, edition, req) = (service.clone(), edition.clone(), req.clone());
        async move { service.search(edition, req, "second").await }
    });
    tokio::task::yield_now().await;

    tokio::task::spawn_blocking(move || {
        release.wait();
    })
    .await
    .unwrap();

    let resp = second.await.unwrap().unwrap();
    assert_eq!(resp.generation, edition.generation());
    assert_eq!(service.index_build_count(), 1);
    assert!(edition.pattern_index_cell().get().is_some());
}

#[tokio::test]
async fn newer_same_owner_cancels_older_and_timeout_is_not_cached() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(6, &days);
    let edition = load_edition(&store);

    let strict = PatternService::new(1, Duration::ZERO);
    let mut req = bars_request("300000", days[100], days[104]);
    filters_mut(&mut req).align = false;
    filters_mut(&mut req).dir = SimilarDirectionFilter::Any;
    let err = strict.search(edition.clone(), req.clone(), "op").await.unwrap_err().into_body();
    assert_eq!(err.code, api::ApiErrorCode::BadRequest);
    assert!(err.message.contains("검색 시간 한도"));
    assert_eq!(strict.cached_count(), 0);

    let service = Arc::new(PatternService::new(1, TIME_LIMIT));
    let held = service.permits.acquire().await.unwrap();
    let older = tokio::spawn({
        let (service, edition, req) = (service.clone(), edition.clone(), req.clone());
        async move { service.search(edition, req, "same").await }
    });
    let lane = service.lanes.lane("same");
    let older_flag = loop {
        if let Some(flag) = locked(&lane.current).clone() {
            break flag;
        }
        tokio::task::yield_now().await;
    };
    let mut newer_req = req.clone();
    newer_req.max_results = Some(15);
    let newer = tokio::spawn({
        let (service, edition) = (service.clone(), edition.clone());
        async move { service.search(edition, newer_req, "same").await }
    });
    while !older_flag.load(Ordering::SeqCst) {
        tokio::task::yield_now().await;
    }
    drop(held);

    let older_err = older.await.unwrap().unwrap_err().into_body();
    assert_eq!(older_err.code, api::ApiErrorCode::Conflict);
    let newer_resp = newer.await.unwrap().unwrap();
    assert!(!newer_resp.cached);
    assert_eq!(service.cached_count(), 1);
    let retry_old = service.search(edition.clone(), req.clone(), "other").await.unwrap();
    assert!(!retry_old.cached);

    let held_again = service.permits.acquire().await.unwrap();
    let mut slow_req = req.clone();
    slow_req.max_results = Some(12);
    let slow = tokio::spawn({
        let (service, edition) = (service.clone(), edition.clone());
        async move { service.search(edition, slow_req, "same").await }
    });
    let slow_flag = loop {
        if let Some(flag) = locked(&lane.current).clone() {
            break flag;
        }
        tokio::task::yield_now().await;
    };
    let cached_hit = service.search(edition, req, "same").await.unwrap();
    assert!(cached_hit.cached);
    assert!(slow_flag.load(Ordering::SeqCst));
    drop(held_again);
    let slow_err = slow.await.unwrap().unwrap_err().into_body();
    assert_eq!(slow_err.code, api::ApiErrorCode::Conflict);
}

#[test]
fn fingerprint_normalizes_negative_zero_and_distinguishes_filters() {
    let d1 = KstDate::new(2024, 3, 4).unwrap();
    let d2 = KstDate::new(2024, 3, 8).unwrap();
    let mut a = bars_request("005930", d1, d2);
    a.min_score = Some(0.0);
    let mut b = bars_request("005930", d1, d2);
    b.min_score = Some(-0.0);
    assert_eq!(fingerprint(&parse_request(a.clone()).unwrap()), fingerprint(&parse_request(b).unwrap()));

    let mut c = a.clone();
    filters_mut(&mut c).slope = SimilarSlopeFilter::Same;
    assert_ne!(fingerprint(&parse_request(a.clone()).unwrap()), fingerprint(&parse_request(c).unwrap()));

    let mut d = a;
    filters_mut(&mut d).vol = SimilarVolumeFilter::Spike;
    assert_ne!(fingerprint(&parse_request(bars_request("005930", d1, d2)).unwrap()), fingerprint(&parse_request(d).unwrap()));
}

#[tokio::test]
async fn validation_and_not_found_errors_return_expected_codes() {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_dir, store) = market(4, &days);
    let edition = load_edition(&store);
    let service = PatternService::default();

    let unknown_stock = service
        .search(edition.clone(), bars_request("999999", days[100], days[104]), "op")
        .await
        .unwrap_err()
        .into_body();
    assert_eq!(unknown_stock.code, api::ApiErrorCode::NotFound);

    let missing_bar_day = service
        .search(edition.clone(), bars_request("300000", KstDate::new(2024, 1, 6).unwrap(), days[104]), "op")
        .await
        .unwrap_err()
        .into_body();
    assert_eq!(missing_bar_day.code, api::ApiErrorCode::NotFound);

    let too_short = service
        .search(edition.clone(), bars_request("300000", days[100], days[101]), "op")
        .await
        .unwrap_err()
        .into_body();
    assert_eq!(too_short.code, api::ApiErrorCode::BadRequest);

    let insufficient_history = service
        .search(edition.clone(), bars_request("300000", days[0], days[4]), "op")
        .await
        .unwrap_err()
        .into_body();
    assert_eq!(insufficient_history.code, api::ApiErrorCode::BadRequest);

    let mut bad_score = bars_request("300000", days[100], days[104]);
    bad_score.min_score = Some(120.0);
    assert_eq!(service.search(edition.clone(), bad_score, "op").await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);

    assert!(serde_json::from_value::<PatternSimilarRequest>(serde_json::json!({
        "ref": { "kind": "bars", "code": "300000", "start": days[100].to_string(), "end": days[104].to_string() },
        "untilDate": "2024-02-30"
    })).is_err());

    let mut bad_max = bars_request("300000", days[100], days[104]);
    bad_max.max_results = Some(51);
    assert_eq!(service.search(edition, bad_max, "op").await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);
}

#[tokio::test]
async fn http_route_enforces_public_login_empty_store_and_filter_schema() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::AppDb::test_at(&dir.path().join("vally.db")).await;
    let store = Store::open_with_threads(&dir.path().join("empty.duckdb"), 1).unwrap();
    let clock = crate::clock::Clock::system();
    let symbols = Arc::new(crate::symbols::SymbolDirectory::default());
    let transport: Arc<dyn crate::kiwoom::transport::Transport> = Arc::new(DummyTransport);
    let auth = crate::kiwoom::auth::KiwoomAuth::new(
        crate::config::Secret::new("k".into()),
        crate::config::Secret::new("s".into()),
        None,
    );
    let rest = crate::kiwoom::rest::KiwoomRest::new(transport, auth, clock.clone());
    let (stream, _desired) = crate::kiwoom::stream::KiwoomStream::detached();
    let (_events_tx, events_rx) = tokio::sync::mpsc::channel(8);
    let state = crate::app::application(crate::app::ApplicationInputs {
        rest,
        clock,
        symbols,
        db,
        screener_store: store,
        stream: (stream, events_rx),
        static_dir: dir.path().to_path_buf(),
        screener_update_on_connect: false,
    });

    let payload = serde_json::json!({
        "ref": { "kind": "bars", "code": "005930", "start": "2024-03-04", "end": "2024-03-08" }
    })
    .to_string();

    let operator_app = routes().with_state(state);
    let empty = operator_app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/patterns/similar")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty.status(), StatusCode::CONFLICT);
    let empty_json: serde_json::Value = serde_json::from_slice(&empty.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(empty_json["error"]["code"], "screener_not_ready");

    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
    let (_market_dir, populated) = market(4, &days);
    let db2 = crate::db::AppDb::test_at(&dir.path().join("vally2.db")).await;
    let clock2 = crate::clock::Clock::system();
    let transport2: Arc<dyn crate::kiwoom::transport::Transport> = Arc::new(DummyTransport);
    let auth2 = crate::kiwoom::auth::KiwoomAuth::new(
        crate::config::Secret::new("k".into()),
        crate::config::Secret::new("s".into()),
        None,
    );
    let rest2 = crate::kiwoom::rest::KiwoomRest::new(transport2, auth2, clock2.clone());
    let (stream2, _desired2) = crate::kiwoom::stream::KiwoomStream::detached();
    let (_events_tx2, events_rx2) = tokio::sync::mpsc::channel(8);
    let ready_state = crate::app::application(crate::app::ApplicationInputs {
        rest: rest2,
        clock: clock2,
        symbols: Arc::new(crate::symbols::SymbolDirectory::default()),
        db: db2,
        screener_store: populated,
        stream: (stream2, events_rx2),
        static_dir: dir.path().to_path_buf(),
        screener_update_on_connect: false,
    });
    let ready_app = routes().with_state(ready_state);

    let omitted_filters = serde_json::json!({
        "ref": {
            "kind": "bars",
            "code": "300000",
            "start": days[100].to_string(),
            "end": days[104].to_string()
        }
    })
    .to_string();
    let ok_omitted = ready_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/patterns/similar")
                .header("content-type", "application/json")
                .body(Body::from(omitted_filters))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_omitted.status(), StatusCode::OK);
    let omitted_json: serde_json::Value = serde_json::from_slice(&ok_omitted.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(omitted_json["cached"], false);

    let null_filters = serde_json::json!({
        "ref": {
            "kind": "bars",
            "code": "300000",
            "start": days[100].to_string(),
            "end": days[104].to_string()
        },
        "filters": null
    })
    .to_string();
    let ok_null = ready_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/patterns/similar")
                .header("content-type", "application/json")
                .body(Body::from(null_filters))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_null.status(), StatusCode::OK);
    let null_json: serde_json::Value = serde_json::from_slice(&ok_null.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(null_json["cached"], true);

    let incomplete_filters = serde_json::json!({
        "ref": {
            "kind": "bars",
            "code": "300000",
            "start": days[100].to_string(),
            "end": days[104].to_string()
        },
        "filters": {}
    })
    .to_string();
    let bad_filters = ready_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/patterns/similar")
                .header("content-type", "application/json")
                .body(Body::from(incomplete_filters))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_filters.status(), StatusCode::BAD_REQUEST);

    let huge = format!("{{\"pad\":\"{}\"}}", "x".repeat(BODY_LIMIT + 16));
    let too_large = ready_app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/patterns/similar")
                .header("content-type", "application/json")
                .body(Body::from(huge))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let too_large_json: serde_json::Value = serde_json::from_slice(&too_large.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(too_large_json["error"]["code"], "payload_too_large");
}

struct DummyTransport;

impl crate::kiwoom::transport::Transport for DummyTransport {
    fn send(
        &self,
        _req: crate::kiwoom::transport::HttpRequest,
    ) -> futures::future::BoxFuture<'static, Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError>> {
        Box::pin(async { Err(crate::kiwoom::transport::TransportError::refused()) })
    }
}

#[test]
fn stored_legacy_period_values_read_as_five_years_and_one_year() {
    let all: SimilarPeriodFilter = serde_json::from_str("\"all\"").unwrap();
    let six_months: SimilarPeriodFilter = serde_json::from_str("\"6m\"").unwrap();
    assert_eq!(all, SimilarPeriodFilter::FiveYears);
    assert_eq!(six_months, SimilarPeriodFilter::OneYear);
    assert_eq!(serde_json::to_string(&SimilarPeriodFilter::FiveYears).unwrap(), "\"5y\"");
}
