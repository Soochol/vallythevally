import { describe, expect, test } from "vitest";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayReply } from "../api/generated/contract/GatewayReply";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import { ApiRequestError } from "../api/http";
import { BROKERS } from "../lib/brokers";
import type { EngineReply, EngineSink } from "../feed/enginePort";
import type { DeviceSigner } from "../feed/ticket";
import type { DeskEvent } from "../vault/engine/types";
import { OrderUnanswered } from "./unanswered";
import { DirectOrders, memoryCommands } from "./orders";
import { DirectCaller, type EngineAccountRow, type EngineChannel, EngineCaller, EngineTransport, ORDER_WAIT_MS, type TransportDeps } from "./transport";
import { QUERY_WAIT_MS } from "../vault/accountQuery";

const NOW = Date.parse("2026-12-01T10:00:00+09:00");
const KIWOOM = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const KIS = { broker: "kis", brokerAccount: "12345678-01" } as const;
const OTHER_KIWOOM = { broker: "kiwoom", brokerAccount: "5000000200" } as const;
const KEY = "order-key-0000000001";

const ok = (reply: GatewayReply): GatewayOutcome => ({ status: "ok", reply });
const err = (code: Extract<GatewayOutcome, { status: "err" }>["error"]["code"], manual = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired: manual } });

