import { describe, expect, test } from "vitest";
import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpenList } from "../../api/generated/contract/OrderIntentOpenList";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { VaultFailure, VaultReply } from "../protocol";
import { StoreOrderJournal, type JournalStorage } from "./journal";
import { AUDIT_TIMEOUT_MS, JOURNAL_WINDOW_MS, OrderDesk, PortAudit, auditResultOf, asDuplicate, sameCommand, type IntentAnswer, type JournalRecord, type OrderAudit, type OrderSwitchState } from "./orders";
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

class Storage implements JournalStorage {
  records: JournalRecord[] = [];
  switchState: OrderSwitchState | null = null;
  orderJournal = () => Promise.resolve(this.records);
  saveOrderJournal = (records: readonly JournalRecord[]) => {
    this.records = [...records];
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
  intentAnswer: IntentAnswer = { ok: true, state: "recorded" };
  resultOk = true;
  switchOk = true;
  open: OrderIntentOpenList | null = { orders: [], claimed: [] };
  intent = (request: Parameters<OrderAudit["intent"]>[0]) => {
    this.intents.push({ key: request.order.idempotencyKey, origin: request.origin });
    return Promise.resolve(this.intentAnswer);
  };
  result = (request: Parameters<OrderAudit["result"]>[0]) => {
    this.results.push({ key: request.idempotencyKey, result: request.result, resolution: request.resolution });
    return Promise.resolve(this.resultOk);
  };
  switchChanged = (signedSwitch: SignedOrderSwitch) => {
    this.switches.push(signedSwitch.enabled);
    return Promise.resolve(this.switchOk);
  };
  unresolved = () => Promise.resolve(this.open);
}

function rig(options: { ready?: boolean } = {}) {
  const clock = new FakeClock();
  const storage = new Storage();
  const audit = new Audit();
  const sent: EngineOrderWire[] = [];
  const replies: VaultReply[] = [];
  const done: number[] = [];
  const failed: [number, VaultFailure][] = [];
  const ready = options.ready ?? true;
  const desk = new OrderDesk({
    now: () => clock.nowMs,
    engineReady: () => ready,
    send: (command) => sent.push(command),
    audit,
    journal: new StoreOrderJournal(storage, () => clock.nowMs),
    switchStore: { load: storage.engineOrderSwitch, save: storage.saveEngineOrderSwitch },
    reply: (message) => replies.push(message),
    done: (id) => done.push(id),
    fail: (id, code) => failed.push([id, code]),
  });
  const results = () => replies.filter((reply): reply is Extract<VaultReply, { type: "engine_order_result" }> => reply.type === "engine_order_result");
  return { clock, storage, audit, sent, replies, done, failed, desk, results };
}

async function armed() {
  const r = rig();
  r.storage.switchState = { enabled: true, signedAtMs: 5 };
  await r.desk.ready();
  r.sent.length = 0;
  return r;
}

describe("주문 데스크: 의도 먼저, 장부, 스위치", () => {
  test("의도가 기록돼야 엔진에 보내고, 엔진 결과가 오면 앱에 답한 뒤 감사 결과를 남긴다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    expect(r.audit.intents).toEqual([{ key: KEY, origin: "web" }]);
    expect(r.sent).toEqual([{ type: "place_order", key: KEY, command: PLACE }]);
    expect(r.results()).toEqual([]);
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.results()).toEqual([{ type: "engine_order_result", id: 1, key: KEY, outcome: accepted("0000999") }]);
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "accepted", orderNo: "0000999" }, resolution: undefined }]);
    expect((await r.storage.orderJournal())[0]?.outcome).toEqual(accepted("0000999"));
  });

  test("스위치가 꺼져 있으면 의도를 남기지 않고 거절하고, 켜면 서명·감사 뒤 엔진에 알린다", async () => {
    const r = rig();
    await r.desk.place(1, signed(PLACE));
    expect(r.results()[0]?.outcome).toEqual(refused("order_switch_off"));
    expect(r.audit.intents).toEqual([]);
    await r.desk.setSwitch(2, switchSigned(true, 20));
    expect(r.audit.switches).toEqual([true]);
    expect(r.storage.switchState).toEqual({ enabled: true, signedAtMs: 20 });
    expect(r.sent).toEqual([{ type: "set_order_switch", enabled: true, signedAtMs: 20 }]);
    expect(r.done).toEqual([2]);
    await r.desk.place(3, signed(PLACE, OTHER));
    expect(r.sent.at(-1)).toEqual({ type: "place_order", key: OTHER, command: PLACE });
  });

  test("계좌 사건은 그대로 앱에 넘긴다", async () => {
    const r = rig();
    const event: EngineOrderEvent = { type: "account", target: { broker: "kiwoom", brokerAccount: "5000000100" }, update: { type: "balance_changed" } };
    await r.desk.onEvent(event);
    expect(r.replies).toContainEqual({ type: "engine_order_event", event });
  });

  test("스위치를 켤 때 감사가 실패하면 켜지 않지만, 끌 때는 감사가 실패해도 끈다", async () => {
    const r = rig();
    r.audit.switchOk = false;
    await r.desk.setSwitch(1, switchSigned(true));
    expect(r.failed).toEqual([[1, "rejected"]]);
    expect(r.sent).toEqual([]);
    expect(r.storage.switchState).toBeNull();
    await r.desk.setSwitch(2, switchSigned(false, 30));
    expect(r.sent).toEqual([{ type: "set_order_switch", enabled: false, signedAtMs: 30 }]);
    expect(r.done).toEqual([2]);
  });

  test("서버가 새 주문을 막거나 서명을 거절하면 엔진에 보내지 않고 그 사유를 돌려준다", async () => {
    const r = await armed();
    let n = 0;
    for (const code of ["unknown_pending", "idempotency_conflict", "stale_signature", "not_connected"] as const) {
      r.audit.intentAnswer = { ok: false, code };
      n += 1;
      await r.desk.place(n, signed(PLACE, "order-key-00000000" + String(n).padStart(2, "0")));
      expect(r.results().at(-1)?.outcome).toEqual(refused(code));
    }
    expect(r.sent).toEqual([]);
  });

  test("서버에 이미 있는 의도(duplicate)인데 이 기기 장부에 없으면 보내지 않고 사람이 확인하도록 남긴다", async () => {
    const r = await armed();
    r.audit.intentAnswer = { ok: true, state: "duplicate" };
    await r.desk.place(1, signed(PLACE));
    expect(r.sent).toEqual([]);
    expect(r.results()[0]?.outcome).toEqual(refused("unknown", true));
  });

  test("같은 멱등 키는 끝난 결과를 duplicate로 다시 주고, 다른 내용이면 충돌이며, 진행 중이면 같은 결과를 기다린다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.place(2, signed(PLACE));
    expect(r.audit.intents).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
    await r.desk.place(3, signed(CANCEL));
    expect(r.results()).toEqual([{ type: "engine_order_result", id: 3, key: KEY, outcome: refused("idempotency_conflict") }]);
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.results().filter((reply) => reply.id !== 3).map((reply) => reply.id)).toEqual([1, 2]);
    await r.desk.place(4, signed(PLACE));
    expect(r.results().at(-1)).toEqual({ type: "engine_order_result", id: 4, key: KEY, outcome: accepted("0000999", true) });
    expect(r.audit.intents).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  test("엔진이 보내기 전에 거절하면 그 사유로 의도를 닫고, 1904 문구는 결과 옆에 붙어 앱에 간다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_refusal", key: KEY, text: "이 종목은 선택한 시장에서 주문할 수 없습니다" });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("business_rejected") });
    expect(r.results()).toEqual([{ type: "engine_order_result", id: 1, key: KEY, outcome: refused("business_rejected"), text: "이 종목은 선택한 시장에서 주문할 수 없습니다" }]);
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "refused", code: "business_rejected" }, resolution: undefined }]);
    await r.desk.place(2, signed(PLACE));
    expect(r.results().at(-1)).toMatchObject({ id: 2, text: "이 종목은 선택한 시장에서 주문할 수 없습니다", outcome: refused("business_rejected") });
  });

  test("엔진이 준비되지 않았으면 의도도 장부도 남기지 않고 not_connected로 답한다", async () => {
    const r = rig({ ready: false });
    await r.desk.place(1, signed(PLACE));
    expect(r.results()[0]?.outcome).toEqual(refused("not_connected"));
    expect(r.audit.intents).toEqual([]);
    expect(r.storage.records).toEqual([]);
  });

  test("장부는 24시간이 지난 기록을 버린다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    r.clock.advance(JOURNAL_WINDOW_MS + 1);
    await r.desk.place(2, signed(PLACE, OTHER));
    expect(r.storage.records.map((record) => record.key)).toEqual([OTHER]);
  });
});

