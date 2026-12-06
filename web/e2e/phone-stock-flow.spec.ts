import type { EtfStockHolders } from "../src/api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../src/api/generated/ForeignBrokerSeriesPage";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { ProgramSeriesPage } from "../src/api/generated/ProgramSeriesPage";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../src/api/generated/TickCvdPage";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const CODE = "005930";
const BASE_SEC = Date.parse("2026-11-09T10:00:00+09:00") / 1000;

function sampleBook(): OrderBook {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 + 100 * (i + 1), quantity: 100 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 120 + i * 10 })),
    totalAskQuantity: 1450,
    totalBidQuantity: 1650,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function sampleTickCvd(): TickCvdPage {
  return {
    symbol: CODE,
    period: "1m",
    state: "ready",
    points: Array.from({ length: 30 }, (_, i) => ({
      t: BASE_SEC + i * 60,
      whaleNetMillionWon: 120 + i * 5,
      largeNetMillionWon: 20,
      midNetMillionWon: 0,
      retailNetMillionWon: -40,
    })),
  };
}

function sampleProgram(): ProgramSeriesPage {
  return {
    symbol: CODE,
    period: "1m",
    state: "ready",
    points: Array.from({ length: 30 }, (_, i) => ({
      t: BASE_SEC + i * 60,
      netBuyAmountMillionWon: 60 + i * 2,
      netBuyQty: 800,
      buyAmountMillionWon: 120,
      sellAmountMillionWon: 60,
      programSharePct: 22.4,
    })),
  };
}

function sampleBrokers(): ForeignBrokerSeriesPage {
  return {
    symbol: CODE,
    period: "1m",
    state: "ready",
    points: Array.from({ length: 30 }, (_, i) => ({
      t: BASE_SEC + i * 60,
      foreignEstNetQty: 1500,
      top5ForeignNetQty: 1200,
    })),
  };
}

function sampleEtf(): EtfStockHolders {
  return {
    code: CODE,
    name: "삼성전자",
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
  };
}

function sampleVelocity(): TapeVelocityPage {
  return {
    symbol: CODE,
    period: "1m",
    state: "ready",
    points: Array.from({ length: 30 }, (_, i) => ({
      t: BASE_SEC + i * 60,
      tps: 10,
      turnoverMillionWon: 35,
      buyRatioPct: 38,
      strength: 92,
    })),
  };
}

function sampleInvestors(): InvestorDayHistory {
  return {
    symbol: CODE,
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
        closeWon: 71_400,
        changeRateBp: 142,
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
        closeWon: 70_400,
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
  };
}

function seedCommon(scenario: Scenario) {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: sampleBook() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: {
      symbol: CODE,
      marketCap: 426_000_000_000_000,
      listedShares: 5_969_782_550,
      per: 11.4,
      pbr: 1.32,
      roe: 9.8,
      eps: 6260,
      bps: 54090,
      foreignExhaustionRate: 53.4,
      creditRate: 0.42,
      high52w: 88_000,
      low52w: 56_000,
      upperLimit: 95_000,
      lowerLimit: 50_000,
    },
  });
}

test.use({ ...PHONE, clockStart: "20261109103000" });

