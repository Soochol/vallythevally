use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tikk_server::compose::{FEED_RESTART_DELAY, Module, ModuleFuture, ModuleName, OnEnd, Stop, supervise};
use tokio::runtime::Handle;
use tokio::time::Instant;

type Log = Arc<Mutex<Vec<String>>>;

fn module(name: ModuleName, on_end: OnEnd, start: impl FnMut(Stop) -> ModuleFuture + Send + 'static) -> Module {
    Module { name, runtime: Handle::current(), on_end, start: Box::new(start) }
}

fn serves_until_stopped(log: &Log, label: &'static str) -> impl FnMut(Stop) -> ModuleFuture + Send + 'static {
    let log = log.clone();
    move |stop| {
        let log = log.clone();
        Box::pin(async move {
            stop.requested().await;
            log.lock().unwrap().push(format!("{label} 멈춤"));
            Ok(())
        })
    }
}

fn recorded(log: &Log) -> Vec<String> {
    log.lock().unwrap().clone()
}

#[tokio::test(start_paused = true)]
async fn a_panicking_feed_comes_back_after_one_second_while_the_account_module_keeps_serving() {
    let log: Log = Log::default();
    let starts = Arc::new(AtomicU32::new(0));
    let feed_starts = starts.clone();
    let started_at = Instant::now();
    let restarted_at = Arc::new(Mutex::new(None));
    let seen_at = restarted_at.clone();
    let feed = module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), move |stop| {
        let attempt = feed_starts.fetch_add(1, Ordering::SeqCst);
        let seen_at = seen_at.clone();
        Box::pin(async move {
            if attempt == 0 {
                panic!("주입한 패닉");
            }
            *seen_at.lock().unwrap() = Some(Instant::now());
            stop.requested().await;
            Ok(())
        })
    });
    let account_starts = Arc::new(AtomicU32::new(0));
    let counted = account_starts.clone();
    let mut account_serves = serves_until_stopped(&log, "account");
    let account = module(ModuleName::Account, OnEnd::EndProcess, move |stop| {
        counted.fetch_add(1, Ordering::SeqCst);
        account_serves(stop)
    });
    let (stop, shutdown) = tokio::sync::oneshot::channel::<()>();
    let supervised = tokio::spawn(supervise(vec![account, feed], async move { let _ = shutdown.await; }, Duration::from_secs(10)));
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(starts.load(Ordering::SeqCst), 2);
    assert_eq!(restarted_at.lock().unwrap().unwrap() - started_at, FEED_RESTART_DELAY);
    assert_eq!(account_starts.load(Ordering::SeqCst), 1);
    assert!(recorded(&log).is_empty());
    stop.send(()).unwrap();
    supervised.await.unwrap().unwrap();
    assert_eq!(recorded(&log), ["account 멈춤"]);
}

#[tokio::test(start_paused = true)]
async fn a_feed_that_returns_an_error_or_quits_quietly_is_restarted_too() {
    let starts = Arc::new(AtomicU32::new(0));
    let counted = starts.clone();
    let feed = module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), move |stop| {
        let attempt = counted.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            match attempt {
                0 => Err("묶지 못했다".to_owned()),
                1 => Ok(()),
                _ => {
                    stop.requested().await;
                    Ok(())
                }
            }
        })
    });
    let log = Log::default();
    let account = module(ModuleName::Account, OnEnd::EndProcess, serves_until_stopped(&log, "account"));
    let (stop, shutdown) = tokio::sync::oneshot::channel::<()>();
    let supervised = tokio::spawn(supervise(vec![account, feed], async move { let _ = shutdown.await; }, Duration::from_secs(10)));
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(starts.load(Ordering::SeqCst), 3);
    stop.send(()).unwrap();
    supervised.await.unwrap().unwrap();
}

#[tokio::test(start_paused = true)]
async fn the_account_module_ending_ends_the_process_and_stops_the_others_first() {
    let log = Log::default();
    let account = module(ModuleName::Account, OnEnd::EndProcess, |_| Box::pin(async { Err("저장소를 열지 못했다".to_owned()) }));
    let feed = module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), serves_until_stopped(&log, "feed"));
    let result = supervise(vec![account, feed], std::future::pending(), Duration::from_secs(10)).await;
    let message = result.unwrap_err();
    assert!(message.contains("account") && message.contains("저장소를 열지 못했다"), "{message}");
    assert_eq!(recorded(&log), ["feed 멈춤"]);
}

