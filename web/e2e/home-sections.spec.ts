import { mkdir } from "node:fs/promises";
import path from "node:path";
import { FAKE_KIWOOM_CATALOG } from "../dev/fakeHeatmapBoard";
import { CommunityFixture } from "./fixtures/community";
import { HEATMAP_TABLE, HEATMAP_THEMES, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { homeSection, openHome, pageFitsWidth } from "./fixtures/home-page";
import { serveMarketRankings } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, fixedWait, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

function seedSections(scenario: Scenario): string[] {
  serveMarketRankings(scenario);
  return seedHeatmapThemes(scenario, HEATMAP_TABLE);
}

const asked = (scenario: Scenario, pathname: string): number =>
  scenario.requests.filter((request) => new URL(request.url()).pathname === pathname).length;
const askedThemes = (scenario: Scenario) => asked(scenario, "/api/heatmap/board");
const askedEtf = (scenario: Scenario) => asked(scenario, "/api/etf/flows");

test("이유가 없는 날의 오늘의 테마는 가중 등락률 높은 순으로 테마를 놓고, 고른 테마의 종목을 누르면 차트로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  const picks = themes.locator("[data-story-pick]");
  await expect(picks).toHaveCount(2);
  await expect(picks.nth(0)).toHaveAttribute("data-story-pick", "theme:holding");
  await expect(picks.nth(0)).toContainText("지주");
  await expect(picks.nth(0).locator("b")).toHaveAttribute("data-tone", "up");
  await expect(themes.getByRole("heading", { level: 3 })).toHaveText("지주");
  await picks.nth(1).click();
  await expect(themes.getByRole("heading", { level: 3 })).toHaveText("반도체");
  await themes.locator("[data-home-symbol='000660']").click();
  await expect(page).toHaveURL(/\/chart$/);
});

test("ETF 자금 유입은 5일 순유입이 많은 ETF를 순유입 금액과 함께 보이고 누르면 그 ETF 화면으로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const etf = homeSection(home, "funds");
  await etf.scrollIntoViewIfNeeded();
  const rows = etf.locator("[data-home-etf]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-home-etf", "091160");
  await expect(rows.nth(0)).toContainText("KODEX 반도체");
  await expect(rows.nth(0)).toContainText("+520억");
  await expect(rows.nth(1)).toContainText("SOL 코리아메가테크액티브");
  await expect(etf).not.toContainText("KODEX 200");
  await rows.nth(0).click();
  await expect(page).toHaveURL(/\/etf\?code=091160$/);
});

test("ETF 조회는 그 구획이 화면에 들어오기 전에는 나가지 않고 테마는 처음부터 받는다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  await expect.poll(() => askedThemes(scenario)).toBeGreaterThan(0);
  await fixedWait(page, 400, "아래 구획이 화면 밖일 때 ETF 요청이 늦게라도 나가지 않는지 확인");
  expect(askedEtf(scenario)).toBe(0);

  await homeSection(home, "themes").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-story-pick]").first()).toBeVisible();

  await homeSection(home, "funds").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-etf]").first()).toBeVisible();
  expect(askedEtf(scenario)).toBeGreaterThan(0);

  await homeSection(home, "themes").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-sections-2a.png") });
});

test("고래 체결이 없으면 그 칸을 접고, 여러 ETF가 함께 담은 종목은 ETF 수와 함께 보여 누르면 차트로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const funds = homeSection(home, "funds");
  await funds.scrollIntoViewIfNeeded();
  const picks = funds.getByTestId("home-etf-accumulation");
  await expect(picks.locator("[data-home-symbol='000660']")).toContainText("ETF 2개");
  await expect(picks.locator("[data-home-symbol='000660']")).toContainText("TIME 미국나스닥100액티브 외 1개");
  await expect(funds.locator("[data-home-ranking-list='whale']")).toHaveCount(0);
  await expect(funds.getByRole("heading", { name: "ETF에 들어온 자금" })).toBeVisible();
  await picks.locator("[data-home-symbol='000660']").click();
  await expect(page).toHaveURL(/\/chart$/);
});

test("테마·ETF는 실패와 빈 응답에서 안내 문구를 보이고 깨지지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  const unavailable = { status: 503, body: { error: { code: "kiwoom_unavailable", message: "받지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } };
  scenario.on("/api/heatmap/board", () => unavailable);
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
  for (const section of ["themes", "funds"] as const) await homeSection(home, section).scrollIntoViewIfNeeded();
  await expect(homeSection(home, "themes")).toContainText("테마를 받지 못했습니다");
  await expect(homeSection(home, "funds")).toContainText("자금이 들어온 ETF가 없습니다");
  expect(await pageFitsWidth(page)).toBe(true);
});

test("공개 모드 로그아웃 홈은 키움 테마·ETF 유입을 로그인 안내 없이 보이고 개인 테마는 읽지 않는다", async ({ page, scenario }) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  scenario.kiwoomCatalog = FAKE_KIWOOM_CATALOG;
  scenario.documents.saveHeatmapThemes(HEATMAP_THEMES);
  scenario.publicMode.enable(null);

  const home = await openHome(page);
  for (const section of ["themes", "funds"] as const) await homeSection(home, section).scrollIntoViewIfNeeded();

  const themes = homeSection(home, "themes");
  const themeCards = themes.locator("[data-story-pick^='theme:']");
  await expect(themeCards.first()).toBeVisible();
  const themeIds = await themeCards.evaluateAll((nodes) => nodes.map((node) => (node.getAttribute("data-story-pick") ?? "").slice("theme:".length)));
  expect(themeIds.length).toBeGreaterThan(0);
  expect(themeIds.every((id) => id.startsWith("kiwoom-"))).toBe(true);
  await expect(themes).not.toContainText("로그인하면");

  const boardRequests = scenario.requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === "/api/heatmap/board");
  expect(boardRequests.length).toBeGreaterThan(0);
  expect(boardRequests.every((url) => url.searchParams.get("source") === "kiwoom")).toBe(true);

  const etf = homeSection(home, "funds");
  const etfRows = etf.locator("[data-home-etf]");
  await expect(etfRows.first()).toBeVisible();
  await expect(etf.locator("[data-home-etf='091160']")).toContainText("KODEX 반도체");
  await expect(etf).not.toContainText("로그인하면");
  expect(askedEtf(scenario)).toBeGreaterThan(0);
});

test("공개 모드 로그인 홈은 오늘의 테마에 키움 카탈로그 대신 내 테마 문서를 source 없이 요청해 보인다", async ({ page, scenario }) => {
  const session: PublicSession = {
    provider: "google",
    createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000,
  };
  void new CommunityFixture(scenario, { session, posts: [] });
  serveMarketRankings(scenario);
  seedHeatmapThemes(scenario, HEATMAP_TABLE);
  scenario.publicMode.enable(session);

  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();

  const themeCards = themes.locator("[data-story-pick^='theme:']");
  await expect(themeCards).toHaveCount(2);
  const themeIds = await themeCards.evaluateAll((nodes) => nodes.map((node) => (node.getAttribute("data-story-pick") ?? "").slice("theme:".length)));
  expect(new Set(themeIds)).toEqual(new Set(["holding", "chips"]));
  expect(themeIds.every((id) => !id.startsWith("kiwoom-"))).toBe(true);

  const boardRequests = scenario.requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === "/api/heatmap/board");
  expect(boardRequests.length).toBeGreaterThan(0);
  expect(boardRequests.every((url) => url.searchParams.get("source") === null)).toBe(true);
});
