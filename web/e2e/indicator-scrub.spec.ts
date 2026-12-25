import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, openChart, pollSaved, reloadChart, saveLayout, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100030", viewport: { width: 1280, height: 800 } });

const line = (id: string, spec: object, color: string, panel = "price") => ({ id, spec, panel, visible: true, style: { colors: [color], width: 2 } });
const MA20 = line("m20", { kind: "ma", method: "sma", period: 20 }, "ind-2");
const MA60 = line("m60", { kind: "ma", method: "sma", period: 60 }, "ind-4");
const BOLLINGER = line("bb", { kind: "bollinger", period: 20, k: 2 }, "ind-6");
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p2", visible: true, style: { colors: ["ind-1", "ind-3", "ind-5"], width: 1 } };
const MACD_PANEL = { id: "p2", stretch: 1 };

function seed(scenario: Scenario, indicators: object[], panels: object[] = []) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels };
  scenario.documents.saveLayout({ id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

const specs = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators.map((item) => item.spec);

async function open(page: Page) {
  await page.addInitScript(installFrameProbe);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await lines(page)).length).toBeGreaterThan(0);
}

async function lines(page: Page) {
  const snapshot = await page.evaluate(() => window.frameProbe.snapshot());
  return snapshot.filter((series) => series.visible && series.type === "Custom" && series.data.length > 0).map((series) => ({ color: series.style.color, last: JSON.stringify(series.data.at(-1)) }));
}

const colorsOf = async (page: Page) => (await lines(page)).map((series) => series.color);
const row = (page: Page, id: string) => page.locator(`[data-indicator-row="${id}"]`);
const token = (page: Page, id: string, key: string) => row(page, id).locator(`[data-indicator-token="${key}"]`);
const groupNumber = (page: Page, id: string) => page.locator(`[data-indicator-group-item="${id}"]`);

async function grab(page: Page, target: Locator): Promise<{ x: number; y: number }> {
  const box = (await target.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  return from;
}

async function slide(page: Page, from: { x: number; y: number }, dx: number) {
  await page.mouse.move(from.x + dx, from.y, { steps: 6 });
}

async function scrub(page: Page, target: Locator, dx: number) {
  const from = await grab(page, target);
  await slide(page, from, dx);
  await page.mouse.up();
}

const evidence = (page: Page, name: string) =>
  process.env.EVIDENCE_DIR ? page.screenshot({ path: `${process.env.EVIDENCE_DIR}/${name}.png` }) : Promise.resolve(null);

test("범례 숫자를 끌면 끄는 동안 선과 숫자가 함께 바뀌고, 새로 고쳐도 남는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const before = (await lines(page))[0]!.last;

  const from = await grab(page, token(page, "m20", "period"));
  await slide(page, from, 36);

  await expect(token(page, "m20", "period")).toHaveText("26");
  await expect.poll(async () => (await lines(page))[0]!.last).not.toBe(before);
  await evidence(page, "drag-during");
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await evidence(page, "drag-after");

  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 26 }]);
  await reloadChart(page);
  await expect(token(page, "m20", "period")).toHaveText("26");
});

test("한 번 끈 것은 직전에 바꾼 것이 있어도 Ctrl+Z 한 번으로 끌기 전 값이 된다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const period = token(page, "m20", "period");
  await period.press("ArrowRight");
  await expect(period).toHaveText("21");

  await scrub(page, period, 30);
  await expect(period).toHaveText("26");
  await expect(period).toBeFocused();
  await page.keyboard.press("Control+z");

  await expect(period).toHaveText("21");
  await page.keyboard.press("Control+z");
  await expect(period).toHaveText("20");
});

test("끄는 동안 그 선만 또렷하고 놓으면 모두 원래 색이 된다", async ({ page, scenario }) => {
  seed(scenario, [MA20, BOLLINGER]);
  await open(page);
  await expect.poll(async () => (await lines(page)).length).toBe(4);
  const resting = await colorsOf(page);

  const from = await grab(page, token(page, "m20", "period"));
  await slide(page, from, 36);
  await expect.poll(async () => (await colorsOf(page)).filter((color, i) => color === resting[i]).length).toBe(1);
  await evidence(page, "drag-focus");
  await page.mouse.up();

  await expect.poll(() => colorsOf(page)).toEqual(resting);
});

test("끄는 중 Esc를 누르면 끌기 전 값으로 돌아가고 되돌릴 것이 남지 않는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const period = token(page, "m20", "period");
  const from = await grab(page, period);
  await slide(page, from, 36);
  await expect(period).toHaveText("26");

  await page.keyboard.press("Escape");

  await expect(period).toHaveText("20");
  await slide(page, from, 60);
  await page.mouse.up();
  await expect(period).toHaveText("20");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByText("지표·차트 설정 변경을 되돌렸습니다")).toHaveCount(0);
});

test("MACD 빠른 기간은 끌어도 느린 기간 앞에서 멈춘다", async ({ page, scenario }) => {
  seed(scenario, [MACD], [MACD_PANEL]);
  await open(page);
  const fast = token(page, "macd", "fast");
  const from = await grab(page, fast);
  await page.mouse.move(from.x + 72, from.y, { steps: 12 });
  await expect(fast).toHaveText("24");
  await page.mouse.move(from.x + 300, from.y, { steps: 1 });
  await page.mouse.up();

  await expect(fast).toHaveText("24");
  await expect(token(page, "macd", "slow")).toHaveText("26");
});

test("숫자에 초점을 두고 좌우 방향키를 누르면 한 칸씩 바뀐다", async ({ page, scenario }) => {
  seed(scenario, [BOLLINGER]);
  await open(page);
  const period = token(page, "bb", "period");
  const k = token(page, "bb", "k");

  await period.press("ArrowRight");
  await expect(period).toHaveText("21");
  await period.press("ArrowLeft");
  await expect(period).toHaveText("20");
  await k.press("ArrowRight");
  await expect(k).toHaveText("2.1");
  await expect(k).toBeFocused();
});

test("이동평균 묶음의 숫자도 끌면 그 선만 바뀐다", async ({ page, scenario }) => {
  seed(scenario, [MA20, MA60]);
  await open(page);
  await scrub(page, groupNumber(page, "m60"), -36);

  await expect(groupNumber(page, "m60")).toHaveText("46");
  await expect(groupNumber(page, "m20")).toHaveText("20");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("범례 줄 순서는 Alt+아래 화살표와 줄 끌기로 그대로 바뀐다", async ({ page, scenario }) => {
  seed(scenario, [MA20, BOLLINGER]);
  await open(page);
  const order = () => page.locator("[data-indicator-row]").evaluateAll((rows) => rows.map((item) => item.getAttribute("data-indicator-row")));
  await expect.poll(order).toEqual(["m20", "bb"]);

  await row(page, "m20").locator("[data-indicator-edit]").press("Alt+ArrowDown");
  await expect.poll(order).toEqual(["bb", "m20"]);

  const from = (await row(page, "m20").locator(".indicator-swatch").boundingBox())!;
  const to = (await row(page, "bb").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(order).toEqual(["m20", "bb"]);
});
