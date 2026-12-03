use std::sync::Arc;

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use domain::{KstDate, KstTime, Period};

use super::Observation;
use super::shared::SnapshotId;
use super::summary::CollectionId;
use crate::api::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LiveCadence, LiveToken, ScreenerResult, UnixSeconds};
use crate::http::ApiFailure;
use crate::shared_data::MicroLiveVersion;

pub(super) const SNAPSHOT_PERIOD_SECS: i64 = 30;
pub(super) const MICRO_LIVE_PERIOD_SECS: i64 = 5;
pub(super) const SNAPSHOT_POLL_SLACK_SECS: i64 = 1;
pub(super) const SNAPSHOT_RETRY_BACKOFF_SECS: i64 = 2;
pub(super) const LOCAL_COLLECT_INTERVAL_SECS: i64 = 60;

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveOutcomeKind {
    Unchanged,
    Judged,
    Shared,
    Rejected,
}

pub(crate) trait LiveAdmit: Send + Sync {
    fn admit_screen(&self, screen_hash: u64, now: i64) -> Result<(), i64>;
    fn admit_judge(&self, now: i64) -> Result<(), i64>;
    fn record(&self, outcome: LiveOutcomeKind);
}

#[derive(Clone)]
pub(crate) struct LiveGuard(pub(crate) Arc<dyn LiveAdmit>);

pub(super) enum LiveFailure {
    Api(ApiFailure),
    TooMany { now: i64, retry_at: i64, message: &'static str },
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
            LiveFailure::TooMany { now, retry_at, message } => {
                let body = ApiError {
                    error: ApiErrorBody {
                        code: ApiErrorCode::KiwoomUnavailable,
                        message: message.to_owned(),
                        reason: Some(ApiErrorReason::RateLimited),
                        retry_at: Some(UnixSeconds(retry_at)),
                        manual_action_required: false,
                    },
                };
                let mut response = (StatusCode::TOO_MANY_REQUESTS, Json(body)).into_response();
                let wait = (retry_at - now).max(1);
                if let Ok(value) = HeaderValue::from_str(&wait.to_string()) {
                    response.headers_mut().insert(header::RETRY_AFTER, value);
                }
                response
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum QuoteVersion {
    Shared(SnapshotId),
    Local(Option<CollectionId>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct DataVersion {
    pub generation: u64,
    pub update_epoch: u64,
    pub today: KstDate,
    pub observation: Observation,
    pub quote_source: QuoteVersion,
    pub micro_live: Option<MicroLiveVersion>,
    pub daily_micro_stamp: u64,
}

impl DataVersion {
    pub(super) fn new(
        generation: u64,
        update_epoch: u64,
        today: KstDate,
        observation: Observation,
        quote_source: QuoteVersion,
        micro_live: Option<MicroLiveVersion>,
        daily_micro_stamp: u64,
    ) -> Self {
        DataVersion {
            generation,
            update_epoch,
            today,
            observation,
            quote_source,
            micro_live,
            daily_micro_stamp,
        }
    }

    pub(super) fn for_shared(
        generation: u64,
        update_epoch: u64,
        today: KstDate,
        observation: Observation,
        snapshot: SnapshotId,
        micro_live: Option<MicroLiveVersion>,
        daily_micro_stamp: u64,
    ) -> Self {
        Self::new(generation, update_epoch, today, observation, QuoteVersion::Shared(snapshot), micro_live, daily_micro_stamp)
    }

    pub(super) fn for_local(
        generation: u64,
        update_epoch: u64,
        today: KstDate,
        observation: Observation,
        batch_id: Option<CollectionId>,
        micro_live: Option<MicroLiveVersion>,
    ) -> Self {
        Self::new(generation, update_epoch, today, observation, QuoteVersion::Local(batch_id), micro_live, 0)
    }

    pub(super) fn shared_snapshot(self) -> Option<SnapshotId> {
        match self.quote_source {
            QuoteVersion::Shared(id) => Some(id),
            QuoteVersion::Local(_) => None,
        }
    }

    pub(super) fn without_micro(mut self) -> Self {
        self.micro_live = None;
        self.daily_micro_stamp = 0;
        self
    }

    pub(super) fn fingerprint(self) -> u64 {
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

pub(super) fn screen_hash(screen_key: &str) -> u64 {
    let mut h = Hasher::new();
    h.bytes(b"screener-key-v1");
    h.str(screen_key);
    h.finish()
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
    h.u64(result.rows.len() as u64);
    for row in &result.rows {
        h.str(&row.symbol.0);
        h.str(&row.name);
        h.u64(row.close.to_bits());
        h.opt_u64(row.change_rate.map(f64::to_bits));
        h.date(row.matched_date.0);
        h.date(row.latest_bar_date.0);
        h.u8(u8::from(row.provisional));
        h.opt_u64(row.traded_million_won);
        h.opt_i64(row.program_net_million_won);
        h.opt_i64(row.whale_net_million_won);
        h.opt_u32(row.vi_count);
    }
    h.finish()
}

pub(super) fn is_market_closed(observation: Observation, now: KstTime) -> bool {
    matches!(observation, Observation::PreviousOnly(_)) || Period::Day.bucket(now).is_confirmed_at(now)
}

pub(super) fn schedule_shared(
    observation: Observation,
    now: KstTime,
    snapshot: SnapshotId,
    micro_live: Option<MicroLiveVersion>,
    uses_micro_conditions: bool,
) -> (LiveCadence, Option<UnixSeconds>) {
    if is_market_closed(observation, now) {
        return (LiveCadence::Closed, None);
    }
    let snapshot_next = (snapshot.as_of() + SNAPSHOT_PERIOD_SECS + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
    if uses_micro_conditions
        && let Some(live) = micro_live
    {
        let micro_at = live.updated_at_ms.div_euclid(1_000);
        let micro_next = (micro_at + MICRO_LIVE_PERIOD_SECS + SNAPSHOT_POLL_SLACK_SECS).max(now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS);
        return (LiveCadence::MicroLive, Some(UnixSeconds(snapshot_next.min(micro_next))));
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
    use super::*;
    use crate::api::{KstDate as ApiKstDate, ScreenerExcluded, ScreenerRow, SymbolCode};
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
            excluded: ScreenerExcluded { listed_too_short: 0, history_short: 0, unconfirmed: 0 },
            rows: vec![ScreenerRow {
                symbol: SymbolCode("005930".into()),
                name: "삼성전자".into(),
                close,
                change_rate: Some(1.25),
                matched_date: ApiKstDate(sample_date()),
                latest_bar_date: ApiKstDate(sample_date()),
                provisional: true,
                traded_million_won: Some(500),
                program_net_million_won: None,
                whale_net_million_won: None,
                vi_count: None,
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
        let (cadence, next) = schedule_shared(Observation::Current, now, snap, None, false);
        assert_eq!(cadence, LiveCadence::Snapshot);
        assert_eq!(next, Some(UnixSeconds(kst(day, 10, 0, 31).unix())));

        let late_now = kst(day, 10, 0, 40);
        let (_, late_next) = schedule_shared(Observation::Current, late_now, snap, None, false);
        assert_eq!(late_next, Some(UnixSeconds(late_now.unix() + SNAPSHOT_RETRY_BACKOFF_SECS)));

        let closed_now = kst(day, 20, 30, 0);
        assert_eq!(schedule_shared(Observation::Current, closed_now, snap, None, false), (LiveCadence::Closed, None));
        assert_eq!(schedule_shared(Observation::PreviousOnly(day), now, snap, None, false), (LiveCadence::Closed, None));
    }
}
