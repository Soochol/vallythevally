import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { windowId } from "../src/layout/kinds";
import { THREE_WINDOW_PLACEMENT } from "../src/layout/presets";
import { parsePlacement, type CanvasPlacement, type DockPlacement, type Rect } from "../src/layout/placement";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, reloadChart, test, type Scenario, windowHeaderById } from "./harness";
import { clickWindowAction, doubleClickHead, grabPoint } from "./window-grab";
import { toasts, undoLatestToast } from "./fixtures/toasts";
import { layoutTrigger } from "./workspace-overview";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const WINDOWS: LayoutWindow[] = [
  { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "watchlist", link: null, kind: "watchlist" },
];
const IDS = ["cell-0", "cell-1", "watchlist"] as const;
const GX = 0.006;
const GY = 0.01;

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const SHARED_EDGE = { "cell-0": rect(0, 0, 0.5, 1), "cell-1": rect(0.5 + GX, 0, 0.5 - GX, 0.5 - GY / 2), watchlist: rect(0.5 + GX, 0.5 + GY / 2, 0.5 - GX, 0.5 - GY / 2) };
const OPEN_RIGHT = { "cell-0": rect(0, 0, 0.3, 0.5 - GY / 2), watchlist: rect(0, 0.5 + GY / 2, 0.3, 0.5 - GY / 2), "cell-1": rect(0.3 + GX, 0, 0.36, 1) };
const NO_FLUSH = { "cell-0": rect(0, 0, 0.45, 0.6), "cell-1": rect(0.45 + GX, 0, 0.55 - GX, 1), watchlist: rect(0, 0.6 + GY, 0.25, 0.4 - GY) };

const stage = (page: Page) => page.locator("[data-canvas-stage]");
const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => !(animation instanceof CSSAnimation)).map((animation) => animation.finished)).then(() => undefined));
const landing = (page: Page) => page.locator("[data-canvas-landing]");
const handle = (page: Page, id: string, side: string) => canvasWindow(page, id).locator(`[data-resize-handle="${side}"]`);
const saved = (scenario: Scenario) => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement);

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 창의 자리를 찾았습니다");
  return box;
}

type Box = Awaited<ReturnType<typeof boxOf>>;

const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const overlapping = (a: Box, b: Box) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;

async function boxes(page: Page) {
  const [first, second, watch] = await Promise.all(IDS.map((id) => boxOf(canvasWindow(page, id))));
  return { "cell-0": first!, "cell-1": second!, watchlist: watch! };
}

async function expectApartInside(frames: readonly Box[], area: Box) {
  frames.forEach((a, index) => {
    expect(a.x).toBeGreaterThanOrEqual(area.x - 0.5);
    expect(a.y).toBeGreaterThanOrEqual(area.y - 0.5);
    expect(a.x + a.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
    expect(a.y + a.height).toBeLessThanOrEqual(area.y + area.height + 0.5);
    for (const b of frames.slice(index + 1)) expect(overlapping(a, b)).toBe(false);
  });
}

async function screenshot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, `win-moves-${name}.png`) });
}

async function openCanvas(page: Page, scenario: Scenario, rects: CanvasPlacement["rects"]) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const canvas = { rects, order: IDS.map(windowId) };
  scenario.documents.saveLayout({ ...layout, windows: WINDOWS, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
}

async function hold(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

async function holdEdge(page: Page, id: string, dx: number) {
  const from = centre(await boxOf(handle(page, id, "e")));
  await hold(page, from, { x: from.x + dx, y: from.y });
}

async function holdHead(page: Page, id: string, to: { x: number; y: number }) {
  await hold(page, await grabPoint(windowHeaderById(page, id)), to);
}

const emptyRight = async (page: Page) => {
  const area = await boxOf(stage(page));
  return { x: area.x + area.width * 0.85, y: area.y + area.height * 0.5 };
};

test("맞닿은 경계를 끌면 이어진 창 셋이 함께 움직여 틈과 겹침이 없고 Ctrl+Z 한 번에 돌아온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  const gap = before["cell-1"].x - before["cell-0"].x - before["cell-0"].width;
  await holdEdge(page, "cell-0", 120);
  await page.mouse.up();
  const after = await boxes(page);
  expect(after["cell-0"].width).toBeCloseTo(before["cell-0"].width + 120, 0);
  for (const id of ["cell-1", "watchlist"] as const) {
    expect(after[id].x - after["cell-0"].x - after["cell-0"].width).toBeCloseTo(gap, 0);
    expect(after[id].x + after[id].width).toBeCloseTo(before[id].x + before[id].width, 0);
  }
  await page.keyboard.press("Control+z");
  await expect.poll(() => boxes(page)).toEqual(before);
});

test("Alt를 누르고 경계를 끌면 잡은 창 하나만 바뀐다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await page.keyboard.down("Alt");
  await holdEdge(page, "cell-0", 120);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const after = await boxes(page);
  expect(after["cell-0"].width).toBeGreaterThan(before["cell-0"].width + 100);
  expect(after["cell-1"]).toEqual(before["cell-1"]);
  expect(after.watchlist).toEqual(before.watchlist);
});

