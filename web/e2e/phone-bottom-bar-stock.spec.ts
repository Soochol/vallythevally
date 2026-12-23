import type { Page } from "@playwright/test";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { EtfStockHolders } from "../src/api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../src/api/generated/ForeignBrokerSeriesPage";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { ProgramSeriesPage } from "../src/api/generated/ProgramSeriesPage";
import type { Quote } from "../src/api/generated/Quote";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../src/api/generated/TickCvdPage";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import {
  expectNoHorizontalScroll,
  expectTouchTargets,
  openPhoneMenuItem,
  openPhoneMoreItem,
  PHONE,
} from "./phone";

const CODE = "005930";
const ALT_CODE = "000660";
const BASE_SEC = Date.parse("2026-11-09T10:00:00+09:00") / 1000;

function sampleBook(code: string, base: number): OrderBook {
  return {
    symbol: code,
    asks: Array.from({ length: 10 }, (_, i) => ({
      price: base + 100 * (i + 1),
      quantity: 120 + i * 15,
    })),
    bids: Array.from({ length: 10 }, (_, i) => ({
      price: base - 100 * i,
      quantity: 150 + i * 15,
    })),
    totalAskQuantity: 1875,
    totalBidQuantity: 2175,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function sampleTrades(base: number): TradePrint[] {
  return [
    { time: "10:30:05", price: base + 100, quantity: 300, exchange: "krx" },
    { time: "10:30:02", price: base, quantity: -120, exchange: "krx" },
    { time: "10:29:58", price: base - 100, quantity: 50, exchange: "krx" },
  ];
}

function sampleQuote(symbol: string, price: number, changeRate: number): Quote {
  return {
    symbol,
    price,
    change: Math.round((price * changeRate) / 100),
    changeRate,
    volume: 1_200_000,
    tradedMillionWon: 85_000,
    t: BASE_SEC + 1800,
    source: "realtime",
    venue: "combined",
  };
}

function seedStockApi(scenario: Scenario, code = CODE, base = 70_000): void {
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, {
    body: sampleBook(code, base),
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/trades`, {
    body: { symbol: code, venue: "combined", trades: sampleTrades(base), skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
    body: { symbol: code, upperLimit: Math.round(base * 1.3), lowerLimit: Math.round(base * 0.7), ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/day-summary`, {
    body: {
      symbol: code,
      venue: "combined",
      price: base + 900,
      previousClose: base,
      open: base + 200,
      high: base + 1_400,
      low: base - 300,
      volume: 12_300_000,
      tradeValueWon: 865_000_000_000,
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/tick-cvd`, {
    body: {
      symbol: code,
      period: "1m",
      state: "ready",
      points: Array.from({ length: 30 }, (_, i) => ({
        t: BASE_SEC + i * 60,
        whaleNetMillionWon: 120 + i * 4,
        largeNetMillionWon: 25,
        midNetMillionWon: 0,
        retailNetMillionWon: -35,
      })),
    } satisfies TickCvdPage,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/program-series`, {
    body: {
      symbol: code,
      period: "1m",
      state: "ready",
      points: Array.from({ length: 30 }, (_, i) => ({
        t: BASE_SEC + i * 60,
        netBuyAmountMillionWon: 70 + i * 2,
        netBuyQty: 900,
        buyAmountMillionWon: 140,
        sellAmountMillionWon: 70,
        programSharePct: 21.5,
      })),
    } satisfies ProgramSeriesPage,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/foreign-broker-series`, {
    body: {
      symbol: code,
      period: "1m",
      state: "ready",
      points: Array.from({ length: 30 }, (_, i) => ({
        t: BASE_SEC + i * 60,
        foreignEstNetQty: 1400,
        top5ForeignNetQty: 1100,
      })),
    } satisfies ForeignBrokerSeriesPage,
  });
  scenario.reply((url) => url.pathname === `/api/etf/stocks/${code}`, {
    body: {
      code,
      name: code === ALT_CODE ? "SK하이닉스" : "삼성전자",
      ma: { ma20: "above", ma60: "above", ma120: "above" },
      maAsOf: "2026-11-09",
      holders: [
        {
          weightBps: 2450,
          fund: {
            code: "069500",
            name: "KODEX 200",
            issuer: "삼성",
            style: "passive",
            benchmark: "KOSPI 200",
            holdingsCount: 200,
            top5WeightBps: 4200,
            effectiveHoldings: 42,
            status: { source: "snapshot", holdingsAsOf: "2026-11-09", lastAttemptAt: null, refreshFailed: false },
            recentActivity: null,
            latestAumWon: 6_200_000_000_000,
            netFlow5dWon: 180_000_000_000,
          },
        },
      ],
    } satisfies EtfStockHolders,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/tape-velocity`, {
    body: {
      symbol: code,
      period: "1m",
      state: "ready",
      points: Array.from({ length: 30 }, (_, i) => ({
        t: BASE_SEC + i * 60,
        tps: 10,
        turnoverMillionWon: 35,
        buyRatioPct: 38,
        strength: 92,
      })),
    } satisfies TapeVelocityPage,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/brokers`, {
    body: {
      symbol: code,
      date: "20261109",
      source: "flow",
      snapshots: [
        {
          t: BASE_SEC + 1500,
          sells: [
            { code: "141", name: "삼성", qty: 600, qtyChange: 120 },
            { code: "142", name: "미래", qty: 320, qtyChange: 60 },
          ],
          buys: [
            { code: "033", name: "JP모간", qty: 750, qtyChange: 150 },
            { code: "151", name: "키움", qty: 410, qtyChange: 80 },
          ],
        },
      ],
      gaps: [],
      live: true,
      cursor: "c1",
      reset: true,
    } satisfies BrokerDay,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/investor-days`, {
    body: {
      symbol: code,
      from: "2026-08-11",
      to: "2026-11-09",
      unit: "amount",
      coverage: { kind: "whole_range" },
      source: "kiwoom",
      skippedDays: [],
      undatedRows: [],
      estimatedDays: ["2026-11-09"],
      days: [
        {
          day: "2026-11-09",
          closeWon: base + 900,
          changeRateBp: 128,
          volume: 14_200_000,
          turnoverMillionWon: 1_010_000,
          individual: -42_000,
          foreign: 31_000,
          institution: 11_000,
          financialInvestment: 6_500,
          insurance: 500,
          investmentTrust: 1_200,
          otherFinancial: 200,
          bank: 100,
          pensionFund: 2_500,
          privateFund: 0,
          government: 0,
          otherCorporation: 0,
          domesticForeign: 0,
        },
        {
          day: "2026-11-06",
          closeWon: base,
          changeRateBp: -56,
          volume: 11_100_000,
          turnoverMillionWon: 780_000,
          individual: 18_000,
          foreign: -12_000,
          institution: -6_000,
          financialInvestment: -3_000,
          insurance: -200,
          investmentTrust: -1_000,
          otherFinancial: 0,
          bank: 0,
          pensionFund: -1_800,
          privateFund: 0,
          government: 0,
          otherCorporation: 0,
          domesticForeign: 0,
        },
      ],
    } satisfies InvestorDayHistory,
  });
}

function seedWatchlist(scenario: Scenario, symbols: readonly string[]): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: [...symbols] } : list)),
  });
}

