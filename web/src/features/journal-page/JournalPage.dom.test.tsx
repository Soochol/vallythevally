// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { LinkView } from "../../gateway/client";
import * as gatewayStart from "../../gateway/start";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { JournalPage } from "./JournalPage";
import { JOURNAL_TF_STORAGE_KEY, loadJournalTf, useJournalStore } from "./journalStore";

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: (el: HTMLElement) => {
      const chartEl = document.createElement("div");
      el.append(chartEl);
      const timeScale = {
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        getVisibleLogicalRange: () => null,
        setVisibleLogicalRange: () => {},
        subscribeVisibleLogicalRangeChange: () => {},
        unsubscribeVisibleLogicalRangeChange: () => {},
      };
      const pane = {
        attachPrimitive: () => {},
        detachPrimitive: () => {},
      };
      return {
        addSeries: () => ({
          setData: () => {},
          applyOptions: () => {},
          attachPrimitive: () => {},
          detachPrimitive: () => {},
        }),
        priceScale: () => ({ applyOptions: () => {} }),
        timeScale: () => timeScale,
        panes: () => [pane],
        chartElement: () => chartEl,
        applyOptions: () => {},
        subscribeCrosshairMove: () => {},
        unsubscribeCrosshairMove: () => {},
        remove: () => {
          chartEl.remove();
        },
      };
    },
  };
});

beforeEach(() => {
  localStorage.removeItem(JOURNAL_TF_STORAGE_KEY);
  useJournalStore.setState({ tf: null, selection: null });
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: null });
});

resetDomAfterEach();

test("매매 복기 페이지는 PageFrame 안에서 열리고 공개 모드에서는 안내 카드를 보인다", () => {
  stubFetch(() => ({ body: { records: [] } }));

  const local = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(local.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("journal-page")).toBeTruthy();
  local.unmount();
  local.client.clear();

  useServerModeStore.setState({ kind: "public" });
  const pub = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(pub.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("public-unavailable").textContent).toContain("매매 복기는 준비 중입니다");
  expect(screen.queryByTestId("key-gate")).toBeNull();
  pub.unmount();
  pub.client.clear();

  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink(listener: (view: LinkView) => void) {
        listener({ link: "open", session: null });
        return () => {};
      },
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  try {
    const pubConnected = renderWithProviders(<JournalPage />, { route: "/journal" });
    expect(screen.getByTestId("public-unavailable").textContent).toContain("매매 복기는 준비 중입니다");
    expect(screen.queryByTestId("key-gate")).toBeNull();
    pubConnected.client.clear();
  } finally {
    spy.mockRestore();
  }
});

test("JournalPage waits for useOrdersStatus before calling execution history and forensics with the selected account", async () => {
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "acc-second" });

  let resolveOrders!: (reply: { body: OrdersStatus }) => void;
  const historyAccounts: (string | null)[] = [];
  const forensicsAccounts: (string | null)[] = [];

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/system/orders") {
      return new Promise<{ body: OrdersStatus }>((resolve) => {
        resolveOrders = resolve;
      });
    }
    if (pathname === "/api/trading/executions/history") {
      historyAccounts.push(url.searchParams.get("account"));
      return {
        body: {
          accountRef: url.searchParams.get("account") ?? "",
          today: "2026-11-27",
          from: "2026-11-27",
          to: "2026-11-27",
          days: [],
          pendingDays: 0,
        },
      };
    }
    if (pathname === "/api/trading/executions/forensics") {
      forensicsAccounts.push(url.searchParams.get("account"));
      return {
        body: {
          date: "20261127",
          account: url.searchParams.get("account") ?? "",
          items: [],
        },
      };
    }
    return { body: {} };
  });

  const view = renderWithProviders(<JournalPage />, { route: "/journal" });
  await waitFor(() => expect(resolveOrders).toBeDefined());
  expect(historyAccounts).toEqual([]);
  expect(forensicsAccounts).toEqual([]);

  await act(async () => {
    resolveOrders({
      body: {
        state: "on",
        accountRef: "acc-market",
        accountTail: "01",
        message: "",
        accounts: [
          { keyId: "k1", broker: "kiwoom", alias: "시세", market: true, state: "on", accountRef: "acc-market", accountTail: "01" },
          { keyId: "k2", broker: "kis", alias: "한투", market: false, state: "on", accountRef: "acc-second", accountTail: "02" },
        ],
      },
    });
  });

  await waitFor(() => expect(historyAccounts).toEqual(["acc-second"]));
  await waitFor(() => expect(forensicsAccounts).toEqual(["acc-second"]));
  view.client.clear();
});

