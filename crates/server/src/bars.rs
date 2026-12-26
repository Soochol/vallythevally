//! 봉 메모리 캐시(backend.md §6.2~6.5, ADR 0003, D4, D14). (종목, 거래소, 봉 주기)마다 시리즈 하나다.
//!
//! 시리즈 하나 = 캐시 구간 하나. 오름차순 확정 봉이 빠짐없이 들어 있고, 양 끝으로만 늘어난다.
//! 키별 잠금은 키움 조회 동안에도 쥔다. 같은 키의 요청은 이 잠금에서 줄을 서고, 앞 요청이 받은 결과를 메모리에서 바로 쓴다.
//! 실시간으로 만든 봉(#4)도 이 잠금을 기다려 붙는다. `MarketHub`는 기다리지 않고 따로 띄운 태스크가 기다린다.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use domain::{BarSource, Bucket, ConfirmedBar, Feed, KstDate, KstTime, SeriesKey, Venue};
use kiwoom_core::market::bars::{RollupStalled, RollupState, RollupStep};

use crate::clock::Clock;
use crate::jump_bars::{JumpPage, JumpTable};
use crate::api::{ApiErrorCode, ApiErrorReason};
use crate::kiwoom::rest::KiwoomError;
use crate::market_source::{Cursor, MarketFeature, MarketSource, MergeScope, PeriodBar, Priority, SourceError, SourceFailure};
use crate::symbols::{Directory, NotReady, SymbolDirectory};

pub const DEFAULT_LIMIT: usize = 500;
pub const MAX_LIMIT: usize = 1000;
/// `next-key`는 15분 묵혀도 통했다(kiwoom.md §10.3). 그보다 오래되면 오늘부터 다시 따라간다.
/// 지수 분봉만 가진 가장 이른 봉의 날짜로 건너뛴다.
pub(crate) const CONT_FRESH_SECS: i64 = 15 * 60;
pub const IDLE_EVICT_SECS: i64 = 10 * 60;

/// 시리즈를 새로 만들 때마다 받는 번호. 내렸다가 다시 만들면 바뀐다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeriesId(u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BarError {
    BadRequest(String),
    UnknownSymbol,
    ListNotReady,
    IncompleteHistory,
    Unsupported(MarketFeature),
    Source(SourceFailure),
    Internal(String),
}

impl fmt::Display for BarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BarError::BadRequest(m) | BarError::Internal(m) => f.write_str(m),
            BarError::UnknownSymbol => f.write_str("없는 종목입니다"),
            BarError::ListNotReady => f.write_str("종목 목록을 아직 받지 못했습니다"),
            BarError::IncompleteHistory => f.write_str("월봉 연속조회가 과거로 진행하지 않습니다. 다시 시도하세요"),
            BarError::Unsupported(feature) => write!(f, "지금 쓰는 시세 공급원은 {}{} 받을 수 없습니다", feature.label(), josa::particle(feature.label(), "을", "를")),
            BarError::Source(failure) => f.write_str(&failure.message),
        }
    }
}

impl BarError {
    fn is_temporary(&self) -> bool {
        matches!(self, BarError::Source(failure) if failure.retry_at.is_some())
    }
}

impl From<SourceError> for BarError {
    fn from(e: SourceError) -> Self {
        match e {
            SourceError::UnknownSymbol => BarError::UnknownSymbol,
            SourceError::Malformed(message) => BarError::Internal(message),
            SourceError::Failed(failure) if failure.code == ApiErrorCode::UnknownSymbol => BarError::UnknownSymbol,
            SourceError::Failed(failure) => BarError::Source(failure),
        }
    }
}

pub fn require_feature(source: &dyn MarketSource, feature: MarketFeature) -> Result<(), BarError> {
    if source.features().contains(feature) { Ok(()) } else { Err(BarError::Unsupported(feature)) }
}

pub(crate) fn unless_cursor_lost(key: SeriesKey, fetched: Result<Fetched, BarError>) -> Result<Option<Fetched>, BarError> {
    match fetched {
        Err(BarError::Source(failure)) if failure.reason == ApiErrorReason::InvalidRequest => {
            tracing::info!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "기억한 연속조회 키를 이을 수 없어 처음부터 다시 따라갑니다");
            Ok(None)
        }
        other => other.map(Some),
    }
}

impl From<KiwoomError> for BarError {
    fn from(e: KiwoomError) -> Self {
        SourceError::from(e).into()
    }
}

