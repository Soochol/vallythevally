use axum::response::{IntoResponse, Response};
use domain::{KstDate, KstTime, Period};

use super::Observation;
use super::minute::{
    CONFIRM_MARGIN_SECS, CURRENT_CACHE_BUCKET_SECS, ClosedEditionVersion, KRX_CONTINUOUS_END_MINUTE, KRX_OPEN_MINUTE, KRX_SESSION_END_MINUTE, MinuteCacheKey, MinuteContext,
    QuoteCacheVersion, bucket_end_minute, has_bar_waiting_for_quote_watermark, today_midnight_unix,
};
use super::period::MinutePeriod;
use super::shared::SnapshotId;
use super::summary::{CollectionBasis, CollectionId};
use crate::api::{LiveCadence, LiveToken, MinuteBarMode, MinuteSession, ScreenPeriod, ScreenerResult, UnixSeconds};
use crate::http::ApiFailure;
use crate::shared_data::MicroLiveVersion;

pub(super) const SNAPSHOT_PERIOD_SECS: i64 = 30;
pub(super) const MICRO_LIVE_PERIOD_SECS: i64 = 5;
pub(super) const SNAPSHOT_POLL_SLACK_SECS: i64 = 1;
pub(super) const SNAPSHOT_RETRY_BACKOFF_SECS: i64 = 2;
pub(super) const LOCAL_COLLECT_INTERVAL_SECS: i64 = 60;

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

pub(super) enum LiveFailure {
    Api(ApiFailure),
}

impl From<ApiFailure> for LiveFailure {
    fn from(failure: ApiFailure) -> Self {
        LiveFailure::Api(failure)
    }
}

impl From<super::store::StoreError> for LiveFailure {
    fn from(error: super::store::StoreError) -> Self {
        LiveFailure::Api(error.into())
    }
}

impl From<super::rules::Invalid> for LiveFailure {
    fn from(invalid: super::rules::Invalid) -> Self {
        LiveFailure::Api(invalid.into())
    }
}

