import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerHistoryResult } from "../src/api/generated/ScreenerHistoryResult";
import { defaultHistoryResult, readyStatus } from "./fixtures/screener";
import { type Scenario, cell, chartOf, expect, pollSaved, test } from "./screener-harness";
import { editButton, openScreener, panel, resultSummary, savedTo, screenChooser } from "./screener-page";
import { closeEditorWindow, editorWindow } from "./sentence-editor";

const DAILY_SCREEN: Screen = {
  id: "daily-pivot",
  name: "일봉 돌파",
  markets: [],
  exclude: ["etf"],
  conditions: [{ kind: "volume_pivot_breakout", period: "D", recentBars: 3, n: 4 }],
};

const WEEKLY_MONTHLY_SCREEN: Screen = {
  id: "weekly-monthly-high",
  name: "주봉·월봉 신고가",
  markets: [],
  exclude: ["etf"],
  conditions: [
    { kind: "new_high", period: "W", recentBars: 1, field: "high", n: 52 },
    { kind: "new_high", period: "M", recentBars: 1, field: "high", n: 12 },
  ],
};

const BLOCKED_SCREEN: Screen = {
  id: "past-blocked",
  name: "과거 차단 조건",
  markets: [],
  exclude: ["managed"],
  conditions: [
    { kind: "rank", by: "traded_value", within: 50 },
    { kind: "market_cap", min: 300_000_000_000, max: null },
  ],
};

const NOV_HISTORY: ScreenerHistoryResult = defaultHistoryResult(
  [
    { symbol: "110010", name: "가상전자", day: "2026-11-18", close: 71_000, changeRate: 3.5, tradedMillionWon: 85_000 },
    { symbol: "110030", name: "가상분할", day: "2026-11-18", close: 205_000, changeRate: 5.2, tradedMillionWon: 120_000 },
    { symbol: "110040", name: "가상정지", day: "2026-11-18", close: 192_000, changeRate: -1.1, tradedMillionWon: 32_000 },
    { symbol: "110050", name: "가상관리", day: "2025-12-22", close: 45_000, changeRate: 0.5, tradedMillionWon: 21_000 },
    { symbol: "110010", name: "가상전자", day: "2026-10-14", close: 64_000, changeRate: 4.1, tradedMillionWon: 74_000 },
  ],
  { from: "2025-11-19", to: "2026-11-18", total: 7485, symbols: 2358 },
);

const CHART_HISTORY: ScreenerHistoryResult = defaultHistoryResult(
  [
    { symbol: "110010", name: "가상전자", day: "2026-10-14", close: 64_000, changeRate: 4.1, tradedMillionWon: 74_000 },
    { symbol: "110030", name: "가상분할", day: "2026-10-08", close: 198_000, changeRate: 2.8, tradedMillionWon: 95_000 },
  ],
  { from: "2025-11-07", to: "2026-11-06", total: 2, symbols: 2 },
);

function dockPlacement(chartRatio: number) {
  return {
    v: 1,
    dock: {
      root: {
        kind: "split",
        dir: "row",
        ratio: chartRatio,
        first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
        second: { kind: "group", id: "g2", tabs: ["screener", "watchlist"], active: "screener" },
      },
      floats: [],
    },
    canvas: null,
  };
}

function seedLayout(scenario: Scenario, chartRatio: number) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
    placement: dockPlacement(chartRatio),
  });
}

async function maybeShot(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await panel(page).screenshot({ path: join(dir, name) });
}

