import { expect, type Locator, type Page } from "@playwright/test";

const REACT_SUSPENSE_REVEAL_STEP_MS = 100;

export async function expectFreshnessTone(page: Page, freshness: Locator, tone: "ok" | "closed") {
  await expect(async () => {
    await page.clock.runFor(REACT_SUSPENSE_REVEAL_STEP_MS);
    await expect(freshness).toHaveAttribute("data-tone", tone, { timeout: 500 });
  }).toPass();
}

export const main = (page: Page) => page.getByRole("main", { name: "홈", exact: true });
export const phoneMain = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
export const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });
export const section = (page: Page, id: string) => main(page).locator(`[data-section="${id}"]`);
export const marketCol = (page: Page, col: "kospi" | "kosdaq" | "futures") =>
  section(page, "top").locator(`article.mk-mcol[data-market-col="${col}"]`);

export const lineEnd = (col: Locator, line: string) => col.locator(`.mk-line-ends li[data-line="${line}"] b`);

export const periodPick = (page: Page, sectionId: "top" | "turnoverCredit" = "top") => section(page, sectionId).locator(".mk-period-pick");
export const periodGroup = (page: Page) => periodPick(page).getByRole("group", { name: "기간" });
export const unitGroup = (page: Page) => periodPick(page).getByRole("group", { name: "단위" });

export const detailButton = (page: Page, line: string) => page.getByTestId("institution-detail").locator(`button.iv-detail[data-line="${line}"]`);
export const detailAmount = (page: Page, market: "kospi" | "kosdaq", line: string) => detailButton(page, line).locator(`.iv-detail-amount[data-market="${market}"]`);

export const leaderRows = (page: Page) => page.getByTestId("net-leaders").locator("button.iv-leader");
export const rotationMap = (page: Page) => section(page, "sectors").getByTestId("rotation-map");
export const featuredPick = (page: Page, name: RegExp) => section(page, "breadth").getByRole("group", { name: "특징 종목 고르기" }).getByRole("button", { name });
export const featuredRows = (page: Page) => section(page, "breadth").getByTestId("featured").locator("button.wl-stock");

export const viewButton = (page: Page, view: string) => main(page).getByRole("navigation", { name: "보기" }).getByRole("button", { name: view, exact: true });

export async function openView(page: Page, view: string) {
  await viewButton(page, view).click();
}

export async function unfold(page: Page, id: "disclosures" | "turnoverCredit") {
  const toggle = section(page, id).getByRole("button", { name: /(접기|펼치기)$/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

const TURNOVER_CREDIT_CARDS: ReadonlySet<string> = new Set(["거래대금 추이", "신용융자 잔고"]);

export async function revealCard(page: Page, name: string) {
  if (TURNOVER_CREDIT_CARDS.has(name)) await unfold(page, "turnoverCredit");
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}
