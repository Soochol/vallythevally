import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { serveMarketRankings } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, expect, test } from "./harness";
import { PHONE } from "./phone";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000,
  nickname: "시황독자",
};

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

async function saveShot(page: Page, filename: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename), fullPage: true });
}

test("데스크톱 /home은 오늘 시장 4개 섹션·지수 차트·투자자 수급·순위 4탭·업종 지도·커뮤니티를 가로 넘침 없이 그린다", async ({
  page,
  scenario,
}) => {
  const community = new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "p-popular-1",
        title: "코스피 반도체 업황과 외국인 수급 정리",
        category: "analysis",
        symbols: ["005930", "000660"],
        voteCount: 31,
        commentCount: 9,
        editorPick: true,
      }),
      makeSamplePost({
        id: "p-popular-2",
        title: "코스닥 바이오 변동성 체크 포인트",
        category: "strategy",
        symbols: ["196170"],
        voteCount: 18,
        commentCount: 4,
      }),
      makeSamplePost({
        id: "p-notice-1",
        kind: "notice",
        category: "notice",
        title: "장중 시세 연결 점검 안내",
        symbols: [],
        pinnedNotice: true,
        authorName: "운영팀",
        authorIsOperator: true,
      }),
    ],
  });
  void community;
  serveMarketRankings(scenario);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home).toBeVisible();
  await expect(page.getByRole("link", { name: "작업 영역 열기", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "페이지 바로가기" })).toHaveCount(0);

  const market = home.locator("[data-home-section='market']");
  const ranking = home.locator("[data-home-section='ranking']");
  const sectors = home.locator("[data-home-section='sectors']");
  const communitySection = home.locator("[data-home-section='community']");

  await expect(market).toBeVisible();
  await expect(ranking).toBeVisible();
  await expect(sectors).toBeVisible();
  await expect(communitySection).toBeVisible();

  await expect(home).toContainText("11월 9일 (월)");
  await expect(market.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(market.locator("svg.home-intraday-svg")).toBeVisible();
  await expect(market.locator("[data-home-index='kospi']")).toContainText("2,650.12");
  await expect(market.locator("[data-home-index='kosdaq']")).toContainText("850.50");
  await expect(market.locator("[data-home-index='vkospi']")).toContainText("18.40");
  await expect(market.locator("[data-investor='foreign']")).toContainText("+1.2조");
  await expect(market.locator("[data-investor='program']")).toContainText("+30억");

  await market.getByRole("tab", { name: "코스닥", exact: true }).click();
  await expect(market.getByTestId("home-index-level")).toHaveText("850.50");
  await expect(market).toContainText("코스닥 투자자 순매수");
  await market.getByRole("tab", { name: "코스피", exact: true }).click();
  await expect(market.getByTestId("home-index-level")).toHaveText("2,650.12");

  await expect(ranking.locator("[data-home-symbol='005930']")).toContainText("삼성전자");
  await ranking.getByRole("tab", { name: "상승", exact: true }).click();
  await expect(ranking.locator("[data-home-symbol='000660']")).toContainText("SK하이닉스");
  await ranking.getByRole("tab", { name: "하락", exact: true }).click();
  await expect(ranking.locator("[data-home-symbol='051910']")).toContainText("LG화학");
  await ranking.getByRole("tab", { name: "고래", exact: true }).click();
  await expect(ranking).toHaveAttribute("data-home-ranking-tab", "whale");
  await ranking.getByRole("tab", { name: "거래대금", exact: true }).click();
  await expect(ranking.locator("[data-home-symbol='005930']")).toBeVisible();

  await expect(sectors.locator("[data-sector-code='013']")).toBeVisible();
  await expect(sectors.locator("[data-sector-code='021']")).toBeVisible();

  await expect(communitySection.getByRole("link", { name: "코스피 반도체 업황과 외국인 수급 정리" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "운영 추천", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board?feed=picks");
  await communitySection.getByRole("tab", { name: "공지", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board?cat=notice");
  await expect(communitySection.getByRole("link", { name: "장중 시세 연결 점검 안내" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "인기", exact: true }).click();

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(1440);
  await page.evaluate(() => {
    document.querySelector(".page-stage")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  });
  await saveShot(page, "home-market-brief-loaded.png");
});

test("홈 투자자 수급 점 색상은 다크·라이트 테마 모두 지정 RGB와 일치한다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.goto("/home");
  const market = page.getByTestId("logged-in-home").locator("[data-home-section='market']");
  await expect(market.locator(".home-inv-dot[data-subject='foreign']")).toBeVisible();

  const expectedColors = [
    ["foreign", "rgb(236, 156, 121)"],
    ["institution", "rgb(143, 121, 221)"],
    ["individual", "rgb(97, 189, 212)"],
  ] as const;

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [subject, color] of expectedColors) {
      await expect(market.locator(`.home-inv-dot[data-subject="${subject}"]`)).toHaveCSS("background-color", color);
    }
  }
});

test("각 섹션의 더 보기 링크는 대상 페이지로 이동하고, 순위 종목을 누르면 작업 영역 연동 차트로 보낸다", async ({
  page,
  scenario,
}) => {
  serveMarketRankings(scenario);
  await page.goto("/home");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();

  await page.locator("[data-home-section='market'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/market$/);

  await page.goto("/home");
  await page.locator("[data-home-section='ranking'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/market\?view=breadth$/);

  await page.goto("/home");
  await page.locator("[data-home-section='sectors'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/heatmap$/);

  await page.goto("/home");
  await page.locator("[data-home-section='community'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/board$/);

  await page.goto("/home");
  const ranking = page.locator("[data-home-section='ranking']");
  await ranking.getByRole("tab", { name: "상승", exact: true }).click();
  const hynixRow = ranking.locator("[data-home-symbol='000660']");
  await expect(hynixRow).toBeVisible();
  await hynixRow.click();

  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toContainText("SK하이닉스");
});

test("빈 응답과 오류 응답에서도 각 섹션이 깨지지 않고 안내 문구를 보인다", async ({
  page,
  scenario,
}) => {
  scenario.publicMode.enable(SESSION);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({ body: [] }),
  );
  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") === "IDX:001" || url.searchParams.get("symbol") === "IDX:101"),
    (request) => {
      const url = new URL(request.url());
      return {
        body: {
          symbol: url.searchParams.get("symbol"),
          venue: null,
          period: url.searchParams.get("period") ?? "1m",
          bars: [],
          current: null,
          nextBefore: null,
          seq: null,
        },
      };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/market-overview/index",
    (request) => {
      const market = new URL(request.url()).searchParams.get("market") === "kosdaq" ? "kosdaq" : "kospi";
      return {
        body: {
          context: { market, phase: "closed", receivedAt: 1_794_185_400, source: "kiwoom" },
          index: { status: "failed", code: "kiwoom_unavailable", message: "시세 없음", reason: null, retryAt: null, manualActionRequired: false },
          investors: { status: "failed", code: "kiwoom_unavailable", message: "수급 없음", reason: null, retryAt: null, manualActionRequired: false },
        },
      };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/market-overview/flow",
    (request) => {
      const market = new URL(request.url()).searchParams.get("market") === "kosdaq" ? "kosdaq" : "kospi";
      return {
        body: {
          context: { market, phase: "closed", receivedAt: 1_794_185_400, source: "kiwoom" },
          period: "5",
          investors: { status: "ok", value: [] },
          program: { status: "ok", value: [] },
        },
      };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/market-overview/sectors",
    () => ({
      body: {
        context: { market: "kospi", phase: "closed", receivedAt: 1_794_185_400, source: "kiwoom" },
        sectors: { status: "ok", value: [] },
        flows: { status: "ok", value: [] },
      },
    }),
  );
  scenario.on(
    (url, request) => url.pathname === "/api/rankings" && request.method() === "POST",
    () => ({
      status: 503,
      body: {
        error: {
          code: "kiwoom_unavailable",
          message: "시세를 받지 못했습니다",
          reason: null,
          retryAt: null,
          manualActionRequired: false,
        },
      },
    }),
  );

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home).toBeVisible();
  await expect(home.locator("[data-home-section='market']").getByTestId("home-index-level")).toHaveText("—");
  await expect(home.locator("[data-home-section='market']")).toContainText("장중 지수 자료가 없습니다");
  await expect(home.locator("[data-home-section='market'] [data-investor='foreign']")).toContainText("—");
  await expect(home.locator("[data-home-section='ranking']")).toContainText("순위를 받지 못했습니다");
  await expect(home.locator("[data-home-section='sectors']")).toContainText("표시할 업종이 없습니다");
  await expect(home.locator("[data-home-section='community']")).toContainText("아직 올라온 분석 글이 없습니다");

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(1440);
  await saveShot(page, "home-market-brief-empty.png");
});

const SIGNED_OUT_ROUTE_SLICES = [
  { name: "홈·주요 화면", routes: ["/", "/home", "/market", "/heatmap"] },
  { name: "보조·커뮤니티 화면", routes: ["/etf", "/journal", "/backtest", "/board"] },
] as const;

const ALL_SIGNED_OUT_ROUTES = ["/", "/home", "/market", "/heatmap", "/etf", "/journal", "/backtest", "/board"] as const;

test("로그아웃 데스크톱 리다이렉트 묶음은 대상 경로 8개를 빠짐없이 담는다", () => {
  const flat = SIGNED_OUT_ROUTE_SLICES.flatMap((slice) => slice.routes);
  expect(flat).toEqual([...ALL_SIGNED_OUT_ROUTES]);
  for (const slice of SIGNED_OUT_ROUTE_SLICES) {
    expect(slice.routes.length).toBeLessThanOrEqual(4);
  }
});

for (const slice of SIGNED_OUT_ROUTE_SLICES) {
  test(`공개 모드 로그아웃 데스크톱(${slice.name})은 어느 경로로 와도 /home으로 보내고 로그인 단추와 4개 섹션을 보인다`, async ({
    page,
    scenario,
  }) => {
    scenario.publicMode.enable(null);
    for (const route of slice.routes) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/home$/);
      const home = page.getByTestId("logged-in-home");
      await expect(home).toBeVisible();
      await expect(page.getByTestId("landing")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
      await expect(page.getByTestId("account-menu-button")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "옆 막대" })).toHaveCount(0);
      for (const section of ["market", "ranking", "sectors", "community"]) {
        await expect(home.locator(`[data-home-section='${section}']`)).toBeVisible();
      }
    }
  });
}

test("공개 모드 로그아웃 데스크톱 /home은 4개 카드 실자료를 모두 2xx로 불러오고 금지 API를 부르지 않는다", async ({
  page,
  scenario,
}) => {
  const community = new CommunityFixture(scenario, {
    session: null,
    posts: [
      makeSamplePost({
        id: "p-signed-out-1",
        title: "코스피 반도체 업황과 외국인 수급 정리",
        category: "analysis",
        symbols: ["005930", "000660"],
        voteCount: 31,
        commentCount: 9,
        editorPick: true,
      }),
    ],
  });
  void community;
  serveMarketRankings(scenario);

  const responses: Array<{ method: string; pathname: string; status: number }> = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) {
      responses.push({ method: response.request().method(), pathname: url.pathname, status: response.status() });
    }
  });

  await page.goto("/home");
  await expect(page).toHaveURL(/\/home$/);
  const home = page.getByTestId("logged-in-home");
  await expect(home).toBeVisible();
  await expect(page.getByTestId("landing")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
  await expect(page.getByTestId("account-menu-button")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "옆 막대" })).toHaveCount(0);

  const market = home.locator("[data-home-section='market']");
  const ranking = home.locator("[data-home-section='ranking']");
  const sectors = home.locator("[data-home-section='sectors']");
  const communitySection = home.locator("[data-home-section='community']");

  await expect(market.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(market.locator("svg.home-intraday-svg")).toBeVisible();
  await expect(market.locator("[data-investor='foreign']")).toContainText("+1.2조");
  await expect(ranking.locator("[data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(sectors.locator("[data-sector-code='013']")).toBeVisible();
  await expect(sectors.locator("[data-sector-code='021']")).toBeVisible();
  await expect(communitySection.getByRole("link", { name: "코스피 반도체 업황과 외국인 수급 정리" })).toBeVisible();

  const homeDataPaths = new Set([
    "/api/market-overview/index",
    "/api/market-overview/flow",
    "/api/market-overview/sectors",
    "/api/rankings",
    "/api/bars",
    "/api/quotes",
    "/v1/community/posts",
  ]);
  const homeResponses = responses.filter(
    (entry) => homeDataPaths.has(entry.pathname) || /^\/api\/symbols\/[^/]+$/.test(entry.pathname),
  );
  for (const required of homeDataPaths) {
    expect(homeResponses.some((entry) => entry.pathname === required)).toBe(true);
  }
  expect(homeResponses.every((entry) => entry.status >= 200 && entry.status < 300)).toBe(true);

  const forbiddenPrefixes = [
    "/api/system",
    "/api/account",
    "/api/trading",
    "/v1/documents",
    "/v1/tickets",
    "/v1/community/inbox",
    "/v1/live",
  ];
  const forbiddenCalls = scenario.requests
    .map((request) => new URL(request.url()).pathname)
    .filter((pathname) => forbiddenPrefixes.some((prefix) => pathname.startsWith(prefix)));
  expect(forbiddenCalls).toEqual([]);
  expect(scenario.live.opened).toBe(0);

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(1440);
  await page.evaluate(() => {
    document.querySelector(".page-stage")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  });
  await saveShot(page, "signed-out-home-desktop.png");
});

test("공개 모드 로그인 뒤 데스크톱은 /home으로 이동하고, 이미 로그인된 채 /로 오면 작업 영역을 유지하며, 모바일은 /에 남는다", async ({
  page,
  browser,
  scenario,
}) => {
  scenario.publicMode.enable(null);
  scenario.on("/v1/session/google/start", () => {
    scenario.publicMode.enable(SESSION);
    return { status: 302, headers: { location: "/" }, text: "" };
  });

  await page.goto("/");
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByTestId("landing")).toHaveCount(0);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("button", { name: "Google로 로그인", exact: true }).click();

  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByTestId("account-menu-button")).toBeVisible();
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBeNull();

  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const mobileContext = await browser.newContext(PHONE);
  try {
    await scenario.install(mobileContext);
    scenario.publicMode.enable(null);
    const mobilePage = await mobileContext.newPage();
    await mobilePage.goto("/");
    await expect(mobilePage.getByTestId("landing")).toBeVisible();
    await mobilePage.getByRole("button", { name: "로그인", exact: true }).click();
    await mobilePage.getByRole("button", { name: "Google로 로그인", exact: true }).click();

    await expect(mobilePage).toHaveURL(/\/$/);
    await expect(mobilePage.locator("[data-phone-pane='home']")).toBeVisible();
  } finally {
    await mobileContext.close();
  }
});