async function assertSingleRowHeaderNoDuplicateTitle(page: Page, expectedTitle: string | null): Promise<void> {
  const header = page.getByTestId("phone-site-header").first();
  await expect(header).toBeVisible();
  const metrics = await page.evaluate((title) => {
    const headerEl = document.querySelector<HTMLElement>("[data-testid='phone-site-header']");
    if (!headerEl) throw new Error("phone-site-header missing");
    const headerRect = headerEl.getBoundingClientRect();
    const menuBtn = headerEl.querySelector<HTMLElement>("[data-testid='phone-menu-button']")!;
    const searchBtn = headerEl.querySelector<HTMLElement>("button[aria-label='종목 검색']")!;
    const menuRect = menuBtn.getBoundingClientRect();
    const searchRect = searchBtn.getBoundingClientRect();
    let visibleMatchingHeadings = 0;
    if (title !== null) {
      for (const heading of document.querySelectorAll("h1, h2")) {
        if (heading.closest("[inert]") || heading.closest("[hidden]")) continue;
        const style = getComputedStyle(heading);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = heading.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) continue;
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
        if ((heading.textContent ?? "").trim() === title) {
          visibleMatchingHeadings += 1;
        }
      }
    }
    return {
      headerHeight: Math.round(headerRect.height),
      menuWidth: Math.round(menuRect.width),
      menuHeight: Math.round(menuRect.height),
      menuLeft: Math.round(menuRect.left),
      searchWidth: Math.round(searchRect.width),
      searchHeight: Math.round(searchRect.height),
      searchRight: Math.round(searchRect.right),
      sameRow: Math.abs(menuRect.top - searchRect.top) <= 4,
      visibleMatchingHeadings,
    };
  }, expectedTitle);
  expect(metrics.headerHeight).toBeLessThanOrEqual(56);
  expect(metrics.menuWidth).toBeGreaterThanOrEqual(44);
  expect(metrics.menuHeight).toBeGreaterThanOrEqual(44);
  expect(metrics.searchWidth).toBeGreaterThanOrEqual(44);
  expect(metrics.searchHeight).toBeGreaterThanOrEqual(44);
  expect(metrics.menuLeft).toBeLessThan(metrics.searchRight);
  expect(metrics.sameRow).toBe(true);
  if (expectedTitle !== null) {
    expect(metrics.visibleMatchingHeadings).toBe(1);
  }
}

