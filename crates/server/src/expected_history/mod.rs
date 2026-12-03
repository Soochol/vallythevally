use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue};

use crate::api::{
    self, ExpectedHistoryDay, ExpectedPoint, ExpectedSession, ExpectedSessionKind, ExpectedSessionOutcome, ExpectedViKind, ExpectedViMeta, SymbolCode, UnixSeconds,
};
use crate::collected::kind::{CollectedExpectedTrade, CollectedTradeTick, CollectedViEvent, ViKind};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};
use crate::market::expected_history::{BoardSession, CallAuctionKind, ExpectedSessionKey, MAX_CALL_AUCTION_POINTS, MAX_VI_POINTS};
use crate::market::hub::HubHandle;
use crate::market::vi::{ACTIVE_LIMIT_SECS, markets_for_venue};
use crate::market_source::stream::Exchange;
use crate::market_source::vi::{ViMarket, vi_triggers_at};

pub fn routes() -> Router<Arc<AppState>> {
    routes_for::<AppState>()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/expected-history", get(expected_history::<H>))
}

async fn expected_history<H: CollectedHost>(
    State(st): State<Arc<H>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<ExpectedHistoryDay>, H::Failure> {
    st.answer(async {
        let stock = StockCode::parse(&code).map_err(|_| ApiFailure::bad_request(format!("주식 종목코드가 아닙니다: {code}")))?;
        let now = st.clock().now();
        let venue = parse_venue(q.get("venue").map(String::as_str))?;
        let day = parse_day(q.get("day").map(String::as_str), now.kst_date())?;
        let date_str = format_yyyymmdd(day);
        let nxt_enabled = st
            .listing()
            .and_then(|dir| dir.get(Symbol::Stock(stock)).map(|info| info.nxt_enabled))
            .unwrap_or(false);

        let paths = st.collector_paths();
        let collected = st.services().collected;
        let expected_slice = collected
            .expected_day(paths.clone(), stock, day, &date_str, None, now)
            .await
            .map_err(|e| internal_error("예상체결 수집 이력을 읽지 못했습니다", e))?;
        let vi_slice = collected
            .vi_day(paths.clone(), stock, day, &date_str, None, now)
            .await
            .map_err(|e| internal_error("VI 수집 이력을 읽지 못했습니다", e))?;
        let ticks_slice = collected
            .ticks_day(paths, stock, day, &date_str, None, now)
            .await
            .map_err(|e| internal_error("체결 수집 이력을 읽지 못했습니다", e))?;

        let live_sessions = match st.live_expected_history() {
            Some(hub) if day == now.kst_date() => live_sessions_from(hub, stock, venue, day).await,
            _ => Vec::new(),
        };

        let merged = merge_day(MergeDayInput {
            code: stock,
            venue,
            day,
            nxt_enabled,
            now,
            collected_expected: &expected_slice.snapshots,
            collected_vi: &vi_slice.snapshots,
            collected_ticks: &ticks_slice.snapshots,
            live_sessions: &live_sessions,
        });
        Ok(Json(merged))
    })
    .await
}

async fn live_sessions_from(hub: &HubHandle, stock: StockCode, venue: Venue, day: KstDate) -> Vec<BoardSession> {
    hub.expected_history(stock, venue, day).await
}

fn parse_venue(raw: Option<&str>) -> Result<Venue, ApiFailure> {
    match raw {
        None | Some("") | Some("combined") => Ok(Venue::Combined),
        Some("krx") => Ok(Venue::Krx),
        Some("nxt") => Ok(Venue::Nxt),
        Some(other) => Err(ApiFailure::bad_request(format!("venue는 krx, nxt, combined 가운데 하나입니다: {other}"))),
    }
}

fn parse_day(raw: Option<&str>, today: KstDate) -> Result<KstDate, ApiFailure> {
    match raw {
        None | Some("") | Some("today") => Ok(today),
        Some(text) => api::KstDate::from_str(text)
            .map(|date| date.0)
            .or_else(|_| KstDate::parse_yyyymmdd(text).ok_or_else(|| format!("day는 today, YYYY-MM-DD, YYYYMMDD 중 하나입니다: {text}")))
            .map_err(ApiFailure::bad_request),
    }
}

fn format_yyyymmdd(date: KstDate) -> String {
    format!("{:04}{:02}{:02}", date.year(), date.month(), date.day())
}

fn internal_error(context: &str, detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(api::ApiErrorCode::Internal, context)
}

struct MergedSession {
    key: ExpectedSessionKey,
    vi: Option<ExpectedViMeta>,
    started_at: KstTime,
    ended_at: Option<KstTime>,
    outcome: Option<ExpectedSessionOutcome>,
    collector_points: BTreeMap<i64, ExpectedPoint>,
    live_points: BTreeMap<i64, ExpectedPoint>,
}

impl MergedSession {
    fn new_call_auction(code: StockCode, day: KstDate, kind: CallAuctionKind, now: KstTime) -> Self {
        let (start_tod, end_tod) = kind.window();
        let started_at = KstTime::from_kst_civil(day, start_tod);
        let window_end = KstTime::from_kst_civil(day, end_tod);
        let ended_at = (now >= window_end).then_some(window_end);
        Self {
            key: ExpectedSessionKey::CallAuction { code, market: kind.market(), day, kind },
            vi: None,
            started_at,
            ended_at,
            outcome: None,
            collector_points: BTreeMap::new(),
            live_points: BTreeMap::new(),
        }
    }

    fn effective_vi_end(&self) -> KstTime {
        self.ended_at.unwrap_or_else(|| self.started_at.plus_secs(ACTIVE_LIMIT_SECS))
    }

    fn into_api(self) -> ExpectedSession {
        let max_points = match self.key {
            ExpectedSessionKey::CallAuction { .. } => MAX_CALL_AUCTION_POINTS,
            ExpectedSessionKey::Vi { .. } => MAX_VI_POINTS,
        };
        let mut by_sec = self.collector_points;
        for (sec, point) in self.live_points {
            by_sec.insert(sec, point);
        }
        let mut deduped: Vec<ExpectedPoint> = Vec::with_capacity(by_sec.len());
        for point in by_sec.into_values() {
            if let Some(last) = deduped.last()
                && last.price == point.price
                && last.qty == point.qty
            {
                continue;
            }
            deduped.push(point);
        }
        if deduped.len() > max_points {
            let drain = deduped.len() - max_points;
            deduped.drain(..drain);
        }
        let kind = match self.key {
            ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Opening, .. } => ExpectedSessionKind::Opening,
            ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. } => ExpectedSessionKind::Closing,
            ExpectedSessionKey::CallAuction { kind: CallAuctionKind::NxtAfter, .. } => ExpectedSessionKind::NxtAfter,
            ExpectedSessionKey::Vi { .. } => ExpectedSessionKind::Vi,
        };
        ExpectedSession {
            id: self.key.id(),
            symbol: SymbolCode(Symbol::Stock(self.key.code()).as_wire()),
            market: api::ViMarket::from(self.key.market()),
            kind,
            vi: self.vi,
            started_at: UnixSeconds(self.started_at.unix()),
            ended_at: self.ended_at.map(|at| UnixSeconds(at.unix())),
            outcome: self.outcome,
            points: deduped,
        }
    }
}

