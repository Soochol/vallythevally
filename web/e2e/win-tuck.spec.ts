import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { FeedTrade } from "../src/api/generated/FeedTrade";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { ProgramTradePoint } from "../src/api/generated/ProgramTradePoint";
import { parsePlacement } from "../src/layout/placement";
import { installChartProbe } from "./chart-probe";
import { toasts } from "./fixtures/toasts";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, pollSaved, reloadChart, type Scenario, test, windowHeaderById } from "./harness";
import { grabPoint } from "./window-grab";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const MODES = [{ mode: "canvas", name: "캔버스" }, { mode: "dock", name: "도킹" }] as const;
type Mode = (typeof MODES)[number]["mode"];
type Box = { x: number; y: number; width: number; height: number };

const WINDOWS: LayoutWindow[] = [
  { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "trades", link: "a", kind: "trades" },
  { id: "watchlist", link: null, kind: "watchlist" },
];
const PROGRAM: LayoutWindow = { id: "program", link: "a", kind: "program" };
const RECTS = { "cell-0": { x: 0, y: 0, w: 0.5, h: 1 }, trades: { x: 0.506, y: 0, w: 0.494, h: 0.494 }, watchlist: { x: 0.506, y: 0.506, w: 0.494, h: 0.494 } };
const group = (id: string, ...tabs: string[]) => ({ kind: "group" as const, id, tabs, active: tabs[0]! });
const DOCK_ROOT = { kind: "split", dir: "row", ratio: 0.5, first: group("g1", "cell-0"), second: { kind: "split", dir: "column", ratio: 0.5, first: group("g2", "trades"), second: group("g3", "watchlist") } };

const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const point: ProgramTradePoint = { time: "09:59:00", price: 70_100, buyQuantity: 2_000, sellQuantity: 766, netQuantity: 1_234, buyAmount: 0, sellAmount: 0, netAmount: 86_000_000 };

type Seed = { windows?: LayoutWindow[]; canvas?: unknown; dock?: unknown };

function seed(scenario: Scenario, mode: Mode, { windows = WINDOWS, canvas = { rects: RECTS, order: Object.keys(RECTS) }, dock = { root: DOCK_ROOT, floats: [] } }: Seed = {}): void {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [{ time: "09:59:58", price: 70_100, quantity: 5, exchange: "krx", strength: 112.5 }], skippedRows: 0 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/program-trades", { body: { symbol: "005930", points: [point], skippedRows: 0 } });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const codes = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: codes.flatMap((code) => { const quote = scenario.market.quote(code, "combined"); return quote ? [{ ...quote, price: 70_100, change: 1_000, changeRate: 1.45 }] : []; }) };
  });
  const watchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: watchlists.revision + 1, lists: [{ id: "main", name: "기본", symbols: ["005930"] }] });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: mode === "dock" ? dock : null, canvas: mode === "canvas" ? canvas : null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: mode });
}

const area = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const frames = (page: Page) => page.locator("[data-canvas-window], [data-dock-window]");
const frameOf = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"], [data-dock-window="${id}"]`);
const tag = (page: Page, id: string) => page.locator(`[data-tucked-tag="${id}"]`);
const tags = (page: Page) => page.locator("[data-tucked-tag]");
const peek = (page: Page) => page.locator("[data-tucked-peek]");
const hint = (page: Page) => page.getByText("놓으면 아래에 넣어 둡니다").first();
const tuckedIn = (scenario: Scenario) => (parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement).tucked ?? []).map(({ window }) => window);

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 대상의 자리를 찾았습니다");
  return box;
}

const rounded = ({ x, y, width, height }: Box) => ({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });

async function shownBoxes(page: Page) {
  const entries = await frames(page).evaluateAll((elements) => (elements as HTMLElement[]).map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [element.dataset.canvasWindow ?? element.dataset.dockWindow ?? "", { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }] as const;
  }));
  return Object.fromEntries(entries);
}

