import { describe, expect, test } from "vitest";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayReply } from "../api/generated/contract/GatewayReply";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import { ApiRequestError } from "../api/http";
import { BROKERS } from "../features/system-settings/brokers";
import type { EngineReply, EngineSink } from "../feed/enginePort";
import type { DeviceSigner } from "../feed/ticket";
import type { EngineOrderEvent } from "../vault/engine/types";
import { GatewayUnanswered } from "./client";
import { GatewayOrders, memoryCommands } from "./orders";
import { type EngineChannel, EngineCaller, EngineTransport, GATEWAY_ACCOUNTS_WAIT_MS, ORDER_WAIT_MS, QUERY_WAIT_MS, RoutedCaller, type TransportDeps } from "./transport";

const NOW = Date.parse("2026-12-01T10:00:00+09:00");
const KIWOOM = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const KIS = { broker: "kis", brokerAccount: "12345678-01" } as const;
const OTHER_KIWOOM = { broker: "kiwoom", brokerAccount: "5000000200" } as const;
const KEY = "order-key-0000000001";

const ok = (reply: GatewayReply): GatewayOutcome => ({ status: "ok", reply });
const err = (code: Extract<GatewayOutcome, { status: "err" }>["error"]["code"], manual = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired: manual } });

class FakeChannel implements EngineChannel {
  readonly requests: { id: number; message: Record<string, unknown> }[] = [];
  readonly answers: Record<string, unknown>[] = [];
  private readonly sinks = new Set<EngineSink>();
  private next = 1;
  usable = true;
  onRequest: (id: number, message: Record<string, unknown>) => void = () => undefined;

  request(message: Record<string, unknown>): number | null {
    if (!this.usable) return null;
    const id = this.next++;
    this.requests.push({ id, message });
    this.onRequest(id, message);
    return id;
  }

  answer(message: Record<string, unknown>): void {
    this.answers.push(message);
  }

