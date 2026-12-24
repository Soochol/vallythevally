use journal_core::forensics::{ForensicsDayInput, compute_day_forensics};
use wasm_bindgen::prelude::*;

fn json_value(json: &str) -> JsValue {
    js_sys::JSON::parse(json).expect_throw("serde_json이 만든 JSON")
}

#[wasm_bindgen(js_name = computeForensics)]
pub fn compute_forensics(input_json: &str) -> Result<JsValue, JsError> {
    let input: ForensicsDayInput = serde_json::from_str(input_json).map_err(|e| JsError::new(&format!("포렌식 입력 형식이 올바르지 않습니다: {e}")))?;
    let output = compute_day_forensics(&input).map_err(|e| JsError::new(&e))?;
    let encoded = serde_json::to_string(&output).map_err(|e| JsError::new(&format!("포렌식 결과를 직렬화하지 못했습니다: {e}")))?;
    Ok(json_value(&encoded))
}
