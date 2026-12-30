import { undoLatestToast } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { windowId } from "../src/layout/kinds";
import { parsePlacement } from "../src/layout/placement";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, pickChartPeriod, pollSaved, reloadChart, type Scenario, test } from "./harness";
import { clickHead, doubleClickHead, pressPoint, clickWindowAction, maximizeWindow } from "./window-grab";
import { expectNothingToUndo, overlapCount, runCommand } from "./fixtures/layout-commands";
import { overview, openOverview, workspaceSettled, addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109100000" });
const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const stage = (page: Page) => page.locator("[data-canvas-stage]");
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const header = (page: Page, id: string) => page.locator(`[data-window-header="${id}"]`);
const saved = (scenario: Scenario) => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement);

async function addFromTopbar(page: Page, name: string) {
  await addWindow(page, new RegExp(`^${name}`));
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 창의 자리를 찾았습니다");
  return box;
}

async function restingBoxOf(locator: Locator) {
  await locator.evaluate((element) => Promise.allSettled(element.getAnimations().map(({ finished }) => finished)));
  return boxOf(locator);
}

async function screenshot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, `win-canvas-${name}.png`) });
}

async function drag(page: Page, target: Locator, dx: number, dy: number, drop = true) {
  const { x, y } = await pressPoint(target);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  if (drop) await page.mouse.up();
}

function seedCanvas(scenario: Scenario, coverRect = { x: .22, y: .18, w: .45, h: .54 }) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const canvas = { rects: { "cell-0": { x: .04, y: .04, w: .45, h: .54 }, "cell-1": coverRect, watchlist: { x: .72, y: .02, w: .25, h: .5 } }, order: ["cell-0", "watchlist", "cell-1"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  const ui = { ...scenario.documents.uiState(), placementMode: "canvas" };
  scenario.documents.saveUiState(ui);
}

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }); });

test("겹친 창을 고르면 외곽선 없이 그림자만 생긴다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await openChart(page);
  const front = frame(page, "cell-1");
  await expect(front).toHaveAttribute("data-front", "");
  await expect(front).toHaveAttribute("data-edged", "");
  await expect(front).not.toHaveCSS("box-shadow", "none");
  await expect(front).toHaveCSS("outline-style", "none");
  await expect(frame(page, "cell-0")).toHaveCSS("box-shadow", "none");
  await expect(frame(page, "watchlist")).toHaveCSS("box-shadow", "none");
});

