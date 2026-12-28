pub mod indicator;
pub mod run;
pub mod service;

use script::stream::{Bar, Materials};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export type ScriptDiagnostic = { line: number; col: number; endLine: number; endCol: number; category: "blocked" | "outside_subset" | "syntax" | "invalid" | "limit" | "not_yet"; message: string };
export type ScriptSummaryLine = { line: number; text: string };
export type ScriptStep = { line: number; name: string | null };
export type ScriptSpan = { line: number; col: number; endLine: number; endCol: number };
export type ScriptParamSpec = { id: number; name: string | null; label: string | null; value: number; low: number; high: number; step: number | null; at: ScriptSpan };
export type ScriptStrategy = { period: string; minute: boolean; start: string | null; end: string | null };
export type ScriptAnalysis = { ok: true; diagnostics: []; summary: ScriptSummaryLine[]; strategy: ScriptStrategy; source: { params: ScriptParamSpec[]; strategy: ScriptSpan | null; period: ScriptSpan | null } } | { ok: false; diagnostics: ScriptDiagnostic[]; summary: null };
export type ScriptFormat = { ok: true; text: string } | { ok: false; diagnostics: ScriptDiagnostic[] };
export type MinuteRun = { kind: "done"; result: unknown } | { kind: "invalid"; diagnostics: ScriptDiagnostic[] } | { kind: "failed"; message: string };
export type ScriptEntry = { name: string; kind: "series" | "function" | "strategy" | "keyword" | "user_function" | "user_variable"; signature: string; doc: string };
export type ScriptPlotSpec = { label: string; shift: number; ownScale: boolean; colored: boolean; scale: "price" | "volume" | "other"; tone: "candle" | "sign" | "none"; view: "line" | "bar"; at: ScriptSpan };
export type ScriptMarkSpec = { label: string; side: "above" | "below"; at: ScriptSpan };
export type ScriptFillSpec = { label: string; scale: "price" | "volume" | "other"; at: ScriptSpan };
export type ScriptPaintSpec = { label: string; kind: "background" | "bar_color"; at: ScriptSpan };
export type ScriptNumberSpec = { label: string; side: "above" | "below"; at: ScriptSpan };
export type ScriptAlertSpec = { label: string; at: ScriptSpan };
export type ScriptOutput = { from: "variable" | "mark" | "plot"; name: string };
export type ScriptChoice = ScriptOutput & { boolean: boolean; line: number; calc: string };
export type ScriptRule = { output: ScriptOutput; test: { kind: "holds" } | { kind: "compare"; op: "cross_up" | "cross_down" | "above" | "below"; against: { kind: "value"; value: number } | { kind: "output"; output: ScriptOutput } } };
export type ScriptVerdict = { kind: "refused"; key: string | null; message: string } | { kind: "overlong"; at: { kind: "recent" } | { kind: "param"; key: string } | { kind: "code"; span: ScriptSpan }; max: number };
export type ScriptIndicator = { params: ScriptParamSpec[]; plots: ScriptPlotSpec[]; marks: ScriptMarkSpec[]; fills: ScriptFillSpec[]; paints: ScriptPaintSpec[]; numbers: ScriptNumberSpec[]; alerts: ScriptAlertSpec[]; series: string[]; frames: string[]; symbols: string[]; place: "price" | "own"; cloud: [number, number] | null; choices: ScriptChoice[]; unscreenable: string | null; dayOnly: string | null };
export type ScriptIndicatorAnalysis = { ok: true; diagnostics: []; summary: ScriptSummaryLine[]; indicator: ScriptIndicator } | { ok: false; diagnostics: ScriptDiagnostic[]; summary: null };
export type ScriptIndicatorCatalog = { available: ScriptEntry[]; unavailable: { name: string; reason: string }[] };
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

#[wasm_bindgen(js_name = analyzeIndicator, unchecked_return_type = "ScriptIndicatorAnalysis")]
pub fn analyze_indicator(source: &str) -> JsValue {
    value(service::analyze_indicator(source))
}

#[wasm_bindgen(js_name = completeIndicator, unchecked_return_type = "ScriptEntry[]")]
pub fn complete_indicator(source: &str, prefix: &str) -> JsValue {
    value(service::complete_indicator(source, prefix))
}

#[wasm_bindgen(js_name = describeIndicator, unchecked_return_type = "ScriptEntry | null")]
pub fn describe_indicator(source: &str, name: &str) -> JsValue {
    value(service::describe_indicator(source, name))
}

#[wasm_bindgen(js_name = indicatorCatalog, unchecked_return_type = "ScriptIndicatorCatalog")]
pub fn indicator_catalog() -> JsValue {
    value(service::indicator_catalog())
}

fn thrown(message: String) -> JsError {
    JsError::new(&message)
}

fn rule_text(rule: &JsValue) -> Result<String, JsError> {
    js_sys::JSON::stringify(rule).map(String::from).map_err(|_| JsError::new("조건을 읽지 못했습니다."))
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = indicatorMatches)]
pub fn indicator_matches(source: &str, #[wasm_bindgen(unchecked_param_type = "ScriptRule")] rule: &JsValue, param_keys: Vec<String>, param_values: &[f64], t: &[f64], o: &[f64], h: &[f64], l: &[f64], c: &[f64], v: &[f64], value: &[f64]) -> Result<Vec<u8>, JsError> {
    let columns = indicator::Columns { t, open: o, high: h, low: l, close: c, volume: v, value, materials: &[] };
    indicator::matches(source, &rule_text(rule)?, &param_keys, param_values, &columns).map(|held| held.into_iter().map(u8::from).collect()).map_err(thrown)
}

