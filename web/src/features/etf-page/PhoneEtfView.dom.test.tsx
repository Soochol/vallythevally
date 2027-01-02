// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import type { EtfAccumulation } from "../../api/generated/EtfAccumulation";
import type { EtfChanges } from "../../api/generated/EtfChanges";
import type { EtfFlowRanking } from "../../api/generated/EtfFlowRanking";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfFundList } from "../../api/generated/EtfFundList";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import type { EtfHistory } from "../../api/generated/EtfHistory";
import type { EtfSharesSeries } from "../../api/generated/EtfSharesSeries";
import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import { DESKTOP_QUERY } from "../../lib/media";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { EtfPage } from "./EtfPage";
import { PhoneFrame } from "../../test/phoneFrame";

const FUND_444200: EtfFundSummary = {
  code: "444200",
  name: "SOL 코리아메가테크액티브",
  issuer: "신한",
  style: "active",
  picksStocks: true,
  benchmark: "코리아메가테크",
  holdingsCount: 3,
  top5WeightBps: 8400,
  effectiveHoldings: 2.8,
  status: { source: "collected", holdingsAsOf: "2026-11-09", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
  recentActivity: null,
  latestAumWon: 420_000_000_000,
  netFlow5dWon: 21_000_000_000,
};

const FUND_091160: EtfFundSummary = {
  ...FUND_444200,
  code: "091160",
  name: "KODEX 반도체",
  issuer: "삼성",
  style: "passive",
  netFlow5dWon: 52_000_000_000,
};

const FUND_LIST: EtfFundList = { funds: [FUND_444200, FUND_091160] };

const DETAIL_444200: EtfFundDetail = {
  fund: FUND_444200,
  holdings: [
    { code: "000660", name: "SK하이닉스", weightBps: 2400, ma: { ma20: "above", ma60: "above", ma120: "above" } },
    { code: "005930", name: "삼성전자", weightBps: 2200, ma: { ma20: "below", ma60: "above", ma120: "above" } },
    { code: "005380", name: "현대차", weightBps: 1800, ma: { ma20: "above", ma60: "above", ma120: "below" } },
  ],
  maAsOf: "2026-11-09",
};

const HISTORY: EtfHistory = {
  code: "444200",
  firstCollectedOn: "2026-11-01",
  pairs: [
    { before: "2026-11-05", after: "2026-11-09", commonScale: 0.98, added: 1, removed: 0, increased: 1, decreased: 0 },
  ],
};

const CHANGES: EtfChanges = {
  code: "444200",
  before: "2026-11-05",
  after: "2026-11-09",
  commonScale: 0.98,
  rows: [
    { code: "000660", name: "SK하이닉스", beforeQuantity: 1000, afterQuantity: 1200, realChange: 0.22, kind: "increased" },
    { code: "005380", name: "현대차", beforeQuantity: null, afterQuantity: 500, realChange: null, kind: "added" },
  ],
};

const FLOWS: EtfFlowRanking = {
  status: { state: "ready", configured: true, latestDate: "2026-11-09", firstDate: "2026-10-01", collectedDays: 20, backfillTargetDays: 20, lastAttemptAt: null, message: null },
  window: 5,
  direction: "all",
  scope: "all",
  sort: "amount",
  fromDate: "2026-11-03",
  toDate: "2026-11-09",
  dailyDates: [],
  summary: {
    totalEtfCount: 2,
    totalAumWon: 900_000_000_000,
    totalNetFlowWon: 73_000_000_000,
    inflowEtfCount: 2,
    outflowEtfCount: 0,
    inflowTotalWon: 73_000_000_000,
    outflowTotalWon: 0,
    topInflowCode: "091160",
    topInflowName: "KODEX 반도체",
    topInflowWon: 52_000_000_000,
    topOutflowCode: null,
    topOutflowName: null,
    topOutflowWon: null,
  },
  rows: [
    {
      code: "091160",
      name: "KODEX 반도체",
      issuer: "삼성",
      inCatalog: true,
      style: "passive",
      listedShares: 1_000_000,
      shareChange: 120_000,
      shareChangePct: 12,
      netFlowWon: 52_000_000_000,
      netFlow1dWon: 10_000_000_000,
      netFlow5dWon: 52_000_000_000,
      netFlow20dWon: 80_000_000_000,
      flowToAumPct: 8.5,
      aumWon: 500_000_000_000,
      marketCapWon: 500_000_000_000,
      nav: 10_000,
      closePrice: 10_050,
      premiumBps: 50,
      streakDays: 3,
      sparklineFlow: [1, 2, 3],
    },
  ],
};

const ACCUMULATION: EtfAccumulation = {
  window: 5,
  style: "active",
  direction: "buy",
  fromDate: "2026-11-03",
  toDate: "2026-11-09",
  collectedDays: 5,
  comparedDays: [],
  maAsOf: "2026-11-09",
  rows: [
    {
      code: "000660",
      name: "SK하이닉스",
      buyingEtfCount: 6,
      addedEtfCount: 1,
      increasedEtfCount: 5,
      sellingEtfCount: 0,
      removedEtfCount: 0,
      decreasedEtfCount: 0,
      medianRealChange: 0.14,
      ma: { ma20: "above", ma60: "above", ma120: "above" },
      contributors: [
        { fundCode: "444200", fundName: "SOL 코리아메가테크액티브", style: "active", kind: "increased", realChange: 0.14, beforeWeightBps: 2000, afterWeightBps: 2400 },
      ],
    },
  ],
};

const STOCK_HOLDERS: EtfStockHolders = {
  code: "000660",
  name: "SK하이닉스",
  ma: { ma20: "above", ma60: "above", ma120: "above" },
  maAsOf: "2026-11-09",
  flow5dWon: null,
  holders: [
    { fund: FUND_444200, weightBps: 2400 },
    { fund: FUND_091160, weightBps: 1900 },
  ],
};

const SHARES_SERIES: EtfSharesSeries = {
  status: FLOWS.status,
  code: "444200",
  name: "SOL 코리아메가테크액티브",
  inCatalog: true,
  latest: {
    date: "2026-11-09",
    listedShares: 1_000_000,
    aumWon: 420_000_000_000,
    marketCapWon: 420_000_000_000,
    nav: 10_000,
    closePrice: 10_020,
    premiumBps: 20,
    netFlow1dWon: 4_000_000_000,
    netFlow5dWon: 21_000_000_000,
    netFlow20dWon: 35_000_000_000,
    shareChange5dPct: 4.38,
    shareChange20dPct: 8.1,
    streakDays: 3,
  },
  points: [
    {
      date: "2026-11-08",
      listedShares: 960_000,
      shareDelta: 20_000,
      nav: 9_900,
      closePrice: 9_920,
      aumWon: 400_000_000_000,
      marketCapWon: 400_000_000_000,
      netFlowWon: 2_000_000_000,
      cumNetFlowWon: 2_000_000_000,
      premiumBps: 20,
      tradingValueWon: 8_000_000_000,
      splitAdjusted: false,
    },
    {
      date: "2026-11-09",
      listedShares: 1_000_000,
      shareDelta: 40_000,
      nav: 10_000,
      closePrice: 10_020,
      aumWon: 420_000_000_000,
      marketCapWon: 420_000_000_000,
      netFlowWon: 4_000_000_000,
      cumNetFlowWon: 6_000_000_000,
      premiumBps: 20,
      tradingValueWon: 11_000_000_000,
      splitAdjusted: false,
    },
  ],
};

function stubPhoneMedia() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query !== DESKTOP_QUERY && !query.includes("width >="),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  localStorage.clear();
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  usePhoneShellStore.setState({ etfTab: "list", etfFundTab: "holdings" });
});

