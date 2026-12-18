use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Venue};

use crate::api::{
    self, ExpectedHistoryDay, ExpectedPoint, ExpectedSession, ExpectedSessionKind, ExpectedSessionOutcome, ExpectedViKind, ExpectedViMeta, SymbolCode, UnixSeconds,
};
use crate::collected::kind::{CollectedExpectedTrade, CollectedTradeTick, CollectedViEvent, ViKind};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};
use crate::market::expected_history::{
    BoardSession, CallAuctionKind, ExpectedSessionKey, MAX_CALL_AUCTION_POINTS, MAX_VI_POINTS, call_auction_for_expected, exchange_matches_market, won,
};
use crate::market::hub::HubHandle;
use crate::market::vi::{ACTIVE_LIMIT_SECS, api_vi_direction, api_vi_market, markets_for_venue};
use crate::market_source::vi::{ViMarket, vi_triggers_at};
use crate::quotes;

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
            .and_then(|dir| dir.get(Symbol::Stock(stock)).map(|info| info.nxt_enabled));

        let paths = st.collector_paths();
        let collected = st.services().collected;
        let expected_fut = collected.expected_day(paths.clone(), stock, day, &date_str, None, now);
        let vi_fut = collected.vi_day(paths.clone(), stock, day, &date_str, None, now);
        let live_fut = async {
            match st.live_expected_history() {
                Some(hub) if day == now.kst_date() => live_sessions_from(hub, stock, venue, day).await,
                _ => Vec::new(),
            }
        };
        let (expected_res, vi_res, live_sessions) = tokio::join!(expected_fut, vi_fut, live_fut);
        let expected_slice = expected_res.map_err(|e| internal_error("예상체결 수집 이력을 읽지 못했습니다", e))?;
        let vi_slice = vi_res.map_err(|e| internal_error("VI 수집 이력을 읽지 못했습니다", e))?;

        let ctx = DayContext { code: stock, venue, day, nxt_enabled, now };
        let ticks_slice = if needs_closing_tail_ticks(ctx, &expected_slice.snapshots) {
            Some(
                collected
                    .ticks_day(paths.clone(), stock, day, &date_str, None, now)
                    .await
                    .map_err(|e| internal_error("체결 수집 이력을 읽지 못했습니다", e))?,
            )
        } else {
            None
        };
        let krx_close_fill = ticks_slice.as_ref().and_then(|slice| first_krx_closing_fill(&slice.snapshots, day));
        let mut prepared = prepare_sessions(ctx, &expected_slice.snapshots, &vi_slice.snapshots, &live_sessions, krx_close_fill);
        if let Some(ticks_slice) = ticks_slice {
            apply_tick_outcomes(&mut prepared, &ticks_slice.snapshots, day, now);
        } else if sessions_need_tick_outcomes(&prepared, day, now) {
            let ticks_slice = collected
                .ticks_day(paths, stock, day, &date_str, None, now)
                .await
                .map_err(|e| internal_error("체결 수집 이력을 읽지 못했습니다", e))?;
            apply_tick_outcomes(&mut prepared, &ticks_slice.snapshots, day, now);
        }
        Ok(Json(finalize_day(stock, day, now, prepared)))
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
    ended_confirmed: bool,
    next_vi_start: Option<KstTime>,
    outcome: Option<ExpectedSessionOutcome>,
    collector_points: BTreeMap<i64, ExpectedPoint>,
    live_points: BTreeMap<i64, ExpectedPoint>,
}

impl MergedSession {
    fn new_call_auction(code: StockCode, day: KstDate, kind: CallAuctionKind, now: KstTime) -> Self {
        let (start_tod, _) = kind.window();
        let started_at = KstTime::from_kst_civil(day, start_tod);
        let hard_end = KstTime::from_kst_civil(day, kind.hard_end());
        let ended_at = (now >= hard_end).then_some(hard_end);
        Self {
            key: ExpectedSessionKey::CallAuction { code, market: kind.market(), day, kind },
            vi: None,
            started_at,
            ended_at,
            ended_confirmed: ended_at.is_some(),
            next_vi_start: None,
            outcome: None,
            collector_points: BTreeMap::new(),
            live_points: BTreeMap::new(),
        }
    }

