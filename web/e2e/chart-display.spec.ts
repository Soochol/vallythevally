import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chartDisplayBars, chartDisplayOptions, seedChartDisplay } from "./chart-display-fixture";
import type { Page } from "@playwright/test";
import { installAxisProbe } from "./axis-probe";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, expect, pollSaved } from "./harness";
import { financialTest as test } from "./financial-update-helpers";

const SCREENS = path.resolve(import.meta.dirname, "../../target/ux-screens");
const PHONE_STOCK_METRICS = ["owner_roe", "investing_cash_flow", "dps", "debt_ratio"] as const;

async function seedPhoneChartDisplay(page: Page, period: "Y" | "Q"): Promise<void> {
  await page.addInitScript(
    ({ p, metrics }) => {
      const state = {
        symbol: "000660",
        period: p,
        lastMinute: "5m",
        chartSettings: {
          v: 2,
          style: "candle",
          scale: "normal",
          visibleBars: null,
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
          compare: [],
          indicators: metrics.map((kind) => ({
            id: kind,
            spec: { kind },
            panel: kind,
            visible: true,
            style: { colors: ["ind-1"], width: 1 },
          })),
          panels: metrics.map((id) => ({ id, stretch: 0.3 })),
        },
        priceAlerts: [],
      };
      window.localStorage.setItem("vally.phone.stock", JSON.stringify(state));
    },
    { p: period, metrics: PHONE_STOCK_METRICS },
  );
}

test.use(chartDisplayOptions);

