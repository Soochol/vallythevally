import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import { CLOSED_SHOW_MS, STAGE_SHOW_AFTER_MS } from "./orderStage";
import { watchLedger } from "../../gateway/unresolvedWatch";
import { ORDER_ANSWER_LATEST_MS } from "../../api/generated/orderAnswerLimit";
import { ORDER_WINDOW_MS } from "../../vault/engine/orderLedger";
import { closedResultOf, createOrderFence, holdsOrders, linesOf, nextRevealMs, RECHECK_MS, recheckedKeys, settledKey, useUnresolvedStore } from "./unresolved";

const ACCOUNT = "kiwoom:5000000100";
const place = (brokerAccount = "5000000100"): OrderCommand => ({ type: "place", target: { broker: "kiwoom", brokerAccount }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 });
const row = (key: string, origin: OrderIntentOpen["origin"] = "web", command: OrderCommand = place()): OrderIntentOpen => ({ origin, idempotencyKey: key, command, atMs: 1, sendStarted: true, unknownReported: false });
const snap = (version: number, ...open: OrderIntentOpen[]): OrderLedgerSnapshot => ({ version, open, claimed: [] });
const store = () => useUnresolvedStore.getState();
const lines = () => linesOf(store(), ACCOUNT);
const T0 = 100_000;

beforeEach(() => {
  vi.useFakeTimers();
  store().reset();
});
afterEach(() => {
  store().reset();
  vi.useRealTimers();
});