#[tokio::test(start_paused = true)]
async fn a_panicking_account_module_ends_the_process_with_the_panic_text() {
    let account = module(ModuleName::Account, OnEnd::EndProcess, |_| Box::pin(async { panic!("장부가 깨졌다") }));
    let message = supervise(vec![account], std::future::pending(), Duration::from_secs(10)).await.unwrap_err();
    assert!(message.contains("패닉") && message.contains("장부가 깨졌다"), "{message}");
}

#[tokio::test(start_paused = true)]
async fn an_account_module_that_returns_without_being_asked_still_counts_as_a_failure() {
    let account = module(ModuleName::Account, OnEnd::EndProcess, |_| Box::pin(async { Ok(()) }));
    assert!(supervise(vec![account], std::future::pending(), Duration::from_secs(10)).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn modules_stop_edge_first_then_feed_then_account() {
    let log = Log::default();
    let modules = vec![
        module(ModuleName::Account, OnEnd::EndProcess, serves_until_stopped(&log, "account")),
        module(ModuleName::Edge, OnEnd::EndProcess, serves_until_stopped(&log, "edge")),
        module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), serves_until_stopped(&log, "feed")),
    ];
    supervise(modules, async { tokio::time::sleep(Duration::from_secs(1)).await }, Duration::from_secs(10)).await.unwrap();
    assert_eq!(recorded(&log), ["edge 멈춤", "feed 멈춤", "account 멈춤"]);
}

#[tokio::test(start_paused = true)]
async fn the_next_module_waits_for_the_one_before_it_to_finish_stopping() {
    let log = Log::default();
    let slow_log = log.clone();
    let feed = module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), move |stop| {
        let log = slow_log.clone();
        Box::pin(async move {
            stop.requested().await;
            tokio::time::sleep(Duration::from_secs(3)).await;
            log.lock().unwrap().push("feed 정리 끝".to_owned());
            Ok(())
        })
    });
    let account = module(ModuleName::Account, OnEnd::EndProcess, serves_until_stopped(&log, "account"));
    supervise(vec![account, feed], async {}, Duration::from_secs(10)).await.unwrap();
    assert_eq!(recorded(&log), ["feed 정리 끝", "account 멈춤"]);
}

#[tokio::test(start_paused = true)]
async fn a_module_that_ignores_the_stop_request_is_cut_off_after_the_grace_period() {
    let log = Log::default();
    let stuck = module(ModuleName::Feed, OnEnd::RestartAfter(FEED_RESTART_DELAY), |_| Box::pin(std::future::pending()));
    let account = module(ModuleName::Account, OnEnd::EndProcess, serves_until_stopped(&log, "account"));
    let started_at = Instant::now();
    supervise(vec![account, stuck], async {}, Duration::from_secs(4)).await.unwrap();
    assert_eq!(Instant::now() - started_at, Duration::from_secs(4));
    assert_eq!(recorded(&log), ["account 멈춤"]);
}

#[tokio::test(start_paused = true)]
async fn a_feed_waiting_to_restart_gives_up_when_the_process_is_asked_to_stop() {
    let starts = Arc::new(AtomicU32::new(0));
    let counted = starts.clone();
    let feed = module(ModuleName::Feed, OnEnd::RestartAfter(Duration::from_secs(60)), move |_| {
        counted.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { Err("끊겼다".to_owned()) })
    });
    let log = Log::default();
    let account = module(ModuleName::Account, OnEnd::EndProcess, serves_until_stopped(&log, "account"));
    let started_at = Instant::now();
    supervise(vec![account, feed], async { tokio::time::sleep(Duration::from_secs(5)).await }, Duration::from_secs(10)).await.unwrap();
    assert_eq!(Instant::now() - started_at, Duration::from_secs(5));
    assert_eq!(starts.load(Ordering::SeqCst), 1);
}
