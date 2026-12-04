import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import { COACH_STEPS } from "../src/features/coach/tour";
import { DEFAULT_WATCH_PACK, THEME_WATCH_PACKS } from "../src/features/watch/packs";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowHeaderById, type Scenario } from "./harness";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { SyntheticGateway } from "./fixtures/vault";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

function assertPublicOnlyCalls(scenario: Scenario) {
  const forbidden = scenario.requests
    .map(pathOf)
    .filter((p) => p.startsWith("/api/system/") || p.startsWith("/api/account") || p.startsWith("/api/trading/") || p.startsWith("/api/accumulate"));
  expect(forbidden).toEqual([]);
  expect(scenario.live.opened).toBe(0);
}

function registerPublicMarketFixtures(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/order-book",
    () => ({
      body: {
        symbol: "005930",
        asks: [{ price: 70_100, quantity: 120 }],
        bids: [{ price: 70_000, quantity: 240 }],
        totalAskQuantity: 120,
        totalBidQuantity: 240,
        afterHoursAskQuantity: null,
        afterHoursBidQuantity: null,
        bookTime: "100000",
        expected: null,
      },
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades",
    () => ({
      body: {
        symbol: "005930",
        venue: "combined",
        trades: [{ time: "09:59:50", price: 70_000, quantity: 15, exchange: null }],
        skippedRows: 0,
      },
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/fundamentals",
    () => ({ body: { symbol: "005930", upperLimit: null, lowerLimit: null } }),
  );
  serveRankings(scenario, { rows: () => rankingRows(15), pageSize: 15 });

  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/investor-days$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "005930");
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const unit = url.searchParams.get("unit") === "shares" ? "shares" : "amount";
      const body: InvestorDayHistory = {
        unit,
        symbol,
        from,
        to,
        coverage: { kind: "whole_range" },
        days: [
          {
            day: "2026-11-09",
            closeWon: 70_000,
            changeRateBp: 120,
            volume: 500_000,
            turnoverMillionWon: 35_000,
            individual: -200,
            foreign: 300,
            institution: -100,
            financialInvestment: -50,
            insurance: 0,
            investmentTrust: 0,
            otherFinancial: 0,
            bank: 0,
            pensionFund: -50,
            privateFund: 0,
            government: 0,
            otherCorporation: 0,
            domesticForeign: 0,
          },
        ],
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );

  const brokerTime = Date.parse("2026-11-09T09:55:00+09:00") / 1000;
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/brokers$/.test(url.pathname),
    () => ({
      body: {
        symbol: "005930",
        date: "20261109",
        source: "store",
        snapshots: [
          {
            t: brokerTime,
            buys: [{ code: "151", name: "키움", qty: 400, qtyChange: 100 }],
            sells: [{ code: "141", name: "삼성", qty: 250, qtyChange: 50 }],
          },
        ],
        gaps: [],
        live: true,
        cursor: "1",
        reset: true,
      } satisfies BrokerDay,
    }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/brokers\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: ["20261109"] } }),
  );

  const indexSeries: Record<string, { base: number; pcts: number[] }> = {
    "IDX:001": { base: 2650, pcts: [0, 0.2, 0.4] },
    "IDX:101": { base: 730, pcts: [0, 0.15, 0.35] },
    "IDX:201": { base: 352, pcts: [0, 0.18, 0.38] },
  };
  const kstSec = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in indexSeries,
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol")!;
      const period = url.searchParams.get("period") === "1m" ? "1m" : "D";
      const spec = indexSeries[symbol]!;
      const bars: Bar[] = period === "1m"
        ? spec.pcts.map((pct, index) => {
            const c = Number((spec.base * (1 + pct / 100)).toFixed(2));
            const mm = String(index * 15).padStart(2, "0");
            return { t: kstSec(`2026-11-09T09:${mm}:00`), o: c, h: c, l: c, c, v: 1000 };
          })
        : [{ t: kstSec("2026-11-06T00:00:00"), o: spec.base, h: spec.base, l: spec.base, c: spec.base, v: 50_000 }];
      const body: BarsPage = { symbol, venue: null, period, bars, current: null, nextBefore: null, seq: null };
      return { body };
    },
  );

  scenario.on("/api/kiwoom-themes", () => ({
    body: {
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      themes: [{ code: "100", name: "반도체", changeRate: 3.1, stockCount: 10, rising: 8, falling: 2 }],
      pages: 1,
      complete: true,
      skipped: 0,
    },
  }));
}

