import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TapeMatrixGrid } from "../src/api/generated/TapeMatrixGrid";
import type { DockNode } from "../src/layout/placement";
import { undoLatestToast } from "./fixtures/toasts";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, firstChart, fixedWait, pollSaved, test, type Scenario, saveLayout, expectMenuOpened } from "./harness";
import { BASE, pinQuote, snapshot } from "./order-window";
import { ALL_DENSITIES, applyDensity } from "./window-probes";
import { addWindow } from "./workspace-overview";

const CODES = ["005930", "000660", "086520", "005935", "035420", "035720"] as const;
const TAPE_ID = "tape_matrix";

type Rect = { x: number; y: number; w: number; h: number };

function stubBooks(scenario: Scenario) {
  for (const code of CODES) {
    scenario.reply(`/api/symbols/${code}/order-book`, { body: snapshot(BASE) });
    scenario.reply(`/api/symbols/${code}/trades`, { body: { symbol: code, venue: "combined", trades: [] } });
    scenario.reply(`/api/symbols/${code}/fundamentals`, { body: { symbol: code, marketCap: null, per: null, pbr: null, eps: null, bps: null, shares: null } });
  }
}

interface TapeSeed {
  readonly grid?: TapeMatrixGrid;
  readonly rect?: Rect;
  readonly link?: "a" | null;
  readonly withWatchlist?: boolean;
}

function seedTape(scenario: Scenario, seed: TapeSeed = {}) {
  stubBooks(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(layout);
  const windows: LayoutWindow[] = [
    { ...baseChart, id: "chart-a", link: "a", symbol: "005930" },
    { id: "book-a", link: "a", kind: "book" },
    { id: TAPE_ID, link: seed.link ?? null, kind: "tape_matrix", ...(seed.grid ? { grid: seed.grid } : {}) },
    ...(seed.withWatchlist ? [{ id: "watchlist", link: "a" as const, kind: "watchlist" as const }] : []),
  ];
  const rects: Record<string, Rect> = {
    "chart-a": { x: 0, y: 0, w: 0.2, h: 0.5 },
    "book-a": { x: 0, y: 0.52, w: 0.2, h: 0.44 },
    [TAPE_ID]: seed.rect ?? { x: 0.22, y: 0, w: 0.77, h: 0.96 },
  };
  if (seed.withWatchlist) rects.watchlist = { x: 0, y: 0, w: 0.2, h: 0.5 };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } },
  });
}

const tapeWindow = (page: Page) => page.getByTestId("tape-matrix-window");
const cells = (page: Page) => tapeWindow(page).locator("[data-tape-cell]");
const cellAt = (page: Page, index: number) => tapeWindow(page).getByTestId(`tape-cell-${index}`);
const codesOf = (page: Page) => cells(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-code")));
const watchRow = (page: Page, code: string) => page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"]`);
const savedGrid = (scenario: Scenario) => () => {
  const win = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.id === TAPE_ID);
  return win?.kind === "tape_matrix" ? win.grid : undefined;
};
const savedCells = (scenario: Scenario) => () => savedGrid(scenario)()?.cells ?? [];

async function pickArray(page: Page, cols: number, rows: number) {
  await page.getByTestId("tape-array-btn").click();
  await page.getByTestId(`tape-array-${cols}x${rows}`).click();
}

async function sizeWindow(page: Page, width: number, height: number) {
  await tapeWindow(page).evaluate((el, size) => {
    const target = el.closest<HTMLElement>("[data-canvas-window]")!;
    target.style.width = `${size.width}px`;
    target.style.height = `${size.height}px`;
  }, { width, height });
}

test("새 호가 미니 그리드 창은 빈 호가창 2×2로 열리고 단수·열 수·그룹·종목 추가·편집 단추가 없다", async ({ page, scenario }) => {
  stubBooks(scenario);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/chart");
  await addWindow(page, "호가 미니 그리드");

  const win = tapeWindow(page);
  await expect(win).toBeVisible();
  await expect(cells(page)).toHaveCount(4);
  await expect(win.locator('[data-tape-cell][data-state="empty"]')).toHaveCount(4);
  await expect(page.getByTestId("tape-array-btn")).toContainText("2 × 2");
  await expect(win.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "2");
  await expect(win.getByTestId("tape-matrix-grid")).toHaveAttribute("data-rows", "2");
  await expect(cellAt(page, 2)).toContainText("3번");
  await expect.poll(() => overflowOf(page)).toEqual({ x: 0, y: 0 });

  for (const name of ["맞춤", "5단", "10단", "관심그룹", "+ 종목", "카드 편집"]) {
    await expect(win.getByRole("button", { name, exact: false })).toHaveCount(0);
  }
  for (const testId of ["tape-add-btn", "tape-group-btn", "tape-edit-btn", "tape-add-popover", "tape-group-popover"]) {
    await expect(page.getByTestId(testId)).toHaveCount(0);
  }
});

