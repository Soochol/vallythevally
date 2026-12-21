import type { Page } from "@playwright/test";
import { expect } from "./harness";

export const accountMenuButton = (page: Page) => page.getByTestId("account-menu-button");

export async function openSystemSettings(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "증권사 · 계좌" }).click();
}

export async function openKeyWizardFromMenu(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane).toBeVisible();
    await mePane.getByRole("button", { name: "키 등록 시작" }).click();
    return;
  }
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
}

export async function connectAccountFromSettings(page: Page): Promise<void> {
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings.getByRole("tab", { name: /^증권사 · 계좌/ })).toHaveAttribute("aria-selected", "true");
  await settings.getByRole("button", { name: "계좌 연결", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "계좌 연결", level: 2 })).toBeVisible();
}
