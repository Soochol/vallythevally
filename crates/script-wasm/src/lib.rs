pub mod run;
pub mod service;

use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export type ScriptDiagnostic = { line: number; col: number; endLine: number; endCol: number; category: "blocked" | "outside_subset" | "syntax" | "invalid" | "limit" | "not_yet"; message: string };
export type ScriptSummaryLine = { line: number; text: string };
export type ScriptSpan = { line: number; col: number; endLine: number; endCol: number };
export type ScriptParamSpec = { id: number; name: string | null; label: string | null; value: number; low: number; high: number; step: number | null; at: ScriptSpan };
export type ScriptStrategy = { period: string; minute: boolean; start: string | null; end: string | null };
export type ScriptAnalysis = { ok: true; diagnostics: []; summary: ScriptSummaryLine[]; strategy: ScriptStrategy; source: { params: ScriptParamSpec[]; strategy: ScriptSpan | null; period: ScriptSpan | null } } | { ok: false; diagnostics: ScriptDiagnostic[]; summary: null };
export type ScriptFormat = { ok: true; text: string } | { ok: false; diagnostics: ScriptDiagnostic[] };
export type MinuteRun = { kind: "done"; result: unknown } | { kind: "invalid"; diagnostics: ScriptDiagnostic[] } | { kind: "failed"; message: string };
export type ScriptEntry = { name: string; kind: "series" | "function" | "strategy" | "keyword" | "user_function" | "user_variable"; signature: string; doc: string };
"#;

fn value(body: serde_json::Value) -> JsValue {
    js_sys::JSON::parse(&body.to_string()).expect_throw("serde_json이 만든 JSON")
}

#[wasm_bindgen(unchecked_return_type = "ScriptAnalysis")]
pub fn analyze(source: &str) -> JsValue {
    value(service::analyze(source))
}

#[wasm_bindgen(js_name = formatSource, unchecked_return_type = "ScriptFormat")]
pub fn format_source(source: &str) -> JsValue {
    value(service::format(source))
}

#[wasm_bindgen(unchecked_return_type = "ScriptEntry[]")]
pub fn complete(source: &str, prefix: &str) -> JsValue {
    value(service::complete(source, prefix))
}

#[wasm_bindgen(unchecked_return_type = "ScriptEntry | null")]
pub fn describe(source: &str, name: &str) -> JsValue {
    value(service::describe(source, name))
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = runBacktest, unchecked_return_type = "MinuteRun")]
pub fn run_backtest(source: &str, param_ids: &[u16], param_values: &[f64], codes: Vec<String>, offsets: &[u32], t: &[f64], open: &[f64], high: &[f64], low: &[f64], close: &[f64], volume: &[f64], vi_offsets: &[u32], vi: &[f64]) -> JsValue {
    let params: Vec<(u16, f64)> = param_ids.iter().copied().zip(param_values.iter().copied()).collect();
    value(run::run(source, &params, &run::Columns { codes: &codes, offsets, t, open, high, low, close, volume, vi_offsets, vi }))
}
