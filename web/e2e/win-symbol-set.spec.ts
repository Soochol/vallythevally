import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { LinkColor } from "../src/api/generated/LinkColor";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { expectNothingToUndo, overlapCount } from "./fixtures/layout-commands";
import { toasts, undoLatestToast } from "./fixtures/toasts";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, type Scenario, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const MODES = [{ mode: "canvas", name: "캔버스" }, { mode: "dock", name: "도킹" }] as const;
type Mode = (typeof MODES)[number]["mode"];
type Box = { x: number; y: number; w: number; h: number };
type Shown = { id: string; kind: string; link: string; symbol: string; box: Box };

const chart = (id: string, link: LinkColor, symbol: string): LayoutWindow => ({ id, link, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS });
const WINDOWS: LayoutWindow[] = [
  chart("cell-0", "a", "005930"),
  { id: "trades", link: "a", kind: "trades" },
  chart("cell-1", "b", "000660"),
  { id: "watchlist", link: "a", kind: "watchlist" },
];
const RECTS = { "cell-0": { x: 0, y: 0, w: 0.4, h: 0.6 }, trades: { x: 0.406, y: 0, w: 0.35, h: 0.6 }, "cell-1": { x: 0, y: 0.612, w: 0.756, h: 0.388 }, watchlist: { x: 0.762, y: 0, w: 0.238, h: 1 } };
const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
const DOCK_ROOT = {
  kind: "split", dir: "row", ratio: 0.76,
  first: { kind: "split", dir: "column", ratio: 0.6, first: { kind: "split", dir: "row", ratio: 0.66, first: group("g1", "cell-0"), second: group("g2", "trades") }, second: group("g3", "cell-1") },
  second: group("g4", "watchlist"),
};
const CODES = ["005930", "000660", "035420"];

function seed(scenario: Scenario, mode: Mode, windows: LayoutWindow[] = WINDOWS, placement?: unknown): void {
  for (const code of CODES) scenario.on((url) => url.pathname === `/api/symbols/${code}/trades`, () => ({ body: { symbol: code, venue: "combined", trades: [], skippedRows: 0 } }));
  const watchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: watchlists.revision + 1, lists: [{ id: "main", name: "기본", symbols: ["035420", "005930"] }] });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const canvas = { rects: RECTS, order: Object.keys(RECTS) };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: placement ?? { v: 1, dock: mode === "dock" ? { root: DOCK_ROOT, floats: [] } : null, canvas: mode === "canvas" ? canvas : null },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: mode });
}

const frames = (page: Page) => page.locator("[data-canvas-window], [data-dock-window]");
const frameOf = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"], [data-dock-window="${id}"]`);
const watchRow = (page: Page, code: string) => page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"]`);
const zone = (page: Page, side: "left" | "bottom") => page.locator(`[data-symbol-set-zone="${side}"]`);
const preview = (page: Page) => page.locator("[data-symbol-set-preview]");
const toast = (page: Page, text: string) => toasts(page).filter({ hasText: text });

const shownWindows = (page: Page): Promise<Shown[]> => frames(page).evaluateAll((elements) => (elements as HTMLElement[]).map((element) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  const label = element.querySelector('section[aria-label^="칸 "]')?.getAttribute("aria-label") ?? element.textContent ?? "";
  return {
    id: element.dataset.canvasWindow ?? element.dataset.dockWindow ?? "",
    kind: element.dataset.kind ?? "",
    link: element.querySelector<HTMLElement>(".link-dot")?.dataset.link ?? "",
    symbol: ["SK하이닉스", "NAVER", "삼성전자"].find((name) => label.includes(name)) ?? "",
    box: { x: Math.round(x), y: Math.round(y), w: Math.round(width), h: Math.round(height) },
  };
}).sort((a, b) => a.id.localeCompare(b.id)));

const identity = (shown: Shown[]) => shown.filter(({ kind }) => kind !== "watchlist").map(({ id, link, symbol }) => [id, link, symbol]);
const near = (actual: Box, expected: Box) => Math.max(Math.abs(actual.x - expected.x), Math.abs(actual.y - expected.y), Math.abs(actual.w - expected.w), Math.abs(actual.h - expected.h));

