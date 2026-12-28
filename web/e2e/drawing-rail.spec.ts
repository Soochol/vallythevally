import { toasts } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, reloadChart, test } from "./harness";
import { TOOLS } from "../src/chart/drawings/tools";
import { chartPoint, drawingDock, expandDock, settledMirror, railTool } from "./drawing-probe";

test.use({ clockStart: "20261109100000" });

const DAY = 86400;
const LAST = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 50 };
const bar = (t: number, i: number): Bar => ({ t, o: 50000 + i * 20, h: 50100 + i * 20, l: 49900 + i * 20, c: 50050 + i * 20, v: 1000 + i });
const daily = Array.from({ length: 80 }, (_, i) => bar(LAST - (79 - i) * DAY, i));

function seedCharts(scenario: Scenario, first: Period = "D", second: Period = "W") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: first, chartSettings: SETTINGS },
    { id: "cell-1", link: "b", kind: "chart", symbol: "005930", venue: "combined", period: second, chartSettings: SETTINGS },
  ];
  const root = {
    kind: "split", dir: "row", ratio: 0.5,
    first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
    second: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.route("**/api/bars?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars: daily, current: null, nextBefore: null, seq: null } });
  });
});

async function ready(page: Page, scenario: Scenario) {
  seedCharts(scenario);
  await page.goto("/chart");
  for (const n of [1, 2]) {
    await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
    await expect(chartOf(cell(page, n))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  }
  await expandDock(page);
}

const rail = drawingDock;
const workspace = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const placed = async (page: Page) => { const box = (await rail(page).boundingBox())!; return `${box.x},${box.y},${box.width},${box.height}`; };

test("그리기 도구 줄은 처음부터 작업 영역 왼쪽에 보이고 숨기기·토글·손잡이가 없다", async ({ page, scenario }) => {
  await ready(page, scenario);
  await expect(page.getByRole("navigation", { name: "드로잉 도구", exact: true })).toHaveCount(1);
  await expect(rail(page)).toBeVisible();
  await expect(page.getByTestId("chart-drawing-toggle")).toHaveCount(0);
  await expect(page.locator(".draw-rail-handle")).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "즐겨찾기 빠른 도구" })).toHaveCount(0);
  await expect(rail(page).locator(".draw-toolbar-end button")).toHaveCount(1);
  await expect(rail(page).getByRole("button", { name: "단축키", exact: true })).toBeVisible();
  await expect(rail(page).getByRole("button", { name: "드로잉 도구 막대 숨기기", exact: true })).toHaveCount(0);
  for (const n of [1, 2]) await expect(page.locator("section").filter({ has: cell(page, n) }).getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
  await expect(workspace(page).getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
  await page.mouse.move(800, 5);
  await expect(railTool(page, "추세선")).toBeVisible();
  const bar = (await rail(page).boundingBox())!;
  const area = (await workspace(page).boundingBox())!;
  expect(bar.x).toBeLessThan(area.x);
  expect(bar.x + bar.width).toBeLessThanOrEqual(area.x);
});

test("초기 막대의 첫 그룹 도구는 붓이고 도형 도구 메뉴 맨 위에 붓과 형광펜이 있다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const groupButtons = rail(page).locator(".draw-rail-scroll > .draw-group > button.draw-tool");
  await expect(groupButtons.nth(0)).toHaveAttribute("aria-label", "붓");
  await expect(groupButtons.nth(0)).toBeVisible();
  await expect(groupButtons.nth(1)).toHaveAttribute("aria-label", "반직선");
  const brushBox = (await groupButtons.nth(0).boundingBox())!;
  const rayBox = (await groupButtons.nth(1).boundingBox())!;
  expect(brushBox.y).toBeLessThan(rayBox.y);
  await rail(page).getByRole("button", { name: "도형 도구 펼치기", exact: true }).click();
  const menu = page.getByRole("menu", { name: "도형 도구", exact: true });
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitem");
  await expect(items.nth(0).getByText("붓", { exact: true })).toBeVisible();
  await expect(items.nth(1).getByText("형광펜", { exact: true })).toBeVisible();
});

