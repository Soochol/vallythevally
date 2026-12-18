import { expect, type Locator, type Page } from "@playwright/test";

export async function expectFreshnessTone(page: Page, freshness: Locator, tone: "ok" | "closed") {
  await expect(async () => {
    await page.clock.runFor(0);
    await expect(freshness).toHaveAttribute("data-tone", tone, { timeout: 500 });
  }).toPass();
}

export const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
export const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });

const VIEW_OF_CARD: Record<string, string> = {
  "지수 · 누적 순매수": "요약",
  "누적 순매수": "수급",
  "거래대금 추이": "수급",
  "신용융자 잔고": "수급",
  "업종 지도": "업종·테마",
  "순환 지도": "업종·테마",
  "등락 종목": "등락·공시",
  "이동평균선 위 종목": "등락·공시",
  "주요 공시": "등락·공시",
};

export const viewButton = (page: Page, view: string) => main(page).getByRole("navigation", { name: "보기" }).getByRole("button", { name: view, exact: true });

export async function openView(page: Page, view: string) {
  const button = viewButton(page, view);
  if ((await button.getAttribute("aria-current")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-current", "true");
}

export async function revealCard(page: Page, name: string) {
  const view = VIEW_OF_CARD[name];
  if (view === undefined) throw new Error(`보기를 모르는 칸: ${name}`);
  await openView(page, view);
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}

export const sectorTile = (page: Page, name: string) =>
  card(page, "업종 지도").getByRole("group", { name: /업종 지도$/ }).getByRole("button", { name: new RegExp(`^${name}`) });
