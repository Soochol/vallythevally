import { selectMinute } from "./select-option";
import type { Locator, Page } from "@playwright/test";
import { activateWindow, cell, chartOf, expect, pickDesktopVenue, type VenueName } from "./harness";
import { openSystemSettings } from "./system-menu";

export const panel = (page: Page) => page.getByRole("complementary", { name: "스크리너" });
export const updateBand = (page: Page) => panel(page).getByLabel("업데이트", { exact: true });
export const systemSettingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
export const storageSection = (page: Page) => systemSettingsDialog(page).getByRole("region", { name: "KRX 일봉 저장소", exact: true });
export const runButton = (page: Page) => panel(page).getByRole("button", { name: /^(실행|실행 중|중지)$/ }).and(page.locator(":not([role=dialog] *)"));
export const results = (page: Page) => panel(page).getByRole("region", { name: "결과" });
export const excludedLine = (page: Page) => results(page).getByText(/^대상 \d+종목 · 빠짐: /);
export const rows = (page: Page) => results(page).locator("tr[data-code], tr[data-row]");
export const rowOf = (page: Page, code: string) => results(page).locator(`tr[data-code="${code}"], tr[data-row="${code}"]`);
export const editor = (page: Page, title: string) => page.getByRole("region", { name: "조건식 편집", exact: true }).or(page.getByRole("dialog", { name: title }));
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
export const pickVenue = (page: Page, venue: VenueName) => pickDesktopVenue(page, venue);
export const pickPeriod = (page: Page, period: string) => /^\d+분$/.test(period) ? selectMinute(toolbar(page).getByRole("button", { name: "분봉" }), { label: period }) : toolbar(page).getByRole("group", { name: "봉 주기" }).getByRole("button", { name: period, exact: true }).click();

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
  await openResultDetails(page);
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

export async function openResultDetails(page: Page) {
  const info = results(page).getByRole("button", { name: "수집 시각과 제외 내역", exact: true });
  if (await info.count() && await info.getAttribute("aria-expanded") !== "true") await info.click();
}

export const screenChooser = (page: Page) => panel(page).getByRole("button", { name: "조건식 고르기", exact: true }).or(panel(page).getByRole("button", { name: /^조건식: / }));
