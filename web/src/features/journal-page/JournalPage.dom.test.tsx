// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { LinkView } from "../../gateway/client";
import { GatewayRefused } from "../../gateway/orders";
import * as gatewayStart from "../../gateway/start";
import { useServerModeStore } from "../../api/serverMode";
import type { BrokerPast } from "../../api/executionHistory";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { todayKstIso } from "./journalEngine";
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
  useJournalStore.setState({
    tf: null,
    selection: null,
    period: { type: "month", anchor: todayKstIso() },
    anchorTouched: false,
  });
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: null });
});

resetDomAfterEach();

test("매매 복기 페이지는 PageFrame 안에서 열리고 공개 모드에서 키 유무와 오늘만 계좌를 구분한다", async () => {
  const seenPaths: string[] = [];
  stubFetch(({ pathname }) => {
    seenPaths.push(pathname);
    return { body: { records: [] } };
  });

  const local = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(local.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("journal-page")).toBeTruthy();
  local.unmount();
  local.client.clear();

  seenPaths.length = 0;
  useServerModeStore.setState({ kind: "public" });
  const pub = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(pub.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("journal-no-keys").textContent).toContain("증권사 키를 등록하면 매매 복기를 볼 수 있습니다");
  expect(screen.queryByTestId("key-gate")).toBeNull();
  expect(seenPaths.filter((p) => p.startsWith("/api/trading/") || p.startsWith("/api/system/"))).toEqual([]);
  pub.unmount();
  pub.client.clear();

  seenPaths.length = 0;
  const executionHistory = vi.fn(async (_account: string | null, range: readonly [string, string] | null) => {
    if (range !== null && range[1] < "2026-11-09") {
      throw new GatewayRefused({ code: "unsupported", manualActionRequired: false });
    }
    return {
      history: { accountRef: "kiwoom:5000000100", today: "2026-11-09", from: range?.[0] ?? "2026-11-09", to: range?.[1] ?? "2026-11-09", days: [], pendingDays: 0 },
      past: { kind: "full" } as const,
    };
  });
  const status: OrdersStatus = {
    state: "on",
    accountRef: "kiwoom:5000000100",
    accountTail: "00",
    message: "",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: false, state: "on", accountRef: "kiwoom:5000000100", accountTail: "00" }],
  };
  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink(listener: (view: LinkView) => void) {
        listener({ link: "open", session: null });
        return () => {};
      },
    },
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  try {
    useJournalStore.getState().setPeriod({ type: "day", anchor: "2026-11-06" });
    const pubConnected = renderWithProviders(<JournalPage />, { route: "/journal" });
    const notice = await screen.findByTestId("journal-today-only");
    expect(notice.textContent).toContain("이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다");
    expect(screen.queryByTestId("key-gate")).toBeNull();
    expect(seenPaths.filter((p) => p.startsWith("/api/trading/executions"))).toEqual([]);
    pubConnected.unmount();
    pubConnected.client.clear();
  } finally {
    spy.mockRestore();
  }
});