#[wasm_bindgen(js_name = indicatorVerdict, unchecked_return_type = "ScriptVerdict | null")]
pub fn indicator_verdict(source: &str, #[wasm_bindgen(unchecked_param_type = "ScriptRule")] rule: &JsValue, param_keys: Vec<String>, param_values: &[f64], recent: u32, retained: Option<u32>) -> Result<JsValue, JsError> {
    service::indicator_verdict(source, &rule_text(rule)?, &param_keys, param_values, recent, retained).map(value).map_err(thrown)
}

#[wasm_bindgen]
pub struct IndicatorRun(indicator::Run);

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
impl IndicatorRun {
    #[wasm_bindgen(constructor)]
    pub fn new(source: &str, param_keys: Vec<String>, param_values: &[f64], t: &[f64], o: &[f64], h: &[f64], l: &[f64], c: &[f64], v: &[f64], value: &[f64], material_names: Vec<String>, materials: &[f64], base: &str, frame_periods: Vec<String>, frame_lengths: &[u32], frames: &[f64], frame_forming: &[u8]) -> Result<IndicatorRun, JsError> {
        let fields = indicator::material_fields(&material_names).map_err(thrown)?;
        let materials = indicator::material_columns(&fields, materials, t.len()).map_err(thrown)?;
        let columns = indicator::Columns { t, open: o, high: h, low: l, close: c, volume: v, value, materials: &materials };
        let base = indicator::chart_base(base).map_err(thrown)?;
        let frames = indicator::chart_frames(&frame_periods, frame_lengths, frames, frame_forming).map_err(thrown)?;
        indicator::Run::new(source, &param_keys, param_values, &columns, base, frames).map(IndicatorRun).map_err(thrown)
    }

    pub fn line(&self, index: usize) -> Result<Vec<f64>, JsError> {
        self.0.line(index).map(<[f64]>::to_vec).map_err(thrown)
    }

    pub fn preview(&mut self, t: f64, o: f64, h: f64, l: f64, c: f64, v: f64, value: f64, materials: &[f64]) -> Result<Vec<f64>, JsError> {
        let materials = self.0.materials(materials).map_err(thrown)?;
        self.0.preview(Bar { t, open: o, high: h, low: l, close: c, volume: v, value, materials }).map_err(thrown)
    }

    #[wasm_bindgen(js_name = pushConfirmed)]
    pub fn push_confirmed(&mut self, t: f64, o: f64, h: f64, l: f64, c: f64, v: f64, value: f64, materials: &[f64]) -> Result<Vec<f64>, JsError> {
        let materials = self.0.materials(materials).map_err(thrown)?;
        self.0.push_confirmed(Bar { t, open: o, high: h, low: l, close: c, volume: v, value, materials }).map_err(thrown)
    }

    #[wasm_bindgen(js_name = advanceSymbol)]
    pub fn advance_symbol(&mut self, code: &str, confirmed: bool, t: f64, o: f64, h: f64, l: f64, c: f64, v: f64, value: f64) -> Result<(), JsError> {
        self.0.advance_symbol(code, Bar { t, open: o, high: h, low: l, close: c, volume: v, value, materials: Materials::default() }, confirmed).map_err(thrown)
    }
}

#[wasm_bindgen]
pub struct IndicatorTrace(indicator::Trace);

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
impl IndicatorTrace {
    #[wasm_bindgen(constructor)]
    pub fn new(source: &str, param_keys: Vec<String>, param_values: &[f64], t: &[f64], o: &[f64], h: &[f64], l: &[f64], c: &[f64], v: &[f64], value: &[f64], material_names: Vec<String>, materials: &[f64], base: &str, frame_periods: Vec<String>, frame_lengths: &[u32], frames: &[f64], frame_forming: &[u8]) -> Result<IndicatorTrace, JsError> {
        let fields = indicator::material_fields(&material_names).map_err(thrown)?;
        let materials = indicator::material_columns(&fields, materials, t.len()).map_err(thrown)?;
        let columns = indicator::Columns { t, open: o, high: h, low: l, close: c, volume: v, value, materials: &materials };
        let base = indicator::chart_base(base).map_err(thrown)?;
        let frames = indicator::chart_frames(&frame_periods, frame_lengths, frames, frame_forming).map_err(thrown)?;
        indicator::Trace::new(source, &param_keys, param_values, &columns, base, frames).map(IndicatorTrace).map_err(thrown)
    }

    #[wasm_bindgen(unchecked_return_type = "ScriptStep[]")]
    pub fn steps(&self) -> JsValue {
        value(self.0.steps())
    }

    pub fn column(&self, index: usize) -> Result<Vec<f64>, JsError> {
        self.0.column(index).map(<[f64]>::to_vec).map_err(thrown)
    }
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = runBacktest, unchecked_return_type = "MinuteRun")]
pub fn run_backtest(source: &str, param_ids: &[u16], param_values: &[f64], codes: Vec<String>, offsets: &[u32], t: &[f64], open: &[f64], high: &[f64], low: &[f64], close: &[f64], volume: &[f64], vi_offsets: &[u32], vi: &[f64]) -> JsValue {
    let params: Vec<(u16, f64)> = param_ids.iter().copied().zip(param_values.iter().copied()).collect();
    value(run::run(source, &params, &run::Columns { codes: &codes, offsets, t, open, high, low, close, volume, vi_offsets, vi }))
}
