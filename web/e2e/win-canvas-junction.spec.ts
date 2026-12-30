import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Rect } from "../src/layout/placement";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const GX = 0.006;
const GY = 0.01;
const LEFT = 0.5 - GX / 2;
const TOP = 0.5 - GY / 2;
const IDS = ["cell-0", "cell-1", "cell-2", "watchlist"] as const;
const FOUR: Record<string, Rect> = {
  "cell-0": { x: 0, y: 0, w: LEFT, h: TOP },
  "cell-1": { x: 0.5 + GX / 2, y: 0, w: LEFT, h: TOP },
  "cell-2": { x: 0, y: 0.5 + GY / 2, w: LEFT, h: TOP },
  watchlist: { x: 0.5 + GX / 2, y: 0.5 + GY / 2, w: LEFT, h: TOP },
};
const TEE: Record<string, Rect> = { "cell-0": { x: 0, y: 0, w: LEFT, h: 1 }, "cell-1": FOUR["cell-1"]!, watchlist: FOUR.watchlist! };

const junction = (page: Page) => page.locator("[data-canvas-junction]");
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, scenario: Scenario, rects: Record<string, Rect>) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = IDS.filter((id) => rects[id]).map((id) =>
    id === "watchlist" ? { id, link: null, kind: "watchlist" } : { id, link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(junction(page)).toHaveCount(1);
}

const boxes = async (page: Page, rects: Record<string, Rect>) =>
  Object.fromEntries(await Promise.all(Object.keys(rects).map(async (id) => [id, await boxOf(canvasWindow(page, id))] as const)));

async function centreOf(page: Page) {
  const box = await boxOf(junction(page));
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function hold(page: Page, dx: number, dy: number) {
  const from = await centreOf(page);
  await page.mouse.move(from.x - 2, from.y - 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 2 + dx, from.y - 2 + dy, { steps: 8 });
}

const cornerBars = (page: Page) => page.locator(".corner-bars[data-shown] path").evaluateAll((all) => all.map((bar) => (bar as SVGElement).dataset.cornerBar).sort());
const parts = async (page: Page, rects: Record<string, Rect>) =>
  Object.fromEntries(await Promise.all(Object.keys(rects).map(async (id) => [id, await canvasWindow(page, id).getAttribute("data-resize-part")] as const)));
const all = (rects: Record<string, Rect>, part: string | null) => Object.fromEntries(Object.keys(rects).map((id) => [id, part]));

test("네 창의 공통 모서리에 머물면 창마다 꺾인 줄이 서고 끌면 넷이 함께 바뀌며 Ctrl+Z 한 번에 돌아온다", async ({ page, scenario }, info) => {
  await open(page, scenario, FOUR);
  const before = await boxes(page, FOUR);
  const gap = before["cell-1"]!.x - before["cell-0"]!.x - before["cell-0"]!.width;
  const from = await centreOf(page);
  expect(await cornerBars(page)).toEqual([]);
  await page.mouse.move(from.x, from.y);
  await expect.poll(() => cornerBars(page)).toEqual([...IDS]);
  expect(await parts(page, FOUR)).toEqual(all(FOUR, null));
  await expect(page.locator(".corner-bars")).toHaveCSS("opacity", "0.6");
  await expect(junction(page)).toHaveCSS("cursor", "move");
  await page.screenshot({ path: info.outputPath("hover.png") });
  await hold(page, -120, 60);
  await expect.poll(async () => Math.round((await centreOf(page)).x - from.x)).toBe(-120);
  expect(await cornerBars(page)).toEqual([...IDS]);
  expect(await parts(page, FOUR)).toEqual(all(FOUR, "together"));
  await page.screenshot({ path: info.outputPath("drag.png") });
  await page.mouse.up();
  await expect.poll(() => parts(page, FOUR)).toEqual(all(FOUR, null));
  const after = await boxes(page, FOUR);
  expect(after["cell-0"]!.width).toBeCloseTo(before["cell-0"]!.width - 120, 0);
  expect(after["cell-0"]!.height).toBeCloseTo(before["cell-0"]!.height + 60, 0);
  expect(after["cell-1"]!.x - after["cell-0"]!.x - after["cell-0"]!.width).toBeCloseTo(gap, 0);
  expect(after.watchlist!.x).toBeCloseTo(after["cell-1"]!.x, 0);
  expect(after.watchlist!.y).toBeCloseTo(after["cell-2"]!.y, 0);
  expect(after["cell-2"]!.width).toBeCloseTo(after["cell-0"]!.width, 0);
  await page.keyboard.press("Control+z");
  await expect.poll(() => boxes(page, FOUR)).toEqual(before);
});

test("만나는 자리에서 조금 벗어나 창 모서리를 잡아도 같은 줄이 서고 넷이 함께 바뀐다", async ({ page, scenario }) => {
  await open(page, scenario, FOUR);
  const before = await boxes(page, FOUR);
  const from = await centreOf(page);
  const at = { x: from.x - 7, y: from.y - 14 };
  await page.mouse.move(at.x, at.y);
  await expect(canvasWindow(page, "cell-0").locator('[data-resize-handle="se"]:hover')).toHaveCount(1);
  await expect.poll(() => cornerBars(page)).toEqual([...IDS]);
  await expect(page.locator("[data-flowing-light]")).toHaveCount(0);
  await page.mouse.down();
  await page.mouse.move(at.x - 60, at.y - 40, { steps: 6 });
  await expect.poll(() => parts(page, FOUR)).toEqual(all(FOUR, "together"));
  await expect.poll(async () => (await boxOf(canvasWindow(page, "watchlist"))).x).toBeCloseTo(before.watchlist!.x - 60, 0);
  await page.mouse.up();
});

test("공통 모서리를 끄는 도중 Alt를 누르면 한 창만 바뀌고 떼면 다시 넷이 따라온다", async ({ page, scenario }) => {
  await open(page, scenario, FOUR);
  const before = await boxes(page, FOUR);
  await hold(page, -80, -40);
  await expect.poll(async () => (await boxOf(canvasWindow(page, "watchlist"))).x).toBeCloseTo(before.watchlist!.x - 80, 0);
  await page.keyboard.down("Alt");
  await expect.poll(() => cornerBars(page)).toEqual(["cell-0"]);
  expect(await parts(page, FOUR)).toEqual({ ...all(FOUR, "aside"), "cell-0": "raised" });
  const alone = await boxes(page, FOUR);
  for (const id of ["cell-1", "cell-2", "watchlist"]) expect(alone[id]).toEqual(before[id]);
  expect(alone["cell-0"]!.width).toBeLessThan(before["cell-0"]!.width - 60);
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await boxOf(canvasWindow(page, "watchlist"))).x).toBeCloseTo(before.watchlist!.x - 80, 0);
  await page.mouse.up();
});

test("세 창이 T자로 만나는 모서리도 함께 바뀌고 Esc를 누르면 그대로다", async ({ page, scenario }) => {
  await open(page, scenario, TEE);
  const before = await boxes(page, TEE);
  await hold(page, 60, 50);
  await expect.poll(() => cornerBars(page)).toEqual(["cell-0", "cell-1", "watchlist"]);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await boxes(page, TEE)).toEqual(before);
  await hold(page, 60, 50);
  await page.mouse.up();
  const after = await boxes(page, TEE);
  expect(after["cell-0"]!.width).toBeCloseTo(before["cell-0"]!.width + 60, 0);
  expect(after["cell-0"]!.height).toBeCloseTo(before["cell-0"]!.height, 0);
  expect(after["cell-1"]!.height).toBeCloseTo(before["cell-1"]!.height + 50, 0);
  expect(after.watchlist!.y).toBeCloseTo(before.watchlist!.y + 50, 0);
});
