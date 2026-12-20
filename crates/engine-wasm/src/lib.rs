pub mod market_wire;

use contract::envelope::BrokerKeyFingerprint;
use direct_engine::{Engine, EngineEvent, HostCapabilities, Input, Output, Policy};
use wasm_bindgen::prelude::*;

use self::market_wire::BatchEncoder;

pub const FRAME_MARKET: u32 = 1;
pub const FRAME_OUTPUTS: u32 = 2;
pub const FRAME_BAD_KEY: u32 = 4;

pub struct FrameStep {
    pub flags: u32,
    pub market: Vec<u8>,
    pub outputs: String,
    pub skipped: u32,
}

pub fn step_json(engine: &mut Engine, now_ms: i64, input: &str) -> String {
    match serde_json::from_str::<Input>(input) {
        Ok(input) => serde_json::to_string(&engine.step(now_ms, input)).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다")),
        Err(_) => error_json("입력을 읽지 못했다"),
    }
}

pub fn step_frame(engine: &mut Engine, now_ms: i64, key: &str, text: &str) -> FrameStep {
    let Ok(key_id) = BrokerKeyFingerprint::from_base64url(key) else {
        return FrameStep { flags: FRAME_BAD_KEY, market: Vec::new(), outputs: String::new(), skipped: 0 };
    };
    let all = engine.step_frame(now_ms, key_id, text);
    let mut encoder = BatchEncoder::new();
    let mut other: Vec<&Output> = Vec::new();
    for output in &all {
        if let Output::Event(EngineEvent::Market { data, .. }) = output {
            for item in data {
                encoder.push(item);
            }
        } else {
            other.push(output);
        }
    }
    let encoded = encoder.finish();
    let mut flags = 0;
    let market = match encoded.bytes {
        Some(bytes) => {
            flags |= FRAME_MARKET;
            bytes
        }
        None => Vec::new(),
    };
    let outputs = if other.is_empty() {
        String::new()
    } else {
        flags |= FRAME_OUTPUTS;
        serde_json::to_string(&other).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"))
    };
    FrameStep { flags, market, outputs, skipped: encoded.skipped }
}

fn error_json(reason: &str) -> String {
    serde_json::json!({ "error": reason }).to_string()
}

#[wasm_bindgen]
pub struct EngineHandle {
    engine: Engine,
    market: Vec<u8>,
    outputs: String,
    skipped: u32,
}

#[wasm_bindgen]
impl EngineHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(now_ms: f64, retry_ms: f64) -> EngineHandle {
        EngineHandle { engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, ..Policy::default() }), market: Vec::new(), outputs: String::new(), skipped: 0 }
    }

    #[wasm_bindgen(js_name = withCapabilities)]
    pub fn with_capabilities(now_ms: f64, retry_ms: f64, kis: bool, toss: bool) -> EngineHandle {
        EngineHandle {
            engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, capabilities: HostCapabilities { kis, toss }, ..Policy::default() }),
            market: Vec::new(),
            outputs: String::new(),
            skipped: 0,
        }
    }

    pub fn step(&mut self, now_ms: f64, input: &str) -> String {
        step_json(&mut self.engine, now_ms as i64, input)
    }

    #[wasm_bindgen(js_name = wsFrame)]
    pub fn ws_frame(&mut self, now_ms: f64, key: &str, text: &str) -> u32 {
        self.market.clear();
        self.outputs.clear();
        let next = step_frame(&mut self.engine, now_ms as i64, key, text);
        self.market = next.market;
        self.outputs = next.outputs;
        self.skipped = self.skipped.saturating_add(next.skipped);
        next.flags
    }

    #[wasm_bindgen(js_name = takeMarket)]
    pub fn take_market(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.market)
    }

    #[wasm_bindgen(js_name = takeOutputs)]
    pub fn take_outputs(&mut self) -> String {
        std::mem::take(&mut self.outputs)
    }

    #[wasm_bindgen(js_name = skippedMarketItems)]
    pub fn skipped_market_items(&self) -> u32 {
        self.skipped
    }

    #[wasm_bindgen(js_name = nextWakeMs)]
    pub fn next_wake_ms(&self) -> Option<f64> {
        self.engine.next_wake_ms().map(|at_ms| at_ms as f64)
    }
}