async function openLayoutMenu(page: Page) {
  await page.locator("[data-layout-trigger]").click();
  const menu = page.getByRole("menu", { name: "레이아웃" });
  await expect(menu).toBeVisible();
  return menu;
}

test("레이아웃 메뉴에서 틀로 새 레이아웃을 만들면 목록이 2개가 되고 기본은 그대로다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  registerPublicMarketFixtures(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await openLayoutMenu(page);
  const presetGroup = menu.getByRole("group", { name: "틀에서 새로 만들기" });
  const scalpItem = presetGroup.getByRole("menuitem", { name: "단타" });
  await scalpItem.hover();
  await expect(menu.locator("[data-layout-preview]")).toContainText("단타");
  await expect(menu.locator("[data-layout-preview]")).toContainText("10호가");

  await scalpItem.click();
  await expect(page.locator("[data-layout-trigger]")).toContainText("단타");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(windowHeaderById(page, "book")).toBeVisible();
  await expect(windowHeaderById(page, "trades")).toBeVisible();
  await expect(windowHeaderById(page, "ranking")).toBeVisible();

  const reopened = await openLayoutMenu(page);
  const savedRows = reopened.getByRole("group", { name: "레이아웃 목록" }).getByRole("menuitemradio");
  await expect(savedRows).toHaveCount(2);
  await expect(reopened.getByRole("group", { name: "레이아웃 목록" }).getByRole("menuitemradio", { name: "기본" })).toBeVisible();
  await expect(reopened.getByRole("group", { name: "레이아웃 목록" }).getByRole("menuitemradio", { name: "단타" })).toHaveAttribute("aria-checked", "true");

  await pollSaved(() => scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r).startsWith("/v1/documents/layouts/")).length).toBeGreaterThanOrEqual(1);
  assertPublicOnlyCalls(scenario);
});

test("스윙·분석 틀의 모든 창이 공개 모드에서 오류 없이 뜬다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  registerPublicMarketFixtures(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await openLayoutMenu(page);
  await menu.getByRole("group", { name: "틀에서 새로 만들기" }).getByRole("menuitem", { name: "스윙·분석" }).click();

  await expect(page.locator("[data-layout-trigger]")).toContainText("스윙·분석");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(windowHeaderById(page, "investors")).toBeVisible();
  await expect(windowHeaderById(page, "brokers")).toBeVisible();
  await expect(windowHeaderById(page, "watchlist")).toBeVisible();
  await expect(windowHeaderById(page, "screener")).toBeVisible();
  await expect(page.getByTestId("investors-window")).toBeVisible();
  await expect(page.getByTestId("investors-row").first()).toBeVisible();
  await expect(page.getByTestId("investors-error")).toHaveCount(0);
  await expect(page.getByText("키움")).toBeVisible();
  await expect(page.getByTestId("key-gate")).toHaveCount(0);
  assertPublicOnlyCalls(scenario);
});

test("시황·관찰 틀의 모든 창이 공개 모드에서 오류 없이 뜬다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  registerPublicMarketFixtures(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await openLayoutMenu(page);
  await menu.getByRole("group", { name: "틀에서 새로 만들기" }).getByRole("menuitem", { name: "시황·관찰" }).click();

  await expect(page.locator("[data-layout-trigger]")).toContainText("시황·관찰");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(windowHeaderById(page, "index-intraday")).toBeVisible();
  await expect(windowHeaderById(page, "themes")).toBeVisible();
  await expect(windowHeaderById(page, "ranking")).toBeVisible();
  await expect(windowHeaderById(page, "watchlist")).toBeVisible();
  await expect(page.locator("[data-index-intraday-window]")).toBeVisible();
  await expect(page.getByTestId("theme-row-100")).toBeVisible();
  await expect(page.getByTestId("key-gate")).toHaveCount(0);
  assertPublicOnlyCalls(scenario);
});

test("1280px와 390px에서 가로 넘침이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  registerPublicMarketFixtures(scenario);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(desktopOverflow).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("body")).toBeVisible();
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(mobileOverflow).toBeLessThanOrEqual(0);
});

test("관심종목 문서가 없는 계정은 시총 대표 10종목을 보여 주고 PUT을 보내지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.publicMode.documents.omit("watchlists");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const watchlist = page.getByRole("complementary", { name: "관심종목" });
  const codes = () => watchlist.locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await expect.poll(codes).toEqual([...DEFAULT_WATCH_PACK.codes]);

  const watchPuts = scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r) === "/v1/documents/watchlists/main");
  expect(watchPuts).toEqual([]);
  assertPublicOnlyCalls(scenario);
});

