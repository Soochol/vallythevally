import { toasts } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { COMMUNITY_DISCLAIMER } from "../src/api/community";
import { serveBacktest } from "./fixtures/backtest-data";
import { CommunityFixture, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { SAMPLE_OPS_STATUS } from "./fixtures/operator/opsData";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";
import { expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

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
  const commonGroup = rail.locator('[data-group="common"]');
  const settingsGroup = rail.locator('[data-group="settings"]');
  await expect(pagesGroup.getByRole("link")).toHaveCount(7);
  for (const label of ["홈", "차트", "히트맵", "ETF", "매매 복기", "백테스트", "운영"]) {
    await expect(pagesGroup.getByRole("link", { name: label, exact: true })).toBeVisible();
  }
  for (const label of ["채팅", "소식", "게시판"]) {
    await expect(commonGroup.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  const venueBox = (await settingsGroup.getByRole("combobox", { name: "거래소", exact: true }).boundingBox())!;
  const themeBox = (await settingsGroup.getByRole("button", { name: /모드로 바꾸기$/ }).boundingBox())!;
  expect(venueBox.y + venueBox.height).toBeLessThanOrEqual(themeBox.y);

  await saveEvidence(page, "desktop-chart-layer.png");

  const pagePaths = [
    ["/home", "홈"],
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

    const siteToolbar = page.getByRole("toolbar", { name: "사이트 메뉴" });
    const brandLink = siteToolbar.getByRole("link", { name: "tikk", exact: true });
    await expect(brandLink).toHaveAttribute("href", "/home");
    await expect(brandLink).toHaveAttribute("title", "홈으로 이동");
    const siteNav = page.getByRole("navigation", { name: "사이트 메뉴" });

    await expect(siteNav).toHaveCount(0);
    await expect(page.locator(".site-nav")).toHaveCount(0);
    await expect(siteToolbar.locator(".page-topbar-title")).toHaveText(mainName);

    if (routePath === "/home") {
      await expect(siteToolbar.getByRole("button", { name: "커뮤니티", exact: true })).toHaveCount(0);
      await expect(page.getByTestId("logged-in-home")).toBeVisible();
      await saveEvidence(page, "desktop-page-home.png");
    }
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
    await nonOpPage.goto("/");
    await expect(nonOpPage.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "운영" })).toHaveCount(0);
    await nonOpPage.goto("/home");
    await expect(nonOpPage.getByRole("navigation", { name: "사이트 메뉴" })).toHaveCount(0);
    await expect(nonOpPage.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "운영" })).toHaveCount(0);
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

test("AC4·AC8·AC9: 사이드 시트 두 줄 목록·분류 필터 없음, 글쓰기 분류 라디오 강조, 운영 추천 토글", async ({ page, scenario }) => {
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
      makeSamplePost({
        id: "op-post-2",
        title: "두 번째 시트 글",
        body: "사이드 시트 두 줄 목록 확인용 본문입니다.",
        category: "strategy",
        editorPick: false,
        voteCount: 10,
      }),
    ],
  });

  await page.goto("/home");
  await expect(page.getByRole("main", { name: "홈", exact: true })).toBeVisible();

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^게시판/ }).click();
  const panel = page.getByTestId("comm-panel");
  await expect(panel).toBeVisible();

  const widthGroup = panel.getByRole("radiogroup", { name: "판 폭", exact: true });
  for (const presetLabel of ["좁게", "절반", "넓게"] as const) {
    await widthGroup.getByRole("radio", { name: presetLabel, exact: true }).click();
    await expect(panel.getByRole("group", { name: "분류 필터" })).toHaveCount(0);
    await expect(panel.getByRole("radiogroup", { name: "게시판 정렬" }).getByRole("radio")).toHaveText(["인기", "최신"]);
    await expect(panel.locator(".board-sheet-list .bl-mini")).toHaveCount(2);
    await expect(panel.locator(".board-card")).toHaveCount(0);
  }

  await panel.getByRole("button", { name: "게시판 페이지로", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(panel).toHaveCount(0);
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

test("게시판 사이드 시트 기본 half·드래그 스냅·작업 영역 축소·레이아웃 미저장", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    posts: [makeSamplePost({ id: "drag-post-1", title: "폭 조절 점검 글", body: "끌어서 폭을 바꿉니다." })],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const workspace = page.getByRole("main", { name: "작업 영역" });
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const workspaceBefore = (await workspace.boundingBox())!;

  await rail.getByRole("button", { name: /^게시판/ }).click();
  const panel = page.getByTestId("comm-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-panel-kind", "board");
  await expect(panel).toHaveAttribute("data-sheet-preset", "half");
  await expect(panel).toHaveAttribute("data-sheet-layout", "split");
  await expect(panel).toHaveAttribute("data-sheet-mode", "push");

  const panelBox = (await panel.boundingBox())!;
  const railBox = (await rail.boundingBox())!;
  const workspaceAfter = (await workspace.boundingBox())!;
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(railBox.x);
  expect(workspaceAfter.x + workspaceAfter.width).toBeLessThanOrEqual(panelBox.x);
  expect(workspaceBefore.width - workspaceAfter.width).toBeGreaterThanOrEqual(500);

  const handle = page.getByTestId("comm-panel-resize");
  const handleBox = (await handle.boundingBox())!;
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - 300, startY, { steps: 6 });
  await page.mouse.up();
  await expect(panel).toHaveAttribute("data-sheet-preset", "wide");

  const wideHandle = (await handle.boundingBox())!;
  await page.mouse.move(wideHandle.x + wideHandle.width / 2, wideHandle.y + wideHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(wideHandle.x + 600, wideHandle.y + wideHandle.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(panel).toHaveAttribute("data-sheet-preset", "narrow");
  expect(Math.round((await panel.boundingBox())!.width)).toBe(360);

  const savedLayoutJson = JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID));
  expect(savedLayoutJson).not.toContain("commPanel");
  expect(savedLayoutJson).not.toContain("comm-panel");
  expect(savedLayoutJson).not.toContain("panelWidth");
});

