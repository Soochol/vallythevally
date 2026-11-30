pub mod service;

use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export type ScriptDiagnostic = { line: number; col: number; endLine: number; endCol: number; category: "blocked" | "outside_subset" | "syntax" | "invalid" | "limit" | "not_yet"; message: string };
export type ScriptSummaryLine = { line: number; text: string };
export type ScriptAnalysis = { ok: true; diagnostics: []; summary: ScriptSummaryLine[] } | { ok: false; diagnostics: ScriptDiagnostic[]; summary: null };
export type ScriptFormat = { ok: true; text: string } | { ok: false; diagnostics: ScriptDiagnostic[] };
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