async function open(page: Page): Promise<void> {
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(frames(page).first()).toBeVisible();
}

async function grabbed(page: Page, mode: Mode, id: string): Promise<{ x: number; y: number }> {
  if (mode === "canvas") return grabPoint(windowHeaderById(page, id));
  const tab = page.locator(`#window-tab-${id}`);
  await page.locator(".dock-tabs", { has: tab }).hover();
  const box = await boxOf(tab);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function holdToBottom(page: Page, mode: Mode, id: string): Promise<void> {
  const from = await grabbed(page, mode, id);
  const room = await boxOf(area(page));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(room.x + room.width * 0.6, room.y + room.height - 4, { steps: 8 });
}

async function tuck(page: Page, mode: Mode, id: string): Promise<void> {
  await holdToBottom(page, mode, id);
  await page.mouse.up();
  await expect(tag(page, id)).toBeVisible();
}

async function enlarge(page: Page, id: string): Promise<void> {
  const head = await grabPoint(frameOf(page, id).locator(".dock-tabs, [data-window-header]").first());
  await page.mouse.dblclick(head.x, head.y);
}

async function screenshot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, `win-tuck-${name}.png`) });
}

for (const { mode, name } of MODES) {
  test(`${name}: 창을 아래 끝에 끌어 놓으면 이름표가 되고 저장하고 새로 고쳐도 이름표다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    await holdToBottom(page, mode, "trades");
    await expect(hint(page)).toBeVisible();
    await screenshot(page, `drag-${mode}`);
    await page.mouse.up();
    await expect(tag(page, "trades")).toContainText("체결");
    await expect(tag(page, "trades")).toContainText("112.50%");
    await expect(frameOf(page, "trades")).toHaveCount(0);
    await screenshot(page, `tags-${mode}`);
    await page.keyboard.press("Control+s");
    await pollSaved(() => tuckedIn(scenario)).toEqual(["trades"]);
    await reloadChart(page);
    await expect(tag(page, "trades")).toContainText("체결");
    await expect(frames(page)).toHaveCount(2);
  });

  test(`${name}: 넣으면 옆 창이 빈자리를 메우고 이름표를 누르면 넣기 전 자리로 돌아온다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownBoxes(page);
    await tuck(page, mode, "trades");
    await expect.poll(async () => (await shownBoxes(page)).watchlist!.height).toBeGreaterThan(before.watchlist!.height * 1.8);
    await tag(page, "trades").click();
    await expect.poll(() => shownBoxes(page)).toEqual(before);
    await expect(tags(page)).toHaveCount(0);
  });

  test(`${name}: 넣은 창은 Ctrl+Z 한 번에 원래 자리로 돌아온다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownBoxes(page);
    await tuck(page, mode, "trades");
    await page.keyboard.press("Control+z");
    await expect.poll(() => shownBoxes(page)).toEqual(before);
    await expect(tags(page)).toHaveCount(0);
  });

  test(`${name}: 끄는 도중 Esc를 누르면 아무것도 바뀌지 않는다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownBoxes(page);
    await holdToBottom(page, mode, "trades");
    await expect(hint(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(hint(page)).toHaveCount(0);
    await expect.poll(() => shownBoxes(page)).toEqual(before);
    await expect(tags(page)).toHaveCount(0);
  });

  test(`${name}: 마지막 보이는 창은 넣을 수 없고 이유를 알린다`, async ({ page, scenario }) => {
    seed(scenario, mode, { windows: [WINDOWS[0]!], canvas: { rects: { "cell-0": { x: 0, y: 0, w: 0.6, h: 0.8 } }, order: ["cell-0"] }, dock: { root: group("g1", "cell-0"), floats: [] } });
    await open(page);
    const before = await shownBoxes(page);
    await holdToBottom(page, mode, "cell-0");
    await page.mouse.up();
    await expect(toasts(page).filter({ hasText: "마지막 보이는 창은 넣어 둘 수 없습니다" })).toBeVisible();
    await expect(tags(page)).toHaveCount(0);
    await expect.poll(() => shownBoxes(page)).toEqual(before);
  });

  test(`${name}: 이름표에 올리면 창이 올라와 새 체결을 보여 주고 벗어나면 내려간다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    await tuck(page, mode, "trades");
    await page.mouse.move(2, 2);
    await tag(page, "trades").hover();
    await expect(peek(page)).toBeVisible();
    await expect(peek(page).getByTestId("trade-row").first()).toContainText("70,100");
    const subscriptions = () => scenario.live.messages.flatMap((message) => (message.type === "subscribe_feed" && message.kind === "trades" ? [message.sub] : []));
    await pollSaved(() => subscriptions().length).toBeGreaterThanOrEqual(2);
    const live: FeedTrade = { t: at("10:00:01"), price: 70_300, qty: 7, venue: "krx", strength: 118 };
    for (const sub of subscriptions()) scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [live] });
    await expect(peek(page).getByTestId("trade-row").first()).toContainText("70,300");
    await expect(tag(page, "trades")).toContainText("118.00%");
    const raised = await boxOf(peek(page));
    await page.mouse.move(raised.x + raised.width / 2, raised.y + raised.height / 2, { steps: 4 });
    await expect(peek(page)).toBeVisible();
    await screenshot(page, `peek-${mode}`);
    await page.mouse.move(2, 2);
    await expect(peek(page)).toHaveCount(0);
    await expect(tag(page, "trades")).toBeVisible();
  });

  test(`${name}: 옛 형식 배치는 새로 고쳐도 자리와 크기가 같다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const room = await boxOf(area(page));
    const before = await shownBoxes(page);
    expect(Object.keys(before).sort()).toEqual(["cell-0", "trades", "watchlist"]);
    expect(before["cell-0"]!.width / room.width).toBeCloseTo(0.5, 1);
    expect(before.trades!.height / room.height).toBeCloseTo(0.5, 1);
    await reloadChart(page);
    await expect.poll(() => shownBoxes(page)).toEqual(before);
    await expect(tags(page)).toHaveCount(0);
  });
}

