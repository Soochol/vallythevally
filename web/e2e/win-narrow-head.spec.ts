import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Screen } from "../src/api/generated/Screen";
import { serveEmptyTrades } from "./fixtures/empty-trades";
import { clickHead, dragHeadTo, grabPoint } from "./window-grab";
import { canvasWindow, DEFAULT_LAYOUT_ID, expect, openChart, pollSaved, saveLayout, type Scenario, test, windowHeaderById } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SCREEN: Screen = { id: "seeded", name: "4d 거래량 캔들 돌파", markets: [], exclude: ["etf"], conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }] };
const CODE = "005930";
const SIDE_WINDOWS: readonly LayoutWindow[] = [
  { id: "watchlist", link: null, kind: "watchlist" },
  { id: "screener", link: null, kind: "screener" },
  { id: "trades", link: null, kind: "trades", symbol: CODE },
  { id: "program", link: null, kind: "program", symbol: CODE },
  { id: "book", link: null, kind: "book", symbol: CODE },
  { id: "order", link: null, kind: "order", venue: "krx", symbol: CODE },
  { id: "normal_order", link: null, kind: "normal_order" },
  { id: "themes", link: null, kind: "themes" },
  { id: "whale", link: null, kind: "whale" },
  { id: "similar", link: null, kind: "similar" },
  { id: "investors", link: null, kind: "investors" },
  { id: "news", link: null, kind: "news" },
  { id: "index_intraday", link: null, kind: "index_intraday" },
  { id: "tape_matrix", link: null, kind: "tape_matrix" },
  { id: "ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: false, preferred: false }, excludeManaged: false } },
];

function seed(scenario: Scenario, side: readonly LayoutWindow[], width: number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = layout.windows.find((window) => window.kind === "chart")!;
  const rects = Object.fromEntries([
    [chart.id, { x: 0, y: 0, w: 0.3, h: 0.4 }],
    ...side.map((window, index) => [window.id, { x: 0.4 + index * 0.3, y: 0.05, w: width / 1440, h: 0.75 }]),
  ]);
  scenario.documents.saveLayout({ ...layout, windows: [chart, ...side], placement: { v: 1, dock: null, canvas: { rects, order: [chart.id, ...side.map((window) => window.id)] } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
}

const nameButton = (page: Page, id: string) => windowHeaderById(page, id).locator("[data-window-grab]");

for (const id of ["watchlist", "screener"]) {
  test(`${id} 창은 목록 이름을 끌면 메뉴 없이 옮겨지고 누르면 목록 메뉴가 열린다`, async ({ page, scenario }) => {
    seed(scenario, SIDE_WINDOWS.slice(0, 2), 320);
    await openChart(page);
    const name = nameButton(page, id);
    const box = (await name.boundingBox())!;
    const before = (await canvasWindow(page, id).boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const savedRect = () => scenario.documents.layout(DEFAULT_LAYOUT_ID).placement as { canvas: { rects: Record<string, { y: number }> } };
    const savedY = savedRect().canvas.rects[id]!.y;
    await page.keyboard.down("Alt");
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 60, start.y + 50, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await expect(page.locator("html")).not.toHaveClass(/canvas-gesturing/);
    const after = (await canvasWindow(page, id).boundingBox())!;
    expect(Math.abs(after.x - before.x + 60)).toBeLessThanOrEqual(12);
    expect(Math.abs(after.y - before.y - 50)).toBeLessThanOrEqual(12);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await saveLayout(page);
    await pollSaved(() => savedRect().canvas.rects[id]!.y).not.toBe(savedY);

    await name.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await name.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Shift");
    await expect(name).toBeFocused();
    await expect(name).toHaveCSS("outline-style", "none");
  });
}

for (const id of ["trades", "order", "chart"]) {
  test(`${id} 창은 종목명을 끌면 옮겨지고 누르면 종목 목록이 열린다`, async ({ page, scenario }) => {
    seed(scenario, SIDE_WINDOWS.filter((window) => window.id === id), 320);
    serveEmptyTrades(scenario);
    await openChart(page);
    const target = id === "chart" ? scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((window) => window.kind === "chart")!.id : id;
    const name = windowHeaderById(page, target).locator("[data-inline-symbol-trigger]");
    await expect(name).toHaveCSS("cursor", "grab");
    const box = (await name.boundingBox())!;
    const before = (await canvasWindow(page, target).boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.keyboard.down("Alt");
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 50, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await expect(page.locator("html")).not.toHaveClass(/canvas-gesturing/);
    const after = (await canvasWindow(page, target).boundingBox())!;
    expect(Math.abs(after.x - before.x - 60)).toBeLessThanOrEqual(12);
    expect(Math.abs(after.y - before.y - 50)).toBeLessThanOrEqual(12);
    await expect(page.getByTestId("inline-symbol-popover")).toHaveCount(0);

    await name.click();
    await expect(page.getByTestId("inline-symbol-popover")).toBeVisible();
  });
}

for (const window of SIDE_WINDOWS) {
  test(`좁은 ${window.kind} 창은 머리를 가리킬 때만 단추가 나타나고 이름과 값이 움직이지 않는다`, async ({ page, scenario }, info) => {
    seed(scenario, [window], 320);
    serveEmptyTrades(scenario);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, { body: { symbol: CODE, date: "2026-11-09", points: [], truncated: false } });
    scenario.on("/api/kiwoom-themes", () => ({ status: 503, body: { error: "unavailable", message: "준비 중" } }));
    await openChart(page);
    const frame = canvasWindow(page, window.id);
    const head = windowHeaderById(page, window.id);
    const pin = head.getByRole("button", { name: /항상 위$/ });
    const controls = [pin, head.getByRole("button", { name: /크게 보기$/ }), head.getByRole("button", { name: /닫기$/ })];
    await page.mouse.move(300, 700);
    await expect(pin).toHaveCSS("opacity", "0");
    const words = () => head.evaluate((element) => {
      const left = element.getBoundingClientRect().left;
      return [...element.querySelectorAll(".window-symbol, .window-title, .window-kind, .window-symbol-tags, .window-head-state, [data-head-slot=title] > *, [data-head-slot=info] > *")].map((word) => {
        const box = word.getBoundingClientRect();
        return [Math.round(box.left - left), Math.round(box.width)];
      });
    });
    const resting = await words();
    await frame.hover({ position: { x: 150, y: 200 } });
    await expect(pin).toHaveCSS("opacity", "0");
    expect(await words()).toEqual(resting);
    await head.hover({ position: { x: 12, y: 36 } });
    for (const control of controls) await expect(control).toHaveCSS("opacity", "1");
    expect(await words()).toEqual(resting);
    await info.attach("head", { body: await head.screenshot({ path: info.outputPath("head.png") }), contentType: "image/png" });
    const layout = await head.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const shown = [...element.querySelectorAll(".window-actions button")].filter((button) => button.checkVisibility()).map((button) => ({ name: button.getAttribute("aria-label") ?? button.textContent, box: button.getBoundingClientRect() })).filter(({ box }) => box.width > 0);
      const overlaps = shown.flatMap((first, index) => shown.slice(index + 1).filter((second) => Math.min(first.box.right, second.box.right) - Math.max(first.box.left, second.box.left) > 1).map((second) => `${first.name} / ${second.name}`));
      return { outside: shown.filter(({ box }) => box.right > bounds.right + 1 || box.left < bounds.left - 1).map(({ name }) => name), overlaps };
    });
    expect(layout).toEqual({ outside: [], overlaps: [] });
    await pin.click();
    await expect(frame).toHaveAttribute("data-always-on-top", "");
  });
}

test("창 머리는 마우스로 누르거나 끈 뒤 키를 눌러도 초점 테두리가 없다", async ({ page, scenario }) => {
  seed(scenario, SIDE_WINDOWS.slice(1, 2), 420);
  await openChart(page);
  const head = windowHeaderById(page, "screener");
  const focusLook = () => page.evaluate(() => {
    const style = getComputedStyle(document.activeElement!);
    return { outline: style.outlineStyle, ring: style.boxShadow.includes("inset") };
  });
  const bare = { outline: "none", ring: false };
  await clickHead(page, head);
  await expect(head).toBeFocused();
  expect(await focusLook()).toEqual(bare);
  const from = await grabPoint(head);
  await dragHeadTo(page, head, { x: from.x - 40, y: from.y + 30 });
  await page.keyboard.press("Shift");
  await expect(head).toBeFocused();
  expect(await focusLook()).toEqual(bare);
  for (const key of ["Tab", "Tab", "Shift+Tab", "ArrowRight"]) {
    await page.keyboard.press(key);
    expect(await focusLook(), key).toEqual(bare);
  }
});
