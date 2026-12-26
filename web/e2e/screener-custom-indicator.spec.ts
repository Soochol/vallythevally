import type { Page } from "@playwright/test";
import type { IndicatorConfig } from "../src/chart/settings";
import { readyStatus } from "./fixtures/screener";
import { BREAKOUT, BREAKOUT_SOURCE, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { DEFAULT_LAYOUT_ID, withFirstChart } from "./harness";
import { cell, expect, type Scenario, test } from "./screener-harness";
import { editor, openScreener, panel, results, rows, savedTo } from "./screener-page";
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

test("내 지표가 없어도 조건 추가의 새로 만들기로 코드 판을 연다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario);
  screener.showStatus(readyStatus());
  await openChart(page);
  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  await editor(page, "새 조건식").getByRole("button", { name: "조건 추가", exact: true }).click();
  await page.getByRole("dialog", { name: "조건 추가", exact: true }).getByRole("button", { name: "새로 만들기" }).click();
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
  await expect(source(page).locator(".cm-line").filter({ hasText: "매수신호 = " })).toContainText("스크리너에서 사용 중");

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
