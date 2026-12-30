import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { windowId } from "../src/layout/kinds";
import type { Rect } from "../src/layout/placement";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const WINDOWS: LayoutWindow[] = [
  { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "watchlist", link: null, kind: "watchlist" },
];
const IDS = ["cell-0", "cell-1", "watchlist"] as const;
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const RECTS = { "cell-0": rect(0, 0, 0.5, 1), "cell-1": rect(0.509, 0, 0.491, 0.495), watchlist: rect(0.509, 0.505, 0.491, 0.495) };

const bars = (page: Page) => page.locator(".edge-bars");
const barCenters = (page: Page) => page.locator(".edge-bars > i").evaluateAll((all) => all.map((bar) => { const box = bar.getBoundingClientRect(); return Math.round(box.x + box.width / 2); }));
const parts = (page: Page) =>
  Promise.all(IDS.map((id) => canvasWindow(page, id).getAttribute("data-resize-part")));

async function boxes(page: Page) {
  const all = await Promise.all(IDS.map(async (id) => [id, (await canvasWindow(page, id).boundingBox())!] as const));
  return Object.fromEntries(all) as Record<(typeof IDS)[number], { x: number; y: number; width: number; height: number }>;
}

async function openCanvas(page: Page, scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: WINDOWS, placement: { v: 1, dock: null, canvas: { rects: RECTS, order: IDS.map(windowId) } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const before = await boxes(page);
  return { before, edge: before["cell-0"].x + before["cell-0"].width, y: before["cell-0"].y + 200 };
}

test("경계를 지나가기만 하면 조용하고, 잠깐 머물면 바뀔 창에 줄이 먼저 뜨며, 창은 누를 때 바뀐다", async ({ page, scenario }) => {
  const { before, edge, y } = await openCanvas(page, scenario);
  const handle = canvasWindow(page, "cell-0").locator('[data-resize-handle="e"]');
  const still = [null, null, null];
  await bars(page).evaluate((element) => {
    new MutationObserver(() => { if (element.hasAttribute("data-edge-bars")) element.dataset.seen = ""; }).observe(element, { attributes: true, attributeFilter: ["data-edge-bars"] });
  });
  await page.mouse.move(edge - 200, y);
  await page.mouse.move(edge + 3, y);
  await page.mouse.move(edge + 200, y);
  await fixedWait(page, 400, "머무는 시간 200ms를 넘겨도 줄이 뜨지 않는지 본다");
  await expect(bars(page)).not.toHaveAttribute("data-seen");

  await page.mouse.move(edge + 3, y);
  await expect(handle).toHaveCSS("cursor", "col-resize");
  await expect(bars(page)).toHaveAttribute("data-edge-bars", "shared");
  await expect.poll(() => barCenters(page)).toEqual([Math.round(edge - 1), Math.round(before["cell-1"].x + 1)]);
  await expect(bars(page)).toHaveCSS("opacity", "0.6");
  expect(await parts(page)).toEqual(still);
  await page.mouse.down();
  await expect.poll(() => parts(page)).toEqual(["together", "together", "together"]);
  await expect(bars(page)).toHaveCSS("opacity", "0.9");
  await page.mouse.up();
  await expect.poll(() => parts(page)).toEqual(still);

  await page.mouse.move(edge - 8, y);
  await expect(handle).toHaveCSS("cursor", "ew-resize");
  await expect(bars(page)).toHaveAttribute("data-edge-bars", "window");
  await expect.poll(() => barCenters(page)).toEqual([Math.round(edge - 1), Math.round(edge - 1)]);
  expect(await parts(page)).toEqual(still);
  await page.mouse.down();
  await expect.poll(() => parts(page)).toEqual(["raised", "aside", "aside"]);
  await page.mouse.up();
  await page.mouse.move(edge - 200, y);
  await expect(bars(page)).toHaveCSS("opacity", "0");
  await expect(canvasWindow(page, "cell-0")).toHaveCSS("translate", "none");
  expect(await boxes(page)).toEqual(before);
});

test("8px보다 넓은 틈도 어디를 가리키든 함께 바뀌는 자리다", async ({ page, scenario }) => {
  const { before, edge, y } = await openCanvas(page, scenario);
  const gap = before["cell-1"].x - edge;
  expect(gap).toBeGreaterThan(10);
  const missed = await page.evaluate(([from, width, at]) =>
    Array.from({ length: Math.floor(width!) }, (_, step) => step + 0.5).filter((step) => !document.elementFromPoint(from! + step, at!)?.hasAttribute("data-resize-handle")), [edge, gap, y]);
  expect(missed).toEqual([]);
  await page.mouse.move(edge + gap / 2, y);
  await page.mouse.down();
  await expect(bars(page)).toHaveAttribute("data-edge-bars", "shared");
  await page.mouse.up();
});

test("안쪽 가장자리를 끌면 그 창만 바뀌고, 옆 창에 다시 붙인 뒤 틈을 끌면 함께 바뀐다", async ({ page, scenario }) => {
  const { before, edge, y } = await openCanvas(page, scenario);
  await page.mouse.move(edge - 5, y);
  await page.mouse.down();
  await page.mouse.move(edge - 105, y, { steps: 6 });
  await expect(page.locator("html")).toHaveAttribute("data-canvas-cursor", "ew-resize");
  await expect(bars(page)).toHaveAttribute("data-edge-bars", "window");
  expect(await parts(page)).toEqual(["raised", "aside", "aside"]);
  await page.mouse.up();
  expect(await parts(page)).toEqual([null, null, null]);
  await expect(canvasWindow(page, "cell-0")).toHaveCSS("translate", "none");
  const apart = await boxes(page);
  expect(apart["cell-0"].width).toBeCloseTo(before["cell-0"].width - 100, 0);
  expect(apart["cell-1"]).toEqual(before["cell-1"]);
  expect(apart.watchlist).toEqual(before.watchlist);

  await page.mouse.move(edge - 105, y);
  await page.mouse.down();
  await page.mouse.move(edge - 7, y, { steps: 6 });
  await expect(page.locator("[data-edge-join=x]")).toHaveCount(1);
  await page.mouse.up();
  await expect(canvasWindow(page, "cell-0")).toHaveCSS("translate", "none");
  const joined = await boxes(page);
  const right = joined["cell-0"].x + joined["cell-0"].width;
  expect(joined["cell-1"].x - right).toBeCloseTo(8, 0);

  await page.mouse.move(right + 3, y);
  await page.mouse.down();
  await page.mouse.move(right - 77, y, { steps: 6 });
  await expect(page.locator("html")).toHaveAttribute("data-canvas-cursor", "col-resize");
  expect(await parts(page)).toEqual(["together", "together", "together"]);
  await page.mouse.up();
  const together = await boxes(page);
  expect(together["cell-0"].width).toBeCloseTo(joined["cell-0"].width - 80, 0);
  for (const id of ["cell-1", "watchlist"] as const) expect(together[id].x).toBeCloseTo(joined[id].x - 80, 0);
});

test("관심종목의 스크롤 막대 손잡이 위에서는 창 크기 대신 스크롤이 먼저다", async ({ page, scenario }) => {
  await openCanvas(page, scenario);
  const frame = canvasWindow(page, "watchlist");
  const probe = await frame.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const thumb = document.createElement("div");
    thumb.dataset.overlayScrollbar = "";
    thumb.dataset.testid = "probe-thumb";
    Object.assign(thumb.style, { position: "absolute", right: "0", top: "80px", width: "8px", height: "60px", zIndex: "5" });
    element.querySelector(".window-surface")!.append(thumb);
    return { x: box.right - 5, y: box.top + 110, below: box.top + 170 };
  });
  const under = (y: number) => page.evaluate(([x, at]) => {
    const element = document.elementFromPoint(x!, at!) as HTMLElement | null;
    return element?.dataset.testid ?? element?.dataset.resizeHandle ?? null;
  }, [probe.x, y]);
  await page.mouse.move(probe.x, probe.below);
  expect(await under(probe.below)).toBe("e");
  await page.mouse.move(probe.x, probe.y);
  await expect.poll(() => under(probe.y)).toBe("probe-thumb");
  await page.mouse.move(probe.x, probe.below);
  await expect.poll(() => under(probe.below)).toBe("e");
});

