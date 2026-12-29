import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, firstChart, withFirstChart, pollSaved } from "./harness";
import { closeAdd, closeGear, detailRegion, openSettingsFromLegend, switchOn } from "./indicator-ui";
import { PHONE } from "./phone";

const VOLUME = { id: "volume", spec: { kind: "volume", maPeriod: 20 }, panel: "p-volume", visible: true, style: { colors: ["ind-1"], width: 1 } };

const saved = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings);
const savedTraded = (scenario: Scenario) => saved(scenario).indicators.find((i) => i.spec.kind === "tradedValue");
const row = (page: Page, name: string) => cell(page).locator("[data-indicator-row]", { hasText: name });
const popover = (page: Page) => detailRegion(page, "거래대금 설정");
const paneCount = (page: Page) => page.evaluate(() => window.chartProbe.chart.panes().length);

function histograms(page: Page) {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { chart, main } = window.chartProbe;
    return chart.panes().flatMap((pane, index) => pane.getSeries().filter((series) => series.seriesType() === "Histogram").map((series) => {
      const data = series.data() as readonly { time: unknown; value?: number; color?: string }[];
      const at = data.length - 1;
      const candle = main.dataByIndex(at) as { high: number; low: number; close: number } | null;
      return {
        pane: index,
        count: data.length,
        last: data[at]?.value ?? null,
        lastAverage: candle ? (candle.high + candle.low + candle.close) / 3 : null,
        colors: data.map((d) => d.color?.replace(/,\s*[\d.]+\)$/, ")")),
        alphas: [...new Set(data.map((d) => Number(/,\s*([\d.]+)\)$/.exec(d.color ?? "")?.[1])))],
        lines: pane.getSeries().filter((other) => other.seriesType() === "Custom").map((other) => other.data().filter((d) => "value" in d).length).filter((count) => count > 0),
        scaleMargins: series.priceScale().options().scaleMargins,
      };
    }));
  });
}

const traded = async (page: Page) => (await histograms(page))[1] ?? null;
const tradedOnPrice = async (page: Page) => (await histograms(page)).find((bars) => bars.pane === 0) ?? null;

const SAMSUNG_DAY = { symbol: "005930", venue: "combined", period: "D" } as const;

async function open(page: Page, scenario: Scenario, indicators: object[], panels: object[], chart: { symbol: string; venue: "combined" | null; period: "D" | "1m" } = SAMSUNG_DAY) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = { v: 2, style: "candle", scale: "normal", compare: [], indicators, panels };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { ...chart, chartSettings }) });
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => histograms(page).then((shown) => Math.max(0, ...shown.map((bars) => bars.count)))).toBeGreaterThan(0);
}

async function openTradedPopover(page: Page) {
  await openSettingsFromLegend(page, row(page, "거래대금").getByRole("button", { name: /설정 열기/ }));
  await expect(popover(page)).toBeVisible();
}

test("지표 찾기에서 거래대금을 넣으면 거래량과 나란한 패널에 봉 색 막대와 20봉 평균을 그리고 저장한다", async ({ page, scenario }, testInfo) => {
  await open(page, scenario, [VOLUME], [{ id: "p-volume", stretch: 0.25 }]);
  expect(await paneCount(page)).toBe(2);

  await switchOn(page, "거래대금");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(3);
  await expect.poll(() => traded(page).then((bars) => bars?.lines.length)).toBe(1);

  const [volume, amount] = await histograms(page);
  expect([volume!.pane, amount!.pane]).toEqual([1, 2]);
  expect(amount!.count).toBe(volume!.count);
  expect(amount!.colors).toEqual(volume!.colors);
  expect(new Set(amount!.colors).size).toBe(2);
  expect(amount!.lines).toEqual([amount!.count - 19]);
  expect(amount!.last).toBeCloseTo(volume!.last! * volume!.lastAverage!, 0);
  await expect(row(page, "거래대금")).toContainText(/[억조]/);
  await expect(row(page, "거래량")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("volume-and-traded-value.png") });

  await page.keyboard.press("Control+s");
  await pollSaved(() => savedTraded(scenario)?.spec).toEqual({ kind: "tradedValue", maPeriod: 20 });
});

