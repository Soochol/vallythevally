import type { Locator, Page } from "@playwright/test";
import { installChartProbe } from "./chart-probe";
import { chartReplayBar, chartReplayToggle } from "./book-replay-seed";
import { cell, expect, test } from "./harness";
import { at, hoverCollectedBar, seedReplayScenario } from "./replay-tick-fixture";
import { clickHead } from "./window-grab";

test.use({ clockStart: "20261126140000", viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installChartProbe);
});

const speedTrigger = (bar: Locator) => bar.getByTestId("tick-replay-speed-trigger");
const speedValue = (bar: Locator) => bar.getByTestId("tick-replay-speed-value");
const popoverOf = (page: Page) => page.getByTestId("tick-replay-settings-popover");

const measureBar = (bar: Locator) =>
  bar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const play = el.querySelector<HTMLElement>('[data-testid="tick-replay-play"]')!.getBoundingClientRect();
    const time = el.querySelector<HTMLElement>(".chart-replay-time")!.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, playX: play.x, timeX: time.x, timeWidth: time.width, overflow: el.scrollWidth - el.clientWidth };
  });

const controlsOutsideBar = (bar: Locator) =>
  bar.evaluate((toolbar) => {
    const box = toolbar.getBoundingClientRect();
    const offenders: string[] = [];
    for (const node of toolbar.querySelectorAll<HTMLElement>("button, [role='slider'], output, .chart-replay-time, .chart-replay-archive")) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5) {
        offenders.push(`${node.dataset.testid ?? node.className}(${Math.round(rect.left)}..${Math.round(rect.right)} vs ${Math.round(box.left)}..${Math.round(box.right)})`);
      }
    }
    return offenders;
  });

async function openBar(page: Page) {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await chartReplayToggle(page).click();
  const bar = chartReplayBar(page);
  await expect(bar).toHaveAttribute("data-mode", "explore");
  return bar;
}

async function startTick(page: Page, bar: Locator) {
  await hoverCollectedBar(page, at(9, 2));
  await expect(bar.getByTestId("tick-replay-play")).toBeEnabled();
  await page.keyboard.press("Space");
  await expect(bar).toHaveAttribute("data-mode", "tick");
}