test("배열 선택판에서 2×2·3×2·10×5를 고르면 칸 수가 바뀌고 창 너비를 바꿔도 배열은 그대로다", async ({ page, scenario }) => {
  seedTape(scenario);
  await page.goto("/chart");
  await expect(cells(page)).toHaveCount(4);

  await pickArray(page, 3, 2);
  await expect(cells(page)).toHaveCount(6);
  await expect(page.getByTestId("tape-array-btn")).toContainText("3 × 2");
  await saveLayout(page);
  await expect.poll(async () => (await savedGrid(scenario)())?.cols).toBe(3);

  await pickArray(page, 10, 5);
  await expect(cells(page)).toHaveCount(50);
  await expect(tapeWindow(page).getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "10");
  await expect(tapeWindow(page).getByTestId("tape-matrix-grid")).toHaveAttribute("data-rows", "5");

  await pickArray(page, 2, 2);
  await expect(cells(page)).toHaveCount(4);

  await sizeWindow(page, 420, 520);
  await expect(cells(page)).toHaveCount(4);
  await sizeWindow(page, 1100, 700);
  await expect(cells(page)).toHaveCount(4);
});

test("배열 선택판은 가리킨 배열을 미리 보이고 방향키로 옮기고 Enter로 고른다", async ({ page, scenario }) => {
  seedTape(scenario);
  await page.goto("/chart");
  await page.getByTestId("tape-array-btn").click();
  const picker = page.getByRole("dialog", { name: "배열 고르기" });
  await expect(picker.getByTestId("tape-array-caption")).toHaveText("2 × 2 · 4칸");
  await picker.getByTestId("tape-array-4x3").hover();
  await expect(picker.getByTestId("tape-array-caption")).toHaveText("4 × 3 · 12칸");
  await expect(picker.getByTestId("tape-array-note")).not.toBeEmpty();
  await expect(cells(page)).toHaveCount(4);

  await picker.getByTestId("tape-array-2x2").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(picker.getByTestId("tape-array-caption")).toHaveText("3 × 3 · 9칸");
  await page.keyboard.press("Enter");
  await expect(cells(page)).toHaveCount(9);
});

test("높은 창과 낮은 창 모두에서 종목이 든 칸은 매도 10단 매수 10단 20줄이고 줄 높이는 14~22px이다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] }, rect: { x: 0.22, y: 0, w: 0.77, h: 0.96 } });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/chart");
  const first = cellAt(page, 0);
  const grid = tapeWindow(page).getByTestId("tape-matrix-grid");
  await expect(first.locator(".tm-lvl").first()).toBeVisible();
  await expect(first.locator(".tm-lvl")).toHaveCount(20);
  await expect(cellAt(page, 1).locator(".tm-lvl")).toHaveCount(20);
  const tallHeight = Number(await grid.getAttribute("data-row-height"));
  expect(tallHeight).toBeGreaterThan(14);
  expect(tallHeight).toBeLessThanOrEqual(22);
  await expect.poll(async () => Math.round((await first.locator(".tm-lvl").first().boundingBox())!.height)).toBe(tallHeight);

  await page.setViewportSize({ width: 1400, height: 420 });
  await expect(grid).toHaveAttribute("data-row-height", "14");
  await expect(first.locator(".tm-lvl")).toHaveCount(20);
  await expect(cellAt(page, 1).locator(".tm-lvl")).toHaveCount(20);
  await expect.poll(async () => Math.round((await first.locator(".tm-lvl").first().boundingBox())!.height)).toBe(14);
});

test("낮은 창에서 칸이 모자라면 몸통이 세로로 스크롤되고 칸은 줄지 않는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 3, cells: [{ symbol: "005930" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 460 });
  await expect(cells(page)).toHaveCount(9);
  const scroller = tapeWindow(page).getByTestId("tape-matrix-body");
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

test("관심종목을 빈 칸과 찬 칸에 끌어 놓으면 그 칸만 바뀌고 되돌리기로 복구되며 같은 종목을 여러 칸에 둘 수 있다", async ({ page, scenario }) => {
  seedTape(scenario, { withWatchlist: true, grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }] } });
  scenario.documents.saveWatchlists({ revision: scenario.documents.watchlists().revision + 1, lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }] });
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");

  await watchRow(page, "086520").dragTo(cellAt(page, 3));
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, null, { symbol: "086520" }]);
  await expect(cellAt(page, 3)).toHaveAttribute("data-state", "filled");
  await expect(cellAt(page, 1)).toHaveAttribute("data-state", "empty");

  await watchRow(page, "005935").dragTo(cellAt(page, 0));
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005935" }, null, null, { symbol: "086520" }]);
  await undoLatestToast(page);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, null, { symbol: "086520" }]);

  await watchRow(page, "005930").dragTo(cellAt(page, 1));
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "005930" }, null, { symbol: "086520" }]);
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");
  await expect(cellAt(page, 1)).toHaveAttribute("data-code", "005930");
});

