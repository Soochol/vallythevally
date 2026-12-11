use std::num::NonZeroUsize;
use std::sync::mpsc;

use tikk_server::compose::{FEED_THREAD_NAME, Runtimes, SERVE_THREAD_NAME, ServerSettings};

fn settings(feed_threads: usize, blocking_threads: usize) -> ServerSettings {
    let mut settings = ServerSettings::from_values(&Default::default()).unwrap();
    settings.feed_threads = NonZeroUsize::new(feed_threads).unwrap();
    settings.blocking_threads = NonZeroUsize::new(blocking_threads).unwrap();
    settings
}

fn thread_names_after_spawning(runtime: &tokio::runtime::Runtime, tasks: usize) -> std::collections::BTreeSet<String> {
    let (sender, receiver) = mpsc::channel();
    runtime.block_on(async {
        let mut handles = Vec::new();
        for _ in 0..tasks {
            let sender = sender.clone();
            handles.push(tokio::spawn(async move {
                std::thread::sleep(std::time::Duration::from_millis(20));
                sender.send(std::thread::current().name().unwrap_or("").to_owned()).unwrap();
            }));
        }
        for handle in handles {
            handle.await.unwrap();
        }
    });
    drop(sender);
    receiver.into_iter().collect()
}

#[test]
fn the_feed_runtime_has_its_own_named_threads_and_only_as_many_as_asked() {
    let runtimes = Runtimes::build(&settings(2, 8)).unwrap();
    assert_eq!(runtimes.feed.metrics().num_workers(), 2);
    let names = thread_names_after_spawning(&runtimes.feed, 8);
    assert!(names.iter().all(|name| name == FEED_THREAD_NAME), "{names:?}");
    assert!(names.len() <= 2, "{names:?}");
}

#[test]
fn the_serve_runtime_threads_are_named_apart_from_the_feed() {
    let runtimes = Runtimes::build(&settings(2, 8)).unwrap();
    let names = thread_names_after_spawning(&runtimes.serve, 16);
    assert!(names.iter().all(|name| name == SERVE_THREAD_NAME), "{names:?}");
    assert_ne!(SERVE_THREAD_NAME, FEED_THREAD_NAME);
}

#[test]
fn a_long_task_on_the_serve_runtime_cannot_hold_up_the_feed_runtime() {
    let runtimes = Runtimes::build(&settings(2, 8)).unwrap();
    let workers = runtimes.serve.metrics().num_workers();
    let (release, hold) = mpsc::channel::<()>();
    let hold = std::sync::Arc::new(std::sync::Mutex::new(hold));
    for _ in 0..workers {
        let hold = hold.clone();
        runtimes.serve.spawn(async move {
            let _ = hold.lock().unwrap().recv();
        });
    }
    let answered = runtimes.feed.block_on(async { tokio::time::timeout(std::time::Duration::from_secs(2), async { tokio::task::yield_now().await; 7 }).await });
    drop(release);
    assert_eq!(answered.unwrap(), 7);
}
