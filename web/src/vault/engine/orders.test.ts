import { describe, expect, test } from "vitest";
import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpenList } from "../../api/generated/contract/OrderIntentOpenList";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { VaultFailure } from "../protocol";
import { normalizeJournalRecord, StoreOrderJournal, type JournalStorage } from "./journal";
import {
  AUDIT_TIMEOUT_MS,
  asDuplicate,
  auditResultOf,
  DESK_READY_WAIT_MS,
  DirectAudit,
  JOURNAL_WINDOW_MS,
  ORDER_SEND_DEADLINE_MS,
  OrderDesk,
  RESULT_RETRY_MAX_MS,
  RESULT_RETRY_MS,
  sameCommand,
  LINE_EVENTS,
  LINE_STATES,
  stepLine,
  type IntentAnswer,
  type LineEventType,
  type LineState,
  type JournalRecord,
  type OrderAudit,
  type OrderSwitchState,
  type OrderTarget,
  type ResultAnswer,
} from "./orders";
import { FakeClock } from "./testkit";
import type { EngineOrderEvent, EngineOrderWire } from "./types";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const PLACE: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 };
const CANCEL: OrderCommand = { type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: "0000123" };
const KEY = "order-key-0000000001";
const OTHER = "order-key-0000000002";

const signed = (command: OrderCommand, key = KEY): SignedOrder => ({ deviceKey: "D".repeat(43), command, idempotencyKey: key, signedAtMs: 1_700_000_000_000, signature: "S".repeat(86) });
const switchSigned = (enabled: boolean, signedAtMs = 10): SignedOrderSwitch => ({ deviceKey: "D".repeat(43), enabled, signedAtMs, signature: "S".repeat(86) });
const accepted = (orderNo: string, duplicate = false): GatewayOutcome => ({ status: "ok", reply: { type: "order_accepted", orderNo, duplicate } });
const refused = (code: GatewayErrorCode, manualActionRequired = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired } });

class FakePort implements OrderTarget {
  readonly results: { id: number; key: string; outcome: GatewayOutcome; text?: string }[] = [];
  readonly dones: number[] = [];
  readonly fails: [number, VaultFailure][] = [];
  live = true;
  orderResult(id: number, key: string, outcome: GatewayOutcome, text?: string): void {
    this.results.push(text === undefined ? { id, key, outcome } : { id, key, outcome, text });
  }
  done(id: number): void {
    this.dones.push(id);
  }
  failed(id: number, code: VaultFailure): void {
    this.fails.push([id, code]);
  }
}

class Storage implements JournalStorage {
  records: JournalRecord[] = [];
  switchState: OrderSwitchState | null = null;
  writes = 0;
  onWrite: (records: readonly JournalRecord[]) => void = () => undefined;
  orderJournal = () => Promise.resolve(this.records.map((record) => ({ ...record })));
  saveOrderJournal = (records: readonly JournalRecord[]) => {
    this.writes += 1;
    this.records = [...records];
    this.onWrite(this.records);
    return Promise.resolve();
  };
  engineOrderSwitch = () => Promise.resolve(this.switchState);
  saveEngineOrderSwitch = (state: OrderSwitchState) => {
    this.switchState = state;
    return Promise.resolve();
  };
}

class Audit implements OrderAudit {
  intents: { key: string; origin: string }[] = [];
  results: { key: string; result: unknown; resolution: unknown }[] = [];
  switches: boolean[] = [];
  intentAnswer: IntentAnswer | ((attempt: number) => IntentAnswer | Promise<IntentAnswer>) = { ok: true, state: "recorded" };
  resultOk: boolean | ResultAnswer | ((request: Parameters<OrderAudit["result"]>[0]) => boolean | ResultAnswer | Promise<boolean | ResultAnswer>) = true;
  switchOk = true;
  open: OrderIntentOpenList | null = { orders: [], claimed: [] };
  onUnresolved: () => Promise<OrderIntentOpenList | null> | null = () => null;
  intent = (request: Parameters<OrderAudit["intent"]>[0]) => {
    this.intents.push({ key: request.order.idempotencyKey, origin: request.origin });
    const answer = typeof this.intentAnswer === "function" ? this.intentAnswer(this.intents.length) : this.intentAnswer;
    return Promise.resolve(answer);
  };
  result = (request: Parameters<OrderAudit["result"]>[0]) => {
    this.results.push({ key: request.idempotencyKey, result: request.result, resolution: request.resolution });
    const ok = typeof this.resultOk === "function" ? this.resultOk(request) : this.resultOk;
    return Promise.resolve(ok).then((answer): ResultAnswer => (answer === true ? "recorded" : answer === false ? "retry" : answer));
  };
  switchChanged = (signedSwitch: SignedOrderSwitch) => {
    this.switches.push(signedSwitch.enabled);
    return Promise.resolve(this.switchOk);
  };
  unresolved = () => this.onUnresolved() ?? Promise.resolve(this.open);
}

