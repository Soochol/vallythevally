use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn report() {
    tracing::warn!("다른 스레드가 먼저 지난 로그 지점");
}

#[test]
fn a_log_point_first_reached_by_a_thread_without_a_subscriber_is_still_captured() {
    let captured = Captured::default();
    let writer = captured.clone();
    let _guard = test_features::logs::set_default(tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).finish());

    std::thread::spawn(report).join().unwrap();
    report();

    let text = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    assert!(text.contains("다른 스레드가 먼저 지난 로그 지점"), "로그가 비었다: {text:?}");
}

#[test]
fn log_capture_is_installed_only_through_the_shared_helper() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let mut pending = vec![crates.to_path_buf()];
    let mut offenders = Vec::new();
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|extension| extension == "rs") && !path.starts_with(env!("CARGO_MANIFEST_DIR")) {
                let source = std::fs::read_to_string(&path).unwrap();
                let carries_the_dispatcher_to_a_blocking_thread = path.ends_with("server/src/app.rs");
                let direct = ["subscriber::set_default", "subscriber::with_default", "dispatcher::set_default", ".set_default()"].iter().any(|call| source.contains(call))
                    || (source.contains("dispatcher::with_default") && !carries_the_dispatcher_to_a_blocking_thread);
                if direct {
                    offenders.push(path);
                }
            }
        }
    }
    assert!(offenders.is_empty(), "test_features::logs를 거치지 않고 로그를 캡처한다: {offenders:?}");
}
