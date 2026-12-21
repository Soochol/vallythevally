import { toasts } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { COMMUNITY_DISCLAIMER } from "../src/api/community";
import { serveBacktest } from "./fixtures/backtest-data";
import { CommunityFixture, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { SAMPLE_OPS_STATUS } from "./fixtures/operator/opsData";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart } from "./harness";
import { expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;

async function saveEvidence(page: Page, filename: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename) });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("두 층 데스크톱 메뉴와 공용 옆 막대 4묶음, 운영자/비운영자 표시 및 스크린샷", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, {
    roles: ["operator"],
    posts: [
      makeSamplePost({
        id: "p-1",
        title: "삼성전자 실적과 수급 점검",
        category: "analysis",
        symbols: ["005930"],
        voteCount: 24,
        commentCount: 6,
        editorPick: true,
      }),
      makeSamplePost({
        id: "p-2",
        title: "SK하이닉스 HBM 증설 일정 정리",
        category: "strategy",
        symbols: ["000660"],
        voteCount: 15,
        commentCount: 3,
      }),
    ],
  });
  void community;
  serveBacktest(scenario);
  scenario.reply("/v1/ops/status", { body: SAMPLE_OPS_STATUS });

  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const chartTopbar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  await expect(chartTopbar).toBeVisible();
  await expect(chartTopbar.getByRole("combobox", { name: "거래소" })).toHaveCount(0);
  await expect(chartTopbar.locator(".venue-picker")).toHaveCount(0);
  await expect(chartTopbar.getByRole("link", { name: "tikk", exact: true })).toHaveAttribute("href", "/home");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail).toBeVisible();

  const pagesGroup = rail.locator('[data-group="pages"]');
  const pagePanelGroup = rail.locator('[data-group="page-panel"]');
  const commonGroup = rail.locator('[data-group="common"]');
  const settingsGroup = rail.locator('[data-group="settings"]');
  await expect(pagesGroup.getByRole("link")).toHaveCount(7);
  for (const label of ["차트", "시장 종합", "히트맵", "ETF", "매매 복기", "백테스트", "운영"]) {
    await expect(pagesGroup.getByRole("link", { name: label, exact: true })).toBeVisible();
  }
  await expect(pagePanelGroup.getByRole("button", { name: "이 종목", exact: true })).toBeVisible();
  for (const label of ["채팅", "소식"]) {
    await expect(commonGroup.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  await expect(commonGroup.getByRole("link", { name: "게시판", exact: true })).toBeVisible();
  const venueBox = (await settingsGroup.getByRole("combobox", { name: "거래소", exact: true }).boundingBox())!;
  const themeBox = (await settingsGroup.getByRole("button", { name: /모드로 바꾸기$/ }).boundingBox())!;
  expect(venueBox.y + venueBox.height).toBeLessThanOrEqual(themeBox.y);

  await saveEvidence(page, "desktop-chart-layer.png");

  const pagePaths = [
    ["/home", "홈"],
    ["/market", "시장 종합"],
    ["/heatmap", "히트맵"],
    ["/etf", "ETF"],
    ["/journal", "매매 복기"],
    ["/backtest", "백테스트"],
    ["/ops", "운영"],
    ["/board", "게시판"],
  ] as const;

  for (const [routePath, mainName] of pagePaths) {
    await page.goto(routePath);
    await expect(page.getByRole("main", { name: mainName, exact: true })).toBeVisible();
    await expect(rail).toBeVisible();
    await expect(rail.locator('[data-group="page-panel"]')).toHaveCount(0);

    const siteToolbar = page.getByRole("toolbar", { name: "사이트 메뉴" });
    const brandLink = siteToolbar.getByRole("link", { name: "tikk", exact: true });
    await expect(brandLink).toHaveAttribute("href", "/home");
    await expect(brandLink).toHaveAttribute("title", "홈으로 이동");
    const siteNav = page.getByRole("navigation", { name: "사이트 메뉴" });

    if (routePath === "/home") {
      await expect(siteNav).toBeVisible();
      for (const label of ["차트", "시장 종합", "히트맵", "ETF", "매매 복기", "백테스트", "운영"]) {
        await expect(siteNav.getByRole("link", { name: label, exact: true })).toBeVisible();
      }
      await expect(siteNav.getByRole("button", { name: "커뮤니티", exact: true })).toHaveAttribute("aria-haspopup", "menu");
      await expect(page.getByTestId("logged-in-home")).toBeVisible();
      await saveEvidence(page, "desktop-page-home.png");
    } else {
      await expect(siteNav).toHaveCount(0);
      await expect(page.locator(".site-nav")).toHaveCount(0);
      await expect(siteToolbar.locator(".page-topbar-title")).toHaveText(mainName);
    }
    if (routePath === "/board") {
      await expect(page.getByRole("link", { name: "삼성전자 실적과 수급 점검", exact: true })).toBeVisible();
      await saveEvidence(page, "desktop-page-board.png");
    }
  }

  const nonOpContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(nonOpContext);
    scenario.on("/v1/session", (request) => {
      if (request.method() !== "GET") return { status: 204 };
      return {
        body: {
          provider: "google",
          createdAt: Math.floor(scenario.now / 1000) - 1800,
          account: "acct-regular",
          nickname: "일반회원",
          catalogEditor: false,
          roles: [],
        },
      };
    });
    const nonOpPage = await nonOpContext.newPage();
    await nonOpPage.goto("/");
    await expect(nonOpPage.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "운영" })).toHaveCount(0);
    await nonOpPage.goto("/home");
    await expect(nonOpPage.getByRole("navigation", { name: "사이트 메뉴" }).getByRole("link", { name: "운영" })).toHaveCount(0);
  } finally {
    await nonOpContext.close();
  }
});

