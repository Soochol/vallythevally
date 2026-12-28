import type { Page } from "@playwright/test";
import { cell, expect, pollSaved, test } from "./harness";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000", tipsLearned: false, viewport: { width: 1440, height: 900 } });

const tip = (page: Page) => page.locator(".moment-help[data-placed]");
const windows = (page: Page) => page.locator("[data-canvas-window]");
const findButton = (page: Page) => page.getByRole("button", { name: "종목·창·지표·명령 찾기", exact: true });

async function open(page: Page) {
  await page.clock.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openSearchByMouse(page: Page) {
  await findButton(page).click();
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeHidden();
}

test("창을 처음 닫으면 되돌리는 키를 알려 주고 따라 하면 창이 돌아오며 다시 나오지 않는다", async ({ page }) => {
  await open(page);
  const count = await windows(page).count();
  const close = page.locator("[data-window-header]").getByRole("button", { name: "관심종목 닫기", exact: true });
  await page.locator("[data-kind=watchlist] [data-window-header]").hover();
  await close.click();
  await expect(windows(page)).toHaveCount(count - 1);
  await expect(tip(page)).toHaveText("닫은 창은Ctrl Z누르면 돌아옵니다");
  await page.keyboard.press("Control+z");
  await expect(windows(page)).toHaveCount(count);
  await expect(tip(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("vv.moment-help") ?? "{}").learned)).toContain("undo-close");
});

test("종목 찾기를 마우스로 세 번 열면 지금 키를 알려 주고 다른 일을 시작하면 사라진다", async ({ page }) => {
  await open(page);
  await openSearchByMouse(page);
  await openSearchByMouse(page);
  await expect(tip(page)).toHaveCount(0);
  await openSearchByMouse(page);
  await expect(tip(page)).toHaveAttribute("data-tip", "search-key");
  await expect(tip(page)).toContainText("누르면 바로 열립니다");
  await page.mouse.click(700, 890);
  await expect(tip(page)).toHaveCount(0);
});

test("설정의 화면에서 끄면 나오지 않고 모두 보기에 도움말이 모인다", async ({ page, scenario }) => {
  await open(page);
  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: "화면", exact: true }).click();
  const toggle = settings.getByRole("switch", { name: "쓰는 중에 알려 주기" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await settings.getByRole("button", { name: "모두 보기", exact: true }).click();
  await expect(settings.getByRole("list", { name: "도움말 목록" }).getByRole("listitem")).toHaveCount(20);
  await toggle.click();
  await pollSaved(() => (scenario.documents.uiState() as { helpTips?: boolean }).helpTips).toBe(false);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  for (let i = 0; i < 3; i += 1) await openSearchByMouse(page);
  await expect(tip(page)).toHaveCount(0);
});