function rig() {
  const clock = new FakeClock();
  const storage = new Storage();
  const audit = new Audit();
  const sent: EngineOrderWire[] = [];
  const broadcasts: EngineOrderEvent[] = [];
  const port = new FakePort();
  const desk = new OrderDesk<FakePort>({
    now: () => clock.nowMs,
    send: (command) => sent.push(command),
    audit,
    journal: new StoreOrderJournal(storage, () => clock.nowMs),
    switchStore: { load: storage.engineOrderSwitch, save: storage.saveEngineOrderSwitch },
    broadcast: (event) => broadcasts.push(event),
    isLive: (target) => target.live,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, storage, audit, sent, broadcasts, port, desk };
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

const resolutionOf = (signedAtMs: number, orderNo = "0000555", key = KEY): SignedOrderResolution => ({ deviceKey: "D".repeat(43), idempotencyKey: key, orderNo, signedAtMs, signature: "S".repeat(86) });

async function armed() {
  const r = rig();
  r.storage.switchState = { enabled: true, signedAtMs: 5 };
  await r.desk.start();
  r.sent.length = 0;
  r.storage.writes = 0;
  return r;
}

describe("주문 데스크: 일지 상태 기계와 불변식", () => {
  test("sent를 일지에 쓴 뒤에만 엔진에 보내고, 쓰기는 claimed와 sent 두 번뿐이며 claimed와 의도를 함께 시작한다", async () => {
    const r = await armed();
    const trace: string[] = [];
    let releaseIntent!: (answer: IntentAnswer) => void;
    r.storage.onWrite = (records) => trace.push(`write:${records.at(-1)?.state}`);
    r.audit.intentAnswer = () => {
      trace.push("intent:start");
      return new Promise<IntentAnswer>((resolve) => {
        releaseIntent = resolve;
      });
    };
    const placing = r.desk.place(r.port, 1, signed(PLACE));
    await Promise.resolve();
    await Promise.resolve();
    expect(trace).toEqual(["intent:start", "write:claimed"]);
    expect(r.sent).toEqual([]);
    releaseIntent({ ok: true, state: "recorded" });
    await placing;
    expect(trace).toEqual(["intent:start", "write:claimed", "write:sent"]);
    expect(r.storage.writes).toBe(2);
    expect(r.sent).toEqual([{ type: "place_order", key: KEY, command: PLACE }]);
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000999") }]);
    expect(r.broadcasts).toContainEqual({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "accepted", orderNo: "0000999" }, resolution: undefined }]);
    expect(r.storage.records[0]).toMatchObject({ key: KEY, state: "reported", outcome: accepted("0000999") });
  });

  test("같은 키 동시 두 요청은 await 전에 맡음 색인에 합류해 의도와 전송이 한 번만 나간다", async () => {
    const r = await armed();
    const other = new FakePort();
    let releaseIntent!: (answer: IntentAnswer) => void;
    r.audit.intentAnswer = () => new Promise<IntentAnswer>((resolve) => (releaseIntent = resolve));
    const first = r.desk.place(r.port, 1, signed(PLACE));
    const second = r.desk.place(other, 2, signed(PLACE));
    const conflict = r.desk.place(other, 3, signed(CANCEL));
    expect(other.results).toEqual([{ id: 3, key: KEY, outcome: refused("idempotency_conflict") }]);
    releaseIntent({ ok: true, state: "recorded" });
    await Promise.all([first, second, conflict]);
    expect(r.audit.intents).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: accepted("0000999") }]);
    expect(other.results).toEqual([
      { id: 3, key: KEY, outcome: refused("idempotency_conflict") },
      { id: 2, key: KEY, outcome: accepted("0000999") },
    ]);
  });

  test("의도 응답 유실 뒤 같은 맡음의 재전송 duplicate는 허가이고, 첫 응답 duplicate는 수동 확인이다", async () => {
    const r = await armed();
    r.audit.intentAnswer = (attempt) => (attempt === 1 ? { ok: false, code: "not_connected" } : { ok: true, state: "duplicate" });
    await r.desk.place(r.port, 1, signed(PLACE, KEY));
    expect(r.audit.intents.map((item) => item.key)).toEqual([KEY, KEY]);
    expect(r.sent).toEqual([{ type: "place_order", key: KEY, command: PLACE }]);

    r.audit.intentAnswer = { ok: true, state: "duplicate" };
    await r.desk.place(r.port, 2, signed(PLACE, OTHER));
    expect(r.sent).toHaveLength(1);
    expect(r.port.results).toEqual([{ id: 2, key: OTHER, outcome: refused("unknown", true) }]);
    expect(r.storage.records.find((record) => record.key === OTHER)).toBeUndefined();
  });

  test("준비 중(starting)에 온 주문은 버리지 않고 줄에 세웠다가 준비 뒤 처리하고, 10초를 넘으면 not_connected다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    let releaseOpen!: (list: OrderIntentOpenList | null) => void;
    let unresolvedReady!: () => void;
    const waitUnresolved = new Promise<void>((resolve) => (unresolvedReady = resolve));
    r.audit.onUnresolved = () =>
      new Promise<OrderIntentOpenList | null>((resolve) => {
        releaseOpen = resolve;
        unresolvedReady();
      });
    const starting = r.desk.start();
    void r.desk.place(r.port, 1, signed(PLACE, KEY));
    expect(r.port.results).toEqual([]);
    await waitUnresolved;
    releaseOpen({ orders: [], claimed: [] });
    await starting;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: KEY, command: PLACE });

    const stuck = rig();
    stuck.storage.switchState = { enabled: true, signedAtMs: 5 };
    stuck.audit.onUnresolved = () => new Promise<OrderIntentOpenList | null>(() => undefined);
    void stuck.desk.start();
    void stuck.desk.place(stuck.port, 2, signed(PLACE, OTHER));
    stuck.clock.advance(DESK_READY_WAIT_MS);
    expect(stuck.port.results).toEqual([{ id: 2, key: OTHER, outcome: refused("not_connected") }]);
  });

  test("탭 A가 주문을 내고 닫혀도 워커가 결과를 감사에 보고하고 모든 포트에 방송한다", async () => {
    const r = await armed();
    await r.desk.place(r.port, 1, signed(PLACE));
    r.port.live = false;
    r.desk.drop(r.port);
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000888") });
    expect(r.port.results).toEqual([]);
    expect(r.broadcasts).toContainEqual({ type: "order_result", key: KEY, outcome: accepted("0000888") });
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "accepted", orderNo: "0000888" }, resolution: undefined }]);
    expect(r.storage.records[0]).toMatchObject({ key: KEY, state: "reported" });
  });

  test("잠그면 sent 주문은 일지에 남기고 결과 모름으로 답하며, settled 보고는 잠금 중에도 유지되고 새 주문은 not_connected다", async () => {
    const r = await armed();
    r.audit.resultOk = false;
    await r.desk.place(r.port, 1, signed(PLACE, KEY));
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000111") });
    expect(r.storage.records.find((record) => record.key === KEY)?.state).toBe("settled");

    await r.desk.place(r.port, 2, signed(PLACE, OTHER));
    r.desk.lock();
    expect(r.port.results.find((reply) => reply.id === 2)).toEqual({ id: 2, key: OTHER, outcome: refused("unknown", true) });
    expect(r.storage.records.find((record) => record.key === OTHER)?.state).toBe("sent");
    expect(r.storage.records.find((record) => record.key === KEY)?.state).toBe("settled");

    await r.desk.place(r.port, 3, signed(PLACE, "order-key-0000000003"));
    expect(r.port.results.find((reply) => reply.id === 3)?.outcome).toEqual(refused("not_connected"));

    r.audit.resultOk = true;
    await r.desk.onEvent({ type: "order_result", key: OTHER, outcome: accepted("0000222") });
    expect(r.storage.records.find((record) => record.key === OTHER)?.state).toBe("reported");

    await r.desk.start();
    expect(r.storage.records.find((record) => record.key === KEY)?.state).toBe("reported");
  });

  test("다시 켜졌을 때 일지 상태별 복구 표대로 처리하고 옛 레코드도 보수적으로 읽는다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    const keyClaimed = "order-key-0000000011";
    const keyPermitted = "order-key-0000000012";
    const keySent = "order-key-0000000013";
    const keySettled = "order-key-0000000014";
    const keyReported = "order-key-0000000015";
    const keyLegacyDone = "order-key-0000000016";
    const keyLegacyOpen = "order-key-0000000017";
    r.storage.records = [
      { key: keyClaimed, command: PLACE, atMs: 1, state: "claimed" },
      { key: keyPermitted, command: PLACE, atMs: 2, state: "permitted" },
      { key: keySent, command: PLACE, atMs: 3, state: "sent" },
      { key: keySettled, command: PLACE, atMs: 4, state: "settled", outcome: accepted("0000444"), auditResult: { result: "accepted", orderNo: "0000444" } },
      { key: keyReported, command: PLACE, atMs: 5, state: "reported", outcome: accepted("0000555") },
      { key: keyLegacyDone, command: PLACE, atMs: 6, outcome: accepted("0000666") } as unknown as JournalRecord,
      { key: keyLegacyOpen, command: PLACE, atMs: 7 } as unknown as JournalRecord,
    ];
    r.audit.open = { orders: [{ origin: "web", idempotencyKey: keySent, command: PLACE, atMs: 3 }], claimed: [] };
    await r.desk.start();
    await flush();

    expect(r.audit.results).toEqual([
      { key: keyClaimed, result: { result: "refused", code: "not_connected" }, resolution: undefined },
      { key: keyPermitted, result: { result: "refused", code: "not_connected" }, resolution: undefined },
      { key: keySettled, result: { result: "accepted", orderNo: "0000444" }, resolution: undefined },
    ]);
    expect(r.sent).toContainEqual({ type: "revive_orders", orders: [{ key: keySent, command: PLACE, atMs: 3 }], claimed: [] });
    const byKey = new Map(r.storage.records.map((record) => [record.key, record.state]));
    expect(byKey.get(keyClaimed)).toBe("reported");
    expect(byKey.get(keyPermitted)).toBe("reported");
    expect(byKey.get(keySent)).toBe("sent");
    expect(byKey.get(keySettled)).toBe("reported");
    expect(byKey.get(keyReported)).toBe("reported");

    await r.desk.place(r.port, 1, signed(PLACE, keyLegacyDone));
    await r.desk.place(r.port, 2, signed(PLACE, keyLegacyOpen));
    expect(r.port.results).toEqual([
      { id: 1, key: keyLegacyDone, outcome: accepted("0000666", true) },
      { id: 2, key: keyLegacyOpen, outcome: refused("unknown", true) },
    ]);
    expect(normalizeJournalRecord({ key: "k", command: PLACE, atMs: 1, outcome: accepted("1") }).state).toBe("reported");
    expect(normalizeJournalRecord({ key: "k", command: PLACE, atMs: 1 }).state).toBe("sent");
  });

  test("스위치가 꺼져 있으면 의도를 남기지 않고 거절하고, 켜면 서명·감사 뒤 엔진에 알린다", async () => {
    const r = rig();
    await r.desk.start();
    await r.desk.place(r.port, 1, signed(PLACE));
    expect(r.port.results[0]?.outcome).toEqual(refused("order_switch_off"));
    expect(r.audit.intents).toEqual([]);
    await r.desk.setSwitch(r.port, 2, switchSigned(true, 20));
    expect(r.audit.switches).toEqual([true]);
    expect(r.storage.switchState).toEqual({ enabled: true, signedAtMs: 20 });
    expect(r.sent).toEqual([{ type: "set_order_switch", enabled: true, signedAtMs: 20 }]);
    expect(r.port.dones).toEqual([2]);
    await r.desk.place(r.port, 3, signed(PLACE, OTHER));
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: OTHER, command: PLACE });
  });

  test("스위치를 켤 때 감사가 실패하면 켜지 않지만, 끌 때는 감사가 실패해도 끈다", async () => {
    const r = rig();
    await r.desk.start();
    r.audit.switchOk = false;
    await r.desk.setSwitch(r.port, 1, switchSigned(true));
    expect(r.port.fails).toEqual([[1, "rejected"]]);
    expect(r.sent).toEqual([]);
    expect(r.storage.switchState).toBeNull();
    await r.desk.setSwitch(r.port, 2, switchSigned(false, 30));
    expect(r.sent).toEqual([{ type: "set_order_switch", enabled: false, signedAtMs: 30 }]);
    expect(r.port.dones).toEqual([2]);
  });

  test("서버가 새 주문을 막거나 서명을 거절하면 엔진에 보내지 않고 그 사유를 돌려준다", async () => {
    const r = await armed();
    let n = 0;
    for (const code of ["unknown_pending", "idempotency_conflict", "stale_signature", "not_connected"] as const) {
      r.audit.intentAnswer = { ok: false, code };
      n += 1;
      await r.desk.place(r.port, n, signed(PLACE, "order-key-00000000" + String(n).padStart(2, "0")));
      expect(r.port.results.at(-1)?.outcome).toEqual(refused(code));
    }
    expect(r.sent).toEqual([]);
  });

  test("엔진이 거절하면 1904 중립 문구를 결과에 붙여 답하고 장부에도 보존한다", async () => {
    const r = await armed();
    await r.desk.place(r.port, 1, signed(PLACE));
    await r.desk.onEvent({ type: "order_refusal", key: KEY, text: "이 종목은 선택한 시장에서 주문할 수 없습니다" });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("business_rejected") });
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: refused("business_rejected"), text: "이 종목은 선택한 시장에서 주문할 수 없습니다" }]);
    await r.desk.place(r.port, 2, signed(PLACE));
    expect(r.port.results.at(-1)).toMatchObject({ id: 2, text: "이 종목은 선택한 시장에서 주문할 수 없습니다", outcome: refused("business_rejected") });
  });

  test("장부는 24시간이 지난 기록을 버린다", async () => {
    const r = await armed();
    await r.desk.place(r.port, 1, signed(PLACE));
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    r.clock.advance(JOURNAL_WINDOW_MS + 1);
    await r.desk.place(r.port, 2, signed(PLACE, OTHER));
    expect(r.storage.records.map((record) => record.key)).toEqual([OTHER]);
  });

  test("결과를 모르는 주문은 대조·사용자 확정으로 닫히고, 실패한 감사 결과는 다음 주문 전에 다시 보낸다", async () => {
    const r = await armed();
    await r.desk.place(r.port, 1, signed(PLACE));
    await r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "unknown" }, resolution: undefined });

    const resolution: SignedOrderResolution = { deviceKey: "D".repeat(43), idempotencyKey: KEY, orderNo: "0000555", signedAtMs: 9, signature: "S".repeat(86) };
    r.desk.resolve(r.port, 7, resolution);
    expect(r.sent.at(-1)).toEqual({ type: "resolve_order", key: KEY, orderNo: "0000555" });
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    expect(r.port.dones).toEqual([7]);
    expect(r.storage.records[0]?.state).toBe("reported");
    expect(r.broadcasts).toContainEqual({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    expect(r.audit.results.filter((item) => item.key === KEY).at(-1)).toEqual({ key: KEY, result: { result: "resolved", orderNo: "0000555", by: "user" }, resolution });

    r.audit.resultOk = false;
    await r.desk.place(r.port, 8, signed(PLACE, OTHER));
    await r.desk.onEvent({ type: "order_result", key: OTHER, outcome: accepted("0000666") });
    expect(r.storage.records.find((record) => record.key === OTHER)?.state).toBe("settled");
    r.audit.resultOk = true;
    r.clock.advance(RESULT_RETRY_MS);
    await flush();
    expect(r.storage.records.find((record) => record.key === OTHER)?.state).toBe("reported");
  });

  test("확정하려는 키가 대조 중이 아니면 거절로 답한다", async () => {
    const r = await armed();
    r.desk.resolve(r.port, 3, { deviceKey: "D".repeat(43), idempotencyKey: KEY, signedAtMs: 9, signature: "S".repeat(86) });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("business_rejected") });
    expect(r.port.fails).toEqual([[3, "rejected"]]);
  });

  test("409 unknown_pending이고 그 계좌에 쥔 주문이 없으면 열린 목록을 한 번만 읽어 되살리고, 엔진 밖 주문은 방송한다", async () => {
    const r = await armed();
    let unresolvedCalls = 0;
    const webKey = "order-key-0000000091";
    const appKey = "order-key-0000000092";
    r.audit.onUnresolved = () => {
      unresolvedCalls += 1;
      return Promise.resolve({
        orders: [
          { origin: "web", idempotencyKey: webKey, command: PLACE, atMs: 10 },
          { origin: "app", idempotencyKey: appKey, command: PLACE, atMs: 11 },
        ],
        claimed: ["0000001"],
      });
    };
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 10, signed(PLACE, KEY));
    await Promise.resolve();
    await Promise.resolve();
    expect(unresolvedCalls).toBe(1);
    expect(r.sent).toEqual([{ type: "revive_orders", orders: [{ key: webKey, command: PLACE, atMs: 10 }], claimed: ["0000001"] }]);
    expect(r.broadcasts).toContainEqual({ type: "order_unresolved", key: webKey, command: PLACE });
    expect(r.broadcasts).toContainEqual({ type: "order_unresolved", key: appKey, command: PLACE });
    expect(r.broadcasts).toContainEqual({ type: "order_outside_engine", key: appKey });

    await r.desk.place(r.port, 11, signed(PLACE, OTHER));
    await Promise.resolve();
    expect(unresolvedCalls).toBe(1);
  });

  test("엔진이 order_outside_engine을 내면 대기 중인 확정을 풀고 밖 주문 사건을 방송한다", async () => {
    const r = await armed();
    await r.desk.onEvent({ type: "order_unresolved", key: KEY, command: PLACE });
    r.desk.resolve(r.port, 12, { deviceKey: "D".repeat(43), idempotencyKey: KEY, signedAtMs: 9, signature: "S".repeat(86) });
    expect(r.sent.at(-1)).toEqual({ type: "resolve_order", key: KEY, orderNo: null });
    await r.desk.onEvent({ type: "order_outside_engine", key: KEY });
    expect(r.broadcasts).toContainEqual({ type: "order_outside_engine", key: KEY });
    expect(r.port.fails).toEqual([[12, "rejected"]]);
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: KEY, command: PLACE },
      { type: "order_outside_engine", key: KEY },
    ]);
  });
});

