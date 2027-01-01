// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PHONE_STATE_STORAGE_KEY, usePhoneShellStore } from "../phone-shell/phoneState";
import { preloadPage } from "../page-rail/PageStage";
import { phoneScreenRegistry } from "../phone-shell/registry";
import { MarketPage } from "./MarketPage";
import { PhoneShell } from "../phone-shell/PhoneShell";

const HISTOGRAM_BUCKETS = [
  { label: "≤-10%", count: 18, sharePct: 0.7 },
  { label: "-10~-5%", count: 64, sharePct: 2.5 },
  { label: "-5~-2%", count: 210, sharePct: 8.1 },
  { label: "-2~-0.5%", count: 420, sharePct: 16.2 },
  { label: "-0.5~+0.5%", count: 480, sharePct: 18.5 },
  { label: "+0.5~+2%", count: 560, sharePct: 21.6 },
  { label: "+2~+5%", count: 310, sharePct: 11.9 },
  { label: "+5~+10%", count: 112, sharePct: 4.3 },
  { label: "≥+10%", count: 26, sharePct: 1.0 },
];

function mockMarketApi() {
  const ctx = (market: "kospi" | "kosdaq") => ({
    market,
    phase: "regular",
    receivedAt: 1762662240,
    source: "kiwoom",
  });

  stubFetch((call) => {
    const market = call.url.searchParams.get("market") === "kosdaq" ? "kosdaq" : "kospi";
    if (call.pathname === "/api/market-overview/index") {
      return {
        body: {
          context: ctx(market),
          index: {
            status: "ok",
            value: {
              code: market === "kospi" ? "001" : "101",
              name: market === "kospi" ? "코스피" : "코스닥",
              level: market === "kospi" ? 2650.12 : 850.5,
              changeRate: market === "kospi" ? 0.85 : -0.3,
              breadth: { rising: 520, flat: 70, falling: 340, upperLimit: 4, lowerLimit: 1 },
              tradeValueEok: market === "kospi" ? 91000 : 60000,
              volatility: market === "kospi" ? { level: 18.4, changeRate: -1.2 } : null,
            },
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/flow/intraday") {
      return {
        body: {
          context: ctx(market),
          day: "2026-11-09",
          points: [
            {
              at: 1762646400,
              individualEok: 310,
              foreignEok: -210,
              institutionEok: 20,
              programEok: 120,
              futuresPrice: 562.45,
              futuresForeignEok: 450,
              futuresInstitutionEok: -200,
              futuresIndividualEok: -250,
              futuresForeignContracts: 1200,
              futuresInstitutionContracts: -500,
              institutionDetailEok: {
                financialInvestment: -120,
                investmentTrust: -90,
                pensionFund: -60,
                privateFund: -30,
                insurance: 10,
                bank: 20,
                otherFinancial: 60,
                state: 90,
                otherCorporation: 15,
              },
            },
          ],
          futuresQuote: {
            contractCode: "101S6000",
            contractMonth: "202612",
            price: 562.45,
            basePrice: 560.0,
            change: 2.45,
            changeRate: 0.44,
            basis: 0.42,
            openInterest: 340000,
            volume: 120000,
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/flow") {
      const period = call.url.searchParams.get("period") ?? "20";
      return {
        body: {
          context: ctx(market),
          period,
          investors: {
            status: "ok",
            value: [
              { date: "2026-11-08", individualEok: 100, foreignEok: -50, institutionEok: -50 },
              { date: "2026-11-09", individualEok: 200, foreignEok: -100, institutionEok: -100 },
            ],
          },
          program: { status: "ok", value: [] },
          futures: { status: "ok", value: { coverageDays: 20, days: [] } },
        },
      };
    }
    if (call.pathname === "/api/market-overview/net-leaders") {
      return {
        body: {
          investor: "foreign",
          kospi: {
            netBuy: [{ code: "005930", name: "삼성전자", netEok: 1200, changeRate: 1.5 }],
            netSell: [{ code: "035420", name: "NAVER", netEok: -800, changeRate: -1.1 }],
          },
          kosdaq: {
            netBuy: [{ code: "247540", name: "에코프로비엠", netEok: 400, changeRate: 2.2 }],
            netSell: [{ code: "196170", name: "알테오젠", netEok: -300, changeRate: -0.9 }],
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/turnover") {
      return {
        body: {
          context: ctx(market),
          period: "20",
          days: {
            status: "ok",
            value: [
              { date: "2026-11-08", tradeValueEok: 81000 },
              { date: "2026-11-09", tradeValueEok: 91000 },
            ],
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/credit") {
      return {
        body: {
          context: ctx(market),
          period: "20",
          days: [
            { date: "2026-11-08", balanceEok: 102000 },
            { date: "2026-11-09", balanceEok: 103500 },
          ],
        },
      };
    }
    if (call.pathname === "/api/market-overview/sectors") {
      return {
        body: {
          context: ctx(market),
          sectors: {
            status: "ok",
            value: [
              { code: "013", name: "전기전자", changeRate: 2.1, tradeValueEok: 30000 },
              { code: "008", name: "화학", changeRate: -0.8, tradeValueEok: 12000 },
            ],
          },
          flows: {
            status: "ok",
            value: [
              { code: "013", foreignEok: 1500, institutionEok: 300, individualEok: -1800 },
              { code: "008", foreignEok: -200, institutionEok: -50, individualEok: 250 },
            ],
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/derived") {
      return {
        body: {
          scope: "all",
          histogramBasis: "regular",
          histogram: { status: "ok", value: HISTOGRAM_BUCKETS },
          venueShare: {
            status: "ok",
            value: { krxRatioPct: 92.4, krxTradeValueEok: 138000, nxtRatioPct: 7.6, nxtTradeValueEok: 11300 },
          },
          maThrust: {
            status: "ok",
            value: {
              totalStocks: 2500,
              asOf: "2026-11-09",
              above5Pct: 62.4,
              above20Pct: 58.6,
              above60Pct: 51.3,
              above200Pct: 47.9,
              history20d: [
                { date: "2026-11-08", above20Pct: 55.2 },
                { date: "2026-11-09", above20Pct: 58.6 },
              ],
            },
          },
        },
      };
    }
    if (call.pathname === "/api/market-overview/featured") {
      return {
        body: {
          limitUp: { status: "ok", value: { total: 2, truncated: false, stocks: [] } },
          limitDown: { status: "ok", value: { total: 0, truncated: false, stocks: [] } },
          newHigh: { status: "ok", value: { total: 1, truncated: false, stocks: [] } },
          newLow: { status: "ok", value: { total: 0, truncated: false, stocks: [] } },
          volumeSurge: { status: "ok", value: { total: 0, truncated: false, stocks: [] } },
          vi: { status: "ok", value: { total: 0, truncated: false, stocks: [] } },
        },
      };
    }
    if (call.pathname === "/api/market-overview/pro") {
      return {
        body: {
          scope: "all",
          rrg: { status: "ok", value: { asOf: "2026-11-09", themes: [], sectors: [] } },
          disclosures: {
            status: "ok",
            value: {
              totalMatched: 1,
              items: [
                {
                  code: "005380",
                  name: "현대차",
                  category: "shareholder",
                  reportName: "자기주식 취득 결정",
                  receiptDate: "20261109",
                  receiptNo: "20261109000123",
                  changeRate: 1.4,
                },
              ],
            },
          },
        },
      };
    }
    if (call.pathname.startsWith("/api/bars")) {
      return { body: { bars: [], current: null, nextBefore: null } };
    }
    return { body: {} };
  });
}

function renderViewport(ui: ReactNode, { desktop, route = "/market" }: { desktop: boolean; route?: string }) {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: desktop ? query.includes("min-width") || query.includes("width >=") : query.includes("width <"),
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
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => Promise.all([phoneScreenRegistry.preload("flow"), ...(["heatmap", "market", "etf"] as const).map(preloadPage)]));

beforeEach(() => {
  localStorage.removeItem(PHONE_STATE_STORAGE_KEY);
  usePhoneShellStore.setState({ marketTab: "flow" });
  useServerModeStore.setState({ kind: "local" });
  mockMarketApi();
});

resetDomAfterEach();

const currentPane = () => within(document.querySelector<HTMLElement>('[data-phone-pane="page-market"], [data-phone-pane="flow"]')!);

test("휴대폰 셸은 시장 여섯 보기를 이름 줄로 그리고 상단 .mk-nav를 그리지 않는다", async () => {
  renderViewport(<PhoneShell page="market" />, { desktop: false, route: "/market?view=flow" });

  const root = await screen.findByTestId("phone-market-screen");
  expect(root.getAttribute("data-market-tab")).toBe("flow");
  expect(document.querySelector(".mk-nav")).toBeNull();

  const row = screen.getByRole("tablist", { name: "시장 보기" });
  const tabs = within(row).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual(["오늘", "시황", "캘린더", "히트맵", "수급", "업종", "등락", "ETF"]);
  expect(tabs[4]!.getAttribute("aria-selected")).toBe("true");
});

test("이름 줄로 보기를 바꾸면 지금 칸에는 그 보기의 구획만 있고 스토어에 저장된다", async () => {
  renderViewport(<PhoneShell page="market" />, { desktop: false, route: "/market?view=flow" });

  await screen.findByTestId("phone-market-index-strip");
  expect(screen.queryByTestId("phone-market-rotation")).toBeNull();
  expect(screen.queryByTestId("phone-breadth-distribution")).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "업종" }));

  await screen.findByTestId("phone-market-rotation");
  expect(currentPane().queryByTestId("phone-market-index-strip")).toBeNull();
  expect(currentPane().queryByTestId("phone-breadth-distribution")).toBeNull();
  expect(usePhoneShellStore.getState().marketTab).toBe("rotation");

  fireEvent.click(screen.getByRole("tab", { name: "등락" }));

  await screen.findByTestId("phone-breadth-distribution");
  expect(currentPane().queryByTestId("phone-market-index-strip")).toBeNull();
  expect(currentPane().queryByTestId("phone-market-rotation")).toBeNull();
  expect(usePhoneShellStore.getState().marketTab).toBe("breadth");
});

test("등락 · 공시 탭은 8개 경계 눈금을 잘림 없이 표시한다", async () => {
  renderViewport(<MarketPage />, { desktop: false, route: "/market?view=breadth" });

  await screen.findByTestId("phone-breadth-distribution");
  const ticks = await screen.findAllByTestId("phone-breadth-tick");
  expect(ticks.map((node) => node.textContent)).toEqual([
    "−10",
    "−5",
    "−2",
    "−0.5",
    "+0.5",
    "+2",
    "+5",
    "+10%",
  ]);
});

test("수급 탭의 기간 버튼으로 바텀 시트를 열어 기간과 단위를 바꿀 수 있다", async () => {
  renderViewport(<MarketPage />, { desktop: false });

  const trigger = await screen.findByTestId("phone-market-period-trigger");
  expect(trigger.textContent).toContain("오늘");

  fireEvent.click(trigger);

  const sheet = await screen.findByTestId("phone-market-period-sheet");
  const weekBtn = within(sheet).getByRole("button", { name: "주" });
  expect(weekBtn).toHaveProperty("disabled", true);

  fireEvent.click(within(sheet).getByRole("button", { name: "1년" }));

  await waitFor(() => {
    expect(within(sheet).getByRole("button", { name: "주" })).toHaveProperty("disabled", false);
  });

  fireEvent.click(within(sheet).getByRole("button", { name: "주" }));

  await waitFor(() => {
    expect(screen.getByTestId("phone-market-period-trigger").textContent).toContain("1년 · 주");
  });
});

test("데스크톱 뷰포트에서는 주소의 보기를 지닌 채 홈으로 보낸다", () => {
  const Landed = () => <output>{useLocation().pathname + useLocation().search}</output>;
  renderViewport(<><MarketPage /><Landed /></>, { desktop: true, route: "/market?view=breadth" });

  expect(screen.queryByTestId("phone-market-screen")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("/?view=breadth");
});