test("도킹에서 넣어 둔 채 경계를 옮기고 창을 띄워도 꺼내면 넣기 전 묶음과 자리로 돌아온다", async ({ page, scenario }) => {
  seed(scenario, "dock", { windows: [...WINDOWS, PROGRAM], dock: { root: { ...DOCK_ROOT, first: group("g1", "cell-0", "program") }, floats: [] } });
  await open(page);
  await tuck(page, "dock", "program");
  await tuck(page, "dock", "trades");
  const narrow = await shownBoxes(page);
  const divider = await boxOf(page.getByRole("separator", { name: "좌우 창 경계" }).first());
  await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 3);
  await page.mouse.down();
  await page.mouse.move(divider.x - 160, divider.y + divider.height / 3, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await shownBoxes(page)).watchlist!.width).toBeGreaterThan(narrow.watchlist!.width + 100);
  const from = await grabbed(page, "dock", "watchlist");
  await page.mouse.click(from.x, from.y, { button: "right" });
  await page.getByRole("menuitem", { name: "띄우기" }).click();
  await expect(page.locator('[data-dock-float="watchlist"]')).toBeVisible();
  const room = await boxOf(area(page));
  await tag(page, "trades").click();
  await tag(page, "program").click();
  await expect(tags(page)).toHaveCount(0);
  await expect(page.locator("[data-dock-group]").filter({ has: page.locator("#window-tab-cell-0") }).locator("#window-tab-program")).toHaveCount(1);
  const restored = await shownBoxes(page);
  expect(restored.trades!.x).toBeGreaterThan(room.x + room.width * 0.3);
  expect(restored.trades!.y).toBeLessThan(room.y + 10);
});