test("기존 도킹 레이아웃과 옛 layoutMode 도킹 설정을 열면 캔버스로 변환하고 도킹 배치를 보존하며 메뉴는 캔버스를 고른 채 보인다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const dock = {
    root: {
      kind: "split" as const,
      dir: "row" as const,
      ratio: 0.65,
      first: { kind: "group" as const, id: "g1", tabs: ["cell-0"], active: "cell-0" },
      second: { kind: "group" as const, id: "g2", tabs: ["watchlist", "screener"], active: "watchlist" },
    },
    floats: [],
  };
  scenario.documents.saveLayout({ ...layout, placement: { v: 1, dock, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), layoutMode: "dock" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(frame(page, "cell-0")).toBeVisible();
  await expect(header(page, "cell-0")).toHaveAccessibleName("차트 창 머리");
  await expect(frame(page, "watchlist")).toBeVisible();
  await expect(page.locator("[data-dock-group]")).toHaveCount(0);
  await screenshot(page, "initial");

  const workspace = await boxOf(page.getByRole("main", { name: "작업 영역" }));
  const area = await boxOf(stage(page));
  expect(Math.abs(area.y - workspace.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(area.y + area.height - (workspace.y + workspace.height))).toBeLessThanOrEqual(1);
  const chartBox = await boxOf(frame(page, "cell-0"));
  const watchBox = await boxOf(frame(page, "watchlist"));
  expect(Math.abs(chartBox.width / area.width - 0.65)).toBeLessThan(0.03);
  expect(watchBox.x).toBeGreaterThan(chartBox.x + chartBox.width);

  expect(saved(scenario).canvas).toBeNull();
  expect(saved(scenario).dock).toEqual(dock);

  await openOverview(page);
  await expect(page.getByRole("menuitem", { name: /^가지런히/ })).toHaveCount(0);
  await expect(overview(page).getByRole("group", { name: "창 배치 방식" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "크기 모두 고르게" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await workspaceSettled(page);

  await drag(page, header(page, "cell-0"), 100, 50);
  await drag(page, frame(page, "cell-0").locator('[data-resize-handle="ne"]'), -80, 40);
  const moved = await restingBoxOf(frame(page, "cell-0"));
  await page.keyboard.press("Control+s");
  const rectOf = () => saved(scenario).canvas?.rects[windowId("cell-0")];
  await pollSaved(() => { const rect = rectOf(); return rect ? Math.max(Math.abs(rect.w - moved.width / area.width), Math.abs(rect.h - moved.height / area.height)) : Infinity; }).toBeLessThan(.01);
  expect(saved(scenario).dock).toEqual(dock);
  await page.reload();
  await expect(frame(page, "cell-0")).toBeVisible();
  expect(await boxOf(frame(page, "cell-0"))).toEqual(moved);
});

const PLACED = ["cell-0", "cell-1", "watchlist"];

async function choosePlacementMode(page: Page, name: "도킹" | "캔버스") {
  await page.keyboard.press("Alt+Comma");
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: /^화면/ }).click();
  const group = settings.getByRole("radiogroup", { name: "창 배치 방식" });
  await group.getByRole("radio", { name }).click();
  await expect(group.getByRole("radio", { name })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

test("시스템 설정 화면에서 도킹과 캔버스를 오가면 방식마다 마지막 배치로 돌아가고 고른 방식은 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  const canvasBefore = saved(scenario).canvas;
  await openChart(page);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const boxesBefore = await Promise.all(PLACED.map((id) => boxOf(frame(page, id))));

  await choosePlacementMode(page, "도킹");
  await expect(page.locator("[data-dock-group]").first()).toBeVisible();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(0);
  await pollSaved(() => scenario.documents.uiPrefs().placementMode).toBe("dock");
  expect(saved(scenario).canvas).toEqual(canvasBefore);
  await screenshot(page, "mode-dock");

  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-dock-group]").first()).toBeVisible();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(0);

  await choosePlacementMode(page, "캔버스");
  await expect(frame(page, "cell-1")).toBeVisible();
  await expect(page.locator("[data-dock-group]")).toHaveCount(0);
  await pollSaved(() => scenario.documents.uiPrefs().placementMode).toBe("canvas");
  expect(await Promise.all(PLACED.map((id) => boxOf(frame(page, id))))).toEqual(boxesBefore);
  expect(saved(scenario).canvas).toEqual(canvasBefore);
});

test("명령 찾기의 배치 방식 명령으로 도킹과 캔버스를 오간다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await openChart(page);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await runCommand(page, "도킹 배치로 바꾸기");
  await expect(page.locator("[data-dock-group]").first()).toBeVisible();
  await pollSaved(() => scenario.documents.uiPrefs().placementMode).toBe("dock");
  await runCommand(page, "캔버스 배치로 바꾸기");
  await expect(frame(page, "cell-0")).toBeVisible();
  await expect(page.locator("[data-dock-group]")).toHaveCount(0);
  await pollSaved(() => scenario.documents.uiPrefs().placementMode).toBe("canvas");
});

test("두 차트의 저장되지 않은 기본 배치는 캔버스로 열려 세로 순서와 자리를 새로고침 뒤에도 유지한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const first = layout.windows.find((window) => window.kind === "chart")!;
  scenario.documents.saveLayout({ ...layout, windows: [first, { ...first, id: "cell-1" }, ...layout.windows.filter((window) => window.kind !== "chart")], placement: { v: 1, dock: null, canvas: null }, revision: layout.revision + 1 });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(frame(page, "cell-1")).toBeVisible();
  await expect(header(page, "cell-0")).toHaveAccessibleName("차트 1 창 머리");
  await expect(header(page, "cell-1")).toHaveAccessibleName("차트 2 창 머리");
  const before = await Promise.all([boxOf(frame(page, "cell-0")), boxOf(frame(page, "cell-1"))]);
  expect(before[0]!.y).toBeLessThan(before[1]!.y);
  expect(saved(scenario)).toEqual({ v: 1, dock: null, canvas: null });
  await page.reload();
  await expect(frame(page, "cell-1")).toBeVisible();
  await expect(header(page, "cell-0")).toHaveAccessibleName("차트 1 창 머리");
  await expect(header(page, "cell-1")).toHaveAccessibleName("차트 2 창 머리");
  expect(await Promise.all([boxOf(frame(page, "cell-0")), boxOf(frame(page, "cell-1"))])).toEqual(before);
});

test("포털 안의 차트와 관심종목 내용을 실제로 누르면 그 창이 앞으로 온다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const chart = chartOf(cell(page));
  await chart.evaluate((element) => element.setAttribute("data-retained-probe", "body-activation"));
  const body = await boxOf(chart);
  await page.mouse.click(body.x + 35, body.y + 140);
  await expect(frame(page, "cell-0")).toHaveCSS("z-index", "3");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  await expect(chart).toHaveAttribute("data-retained-probe", "body-activation");
  await frame(page, "watchlist").locator(".dock-window-host").click({ position: { x: 30, y: 80 } });
  await expect(frame(page, "watchlist")).toHaveCSS("z-index", "3");
  await expect(frame(page, "cell-0")).toHaveCSS("z-index", "2");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-active-cell", "");
});

