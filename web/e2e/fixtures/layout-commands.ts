import type { Page } from "@playwright/test";
import { expect } from "../harness";

export async function runCommand(page: Page, label: string) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "종목·지표·명령 찾기", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox").fill(`> ${label}`);
  await dialog.getByRole("option", { name: new RegExp(`^${label}`) }).click();
  await expect(dialog).toBeHidden();
}

export const overlapCount = (page: Page) => page.locator("[data-canvas-window]").evaluateAll((windows) => {
  const boxes = windows.map((window) => window.getBoundingClientRect());
  return boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5)).length;
});

export async function expectNothingToUndo(page: Page) {
  const notice = page.getByRole("status").filter({ hasText: "되돌릴 배치 변경이 없습니다" });
  await expect(notice).toHaveCount(0);
  await runCommand(page, "배치 되돌리기");
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "알림 닫기" }).click();
  await expect(notice).toHaveCount(0);
}
