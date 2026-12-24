import type { Page } from "@playwright/test";
import { PUBLIC_SESSION, test as openingTest, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { captureOpening, ETF, expectPriceCells, hubExpected, hubTrade, openOpening, type OpeningOptions } from "./fixtures/krx-only-opening";
import { expect, test as base } from "./harness";
import { PHONE } from "./phone";

const heatmapTest = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

const subscribed = (hub: FakeFeedHub, channel: "quote" | "expected", symbol: string): boolean =>
  hub.messages().some((message) => message.type === "subscribe" && message.channel === channel && message.symbol === symbol);

const KEYLESS: OpeningOptions = { keyless: true, collected: true, nxtEnabled: true };
const LAST = { price: 35_400, change: "+400", changeRate: "+1.14%" };
const LAST_CELLS = { price: "35,400", change: LAST.change, changeRate: LAST.changeRate };
const EXPECTED_CELLS = { price: "35,700*", change: "+700", changeRate: "+2.00%" };
const TRADED_CELLS = { price: "35,650", change: "+650", changeRate: "+1.86%" };

openingTest.describe("키 없는 사용자의 장 시작 동시호가", () => {
  openingTest.use({ clockStart: tradingStamp("08:55:00") });

  openingTest("08:55 허브 예상체결가가 관심종목 줄을 바꾸고 09:00 뒤에도 유지하다가 첫 체결에 체결가로 돌아온다", async ({ page, scenario, kiwoom, hub }) => {
    hubTrade(hub, ETF, { atMs: tradingMs("08:49:59"), price: LAST.price, previousClose: 35_000 });
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...KEYLESS, lastTradeMs: tradingMs("08:49:59") });
    await expectPriceCells(app, LAST_CELLS);
    hubExpected(hub, ETF, tradingMs("08:55:01"), 35_700, 35_000);
    await expectPriceCells(app, EXPECTED_CELLS);
    await captureOpening(app, "hub-keyless-watchlist-0855");
    await page.clock.fastForward(tradingMs("09:00:10") - scenario.now);
    await expect(app.book).not.toContainText("장전동시");
    await expectPriceCells(app, EXPECTED_CELLS);
    hubTrade(hub, ETF, { atMs: tradingMs("09:00:20"), price: 35_650, previousClose: 35_000 });
    await expectPriceCells(app, TRADED_CELLS);
  });

  openingTest("08:59:58 허브 예상체결가는 새 시세가 없으면 15:20 장 마감 동시호가 시작에 마지막 체결가로 돌아온다", async ({ page, scenario, kiwoom, hub }) => {
    hubTrade(hub, ETF, { atMs: tradingMs("08:49:59"), price: LAST.price, previousClose: 35_000 });
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...KEYLESS, lastTradeMs: tradingMs("08:49:59") });
    await expect.poll(() => subscribed(hub, "expected", ETF)).toBe(true);
    hubExpected(hub, ETF, tradingMs("08:59:58"), 35_700, 35_000);
    await expectPriceCells(app, EXPECTED_CELLS);
    await page.clock.fastForward(tradingMs("15:20:01") - scenario.now);
    await expectPriceCells(app, LAST_CELLS);
  });

  openingTest("앱 전체 거래소가 NXT이면 허브의 KRX 예상체결가가 현재가를 바꾸지 않는다", async ({ page, scenario, kiwoom, hub }) => {
    hubTrade(hub, ETF, { atMs: tradingMs("08:49:59"), price: LAST.price, previousClose: 35_000, venue: "nxt" });
    hubExpected(hub, ETF, tradingMs("08:55:01"), 35_700, 35_000);
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...KEYLESS, venue: "nxt", lastTradeMs: tradingMs("08:49:59") });
    await expectPriceCells(app, LAST_CELLS);
    hubExpected(hub, ETF, tradingMs("08:55:02"), 35_800, 35_000);
    hubTrade(hub, ETF, { atMs: tradingMs("08:55:03"), price: 35_450, previousClose: 35_000, venue: "nxt" });
    await expectPriceCells(app, { price: "35,450", change: "+450", changeRate: "+1.29%" });
  });
});

