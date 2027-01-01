import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import type { IndicatorConfig } from "../src/chart/settings";
import { readyStatus } from "./fixtures/screener";
import { BREAKOUT, BREAKOUT_SOURCE, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { DEFAULT_LAYOUT_ID, fixedWait, pickChartPeriod, withFirstChart } from "./harness";
import { expect, type Scenario, test } from "./screener-harness";
import { editor, openScreener, panel, rows, savedTo } from "./screener-page";
import { editorWindow, expandEditor } from "./sentence-editor";
import { fillCode } from "./code-editor";

const code = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const source = (page: Page) => code(page).getByRole("textbox", { name: "지표 코드" });
const stage = (page: Page) => page.locator("[data-code-stage]");
const conditionEditor = (page: Page) => stage(page).getByRole("region", { name: "조건 편집 창" });
const conditionLines = (page: Page) => conditionEditor(page).getByRole("list", { name: "조건", exact: true }).getByRole("listitem");
const pendingLine = (page: Page) => conditionEditor(page).locator("[data-code-pending]");
const opened = (page: Page) => conditionEditor(page).locator('.sentence-line[aria-current="true"]');
const closeCode = (page: Page) => code(page).getByRole("button", { name: "닫기", exact: true }).click();
const shared = (page: Page) => code(page).getByText(/함께 씁니다/);

const SIGNALS = "상승 = close > open\n돌파 = close > sma(close, 5)\n폭 = high - low";

function drawBreakoutOnChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const line: IndicatorConfig = { id: "breakout-line", spec: { kind: "custom", indicatorId: BREAKOUT.id, params: {}, definition: null }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { chartSettings: { v: 2, style: "candle", scale: "normal", indicators: [line], compare: [], panels: [], visibleBars: 50 } }) });
}

interface Seen {
  readonly searches: string[];
  readonly layoutSaves: string[];
  readonly screenSaves: string[];
}

function watch(page: Page): Seen {
  const seen: Seen = { searches: [], layoutSaves: [], screenSaves: [] };
  page.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/screener/live") seen.searches.push(request.postData() ?? "");
    if (request.method() !== "PUT") return;
    if (path.startsWith("/api/layouts/")) seen.layoutSaves.push(path);
    if (path === "/api/screens") seen.screenSaves.push(request.postData() ?? "");
  });
  return seen;
}

async function shot(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: join(dir, `${name}.png`) });
  await page.setViewportSize(size);
}

async function openWorkspaceScreener(page: Page) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await openScreener(page);
}

async function createFromCode(page: Page) {
  await conditionEditorOrPopup(page).getByRole("button", { name: "조건 추가", exact: true }).click();
  await page.getByRole("dialog", { name: "조건 추가", exact: true }).getByRole("button", { name: "코드로 새로 만들기" }).click();
  await expect(source(page)).toBeVisible();
}

const conditionEditorOrPopup = (page: Page) => editor(page, "내 지표 검색").or(conditionEditor(page)).last();

const breakoutLine = breakoutScreen().conditions[0]!;

