import { describe, expect, expectTypeOf, test } from "vitest";
import { parseConfig } from "../connect";
import { ENGINE_MAX_SYMBOLS, ENGINE_VERSION, parseCommand } from "../protocol";
import { parseEndpoints, overrideEndpoints, KIWOOM_REST_URL, KIWOOM_WS_URL } from "./endpoints";
import type { PageToWorker, WorkerToPage } from "./portProtocol";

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

  test("인사의 claimFirst는 불리언일 때만 받고, key_owner는 id와 owned 불리언이 맞아야 통과한다", () => {
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: true })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: true });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: false })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: "yes" })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "engine_command", id: 2, command: { type: "key_owner", id: ID, owned: true } })).toEqual({ type: "engine_command", id: 2, command: { type: "key_owner", id: ID, owned: true } });
    expect(parseCommand({ type: "engine_command", id: 3, command: { type: "key_owner", id: ID, owned: false } })?.type).toBe("engine_command");
    for (const command of [
      { type: "key_owner", id: "short", owned: true },
      { type: "key_owner", id: ID, owned: "true" },
      { type: "key_owner", id: ID },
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
    expect(parseConfig({ ...base, kiwoomRestUrl: "https://rest.synthetic.test", kiwoomWsUrl: "wss://ws.synthetic.test", auditUrl: "https://audit.synthetic.test/" })).toEqual(
      expect.objectContaining({ kiwoomRestUrl: "https://rest.synthetic.test", kiwoomWsUrl: "wss://ws.synthetic.test", auditUrl: "https://audit.synthetic.test" }),
    );
    expect(parseConfig({ ...base, auditUrl: "http://audit.synthetic.test" })).toBeNull();
    expect(parseConfig({ ...base, kiwoomRestUrl: "http://rest.synthetic.test" })).toBeNull();
    expect(parseConfig({ ...base, kiwoomWsUrl: "ws://ws.synthetic.test" })).toBeNull();
  });
});

const DEVICE = "D".repeat(43);
const SIGNATURE = "S".repeat(86);
const KEY = "order-key-0000000001";
const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" };
const PLACE = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 };
const signed = (command: unknown) => ({ deviceKey: DEVICE, command, idempotencyKey: KEY, signedAtMs: 1_700_000_000_000, signature: SIGNATURE });

describe("엔진 포트 조회·IP 명령", () => {
  test("계좌 조회는 증권사·계좌·종류를 검사하고, 공인 IP 확인은 값 없이 통과한다", () => {
    const target = { broker: "kiwoom", brokerAccount: "5000000100" };
    for (const query of [{ type: "balance" }, { type: "holdings" }, { type: "open_orders" }, { type: "fills" }, { type: "buying_power", symbol: "005930", price: 70_000 }]) {
      expect(parseCommand({ type: "engine_query", id: 1, target, query })).toEqual({ type: "engine_query", id: 1, target, query });
    }
    for (const bad of [
      { target, query: { type: "orders" } },
      { target, query: { type: "buying_power", symbol: "x", price: 1 } },
      { target, query: { type: "buying_power", symbol: "005930", price: -1 } },
      { target: { broker: "x", brokerAccount: "5000000100" }, query: { type: "balance" } },
      { target: { broker: "kiwoom", brokerAccount: "no good" }, query: { type: "balance" } },
      { target, query: undefined },
    ]) {
      expect(parseCommand({ type: "engine_query", id: 2, ...bad }), JSON.stringify(bad)).toEqual({ type: "unknown", id: 2 });
    }
    expect(parseCommand({ type: "public_ip", id: 3, extra: 1 })).toEqual({ type: "public_ip", id: 3 });
  });
});

