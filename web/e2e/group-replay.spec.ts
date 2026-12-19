import { expect } from "./harness";
import { test } from "./order-window";
import type { Page } from "@playwright/test";
import { barOf, chartWindow, clockOf, frame, GROUP_A, groupWindows, openPlan, playOf, type Plan, saveShot, secOfDay, secondOf, setSpeed, startTick, toggleOf, CLOCK_START, clickTimelineAtSecond, openExplore, releaseFocus, touchChart } from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const BAR_HEIGHT_PX = 36;
const INDEX_SYMBOL = { ...GROUP_A, code: "IDX:KOSPI", name: "코스피" };

const headerPlan: Plan = {
  windows: [chartWindow("cell-0", GROUP_A), chartWindow("cell-3", GROUP_A, "D", null), chartWindow("cell-4", INDEX_SYMBOL, "1m", null), ...groupWindows(GROUP_A, "a").slice(0, 1)],
  rows: [["cell-0", "cell-3"], ["cell-4", "book-a"]],
  viewport: { width: 1600, height: 1000 },
};

test("호가 복기 버튼은 종목 분봉에서만 활성이고 일봉·지수는 비활성으로 자리를 지키며 상단 바에는 없다", async ({ page, scenario }) => {
  await openPlan(page, scenario, headerPlan);
  await expect(toggleOf(page, "cell-0")).toBeVisible();
  await expect(toggleOf(page, "cell-0")).not.toHaveAttribute("aria-disabled", "true");
  await expect(toggleOf(page, "cell-3")).toBeVisible();
  await expect(toggleOf(page, "cell-3")).toHaveAttribute("aria-disabled", "true");
  await expect(toggleOf(page, "cell-3")).toHaveAttribute("title", "분봉에서 쓸 수 있습니다");
  await expect(toggleOf(page, "cell-4")).toBeVisible();
  await expect(toggleOf(page, "cell-4")).toHaveAttribute("aria-disabled", "true");
  await expect(toggleOf(page, "cell-4")).toHaveAttribute("title", "종목 분봉에서 쓸 수 있습니다");
  await expect(page.getByTestId("chart-replay-toggle")).toHaveCount(3);
  await toggleOf(page, "cell-3").click({ force: true });
  await toggleOf(page, "cell-4").click({ force: true });
  await expect(barOf(page, "cell-3")).toHaveCount(0);
  await expect(barOf(page, "cell-4")).toHaveCount(0);
  const topbar = page.locator("header[role='toolbar']");
  await expect(topbar.getByRole("button", { name: "호가 복기" })).toHaveCount(0);
  await expect(topbar.getByTestId("tick-replay-play")).toHaveCount(0);
  await expect(barOf(page, "cell-0")).toHaveCount(0);
  const before = await saveShot(page, "group-replay-1-before");

  await toggleOf(page, "cell-0").click();
  const bar = barOf(page, "cell-0");
  await expect(bar).toBeVisible();
  await expect(toggleOf(page, "cell-0")).toHaveAttribute("aria-pressed", "true");
  const barBox = (await bar.boundingBox())!;
  const hostBox = (await frame(page, "cell-0").locator("[data-chart-overlay-host]").boundingBox())!;
  expect(barBox.height).toBeCloseTo(BAR_HEIGHT_PX, 0);
  expect(Math.abs(barBox.y - (hostBox.y + hostBox.height))).toBeLessThanOrEqual(1);
  const after = await saveShot(page, "group-replay-1-after");
  test.info().annotations.push({ type: "screenshots", description: `${before} -> ${after}` });

  await toggleOf(page, "cell-0").click();
  await expect(bar).toHaveCount(0);
  await expect(toggleOf(page, "cell-0")).toHaveAttribute("aria-pressed", "false");
});


const speedOf = (page: Page, id: string) => barOf(page, id).getByTestId("tick-replay-speed-value");

