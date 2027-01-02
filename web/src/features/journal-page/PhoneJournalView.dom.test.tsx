// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { useServerModeStore } from "../../api/serverMode";
import "../../journal/publicForensics";
import "../../journal/publicHistory";
import * as ordersStart from "../../orders/start";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { JournalPage } from "./JournalPage";
import { JOURNAL_TF_STORAGE_KEY, useJournalStore } from "./journalStore";
import { EMPTY_FILTERS } from "./journalTypes";
import { PhoneFrame } from "../../test/phoneFrame";

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: (el: HTMLElement) => {
      const chartEl = document.createElement("div");
      el.append(chartEl);
      return {
        addSeries: () => ({
          setData: () => {},
          applyOptions: () => {},
          attachPrimitive: () => {},
          detachPrimitive: () => {},
        }),
        priceScale: () => ({ applyOptions: () => {} }),
        timeScale: () => ({
          options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
          applyOptions: () => {},
          getVisibleLogicalRange: () => null,
          setVisibleLogicalRange: () => {},
          subscribeVisibleLogicalRangeChange: () => {},
          unsubscribeVisibleLogicalRangeChange: () => {},
        }),
        panes: () => [{ attachPrimitive: () => {}, detachPrimitive: () => {} }],
        chartElement: () => chartEl,
        applyOptions: () => {},
        subscribeCrosshairMove: () => {},
        unsubscribeCrosshairMove: () => {},
        remove: () => chartEl.remove(),
      };
    },
  };
});

function renderPhone(ui: ReactNode, route = "/journal") {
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
  if (typeof window.scrollTo !== "function") window.scrollTo = (() => {}) as typeof window.scrollTo;
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <PhoneFrame title="매매 복기">{ui}</PhoneFrame>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  localStorage.removeItem(JOURNAL_TF_STORAGE_KEY);
  useJournalStore.setState({
    tf: null,
    selection: null,
    period: { type: "month", anchor: "2026-12-18" },
    anchorTouched: true,
    periodPicked: true,
    afterCost: true,
    filters: EMPTY_FILTERS,
    quick: "all",
    sort: "time",
    sortDir: -1,
    demoMode: false,
    notes: {},
  });
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: null });
});

resetDomAfterEach();

const MULTI_DAYS = [
  {
    day: "2026-12-16",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:10:00", venue: "krx" },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 73_000, time: "09:25:00", venue: "krx" },
    ],
  },
  {
    day: "2026-12-17",
    executions: [
      { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 200_000, time: "10:15:00", venue: "krx" },
    ],
  },
  {
    day: "2026-12-18",
    executions: [
      { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 194_000, time: "09:30:00", venue: "krx" },
      { orderNo: "B3", code: "035420", name: "NAVER", side: "buy", quantity: 4, price: 210_000, time: "13:40:00", venue: "krx" },
      { orderNo: "S3", code: "035420", name: "NAVER", side: "sell", quantity: 4, price: 220_000, time: "14:10:00", venue: "krx" },
    ],
  },
];

const fill = (orderNo: string, code: string, name: string, side: "buy" | "sell", time: string) => ({ orderNo, code, name, side, quantity: 1, price: 10_000, time, venue: "krx" });

async function setupMultiDayTrades(days: readonly unknown[] = MULTI_DAYS) {
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "acc-1" });

  const status: OrdersStatus = {
    state: "on",
    accountRef: "acc-1",
    accountTail: "01",
    message: "",
    accounts: [
      {
        keyId: "k1",
        broker: "kiwoom",
        alias: "시세",
        market: true,
        state: "on",
        accountRef: "acc-1",
        accountTail: "01",
      },
    ],
  };

  const executionHistory = vi.fn(async (_account: string | null, range: readonly [string, string] | null) => ({
    history: {
      accountRef: "acc-1",
      today: "2026-12-18",
      from: range?.[0] ?? "2026-12-01",
      to: range?.[1] ?? "2026-12-31",
      days,
      pendingDays: 0,
    },
    past: { kind: "full" as const },
  }));
  const spy = vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
    orders: { status: async () => status, executionHistory },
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
    if (pathname === "/api/trading/executions/forensics") {
      return { body: { date: "20261218", account: "acc-1", items: [] } };
    }
    return { body: { records: [] } };
  });

  return () => {
    spy.mockRestore();
  };
}

