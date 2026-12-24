import type { Page } from "@playwright/test";
import { canvasWindow, cell, expect, test } from "./harness";

const FAMILIES = ["차트·분석", "호가·체결", "수급", "종목 찾기"];

async function openSearch(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  return { dialog, input: dialog.getByRole("combobox"), options: dialog.getByRole("option"), selected: dialog.getByRole("option", { selected: true }) };
}

test("창 이름을 치면 맞는 창이 맨 위에 골라지고 나머지 창이 묶음별로 이어지며 Enter로 더한다", async ({ page }) => {
  const { dialog, input, options, selected } = await openSearch(page);
  await input.fill("뉴스");
  await expect(selected).toHaveAccessibleName(/^뉴스 창 더하기/);
  await expect(options).toHaveCount(18);
  for (const family of FAMILIES) await expect(dialog.getByRole("listbox").getByText(family, { exact: true })).toBeAttached();
  await expect(dialog.getByRole("complementary", { name: "창 미리보기" })).toBeVisible();
  await input.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(canvasWindow(page, "news")).toBeVisible();
});

test("종목 이름을 치면 나머지 창을 펼치지 않고 종목이 먼저 골라진다", async ({ page }) => {
  const { input, options, selected } = await openSearch(page);
  await input.fill("삼성전자");
  await expect(selected).toHaveAttribute("data-symbol", "005930");
  await expect(options.filter({ hasText: "창 더하기" })).toHaveCount(0);
});

test("창 전체 목록에서 전체 단추와 Backspace로 종목 검색에 돌아가고 바로 입력하면 종목을 찾는다", async ({ page }) => {
  const { dialog, input, options, selected } = await openSearch(page);
  const all = dialog.getByRole("button", { name: "전체", exact: true });
  const windows = dialog.getByRole("button", { name: "창", exact: true });
  const quick = dialog.getByRole("group", { name: "창 더하기" });
  await quick.getByRole("button", { name: "모두 보기" }).click();
  await expect(windows).toHaveAttribute("aria-pressed", "true");
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await expect(options).toHaveCount(18);
  await expect(dialog.getByRole("group", { name: "시장 필터" }).getByRole("button")).toHaveText(["전체", "ETF", "창"]);
  await input.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(/^10호가/);
  await input.press("ArrowRight");
  await expect(selected).toHaveAccessibleName(/^호가주문/);
  const preview = dialog.getByRole("complementary", { name: "창 미리보기" });
  expect(await preview.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await input.press("Backspace");
  await expect(quick).toBeVisible();
  await windows.click();
  await expect(options).toHaveCount(18);
  await all.click();
  await expect(quick).toBeVisible();
  await windows.click();
  await expect(input).toBeFocused();
  await page.keyboard.type("005930");
  await expect(selected).toHaveAttribute("data-symbol", "005930");
  await expect(all).toHaveAttribute("aria-pressed", "true");
});

test("Shift+Enter는 창을 더하고 검색을 열어 둔다", async ({ page }) => {
  const { dialog, input, selected } = await openSearch(page);
  await input.fill("뉴스");
  await expect(selected).toHaveAccessibleName(/^뉴스/);
  await input.press("Shift+Enter");
  await expect(selected).toContainText("열린 창 1");
  await expect(dialog).toBeVisible();
  await expect(input).toBeFocused();
});
