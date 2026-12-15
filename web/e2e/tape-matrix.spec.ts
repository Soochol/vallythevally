import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TapeMatrixGrid } from "../src/api/generated/TapeMatrixGrid";
import type { DockNode } from "../src/layout/placement";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, type Scenario } from "./harness";
import { BASE, snapshot } from "./order-window";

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
  await tapeWindow(page).getByTestId("tape-array-btn").click();
  await page.getByTestId(`tape-array-${cols}x${rows}`).click();
}

async function sizeWindow(page: Page, width: number, height: number) {
  await tapeWindow(page).evaluate((el, size) => {
    const target = el as HTMLElement;
    target.style.width = `${size.width}px`;
    target.style.height = `${size.height}px`;
  }, { width, height });
}

const undoToast = (page: Page): Locator => page.locator("button:not([disabled])", { hasText: "되돌리기" });

test("새 호가 미니 그리드 창은 빈 호가창 2×2로 열리고 단수·열 수·그룹·종목 추가·편집 단추가 없다", async ({ page, scenario }) => {
  stubBooks(scenario);
  await page.goto("/");
  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menuitem", { name: "호가 미니 그리드" }).click();

  const win = tapeWindow(page);
  await expect(win).toBeVisible();
  await expect(cells(page)).toHaveCount(4);
  await expect(win.locator('[data-tape-cell][data-state="empty"]')).toHaveCount(4);
  await expect(win.getByTestId("tape-array-btn")).toContainText("2 × 2");
  await expect(win.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "2");
  await expect(win.getByTestId("tape-matrix-grid")).toHaveAttribute("data-rows", "2");
  await expect(cellAt(page, 2)).toContainText("3번");

  for (const name of ["맞춤", "5단", "10단", "관심그룹", "+ 종목", "카드 편집"]) {
    await expect(win.getByRole("button", { name, exact: false })).toHaveCount(0);
  }
  for (const testId of ["tape-add-btn", "tape-group-btn", "tape-edit-btn", "tape-add-popover", "tape-group-popover"]) {
    await expect(page.getByTestId(testId)).toHaveCount(0);
  }
});

test("배열 선택판에서 2×2·3×2·10×5를 고르면 칸 수가 바뀌고 창 너비를 바꿔도 배열은 그대로다", async ({ page, scenario }) => {
  seedTape(scenario);
  await page.goto("/");
  await expect(cells(page)).toHaveCount(4);

  await pickArray(page, 3, 2);
  await expect(cells(page)).toHaveCount(6);
  await expect(tapeWindow(page).getByTestId("tape-array-btn")).toContainText("3 × 2");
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
  await page.goto("/");
  await tapeWindow(page).getByTestId("tape-array-btn").click();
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
  await page.goto("/");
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
  await page.goto("/");
  await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 460 });
  await expect(cells(page)).toHaveCount(9);
  const scroller = tapeWindow(page).getByTestId("tape-matrix-body");
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

test("관심종목을 빈 칸과 찬 칸에 끌어 놓으면 그 칸만 바뀌고 되돌리기로 복구되며 같은 종목을 여러 칸에 둘 수 있다", async ({ page, scenario }) => {
  seedTape(scenario, { withWatchlist: true, grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }] } });
  scenario.documents.saveWatchlists({ revision: scenario.documents.watchlists().revision + 1, lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }] });
  await page.goto("/");
  await expect(watchRow(page, "086520")).toBeVisible();
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");

  await watchRow(page, "086520").dragTo(cellAt(page, 3));
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, null, { symbol: "086520" }]);
  await expect(cellAt(page, 3)).toHaveAttribute("data-state", "filled");
  await expect(cellAt(page, 1)).toHaveAttribute("data-state", "empty");

  await watchRow(page, "005935").dragTo(cellAt(page, 0));
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005935" }, null, null, { symbol: "086520" }]);
  await undoToast(page).click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, null, { symbol: "086520" }]);

  await watchRow(page, "005930").dragTo(cellAt(page, 1));
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "005930" }, null, { symbol: "086520" }]);
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");
  await expect(cellAt(page, 1)).toHaveAttribute("data-code", "005930");
});

test("창의 빈 곳에 놓으면 첫 빈 칸에 들어가고 빈 칸이 없으면 알림만 뜬다", async ({ page, scenario }) => {
  seedTape(scenario, { withWatchlist: true, grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }] } });
  scenario.documents.saveWatchlists({ revision: scenario.documents.watchlists().revision + 1, lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }] });
  await page.goto("/");
  await expect(watchRow(page, "086520")).toBeVisible();

  const panel = page.locator(`[data-canvas-window="${TAPE_ID}"] .window-panel`);
  await watchRow(page, "086520").dragTo(panel, { targetPosition: { x: 4, y: 4 } });
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);

  await watchRow(page, "005935").dragTo(panel, { targetPosition: { x: 4, y: 4 } });
  await expect(page.getByText("빈 칸이 없습니다")).toBeVisible();
  expect(await savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }]);
});