test("활성 차트를 닫은 알림의 되돌리기 한 번은 남은 차트가 다른 창 뒤에 있어도 원래 창과 자리를 돌린다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await clickHead(page, header(page, "cell-1"));
  await expect(frame(page, "cell-1")).toHaveAttribute("data-active-cell", "");
  const before = saved(scenario).canvas;
  const closing = await boxOf(frame(page, "cell-1"));
  await clickWindowAction(frame(page, "cell-1").getByRole("button", { name: "차트 2 닫기" }));
  await expect(frame(page, "cell-1")).toHaveCount(0);
  await expect(frame(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  await expect(frame(page, "cell-0")).toHaveCSS("z-index", "2");
  await undoLatestToast(page);
  await expect(frame(page, "cell-1")).toHaveCount(1);
  expect(await boxOf(frame(page, "cell-1"))).toEqual(closing);
  await pollSaved(() => saved(scenario).canvas).toEqual(before);
});

test("크게 본 차트 위에서도 위 막대가 기존 관심종목을 드러낸다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const before = saved(scenario).canvas!.rects;
  const original = await boxOf(frame(page, "cell-1"));
  await maximizeWindow(page, "차트 2");
  await expect(frame(page, "cell-1")).toHaveAttribute("data-maximized", "");
  await addFromTopbar(page, "관심종목");
  await expect(frame(page, "cell-1")).not.toHaveAttribute("data-maximized");
  expect(await boxOf(frame(page, "cell-1"))).toEqual(original);
  const requested = await boxOf(header(page, "watchlist"));
  await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-canvas-window]")?.getAttribute("data-canvas-window"), { x: requested.x + 18, y: requested.y + 17 })).toBe("watchlist");
  expect(saved(scenario).canvas!.rects).toEqual(before);
});

test("뒤 차트를 Enter로 크게 보면 활성 칸이 따라가고 도구 막대는 창 밖에 그대로 있으며 다음 창 요청이 크게 보기를 끝낸다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await clickHead(page, header(page, "cell-1"));
  await expect(frame(page, "cell-1")).toHaveAttribute("data-active-cell", "");
  const before = saved(scenario).canvas!.rects;
  await header(page, "cell-0").focus();
  await page.keyboard.press("Enter");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toBeVisible();
  await expect(frame(page, "cell-0").getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
  await pickChartPeriod(page, "주", 1);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 일$/);
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  expect(saved(scenario).canvas!.rects).toEqual(before);
  await addFromTopbar(page, "관심종목");
  await expect(frame(page, "cell-0")).not.toHaveAttribute("data-maximized");
  const total = await page.locator("[data-canvas-window]").count();
  await expect(frame(page, "watchlist-2")).toHaveCSS("z-index", String(total));
});

test("겹친 자리에 놓은 창은 빛이 테두리를 도는 동안에도 그림자를 보인다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await drag(page, header(page, "cell-1"), 40, 40, false);
  await expect(stage(page)).toHaveAttribute("data-canvas-dragging", "");
  const watcher = await frame(page, "cell-1").evaluateHandle((element) => ({ pulseStart: new Promise<{ animation: string; shadow: string }>((resolve) => {
    new MutationObserver((_, observer) => {
      if (!element.hasAttribute("data-pulse")) return;
      observer.disconnect();
      resolve({ animation: getComputedStyle(element.querySelector(".edge-light")!).animationName, shadow: getComputedStyle(element).boxShadow });
    }).observe(element, { attributes: true, attributeFilter: ["data-pulse"] });
  }) }));
  await page.mouse.up();
  const { animation, shadow } = await watcher.evaluate(({ pulseStart }) => pulseStart);
  expect(animation).toBe("edge-light-round");
  expect(shadow).not.toBe("none");
  await expect(frame(page, "cell-1")).not.toHaveAttribute("data-pulse");
  await expect(frame(page, "cell-1")).not.toHaveCSS("box-shadow", "none");
});

test("끄는 창은 더 깊은 그림자를 띄우고 먼저 겹쳐 있던 창의 그림자도 남으며 떨어진 자리에 놓으면 사라진다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const shadowOf = (id: string) => frame(page, id).evaluate((element) => getComputedStyle(element).boxShadow);
  const raised = await shadowOf("cell-1");
  expect(raised).not.toBe("none");
  expect(await shadowOf("watchlist")).toBe("none");
  await page.keyboard.down("Alt");
  await drag(page, header(page, "watchlist"), 0, 60, false);
  await expect(frame(page, "watchlist")).toHaveAttribute("data-dragging", "");
  const dragged = await shadowOf("watchlist");
  expect(dragged).not.toBe("none");
  expect(dragged).not.toBe(raised);
  expect(await shadowOf("cell-1")).toBe(raised);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(frame(page, "watchlist")).not.toHaveAttribute("data-dragging");
  await expect(frame(page, "watchlist")).toHaveCSS("box-shadow", "none");
  await expect(frame(page, "cell-1")).toHaveCSS("box-shadow", raised);
});

