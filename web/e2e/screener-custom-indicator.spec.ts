import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { ScreenerHistoryResult } from "../src/api/generated/ScreenerHistoryResult";
import type { IndicatorConfig } from "../src/chart/settings";
import { defaultHistoryResult, readyStatus } from "./fixtures/screener";
import { BREAKOUT, BREAKOUT_SOURCE, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { DEFAULT_LAYOUT_ID, withFirstChart } from "./harness";
import { cell, expect, type Scenario, test } from "./screener-harness";
import { editor, openScreener, panel, results, rows, savedTo } from "./screener-page";
import { openSystemSettings } from "./system-menu";
import { addCondition, expandEditor, fillNumber, numberToken, renameScreen, savedEditor } from "./sentence-editor";

const code = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const source = (page: Page) => code(page).getByRole("textbox", { name: "지표 코드" });
const MINUTE_AT_0950 = Date.parse("2026-11-09T09:50:00+09:00") / 1000;

function linkChartAndScreener(scenario: Scenario) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
}

async function openChart(page: Page) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await openScreener(page);
}

test("조건 추가에서 내 지표의 변수를 골라 다른 조건과 함께 저장하고 다시 열어도 남는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  screener.showStatus(readyStatus());
  await openChart(page);
  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "내 지표 섞기");
  await addCondition(dialog);
  await dialog.getByRole("button", { name: "조건 추가", exact: true }).click();
  const groups = page.getByRole("dialog", { name: "조건 추가", exact: true }).getByRole("group");
  await expect(groups.nth(0)).toHaveAccessibleName("순위");
  await expect(groups.nth(1)).toHaveAccessibleName("내 지표");
  await expect(groups.nth(2)).toHaveAccessibleName("가격");
  await page.keyboard.press("Escape");
  await addCondition(dialog, BREAKOUT.name);

  await expect(dialog.getByRole("combobox", { name: "조건 2 값" })).toHaveAttribute("data-value", "variable:매수신호");
  await fillNumber(numberToken(dialog, "조건 2 기간"), "10");
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await savedEditor(dialog);
  expect(scenario.documents.screens().screens[0]!.conditions).toMatchObject([
    { kind: "new_high" },
    { kind: "custom_indicator", indicatorId: BREAKOUT.id, output: { from: "variable", name: "매수신호" }, test: { kind: "holds" }, params: { n: 10 } },
  ]);

  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  const again = editor(page, "내 지표 섞기");
  await expect(again.getByRole("button", { name: "조건 2 종류" })).toContainText(BREAKOUT.name);
  await expect(again.getByRole("combobox", { name: "조건 2 값" })).toHaveAttribute("data-value", "variable:매수신호");
  await expect(numberToken(again, "조건 2 기간")).toContainText("10");
});

function drawBreakoutOnChart(scenario: Scenario, n: number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const line: IndicatorConfig = { id: "breakout-line", spec: { kind: "custom", indicatorId: BREAKOUT.id, params: { n }, definition: null }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { chartSettings: { v: 2, style: "candle", scale: "normal", indicators: [line], compare: [], panels: [], visibleBars: 50 } }) });
}

test("조건의 숫자 설정을 바꿔도 저장한 지표 코드와 차트의 지표 숫자는 그대로다", async ({ scenario, screener, page }) => {
  const held = indicatorLibrary(scenario, BREAKOUT);
  drawBreakoutOnChart(scenario, 30);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await openChart(page);
  const legend = page.locator("[data-indicator-row]").filter({ hasText: BREAKOUT.name });
  await expect(legend).toContainText(/30.*[\d,]{3,}/);
  const drawn = await legend.innerText();

  await expandEditor(page);
  const dialog = editor(page, "내 지표 검색");
  await fillNumber(numberToken(dialog, "조건 1 기간"), "10");
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;

  expect(scenario.documents.screens().screens[0]!.conditions[0]).toMatchObject({ params: { n: 10 } });
  expect(held.get(BREAKOUT.id)).toBe(BREAKOUT);
  await expect(legend).toHaveText(drawn, { useInnerText: true });
});

test("내 지표가 없어도 조건 추가의 코드로 새로 만들기로 코드 판을 연다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario);
  screener.showStatus(readyStatus());
  await openChart(page);
  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  await editor(page, "새 조건식").getByRole("button", { name: "조건 추가", exact: true }).click();
  await page.getByRole("dialog", { name: "조건 추가", exact: true }).getByRole("button", { name: "코드로 새로 만들기", exact: true }).click();
  await expect(code(page).getByRole("textbox", { name: "지표 이름" })).toHaveValue("새 지표");
});

test("결과를 열면 지표를 차트에 넣지 않고 맞은 봉에 이름을 보인다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  linkChartAndScreener(scenario);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await openChart(page);
  await rows(page).first().getByRole("button").click();

  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할/);
  await expect(cell(page).locator("[data-screener-signals]")).toHaveAttribute("data-screener-signals", "매수신호@2026-11-06");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: BREAKOUT.name })).toHaveCount(0);
});