impl IntoResponse for LiveFailure {
    fn into_response(self) -> Response {
        match self {
            LiveFailure::Api(failure) => failure.into_response(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum QuoteVersion {
    Shared(SnapshotId),
    Local(Option<CollectionId>),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) struct DataVersion {
    pub generation: u64,
    pub update_epoch: u64,
    pub today: KstDate,
    pub observation: Observation,
    pub quote_source: QuoteVersion,
    pub minute_basis: Option<MinuteCacheKey>,
    pub micro_live: Option<MicroLiveVersion>,
    pub daily_micro_stamp: u64,
}

impl DataVersion {
    pub(super) fn new(
        basis: CollectionBasis,
        today: KstDate,
        observation: Observation,
        quote_source: QuoteVersion,
        minute_basis: Option<MinuteCacheKey>,
        micro_live: Option<MicroLiveVersion>,
        daily_micro_stamp: u64,
    ) -> Self {
        DataVersion {
            generation: basis.generation,
            update_epoch: basis.update_epoch,
            today,
            observation,
            quote_source,
            minute_basis,
            micro_live,
            daily_micro_stamp,
        }
    }

    pub(super) fn for_shared(
        basis: CollectionBasis,
        today: KstDate,
        observation: Observation,
        snapshot: SnapshotId,
        minute_basis: Option<MinuteCacheKey>,
        micro_live: Option<MicroLiveVersion>,
        daily_micro_stamp: u64,
    ) -> Self {
        Self::new(basis, today, observation, QuoteVersion::Shared(snapshot), minute_basis, micro_live, daily_micro_stamp)
    }

    pub(super) fn for_local(
        basis: CollectionBasis,
        today: KstDate,
        observation: Observation,
        batch_id: Option<CollectionId>,
        micro_live: Option<MicroLiveVersion>,
    ) -> Self {
        Self::new(basis, today, observation, QuoteVersion::Local(batch_id), None, micro_live, 0)
    }

    pub(super) fn shared_snapshot(&self) -> Option<SnapshotId> {
        match self.quote_source {
            QuoteVersion::Shared(id) => Some(id),
            QuoteVersion::Local(_) => None,
        }
    }

    pub(super) fn without_micro(&self) -> Self {
        let mut next = self.clone();
        next.micro_live = None;
        next.daily_micro_stamp = 0;
        next
    }

    pub(super) fn fingerprint(&self) -> u64 {
        let mut h = Hasher::new();
        h.bytes(b"screener-live-data-v1");
        h.u64(self.generation);
        h.u64(self.update_epoch);
        h.date(self.today);
        match self.observation {
            Observation::Current => h.u8(0),
            Observation::PreviousOnly(day) => {
                h.u8(1);
                h.date(day);
            }
            Observation::Unresolved => h.u8(2),
        }
        match self.quote_source {
            QuoteVersion::Shared(id) => {
                h.u8(0);
                h.date(id.observation_day());
                h.i64(id.as_of());
                h.i64(id.written_at());
            }
            QuoteVersion::Local(id) => {
                h.u8(1);
                h.opt_u64(id.map(CollectionId::raw));
            }
        }
        match &self.minute_basis {
            None => h.u8(0),
            Some(MinuteCacheKey::Confirmed { periods, live_day, live_generation, quote_version }) => {
                h.u8(1);
                h.u64(periods.len() as u64);
                for item in periods {
                    h.u8(screen_period_tag(item.period));
                    h.i64(item.bar_start);
                    h.u8(u8::from(item.confirmed));
                    hash_closed_version(&mut h, &item.closed_version);
                }
                match live_day {
                    None => h.u8(0),
                    Some(day) => {
                        h.u8(1);
                        h.date(*day);
                    }
                }
                h.opt_u64(*live_generation);
                hash_quote_cache_version(&mut h, quote_version.as_ref());
            }
            Some(MinuteCacheKey::Current { time_bucket, book_day, live_generation, closed_versions, quote_version }) => {
                h.u8(2);
                h.i64(*time_bucket);
                match book_day {
                    None => h.u8(0),
                    Some(day) => {
                        h.u8(1);
                        h.date(*day);
                    }
                }
                h.opt_u64(*live_generation);
                h.u64(closed_versions.len() as u64);
                for (period, version) in closed_versions {
                    h.u8(screen_period_tag(*period));
                    hash_closed_version(&mut h, version);
                }
                hash_quote_cache_version(&mut h, quote_version.as_ref());
            }
        }
        match self.micro_live {
            None => h.u8(0),
            Some(v) => {
                h.u8(1);
                h.u32(v.date);
                h.i64(v.updated_at_ms);
                h.u64(v.fingerprint);
            }
        }
        h.u64(self.daily_micro_stamp);
        h.finish()
    }
}

fn hash_closed_version(h: &mut Hasher, version: &ClosedEditionVersion) {
    h.u64(version.days.len() as u64);
    for stamp in &version.days {
        h.date(stamp.date);
        h.i64(stamp.written_at);
        h.u32(stamp.stock_count);
        h.u32(stamp.bar_count);
    }
}

fn hash_quote_cache_version(h: &mut Hasher, version: Option<&QuoteCacheVersion>) {
    match version {
        None => h.u8(0),
        Some(qv) => {
            h.u8(1);
            h.opt_u32(qv.watermark_minute.map(u32::from));
            h.opt_u64(qv.live_generation);
            h.u64(qv.closed_versions.len() as u64);
            for (period, closed) in &qv.closed_versions {
                h.u8(screen_period_tag(*period));
                hash_closed_version(h, closed);
            }
        }
    }
}

fn screen_period_tag(period: ScreenPeriod) -> u8 {
    match period {
        ScreenPeriod::M1 => 1,
        ScreenPeriod::M3 => 2,
        ScreenPeriod::M5 => 3,
        ScreenPeriod::M10 => 4,
        ScreenPeriod::M15 => 5,
        ScreenPeriod::M30 => 6,
        ScreenPeriod::M60 => 7,
        ScreenPeriod::Day => 8,
        ScreenPeriod::Week => 9,
        ScreenPeriod::Month => 10,
    }
}

fn minute_session_tag(session: MinuteSession) -> u8 {
    match session {
        MinuteSession::PreOpen => 1,
        MinuteSession::Open => 2,
        MinuteSession::ClosingAuction => 3,
        MinuteSession::Closed => 4,
        MinuteSession::Holiday => 5,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ParsedToken {
    pub data: u64,
    pub rows: u64,
}

pub(super) fn format_token(data: u64, rows: u64) -> LiveToken {
    LiveToken(format!("{data:016x}.{rows:016x}"))
}

pub(super) fn parse_token(token: &LiveToken) -> Option<ParsedToken> {
    let (data_hex, rows_hex) = token.0.split_once('.')?;
    if data_hex.len() != 16 || rows_hex.len() != 16 {
        return None;
    }
    let data = u64::from_str_radix(data_hex, 16).ok()?;
    let rows = u64::from_str_radix(rows_hex, 16).ok()?;
    Some(ParsedToken { data, rows })
}

pub(super) fn rows_fingerprint(result: &ScreenerResult) -> u64 {
    let mut h = Hasher::new();
    h.bytes(b"screener-live-rows-v1");
    h.date(result.as_of.0);
    h.u32(result.universe);
    h.u32(result.missing_summary);
    h.u32(result.excluded.listed_too_short);
    h.u32(result.excluded.history_short);
    h.u32(result.excluded.unconfirmed);
    h.u32(result.excluded.minute_uncovered);
    match &result.minute_basis {
        None => h.u8(0),
        Some(basis) => {
            h.u8(1);
            h.u8(minute_session_tag(basis.session));
            h.u64(basis.periods.len() as u64);
            for item in &basis.periods {
                h.u8(screen_period_tag(item.period));
                h.i64(item.bar_start.0);
                h.u8(u8::from(item.confirmed));
            }
            h.opt_i64(basis.quote_watermark.map(|ts| ts.0));
        }
    }
    h.u64(result.rows.len() as u64);
    for row in &result.rows {
        h.str(&row.symbol.0);
        h.str(&row.name);
        h.u64(row.close.to_bits());
        h.opt_u64(row.change_rate.map(f64::to_bits));
        h.date(row.matched_date.0);
        h.opt_i64(row.matched_at.map(|ts| ts.0));
        h.date(row.latest_bar_date.0);
        h.u8(u8::from(row.provisional));
        h.opt_u64(row.traded_million_won);
        h.opt_i64(row.program_net_million_won);
        h.opt_i64(row.whale_net_million_won);
        h.opt_u32(row.vi_count);
        h.u64(row.ranks.len() as u64);
        for (by, rank) in &row.ranks {
            h.u8(*by as u8);
            h.u32(*rank);
        }
        if !row.matched_conditions.is_empty() {
            h.u64(row.matched_conditions.len() as u64);
            for &condition in &row.matched_conditions {
                h.u32(condition);
            }
        }
        if !row.signals.is_empty() {
            h.u64(row.signals.len() as u64);
            for signal in &row.signals {
                h.str(&signal.name);
                h.u8(screen_period_tag(signal.period));
                h.date(signal.date.0);
                h.opt_i64(signal.at.map(|ts| ts.0));
            }
        }
    }
    h.finish()
}

pub(super) fn data_token(data: u64, code: Option<&str>) -> u64 {
    let Some(code) = code else { return data };
    let mut h = Hasher::new();
    h.u64(data);
    h.str(code);
    h.finish()
}

pub(super) fn is_market_closed(observation: Observation, now: KstTime) -> bool {
    matches!(observation, Observation::PreviousOnly(_)) || Period::Day.bucket(now).is_confirmed_at(now)
}

fn next_period_confirm_unix(today: KstDate, period: MinutePeriod, now: KstTime) -> Option<i64> {
    let midnight = today_midnight_unix(today);
    let step = i64::from(period.step());
    let first_confirm = midnight + (i64::from(KRX_OPEN_MINUTE) + step) * 60 + CONFIRM_MARGIN_SECS;
    if now.unix() < first_confirm {
        return Some(first_confirm);
    }
    let close_confirm = midnight + i64::from(KRX_SESSION_END_MINUTE) * 60 + CONFIRM_MARGIN_SECS;
    if now.unix() >= close_confirm {
        return None;
    }
    let k = (now.unix() - first_confirm) / (step * 60) + 1;
    let next_start = i64::from(KRX_OPEN_MINUTE) + k * step;
    if next_start <= i64::from(KRX_CONTINUOUS_END_MINUTE) {
        let end_min = bucket_end_minute(next_start as u16, period);
        Some(midnight + i64::from(end_min) * 60 + CONFIRM_MARGIN_SECS)
    } else {
        Some(close_confirm)
    }
}

fn next_minute_confirm_unix(minute: &MinuteContext, now: KstTime) -> Option<i64> {
    if minute.session == MinuteSession::Holiday {
        return None;
    }
    if has_bar_waiting_for_quote_watermark(minute) {
        return Some(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
    }
    minute
        .basis
        .periods
        .iter()
        .filter_map(|item| MinutePeriod::of(item.period))
        .filter_map(|period| next_period_confirm_unix(minute.today, period, now))
        .min()
        .map(|at| at.max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS))
}

pub(super) fn schedule_shared(
    observation: Observation,
    now: KstTime,
    snapshot: SnapshotId,
    micro_live: Option<MicroLiveVersion>,
    uses_micro_conditions: bool,
    minute: Option<&MinuteContext>,
    has_calendar_conditions: bool,
) -> (LiveCadence, Option<UnixSeconds>) {
    if is_market_closed(observation, now) {
        return (LiveCadence::Closed, None);
    }
    let snapshot_next = (snapshot.as_of() + SNAPSHOT_PERIOD_SECS + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
    let micro_next = uses_micro_conditions.then_some(micro_live).flatten().map(|live| {
        let micro_at = live.updated_at_ms.div_euclid(1_000);
        (micro_at + MICRO_LIVE_PERIOD_SECS + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS)
    });
    if let Some(minute_ctx) = minute {
        match minute_ctx.mode {
            MinuteBarMode::Current => match minute_ctx.session {
                MinuteSession::Open | MinuteSession::ClosingAuction => {
                    let bucket = now.unix().div_euclid(CURRENT_CACHE_BUCKET_SECS);
                    let minute_next = ((bucket + 1) * CURRENT_CACHE_BUCKET_SECS + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
                    let mut next = minute_next;
                    if has_calendar_conditions {
                        next = next.min(snapshot_next);
                    }
                    if let Some(m) = micro_next {
                        next = next.min(m);
                    }
                    return (LiveCadence::MinuteCurrent, Some(UnixSeconds(next)));
                }
                MinuteSession::PreOpen => {
                    let open_next = (today_midnight_unix(minute_ctx.today) + i64::from(KRX_OPEN_MINUTE) * 60 + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
                    if has_calendar_conditions || micro_next.is_some() {
                        let next = micro_next.map_or(snapshot_next, |m| snapshot_next.min(m)).min(open_next);
                        let cadence = if micro_next.is_some() { LiveCadence::MicroLive } else { LiveCadence::Snapshot };
                        return (cadence, Some(UnixSeconds(next)));
                    }
                    return (LiveCadence::MinuteCurrent, Some(UnixSeconds(open_next)));
                }
                MinuteSession::Closed | MinuteSession::Holiday => {
                    let close_confirm = today_midnight_unix(minute_ctx.today) + i64::from(KRX_SESSION_END_MINUTE) * 60 + CONFIRM_MARGIN_SECS;
                    if minute_ctx.session == MinuteSession::Closed && now.unix() < close_confirm {
                        let next = close_confirm.max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
                        let next = if has_calendar_conditions { next.min(snapshot_next) } else { next };
                        let next = micro_next.map_or(next, |m| next.min(m));
                        return (LiveCadence::MinuteCurrent, Some(UnixSeconds(next)));
                    }
                    if !has_calendar_conditions && !uses_micro_conditions {
                        return (LiveCadence::Closed, None);
                    }
                }
            },
            MinuteBarMode::Confirmed => {
                if let Some(minute_next) = next_minute_confirm_unix(minute_ctx, now) {
                    if has_calendar_conditions || micro_next.is_some() {
                        let next = micro_next.map_or(snapshot_next, |m| snapshot_next.min(m)).min(minute_next);
                        let cadence = if micro_next.is_some_and(|m| m <= minute_next) { LiveCadence::MicroLive } else { LiveCadence::MinuteConfirmed };
                        return (cadence, Some(UnixSeconds(next)));
                    }
                    return (LiveCadence::MinuteConfirmed, Some(UnixSeconds(minute_next)));
                }
                if !has_calendar_conditions && !uses_micro_conditions {
                    return (LiveCadence::Closed, None);
                }
            }
        }
    }
    if let Some(m_next) = micro_next {
        return (LiveCadence::MicroLive, Some(UnixSeconds(snapshot_next.min(m_next))));
    }
    (LiveCadence::Snapshot, Some(UnixSeconds(snapshot_next)))
}

pub(super) fn schedule_local(observation: Observation, now: KstTime, completed_at: KstTime) -> (LiveCadence, Option<UnixSeconds>) {
    if is_market_closed(observation, now) {
        return (LiveCadence::Closed, None);
    }
    let next = (completed_at.unix() + LOCAL_COLLECT_INTERVAL_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
    (LiveCadence::LocalCollect, Some(UnixSeconds(next)))
}

struct Hasher(u64);

impl Hasher {
    fn new() -> Self {
        Hasher(FNV_OFFSET)
    }

    fn bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }

    fn u8(&mut self, value: u8) {
        self.bytes(&[value]);
    }

    fn u32(&mut self, value: u32) {
        self.bytes(&value.to_le_bytes());
    }

    fn u64(&mut self, value: u64) {
        self.bytes(&value.to_le_bytes());
    }

    fn i64(&mut self, value: i64) {
        self.bytes(&value.to_le_bytes());
    }

    fn str(&mut self, value: &str) {
        self.u64(value.len() as u64);
        self.bytes(value.as_bytes());
    }

    fn date(&mut self, value: KstDate) {
        self.str(&value.yyyymmdd());
    }

    fn opt_u32(&mut self, value: Option<u32>) {
        match value {
            None => self.u8(0),
            Some(v) => {
                self.u8(1);
                self.u32(v);
            }
        }
    }

    fn opt_u64(&mut self, value: Option<u64>) {
        match value {
            None => self.u8(0),
            Some(v) => {
                self.u8(1);
                self.u64(v);
            }
        }
    }

    fn opt_i64(&mut self, value: Option<i64>) {
        match value {
            None => self.u8(0),
            Some(v) => {
                self.u8(1);
                self.i64(v);
            }
        }
    }

    fn finish(self) -> u64 {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::api::{KstDate as ApiKstDate, ScreenRankBy, ScreenerExcluded, ScreenerRow, SymbolCode};
    use crate::clock::kst;

    fn sample_date() -> KstDate {
        KstDate::new(2026, 11, 6).unwrap()
    }

    fn sample_result(close: f64) -> ScreenerResult {
        ScreenerResult {
            as_of: ApiKstDate(sample_date()),
            collection_started_at: UnixSeconds(100),
            collection_completed_at: UnixSeconds(105),
            missing_summary: 0,
            universe: 10,
            excluded: ScreenerExcluded { listed_too_short: 0, history_short: 0, unconfirmed: 0, minute_uncovered: 0 },
            minute_basis: None,
            rows: vec![ScreenerRow {
                symbol: SymbolCode("005930".into()),
                name: "삼성전자".into(),
                close,
                change_rate: Some(1.25),
                matched_date: ApiKstDate(sample_date()),
                matched_at: None,
                latest_bar_date: ApiKstDate(sample_date()),
                provisional: true,
                traded_million_won: Some(500),
                program_net_million_won: None,
                whale_net_million_won: None,
                vi_count: None,
                ranks: Default::default(),
                signals: Vec::new(),
                matched_conditions: Vec::new(),
            }],
        }
    }

    #[test]
    fn token_round_trips_and_rejects_malformed_input() {
        let token = format_token(0x0123_4567_89ab_cdef, 0xfedc_ba98_7654_3210);
        assert_eq!(token.0, "0123456789abcdef.fedcba9876543210");
        assert_eq!(parse_token(&token), Some(ParsedToken { data: 0x0123_4567_89ab_cdef, rows: 0xfedc_ba98_7654_3210 }));
        for bad in ["", "short.token", "0123456789abcdef", "0123456789abcdef.0123456789abcdeg", "0123456789abcdef.0123456789abcdef.extra"] {
            assert_eq!(parse_token(&LiveToken(bad.into())), None, "{bad}");
        }
    }

    #[test]
    fn rows_fingerprint_detects_a_rank_change_alone() {
        let ranked = |place: u32| {
            let mut result = sample_result(70_000.0);
            result.rows[0].ranks.insert(ScreenRankBy::Volume, place);
            result
        };
        assert_eq!(rows_fingerprint(&ranked(1)), rows_fingerprint(&ranked(1)));
        assert_ne!(rows_fingerprint(&ranked(1)), rows_fingerprint(&ranked(2)));
        assert_ne!(rows_fingerprint(&ranked(1)), rows_fingerprint(&sample_result(70_000.0)));
    }

    #[test]
    fn rows_fingerprint_detects_a_signal_date_change_alone() {
        let signalled = |day: KstDate| {
            let mut result = sample_result(70_000.0);
            result.rows[0].signals.push(crate::api::ScreenerSignal { name: "up".into(), period: ScreenPeriod::Day, date: ApiKstDate(day), at: None });
            result
        };
        let later = sample_date().add_days(1);
        assert_eq!(rows_fingerprint(&signalled(later)), rows_fingerprint(&signalled(later)));
        assert_ne!(rows_fingerprint(&signalled(later)), rows_fingerprint(&signalled(sample_date())));
        assert_ne!(rows_fingerprint(&signalled(later)), rows_fingerprint(&sample_result(70_000.0)));
    }

    #[test]
    fn rows_fingerprint_ignores_collection_timestamps_and_detects_value_changes() {
        let mut same = sample_result(70_000.0);
        same.collection_started_at = UnixSeconds(999);
        same.collection_completed_at = UnixSeconds(1_000);
        assert_eq!(rows_fingerprint(&sample_result(70_000.0)), rows_fingerprint(&same));
        assert_ne!(rows_fingerprint(&sample_result(70_000.0)), rows_fingerprint(&sample_result(70_100.0)));
    }

    #[test]
    fn schedule_shared_follows_snapshot_cadence_and_stops_when_closed() {
        let day = sample_date();
        let now = kst(day, 10, 0, 10);
        let snap = SnapshotId::for_test(day, kst(day, 10, 0, 0).unix(), kst(day, 10, 0, 1).unix());
        let (cadence, next) = schedule_shared(Observation::Current, now, snap, None, false, None, true);
        assert_eq!(cadence, LiveCadence::Snapshot);
        assert_eq!(next, Some(UnixSeconds(kst(day, 10, 0, 31).unix())));

        let late_now = kst(day, 10, 0, 40);
        let (_, late_next) = schedule_shared(Observation::Current, late_now, snap, None, false, None, true);
        assert_eq!(late_next, Some(UnixSeconds(late_now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS)));

        let closed_now = kst(day, 20, 30, 0);
        assert_eq!(schedule_shared(Observation::Current, closed_now, snap, None, false, None, true), (LiveCadence::Closed, None));
        assert_eq!(schedule_shared(Observation::PreviousOnly(day), now, snap, None, false, None, true), (LiveCadence::Closed, None));
    }

    #[test]
    fn data_version_and_rows_fingerprint_reflect_minute_basis_and_matched_at() {
        use super::super::minute::ConfirmedPeriodKey;
        use crate::shared_data::minute_closed::ClosedDayStamp;

        let day = sample_date();
        let snap = SnapshotId::for_test(day, kst(day, 10, 0, 0).unix(), kst(day, 10, 0, 1).unix());
        let basis = CollectionBasis { generation: 1, update_epoch: 1 };
        let empty_ver = ClosedEditionVersion::default();
        let sealed_ver = ClosedEditionVersion {
            days: vec![ClosedDayStamp { date: day, written_at: 100, stock_count: 1, bar_count: 1 }],
        };
        let confirmed_key = |bar_start: i64, confirmed: bool, closed_version: ClosedEditionVersion, live_generation: Option<u64>| {
            MinuteCacheKey::Confirmed {
                periods: vec![ConfirmedPeriodKey { period: ScreenPeriod::M5, bar_start, confirmed, closed_version }],
                live_day: Some(day),
                live_generation,
                quote_version: None,
            }
        };
        let v_bar1 = DataVersion::for_shared(basis, day, Observation::Current, snap, Some(confirmed_key(kst(day, 9, 55, 0).unix(), true, empty_ver.clone(), Some(1))), None, 0);
        let v_bar2 = DataVersion::for_shared(basis, day, Observation::Current, snap, Some(confirmed_key(kst(day, 10, 0, 0).unix(), true, empty_ver.clone(), Some(1))), None, 0);
        let v_unconfirmed = DataVersion::for_shared(basis, day, Observation::Current, snap, Some(confirmed_key(kst(day, 9, 55, 0).unix(), false, empty_ver.clone(), Some(1))), None, 0);
        let v_gen2 = DataVersion::for_shared(basis, day, Observation::Current, snap, Some(confirmed_key(kst(day, 9, 55, 0).unix(), true, empty_ver.clone(), Some(2))), None, 0);
        let v_sealed = DataVersion::for_shared(basis, day, Observation::Current, snap, Some(confirmed_key(kst(day, 9, 55, 0).unix(), true, sealed_ver, Some(1))), None, 0);
        assert_ne!(v_bar1.fingerprint(), v_bar2.fingerprint());
        assert_ne!(v_bar1.fingerprint(), v_unconfirmed.fingerprint());
        assert_ne!(v_bar1.fingerprint(), v_gen2.fingerprint());
        assert_ne!(v_bar1.fingerprint(), v_sealed.fingerprint());

        let v_cur1 = DataVersion::for_shared(
            basis,
            day,
            Observation::Current,
            snap,
            Some(MinuteCacheKey::Current { time_bucket: 100, book_day: Some(day), live_generation: Some(1), closed_versions: vec![], quote_version: None }),
            None,
            0,
        );
        let v_cur2 = DataVersion::for_shared(
            basis,
            day,
            Observation::Current,
            snap,
            Some(MinuteCacheKey::Current { time_bucket: 101, book_day: Some(day), live_generation: Some(1), closed_versions: vec![], quote_version: None }),
            None,
            0,
        );
        assert_ne!(v_cur1.fingerprint(), v_cur2.fingerprint());
        assert_ne!(v_bar1.fingerprint(), v_cur1.fingerprint());

        let mut r1 = sample_result(70_000.0);
        r1.rows[0].matched_at = Some(UnixSeconds(kst(day, 9, 55, 0).unix()));
        let mut r2 = r1.clone();
        r2.rows[0].matched_at = Some(UnixSeconds(kst(day, 10, 0, 0).unix()));
        assert_ne!(rows_fingerprint(&r1), rows_fingerprint(&r2));

        let mut r3 = r1.clone();
        r3.minute_basis = Some(crate::api::ScreenerMinuteBasis {
            session: MinuteSession::Open,
            periods: vec![crate::api::MinutePeriodBasis { period: ScreenPeriod::M5, bar_start: UnixSeconds(kst(day, 9, 55, 0).unix()), confirmed: true }],
            quote_watermark: None,
        });
        assert_ne!(rows_fingerprint(&r1), rows_fingerprint(&r3));
    }

    #[test]
    fn schedule_shared_handles_minute_confirmed_and_current_cadences() {
        use super::super::minute::KrxMinuteSnapshot;
        use std::collections::HashMap;

        let day = sample_date();
        let snap = SnapshotId::for_test(day, kst(day, 10, 0, 0).unix(), kst(day, 10, 0, 1).unix());
        let make_ctx = |mode: MinuteBarMode, session: MinuteSession, now: KstTime| MinuteContext {
            session,
            mode,
            now,
            today: day,
            live: KrxMinuteSnapshot { day: Some(day), generation: 1, latest_sec: Some(10 * 3600), stocks: Arc::new(HashMap::new()) },
            closed: Vec::new(),
            requires_quotes: false,
            quote_live: None,
            closed_quotes: Vec::new(),
            basis: crate::api::ScreenerMinuteBasis {
                session,
                periods: vec![crate::api::MinutePeriodBasis { period: ScreenPeriod::M5, bar_start: UnixSeconds(kst(day, 9, 55, 0).unix()), confirmed: mode == MinuteBarMode::Confirmed }],
                quote_watermark: None,
            },
        };

        let now_open = kst(day, 10, 0, 15);
        let confirmed_ctx = make_ctx(MinuteBarMode::Confirmed, MinuteSession::Open, now_open);
        assert_eq!(
            schedule_shared(Observation::Current, now_open, snap, None, false, Some(&confirmed_ctx), false),
            (LiveCadence::MinuteConfirmed, Some(UnixSeconds(kst(day, 10, 5, 10).unix())))
        );
        assert_eq!(
            schedule_shared(Observation::Current, now_open, snap, None, false, Some(&confirmed_ctx), true),
            (LiveCadence::MinuteConfirmed, Some(UnixSeconds(kst(day, 10, 0, 31).unix())))
        );

        let current_ctx = make_ctx(MinuteBarMode::Current, MinuteSession::Open, now_open);
        assert_eq!(
            schedule_shared(Observation::Current, now_open, snap, None, false, Some(&current_ctx), false),
            (LiveCadence::MinuteCurrent, Some(UnixSeconds(kst(day, 10, 0, 21).unix())))
        );

        let after_krx_close = kst(day, 15, 32, 0);
        let closed_min_ctx = make_ctx(MinuteBarMode::Confirmed, MinuteSession::Closed, after_krx_close);
        assert_eq!(
            schedule_shared(Observation::Current, after_krx_close, snap, None, false, Some(&closed_min_ctx), false),
            (LiveCadence::Closed, None)
        );
    }
}
