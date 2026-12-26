import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, openChart, pollSaved, reloadChart, saveLayout, test, withFirstChart, type Scenario } from "./harness";
import { detailRegion, legendCard, openGearDetail, openPanelPlace, openSettingsFromLegend, rightPanel } from "./indicator-ui";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100030", viewport: { width: 1280, height: 800 } });

const line = (id: string, spec: object, color: string, panel = "price") => ({ id, spec, panel, visible: true, style: { colors: [color], width: 2 } });
const MA20 = line("m20", { kind: "ma", method: "sma", period: 20 }, "ind-2");
const MA60 = line("m60", { kind: "ma", method: "sma", period: 60 }, "ind-4");
const BOLLINGER = line("bb", { kind: "bollinger", period: 20, k: 2 }, "ind-6");
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p2", visible: true, style: { colors: ["ind-1", "ind-3", "ind-5"], width: 1 } };
const MACD_PANEL = { id: "p2", stretch: 1 };
const RSI = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p3", visible: true, style: { colors: ["ind-7"], width: 1 } };
const RSI_PANEL = { id: "p3", stretch: 1 };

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

  await expect(fast).toHaveText("25");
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

const pop = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const rowsOf = (page: Page) => page.locator("[data-indicator-row], [data-indicator-group]");

async function whiteTheme(page: Page) {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("tab", { name: /^화면/ }).click();
  await dialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test("숫자를 누르면 바로 아래 작은 팝오버에서 값·굵기를 바꾸고 톱니 팝오버는 열리지 않는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const number = token(page, "m20", "period");

  await number.click();

  const popover = pop(page, /^이동평균 \d+ 기간$/);
  const input = popover.getByRole("textbox", { name: "기간" });
  await expect(input).toBeFocused();
  await expect(rightPanel(page)).toBeHidden();
  const below = (await popover.boundingBox())!.y - (await number.boundingBox())!.y;
  expect(below).toBeGreaterThan(0);
  expect(below).toBeLessThan(40);
  await evidence(page, "pop-value-dark");
  await input.fill("60");
  await expect(number).toHaveText("60");
  await popover.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.frameProbe.snapshot())).filter((series) => series.type === "Custom").map((series) => series.style.width)).toContain(3);
  const before = (await colorsOf(page))[0];
  await expect(popover.getByRole("group", { name: "색상표", exact: true })).toHaveCount(0);
  await popover.getByRole("button", { name: /^선 색/ }).click();
  await popover.getByRole("group", { name: "색상표", exact: true }).getByRole("button", { name: /^빨강 / }).first().click();
  await expect.poll(async () => (await colorsOf(page))[0]).not.toBe(before);
  await page.keyboard.press("Escape");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 60 }]);
});

test("작은 팝오버는 화이트 테마에서도 같은 자리에 열린다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await whiteTheme(page);

  await token(page, "m20", "period").click();

  await expect(pop(page, "이동평균 20 기간")).toBeVisible();
  await evidence(page, "pop-value-white");
});

test("작은 팝오버는 같은 숫자 다시 누르기, 바깥 누르기, Esc로 각각 닫힌다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const number = token(page, "m20", "period");
  const popover = pop(page, "이동평균 20 기간");

  await number.click();
  await expect(popover).toBeVisible();
  await number.click();
  await expect(popover).toBeHidden();

  await number.click();
  await expect(popover).toBeVisible();
  await page.mouse.click(700, 500);
  await expect(popover).toBeHidden();

  await number.click();
  await expect(popover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(number).toBeFocused();
});

test("톱니 팝오버가 열려 있을 때 범례 숫자를 누르면 톱니는 닫히고 작은 팝오버가 열린다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await page.locator('[data-chart-panel-toggle]').first().click();
  await expect(rightPanel(page)).toBeVisible();

  await token(page, "m20", "period").click();

  await expect(rightPanel(page)).toBeHidden();
  await expect(pop(page, "이동평균 20 기간")).toBeVisible();
});

