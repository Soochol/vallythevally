import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

export const accountMenuButton = (page: Page) => page.getByTestId("account-menu-button");

export async function openSystemSettings(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "증권사 · 계좌" }).click();
}

export const newAccountButton = (scope: Page | Locator, name: RegExp = /^키움증권/) => scope.getByRole("group", { name: "증권사", exact: true }).getByRole("button", { name });

export async function openKeyStartFromMenu(page: Page): Promise<Locator> {
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await page.locator("[data-phone-pane='me']").getByRole("button", { name: "키 등록 시작" }).click();
    await expect(settings.getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
    return settings;
  }
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
  await expect(settings.getByRole("tab", { name: /^증권사 · 계좌/ })).toHaveAttribute("aria-selected", "true");
  return settings;
}

export async function connectAccountFromSettings(page: Page): Promise<void> {
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings.getByRole("tab", { name: /^증권사 · 계좌/ })).toHaveAttribute("aria-selected", "true");
  await newAccountButton(settings).click();
  await expect(settings.getByRole("heading", { name: "계좌 연결", level: 2 })).toBeVisible();
  await expect(settings.getByRole("radio", { name: /^키움증권/ })).toHaveAttribute("aria-checked", "true");
}