test("휴대폰 주기 칩은 늦은 글꼴·앞 칩·선택 칩·줄 크기 변경 뒤에도 완전히 보인다", async ({ page, scenario }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedChartDisplay(scenario, "Y");
  await seedPhoneChartDisplay(page, "Y");
  let releaseFonts!: () => void;
  const fonts = new Promise<void>((resolve) => { releaseFonts = resolve; });
  let fontRequests = 0;
  await page.route("**/*.woff2", async (route) => { fontRequests++; await fonts; await route.continue(); });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const nav = page.getByRole("navigation", { name: "봉 주기" });
  const selected = nav.getByRole("button", { name: "년", exact: true });
  const snapshots: object[] = [];
  const visible = async (phase: string) => {
    snapshots.push(await nav.evaluate((node, phase) => ({ phase, scrollLeft: node.scrollLeft, nav: node.getBoundingClientRect().toJSON(), chips: [...node.querySelectorAll("button")].map((button) => ({ text: button.textContent, selected: button.getAttribute("aria-pressed"), bounds: button.getBoundingClientRect().toJSON() })) }), phase));
    await expect(selected).toBeInViewport({ ratio: 1, timeout: 3000 });
    const bounds = await selected.boundingBox();
    const viewport = await nav.boundingBox();
    const indicatorBox = await page.getByRole("button", { name: "지표", exact: true }).boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(viewport!.x);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport!.x + viewport!.width);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(indicatorBox!.x);
  };
  try {
    await page.goto("/?screen=stock&code=000660", { waitUntil: "domcontentloaded" });
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await pollSaved(() => fontRequests).toBeGreaterThan(0);
    await visible("fallback font");
    releaseFonts();
    await page.evaluate(() => document.fonts.ready);
    await visible("loaded font");
    await nav.getByRole("button").first().evaluate((button) => { button.style.paddingInline = "32px"; });
    await visible("preceding chip widened");
    await selected.evaluate((button) => { button.style.paddingInline = "26px"; });
    await visible("selected chip widened");
    await page.getByRole("button", { name: "지표", exact: true }).evaluate((button) => { button.style.width = "68px"; });
    await visible("scroll viewport narrowed");
    await page.setViewportSize({ width: 360, height: 844 });
    await visible("phone narrowed");
    expect(errors).toEqual([]);
  } finally {
    releaseFonts();
    const evidence = testInfo.outputPath("period-chip-layouts.json");
    await writeFile(evidence, JSON.stringify(snapshots, null, 2));
    await testInfo.attach("period-chip-layouts", { path: evidence, contentType: "application/json" });
  }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
  test(`큰 재무 축·첫 시간 범위·주기 칩 ${viewport.width}×${viewport.height}`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    await seedChartDisplay(scenario, "Y");
    if (viewport.width < 768) await seedPhoneChartDisplay(page, "Y");
    await page.addInitScript(installChartProbe);
    await page.addInitScript(installAxisProbe);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(viewport.width < 768 ? "/?screen=stock&code=000660" : "/");
    if (viewport.width < 768) {
      await page.getByTestId("phone-stock-chart-handle").click();
      await page.getByTestId("phone-stock-chart-handle").click();
      await expect(page.getByTestId("phone-stock-chart-stage")).toHaveAttribute("data-chart-height", "expanded");
    }
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => page.evaluate(() => window.axisTexts().flatMap((axis) => axis.texts).map((label) => label.text))).toContain("−48.1조");
    for (const period of ["Y", "Q"] as const) {
      if (period === "Q") {
        const periods = viewport.width < 768 ? page.getByRole("navigation", { name: "봉 주기" }) : page.getByRole("group", { name: "봉 주기" });
        await periods.getByRole("button", { name: "분기", exact: true }).click();
        await expect(cell(page)).toHaveAttribute("aria-label", /분기$/);
        await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      }
      await expect.poll(() => page.evaluate(() => window.chartProbe.chart.timeScale().getVisibleRange()?.from)).toBe(Date.UTC(2014, 0, 1) / 1000);
      await expect.poll(() => page.evaluate(() => window.chartProbe.chart.timeScale().getVisibleLogicalRange()?.from)).toBeGreaterThanOrEqual(-1);
      const bounds = await page.evaluate(() => {
        const chart = window.chartProbe.chart;
        const bars = chart.timeScale();
        const last = window.chartProbe.main.dataByIndex(100000, -1);
        if (!last) throw new Error("마지막 봉 없음");
        const index = bars.timeToIndex(last.time, false);
        return { range: bars.getVisibleLogicalRange(), index };
      });
      expect(bounds.range!.to).toBeGreaterThanOrEqual(bounds.index! + 0.5);
      expect(bounds.range!.to).toBeLessThanOrEqual(bounds.index! + 0.5 + Math.min(2, Number(await chartOf(cell(page)).getAttribute("data-bar-count")) * 0.05) + 0.001);
      if (viewport.width < 768) {
        const nav = page.getByRole("navigation", { name: "봉 주기" });
        const selected = nav.locator('[aria-pressed="true"]');
        await expect(selected).toBeInViewport({ ratio: 1 });
        const bounds = await selected.boundingBox();
        const navBox = await nav.boundingBox();
        const indicatorBox = await page.getByRole("button", { name: "지표", exact: true }).boundingBox();
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(navBox!.x + navBox!.width);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(indicatorBox!.x);
      } else {
        await expect.poll(() => page.evaluate(() => {
          const widths = window.chartProbe.chart.panes().map((pane) => pane.priceScale("right").width());
          return widths.length === 5 && widths.every((width) => width === widths[0]) && [72, 80, 88].includes(widths[0]!);
        })).toBe(true);
      }
    }
    if (viewport.width < 768) {
      await expect.poll(() => page.evaluate(() => window.chartProbe.chart.priceScale("right").width())).toBeLessThanOrEqual(88);
      const nav = page.getByRole("navigation", { name: "봉 주기" });
      await nav.getByRole("button", { name: "년", exact: true }).click();
      await expect(nav.locator('[aria-pressed="true"]')).toBeInViewport({ ratio: 1 });
      for (const row of await page.locator("[data-indicator-row]").all()) {
        const box = await row.boundingBox();
        const right = await page.evaluate(() => window.chartProbe.chart.priceScale("right").width());
        const chartBox = await chartOf(cell(page)).boundingBox();
        expect(box!.x + box!.width).toBeLessThanOrEqual(chartBox!.x + chartBox!.width - right);
      }
    } else {
      await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "연", exact: true }).click();
    }
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    if (viewport.width < 768) await expect.poll(() => page.evaluate(() => window.chartProbe.chart.priceScale("right").width())).toBeLessThanOrEqual(88);
    await expect(async () => {
      const axes = await page.evaluate(() => window.axisTexts());
      expect(axes).toHaveLength(5);
      for (const axis of axes) {
        for (const label of axis.texts) expect(label.x + label.width).toBeLessThanOrEqual(axis.width);
        const sorted = axis.texts.toSorted((a, b) => a.y - b.y);
        for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.y - sorted[i - 1]!.y, JSON.stringify(axis)).toBeGreaterThanOrEqual((sorted[i]!.height + sorted[i - 1]!.height) / 2);
      }
    }).toPass({ timeout: 3000 });
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(SCREENS, { recursive: true }); await page.screenshot({ path: path.join(SCREENS, `chart-display-${viewport.width}x${viewport.height}.png`) }); }
    if (viewport.width === 1440) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/?screen=stock&code=000660");
      const nav = page.getByRole("navigation", { name: "봉 주기" });
      const selected = nav.getByRole("button", { name: "년", exact: true });
      await selected.click();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(selected).toBeInViewport({ ratio: 1 });
      await expect.poll(() => page.evaluate(() => window.chartProbe.chart.priceScale("right").width())).toBeLessThanOrEqual(88);
    }
    expect(errors).toEqual([]);
  });
}

