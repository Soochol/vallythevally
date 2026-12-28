use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use collector::shared::move_reasons::{MoveReasonEvent, events_path, read_events};
use collector::shared::{JobName, SharedJob};
use domain::KstDate;
use market_time::{Clock, kst};
use serde_json::Value;
use shared_data::{SnapshotRow, ThemeEntry};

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

    tick(restarted.as_ref(), &transport, shared, 18, 0, quotes(at(18, 0), 5.0, [at(18, 0); 5])).await;
    tick(restarted.as_ref(), &transport, shared, 18, 1, quotes(at(18, 0), 5.0, [at(18, 0); 5])).await;
    assert_eq!(resumes(&events(shared)), ships.iter().map(|code| (at(18, 0), code.clone())).collect::<Vec<_>>());
    assert_eq!(opened_codes(&events(shared), at(15, 31)), reactors);
}
