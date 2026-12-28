use script::ast::{Module, Stmt, StmtKind};
use script::builtins::can_be_renamed;
use script::catalog::{self, Entry, Mode};
use script::diagnostic::Diagnostic;
use script::program::Param;
use script::screening::OverlongAt;
use script::summary::{self, SummaryLine};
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
        Ok(program) => json!({"ok": true, "diagnostics": [], "summary": lines(summary::summarize(&program)), "strategy": strategy_of(&program), "source": source_of(&program)}),
        Err(errors) => refused(&errors),
    }
}

pub fn analyze_indicator(source: &str) -> Value {
    match script::compile_indicator(source) {
        Ok(indicator) => json!({"ok": true, "diagnostics": [], "summary": lines(summary::summarize_indicator(&indicator)), "indicator": indicator_of(&indicator)}),
        Err(errors) => refused(&errors),
    }
}

fn refused(errors: &[Diagnostic]) -> Value {
    json!({"ok": false, "diagnostics": diagnostics(errors), "summary": null})
}

fn lines(summary: Vec<SummaryLine>) -> Vec<Value> {
    summary.into_iter().map(|l| json!({"line": l.line, "text": l.text})).collect()
}

fn indicator_of(indicator: &script::Indicator) -> Value {
    let layout = indicator.layout();
    let plots: Vec<Value> = indicator
        .plots
        .iter()
        .zip(&layout.looks)
        .map(|(p, look)| json!({"label": p.label, "shift": p.shift, "ownScale": p.own_scale, "colored": p.color.is_some(), "scale": look.scale.wire(), "tone": look.tone.wire(), "view": look.view.wire(), "at": span_of(p.span)}))
        .collect();
    let marks: Vec<Value> = indicator.marks.iter().map(|m| json!({"label": m.label, "side": m.at.wire(), "at": span_of(m.span)})).collect();
    let fills: Vec<Value> = indicator.fills.iter().zip(&layout.fills).map(|(f, scale)| json!({"label": f.label, "scale": scale.wire(), "at": span_of(f.span)})).collect();
    let paints: Vec<Value> = indicator.paints.iter().map(|p| json!({"label": p.label, "kind": p.kind.wire(), "at": span_of(p.span)})).collect();
    let numbers: Vec<Value> = indicator.numbers.iter().map(|n| json!({"label": n.label, "side": n.at.wire(), "at": span_of(n.span)})).collect();
    let alerts: Vec<Value> = indicator.alerts.iter().map(|a| json!({"label": a.label, "at": span_of(a.span)})).collect();
    let frames: Vec<&str> = layout.frames.iter().map(|period| period.code()).collect();
    let symbols: Vec<String> = indicator.symbols().iter().map(|ticker| ticker.as_str().to_string()).collect();
    let series: Vec<&str> = layout.series.iter().map(|field| field.name()).collect();
    let choices: Vec<Value> = indicator.choices().iter().map(|c| json!({"from": c.from.wire(), "name": c.name, "boolean": c.boolean, "line": c.line, "calc": c.calc})).collect();
    json!({"params": params_of(&indicator.params), "plots": plots, "marks": marks, "fills": fills, "paints": paints, "numbers": numbers, "alerts": alerts, "series": series, "frames": frames, "symbols": symbols, "place": layout.place.wire(), "cloud": layout.cloud, "choices": choices, "unscreenable": indicator.unscreenable(), "dayOnly": indicator.day_only()})
}

pub fn indicator_verdict(source: &str, rule: &str, keys: &[String], values: &[f64], recent: u32, retained: Option<u32>) -> Result<Value, String> {
    let judge = match crate::indicator::judge(source, rule, keys, values)? {
        Ok(judge) => judge,
        Err(error) => return Ok(json!({"kind": "refused", "key": error.param_key(), "message": error.to_string()})),
    };
    let found = retained.and_then(|retained| judge.overlong(u64::from(recent), retained));
    Ok(found.map_or(Value::Null, |found| {
        let at = match found.at {
            OverlongAt::Recent => json!({"kind": "recent"}),
            OverlongAt::Param { key } => json!({"kind": "param", "key": key}),
            OverlongAt::Code { span } => json!({"kind": "code", "span": span_of(span)}),
        };
        json!({"kind": "overlong", "at": at, "max": found.max})
    }))
}

fn span_of(span: script::Span) -> Value {
    json!({"line": span.start.line, "col": span.start.col, "endLine": span.end.line, "endCol": span.end.col})
}

fn params_of(params: &[Param]) -> Vec<Value> {
    params.iter().map(|p| json!({"id": p.id.0, "name": p.name, "label": p.label, "value": p.default, "low": p.low, "high": p.high, "step": p.step, "at": span_of(p.default_span)})).collect()
}