type Ac1Screen = {
  readonly id: string;
  readonly open: (page: Page, scenario: Scenario) => Promise<void>;
  readonly expectedTitle: string | null;
};

const AC1_SCREENS: readonly Ac1Screen[] = [
  {
    id: "home",
    expectedTitle: null,
    open: async (page) => {
      await page.goto("/?screen=home");
      await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    },
  },
  {
    id: "watch",
    expectedTitle: null,
    open: async (page) => {
      await page.goto("/?screen=watch");
      await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
      await expect(page.locator("[data-phone-watch-list-picker]")).toBeVisible();
    },
  },
  {
    id: "rank",
    expectedTitle: "순위",
    open: async (page) => {
      await page.goto("/?screen=rank");
      await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();
    },
  },
  {
    id: "flow",
    expectedTitle: "시장 수급",
    open: async (page) => {
      await page.goto("/?screen=flow");
      await expect(page.locator("[data-phone-pane='flow']")).toBeVisible();
    },
  },
  {
    id: "me",
    expectedTitle: "계정 · 설정",
    open: async (page) => {
      await page.goto("/?screen=me");
      await expect(page.locator("[data-phone-pane='me']")).toBeVisible();
    },
  },
  {
    id: "stock",
    expectedTitle: null,
    open: async (page, scenario) => {
      seedStockApi(scenario, CODE, 70_000);
      await page.goto(`/?screen=stock&code=${CODE}`);
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      await expect(page.getByRole("button", { name: /뒤로/ })).toHaveCount(0);
    },
  },
  {
    id: "screener",
    expectedTitle: "스크리너",
    open: async (page) => {
      await page.goto("/?screen=home");
      await openPhoneMenuItem(page, "스크리너");
      await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
    },
  },
  {
    id: "market",
    expectedTitle: "시장 종합",
    open: async (page) => {
      await page.goto("/market");
      await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    },
  },
  {
    id: "heatmap",
    expectedTitle: "히트맵",
    open: async (page) => {
      await page.goto("/heatmap");
      await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
    },
  },
  {
    id: "etf",
    expectedTitle: "ETF",
    open: async (page) => {
      await page.goto("/etf");
      await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();
    },
  },
  {
    id: "board",
    expectedTitle: "커뮤니티",
    open: async (page) => {
      await page.goto("/board");
      await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
    },
  },
  {
    id: "journal",
    expectedTitle: null,
    open: async (page) => {
      await page.goto("/journal");
      await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
    },
  },
  {
    id: "backtest",
    expectedTitle: null,
    open: async (page, scenario) => {
      scenario.reply("/api/backtest/run", { body: { kind: "invalid", diagnostics: [] } });
      await page.goto("/backtest");
      await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
    },
  },
  {
    id: "ops",
    expectedTitle: "운영",
    open: async (page, scenario) => {
      setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
      await page.goto("/ops");
      await expect(page.getByRole("tablist", { name: "운영 탭" })).toBeVisible();
    },
  },
];

