// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOpenOrders } from "../../api/generated/TradingOpenOrders";
import type { AccountNotice, NoticeOrder } from "./orderLive";
import { GatewayRefused } from "../../gateway/orders";
import { useOutageStore } from "../status/outageStore";

const SENDS_PER_WINDOW = 5;
const WINDOW_MS = 1_000;
const SENDS_PER_BALANCE = 2;

const broker = { balanceSends: [] as number[], balanceCalls: 0, rejected: 0, refuseNext: 0, quantity: 1, balanceAt: [] as number[], open: [] as TradingOpenOrder[], holdings: [] as TradingHolding[], heldOpen: null as ((orders: TradingOpenOrder[]) => void) | null, holdNextOpen: false };
const accountUpdate = { emit: (_notice?: AccountNotice) => {} };

const refusal = () => new GatewayRefused({ code: "rate_limited", manualActionRequired: false });

async function limitedBalance(): Promise<TradingBalance> {
  broker.balanceCalls += 1;
  const now = Date.now();
  broker.balanceAt.push(now);
  broker.balanceSends = broker.balanceSends.filter((at) => at + WINDOW_MS > now);
  for (let sent = 0; sent < SENDS_PER_BALANCE; sent += 1) broker.balanceSends.push(now);
  if (broker.refuseNext > 0 || broker.balanceSends.length > SENDS_PER_WINDOW) {
    broker.refuseNext = Math.max(0, broker.refuseNext - 1);
    broker.rejected += 1;
    throw refusal();
  }
  return { accountRef: "acct", holdings: broker.holdings, creditHoldings: [], totalPurchase: broker.quantity, totalEvaluation: 0, totalProfit: 0 };
}

function openReply(): Promise<TradingOpenOrders> {
  const orders = broker.open;
  if (!broker.holdNextOpen) return Promise.resolve({ accountRef: "acct", orders });
  broker.holdNextOpen = false;
  return new Promise((resolve) => {
    broker.heldOpen = (late) => resolve({ accountRef: "acct", orders: late });
  });
}

vi.mock("./orderApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./orderApi")>()),
  fetchBalance: () => limitedBalance(),
  fetchOpenOrders: () => openReply(),
  fetchCommands: async () => ({ accountRef: "acct", blocked: false, commands: [] }),
  fetchExecutions: async () => ({ accountRef: "acct", day: "2026-12-09", executions: [] }),
}));

vi.mock("../../gateway/useAccountUpdates", () => ({
  useGatewayAccountUpdates: (_account: string | null, onUpdate: (notice?: AccountNotice) => void) => {
    accountUpdate.emit = onUpdate;
  },
}));

import { useAccountBalance } from "./useAccountBalance";
import { useOrderData } from "./useOrderData";
import { pendingWrites } from "./pendingWrites";

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(broker, { balanceSends: [], balanceCalls: 0, rejected: 0, refuseNext: 0, quantity: 1, balanceAt: [], open: [], holdings: [], heldOpen: null, holdNextOpen: false });
  pendingWrites.clear();
  useOutageStore.setState({ outage: null, recoveries: 0 });
});

afterEach(() => vi.useRealTimers());

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(
    () => {
      const balance = useAccountBalance("acct", true);
      return { balance, data: useOrderData("acct", "005930", true, null, balance) };
    },
    { wrapper },
  );
  await advance(2_000);
  return view;
}

async function threeBuysWithNotices() {
  for (let order = 0; order < 3; order += 1) {
    for (let notice = 0; notice < 3; notice += 1) {
      act(() => accountUpdate.emit());
      await advance(40);
    }
  }
}

test("매수 세 번의 계좌 통보가 몰려도 잔고 요청은 호출 한도 안에서 묶여 나가고 오류 띠가 없다", async () => {
  const view = await mount();
  const before = broker.balanceCalls;
  broker.quantity = 3;

  await threeBuysWithNotices();
  await advance(3_000);

  expect(broker.rejected).toBe(0);
  expect(broker.balanceCalls - before).toBeLessThanOrEqual(2);
  expect(view.result.current.data.problem).toBeNull();
  expect(view.result.current.balance.data?.totalPurchase).toBe(3);
  view.unmount();
});

test("묶인 재조회의 마지막 것은 마지막 통보 뒤에 나가 그 뒤의 잔고를 보여 준다", async () => {
  const view = await mount();
  act(() => accountUpdate.emit());
  await advance(100);
  broker.quantity = 7;
  act(() => accountUpdate.emit());
  await advance(3_000);

  expect(view.result.current.balance.data?.totalPurchase).toBe(7);
  view.unmount();
});

test("한도 거절은 직전 값을 둔 채 갱신 중으로 알리고 잠시 뒤 스스로 다시 받는다", async () => {
  const view = await mount();
  broker.refuseNext = 1;
  broker.quantity = 2;

  act(() => accountUpdate.emit());
  await advance(100);

  expect(view.result.current.balance.data?.totalPurchase).toBe(1);
  expect(view.result.current.data.problem).toMatchObject({ kind: "refreshing", label: "잔고 갱신 중" });

  await advance(3_000);

  expect(view.result.current.balance.data?.totalPurchase).toBe(2);
  expect(view.result.current.data.problem).toBeNull();
  view.unmount();
});

