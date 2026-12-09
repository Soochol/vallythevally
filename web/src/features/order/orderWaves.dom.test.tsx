// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountNotice, NoticeOrder } from "./orderLive";
import { pendingWrites } from "./pendingWrites";
import { refreshAfterWrite } from "./useOrderWrites";

type Kind = "open" | "executions" | "balance" | "orderable";

const SENDS: Record<Kind, number> = { open: 1, executions: 1, balance: 2, orderable: 1 };
const WAVE_GAP_MS = 500;
const ACCOUNT = "acct";

const reads = vi.hoisted(() => ({ at: [] as { kind: string; at: number }[] }));
const accountUpdate = { emit: (_notice?: AccountNotice) => {} };
const read = (kind: Kind) => void reads.at.push({ kind, at: Date.now() });

vi.mock("../status/useOutagePause", () => ({ useOutagePausedInterval: () => false }));

vi.mock("./orderApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./orderApi")>()),
  fetchBalance: async () => {
    read("balance");
    return { accountRef: ACCOUNT, holdings: [], creditHoldings: [], totalPurchase: 0, totalEvaluation: 0, totalProfit: 0 };
  },
  fetchOpenOrders: async () => {
    read("open");
    return { accountRef: ACCOUNT, orders: [] };
  },
  fetchCommands: async () => ({ accountRef: ACCOUNT, blocked: false, commands: [] }),
  fetchExecutions: async () => {
    read("executions");
    return { accountRef: ACCOUNT, day: "2026-12-09", executions: [] };
  },
  fetchOrderable: async () => {
    read("orderable");
    return { quantity: 10, amount: 700_000 };
  },
}));

vi.mock("../../gateway/useAccountUpdates", () => ({
  useGatewayAccountUpdates: (_account: string | null, onUpdate: (notice?: AccountNotice) => void) => {
    accountUpdate.emit = onUpdate;
  },
}));

import { useAccountBalance } from "./useAccountBalance";
import { useOrderData } from "./useOrderData";

beforeEach(() => {
  vi.useFakeTimers();
  pendingWrites.clear();
  reads.at = [];
});

afterEach(() => vi.useRealTimers());

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(
    () => {
      const balance = useAccountBalance(ACCOUNT, true);
      return useOrderData(ACCOUNT, "005930", true, 70_000, balance);
    },
    { wrapper },
  );
  await advance(2_000);
  return { client, view };
}

const ordered = (orderNo: string, state: NoticeOrder["state"], remainingQuantity: number, filledQuantity?: number): AccountNotice => ({
  type: "order_changed",
  ...(filledQuantity === undefined ? {} : { filledQuantity }),
  order: { orderNo, symbol: "005930", side: "buy", price: { kind: "limit", price: 70_000 }, quantity: 10, remainingQuantity, state },
});

const holding: AccountNotice = { type: "balance_changed", holding: { symbol: "005930", quantity: 10, sellableQuantity: 10, averagePrice: 70_000 } };

async function liveAccount() {
  const mounted = await mount();
  act(() => accountUpdate.emit(ordered("0000000", "cancelled", 0)));
  await advance(10_000);
  reads.at = [];
  return mounted;
}

function waves() {
  const starts: number[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const { at } of reads.at) {
    if (at - last > WAVE_GAP_MS) starts.push(at);
    last = at;
  }
  const sends = reads.at.reduce((sum, { kind }) => sum + SENDS[kind as Kind], 0);
  return { waves: starts.length, sends, kinds: [...new Set(reads.at.map(({ kind }) => kind))].sort() };
}

test("체결 없는 주문 1건은 조회 물결 한 번, 증권사 전송 2회(미체결+주문가능)로 끝난다", async () => {
  const { client, view } = await liveAccount();

  act(() => refreshAfterWrite(client, ACCOUNT));
  await advance(120);
  act(() => accountUpdate.emit(ordered("0000001", "accepted", 10)));
  await advance(8_000);

  const measured = waves();
  console.info("[measure] waves no fill", JSON.stringify(measured));
  expect(measured).toEqual({ waves: 1, sends: 2, kinds: ["open", "orderable"] });
  view.unmount();
});

test("바로 체결되는 주문 1건도 조회 물결 한 번, 증권사 전송 5회로 끝난다", async () => {
  const { client, view } = await liveAccount();

  act(() => refreshAfterWrite(client, ACCOUNT));
  await advance(120);
  act(() => accountUpdate.emit(ordered("0000001", "accepted", 10)));
  await advance(1_380);
  act(() => accountUpdate.emit(ordered("0000001", "filled", 0, 10)));
  await advance(20);
  act(() => accountUpdate.emit(holding));
  await advance(8_000);

  const measured = waves();
  console.info("[measure] waves filled", JSON.stringify(measured));
  expect(measured).toEqual({ waves: 1, sends: 5, kinds: ["balance", "executions", "open", "orderable"] });
  view.unmount();
});

test("잔고 알림만 오면 잔고만, 상세 없는 알림은 예전처럼 미체결·체결·잔고를 바로 묻는다", async () => {
  const { view } = await liveAccount();

  act(() => accountUpdate.emit(holding));
  await advance(8_000);
  expect(waves()).toEqual({ waves: 1, sends: 2, kinds: ["balance"] });

  reads.at = [];
  act(() => accountUpdate.emit());
  await advance(10);
  expect(waves()).toEqual({ waves: 1, sends: 4, kinds: ["balance", "executions", "open"] });
  view.unmount();
});
