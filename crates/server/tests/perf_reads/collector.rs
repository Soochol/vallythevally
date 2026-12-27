use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::Value;
use server::collector::HEARTBEAT_EVERY;

use crate::scene::Launch;
use crate::table::Read;

const ROUTE_PREFIX: &str = "/api/collector/";
const SOCKET_FILE: &str = "supervise.sock";

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    if !read.route.starts_with(ROUTE_PREFIX) {
        return;
    }
    let folder = tempfile::Builder::new().prefix("perf-collector-").tempdir().unwrap().keep();
    let socket = folder.join(SOCKET_FILE);
    let listener = UnixListener::bind(&socket).unwrap();
    let watched = Arc::new(AtomicBool::new(false));
    launch.ready.push(watched.clone());
    launch.overrides.push(("VALLY_COLLECTOR_SOCKET", socket.into_os_string()));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let watched = watched.clone();
            std::thread::spawn(move || serve(stream, &watched));
        }
    });
}

fn line_of(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../collector/tests/fixtures/status").join(name);
    let value: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    format!("{value}\n")
}

fn serve(stream: UnixStream, watched: &AtomicBool) {
    let mut writer = stream.try_clone().unwrap();
    for line in BufReader::new(stream).lines().map_while(Result::ok) {
        let kind = serde_json::from_str::<Value>(&line).ok().and_then(|request| request["type"].as_str().map(str::to_owned)).unwrap_or_default();
        let reply = match kind.as_str() {
            "watch" | "status" => "reply-status-filled.json",
            "coverage" => "reply-coverage.json",
            "disk" => "reply-disk.json",
            _ => "reply-error-unknown-request.json",
        };
        if writer.write_all(line_of(reply).as_bytes()).is_err() {
            return;
        }
        if kind == "watch" {
            watched.store(true, Ordering::SeqCst);
            let mut beat = writer.try_clone().unwrap();
            std::thread::spawn(move || {
                while beat.write_all(line_of("reply-heartbeat.json").as_bytes()).is_ok() {
                    std::thread::sleep(HEARTBEAT_EVERY);
                }
            });
        }
    }
}
