import type { Page } from "@playwright/test";
import { expect, installPausedClock, openChart, pollSaved, shellAlert, test } from "./harness";
import { accountMenuButton, accountPopover } from "./system-menu";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const problemName = (page: Page) => accountMenuButton(page).locator(".acct-problem");
const problemDot = (page: Page) => accountMenuButton(page).locator(".acct-avatar-dot");

test("정상 연결은 프로필 단추와 상태 줄에 표시가 없고 팝오버의 이름 아래에만 보인다", async ({ page }) => {
  await openChart(page);
  await accountMenuButton(page).click();
  await expect(accountPopover(page).getByTestId("me-quote-state")).toHaveText("시세 연결됨");
  await expect(shellAlert(page)).toHaveCount(0);
  await expect(problemName(page)).toHaveCount(0);
  await expect(problemDot(page)).toHaveCount(0);
  await expect(page.locator("footer.status-bar .conn-dot")).toHaveCount(0);
});

test("인터넷이 끊기면 바로 프로필 단추에 이름을 붙이고 돌아오면 거둔다", async ({ page, scenario, context }) => {
  await installPausedClock(page, scenario.now);
  await openChart(page);
  await expect(accountMenuButton(page)).toBeVisible();

  await context.setOffline(true);
  await expect(problemName(page)).toHaveText("인터넷 연결 없음");
  await expect(shellAlert(page)).toHaveAttribute("data-tone", "danger");
  await expect(problemDot(page)).toHaveCount(0);

  await page.clock.runFor(12_000);
  await context.setOffline(false);
  await expect(shellAlert(page)).toHaveCount(0);
  await expect(problemName(page)).toHaveCount(0);
});

test("서버 소켓이 끊기면 노란 점만 붙고 팝오버가 이유를 말하며 다시 이어지면 사라진다", async ({ page, scenario }) => {
  await installPausedClock(page, scenario.now);
  await openChart(page);
  await accountMenuButton(page).click();
  await page.clock.runFor(500);
  const quoteState = accountPopover(page).getByTestId("me-quote-state");
  await expect(quoteState).toHaveText("시세 연결됨");
  const hellos = scenario.live.messages.length;

  scenario.live.close();
  await expect(problemDot(page)).toHaveAttribute("data-tone", "amber");
  await expect(problemName(page)).toHaveCount(0);
  const panel = page.getByTestId("shell-alert-panel");
  await expect(panel).toContainText("서버에 다시 연결하는 중");
  await expect(panel).toContainText("연결되면 빈 구간을 저절로 채웁니다");

  await page.clock.runFor(1500);
  await pollSaved(() => scenario.live.messages.length).toBeGreaterThan(hellos);
  await expect(panel).toHaveCount(0);
  await expect(problemDot(page)).toHaveCount(0);
  await expect(quoteState).toHaveText("시세 연결됨");
});