test("칸 2에서 막대로 고른 추세선은 칸 2에 그려지고 막대 자리는 활성 칸과 상관없다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const first = await placed(page);
  const spot = await chartPoint(page, 0.5, 0.5, 2);
  await page.mouse.click(spot.x, spot.y);
  await railTool(page, "추세선").click();
  await expect(railTool(page, "추세선")).toHaveAttribute("aria-pressed", "true");
  const a = await chartPoint(page, 0.3, 0.7, 2); const b = await chartPoint(page, 0.6, 0.4, 2);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await settledMirror(page, 2)).map((m) => m.tool)).toEqual(["trendline"]);
  expect(await placed(page)).toBe(first);
  const other = await chartPoint(page, 0.5, 0.5, 1);
  await page.mouse.click(other.x, other.y);
  await expect(cell(page, 1)).toBeVisible();
  expect(await placed(page)).toBe(first);
});

test("묶음 메뉴는 막대 오른쪽으로 열리고 고른 도구가 막대에서 눌린 상태가 된다", async ({ page, scenario }) => {
  await ready(page, scenario);
  await rail(page).getByRole("button", { name: "선 도구 펼치기", exact: true }).click();
  const menu = page.getByRole("menu", { name: "선 도구" });
  await expect(menu).toBeVisible();
  const bar = (await rail(page).boundingBox())!;
  const opened = (await menu.boundingBox())!;
  expect(opened.x).toBeGreaterThanOrEqual(bar.x + bar.width);
  await menu.getByRole("menuitem").getByText("수평선", { exact: true }).click();
  await expect(railTool(page, "수평선")).toHaveAttribute("aria-pressed", "true");
});

test("고른 도구를 한 번 더 누르면 묶음 메뉴가 열리고, 메뉴에서 고른 줄에 강조 면이 놓인다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const ray = railTool(page, "반직선");
  const menu = page.getByRole("menu", { name: "선 도구", exact: true });
  await ray.click();
  await expect(ray).toHaveAttribute("aria-pressed", "true");
  await expect(menu).toBeHidden();
  await page.mouse.move(800, 5);
  await page.waitForTimeout(600);
  await ray.click();
  await expect(menu).toBeVisible();
  await expect(menu.locator(".draw-tool-choice[data-row-on]")).toHaveText("반직선");
  await ray.click();
  await expect(menu).toBeHidden();
});

test("묶음 메뉴가 열린 채 옆 묶음을 가리키면 그 묶음의 메뉴로 바뀌고, 다른 도구를 누르면 바로 고른다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const lines = page.getByRole("menu", { name: "선 도구", exact: true });
  const fibs = page.getByRole("menu", { name: "피보나치·갠 도구", exact: true });
  await railTool(page, "피보나치 확장").hover();
  await expect(fibs).toBeHidden();
  await rail(page).getByRole("button", { name: "선 도구 펼치기", exact: true }).click();
  await expect(lines).toBeVisible();
  await railTool(page, "피보나치 확장").hover();
  await expect(fibs).toBeVisible();
  await expect(lines).toBeHidden();
  await rail(page).getByRole("button", { name: "자석", exact: true }).hover();
  await expect(page.getByRole("menu", { name: "자석 세기", exact: true })).toBeVisible();
  await expect(fibs).toBeHidden();
  await railTool(page, "피보나치 확장").hover();
  await expect(fibs).toBeVisible();
  await railTool(page, "피보나치 확장").click();
  await expect(fibs).toBeHidden();
  await expect(railTool(page, "피보나치 확장")).toHaveAttribute("aria-pressed", "true");
});

test("도구를 두 번 누르면 메뉴를 열지 않고 연속으로 그린다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const ray = railTool(page, "반직선");
  await ray.dblclick();
  await expect(ray).toHaveAttribute("data-pinned-run", "true");
  await expect(page.getByRole("menu", { name: "선 도구", exact: true })).toBeHidden();
});