pub struct MergeDayInput<'a> {
    pub code: StockCode,
    pub venue: Venue,
    pub day: KstDate,
    pub nxt_enabled: bool,
    pub now: KstTime,
    pub collected_expected: &'a [CollectedExpectedTrade],
    pub collected_vi: &'a [CollectedViEvent],
    pub collected_ticks: &'a [CollectedTradeTick],
    pub live_sessions: &'a [BoardSession],
}

pub fn merge_day(input: MergeDayInput<'_>) -> ExpectedHistoryDay {
    let MergeDayInput {
        code,
        venue,
        day,
        nxt_enabled,
        now,
        collected_expected,
        collected_vi,
        collected_ticks,
        live_sessions,
    } = input;
    let markets = markets_for_venue(venue);
    let mut sessions: BTreeMap<ExpectedSessionKey, MergedSession> = BTreeMap::new();

    for event in collected_vi {
        if !markets.contains(&event.market) || !vi_triggers_at(event.market, event.triggered) {
            continue;
        }
        let triggered_at = KstTime::from_kst_civil(day, event.triggered);
        let released_at = event.released.map(|time| KstTime::from_kst_civil(day, time));
        let key = ExpectedSessionKey::Vi { code, market: event.market, triggered_at };
        let vi_kind = map_vi_kind(event.kind);
        let entry = sessions.entry(key).or_insert_with(|| MergedSession {
            key,
            vi: Some(ExpectedViMeta {
                direction: Some(api::ViDirection::from(event.direction)),
                static_or_dynamic: Some(vi_kind),
                trigger_price: event.trigger_price_won.map(|w| w as f64),
                base: event.static_base_won.map(|w| w as f64),
            }),
            started_at: triggered_at,
            ended_at: released_at,
            outcome: None,
            collector_points: BTreeMap::new(),
            live_points: BTreeMap::new(),
        });
        if let Some(meta) = entry.vi.as_mut() {
            meta.static_or_dynamic = meta.static_or_dynamic.or(Some(vi_kind));
            meta.direction = meta.direction.or(Some(api::ViDirection::from(event.direction)));
            meta.trigger_price = meta.trigger_price.or(event.trigger_price_won.map(|w| w as f64));
            meta.base = meta.base.or(event.static_base_won.map(|w| w as f64));
        }
        if let Some(released) = released_at {
            entry.ended_at = Some(entry.ended_at.map_or(released, |prev| prev.max(released)));
        }
    }

    for session in sessions.values_mut() {
        if matches!(session.key, ExpectedSessionKey::Vi { .. }) && session.ended_at.is_none() {
            let expired_end = session.started_at.plus_secs(ACTIVE_LIMIT_SECS);
            if now >= expired_end {
                session.ended_at = Some(expired_end);
            }
        }
    }

    for live in live_sessions {
        if live.key.code() != code || live.key.day() != day || !markets.contains(&live.key.market()) {
            continue;
        }
        let live_meta = live.vi.map(|meta| ExpectedViMeta {
            direction: meta.direction.map(api::ViDirection::from),
            static_or_dynamic: None,
            trigger_price: meta.trigger_price.map(won),
            base: meta.base.map(won),
        });
        let entry = sessions.entry(live.key).or_insert_with(|| MergedSession {
            key: live.key,
            vi: live_meta,
            started_at: live.started_at,
            ended_at: live.ended_at,
            outcome: live.outcome.map(map_outcome),
            collector_points: BTreeMap::new(),
            live_points: BTreeMap::new(),
        });
        if let Some(meta) = live_meta {
            let prev = entry.vi;
            entry.vi = Some(ExpectedViMeta {
                direction: meta.direction.or_else(|| prev.and_then(|p| p.direction)),
                static_or_dynamic: prev.and_then(|p| p.static_or_dynamic),
                trigger_price: meta.trigger_price.or_else(|| prev.and_then(|p| p.trigger_price)),
                base: meta.base.or_else(|| prev.and_then(|p| p.base)),
            });
        }
        if live.ended_at.is_some() {
            entry.ended_at = live.ended_at;
        }
        if let Some(outcome) = live.outcome {
            entry.outcome = Some(map_outcome(outcome));
        }
        for point in &live.points {
            entry.live_points.insert(
                point.t.unix(),
                ExpectedPoint { t: UnixSeconds(point.t.unix()), price: won(point.price), qty: point.qty.0 },
            );
        }
    }

    let vi_intervals: Vec<(ExpectedSessionKey, KstTime, KstTime)> = sessions
        .iter()
        .filter_map(|(&key, session)| match key {
            ExpectedSessionKey::Vi { .. } => Some((key, session.started_at, session.effective_vi_end())),
            ExpectedSessionKey::CallAuction { .. } => None,
        })
        .collect();

    for row in collected_expected {
        if row.price_won == 0 {
            continue;
        }
        let at = KstTime::from_kst_civil(day, row.hhmmss);
        let point = ExpectedPoint { t: UnixSeconds(at.unix()), price: row.price_won as f64, qty: row.expected_qty };
        let mut matched_vi = false;
        for &(key, start, end) in &vi_intervals {
            if at >= start
                && at <= end
                && let Some(session) = sessions.get_mut(&key)
            {
                session.collector_points.insert(at.unix(), point);
                matched_vi = true;
            }
        }
        if matched_vi {
            continue;
        }
        let auction = if CallAuctionKind::Opening.contains(row.hhmmss) && markets.contains(&ViMarket::Krx) {
            Some(CallAuctionKind::Opening)
        } else if CallAuctionKind::Closing.contains(row.hhmmss) && markets.contains(&ViMarket::Krx) {
            Some(CallAuctionKind::Closing)
        } else if CallAuctionKind::NxtAfter.contains(row.hhmmss) && markets.contains(&ViMarket::Nxt) && (nxt_enabled || venue == Venue::Nxt) {
            Some(CallAuctionKind::NxtAfter)
        } else {
            None
        };
        if let Some(kind) = auction {
            let key = ExpectedSessionKey::CallAuction { code, market: kind.market(), day, kind };
            let entry = sessions.entry(key).or_insert_with(|| MergedSession::new_call_auction(code, day, kind, now));
            entry.collector_points.insert(at.unix(), point);
        }
    }

    for session in sessions.values_mut() {
        if session.outcome.is_some() {
            continue;
        }
        let Some(ended_at) = session.ended_at else {
            continue;
        };
        let market = session.key.market();
        if let Some(outcome) = first_tick_outcome(collected_ticks, day, ended_at, market) {
            session.outcome = Some(outcome);
        }
    }

    let mut out: Vec<ExpectedSession> = sessions
        .into_values()
        .filter(|session| matches!(session.key, ExpectedSessionKey::Vi { .. }) || !session.collector_points.is_empty() || !session.live_points.is_empty())
        .map(MergedSession::into_api)
        .collect();
    out.sort_by_key(|session| (session.started_at.0, session.market, kind_order(session.kind)));

    ExpectedHistoryDay {
        symbol: SymbolCode(Symbol::Stock(code).as_wire()),
        day: api::KstDate(day),
        as_of: UnixSeconds(now.unix()),
        sessions: out,
    }
}