impl From<NotReady> for BarError {
    fn from(e: NotReady) -> Self {
        match e {
            NotReady::Source(e) => e.into(),
            NotReady::Timeout => BarError::ListNotReady,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarPage {
    /// 오름차순. `before`가 있으면 그보다 이른 것만.
    pub bars: Vec<ConfirmedBar>,
    /// 최신 페이지일 때만. 키움 최신 페이지의 진행 중 구간 봉(D3, D12).
    pub current: Option<PeriodBar>,
    /// None이면 더 과거가 없다.
    pub next_before: Option<KstTime>,
}

/// 실시간 집계기를 시작할 재료. `tail`은 캐시의 가장 늦은 확정 봉 몇 개다(오름차순).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seed {
    pub current: Option<PeriodBar>,
    pub tail: Vec<ConfirmedBar>,
}

const SEED_TAIL: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Appended {
    Appended,
    /// 시리즈가 메모리에 없다. 다음에 열 때 키움에서 받는다.
    NoSeries,
    /// 같은 `t`나 더 늦은 봉이 이미 있다. 키움 값을 실시간 값으로 덮지 않는다.
    NotAfterNewest,
}

struct Series {
    /// 최신 페이지와 일·주·월봉 조회가 쓰는 `base_dt`(오늘). 07:45에 시리즈를 모두 비우므로 하루 안에서 바뀌지 않는다.
    today: KstDate,
    bars: Vec<ConfirmedBar>,
    /// 키움이 연속조회를 끝냈다(`cont-yn: N`). 분봉은 여기가 1년 끝이다(kiwoom.md §2, U1).
    reached_origin: bool,
    /// 지금 가진 가장 이른 봉 바로 앞을 가리키는 연속조회.
    cont: Option<Cont>,
    /// 마지막 최신 페이지 조회가 준 진행 중 구간 봉. 캐시 구간에는 넣지 않는다.
    current: Option<PeriodBar>,
    unconfirmed_from: Option<Bucket>,
    closing: Option<ConfirmedBar>,
}

#[derive(Clone)]
pub(crate) struct Cont {
    pub(crate) key: Cursor,
    /// 이 키를 낸 조회의 `base_dt`. 이어 받을 때도 같은 본문을 보낸다.
    pub(crate) base: KstDate,
    pub(crate) received_at: KstTime,
    pending_source: Vec<PeriodBar>,
    source_before: Option<KstTime>,
}

pub(crate) const MAX_PAGINATION_PAGES: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PageStep {
    Continue,
    StopEmpty,
    StopNoProgress,
    StopRepeatedCursor,
    StopPageLimit,
}

pub(crate) struct PageProgress {
    pages: usize,
    oldest: Option<KstTime>,
    cursor: Option<Cursor>,
}

impl PageProgress {
    pub(crate) fn new() -> Self {
        PageProgress { pages: 0, oldest: None, cursor: None }
    }

    pub(crate) fn record(&mut self, oldest: Option<KstTime>, next: Option<&Cursor>) -> PageStep {
        self.pages += 1;
        let Some(page_oldest) = oldest else {
            return PageStep::StopEmpty;
        };
        let progressed = self.oldest.is_none_or(|prev| page_oldest < prev);
        let repeated = next.is_some() && self.cursor.as_ref() == next;
        if progressed {
            self.oldest = Some(page_oldest);
        } else if repeated {
            return PageStep::StopRepeatedCursor;
        } else {
            return PageStep::StopNoProgress;
        }
        self.cursor = next.cloned();
        if self.pages >= MAX_PAGINATION_PAGES {
            PageStep::StopPageLimit
        } else {
            PageStep::Continue
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BlankFirstPage {
    UnknownSymbol,
    NoBars,
}

pub(crate) struct ExtendGuard {
    steps: usize,
}

impl ExtendGuard {
    pub(crate) fn new() -> Self {
        ExtendGuard { steps: 0 }
    }

    pub(crate) fn should_stop(&mut self, before_len: usize, before_oldest: Option<KstTime>, after_len: usize, after_oldest: Option<KstTime>) -> bool {
        self.steps += 1;
        let advanced = after_len > before_len && after_oldest.is_some_and(|t| before_oldest.is_none_or(|old| t < old));
        !advanced || self.steps >= MAX_PAGINATION_PAGES
    }
}

struct Slot {
    id: SeriesId,
    last_access: AtomicI64,
    /// 최신 페이지를 키움에서 받은 횟수. 잠금을 기다린 요청이 그사이 받은 결과를 다시 쓰는 데 쓴다.
    latest_fetches: AtomicU64,
    latest_at: AtomicI64,
    series: tokio::sync::Mutex<Series>,
}

pub struct BarService {
    source: Arc<dyn MarketSource>,
    symbols: Arc<SymbolDirectory>,
    clock: Clock,
    slots: Mutex<HashMap<SeriesKey, Arc<Slot>>>,
    next_id: AtomicU64,
    /// 07:45 비우기마다 오른다. 키움 조회의 합치기 범위다.
    resets: AtomicU64,
    jumps: JumpTable,
    latest_reuse_secs: i64,
}

pub(crate) struct Fetched {
    pub(crate) rows: Vec<PeriodBar>,
    pub(crate) next: Option<Cont>,
}

impl BarService {
    pub fn new(source: impl Into<Arc<dyn MarketSource>>, symbols: Arc<SymbolDirectory>, clock: Clock) -> Self {
        BarService { source: source.into(), symbols, clock, slots: Mutex::new(HashMap::new()), next_id: AtomicU64::new(1), resets: AtomicU64::new(0), jumps: JumpTable::default(), latest_reuse_secs: 0 }
    }

    pub fn reusing_latest_for(mut self, span: std::time::Duration) -> Self {
        self.latest_reuse_secs = i64::try_from(span.as_secs()).unwrap_or(i64::MAX);
        self
    }

    fn latest_is_fresh(&self, slot: &Slot, s: &Series) -> bool {
        let now = self.clock.now();
        self.latest_reuse_secs > 0
            && !s.bars.is_empty()
            && s.unconfirmed_from.is_none_or(|bucket| !bucket.is_confirmed_at(now))
            && now.unix().saturating_sub(slot.latest_at.load(Ordering::SeqCst)) < self.latest_reuse_secs
    }

    pub fn source(&self) -> &Arc<dyn MarketSource> {
        &self.source
    }

    pub(crate) fn now(&self) -> KstTime {
        self.clock.now()
    }

    pub fn directory_updates(&self) -> tokio::sync::watch::Receiver<Option<Arc<Directory>>> {
        self.symbols.updates()
    }

    /// `before`가 None이면 최신 페이지다.
    pub async fn page(&self, key: SeriesKey, before: Option<KstTime>, limit: usize) -> Result<BarPage, BarError> {
        self.page_with(key, before, limit, Priority::Screen).await
    }

    pub async fn page_with(&self, key: SeriesKey, before: Option<KstTime>, limit: usize, prio: Priority) -> Result<BarPage, BarError> {
        self.check(key).await?;
        let slot = self.slot(key);
        let seen_latest = slot.latest_fetches.load(Ordering::SeqCst);
        let mut s = slot.series.lock().await;
        match before {
            None => {
                if !self.latest_is_fresh(&slot, &s) {
                    self.refresh_latest_unless_shared(&slot, seen_latest, key, &mut s, prio).await?;
                }
                let mut guard = ExtendGuard::new();
                while s.bars.len() < limit && !s.reached_origin {
                    let before_oldest = s.bars.first().map(|b| b.bucket.start());
                    let before_len = s.bars.len();
                    if let Err(error) = self.extend_older(key, &mut s, prio).await {
                        if s.bars.is_empty() || !error.is_temporary() {
                            return Err(error);
                        }
                        tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), %error, "과거 봉을 일부만 받아 받은 데까지 답합니다");
                        break;
                    }
                    if guard.should_stop(before_len, before_oldest, s.bars.len(), s.bars.first().map(|b| b.bucket.start())) {
                        if !s.reached_origin {
                            tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "과거 봉 연속조회가 진전하지 않거나 쪽 상한에 닿아 중단합니다");
                            s.reached_origin = true;
                            s.cont = None;
                        }
                        break;
                    }
                }
            }
            Some(before) => {
                if s.unconfirmed_from.is_some_and(|bucket| bucket.start() < before && bucket.is_confirmed_at(self.clock.now())) {
                    self.refresh_latest_unless_shared(&slot, seen_latest, key, &mut s, prio).await?;
                }
                let mut guard = ExtendGuard::new();
                while s.bars.partition_point(|b| b.bucket.start() < before) < limit && !s.reached_origin {
                    let before_oldest = s.bars.first().map(|b| b.bucket.start());
                    let before_len = s.bars.len();
                    if let Err(error) = self.extend_older(key, &mut s, prio).await {
                        if s.bars.partition_point(|b| b.bucket.start() < before) == 0 || !error.is_temporary() {
                            return Err(error);
                        }
                        tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), %error, "과거 봉을 일부만 받아 받은 데까지 답합니다");
                        break;
                    }
                    if guard.should_stop(before_len, before_oldest, s.bars.len(), s.bars.first().map(|b| b.bucket.start())) {
                        if !s.reached_origin {
                            tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "과거 봉 연속조회가 진전하지 않거나 쪽 상한에 닿아 중단합니다");
                            s.reached_origin = true;
                            s.cont = None;
                        }
                        break;
                    }
                }
            }
        }
        if !self.is_live(key, slot.id) {
            tracing::info!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "시리즈가 그사이 내려가 받은 봉을 메모리에 남기지 않습니다");
        }
        slot.last_access.store(self.clock.now().unix(), Ordering::SeqCst);
        Ok(build_page(&s, before, limit))
    }

    async fn refresh_latest_unless_shared(&self, slot: &Slot, seen_latest: u64, key: SeriesKey, s: &mut Series, prio: Priority) -> Result<(), BarError> {
        if slot.latest_fetches.load(Ordering::SeqCst) == seen_latest {
            self.refresh_latest(key, s, prio).await?;
            slot.latest_fetches.fetch_add(1, Ordering::SeqCst);
            slot.latest_at.store(self.clock.now().unix(), Ordering::SeqCst);
        }
        Ok(())
    }

    pub async fn jump_page(&self, key: SeriesKey, date: KstDate, before: Option<KstTime>, limit: usize) -> Result<JumpPage, BarError> {
        self.jumps.page(self, key, date, before, limit, Priority::Screen).await
    }

    /// 실시간 집계기를 시작하거나 끊긴 구간을 메울 때 부른다. 언제나 키움 최신 페이지를 새로 받는다.
    /// 그사이 기다리던 `page` 요청은 이 결과를 같이 쓴다. 받은 확정 봉은 같은 `t`의 실시간 봉을 덮는다.
    pub async fn seed(&self, key: SeriesKey, prio: Priority) -> Result<Seed, BarError> {
        self.check(key).await?;
        let slot = self.slot(key);
        let mut s = slot.series.lock().await;
        self.refresh_latest(key, &mut s, prio).await?;
        slot.latest_fetches.fetch_add(1, Ordering::SeqCst);
        Ok(Seed { current: s.current, tail: s.bars[s.bars.len().saturating_sub(SEED_TAIL)..].to_vec() })
    }

    pub(crate) async fn verify_confirmed(&self, key: SeriesKey, bucket: Bucket) -> Result<Option<ConfirmedBar>, BarError> {
        self.check(key).await?;
        let slot = self.slot(key);
        let mut s = slot.series.lock().await;
        self.refresh_latest(key, &mut s, Priority::Recovery).await?;
        slot.latest_fetches.fetch_add(1, Ordering::SeqCst);
        Ok(s.bars.iter().find(|b| b.bucket == bucket && b.source == BarSource::Kiwoom && b.bucket.is_confirmed_at(self.clock.now())).copied())
    }

    /// 실시간으로 만든 확정 봉을 캐시 구간 끝에 붙인다(§6.3). 키움 세션이 그 사이 끊기지 않았는지는 부르는 쪽(`MarketHub`)이 판단한다.
    pub async fn append_realtime(&self, key: SeriesKey, bar: ConfirmedBar) -> Appended {
        debug_assert_eq!(bar.source, BarSource::Realtime);
        let Some(slot) = self.slots.lock().expect("slots 잠금").get(&key).cloned() else {
            return Appended::NoSeries;
        };
        let mut s = slot.series.lock().await;
        if s.bars.last().is_some_and(|newest| newest.bucket.start() >= bar.bucket.start()) {
            return Appended::NotAfterNewest;
        }
        if s.current.is_some_and(|c| c.bucket.start() <= bar.bucket.start()) {
            s.current = None;
        }
        if s.unconfirmed_from.is_some_and(|bucket| bucket.start() <= bar.bucket.start()) {
            s.unconfirmed_from = s.current.map(|c| c.bucket);
        }
        s.bars.push(bar);
        Appended::Appended
    }

    pub(crate) async fn check(&self, key: SeriesKey) -> Result<(), BarError> {
        if let Some(missing) = self.source.features().first_missing_for(key) {
            return Err(BarError::Unsupported(missing));
        }
        let dir = self.symbols.ready(self.source.as_ref()).await?;
        let Some(info) = dir.get(key.feed.symbol()) else {
            return Err(BarError::UnknownSymbol);
        };
        // 키움은 NXT 불가 종목의 `_NX`에 없는 코드와 같은 빈 행을 준다(kiwoom.md §12.4, §13). 보내기 전에 거른다.
        if key.feed.venue() == Some(Venue::Nxt) && !info.nxt_enabled {
            return Err(BarError::BadRequest(format!("NXT에서 거래되지 않는 종목입니다: {}({})", info.name, key.feed.symbol().as_wire())));
        }
        Ok(())
    }

    /// 07:45에 부른다. 진행 중인 조회의 응답은 내려간 시리즈에만 쓰이고 버려진다.
    /// 비운 뒤의 조회는 비우기 전 조회와 합쳐지지 않는다.
    pub fn clear_all(&self) {
        let n = {
            let mut slots = self.slots.lock().expect("slots 잠금");
            self.resets.fetch_add(1, Ordering::SeqCst);
            let n = slots.len();
            slots.clear();
            n
        };
        self.jumps.clear();
        tracing::info!(count = n, "시세 캐시를 모두 비웠습니다");
    }

    /// 1분 타이머가 부른다. 10분 동안 요청이 없던 시리즈를 내린다. 조회 중인 시리즈와 `held`(실시간 구독이 잡은 키)는 남긴다.
    pub fn evict_idle(&self, held: &HashSet<SeriesKey>) {
        let now = self.clock.now().unix();
        self.slots.lock().expect("slots 잠금").retain(|key, slot| {
            held.contains(key) || now - slot.last_access.load(Ordering::SeqCst) < IDLE_EVICT_SECS || slot.series.try_lock().is_err()
        });
        self.jumps.evict_idle(now);
    }

    pub fn series_count(&self) -> usize {
        self.slots.lock().expect("slots 잠금").len()
    }

    pub fn jump_series_count(&self) -> usize {
        self.jumps.len()
    }

    /// 시리즈를 만드는 것은 요청뿐이다.
    fn slot(&self, key: SeriesKey) -> Arc<Slot> {
        let now = self.clock.now();
        let mut slots = self.slots.lock().expect("slots 잠금");
        let slot = slots.entry(key).or_insert_with(|| {
            Arc::new(Slot {
                id: SeriesId(self.next_id.fetch_add(1, Ordering::SeqCst)),
                last_access: AtomicI64::new(now.unix()),
                latest_fetches: AtomicU64::new(0),
                latest_at: AtomicI64::new(i64::MIN),
                series: tokio::sync::Mutex::new(Series {
                    today: now.kst_date(),
                    bars: Vec::new(),
                    reached_origin: false,
                    cont: None,
                    current: None,
                    unconfirmed_from: None,
                    closing: None,
                }),
            })
        });
        slot.last_access.store(now.unix(), Ordering::SeqCst);
        slot.clone()
    }

    fn is_live(&self, key: SeriesKey, id: SeriesId) -> bool {
        self.slots.lock().expect("slots 잠금").get(&key).is_some_and(|s| s.id == id)
    }

    /// 키움 최신 페이지를 받아 앞으로 늘린다(D4). 이어지지 않으면 시리즈를 버리고 새로 만든다.
    async fn refresh_latest(&self, key: SeriesKey, s: &mut Series, prio: Priority) -> Result<(), BarError> {
        let today = s.today;
        let page = self.fetch(key, today, None, prio).await?;
        let now = self.clock.now();
        let (confirmed, current) = split_current(&page.rows, now);
        s.current = current;
        s.closing = closing_bar(&page.rows, now);
        s.unconfirmed_from = page.rows.iter().filter(|row| !row.bucket.is_confirmed_at(now)).map(|row| row.bucket).min_by_key(|bucket| bucket.start());
        let connects = match (confirmed.first(), s.bars.last()) {
            (Some(oldest_new), Some(newest_old)) => oldest_new.bucket.start() <= newest_old.bucket.start(),
            _ => false,
        };
        if !connects && !s.bars.is_empty() {
            tracing::info!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "최신 페이지가 메모리 구간과 이어지지 않아 시리즈를 새로 만듭니다");
            s.bars.clear();
            s.cont = None;
            s.reached_origin = false;
        }
        let origin_kept = connects && s.reached_origin;
        Self::ingest(s, confirmed, page.next);
        if origin_kept {
            s.reached_origin = true;
            s.cont = None;
        }
        Ok(())
    }

    /// 가장 이른 봉보다 과거를 적어도 한 페이지 더 받는다(§6.3 과거로 늘리기).
    async fn extend_older(&self, key: SeriesKey, s: &mut Series, prio: Priority) -> Result<(), BarError> {
        let now = self.clock.now();
        if let Some(c) = s.cont.clone().filter(|c| now.unix() - c.received_at.unix() < CONT_FRESH_SECS)
            && let Some(page) = unless_cursor_lost(key, self.fetch(key, c.base, Some(&c), prio).await)?
        {
            if page.rows.is_empty() {
                tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "연속조회가 빈 페이지를 반환해 과거 조회를 마칩니다");
                s.reached_origin = true;
                s.cont = None;
                return Ok(());
            }
            let below = match (page.rows.last(), s.bars.first()) {
                (Some(newest_new), Some(oldest_old)) => newest_new.bucket.start() < oldest_old.bucket.start(),
                (None, _) => true,
                (_, None) => true,
            };
            if below {
                let (confirmed, _) = split_current(&page.rows, now);
                let before_oldest = s.bars.first().map(|b| b.bucket.start());
                let progressed = confirmed.first().is_some_and(|b| before_oldest.is_none_or(|old| b.bucket.start() < old));
                if progressed || page.next.is_none() {
                    Self::ingest(s, confirmed, page.next);
                } else {
                    tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), "연속조회가 과거로 진전하지 않아 과거 조회를 마칩니다");
                    Self::ingest(s, confirmed, None);
                }
                return Ok(());
            }
            tracing::info!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), cont_age_secs = now.unix() - c.received_at.unix(), "연속조회 키가 기대한 위치를 주지 않아 다시 따라갑니다");
        }
        // 주식은 과거 base_dt로 가면 그날 뒤의 권리발생이 빠진 가격이 온다(kiwoom.md §4.1). 그래서 언제나 오늘부터
        // 따라간다(1분봉 1년이 191페이지, kiwoom.md §2). 지수에는 수정주가가 없어 그 봉의 날짜로 바로 간다.
        let start = match (key.feed, s.bars.first()) {
            (Feed::Index(_), Some(oldest)) if key.period.is_intraday() => oldest.bucket.start().kst_date(),
            _ => s.today,
        };
        s.cont = None;
        self.follow_from(key, s, start, prio).await
    }

    /// `base`부터 연속조회 체인을 따라 내려가며 받은 봉을 모두 덮어쓴다. 가진 구간 아래로 한 페이지 넘어가면 멈춘다.
    async fn follow_from(&self, key: SeriesKey, s: &mut Series, base: KstDate, prio: Priority) -> Result<(), BarError> {
        let target = s.bars.first().map(|b| b.bucket.start());
        let mut cont: Option<Cont> = None;
        let mut progress = PageProgress::new();
        loop {
            let page = self.fetch(key, base, cont.as_ref(), prio).await?;
            let page_oldest = page.rows.first().map(|r| r.bucket.start());
            let (confirmed, _) = split_current(&page.rows, self.clock.now());
            let reached = match (confirmed.first(), target) {
                (Some(oldest_new), Some(t)) => oldest_new.bucket.start() < t,
                (Some(_), None) => true,
                (None, _) => false,
            };
            let step = progress.record(page_oldest, page.next.as_ref().map(|c| &c.key));
            if !reached && page.next.is_some() && step != PageStep::Continue {
                tracing::warn!(symbol = %key.feed.symbol().as_wire(), venue = ?key.feed.venue(), period = key.period.as_wire(), reason = ?step, "연속조회 가드에 걸려 과거 조회를 마칩니다");
                Self::ingest(s, confirmed, None);
                return Ok(());
            }
            cont = page.next.clone();
            Self::ingest(s, confirmed, page.next);
            if reached || cont.is_none() {
                return Ok(());
            }
        }
    }

    /// 받은 확정 봉을 합친다. 같은 `t`는 키움 값이 덮는다.
    /// 이 페이지가 가진 구간의 가장 이른 봉까지 내려왔거나 키움이 연속조회를 끝냈을 때만 연속조회 키와 끝 여부를 바꾼다.
    fn ingest(s: &mut Series, confirmed: Vec<ConfirmedBar>, next: Option<Cont>) {
        let reaches_oldest = match (confirmed.first(), s.bars.first()) {
            (Some(new), Some(old)) => new.bucket.start() <= old.bucket.start(),
            (_, None) => true,
            (None, Some(_)) => false,
        };
        s.bars = merge(std::mem::take(&mut s.bars), confirmed);
        if reaches_oldest || next.is_none() {
            s.reached_origin = next.is_none();
            s.cont = next;
        }
    }

    pub(crate) async fn fetch(&self, key: SeriesKey, base: KstDate, cont: Option<&Cont>, prio: Priority) -> Result<Fetched, BarError> {
        self.fetch_rolled(key, base, cont, prio, BlankFirstPage::UnknownSymbol).await
    }

    pub(crate) async fn fetch_past(&self, key: SeriesKey, past: KstDate, cont: Option<&Cont>, prio: Priority) -> Result<Fetched, BarError> {
        self.fetch_rolled(key, past, cont, prio, BlankFirstPage::NoBars).await
    }

    async fn fetch_rolled(&self, key: SeriesKey, base: KstDate, cont: Option<&Cont>, prio: Priority, blank_first: BlankFirstPage) -> Result<Fetched, BarError> {
        let Some(source_period) = key.period.rollup_source() else {
            return self.fetch_direct(key, base, cont.map(|c| &c.key), prio, blank_first).await;
        };
        let target = key.period;
        let source_key = SeriesKey { period: source_period, ..key };
        let mut cursor = cont.cloned();
        let mut rollup = RollupState::new(
            target,
            cont.and_then(|c| c.source_before),
            cont.map(|c| c.pending_source.clone()).unwrap_or_default(),
            cont.map(|c| c.key.as_str()),
        );
        loop {
            let page = self.fetch_direct(source_key, base, cursor.as_ref().map(|c| &c.key), prio, blank_first).await?;
            let can_split_oldest = page.next.as_ref().is_some_and(|next| !(target.is_intraday() && next.key.as_str() == crate::shared_reads::BEFORE_COLLECTED_DAY));
            match rollup.push_page(page.rows, page.next.as_ref().map(|c| c.key.as_str()), can_split_oldest) {
                Ok(RollupStep::Ready { rows, carry, next_before }) => {
                    let mut next = page.next;
                    if let Some(c) = &mut next {
                        c.pending_source = carry;
                        c.source_before = next_before;
                    }
                    return Ok(Fetched { rows, next });
                }
                Ok(RollupStep::More) => {
                    cursor = page.next;
                }
                Err(RollupStalled) => return Err(BarError::IncompleteHistory),
            }
        }
    }

    async fn fetch_direct(&self, key: SeriesKey, base: KstDate, cont: Option<&Cursor>, prio: Priority, blank_first: BlankFirstPage) -> Result<Fetched, BarError> {
        let scope = MergeScope::Bars(self.resets.load(Ordering::SeqCst));
        let page = match self.source.chart_page(key, base, cont.cloned(), prio, scope).await {
            Err(SourceError::UnknownSymbol) if cont.is_some() || blank_first == BlankFirstPage::NoBars => return Ok(Fetched { rows: Vec::new(), next: None }),
            answer => answer?,
        };
        Ok(Fetched { rows: page.bars, next: page.next.map(|key| Cont { key, base, received_at: self.clock.now(), pending_source: Vec::new(), source_before: None }) })
    }
}