resetDomAfterEach();

function renderPhoneEtf(route = "/etf", overrides: { accumulation?: EtfAccumulation } = {}) {
  installDomShims();
  stubPhoneMedia();
  if (typeof window.scrollTo !== "function") window.scrollTo = (() => {}) as typeof window.scrollTo;
  stubFetch(({ pathname }) => {
    if (pathname === "/api/etf/funds") return { body: FUND_LIST };
    if (pathname === "/api/etf/funds/444200") return { body: DETAIL_444200 };
    if (pathname === "/api/etf/funds/091160") return { body: { ...DETAIL_444200, fund: FUND_091160 } };
    if (pathname === "/api/etf/funds/444200/history") return { body: HISTORY };
    if (pathname === "/api/etf/funds/444200/changes") return { body: CHANGES };
    if (pathname === "/api/etf/flows") return { body: FLOWS };
    if (pathname === "/api/etf/accumulation") return { body: overrides.accumulation ?? ACCUMULATION };
    if (pathname === "/api/etf/funds/444200/shares") return { body: SHARES_SERIES };
    if (pathname === "/api/etf/funds/091160/shares") return { body: { ...SHARES_SERIES, code: "091160", name: "KODEX 반도체" } };
    if (pathname === "/api/etf/stocks/000660") return { body: STOCK_HOLDERS };
    return { body: {} };
  });

  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/etf" element={<PhoneFrame><EtfPage /></PhoneFrame>} />
          <Route path="/" element={<div data-testid="home-chart" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

test("폰 ETF 시장 모드는 본문 위 고르기 2개(상품·함께 산 종목)만 보이고 ScopeBar가 없다", async () => {
  const { client } = renderPhoneEtf("/etf", {
    accumulation: { ...ACCUMULATION, collectedDays: 1, fromDate: null, toDate: null, rows: [] },
  });

  const root = await screen.findByTestId("phone-etf-screen");
  expect(root.getAttribute("data-etf-mode")).toBe("market");
  expect(root.getAttribute("data-etf-tab")).toBe("list");

  expect(screen.queryByRole("tablist", { name: "ETF 상세" })).toBeNull();
  const chooser = screen.getByRole("radiogroup", { name: "ETF 보기" });
  const tabs = within(chooser).getAllByRole("radio");
  expect(tabs.map((tab) => tab.textContent)).toEqual(["상품", "함께 산 종목"]);
  expect(tabs[0]!.getAttribute("aria-checked")).toBe("true");

  expect(await screen.findByText("SOL 코리아메가테크액티브")).toBeTruthy();
  expect(document.body.textContent).not.toContain("행 클릭");
  expect(document.body.textContent).not.toContain("올리면");

  fireEvent.click(within(chooser).getByRole("radio", { name: "함께 산 종목" }));
  expect(usePhoneShellStore.getState().etfTab).toBe("accumulation");
  expect(screen.queryByRole("button", { name: /역추적/ })).toBeNull();
  expect(document.body.textContent).not.toContain("행 클릭");
  client.clear();
});

test("목록에서 ETF를 고르면 상품 모드로 바뀌고 본문 위 고르기 3개(구성·바뀐 종목·좌수 · 자금)가 뜬다", async () => {
  const { client } = renderPhoneEtf("/etf");

  const fundBtn = await screen.findByRole("button", { name: /SOL 코리아메가테크액티브/ });
  fireEvent.click(fundBtn);

  const root = await screen.findByTestId("phone-etf-screen");
  expect(root.getAttribute("data-etf-mode")).toBe("fund");
  expect(root.getAttribute("data-etf-tab")).toBe("holdings");
  expect(screen.getByTestId("phone-etf-fund-name").textContent).toBe("SOL 코리아메가테크액티브");

  const chooser = screen.getByRole("radiogroup", { name: "ETF 상품 보기" });
  const tabs = within(chooser).getAllByRole("radio");
  expect(tabs.map((tab) => tab.textContent)).toEqual(["구성", "바뀐 종목", "좌수 · 자금"]);
  expect(tabs[0]!.getAttribute("aria-checked")).toBe("true");

  expect(await screen.findByText("상위 5종목")).toBeTruthy();
  expect(screen.queryByTestId("phone-view-row")).toBeNull();
  expect(screen.queryByRole("button", { name: /역추적/ })).toBeNull();
  expect(document.body.textContent).not.toContain("행 클릭");
  expect(document.body.textContent).not.toContain("올리면");

  fireEvent.click(screen.getByTestId("phone-etf-fund-more"));
  const sheet = await screen.findByTestId("phone-etf-fund-sheet");
  expect(within(sheet).getByRole("button", { name: /비교 담기/ })).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "유사 ETF" })).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "ETF 차트 보기" })).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "ETF 목록으로" })).toBeTruthy();
  client.clear();
});