    fn effective_vi_end(&self) -> KstTime {
        let raw = self.ended_at.unwrap_or_else(|| self.started_at.plus_secs(ACTIVE_LIMIT_SECS));
        match self.next_vi_start {
            Some(next) if !self.ended_confirmed || raw > next => raw.min(next),
            _ => raw,
        }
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
            market: api_vi_market(self.key.market()),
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
    pub nxt_enabled: Option<bool>,
    pub now: KstTime,
    pub collected_expected: &'a [CollectedExpectedTrade],
    pub collected_vi: &'a [CollectedViEvent],
    pub collected_ticks: &'a [CollectedTradeTick],
    pub live_sessions: &'a [BoardSession],
}

#[derive(Clone, Copy)]
struct DayContext {
    code: StockCode,
    venue: Venue,
    day: KstDate,
    nxt_enabled: Option<bool>,
    now: KstTime,
}

pub fn merge_day(input: MergeDayInput<'_>) -> ExpectedHistoryDay {
    let ctx = DayContext {
        code: input.code,
        venue: input.venue,
        day: input.day,
        nxt_enabled: input.nxt_enabled,
        now: input.now,
    };
    let need_tail = needs_closing_tail_ticks(ctx, input.collected_expected);
    let krx_close_fill = need_tail.then(|| first_krx_closing_fill(input.collected_ticks, input.day)).flatten();
    let mut prepared = prepare_sessions(ctx, input.collected_expected, input.collected_vi, input.live_sessions, krx_close_fill);
    if need_tail || sessions_need_tick_outcomes(&prepared, input.day, input.now) {
        apply_tick_outcomes(&mut prepared, input.collected_ticks, input.day, input.now);
    }
    finalize_day(input.code, input.day, input.now, prepared)
}

fn allow_nxt_after(ctx: DayContext, markets: &[ViMarket]) -> bool {
    ctx.nxt_enabled.unwrap_or(true) && markets.contains(&ViMarket::Nxt)
}

fn closing_tail_bounds() -> (TimeOfDay, TimeOfDay) {
    (CallAuctionKind::Closing.window().1, CallAuctionKind::Closing.hard_end())
}

fn in_closing_tail(time: TimeOfDay) -> bool {
    let (start, end) = closing_tail_bounds();
    time >= start && time < end
}

fn needs_closing_tail_ticks(ctx: DayContext, collected_expected: &[CollectedExpectedTrade]) -> bool {
    let markets = markets_for_venue(ctx.venue);
    if !markets.contains(&ViMarket::Krx) && !allow_nxt_after(ctx, markets) {
        return false;
    }
    collected_expected.iter().any(|row| row.price_won > 0 && in_closing_tail(row.hhmmss))
}

fn first_krx_closing_fill(collected_ticks: &[CollectedTradeTick], day: KstDate) -> Option<KstTime> {
    let (start, end) = closing_tail_bounds();
    let tail_start = KstTime::from_kst_civil(day, start);
    let tail_end = KstTime::from_kst_civil(day, end);
    first_tick_outcome(collected_ticks, day, tail_start, Some(tail_end), ViMarket::Krx)
        .map(|outcome| KstTime::from_unix(outcome.t.0))
}

fn prepare_sessions(
    ctx: DayContext,
    collected_expected: &[CollectedExpectedTrade],
    collected_vi: &[CollectedViEvent],
    live_sessions: &[BoardSession],
    krx_close_fill: Option<KstTime>,
) -> BTreeMap<ExpectedSessionKey, MergedSession> {
    let markets = markets_for_venue(ctx.venue);
    let allow_nxt_after = allow_nxt_after(ctx, markets);
    let mut sessions: BTreeMap<ExpectedSessionKey, MergedSession> = BTreeMap::new();
    ingest_collected_vi(&mut sessions, ctx, markets, collected_vi);
    overlay_live_sessions(&mut sessions, ctx, markets, allow_nxt_after, live_sessions);
    finalize_vi_windows(&mut sessions, ctx.now);
    ingest_collected_expected(&mut sessions, ctx, markets, allow_nxt_after, collected_expected, krx_close_fill);
    sessions
}

fn ingest_collected_vi(
    sessions: &mut BTreeMap<ExpectedSessionKey, MergedSession>,
    ctx: DayContext,
    markets: &[ViMarket],
    collected_vi: &[CollectedViEvent],
) {
    for event in collected_vi {
        if !markets.contains(&event.market) || !vi_triggers_at(event.market, event.triggered) {
            continue;
        }
        let triggered_at = KstTime::from_kst_civil(ctx.day, event.triggered);
        let released_at = event.released.filter(|&time| time >= event.triggered).map(|time| KstTime::from_kst_civil(ctx.day, time));
        let key = ExpectedSessionKey::Vi { code: ctx.code, market: event.market, triggered_at };
        let vi_kind = map_vi_kind(event.kind);
        let entry = sessions.entry(key).or_insert_with(|| MergedSession {
            key,
            vi: Some(ExpectedViMeta {
                direction: Some(api_vi_direction(event.direction)),
                static_or_dynamic: Some(vi_kind),
                trigger_price: event.trigger_price_won.map(|w| w as f64),
                base: event.static_base_won.map(|w| w as f64),
            }),
            started_at: triggered_at,
            ended_at: released_at,
            ended_confirmed: released_at.is_some(),
            next_vi_start: None,
            outcome: None,
            collector_points: BTreeMap::new(),
            live_points: BTreeMap::new(),
        });
        if let Some(meta) = entry.vi.as_mut() {
            meta.static_or_dynamic = meta.static_or_dynamic.or(Some(vi_kind));
            meta.direction = meta.direction.or(Some(api_vi_direction(event.direction)));
            meta.trigger_price = meta.trigger_price.or(event.trigger_price_won.map(|w| w as f64));
            meta.base = meta.base.or(event.static_base_won.map(|w| w as f64));
        }
        if let Some(released) = released_at {
            entry.ended_at = Some(entry.ended_at.map_or(released, |prev| prev.max(released)));
            entry.ended_confirmed = true;
        }
    }
}

fn overlay_live_sessions(
    sessions: &mut BTreeMap<ExpectedSessionKey, MergedSession>,
    ctx: DayContext,
    markets: &[ViMarket],
    allow_nxt_after: bool,
    live_sessions: &[BoardSession],
) {
    for live in live_sessions {
        if live.key.code() != ctx.code || live.key.day() != ctx.day || !markets.contains(&live.key.market()) {
            continue;
        }
        if matches!(live.key, ExpectedSessionKey::CallAuction { kind: CallAuctionKind::NxtAfter, .. }) && !allow_nxt_after {
            continue;
        }
        let live_meta = live.vi.map(|meta| ExpectedViMeta {
            direction: meta.direction.map(api_vi_direction),
            static_or_dynamic: None,
            trigger_price: meta.trigger_price.map(won),
            base: meta.base.map(won),
        });
        let live_confirmed = live.ended_at.is_some() && !live.ended_by_expiry;
        let entry = sessions.entry(live.key).or_insert_with(|| MergedSession {
            key: live.key,
            vi: live_meta,
            started_at: live.started_at,
            ended_at: live.ended_at,
            ended_confirmed: live_confirmed,
            next_vi_start: None,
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
        if let Some(live_end) = live.ended_at {
            if !live.ended_by_expiry {
                entry.ended_at = Some(live_end);
                entry.ended_confirmed = true;
            } else if !entry.ended_confirmed {
                entry.ended_at = Some(live_end);
            }
        }
        if let Some(outcome) = live.outcome {
            let candidate = map_outcome(outcome);
            let keep = entry.outcome.is_none_or(|prev| candidate.t.0 < prev.t.0);
            if keep {
                entry.outcome = Some(candidate);
            }
        }
        for point in &live.points {
            entry.live_points.insert(
                point.t.unix(),
                ExpectedPoint { t: UnixSeconds(point.t.unix()), price: won(point.price), qty: point.qty.0 },
            );
        }
    }
}

fn finalize_vi_windows(sessions: &mut BTreeMap<ExpectedSessionKey, MergedSession>, now: KstTime) {
    for market in [ViMarket::Krx, ViMarket::Nxt] {
        let mut vi_keys: Vec<(KstTime, ExpectedSessionKey)> = sessions
            .keys()
            .copied()
            .filter_map(|key| match key {
                ExpectedSessionKey::Vi { market: m, triggered_at, .. } if m == market => Some((triggered_at, key)),
                _ => None,
            })
            .collect();
        vi_keys.sort_by_key(|&(start, _)| start);
        for pair in vi_keys.windows(2) {
            let (_, cur_key) = pair[0];
            let (next_start, _) = pair[1];
            if let Some(session) = sessions.get_mut(&cur_key) {
                session.next_vi_start = Some(next_start);
                if !session.ended_confirmed || session.ended_at.is_some_and(|end| end > next_start) {
                    let clamped = session.ended_at.unwrap_or_else(|| session.started_at.plus_secs(ACTIVE_LIMIT_SECS)).min(next_start);
                    session.ended_at = Some(clamped);
                }
            }
        }
    }

    for session in sessions.values_mut() {
        if matches!(session.key, ExpectedSessionKey::Vi { .. }) && session.ended_at.is_none() {
            let expired_end = session.started_at.plus_secs(ACTIVE_LIMIT_SECS);
            if now >= expired_end {
                session.ended_at = Some(expired_end);
            }
        }
        if let Some(ended_at) = session.ended_at
            && session.outcome.is_some_and(|outcome| outcome.t.0 < ended_at.unix() || session.next_vi_start.is_some_and(|next| outcome.t.0 >= next.unix()))
        {
            session.outcome = None;
        }
    }
}

fn ingest_collected_expected(
    sessions: &mut BTreeMap<ExpectedSessionKey, MergedSession>,
    ctx: DayContext,
    markets: &[ViMarket],
    allow_nxt_after: bool,
    collected_expected: &[CollectedExpectedTrade],
    krx_close_fill: Option<KstTime>,
) {
    let live_closing_fill = sessions
        .get(&ExpectedSessionKey::CallAuction { code: ctx.code, market: ViMarket::Krx, day: ctx.day, kind: CallAuctionKind::Closing })
        .and_then(|session| session.outcome)
        .map(|outcome| KstTime::from_unix(outcome.t.0))
        .filter(|fill| in_closing_tail(fill.kst_time_of_day()));
    let closing_fill = match (krx_close_fill, live_closing_fill) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    let vi_intervals: Vec<(ExpectedSessionKey, KstTime, KstTime, bool)> = sessions
        .iter()
        .filter_map(|(&key, session)| match key {
            ExpectedSessionKey::Vi { .. } => {
                let end = session.effective_vi_end();
                let exclusive_end = session.next_vi_start == Some(end);
                Some((key, session.started_at, end, exclusive_end))
            }
            ExpectedSessionKey::CallAuction { .. } => None,
        })
        .collect();

    for row in collected_expected {
        if row.price_won == 0 {
            continue;
        }
        let at = KstTime::from_kst_civil(ctx.day, row.hhmmss);
        let point = ExpectedPoint { t: UnixSeconds(at.unix()), price: row.price_won as f64, qty: row.expected_qty };
        let mut matched_krx_vi = false;
        let mut matched_nxt_vi = false;
        for &(key, start, end, exclusive_end) in &vi_intervals {
            let in_bounds = if exclusive_end { at >= start && at < end } else { at >= start && at <= end };
            if in_bounds && let Some(session) = sessions.get_mut(&key) {
                session.collector_points.insert(at.unix(), point);
                match key.market() {
                    ViMarket::Krx => matched_krx_vi = true,
                    ViMarket::Nxt => matched_nxt_vi = true,
                }
            }
        }
        let krx_closed = quotes::krx_closed_at(row.hhmmss, closing_fill);
        if let Some(kind) = call_auction_for_expected(row.hhmmss, allow_nxt_after, krx_closed) {
            let market = kind.market();
            let blocked_by_vi = match market {
                ViMarket::Krx => matched_krx_vi,
                ViMarket::Nxt => matched_nxt_vi,
            };
            if !blocked_by_vi && markets.contains(&market) {
                let key = ExpectedSessionKey::CallAuction { code: ctx.code, market, day: ctx.day, kind };
                let entry = sessions.entry(key).or_insert_with(|| MergedSession::new_call_auction(ctx.code, ctx.day, kind, ctx.now));
                entry.collector_points.insert(at.unix(), point);
            }
        }
    }
}

fn sessions_need_tick_outcomes(sessions: &BTreeMap<ExpectedSessionKey, MergedSession>, day: KstDate, now: KstTime) -> bool {
    let closing_window_end = KstTime::from_kst_civil(day, CallAuctionKind::Closing.window().1);
    sessions.values().any(|session| {
        if let Some(ended_at) = session.ended_at {
            if session.next_vi_start.is_some_and(|next| ended_at >= next) {
                return false;
            }
            return session.outcome.is_none_or(|outcome| outcome.t.0 != ended_at.unix());
        }
        matches!(session.key, ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. })
            && now >= closing_window_end
            && session.outcome.is_none()
    })
}

fn apply_tick_outcomes(sessions: &mut BTreeMap<ExpectedSessionKey, MergedSession>, collected_ticks: &[CollectedTradeTick], day: KstDate, now: KstTime) {
    let closing_window_end = KstTime::from_kst_civil(day, CallAuctionKind::Closing.window().1);
    for session in sessions.values_mut() {
        let is_closing = matches!(session.key, ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. });
        let ended_at = match session.ended_at {
            Some(ended_at) => ended_at,
            None if is_closing && now >= closing_window_end => KstTime::from_kst_civil(day, CallAuctionKind::Closing.hard_end()),
            None => continue,
        };
        if session.next_vi_start.is_some_and(|next| ended_at >= next) {
            continue;
        }
        let search_from = match session.key {
            ExpectedSessionKey::CallAuction { kind, .. } => KstTime::from_kst_civil(day, kind.window().1),
            ExpectedSessionKey::Vi { .. } => ended_at,
        };
        let search_before = match session.key {
            ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. } => {
                let hard_end = KstTime::from_kst_civil(day, CallAuctionKind::Closing.hard_end());
                Some(session.next_vi_start.map_or(hard_end, |next| next.min(hard_end)))
            }
            _ => session.next_vi_start,
        };
        let market = session.key.market();
        if let Some(collected) = first_tick_outcome(collected_ticks, day, search_from, search_before, market) {
            let take_collected = match session.outcome {
                None => true,
                Some(live) => collected.t.0 < live.t.0,
            };
            if take_collected {
                session.outcome = Some(collected);
                if is_closing {
                    session.ended_at = Some(KstTime::from_unix(collected.t.0));
                }
            }
        }
    }
}