test("창의 빈 곳에 놓으면 첫 빈 칸에 들어가고 빈 칸이 없으면 알림만 뜬다", async ({ page, scenario }) => {
  seedTape(scenario, { withWatchlist: true, grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }] } });
  scenario.documents.saveWatchlists({ revision: scenario.documents.watchlists().revision + 1, lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }] });
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();

  const panel = page.locator(`[data-canvas-window="${TAPE_ID}"] .window-panel`);
  await watchRow(page, "086520").dragTo(panel, { targetPosition: { x: 12, y: 4 } });
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);

  await watchRow(page, "005935").dragTo(panel, { targetPosition: { x: 12, y: 4 } });
  await expect(page.getByText("빈 칸이 없습니다")).toBeVisible();
  expect(await savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);
});

test("찬 칸을 빈 칸에 끌면 종목과 거래소가 복사되고 원래 칸은 그대로다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, null, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0)).toHaveAttribute("data-venue-chosen", "krx");

  await cellAt(page, 0).dragTo(cellAt(page, 1));
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
  await expect(cellAt(page, 1)).toHaveAttribute("data-venue-chosen", "krx");
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");

  await cellAt(page, 2).dragTo(cellAt(page, 1));
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "000660" }, { symbol: "000660" }]);
  await undoLatestToast(page);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
});

test("빈 칸을 누르면 종목검색이 열리고 그 칸에 한 종목만 넣고 닫힌다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/chart");

  await cellAt(page, 1).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("group", { name: "키 안내" })).toContainText("넣기");
  await expect(dialog.getByText("넣을 칸")).toHaveCount(0);

  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill("086520");
  const option = dialog.getByRole("option").filter({ hasText: "086520" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toHaveCount(0);
  await expect(cellAt(page, 1)).toBeFocused();
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }, { symbol: "000660" }]);
});

test("찬 칸의 바꾸기 단추는 그 칸만 바꾸고 검색을 닫으며 비우기 단추는 되돌리기로 복구된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "nxt" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-change-0").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("035720");
  const option = dialog.getByRole("option").filter({ hasText: "035720" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toHaveCount(0);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }, { symbol: "000660" }]);

  await cellAt(page, 1).hover();
  await cellAt(page, 1).getByTestId("tape-clear-1").click();
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }]);
  await undoLatestToast(page);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }, { symbol: "000660" }]);
});

test("미니 그리드 창이 활성일 때 / 는 첫 빈 칸을 대상으로 검색을 열고 다른 창에서는 예전 종목검색이다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0)).toBeVisible();
  await activateWindowById(page, TAPE_ID);
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill("035420");
  const option = dialog.getByRole("option").filter({ hasText: "035420" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }]);

  await activateWindowById(page, "chart-a");
  await page.keyboard.press("/");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "미니 그리드에 넣을 종목 검색" })).toHaveCount(0);
});

test("칸에 초점을 두고 방향키로 옮기고 Enter로 검색을 열고 Delete로 비운다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/chart");
  await cellAt(page, 0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(cellAt(page, 1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(cellAt(page, 3)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(cellAt(page, 2)).toBeFocused();
  await page.keyboard.press("Delete");
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }]);
  await expect(cellAt(page, 2)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "미니 그리드에 넣을 종목 검색" })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(cellAt(page, 2)).toBeFocused();
});

test("배열을 줄였다 늘려도 종목은 돌아오고 새로 고침해도 배열과 종목이 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660", venue: "krx" }, { symbol: "086520" }, null, { symbol: "035420" }, { symbol: "035720" }] } });
  await page.goto("/chart");
  await expect(cells(page)).toHaveCount(6);

  await pickArray(page, 2, 1);
  await expect(cells(page)).toHaveCount(2);
  await expect(page.getByTestId("tape-hidden-btn")).toHaveText("가려진 3종목");
  await pollSaved(() => savedGrid(scenario)()?.cells.length).toBe(6);

  await page.reload();
  await expect(cells(page)).toHaveCount(2);
  await expect(page.getByTestId("tape-hidden-btn")).toHaveText("가려진 3종목");
  await expect(page.getByTestId("tape-array-btn")).toContainText("2 × 1");

  await pickArray(page, 3, 2);
  await expect(cells(page)).toHaveCount(6);
  await expect(page.getByTestId("tape-hidden-btn")).toHaveCount(0);
  await expect.poll(() => codesOf(page)).toEqual(["005930", "000660", "086520", null, "035420", "035720"]);
  await expect(cellAt(page, 1)).toHaveAttribute("data-venue-chosen", "krx");

  await page.reload();
  await expect(cells(page)).toHaveCount(6);
  await expect.poll(() => codesOf(page)).toEqual(["005930", "000660", "086520", null, "035420", "035720"]);
});

test("모두 비우기는 종목만 비우고 배열을 두며 되돌리기로 복구된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 1, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/chart");
  await page.getByTestId("tape-clear-all-btn").click();
  await expect(tapeWindow(page).locator('[data-tape-cell][data-state="empty"]')).toHaveCount(3);
  await saveLayout(page);
  await expect.poll(() => savedGrid(scenario)()).toEqual({ cols: 3, rows: 1, cells: [] });
  await undoLatestToast(page);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, { symbol: "000660" }]);
});