async function expectSameBoxes(page: Page, before: Shown[]): Promise<void> {
  await expect.poll(async () => {
    const now = await shownWindows(page);
    if (now.map(({ id }) => id).join() !== before.map(({ id }) => id).join()) return now.map(({ id }) => id).join();
    return Math.max(...now.map((window, index) => near(window.box, before[index]!.box))) <= 2 ? "same" : JSON.stringify(now);
  }).toBe("same");
}

async function open(page: Page, viewport = { width: 2240, height: 1200 }): Promise<void> {
  await page.setViewportSize(viewport);
  await openChart(page);
  await expect(watchRow(page, "035420")).toBeVisible();
  await expect(frameOf(page, "trades")).toContainText("삼성전자");
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 대상의 자리를 찾았습니다");
  return box;
}

async function moveOnto(page: Page, locator: Locator): Promise<void> {
  const box = await boxOf(locator);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
}

async function lift(page: Page, source: Locator): Promise<void> {
  await source.hover();
  await page.mouse.down();
  await moveOnto(page, cell(page));
}

async function addSet(page: Page, side: "left" | "bottom", source = watchRow(page, "035420")): Promise<void> {
  await lift(page, source);
  await moveOnto(page, zone(page, side));
  await expect(preview(page)).toBeVisible();
  await page.mouse.up();
}

async function screenshot(page: Page, name: string): Promise<void> {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, `win-symbol-set-${name}.png`) });
}

for (const { mode, name } of MODES) {
  for (const side of ["left", "bottom"] as const) {
    test(`${name}: 관심종목 종목을 ${side === "left" ? "왼쪽" : "아래"}에 놓으면 보던 창이 같은 배치로 새 연동 그룹에 한 벌 더 생기고 Ctrl+Z 한 번에 돌아온다`, async ({ page, scenario }) => {
      seed(scenario, mode);
      await open(page);
      const before = await shownWindows(page);
      await lift(page, watchRow(page, "035420"));
      await expect(zone(page, "left")).toHaveText("옆에 한 벌 더");
      await expect(zone(page, "bottom")).toHaveText("아래에 한 벌 더");
      await screenshot(page, `${mode}-${side}-zones`);
      await moveOnto(page, zone(page, side));
      await expect(preview(page)).toContainText("NAVER 한 벌 더 놓기");
      const promised = await boxOf(preview(page));
      await screenshot(page, `${mode}-${side}-dragging`);
      await page.mouse.up();

      await expect(frames(page)).toHaveCount(6);
      await expect(toast(page, "NAVER 창 2개를 한 벌 더 놓았습니다")).toBeVisible();
      await expect(preview(page)).toHaveCount(0);
      await expect.poll(async () => (await shownWindows(page)).filter(({ kind, symbol }) => kind !== "watchlist" && symbol === "NAVER").map(({ kind, link }) => [kind, link]).sort()).toEqual([["chart", "c"], ["trades", "c"]]);
      const after = await shownWindows(page);
      const known = new Set(before.map(({ id }) => id));
      expect(identity(after.filter(({ id }) => known.has(id)))).toEqual(identity(before));
      expect(after.filter(({ kind }) => kind === "watchlist")).toHaveLength(1);

      const copies = after.filter(({ id }) => !known.has(id));
      const copiedChart = copies.find(({ kind }) => kind === "chart")!.box;
      const copiedTrades = copies.find(({ kind }) => kind === "trades")!.box;
      expect(copiedTrades.x).toBeGreaterThan(copiedChart.x + copiedChart.w - 1);
      expect(Math.abs(copiedTrades.y - copiedChart.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(copiedTrades.h - copiedChart.h)).toBeLessThanOrEqual(2);
      const originals = after.filter(({ id, kind }) => known.has(id) && kind !== "watchlist").map(({ box }) => box);
      for (const { box } of copies) {
        if (side === "left") expect(box.x + box.w).toBeLessThanOrEqual(Math.min(...originals.map(({ x }) => x)));
        else expect(box.y).toBeGreaterThanOrEqual(Math.max(...originals.map(({ y, h }) => y + h)));
      }
      const left = Math.min(...copies.map(({ box }) => box.x));
      const top = Math.min(...copies.map(({ box }) => box.y));
      const landed = { x: left, y: top, w: Math.max(...copies.map(({ box }) => box.x + box.w)) - left, h: Math.max(...copies.map(({ box }) => box.y + box.h)) - top };
      expect(near(landed, { x: promised.x, y: promised.y, w: promised.width, h: promised.height })).toBeLessThanOrEqual(3);
      if (mode === "canvas") expect(await overlapCount(page)).toBe(0);
      await screenshot(page, `${mode}-${side}-dropped`);

      await undoLatestToast(page);
      await expectSameBoxes(page, before);
      expect(identity(await shownWindows(page))).toEqual(identity(before));
    });
  }

  test(`${name}: Shift를 누르고 닫으면 같은 연동 그룹의 한 벌이 닫히고 남은 창이 자리를 채우며 되돌릴 수 있다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownWindows(page);
    await addSet(page, "left");
    await expect(frames(page)).toHaveCount(6);
    const withCopies = await shownWindows(page);
    const copiedTrades = withCopies.find(({ kind, link }) => kind === "trades" && link === "c")!.id;

    await frameOf(page, copiedTrades).getByRole("button", { name: /^체결( \d+)? 닫기$/ }).click({ modifiers: ["Shift"] });
    await expect(toast(page, "한 벌을 닫았습니다")).toBeVisible();
    await expectSameBoxes(page, before);
    await screenshot(page, `${mode}-closed-set`);

    await undoLatestToast(page);
    await expectSameBoxes(page, withCopies);
    expect(identity(await shownWindows(page))).toEqual(identity(withCopies));
  });

  test(`${name}: 차트가 하나도 남지 않는 한 벌은 Shift+닫기로 닫지 않고 이유를 알린다`, async ({ page, scenario }) => {
    const dockRoot = { kind: "split", dir: "row", ratio: 0.6, first: group("g1", "cell-0"), second: group("g2", "trades") };
    const canvas = { rects: { "cell-0": RECTS["cell-0"], trades: RECTS.trades, watchlist: RECTS.watchlist }, order: ["cell-0", "trades", "watchlist"] };
    seed(scenario, mode, WINDOWS.filter(({ id }) => id !== "cell-1"), { v: 1, dock: mode === "dock" ? { root: { ...DOCK_ROOT, first: dockRoot }, floats: [] } : null, canvas: mode === "canvas" ? canvas : null });
    await open(page);
    const before = await shownWindows(page);
    await frameOf(page, "trades").getByRole("button", { name: "체결 닫기" }).click({ modifiers: ["Shift"] });
    await expect(toast(page, "차트 창은 하나 이상 있어야 합니다")).toBeVisible();
    await expectSameBoxes(page, before);
    await expect(frames(page)).toHaveCount(3);
  });
}

for (const { mode, name } of MODES) {
  test(`${name}: 크게 본 채로 한 벌 더 놓으면 크게 보기를 풀고 Ctrl+Z 한 번에 돌아온다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownWindows(page);
    await frameOf(page, "cell-0").locator(".dock-tabs, [data-window-header]").first().dblclick({ position: { x: 200, y: 12 } });
    await expect.poll(async () => (await boxOf(frameOf(page, "cell-0"))).width).toBeGreaterThan(before.find(({ id }) => id === "cell-0")!.box.w);
    await addSet(page, "left");
    await expect(frames(page)).toHaveCount(6);
    await expect(page.locator("[data-maximized], .dock-restore")).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expectSameBoxes(page, before);
  });
}

