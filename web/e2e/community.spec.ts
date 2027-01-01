import { toasts } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { COMMUNITY_DISCLAIMER } from "../src/api/community";
import { settled } from "./chat-capture";
import { serveBacktest } from "./fixtures/backtest-data";
import { CommunityFixture, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { expectMarketWithoutOps, SAMPLE_COLLECTOR_COVERAGE, SAMPLE_COLLECTOR_DISK, SAMPLE_COLLECTOR_STATUS_PAGE, SAMPLE_OPS_STATUS, sampleOpsTraffic, SAMPLE_SERVICE_SETTINGS } from "./fixtures/operator/opsData";
import { cell, expect, pollSaved, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, openPhonePlace } from "./phone";
import { layoutTrigger } from "./workspace-overview";
import { accountMenuButton, accountPopover } from "./system-menu";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

async function saveEvidence(page: Page, filename: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename) });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("데스크톱 공통 옆 막대 3묶음·페이지 위 막대, 운영자/비운영자 표시 및 스크린샷", async ({ page, browser, scenario }) => {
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
  scenario.reply("/v1/ops/traffic", { body: sampleOpsTraffic("today") });
  scenario.reply("/v1/ops/service-settings", { body: SAMPLE_SERVICE_SETTINGS });
  scenario.reply("/v1/ops/collector/status", { body: SAMPLE_COLLECTOR_STATUS_PAGE });
  scenario.reply("/v1/ops/collector/coverage", { body: SAMPLE_COLLECTOR_COVERAGE });
  scenario.reply("/v1/ops/collector/disk", { body: SAMPLE_COLLECTOR_DISK });

  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const chartTopbar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  await expect(chartTopbar).toBeVisible();
  await expect(chartTopbar.getByRole("combobox", { name: "거래소" })).toHaveCount(0);
  await expect(chartTopbar.locator(".venue-picker")).toHaveCount(0);
  await expect(chartTopbar.getByRole("link", { name: "retrading", exact: true })).toHaveAttribute("href", "/");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail).toBeVisible();

  const pagesGroup = rail.locator('[data-group="pages"]');
  const commonGroup = rail.locator('[data-group="common"]');
  const settingsGroup = rail.locator('[data-group="settings"]');
  await expect(pagesGroup.getByRole("link")).toHaveCount(7);
  await expect(layoutTrigger(page)).toBeVisible();
  for (const label of ["시장", "히트맵", "ETF", "시황", "캘린더", "매매 복기", "백테스트"]) {
    await expect(pagesGroup.getByRole("link", { name: label, exact: true })).toBeVisible();
  }
  await expect(pagesGroup.getByRole("button", { name: "지표 코드", exact: true })).toBeVisible();
  await expect(commonGroup.getByRole("link")).toHaveText([/^운영/, "게시판", "요청사항"]);
  await expect(commonGroup.getByRole("button")).toHaveCount(1);
  await expect(commonGroup.getByRole("button", { name: "채팅", exact: true })).toBeVisible();
  const venueBox = (await settingsGroup.getByRole("combobox", { name: "거래소", exact: true }).boundingBox())!;
  const themeBox = (await settingsGroup.getByRole("button", { name: /모드로 바꾸기$/ }).boundingBox())!;
  expect(venueBox.y + venueBox.height).toBeLessThanOrEqual(themeBox.y);

  await saveEvidence(page, "desktop-chart-layer.png");

  const pagePaths = [
    ["/", "시장"],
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
    await expect(rail).toHaveCount(1);

    const siteToolbar = page.getByRole("toolbar", { name: "사이트 메뉴" });
    const brandLink = siteToolbar.getByRole("link", { name: "retrading", exact: true });
    await expect(brandLink).toHaveAttribute("href", "/");
    await expect(brandLink).toHaveAttribute("title", "시장으로 이동");
    await expect(page.locator(".site-nav")).toHaveCount(routePath === "/" ? 1 : 0);

    if (routePath === "/") {
      await expect(siteToolbar.getByRole("button", { name: /^커뮤니티/ })).toBeVisible();
      await expect(page.getByTestId("logged-in-home")).toBeVisible();
      await saveEvidence(page, "desktop-page-home.png");
    }
    if (routePath !== "/") await expect(siteToolbar.locator(".page-topbar-title")).toHaveText(mainName);
    if (routePath === "/board") {
      await expect(page.locator('.bl-row[data-post-id="p-1"]')).toContainText("삼성전자 실적과 수급 점검");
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
    await nonOpPage.goto("/chart");
    await expect(nonOpPage.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "히트맵" })).toBeVisible();
    await expect(nonOpPage.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "운영" })).toHaveCount(0);
    await nonOpPage.goto("/");
    await expectMarketWithoutOps(nonOpPage);
    await expect(nonOpPage.getByRole("navigation", { name: "사이트 메뉴" })).toHaveCount(0);
  } finally {
    await nonOpContext.close();
  }
});

