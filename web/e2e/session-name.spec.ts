import { expect, test } from "./harness";

test.use({ clockStart: "20261109190000", viewport: { width: 1440, height: 900 } });

test("19시 장 이름은 상태 줄에만 보이고 위 막대 시계는 시각만 보이며 상태 줄에는 시각이 없다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  const clock = page.getByRole("toolbar", { name: "차트 도구 막대" }).getByTestId("topbar-clock");
  await expect(clock).toHaveAttribute("aria-label", / NXT 애프터$/);
  await expect(clock).not.toContainText("NXT 애프터");
  const marketStatus = page.locator("footer.status-bar").getByLabel("장 상태", { exact: true });
  await expect(marketStatus).toHaveText("NXT 애프터");
  await expect(marketStatus.locator("time")).toHaveCount(0);

  await page.clock.fastForward(60 * 60 * 1000);
  await expect(clock).toHaveAttribute("aria-label", / 장 마감$/);
  await expect(clock).not.toContainText("장 마감");
  await expect(marketStatus).toHaveText("장 마감");
});