test("칸 거래소 메뉴는 앱 전체 따름·통합·KRX·NXT를 보이고 고른 거래소가 칸에 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0).getByTestId("tape-venue-0")).toHaveText("통합");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-venue-0").click();
  const menu = page.getByRole("menu", { name: "이 칸의 거래소" });
  await expect(menu.getByRole("menuitemradio")).toHaveText([/앱 전체 따름/, /통합/, /KRX/, /NXT/]);
  await expect(menu.getByRole("menuitemradio", { name: /앱 전체 따름/ })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: /^KRX/ }).click();
  await expect(cellAt(page, 0).getByTestId("tape-venue-0")).toHaveText("KRX");
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
  await expect(cellAt(page, 1).getByTestId("tape-venue-1")).toHaveText("통합");
});

test("앱 전체를 따르는 칸의 거래소 단추는 칸에 올렸을 때와 메뉴가 열린 동안에만 보이고 따로 고른 칸에는 늘 보인다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660", venue: "krx" }] } });
  await page.goto("/chart");
  const following = cellAt(page, 0).getByTestId("tape-venue-0");
  const chosen = cellAt(page, 1).getByTestId("tape-venue-1");
  await expect(chosen).toBeVisible();
  await expect(following).toBeHidden();
  await cellAt(page, 0).hover();
  await following.click();
  await expect(page.getByRole("menu", { name: "이 칸의 거래소" })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(following).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "이 칸의 거래소" })).toBeHidden();
  await expect(following).toHaveAttribute("aria-expanded", "false");
});

test("칸 거래소 메뉴의 행은 틀 너비를 채우고 힌트의 오른쪽 끝은 모든 행에서 같으며 초점이 있는 첫 행은 테두리 없이 강조면으로 드러난다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-venue-0").click();
  const menu = page.getByRole("menu", { name: "이 칸의 거래소" });
  await expect(menu.getByRole("menuitemradio")).toHaveCount(4);
  await expectMenuOpened(menu);
  await menu.getByRole("menuitemradio").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitemradio").first()).toHaveAttribute("data-row-on", "");
  const look = await menu.evaluate((root) => {
    const body = root.querySelector(".pop-frame-body") as HTMLElement;
    const bodyStyle = getComputedStyle(body);
    const items = [...root.querySelectorAll(".ui-menu-item")];
    const hints = [...root.querySelectorAll(".ui-menu-hint")];
    const first = items[0] as HTMLElement;
    const ring = getComputedStyle(first);
    return {
      hintCount: hints.length,
      itemWidths: items.map((el) => Math.round(el.getBoundingClientRect().width * 10) / 10),
      contentWidth: body.clientWidth - parseFloat(bodyStyle.paddingLeft) - parseFloat(bodyStyle.paddingRight),
      itemRights: items.map((el) => Math.round(el.getBoundingClientRect().right * 10) / 10),
      hintRights: hints.map((el) => Math.round(el.getBoundingClientRect().right * 10) / 10),
      hintWeights: items.map((el) => ({ checked: el.getAttribute("aria-checked") === "true", itemWeight: getComputedStyle(el).fontWeight, hintWeight: el.querySelector(".ui-menu-hint") ? getComputedStyle(el.querySelector(".ui-menu-hint")!).fontWeight : null })),
      firstOutline: ring.outlineStyle,
    };
  });
  const note = JSON.stringify(look);
  expect(look.hintCount, note).toBeGreaterThanOrEqual(2);
  const hintRows = look.hintWeights.filter((row) => row.hintWeight !== null);
  expect(hintRows.map((row) => ({ checked: row.checked, weight: row.hintWeight })), note).toEqual([{ checked: true, weight: "500" }, { checked: false, weight: "500" }]);
  expect(new Set(look.itemWidths).size, note).toBe(1);
  expect(new Set(look.itemRights).size, note).toBe(1);
  expect(look.itemWidths[0]!, note).toBe(look.contentWidth);
  expect(new Set(look.hintRights).size, note).toBe(1);
  expect(look.firstOutline, note).toBe("none");
});

test("호가 칸 격자의 좌우 바깥 여백은 12px이고 합계 줄은 막대와 비율 없이 매도·매수 수량만 보인다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  pinQuote(scenario, "005930", BASE);
  await page.goto("/chart");
  const first = cellAt(page, 0);
  await expect(first.locator(".tm-lvl")).toHaveCount(20);
  const look = await tapeWindow(page).evaluate((root) => {
    const body = root.querySelector(".tm-body")!.getBoundingClientRect();
    const cards = [...root.querySelectorAll("[data-tape-cell]")].map((el) => el.getBoundingClientRect());
    const totals = root.querySelector("[data-testid=tape-totals-0]")!;
    return {
      left: cards[0]!.left - body.left,
      right: body.right - cards.at(-1)!.right,
      totals: (totals.textContent ?? "").replace(/\s+/g, " "),
    };
  });
  const note = JSON.stringify(look);
  expect(look.left, note).toBe(12);
  expect(look.right, note).toBe(12);
  expect(look.totals, note).toMatch(/^매도\s?[\d,]+매수\s?[\d,]+$/);
});

