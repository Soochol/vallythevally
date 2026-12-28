import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import type { IndicatorConfig } from "../src/chart/settings";
import { readyStatus } from "./fixtures/screener";
import { BREAKOUT, BREAKOUT_SOURCE, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { DEFAULT_LAYOUT_ID, withFirstChart } from "./harness";
import { expect, type Scenario, test } from "./screener-harness";
import { editor, openScreener, panel, rows, savedTo } from "./screener-page";
import { editorWindow, expandEditor } from "./sentence-editor";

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

async function openWithBreakoutScreen(scenario: Scenario, screener: { showStatus(status: ReturnType<typeof readyStatus>): void; showResult(result: ReturnType<typeof signalledResult>): void }, page: Page) {
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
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

  await source(page).fill("폭 = high - low");
  await expect(code(page).getByText("맞다·아니다 변수가 있어야 조건이 됩니다. 예: 신호 = close > open")).toBeVisible();
  await expect(pendingLine(page)).toHaveCount(1);
  expect(seen.searches).toEqual([]);

  await source(page).fill(SIGNALS);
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
  await source(page).fill(SIGNALS);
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
  expect(screener.historyRequests()).toEqual([]);
  await source(page).fill(SIGNALS);
  await expect.poll(() => screener.historyRequests().length).toBe(1);
  expect(screener.historyRequests()[0]!.screen.conditions).toHaveLength(2);
});

test("쓰다 만 코드가 있는 채로 닫으면 줄은 사라지고 이어 쓰기로 그 코드를 다시 열어 조건을 만든다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await createFromCode(page);
  await source(page).fill("돌파 = close >");
  await closeCode(page);

  await expect(page.locator("[data-code-pending]")).toHaveCount(0);
  await expect(page.getByText("쓰던 코드를 내 지표에 남겼습니다")).toBeVisible();
  await page.getByRole("button", { name: "이어 쓰기" }).click();
  await expect(source(page)).toHaveText("돌파 = close >");
  await expect(pendingLine(page)).toHaveCount(1);
  await expect(page.getByText("쓰던 코드를 내 지표에 남겼습니다")).toHaveCount(0);

  await source(page).fill("돌파 = close > open");
  await expect(conditionLines(page)).toHaveCount(2);
  await expect(conditionEditor(page).getByRole("combobox", { name: "조건 2 값" })).toHaveAttribute("data-value", "variable:돌파");
});

test("조건이 된 코드를 틀리게 고치면 고치기 전 코드로 찾는다고 알린다", async ({ scenario, screener, page }) => {
  const held = indicatorLibrary(scenario, BREAKOUT);
  await openWithBreakoutScreen(scenario, screener, page);
  await page.getByRole("button", { name: "조건 1 지표 코드 보기" }).click();
  await expect(code(page).getByText("고치기 전 코드로 찾는 중입니다")).toHaveCount(0);
  await source(page).fill(`${BREAKOUT_SOURCE}\n덜 = close >`);
  await expect(code(page).getByText("고치기 전 코드로 찾는 중입니다")).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  expect(held.get(BREAKOUT.id)!.source).toBe(BREAKOUT_SOURCE);
  await source(page).fill(BREAKOUT_SOURCE);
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
