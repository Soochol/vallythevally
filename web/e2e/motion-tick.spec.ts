import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { type Scenario, expect, pollSaved, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const row = (page: Page) => page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"]');
const priceCell = (page: Page) => row(page).locator('[data-cell="price"]');
const quote = (price: number, change: number, changeRate: number): Quote => ({ symbol: "005930", price, change, changeRate, volume: 1_300_000, t: 1794186000, source: "realtime", venue: "combined" });

type Skewed = { perfSkew: number };

const skewPerformanceNow = (page: Page) =>
  page.addInitScript(() => {
    const real = performance.now.bind(performance);
    (window as unknown as Skewed).perfSkew = 0;
    performance.now = () => real() + (window as unknown as Skewed).perfSkew;
  });

const setSkew = (page: Page, ms: number) => page.evaluate((value) => { (window as unknown as Skewed).perfSkew = value; }, ms);

async function openWatchlist(page: Page, scenario: Scenario) {
  await skewPerformanceNow(page);
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => i === 0 ? { ...list, symbols: ["005930"] } : list), revision: current.revision + 1 });
  scenario.reply("/api/quotes", { body: [quote(50_000, 1000, 2.04)] });
  await page.goto("/chart?symbol=005930");
  await expect(row(page).locator("[data-main]")).toHaveAccessibleName("삼성전자 50,000 +1,000 +2.04%");
  await pollSaved(() => scenario.live.subscriptions().some((value) => value.symbol === "005930")).toBe(true);
}

test("오르는 종목이 한 번 더 올라도 칸 깜빡임이 다시 붙는다", async ({ page, scenario }) => {
  await openWatchlist(page, scenario);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(50_100, 1100, 2.25)] });
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  const firstTurn = await priceCell(page).getAttribute("data-flash-turn");
  await setSkew(page, 10_000);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(50_200, 1200, 2.45)] });
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  await expect(priceCell(page)).not.toHaveAttribute("data-flash-turn", firstTurn!);
});

test("250ms 안에 다시 바뀌면 깜빡임을 다시 재생하지 않는다", async ({ page, scenario }) => {
  await openWatchlist(page, scenario);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(50_100, 1100, 2.25)] });
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  const turn = await priceCell(page).getAttribute("data-flash-turn");
  await setSkew(page, -10_000);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(49_900, 900, 1.84)] });
  await expect(row(page).locator("[data-main]")).toHaveAccessibleName("삼성전자 49,900 +900 +1.84%");
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  await expect(priceCell(page)).toHaveAttribute("data-flash-turn", turn!);
});

test("움직임 줄이기에서도 칸 깜빡임 표시는 남는다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWatchlist(page, scenario);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(50_100, 1100, 2.25)] });
  await expect(priceCell(page)).toHaveAttribute("data-flash", "up");
  const timing = await priceCell(page).evaluate((el) => getComputedStyle(el).animationTimingFunction);
  expect(timing).toContain("steps");
});
