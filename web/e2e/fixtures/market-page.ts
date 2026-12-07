import type { Page } from "@playwright/test";

export const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
export const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });

export async function revealCard(page: Page, name: string) {
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}

export const sectorTile = (page: Page, name: string) =>
  card(page, "업종 지도").getByRole("group", { name: "업종 지도" }).getByRole("button", { name: new RegExp(`^${name}`) });
