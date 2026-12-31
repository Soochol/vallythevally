use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

const WRITER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.claude/skills/retrading-brief/scripts/remote_brief_writer.py");

pub fn publish_brief(shared_dir: &Path, brief: &Value) {
    let mut writer = Command::new("python3").args(["-I", "-B", WRITER]).arg(shared_dir).stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(brief.to_string().as_bytes()).unwrap();
    assert!(writer.wait().unwrap().success());
}

pub fn evening_brief(date: &str, headline: &str) -> Value {
    let said = json!({"text": "가상 문장입니다.", "sources": ["N1"]});
    json!({
        "date": date, "headline": headline, "lines": [said, said, said],
        "board": {
            "slot": "20", "streak": said, "evening": said, "flows": said, "next": said,
            "streaks": [{"theme": "가상 테마", "days": 3, "percent": 5.5, "daily": [1.0, null, 2.5]}], "turned": [{"theme": "가상 테마", "before": -1.0, "now": 2.0, "daily": [-1.0, 2.0]}],
            "eveningStocks": [{"code": "005930", "name": "가상전자", "close": 1.0, "evening": 2.5}],
            "totals": [{"market": "kospi", "individualEok": 100.0, "foreignEok": -60.0, "institutionEok": -40.0}],
            "foreignBuying": [{"name": "가상전자", "days": 5, "netEok": 120.5}], "institutionBuying": [],
            "filings": [{"text": "가상 공시", "theme": "가상 테마", "source": "N1"}], "news": [{"text": "가상 소식", "theme": null, "source": "N1"}],
            "schedule": [{"day": date, "time": "08:00", "name": "가상 지표", "region": "한국", "major": true}],
        },
        "sources": [{"id": "N1", "label": "가상 기사", "date": date, "time": "17:00", "press": "가상일보", "article": {"date": date, "seq": "1", "pressCode": "01", "categoryCode": "02"}}],
    })
}