describe("주문 데스크: 결과를 모르는 주문", () => {
  test("결과를 모르는 주문은 unknown으로 남기고, 대조가 끝나면 확정 결과를 서명 없이 남긴다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "unknown" }, resolution: undefined });
    const resolved: EngineOrderEvent = { type: "order_resolved", key: KEY, orderNo: "0000777", by: "probe" };
    await r.desk.onEvent(resolved);
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "resolved", orderNo: "0000777", by: "probe" }, resolution: undefined });
    expect(r.replies).toContainEqual({ type: "engine_order_event", event: resolved });
    expect((await r.storage.orderJournal())[0]?.outcome).toEqual(accepted("0000777"));
  });

  test("수동으로 넘긴 사건은 그대로 앱에 알리고 장부와 감사에는 아무것도 남기지 않는다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    const results = r.audit.results.length;
    const manual: EngineOrderEvent = { type: "order_manual", key: KEY };
    await r.desk.onEvent(manual);
    expect(r.replies).toContainEqual({ type: "engine_order_event", event: manual });
    expect(r.audit.results).toHaveLength(results);
  });

  test("내지 않은 것으로 확정되면 주문번호 없이 남기고 장부에는 다시 보낼 수 있는 실패로 둔다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: null, by: "probe" });
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "resolved", by: "probe" }, resolution: undefined });
    expect((await r.storage.orderJournal())[0]?.outcome).toEqual(refused("broker_unavailable"));
  });

  test("사용자 확정은 서명을 붙여 남기고 앱에 완료를 알린다. 다른 탭이 한 확정은 서명이 없어 남기지 않는다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_unresolved", key: KEY });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("unknown", true) });
    const resolution: SignedOrderResolution = { deviceKey: "D".repeat(43), idempotencyKey: KEY, orderNo: "0000555", signedAtMs: 9, signature: "S".repeat(86) };
    r.desk.resolve(7, resolution);
    expect(r.sent.at(-1)).toEqual({ type: "resolve_order", key: KEY, orderNo: "0000555" });
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
    expect(r.audit.results.at(-1)).toEqual({ key: KEY, result: { result: "resolved", orderNo: "0000555", by: "user" }, resolution });
    expect(r.done).toEqual([7]);
    const count = r.audit.results.length;
    await r.desk.onEvent({ type: "order_resolved", key: OTHER, orderNo: null, by: "user" });
    expect(r.audit.results).toHaveLength(count);
  });

  test("확정하려는 키가 대조 중이 아니면 거절로 답한다", async () => {
    const r = await armed();
    r.desk.resolve(3, { deviceKey: "D".repeat(43), idempotencyKey: KEY, signedAtMs: 9, signature: "S".repeat(86) });
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: refused("business_rejected") });
    expect(r.failed).toEqual([[3, "rejected"]]);
  });

  test("준비되면 저장된 스위치를 되돌리고, 서버가 아는 결과 없는 의도를 엔진에 되살린다", async () => {
    const r = rig();
    r.storage.switchState = { enabled: true, signedAtMs: 5 };
    r.audit.open = { orders: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 99 }], claimed: ["0000123"] };
    await r.desk.ready();
    expect(r.sent).toEqual([
      { type: "set_order_switch", enabled: true, signedAtMs: 5 },
      { type: "revive_orders", orders: [{ key: KEY, command: PLACE, atMs: 99 }], claimed: ["0000123"] },
    ]);
    await r.desk.onEvent({ type: "order_resolved", key: KEY, orderNo: "0000321", by: "fill_notice" });
    expect(r.audit.results).toEqual([{ key: KEY, result: { result: "resolved", orderNo: "0000321", by: "fill_notice" }, resolution: undefined }]);
  });

  test("서버 목록을 못 받으면 되살리기를 건너뛰고, 아무것도 없으면 엔진에 보내지 않는다", async () => {
    const r = rig();
    r.audit.open = null;
    await r.desk.ready();
    r.audit.open = { orders: [], claimed: [] };
    await r.desk.ready();
    expect(r.sent).toEqual([]);
  });

  test("감사 결과를 남기지 못하면 쌓아 두었다가 다음 주문 전에 다시 보낸다", async () => {
    const r = await armed();
    r.audit.resultOk = false;
    await r.desk.place(1, signed(PLACE));
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.audit.results).toHaveLength(1);
    r.audit.resultOk = true;
    await r.desk.place(2, signed(PLACE, OTHER));
    expect(r.audit.results.map((item) => item.key)).toEqual([KEY, KEY]);
    expect(r.audit.intents.map((item) => item.key)).toEqual([KEY, OTHER]);
  });

  test("잠그면 진행 중 추적과 스위치 기억을 버려 다시 인사할 때까지 주문이 막힌다", async () => {
    const r = await armed();
    await r.desk.place(1, signed(PLACE));
    r.desk.lock();
    await r.desk.onEvent({ type: "order_result", key: KEY, outcome: accepted("0000999") });
    expect(r.results()).toEqual([]);
    await r.desk.place(2, signed(PLACE, OTHER));
    expect(r.results().at(-1)?.outcome).toEqual(refused("order_switch_off"));
  });
});