test("/board 피드·분류·종목 필터 URL 반영, 고정 공지 최대 3건, 글 상세 면책 문구", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({ id: "n-1", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 1", createdAtMs: base + 40_000 }),
      makeSamplePost({ id: "n-2", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 2", createdAtMs: base + 30_000 }),
      makeSamplePost({ id: "n-3", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 3", createdAtMs: base + 20_000 }),
      makeSamplePost({ id: "n-4", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 4", createdAtMs: base + 10_000 }),
      makeSamplePost({
        id: "post-popular",
        title: "인기 분석 글 삼성전자",
        category: "analysis",
        symbols: ["005930"],
        voteCount: 40,
        editorPick: false,
        createdAtMs: base + 1000,
      }),
      makeSamplePost({
        id: "post-pick",
        title: "운영 추천 전략 글",
        category: "strategy",
        symbols: ["005930"],
        voteCount: 12,
        editorPick: true,
        createdAtMs: base + 2000,
      }),
      makeSamplePost({
        id: "post-latest",
        title: "최신 질문 글 하이닉스",
        category: "question",
        symbols: ["000660"],
        voteCount: 1,
        editorPick: false,
        createdAtMs: base + 5000,
      }),
    ],
  });

  await page.goto("/board");
  const pinnedSection = page.getByTestId("board-pinned-notices");
  await expect(pinnedSection).toBeVisible();
  await expect(pinnedSection.locator(".board-notice-row")).toHaveCount(3);
  await expect(pinnedSection).toContainText("고정 공지 1");
  await expect(pinnedSection).not.toContainText("고정 공지 4");

  const feedGroup = page.getByRole("radiogroup", { name: "게시판 정렬" });
  await feedGroup.getByRole("radio", { name: "운영 추천", exact: true }).click();
  await expect(page).toHaveURL(/\/board\?feed=picks$/);
  await expect(page.getByRole("link", { name: "운영 추천 전략 글", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "최신 질문 글 하이닉스", exact: true })).toHaveCount(0);

  await feedGroup.getByRole("radio", { name: "최신", exact: true }).click();
  await expect(page).toHaveURL(/\/board\?feed=latest$/);
  await expect(page.getByRole("link", { name: "최신 질문 글 하이닉스", exact: true })).toBeVisible();

  const categoryGroup = page.getByRole("group", { name: "분류 필터" });
  await categoryGroup.getByRole("button", { name: "전략", exact: true }).click();
  await expect(page).toHaveURL(/\/board\?feed=latest&cat=strategy$/);
  await expect(page.getByRole("link", { name: "운영 추천 전략 글", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "인기 분석 글 삼성전자", exact: true })).toHaveCount(0);

  await page.goto("/board?feed=latest&cat=strategy&symbol=005930");
  await expect(page).toHaveURL(/\/board\?feed=latest&cat=strategy&symbol=005930$/);
  await expect(page.getByText("종목 005930")).toBeVisible();
  await expect(page.getByRole("link", { name: "운영 추천 전략 글", exact: true })).toBeVisible();

  await page.getByRole("link", { name: "운영 추천 전략 글", exact: true }).click();
  await expect(page).toHaveURL(/\/board\/post-pick/);
  await expect(page.getByTestId("post-disclaimer")).toHaveText(COMMUNITY_DISCLAIMER);
});

test("소통 판 기본 320px·폭 280~480px 드래그 조절·작업 영역 축소·레이아웃 미저장·활성 칸 종목 재조회", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const second = { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [...withFirstChart(layout, { symbol: "005930", venue: "combined" }), second],
  });

  const community = new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "note-samsung",
        kind: "symbol_note",
        category: "symbol_note",
        title: "",
        body: "삼성전자 외국인 매수세가 강합니다",
        symbols: ["005930"],
      }),
      makeSamplePost({
        id: "note-hynix",
        kind: "symbol_note",
        category: "symbol_note",
        title: "",
        body: "SK하이닉스 거래대금 급증 구간입니다",
        symbols: ["000660"],
      }),
    ],
  });

  await page.goto("/");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const workspace = page.getByRole("main", { name: "작업 영역" });
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const workspaceBefore = (await workspace.boundingBox())!;

  await rail.getByRole("button", { name: "이 종목", exact: true }).click();
  const panel = page.getByTestId("comm-panel");
  await expect(panel).toBeVisible();

  const panelBox = (await panel.boundingBox())!;
  const railBox = (await rail.boundingBox())!;
  const workspaceAfter = (await workspace.boundingBox())!;
  expect(Math.round(panelBox.width)).toBe(320);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(railBox.x);
  expect(workspaceBefore.width - workspaceAfter.width).toBeGreaterThanOrEqual(300);

  const handle = page.getByTestId("comm-panel-resize");
  const handleBox = (await handle.boundingBox())!;
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - 300, startY, { steps: 6 });
  await page.mouse.up();
  expect(Math.round((await panel.boundingBox())!.width)).toBe(480);

  const wideHandle = (await handle.boundingBox())!;
  await page.mouse.move(wideHandle.x + wideHandle.width / 2, wideHandle.y + wideHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(wideHandle.x + 400, wideHandle.y + wideHandle.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(Math.round((await panel.boundingBox())!.width)).toBe(280);

  const savedLayoutJson = JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID));
  expect(savedLayoutJson).not.toContain("commPanel");
  expect(savedLayoutJson).not.toContain("comm-panel");
  expect(savedLayoutJson).not.toContain("panelWidth");

  await expect(panel).toContainText("삼성전자 외국인 매수세가 강합니다");
  await expect(panel).not.toContainText("SK하이닉스 거래대금 급증 구간입니다");

  await cell(page, 2).click();
  await pollSaved(() =>
    community.postRequests.some((req) => req.kind === "symbol_note" && req.symbol === "000660"),
  ).toBe(true);
  await expect(panel).toContainText("SK하이닉스 거래대금 급증 구간입니다");
  await expect(panel).not.toContainText("삼성전자 외국인 매수세가 강합니다");
});

