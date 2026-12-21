import { marketOverviewCalls } from "./fixtures/market-data";
import { serveRankings } from "./fixtures/ranking-data";
import { expect, type Scenario, test } from "./harness";
import {
  expectNoHorizontalScroll,
  expectTextSizes,
  expectTouchTargets,
  PHONE,
  PHONE_LANDSCAPE,
} from "./phone";

const HOME_SNAPSHOT_KEY = "vally.phone.home.snapshot.v1";

const AC10_COMBOS = [
  { width: 360, theme: "dark" },
  { width: 360, theme: "light" },
  { width: 390, theme: "dark" },
  { width: 390, theme: "light" },
] as const;

function seedWatchlist(scenario: Scenario, symbols: readonly string[]): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: [...symbols] } : list)),
  });
}

test.use(PHONE);

test("홈은 하단 메뉴 없이 5개 섹션 순서·나란한 코스피/코스닥 카드·자료 나이·터치 대상·글자 크기를 지킨다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  const heldIndex = scenario.hold(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
  );
  const heldFlow = scenario.hold(
    (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi",
  );
  const heldSectors = scenario.hold(
    (url) => url.pathname === "/api/market-overview/sectors" && url.searchParams.get("market") === "kospi",
  );

  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home).toBeVisible();
  await expect(home.locator(".phone-bottom-bar")).toHaveCount(0);
  await expect(page.getByTestId("phone-bottom-bar")).toHaveCount(0);
  await expect(home.locator("[data-watch-symbol]")).toHaveCount(3);
  await Promise.all([heldIndex.received, heldFlow.received, heldSectors.received]);

  const cardOrder = await home.locator("[data-home-card]").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-home-card")),
  );
  expect(cardOrder).toEqual(["indices", "watch", "flow", "sectors", "ranking"]);
  await expect(home.locator("[data-home-card='movers']")).toHaveCount(0);

  const beforeIndicesWatch = await page.evaluate(() =>
    (["indices", "watch"] as const).map((id) => {
      const rect = document.querySelector(`[data-home-card='${id}']`)!.getBoundingClientRect();
      return { id, y: Math.round(rect.y), height: Math.round(rect.height) };
    }),
  );

  heldIndex.reply({
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_185_820, source: "kiwoom" },
      index: {
        status: "ok",
        value: {
          code: "001",
          name: "코스피",
          level: 2650.12,
          changeRate: 0.85,
          breadth: { rising: 520, flat: 60, falling: 310, upperLimit: 3, lowerLimit: 1 },
          tradeValueEok: 85_000,
          volatility: { level: 18.4, changeRate: -1.2 },
        },
      },
      investors: {
        status: "ok",
        value: { individualEok: -15_600, foreignEok: 12_480, institutionEok: 3_120 },
      },
    },
  });
  heldFlow.reply({
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
      period: "5",
      investors: {
        status: "ok",
        value: [{ date: "2026-11-09", individualEok: -400, foreignEok: 100, institutionEok: 300 }],
      },
      program: {
        status: "ok",
        value: [{ date: "2026-11-09", arbitrageEok: -20, nonArbitrageEok: 150, totalEok: 130 }],
      },
    },
  });
  heldSectors.reply({
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
      sectors: {
        status: "ok",
        value: [
          { code: "013", name: "전기전자", level: 900.1, changeRate: 2.1, tradeValueEok: 30_000, partOf: null },
          { code: "021", name: "금융업", level: 700.2, changeRate: -0.8, tradeValueEok: 12_000, partOf: null },
          { code: "024", name: "증권", level: 510.0, changeRate: 1.5, tradeValueEok: 8_000, partOf: "021" },
          { code: "009", name: "의약품", level: 500.3, changeRate: 0.4, tradeValueEok: 6_000, partOf: null },
        ],
      },
      flows: { status: "ok", value: [] },
    },
  });

  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,650.12");
  await expect(home.locator("[data-index-id='kosdaq']")).toContainText("850.50");
  await expect(home.locator("[data-home-card='flow']")).toBeVisible();
  await expect(home.locator("[data-home-card='breadth']")).toHaveCount(0);
  await expect(home.locator(".ph-breadth-bar")).toHaveCount(0);
  await expect(home).not.toContainText("시장 폭");
  await expect(home).not.toContainText("상한");
  await expect(home).not.toContainText("보합");
  await expect(home.getByTestId("data-age")).toBeVisible();
  await expect(home.locator("canvas.phone-minimap-canvas")).toHaveAttribute("data-tile-count", "3");

  const sideBySide = await page.evaluate(() => {
    const kospi = document.querySelector("[data-index-id='kospi']")!.getBoundingClientRect();
    const kosdaq = document.querySelector("[data-index-id='kosdaq']")!.getBoundingClientRect();
    return {
      sameRow: Math.abs(kospi.top - kosdaq.top) <= 2,
      orderedLeftToRight: kospi.right <= kosdaq.left + 2,
      bothInsideViewport: kospi.left >= 0 && kosdaq.right <= window.innerWidth + 1,
    };
  });
  expect(sideBySide).toEqual({ sameRow: true, orderedLeftToRight: true, bothInsideViewport: true });

  const afterIndicesWatch = await page.evaluate(() =>
    (["indices", "watch"] as const).map((id) => {
      const rect = document.querySelector(`[data-home-card='${id}']`)!.getBoundingClientRect();
      return { id, y: Math.round(rect.y), height: Math.round(rect.height) };
    }),
  );
  expect(afterIndicesWatch).toEqual(beforeIndicesWatch);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);
});

