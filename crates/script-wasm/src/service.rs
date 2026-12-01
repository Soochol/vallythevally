use script::ast::{Module, StmtKind};
use script::catalog::{self, Entry};
use script::diagnostic::Diagnostic;
use script::summary;
use serde_json::{Value, json};

pub const MAX_COMPLETIONS: usize = 30;

fn category(d: &Diagnostic) -> &'static str {
    use script::Category as C;
    match d.category {
        C::Blocked(_) => "blocked",
        C::OutsideSubset => "outside_subset",
        C::Syntax => "syntax",
        C::Invalid => "invalid",
        C::Limit => "limit",
        C::NotYet => "not_yet",
    }
}

pub(crate) fn diagnostics(list: &[Diagnostic]) -> Value {
    Value::Array(list.iter().map(|d| json!({"line": d.span.start.line, "col": d.span.start.col, "endLine": d.span.end.line, "endCol": d.span.end.col, "category": category(d), "message": d.message})).collect())
}

pub fn analyze(source: &str) -> Value {
    match script::compile(source) {
        Ok(program) => {
            let lines: Vec<Value> = summary::summarize(&program).into_iter().map(|l| json!({"line": l.line, "text": l.text})).collect();
            json!({"ok": true, "diagnostics": [], "summary": lines, "strategy": strategy_of(&program), "source": source_of(&program)})
        }
        Err(errors) => json!({"ok": false, "diagnostics": diagnostics(&errors), "summary": null}),
    }
}

fn span_of(span: script::Span) -> Value {
    json!({"line": span.start.line, "col": span.start.col, "endLine": span.end.line, "endCol": span.end.col})
}

fn source_of(program: &script::Program) -> Value {
    let params: Vec<Value> = program
        .params
        .iter()
        .map(|p| json!({"id": p.id.0, "name": p.name, "label": p.label, "value": p.default, "low": p.low, "high": p.high, "step": p.step, "at": span_of(p.default_span)}))
        .collect();
    json!({"params": params, "strategy": program.strategy_span.map(span_of), "period": program.period_span.map(span_of)})
}

fn strategy_of(program: &script::Program) -> Value {
    let found = program.actions.iter().find_map(|a| match &a.action {
        script::program::Action::Strategy { period, start, end, .. } => Some((period.code(), start.clone(), end.clone())),
        _ => None,
    });
    let (period, start, end) = found.unwrap_or(("1D", None, None));
    json!({"period": period, "minute": period.ends_with('m'), "start": start, "end": end})
}

pub fn format(source: &str) -> Value {
    match script::format(source) {
        Ok(text) => json!({"ok": true, "text": text}),
        Err(errors) => json!({"ok": false, "diagnostics": diagnostics(&errors)}),
    }
}

struct UserName {
    name: String,
    signature: String,
    is_function: bool,
}

fn user_names(module: &Module) -> Vec<UserName> {
    let mut names: Vec<UserName> = Vec::new();
    for stmt in &module.body {
        let found = match &stmt.kind {
            StmtKind::Assign { target, .. } => UserName { name: target.name.clone(), signature: target.name.clone(), is_function: false },
            StmtKind::Def(def) => {
                let params = def.params.iter().map(|p| p.name.name.as_str()).collect::<Vec<_>>().join(", ");
                UserName { name: def.name.name.clone(), signature: format!("{}({params})", def.name.name), is_function: true }
            }
            _ => continue,
        };
        names.retain(|n| n.name != found.name);
        names.push(found);
    }
    names
}

fn entry_json(entry: &Entry) -> Value {
    json!({"name": entry.name, "kind": entry.kind.wire(), "signature": entry.signature, "doc": entry.doc})
}

pub fn complete(source: &str, prefix: &str) -> Value {
    let mut out: Vec<Value> = Vec::new();
    if let Ok(module) = script::parse(source) {
        for user in user_names(&module).into_iter().filter(|u| u.name.starts_with(prefix) && u.name != prefix) {
            let (kind, doc) = if user.is_function { ("user_function", "이 코드에서 만든 함수") } else { ("user_variable", "이 코드에서 만든 변수") };
            out.push(json!({"name": user.name, "kind": kind, "signature": user.signature, "doc": doc}));
        }
    }
    let mut entries: Vec<&Entry> = catalog::ENTRIES.iter().filter(|e| e.name.starts_with(prefix) && e.name != prefix && e.kind != catalog::EntryKind::Keyword).collect();
    entries.sort_by_key(|e| (e.name.len(), e.name));
    out.extend(entries.into_iter().map(entry_json));
    out.truncate(MAX_COMPLETIONS);
    Value::Array(out)
}

pub fn describe(source: &str, name: &str) -> Value {
    if let Ok(module) = script::parse(source)
        && let Some(user) = user_names(&module).into_iter().find(|u| u.name == name && u.is_function)
    {
        return json!({"name": user.name, "kind": "user_function", "signature": user.signature, "doc": "이 코드에서 만든 함수. 호출 자리에 펼쳐진다."});
    }
    catalog::find(name).map_or(Value::Null, entry_json)
}