test("두 브라우저 컨텍스트 간 중요 공지 띠 닫기 동기화와 일반 방송 배지 증가", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, {
    broadcasts: [
      makeSampleBroadcast({
        id: "bc-important-1",
        severity: "important",
        title: "긴급 시장 공지",
        body: "오늘 장 마감 일정 변경 안내입니다",
      }),
    ],
  });

  await page.goto("/");
  const bannerA = page.getByTestId("important-notice-banner");
  await expect(bannerA).toBeVisible();
  await expect(bannerA).toContainText("긴급 시장 공지");

  const railA = page.getByRole("navigation", { name: "옆 막대" });
  const chartTopbarBox = (await page.getByRole("toolbar", { name: "차트 도구 막대" }).boundingBox())!;
  const chartRailBox = (await railA.boundingBox())!;
  const chartBannerBox = (await bannerA.boundingBox())!;
  expect(chartBannerBox.y).toBeGreaterThanOrEqual(chartTopbarBox.y + chartTopbarBox.height);
  expect(chartBannerBox.x + chartBannerBox.width).toBeLessThanOrEqual(chartRailBox.x);
  expect(Math.abs(chartBannerBox.y - chartRailBox.y)).toBeLessThanOrEqual(1);

  await railA.getByRole("link", { name: "시장 종합", exact: true }).click();
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await expect(bannerA).toBeVisible();
  const marketTopbarBox = (await page.getByRole("toolbar", { name: "사이트 메뉴" }).boundingBox())!;
  const marketRailBox = (await railA.boundingBox())!;
  const marketBannerBox = (await bannerA.boundingBox())!;
  expect(marketBannerBox.y).toBeGreaterThanOrEqual(marketTopbarBox.y + marketTopbarBox.height);
  expect(marketBannerBox.x + marketBannerBox.width).toBeLessThanOrEqual(marketRailBox.x);
  expect(Math.abs(marketBannerBox.y - marketRailBox.y)).toBeLessThanOrEqual(1);

  await railA.getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.getByRole("main", { name: "작업 영역", exact: true })).toBeVisible();

  await bannerA.getByRole("button", { name: "중요 공지 닫기", exact: true }).click();
  await expect(bannerA).toHaveCount(0);
  await pollSaved(() => community.dismissedBroadcastIds.has("bc-important-1")).toBe(true);

  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(contextB);
    const pageB = await contextB.newPage();
    await pageB.goto("/");
    await expect(pageB.getByRole("navigation", { name: "옆 막대" })).toBeVisible();
    await pollSaved(() =>
      scenario.requests.filter((r) => new URL(r.url()).pathname === "/v1/community/inbox").length,
    ).toBeGreaterThanOrEqual(2);
    await expect(pageB.getByTestId("important-notice-banner")).toHaveCount(0);

    const newsButtonA = page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^소식/ });
    const badgeBefore = Number((await newsButtonA.locator(".page-rail-badge").textContent()) ?? "0");

    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(2);

    community.pushBroadcast(
      makeSampleBroadcast({
        id: "bc-normal-1",
        severity: "normal",
        title: "일반 소식 업데이트",
        body: "소식 탭에서만 확인하는 일반 안내입니다",
      }),
    );

    await expect(newsButtonA.locator(".page-rail-badge")).toHaveText(String(badgeBefore + 1));
    await expect(page.getByTestId("important-notice-banner")).toHaveCount(0);
    await expect(toasts(page)).toHaveCount(0);
  } finally {
    await contextB.close();
  }
});

