import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { FAKE_KIWOOM_CATALOG } from "../dev/fakeHeatmapBoard";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { homeSection, openHome, pageFitsWidth } from "./fixtures/home-page";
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

test("데스크톱 /home은 돈의 흐름·등락 분포·업종·순위·커뮤니티를 가로 넘침 없이 그린다", async ({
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

  const river = homeSection(home, "river");
  const breadth = homeSection(home, "breadth");
  const sectors = homeSection(home, "sectors");
  const ranking = homeSection(home, "ranking");
  const communitySection = homeSection(home, "community");

  await expect(river.getByRole("region", { name: "시장 고르기" })).toContainText("2,650.12");
  await expect(river.getByRole("region", { name: "시장 고르기" })).toContainText("+0.85%");
  await expect(river.getByRole("region", { name: "시장 고르기" })).toContainText("850.50");
  await expect(river.getByTestId("river-headline")).toBeVisible();

  await breadth.scrollIntoViewIfNeeded();
  await expect(breadth.getByRole("heading", { name: "오른 종목이 내린 종목보다 110개 많습니다" })).toBeVisible();
  await expect(breadth.locator(".home-swarm")).toHaveAttribute("data-settled", "true");
  await expect(breadth).toContainText("순위와 테마에 든");

  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking.getByRole("tab")).toHaveCount(0);
  await expect(ranking.locator("[data-home-ranking-list]")).toHaveCount(3);
  await expect(ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toContainText("SK하이닉스");
  await expect(ranking.locator("[data-home-ranking-list='losers'] [data-home-symbol='051910']")).toContainText("LG화학");
  await expect(ranking.locator("[data-home-ranking-list='gainers'] .home-row-rate").first()).toHaveAttribute("data-tone", "up");
  await expect(ranking.locator("[data-home-ranking-list='losers'] .home-row-rate").first()).toHaveAttribute("data-tone", "down");

  await expect(sectors.getByRole("group", { name: "코스피 업종 지도" }).locator(".mk-tile").first()).toBeVisible();

  await expect(communitySection.getByRole("tab")).toHaveText(["인기", "공지"]);
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board");
  await expect(communitySection.getByRole("link", { name: "코스피 반도체 업황과 외국인 수급 정리" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "공지", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board?cat=notice");
  await expect(communitySection.getByRole("link", { name: "장중 시세 연결 점검 안내" })).toBeVisible();
  await communitySection.getByRole("tab", { name: "인기", exact: true }).click();
  await expect(communitySection.locator("a.home-more-link")).toHaveAttribute("href", "/board");

  expect(await pageFitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.querySelector(".page-stage")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  });
  await saveShot(page, "home-market-brief-loaded.png");
});

test("커뮤니티의 게시판 링크는 고른 분류로 이동하고, 순위 종목을 누르면 작업 영역 연동 차트로 보낸다", async ({
  page,
  scenario,
}) => {
  void new CommunityFixture(scenario, { posts: [makeSamplePost({ id: "p-more-1", title: "코스피 반도체 업황", category: "analysis", symbols: [] })] });
  serveMarketRankings(scenario);
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const communitySection = homeSection(home, "community");
  for (const [tabLabel, expectedUrl] of [
    ["인기", /\/board$/],
    ["공지", /\/board\?cat=notice$/],
  ] as const) {
    await communitySection.getByRole("tab", { name: tabLabel, exact: true }).click();
    await communitySection.locator("a.home-more-link").click();
    await expect(page).toHaveURL(expectedUrl);
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "시장", exact: true }).click();
    await expect(page).toHaveURL(/\/home$/);
  }

  const ranking = homeSection(home, "ranking");
  await ranking.scrollIntoViewIfNeeded();
  const hynixRow = ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']");
  await expect(hynixRow).toBeVisible();
  await hynixRow.click();

  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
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

  const posts = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/community/posts");
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home).toBeVisible();
  await posts;
  const river = homeSection(home, "river");
  await expect(river).toContainText("아직 집계된 업종별 수급이 없습니다");
  await expect(river.getByRole("region", { name: "시장 고르기" })).toContainText("—");
  await expect(river.locator(".rv-plot")).toHaveCount(0);

  const breadth = homeSection(home, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  await expect(breadth.getByRole("heading", { name: "등락 분포와 특징 종목" })).toBeVisible();
  await expect(breadth).toContainText("종목 시세를 받지 못했습니다");
  await expect(breadth.getByTestId("home-swarm").getByRole("button", { name: "다시 시도" })).toBeVisible();

  await homeSection(home, "ranking").scrollIntoViewIfNeeded();
  for (const kind of ["tradeAmount", "gainers", "losers"]) {
    await expect(home.locator(`[data-home-ranking-list='${kind}']`)).toContainText("순위를 받지 못했습니다");
  }
  await expect(homeSection(home, "community")).toHaveCount(0);

  expect(await pageFitsWidth(page)).toBe(true);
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
      await expect(home.getByRole("button", { name: "로그인하고 시작하기" })).toBeVisible();
      await expect(page.getByTestId("account-menu-button")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "옆 막대" })).toHaveCount(0);
      for (const section of ["river", "breadth", "sectors", "themes", "ranking", "funds"] as const) {
        await expect(homeSection(home, section)).toBeVisible();
      }
      for (const section of ["top", "leaders", "disclosures", "turnoverCredit"] as const) {
        await expect(homeSection(home, section)).toHaveCount(0);
      }
      await expect(home.getByTestId("move-reasons")).toHaveCount(0);
    }
  });
}

