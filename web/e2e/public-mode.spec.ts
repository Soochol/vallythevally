import type { Page } from "@playwright/test";
import { expect, pollSaved, test, type Scenario } from "./harness";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const landing = (page: Page) => page.getByTestId("landing");
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

function listenerOnlyForbidden(scenario: Scenario) {
  const forbidden = scenario.requests.map(pathOf).filter((p) => p.startsWith("/api/bars") || p === "/api/quotes" || p.startsWith("/api/system/") || p.startsWith("/api/account") || p.startsWith("/api/trading/") || p.startsWith("/api/accumulate"));
  expect(forbidden).toEqual([]);
  expect(scenario.live.opened).toBe(0);
}

test("Google·네이버 단추는 브라우저 로그인 시작 경로로 최상위 이동하고 로그인 전에는 금지 API를 부르지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/");
  await expect(landing(page)).toBeVisible();
  expect(scenario.requests.filter((r) => pathOf(r) === "/v1/session")).toHaveLength(1);
  listenerOnlyForbidden(scenario);

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const started = page.waitForRequest((request) => pathOf(request) === "/v1/session/google/start");
  await page.getByRole("button", { name: "Google로 로그인" }).click();
  const request = await started;
  expect(request.isNavigationRequest()).toBe(true);
  expect(request.frame()).toBe(page.mainFrame());
  expect(request.method()).toBe("GET");
});

test("로그인 뒤 순위 창·히트맵·공개 불가 창이 금지 경로 호출 없이 동작한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  serveRankings(scenario, { rows: () => rankingRows(30), pageSize: 30 });
  await page.goto("/");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await expect(page.getByTestId("public-unavailable").first()).toContainText("실시간·차트 연결은 준비 중입니다");
  await expect(page.locator("[data-chart-panel-toggle]")).toHaveCount(0);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).locator('.hm-list-row[data-code="005930"]')).toContainText("+2.00%");
  await expect(page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "모으기", exact: true })).toHaveCount(0);
  await page.goto("/accumulate");
  await expect(page).toHaveURL(/\/$/);
  listenerOnlyForbidden(scenario);
});

const documentWrites = (scenario: Scenario) => scenario.requests.filter((r) => r.method() !== "GET").map((r) => `${r.method()} ${pathOf(r)}`);
const watchlistSymbols = (scenario: Scenario) => (scenario.publicMode.documents.body("watchlists", "main") as { lists: { symbols: string[] }[] }).lists[0]!.symbols;

test("관심종목 저장은 /v1/documents로 가고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930", "086520", "000660"] }] });
  const rows = () => page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await page.goto("/");
  await expect.poll(rows).toEqual(["005930", "086520", "000660"]);
  await page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="000660"] [data-main]').press("Alt+ArrowUp");
  await pollSaved(() => watchlistSymbols(scenario)).toEqual(["005930", "000660", "086520"]);
  expect(documentWrites(scenario)).toContain("PUT /v1/documents/watchlists/main");
  expect(documentWrites(scenario).filter((w) => w.includes("/api/"))).toEqual([]);

  await page.reload();
  await expect.poll(rows).toEqual(["005930", "000660", "086520"]);
});

test("히트맵 테마는 revision이 든 HeatmapThemes 본문 그대로 heatmap_themes 문서에 저장된다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["005930", "000660", "028260"] }] });
  await page.goto("/heatmap");
  const list = page.getByRole("main", { name: "히트맵", exact: true }).getByRole("region", { name: "반도체 목록" });
  const rowOf = (code: string) => list.locator(`.hm-list-row[data-code="${code}"]`);
  await rowOf("000660").dragTo(rowOf("028260"), { targetPosition: { x: 40, y: 2 } });
  await pollSaved(() => scenario.publicMode.documents.body("heatmap_themes", "main")).toMatchObject({ themes: [{ id: "chips", name: "반도체", symbols: ["000660", "028260", "005930"] }] });
  const body = scenario.publicMode.documents.body("heatmap_themes", "main") as { revision: number };
  expect(body.revision).toBeGreaterThan(100);
  expect(documentWrites(scenario)).toContain("PUT /v1/documents/heatmap_themes/main");
  expect(documentWrites(scenario).filter((w) => w.includes("/api/"))).toEqual([]);
});
