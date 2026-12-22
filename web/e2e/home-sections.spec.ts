import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page, Request } from "@playwright/test";
import type { RankingPage } from "../src/api/generated/RankingPage";
import type { RankingRequest } from "../src/api/generated/RankingRequest";
import type { RankingRow } from "../src/api/generated/RankingRow";
import { FAKE_KIWOOM_CATALOG } from "../dev/fakeHeatmapBoard";
import { CommunityFixture } from "./fixtures/community";
import { HEATMAP_TABLE, HEATMAP_THEMES, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { serveMarketRankings } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import type { Scenario } from "./fixtures/scenario";
import { cell, expect, fixedWait, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const netRow = (rank: number, code: string, name: string, net: number): RankingRow => ({
  rank,
  code,
  name,
  listed: true,
  price: 70_000,
  changeRate: 1.2,
  figures: { kind: "netAmounts", net, buy: net * 2, sell: net },
});

const NET_BUY_ROWS: Record<"foreign" | "institution", RankingRow[]> = {
  foreign: [netRow(1, "005930", "삼성전자", 120_000_000_000), netRow(2, "000660", "SK하이닉스", 80_000_000_000)],
  institution: [netRow(1, "028260", "삼성물산", 40_000_000_000)],
};

function serveNetBuy(scenario: Scenario): void {
  scenario.on(
    (url, request) =>
      url.pathname === "/api/rankings" &&
      request.method() === "POST" &&
      (request.postDataJSON() as RankingRequest).ranking.kind === "investorNetBuy",
    (request) => {
      const ranking = (request.postDataJSON() as RankingRequest).ranking;
      const rows = ranking.kind === "investorNetBuy" && ranking.investor === "institution" ? NET_BUY_ROWS.institution : NET_BUY_ROWS.foreign;
      return { body: { rows, pages: 1, end: true, limited: false, hidden: 0, fetchedAt: Math.floor(scenario.now / 1000), source: "kiwoom" } satisfies RankingPage };
    },
  );
}

function seedSections(scenario: Scenario): string[] {
  serveMarketRankings(scenario);
  serveNetBuy(scenario);
  return seedHeatmapThemes(scenario, HEATMAP_TABLE);
}

const asked = (scenario: Scenario, pick: (request: Request, url: URL) => boolean): number =>
  scenario.requests.filter((request) => pick(request, new URL(request.url()))).length;
const askedThemes = (scenario: Scenario) => asked(scenario, (_, url) => url.pathname === "/api/heatmap/board");
const askedEtf = (scenario: Scenario) => asked(scenario, (_, url) => url.pathname === "/api/etf/flows");
const askedNetBuy = (scenario: Scenario) =>
  asked(
    scenario,
    (request, url) =>
      url.pathname === "/api/rankings" &&
      request.method() === "POST" &&
      (request.postDataJSON() as RankingRequest).ranking.kind === "investorNetBuy",
  );

async function openHome(page: Page) {
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home.locator("[data-home-section='hero']").getByTestId("home-index-level")).toHaveText("2,650.12");
  return home;
}

test("오늘의 테마는 가중 등락률 높은 순으로 테마 카드를 보이고 누르면 히트맵으로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const themes = home.locator("[data-home-section='themes']");
  await themes.scrollIntoViewIfNeeded();
  const cards = themes.locator("[data-home-theme]");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute("data-home-theme", "holding");
  await expect(cards.nth(0)).toContainText("지주");
  await expect(cards.nth(0).locator(".home-theme-rate")).toHaveAttribute("data-tone", "up");
  await expect(cards.nth(0)).toContainText(/오름 \d+ · 내림 \d+/);
  await expect(cards.nth(0)).toContainText("대장");
  await expect(cards.nth(1)).toContainText("반도체");
  await cards.nth(0).click();
  await expect(page).toHaveURL(/\/heatmap$/);
});

