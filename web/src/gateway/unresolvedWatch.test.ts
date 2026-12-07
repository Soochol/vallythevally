import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import { STAGE_SHOW_AFTER_MS } from "../features/order/orderStage";
import { linesOf, settledKey, useUnresolvedStore } from "../features/order/unresolved";
import { FakeLedgerServer } from "../vault/engine/orderAuditFake";
import { LEDGER_POLL_MS } from "../vault/engine/orderBudget";
import { FakeClock } from "../vault/engine/testkit";
import type { DeskEvent } from "../vault/engine/types";
import { watchLedger } from "./unresolvedWatch";

const ACCOUNT = "kiwoom:5000000100";
const PLACE: OrderCommand = { type: "place", target: { broker: "kiwoom", brokerAccount: "5000000100" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

function rig() {
  const clock = new FakeClock();
  const server = new FakeLedgerServer();
  const heard: number[] = [];
  let emit: (event: DeskEvent) => void = () => undefined;
  const watch = watchLedger({
    events: (handler) => {
      emit = handler;
      return () => {
        emit = () => undefined;
      };
    },
    audit: server,
    heard: (version) => heard.push(version),
    now: () => clock.nowMs,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const lines = () => linesOf(useUnresolvedStore.getState(), ACCOUNT);
  return { clock, server, heard, watch, emit: (event: DeskEvent) => emit(event), lines };
}

beforeEach(() => useUnresolvedStore.getState().reset());
afterEach(() => useUnresolvedStore.getState().reset());

describe("장부 감시", () => {
  test("처음 한 번 장부를 읽고, 열린 줄이 없으면 주기 읽기를 하지 않는다 (§6.2)", async () => {
    const r = rig();
    await flush();
    expect(r.server.count("ledger")).toBe(1);
    r.clock.advance(LEDGER_POLL_MS * 10);
    await flush();
    expect(r.server.count("ledger")).toBe(1);
    r.watch.stop();
  });

  test("워커가 넘긴 스냅샷과 엔진 보기를 그대로 쓰고, 1.5초 뒤에야 줄을 그린다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.emit({ type: "order_view", key: "a", view: "manual" });
    expect(r.lines()).toEqual([]);
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines().map((line) => [line.key, line.stage])).toEqual([["a", "manual"]]);
    r.watch.stop();
  });

  test("그려진 줄이 있는 동안만 5초마다 읽고, 서버에서 닫히면 결과를 물어 확정 줄로 바꾼다 (F50·F62)", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    const reads = r.server.count("ledger");
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", orderNo: "0000555", by: "probe" } });
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(r.server.count("ledger")).toBeGreaterThan(reads);
    await flush();
    expect(r.lines().map((line) => [line.key, line.stage, line.closed])).toEqual([["a", "resolved", { kind: "placed", orderNo: "0000555" }]]);
    expect(r.heard.at(-1)).toBe(r.server.version);
    const settled = r.server.count("ledger");
    r.clock.advance(LEDGER_POLL_MS * 4);
    await flush();
    expect(r.server.count("ledger")).toBe(settled);
    r.watch.stop();
  });

  test("다른 기기 변화는 박동 버전이 캐시보다 높을 때만 읽는다 (Q5)", async () => {
    const r = rig();
    await flush();
    const reads = r.server.count("ledger");
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.server.open("other", PLACE, "app");
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads + 1);
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines().map((line) => [line.key, line.stage])).toEqual([["other", "outside"]]);
    r.watch.stop();
  });

  test("읽기 중 새 주문의 더 높은 스냅샷이 오면 늦게 온 옛 읽기 답은 버려진다 (F74, 불변식 f)", async () => {
    const r = rig();
    await flush();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = r.server.ledger.bind(r.server);
    const stale = await read([]);
    r.server.ledger = async () => {
      await gate;
      return stale;
    };
    const reading = r.watch.refresh();
    r.server.open("fresh", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    release();
    await reading;
    expect(useUnresolvedStore.getState().ledger?.open.map((row) => row.idempotencyKey)).toEqual(["fresh"]);
    r.watch.stop();
  });

  test("엔진이 내려가면 보기를 지워 웹 주문 줄은 수동 확정으로 보이고, 다시 뜨면 한 번 읽는다", async () => {
    const r = rig();
    r.watch.engineUp(true);
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.emit({ type: "order_view", key: "a", view: "probing" });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines()[0]?.stage).toBe("checking");
    r.watch.engineUp(false);
    expect(r.lines()[0]?.stage).toBe("manual");
    const reads = r.server.count("ledger");
    r.watch.engineUp(true);
    await flush();
    expect(r.server.count("ledger")).toBe(reads + 1);
    r.watch.stop();
  });
});

describe("교차 실행에서 찾은 감시 결함", () => {
  test("F88 워커가 알린 결과는 확정 줄이 된다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.emit({ type: "order_closed", key: "a", result: { result: "accepted", orderNo: "0000555" } });
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000555" });
    r.watch.stop();
  });

  test("F89 물은 키가 아직 열려 있으면 닫힐 때까지 다음 읽기에서 다시 묻는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.watch.refresh(["a"]);
    await flush();
    expect(settledKey(useUnresolvedStore.getState(), "a")).toBe(false);
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000556" } });
    await r.watch.refresh();
    await flush();
    expect(settledKey(useUnresolvedStore.getState(), "a")).toBe(true);
    r.watch.stop();
  });

  test("F88 번호 없이 닫힌 줄은 다음 읽기에서 다시 물어 서버가 번호로 바꾼 결과를 받는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.watch.refresh();
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    useUnresolvedStore.getState().close("a", { result: "resolved", by: "user" });
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", orderNo: "0000557", by: "probe" } });
    await r.watch.refresh();
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000557" });
    r.watch.stop();
  });

  test("F101 열린 줄이 없는 장부의 버전이 오르면 번호 없이 닫힌 줄의 결과를 다시 물어, 늦게 기록된 주문번호를 받는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view.kind).not.toBe("placed");
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000559" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000559" });
    r.watch.stop();
  });

  test("F101 번호 없이 닫힌 줄을 다시 묻는 읽기가 실패하면 열린 줄이 없어도 잠시 뒤 다시 묻는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000560" } });
    r.server.down = true;
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view.kind).not.toBe("placed");
    r.server.down = false;
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000560" });
    r.watch.stop();
  });

  test("F101 같은 버전이 다시 와도 읽지 않는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    const reads = r.server.count("ledger");
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.watch.stop();
  });

  test("F96 확정 응답의 스냅샷도 감시를 거쳐 빠진 줄의 결과를 묻고 워커에 버전을 알린다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.server.open("b", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "b", result: { result: "accepted", orderNo: "0000558" } });
    const end = await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    if (end.kind !== "recorded") throw new Error("not recorded");
    r.watch.apply(end.ledger);
    await flush();
    expect(useUnresolvedStore.getState().closed["b"]?.view).toEqual({ kind: "placed", orderNo: "0000558" });
    expect(r.heard).toContain(end.ledger.version);
    r.watch.stop();
  });
});