test("단순을 지수로 바꿔 선이 묶음을 옮겨도 팝오버는 닫히지 않고 새 숫자 아래에 붙는다", async ({ page, scenario }) => {
  seed(scenario, [MA20, MA60]);
  await open(page);
  await groupNumber(page, "m20").click();
  const popover = pop(page, "이동평균 20 기간");

  await popover.getByRole("group", { name: "계산 방식" }).getByRole("button", { name: "지수" }).click();

  await expect(row(page, "m20")).toContainText("이동평균 지수");
  const renamed = pop(page, /^지수이동평균 20 기간$|^이동평균 20 기간$|^이동평균 지수 20 기간$/);
  await expect(renamed).toBeVisible();
  await expect.poll(async () => (await renamed.boundingBox())!.y - (await token(page, "m20", "period").boundingBox())!.y).toBeLessThan(40);
});

test("작은 팝오버에서 이동평균 선을 지운다", async ({ page, scenario }) => {
  seed(scenario, [MA20, MA60]);
  await open(page);
  await groupNumber(page, "m60").click();

  await pop(page, "이동평균 60 기간").getByRole("button", { name: "이 선 지우기" }).click();

  await expect(rowsOf(page)).toHaveCount(1);
  await expect(token(page, "m20", "period")).toHaveText("20");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }]);
});

test("지표 이름을 누르면 작은 팝오버에서 끈다", async ({ page, scenario }) => {
  seed(scenario, [MA20, BOLLINGER]);
  await open(page);

  await row(page, "bb").locator("[data-indicator-edit]").click();
  await pop(page, "볼린저 밴드 20 2").getByRole("button", { name: "끄기", exact: true }).click();

  await expect(row(page, "bb")).toHaveCount(0);
  await expect(page.getByText("지표를 지웠습니다")).toBeVisible();
});

test("이동평균 묶음의 이름을 누르면 선 설정 카드가 열리고 그 묶음을 모두 끈다", async ({ page, scenario }) => {
  seed(scenario, [MA20, MA60, BOLLINGER]);
  await open(page);
  const groupName = page.getByRole("button", { name: "이동평균 설정 열기", exact: true });

  await groupName.click();
  await expect(detailRegion(page, "이동평균 설정")).toBeVisible();
  await expect(rightPanel(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(legendCard(page)).toBeHidden();

  await groupName.click();
  await pop(page, "이동평균").getByRole("button", { name: "끄기", exact: true }).click();
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(row(page, "bb")).toBeVisible();
});

test("이동평균 줄의 ＋를 누르면 안 쓴 기간의 선이 늘고 그 선의 팝오버가 열린다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await row(page, "m20").hover();

  await page.getByRole("button", { name: "이동평균 선 추가" }).click();

  const popover = pop(page, "이동평균 5 기간");
  await expect(popover.getByRole("textbox", { name: "기간" })).toBeFocused();
  await expect(page.locator("[data-indicator-group-item]")).toHaveText(["20", "5"]);
  await page.keyboard.press("Escape");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }, { kind: "ma", method: "sma", period: 5 }]);
});

const panelsOf = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators.map((item) => item.panel);

test("범례 카드에서 하나 더, 숨기기, 처음 값으로, 지우기를 한다", async ({ page, scenario }) => {
  seed(scenario, [BOLLINGER]);
  await open(page);
  const detail = await openSettingsFromLegend(page, "bb");

  await detail.locator('input[data-field="period"]').fill("30");
  await expect(token(page, "bb", "period")).toHaveText("30");
  await detail.getByRole("button", { name: "처음 값으로" }).click();
  await expect(token(page, "bb", "period")).toHaveText("20");

  await detail.getByRole("button", { name: "지표 숨기기" }).click();
  await expect.poll(async () => (await lines(page)).length).toBe(0);
  await detail.getByRole("button", { name: "지표 보이기" }).click();

  await detail.getByRole("button", { name: "＋ 하나 더" }).click();
  await expect(rowsOf(page)).toHaveCount(2);
  await detailRegion(page, /볼린저 밴드/).getByRole("button", { name: "지표 지우기" }).click();
  await expect(rowsOf(page)).toHaveCount(1);
});