test("수급 상위는 외국인·기관 순매수 상위를 탭 없이 나란히 보이고 종목을 누르면 작업 영역 차트로 보낸다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const investors = home.locator("[data-home-section='investors']");
  await investors.scrollIntoViewIfNeeded();
  await expect(investors.getByRole("tab")).toHaveCount(0);
  const foreign = investors.locator("[data-home-ranking-list='foreignNetBuy']");
  const institution = investors.locator("[data-home-ranking-list='institutionNetBuy']");
  await expect(foreign).toContainText("외국인 순매수 상위");
  await expect(institution).toContainText("기관 순매수 상위");
  await expect(foreign.locator("[data-home-symbol='005930']")).toContainText("+1,200억");
  await expect(institution.locator("[data-home-symbol='028260']")).toContainText("삼성물산");
  const boxes = await investors.locator(".home-pair-grid").evaluate((grid) =>
    [...grid.querySelectorAll("[data-home-ranking-list]")].map((list) => {
      const rect = list.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right };
    }),
  );
  expect(boxes).toHaveLength(2);
  expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThanOrEqual(1);
  expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.right - 1);

  await foreign.locator("[data-home-symbol='000660']").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toContainText("SK하이닉스");
});

test("ETF 자금 유입은 5일 순유입이 많은 ETF를 운용사와 함께 보이고 누르면 그 ETF 화면으로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const etf = home.locator("[data-home-section='etf']");
  await etf.scrollIntoViewIfNeeded();
  const rows = etf.locator("[data-home-etf]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-home-etf", "091160");
  await expect(rows.nth(0)).toContainText("KODEX 반도체");
  await expect(rows.nth(0)).toContainText("삼성자산운용");
  await expect(rows.nth(0)).toContainText("+520억");
  await expect(rows.nth(1)).toContainText("SOL 코리아메가테크액티브");
  await expect(etf).not.toContainText("KODEX 200");
  await rows.nth(0).click();
  await expect(page).toHaveURL(/\/etf\?code=091160$/);
});

test("테마·수급 상위·ETF 조회는 각 구획이 화면에 들어오기 전에는 나가지 않는다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  await fixedWait(page, 400, "아래 구획이 화면 밖일 때 테마·수급·ETF 요청이 늦게라도 나가지 않는지 확인");
  expect({ themes: askedThemes(scenario), netBuy: askedNetBuy(scenario), etf: askedEtf(scenario) }).toEqual({ themes: 0, netBuy: 0, etf: 0 });

  await home.locator("[data-home-section='themes']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-theme]").first()).toBeVisible();
  expect(askedThemes(scenario)).toBeGreaterThan(0);

  await home.locator("[data-home-section='investors']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-ranking-list='foreignNetBuy'] [data-home-symbol='005930']")).toBeVisible();
  expect(askedNetBuy(scenario)).toBeGreaterThanOrEqual(2);

  await home.locator("[data-home-section='etf']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-etf]").first()).toBeVisible();
  expect(askedEtf(scenario)).toBeGreaterThan(0);

  await home.locator("[data-home-section='themes']").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-sections-2a.png") });
});

