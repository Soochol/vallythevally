import { ORDER_ANSWER_LATEST_MS } from "../../api/generated/orderAnswerLimit";
import { describe, expect, test } from "vitest";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import { ORDER_UNSENT_TEXT } from "../../features/order/unresolvedText";
import type { VaultFailure } from "../protocol";
import type { IntentVerdict } from "./orderAudit";
import { FakeLedgerServer } from "./orderAuditFake";
import { LEDGER_POLL_MS, RESEND_WAIT_MAX_MS, SEND_DEADLINE_MS } from "./orderBudget";
import { duplicateOutcomeOf, OrderDesk, type OrderTarget } from "./orderDesk";
import { FakeClock } from "./testkit";
import type { DeskEvent, EngineOrderWire } from "./types";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const PLACE: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity: 3 };
const KEY = "order-key-0000000001";
const OTHER = "order-key-0000000002";
const signed = (key = KEY, command: OrderCommand = PLACE): SignedOrder => ({ deviceKey: "D".repeat(43), command, idempotencyKey: key, signedAtMs: 1, signature: "S".repeat(86) });
const accepted = (orderNo: string): GatewayOutcome => ({ status: "ok", reply: { type: "order_accepted", orderNo, duplicate: false } });
const err = (code: "not_connected" | "not_sent" | "unknown" | "unknown_pending" | "idempotency_conflict" | "broker_unavailable", manualActionRequired = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired } });

class Port implements OrderTarget {
  readonly results: { id: number; key: string; outcome: GatewayOutcome; text?: string }[] = [];
  readonly fails: [number, VaultFailure][] = [];
  orderResult(id: number, key: string, outcome: GatewayOutcome, text?: string): void {
    this.results.push(text === undefined ? { id, key, outcome } : { id, key, outcome, text });
  }
  failed(id: number, code: VaultFailure): void {
    this.fails.push([id, code]);
  }
}

class Server extends FakeLedgerServer {
  intentGate: Promise<void> | null = null;
  intentOverride: IntentVerdict | null = null;
  ledgerGate: Promise<void> | null = null;
  resultGate: Promise<void> | null = null;
  markGate: Promise<void> | null = null;

  override async sendStarted(key: string) {
    if (this.markGate !== null) await this.markGate;
    return super.sendStarted(key);
  }

  override async intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    if (this.intentGate !== null) await this.intentGate;
    if (this.intentOverride !== null) {
      this.calls.push({ path: "intent", body: request });
      return this.intentOverride;
    }
    return super.intent(request);
  }

  override async ledger(keys: readonly string[] = []): Promise<OrderLedgerView | null> {
    if (this.ledgerGate !== null) await this.ledgerGate;
    return super.ledger(keys);
  }

  override async result(request: Parameters<FakeLedgerServer["result"]>[0]) {
    if (this.resultGate !== null) await this.resultGate;
    return super.result(request);
  }
}