test("코스피와 코스닥 카드를 전환하고 지수 차트를 누르면 해당 지수 종목 화면으로 열린다", async ({ page }) => {
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  const kospiBtn = home.locator("[data-index-id='kospi']");
  const kosdaqBtn = home.locator("[data-index-id='kosdaq']");
  await expect(kospiBtn).toContainText("2,650.12");
  await expect(kospiBtn).toHaveAttribute("aria-pressed", "true");
  await expect(kosdaqBtn).toHaveAttribute("aria-pressed", "false");

  await home.getByTestId("home-index-chart").click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=IDX%3A001|code=IDX:001/);

  await page.goBack();
  await expect(kosdaqBtn).toContainText("850.50");
  await kosdaqBtn.click();
  await expect(kosdaqBtn).toHaveAttribute("aria-pressed", "true");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-home-selected-index", "kosdaq");
  await home.getByTestId("home-index-chart").click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=IDX%3A101|code=IDX:101/);
});

test("내 관심과 달라진 것 신호가 한 섹션에 합쳐지고 5줄 상한·섹션 이동·구독과 DOM 예산을 지킨다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);
  seedWatchlist(scenario, ["005930", "000660", "035420", "051910", "028260", "068270", "086520"]);
  scenario.on("/api/watch/micro", () => ({
    body: {
      state: "ready",
      rows: [
        { symbol: "000660", whaleNetMillionWon: 4_200, programNetMillionWon: 1_500 },
        { symbol: "035420", whaleNetMillionWon: -2_800, programNetMillionWon: -1_900 },
        { symbol: "051910", whaleNetMillionWon: -1_600, programNetMillionWon: -1_100 },
      ],
    },
  }));

  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.locator("[data-home-card='movers']")).toHaveCount(0);
  const watchRows = home.locator("[data-watch-symbol]");
  await expect(watchRows).toHaveCount(5);

  const hynixRow = home.locator("[data-watch-symbol='000660']");
  await expect(hynixRow).toHaveAttribute("data-cross-confirmed", "true");
  await expect(hynixRow.locator(".phone-stock-row-signal")).toContainText("매수");

  const metrics = await page.evaluate(() => {
    const root = document.querySelector(".ph-home")!;
    return {
      subs: Number(root.getAttribute("data-phone-home-subs")),
      rows: Number(root.getAttribute("data-phone-home-rows")),
      domCount: document.body.querySelectorAll("*").length,
    };
  });
  expect(metrics.subs).toBeLessThanOrEqual(12);
  expect(metrics.domCount).toBeLessThanOrEqual(1500);

  await expect
    .poll(() => {
      const watchMessages = scenario.live.messages.filter((m) => m.type === "watch");
      return watchMessages.length > 0 ? watchMessages.at(-1)!.symbols.length : -1;
    })
    .toBeGreaterThan(0);

  const maxWireSubs = Math.max(
    0,
    ...scenario.live.messages.filter((m) => m.type === "watch").map((m) => m.symbols.length),
  );
  expect(maxWireSubs).toBeLessThanOrEqual(12);

  await hynixRow.click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=000660/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.getByRole("button", { name: "내 관심 모두 보기", exact: true }).click();
  await expect(page).toHaveURL(/screen=watch/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.locator("[data-home-card='flow']").getByRole("button", { name: "시장 종합 ›", exact: true }).click();
  await expect(page).toHaveURL(/\/market$/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.getByRole("button", { name: "시장 수급 보기", exact: true }).click();
  await expect(page).toHaveURL(/screen=flow/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.locator("[data-home-card='sectors']").getByRole("button", { name: "모두 보기 ›", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.locator("[data-home-card='ranking']").getByRole("button", { name: "모두 보기 ›", exact: true }).click();
  await expect(page).toHaveURL(/screen=rank/);
});

test("저장된 직전 스냅샷이 있으면 늦은 응답 전에도 첫 화면을 바로 그린다", async ({ page, scenario }) => {
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,650.12");
  await expect.poll(() => page.evaluate((key) => window.localStorage.getItem(key), HOME_SNAPSHOT_KEY)).not.toBeNull();

  const heldKospi = scenario.hold(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
  );
  const heldKosdaq = scenario.hold(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq",
  );
  const heldSectors = scenario.hold(
    (url) => url.pathname === "/api/market-overview/sectors" && url.searchParams.get("market") === "kospi",
  );
  const heldKospiBars = scenario.hold(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:001" && url.searchParams.get("period") === "1m",
  );

  await page.reload();
  await Promise.all([heldKospi.received, heldKosdaq.received, heldSectors.received, heldKospiBars.received]);

  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,650.12");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-hydrated", "cache");

  heldKospiBars.reply({
    body: scenario.market.page({ symbol: "IDX:001", period: "1m", venue: null, limit: 500 }),
  });

  heldKospi.reply({
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_060, source: "kiwoom" },
      index: {
        status: "ok",
        value: {
          code: "001",
          name: "코스피",
          level: 2662.45,
          changeRate: 1.32,
          breadth: { rising: 540, flat: 55, falling: 295, upperLimit: 4, lowerLimit: 1 },
          tradeValueEok: 88_000,
          volatility: { level: 17.9, changeRate: -2.1 },
        },
      },
      investors: {
        status: "ok",
        value: { individualEok: -16_000, foreignEok: 12_800, institutionEok: 3_200 },
      },
    },
  });
  heldKosdaq.reply({
    body: {
      context: { market: "kosdaq", phase: "regular", receivedAt: 1_794_186_060, source: "kiwoom" },
      index: {
        status: "ok",
        value: {
          code: "101",
          name: "코스닥",
          level: 855.1,
          changeRate: 0.24,
          breadth: { rising: 840, flat: 70, falling: 870, upperLimit: 6, lowerLimit: 1 },
          tradeValueEok: 62_000,
          volatility: null,
        },
      },
    },
  });
  heldSectors.reply({
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_060, source: "kiwoom" },
      sectors: {
        status: "ok",
        value: [{ code: "013", name: "전기전자", level: 910.0, changeRate: 2.5, tradeValueEok: 32_000 }],
      },
      flows: { status: "ok", value: [] },
    },
  });

  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,662.45");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-hydrated", "live");
});