test("보통 폭(약 520px) 과거 탭: 라벨 정리·직접 고르기·매칭일 열·숨긴 열 머리·행별 선택을 확인한다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.62);
  scenario.documents.saveScreens({ screens: [DAILY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });
  screener.showHistory(NOV_HISTORY);

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("일봉 돌파");

  await screenChooser(page).click();
  const todayMenu = page.getByRole("menu", { name: "조건식 고르기", exact: true });
  await expect(todayMenu.getByRole("menuitem", { name: "기간 직접 고르기…", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const modeGroup = page.getByRole("radiogroup", { name: "조건검색 기준" });
  await expect(modeGroup.getByRole("radio", { name: "오늘" })).toHaveAttribute("aria-checked", "true");
  await expect(panel(page).locator('[data-slot="period"]')).toHaveCount(0);

  await modeGroup.getByRole("radio", { name: "과거" }).click();
  const periodBar = panel(page).locator('[data-slot="period"]');
  await expect(periodBar).toBeVisible();
  const barWidth = await periodBar.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  expect(barWidth).toBeGreaterThanOrEqual(480);
  expect(barWidth).toBeLessThanOrEqual(560);

  const presets = periodBar.getByRole("radiogroup", { name: "기간 빠르게 고르기" });
  await expect(presets.getByRole("radio", { name: "6개월" })).toHaveAttribute("aria-checked", "false");
  await expect(presets.getByRole("radio", { name: "1년" })).toHaveAttribute("aria-checked", "true");
  await expect(presets.getByRole("radio", { name: "2년" })).toHaveAttribute("aria-checked", "false");
  await expect(periodBar.getByRole("button", { name: "검색", exact: true })).toBeVisible();
  await expect(periodBar).not.toContainText("기간");
  await expect(periodBar).not.toContainText("~");
  await expect(periodBar).not.toContainText("2025-11-19");
  await expect(periodBar).not.toContainText("2026-11-18");
  await expect(periodBar).not.toContainText("같은 종목은 처음 든 날만");

  await screenChooser(page).click();
  const pastMenu = page.getByRole("menu", { name: "조건식 고르기", exact: true });
  await pastMenu.getByRole("menuitem", { name: "기간 직접 고르기…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "기간", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText("같은 종목은 처음 든 날만 나옵니다.");
  await dialog.getByLabel("끝일", { exact: true }).fill("2026-06-18");
  await dialog.getByLabel("시작일", { exact: true }).fill("2025-06-19");
  await dialog.getByRole("button", { name: "적용", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(presets.getByRole("radio", { name: "6개월" })).toHaveAttribute("aria-checked", "false");
  await expect(presets.getByRole("radio", { name: "1년" })).toHaveAttribute("aria-checked", "false");
  await expect(presets.getByRole("radio", { name: "2년" })).toHaveAttribute("aria-checked", "false");
  expect(screener.historyRequests()).toHaveLength(0);

  await periodBar.getByRole("button", { name: "검색", exact: true }).click();
  await pollSaved(() => screener.historyRequests().length).toBe(1);
  expect(screener.historyRequests()[0]).toMatchObject({
    from: "2025-06-19",
    to: "2026-06-18",
    sort: "day_desc",
  });

  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  const novSame = pastResults.locator('tr[data-row-key="110010@2026-11-18"]');
  const octSame = pastResults.locator('tr[data-row-key="110010@2026-10-14"]');
  const otherYear = pastResults.locator('tr[data-row-key="110050@2025-12-22"]');
  await expect(novSame).toBeVisible();
  await expect(otherYear).toBeVisible();

  const headerSection = panel(page).locator('section[aria-label="조건식 편집"]');
  await expect(headerSection).not.toContainText("기간");
  await expect(headerSection).not.toContainText("~");
  await expect(headerSection).not.toContainText("2025-11-19");
  await expect(headerSection).not.toContainText("2026-11-18");
  await expect(headerSection).not.toContainText("같은 종목은 처음 든 날만");
  await expect(headerSection).not.toContainText("7,485건");
  await expect(headerSection).not.toContainText("2,358종목");
  await expect(resultSummary(page)).toHaveCount(0);
  await expect(pastResults.locator("tr.scr-day")).toHaveCount(0);
  await expect(pastResults.locator("[data-past-truncated]")).toHaveCount(0);

  await expect(novSame.locator('[data-cell="day"]')).toHaveText("11-18");
  await expect(otherYear.locator('[data-cell="day"]')).toHaveText("2025-12-22");
  const dayBox = await novSame.locator('[data-cell="day"]').boundingBox();
  const priceBox = await novSame.locator('[data-cell="close"]').boundingBox();
  expect(dayBox && priceBox && dayBox.x + dayBox.width <= priceBox.x).toBe(true);
  const headRow = pastResults.locator("thead tr");
  await expect(headRow).toHaveClass(/\bsr-only\b/);
  await expect(headRow.locator('th[scope="col"]')).toHaveText(["종목", "매칭일", "종가"]);
  await expect(panel(page).getByRole("button", { name: "정렬: 매칭일 내림차순" })).toBeVisible();

  await octSame.click();
  await expect(octSame).toHaveAttribute("aria-selected", "true");
  await expect(octSame).toHaveAttribute("data-selected", "true");
  await expect(novSame).toHaveAttribute("aria-selected", "false");
  await expect(novSame).not.toHaveAttribute("data-selected", "true");

  await maybeShot(page, "past-520.png");

  await panel(page).getByRole("button", { name: "정렬: 매칭일 내림차순" }).click();
  await page.getByRole("menu", { name: "과거 결과 정렬", exact: true }).getByRole("menuitemradio", { name: "등락률" }).click();
  await expect(headRow).toHaveClass(/\bsr-only\b/);
  await expect(pastResults.locator('tr[data-row-key="110030@2026-11-18"] [data-cell="day"]')).toHaveText("11-18");

  await presets.getByRole("radio", { name: "6개월" }).click();
  await expect(presets.getByRole("radio", { name: "6개월" })).toHaveAttribute("aria-checked", "true");
  expect(screener.historyRequests()).toHaveLength(1);

  await page.keyboard.press("Control+Enter");
  await pollSaved(() => screener.historyRequests().length).toBe(2);
  expect(screener.historyRequests()[1]).toMatchObject({
    from: "2026-05-19",
    to: "2026-11-18",
    sort: "change_rate_desc",
  });
});

test("좁은 조건검색 창(약 360px)에서도 6개월·1년·2년과 검색이 바로 보이고 최근 관측일 기준으로 고른다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.74);
  scenario.documents.saveScreens({ screens: [DAILY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });
  screener.showHistory(NOV_HISTORY);

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("일봉 돌파");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  const periodBar = panel(page).locator('[data-slot="period"]');
  await expect(periodBar).toBeVisible();
  const width = await periodBar.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  expect(width).toBeGreaterThanOrEqual(330);
  expect(width).toBeLessThanOrEqual(390);

  const presets = periodBar.getByRole("radiogroup", { name: "기간 빠르게 고르기" });
  await expect(presets.getByRole("radio", { name: "6개월" })).toBeVisible();
  await expect(presets.getByRole("radio", { name: "1년" })).toHaveAttribute("aria-checked", "true");
  await expect(presets.getByRole("radio", { name: "2년" })).toBeVisible();
  await expect(periodBar.getByRole("button", { name: "검색", exact: true })).toBeVisible();
  await expect(periodBar).not.toContainText("기간");
  await expect(periodBar).not.toContainText("~");
  await expect(periodBar).not.toContainText("같은 종목은 처음 든 날만");

  await screenChooser(page).click();
  await page.getByRole("menu", { name: "조건식 고르기", exact: true }).getByRole("menuitem", { name: "기간 직접 고르기…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "기간", exact: true });
  await dialog.getByLabel("끝일", { exact: true }).fill("2025-06-30");
  await dialog.getByLabel("시작일", { exact: true }).fill("2025-01-01");
  await dialog.getByRole("button", { name: "적용", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(presets.getByRole("radio", { name: "6개월" })).toHaveAttribute("aria-checked", "false");
  await expect(presets.getByRole("radio", { name: "1년" })).toHaveAttribute("aria-checked", "false");
  await expect(presets.getByRole("radio", { name: "2년" })).toHaveAttribute("aria-checked", "false");

  await presets.getByRole("radio", { name: "2년" }).click();
  await expect(presets.getByRole("radio", { name: "2년" })).toHaveAttribute("aria-checked", "true");
  expect(screener.historyRequests()).toHaveLength(0);

  await periodBar.getByRole("button", { name: "검색", exact: true }).click();
  await pollSaved(() => screener.historyRequests().length).toBe(1);
  expect(screener.historyRequests()[0]).toMatchObject({
    from: "2024-11-19",
    to: "2026-11-18",
  });

  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  await expect(pastResults.locator('tr[data-row-key="110010@2026-11-18"]')).toBeVisible();
  const headerSection = panel(page).locator('section[aria-label="조건식 편집"]');
  await expect(headerSection).not.toContainText("기간");
  await expect(headerSection).not.toContainText("~");
  await expect(headerSection).not.toContainText("같은 종목은 처음 든 날만");
  await expect(headerSection).not.toContainText("7,485건");
  await expect(headerSection).not.toContainText("2,358종목");

  await maybeShot(page, "past-360.png");
});

test("잘린 결과는 목록 맨 끝에 건수 안내를 보이고 잘리지 않으면 보이지 않는다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.62);
  scenario.documents.saveScreens({ screens: [DAILY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });
  screener.showHistory({ ...NOV_HISTORY, truncated: true });

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("일봉 돌파");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  const searchBtn = panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true });
  await searchBtn.click();
  await pollSaved(() => screener.historyRequests().length).toBe(1);

  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  await expect(pastResults).not.toContainText("전체 7,485건 가운데 5건을 보입니다.");
  const truncatedFooter = pastResults.locator("[data-past-truncated]");
  await expect(truncatedFooter).toHaveText("7,485건 가운데 5건까지 표시");
  const isAfterTable = await pastResults.evaluate((section) => {
    const table = section.querySelector("table");
    const footer = section.querySelector("[data-past-truncated]");
    return Boolean(table && footer && (table.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  });
  expect(isAfterTable).toBe(true);

  screener.showHistory({ ...NOV_HISTORY, truncated: false });
  await searchBtn.click();
  await pollSaved(() => screener.historyRequests().length).toBe(2);
  await expect(pastResults.locator("[data-past-truncated]")).toHaveCount(0);
});

test("과거 결과 행 클릭 시 일봉 차트는 실시간을 유지하며 매칭일 칩을 띄우고, 이동 끄기 때는 종목만 보낸다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.56);
  scenario.documents.saveScreens({ screens: [DAILY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-06", needDay: "2026-11-06" });
  screener.showHistory(CHART_HISTORY);

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("일봉 돌파");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true }).click();
  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  const firstRow = pastResults.locator('tr[data-row-key="110010@2026-10-14"]');
  const secondRow = pastResults.locator('tr[data-row-key="110030@2026-10-08"]');
  await expect(firstRow).toBeVisible();

  const label = await cell(page).getAttribute("aria-label");
  await secondRow.click({ button: "right" });
  const rowMenu = page.getByRole("menu", { name: "가상분할 행 동작" });
  await expect(rowMenu.locator(".pop-frame-title")).toContainText("가상분할");
  await expect(rowMenu.getByRole("menuitem")).toHaveText([/^관심종목에 넣기/, /^코드 복사/]);
  await page.keyboard.press("Escape");
  await expect(rowMenu).toHaveCount(0);
  expect(await cell(page).getAttribute("aria-label")).toBe(label);

  await firstRow.click();
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 가상전자 통합 일");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).not.toHaveAttribute("data-bar-count", "0");

  const matchedChip = page.locator('[data-matched-day="2026-10-14"]');
  await expect(matchedChip).toBeVisible();
  await expect(matchedChip).toContainText("매칭일 2026-10-14 수");
  await expect(page.locator("[data-jump-chip]")).toHaveCount(0);

  await maybeShot(page, "past-chart-matched-day.png");

  await matchedChip.getByRole("button", { name: "매칭일 표시 닫기", exact: true }).click();
  await expect(page.locator("[data-matched-day]")).toHaveCount(0);

  await screenChooser(page).click();
  const chooserMenu = page.getByRole("menu", { name: "조건식 고르기", exact: true });
  const followToggle = chooserMenu.getByRole("menuitemcheckbox", { name: "누르면 매칭일로 이동", exact: true });
  await expect(followToggle).toHaveAttribute("aria-checked", "true");
  await followToggle.click();
  await page.keyboard.press("Escape");

  await secondRow.click();
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 가상분할 통합 일");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-matched-day]")).toHaveCount(0);
  await expect(page.locator("[data-jump-chip]")).toHaveCount(0);
});

test("과거 불가 조건·시가총액 근사 안내와 거래량 기준봉 고가 돌파 옵션 켜기·빼기를 확인한다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.52);
  scenario.documents.saveScreens({ screens: [BLOCKED_SCREEN, DAILY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("과거 차단 조건");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  const alertBand = panel(page).getByRole("alert", { name: "과거 실행 불가" });
  await expect(alertBand).toBeVisible();
  await expect(alertBand).not.toContainText("오늘 지정 상태라");
  await expect(alertBand).toContainText("순위 조건은 지난 날짜에는 실행할 수 없습니다");
  await expect(panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true })).toBeDisabled();

  await alertBand.getByRole("button", { name: "조건 고치기", exact: true }).click();
  const dialog = editorWindow(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("과거 실행 불가", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("과거 실행 불가 1건")).toBeVisible();
  await expect(dialog.getByText("오늘 지정 상태라 지난 날짜에는 적용하지 않습니다")).toBeVisible();
  await expect(dialog.getByText("그날 종가 × 지금 상장주식수 근사")).toBeVisible();
  await closeEditorWindow(page);

  await screenChooser(page).click();
  await page.getByRole("menu", { name: "조건식 고르기", exact: true }).getByRole("menuitemradio", { name: "일봉 돌파" }).click();
  await expect(screenChooser(page)).toContainText("일봉 돌파");

  await editButton(page).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "연속 돌파 빼기", exact: true })).toHaveCount(0);

  await dialog.getByRole("button", { name: "조건 1 메뉴", exact: true }).click();
  const condMenu = page.getByRole("menu", { name: "조건 1 메뉴", exact: true });
  await condMenu.getByRole("menuitemcheckbox", { name: "연속 돌파", exact: true }).click();
  await condMenu.getByRole("menuitemcheckbox", { name: "첫 돌파 거리", exact: true }).click();
  await condMenu.getByRole("menuitemcheckbox", { name: "종가 위치", exact: true }).click();
  await page.keyboard.press("Escape");

  await expect(dialog.getByRole("button", { name: "연속 돌파 빼기", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "첫 돌파 거리 빼기", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "종가 위치 빼기", exact: true })).toBeVisible();

  const firstSave = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await firstSave;
  await pollSaved(() => scenario.documents.screens().screens.find((s) => s.id === DAILY_SCREEN.id)?.conditions[0]).toEqual({
    kind: "volume_pivot_breakout",
    period: "D",
    recentBars: 3,
    n: 4,
    streak: 2,
    within: 5,
    closeVsPivotMinPct: 0,
    closeVsPivotMaxPct: 8,
  });

  await dialog.getByRole("button", { name: "첫 돌파 거리 빼기", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "첫 돌파 거리 빼기", exact: true })).toHaveCount(0);
  const secondSave = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await secondSave;
  await pollSaved(() => scenario.documents.screens().screens.find((s) => s.id === DAILY_SCREEN.id)?.conditions[0]).toEqual({
    kind: "volume_pivot_breakout",
    period: "D",
    recentBars: 3,
    n: 4,
    streak: 2,
    closeVsPivotMinPct: 0,
    closeVsPivotMaxPct: 8,
  });
});

test("상태 제외가 있는 일봉 조건식은 과거 실행이 열려 있고 결과 위에 한 줄 미적용 안내를 보인다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.52);
  const statusExcludeScreen: Screen = {
    ...DAILY_SCREEN,
    id: "daily-status-excludes",
    name: "상태 제외 일봉",
    exclude: ["etf", "managed", "trading_halted"],
  };
  scenario.documents.saveScreens({ screens: [statusExcludeScreen], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });
  screener.showHistory({ ...NOV_HISTORY, skippedExcludes: ["managed", "trading_halted"] });

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("상태 제외 일봉");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await expect(panel(page).getByRole("alert", { name: "과거 실행 불가" })).toHaveCount(0);

  const searchBtn = panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true });
  await expect(searchBtn).toBeEnabled();
  await searchBtn.click();
  await pollSaved(() => screener.historyRequests().length).toBe(1);

  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  const skippedNote = pastResults.locator("[data-past-skipped-note]");
  await expect(skippedNote).toBeVisible();
  await expect(skippedNote).toContainText("관리종목·거래정지");
  await expect(skippedNote).toContainText("오늘 지정 상태라 지난 날짜에는 적용하지 않습니다");
});

test("과거 모드에서 주봉·월봉 조건식은 편집기 불가 배지 없이 검색되고 과거 결과를 받는다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedLayout(scenario, 0.52);
  scenario.documents.saveScreens({ screens: [WEEKLY_MONTHLY_SCREEN], revision: 1 });
  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-18", needDay: "2026-11-18" });
  screener.showHistory(NOV_HISTORY);

  await page.goto("/chart");
  await openScreener(page);
  await expect(screenChooser(page)).toContainText("주봉·월봉 신고가");

  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await expect(panel(page).getByRole("alert", { name: "과거 실행 불가" })).toHaveCount(0);

  await editButton(page).click();
  const dialog = editorWindow(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".sentence-lines > li")).toHaveCount(2);
  await expect(dialog.locator("[data-past-block]")).toHaveCount(0);
  await expect(dialog.getByText("과거 실행 불가")).toHaveCount(0);
  await closeEditorWindow(page);

  const searchButton = panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true });
  await expect(searchButton).toBeEnabled();
  await searchButton.click();

  await pollSaved(() => screener.historyRequests().length).toBe(1);
  expect(screener.historyRequests()[0]?.screen.conditions).toEqual(WEEKLY_MONTHLY_SCREEN.conditions);

  const pastResults = panel(page).getByRole("region", { name: "과거 결과" });
  await expect(pastResults.locator('tr[data-row-key="110010@2026-11-18"] [data-cell="day"]')).toHaveText("11-18");
});