fn first_tick_outcome(ticks: &[CollectedTradeTick], day: KstDate, ended_at: KstTime, market: ViMarket) -> Option<ExpectedSessionOutcome> {
    ticks
        .iter()
        .filter(|tick| tick.price_won > 0 && tick_matches_market(tick.exchange, market))
        .map(|tick| (KstTime::from_kst_civil(day, tick.hhmmss), tick))
        .filter(|(at, _)| *at >= ended_at)
        .min_by_key(|(at, _)| *at)
        .map(|(at, tick)| ExpectedSessionOutcome { price: tick.price_won as f64, qty: tick.qty(), t: UnixSeconds(at.unix()) })
}

fn tick_matches_market(exchange: Option<Exchange>, market: ViMarket) -> bool {
    matches!((exchange, market), (None, _) | (Some(Exchange::Krx), ViMarket::Krx) | (Some(Exchange::Nxt), ViMarket::Nxt))
}

fn map_vi_kind(kind: ViKind) -> ExpectedViKind {
    match kind {
        ViKind::Static => ExpectedViKind::Static,
        ViKind::Dynamic => ExpectedViKind::Dynamic,
        ViKind::Both => ExpectedViKind::Both,
    }
}

fn map_outcome(outcome: crate::market::expected_history::BoardOutcome) -> ExpectedSessionOutcome {
    ExpectedSessionOutcome { price: won(outcome.price), qty: outcome.qty.0, t: UnixSeconds(outcome.t.unix()) }
}