describe("결과 보고 뒤에만 울타리를 풀고 주문 대기 경로를 막지 않는다", () => {
  async function manualUnknown() {
    const r = await armed();
    await r.desk.place(r.port, 1, signed(PLACE));
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    await flush();
    r.broadcasts.length = 0;
    return r;
  }

  test("사용자 확정 보고가 일시 실패하면 방송·done 없이 실패로 답하고, 낡은 서명은 버리며, 새 서명으로 다시 확정하면 엔진에 다시 보내지 않고 보고 뒤 방송한다", async () => {
    const r = await manualUnknown();
    let serverUp = false;
    r.audit.resultOk = (request) => {
      if (request.resolution && r.clock.nowMs - request.resolution.signedAtMs > 30_000) return "resign";
      return serverUp ? "recorded" : "retry";
    };
    r.desk.resolve(r.port, 7, resolutionOf(r.clock.nowMs));
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    await flush();
    expect(r.port.dones).toEqual([]);
    expect(r.port.fails).toEqual([[7, "rejected"]]);
    expect(r.broadcasts.filter((event) => event.type === "order_resolved")).toEqual([]);
    expect(r.storage.records[0]).toMatchObject({ state: "settled", auditResult: { result: "resolved", orderNo: "0000555", by: "user" } });

    r.clock.advance(31_000);
    await flush();
    serverUp = true;
    r.clock.advance(60_000);
    await flush();
    expect(r.storage.records[0]?.state).toBe("settled");
    expect(r.storage.records[0]?.resolution).toBeUndefined();
    const attempts = r.audit.results.length;
    r.clock.advance(120_000);
    await flush();
    expect(r.audit.results.length).toBe(attempts);
    expect(r.broadcasts.filter((event) => event.type === "order_resolved")).toEqual([]);
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: KEY, command: PLACE },
      { type: "order_manual", key: KEY },
    ]);

    const fresh = resolutionOf(r.clock.nowMs);
    const sentBefore = r.sent.length;
    r.desk.resolve(r.port, 8, fresh);
    await flush();
    expect(r.sent.length).toBe(sentBefore);
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "resolved", orderNo: "0000555", by: "user" }, resolution: fresh });
    expect(r.port.dones).toEqual([8]);
    expect(r.broadcasts).toContainEqual({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    expect(r.storage.records[0]?.state).toBe("reported");
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("두 탭이 같은 주문을 동시에 확정하면 엔진에는 한 번 보내고 보고가 끝난 뒤 두 탭 모두에 done을 준다", async () => {
    const r = await manualUnknown();
    const other = new FakePort();
    r.desk.resolve(r.port, 1, resolutionOf(r.clock.nowMs));
    r.desk.resolve(other, 2, resolutionOf(r.clock.nowMs + 1));
    expect(r.sent.filter((command) => command.type === "resolve_order")).toHaveLength(1);
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    await flush();
    expect(r.port.dones).toEqual([1]);
    expect(other.dones).toEqual([2]);
    expect(r.audit.results.at(-1)?.resolution).toEqual(resolutionOf(r.clock.nowMs + 1));
  });

  test("의도가 409 device_key_required면 엔진에 보내지 않고 기록되지 않은 의도에 가짜 결과를 보고하지 않는다", async () => {
    const clock = new FakeClock();
    const storage = new Storage();
    storage.switchState = { enabled: true, signedAtMs: 5 };
    const paths: string[] = [];
    const sent: EngineOrderWire[] = [];
    const port = new FakePort();
    const desk = new OrderDesk<FakePort>({
      now: () => clock.nowMs,
      send: (command) => sent.push(command),
      audit: new DirectAudit({
        baseUrl: "https://app.synthetic.test",
        fetch: (url) => {
          const path = new URL(url).pathname;
          paths.push(path);
          const intent = path === "/v1/orders/intent";
          return Promise.resolve({ status: intent ? 409 : 200, text: () => Promise.resolve(intent ? '{"code":"device_key_required"}' : '{"orders":[],"claimed":[]}') });
        },
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      }),
      journal: new StoreOrderJournal(storage, () => clock.nowMs),
      switchStore: { load: storage.engineOrderSwitch, save: storage.saveEngineOrderSwitch },
      broadcast: () => undefined,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    await desk.start();
    await desk.place(port, 1, signed(PLACE));
    await flush();
    expect(paths.filter((path) => path === "/v1/orders/intent")).toHaveLength(1);
    expect(paths.filter((path) => path === "/v1/orders/result")).toEqual([]);
    expect(sent.filter((command) => command.type === "place_order")).toEqual([]);
    expect(port.results).toEqual([{ id: 1, key: KEY, outcome: refused("bad_signature") }]);
    expect(storage.records).toEqual([]);
  });

  test("느린 감사 보고가 있어도 시작과 새 주문은 그 보고를 기다리지 않는다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [
      { key: "order-key-0000000041", command: PLACE, atMs: 4, state: "settled", outcome: accepted("0000441"), auditResult: { result: "accepted", orderNo: "0000441" } },
      { key: "order-key-0000000042", command: PLACE, atMs: 4, state: "settled", outcome: accepted("0000442"), auditResult: { result: "accepted", orderNo: "0000442" } },
    ];
    r.audit.resultOk = () => new Promise<boolean>(() => undefined);
    void r.desk.start();
    await flush();
    expect(r.desk.currentStage).toBe("ready");
    void r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: KEY, command: PLACE });
  });

  test("의도 기록이 주문 대기 한도 안에 끝나지 않으면 엔진에 보내지 않고 연결 안 됨으로 답한다", async () => {
    const r = await armed();
    r.audit.intentAnswer = (attempt) => {
      r.clock.advance(attempt === 1 ? ORDER_SEND_DEADLINE_MS - 1 : 2);
      return attempt === 1 ? { ok: false, code: "not_connected" } : { ok: true, state: "duplicate" };
    };
    await r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    expect(r.sent).toEqual([]);
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: refused("not_connected") }]);
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "refused", code: "not_connected" }, resolution: undefined }]);
  });

  test("준비 중 스위치 켜기 뒤에 줄 선 주문은 스위치가 켜진 뒤 처리한다", async () => {
    const r = rig();
    let releaseOpen!: (list: OrderIntentOpenList | null) => void;
    let unresolvedAsked!: () => void;
    const asked = new Promise<void>((resolve) => (unresolvedAsked = resolve));
    r.audit.onUnresolved = () =>
      new Promise<OrderIntentOpenList | null>((resolve) => {
        releaseOpen = resolve;
        unresolvedAsked();
      });
    const starting = r.desk.start();
    void r.desk.setSwitch(r.port, 1, switchSigned(true, 20));
    void r.desk.place(r.port, 2, signed(PLACE));
    await asked;
    releaseOpen({ orders: [], claimed: [] });
    await starting;
    await flush();
    expect(r.port.dones).toEqual([1]);
    expect(r.port.results).toEqual([]);
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: KEY, command: PLACE });
  });

  test("되살린 주문·엔진 밖 주문·수동 확인 대상을 새 탭에 다시 알릴 목록으로 쥐고, 결과가 보고되면 뺀다", async () => {
    const r = await armed();
    const webKey = "order-key-0000000091";
    const appKey = "order-key-0000000092";
    r.audit.open = {
      orders: [
        { origin: "web", idempotencyKey: webKey, command: PLACE, atMs: 10 },
        { origin: "app", idempotencyKey: appKey, command: PLACE, atMs: 11 },
      ],
      claimed: [],
    };
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: webKey, command: PLACE },
      { type: "order_unresolved", key: appKey, command: PLACE },
      { type: "order_outside_engine", key: appKey },
    ]);
    await r.desk.onEvent({ type: "order_manual", key: webKey });
    expect(r.desk.replayEvents()[1]).toEqual({ type: "order_manual", key: webKey });
    await r.desk.onEvent({ type: "order_resolved", key: webKey, orderNo: null, by: "probe" });
    await flush();
    expect(r.audit.results.at(-1)).toEqual({ key: webKey, result: { result: "resolved", by: "probe" }, resolution: undefined });
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: appKey, command: PLACE },
      { type: "order_outside_engine", key: appKey },
    ]);
  });

  test("첫 의도가 duplicate면 결과 모름으로 답하고 엔진 밖 주문으로 알려 확인 중에 멈추지 않는다", async () => {
    const r = await armed();
    r.audit.intentAnswer = { ok: true, state: "duplicate" };
    await r.desk.place(r.port, 1, signed(PLACE));
    expect(r.port.results).toEqual([{ id: 1, key: KEY, outcome: refused("unknown", true) }]);
    expect(r.broadcasts).toEqual([
      { type: "order_unresolved", key: KEY, command: PLACE },
      { type: "order_outside_engine", key: KEY },
    ]);
    expect(r.sent).toEqual([]);
  });
});

