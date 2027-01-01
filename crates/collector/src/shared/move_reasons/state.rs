use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::config::MoveReasonConfig;
use super::model::{
    CommonStockQuote, EPS, EndCause, MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind,
    NewsTickStats, ReasonDetail, ReasonKind, SessionQuotes, ThemeReason, ThemeSource,
};
use super::rules::{ExtractedNews, is_surge_summary};

const PEAK_CHANGE_DELTA_PCT: f64 = 0.1;
const TRADED_DELTA_MILLION_WON: u64 = 100;

#[derive(Debug, Clone)]
pub struct ActiveSpan {
    pub started_at: i64,
    pub direction: MoveDirection,
    pub detail: ReasonDetail,
}

#[derive(Debug, Clone)]
struct ObservedMove {
    peak_abs_change_pct: f64,
    max_traded_million_won: u64,
    met_traded_threshold: bool,
}

#[derive(Debug, Clone)]
enum InfostockThemeSlot {
    Unique { theme: String, direction: MoveDirection, reason: NewsReason },
    Ambiguous,
}

#[derive(Debug, Default)]
pub struct MoveReasonTracker {
    active: HashMap<(String, ReasonKind), ActiveSpan>,
    observed: HashMap<(String, MoveDirection), ObservedMove>,
    news_candidates: HashMap<(String, MoveDirection), Vec<NewsReason>>,
    infostock_themes: HashMap<String, InfostockThemeSlot>,
    newly_ambiguous: BTreeSet<String>,
    paused: BTreeSet<String>,
    span_peaks: HashMap<(String, MoveDirection), f64>,
}