test("경계를 끄는 도중 Alt를 누르면 함께 움직이던 창이 제자리로 가고 떼면 다시 따라온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await holdEdge(page, "cell-0", 120);
  await expect.poll(async () => (await boxOf(canvasWindow(page, "cell-1"))).x).toBeCloseTo(before["cell-1"].x + 120, 0);
  await page.keyboard.down("Alt");
  await expect.poll(() => boxOf(canvasWindow(page, "cell-1"))).toEqual(before["cell-1"]);
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await boxOf(canvasWindow(page, "cell-1"))).x).toBeCloseTo(before["cell-1"].x + 120, 0);
  await page.mouse.up();
});

test("경계를 끝까지 끌면 옆 창은 최소 너비에서 멈추고 겹치지 않으며 이유를 알린다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  await holdEdge(page, "cell-0", 900);
  await page.mouse.up();
  const after = await boxes(page);
  expect(after["cell-1"].width).toBeGreaterThanOrEqual(280);
  expect(after.watchlist.width).toBeGreaterThanOrEqual(150);
  await expectApartInside(Object.values(after), await boxOf(stage(page)));
  await expect(toasts(page).filter({ hasText: /(차트 2|관심종목) 창은 \d+×\d+보다 작게 줄일 수 없습니다/ })).toBeVisible();
});

test("경계를 끄는 도중 Esc를 누르면 아무 창도 바뀌지 않는다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await holdEdge(page, "cell-0", 120);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await boxes(page)).toEqual(before);
  await expect(layoutTrigger(page)).not.toHaveAttribute("data-layout-dirty");
});

test("창 머리를 다른 창 머리에 놓으면 안내를 보이고 자리와 크기를 서로 바꾸며 Ctrl+Z 한 번에 돌아온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await holdHead(page, "watchlist", await grabPoint(windowHeaderById(page, "cell-0")));
  await expect(landing(page)).toContainText("자리 바꾸기");
  await expect(landing(page).locator(".sr-only")).toHaveCSS("width", "1px");
  await screenshot(page, "swap");
  await page.mouse.up();
  await expect.poll(() => boxOf(canvasWindow(page, "watchlist"))).toEqual(before["cell-0"]);
  await expect.poll(() => boxOf(canvasWindow(page, "cell-0"))).toEqual(before.watchlist);
  await expect(landing(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect.poll(() => boxes(page)).toEqual(before);
});

test("자리 바꾸기 안내가 보일 때 Esc를 누르면 아무 창도 바뀌지 않는다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await holdHead(page, "watchlist", await grabPoint(windowHeaderById(page, "cell-0")));
  await expect(landing(page)).toContainText("자리 바꾸기");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(landing(page)).toHaveCount(0);
  expect(await boxes(page)).toEqual(before);
});