openingTest.describe("키 없는 사용자의 장 마감 동시호가", () => {
  openingTest.use({ clockStart: tradingStamp("15:25:00") });

  openingTest("15:25 허브 예상체결가로 바뀌었다가 15:30:12 종가 체결에 체결가로 돌아온다", async ({ page, scenario, kiwoom, hub }) => {
    hubTrade(hub, ETF, { atMs: tradingMs("15:19:59"), price: LAST.price, previousClose: 35_000 });
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...KEYLESS, lastTradeMs: tradingMs("15:19:59") });
    await expect.poll(() => subscribed(hub, "expected", ETF)).toBe(true);
    hubExpected(hub, ETF, tradingMs("15:25:01"), 35_700, 35_000);
    await expectPriceCells(app, EXPECTED_CELLS);
    await page.clock.fastForward(tradingMs("15:30:10") - scenario.now);
    await expectPriceCells(app, EXPECTED_CELLS);
    hubTrade(hub, ETF, { atMs: tradingMs("15:30:12"), price: 35_650, previousClose: 35_000 });
    await expectPriceCells(app, TRADED_CELLS);
  });
});

const HEAT = "000660";
const DAY_BEFORE_AFTER_MARKET = tradingMs("19:50:00") - 86_400_000;
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tile = (page: Page) => main(page).locator(`.hm-tile[data-code="${HEAT}"]`);

async function openHeatmap(page: Page, scenario: Parameters<typeof seedHeatmapThemes>[0], hub: FakeFeedHub, path: string): Promise<void> {
  scenario.publicMode.enable(PUBLIC_SESSION);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    return { body: symbols.map((symbol) => ({ symbol, price: 99_500, change: -500, changeRate: -0.5, volume: 2_500_000, tradedMillionWon: 200_000, t: DAY_BEFORE_AFTER_MARKET / 1000, source: "polled", venue: "combined" })) };
  });
  hubTrade(hub, HEAT, { atMs: DAY_BEFORE_AFTER_MARKET, price: 99_500, previousClose: 100_000 });
  await page.goto(path);
  await expect.poll(() => subscribed(hub, "expected", HEAT)).toBe(true);
}

const announceExpected = (hub: FakeFeedHub): void => hubExpected(hub, HEAT, tradingMs("08:55:01"), 101_970, 99_000);
const announceFirstTrade = (hub: FakeFeedHub): void => hubTrade(hub, HEAT, { atMs: tradingMs("09:00:20"), price: 100_980, previousClose: 99_000 });

async function expectTileRate(page: Page, rate: string, expected: boolean): Promise<void> {
  await expect(tile(page)).toHaveAccessibleName(expected ? `SK하이닉스 ${rate} 예상체결` : `SK하이닉스 ${rate}`);
  await expect(tile(page).locator(".hm-tile-rate")).toHaveText(expected ? `${rate}*` : rate);
}

heatmapTest.describe("키 없는 사용자의 히트맵", () => {
  heatmapTest.use({ clockStart: tradingStamp("08:55:00") });

  heatmapTest("PC 타일과 한 줄 표시가 허브 예상체결가와 *로 바뀌고 첫 체결에 돌아온다", async ({ page, scenario, hub }) => {
    await openHeatmap(page, scenario, hub, "/heatmap?view=board&size=equal&order=custom&zoom=chips");
    await expectTileRate(page, "−0.50%", false);
    announceExpected(hub);
    await expectTileRate(page, "+3.00%", true);
    await tile(page).hover();
    const card = page.getByRole("group", { name: "가리킨 종목" });
    await expect(card).toContainText("101,970*");
    await captureOpening({ page }, "hub-heatmap-pc-tile");
    announceFirstTrade(hub);
    await expectTileRate(page, "+2.00%", false);
    await expect(card).toContainText("100,980");
    await expect(card).not.toContainText("*");
  });

  heatmapTest("PC 타일은 새 시세가 없으면 15:20 장 마감 동시호가 시작에 마지막 체결의 등락률로 돌아온다", async ({ page, scenario, hub }) => {
    await page.clock.install({ time: scenario.now });
    await openHeatmap(page, scenario, hub, "/heatmap?view=board&size=equal&order=custom&zoom=chips");
    await expectTileRate(page, "−0.50%", false);
    announceExpected(hub);
    await expectTileRate(page, "+3.00%", true);
    await page.clock.fastForward(tradingMs("15:20:01") - scenario.now);
    await expectTileRate(page, "−0.50%", false);
  });

  heatmapTest("PC 리스트 줄이 허브 예상체결가와 *로 바뀌고 첫 체결에 돌아온다", async ({ page, scenario, hub }) => {
    await openHeatmap(page, scenario, hub, "/heatmap?view=list&zoom=chips");
    const row = main(page).locator(`.hm-list-row[data-code="${HEAT}"]`);
    await expect(row).toHaveAccessibleName("SK하이닉스 99,500 −0.50%");
    announceExpected(hub);
    await expect(row).toHaveAccessibleName("SK하이닉스 101,970 +3.00% 예상체결");
    await expect(row.locator(".hm-list-rate")).toHaveText("+3.00%*");
    await expect(row.locator(".hm-list-price")).toHaveText("101,970*");
    await captureOpening({ page }, "hub-heatmap-pc-list");
    announceFirstTrade(hub);
    await expect(row).toHaveAccessibleName("SK하이닉스 100,980 +2.00%");
    await expect(row).not.toContainText("*");
  });
});