test("JournalPage waits for useOrdersStatus before calling execution history and forensics with the selected account", async () => {
  useServerModeStore.setState({ kind: "public" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "acc-second" });

  let resolveOrders!: (reply: OrdersStatus) => void;
  const historyAccounts: (string | null)[] = [];
  const forensicsAccounts: (string | null)[] = [];

  const publicHistory = await import("../../journal/publicHistory");
  const publicForensics = await import("../../journal/publicForensics");
  const histSpy = vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (account) => {
    historyAccounts.push(account);
    return {
      history: {
        accountRef: account ?? "",
        today: "2026-11-27",
        from: "2026-11-27",
        to: "2026-11-27",
        days: [],
        pendingDays: 0,
      },
      past: { kind: "full" },
    };
  });
  const forSpy = vi.spyOn(publicForensics, "computePublicExecutionForensics").mockImplementation(async (account, date) => {
    forensicsAccounts.push(account);
    return { date: date ?? "20261127", account: account ?? "", items: [] };
  });
  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink(listener: (view: LinkView) => void) {
        listener({ link: "open", session: null });
        return () => {};
      },
    },
    orders: {
      status: () =>
        new Promise<OrdersStatus>((resolve) => {
          resolveOrders = resolve;
        }),
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  stubFetch(() => ({ body: {} }));

  try {
    const view = renderWithProviders(<JournalPage />, { route: "/journal" });
    await waitFor(() => expect(resolveOrders).toBeDefined());
    expect(historyAccounts).toEqual([]);
    expect(forensicsAccounts).toEqual([]);

    await act(async () => {
      resolveOrders({
        state: "on",
        accountRef: "acc-market",
        accountTail: "01",
        message: "",
        accounts: [
          { keyId: "k1", broker: "kiwoom", alias: "시세", market: true, state: "on", accountRef: "acc-market", accountTail: "01" },
          { keyId: "k2", broker: "kis", alias: "한투", market: false, state: "on", accountRef: "acc-second", accountTail: "02" },
        ],
      });
    });

    await waitFor(() => expect(historyAccounts).toEqual(["acc-second"]));
    expect(forensicsAccounts).toEqual([]);
    view.client.clear();
  } finally {
    spy.mockRestore();
    histSpy.mockRestore();
    forSpy.mockRestore();
  }
});

async function stubJournalTradeFetch() {
  useServerModeStore.setState({ kind: "public" });
  const status: OrdersStatus = {
    state: "on",
    accountRef: "acc-1",
    accountTail: "01",
    message: "",
    accounts: [
      { keyId: "k1", broker: "kiwoom", alias: "시세", market: true, state: "on", accountRef: "acc-1", accountTail: "01" },
    ],
  };
  const publicHistory = await import("../../journal/publicHistory");
  const publicForensics = await import("../../journal/publicForensics");
  const histSpy = vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (_account, range) => ({
    history: {
      accountRef: "acc-1",
      today: "2026-11-27",
      from: range?.[0] ?? "2026-11-01",
      to: range?.[1] ?? "2026-11-30",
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
    past: { kind: "full" },
  }));
  const forSpy = vi.spyOn(publicForensics, "computePublicExecutionForensics").mockResolvedValue({
    date: "20261127",
    account: "acc-1",
    items: [],
  });
  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink(listener: (view: LinkView) => void) {
        listener({ link: "open", session: null });
        return () => {};
      },
    },
    orders: { status: async () => status },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  stubFetch(({ pathname, url }) => {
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
  return () => {
    spy.mockRestore();
    histSpy.mockRestore();
    forSpy.mockRestore();
  };
}

test("JournalPage restores a saved timeframe from localStorage on mount", async () => {
  localStorage.setItem(JOURNAL_TF_STORAGE_KEY, "10");
  useJournalStore.setState({ tf: loadJournalTf(), selection: null });
  const cleanup = await stubJournalTradeFetch();
  try {
    const view = renderWithProviders(<JournalPage />, { route: "/journal" });
    const chart = await screen.findByTestId("journal-candle-chart");
    expect(chart.getAttribute("data-tf")).toBe("10");
    expect(chart.getAttribute("data-period")).toBe("10m");

    const tfGroup = screen.getByRole("group", { name: "봉 주기" });
    expect(within(tfGroup).getByRole("button", { name: "10분" }).getAttribute("aria-pressed")).toBe("true");
    view.client.clear();
  } finally {
    cleanup();
  }
});

test("JournalPage falls back to autoTfForTrades when stored timeframe is invalid", async () => {
  localStorage.setItem(JOURNAL_TF_STORAGE_KEY, "invalid");
  useJournalStore.setState({ tf: loadJournalTf(), selection: null });
  const cleanup = await stubJournalTradeFetch();
  try {
    const view = renderWithProviders(<JournalPage />, { route: "/journal" });
    const chart = await screen.findByTestId("journal-candle-chart");
    expect(chart.getAttribute("data-tf")).toBe("3");
    expect(chart.getAttribute("data-period")).toBe("3m");

    const tfGroup = screen.getByRole("group", { name: "봉 주기" });
    expect(within(tfGroup).getByRole("button", { name: "3분" }).getAttribute("aria-pressed")).toBe("true");
    view.client.clear();
  } finally {
    cleanup();
  }
});

test("JournalPage keeps the selected timeframe across unmount and remount", async () => {
  const cleanup = await stubJournalTradeFetch();
  try {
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
  } finally {
    cleanup();
  }
});

test("직결 계좌의 오늘 밖 기간 체결은 오류 띠 없이 오늘만 볼 수 있다는 안내가 되고 오늘로 돌아가면 조회가 이어진다", async () => {
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "kiwoom:5000000100" });
  useJournalStore.getState().setPeriod({ type: "week", anchor: "2020-01-08" });
  const ranges: (readonly [string, string] | null)[] = [];
  const executionHistory = vi.fn(async (_account: string | null, range: readonly [string, string] | null) => {
    ranges.push(range);
    if (range !== null && range[1] < "2026-01-01") throw new GatewayRefused({ code: "unsupported", manualActionRequired: false });
    return { history: { accountRef: "kiwoom:5000000100", today: "2026-12-04", from: "2026-12-04", to: "2026-12-04", days: [], pendingDays: 0 }, past: { kind: "full" } as const };
  });
  const status: OrdersStatus = { state: "on", accountRef: "kiwoom:5000000100", accountTail: "00", message: "", accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: false, state: "on", accountRef: "kiwoom:5000000100", accountTail: "00" }] };
  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: { watchLink: () => () => {} },
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  stubFetch(({ pathname }) => (pathname === "/api/trading/executions/forensics" ? { body: { date: "20261204", account: "kiwoom:5000000100", items: [] } } : { body: {} }));
  try {
    const view = renderWithProviders(<JournalPage />, { route: "/journal" });
    const notice = await screen.findByTestId("journal-today-only");
    expect(notice.textContent).toContain("이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("매매 복기 데이터를 불러오지 못했습니다")).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "오늘로 돌아가기" }));
    await waitFor(() => expect(screen.queryByTestId("journal-today-only")).toBeNull());
    expect(useJournalStore.getState().period.type).toBe("day");
    view.client.clear();
  } finally {
    spy.mockRestore();
  }
});