const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function rig() {
  const clock = new FakeClock();
  const server = new Server();
  const sent: EngineOrderWire[] = [];
  const events: DeskEvent[] = [];
  let journalDrops = 0;
  let switchDrops = 0;
  let accumulateDrops = 0;
  const desk = new OrderDesk<Port>({
    now: () => clock.nowMs,
    send: (command) => sent.push(command),
    audit: server,
    retired: {
      dropOrderJournal: async () => {
        journalDrops += 1;
      },
      dropOrderSwitch: async () => {
        switchDrops += 1;
      },
      dropAccumulateState: async () => {
        accumulateDrops += 1;
      },
    },
    broadcast: (event) => events.push(event),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const port = new Port();
  return { clock, server, sent, events, desk, port, journalDrops: () => journalDrops, switchDrops: () => switchDrops, accumulateDrops: () => accumulateDrops, types: () => sent.map((command) => command.type) };
}

async function opened() {
  const r = rig();
  r.desk.open();
  await flush();
  r.sent.length = 0;
  return r;
}

describe("워커 주문 데스크", () => {
  test("의도 기록 한 번 뒤 같은 틱에 스냅샷으로 엔진을 맞추고 보낸다, 보낼 키는 동기화 목록에서 뺀다", async () => {
    const r = await opened();
    r.server.openUnknown("revive-me", PLACE);
    await r.desk.place(r.port, 1, signed(OTHER, { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000000200" } }));
    expect(r.types()).toEqual(["sync_orders", "place_order"]);
    const sync = r.sent[0] as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => order.key)).toEqual(["revive-me"]);
    expect(r.server.count("intent")).toBe(1);
    expect(r.events).toContainEqual({ type: "order_ledger", ledger: r.server.snapshot() });
  });

  test("거두기: 의도를 기록하는 중이면 기록 뒤 보내지 않고 닫는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.withdraw(KEY);
    expect(r.port.results).toEqual([]);
    held.open();
    await placing;
    await flush();
    expect(r.types()).not.toContain("place_order");
    expect(r.types()).not.toContain("withdraw_order");
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_sent") }]);
    expect(r.server.rows.get(KEY)?.result).toEqual({ result: "refused", code: "not_connected" });
    expect(r.server.rows.get(KEY)?.sendStartedAtMs).toBeUndefined();
  });

  test("거두기: 엔진에 넘긴 뒤면 엔진에 거두라고 하고 답은 엔진 결과를 따른다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.sent.length = 0;
    r.desk.withdraw(KEY);
    expect(r.sent).toEqual([{ type: "withdraw_order", key: KEY }]);
    expect(r.port.results).toEqual([]);
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000999") }]);
  });

  test("거두기: 모르는 키, 이미 답한 키, 닫힌 데스크에서는 아무 일도 없다", async () => {
    const r = await opened();
    r.desk.withdraw(KEY);
    await r.desk.place(r.port, 1, signed());
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    await flush();
    r.sent.length = 0;
    r.desk.withdraw(KEY);
    r.desk.withdraw(OTHER);
    expect(r.sent).toEqual([]);
    await r.desk.place(r.port, 2, signed(OTHER, { ...PLACE, quantity: 4 }));
    expect(r.types()).toContain("place_order");
  });

  test("엔진 결과는 감사 보고를 기다리지 않고 바로 답하고, 보고는 대기열 한 곳에서 한 번만 간다 (F31·F63)", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    const held = gate();
    r.server.resultGate = held.promise;
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000999") }]);
    expect(r.events).toContainEqual({ type: "order_view", key: KEY, view: "accepted" });
    held.open();
    await flush();
    expect(r.server.count("result")).toBe(1);
    expect(r.server.snapshot().open).toEqual([]);
    expect(r.events.at(-1)).toEqual({ type: "order_ledger", ledger: r.server.snapshot() });
    expect(r.desk.replayEvents().filter((event) => event.type === "order_view")).toEqual([]);
  });

  test("의도를 기록하지 못하면 보내지 않고 그 뜻을 글로 답하며, 뒤에서 '보내지 않음'을 보고한다 (§5)", async () => {
    const r = await opened();
    r.server.intentOverride = { kind: "unreachable" };
    await r.desk.place(r.port, 1, signed());
    expect(r.types()).toEqual([]);
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_sent"), text: ORDER_UNSENT_TEXT }]);
    await flush();
    expect(r.server.calls.filter((call) => call.path === "result").map((call) => (call.body as { result: unknown }).result)).toEqual([{ result: "refused", code: "not_connected" }]);
  });

  test("F70 409 응답의 스냅샷을 적용해 엔진을 맞추고, 따로 되살리기 조회를 하지 않는다", async () => {
    const r = await opened();
    r.server.openUnknown("held", PLACE);
    const reads = r.server.count("ledger");
    await r.desk.place(r.port, 1, signed());
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("unknown_pending") }]);
    expect(r.types()).toEqual(["sync_orders"]);
    expect((r.sent[0] as Extract<EngineOrderWire, { type: "sync_orders" }>).orders.map((order) => order.key)).toEqual(["held"]);
    expect(r.server.count("ledger")).toBe(reads);
  });

  test("닫힌 중복은 서버에 적힌 결과를, 열린 중복은 결과 확인 중을 답하고 둘 다 보내지 않는다", async () => {
    const r = await opened();
    r.server.open(KEY, PLACE);
    await r.server.result({ idempotencyKey: KEY, result: { result: "accepted", orderNo: "0000321" } });
    await r.desk.place(r.port, 1, signed());
    r.server.open(OTHER, { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000000300" } });
    await r.desk.place(r.port, 2, signed(OTHER, { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000000300" } }));
    expect(r.types().filter((type) => type === "place_order")).toEqual([]);
    expect(r.port.results.map((result) => result.outcome)).toEqual([duplicateOutcomeOf({ result: "accepted", orderNo: "0000321" }), err("unknown", true)]);
    expect(duplicateOutcomeOf({ result: "resolved", by: "user" })).toEqual(err("broker_unavailable"));
  });

  test("같은 키 동시 요청은 메모리에서 합치고, 다른 명령은 키 충돌로 거절한다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    const first = r.desk.place(r.port, 1, signed());
    await r.desk.place(r.port, 2, signed());
    await r.desk.place(r.port, 3, signed(KEY, { ...PLACE, quantity: 9 }));
    held.open();
    await first;
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.server.count("intent")).toBe(1);
    expect(r.port.results.map((result) => [result.id, result.outcome])).toEqual([
      [3, err("idempotency_conflict")],
      [1, accepted("0000999")],
      [2, accepted("0000999")],
    ]);
  });

  test("의도 응답이 전송 마감을 넘기면 보내지 않고 '보내지 않음'을 보고한다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    const placing = r.desk.place(r.port, 1, signed());
    r.clock.advance(SEND_DEADLINE_MS);
    held.open();
    await placing;
    await flush();
    expect(r.types()).not.toContain("place_order");
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_sent"), text: ORDER_UNSENT_TEXT }]);
    expect(r.server.rows.get(KEY)?.result).toEqual({ result: "refused", code: "not_connected" });
  });

  test("F75 의도 중에 잠기면 바로 '연결 안 됨'으로 답하고, 늦게 온 기록은 보내지 않은 것으로 닫는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.lock();
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_connected") }]);
    held.open();
    await placing;
    await flush();
    expect(r.types()).not.toContain("place_order");
    expect(r.server.rows.get(KEY)?.result).toEqual({ result: "refused", code: "not_connected" });
  });

  test("보낸 뒤 잠기면 결과 모름으로 답하고 서버 행은 열린 채 두며, 탭 줄은 서버 스냅샷이 정한다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    const cached = r.server.snapshot();
    expect(await r.desk.markSendStarted(KEY)).toBe(true);
    r.desk.lock();
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("unknown", true) }]);
    expect(r.server.rows.get(KEY)?.result).toBeNull();
    expect(r.desk.replayEvents()).toEqual([{ type: "order_ledger", ledger: cached }]);
  });

  test("불변식 e: 다시 열 때 장부 읽기를 기다리지 않고 주문을 받으며, 주문 저널과 옛 스위치 값은 지운다", async () => {
    const r = rig();
    const held = gate();
    r.server.ledgerGate = held.promise;
    r.desk.open();
    await flush();
    await r.desk.place(r.port, 1, signed());
    expect(r.types()).toContain("place_order");
    expect(r.journalDrops()).toBe(1);
    expect(r.switchDrops()).toBe(1);
    expect(r.accumulateDrops()).toBe(1);
    held.open();
  });

  test("같은 계좌의 앞 주문이 아직 진행 중이거나 보고 중이어도 기다리지 않고 다음 주문을 보낸다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    await r.desk.place(r.port, 2, signed(OTHER));
    expect(r.types().filter((type) => type === "place_order")).toHaveLength(2);
    r.server.resultGate = new Promise<void>(() => undefined);
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    await r.desk.place(r.port, 3, signed("order-key-0000000003"));
    expect(r.server.count("intent")).toBe(3);
    expect(r.types().filter((type) => type === "place_order")).toHaveLength(3);
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000999") }]);
  });

  test("진행 중인 행은 엔진에 되살리지 않고, 응답 마감이 지나면 장부를 다시 읽지 않아도 되살린다", async () => {
    const r = await opened();
    r.server.nowMs = r.clock.nowMs;
    r.server.open("flying", PLACE);
    r.desk.heard(r.server.version);
    await flush();
    const syncedKeys = () => r.sent.flatMap((command) => (command.type === "sync_orders" ? [command.orders.map((order) => order.key)] : []));
    expect(syncedKeys()).toEqual([[]]);
    const reads = r.server.count("ledger");
    r.clock.advance(ORDER_ANSWER_LATEST_MS - 1);
    expect(syncedKeys()).toEqual([[]]);
    r.clock.advance(1);
    expect(syncedKeys()).toEqual([[], ["flying"]]);
    expect(r.server.count("ledger")).toBe(reads);
  });

  test("엔진이 결과 모름으로 쥔 키는 서버가 아직 모를 때도 동기화 목록에 남는다", async () => {
    const r = await opened();
    r.server.nowMs = r.clock.nowMs;
    r.server.resultGate = new Promise<void>(() => undefined);
    await r.desk.place(r.port, 1, signed());
    r.desk.onEvent({ type: "order_unresolved", key: KEY });
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: err("unknown", true) });
    r.sent.length = 0;
    r.desk.heard(r.server.version + 1);
    await flush();
    const sync = r.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => order.key)).toEqual([KEY]);
  });

  test("엔진 조회 확정은 보고하고, 확인 중·수동은 엔진의 단계를 따르며, 결과 모름은 열린 채 보고한다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: err("unknown", true) });
    r.desk.onEvent({ type: "order_unresolved", key: KEY });
    r.desk.onEvent({ type: "order_manual", key: KEY });
    r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await flush();
    expect(r.server.rows.get(KEY)?.result).toBeNull();
    expect(r.events.filter((event) => event.type === "order_view")).toEqual([
      { type: "order_view", key: KEY, view: "probing" },
      { type: "order_view", key: KEY, view: "manual" },
      { type: "order_view", key: KEY, view: "probing" },
    ]);
    r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000777", by: "probe" });
    await flush();
    expect(r.server.rows.get(KEY)?.result).toEqual({ result: "resolved", orderNo: "0000777", by: "probe" });
    expect(r.desk.replayEvents()).toEqual([{ type: "order_ledger", ledger: r.server.snapshot() }]);
  });

  test("들은 버전이 캐시보다 높을 때만 장부를 읽어 엔진을 맞춘다 (Q5)", async () => {
    const r = await opened();
    const reads = r.server.count("ledger");
    r.desk.heard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.server.open("elsewhere", PLACE, "app");
    r.desk.heard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads + 1);
    expect(r.sent.at(-1)).toEqual({ type: "sync_orders", orders: [], claimed: [], announce: true });
    expect(r.desk.ledgerVersion).toBe(r.server.version);
  });
});

