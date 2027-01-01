use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use test_features::idle::{until_idle, until_idle_while};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const STALL: Duration = Duration::from_millis(200);
const STEPS: usize = 10;
const SHORT_FIXED_WAIT: Duration = Duration::from_millis(50);

fn start_stalled_chain() -> Arc<AtomicUsize> {
    let steps = Arc::new(AtomicUsize::new(0));
    let done = steps.clone();
    tokio::spawn(async move {
        while done.load(Ordering::SeqCst) < STEPS {
            tokio::time::sleep(Duration::from_millis(1)).await;
            tokio::task::spawn_blocking(|| std::thread::sleep(STALL / 10)).await.unwrap();
            done.fetch_add(1, Ordering::SeqCst);
        }
    });
    steps
}

#[tokio::test]
async fn a_fixed_wait_looks_before_slow_work_ends_and_until_idle_looks_after() {
    let after_fixed_wait = start_stalled_chain();
    tokio::time::sleep(SHORT_FIXED_WAIT).await;
    assert!(after_fixed_wait.load(Ordering::SeqCst) < STEPS);

    let after_idle = start_stalled_chain();
    until_idle().await;
    assert_eq!(after_idle.load(Ordering::SeqCst), STEPS);
}

#[tokio::test]
async fn requests_over_loopback_on_the_same_runtime_end_before_it_is_idle() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut byte = [0];
            stream.read_exact(&mut byte).await.unwrap();
            std::thread::sleep(STALL / 10);
            stream.write_all(&byte).await.unwrap();
        }
    });
    let answered = Arc::new(AtomicUsize::new(0));
    let count = answered.clone();
    tokio::spawn(async move {
        for _ in 0..10 {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            stream.write_all(b"x").await.unwrap();
            stream.read_exact(&mut [0]).await.unwrap();
            count.fetch_add(1, Ordering::SeqCst);
        }
    });
    until_idle().await;
    assert_eq!(answered.load(Ordering::SeqCst), 10);
}

#[tokio::test]
async fn work_on_a_thread_outside_the_runtime_is_waited_for_when_it_is_named() {
    let busy = Arc::new(AtomicBool::new(true));
    let (answer, answered) = tokio::sync::oneshot::channel();
    let working = busy.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STALL);
        answer.send(()).unwrap();
        working.store(false, Ordering::SeqCst);
    });
    let seen = tokio::spawn(answered);
    until_idle_while(|| busy.load(Ordering::SeqCst)).await;
    assert!(seen.is_finished());
}

#[tokio::test]
async fn real_time_flows_again_afterwards() {
    until_idle().await;
    let started = Instant::now();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(started.elapsed() >= Duration::from_millis(19));
}
