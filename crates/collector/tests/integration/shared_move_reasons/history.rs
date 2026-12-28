use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime};

use collector::protocol::KeyName;
use collector::shared::move_reasons::{
    EndCause, MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind, ReasonDetail, ReasonKind, ThemeReason,
    ThemeSource, append_events, events_path, read_events, summarize_day, summarize_pending,
};
use collector::shared::{JobLoop, JobName, LoopStats, Market, SharedJob, Slice};
use domain::{KstDate, KstTime};
use market_time::{Clock, kst};
use serde_json::Value;
use shared_data::move_reasons::history::{HistoryDay, history_dir, history_path, read_history};
use shared_data::{SnapshotRow, ThemeEntry};
use tokio::time::sleep;

use super::helpers::*;

fn day() -> KstDate {
    KstDate::new(2026, 11, 25).unwrap()
}

fn at(hour: u32, minute: u32) -> i64 {
    kst(day(), hour, minute, 0).unix()
}

fn traded(code: &str, change_pct: f64, last_trade: i64) -> SnapshotRow {
    SnapshotRow { traded_at: Some(last_trade), ..snapshot_row(code, day(), change_pct, 2_000) }
}

async fn tick(job: &dyn SharedJob, transport: &Arc<ScriptedNewsTransport>, shared: &Path, hour: u32, minute: u32, rows: Vec<SnapshotRow>) {
    let clock = Clock::frozen(kst(day(), hour, minute, 0));
    let rest = make_rest(transport.clone(), &clock);
    write_quotes(shared, day(), at(hour, minute), rows);
    run_one_tick(job, &rest, shared, day(), &clock, &Value::Null).await;
}

fn events(shared: &Path) -> Vec<MoveReasonEvent> {
    read_events(&events_path(shared, day())).unwrap_or_default()
}

fn codes(prefix: u32) -> Vec<String> {
    (1..=5).map(|index| format!("{:06}", prefix + index * 10)).collect()
}

fn listed(shared: &Path, codes: &[String]) {
    let rows: Vec<_> = codes.iter().map(|code| common_row(code, &format!("가상{code}"), "0")).collect();
    write_symbols(shared, day(), &rows);
}

#[tokio::test(start_paused = true)]
async fn records_from_0900_through_2000_on_trading_days_only() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let calendar = shared.join("calendar");
    std::fs::create_dir_all(&calendar).unwrap();
    std::fs::write(calendar.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261124}]}"#).unwrap();
    let code = "005930".to_owned();
    listed(shared, std::slice::from_ref(&code));
    let transport = Arc::new(ScriptedNewsTransport::default());
    let job = JobName::MoveReasons.job();

    let holiday = KstDate::new(2026, 11, 24).unwrap();
    let clock = Clock::frozen(kst(holiday, 10, 0, 0));
    let rest = make_rest(transport.clone(), &clock);
    run_one_tick(job.as_ref(), &rest, shared, holiday, &clock, &Value::Null).await;
    assert!(!events_path(shared, holiday).exists());

    let rows = || vec![traded(&code, 0.5, at(19, 59))];
    for (hour, minute) in [(8, 59), (20, 1)] {
        tick(job.as_ref(), &transport, shared, hour, minute, rows()).await;
    }
    assert_eq!(transport.total_news_calls(), 0);
    assert!(events(shared).is_empty());

    for (hour, minute) in [(9, 0), (15, 31), (19, 59), (20, 0)] {
        tick(job.as_ref(), &transport, shared, hour, minute, rows()).await;
    }
    let ticks: Vec<i64> = events(shared)
        .iter()
        .filter_map(|event| match event {
            MoveReasonEvent::MinuteTick { at, .. } => Some(*at),
            _ => None,
        })
        .collect();
    assert_eq!(ticks, [at(9, 0), at(15, 31), at(19, 59), at(20, 0)]);
}

fn opened_codes(events: &[MoveReasonEvent], since: i64) -> Vec<String> {
    let mut found: Vec<String> = events
        .iter()
        .filter_map(|event| match event {
            MoveReasonEvent::ReasonOpened { at, code, .. } if *at >= since => Some(code.clone()),
            _ => None,
        })
        .collect();
    found.sort();
    found
}

