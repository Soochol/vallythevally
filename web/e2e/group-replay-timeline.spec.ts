import { expect } from "./harness";
import { test } from "./order-window";
import {
  barOf, chartRegion, chartWindow, clickTimelineAtSecond, clockOf, CLOCK_START, DEFAULT_SHAPE, FIRST_MINUTE, generateDay, GROUP_A, openExplore, openPlan, playOf, saveShot, scrubberOf, secOfDay, secondOf,
} from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const TARGET_CHART_WIDTH_PX = 730;
const MIN_TIMELINE_WIDTH_PX = 400;
const LONG_SHAPE = { ...DEFAULT_SHAPE, covered: [[FIRST_MINUTE, FIRST_MINUTE + 29]] satisfies [number, number][] };

test("시간 막대는 탐색 중에도 눌러 시각을 옮기고 730px 차트에서 400px 이상이며 클릭 뒤 Space·화살표가 키보드 호스트로 가고 틱 재생은 지금 분 뒤 거래량을 그리지 않는다", async ({ page, scenario }) => {
  await openPlan(page, scenario, {
    windows: [chartWindow("cell-0", GROUP_A)],
    rows: [["cell-0"]],
    rects: { "cell-0": { x: 0, y: 0, w: 1, h: 1 } },
    days: [generateDay(GROUP_A, LONG_SHAPE)],
    viewport: { width: 1000, height: 700 },
  });
  const width = async () => (await chartRegion(page, "cell-0").boundingBox())!.width;
  const first = await width();
  await page.setViewportSize({ width: Math.round(1000 + TARGET_CHART_WIDTH_PX - first), height: 700 });
  await expect.poll(async () => Math.round(await width())).toBe(TARGET_CHART_WIDTH_PX);

  await openExplore(page, "cell-0");
  const timelineWidth = (await scrubberOf(page, "cell-0").boundingBox())!.width;
  console.log(`차트 폭 ${await width()}px, 시간 막대 폭 ${timelineWidth}px`);
  expect(timelineWidth).toBeGreaterThanOrEqual(MIN_TIMELINE_WIDTH_PX);
  await saveShot(page, "group-replay-9-730px");

  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 20, 30));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 20, 59)));
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 2, 30));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 2, 59)));
  await expect(barOf(page, "cell-0")).toHaveAttribute("data-mode", "explore");
  const exploreRects = await scrubberOf(page, "cell-0").locator("rect").count();
  expect(exploreRects).toBeGreaterThanOrEqual(30);

  const active = await page.evaluate(() => ({ tag: document.activeElement?.tagName, testId: document.activeElement?.getAttribute("data-testid") ?? null, role: document.activeElement?.getAttribute("role") ?? null }));
  expect(active.tag).toBe("BODY");
  expect(active.testId).not.toBe("tick-replay-play");
  expect(active.role).not.toBe("slider");

  await page.keyboard.press("Space");
  await expect(barOf(page, "cell-0")).toHaveAttribute("data-mode", "tick");
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "true");
  await expect.poll(() => secondOf(clockOf(page, "cell-0"))).toBeGreaterThan(secOfDay(9, 2, 59));
  await page.keyboard.press("Space");
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "false");
  const paused = await secondOf(clockOf(page, "cell-0"));
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await secondOf(clockOf(page, "cell-0"))) - paused).toBeGreaterThanOrEqual(1);
  const stepped = await secondOf(clockOf(page, "cell-0"));
  expect(stepped - paused).toBeLessThanOrEqual(2);
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "false");

  const currentMinute = Math.floor(stepped / 60);
  const tickMinutes = await scrubberOf(page, "cell-0").locator("rect").evaluateAll((rects) => rects.map((rect) => Number(rect.getAttribute("data-minute"))));
  expect(tickMinutes.length).toBeGreaterThan(0);
  expect(tickMinutes.length).toBeLessThan(exploreRects);
  expect(Math.max(...tickMinutes)).toBeLessThanOrEqual(currentMinute);
});