fn won(price: domain::Price) -> f64 {
    price.centi() as f64 / 100.0
}

fn kind_order(kind: ExpectedSessionKind) -> u8 {
    match kind {
        ExpectedSessionKind::Opening => 0,
        ExpectedSessionKind::Vi => 1,
        ExpectedSessionKind::Closing => 2,
        ExpectedSessionKind::NxtAfter => 3,
    }
}

#[cfg(test)]
mod tests {
    use domain::{Price, TimeOfDay, Volume};

    use super::*;
    use crate::clock::kst;
    use crate::market::expected_history::{BoardOutcome, BoardPoint, BoardViMeta};
    use crate::market_source::vi::ViDirection;

    const SAMSUNG: &str = "005930";

    fn day() -> KstDate {
        KstDate::new(2026, 11, 24).unwrap()
    }

    fn code(text: &str) -> StockCode {
        StockCode::parse(text).unwrap()
    }

    fn tod(h: u32, m: u32, s: u32) -> TimeOfDay {
        TimeOfDay::hms(h, m, s).unwrap()
    }

    fn at(h: u32, m: u32, s: u32) -> KstTime {
        kst(day(), h, m, s)
    }

    fn price(won: u64) -> Price {
        Price::from_centi(won * 100).unwrap()
    }

    fn col_expected(h: u32, m: u32, s: u32, price_won: u64, expected_qty: u64) -> CollectedExpectedTrade {
        CollectedExpectedTrade {
            recv_ms: at(h, m, s).unix() * 1000,
            hhmmss: tod(h, m, s),
            price_won,
            change_won: Some(1_000),
            change_pct: Some(1.5),
            expected_qty,
            delta_qty: 10,
            change_sign: Some(2),
        }
    }

