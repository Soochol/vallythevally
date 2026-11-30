#![allow(dead_code)]

use script::diagnostic::Diagnostic;
use script::{Category, Program};

pub mod bars;

pub fn compiled(source: &str) -> Program {
    match script::compile(source) {
        Ok(program) => program,
        Err(errors) => panic!("컴파일 실패:\n{}\n---\n{source}", render(&errors)),
    }
}

pub fn errors(source: &str) -> Vec<Diagnostic> {
    match script::compile(source) {
        Ok(_) => panic!("오류가 나야 하는데 통과했습니다:\n{source}"),
        Err(errors) => errors,
    }
}

pub fn render(errors: &[Diagnostic]) -> String {
    errors.iter().map(|e| format!("{e} [{:?}]", e.category)).collect::<Vec<_>>().join("\n")
}

pub fn only(source: &str) -> Diagnostic {
    let errors = errors(source);
    assert_eq!(errors.len(), 1, "오류가 하나여야 합니다:\n{}\n---\n{source}", render(&errors));
    errors.into_iter().next().unwrap()
}

pub fn has(source: &str, category: Category, needle: &str) -> Diagnostic {
    let errors = errors(source);
    match errors.iter().find(|e| e.category == category && e.message.contains(needle)) {
        Some(found) => found.clone(),
        None => panic!("{category:?} `{needle}` 오류가 없습니다:\n{}\n---\n{source}", render(&errors)),
    }
}

pub const TAIL: &str = "\nbuy(when=close > open)\n";

pub fn with_buy(body: &str) -> String {
    format!("{body}{TAIL}")
}

pub fn without_spans(debug: &str) -> String {
    let mut out = String::new();
    let mut rest = debug;
    while let Some(at) = rest.find("span: Span {") {
        out.push_str(&rest[..at]);
        let tail = &rest[at + "span: Span ".len()..];
        let mut depth = 0usize;
        let mut end = tail.len();
        for (i, c) in tail.char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

pub fn shape(source: &str) -> String {
    let module = script::parse(source).unwrap_or_else(|e| panic!("읽기 실패:\n{}\n---\n{source}", render(&e)));
    without_spans(&format!("{module:?}"))
}
