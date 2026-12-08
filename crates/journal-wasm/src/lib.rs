use journal_core::entry_intraday::{Minute, ProgramPoint, compute_entry_intraday};
use journal_core::forensics::{ForensicsDayInput, compute_day_forensics};
use serde::Deserialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const JOURNAL_WASM_TYPES: &str = r#"
export interface EntryIntradayInput {
  minutes: { minute: number; high: number; low: number; close: number; volume: number; value: number }[];
  entrySecs: number;
  price: number;
  indexMinutes?: { minute: number; high: number; low: number; close: number; volume: number; value: number }[];
  indexPrevClose?: number;
  programPoints?: { secs: number; netWon: number }[];
}
"#;

fn json_value(json: &str) -> JsValue {
    js_sys::JSON::parse(json).expect_throw("serde_json이 만든 JSON")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryIntradayRequest {
    minutes: Vec<Minute>,
    entry_secs: u32,
    price: f64,
    #[serde(default)]
    index_minutes: Option<Vec<Minute>>,
    #[serde(default)]
    index_prev_close: Option<f64>,
    #[serde(default)]
    program_points: Option<Vec<ProgramPoint>>,
}

#[wasm_bindgen(js_name = computeForensics)]
pub fn compute_forensics(input_json: &str) -> Result<JsValue, JsError> {
    let input: ForensicsDayInput = serde_json::from_str(input_json).map_err(|e| JsError::new(&format!("포렌식 입력 형식이 올바르지 않습니다: {e}")))?;
    let output = compute_day_forensics(&input).map_err(|e| JsError::new(&e))?;
    let encoded = serde_json::to_string(&output).map_err(|e| JsError::new(&format!("포렌식 결과를 직렬화하지 못했습니다: {e}")))?;
    Ok(json_value(&encoded))
}

#[wasm_bindgen(js_name = computeEntryIntraday)]
pub fn compute_entry_intraday_wasm(input_json: &str) -> Result<JsValue, JsError> {
    let input: EntryIntradayRequest = serde_json::from_str(input_json).map_err(|e| JsError::new(&format!("진입 맥락 입력 형식이 올바르지 않습니다: {e}")))?;
    let output = compute_entry_intraday(
        &input.minutes,
        input.entry_secs,
        input.price,
        input.index_minutes.as_deref(),
        input.index_prev_close,
        input.program_points.as_deref(),
    );
    let encoded = serde_json::to_string(&output).map_err(|e| JsError::new(&format!("진입 맥락 결과를 직렬화하지 못했습니다: {e}")))?;
    Ok(json_value(&encoded))
}
