import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { DrawingInput } from "../src/api/generated/DrawingInput";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, activateWindow, canvasWindow, cell, chartOf, chartPeriods, DEFAULT_LAYOUT_ID, expect, test, pollSaved, windowHeaderById } from "./harness";
import { clickHead } from "./window-grab";

test.use({ clockStart: "20261109100000" });

const NOV9 = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

type Box = { x: number; y: number; width: number; height: number };

const workspace = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const frames = (page: Page) => page.locator("[data-canvas-window]");
const pageScroll = (page: Page) => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
const currentSymbol = (topbar: Locator) => topbar.getByRole("button", { name: "종목·지표·명령 찾기", exact: true });
const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1000 });

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

function twoCharts(scenario: Scenario, watchLink: LayoutWindow["link"] = null) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: watchLink, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart").map((w) => (w.kind === "watchlist" ? { ...w, link: watchLink } : w)),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("기본 레이아웃은 캔버스에 차트·관심종목·스크리너 창을 작업 영역 안에 놓는다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(frames(page)).toHaveCount(3);
  await expect(canvasWindow(page, "cell-0").getByRole("region", { name: /^칸 1: / })).toBeVisible();
  await expect(canvasWindow(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  await expect(canvasWindow(page, "watchlist").getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await expect(canvasWindow(page, "screener").getByRole("complementary", { name: "스크리너" })).toBeVisible();

  const area = await boxOf(workspace(page));
  const chartBox = await boxOf(canvasWindow(page, "cell-0"));
  const watchBox = await boxOf(canvasWindow(page, "watchlist"));
  const topbar = await boxOf(page.getByRole("toolbar", { name: "차트 도구 막대" }));
  const footer = await boxOf(page.getByRole("contentinfo"));
  expect(inside(chartBox, area) && inside(watchBox, area)).toBe(true);
  expect(topbar.y + topbar.height).toBeLessThanOrEqual(area.y);
  expect(footer.y).toBeGreaterThanOrEqual(area.y + area.height);
  expect(footer.y + footer.height).toBeLessThanOrEqual(900);
  expect(await pageScroll(page)).toEqual([0, 0]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(SCREENS, { recursive: true }); await page.screenshot({ path: path.join(SCREENS, "win-shell-default-1440x900.png") }); }
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(() => pageScroll(page)).toEqual([0, 0]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.join(SCREENS, "win-shell-default-1024x768.png") });
});

test("차트 창 두 개는 각자 봉을 그리고, 실시간 봉은 그 종목의 차트에만 반영된다", async ({ page, scenario }) => {
  twoCharts(scenario);
  await page.goto("/");
  const first = cell(page, 1);
  const second = cell(page, 2);
  await expect(first).toHaveAttribute("aria-busy", "false");
  await expect(second).toHaveAttribute("aria-busy", "false");
  await expect(first).toHaveAttribute("aria-label", /삼성전자.* 일$/);
  await expect(second).toHaveAttribute("aria-label", /SK하이닉스.* 주$/);
  await expect.poll(async () => Number(await chartOf(first).getAttribute("data-bar-count"))).toBeGreaterThan(0);
  await expect.poll(async () => Number(await chartOf(second).getAttribute("data-bar-count"))).toBeGreaterThan(0);
  await expect(frames(page)).toHaveCount(4);
  await pollSaved(() => scenario.live.subscriptions().map((s) => s.symbol).sort()).toEqual(["000660", "005930"]);
  const firstClose = await chartOf(first).getAttribute("data-last-close");
  scenario.live.bar("000660", bar(NOV9, 123_400));
  await expect(chartOf(second)).toHaveAttribute("data-last-close", "123400");
  expect(await chartOf(first).getAttribute("data-last-close")).toBe(firstClose);
  scenario.live.bar("005930", bar(NOV9, 56_700));
  await expect(chartOf(first)).toHaveAttribute("data-last-close", "56700");
  await expect(chartOf(second)).toHaveAttribute("data-last-close", "123400");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(SCREENS, { recursive: true }); await page.screenshot({ path: path.join(SCREENS, "win-shell-two-charts-1440x900.png") }); }
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(() => pageScroll(page)).toEqual([0, 0]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.join(SCREENS, "win-shell-two-charts-1024x768.png") });
});

