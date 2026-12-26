import type { Page } from "@playwright/test";
import type { GlobalIndicesSnapshot } from "../src/api/generated/GlobalIndicesSnapshot";
import type { Quote } from "../src/api/generated/Quote";
import type { UsIndexFuturesSnapshot } from "../src/api/generated/UsIndexFuturesSnapshot";
import { cell, expect, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const AS_OF = 1_794_186_000;

const DOMESTIC_QUOTES: readonly Quote[] = [
  { symbol: "IDX:001", price: 2650.12, change: 22.35, changeRate: 0.85, volume: 420_000, t: AS_OF, source: "realtime", venue: null },
  { symbol: "IDX:101", price: 850.5, change: -2.56, changeRate: -0.3, volume: 810_000, t: AS_OF, source: "realtime", venue: null },
  { symbol: "IDX:201", price: 356.4, change: 0, changeRate: 0, volume: 190_000, t: AS_OF, source: "realtime", venue: null },
];

const GLOBAL_SNAPSHOT: GlobalIndicesSnapshot = {
  updatedAt: AS_OF,
  items: [
    { id: "usd_krw", price: 1385.5, change: 4.2, changeRate: 0.3, asOf: AS_OF },
    { id: "nasdaq", price: 19450.25, change: 215.4, changeRate: 1.12, asOf: AS_OF },
    { id: "sp500", price: 6012.8, change: -18.3, changeRate: -0.3, asOf: AS_OF },
    { id: "dow", price: 43800.0, change: 0, changeRate: 0, asOf: AS_OF },
    { id: "sox", price: 5120.4, change: 95.1, changeRate: 1.89, asOf: AS_OF },
    { id: "russell2000", price: 2340.15, change: -12.5, changeRate: -0.53, asOf: AS_OF },
    { id: "vix", price: 15.2, change: -0.8, changeRate: -5.0, asOf: AS_OF },
  ],
};

const FUTURES_SNAPSHOT: UsIndexFuturesSnapshot = {
  updatedAt: AS_OF - 600,
  items: [
    { id: "nasdaq100", price: 28122, change: 3.75, changeRate: 0.0133, asOf: AS_OF - 600 },
    { id: "sp500", price: 7370.25, change: -1.75, changeRate: -0.0237, asOf: AS_OF - 600 },
    { id: "dow", price: 49972, change: -31, changeRate: -0.062, asOf: AS_OF - 600 },
    { id: "russell2000", price: 2705.2, change: -2.2, changeRate: -0.0813, asOf: AS_OF - 600 },
  ],
};

const FUTURES_PRIORITY_SETS: readonly (readonly string[])[] = [
  ["nasdaq100_futures", "sp500_futures", "dow_futures", "russell2000_futures"],
  ["nasdaq100_futures", "sp500_futures", "dow_futures"],
  ["nasdaq100_futures", "sp500_futures"],
  ["nasdaq100_futures"],
];

const DOMESTIC_PRIORITY_SETS: readonly (readonly string[])[] = [
  ["kospi", "kosdaq", "kospi200", "usd_krw"],
  ["kospi", "kosdaq", "kospi200"],
  ["kospi", "kosdaq"],
];

const US_PRIORITY_SETS: readonly (readonly string[])[] = [
  ["nasdaq", "sp500", "dow", "sox", "russell2000", "vix"],
  ["nasdaq", "sp500", "dow", "sox", "russell2000"],
  ["nasdaq", "sp500", "dow", "sox"],
  ["nasdaq", "sp500", "sox"],
  ["nasdaq", "sp500"],
  ["nasdaq"],
];

function seedTickerData(scenario: Scenario) {
  scenario.reply("/api/market-overview/global-indices", { body: GLOBAL_SNAPSHOT });
  scenario.reply("/api/market-overview/us-index-futures", { body: FUTURES_SNAPSHOT });
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = new Set((new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean));
      return { body: DOMESTIC_QUOTES.filter((quote) => requested.has(quote.symbol)) };
    },
  );
}

const HOLIDAY_FUTURES_AS_OF = 1_798_136_099;
const HOLIDAY_SPOT_AS_OF = 1_798_137_666;

const HOLIDAY_GLOBAL_SNAPSHOT: GlobalIndicesSnapshot = {
  updatedAt: HOLIDAY_SPOT_AS_OF,
  items: [
    { id: "usd_krw", price: 1385.5, change: 4.2, changeRate: 0.3, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "nasdaq", price: 25187.15, change: 157.69, changeRate: 0.63, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "sp500", price: 7430.93, change: 52.37, changeRate: 0.71, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "dow", price: 50539.15, change: 430.69, changeRate: 0.86, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "sox", price: 9743.25, change: -88.47, changeRate: -0.9, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "russell2000", price: 2701.4, change: 12.64, changeRate: 0.47, asOf: HOLIDAY_SPOT_AS_OF },
    { id: "vix", price: 14.82, change: -0.86, changeRate: -5.48, asOf: HOLIDAY_SPOT_AS_OF },
  ],
};