fn finalize_day(code: StockCode, day: KstDate, now: KstTime, sessions: BTreeMap<ExpectedSessionKey, MergedSession>) -> ExpectedHistoryDay {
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

fn first_tick_outcome(
    ticks: &[CollectedTradeTick],
    day: KstDate,
    ended_at: KstTime,
    before: Option<KstTime>,
    market: ViMarket,
) -> Option<ExpectedSessionOutcome> {
    ticks
        .iter()
        .filter(|tick| tick.price_won > 0 && exchange_matches_market(tick.exchange, market))
        .map(|tick| (KstTime::from_kst_civil(day, tick.hhmmss), tick))
        .filter(|(at, _)| *at >= ended_at && before.is_none_or(|limit| *at < limit))
        .min_by_key(|(at, _)| *at)
        .map(|(at, tick)| ExpectedSessionOutcome { price: tick.price_won as f64, qty: tick.qty(), t: UnixSeconds(at.unix()) })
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
    use crate::market_source::stream::Exchange;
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

    fn price(won_val: u64) -> Price {
        Price::from_centi(won_val * 100).unwrap()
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
            ended_by_expiry: false,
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
            nxt_enabled: Some(true),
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
            ended_by_expiry: false,
            active: true,
            outcome: None,
            points: vec![BoardPoint { t: at(10, 15, 20), price: price(80_500), qty: Volume(650) }],
        }];

        let result = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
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
    fn earliest_valid_outcome_wins_and_confirmed_1h_release_beats_live_expiry() {
        let collected_vi = vec![col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), Some(tod(9, 32, 14)), 77_000)];
        let collected_ticks = vec![col_tick(9, 32, 15, 77_400, 600, Exchange::Krx)];
        let live_sessions = vec![BoardSession {
            key: ExpectedSessionKey::Vi { code: code(SAMSUNG), market: ViMarket::Krx, triggered_at: at(9, 30, 0) },
            vi: Some(BoardViMeta { direction: Some(ViDirection::Up), trigger_price: Some(price(77_000)), base: None }),
            started_at: at(9, 30, 0),
            ended_at: Some(at(9, 35, 0)),
            ended_by_expiry: true,
            active: false,
            outcome: Some(BoardOutcome { t: at(9, 35, 2), price: price(78_200), qty: Volume(300) }),
            points: vec![],
        }];

        let merged = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(9, 40, 0),
            collected_expected: &[],
            collected_vi: &collected_vi,
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(merged.sessions.len(), 1);
        assert_eq!(merged.sessions[0].ended_at, Some(UnixSeconds(at(9, 32, 14).unix())));
        assert_eq!(
            merged.sessions[0].outcome,
            Some(ExpectedSessionOutcome { price: 77_400.0, qty: 600, t: UnixSeconds(at(9, 32, 15).unix()) })
        );
    }

    #[test]
    fn nxt_vi_during_krx_call_auction_does_not_steal_krx_call_auction_points() {
        let collected_vi = vec![col_vi(ViMarket::Nxt, ViKind::Static, tod(15, 21, 0), Some(tod(15, 23, 30)), 71_500)];
        let collected_expected = vec![
            col_expected(15, 21, 30, 71_400, 500),
            col_expected(15, 25, 0, 71_600, 900),
        ];

        let combined = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 26, 0),
            collected_expected: &collected_expected,
            collected_vi: &collected_vi,
            collected_ticks: &[],
            live_sessions: &[],
        });
        let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("KRX 장후 동시호가 존재");
        assert_eq!(closing.points.len(), 2);
        let nxt_vi = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Vi).expect("NXT VI 존재");
        assert_eq!(nxt_vi.points.len(), 1);
    }

    #[test]
    fn unreleased_vi_is_clamped_before_next_same_market_vi_and_reversed_release_is_ignored() {
        let collected_vi = vec![
            col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), None, 77_000),
            col_vi(ViMarket::Krx, ViKind::Dynamic, tod(9, 33, 0), Some(tod(9, 35, 10)), 79_000),
            col_vi(ViMarket::Krx, ViKind::Static, tod(10, 10, 0), Some(tod(10, 5, 0)), 81_000),
        ];
        let collected_expected = vec![
            col_expected(9, 31, 0, 77_200, 200),
            col_expected(9, 33, 10, 79_300, 400),
        ];
        let collected_ticks = vec![
            col_tick(9, 35, 11, 79_500, 700, Exchange::Krx),
            col_tick(10, 6, 0, 79_900, 100, Exchange::Krx),
        ];

        let merged = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(10, 20, 0),
            collected_expected: &collected_expected,
            collected_vi: &collected_vi,
            collected_ticks: &collected_ticks,
            live_sessions: &[],
        });
        assert_eq!(merged.sessions.len(), 3);
        assert_eq!(merged.sessions[0].ended_at, Some(UnixSeconds(at(9, 33, 0).unix())));
        assert_eq!(merged.sessions[0].points.len(), 1);
        assert_eq!(merged.sessions[0].outcome, None);
        assert_eq!(merged.sessions[1].points.len(), 1);
        assert_eq!(merged.sessions[1].outcome.map(|o| o.price), Some(79_500.0));
        assert_eq!(merged.sessions[2].ended_at, Some(UnixSeconds(at(10, 15, 0).unix())));
        assert_eq!(merged.sessions[2].outcome, None);
    }

    #[test]
    fn nxt_after_blocks_non_nxt_even_on_nxt_venue_and_allows_when_directory_unloaded() {
        let collected_expected = vec![
            col_expected(15, 25, 0, 71_000, 1_000),
            col_expected(15, 35, 0, 71_300, 400),
        ];
        let live_sessions = vec![BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
            vi: None,
            started_at: at(15, 20, 0),
            ended_at: Some(at(15, 30, 0)),
            ended_by_expiry: false,
            active: false,
            outcome: Some(BoardOutcome { t: at(15, 30, 1), price: price(71_100), qty: Volume(2_000) }),
            points: vec![],
        }];
        let collected_ticks = vec![col_tick(15, 30, 2, 71_050, 900, Exchange::Krx)];

        let nxt_disabled = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Nxt,
            day: day(),
            nxt_enabled: Some(false),
            now: at(15, 36, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert!(nxt_disabled.sessions.is_empty());

        let unknown_dir = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: None,
            now: at(15, 36, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &collected_ticks,
            live_sessions: &live_sessions,
        });
        assert_eq!(unknown_dir.sessions.len(), 2);
        assert_eq!(unknown_dir.sessions[0].outcome.map(|o| o.price), Some(71_100.0));
        assert_eq!(unknown_dir.sessions[1].kind, ExpectedSessionKind::NxtAfter);
        assert_eq!(unknown_dir.sessions[1].market, api::ViMarket::Nxt);
    }

    #[test]
    fn closing_backfill_sets_ended_at_to_first_krx_tick_or_1533_cap() {
        let collected_expected = vec![col_expected(15, 25, 0, 71_000, 1_000)];
        let with_fill = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &[col_tick(15, 30, 20, 71_150, 900, Exchange::Krx)],
            live_sessions: &[],
        });
        assert_eq!(with_fill.sessions.len(), 1);
        assert_eq!(with_fill.sessions[0].ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
        assert_eq!(
            with_fill.sessions[0].outcome,
            Some(ExpectedSessionOutcome { price: 71_150.0, qty: 900, t: UnixSeconds(at(15, 30, 20).unix()) })
        );

        let without_fill = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &[col_tick(16, 0, 0, 71_500, 100, Exchange::Krx)],
            live_sessions: &[],
        });
        assert_eq!(without_fill.sessions.len(), 1);
        assert_eq!(without_fill.sessions[0].ended_at, Some(UnixSeconds(at(15, 33, 0).unix())));
        assert_eq!(without_fill.sessions[0].outcome, None);

        let mid_tail = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 31, 0),
            collected_expected: &collected_expected,
            collected_vi: &[],
            collected_ticks: &[col_tick(15, 30, 20, 71_150, 900, Exchange::Krx)],
            live_sessions: &[],
        });
        assert_eq!(mid_tail.sessions.len(), 1);
        assert_eq!(mid_tail.sessions[0].ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
    }

    #[test]
    fn active_sessions_skip_tick_outcome_lookup() {
        let collected_expected = vec![col_expected(8, 35, 0, 70_400, 500)];
        let ctx = DayContext {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(8, 40, 0),
        };
        let prepared = prepare_sessions(ctx, &collected_expected, &[], &[], None);
        assert!(!sessions_need_tick_outcomes(&prepared, day(), at(8, 40, 0)));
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

    #[test]
    fn closing_tail_backfill_splits_on_first_krx_fill_and_caps_at_1533() {
        let split_expected = vec![
            col_expected(15, 30, 10, 71_100, 100),
            col_expected(15, 30, 20, 71_150, 150),
            col_expected(15, 30, 30, 71_200, 200),
        ];
        let split_ticks = vec![
            col_tick(15, 30, 5, 71_050, 300, Exchange::Nxt),
            col_tick(15, 30, 20, 71_150, 900, Exchange::Krx),
        ];
        let combined = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &split_expected,
            collected_vi: &[],
            collected_ticks: &split_ticks,
            live_sessions: &[],
        });
        let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session");
        let nxt_after = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session");
        assert_eq!(closing.points, vec![ExpectedPoint { t: UnixSeconds(at(15, 30, 10).unix()), price: 71_100.0, qty: 100 }]);
        assert_eq!(closing.ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
        assert_eq!(
            closing.outcome,
            Some(ExpectedSessionOutcome { price: 71_150.0, qty: 900, t: UnixSeconds(at(15, 30, 20).unix()) })
        );
        assert_eq!(
            nxt_after.points,
            vec![
                ExpectedPoint { t: UnixSeconds(at(15, 30, 20).unix()), price: 71_150.0, qty: 150 },
                ExpectedPoint { t: UnixSeconds(at(15, 30, 30).unix()), price: 71_200.0, qty: 200 },
            ]
        );

        let nxt_only = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Nxt,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &split_expected,
            collected_vi: &[],
            collected_ticks: &split_ticks,
            live_sessions: &[],
        });
        assert_eq!(nxt_only.sessions.len(), 1);
        assert_eq!(nxt_only.sessions[0].kind, ExpectedSessionKind::NxtAfter);
        assert_eq!(nxt_only.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 20).unix()), UnixSeconds(at(15, 30, 30).unix())]);

        let krx_only = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Krx,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &split_expected,
            collected_vi: &[],
            collected_ticks: &split_ticks,
            live_sessions: &[],
        });
        assert_eq!(krx_only.sessions.len(), 1);
        assert_eq!(krx_only.sessions[0].kind, ExpectedSessionKind::Closing);
        assert_eq!(krx_only.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);

        let capped = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &[
                col_expected(15, 30, 10, 71_100, 100),
                col_expected(15, 32, 59, 71_250, 180),
                col_expected(15, 33, 0, 71_300, 220),
            ],
            collected_vi: &[],
            collected_ticks: &[
                col_tick(15, 31, 0, 71_200, 100, Exchange::Nxt),
                col_tick(15, 35, 0, 71_400, 50, Exchange::Krx),
            ],
            live_sessions: &[],
        });
        let cap_closing = capped.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session at cap");
        let cap_nxt = capped.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session at cap");
        assert_eq!(cap_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix()), UnixSeconds(at(15, 32, 59).unix())]);
        assert_eq!(cap_closing.ended_at, Some(UnixSeconds(at(15, 33, 0).unix())));
        assert_eq!(cap_closing.outcome, None);
        assert_eq!(cap_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 33, 0).unix())]);

        let mid_tail = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 31, 0),
            collected_expected: &[col_expected(15, 30, 10, 71_100, 100)],
            collected_vi: &[],
            collected_ticks: &[],
            live_sessions: &[],
        });
        assert_eq!(mid_tail.sessions.len(), 1);
        assert_eq!(mid_tail.sessions[0].kind, ExpectedSessionKind::Closing);
        assert_eq!(mid_tail.sessions[0].ended_at, None);
        assert_eq!(mid_tail.sessions[0].outcome, None);

        let live_fill_only = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &[
                col_expected(15, 30, 10, 71_100, 100),
                col_expected(15, 30, 30, 71_200, 200),
            ],
            collected_vi: &[],
            collected_ticks: &[],
            live_sessions: &[BoardSession {
                key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
                vi: None,
                started_at: at(15, 20, 0),
                ended_at: Some(at(15, 30, 20)),
                ended_by_expiry: false,
                active: false,
                outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(71_150), qty: Volume(900) }),
                points: vec![],
            }],
        });
        let live_closing = live_fill_only.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("live Closing");
        let live_nxt = live_fill_only.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("live NxtAfter");
        assert_eq!(live_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);
        assert_eq!(live_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

        let earlier_collected = merge_day(MergeDayInput {
            code: code(SAMSUNG),
            venue: Venue::Combined,
            day: day(),
            nxt_enabled: Some(true),
            now: at(15, 35, 0),
            collected_expected: &[
                col_expected(15, 30, 5, 71_050, 80),
                col_expected(15, 30, 15, 71_120, 120),
            ],
            collected_vi: &[],
            collected_ticks: &[col_tick(15, 30, 10, 71_100, 700, Exchange::Krx)],
            live_sessions: &[BoardSession {
                key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
                vi: None,
                started_at: at(15, 20, 0),
                ended_at: Some(at(15, 30, 20)),
                ended_by_expiry: false,
                active: false,
                outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(71_150), qty: Volume(900) }),
                points: vec![],
            }],
        });
        let reconciled_closing = earlier_collected.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("reconciled Closing");
        let reconciled_nxt = earlier_collected.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("reconciled NxtAfter");
        assert_eq!(reconciled_closing.ended_at, Some(UnixSeconds(at(15, 30, 10).unix())));
        assert_eq!(reconciled_closing.outcome.map(|o| o.t), Some(UnixSeconds(at(15, 30, 10).unix())));
        assert_eq!(reconciled_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 5).unix())]);
        assert_eq!(reconciled_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 15).unix())]);
    }

    #[tokio::test]
    async fn shared_reads_route_splits_closing_tail_using_collected_krx_ticks() {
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
        let expected_path = flow_path(&shared_dir, date_str, "0H", SAMSUNG, "k1");
        let mut expected_writer = FlowWriter::open(&expected_path, FlowDescription::new("0H", SAMSUNG, date_str, "k1", &[20, 10, 13])).unwrap();
        expected_writer
            .append(&[
                FlowRow { recv_ms: at(15, 30, 10).unix() * 1000, values: vec![Some("153010".into()), Some("+71100".into()), Some("100".into())] },
                FlowRow { recv_ms: at(15, 30, 30).unix() * 1000, values: vec![Some("153030".into()), Some("+71200".into()), Some("200".into())] },
            ])
            .unwrap();
        let tick_path = flow_path(&shared_dir, date_str, "0B", SAMSUNG, "k1");
        let mut tick_writer = FlowWriter::open(&tick_path, FlowDescription::new("0B", SAMSUNG, date_str, "k1", &[20, 10, 15, 1313, 9081])).unwrap();
        tick_writer
            .append(&[
                FlowRow { recv_ms: at(15, 30, 5).unix() * 1000, values: vec![Some("153005".into()), Some("71050".into()), Some("+300".into()), None, Some("NXT".into())] },
                FlowRow { recv_ms: at(15, 30, 20).unix() * 1000, values: vec![Some("153020".into()), Some("71150".into()), Some("+900".into()), None, Some("KRX".into())] },
            ])
            .unwrap();

        let shared = SharedData::new();
        shared.enable(shared_dir.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let clock = Clock::fake(at(15, 35, 0));
        let paths = CollectorPaths::new(None, Some(shared_dir));
        let reads = Arc::new(CollectedReads::new(paths, None, shared, symbols, None, clock));
        let app = reads.routes().with_state(reads);

        let combined_res = app
            .clone()
            .oneshot(Request::get("/api/symbols/005930/expected-history?venue=combined&day=today").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(combined_res.status(), StatusCode::OK);
        let combined: ExpectedHistoryDay = serde_json::from_slice(&combined_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session");
        let nxt_after = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session");
        assert_eq!(closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);
        assert_eq!(closing.outcome.map(|o| o.t), Some(UnixSeconds(at(15, 30, 20).unix())));
        assert_eq!(nxt_after.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

        let nxt_res = app
            .oneshot(Request::get("/api/symbols/005930/expected-history?venue=nxt&day=today").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(nxt_res.status(), StatusCode::OK);
        let nxt_body: ExpectedHistoryDay = serde_json::from_slice(&nxt_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(nxt_body.sessions.len(), 1);
        assert_eq!(nxt_body.sessions[0].kind, ExpectedSessionKind::NxtAfter);
        assert_eq!(nxt_body.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);
    }
}