test("360×260 최소 창에서 상단 바와 칸 가로 넘침이 없고 종목명 폭이 보장된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await sizeWindow(page, 360, 260);
  await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();
  const metrics = await tapeWindow(page).evaluate((winEl) => {
    const head = winEl.closest("[data-canvas-window]")!.querySelector<HTMLElement>('[data-testid="tape-matrix-toolbar"]')!;
    const card = winEl.querySelector<HTMLElement>('[data-testid="tape-cell-0"]')!;
    const title = card.querySelector<HTMLElement>(".tm-card-title")!;
    return { headOverflow: head.scrollWidth - head.clientWidth, cardOverflow: card.scrollWidth - card.clientWidth, titleWidth: title.getBoundingClientRect().width };
  });
  expect(metrics.headOverflow).toBeLessThanOrEqual(0);
  expect(metrics.cardOverflow).toBeLessThanOrEqual(0);
  expect(metrics.titleWidth).toBeGreaterThan(20);
});

test("같은 연동 그룹 칸 클릭은 10호가창 종목을 바꾸고 고른 칸은 테두리 없이 이름 줄 면과 굵은 이름으로 나타난다", async ({ page, scenario }) => {
  seedTape(scenario, { link: "a", grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cellAt(page, 1)).toBeVisible();
  await cellAt(page, 1).click();
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "000660");
  await expect(cellAt(page, 1)).toHaveAttribute("data-selected", "");
  await expect(cellAt(page, 1)).toHaveCSS("box-shadow", "none");
  await expect(cellAt(page, 1).locator(".tm-card-head")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(cellAt(page, 1).locator(".tm-card-title")).toHaveCSS("font-weight", "600");
  await expect(cellAt(page, 0).locator(".tm-card-head")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(cellAt(page, 0).locator(".tm-card-title")).toHaveCSS("font-weight", "500");
});

const WATCH_SYMBOLS = { lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }] };

const dockGroup = (id: string, tabs: string[]) => ({ kind: "group", id, tabs, active: tabs[0]! }) as DockNode;

function seedDockedTape(scenario: Scenario, grid: TapeMatrixGrid) {
  stubBooks(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(layout);
  const windows: LayoutWindow[] = [
    { ...baseChart, id: "chart-a", link: "a", symbol: "005930" },
    { id: TAPE_ID, link: null, kind: "tape_matrix", grid },
    { id: "watchlist", link: "a", kind: "watchlist" },
  ];
  const root: DockNode = {
    kind: "split",
    dir: "row",
    ratio: 0.5,
    first: dockGroup("g1", ["chart-a", TAPE_ID]),
    second: dockGroup("g2", ["watchlist"]),
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  scenario.documents.saveWatchlists({ revision: scenario.documents.watchlists().revision + 1, ...WATCH_SYMBOLS });
}

test("창 탭에 놓으면 첫 빈 칸에 들어가며 그 창이 앞으로 오고 빈 칸이 없으면 알림만 뜬다", async ({ page, scenario }) => {
  seedDockedTape(scenario, { cols: 2, rows: 1, cells: [{ symbol: "005930" }] });
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();
  const tapeTab = page.locator(`#window-tab-${TAPE_ID}`);

  await watchRow(page, "086520").dragTo(tapeTab);
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);
  await expect(tapeTab).toHaveAttribute("aria-selected", "true");
  await expect(cellAt(page, 1)).toHaveAttribute("data-code", "086520");

  await page.locator("#window-tab-chart-a").click();
  await expect(tapeTab).toHaveAttribute("aria-selected", "false");
  await watchRow(page, "005935").dragTo(tapeTab);
  await expect(page.getByText("빈 칸이 없습니다")).toBeVisible();
  expect(await savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);
});

test("칸의 바꾸기·비우기 단추는 가리키거나 초점이 있을 때만 보인다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0)).toHaveAttribute("data-state", "filled");
  const actions = (index: number) => [cellAt(page, index).getByTestId(`tape-change-${index}`), cellAt(page, index).getByTestId(`tape-clear-${index}`)];
  const expectActions = async (index: number, visible: boolean) => {
    for (const button of actions(index)) await (visible ? expect(button).toBeVisible() : expect(button).toBeHidden());
  };

  await expectActions(0, false);
  await expectActions(1, false);

  await cellAt(page, 0).hover();
  await expectActions(0, true);
  await expectActions(1, false);

  await page.mouse.move(0, 0);
  await expectActions(0, false);

  await cellAt(page, 1).focus();
  await expectActions(1, true);
  await expectActions(0, false);
});

test("칸 검색을 Esc로 닫으면 초점이 누른 칸으로 돌아간다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }] } });
  await page.goto("/chart");
  await cellAt(page, 1).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("combobox", { name: "종목 검색" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(cellAt(page, 1)).toBeFocused();
});

test("칸 머리의 비우기 단추를 눌러도 초점이 그 칸에 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-clear-0").click();
  await saveLayout(page);
  await expect.poll(() => savedCells(scenario)()).toEqual([null, { symbol: "000660" }]);
  await expect(cellAt(page, 0)).toBeFocused();
});

