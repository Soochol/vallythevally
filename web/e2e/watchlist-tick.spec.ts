import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { type Scenario, expect, fixedWait, pollSaved, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const priceCell = (page: Page) => row(page, "005930").locator('[data-cell="price"]');
const quote = (price: number, change: number, changeRate: number): Quote => ({ symbol: "005930", price, change, changeRate, volume: 1_300_000, t: 1794186000, source: "realtime", venue: "combined" });

function putWatchlist(scenario: Scenario) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => i === 0 ? { ...list, symbols: ["005930"] } : list), revision: current.revision + 1 });
  scenario.reply("/api/quotes", { body: [quote(50_000, -1000, -1.96)] });
}

test("값 바뀜 강조는 직전 값과 비교한 방향을 칸 배경 깜빡임으로 보인다", async ({ page, scenario }) => {
  putWatchlist(scenario);
  await page.goto("/chart?symbol=005930");
  const button = row(page, "005930").locator("[data-main]");
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await pollSaved(() => scenario.live.subscriptions().some((value) => value.symbol === "005930")).toBe(true);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(51_500, 500, 0.98)] });
  await expect(button).toHaveAccessibleName("삼성전자 51,500 +500 +0.98%");
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  await fixedWait(page, 300, "250ms 재생 보호 간격이 지나기");
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(49_800, -1200, -2.35)] });
  await expect(button).toHaveAccessibleName("삼성전자 49,800 −1,200 −2.35%");
  await expect(priceCell(page)).toHaveAttribute("data-flash", "down");
});

test("연속 시세 틱이 끝나면 강조가 풀리고 현재가가 비지 않는다", async ({ page, scenario }) => {
  putWatchlist(scenario);
  await page.goto("/chart?symbol=005930");
  const button = row(page, "005930").locator("[data-main]");
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await pollSaved(() => scenario.live.subscriptions().some((value) => value.symbol === "005930")).toBe(true);
  for (const next of [quote(50_200, -800, -1.57), quote(50_100, -900, -1.76), quote(50_500, -500, -0.98), quote(50_900, -100, -0.2)]) {
    scenario.live.emit({ type: "quotes", venue: "combined", quotes: [next] });
  }
  await expect(button).toHaveAccessibleName("삼성전자 50,900 −100 −0.20%");
  const priceText = priceCell(page).locator("> span");
  await expect(priceText).toContainText("50,900");
  await expect.poll(async () => priceCell(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  const style = await priceText.evaluate((el) => {
    const computed = getComputedStyle(el);
    return { color: computed.color, opacity: computed.opacity, text: el.textContent?.trim() ?? "" };
  });
  expect(style.text).toBe("50,900");
  expect(style.opacity).toBe("1");
  expect(style.color).not.toBe("rgba(0, 0, 0, 0)");
});
