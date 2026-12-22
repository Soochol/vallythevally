import { undoLatestToast } from "./fixtures/toasts";
import type { Locator, Page } from "@playwright/test";
import type { DrawingInput } from "../src/api/generated/DrawingInput";
import type { Layout } from "../src/api/generated/Layout";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { STAGING_PREFIX } from "../src/chart/drawings/journal";
import { defaultChartSettings } from "../src/chart/settings";
import { findSymbol } from "../dev/fakeMarket";
import { type Scenario, activateWindow, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test, pollSaved, windowHeader } from "./harness";
import { clickWindowAction } from "./window-grab";
import { runCommand } from "./fixtures/layout-commands";

test.use({ clockStart: "20261109100000" });

const NOV9 = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const addButton = (page: Page) => topbar(page).getByRole("button", { name: "창 더하기" });
const kindItem = (page: Page, name: string) => page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: new RegExp(`^${name}`) });
const frames = (page: Page) => page.locator("[data-canvas-window]");
const closeButton = (page: Page, name: string) => page.getByRole("button", { name: `${name} 닫기`, exact: true });
const toast = (page: Page) => page.getByRole("status").filter({ hasText: "창을 닫았습니다" });
const saved = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID);

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

async function addWindow(page: Page, name: string) {
  await addButton(page).click();
  await kindItem(page, name).click();
}

function expectServerRules(layout: Layout) {
  const ids = layout.windows.map((w) => w.id);
  expect(ids.length).toBeGreaterThanOrEqual(1);
  expect(ids.length).toBeLessThanOrEqual(50);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  const charts = layout.windows.filter((w) => w.kind === "chart").length;
  expect(charts).toBeGreaterThanOrEqual(1);
  expect(charts).toBeLessThanOrEqual(8);
}

function twoSamsungCharts(scenario: Scenario) {
  const layout = saved(scenario);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "W", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("창 더하기에서 차트를 고르면 종목·주기만 물려받고 기본 설정인 둘째 차트가 생기고 활성 칸이 되며 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, "차트");
  await expect(cell(page, 2)).toBeVisible();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: .* 일$/);
  const first = frames(page).filter({ has: cell(page, 1) });
  const second = frames(page).filter({ has: cell(page, 2) });
  await expect(second).toHaveAttribute("data-active-cell", "");
  await expect(first).not.toHaveAttribute("data-active-cell", "");

  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.filter((w) => w.kind === "chart").length).toBe(2);
  const layout = saved(scenario);
  expectServerRules(layout);
  const [source, added] = layout.windows.filter((w) => w.kind === "chart");
  expect(added).toMatchObject({ link: "a", symbol: source!.symbol, period: source!.period });
  expect(added!.chartSettings).toEqual(defaultChartSettings("D"));
  expect(added!.chartSettings).not.toEqual(source!.chartSettings);

  await page.reload();
  await expect(cell(page, 2)).toBeVisible();
  await expect(frames(page).filter({ has: page.getByRole("region", { name: /^칸 \d: / }) })).toHaveCount(2);
});

test("스크리너 창을 닫으면 사라지고 알림의 되돌리기를 누르면 돌아온다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "스크리너");
  await expect(windowHeader(page, "스크리너")).toBeVisible();
  await clickWindowAction(closeButton(page, "스크리너"));
  await expect(windowHeader(page, "스크리너")).toHaveCount(0);

  await undoLatestToast(page);
  await expect(windowHeader(page, "스크리너")).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.some((w) => w.kind === "screener")).toBe(true);
  expectServerRules(saved(scenario));
});

test("관심종목·스크리너 창을 닫으면 차트만 남고, 하나뿐인 차트는 닫을 수 없다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  for (const name of ["관심종목", "스크리너"]) await clickWindowAction(closeButton(page, name));
  await expect(frames(page)).toHaveCount(1);

  const chartClose = frames(page).first().getByRole("button", { name: "차트 닫기", exact: true });
  await expect(chartClose).toBeDisabled();
  await expect(chartClose).toHaveAttribute("title", "차트 창은 하나 이상 있어야 합니다");
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.map((w) => w.kind)).toEqual(["chart"]);
  expectServerRules(saved(scenario));
});