test("폰 매매 복기 공개 모드 키 없음 화면은 안내를 보여준다", () => {
  useServerModeStore.setState({ kind: "public" });
  stubFetch(() => ({ body: {} }));
  const view = renderPhone(<JournalPage />, "/journal");

  expect(screen.getByTestId("journal-no-keys")).toBeTruthy();
  view.client.clear();
});

test("날짜 칸을 누르면 그날 거래만 남기고 다시 누르면 전체를 복원한다", async () => {
  const cleanup = await setupMultiDayTrades();
  try {
    const view = renderPhone(<JournalPage />, "/journal");

    const days = await screen.findByTestId("phone-journal-days");
    expect(screen.getAllByTestId("phone-journal-trade-row")).toHaveLength(3);

    const day16Btn = days.querySelector<HTMLButtonElement>('[data-journal-day="2026-12-16"]')!;
    const day18Btn = days.querySelector<HTMLButtonElement>('[data-journal-day="2026-12-18"]')!;
    expect(day16Btn).toBeTruthy();
    expect(day18Btn).toBeTruthy();

    fireEvent.click(day16Btn);
    expect(day16Btn.getAttribute("aria-pressed")).toBe("true");
    const filteredRows = screen.getAllByTestId("phone-journal-trade-row");
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]!.textContent).toContain("삼성전자");
    expect(screen.getByTestId("phone-journal-list-heading").textContent).toContain("12월 16일 · 1건");

    fireEvent.click(day16Btn);
    expect(day16Btn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getAllByTestId("phone-journal-trade-row")).toHaveLength(3);
    view.client.clear();
  } finally {
    cleanup();
  }
});

test("산 날 정렬은 판 때가 아니라 보이는 산 날과 산 시각을 따른다", async () => {
  const cleanup = await setupMultiDayTrades([
    {
      day: "2026-12-16",
      executions: [
        fill("B1", "005930", "삼성전자", "buy", "09:10:00"),
        fill("B2", "000660", "SK하이닉스", "buy", "10:00:00"),
        fill("S2", "000660", "SK하이닉스", "sell", "10:30:00"),
        fill("S1", "005930", "삼성전자", "sell", "15:00:00"),
      ],
    },
    { day: "2026-12-18", executions: [fill("B3", "035420", "NAVER", "buy", "09:00:00"), fill("S3", "035420", "NAVER", "sell", "09:05:00")] },
  ]);
  try {
    const view = renderPhone(<JournalPage />, "/journal");
    const names = () => screen.getAllByTestId("phone-journal-trade-row").map((row) => row.querySelector(".phone-jrn-name")?.textContent);

    await screen.findByTestId("phone-journal-days");
    expect(names()).toEqual(["NAVER", "SK하이닉스", "삼성전자"]);

    fireEvent.click(screen.getByRole("button", { name: /^산 날/ }));
    expect(names()).toEqual(["삼성전자", "SK하이닉스", "NAVER"]);
    view.client.clear();
  } finally {
    cleanup();
  }
});