class FakeChannel implements EngineChannel {
  readonly requests: { id: number; message: Record<string, unknown> }[] = [];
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

function rig() {
  const channel = new FakeChannel();
  const timers = new FakeTimers();
  const deps: TransportDeps = {
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  };
  const transport = new EngineTransport(channel, deps);
  return { channel, timers, transport };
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
    expect(channel.requests).toEqual([{ id: 1, message: { type: "query", target: KIWOOM, query: { type: "balance" } } }]);
    channel.fromVault({ type: "query_result", id: 99, outcome: err("unknown") });
    channel.fromVault({ type: "order_result", id: 1, key: KEY, outcome: err("unknown") });
    let settled = false;
    void pending.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    channel.fromVault({ type: "query_result", id: 1, outcome: ok({ type: "done" }) });
    expect(await pending).toEqual({ outcome: ok({ type: "done" }) });
  });

  test("주문 답은 엔진의 중립 문구를 함께 돌려준다", async () => {
    const { channel, transport } = rig();
    const pending = transport.order(signedOrder());
    expect(channel.requests[0]!.message).toEqual({ type: "order", order: signedOrder() });
    expect("tClick" in channel.requests[0]!.message).toBe(false);
    channel.fromVault({ type: "order_result", id: 1, key: KEY, outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" });
    expect(await pending).toEqual({ outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" });
  });

  test("실패 답의 코드는 게이트웨이 오류로 옮기고, 들은 장부 버전은 워커에 숫자만 넘긴다", async () => {
    const { channel, transport } = rig();
    const refused = transport.query(KIWOOM, { type: "balance" });
    channel.fromVault({ type: "failed", id: 1, code: "rejected" });
    expect(await refused).toEqual({ outcome: err("broker_unavailable") });
    transport.heard(7);
    expect(channel.requests[1]!.message).toEqual({ type: "order_ledger_heard", version: 7 });
    const notReady = transport.query(KIWOOM, { type: "fills" });
    channel.fromVault({ type: "failed", id: 3, code: "unsupported" });
    expect(await notReady).toEqual({ outcome: err("not_connected") });
  });

  test("조회는 15초 뒤 보내지 못한 것으로, 주문은 30초 뒤 보냈는지 모르는 것으로 던진다", async () => {
    const { timers, transport } = rig();
    const query = transport.query(KIWOOM, { type: "holdings" });
    const order = transport.order(signedOrder());
    const queryResult = query.catch((error: unknown) => error);
    const orderResult = order.catch((error: unknown) => error);
    timers.advance(QUERY_WAIT_MS);
    expect(await queryResult).toMatchObject({ name: "OrderUnanswered", sent: false });
    timers.advance(ORDER_WAIT_MS - QUERY_WAIT_MS);
    const failure = await orderResult;
    expect(failure).toBeInstanceOf(OrderUnanswered);
    expect((failure as OrderUnanswered).sent).toBe(true);
  });

  test("늦게 온 답은 이미 던진 요청에 영향이 없고 탭에 줄을 만들지 않으며, 포트가 못 쓰면 보내지 못한 것으로 던진다", async () => {
    const { channel, timers, transport } = rig();
    const seen: DeskEvent[] = [];
    transport.onEvent((event) => seen.push(event));
    const order = transport.order(signedOrder()).catch((error: unknown) => error);
    timers.advance(ORDER_WAIT_MS);
    await order;
    const accepted = ok({ type: "order_accepted", orderNo: "0000321", duplicate: false });
    expect(() => channel.fromVault({ type: "order_result", id: 1, key: KEY, outcome: accepted })).not.toThrow();
    expect(seen).toEqual([]);
    channel.usable = false;
    await expect(transport.query(KIWOOM, { type: "balance" })).rejects.toMatchObject({ sent: false });
  });

  test("거두기는 주문과 같은 길로 순서대로 간다, 길이 없으면 아무 일도 없다", () => {
    const { channel, transport } = rig();
    const caller = new DirectCaller({ engine: () => new EngineCaller(transport, { rows: () => [] }) });
    caller.withdraw(KEY);
    expect(channel.requests.map((request) => request.message)).toEqual([{ type: "order_withdraw", key: KEY }]);
    expect(() => new DirectCaller({ engine: () => null }).withdraw(KEY)).not.toThrow();
    channel.usable = false;
    expect(() => caller.withdraw(KEY)).not.toThrow();
    expect(channel.requests).toHaveLength(1);
  });

  test("계좌 사건 상세를 지켜보는 쪽에 넘기고 다른 계좌 것은 안 넘긴다", () => {
    const { channel, transport } = rig();
    const seen: unknown[] = [];
    new EngineCaller(transport, { rows: () => [] }).watch(KIWOOM, (update) => seen.push(update));
    const update = { type: "order_changed", order: { orderNo: "0000321", symbol: "005930", side: "buy", price: { kind: "limit", price: 70_000 }, quantity: 3, remainingQuantity: 1, state: "filled" } } as const;
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update } });
    channel.fromVault({ type: "order_event", event: { type: "account", target: OTHER_KIWOOM, update } });
    expect(seen).toEqual([update]);
  });

  test("주문 사건은 구독자에게 나눈다", () => {
    const { channel, transport } = rig();
    const seen: DeskEvent[] = [];
    const stop = transport.onEvent((event) => seen.push(event));
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    channel.fromVault({ type: "order_event", event: "oops" });
    expect(seen.map((event) => event.type)).toEqual(["account"]);
    stop();
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    expect(seen).toHaveLength(1);
  });
});

function engineRig(rows: readonly EngineAccountRow[] = [{ target: KIWOOM, label: "주계좌" }]) {
  const base = rig();
  const answers: Record<string, GatewayOutcome> = {};
  base.channel.onRequest = (id, message) => {
    const type = message.type as string;
    const queryType = type === "query" ? (message.query as { type: string }).type : type;
    queueMicrotask(() => {
      if (type === "query") base.channel.fromVault({ type: "query_result", id, outcome: answers[queryType] ?? err("unknown") });
      else if (type === "order") base.channel.fromVault({ type: "order_result", id, key: KEY, outcome: answers.order ?? err("unknown") });
      else base.channel.fromVault({ type: "done", id });
    });
  };
  const caller = new EngineCaller(base.transport, { rows: () => rows });
  return { ...base, caller, answers };
}

