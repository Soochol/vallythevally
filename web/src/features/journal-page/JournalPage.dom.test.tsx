// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { OrderRefused } from "../../orders/orders";
import * as ordersStart from "../../orders/start";
import { useServerModeStore } from "../../api/serverMode";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { BrokerExecutionHistory, BrokerPast, ExecutionHistory } from "../../api/executionHistory";
import * as historyCache from "../../journal/historyCache";
import { enumerateDays, isWeekday } from "../../journal/historyPlan";
import { opaqueAccountRef } from "../../journal/opaqueAccount";
import { TRADING_EXECUTION_HISTORY_QUERY_KEY } from "../../journal/tradingApi";
import { EMPTY_FILTERS } from "./journalTypes";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { connectEngineAccount, installDirectMeta } from "../../test/directKeys";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { computeHistoryQueryRange, todayKstIso } from "./journalEngine";
import { JournalPage } from "./JournalPage";
import { JOURNAL_TF_STORAGE_KEY, loadJournalTf, useJournalStore } from "./journalStore";
import "../../journal/journalDocuments";
import "../../journal/publicForensics";
import "../../journal/publicHistory";

const chartHighlight = vi.hoisted(() => ({ orderNo: null as string | null }));

vi.mock("./JournalCandleChart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./JournalCandleChart")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    JournalCandleChart: (props: Parameters<typeof actual.JournalCandleChart>[0]) => {
      chartHighlight.orderNo = (props.highlightFill ?? props.studio?.highlighted?.[0])?.orderNo ?? null;
      return createElement(actual.JournalCandleChart, props);
    },
  };
});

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

let removeDirectMeta = () => {};

afterEach(() => {
  removeDirectMeta();
  removeDirectMeta = () => {};
});

function connectDirectKey() {
  removeDirectMeta = installDirectMeta();
  connectEngineAccount();
}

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
      throw new OrderRefused({ code: "unsupported", manualActionRequired: false });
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
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
  try {
    connectDirectKey();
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
  connectDirectKey();

  let resolveOrders!: (reply: OrdersStatus) => void;
  const historyAccounts: (string | null)[] = [];
  const forensicsAccounts: (string | null)[] = [];

  const publicHistory = await import("../../journal/publicHistory");
  const publicForensics = await import("../../journal/publicForensics");
  const histSpy = vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (account) => {
    historyAccounts.push(account);
    const today = todayKstIso();
    return {
      history: {
        accountRef: account ?? "",
        today,
        from: today,
        to: today,
        days: [],
        pendingDays: 0,
      },
      past: { kind: "full" },
      missingDays: [],
    };
  });
  const forSpy = vi.spyOn(publicForensics, "computePublicExecutionForensics").mockImplementation(async (account, date) => {
    forensicsAccounts.push(account);
    return { date: date ?? "20261127", account: account ?? "", items: [] };
  });
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: {
      status: () =>
        new Promise<OrdersStatus>((resolve) => {
          resolveOrders = resolve;
        }),
    },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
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
  connectDirectKey();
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
    missingDays: [],
  }));
  const forSpy = vi.spyOn(publicForensics, "computePublicExecutionForensics").mockResolvedValue({
    date: "20261127",
    account: "acc-1",
    items: [],
  });
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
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
    if (range !== null && range[1] < "2026-01-01") throw new OrderRefused({ code: "unsupported", manualActionRequired: false });
    return { history: { accountRef: "kiwoom:5000000100", today: "2026-12-04", from: "2026-12-04", to: "2026-12-04", days: [], pendingDays: 0 }, past: { kind: "full" } as const };
  });
  const status: OrdersStatus = { state: "on", accountRef: "kiwoom:5000000100", accountTail: "00", message: "", accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: false, state: "on", accountRef: "kiwoom:5000000100", accountTail: "00" }] };
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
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
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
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

