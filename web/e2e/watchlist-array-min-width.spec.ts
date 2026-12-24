import fs from "node:fs";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import type { WatchGrid } from "../src/api/generated/WatchGrid";
import type { Watchlist } from "../src/api/generated/Watchlist";
import { watchWindowMinWidth } from "../src/layout/windows/watchSizing";
import { densitySpec } from "../src/persist/density";
import { DEFAULT_LAYOUT_ID, expect, firstChart, type Scenario, test } from "./harness";

const COMPACT_SPEC = densitySpec("compact");
const SHOT_DIR = process.env.VALLY_E2E_SHOT_DIR ?? "";

async function saveShot(page: Page, info: TestInfo, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shotPath = path.join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path: shotPath });
  await info.attach(name, { path: shotPath, contentType: "image/png" });
}

const WATCHLISTS: readonly Watchlist[] = [
  { id: "L1", name: "반도체", symbols: ["005930", "000660"], groups: [{ id: "g1", name: "반도체", symbols: ["005930", "000660"] }] },
  { id: "L2", name: "플랫폼", symbols: ["035420", "035720"], groups: [{ id: "g2", name: "플랫폼", symbols: ["035420", "035720"] }] },
  { id: "L3", name: "자동차", symbols: ["005380"], groups: [{ id: "g3", name: "자동차", symbols: ["005380"] }] },
];

const GRID_2X1: WatchGrid = { cols: 2, rows: 1, slots: ["L1", "L2"] };
const GRID_3X1: WatchGrid = { cols: 3, rows: 1, slots: ["L1", "L2", "L3"] };

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const board = (page: Page) => panel(page).locator(".watch-board");
const canvasFrame = (page: Page) => page.locator('[data-canvas-window="watchlist"]');
const floatFrame = (page: Page) => page.locator('[data-dock-float="watchlist"]');
const dockGroup = (page: Page, id: string) => page.locator(`[data-dock-group="${id}"]`);
const arrayButton = (page: Page) => page.getByTestId("watch-array-btn");

function seedWatchlists(scenario: Scenario) {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: WATCHLISTS.map((list) => ({ ...list, groups: [...list.groups] })),
  });
}

function seedCanvasLayout(
  scenario: Scenario,
  options: { readonly grid?: WatchGrid; readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } } = {},
) {
  seedWatchlists(scenario);
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = firstChart(current);
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows: [
      { ...chart, id: "chart-1", link: null, symbol: "005930" },
      { id: "watchlist", link: null, kind: "watchlist", ...(options.grid ? { grid: options.grid } : {}) },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "chart-1": { x: 0.01, y: 0.02, w: 0.25, h: 0.9 },
          watchlist: options.rect ?? { x: 0.28, y: 0.02, w: 0.68, h: 0.9 },
        },
        order: ["chart-1", "watchlist"],
      },
    },
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

function seedDockLayout(
  scenario: Scenario,
  options: { readonly grid?: WatchGrid; readonly ratio?: number; readonly floating?: boolean } = {},
) {
  seedWatchlists(scenario);
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = firstChart(current);
  const dock = options.floating
    ? {
        root: { kind: "group" as const, id: "g1", tabs: ["chart-1"], active: "chart-1" },
        floats: [
          {
            id: "f1",
            tabs: ["watchlist"],
            active: "watchlist",
            rect: { x: 0.25, y: 0.05, w: 0.6, h: 0.85 },
          },
        ],
      }
    : {
        root: {
          kind: "split" as const,
          dir: "row" as const,
          ratio: options.ratio ?? 0.4,
          first: { kind: "group" as const, id: "g1", tabs: ["chart-1"], active: "chart-1" },
          second: { kind: "group" as const, id: "g2", tabs: ["watchlist"], active: "watchlist" },
        },
        floats: [],
      };
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows: [
      { ...chart, id: "chart-1", link: null, symbol: "005930" },
      { id: "watchlist", link: null, kind: "watchlist", ...(options.grid ? { grid: options.grid } : {}) },
    ],
    placement: { v: 1, dock, canvas: null },
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

async function measureScrollbarPx(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:-200px;left:-200px;width:100px;height:100px;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable;visibility:hidden;pointer-events:none;";
    document.body.appendChild(probe);
    const width = Math.max(0, probe.offsetWidth - probe.clientWidth);
    probe.remove();
    return width;
  });
}