describe("보냄 시작 표시 (Q251)", () => {
  test("엔진에 넘긴 주문만 표시하고, 표시가 확정돼야 보내도 된다고 답하며 같은 키의 다시 보냄은 같은 표시다", async () => {
    const r = await opened();
    expect(await r.desk.markSendStarted(KEY)).toBe(false);
    await r.desk.place(r.port, 1, signed());
    expect(r.server.rows.get(KEY)?.sendStartedAtMs).toBeUndefined();
    expect(await r.desk.markSendStarted(KEY)).toBe(true);
    expect(r.server.rows.get(KEY)?.sendStartedAtMs).toBeDefined();
    const version = r.server.version;
    expect(await r.desk.markSendStarted(KEY)).toBe(true);
    expect(r.server.version).toBe(version);
    expect(r.server.count("send_started")).toBe(2);
  });

  test("표시가 거절되면 보내지 않음으로 답하고 보고하며, 번호가 붙은 결과는 가리지 않는다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.server.rows.get(KEY)!.result = { result: "refused", code: "not_connected" };
    expect(await r.desk.markSendStarted(KEY)).toBe(false);
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: err("broker_unavailable") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_sent"), text: ORDER_UNSENT_TEXT }]);
    const other = await opened();
    await other.desk.place(other.port, 1, signed());
    other.server.down = true;
    expect(await other.desk.markSendStarted(KEY)).toBe(false);
    other.server.down = false;
    other.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000901") });
    expect(other.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000901") }]);
  });

  test("표시를 기다리는 사이 잠기면 보내지 않고, 표시 전에 잠긴 주문은 결과 모름이 아니라 보내지 않음으로 답한다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    const held = gate();
    r.server.markGate = held.promise;
    const marking = r.desk.markSendStarted(KEY);
    await flush();
    r.desk.lock();
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: err("not_connected"), text: ORDER_UNSENT_TEXT }]);
    held.open();
    expect(await marking).toBe(false);
    r.desk.open();
    await flush();
    expect(await r.desk.markSendStarted(KEY)).toBe(false);
  });

  test("다시 보낼 수 있는 마지막 시각을 넘긴 주문은 표시를 묻지 않고 보내지 않는다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.clock.advance(SEND_DEADLINE_MS + RESEND_WAIT_MAX_MS);
    expect(await r.desk.markSendStarted(KEY)).toBe(false);
    expect(r.server.count("send_started")).toBe(0);
  });

  test("엔진 동기화 목록은 서버 행의 표시 여부를 그대로 싣는다", async () => {
    const r = await opened();
    r.server.openUnknown("unmarked-row", PLACE);
    r.server.openUnknown("marked-row", { ...PLACE, target: { broker: "kiwoom", brokerAccount: "5000000200" } });
    await r.server.sendStarted("marked-row");
    r.desk.heard(r.server.version);
    await flush();
    const sync = r.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => [order.key, order.sendStarted])).toEqual([
      ["marked-row", true],
      ["unmarked-row", false],
    ]);
  });
});