test("가격 칸은 매도·매수 바탕색으로 나뉘고 현재가는 등락색 테두리이며 줄 사이 선은 옅고 매도와 매수 사이 선만 진하고 20줄과 합계는 그대로다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  pinQuote(scenario, "005930", BASE);
  await page.goto("/chart");
  const first = cellAt(page, 0);
  await expect(first.locator(".tm-lvl")).toHaveCount(20);
  await expect(first.locator(".tm-lvl[data-current]")).toHaveCount(1);
  const look = await first.evaluate((card) => {
    const borders = ["Top", "Right", "Bottom", "Left"].map((side) => getComputedStyle(card)[`border${side}Width` as "borderTopWidth"]);
    const lines = [...card.querySelectorAll(".tm-lvl")].map((row) => getComputedStyle(row).boxShadow);
    const current = getComputedStyle(card.querySelector(".tm-lvl[data-current] .tm-px")!);
    const priceBackgrounds = (side: string) => [...new Set([...card.querySelectorAll(`.tm-lvl[data-side="${side}"] .tm-px`)].map((price) => getComputedStyle(price).backgroundColor))];
    const dividers = [...card.querySelectorAll(".tm-lvl")].map((row) => getComputedStyle(row).backgroundImage);
    const head = card.querySelector(".tm-card-head")!;
    const foot = card.querySelector(".tm-card-foot")!;
    return {
      borders,
      lines,
      dividers: dividers.map((image) => (image === "none" ? "none" : image === dividers[10] ? "strong" : "faint")),
      currentShadow: current.boxShadow,
      currentColor: current.color,
      askBackgrounds: priceBackgrounds("ask"),
      bidBackgrounds: priceBackgrounds("bid"),
      headLine: getComputedStyle(head).borderBottomWidth,
      footLine: getComputedStyle(foot).borderTopWidth,
    };
  });
  expect(look.borders).toEqual(["0px", "0px", "0px", "0px"]);
  expect(new Set(look.lines)).toEqual(new Set(["none"]));
  expect(look.headLine).toBe("0px");
  expect(look.footLine).toBe("0px");
  expect(look.dividers).toEqual(Array.from({ length: 20 }, (_, index) => (index === 0 ? "none" : index === 10 ? "strong" : "faint")));
  expect(look.currentShadow).toBe(`${look.currentColor} 0px 0px 0px 1px inset`);
  expect(look.askBackgrounds).toHaveLength(1);
  expect(look.bidBackgrounds).toHaveLength(1);
  expect(look.askBackgrounds).not.toEqual(look.bidBackgrounds);
  expect([...look.askBackgrounds, ...look.bidBackgrounds]).not.toContain("rgba(0, 0, 0, 0)");
  await expect(first.getByTestId("tape-totals-0")).toContainText("매도");
  await expect(first.getByTestId("tape-totals-0")).toContainText("매수");
});

test("칸의 매수 호가 왼쪽에 체결강도와 최근 체결 아홉 건이 보이고 큰 체결은 띠로 드러나며 좁은 칸은 수량만 남고 가격과 겹치지 않는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 1, rows: 1, cells: [{ symbol: "005930" }] } });
  const history = Array.from({ length: 12 }, (_, index) => ({ time: `09:59:${String(40 - index).padStart(2, "0")}`, price: BASE, quantity: index === 1 ? 1_200 : index % 2 === 0 ? 7 : -7, exchange: null, strength: 112.4 }));
  scenario.reply("/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: history, skippedRows: 0 } });
  await page.goto("/chart");
  const card = cellAt(page, 0);
  const trades = card.getByTestId("tape-trades-0");
  await expect(trades.locator(".tm-trade")).toHaveCount(9);
  await expect(trades.locator(".tm-strength")).toHaveText("체결강도112.40%");
  await expect(trades.locator(".tm-trade[data-hl]")).toHaveText(["70,0001,200"]);
  await expect(trades.locator(".tm-trade-price").first()).toBeVisible();

  const measure = () => card.evaluate((element) => {
    const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
    const list = box(".tm-trades");
    const bid = box('.tm-lvl[data-side="bid"]');
    const price = box('.tm-lvl[data-side="bid"] .tm-px');
    const clipped = [...element.querySelectorAll(".tm-trades span, .tm-trades b")].filter((text) => {
      const at = text.getBoundingClientRect();
      return at.width > 0 && (at.left < list.left - 0.5 || at.right > list.right + 0.5);
    }).length;
    return { top: Math.round(list.top - bid.top), gapToPrice: Math.round(price.left - list.right), clipped };
  });
  expect(await measure()).toEqual({ top: 0, gapToPrice: 0, clipped: 0 });

  for (const width of [283, 184]) {
    await sizeWindow(page, width, 600);
    await expect(trades.locator(".tm-trade-price").first()).toBeHidden();
    await expect(trades.locator(".tm-trade-qty").first()).toBeVisible();
    expect(await measure()).toEqual({ top: 0, gapToPrice: 0, clipped: 0 });
  }
});