const HOLIDAY_FUTURES_SNAPSHOT: UsIndexFuturesSnapshot = {
  updatedAt: HOLIDAY_FUTURES_AS_OF,
  items: [
    { id: "nasdaq100", price: 28272.5, change: 130, changeRate: 0.4619, asOf: HOLIDAY_FUTURES_AS_OF },
    { id: "sp500", price: 7494.25, change: 52.81, changeRate: 0.71, asOf: HOLIDAY_FUTURES_AS_OF },
    { id: "dow", price: 50880, change: 393.67, changeRate: 0.78, asOf: HOLIDAY_FUTURES_AS_OF },
    { id: "russell2000", price: 2719.5, change: 10.29, changeRate: 0.38, asOf: HOLIDAY_FUTURES_AS_OF },
  ],
};

const tickerOf = (page: Page) => page.getByTestId("status-index-ticker");
const statusBarOf = (page: Page) => page.locator("footer.status-bar");
const visibleItemIds = (page: Page) =>
  tickerOf(page)
    .locator("[data-ticker-item]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ticker-item") ?? ""));

async function assertSingleLineStatusBar(page: Page) {
  const metrics = await statusBarOf(page).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      height: Math.round(rect.height),
      scrollHeight: node.scrollHeight,
      overflowX: node.scrollWidth - node.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(metrics.height).toBe(24);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(24);
  expect(metrics.overflowX).toBeLessThanOrEqual(1);
  expect(metrics.pageOverflowX).toBeLessThanOrEqual(0);
}