describe("재기동·잠금 해제 뒤 열린 줄과 엔진 울타리", () => {
  test("결과가 이미 정해져 보고만 남은 주문은 재기동 때 엔진에 되살리지 않고 결과를 알린다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [{ key: KEY, command: PLACE, atMs: 3, state: "claimed" }];
    r.audit.open = { orders: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 3 }], claimed: [] };
    r.audit.resultOk = () => new Promise<boolean>(() => undefined);
    await r.desk.start();
    await flush();
    const revived = r.sent.filter((command) => command.type === "revive_orders");
    expect(revived.flatMap((command) => (command.type === "revive_orders" ? command.orders.map((order) => order.key) : []))).toEqual([]);
    expect(r.broadcasts).toContainEqual({ type: "order_result", key: KEY, outcome: refused("not_connected") });
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("사용자 확정이 서명 없이 남은 채 재기동하면 엔진에 되살리지 않고 수동 확인 줄로 알리며, 새 서명 확정은 감사 보고로 닫힌다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [{ key: KEY, command: PLACE, atMs: 3, state: "settled", outcome: accepted("0000555"), auditResult: { result: "resolved", orderNo: "0000555", by: "user" } }];
    r.audit.open = { orders: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 3 }], claimed: [] };
    await r.desk.start();
    await flush();
    expect(r.sent.filter((command) => command.type === "revive_orders")).toEqual([]);
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: KEY, command: PLACE },
      { type: "order_manual", key: KEY },
    ]);
    const fresh = resolutionOf(r.clock.nowMs);
    r.desk.resolve(r.port, 9, fresh);
    await flush();
    expect(r.sent.filter((command) => command.type === "resolve_order")).toEqual([]);
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "resolved", orderNo: "0000555", by: "user" }, resolution: fresh });
    expect(r.port.dones).toEqual([9]);
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("잠갔다 다시 열어도 엔진이 쥔 수동 확인 줄을 새 탭에 다시 알린다", async () => {
    const r = await armed();
    const webKey = "order-key-0000000091";
    r.audit.open = { orders: [{ origin: "web", idempotencyKey: webKey, command: PLACE, atMs: 10 }], claimed: [] };
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    await r.desk.onEvent({ type: "order_manual", key: webKey });
    r.desk.lock();
    await r.desk.start();
    await flush();
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: webKey, command: PLACE },
      { type: "order_manual", key: webKey },
    ]);
  });

  test("엔진 밖 주문 확인은 엔진에 보내지 않고 감사 보고로 닫아 새 탭에 다시 알리지 않으며, 서버 목록에서 빠진 줄은 재기동 때 버린다", async () => {
    const r = await armed();
    const appKey = "order-key-0000000092";
    const goneKey = "order-key-0000000093";
    r.audit.open = {
      orders: [
        { origin: "app", idempotencyKey: appKey, command: PLACE, atMs: 11 },
        { origin: "gateway", idempotencyKey: goneKey, command: PLACE, atMs: 12 },
      ],
      claimed: [],
    };
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    const resolution = { deviceKey: "D".repeat(43), idempotencyKey: appKey, signedAtMs: r.clock.nowMs, signature: "S".repeat(86) };
    r.desk.resolve(r.port, 2, resolution);
    await flush();
    expect(r.sent.filter((command) => command.type === "resolve_order")).toEqual([]);
    expect(r.audit.results.at(-1)).toEqual({ key: appKey, result: { result: "resolved", by: "user" }, resolution });
    expect(r.port.dones).toEqual([2]);
    expect(r.broadcasts).toContainEqual({ type: "order_resolved", key: appKey, orderNo: null, by: "user" });
    r.audit.open = { orders: [], claimed: [] };
    r.desk.lock();
    await r.desk.start();
    await flush();
    expect(r.desk.replayEvents()).toEqual([]);
  });
});

