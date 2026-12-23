import { expect, type Locator, type Page } from "@playwright/test";
import type { MarketSectionId } from "../../src/features/market-page/marketSections";

export const homeSection = (home: Locator, id: MarketSectionId) => home.locator(`[data-section="${id}"]`);

export async function openHome(page: Page): Promise<Locator> {
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(homeSection(home, "river")).toContainText("2,650.12");
  return home;
}

export const pageFitsWidth = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const stage = document.querySelector(".page-stage")!;
    return document.documentElement.scrollWidth <= document.documentElement.clientWidth && stage.scrollWidth <= stage.clientWidth;
  });