test("한도 거절이 이어지면 다시 받기를 멈추고 직전 값과 함께 조회 실패를 알린다", async () => {
  const view = await mount();
  broker.refuseNext = Number.POSITIVE_INFINITY;

  act(() => accountUpdate.emit());
  await advance(10_000);

  expect(broker.rejected).toBe(4);
  expect(view.result.current.balance.data?.totalPurchase).toBe(1);
  expect(view.result.current.data.problem).toMatchObject({ kind: "failed", label: "잔고 조회 실패" });
  view.unmount();
});

const notice = (orderNo: string, state: NoticeOrder["state"], remainingQuantity: number, originalOrderNo?: string): AccountNotice => ({
  type: "order_changed",
  order: { orderNo, symbol: "005930", side: "buy", price: { kind: "limit", price: 70_000 }, quantity: 10, remainingQuantity, state, ...(originalOrderNo === undefined ? {} : { originalOrderNo }) },
});
const holdingNotice = (quantity: number): AccountNotice => ({ type: "balance_changed", holding: { symbol: "005930", quantity, sellableQuantity: quantity, averagePrice: 70_000 } });
const restingAt = (view: Awaited<ReturnType<typeof mount>>) => view.result.current.data.openOrders.map((order) => [order.orderNo, order.openQuantity]);
const holdingAt = (view: Awaited<ReturnType<typeof mount>>) => view.result.current.balance.data?.holdings.map((holding) => holding.quantity);

test("상세 알림이 이어지는 동안은 잔고를 다시 묻지 않고 마지막 알림 2초 뒤에 한 번 묻는다", async () => {
  const view = await mount();
  const before = broker.balanceCalls;
  let lastNoticeAt = 0;

  for (let order = 1; order <= 3; order += 1) {
    const orderNo = `000000${order}`;
    for (const next of [notice(orderNo, "accepted", 10), notice(orderNo, "filled", 0), holdingNotice(10 * order)]) {
      lastNoticeAt = Date.now();
      act(() => accountUpdate.emit(next));
      await advance(40);
    }
  }
  const during = broker.balanceCalls - before;
  expect(holdingAt(view)).toEqual([30]);
  broker.holdings = [{ code: "005930", name: "삼성전자", quantity: 30, sellableQuantity: 30, averagePrice: 70_000, currentPrice: 70_000, evaluationProfit: 0, profitRateCenti: 0 }];
  await advance(5_000);

  const asked = broker.balanceAt.slice(before).map((at) => at - lastNoticeAt);
  console.info("[measure] burst balance", JSON.stringify({ during, afterLastNoticeMs: asked, rejected: broker.rejected }));
  expect(during).toBe(0);
  expect(asked).toEqual([2_000]);
  expect(broker.rejected).toBe(0);
  expect(holdingAt(view)).toEqual([30]);
  view.unmount();
});

test("알림만으로 미체결이 바뀌고 알림 전에 떠난 조회 답이 늦게 와도 되돌리지 않는다", async () => {
  broker.holdNextOpen = true;
  const view = await mount();
  const answerOld = broker.heldOpen!;

  act(() => accountUpdate.emit(notice("0000001", "accepted", 10)));
  await advance(10);
  await act(async () => answerOld([]));
  await advance(10);
  expect(restingAt(view)).toEqual([["0000001", 10]]);

  act(() => accountUpdate.emit(notice("0000001", "filled", 4)));
  act(() => accountUpdate.emit(notice("0000001", "filled", 4)));
  await advance(10);
  expect(restingAt(view)).toEqual([["0000001", 4]]);

  act(() => accountUpdate.emit(notice("0000009", "change_requested", 4, "0000001")));
  await advance(10);
  expect(restingAt(view)).toEqual([["0000001", 4]]);
  act(() => accountUpdate.emit(notice("0000009", "cancelled", 0, "0000001")));
  await advance(10);
  expect(restingAt(view)).toEqual([]);
  view.unmount();
});

test("알림보다 늦게 시작한 조회 답은 알림 고침을 지운다", async () => {
  const view = await mount();
  act(() => accountUpdate.emit(notice("0000001", "accepted", 10)));
  await advance(10);
  expect(restingAt(view)).toEqual([["0000001", 10]]);

  await advance(2_000);

  expect(restingAt(view)).toEqual([]);
  view.unmount();
});

test("알림으로 끝난 주문은 접수 답이 남긴 임시 표시도 지운다", async () => {
  const view = await mount();
  pendingWrites.begin({ kind: "placed", code: "005930", order: { orderNo: "0000007", code: "005930", name: "", side: "buy", quantity: 10, price: 70_000, openQuantity: 10, status: "접수", orderedAt: "", originalOrderNo: null, venue: "krx" } });
  await advance(10);
  expect(view.result.current.data.groups.size).toBe(1);

  act(() => accountUpdate.emit(notice("0000007", "filled", 0)));
  await advance(10);

  expect(view.result.current.data.groups.size).toBe(0);
  view.unmount();
});