test("수급 구획은 5주체 방향·속이기 비용·30분 띠를 그리고 누락 축을 빗금으로 접어 남은 주체 수를 보인다", async ({ page, scenario }) => {
  seedCommon(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/tick-cvd`, { body: sampleTickCvd() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-series`, { body: sampleProgram() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/foreign-broker-series`, {
    body: { symbol: CODE, period: "1m", state: "disabled", points: [] },
  });
  scenario.reply((url) => url.pathname === `/api/etf/stocks/${CODE}`, {
    body: { code: CODE, name: "삼성전자", ma: { ma20: "above", ma60: "above", ma120: "above" }, maAsOf: null, holders: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/tape-velocity`, { body: sampleVelocity() });

  await page.goto(`/?screen=stock&code=${CODE}&section=flow`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const flow = page.getByTestId("phone-stock-flow");
  await expect(flow).toBeVisible();
  await expect(flow.getByTestId("phone-stock-flow-summary")).toContainText("주체 5 중 3 확보");
  await expect(flow.getByTestId("phone-stock-flow-summary")).toContainText("매수 2 · 매도 1");

  await expect(flow.locator("[data-flow-axis='whale']")).toHaveAttribute("data-axis-state", "available");
  await expect(flow.locator("[data-flow-axis='whale']")).toContainText("속이기 비용 높음");
  await expect(flow.locator("[data-flow-axis='program']")).toHaveAttribute("data-axis-state", "available");
  await expect(flow.locator("[data-flow-axis='broker']")).toHaveAttribute("data-axis-state", "missing");
  await expect(flow.locator("[data-flow-axis='etf']")).toHaveAttribute("data-axis-state", "missing");
  await expect(flow.locator("[data-flow-axis='pressure']")).toHaveAttribute("data-axis-state", "available");
  await expect(flow.locator("[data-flow-axis='pressure']")).toContainText("속이기 비용 낮음");

  const strip = flow.getByTestId("phone-stock-flow-strip");
  await expect(strip).toBeVisible();
  await expect(strip).toHaveAttribute("data-available-axes", "3");

  const headerDots = page.getByTestId("phone-stock-header").locator(".phone-consensus-dot");
  await expect(headerDots).toHaveCount(5);
  await expect(headerDots.nth(0)).toHaveAttribute("data-direction", "up");
  await expect(headerDots.nth(1)).toHaveAttribute("data-direction", "up");
  await expect(headerDots.nth(2)).toHaveAttribute("data-direction", "flat");
  await expect(headerDots.nth(4)).toHaveAttribute("data-direction", "down");

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("수급 구획이 보이지 않으면 수급 API를 요청하지 않고, 떠나면 추가 갱신 요청이 멈춘다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  seedCommon(scenario);

  let flowRequestCount = 0;
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/tick-cvd`, () => {
    flowRequestCount += 1;
    return { body: sampleTickCvd() };
  });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/program-series`, () => ({ body: sampleProgram() }));
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/foreign-broker-series`, () => ({ body: sampleBrokers() }));
  scenario.on((url) => url.pathname === `/api/etf/stocks/${CODE}`, () => ({ body: sampleEtf() }));
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/tape-velocity`, () => ({ body: sampleVelocity() }));

  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  expect(flowRequestCount).toBe(0);

  const tabs = page.getByRole("tablist", { name: "종목 구획" });
  await tabs.getByRole("tab", { name: "수급", exact: true }).click();
  await expect(page.getByTestId("phone-stock-flow-summary")).toContainText("주체 5 중 5 확보");
  await pollSaved(() => flowRequestCount).toBeGreaterThanOrEqual(1);

  await tabs.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
  const countAfterLeave = flowRequestCount;

  await page.clock.fastForward(125_000);
  expect(flowRequestCount).toBe(countAfterLeave);
});

test("정보 구획은 핵심 재무 두 열 표와 첫 열 고정 가로 스크롤 일별 투자자 표를 그린다", async ({ page, scenario }) => {
  seedCommon(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, { body: sampleInvestors() });

  await page.goto(`/?screen=stock&code=${CODE}&section=info`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const info = page.getByTestId("phone-stock-info");
  await expect(info).toBeVisible();

  const funda = info.getByTestId("phone-stock-fundamentals");
  await expect(funda).toContainText("426.0조");
  await expect(funda).toContainText("11.40배");
  await expect(funda).toContainText("1.32배");
  await expect(funda).toContainText("53.40%");

  const table = info.getByRole("table", { name: "일별 투자자" });
  await expect(table).toBeVisible();
  await expect(table).toContainText("11/09");
  await expect(table).toContainText("추정");
  await expect(table).toContainText("71,400");

  const scrollMetrics = await info.locator(".phone-table-wrap").evaluate((wrap) => {
    const firstCell = wrap.querySelector("tbody th:first-child")!;
    const beforeLeft = firstCell.getBoundingClientRect().left;
    wrap.scrollLeft = 160;
    const afterLeft = firstCell.getBoundingClientRect().left;
    return {
      scrollable: wrap.scrollWidth > wrap.clientWidth,
      stickyDelta: Math.abs(afterLeft - beforeLeft),
      stickyWidth: Math.round(firstCell.getBoundingClientRect().width),
      rowHeight: Math.round(firstCell.getBoundingClientRect().height),
    };
  });

  expect(scrollMetrics.scrollable).toBe(true);
  expect(scrollMetrics.stickyDelta).toBeLessThanOrEqual(1);
  expect(scrollMetrics.stickyWidth).toBeLessThanOrEqual(150);
  expect(scrollMetrics.rowHeight).toBeGreaterThanOrEqual(44);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});