describe("리뷰 3 재현: 미해결 줄은 한 상태 기계에서만 바뀐다", () => {
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
  };
  const appKey = "order-key-0000000092";
  const outsideResolution = (signedAtMs: number): SignedOrderResolution => ({ deviceKey: "D".repeat(43), idempotencyKey: appKey, signedAtMs, signature: "S".repeat(86) });
  const listedWeb = (key: string): OrderIntentOpenList => ({ orders: [{ origin: "web", idempotencyKey: key, command: PLACE, atMs: 3 }], claimed: [] });

  async function withOutsideLine() {
    const r = await armed();
    r.audit.open = { orders: [{ origin: "app", idempotencyKey: appKey, command: PLACE, atMs: 11 }], claimed: [] };
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 1, signed(PLACE));
    await flush();
    expect(r.desk.replayEvents()).toContainEqual({ type: "order_outside_engine", key: appKey });
    return r;
  }

  test("F51-1 재기동 때 보고를 마친 대조 확정 주문은 늦게 온 서버 목록에 있어도 다시 알리지 않는다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [{ key: KEY, command: PLACE, atMs: 3, state: "settled", outcome: accepted("0000555"), auditResult: { result: "resolved", orderNo: "0000555", by: "probe" } }];
    const listed = deferred<OrderIntentOpenList | null>();
    r.audit.onUnresolved = () => listed.promise;
    const starting = r.desk.start();
    await flush();
    expect(r.storage.records[0]?.state).toBe("reported");
    listed.resolve(listedWeb(KEY));
    await starting;
    await flush();
    expect(r.broadcasts.filter((event) => event.type === "order_unresolved" || event.type === "order_manual")).toEqual([]);
    expect(r.sent.filter((command) => command.type === "revive_orders")).toEqual([]);
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("F51-7 서명과 함께 보고를 마친 사용자 확정은 재기동 뒤 수동 확인 줄로 되살아나지 않는다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [{ key: KEY, command: PLACE, atMs: 3, state: "settled", outcome: accepted("0000555"), auditResult: { result: "resolved", orderNo: "0000555", by: "user" }, resolution: resolutionOf(1) }];
    const listed = deferred<OrderIntentOpenList | null>();
    r.audit.onUnresolved = () => listed.promise;
    const starting = r.desk.start();
    await flush();
    expect(r.storage.records[0]?.state).toBe("reported");
    listed.resolve(listedWeb(KEY));
    await starting;
    await flush();
    expect(r.broadcasts.filter((event) => event.type === "order_unresolved" || event.type === "order_manual")).toEqual([]);
    expect(r.desk.replayEvents()).toEqual([]);
    await r.desk.place(r.port, 2, signed(PLACE, OTHER));
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: OTHER, command: PLACE });
  });

  test("F51-2 재기동 중 목록을 받은 뒤 낡은 서명 보고가 재서명을 받으면 수동 확인 줄로 바꿔 알린다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.storage.records = [{ key: KEY, command: PLACE, atMs: 3, state: "settled", outcome: accepted("0000555"), auditResult: { result: "resolved", orderNo: "0000555", by: "user" }, resolution: resolutionOf(1) }];
    const answer = deferred<ResultAnswer>();
    r.audit.resultOk = () => answer.promise;
    r.audit.open = listedWeb(KEY);
    await r.desk.start();
    await flush();
    expect(r.desk.replayEvents()).toEqual([{ type: "order_unresolved", key: KEY, command: PLACE }]);
    answer.resolve("resign");
    await flush();
    expect(r.storage.records[0]?.resolution).toBeUndefined();
    expect(r.broadcasts).toContainEqual({ type: "order_manual", key: KEY });
    expect(r.desk.replayEvents()).toEqual([
      { type: "order_unresolved", key: KEY, command: PLACE },
      { type: "order_manual", key: KEY },
    ]);
  });

  test("F51-5 잠긴 사이 서버에서 사라진 줄은 재기동 때 지우면서 탭에 풀림을 알린다", async () => {
    const r = await armed();
    await r.desk.onEvent({ type: "order_unresolved", key: OTHER, command: PLACE });
    r.desk.lock();
    r.audit.open = { orders: [], claimed: [] };
    r.broadcasts.length = 0;
    await r.desk.start();
    await flush();
    expect(r.broadcasts).toEqual([{ type: "order_cleared", key: OTHER }]);
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("F51-4 준비 중 줄 선 엔진 밖 확인은 서버에서 먼저 풀린 키를 엔진에 보내 되살리지 않는다", async () => {
    const r = await withOutsideLine();
    r.desk.lock();
    const listed = deferred<OrderIntentOpenList | null>();
    r.audit.onUnresolved = () => listed.promise;
    const starting = r.desk.start();
    r.desk.resolve(r.port, 2, outsideResolution(r.clock.nowMs));
    listed.resolve({ orders: [], claimed: [] });
    await starting;
    await flush();
    expect(r.sent.filter((command) => command.type === "resolve_order")).toEqual([]);
    expect(r.port.fails).toContainEqual([2, "rejected"]);
    await r.desk.onEvent({ type: "order_outside_engine", key: appKey });
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("F51-3 잠금 전에 시작한 엔진 밖 보고의 늦은 실패는 해제 뒤 새 확정을 깨지 않는다", async () => {
    const r = await withOutsideLine();
    const first = deferred<ResultAnswer>();
    const second = deferred<ResultAnswer>();
    const answers = [first.promise, second.promise];
    r.audit.resultOk = () => answers.shift() ?? "recorded";
    r.desk.resolve(r.port, 2, outsideResolution(r.clock.nowMs));
    await flush();
    r.desk.lock();
    expect(r.port.fails).toEqual([[2, "unsupported"]]);
    await r.desk.start();
    await flush();
    r.desk.resolve(r.port, 3, outsideResolution(r.clock.nowMs + 1));
    await flush();
    first.resolve("retry");
    await flush();
    expect(r.port.fails).toEqual([[2, "unsupported"]]);
    second.resolve("recorded");
    await flush();
    expect(r.port.dones).toEqual([3]);
    expect(r.broadcasts).toContainEqual({ type: "order_resolved", key: appKey, orderNo: null, by: "user" });
    expect(r.desk.replayEvents()).toEqual([]);
  });

  test("F63 엔진 밖 확인은 결과를 한 번만 보내고, 실패하면 줄과 울타리를 그대로 둔다", async () => {
    const r = await withOutsideLine();
    r.audit.resultOk = false;
    r.desk.resolve(r.port, 2, outsideResolution(r.clock.nowMs));
    await flush();
    expect(r.audit.results.filter((item) => item.key === appKey)).toHaveLength(1);
    expect(r.port.fails).toEqual([[2, "rejected"]]);
    expect(r.desk.replayEvents()).toContainEqual({ type: "order_outside_engine", key: appKey });
    r.clock.advance(RESULT_RETRY_MAX_MS);
    await flush();
    expect(r.audit.results.filter((item) => item.key === appKey)).toHaveLength(1);
  });

  test("F68 잠금 전에 시작한 되살리기에 합류하지 않고 해제 뒤 재기동이 엔진에 다시 되살린다", async () => {
    const r = await armed();
    const webKey = "order-key-0000000091";
    const stale = deferred<OrderIntentOpenList | null>();
    r.audit.onUnresolved = () => stale.promise;
    r.audit.intentAnswer = { ok: false, code: "unknown_pending" };
    await r.desk.place(r.port, 1, signed(PLACE));
    r.desk.lock();
    r.audit.onUnresolved = () => null;
    r.audit.open = listedWeb(webKey);
    const starting = r.desk.start();
    await flush();
    stale.resolve(listedWeb(webKey));
    await starting;
    await flush();
    expect(r.sent).toContainEqual({ type: "revive_orders", orders: [{ key: webKey, command: PLACE, atMs: 3 }], claimed: [] });
    expect(r.desk.currentStage).toBe("ready");
  });

  test("엔진이 모르는 키에 order_outside_engine을 내도 새 줄을 만들지 않는다", async () => {
    const r = await armed();
    await r.desk.onEvent({ type: "order_outside_engine", key: KEY });
    expect(r.broadcasts).toEqual([]);
    expect(r.desk.replayEvents()).toEqual([]);
  });
});

describe("미해결 줄 상태 × 사건 전이 표", () => {
  const NOTICE_CODES = { order_unresolved: "U", order_manual: "M", order_outside_engine: "O", order_result: "R", order_resolved: "Rs", order_cleared: "C" } as const;
  const closing = { settled: "absent:R:-:rejected", reported: "absent:Rs:-:done", cleared: "absent:C:-:rejected" } as const;
  const TABLE: Record<LineState, Record<LineEventType, string>> = {
    absent: {
      unresolved: "probing:U:-:keep",
      revive: "probing:U:revive_in_engine:keep",
      manual: "manual:U,M:-:keep",
      outside: "outside:U,O:-:keep",
      disowned: "absent::-:keep",
      decided: "deciding:U:-:keep",
      unsigned: "signing:U,M:-:keep",
      settled: "absent:R:-:rejected",
      reported: "absent:Rs:-:done",
      cleared: "absent::-:keep",
      confirm: "absent::answer_rejected:keep",
      confirm_failed: "absent::-:rejected",
    },
    closed: {
      unresolved: "closed::-:keep",
      revive: "closed::-:keep",
      manual: "closed::-:keep",
      outside: "closed::-:keep",
      disowned: "closed::-:keep",
      decided: "closed::-:keep",
      unsigned: "closed::-:keep",
      settled: "closed::-:keep",
      reported: "closed::-:keep",
      cleared: "closed::-:keep",
      confirm: "closed::answer_closed:keep",
      confirm_failed: "closed::-:keep",
    },
    probing: {
      unresolved: "probing::-:keep",
      revive: "probing::revive_in_engine:keep",
      manual: "manual:M:-:keep",
      outside: "outside:O:-:rejected",
      disowned: "outside:O:-:rejected",
      decided: "deciding::-:keep",
      unsigned: "signing:M:-:rejected",
      ...closing,
      confirm: "probing::resolve_in_engine:keep",
      confirm_failed: "probing::-:rejected",
    },
    manual: {
      unresolved: "manual::-:keep",
      revive: "manual::revive_in_engine:keep",
      manual: "manual::-:keep",
      outside: "outside:O:-:rejected",
      disowned: "outside:O:-:rejected",
      decided: "deciding::-:keep",
      unsigned: "signing::-:rejected",
      ...closing,
      confirm: "manual::resolve_in_engine:keep",
      confirm_failed: "manual::-:rejected",
    },
    signing: {
      unresolved: "signing::-:keep",
      revive: "signing::-:keep",
      manual: "signing::-:keep",
      outside: "outside:O:-:rejected",
      disowned: "outside:O:-:rejected",
      decided: "deciding::-:keep",
      unsigned: "signing::-:rejected",
      ...closing,
      confirm: "signing::report_record:keep",
      confirm_failed: "signing::-:rejected",
    },
    deciding: {
      unresolved: "deciding::-:keep",
      revive: "deciding::-:keep",
      manual: "deciding::-:keep",
      outside: "outside:O:-:rejected",
      disowned: "outside:O:-:rejected",
      decided: "deciding::-:keep",
      unsigned: "signing:M:-:rejected",
      ...closing,
      confirm: "deciding::report_record:keep",
      confirm_failed: "deciding::-:rejected",
    },
    outside: {
      unresolved: "outside::-:keep",
      revive: "outside::-:keep",
      manual: "outside::-:keep",
      outside: "outside::-:keep",
      disowned: "outside::-:keep",
      decided: "outside::-:keep",
      unsigned: "outside::-:keep",
      ...closing,
      confirm: "outside::report_outside:keep",
      confirm_failed: "outside::-:rejected",
    },
  };

  test("모든 (상태, 사건) 조합의 다음 상태·탭 알림·엔진/감사 동작·확정 대기 처리가 표와 같다", () => {
    const actual: Record<string, Record<string, string>> = {};
    for (const state of LINE_STATES) {
      actual[state] = {};
      for (const event of LINE_EVENTS) {
        const moved = stepLine(state, event);
        actual[state]![event] = `${moved.next}:${moved.notify.map((notice) => NOTICE_CODES[notice]).join(",")}:${moved.act ?? "-"}:${moved.confirm}`;
      }
    }
    expect(actual).toEqual(TABLE);
  });

  async function staged(state: LineState) {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    const decided = (by: "probe" | "user"): JournalRecord => ({ key: KEY, command: PLACE, atMs: 3, state: "settled", outcome: accepted("0000555"), auditResult: { result: "resolved", orderNo: "0000555", by } });
    const answers: ResultAnswer[] = ["retry"];
    if (state === "closed") r.storage.records = [{ ...decided("probe"), state: "reported" }];
    if (state === "signing") r.storage.records = [decided("user")];
    if (state === "deciding") {
      r.storage.records = [decided("probe")];
      r.audit.resultOk = () => answers.shift() ?? "recorded";
    }
    r.audit.open = state === "absent" || state === "closed" ? { orders: [], claimed: [] } : listed(state === "outside" ? "app" : "web");
    await r.desk.start();
    await flush();
    if (state === "probing" || state === "manual") await r.desk.onEvent({ type: "order_unresolved", key: KEY, command: PLACE });
    if (state === "manual") await r.desk.onEvent({ type: "order_manual", key: KEY });
    r.sent.length = 0;
    r.audit.results.length = 0;
    r.broadcasts.length = 0;
    return r;
  }
  const listed = (origin: "web" | "app"): OrderIntentOpenList => ({ orders: [{ origin, idempotencyKey: KEY, command: PLACE, atMs: 3 }], claimed: [] });

  const CONFIRM_EFFECTS: Record<LineState, { readonly engine: number; readonly audit: number; readonly answer: "done" | "rejected" }> = {
    absent: { engine: 0, audit: 0, answer: "rejected" },
    closed: { engine: 0, audit: 0, answer: "done" },
    probing: { engine: 1, audit: 0, answer: "done" },
    manual: { engine: 1, audit: 0, answer: "done" },
    signing: { engine: 0, audit: 1, answer: "done" },
    deciding: { engine: 0, audit: 1, answer: "done" },
    outside: { engine: 0, audit: 1, answer: "done" },
  };

  test.each(LINE_STATES)("데스크에서 %s 줄을 확정하면 표의 동작대로 엔진 또는 감사에 한 번만 보내고 탭에 답한다", async (state) => {
    const r = await staged(state);
    const replayed = r.desk.replayEvents();
    expect(replayed.length > 0).toBe(state !== "absent" && state !== "closed");
    r.desk.resolve(r.port, 9, resolutionOf(r.clock.nowMs));
    await flush();
    if (CONFIRM_EFFECTS[state].engine > 0) await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    await flush();
    const effects = CONFIRM_EFFECTS[state];
    expect(r.sent.filter((command) => command.type === "resolve_order")).toHaveLength(effects.engine);
    expect(r.audit.results.filter((item) => item.result !== null && (item.result as { result: string }).result === "resolved")).toHaveLength(effects.audit + effects.engine);
    if (effects.answer === "done") {
      expect(r.port.dones).toEqual([9]);
      expect(r.broadcasts).toContainEqual({ type: "order_resolved", key: KEY, orderNo: "0000555", by: state === "closed" || state === "deciding" ? "probe" : "user" });
      expect(r.desk.replayEvents()).toEqual([]);
    } else {
      expect(r.port.fails).toEqual([[9, "rejected"]]);
    }
  });
});

describe("직접 감사 호출", () => {
  test("네 경로를 credentials: include로 직접 부르고 응답·오류·시간 초과를 옮긴다", async () => {
    const clock = new FakeClock();
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    let next: { status: number; body: string } | "fail" | "hang" = { status: 200, body: '{"state":"recorded"}' };
    const audit = new DirectAudit({
      baseUrl: "https://app.synthetic.test/",
      fetch: (url, init) => {
        calls.push({ url, init });
        if (next === "fail") return Promise.reject(new TypeError("net"));
        if (next === "hang") {
          return new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        const reply = next;
        return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
      },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    const req = { order: signed(PLACE), origin: "web" } as const;
    expect(await audit.intent(req)).toEqual({ ok: true, state: "recorded" });
    expect(calls[0]!.url).toBe("https://app.synthetic.test/v1/orders/intent");
    expect(calls[0]!.init).toMatchObject({ method: "POST", credentials: "include", headers: { "content-type": "application/json" } });

    next = { status: 409, body: '{"code":"unknown_pending"}' };
    expect(await audit.intent(req)).toEqual({ ok: false, code: "unknown_pending" });
    next = { status: 500, body: "oops" };
    expect(await audit.intent(req)).toEqual({ ok: false, code: "not_connected" });

    next = { status: 204, body: "" };
    expect(await audit.result({ idempotencyKey: KEY, result: { result: "duplicate" } })).toBe("recorded");
    next = { status: 404, body: "" };
    expect(await audit.result({ idempotencyKey: KEY, result: { result: "refused", code: "not_connected" } })).toBe("recorded");
    next = "fail";
    expect(await audit.result({ idempotencyKey: KEY, result: { result: "duplicate" } })).toBe("retry");

    next = { status: 204, body: "" };
    expect(await audit.switchChanged(switchSigned(true))).toBe(true);

    next = { status: 200, body: '{"orders":[],"claimed":[]}' };
    expect(await audit.unresolved()).toEqual({ orders: [], claimed: [] });
    expect(calls.at(-1)!.init).toMatchObject({ method: "GET", credentials: "include" });

    next = "hang";
    const timed = audit.result({ idempotencyKey: KEY, result: { result: "duplicate" } });
    clock.advance(AUDIT_TIMEOUT_MS);
    expect(await timed).toBe("retry");
  });

  test("409 device_key_required 의도는 not_connected가 아닌 서명 거절이고, 결과 보고는 기록·재시도·재서명으로 나뉜다", async () => {
    let next: { status: number; body: string } = { status: 409, body: '{"code":"device_key_required"}' };
    const audit = new DirectAudit({
      baseUrl: "https://app.synthetic.test",
      fetch: () => {
        const reply = next;
        return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
      },
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    expect(await audit.intent({ order: signed(PLACE), origin: "web" })).toEqual({ ok: false, code: "bad_signature" });
    const request = { idempotencyKey: KEY, result: { result: "resolved", orderNo: "0000555", by: "user" } as const, resolution: resolutionOf(9) };
    expect(await audit.result(request)).toBe("resign");
    next = { status: 401, body: '{"code":"stale_signature"}' };
    expect(await audit.result(request)).toBe("resign");
    next = { status: 401, body: '{"code":"bad_signature"}' };
    expect(await audit.result(request)).toBe("resign");
    next = { status: 409, body: '{"code":"result_conflict"}' };
    expect(await audit.result(request)).toBe("recorded");
    next = { status: 503, body: "" };
    expect(await audit.result(request)).toBe("retry");
  });
});

describe("순수 도우미", () => {
  test("같은 주문은 칸 순서와 undefined 칸에 상관없이 같다고 본다", () => {
    const shuffled = { quantity: 3, price: { price: 70000, kind: "limit" }, venue: "krx", side: "buy", symbol: "005930", target: { brokerAccount: "5000000100", broker: "kiwoom" }, type: "place" } as OrderCommand;
    expect(sameCommand(PLACE, shuffled)).toBe(true);
    expect(sameCommand(CANCEL, { ...CANCEL, quantity: undefined })).toBe(true);
    expect(sameCommand(PLACE, { ...PLACE, quantity: 4 })).toBe(false);
  });

  test("감사 결과는 접수·모름·거절로 나뉘고, 중복 접수는 duplicate 표시만 켠다", () => {
    expect(auditResultOf(accepted("1"))).toEqual({ result: "accepted", orderNo: "1" });
    expect(auditResultOf(refused("unknown", true))).toEqual({ result: "unknown" });
    expect(auditResultOf(refused("unknown", false))).toEqual({ result: "refused", code: "unknown" });
    expect(auditResultOf(refused("order_switch_off"))).toEqual({ result: "refused", code: "order_switch_off" });
    expect(asDuplicate(accepted("1"))).toEqual(accepted("1", true));
    expect(asDuplicate(refused("unknown", true))).toEqual(refused("unknown", true));
  });
});