test("이름표는 종목 창의 현재가와 등락률, 프로그램 체결창의 누적 순매수를 보이고 목록 창은 이름만 보인다", async ({ page, scenario }) => {
  seed(scenario, "dock", { windows: [...WINDOWS, PROGRAM], dock: { root: { ...DOCK_ROOT, first: group("g1", "cell-0", "program") }, floats: [] } });
  await open(page);
  await tuck(page, "dock", "program");
  await tuck(page, "dock", "watchlist");
  await tuck(page, "dock", "cell-0");
  await expect(tag(page, "program")).toContainText("+1,234주");
  await expect(tag(page, "cell-0")).toContainText("70,100 +1.45%");
  await expect(tag(page, "watchlist")).toHaveText(/^관심종목$/);
});

for (const { mode, name } of MODES) {
  test(`${name}: 크게 본 채로 이름표를 누르면 크게 보기를 풀고 넣기 전 자리로 돌아온다`, async ({ page, scenario }) => {
    seed(scenario, mode);
    await open(page);
    const before = await shownBoxes(page);
    await tuck(page, mode, "trades");
    const tiled = await shownBoxes(page);
    await enlarge(page, "cell-0");
    await expect.poll(async () => (await shownBoxes(page))["cell-0"]!.width).toBeGreaterThan(tiled["cell-0"]!.width);
    await tag(page, "trades").click();
    await expect.poll(() => shownBoxes(page)).toEqual(before);
  });
}

test("도킹에서 크게 본 채로 탭을 아래 끝에 끌어 넣으면 크게 보기를 풀고 남은 자리로 그린다", async ({ page, scenario }) => {
  seed(scenario, "dock");
  await open(page);
  await tuck(page, "dock", "trades");
  const tiled = await shownBoxes(page);
  await tag(page, "trades").click();
  await expect(tags(page)).toHaveCount(0);
  const before = await shownBoxes(page);
  await enlarge(page, "cell-0");
  await expect.poll(async () => (await shownBoxes(page))["cell-0"]!.width).toBeGreaterThan(before["cell-0"]!.width);
  await tuck(page, "dock", "trades");
  await expect.poll(() => shownBoxes(page)).toEqual(tiled);
});

test("올라온 창의 연동 그룹 메뉴를 연 동안에는 벗어나도 내려가지 않는다", async ({ page, scenario }) => {
  seed(scenario, "canvas");
  await open(page);
  await tuck(page, "canvas", "trades");
  await page.mouse.move(2, 2);
  await tag(page, "trades").hover();
  const dot = peek(page).getByRole("button", { name: /^연동 그룹/ });
  await dot.click();
  await expect(dot).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(2, 2);
  await page.clock.runFor(1_000);
  await expect(peek(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dot).toHaveCount(1);
  await page.mouse.move(4, 4);
  await page.mouse.move(2, 2);
  await expect(peek(page)).toHaveCount(0);
});

test("이름표가 많아도 지수 글자와 겹치지 않고 키보드로 눌러 꺼낸다", async ({ page, scenario }) => {
  const extra: LayoutWindow[] = ["a1", "a2", "a3", "a4", "a5"].map((id) => ({ id: `trades-${id}`, link: "a", kind: "trades" }));
  const ids = ["trades", ...extra.map(({ id }) => id)];
  const rects = Object.fromEntries([["cell-0", RECTS["cell-0"]], ["watchlist", RECTS.watchlist], ...ids.map((id) => [id, RECTS.trades])]);
  const tucked = ids.map((window) => ({ window, filled: [] }));
  await page.setViewportSize({ width: 1000, height: 800 });
  seed(scenario, "canvas", { windows: [...WINDOWS, ...extra] });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) }, tucked }, revision: layout.revision + 1 });
  await open(page);
  await expect(tags(page)).toHaveCount(6);
  const strip = await boxOf(page.getByRole("group", { name: "넣어 둔 창" }));
  const ticker = await boxOf(page.locator(".status-ticker"));
  expect(strip.x + strip.width).toBeLessThanOrEqual(ticker.x + 0.5);
  const names = page.locator("[data-ticker-item]");
  await expect(names.first()).toBeVisible();
  for (const item of await names.all()) expect((await boxOf(item)).x).toBeGreaterThanOrEqual(ticker.x - 0.5);
  await screenshot(page, "many-tags");
  await tag(page, "trades-a5").focus();
  await page.keyboard.press("Enter");
  await expect(frameOf(page, "trades-a5")).toBeVisible();
  await expect(tags(page)).toHaveCount(5);
  expect(rounded(await boxOf(frameOf(page, "trades-a5"))).width).toBeGreaterThan(200);
});