describe("엔진 포트 주문 명령", () => {
  test("서명된 주문은 모양을 검사해 알려진 칸만 남기고 통과한다", () => {
    const parsed = parseCommand({ type: "engine_order", id: 1, order: { ...signed(PLACE), extra: "x" } });
    expect(parsed).toEqual({ type: "engine_order", id: 1, order: signed(PLACE) });
    for (const command of [
      { ...PLACE, symbol: "lower" },
      { ...PLACE, side: "hold" },
      { ...PLACE, venue: "x" },
      { ...PLACE, price: { kind: "limit", price: -1 } },
      { ...PLACE, price: { kind: "stop" } },
      { ...PLACE, quantity: 1.5 },
      { ...PLACE, quantity: 2 ** 32 },
      { ...PLACE, target: { broker: "other", brokerAccount: "5000000100" } },
      { ...PLACE, target: { broker: "kiwoom", brokerAccount: "no good" } },
      { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000abc" } },
    ]) {
      expect(parseCommand({ type: "engine_order", id: 2, order: signed(command) }), JSON.stringify(command)).toEqual({ type: "unknown", id: 2 });
    }
    expect(parseCommand({ type: "engine_order", id: 9, order: signed({ ...PLACE, extra: 1 }) })).toEqual({ type: "engine_order", id: 9, order: signed(PLACE) });
    expect(parseCommand({ type: "engine_order", id: 3, order: { ...signed(PLACE), idempotencyKey: "short" } })).toEqual({ type: "unknown", id: 3 });
    expect(parseCommand({ type: "engine_order", id: 4, order: { ...signed(PLACE), signature: "x" } })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "engine_order", id: 5, order: { ...signed(PLACE), signedAtMs: 0 } })).toEqual({ type: "unknown", id: 5 });
  });

  test("정정은 지정가만 받고 취소는 수량을 생략할 수 있다", () => {
    const amend = { type: "amend", target: TARGET, symbol: "005930", originalOrderNo: "0000123", price: { kind: "limit", price: 70500 }, quantity: 2 };
    const cancel = { type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: "0000123" };
    expect(parseCommand({ type: "engine_order", id: 1, order: signed(amend) })).toEqual({ type: "engine_order", id: 1, order: signed(amend) });
    expect(parseCommand({ type: "engine_order", id: 2, order: signed(cancel) })).toEqual({ type: "engine_order", id: 2, order: signed(cancel) });
    expect(parseCommand({ type: "engine_order", id: 3, order: signed({ ...cancel, quantity: 1 }) })?.type).toBe("engine_order");
    expect(parseCommand({ type: "engine_order", id: 4, order: signed({ ...cancel, originalOrderNo: "12ab" }) })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "engine_order", id: 5, order: signed({ ...amend, originalOrderNo: undefined }) })).toEqual({ type: "unknown", id: 5 });
  });

  test("스위치·확정도 모양이 맞을 때만 통과하고, 감사 중계 명령은 거절한다", () => {
    const sw = { deviceKey: DEVICE, enabled: true, signedAtMs: 5, signature: SIGNATURE };
    expect(parseCommand({ type: "engine_order_switch", id: 1, signed: sw })).toEqual({ type: "engine_order_switch", id: 1, signed: sw });
    expect(parseCommand({ type: "engine_order_switch", id: 2, signed: { ...sw, enabled: "on" } })).toEqual({ type: "unknown", id: 2 });
    const resolution = { deviceKey: DEVICE, idempotencyKey: KEY, signedAtMs: 5, signature: SIGNATURE };
    expect(parseCommand({ type: "engine_order_resolve", id: 3, resolution })).toEqual({ type: "engine_order_resolve", id: 3, resolution });
    expect(parseCommand({ type: "engine_order_resolve", id: 4, resolution: { ...resolution, orderNo: "0000123" } })).toEqual({ type: "engine_order_resolve", id: 4, resolution: { ...resolution, orderNo: "0000123" } });
    expect(parseCommand({ type: "engine_order_resolve", id: 5, resolution: { ...resolution, orderNo: "x" } })).toEqual({ type: "unknown", id: 5 });
    expect(parseCommand({ type: "engine_audit_reply", id: 6, status: 200, body: { state: "recorded" } })).toEqual({ type: "unknown", id: 6 });
  });

  test("포트 프로토콜 메시지에는 앱키·시크릿·토큰 칸이 없다", () => {
    type SecretField = "appKey" | "appSecret" | "accessToken" | "approvalKey" | "tokens";
    type DeepKeys<T> = T extends readonly (infer U)[] ? DeepKeys<U> : T extends object ? keyof T | DeepKeys<T[keyof T]> : never;
    expectTypeOf<Extract<DeepKeys<PageToWorker>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<DeepKeys<WorkerToPage>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<PageToWorker["type"], "keys">>().toEqualTypeOf<never>();
  });
});
