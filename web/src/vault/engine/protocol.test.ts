import { describe, expect, test } from "vitest";
import { parseConfig } from "../connect";
import { ENGINE_MAX_SYMBOLS, ENGINE_VERSION, parseCommand } from "../protocol";
import { parseEndpoints, overrideEndpoints, KIWOOM_REST_URL, KIWOOM_WS_URL } from "./endpoints";

const ID = "A".repeat(43);

describe("엔진 포트 명령", () => {
  test("인사는 버전을 싣고, 허용 목록의 명령만 통과한다", () => {
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION });
    expect(parseCommand({ type: "engine_hello", id: 1 })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "engine_command", id: 2, command: { type: "want_symbols", symbols: ["005930"] } })).toEqual({ type: "engine_command", id: 2, command: { type: "want_symbols", symbols: ["005930"] } });
    expect(parseCommand({ type: "engine_command", id: 3, command: { type: "set_key_disabled", id: ID, disabled: true } })).toEqual({ type: "engine_command", id: 3, command: { type: "set_key_disabled", id: ID, disabled: true } });
    expect(parseCommand({ type: "engine_command", id: 4, command: { type: "key_in_use_elsewhere", id: ID } })?.type).toBe("engine_command");
    expect(parseCommand({ type: "engine_command", id: 5, command: { type: "retry_key", id: ID } })?.type).toBe("engine_command");
    expect(parseCommand({ type: "engine_command", id: 6, command: { type: "reconnect" } })?.type).toBe("engine_command");
  });

  test("키를 넣거나 주문을 내는 명령과 모양이 틀린 명령은 거절한다", () => {
    const key = { broker: "kiwoom", label: "k", appKey: "SYNTH-APPKEY", appSecret: "SYNTH-SECRET" };
    for (const command of [
      { type: "add_key", id: ID, key },
      { type: "remove_key", id: ID },
      { type: "place_order", key: "x", command: {} },
      { type: "set_order_switch", enabled: true, signedAtMs: 1 },
      { type: "retry_key", id: "short" },
      { type: "set_key_disabled", id: ID, disabled: "yes" },
      { type: "want_symbols", symbols: ["lowercase"] },
      { type: "want_symbols", symbols: [5] },
      { type: "want_symbols", symbols: Array.from({ length: ENGINE_MAX_SYMBOLS + 1 }, () => "005930") },
      null,
      "text",
    ]) {
      expect(parseCommand({ type: "engine_command", id: 9, command })).toEqual({ type: "unknown", id: 9 });
    }
  });

  test("종목은 최대 1,000개까지 받는다", () => {
    const symbols = Array.from({ length: ENGINE_MAX_SYMBOLS }, (_, index) => String(index).padStart(6, "0"));
    expect(parseCommand({ type: "engine_command", id: 1, command: { type: "want_symbols", symbols } })?.type).toBe("engine_command");
  });
});

describe("키움 주소", () => {
  const base = { appOrigin: "https://app.synthetic.test", gatewayUrl: "https://gw.synthetic.test", rootPublicKey: "A".repeat(87) };

  test("기본 주소는 상수이고, 재정의는 https/wss만 받는다", () => {
    expect(overrideEndpoints(undefined, undefined)).toEqual({ restUrl: KIWOOM_REST_URL, wsUrl: KIWOOM_WS_URL });
    expect(parseEndpoints({ restUrl: "https://rest.synthetic.test/", wsUrl: "wss://ws.synthetic.test/x" })).toEqual({ restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/x" });
    expect(parseEndpoints({ restUrl: "http://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/x" })).toBeNull();
    expect(parseEndpoints({ restUrl: "https://rest.synthetic.test", wsUrl: "ws://ws.synthetic.test/x" })).toBeNull();
  });

  test("금고 설정은 재정의 주소가 https/wss일 때만 받고, 없어도 된다", () => {
    expect(parseConfig(base)).toEqual(expect.objectContaining({ appOrigin: base.appOrigin }));
    expect(parseConfig(base)).not.toHaveProperty("kiwoomRestUrl");
    expect(parseConfig({ ...base, kiwoomRestUrl: "https://rest.synthetic.test", kiwoomWsUrl: "wss://ws.synthetic.test" })).toEqual(expect.objectContaining({ kiwoomRestUrl: "https://rest.synthetic.test", kiwoomWsUrl: "wss://ws.synthetic.test" }));
    expect(parseConfig({ ...base, kiwoomRestUrl: "http://rest.synthetic.test" })).toBeNull();
    expect(parseConfig({ ...base, kiwoomWsUrl: "ws://ws.synthetic.test" })).toBeNull();
  });
});
