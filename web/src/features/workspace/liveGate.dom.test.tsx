// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket, whaleBook } from "../../stores/realtime";
import { installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { chooseAccount } from "../order/orderAccount";
import { BALANCE_POLL_MS, useAccountBalance } from "../order/useAccountBalance";
import { useOrderAccess, useOrderData } from "../order/useOrderData";
import { RankingWindow } from "../ranking/RankingWindow";
import { ScannerWindow } from "../scanner/ScannerWindow";
import { WhaleWindow } from "../whale/WhaleWindow";
import { WindowVisibleProvider, useLiveGate } from "./windowVisibility";

resetDomAfterEach();

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  setDocumentVisibility("visible");
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
  whaleBook.clear();
});

test("useLiveGate는 창 가시성·문서 가시성·enabled를 하나로 묶는다", () => {
  let visible = true;
  let enabled = true;
  const { result, rerender } = renderHook(() => useLiveGate(enabled), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <WindowVisibleProvider value={visible}>{children}</WindowVisibleProvider>
    ),
  });
  expect(result.current).toBe(true);

  visible = false;
  rerender();
  expect(result.current).toBe(false);

  visible = true;
  rerender();
  expect(result.current).toBe(true);

  act(() => setDocumentVisibility("hidden"));
  expect(result.current).toBe(false);

  act(() => setDocumentVisibility("visible"));
  expect(result.current).toBe(true);

  enabled = false;
  rerender();
  expect(result.current).toBe(false);
});

test("숨긴 RankingWindow와 ScannerWindow는 30초 동안 순위 요청을 0건만 보내고 보이면 다시 받는다", async () => {
  vi.useFakeTimers();
  const t0 = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(t0);
  useServerClock.setState({ serverTimeOrigin: t0 - performance.now() });

  let rankingRequests = 0;
  stubFetch(({ pathname }) => {
    if (pathname === "/api/rankings") {
      rankingRequests += 1;
      return {
        body: {
          kind: "tradeAmount",
          market: "all",
          venue: "combined",
          fetchedAt: Math.floor(Date.now() / 1000),
          source: "kiwoom",
          pages: 1,
          end: true,
          limited: false,
          hidden: 0,
          rows: [],
        },
      };
    }
    return { body: {} };
  });

  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("rk-1"), link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } },
        { id: windowId("scn-1"), link: null, kind: "scanner" },
      ],
    },
  }));
  installMockWebSocket(marketSocket, { serverTime: Math.floor(t0 / 1000) });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Scene = ({ visible }: { visible: boolean }) => (
    <WindowVisibleProvider value={visible}>
      <RankingWindow id={windowId("rk-1")} />
      <ScannerWindow id={windowId("scn-1")} />
    </WindowVisibleProvider>
  );
  const view = renderWithProviders(<Scene visible={false} />, { client: qc });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(rankingRequests).toBe(0);

  for (let i = 0; i < 3; i++) {
    await act(() => vi.advanceTimersByTimeAsync(10_000));
  }
  expect(rankingRequests).toBe(0);

  const setVisible = (visible: boolean) =>
    view.rerender(
      <QueryClientProvider client={qc}>
        <Scene visible={visible} />
      </QueryClientProvider>,
    );

  setVisible(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const afterShow = rankingRequests;
  expect(afterShow).toBeGreaterThanOrEqual(2);

  setVisible(false);
  for (let i = 0; i < 3; i++) {
    await act(() => vi.advanceTimersByTimeAsync(10_000));
  }
  expect(rankingRequests).toBe(afterShow);

  setVisible(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(rankingRequests).toBeGreaterThan(afterShow);

  qc.clear();
  view.unmount();
});

