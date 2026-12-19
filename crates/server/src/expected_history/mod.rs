#[cfg(test)]
mod tests;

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
        let ctx = DayContext { code: stock, venue, day, nxt_enabled, now };
        let live_venue = if venue == Venue::Nxt && nxt_enabled.unwrap_or(true) && now.kst_time_of_day() >= closing_tail_bounds().0 {
            Venue::Combined
        } else {
            venue
        };

        let paths = st.collector_paths();
        let collected = st.services().collected;
        let expected_fut = collected.expected_day(paths.clone(), stock, day, &date_str, None, now);
        let vi_fut = collected.vi_day(paths.clone(), stock, day, &date_str, None, now);
        let live_fut = async {
            match st.live_expected_history() {
                Some(hub) if day == now.kst_date() => live_sessions_from(hub, stock, live_venue, day).await,
                _ => Vec::new(),
            }
        };
        let (expected_res, vi_res, live_sessions) = tokio::join!(expected_fut, vi_fut, live_fut);
        let expected_slice = expected_res.map_err(|e| internal_error("예상체결 수집 이력을 읽지 못했습니다", e))?;
        let vi_slice = vi_res.map_err(|e| internal_error("VI 수집 이력을 읽지 못했습니다", e))?;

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

fn closing_tail_window(day: KstDate) -> (KstTime, KstTime) {
    let (start, end) = closing_tail_bounds();
    (KstTime::from_kst_civil(day, start), KstTime::from_kst_civil(day, end))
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
    let (tail_start, tail_end) = closing_tail_window(day);
    first_tick_outcome(collected_ticks, day, tail_start, Some(tail_end), ViMarket::Krx)
        .map(|outcome| KstTime::from_unix(outcome.t.0))
}

fn live_krx_closing_fill(live_sessions: &[BoardSession], code: StockCode, day: KstDate) -> Option<KstTime> {
    let target = ExpectedSessionKey::CallAuction { code, market: ViMarket::Krx, day, kind: CallAuctionKind::Closing };
    let (tail_start, tail_end) = closing_tail_window(day);
    live_sessions
        .iter()
        .filter(|session| session.key == target)
        .filter_map(|session| {
            let fill = session.outcome?.t;
            let valid = session.ended_at.is_none_or(|ended_at| fill >= ended_at) && fill >= tail_start && fill < tail_end;
            valid.then_some(fill)
        })
        .min()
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
    let live_closing_fill = live_krx_closing_fill(live_sessions, ctx.code, ctx.day);
    let closing_fill = match (krx_close_fill, live_closing_fill) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    ingest_collected_expected(&mut sessions, ctx, markets, allow_nxt_after, collected_expected, closing_fill);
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
    closing_fill: Option<KstTime>,
) {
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
    let (closing_window_end, _) = closing_tail_window(day);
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
    let (closing_window_end, closing_hard_end) = closing_tail_window(day);
    for session in sessions.values_mut() {
        let is_closing = matches!(session.key, ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. });
        let ended_at = match session.ended_at {
            Some(ended_at) => ended_at,
            None if is_closing && now >= closing_window_end => closing_hard_end,
            None => continue,
        };
        if session.next_vi_start.is_some_and(|next| ended_at >= next) {
            continue;
        }
        let search_from = match session.key {
            ExpectedSessionKey::CallAuction { kind, .. } => KstTime::from_kst_civil(day, kind.window().1),
            ExpectedSessionKey::Vi { .. } => ended_at,
        };
        let search_before = if is_closing {
            Some(session.next_vi_start.map_or(closing_hard_end, |next| next.min(closing_hard_end)))
        } else {
            session.next_vi_start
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
