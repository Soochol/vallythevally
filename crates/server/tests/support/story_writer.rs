use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

const WRITER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.claude/skills/retrading-story/scripts/remote_writer.py");
const FACTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.claude/skills/retrading-story/scripts/remote_facts.py");

#[allow(dead_code)]
pub fn put_facts(shared_dir: &Path, batches: &Value) {
    run(&[FACTS, &json!({ "do": "put", "shared": shared_dir }).to_string()], batches);
}

pub fn publish_stories(shared_dir: &Path, stories: &[Value]) {
    run(&[WRITER, shared_dir.to_str().unwrap()], &Value::from(stories.to_vec()));
}

fn run(arguments: &[&str], input: &Value) {
    let mut writer = Command::new("python3").args(["-I", "-B"]).args(arguments).stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
    assert!(writer.wait().unwrap().success());
}
