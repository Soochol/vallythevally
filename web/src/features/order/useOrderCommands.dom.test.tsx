// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { BROKERS } from "../../lib/brokers";
import { resetDomAfterEach } from "../../test/domSetup";
import type { OrderCommandContext } from "./orderCommand";
import { useOrderCommands } from "./useOrderCommands";
import type { OrderWrites } from "./useOrderWrites";

resetDomAfterEach();

const contextOf = (overrides: Partial<OrderCommandContext> = {}): OrderCommandContext => ({
  code: "005930",
  symbolInfo: { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", nxtEnabled: true } as never,
  currentAccount: { keyId: "k1", broker: "kiwoom", alias: "기본", ref: "acc1", tail: "12", state: "on", message: null } as never,
  accountText: "기본 ****-**12",
  orderVenue: "combined",
  capabilities: BROKERS.kiwoom.trading,
  mock: false,
  nxtNotTraded: false,
  replayLocked: false,
  quantity: 10,
  keepLastEntry: false,
  capacity: { sellableQuantity: 50, buying: { funding: "cash", amount: 10_000_000, ratioAmount: 10_000_000, cashAmount: 10_000_000, creditEligible: true, creditUnavailableReason: null } },
  groups: new Map(),
  openOrdersListedAt: 1_000,
  confirmOrders: true,
  ...overrides,
});

const writesOf = () => ({
  place: vi.fn(),
  modifyAll: vi.fn(),
  amendAll: vi.fn(),
  cancelOne: vi.fn(),
  cancelPrices: vi.fn(),
  say: vi.fn(),
}) as unknown as OrderWrites & { place: ReturnType<typeof vi.fn>; say: ReturnType<typeof vi.fn> };

test("복기 잠금이 켜지면 열려 있던 주문 확인 창이 닫히고 잠금이 풀린 뒤에도 되살아나지 않는다", () => {
  const writes = writesOf();
  const view = renderHook(
    ({ context }) => useOrderCommands(context, writes, vi.fn(), vi.fn(), vi.fn(), () => false),
    { initialProps: { context: contextOf() } },
  );

  act(() => view.result.current.place("buy", 70_000));
  expect(view.result.current.confirm).not.toBeNull();

  view.rerender({ context: contextOf({ replayLocked: true }) });
  expect(view.result.current.confirm).toBeNull();

  view.rerender({ context: contextOf({ replayLocked: false }) });
  expect(view.result.current.confirm).toBeNull();
  expect(writes.place).not.toHaveBeenCalled();
});

test("다시 그려지기 전에 복기가 켜지면 열린 확인 창을 확인해도 주문이 나가지 않는다", () => {
  const writes = writesOf();
  let lockedNow = false;
  const view = renderHook(() => useOrderCommands(contextOf(), writes, vi.fn(), vi.fn(), vi.fn(), () => lockedNow));

  act(() => view.result.current.place("buy", 70_000));
  const request = view.result.current.confirm!;
  lockedNow = true;
  act(() => request.run());

  expect(writes.place).not.toHaveBeenCalled();
  expect(writes.say).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
});