fn closed_codes(events: &[MoveReasonEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            MoveReasonEvent::ReasonClosed { code, .. } => Some(code.clone()),
            _ => None,
        })
        .collect()
}

fn pauses(events: &[MoveReasonEvent]) -> Vec<(i64, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            MoveReasonEvent::TradingPaused { at, code } => Some((*at, code.clone())),
            _ => None,
        })
        .collect()
}

fn resumes(events: &[MoveReasonEvent]) -> Vec<(i64, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            MoveReasonEvent::TradingResumed { at, code } => Some((*at, code.clone())),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn stopped_quotes_open_nothing_close_nothing_and_stay_out_of_theme_counts() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let ships = codes(100_000);
    let reactors = codes(200_000);
    listed(shared, &[ships.clone(), reactors.clone()].concat());
    write_kiwoom_themes(
        shared,
        day(),
        vec![
            ThemeEntry { code: "319".into(), name: "조선".into(), members: ships.clone() },
            ThemeEntry { code: "320".into(), name: "원전".into(), members: reactors.clone() },
        ],
    );
    let closing_trade = at(15, 30) + 5;
    let quotes = |ship_trade: i64, reactor_pct: f64, reactor_trades: [i64; 5]| -> Vec<SnapshotRow> {
        let ship_rows = ships.iter().map(|code| traded(code, 4.0, ship_trade));
        let reactor_rows = reactors.iter().zip(reactor_trades).map(|(code, trade)| traded(code, reactor_pct, trade));
        ship_rows.chain(reactor_rows).collect()
    };
    let transport = Arc::new(ScriptedNewsTransport::default());
    let job = JobName::MoveReasons.job();

    tick(job.as_ref(), &transport, shared, 15, 0, quotes(at(15, 0), 0.0, [at(15, 0); 5])).await;
    tick(job.as_ref(), &transport, shared, 15, 30, quotes(closing_trade, 0.0, [closing_trade; 5])).await;
    assert_eq!(opened_codes(&events(shared), 0), ships);

    let lists_before = transport.list_calls.load(Ordering::SeqCst);
    tick(job.as_ref(), &transport, shared, 15, 35, quotes(closing_trade, 5.0, [closing_trade; 5])).await;
    assert_eq!(transport.list_calls.load(Ordering::SeqCst), lists_before + 1);
    assert_eq!(opened_codes(&events(shared), at(15, 31)), Vec::<String>::new());
    assert_eq!(closed_codes(&events(shared)), Vec::<String>::new());
    assert_eq!(pauses(&events(shared)), ships.iter().map(|code| (at(15, 30), code.clone())).collect::<Vec<_>>());

    let mut one_reactor = [closing_trade; 5];
    one_reactor[0] = at(16, 4);
    let restarted = JobName::MoveReasons.job();
    let lists_before = transport.list_calls.load(Ordering::SeqCst);
    tick(restarted.as_ref(), &transport, shared, 16, 5, quotes(closing_trade, 5.0, one_reactor)).await;
    assert_eq!(transport.list_calls.load(Ordering::SeqCst), lists_before + 2);
    assert_eq!(opened_codes(&events(shared), at(15, 31)), Vec::<String>::new());
    assert_eq!(closed_codes(&events(shared)), Vec::<String>::new());
    assert_eq!(pauses(&events(shared)).len(), ships.len());
    assert_eq!(summarize_day(day(), &events(shared))[&ships[0]].moves[0].reasons[0].held_secs, 30 * 60);

    tick(restarted.as_ref(), &transport, shared, 18, 0, quotes(at(18, 0), 5.0, [at(18, 0); 5])).await;
    tick(restarted.as_ref(), &transport, shared, 18, 1, quotes(at(18, 0), 5.0, [at(18, 0); 5])).await;
    assert_eq!(resumes(&events(shared)), ships.iter().map(|code| (at(18, 0), code.clone())).collect::<Vec<_>>());
    assert_eq!(opened_codes(&events(shared), at(15, 31)), reactors);
    assert_eq!(summarize_day(day(), &events(shared))[&ships[0]].moves[0].reasons[0].held_secs, 30 * 60 + 60);
}

const SAMSUNG: &str = "005930";