test("가격보다 오래된 재무자료를 먼저 받아도 첫 가격 봉부터 마지막 봉의 여백까지 보인다", async ({ page, scenario }) => {
  await seedChartDisplay(scenario, "Y");
  scenario.reply(url => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "000660" && url.searchParams.get("period") === "Y", { body: chartDisplayBars("Y", 2) });
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installAxisProbe);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", "2");
  await expect.poll(() => page.evaluate(() => window.axisTexts().flatMap((axis) => axis.texts).map((label) => label.text))).toContain("−48.1조");
  await expect.poll(() => page.evaluate(() => {
    const scale = window.chartProbe.chart.timeScale();
    const first = window.chartProbe.main.dataByIndex(-100000, 1);
    const index = first && scale.timeToIndex(first.time, false);
    const range = scale.getVisibleLogicalRange();
    return index !== null && index !== undefined && range ? range.from - index : null;
  })).toBeCloseTo(-0.5, 3);
  const bounds = await page.evaluate(() => {
    const scale = window.chartProbe.chart.timeScale();
    const first = window.chartProbe.main.dataByIndex(-100000, 1);
    const last = window.chartProbe.main.dataByIndex(100000, -1);
    if (!first || !last) throw new Error("가격 봉 없음");
    return { range: scale.getVisibleLogicalRange(), first: scale.timeToIndex(first.time, false), last: scale.timeToIndex(last.time, false) };
  });
  expect(bounds.range!.from).toBeCloseTo(bounds.first! - 0.5, 3);
  expect(bounds.range!.to).toBeCloseTo(bounds.last! + 0.6, 3);
});

test("빠른 응답(<400ms) 동안에는 차트 로딩 판 자체가 보이지 않고 400ms 이후에 나타난다", async ({ page, scenario }) => {
  const held = scenario.hold((url) => url.pathname === "/api/bars");
  await page.goto("/");
  await held.received;

  const cover = cell(page).locator('[role="status"][aria-label="차트 불러오는 중"]');
  await expect(cover).toHaveCount(1);
  const stateAt = (milliseconds: number) =>
    cover.evaluate((node, time) => {
      const anim = node.getAnimations()[0]!;
      anim.pause();
      anim.currentTime = time;
      const style = getComputedStyle(node);
      return { visibility: style.visibility, opacity: style.opacity };
    }, milliseconds);

  expect(await stateAt(0)).toEqual({ visibility: "hidden", opacity: "0" });
  expect(await stateAt(399)).toEqual({ visibility: "hidden", opacity: "0" });
  expect(await stateAt(400)).toEqual({ visibility: "visible", opacity: "1" });

  held.reply({ body: scenario.market.page({ symbol: "005930" }) });
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cover).toHaveCount(0);
});