test("떠 있는 창의 닫기를 Shift로 눌러도 같은 연동 그룹의 한 벌이 닫힌다", async ({ page, scenario }) => {
  const root = { ...DOCK_ROOT, first: { kind: "split", dir: "column", ratio: 0.6, first: group("g1", "cell-0"), second: group("g3", "cell-1") } };
  seed(scenario, "dock", WINDOWS, { v: 1, dock: { root, floats: [{ id: "f1", tabs: ["trades"], active: "trades", rect: { x: 0.3, y: 0.2, w: 0.25, h: 0.5 } }] }, canvas: null });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);
  const float = page.locator("[data-dock-float]");
  await float.getByRole("button", { name: "체결 닫기" }).click({ modifiers: ["Shift"] });
  await expect(float).toHaveCount(0);
  await expect(frameOf(page, "cell-0")).toHaveCount(0);
  await expect(frameOf(page, "cell-1")).toHaveCount(1);
  await expect(toast(page, "한 벌을 닫았습니다")).toBeVisible();
});

test("도킹 탭의 닫기를 Shift로 눌러도 한 벌이 닫히고 같은 묶음의 목록 창은 남는다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/kiwoom-themes", { body: { periodDays: 1, fetchedAt: 1_764_200_000, themes: [], pages: 1, complete: true, skipped: 0 } });
  const tabbed = { kind: "group", id: "g2", tabs: ["trades", "themes"], active: "trades" };
  const first = { ...DOCK_ROOT.first, first: { ...DOCK_ROOT.first.first, second: tabbed } };
  seed(scenario, "dock", [...WINDOWS, { id: "themes", link: "a", kind: "themes" }], { v: 1, dock: { root: { ...DOCK_ROOT, first }, floats: [] }, canvas: null });
  await open(page);
  await page.locator(".dock-tab-close[aria-label='체결 닫기']").click({ modifiers: ["Shift"] });
  await expect(toast(page, "한 벌을 닫았습니다")).toBeVisible();
  await expect(frameOf(page, "cell-0")).toHaveCount(0);
  await expect(frameOf(page, "trades")).toHaveCount(0);
  await expect(frameOf(page, "themes")).toHaveCount(1);
  await expect(frameOf(page, "cell-1")).toHaveCount(1);
});