test("테마·수급 상위·ETF는 실패와 빈 응답에서 안내 문구를 보이고 깨지지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  const unavailable = { status: 503, body: { error: { code: "kiwoom_unavailable", message: "받지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } };
  scenario.on("/api/heatmap/board", () => unavailable);
  scenario.on(
    (url, request) =>
      url.pathname === "/api/rankings" &&
      request.method() === "POST" &&
      (request.postDataJSON() as RankingRequest).ranking.kind === "investorNetBuy",
    () => unavailable,
  );
  scenario.on("/api/etf/flows", (request) => {
    const url = new URL(request.url());
    return {
      body: {
        status: { state: "ready", configured: true, latestDate: "2026-11-06", firstDate: "2026-10-01", collectedDays: 25, backfillTargetDays: 250, lastAttemptAt: null, message: null },
        window: Number(url.searchParams.get("window") ?? "5"),
        direction: "inflow",
        scope: "all",
        sort: "amount",
        fromDate: null,
        toDate: null,
        summary: { totalEtfCount: 0, totalAumWon: 0, totalNetFlowWon: 0, inflowEtfCount: 0, outflowEtfCount: 0, inflowTotalWon: 0, outflowTotalWon: 0, topInflowCode: null, topInflowName: null, topInflowWon: null, topOutflowCode: null, topOutflowName: null, topOutflowWon: null },
        rows: [],
      },
    };
  });

  const home = await openHome(page);
  for (const section of ["themes", "investors", "etf"]) await home.locator(`[data-home-section='${section}']`).scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-section='themes']")).toContainText("테마를 받지 못했습니다");
  await expect(home.locator("[data-home-ranking-list='foreignNetBuy']")).toContainText("순위를 받지 못했습니다");
  await expect(home.locator("[data-home-ranking-list='institutionNetBuy']")).toContainText("순위를 받지 못했습니다");
  await expect(home.locator("[data-home-section='etf']")).toContainText("자금이 들어온 ETF가 없습니다");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("공개 모드 로그아웃 홈은 키움 테마·ETF 유입·수급 상위를 로그인 안내 없이 보이고 개인 테마는 읽지 않는다", async ({ page, scenario }) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  serveNetBuy(scenario);
  scenario.kiwoomCatalog = FAKE_KIWOOM_CATALOG;
  scenario.documents.saveHeatmapThemes(HEATMAP_THEMES);
  scenario.publicMode.enable(null);

  const home = await openHome(page);
  for (const section of ["themes", "investors", "etf"]) await home.locator(`[data-home-section='${section}']`).scrollIntoViewIfNeeded();

  const themes = home.locator("[data-home-section='themes']");
  const themeCards = themes.locator("[data-home-theme]");
  await expect(themeCards.first()).toBeVisible();
  const themeIds = await themeCards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-home-theme") ?? ""));
  expect(themeIds.length).toBeGreaterThan(0);
  expect(themeIds.every((id) => id.startsWith("kiwoom-"))).toBe(true);
  await expect(themes).not.toContainText("로그인하면");

  const boardRequests = scenario.requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === "/api/heatmap/board");
  expect(boardRequests.length).toBeGreaterThan(0);
  expect(boardRequests.every((url) => url.searchParams.get("source") === "kiwoom")).toBe(true);

  const etf = home.locator("[data-home-section='etf']");
  const etfRows = etf.locator("[data-home-etf]");
  await expect(etfRows.first()).toBeVisible();
  await expect(etf.locator("[data-home-etf='091160']")).toContainText("KODEX 반도체");
  await expect(etf).not.toContainText("로그인하면");
  expect(askedEtf(scenario)).toBeGreaterThan(0);

  await expect(home.locator("[data-home-ranking-list='foreignNetBuy'] [data-home-symbol='005930']")).toBeVisible();
});

test("공개 모드 로그인 홈은 오늘의 테마에 키움 카탈로그 대신 내 테마 문서를 source 없이 요청해 보인다", async ({ page, scenario }) => {
  const session: PublicSession = {
    provider: "google",
    createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000,
  };
  void new CommunityFixture(scenario, { session, posts: [] });
  serveMarketRankings(scenario);
  serveNetBuy(scenario);
  scenario.documents.saveHeatmapThemes(HEATMAP_THEMES);
  scenario.kiwoomCatalog = FAKE_KIWOOM_CATALOG;
  scenario.publicMode.enable(session);

  const home = await openHome(page);
  const themes = home.locator("[data-home-section='themes']");
  await themes.scrollIntoViewIfNeeded();

  const themeCards = themes.locator("[data-home-theme]");
  await expect(themeCards).toHaveCount(2);
  const themeIds = await themeCards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-home-theme") ?? ""));
  expect(new Set(themeIds)).toEqual(new Set(["holding", "chips"]));
  expect(themeIds.every((id) => !id.startsWith("kiwoom-"))).toBe(true);

  const boardRequests = scenario.requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === "/api/heatmap/board");
  expect(boardRequests.length).toBeGreaterThan(0);
  expect(boardRequests.every((url) => url.searchParams.get("source") === null)).toBe(true);
});