test("창을 빈 곳에 놓으면 그 빈 곳에 맞고 떠난 자리를 옆 창이 메우며 Ctrl+Z 한 번에 돌아온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, OPEN_RIGHT);
  const area = await boxOf(stage(page));
  const before = await boxes(page);
  await holdHead(page, "watchlist", await emptyRight(page));
  await expect(landing(page)).toContainText("빈자리에 맞추기");
  await expect(landing(page)).toContainText("Alt를 누르면 자유롭게 놓습니다");
  await screenshot(page, "fill");
  await page.mouse.up();
  await expect.poll(async () => { const { x, width } = await boxOf(canvasWindow(page, "watchlist")); return Math.round(x + width); }).toBe(Math.round(area.x + area.width));
  await settled(page);
  const after = await boxes(page);
  expect(after.watchlist.height).toBeCloseTo(area.height, 0);
  expect(after.watchlist.x - after["cell-1"].x - after["cell-1"].width).toBeCloseTo(8, 0);
  expect(after["cell-0"].height).toBeCloseTo(area.height, 0);
  expect(after["cell-1"]).toEqual(before["cell-1"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => boxes(page)).toEqual(before);
});

test("Alt를 누르고 빈 곳에 놓으면 크기가 그대로이고 떠난 자리도 그대로다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, OPEN_RIGHT);
  const before = await boxes(page);
  const to = await emptyRight(page);
  await page.keyboard.down("Alt");
  await holdHead(page, "watchlist", to);
  await expect(landing(page)).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const after = await boxes(page);
  expect(after.watchlist.x).toBeGreaterThan(before.watchlist.x + 300);
  expect([after.watchlist.width, after.watchlist.height]).toEqual([before.watchlist.width, before.watchlist.height]);
  expect(after["cell-0"]).toEqual(before["cell-0"]);
});

test("빈자리 안내가 보일 때 Esc를 누르면 아무 창도 바뀌지 않는다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, OPEN_RIGHT);
  const before = await boxes(page);
  await holdHead(page, "watchlist", await emptyRight(page));
  await expect(landing(page)).toContainText("빈자리에 맞추기");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(landing(page)).toHaveCount(0);
  expect(await boxes(page)).toEqual(before);
});

test("창을 닫으면 한 변이 꼭 맞는 옆 창이 자리를 메우고 알림의 되돌리기 한 번에 돌아온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, OPEN_RIGHT);
  const area = await boxOf(stage(page));
  const before = await boxes(page);
  await clickWindowAction(canvasWindow(page, "watchlist").getByRole("button", { name: "관심종목 닫기" }));
  await expect(canvasWindow(page, "watchlist")).toHaveCount(0);
  await expect.poll(async () => (await boxOf(canvasWindow(page, "cell-0"))).height).toBeCloseTo(area.height, 0);
  await undoLatestToast(page);
  await expect.poll(() => boxes(page)).toEqual(before);
});

test("꼭 맞는 옆 창이 없으면 창을 닫아도 다른 창은 그대로다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, NO_FLUSH);
  const before = await boxes(page);
  await clickWindowAction(canvasWindow(page, "cell-0").getByRole("button", { name: "차트 1 닫기" }));
  await expect(canvasWindow(page, "cell-0")).toHaveCount(0);
  expect(await boxOf(canvasWindow(page, "cell-1"))).toEqual(before["cell-1"]);
  expect(await boxOf(canvasWindow(page, "watchlist"))).toEqual(before.watchlist);
});

test("캔버스에서 크게 보면 모든 창이 겹치지 않고 화면 안에 남으며 다시 더블클릭하면 저장 배치 그대로 돌아온다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const area = await boxOf(stage(page));
  const before = await boxes(page);
  const stored = saved(scenario).canvas;
  await doubleClickHead(page, windowHeaderById(page, "watchlist"));
  await expect(canvasWindow(page, "watchlist")).toHaveAttribute("data-maximized", "");
  const large = await boxes(page);
  expect(large.watchlist.width * large.watchlist.height).toBeGreaterThan(before.watchlist.width * before.watchlist.height * 1.3);
  expect(large["cell-1"].height).toBeLessThan(before["cell-1"].height);
  expect(large["cell-0"].x).toBeLessThan(large.watchlist.x);
  expect(large["cell-1"].y).toBeLessThan(large.watchlist.y);
  await expectApartInside(Object.values(large), area);
  await expect(page.locator("[data-resize-handle]")).toHaveCount(0);
  await expect(layoutTrigger(page)).not.toHaveAttribute("data-layout-dirty");
  await screenshot(page, "enlarged-canvas");
  await doubleClickHead(page, windowHeaderById(page, "watchlist"));
  await expect.poll(() => boxes(page)).toEqual(before);
  await page.keyboard.press("Control+s");
  await expect(toasts(page).filter({ hasText: "바뀐 것이 없습니다" })).toBeVisible();
  expect(saved(scenario).canvas).toEqual(stored);
});