async function openWithBreakoutScreen(scenario: Scenario, screener: { showStatus(status: ReturnType<typeof readyStatus>): void; showResult(result: ReturnType<typeof signalledResult>): void }, page: Page, screens = [breakoutScreen()]) {
  scenario.documents.saveScreens({ screens, revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await openWorkspaceScreener(page);
  await expect(rows(page)).toHaveCount(1);
  await expandEditor(page);
}

test("조건의 코드 보기는 조건검색 창을 왼쪽에 세우고 연 줄을 강조하며, 닫으면 배치가 그대로다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  const before = structuredClone(scenario.documents.layout());
  const seen = watch(page);

  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  await expect(source(page)).toContainText("매수신호 = close > 평균");
  await expect(stage(page).getByRole("complementary", { name: "조건검색" })).toBeVisible();
  await expect(conditionLines(page)).toHaveCount(1);
  await expect(opened(page)).toHaveCount(1);
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("separator", { name: "조건검색과 코드 경계" })).toBeVisible();
  const [left, right] = [await stage(page).boundingBox(), await code(page).boundingBox()];
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
  await shot(page, "existing-condition");

  await closeCode(page);
  await expect(code(page)).toHaveCount(0);
  await expect(stage(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(editorWindow(page)).toBeVisible();
  expect(seen.layoutSaves).toEqual([]);
  expect(scenario.documents.layout()).toEqual(before);
});

test("코드에서 보기도 조건검색 창 곁에 코드를 연다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, { ...BREAKOUT, source: "매수신호 = close > sma(close, 5000)" });
  const screen = breakoutScreen();
  scenario.documents.saveScreens({ screens: [{ ...screen, conditions: screen.conditions.map((condition) => ({ ...condition, period: "1m" })) }], revision: 1 });
  screener.showStatus(readyStatus());
  await openWorkspaceScreener(page);
  await expandEditor(page);
  await page.getByRole("button", { name: "코드에서 보기" }).click();
  await expect(source(page)).toContainText("sma(close, 5000)");
  await expect(opened(page)).toHaveCount(1);
});

test("코드로 새로 만들기는 새 조건 줄과 빈 코드 판을 열고, 그 줄은 찾기와 저장에 들어가지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  const seen = watch(page);

  await createFromCode(page);
  await expect(pendingLine(page)).toContainText("새 조건");
  await expect(opened(page)).toContainText("새 조건");
  await expect(conditionLines(page)).toHaveCount(2);
  await expect(code(page).getByRole("textbox", { name: "지표 이름" })).toHaveValue("새 지표");
  await expect(source(page).locator(".cm-placeholder")).toBeVisible();
  await shot(page, "new-condition-blank");
  await expect(conditionEditor(page).getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  expect(seen.searches).toEqual([]);
  expect(seen.screenSaves).toEqual([]);

  await closeCode(page);
  await expect(code(page)).toHaveCount(0);
  await expect(page.locator("[data-code-pending]")).toHaveCount(0);
  await expect(editor(page, "내 지표 검색").getByRole("list", { name: "조건", exact: true }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("쓰던 코드를 내 지표에 남겼습니다")).toHaveCount(0);
});

test("맞다·아니다 변수가 있는 코드가 되면 내 지표로 저장해 그 줄을 조건으로 바꾸고 다시 찾으며, 조건식은 저장을 눌러야 저장한다", async ({ scenario, screener, page }) => {
  const held = indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  const before = structuredClone(scenario.documents.layout());
  const seen = watch(page);
  await createFromCode(page);

  await fillCode(source(page), "폭 = high - low");
  await expect(code(page).getByText("맞다·아니다 변수가 있어야 조건이 됩니다. 예: 신호 = close > open")).toBeVisible();
  await expect(pendingLine(page)).toHaveCount(1);
  expect(seen.searches).toEqual([]);

  await fillCode(source(page), SIGNALS);
  await expect(pendingLine(page)).toHaveCount(0);
  const value = conditionEditor(page).getByRole("combobox", { name: "조건 2 값" });
  await expect(value).toHaveAttribute("data-value", "variable:돌파");
  await expect(opened(page).getByRole("combobox", { name: "조건 2 값" })).toBeVisible();
  const made = [...held.values()].find((document) => document.id !== BREAKOUT.id)!;
  expect(made.source).toBe(SIGNALS);
  await expect.poll(() => seen.searches.length).toBe(1);
  expect(seen.searches[0]).toContain(made.id);
  await expect(rows(page)).toHaveCount(1);
  await shot(page, "new-condition-joined");

  await value.click();
  await page.getByRole("menuitemradio", { name: "상승" }).click();
  await expect(value).toHaveAttribute("data-value", "variable:상승");
  await expect.poll(() => seen.searches.at(-1)).toContain("상승");

  expect(seen.screenSaves).toEqual([]);
  const saved = savedTo(page, "/api/screens");
  await conditionEditor(page).getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  expect(scenario.documents.screens().screens[0]!.conditions).toMatchObject([
    { indicatorId: BREAKOUT.id },
    { kind: "custom_indicator", indicatorId: made.id, output: { from: "variable", name: "상승" } },
  ]);

  await closeCode(page);
  await expect(stage(page)).toHaveCount(0);
  expect(seen.layoutSaves).toEqual([]);
  expect(scenario.documents.layout()).toEqual(before);
});

test("저장을 기다리는 사이에 코드 판을 닫아도 조건이 되고 다시 찾는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  const seen = watch(page);
  await createFromCode(page);
  await fillCode(source(page), SIGNALS);
  await closeCode(page);

  await expect(editor(page, "내 지표 검색").getByRole("combobox", { name: "조건 2 값" })).toHaveAttribute("data-value", "variable:돌파");
  await expect.poll(() => seen.searches.length).toBeGreaterThan(0);
  expect(seen.screenSaves).toEqual([]);
});

test("과거 탭에서 코드로 만든 조건도 바로 찾는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await page.keyboard.press("Escape");
  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await expandEditor(page);
  await createFromCode(page);
  expect(screener.historyRequests().map((request) => request.screen.conditions.length)).toEqual([1]);
  await fillCode(source(page), SIGNALS);
  await expect.poll(() => screener.historyRequests().at(-1)?.screen.conditions.length).toBe(2);
});

