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
import type { DeskEvent } from "../vault/engine/types";
import { GatewayUnanswered } from "./client";
import { GatewayOrders, memoryCommands } from "./orders";
import { DirectCaller, type EngineAccountRow, type EngineChannel, EngineCaller, EngineTransport, ORDER_WAIT_MS, QUERY_WAIT_MS, type TransportDeps } from "./transport";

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

  test("스위치는 done·failed로 끝나고 실패 코드는 게이트웨이 오류로 옮기며, 들은 장부 버전은 워커에 숫자만 넘긴다", async () => {
    const { channel, transport } = rig();
    const on = transport.orderSwitchTo({ deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" });
    const off = transport.orderSwitchTo({ deviceKey: "D", enabled: false, signedAtMs: NOW, signature: "S" });
    channel.fromVault({ type: "done", id: 1 });
    channel.fromVault({ type: "failed", id: 2, code: "rejected" });
    expect(await on).toEqual({ outcome: ok({ type: "order_switch", enabled: true }) });
    expect(await off).toEqual({ outcome: err("broker_unavailable") });
    transport.heard(7);
    expect(channel.requests[2]!.message).toEqual({ type: "order_ledger_heard", version: 7 });
    channel.requests.length = 0;
    const notReady = transport.query(KIWOOM, { type: "fills" });
    channel.fromVault({ type: "failed", id: 4, code: "unsupported" });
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

  test("주문 사건은 구독자에게 나누고 마지막 스위치 값을 기억한다", () => {
    const { channel, transport } = rig();
    const seen: DeskEvent[] = [];
    const stop = transport.onEvent((event) => seen.push(event));
    expect(transport.orderSwitch).toBeNull();
    channel.fromVault({ type: "order_event", event: { type: "order_switch", enabled: true } });
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    channel.fromVault({ type: "order_event", event: "oops" });
    expect(transport.orderSwitch).toBe(true);
    expect(seen.map((event) => event.type)).toEqual(["order_switch", "account"]);
    stop();
    channel.fromVault({ type: "order_event", event: { type: "order_switch", enabled: false } });
    expect(seen).toHaveLength(2);
    expect(transport.orderSwitch).toBe(false);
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

const FILL = { orderNo: "0000123", symbol: "005930", side: "buy", quantity: 3, price: 71_500, filledAtMs: NOW, venue: "krx" } as const;

function historyRig(answerFor: (from: string) => GatewayOutcome, rows?: readonly EngineAccountRow[]) {
  const base = engineRig(rows);
  const spans: string[] = [];
  base.channel.onRequest = (id, message) => {
    const query = message.query as { from: string; to: string };
    spans.push(`${query.from}..${query.to}`);
    queueMicrotask(() => base.channel.fromVault({ type: "query_result", id, outcome: answerFor(query.from) }));
  };
  return { ...base, history: () => spans };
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
    expect(channel.requests[0]!.message).toEqual({ type: "order", order });
    expect(caller.takeNote(KEY)).toBeUndefined();
    channel.onRequest = (id) => queueMicrotask(() => channel.fromVault({ type: "order_result", id, key: KEY, outcome: err("business_rejected"), text: "주문할 수 없는 종목입니다" }));
    await caller.call({ type: "order", order, cashOnly: false });
    expect(caller.takeNote(KEY)).toBe("주문할 수 없는 종목입니다");
    expect(caller.takeNote(KEY)).toBeUndefined();
  });

  test("스위치는 엔진 명령으로 바꾸고, 사용자 확정은 엔진을 거치지 않는다 (F63)", async () => {
    const { caller, channel } = engineRig();
    const switched = await caller.call({ type: "order_switch", switch: { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" } });
    const resolved = await caller.call({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" } });
    expect(switched).toEqual(ok({ type: "order_switch", enabled: true }));
    expect(resolved).toEqual(err("unsupported"));
    expect(channel.requests.map((request) => request.message.type)).toEqual(["order_switch"]);
  });

  test("키움 기간 체결은 평일마다 최신 날부터 하루씩 묻고 날짜 순으로 모은다", async () => {
    const { caller, channel, history } = historyRig((from) => ok({ type: "fills_range", days: from === "20261130" ? [] : [{ day: from, items: [FILL] }] }));
    const answer = await caller.call({ type: "fills_range", target: KIWOOM, from: "20261127", to: "20261201" });
    expect(history()).toEqual(["20261201..20261201", "20261130..20261130", "20261127..20261127"]);
    expect(answer).toEqual(ok({ type: "fills_range", days: [{ day: "20261127", items: [FILL] }, { day: "20261201", items: [FILL] }] }));
    expect(channel.requests.every((request) => (request.message.query as { type: string }).type === "fills_range")).toBe(true);
  });

  test("이력 한도에 닿으면 더 앞선 날은 묻지 않고 어디부터 못 받는지 알린다", async () => {
    const { caller, history } = historyRig((from) => ok({ type: "fills_range", days: [], ...(from <= "20261127" ? { unservedBefore: "20261128" } : {}) }));
    const answer = await caller.call({ type: "fills_range", target: KIWOOM, from: "20261123", to: "20261201" });
    expect(history()).toEqual(["20261201..20261201", "20261130..20261130", "20261127..20261127"]);
    expect(answer).toEqual(ok({ type: "fills_range", days: [], unservedBefore: "20261128" }));
  });

  test("한투 기간 체결은 구간 하나로 묻고, 중간에 실패하면 그 오류를 그대로 답한다", async () => {
    const kis = historyRig(() => ok({ type: "fills_range", days: [], unservedBefore: "20260903" }), [{ target: KIS, label: "한투" }]);
    expect(await kis.caller.call({ type: "fills_range", target: KIS, from: "20260801", to: "20261201" })).toEqual(ok({ type: "fills_range", days: [], unservedBefore: "20260903" }));
    expect(kis.history()).toEqual(["20260801..20261201"]);
    const failing = historyRig((from) => (from === "20261130" ? err("rate_limited") : ok({ type: "fills_range", days: [] })));
    expect(await failing.caller.call({ type: "fills_range", target: KIWOOM, from: "20261127", to: "20261201" })).toEqual(err("rate_limited"));
    expect(failing.history()).toEqual(["20261201..20261201", "20261130..20261130"]);
  });

  test("주말만 있는 구간은 증권사에 묻지 않고, 날짜는 호출기 시계로 자르지 않고 받은 대로 엔진에 맡긴다", async () => {
    const weekend = historyRig(() => err("unknown"));
    expect(await weekend.caller.call({ type: "fills_range", target: KIWOOM, from: "20261128", to: "20261129" })).toEqual(ok({ type: "fills_range", days: [] }));
    expect(weekend.channel.requests).toEqual([]);
    const ahead = historyRig(() => err("unsupported"));
    expect(await ahead.caller.call({ type: "fills_range", target: KIWOOM, from: "20991201", to: "20991201" })).toEqual(err("unsupported"));
    expect(ahead.history()).toEqual(["20991201..20991201"]);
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
    channel.fromVault({ type: "order_event", event: { type: "account", target: KIWOOM, update: { type: "balance_changed" } } });
    channel.fromVault({ type: "order_event", event: { type: "order_switch", enabled: true } });
    expect([mine, other]).toEqual([1, 0]);
  });
});

const signer: DeviceSigner = { publicKey: async () => new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64).fill(1) };

describe("엔진 호출기를 주문 어댑터에 꽂기", () => {
  function adapter() {
    const r = engineRig();
    const orders = new GatewayOrders({ gateway: new DirectCaller({ engine: () => r.caller }), commands: memoryCommands(), signer, now: () => NOW, nameOf: async (code) => code });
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
    expect(await direct.call({ type: "order", order: signedOrder(KIWOOM), cashOnly: true })).toEqual(readyRig.answers.order);
    expect(await direct.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
    expect(await direct.call({ type: "order", order: signedOrder(KIS), cashOnly: true })).toEqual(err("unsupported"));
    for (const call of [
      { type: "lease", until: { type: "forever" } },
      { type: "bars", symbol: "005930", venue: "combined", period: "1m", cursor: null },
      { type: "detach" },
    ] as unknown as GatewayCall[]) {
      expect(await direct.call(call)).toEqual(err("unsupported"));
    }

    ready = false;
    expect(await direct.call({ type: "balance", target: KIWOOM })).toEqual(err("not_connected"));
    expect(await direct.call({ type: "order", order: signedOrder(KIWOOM), cashOnly: true })).toEqual(err("not_connected"));
    expect(await direct.call({ type: "order_switch", switch: { deviceKey: "D", enabled: true, signedAtMs: NOW, signature: "S" } })).toEqual(err("not_connected"));
    expect(await direct.call({ type: "resolve_order", resolution: { deviceKey: "D", idempotencyKey: KEY, signedAtMs: NOW, signature: "S" } })).toEqual(err("unsupported"));
    expect(await direct.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));

    const withoutEngine = new DirectCaller({ engine: () => null, appOnlyRows: () => [{ target: KIS, label: "한투 보조" }] });
    expect(await withoutEngine.call({ type: "balance", target: KIWOOM })).toEqual(err("not_connected"));
    expect(await withoutEngine.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
  });

  test("계좌 목록은 대기 없이 엔진 계좌와 앱 전용 계좌를 합쳐 즉시 돌려준다", async () => {
    const r = engineRig([{ target: KIWOOM, label: "주계좌" }]);
    r.channel.fromVault({ type: "order_event", event: { type: "order_switch", enabled: true } });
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
      expect(await withBridge.call({ type: "order", order: signedOrder(KIS), cashOnly: true })).toEqual(appRig.answers.order);

      const noBridgeRig = engineRig([{ target: KIWOOM, label: "키움" }]);
      const withoutBridge = new DirectCaller({
        engine: () => noBridgeRig.caller,
        engineReady: () => true,
        appOnlyRows: () => [{ target: KIS, label: "한투" }],
      });
      expect(await withoutBridge.call({ type: "balance", target: KIS })).toEqual(err("unsupported"));
      expect(await withoutBridge.call({ type: "order", order: signedOrder(KIS), cashOnly: true })).toEqual(err("unsupported"));
    } finally {
      if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