function stubJournalTradeFetch() {
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/system/orders") {
      return {
        body: {
          state: "on",
          accountRef: "acc-1",
          accountTail: "01",
          message: "",
          accounts: [
            { keyId: "k1", broker: "kiwoom", alias: "시세", market: true, state: "on", accountRef: "acc-1", accountTail: "01" },
          ],
        } satisfies OrdersStatus,
      };
    }
    if (pathname === "/api/trading/executions/history") {
      return {
        body: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: url.searchParams.get("from") ?? "2026-11-01",
          to: url.searchParams.get("to") ?? "2026-11-30",
          days: [
            {
              day: "2026-11-27",
              executions: [
                { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx" },
                { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx" },
              ],
            },
          ],
          pendingDays: 0,
        },
      };
    }
    if (pathname === "/api/trading/executions/forensics") {
      return {
        body: {
          date: url.searchParams.get("date") ?? "20261127",
          account: "acc-1",
          items: [],
        },
      };
    }
    if (pathname === "/api/bars") {
      return {
        body: {
          symbol: url.searchParams.get("symbol") ?? "005930",
          venue: url.searchParams.get("venue") ?? "krx",
          period: url.searchParams.get("period") ?? "3m",
          bars: [],
          current: null,
          nextBefore: null,
          seq: 1,
        },
      };
    }
    return { body: {} };
  });
}

test("JournalPage restores a saved timeframe from localStorage on mount", async () => {
  localStorage.setItem(JOURNAL_TF_STORAGE_KEY, "10");
  useJournalStore.setState({ tf: loadJournalTf(), selection: null });
  stubJournalTradeFetch();

  const view = renderWithProviders(<JournalPage />, { route: "/journal" });
  const chart = await screen.findByTestId("journal-candle-chart");
  expect(chart.getAttribute("data-tf")).toBe("10");
  expect(chart.getAttribute("data-period")).toBe("10m");

  const tfGroup = screen.getByRole("group", { name: "봉 주기" });
  expect(within(tfGroup).getByRole("button", { name: "10분" }).getAttribute("aria-pressed")).toBe("true");
  view.client.clear();
});

test("JournalPage falls back to autoTfForTrades when stored timeframe is invalid", async () => {
  localStorage.setItem(JOURNAL_TF_STORAGE_KEY, "invalid");
  useJournalStore.setState({ tf: loadJournalTf(), selection: null });
  stubJournalTradeFetch();

  const view = renderWithProviders(<JournalPage />, { route: "/journal" });
  const chart = await screen.findByTestId("journal-candle-chart");
  expect(chart.getAttribute("data-tf")).toBe("3");
  expect(chart.getAttribute("data-period")).toBe("3m");

  const tfGroup = screen.getByRole("group", { name: "봉 주기" });
  expect(within(tfGroup).getByRole("button", { name: "3분" }).getAttribute("aria-pressed")).toBe("true");
  view.client.clear();
});

test("JournalPage keeps the selected timeframe across unmount and remount", async () => {
  stubJournalTradeFetch();

  const first = renderWithProviders(<JournalPage />, { route: "/journal" });
  const firstChart = await screen.findByTestId("journal-candle-chart");
  expect(firstChart.getAttribute("data-tf")).toBe("3");

  const tfGroup = screen.getByRole("group", { name: "봉 주기" });
  fireEvent.click(within(tfGroup).getByRole("button", { name: "일봉" }));

  await waitFor(() => expect(screen.getByTestId("journal-candle-chart").getAttribute("data-tf")).toBe("D"));
  expect(localStorage.getItem(JOURNAL_TF_STORAGE_KEY)).toBe("D");

  first.unmount();
  first.client.clear();

  const second = renderWithProviders(<JournalPage />, { route: "/journal" });
  const secondChart = await screen.findByTestId("journal-candle-chart");
  expect(secondChart.getAttribute("data-tf")).toBe("D");
  expect(secondChart.getAttribute("data-period")).toBe("D");
  expect(
    within(screen.getByRole("group", { name: "봉 주기" })).getByRole("button", { name: "일봉" }).getAttribute("aria-pressed"),
  ).toBe("true");
  second.client.clear();
});