test("공개 모드 로그아웃 데스크톱 /home은 구획 실자료를 모두 2xx로 불러오고 금지 API를 부르지 않는다", async ({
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

  const breadth = homeSection(home, "breadth");
  const ranking = homeSection(home, "ranking");
  await expect(home.getByRole("button", { name: /로그인/ })).toHaveText(["로그인하고 시작하기"]);
  await expect(homeSection(home, "river").getByRole("region", { name: "시장 고르기" })).toContainText("2,650.12");
  await expect(homeSection(home, "river").locator(".rv-plot")).toBeVisible();
  await breadth.scrollIntoViewIfNeeded();
  await expect(breadth.locator(".home-swarm")).toHaveAttribute("data-settled", "true");
  await expect(homeSection(home, "sectors").locator(".mk-tile").first()).toBeVisible();
  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(homeSection(home, "community").getByRole("link", { name: "코스피 반도체 업황과 외국인 수급 정리" })).toBeVisible();
  const etfResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/etf/flows");
  await homeSection(home, "funds").scrollIntoViewIfNeeded();
  await etfResponse;
  await homeSection(home, "workspace").scrollIntoViewIfNeeded();
  await expect(homeSection(home, "workspace").getByRole("img", { name: "코스피 3분 캔들 차트" })).toBeVisible();

  const homeDataPaths = new Set([
    "/api/market-overview/index",
    "/api/market-overview/sectors",
    "/api/rankings",
    "/api/etf/flows",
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
    "/api/market-overview/flow",
    "/api/market-overview/derived",
    "/api/market-overview/pro",
    "/api/market-overview/featured",
    "/api/market-overview/net-leaders",
    "/api/market-overview/turnover",
    "/api/market-overview/credit",
  ];
  const forbiddenCalls = scenario.requests
    .map((request) => new URL(request.url()).pathname)
    .filter((pathname) => forbiddenPrefixes.some((prefix) => pathname.startsWith(prefix)));
  expect(forbiddenCalls).toEqual([]);
  expect(scenario.live.opened).toBe(0);

  expect(await pageFitsWidth(page)).toBe(true);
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

test("홈 구획은 다크·라이트 테마에서 카드 면 없이 페이지 바탕에 놓이고, 순위 줄 호버는 --hover를 쓴다", async ({
  page,
  scenario,
}) => {
  seedHomeBrief(scenario);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const ranking = homeSection(home, "ranking");
  const samsungRow = ranking.locator("[data-home-ranking-list='tradeAmount'] [data-home-symbol='005930']");
  await ranking.scrollIntoViewIfNeeded();
  await expect(samsungRow).toBeVisible();
  await expect(homeSection(home, "community").locator(".home-community-item")).toHaveCount(2);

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
      return {
        pageBg: probeToken("--page-bg"),
        hoverBg: probeToken("--hover"),
        shellBg: getComputedStyle(document.querySelector(".app-shell")!).backgroundColor,
        sectionBgs: [...new Set(Array.from(document.querySelectorAll("[data-section]"), (el) => getComputedStyle(el).backgroundColor))],
      };
    });

    expect(colors.shellBg).toBe(colors.pageBg);
    expect(colors.sectionBgs).toEqual(["rgba(0, 0, 0, 0)"]);

    expect(colors.hoverBg).not.toBe("rgba(0, 0, 0, 0)");
    await ranking.scrollIntoViewIfNeeded();
    await samsungRow.hover();
    await expect(samsungRow).toHaveCSS("background-color", colors.hoverBg);
    await page.mouse.move(0, 0);
    await expect(samsungRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});

test("홈의 상승·하락 순위는 등락 구획이나 종목 순위가 보일 때만 받고 갱신한다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  await page.clock.install({ time: scenario.now });
  const asked = (kind: string): number =>
    scenario.requests
      .filter((request) => new URL(request.url()).pathname === "/api/rankings" && request.method() === "POST")
      .filter((request) => (request.postDataJSON() as { ranking: { kind: string } }).ranking.kind === kind).length;

  const home = await openHome(page);
  const ranking = homeSection(home, "ranking");
  await fixedWait(page, 400, "첫 화면에서 상승·하락 순위 요청이 늦게라도 나가지 않는지 확인");
  expect({ gainers: asked("gainers"), losers: asked("losers") }).toEqual({ gainers: 0, losers: 0 });

  await ranking.scrollIntoViewIfNeeded();
  await expect(ranking.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toBeVisible();
  await expect(ranking.locator("[data-home-ranking-list='losers'] [data-home-symbol='051910']")).toBeVisible();

  await homeSection(home, "river").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(homeSection(home, "breadth")).not.toBeInViewport();
  await expect(ranking).not.toBeInViewport();
  await fixedWait(page, 400, "등락과 순위가 화면 밖이라는 관찰 결과가 화면에 반영되기를 기다림");
  const before = { tradeAmount: asked("tradeAmount"), gainers: asked("gainers"), losers: asked("losers") };

  await page.clock.fastForward(10_000);
  await expect.poll(() => asked("tradeAmount")).toBeGreaterThan(before.tradeAmount);
  await fixedWait(page, 400, "화면 밖에서 상승·하락 순위 갱신이 늦게라도 나가지 않는지 확인");
  expect({ gainers: asked("gainers"), losers: asked("losers") }).toEqual({ gainers: before.gainers, losers: before.losers });

  await ranking.scrollIntoViewIfNeeded();
  await expect.poll(() => asked("gainers")).toBeGreaterThan(before.gainers);
  await expect.poll(() => asked("losers")).toBeGreaterThan(before.losers);
});

test("동작 줄이기 설정에서는 종목 분포가 첫 움직임과 다시 보기 없이 제자리에 그려진다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const home = await openHome(page);
  const breadth = homeSection(home, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  await expect(breadth.locator(".home-swarm")).toHaveAttribute("data-settled", "true");
  await expect(breadth.getByRole("button", { name: "어제 종가부터 다시 보기" })).toHaveCount(0);
});

test("움직임을 켠 홈은 종목 분포를 어제 종가부터 다시 볼 수 있다", async ({ page, scenario }) => {
  seedHomeBrief(scenario);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const home = await openHome(page);
  const breadth = homeSection(home, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  const swarm = breadth.locator(".home-swarm");
  await expect(swarm).toHaveAttribute("data-settled", "true");
  await breadth.getByRole("button", { name: "어제 종가부터 다시 보기" }).click();
  await expect(swarm).toHaveAttribute("data-settled", "false");
  await expect(swarm).toHaveAttribute("data-settled", "true");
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
      const home = await openHome(page);
      await homeSection(home, "ranking").scrollIntoViewIfNeeded();
      await expect(home.locator("[data-home-ranking-list='gainers'] [data-home-symbol='000660']")).toBeVisible();
      for (const section of ["breadth", "themes", "funds", "community"] as const) {
        await homeSection(home, section).scrollIntoViewIfNeeded();
      }
      if (!signedIn) await expect(home.locator("[data-home-theme]").first()).toBeVisible();
      await expect(home.locator("[data-home-etf]").first()).toBeVisible();
      expect(await pageFitsWidth(page)).toBe(true);
      await page.evaluate(() => document.querySelector(".page-stage")?.scrollTo(0, 0));
      await saveShot(page, `home-${viewport.width}-${signedIn ? "signed-in" : "signed-out"}.png`);
    });
  }
}

test("종목 분포는 창 크기 전환 뒤 스스로 커지지 않고, 1024px에서 순위가 두 열로 접히며 휴대폰은 랜딩을 그대로 보인다", async ({
  page,
  scenario,
}) => {
  seedHomeBrief(scenario);

  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  const swarm = homeSection(home, "breadth").locator(".home-swarm");
  await homeSection(home, "breadth").scrollIntoViewIfNeeded();
  await expect(swarm).toHaveAttribute("data-settled", "true");
  const swarmHeight = (await swarm.boundingBox())!.height;

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1024);
  await expect(home).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stage = document.querySelector(".page-stage");
        const board = document.querySelector(".home-columns[data-columns='three']");
        return {
          docOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          stageOk: stage ? stage.scrollWidth <= stage.clientWidth : true,
          boardColumns: board ? getComputedStyle(board).gridTemplateColumns.split(" ").length : 0,
        };
      }),
    )
    .toEqual({ docOk: true, stageOk: true, boardColumns: 2 });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440);
  await expect.poll(async () => (await swarm.boundingBox())?.height ?? 0).toBe(swarmHeight);
  await fixedWait(page, 300, "창 크기 변경 뒤 종목 분포 캔버스 높이가 스스로 커지지 않는지 확인");
  expect((await swarm.boundingBox())!.height).toBe(swarmHeight);

  await page.setViewportSize(PHONE.viewport);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(PHONE.viewport.width);
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    )
    .toBe(true);
});
