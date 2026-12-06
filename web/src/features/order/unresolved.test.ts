import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderUnresolved } from "../../api/generated/contract/OrderUnresolved";
import { createOrderFence, holdsOrders, linesOf, noteOfCommand, RESOLVED_SHOW_MS, useUnresolvedStore } from "./unresolved";

const KEY = "order-key-0000000001";
const OTHER = "order-key-0000000002";
const ACCOUNT = "kiwoom:5000000100";
const target = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const place = { type: "place", target, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 } as const;
const note = { key: KEY, accountRef: ACCOUNT, symbol: "005930", side: "buy", quantity: 3, price: 71_500 } as const;
const store = () => useUnresolvedStore.getState();
const stage = (key = KEY) => store().lines[key]?.stage;

beforeEach(() => {
  vi.useFakeTimers();
  store().reset();
});

afterEach(() => {
  store().reset();
  vi.useRealTimers();
});

test("결과를 모르는 주문은 확인 중으로 시작해 수동이 되고 확정되면 결과가 줄에 남는다", () => {
  store().note(note);
  expect(stage()).toBe("checking");
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(true);
  store().manual(KEY);
  expect(stage()).toBe("manual");
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(true);
  store().resolved(KEY, "0000555", "user");
  expect(store().lines[KEY]).toMatchObject({ stage: "resolved", orderNo: "0000555", by: "user" });
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(false);
});

test("대조기가 찾으면 주문번호를, 없다고 하면 번호 없이 확정하고 울타리가 풀린다", () => {
  store().note(note);
  store().resolved(KEY, "0000777", "probe");
  expect(store().lines[KEY]).toMatchObject({ stage: "resolved", orderNo: "0000777", by: "probe" });
  store().note({ ...note, key: OTHER });
  store().resolved(OTHER, null, "probe");
  expect(store().lines[OTHER]).toMatchObject({ stage: "resolved", orderNo: null });
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(false);
});

test("수동 사건이 줄보다 먼저 와도 줄이 생기면 수동으로 시작하고, 확정된 키는 되살리지 않는다", () => {
  store().manual(KEY);
  store().note(note);
  expect(stage()).toBe("manual");
  store().resolved(KEY, null, "user");
  store().dismiss(KEY);
  store().note(note);
  store().merge([{ idempotencyKey: KEY, command: place, atMs: 1 }]);
  expect(store().lines[KEY]).toBeUndefined();
});

test("서버 목록은 새 줄만 더하고 같은 키는 하나로 합치며 매수·매도 주문만 줄이 된다", () => {
  store().note(note);
  const listed: OrderUnresolved[] = [
    { idempotencyKey: KEY, command: place, atMs: 1 },
    { idempotencyKey: OTHER, command: { ...place, side: "sell", price: { kind: "market" } }, atMs: 2 },
    { idempotencyKey: "order-key-0000000003", command: { type: "cancel", target, symbol: "005930", originalOrderNo: "0000123" }, atMs: 3 },
  ];
  store().merge(listed);
  store().merge(listed);
  expect(Object.keys(store().lines).sort()).toEqual([KEY, OTHER]);
  expect(store().lines[OTHER]).toMatchObject({ accountRef: ACCOUNT, side: "sell", price: null, stage: "checking" });
});

test("울타리는 같은 계좌의 확인 중·수동 줄에만 걸리고 자기 줄과 다른 계좌는 거르지 않는다", () => {
  store().note(note);
  store().note({ ...note, key: OTHER, accountRef: "kiwoom:5000000200" });
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(true);
  expect(holdsOrders(store().lines, ACCOUNT, KEY)).toBe(false);
  expect(linesOf(store().lines, "kiwoom:5000000200").map((line) => line.key)).toEqual([OTHER]);
  const fence = createOrderFence((candidate) => candidate.brokerAccount === "5000000100");
  expect(fence.engineRoute(target)).toBe(true);
  expect(fence.held(ACCOUNT, null)).toBe(true);
  expect(fence.lineOf(KEY)?.stage).toBe("checking");
  fence.note({ ...note, key: "order-key-0000000009" });
  expect(stage("order-key-0000000009")).toBe("checking");
});

test("풀린 줄은 결과 없이 바로 걷고 같은 키는 다시 줄이 되지 않으며, 이미 확정해 보이는 줄은 남긴다", () => {
  store().note(note);
  store().cleared(KEY);
  expect(store().lines[KEY]).toBeUndefined();
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(false);
  store().note(note);
  store().merge([{ idempotencyKey: KEY, command: place, atMs: 1, origin: "app" } as OrderUnresolved]);
  expect(store().lines[KEY]).toBeUndefined();
  store().note({ ...note, key: OTHER });
  store().resolved(OTHER, "0000555", "probe");
  store().cleared(OTHER);
  expect(store().lines[OTHER]).toMatchObject({ stage: "resolved", orderNo: "0000555" });
});

test("확정된 줄은 보여 준 시간이 지나면 사라진다", () => {
  store().note(note);
  store().resolved(KEY, "0000555", "probe");
  vi.advanceTimersByTime(RESOLVED_SHOW_MS - 1);
  expect(stage()).toBe("resolved");
  vi.advanceTimersByTime(1);
  expect(stage()).toBeUndefined();
});

test("주문 명령이 새 주문이 아니면 줄을 만들지 않는다", () => {
  expect(noteOfCommand(KEY, { type: "cancel", target, symbol: "005930", originalOrderNo: "0000123" })).toBeNull();
  expect(noteOfCommand(KEY, place)).toEqual(note);
});

test("엔진 밖 주문은 outside 단계로 울타리를 유지하다가 사용자 확정으로 풀린다", () => {
  store().merge([{ origin: "app", idempotencyKey: KEY, command: place, atMs: 1 }]);
  expect(stage()).toBe("outside");
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(true);
  store().manual(KEY);
  expect(stage()).toBe("outside");
  store().resolved(KEY, null, "user");
  expect(store().lines[KEY]).toMatchObject({ stage: "resolved", orderNo: null, by: "user" });
  expect(holdsOrders(store().lines, ACCOUNT)).toBe(false);
});

test("checking이나 manual에서 outside 사건이 오면 엔진 밖 주문으로 바뀐다", () => {
  store().note(note);
  store().manual(KEY);
  store().outside(KEY);
  expect(stage()).toBe("outside");
  store().outside(OTHER);
  store().note({ ...note, key: OTHER });
  expect(stage(OTHER)).toBe("outside");
});
