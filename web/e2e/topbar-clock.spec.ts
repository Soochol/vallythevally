import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

async function openAtPausedClock(page: Page, path: string, now: number): Promise<void> {
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  await page.goto(path);
}

test("차트 Topbar에 초까지 KST 시계와 장 상태가 표시되고 초가 바뀌면 갱신된다", async ({ page, scenario }) => {
  await openAtPausedClock(page, "/", scenario.now);
  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const clock = bar.getByTestId("topbar-clock");
  await expect(clock).toBeVisible();
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:00");
  await expect(clock.locator(".topbar-clock-session")).toHaveText("정규장");
  await expect(clock).toHaveAttribute("data-session", "regular");

  await page.clock.runFor(1_000);
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:01");
  await page.clock.runFor(59_000);
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:01:00");

  const searchBox = await bar.locator(".shell-search").boundingBox();
  const timeBox = await clock.locator(".topbar-clock-time").boundingBox();
  const searchCenterY = searchBox!.y + searchBox!.height / 2;
  const timeCenterY = timeBox!.y + timeBox!.height / 2;
  expect(Math.abs(timeCenterY - searchCenterY)).toBeLessThanOrEqual(2);
});

test("PageTopbar에 KST 시계가 표시되고 좁은 폭에서는 장 상태 라벨만 숨긴다", async ({ page, scenario }) => {
  await openAtPausedClock(page, "/market", scenario.now);
  const bar = page.getByRole("toolbar", { name: "페이지 도구 막대" });
  const clock = bar.getByTestId("topbar-clock");
  await expect(clock).toBeVisible();
  await expect(clock.locator(".topbar-clock-time")).toHaveText("10:00:00");
  await expect(clock.locator(".topbar-clock-session")).toBeVisible();

  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(clock.locator(".topbar-clock-time")).toBeVisible();
  await expect(clock.locator(".topbar-clock-session")).toBeHidden();
  const overflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