const AC1_GROUPS: readonly { readonly name: string; readonly ids: readonly string[] }[] = [
  { name: "home·watch·rank·flow", ids: ["home", "watch", "rank", "flow"] },
  { name: "me·stock·screener·market", ids: ["me", "stock", "screener", "market"] },
  { name: "heatmap·etf·board·journal", ids: ["heatmap", "etf", "board", "journal"] },
  { name: "backtest·ops", ids: ["backtest", "ops"] },
];

test.use({ ...PHONE, clockStart: "20261109103000" });

test("AC1 그룹 목록이 14개 화면을 빠짐없이 담고 그룹 크기가 4 이하다", () => {
  for (const group of AC1_GROUPS) {
    expect(group.ids.length).toBeLessThanOrEqual(4);
  }
  const flat = AC1_GROUPS.flatMap((group) => group.ids);
  expect(new Set(flat).size).toBe(flat.length);
  expect([...flat].sort()).toEqual(AC1_SCREENS.map((screen) => screen.id).sort());
});

for (const group of AC1_GROUPS) {
  test(`AC1 한 줄 머리·중복 제목 없음·종목 뒤로 버튼 없음 (${group.name})`, async ({ page, scenario }) => {
    for (const id of group.ids) {
      const target = AC1_SCREENS.find((screen) => screen.id === id)!;
      await target.open(page, scenario);
      await assertSingleRowHeaderNoDuplicateTitle(page, target.expectedTitle);
      await expectNoHorizontalScroll(page);
    }
  });
}

test("AC1 온보딩 마법사는 사이트 머리를 가리지 않고 정상 동작한다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = {
    ...CONNECTED_KIWOOM,
    keySource: "none",
    appKeyTail: null,
    state: "noKey",
    message: "키움 키가 없습니다",
    realtimeRegistered: null,
    symbolCount: null,
  };
  await page.goto("/?screen=home");
  await openPhoneMoreItem(page, "증권사 · 계좌");
  await page.getByTestId("kiwoom-wizard-callout").getByRole("button", { name: "키 등록 마법사 열기" }).click();
  await expect(page.getByRole("dialog", { name: "처음 설정", exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("AC2·AC3 하단 4탭 순서·행동 막대 제거·별표·복기·가격 알림선 양쪽 진입이 동작한다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["000660"]);
  seedStockApi(scenario, CODE, 70_000);
  scenario.reply("/api/book-replay/access", { body: { available: true } });

  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const bottomBar = page.getByTestId("phone-bottom-bar");
  await expect(bottomBar).toBeVisible();
  const labels = await bottomBar.getByRole("tab").evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? "").trim()),
  );
  expect(labels).toEqual(["차트", "호가", "수급", "정보"]);
  await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);

  const starBtn = page.getByTestId("phone-stock-star");
  await expect(starBtn).toHaveAttribute("aria-pressed", "false");
  await starBtn.click();
  await expect(starBtn).toHaveAttribute("aria-pressed", "true");
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols.includes(CODE)).toBe(true);
  await starBtn.click();
  await expect(starBtn).toHaveAttribute("aria-pressed", "false");
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols.includes(CODE)).toBe(false);

  const replayBtn = page.getByTestId("phone-replay-toggle");
  await expect(replayBtn).toBeEnabled();
  await replayBtn.click();
  await expect(page.getByRole("toolbar", { name: "호가 복기 툴바" })).toBeVisible();
  await replayBtn.click();
  await expect(page.getByRole("toolbar", { name: "호가 복기 툴바" })).toHaveCount(0);

  await page.getByTestId("phone-stock-alert-btn").click();
  const alertDialog = page.getByRole("dialog", { name: "가격 알림선" });
  await expect(alertDialog).toBeVisible();
  await alertDialog.getByRole("textbox").fill("74000");
  await alertDialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(alertDialog).toHaveCount(0);
  await expect(page.getByTestId("phone-stock-alert-btn")).toHaveAttribute("aria-label", "가격 알림선 (1)");

  await bottomBar.getByRole("tab", { name: "호가", exact: true }).click();
  const priceBtn = page.locator("button.phone-stock-book-price-btn[data-price='70200']");
  await expect(priceBtn).toBeVisible();
  await priceBtn.click();
  await expect(alertDialog).toBeVisible();
  await expect(alertDialog.getByRole("textbox")).toHaveValue("70200");
  await alertDialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(alertDialog).toHaveCount(0);

  await bottomBar.getByRole("tab", { name: "차트", exact: true }).click();
  await expect(page.getByTestId("phone-stock-alert-btn")).toHaveAttribute("aria-label", "가격 알림선 (2)");
});