test("이 칸 범위의 드로잉이 있는 차트 창을 닫으면 같은 종목의 다른 차트 창에서 이 레이아웃 범위로 보인다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  const drawing: DrawingInput = { id: "01900000-0000-7000-8000-0000000000d1", symbol: "005930", tool: "hline", points: [{ t: NOV9, price: 70_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: "cell-1" }, revision: 3 };
  scenario.documents.saveDrawing(drawing);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await drawingsOf(page, 2)).length).toBe(1);
  await expect.poll(async () => (await drawingsOf(page, 1)).length).toBe(0);
  await clickWindowAction(closeButton(page, "차트 2"));
  await expect(cell(page, 2)).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.drawings("005930")[0]?.scope).toEqual({ kind: "layout", layoutId: DEFAULT_LAYOUT_ID });
  await expect.poll(async () => (await drawingsOf(page, 1)).length).toBe(1);
  expectServerRules(saved(scenario));
});

const cellDrawing = (scenario: Scenario) => scenario.documents.saveDrawing({ id: "01900000-0000-7000-8000-0000000000d2", symbol: "005930", tool: "hline", points: [{ t: NOV9, price: findSymbol("005930")!.close }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: "cell-1" }, revision: 3 });
const pollRetried = <T>(page: Page, generator: () => T | Promise<T>, options: { timeout?: number }) => pollSaved(async () => { await page.clock.fastForward(1_000); return generator(); }, options);
const unavailable = { status: 503, body: { error: { code: "internal", message: "잠시 끊김", reason: null, retryAt: null, manualActionRequired: false } } };
const layoutScope = { kind: "layout", layoutId: DEFAULT_LAYOUT_ID };

test("재시도를 기다리는 드로잉 편집이 있는 차트 창을 닫아도 편집은 이 레이아웃 범위로 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  cellDrawing(scenario);
  let puts = 0;
  scenario.on((url, request) => url.pathname.startsWith("/api/drawings/") && request.method() === "PUT" && puts++ === 0, () => unavailable);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await lockDrawing(page, 2);
  await pollSaved(() => puts).toBe(1);
  await clickWindowAction(closeButton(page, "차트 2"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.drawings("005930")[0], { timeout: 15_000 }).toMatchObject({ locked: true, scope: layoutScope });
  await expect(page.getByRole("status").filter({ hasText: "드로잉을 저장하지 못했습니다" })).toHaveCount(0);
});

test("저장 전에 차트 창을 닫고 새로고침해도 저장 뒤 그 드로잉이 이 레이아웃 범위로 보인다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  cellDrawing(scenario);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  scenario.reply((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", unavailable);
  await clickWindowAction(closeButton(page, "차트 2"));
  await expect(cell(page, 2)).toHaveCount(0);
  await page.reload();
  scenario.on((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", (request) => ({ body: scenario.documents.saveLayout(request.postDataJSON()) }));
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.drawings("005930")[0]?.scope).toEqual(layoutScope);
  await expect.poll(async () => (await drawingsOf(page, 1)).length).toBe(1);
});

test("저장 전에 시작한 드로잉 읽기가 늦게 끝나도 저장 뒤 다시 읽어 이 레이아웃 범위로 보인다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  cellDrawing(scenario);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await drawingsOf(page, 2)).length).toBe(1);
  const before = scenario.documents.drawings("005930");
  let reads = 0;
  const held = scenario.hold((url, request) => url.pathname === "/api/drawings" && request.method() === "GET" && reads++ === 0);
  await clickWindowAction(closeButton(page, "차트 2"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await held.received;
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.drawings("005930")[0]?.scope).toEqual(layoutScope);
  held.reply({ body: before });
  await expect.poll(async () => (await drawingsOf(page, 1)).length).toBe(1);
});

test("저장 전에 닫은 차트 창을 되돌리면 그 창의 드로잉 편집은 이 칸 범위로 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  cellDrawing(scenario);
  let puts = 0;
  scenario.on((url, request) => url.pathname.startsWith("/api/drawings/") && request.method() === "PUT" && puts++ === 0, () => unavailable);
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await lockDrawing(page, 2);
  await pollSaved(() => puts).toBe(1);
  await clickWindowAction(closeButton(page, "차트 2"));
  await undoLatestToast(page);
  await expect(cell(page, 2)).toBeVisible();
  await pollRetried(page, () => scenario.documents.drawings("005930")[0], { timeout: 15_000 }).toMatchObject({ locked: true, scope: { kind: "cell", windowId: "cell-1" } });
  expect(saved(scenario).windows.filter((w) => w.kind === "chart").map((w) => w.id)).toEqual(["cell-0", "cell-1"]);
});

