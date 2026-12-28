use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use domain::{KstDate, KstTime, StockCode};
use market_time::Clock;
use shared_data::move_reasons::history::{HistoryDay, HistoryMove, HistoryReason, history_dir, history_path, replace_day};

use crate::args::{ArgSpec, Arguments};
use crate::fs_util::{ArchiveLock, remove_path_if_exists, write_atomically};

use super::RECORDING_END;
use super::model::{MoveDirection, MoveReasonEvent, ReasonDetail, ReasonKind, ThemeSource};
use super::report::parse_cli_date;
use super::store::{MOVE_REASONS_FOLDER, events_path, read_events};

const SUMMARIZED_DAYS_FILE: &str = "summarized-days.json";

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum ReasonIdentity {
    News(String),
    Theme(ThemeSource, String),
}

impl ReasonIdentity {
    fn of(detail: &ReasonDetail) -> Self {
        match detail {
            ReasonDetail::News(news) => Self::News(news.article_id.clone()),
            ReasonDetail::Theme(theme) => Self::Theme(theme.source, theme.theme_name.clone()),
        }
    }
}

struct OpenSpan {
    direction: MoveDirection,
    since: i64,
    detail: ReasonDetail,
}

#[derive(Default)]
struct StockDraft {
    open: BTreeMap<ReasonKind, OpenSpan>,
    pauses: Vec<(i64, Option<i64>)>,
    peaks: BTreeMap<MoveDirection, f64>,
    reasons: BTreeMap<(MoveDirection, ReasonIdentity), HistoryReason>,
}

impl StockDraft {
    fn raise_peak(&mut self, direction: MoveDirection, change_pct: f64) {
        let peak = self.peaks.entry(direction).or_insert(change_pct);
        if change_pct.abs() > peak.abs() {
            *peak = change_pct;
        }
    }

    fn open_span(&mut self, kind: ReasonKind, span: OpenSpan) {
        self.close_span(kind, span.since);
        self.open.insert(kind, span);
    }

    fn close_span(&mut self, kind: ReasonKind, at: i64) {
        let Some(span) = self.open.remove(&kind) else {
            return;
        };
        let paused: i64 = self
            .pauses
            .iter()
            .map(|&(from, until)| (until.unwrap_or(at).min(at) - from.max(span.since)).max(0))
            .sum();
        let held = u32::try_from((at - span.since - paused).max(0)).unwrap_or(u32::MAX);
        let reason = self
            .reasons
            .entry((span.direction, ReasonIdentity::of(&span.detail)))
            .or_insert(HistoryReason { first_at: span.since, held_secs: 0, detail: span.detail });
        reason.held_secs = reason.held_secs.saturating_add(held);
    }

    fn pause(&mut self, at: i64) {
        let resumed_at = self.pauses.last().and_then(|&(_, until)| until);
        self.pauses.push((resumed_at.map_or(at, |resumed| at.max(resumed)), None));
    }

    fn resume(&mut self, at: i64) {
        if let Some((_, until @ None)) = self.pauses.last_mut() {
            *until = Some(at);
        }
    }

    fn finish(mut self, date: KstDate, last_tick: i64) -> Option<HistoryDay> {
        let still_open: Vec<(ReasonKind, i64)> = self.open.iter().map(|(kind, span)| (*kind, span.since)).collect();
        for (kind, since) in still_open {
            self.close_span(kind, last_tick.max(since));
        }
        let mut by_direction: BTreeMap<MoveDirection, Vec<HistoryReason>> = BTreeMap::new();
        for ((direction, _), reason) in self.reasons {
            by_direction.entry(direction).or_default().push(reason);
        }
        let mut moves: Vec<(i64, HistoryMove)> = by_direction
            .into_iter()
            .map(|(direction, mut reasons)| {
                reasons.sort_by(representative_first);
                let first_at = reasons.iter().map(|reason| reason.first_at).min().unwrap_or_default();
                let peak_change_pct = self.peaks.get(&direction).copied().unwrap_or_default();
                (first_at, HistoryMove { direction, peak_change_pct, reasons })
            })
            .collect();
        moves.sort_by_key(|(first_at, _)| *first_at);
        (!moves.is_empty()).then(|| HistoryDay { date, moves: moves.into_iter().map(|(_, moved)| moved).collect() })
    }
}