test("하단 지수 티커는 국내·미국·미국 선물을 8초마다 돌려 보이고 호버 시 멈추며 1440 캡처를 남긴다", async ({ page, scenario }) => {
  seedTickerData(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const ticker = tickerOf(page);
  await expect(ticker).toHaveAttribute("data-group", "domestic");
  await expect(ticker).toContainText("코스피");
  await expect(ticker).toContainText("2,650.12");
  await expect(ticker).toContainText("원/달러");
  await assertSingleLineStatusBar(page);
  await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-domestic-1440.png" });

  await page.clock.fastForward(8000);
  await expect(ticker).toHaveAttribute("data-group", "us");
  await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
  await expect(ticker).toContainText("나스닥");
  await expect(ticker).toContainText("19,450.25");
  await assertSingleLineStatusBar(page);
  await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-us-1440.png" });

  await ticker.hover();
  await page.clock.fastForward(8000);
  await expect(ticker).toHaveAttribute("data-group", "us");

  await page.mouse.move(0, 0);
  await page.clock.fastForward(8000);
  await expect(ticker).toHaveAttribute("data-group", "futures");
  await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
  await expect(ticker).toContainText("미국 선물");
  await expect(ticker).toContainText("나스닥100");
  await expect(ticker).toContainText("28,122.00");
  await expect(ticker).toContainText("10분 지연");
  await assertSingleLineStatusBar(page);
  await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-futures-1440.png" });

  await page.clock.fastForward(8000);
  await expect(ticker).toHaveAttribute("data-group", "domestic");
  await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
});

test("움직임 줄이기 설정에서는 슬라이드 전환 레이어 없이 바로 전환한다", async ({ page, scenario }) => {
  seedTickerData(scenario);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const ticker = tickerOf(page);
  await expect(ticker).toHaveAttribute("data-group", "domestic");
  await page.clock.fastForward(8000);
  await expect(ticker).toHaveAttribute("data-group", "us");
  await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
  await expect(ticker.locator(".status-ticker-enter")).toHaveCount(0);
});

test.describe("휴장일", () => {
  test.use({ clockStart: "20261226132000" });

  test("휴장 중에도 미국 현물과 미국 선물의 마지막 거래일 값과 마감일을 보이고 1440 캡처를 남긴다", async ({ page, scenario }) => {
    seedTickerData(scenario);
    scenario.reply("/api/market-overview/global-indices", { body: HOLIDAY_GLOBAL_SNAPSHOT });
    scenario.reply("/api/market-overview/us-index-futures", { body: HOLIDAY_FUTURES_SNAPSHOT });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install({ time: scenario.now });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const ticker = tickerOf(page);
    await expect(ticker).toContainText("2,650.12");
    await page.clock.fastForward(8000);
    await expect(ticker).toHaveAttribute("data-group", "us");
    await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
    await ticker.hover();
    await expect(ticker).toContainText("25,187.15");
    await expect(ticker).toContainText("+0.63%");
    await expect(ticker).toContainText("12월 24일 마감");
    await expect(ticker).not.toContainText("15분 지연");
    await assertSingleLineStatusBar(page);
    await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-us-closed-1440.png" });

    await page.mouse.move(0, 0);
    await page.clock.fastForward(8000);
    await expect(ticker).toHaveAttribute("data-group", "futures");
    await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
    await expect(ticker).toContainText("미국 선물");
    await expect(ticker).toContainText("28,272.50");
    await expect(ticker).toContainText("+0.46%");
    await expect(ticker).toContainText("12월 24일 마감");
    await expect(ticker).not.toContainText("10분 지연");
    await assertSingleLineStatusBar(page);
    await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-futures-closed-1440.png" });
  });
});

for (const width of [1440, 1280, 1024]) {
  test(`너비 ${width}에서 지수 티커는 우선순위에 따라 항목을 숨기고 상태 줄은 24px 한 줄을 유지한다`, async ({ page, scenario }) => {
    seedTickerData(scenario);
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install({ time: scenario.now });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const ticker = tickerOf(page);
    await expect(ticker).toHaveAttribute("data-group", "domestic");
    await expect(ticker).toContainText("2,650.12");
    await assertSingleLineStatusBar(page);

    const domesticIds = await visibleItemIds(page);
    expect(DOMESTIC_PRIORITY_SETS).toContainEqual(domesticIds);
    expect(domesticIds).toContain("kospi");
    expect(domesticIds).toContain("kosdaq");

    await page.clock.fastForward(8000);
    await expect(ticker).toHaveAttribute("data-group", "us");
    await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
    await assertSingleLineStatusBar(page);

    const usIds = await visibleItemIds(page);
    expect(US_PRIORITY_SETS).toContainEqual(usIds);
    expect(usIds).toContain("nasdaq");
    await statusBarOf(page).screenshot({ path: `../target/ux-screens/status-ticker-${width}.png` });

    await page.clock.fastForward(8000);
    await expect(ticker).toHaveAttribute("data-group", "futures");
    await expect(ticker.locator(".status-ticker-exit")).toHaveCount(0);
    await assertSingleLineStatusBar(page);
    await expect(ticker).toContainText("10분 지연");
    const futuresIds = await visibleItemIds(page);
    expect(FUTURES_PRIORITY_SETS).toContainEqual(futuresIds);
    await statusBarOf(page).screenshot({ path: `../target/ux-screens/status-ticker-futures-${width}.png` });
  });
}

const rightOf = async (locator: ReturnType<Page["locator"]>) => {
  const box = (await locator.boundingBox())!;
  return box.x + box.width;
};
const leftOf = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!.x;

test("지수 티커는 옆 막대와 열린 사이드 시트 아래로 들어가지 않고 overlay에서는 0px로 돌아온다", async ({ page, scenario }) => {
  seedTickerData(scenario);
  scenario.reply("/v1/community/posts", { body: { notices: [], posts: [], total: 0, hasMore: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(tickerOf(page)).toContainText("2,650.12");

  const railPaddingRight = await statusBarOf(page).evaluate((node) => parseFloat(getComputedStyle(node).paddingRight));
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  expect(await rightOf(tickerOf(page))).toBeLessThanOrEqual(await leftOf(rail));

  await rail.getByRole("button", { name: "소식" }).click();
  const newsPanel = page.getByRole("complementary", { name: "소식 판" });
  await expect(newsPanel).toBeVisible();
  await expect(newsPanel).toHaveAttribute("data-sheet-mode", "push");
  await expect.poll(async () => (await rightOf(tickerOf(page))) - (await leftOf(newsPanel))).toBeLessThanOrEqual(0);
  await assertSingleLineStatusBar(page);

  await rail.getByRole("button", { name: "게시판" }).click();
  const boardPanel = page.getByRole("complementary", { name: "게시판 판" });
  await expect(boardPanel).toBeVisible();
  await expect(boardPanel).toHaveAttribute("data-sheet-mode", "push");
  await expect(boardPanel).toHaveAttribute("data-sheet-preset", "half");
  await expect.poll(async () => (await rightOf(tickerOf(page))) - (await leftOf(boardPanel))).toBeLessThanOrEqual(0);
  await assertSingleLineStatusBar(page);
  await statusBarOf(page).screenshot({ path: "../target/ux-screens/status-ticker-comm-open-1440.png" });

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(boardPanel).toHaveAttribute("data-sheet-mode", "overlay");
  await expect.poll(() => statusBarOf(page).evaluate((node) => node.style.getPropertyValue("--status-comm"))).toBe("0px");
  await expect.poll(() => statusBarOf(page).evaluate((node) => parseFloat(getComputedStyle(node).paddingRight))).toBe(railPaddingRight);
  await expect.poll(async () => (await rightOf(tickerOf(page))) - (await leftOf(rail))).toBeLessThanOrEqual(0);
  await assertSingleLineStatusBar(page);
});

test("비작업 페이지에서도 상태 줄에 data-rail이 설정되고 지수 티커가 옆 막대 왼쪽에서 끝난다", async ({ page, scenario }) => {
  seedTickerData(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install({ time: scenario.now });

  for (const [path, mainName] of [["/heatmap", "히트맵"], ["/board", "게시판"]] as const) {
    await page.goto(path);
    await expect(page.getByRole("main", { name: mainName, exact: true })).toBeVisible();
    await expect(tickerOf(page)).toContainText("2,650.12");

    const rail = page.getByRole("navigation", { name: "옆 막대" });
    await expect(rail).toBeVisible();
    await expect(statusBarOf(page)).toHaveAttribute("data-rail", "");
    expect(await rightOf(tickerOf(page))).toBeLessThanOrEqual(await leftOf(rail));
    await assertSingleLineStatusBar(page);
  }
});