test("기본 관심종목에서 한 종목을 지우면 9종목이 저장되고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.publicMode.documents.omit("watchlists");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const watchlist = page.getByRole("complementary", { name: "관심종목" });
  const codes = () => watchlist.locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await expect.poll(codes).toEqual([...DEFAULT_WATCH_PACK.codes]);

  await watchlist.locator('li[data-code="005930"] [data-main]').press("Delete");
  const expected = DEFAULT_WATCH_PACK.codes.slice(1);
  await expect.poll(codes).toEqual([...expected]);
  await pollSaved(() => (scenario.publicMode.documents.body("watchlists", "main") as { lists: { symbols: string[] }[] } | undefined)?.lists[0]?.symbols).toEqual([...expected]);

  await page.reload();
  await expect.poll(codes).toEqual([...expected]);
  assertPublicOnlyCalls(scenario);
});

test("비어 있는 관심종목 문서에는 빈 상태와 묶음 칩이 보이고 누르면 테마 그룹이 들어간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 5, lists: [{ id: "empty-list", name: "기본", symbols: [], groups: [] }] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const watchlist = page.getByRole("complementary", { name: "관심종목" });
  const packGroup = watchlist.getByRole("group", { name: "관심종목 묶음 넣기" });
  await expect(packGroup).toBeVisible();

  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  await packGroup.locator('button[data-watch-pack="semi"]').click();

  const codes = () => watchlist.locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await expect.poll(codes).toEqual([...semi.codes]);
  await expect(watchlist.getByText("반도체")).toBeVisible();
  await pollSaved(() => (scenario.publicMode.documents.body("watchlists", "main") as { lists: { symbols: string[]; groups: { name: string }[] }[] } | undefined)?.lists[0]).toMatchObject({
    symbols: [...semi.codes],
    groups: [{ name: "반도체" }],
  });
  assertPublicOnlyCalls(scenario);
});

function seedFreshPublicAccount(scenario: Scenario) {
  scenario.publicMode.enable(SESSION);
  scenario.publicMode.documents.omit("layouts", DEFAULT_LAYOUT_ID);
  scenario.publicMode.documents.omit("settings");
  scenario.publicMode.documents.omit("watchlists");
  scenario.reply("/api/book-replay/access", { body: { available: true } });
}

test("문서 없는 신규 계정은 8단계 스포트라이트 투어가 자동으로 뜨고 대상을 눌러 끝까지 간다", async ({ page, context, scenario }) => {
  const appOrigin = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
  seedFreshPublicAccount(scenario);
  registerPublicMarketFixtures(scenario);
  await SyntheticGateway.install(context, appOrigin);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const tour = page.getByTestId("coach-tour");
  await expect(tour).toBeVisible();
  await expect(tour).toHaveAttribute("data-coach-step", "search");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`1 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveAttribute("data-coach-step", "replay");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`2 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveAttribute("data-coach-step", "legend");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`3 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveAttribute("data-coach-step", "chart-settings");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`4 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveAttribute("data-coach-step", "layout");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`5 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-shield]")).toHaveCount(0);

  await page.locator("[data-layout-trigger]").click();
  const menu = page.getByRole("menu", { name: "레이아웃" });
  await expect(menu).toBeVisible();
  await expect(tour).toContainText("틀을 하나 골라 보세요");
  await menu.getByRole("group", { name: "틀에서 새로 만들기" }).getByRole("menuitem", { name: "단타" }).click();

  await expect(page.locator("[data-layout-trigger]")).toContainText("단타");
  await expect(tour).toHaveAttribute("data-coach-step", "watchlist");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`6 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveAttribute("data-coach-step", "rail");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`7 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  expect(new URL(page.url()).pathname).toBe("/");
  await expect(tour).toHaveAttribute("data-coach-step", "settings");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`8 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();

  await tour.locator("[data-coach-shield]").click();
  await expect(tour).toHaveCount(0);

  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog.getByRole("tab", { name: "증권사 · 계좌" })).toHaveAttribute("aria-selected", "true");

  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { coach?: string } | undefined)?.coach).toBe("done");
  assertPublicOnlyCalls(scenario);
});

