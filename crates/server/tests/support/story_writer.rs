use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::Value;

const WRITER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.claude/skills/retrading-story/scripts/remote_writer.py");

pub fn publish_stories(shared_dir: &Path, stories: &[Value]) {
    let mut writer = Command::new("python3").args(["-I", "-B", WRITER]).arg(shared_dir).stdin(Stdio::piped()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(Value::from(stories.to_vec()).to_string().as_bytes()).unwrap();
    assert!(writer.wait().unwrap().success());
}
