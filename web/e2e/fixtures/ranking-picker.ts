import { expect, type Page } from "@playwright/test";

export const rankingPick = (page: Page) => page.getByRole("button", { name: /^순위 고르기: / });
export const rankingPicker = (page: Page) => page.getByRole("dialog", { name: "순위 고르기" });
export const rankingChoices = (page: Page, label: string) => rankingPicker(page).getByRole("radiogroup", { name: `순위 ${label}`, exact: true });
export const rankingChoice = (page: Page, label: string, text: string) => rankingChoices(page, label).getByRole("radio", { name: text, exact: true });

export async function openRankingPicker(page: Page) {
  if (!(await rankingPicker(page).isVisible())) await rankingPick(page).click();
  await expect(rankingPicker(page)).toBeVisible();
}

export async function closeRankingPicker(page: Page) {
  if (await rankingPicker(page).isVisible()) await page.keyboard.press("Escape");
  await expect(rankingPicker(page)).toHaveCount(0);
}

export async function pickRankingKind(page: Page, name: string) {
  await openRankingPicker(page);
  await rankingChoice(page, "종류", name).click();
  await expect(rankingPick(page)).toHaveAccessibleName(`순위 고르기: ${name}`);
  await closeRankingPicker(page);
}