describe("재리뷰 6에서 찾은 데스크 결함", () => {
  const OTHER_TARGET = { broker: "kiwoom", brokerAccount: "5000000200" } as const;

  test("F100 의도 응답 스냅샷의 claimed로 다른 기기가 붙인 주문번호를 장부를 다시 읽지 않고 엔진에 알린다", async () => {
    const r = await opened();
    r.server.open("app-key", { ...PLACE, target: OTHER_TARGET }, "app");
    await r.server.result({ idempotencyKey: "app-key", result: { result: "accepted", orderNo: "0000901" } });
    const reads = r.server.count("ledger");
    await r.desk.place(r.port, 1, signed());
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    const syncs = r.sent.filter((command): command is Extract<EngineOrderWire, { type: "sync_orders" }> => command.type === "sync_orders");
    expect(syncs.at(-1)?.claimed).toEqual(["0000901"]);
  });

  test("F100 주문 경로 응답만으로는 장부를 다시 읽지 않는다", async () => {
    const r = await opened();
    const reads = r.server.count("ledger");
    await r.desk.place(r.port, 1, signed());
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
  });

  test("F100 보고 응답 스냅샷의 claimed로 다른 기기가 붙인 주문번호를 엔진에 알린다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    expect(await r.desk.markSendStarted(KEY)).toBe(true);
    r.server.open("app-key", { ...PLACE, target: OTHER_TARGET }, "app");
    await r.server.result({ idempotencyKey: "app-key", result: { result: "accepted", orderNo: "0000902" } });
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000903") });
    await flush();
    const syncs = r.sent.filter((command): command is Extract<EngineOrderWire, { type: "sync_orders" }> => command.type === "sync_orders");
    expect(syncs.at(-1)?.claimed).toContain("0000902");
  });

  test("F100 이미 읽은 확정 결과를 엔진이 처음 보고해 서버 버전이 그대로일 때 다른 기기가 붙인 주문번호도 엔진에 알린다", async () => {
    const r = await opened();
    r.server.open("app-key", { ...PLACE, target: OTHER_TARGET }, "app");
    await r.desk.place(r.port, 1, signed());
    expect(await r.desk.markSendStarted(KEY)).toBe(true);
    await r.server.result({ idempotencyKey: KEY, result: { result: "accepted", orderNo: "0000999" } });
    r.desk.heard(r.server.version);
    await flush();
    const held = gate();
    r.server.resultGate = held.promise;
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    await flush();
    r.server.resultGate = null;
    await r.server.result({ idempotencyKey: "app-key", result: { result: "accepted", orderNo: "0000904" } });
    held.open();
    await flush();
    const syncs = r.sent.filter((command): command is Extract<EngineOrderWire, { type: "sync_orders" }> => command.type === "sync_orders");
    expect(syncs.at(-1)?.claimed).toContain("0000904");
  });

  test("F100 더 낮은 버전 스냅샷의 claimed는 쓰지 않고, 가진 더 새 스냅샷의 claimed로 엔진을 맞춘다", async () => {
    const r = await opened();
    r.desk.lock();
    const held = gate();
    const read = r.server.ledger.bind(r.server);
    r.server.ledger = async (keys) => {
      const view = await read(keys);
      await held.promise;
      return view;
    };
    r.desk.open();
    await flush();
    r.server.open("app-key", { ...PLACE, target: OTHER_TARGET }, "app");
    await r.server.result({ idempotencyKey: "app-key", result: { result: "accepted", orderNo: "0000905" } });
    await r.desk.place(r.port, 1, signed());
    await flush();
    held.open();
    await flush();
    const syncs = r.sent.filter((command): command is Extract<EngineOrderWire, { type: "sync_orders" }> => command.type === "sync_orders");
    expect(syncs.at(-1)?.claimed).toEqual(["0000905"]);
    expect(syncs.at(-1)?.announce).toBe(true);
  });

  test("F102 다시 열 때의 장부 읽기가 더 새 스냅샷에 밀려 버려져도 엔진에 단계를 다시 알리게 한다", async () => {
    const r = await opened();
    r.desk.lock();
    const held = gate();
    const read = r.server.ledger.bind(r.server);
    r.server.ledger = async (keys) => {
      const view = await read(keys);
      await held.promise;
      return view;
    };
    r.desk.open();
    await flush();
    await r.desk.place(r.port, 1, signed());
    await flush();
    const before = r.sent.length;
    held.open();
    await flush();
    const later = r.sent.slice(before).filter((command): command is Extract<EngineOrderWire, { type: "sync_orders" }> => command.type === "sync_orders");
    expect(later.some((command) => command.announce === true)).toBe(true);
  });
});