test("레일 사이드 시트: 한 번에 하나 열림, 3단 폭 프리셋·드래그 스냅·시트별 폭 유지, 1열/2열 전환과 스크린샷", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "sheet-post-1",
        title: "반도체 업황 사이클 점검",
        body: "HBM 수요와 메모리 재고 흐름을 정리한 분석 본문입니다.",
        category: "analysis",
        symbols: ["005930"],
        voteCount: 30,
      }),
      makeSamplePost({
        id: "sheet-post-2",
        title: "2차전지 수급 변화 메모",
        body: "외국인 순매수 전환 시점과 거래량 변화 기록입니다.",
        category: "strategy",
        symbols: ["000660"],
        voteCount: 12,
      }),
    ],
    broadcasts: [
      makeSampleBroadcast({
        id: "bc-sheet-1",
        severity: "normal",
        title: "장 시작 안내",
        body: "오늘의 주요 일정과 공지 사항입니다.",
      }),
    ],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const newsBtn = rail.getByRole("button", { name: /^소식/ });
  const boardBtn = rail.getByRole("button", { name: /^게시판/ });
  const panel = page.getByTestId("comm-panel");
  const railBox = (await rail.boundingBox())!;

  await newsBtn.click();
  await expect(panel).toHaveCount(1);
  await expect(panel).toHaveAttribute("data-panel-kind", "news");
  const newsBox = (await panel.boundingBox())!;
  expect(newsBox.x + newsBox.width).toBeLessThanOrEqual(railBox.x);
  await expect(newsBtn).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toHaveAttribute("data-sheet-preset", "narrow");
  await expect(panel).toHaveAttribute("data-sheet-layout", "single");
  await expect(panel.locator(".comm-news-item")).toHaveCount(1);
  await expect(panel.locator('[data-sheet-pane="detail"]')).toHaveCount(0);
  expect(Math.round((await panel.boundingBox())!.width)).toBe(360);

  await boardBtn.click();
  await expect(panel).toHaveCount(1);
  await expect(panel).toHaveAttribute("data-panel-kind", "board");
  await expect(newsBtn).toHaveAttribute("aria-pressed", "false");
  await expect(boardBtn).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toHaveAttribute("data-sheet-preset", "half");
  await expect(panel).toHaveAttribute("data-sheet-layout", "split");
  await expect(panel.locator('[data-sheet-pane="detail"]')).toContainText("HBM 수요와 메모리 재고 흐름을 정리한 분석 본문입니다.");

  const listBox = (await panel.locator('[data-sheet-pane="list"]').boundingBox())!;
  const detailBox = (await panel.locator('[data-sheet-pane="detail"]').boundingBox())!;
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(detailBox.x + 1);
  await saveEvidence(page, "rail-side-sheet-half.png");

  const widthGroup = panel.getByRole("radiogroup", { name: "판 폭", exact: true });
  await widthGroup.getByRole("radio", { name: "좁게", exact: true }).click();
  await expect(panel).toHaveAttribute("data-sheet-preset", "narrow");
  await expect(panel).toHaveAttribute("data-sheet-layout", "single");
  await expect(panel.locator('[data-sheet-pane="list"]')).toHaveCount(1);
  await expect(panel.locator('[data-sheet-pane="detail"]')).toHaveCount(0);
  expect(Math.round((await panel.boundingBox())!.width)).toBe(360);
  await saveEvidence(page, "rail-side-sheet-narrow.png");

  const handleBox = (await page.getByTestId("comm-panel-resize").boundingBox())!;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x - 560, handleBox.y + handleBox.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(panel).toHaveAttribute("data-sheet-preset", "wide");
  await expect(panel).toHaveAttribute("data-sheet-layout", "split");
  const wideWidth = Math.round((await panel.boundingBox())!.width);
  expect(Math.abs(wideWidth - Math.round((1440 - 56) * 2 / 3))).toBeLessThanOrEqual(4);

  await page.reload();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-panel-kind", "board");
  await expect(panel).toHaveAttribute("data-sheet-preset", "wide");

  await newsBtn.click();
  await expect(panel).toHaveAttribute("data-panel-kind", "news");
  await expect(panel).toHaveAttribute("data-sheet-preset", "narrow");
});

