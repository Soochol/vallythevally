import type { Page } from "@playwright/test";
import { cell, chartOf, expect, test, type Scenario, pollSaved } from "./harness";
import { chartPoint, drawingDock as dock, expandDock } from "./drawing-probe";

test.use({ viewport: { width: 1440, height: 900 } });

const picked = (page: Page, name: string) => expect(dock(page).getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
const menu = (page: Page) => page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
const keepSaved = (scenario: Scenario) => scenario.documents.uiPrefs().drawing.keepDrawing;
const keepButton = (page: Page) => dock(page).getByRole("button", { name: "연속 그리기", exact: true });

function preset(scenario: Scenario, patch: Record<string, unknown>) {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, drawing: { ...scenario.documents.uiPrefs().drawing, ...patch }, revision: state.revision + 1 });
}

async function open(page: Page, openRail = true) {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  if (openRail) await expandDock(page);
  await page.mouse.move(5, 5);
}

async function chartRightClick(page: Page) {
  const at = await chartPoint(page, 0.5, 0.6);
  await page.mouse.click(at.x, at.y, { button: "right" });
}

test("단축키로 고른 도구가 막대에서 눌린 상태로 바뀌고 V는 선택 도구로 돌린다", async ({ page }) => {
  await open(page);
  await picked(page, "선택 도구");
  await cell(page).focus();
  await page.keyboard.press("T");
  await picked(page, "추세선");
  await expect(dock(page).getByRole("button", { name: "선택 도구", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("R");
  await picked(page, "사각형");
  await page.keyboard.press("V");
  await picked(page, "선택 도구");
});

test("연속 그리기 버튼은 누를 때마다 켜고 끄며 저장한다", async ({ page, scenario }) => {
  await open(page);
  await keepButton(page).click();
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "true");
  await pollSaved(() => keepSaved(scenario)).toBe(true);
  await keepButton(page).click();
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "false");
  await pollSaved(() => keepSaved(scenario)).toBe(false);
});

test("도구를 두 번 눌러 그 도구만 연속으로 두면 다 그린 뒤에도 도구가 남고 Esc로 풀린다", async ({ page, scenario }) => {
  await open(page);
  await dock(page).getByRole("button", { name: "추세선", exact: true }).dblclick();
  await picked(page, "추세선");
  await expect(dock(page).getByRole("button", { name: "추세선", exact: true })).toHaveAttribute("title", /연속/);
  const a = await chartPoint(page, 0.3, 0.6); const b = await chartPoint(page, 0.5, 0.4);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
  await picked(page, "추세선");
  expect(keepSaved(scenario)).toBe(false);
  await cell(page).focus();
  await page.keyboard.press("Escape");
  await picked(page, "선택 도구");
});

test("연속 그리기를 켠 채 새로고침해도 연속 그리기 설정이 남는다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "true");
  expect(keepSaved(scenario)).toBe(true);
});

test("연속 그리기가 켜진 채 차트에서 우클릭하면 연속 그리기가 꺼지고 선택 도구가 되며 차트 메뉴는 열리지 않는다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  await picked(page, "추세선");
  await chartRightClick(page);
  await picked(page, "선택 도구");
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "false");
  await pollSaved(() => keepSaved(scenario)).toBe(false);
  await expect(menu(page)).toHaveCount(0);
  await chartRightClick(page);
  await expect(menu(page)).toBeVisible();
});

test("연속 그리기가 켜진 채 그리는 도중 우클릭하면 현재 점만 취소하고 도구를 유지하며 한 번 더 우클릭하면 선택 도구로 돌아간다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  await expect(page.getByRole("status", { name: "연속 그리기 상태", exact: true })).toContainText("연속 그리기 · 추세선");
  const start = await chartPoint(page, 0.4, 0.4);
  await page.mouse.click(start.x, start.y);
  await chartRightClick(page);
  await picked(page, "추세선");
  expect(keepSaved(scenario)).toBe(true);
  await expect(menu(page)).toHaveCount(0);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);
  await chartRightClick(page);
  await picked(page, "선택 도구");
  await pollSaved(() => keepSaved(scenario)).toBe(false);
  await expect(menu(page)).toHaveCount(0);
});

test("연속 그리기가 꺼진 일반 모드에서 그리는 도중 우클릭하면 즉시 취소하고 선택 도구로 돌아간다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  await picked(page, "추세선");
  const start = await chartPoint(page, 0.35, 0.5);
  await page.mouse.click(start.x, start.y);
  await chartRightClick(page);
  await picked(page, "선택 도구");
  await expect(menu(page)).toHaveCount(0);
  const next = await chartPoint(page, 0.5, 0.4);
  await page.mouse.click(next.x, next.y);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);
});

