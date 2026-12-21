use std::path::PathBuf;
use std::sync::Arc;

use domain::{Feed, KstDate, KstTime, Ohlcv, Period, Price, SeriesKey, TimeOfDay, Venue, Volume};

use crate::api::{self, BarsProvenance, UnixSeconds};
use crate::clock::Clock;
use crate::http::ApiFailure;
use crate::market_source::PeriodBar;
use crate::screener::Screener;
use crate::shared_data::{ClosedBar, ClosedMinutePeriod, SharedData};

const FIRST_SAVED_DAY: (i32, u8, u8) = (1990, 1, 1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedPage {
    pub bars: Vec<PeriodBar>,
    pub next_before: Option<KstTime>,
    pub provenance: BarsProvenance,
}

impl SavedPage {
    pub fn body(&self, key: SeriesKey) -> api::BarsPage {
        api::BarsPage {
            symbol: api::SymbolCode(key.feed.symbol().as_wire()),
            venue: key.feed.venue().map(api::Venue::from),
            period: key.period.into(),
            bars: self.bars.iter().map(|bar| api::Bar::new(bar.bucket, &bar.ohlcv)).collect(),
            current: None,
            next_before: self.next_before.map(|at| UnixSeconds(at.unix())),
            seq: None,
            provenance: self.provenance,
        }
    }
}

#[derive(Debug, Default)]
pub struct SavedOnly(std::sync::Mutex<Option<KstTime>>);

impl SavedOnly {
    pub const LONGEST_SECS: i64 = 24 * 60 * 60;

    pub fn until(&self) -> Option<KstTime> {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn active_at(&self, now: KstTime) -> bool {
        self.until().is_some_and(|until| now < until)
    }

    pub fn set(&self, until: Option<KstTime>) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = until;
    }
}

#[derive(Clone)]
pub struct SavedBars {
    daily: Option<Arc<Screener>>,
    shared: Arc<SharedData>,
    clock: Clock,
}

pub fn answers_with_saved(failure: &ApiFailure) -> bool {
    use api::ApiErrorReason as R;
    match failure.reason() {
        Some(R::UpstreamMaintenance) => true,
        Some(R::KiwoomError | R::KiwoomTimeout | R::KiwoomUnreachable | R::UnknownFailure | R::Protocol) => failure.retry_at().is_some(),
        _ => false,
    }
}

pub fn forwarded_failure_answers_with_saved(body: &api::ApiErrorBody) -> bool {
    body.code == api::ApiErrorCode::KiwoomUnavailable && matches!(body.reason, None | Some(api::ApiErrorReason::UpstreamMaintenance))
}

pub async fn answer_query(saved: &SavedBars, query: &std::collections::HashMap<String, String>) -> Option<api::BarsPage> {
    let q = crate::http::parse_bars_query(query).ok()?;
    let page = saved.page(q.key, q.before, q.limit).await?;
    tracing::info!(symbol = %q.key.feed.symbol().as_wire(), period = q.key.period.as_wire(), "조회 풀이 답하지 못해 저장 자료로 답합니다");
    Some(page.body(q.key))
}

pub async fn or_saved(saved: Option<&SavedBars>, key: SeriesKey, before: Option<KstTime>, limit: usize, failure: ApiFailure) -> Result<api::BarsPage, ApiFailure> {
    let Some(saved) = saved.filter(|_| answers_with_saved(&failure)) else { return Err(failure) };
    match saved.page(key, before, limit).await {
        Some(page) => {
            tracing::info!(symbol = %key.feed.symbol().as_wire(), period = key.period.as_wire(), reason = ?failure.reason(), "시세 원천이 답하지 못해 저장 자료로 답합니다");
            Ok(page.body(key))
        }
        None => Err(failure),
    }
}

fn venue_basis(feed: Feed) -> Option<api::Venue> {
    match feed {
        Feed::Stock(_, Venue::Combined | Venue::Nxt) => Some(api::Venue::from(Venue::Krx)),
        _ => None,
    }
}

fn days_per_bar(period: Period) -> i64 {
    match period {
        Period::Week => 7,
        Period::Month => 31,
        Period::Quarter => 92,
        Period::Year => 366,
        _ => 2,
    }
}

fn day_span(period: Period, limit: usize) -> i64 {
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let per_bar = days_per_bar(period);
    limit.saturating_mul(per_bar).saturating_add(per_bar * 2 + 10)
}

fn merge_into(rows: &mut Vec<PeriodBar>, row: PeriodBar) {
    match rows.last_mut().filter(|last| last.bucket == row.bucket) {
        Some(last) => {
            let (a, b) = (last.ohlcv, row.ohlcv);
            if let Ok(merged) = Ohlcv::try_new(a.open(), a.high().max(b.high()), a.low().min(b.low()), b.close(), Volume(a.volume().0.saturating_add(b.volume().0))) {
                last.ohlcv = merged;
            }
        }
        None => rows.push(row),
    }
}

fn closed_bar(day: KstDate, period: Period, bar: ClosedBar) -> Option<PeriodBar> {
    let price = |won: u32| Price::from_centi(u64::from(won) * 100);
    let ohlcv = Ohlcv::try_new(price(bar.open)?, price(bar.high)?, price(bar.low)?, price(bar.close)?, Volume(bar.volume)).ok()?;
    let start = TimeOfDay::hms(u32::from(bar.minute / 60), u32::from(bar.minute % 60), 0)?;
    Some(PeriodBar { bucket: period.trade_bucket(KstTime::from_kst_civil(day, start)), ohlcv })
}

fn last_page(mut rows: Vec<PeriodBar>, limit: usize, exhausted: bool) -> (Vec<PeriodBar>, Option<KstTime>, Option<UnixSeconds>) {
    let cut = rows.len().saturating_sub(limit);
    let more = cut > 0 || !exhausted;
    let rows = rows.split_off(cut);
    let first = rows.first().map(|row| row.bucket.start());
    match more {
        true => (rows, first, None),
        false => (rows, None, first.map(|at| UnixSeconds(at.unix()))),
    }
}

impl SavedBars {
    pub fn new(daily: Option<Arc<Screener>>, shared: Arc<SharedData>, clock: Clock) -> SavedBars {
        SavedBars { daily, shared, clock }
    }

    pub async fn page(&self, key: SeriesKey, before: Option<KstTime>, limit: usize) -> Option<SavedPage> {
        let page = match key.period.minutes() {
            Some(_) => self.minute_page(key, before, limit).await,
            None => self.daily_page(key, before, limit).await,
        }?;
        (!page.bars.is_empty()).then_some(page)
    }

    async fn daily_page(&self, key: SeriesKey, before: Option<KstTime>, limit: usize) -> Option<SavedPage> {
        let Feed::Stock(code, _) = key.feed else { return None };
        let screener = self.daily.as_ref()?;
        let until = before.unwrap_or_else(|| self.clock.now().plus_secs(86_400));
        let earliest = KstDate::new(FIRST_SAVED_DAY.0, FIRST_SAVED_DAY.1, FIRST_SAVED_DAY.2)?;
        let from = until.kst_date().add_days(-day_span(key.period, limit)).max(earliest);
        let through = until.kst_date().add_days(days_per_bar(key.period));
        let days = match screener.day_bars_between(code, from, through).await {
            Ok(days) => days,
            Err(error) => {
                tracing::warn!(%error, code = code.as_str(), "저장 일봉을 읽지 못했습니다");
                return None;
            }
        };
        let closed_through = match before {
            Some(_) => screener.last_day_bar(code).await.ok().flatten(),
            None => days.last().map(|day| day.day),
        };
        let mut rows = Vec::new();
        for day in &days {
            let bucket = key.period.trade_bucket(KstTime::from_kst_civil(day.day, TimeOfDay::MIDNIGHT));
            if bucket.start() >= until {
                continue;
            }
            merge_into(&mut rows, PeriodBar { bucket, ohlcv: day.ohlcv });
        }
        let exhausted = from == earliest || days.first().is_some_and(|first| first.day > from.add_days(14));
        let window_start = KstTime::from_kst_civil(from, TimeOfDay::MIDNIGHT);
        if !exhausted && rows.first().is_some_and(|first| first.bucket.start() < window_start) {
            rows.remove(0);
        }
        let (bars, next_before, coverage_from) = last_page(rows, limit, exhausted);
        let provenance = BarsProvenance {
            source: Some(contract::source::MarketOrigin::Saved),
            closed_through: closed_through.map(api::KstDate),
            as_of: None,
            coverage_from,
            venue_basis: venue_basis(key.feed),
        };
        Some(SavedPage { bars, next_before, provenance })
    }

    async fn minute_page(&self, key: SeriesKey, before: Option<KstTime>, limit: usize) -> Option<SavedPage> {
        let Feed::Stock(code, _) = key.feed else { return None };
        let closed = ClosedMinutePeriod::from_domain(key.period.rollup_source().unwrap_or(key.period))?;
        let shared_dir: Option<PathBuf> = self.shared.dir().map(ToOwned::to_owned);
        let now = self.clock.now();
        let today = now.kst_date();
        let until = before.unwrap_or_else(|| now.plus_secs(86_400));
        let mut rows: Vec<PeriodBar> = match crate::shared_reads::collected_minutes(&self.shared, now, SeriesKey { feed: Feed::Stock(code, Venue::Krx), period: key.period, session: key.session }, today) {
            Some(today_rows) => today_rows.into_iter().filter(|row| row.bucket.is_confirmed_at(now) && row.bucket.start() < until).collect(),
            None => Vec::new(),
        };
        let period = key.period;
        let session = key.session;
        let symbol = code.as_str().to_owned();
        let read = tokio::task::spawn_blocking(move || {
            let Some(dir) = shared_dir else { return (Vec::new(), true, None) };
            let mut days = crate::shared_data::available_days(&dir, closed).unwrap_or_default();
            if days.len() > closed.retain_days() {
                days = days.split_off(days.len() - closed.retain_days());
            }
            let newest = days.iter().rev().find(|day| **day < today).copied();
            days.retain(|day| *day < today && *day <= until.kst_date());
            let mut older: Vec<PeriodBar> = Vec::new();
            let mut written_at = None;
            let mut exhausted = true;
            for (index, day) in days.iter().enumerate().rev() {
                let Ok(Some(file)) = crate::shared_data::read_day(&dir, *day, closed) else { continue };
                if Some(*day) == newest {
                    written_at = Some(file.written_at);
                }
                let mut day_rows: Vec<PeriodBar> = Vec::new();
                for bar in file.stock_bars(&symbol).filter(|bar| session.accepts_minute(bar.minute)) {
                    let Some(row) = closed_bar(*day, period, bar) else { continue };
                    if row.bucket.start() >= until {
                        continue;
                    }
                    merge_into(&mut day_rows, row);
                }
                day_rows.append(&mut older);
                older = day_rows;
                if older.len() >= limit {
                    exhausted = index == 0;
                    break;
                }
            }
            (older, exhausted, written_at.map(|at| (newest, at)))
        });
        let (mut older, exhausted, stamp) = read.await.ok()?;
        older.append(&mut rows);
        let (bars, next_before, coverage_from) = last_page(older, limit, exhausted);
        let closed_through = stamp.and_then(|(day, _)| day);
        let provenance = BarsProvenance {
            source: Some(contract::source::MarketOrigin::Saved),
            closed_through: closed_through.map(api::KstDate),
            as_of: stamp.map(|(_, written_at)| UnixSeconds(written_at)),
            coverage_from,
            venue_basis: venue_basis(key.feed),
        };
        Some(SavedPage { bars, next_before, provenance })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use domain::{KstDate, Period, Price, StockCode, Venue};

    use super::*;
    use crate::clock::kst;
    use crate::kiwoom::wire::MillionWon;
    use crate::screener::store::{DayBar, Store, Write};
    use crate::shared_data::{ClosedDayBars, ClosedVolume, encode_day};

    fn day(d: u8) -> KstDate {
        KstDate::new(2026, 11, d).unwrap()
    }

    fn day_bar(date: KstDate, close: u64) -> DayBar {
        let p = Price::from_centi(close * 100).unwrap();
        let high = Price::from_centi((close + 10) * 100).unwrap();
        DayBar { day: date, ohlcv: Ohlcv::try_new(p, high, p, p, Volume(1_000)).unwrap(), traded: MillionWon(100) }
    }

    fn samsung(venue: Venue, period: Period) -> SeriesKey {
        SeriesKey::all(Feed::Stock(StockCode::parse("005930").unwrap(), venue), period)
    }

    fn screener_with(dir: &std::path::Path, days: &[KstDate]) -> Arc<Screener> {
        let store = Store::open(&dir.join("screener.duckdb")).unwrap();
        let bars = days.iter().enumerate().map(|(i, d)| day_bar(*d, 50_000 + i as u64 * 100)).collect();
        store.write(&[Write::Extend { code: StockCode::parse("005930").unwrap(), bars, reached_origin: true }]).unwrap();
        crate::shared_reads::shared_screener(store, Arc::new(crate::symbols::SymbolDirectory::default()), Clock::frozen(kst(day(30), 10, 0, 0)))
    }

    fn write_closed(dir: &std::path::Path, date: KstDate, written_at: i64, minutes: &[u16]) {
        let count = minutes.len();
        let file = ClosedDayBars {
            date,
            period: ClosedMinutePeriod::M1,
            written_at,
            symbols: vec!["005930".to_owned()],
            offsets: vec![0, count as u32],
            minutes: minutes.to_vec(),
            open: vec![60_000; count],
            high: vec![60_100; count],
            low: vec![59_900; count],
            close: vec![60_050; count],
            volume: ClosedVolume::Wide(vec![10; count]),
            value: vec![600_000; count],
        };
        let path = crate::shared_data::closed_period_path(dir, &date.yyyymmdd(), ClosedMinutePeriod::M1);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, encode_day(&file)).unwrap();
    }

    fn saved(screener: Option<Arc<Screener>>, shared_dir: Option<&std::path::Path>, now: KstTime) -> SavedBars {
        let shared = SharedData::new();
        if let Some(dir) = shared_dir {
            shared.enable(dir.to_owned());
        }
        SavedBars::new(screener, shared, Clock::frozen(now))
    }

    #[tokio::test]
    async fn saved_daily_bars_answer_a_combined_request_with_krx_closes_and_no_current_bar() {
        let tmp = tempfile::tempdir().unwrap();
        let trading: Vec<KstDate> = [16, 17, 18, 19, 20, 23, 24, 25, 26, 27].into_iter().map(day).collect();
        let bars = saved(Some(screener_with(tmp.path(), &trading)), None, kst(day(30), 10, 0, 0));
        let key = samsung(Venue::Combined, Period::Day);

        let latest = bars.page(key, None, 4).await.unwrap();
        let starts: Vec<KstDate> = latest.bars.iter().map(|bar| bar.bucket.start().kst_date()).collect();
        assert_eq!(starts, [day(24), day(25), day(26), day(27)]);
        assert_eq!(latest.next_before, Some(KstTime::from_kst_civil(day(24), TimeOfDay::MIDNIGHT)));
        let provenance = latest.provenance;
        assert_eq!(provenance.source, Some(contract::source::MarketOrigin::Saved));
        assert_eq!(provenance.closed_through, Some(api::KstDate(day(27))));
        assert_eq!((provenance.venue_basis, provenance.coverage_from), (Some(api::Venue::from(Venue::Krx)), None));
        let body = latest.body(key);
        assert!(body.current.is_none() && body.seq.is_none());
        assert_eq!(body.bars.len(), 4);

        let older = bars.page(key, latest.next_before, 100).await.unwrap();
        assert_eq!(older.bars.len(), 6);
        assert_eq!(older.next_before, None, "저장 판의 처음까지 왔다");
        assert_eq!(older.provenance.coverage_from, Some(UnixSeconds(KstTime::from_kst_civil(day(16), TimeOfDay::MIDNIGHT).unix())));
        assert_eq!(bars.page(samsung(Venue::Krx, Period::Day), None, 1).await.unwrap().provenance.venue_basis, None);
    }

    #[tokio::test]
    async fn an_older_daily_page_reads_a_bounded_window_and_still_reports_the_last_saved_day() {
        let tmp = tempfile::tempdir().unwrap();
        let trading: Vec<KstDate> = (0..300).map(|back| day(27).add_days(-back)).rev().collect();
        let bars = saved(Some(screener_with(tmp.path(), &trading)), None, kst(day(30), 10, 0, 0));
        let key = samsung(Venue::Krx, Period::Day);
        let latest = bars.page(key, None, 10).await.unwrap();
        let older = bars.page(key, latest.next_before, 10).await.unwrap();
        assert_eq!(older.provenance.closed_through, Some(api::KstDate(day(27))));
        assert_eq!(older.bars.len(), 10);
        let newest_older = older.bars.last().unwrap().bucket.start().kst_date();
        assert!(newest_older < latest.bars[0].bucket.start().kst_date());
    }

    #[tokio::test]
    async fn saved_weekly_bars_are_built_from_the_daily_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let trading: Vec<KstDate> = [16, 17, 18, 19, 20, 23, 24, 25].into_iter().map(day).collect();
        let bars = saved(Some(screener_with(tmp.path(), &trading)), None, kst(day(30), 10, 0, 0));
        let weeks = bars.page(samsung(Venue::Krx, Period::Week), None, 10).await.unwrap();
        let volumes: Vec<u64> = weeks.bars.iter().map(|bar| bar.ohlcv.volume().0).collect();
        assert_eq!(volumes, [5_000, 3_000]);
        assert_eq!(weeks.bars[0].ohlcv.close(), Price::from_centi(50_400 * 100).unwrap());
    }

    #[tokio::test]
    async fn a_month_cut_by_the_read_window_is_left_for_the_next_page_whole() {
        let tmp = tempfile::tempdir().unwrap();
        let trading: Vec<KstDate> = (0..400).map(|back| day(27).add_days(-back)).rev().collect();
        let bars = saved(Some(screener_with(tmp.path(), &trading)), None, kst(day(30), 10, 0, 0));
        let key = samsung(Venue::Krx, Period::Month);
        let latest = bars.page(key, None, 2).await.unwrap();
        let older = bars.page(key, latest.next_before, 100).await.unwrap();
        let mut months: Vec<PeriodBar> = older.bars.clone();
        months.extend(latest.bars.iter().copied());
        assert!(months.len() >= 12, "{}", months.len());
        for month in &months[1..months.len() - 1] {
            let start = month.bucket.start().kst_date();
            let days_in_month = start.add_days(31).first_of_month().days_since_epoch() - start.days_since_epoch();
            assert_eq!(month.ohlcv.volume().0, u64::try_from(days_in_month).unwrap() * 1_000, "{start}의 날이 모두 한 봉에 들어간다");
        }
    }

    #[tokio::test]
    async fn saved_minute_bars_stop_at_the_retained_days_and_carry_their_write_time() {
        let tmp = tempfile::tempdir().unwrap();
        write_closed(tmp.path(), day(25), 1_800_000_100, &[540, 541]);
        write_closed(tmp.path(), day(26), 1_800_000_200, &[540, 541]);
        write_closed(tmp.path(), day(27), 1_800_000_300, &[540, 541, 542]);
        let bars = saved(None, Some(tmp.path()), kst(day(30), 10, 0, 0));
        let page = bars.page(samsung(Venue::Krx, Period::M1), None, 100).await.unwrap();
        let days: Vec<KstDate> = page.bars.iter().map(|bar| bar.bucket.start().kst_date()).collect();
        assert_eq!(days, [day(26), day(26), day(27), day(27), day(27)], "1분봉 보존은 이틀이다");
        assert_eq!(page.next_before, None);
        assert_eq!(page.provenance.coverage_from, Some(UnixSeconds(kst(day(26), 9, 0, 0).unix())));
        assert_eq!(page.provenance.closed_through, Some(api::KstDate(day(27))));
        assert_eq!(page.provenance.as_of, Some(UnixSeconds(1_800_000_300)));

        let latest = bars.page(samsung(Venue::Krx, Period::M1), None, 2).await.unwrap();
        assert_eq!(latest.bars.len(), 2);
        assert_eq!(latest.next_before, Some(kst(day(27), 9, 1, 0)));
        let older = bars.page(samsung(Venue::Krx, Period::M1), latest.next_before, 2).await.unwrap();
        assert_eq!(older.bars.iter().map(|bar| bar.bucket.start()).collect::<Vec<_>>(), [kst(day(26), 9, 1, 0), kst(day(27), 9, 0, 0)]);
    }

    #[tokio::test]
    async fn nothing_saved_means_no_saved_answer() {
        let tmp = tempfile::tempdir().unwrap();
        let bars = saved(None, Some(tmp.path()), kst(day(30), 10, 0, 0));
        assert!(bars.page(samsung(Venue::Krx, Period::M1), None, 10).await.is_none());
        assert!(bars.page(samsung(Venue::Krx, Period::Day), None, 10).await.is_none());
        let index = SeriesKey::all(Feed::Index(domain::IndexCode::parse("001").unwrap()), Period::Day);
        assert!(bars.page(index, None, 10).await.is_none());
    }

    #[test]
    fn only_an_upstream_failure_or_a_closed_gate_is_answered_with_saved_bars() {
        let now = kst(day(30), 10, 0, 0);
        let failure = |reason: api::ApiErrorReason, retry: bool| ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "x").with_reason(reason, retry.then_some(now));
        assert!(answers_with_saved(&failure(api::ApiErrorReason::UpstreamMaintenance, false)));
        assert!(answers_with_saved(&failure(api::ApiErrorReason::KiwoomError, true)));
        assert!(!answers_with_saved(&failure(api::ApiErrorReason::KiwoomError, false)));
        assert!(!answers_with_saved(&failure(api::ApiErrorReason::RateLimited, true)));
        assert!(!answers_with_saved(&failure(api::ApiErrorReason::BusinessRejected, true)));
    }

    #[test]
    fn saved_only_lasts_until_its_time() {
        let only = SavedOnly::default();
        let now = kst(day(30), 10, 0, 0);
        assert!(!only.active_at(now));
        only.set(Some(now.plus_secs(60)));
        assert!(only.active_at(now.plus_secs(59)) && !only.active_at(now.plus_secs(60)));
        only.set(None);
        assert!(!only.active_at(now));
    }

    fn write_closed_60m(dir: &std::path::Path, date: KstDate, written_at: i64, rows: &[(u16, u32, u32, u32, u32, u64)]) {
        let count = rows.len();
        let file = ClosedDayBars {
            date,
            period: ClosedMinutePeriod::M60,
            written_at,
            symbols: vec!["005930".to_owned()],
            offsets: vec![0, count as u32],
            minutes: rows.iter().map(|r| r.0).collect(),
            open: rows.iter().map(|r| r.1).collect(),
            high: rows.iter().map(|r| r.2).collect(),
            low: rows.iter().map(|r| r.3).collect(),
            close: rows.iter().map(|r| r.4).collect(),
            volume: ClosedVolume::Wide(rows.iter().map(|r| r.5).collect()),
            value: vec![0; count],
        };
        let path = crate::shared_data::closed_period_path(dir, &date.yyyymmdd(), ClosedMinutePeriod::M60);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, encode_day(&file)).unwrap();
    }

    #[tokio::test]
    async fn saved_120m_and_240m_bars_fold_closed_60m_files_and_todays_collected_minutes() {
        use crate::shared_data::{DataKind, FeedWriter, Header, MinuteBar, MinuteInstrument, MinuteVenue, minute_path};

        let tmp = tempfile::tempdir().unwrap();
        write_closed_60m(
            tmp.path(),
            day(26),
            1_800_000_100,
            &[
                (9 * 60, 50_000, 51_000, 49_500, 50_500, 100),
                (10 * 60, 50_500, 52_000, 50_000, 51_500, 200),
                (11 * 60, 51_500, 53_000, 51_000, 52_000, 300),
                (12 * 60, 52_000, 54_000, 51_500, 53_000, 400),
                (13 * 60, 53_000, 53_500, 51_000, 52_500, 500),
                (14 * 60, 52_500, 55_000, 52_000, 54_500, 600),
                (15 * 60, 54_500, 56_000, 54_000, 55_000, 700),
            ],
        );
        write_closed_60m(
            tmp.path(),
            day(27),
            1_800_000_200,
            &[
                (9 * 60, 55_000, 56_000, 54_500, 55_500, 10),
                (10 * 60, 55_500, 57_000, 55_000, 56_500, 20),
                (11 * 60, 56_500, 58_000, 56_000, 57_000, 30),
            ],
        );

        let today = day(30);
        let header = Header::new(DataKind::Minute, today, 1, 1, Vec::new());
        let mut writer = FeedWriter::open_at(&minute_path(tmp.path(), &today.yyyymmdd(), "k1"), header).unwrap();
        for (minute, o, h, l, c, v) in [
            (9 * 60, 60_000.0, 60_500.0, 59_500.0, 60_200.0, 11),
            (10 * 60, 60_200.0, 61_000.0, 60_000.0, 60_800.0, 22),
            (11 * 60 + 30, 60_800.0, 61_500.0, 60_400.0, 61_200.0, 33),
            (12 * 60 + 10, 61_200.0, 62_000.0, 61_000.0, 61_800.0, 44),
        ] {
            writer
                .append(&MinuteBar {
                    symbol: "005930".to_owned(),
                    instrument: MinuteInstrument::Stock,
                    venue: Some(MinuteVenue::Krx),
                    minute,
                    open: o,
                    high: h,
                    low: l,
                    close: c,
                    volume: v,
                    value: 0,
                    trades: 1,
                    first_sec: u32::from(minute) * 60,
                    last_sec: u32::from(minute) * 60,
                })
                .unwrap();
        }
        drop(writer);

        let shared = SharedData::new();
        shared.enable(tmp.path().to_owned());
        shared.minutes.poll(tmp.path());
        let bars = SavedBars::new(None, shared, Clock::frozen(kst(today, 12, 30, 0)));

        let page_120 = bars.page(samsung(Venue::Krx, Period::M120), None, 20).await.unwrap();
        let starts_120: Vec<KstTime> = page_120.bars.iter().map(|b| b.bucket.start()).collect();
        assert_eq!(
            starts_120,
            [
                kst(day(26), 8, 0, 0),
                kst(day(26), 10, 0, 0),
                kst(day(26), 12, 0, 0),
                kst(day(26), 14, 0, 0),
                kst(day(27), 8, 0, 0),
                kst(day(27), 10, 0, 0),
                kst(today, 8, 0, 0),
                kst(today, 10, 0, 0),
            ]
        );
        let d26_10 = page_120.bars[1].ohlcv;
        assert_eq!((d26_10.open().centi(), d26_10.high().centi(), d26_10.low().centi(), d26_10.close().centi(), d26_10.volume().0), (5_050_000, 5_300_000, 5_000_000, 5_200_000, 500));
        let d26_14 = page_120.bars[3].ohlcv;
        assert_eq!((d26_14.open().centi(), d26_14.high().centi(), d26_14.low().centi(), d26_14.close().centi(), d26_14.volume().0), (5_250_000, 5_600_000, 5_200_000, 5_500_000, 1300));
        let today_10 = page_120.bars[7].ohlcv;
        assert_eq!((today_10.open().centi(), today_10.high().centi(), today_10.low().centi(), today_10.close().centi(), today_10.volume().0), (6_020_000, 6_150_000, 6_000_000, 6_120_000, 55));
        assert_eq!(page_120.provenance.closed_through, Some(api::KstDate(day(27))));
        assert_eq!(page_120.provenance.as_of, Some(UnixSeconds(1_800_000_200)));

        let page_240 = bars.page(samsung(Venue::Krx, Period::M240), None, 20).await.unwrap();
        let starts_240: Vec<KstTime> = page_240.bars.iter().map(|b| b.bucket.start()).collect();
        assert_eq!(starts_240, [kst(day(26), 8, 0, 0), kst(day(26), 12, 0, 0), kst(day(27), 8, 0, 0), kst(today, 8, 0, 0)]);
        let d26_08_240 = page_240.bars[0].ohlcv;
        assert_eq!((d26_08_240.open().centi(), d26_08_240.high().centi(), d26_08_240.low().centi(), d26_08_240.close().centi(), d26_08_240.volume().0), (5_000_000, 5_300_000, 4_950_000, 5_200_000, 600));
        let d26_12_240 = page_240.bars[1].ohlcv;
        assert_eq!((d26_12_240.open().centi(), d26_12_240.high().centi(), d26_12_240.low().centi(), d26_12_240.close().centi(), d26_12_240.volume().0), (5_200_000, 5_600_000, 5_100_000, 5_500_000, 2200));
        let today_08_240 = page_240.bars[3].ohlcv;
        assert_eq!((today_08_240.open().centi(), today_08_240.high().centi(), today_08_240.low().centi(), today_08_240.close().centi(), today_08_240.volume().0), (6_000_000, 6_150_000, 5_950_000, 6_120_000, 66));

        let latest_240 = bars.page(samsung(Venue::Krx, Period::M240), None, 2).await.unwrap();
        assert_eq!(latest_240.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), [kst(day(27), 8, 0, 0), kst(today, 8, 0, 0)]);
        let older_240 = bars.page(samsung(Venue::Krx, Period::M240), latest_240.next_before, 2).await.unwrap();
        assert_eq!(older_240.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), [kst(day(26), 8, 0, 0), kst(day(26), 12, 0, 0)]);
        assert_eq!(older_240.next_before, None);
    }
}