test("쓰다 만 코드가 있는 채로 닫으면 줄은 사라지고 이어 쓰기로 그 코드를 다시 열어 조건을 만든다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await createFromCode(page);
  await fillCode(source(page), "돌파 = close >");
  await closeCode(page);

  await expect(page.locator("[data-code-pending]")).toHaveCount(0);
  await expect(page.getByText("쓰던 코드를 내 지표에 남겼습니다")).toBeVisible();
  await page.getByRole("button", { name: "이어 쓰기" }).click();
  await expect(source(page)).toHaveText("돌파 = close >");
  await expect(pendingLine(page)).toHaveCount(1);
  await expect(page.getByText("쓰던 코드를 내 지표에 남겼습니다")).toHaveCount(0);

  await fillCode(source(page), "돌파 = close > open");
  await expect(conditionLines(page)).toHaveCount(2);
  await expect(conditionEditor(page).getByRole("combobox", { name: "조건 2 값" })).toHaveAttribute("data-value", "variable:돌파");
});

test("조건이 된 코드를 틀리게 고치면 고치기 전 코드로 찾는다고 알린다", async ({ scenario, screener, page }) => {
  const held = indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  await expect(code(page).getByText("고치기 전 코드로 찾는 중입니다")).toHaveCount(0);
  await fillCode(source(page), `${BREAKOUT_SOURCE}\n덜 = close >`);
  await expect(code(page).getByText("고치기 전 코드로 찾는 중입니다")).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  expect(held.get(BREAKOUT.id)!.source).toBe(BREAKOUT_SOURCE);
  await fillCode(source(page), BREAKOUT_SOURCE);
  await expect(code(page).getByText("고치기 전 코드로 찾는 중입니다")).toHaveCount(0);
});

test("다른 차트와 조건도 쓰는 지표는 코드 판이 실제 수로 알린다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  drawBreakoutOnChart(scenario);
  await openWithBreakoutScreen(scenario, screener, page);
  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  await expect(shared(page)).toHaveText("차트 1곳과 조건검색 조건 1개에서 함께 씁니다. 고치면 모두 바뀝니다");

  await conditionEditor(page).getByRole("button", { name: "조건 추가", exact: true }).click();
  await page.getByRole("dialog", { name: "조건 추가", exact: true }).getByRole("button", { name: BREAKOUT.name }).click();
  await expect(shared(page)).toHaveText("차트 1곳과 조건검색 조건 2개에서 함께 씁니다. 고치면 모두 바뀝니다");
});

const withOtherScreen = () => [breakoutScreen(), { ...breakoutScreen(), id: "other", name: "다른 조건식" }];
const viewCode = async (page: Page, line: number) => {
  await page.getByRole("button", { name: `조건 ${line} 지표 코드 보기` }).click();
  await expect(conditionEditor(page)).toBeVisible();
  await expect(source(page)).toBeVisible();
};

test("조건이 많아도 새 조건 줄과 코드를 연 줄이 보이게 스크롤한다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page, [{ ...breakoutScreen(), conditions: Array.from({ length: 5 }, () => breakoutLine) }]);
  await createFromCode(page);
  await expect(pendingLine(page)).toBeInViewport();
  await closeCode(page);
  await expect(code(page)).toHaveCount(0);

  await viewCode(page, 5);
  await expect(opened(page)).toBeInViewport();
});

