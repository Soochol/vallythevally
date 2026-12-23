import { describe, expect, expectTypeOf, test } from "vitest";
import { parseConfig } from "../config";
import { ENGINE_MAX_SYMBOLS, ENGINE_VERSION, parseCommand } from "../protocol";
import { KIWOOM_REST_URL, KIWOOM_WS_URL, overrideEndpoints, parseEndpoints } from "./endpoints";
import { parseAppPortMessage, type AppToWorker, type ControlToWorker, type WorkerToApp, type WorkerToControl } from "./portProtocol";

const ID = "A".repeat(43);

describe("금고 인사 명령과 워커 입구 검증", () => {
  test("금고 add 화면 명령은 알려진 증권사만 받고 없거나 알 수 없는 증권사와 여분 key는 거절한다", () => {
    for (const broker of ["kiwoom", "kis", "toss"] as const) {
      expect(parseCommand({ type: "view", id: 1, view: "add", broker })).toEqual({ type: "view", id: 1, view: "add", broker });
      expect(parseCommand({ type: "view", id: 2, view: "add", broker, theme: "dark" })).toEqual({ type: "view", id: 2, view: "add", broker, theme: "dark" });
      expect(parseCommand({ type: "view", id: 3, view: "add", broker, theme: "light" })).toEqual({ type: "view", id: 3, view: "add", broker, theme: "light" });
    }
    for (const bad of [
      { type: "view", id: 4, view: "add" },
      { type: "view", id: 4, view: "add", broker: "other" },
      { type: "view", id: 4, view: "add", broker: "__proto__" },
      { type: "view", id: 4, view: "add", broker: "" },
      { type: "view", id: 4, view: "add", broker: 123 },
      { type: "view", id: 4, view: "add", broker: "kiwoom", key: ID },
      { type: "view", id: 4, view: "add", broker: "kiwoom", theme: "sepia" },
    ]) {
      expect(parseCommand(bad), JSON.stringify(bad)).toEqual({ type: "unknown", id: 4 });
    }
  });

  test("금고 인사는 버전·claimFirst·measure만 받고, 엔진 명령은 금고 창 명령이 아니다", () => {
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: true, measure: true })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: true, measure: true });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: false, measure: false })).toEqual({ type: "engine_hello", id: 1, version: ENGINE_VERSION });
    expect(parseCommand({ type: "engine_hello", id: 1 })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, claimFirst: "yes" })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "engine_hello", id: 1, version: ENGINE_VERSION, measure: "on" })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "engine_command", id: 2, command: { type: "reconnect" } })).toEqual({ type: "unknown", id: 2 });
    expect(parseCommand({ type: "public_ip", id: 3, extra: 1 })).toEqual({ type: "public_ip", id: 3 });
  });

  test("워커 앱 포트 입구는 허용된 엔진 명령만 통과시킨다", () => {
    expect(parseAppPortMessage({ type: "command", id: 2, command: { type: "want_symbols", symbols: ["005930"] } })).toEqual({ type: "command", id: 2, command: { type: "want_symbols", symbols: ["005930"] } });
    const held = {
      type: "want_symbols",
      symbols: ["005930"],
      held: ["000660"],
      windows: 1,
      hidden: true,
      venueBooks: [
        { symbol: "005930", venue: "krx", extra: "drop" },
        { symbol: "005930", venue: "nxt" },
      ],
    };
    expect(parseAppPortMessage({ type: "command", id: 2, command: held })).toEqual({
      type: "command",
      id: 2,
      command: {
        type: "want_symbols",
        symbols: ["005930"],
        held: ["000660"],
        windows: 1,
        hidden: true,
        venueBooks: [
          { symbol: "005930", venue: "krx" },
          { symbol: "005930", venue: "nxt" },
        ],
      },
    });
    expect(parseAppPortMessage({ type: "command", id: 2, command: { type: "want_symbols", symbols: [], venueBooks: [] } })).toEqual({
      type: "command",
      id: 2,
      command: { type: "want_symbols", symbols: [], venueBooks: [] },
    });
    expect(parseAppPortMessage({ type: "command", id: 3, command: { type: "set_key_disabled", id: ID, disabled: true } })).toEqual({ type: "command", id: 3, command: { type: "set_key_disabled", id: ID, disabled: true } });
    expect(parseAppPortMessage({ type: "command", id: 4, command: { type: "key_in_use_elsewhere", id: ID } })?.type).toBe("command");
    expect(parseAppPortMessage({ type: "command", id: 5, command: { type: "retry_key", id: ID } })?.type).toBe("command");
    expect(parseAppPortMessage({ type: "command", id: 6, command: { type: "reconnect" } })?.type).toBe("command");
    expect(parseAppPortMessage({ type: "command", id: 7, command: { type: "key_owner", id: ID, owned: true } })).toEqual({ type: "command", id: 7, command: { type: "key_owner", id: ID, owned: true } });
    expect(parseAppPortMessage({ type: "bye" })).toEqual({ type: "bye" });
  });

  test("키를 넣거나 내부 제어 명령을 사칭하거나 모양이 틀린 앱 포트 메시지는 거절한다", () => {
    const key = { broker: "kiwoom", label: "k", appKey: "SYNTH-APPKEY", appSecret: "SYNTH-SECRET" };
    for (const command of [
      { type: "add_key", id: ID, key },
      { type: "remove_key", id: ID },
      { type: "place_order", key: "x", command: {} },
      { type: "retry_key", id: "short" },
      { type: "set_key_disabled", id: ID, disabled: "yes" },
      { type: "key_owner", id: "short", owned: true },
      { type: "key_owner", id: ID, owned: "true" },
      { type: "want_symbols", symbols: ["lowercase"] },
      { type: "want_symbols", symbols: [5] },
      { type: "want_symbols", symbols: [], held: ["lowercase"] },
      { type: "want_symbols", symbols: [], hidden: "yes" },
      { type: "want_symbols", symbols: ["005930"], windows: 2 },
      { type: "want_symbols", symbols: ["005930"], windows: 0.5 },
      { type: "want_symbols", symbols: ["005930"], venueBooks: "krx" },
      { type: "want_symbols", symbols: ["005930"], venueBooks: [null] },
      { type: "want_symbols", symbols: ["005930"], venueBooks: [["005930", "krx"]] },
      { type: "want_symbols", symbols: ["005930"], venueBooks: [{ symbol: "005930", venue: "combined" }] },
      { type: "want_symbols", symbols: ["005930"], venueBooks: [{ symbol: "IDX:001", venue: "krx" }] },
      { type: "want_symbols", symbols: ["005930"], venueBooks: [{ symbol: "abcdef", venue: "nxt" }] },
      {
        type: "want_symbols",
        symbols: ["005930"],
        venueBooks: Array.from({ length: ENGINE_MAX_SYMBOLS + 1 }, () => ({ symbol: "005930", venue: "krx" })),
      },
      { type: "want_symbols", symbols: Array.from({ length: ENGINE_MAX_SYMBOLS + 1 }, () => "005930") },
      null,
      "text",
    ]) {
      expect(parseAppPortMessage({ type: "command", id: 9, command })).toEqual({ type: "unknown", id: 9 });
    }
    for (const forbidden of [
      { type: "attach_app", id: 10 },
      { type: "module", id: 11, bytes: new ArrayBuffer(4) },
      { type: "lock", id: 12 },
      { type: "keys", id: 13, keys: [] },
    ]) {
      expect(parseAppPortMessage(forbidden)).toEqual({ type: "unknown", id: forbidden.id });
    }
    expect(parseAppPortMessage("not-an-object")).toBeNull();
    expect(parseAppPortMessage({ type: "attach_app" })).toBeNull();
  });

  test("종목은 최대 1,000개까지 받는다", () => {
    const symbols = Array.from({ length: ENGINE_MAX_SYMBOLS }, (_, index) => String(index).padStart(6, "0"));
    expect(parseAppPortMessage({ type: "command", id: 1, command: { type: "want_symbols", symbols } })?.type).toBe("command");
  });
});

