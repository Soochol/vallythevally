import { toasts } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { Screen } from "../src/api/generated/Screen";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { CHART_SETTINGS, CODE, hubStreams, kstMs, marketLayout, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test } from "./fixtures/direct-app";
import type { FakeFeedHub } from "./fixtures/feed-hub";
import { type HeatmapTable, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { readyStatus, resultRows, screenerScenario } from "./fixtures/screener";
import { KEY_ONE, KEY_TWO } from "./fixtures/vault-engine";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { panel as screenerPanel, results as screenerResults, rowOf as screenerRowOf, rows as screenerRows, rerun as rerunScreener } from "./screener-page";
import { openSystemSettings } from "./system-menu";

const NON_QUOTA_CHANNELS = new Set(["index", "vi", "whales"]);

const SEEDED_SCREEN: Screen = {
  id: "seat-priority-screen",
  name: "자리 우선순위 조건식",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }],
};

const makeCodes = (prefix: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => String(prefix + index));

const priceForIndex = (index: number): number => 10_000 + index * 100;

function registerSyntheticSymbols(scenario: Scenario, codes: readonly string[], label = "종목"): void {
  const known = new Set(scenario.market.symbols.map((symbol) => symbol.code));
  for (const code of codes) {
    if (known.has(code)) continue;
    known.add(code);
    scenario.market.symbols.push({
      code,
      name: `${label}${code}`,
      kind: "common",
      market: "kospi",
      nxtEnabled: false,
    });
  }
}

function serveIndexedQuotes(scenario: Scenario, codes: readonly string[]): void {
  const prices = new Map<string, number>(codes.map((code, index) => [code, priceForIndex(index)]));
  const quotedAt = kstMs("09:59:50") / 1000;
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      const body: Quote[] = requested.map((symbol) => ({
        symbol,
        price: prices.get(symbol) ?? 70_000,
        change: 0,
        changeRate: 0,
        volume: 1_000_000,
        t: quotedAt,
        source: "polled",
        venue: "combined",
      }));
      return { body };
    },
  );
}

function activeHubStockSymbols(hub: FakeFeedHub): Set<string> {
  const symbols = new Set<string>();
  for (const stream of hubStreams(hub)) {
    const [channel, , symbol] = stream.split("|");
    if (!channel || !symbol || NON_QUOTA_CHANNELS.has(channel)) continue;
    symbols.add(symbol);
  }
  return symbols;
}

function trackMaxHubStockSymbols(hub: FakeFeedHub): { max: () => number } {
  let peak = 0;
  hub.onClientMessage = () => {
    const active = activeHubStockSymbols(hub).size;
    if (active > peak) peak = active;
  };
  return { max: () => peak };
}

const watchPanel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const watchScroller = (page: Page) => watchPanel(page).locator("[data-watch-scroller]");

async function scrollWatchToBottom(page: Page): Promise<void> {
  await watchScroller(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
}

function seedSingleColumnWatchLayout(scenario: Scenario, watchCodes: readonly string[]): void {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  scenario.documents.saveLayout({
    ...saved,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.68, h: 0.96 },
          watchlist: { x: 0.69, y: 0, w: 0.31, h: 0.96 },
        },
        order: ["cell-0", "watchlist"],
      },
    },
    revision: saved.revision + 1,
  });
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols: [...watchCodes] }],
  });
}