test("새 차트 창에 이 칸 범위로 그린 드로잉은 레이아웃을 저장할 때 함께 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, drawing: { ...scenario.documents.uiPrefs().drawing, newScope: "cell" }, revision: state.revision + 1 });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, "차트");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  const bounds = await boxOf(cell(page, 3));
  await cell(page, 3).focus();
  await page.keyboard.press("H");
  await page.mouse.click(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.4);
  await expect.poll(() => stagedDrawings(page)).toBeGreaterThan(0);
  expect(scenario.documents.drawings("005930")).toHaveLength(0);

  await topbar(page).getByRole("button", { name: /^레이아웃:/ }).click();
  await page.getByRole("menu", { name: "레이아웃", exact: true }).getByRole("menuitem", { name: "저장", exact: true }).click();
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
  const added = saved(scenario).windows.filter((w) => w.kind === "chart").at(-1)!;
  expect(scenario.documents.drawings("005930")[0]!.scope).toEqual({ kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: added.id });
  await expect(page.getByRole("status").filter({ hasText: "드로잉을 저장하지 못했습니다" })).toHaveCount(0);
});

test("닫기 버튼은 창 머리에서 연동 색 점에 가리지 않고 버튼 전체가 눌린다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await runCommand(page, "가지런히 놓기");
  const buttons = page.locator("[data-window-header]").getByRole("button", { name: /닫기$/ });
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    const box = await boxOf(button);
    for (const dx of [1, box.width / 2, box.width - 1]) {
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label") ?? null, { x: box.x + dx, y: box.y + box.height / 2 });
      expect(hit).toBe(await button.getAttribute("aria-label"));
    }
  }
});

function drawInCells(scenario: Scenario) {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, drawing: { ...scenario.documents.uiPrefs().drawing, newScope: "cell" }, revision: state.revision + 1 });
}

async function drawLine(page: Page, n: number) {
  const bounds = await boxOf(cell(page, n));
  await cell(page, n).focus();
  await page.keyboard.press("H");
  await page.mouse.click(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.4);
}

const drawingsOf = (page: Page, n: number) => cell(page, n).locator("[data-drawings]").evaluate((node) => JSON.parse((node as HTMLElement).dataset.drawings ?? "[]") as { points: ({ x: number; y: number } | null)[] }[]);

async function lockDrawing(page: Page, n: number) {
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await drawingsOf(page, n));
    const same = now === last && (await drawingsOf(page, n))[0]?.points[0] != null;
    last = now;
    return same;
  }).toBe(true);
  const line = (await drawingsOf(page, n))[0]!.points[0]!;
  const chart = (await chartOf(cell(page, n)).boundingBox())!;
  await page.mouse.click(chart.x + chart.width * 0.5, chart.y + (line.y < chart.height / 2 ? chart.height * 0.9 : chart.height * 0.1));
  await expect(page.locator("[data-active-cell]").filter({ has: cell(page, n) })).toHaveCount(1);
  await page.mouse.click(chart.x + chart.width * 0.5, chart.y + line.y);
  await frames(page).filter({ has: cell(page, n) }).getByRole("toolbar", { name: "드로잉 스타일" }).getByRole("button", { name: "잠금", exact: true }).click();
}

const isPut = (prefix: string) => (url: URL, request: { method(): string }) => url.pathname.startsWith(prefix) && request.method() === "PUT";
const drawingFailed = (page: Page) => page.getByRole("status").filter({ hasText: "드로잉을 저장하지 못했습니다" });
const drawingPutCount = (scenario: Scenario) => scenario.requests.filter((r) => isPut("/api/drawings/")(new URL(r.url()), r)).length;
const stagedDrawings = (page: Page) => page.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).length, STAGING_PREFIX);