test("실제 머리 끌기는 가장자리에 붙고 크기 조작은 최소 크기에서 멈춰 한 번 저장한다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const first = await boxOf(frame(page, "cell-0"));
  const second = await boxOf(frame(page, "cell-1"));
  const before = saved(scenario).canvas;
  await drag(page, header(page, "cell-1"), first.x - second.x + 5, 30, false);
  await expect.poll(async () => Math.abs((await boxOf(frame(page, "cell-1"))).x - first.x)).toBeLessThanOrEqual(1);
  expect(saved(scenario).canvas).toEqual(before);
  await screenshot(page, "snapped");
  await page.mouse.up();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-pulse", "");
  expect(Math.abs((await boxOf(frame(page, "cell-1"))).x - first.x)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas).not.toEqual(before);
  await runCommand(page, "배치 되돌리기");
  expect(await boxOf(frame(page, "cell-1"))).toEqual(second);
  await drag(page, header(page, "cell-1"), first.x - second.x + 5, 30);
  const handle = frame(page, "cell-1").locator('[data-resize-handle="se"]');
  const corner = await boxOf(handle);
  const previous = await boxOf(frame(page, "cell-1"));
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x - 800, corner.y - 800, { steps: 8 });
  await page.mouse.up();
  const minimum = await restingBoxOf(frame(page, "cell-1"));
  expect(minimum.width).toBe(280);
  expect(minimum.height).toBe(188);
  expect(minimum.width).toBeLessThan(previous.width);
  await expect(page.getByRole("status").filter({ hasText: "차트 2 창은 280×188" })).toBeVisible();
  const east = await boxOf(frame(page, "cell-1").locator('[data-resize-handle="e"]'));
  await page.mouse.move(east.x + east.width / 2, east.y + east.height / 2);
  await page.mouse.down();
  await page.mouse.move(east.x + 80, east.y + east.height / 2, { steps: 6 });
  await page.mouse.up();
  expect((await boxOf(frame(page, "cell-1"))).width).toBeGreaterThan(340);
  await runCommand(page, "배치 되돌리기");
  expect(await boxOf(frame(page, "cell-1"))).toEqual(minimum);
});

test("겹친 창을 누르면 앞으로 오고 가지런히·크게 보기와 닫기 되돌리기가 작동한다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => overlapCount(page)).toBe(1);
  await screenshot(page, "overlap");
  await clickHead(page, header(page, "cell-0"));
  expect(Number(await frame(page, "cell-0").evaluate((el) => el.style.zIndex))).toBeGreaterThan(Number(await frame(page, "cell-1").evaluate((el) => el.style.zIndex)));
  await expect(frame(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  const original = await boxOf(frame(page, "cell-0"));
  const originalPlacement = saved(scenario).canvas;
  await doubleClickHead(page, header(page, "cell-0"));
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  const enlarged = await boxOf(frame(page, "cell-0"));
  expect(enlarged.width * enlarged.height).toBeGreaterThan(original.width * original.height);
  await expect.poll(() => overlapCount(page)).toBe(0);
  expect(saved(scenario).canvas).toEqual(originalPlacement);
  await cell(page).focus();
  await page.keyboard.press("Escape");
  expect(await boxOf(frame(page, "cell-0"))).toEqual(original);
  await expect.poll(() => overlapCount(page)).toBe(1);
  await maximizeWindow(page, "차트 1");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  await cell(page).focus();
  const tools = page.getByRole("navigation", { name: "드로잉 도구" });
  await tools.getByRole("button", { name: "단축키", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "단축키", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "단축키", exact: true })).toHaveCount(0);
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  await cell(page).focus();
  await page.keyboard.press("Escape");
  await expect(frame(page, "cell-0")).not.toHaveAttribute("data-maximized");
  await maximizeWindow(page, "차트 1");
  await frame(page, "cell-0").getByRole("button", { name: "차트 1 원래 크기로" }).click();
  expect(await boxOf(frame(page, "cell-0"))).toEqual(original);
  await runCommand(page, "가지런히 놓기");
  await expect.poll(() => overlapCount(page)).toBe(0);
  const area = await boxOf(stage(page));
  for (const item of await page.locator("[data-canvas-window]").all()) {
    const box = await boxOf(item);
    expect(box.x).toBeGreaterThanOrEqual(area.x);
    expect(box.y).toBeGreaterThanOrEqual(area.y);
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 1);
  }
  await screenshot(page, "tidied");
  await drag(page, header(page, "cell-1"), 60, 30);
  await runCommand(page, "가지런히 놓기");
  await expect.poll(() => overlapCount(page)).toBe(0);
});