fn representative_first(a: &HistoryReason, b: &HistoryReason) -> Ordering {
    match (&a.detail, &b.detail) {
        (ReasonDetail::News(a), ReasonDetail::News(b)) => b.is_higher_rank_than(a).cmp(&a.is_higher_rank_than(b)),
        (ReasonDetail::News(_), ReasonDetail::Theme(_)) => Ordering::Less,
        (ReasonDetail::Theme(_), ReasonDetail::News(_)) => Ordering::Greater,
        (ReasonDetail::Theme(x), ReasonDetail::Theme(y)) => b
            .held_secs
            .cmp(&a.held_secs)
            .then_with(|| a.first_at.cmp(&b.first_at))
            .then_with(|| x.source.cmp(&y.source))
            .then_with(|| x.theme_name.cmp(&y.theme_name)),
    }
}

pub fn summarize_day(date: KstDate, events: &[MoveReasonEvent]) -> BTreeMap<String, HistoryDay> {
    let mut drafts: BTreeMap<&str, StockDraft> = BTreeMap::new();
    let mut last_tick = 0;
    for event in events {
        match event {
            MoveReasonEvent::MinuteTick { at, .. } => last_tick = *at,
            MoveReasonEvent::MoveObserved { code, direction, change_pct, .. } => {
                drafts.entry(code).or_default().raise_peak(*direction, *change_pct);
            }
            MoveReasonEvent::ReasonOpened { at, code, direction, kind, detail, change_pct, .. } => {
                let draft = drafts.entry(code).or_default();
                draft.raise_peak(*direction, *change_pct);
                draft.open_span(*kind, OpenSpan { direction: *direction, since: *at, detail: detail.clone() });
            }
            MoveReasonEvent::ReasonClosed { at, code, kind, .. } => {
                drafts.entry(code).or_default().close_span(*kind, *at);
            }
            MoveReasonEvent::TradingPaused { at, code } => drafts.entry(code).or_default().pause(*at),
            MoveReasonEvent::TradingResumed { at, code } => drafts.entry(code).or_default().resume(*at),
            MoveReasonEvent::InfostockThemeAmbiguous { .. } => {}
        }
    }
    drafts
        .into_iter()
        .filter(|(code, _)| StockCode::parse(code).is_ok())
        .filter_map(|(code, draft)| draft.finish(date, last_tick).map(|day| (code.to_owned(), day)))
        .collect()
}

pub(super) fn recording_is_over(date: KstDate, now: KstTime) -> bool {
    date < now.kst_date() || (date == now.kst_date() && now.kst_time_of_day() >= RECORDING_END)
}

pub(super) fn recorded_days(shared_dir: &Path) -> io::Result<BTreeSet<KstDate>> {
    let entries = match std::fs::read_dir(shared_dir.join(MOVE_REASONS_FOLDER)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(error) => return Err(error),
    };
    let mut days = BTreeSet::new();
    for entry in entries {
        let name = entry?.file_name();
        if let Some(date) = name.to_str().and_then(|name| name.strip_suffix(".jsonl")).and_then(KstDate::parse_yyyymmdd) {
            days.insert(date);
        }
    }
    Ok(days)
}

fn summarized_days(shared_dir: &Path) -> io::Result<BTreeSet<String>> {
    let path = history_dir(shared_dir).join(SUMMARIZED_DAYS_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            tracing::warn!(path = %path.display(), %error, "정리한 날 목록을 읽지 못해 다시 정리합니다");
            BTreeSet::new()
        })),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(error) => Err(error),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct DayCounts {
    pub stocks: usize,
    pub reasons: usize,
}

pub(super) struct HistoryWriter {
    shared_dir: PathBuf,
    _lock: ArchiveLock,
}

impl HistoryWriter {
    pub(super) fn lock(shared_dir: &Path) -> io::Result<Self> {
        let _lock = ArchiveLock::acquire(&history_dir(shared_dir))?;
        Ok(Self { shared_dir: shared_dir.to_path_buf(), _lock })
    }

    fn write_day(&self, date: KstDate) -> io::Result<BTreeMap<String, HistoryDay>> {
        let events = read_events(&events_path(&self.shared_dir, date))?;
        let summary = summarize_day(date, &events);
        let failures: Vec<String> = summary
            .iter()
            .filter_map(|(code, day)| {
                let path = history_path(&self.shared_dir, code);
                self.set_line(&path, date, Some(day)).err().map(|error| format!("{}: {error}", path.display()))
            })
            .collect();
        if failures.is_empty() { Ok(summary) } else { Err(io::Error::other(failures.join(", "))) }
    }

