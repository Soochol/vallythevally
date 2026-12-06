use direct_engine::{Engine, Input, Policy};
use wasm_bindgen::prelude::*;

pub fn step_json(engine: &mut Engine, now_ms: i64, input: &str) -> String {
    match serde_json::from_str::<Input>(input) {
        Ok(input) => serde_json::to_string(&engine.step(now_ms, input)).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다")),
        Err(_) => error_json("입력을 읽지 못했다"),
    }
}

fn error_json(reason: &str) -> String {
    serde_json::json!({ "error": reason }).to_string()
}

#[wasm_bindgen]
pub struct EngineHandle {
    engine: Engine,
}

#[wasm_bindgen]
impl EngineHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(now_ms: f64, retry_ms: f64) -> EngineHandle {
        EngineHandle { engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, ..Policy::default() }) }
    }

    pub fn step(&mut self, now_ms: f64, input: &str) -> String {
        step_json(&mut self.engine, now_ms as i64, input)
    }

    #[wasm_bindgen(js_name = nextWakeMs)]
    pub fn next_wake_ms(&self) -> Option<f64> {
        self.engine.next_wake_ms().map(|at_ms| at_ms as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_returns_an_empty_output_list_and_a_bad_input_returns_an_error_object() {
        let mut engine = Engine::new(0);
        assert_eq!(step_json(&mut engine, 1, r#"{"type":"tick"}"#), "[]");
        assert_eq!(step_json(&mut engine, 1, "nope"), r#"{"error":"입력을 읽지 못했다"}"#);
    }

    #[test]
    fn an_order_switch_command_round_trips_through_json() {
        let mut engine = Engine::new(0);
        assert!(step_json(&mut engine, 5, r#"{"type":"command","value":{"type":"set_order_switch"}}"#).contains("error"));
        let reply = step_json(&mut engine, 5, r#"{"type":"command","value":{"type":"set_order_switch","enabled":true,"signedAtMs":5}}"#);
        assert!(reply.contains(r#""type":"order_switch""#) && reply.contains(r#""enabled":true"#), "{reply}");
    }
}