test("코드 판은 쓰는 줄을 알리고 이름을 바꾸면 조건식이 따라가며 값이 없어지면 찾지 않는다", async ({ scenario, screener, page }) => {
  const held = indicatorLibrary(scenario, BREAKOUT);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await openChart(page);
  await expect(rows(page)).toHaveCount(1);
  await expandEditor(page);
  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  await expect(source(page).locator(".cm-line").filter({ hasText: "매수신호 = " })).toContainText("조건검색에서 사용 중");

  await source(page).fill(BREAKOUT_SOURCE.replace("매수신호", "진입"));
  await expect.poll(() => scenario.documents.screens().screens[0]!.conditions[0]).toMatchObject({ output: { name: "진입" } });
  await expect(code(page).getByText("이름을 따라 조건식을 바꿨습니다: ‘매수신호’를 ‘진입’으로")).toBeVisible();

  await source(page).fill(BREAKOUT_SOURCE.replace("매수신호 = close > 평균", "하락 = close < 평균"));
  await expect.poll(() => held.get(BREAKOUT.id)?.source).toContain("하락");
  await expect(code(page).getByRole("alert")).toContainText("‘내 지표 검색’ 조건 1: 지표 코드에 ‘진입’ 변수가 없습니다.");
  await expect(results(page).or(panel(page)).getByText("찾지 않았습니다")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);

  await code(page).getByRole("combobox", { name: "‘내 지표 검색’ 조건 1 바꿀 것" }).click();
  await page.getByRole("menuitemradio", { name: "하락" }).click();
  await expect.poll(() => scenario.documents.screens().screens[0]!.conditions[0]).toMatchObject({ output: { name: "하락" } });
  await expect(rows(page)).toHaveCount(1);
});

test("시장이 닫혀 있어도 지표 코드를 고치면 코드를 저장한 뒤에 다시 찾는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/screener/live") sent.push("search");
    if (path === `/api/setup/custom-indicators/${BREAKOUT.id}` && request.method() === "PUT") sent.push("save");
  });
  await openChart(page);
  await expect(rows(page)).toHaveCount(1);
  await expandEditor(page);
  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  expect(sent).toEqual(["search"]);

  await source(page).fill(BREAKOUT_SOURCE.replace("close > 평균", "close < 평균"));
  await expect.poll(() => sent).toEqual(["search", "save", "search"]);
  expect(scenario.documents.screens().screens[0]).toEqual(breakoutScreen());
});

test("분봉 내 지표 조건은 현재 봉 포함으로 저장하고 분봉 없는 종목 수와 맞은 봉을 보인다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  linkChartAndScreener(scenario);
  scenario.documents.saveScreens({ screens: [breakoutScreen("5m")], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult(MINUTE_AT_0950));
  await openChart(page);
  await expect(results(page).locator("[data-minute-basis]")).toContainText("분봉 없음 1,360종목");

  await expandEditor(page);
  const dialog = editor(page, "내 지표 검색");
  await expect(dialog.getByText("분봉은 차트와 신호가 조금 다를 수 있습니다")).toBeVisible();
  await dialog.getByRole("group", { name: "분봉 기준" }).getByRole("button", { name: "현재 봉 포함", exact: true }).click();
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  expect(scenario.documents.screens().screens[0]!.minuteBars).toBe("current");

  await rows(page).first().getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 통합 5분/);
  await expect(cell(page).locator("[data-screener-signals]")).toHaveAttribute("data-screener-signals", /매수신호@2026-11-09/);
});

const PAST_SIGNALS: ScreenerHistoryResult = defaultHistoryResult(
  [
    { symbol: "110010", name: "가상전자", day: "2026-10-14", close: 64_000, changeRate: 4.1, tradedMillionWon: 74_000, signals: [{ name: "매수신호", period: "D", date: "2026-10-14" }] },
    { symbol: "110030", name: "가상분할", day: "2026-10-08", close: 198_000, changeRate: 2.8, tradedMillionWon: 95_000, signals: [{ name: "매수신호", period: "D", date: "2026-10-07" }] },
  ],
  { from: "2025-11-07", to: "2026-11-06", total: 2, symbols: 2 },
);

const pastTab = (page: Page) => page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" });
const pastResults = (page: Page) => panel(page).getByRole("region", { name: "과거 결과" });
const pastSearch = (page: Page) => panel(page).locator('[data-slot="period"]').getByRole("button", { name: "검색", exact: true });

async function switchTheme(page: Page, theme: "dark" | "light") {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("tab", { name: /^화면/ }).click();
  await dialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: theme === "light" ? "화이트" : "다크", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

async function maybeThemeShots(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await switchTheme(page, theme);
    await page.screenshot({ path: join(dir, `${name}-${theme}.png`) });
  }
}