const HELD_ACCOUNT = "kiwoom:5000000100";
const RANGE_ACCOUNT = "kis:12345678-01";
const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
const OLDER = "2026-12-22";
const SPLIT_DAY = "2026-11-30";
const AFTER_SPLIT = "2026-12-01";
const RECEIVING = "체결 내역을 불러오는 중";
const NO_TRADES = /거래 없음|거래가 없습니다|청산한 거래가 없습니다|완료된 거래가 없습니다/;

const fill = (orderNo: string, code: string, name: string, side: "buy" | "sell", price: number, time: string): TradingExecution =>
  ({ orderNo, code, name, side, quantity: 10, price, time, venue: "krx" });

const SAMSUNG = [fill("B1", "005930", "삼성전자", "buy", 70_000, "09:05:00"), fill("S1", "005930", "삼성전자", "sell", 72_000, "09:20:00")];
const NAVER_BUY = [fill("B2", "035420", "NAVER", "buy", 200_000, "10:00:00")];
const NAVER_SELL = [fill("S2", "035420", "NAVER", "sell", 210_000, "11:00:00")];

interface Held {
  readonly day: string;
  answer(executions?: readonly TradingExecution[]): Promise<void>;
  fail(): Promise<void>;
}

function installRuntime(account: string) {
  const waiting: Held[] = [];
  const executionHistory = (accountRef: string, [from, to]: readonly [string, string]) =>
    new Promise<BrokerExecutionHistory>((resolve, reject) => {
      const settle = (run: () => void) =>
        act(async () => {
          run();
          await new Promise((done) => setTimeout(done, 0));
        });
      waiting.push({
        day: from,
        answer: (executions = []) =>
          settle(() =>
            resolve({
              history: { accountRef, today: TODAY, from, to, days: executions.length > 0 ? [{ day: from, executions: [...executions] }] : [], pendingDays: 0 },
              past: { kind: "full" },
            }),
          ),
        fail: () => settle(() => reject(new Error("synthetic"))),
      });
    });
  const status: OrdersStatus = {
    state: "on",
    accountRef: account,
    accountTail: account.slice(-2),
    message: "",
    accounts: [{ keyId: "k1", broker: account === RANGE_ACCOUNT ? "kis" : "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: account, accountTail: account.slice(-2) }],
  };
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status, executionHistory },
  } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
  const next = async (day: string): Promise<Held> => {
    await waitFor(() => expect(waiting[0]?.day).toBe(day));
    return waiting.shift()!;
  };
  return { waiting, next };
}