  subscribe(sink: EngineSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  fromVault(reply: EngineReply): void {
    for (const sink of [...this.sinks]) sink.reply?.(reply);
  }
}

class FakeTimers {
  now = 0;
  readonly items: { at: number; run: () => void; live: boolean }[] = [];
  setTimer = (run: () => void, ms: number) => {
    const item = { at: this.now + ms, run, live: true };
    this.items.push(item);
    return item;
  };
  clearTimer = (handle: unknown) => {
    (handle as { live: boolean }).live = false;
  };
  advance(ms: number): void {
    this.now += ms;
    for (const item of this.items) {
      if (item.live && item.at <= this.now) {
        item.live = false;
        item.run();
      }
    }
  }
}

interface FetchCall {
  readonly input: string;
  readonly init: RequestInit | undefined;
}

function rig(fetchAnswer: (call: FetchCall) => { status: number; body: string } | "fail" = () => ({ status: 204, body: "" })) {
  const channel = new FakeChannel();
  const timers = new FakeTimers();
  const fetches: FetchCall[] = [];
  const deps: TransportDeps = {
    fetch: async (input, init) => {
      fetches.push({ input, init });
      const answer = fetchAnswer({ input, init });
      if (answer === "fail") throw new TypeError("network");
      return { status: answer.status, text: async () => answer.body };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  };
  const transport = new EngineTransport(channel, deps);
  return { channel, timers, fetches, transport };
}

const signedOrder = (target: BrokerAccountRef = KIWOOM, key = KEY): SignedOrder => ({
  deviceKey: "D".repeat(87),
  command: { type: "place", target, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 },
  idempotencyKey: key,
  signedAtMs: NOW,
  signature: "S".repeat(86),
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("엔진 전송: 요청과 답 짝짓기", () => {
  test("조회는 번호를 붙여 보내고 같은 번호의 답만 받는다", async () => {
    const { channel, transport } = rig();
    const pending = transport.query(KIWOOM, { type: "balance" });
    expect(channel.requests).toEqual([{ id: 1, message: { type: "engine_query", target: KIWOOM, query: { type: "balance" } } }]);
    channel.fromVault({ type: "engine_query_result", id: 99, outcome: err("unknown") });
    channel.fromVault({ type: "engine_order_result", id: 1, key: KEY, outcome: err("unknown") });
    let settled = false;
    void pending.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    channel.fromVault({ type: "engine_query_result", id: 1, outcome: ok({ type: "done" }) });
    expect(await pending).toEqual({ outcome: ok({ type: "done" }) });
  });

  test("주문 답은 엔진의 중립 문구를 함께 돌려준다", async () => {
    const { channel, transport } = rig();
    const pending = transport.order(signedOrder());
    expect(channel.requests[0]!.message).toEqual({ type: "engine_order", order: signedOrder() });
    channel.fromVault({ type: "engine_order_result", id: 1, key: KEY, outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" });
    expect(await pending).toEqual({ outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" });
  });

  test("스위치와 확정은 result·failed로 끝나고 실패 코드는 게이트웨이 오류로 옮긴다", async () => {
    const { channel, transport } = rig();
    const on = transport.orderSwitchTo({ deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" });
    const resolve = transport.resolve({ deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" });
    const off = transport.orderSwitchTo({ deviceKey: "D", enabled: false, signedAtMs: NOW, signature: "S" });
    channel.fromVault({ type: "result", id: 1, status: { keys: 1, brokers: [], connected: false } });
    channel.fromVault({ type: "result", id: 2, status: { keys: 1, brokers: [], connected: false } });
    channel.fromVault({ type: "failed", id: 3, code: "rejected", status: { keys: 1, brokers: [], connected: false } });
    expect(await on).toEqual({ outcome: ok({ type: "order_switch", enabled: true }) });
    expect(await resolve).toEqual({ outcome: ok({ type: "done" }) });
    expect(await off).toEqual({ outcome: err("broker_unavailable") });
    const notReady = transport.query(KIWOOM, { type: "fills" });
    channel.fromVault({ type: "failed", id: 4, code: "unsupported", status: { keys: 0, brokers: [], connected: false } });
    expect(await notReady).toEqual({ outcome: err("not_connected") });
  });

  test("조회는 15초 뒤 보내지 못한 것으로, 주문은 30초 뒤 보냈는지 모르는 것으로 던진다", async () => {
    const { timers, transport } = rig();
    const query = transport.query(KIWOOM, { type: "holdings" });
    const order = transport.order(signedOrder());
    const queryResult = query.catch((error: unknown) => error);
    const orderResult = order.catch((error: unknown) => error);
    timers.advance(QUERY_WAIT_MS);
    expect(await queryResult).toMatchObject({ name: "GatewayUnanswered", sent: false });
    timers.advance(ORDER_WAIT_MS - QUERY_WAIT_MS);
    const failure = await orderResult;
    expect(failure).toBeInstanceOf(GatewayUnanswered);
    expect((failure as GatewayUnanswered).sent).toBe(true);
  });

  test("늦게 온 답은 이미 던진 요청에 영향이 없고, 포트가 못 쓰면 보내지 못한 것으로 던진다", async () => {
    const { channel, timers, transport } = rig();
    const order = transport.order(signedOrder()).catch((error: unknown) => error);
    timers.advance(ORDER_WAIT_MS);
    await order;
    expect(() => channel.fromVault({ type: "engine_order_result", id: 1, key: KEY, outcome: ok({ type: "done" }) })).not.toThrow();
    channel.usable = false;
    await expect(transport.query(KIWOOM, { type: "balance" })).rejects.toMatchObject({ sent: false });
  });

  test("주문 사건은 구독자에게 나누고 마지막 스위치 값을 기억한다", () => {
    const { channel, transport } = rig();
    const seen: EngineOrderEvent[] = [];
    const stop = transport.onEvent((event) => seen.push(event));
    expect(transport.orderSwitch).toBeNull();
    channel.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: true } });
    channel.fromVault({ type: "engine_order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    channel.fromVault({ type: "engine_order_event", event: "oops" });
    expect(transport.orderSwitch).toBe(true);
    expect(seen.map((event) => event.type)).toEqual(["order_switch", "account"]);
    stop();
    channel.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: false } });
    expect(seen).toHaveLength(2);
    expect(transport.orderSwitch).toBe(false);
  });
});

describe("엔진 전송: 감사 중계", () => {
  const request = { order: signedOrder(), origin: "web" };

  test("네 갈래를 같은 출처 경로·메서드로 본문 그대로 부르고 답을 돌려준다", async () => {
    const { channel, fetches, transport } = rig(({ input }) => (input.endsWith("/intent") ? { status: 200, body: '{"state":"recorded"}' } : input.endsWith("/unresolved") ? { status: 200, body: '{"orders":[],"claimed":[]}' } : { status: 204, body: "" }));
    void transport;
    const switchBody = { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" };
    const resultBody = { idempotencyKey: KEY, result: { result: "refused", code: "unknown" } };
    channel.fromVault({ type: "engine_audit", id: 5, call: { kind: "intent", request } });
    channel.fromVault({ type: "engine_audit", id: 6, call: { kind: "result", request: resultBody } });
    channel.fromVault({ type: "engine_audit", id: 7, call: { kind: "switch", signed: switchBody } });
    channel.fromVault({ type: "engine_audit", id: 8, call: { kind: "unresolved" } });
    await flush();
    expect(fetches.map((call) => [call.input, call.init?.method, call.init?.body])).toEqual([
      ["/v1/orders/intent", "POST", JSON.stringify(request)],
      ["/v1/orders/result", "POST", JSON.stringify(resultBody)],
      ["/v1/orders/switch", "POST", JSON.stringify(switchBody)],
      ["/v1/orders/unresolved", "GET", undefined],
    ]);
    expect(fetches[0]!.init?.headers).toEqual({ "content-type": "application/json" });
    expect(fetches[3]!.init?.headers).toBeUndefined();
    expect(channel.answers).toEqual([
      { type: "engine_audit_reply", id: 5, status: 200, body: { state: "recorded" } },
      { type: "engine_audit_reply", id: 6, status: 204, body: null },
      { type: "engine_audit_reply", id: 7, status: 204, body: null },
      { type: "engine_audit_reply", id: 8, status: 200, body: { orders: [], claimed: [] } },
    ]);
  });

  test("네트워크 실패는 status 0이고, 본문이 JSON이 아니면 null이며, 모르는 종류와 번호 없는 요청은 무시한다", async () => {
    let mode: "fail" | "text" = "fail";
    const { channel, fetches } = rig(() => (mode === "fail" ? "fail" : { status: 502, body: "<html>bad</html>" }));
    channel.fromVault({ type: "engine_audit", id: 1, call: { kind: "unresolved" } });
    await flush();
    mode = "text";
    channel.fromVault({ type: "engine_audit", id: 2, call: { kind: "unresolved" } });
    await flush();
    channel.fromVault({ type: "engine_audit", id: 3, call: { kind: "wipe" } });
    channel.fromVault({ type: "engine_audit", call: { kind: "unresolved" } });
    await flush();
    expect(fetches).toHaveLength(2);
    expect(channel.answers).toEqual([
      { type: "engine_audit_reply", id: 1, status: 0, body: null },
      { type: "engine_audit_reply", id: 2, status: 502, body: null },
    ]);
  });
});

function engineRig(rows = [{ target: KIWOOM, label: "주계좌" }]) {
  const base = rig();
  const answers: Record<string, GatewayOutcome> = {};
  base.channel.onRequest = (id, message) => {
    const type = message.type as string;
    const queryType = type === "engine_query" ? (message.query as { type: string }).type : type;
    queueMicrotask(() => {
      if (type === "engine_query") base.channel.fromVault({ type: "engine_query_result", id, outcome: answers[queryType] ?? err("unknown") });
      else if (type === "engine_order") base.channel.fromVault({ type: "engine_order_result", id, key: KEY, outcome: answers.order ?? err("unknown") });
      else base.channel.fromVault({ type: "result", id, status: { keys: 1, brokers: [], connected: false } });
    });
  };
  const caller = new EngineCaller(base.transport, { rows: () => rows, now: () => NOW });
  return { ...base, caller, answers };
}

describe("엔진 호출기", () => {
  test("조회 네 가지와 주문 가능 금액은 엔진 조회로 바꾼다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.balance = ok({ type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } });
    answers.buying_power = ok({ type: "buying_power", power: { cashWon: 1_000_000, cashQuantity: 14, depositWon: 1_000_000, unpaidWon: 0 } });
    for (const type of ["balance", "holdings", "open_orders", "fills"] as const) await caller.call({ type, target: KIWOOM });
    const power = await caller.call({ type: "buying_power", target: KIWOOM, symbol: "005930", price: 71_000 });
    expect(power).toEqual(answers.buying_power);
    expect(channel.requests.map((request) => request.message.query)).toEqual([{ type: "balance" }, { type: "holdings" }, { type: "open_orders" }, { type: "fills" }, { type: "buying_power", symbol: "005930", price: 71_000 }]);
    expect(channel.requests.every((request) => (request.message.target as typeof KIWOOM).brokerAccount === "5000000100")).toBe(true);
  });

  test("주문은 현금 전용 표시를 버리고 서명 주문만 엔진에 보내며, 중립 문구는 한 번만 꺼낸다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.order = err("business_rejected");
    const order = signedOrder();
    await caller.call({ type: "order", order, cashOnly: true });
    expect(channel.requests[0]!.message).toEqual({ type: "engine_order", order });
    expect(caller.takeNote(KEY)).toBeUndefined();
    channel.onRequest = (id) => queueMicrotask(() => channel.fromVault({ type: "engine_order_result", id, key: KEY, outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" }));
    await caller.call({ type: "order", order, cashOnly: false });
    expect(caller.takeNote(KEY)).toBe("주문할 수 없는 종목입니다");
    expect(caller.takeNote(KEY)).toBeUndefined();
  });

  test("스위치와 확정은 엔진 명령으로 바꾼다", async () => {
    const { caller, channel } = engineRig();
    const switched = await caller.call({ type: "order_switch", switch: { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" } });
    const resolved = await caller.call({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" } });
    expect(switched).toEqual(ok({ type: "order_switch", enabled: true }));
    expect(resolved).toEqual(ok({ type: "done" }));
    expect(channel.requests.map((request) => request.message.type)).toEqual(["engine_order_switch", "engine_order_resolve"]);
  });

  test("기간 체결은 오늘이 들어 있을 때만 오늘 체결로 답하고 그 밖은 지원하지 않는다", async () => {
    const { caller, answers, channel } = engineRig();
    const fill = { orderNo: "0000123", symbol: "005930", side: "buy", quantity: 3, price: 71_500, filledAtMs: NOW, venue: "krx" } as const;
    answers.fills = ok({ type: "fills", items: [fill] });
    expect(await caller.call({ type: "fills_range", target: KIWOOM, from: "20261201", to: "20261201" })).toEqual(ok({ type: "fills_range", days: [{ day: "20261201", items: [fill] }] }));
    expect(await caller.call({ type: "fills_range", target: KIWOOM, from: "20261101", to: "20261201" })).toEqual(ok({ type: "fills_range", days: [{ day: "20261201", items: [fill] }] }));
    expect(await caller.call({ type: "fills_range", target: KIWOOM, from: "20261101", to: "20261130" })).toEqual(err("unsupported"));
    expect(await caller.call({ type: "fills_range", target: KIWOOM, from: "20261202", to: "20261203" })).toEqual(err("unsupported"));
    expect(channel.requests).toHaveLength(2);
  });

  test("계좌 목록은 열쇠가 아는 계좌와 기능 집합이고, 구독 호출은 보낼 것이 없으며, 엔진에 없는 호출은 지원하지 않는다", async () => {
    const { caller, channel } = engineRig([{ target: KIWOOM, label: "주계좌" }]);
    expect(await caller.call({ type: "accounts" })).toEqual(ok({ type: "accounts", items: [{ target: KIWOOM, label: "주계좌", capabilities: BROKERS.kiwoom.trading }], orderSwitch: false }));
    expect(await caller.call({ type: "watch_account", target: KIWOOM })).toEqual(ok({ type: "done" }));
    expect(await caller.call({ type: "unwatch_account", target: KIWOOM })).toEqual(ok({ type: "done" }));
    for (const call of [{ type: "lease", until: { type: "forever" } }, { type: "bars", symbol: "005930", venue: "combined", period: "1m", cursor: null }, { type: "detach" }] as unknown as GatewayCall[]) expect(await caller.call(call)).toEqual(err("unsupported"));
    expect(channel.requests).toHaveLength(0);
  });

  test("계좌 사건은 그 계좌를 보는 구독자만 깨운다", () => {
    const { caller, channel } = engineRig();
    let mine = 0;
    let other = 0;
    caller.watch(KIWOOM, () => mine++);
    caller.watch(OTHER_KIWOOM, () => other++);
    channel.fromVault({ type: "engine_order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    channel.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: true } });
    expect([mine, other]).toEqual([1, 0]);
  });
});

function routedRig(options: { direct?: boolean; rows?: { target: typeof KIWOOM; label: string }[]; engine?: boolean } = {}) {
  const e = engineRig(options.rows ?? [{ target: KIWOOM, label: "주계좌" }]);
  const gatewayCalls: GatewayCall[] = [];
  let gatewayAnswer: (call: GatewayCall) => GatewayOutcome | Promise<GatewayOutcome> = () => err("not_connected");
  const routed = new RoutedCaller(
    { call: async (call) => (gatewayCalls.push(call), gatewayAnswer(call)) },
    { engine: () => (options.engine === false ? null : e.caller), directOn: () => options.direct ?? true, setTimer: e.timers.setTimer, clearTimer: e.timers.clearTimer },
  );
  return { ...e, routed, gatewayCalls, setGateway: (answer: typeof gatewayAnswer) => (gatewayAnswer = answer) };
}

const GATEWAY_ACCOUNTS: GatewayReply = {
  type: "accounts",
  items: [
    { target: OTHER_KIWOOM, label: "게이트웨이 키움", capabilities: BROKERS.kiwoom.trading },
    { target: KIS, label: "한투", capabilities: BROKERS.kis.trading },
    { target: KIWOOM, label: "중복", capabilities: BROKERS.kiwoom.trading },
  ],
  orderSwitch: true,
};

describe("계좌별 호출기", () => {
  test("엔진이 아는 계좌는 엔진으로, 모르는 계좌는 게이트웨이로 보낸다", async () => {
    const { routed, gatewayCalls, channel, answers, setGateway } = routedRig();
    answers.balance = ok({ type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } });
    setGateway(() => ok({ type: "holdings", items: [] }));
    await routed.call({ type: "balance", target: KIWOOM });
    await routed.call({ type: "holdings", target: OTHER_KIWOOM });
    expect(channel.requests.map((request) => (request.message.query as { type: string }).type)).toEqual(["balance"]);
    expect(gatewayCalls).toEqual([{ type: "holdings", target: OTHER_KIWOOM }]);
  });

  test("앱 전용 계좌는 어느 통로로도 보내지 않고 지원하지 않는다고 답한다", async () => {
    const { routed, gatewayCalls, channel } = routedRig();
    const outcomes = [
      await routed.call({ type: "balance", target: KIS }),
      await routed.call({ type: "order", order: signedOrder(KIS), cashOnly: true }),
      await routed.call({ type: "buying_power", target: KIS, symbol: "005930", price: 71_000 }),
    ];
    expect(outcomes).toEqual([err("unsupported"), err("unsupported"), err("unsupported")]);
    expect(gatewayCalls).toEqual([]);
    expect(channel.requests).toEqual([]);
  });

  test("직결이 꺼져 있으면 모든 호출이 지금처럼 게이트웨이로 간다", async () => {
    const { routed, gatewayCalls, channel, setGateway } = routedRig({ direct: false });
    setGateway(() => ok({ type: "done" }));
    const calls: GatewayCall[] = [
      { type: "balance", target: KIWOOM },
      { type: "balance", target: KIS },
      { type: "order", order: signedOrder(), cashOnly: true },
      { type: "order_switch", switch: { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" } },
      { type: "accounts" },
    ];
    for (const call of calls) await routed.call(call);
    expect(gatewayCalls).toEqual(calls);
    expect(channel.requests).toEqual([]);
  });

  test("확정 호출은 그 주문을 보낸 통로로 가고, 모르는 주문은 엔진 계좌가 있으면 엔진으로 간다", async () => {
    const { routed, gatewayCalls, channel, setGateway } = routedRig();
    setGateway(() => ok({ type: "done" }));
    await routed.call({ type: "order", order: signedOrder(KIWOOM, "order-key-engine-00001"), cashOnly: true });
    await routed.call({ type: "order", order: signedOrder(OTHER_KIWOOM, "order-key-gateway-0001"), cashOnly: true });
    const resolution = (idempotencyKey: string) => ({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey, signedAtMs: NOW, signature: "S" } }) as const;
    await routed.call(resolution("order-key-engine-00001"));
    await routed.call(resolution("order-key-gateway-0001"));
    await routed.call(resolution("order-key-unknown-0001"));
    expect(channel.requests.map((request) => request.message.type)).toEqual(["engine_order", "engine_order_resolve", "engine_order_resolve"]);
    expect(gatewayCalls.map((call) => call.type)).toEqual(["order", "resolve_order"]);
  });

  test("주문 스위치는 직결이 켜지면 엔진으로만 가고, 엔진이 없으면 연결 안 됨으로 답한다", async () => {
    const withEngine = routedRig();
    const switchCall = { type: "order_switch", switch: { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" } } as const;
    expect(await withEngine.routed.call(switchCall)).toEqual(ok({ type: "order_switch", enabled: true }));
    expect(withEngine.gatewayCalls).toEqual([]);
    const without = routedRig({ engine: false });
    expect(await without.routed.call(switchCall)).toEqual(err("not_connected"));
    expect(without.gatewayCalls).toEqual([]);
  });

  test("계좌 목록은 엔진 계좌를 앞에 두고 게이트웨이 계좌와 합치되 같은 계좌는 엔진 쪽을 두며 앱 전용 계좌도 남긴다", async () => {
    const { routed, channel, setGateway } = routedRig();
    setGateway(() => ok(GATEWAY_ACCOUNTS));
    channel.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: true } });
    const outcome = await routed.call({ type: "accounts" });
    expect(outcome).toEqual(
      ok({
        type: "accounts",
        items: [
          { target: KIWOOM, label: "주계좌", capabilities: BROKERS.kiwoom.trading },
          { target: OTHER_KIWOOM, label: "게이트웨이 키움", capabilities: BROKERS.kiwoom.trading },
          { target: KIS, label: "한투", capabilities: BROKERS.kis.trading },
        ],
        orderSwitch: true,
      }),
    );
  });

  test("게이트웨이가 3초 안에 답하지 않거나 거절해도 엔진 계좌 목록은 그대로 나온다", async () => {
    const hung = routedRig();
    hung.setGateway(() => new Promise<GatewayOutcome>(() => undefined));
    const pending = hung.routed.call({ type: "accounts" });
    await flush();
    hung.timers.advance(GATEWAY_ACCOUNTS_WAIT_MS);
    const outcome = await pending;
    expect(outcome.status === "ok" && outcome.reply.type === "accounts" ? outcome.reply.items.map((item) => item.target) : null).toEqual([KIWOOM]);
    const refused = routedRig();
    refused.setGateway(() => err("not_connected"));
    const second = await refused.routed.call({ type: "accounts" });
    expect(second.status === "ok" && second.reply.type === "accounts" ? second.reply.items : null).toHaveLength(1);
  });

  test("엔진 계좌가 없으면 게이트웨이 계좌 목록과 오류를 그대로 돌려주고 주문 스위치만 엔진 값으로 바꾼다", async () => {
    const { routed, setGateway } = routedRig({ rows: [] });
    setGateway(() => ok(GATEWAY_ACCOUNTS));
    const outcome = await routed.call({ type: "accounts" });
    expect(outcome).toEqual(ok({ ...GATEWAY_ACCOUNTS, orderSwitch: false } as GatewayReply));
    setGateway(() => err("not_connected"));
    expect(await routed.call({ type: "accounts" })).toEqual(err("not_connected"));
  });
});

const signer: DeviceSigner = { publicKey: async () => new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64).fill(1) };

describe("엔진 호출기를 주문 어댑터에 꽂기", () => {
  function adapter() {
    const r = routedRig();
    const orders = new GatewayOrders({ gateway: r.routed, commands: memoryCommands(), signer, now: () => NOW, nameOf: async (code) => code });
    return { ...r, orders };
  }
  const place = { account: "kiwoom:5000000100", commandId: "cmd-00000000-0000-0000-0000-000000000001", code: "005930", side: "buy", quantity: 3, price: 71_500, venue: "combined", confirmHighValue: false } as const;

  test("상태·잔고·미체결·주문 가능 수량·주문이 엔진 답으로 끝까지 돈다", async () => {
    const { orders, answers, gatewayCalls, channel } = adapter();
    answers.holdings = ok({ type: "holdings", items: [{ symbol: "005930", quantity: 10, sellableQuantity: 10, averagePrice: 70_000, currentPrice: 71_000, evaluationWon: 710_000, profitWon: 10_000, credit: false }] });
    answers.balance = ok({ type: "balance", balance: { purchaseWon: 700_000, evaluationWon: 710_000, profitWon: 10_000 } });
    answers.open_orders = ok({ type: "open_orders", items: [] });
    answers.buying_power = ok({ type: "buying_power", power: { cashWon: 710_000, cashQuantity: 10, depositWon: 710_000, unpaidWon: 0 } });
    answers.order = ok({ type: "order_accepted", orderNo: "0000777", duplicate: false });
    const status = await orders.status();
    expect(status.accounts.map((account) => [account.keyId, account.alias, account.accountTail])).toEqual([["kiwoom:5000000100", "주계좌", "00"]]);
    const balance = await orders.balance("kiwoom:5000000100");
    expect(balance.holdings.map((holding) => [holding.code, holding.quantity])).toEqual([["005930", 10]]);
    expect((await orders.openOrders("kiwoom:5000000100")).orders).toEqual([]);
    expect((await orders.orderable("kiwoom:5000000100", "005930", "buy", 71_000)).cashQuantity).toBe(10);
    expect(await orders.place(place)).toMatchObject({ state: "accepted", orderNo: "0000777" });
    expect(channel.requests.filter((request) => request.message.type === "engine_order")).toHaveLength(1);
    expect(gatewayCalls.map((call) => call.type)).toEqual(["accounts"]);
  });

  test("응답이 오지 않은 주문은 unknown으로 남고 엔진 미체결 조회로 정리한 뒤에야 다시 주문한다", async () => {
    const { orders, answers, timers, channel } = adapter();
    await orders.status();
    channel.onRequest = () => undefined;
    const lost = orders.place(place);
    await flush();
    timers.advance(ORDER_WAIT_MS);
    await expect(lost).rejects.toBeInstanceOf(ApiRequestError);
    expect((await orders.commands("kiwoom:5000000100")).commands.map((command) => command.state)).toEqual(["unknown"]);
    answers.open_orders = ok({ type: "open_orders", items: [] });
    answers.order = ok({ type: "order_accepted", orderNo: "0000778", duplicate: false });
    channel.onRequest = (id, message) => {
      queueMicrotask(() => {
        if (message.type === "engine_query") channel.fromVault({ type: "engine_query_result", id, outcome: answers.open_orders! });
        else channel.fromVault({ type: "engine_order_result", id, key: KEY, outcome: answers.order! });
      });
    };
    expect((await orders.reconcile("kiwoom:5000000100")).cleared).toBe(1);
    expect(await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-000000000002" })).toMatchObject({ state: "accepted" });
  });
});
