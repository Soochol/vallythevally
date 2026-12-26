import { installChartProbe } from "./chart-probe";
import { at, CODE, hoverCollectedBar, seedReplayScenario } from "./replay-tick-fixture";
import { cell, expect, test } from "./harness";
import { PHONE_LANDSCAPE, openPhoneChartMore } from "./phone";

test.use({ clockStart: "20261126140000", viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installChartProbe);
});

test("390×844 모바일에서는 행동 막대의 복기 버튼으로 통합 고정칸 탐색·틱 툴바와 스크러버에 진입하고 재생 버튼 x가 0px로 유지된다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?screen=stock&code=${CODE}&period=5m`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeHidden();
  const phoneToggle = page.getByTestId("phone-chart-more-tools");
  const openReplayItem = async () => (await openPhoneChartMore(page)).getByRole("menuitemcheckbox", { name: "복기" });
  const phoneToolbar = page.getByRole("toolbar", { name: "호가 복기 툴바" });
  const priceRow = page.locator(".phone-replay-price");
  const scrubRow = page.locator(".phone-replay-scrubrow");

  await expect(phoneToggle).toBeVisible();
  await expect(phoneToggle).toHaveAccessibleName("더 보기");
  await expect(phoneToolbar).toHaveCount(0);

  const toggleBox = (await phoneToggle.boundingBox())!;
  expect(Math.round(toggleBox.width)).toBeGreaterThanOrEqual(44);
  expect(Math.round(toggleBox.height)).toBeGreaterThanOrEqual(44);
  expect(await phoneToggle.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const replayItem = await openReplayItem();
  await expect(replayItem).toBeEnabled();
  await expect(replayItem).toHaveAttribute("aria-checked", "false");
  expect(Math.round((await replayItem.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await replayItem.click();

  await expect(phoneToolbar).toBeVisible();
  await expect(phoneToolbar).toHaveAttribute("data-mode", "explore");
  await expect(phoneToolbar).toBeFocused();
  await expect(phoneToggle).toHaveAccessibleName("더 보기 (복기 중)");
  await expect(phoneToolbar.getByTestId("explore-replay-guide")).toHaveText("차트 누르기");
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeDisabled();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-trigger")).toHaveCount(0);
  await expect(phoneToolbar.getByTestId("tick-replay-mode-switch")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-stepper")).toBeVisible();
  await expect(scrubRow).toHaveAttribute("data-open", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(0.5);
  await expect.poll(() =>
    page.evaluate(() =>
      [...document.querySelectorAll(".phone-replay-price, .phone-replay-idle")]
        .flatMap((el) => el.getAnimations())
        .filter((a) => a.playState === "running").length,
    ),
  ).toBe(0);

  const phonePlayExploreX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;

  await hoverCollectedBar(page, at(9, 2));
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeEnabled();
  const phonePlayPickedX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayPickedX - phonePlayExploreX)).toBeLessThan(0.5);

  await phoneToolbar.getByTestId("tick-replay-play").click();

  await expect(phoneToolbar).toHaveAttribute("data-mode", "tick");
  await expect(phoneToolbar).toBeFocused();
  await expect(phoneToolbar.getByTestId("tick-replay-buffering")).toHaveCount(0);
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-clock")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-session")).toBeVisible();
  await expect(scrubRow).toHaveAttribute("data-open", "true");
  await expect(scrubRow.getByRole("slider", { name: "재생 시각 스크러버" })).toBeVisible();
  await expect(scrubRow.getByTestId("tick-replay-skip-idle")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const phonePlayTickX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayTickX - phonePlayExploreX)).toBeLessThan(0.5);

  await phoneToolbar.getByTestId("tick-replay-speed-up").click();
  await phoneToolbar.getByTestId("tick-replay-speed-up").click();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5x");
  await phoneToolbar.getByTestId("tick-replay-mode-switch").getByRole("button", { name: "틱", exact: true }).click();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
  await expect(scrubRow.getByTestId("tick-replay-filter")).toBeVisible();
  const phonePlayAfterSettingsX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayAfterSettingsX - phonePlayExploreX)).toBeLessThan(0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const checkedItem = await openReplayItem();
  await expect(checkedItem).toHaveAttribute("aria-checked", "true");
  await checkedItem.click();
  await expect(phoneToolbar).toHaveCount(0);
  await expect(scrubRow).toHaveAttribute("data-open", "false");
  await expect(phoneToggle).toBeVisible();
  await expect(phoneToggle).toHaveAccessibleName("더 보기");
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(50);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("390×844 모바일에서는 복기 권한 없음·지수 종목에서 복기 버튼을 비활성화하고 공개 모드에서는 활성화한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect((await openPhoneChartMore(page)).getByRole("menuitemcheckbox", { name: "복기" })).toBeDisabled();

  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/?screen=stock&code=IDX:001");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect((await openPhoneChartMore(page)).getByRole("menuitemcheckbox", { name: "복기" })).toBeDisabled();
  await expect(page.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");

  scenario.publicMode.enable({ provider: "google", createdAt: Math.floor(scenario.now / 1000) });
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  await expect((await openPhoneChartMore(page)).getByRole("menuitemcheckbox", { name: "복기" })).toBeEnabled();
  await expect(page.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");
});

test.describe("844×390 휴대폰 가로 호가 복기 버튼 숨김", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 화면에서는 복기 권한이 있어도 행동 막대와 호가 복기 버튼을 숨긴다", async ({ page, scenario }) => {
    seedReplayScenario(scenario);
    await page.goto(`/?screen=stock&code=${CODE}&period=5m`);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.getByTestId("phone-chart-more-tools")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "복기", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "호가 복기", exact: true })).toHaveCount(0);
  });
});