    fn col_tick(h: u32, m: u32, s: u32, price_won: u64, qty: i64, exchange: Exchange) -> CollectedTradeTick {
        CollectedTradeTick {
            recv_ms: at(h, m, s).unix() * 1000,
            hhmmss: tod(h, m, s),
            price_won,
            signed_qty: qty,
            side: None,
            instant_value_thousand_won: None,
            exchange: Some(exchange),
        }
    }

    fn col_vi(market: ViMarket, kind: ViKind, triggered: TimeOfDay, released: Option<TimeOfDay>, trigger_price_won: u64) -> CollectedViEvent {
        CollectedViEvent {
            recv_ms: KstTime::from_kst_civil(day(), released.unwrap_or(triggered)).unix() * 1000,
            market,
            kind,
            direction: ViDirection::Up,
            trigger_price_won: Some(trigger_price_won),
            triggered,
            released,
            action: None,
            static_base_won: Some(70_000),
            dynamic_base_won: None,
            static_deviation_pct: None,
            dynamic_deviation_pct: None,
            trigger_change_pct: None,
            trigger_count: None,
        }
    }

    #[test]
    fn merges_collector_backfill_with_live_overlay_where_live_wins_on_same_second() {
        let collected_expected = vec![
            col_expected(8, 30, 5, 70_100, 100),
            col_expected(8, 30, 5, 70_150, 120),
            col_expected(8, 50, 0, 70_500, 300),
            col_expected(8, 55, 0, 70_800, 400),
        ];
        let collected_ticks = vec![
            col_tick(9, 0, 0, 71_000, 500, Exchange::Nxt),
            col_tick(9, 0, 1, 70_900, 1_500, Exchange::Krx),
        ];
        let live_sessions = vec![BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Opening },
            vi: None,
            started_at: at(8, 30, 0),
            ended_at: Some(at(9, 0, 0)),
            active: false,
            outcome: None,
            points: vec![
                BoardPoint { t: at(8, 55, 0), price: price(70_850), qty: Volume(450) },
                BoardPoint { t: at(8, 59, 50), price: price(70_900), qty: Volume(900) },
            ],
        }];

        let result = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: true,
            now: at(9, 5, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(result.sessions.len(), 1);
        let session = &result.sessions[0];
        assert_eq!(session.kind, ExpectedSessionKind::Opening);
        assert_eq!(session.market, api::ViMarket::Krx);
        assert_eq!(session.started_at, UnixSeconds(at(8, 30, 0).unix()));
        assert_eq!(session.ended_at, Some(UnixSeconds(at(9, 0, 0).unix())));
        assert_eq!(
            session.points,
            vec![
                ExpectedPoint { t: UnixSeconds(at(8, 30, 5).unix()), price: 70_150.0, qty: 120 },
                ExpectedPoint { t: UnixSeconds(at(8, 50, 0).unix()), price: 70_500.0, qty: 300 },
                ExpectedPoint { t: UnixSeconds(at(8, 55, 0).unix()), price: 70_850.0, qty: 450 },
                ExpectedPoint { t: UnixSeconds(at(8, 59, 50).unix()), price: 70_900.0, qty: 900 },
            ]
        );
        assert_eq!(
            session.outcome,
            Some(ExpectedSessionOutcome { price: 70_900.0, qty: 1_500, t: UnixSeconds(at(9, 0, 1).unix()) })
        );
    }

    #[test]
    fn collector_vi_events_bucket_expected_points_and_preserve_multiple_vi_sessions() {
        let collected_vi = vec![
            col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), None, 77_000),
            col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), Some(tod(9, 32, 14)), 77_000),
            col_vi(ViMarket::Krx, ViKind::Dynamic, tod(10, 15, 0), None, 80_000),
        ];
        let collected_expected = vec![
            col_expected(9, 30, 5, 77_200, 200),
            col_expected(9, 31, 0, 77_500, 350),
            col_expected(9, 40, 0, 78_000, 100),
            col_expected(10, 15, 10, 80_200, 500),
        ];
        let collected_ticks = vec![col_tick(9, 32, 15, 77_600, 800, Exchange::Krx)];
        let live_sessions = vec![BoardSession {
            key: ExpectedSessionKey::Vi { code: code(SAMSUNG), market: ViMarket::Krx, triggered_at: at(10, 15, 0) },
            vi: Some(BoardViMeta { direction: Some(ViDirection::Up), trigger_price: Some(price(80_000)), base: Some(price(77_600)) }),
            started_at: at(10, 15, 0),
            ended_at: None,
            active: true,
            outcome: None,
            points: vec![BoardPoint { t: at(10, 15, 20), price: price(80_500), qty: Volume(650) }],
        }];

        let result = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: true,
            now: at(10, 16, 0),
            collected_expected: &collected_expected,
            collected_vi: &collected_vi,
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(result.sessions.len(), 2);

        let first = &result.sessions[0];
        assert_eq!(first.kind, ExpectedSessionKind::Vi);
        assert_eq!(first.vi.and_then(|v| v.static_or_dynamic), Some(ExpectedViKind::Static));
        assert_eq!(first.points.len(), 2);
        assert_eq!(first.outcome, Some(ExpectedSessionOutcome { price: 77_600.0, qty: 800, t: UnixSeconds(at(9, 32, 15).unix()) }));

        let second = &result.sessions[1];
        assert_eq!(second.kind, ExpectedSessionKind::Vi);
        assert_eq!(second.vi.and_then(|v| v.static_or_dynamic), Some(ExpectedViKind::Dynamic));
        assert_eq!(second.ended_at, None);
        assert_eq!(
            second.points,
            vec![
                ExpectedPoint { t: UnixSeconds(at(10, 15, 10).unix()), price: 80_200.0, qty: 500 },
                ExpectedPoint { t: UnixSeconds(at(10, 15, 20).unix()), price: 80_500.0, qty: 650 },
            ]
        );
    }

    #[test]
    fn live_outcome_takes_precedence_and_nxt_after_respects_venue_and_nxt_enabled() {
        let collected_expected = vec![
            col_expected(15, 25, 0, 71_000, 1_000),
            col_expected(15, 35, 0, 71_300, 400),
        ];
        let live_sessions = vec![BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
            vi: None,
            started_at: at(15, 20, 0),
            ended_at: Some(at(15, 30, 0)),
            active: false,
            outcome: Some(BoardOutcome { t: at(15, 30, 1), price: price(71_100), qty: Volume(2_000) }),
            points: vec![],
        }];
        let collected_ticks = vec![col_tick(15, 30, 2, 71_050, 900, Exchange::Krx)];

        let krx = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: true,
            now: at(15, 36, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(krx.sessions.len(), 1);
        assert_eq!(krx.sessions[0].outcome.map(|o| o.price), Some(71_100.0));

        let combined_off = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: false,
            now: at(15, 36, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(combined_off.sessions.len(), 1);

        let combined_on = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: true,
            now: at(15, 36, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(combined_on.sessions.len(), 2);
        assert_eq!(combined_on.sessions[1].kind, ExpectedSessionKind::NxtAfter);
        assert_eq!(combined_on.sessions[1].market, api::ViMarket::Nxt);
    }

    #[test]
    fn query_parsers_validate_venue_and_day() {
        assert_eq!(parse_venue(None).unwrap(), Venue::Combined);
        assert_eq!(parse_venue(Some("krx")).unwrap(), Venue::Krx);
        assert_eq!(parse_venue(Some("nxt")).unwrap(), Venue::Nxt);
        assert!(parse_venue(Some("invalid")).is_err());

        assert_eq!(parse_day(None, day()).unwrap(), day());
        assert_eq!(parse_day(Some("today"), day()).unwrap(), day());
        assert_eq!(parse_day(Some("2026-11-23"), day()).unwrap(), KstDate::new(2026, 11, 23).unwrap());
        assert_eq!(parse_day(Some("20261123"), day()).unwrap(), KstDate::new(2026, 11, 23).unwrap());
        assert!(parse_day(Some("bad-date"), day()).is_err());
    }

    #[tokio::test]
    async fn shared_reads_route_backfills_symbol_flow_0h_and_validates_query() {
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        use crate::clock::Clock;
        use crate::shared_data::{CollectorPaths, FlowDescription, FlowRow, FlowWriter, SharedData, flow_path};
        use crate::shared_reads::CollectedReads;
        use crate::symbols::SymbolDirectory;

        let temp = tempfile::tempdir().unwrap();
        let shared_dir = temp.path().to_path_buf();
        let date_str = "20261124";
        let path = flow_path(&shared_dir, date_str, "0H", SAMSUNG, "k1");
        let desc = FlowDescription::new("0H", SAMSUNG, date_str, "k1", &[20, 10, 13]);
        let mut writer = FlowWriter::open(&path, desc).unwrap();
        writer
            .append(&[
                FlowRow {
                    recv_ms: at(8, 30, 5).unix() * 1000,
                    values: vec![Some("083005".into()), Some("+70100".into()), Some("120".into())],
                },
                FlowRow {
                    recv_ms: at(8, 55, 0).unix() * 1000,
                    values: vec![Some("085500".into()), Some("+70800".into()), Some("540".into())],
                },
            ])
            .unwrap();

        let shared = SharedData::new();
        shared.enable(shared_dir.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let clock = Clock::fake(at(8, 56, 0));
        let paths = CollectorPaths::new(None, Some(shared_dir));
        let reads = Arc::new(CollectedReads::new(paths, None, shared, symbols, None, clock));
        let app = reads.routes().with_state(reads);

        let response = app
            .clone()
            .oneshot(Request::get("/api/symbols/005930/expected-history?venue=krx&day=today").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: ExpectedHistoryDay = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.symbol, SymbolCode(SAMSUNG.into()));
        assert_eq!(body.sessions.len(), 1);
        assert_eq!(body.sessions[0].kind, ExpectedSessionKind::Opening);
        assert_eq!(body.sessions[0].points.len(), 2);
        assert_eq!(body.sessions[0].points[0].price, 70_100.0);
        assert_eq!(body.sessions[0].points[1].qty, 540);

        let bad = app
            .oneshot(Request::get("/api/symbols/005930/expected-history?venue=bogus").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }
}
