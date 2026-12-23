// @vitest-environment happy-dom
import type { QueryClient } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, type MockInstance, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import { ORDERS_QUERY_KEY } from "../../session/system";
import { EXECUTION_FORENSICS_QUERY_KEY } from "../../journal/tradingApi";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { noticesOf } from "./orderLive";
import { ORDER_QUIET_MS, ORDER_REFRESH_SPACING_MS } from "./orderRefresh";
import { ACCOUNT, BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";
import { pendingWrites } from "./pendingWrites";
import { ORDER_QUERY_KEY, type OrderWriteGuard, type OrderWrites, useOrderWrites } from "./useOrderWrites";

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

const ACCOUNT_INFO: CurrentAccount = {
  keyId: "k1",
  broker: "kiwoom",
  brokerTag: null,
  state: "on",
  ref: ACCOUNT,
  tail: "12",
  message: "",
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function acceptedSell(commandId: string, orderNo: string): { body: OrderCommand } {
  return {
    body: {
      commandId,
      accountRef: ACCOUNT,
      kind: "sell",
      code: CODE,
      venue: "krx",
      quantity: 2,
      price: BASE,
      targetOrderNo: null,
      state: "accepted",
      reason: null,
      orderNo,
      reconciled: false,
      createdAt: 1_794_186_000,
      updatedAt: 1_794_186_000,
    },
  };
}

function invalidationCounts(spy: MockInstance<QueryClient["invalidateQueries"]>) {
  const keys = spy.mock.calls.map(([filters]) => filters?.queryKey);
  const count = (target: readonly unknown[]) => keys.filter((key) => JSON.stringify(key) === JSON.stringify(target)).length;
  return {
    order: count(ORDER_QUERY_KEY),
    forensics: count(EXECUTION_FORENSICS_QUERY_KEY),
    ordersStatus: count(ORDERS_QUERY_KEY),
  };
}

const sell = { side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0, requiredAmount: 0 } as const;

const idOf = (env: ReturnType<typeof setupOrderEnv>, index: number) => String(env.placedBodies()[index]!.commandId);

function placedNumbers() {
  return pendingWrites.snapshot().flatMap((write) => (write.kind === "placed" ? [write.order.orderNo] : []));
}

function gatedPlaces<T>(count: number) {
  const env = setupOrderEnv();
  const gates = Array.from({ length: count }, () => deferred<T>());
  let index = 0;
  env.customPlaceHandler = () => gates[index++]!.promise as Promise<{ status?: number; body?: unknown }>;
  return { env, gates };
}

function mount(windowId: string, initial?: OrderWriteGuard) {
  const seen: { writes: OrderWrites | null; setGuard: ((next: OrderWriteGuard) => void) | null } = { writes: null, setGuard: null };
  function Harness() {
    const [guard, setGuard] = useState(initial);
    seen.setGuard = setGuard;
    seen.writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", windowId, guard);
    return null;
  }
  const view = renderWithProviders(<Harness />);
  const spy = vi.spyOn(view.client, "invalidateQueries");
  return { ...view, spy, writes: () => seen.writes!, setGuard: (next: OrderWriteGuard) => seen.setGuard!(next) };
}

test("연속 신규는 앞 답을 기다리지 않고 모두 나가고, 조회 무효화는 마지막 답 뒤에 한 번만 한다", async () => {
  const { env, gates } = gatedPlaces<{ body: OrderCommand }>(3);
  const view = mount("order-burst");

  act(() => {
    view.writes().place(sell);
    view.writes().place(sell);
    view.writes().place(sell);
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(3));
  expect(new Set(env.placedBodies().map((body) => body.commandId)).size).toBe(3);
  expect(view.writes().queued).toBe(3);

  gates[2]!.resolve(acceptedSell(idOf(env, 2), "0000103"));
  gates[0]!.resolve(acceptedSell(idOf(env, 0), "0000101"));
  await waitFor(() => expect(placedNumbers()).toEqual(["0000103", "0000101"]));
  expect(view.writes().queued).toBe(1);
  expect(invalidationCounts(view.spy)).toEqual({ order: 0, forensics: 0, ordersStatus: 0 });

  gates[1]!.resolve(acceptedSell(idOf(env, 1), "0000102"));
  await waitFor(() => expect(invalidationCounts(view.spy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 }));
  expect(placedNumbers()).toContain("0000102");

  view.unmount();
  view.client.clear();
});

test("연속 주문 중 한 건이 409 orders_off로 실패하면 ORDERS_QUERY_KEY는 즉시 무효화하고 주문 조회 무효화는 모두 끝날 때 한 번 한다", async () => {
  const { env, gates } = gatedPlaces<{ status?: number; body?: unknown }>(2);
  const view = mount("order-stale");

  act(() => {
    view.writes().place(sell);
    view.writes().place(sell);
  });
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));

  gates[0]!.resolve({
    status: 409,
    body: { error: { code: "conflict", message: "주문 사용이 꺼져 있습니다", reason: "orders_off", retryAt: null, manualActionRequired: false } },
  });
  await waitFor(() => expect(invalidationCounts(view.spy)).toEqual({ order: 0, forensics: 0, ordersStatus: 1 }));

  gates[1]!.resolve(acceptedSell(idOf(env, 1), "0000202"));
  await waitFor(() => expect(invalidationCounts(view.spy)).toEqual({ order: 1, forensics: 1, ordersStatus: 1 }));

  view.unmount();
  view.client.clear();
});

test("보류된 무효화가 남은 채 언마운트하면 즉시 흘려보내고 남은 요청 완료도 누락하지 않는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { env, gates } = gatedPlaces<{ body: OrderCommand }>(2);
  const view = mount("order-unmount");

  act(() => {
    view.writes().place(sell);
    view.writes().place(sell);
  });
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));

  gates[0]!.resolve(acceptedSell(idOf(env, 0), "0000301"));
  await waitFor(() => expect(view.writes().queued).toBe(1));
  expect(invalidationCounts(view.spy)).toEqual({ order: 0, forensics: 0, ordersStatus: 0 });

  view.unmount();
  expect(invalidationCounts(view.spy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 });

  gates[1]!.resolve(acceptedSell(idOf(env, 1), "0000302"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ORDER_REFRESH_SPACING_MS + 50);
  });
  expect(invalidationCounts(view.spy)).toEqual({ order: 2, forensics: 2, ordersStatus: 0 });

  view.client.clear();
});