test("레일 사이드 시트: 게시판 본문 열람·URL 유지·↗ 페이지 이동 및 같은 버튼·Esc 닫기", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "inline-post-1",
        title: "첫 번째 분석 글",
        body: "첫 번째 분석 글의 상세 내용입니다.",
        voteCount: 20,
      }),
      makeSamplePost({
        id: "inline-post-2",
        title: "두 번째 전략 글",
        body: "두 번째 전략 글의 핵심 요약 본문입니다.",
        voteCount: 10,
      }),
    ],
  });

  await page.goto("/home");
  await expect(page.getByRole("main", { name: "홈", exact: true })).toBeVisible();

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const boardBtn = rail.getByRole("button", { name: /^게시판/ });
  const panel = page.getByTestId("comm-panel");

  await boardBtn.click();
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/home$/);

  await panel.getByRole("button", { name: /두 번째 전략 글/ }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(panel.locator('[data-sheet-pane="detail"]')).toContainText("두 번째 전략 글의 핵심 요약 본문입니다.");
  await expect(panel.getByTestId("post-disclaimer")).toHaveText(COMMUNITY_DISCLAIMER);

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(boardBtn).toHaveAttribute("aria-pressed", "false");

  await boardBtn.click();
  await expect(panel).toBeVisible();
  await boardBtn.click();
  await expect(panel).toHaveCount(0);

  await boardBtn.click();
  await panel.getByRole("button", { name: "게시판 페이지로", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
  await expect(panel).toHaveCount(0);

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await rail.getByRole("button", { name: /^소식/ }).click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("레일 사이드 시트: 1280px 이상 push 밀어냄과 1280px 미만 overlay 덮음", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({
        id: "mode-post-1",
        title: "push/overlay 모드 점검 글",
        body: "뷰포트 폭에 따른 밀어냄과 덮음 동작을 확인합니다.",
      }),
    ],
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const workspace = page.getByRole("main", { name: "작업 영역" });
  const panel = page.getByTestId("comm-panel");

  await rail.getByRole("button", { name: /^게시판/ }).click();
  await expect(panel).toHaveAttribute("data-sheet-mode", "push");
  const pushMain = (await workspace.boundingBox())!;
  const pushPanel = (await panel.boundingBox())!;
  const pushRail = (await rail.boundingBox())!;
  expect(pushMain.x + pushMain.width).toBeLessThanOrEqual(pushPanel.x);
  expect(pushPanel.x + pushPanel.width).toBeLessThanOrEqual(pushRail.x);

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(panel).toHaveAttribute("data-sheet-mode", "overlay");
  const overlayMain = (await workspace.boundingBox())!;
  const overlayPanel = (await panel.boundingBox())!;
  const overlayRail = (await rail.boundingBox())!;
  expect(overlayMain.x + overlayMain.width).toBeGreaterThan(overlayPanel.x);
  expect(overlayPanel.x + overlayPanel.width).toBeLessThanOrEqual(overlayRail.x);
});

test("중요 공지 띠 '소식에서 보기' 클릭 시 소식 시트에서 해당 공지가 그 자리에서 펼쳐진다", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  new CommunityFixture(scenario, {
    broadcasts: [
      makeSampleBroadcast({
        id: "bc-newer-normal",
        severity: "normal",
        title: "최신 일반 안내",
        body: "일반 안내 본문입니다.",
        createdAtMs: base + 60_000,
      }),
      makeSampleBroadcast({
        id: "bc-imp-target",
        severity: "important",
        title: "긴급 시스템 점검 공지",
        body: "오늘 18시부터 30분간 점검이 예정되어 있습니다.",
        createdAtMs: base + 10_000,
      }),
    ],
  });

  await page.goto("/");
  const banner = page.getByTestId("important-notice-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("긴급 시스템 점검 공지");

  await banner.getByRole("button", { name: "소식에서 보기", exact: true }).click();

  const panel = page.getByTestId("comm-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-panel-kind", "news");
  await expect(panel).toHaveAttribute("data-sheet-preset", "narrow");
  const target = panel.locator('[data-news-id="b:bc-imp-target"]');
  await expect(target.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  await expect(target).toContainText("긴급 시스템 점검 공지");
  await expect(target).toContainText("오늘 18시부터 30분간 점검이 예정되어 있습니다.");
  await expect(panel.locator('[data-news-id="b:bc-newer-normal"]').getByRole("button")).toHaveAttribute("aria-expanded", "false");
});

test("소식의 댓글은 누르면 그 글로 가고 전체 메시지는 그 자리에서 펼쳐진다", async ({ page, scenario }) => {
  const base = Date.parse("2026-11-09T09:00:00+09:00");
  const longBody = "첫 줄은 판 폭보다 길어서 접힌 상태에서는 끝이 잘리고, 펼치면 끝까지 줄을 바꿔 모두 보입니다.";
  new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({ id: "news-post-1", title: "반도체 수급 정리", body: "외국인과 기관의 순매수를 정리했습니다." }),
      makeSamplePost({ id: "news-notice-1", title: "정기 점검 공지", body: "점검 일정 전문입니다." }),
    ],
    broadcasts: [
      makeSampleBroadcast({
        id: "news-bc-1",
        severity: "normal",
        title: "정기 점검 안내",
        body: longBody,
        noticePostId: "news-notice-1",
        createdAtMs: base,
      }),
    ],
    notifications: [
      {
        id: "news-reply-1",
        kind: "reply",
        title: '수급연구소님이 "반도체 수급 정리" 글에 댓글을 남겼습니다',
        body: "기관도 같이 보면 좋겠습니다",
        refId: "news-post-1",
        readAtMs: null,
        createdAtMs: base + 60_000,
      },
    ],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const newsBtn = page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^소식/ });
  const panel = page.getByTestId("comm-panel");
  await newsBtn.click();

  const broadcastRow = panel.locator('[data-news-id="b:news-bc-1"]');
  const broadcastBtn = broadcastRow.locator(".comm-news-item");
  const detail = broadcastRow.locator(".comm-news-detail");
  await expect(broadcastBtn).toHaveAttribute("data-unread", "true");
  const foldedHeight = (await detail.boundingBox())!.height;
  await broadcastBtn.click();
  await expect(broadcastBtn).toHaveAttribute("aria-expanded", "true");
  await expect(broadcastBtn).not.toHaveAttribute("data-unread", "true");
  expect((await detail.boundingBox())!.height).toBeGreaterThan(foldedHeight * 1.5);
  await expect(panel).toHaveAttribute("data-panel-kind", "news");
  await expect(broadcastRow.getByRole("button", { name: "공지 글 보기", exact: true })).toBeVisible();
  await broadcastBtn.click();
  await expect(broadcastBtn).toHaveAttribute("aria-expanded", "false");

  await panel.locator('[data-news-id="n:news-reply-1"]').getByRole("button").click();
  await expect(panel).toHaveAttribute("data-panel-kind", "board");
  await expect(panel.locator('[data-sheet-pane="detail"]')).toContainText("외국인과 기관의 순매수를 정리했습니다.");

  await newsBtn.click();
  await expect(panel.locator('[data-news-id="n:news-reply-1"] .comm-news-item')).not.toHaveAttribute("data-unread", "true");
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

  await railA.getByRole("link", { name: "홈", exact: true }).click();
  await expect(page.getByRole("main", { name: "홈", exact: true })).toBeVisible();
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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatButton = rail.getByRole("button", { name: /^채팅/ });
  const chatWindow = page.getByTestId("chat-window");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await expect(chatButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("comm-panel")).toHaveCount(0);

  await chatButton.click();
  await expect(chatWindow).toHaveCount(0);
  await expect(chatButton).toHaveAttribute("aria-pressed", "false");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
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
  await page.mouse.up();

  const resizedBox = (await chatWindow.boundingBox())!;
  expect(Math.round(resizedBox.x)).toBe(Math.round(movedBox.x));
  expect(Math.round(resizedBox.y)).toBe(Math.round(movedBox.y));
  expect(Math.round(resizedBox.width - movedBox.width)).toBe(80);
  expect(Math.round(resizedBox.height - movedBox.height)).toBe(60);

  await page.reload();
  await expect(chatWindow).toBeVisible();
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

test("떠 있는 채팅 창: 페이지 이동 시 열린 상태·대화 유지, 처음 자리는 사이드 시트를 피함, 안 읽은 배지 제어", async ({ page, scenario }) => {
  const community = new CommunityFixture(scenario, {
    nickname: "테스터",
    posts: [
      makeSamplePost({
        id: "float-sheet-post",
        title: "채팅 비겹침 점검 글",
        body: "사이드 시트와 떠 있는 채팅 창이 겹치지 않아야 합니다.",
      }),
    ],
    broadcasts: [
      makeSampleBroadcast({
        id: "float-sheet-news",
        severity: "normal",
        title: "소식 시트 안내",
        body: "소식 시트 본문입니다.",
      }),
    ],
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  await expect(page.getByRole("main", { name: "홈", exact: true })).toBeVisible();

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatButton = rail.getByRole("button", { name: /^채팅/ });
  const newsButton = rail.getByRole("button", { name: /^소식/ });
  const boardButton = rail.getByRole("button", { name: /^게시판/ });
  const chatWindow = page.getByTestId("chat-window");
  const sheet = page.getByTestId("comm-panel");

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

  await rail.getByRole("link", { name: "홈", exact: true }).click();
  await expect(page.getByRole("main", { name: "홈", exact: true })).toBeVisible();
  await expect(chatWindow).toBeVisible();
  await expect(chatInput).toHaveValue("페이지 이동 후에도 남는 입력");

  const expectNoOverlap = async () => {
    await expect.poll(async () => {
      const chatBox = await chatWindow.boundingBox();
      const sheetBox = await sheet.boundingBox();
      if (!chatBox || !sheetBox) return false;
      return chatBox.x + chatBox.width <= sheetBox.x + 1;
    }).toBe(true);
  };

  await newsButton.click();
  await expect(sheet).toHaveAttribute("data-panel-kind", "news");
  await expectNoOverlap();

  await boardButton.click();
  await expect(sheet).toHaveAttribute("data-panel-kind", "board");
  await expectNoOverlap();

  await sheet.getByRole("radiogroup", { name: "판 폭", exact: true }).getByRole("radio", { name: "넓게", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-sheet-preset", "wide");
  await expectNoOverlap();

  await chatButton.click();
  await expect(chatWindow).toHaveCount(0);
  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await expectNoOverlap();

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(sheet).toHaveAttribute("data-sheet-mode", "overlay");
  await expectNoOverlap();
});

test("떠 있는 채팅 창은 사이드 시트와 옆 막대, 위 막대 위로 끌어 놓을 수 있고 시트를 바꿔도 그 자리에 남는다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { nickname: "테스터" });
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const chatWindow = page.getByTestId("chat-window");
  const sheet = page.getByTestId("comm-panel");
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
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await expect(rail).toBeVisible();
    if (!(await sheet.isVisible())) await rail.getByRole("button", { name: /^게시판/ }).click();
    await expect(sheet).toBeVisible();
    if (!(await chatWindow.isVisible())) await rail.getByRole("button", { name: /^채팅/ }).click();
    await expect(chatWindow).toBeVisible();

    await dragTo(viewport.width + 400, -200);
    const placed = (await chatWindow.boundingBox())!;
    expect(placed.x + placed.width).toBe(viewport.width - 8);
    expect(placed.y).toBe(8);
    expect(await chatIsOnTop()).toBe(true);

    await rail.getByRole("button", { name: /^소식/ }).evaluate((node: HTMLButtonElement) => node.click());
    await expect(sheet).toHaveAttribute("data-panel-kind", "news");
    expect(await chatWindow.boundingBox()).toEqual(placed);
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
    const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
    const communityTab = tabs.getByRole("tab", { name: "의견", exact: true });
    await expect(communityTab).toBeVisible();
    await communityTab.click();
    await expect(communityTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("모바일 삼성전자 종목 메모입니다")).toBeVisible();
    await expectInputsReadable(page);
    await expectNoHorizontalScroll(page);
    await saveEvidence(page, "phone-stock-community.png");
  });
});