test("표시 설정의 구분선과 큰 체결 강조를 끄면 모든 줄 사이 선과 체결 띠가 사라지고 구분선은 새로 고침해도 꺼져 있다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 1, rows: 1, cells: [{ symbol: "005930" }] } });
  scenario.reply("/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [{ time: "09:59:40", price: BASE, quantity: 1_200, exchange: null, strength: 112.4 }], skippedRows: 0 } });
  await page.goto("/chart");
  const card = cellAt(page, 0);
  const linedRows = () => card.locator(".tm-lvl").evaluateAll((rows) => rows.filter((row) => getComputedStyle(row).backgroundImage !== "none").length);
  await expect(card.locator(".tm-trade[data-hl]")).toHaveCount(1);
  expect(await linedRows()).toBe(19);
  await page.getByTestId("tape-settings-btn").click();
  const settings = page.getByTestId("tape-settings-popover");
  await settings.getByRole("switch", { name: "구분선" }).click();
  await settings.getByRole("group", { name: "큰 체결 강조" }).getByRole("button", { name: "끔" }).click();
  await expect(card.locator(".tm-trade[data-hl]")).toHaveCount(0);
  await expect(card.locator(".tm-trade")).toHaveCount(1);
  expect(await linedRows()).toBe(0);
  await page.keyboard.press("Escape");
  await saveLayout(page);
  await page.reload();
  await expect(card.locator(".tm-lvl")).toHaveCount(20);
  expect(await linedRows()).toBe(0);
});

test("빈 칸의 끌어다 놓거나 눌러서 검색 안내는 호버에서는 뜨지 않고 초점 툴팁으로 나오며 빈 칸을 누르면 종목 검색이 열린다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }] } });
  await page.goto("/chart");
  const empty = cellAt(page, 1);
  await expect(empty).toHaveAttribute("data-state", "empty");
  await expect(empty).toHaveText("2번 칸에 종목 넣기");
  await empty.hover();
  await expect(empty).not.toHaveAttribute("title");
  await fixedWait(page, 450, "빈 칸 호버 시 툴팁이 뜨지 않음을 확인");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(empty).toHaveAttribute("title", "끌어다 놓거나 눌러서 검색");
  await empty.focus();
  await expect(page.getByRole("tooltip")).toHaveText("끌어다 놓거나 눌러서 검색");
  await empty.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "미니 그리드에 넣을 종목 검색" })).toHaveCount(1);
});

test("배열·표시 설정·칸 거래소 popover는 공용 틀을 쓰고 표시 설정의 켜고 끄기는 스위치다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();

  await page.getByTestId("tape-array-btn").click();
  const array = page.getByTestId("tape-array-popover");
  await expect(array.locator(".pop-frame-title")).toHaveText("배열");
  await expect(array.locator(".pop-frame-aside")).toHaveText("2 × 1 · 2칸");
  await page.keyboard.press("Escape");
  await expect(array).toHaveCount(0);

  await page.getByTestId("tape-settings-btn").click();
  const settings = page.getByTestId("tape-settings-popover");
  await expect(settings.getByRole("checkbox")).toHaveCount(0);
  await expect(settings.getByRole("switch")).toHaveCount(6);
  const shownTotals = cellAt(page, 0).getByTestId("tape-totals-0");
  await expect(shownTotals).toBeVisible();
  const totals = settings.getByRole("switch", { name: "총잔량", exact: true });
  await totals.click();
  await expect(shownTotals).toHaveCount(0);
  await totals.click();
  await expect(shownTotals).toBeVisible();
  const bars = settings.getByRole("switch", { name: "잔량 막대" });
  await expect(bars).toHaveAttribute("aria-checked", "true");
  await bars.click();
  await expect(bars).toHaveAttribute("aria-checked", "false");
  await expect(cellAt(page, 0)).toHaveAttribute("data-nobars", "");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-venue-0").click();
  const venue = page.getByRole("menu", { name: "이 칸의 거래소" });
  await expect(venue.locator(".pop-frame-title")).toHaveText("거래소");
  await expect(venue.locator(".pop-frame-aside")).toContainText("1번 칸");
});

test("최소 폭에서 모든 목록 밀도마다 도구 줄과 칸 머리의 글자와 단추가 겹치거나 창 밖으로 잘리지 않는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, { symbol: "000660" }] } });
  pinQuote(scenario, "005930", BASE, 100);
  await page.goto("/chart");
  await sizeWindow(page, 360, 260);
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();
    const clash = await tapeWindow(page).evaluate((win) => {
      const rectOf = (el: Element) => el.getBoundingClientRect();
      const shown = (els: Element[]) => els.filter((el) => rectOf(el).width > 0 && getComputedStyle(el).visibility !== "hidden");
      const overlaps = (els: Element[]) => {
        const found: string[] = [];
        for (let i = 0; i < els.length; i++) {
          for (let j = i + 1; j < els.length; j++) {
            const a = rectOf(els[i]!);
            const b = rectOf(els[j]!);
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) found.push(`${els[i]!.textContent}|${els[j]!.textContent}`);
          }
        }
        return found;
      };
      const outside = (els: Element[], box: DOMRect) => els.filter((el) => rectOf(el).left < box.left - 0.5 || rectOf(el).right > box.right + 0.5).map((el) => el.textContent ?? "");
      const toolbar = win.closest("[data-canvas-window]")!.querySelector('[data-testid="tape-matrix-toolbar"]')!;
      const toolbarParts = shown([...toolbar.querySelectorAll("button")]);
      const card = win.querySelector('[data-testid="tape-cell-0"]')!;
      const headParts = shown([...card.querySelectorAll(".tm-card-title, .tm-venue, .tm-quote, .tm-card-price, .tm-card-rate")]);
      const cut = shown([...toolbar.querySelectorAll("button"), ...card.querySelectorAll(".tm-venue, .tm-card-price")]).filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent ?? "");
      return {
        toolbarOverlap: overlaps(toolbarParts),
        toolbarOutside: outside(toolbarParts, rectOf(win)),
        headOverlap: overlaps(headParts.filter((el) => !el.closest(".tm-quote") || el.classList.contains("tm-quote"))),
        headOutside: outside(headParts, rectOf(card)),
        cut,
      };
    });
    expect(clash, density).toEqual({ toolbarOverlap: [], toolbarOutside: [], headOverlap: [], headOutside: [], cut: [] });
  }
});