describe("감사 중계", () => {
  function relay() {
    const clock = new FakeClock();
    const calls: { id: number; kind: string }[] = [];
    const audit = new PortAudit({ post: (id, call) => calls.push({ id, kind: call.kind }), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    return { clock, calls, audit };
  }

  test("의도 응답은 200 recorded·duplicate이면 통과하고, 서버 거절 코드는 사유로 옮기며, 그 밖은 not_connected다", async () => {
    const r = relay();
    const request = { order: signed(PLACE), origin: "web" } as const;
    const ask = async (status: number, body: unknown) => {
      const pending = r.audit.intent(request);
      r.audit.answer(r.calls.at(-1)!.id, { status, body });
      return pending;
    };
    expect(await ask(200, { state: "recorded" })).toEqual({ ok: true, state: "recorded" });
    expect(await ask(200, { state: "duplicate" })).toEqual({ ok: true, state: "duplicate" });
    expect(await ask(409, { code: "unknown_pending" })).toEqual({ ok: false, code: "unknown_pending" });
    expect(await ask(409, { code: "idempotency_conflict" })).toEqual({ ok: false, code: "idempotency_conflict" });
    expect(await ask(401, { code: "stale_signature" })).toEqual({ ok: false, code: "stale_signature" });
    expect(await ask(401, { code: "bad_signature" })).toEqual({ ok: false, code: "bad_signature" });
    expect(await ask(500, { code: "oops" })).toEqual({ ok: false, code: "not_connected" });
    expect(await ask(200, { state: "weird" })).toEqual({ ok: false, code: "not_connected" });
  });

  test("응답이 제한 시간 안에 오지 않으면 실패로 끝내고, 늦게 온 응답은 무시한다", async () => {
    const r = relay();
    const pending = r.audit.result({ idempotencyKey: KEY, result: { result: "duplicate" } });
    r.clock.advance(AUDIT_TIMEOUT_MS);
    expect(await pending).toBe(false);
    expect(() => r.audit.answer(r.calls[0]!.id, { status: 204, body: null })).not.toThrow();
  });

  test("미해결 목록은 모양이 맞는 200만 받고, 잠그면 기다리던 요청을 모두 실패로 끝낸다", async () => {
    const r = relay();
    const bad = r.audit.unresolved();
    r.audit.answer(r.calls[0]!.id, { status: 200, body: { orders: "x", claimed: [] } });
    expect(await bad).toBeNull();
    const good = r.audit.unresolved();
    r.audit.answer(r.calls[1]!.id, { status: 200, body: { orders: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 5 }], claimed: ["1"] } });
    expect((await good)?.claimed).toEqual(["1"]);
    const waiting = r.audit.switchChanged(switchSigned(true));
    r.audit.abandon();
    expect(await waiting).toBe(false);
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
