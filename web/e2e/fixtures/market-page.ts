import { expect, type Locator, type Page } from "@playwright/test";

const NESTED_ZERO_DELAY_TIMER_MS = 1;

export async function expectFreshnessTone(page: Page, freshness: Locator, tone: "ok" | "closed") {
  await expect(async () => {
    await page.clock.runFor(NESTED_ZERO_DELAY_TIMER_MS);
    await expect(freshness).toHaveAttribute("data-tone", tone, { timeout: 500 });
  }).toPass();
}

export const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
export const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });
export const section = (page: Page, id: string) => main(page).locator(`[data-section="${id}"]`);
export const marketCol = (page: Page, col: "kospi" | "kosdaq" | "futures") =>
  section(page, "top").locator(`article.mk-mcol[data-market-col="${col}"]`);

export const viewButton = (page: Page, view: string) => main(page).getByRole("navigation", { name: "보기" }).getByRole("button", { name: view, exact: true });

export async function openView(page: Page, view: string) {
  await viewButton(page, view).click();
}

export async function revealCard(page: Page, name: string) {
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}

export const sectorTile = (page: Page, name: string) =>
  card(page, "업종 지도").getByRole("group", { name: /업종 지도$/ }).getByRole("button", { name: new RegExp(`^${name}`) }).first();