const HYNIX: LayoutWindow = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS };
const TWO_CHARTS: LayoutWindow[] = [WINDOWS[0]!, HYNIX, WINDOWS[2]!];
const TWO_CHART_RECTS = { "cell-0": RECTS["cell-0"], "cell-1": RECTS.trades, watchlist: RECTS.watchlist };
const TWO_CHART_SEED: Seed = {
  windows: TWO_CHARTS,
  canvas: { rects: TWO_CHART_RECTS, order: Object.keys(TWO_CHART_RECTS) },
  dock: { root: { ...DOCK_ROOT, second: { ...DOCK_ROOT.second, first: group("g2", "cell-1") } }, floats: [] },
};

async function raise(page: Page, id: string): Promise<void> {
  await page.mouse.move(2, 2);
  await tag(page, id).hover();
  await expect(peek(page)).toBeVisible();
}

const OVERLAYS = [
  { name: "우클릭 메뉴", id: "cell-1", button: "right", trigger: (page: Page) => peek(page).locator("[data-bar-count]"), overlay: (page: Page) => page.getByRole("menu") },
  { name: "종목 입력", id: "cell-1", button: "left", trigger: (page: Page) => peek(page).locator("[data-inline-symbol-trigger]"), overlay: (page: Page) => page.getByTestId("inline-symbol-popover") },
  { name: "이동평균 설정", id: "cell-1", button: "left", trigger: (page: Page) => peek(page).getByRole("button", { name: "이동평균 설정 열기" }).first(), overlay: (page: Page) => page.locator("[data-legend-pop]") },
  { name: "관심종목에 넣기", id: "watchlist", button: "left", trigger: (page: Page) => peek(page).getByRole("button", { name: "관심종목에 넣기" }), overlay: (page: Page) => page.getByRole("dialog", { name: "종목 검색" }) },
];

for (const { name, id, button, trigger, overlay } of OVERLAYS) {
  test(`올라온 창에서 연 ${name} 창으로 포인터를 옮겨도 올라온 창은 남고, 닫고 벗어나면 내려간다`, async ({ page, scenario }) => {
    await page.clock.install({ time: new Date("2026-11-09T10:00:00+09:00") });
    seed(scenario, "canvas", TWO_CHART_SEED);
    await open(page);
    await tuck(page, "canvas", id);
    await raise(page, id);
    await trigger(page).click({ button: button as "left" | "right" });
    await expect(overlay(page)).toBeVisible();
    const box = await boxOf(overlay(page));
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 60), { steps: 8 });
    await page.clock.runFor(1_000);
    await expect(peek(page)).toBeVisible();
    await page.mouse.move(2, 2, { steps: 4 });
    await page.clock.runFor(1_000);
    await expect(peek(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await page.locator('button[title^="종목 검색"]').hover();
    await expect(peek(page)).toHaveCount(0);
  });
}

test("다른 창에서 연 팝오버가 남아 있어도 올라온 창은 벗어나면 내려간다", async ({ page, scenario }) => {
  await page.clock.install({ time: new Date("2026-11-09T10:00:00+09:00") });
  seed(scenario, "canvas", TWO_CHART_SEED);
  await open(page);
  await tuck(page, "canvas", "cell-1");
  await page.locator('[data-inline-symbol-trigger="cell-0"]').click();
  await expect(page.getByTestId("inline-symbol-popover")).toBeVisible();
  await tag(page, "cell-1").hover();
  await expect(peek(page)).toBeVisible();
  await page.mouse.move(2, 2);
  await page.clock.runFor(1_000);
  await expect(peek(page)).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).toBeVisible();
});

