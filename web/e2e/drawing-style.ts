import { expect, type Locator, type Page } from "@playwright/test";

const LINE_NAME = /^(선|테두리) 색·굵기·모양$/;

interface Waiting { timeout?: number }

export const styleBarOf = (page: Page) => page.getByRole("toolbar", { name: "드로잉 스타일" });
export const lineButton = (scope: Locator) => scope.getByRole("button", { name: LINE_NAME });
export const lineDialog = (page: Page) => page.getByRole("dialog", { name: LINE_NAME });

async function pickLine(button: Locator, name: string, options?: Waiting) {
  const dialog = lineDialog(button.page());
  await button.click(options);
  await dialog.getByRole("button", { name, exact: true }).click(options);
  await button.click(options);
  await expect(dialog).toBeHidden();
}

export const pickLineWidth = (button: Locator, px: string, options?: Waiting) => pickLine(button, `${px}px`, options);
export const pickLineDash = (button: Locator, label: "실선" | "파선" | "점선", options?: Waiting) => pickLine(button, label, options);

export const unfold = (dialog: Locator, label: "글자 모양" | "좌표" | "보이는 봉 주기") => dialog.getByRole("button", { name: new RegExp(`^${label}`), expanded: false }).click();

export async function openDrawingSettings(page: Page) {
  await page.getByRole("button", { name: "드로잉 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: / 설정$/ }).and(page.locator(".draw-details"));
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function showDrawingOn(page: Page, preset: "모두" | "분봉만" | "일봉 이상만") {
  const dialog = await openDrawingSettings(page);
  await unfold(dialog, "보이는 봉 주기");
  await dialog.getByRole("button", { name: preset, exact: true }).click();
  await dialog.getByRole("button", { name: "설정 닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function chooseDrawingMenu(page: Page, name: string) {
  await page.getByRole("button", { name: "드로잉 더 보기", exact: true }).click();
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name, exact: true }).click();
}