test("칸 사이마다 선이 창 끝까지 이어지고 가로 넘침이 생기지 않는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/chart");
  await expect(cellAt(page, 0).locator(".tm-lvl")).toHaveCount(20);
  await sizeWindow(page, 734, 540);
  const body = page.getByTestId("tape-matrix-body");
  const columns = body.locator('.tm-line[data-line="column"]');
  const rows = body.locator('.tm-line[data-line="row"]');
  await expect(columns).toHaveCount(2);
  await expect(rows).toHaveCount(1);

  const look = await body.evaluate((element) => {
    const at = (node: Element) => node.getBoundingClientRect();
    const cards = [...element.querySelectorAll("[data-tape-cell]")].map(at);
    const column = at(element.querySelector('.tm-line[data-line="column"]')!);
    const row = at(element.querySelector('.tm-line[data-line="row"]')!);
    return {
      betweenColumns: column.left >= cards[0]!.right && column.right <= cards[1]!.left,
      betweenRows: row.top >= cards[0]!.bottom && row.bottom <= cards[3]!.top,
      rowWidth: Math.round(row.width) - element.clientWidth,
      columnHeight: Math.round(column.height) - element.scrollHeight,
      overflowX: element.scrollWidth - element.clientWidth,
    };
  });
  expect(look).toEqual({ betweenColumns: true, betweenRows: true, rowWidth: 0, columnHeight: 0, overflowX: 0 });

  await sizeWindow(page, 734, 800);
  await pickArray(page, 1, 1);
  await expect(body.locator(".tm-line")).toHaveCount(0);
});

const overflowOf = (page: Page) =>
  page.getByTestId("tape-matrix-body").evaluate((element) => ({ x: element.scrollWidth - element.clientWidth, y: element.scrollHeight - element.clientHeight }));

test("배열을 고르면 창이 배열에 맞게 커져 스크롤 막대가 없고 배열을 줄여도 창 크기는 그대로다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 1, rows: 1, cells: [{ symbol: "005930" }] }, rect: { x: 0.6, y: 0.5, w: 0.25, h: 0.35 } });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/chart");
  await expect(cells(page)).toHaveCount(1);
  const frame = page.locator(`[data-canvas-window="${TAPE_ID}"]`);

  await page.getByTestId("tape-array-btn").click();
  await page.getByTestId("tape-array-4x2").hover();
  await expect(page.getByTestId("tape-array-note")).toHaveText("창이 배열에 맞게 커집니다.");
  await page.getByTestId("tape-array-4x2").click();
  await expect(cells(page)).toHaveCount(8);
  await expect.poll(() => overflowOf(page)).toEqual({ x: 0, y: 0 });
  const grown = (await frame.boundingBox())!;
  expect(grown.x + grown.width).toBeLessThanOrEqual(1600);
  expect(grown.y + grown.height).toBeLessThanOrEqual(950);

  await pickArray(page, 2, 1);
  await expect(cells(page)).toHaveCount(2);
  expect(await frame.boundingBox()).toEqual(grown);
});

test("화면보다 큰 배열은 화면 높이까지만 커지고 세로로만 스크롤한다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }] }, rect: { x: 0.3, y: 0.2, w: 0.3, h: 0.4 } });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/chart");
  await expect(cells(page)).toHaveCount(2);
  await pickArray(page, 3, 4);
  await expect(cells(page)).toHaveCount(12);
  await expect.poll(async () => (await overflowOf(page)).x).toBe(0);
  expect((await overflowOf(page)).y).toBeGreaterThan(0);
});

test("도킹한 창도 배열을 고르면 옆 창과의 경계를 옮겨 배열이 다 보인다", async ({ page, scenario }) => {
  seedDockedTape(scenario, { cols: 1, rows: 1, cells: [{ symbol: "005930" }] });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/chart");
  await page.getByRole("tab", { name: "호가 미니 그리드" }).click();
  await expect(cells(page)).toHaveCount(1);
  await pickArray(page, 6, 2);
  await expect(cells(page)).toHaveCount(12);
  await expect.poll(() => overflowOf(page)).toEqual({ x: 0, y: 0 });
});
