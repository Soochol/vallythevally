import { mkdir } from "node:fs/promises";
import path from "node:path";
import { CommunityFixture } from "./fixtures/community";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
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
const askedRiver = (scenario: Scenario) => asked(scenario, "/api/etf/river");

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

test("ETF 자금 흐름은 묶음을 그 자리에서 펼치고 ETF는 ETF 화면으로, 종목은 차트로 간다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  const river = homeSection(home, "funds");
  await river.scrollIntoViewIfNeeded();
  await river.locator('.eb-river-node[data-column="1"][data-side="in"]', { hasText: "반도체" }).click();
  await expect(river.getByRole("button", { name: "반도체 닫기" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await river.getByRole("button", { name: /^KODEX 반도체, 들어온 돈/ }).click();
  await expect(page).toHaveURL(/\/etf\?code=091160$/);
  await page.goBack();
  await river.scrollIntoViewIfNeeded();
  await river.getByRole("button", { name: /^삼성전자, 들어온 돈/ }).click();
  await expect(page).toHaveURL(/\/chart$/);
});

test("ETF 조회는 그 구획이 화면에 들어오기 전에는 나가지 않고 테마는 처음부터 받는다", async ({ page, scenario }) => {
  seedSections(scenario);
  const home = await openHome(page);
  await expect.poll(() => askedThemes(scenario)).toBeGreaterThan(0);
  await fixedWait(page, 400, "아래 구획이 화면 밖일 때 ETF 요청이 늦게라도 나가지 않는지 확인");
  expect(askedRiver(scenario)).toBe(0);

  await homeSection(home, "themes").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-story-pick]").first()).toBeVisible();

  await homeSection(home, "funds").scrollIntoViewIfNeeded();
  await expect(homeSection(home, "funds").locator(".eb-river-node").first()).toBeVisible();
  expect(askedRiver(scenario)).toBeGreaterThan(0);

  await homeSection(home, "themes").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-sections-2a.png") });
});

test("테마·ETF는 실패에서 안내 문구를 보이고 깨지지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  const unavailable = { status: 503, body: { error: { code: "kiwoom_unavailable", message: "받지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } };
  scenario.on("/api/heatmap/board", () => unavailable);
  scenario.on("/api/etf/river", () => unavailable);

  const home = await openHome(page);
  for (const section of ["themes", "funds"] as const) await homeSection(home, section).scrollIntoViewIfNeeded();
  await expect(homeSection(home, "themes")).toContainText("테마를 받지 못했습니다");
  await expect(homeSection(home, "funds")).toContainText("ETF 자금 자료를 받지 못했습니다");
  expect(await pageFitsWidth(page)).toBe(true);
});

function signOut(scenario: Scenario): void {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  seedSections(scenario);
  scenario.recommendedThemes = { revision: 7, themes: [{ id: "shared", name: "추천 반도체", symbols: ["005930", "000660"] }] };
  scenario.publicMode.enable(null);
}

test("로그아웃 홈의 오늘의 테마는 게시된 추천 테마만 읽는다", async ({ page, scenario }) => {
  signOut(scenario);
  const themes = homeSection(await openHome(page), "themes");
  await themes.scrollIntoViewIfNeeded();
  await expect(themes.locator("[data-story-pick]")).toHaveText([/추천 반도체/]);
  const sources = scenario.requests.map((request) => new URL(request.url())).filter((url) => url.pathname === "/api/heatmap/board").map((url) => url.searchParams.get("source"));
  expect(new Set(sources)).toEqual(new Set(["recommended"]));
});

test("로그아웃 홈도 ETF 강물을 보이고, ETF를 누르면 로그인 창이 열린다", async ({ page, scenario }) => {
  signOut(scenario);
  const river = homeSection(await openHome(page), "funds");
  await river.scrollIntoViewIfNeeded();
  await river.getByRole("button", { name: /^KODEX 반도체, 들어온 돈/ }).click();
  await expect(page.getByRole("dialog", { name: "로그인", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test.describe("휴대폰 폭의 로그아웃 홈", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("ETF 강물은 묶음까지만 그리고, 누른 묶음 아래에 ETF를 펼친다", async ({ page, scenario }) => {
    signOut(scenario);
    const river = homeSection(await openHome(page), "funds");
    await river.scrollIntoViewIfNeeded();
    const theme = river.getByRole("button", { name: /^반도체, 들어온 돈/ });
    await expect(theme).toHaveAttribute("aria-expanded", "false");
    await expect(river.locator(".eb-river-node")).toHaveCount(0);
    await theme.click();
    await expect(theme).toHaveAttribute("aria-expanded", "true");
    expect(await pageFitsWidth(page)).toBe(true);
    await river.getByRole("button", { name: /KODEX 반도체/ }).click();
    await expect(page.getByRole("dialog", { name: "로그인", exact: true })).toBeVisible();
  });

  test("첫 화면을 지나 내려가도 상단 바의 로그인 단추가 화면 안에 있다", async ({ page, scenario }) => {
    signOut(scenario);
    const home = await openHome(page);
    await homeSection(home, "breadth").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("topbar-index")).toBeHidden();
    const login = (await page.getByRole("button", { name: "로그인", exact: true }).boundingBox())!;
    expect(login.x + login.width).toBeLessThanOrEqual(390);
  });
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