describe("교차 실행에서 찾은 데스크 결함", () => {
  test("F83 잠긴 뒤 온 엔진 단계는 보기를 바꾸지 않고, 다시 열면 장부 동기화가 엔진에 단계를 다시 알리게 한다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: err("unknown", true) });
    await flush();
    r.desk.lock();
    r.events.length = 0;
    r.desk.onEvent({ type: "order_manual", key: KEY });
    expect(r.events).toEqual([]);
    expect(r.desk.replayEvents().filter((event) => event.type === "order_view")).toEqual([]);
    r.sent.length = 0;
    r.desk.open();
    await flush();
    const sync = r.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => order.key)).toEqual([KEY]);
    expect(sync.announce).toBe(true);
  });

  test("F86 장부를 읽는 중 잠갔다 다시 열면 그 읽기를 버리고 새로 읽는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.ledgerGate = held.promise;
    r.server.open("elsewhere", PLACE, "app");
    r.desk.heard(r.server.version);
    await flush();
    r.desk.lock();
    r.desk.open();
    held.open();
    await flush();
    r.server.ledgerGate = null;
    await flush();
    expect(r.desk.ledgerVersion).toBe(r.server.version);
  });

  test("F86 읽는 중에 들은 더 새 버전은 읽기가 끝난 뒤 한 번 더 읽는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.open("one", PLACE, "app");
    const stale: OrderLedgerView = { ...r.server.snapshot(), claimed: [], results: [] };
    const read = r.server.ledger.bind(r.server);
    let first = true;
    r.server.ledger = async (keys?: readonly string[]) => {
      if (!first) return read(keys);
      first = false;
      await held.promise;
      return stale;
    };
    r.desk.heard(r.server.version);
    await flush();
    r.server.open("two", PLACE, "app");
    r.desk.heard(r.server.version);
    held.open();
    await flush();
    expect(r.desk.ledgerVersion).toBe(r.server.version);
  });

  test("F86 장부를 읽지 못하면 조회 주기 뒤 다시 읽고, 잠그면 그만 읽는다", async () => {
    const r = await opened();
    r.server.down = true;
    r.server.open("elsewhere", PLACE, "app");
    r.desk.heard(r.server.version);
    await flush();
    r.server.down = false;
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(r.desk.ledgerVersion).toBe(r.server.version);
    r.server.down = true;
    r.server.open("later", PLACE, "app");
    r.desk.heard(r.server.version);
    await flush();
    r.desk.lock();
    const reads = r.server.count("ledger");
    r.clock.advance(LEDGER_POLL_MS * 4);
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
  });

  test("F108 잠근 사이 중복으로 답한 의도의 키는 다시 연 데스크의 엔진 동기화 목록에 돌아온다", async () => {
    const r = await opened();
    r.server.openUnknown(KEY, PLACE);
    const held = gate();
    r.server.intentGate = held.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.lock();
    r.desk.open();
    await flush();
    const syncedKeys = () => (r.sent.filter((command) => command.type === "sync_orders").at(-1) as Extract<EngineOrderWire, { type: "sync_orders" }>).orders.map((order) => order.key);
    expect(syncedKeys()).toEqual([]);
    held.open();
    await placing;
    await flush();
    expect(syncedKeys()).toEqual([KEY]);
  });

  test.each([
    ["다시 연 장부 읽기보다 중복 응답이 먼저 오면", "intent"],
    ["다시 연 장부 읽기가 중복 응답보다 먼저 끝나면", "ledger"],
  ] as const)("F108 잠금 전부터 열려 있던 키는 %s 엔진 동기화 목록에서 빠지지 않는다", async (_name, first) => {
    const r = await opened();
    r.server.open(KEY, PLACE, "web");
    r.desk.heard(r.server.version);
    await flush();
    r.desk.onEvent({ type: "order_manual", key: KEY });
    const intentHeld = gate();
    r.server.intentGate = intentHeld.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.lock();
    r.sent.length = 0;
    const ledgerHeld = gate();
    r.server.ledgerGate = ledgerHeld.promise;
    r.desk.open();
    await flush();
    const syncs = () => r.sent.flatMap((command) => (command.type === "sync_orders" ? [command.orders.map((order) => order.key)] : []));
    if (first === "ledger") {
      ledgerHeld.open();
      await flush();
      expect(syncs()).toEqual([[KEY]]);
      r.sent.length = 0;
    }
    intentHeld.open();
    await placing;
    await flush();
    expect(syncs()).toEqual([[KEY]]);
    ledgerHeld.open();
  });

  test("F108 데스크가 모르던 키도 중단된 중복 응답이 먼저 오면 빈 목록 없이 한 번에 맞춘다", async () => {
    const r = await opened();
    r.server.openUnknown(KEY, PLACE);
    const intentHeld = gate();
    r.server.intentGate = intentHeld.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.lock();
    r.sent.length = 0;
    const ledgerHeld = gate();
    r.server.ledgerGate = ledgerHeld.promise;
    r.desk.open();
    await flush();
    intentHeld.open();
    await placing;
    await flush();
    expect(r.sent.flatMap((command) => (command.type === "sync_orders" ? [command.orders.map((order) => order.key)] : []))).toEqual([[KEY]]);
    ledgerHeld.open();
  });

  test("F84 보내지 않았다고 보고하는 중인 키는 엔진 동기화 목록에 넣지 않는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    r.server.resultGate = new Promise<void>(() => undefined);
    const placing = r.desk.place(r.port, 1, signed());
    r.clock.advance(SEND_DEADLINE_MS);
    held.open();
    await placing;
    await flush();
    expect(r.server.rows.get(KEY)?.result).toBeNull();
    r.server.open("elsewhere", PLACE, "app");
    r.desk.heard(r.server.version);
    await flush();
    const sync = r.sent.filter((command) => command.type === "sync_orders").at(-1) as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => order.key)).toEqual([]);
  });

  test("F84 의도를 기다리는 중 잠갔다 다시 열면, 의도 응답이 오기 전 읽은 장부에서도 그 키는 엔진 동기화 목록에 넣지 않는다", async () => {
    const r = await opened();
    const held = gate();
    r.server.intentGate = held.promise;
    const placing = r.desk.place(r.port, 1, signed());
    await flush();
    r.desk.lock();
    r.server.open(KEY, PLACE, "web");
    r.sent.length = 0;
    r.desk.open();
    await flush();
    const sync = r.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(sync.orders.map((order) => order.key)).toEqual([]);
    r.server.intentGate = null;
    held.open();
    await placing;
    await flush();
    expect(r.types()).not.toContain("place_order");
  });

  test("F88 보고가 끝나면 서버에 적힌 결과를 탭에 알린다", async () => {
    const r = await opened();
    await r.desk.place(r.port, 1, signed());
    r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    await flush();
    expect(r.events).toContainEqual({ type: "order_closed", key: KEY, result: { result: "accepted", orderNo: "0000999" } });
  });

  test("고액 주문 확인은 의도 기록과 재개 시 sync_orders까지 유지되고 거짓이면 생략된다", async () => {
    const r = await opened();
    const marketBuy: OrderCommand = { type: "place", target: { broker: "toss", brokerAccount: "12345678901" }, symbol: "005930", side: "buy", venue: "sor", price: { kind: "market" }, quantity: 1_200 };
    await r.desk.place(r.port, 1, signed(KEY, marketBuy), undefined, true);
    await r.desk.markSendStarted(KEY);
    const highIntent = r.server.calls.find((call) => call.path === "intent")?.body as OrderIntentRequest;
    expect(highIntent.confirmHighValue).toBe(true);

    r.desk.lock();
    r.sent.length = 0;
    r.clock.advance(ORDER_ANSWER_LATEST_MS + 1);
    r.server.nowMs = r.clock.nowMs;
    await r.desk.open();
    await flush();
    const highSync = r.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(highSync.orders).toEqual([{ key: KEY, command: marketBuy, atMs: 1_000, sendStarted: true, confirmHighValue: true }]);

    const normal = await opened();
    await normal.desk.place(normal.port, 1, signed(OTHER, marketBuy), undefined, false);
    await normal.desk.markSendStarted(OTHER);
    const lowIntent = normal.server.calls.find((call) => call.path === "intent")?.body as OrderIntentRequest;
    expect("confirmHighValue" in lowIntent).toBe(false);

    normal.desk.lock();
    normal.sent.length = 0;
    normal.clock.advance(ORDER_ANSWER_LATEST_MS + 1);
    normal.server.nowMs = normal.clock.nowMs;
    await normal.desk.open();
    await flush();
    const lowSync = normal.sent.find((command) => command.type === "sync_orders") as Extract<EngineOrderWire, { type: "sync_orders" }>;
    expect(lowSync.orders).toEqual([{ key: OTHER, command: marketBuy, atMs: 1_000, sendStarted: true }]);
    expect("confirmHighValue" in lowSync.orders[0]!).toBe(false);
  });
});