test("이어 쓰기를 둔 조건 편집은 그 순간에만 열리고, 탭을 오가도 저절로 열리지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  const layout = scenario.documents.layout();
  const group = (id: string, tabs: string[]) => ({ kind: "group", id, tabs, active: tabs[0]! });
  const root = { kind: "split", dir: "row", ratio: 0.5, first: group("g1", ["cell-0"]), second: group("g2", ["screener", "watchlist"]) };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [layout.windows.find((held) => held.kind === "chart")!, { id: "screener", link: null, kind: "screener" }, { id: "watchlist", link: null, kind: "watchlist" }], placement: { v: 1, dock: { root, floats: [] }, canvas: null } as never });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  scenario.documents.saveScreens({ screens: withOtherScreen(), revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await expect(rows(page)).toHaveCount(1);
  await expandEditor(page);
  await createFromCode(page);
  await fillCode(source(page), "돌파 = close >");
  await conditionEditor(page).getByRole("button", { name: "닫기", exact: true }).click();
  await expect(conditionEditor(page)).toHaveCount(0);
  await closeCode(page);
  await expect(editorWindow(page).getByRole("button", { name: "이어 쓰기" })).toBeVisible();

  await page.getByRole("button", { name: "조건식 고르기" }).last().click();
  await page.getByRole("menuitemradio", { name: "다른 조건식" }).click();
  if (await editorWindow(page).count()) await editorWindow(page).getByRole("button", { name: "닫기", exact: true }).click();
  await expect(editorWindow(page)).toHaveCount(0);
  await page.locator("#window-tab-watchlist").click();
  await expect(panel(page)).toHaveCount(0);
  await page.locator("#window-tab-screener").click();
  await expect(rows(page)).toHaveCount(1);
  await expect(editorWindow(page)).toHaveCount(0);
});

test("왼쪽에 붙은 조건 편집에서 Tab으로 다음 칸에 가고 Esc로 코드 판을 닫는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await viewCode(page, 1);
  const name = conditionEditor(page).getByRole("textbox", { name: "조건식 이름" });
  await name.focus();
  await page.keyboard.press("Tab");
  await expect(name).not.toBeFocused();
  await conditionEditor(page).getByRole("button", { name: "코스피" }).press("Escape");
  await expect(code(page)).toHaveCount(0);
});

test("왼쪽에 붙은 조건 편집의 화살표 키는 결과 종목을 고르지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await viewCode(page, 1);
  await conditionEditor(page).getByRole("button", { name: "코스피" }).press("ArrowDown");
  await fixedWait(page, 500, "결과 종목이 골라지지 않는지 본다");
  await expect(panel(page).locator('tr button[aria-current="true"]')).toHaveCount(0);
});

test("코드를 고쳐 조건 값이 틀려져도 초점은 코드에 남는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page, [{ ...breakoutScreen(), conditions: [{ ...breakoutLine, params: { n: 10 } } as typeof breakoutLine] }]);
  await viewCode(page, 1);
  const name = conditionEditor(page).getByRole("textbox", { name: "조건식 이름" });
  await name.fill("");
  await name.press("Control+s");
  await name.fill("고친 이름");
  await source(page).click();
  await page.keyboard.press("Control+Home");
  for (const _ of "n = param(20, 2") await page.keyboard.press("ArrowRight");
  await page.keyboard.type("0");
  await expect(source(page)).toContainText("param(20, 20, 200");
  await expect(conditionEditor(page).locator('[aria-invalid="true"]')).toBeVisible();
  await expect(source(page)).toBeFocused();
});

test("조건식 이름만 고치면 다시 찾지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await viewCode(page, 1);
  const seen = watch(page);
  await conditionEditor(page).getByRole("textbox", { name: "조건식 이름" }).pressSequentially("가나다");
  await conditionEditor(page).getByRole("button", { name: "코스닥" }).click();
  await expect.poll(() => seen.searches.at(-1)).toContain("kosdaq");
  expect(seen.searches).toHaveLength(1);
});

test("차트가 다른 주기를 보여도 그 지표를 그린 차트로 센다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  drawBreakoutOnChart(scenario);
  await openWithBreakoutScreen(scenario, screener, page);
  await page.keyboard.press("Escape");
  await pickChartPeriod(page, "5분");
  await expandEditor(page);
  await viewCode(page, 1);
  await expect(shared(page)).toHaveText("차트 1곳과 조건검색 조건 1개에서 함께 씁니다. 고치면 모두 바뀝니다");
});