impl MoveReasonTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn replay(events: &[MoveReasonEvent], config: &MoveReasonConfig) -> Self {
        let mut tracker = Self::new();
        for event in events {
            match event {
                MoveReasonEvent::MoveObserved { code, direction, change_pct, traded_million_won, .. } => {
                    if MoveDirection::from_change_pct(*change_pct, config.report_min_change_pct).is_none() {
                        tracker.raise_span_peak(code, *direction, *change_pct);
                        continue;
                    }
                    let entry = tracker.observed.entry((code.clone(), *direction)).or_insert(ObservedMove {
                        peak_abs_change_pct: 0.0,
                        max_traded_million_won: 0,
                        met_traded_threshold: false,
                    });
                    entry.peak_abs_change_pct = entry.peak_abs_change_pct.max(change_pct.abs());
                    entry.max_traded_million_won = entry.max_traded_million_won.max(*traded_million_won);
                    if *traded_million_won >= config.report_min_traded_million_won {
                        entry.met_traded_threshold = true;
                    }
                }
                MoveReasonEvent::ReasonOpened { at, code, direction, kind, detail, change_pct, .. } => {
                    tracker.raise_span_peak(code, *direction, *change_pct);
                    tracker.active.insert(
                        (code.clone(), *kind),
                        ActiveSpan { started_at: *at, direction: *direction, detail: detail.clone() },
                    );
                    if let ReasonDetail::News(news) = detail {
                        if news.source_kind == NewsSourceKind::InfostockTheme {
                            let theme_key = news.theme_name.clone().unwrap_or_else(|| news.reason.clone());
                            tracker.record_infostock_theme(code.clone(), *direction, theme_key, news.clone(), false);
                        } else {
                            let list = tracker.news_candidates.entry((code.clone(), *direction)).or_default();
                            if !list.iter().any(|existing| existing.article_id == news.article_id) {
                                list.push(news.clone());
                            }
                        }
                    }
                }
                MoveReasonEvent::ReasonClosed { code, kind, .. } => {
                    tracker.active.remove(&(code.clone(), *kind));
                }
                MoveReasonEvent::InfostockThemeAmbiguous { code, .. } => {
                    tracker.infostock_themes.insert(code.clone(), InfostockThemeSlot::Ambiguous);
                }
                MoveReasonEvent::TradingPaused { code, .. } => {
                    tracker.paused.insert(code.clone());
                }
                MoveReasonEvent::TradingResumed { code, .. } => {
                    tracker.paused.remove(code);
                }
                MoveReasonEvent::MinuteTick { .. } => {}
            }
        }
        tracker
    }

    fn raise_span_peak(&mut self, code: &str, direction: MoveDirection, change_pct: f64) {
        let peak = self.span_peaks.entry((code.to_owned(), direction)).or_insert(0.0);
        *peak = peak.max(change_pct.abs());
    }

    fn mark_trading(&mut self, at: i64, session: &SessionQuotes) -> Vec<MoveReasonEvent> {
        let mut events = Vec::new();
        let resumed: Vec<String> = self.paused.iter().filter(|code| session.live.contains_key(*code)).cloned().collect();
        for code in resumed {
            self.paused.remove(&code);
            events.push(MoveReasonEvent::TradingResumed { at, code });
        }
        let newly_stopped: BTreeMap<String, i64> = self
            .active
            .keys()
            .filter(|(code, _)| !self.paused.contains(code))
            .filter_map(|(code, _)| session.stopped_at.get(code).map(|stopped_at| (code.clone(), *stopped_at)))
            .collect();
        for (code, stopped_at) in newly_stopped {
            self.paused.insert(code.clone());
            events.push(MoveReasonEvent::TradingPaused { at: stopped_at, code });
        }
        events
    }

    fn observe_span_peaks(
        &mut self,
        at: i64,
        quotes: &HashMap<String, CommonStockQuote>,
        config: &MoveReasonConfig,
    ) -> Vec<MoveReasonEvent> {
        let mut spans: Vec<(&(String, ReasonKind), MoveDirection)> =
            self.active.iter().map(|(key, span)| (key, span.direction)).collect();
        spans.sort();
        let mut events = Vec::new();
        for ((code, _), direction) in spans {
            let Some(quote) = quotes.get(code) else {
                continue;
            };
            let key = (code.clone(), direction);
            if !direction.matches(quote.change_pct)
                || MoveDirection::from_change_pct(quote.change_pct, config.report_min_change_pct).is_some()
                || self.observed.contains_key(&key)
            {
                continue;
            }
            let Some(peak) = self.span_peaks.get_mut(&key) else {
                continue;
            };
            if quote.change_pct.abs() < *peak + PEAK_CHANGE_DELTA_PCT {
                continue;
            }
            *peak = quote.change_pct.abs();
            events.push(MoveReasonEvent::MoveObserved {
                at,
                code: quote.code.clone(),
                name: quote.name.clone(),
                direction,
                change_pct: quote.change_pct,
                traded_million_won: quote.traded_million_won,
            });
        }
        events
    }

    pub fn active_span(&self, code: &str, kind: ReasonKind) -> Option<&ActiveSpan> {
        self.active.get(&(code.to_owned(), kind))
    }

    pub fn active_news_codes(&self) -> HashSet<String> {
        self.active
            .keys()
            .filter(|(_, kind)| *kind == ReasonKind::News)
            .map(|(code, _)| code.clone())
            .collect()
    }

    pub fn record_news_hits(&mut self, hits: Vec<ExtractedNews>) {
        for hit in hits {
            self.record_news_hit(hit);
        }
    }

    pub fn record_news_hit(&mut self, hit: ExtractedNews) {
        if hit.reason.source_kind == NewsSourceKind::InfostockTheme {
            let theme_name = hit.reason.theme_name.clone().unwrap_or_else(|| hit.reason.reason.clone());
            self.record_infostock_theme(hit.code, hit.direction, theme_name, hit.reason, true);
        } else {
            let list = self.news_candidates.entry((hit.code, hit.direction)).or_default();
            if !list.iter().any(|existing| existing.article_id == hit.reason.article_id) {
                list.push(hit.reason);
            }
        }
    }

    fn record_infostock_theme(
        &mut self,
        code: String,
        direction: MoveDirection,
        theme: String,
        reason: NewsReason,
        emit_event: bool,
    ) {
        match self.infostock_themes.get(&code) {
            None => {
                self.infostock_themes
                    .insert(code, InfostockThemeSlot::Unique { theme, direction, reason });
            }
            Some(InfostockThemeSlot::Unique { theme: existing, .. }) if existing != &theme => {
                self.infostock_themes.insert(code.clone(), InfostockThemeSlot::Ambiguous);
                if emit_event {
                    self.newly_ambiguous.insert(code);
                }
            }
            Some(InfostockThemeSlot::Unique { .. } | InfostockThemeSlot::Ambiguous) => {}
        }
    }

    pub fn best_news_reason(&self, code: &str, direction: MoveDirection) -> Option<NewsReason> {
        if let Some(list) = self.news_candidates.get(&(code.to_owned(), direction))
            && !list.is_empty()
        {
            let mut best = &list[0];
            for candidate in &list[1..] {
                if candidate.is_higher_rank_than(best) {
                    best = candidate;
                }
            }
            return Some(best.clone());
        }
        match self.infostock_themes.get(code) {
            Some(InfostockThemeSlot::Unique { direction: theme_dir, reason, .. }) if *theme_dir == direction => {
                Some(reason.clone())
            }
            _ => None,
        }
    }

    fn surge_summary_reason(&self, code: &str, direction: MoveDirection) -> Option<NewsReason> {
        self.news_candidates
            .get(&(code.to_owned(), direction))?
            .iter()
            .find(|news| is_surge_summary(&news.press, &news.article_title))
            .cloned()
    }

    fn open_news(&mut self, at: i64, quote: &CommonStockQuote, direction: MoveDirection, news: NewsReason) -> MoveReasonEvent {
        let detail = ReasonDetail::News(news);
        self.active.insert(
            (quote.code.clone(), ReasonKind::News),
            ActiveSpan { started_at: at, direction, detail: detail.clone() },
        );
        self.raise_span_peak(&quote.code, direction, quote.change_pct);
        MoveReasonEvent::ReasonOpened {
            at,
            code: quote.code.clone(),
            name: quote.name.clone(),
            direction,
            kind: ReasonKind::News,
            detail,
            change_pct: quote.change_pct,
            traded_million_won: quote.traded_million_won,
        }
    }

    fn span_close_cause(
        &self,
        code: &str,
        kind: ReasonKind,
        span: &ActiveSpan,
        quote: Option<&CommonStockQuote>,
        theme_reasons: &HashMap<(String, ThemeSource), ThemeReason>,
        config: &MoveReasonConfig,
    ) -> Option<EndCause> {
        let Some(quote) = quote else {
            return Some(EndCause::ConditionLost);
        };
        let threshold = match kind {
            ReasonKind::News => config.min_news_change_pct,
            ReasonKind::RecommendedTheme | ReasonKind::KiwoomTheme => config.min_theme_change_pct,
        };
        let Some(dir) = MoveDirection::from_change_pct(quote.change_pct, threshold) else {
            return Some(if span.direction.matches(-quote.change_pct) && quote.change_pct.abs() > EPS {
                EndCause::DirectionChanged
            } else {
                EndCause::BelowThreshold
            });
        };
        if dir != span.direction {
            return Some(EndCause::DirectionChanged);
        }
        match kind.theme_source() {
            None => match self.best_news_reason(code, dir) {
                None => Some(EndCause::ConditionLost),
                Some(candidate) => match &span.detail {
                    ReasonDetail::News(current)
                        if candidate.article_id != current.article_id
                            && candidate.source_kind.priority() > current.source_kind.priority() =>
                    {
                        Some(EndCause::Replaced)
                    }
                    _ => None,
                },
            },
            Some(source) => match theme_reasons.get(&(code.to_owned(), source)) {
                None => Some(EndCause::ConditionLost),
                Some(candidate) => match &span.detail {
                    ReasonDetail::Theme(current) if current.theme_name != candidate.theme_name => Some(EndCause::Replaced),
                    _ => None,
                },
            },
        }
    }

    pub fn apply_minute(
        &mut self,
        at: i64,
        session: &SessionQuotes,
        theme_reasons: &HashMap<(String, ThemeSource), ThemeReason>,
        config: &MoveReasonConfig,
        news_stats: NewsTickStats,
    ) -> Vec<MoveReasonEvent> {
        let mut events = Vec::new();
        for code in std::mem::take(&mut self.newly_ambiguous) {
            events.push(MoveReasonEvent::InfostockThemeAmbiguous { at, code });
        }
        events.extend(self.mark_trading(at, session));
        let quotes = &session.live;

        let mut codes: Vec<&String> = quotes.keys().collect();
        codes.sort();

        for code in &codes {
            let quote = &quotes[*code];
            if let Some(direction) = MoveDirection::from_change_pct(quote.change_pct, config.report_min_change_pct) {
                let abs_pct = quote.change_pct.abs();
                let meets_traded = quote.traded_million_won >= config.report_min_traded_million_won;
                let key = (quote.code.clone(), direction);
                let should_emit = match self.observed.get(&key) {
                    None => true,
                    Some(prev) => {
                        (!prev.met_traded_threshold && meets_traded)
                            || abs_pct >= prev.peak_abs_change_pct + PEAK_CHANGE_DELTA_PCT
                            || quote.traded_million_won >= prev.max_traded_million_won.saturating_add(TRADED_DELTA_MILLION_WON)
                    }
                };
                if should_emit {
                    events.push(MoveReasonEvent::MoveObserved {
                        at,
                        code: quote.code.clone(),
                        name: quote.name.clone(),
                        direction,
                        change_pct: quote.change_pct,
                        traded_million_won: quote.traded_million_won,
                    });
                    let entry = self.observed.entry(key).or_insert(ObservedMove {
                        peak_abs_change_pct: 0.0,
                        max_traded_million_won: 0,
                        met_traded_threshold: false,
                    });
                    entry.peak_abs_change_pct = entry.peak_abs_change_pct.max(abs_pct);
                    entry.max_traded_million_won = entry.max_traded_million_won.max(quote.traded_million_won);
                    entry.met_traded_threshold |= meets_traded;
                }
            }
        }

        events.extend(self.observe_span_peaks(at, quotes, config));

        let mut active_keys: Vec<(String, ReasonKind)> = self.active.keys().cloned().collect();
        active_keys.sort();
        for (code, kind) in active_keys {
            if session.stopped_at.contains_key(&code) {
                continue;
            }
            let Some(span) = self.active.get(&(code.clone(), kind)).cloned() else {
                continue;
            };
            if let Some(cause) = self.span_close_cause(&code, kind, &span, quotes.get(&code), theme_reasons, config) {
                self.active.remove(&(code.clone(), kind));
                events.push(MoveReasonEvent::ReasonClosed {
                    at,
                    code,
                    direction: span.direction,
                    kind,
                    cause,
                });
            }
        }

        for code in &codes {
            let quote = &quotes[*code];
            if let Some(dir) = MoveDirection::from_change_pct(quote.change_pct, config.min_news_change_pct)
                && !self.active.contains_key(&(quote.code.clone(), ReasonKind::News))
                && let Some(news) = self.best_news_reason(&quote.code, dir)
            {
                events.push(self.open_news(at, quote, dir, news));
            }

            if let Some(dir) = MoveDirection::from_change_pct(quote.change_pct, config.min_theme_change_pct) {
                for source in [ThemeSource::Recommended, ThemeSource::Kiwoom] {
                    let kind = source.reason_kind();
                    if self.active.contains_key(&(quote.code.clone(), kind)) {
                        continue;
                    }
                    if let Some(theme) = theme_reasons.get(&(quote.code.clone(), source)) {
                        let detail = ReasonDetail::Theme(theme.clone());
                        self.active.insert(
                            (quote.code.clone(), kind),
                            ActiveSpan { started_at: at, direction: dir, detail: detail.clone() },
                        );
                        self.raise_span_peak(&quote.code, dir, quote.change_pct);
                        events.push(MoveReasonEvent::ReasonOpened {
                            at,
                            code: quote.code.clone(),
                            name: quote.name.clone(),
                            direction: dir,
                            kind,
                            detail,
                            change_pct: quote.change_pct,
                            traded_million_won: quote.traded_million_won,
                        });
                    }
                }
            }
        }

        let mut stopped: Vec<&CommonStockQuote> = session.stopped.values().collect();
        stopped.sort_by(|a, b| a.code.cmp(&b.code));
        for quote in stopped {
            if let Some(dir) = MoveDirection::from_change_pct(quote.change_pct, config.min_news_change_pct)
                && !self.active.contains_key(&(quote.code.clone(), ReasonKind::News))
                && let Some(news) = self.surge_summary_reason(&quote.code, dir)
            {
                events.push(self.open_news(at, quote, dir, news));
            }
        }

        events.push(MoveReasonEvent::MinuteTick {
            at,
            evaluated_stocks: quotes.len(),
            news_list_calls: news_stats.list_calls,
            news_article_calls: news_stats.article_calls,
            news_failures: news_stats.failures,
            news_rate_limited: news_stats.rate_limited,
        });

        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quote(code: &str, change_pct: f64, traded_million_won: u64) -> CommonStockQuote {
        CommonStockQuote {
            code: code.into(),
            name: format!("종목{code}"),
            change_pct,
            traded_million_won,
            traded_at: None,
        }
    }

    fn session(quotes: &HashMap<String, CommonStockQuote>) -> SessionQuotes {
        SessionQuotes { live: quotes.clone(), ..SessionQuotes::default() }
    }

    fn news_hit(code: &str, dir: MoveDirection, id: &str, kind: NewsSourceKind, theme_name: Option<&str>) -> ExtractedNews {
        ExtractedNews {
            code: code.into(),
            direction: dir,
            reason: NewsReason {
                reason: format!("이유-{id}"),
                press: "인포스탁".into(),
                article_time: "09:10:00".into(),
                article_id: id.into(),
                article_title: format!("제목-{id}"),
                source_kind: kind,
                theme_name: theme_name.map(str::to_owned),
            },
        }
    }

    #[test]
    fn direction_reversal_closes_old_span_and_opens_new_and_replay_is_idempotent() {
        let config = MoveReasonConfig::default();
        let mut tracker = MoveReasonTracker::new();
        tracker.record_news_hit(news_hit("005930", MoveDirection::Up, "a1", NewsSourceKind::FeaturedArticle, None));
        tracker.record_news_hit(news_hit("005930", MoveDirection::Down, "a2", NewsSourceKind::FeaturedArticle, None));

        let q1 = HashMap::from([("005930".into(), quote("005930", 4.0, 1_500))]);
        let ev1 = tracker.apply_minute(1_000, &session(&q1), &HashMap::new(), &config, NewsTickStats::default());
        assert!(ev1.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { at: 1_000, direction: MoveDirection::Up, kind: ReasonKind::News, .. })));

        let ev2 = tracker.apply_minute(1_060, &session(&q1), &HashMap::new(), &config, NewsTickStats::default());
        assert!(!ev2.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { .. } | MoveReasonEvent::ReasonClosed { .. })));
        assert_eq!(tracker.active_span("005930", ReasonKind::News).unwrap().started_at, 1_000);

        let q3 = HashMap::from([("005930".into(), quote("005930", -4.0, 2_000))]);
        let ev3 = tracker.apply_minute(1_120, &session(&q3), &HashMap::new(), &config, NewsTickStats::default());
        assert!(ev3.iter().any(|e| matches!(e, MoveReasonEvent::ReasonClosed { at: 1_120, direction: MoveDirection::Up, kind: ReasonKind::News, cause: EndCause::DirectionChanged, .. })));
        assert!(ev3.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { at: 1_120, direction: MoveDirection::Down, kind: ReasonKind::News, .. })));

        let mut all_events = Vec::new();
        all_events.extend(ev1);
        all_events.extend(ev2);
        all_events.extend(ev3);
        let mut replayed = MoveReasonTracker::replay(&all_events, &config);
        let ev4 = replayed.apply_minute(1_180, &session(&q3), &HashMap::new(), &config, NewsTickStats::default());
        assert!(!ev4.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { .. } | MoveReasonEvent::ReasonClosed { .. })));
    }

    #[test]
    fn a_reason_opened_below_the_report_threshold_keeps_recording_its_peak_across_a_restart() {
        let config = MoveReasonConfig::default();
        let mut tracker = MoveReasonTracker::new();
        tracker.record_news_hit(news_hit("005930", MoveDirection::Up, "a1", NewsSourceKind::FeaturedArticle, None));
        let mut recorded = Vec::new();
        let mut observed = Vec::new();
        for (at, change_pct) in [(1_000, 1.5), (1_060, 1.55), (1_120, 2.4), (1_180, 2.0)] {
            let quotes = HashMap::from([("005930".into(), quote("005930", change_pct, 1_500))]);
            recorded.extend(tracker.apply_minute(at, &session(&quotes), &HashMap::new(), &config, NewsTickStats::default()));
            tracker = MoveReasonTracker::replay(&recorded, &config);
        }
        let quotes = HashMap::from([("005930".into(), quote("005930", 3.0, 1_500))]);
        recorded.extend(tracker.apply_minute(1_240, &session(&quotes), &HashMap::new(), &config, NewsTickStats::default()));
        for event in &recorded {
            if let MoveReasonEvent::MoveObserved { at, change_pct, .. } = event {
                observed.push((*at, *change_pct));
            }
        }
        assert_eq!(observed, [(1_120, 2.4), (1_240, 3.0)]);
    }

    #[test]
    fn a_stock_that_stopped_trading_takes_only_the_surge_summary_as_a_new_reason() {
        let config = MoveReasonConfig::default();
        let mut tracker = MoveReasonTracker::new();
        let mut summary = news_hit("005930", MoveDirection::Up, "20261125:1:11:01", NewsSourceKind::InfostockFeatured, None);
        summary.reason.article_title = "증시요약(6) - 특징 상한가 및 급등종목".into();
        tracker.record_news_hit(summary);
        tracker.record_news_hit(news_hit("000660", MoveDirection::Up, "d1", NewsSourceKind::ExchangeDisclosure, None));
        let quotes = HashMap::from([("005930".into(), quote("005930", 29.9, 9_000)), ("000660".into(), quote("000660", 5.0, 9_000))]);
        let resting = SessionQuotes::split(quotes, 10_000, 4_000);
        assert!(resting.live.is_empty());

        let mut events = tracker.apply_minute(10_000, &resting, &HashMap::new(), &config, NewsTickStats::default());
        events.extend(tracker.apply_minute(10_060, &resting, &HashMap::new(), &config, NewsTickStats::default()));

        let opened: Vec<(&str, i64)> = events
            .iter()
            .filter_map(|event| match event {
                MoveReasonEvent::ReasonOpened { code, at, .. } => Some((code.as_str(), *at)),
                _ => None,
            })
            .collect();
        assert_eq!(opened, [("005930", 10_000)]);
        assert!(!events.iter().any(|event| matches!(event, MoveReasonEvent::ReasonClosed { .. })));
        let days = crate::shared::move_reasons::summarize_day(domain::KstDate::new(2026, 11, 25).unwrap(), &events);
        assert_eq!((days["005930"].moves[0].peak_change_pct, days["005930"].moves[0].reasons.len()), (29.9, 1));
    }

    #[test]
    fn second_infostock_theme_closes_span_and_survives_replay() {
        let config = MoveReasonConfig::default();
        let mut tracker = MoveReasonTracker::new();
        tracker.record_news_hit(news_hit("000150", MoveDirection::Up, "t1", NewsSourceKind::InfostockTheme, Some("원전")));

        let q = HashMap::from([("000150".into(), quote("000150", 4.5, 1_200))]);
        let ev1 = tracker.apply_minute(1_000, &session(&q), &HashMap::new(), &config, NewsTickStats::default());
        assert!(ev1.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { kind: ReasonKind::News, .. })));

        tracker.record_news_hit(news_hit("000150", MoveDirection::Up, "t2", NewsSourceKind::InfostockTheme, Some("로봇")));
        let ev2 = tracker.apply_minute(1_060, &session(&q), &HashMap::new(), &config, NewsTickStats::default());
        assert!(ev2.iter().any(|e| matches!(e, MoveReasonEvent::InfostockThemeAmbiguous { code, .. } if code == "000150")));
        assert!(ev2.iter().any(|e| matches!(e, MoveReasonEvent::ReasonClosed { kind: ReasonKind::News, cause: EndCause::ConditionLost, .. })));
        assert!(tracker.active_span("000150", ReasonKind::News).is_none());

        let mut all_events = ev1;
        all_events.extend(ev2);
        let mut replayed = MoveReasonTracker::replay(&all_events, &config);
        let ev3 = replayed.apply_minute(1_120, &session(&q), &HashMap::new(), &config, NewsTickStats::default());
        assert!(!ev3.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { code, kind: ReasonKind::News, .. } if code == "000150")));
    }
}