test("서로 다른 그룹의 틱 재생은 시각과 배속이 따로 흐르고 한 그룹을 꺼도 다른 그룹은 이어진다", async ({ page, scenario }) => {
  await openPlan(page, scenario);
  await startTick(page, "cell-0", secOfDay(9, 0, 30));
  await startTick(page, "cell-1", secOfDay(9, 3, 30));
  await setSpeed(page, "cell-1", "10x");
  await expect(speedOf(page, "cell-0")).toHaveText("1x");
  await expect(speedOf(page, "cell-1")).toHaveText("10x");

  const a0 = await secondOf(clockOf(page, "cell-0"));
  const b0 = await secondOf(clockOf(page, "cell-1"));
  expect(b0).toBeGreaterThan(a0 + 60);
  await expect.poll(async () => (await secondOf(clockOf(page, "cell-1"))) - b0, { message: "B 그룹이 10배속으로 흐른다" }).toBeGreaterThanOrEqual(20);
  const a1 = await secondOf(clockOf(page, "cell-0"));
  const b1 = await secondOf(clockOf(page, "cell-1"));
  test.info().annotations.push({ type: "clocks", description: `A ${a0}->${a1} (1x), B ${b0}->${b1} (10x)` });
  console.log(`group clocks A ${a0}->${a1} B ${b0}->${b1}`);
  expect(a1 - a0).toBeLessThanOrEqual(8);
  expect(b1 - b0).toBeGreaterThanOrEqual(4 * Math.max(1, a1 - a0));

  await barOf(page, "cell-0").getByTestId("tick-replay-exit").click();
  await expect(barOf(page, "cell-0")).toHaveCount(0);
  await expect(barOf(page, "cell-1")).toHaveAttribute("data-mode", "tick");
  const b2 = await secondOf(clockOf(page, "cell-1"));
  await expect.poll(async () => (await secondOf(clockOf(page, "cell-1"))) - b2).toBeGreaterThanOrEqual(10);
  await expect(playOf(page, "cell-1")).toHaveAttribute("data-playing", "true");
});

test("같은 그룹의 두 번째 분봉 차트에서 복기 버튼을 누르면 막대가 그 차트로 옮겨 가고 복기 시각과 재생이 이어진다", async ({ page, scenario }) => {
  await openPlan(page, scenario);
  await openExplore(page, "cell-0");
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 2, 30));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 2, 59)));
  await expect(toggleOf(page, "cell-2")).toHaveAttribute("aria-pressed", "false");

  await toggleOf(page, "cell-2").click();
  await expect(barOf(page, "cell-0")).toHaveCount(0);
  await expect(barOf(page, "cell-2")).toHaveAttribute("data-mode", "explore");
  await expect(clockOf(page, "cell-2")).toHaveAttribute("data-second", String(secOfDay(9, 2, 59)));
  await expect(toggleOf(page, "cell-2")).toHaveAttribute("aria-pressed", "true");
  await expect(toggleOf(page, "cell-0")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("chart-replay-bar")).toHaveCount(1);

  await playOf(page, "cell-2").click();
  await expect(barOf(page, "cell-2")).toHaveAttribute("data-mode", "tick");
  await expect(playOf(page, "cell-2")).toHaveAttribute("data-playing", "true");
  const beforeMove = await secondOf(clockOf(page, "cell-2"));
  expect(beforeMove).toBeGreaterThanOrEqual(secOfDay(9, 2, 59));

  await toggleOf(page, "cell-0").click();
  await expect(barOf(page, "cell-2")).toHaveCount(0);
  await expect(barOf(page, "cell-0")).toHaveAttribute("data-mode", "tick");
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "true");
  await expect.poll(() => secondOf(clockOf(page, "cell-0"))).toBeGreaterThanOrEqual(beforeMove);
  await expect(page.getByTestId("chart-replay-bar")).toHaveCount(1);
});

test("두 그룹을 켠 채 Space·화살표·M·Esc는 마지막에 만진 차트의 그룹 복기에만 적용된다", async ({ page, scenario }) => {
  await openPlan(page, scenario);
  await startTick(page, "cell-0", secOfDay(9, 0, 30));
  await startTick(page, "cell-1", secOfDay(9, 1, 30));
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "true");
  await expect(playOf(page, "cell-1")).toHaveAttribute("data-playing", "true");
  await releaseFocus(page);

  await page.keyboard.press("Space");
  await expect(playOf(page, "cell-1")).toHaveAttribute("data-playing", "false");
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "true");

  await touchChart(page, "cell-0");
  await page.keyboard.press("Space");
  await expect(playOf(page, "cell-0")).toHaveAttribute("data-playing", "false");
  await expect(playOf(page, "cell-1")).toHaveAttribute("data-playing", "false");

  const aBefore = await secondOf(clockOf(page, "cell-0"));
  const bBefore = await secondOf(clockOf(page, "cell-1"));
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => secondOf(clockOf(page, "cell-0"))).toBeGreaterThan(aBefore);
  expect(await secondOf(clockOf(page, "cell-1"))).toBe(bBefore);

  const speedA = barOf(page, "cell-0").getByTestId("tick-replay-speed-value");
  const speedB = barOf(page, "cell-1").getByTestId("tick-replay-speed-value");
  await expect(speedA).toHaveText("1x");
  await page.keyboard.press("KeyM");
  await expect(speedA).not.toHaveText("1x");
  await expect(speedB).toHaveText("1x");

  await page.keyboard.press("Escape");
  await expect(barOf(page, "cell-0")).toHaveCount(0);
  await expect(barOf(page, "cell-1")).toHaveAttribute("data-mode", "tick");

  await touchChart(page, "cell-1");
  await page.keyboard.press("Escape");
  await expect(barOf(page, "cell-1")).toHaveCount(0);
});