test("같은 주문의 앞 쓰기를 기다리던 취소가 보내기 직전 guard에 막히면 보내지 않고 보류된 무효화를 수행한다", async () => {
  const env = setupOrderEnv();
  const gate = deferred<{ body: OrderCommand }>();
  env.customModifyHandler = () => gate.promise;
  const open: OrderWriteGuard = { isBlocked: () => false, onBlocked: () => ({ tone: "error", text: "막힘" }) };
  const view = mount("order-guard", open);
  const sent = (name: "place" | "modify" | "cancel") => env.commandCalls(name);

  act(() => {
    view.writes().modifyAll([openOrder("0000401", "sell", BASE, 2)], BASE + 100);
    view.writes().cancelOne("0000401");
  });
  await waitFor(() => expect(sent("modify")).toBe(1));
  expect(sent("cancel")).toBe(0);

  act(() => view.setGuard({ ...open, isBlocked: () => true }));
  gate.resolve({ body: { ...acceptedSell("any", "0000402").body, kind: "modify", targetOrderNo: "0000401" } });
  await waitFor(() => expect(invalidationCounts(view.spy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 }));
  expect(sent("cancel")).toBe(0);
  expect(view.writes().status?.text).toBe("막힘");

  view.unmount();
  view.client.clear();
});

test("줄에서 기다리던 취소는 다시 그려지지 않아도 보내기 직전에 읽은 잠금에 막힌다", async () => {
  const env = setupOrderEnv();
  const gate = deferred<{ body: OrderCommand }>();
  env.customModifyHandler = () => gate.promise;
  let locked = false;
  const live: OrderWriteGuard = { isBlocked: () => locked, onBlocked: () => ({ tone: "error", text: "막힘" }) };
  const view = mount("order-guard-live", live);
  const sent = (name: "place" | "modify" | "cancel") => env.commandCalls(name);

  act(() => {
    view.writes().modifyAll([openOrder("0000411", "sell", BASE, 2)], BASE + 100);
    view.writes().cancelOne("0000411");
  });
  await waitFor(() => expect(sent("modify")).toBe(1));

  locked = true;
  gate.resolve({ body: { ...acceptedSell("any", "0000412").body, kind: "modify", targetOrderNo: "0000411" } });
  await waitFor(() => expect(view.writes().status?.text).toBe("막힘"));
  expect(sent("cancel")).toBe(0);

  act(() => view.writes().place(sell));
  act(() => view.writes().modifyAll([openOrder("0000413", "sell", BASE, 2)], BASE + 100));
  act(() => view.writes().cancelPrices([{ side: "sell", price: BASE, quantity: 2, orders: [openOrder("0000413", "sell", BASE, 2)] }]));
  expect(sent("place")).toBe(0);
  expect(sent("modify")).toBe(1);
  expect(sent("cancel")).toBe(0);
  expect(view.writes().status?.text).toBe("막힘");

  view.unmount();
  view.client.clear();
});

test("상세 알림이 오는 계좌의 쓰기 완료는 바로 묻지 않고 조용해진 뒤에 묻는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  setupOrderEnv();
  const view = mount("order-quiet");
  noticesOf(view.client).hear(ACCOUNT, { kind: "holding", holding: { symbol: CODE, quantity: 1, sellableQuantity: 1, averagePrice: BASE, credit: false } }, { open: ["open"], balance: ["balance"] });
  const account = () => view.spy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify([...ORDER_QUERY_KEY, ACCOUNT])).length;

  act(() => view.writes().place(sell));
  await waitFor(() => expect(view.writes().status?.tone).toBe("ok"));
  expect(invalidationCounts(view.spy).order).toBe(0);
  expect(account()).toBe(0);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ORDER_QUIET_MS + 50);
  });
  expect(account()).toBe(1);
  expect(invalidationCounts(view.spy).order).toBe(0);
  view.unmount();
  view.client.clear();
});

test("접수 답보다 체결 알림이 먼저 오면 상태 줄은 접수로 덮지 않고 체결을 보인다", async () => {
  const { env, gates } = gatedPlaces<{ body: OrderCommand }>(1);
  const view = mount("order-filled-first");

  act(() => view.writes().place(sell));
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  act(() => noticesOf(view.client).hear(ACCOUNT, { kind: "order", order: { orderNo: "0000501", symbol: CODE, side: "sell", price: { kind: "market" }, quantity: 2, remainingQuantity: 0, state: "filled", fillPrice: BASE - 100, credit: false } }, { open: ["open"], balance: ["balance"] }));
  gates[0]!.resolve(acceptedSell(idOf(env, 0), "0000501"));

  await waitFor(() => expect(view.writes().queued).toBe(0));
  expect(view.writes().status?.text).toBe("체결 · 매도 2 · 69,900원");
  expect(placedNumbers()).toEqual([]);
  view.unmount();
  view.client.clear();
});