fn news(article_id: &str) -> ReasonDetail {
    ReasonDetail::News(NewsReason {
        reason: format!("이유 {article_id}"),
        press: "이데일리".into(),
        article_time: "09:00:00".into(),
        article_id: article_id.into(),
        article_title: format!("제목 {article_id}"),
        source_kind: NewsSourceKind::FeaturedArticle,
        theme_name: None,
    })
}

fn theme(name: &str) -> ReasonDetail {
    ReasonDetail::Theme(ThemeReason {
        source: ThemeSource::Recommended,
        theme_name: name.into(),
        peer_count: 4,
        same_dir_count: 4,
        avg_change_pct: 3.0,
        peers: Vec::new(),
    })
}

fn opened(at: i64, direction: MoveDirection, detail: ReasonDetail, change_pct: f64) -> MoveReasonEvent {
    MoveReasonEvent::ReasonOpened {
        at,
        code: SAMSUNG.into(),
        name: "삼성전자".into(),
        direction,
        kind: detail.kind(),
        detail,
        change_pct,
        traded_million_won: 2_000,
    }
}

fn closed(at: i64, direction: MoveDirection, kind: ReasonKind) -> MoveReasonEvent {
    MoveReasonEvent::ReasonClosed { at, code: SAMSUNG.into(), direction, kind, cause: EndCause::ConditionLost }
}

fn last_tick(at: i64) -> MoveReasonEvent {
    MoveReasonEvent::MinuteTick { at, evaluated_stocks: 1, news_list_calls: 0, news_article_calls: 0, news_failures: 0, news_rate_limited: 0 }
}

fn on(date: KstDate, hour: u32, minute: u32) -> i64 {
    kst(date, hour, minute, 0).unix()
}

fn record_simple_day(shared: &Path, date: KstDate) {
    let events = [
        opened(on(date, 9, 10), MoveDirection::Up, news("a1"), 5.0),
        last_tick(on(date, 9, 20)),
    ];
    append_events(shared, date, &events).unwrap();
}

fn stored(shared: &Path, code: &str) -> Vec<HistoryDay> {
    read_history(&history_path(shared, code), KstDate::new(2027, 1, 1).unwrap(), 100).unwrap()
}

fn after_close(date: KstDate) -> KstTime {
    kst(date, 20, 1, 0)
}

fn files_under(root: &Path) -> Vec<(PathBuf, SystemTime, Vec<u8>)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(files_under(&path));
        } else {
            let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
            found.push((path.clone(), modified, std::fs::read(&path).unwrap()));
        }
    }
    found.sort();
    found
}

fn move_reasons_loop(date: KstDate) -> JobLoop {
    JobLoop {
        job: JobName::MoveReasons.job(),
        observation_date: date,
        period: Duration::from_secs(60),
        slice: Slice::WHOLE,
        peers: Vec::new(),
        options: Value::Null,
    }
}

#[test]
fn repeated_reasons_merge_into_one_with_the_first_time_and_the_summed_duration() {
    let mut events = Vec::new();
    for round in 0..5 {
        let start = at(9, round * 10);
        events.push(opened(start, MoveDirection::Up, news("a1"), 2.0));
        events.push(closed(start + 180, MoveDirection::Up, ReasonKind::News));
    }
    for round in 0..10 {
        let start = at(10, round * 5);
        events.push(opened(start, MoveDirection::Up, theme("원전"), 4.0));
        events.push(closed(start + 60, MoveDirection::Up, ReasonKind::RecommendedTheme));
    }
    events.push(last_tick(at(11, 0)));

    let summary = summarize_day(day(), &events);

    let reasons: Vec<(ReasonKind, i64, u32)> =
        summary[SAMSUNG].moves[0].reasons.iter().map(|reason| (reason.detail.kind(), reason.first_at, reason.held_secs)).collect();
    assert_eq!(reasons, [(ReasonKind::News, at(9, 0), 900), (ReasonKind::RecommendedTheme, at(10, 0), 600)]);
}