test("묶음 메뉴에서 위아래 화살표는 도구를, 좌우 화살표는 도구와 별표를 오간다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const toggle = rail(page).getByRole("button", { name: "도형 도구 펼치기", exact: true });
  await toggle.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "도형 도구", exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menu.getByRole("menuitemcheckbox", { name: "형광펜 막대에 고정", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
});

test("새로고침 뒤에도 그리기 도구 막대가 보이고 숨기기·토글 버튼은 없다", async ({ page, scenario }) => {
  await ready(page, scenario);
  await reloadChart(page);
  await expect(rail(page)).toBeVisible();
  await expect(railTool(page, "추세선")).toBeVisible();
  await expect(rail(page).getByRole("button", { name: "드로잉 도구 막대 숨기기", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("chart-drawing-toggle")).toHaveCount(0);
});

test("짧은 창에서도 고정 도구는 마지막 칸에 접혀 눌러 고를 수 있다", async ({ page, scenario }) => {
  seedCharts(scenario);
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, drawing: { ...scenario.documents.uiPrefs().drawing, pinnedTools: TOOLS.slice(0, 6).map((tool) => tool.tool) }, revision: state.revision + 1 });
  await page.setViewportSize({ width: 1600, height: 400 });
  await page.goto("/chart");
  await expect(rail(page).getByRole("button", { name: "단축키", exact: true })).toBeAttached();
  const first = TOOLS[0]!;
  await rail(page).getByRole("button", { name: `${first.label} 고정 도구`, exact: true }).click();
  await expect(rail(page).getByRole("button", { name: `${first.label} 고정 도구`, exact: true })).toHaveAttribute("aria-pressed", "true");
  await rail(page).getByRole("button", { name: "고정 도구 펼치기", exact: true }).click();
  await expect(page.getByRole("menu", { name: "고정 도구", exact: true })).toBeVisible();
});

for (const legacyCase of [
  { label: "버전 없음", version: undefined },
  { label: "버전 1", version: 1 },
  { label: "버전 2", version: 2 },
] as const) {
  test(`옛 설정(${legacyCase.label})의 toolbarHidden: true여도 막대가 보이고 경고 없이 불러온다`, async ({ page, scenario }) => {
    seedCharts(scenario);
    const state = scenario.documents.uiState();
    const { version: _v, ...legacy } = scenario.documents.uiPrefs().drawing;
    const drawing = {
      ...legacy,
      ...(legacyCase.version === undefined ? {} : { version: legacyCase.version }),
      toolbarHidden: true,
      favoritesBar: true,
      dockAt: { x: 0.8, y: 0.8 },
    };
    scenario.documents.saveUiState({ ...state, drawing, revision: state.revision + 1 } as typeof state);
    await page.goto("/chart");
    await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
    await expect(rail(page)).toBeVisible();
    await expect(page.locator(".draw-rail-handle")).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "즐겨찾기 빠른 도구" })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(toasts(page)).toHaveCount(0);
  });
}

test("보이는 차트 창이 없으면 막대가 없다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const root = { kind: "group", id: "g1", tabs: ["cell-0", "watchlist"], active: "watchlist" };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  await page.goto("/chart");
  await expect(workspace(page)).toBeVisible();
  await expect(page.getByRole("tab", { name: "관심종목" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
});

test("휴대폰 폭에는 막대가 없다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chart");
  await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
});

async function expectHorizontalFit(page: Page) {
  const report = await rail(page).evaluate((nav) => {
    const navRect = nav.getBoundingClientRect();
    const overflowX = nav.scrollWidth - nav.clientWidth;
    const outliers: { tag: string; label: string; left: number; right: number }[] = [];
    for (const el of nav.querySelectorAll("*")) {
      if (el.closest("[popover]")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.left < navRect.left - 0.5 || rect.right > navRect.right + 0.5) {
        outliers.push({ tag: el.tagName, label: el.getAttribute("aria-label") ?? el.className.toString(), left: rect.left, right: rect.right });
      }
    }
    return { overflowX, navLeft: navRect.left, navRight: navRect.right, outliers };
  });
  expect(report.overflowX).toBeLessThanOrEqual(0);
  expect(report.outliers).toEqual([]);
}