test("위 막대는 가운데에 차트를 더하고 새 창을 앞으로 올리며 닫은 차트는 도킹에서도 빠진다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await addFromTopbar(page, "차트");
  await expect(page.locator("[data-canvas-window]")).toHaveCount(4);
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  const added = page.locator("[data-canvas-window]").filter({ has: cell(page, 3) });
  const area = await boxOf(stage(page)), box = await boxOf(added);
  expect(Math.abs(box.x + box.width / 2 - area.x - area.width / 2)).toBeLessThan(25);
  expect(Math.abs(box.y + box.height / 2 - area.y - area.height / 2)).toBeLessThan(25);
  await expect(added).toHaveAttribute("data-active-cell", "");
  await addFromTopbar(page, "관심종목");
  await expect(page.locator("[data-canvas-window]")).toHaveCount(5);
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas?.order.at(-1)).toBe("watchlist-2");
  await addFromTopbar(page, "차트");
  await expect(cell(page, 4)).toHaveAttribute("aria-busy", "false");
  const topAdded = page.locator("[data-canvas-window]").filter({ has: cell(page, 4) });
  const topBox = await boxOf(topAdded);
  expect(Math.abs(topBox.x + topBox.width / 2 - area.x - area.width / 2)).toBeLessThan(50);
  await expect(topAdded).toHaveAttribute("data-active-cell", "");
  const closeId = await topAdded.getAttribute("data-canvas-window");
  await clickWindowAction(topAdded.getByRole("button", { name: "차트 4 닫기" }));
  await expect(page.locator(`[data-canvas-window="${closeId}"]`)).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((window) => window.id === closeId)).toBe(false);
  await page.reload();
  await expect(page.locator(`[data-canvas-window="${closeId}"]`)).toHaveCount(0);
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
});

test("머리 키보드 조작과 화면 크기 변경은 비율을 보존하고 취소는 저장하거나 드로잉하지 않는다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await header(page, "cell-0").focus();
  const before = await boxOf(frame(page, "cell-0"));
  await page.keyboard.press("ArrowRight");
  expect((await boxOf(frame(page, "cell-0"))).x).toBe(before.x + 16);
  await page.keyboard.press("Shift+ArrowRight");
  expect((await boxOf(frame(page, "cell-0"))).width).toBe(before.width + 16);
  await page.keyboard.press("Enter");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-maximized", "");
  await page.keyboard.press("Escape");
  await expect(frame(page, "cell-0")).not.toHaveAttribute("data-maximized");
  const current = await boxOf(frame(page, "cell-0"));
  const currentArea = await boxOf(stage(page));
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas?.rects[windowId("cell-0")]?.w).toBeCloseTo(current.width / currentArea.width, 4);
  await drag(page, header(page, "cell-0"), 80, 50, false);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await boxOf(frame(page, "cell-0"))).toEqual(current);
  const persisted = saved(scenario).canvas;
  const oldArea = await boxOf(stage(page));
  await page.setViewportSize({ width: 1024, height: 768 });
  const newArea = await boxOf(stage(page));
  const resized = await boxOf(frame(page, "cell-0"));
  expect(Math.abs(resized.width - current.width * newArea.width / oldArea.width)).toBeLessThan(1);
  for (const item of await page.locator("[data-window-header]").all()) {
    const h = await boxOf(item);
    expect(h.y).toBeGreaterThanOrEqual(newArea.y);
    expect(h.y + h.height).toBeLessThanOrEqual(newArea.y + newArea.height + 1);
  }
  expect(saved(scenario).canvas).toEqual(persisted);
  await header(page, "cell-0").press("Delete");
  await expect(frame(page, "cell-0")).toHaveCount(0);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
});

test("겹친 차트는 맨 위만 그리기를 받고 가려진 차트도 실시간 봉을 받으며 단축키 판은 창 위에 뜬다", async ({ page, scenario }) => {
  seedCanvas(scenario, { x: .04, y: .04, w: .45, h: .54 });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await pollSaved(() => scenario.live.subscriptions().map((entry) => entry.symbol).sort()).toEqual(["000660", "005930"]);
  const first = chartOf(cell(page)), second = chartOf(cell(page, 2));
  expect(await boxOf(frame(page, "cell-1"))).toEqual(await boxOf(frame(page, "cell-0")));
  const r = await boxOf(second);
  await cell(page, 2).focus();
  await page.keyboard.press("T");
  await page.mouse.move(r.x + r.width * .25, r.y + r.height * .4);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * .4, r.y + r.height * .52, { steps: 8 });
  await page.mouse.up();
  await pollSaved(() => scenario.documents.drawings("000660").length).toBe(1);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);
  await cell(page, 2).focus();
  await page.keyboard.press("T");
  await drag(page, header(page, "cell-1"), 30, 20);
  await drag(page, header(page, "cell-1"), -30, -20);
  expect(scenario.documents.drawings("000660")).toHaveLength(1);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);
  const bar: Bar = { t: Date.parse("2026-11-09T00:00:00+09:00") / 1000, o: 56700, h: 56700, l: 56700, c: 56700, v: 1000 };
  scenario.live.bar("005930", bar);
  await expect(first).toHaveAttribute("data-last-close", "56700");
  await drag(page, header(page, "cell-1"), 400, 200);
  await expect(first).toHaveAttribute("data-last-close", "56700");
  await clickHead(page, header(page, "cell-0"));
  const toolbar = page.getByRole("navigation", { name: "드로잉 도구" });
  await expect(toolbar).toBeVisible();
  const toolbarBox = await boxOf(toolbar), frameBox = await boxOf(frame(page, "cell-0"));
  expect(toolbarBox.x + toolbarBox.width).toBeLessThanOrEqual(frameBox.x);
  await expect(toolbar.getByRole("button", { name: "단축키", exact: true })).toBeVisible();
  expect(await boxOf(toolbar)).toEqual(toolbarBox);
  await toolbar.getByRole("button", { name: "단축키", exact: true }).click();
  const popup = page.getByRole("dialog", { name: "단축키", exact: true });
  await expect(popup).toBeVisible();
  expect(await popup.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await popup.getByRole("button", { name: "단축키 판 닫기" }).click();
});

