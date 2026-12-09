// @vitest-environment happy-dom
import type { QueryClient } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, type MockInstance, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import { ORDERS_QUERY_KEY } from "../../api/system";
import { EXECUTION_FORENSICS_QUERY_KEY } from "../../api/trading";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { ORDER_REFRESH_SPACING_MS } from "./orderRefresh";
import { ACCOUNT, BASE, CODE, setupOrderEnv } from "./orderTestHarness";
import { pendingWrites } from "./pendingWrites";
import { ORDER_QUERY_KEY, type OrderWriteGuard, type OrderWrites, useOrderWrites } from "./useOrderWrites";

afterEach(() => {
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

test("연속 주문 큐가 비워질 때까지 ORDER_QUERY_KEY와 EXECUTION_FORENSICS_QUERY_KEY 무효화를 미루고 끝나면 한 번만 호출한다", async () => {
  const env = setupOrderEnv();
  const gates = [deferred<{ body: OrderCommand }>(), deferred<{ body: OrderCommand }>(), deferred<{ body: OrderCommand }>()];
  let index = 0;
  env.customPlaceHandler = () => gates[index++]!.promise;

  let writes: OrderWrites | null = null;
  function Harness() {
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "order-burst");
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");

  act(() => {
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

  gates[0]!.resolve(acceptedSell(String(env.placedBodies()[0]!.commandId), "0000101"));
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(pendingWrites.snapshot().some((w) => w.kind === "placed" && w.order.orderNo === "0000101")).toBe(true);
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 0, forensics: 0, ordersStatus: 0 });

  gates[1]!.resolve(acceptedSell(String(env.placedBodies()[1]!.commandId), "0000102"));
  await waitFor(() => expect(env.placedBodies()).toHaveLength(3));
  expect(pendingWrites.snapshot().some((w) => w.kind === "placed" && w.order.orderNo === "0000102")).toBe(true);
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 0, forensics: 0, ordersStatus: 0 });

  gates[2]!.resolve(acceptedSell(String(env.placedBodies()[2]!.commandId), "0000103"));
  await waitFor(() => expect(invalidationCounts(invalidateSpy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 }));
  expect(pendingWrites.snapshot().some((w) => w.kind === "placed" && w.order.orderNo === "0000103")).toBe(true);

  unmount();
  client.clear();
});

test("연속 주문 중 첫 건이 409 orders_off로 실패하면 ORDERS_QUERY_KEY는 즉시 무효화하고 주문 조회 무효화는 큐가 비워질 때 한 번 수행한다", async () => {
  const env = setupOrderEnv();
  const gates = [
    deferred<{ status?: number; body?: unknown }>(),
    deferred<{ status?: number; body?: unknown }>(),
  ];
  let index = 0;
  env.customPlaceHandler = () => gates[index++]!.promise;

  let writes: OrderWrites | null = null;
  function Harness() {
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "order-stale");
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");

  act(() => {
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

  gates[0]!.resolve({
    status: 409,
    body: { error: { code: "conflict", message: "주문 사용이 꺼져 있습니다", reason: "orders_off", retryAt: null, manualActionRequired: false } },
  });
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 0, forensics: 0, ordersStatus: 1 });

  gates[1]!.resolve(acceptedSell(String(env.placedBodies()[1]!.commandId), "0000202"));
  await waitFor(() => expect(invalidationCounts(invalidateSpy)).toEqual({ order: 1, forensics: 1, ordersStatus: 1 }));

  unmount();
  client.clear();
});

test("큐에 보류된 무효화가 남아 있는 상태에서 언마운트하면 즉시 무효화를 흘려보내고 남은 요청 완료도 누락하지 않는다", async () => {
  const env = setupOrderEnv();
  const gates = [deferred<{ body: OrderCommand }>(), deferred<{ body: OrderCommand }>()];
  let index = 0;
  env.customPlaceHandler = () => gates[index++]!.promise;

  let writes: OrderWrites | null = null;
  function Harness() {
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "order-unmount");
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");

  act(() => {
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

  gates[0]!.resolve(acceptedSell(String(env.placedBodies()[0]!.commandId), "0000301"));
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 0, forensics: 0, ordersStatus: 0 });

  unmount();
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 });

  gates[1]!.resolve(acceptedSell(String(env.placedBodies()[1]!.commandId), "0000302"));
  await waitFor(() => expect(invalidationCounts(invalidateSpy)).toEqual({ order: 2, forensics: 2, ordersStatus: 0 }), { timeout: ORDER_REFRESH_SPACING_MS + 1_000 });

  client.clear();
});

test("선행 주문 완료 후 후속 주문이 guard에 막혀 큐가 비워지면 선행 주문의 보류된 무효화를 수행한다", async () => {
  const env = setupOrderEnv();
  const gate = deferred<{ body: OrderCommand }>();
  env.customPlaceHandler = () => gate.promise;

  let setGuard: ((next: OrderWriteGuard) => void) | null = null;
  let writes: OrderWrites | null = null;
  function Harness() {
    const [guard, updateGuard] = useState<OrderWriteGuard>({ blocked: false, onBlocked: () => ({ tone: "error", text: "막힘" }) });
    setGuard = updateGuard;
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "order-guard", guard);
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");

  act(() => {
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

  act(() => {
    setGuard!({ blocked: true, onBlocked: () => ({ tone: "error", text: "막힘" }) });
  });

  gate.resolve(acceptedSell(String(env.placedBodies()[0]!.commandId), "0000401"));
  await waitFor(() => expect(invalidationCounts(invalidateSpy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 }));
  expect(env.placedBodies()).toHaveLength(1);

  act(() => {
    writes!.place({ side: "sell", price: BASE, quantity: 2, confirmHighValue: false, listedWhenIn: 0 });
  });
  expect(invalidationCounts(invalidateSpy)).toEqual({ order: 1, forensics: 1, ordersStatus: 0 });

  unmount();
  client.clear();
});