test("찬 칸을 빈 칸에 끌면 종목과 거래소가 복사되고 원래 칸은 그대로다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, null, { symbol: "000660" }] } });
  await page.goto("/");
  await expect(cellAt(page, 0)).toHaveAttribute("data-venue-chosen", "krx");

  await cellAt(page, 0).dragTo(cellAt(page, 1));
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
  await expect(cellAt(page, 1)).toHaveAttribute("data-venue-chosen", "krx");
  await expect(cellAt(page, 0)).toHaveAttribute("data-code", "005930");

  await cellAt(page, 2).dragTo(cellAt(page, 1));
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "000660" }, { symbol: "000660" }]);
  await undoToast(page).click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
});

test("빈 칸을 누르면 종목검색이 열리고 하나 넣을 때마다 다음 빈 칸으로 넘어가며 빈 칸이 없으면 닫힌다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/");

  await cellAt(page, 1).click();
  const dialog = page.getByRole("dialog");
  const footer = dialog.getByTestId("tape-search-footer");
  await expect(footer.getByTestId("tape-search-target")).toHaveText("넣을 칸 2번");
  await expect(footer.getByRole("button", { name: /번 칸/ })).toHaveCount(4);
  await expect(footer.getByTestId("tape-search-map-1")).toHaveAttribute("data-state", "target");

  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill("086520");
  const option = dialog.getByRole("option").filter({ hasText: "086520" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }, { symbol: "000660" }]);
  await expect(footer.getByTestId("tape-search-target")).toHaveText("넣을 칸 4번");
  await expect(dialog).toBeVisible();

  await input.fill("035420");
  const second = dialog.getByRole("option").filter({ hasText: "035420" });
  await expect(second).toHaveAttribute("aria-disabled", "false");
  await second.click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "086520" }, { symbol: "000660" }, { symbol: "035420" }]);
  await expect(dialog).toHaveCount(0);
});

test("찬 칸의 바꾸기 단추는 그 칸만 바꾸고 검색을 닫으며 비우기 단추는 되돌리기로 복구된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "nxt" }, { symbol: "000660" }] } });
  await page.goto("/");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-change-0").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("tape-search-target")).toContainText("1번");
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("035720");
  const option = dialog.getByRole("option").filter({ hasText: "035720" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }, { symbol: "000660" }]);

  await cellAt(page, 1).hover();
  await cellAt(page, 1).getByTestId("tape-clear-1").click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }]);
  await undoToast(page).click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "035720", venue: "nxt" }, { symbol: "000660" }]);
});

test("미니 그리드 창이 활성일 때 / 는 첫 빈 칸을 대상으로 검색을 열고 다른 창에서는 예전 종목검색이다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/");
  await expect(cellAt(page, 0)).toBeVisible();
  await activateWindowById(page, TAPE_ID);
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("tape-search-target")).toHaveText("넣을 칸 3번");
  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill("035420");
  const option = dialog.getByRole("option").filter({ hasText: "035420" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await input.press("Enter");
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }]);
  await expect(dialog.getByTestId("tape-search-target")).toHaveText("넣을 칸 4번");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await activateWindowById(page, "chart-a");
  await page.keyboard.press("/");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("tape-search-footer")).toHaveCount(0);
});

test("칸에 초점을 두고 방향키로 옮기고 Enter로 검색을 열고 Delete로 비운다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/");
  await cellAt(page, 0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(cellAt(page, 1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(cellAt(page, 3)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(cellAt(page, 2)).toBeFocused();
  await page.keyboard.press("Delete");
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }]);
  await expect(cellAt(page, 2)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByTestId("tape-search-target")).toHaveText("넣을 칸 3번");
});

test("배열을 줄였다 늘려도 종목은 돌아오고 새로 고침해도 배열과 종목이 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660", venue: "krx" }, { symbol: "086520" }, null, { symbol: "035420" }, { symbol: "035720" }] } });
  await page.goto("/");
  await expect(cells(page)).toHaveCount(6);

  await pickArray(page, 2, 1);
  await expect(cells(page)).toHaveCount(2);
  await expect(tapeWindow(page).getByTestId("tape-hidden-btn")).toHaveText("가려진 3종목");
  await pollSaved(() => savedGrid(scenario)()?.cells.length).toBe(6);

  await page.reload();
  await expect(cells(page)).toHaveCount(2);
  await expect(tapeWindow(page).getByTestId("tape-hidden-btn")).toHaveText("가려진 3종목");
  await expect(tapeWindow(page).getByTestId("tape-array-btn")).toContainText("2 × 1");

  await pickArray(page, 3, 2);
  await expect(cells(page)).toHaveCount(6);
  await expect(tapeWindow(page).getByTestId("tape-hidden-btn")).toHaveCount(0);
  await expect.poll(() => codesOf(page)).toEqual(["005930", "000660", "086520", null, "035420", "035720"]);
  await expect(cellAt(page, 1)).toHaveAttribute("data-venue-chosen", "krx");

  await page.reload();
  await expect(cells(page)).toHaveCount(6);
  await expect.poll(() => codesOf(page)).toEqual(["005930", "000660", "086520", null, "035420", "035720"]);
});