test("증권사가 안 주는 지난 날이 있으면 빈 화면만 두지 않고 경계를 알리고 모두 받으면 안내가 없다", async () => {
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "kis:12345678-01" });
  let past: BrokerPast = { kind: "served_from", day: "2999-01-01" };
  const executionHistory = vi.fn(async (_account: string | null, [from, to]: readonly [string, string]) => ({
    history: { accountRef: "kis:12345678-01", today: todayKstIso(), from, to, days: [], pendingDays: 0 },
    past,
  }));
  const status: OrdersStatus = {
    state: "on",
    accountRef: "kis:12345678-01",
    accountTail: "01",
    message: "",
    accounts: [
      { keyId: "k1", broker: "kis", alias: "주계좌", market: false, state: "on", accountRef: "kis:12345678-01", accountTail: "01" },
      { keyId: "k2", broker: "kiwoom", alias: "둘째 계좌", market: false, state: "on", accountRef: "kiwoom:5000000100", accountTail: "00" },
    ],
  };
  const spy = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: { watchLink: () => () => {} },
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  stubFetch(() => ({ body: {} }));
  try {
    const blocked = renderWithProviders(<JournalPage />, { route: "/journal" });
    const notice = await screen.findByTestId("journal-past-unavailable");
    expect(notice.textContent).toContain("2999.01.01보다 앞선 체결은 받을 수 없습니다");
    expect(screen.queryByTestId("journal-sync-status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    blocked.unmount();
    blocked.client.clear();

    past = { kind: "full" };
    useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "kiwoom:5000000100" });
    executionHistory.mockClear();
    const served = renderWithProviders(<JournalPage />, { route: "/journal" });
    await screen.findByTestId("journal-summary-band");
    await waitFor(() => expect(executionHistory).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("journal-sync-status")).toBeNull());
    expect(screen.queryByTestId("journal-past-unavailable")).toBeNull();
    served.client.clear();
  } finally {
    spy.mockRestore();
  }
});