function renderPhoneJournal() {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("width <"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/journal"]}>
        <JournalPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

let store: historyCache.JournalHistoryStore;
describe("받은 만큼 보이는 매매 복기", () => {
  beforeEach(() => {
    store = historyCache.createMemoryHistoryStore();
    vi.spyOn(historyCache, "journalHistoryCache").mockImplementation(() => store);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${TODAY}T10:00:00+09:00`));
    useJournalStore.setState({ tf: null, selection: null, period: { type: "month", anchor: TODAY }, anchorTouched: false, filters: EMPTY_FILTERS, quick: "all", demoMode: false, notes: {} });
    useServerModeStore.setState({ kind: "local" });
    useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: HELD_ACCOUNT });
    stubFetch(({ pathname }) => (pathname === "/api/trading/executions/forensics" ? { body: { date: "20261224", account: HELD_ACCOUNT, items: [] } } : { body: {} }));
    connectDirectKey();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function save(day: string, executions: readonly TradingExecution[], account = HELD_ACCOUNT) {
    const { useAccountStore } = await import("../../stores/account");
    const { ANONYMOUS_ACCOUNT_BUCKET } = historyCache;
    expect(useAccountStore.getState().status).toBeNull();
    await store.putConfirmed(ANONYMOUS_ACCOUNT_BUCKET, await opaqueAccountRef(account), day, TODAY, executions);
  }

  function pastWeekdays() {
    const [from, to] = computeHistoryQueryRange(useJournalStore.getState().period, TODAY)!;
    return enumerateDays(from, to).filter((day) => day < TODAY && isWeekday(day));
  }

  async function saveEmptyWeekdaysExcept(asked: readonly string[]) {
    for (const day of pastWeekdays()) if (!asked.includes(day)) await save(day, []);
  }

  async function splitPastIntoTwoAsks() {
    useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: RANGE_ACCOUNT });
    await save(SPLIT_DAY, [], RANGE_ACCOUNT);
  }

  function open(phone = false, account = HELD_ACCOUNT) {
    const runtime = installRuntime(account);
    const view = phone ? renderPhoneJournal() : renderWithProviders(<JournalPage />, { route: "/journal" });
    const queryKey = TRADING_EXECUTION_HISTORY_QUERY_KEY;
    const complete = () =>
      view.client.isFetching({ queryKey }) === 0 && view.client.getQueriesData<ExecutionHistory>({ queryKey }).some(([, data]) => data?.history.pendingDays === 0);
    const answerAll = async (byDay: Readonly<Record<string, readonly TradingExecution[]>>) => {
      while (!complete()) {
        await waitFor(() => expect(runtime.waiting.length > 0 || complete()).toBe(true), { interval: 5 });
        const held = runtime.waiting.shift();
        await held?.answer(byDay[held.day]);
      }
    };
    return { ...runtime, view, answerAll };
  }

  describe.each([
    ["데스크톱", false],
    ["휴대폰", true],
  ] as const)("받는 중인 매매 복기(%s)", (_layout, phone) => {
    const syncStatus = phone ? "phone-journal-sync-status" : "journal-sync-status";

    test("다음 날 답이 멈춰 있어도 먼저 온 날의 거래와 받는 중 표시가 보인다", async () => {
      const { next } = open(phone);
      await (await next(TODAY)).answer(SAMSUNG);
      await next(YESTERDAY);

      expect((await screen.findAllByText("삼성전자")).length).toBeGreaterThan(0);
      expect(screen.getByTestId(syncStatus).textContent).toContain(phone ? "과거 체결 불러오는 중 (27일 남음)" : "27일");
      expect(screen.queryAllByText(NO_TRADES)).toEqual([]);
    });

    test("오늘 답이 멈춰 있어도 저장된 날의 거래가 보인다", async () => {
      await save(OLDER, SAMSUNG);
      const { next } = open(phone);
      await next(TODAY);

      expect((await screen.findAllByText("삼성전자")).length).toBeGreaterThan(0);
    });

    test("거래가 아직 없고 받을 날이 남으면 거래 없음 대신 받는 중을 보인다", async () => {
      const { next } = open(phone);
      await (await next(TODAY)).answer();
      await next(YESTERDAY);

      expect(await screen.findByRole("status", { name: RECEIVING })).toBeTruthy();
      expect(screen.queryByText(NO_TRADES)).toBeNull();
    });

    test.each([
      ["종목", { filters: { ...EMPTY_FILTERS, sym: "999999" } }],
      ["거래 형태", { quick: "swing" }],
    ] as const)("받은 거래를 %s 조건이 모두 가려도 받을 날이 남았으면 거래 없음을 보이지 않는다", async (_condition, state) => {
      useJournalStore.setState(state);
      const { next } = open(phone);
      await (await next(TODAY)).answer(SAMSUNG);
      await next(YESTERDAY);

      expect((await screen.findAllByLabelText(RECEIVING).catch(() => screen.findAllByText("체결 내역을 불러오는 중입니다"))).length).toBeGreaterThan(0);
      expect(screen.queryByText(NO_TRADES)).toBeNull();
    });

    test("받은 날을 저장하지 못해 남은 날이 줄지 않으면 받는 중에 머물지 않고 다시 시도를 보인다", async () => {
      await splitPastIntoTwoAsks();
      store = { ...store, putConfirmed: async () => false, putConfirmedBatch: async () => 0 };
      const { next, view } = open(phone, RANGE_ACCOUNT);
      const settled = () => screen.queryAllByRole("button", { name: /다시 시도/ }).length > 0;
      await (await next(AFTER_SPLIT)).answer();
      await (await next(AFTER_SPLIT)).answer();
      await waitFor(() => expect(view.client.isFetching({ queryKey: TRADING_EXECUTION_HISTORY_QUERY_KEY })).toBe(0));

      await waitFor(() => expect(settled()).toBe(true));
      expect(screen.queryByRole("status", { name: RECEIVING })).toBeNull();
      expect(screen.queryByText(NO_TRADES)).toBeNull();
    });

    test("받을 날이 남은 채 실패하면 거래 없음 대신 오류와 다시 시도를 보인다", async () => {
      const { next } = open(phone);
      await (await next(TODAY)).answer();
      await (await next(YESTERDAY)).fail();

      expect((await screen.findAllByRole("button", { name: /다시 시도/ })).length).toBeGreaterThan(0);
      expect(screen.queryByRole("status", { name: RECEIVING })).toBeNull();
      expect(screen.queryByText(NO_TRADES)).toBeNull();
    });
  });

  describe("체결 행 강조", () => {
    async function openSamsung(phone: boolean) {
      await saveEmptyWeekdaysExcept([]);
      const page = open(phone);
      await page.answerAll({ [TODAY]: SAMSUNG });
      const findTrade = async (name: string, code: string) =>
        phone
          ? within(await screen.findByTestId("phone-journal-trade-list")).findByText(name)
          : screen.findByTestId(`journal-trade-row-${code}`);
      fireEvent.click(await findTrade("삼성전자", "005930"));
      const fillRows = () => Array.from(document.querySelectorAll(phone ? ".phone-jrn-fills-table tbody tr" : ".jrn-fills tbody tr"));
      await waitFor(() => expect(fillRows()).toHaveLength(2));
      const highlighted = () => fillRows().map((row) => row.getAttribute(phone ? "aria-selected" : "data-fill-highlighted") === "true");
      const charted = () => chartHighlight.orderNo;
      const point = (index: number) => (phone ? fireEvent.click(fillRows()[index]!) : fireEvent.mouseEnter(fillRows()[index]!));
      const receiveAgain = async (executions: readonly TradingExecution[]) => {
        act(() => void page.view.client.invalidateQueries({ queryKey: TRADING_EXECUTION_HISTORY_QUERY_KEY }));
        await (await page.next(TODAY)).answer(executions);
        await findTrade("NAVER", "035420");
      };
      return { ...page, fillRows, highlighted, charted, point, receiveAgain };
    }

    const MORE = [...SAMSUNG, fill("B2", "035420", "NAVER", "buy", 200_000, "10:00:00"), fill("S2", "035420", "NAVER", "sell", 210_000, "11:00:00")];

    test.each([
      ["데스크톱", false],
      ["휴대폰", true],
    ] as const)("자료가 새 객체로 다시 만들어져도 표와 차트의 강조가 남는다(%s)", async (_layout, phone) => {
      const { highlighted, charted, point, receiveAgain } = await openSamsung(phone);
      const sold = phone ? 1 : 0;
      const onlySold = phone ? [false, true] : [true, false];
      point(sold);
      expect(highlighted()).toEqual(onlySold);
      expect(charted()).toBe("S1");

      await receiveAgain(MORE);

      expect(highlighted()).toEqual(onlySold);
      expect(charted()).toBe("S1");
    });

    test("마우스가 표를 벗어나면 강조가 풀린다", async () => {
      const { highlighted, charted, point } = await openSamsung(false);
      point(0);
      expect(highlighted()).toEqual([true, false]);

      fireEvent.mouseLeave(document.querySelector(".jrn-fills")!);

      expect(highlighted()).toEqual([false, false]);
      expect(charted()).toBeNull();
    });

    test("다른 거래를 고르면 강조가 풀리고 돌아와도 남지 않는다", async () => {
      const { highlighted, charted, point, receiveAgain } = await openSamsung(false);
      await receiveAgain(MORE);
      point(0);
      expect(highlighted()).toEqual([true, false]);

      fireEvent.click(await screen.findByTestId("journal-trade-row-035420"));
      expect(charted()).toBeNull();
      fireEvent.click(screen.getByTestId("journal-trade-row-005930"));

      expect(highlighted()).toEqual([false, false]);
    });
  });

  describe("다 받은 뒤의 매매 복기", () => {
    const BY_DAY = { [TODAY]: [...SAMSUNG, ...NAVER_SELL], [OLDER]: NAVER_BUY };
    const listText = () => screen.getAllByTestId(/^journal-trade-row-/).map((row) => row.textContent).join("|");
    const pnlText = () => screen.getByTestId("journal-summary-band").textContent;

    test("한 번에 받는 20일을 넘으면 페이지가 남은 날을 이어 받아 끝낸다", async () => {
      const [oldest] = computeHistoryQueryRange(useJournalStore.getState().period, TODAY)!;
      await splitPastIntoTwoAsks();
      const { answerAll, view } = open(false, RANGE_ACCOUNT);
      await answerAll({ [TODAY]: SAMSUNG, [oldest]: NAVER_BUY });
      await waitFor(() => expect(screen.queryByTestId("journal-sync-status")).toBeNull());

      const received = view.client.getQueriesData<ExecutionHistory>({ queryKey: TRADING_EXECUTION_HISTORY_QUERY_KEY }).flatMap(([, data]) => data?.history.days.map(({ day }) => day) ?? []);
      expect(received).toContain(oldest);
      expect(listText()).toContain("삼성전자");
    });

    test("하루씩 받은 거래 목록과 손익 합계가 저장된 것을 한꺼번에 읽었을 때와 같다", async () => {
      await saveEmptyWeekdaysExcept([YESTERDAY, OLDER]);
      const piecewise = open();
      await piecewise.answerAll(BY_DAY);
      await waitFor(() => expect(screen.queryByTestId("journal-sync-status")).toBeNull());
      await piecewise.answerAll(BY_DAY);
      await waitFor(() => expect(listText()).toContain("NAVER"));
      const shown = [listText(), pnlText()];
      piecewise.view.unmount();
      piecewise.view.client.clear();
      useJournalStore.setState({ selection: null });

      const atOnce = open();
      await (await atOnce.next(TODAY)).answer(BY_DAY[TODAY]);
      await waitFor(() => expect(screen.queryByTestId("journal-sync-status")).toBeNull());
      expect([listText(), pnlText()]).toEqual(shown);
    });

    test("다시 받는 동안에도 보이던 거래가 빠지지 않는다", async () => {
      await saveEmptyWeekdaysExcept([YESTERDAY, OLDER]);
      const { answerAll, next, view } = open();
      await answerAll(BY_DAY);
      await waitFor(() => expect(screen.queryByTestId("journal-sync-status")).toBeNull());
      await answerAll(BY_DAY);
      await waitFor(() => expect(listText()).toContain("삼성전자"));

      await act(async () => {
        void view.client.refetchQueries({ queryKey: TRADING_EXECUTION_HISTORY_QUERY_KEY });
      });
      await next(TODAY);

      expect(listText()).toContain("삼성전자");
      expect(listText()).toContain("NAVER");
      expect(screen.queryByTestId("journal-sync-status")?.textContent ?? "").not.toMatch(/\d+일/);
    });

    test("앞선 날이 더해져도 고른 거래가 그대로 골라져 있다", async () => {
      await saveEmptyWeekdaysExcept([YESTERDAY, OLDER]);
      const { next, answerAll } = open();
      await (await next(TODAY)).answer(SAMSUNG);
      await waitFor(() => expect(screen.getByTestId("journal-detail-name").textContent).toContain("삼성전자"));
      fireEvent.click(screen.getByTestId("journal-trade-row-005930"));
      const picked = useJournalStore.getState().selection;
      expect(picked).not.toBeNull();

      await (await next(YESTERDAY)).answer([
        fill("B3", "000660", "SK하이닉스", "buy", 100_000, "09:00:00"),
        fill("S3", "000660", "SK하이닉스", "sell", 101_000, "09:10:00"),
      ]);
      await answerAll({ [TODAY]: SAMSUNG });
      await waitFor(() => expect(listText()).toContain("SK하이닉스"));

      expect(useJournalStore.getState().selection).toEqual(picked);
      expect(screen.getByTestId("journal-detail-name").textContent).toContain("삼성전자");
    });
  });
});
