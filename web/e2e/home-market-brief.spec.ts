import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { FAKE_KIWOOM_CATALOG } from "../dev/fakeHeatmapBoard";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { serveMarketRankings } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, expect, fixedWait, test } from "./harness";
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

test("데스크톱 /home은 히어로·시장 요약·돈 흐름·국내 주식 4목록·업종 지도·커뮤니티를 가로 넘침 없이 그린다", async ({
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

  const hero = home.locator("[data-home-section='hero']");
  const indices = home.locator("[data-home-section='indices']");
  const flow = home.locator("[data-home-section='flow']");
  const ranking = home.locator("[data-home-section='ranking']");
  const sectors = home.locator("[data-home-section='sectors']");
  const communitySection = home.locator("[data-home-section='community']");

  await expect(hero).toBeVisible();
  await expect(hero).toContainText("11월 9일 (월)");
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(hero.locator(".home-hero-change")).toContainText("+0.85%");
  await expect(hero.getByTestId("home-flow-sentence")).toHaveText("외국인이 1.2조 사고, 개인이 1.6조 팔았습니다");
  await expect(hero.locator("svg.home-intraday-svg")).toBeVisible();
  await expect(hero.getByRole("button", { name: "종목 이름이나 코드로 찾기" })).toBeVisible();
  await expect(hero.getByRole("group", { name: "거래대금 상위" }).locator("[data-home-tape-symbol='005930']")).toContainText("삼성전자");

  await indices.scrollIntoViewIfNeeded();
  await expect(indices.locator("[data-home-index]")).toHaveCount(4);
  await expect(indices.locator("[data-home-index='kospi']")).toContainText("2,650.12");
  await expect(indices.locator("[data-home-index='kosdaq']")).toContainText("850.50");
  await expect(indices.locator("[data-home-index='vkospi']")).toContainText("18.40");
  await expect(indices.locator("[data-home-index='tradeValue']")).toBeVisible();
  await expect(indices.locator("[data-home-index='kospi'] svg")).toBeVisible();
  await expect(indices.locator("[data-home-index='kosdaq'] svg")).toBeVisible();

  await flow.scrollIntoViewIfNeeded();
  await expect(flow.locator("[data-investor]")).toHaveCount(4);
  await expect(flow.locator("[data-investor='foreign']")).toContainText("+1.2조");
  await expect(flow.locator("[data-investor='program']")).toContainText("+30억");
  await expect(flow.locator("[data-home-section='sectors']")).toBeVisible();

  await hero.getByRole("tab", { name: "코스닥", exact: true }).click();
  await expect(hero.getByTestId("home-index-level")).toHaveText("850.50");
  await expect(flow).toContainText("코스닥 투자자 순매수");
  await hero.getByRole("tab", { name: "코스피", exact: true }).click();
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");

  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking.getByRole("tab")).toHaveCount(0);
  await expect(ranking.locator("[data-home-ranking-list]")).toHaveCount(4);
  const lists = ["tradeAmount", "whale", "gainers", "losers"] as const;
  for (const list of lists) await expect(ranking.locator(`[data-home-ranking-list='${list}']`)).toBeVisible();
  await expect(ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toContainText("SK하이닉스");
  await expect(ranking.locator("[data-home-ranking-list='losers'] [data-home-symbol='051910']")).toContainText("LG화학");
  await expect(ranking.locator("[data-home-ranking-list='gainers'] .home-rate-chip").first()).toHaveAttribute("data-tone", "up");
  await expect(ranking.locator("[data-home-ranking-list='losers'] .home-rate-chip").first()).toHaveAttribute("data-tone", "down");

  await expect(sectors.locator("[data-sector-code='013']")).toBeVisible();
  await expect(sectors.locator("[data-sector-code='021']")).toBeVisible();

  await expect(communitySection.getByRole("tab")).toHaveText(["인기", "공지"]);
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board");
  await expect(communitySection.getByRole("link", { name: "코스피 반도체 업황과 외국인 수급 정리" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "공지", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board?cat=notice");
  await expect(communitySection.getByRole("link", { name: "장중 시세 연결 점검 안내" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "인기", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board");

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
  const market = page.getByTestId("logged-in-home").locator("[data-home-section='flow']");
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

  await page.locator("[data-home-section='indices'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/market$/);

  await page.goto("/home");
  await page.locator("[data-home-section='ranking'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/market\?view=breadth$/);

  await page.goto("/home");
  await page.locator("[data-home-section='sectors'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/heatmap$/);

  await page.goto("/home");
  const communitySection = page.locator("[data-home-section='community']");
  for (const [tabLabel, expectedUrl] of [
    ["인기", /\/board$/],
    ["공지", /\/board\?cat=notice$/],
  ] as const) {
    await communitySection.getByRole("tab", { name: tabLabel, exact: true }).click();
    await communitySection.locator("a.home-more-link").click();
    await expect(page).toHaveURL(expectedUrl);
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "홈", exact: true }).click();
    await expect(page).toHaveURL(/\/home$/);
  }

  const ranking = page.locator("[data-home-section='ranking']");
  await ranking.scrollIntoViewIfNeeded();
  const hynixRow = ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']");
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
  await expect(home.locator("[data-home-section='hero']").getByTestId("home-index-level")).toHaveText("—");
  await expect(home.locator("[data-home-section='hero']")).toContainText("장중 지수 자료가 없습니다");
  await expect(home.getByTestId("home-flow-sentence")).toHaveCount(0);
  await expect(home.locator("[data-home-section='flow'] [data-investor='foreign']")).toContainText("—");
  await expect(home.locator("[data-home-ranking-list='tradeAmount']")).toContainText("순위를 받지 못했습니다");
  await home.locator("[data-home-section='ranking']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-ranking-list='gainers']")).toContainText("순위를 받지 못했습니다");
  await expect(home.locator("[data-home-ranking-list='losers']")).toContainText("순위를 받지 못했습니다");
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
  test(`공개 모드 로그아웃 데스크톱(${slice.name})은 어느 경로로 와도 /home으로 보내고 로그인 단추와 홈 섹션을 보인다`, async ({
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
      for (const section of ["hero", "indices", "flow", "ranking", "sectors", "community"]) {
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

  const hero = home.locator("[data-home-section='hero']");
  const flow = home.locator("[data-home-section='flow']");
  const ranking = home.locator("[data-home-section='ranking']");
  const sectors = home.locator("[data-home-section='sectors']");
  const communitySection = home.locator("[data-home-section='community']");

  await expect(hero).toHaveAttribute("data-variant", "full");
  await expect(hero.getByRole("button", { name: "로그인하고 시작하기", exact: true })).toBeVisible();
  const heroHeight = (await hero.boundingBox())!.height;
  expect(heroHeight).toBeGreaterThanOrEqual(900 * 0.7);
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(hero.locator("svg.home-intraday-svg")).toBeVisible();
  await expect(hero.getByTestId("home-flow-sentence")).toHaveText("외국인이 1.2조 사고, 개인이 1.6조 팔았습니다");
  await expect(flow.locator("[data-investor='foreign']")).toContainText("+1.2조");
  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']")).toContainText("삼성전자");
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

function seedHomeBrief(scenario: Parameters<typeof serveMarketRankings>[0]): void {
  const community = new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "p-brief-1",
        title: "코스피 반도체 업황과 외국인 수급 정리",
        category: "analysis",
        symbols: ["005930", "000660"],
        voteCount: 31,
        commentCount: 9,
      }),
      makeSamplePost({
        id: "p-brief-2",
        title: "코스닥 바이오 변동성 체크 포인트",
        category: "strategy",
        symbols: ["196170"],
        voteCount: 18,
        commentCount: 4,
      }),
    ],
  });
  void community;
  serveMarketRankings(scenario);
  scenario.kiwoomCatalog = FAKE_KIWOOM_CATALOG;
}

test("홈 카드는 다크·라이트 테마에서 --surface 면을 쓰고, 지수 끝점 테두리는 히어로 면, 순위 줄 호버는 --hover를 쓴다", async ({
  page,
  scenario,
}) => {
  seedHomeBrief(scenario);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const hero = home.locator("[data-home-section='hero']");
  const ranking = home.locator("[data-home-section='ranking']");
  await expect(hero.locator("svg.home-intraday-svg .home-intraday-dot")).toBeVisible();
  await expect(home.locator("[data-home-section='indices'] .home-index-card")).toHaveCount(4);
  await expect(home.locator("[data-home-section='community'] .home-community-item")).toHaveCount(2);

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    const colors = await page.evaluate(() => {
      const probeToken = (token: string): string => {
        const el = document.createElement("div");
        el.style.backgroundColor = `var(${token})`;
        document.body.appendChild(el);
        const value = getComputedStyle(el).backgroundColor;
        el.remove();
        return value;
      };
      const bgOf = (selector: string): string[] =>
        Array.from(document.querySelectorAll(selector)).map((el) => getComputedStyle(el).backgroundColor);
      return {
        surfaceToken: probeToken("--surface"),
        bgToken: probeToken("--bg"),
        hoverBg: probeToken("--hover"),
        heroBg: bgOf("[data-home-section='hero']"),
        indexCardBgs: bgOf(".home-index-card"),
        investorBg: bgOf(".home-investor-block"),
        rankCardBgs: bgOf(".home-rank-card"),
        communityBg: bgOf("[data-home-section='community']"),
      };
    });

    expect(colors.surfaceToken).not.toBe(colors.bgToken);
    expect(colors.heroBg).toEqual([colors.surfaceToken]);
    expect(colors.indexCardBgs).toEqual(Array(4).fill(colors.surfaceToken));
    expect(colors.investorBg).toEqual([colors.surfaceToken]);
    expect(colors.rankCardBgs).toEqual(Array(6).fill(colors.surfaceToken));
    expect(colors.communityBg).toEqual([colors.surfaceToken]);
    await expect(hero.locator(".home-intraday-dot")).toHaveCSS("stroke", colors.surfaceToken);

    expect(colors.hoverBg).not.toBe("rgba(0, 0, 0, 0)");
    await ranking.scrollIntoViewIfNeeded();
    const samsungRow = ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']");
    await samsungRow.hover();
    await expect(samsungRow).toHaveCSS("background-color", colors.hoverBg);
    await page.mouse.move(0, 0);
    await expect(samsungRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.evaluate(() => document.querySelector(".page-stage")?.scrollTo(0, 0));
  }
});

test("로그인한 데스크톱 홈 히어로는 260px 이하 띠로 접히고 로그인 단추가 없으며 종목 찾기 단추는 검색 창을 연다", async ({
  page,
  scenario,
}) => {
  seedHomeBrief(scenario);
  await page.goto("/home");
  const hero = page.getByTestId("logged-in-home").locator("[data-home-section='hero']");
  await expect(hero).toHaveAttribute("data-variant", "band");
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");
  expect((await hero.boundingBox())!.height).toBeLessThanOrEqual(260);
  await expect(hero.getByRole("button", { name: "로그인하고 시작하기" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toHaveCount(0);

  await hero.getByRole("button", { name: "종목 이름이나 코드로 찾기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
});

test("홈 국내 주식의 상승·하락 순위 요청은 그 구역이 화면에 들어오기 전에는 나가지 않는다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  const askedKinds = (): string[] =>
    scenario.requests
      .filter((request) => new URL(request.url()).pathname === "/api/rankings" && request.method() === "POST")
      .map((request) => (request.postDataJSON() as { ranking: { kind: string } }).ranking.kind);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const ranking = home.locator("[data-home-section='ranking']");
  await expect(home.getByRole("group", { name: "거래대금 상위" }).locator("[data-home-tape-symbol='005930']")).toBeVisible();
  await expect(ranking).toHaveAttribute("data-home-ranking-active", "false");
  await fixedWait(page, 400, "순위 구역이 화면 밖일 때 상승·하락 요청이 늦게라도 나가지 않는지 확인");
  expect(askedKinds()).toContain("tradeAmount");
  expect(askedKinds()).not.toContain("gainers");
  expect(askedKinds()).not.toContain("losers");

  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking).toHaveAttribute("data-home-ranking-active", "true");
  await expect(ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toBeVisible();
  await expect(ranking.locator("[data-home-ranking-list='losers'] [data-home-symbol='051910']")).toBeVisible();
  expect(askedKinds()).toEqual(expect.arrayContaining(["tradeAmount", "gainers", "losers"]));
});

test("동작 줄이기 설정에서는 홈의 입자·숫자 세기·흐르는 띠·나타나기 효과 없이 정지 화면으로 그린다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const hero = home.locator("[data-home-section='hero']");
  await expect(home).toHaveAttribute("data-motion", "still");
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(hero.locator(".home-hero-plot")).toHaveAttribute("data-settled", "true");
  await expect(hero.locator("canvas")).toHaveCount(0);
  const tape = hero.getByRole("group", { name: "거래대금 상위" });
  await expect(tape).toHaveAttribute("data-motion", "still");
  await expect(tape.locator(".home-tape-list")).toHaveCount(1);
  await expect(tape.locator(".home-tape-track")).toHaveCSS("animation-name", "none");
  await expect(hero.locator(".home-intraday-pulse")).toHaveCSS("animation-name", "none");
  await expect(home.locator(".home-reveal[data-reveal='pending']")).toHaveCount(0);
  const offscreenOpacity = await home.locator("[data-home-section='community']").evaluate((el) => getComputedStyle(el.closest(".home-reveal")!).opacity);
  expect(offscreenOpacity).toBe("1");
});

test("움직임을 켠 홈은 지수가 0에서 세어 올라가 실제 값에 멈추고, 띠가 흐르며, 아래 구역은 화면에 들어올 때 나타난다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const hero = home.locator("[data-home-section='hero']");
  await expect(home).toHaveAttribute("data-motion", "run");
  await expect(hero.getByTestId("home-index-level")).toHaveText("2,650.12");
  await expect(hero.locator(".home-hero-plot")).toHaveAttribute("data-settled", "true");
  await expect(hero.locator("canvas")).toHaveCount(0);
  const tape = hero.getByRole("group", { name: "거래대금 상위" });
  await expect(tape.locator(".home-tape-list")).toHaveCount(2);
  await expect(tape.locator(".home-tape-track")).toHaveCSS("animation-name", "home-tape-scroll");
  const community = home.locator("[data-home-section='community']").locator("xpath=ancestor::div[contains(@class,'home-reveal')]");
  await expect(community).toHaveAttribute("data-reveal", "pending");
  await community.scrollIntoViewIfNeeded();
  await expect(community).toHaveAttribute("data-reveal", "shown");
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
] as const) {
  for (const signedIn of [true, false]) {
    test(`${viewport.width}×${viewport.height} ${signedIn ? "로그인" : "로그아웃"} 데스크톱 홈은 가로로 넘치지 않는다`, async ({ page, scenario }) => {
      seedHomeBrief(scenario);
      scenario.publicMode.enable(signedIn ? SESSION : null);
      await page.setViewportSize(viewport);
      await page.goto("/home");
      const home = page.getByTestId("logged-in-home");
      await expect(home.locator("[data-home-section='hero']").getByTestId("home-index-level")).toHaveText("2,650.12");
      await home.locator("[data-home-section='ranking']").scrollIntoViewIfNeeded();
      await expect(home.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toBeVisible();
      for (const section of ["themes", "investors", "etf", "community"]) {
        await home.locator(`[data-home-section='${section}']`).scrollIntoViewIfNeeded();
      }
      if (!signedIn) await expect(home.locator("[data-home-theme]").first()).toBeVisible();
      await expect(home.locator("[data-home-etf]").first()).toBeVisible();
      const overflow = await page.evaluate(() => {
        const stage = document.querySelector(".page-stage");
        const wide = Array.from(document.querySelectorAll("[data-home-section]"))
          .filter((el) => el.scrollWidth > el.clientWidth + 1 && !el.matches("[data-home-section='hero']"))
          .map((el) => el.getAttribute("data-home-section"));
        return {
          docOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          stageOk: stage ? stage.scrollWidth <= stage.clientWidth : true,
          wide,
        };
      });
      expect(overflow).toEqual({ docOk: true, stageOk: true, wide: [] });
      await page.evaluate(() => document.querySelector(".page-stage")?.scrollTo(0, 0));
      await saveShot(page, `home-${viewport.width}-${signedIn ? "signed-in" : "signed-out"}.png`);
    });
  }
}

test("홈 히어로 그래프는 창 크기 전환 뒤 스스로 커지지 않고, 1024px에서 한 줄로 접히며 휴대폰은 랜딩을 그대로 보인다", async ({
  page,
  scenario,
}) => {
  seedHomeBrief(scenario);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const svg = home.locator("[data-home-section='hero'] svg.home-intraday-svg");
  await expect(svg).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1024);
  await expect(home).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stage = document.querySelector(".page-stage");
        const board = document.querySelector(".home-rank-board");
        return {
          docOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          stageOk: stage ? stage.scrollWidth <= stage.clientWidth : true,
          boardColumns: board ? getComputedStyle(board).gridTemplateColumns.split(" ").length : 0,
        };
      }),
    )
    .toEqual({ docOk: true, stageOk: true, boardColumns: 1 });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440);
  await expect.poll(async () => (await svg.boundingBox())?.height ?? 0).toBeGreaterThan(100);
  const beforeH = (await svg.boundingBox())!.height;
  await fixedWait(page, 300, "창 크기 변경 뒤 홈 지수 그래프 높이가 스스로 커지지 않는지 확인");
  const afterH = (await svg.boundingBox())!.height;
  expect(Math.abs(afterH - beforeH)).toBeLessThanOrEqual(1);

  await page.setViewportSize(PHONE.viewport);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(PHONE.viewport.width);
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    )
    .toBe(true);
});