async function dragBy(page: Page, locator: Locator, dx: number, dy: number): Promise<void> {
  const box = (await locator.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
  await page.mouse.up();
}

async function expectNoHorizontalScroll(page: Page) {
  await expect.poll(() =>
    board(page).evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
  ).toBe(true);
}

test.describe("관심종목 배열 최소 폭", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("자유 배치에서 2×1과 3×1은 배열 최소 폭 밑으로 줄지 않고 가로 스크롤이 없으며 1×1은 220px까지 줄어든다", async ({ page, scenario }, info) => {
    seedCanvasLayout(scenario, { grid: GRID_2X1 });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;
    const min3x1 = watchWindowMinWidth(GRID_3X1, COMPACT_SPEC, scrollbarPx)!;

    await dragBy(page, canvasFrame(page).locator('[data-resize-handle="e"]'), -700, 0);
    await expect(page.getByText(`관심종목 창은 ${min2x1}×208보다 작게 줄일 수 없습니다`).first()).toBeVisible();
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);
    await saveShot(page, info, "canvas-2x1-min");

    await arrayButton(page).click();
    await page.getByTestId("watch-array-3x1").click();
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBeGreaterThanOrEqual(min3x1);
    await dragBy(page, canvasFrame(page).locator('[data-resize-handle="e"]'), -700, 0);
    await expect(page.getByText(`관심종목 창은 ${min3x1}×208보다 작게 줄일 수 없습니다`).first()).toBeVisible();
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBe(min3x1);
    await expectNoHorizontalScroll(page);

    await arrayButton(page).click();
    await page.getByTestId("watch-array-1x1").click();
    await dragBy(page, canvasFrame(page).locator('[data-resize-handle="e"]'), -700, 0);
    await expect(page.getByText("관심종목 창은 220×208보다 작게 줄일 수 없습니다").first()).toBeVisible();
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBe(220);
  });

  test("도킹 모드에서 2×1 관심종목 경계는 배열 최소 폭에서 멈추고 가로 스크롤이 생기지 않는다", async ({ page, scenario }, info) => {
    seedDockLayout(scenario, { grid: GRID_2X1, ratio: 0.4 });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;
    const divider = page.getByRole("separator", { name: "좌우 창 경계" });

    await dragBy(page, divider, 600, 0);
    await expect(page.getByText(`오른쪽 창은 폭 ${min2x1}px보다 좁아지지 않습니다`).first()).toBeVisible();
    await expect.poll(async () => Math.round((await dockGroup(page, "g2").boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);
    await saveShot(page, info, "dock-2x1-min");
  });

  test("부유 관심종목 2×1 창은 배열 최소 폭 밑으로 줄지 않고 가로 스크롤이 생기지 않는다", async ({ page, scenario }, info) => {
    seedDockLayout(scenario, { grid: GRID_2X1, floating: true });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;

    await dragBy(page, floatFrame(page).locator('[data-resize-handle="e"]'), -700, 0);
    await expect(page.getByText(`관심종목 창은 ${min2x1}×208보다 작게 줄일 수 없습니다`).first()).toBeVisible();
    await expect.poll(async () => Math.round((await floatFrame(page).boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);
    await saveShot(page, info, "float-2x1-min");
  });

  test("좁은 자유 배치 창에서 2×1로 바꾸면 자동으로 넓어지고 가로 스크롤이 없다", async ({ page, scenario }, info) => {
    seedCanvasLayout(scenario, { rect: { x: 0.75, y: 0.02, w: 0.2, h: 0.85 } });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;
    expect((await canvasFrame(page).boundingBox())!.width).toBeLessThan(min2x1);

    await arrayButton(page).click();
    await page.getByTestId("watch-array-2x1").click();
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);
    await saveShot(page, info, "narrow-canvas-to-2x1-widened");
  });

  test("좁은 도킹 창에서 2×1로 바꾸면 자동으로 넓어지고 가로 스크롤이 없다", async ({ page, scenario }, info) => {
    seedDockLayout(scenario, { ratio: 0.78 });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;
    expect((await dockGroup(page, "g2").boundingBox())!.width).toBeLessThan(min2x1);

    await arrayButton(page).click();
    await page.getByTestId("watch-array-2x1").click();
    await expect.poll(async () => Math.round((await dockGroup(page, "g2").boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);
    await saveShot(page, info, "narrow-dock-to-2x1-widened");
  });

  test("좁게 저장된 2×1 레이아웃은 필요한 폭으로 열리고, 작업 영역이 부족하면 최소 크기 안내가 뜬다", async ({ page, scenario }) => {
    seedCanvasLayout(scenario, { grid: GRID_2X1, rect: { x: 0.6, y: 0.02, w: 0.18, h: 0.85 } });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    const scrollbarPx = await measureScrollbarPx(page);
    const min2x1 = watchWindowMinWidth(GRID_2X1, COMPACT_SPEC, scrollbarPx)!;
    await expect.poll(async () => Math.round((await canvasFrame(page).boundingBox())!.width)).toBe(min2x1);
    await expectNoHorizontalScroll(page);

    await page.setViewportSize({ width: 860, height: 800 });
    await arrayButton(page).click();
    await page.getByTestId("watch-array-4x1").click();
    await expect(page.getByText("자리가 작아 창 1개의 최소 크기를 지킬 수 없습니다").first()).toBeVisible();
  });

  test("작업 영역보다 넓은 배열로 저장된 레이아웃을 열면 최소 크기 안내가 뜬다", async ({ page, scenario }) => {
    seedCanvasLayout(scenario, {
      grid: { cols: 4, rows: 1, slots: ["L1", "L2", "L3"] },
      rect: { x: 0.1, y: 0.02, w: 0.4, h: 0.85 },
    });
    await page.setViewportSize({ width: 860, height: 800 });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();
    await expect(page.getByText("자리가 작아 창 1개의 최소 크기를 지킬 수 없습니다").first()).toBeVisible();
  });

  test("배열 선택기는 좁은 창에서 넓어짐 안내를, 들어가는 창에서는 다 들어간다는 안내를 보인다", async ({ page, scenario }, info) => {
    seedCanvasLayout(scenario, { rect: { x: 0.5, y: 0.02, w: 0.2, h: 0.85 } });
    await page.goto("/chart");
    await expect(panel(page).locator('li[data-code="005930"]')).toBeVisible();

    await arrayButton(page).click();
    await page.getByTestId("watch-array-2x1").hover();
    await expect(page.getByTestId("watch-array-note")).toHaveText("창이 필요한 폭으로 넓어집니다.");
    await saveShot(page, info, "array-picker-widen-note");
    await page.getByTestId("watch-array-1x1").hover();
    await expect(page.getByTestId("watch-array-note")).toHaveText("지금 창에 다 들어갑니다.");
  });
});