test("상품 구성과 바뀐 종목에서 종목 줄을 누르면 담은 다른 ETF가 열리고 줄별 역추적 단추가 없다", async () => {
  const { client } = renderPhoneEtf("/etf?code=444200&tab=holdings");

  const holdingRow = await screen.findByRole("button", { name: "SK하이닉스 담은 ETF 보기" });
  expect(screen.queryByRole("button", { name: /역추적/ })).toBeNull();
  expect(document.body.textContent).not.toContain("행 클릭");
  expect(document.body.textContent).not.toContain("올리면");

  fireEvent.click(holdingRow);

  expect(await screen.findByText("SK하이닉스 담은 ETF 2개")).toBeTruthy();
  expect(screen.getByRole("button", { name: "KODEX 반도체 구성 보기" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("행 클릭");

  fireEvent.click(screen.getByRole("button", { name: "← 구성으로 돌아가기" }));
  expect(await screen.findByRole("button", { name: "SK하이닉스 담은 ETF 보기" })).toBeTruthy();

  const chooser = screen.getByRole("radiogroup", { name: "ETF 상품 보기" });
  fireEvent.click(within(chooser).getByRole("radio", { name: "바뀐 종목" }));
  const changedRow = await screen.findByRole("button", { name: "SK하이닉스 담은 ETF 보기" });
  expect(screen.queryByRole("button", { name: /역추적/ })).toBeNull();
  expect(document.body.textContent).not.toContain("행 클릭");

  fireEvent.click(changedRow);
  expect(await screen.findByText("SK하이닉스 담은 ETF 2개")).toBeTruthy();

  fireEvent.click(within(screen.getByRole("radiogroup", { name: "ETF 상품 보기" })).getByRole("radio", { name: "좌수 · 자금" }));
  expect(await screen.findByText("현재 상장좌수")).toBeTruthy();
  expect(document.body.textContent).not.toContain("행 클릭");
  client.clear();
});

test("목록에서 필터·검색·정렬 시트와 상품 더 보기(비교 담기·유사 ETF·ETF 목록으로)가 동작한다", async () => {
  const { client } = renderPhoneEtf("/etf");

  expect(await screen.findByText("SOL 코리아메가테크액티브")).toBeTruthy();
  expect(screen.getByText("KODEX 반도체")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "액티브" }));
  expect(screen.getByText("SOL 코리아메가테크액티브")).toBeTruthy();
  expect(screen.queryByText("KODEX 반도체")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "전체" }));
  fireEvent.click(screen.getByRole("button", { name: "ETF 찾기" }));
  const searchInput = screen.getByRole("searchbox", { name: "ETF 이름·코드 검색" });
  fireEvent.change(searchInput, { target: { value: "반도체" } });
  expect(screen.getByText("KODEX 반도체")).toBeTruthy();
  expect(screen.queryByText("SOL 코리아메가테크액티브")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "검색 닫기" }));
  fireEvent.click(screen.getByTestId("phone-etf-sort-trigger"));
  const sortSheet = await screen.findByTestId("phone-etf-sort-sheet");
  fireEvent.click(within(sortSheet).getByRole("button", { name: "5일 유입순" }));
  expect(screen.getByTestId("phone-etf-sort-trigger").textContent).toContain("5일 자금 순");
  expect(screen.getByRole("columnheader", { name: /5일 유입 억/ }).getAttribute("aria-sort")).toBe("descending");

  fireEvent.click(screen.getByRole("button", { name: /SOL 코리아메가테크액티브/ }));
  await screen.findByTestId("phone-etf-fund-name");

  fireEvent.click(screen.getByTestId("phone-etf-fund-more"));
  const fundSheet = await screen.findByTestId("phone-etf-fund-sheet");
  fireEvent.click(within(fundSheet).getByRole("button", { name: /비교 담기/ }));
  expect(await screen.findByRole("region", { name: "비교 바구니" })).toBeTruthy();

  fireEvent.click(screen.getByTestId("phone-etf-fund-more"));
  const fundSheet2 = await screen.findByTestId("phone-etf-fund-sheet");
  fireEvent.click(within(fundSheet2).getByRole("button", { name: "ETF 목록으로" }));
  const root = await screen.findByTestId("phone-etf-screen");
  expect(root.getAttribute("data-etf-mode")).toBe("market");
  expect(root.getAttribute("data-etf-tab")).toBe("list");
  client.clear();
});

test("예전 자금 흐름 주소는 상품 목록을 5일 유입이 큰 순서로 연다", async () => {
  const { client } = renderPhoneEtf("/etf?tab=flows");

  const root = await screen.findByTestId("phone-etf-screen");
  expect(root.getAttribute("data-etf-mode")).toBe("market");
  expect(root.getAttribute("data-etf-tab")).toBe("list");
  const table = await screen.findByRole("table", { name: "ETF 목록" });
  const names = within(table)
    .getAllByRole("button", { name: /SOL|KODEX/ })
    .map((button) => button.textContent);
  expect(names).toEqual(["KODEX 반도체", "SOL 코리아메가테크액티브"]);
  client.clear();
});

test("상품 안의 뒤로 단추는 상품 목록으로 돌아간다", async () => {
  const { client } = renderPhoneEtf("/etf?code=444200&tab=holdings");

  fireEvent.click(await screen.findByRole("button", { name: "뒤로" }));

  expect((await screen.findByTestId("phone-etf-screen")).getAttribute("data-etf-mode")).toBe("market");
  client.clear();
});
