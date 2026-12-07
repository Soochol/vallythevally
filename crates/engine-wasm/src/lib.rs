use direct_engine::{Engine, HostCapabilities, Input, Policy};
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

    #[wasm_bindgen(js_name = withCapabilities)]
    pub fn with_capabilities(now_ms: f64, retry_ms: f64, kis: bool) -> EngineHandle {
        EngineHandle {
            engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, capabilities: HostCapabilities { kis }, ..Policy::default() }),
        }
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

    #[test]
    fn host_capabilities_enable_kis_keys_and_emit_broker_and_headers_in_http_calls() {
        let mut handle = EngineHandle::with_capabilities(0.0, 5000.0, false);
        let id = "A".repeat(43);
        let add = serde_json::json!({
            "type": "command",
            "value": {
                "type": "add_key",
                "id": id,
                "key": {
                    "broker": "kis",
                    "label": "한투",
                    "appKey": "KIS-KEY",
                    "appSecret": "KIS-SEC",
                    "htsId": "fakeuser",
                    "accountNo": "50012356-01"
                }
            }
        })
        .to_string();
        let unsupported: serde_json::Value = serde_json::from_str(&handle.step(10.0, &add)).unwrap();
        assert_eq!(unsupported[0]["value"]["view"]["type"], "unsupported");

        let enable = r#"{"type":"command","value":{"type":"set_host_capabilities","kis":true}}"#;
        let issued: serde_json::Value = serde_json::from_str(&handle.step(20.0, enable)).unwrap();
        assert_eq!(issued[0]["type"], "http");
        assert_eq!(issued[0]["value"]["broker"], "kis");
        assert_eq!(issued[0]["value"]["method"], "POST");
        assert_eq!(issued[0]["value"]["path"], "/oauth2/tokenP");

        let call_id = issued[0]["value"]["id"].as_u64().unwrap();
        let token_reply = serde_json::json!({
            "type": "http",
            "value": {
                "id": call_id,
                "result": {
                    "type": "answered",
                    "status": 200,
                    "body": r#"{"access_token":"TOK-WASM","expires_in":3600}"#
                }
            }
        })
        .to_string();
        let after_token: serde_json::Value = serde_json::from_str(&handle.step(30.0, &token_reply)).unwrap();
        assert_eq!(after_token[0]["type"], "http");
        assert_eq!(after_token[0]["value"]["path"], "/oauth2/Approval");

        let query = r#"{"type":"command","value":{"type":"query_account","request":1,"target":{"broker":"kis","brokerAccount":"50012356-01"},"query":{"type":"balance"}}}"#;
        let asked: serde_json::Value = serde_json::from_str(&handle.step(40.0, query)).unwrap();
        assert_eq!(asked[0]["value"]["broker"], "kis");
        assert_eq!(asked[0]["value"]["method"], "GET");
        let headers = asked[0]["value"]["headers"].as_array().unwrap();
        assert!(headers.iter().any(|header| header["name"] == "tr_id" && header["value"] == "TTTC8434R"));
    }
}
