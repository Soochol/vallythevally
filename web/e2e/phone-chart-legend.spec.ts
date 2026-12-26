import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";
import { PHONE } from "./phone";
import { CODE, moveOntoBar, openPhoneStockChart, pressChart, sevenDigitBars } from "./phone-chart-touch";

test.use({ ...PHONE, clockStart: "20261109103000" });

const WIDTHS = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
] as const;

const legendOf = (page: Page) => page.getByTestId("phone-chart-legend-bar");

function clippedTexts(items: Locator): Promise<string[]> {
  return items.evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const box = node.getBoundingClientRect();
      let left = 0;
      let right = window.innerWidth;
      for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) {
        if (getComputedStyle(up).overflowX === "visible") continue;
        const clip = up.getBoundingClientRect();
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      const inside = box.width > 0 && box.left >= left - 0.5 && box.right <= right + 0.5;
      return inside ? [] : [`${node.textContent} ${Math.round(box.left)}..${Math.round(box.right)} / ${Math.round(left)}..${Math.round(right)}`];
    }),
  );
}

for (const viewport of WIDTHS) {
  test(`${viewport.width}×${viewport.height} 범례는 이동평균 5·20·60·120을 모두 잘리지 않게 보인다`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    await openPhoneStockChart(page, scenario, sevenDigitBars());
    const items = legendOf(page).locator(".phone-chart-legend-ma-item");
    await expect(items).toHaveText(["5", "20", "60", "120"]);
    await expect.poll(() => clippedTexts(items)).toEqual([]);
  });

  test(`${viewport.width}×${viewport.height} 길게 누르는 동안에만 일곱 자리 시고저종이 같은 자리에 잘리지 않고 보인다`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    await openPhoneStockChart(page, scenario, sevenDigitBars());
    const legend = legendOf(page);
    const values = legend.locator(".phone-chart-legend-ohlc > span");
    const averages = legend.locator(".phone-chart-legend-ma-item");
    await expect(averages).toHaveCount(4);
    await expect(values).toHaveCount(0);
    const resting = (await legend.boundingBox())!;

    const finger = await pressChart(page);
    await expect(values).toHaveText([/^시 1,23\d,\d{3}$/, /^고 1,23\d,\d{3}$/, /^저 1,23\d,\d{3}$/, /^종 1,23\d,\d{3}$/]);
    await expect(averages).toHaveCount(0);
    expect(await clippedTexts(values)).toEqual([]);
    expect(await legend.boundingBox()).toEqual(resting);

    await finger.lift();
    await expect(averages).toHaveCount(4);
    await expect(values).toHaveCount(0);
    expect(await legend.boundingBox()).toEqual(resting);
  });
}

test("십자선이 나온 채로 그 봉이 실시간으로 바뀌면 범례 값도 따라 바뀐다", async ({ page, scenario }) => {
  const bars = sevenDigitBars();
  const last = { ...bars.at(-1)!, h: 1_300_000 };
  await openPhoneStockChart(page, scenario, [...bars.slice(0, -1), last]);
  const legend = legendOf(page);

  const finger = await pressChart(page);
  await expect(legend.locator(".phone-chart-legend-ohlc")).toBeVisible();
  await moveOntoBar(page, finger, async () => (await legend.textContent())!.includes("1,300,000"));
  await expect.poll(() => scenario.live.bar(CODE, { ...last, h: 1_350_000 })).toBeGreaterThan(0);
  await expect(legend).toContainText("고 1,350,000");
  await finger.lift();
  await expect(legend.locator(".phone-chart-legend-ma-item")).toHaveCount(4);
});

test("짧게 두드리면 십자선이 남지 않고 범례는 이동평균 그대로다", async ({ page, scenario }) => {
  await openPhoneStockChart(page, scenario, sevenDigitBars());
  const box = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(legendOf(page).locator(".phone-chart-legend-ma-item")).toHaveCount(4);
  await expect(legendOf(page).locator(".phone-chart-legend-ohlc")).toHaveCount(0);
});