test("AC4·AC5 탭 전환은 히스토리를 덮어써 뒤로 1번에 이전 화면으로 돌아오고 마지막 본 탭을 기억한다", async ({ page, scenario }) => {
  seedWatchlist(scenario, [CODE, ALT_CODE]);
  seedStockApi(scenario, CODE, 70_000);
  seedStockApi(scenario, ALT_CODE, 210_000);

  await page.goto("/?screen=watch");
  const watch = page.locator("[data-phone-pane='watch']");
  await expect(watch).toBeVisible();
  await watch.locator(`li[data-code="${CODE}"] [data-main]`).click();
  await expect(page).toHaveURL(/screen=stock&code=005930/);

  const bottomBar = page.getByTestId("phone-bottom-bar");
  await bottomBar.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(bottomBar.getByRole("tab", { name: "호가", exact: true })).toHaveAttribute("aria-selected", "true");
  await bottomBar.getByRole("tab", { name: "수급", exact: true }).click();
  await expect(bottomBar.getByRole("tab", { name: "수급", exact: true })).toHaveAttribute("aria-selected", "true");
  await bottomBar.getByRole("tab", { name: "정보", exact: true }).click();
  await expect(bottomBar.getByRole("tab", { name: "정보", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.goBack();
  await expect(page).toHaveURL(/screen=watch/);
  await expect(watch).toBeVisible();

  await openPhoneMenuItem(page, "시장 종합");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();

  await openPhoneMenuItem(page, "종목");
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page.getByTestId("phone-bottom-bar").getByRole("tab", { name: "정보", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.goto(`/?screen=stock&code=${ALT_CODE}`);
  await expect(page.getByTestId("phone-bottom-bar").getByRole("tab", { name: "정보", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("AC6 차트 높이 600px 이상·범례 비겹침·screen=chart 호환 경로를 지킨다", async ({ page, scenario }) => {
  seedStockApi(scenario, CODE, 70_000);

  await page.goto(`/?screen=chart&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const bottomBar = page.getByTestId("phone-bottom-bar");
  await expect(bottomBar.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");

  const metrics = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>("[data-testid='phone-stock-chart-stage']")!;
    const legendBar = document.querySelector<HTMLElement>("[data-testid='phone-chart-legend-bar']")!;
    const canvas = stage.querySelector<HTMLElement>(".phone-stock-chart-canvas")!;
    const innerLegend = stage.querySelector<HTMLElement>(".chart-legend");
    const stageRect = stage.getBoundingClientRect();
    const legendRect = legendBar.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    return {
      stageHeight: Math.round(stageRect.height),
      legendBottom: legendRect.bottom,
      canvasTop: canvasRect.top,
      innerLegendDisplay: innerLegend ? getComputedStyle(innerLegend).display : "none",
    };
  });

  expect(metrics.stageHeight).toBeGreaterThanOrEqual(600);
  expect(metrics.legendBottom).toBeLessThanOrEqual(metrics.canvasTop + 0.5);
  expect(metrics.innerLegendDisplay).toBe("none");
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 360, height: 640 },
] as const) {
  test(`${viewport.width}×${viewport.height} 호가 탭은 밀지 않아도 매도 10단·매수 10단이 하단 메뉴 위에 모두 보인다`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    seedStockApi(scenario, CODE, 70_000);

    await page.goto(`/?screen=stock&code=${CODE}&section=book`);
    const ladder = page.getByTestId("phone-book-ladder");
    await expect(ladder.locator("[data-book-row='ask']")).toHaveCount(10);
    await expect(ladder.locator("[data-book-row='bid']")).toHaveCount(10);

    const hidden = await page.evaluate(() => {
      const area = document.querySelector(".phone-stock-book-scroll")!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>("[data-book-row]")]
        .filter((row) => row.getBoundingClientRect().top < area.top - 0.5 || row.getBoundingClientRect().bottom > area.bottom + 0.5)
        .map((row) => row.dataset.price);
    });
    expect(hidden).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

test("호가 탭의 체결 칸을 누르면 네 열 체결 목록이 열린다", async ({ page, scenario }) => {
  seedStockApi(scenario, CODE, 70_000);
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await page.getByTestId("phone-book-all-trades").click();
  const tradesHead = page.locator(".phone-stock-trades-head");
  await expect(tradesHead).toContainText("시각");
  await expect(tradesHead).toContainText("체결가");
  await expect(tradesHead).toContainText("수량");
  await expect(tradesHead).toContainText("금액");

  const trades = page.getByTestId("phone-book-trades");
  await expect(trades.locator("[data-trade-row]")).toHaveCount(3);
  await expect(trades.locator("[data-trade-row]").first()).toContainText("만");
});

test("AC8 수급 탭은 5축 요약·거래원·일별 투자자를 한 화면에 그린다", async ({ page, scenario }) => {
  seedStockApi(scenario, CODE, 70_000);

  await page.goto(`/?screen=stock&code=${CODE}&section=flow`);
  const flow = page.getByTestId("phone-stock-flow");
  await expect(flow).toBeVisible();
  await expect(flow.getByTestId("phone-stock-flow-summary")).toContainText("다섯 가운데");
  await expect(flow.locator("[data-flow-axis]")).toHaveCount(5);

  const brokers = flow.getByTestId("phone-stock-flow-brokers");
  await expect(brokers).toBeVisible();
  await expect(brokers).toContainText("JP모간");
  await expect(brokers).toContainText("삼성");

  const investors = flow.getByTestId("phone-stock-flow-investors");
  await expect(investors).toBeVisible();
  await expect(investors.locator("tbody tr")).toHaveCount(2);
  await expect(investors).toContainText("11/09");
});

test("AC9 메뉴 시트의 종목 줄은 직전 본 종목명·등락률을 보이고 메뉴 이름과 화면 제목이 일치한다", async ({ page, scenario }) => {
  seedStockApi(scenario, ALT_CODE, 210_000);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({ body: [sampleQuote(ALT_CODE, 214_500, 2.14)] }),
  );

  await page.goto(`/?screen=stock&code=${ALT_CODE}`);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");

  await openPhoneMenuItem(page, "홈");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await page.getByTestId("phone-menu-button").click();
  const menuSheet = page.getByTestId("phone-menu-sheet");
  const lastStock = menuSheet.getByTestId("phone-menu-last-stock");
  await expect(lastStock).toContainText("SK하이닉스");
  await expect(lastStock).toContainText("%");
  await lastStock.click();
  await expect(page).toHaveURL(/screen=stock&code=000660/);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");

  for (const label of ["시장 수급", "커뮤니티", "계정 · 설정"] as const) {
    await openPhoneMenuItem(page, label);
    await expect(page.getByTestId("phone-header-title")).toHaveText(label);
  }
});

test("AC10 종목 바꾸기 시트는 최근 본 종목과 통합·KRX·NXT 전환을 제공하고 현재 탭을 유지한다", async ({ page, scenario }) => {
  seedStockApi(scenario, CODE, 70_000);
  seedStockApi(scenario, ALT_CODE, 210_000);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({
      body: [
        sampleQuote(CODE, 70_900, 1.29),
        sampleQuote(ALT_CODE, 214_500, 2.14),
      ],
    }),
  );

  await page.goto(`/?screen=stock&code=${ALT_CODE}`);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");

  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();

  await page.getByTestId("phone-stock-picker").click();
  const sheet = page.getByTestId("phone-symbol-switch-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(`[data-recent-symbol="${CODE}"]`)).toBeVisible();
  await expect(sheet.locator(`[data-recent-symbol="${ALT_CODE}"]`)).toBeVisible();
  for (const venue of ["통합", "KRX", "NXT"] as const) {
    await expect(sheet.getByRole("button", { name: venue, exact: true })).toBeVisible();
  }

  await sheet.getByRole("button", { name: "KRX", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "KRX", exact: true })).toHaveAttribute("aria-pressed", "true");

  await sheet.locator(`[data-recent-symbol="${ALT_CODE}"]`).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/screen=stock&code=000660/);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");
  await expect(page.getByTestId("phone-bottom-bar").getByRole("tab", { name: "호가", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
});

test("AC11 실시간 연결됨 상태에서 360px·390px 모두 등락률이 잘리지 않는다", async ({ page, scenario }) => {
  seedStockApi(scenario, CODE, 70_000);
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "connected", message: "실시간 연결됨" };
  scenario.live.status({ realtime: "live", since: Math.floor(scenario.now / 1000), backfilling: false });

  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/?screen=stock&code=${CODE}`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    const change = page.getByTestId("phone-stock-change");
    await expect(change).toBeVisible();
    await expect(change).toContainText("%");

    const box = await change.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        right: rect.right,
        viewportWidth: window.innerWidth,
        text: (el.textContent ?? "").trim(),
      };
    });
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
    expect(box.right).toBeLessThanOrEqual(box.viewportWidth);
    expect(box.text).toMatch(/%/);
  }
});

const AC13_MATRIX = [
  { width: 360, theme: "dark" },
  { width: 360, theme: "light" },
  { width: 390, theme: "dark" },
  { width: 390, theme: "light" },
] as const;

for (const { width, theme } of AC13_MATRIX) {
  test(`AC13 ${width}px ${theme} 테마에서 종목 4탭과 메뉴 시트가 가로 스크롤 0·터치 44px 이상을 지킨다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width, height: 844 });
    seedStockApi(scenario, CODE, 70_000);
    await page.goto(`/?screen=stock&code=${CODE}`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);

    const bottomBar = page.getByTestId("phone-bottom-bar");
    for (const tabLabel of ["차트", "호가", "수급", "정보"] as const) {
      await bottomBar.getByRole("tab", { name: tabLabel, exact: true }).click();
      await expect(bottomBar.getByRole("tab", { name: tabLabel, exact: true })).toHaveAttribute("aria-selected", "true");
      await expectNoHorizontalScroll(page);
      await expectTouchTargets(page, { allow: tabLabel === "호가" ? [".phone-stock-book-price-btn"] : [] });
    }

    await page.getByTestId("phone-menu-button").click();
    await expect(page.getByTestId("phone-menu-sheet")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });
}