test("창 가장자리에 붙은 단추는 창 크기보다 먼저 눌리고, 벗어나면 다시 가장자리를 잡는다", async ({ page, scenario }) => {
  await openCanvas(page, scenario);
  const frame = canvasWindow(page, "watchlist");
  const probe = await frame.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const button = document.createElement("button");
    button.onclick = () => { button.dataset.pressed = ""; };
    button.dataset.testid = "probe-button";
    Object.assign(button.style, { position: "absolute", left: "60px", bottom: "0", width: "60px", height: "24px", zIndex: "5" });
    element.querySelector(".window-surface")!.append(button);
    return { x: box.left + 90, y: box.bottom - 5, beside: box.left + 200 };
  });
  const handle = frame.locator('[data-resize-handle="s"]');
  await page.mouse.move(probe.beside, probe.y);
  await expect(handle.and(page.locator(":hover"))).toHaveCount(1);
  await page.mouse.move(probe.x, probe.y);
  await page.mouse.click(probe.x, probe.y);
  await expect(page.getByTestId("probe-button")).toHaveAttribute("data-pressed", "");
  await expect(bars(page)).not.toHaveAttribute("data-edge-bars");
  await page.mouse.move(probe.beside, probe.y);
  await page.mouse.move(probe.beside + 1, probe.y);
  await expect(handle.and(page.locator(":hover"))).toHaveCount(1);
});

test("동작 줄이기에서는 두 줄이 제자리에 바로 뜨고 바로 사라진다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { before, edge, y } = await openCanvas(page, scenario);
  await page.mouse.move(edge + 3, y);
  await page.mouse.down();
  await expect(bars(page)).toHaveAttribute("data-edge-bars", "shared");
  await expect(bars(page)).toHaveCSS("opacity", "0.9");
  expect(await barCenters(page)).toEqual([Math.round(edge - 1), Math.round(before["cell-1"].x + 1)]);
  await page.mouse.up();
  await expect(bars(page)).not.toHaveAttribute("data-edge-bars");
  await expect(bars(page)).toHaveCSS("opacity", "0");
});
