import type { Locator, Page } from "@playwright/test";

export async function openLineStyle(page: Page, card: Locator, line: string, parts = "색·굵기·모양"): Promise<Locator> {
  await card.getByRole("button", { name: `${line} ${parts}`, exact: true }).click();
  return page.getByRole("dialog", { name: `${line} ${parts}`, exact: true });
}
