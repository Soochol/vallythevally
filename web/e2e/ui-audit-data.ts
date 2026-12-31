import type { Page } from "@playwright/test";
import type { Fundamentals } from "../src/api/generated/Fundamentals";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_LAYOUT_ID, cell, expect, type Scenario } from "./harness";

export const CLOCK = "20261109100000";
export const SYMBOLS = ["005930", "000660", "035420", "005380", "051910", "068270"];

export const useLook = (page: Page, theme = "editorial-dark", density = "compact") =>
  page.addInitScript(([storedTheme, storedDensity]) => {
    localStorage.setItem("vally.theme", storedTheme!);
    localStorage.setItem("vally.density", storedDensity!);
  }, [theme, density]);

export function seedWatchlist(scenario: Scenario): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: SYMBOLS, groups: [] } : list)),
  });
}

export function addWindows(scenario: Scenario, extra: LayoutWindow[]): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: [...layout.windows, ...extra], placement: {}, revision: layout.revision + 1 });
}

export const marketWindows = (...kinds: LayoutWindow["kind"][]): LayoutWindow[] =>
  kinds.map((kind) => ({ id: `w-${kind}`, link: null, kind }) as LayoutWindow);

export function serveMarketData(scenario: Scenario): void {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: 91_000, lowerLimit: 49_000, marketCap: 82_400_000_000, listedShares: null, per: 14.21, pbr: 1.1, roe: null, eps: null, bps: null, foreignExhaustionRate: 54.12, creditRate: 0.32, high52w: 88_000, low52w: 51_000 } satisfies Fundamentals,
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: Array.from({ length: 30 }, (_, i) => ({ time: `10:00:${String(59 - i).padStart(2, "0")}`, price: 70_000 + ((i * 37) % 5) * 100, quantity: (i % 3 === 0 ? -1 : 1) * (10 + ((i * 53) % 900)), exchange: i % 4 === 0 ? "nxt" : "krx" })),
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + i * 100, quantity: 1_000 + i * 1_220 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - i * 100, quantity: 14_000 - i * 900 })),
      totalAskQuantity: 140_000,
      totalBidQuantity: 160_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/program-trades", {
    body: {
      symbol: "005930",
      points: ["09:00:00", "09:01:00", "09:02:00", "09:03:00", "09:04:00"].map((time, i) => ({ time, price: 70_000 + 100 * i, buyQuantity: 100 * (i + 1), sellQuantity: 60, netQuantity: 10 * (i + 1) * (i % 2 === 0 ? 1 : -1), buyAmount: 0, sellAmount: 0, netAmount: 0 })),
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname === "/api/news", {
    body: {
      items: [
        {
          id: "20261109:0002:01:10",
          date: "2026-11-09",
          time: "09:40:00",
          seq: "0002",
          pressCode: "01",
          categoryCode: "10",
          pressName: "합성언론",
          title: "삼성전자 반도체 투자 확대 발표",
          symbols: ["005930"],
          symbolName: "삼성전자",
        },
        {
          id: "20261109:0001:01:10",
          date: "2026-11-09",
          time: "09:15:00",
          seq: "0001",
          pressCode: "01",
          categoryCode: "10",
          pressName: "합성통신",
          title: "삼성전자 4분기 실적 전망 상향",
          symbols: ["005930"],
          symbolName: "삼성전자",
        },
      ],
      nextCursor: null,
    },
  });
}

const investorDay = (index: number) => {
  const side = index % 3 === 0 ? -1 : 1;
  return {
    day: `2026-11-0${9 - index}`,
    closeWon: 70_000 - index * 400,
    changeRateBp: side * (60 + index * 20),
    volume: 1_200_000 + index * 40_000,
    turnoverMillionWon: 84_000 + index * 900,
    individual: -side * (320 + index * 15),
    foreign: side * (250 + index * 20),
    institution: side * (70 - index * 5),
    financialInvestment: side * 40,
    insurance: 0,
    investmentTrust: side * 20,
    otherFinancial: 0,
    bank: 0,
    pensionFund: side * 10,
    privateFund: 0,
    government: 0,
    otherCorporation: 0,
    domesticForeign: 0,
  };
};

export function serveWindowData(scenario: Scenario): void {
  scenario.reply((url) => url.pathname === "/api/kiwoom-themes", {
    body: {
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      themes: [
        { code: "319", name: "반도체 장비", stockCount: 12, changeRate: 3.42, periodReturn: 3.42, rising: 10, falling: 2, leaders: ["SK하이닉스", "삼성전자"] },
        { code: "320", name: "2차전지", stockCount: 18, changeRate: -1.87, periodReturn: -1.87, rising: 4, falling: 14, leaders: ["LG화학"] },
        { code: "321", name: "인터넷 서비스", stockCount: 7, changeRate: 0.64, periodReturn: 0.64, rising: 4, falling: 3, leaders: ["NAVER"] },
      ],
      pages: 1,
      complete: true,
      skipped: 0,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/investor-days", {
    body: { unit: "amount", symbol: "005930", from: "2026-08-11", to: "2026-11-09", coverage: { kind: "whole_range" }, days: [4, 3, 2, 0].map(investorDay), source: "kiwoom", skippedDays: [], undatedRows: [] },
  });
}

export async function chartReady(page: Page): Promise<void> {
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

export async function openTradingWorkspace(page: Page, scenario: Scenario, theme = "editorial-dark"): Promise<void> {
  await useLook(page, theme);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  addWindows(scenario, [{ id: "book", link: null, kind: "book" }, { id: "trades", link: null, kind: "trades" }]);
  await page.goto("/chart?symbol=005930");
  await chartReady(page);
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await expect(page.getByTestId("trades-window")).toContainText("10:00:59");
  await expect(page.locator("li[data-code='000660']").first()).toContainText("SK하이닉스");
}