test("기간 시트와 필터 시트로 기간·세후·종목·당일/스윙·정렬을 바꿀 수 있고 탭 전환 시 유지된다", async () => {
  const cleanup = await setupMultiDayTrades();
  try {
    const view = renderPhone(<JournalPage />, "/journal");

    await screen.findByTestId("phone-journal-days");

    fireEvent.click(screen.getByTestId("phone-journal-period-trigger"));
    const periodSheet = screen.getByTestId("phone-journal-period-sheet");
    expect(within(periodSheet).getByRole("button", { name: "월" }).getAttribute("aria-pressed")).toBe("true");
    const afterCostSwitch = within(periodSheet).getByTestId("phone-journal-after-cost");
    expect(afterCostSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(afterCostSwitch);
    expect(useJournalStore.getState().afterCost).toBe(false);
    fireEvent.click(within(periodSheet).getByRole("button", { name: "닫기" }));

    fireEvent.click(screen.getByTestId("phone-journal-filter-trigger"));
    const filterSheet = screen.getByTestId("phone-journal-filter-sheet");
    fireEvent.click(within(filterSheet).getByRole("button", { name: "삼성전자" }));
    fireEvent.click(within(filterSheet).getByRole("button", { name: "닫기" }));
    expect(screen.getAllByTestId("phone-journal-trade-row")).toHaveLength(1);
    expect(screen.getAllByTestId("phone-journal-trade-row")[0]!.textContent).toContain("삼성전자");

    fireEvent.click(screen.getByTestId("phone-journal-filter-trigger"));
    const filterSheetSymReset = screen.getByTestId("phone-journal-filter-sheet");
    fireEvent.click(within(filterSheetSymReset).getByTestId("phone-journal-filter-reset"));
    fireEvent.click(within(filterSheetSymReset).getByRole("button", { name: "스윙" }));
    fireEvent.click(within(filterSheetSymReset).getByRole("button", { name: "닫기" }));

    const swingRows = screen.getAllByTestId("phone-journal-trade-row");
    expect(swingRows).toHaveLength(1);
    expect(swingRows[0]!.textContent).toContain("SK하이닉스");

    const viewRow = screen.getByTestId("phone-view-row");
    fireEvent.click(within(viewRow).getByRole("tab", { name: "분석" }));
    expect(screen.getByTestId("phone-journal-kpis")).toBeTruthy();
    const axis = screen.getByTestId("phone-journal-axis");
    expect(within(axis).getByRole("table")).toBeTruthy();
    fireEvent.click(within(axis).getByRole("radio", { name: "진입" }));
    expect(within(axis).getByRole("table").textContent).toContain("합계");
    expect(useJournalStore.getState().quick).toBe("swing");
    expect(useJournalStore.getState().afterCost).toBe(false);

    fireEvent.click(within(viewRow).getByRole("tab", { name: "거래" }));
    expect(screen.getAllByTestId("phone-journal-trade-row")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("phone-journal-filter-trigger"));
    const filterSheet2 = screen.getByTestId("phone-journal-filter-sheet");
    fireEvent.click(within(filterSheet2).getByTestId("phone-journal-filter-reset"));
    fireEvent.click(within(filterSheet2).getByRole("button", { name: "손익" }));
    fireEvent.click(within(filterSheet2).getByRole("button", { name: "닫기" }));

    const sortedRows = screen.getAllByTestId("phone-journal-trade-row");
    expect(sortedRows).toHaveLength(3);
    expect(sortedRows[0]!.textContent).toContain("NAVER");
    expect(sortedRows[2]!.textContent).toContain("SK하이닉스");

    fireEvent.click(sortedRows[0]!);
    const tradeSheet = await screen.findByTestId("phone-journal-trade-sheet");
    expect(within(tradeSheet).getByRole("button", { name: "차트에서 보기" })).toBeTruthy();
    expect(within(tradeSheet).getByTestId("phone-journal-memo-input")).toBeTruthy();

    fireEvent.click(within(tradeSheet).getByRole("button", { name: "#원칙준수" }));
    await waitFor(() => {
      expect(within(tradeSheet).getByRole("button", { name: "#원칙준수" }).getAttribute("aria-pressed")).toBe("true");
    });
    fireEvent.click(within(tradeSheet).getByRole("button", { name: "닫기" }));

    fireEvent.click(screen.getByTestId("phone-journal-filter-trigger"));
    const tagSheet = screen.getByTestId("phone-journal-filter-sheet");
    fireEvent.click(within(tagSheet).getByRole("button", { name: "#원칙준수" }));
    fireEvent.click(within(tagSheet).getByRole("button", { name: "닫기" }));
    const tagFiltered = screen.getAllByTestId("phone-journal-trade-row");
    expect(tagFiltered).toHaveLength(1);
    expect(tagFiltered[0]!.textContent).toContain("NAVER");

    fireEvent.click(screen.getByTestId("phone-journal-period-trigger"));
    const periodSwitchSheet = screen.getByTestId("phone-journal-period-sheet");
    fireEvent.click(within(periodSwitchSheet).getByRole("button", { name: "주" }));
    expect(useJournalStore.getState().period.type).toBe("week");
    fireEvent.click(within(periodSwitchSheet).getByRole("button", { name: "닫기" }));

    view.client.clear();
  } finally {
    cleanup();
  }
});

test("/journal/analytics 경로로 열면 폰 이름 줄의 분석 탭이 기본 선택된다", async () => {
  const cleanup = await setupMultiDayTrades();
  try {
    const view = renderPhone(<JournalPage />, "/journal/analytics");

    const viewRow = await screen.findByTestId("phone-view-row");
    expect(within(viewRow).getByRole("tab", { name: "분석" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("phone-journal-analytics")).toBeTruthy();
    await waitFor(() => {
      const kpisText = screen.getByTestId("phone-journal-kpis").textContent ?? "";
      expect(kpisText).toMatch(/평균 수익\+/);
      expect(kpisText).toMatch(/평균 손실−/);
    });
    view.client.clear();
  } finally {
    cleanup();
  }
});
