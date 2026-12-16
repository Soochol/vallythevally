import { selectMinute } from "./select-option";
import type { Locator, Page } from "@playwright/test";
import { activateWindow, cell, chartOf, expect, pickDesktopVenue, type VenueName } from "./harness";
import { openSystemSettings } from "./system-menu";

export const panel = (page: Page) => page.getByRole("complementary", { name: "스크리너" });
export const updateBand = (page: Page) => panel(page).getByLabel("업데이트", { exact: true });
export const systemSettingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
export const storageSection = (page: Page) => systemSettingsDialog(page).getByRole("region", { name: "KRX 일봉 저장소", exact: true });
export const results = (page: Page) => panel(page).getByRole("region", { name: "결과" });
export const rows = (page: Page) => results(page).locator("tr[data-code], tr[data-row]");
export const rowOf = (page: Page, code: string) => results(page).locator(`tr[data-code="${code}"], tr[data-row="${code}"]`);
export const editor = (page: Page, title: string) => page.getByRole("region", { name: "조건식 편집", exact: true }).or(page.getByRole("dialog", { name: title }));
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
export const pickVenue = (page: Page, venue: VenueName) => pickDesktopVenue(page, venue);
export const pickPeriod = (page: Page, period: string) => /^\d+분$/.test(period) ? selectMinute(toolbar(page).getByRole("button", { name: "분봉" }), { label: period }) : toolbar(page).getByRole("group", { name: "봉 주기" }).getByRole("button", { name: period, exact: true }).click();

export async function sortResults(page: Page, label: string) {
  await panel(page).getByRole("button", { name: /^정렬: / }).click();
  await page.getByRole("menu", { name: "결과 정렬" }).getByRole("menuitemradio", { name: new RegExp(`^${label}\\s*(내림차순|오름차순)?$`) }).click();
}

export async function openScreener(page: Page) {
  await activateWindow(page, "스크리너");
  await expect(panel(page)).toBeVisible();
}

export async function openDataStorageSettings(page: Page) {
  await openSystemSettings(page);
  const dialog = systemSettingsDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: /^데이터 · 저장소/ }).click();
  await expect(storageSection(page)).toBeVisible();
}

export async function waitForUpdateToFinish(page: Page) {
  await expect(updateBand(page)).toBeHidden({ timeout: 60_000 });
}

export async function expectRows(page: Page, expected: readonly (readonly [code: string, name: string])[]) {
  await expect(rows(page)).toHaveCount(expected.length);
  await expect.poll(() => rows(page).evaluateAll((li) => li.map((e) => e.getAttribute("data-code") ?? e.getAttribute("data-row")))).toEqual(expected.map(([code]) => code));
  for (const [i, [, name]] of expected.entries()) {
    const row = rows(page).nth(i);
    await expect(row.locator("b")).toHaveText(name);
  }
}

export async function expectCellOn(page: Page, row: Locator, label: string) {
  await expect(cell(page)).toHaveAttribute("aria-label", `칸 1: ${label}`);
  await expect(row.getByRole("button")).toHaveAttribute("aria-current", "true");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).not.toHaveAttribute("data-bar-count", "0");
}

export const savedTo = (page: Page, path: string) => page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === path && r.ok());

export const screenChooser = (page: Page) => panel(page).getByRole("button", { name: "조건식 고르기", exact: true }).or(panel(page).getByRole("button", { name: /^조건식: / }));

export const resultSummary = (page: Page) => panel(page).locator("[data-result-summary]");

export async function rerun(page: Page) {
  await expect(results(page).or(panel(page).getByRole("alert")).first()).toBeVisible();
  await page.keyboard.press("Control+Enter");
}

export const editButton = (page: Page) => panel(page).getByRole("button", { name: /^조건 \d+개 편집$/ });