/// 아직 확정되지 않은 구간(가장 늦은 행)은 현재 봉으로 떼어 낸다. 캐시에는 확정 봉만 들어간다.
fn split_current(rows: &[PeriodBar], now: KstTime) -> (Vec<ConfirmedBar>, Option<PeriodBar>) {
    let mut current = None;
    let mut confirmed = Vec::with_capacity(rows.len());
    for r in rows {
        if r.bucket.is_confirmed_at(now) {
            confirmed.push(ConfirmedBar::from_kiwoom(r.bucket, r.ohlcv));
        } else {
            current = Some(*r);
        }
    }
    (confirmed, current)
}

fn closing_bar(rows: &[PeriodBar], now: KstTime) -> Option<ConfirmedBar> {
    rows.iter().rev().filter(|row| !row.bucket.is_confirmed_at(now)).nth(1).map(|row| ConfirmedBar::from_kiwoom(row.bucket, row.ohlcv))
}

/// 두 오름차순 목록을 합친다. 같은 시작 시각이면 `new`가 이긴다.
pub(crate) fn merge(old: Vec<ConfirmedBar>, new: Vec<ConfirmedBar>) -> Vec<ConfirmedBar> {
    let mut all = new;
    all.extend(old);
    all.sort_by_key(|b| b.bucket.start());
    all.dedup_by_key(|b| b.bucket.start());
    all
}

pub(crate) fn window(held: &[ConfirmedBar], reached_origin: bool, before: Option<KstTime>, limit: usize) -> (Vec<ConfirmedBar>, Option<KstTime>) {
    let end = before.map_or(held.len(), |b| held.partition_point(|x| x.bucket.start() < b));
    let start = end.saturating_sub(limit);
    let bars = held[start..end].to_vec();
    let more = start > 0 || !reached_origin;
    let next_before = bars.first().filter(|_| more).map(|b| b.bucket.start());
    (bars, next_before)
}