test("과거 탭에서 내 지표 조건으로 찾고, 고른 행의 종목과 날로 차트를 옮겨 지표를 넣지 않고 맞은 봉에 이름을 보인다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  linkChartAndScreener(scenario);
  const mixed = breakoutScreen();
  scenario.documents.saveScreens({ screens: [{ ...mixed, conditions: [...mixed.conditions, { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 20 }] }], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  screener.showHistory(PAST_SIGNALS);
  await openChart(page);
  await pastTab(page).click();
  await pastSearch(page).click();

  const first = pastResults(page).locator('tr[data-row-key="110010@2026-10-14"]');
  await expect(first).toContainText("가상전자");
  await expect(first.locator('[data-cell="tradedMillionWon"]')).toContainText("억");
  await expect(first.locator('[data-cell="day"]')).toHaveText("10-14");
  await expect(first.locator('[data-cell="close"]')).toContainText("64,000");
  await expect(first.locator('[data-cell="changeRate"]')).toContainText("4.1");
  expect(screener.historyRequests()[0]!.screen.conditions).toMatchObject([
    { kind: "custom_indicator", indicatorId: BREAKOUT.id, output: { from: "variable", name: "매수신호" } },
    { kind: "new_high" },
  ]);

  await first.click();
  const marks = cell(page).locator("[data-screener-signals]");
  const legend = cell(page).locator("[data-indicator-row]").filter({ hasText: BREAKOUT.name });
  await expect(cell(page)).toHaveAttribute("aria-label", /가상전자/);
  await expect(page.locator('[data-matched-day="2026-10-14"]')).toBeVisible();
  await expect(marks).toHaveAttribute("data-screener-signals", "매수신호@2026-10-14");
  await expect(legend).toHaveCount(0);
  await maybeThemeShots(page, "past-custom-indicator");

  await first.getByRole("button").focus();
  await page.keyboard.press("ArrowDown");
  await expect(pastResults(page).locator('tr[data-row-key="110030@2026-10-08"]')).toHaveAttribute("aria-selected", "true");
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할/);
  await expect(page.locator('[data-matched-day="2026-10-08"]')).toBeVisible();
  await expect(marks).toHaveAttribute("data-screener-signals", "매수신호@2026-10-07");
  await expect(legend).toHaveCount(0);
});

test("분봉 내 지표 조건은 과거 탭에서 이유를 보이고 검색하지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  scenario.documents.saveScreens({ screens: [breakoutScreen("5m")], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult(MINUTE_AT_0950));
  await openChart(page);
  await pastTab(page).click();

  await expect(panel(page).getByRole("alert", { name: "과거 실행 불가" })).toContainText("분봉 조건은 지난 날짜에는 실행할 수 없습니다");
  await expect(pastSearch(page)).toBeDisabled();
  await page.keyboard.press("Control+Enter");
  expect(screener.historyRequests()).toEqual([]);
});

const HELD_PAST = [
  { title: "지운 내 지표", held: [], message: "조건 1: 지운 내 지표라 찾지 않습니다. 지표를 되살리거나 다른 지표를 고르세요." },
  { title: "값이 없어진 내 지표", held: [{ ...BREAKOUT, source: BREAKOUT_SOURCE.replace("매수신호", "진입") }], message: "조건 1: 지표 코드에 ‘매수신호’ 변수가 없습니다." },
];

for (const { title, held, message } of HELD_PAST) {
  test(`${title}를 쓰는 조건식은 과거 탭에서도 오늘 탭과 같은 이유를 보이고 검색하지 않는다`, async ({ scenario, screener, page }) => {
    indicatorLibrary(scenario, ...held);
    scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
    screener.showStatus(readyStatus());
    await openChart(page);
    await expect(results(page).or(panel(page)).getByText(message)).toBeVisible();
    await pastTab(page).click();

    await expect(pastResults(page).getByText("찾지 않았습니다")).toBeVisible();
    await expect(pastResults(page).getByText(message)).toBeVisible();
    await expect(pastSearch(page)).toBeDisabled();
    await page.keyboard.press("Control+Enter");
    expect(screener.historyRequests()).toEqual([]);
  });
}

test("내 지표 과거 검색이 시간 한도를 넘으면 서버의 이유를 보이고 다음 검색은 된다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  const message = "과거 실행 시간 한도 5초를 넘어 실행을 멈췄습니다. 기간이나 종목 범위를 줄이세요";
  screener.failHistory({ error: { code: "bad_request", message, reason: null, retryAt: null, manualActionRequired: false } }, 400);
  await openChart(page);
  await pastTab(page).click();
  await pastSearch(page).click();
  await expect(pastResults(page)).toContainText(message);

  screener.showHistory(PAST_SIGNALS);
  await pastSearch(page).click();
  await expect(pastResults(page).locator("tr[data-row-key]")).toHaveCount(2);
  await expect(pastResults(page)).not.toContainText(message);
});