#[test]
fn the_representative_reason_is_news_then_the_longest_theme_and_both_directions_stay() {
    let news_and_longer_theme = [
        opened(at(9, 0), MoveDirection::Up, theme("원전"), 4.0),
        opened(at(9, 30), MoveDirection::Up, news("a1"), 4.5),
        closed(at(9, 31), MoveDirection::Up, ReasonKind::News),
        last_tick(at(11, 0)),
    ];
    let first = |events: &[MoveReasonEvent]| ReasonDetail::clone(&summarize_day(day(), events)[SAMSUNG].moves[0].reasons[0].detail);
    assert_eq!(first(&news_and_longer_theme), news("a1"));

    let themes_only = [
        opened(at(9, 0), MoveDirection::Up, theme("원전"), 4.0),
        opened(at(9, 1), MoveDirection::Up, theme("조선"), 4.0),
        closed(at(9, 30), MoveDirection::Up, ReasonKind::RecommendedTheme),
        opened(at(9, 31), MoveDirection::Up, theme("전력"), 4.0),
        last_tick(at(9, 40)),
    ];
    assert_eq!(first(&themes_only), theme("조선"));

    let rose_then_fell = [
        opened(at(9, 0), MoveDirection::Up, news("a1"), 3.0),
        MoveReasonEvent::MoveObserved { at: at(9, 5), code: SAMSUNG.into(), name: "삼성전자".into(), direction: MoveDirection::Up, change_pct: 6.5, traded_million_won: 3_000 },
        closed(at(10, 0), MoveDirection::Up, ReasonKind::News),
        opened(at(13, 0), MoveDirection::Down, news("a2"), -2.5),
        MoveReasonEvent::MoveObserved { at: at(13, 5), code: SAMSUNG.into(), name: "삼성전자".into(), direction: MoveDirection::Down, change_pct: -4.0, traded_million_won: 3_500 },
        last_tick(at(15, 30)),
    ];
    let summary = summarize_day(day(), &rose_then_fell);
    let moves: Vec<(MoveDirection, f64, usize)> =
        summary[SAMSUNG].moves.iter().map(|moved| (moved.direction, moved.peak_change_pct, moved.reasons.len())).collect();
    assert_eq!(moves, [(MoveDirection::Up, 6.5, 1), (MoveDirection::Down, -4.0, 1)]);
    assert_eq!(summary[SAMSUNG].moves[1].reasons[0].held_secs, 150 * 60);
}

#[test]
fn summarizing_twice_or_after_a_lost_marker_leaves_one_line_per_day() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let first = KstDate::new(2026, 11, 24).unwrap();
    record_simple_day(shared, first);
    record_simple_day(shared, day());

    summarize_pending(shared, after_close(day())).unwrap();
    let once = std::fs::read_to_string(history_path(shared, SAMSUNG)).unwrap();
    assert_eq!(once.lines().count(), 2);
    assert_eq!(stored(shared, SAMSUNG).iter().map(|entry| entry.date).collect::<Vec<_>>(), [day(), first]);

    summarize_pending(shared, after_close(day())).unwrap();
    assert_eq!(std::fs::read_to_string(history_path(shared, SAMSUNG)).unwrap(), once);

    std::fs::remove_file(history_dir(shared).join("summarized-days.json")).unwrap();
    summarize_pending(shared, after_close(day())).unwrap();
    assert_eq!(std::fs::read_to_string(history_path(shared, SAMSUNG)).unwrap(), once);
}

