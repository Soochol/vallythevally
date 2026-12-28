use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use domain::{KstDate, KstTime};
use market_time::Clock;

use crate::args::{ArgSpec, Arguments};

use super::config::MoveReasonConfig;
use super::model::{
    MoveDirection, MoveReasonEvent, NewsReason, ReasonDetail, ReasonKind, ThemeSource, meets_abs_threshold,
};
use super::store::{MOVE_REASONS_FOLDER, events_path, read_events};

const HOUR_BUCKET_LABELS: [&str; 11] = [
    "09:00-09:59",
    "10:00-10:59",
    "11:00-11:59",
    "12:00-12:59",
    "13:00-13:59",
    "14:00-14:59",
    "15:00-15:59",
    "16:00-16:59",
    "17:00-17:59",
    "18:00-18:59",
    "19:00-20:00",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HourBucket {
    pub label: &'static str,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewsCallStats {
    pub minutes: usize,
    pub total_calls: u64,
    pub min: u32,
    pub median: u32,
    pub max: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectionReport {
    pub total: usize,
    pub news: usize,
    pub recommended_theme: usize,
    pub kiwoom_theme: usize,
    pub none: usize,
    pub with_recommended_theme: usize,
    pub with_kiwoom_theme: usize,
    pub first_reason_hour_buckets: Vec<HourBucket>,
    pub median_delay_secs: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StockReportRow {
    pub direction: MoveDirection,
    pub code: String,
    pub name: String,
    pub peak_change_pct: f64,
    pub max_traded_million_won: u64,
    pub reached_threshold_at: i64,
    pub first_reason_at: Option<i64>,
    pub delay_secs: Option<i64>,
    pub primary_kind: Option<ReasonKind>,
    pub primary_reason: String,
    pub press: String,
    pub article_time: String,
    pub article_id: String,
    pub article_title: String,
    pub recommended_themes: Vec<String>,
    pub kiwoom_themes: Vec<String>,
    pub peers: Vec<String>,
    pub all_article_titles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DailyReport {
    pub date: KstDate,
    pub min_change_pct: f64,
    pub min_traded_million_won: u64,
    pub up: DirectionReport,
    pub down: DirectionReport,
    pub news_calls_per_minute: NewsCallStats,
    pub rows: Vec<StockReportRow>,
}

enum PrimaryReason<'a> {
    News(&'a NewsReason),
    Theme(ThemeSource, &'a str, &'a [String]),
    None,
}

struct StockAccumulator {
    name: String,
    peak_change_pct: f64,
    max_traded_million_won: u64,
    reached_threshold_at: Option<i64>,
    first_reason_at: Option<i64>,
    primary_news: Option<NewsReason>,
    primary_recommended: Option<(String, Vec<String>)>,
    primary_kiwoom: Option<(String, Vec<String>)>,
    recommended_themes: BTreeSet<String>,
    kiwoom_themes: BTreeSet<String>,
    all_article_titles: BTreeSet<String>,
}

impl StockAccumulator {
    fn new(name: String) -> Self {
        Self {
            name,
            peak_change_pct: 0.0,
            max_traded_million_won: 0,
            reached_threshold_at: None,
            first_reason_at: None,
            primary_news: None,
            primary_recommended: None,
            primary_kiwoom: None,
            recommended_themes: BTreeSet::new(),
            kiwoom_themes: BTreeSet::new(),
            all_article_titles: BTreeSet::new(),
        }
    }

    fn update_quote(&mut self, at: i64, name: &str, change_pct: f64, traded_million_won: u64, min_change_pct: f64) {
        if !name.is_empty() {
            self.name = name.to_owned();
        }
        if change_pct.abs() > self.peak_change_pct.abs() {
            self.peak_change_pct = change_pct;
        }
        self.max_traded_million_won = self.max_traded_million_won.max(traded_million_won);
        if meets_abs_threshold(change_pct, min_change_pct) {
            self.reached_threshold_at = Some(self.reached_threshold_at.map_or(at, |prev| prev.min(at)));
        }
    }

    fn primary(&self) -> PrimaryReason<'_> {
        if let Some(news) = &self.primary_news {
            PrimaryReason::News(news)
        } else if let Some((name, peers)) = &self.primary_recommended {
            PrimaryReason::Theme(ThemeSource::Recommended, name, peers)
        } else if let Some((name, peers)) = &self.primary_kiwoom {
            PrimaryReason::Theme(ThemeSource::Kiwoom, name, peers)
        } else {
            PrimaryReason::None
        }
    }
}

pub fn build_report(date: KstDate, events: &[MoveReasonEvent], config: &MoveReasonConfig) -> DailyReport {
    let mut accs: BTreeMap<(String, MoveDirection), StockAccumulator> = BTreeMap::new();
    let mut per_minute_calls: Vec<u32> = Vec::new();

    for event in events {
        match event {
            MoveReasonEvent::MinuteTick { news_list_calls, news_article_calls, .. } => {
                per_minute_calls.push(news_list_calls + news_article_calls);
            }
            MoveReasonEvent::MoveObserved { at, code, name, direction, change_pct, traded_million_won } => {
                let acc = accs
                    .entry((code.clone(), *direction))
                    .or_insert_with(|| StockAccumulator::new(name.clone()));
                acc.update_quote(*at, name, *change_pct, *traded_million_won, config.report_min_change_pct);
            }
            MoveReasonEvent::ReasonOpened { at, code, name, direction, detail, change_pct, traded_million_won, .. } => {
                let acc = accs
                    .entry((code.clone(), *direction))
                    .or_insert_with(|| StockAccumulator::new(name.clone()));
                acc.update_quote(*at, name, *change_pct, *traded_million_won, config.report_min_change_pct);
                acc.first_reason_at = Some(acc.first_reason_at.map_or(*at, |prev| prev.min(*at)));
                match detail {
                    ReasonDetail::News(news) => {
                        if !news.article_title.is_empty() {
                            acc.all_article_titles.insert(news.article_title.clone());
                        }
                        if acc.primary_news.as_ref().is_none_or(|prev| news.is_higher_rank_than(prev)) {
                            acc.primary_news = Some(news.clone());
                        }
                    }
                    ReasonDetail::Theme(theme) => {
                        let peers = || {
                            theme
                                .peers
                                .iter()
                                .map(|p| format!("{}({:+.2}%)", p.name, p.change_pct))
                                .collect()
                        };
                        match theme.source {
                            ThemeSource::Recommended => {
                                acc.recommended_themes.insert(theme.theme_name.clone());
                                if acc.primary_recommended.is_none() {
                                    acc.primary_recommended = Some((theme.theme_name.clone(), peers()));
                                }
                            }
                            ThemeSource::Kiwoom => {
                                acc.kiwoom_themes.insert(theme.theme_name.clone());
                                if acc.primary_kiwoom.is_none() {
                                    acc.primary_kiwoom = Some((theme.theme_name.clone(), peers()));
                                }
                            }
                        }
                    }
                }
            }
            MoveReasonEvent::ReasonClosed { .. }
            | MoveReasonEvent::InfostockThemeAmbiguous { .. }
            | MoveReasonEvent::TradingPaused { .. }
            | MoveReasonEvent::TradingResumed { .. } => {}
        }
    }

    let mut rows: Vec<StockReportRow> = Vec::new();
    for ((code, direction), acc) in accs {
        let Some(reached_threshold_at) = acc.reached_threshold_at else {
            continue;
        };
        if !meets_abs_threshold(acc.peak_change_pct, config.report_min_change_pct)
            || acc.max_traded_million_won < config.report_min_traded_million_won
        {
            continue;
        }
        let (primary_kind, primary_reason, press, article_time, article_id, article_title, peers) =
            match acc.primary() {
                PrimaryReason::News(news) => (
                    Some(ReasonKind::News),
                    news.reason.clone(),
                    news.press.clone(),
                    news.article_time.clone(),
                    news.article_id.clone(),
                    news.article_title.clone(),
                    Vec::new(),
                ),
                PrimaryReason::Theme(source, theme_name, peers) => (
                    Some(source.reason_kind()),
                    theme_name.to_owned(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    peers.to_vec(),
                ),
                PrimaryReason::None => (
                    None,
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    Vec::new(),
                ),
            };

        let delay_secs = acc.first_reason_at.map(|first| first - reached_threshold_at);
        rows.push(StockReportRow {
            direction,
            code,
            name: acc.name,
            peak_change_pct: acc.peak_change_pct,
            max_traded_million_won: acc.max_traded_million_won,
            reached_threshold_at,
            first_reason_at: acc.first_reason_at,
            delay_secs,
            primary_kind,
            primary_reason,
            press,
            article_time,
            article_id,
            article_title,
            recommended_themes: acc.recommended_themes.into_iter().collect(),
            kiwoom_themes: acc.kiwoom_themes.into_iter().collect(),
            peers,
            all_article_titles: acc.all_article_titles.into_iter().collect(),
        });
    }

    rows.sort_by(|a, b| {
        a.direction
            .cmp(&b.direction)
            .then_with(|| b.peak_change_pct.abs().total_cmp(&a.peak_change_pct.abs()))
            .then_with(|| b.max_traded_million_won.cmp(&a.max_traded_million_won))
            .then_with(|| a.code.cmp(&b.code))
    });

    let up = summarize_direction(&rows, MoveDirection::Up);
    let down = summarize_direction(&rows, MoveDirection::Down);
    let news_calls_per_minute = summarize_news_calls(&per_minute_calls);

    DailyReport {
        date,
        min_change_pct: config.report_min_change_pct,
        min_traded_million_won: config.report_min_traded_million_won,
        up,
        down,
        news_calls_per_minute,
        rows,
    }
}

fn summarize_direction(rows: &[StockReportRow], direction: MoveDirection) -> DirectionReport {
    let mut total = 0usize;
    let mut news = 0usize;
    let mut recommended_theme = 0usize;
    let mut kiwoom_theme = 0usize;
    let mut none = 0usize;
    let mut with_recommended_theme = 0usize;
    let mut with_kiwoom_theme = 0usize;
    let mut bucket_counts = [0usize; HOUR_BUCKET_LABELS.len()];
    let mut delays = Vec::new();

    for row in rows.iter().filter(|r| r.direction == direction) {
        total += 1;
        match row.primary_kind {
            Some(ReasonKind::News) => news += 1,
            Some(ReasonKind::RecommendedTheme) => recommended_theme += 1,
            Some(ReasonKind::KiwoomTheme) => kiwoom_theme += 1,
            None => none += 1,
        }
        if !row.recommended_themes.is_empty() {
            with_recommended_theme += 1;
        }
        if !row.kiwoom_themes.is_empty() {
            with_kiwoom_theme += 1;
        }
        if let Some(first_at) = row.first_reason_at {
            bucket_counts[hour_bucket_index(first_at)] += 1;
        }
        if let Some(delay) = row.delay_secs {
            delays.push(delay);
        }
    }

    delays.sort_unstable();
    let median_delay_secs = median_i64(&delays);
    let first_reason_hour_buckets = HOUR_BUCKET_LABELS
        .iter()
        .zip(bucket_counts)
        .map(|(&label, count)| HourBucket { label, count })
        .collect();

    DirectionReport {
        total,
        news,
        recommended_theme,
        kiwoom_theme,
        none,
        with_recommended_theme,
        with_kiwoom_theme,
        first_reason_hour_buckets,
        median_delay_secs,
    }
}

fn summarize_news_calls(per_minute: &[u32]) -> NewsCallStats {
    if per_minute.is_empty() {
        return NewsCallStats { minutes: 0, total_calls: 0, min: 0, median: 0, max: 0 };
    }
    let mut sorted = per_minute.to_vec();
    sorted.sort_unstable();
    let total_calls: u64 = sorted.iter().map(|&v| u64::from(v)).sum();
    let median = if sorted.len() % 2 == 1 {
        sorted[sorted.len() / 2]
    } else {
        (sorted[sorted.len() / 2 - 1] + sorted[sorted.len() / 2]) / 2
    };
    NewsCallStats {
        minutes: sorted.len(),
        total_calls,
        min: sorted[0],
        median,
        max: sorted[sorted.len() - 1],
    }
}

fn hour_bucket_index(unix_secs: i64) -> usize {
    let hour = KstTime::from_unix(unix_secs).kst_time_of_day().secs() / 3600;
    (hour.saturating_sub(9) as usize).min(HOUR_BUCKET_LABELS.len() - 1)
}

fn median_i64(sorted: &[i64]) -> Option<i64> {
    if sorted.is_empty() {
        return None;
    }
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        Some(sorted[mid])
    } else {
        Some((sorted[mid - 1] + sorted[mid]) / 2)
    }
}

fn pct(part: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        (part as f64) * 100.0 / (total as f64)
    }
}

fn format_change_label(pct: f64) -> String {
    if (pct - pct.round()).abs() < 1e-9 {
        format!("{:.0}%", pct)
    } else {
        format!("{:.1}%", pct)
    }
}

fn format_traded_label(million_won: u64) -> String {
    if million_won.is_multiple_of(100) {
        format!("{}억", million_won / 100)
    } else {
        format!("{}백만원", million_won)
    }
}

pub fn format_summary(report: &DailyReport) -> String {
    let mut out = String::new();
    let chg = format_change_label(report.min_change_pct);
    let traded = format_traded_label(report.min_traded_million_won);
    out.push_str(&format!("등락 이유 일간 측정 보고 ({})\n", report.date));
    format_direction_section(&mut out, &format!("상승 ({chg} 이상 · 거래대금 {traded} 이상)"), &chg, &report.up);
    format_direction_section(&mut out, &format!("하락 ({chg} 이상 · 거래대금 {traded} 이상)"), &chg, &report.down);
    let calls = &report.news_calls_per_minute;
    out.push_str(&format!(
        "\n[분당 뉴스 조회 호출] 기록 분={}, 총 호출={}, 최소={}, 중앙값={}, 최대={}\n",
        calls.minutes, calls.total_calls, calls.min, calls.median, calls.max
    ));
    out
}

fn format_direction_section(out: &mut String, heading: &str, chg: &str, dir: &DirectionReport) {
    out.push_str(&format!("\n[{heading}] 대상={}종목\n", dir.total));
    out.push_str(&format!(
        "  우선순위 집계: 뉴스={}({:.1}%), 추천 테마={}({:.1}%), 키움 테마={}({:.1}%), 없음={}({:.1}%)\n",
        dir.news,
        pct(dir.news, dir.total),
        dir.recommended_theme,
        pct(dir.recommended_theme, dir.total),
        dir.kiwoom_theme,
        pct(dir.kiwoom_theme, dir.total),
        dir.none,
        pct(dir.none, dir.total),
    ));
    out.push_str(&format!(
        "  테마 중복 보유: 추천 테마={}, 키움 테마={}\n",
        dir.with_recommended_theme, dir.with_kiwoom_theme
    ));
    let buckets: Vec<String> = dir
        .first_reason_hour_buckets
        .iter()
        .map(|b| format!("{}={}", b.label, b.count))
        .collect();
    out.push_str(&format!("  첫 이유 시각:  {}\n", buckets.join(", ")));
    match dir.median_delay_secs {
        Some(secs) => out.push_str(&format!("  {chg} 도달→이유 중앙값: {secs}초\n")),
        None => out.push_str(&format!("  {chg} 도달→이유 중앙값: -\n")),
    }
}

pub fn write_detail_tsv(path: &Path, report: &DailyReport) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(path)?;
    writeln!(
        file,
        "direction\tcode\tname\tpeak_change_pct\tmax_traded_million_won\treached_threshold_kst\tfirst_reason_kst\tdelay_secs\tprimary_kind\tprimary_reason\tpress\tarticle_time\tarticle_id\tarticle_title\trecommended_themes\tkiwoom_themes\tpeers\tall_article_titles"
    )?;
    for row in &report.rows {
        let reached_kst = KstTime::from_unix(row.reached_threshold_at).kst_time_of_day().to_string();
        let first_kst = row
            .first_reason_at
            .map(|at| KstTime::from_unix(at).kst_time_of_day().to_string())
            .unwrap_or_default();
        let delay = row.delay_secs.map(|s| s.to_string()).unwrap_or_default();
        let kind = row.primary_kind.map(ReasonKind::label).unwrap_or("없음");
        writeln!(
            file,
            "{}\t{}\t{}\t{:.2}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            row.direction.label(),
            tsv_field(&row.code),
            tsv_field(&row.name),
            row.peak_change_pct,
            row.max_traded_million_won,
            reached_kst,
            first_kst,
            delay,
            kind,
            tsv_field(&row.primary_reason),
            tsv_field(&row.press),
            tsv_field(&row.article_time),
            tsv_field(&row.article_id),
            tsv_field(&row.article_title),
            tsv_field(&row.recommended_themes.join(" | ")),
            tsv_field(&row.kiwoom_themes.join(" | ")),
            tsv_field(&row.peers.join(", ")),
            tsv_field(&row.all_article_titles.join(" | ")),
        )?;
    }
    file.flush()?;
    Ok(())
}

fn tsv_field(raw: &str) -> String {
    raw.replace(['\t', '\r', '\n'], " ")
}

pub(super) fn parse_cli_date(raw: &str) -> Option<KstDate> {
    let trimmed = raw.trim();
    if trimmed.len() == 10 && trimmed.as_bytes()[4] == b'-' && trimmed.as_bytes()[7] == b'-' {
        let compact = format!("{}{}{}", &trimmed[0..4], &trimmed[5..7], &trimmed[8..10]);
        return KstDate::parse_yyyymmdd(&compact);
    }
    KstDate::parse_yyyymmdd(trimmed)
}

const REPORT_ARG_SPEC: ArgSpec = ArgSpec {
    value_options: &["date", "shared", "out"],
    flag_options: &[],
};

pub fn run_report_cli(raw_args: &[String]) -> ExitCode {
    let args = match Arguments::parse(raw_args, &REPORT_ARG_SPEC) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            eprintln!("사용법: collector move-reasons-report [--date YYYY-MM-DD] [--data <폴더>] [--shared <폴더>] [--out <파일>]");
            return ExitCode::from(2);
        }
    };
    let date = match args.value("date") {
        Some(raw) => match parse_cli_date(raw) {
            Some(date) => date,
            None => {
                eprintln!("날짜 형식이 틀렸습니다(YYYY-MM-DD 또는 YYYYMMDD): {raw}");
                return ExitCode::from(2);
            }
        },
        None => Clock::system().now().kst_date(),
    };
    let shared_dir = args
        .value("shared")
        .map(PathBuf::from)
        .unwrap_or_else(|| args.data_dir().join("shared"));
    let input_path = events_path(&shared_dir, date);
    let events = match read_events(&input_path) {
        Ok(events) => events,
        Err(error) => {
            eprintln!("기록 파일을 읽지 못했습니다({}): {error}", input_path.display());
            return ExitCode::from(1);
        }
    };
    let config = MoveReasonConfig::default();
    let report = build_report(date, &events, &config);
    let out_path = args.value("out").map(PathBuf::from).unwrap_or_else(|| {
        shared_dir
            .join(MOVE_REASONS_FOLDER)
            .join(format!("{}-report.tsv", date.yyyymmdd()))
    });
    if let Err(error) = write_detail_tsv(&out_path, &report) {
        eprintln!("상세 보고 파일을 쓰지 못했습니다({}): {error}", out_path.display());
        return ExitCode::from(1);
    }
    print!("{}", format_summary(&report));
    println!("상세 파일: {}", out_path.display());
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use market_time::kst;

    use super::*;
    use crate::shared::move_reasons::model::{NewsSourceKind, PeerMove, ThemeReason, ThemeSource};

    #[test]
    fn daily_report_filters_splits_and_computes_medians_and_tsv() {
        let day = KstDate::new(2026, 11, 23).unwrap();
        let t0905 = kst(day, 9, 5, 0).unix();
        let t0907 = kst(day, 9, 7, 0).unix();
        let t1010 = kst(day, 10, 10, 0).unix();
        let t1015 = kst(day, 10, 15, 0).unix();

        let events = vec![
            MoveReasonEvent::MinuteTick { at: t0905, evaluated_stocks: 100, news_list_calls: 2, news_article_calls: 1, news_failures: 0, news_rate_limited: 0 },
            MoveReasonEvent::MinuteTick { at: t0907, evaluated_stocks: 100, news_list_calls: 5, news_article_calls: 2, news_failures: 0, news_rate_limited: 0 },
            MoveReasonEvent::MinuteTick { at: t1010, evaluated_stocks: 100, news_list_calls: 1, news_article_calls: 0, news_failures: 0, news_rate_limited: 0 },
            MoveReasonEvent::MoveObserved { at: t0905, code: "005930".into(), name: "삼성전자".into(), direction: MoveDirection::Up, change_pct: 4.5, traded_million_won: 2_500 },
            MoveReasonEvent::ReasonOpened {
                at: t0907,
                code: "005930".into(),
                name: "삼성전자".into(),
                direction: MoveDirection::Up,
                kind: ReasonKind::News,
                detail: ReasonDetail::News(NewsReason {
                    reason: "HBM4 수주".into(),
                    press: "이데일리".into(),
                    article_time: "09:06:00".into(),
                    article_id: "20261123:0001:24:02".into(),
                    article_title: "[특징주] 삼성전자, HBM4 수주에 4% 강세".into(),
                    source_kind: NewsSourceKind::FeaturedArticle,
                    theme_name: None,
                }),
                change_pct: 4.5,
                traded_million_won: 2_500,
            },
            MoveReasonEvent::MoveObserved { at: t1010, code: "000660".into(), name: "SK하이닉스".into(), direction: MoveDirection::Down, change_pct: -3.5, traded_million_won: 1_500 },
            MoveReasonEvent::ReasonOpened {
                at: t1015,
                code: "000660".into(),
                name: "SK하이닉스".into(),
                direction: MoveDirection::Down,
                kind: ReasonKind::RecommendedTheme,
                detail: ReasonDetail::Theme(ThemeReason {
                    source: ThemeSource::Recommended,
                    theme_name: "반도체".into(),
                    peer_count: 4,
                    same_dir_count: 4,
                    avg_change_pct: -2.0,
                    peers: vec![PeerMove { code: "042700".into(), name: "한미반도체".into(), change_pct: -2.5 }],
                }),
                change_pct: -3.5,
                traded_million_won: 1_500,
            },
            MoveReasonEvent::MoveObserved { at: t0905, code: "999999".into(), name: "소액종목".into(), direction: MoveDirection::Up, change_pct: 6.0, traded_million_won: 500 },
        ];

        let report = build_report(day, &events, &MoveReasonConfig::default());
        assert_eq!(report.up.total, 1);
        assert_eq!(report.up.news, 1);
        assert_eq!(report.up.median_delay_secs, Some(120));
        assert_eq!(report.down.total, 1);
        assert_eq!(report.down.recommended_theme, 1);
        assert_eq!(report.down.median_delay_secs, Some(300));
        assert_eq!(report.news_calls_per_minute, NewsCallStats { minutes: 3, total_calls: 11, min: 1, median: 3, max: 7 });

        let dir = tempfile::tempdir().unwrap();
        let tsv_path = dir.path().join("report.tsv");
        write_detail_tsv(&tsv_path, &report).unwrap();
        let tsv = std::fs::read_to_string(&tsv_path).unwrap();
        assert!(tsv.contains("HBM4 수주"));
        assert!(tsv.contains("[특징주] 삼성전자, HBM4 수주에 4% 강세"));
        assert!(!tsv.contains("소액종목"));
    }
}