fn build_page(s: &Series, before: Option<KstTime>, limit: usize) -> BarPage {
    let (mut bars, next_before) = window(&s.bars, s.reached_origin, before, limit);
    if before.is_none() {
        bars.extend(s.closing.filter(|closing| s.bars.last().is_none_or(|newest| newest.bucket.start() < closing.bucket.start())));
    }
    BarPage { next_before, current: if before.is_none() { s.current } else { None }, bars }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    use domain::{Market, Period, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Weekday};
    use serde_json::json;

    use super::*;
    use crate::clock::kst;
    use crate::config::Secret;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::ApiId;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::testing::{FakeTransport, Sent, ok, token};
    use crate::symbols::Directory;

    fn date(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn midnight(d: KstDate) -> KstTime {
        KstTime::from_kst_civil(d, TimeOfDay::MIDNIGHT)
    }

    /// 2026-11-09(월) 00:34 KST. 마지막 관측일은 11-06(금).
    fn monday_night() -> KstTime {
        kst(date(2026, 11, 9), 0, 34, 0)
    }

    /// 가짜 키움 차트 하나: 최신순 봉 시작 시각과 페이지 크기.
    struct FakeChart {
        ts: Vec<KstTime>,
        page: usize,
        intraday: bool,
        /// 이날 1:2 권리발생(주식만). 그 전 봉은 `base_dt`가 이날보다 이르면 수정 전 가격(2배)으로 온다(kiwoom.md §4).
        rights_on: Option<KstDate>,
    }

    impl FakeChart {
        fn dated(dts: Vec<KstDate>, page: usize) -> Self {
            FakeChart { ts: dts.into_iter().map(midnight).collect(), page, intraday: false, rights_on: None }
        }

        /// 1분봉. 평일 08:00~19:59(하루 720봉)를 11-06 19:59부터 거꾸로 n개. 페이지는 900봉(kiwoom.md §1).
        fn minutes(n: usize) -> Self {
            let mut ts = Vec::with_capacity(n);
            let mut d = date(2026, 11, 6);
            while ts.len() < n {
                if !matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
                    let close = kst(d, 19, 59, 0);
                    ts.extend((0..720).map(|i| close.plus_secs(-60 * i)).take(n - ts.len()));
                }
                d = d.add_days(-1);
            }
            FakeChart { ts, page: 900, intraday: true, rights_on: None }
        }

        fn daily(n: usize) -> Self {
            let mut d = date(2026, 11, 6);
            let mut dts = Vec::new();
            while dts.len() < n {
                if !matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
                    dts.push(d);
                }
                d = d.add_days(-1);
            }
            FakeChart::dated(dts, 600)
        }

        /// 주봉 dt는 그 주의 첫 관측일이다. 몇 주는 화요일로 둔다(kiwoom.md §10.8).
        fn weekly(n: usize) -> Self {
            let dts = (0..n).map(|i| date(2026, 11, 2).add_days(-7 * i as i64 + if i % 5 == 3 { 1 } else { 0 })).collect();
            FakeChart::dated(dts, 300)
        }

        /// 월봉 dt는 그 달의 첫 관측일이다. 2026-11은 02일.
        fn monthly(n: usize) -> Self {
            let mut d = date(2026, 11, 1);
            let mut dts = Vec::new();
            for _ in 0..n {
                let mut obs = d;
                while matches!(obs.weekday(), Weekday::Sat | Weekday::Sun) {
                    obs = obs.add_days(1);
                }
                dts.push(obs);
                d = d.first_of_prev_month();
            }
            FakeChart::dated(dts, 240)
        }

        /// 연속조회 키는 `P<행 번호>`다. 키가 없으면 `base_dt` 날짜의 마지막 봉부터 준다(kiwoom.md §1).
        fn respond(&self, s: &Sent, array: &str) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> {
            let body: serde_json::Value = serde_json::from_str(&s.body).unwrap();
            let base = KstDate::parse_yyyymmdd(body["base_dt"].as_str().unwrap()).unwrap();
            let offset: usize = match s.cont.as_deref() {
                Some(k) => k.trim_start_matches('P').parse().unwrap(),
                None => self.ts.partition_point(|t| t.kst_date() > base),
            };
            let end = (offset + self.page).min(self.ts.len());
            let unadjusted_before = self.rights_on.filter(|&r| body.get("upd_stkpc_tp").is_some() && base < r);
            let rows: Vec<_> = self.ts[offset..end]
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let p = (1000 + (offset + i) as u64) * if unadjusted_before.is_some_and(|r| t.kst_date() < r) { 2 } else { 1 };
                    let mut row = json!({"open_pric": p.to_string(), "high_pric": (p + 5).to_string(),
                           "low_pric": (p - 5).to_string(), "cur_prc": format!("-{p}"), "trde_qty": "10", "upd_rt": ""});
                    if self.intraday {
                        let tod = t.kst_time_of_day().secs();
                        row["cntr_tm"] = format!("{}{:02}{:02}00", t.kst_date().yyyymmdd(), tod / 3600, tod / 60 % 60).into();
                    } else {
                        row["dt"] = t.kst_date().yyyymmdd().into();
                    }
                    row
                })
                .collect();
            let next = (end < self.ts.len()).then(|| format!("P{end}"));
            ok(json!({array: rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"}), next.as_deref())
        }
    }

    fn array_of(api: ApiId) -> &'static str {
        match api {
            ApiId::Ka10081 => "stk_dt_pole_chart_qry",
            ApiId::Ka10082 => "stk_stk_pole_chart_qry",
            ApiId::Ka10083 => "stk_mth_pole_chart_qry",
            ApiId::Ka20006 => "inds_dt_pole_qry",
            ApiId::Ka20007 => "inds_stk_pole_qry",
            ApiId::Ka20008 => "inds_mth_pole_qry",
            ApiId::Ka10080 => "stk_min_pole_chart_qry",
            ApiId::Ka20005 => "inds_min_pole_qry",
            other => panic!("{other:?}"),
        }
    }

    struct Harness {
        fake: Arc<FakeTransport>,
        bars: Arc<BarService>,
        clock: Clock,
    }

    impl Harness {
        fn chart_calls(&self) -> Vec<Sent> {
            self.fake.market_sent()
        }
    }

    const SAMSUNG: &str = "005930";
    /// 삼성전자우. NXT에서 거래되지 않는다.
    const NOT_ON_NXT: &str = "005935";
    const EMPTY_ROW: &str = "999990";

    struct Charts {
        minute: FakeChart,
        day: FakeChart,
        week: FakeChart,
        month: FakeChart,
        rejected_once: Option<&'static str>,
    }

    impl Default for Charts {
        fn default() -> Self {
            Charts { minute: FakeChart::minutes(3000), day: FakeChart::daily(2000), week: FakeChart::weekly(1000), month: FakeChart::monthly(800), rejected_once: None }
        }
    }

    fn harness(now: KstTime, latency: Duration, charts: Charts) -> Harness {
        harness_reusing(now, latency, charts, Duration::ZERO)
    }

    fn harness_reusing(now: KstTime, latency: Duration, charts: Charts, reuse: Duration) -> Harness {
        let tokens = AtomicUsize::new(0);
        let rejected = std::sync::atomic::AtomicBool::new(false);
        let fake = Arc::new(FakeTransport::new(latency, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(tokens.fetch_add(1, Ordering::SeqCst) + 1);
            }
            if charts.rejected_once.is_some() && s.cont.as_deref() == charts.rejected_once && !rejected.swap(true, Ordering::SeqCst) {
                return ok(json!({"return_code": 2, "return_msg": "입력 값 오류[1511:필수 입력 값에 값이 존재하지 않습니다]"}), None);
            }
            if s.body.contains(EMPTY_ROW) {
                return ok(json!({array_of(s.api_id.market().unwrap()): [{"dt": "", "cntr_tm": "", "cur_prc": ""}], "return_code": 0}), None);
            }
            let chart = match s.api_id.market().unwrap() {
                ApiId::Ka10080 | ApiId::Ka20005 => &charts.minute,
                ApiId::Ka10081 | ApiId::Ka20006 => &charts.day,
                ApiId::Ka10082 | ApiId::Ka20007 => &charts.week,
                _ => &charts.month,
            };
            chart.respond(s, array_of(s.api_id.market().unwrap()))
        }));
        let clock = Clock::fake(now);
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let stock = |code: &str, nxt_enabled| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: code.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled };
        symbols.replace(Directory::build(vec![stock(SAMSUNG, true), stock(NOT_ON_NXT, false), stock(EMPTY_ROW, true)]));
        Harness { fake, bars: Arc::new(BarService::new(rest, symbols, clock.clone()).reusing_latest_for(reuse)), clock }
    }

    fn std_harness(latency: Duration) -> Harness {
        harness(monday_night(), latency, Charts::default())
    }

    fn key(symbol: &str, period: Period) -> SeriesKey {
        SeriesKey::all(Feed::new(Symbol::parse(symbol).unwrap(), None).unwrap(), period)
    }

    fn venue_key(symbol: &str, venue: Venue, period: Period) -> SeriesKey {
        SeriesKey::all(Feed::new(Symbol::parse(symbol).unwrap(), Some(venue)).unwrap(), period)
    }

    fn assert_contiguous_asc(bars: &[ConfirmedBar]) {
        assert!(bars.windows(2).all(|w| w[0].bucket.start() < w[1].bucket.start()));
    }

    #[tokio::test(start_paused = true)]
    async fn latest_page_splits_current_from_confirmed_and_fills_to_limit() {
        let h = std_harness(Duration::from_millis(50));
        let d = h.bars.page(key(SAMSUNG, Period::Day), None, 500).await.unwrap();
        assert_eq!(d.bars.len(), 500);
        assert_eq!(d.bars.last().unwrap().bucket.start(), midnight(date(2026, 11, 6)), "11-06 일봉은 확정");
        assert_eq!(d.current, None);
        assert_eq!(h.chart_calls().len(), 1, "일봉은 1회");

        let w = h.bars.page(key(SAMSUNG, Period::Week), None, 500).await.unwrap();
        assert_eq!(w.bars.len(), 500);
        assert_eq!(w.bars.last().unwrap().bucket.start(), midnight(date(2026, 11, 2)), "11-02 주봉은 금요일 20:00 뒤라 확정");
        assert_eq!(w.current, None);
        assert!(w.bars.iter().all(|b| b.bucket.start().kst_date().weekday() == Weekday::Mon));
        assert_contiguous_asc(&w.bars);
        assert_eq!(h.chart_calls().len(), 1 + 2, "주봉은 2회");

        let m = h.bars.page(key(SAMSUNG, Period::Month), None, 500).await.unwrap();
        assert_eq!(m.bars.len(), 500);
        assert_eq!(m.current.unwrap().bucket.start(), midnight(date(2026, 11, 1)), "11월 월봉은 현재 봉");
        assert_eq!(m.bars.last().unwrap().bucket.start(), midnight(date(2026, 10, 1)));
        assert!(m.bars.iter().all(|b| b.bucket.start().kst_date().day() == 1));
        assert_eq!(h.chart_calls().len(), 1 + 2 + 3, "월봉은 3회");
        assert_eq!(m.next_before, Some(m.bars[0].bucket.start()));

        let body: serde_json::Value = serde_json::from_str(&h.chart_calls()[0].body).unwrap();
        assert_eq!(body, json!({"stk_cd": "005930_AL", "base_dt": "20261109", "upd_stkpc_tp": "1"}));
    }

    #[tokio::test(start_paused = true)]
    async fn index_uses_index_tr_and_keeps_centi() {
        let h = std_harness(Duration::ZERO);
        let w = h.bars.page(key("IDX:001", Period::Week), None, 100).await.unwrap();
        assert_eq!(w.bars.len(), 100);
        let sent = h.chart_calls();
        assert_eq!(sent[0].api_id, ApiId::Ka20007);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0].body).unwrap(), json!({"inds_cd": "001", "base_dt": "20261109"}));
        assert_eq!(w.bars.last().unwrap().ohlcv.close().centi(), 1000, "지수는 100배 정수 그대로");
    }

    #[tokio::test(start_paused = true)]
    async fn older_pages_come_from_memory_then_from_the_continuation() {
        let h = std_harness(Duration::ZERO);
        let k = key(SAMSUNG, Period::Day);
        let latest = h.bars.page(k, None, 500).await.unwrap();
        let before = latest.next_before.unwrap();
        let older = h.bars.page(k, Some(before), 50).await.unwrap();
        assert_eq!(older.bars.len(), 50);
        assert!(older.bars.last().unwrap().bucket.start() < before);
        assert_eq!(older.current, None);
        assert_eq!(h.chart_calls().len(), 1, "메모리에 있으면 키움을 부르지 않는다");

        let older = h.bars.page(k, Some(before), 500).await.unwrap();
        assert_eq!(older.bars.len(), 500);
        let calls = h.chart_calls();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[1].cont.as_deref(), Some("P600"), "기억한 연속조회 키로 이어 받는다");
        let all = [older.bars.clone(), latest.bars.clone()].concat();
        assert_contiguous_asc(&all);
    }

    #[tokio::test(start_paused = true)]
    async fn a_remembered_continuation_the_source_rejects_is_dropped_and_followed_again_from_today() {
        let h = harness(monday_night(), Duration::ZERO, Charts { rejected_once: Some("P600"), ..Charts::default() });
        let k = key(SAMSUNG, Period::Day);
        let latest = h.bars.page(k, None, 600).await.unwrap();
        let older = h.bars.page(k, latest.next_before, 100).await.unwrap();
        assert_eq!(older.bars.len(), 100);
        let conts: Vec<_> = h.chart_calls().iter().map(|s| s.cont.clone()).collect();
        assert_eq!(conts, [None, Some("P600".to_string()), None, Some("P600".to_string())]);
    }

    #[tokio::test(start_paused = true)]
    async fn latest_pages_asked_again_soon_are_answered_from_memory_only_when_reuse_is_on() {
        let k = key(SAMSUNG, Period::Day);
        let plain = std_harness(Duration::ZERO);
        plain.bars.page(k, None, 10).await.unwrap();
        plain.bars.page(k, None, 10).await.unwrap();
        assert_eq!(plain.chart_calls().len(), 2, "기본은 최신 쪽을 묻을 때마다 새로 받는다");

        let reusing = harness_reusing(monday_night(), Duration::ZERO, Charts::default(), Duration::from_secs(3));
        reusing.bars.page(k, None, 10).await.unwrap();
        reusing.clock.jump(2);
        let again = reusing.bars.page(k, None, 10).await.unwrap();
        assert_eq!(again.bars.len(), 10);
        assert_eq!(reusing.chart_calls().len(), 1, "3초 안의 최신 쪽은 메모리로 답한다");
        reusing.clock.jump(1);
        reusing.bars.page(k, None, 10).await.unwrap();
        assert_eq!(reusing.chart_calls().len(), 2, "3초가 지나면 다시 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_current_bar_that_closes_inside_the_reuse_window_is_fetched_again() {
        let reusing = harness_reusing(kst(date(2026, 11, 6), 20, 0, 8), Duration::ZERO, Charts::default(), Duration::from_secs(3));
        let k = key(SAMSUNG, Period::M1);
        let first = reusing.bars.page(k, None, 10).await.unwrap();
        assert!(first.current.is_some(), "장중 분봉은 진행 중 봉이 있다");
        reusing.clock.jump(2);
        reusing.bars.page(k, None, 10).await.unwrap();
        assert_eq!(reusing.chart_calls().len(), 2, "그 사이 진행 중 봉이 끝났으면 메모리로 답하지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_bar_held_back_in_its_grace_window_is_fetched_once_it_confirms_inside_the_reuse_window() {
        let reusing = harness_reusing(kst(date(2026, 11, 6), 19, 59, 1), Duration::ZERO, Charts::default(), Duration::from_secs(3));
        let k = key(SAMSUNG, Period::M1);
        let first = reusing.bars.page(k, None, 10).await.unwrap();
        let starts: Vec<_> = first.bars.iter().rev().take(2).map(|bar| bar.bucket.start()).collect();
        assert_eq!(starts, [kst(date(2026, 11, 6), 19, 58, 0), kst(date(2026, 11, 6), 19, 57, 0)], "막 끝난 19:58 봉은 2초 유예 동안에도 최신 쪽에 든다");
        assert_eq!(first.current.unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 59, 0));
        reusing.clock.jump(1);
        let again = reusing.bars.page(k, None, 10).await.unwrap();
        assert_eq!(reusing.chart_calls().len(), 2, "진행 중 봉은 그대로여도 유예 중이던 봉이 확정되면 다시 받는다");
        assert_eq!(again.bars.last().unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 58, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn an_older_page_refetches_the_latest_once_a_bar_held_back_in_its_grace_window_confirms() {
        let h = harness(kst(date(2026, 11, 6), 19, 59, 1), Duration::ZERO, Charts::default());
        let k = key(SAMSUNG, Period::M1);
        h.bars.page(k, None, 10).await.unwrap();
        h.clock.jump(1);
        let older = h.bars.page(k, Some(kst(date(2026, 11, 6), 19, 59, 0)), 10).await.unwrap();
        assert_eq!(h.chart_calls().len(), 2, "유예 중이던 봉이 확정되면 그 앞 쪽을 묻는 요청도 최신 쪽을 다시 받는다");
        assert_eq!(older.bars.last().unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 58, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn a_realtime_bar_for_the_grace_bar_keeps_the_unconfirmed_current_bar_pending() {
        let h = harness(kst(date(2026, 11, 6), 19, 59, 1), Duration::ZERO, Charts::default());
        let k = key(SAMSUNG, Period::M1);
        let first = h.bars.page(k, None, 10).await.unwrap();
        assert_eq!(first.current.unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 59, 0));
        let grace = Period::M1.bucket(kst(date(2026, 11, 6), 19, 58, 0));
        assert_eq!(h.bars.append_realtime(k, realtime(grace, 77_700)).await, Appended::Appended, "유예 봉은 캐시에 넣지 않아 실시간 확정 봉이 붙는다");
        h.clock.jump(69);
        let older = h.bars.page(k, Some(kst(date(2026, 11, 6), 20, 0, 0)), 10).await.unwrap();
        assert_eq!(h.chart_calls().len(), 2, "실시간 봉이 유예 봉을 채워도 진행 중이던 봉이 확정되면 최신 쪽을 다시 받는다");
        assert_eq!(older.bars.last().unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 59, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn stale_continuation_refollows_from_today() {
        let h = std_harness(Duration::ZERO);
        let k = key(SAMSUNG, Period::Day);
        let latest = h.bars.page(k, None, 600).await.unwrap();
        h.clock.jump(16 * 60);
        let older = h.bars.page(k, latest.next_before, 100).await.unwrap();
        assert_eq!(older.bars.len(), 100);
        let conts: Vec<_> = h.chart_calls().iter().map(|s| s.cont.clone()).collect();
        assert_eq!(conts, [None, None, Some("P600".to_string())]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_older_page_refetches_the_latest_only_when_the_held_current_bar_has_been_confirmed() {
        let friday_afternoon = kst(date(2026, 11, 6), 15, 0, 0);
        let h = harness(friday_afternoon, Duration::ZERO, Charts::default());
        let k = key(SAMSUNG, Period::Day);
        let latest = h.bars.page(k, None, 10).await.unwrap();
        assert_eq!(latest.current.unwrap().bucket.start(), midnight(date(2026, 11, 6)), "장 중에는 11-06 일봉이 진행 중 봉");
        let before = midnight(date(2026, 11, 7));

        let during_session = h.bars.page(k, Some(before), 3).await.unwrap();
        assert_eq!(during_session.bars.last().unwrap().bucket.start(), midnight(date(2026, 11, 5)));
        assert_eq!(h.chart_calls().len(), 1, "확정되기 전에는 과거 페이지가 키움을 부르지 않는다");

        h.clock.jump(11 * 3600);
        let below_current = h.bars.page(k, Some(midnight(date(2026, 11, 6))), 3).await.unwrap();
        assert_eq!(below_current.bars.last().unwrap().bucket.start(), midnight(date(2026, 11, 5)));
        assert_eq!(h.chart_calls().len(), 1, "확정된 진행 중 봉이 요청 구간 밖이면 키움을 부르지 않는다");
        let after_confirm = h.bars.page(k, Some(before), 3).await.unwrap();
        assert_eq!(after_confirm.bars.last().unwrap().bucket.start(), midnight(date(2026, 11, 6)), "확정된 봉이 결과에 든다");
        assert_eq!(h.chart_calls().len(), 2, "최신 페이지를 한 번 다시 받는다");

        h.bars.page(k, Some(before), 3).await.unwrap();
        assert_eq!(h.chart_calls().len(), 2, "진행 중 봉이 없어졌으니 더 받지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn next_before_is_null_at_the_origin() {
        let h = harness(monday_night(), Duration::ZERO, Charts { day: FakeChart::daily(700), week: FakeChart::weekly(10), ..Charts::default() });
        let k = key(SAMSUNG, Period::Day);
        let latest = h.bars.page(k, None, 500).await.unwrap();
        assert!(latest.next_before.is_some());
        let older = h.bars.page(k, latest.next_before, 500).await.unwrap();
        assert_eq!(older.bars.len(), 200);
        assert_eq!(older.next_before, None);
        assert_eq!(h.chart_calls().len(), 2);
        let again = h.bars.page(k, Some(older.bars[0].bucket.start()), 500).await.unwrap();
        assert!(again.bars.is_empty() && again.next_before.is_none());
        assert_eq!(h.chart_calls().len(), 2);

        let w = h.bars.page(key(SAMSUNG, Period::Week), None, 500).await.unwrap();
        assert_eq!((w.bars.len(), w.next_before), (10, None), "짧은 시리즈는 최신 페이지에서 끝난다");
    }

    #[tokio::test(start_paused = true)]
    async fn same_day_reopen_fetches_page_one_only() {
        let h = std_harness(Duration::ZERO);
        let k = key(SAMSUNG, Period::Week);
        h.bars.page(k, None, 500).await.unwrap();
        let again = h.bars.page(k, None, 500).await.unwrap();
        assert_eq!(again.bars.len(), 500);
        let calls = h.chart_calls();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[2].cont, None);
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_requests_for_one_key_share_one_kiwoom_call() {
        let h = std_harness(Duration::from_millis(400));
        let k = key(SAMSUNG, Period::Day);
        let (a, b, c) = tokio::join!(h.bars.page(k, None, 500), h.bars.page(k, None, 500), h.bars.page(k, None, 100));
        assert_eq!(a.as_ref().unwrap(), b.as_ref().unwrap());
        assert_eq!(c.unwrap().bars.len(), 100);
        assert_eq!(h.chart_calls().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_joined_request_with_a_bigger_limit_still_fills_its_limit() {
        let h = std_harness(Duration::from_millis(400));
        let k = key(SAMSUNG, Period::Week);
        let (small, big) = tokio::join!(h.bars.page(k, None, 100), h.bars.page(k, None, 500));
        assert_eq!((small.unwrap().bars.len(), big.unwrap().bars.len()), (100, 500));
        let conts: Vec<_> = h.chart_calls().into_iter().map(|s| s.cont).collect();
        assert_eq!(conts, [None, Some("P300".to_string())], "최신 페이지는 한 번만, 모자란 만큼만 이어 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn late_response_after_clear_all_does_not_revive_the_series() {
        let h = std_harness(Duration::from_secs(2));
        let k = key(SAMSUNG, Period::Day);
        let bars = h.bars.clone();
        let pending = tokio::spawn(async move { bars.page(k, None, 500).await });
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(h.bars.series_count(), 1);
        h.bars.clear_all();
        let page = pending.await.unwrap().unwrap();
        assert_eq!(page.bars.len(), 500, "요청한 브라우저에는 답한다");
        assert_eq!(h.bars.series_count(), 0, "응답이 시리즈를 새로 만들지 않는다");
        h.bars.page(k, None, 500).await.unwrap();
        assert_eq!(h.chart_calls().len(), 2, "비운 뒤에는 키움에서 다시 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn idle_series_are_evicted_after_ten_minutes() {
        let h = std_harness(Duration::ZERO);
        h.bars.page(key(SAMSUNG, Period::Day), None, 10).await.unwrap();
        h.clock.jump(9 * 60);
        h.bars.page(key(SAMSUNG, Period::Week), None, 10).await.unwrap();
        h.clock.jump(2 * 60);
        h.bars.evict_idle(&HashSet::new());
        assert_eq!(h.bars.series_count(), 1);
        h.clock.jump(9 * 60);
        h.bars.evict_idle(&HashSet::new());
        assert_eq!(h.bars.series_count(), 0);
    }

    fn realtime(bucket: domain::Bucket, close: u64) -> ConfirmedBar {
        let p = domain::Price::from_centi(close).unwrap();
        ConfirmedBar { bucket, ohlcv: domain::Ohlcv::try_new(p, p, p, p, domain::Volume(7)).unwrap(), source: BarSource::Realtime, needs_verify: false }
    }

    #[tokio::test(start_paused = true)]
    async fn held_series_survive_idle_eviction_and_take_realtime_bars() {
        let h = std_harness(Duration::ZERO);
        let k = key(SAMSUNG, Period::M1);
        let seed = h.bars.seed(k, Priority::Screen).await.unwrap();
        let newest = seed.tail.last().unwrap().bucket;
        assert_eq!(newest.start(), kst(date(2026, 11, 6), 19, 59, 0));
        h.clock.jump(11 * 60);
        h.bars.evict_idle(&HashSet::from([k]));
        assert_eq!(h.bars.series_count(), 1, "구독이 잡은 키는 내리지 않는다");

        let next = Period::M1.bucket(kst(date(2026, 11, 9), 8, 0, 0));
        assert_eq!(h.bars.append_realtime(k, realtime(next, 77_700)).await, Appended::Appended);
        assert_eq!(h.bars.append_realtime(k, realtime(next, 1)).await, Appended::NotAfterNewest, "같은 t는 다시 붙이지 않는다");
        assert_eq!(h.bars.append_realtime(k, realtime(newest, 1)).await, Appended::NotAfterNewest);
        let page = h.bars.page(k, Some(next.end()), 3).await.unwrap();
        let last = page.bars.last().unwrap();
        assert_eq!((last.bucket, last.source, last.ohlcv.close().centi()), (next, BarSource::Realtime, 77_700));

        h.bars.evict_idle(&HashSet::new());
        assert_eq!(h.bars.series_count(), 1, "방금 page 요청이 있었다");
        h.clock.jump(11 * 60);
        h.bars.evict_idle(&HashSet::new());
        assert_eq!(h.bars.series_count(), 0, "구독이 없으면 10분 뒤 내린다");
        assert_eq!(h.bars.append_realtime(k, realtime(next.next(), 1)).await, Appended::NoSeries);
    }

    #[tokio::test(start_paused = true)]
    async fn seed_always_fetches_and_kiwoom_replaces_realtime_bars() {
        let h = std_harness(Duration::ZERO);
        let k = key(SAMSUNG, Period::Day);
        h.bars.seed(k, Priority::Screen).await.unwrap();
        let today = Period::Day.bucket(midnight(date(2026, 11, 9)));
        h.bars.append_realtime(k, realtime(today, 5)).await;
        let calls = h.chart_calls().len();
        let seed = h.bars.seed(k, Priority::Recovery).await.unwrap();
        assert_eq!(h.chart_calls().len(), calls + 1, "시드는 메모리를 다시 쓰지 않는다");
        assert_eq!(seed.tail.last().unwrap().source, BarSource::Realtime, "키움에 없는 구간의 실시간 봉은 남는다");
        assert_eq!(seed.tail.len(), SEED_TAIL);
    }

    #[tokio::test(start_paused = true)]
    async fn unknown_symbols_are_rejected() {
        let h = std_harness(Duration::ZERO);
        assert_eq!(h.bars.page(key("000660", Period::Day), None, 10).await, Err(BarError::UnknownSymbol));
        assert!(h.chart_calls().is_empty(), "목록에 없으면 키움을 부르지 않는다");
        assert_eq!(h.bars.page(key(EMPTY_ROW, Period::Day), None, 10).await, Err(BarError::UnknownSymbol));
        assert_eq!(h.bars.page(key(EMPTY_ROW, Period::M5), None, 10).await, Err(BarError::UnknownSymbol));
    }

    fn body(s: &Sent) -> serde_json::Value {
        serde_json::from_str(&s.body).unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn each_venue_is_its_own_series_with_its_own_code() {
        let h = std_harness(Duration::ZERO);
        for v in [Venue::Krx, Venue::Combined, Venue::Nxt] {
            h.bars.page(venue_key(SAMSUNG, v, Period::Day), None, 10).await.unwrap();
        }
        h.bars.page(venue_key(SAMSUNG, Venue::Krx, Period::Day), None, 10).await.unwrap();
        h.bars.page(venue_key(SAMSUNG, Venue::Krx, Period::M1), None, 10).await.unwrap();
        let sent: Vec<_> = h.chart_calls().iter().map(|s| (s.api_id.market().unwrap(), body(s)["stk_cd"].as_str().unwrap().to_owned())).collect();
        let want = [(ApiId::Ka10081, "005930"), (ApiId::Ka10081, "005930_AL"), (ApiId::Ka10081, "005930_NX"), (ApiId::Ka10081, "005930"), (ApiId::Ka10080, "005930")];
        assert_eq!(sent, want.map(|(a, c)| (a, c.to_owned())), "KRX를 받아도 통합은 따로 받는다");
        assert_eq!(h.bars.series_count(), 4);
    }

    #[tokio::test(start_paused = true)]
    async fn minute_latest_page_is_one_call_with_today_and_tic_scope() {
        let h = std_harness(Duration::ZERO);
        let p = h.bars.page(venue_key(SAMSUNG, Venue::Nxt, Period::M1), None, 500).await.unwrap();
        assert_eq!(p.bars.len(), 500);
        assert_eq!(p.bars.last().unwrap().bucket.start(), kst(date(2026, 11, 6), 19, 59, 0));
        assert_eq!(p.current, None, "금요일 봉은 모두 확정");
        assert_contiguous_asc(&p.bars);
        let calls = h.chart_calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].api_id, ApiId::Ka10080);
        assert_eq!(body(&calls[0]), json!({"stk_cd": "005930_NX", "tic_scope": "1", "upd_stkpc_tp": "1", "base_dt": "20261109"}));
    }

    #[tokio::test(start_paused = true)]
    async fn index_minutes_use_ka20005() {
        let h = std_harness(Duration::ZERO);
        let p = h.bars.page(key("IDX:001", Period::M30), None, 100).await.unwrap();
        assert_eq!(p.bars.len(), 100);
        let calls = h.chart_calls();
        assert_eq!(calls[0].api_id, ApiId::Ka20005);
        assert_eq!(body(&calls[0]), json!({"inds_cd": "001", "tic_scope": "30", "base_dt": "20261109"}));
    }

    #[tokio::test(start_paused = true)]
    async fn minutes_end_where_kiwoom_ends_the_chain() {
        let h = harness(monday_night(), Duration::ZERO, Charts { minute: FakeChart::minutes(1500), ..Charts::default() });
        let k = venue_key(SAMSUNG, Venue::Combined, Period::M1);
        let latest = h.bars.page(k, None, 500).await.unwrap();
        assert!(latest.next_before.is_some());
        let older = h.bars.page(k, latest.next_before, 1000).await.unwrap();
        assert_eq!(older.bars.len(), 1000);
        assert_eq!(older.next_before, None, "cont-yn: N이 1년 끝이다");
        assert_eq!(h.chart_calls().len(), 2);
        let again = h.bars.page(k, Some(older.bars[0].bucket.start()), 500).await.unwrap();
        assert!(again.bars.is_empty() && again.next_before.is_none());
        assert_eq!(h.chart_calls().len(), 2);
    }

    /// 오래된 봉일수록 1원씩 비싸다(`FakeChart::respond`). 기준이 하나면 이웃한 두 봉의 종가 차이는 언제나 1원이다.
    fn assert_one_basis(bars: &[ConfirmedBar]) {
        let bad: Vec<_> = bars.windows(2).filter(|w| w[0].ohlcv.close().centi() != w[1].ohlcv.close().centi() + 100).map(|w| (w[1].bucket.start(), w[0].ohlcv.close().centi(), w[1].ohlcv.close().centi())).collect();
        assert!(bad.is_empty(), "수정주가 기준이 섞였다: {:?}", &bad[..bad.len().min(3)]);
    }

    #[tokio::test(start_paused = true)]
    async fn stale_stock_minute_continuation_keeps_todays_adjustment_basis() {
        let minute = FakeChart { rights_on: Some(date(2026, 11, 6)), ..FakeChart::minutes(3000) };
        let h = harness(monday_night(), Duration::ZERO, Charts { minute, ..Charts::default() });
        let k = venue_key(SAMSUNG, Venue::Nxt, Period::M1);
        // 첫 페이지 900봉에는 권리발생 전날(11-05) 봉이 들어 있다.
        let latest = h.bars.page(k, None, 900).await.unwrap();
        h.clock.jump(16 * 60);
        let older = h.bars.page(k, latest.next_before, 1000).await.unwrap();
        assert_eq!(older.bars.len(), 1000);
        let cached = h.bars.page(k, Some(latest.bars.last().unwrap().bucket.start().plus_secs(1)), 900).await.unwrap();
        assert_eq!(cached.bars.len(), latest.bars.len());
        let changed = cached.bars.iter().zip(&latest.bars).filter(|(a, b)| a != b).count();
        assert_eq!(changed, 0, "이미 보낸 봉의 가격이 바뀌지 않는다");
        let all = [older.bars.clone(), latest.bars.clone()].concat();
        assert_contiguous_asc(&all);
        assert_one_basis(&all);
        let calls = h.chart_calls();
        assert!(calls.iter().all(|c| body(c)["base_dt"] == "20261109"), "주식 분봉은 오늘 기준만 쓴다: {:?}", calls.iter().map(|c| body(c)["base_dt"].clone()).collect::<Vec<_>>());
        let conts: Vec<_> = calls.iter().map(|c| c.cont.clone()).collect();
        assert_eq!(conts, [None, None, Some("P900".to_string()), Some("P1800".to_string())], "묵은 키는 오늘부터 다시 따라간다");
    }

    #[tokio::test(start_paused = true)]
    async fn stale_index_minute_continuation_jumps_to_the_oldest_date() {
        let h = std_harness(Duration::ZERO);
        let k = key("IDX:001", Period::M1);
        let latest = h.bars.page(k, None, 500).await.unwrap();
        h.clock.jump(16 * 60);
        // 첫 페이지 900봉의 가장 이른 봉은 11-05 17:00이다(11-06 720봉 + 11-05 180봉).
        let older = h.bars.page(k, latest.next_before, 1000).await.unwrap();
        assert_eq!(older.bars.len(), 1000);
        let calls = h.chart_calls();
        assert_eq!(calls.len(), 2, "지수는 묵은 키에서 한 번 건너뛰어 받는다");
        assert_eq!((calls[1].cont.as_deref(), body(&calls[1])["base_dt"].as_str()), (None, Some("20261105")));
        let all = [older.bars.clone(), latest.bars.clone()].concat();
        assert_contiguous_asc(&all);
        assert!(all.windows(2).all(|w| w[1].bucket.start().unix() - w[0].bucket.start().unix() == 60 || w[1].bucket.start().kst_date() != w[0].bucket.start().kst_date()), "겹친 날에 구멍이 없다");
        assert_eq!(older.next_before, Some(older.bars[0].bucket.start()));

        // 건너뛴 조회가 준 키로 이어 받는다. 본문도 그 조회와 같다.
        h.bars.page(k, older.next_before, 1000).await.unwrap();
        let calls = h.chart_calls();
        assert_eq!(calls.len(), 3);
        assert_eq!((calls[2].cont.as_deref(), body(&calls[2])["base_dt"].as_str()), (Some("P1620"), Some("20261105")));
    }

    #[tokio::test(start_paused = true)]
    async fn nxt_is_rejected_before_kiwoom_for_symbols_not_on_nxt() {
        let h = std_harness(Duration::ZERO);
        let r = h.bars.page(venue_key(NOT_ON_NXT, Venue::Nxt, Period::Day), None, 10).await;
        assert!(matches!(&r, Err(BarError::BadRequest(m)) if m.contains("NXT에서 거래되지 않는 종목입니다")), "{r:?}");
        assert!(h.chart_calls().is_empty(), "키움을 부르지 않는다");
        assert_eq!(h.bars.series_count(), 0, "시리즈도 만들지 않는다");
        h.bars.page(venue_key(NOT_ON_NXT, Venue::Krx, Period::Day), None, 10).await.unwrap();
        assert_eq!(h.chart_calls().len(), 1, "KRX는 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn kiwoom_overwrites_same_t_and_merge_keeps_order() {
        let b = |d: u8, close: u64| {
            let p = |v| domain::Price::from_centi(v).unwrap();
            ConfirmedBar::from_kiwoom(
                Period::Day.bucket(midnight(date(2026, 11, d))),
                domain::Ohlcv::try_new(p(close), p(close), p(close), p(close), domain::Volume(1)).unwrap(),
            )
        };
        let merged = merge(vec![b(3, 1), b(4, 1), b(5, 1)], vec![b(5, 9), b(6, 9)]);
        let closes: Vec<_> = merged.iter().map(|x| x.ohlcv.close().centi()).collect();
        assert_eq!(closes, [1, 1, 9, 9]);
        assert_contiguous_asc(&merged);
    }
    fn quarterly_harness(pages: Vec<Vec<(&str, [u64; 5])>>, failure: Arc<Mutex<Option<usize>>>) -> Harness {
        quarterly_cursor_harness(pages, failure, false)
    }

    fn quarterly_cursor_harness(pages: Vec<Vec<(&str, [u64; 5])>>, failure: Arc<Mutex<Option<usize>>>, same_key: bool) -> Harness {
        let pages: Vec<Vec<_>> = pages.into_iter().map(|p| p.into_iter().map(|(dt, values)| (dt.to_owned(), values)).collect()).collect();
        let sent_pages = AtomicUsize::new(0);
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            assert!(matches!(s.api_id.market(), Some(ApiId::Ka10083 | ApiId::Ka20008)));
            let offset: usize = if same_key { sent_pages.fetch_add(1, Ordering::SeqCst) } else { s.cont.as_deref().unwrap_or("0").parse().unwrap() };
            if *failure.lock().unwrap() == Some(offset) {
                return crate::kiwoom::rest::testing::status(500, json!({}));
            }
            let rows: Vec<_> = pages[offset].iter().map(|(dt, [o, h, l, c, v])| json!({
                "dt": dt, "open_pric": o.to_string(), "high_pric": h.to_string(), "low_pric": l.to_string(), "cur_prc": c.to_string(), "trde_qty": v.to_string()
            })).collect();
            let next = (offset + 1 < pages.len()).then(|| if same_key { "1".to_owned() } else { (offset + 1).to_string() });
            ok(json!({array_of(s.api_id.market().unwrap()): rows, "return_code": 0}), next.as_deref())
        }));
        let clock = Clock::fake(kst(date(2026, 5, 20), 12, 0, 0));
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        Harness { fake, bars: Arc::new(BarService::new(rest, symbols, clock.clone())), clock }
    }

    fn quarter_pages() -> Vec<Vec<(&'static str, [u64; 5])>> {
        vec![
            vec![("20260504", [210, 240, 200, 230, 50])],
            vec![("20260401", [190, 220, 180, 210, 40]), ("20260303", [140, 200, 130, 190, 30])],
            vec![("20260303", [140, 200, 130, 190, 30]), ("20260202", [120, 170, 90, 140, 20])],
            vec![("20260102", [100, 150, 80, 120, 10]), ("20251201", [70, 140, 60, 100, 3])],
            vec![("20251201", [70, 140, 60, 100, 3]), ("20251103", [50, 110, 40, 70, 2])],
            vec![("20251001", [30, 70, 20, 50, 1]), ("20250925", [10, 40, 5, 30, 7])],
        ]
    }

    fn prices(row: &PeriodBar) -> [u64; 5] {
        let b = row.ohlcv;
        [b.open().centi(), b.high().centi(), b.low().centi(), b.close().centi(), b.volume().0]
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_pages_hold_boundary_months_deduplicate_and_keep_listing_quarter() {
        for symbol in [SAMSUNG, "IDX:001"] {
            let h = quarterly_harness(quarter_pages(), Arc::new(Mutex::new(None)));
            let k = key(symbol, Period::Quarter);
            let first = h.bars.page(k, None, 1).await.unwrap();
            let scale = if symbol == SAMSUNG { 100 } else { 1 };
            assert_eq!(prices(&first.current.unwrap()), [190 * scale, 240 * scale, 180 * scale, 230 * scale, 90]);
            assert_eq!(first.bars[0].bucket.start(), midnight(date(2026, 1, 1)));
            assert_eq!(prices(&PeriodBar { bucket: first.bars[0].bucket, ohlcv: first.bars[0].ohlcv }), [100 * scale, 200 * scale, 80 * scale, 190 * scale, 60]);
            if symbol == SAMSUNG {
                h.clock.jump(CONT_FRESH_SECS + 1);
            }
            let older = h.bars.page(k, first.next_before, 10).await.unwrap();
            assert_eq!(older.next_before, None);
            assert_eq!(older.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), [midnight(date(2025, 7, 1)), midnight(date(2025, 10, 1))]);
            assert_eq!(older.bars[0].ohlcv.volume().0, 7);
            assert_eq!(older.bars[1].ohlcv.volume().0, 6);
            assert_eq!(older.bars[1].ohlcv.open().centi(), 30 * scale);
            assert_eq!(older.bars[1].ohlcv.close().centi(), 100 * scale);
            assert!(older.current.is_none());
            assert!(h.chart_calls().iter().all(|c| serde_json::from_str::<serde_json::Value>(&c.body).unwrap()["base_dt"] == "20260520"));
            h.clock.jump(CONT_FRESH_SECS + 1);
            let refreshed = h.bars.page(k, None, 10).await.unwrap();
            assert_eq!(refreshed.bars.len(), 3);
            assert_eq!(refreshed.bars[2], first.bars[0]);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_initial_and_mid_page_failure_never_seed_or_return_a_partial_quarter() {
        for failed_page in [0, 1, 3] {
            let failure = Arc::new(Mutex::new(Some(failed_page)));
            let h = quarterly_harness(quarter_pages(), failure.clone());
            let k = key(SAMSUNG, Period::Quarter);
            let result = if failed_page < 2 {
                h.bars.seed(k, Priority::Screen).await.map(|_| ())
            } else {
                h.bars.page(k, None, 1).await.map(|_| ())
            };
            assert!(matches!(result, Err(BarError::Source(_))), "page {failed_page}: {result:?}");
            let slot = h.bars.slot(k);
            let s = slot.series.lock().await;
            assert!(s.bars.is_empty());
            if failed_page < 2 {
                assert!(s.current.is_none());
            }
            drop(s);
            *failure.lock().unwrap() = None;
            tokio::time::sleep(Duration::from_secs(31)).await;
            let recovered = h.bars.page(k, None, 10).await.unwrap();
            assert_eq!(recovered.bars.len(), 3);
            assert_eq!(recovered.bars.last().unwrap().ohlcv.volume().0, 60);
            assert_eq!(recovered.current.unwrap().ohlcv.volume().0, 90);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_normal_missing_months_and_empty_history_are_not_failures() {
        for pages in [vec![vec![]], vec![vec![("20260303", [100, 150, 80, 120, 10])], vec![("20251201", [70, 140, 60, 100, 3])]]] {
            let h = quarterly_harness(pages, Arc::new(Mutex::new(None)));
            let page = h.bars.page(key(SAMSUNG, Period::Quarter), None, 10).await.unwrap();
            assert!(page.current.is_none());
            assert!(page.next_before.is_none());
            assert!(page.bars.is_empty() || page.bars.last().unwrap().ohlcv.volume().0 == 10);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_venues_keep_their_monthly_contract_and_separate_caches() {
        let h = quarterly_harness(quarter_pages(), Arc::new(Mutex::new(None)));
        for (venue, code) in [(Venue::Combined, "005930_AL"), (Venue::Krx, "005930"), (Venue::Nxt, "005930_NX")] {
            h.bars.seed(venue_key(SAMSUNG, venue, Period::Quarter), Priority::Screen).await.unwrap();
            let call = h.chart_calls().last().unwrap().clone();
            assert_eq!(call.api_id, ApiId::Ka10083);
            assert_eq!(body(&call), json!({"stk_cd": code, "base_dt": "20260520", "upd_stkpc_tp": "1"}));
        }
        assert_eq!(h.bars.series_count(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn first_quarter_can_be_cached_after_realtime_confirmation() {
        let h = quarterly_harness(vec![vec![("20260504", [120, 160, 100, 150, 20])]], Arc::new(Mutex::new(None)));
        let k = key(SAMSUNG, Period::Quarter);
        let seed = h.bars.seed(k, Priority::Screen).await.unwrap();
        assert!(seed.tail.is_empty());
        let current = seed.current.unwrap();
        h.clock.jump(current.bucket.confirm_at().unix() - h.clock.now().unix());
        let bar = ConfirmedBar { bucket: current.bucket, ohlcv: current.ohlcv, source: BarSource::Realtime, needs_verify: true };
        assert_eq!(h.bars.append_realtime(k, bar).await, Appended::Appended);
        let cached = h.bars.page(k, Some(current.bucket.end()), 1).await.unwrap();
        assert_eq!(cached.bars, vec![bar]);
        assert!(cached.current.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn monthly_overlap_cannot_replace_an_already_completed_quarter_with_one_month() {
        let pages = vec![
            vec![("20260504", [210, 240, 200, 230, 50]), ("20260401", [190, 220, 180, 210, 40])],
            vec![("20260401", [190, 220, 180, 210, 40]), ("20260303", [140, 200, 130, 190, 30]), ("20260202", [120, 170, 90, 140, 20]), ("20260102", [100, 150, 80, 120, 10])],
        ];
        let h = quarterly_harness(pages, Arc::new(Mutex::new(None)));
        let page = h.bars.page(key(SAMSUNG, Period::Quarter), None, 10).await.unwrap();
        assert_eq!(page.bars.len(), 1);
        assert_eq!(page.bars[0].ohlcv.volume().0, 60);
        assert_eq!(page.current.unwrap().ohlcv.volume().0, 90);
        assert_eq!(h.chart_calls().len(), 2);
    }

    struct MonthlyLoop {
        older: bool,
        empty: bool,
        changing_keys: bool,
        healthy: bool,
        calls: usize,
    }

    fn monthly_loop_harness(script: Arc<Mutex<MonthlyLoop>>) -> Harness {
        let reply = script.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            assert_eq!(s.api_id, ApiId::Ka10083);
            let other = s.body.contains("000660");
            let mut script = reply.lock().unwrap();
            let (months, next) = if script.healthy || other {
                (vec![("20260504", 50), ("20260401", 40), ("20260303", 30), ("20260202", 20), ("20260102", 10), ("20251201", 3), ("20251103", 2), ("20251001", 1)], None)
            } else {
                script.calls += 1;
                if script.older && s.cont.is_none() {
                    (vec![("20260504", 50), ("20260401", 40), ("20260303", 30), ("20260202", 20), ("20260102", 10)], Some("1".to_owned()))
                } else if script.calls >= 20 {
                    (vec![], None)
                } else {
                    let months = if script.empty { vec![] } else if script.older { vec![("20251201", 3)] } else { vec![("20260504", 50)] };
                    (months, Some(if script.changing_keys { script.calls.to_string() } else { "1".to_owned() }))
                }
            };
            let rows: Vec<_> = months.into_iter().map(|(dt, volume)| json!({"dt": dt, "open_pric": "100", "high_pric": "150", "low_pric": "80", "cur_prc": "120", "trde_qty": volume.to_string()})).collect();
            ok(json!({"stk_mth_pole_chart_qry": rows, "return_code": 0}), next.as_deref())
        }));
        let clock = Clock::fake(kst(date(2026, 5, 20), 12, 0, 0));
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build([SAMSUNG, "000660"].into_iter().map(|code| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: code.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }).collect()));
        Harness { fake, bars: Arc::new(BarService::new(rest, symbols, clock.clone())), clock }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_stalled_chains_fail_locally_release_the_series_and_recover() {
        for older in [false, true] {
            for empty in [false, true] {
                for changing_keys in [false, true] {
                    let script = Arc::new(Mutex::new(MonthlyLoop { older, empty, changing_keys, healthy: false, calls: 0 }));
                    let h = monthly_loop_harness(script.clone());
                    let k = key(SAMSUNG, Period::Quarter);
                    let first = if older { Some(h.bars.page(k, None, 1).await.unwrap()) } else { None };
                    let cached = first.as_ref().map(|p| p.bars.clone()).unwrap_or_default();
                    let result = if let Some(first) = &first { h.bars.page(k, first.next_before, 1).await.map(|_| ()) } else { h.bars.seed(k, Priority::Screen).await.map(|_| ()) };
                    assert!(result.is_err(), "stalled continuation must fail before the test's 20th-call end marker: older={older} empty={empty} changing_keys={changing_keys}, result={result:?}");
                    let body = crate::http::Lookup::Bars.failure(result.unwrap_err(), h.clock.now()).into_body();
                    assert_eq!(body.code, crate::api::ApiErrorCode::KiwoomUnavailable);
                    assert!(!body.manual_action_required);
                    assert!(script.lock().unwrap().calls <= 10, "a successful HTTP loop must have a finite request budget");
                    let slot = h.bars.slot(k);
                    let s = slot.series.try_lock().expect("failed request releases the series lock");
                    assert_eq!(s.bars, cached);
                    assert!(!s.reached_origin);
                    if !older {
                        assert!(s.current.is_none());
                    }
                    drop(s);
                    let other = h.bars.page(key("000660", Period::Quarter), None, 10).await.unwrap();
                    assert_eq!(other.bars.len(), 2);
                    assert_eq!(other.current.unwrap().ohlcv.volume().0, 90);
                    script.lock().unwrap().healthy = true;
                    let recovered = h.bars.page(k, first.and_then(|p| p.next_before), 10).await.unwrap();
                    assert_eq!(recovered.bars[0].ohlcv.volume().0, 6);
                    let s = slot.series.lock().await;
                    assert_eq!(s.bars.last().unwrap().ohlcv.volume().0, 60);
                    assert!(s.reached_origin);
                }
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_finite_overlap_empty_pages_and_reused_keys_keep_moving_older() {
        for same_key in [false, true] {
            let pages = vec![
                vec![("20260504", [210, 240, 200, 230, 50])],
                vec![("20260504", [210, 240, 200, 230, 50])],
                vec![],
                vec![("20260401", [190, 220, 180, 210, 40]), ("20260303", [140, 200, 130, 190, 30])],
                vec![],
                vec![("20260303", [140, 200, 130, 190, 30]), ("20260202", [120, 170, 90, 140, 20])],
                vec![("20260102", [100, 150, 80, 120, 10])],
                vec![],
            ];
            let h = quarterly_cursor_harness(pages, Arc::new(Mutex::new(None)), same_key);
            let page = h.bars.page(key(SAMSUNG, Period::Quarter), None, 10).await.unwrap();
            assert_eq!(page.bars.len(), 1);
            assert_eq!(page.bars[0].ohlcv.volume().0, 60);
            assert_eq!(page.current.unwrap().ohlcv.volume().0, 90);
            assert!(page.next_before.is_none());
            assert_eq!(h.chart_calls().len(), 8);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn quarterly_failed_reseed_preserves_previously_confirmed_history() {
        let script = Arc::new(Mutex::new(MonthlyLoop { older: false, empty: false, changing_keys: false, healthy: true, calls: 0 }));
        let h = monthly_loop_harness(script.clone());
        let k = key(SAMSUNG, Period::Quarter);
        let previous = h.bars.page(k, None, 10).await.unwrap();
        script.lock().unwrap().healthy = false;
        assert!(matches!(h.bars.seed(k, Priority::Screen).await, Err(BarError::IncompleteHistory)));
        let slot = h.bars.slot(k);
        let s = slot.series.try_lock().expect("failed reseed releases the series lock");
        assert_eq!(s.bars, previous.bars);
        assert_eq!(s.current, previous.current);
        assert!(s.reached_origin);
    }

    fn scripted_daily_harness(
        handler: impl Fn(&Sent, usize) -> (Vec<&'static str>, Option<String>) + Send + Sync + 'static,
    ) -> Harness {
        let calls = AtomicUsize::new(0);
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            let call = calls.fetch_add(1, Ordering::SeqCst);
            let (dates, next) = handler(s, call);
            let rows: Vec<_> = dates
                .into_iter()
                .map(|dt| json!({"dt": dt, "open_pric": "1000", "high_pric": "1010", "low_pric": "990", "cur_prc": "1005", "trde_qty": "10"}))
                .collect();
            ok(json!({array_of(s.api_id.market().unwrap()): rows, "return_code": 0}), next.as_deref())
        }));
        let clock = Clock::fake(monday_night());
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: SAMSUNG.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        Harness { fake, bars: Arc::new(BarService::new(rest, symbols, clock.clone())), clock }
    }

    #[tokio::test(start_paused = true)]
    async fn an_older_page_that_fails_answers_with_the_bars_already_received_and_without_them_fails() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |s| match (s.api_id == ApiId::Au10001, s.cont.as_deref()) {
            (true, _) => token(1),
            (false, None) => ok(json!({array_of(s.api_id.market().unwrap()): [
                {"dt": "20261106", "open_pric": "1000", "high_pric": "1010", "low_pric": "990", "cur_prc": "1005", "trde_qty": "10"},
                {"dt": "20261105", "open_pric": "1000", "high_pric": "1010", "low_pric": "990", "cur_prc": "1005", "trde_qty": "10"},
            ], "return_code": 0}), Some("P2")),
            (false, Some(_)) => crate::kiwoom::rest::testing::status(503, json!({})),
        }));
        let clock = Clock::fake(monday_night());
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: SAMSUNG.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        let bars = BarService::new(rest, symbols, clock.clone());

        let page = bars.page(key(SAMSUNG, Period::Day), None, 10).await.unwrap();
        assert_eq!(page.bars.len(), 2, "받은 최신 쪽까지는 답한다");
        let older = page.bars[0].bucket.start();
        assert!(bars.page(key(SAMSUNG, Period::Day), Some(older), 10).await.is_err(), "그보다 앞은 받은 봉이 없어 실패를 그대로 준다");
    }

    #[tokio::test(start_paused = true)]
    async fn extend_older_stops_when_continuation_returns_an_empty_page_with_more() {
        let h = scripted_daily_harness(|s, _| match s.cont.as_deref() {
            None => (vec!["20261106", "20261105"], Some("P2".to_owned())),
            Some(_) => (vec![], Some("P2".to_owned())),
        });
        let page = h.bars.page(key(SAMSUNG, Period::Day), None, 10).await.unwrap();
        assert_eq!(page.bars.len(), 2);
        assert_eq!(page.next_before, None);
        assert_eq!(h.chart_calls().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn follow_from_stops_when_oldest_stagnates_with_repeated_or_changing_cursor() {
        for changing_cursor in [false, true] {
            let h = scripted_daily_harness(move |s, call| {
                let next = Some(if changing_cursor { format!("K{call}") } else { "NEXT".to_owned() });
                match s.cont.as_deref() {
                    None => (vec!["20261106", "20261105"], next),
                    Some(_) => (vec!["20261106", "20261105"], next),
                }
            });
            let page = h.bars.page(key(SAMSUNG, Period::Day), None, 10).await.unwrap();
            assert_eq!(page.bars.len(), 2);
            assert_eq!(page.next_before, None);
            assert!(h.chart_calls().len() <= 4, "changing_cursor={changing_cursor} calls={}", h.chart_calls().len());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn follow_from_stops_at_the_maximum_page_limit() {
        let start = date(2026, 11, 6);
        let calls = AtomicUsize::new(0);
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            let step = calls.fetch_add(1, Ordering::SeqCst);
            let day = start.add_days(-(step as i64));
            let rows = vec![json!({"dt": day.yyyymmdd(), "open_pric": "1000", "high_pric": "1010", "low_pric": "990", "cur_prc": "1005", "trde_qty": "10"})];
            ok(json!({array_of(s.api_id.market().unwrap()): rows, "return_code": 0}), Some(&format!("P{}", step + 1)))
        }));
        let clock = Clock::fake(monday_night());
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: SAMSUNG.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        let bars = BarService::new(rest, symbols, clock);
        let page = bars.page(key(SAMSUNG, Period::Day), None, MAX_PAGINATION_PAGES + 50).await.unwrap();
        assert_eq!(page.next_before, None);
        assert_eq!(fake.market_sent().len(), MAX_PAGINATION_PAGES + 1);
    }

    #[tokio::test]
    async fn require_feature_allows_supported_and_rejects_missing_feature() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| unreachable!()));
        let clock = Clock::fake(monday_night());
        let rest = KiwoomRest::new(Arc::new(fake), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock);
        assert_eq!(require_feature(&rest, MarketFeature::Quotes), Ok(()));

        struct EmptySource;
        impl MarketSource for EmptySource {
            fn features(&self) -> crate::market_source::MarketFeatures {
                crate::market_source::MarketFeatures::NONE
            }
            fn outage(&self) -> Option<SourceError> { None }
            fn list_outage(&self) -> Option<SourceError> { None }
            fn until_outage(&self) -> futures::future::BoxFuture<'_, SourceError> { Box::pin(std::future::pending()) }
            fn until_list_outage(&self) -> futures::future::BoxFuture<'_, SourceError> { Box::pin(std::future::pending()) }
            fn directory(&self, _: Priority) -> futures::future::BoxFuture<'_, Result<Directory, SourceError>> { unreachable!() }
            fn fundamentals(&self, _: domain::StockCode, _: Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::StockFundamentals>, SourceError>> { unreachable!() }
            fn quotes(&self, _: Vec<(domain::StockCode, Venue)>, _: Priority) -> futures::future::BoxFuture<'_, Result<Vec<crate::market_source::QuoteRow>, SourceError>> { unreachable!() }
            fn day_summary(&self, _: domain::StockCode, _: Venue, _: Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::DaySummary, SourceError>> { unreachable!() }
            fn chart_page(&self, _: SeriesKey, _: domain::KstDate, _: Option<Cursor>, _: Priority, _: MergeScope) -> futures::future::BoxFuture<'_, Result<crate::market_source::ChartPage, SourceError>> { unreachable!() }
            fn order_book(&self, _: domain::StockCode, _: Venue, _: Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::OrderBookSnapshot, SourceError>> { unreachable!() }
            fn trades_page(&self, _: domain::StockCode, _: Venue, _: Option<Cursor>, _: Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::TradePrint>, SourceError>> { unreachable!() }
            fn program_trades_page(&self, _: domain::StockCode, _: domain::KstDate, _: Option<Cursor>, _: Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::ProgramTradePoint>, SourceError>> { unreachable!() }
        }
        assert_eq!(require_feature(&EmptySource, MarketFeature::Quotes), Err(BarError::Unsupported(MarketFeature::Quotes)));
    }

    fn minute60_harness(now: KstTime, pages: Vec<Vec<(&str, [u64; 5])>>) -> Harness {
        let pages: Vec<Vec<_>> = pages.into_iter().map(|p| p.into_iter().map(|(tm, values)| (tm.to_owned(), values)).collect()).collect();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            let api = s.api_id.market().unwrap();
            assert!(matches!(api, ApiId::Ka10080 | ApiId::Ka20005), "{api:?}");
            let req_body: serde_json::Value = serde_json::from_str(&s.body).unwrap();
            assert_eq!(req_body["tic_scope"], "60");
            let offset: usize = s.cont.as_deref().unwrap_or("0").parse().unwrap();
            let rows: Vec<_> = pages[offset]
                .iter()
                .map(|(tm, [o, h, l, c, v])| json!({
                    "cntr_tm": tm,
                    "open_pric": o.to_string(),
                    "high_pric": h.to_string(),
                    "low_pric": l.to_string(),
                    "cur_prc": c.to_string(),
                    "trde_qty": v.to_string(),
                }))
                .collect();
            let next = (offset + 1 < pages.len()).then(|| (offset + 1).to_string());
            ok(json!({array_of(api): rows, "return_code": 0}), next.as_deref())
        }));
        let clock = Clock::fake(now);
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::parse(SAMSUNG).unwrap(), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
        Harness { fake, bars: Arc::new(BarService::new(rest, symbols, clock.clone())), clock }
    }

    #[tokio::test(start_paused = true)]
    async fn m120_and_m240_rollup_from_60m_holds_split_buckets_and_sends_tic_scope_60() {
        let now = kst(date(2026, 11, 9), 12, 30, 0);
        let pages = vec![
            vec![
                ("20261109120000", [500, 560, 490, 540, 50]),
                ("20261109110000", [420, 480, 410, 470, 40]),
            ],
            vec![
                ("20261109100000", [380, 450, 360, 420, 30]),
                ("20261109090000", [340, 390, 320, 370, 20]),
            ],
            vec![
                ("20261109080000", [300, 350, 290, 330, 10]),
                ("20261106150000", [260, 280, 240, 270, 8]),
                ("20261106140000", [220, 270, 210, 250, 7]),
            ],
        ];

        for symbol in [SAMSUNG, "IDX:001"] {
            let scale = if symbol == SAMSUNG { 100 } else { 1 };

            let h120 = minute60_harness(now, pages.clone());
            let k120 = key(symbol, Period::M120);
            let raw_page1 = h120.bars.fetch(k120, now.kst_date(), None, Priority::Screen).await.unwrap();
            assert_eq!(raw_page1.rows.iter().map(|r| r.bucket.start()).collect::<Vec<_>>(), [kst(date(2026, 11, 9), 12, 0, 0)]);
            let raw_page2 = h120.bars.fetch(k120, now.kst_date(), raw_page1.next.as_ref(), Priority::Screen).await.unwrap();
            assert_eq!(raw_page2.rows.iter().map(|r| r.bucket.start()).collect::<Vec<_>>(), [kst(date(2026, 11, 9), 10, 0, 0)]);
            assert_eq!(prices(&raw_page2.rows[0]), [380 * scale, 480 * scale, 360 * scale, 470 * scale, 70]);

            let h120_full = minute60_harness(now, pages.clone());
            let first = h120_full.bars.page(k120, None, 1).await.unwrap();
            assert_eq!(first.current.unwrap().bucket.start(), kst(date(2026, 11, 9), 12, 0, 0));
            assert_eq!(first.bars.len(), 1);
            assert_eq!(first.bars[0].bucket.start(), kst(date(2026, 11, 9), 10, 0, 0));
            assert_eq!(prices(&PeriodBar { bucket: first.bars[0].bucket, ohlcv: first.bars[0].ohlcv }), [380 * scale, 480 * scale, 360 * scale, 470 * scale, 70]);
            let older = h120_full.bars.page(k120, first.next_before, 10).await.unwrap();
            assert_eq!(older.next_before, None);
            assert_eq!(older.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), [kst(date(2026, 11, 6), 14, 0, 0), kst(date(2026, 11, 9), 8, 0, 0)]);
            assert_eq!(prices(&PeriodBar { bucket: older.bars[0].bucket, ohlcv: older.bars[0].ohlcv }), [220 * scale, 280 * scale, 210 * scale, 270 * scale, 15]);
            assert_eq!(prices(&PeriodBar { bucket: older.bars[1].bucket, ohlcv: older.bars[1].ohlcv }), [300 * scale, 390 * scale, 290 * scale, 370 * scale, 30]);
            for call in h120_full.chart_calls() {
                let req = body(&call);
                assert_eq!(req["tic_scope"], "60");
                assert_ne!(req["tic_scope"], "120");
                assert_ne!(req["tic_scope"], "240");
            }

            let h240 = minute60_harness(now, pages.clone());
            let k240 = key(symbol, Period::M240);
            let page240 = h240.bars.page(k240, None, 10).await.unwrap();
            assert_eq!(page240.current.unwrap().bucket.start(), kst(date(2026, 11, 9), 12, 0, 0));
            assert_eq!(page240.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), [kst(date(2026, 11, 6), 12, 0, 0), kst(date(2026, 11, 9), 8, 0, 0)]);
            assert_eq!(prices(&PeriodBar { bucket: page240.bars[0].bucket, ohlcv: page240.bars[0].ohlcv }), [220 * scale, 280 * scale, 210 * scale, 270 * scale, 15]);
            assert_eq!(prices(&PeriodBar { bucket: page240.bars[1].bucket, ohlcv: page240.bars[1].ohlcv }), [300 * scale, 480 * scale, 290 * scale, 470 * scale, 100]);
            assert_eq!(page240.next_before, None);
            for call in h240.chart_calls() {
                let req = body(&call);
                assert_eq!(req["tic_scope"], "60");
                assert_ne!(req["tic_scope"], "120");
                assert_ne!(req["tic_scope"], "240");
            }
        }
    }

    #[tokio::test]
    async fn kiwoom_market_source_rejects_direct_rollup_periods_without_sending() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("unexpected transport call")));
        let clock = Clock::fake(monday_night());
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock);
        for period in [Period::M120, Period::M240, Period::Quarter] {
            for k in [
                key(SAMSUNG, period),
                SeriesKey::new(Feed::new(Symbol::parse(SAMSUNG).unwrap(), Some(Venue::Combined)).unwrap(), period, domain::BarSession::Regular),
                key("IDX:001", period),
            ] {
                let err = rest.chart_page(k, date(2026, 11, 9), None, Priority::Screen, MergeScope::Shared).await.unwrap_err();
                assert!(matches!(err, SourceError::Malformed(_)), "{k:?}: {err:?}");
            }
        }
        assert!(fake.market_sent().is_empty());
    }
}
