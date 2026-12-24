import type { Page } from "@playwright/test";
import { expect, pollSaved, shellAlert, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const statusBar = (page: Page) => page.locator("footer.status-bar");
const dot = (page: Page) => statusBar(page).locator(".conn-dot").first();
const sentence = (page: Page) => statusBar(page).getByRole("status").first();

async function pauseClock(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 3000));
}

test("정상 연결은 정지한 점이고 맥동하지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await expect(sentence(page)).toHaveText("실시간 연결됨");
  await expect(dot(page)).toHaveAttribute("data-tone", "mint");
  await expect(dot(page)).not.toHaveAttribute("data-pulse-count", /.+/);
});

test("인터넷이 끊기면 바로 위험색 인터넷 연결 없음이고 돌아오면 4초 동안 복구를 알린다", async ({ page, scenario, context }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await pauseClock(page);
  await expect(sentence(page)).toHaveText("실시간 연결됨");

  await context.setOffline(true);
  await expect(shellAlert(page)).toHaveText("인터넷 연결 없음");
  await expect(shellAlert(page)).toHaveAttribute("data-tone", "danger");
  await expect(statusBar(page).locator(".conn-dot")).toHaveCount(0);

  await page.clock.runFor(12_000);
  await context.setOffline(false);
  await expect(shellAlert(page)).toHaveCount(0);
  await expect(sentence(page)).toHaveText("다시 연결됨 · 12초 끊김 메움");
  await expect(dot(page)).toHaveAttribute("data-tone", "mint");

  await page.clock.runFor(4100);
  await expect(sentence(page)).toHaveText("실시간 연결됨");
});

test("서버 소켓이 끊기면 회색이 아니라 경고색으로 맥동하고 다시 이어지면 복구를 알린다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await pauseClock(page);
  await expect(sentence(page)).toHaveText("실시간 연결됨");
  const hellos = scenario.live.messages.length;

  scenario.live.close();
  await expect(sentence(page)).toHaveText("서버에 다시 연결하는 중");
  await expect(dot(page)).toHaveAttribute("data-tone", "amber");
  await expect(dot(page)).toHaveAttribute("data-pulse-count", "3");

  await page.clock.runFor(1500);
  await pollSaved(() => scenario.live.messages.length).toBeGreaterThan(hellos);
  await expect(sentence(page)).toHaveText(/^다시 연결됨 · \d+초 끊김 메움$/);
  await page.clock.runFor(4100);
  await expect(sentence(page)).toHaveText("실시간 연결됨");
});

test("움직임 줄이기에서도 같은 문장과 복구 알림이 나온다", async ({ page, scenario, context }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await pauseClock(page);
  await expect(sentence(page)).toHaveText("실시간 연결됨");
  await context.setOffline(true);
  await expect(shellAlert(page)).toHaveText("인터넷 연결 없음");
  await context.setOffline(false);
  await expect(sentence(page)).toHaveText(/^다시 연결됨 · \d+초 끊김 메움$/);
});
