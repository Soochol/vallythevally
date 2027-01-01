import type { Page } from "@playwright/test";
import type { DayHistory } from "../src/api/generated/DayHistory";
import type { InvestorNetSharesDay } from "../src/api/generated/InvestorNetSharesDay";
import type { KstDate } from "../src/api/generated/KstDate";
import type { Layout } from "../src/api/generated/Layout";
import { kstDateOf } from "../src/chart/barJump";
import { DEFAULT_DAY_LEVELS } from "../src/chart/dayLevels";
import { DEFAULT_AVERAGE_LINE, DEFAULT_PRICE_LINE } from "../src/chart/priceLine";
import type { ChartSettings } from "../src/chart/settings";
import { installAxisProbe } from "./axis-probe";
import { installChartProbe } from "./chart-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, test, withFirstChart } from "./harness";

const LAST_DAY = Date.parse("2026-11-06T00:00:00+09:00") / 1000;

async function sampleAxisFrames(page: Page, frames: number) {
  return page.evaluate(async (count) => {
    const out: { rightWidth: number; paneWidth: number; labels: string[][] }[] = [];
    for (let i = 0; i < count; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const chart = window.chartProbe.chart;
      out.push({
        rightWidth: chart.priceScale("right").width(),
        paneWidth: chart.timeScale().width(),
        labels: window.axisTexts().map((axis) => axis.texts.map((t) => t.text)),
      });
    }
    return out;
  }, frames);
}

function makeBoundaryBars(count: number, highCount: number, highPrice: number, normalPrice: number, highVol = 1_000_000, normalVol = 1_000_000) {
  return Array.from({ length: count }, (_, i) => {
    const high = i < highCount ? highPrice : normalPrice;
    const low = high - 20_000;
    return {
      t: LAST_DAY - (count - 1 - i) * 86400,
      o: low + 5_000,
      h: high,
      l: low,
      c: high - 5_000,
      v: i < highCount ? highVol : normalVol,
    };
  });
}

test("7자리 경계 봉에서도 108만 축약이나 우측 Y축 폭 진동이 발생하지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installAxisProbe);
  const bars = makeBoundaryBars(130, 15, 1_080_000, 950_000);
  scenario.reply("/api/bars", {
    body: { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null },
  });

  await page.goto("/chart?symbol=005930&period=D");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => document.fonts.ready);

  for (const from of [14.0, 14.5, 15.0, 15.5, 16.0]) {
    await page.evaluate((f) => {
      window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: f, to: 129.5 });
    }, from);
    const frames = await sampleAxisFrames(page, 20);
    const settled = frames.slice(4);
    expect(new Set(settled.map((f) => f.rightWidth)).size).toBe(1);
    expect(new Set(settled.map((f) => f.paneWidth)).size).toBe(1);
    const priceLabels = settled.flatMap((f) => f.labels[0] ?? []);
    expect(priceLabels.length).toBeGreaterThan(0);
    for (const label of priceLabels) {
      expect(label).not.toContain("만");
      expect(label).toMatch(/^[\d,]+$/);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=005930&period=D");
  const mobileMain = page.getByRole("main", { name: "칸", exact: true });
  await expect(mobileMain).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => mobileMain.evaluate((el) => el.contains(window.chartProbe.chart.chartElement()))).toBe(true);
  await page.evaluate(() => {
    window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 129.5 });
  });
  const narrowFrames = await sampleAxisFrames(page, 16);
  const narrowSettled = narrowFrames.slice(4);
  expect(new Set(narrowSettled.map((f) => f.rightWidth)).size).toBe(1);
  const narrowPriceLabels = narrowSettled.flatMap((f) => f.labels[0] ?? []);
  expect(narrowPriceLabels.some((label) => label.length >= 9)).toBe(true);
  for (const label of narrowPriceLabels) {
    expect(label).not.toContain("만");
    expect(label).toMatch(/^[\d,]+$/);
  }
});

test("보조패널(억·주)과 좌측 Y축에서도 경계 봉 스크롤 시 표기 전환이나 축 폭 진동이 없다", async ({ page, scenario }) => {
  const bars = makeBoundaryBars(130, 15, 195_000, 190_000, 120_000_000, 1_000_000);
  scenario.reply("/api/bars", {
    body: { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null },
  });

  const investorDays: InvestorNetSharesDay[] = bars.map((b, i) => {
    const day: KstDate = kstDateOf(b.t);
    const foreign = i < 15 ? -5_000_000 : 100_000;
    const institution = i < 15 ? -12_345_678 : 50_000;
    return {
      day,
      individual: -(foreign + institution),
      foreign,
      institution,
      financialInvestment: 0,
      insurance: 0,
      investmentTrust: 0,
      otherFinancial: 0,
      bank: 0,
      pensionFund: 0,
      privateFund: 0,
      government: 0,
      otherCorporation: 0,
    };
  });

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/investor-net-shares$/.test(url.pathname),
    (request) => {
      const u = new URL(request.url());
      const body: DayHistory<InvestorNetSharesDay> = {
        symbol: "005930",
        from: u.searchParams.get("from") ?? "",
        to: u.searchParams.get("to") ?? "",
        coverage: { kind: "whole_range" },
        days: investorDays,
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );

  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings: ChartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    visibleBars: null,
    rightOffset: 6,
    showExtremes: false,
    showLegend: true,
    showOhlcChange: false,
    extremeBasis: "last",
    showDaySeparators: false,
    showHorzGrid: true,
    showVertGrid: true,
    regularHoursOnly: false,
    candlesOnTop: false,
    scalePriceOnly: false,
    dayLevels: DEFAULT_DAY_LEVELS, priceLine: DEFAULT_PRICE_LINE, averageLine: DEFAULT_AVERAGE_LINE, showOwnTrades: false, showBarCountdown: false,
    compare: [],
    indicators: [
      { id: "foreign-1", spec: { kind: "foreignFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" }, panel: "p-flow", visible: true, axis: "right", style: { colors: ["ind-1"], width: 1 } },
      { id: "inst-1", spec: { kind: "institutionFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "shares" }, panel: "p-flow", visible: true, axis: "left", style: { colors: ["ind-2"], width: 1 } },
    ],
    panels: [{ id: "p-flow", stretch: 0.35 }],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings }),
  });

  await page.addInitScript(installChartProbe);
  await page.addInitScript(installAxisProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => window.chartProbe.chart.panes()[1]?.getSeries().every((s) => s.data().length > 0))).toBe(true);

  for (const from of [14.0, 14.5, 15.0, 15.5, 16.0]) {
    await page.evaluate((f) => {
      window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: f, to: 129.5 });
    }, from);
    const frames = await sampleAxisFrames(page, 20);
    const settled = frames.slice(4);
    expect(new Set(settled.map((f) => f.rightWidth)).size).toBe(1);
    expect(new Set(settled.map((f) => f.paneWidth)).size).toBe(1);
    const allLabels = settled.flatMap((f) => f.labels.flat());
    for (const label of allLabels) {
      expect(label).not.toMatch(/e\d/i);
    }
  }
});
