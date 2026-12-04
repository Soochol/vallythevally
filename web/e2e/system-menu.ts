import type { Page } from "@playwright/test";

export const accountMenuButton = (page: Page) => page.getByTestId("account-menu-button");

export async function openSystemSettings(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "증권사 · 계좌" }).click();
}
