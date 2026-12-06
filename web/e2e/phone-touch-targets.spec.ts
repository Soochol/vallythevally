import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { readyStatus, screenerScenario } from "./fixtures/screener";
import { cell, chartOf, expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem, openPhoneSearch, PHONE } from "./phone";

const ALL_SCREENS = [
  "stock",
  "home",
  "explore",
  "alerts",
  "me",
  "indicator-add",
  "watchlist",
  "watchlist-edit",
  "screener",
  "search",
  "system-settings",
] as const;

type ScreenId = (typeof ALL_SCREENS)[number];

const SLICE_SIZE = 4;

const SLICES: readonly { readonly name: string; readonly screens: readonly ScreenId[] }[] = [
  { name: "종목·홈·탐색·알림", screens: ["stock", "home", "explore", "alerts"] },
  { name: "내것·지표·관심종목·관심편집", screens: ["me", "indicator-add", "watchlist", "watchlist-edit"] },
  { name: "스크리너·검색·설정", screens: ["screener", "search", "system-settings"] },
];

const SCREEN_ALLOW: Partial<Record<ScreenId, readonly string[]>> = {};

async function seedWatchlist(scenario: Scenario) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "035420"] } : list)),
  });
}

async function openScreen(page: Page, screen: ScreenId) {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  switch (screen) {
    case "stock":
      return;
    case "home":
      await tabs.locator("[data-phone-tab='home']").click();
      await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
      return;
    case "explore":
      await tabs.locator("[data-phone-tab='explore']").click();
      await expect(page.locator("[data-phone-pane='explore']")).toBeVisible();
      return;
    case "alerts":
      await tabs.locator("[data-phone-tab='alerts']").click();
      await expect(page.locator("[data-phone-pane='alerts']")).toBeVisible();
      return;
    case "me":
      await tabs.locator("[data-phone-tab='me']").click();
      await expect(page.locator("[data-phone-pane='me']")).toBeVisible();
      return;
    case "indicator-add":
      await page.getByRole("button", { name: "지표", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "지표 더하기" })).toBeVisible();
      return;
    case "watchlist":
      await tabs.locator("[data-phone-tab='watch']").click();
      await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
      return;
    case "watchlist-edit":
      await tabs.locator("[data-phone-tab='watch']").click();
      await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
      await page.locator("section[aria-label='관심종목']").getByRole("button", { name: "편집" }).click();
      await expect(page.getByRole("button", { name: "삼성전자 순서 끌기" })).toBeVisible();
      return;
    case "screener":
      await openPhoneMoreItem(page, "스크리너");
      await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
      return;
    case "search":
      await openPhoneSearch(page);
      await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
      return;
    case "system-settings":
      await openPhoneMoreItem(page, "증권사 · 계좌");
      await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
      return;
  }
}

test.use(PHONE);

test("터치 대상 그룹 목록이 11개 화면을 빠짐없이 담고 그룹 크기가 4 이하다", () => {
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
    for (const screen of slice.screens) {
      await openScreen(page, screen);
      await expectTouchTargets(page, { allow: SCREEN_ALLOW[screen] });
      await expectNoHorizontalScroll(page);
    }
  });
}

test("페이지 머리 아래 빈 띠가 사라지고 연동 색 단추가 44px 이상이다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  for (const [label, path] of [["시장 종합", "/market"], ["히트맵", "/heatmap"]] as const) {
    await page.goto(path);
    await expect(page.getByRole("main", { name: label, exact: true })).toBeVisible();
    const freshnessHeight = await page.locator(".page-frame-freshness").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(freshnessHeight).toBeLessThanOrEqual(32);
    const linkBtn = await page.locator(".page-link-button").boundingBox();
    expect(linkBtn!.width).toBeGreaterThanOrEqual(44);
    expect(linkBtn!.height).toBeGreaterThanOrEqual(44);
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

test("스크리너 빈 상태가 휴대폰 문구를 보인다", async ({ page, scenario }) => {
  screenerScenario(scenario, { status: readyStatus() });
  const existing = scenario.documents.screens();
  scenario.documents.saveScreens({
    revision: existing.revision + 1,
    screens: [
      {
        id: "scr-empty-test",
        name: "기본 식",
        markets: ["kospi", "kosdaq"],
        exclude: [],
        conditions: [],
      },
    ],
  });
  await page.goto("/");
  await openPhoneMoreItem(page, "스크리너");
  const screener = page.locator("aside[aria-label='스크리너']");
  await expect(screener).toContainText("행을 누르면 차트에서 엽니다");
  await expect(screener).not.toContainText("↑↓");
});

for (const width of [320, 360]) {
  test(`좁은 폭 ${width}px에서 작업 영역 머리가 가로로 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expectNoHorizontalScroll(page);
  });
}