test("크게 본 채 작아진 다른 창의 머리를 더블클릭하면 그 창이 커지고 Esc를 누르면 새로 고침 뒤에도 같은 배치다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHARED_EDGE);
  const before = await boxes(page);
  await doubleClickHead(page, windowHeaderById(page, "watchlist"));
  const small = await boxOf(canvasWindow(page, "cell-1"));
  await doubleClickHead(page, windowHeaderById(page, "cell-1"));
  await expect(canvasWindow(page, "cell-1")).toHaveAttribute("data-maximized", "");
  await expect(canvasWindow(page, "watchlist")).not.toHaveAttribute("data-maximized");
  expect((await boxOf(canvasWindow(page, "cell-1"))).height).toBeGreaterThan(small.height);
  await page.keyboard.press("Escape");
  await expect.poll(() => boxes(page)).toEqual(before);
  await reloadChart(page);
  await expect.poll(() => boxes(page)).toEqual(before);
});

const PRESET_RATIOS = { "cell-0": rect(0, 0, 0.72, 1), "cell-1": rect(0.728, 0, 0.272, 0.495), watchlist: rect(0.728, 0.505, 0.272, 0.495) };

test.describe("1920×1080 화면의 기본 비율 배치", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("경계를 끌면 벌어진 틈 그대로 옆 창 둘이 함께 움직인다", async ({ page, scenario }) => {
    await openCanvas(page, scenario, PRESET_RATIOS);
    const before = await boxes(page);
    const gap = before["cell-1"].x - before["cell-0"].x - before["cell-0"].width;
    await holdEdge(page, "cell-0", -120);
    await page.mouse.up();
    const after = await boxes(page);
    for (const id of ["cell-1", "watchlist"] as const) {
      expect(after[id].x - after["cell-0"].x - after["cell-0"].width).toBeCloseTo(gap, 0);
      expect(after[id].width).toBeCloseTo(before[id].width + 120, 0);
    }
  });

  test("차트를 닫으면 옆 창 둘이 자리를 메운다", async ({ page, scenario }) => {
    await openCanvas(page, scenario, PRESET_RATIOS);
    const area = await boxOf(stage(page));
    await clickWindowAction(canvasWindow(page, "cell-0").getByRole("button", { name: "차트 1 닫기" }));
    await expect(canvasWindow(page, "cell-0")).toHaveCount(0);
    for (const id of ["cell-1", "watchlist"]) {
      await expect.poll(async () => (await boxOf(canvasWindow(page, id))).width).toBeCloseTo(area.width, 0);
    }
  });
});