test("연속 그리기 중 배치하면 플로팅 스타일 막대가 시야를 가리지 않고 Alt+C 단축키로 켜고 끌 수 있다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("Alt+c");
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("H");
  const hud = page.getByRole("status", { name: "연속 그리기 상태", exact: true });
  await expect(hud).toContainText("연속 그리기 · 수평선");
  await expect(hud.locator("kbd")).toHaveText("Esc");
  await expect.poll(() => hud.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(32);
  await expect.poll(() => hud.getByTestId("keep-drawing-exit").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return `${Math.round(r.width)}x${Math.round(r.height)}`;
  })).toBe("24x24");
  const p1 = await chartPoint(page, 0.35, 0.4);
  const p2 = await chartPoint(page, 0.55, 0.6);
  await page.mouse.click(p1.x, p1.y);
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
  await expect(page.getByRole("toolbar", { name: "드로잉 스타일", exact: true })).toHaveCount(0);
  await page.mouse.click(p2.x, p2.y);
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(2);
  await hud.getByRole("button", { name: "연속 그리기 종료", exact: true }).click();
  await picked(page, "선택 도구");
  await expect(keepButton(page)).toHaveAttribute("aria-pressed", "false");
});

test("연속 그리기가 켜진 채 Esc를 누르면 같은 해제가 일어나고 그리던 것은 취소된다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  const start = await chartPoint(page, 0.4, 0.4);
  await page.mouse.click(start.x, start.y);
  await page.keyboard.press("Escape");
  await picked(page, "선택 도구");
  await pollSaved(() => keepSaved(scenario)).toBe(false);
  await expect(menu(page)).toHaveCount(0);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);
});

test("연속 그리기가 꺼져 있으면 우클릭은 차트 메뉴를 열고 Esc는 도구를 푼다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  await picked(page, "추세선");
  await page.keyboard.press("Escape");
  await picked(page, "선택 도구");
  await expect(menu(page)).toHaveCount(0);
  await chartRightClick(page);
  await expect(menu(page)).toBeVisible();
  expect(keepSaved(scenario)).toBe(false);
});

test("막대 위에서의 우클릭은 연속 그리기를 풀지 않는다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await dock(page).getByRole("button", { name: "자석", exact: true }).click({ button: "right" });
  const strength = page.getByRole("menu", { name: "자석 세기", exact: true });
  await expect(strength).toBeVisible();
  const bar = (await dock(page).boundingBox())!;
  expect((await strength.boundingBox())!.x).toBeGreaterThanOrEqual(bar.x + bar.width);
  expect(keepSaved(scenario)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(strength).toBeHidden();
});

test("막대를 숨겨도 ? 단축키 도움말이 열리고 닫으면 막대와 손잡이가 없다", async ({ page, scenario }) => {
  preset(scenario, { toolbarHidden: true });
  await open(page, false);
  await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
  await expect(page.locator(".draw-rail-handle")).toHaveCount(0);
  await cell(page).focus();
  await page.keyboard.press("Shift+Slash");
  const help = page.getByRole("dialog", { name: "드로잉 단축키", exact: true });
  await expect(help).toBeVisible();
  const helpBox = (await help.boundingBox())!;
  expect(helpBox.x).toBeGreaterThan(0);
  expect(helpBox.y).toBeGreaterThan(0);
  await help.getByRole("button", { name: "도움말 닫기", exact: true }).click();
  await expect(help).toBeHidden();
  await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
});

test("그리기 단추를 키보드로 누르면 막대가 나타나고 초점이 활성 칸으로 간다", async ({ page, scenario }) => {
  preset(scenario, { toolbarHidden: true });
  await open(page, false);
  const toggle = page.getByTestId("chart-drawing-toggle").first();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(dock(page).getByRole("button", { name: "추세선", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("section")?.getAttribute("aria-label") ?? document.activeElement?.tagName)).toMatch(/^칸 1/);
});

test("연속 그리기 상태 바는 드래그 핸들로 차트 위에서 옮길 수 있고 도구를 바꿔도 위치를 유지하며 경계 안에 머문다", async ({ page, scenario }) => {
  preset(scenario, { keepDrawing: true });
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("T");
  const hud = page.getByRole("status", { name: "연속 그리기 상태", exact: true });
  await expect(hud).toBeVisible();
  await expect.poll(() => hud.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(32);

  const cellBox = (await cell(page).boundingBox())!;
  const before = (await hud.boundingBox())!;
  const grip = (await hud.getByTestId("keep-drawing-drag-handle").boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + grip.height / 2 + 90, { steps: 4 });
  await page.mouse.up();

  const moved = (await hud.boundingBox())!;
  expect(moved.x).toBeGreaterThan(before.x + 60);
  expect(moved.y).toBeGreaterThan(before.y + 50);

  await cell(page).focus();
  await page.keyboard.press("H");
  await expect(hud).toContainText("연속 그리기 · 수평선");
  const afterSwitch = (await hud.boundingBox())!;
  expect(Math.abs(afterSwitch.x - moved.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(afterSwitch.y - moved.y)).toBeLessThanOrEqual(2);

  const gripAgain = (await hud.getByTestId("keep-drawing-drag-handle").boundingBox())!;
  await page.mouse.move(gripAgain.x + gripAgain.width / 2, gripAgain.y + gripAgain.height / 2);
  await page.mouse.down();
  await page.mouse.move(cellBox.x + cellBox.width + 400, cellBox.y + cellBox.height + 400, { steps: 4 });
  await page.mouse.up();

  const clamped = (await hud.boundingBox())!;
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(cellBox.x + cellBox.width - 7);
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(cellBox.y + cellBox.height - 7);
});