describe("키움 주소", () => {
  const base = { direct: true, appOrigin: "https://app.synthetic.test" };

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

describe("워커 앱 포트 조회·주문·스위치·확정 명령", () => {
  test("계좌 조회는 증권사·계좌·종류를 검사한다", () => {
    const target = { broker: "kiwoom", brokerAccount: "5000000100" };
    for (const query of [{ type: "balance" }, { type: "holdings" }, { type: "open_orders" }, { type: "fills" }, { type: "funds" }, { type: "buying_power", symbol: "005930", price: 70_000 }, { type: "credit_buying_power", symbol: "005930", price: 70_000 }]) {
      expect(parseAppPortMessage({ type: "query", id: 1, target, query })).toEqual({ type: "query", id: 1, target, query });
    }
    for (const bad of [
      { target, query: { type: "orders" } },
      { target, query: { type: "buying_power", symbol: "x", price: 1 } },
      { target, query: { type: "buying_power", symbol: "005930", price: -1 } },
      { target, query: { type: "credit_buying_power", symbol: "x", price: 1 } },
      { target, query: { type: "credit_buying_power", symbol: "005930", price: -1 } },
      { target: { broker: "x", brokerAccount: "5000000100" }, query: { type: "balance" } },
      { target: { broker: "kiwoom", brokerAccount: "no good" }, query: { type: "balance" } },
      { target, query: undefined },
    ]) {
      expect(parseAppPortMessage({ type: "query", id: 2, ...bad }), JSON.stringify(bad)).toEqual({ type: "unknown", id: 2 });
    }
  });

  test("서명된 주문은 모양을 검사해 알려진 칸만 남기고 tClick은 유한 수일 때만 받는다", () => {
    const parsed = parseAppPortMessage({ type: "order", id: 1, order: { ...signed(PLACE), extra: "x" } });
    expect(parsed).toEqual({ type: "order", id: 1, order: signed(PLACE) });
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed({ ...PLACE, funding: "credit" }) })).toEqual({ type: "order", id: 1, order: signed({ ...PLACE, funding: "credit" }) });
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed({ ...PLACE, funding: "cash_margin" }) })).toEqual({ type: "order", id: 1, order: signed({ ...PLACE, funding: "cash_margin" }) });
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed({ ...PLACE, funding: "cash" }) })).toEqual({ type: "order", id: 1, order: signed(PLACE) });
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed(PLACE), tClick: 1234.5 })).toEqual({ type: "order", id: 1, order: signed(PLACE), tClick: 1234.5 });
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed(PLACE), tClick: Number.NaN })).toEqual({ type: "unknown", id: 1 });
    for (const command of [
      { ...PLACE, symbol: "lower" },
      { ...PLACE, side: "hold" },
      { ...PLACE, venue: "x" },
      { ...PLACE, funding: "margin" },
      { ...PLACE, funding: 1 },
      { ...PLACE, price: { kind: "limit", price: -1 } },
      { ...PLACE, price: { kind: "stop" } },
      { ...PLACE, quantity: 1.5 },
      { ...PLACE, quantity: 2 ** 32 },
      { ...PLACE, target: { broker: "other", brokerAccount: "5000000100" } },
      { ...PLACE, target: { broker: "kiwoom", brokerAccount: "no good" } },
      { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000abc" } },
    ]) {
      expect(parseAppPortMessage({ type: "order", id: 2, order: signed(command) }), JSON.stringify(command)).toEqual({ type: "unknown", id: 2 });
    }
    expect(parseAppPortMessage({ type: "order", id: 3, order: { ...signed(PLACE), idempotencyKey: "short" } })).toEqual({ type: "unknown", id: 3 });
    expect(parseAppPortMessage({ type: "order", id: 4, order: { ...signed(PLACE), signature: "x" } })).toEqual({ type: "unknown", id: 4 });
    expect(parseAppPortMessage({ type: "order", id: 5, order: { ...signed(PLACE), signedAtMs: 0 } })).toEqual({ type: "unknown", id: 5 });
  });

  test("정정은 지정가만 받고 취소는 수량을 생략할 수 있다", () => {
    const amend = { type: "amend", target: TARGET, symbol: "005930", originalOrderNo: "0000123", price: { kind: "limit", price: 70500 }, quantity: 2 };
    const cancel = { type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: "0000123" };
    expect(parseAppPortMessage({ type: "order", id: 1, order: signed(amend) })).toEqual({ type: "order", id: 1, order: signed(amend) });
    expect(parseAppPortMessage({ type: "order", id: 2, order: signed(cancel) })).toEqual({ type: "order", id: 2, order: signed(cancel) });
    expect(parseAppPortMessage({ type: "order", id: 3, order: signed({ ...cancel, quantity: 1 }) })?.type).toBe("order");
    expect(parseAppPortMessage({ type: "order", id: 4, order: signed({ ...cancel, originalOrderNo: "12 ab" }) })).toEqual({ type: "unknown", id: 4 });
    expect(parseAppPortMessage({ type: "order", id: 5, order: signed({ ...amend, originalOrderNo: undefined }) })).toEqual({ type: "unknown", id: 5 });
    expect(parseAppPortMessage({ type: "order", id: 6, order: signed({ ...cancel, originalOrderNo: "ord_12-AB" }), confirmHighValue: true })).toEqual({
      type: "order",
      id: 6,
      order: signed({ ...cancel, originalOrderNo: "ord_12-AB" }),
      confirmHighValue: true,
    });
    expect(parseAppPortMessage({ type: "order", id: 7, order: signed(cancel), confirmHighValue: "yes" })).toEqual({ type: "unknown", id: 7 });
  });

  test("들은 장부 버전은 모양이 맞을 때만 통과하고, 사용자 확정과 없어진 스위치 명령은 워커 입구가 받지 않는다", () => {
    const sw = { deviceKey: DEVICE, enabled: true, signedAtMs: 5, signature: SIGNATURE };
    expect(parseAppPortMessage({ type: "order_switch", id: 1, signed: sw })).toEqual({ type: "unknown", id: 1 });
    const resolution = { deviceKey: DEVICE, idempotencyKey: KEY, signedAtMs: 5, signature: SIGNATURE };
    expect(parseAppPortMessage({ type: "order_resolve", id: 3, resolution })).toEqual({ type: "unknown", id: 3 });
    expect(parseAppPortMessage({ type: "order_ledger_heard", version: 7 })).toEqual({ type: "order_ledger_heard", version: 7 });
    expect(parseAppPortMessage({ type: "order_ledger_heard", id: 4, version: 7 })).toEqual({ type: "order_ledger_heard", version: 7 });
    expect(parseAppPortMessage({ type: "order_ledger_heard", version: -1 })).toBeNull();
    expect(parseAppPortMessage({ type: "order_ledger_heard", version: "7" })).toBeNull();
  });

  test("시세 조회와 취소는 필드·범위를 검사하고 허용된 모양만 통과시킨다", () => {
    const valid = [
      { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500 },
      { type: "bars", symbol: "005930", venue: "combined", period: "D", before: null, limit: 500, regularHours: true },
      { type: "bars", symbol: "IDX:001", venue: null, period: "D", before: 1_700_000_000, limit: 100 },
      { type: "trades", symbol: "005930", venue: "krx", limit: 200, pages: 30, minAmount: 0 },
      { type: "order_book", symbol: "005930", venue: "nxt" },
      { type: "day_summary", symbol: "005930", venue: "combined" },
      { type: "krx_close", symbol: "005930" },
      { type: "fundamentals", symbol: "005930" },
      { type: "program_trades", symbol: "005930", pages: null },
      { type: "program_trades", symbol: "005930", pages: 3 },
      { type: "program_trades", symbol: "005930", pages: null, cursor: "20261109:a-B_1:NEXT:2" },
      { type: "foreign_holdings", symbol: "005930", from: "2026-11-01", to: "2026-11-09" },
      { type: "investor_net_shares", symbol: "005930", from: "2026-11-01", to: "2026-11-09" },
      { type: "investor_days", symbol: "005930", from: "2026-11-01", to: "2026-11-09", unit: "amount" },
      { type: "kiwoom_themes", periodDays: 5, venue: "combined" },
      { type: "kiwoom_theme_members", code: "101", periodDays: 5, venue: "combined" },
    ];
    for (const query of valid) {
      expect(parseAppPortMessage({ type: "market_query", id: 1, query: { ...query, extra: "drop" } })).toEqual({ type: "market_query", id: 1, query });
    }
    expect(parseAppPortMessage({ type: "market_query", id: 1, query: { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500, regularHours: false } })).toEqual({
      type: "market_query",
      id: 1,
      query: { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500 },
    });
    expect(parseAppPortMessage({ type: "market_query", id: 1, query: { type: "bars", symbol: "005930", venue: "krx", period: "1m", before: null, limit: 500, regularHours: true } })).toEqual({
      type: "market_query",
      id: 1,
      query: { type: "bars", symbol: "005930", venue: "krx", period: "1m", before: null, limit: 500, regularHours: true },
    });
    expect(parseAppPortMessage({ type: "market_query", id: 1, query: { type: "bars", symbol: "005930", venue: "nxt", period: "1m", before: null, limit: 500, regularHours: true } })).toEqual({
      type: "market_query",
      id: 1,
      query: { type: "bars", symbol: "005930", venue: "nxt", period: "1m", before: null, limit: 500 },
    });
    expect(parseAppPortMessage({ type: "market_query", id: 1, query: { type: "bars", symbol: "IDX:001", venue: null, period: "D", before: null, limit: 500, regularHours: true } })).toEqual({
      type: "market_query",
      id: 1,
      query: { type: "bars", symbol: "IDX:001", venue: null, period: "D", before: null, limit: 500 },
    });
    expect(parseAppPortMessage({ type: "market_query_cancel", id: 9 })).toEqual({ type: "market_query_cancel", id: 9 });
    expect(parseAppPortMessage({ type: "market_query_cancel" })).toBeNull();
    const invalid = [
      { type: "bars", symbol: "005930", venue: null, period: "1m", before: null, limit: 500 },
      { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500, regularHours: "1" },
      { type: "bars", symbol: "IDX:001", venue: "combined", period: "1m", before: null, limit: 500 },
      { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 1001 },
      { type: "trades", symbol: "IDX:001", venue: "combined", limit: 200, pages: 1, minAmount: 0 },
      { type: "trades", symbol: "005930", venue: "combined", limit: 501, pages: 1, minAmount: 0 },
      { type: "trades", symbol: "005930", venue: "combined", limit: 10, pages: 31, minAmount: 0 },
      { type: "trades", symbol: "005930", venue: "combined", limit: 10, pages: 1, minAmount: -1 },
      { type: "krx_close", symbol: "IDX:001" },
      { type: "program_trades", symbol: "005930", pages: 0 },
      { type: "program_trades", symbol: "005930", pages: null, cursor: "" },
      { type: "program_trades", symbol: "005930", pages: null, cursor: "k".repeat(341) },
      { type: "program_trades", symbol: "005930", pages: null, cursor: 7 },
      { type: "foreign_holdings", symbol: "005930", from: "2026-11-10", to: "2026-11-09" },
      { type: "foreign_holdings", symbol: "005930", from: "2026-02-30", to: "2026-03-01" },
      { type: "investor_days", symbol: "005930", from: "2026-11-01", to: "2026-11-09", unit: "won" },
      { type: "kiwoom_themes", periodDays: 0, venue: "combined" },
      { type: "kiwoom_theme_members", code: "BAD-CODE", periodDays: 1, venue: "combined" },
    ];
    for (const query of invalid) {
      expect(parseAppPortMessage({ type: "market_query", id: 2, query }), JSON.stringify(query)).toEqual({ type: "unknown", id: 2 });
    }
  });

  test("포트 프로토콜 메시지에는 앱키·시크릿·토큰 칸이 없다", () => {
    type SecretField = "appKey" | "appSecret" | "accessToken" | "approvalKey" | "tokens";
    type DeepKeys<T> = T extends readonly (infer U)[] ? DeepKeys<U> : T extends object ? keyof T | DeepKeys<T[keyof T]> : never;
    expectTypeOf<Extract<DeepKeys<ControlToWorker>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<DeepKeys<WorkerToControl>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<DeepKeys<AppToWorker>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<DeepKeys<WorkerToApp>, SecretField>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<AppToWorker["type"], "keys">>().toEqualTypeOf<never>();
  });
});