test("/board 한 줄 목록 요소·고정 공지 최대 3건·구 URL 폴백·공지/종목/검색 필터", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  const sampleImage = {
    id: "img-1",
    mime: "image/png",
    width: 800,
    height: 600,
    url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=",
  };
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({ id: "n-1", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 1", createdAtMs: base + 40_000 }),
      makeSamplePost({ id: "n-2", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 2", createdAtMs: base + 30_000 }),
      makeSamplePost({ id: "n-3", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 3", createdAtMs: base + 20_000 }),
      makeSamplePost({ id: "n-4", kind: "notice", category: "notice", pinnedNotice: true, title: "고정 공지 4", createdAtMs: base + 10_000 }),
      makeSamplePost({
        id: "post-popular",
        title: "인기 분석 글 삼성전자",
        body: "첫째 줄 수급 정리\n둘째 줄 거래대금 변화",
        category: "analysis",
        symbols: ["005930", "000660"],
        images: [sampleImage],
        authorName: "차트보는곰",
        voteCount: 40,
        commentCount: 6,
        editorPick: true,
        createdAtMs: base + 1000,
      }),
      makeSamplePost({
        id: "post-strategy",
        title: "전략 글 세 종목 비교",
        category: "strategy",
        symbols: ["005930", "000660", "035420"],
        authorName: "별빛트레이더",
        voteCount: 12,
        commentCount: 3,
        editorPick: false,
        createdAtMs: base + 2000,
      }),
      makeSamplePost({
        id: "post-latest",
        title: "최신 질문 글 하이닉스",
        category: "question",
        symbols: ["000660"],
        authorName: "수급연구소",
        voteCount: 1,
        commentCount: 2,
        editorPick: false,
        createdAtMs: base + 5000,
      }),
    ],
  });

  await page.goto("/board");
  const list = page.getByTestId("board-list");
  await expect(list).toBeVisible();
  await expect(page.getByRole("group", { name: "분류 필터" })).toHaveCount(0);

  const feedGroup = page.getByRole("radiogroup", { name: "게시판 정렬" });
  await expect(feedGroup.getByRole("radio")).toHaveText(["인기", "최신"]);

  const noticeRows = list.locator('.bl-row[data-notice="true"]');
  await expect(noticeRows).toHaveCount(3);
  await expect(noticeRows.nth(0)).toContainText("고정 공지 1");
  await expect(list).not.toContainText("고정 공지 4");

  const popularRow = list.locator('.bl-row[data-post-id="post-popular"]');
  await expect(popularRow).toContainText("분석");
  await expect(popularRow).toContainText("인기 분석 글 삼성전자");
  await expect(popularRow).toContainText("운영 추천");
  await expect(popularRow.getByRole("img", { name: "그림 있음" })).toBeVisible();
  await expect(popularRow).toContainText("첫째 줄 수급 정리 둘째 줄 거래대금 변화");
  await expect(popularRow.locator(".bl-symbols")).toHaveText("삼성전자, SK하이닉스");
  await expect(popularRow.locator(".bl-author")).toHaveText("차트보는곰");
  await expect(popularRow.locator(".bl-count")).toHaveText(["추천 40", "댓글 6"]);

  const strategyRow = list.locator('.bl-row[data-post-id="post-strategy"]');
  await expect(strategyRow.locator(".bl-symbols")).toHaveText("삼성전자, SK하이닉스 외 1");

  await feedGroup.getByRole("radio", { name: "최신", exact: true }).click();
  await expect(page).toHaveURL(/\/board\?feed=latest$/);
  await expect(list.locator('.bl-row:not([data-notice="true"])').first()).toHaveAttribute("data-post-id", "post-latest");

  for (const legacyUrl of ["/board?feed=picks", "/board?cat=analysis", "/board?cat=strategy", "/board?cat=question", "/board?cat=free"]) {
    await page.goto(legacyUrl);
    await expect(feedGroup.getByRole("radio", { name: "인기", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(list.locator('.bl-row:not([data-notice="true"])')).toHaveCount(3);
  }

  await page.goto("/board?cat=notice");
  await expect(page.getByRole("button", { name: "공지 필터 해제", exact: true })).toBeVisible();
  await expect(list.locator('.bl-row[data-notice="true"]')).toHaveCount(4);
  await page.getByRole("button", { name: "공지 필터 해제", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(list.locator('.bl-row:not([data-notice="true"])')).toHaveCount(3);

  await page.goto("/board?symbol=005930");
  await expect(page.getByText("종목 005930")).toBeVisible();
  await expect(list.locator('.bl-row[data-post-id="post-popular"]')).toBeVisible();
  await expect(list.locator('.bl-row[data-post-id="post-latest"]')).toHaveCount(0);

  await page.getByRole("button", { name: "종목 필터 해제", exact: true }).click();
  await expect(page.getByText("종목 005930")).toHaveCount(0);
  await page.getByRole("textbox", { name: "게시판 검색" }).fill("하이닉스");
  await page.getByRole("textbox", { name: "게시판 검색" }).press("Enter");
  await expect(page).toHaveURL(/q=%ED%95%98%EC%9D%B4%EB%8B%89%EC%8A%A4/);
  await expect(page.getByText("검색: 하이닉스")).toBeVisible();
  await expect(list.locator('.bl-row[data-post-id="post-latest"]')).toBeVisible();
  await expect(list.locator('.bl-row[data-post-id="post-popular"]')).toHaveCount(0);
});

test("AC1: 1440x900 /board에서 고정 공지 2건과 글 20건 중 첫 화면에 글 15건 이상이 완전히 보인다", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  const sampleImage = {
    id: "img-ac1",
    mime: "image/png",
    width: 800,
    height: 600,
    url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=",
  };
  const categories = ["analysis", "strategy", "question", "free"] as const;
  const notices = [
    makeSamplePost({ id: "ac1-n1", kind: "notice", category: "notice", pinnedNotice: true, title: "게시판 이용 안내", createdAtMs: base + 200_000 }),
    makeSamplePost({ id: "ac1-n2", kind: "notice", category: "notice", pinnedNotice: true, title: "11월 정기 점검 안내", createdAtMs: base + 190_000 }),
  ];
  const posts = Array.from({ length: 20 }, (_, i) =>
    makeSamplePost({
      id: `ac1-p${i + 1}`,
      category: categories[i % categories.length]!,
      title: `장중 수급과 거래대금 관찰 기록 ${i + 1}`,
      body: `첫 번째 문단에서 거래대금과 업종 흐름을 정리했습니다.\n\n두 번째 문단에서 다음 날 확인할 기준을 적었습니다.`,
      symbols: i % 3 === 0 ? ["005930", "000660"] : i % 3 === 1 ? ["005930"] : [],
      images: i % 4 === 0 ? [sampleImage] : [],
      editorPick: i < 2,
      voteCount: 40 - i,
      commentCount: (i % 7) + 1,
      createdAtMs: base + (20 - i) * 60_000,
    }),
  );
  new CommunityFixture(scenario, { posts: [...notices, ...posts] });

  await page.goto("/board");
  const list = page.getByTestId("board-list");
  await expect(list.locator(".bl-row")).toHaveCount(22);

  const measure = await page.evaluate(() => {
    const stage = document.querySelector(".page-stage")!;
    const stageRect = stage.getBoundingClientRect();
    const listEl = document.querySelector('[data-testid="board-list"]')!;
    const listRect = listEl.getBoundingClientRect();
    const rows = Array.from(listEl.querySelectorAll<HTMLElement>(".bl-row"));
    let fullyVisibleNotices = 0;
    let fullyVisiblePosts = 0;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      const visible = rect.top >= stageRect.top - 0.5 && rect.bottom <= stageRect.bottom + 0.5;
      if (!visible) continue;
      if (row.dataset.notice === "true") fullyVisibleNotices += 1;
      else fullyVisiblePosts += 1;
    }
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      stageHeight: Math.round(stageRect.height),
      listTop: Math.round(listRect.top),
      rowHeight: Math.round(rows[0]?.getBoundingClientRect().height ?? 0),
      fullyVisibleNotices,
      fullyVisiblePosts,
    };
  });

  console.log(`AFTER_MEASURE=${JSON.stringify(measure)}`);
  expect(measure.fullyVisibleNotices).toBe(2);
  expect(measure.fullyVisiblePosts).toBeGreaterThanOrEqual(15);
});

test("AC3: /board 글 클릭 분할 보기·다른 글 전환·Esc 및 닫기 스크롤 복원·직접 /board/:id 진입", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  const posts = [
    makeSamplePost({ id: "sp-n1", kind: "notice", category: "notice", pinnedNotice: true, title: "분할 보기 공지", createdAtMs: base + 100_000 }),
    ...Array.from({ length: 24 }, (_, i) =>
      makeSamplePost({
        id: `sp-${i + 1}`,
        category: "analysis",
        title: `분할 보기 테스트 글 ${i + 1}`,
        body: `분할 보기 테스트 글 ${i + 1}의 상세 본문 내용입니다.`,
        voteCount: 30 - i,
        createdAtMs: base + (24 - i) * 60_000,
      }),
    ),
  ];
  new CommunityFixture(scenario, { posts });

  await page.goto("/board");
  const list = page.getByTestId("board-list");
  await expect(list.locator(".bl-row")).toHaveCount(25);

  const savedScrollTop = await page.evaluate(() => {
    const stage = document.querySelector(".page-stage")!;
    stage.scrollTop = 260;
    return stage.scrollTop;
  });
  expect(savedScrollTop).toBeGreaterThan(100);

  await list.locator('.bl-row[data-post-id="sp-12"]').click();
  await expect(page).toHaveURL(/\/board\/sp-12$/);

  const split = page.getByTestId("board-split");
  const splitList = page.getByTestId("board-list");
  const readPane = page.getByTestId("board-read-pane");
  await expect(split).toBeVisible();
  await expect(splitList.locator(".bl-mini")).toHaveCount(25);
  await expect(splitList.locator(".bl-row")).toHaveCount(0);
  await expect(splitList.locator('.bl-mini[data-post-id="sp-12"]')).toHaveAttribute("data-selected", "true");
  await expect(splitList.locator('.bl-mini[data-post-id="sp-12"]')).toHaveAttribute("aria-current", "true");
  await expect(readPane).toContainText("분할 보기 테스트 글 12의 상세 본문 내용입니다.");
  await expect(readPane.getByTestId("post-disclaimer")).toHaveText(COMMUNITY_DISCLAIMER);

  const splitListTextWidth = await splitList.evaluate((node) => {
    const style = getComputedStyle(node);
    return node.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  expect(Math.abs(splitListTextWidth - 420)).toBeLessThanOrEqual(2);

  await splitList.locator('.bl-mini[data-post-id="sp-15"]').click();
  await expect(page).toHaveURL(/\/board\/sp-15$/);
  await expect(splitList.locator('.bl-mini[data-post-id="sp-15"]')).toHaveAttribute("data-selected", "true");
  await expect(readPane).toContainText("분할 보기 테스트 글 15의 상세 본문 내용입니다.");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByTestId("board-split")).toHaveCount(0);
  await expect(page.getByTestId("board-list").locator(".bl-row")).toHaveCount(25);
  const restoredAfterEsc = await page.evaluate(() => document.querySelector(".page-stage")!.scrollTop);
  expect(Math.abs(restoredAfterEsc - savedScrollTop)).toBeLessThanOrEqual(2);

  await page.getByTestId("board-list").locator('.bl-row[data-post-id="sp-12"]').click();
  await expect(page).toHaveURL(/\/board\/sp-12$/);
  await page.getByRole("button", { name: "본문 닫기", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByTestId("board-split")).toHaveCount(0);
  await expect(page.getByTestId("board-list").locator(".bl-row")).toHaveCount(25);
  const restoredAfterClose = await page.evaluate(() => document.querySelector(".page-stage")!.scrollTop);
  expect(Math.abs(restoredAfterClose - savedScrollTop)).toBeLessThanOrEqual(2);

  await page.goto("/board/sp-15");
  await expect(page.getByTestId("board-split")).toBeVisible();
  await expect(page.getByTestId("board-list").locator('.bl-mini[data-post-id="sp-15"]')).toHaveAttribute("data-selected", "true");
  await expect(page.getByTestId("board-read-pane")).toContainText("분할 보기 테스트 글 15의 상세 본문 내용입니다.");
});

test("AC4·AC9: 글쓰기 분류 라디오 강조, 운영 추천 토글", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    roles: ["operator"],
    posts: [
      makeSamplePost({
        id: "op-post-1",
        title: "운영 추천 대상 글",
        body: "운영자가 추천 배지를 붙이고 뗄 수 있는지 확인합니다.",
        category: "analysis",
        editorPick: false,
        voteCount: 25,
      }),
    ],
  });

  await page.goto("/board");
  await page.getByRole("button", { name: "글쓰기", exact: true }).click();
  const catGroup = page.getByRole("radiogroup", { name: "글 분류" });
  const analysisRadio = catGroup.getByRole("radio", { name: "분석", exact: true });
  const strategyRadio = catGroup.getByRole("radio", { name: "전략", exact: true });
  await expect(analysisRadio).toHaveAttribute("aria-checked", "true");
  await expect(strategyRadio).toHaveAttribute("aria-checked", "false");

  const selectedBgBefore = await analysisRadio.evaluate((el) => getComputedStyle(el).backgroundColor);
  const unselectedBgBefore = await strategyRadio.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(selectedBgBefore).not.toBe(unselectedBgBefore);

  await strategyRadio.click();
  await expect(strategyRadio).toHaveAttribute("aria-checked", "true");
  await expect(analysisRadio).toHaveAttribute("aria-checked", "false");
  await expect(strategyRadio).toHaveCSS("background-color", selectedBgBefore);
  await expect(analysisRadio).toHaveCSS("background-color", unselectedBgBefore);

  await page.getByRole("button", { name: "닫기", exact: true }).click();

  await page.getByTestId("board-list").locator('.bl-row[data-post-id="op-post-1"]').click();
  const readPane = page.getByTestId("board-read-pane");
  const opBar = readPane.locator(".board-op-bar");
  await expect(opBar).toBeVisible();
  await opBar.getByRole("button", { name: "운영 추천", exact: true }).click();
  await expect(opBar.getByRole("button", { name: "운영 추천 해제", exact: true })).toBeVisible();
  await expect(readPane.locator(".board-detail-facts")).toContainText("운영 추천");
  await expect(page.getByTestId("board-list").locator('.bl-mini[data-post-id="op-post-1"]')).toContainText("운영 추천");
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

  await page.goto("/chart");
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

  await railA.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await expect(bannerA).toBeVisible();
  const pageTopbarBox = (await page.getByRole("toolbar", { name: "사이트 메뉴" }).boundingBox())!;
  const pageRailBox = (await railA.boundingBox())!;
  const pageBannerBox = (await bannerA.boundingBox())!;
  expect(pageBannerBox.y).toBeGreaterThanOrEqual(pageTopbarBox.y + pageTopbarBox.height);
  expect(pageBannerBox.x + pageBannerBox.width).toBeLessThanOrEqual(pageRailBox.x);
  expect(Math.abs(pageBannerBox.y - pageRailBox.y)).toBeLessThanOrEqual(1);

  await railA.getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.getByRole("main", { name: "작업 영역", exact: true })).toBeVisible();

  await bannerA.getByRole("button", { name: "중요 공지 닫기", exact: true }).click();
  await expect(bannerA).toHaveCount(0);
  await pollSaved(() => community.dismissedBroadcastIds.has("bc-important-1")).toBe(true);

  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(contextB);
    const pageB = await contextB.newPage();
    await pageB.goto("/chart");
    await expect(pageB.getByRole("navigation", { name: "옆 막대" })).toBeVisible();
    await pollSaved(() =>
      scenario.requests.filter((r) => new URL(r.url()).pathname === "/v1/community/inbox").length,
    ).toBeGreaterThanOrEqual(2);
    await expect(pageB.getByTestId("important-notice-banner")).toHaveCount(0);

    const bellA = accountMenuButton(page);
    await expect(bellA).toHaveAccessibleName(/, 안 본 알림 1개$/);

    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(2);

    community.pushBroadcast(
      makeSampleBroadcast({
        id: "bc-normal-1",
        severity: "normal",
        title: "일반 안내 업데이트",
        body: "알림 목록에서만 확인하는 일반 안내입니다",
      }),
    );

    await expect(bellA).toHaveAccessibleName(/, 안 본 알림 2개$/);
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

    await Promise.all([page.goto("/chart"), pageB.goto("/chart")]);
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    await pageB.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();

    const panelA = page.getByTestId("chat-window");
    const panelB = pageB.getByTestId("chat-window");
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

test("떠 있는 채팅 창: 토글, 헤더 드래그 이동, 모서리 크기 조절, 새로고침 유지, 뷰포트 경계 고정", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { nickname: "테스터" });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatButton = rail.getByRole("button", { name: /^채팅/ });
  const chatWindow = page.getByTestId("chat-window");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await expect(chatButton).toHaveAttribute("aria-pressed", "true");

  await chatButton.click();
  await expect(chatWindow).toHaveCount(0);
  await expect(chatButton).toHaveAttribute("aria-pressed", "false");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await settled(chatWindow);
  const initialBox = (await chatWindow.boundingBox())!;

  const head = page.getByTestId("chat-window-head");
  const headBox = (await head.boundingBox())!;
  const dragStartX = headBox.x + 80;
  const dragStartY = headBox.y + headBox.height / 2;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragStartX - 240, dragStartY + 50, { steps: 6 });
  await page.mouse.up();

  const movedBox = (await chatWindow.boundingBox())!;
  expect(Math.round(movedBox.x - initialBox.x)).toBe(-240);
  expect(Math.round(movedBox.y - initialBox.y)).toBe(50);
  expect(Math.round(movedBox.width)).toBe(Math.round(initialBox.width));
  expect(Math.round(movedBox.height)).toBe(Math.round(initialBox.height));

  const seHandle = page.getByTestId("chat-window-resize-se");
  const seBox = (await seHandle.boundingBox())!;
  const resizeStartX = seBox.x + seBox.width / 2;
  const resizeStartY = seBox.y + seBox.height / 2;
  await page.mouse.move(resizeStartX, resizeStartY);
  await page.mouse.down();
  await page.mouse.move(resizeStartX + 80, resizeStartY + 60, { steps: 6 });
  await expect(chatWindow.locator(".edge-light")).toHaveCSS("opacity", "1");
  await page.mouse.up();
  await expect(chatWindow.locator(".edge-light")).not.toHaveAttribute("data-resizing");

  const resizedBox = (await chatWindow.boundingBox())!;
  expect(Math.round(resizedBox.x)).toBe(Math.round(movedBox.x));
  expect(Math.round(resizedBox.y)).toBe(Math.round(movedBox.y));
  expect(Math.round(resizedBox.width - movedBox.width)).toBe(80);
  expect(Math.round(resizedBox.height - movedBox.height)).toBe(60);

  await page.reload();
  await expect(chatWindow).toBeVisible();
  await settled(chatWindow);
  const reloadedBox = (await chatWindow.boundingBox())!;
  expect(Math.abs(reloadedBox.x - resizedBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(reloadedBox.y - resizedBox.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(reloadedBox.width - resizedBox.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(reloadedBox.height - resizedBox.height)).toBeLessThanOrEqual(2);

  const headAfterReload = (await head.boundingBox())!;
  await page.mouse.move(headAfterReload.x + 80, headAfterReload.y + headAfterReload.height / 2);
  await page.mouse.down();
  await page.mouse.move(-500, -500, { steps: 6 });
  await page.mouse.up();

  const topLeftBox = (await chatWindow.boundingBox())!;
  expect(topLeftBox.x).toBeGreaterThanOrEqual(0);
  expect(topLeftBox.y).toBeGreaterThanOrEqual(0);

  const headAtTopLeft = (await head.boundingBox())!;
  await page.mouse.move(headAtTopLeft.x + 80, headAtTopLeft.y + headAtTopLeft.height / 2);
  await page.mouse.down();
  await page.mouse.move(2400, 2000, { steps: 6 });
  await page.mouse.up();

  const bottomRightBox = (await chatWindow.boundingBox())!;
  expect(bottomRightBox.x + bottomRightBox.width).toBeLessThanOrEqual(1440);
  expect(bottomRightBox.y + bottomRightBox.height).toBeLessThanOrEqual(900);

  await page.setViewportSize({ width: 1024, height: 640 });
  await expect.poll(async () => {
    const box = await chatWindow.boundingBox();
    if (!box) return false;
    return box.x >= 0 && box.y >= 0 && box.x + box.width <= 1024 && box.y + box.height <= 640;
  }).toBe(true);

  await chatWindow.getByLabel("채팅 메시지").focus();
  await page.keyboard.press("Escape");
  await expect(chatWindow).toHaveCount(0);
  await expect(chatButton).toHaveAttribute("aria-pressed", "false");
});

test("떠 있는 채팅 창: 페이지 이동 시 열린 상태·대화 유지, 안 읽은 배지 제어", async ({ page, scenario }) => {
  const community = new CommunityFixture(scenario, {
    nickname: "테스터",
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatButton = rail.getByRole("button", { name: /^채팅/ });
  const chatWindow = page.getByTestId("chat-window");

  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);

  community.pushChatMessage({
    accountId: "acct-other",
    authorName: "상대방",
    authorIsOperator: false,
    isMine: false,
    body: "창 닫힘 중 도착한 첫 메시지",
    hidden: false,
    createdAtMs: Date.now(),
  });
  await expect(chatButton.locator(".page-rail-badge")).toHaveText("1");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await expect(chatButton.locator(".page-rail-badge")).toHaveCount(0);
  await expect(chatWindow).toContainText("창 닫힘 중 도착한 첫 메시지");

  community.pushChatMessage({
    accountId: "acct-other",
    authorName: "상대방",
    authorIsOperator: false,
    isMine: false,
    body: "창 열림 중 도착한 두 번째 메시지",
    hidden: false,
    createdAtMs: Date.now() + 1000,
  });
  await expect(chatWindow).toContainText("창 열림 중 도착한 두 번째 메시지");
  await expect(chatButton.locator(".page-rail-badge")).toHaveCount(0);

  const chatInput = chatWindow.getByLabel("채팅 메시지");
  await chatInput.fill("페이지 이동 후에도 남는 입력");

  await rail.getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.getByRole("main", { name: "작업 영역", exact: true })).toBeVisible();
  await expect(chatWindow).toBeVisible();
  await expect(chatWindow).toContainText("창 열림 중 도착한 두 번째 메시지");
  await expect(chatInput).toHaveValue("페이지 이동 후에도 남는 입력");

  await rail.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await expect(chatWindow).toBeVisible();
  await expect(chatInput).toHaveValue("페이지 이동 후에도 남는 입력");

  const placed = (await chatWindow.boundingBox())!;
  for (const [name, mainName] of [["게시판", "게시판"], ["요청사항", "요청사항"]] as const) {
    await rail.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("main", { name: mainName, exact: true })).toBeVisible();
    await expect(chatInput).toHaveValue("페이지 이동 후에도 남는 입력");
    expect(await chatWindow.boundingBox()).toEqual(placed);
  }
});

test("떠 있는 채팅 창은 옆 막대와 위 막대 위로 끌어 놓을 수 있고 종을 열고 페이지를 바꿔도 그 자리에 남는다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { nickname: "테스터" });
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatWindow = page.getByTestId("chat-window");
  const bell = accountMenuButton(page);
  const dragTo = async (x: number, y: number) => {
    const head = (await page.getByTestId("chat-window-head").boundingBox())!;
    await page.mouse.move(head.x + 80, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.up();
  };
  const chatIsOnTop = () =>
    chatWindow.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const points = [[box.left + 20, box.top + 12], [box.right - 20, box.top + 12], [box.right - 20, box.bottom - 20]] as const;
      return points.every(([x, y]) => node.contains(document.elementFromPoint(x, y)));
    });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/heatmap");
    await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
    await expect(rail).toBeVisible();
    if (viewport.width === 1440) await rail.getByRole("button", { name: /^채팅/ }).click();
    await expect(chatWindow).toBeVisible();
    await settled(chatWindow);

    await dragTo(viewport.width + 400, -200);
    const placed = (await chatWindow.boundingBox())!;
    expect(placed.x + placed.width).toBe(viewport.width - 8);
    expect(placed.y).toBe(8);
    expect(await chatIsOnTop()).toBe(true);

    await bell.evaluate((node: HTMLButtonElement) => node.click());
    await expect(accountPopover(page)).toBeVisible();
    expect(await chatWindow.boundingBox()).toEqual(placed);
    await page.keyboard.press("Escape");
    await rail.getByRole("link", { name: "게시판", exact: true }).evaluate((node: HTMLAnchorElement) => node.click());
    await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
    expect(await chatWindow.boundingBox()).toEqual(placed);
  }
});

test.describe("휴대폰 커뮤니티", () => {
  test.use(PHONE);

  test("390x844에서 내 것의 게시판 이동, 홈 공지 띠·커뮤니티 인기, 종목 페이지 커뮤니티 탭과 스크린샷", async ({ page, scenario }) => {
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

    await openPhonePlace(page, "내 것");
    const communityMenuBtn = page.getByRole("navigation", { name: "내 것" }).getByRole("button", { name: "게시판", exact: true });
    await expect(communityMenuBtn).toBeVisible();
    await saveEvidence(page, "phone-menu.png");

    await communityMenuBtn.click();
    await expect(page).toHaveURL(/\/board$/);
    await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();

    await page.goto("/?screen=stock&code=005930&section=talk");
    const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
    await expect(tabs.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(tabs.getByRole("tab", { name: "의견", exact: true })).toHaveCount(0);
  });
});