test("앞 레이아웃 저장이 끝나기 전에 차트 창을 더하고 그 창에 그려도 드로잉이 저장된다", async ({ page, scenario }) => {
  drawInCells(scenario);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let layoutPuts = 0;
  scenario.on((url, request) => isPut("/api/layouts/")(url, request) && layoutPuts++ === 0, async (request) => { await gate; return { body: scenario.documents.saveLayout(request.postDataJSON()) }; });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "스크리너");
  await clickWindowAction(closeButton(page, "스크리너"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => layoutPuts).toBe(1);
  await addWindow(page, "차트");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  release();
  await drawLine(page, 2);
  await page.keyboard.press("Control+s");
  await pollRetried(page, () => scenario.documents.drawings("IDX:001").length, { timeout: 15_000 }).toBe(1);
  const added = saved(scenario).windows.filter((w) => w.kind === "chart").at(-1)!;
  expect(scenario.documents.drawings("IDX:001")[0]!.scope).toEqual({ kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: added.id });
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("서버가 끊긴 동안 더한 차트 창에 그리고 새로고침해도 서버가 돌아오면 드로잉이 저장된다", async ({ page, scenario }) => {
  drawInCells(scenario);
  let down = false;
  scenario.on((url, request) => down && (isPut("/api/layouts/")(url, request) || isPut("/api/drawings/")(url, request)), () => unavailable);
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  down = true;
  await addWindow(page, "차트");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await drawLine(page, 2);
  await expect.poll(() => stagedDrawings(page)).toBeGreaterThan(0);
  expect(drawingPutCount(scenario)).toBe(0);
  down = false;
  await page.reload();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Control+s");
  await pollRetried(page, () => scenario.documents.drawings("IDX:001").length, { timeout: 20_000 }).toBe(1);
  expect(saved(scenario).windows.filter((w) => w.kind === "chart")).toHaveLength(2);
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("드로잉 저장이 오가는 중에 그 차트 창을 닫아도 실패 알림 없이 이 레이아웃 범위로 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  cellDrawing(scenario);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let puts = 0;
  scenario.on((url, request) => isPut("/api/drawings/")(url, request) && puts++ === 0, async (request) => {
    await gate;
    const value: DrawingInput = request.postDataJSON();
    return scenario.documents.hasScope(value.scope) ? { body: scenario.documents.saveDrawing(value) } : { status: 400, body: { error: { code: "bad_request", message: "드로잉 범위의 차트 창이 없습니다", reason: null, retryAt: null, manualActionRequired: false } } };
  });
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await lockDrawing(page, 2);
  await pollSaved(() => puts).toBe(1);
  await clickWindowAction(closeButton(page, "차트 2"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.filter((w) => w.kind === "chart").length).toBe(1);
  release();
  await pollRetried(page, () => scenario.documents.drawings("005930")[0], { timeout: 15_000 }).toMatchObject({ locked: true, scope: layoutScope });
  await expect(drawingFailed(page)).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "저장하지 못했습니다" })).toHaveCount(0);
});

for (const edit of ["새 드로잉", "탭을 고른 뒤 잠그기"] as const) {
  test(`서버가 이미 아는 차트 창의 드로잉을 서버가 잘못된 요청으로 거절하면 다시 보내지 않고 알린다: ${edit}`, async ({ page, scenario }) => {
    twoSamsungCharts(scenario);
    cellDrawing(scenario);
    drawInCells(scenario);
    let drawingPuts = 0;
    scenario.on((url, request) => isPut("/api/drawings/")(url, request), () => {
      drawingPuts += 1;
      return { status: 400, body: { error: { code: "bad_request", message: "group: at most 100 characters", reason: null, retryAt: null, manualActionRequired: false } } };
    });
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
    if (edit === "새 드로잉") await drawLine(page, 2);
    else {
      await lockDrawing(page, 2);
    }
    await expect(drawingFailed(page)).toHaveCount(1);
    await page.clock.runFor(6_000);
    expect(drawingPuts).toBe(1);
  });
}

test("닫기 저장의 응답이 오기 전에 되돌리고 그 창에 그려도 드로잉이 그 창 범위로 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  drawInCells(scenario);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let layoutPuts = 0;
  scenario.on((url, request) => isPut("/api/layouts/")(url, request) && layoutPuts++ === 0, async (request) => {
    const body = scenario.documents.saveLayout(request.postDataJSON());
    await gate;
    return { body };
  });
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await clickWindowAction(closeButton(page, "차트 2"));
  const firstResponse = page.waitForResponse((r) => isPut("/api/layouts/")(new URL(r.url()), r.request()));
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.filter((w) => w.kind === "chart").length).toBe(1);
  await undoLatestToast(page);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await drawLine(page, 2);
  await expect.poll(() => stagedDrawings(page)).toBeGreaterThan(0);
  expect(drawingPutCount(scenario)).toBe(0);
  release();
  await firstResponse;
  await expect(topbar(page).getByRole("button", { name: /^레이아웃:/ })).toBeEnabled();
  await page.keyboard.press("Control+s");
  await pollRetried(page, () => scenario.documents.drawings("005930").map((d) => d.scope), { timeout: 15_000 }).toEqual([{ kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: "cell-1" }]);
  expect(drawingPutCount(scenario)).toBe(1);
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("저장하지 못한 레이아웃 사본으로 다시 열어도 서버가 아는 차트 창의 잘못된 드로잉은 바로 알린다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  drawInCells(scenario);
  scenario.on((url, request) => isPut("/api/layouts/")(url, request), () => unavailable);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "스크리너");
  await clickWindowAction(closeButton(page, "스크리너"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.requests.filter((r) => isPut("/api/layouts/")(new URL(r.url()), r)).length).toBeGreaterThan(0);
  let drawingPuts = 0;
  scenario.on((url, request) => isPut("/api/drawings/")(url, request), () => {
    drawingPuts += 1;
    return { status: 400, body: { error: { code: "bad_request", message: "group: at most 100 characters", reason: null, retryAt: null, manualActionRequired: false } } };
  });
  await page.clock.install({ time: scenario.now });
  await page.reload();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(windowHeader(page, "스크리너")).toHaveCount(0);
  await drawLine(page, 2);
  await expect(drawingFailed(page)).toHaveCount(1);
  await page.clock.runFor(6_000);
  expect(drawingPuts).toBe(1);
});