#[test]
fn a_day_still_being_recorded_is_left_alone_and_an_unreadable_day_does_not_block_others() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let broken = KstDate::new(2026, 11, 23).unwrap();
    record_simple_day(shared, day());
    summarize_pending(shared, kst(day(), 20, 0, 59)).unwrap();
    assert!(!history_dir(shared).exists());

    record_simple_day(shared, KstDate::new(2026, 11, 24).unwrap());
    std::fs::write(events_path(shared, broken), "{깨진 줄}\n").unwrap();
    let error = summarize_pending(shared, after_close(day())).unwrap_err();
    assert!(error.to_string().contains("20261123.jsonl"), "{error}");
    assert_eq!(stored(shared, SAMSUNG).len(), 2);

    std::fs::remove_file(events_path(shared, broken)).unwrap();
    record_simple_day(shared, broken);
    summarize_pending(shared, after_close(day())).unwrap();
    assert_eq!(stored(shared, SAMSUNG).len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_skipped_day_is_filled_before_the_open_and_nothing_is_written_when_none_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let yesterday = KstDate::new(2026, 11, 24).unwrap();
    record_simple_day(shared, yesterday);

    let run_before_the_open = async || {
        let clock = Clock::fake(kst(day(), 8, 50, 0));
        let rest = make_rest(Arc::new(ScriptedNewsTransport::default()), &clock);
        let stats = LoopStats::default();
        let job_loop = move_reasons_loop(day());
        let key = KeyName::parse("rest-01").unwrap();
        tokio::select! {
            _ = job_loop.run(Market::Kiwoom(&rest), &key, shared, &clock, &stats) => panic!("장이 열리기 전에 끝났습니다"),
            _ = sleep(Duration::from_secs(60)) => {}
        }
        assert_eq!((stats.runs(), stats.last_error()), (0, None));
    };
    run_before_the_open().await;
    assert_eq!(stored(shared, SAMSUNG)[0].date, yesterday);

    let complete = files_under(shared);
    run_before_the_open().await;
    assert_eq!(files_under(shared), complete);
}

#[tokio::test(start_paused = true)]
async fn the_day_is_summarized_after_the_last_recording_at_2000() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let ships = codes(100_000);
    listed(shared, &ships);
    write_kiwoom_themes(shared, day(), vec![ThemeEntry { code: "319".into(), name: "조선".into(), members: ships.clone() }]);
    write_quotes(shared, day(), at(19, 58), ships.iter().map(|code| traded(code, 4.0, at(19, 58))).collect());

    let clock = Clock::fake(kst(day(), 19, 59, 0));
    let rest = make_rest(Arc::new(ScriptedNewsTransport::default()), &clock);
    let stats = LoopStats::default();
    move_reasons_loop(day())
        .run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), shared, &clock, &stats)
        .await;

    assert_eq!((stats.runs(), stats.last_error()), (2, None));
    let kept = stored(shared, &ships[0]);
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].moves[0].reasons[0].held_secs, 60);
}

fn summarize_cli(shared: &Path, date: Option<&str>) -> (Option<i32>, String) {
    let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_collector"));
    command.arg("move-reasons-summarize").arg("--shared").arg(shared);
    if let Some(date) = date {
        command.args(["--date", date]);
    }
    let output = command.output().unwrap();
    (output.status.code(), String::from_utf8(output.stdout).unwrap())
}

#[test]
fn the_summarize_command_rewrites_every_finished_day_and_leaves_the_raw_files_alone() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let dates = [23, 24, 25].map(|date| KstDate::new(2026, 11, date).unwrap());
    for date in dates {
        record_simple_day(shared, date);
    }
    let raws = files_under(&shared.join("move-reasons"));

    let (code, printed) = summarize_cli(shared, None);
    assert_eq!(code, Some(0));
    assert_eq!(printed, "2026-11-23 종목 1개, 이유 1개\n2026-11-24 종목 1개, 이유 1개\n2026-11-25 종목 1개, 이유 1개\n");
    assert_eq!(files_under(&shared.join("move-reasons")), raws);
    assert_eq!(stored(shared, SAMSUNG).len(), 3);

    let only_skipped = [
        MoveReasonEvent::ReasonOpened { at: on(dates[1], 9, 0), code: "000660".into(), name: "SK하이닉스".into(), direction: MoveDirection::Up, kind: ReasonKind::News, detail: news("b1"), change_pct: 4.0, traded_million_won: 2_000 },
        last_tick(on(dates[1], 9, 1)),
    ];
    std::fs::remove_file(events_path(shared, dates[1])).unwrap();
    append_events(shared, dates[1], &only_skipped).unwrap();

    assert_eq!(summarize_cli(shared, Some("2026-11-24")), (Some(0), "2026-11-24 종목 1개, 이유 1개\n".to_owned()));
    assert_eq!(stored(shared, SAMSUNG).iter().map(|entry| entry.date).collect::<Vec<_>>(), [dates[2], dates[0]]);
    assert_eq!(stored(shared, "000660")[0].date, dates[1]);

    std::fs::write(events_path(shared, dates[1]), "").unwrap();
    assert_eq!(summarize_cli(shared, Some("20261124")).0, Some(0));
    assert!(!history_path(shared, "000660").exists());

    assert_eq!(summarize_cli(shared, Some("2999-01-02")).0, Some(2));
}