test("둘째 차트를 누르면 위 막대·봉 주기·관심종목·드로잉 수가 둘째 차트를 따르고 드로잉 도구 막대는 칸 밖 한 자리에서 활성 칸에만 적용된다", async ({ page, scenario }) => {
  twoCharts(scenario, "a");
  const lists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: lists.lists.map((list, i) => (i === 0 ? { ...list, symbols: ["000810"] } : list)), revision: lists.revision + 1 });
  const drawing: DrawingInput = { id: "01900000-0000-7000-8000-0000000000c1", symbol: "000660", tool: "hline", points: [{ t: NOV9, price: 100_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "symbol" }, revision: 0 };
  scenario.documents.saveDrawing(drawing);
  await page.goto("/");
  const first = cell(page, 1);
  const second = cell(page, 2);
  const topbar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const firstPeriods = chartPeriods(page, 1);
  const secondPeriods = chartPeriods(page, 2);
  const toolbar = page.getByRole("navigation", { name: "드로잉 도구" });
  await expect(second).toHaveAttribute("aria-busy", "false");
  await expect(topbar.getByRole("group", { name: "봉 주기" })).toHaveCount(0);
  await expect(currentSymbol(topbar)).toContainText("삼성전자");
  const railBox = await boxOf(toolbar);
  const workspaceBox = await boxOf(page.getByRole("main", { name: "작업 영역" }));
  expect(railBox.x + railBox.width).toBeLessThanOrEqual(workspaceBox.x);
  for (const id of ["cell-0", "cell-1"]) expect(inside(railBox, await boxOf(canvasWindow(page, id)))).toBe(false);

  const chartMenu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  const countDrawings = async (cellBox: Box) => {
    await page.mouse.click(cellBox.x + cellBox.width * 0.4, cellBox.y + cellBox.height * 0.45, { button: "right" });
    await expect(chartMenu).toBeVisible();
  };
  await countDrawings(await boxOf(first));
  await expect(chartMenu).not.toContainText(/드로잉/);
  await page.keyboard.press("Escape");
  await expect(chartMenu).toHaveCount(0);
  const area = await boxOf(second);
  await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
  await expect(currentSymbol(topbar)).toContainText("SK하이닉스");
  await expect(firstPeriods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(secondPeriods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(canvasWindow(page, "cell-1")).toHaveAttribute("data-active-cell", "");
  await expect(canvasWindow(page, "cell-0")).not.toHaveAttribute("data-active-cell", "");
  await countDrawings(await boxOf(second));
  await expect(chartMenu).toContainText("드로잉 1개");
  await page.keyboard.press("Escape");
  await expect(chartMenu).toHaveCount(0);
  expect(await boxOf(toolbar)).toEqual(railBox);
  await toolbar.getByRole("button", { name: "추세선", exact: true }).click();
  await expect(toolbar.getByRole("button", { name: "추세선", exact: true })).toHaveAttribute("aria-pressed", "true");
  const spot = await boxOf(second);
  const from = { x: spot.x + spot.width * 0.3, y: spot.y + spot.height * 0.6 };
  const to = { x: spot.x + spot.width * 0.6, y: spot.y + spot.height * 0.4 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await countDrawings(await boxOf(second));
  await expect(chartMenu).toContainText("드로잉 2개");
  await page.keyboard.press("Escape");
  await countDrawings(await boxOf(first));
  await expect(chartMenu).not.toContainText(/드로잉/);
  await page.keyboard.press("Escape");

  await clickHead(page, windowHeaderById(page, "cell-0"));
  await expect(currentSymbol(topbar)).toContainText("삼성전자");
  await expect(canvasWindow(page, "cell-0")).toHaveAttribute("data-active-cell", "");
  await clickHead(page, windowHeaderById(page, "cell-1"));
  await expect(currentSymbol(topbar)).toContainText("SK하이닉스");

  await secondPeriods.getByRole("button", { name: "월", exact: true }).click();
  await expect(second).toHaveAttribute("aria-label", /SK하이닉스.* 월$/);
  await expect(first).toHaveAttribute("aria-label", /삼성전자.* 일$/);
  await expect(secondPeriods.getByRole("button", { name: "월", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(firstPeriods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");

  await activateWindow(page, "관심종목");
  await page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="000810"] [data-main]').click();
  await expect(second).toHaveAttribute("aria-label", /^칸 2: 삼성화재/);
  await expect(first).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
  await expect(currentSymbol(topbar)).toContainText("삼성화재");
});

test("범례 지표 설정 우측 패널은 넓은 차트에서 범례 줄을 가리지 않고, 좁은 폭에서는 오버레이로 전환되며 숨기기·보이기가 동작한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = { v: 2, style: "candle", scale: "normal", compare: [], panels: [{ id: "p-rsi", stretch: 0.25 }], indicators: [
    { id: "ma", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
    { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } },
  ] };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: layout.windows.map((w) => (w.kind === "chart" ? { ...w, symbol: "005930", venue: "combined", period: "D", chartSettings } : w)) });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const row = cell(page).locator('[data-indicator-row="ma"]');
  await row.getByRole("button", { name: /설정 열기/ }).click();
  const panel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveAttribute("data-overlay", "true");
  const rightOfRow = async () => (await boxOf(panel)).x - ((await boxOf(row)).x + (await boxOf(row)).width);
  await expect.poll(rightOfRow).toBeGreaterThanOrEqual(-1);
  await row.hover();
  await row.getByRole("button", { name: /숨기기/ }).click();
  await expect(row.getByRole("button", { name: /보이기/ })).toHaveCount(1);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(panel).toHaveAttribute("data-overlay", "true");
  await panel.getByRole("button", { name: "지표 보이기", exact: true }).click();
  await row.hover();
  await expect(row.getByRole("button", { name: /숨기기/ })).toHaveCount(1);
});