test("거래대금의 평균·기간·불투명도·겹치기·겹치기 높이는 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  const TRADED = { id: "traded", spec: { kind: "tradedValue", maPeriod: 20 }, panel: "p-traded", visible: true, style: { colors: ["ind-2"], width: 1 } };
  await open(page, scenario, [VOLUME, TRADED], [{ id: "p-volume", stretch: 0.25 }, { id: "p-traded", stretch: 0.25 }]);
  await expect.poll(() => traded(page).then((bars) => bars?.lines.length)).toBe(1);
  await openTradedPopover(page);

  const average = popover(page).getByRole("switch", { name: "이동평균 함께 그리기", exact: true });
  await average.click();
  await expect.poll(() => traded(page).then((bars) => bars?.lines)).toEqual([]);
  await average.click();
  await popover(page).getByRole("textbox", { name: /^이동평균/ }).fill("5");
  await expect.poll(() => traded(page).then((bars) => bars && bars.lines[0] === bars.count - 4)).toBe(true);

  await popover(page).getByRole("slider", { name: "막대 불투명도", exact: true }).fill("80");
  await expect.poll(() => traded(page).then((bars) => bars?.alphas)).toEqual([0.8]);

  await popover(page).getByRole("switch", { name: "가격 패널에 겹치기", exact: true }).click();
  await expect(popover(page).getByText("거래대금을 봉 아래쪽에 겹쳐 그립니다. 끄면 별도 패널", { exact: true })).toBeVisible();
  await expect.poll(() => paneCount(page)).toBe(2);
  await popover(page).getByRole("slider", { name: "겹치기 높이", exact: true }).fill("40");
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars?.scaleMargins)).toEqual({ top: 0.6, bottom: 0 });

  await popover(page).getByRole("slider", { name: "겹치기 높이", exact: true }).blur();
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedTraded(scenario)).toMatchObject({ spec: { kind: "tradedValue", maPeriod: 5 }, panel: "price", style: { barOpacity: 0.8, overlayHeight: 0.4 } });
  await closeGear(page);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars && { alphas: bars.alphas, scaleMargins: bars.scaleMargins })).toEqual({ alphas: [0.8], scaleMargins: { top: 0.6, bottom: 0 } });
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars && bars.lines[0] === bars.count - 4)).toBe(true);
  expect(await paneCount(page)).toBe(2);
  await expect(row(page, "거래대금")).toHaveCount(1);
});

const TRADED_BELOW = { id: "traded", spec: { kind: "tradedValue", maPeriod: 20 }, panel: "p-traded", visible: true, style: { colors: ["ind-2"], width: 1 } };
const BOTH_PANELS = [{ id: "p-volume", stretch: 0.25 }, { id: "p-traded", stretch: 0.25 }];
const INDEX = "IDX:001";
const INDEX_MINUTE = { symbol: INDEX, venue: null, period: "1m" } as const;
const NOTICE = "지수 분봉에는 거래대금이 없습니다";

test("지수 일봉은 거래대금 없는 체결이 와도 오늘 막대와 평균이 남고 거래량을 따라 늘어난다", async ({ page, scenario }) => {
  const traded9 = (bar: Bar): Bar => ({ ...bar, a: 9_000_000_000_000 });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === INDEX, () => {
    const latest = scenario.market.page({ symbol: INDEX, period: "D" });
    return { body: { ...latest, bars: latest.bars.map(traded9), current: latest.current && traded9(latest.current) } };
  });
  await open(page, scenario, [VOLUME, TRADED_BELOW], BOTH_PANELS, { symbol: INDEX, venue: null, period: "D" });
  await expect(row(page, "거래대금")).toContainText("9.0조");
  const before = (await traded(page))!;
  const today = scenario.market.page({ symbol: INDEX, period: "D" }).current!;
  const grown = Math.round(today.v * 1.5);

  await expect.poll(() => scenario.live.bar(INDEX, { ...today, v: grown, a: undefined })).toBeGreaterThan(0);

  await expect.poll(() => traded(page).then((bars) => bars?.last)).toBe(Math.round((9_000_000_000_000 / today.v) * grown));
  const after = (await traded(page))!;
  expect([after.count, after.lines]).toEqual([before.count, before.lines]);
  await expect(row(page, "거래대금")).toContainText("13.5조");
});

for (const [place, panel, panels] of [["별도 패널", "p-traded", BOTH_PANELS], ["가격 위", "price", BOTH_PANELS.slice(0, 1)]] as const) {
  test(`지수 분봉 안내는 포인터가 차트 밖이어도, 범례 줄에 올려도 보인다 (${place})`, async ({ page, scenario }, testInfo) => {
    await open(page, scenario, [VOLUME, { ...TRADED_BELOW, panel }], [...panels], INDEX_MINUTE);
    const notice = row(page, "거래대금").getByText(NOTICE, { exact: true });

    await page.mouse.move(1, 1);
    await expect(notice).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("index-minute-pointer-away.png") });

    await row(page, "거래대금").hover();
    await expect(row(page, "거래대금").getByRole("button", { name: /지우기|패널 닫기/ })).toBeVisible();
    await expect(notice).toBeVisible();

    await page.setViewportSize({ width: 800, height: 700 });
    await page.mouse.move(1, 1);
    await expect(notice).toBeVisible();
    const [noticeBox, cellBox] = [(await notice.boundingBox())!, (await cell(page).boundingBox())!];
    expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(cellBox.x + cellBox.width);
    expect(noticeBox.height).toBeLessThanOrEqual(20);
  });
}

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("지수 분봉 차트의 거래대금 패널에도 안내가 보인다", async ({ page }) => {
    await page.addInitScript(
      (state) => localStorage.setItem("vally.phone.state", JSON.stringify(state)),
      { symbol: INDEX, period: "1m", lastMinute: "1m", priceAlerts: [], chartSettings: { v: 2, style: "candle", scale: "normal", compare: [], indicators: [TRADED_BELOW], panels: BOTH_PANELS.slice(1) } },
    );
    await page.goto(`/?screen=stock&code=${INDEX}`);

    await expect(row(page, "거래대금").getByText(NOTICE, { exact: true })).toBeVisible();
  });
});