test("차트 머리 버튼이 36px 막대를 켜고 탐색·틱 재생·배속 휠·설정·Esc까지 막대 위치와 크기가 변하지 않는다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const toggle = chartReplayToggle(page);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).toHaveAttribute("title", "호가 복기 켜기");
  await expect(chartReplayBar(page)).toHaveCount(0);

  await toggle.click();
  const bar = chartReplayBar(page);
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("chart-replay-hint")).toHaveText("시각을 고르세요");
  await expect(bar.getByTestId("tick-replay-play")).toBeDisabled();
  await expect(bar.getByTestId("tick-replay-step-prev")).toBeDisabled();
  await expect(bar.getByTestId("tick-replay-step-next")).toBeDisabled();
  await expect(bar.getByTestId("tick-replay-scrubber")).toBeVisible();
  await expect(speedTrigger(bar)).toBeVisible();
  await expect(bar.getByTestId("tick-replay-option-dot")).toHaveCount(0);

  const baseline = await measureBar(bar);
  expect(Math.round(baseline.height)).toBe(36);
  const assertSameLayout = async (label: string) => {
    const now = await measureBar(bar);
    expect(Math.abs(now.x - baseline.x), `${label}: x`).toBeLessThan(0.5);
    expect(Math.abs(now.y - baseline.y), `${label}: y`).toBeLessThan(0.5);
    expect(Math.abs(now.width - baseline.width), `${label}: width`).toBeLessThan(0.5);
    expect(Math.abs(now.height - baseline.height), `${label}: height`).toBeLessThan(0.5);
    expect(Math.abs(now.playX - baseline.playX), `${label}: playX`).toBeLessThan(0.5);
    expect(Math.abs(now.timeX - baseline.timeX), `${label}: timeX`).toBeLessThan(0.5);
    expect(Math.abs(now.timeWidth - baseline.timeWidth), `${label}: timeWidth`).toBeLessThan(0.5);
    expect(now.overflow, `${label}: overflow`).toBeLessThanOrEqual(0);
  };

  await page.keyboard.press("Space");
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  await hoverCollectedBar(page, at(9, 2));
  await expect(bar.getByTestId("tick-replay-play")).toBeEnabled();
  await expect(bar.getByTestId("tick-replay-clock")).toHaveText("11/25 09:02:59");
  await assertSameLayout("explore picked");

  await page.keyboard.press("Space");
  await expect(bar).toHaveAttribute("data-mode", "tick");
  await expect(bar.getByRole("slider", { name: "재생 시각" })).toBeVisible();
  await assertSameLayout("tick playing");

  await page.keyboard.press("Space");
  await expect(bar.getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "false");
  await assertSameLayout("tick paused");

  const triggerBox = (await speedTrigger(bar).boundingBox())!;
  await page.mouse.move(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
  await page.mouse.wheel(0, -100);
  await expect(speedValue(bar)).toHaveText("2x");
  await page.mouse.wheel(0, 100);
  await expect(speedValue(bar)).toHaveText("1x");
  await assertSameLayout("wheel speed step");

  await speedTrigger(bar).click();
  const popover = popoverOf(page);
  await expect(popover).toBeVisible();
  await expect(speedTrigger(bar)).toHaveAttribute("aria-expanded", "true");

  await popover.getByRole("button", { name: "10x", exact: true }).click();
  await expect(speedValue(bar)).toHaveText("10x");
  await popover.getByTestId("tick-replay-skip-idle").click();
  await expect(popover.getByTestId("tick-replay-skip-idle")).toHaveAttribute("aria-checked", "true");
  await expect(bar.getByTestId("tick-replay-option-dot")).toBeVisible();
  await assertSameLayout("skip idle on");

  await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
  await expect(speedValue(bar)).toHaveText("5틱/s");
  await expect(bar.getByTestId("tick-replay-option-dot")).toHaveCount(0);
  await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
  await expect(speedValue(bar)).toHaveText("15틱/s");
  await popover.getByTestId("tick-replay-filter").getByRole("radio", { name: "체결", exact: true }).click();
  await expect(bar.getByTestId("tick-replay-option-dot")).toBeVisible();
  await assertSameLayout("tick mode & filter");

  await page.keyboard.press("KeyM");
  await expect(speedValue(bar)).toHaveText("10x");
  await page.keyboard.press("KeyM");
  await expect(speedValue(bar)).toHaveText("15틱/s");

  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(bar).toHaveAttribute("data-mode", "tick");

  await page.keyboard.press("KeyM");
  await expect(speedValue(bar)).toHaveText("10x");
  await page.keyboard.press("ArrowDown");
  await expect(speedValue(bar)).toHaveText("5x");
  await page.keyboard.press("ArrowUp");
  await expect(speedValue(bar)).toHaveText("10x");
  await assertSameLayout("keyboard speed & mode");

  await bar.getByTestId("tick-replay-clock").click();
  const jumpInput = bar.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
  await jumpInput.fill("09:04:30");
  await jumpInput.press("Enter");
  await expect(bar.getByTestId("tick-replay-clock")).toHaveText("11/25 09:04:30");
  await assertSameLayout("jump");

  await bar.getByTestId("replay-mode-explore").click();
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await assertSameLayout("return to explore");

  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

for (const width of [1920, 1280, 1024, 768]) {
  test(`${width}px 폭에서 탐색과 틱 재생 막대가 넘치지 않고 모든 조작이 막대 안에 있다`, async ({ page, scenario }) => {
    seedReplayScenario(scenario);
    await page.setViewportSize({ width, height: 900 });
    const bar = await openBar(page);

    const explore = await measureBar(bar);
    expect(Math.round(explore.height)).toBe(36);
    expect(explore.overflow).toBeLessThanOrEqual(0);
    expect(await controlsOutsideBar(bar)).toEqual([]);
    const timeline = (await bar.getByTestId("tick-replay-scrubber").boundingBox())!;
    expect(timeline.width).toBeGreaterThanOrEqual(40);

    await startTick(page, bar);
    const tick = await measureBar(bar);
    expect(Math.abs(tick.width - explore.width)).toBeLessThan(0.5);
    expect(Math.abs(tick.playX - explore.playX)).toBeLessThan(0.5);
    expect(tick.overflow).toBeLessThanOrEqual(0);
    expect(await controlsOutsideBar(bar)).toEqual([]);

    await speedTrigger(bar).click();
    const popover = popoverOf(page);
    await expect(popover).toBeVisible();
    await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
    await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
    await expect(speedValue(bar)).toHaveText("15틱/s");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    const afterSpeed = await measureBar(bar);
    expect(afterSpeed.overflow).toBeLessThanOrEqual(0);
    expect(Math.abs(afterSpeed.playX - explore.playX)).toBeLessThan(0.5);
    const clip = await speedValue(bar).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(clip).toBeLessThanOrEqual(0);
    expect(await controlsOutsideBar(bar)).toEqual([]);

    await bar.getByTestId("tick-replay-exit").click();
    await expect(bar).toHaveCount(0);
  });
}

for (const width of [1280, 768]) {
  test(`KRX 단독 수집본은 ${width}px 폭의 막대에서 배지와 15틱/s 설정이 시각 칸·타임라인과 겹치지 않는다`, async ({ page, scenario }) => {
    seedReplayScenario(scenario, { archive: true });
    await page.setViewportSize({ width, height: 900 });
    const bar = await openBar(page);
    await startTick(page, bar);

    const badge = bar.getByTestId("tick-replay-archive-badge");
    await expect(badge).toHaveText("KRX 단독");
    await speedTrigger(bar).click();
    const popover = popoverOf(page);
    await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
    await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
    await expect(speedValue(bar)).toHaveText("15틱/s");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    const layout = await bar.evaluate((toolbar) => {
      const rect = (selector: string) => toolbar.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const archive = rect('[data-testid="tick-replay-archive-badge"]');
      const time = rect(".chart-replay-time");
      const timeline = rect('[data-testid="tick-replay-scrubber"]');
      const trigger = rect('[data-testid="tick-replay-speed-trigger"]');
      return {
        badgeAfterTime: archive.left - time.right,
        badgeBeforeTimeline: timeline.left - archive.right,
        timelineBeforeTrigger: trigger.left - timeline.right,
        overflow: toolbar.scrollWidth - toolbar.clientWidth,
      };
    });
    expect(layout.badgeAfterTime).toBeGreaterThanOrEqual(-0.5);
    expect(layout.badgeBeforeTimeline).toBeGreaterThanOrEqual(-0.5);
    expect(layout.timelineBeforeTrigger).toBeGreaterThanOrEqual(-0.5);
    expect(layout.overflow).toBeLessThanOrEqual(0);
    expect(await controlsOutsideBar(bar)).toEqual([]);
  });
}

test("재생 설정 팝오버는 배속 라벨 폭이 바뀐 뒤에도 트리거 앵커에 정렬된다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  const bar = await openBar(page);
  const popover = popoverOf(page);

  await speedTrigger(bar).click();
  await expect(popover).toBeVisible();

  const measureDrift = () =>
    page.evaluate(() => {
      const trigger = document.querySelector<HTMLElement>('[data-testid="chart-replay-bar"] [data-testid="tick-replay-speed-trigger"]')!.getBoundingClientRect();
      const pop = document.querySelector<HTMLElement>('[data-testid="tick-replay-settings-popover"]')!.getBoundingClientRect();
      const expectedLeft = Math.max(8, Math.min(trigger.left, window.innerWidth - pop.width - 8));
      return {
        leftDelta: Math.abs(pop.left - expectedLeft),
        gap: Math.min(Math.abs(pop.top - (trigger.bottom + 8)), Math.abs(trigger.top - 8 - pop.bottom)),
      };
    });

  await expect.poll(async () => (await measureDrift()).leftDelta).toBeLessThan(1);
  await expect.poll(async () => (await measureDrift()).gap).toBeLessThan(1);

  await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
  await expect(speedValue(bar)).toHaveText("5틱/s");
  await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
  await expect(speedValue(bar)).toHaveText("15틱/s");

  await expect.poll(async () => (await measureDrift()).leftDelta).toBeLessThan(1);
  await expect.poll(async () => (await measureDrift()).gap).toBeLessThan(1);
});

test("관심종목에서 넘기다 틱 복기 중인 같은 색 차트를 누르고 방향키를 누르면 배속만 바뀌고 종목은 바뀌지 않는다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [
      ...layout.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a" as const } : w)),
      { id: "watchlist", link: "a", kind: "watchlist", list: "L" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.72, h: 0.95 },
          watchlist: { x: 0.73, y: 0, w: 0.27, h: 0.95 },
        },
        order: ["cell-0", "watchlist"],
      },
    },
  });
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols: ["005930", "086520", "000660"], groups: [] }],
  });
  const bar = await openBar(page);
  await startTick(page, bar);
  await expect(speedValue(bar)).toHaveText("1x");
  const initialLabel = (await cell(page).getAttribute("aria-label"))!;

  await clickHead(page, page.locator('[data-window-header="watchlist"]'));
  await cell(page).click({ position: { x: 120, y: 120 } });
  await page.keyboard.press("ArrowUp");
  await expect(speedValue(bar)).toHaveText("2x");
  await expect(cell(page)).toHaveAttribute("aria-label", initialLabel);
  await page.keyboard.press("ArrowDown");
  await expect(speedValue(bar)).toHaveText("1x");
  await expect(cell(page)).toHaveAttribute("aria-label", initialLabel);
});