const visibleBars = (page: Page, number: number) => page.evaluate((label) => {
  const probe = (window.chartProbes ?? []).find(({ chart }) => chart.chartElement().isConnected && chart.chartElement().closest(`[aria-label^="${label}"]`));
  const range = probe?.chart.timeScale().getVisibleLogicalRange();
  return range ? Math.round(range.to - range.from) : null;
}, `칸 ${number}:`);

for (const { mode, name } of MODES) {
  for (const way of ["눌러", "올렸다가 눌러"] as const) {
    test(`${name}: 저장한 이름표를 새로 고쳐 열고 ${way} 꺼낸 차트는 넣기 전과 같은 봉 수를 보인다`, async ({ page, scenario }) => {
      await page.addInitScript(installChartProbe);
      seed(scenario, mode, TWO_CHART_SEED);
      await open(page);
      await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
      await expect.poll(() => visibleBars(page, 2)).toBeGreaterThan(0);
      const before = await visibleBars(page, 2);
      await tuck(page, mode, "cell-1");
      await page.keyboard.press("Control+s");
      await pollSaved(() => tuckedIn(scenario)).toEqual(["cell-1"]);
      await reloadChart(page);
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await expect(tag(page, "cell-1")).toContainText("70,100 +1.45%");
      if (way === "올렸다가 눌러") {
        await raise(page, "cell-1");
        await expect(peek(page).locator("[data-bar-count]")).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      }
      await tag(page, "cell-1").click();
      await expect(tags(page)).toHaveCount(0);
      await expect.poll(() => visibleBars(page, 2)).toBe(before);
    });
  }
}

const TAPE_SEED: Seed = { windows: [WINDOWS[0]!, { id: "trades", link: "b", kind: "trades" }, WINDOWS[2]!], canvas: { rects: RECTS, order: ["cell-0", "watchlist", "trades"] } };

async function pickSymbol(page: Page, code: string): Promise<void> {
  await page.mouse.move(2, 2);
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox").fill(code);
  await expect(dialog.getByRole("option", { selected: true })).toHaveAttribute("data-symbol", code);
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
}

const HIDDEN_AGAIN = [
  {
    name: "꺼낸 창을 Ctrl+Z로 다시 넣으면",
    hide: async (page: Page) => {
      await tag(page, "trades").click();
      await expect(tags(page)).toHaveCount(0);
      await page.keyboard.press("Control+z");
    },
  },
  {
    name: "넣기를 되돌려 누른 창을 Ctrl+Shift+Z로 다시 넣으면",
    hide: async (page: Page) => {
      await page.keyboard.press("Control+z");
      await expect(tags(page)).toHaveCount(0);
      await frameOf(page, "trades").getByTestId("trade-row").first().click();
      await page.keyboard.press("Control+Shift+z");
    },
  },
];

for (const { name, hide } of HIDDEN_AGAIN) {
  test(`${name} 종목 검색은 보이지 않는 창이 아니라 보이는 차트를 바꾼다`, async ({ page, scenario }) => {
    seed(scenario, "canvas", TAPE_SEED);
    scenario.reply((url) => url.pathname === "/api/symbols/000660/trades", { body: { symbol: "000660", venue: "combined", trades: [], skippedRows: 0 } });
    await open(page);
    await tuck(page, "canvas", "trades");
    await hide(page);
    await expect(tag(page, "trades")).toBeVisible();
    await pickSymbol(page, "000660");
    await expect(cell(page)).toHaveAttribute("aria-label", /SK하이닉스/);
    await raise(page, "trades");
    await expect(peek(page)).toContainText("삼성전자");
    await expect(peek(page)).not.toContainText("SK하이닉스");
  });
}
