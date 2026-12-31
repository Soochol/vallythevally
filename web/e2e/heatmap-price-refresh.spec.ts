import type { Page } from "@playwright/test";
import { boardOf, parseOrder } from "../dev/fakeHeatmapBoard";
import type { HeatmapTheme } from "../src/api/generated/HeatmapTheme";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import { PUBLIC_SESSION } from "./fixtures/direct-app";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { themeItem } from "./fixtures/heatmap-view";
import { hubTrade } from "./fixtures/krx-only-opening";
import { expect, pollSaved, test as base, type Scenario } from "./harness";

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

test.use({ clockStart: "20261109100000" });

const SYMBOL_COUNT = 453;
const THEME_COUNT = 9;
const REFRESH_MS = 5_000;
const BOARD_AT = Date.parse("2026-11-09T10:00:00+09:00") / 1000;

const codeOf = (index: number) => String(100_001 + index);
const nameOf = (code: string) => `종목${code}`;
const percent = (rate: number) => `+${rate.toFixed(2)}%`;

const themesOf = (count: number): HeatmapTheme[] => {
  const size = Math.ceil(count / THEME_COUNT);
  return Array.from({ length: Math.ceil(count / size) }, (_, theme) => ({
    id: `t${theme + 1}`,
    name: `테마${theme + 1}`,
    symbols: Array.from({ length: Math.min(size, count - theme * size) }, (_, i) => codeOf(theme * size + i)),
  }));
};

interface Market {
  readonly rates: Map<string, number>;
  boards(): number;
  themes(): HeatmapThemes;
  raise(points: number): void;
  pass(seconds: number): void;
}

function openMarket(scenario: Scenario, themes: HeatmapTheme[]): Market {
  scenario.publicMode.enable(PUBLIC_SESSION);
  scenario.documents.saveHeatmapThemes({ revision: 100, themes });
  const codes = themes.flatMap((theme) => theme.symbols);
  const rates = new Map(codes.map((code, index) => [code, 1 + (index % 4) / 4]));
  const known = new Set(scenario.market.symbols.map((symbol) => symbol.code));
  for (const code of codes) if (!known.has(code)) scenario.market.symbols.push({ code, name: nameOf(code), kind: "common", market: "kospi", nxtEnabled: false });
  const stored = () => scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes;
  const priceOf = (rate: number) => Math.round(100_000 + rate * 1_000);
  const snapshotRates = new Map(rates);
  let boardAt = BOARD_AT;
  let boards = 0;
  scenario.on("/api/heatmap/board", (request) => {
    boards += 1;
    const order = parseOrder(new URL(request.url()).searchParams.get("order")) ?? "rate";
    const memberOf = (code: string) => {
      const rate = rates.get(code);
      return rate === undefined ? null : { symbol: code, name: nameOf(code), price: priceOf(rate), changeRate: rate, tradedMillionWon: 1_000 };
    };
    return { body: boardOf(stored(), memberOf, order, boardAt) };
  });
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return {
      body: symbols.flatMap((symbol) => {
        const rate = snapshotRates.get(symbol);
        return rate === undefined ? [] : [{ symbol, price: priceOf(rate), change: rate * 1_000, changeRate: rate, volume: 1_000, tradedMillionWon: 1_000, t: BOARD_AT, source: "polled", venue: "combined" }];
      }),
    };
  });
  return {
    rates,
    boards: () => boards,
    themes: stored,
    raise: (points) => {
      for (const [code, rate] of rates) rates.set(code, rate + points);
    },
    pass: (seconds) => {
      boardAt += seconds;
    },
  };
}

async function open(page: Page, scenario: Scenario, path: string): Promise<void> {
  await page.clock.install({ time: scenario.now });
  await page.goto(path);
}