test("Alt+W는 관심종목 창을 앞으로 올린다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "스크리너");
  await cell(page).focus();
  await page.keyboard.press("Alt+KeyW");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
});

test("작은 데스크톱 창에서도 문서가 넘치지 않는다", async ({ page, scenario }) => {
  twoCharts(scenario);
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 300 }]) {
    await page.setViewportSize(size);
    await expect.poll(() => pageScroll(page)).toEqual([0, 0]);
    const area = await boxOf(workspace(page));
    for (const header of await page.locator("[data-window-header]").all()) expect(inside(await boxOf(header), area)).toBe(true);
  }
});

test("휴대폰 화면은 홈·사이트 머리와 종목 페이지의 머리·봉 주기 칩·차트를 보인다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(workspace(page)).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeHidden();
  await expect(page.getByRole("contentinfo")).toBeHidden();
  expect(await pageScroll(page)).toEqual([0, 0]);

  await page.goto("/?screen=stock");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "봉 주기" })).toBeVisible();
  await expect(cell(page)).toBeVisible();
  await expect(workspace(page)).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeHidden();
  await expect(page.getByRole("contentinfo")).toBeHidden();
  expect(await pageScroll(page)).toEqual([0, 0]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(SCREENS, { recursive: true }); await page.screenshot({ path: path.join(SCREENS, "win-shell-phone-390x844.png") }); }
});

const closeOf = (page: Page, id: string) => windowHeaderById(page, id).getByRole("button", { name: /닫기$/ });
const maximizeOf = (page: Page, id: string) => windowHeaderById(page, id).getByRole("button", { name: /크게 보기$/ });
const resizeMarkOpacity = (page: Page, id: string) => canvasWindow(page, id).locator(".window-resize-se").evaluate((handle) => getComputedStyle(handle, "::after").opacity);

test("창 조작은 활성 창이어도 포인터·키보드 초점이 있을 때만 보이고 크기 표식은 활성 창이거나 포인터·초점이 있을 때 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);
  const idle = closeOf(page, "watchlist");
  await expect(maximizeOf(page, "cell-0")).toHaveCSS("opacity", "0");
  await expect.poll(() => resizeMarkOpacity(page, "cell-0")).not.toBe("0");
  await expect(idle).toHaveCSS("opacity", "0");
  await expect.poll(() => resizeMarkOpacity(page, "watchlist")).toBe("0");
  await expect(windowHeaderById(page, "watchlist").locator("[data-head-slot=title]")).toHaveCSS("opacity", "1");

  await canvasWindow(page, "watchlist").locator(".window-panel").hover();
  await expect(idle).toHaveCSS("opacity", "1");
  await expect.poll(() => resizeMarkOpacity(page, "watchlist")).not.toBe("0");
  await page.mouse.move(2, 2);
  await expect(idle).toHaveCSS("opacity", "0");

  await page.keyboard.press("Shift");
  await canvasWindow(page, "watchlist").locator(".window-panel button").first().focus();
  await expect(idle).toHaveCSS("opacity", "1");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(idle).toHaveCSS("opacity", "0");

  await page.keyboard.press("Shift");
  await windowHeaderById(page, "watchlist").focus();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(canvasWindow(page, "watchlist")).toHaveAttribute("data-active-window", "");
  await expect(idle).toHaveCSS("opacity", "0");
  await expect.poll(() => resizeMarkOpacity(page, "watchlist")).not.toBe("0");
  await expect(maximizeOf(page, "cell-0")).toHaveCSS("opacity", "0");
});

test.describe("터치 화면", () => {
  test.use({ hasTouch: true });

  test("창 머리 조작과 크기 표식은 활성 창이 아니어도 늘 보인다", async ({ page }) => {
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await expect(closeOf(page, "watchlist")).toHaveCSS("opacity", "1");
    await expect.poll(() => resizeMarkOpacity(page, "watchlist")).not.toBe("0");
  });
});
