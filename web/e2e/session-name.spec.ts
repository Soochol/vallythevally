import { expect, test } from "./harness";

test.use({ clockStart: "20261109190000", viewport: { width: 1440, height: 900 } });

test("19시 장 이름은 위 막대 시계 옆에만 보이고 상태 줄에는 장 이름이 없다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  const clock = page.getByRole("toolbar", { name: "차트 도구 막대" }).getByTestId("topbar-clock");
  await expect(clock.locator(".topbar-clock-session")).toHaveText("애프터마켓");
  const statusBar = page.locator("footer.status-bar");
  await expect(statusBar).toBeVisible();
  await expect(statusBar.getByLabel("장 상태", { exact: true })).toHaveCount(0);
  await expect(statusBar).not.toContainText("애프터마켓");

  await page.clock.fastForward(60 * 60 * 1000);
  await expect(clock.locator(".topbar-clock-session")).toHaveText("장 마감");
  await expect(statusBar.getByLabel("장 상태", { exact: true })).toHaveCount(0);
});