test("키 없는 사용자는 허브 100종목 몫 안에서 창·관심종목을 지키고 확대한 히트맵 테마부터 잘린다, 전체 히트맵과 스크리너 결과는 허브에 없다", async ({ page, context, scenario, hub }) => {
  const watchCodes = makeCodes(200_001, 80);
  const screenerCodes = makeCodes(300_001, 30);
  const heatmapCodes = makeCodes(400_001, 60);
  registerSyntheticSymbols(scenario, [...watchCodes, ...screenerCodes, ...heatmapCodes]);

  const watchGroups = Array.from({ length: 4 }, (_, index) => ({ id: `quota-${index}`, name: `할당 ${index + 1}`, symbols: watchCodes.slice(index * 20, (index + 1) * 20) }));

  const heatmapTable: HeatmapTable = Object.fromEntries(
    [CODE, ...watchCodes, ...screenerCodes, ...heatmapCodes].map((code, index) => [code, { rate: (index % 7) - 3, traded: 100_000 - index * 100 }]),
  );
  seedHeatmapThemes(scenario, heatmapTable, {
    revision: 100,
    themes: [{ id: "quota-theme", name: "할당 테마", symbols: heatmapCodes }],
  });

  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 4, rows: 1, cells: watchGroups.map((group) => [group.id]) } },
    { id: "screener", link: null, kind: "screener", screen: SEEDED_SCREEN.id },
  ];
  scenario.documents.saveLayout({
    ...saved,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.16, h: 0.96 },
          watchlist: { x: 0.17, y: 0, w: 0.58, h: 0.96 },
          screener: { x: 0.76, y: 0, w: 0.24, h: 0.96 },
        },
        order: ["cell-0", "watchlist", "screener"],
      },
    },
    revision: saved.revision + 1,
  });
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols: watchCodes, groups: watchGroups }],
  });
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  screenerScenario(scenario, {
    status: readyStatus(),
    result: resultRows(screenerCodes.map((code) => [code, `종목${code}`, "당일"] as const)),
  });

  const tracker = trackMaxHubStockSymbols(hub);
  await context.addInitScript((key) => localStorage.setItem(key, "micro"), DENSITY_STORAGE_KEY);
  await page.setViewportSize({ width: 1760, height: 1480 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(watchPanel(page).locator("[data-watch-cell]")).toHaveCount(4);

  await rerunScreener(page);
  await expect(screenerRows(page).first()).toBeVisible();

  const tabOneExpected = [CODE, ...watchCodes];
  await expect.poll(() => {
    const active = activeHubStockSymbols(hub);
    return tabOneExpected.every((code) => active.has(code));
  }).toBe(true);
  expect(hub.connections).toHaveLength(1);
  await expect(screenerResults(page)).not.toContainText("실시간 아님");

  const heatmapTab = await context.newPage();
  await heatmapTab.setViewportSize({ width: 1440, height: 900 });
  await heatmapTab.goto("/heatmap");
  const zoomTrigger = heatmapTab.getByRole("button", { name: "할당 테마 확대" });
  await expect(zoomTrigger).toBeVisible();
  expect(heatmapCodes.filter((code) => activeHubStockSymbols(hub).has(code))).toEqual([]);
  await zoomTrigger.click();

  await expect.poll(() => activeHubStockSymbols(hub).size).toBe(100);
  const active = activeHubStockSymbols(hub);
  expect(active.size).toBe(100);
  expect(tracker.max()).toBeLessThanOrEqual(100);
  for (const code of tabOneExpected) {
    expect(active.has(code)).toBe(true);
  }
  expect(screenerCodes.filter((code) => active.has(code))).toEqual([]);
  await expect(screenerRows(page).first()).not.toContainText("실시간 아님");
  const subscribedHeatmap = heatmapCodes.filter((code) => active.has(code));
  const cutHeatmap = heatmapCodes.filter((code) => !active.has(code));
  expect(subscribedHeatmap.length).toBe(100 - tabOneExpected.length);
  expect(subscribedHeatmap.length).toBeGreaterThan(0);
  expect(cutHeatmap.length).toBe(heatmapCodes.length - subscribedHeatmap.length);
  expect(hub.connections).toHaveLength(1);
});

test("키 사용자가 관심종목을 스크롤하면 소켓 재연결 없이 새 행이 즉시 초기값을 보이고, 자리가 남으면 벗어난 행의 직결 등록도 지킨다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  const watchCodes = makeCodes(210_001, 120);
  const topSymbol = watchCodes[0]!;
  const bottomSymbol = watchCodes[watchCodes.length - 1]!;
  registerSyntheticSymbols(scenario, watchCodes);
  serveIndexedQuotes(scenario, watchCodes);
  seedSingleColumnWatchLayout(scenario, watchCodes);

  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const topRow = watchPanel(page).locator(`li[data-code="${topSymbol}"]`);
  await expect(topRow).toContainText(priceForIndex(0).toLocaleString("ko-KR"));
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(topSymbol)).toBe(true);
  expect(registeredSymbols(kiwoom).has(bottomSymbol)).toBe(false);

  const socketsBefore = kiwoom.sockets.length;
  await scrollWatchToBottom(page);

  const bottomRow = watchPanel(page).locator(`li[data-code="${bottomSymbol}"]`);
  await expect(bottomRow).toBeVisible();
  await expect(bottomRow).toContainText(priceForIndex(watchCodes.length - 1).toLocaleString("ko-KR"));
  await expect.poll(() => registeredSymbols(kiwoom).has(bottomSymbol)).toBe(true);
  expect(registeredSymbols(kiwoom).has(topSymbol)).toBe(true);
  expect(kiwoom.sockets.length).toBe(socketsBefore);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(bottomSymbol, 25_500, { "11": "+3600", "13": "1500000" }));
  await expect(bottomRow).toContainText("25,500");
});