const scopeRejected = { status: 400, body: { error: { code: "bad_request", message: "드로잉 범위의 레이아웃이나 차트 창이 없습니다", reason: null, retryAt: null, manualActionRequired: false } } };

test("새 창 레이아웃이 서버에 닿기 전에 그린 드로잉은 레이아웃이 저장된 뒤에 한 번만 보낸다", async ({ page, scenario }) => {
  drawInCells(scenario);
  let releaseLayout = () => {};
  const layoutGate = new Promise<void>((resolve) => { releaseLayout = resolve; });
  let layoutPuts = 0;
  let layoutAnswered = false;
  scenario.on((url, request) => isPut("/api/layouts/")(url, request) && layoutPuts++ === 0, async (request) => {
    await layoutGate;
    const body = scenario.documents.saveLayout(request.postDataJSON());
    layoutAnswered = true;
    return { body };
  });
  const sentAfterLayout: boolean[] = [];
  scenario.on((url, request) => isPut("/api/drawings/")(url, request), (request) => {
    sentAfterLayout.push(layoutAnswered);
    const value: DrawingInput = request.postDataJSON();
    return scenario.documents.hasScope(value.scope) ? { body: scenario.documents.saveDrawing(value) } : scopeRejected;
  });
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, "차트");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Control+s");
  await pollSaved(() => layoutPuts).toBe(1);
  await drawLine(page, 2);
  await expect.poll(() => stagedDrawings(page)).toBeGreaterThan(0);
  expect(sentAfterLayout).toEqual([]);
  releaseLayout();
  await pollRetried(page, () => scenario.documents.drawings("IDX:001").length, { timeout: 15_000 }).toBe(1);
  expect(sentAfterLayout).toEqual([true]);
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("서버가 반영하고 연결이 끊긴 닫기 저장 뒤 되돌려 그린 드로잉은 다시 보내 저장된다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  drawInCells(scenario);
  let layoutPuts = 0;
  let releaseSecond = () => {};
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  await page.route("**/api/layouts/**", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    layoutPuts += 1;
    if (layoutPuts === 1) {
      scenario.documents.saveLayout(route.request().postDataJSON());
      return route.abort("connectionreset");
    }
    if (layoutPuts === 2) await secondGate;
    return route.fallback();
  });
  let drawingPuts = 0;
  scenario.on((url, request) => isPut("/api/drawings/")(url, request), (request) => {
    drawingPuts += 1;
    const value: DrawingInput = request.postDataJSON();
    return scenario.documents.hasScope(value.scope) ? { body: scenario.documents.saveDrawing(value) } : scopeRejected;
  });
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await clickWindowAction(closeButton(page, "차트 2"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).windows.filter((w) => w.kind === "chart").length).toBe(1);
  await expect(topbar(page).getByRole("button", { name: /^레이아웃:/ }).getByText("저장 실패")).toBeVisible();
  await runCommand(page, "배치 되돌리기");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Control+s");
  const conflict = page.getByRole("alertdialog");
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: "덮어쓰기", exact: true }).click();
  await pollSaved(() => layoutPuts).toBe(2);
  await drawLine(page, 2);
  await expect.poll(() => stagedDrawings(page)).toBeGreaterThan(0);
  expect(drawingPuts).toBe(0);
  await expect(drawingFailed(page)).toHaveCount(0);
  releaseSecond();
  await pollRetried(page, () => scenario.documents.drawings("005930").map((d) => d.scope), { timeout: 15_000 }).toEqual([{ kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: "cell-1" }]);
  expect(drawingPuts).toBe(1);
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("드로잉이 서버에 머무는 사이 그 창을 닫았다 되돌려도 거절된 드로잉을 다시 보내 저장한다", async ({ page, scenario }) => {
  twoSamsungCharts(scenario);
  drawInCells(scenario);
  let layoutPuts = 0;
  let closeApplied = () => {};
  const closeOnServer = new Promise<void>((resolve) => { closeApplied = resolve; });
  let releaseClose = () => {};
  const closeGate = new Promise<void>((resolve) => { releaseClose = resolve; });
  let undoAnswered = false;
  scenario.on((url, request) => isPut("/api/layouts/")(url, request), async (request) => {
    layoutPuts += 1;
    const n = layoutPuts;
    const body = scenario.documents.saveLayout(request.postDataJSON());
    if (n === 1) { closeApplied(); await closeGate; }
    if (n === 2) undoAnswered = true;
    return { body };
  });
  let drawingPuts = 0;
  let drawingJudged = false;
  let releaseDrawing = () => {};
  const drawingGate = new Promise<void>((resolve) => { releaseDrawing = resolve; });
  scenario.on((url, request) => isPut("/api/drawings/")(url, request), async (request) => {
    drawingPuts += 1;
    const value: DrawingInput = request.postDataJSON();
    if (drawingPuts === 1) await closeOnServer;
    const known = scenario.documents.hasScope(value.scope);
    if (drawingPuts === 1) { drawingJudged = true; await drawingGate; }
    return known ? { body: scenario.documents.saveDrawing(value) } : scopeRejected;
  });
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await drawLine(page, 2);
  await pollSaved(() => drawingPuts).toBe(1);
  await clickWindowAction(closeButton(page, "차트 2"));
  const firstResponse = page.waitForResponse((r) => isPut("/api/layouts/")(new URL(r.url()), r.request()));
  await page.keyboard.press("Control+s");
  await pollSaved(() => drawingJudged).toBe(true);
  await undoLatestToast(page);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  releaseClose();
  await firstResponse;
  await expect(topbar(page).getByRole("button", { name: /^레이아웃:/ })).toBeEnabled();
  await page.keyboard.press("Control+s");
  await pollSaved(() => undoAnswered).toBe(true);
  releaseDrawing();
  await pollRetried(page, () => scenario.documents.drawings("005930").map((d) => d.scope), { timeout: 15_000 }).toEqual([{ kind: "cell", layoutId: DEFAULT_LAYOUT_ID, windowId: "cell-1" }]);
  await expect(drawingFailed(page)).toHaveCount(0);
});

test("창 더하기 메뉴와 창 머리의 닫기 버튼을 키보드만으로 쓴다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addButton(page).focus();
  await page.keyboard.press("Enter");
  const palette = page.getByRole("menu", { name: "창 더하기" });
  await expect(palette.getByRole("textbox", { name: "창 종류 찾기" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "차트")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "지수 당일")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(kindItem(page, "차트")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(kindItem(page, "유사 패턴")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(windowHeader(page, "유사 패턴")).toBeVisible();

  await closeButton(page, "유사 패턴").focus();
  await expect(closeButton(page, "유사 패턴")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(windowHeader(page, "유사 패턴")).toHaveCount(0);
  await expect(page.locator(":focus")).not.toHaveJSProperty("tagName", "BODY");
  await expect(toast(page)).toContainText("유사 패턴 창을 닫았습니다");
});