test("원래 창 위에서는 놓는 곳이 없고, 놓는 곳 위에서 Esc를 누르면 아무것도 바뀌지 않는다", async ({ page, scenario }) => {
  seed(scenario, "canvas");
  await open(page);
  const before = await shownWindows(page);
  await watchRow(page, "035420").hover();
  await page.mouse.down();
  await moveOnto(page, watchRow(page, "005930"));
  await expect(page.locator("[data-symbol-drag-chip]")).toBeVisible();
  await expect(zone(page, "left")).toHaveCount(0);
  await moveOnto(page, cell(page));
  await moveOnto(page, zone(page, "bottom"));
  await expect(preview(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview(page)).toHaveCount(0);
  await expect(zone(page, "left")).toHaveCount(0);
  await expectSameBoxes(page, before);
  expect(identity(await shownWindows(page))).toEqual(identity(before));
  await expectNothingToUndo(page);
});

test("순위 창의 종목도 놓는 곳에 끌어 한 벌 더 놓는다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(5) });
  const windows: LayoutWindow[] = [...WINDOWS.slice(0, 3), { id: "ranking", link: "a", kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } }];
  const { watchlist, ...rest } = RECTS;
  seed(scenario, "canvas", windows, { v: 1, dock: null, canvas: { rects: { ...rest, ranking: watchlist }, order: [...Object.keys(rest), "ranking"] } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);
  const row = page.getByTestId("ranking-row").filter({ hasNotText: "삼성전자" }).first();
  await expect(row).toBeVisible();
  const code = (await row.getAttribute("data-code"))!;
  await addSet(page, "left", row);
  await expect(frames(page)).toHaveCount(6);
  await expect.poll(() => scenario.live.subscriptions().some((entry) => entry.symbol === code)).toBe(true);
});

const colors: LinkColor[] = ["b", "c", "d", "e", "f", "g", "h", "i", "j"];
const LIMITS = [
  { title: "차트 창이 8개면", reason: "차트 창은 8개까지 둘 수 있습니다", extra: Array.from({ length: 6 }, (_, index) => chart(`cell-${index + 2}`, "b", "000660")) },
  { title: "연동 그룹 열 가지를 모두 쓰면", reason: "연동 그룹 10개를 모두 쓰고 있습니다", extra: colors.slice(1).map((link, index): LayoutWindow => ({ id: `news-${index + 1}`, link, kind: "news" })) },
];

for (const limit of LIMITS) {
  test(`${limit.title} 창을 하나도 더하지 않고 이유를 알린다`, async ({ page, scenario }) => {
    const windows = [...WINDOWS, ...limit.extra];
    const rects = { ...RECTS, ...Object.fromEntries(limit.extra.map(({ id }) => [id, { x: 0.3, y: 0.3, w: 0.2, h: 0.3 }])) };
    seed(scenario, "canvas", windows, { v: 1, dock: null, canvas: { rects, order: [...limit.extra.map(({ id }) => id), ...Object.keys(RECTS)] } });
    await open(page);
    const before = await shownWindows(page);
    await lift(page, watchRow(page, "035420"));
    await moveOnto(page, zone(page, "left"));
    await expect(zone(page, "left")).toHaveAttribute("data-hovered", "");
    await expect(preview(page)).toHaveCount(0);
    await page.mouse.up();
    await expect(toast(page, limit.reason)).toBeVisible();
    await expectSameBoxes(page, before);
    await expectNothingToUndo(page);
  });
}