test("캔버스 설정이어도 휴대폰은 전용 셸과 종목 화면을 유지한다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(0);
  await expect(page.getByRole("main", { name: "작업 영역" })).toHaveCount(0);
  await page.goto("/?screen=stock&code=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("phone-site-header").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "봉 주기" })).toBeVisible();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(0);
  expect(scenario.documents.uiPrefs().placementMode).toBe("canvas");
});

test("옛 layoutMode 도킹 설정이 남아 있어도 캔버스 배치가 저장된 레이아웃은 캔버스 그대로 연다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  const ui = { ...scenario.documents.uiState(), layoutMode: "dock" };
  scenario.documents.saveUiState(ui);
  const before = saved(scenario).canvas;
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-dock-group]")).toHaveCount(0);
  await expect(frame(page, "cell-0")).toBeVisible();
  await expect(frame(page, "cell-1")).toBeVisible();
  await expect(header(page, "cell-0")).toHaveAccessibleName("차트 1 창 머리");
  await expect(header(page, "cell-1")).toHaveAccessibleName("차트 2 창 머리");
  expect(saved(scenario).canvas).toEqual(before);
});

test("포인터 취소·캡처 상실·초점 상실·작업 영역 변경은 임시 배치를 버리고 입력막을 치운다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const original = await boxOf(frame(page, "cell-1"));
  for (const reason of ["pointercancel", "capture", "blur"]) {
    await drag(page, header(page, "cell-1"), 100, 80, false);
    await expect(stage(page)).toHaveAttribute("data-canvas-dragging", "");
    if (reason === "pointercancel") await header(page, "cell-1").dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
    if (reason === "capture") {
      await header(page, "cell-1").evaluate((el) => el.releasePointerCapture(1));
      await page.mouse.move(original.x + 100, original.y + 100);
    }
    if (reason === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up();
    await expect(stage(page)).not.toHaveAttribute("data-canvas-dragging");
    expect(await boxOf(frame(page, "cell-1"))).toEqual(original);
    await expectNothingToUndo(page);
  }
  const persisted = saved(scenario).canvas;
  await drag(page, header(page, "cell-1"), 100, 80, false);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.mouse.up();
  await expect(stage(page)).not.toHaveAttribute("data-canvas-dragging");
  expect(saved(scenario).canvas).toEqual(persisted);
  await clickHead(page, header(page, "cell-1"));
  await expect(frame(page, "cell-1")).toHaveAttribute("data-active-cell", "");
});

const loseCapture = (target: Locator) => target.evaluate((element) => {
  window.addEventListener("lostpointercapture", (event) => event.stopImmediatePropagation(), true);
  element.releasePointerCapture(1);
});

test("잡기를 잃으면 다음 포인터 이벤트 없이도 끌기를 확정 없이 끝내 창이 제자리에 있고 저장도 바뀌지 않는다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const original = await boxOf(frame(page, "cell-1"));
  const persisted = saved(scenario).canvas;
  await drag(page, header(page, "cell-1"), 100, 80, false);
  await expect(stage(page)).toHaveAttribute("data-canvas-dragging", "");
  await loseCapture(header(page, "cell-1"));
  await expect(stage(page)).not.toHaveAttribute("data-canvas-dragging");
  expect(await boxOf(frame(page, "cell-1"))).toEqual(original);
  await page.mouse.up();
  expect(await boxOf(frame(page, "cell-1"))).toEqual(original);
  expect(saved(scenario).canvas).toEqual(persisted);
});

test("다른 창 근처로 끌면 8px 간격으로 달라붙고 0px로는 달라붙지 않는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
  ];
  const canvas = { rects: { "cell-0": { x: .04, y: .08, w: .32, h: .5 }, "cell-1": { x: .52, y: .08, w: .32, h: .5 } }, order: ["cell-0", "cell-1"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const left = await boxOf(frame(page, "cell-0"));
  const right = await boxOf(frame(page, "cell-1"));
  const gapDx = (left.x + left.width + 8) - right.x + 3;
  await page.keyboard.down("Alt");
  await drag(page, header(page, "cell-1"), gapDx, 0, false);
  await page.mouse.up();
  const snapped = await boxOf(frame(page, "cell-1"));
  expect(Math.abs(snapped.x - (left.x + left.width + 8))).toBeLessThanOrEqual(1);
  const zeroTouchPastDx = (left.x + left.width - 3) - snapped.x;
  await drag(page, header(page, "cell-1"), zeroTouchPastDx, 0, false);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const dropped = await boxOf(frame(page, "cell-1"));
  expect(Math.abs(dropped.x - (left.x + left.width - 3))).toBeLessThanOrEqual(1);
});

