import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { type Scenario, cell, chartOf, chartPeriods, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, test } from "./harness";
import { chartHead } from "./chart-head";
import { drawingDock as dock } from "./drawing-probe";

test.use({ viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 50 };
const periodButton = (page: Page, name: string, n = 1) => chartPeriods(page, n).getByRole("button", { name, exact: true });
const pressed = (page: Page, name: string) => expect(dock(page).getByRole("button", { name: new RegExp(`^${name}( 고정 도구)?$`) })).toHaveAttribute("aria-pressed", "true");

function seed(scenario: Scenario, hotkeys: Record<string, string[]>, period: Period = "D") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period, chartSettings: SETTINGS };
  const root = { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" };
  scenario.documents.saveLayout({ ...layout, windows: [chart], placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, hotkeys, revision: state.revision + 1 } as typeof state);
}

async function open(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await page.mouse.move(5, 5);
}

test("아무것도 바꾸지 않으면 검색 칸 제목과 일 버튼 제목이 지금 단축키를 보인다", async ({ page, scenario }) => {
  seed(scenario, {});
  await open(page);
  const search = page.getByTitle(SEARCH_BUTTON_TITLE);
  await expect(search).toHaveAttribute("title", "종목 검색 (/)");
  await expect(search.locator("kbd")).toHaveText(["/"]);
  await expect(periodButton(page, "일")).toHaveAttribute("title", "일 (D)");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);
});

test("일을 Q로 바꿔 심으면 Q가 활성 칸을 일로 바꾸고 D는 아무 일도 하지 않는다", async ({ page, scenario }) => {
  seed(scenario, { "period:D": ["KeyQ"] }, "W");
  await open(page);
  await expect(periodButton(page, "일")).toHaveAttribute("title", "일 (Q)");
  await expect(periodButton(page, "주")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("D");
  await page.keyboard.press("BracketRight");
  await expect(periodButton(page, "월")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Q");
  await expect(periodButton(page, "일")).toHaveAttribute("aria-pressed", "true");
});

test("추세선을 없음으로 심으면 T가 추세선 도구를 고르지 않고 도구 막대 제목에 키 글자가 없다", async ({ page, scenario }) => {
  seed(scenario, { "tool:trendline": [] });
  await open(page);
  await expect(dock(page).getByRole("button", { name: "추세선 고정 도구", exact: true })).toHaveAttribute("title", "추세선 · 고정");
  await cell(page).focus();
  await page.keyboard.press("T");
  await pressed(page, "선택 도구");
  await expect(dock(page).getByRole("button", { name: "추세선 고정 도구", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("R");
  await pressed(page, "사각형");
});

test("피보나치 팬을 Alt+P로 심으면 Alt+P가 피보나치 팬 도구를 고른다", async ({ page, scenario }) => {
  seed(scenario, { "tool:fibfan": ["Alt+KeyP"] });
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("Alt+KeyP");
  await pressed(page, "피보나치 팬");
});

test("둘째 차트 위에 포인터를 올리면 봉 주기 단축키가 둘째 차트만 바꾸고, 벗어나면 활성 칸을 바꾼다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: SETTINGS },
  ];
  const canvas = {
    rects: {
      "cell-0": { x: 0.01, y: 0.02, w: 0.48, h: 0.88 },
      "cell-1": { x: 0.51, y: 0.02, w: 0.48, h: 0.88 },
    },
    order: ["cell-0", "cell-1"],
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });

  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(periodButton(page, "일", 1)).toHaveAttribute("aria-pressed", "true");
  await expect(periodButton(page, "주", 2)).toHaveAttribute("aria-pressed", "true");

  const secondBox = (await cell(page, 2).boundingBox())!;
  await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2);
  await page.keyboard.press("BracketRight");
  await expect(periodButton(page, "월", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 월$/);
  await expect(periodButton(page, "일", 1)).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  await page.keyboard.press("Digit3");
  await expect(periodButton(page, "분봉", 2)).toHaveText("5분");
  await expect(periodButton(page, "분봉", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
  await expect(periodButton(page, "일", 1)).toHaveAttribute("aria-pressed", "true");

  await page.mouse.move(5, 5);
  await page.keyboard.press("BracketRight");
  await expect(periodButton(page, "주", 1)).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(periodButton(page, "분봉", 2)).toHaveText("5분");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
});

test("숫자 1~9는 분봉 주기를 순서대로 바꾸고 옛 Shift+숫자와 입력 칸 초점에서는 바뀌지 않는다", async ({ page, scenario }) => {
  seed(scenario, {});
  await open(page);
  const minutes = periodButton(page, "분봉");
  const expected: readonly [string, string][] = [
    ["Digit1", "1분"],
    ["Digit2", "3분"],
    ["Digit3", "5분"],
    ["Digit4", "10분"],
    ["Digit5", "15분"],
    ["Digit6", "30분"],
    ["Digit7", "60분"],
    ["Digit8", "120분"],
    ["Digit9", "240분"],
  ];
  for (const [code, label] of expected) {
    await page.keyboard.press(code);
    await expect(minutes).toHaveText(label);
    await expect(minutes).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  }

  await page.keyboard.press("KeyD");
  await expect(periodButton(page, "일")).toHaveAttribute("aria-pressed", "true");
  for (const code of ["Shift+Digit1", "Shift+Digit3", "Shift+Digit6", "Shift+Digit8", "Shift+Digit9"]) {
    await page.keyboard.press(code);
  }
  await expect(periodButton(page, "일")).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);

  await chartHead(page).locator("[data-inline-symbol-trigger]").click();
  const input = page.getByTestId("inline-symbol-input");
  await expect(input).toBeFocused();
  for (const code of ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"]) {
    await page.keyboard.press(code);
  }
  await expect(input).toHaveValue("123456789");
  await expect(periodButton(page, "일")).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
});

test("Alt+숫자로 페이지를 옮기고 다른 페이지의 ?도 단축키 판을 연다", async ({ page, scenario }) => {
  seed(scenario, {});
  await open(page);
  await page.keyboard.press("Alt+Digit3");
  await expect.poll(() => new URL(page.url()).pathname).toBe("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await page.keyboard.press("Shift+Slash");
  await expect(page.getByRole("dialog", { name: /단축키/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+Digit2");
  await expect.poll(() => new URL(page.url()).pathname).toBe("/chart");
});

test("E는 지우개, A는 빠른 측정을 켜고 Ctrl+\\는 지표 코드 판을 여닫는다", async ({ page, scenario }) => {
  seed(scenario, {});
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("E");
  await expect(dock(page).getByRole("button", { name: /^지우개/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("A");
  await expect(dock(page).getByRole("button", { name: /^빠른 측정/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator(".code-split")).toBeVisible();
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator(".code-split")).toHaveCount(0);
});