test("화면이 숨겨진 뒤 5초가 지나면 실시간 구독이 0이 되고 복귀 시 스냅샷을 한 번 갱신한다", async ({
  page,
  scenario,
}) => {
  await page.clock.install();
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,650.12");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-subs", /^[1-9]\d*$/);

  const callsBeforeHide = marketOverviewCalls(scenario, "index", "kospi");

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(5000);

  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-subs", "0");
  await expect
    .poll(() => {
      const watchMessages = scenario.live.messages.filter((m) => m.type === "watch");
      return watchMessages.at(-1)?.symbols.length ?? -1;
    })
    .toBe(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-subs", /^[1-9]\d*$/);
  await expect
    .poll(() => {
      const watchMessages = scenario.live.messages.filter((m) => m.type === "watch");
      return watchMessages.at(-1)?.symbols.length ?? 0;
    })
    .toBeGreaterThan(0);
  await expect.poll(() => marketOverviewCalls(scenario, "index", "kospi")).toBeGreaterThan(callsBeforeHide);
});

test("중립 문구를 지키고 360·390 폭 다크·화이트 4조합과 가로 844x390에서 가로 스크롤이 없다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.locator("[data-index-id='kospi']")).toContainText("2,650.12");

  const homeText = await home.innerText();
  expect(homeText).not.toMatch(/키움|한투|점검|장애/);

  await expect(home.locator("[data-subject-row='foreign']")).toBeVisible();
  await expect(home.locator("[data-subject-row='institution']")).toBeVisible();
  await expect(home.locator("[data-subject-row='individual']")).toBeVisible();
  await expect(home.locator("[data-subject-row='program']")).toBeVisible();

  for (const { width, theme } of AC10_COMBOS) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  }

  await page.setViewportSize(PHONE_LANDSCAPE.viewport);
  await expectNoHorizontalScroll(page);
});