fn source_of(program: &script::Program) -> Value {
    json!({"params": params_of(&program.params), "strategy": program.strategy_span.map(span_of), "period": program.period_span.map(span_of)})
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
    let mut names = Vec::new();
    collect_user_names(&module.body, &mut names);
    names
}

fn collect_user_names(stmts: &[Stmt], names: &mut Vec<UserName>) {
    let mut add = |found: UserName| {
        names.retain(|n| n.name != found.name);
        names.push(found);
    };
    for stmt in stmts {
        for target in stmt.targets() {
            add(UserName { name: target.name.clone(), signature: target.name.clone(), is_function: false });
        }
        if let StmtKind::Def(def) = &stmt.kind {
            let params = def.params.iter().map(|p| p.name.name.as_str()).collect::<Vec<_>>().join(", ");
            add(UserName { name: def.name.name.clone(), signature: format!("{}({params})", def.name.name), is_function: true });
        }
    }
    for body in stmts.iter().flat_map(blocks) {
        collect_user_names(body, names);
    }
}

fn blocks(stmt: &Stmt) -> Vec<&[Stmt]> {
    match &stmt.kind {
        StmtKind::For { body, .. } => vec![body.as_slice()],
        StmtKind::If { branches, otherwise } => branches.iter().map(|branch| branch.body.as_slice()).chain(otherwise.as_deref()).collect(),
        _ => Vec::new(),
    }
}

fn entry_json(entry: &Entry) -> Value {
    json!({"name": entry.name, "kind": entry.kind.wire(), "signature": entry.signature, "doc": entry.doc})
}

pub fn complete(source: &str, prefix: &str) -> Value {
    complete_in(Mode::Strategy, source, prefix)
}

pub fn complete_indicator(source: &str, prefix: &str) -> Value {
    complete_in(Mode::Indicator, source, prefix)
}

fn complete_in(mode: Mode, source: &str, prefix: &str) -> Value {
    let mut out: Vec<Value> = Vec::new();
    let module = script::parse(source).ok();
    if let Some(module) = &module {
        for user in user_names(module).into_iter().filter(|u| u.name.starts_with(prefix) && u.name != prefix) {
            let (kind, doc) = if user.is_function { ("user_function", "이 코드에서 만든 함수") } else { ("user_variable", "이 코드에서 만든 변수") };
            out.push(json!({"name": user.name, "kind": kind, "signature": user.signature, "doc": doc}));
        }
    }
    let syntax = catalog::COMPLETED_SYNTAX.iter().filter_map(|name| mode.entry(name));
    let mut entries: Vec<&Entry> = callable(mode).chain(syntax).filter(|e| e.name.starts_with(prefix) && e.name != prefix && !module.as_ref().is_some_and(|module| taken_over(module, e.name))).collect();
    entries.sort_by_key(|e| (e.name.split(' ').next().map_or(0, str::len), e.name));
    out.extend(entries.into_iter().map(entry_json));
    out.truncate(MAX_COMPLETIONS);
    Value::Array(out)
}

fn taken_over(module: &Module, name: &str) -> bool {
    can_be_renamed(name) && user_names(module).iter().any(|user| user.name == name)
}

fn callable(mode: Mode) -> impl Iterator<Item = &'static Entry> {
    mode.entries().filter(|e| e.kind != catalog::EntryKind::Keyword)
}

pub fn indicator_catalog() -> Value {
    let available: Vec<Value> = callable(Mode::Indicator).map(entry_json).collect();
    let unavailable: Vec<Value> = catalog::INDICATOR_UNAVAILABLE.iter().map(|u| json!({"name": u.name, "reason": u.reason})).collect();
    json!({"available": available, "unavailable": unavailable})
}

pub fn describe(source: &str, name: &str) -> Value {
    describe_in(Mode::Strategy, source, name)
}

pub fn describe_indicator(source: &str, name: &str) -> Value {
    describe_in(Mode::Indicator, source, name)
}

fn describe_in(mode: Mode, source: &str, name: &str) -> Value {
    if let Ok(module) = script::parse(source) {
        if let Some(user) = user_names(&module).into_iter().find(|u| u.name == name && u.is_function) {
            return json!({"name": user.name, "kind": "user_function", "signature": user.signature, "doc": "이 코드에서 만든 함수. 호출 자리에 펼쳐진다."});
        }
        if taken_over(&module, name) {
            return Value::Null;
        }
    }
    mode.entry(name).map_or(Value::Null, entry_json)
}
