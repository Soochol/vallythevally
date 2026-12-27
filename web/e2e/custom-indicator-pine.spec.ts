import type { Page } from "@playwright/test";
import { cell, expect, test, type Scenario } from "./harness";
import { addDialog, openAdd } from "./indicator-ui";

const THEMES = ["light", "dark"] as const;
const PINE = [
  '//@version=5',
  'indicator("두 평균", overlay=true)',
  'fast = ta.sma(close, 5)',
  'slow = ta.ema(close, 20)',
  'varip count = 0',
  'var total = 0.0',
  'total := total * 0.9 + close * 0.1',
  'plot(total, "이은 평균")',
  'var side = 0',
  'if fast > slow',
  '    side := 1',
  'else if fast < slow',
  '    side := -1',
  'plot(side, "방향")',
  'plot(fast, "빠름")',
  'plot(slow, "느림")',
  'bgcolor(fast > slow ? color.new(color.green, 80) : na, title="위")',
  'barcolor(fast > slow ? color.green : na, title="봉")',
  'alertcondition(ta.crossover(fast, slow), "골든", "{{ticker}} 골든")',
].join("\n");
const QUESTION = "파인스크립트로 보입니다. 지표 코드로 바꿀까요?";

const panel = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const code = (page: Page) => panel(page).getByRole("textbox", { name: "지표 코드" });
const legend = (page: Page) => cell(page).locator("[data-indicator-row]");
const written = (page: Page) => async () => (await code(page).locator(".cm-line").allTextContents()).join("\n");

async function startNew(page: Page, scenario: Scenario, theme: "light" | "dark"): Promise<void> {
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => ({ body: { ...request.postDataJSON(), updatedAt: 1 } }));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript((value) => localStorage.setItem("vally.theme", value), `editorial-${theme}`);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openAdd(page);
  await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
  await expect(code(page)).toBeVisible();
}

async function pasteCode(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await code(page).click();
  await page.keyboard.press("ControlOrMeta+v");
}

for (const theme of THEMES) {
  test(`파인 코드를 붙여 넣으면 물어보고, 바꾸면 선이 그려지며, Ctrl+Z 한 번이면 붙여 넣은 글로 돌아온다 (${theme})`, async ({ page, scenario }) => {
    await startNew(page, scenario, theme);
    await pasteCode(page, PINE);
    await expect.poll(written(page)).toBe(PINE);
    await expect(panel(page).getByText(QUESTION)).toBeVisible();

    await panel(page).getByRole("button", { name: "바꾸기", exact: true }).click();
    await expect(panel(page).getByText(/줄을 바꿨습니다\. 옮기지 못한 1줄은 이유와 함께 주석으로 남겼습니다\. 1줄은 파인과 계산이 다릅니다/)).toBeVisible();
    await expect.poll(written(page)).toContain("fast = sma(close, 5)");
    await expect.poll(written(page)).toContain("total = 0.0\nfor bar in bars:\n    total = total * 0.9 + close * 0.1");
    await expect.poll(written(page)).toContain("side = 0\nfor bar in bars:\n    if fast > slow:\n        side = 1\n    elif fast < slow:\n        side = -1");
    await expect.poll(written(page)).toContain('background(fast > slow, "위")\nbar_color(fast > slow, "봉")');
    await expect.poll(written(page)).toContain('alert(cross_up(fast, slow), "골든")  # 알림 메시지는 옮기지 않았습니다');
    await expect(code(page)).toBeFocused();
    await expect(legend(page).filter({ hasText: "두 평균" })).toBeVisible();
    await expect(panel(page).locator(".ci-error")).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(written(page)).toBe(PINE);
  });
}

test("좁은 코드 판에서도 물음이 넘치지 않는다", async ({ page, scenario }) => {
  await startNew(page, scenario, "dark");
  await page.setViewportSize({ width: 900, height: 700 });
  await pasteCode(page, PINE);
  await expect(panel(page).getByText(QUESTION)).toBeVisible();
  await expect.poll(() => panel(page).locator(".ci-under").evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("고치기 단추로 바로잡은 것은 Ctrl+Z 한 번으로 되돌린다", async ({ page, scenario }) => {
  await startNew(page, scenario, "dark");
  await code(page).click();
  await page.keyboard.insertText('plot(close(1), "전 봉")');
  const fix = panel(page).getByRole("button", { name: "고치기 → close[1]" });
  await fix.click();
  await expect.poll(written(page)).toBe('plot(close[1], "전 봉")');
  await expect(code(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(written(page)).toBe('plot(close(1), "전 봉")');
});