heatmapTest.describe("홈에서 예상체결가를 받은 관심종목을 히트맵 테마에 더하면", () => {
  heatmapTest.use({ clockStart: tradingStamp("08:55:00") });

  heatmapTest("보드를 다시 받기 전에도 테마 요약이 마지막 체결로 센다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["005930"] }] });
    scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [HEAT] }] });
    hubTrade(hub, HEAT, { atMs: DAY_BEFORE_AFTER_MARKET, price: 99_000, previousClose: 100_000 });
    announceExpected(hub);
    await page.goto("/chart");
    await expect(page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${HEAT}"] [data-cell="price"]`)).toHaveText("101,970*");

    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "히트맵", exact: true }).click();
    await main(page).getByRole("tab", { name: "리스트" }).click();
    const chips = main(page).getByRole("region", { name: "반도체 목록" });
    await expect(chips.getByLabel("상승 1 · 하락 0")).toBeVisible();

    await page.route((url) => url.pathname === "/api/heatmap/board", () => {});
    await chips.getByRole("button", { name: "반도체 종목 추가" }).click();
    await chips.getByRole("searchbox", { name: "반도체 종목 검색" }).fill("SK하이닉스");
    await chips.getByRole("button", { name: /SK하이닉스/ }).click();
    await expect(chips.locator(".hm-list-row")).toHaveCount(2);
    await captureOpening({ page }, "hub-heatmap-edit-stale-trade");
    await expect(chips.getByLabel("상승 1 · 하락 1")).toBeVisible();
    await expect(chips.locator(".hm-theme-rate")).toHaveText("+1.32%");
  });
});

heatmapTest.describe("키 없는 사용자의 휴대폰 히트맵", () => {
  heatmapTest.use({ ...PHONE, clockStart: tradingStamp("08:55:00") });

  heatmapTest("휴대폰 지도 타일이 허브 예상체결가와 *로 바뀌고 첫 체결에 돌아온다", async ({ page, scenario, hub }) => {
    await openHeatmap(page, scenario, hub, "/heatmap?view=board&size=equal&order=custom&zoom=chips");
    await expectTileRate(page, "−0.50%", false);
    announceExpected(hub);
    await expectTileRate(page, "+3.00%", true);
    await captureOpening({ page }, "hub-heatmap-phone-map");
    announceFirstTrade(hub);
    await expectTileRate(page, "+2.00%", false);
  });

  heatmapTest("휴대폰 리스트 줄이 허브 예상체결가와 *로 바뀌고 첫 체결에 돌아온다", async ({ page, scenario, hub }) => {
    await openHeatmap(page, scenario, hub, "/heatmap?view=list&zoom=chips");
    const row = main(page).locator(`.hm-list-phone-row[data-code="${HEAT}"] .phone-stock-row`);
    await expect(row.locator(".phone-stock-row-price")).toHaveText("99,500");
    announceExpected(hub);
    await expect(row.locator(".phone-stock-row-price")).toHaveText("101,970* 예상체결");
    await expect(row.locator(".phone-stock-row-rate")).toContainText("+3.00%");
    await captureOpening({ page }, "hub-heatmap-phone-list");
    announceFirstTrade(hub);
    await expect(row.locator(".phone-stock-row-price")).toHaveText("100,980");
    await expect(row.locator(".phone-stock-row-rate")).toContainText("+2.00%");
  });
});
