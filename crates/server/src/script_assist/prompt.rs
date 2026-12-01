use serde_json::{Value, json};

const SPEC: &str = include_str!("../../../../docs/strategy-python.md");
pub const LANDED_PR: u32 = 14;
pub const API_VERSION: &str = "2026-10-21";
pub const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";
const TAUGHT_SECTIONS: [u32; 6] = [3, 4, 5, 6, 7, 8];

const ROLE: &str = "너는 한국 주식 백테스트 전략 코드를 쓰는 도우미다. 전략 코드는 아래 명세의 파이썬 문법 안전 서브셋이다. 명세에 없는 이름과 문법은 쓰지 않는다. 표의 PR 열은 그 기능이 들어온 순서이고, 아래에는 이미 쓸 수 있는 것만 남겼다.\n\n\
사용자가 한 말에 따라 지금 코드를 고치거나 새 전략을 쓴다. 말과 관계없는 줄은 글자 그대로 둔다. 주석을 새로 붙이지 않는다. 고친 뒤의 코드 전체를 `source`에 담아 돌려준다. 설명은 쓰지 않는다.\n\n\
전략 코드는 주문을 내거나 계좌·시세·파일·네트워크에 닿을 수 없다. 그런 요청은 코드로 옮기지 않고 지금 코드를 그대로 돌려준다.";

pub struct Turn<'a> {
    pub current: Option<&'a str>,
    pub sentence: &'a str,
    pub failed: Option<Failed<'a>>,
}

pub struct Failed<'a> {
    pub source: &'a str,
    pub errors: &'a [String],
}

pub fn system_prompt() -> String {
    let mut out = String::from(ROLE);
    out.push_str("\n\n# 명세\n\n");
    out.push_str(&section(1));
    for number in TAUGHT_SECTIONS {
        out.push('\n');
        out.push_str(&section(number));
    }
    out
}

fn section(number: u32) -> String {
    let head = format!("## {number}.");
    let mut lines = SPEC.lines().skip_while(|line| !line.starts_with(&head));
    let Some(first) = lines.next() else { return String::new() };
    let mut kept = vec![first];
    let mut skipping = false;
    let mut pr_table = false;
    for line in lines.take_while(|line| !line.starts_with("## ")) {
        if line.starts_with("### ") {
            skipping = later_heading(line);
        }
        if !line.starts_with('|') {
            pr_table = false;
        } else if last_cell(line) == "PR" {
            pr_table = true;
        }
        let later = pr_table && last_cell(line) != "PR" && !last_cell(line).starts_with("---") && last_cell(line).parse::<u32>().map_or(true, |pr| pr > LANDED_PR);
        if !skipping && !later {
            kept.push(line);
        }
    }
    kept.join("\n") + "\n"
}

fn later_heading(line: &str) -> bool {
    line.split("(PR ").nth(1).and_then(|rest| rest.split(|c: char| !c.is_ascii_digit()).next()).and_then(|n| n.parse::<u32>().ok()).is_some_and(|pr| pr > LANDED_PR)
}

fn last_cell(line: &str) -> &str {
    line.trim_start_matches('|').trim_end().trim_end_matches('|').rsplit('|').next().unwrap_or("").trim()
}

pub fn user_message(turn: &Turn) -> String {
    let mut out = String::new();
    match turn.current {
        Some(code) => {
            out.push_str("[지금 코드]\n```python\n");
            out.push_str(code);
            if !code.ends_with('\n') {
                out.push('\n');
            }
            out.push_str("```\n\n");
        }
        None => out.push_str("[지금 코드]\n없음. 새 전략을 쓴다.\n\n"),
    }
    out.push_str("[이번에 한 말]\n");
    out.push_str(turn.sentence);
    out.push('\n');
    if let Some(failed) = &turn.failed {
        out.push_str("\n[직전 답이 컴파일 검사에서 떨어졌다. 오류를 고친 코드 전체를 다시 돌려준다]\n```python\n");
        out.push_str(failed.source);
        if !failed.source.ends_with('\n') {
            out.push('\n');
        }
        out.push_str("```\n");
        for error in failed.errors {
            out.push_str("- ");
            out.push_str(error);
            out.push('\n');
        }
    }
    out
}

pub fn request_body(model: &str, max_tokens: u32, fallbacks: bool, system: &str, turn: &Turn) -> Value {
    let mut body = json!({
        "model": model,
        "max_tokens": max_tokens,
        "system": [{ "type": "text", "text": system, "cache_control": { "type": "ephemeral" } }],
        "messages": [{ "role": "user", "content": user_message(turn) }],
        "output_config": {
            "effort": "low",
            "format": {
                "type": "json_schema",
                "schema": {
                    "type": "object",
                    "properties": { "source": { "type": "string" } },
                    "required": ["source"],
                    "additionalProperties": false
                }
            }
        }
    });
    if fallbacks {
        body["fallbacks"] = json!("default");
    }
    body
}
