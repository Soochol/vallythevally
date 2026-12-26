import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { serveRankings } from "./fixtures/ranking-data";
import { readyStatus, screenerScenario } from "./fixtures/screener";
import { cell, chartOf, expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneSearch, PHONE, PHONE_TOUCH_TARGET_SCREENS, type PhoneTouchTargetScreenId, openPhonePlace, openPhoneSettings, openPhoneWatchView } from "./phone";

const ALL_SCREENS = PHONE_TOUCH_TARGET_SCREENS;

type ScreenId = PhoneTouchTargetScreenId;

const SLICE_SIZE = 4;

const SLICES: readonly { readonly name: string; readonly screens: readonly ScreenId[] }[] = [
  { name: "종목차트·종목호가·홈·순위", screens: ["stock", "stock-book", "home", "rank"] },
  { name: "수급·설정·내 것·찾기", screens: ["flow", "me", "me-menu", "find"] },
  { name: "지표·관심종목·관심편집", screens: ["indicator-add", "watchlist", "watchlist-edit"] },
  { name: "스크리너·검색·설정", screens: ["screener", "search", "system-settings"] },
];

async function seedWatchlist(scenario: Scenario) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "035420"] } : list)),
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 },
  });
}

async function openScreen(page: Page, screen: ScreenId) {
  switch (screen) {
    case "stock":
      await page.goto("/?screen=stock");
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      return;
    case "stock-book":
      await page.goto("/?screen=stock&section=book");
      await expect(page.getByTestId("phone-book-body")).toBeVisible();
      return;
    case "home":
      await page.goto("/?screen=home");
      await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
      return;
    case "rank":
      await page.goto("/?screen=rank");
      await expect(page.locator("[data-phone-pane='rank'] .phone-rank-row").first()).toBeVisible();
      return;
    case "flow":
      await page.goto("/?screen=flow");
      await expect(page.locator("[data-phone-pane='flow']")).toBeVisible();
      return;
    case "me":
      await page.goto("/?screen=me&section=settings");
      await expect(page.getByRole("group", { name: "색상" })).toBeVisible();
      return;
    case "me-menu":
      await page.goto("/?screen=me");
      await expect(page.getByRole("navigation", { name: "내 것" })).toBeVisible();
      return;
    case "find":
      await page.goto("/?screen=find");
      await expect(page.getByRole("button", { name: "종목 찾기", exact: true })).toBeVisible();
      return;
    case "indicator-add":
      await page.goto("/?screen=stock");
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      await page.getByRole("button", { name: "지표", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "지표 더하기" })).toBeVisible();
      return;
    case "watchlist":
      await page.goto("/?screen=watch");
      await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
      return;
    case "watchlist-edit":
      await page.goto("/?screen=watch");
      await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
      await openPhoneWatchView(page, "목록 편집");
      await expect(page.getByRole("button", { name: "삼성전자 순서 끌기" })).toBeVisible();
      return;
    case "screener":
      await page.goto("/?screen=home");
      await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
      await openPhonePlace(page, "스크리너");
      await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
      return;
    case "search":
      await page.goto("/?screen=home");
      await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
      await openPhoneSearch(page);
      await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
      return;
    case "system-settings":
      await page.goto("/?screen=me");
      await expect(page.locator("[data-phone-pane='me']")).toBeVisible();
      await openPhoneSettings(page, "증권사 · 계좌");
      await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
      return;
  }
}

test.use(PHONE);

test("터치 대상 그룹 목록이 14개 화면을 빠짐없이 담고 그룹 크기가 4 이하다", () => {
  for (const slice of SLICES) {
    expect(slice.screens.length).toBeLessThanOrEqual(SLICE_SIZE);
  }
  const flattened = SLICES.flatMap((slice) => slice.screens);
  expect(new Set(flattened).size).toBe(flattened.length);
  expect([...flattened].sort()).toEqual([...ALL_SCREENS].sort());
});

for (const slice of SLICES) {
  test(`휴대폰 터치 대상 44px 이상 (${slice.name})`, async ({ page, scenario }) => {
    await seedWatchlist(scenario);
    serveRankings(scenario);
    for (const screen of slice.screens) {
      await openScreen(page, screen);
      await expectTouchTargets(page, { allow: screen === "stock-book" ? [".phone-stock-book-price-btn"] : [] });
      await expectNoHorizontalScroll(page);
    }
  });
}

test("페이지 머리 아래 빈 띠가 사라지고 상태 표시가 머리글 한 줄(48px) 안에 들어간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  for (const [label, path] of [["시장", "/market"], ["히트맵", "/heatmap"]] as const) {
    await page.goto(path);
    await expect(page.getByRole("main", { name: label, exact: true })).toBeVisible();
    await expect(page.locator(".page-frame-freshness")).toHaveCount(0);
    const header = page.getByTestId("phone-site-header");
    await expect(header).toBeVisible();
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(48.5);
  }
});

test("검색 대화상자에서 별 단추가 보이고 44px 이상이며 키보드 안내가 숨겨진다", async ({ page, scenario }) => {
  await seedWatchlist(scenario);
  await page.goto("/");
  await openPhoneSearch(page);
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Tab 전환")).toBeHidden();
  await expect(dialog.getByRole("group", { name: "키 안내" })).toBeHidden();
  const starMetrics = await dialog.locator("[role='option'] .group\\/star").first().evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      opacity: Number(getComputedStyle(el).opacity),
    };
  });
  expect(starMetrics.width).toBeGreaterThanOrEqual(44);
  expect(starMetrics.height).toBeGreaterThanOrEqual(44);
  expect(starMetrics.opacity).toBe(1);
});

test("스크리너를 열면 저절로 찾은 결과가 보이고 키보드 안내는 보이지 않는다", async ({ page, scenario }) => {
  screenerScenario(scenario, { status: readyStatus() });
  const existing = scenario.documents.screens();
  scenario.documents.saveScreens({
    revision: existing.revision + 1,
    screens: [
      {
        id: "scr-auto-test",
        name: "기본 식",
        markets: ["kospi", "kosdaq"],
        exclude: [],
        conditions: [],
      },
    ],
  });
  await page.goto("/");
  await openPhonePlace(page, "스크리너");
  const screener = page.locator("aside[aria-label='스크리너']");
  await expect(screener.locator("[data-result-summary]")).toHaveText("4종목");
  await expect(screener).not.toContainText("↑↓");
});

for (const width of [320, 360]) {
  test(`좁은 폭 ${width}px에서 홈과 종목 허브 머리가 가로로 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.goto("/?screen=stock");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expectNoHorizontalScroll(page);
  });
}