test("다음·이전·Esc 건너뛰기가 동작하고 새로고침 뒤 다시 뜨지 않으며 일반 탭에서 다시 볼 수 있다", async ({ page, scenario }) => {
  seedFreshPublicAccount(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const tour = page.getByTestId("coach-tour");
  await expect(tour).toBeVisible();
  await tour.getByRole("button", { name: "다음", exact: true }).click();
  await expect(tour).toHaveAttribute("data-coach-step", "replay");
  await tour.getByRole("button", { name: "이전", exact: true }).click();
  await expect(tour).toHaveAttribute("data-coach-step", "search");

  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { coach?: string } | undefined)?.coach).toBe("done");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(tour).toHaveCount(0);

  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settingsDialog).toBeVisible();
  await settingsDialog.getByRole("button", { name: "화면 안내 다시 보기" }).click();
  await expect(settingsDialog).toHaveCount(0);
  await expect(tour).toBeVisible();
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`1 / ${COACH_STEPS.length}`);

  for (let i = 0; i < COACH_STEPS.length - 1; i++) {
    await tour.getByRole("button", { name: "다음", exact: true }).click();
  }
  await tour.getByRole("button", { name: "완료", exact: true }).click();
  await expect(tour).toHaveCount(0);
  assertPublicOnlyCalls(scenario);
});

test("관심종목 창이 없는 레이아웃에서는 가운데 카드로 폴백하고 창 폭을 줄여도 구멍과 말풍선이 화면 안에 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const baseLayout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...baseLayout,
    windows: baseLayout.windows.filter((window) => window.kind !== "watchlist"),
    revision: baseLayout.revision + 1,
  });
  scenario.documents.saveUiState(
    Object.assign({ lastLayoutId: DEFAULT_LAYOUT_ID, theme: "dark" as const, revision: 5 }, { coach: "pending" }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const tour = page.getByTestId("coach-tour");
  await expect(tour).toBeVisible();

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(async () => {
    const ring = await tour.locator("[data-coach-ring]").boundingBox();
    const card = await tour.locator("[data-coach-card]").boundingBox();
    if (!ring || !card) return false;
    return (
      ring.x >= 0
      && ring.x + ring.width <= 1100
      && card.x >= 0
      && card.x + card.width <= 1100
      && card.y >= 0
      && card.y + card.height <= 900
    );
  }).toBe(true);

  const watchlistIndex = COACH_STEPS.findIndex((step) => step.id === "watchlist");
  for (let i = 0; i < watchlistIndex; i++) {
    await tour.getByRole("button", { name: "다음", exact: true }).click();
  }
  await expect(tour).toHaveAttribute("data-coach-step", "watchlist");
  await expect(tour.locator("[data-coach-ring]")).toHaveCount(0);
  await expect(tour.locator("[data-coach-card]")).toHaveAttribute("data-coach-placement", "center");
  assertPublicOnlyCalls(scenario);
});

test("390px 모바일 화면과 기존 계정에서는 투어가 자동으로 뜨지 않는다", async ({ page, scenario }) => {
  seedFreshPublicAccount(scenario);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("coach-tour")).toHaveCount(0);
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { coach?: string } | undefined)?.coach).toBe("pending");

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId("coach-tour")).toBeVisible();
  assertPublicOnlyCalls(scenario);
});

test("히트맵 페이지의 시스템 설정에서 화면 안내 다시 보기를 누르면 작업 영역으로 이동해 투어가 열린다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settingsDialog).toBeVisible();
  await settingsDialog.getByRole("button", { name: "화면 안내 다시 보기" }).click();

  await expect(settingsDialog).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  const tour = page.getByTestId("coach-tour");
  await expect(tour).toBeVisible();
  await expect(tour).toHaveAttribute("data-coach-step", "search");
  await expect(tour.locator("[data-coach-progress]")).toHaveText(`1 / ${COACH_STEPS.length}`);
  await expect(tour.locator("[data-coach-ring]")).toBeVisible();
  assertPublicOnlyCalls(scenario);
});

test("투어 중 버튼은 Space로 누를 수 있고 1단계 안내에 맞춰 투어를 닫은 뒤 /로 종목 검색을 연다", async ({ page, scenario }) => {
  seedFreshPublicAccount(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const tour = page.getByTestId("coach-tour");
  await expect(tour).toBeVisible();
  await expect(tour).toHaveAttribute("data-coach-step", "search");
  await expect(tour).toContainText("/");
  await expect(tour).not.toContainText("Ctrl+K");

  await page.keyboard.press("/");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await tour.getByRole("button", { name: "다음", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(tour).toHaveAttribute("data-coach-step", "replay");

  await tour.getByRole("button", { name: "이전", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(tour).toHaveAttribute("data-coach-step", "search");

  await tour.getByRole("button", { name: "건너뛰기 (Esc)", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(tour).toHaveCount(0);

  await page.keyboard.press("/");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  assertPublicOnlyCalls(scenario);
});