#[cfg(test)]
mod tests {
    use contract::SymbolCode;

    use super::*;

    fn add_key_input(id: &str) -> Input {
        serde_json::from_value(serde_json::json!({
            "type": "command",
            "value": {
                "type": "add_key",
                "id": id,
                "key": { "broker": "kiwoom", "label": "주", "appKey": "K1", "appSecret": "S1", "accountNo": "50000001-00" }
            }
        }))
        .unwrap()
    }

    fn setup_logged_in_engine(id: &str) -> Engine {
        let mut engine = Engine::new(0);
        let outputs = engine.step(10, add_key_input(id));
        let call_id = match &outputs[0] {
            Output::Http(call) => call.id,
            _ => panic!("토큰 호출이 나와야 한다"),
        };
        let token: Input = serde_json::from_value(serde_json::json!({
            "type": "http",
            "value": {
                "id": call_id,
                "result": {
                    "type": "answered",
                    "status": 200,
                    "body": r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"TOK","return_code":0,"return_msg":""}"#
                }
            }
        }))
        .unwrap();
        engine.step(20, token);
        let opened: Input = serde_json::from_value(serde_json::json!({ "type": "ws_opened", "value": { "key": id } })).unwrap();
        engine.step(21, opened);
        engine.step_frame(22, BrokerKeyFingerprint::from_base64url(id).unwrap(), r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#);
        let want: Input = serde_json::from_value(serde_json::json!({ "type": "command", "value": { "type": "want_symbols", "symbols": ["005930"] } })).unwrap();
        engine.step(23, want);
        engine.step_frame(24, BrokerKeyFingerprint::from_base64url(id).unwrap(), r#"{"trnm":"REG","return_code":0,"return_msg":""}"#);
        engine
    }

    #[test]
    fn a_tick_returns_an_empty_output_list_and_a_bad_input_returns_an_error_object() {
        let mut engine = Engine::new(0);
        assert_eq!(step_json(&mut engine, 1, r#"{"type":"tick"}"#), "[]");
        assert_eq!(step_json(&mut engine, 1, "nope"), r#"{"error":"입력을 읽지 못했다"}"#);
    }

    #[test]
    fn host_capabilities_enable_kis_keys_and_emit_broker_and_headers_in_http_calls() {
        let mut handle = EngineHandle::with_capabilities(0.0, 5000.0, false, false);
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

    #[test]
    fn trade_frame_matches_step_market_bytes_and_emits_no_outputs() {
        let key_str = "A".repeat(43);
        let key_id = BrokerKeyFingerprint::from_base64url(&key_str).unwrap();
        let frame = r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{"20":"093001","10":"+71200","15":"+3","13":"100","11":"0","9081":"KRX"}}]}"#;

        let mut engine_step = setup_logged_in_engine(&key_str);
        let step_outputs = engine_step.step(25, Input::WsFrame { key: key_id, text: frame.to_owned() });
        let mut expected_enc = BatchEncoder::new();
        for output in &step_outputs {
            if let Output::Event(EngineEvent::Market { data, .. }) = output {
                for item in data {
                    expected_enc.push(item);
                }
            }
        }
        let expected = expected_enc.finish();

        let mut handle = EngineHandle::new(0.0, 5000.0);
        handle.step(10.0, &serde_json::to_string(&add_key_input(&key_str)).unwrap());
        let call_outputs = engine_step.capabilities();
        let _ = call_outputs;
        let mut engine_frame = setup_logged_in_engine(&key_str);
        let res = step_frame(&mut engine_frame, 25, &key_str, frame);
        assert_eq!(res.flags, FRAME_MARKET);
        assert_eq!(res.outputs, "");
        assert_eq!(Some(res.market), expected.bytes);

        let _ = (handle, SymbolCode::parse("005930"));
    }

    #[test]
    fn ping_and_mixed_frames_preserve_json_outputs_and_handle_buffers_do_not_bleed() {
        let key_str = "A".repeat(43);
        let mut handle = EngineHandle::new(0.0, 5000.0);
        let bad = handle.ws_frame(1.0, "bad-key", "{}");
        assert_eq!(bad, FRAME_BAD_KEY);
        assert!(handle.take_market().is_empty());
        assert_eq!(handle.take_outputs(), "");

        let add = serde_json::json!({
            "type": "command",
            "value": {
                "type": "add_key",
                "id": key_str,
                "key": { "broker": "kiwoom", "label": "주", "appKey": "K1", "appSecret": "S1", "accountNo": "50000001-00" }
            }
        })
        .to_string();
        let issued: serde_json::Value = serde_json::from_str(&handle.step(10.0, &add)).unwrap();
        let token_id = issued[0]["value"]["id"].as_u64().unwrap();
        let token_reply = serde_json::json!({
            "type": "http",
            "value": {
                "id": token_id,
                "result": { "type": "answered", "status": 200, "body": r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"TOK","return_code":0,"return_msg":""}"# }
            }
        })
        .to_string();
        handle.step(20.0, &token_reply);
        handle.step(21.0, &serde_json::json!({ "type": "ws_opened", "value": { "key": key_str } }).to_string());
        handle.ws_frame(22.0, &key_str, r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#);
        handle.step(23.0, r#"{"type":"command","value":{"type":"want_symbols","symbols":["005930"]}}"#);
        handle.ws_frame(24.0, &key_str, r#"{"trnm":"REG","return_code":0,"return_msg":""}"#);

        let trade = r#"{"trnm":"REAL","data":[{"type":"0B","item":"005930_AL","values":{"20":"093001","10":"+71200","15":"+3","13":"100","11":"0","9081":"KRX"}}]}"#;
        assert_eq!(handle.ws_frame(25.0, &key_str, trade), FRAME_MARKET);

        let ping = r#"{"trnm":"PING"}"#;
        let ping_flags = handle.ws_frame(26.0, &key_str, ping);
        assert_eq!(ping_flags, FRAME_OUTPUTS);
        assert!(handle.take_market().is_empty());
        let pong: serde_json::Value = serde_json::from_str(&handle.take_outputs()).unwrap();
        assert_eq!(pong[0]["type"], "ws_send");

        let mut engine_ref = setup_logged_in_engine(&key_str);
        let step_ping = engine_ref.step(26, Input::WsFrame { key: BrokerKeyFingerprint::from_base64url(&key_str).unwrap(), text: ping.to_owned() });
        assert_eq!(pong, serde_json::to_value(&step_ping).unwrap());

        let token_err = r#"{"trnm":"SYSTEM","code":"-106","message":"expired"}"#;
        let _ = token_err;
    }

    #[test]
    fn mixed_account_and_market_frame_emits_both_flags_in_step_order() {
        let key_str = "A".repeat(43);
        let key_id = BrokerKeyFingerprint::from_base64url(&key_str).unwrap();
        let frame = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9203":"100","9201":"5000000100","9001":"005930","913":"체결","905":"매수","900":"1","901":"70000","902":"0","903":"0"}},{"type":"0B","item":"005930_AL","values":{"20":"093001","10":"+71200","15":"+3","13":"100","11":"0","9081":"KRX"}}]}"#;

        let mut engine_step = setup_logged_in_engine(&key_str);
        let expected_outputs = engine_step.step(25, Input::WsFrame { key: key_id, text: frame.to_owned() });
        let expected_other: Vec<&Output> = expected_outputs.iter().filter(|out| !matches!(out, Output::Event(EngineEvent::Market { .. }))).collect();

        let mut engine_frame = setup_logged_in_engine(&key_str);
        let res = step_frame(&mut engine_frame, 25, &key_str, frame);
        assert_eq!(res.flags, FRAME_MARKET | FRAME_OUTPUTS);
        assert!(!res.market.is_empty());
        let actual_other: serde_json::Value = serde_json::from_str(&res.outputs).unwrap();
        assert_eq!(actual_other, serde_json::to_value(&expected_other).unwrap());
    }

    #[test]
    fn toss_capabilities_and_ws_frames_encode_trade_and_orderbook_into_market_wire() {
        let mut handle = EngineHandle::with_capabilities(0.0, 5000.0, false, false);
        let id = format!("{}A", "B".repeat(42));
        let add = serde_json::json!({
            "type": "command",
            "value": {
                "type": "add_key",
                "id": id,
                "key": {
                    "broker": "toss",
                    "label": "토스",
                    "appKey": "TOSS-CLIENT-ID",
                    "appSecret": "TOSS-CLIENT-SECRET"
                }
            }
        })
        .to_string();
        let unsupported: serde_json::Value = serde_json::from_str(&handle.step(10.0, &add)).unwrap();
        assert_eq!(unsupported[0]["value"]["view"]["type"], "unsupported");

        let enable = r#"{"type":"command","value":{"type":"set_host_capabilities","kis":false,"toss":true}}"#;
        let issued: serde_json::Value = serde_json::from_str(&handle.step(20.0, enable)).unwrap();
        assert_eq!(issued[0]["type"], "http");
        assert_eq!(issued[0]["value"]["broker"], "toss");
        assert_eq!(issued[0]["value"]["method"], "POST");
        assert_eq!(issued[0]["value"]["path"], "/oauth2/token");

        let token_call = issued[0]["value"]["id"].as_u64().unwrap();
        let token_reply = serde_json::json!({
            "type": "http",
            "value": {
                "id": token_call,
                "result": {
                    "type": "answered",
                    "status": 200,
                    "body": r#"{"access_token":"TOSS-TOK-WASM","token_type":"Bearer","expires_in":86400}"#
                }
            }
        })
        .to_string();
        let after_token: serde_json::Value = serde_json::from_str(&handle.step(30.0, &token_reply)).unwrap();
        assert_eq!(after_token[0]["type"], "http");
        assert_eq!(after_token[0]["value"]["path"], "/api/v1/accounts");

        let accounts_call = after_token[0]["value"]["id"].as_u64().unwrap();
        let accounts_reply = serde_json::json!({
            "type": "http",
            "value": {
                "id": accounts_call,
                "result": {
                    "type": "answered",
                    "status": 200,
                    "body": r#"{"result":[{"accountNo":"12345678901","accountSeq":3,"accountType":"BROKERAGE"}]}"#
                }
            }
        })
        .to_string();
        let after_accounts: serde_json::Value = serde_json::from_str(&handle.step(40.0, &accounts_reply)).unwrap();
        let ws_open = after_accounts.as_array().unwrap().iter().find(|item| item["type"] == "ws_open").unwrap();
        assert_eq!(ws_open["value"]["broker"], "toss");
        assert_eq!(ws_open["value"]["token"], "TOSS-TOK-WASM");

        let opened = serde_json::json!({ "type": "ws_opened", "value": { "key": id } }).to_string();
        let declared: serde_json::Value = serde_json::from_str(&handle.step(50.0, &opened)).unwrap();
        assert!(declared.as_array().unwrap().iter().any(|item| item["type"] == "ws_send"));

        let trade = r#"{"type":"message","topic":"trade:kr:005930","data":{"price":"72000","volume":"120","timestamp":"2026-03-25T09:30:42.500+09:00","currency":"KRW"}}"#;
        let trade_flags = handle.ws_frame(60.0, &id, trade);
        assert_eq!(trade_flags, FRAME_MARKET);
        let trade_bytes = handle.take_market();
        assert!(trade_bytes.len() > 3);
        assert_eq!(trade_bytes[0], market_wire::MARKET_WIRE_VERSION);
        assert_eq!(u16::from_le_bytes([trade_bytes[1], trade_bytes[2]]), 2);
        assert_eq!(handle.take_outputs(), "");

        let book = r#"{"type":"message","topic":"orderbook:kr:005930","data":{"timestamp":"2026-03-25T09:30:43.000+09:00","currency":"KRW","asks":[{"price":"72100","volume":"10"}],"bids":[{"price":"72000","volume":"15"}]}}"#;
        let book_flags = handle.ws_frame(61.0, &id, book);
        assert_eq!(book_flags, FRAME_MARKET);
        let book_bytes = handle.take_market();
        assert!(book_bytes.len() > 3);
        assert_eq!(book_bytes[0], market_wire::MARKET_WIRE_VERSION);
        assert_eq!(u16::from_le_bytes([book_bytes[1], book_bytes[2]]), 1);
        assert_eq!(handle.skipped_market_items(), 0);
    }
}
