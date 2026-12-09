// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import { GatewayRefused } from "../../gateway/orders";
import { useOutageStore } from "../status/outageStore";

const SENDS_PER_WINDOW = 5;
const WINDOW_MS = 1_000;
const SENDS_PER_BALANCE = 2;

const broker = { balanceSends: [] as number[], balanceCalls: 0, rejected: 0, refuseNext: 0, quantity: 1 };
const accountUpdate = { emit: () => {} };

const refusal = () => new GatewayRefused({ code: "rate_limited", manualActionRequired: false });

async function limitedBalance(): Promise<TradingBalance> {
  broker.balanceCalls += 1;
  const now = Date.now();
  broker.balanceSends = broker.balanceSends.filter((at) => at + WINDOW_MS > now);
  for (let sent = 0; sent < SENDS_PER_BALANCE; sent += 1) broker.balanceSends.push(now);
  if (broker.refuseNext > 0 || broker.balanceSends.length > SENDS_PER_WINDOW) {
    broker.refuseNext = Math.max(0, broker.refuseNext - 1);
    broker.rejected += 1;
    throw refusal();
  }
  return { accountRef: "acct", holdings: [], creditHoldings: [], totalPurchase: broker.quantity, totalEvaluation: 0, totalProfit: 0 };
}

vi.mock("./orderApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./orderApi")>()),
  fetchBalance: () => limitedBalance(),
  fetchOpenOrders: async () => ({ accountRef: "acct", orders: [] }),
  fetchCommands: async () => ({ accountRef: "acct", blocked: false, commands: [] }),
  fetchExecutions: async () => ({ accountRef: "acct", day: "2026-12-09", executions: [] }),
}));

vi.mock("../../gateway/useAccountUpdates", () => ({
  useGatewayAccountUpdates: (_account: string | null, onUpdate: () => void) => {
    accountUpdate.emit = onUpdate;
  },
}));

import { useAccountBalance } from "./useAccountBalance";
import { useOrderData } from "./useOrderData";

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(broker, { balanceSends: [], balanceCalls: 0, rejected: 0, refuseNext: 0, quantity: 1 });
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
