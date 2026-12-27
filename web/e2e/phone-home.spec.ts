import { DEFAULT_WATCHLISTS, WATCHLISTS_VERSION } from "../src/lib/watchlist";
import { marketOverviewCalls } from "./fixtures/market-data";
import { serveRankings } from "./fixtures/ranking-data";
import { expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTextSizes, expectTouchTargets, PHONE, PHONE_LANDSCAPE, phoneView } from "./phone";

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

test("시장의 오늘 칸은 돈의 강·내 관심·돈이 몰린 종목을 차례로 보여 주고 터치 대상·글자 크기를 지킨다", async ({ page, scenario }) => {
  serveRankings(scenario);
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");
  await expect(phoneView(page, "오늘")).toHaveAttribute("aria-selected", "true");
  await expect(home.locator("[data-watch-symbol]")).toHaveCount(3);
  await expect(home.locator("[data-home-rank-symbol]")).toHaveCount(5);
  await expect(home.locator("[data-home-card]")).toHaveCount(3);
  expect(await home.locator("[data-home-card]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-home-card")))).toEqual(["river", "watch", "ranking"]);
  await expect(home.getByTestId("home-river-headline")).toContainText("받았습니다");
  await expect(home.locator(".ph-river-block").first()).toBeVisible();

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);
});

test("코스피와 코스닥을 전환하고 지수 값을 누르면 해당 지수 종목 화면으로 열린다", async ({ page }) => {
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  const kospiBtn = home.locator("[data-index-id='kospi']");
  const kosdaqBtn = home.locator("[data-index-id='kosdaq']");
  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");
  await expect(kospiBtn).toHaveAttribute("aria-pressed", "true");
  await expect(kosdaqBtn).toHaveAttribute("aria-pressed", "false");

  await home.getByTestId("home-index-chart").click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=IDX%3A001|code=IDX:001/);

  await page.goBack();
  await kosdaqBtn.click();
  await expect(home.getByTestId("home-index-chart")).toContainText("850.50");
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

  await home.getByRole("button", { name: "코스피 시장 수급 보기", exact: true }).click();
  await expect(page).toHaveURL(/\/market\?view=flow$/);
  await page.goBack();
  await expect(home).toBeVisible();

  await home.locator("[data-home-card='ranking']").getByRole("button", { name: "모두 보기 ›", exact: true }).click();
  await expect(page).toHaveURL(/screen=rank/);
});

test("처음 여는 홈은 빈 관심종목을 다 읽으면 비어 있다고 알리고 저장 요청을 보내지 않는다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({ lists: DEFAULT_WATCHLISTS, revision: 1, version: WATCHLISTS_VERSION });
  const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname === "/api/watchlists");
  await page.goto("/?screen=home");
  await held.received;
  await expect(page.locator("[data-shell-skeleton]")).toBeVisible();
  await expect(page.getByText("관심종목이 비어 있습니다")).toHaveCount(0);
  expect(await page.evaluate((key) => window.localStorage.getItem(key), HOME_SNAPSHOT_KEY)).toBeNull();

  held.reply({ body: scenario.documents.watchlists() });
  const watch = page.locator("[data-phone-pane='home'] [data-home-card='watch']");
  await expect(watch.getByText("관심종목이 비어 있습니다")).toBeVisible();
  await expect(watch.getByText("관심종목을 불러오는 중입니다")).toHaveCount(0);
  expect(
    scenario.requests.filter((request) => request.method() === "PUT" && new URL(request.url()).pathname === "/api/watchlists"),
  ).toEqual([]);

  await watch.getByRole("button", { name: "관심종목 열기", exact: true }).click();
  await expect(page).toHaveURL(/screen=watch/);
});

test("관심종목 읽기가 실패하면 홈과 관심종목 화면이 읽지 못했다고 알리고 다시 시도로 읽어 온다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["005930"]);
  const snapshot = () => page.evaluate((key) => window.localStorage.getItem(key), HOME_SNAPSHOT_KEY);
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  const watch = home.locator("[data-home-card='watch']");
  await expect(watch.locator("[data-watch-symbol]")).toHaveCount(1);
  await expect.poll(snapshot).not.toBeNull();

  scenario.on("/api/watchlists", () => ({ status: 400, body: { error: { code: "bad_request", message: "읽기 실패" } } }));
  await page.reload();
  await expect(watch.getByText("관심종목을 불러오지 못했습니다")).toBeVisible();
  await expect(watch.getByRole("button", { name: "다시 시도", exact: true })).toBeVisible();
  await expect(watch.getByText("관심종목을 불러오는 중입니다")).toHaveCount(0);
  await expect(watch.getByText("관심종목이 비어 있습니다")).toHaveCount(0);
  expect(await snapshot()).not.toBeNull();
  await expectTouchTargets(page);

  await page.goto("/?screen=watch");
  const screenPane = page.locator("[data-phone-screen='watch']");
  await expect(screenPane.getByText("관심종목을 불러오지 못했습니다")).toBeVisible();
  await expect(screenPane.getByText("관심종목이 없습니다")).toHaveCount(0);

  scenario.on("/api/watchlists", () => ({ body: scenario.documents.watchlists() }));
  await screenPane.getByRole("button", { name: "다시 시도", exact: true }).click();
  await expect(screenPane.locator("[data-row]")).toHaveCount(1);
  await expect(screenPane.getByText("관심종목을 불러오지 못했습니다")).toHaveCount(0);
});

test("저장된 직전 스냅샷이 있으면 늦은 응답 전에도 첫 화면을 바로 그린다", async ({ page, scenario }) => {
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");
  await expect.poll(() => page.evaluate((key) => window.localStorage.getItem(key), HOME_SNAPSHOT_KEY)).not.toBeNull();

  const heldKospi = scenario.hold(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
  );
  const heldKosdaq = scenario.hold(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq",
  );

  await page.reload();
  await Promise.all([heldKospi.received, heldKosdaq.received]);

  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-hydrated", "cache");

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

  await expect(home.getByTestId("home-index-chart")).toContainText("2,662.45");
  await expect(home.locator(".ph-home")).toHaveAttribute("data-phone-home-hydrated", "live");
});

test("화면이 숨겨진 뒤 5초가 지나면 실시간 구독이 0이 되고 복귀 시 스냅샷을 한 번 갱신한다", async ({
  page,
  scenario,
}) => {
  await page.clock.install();
  await page.goto("/?screen=home");
  const home = page.locator("[data-phone-pane='home']");
  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");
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
  await expect(home.getByTestId("home-index-chart")).toContainText("2,650.12");

  const homeText = await home.innerText();
  expect(homeText).not.toMatch(/키움|한투|점검|장애/);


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
