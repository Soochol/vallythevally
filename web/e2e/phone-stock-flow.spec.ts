import type { EtfStockHolders } from "../src/api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../src/api/generated/ForeignBrokerSeriesPage";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { ProgramSeriesPage } from "../src/api/generated/ProgramSeriesPage";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../src/api/generated/TickCvdPage";
import { expect, pollSaved, type Scenario, test } from "./harness";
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
    points: Array.from({ length: 31 }, (_, i) => ({
      t: BASE_SEC + (i - 1) * 60,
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
    flow5dWon: null,
    holders: [
      {
        weightBps: 2450,
        fund: {
          code: "069500",
          name: "KODEX 200",
          issuer: "삼성",
          style: "passive",
          picksStocks: false,
          benchmark: "KOSPI 200",
          holdingsCount: 200,
          top5WeightBps: 4200,
          effectiveHoldings: 42,
          status: { source: "snapshot", holdingsAsOf: "2026-11-09", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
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
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, {
    body: {
      symbol: CODE,
      from: "2026-08-11",
      to: "2026-11-09",
      unit: "amount",
      coverage: { kind: "whole_range" },
      source: "kiwoom",
      skippedDays: [],
      undatedRows: [],
      estimatedDays: [],
      days: [],
    },
  });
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

test("수급 구획은 5주체의 최근 10분·30분 값과 일별 투자자를 표로 그리고 누락 축은 빈 칸으로 둔다", async ({ page, scenario }) => {
  seedCommon(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/tick-cvd`, { body: sampleTickCvd() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-series`, { body: sampleProgram() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/foreign-broker-series`, {
    body: { symbol: CODE, period: "1m", state: "disabled", points: [] },
  });
  scenario.reply((url) => url.pathname === `/api/etf/stocks/${CODE}`, {
    body: { code: CODE, name: "삼성전자", ma: { ma20: "above", ma60: "above", ma120: "above" }, maAsOf: null, flow5dWon: null, holders: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/tape-velocity`, { body: sampleVelocity() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, { body: sampleInvestors() });

  await page.goto(`/?screen=stock&code=${CODE}&section=flow`);

  const flow = page.getByTestId("phone-stock-flow");
  await expect(flow).toBeVisible();
  const axes = flow.getByRole("table", { name: "주체별 수급" });
  await expect(axes.locator("thead th")).toHaveText(["수급", "최근 10분", "최근 30분"]);
  await expect(axes.locator("[data-flow-axis='whale'] td")).toHaveText(["+0.5억", /^\+2\.[67]억$/]);
  await expect(axes.locator("[data-flow-axis='program'] td")).toHaveText(["+0.2억", "+0.6억"]);
  await expect(axes.locator("[data-flow-axis='pressure'] td")).toHaveText(["38%", "38%"]);
  await expect(axes.locator("tbody tr")).toHaveCount(4);
  await expect(flow.locator("dl[data-flow-axis='etf']")).toContainText("담은 ETF (5일)");

  await expect(flow.locator("[data-flow-axis='whale']")).toHaveAttribute("data-axis-state", "available");
  await expect(flow.locator("[data-flow-axis='program']")).toHaveAttribute("data-axis-state", "available");
  await expect(flow.locator("[data-flow-axis='broker']")).toHaveAttribute("data-axis-state", "missing");
  await expect(flow.locator("[data-flow-axis='etf']")).toHaveAttribute("data-axis-state", "missing");
  await expect(flow.locator("[data-flow-axis='pressure']")).toHaveAttribute("data-axis-state", "available");

  await expect(flow.locator("[data-axis-state='available']")).toHaveCount(3);

  const investorsTable = flow.getByTestId("phone-stock-flow-investors").getByRole("table", { name: "일별 투자자" });
  await expect(investorsTable).toBeVisible();
  await expect(investorsTable).toContainText("11/09");
  await expect(investorsTable).toContainText("추정");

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
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
  expect(flowRequestCount).toBe(0);

  const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
  await tabs.getByRole("tab", { name: "수급", exact: true }).click();
  await expect(page.locator("[data-flow-axis='etf'] dd")).toHaveText("1 / 1 유입");
  await pollSaved(() => flowRequestCount).toBeGreaterThanOrEqual(1);

  await tabs.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
  const countAfterLeave = flowRequestCount;

  await page.clock.fastForward(125_000);
  expect(flowRequestCount).toBe(countAfterLeave);
});

test("정보 구획은 52주 최고·최저 표·핵심 재무 두 열 표·뉴스 구획을 그린다", async ({ page, scenario }) => {
  seedCommon(scenario);

  await page.goto(`/?screen=stock&code=${CODE}&section=info`);

  const info = page.getByTestId("phone-stock-info");
  await expect(info).toBeVisible();
  const year = info.getByRole("table", { name: "52주 최고와 최저" });
  await expect(year.locator("thead th")).toHaveText(["52주", "가격", "날짜", "지금과 차이"]);
  await expect(year.locator("tbody tr").nth(0)).toContainText("88,000");
  await expect(year.locator("tbody tr").nth(1)).toContainText("56,000");

  const funda = info.getByTestId("phone-stock-fundamentals");
  await expect(funda).toContainText("426.0조");
  await expect(funda).toContainText("11.40배");
  await expect(funda).toContainText("1.32배");
  await expect(funda).toContainText("53.40%");

  await expect(info.getByTestId("phone-stock-news")).toBeVisible();

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});