fn ship_theme(shared: &Path, ships: &[String]) {
    write_kiwoom_themes(shared, day(), vec![ThemeEntry { code: "319".into(), name: "조선".into(), members: ships.to_vec() }]);
}

async fn held_after(last_trades: &[(u32, u32, i64)]) -> u32 {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let ships = codes(100_000);
    listed(shared, &ships);
    ship_theme(shared, &ships);
    let transport = Arc::new(ScriptedNewsTransport::default());
    let job = JobName::MoveReasons.job();
    for &(hour, minute, last_trade) in last_trades {
        tick(job.as_ref(), &transport, shared, hour, minute, ships.iter().map(|code| traded(code, 4.0, last_trade)).collect()).await;
    }
    summarize_day(day(), &events(shared))[&ships[0]].moves[0].reasons[0].held_secs
}

#[tokio::test(start_paused = true)]
async fn a_stock_that_falls_silent_after_the_close_stops_at_its_last_trade() {
    let one_after_hours_trade = [(15, 0, at(15, 0)), (15, 31, at(15, 30) + 5), (15, 42, at(15, 41)), (15, 43, at(15, 41)), (19, 0, at(15, 41)), (20, 0, at(15, 41))];
    assert_eq!(held_after(&one_after_hours_trade).await, 30 * 60);

    let late_closing_auction = [(15, 0, at(15, 0)), (15, 31, at(15, 19)), (15, 33, at(15, 32) + 10), (20, 0, at(15, 32) + 10)];
    assert_eq!(held_after(&late_closing_auction).await, 30 * 60);

    let trades_again = [(15, 0, at(15, 0)), (15, 42, at(15, 41)), (17, 0, at(15, 41)), (18, 0, at(18, 0)), (18, 10, at(18, 9))];
    assert_eq!(held_after(&trades_again).await, (41 + 10) * 60);
}

#[tokio::test(start_paused = true)]
async fn a_silent_stock_opens_no_reason_in_the_evening() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let ships = codes(100_000);
    listed(shared, &ships);
    ship_theme(shared, &ships);
    let transport = Arc::new(ScriptedNewsTransport::default());
    let job = JobName::MoveReasons.job();
    let quotes = |change_pct: f64, last_trade: i64| -> Vec<SnapshotRow> { ships.iter().map(|code| traded(code, change_pct, last_trade)).collect() };
    tick(job.as_ref(), &transport, shared, 15, 42, quotes(0.0, at(15, 41))).await;
    tick(job.as_ref(), &transport, shared, 19, 0, quotes(5.0, at(15, 41))).await;
    assert_eq!(opened_codes(&events(shared), 0), Vec::<String>::new());
    tick(job.as_ref(), &transport, shared, 19, 1, quotes(5.0, at(19, 1))).await;
    assert_eq!(opened_codes(&events(shared), 0), ships);
}

#[test]
fn a_broken_history_file_does_not_keep_the_day_from_other_stocks() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let opened = |code: &str| MoveReasonEvent::ReasonOpened { at: at(9, 0), code: code.into(), name: code.into(), direction: MoveDirection::Up, kind: ReasonKind::News, detail: news("a1"), change_pct: 4.0, traded_million_won: 2_000 };
    append_events(shared, day(), &[opened("000270"), opened(SAMSUNG), last_tick(at(9, 1))]).unwrap();
    std::fs::create_dir_all(history_dir(shared)).unwrap();
    std::fs::write(history_path(shared, "000270"), "{깨진 줄}\n").unwrap();

    let error = summarize_pending(shared, after_close(day())).unwrap_err();
    assert!(error.to_string().contains("000270.jsonl"), "{error}");
    assert_eq!(stored(shared, SAMSUNG).len(), 1);

    std::fs::remove_file(history_path(shared, "000270")).unwrap();
    summarize_pending(shared, after_close(day())).unwrap();
    assert_eq!((stored(shared, "000270").len(), stored(shared, SAMSUNG).len()), (1, 1));
}