describe("엔진 호출기", () => {
  test("조회 네 가지와 현금·신용 주문 가능 금액은 엔진 조회로 바꾸고 조회 거절 문구는 한 번만 꺼낸다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.balance = ok({ type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } });
    answers.buying_power = ok({ type: "buying_power", power: { cashWon: 1_000_000, cashQuantity: 14, depositWon: 1_000_000, unpaidWon: 0 } });
    answers.credit_buying_power = ok({ type: "credit_buying_power", power: { eligible: true, amountWon: 2_000_000, quantity: 28, depositRateCenti: 4500 } });
    for (const type of ["balance", "holdings", "open_orders", "fills"] as const) await caller.call({ type, target: KIWOOM });
    const power = await caller.call({ type: "buying_power", target: KIWOOM, symbol: "005930", price: 71_000 });
    const credit = await caller.call({ type: "credit_buying_power", target: KIWOOM, symbol: "005930", price: 71_000 });
    expect(power).toEqual(answers.buying_power);
    expect(credit).toEqual(answers.credit_buying_power);
    expect(channel.requests.map((request) => request.message.query)).toEqual([
      { type: "balance" },
      { type: "holdings" },
      { type: "open_orders" },
      { type: "fills" },
      { type: "buying_power", symbol: "005930", price: 71_000 },
      { type: "credit_buying_power", symbol: "005930", price: 71_000 },
    ]);
    expect(channel.requests.every((request) => (request.message.target as typeof KIWOOM).brokerAccount === "5000000100")).toBe(true);

    channel.onRequest = (id) => queueMicrotask(() => channel.fromVault({ type: "query_result", id, outcome: err("business_rejected"), text: "신용 약정 없음" }));
    expect(await caller.call({ type: "credit_buying_power", target: KIWOOM, symbol: "005930", price: 71_000 })).toEqual(err("business_rejected"));
    expect(caller.takeQueryNote("kiwoom:5000000100|credit_buying_power")).toBe("신용 약정 없음");
    expect(caller.takeQueryNote("kiwoom:5000000100|credit_buying_power")).toBeUndefined();
  });

  test("주문은 서명 주문만 엔진에 보내며, 중립 문구는 한 번만 꺼낸다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.order = err("business_rejected");
    const order = signedOrder();
    await caller.call({ type: "order", order });
    expect(channel.requests[0]!.message).toEqual({ type: "order", order });
    expect(caller.takeNote(KEY)).toBeUndefined();
    channel.onRequest = (id) => queueMicrotask(() => channel.fromVault({ type: "order_result", id, key: KEY, outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" }));
    await caller.call({ type: "order", order });
    expect(caller.takeNote(KEY)).toBe("주문할 수 없는 종목입니다");
    expect(caller.takeNote(KEY)).toBeUndefined();
  });

  test("사용자 확정은 엔진을 거치지 않는다 (F63)", async () => {
    const { caller, channel } = engineRig();
    const resolved = await caller.call({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" } });
    expect(resolved).toEqual(err("unsupported"));
    expect(channel.requests).toHaveLength(0);
  });

  test("기간 체결은 받은 구간을 나누지 않고 엔진 조회 하나로 바꿔 답을 그대로 돌려준다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.fills_range = ok({ type: "fills_range", days: [], unserved: { type: "served_from", day: "20260903" } });
    expect(await caller.call({ type: "fills_range", target: KIWOOM, from: "20261123", to: "20261201" })).toEqual(answers.fills_range);
    expect(channel.requests.map((request) => request.message.query)).toEqual([{ type: "fills_range", from: "20261123", to: "20261201" }]);
  });

  test("주문 내역은 하루를 엔진 조회 하나로 바꿔 답을 그대로 돌려준다", async () => {
    const { caller, channel, answers } = engineRig();
    answers.order_events = ok({ type: "order_events", day: "20261130", items: [{ orderNo: "0000101", symbol: "328130", side: "buy", atMs: 1, change: { type: "placed", price: 50_000, quantity: 10 } }] });
    expect(await caller.call({ type: "order_events", target: KIWOOM, day: "20261130" })).toEqual(answers.order_events);
    expect(channel.requests.map((request) => request.message.query)).toEqual([{ type: "order_events", day: "20261130" }]);
  });

  test("계좌 목록은 열쇠가 아는 계좌와 기능 집합이고, 구독 호출은 보낼 것이 없으며, 엔진에 없는 호출은 지원하지 않는다", async () => {
    const { caller, channel } = engineRig([{ target: KIWOOM, label: "주계좌" }]);
    expect(await caller.call({ type: "accounts" })).toEqual(ok({ type: "accounts", items: [{ target: KIWOOM, label: "주계좌", capabilities: BROKERS.kiwoom.trading }], orderSwitch: true }));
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
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    expect([mine, other]).toEqual([1, 0]);
  });
});

const signer: DeviceSigner = { publicKey: async () => new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64).fill(1) };

describe("엔진 호출기를 주문 어댑터에 꽂기", () => {
  function adapter() {
    const r = engineRig();
    const orders = new DirectOrders({ gateway: new DirectCaller({ engine: () => r.caller }), commands: memoryCommands(), signer, now: () => NOW, nameOf: async (code) => code });
    return { ...r, orders };
  }
  const place = { account: "kiwoom:5000000100", commandId: "cmd-00000000-0000-0000-0000-000000000001", code: "005930", side: "buy", quantity: 3, price: 71_500, venue: "combined", confirmHighValue: false } as const;

  test("상태·잔고·미체결·주문 가능 수량·주문이 엔진 답으로 끝까지 돈다", async () => {
    const { orders, answers, channel } = adapter();
    answers.holdings = ok({ type: "holdings", items: [{ symbol: "005930", quantity: 10, sellableQuantity: 10, averagePrice: 70_000, currentPrice: 71_000, evaluationWon: 710_000, profitWon: 10_000, credit: false }] });
    answers.balance = ok({ type: "balance", balance: { purchaseWon: 700_000, evaluationWon: 710_000, profitWon: 10_000 } });
    answers.open_orders = ok({ type: "open_orders", items: [] });
    answers.buying_power = ok({ type: "buying_power", power: { cashWon: 710_000, cashQuantity: 10, depositWon: 710_000, unpaidWon: 0 } });
    answers.order = ok({ type: "order_accepted", orderNo: "0000777", duplicate: false });
    const status = await orders.status();
    expect(status.accounts.map((account) => [account.keyId, account.alias, account.accountTail])).toEqual([["kiwoom:5000000100", "주계좌", "01"]]);
    const balance = await orders.balance("kiwoom:5000000100");
    expect(balance.holdings.map((holding) => [holding.code, holding.quantity])).toEqual([["005930", 10]]);
    expect((await orders.openOrders("kiwoom:5000000100")).orders).toEqual([]);
    expect((await orders.orderable("kiwoom:5000000100", "005930", "buy", 71_000)).cashQuantity).toBe(10);
    expect(await orders.place(place)).toMatchObject({ state: "accepted", orderNo: "0000777" });
    expect(channel.requests.filter((request) => request.message.type === "order")).toHaveLength(1);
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
        if (message.type === "query") channel.fromVault({ type: "query_result", id, outcome: answers.open_orders! });
        else channel.fromVault({ type: "order_result", id, key: KEY, outcome: answers.order! });
      });
    };
    expect((await orders.reconcile("kiwoom:5000000100")).cleared).toBe(1);
    expect(await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-000000000002" })).toMatchObject({ state: "accepted" });
  });
});