test("두 브라우저 컨텍스트 실시간 채팅 SSE 전달과 300자 제한·3초 쿨다운 거부", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, { nickname: "테스터A" });

  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(contextB);
    const pageB = await contextB.newPage();

    await Promise.all([page.goto("/"), pageB.goto("/")]);
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    await pageB.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();

    const panelA = page.getByTestId("comm-panel");
    const panelB = pageB.getByTestId("comm-panel");
    await expect(panelA.getByLabel("채팅 메시지")).toBeVisible();
    await expect(panelB.getByLabel("채팅 메시지")).toBeVisible();

    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(2);

    const inputA = panelA.getByLabel("채팅 메시지");
    await inputA.fill("실시간 SSE 채팅 테스트 $005930");
    await panelA.getByRole("button", { name: "전송", exact: true }).click();

    await expect(panelA).toContainText("실시간 SSE 채팅 테스트");
    await expect(panelB).toContainText("실시간 SSE 채팅 테스트");

    await inputA.fill("두 번째 연속 메시지");
    await panelA.getByRole("button", { name: "전송", exact: true }).click();
    await expect(panelA.getByRole("alert")).toContainText("3초 간격");

    await inputA.fill("가".repeat(301));
    await panelA.getByRole("button", { name: "전송", exact: true }).click();
    await expect(panelA.getByRole("alert")).toContainText("300자 이내");
  } finally {
    await contextB.close();
  }
});

test.describe("휴대폰 커뮤니티", () => {
  test.use(PHONE);

  test("390x844에서 ☰ 메뉴 커뮤니티 이동, 홈 공지 띠·커뮤니티 인기, 종목 페이지 커뮤니티 탭과 스크린샷", async ({ page, scenario }) => {
    new CommunityFixture(scenario, {
      broadcasts: [
        makeSampleBroadcast({
          id: "bc-phone-important",
          severity: "important",
          title: "모바일 중요 공지",
          body: "공지 띠 표시 확인",
        }),
      ],
      posts: [
        makeSamplePost({
          id: "p-phone-popular",
          title: "모바일 인기 분석 글",
          category: "analysis",
          symbols: ["005930"],
          voteCount: 31,
          commentCount: 8,
        }),
        makeSamplePost({
          id: "note-phone-samsung",
          kind: "symbol_note",
          category: "symbol_note",
          title: "",
          body: "모바일 삼성전자 종목 메모입니다",
          symbols: ["005930"],
        }),
      ],
    });

    await page.goto("/?screen=home");
    const home = page.locator("[data-phone-pane='home']");
    await expect(home).toBeVisible();

    const banner = home.getByTestId("important-notice-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("모바일 중요 공지");

    const popularCard = home.getByTestId("popular-community-card");
    await expect(popularCard).toBeVisible();
    await expect(popularCard.getByRole("heading", { name: "커뮤니티 인기" })).toBeVisible();
    await expect(popularCard).toContainText("모바일 인기 분석 글");

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await saveEvidence(page, "phone-home.png");

    await page.getByTestId("phone-menu-button").click();
    const menuSheet = page.getByTestId("phone-menu-sheet");
    await expect(menuSheet).toBeVisible();
    const communityMenuBtn = menuSheet.getByRole("button", { name: "커뮤니티", exact: true });
    await expect(communityMenuBtn).toBeVisible();
    await saveEvidence(page, "phone-menu.png");

    await communityMenuBtn.click();
    await expect(page).toHaveURL(/\/board$/);
    await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();

    await page.goto("/?screen=stock&code=005930");
    const tabs = page.getByRole("tablist", { name: "종목 구획" });
    const communityTab = tabs.getByRole("tab", { name: "커뮤니티", exact: true });
    await expect(communityTab).toBeVisible();
    await communityTab.click();
    await expect(communityTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("모바일 삼성전자 종목 메모입니다")).toBeVisible();
    await expectInputsReadable(page);
    await expectNoHorizontalScroll(page);
    await saveEvidence(page, "phone-stock-community.png");
  });
});