test("키 없는 사용자가 관심종목을 스크롤하면 허브 소켓 재연결 없이 새 행이 즉시 초기값을 보이고 구독이 교체된다", async ({ page, scenario, hub }) => {
  const watchCodes = makeCodes(220_001, 120);
  const topSymbol = watchCodes[0]!;
  const bottomSymbol = watchCodes[watchCodes.length - 1]!;
  registerSyntheticSymbols(scenario, watchCodes);
  serveIndexedQuotes(scenario, watchCodes);
  seedSingleColumnWatchLayout(scenario, watchCodes);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const topRow = watchPanel(page).locator(`li[data-code="${topSymbol}"]`);
  await expect(topRow).toContainText(priceForIndex(0).toLocaleString("ko-KR"));
  await expect.poll(() => hub.connections.length).toBe(1);
  await expect.poll(() => hubStreams(hub).includes(`quote|combined|${topSymbol}`)).toBe(true);
  expect(hubStreams(hub).includes(`quote|combined|${bottomSymbol}`)).toBe(false);

  await scrollWatchToBottom(page);

  const bottomRow = watchPanel(page).locator(`li[data-code="${bottomSymbol}"]`);
  await expect(bottomRow).toBeVisible();
  await expect(bottomRow).toContainText(priceForIndex(watchCodes.length - 1).toLocaleString("ko-KR"));
  await expect.poll(() => hubStreams(hub).includes(`quote|combined|${bottomSymbol}`)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(`quote|combined|${topSymbol}`)).toBe(false);
  expect(hub.connections).toHaveLength(1);

  hub.push(
    { channel: "quote", venue: "combined", symbol: bottomSymbol },
    {
      channel: "quote",
      data: {
        atMs: kstMs("10:00:05"),
        price: 26_400,
        previousClose: priceForIndex(watchCodes.length - 1),
        open: priceForIndex(watchCodes.length - 1),
        high: 26_500,
        low: priceForIndex(watchCodes.length - 1),
        volume: 1_500_000,
        tradedWon: 39_600_000_000,
      },
    },
  );
  await expect(bottomRow).toContainText("26,400");
});

test("키 사용자의 관심종목 한도는 150×쓸 수 있는 키 수이며 키가 줄어도 기존 종목을 지우지 않고 추가만 막는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  const initialCodes = makeCodes(500_001, 205);
  const addAllowedCode = "500206";
  const addBlockedCode = "500207";
  registerSyntheticSymbols(scenario, [...initialCodes, addAllowedCode, addBlockedCode], "한도종목");
  serveIndexedQuotes(scenario, [...initialCodes, addAllowedCode, addBlockedCode]);
  seedSingleColumnWatchLayout(scenario, initialCodes);

  await seedVaultKeys(page, [KEY_ONE, KEY_TWO]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);

  const capLabel = page.getByTestId("watchlist-cap");
  await expect(capLabel).toHaveText("205 / 300종목");
  await expect(page.getByTestId("watchlist-over-cap")).toHaveCount(0);

  await page.getByRole("button", { name: "관심종목에 넣기" }).click();
  const searchDialog = page.getByRole("dialog", { name: "관심종목에 넣을 종목 검색" });
  const searchInput = searchDialog.getByRole("combobox", { name: "종목 검색" });
  await searchInput.fill(addAllowedCode);
  const allowedOption = searchDialog.getByRole("option").filter({ hasText: addAllowedCode });
  await expect(allowedOption).toHaveAttribute("aria-disabled", "false");
  await allowedOption.click();
  await expect(capLabel).toHaveText("206 / 300종목");
  await page.keyboard.press("Escape");
  await expect(searchDialog).toHaveCount(0);

  await openSystemSettings(page);
  await expect(page.getByTestId("direct-keys")).toBeVisible();
  const useSwitch = page.getByRole("switch", { name: `${KEY_TWO.label} 이 기기에서 쓰기` });
  await expect(useSwitch).toHaveAttribute("aria-checked", "true");
  await useSwitch.click();
  await expect(useSwitch).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("direct-key-state").filter({ hasText: "쓰지 않음" })).toBeVisible();
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
  const settings = page.getByRole("dialog", { name: "시스템 설정" });
  await settings.getByRole("button", { name: "닫기" }).click();
  await expect(settings).toHaveCount(0);

  await expect(capLabel).toHaveText("206 / 150종목");
  await expect(page.getByTestId("watchlist-over-cap")).toBeVisible();
  await expect(page.getByTestId("watchlist-over-cap")).toContainText("관심종목이 현재 한도(150종목)를 넘었습니다");

  await page.getByRole("button", { name: "관심종목에 넣기" }).click();
  await expect(searchDialog).toBeVisible();
  await expect(searchDialog.getByTestId("search-watch-cap-notice")).toBeVisible();
  await searchInput.fill(addBlockedCode);
  const blockedOption = searchDialog.getByRole("option").filter({ hasText: addBlockedCode });
  await expect(blockedOption).toHaveAttribute("aria-disabled", "false");
  await blockedOption.click();

  await expect(toasts(page).filter({ hasText: "관심종목은 150종목까지 넣을 수 있습니다" })).toBeVisible();
  await expect(capLabel).toHaveText("206 / 150종목");
});