describe("직결 전용 호출기(DirectCaller): 게이트웨이 폴백 없음", () => {
  test("증권사 배치 × 엔진 상태 표대로 분기하며 게이트웨이에 기대지 않는다", async () => {
    const readyRig = engineRig();
    readyRig.answers.balance = ok({ type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } });
    readyRig.answers.order = ok({ type: "order_accepted", orderNo: "0000100", duplicate: false });
    let ready = true;
    const direct = new DirectCaller({
      engine: () => readyRig.caller,
      engineReady: () => ready,
      appOnlyRows: () => [{ target: KIS, label: "한투 보조" }],
    });

    expect(await direct.call({ type: "balance", target: KIWOOM })).toEqual(readyRig.answers.balance);
    expect(await direct.call({ type: "order", order: signedOrder(KIWOOM) })).toEqual(readyRig.answers.order);
    expect(await direct.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
    expect(await direct.call({ type: "order", order: signedOrder(KIS) })).toEqual(err("unsupported"));
    for (const call of [
      { type: "lease", until: { type: "forever" } },
      { type: "bars", symbol: "005930", venue: "combined", period: "1m", cursor: null },
      { type: "detach" },
    ] as unknown as GatewayCall[]) {
      expect(await direct.call(call)).toEqual(err("unsupported"));
    }

    ready = false;
    expect(await direct.call({ type: "balance", target: KIWOOM })).toEqual(err("not_connected"));
    expect(await direct.call({ type: "order", order: signedOrder(KIWOOM) })).toEqual(err("not_connected"));
    expect(await direct.call({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" } })).toEqual(err("unsupported"));
    expect(await direct.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));

    const withoutEngine = new DirectCaller({ engine: () => null, appOnlyRows: () => [{ target: KIS, label: "한투 보조" }] });
    expect(await withoutEngine.call({ type: "balance", target: KIWOOM })).toEqual(err("not_connected"));
    expect(await withoutEngine.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
  });

  test("계좌 목록은 대기 없이 엔진 계좌와 앱 전용 계좌를 합쳐 즉시 돌려준다", async () => {
    const r = engineRig([{ target: KIWOOM, label: "주계좌" }]);
    const direct = new DirectCaller({
      engine: () => r.caller,
      engineReady: () => true,
      appOnlyRows: () => [
        { target: KIS, label: "한투 보조" },
        { target: OTHER_KIWOOM, label: "무시되는 직결" },
      ],
    });
    expect(await direct.call({ type: "accounts" })).toEqual(
      ok({
        type: "accounts",
        items: [
          { target: KIWOOM, label: "주계좌", capabilities: BROKERS.kiwoom.trading },
          { target: KIS, label: "한투 보조", capabilities: BROKERS.kis.trading },
        ],
        orderSwitch: true,
      }),
    );
    expect(r.timers.items).toHaveLength(0);
  });

  test("앱 안에서는 다리가 준비된 한투 계좌의 조회·주문을 엔진으로 보내고, 다리가 없어 앱 전용 목록에만 남으면 unsupported로 거절한다", async () => {
    const hadWindow = "window" in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: {} }, configurable: true, writable: true });
    try {
      const appRig = engineRig([
        { target: KIWOOM, label: "키움" },
        { target: KIS, label: "한투" },
      ]);
      appRig.answers.balance = ok({ type: "balance", balance: { purchaseWon: 100, evaluationWon: 120, profitWon: 20 } });
      appRig.answers.order = ok({ type: "order_accepted", orderNo: "KIS-001", duplicate: false });
      const withBridge = new DirectCaller({
        engine: () => appRig.caller,
        engineReady: () => true,
        appOnlyRows: () => [],
      });
      expect(await withBridge.call({ type: "balance", target: KIS })).toEqual(appRig.answers.balance);
      expect(await withBridge.call({ type: "order", order: signedOrder(KIS) })).toEqual(appRig.answers.order);

      const noBridgeRig = engineRig([{ target: KIWOOM, label: "키움" }]);
      const withoutBridge = new DirectCaller({
        engine: () => noBridgeRig.caller,
        engineReady: () => true,
        appOnlyRows: () => [{ target: KIS, label: "한투" }],
      });
      expect(await withoutBridge.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
      expect(await withoutBridge.call({ type: "order", order: signedOrder(KIS) })).toEqual(err("unsupported"));
    } finally {
      if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