test("1600×900 기본 고정 도구에서 막대 44px에 버튼·아이콘이 커지고 세로로 넘치지 않는다", async ({ page, scenario }) => {
  await ready(page, scenario);
  const bar = (await rail(page).boundingBox())!;
  expect(Math.round(bar.width)).toBe(44);
  const selectBtn = rail(page).getByRole("button", { name: "선택 도구", exact: true });
  const btnBox = (await selectBtn.boundingBox())!;
  expect(btnBox.width).toBeGreaterThanOrEqual(40);
  expect(btnBox.height).toBeGreaterThanOrEqual(32);
  const svgBox = (await selectBtn.locator("svg").boundingBox())!;
  expect(Math.round(svgBox.width)).toBe(22);
  expect(Math.round(svgBox.height)).toBe(22);
  const scroll = rail(page).locator(".draw-rail-scroll");
  await expect(scroll).toHaveAttribute("data-more", "");
  const gap = await scroll.evaluate((el) => {
    const last = el.lastElementChild?.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
      overflowY: el.scrollHeight - el.clientHeight,
      tailSpace: last ? box.bottom - last.bottom : Infinity,
    };
  });
  expect(gap.overflowY).toBeLessThanOrEqual(0);
  expect(gap.tailSpace).toBeGreaterThanOrEqual(0);
  await expectHorizontalFit(page);
});

test("1600×640에서는 스크롤 없이 모든 버튼이 보이고 좌우가 막대 안에 든다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1600, height: 640 });
  await ready(page, scenario);
  const scroll = rail(page).locator(".draw-rail-scroll");
  await expect(scroll).toHaveAttribute("data-more", "");
  const metrics = await scroll.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const clipped: string[] = [];
    for (const btn of el.querySelectorAll("button.draw-tool")) {
      const rect = btn.getBoundingClientRect();
      if (rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5) clipped.push(btn.getAttribute("aria-label") ?? "");
    }
    return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, clipped };
  });
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
  expect(metrics.clipped).toEqual([]);
  const end = rail(page).locator(".draw-toolbar-end");
  await expect(end.locator("button")).toHaveCount(1);
  await expect(end.getByRole("button", { name: "드로잉 도구 막대 숨기기", exact: true })).toHaveCount(0);
  const helpBox = (await end.getByRole("button", { name: "단축키", exact: true }).boundingBox())!;
  expect(helpBox.y).toBeGreaterThanOrEqual(0);
  expect(helpBox.y + helpBox.height).toBeLessThanOrEqual(640);
  await expectHorizontalFit(page);
});

test("1600×480에서는 도움말 버튼만 고정되고 스크롤 가장자리 표시와 드로잉 목록이 동작한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1600, height: 480 });
  await ready(page, scenario);
  const end = rail(page).locator(".draw-toolbar-end");
  await expect(end.locator("button")).toHaveCount(1);
  await expect(end.getByRole("button", { name: "드로잉 도구 막대 숨기기", exact: true })).toHaveCount(0);
  const helpBtn = end.getByRole("button", { name: "단축키", exact: true });
  await expect(helpBtn).toBeVisible();
  const helpBox = (await helpBtn.boundingBox())!;
  expect(helpBox.y).toBeGreaterThanOrEqual(0);
  expect(helpBox.y + helpBox.height).toBeLessThanOrEqual(480);
  const scroll = rail(page).locator(".draw-rail-scroll");
  await expect(scroll).toHaveAttribute("data-more", "down");
  await expectHorizontalFit(page);
  await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(scroll).toHaveAttribute("data-more", "up");
  await rail(page).getByRole("button", { name: "드로잉 목록", exact: true }).click();
  const list = page.getByRole("complementary", { name: "드로잉 목록", exact: true });
  await expect(list).toBeVisible();
  const bar = (await rail(page).boundingBox())!;
  const opened = (await list.boundingBox())!;
  expect(opened.x).toBeGreaterThanOrEqual(bar.x + bar.width);
});

test("고정 도구가 0개면 고정 영역이 숨고 1600×900에서 버튼 높이가 40px이다", async ({ page, scenario }) => {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, drawing: { ...scenario.documents.uiPrefs().drawing, pinnedTools: [] }, revision: state.revision + 1 });
  await ready(page, scenario);
  await expect(rail(page).locator(".draw-pinned")).toBeHidden();
  const btnBox = (await rail(page).getByRole("button", { name: "선택 도구", exact: true }).boundingBox())!;
  expect(Math.round(btnBox.height)).toBe(40);
});