test("모두 비우기는 종목만 비우고 배열을 두며 되돌리기로 복구된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 3, rows: 1, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
  await page.goto("/");
  await tapeWindow(page).getByTestId("tape-clear-all-btn").click();
  await expect(tapeWindow(page).locator('[data-tape-cell][data-state="empty"]')).toHaveCount(3);
  await expect.poll(() => savedGrid(scenario)()).toEqual({ cols: 3, rows: 1, cells: [] });
  await undoToast(page).click();
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930" }, null, { symbol: "000660" }]);
});

test("칸 거래소 메뉴는 앱 전체 따름·통합·KRX·NXT를 보이고 고른 거래소가 칸에 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/");
  await expect(cellAt(page, 0).getByTestId("tape-venue-0")).toHaveText("통합");
  await cellAt(page, 0).getByTestId("tape-venue-0").click();
  const menu = page.getByRole("menu", { name: "이 칸의 거래소" });
  await expect(menu.getByRole("menuitemradio")).toHaveText([/앱 전체 따름/, /통합/, /KRX/, /NXT/]);
  await expect(menu.getByRole("menuitemradio", { name: /앱 전체 따름/ })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: /^KRX/ }).click();
  await expect(cellAt(page, 0).getByTestId("tape-venue-0")).toHaveText("KRX");
  await expect.poll(() => savedCells(scenario)()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
  await expect(cellAt(page, 1).getByTestId("tape-venue-1")).toHaveText("통합");
});

test("360×260 최소 창에서 상단 바와 칸 가로 넘침이 없고 종목명 폭이 보장된다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/");
  await sizeWindow(page, 360, 260);
  await expect(cellAt(page, 0).locator(".tm-lvl").first()).toBeVisible();
  const metrics = await tapeWindow(page).evaluate((winEl) => {
    const head = winEl.querySelector<HTMLElement>(".tm-head")!;
    const card = winEl.querySelector<HTMLElement>('[data-testid="tape-cell-0"]')!;
    const title = card.querySelector<HTMLElement>(".tm-card-title")!;
    return { headOverflow: head.scrollWidth - head.clientWidth, cardOverflow: card.scrollWidth - card.clientWidth, titleWidth: title.getBoundingClientRect().width };
  });
  expect(metrics.headOverflow).toBeLessThanOrEqual(0);
  expect(metrics.cardOverflow).toBeLessThanOrEqual(0);
  expect(metrics.titleWidth).toBeGreaterThan(20);
});

test("같은 연동 색 칸 클릭은 10호가창 종목을 바꾸고 선택 테두리를 표시한다", async ({ page, scenario }) => {
  seedTape(scenario, { link: "a", grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cellAt(page, 1)).toBeVisible();
  await cellAt(page, 1).click();
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "000660");
  await expect(cellAt(page, 1)).toHaveAttribute("data-selected", "");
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
  await page.goto("/");
  await expect(watchRow(page, "086520")).toBeVisible();
  const tapeTab = page.locator(`#window-tab-${TAPE_ID}`);

  await watchRow(page, "086520").dragTo(tapeTab);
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
  await page.goto("/");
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

test("칸 검색을 Esc로 닫으면 초점이 넣을 칸으로 간다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }] } });
  await page.goto("/");
  await cellAt(page, 1).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("086520");
  const option = dialog.getByRole("option").filter({ hasText: "086520" });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog.getByTestId("tape-search-target")).toHaveText("넣을 칸 3번");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(cellAt(page, 2)).toBeFocused();
});

test("칸 머리의 비우기 단추를 눌러도 초점이 그 칸에 남는다", async ({ page, scenario }) => {
  seedTape(scenario, { grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  await page.goto("/");
  await cellAt(page, 0).hover();
  await cellAt(page, 0).getByTestId("tape-clear-0").click();
  await expect.poll(() => savedCells(scenario)()).toEqual([null, { symbol: "000660" }]);
  await expect(cellAt(page, 0)).toBeFocused();
});