test("네 대각선 모서리 모두 가로·세로를 동시에 조절하고 커서와 닫기 버튼·최소 크기·8px 간격을 지킨다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const canvas = { rects: { watchlist: { x: .02, y: .22, w: .18, h: .45 }, "cell-0": { x: .28, y: .22, w: .4, h: .45 } }, order: ["watchlist", "cell-0"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const corners = [
    { handle: "nw", cursor: "nwse-resize", dx: -30, dy: -24, dw: 30, dh: 24, keepRight: true, keepBottom: true },
    { handle: "ne", cursor: "nesw-resize", dx: 30, dy: -24, dw: 30, dh: 24, keepRight: false, keepBottom: true },
    { handle: "sw", cursor: "nesw-resize", dx: -30, dy: 24, dw: 30, dh: 24, keepRight: true, keepBottom: false },
    { handle: "se", cursor: "nwse-resize", dx: 30, dy: 24, dw: 30, dh: 24, keepRight: false, keepBottom: false },
  ] as const;

  for (const spec of corners) {
    const before = await boxOf(frame(page, "cell-0"));
    const handle = frame(page, "cell-0").locator(`[data-resize-handle="${spec.handle}"]`);
    await expect(handle).toHaveCSS("cursor", spec.cursor);
    const hit = await boxOf(handle);
    await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
    await page.mouse.down();
    await page.mouse.move(hit.x + hit.width / 2 + spec.dx, hit.y + hit.height / 2 + spec.dy, { steps: 6 });
    await expect(page.locator("html")).toHaveAttribute("data-canvas-cursor", spec.cursor);
    await expect(page.locator(".canvas-input-shield")).toHaveCSS("cursor", spec.cursor);
    await expect(page.locator('.corner-bars[data-shown] [data-corner-bar="cell-0"]')).toHaveCount(1);
    await expect(frame(page, "cell-0")).toHaveAttribute("data-resize-part", "raised");
    await page.mouse.up();
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas-cursor");
    const after = await restingBoxOf(frame(page, "cell-0"));
    expect(Math.abs(after.width - (before.width + spec.dw))).toBeLessThanOrEqual(2);
    expect(Math.abs(after.height - (before.height + spec.dh))).toBeLessThanOrEqual(2);
    if (spec.keepRight) expect(Math.abs((after.x + after.width) - (before.x + before.width))).toBeLessThanOrEqual(2);
    else expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(2);
    if (spec.keepBottom) expect(Math.abs((after.y + after.height) - (before.y + before.height))).toBeLessThanOrEqual(2);
    else expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
  }

  const neighbor = await boxOf(frame(page, "watchlist"));
  const beforeSnap = await boxOf(frame(page, "cell-0"));
  const nwHandle = await boxOf(frame(page, "cell-0").locator('[data-resize-handle="nw"]'));
  const snapDx = (neighbor.x + neighbor.width + 8) - beforeSnap.x + 3;
  await page.mouse.move(nwHandle.x + nwHandle.width / 2, nwHandle.y + nwHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(nwHandle.x + nwHandle.width / 2 + snapDx, nwHandle.y + nwHandle.height / 2, { steps: 6 });
  await page.mouse.up();
  const snapped = await restingBoxOf(frame(page, "cell-0"));
  expect(Math.abs(snapped.x - (neighbor.x + neighbor.width + 8))).toBeLessThanOrEqual(1);

  const nwMin = await boxOf(frame(page, "cell-0").locator('[data-resize-handle="nw"]'));
  await page.mouse.move(nwMin.x + nwMin.width / 2, nwMin.y + nwMin.height / 2);
  await page.mouse.down();
  await page.mouse.move(nwMin.x + 900, nwMin.y + 900, { steps: 8 });
  await page.mouse.up();
  const minimum = await restingBoxOf(frame(page, "cell-0"));
  expect(minimum.width).toBe(280);
  expect(minimum.height).toBe(188);
  expect(Math.abs((minimum.x + minimum.width) - (snapped.x + snapped.width))).toBeLessThanOrEqual(2);
  expect(Math.abs((minimum.y + minimum.height) - (snapped.y + snapped.height))).toBeLessThanOrEqual(2);

  await clickWindowAction(frame(page, "watchlist").getByRole("button", { name: "관심종목 닫기" }));
  await expect(frame(page, "watchlist")).toHaveCount(0);
});