test("숨긴 주문 창 폴링 훅은 30초 동안 요청 0건을 유지하고 다시 보이면 즉시 다시 받는다", async () => {
  vi.useFakeTimers();
  const counts = { open: 0, commands: 0, executions: 0, orderable: 0, balance: 0, keys: 0 };
  const spy = vi.spyOn(await import("../../orders/start"), "ordersRuntime").mockReturnValue({
    client: {
      watchLink: () => () => {},
      watch: () => () => {},
      watchEvents: () => () => {},
    },
    orders: {
      openOrders: async () => { counts.open += 1; return { accountRef: "kiwoom:5000000100", orders: [] }; },
      commands: async () => { counts.commands += 1; return { accountRef: "kiwoom:5000000100", blocked: false, commands: [] }; },
      executions: async () => { counts.executions += 1; return { accountRef: "kiwoom:5000000100", executions: [] }; },
      orderable: async () => { counts.orderable += 1; return { accountRef: "kiwoom:5000000100", code: "005930", side: "buy", price: 70_000, amount: 0, quantity: 0, policy: "cash_only", cashAmount: 0, cashQuantity: 0, marginAmount: null, marginQuantity: null, deposit: 0, unpaid: 0, stockRate: 100, accountRate: 40, appliedRate: 100 }; },
      balance: async () => { counts.balance += 1; return { accountRef: "kiwoom:5000000100", holdings: [], creditHoldings: [], totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null }; },
    },
  } as unknown as ReturnType<typeof import("../../orders/start").ordersRuntime>);
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom/keys") { counts.keys += 1; return { body: { keys: [], limit: 5, ipHalt: null, keyFileProblem: null } }; }
    return { body: {} };
  });

  const choice = chooseAccount(
    { state: "on", accountRef: "kiwoom:5000000100", accountTail: "00", message: "", accounts: [{ keyId: "kiwoom:5000000100", broker: "kiwoom", alias: "주", market: false, state: "on", accountRef: "kiwoom:5000000100", accountTail: "00" }] },
    null,
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let visible = true;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <WindowVisibleProvider value={visible}>{children}</WindowVisibleProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      const access = useOrderAccess(choice);
      const balance = useAccountBalance("kiwoom:5000000100", true);
      const data = useOrderData("kiwoom:5000000100", "005930", true, 70_000, balance);
      return { access, balance, data };
    },
    { wrapper },
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(counts).toEqual({ open: 1, commands: 1, executions: 1, orderable: 1, balance: 1, keys: 1 });

  visible = false;
  hook.rerender();
  await act(() => vi.advanceTimersByTimeAsync(0));
  const paused = { ...counts };
  await act(() => vi.advanceTimersByTimeAsync(BALANCE_POLL_MS * 2));
  expect(counts).toEqual(paused);

  visible = true;
  hook.rerender();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(counts.open).toBe(paused.open + 1);
  expect(counts.commands).toBe(paused.commands + 1);
  expect(counts.executions).toBe(paused.executions + 1);
  expect(counts.orderable).toBe(paused.orderable + 1);
  expect(counts.balance).toBe(paused.balance + 1);
  expect(counts.keys).toBe(paused.keys + 1);

  qc.clear();
  hook.unmount();
  spy.mockRestore();
});

test("숨긴 WhaleWindow는 whaleBook 구독을 끊어 재집계를 건너뛰고 다시 보이면 최신 스냅샷을 따라잡는다", async () => {
  const t0 = Date.parse("2026-11-09T10:00:00+09:00");
  const socket = installMockWebSocket(marketSocket, { serverTime: Math.floor(t0 / 1000) });
  stubFetch(() => ({ body: { code: "005930", name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } }));
  const subSpy = vi.spyOn(whaleBook, "subscribe");

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Scene = ({ visible }: { visible: boolean }) => (
    <WindowVisibleProvider value={visible}>
      <WhaleWindow id={windowId("wh-1")} />
    </WindowVisibleProvider>
  );
  const view = renderWithProviders(<Scene visible={false} />, { client: qc });
  expect(subSpy).not.toHaveBeenCalled();

  for (let i = 1; i <= 5; i++) {
    act(() => {
      socket.emit({
        type: "whale_snapshot",
        watchedCount: 1,
        events: [{ id: i, at: Math.floor(t0 / 1000) + i, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 }],
        summaries: [],
      });
    });
  }
  expect(view.container.querySelectorAll("tbody tr")).toHaveLength(0);

  view.rerender(
    <QueryClientProvider client={qc}>
      <Scene visible={true} />
    </QueryClientProvider>,
  );
  expect(subSpy).toHaveBeenCalledTimes(1);
  act(() => {
    socket.emit({
      type: "whale_snapshot",
      watchedCount: 1,
      events: [{ id: 6, at: Math.floor(t0 / 1000) + 6, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 }],
      summaries: [],
    });
  });
  expect(view.container.querySelectorAll("tbody tr")).toHaveLength(1);

  subSpy.mockRestore();
  view.client.clear();
  view.unmount();
});