describe("탭 장부 캐시", () => {
  test("줄은 서버 스냅샷의 열린 Place에서만 나오고, 1.5초가 지나야 그려진다", () => {
    store().applyLedger(snap(1, row("a")), T0);
    expect(lines()).toEqual([]);
    expect(nextRevealMs(store())).toBe(T0 + STAGE_SHOW_AFTER_MS);
    store().tick(T0 + STAGE_SHOW_AFTER_MS);
    expect(lines().map((line) => [line.key, line.stage])).toEqual([["a", "manual"]]);
    store().setEngineUp(true);
    expect(lines().map((line) => [line.key, line.stage])).toEqual([["a", "checking"]]);
    expect(lines()[0]).toMatchObject({ symbol: "005930", side: "buy", quantity: 3, price: 71_500, closed: null });
  });

  test("정상 주문처럼 1.5초 안에 닫힌 행은 줄도, 결과 묻기도 남기지 않는다", () => {
    store().applyLedger(snap(1, row("a")), T0);
    store().applyLedger(snap(2), T0 + 40);
    expect(lines()).toEqual([]);
    expect(store().gone).toEqual({});
  });

  test("낮은 버전은 버리고 같거나 높은 버전은 통째로 갈아 끼운다 (불변식 a·f, F74)", () => {
    store().applyLedger(snap(5, row("fresh")), T0);
    expect(store().applyLedger(snap(4), T0)).toBe(false);
    expect(holdsOrders(store(), ACCOUNT)).toBe(true);
    expect(store().applyLedger(snap(5), T0)).toBe(true);
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
  });

  test("단계는 서버 행과 엔진 보기로 계산하고 엔진이 내려가면 보기는 지운다", () => {
    store().applyLedger(snap(1, row("a"), row("b"), row("c", "app"), row("d")), T0);
    store().tick(T0 + STAGE_SHOW_AFTER_MS);
    store().setEngineUp(true);
    store().view("a", "manual");
    store().view("b", "probing");
    store().view("d", "accepted");
    store().view("a", "probing");
    expect(lines().map((line) => [line.key, line.stage])).toEqual([["a", "checking"], ["b", "checking"], ["c", "outside"], ["d", "recording"]]);
    store().setEngineUp(false);
    expect(lines().map((line) => [line.key, line.stage])).toEqual([["a", "manual"], ["b", "manual"], ["c", "outside"], ["d", "manual"]]);
  });

  test("그려진 줄이 스냅샷에서 빠지면 결과를 물을 키로 남고, 받은 결과는 30초 확정 줄이 된다", () => {
    store().applyLedger(snap(1, row("a")), T0);
    store().tick(T0 + STAGE_SHOW_AFTER_MS);
    store().applyLedger(snap(2), T0 + STAGE_SHOW_AFTER_MS);
    expect(Object.keys(store().gone)).toEqual(["a"]);
    store().close("a", { result: "accepted", orderNo: "0000555" });
    expect(store().gone).toEqual({});
    expect(lines().map((line) => [line.stage, line.closed])).toEqual([["resolved", { kind: "placed", orderNo: "0000555" }]]);
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000555" });
    vi.advanceTimersByTime(CLOSED_SHOW_MS);
    expect(lines()).toEqual([]);
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000555" });
  });

  test("1.5초 안에 받은 정상 접수·거절은 확정 줄을 만들지 않고 결과만 기억한다", () => {
    store().applyLedger(snap(1, row("a"), row("b")), T0);
    store().close("a", { result: "accepted", orderNo: "0000555" }, T0 + 40);
    store().close("b", { result: "refused", code: "business_rejected" }, T0 + STAGE_SHOW_AFTER_MS - 1);
    store().tick(T0 + STAGE_SHOW_AFTER_MS - 1);
    expect(lines()).toEqual([]);
    expect(store().closed).toEqual({});
    expect(settledKey(store(), "a")).toBe(true);
    expect(closedResultOf("b")).toEqual({ kind: "not_placed" });
    store().applyLedger(snap(2), T0 + STAGE_SHOW_AFTER_MS - 1);
    expect(store().gone).toEqual({});
    expect(lines()).toEqual([]);
  });

  test("그려진 줄은 스냅샷에 남아 있는 채 결과를 받아도 확정 줄이 된다", () => {
    store().applyLedger(snap(1, row("a")), T0);
    store().close("a", { result: "accepted", orderNo: "0000555" }, T0 + STAGE_SHOW_AFTER_MS);
    expect(store().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000555" });
  });

  test("다른 기기 주문의 사용자 확인은 확인함으로, 웹 주문의 번호 없는 확정은 주문되지 않음으로 남는다 (Q2)", () => {
    store().applyLedger(snap(1, row("app-key", "app"), row("web-key")), T0);
    store().close("app-key", { result: "resolved", by: "user" });
    store().close("web-key", { result: "resolved", by: "user" });
    expect(store().closed["app-key"]?.view).toEqual({ kind: "acknowledged" });
    expect(store().closed["web-key"]?.view).toEqual({ kind: "not_placed" });
  });

  test("울타리 띠는 캐시에서 계산되어 풀리면 같이 사라진다 (F46)", () => {
    store().applyLedger(snap(1, row("a"), row("b", "web", place("5000000200"))), T0);
    expect(holdsOrders(store(), ACCOUNT)).toBe(true);
    expect(holdsOrders(store(), ACCOUNT, "a")).toBe(false);
    store().applyLedger(snap(2, row("b", "web", place("5000000200"))), T0);
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
  });

  test("확정 응답은 결과를 줄로 남기고 스냅샷을 갈아 끼운 뒤 워커에 버전 숫자만 알린다", () => {
    const heard: number[] = [];
    const fence = createOrderFence({ engineRoute: () => true, apply: (ledger) => store().applyLedger(ledger) && heard.push(ledger.version) });
    store().applyLedger(snap(3, row("a")), T0);
    fence.settled("a", { result: "resolved", orderNo: "0000777", by: "user" }, snap(4));
    expect(fence.held(ACCOUNT, null)).toBe(false);
    expect(fence.closedOf("a")).toEqual({ kind: "placed", orderNo: "0000777" });
    expect(heard).toEqual([4]);
    fence.settled("a", null, snap(2, row("a")));
    expect(heard).toEqual([4]);
    expect(fence.held(ACCOUNT, null)).toBe(false);
  });
});

describe("진행 중 주문은 울타리가 아니다", () => {
  const flying = { ...row("a"), atMs: T0 };

  test("응답 마감 전에는 막지 않고, 마감 시각에 다시 그리도록 알린다", () => {
    store().applyLedger(snap(1, flying), T0);
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
    store().tick(T0 + STAGE_SHOW_AFTER_MS);
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
    expect(nextRevealMs(store())).toBe(T0 + ORDER_ANSWER_LATEST_MS);
    store().tick(T0 + ORDER_ANSWER_LATEST_MS);
    expect(holdsOrders(store(), ACCOUNT)).toBe(true);
  });

  test("서버가 결과 모름을 받았거나 엔진이 확인·수동으로 쥔 행은 바로 막는다", () => {
    store().applyLedger(snap(1, { ...flying, unknownReported: true }), T0);
    expect(holdsOrders(store(), ACCOUNT)).toBe(true);
    for (const view of ["probing", "manual"] as const) {
      store().reset();
      store().applyLedger(snap(1, flying), T0);
      store().view("a", view);
      expect(holdsOrders(store(), ACCOUNT)).toBe(true);
    }
    store().reset();
    store().applyLedger(snap(1, flying), T0);
    store().view("a", "accepted");
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
  });
});

describe("교차 실행에서 찾은 탭 장부 결함", () => {
  test("F88 늦게 온 번호 없는 확정은 주문번호 있는 결과를 덮지 않고, 번호 있는 결과는 번호 없는 확정 줄을 고친다", () => {
    store().applyLedger(snap(1, row("a"), row("b")), T0);
    store().close("a", { result: "resolved", orderNo: "0000901", by: "probe" });
    store().close("a", { result: "resolved", by: "user" });
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000901" });
    expect(store().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000901" });
    store().close("b", { result: "resolved", by: "user" });
    store().close("b", { result: "resolved", orderNo: "0000902", by: "probe" });
    expect(store().closed["b"]?.view).toEqual({ kind: "placed", orderNo: "0000902" });
    expect(closedResultOf("b")).toEqual({ kind: "placed", orderNo: "0000902" });
  });

  test("F88 번호 없는 확정 응답은 서버가 그사이 주문번호로 바꿨는지 한 번 더 묻는다", () => {
    const asked: string[] = [];
    const fence = createOrderFence({ engineRoute: () => true, ask: (key) => asked.push(key) });
    store().applyLedger(snap(5), T0);
    fence.settled("late", { result: "resolved", by: "user" }, snap(3, row("late")));
    fence.settled("numbered", { result: "resolved", orderNo: "0000905", by: "user" }, snap(4));
    expect(asked).toEqual(["late"]);
  });

  test("F89 탭이 열린 행을 본 적 없는 키도 결과를 받으면 답 못 받은 띠가 풀린다", () => {
    store().applyLedger(snap(1), T0);
    expect(settledKey(store(), "never-seen")).toBe(false);
    store().close("never-seen", { result: "accepted", orderNo: "0000903" });
    expect(settledKey(store(), "never-seen")).toBe(true);
  });

  test("F87 24시간 창을 넘긴 열린 행은 울타리도 줄도 만들지 않는다", () => {
    const later = T0 + ORDER_WINDOW_MS + 1;
    store().applyLedger(snap(1, { ...row("old"), atMs: T0, unknownReported: true }), T0 + 10);
    expect(holdsOrders(store(), ACCOUNT)).toBe(true);
    expect(createOrderFence({ engineRoute: () => true, now: () => later }).held(ACCOUNT, null)).toBe(false);
    store().tick(later + STAGE_SHOW_AFTER_MS);
    expect(holdsOrders(store(), ACCOUNT)).toBe(false);
    expect(lines()).toEqual([]);
  });

  test("F105 같은 결과를 다시 받아도 확정 줄의 만료와 다시 묻는 기한은 처음 확정부터 센다", () => {
    store().applyLedger(snap(1, row("a")), T0 - STAGE_SHOW_AFTER_MS);
    const result = { result: "resolved", by: "probe" } as const;
    store().close("a", result, T0);
    vi.advanceTimersByTime(CLOSED_SHOW_MS - 5_000);
    store().close("a", result, T0 + CLOSED_SHOW_MS - 5_000);
    vi.advanceTimersByTime(5_000);
    expect(store().closed["a"]).toBeUndefined();
    store().close("a", result, T0 + RECHECK_MS);
    expect(recheckedKeys(T0 + RECHECK_MS, 10)).toEqual(["a"]);
    expect(recheckedKeys(T0 + RECHECK_MS + 1, 10)).toEqual([]);
  });

  test("F105 만료되거나 닫은 확정 줄은 같은 결과를 다시 받아도 되살아나지 않는다", () => {
    store().applyLedger(snap(1, row("a"), row("b")), T0 - STAGE_SHOW_AFTER_MS);
    const result = { result: "resolved", by: "probe" } as const;
    store().close("a", result, T0);
    store().close("b", result, T0);
    store().dismiss("b");
    vi.advanceTimersByTime(CLOSED_SHOW_MS);
    store().close("a", result, T0 + CLOSED_SHOW_MS);
    store().close("b", result, T0 + CLOSED_SHOW_MS);
    expect(store().closed["a"]).toBeUndefined();
    expect(store().closed["b"]).toBeUndefined();
  });

  test("F105 만료된 확정 줄은 감시가 장부를 다시 읽어도 되살아나지 않는다", async () => {
    const result = { result: "resolved", by: "probe" } as const;
    const watch = watchLedger({
      events: () => () => undefined,
      audit: { ledger: async () => ({ version: 2, open: [], claimed: [], results: [{ idempotencyKey: "a", result }] }) },
      heard: () => undefined,
      now: () => T0 + CLOSED_SHOW_MS,
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    store().applyLedger(snap(1, row("a")), T0 - STAGE_SHOW_AFTER_MS);
    store().close("a", result, T0);
    vi.advanceTimersByTime(CLOSED_SHOW_MS);
    await watch.refresh(["a"]);
    expect(store().closed["a"]).toBeUndefined();
    watch.stop();
  });

  test("F105 만료 뒤에 주문번호가 붙은 새 결과는 다시 보여 준다", () => {
    store().applyLedger(snap(1, row("a")), T0 - STAGE_SHOW_AFTER_MS);
    store().close("a", { result: "resolved", by: "probe" }, T0);
    vi.advanceTimersByTime(CLOSED_SHOW_MS);
    store().close("a", { result: "resolved", orderNo: "0000906", by: "probe" }, T0 + CLOSED_SHOW_MS);
    expect(store().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000906" });
  });

  test("F96 확정 응답의 스냅샷은 감시를 거쳐 적용한다", () => {
    const applied: number[] = [];
    const fence = createOrderFence({ engineRoute: () => true, apply: (ledger) => applied.push(ledger.version) });
    store().applyLedger(snap(3, row("a")), T0);
    fence.settled("a", { result: "resolved", orderNo: "0000777", by: "user" }, snap(4));
    expect(applied).toEqual([4]);
  });
});
