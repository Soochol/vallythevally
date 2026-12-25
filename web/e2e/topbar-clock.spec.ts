import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

async function openAtPausedClock(page: Page, path: string, now: number): Promise<void> {
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  await page.goto(path);
}

test("차트 Topbar에 초까지 KST 시계와 날짜가 한 줄로 표시되고 초가 바뀌면 갱신된다", async ({ page, scenario }) => {
  await openAtPausedClock(page, "/chart", scenario.now);
  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const clock = bar.getByTestId("topbar-clock");
  await expect(clock).toBeVisible();
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:00");
  await expect(clock.locator(".topbar-clock-date")).toHaveText("11월 9일 (월)");
  await expect(clock).toHaveAttribute("data-session", "regular");

  await page.clock.runFor(1_000);
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:01");
  await page.clock.runFor(59_000);
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:01:00");

  const search = bar.locator(".shell-search");
  const searchBox = await search.boundingBox();
  const clockBox = await clock.boundingBox();
  expect(clockBox!.height).toBe(searchBox!.height);
  expect(Math.abs(clockBox!.y + clockBox!.height / 2 - (searchBox!.y + searchBox!.height / 2))).toBeLessThanOrEqual(2);
});

test("PageTopbar에 KST 시계가 표시되고 좁은 폭에서도 날짜까지 보인다", async ({ page, scenario }) => {
  await openAtPausedClock(page, "/etf", scenario.now);
  const bar = page.getByRole("toolbar", { name: "사이트 메뉴" });
  const clock = bar.getByTestId("topbar-clock");
  await expect(clock).toBeVisible();
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:00");
  await expect(clock.locator(".topbar-clock-date")).toBeVisible();

  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(clock.locator(".topbar-clock-time")).toBeVisible();
  await expect(clock.locator(".topbar-clock-date")).toBeVisible();
  const overflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