const DOCK: DockPlacement = {
  root: {
    kind: "split",
    dir: "row",
    ratio: 0.55,
    first: { kind: "group", id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
    second: { kind: "group", id: "g2", tabs: [windowId("cell-1")], active: windowId("cell-1") },
  },
  floats: [{ id: "f1", tabs: [windowId("watchlist")], active: windowId("watchlist"), rect: rect(0.3, 0.3, 0.3, 0.45) }],
};

const dockFrames = (page: Page) => [page.locator('[data-dock-group="g1"]'), page.locator('[data-dock-group="g2"]'), page.locator('[data-dock-float="watchlist"]')] as const;
const dockBoxes = (page: Page) => Promise.all(dockFrames(page).map(boxOf));

async function openDock(page: Page, scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: WINDOWS, placement: { v: 1, dock: DOCK, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
}

const doubleClickDockHead = async (page: Page, frame: Locator) => {
  const at = await grabPoint(frame.locator(".dock-tabs, [data-window-header]"));
  await page.mouse.dblclick(at.x, at.y);
};

test("도킹에서 묶음을 크게 보면 다른 묶음과 띄운 창도 겹치지 않고 남으며 Esc로 저장 배치 그대로 돌아온다", async ({ page, scenario }) => {
  await openDock(page, scenario);
  const [, second] = dockFrames(page);
  const area = await boxOf(page.getByRole("main", { name: "작업 영역" }));
  const before = await dockBoxes(page);
  const stored = saved(scenario).dock;
  await doubleClickDockHead(page, second);
  await expect.poll(async () => (await boxOf(second)).width).toBeGreaterThan(before[1]!.width);
  const large = await dockBoxes(page);
  await expectApartInside(large, area);
  expect(large[0]!.x).toBeLessThan(large[1]!.x);
  await expect(cell(page, 1)).toBeVisible();
  await expect(cell(page, 2)).toBeVisible();
  await expect(page.locator("[data-dock-float] [data-resize-handle]")).toHaveCount(0);
  await expect(dockFrames(page)[2]).toHaveCSS("box-shadow", "none");
  await expect(layoutTrigger(page)).not.toHaveAttribute("data-layout-dirty");
  await screenshot(page, "enlarged-dock");
  await page.keyboard.press("Escape");
  await expect.poll(() => dockBoxes(page)).toEqual(before);
  await reloadChart(page);
  await expect.poll(() => dockBoxes(page)).toEqual(before);
  expect(saved(scenario).dock).toEqual(stored);
});

test("도킹에서 띄운 창의 머리를 더블클릭하면 그 창이 커지고 다시 더블클릭하면 돌아온다", async ({ page, scenario }) => {
  await openDock(page, scenario);
  const float = dockFrames(page)[2];
  const area = await boxOf(page.getByRole("main", { name: "작업 영역" }));
  const before = await dockBoxes(page);
  await doubleClickDockHead(page, float);
  await expect.poll(async () => (await boxOf(float)).height).toBeGreaterThan(before[2]!.height);
  await expectApartInside(await dockBoxes(page), area);
  await doubleClickDockHead(page, float);
  await expect.poll(() => dockBoxes(page)).toEqual(before);
});

for (const size of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
  for (const mode of ["canvas", "dock"] as const) {
    test(`${size.width}×${size.height} ${mode === "canvas" ? "캔버스" : "도킹"} 기본 배치에서 이미 큰 차트 창을 크게 보면 더 커진다`, async ({ page, scenario }) => {
      await page.setViewportSize(size);
      const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
      const windows: LayoutWindow[] = [{ ...WINDOWS[0]!, link: "a" }, { id: "watchlist", link: "a", kind: "watchlist" }, { id: "screener", link: "a", kind: "screener" }];
      scenario.documents.saveLayout({ ...layout, windows, placement: structuredClone(THREE_WINDOW_PLACEMENT), revision: layout.revision + 1 });
      scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: mode });
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      const frame = page.locator('[data-canvas-window="cell-0"], [data-dock-window="cell-0"]');
      const extent = async () => { const box = await boxOf(frame); return box.width * box.height; };
      const before = await extent();
      const at = await grabPoint(frame.locator(".dock-tabs, [data-window-header]").first());
      await page.mouse.dblclick(at.x, at.y);
      await expect.poll(extent).toBeGreaterThan(before * 1.05);
      await page.keyboard.press("Escape");
      await expect.poll(extent).toBeCloseTo(before, 0);
    });
  }
}

const SHORT_SHARED = { "cell-0": rect(0, 0, 0.5, 0.364), "cell-1": rect(0, 0.374, 0.5, 0.626), watchlist: rect(0.5 + GX, 0.357, 0.5 - GX, 0.643) };

test("경계를 몇 픽셀만 함께 쓰는 창도 같이 움직여 겹치지 않는다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, SHORT_SHARED);
  const before = await boxes(page);
  const shared = before["cell-0"].y + before["cell-0"].height - before.watchlist.y;
  expect(shared).toBeGreaterThan(1);
  expect(shared).toBeLessThan(8);
  await holdEdge(page, "cell-1", -150);
  await page.mouse.up();
  const after = await boxes(page);
  expect(after["cell-1"].width).toBeCloseTo(before["cell-1"].width - 150, 0);
  expect(overlapping(after["cell-0"], after.watchlist)).toBe(false);
});
