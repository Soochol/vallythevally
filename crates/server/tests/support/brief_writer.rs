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
    let stock = json!({"code": "005930", "name": "가상전자", "percent": 1.5, "evening": 2.5});
    json!({
        "date": date, "headline": headline, "summary": said,
        "board": {
            "slot": "20", "lead": [stock], "issues": [{"title": "가상 공시", "text": "가상 문장입니다.", "themes": [], "stocks": [stock], "sources": ["N1"]}],
            "rest": [{"name": "주의할 일", "notes": [{"title": "가상 소식", "text": "가상 내용", "stocks": [stock], "sources": ["N1"]}]}],
            "streaks": [{"theme": "가상 테마", "days": 3, "percent": 5.5}], "turned": [{"theme": "가상 테마", "before": -1.0, "now": 2.0}],
            "foreignBuying": [{"name": "가상전자", "days": 5, "netEok": 120.5}], "institutionBuying": [],
            "eveningStocks": [{"code": "005930", "name": "가상전자", "close": 1.0, "evening": 2.5}],
            "schedule": [{"day": date, "time": "08:00", "name": "가상 지표", "region": "한국", "major": true}],
        },
        "sources": [{"id": "N1", "label": "가상 기사", "date": date, "time": "17:00", "press": "가상일보", "article": {"date": date, "seq": "1", "pressCode": "01", "categoryCode": "02"}}],
    })
}