test("범례 카드의 패널 묶음에서 위 패널과 합치고 새 패널로 나눈다", async ({ page, scenario }) => {
  seed(scenario, [MACD, RSI], [MACD_PANEL, RSI_PANEL]);
  await open(page);
  const detail = await openPanelPlace(page, "RSI");

  await detail.getByRole("button", { name: "위 패널과 합치기" }).click();
  await saveLayout(page);
  await pollSaved(() => panelsOf(scenario)).toEqual(["p2", "p2"]);

  await openPanelPlace(page, "RSI");
  await detailRegion(page, /RSI/).getByRole("button", { name: "새 패널로 나누기" }).click();
  await saveLayout(page);
  await pollSaved(() => new Set(panelsOf(scenario)).size).toBe(2);
});

test("빠르게 끌어 허용 범위를 넘으면 범위 끝 값에서 멈춘다", async ({ page, scenario }) => {
  seed(scenario, [MACD], [MACD_PANEL]);
  await open(page);
  const fast = token(page, "macd", "fast");
  const from = await grab(page, fast);
  await page.mouse.move(from.x + 40, from.y);
  await expect(fast).toHaveText("19");

  await page.mouse.move(from.x + 300, from.y);
  await page.mouse.up();

  await expect(fast).toHaveText("25");
});

test("소수 둘째 자리 값은 끌었다가 제자리에 놓으면 그대로이고, 방향키로 0.1씩 바뀐다", async ({ page, scenario }) => {
  seed(scenario, [line("bb", { kind: "bollinger", period: 20, k: 2.25 }, "ind-6")]);
  await open(page);
  const deviation = token(page, "bb", "k");
  const from = await grab(page, deviation);
  await slide(page, from, 30);
  await expect(deviation).toHaveText("2.75");
  await slide(page, from, 0);
  await page.mouse.up();
  await expect(page.locator("[data-scrubbing]")).toHaveCount(0);
  await expect(deviation).toHaveText("2.25");

  await deviation.press("ArrowRight");
  await expect(deviation).toHaveText("2.35");
});

test("작은 팝오버에 다른 칸과 맞지 않는 값을 적으면 까닭을 알린다", async ({ page, scenario }) => {
  seed(scenario, [MACD], [MACD_PANEL]);
  await open(page);
  await token(page, "macd", "fast").click();
  const popover = page.locator("[data-legend-pop]");
  const input = popover.getByRole("textbox", { name: "빠른 기간" });

  await input.fill("30");

  await expect(popover).toContainText("느린 기간: fast보다 커야 합니다.");
  await expect(input).toHaveAttribute("aria-invalid", "true");
});

const uncovered = (input: Locator) => input.evaluate((node) => {
  const box = node.getBoundingClientRect();
  return [box.top + 1, box.bottom - 1].every((y) => document.elementFromPoint(box.left + box.width / 2, y) === node);
});

test("낮은 화면에서 이동평균 카드의 마지막 선 입력 칸은 바닥 줄에 가리지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  seed(scenario, [5, 10, 20, 60, 120, 200, 240, 300].map((period, i) => line(`m${period}`, { kind: "ma", method: "sma", period }, `ind-${(i % 7) + 1}`)));
  await open(page);
  await openGearDetail(page, "이동평균");

  const input = legendCard(page).locator('[data-ma-line="m300"] input[data-field="period"]');
  await input.focus();
  await expect.poll(() => uncovered(input)).toBe(true);
});

test("낮은 화면에서 일목균형표 카드의 선행 이동 입력 칸은 바닥 줄에 가리지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  seed(scenario, [line("ichi", { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "ind-1")]);
  await open(page);
  await openSettingsFromLegend(page, "ichi");

  const input = legendCard(page).locator('input[data-field="displacement"]');
  await input.focus();
  await expect.poll(() => uncovered(input)).toBe(true);
});
