import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

export const accountMenuButton = (page: Page) => page.getByTestId("account-menu-button");

export const accountPopover = (page: Page) => page.getByRole("dialog", { name: "알림과 계정", exact: true });

export const profileButton = (page: Page) => accountPopover(page).getByTitle("계정 설정 열기");

const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });

const settingsOpened = (page: Page) =>
  settingsDialog(page).evaluate(async (dialog) => {
    await Promise.all(dialog.getAnimations({ subtree: true }).filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => undefined)));
  });

export async function openAccountSettings(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await profileButton(page).click();
  await settingsOpened(page);
}

export async function openSettingsTab(page: Page, name: string | RegExp): Promise<void> {
  await accountMenuButton(page).click();
  await accountPopover(page).getByRole("button", { name: "시스템 설정", exact: true }).click();
  await settingsDialog(page).getByRole("tab", { name }).click();
  await settingsOpened(page);
}

export async function openSystemSettings(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await accountPopover(page).getByRole("button", { name: "시스템 설정", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings.getByRole("tab", { name: /^화면/ })).toBeVisible();
  await settingsOpened(page);
  const broker = settings.getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await broker.count()) > 0) await broker.click();
}

export const themeToggleButton = (page: Page) => page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /모드로 바꾸기$/ });

export const newAccountButton = (scope: Page | Locator, name: RegExp = /^키움증권/) => scope.getByRole("group", { name: "증권사", exact: true }).getByRole("button", { name });

export async function openKeyStartFromMenu(page: Page): Promise<Locator> {
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await page.locator("[data-phone-pane='me']").getByRole("button", { name: "키 등록 시작" }).click();
    await expect(settings.getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
    return settings;
  }
  await accountMenuButton(page).click();
  await accountPopover(page).getByRole("button", { name: "키 등록 시작" }).click();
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