test("8px 간격으로 붙은 인접 창과 NE 주변 테두리는 다른 창 핸들을 가로채거나 빈 틈을 남기지 않는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
  ];
  const canvas = { rects: { "cell-0": { x: .04, y: .08, w: .32, h: .5 }, "cell-1": { x: .52, y: .08, w: .32, h: .5 } }, order: ["cell-1", "cell-0"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const leftInitial = await boxOf(frame(page, "cell-0"));
  const rightInitial = await boxOf(frame(page, "cell-1"));
  await drag(page, header(page, "cell-1"), (leftInitial.x + leftInitial.width + 8) - rightInitial.x + 3, 0);
  await clickHead(page, header(page, "cell-0"));

  const gap = async () => {
    const left = await boxOf(frame(page, "cell-0"));
    return Math.round((await boxOf(frame(page, "cell-1"))).x - (left.x + left.width));
  };
  await expect.poll(gap).toBe(8);
  const leftBox = await boxOf(frame(page, "cell-0"));
  const rightBox = await boxOf(frame(page, "cell-1"));

  const rightNw = await boxOf(frame(page, "cell-1").locator('[data-resize-handle="nw"]'));
  const grabX = rightBox.x - 2;
  const grabY = rightBox.y + 2;
  expect(grabX).toBeGreaterThanOrEqual(rightNw.x);
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(grabX + 40, grabY + 40, { steps: 6 });
  await expect(page.locator("html")).toHaveAttribute("data-canvas-cursor", "nwse-resize");
  await page.mouse.up();
  const leftAfter = await boxOf(frame(page, "cell-0"));
  const rightAfter = await boxOf(frame(page, "cell-1"));
  expect(rightAfter.width).toBeLessThan(rightBox.width - 20);
  expect(rightAfter.y).toBeGreaterThan(rightBox.y + 20);
  expect([leftAfter.y, leftAfter.height]).toEqual([leftBox.y, leftBox.height]);
  expect(Math.round(rightAfter.x - (leftAfter.x + leftAfter.width))).toBe(8);

  const probeBox = await boxOf(frame(page, "cell-0"));
  const edgeProbe = await page.evaluate(({ tx, ty, rx, ry }) => {
    const topEl = document.elementFromPoint(tx, ty);
    const rightEl = document.elementFromPoint(rx, ry);
    return {
      topHandle: topEl?.getAttribute("data-resize-handle") ?? null,
      rightHandle: rightEl?.getAttribute("data-resize-handle") ?? null,
    };
  }, { tx: probeBox.x + probeBox.width - 11, ty: probeBox.y + 1, rx: probeBox.x + probeBox.width - 1, ry: probeBox.y + 11 });
  expect(edgeProbe).toEqual({ topHandle: "n", rightHandle: "e" });
});

test("항상 위를 켠 창은 다른 일반 창을 눌러도 위에 머물고 끄면 일반 창 순서로 돌아간다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  seedCanvas(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const zIndexOf = (id: string) => frame(page, id).evaluate((el) => Number(el.style.zIndex));
  const pinA = frame(page, "cell-0").getByRole("button", { name: "차트 1 항상 위" });
  const pinWatch = frame(page, "watchlist").getByRole("button", { name: "관심종목 항상 위" });

  const clickUncoveredCell1 = async () => {
    const box = await boxOf(frame(page, "cell-1"));
    await page.mouse.click(box.x + box.width - 40, box.y + box.height - 40);
  };

  await expect(pinA).toHaveAttribute("aria-pressed", "false");
  await pinA.click();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-always-on-top", "");
  await expect(frame(page, "cell-0").getByRole("button", { name: "차트 1 항상 위 해제" })).toHaveAttribute("aria-pressed", "true");
  expect(await zIndexOf("cell-0")).toBeGreaterThan(await zIndexOf("cell-1"));

  await clickUncoveredCell1();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-active-cell", "");
  expect(await zIndexOf("cell-0")).toBeGreaterThan(await zIndexOf("cell-1"));

  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas?.alwaysOnTop).toEqual(["cell-0"]);
  await page.reload();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(frame(page, "cell-0")).toHaveAttribute("data-always-on-top", "");
  expect(await zIndexOf("cell-0")).toBeGreaterThan(await zIndexOf("cell-1"));

  await pinWatch.click();
  await expect(frame(page, "watchlist")).toHaveAttribute("data-always-on-top", "");
  expect(await zIndexOf("watchlist")).toBeGreaterThan(await zIndexOf("cell-0"));
  expect(await zIndexOf("cell-0")).toBeGreaterThan(await zIndexOf("cell-1"));

  await clickHead(page, header(page, "cell-0"));
  expect(await zIndexOf("cell-0")).toBeGreaterThan(await zIndexOf("watchlist"));
  expect(await zIndexOf("watchlist")).toBeGreaterThan(await zIndexOf("cell-1"));

  await clickWindowAction(frame(page, "watchlist").getByRole("button", { name: "관심종목 닫기" }));
  await expect(frame(page, "watchlist")).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas?.alwaysOnTop).toEqual(["cell-0"]);

  await frame(page, "cell-0").getByRole("button", { name: "차트 1 항상 위 해제" }).click();
  await expect(frame(page, "cell-0")).not.toHaveAttribute("data-always-on-top");
  await expect(frame(page, "cell-0").getByRole("button", { name: "차트 1 항상 위" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).canvas?.alwaysOnTop).toBeUndefined();

  await clickUncoveredCell1();
  expect(await zIndexOf("cell-1")).toBeGreaterThan(await zIndexOf("cell-0"));
});