async function nextRefresh(page: Page, market: Market): Promise<void> {
  const before = market.boards();
  market.pass(REFRESH_MS / 1_000);
  await page.clock.runFor(REFRESH_MS);
  await expect.poll(() => market.boards()).toBeGreaterThan(before);
}

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`).first();
const tileLabels = (page: Page) =>
  main(page).locator(".hm-tile").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? "").sort());
const expectedLabels = (market: Market) => [...market.rates].map(([code, rate]) => `${nameOf(code)} ${percent(rate)}`).sort();
const freshness = (page: Page) => page.getByRole("status", { name: "자료 신선도" });

const HUB_STOCK_CHANNELS = new Set(["quote", "expected"]);

function subscribedStocks(hub: FakeFeedHub): string[] {
  const active = new Map<string, string>();
  for (const message of hub.messages()) {
    if (message.type !== "subscribe" && message.type !== "unsubscribe") continue;
    if (!HUB_STOCK_CHANNELS.has(message.channel)) continue;
    const key = `${message.channel}|${message.venue}|${message.symbol}`;
    if (message.type === "subscribe") active.set(key, message.symbol);
    else active.delete(key);
  }
  return [...new Set(active.values())].sort();
}

const everSubscribed = (hub: FakeFeedHub) =>
  hub.messages().filter((message) => message.type === "subscribe" && HUB_STOCK_CHANNELS.has(message.channel));

test("453종목 테마의 전체 히트맵은 다음 조회에서 바뀐 모든 칸이 바뀌고 허브의 주식 시세를 구독하지 않는다", async ({ page, scenario, hub }) => {
  const market = openMarket(scenario, themesOf(SYMBOL_COUNT));
  await open(page, scenario, "/heatmap?view=board&map=themes&size=equal&order=custom");
  await expect(main(page).locator(".hm-tile")).toHaveCount(SYMBOL_COUNT);
  await expect.poll(() => tileLabels(page)).toEqual(expectedLabels(market));
  await expect(freshness(page)).toContainText("자리는 5초마다 바꿈");

  market.raise(3);
  await nextRefresh(page, market);
  await expect.poll(() => tileLabels(page)).toEqual(expectedLabels(market));

  market.raise(2);
  await nextRefresh(page, market);
  await expect.poll(() => tileLabels(page)).toEqual(expectedLabels(market));
  expect(everSubscribed(hub)).toEqual([]);
});

test("테마를 확대하면 그 테마 종목만 허브 실시간으로 받고, 나오면 놓고 칸이 다시 보드 값을 따라간다", async ({ page, scenario, hub }) => {
  const themes = themesOf(SYMBOL_COUNT);
  const market = openMarket(scenario, themes);
  const zoomed = themes[1]!;
  const code = zoomed.symbols[0]!;
  await open(page, scenario, "/heatmap?view=board&map=themes&size=equal&order=custom");
  await expect(tile(page, code)).toHaveAccessibleName(`${nameOf(code)} ${percent(market.rates.get(code)!)}`);
  await nextRefresh(page, market);
  expect(everSubscribed(hub)).toEqual([]);

  await main(page).locator(`[data-zoom-trigger="${zoomed.id}"]`).first().click();
  await expect.poll(() => subscribedStocks(hub)).toEqual([...zoomed.symbols].sort());
  hubTrade(hub, code, { atMs: scenario.now + 1_000, price: 109_000, previousClose: 100_000 });
  await expect(tile(page, code)).toHaveAccessibleName(`${nameOf(code)} +9.00%`);
  await nextRefresh(page, market);
  await expect(tile(page, code)).toHaveAccessibleName(`${nameOf(code)} +9.00%`);
  const subscribedWhileZoomed = everSubscribed(hub).length;
  await nextRefresh(page, market);
  expect(everSubscribed(hub)).toHaveLength(subscribedWhileZoomed);

  await page.keyboard.press("Escape");
  await expect.poll(() => subscribedStocks(hub)).toEqual([]);
  await expect(tile(page, code)).toHaveAccessibleName(`${nameOf(code)} ${percent(market.rates.get(code)!)}`);
  market.raise(3);
  await nextRefresh(page, market);
  await expect.poll(() => tileLabels(page)).toEqual(expectedLabels(market));
});

const zoomIn = async (page: Page, hub: FakeFeedHub, theme: HeatmapTheme): Promise<void> => {
  await main(page).locator(`[data-zoom-trigger="${theme.id}"]`).first().click();
  await expect.poll(() => subscribedStocks(hub)).toEqual([...theme.symbols].sort());
};

for (const venue of ["combined", "nxt"] as const) {
  test(`확대한 테마에서 첫 체결이 오기 전의 칸은 보드의 새 값을 보인다 (${venue})`, async ({ page, scenario, hub }) => {
    const themes = themesOf(18);
    const market = openMarket(scenario, themes);
    const code = themes[1]!.symbols[0]!;
    const boardLabel = () => `${nameOf(code)} ${percent(market.rates.get(code)!)}`;
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue });
    await open(page, scenario, "/heatmap?view=board&map=themes&size=equal&order=custom");
    market.raise(3);
    await nextRefresh(page, market);
    await expect(tile(page, code)).toHaveAccessibleName(boardLabel());

    await zoomIn(page, hub, themes[1]!);
    await nextRefresh(page, market);
    await expect(tile(page, code)).toHaveAccessibleName(boardLabel());
    market.raise(3);
    await nextRefresh(page, market);
    await expect(tile(page, code)).toHaveAccessibleName(boardLabel());
  });
}

test("다시 확대했을 때 허브가 들고 있던 옛 체결이 새 보드 값을 가리지 않는다", async ({ page, scenario, hub }) => {
  const themes = themesOf(18);
  const market = openMarket(scenario, themes);
  const code = themes[1]!.symbols[0]!;
  await open(page, scenario, "/heatmap?view=board&map=themes&size=equal&order=custom");
  await zoomIn(page, hub, themes[1]!);
  hubTrade(hub, code, { atMs: scenario.now + 1_000, price: 109_000, previousClose: 100_000 });
  await expect(tile(page, code)).toHaveAccessibleName(`${nameOf(code)} +9.00%`);
  await page.keyboard.press("Escape");
  await expect.poll(() => subscribedStocks(hub)).toEqual([]);
  market.raise(3);
  for (let refresh = 0; refresh < 3; refresh += 1) await nextRefresh(page, market);
  const boardLabel = `${nameOf(code)} ${percent(market.rates.get(code)!)}`;
  await expect(tile(page, code)).toHaveAccessibleName(boardLabel);

  await zoomIn(page, hub, themes[1]!);
  await nextRefresh(page, market);
  await expect(tile(page, code)).toHaveAccessibleName(boardLabel);
});

test("직접 만든 테마도 같은 주기로 갱신된다", async ({ page, scenario }) => {
  const market = openMarket(scenario, themesOf(18));
  const code = "200001";
  scenario.market.symbols.push({ code, name: nameOf(code), kind: "common", market: "kospi", nxtEnabled: false });
  market.rates.set(code, 1.5);
  await open(page, scenario, "/heatmap?view=list&order=custom");

  await main(page).getByRole("button", { name: "테마 추가", exact: true }).click();
  const popover = page.getByRole("dialog", { name: "테마 추가" });
  await popover.getByRole("textbox", { name: "새 테마 이름" }).fill("내가 만든 테마");
  await popover.getByRole("textbox", { name: "새 테마 이름" }).press("Enter");
  const search = main(page).getByRole("searchbox", { name: "내가 만든 테마 종목 검색" });
  await search.fill(code);
  await expect(main(page).getByRole("list", { name: "내가 만든 테마 종목 검색 결과" })).toContainText(nameOf(code));
  await search.press("Enter");
  await pollSaved(() => market.themes().themes.at(-1)).toMatchObject({ name: "내가 만든 테마", symbols: [code] });

  const row = main(page).getByRole("region", { name: "내가 만든 테마 목록" }).locator(`.hm-list-row[data-code="${code}"]`);
  await expect(row).toContainText("+1.50%");
  market.raise(3);
  await nextRefresh(page, market);
  await expect(row).toContainText("+4.50%");
});

test("다시 받기가 실패하면 받아 둔 값을 남기고 자동으로 다시 받는다고 알린 뒤 다음 차례에 회복한다", async ({ page, scenario }) => {
  const themes = themesOf(18);
  const market = openMarket(scenario, themes);
  const code = themes[0]!.symbols[0]!;
  await open(page, scenario, "/heatmap?view=list&order=custom");
  const row = main(page).locator(`.hm-list-row[data-code="${code}"]`);
  await expect(row).toContainText("+1.00%");

  let failing = true;
  await page.route((url) => url.pathname === "/api/heatmap/board", async (route) => {
    if (!failing) return route.fallback();
    await route.fulfill({ status: 404, json: { error: { code: "not_found", message: "보드가 없습니다", reason: null, retryAt: null, manualActionRequired: false } } });
  });
  market.raise(3);
  await page.clock.runFor(REFRESH_MS);
  await expect(main(page)).toContainText("마지막으로 받은 보드를 흐리게 보이고 있습니다. 장중에는 자동으로 다시 받습니다.");
  await expect(row).toContainText("+1.00%");

  failing = false;
  await nextRefresh(page, market);
  await expect(row).toContainText("+4.00%");
});

test("5초 재조회가 순서를 바꿔도 고치던 테마 이름과 입력 초점이 남는다", async ({ page, scenario }) => {
  const themes = themesOf(18);
  const market = openMarket(scenario, themes);
  await open(page, scenario, "/heatmap?view=list&order=rate");
  const names = () => main(page).locator(".hm-theme-name").allTextContents();
  await themeItem(page, "테마3").getByRole("button").click();
  const detail = main(page).getByRole("region", { name: "테마3 목록" });
  await detail.getByRole("button", { name: "이름 바꾸기" }).click();
  const input = main(page).getByRole("textbox", { name: "테마3 새 이름" });
  await input.fill("고치는 중");

  const before = await names();
  for (const code of themes[2]!.symbols) market.rates.set(code, 20);
  await nextRefresh(page, market);
  await expect.poll(async () => (await names())[0]).not.toBe(before[0]);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("고치는 중");
  expect(market.themes().themes.map((theme) => theme.name)).not.toContain("고치는 중");

  await input.press("Enter");
  await pollSaved(() => market.themes().themes.map((theme) => theme.name)).toEqual(["테마1", "테마2", "고치는 중", "테마4", "테마5", "테마6", "테마7", "테마8", "테마9"]);
});

test("끄는 동안 5초 재조회가 테마 순서를 바꿔도 놓은 자리로 옮겨져 저장된다", async ({ page, scenario }) => {
  const themes = themesOf(18);
  const market = openMarket(scenario, themes);
  await open(page, scenario, "/heatmap?view=list&order=rate");
  const names = () => main(page).locator(".hm-theme-name").allTextContents();
  const source = themeItem(page, "테마3").getByRole("button");
  const target = themeItem(page, "테마1");
  await source.hover();
  await page.mouse.down();
  await target.hover({ position: { x: 10, y: 4 } });
  await target.hover({ position: { x: 12, y: 4 } });
  await expect(themeItem(page, "테마3")).toHaveAttribute("data-dragging", "");

  for (const code of themes[4]!.symbols) market.rates.set(code, 20);
  await nextRefresh(page, market);
  await expect.poll(async () => (await names())[0]).toBe("테마5");
  await target.hover({ position: { x: 10, y: 4 } });
  await page.mouse.up();

  const saved = () => market.themes().themes.map((theme) => theme.name);
  await pollSaved(() => saved()[0]).toBe("테마5");
  await pollSaved(() => saved().indexOf("테마1") - saved().indexOf("테마3")).toBe(1);
  await expect.poll(names).toEqual(saved());
});

test("저장 중에 5초 재조회가 옛 보드를 돌려줘도 고친 이름이 돌아가지 않는다", async ({ page, scenario }) => {
  const market = openMarket(scenario, themesOf(18));
  await open(page, scenario, "/heatmap?view=list&order=custom");
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === "/v1/documents/heatmap_themes/main", async (route) => {
    if (route.request().method() === "PUT") await gate;
    await route.fallback();
  });
  await themeItem(page, "테마1").getByRole("button").click();
  await main(page).getByRole("region", { name: "테마1 목록" }).getByRole("button", { name: "이름 바꾸기" }).click();
  const input = main(page).getByRole("textbox", { name: "테마1 새 이름" });
  await input.fill("새 이름");
  await input.press("Enter");
  await expect(themeItem(page, "새 이름")).toBeVisible();

  market.raise(3);
  await nextRefresh(page, market);
  await expect(main(page).getByRole("region", { name: "새 이름 목록" })).toContainText("+4.00%");
  await expect(themeItem(page, "새 이름")).toBeVisible();
  expect(market.themes().themes[0]!.name).toBe("테마1");

  release();
  await pollSaved(() => market.themes().themes[0]!.name).toBe("새 이름");
  await nextRefresh(page, market);
  await expect(themeItem(page, "새 이름")).toBeVisible();
});