const SCREENER_RESULT_COUNT = 60;

function seedChartAndScreenerLayout(scenario: Scenario, screenerCodes: readonly string[]): void {
  registerSyntheticSymbols(scenario, screenerCodes);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    { id: "screener", link: null, kind: "screener", screen: SEEDED_SCREEN.id },
  ];
  scenario.documents.saveLayout({
    ...saved,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.5, h: 0.96 },
          screener: { x: 0.51, y: 0, w: 0.49, h: 0.96 },
        },
        order: ["cell-0", "screener"],
      },
    },
    revision: saved.revision + 1,
  });
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  screenerScenario(scenario, {
    status: readyStatus(),
    result: resultRows(screenerCodes.map((code) => [code, `종목${code}`, "당일"] as const)),
  });
}

async function scrollScreenerResultsToEnd(page: Page): Promise<void> {
  await screenerPanel(page).evaluate((root) => {
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      const overflowY = getComputedStyle(element).overflowY;
      if ((overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight + 1) element.scrollTop = element.scrollHeight;
    }
  });
}

test("키 없는 사용자의 스크리너 결과 60개는 끝까지 스크롤해도 허브 구독에 하나도 없고 배지도 없다", async ({ page, scenario, hub }) => {
  const screenerCodes = makeCodes(600_001, SCREENER_RESULT_COUNT);
  const lastCode = screenerCodes[screenerCodes.length - 1]!;
  seedChartAndScreenerLayout(scenario, screenerCodes);

  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => activeHubStockSymbols(hub).has(CODE)).toBe(true);

  await rerunScreener(page);
  await expect(screenerRows(page).first()).toBeVisible();
  expect(screenerCodes.filter((code) => activeHubStockSymbols(hub).has(code))).toEqual([]);

  await scrollScreenerResultsToEnd(page);
  await expect(screenerRowOf(page, lastCode)).toBeVisible();
  expect(activeHubStockSymbols(hub).has(CODE)).toBe(true);
  expect(screenerCodes.filter((code) => activeHubStockSymbols(hub).has(code))).toEqual([]);
  expect(hubStreams(hub).filter((stream) => screenerCodes.some((code) => stream.endsWith(`|${code}`)))).toEqual([]);
  await expect(screenerResults(page)).not.toContainText("실시간 아님");
});

test("키 사용자의 스크리너 결과 60개는 끝까지 스크롤해도 직결 등록과 허브 구독에 하나도 없고 배지도 없다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  const screenerCodes = makeCodes(610_001, SCREENER_RESULT_COUNT);
  const lastCode = screenerCodes[screenerCodes.length - 1]!;
  seedChartAndScreenerLayout(scenario, screenerCodes);

  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await rerunScreener(page);
  await expect(screenerRows(page).first()).toBeVisible();
  await scrollScreenerResultsToEnd(page);
  await expect(screenerRowOf(page, lastCode)).toBeVisible();

  expect(registeredSymbols(kiwoom).has(CODE)).toBe(true);
  expect(screenerCodes.filter((code) => registeredSymbols(kiwoom).has(code))).toEqual([]);
  expect(screenerCodes.filter((code) => activeHubStockSymbols(hub).has(code))).toEqual([]);
  expect(hubStreams(hub).filter((stream) => screenerCodes.some((code) => stream.endsWith(`|${code}`)))).toEqual([]);
  await expect(screenerResults(page)).not.toContainText("실시간 아님");
});