    fn set_line(&self, path: &Path, date: KstDate, day: Option<&HistoryDay>) -> io::Result<()> {
        let before = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error),
        };
        let after = replace_day(&before, date, day)?;
        if after == before {
            Ok(())
        } else if after.is_empty() {
            remove_path_if_exists(path)
        } else {
            write_atomically(path, after.as_bytes())
        }
    }

    fn drop_absent(&self, date: KstDate, summary: &BTreeMap<String, HistoryDay>) -> io::Result<()> {
        for entry in std::fs::read_dir(history_dir(&self.shared_dir))? {
            let path = entry?.path();
            let stock = path.extension().is_some_and(|extension| extension == "jsonl")
                && path.file_stem().and_then(|stem| stem.to_str()).is_some_and(|code| !summary.contains_key(code));
            if stock {
                self.set_line(&path, date, None)?;
            }
        }
        Ok(())
    }

    fn mark(&self, date: KstDate) -> io::Result<()> {
        let mut days = summarized_days(&self.shared_dir)?;
        if days.insert(date.yyyymmdd()) {
            let bytes = serde_json::to_vec(&days).map_err(io::Error::other)?;
            write_atomically(&history_dir(&self.shared_dir).join(SUMMARIZED_DAYS_FILE), &bytes)?;
        }
        Ok(())
    }

    pub(super) fn rewrite_day(&self, date: KstDate) -> io::Result<DayCounts> {
        let summary = self.write_day(date)?;
        self.drop_absent(date, &summary)?;
        self.mark(date)?;
        let reasons = summary.values().flat_map(|day| &day.moves).map(|moved| moved.reasons.len()).sum();
        Ok(DayCounts { stocks: summary.len(), reasons })
    }
}

pub fn summarize_pending(shared_dir: &Path, now: KstTime) -> io::Result<()> {
    let ended: Vec<KstDate> = recorded_days(shared_dir)?.into_iter().filter(|date| recording_is_over(*date, now)).collect();
    let done = summarized_days(shared_dir)?;
    if ended.iter().all(|date| done.contains(&date.yyyymmdd())) {
        return Ok(());
    }
    let writer = HistoryWriter::lock(shared_dir)?;
    let done = summarized_days(shared_dir)?;
    let mut failures = Vec::new();
    for date in ended.into_iter().filter(|date| !done.contains(&date.yyyymmdd())) {
        if let Err(error) = writer.write_day(date).and_then(|_| writer.mark(date)) {
            failures.push(format!("{}: {error}", events_path(shared_dir, date).display()));
        }
    }
    if failures.is_empty() { Ok(()) } else { Err(io::Error::other(failures.join(", "))) }
}

const SUMMARIZE_ARG_SPEC: ArgSpec = ArgSpec { value_options: &["date", "shared"], flag_options: &[] };

const SUMMARIZE_USAGE: &str = "사용법: collector move-reasons-summarize [--date YYYY-MM-DD] [--data <폴더>] [--shared <폴더>]";

pub fn run_summarize_cli(raw_args: &[String]) -> ExitCode {
    let args = match Arguments::parse(raw_args, &SUMMARIZE_ARG_SPEC) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}\n{SUMMARIZE_USAGE}");
            return ExitCode::from(2);
        }
    };
    let shared_dir = args.value("shared").map_or_else(|| args.data_dir().join("shared"), PathBuf::from);
    let now = Clock::system().now();
    let dates = match args.value("date") {
        Some(raw) => {
            let Some(date) = parse_cli_date(raw) else {
                eprintln!("날짜 형식이 틀렸습니다(YYYY-MM-DD 또는 YYYYMMDD): {raw}");
                return ExitCode::from(2);
            };
            if !recording_is_over(date, now) {
                eprintln!("아직 기록 중인 날은 요약하지 않습니다: {date}");
                return ExitCode::from(2);
            }
            vec![date]
        }
        None => match recorded_days(&shared_dir) {
            Ok(days) => days.into_iter().filter(|date| recording_is_over(*date, now)).collect(),
            Err(error) => {
                eprintln!("기록 폴더를 읽지 못했습니다({}): {error}", shared_dir.display());
                return ExitCode::from(1);
            }
        },
    };
    if dates.is_empty() {
        println!("요약할 기록이 없습니다");
        return ExitCode::SUCCESS;
    }
    let writer = match HistoryWriter::lock(&shared_dir) {
        Ok(writer) => writer,
        Err(error) => {
            eprintln!("이력 폴더를 잠그지 못했습니다({}): {error}", history_dir(&shared_dir).display());
            return ExitCode::from(1);
        }
    };
    let mut outcome = ExitCode::SUCCESS;
    for date in dates {
        match writer.rewrite_day(date) {
            Ok(counts) => println!("{date} 종목 {}개, 이유 {}개", counts.stocks, counts.reasons),
            Err(error) => {
                eprintln!("{date} 요약에 실패했습니다({}): {error}", events_path(&shared_dir, date).display());
                outcome = ExitCode::from(1);
            }
        }
    }
    outcome
}
