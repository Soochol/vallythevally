import { undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, expectMenuOpened, firstChart, pickChartPeriod, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { closeGear, detailRegion, legendCard, openAdd, openGearDetail, openSettingsFromLegend, rightPanel } from "./indicator-ui";
import { openSystemSettings } from "./system-menu";
import { layoutTrigger, addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109100030" });

const settings = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings);
const specs = (scenario: Scenario) => settings(scenario).indicators.map((item) => item.spec);
const line = (id: string, spec: object, color: string, panel = "price") => ({ id, spec, panel, visible: true, style: { colors: [color], width: 1 } });
const MA20 = line("m20", { kind: "ma", method: "sma", period: 20 }, "ind-2");
const VOLUME = line("vol", { kind: "volume", maPeriod: null }, "ind-1", "p1");
const RSI = line("rsi", { kind: "rsi", period: 14, signal: null }, "ind-4", "p2");

function seed(scenario: Scenario, indicators: object[], panels: object[] = []) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels };
  scenario.documents.saveLayout({ id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const row = (page: Page, id: string) => page.locator(`[data-indicator-row="${id}"]`);
const addDialog = rightPanel;
const addInput = (page: Page) => addDialog(page).getByRole("combobox", { name: "지표·비교 찾기" });
const kindOption = (page: Page, name: string) => addDialog(page).getByRole("option", { name, exact: true });
const onChart = (page: Page, name: string) => kindOption(page, name).getByText(/^차트에/);
const headerToggle = (page: Page) => page.locator("[data-canvas-window]").first().getByRole("button", { name: "지표·설정", exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });

async function saveLayout(page: Page) {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.keyboard.press("Control+s");
}

test("두 탭은 같은 자리와 크기를 쓰고 머리를 끌어 옮기되 화면 밖으로 나가지 않으며 바깥을 누르면 닫힌다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await headerToggle(page).click();
  const dialog = addDialog(page);
  await expect(dialog).toBeVisible();
  await expect(addInput(page)).toBeFocused();
  await expectMenuOpened(dialog);
  const viewport = page.viewportSize()!;
  const start = (await dialog.boundingBox())!;
  expect(start.width).toBe(412);
  expect(start.height).toBe(560);
  const settingsTab = dialog.getByRole("tab", { name: "차트 설정", exact: true });
  await settingsTab.click();
  await expect(settingsTab).toHaveAttribute("aria-selected", "true");
  expect(await dialog.boundingBox()).toEqual(start);

  const head = dialog.locator(".ind-win-head");
  const grip = (await head.boundingBox())!;
  const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 60, { steps: 4 });
  await page.mouse.up();
  const moved = (await dialog.boundingBox())!;
  expect(moved.x).toBeCloseTo(start.x + 120, 0);
  expect(moved.y).toBeCloseTo(start.y + 60, 0);
  await dialog.getByRole("tab", { name: /^지표/ }).click();
  await expect(addInput(page)).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(moved);

  await page.mouse.move(from.x + 120, from.y + 60);
  await page.mouse.down();
  await page.mouse.move(viewport.width - 1, viewport.height - 1, { steps: 4 });
  await page.mouse.up();
  const clamped = (await dialog.boundingBox())!;
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(viewport.width);
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(viewport.height);

  await page.mouse.click(20, viewport.height - 20);
  await expect(dialog).toBeHidden();
  await headerToggle(page).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(headerToggle(page)).toBeFocused();
});

test("방향키로 탭을 옮기고 Esc로 닫으면 연 단추로 초점이 돌아간다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await headerToggle(page).click();
  const tab = addDialog(page).getByRole("tab", { name: /^지표/ });
  await tab.focus();
  await page.keyboard.press("ArrowRight");
  const settingsTab = addDialog(page).getByRole("tab", { name: "차트 설정", exact: true });
  await expect(settingsTab).toBeFocused();
  await expect(settingsTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(addDialog(page)).toBeHidden();
  await expect(headerToggle(page)).toBeFocused();
});

const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

test("줄을 누르면 창을 연 채 바로 넣고, 알림의 되돌리기는 방금 넣은 것만 지운다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await openAdd(page);
  await expect(onChart(page, "RSI")).toHaveCount(0);
  const list = addDialog(page).locator(".ind-find-scroll");
  const listHeight = (await list.boundingBox())!.height;
  await kindOption(page, "RSI").click();
  await expect(onChart(page, "RSI")).toHaveText("차트에 있음");
  const notice = addDialog(page).getByText("‘RSI 14’ 지표를 넣었습니다", { exact: true });
  const undo = addDialog(page).getByRole("button", { name: "되돌리기", exact: true });
  await expect(notice).toBeVisible();
  expect((await list.boundingBox())!.height).toBe(listHeight);
  await kindOption(page, "RSI").click();
  await expect(onChart(page, "RSI")).toHaveText("차트에 2개");
  await expect(addDialog(page)).toBeVisible();
  await undo.click();
  await expect(onChart(page, "RSI")).toHaveText("차트에 있음");
  await expect(notice).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  await expect(addInput(page)).toBeFocused();
  expect((await list.boundingBox())!.height).toBe(listHeight);
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }, { kind: "rsi", period: 14, signal: null }]);
});

test("이동평균은 차트에 없는 기간으로 넣고, 이평 45는 45로 넣으며, 있는 기간은 늘리지 않고 범례 줄을 밝힌다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await openAdd(page);
  await kindOption(page, "이동평균").click();
  await addInput(page).fill("이평 45");
  await addInput(page).press("Enter");
  await expect(addInput(page)).toHaveValue("");
  const flashed = page.locator("[data-cell] [data-flash]");
  await expect(flashed).toHaveCount(0);
  await addInput(page).fill("이평 45");
  await addInput(page).press("Enter");
  await expect(addDialog(page).getByText("이미 차트에 있습니다", { exact: true })).toBeVisible();
  await expect(addDialog(page).getByRole("button", { name: "되돌리기", exact: true })).toHaveCount(0);
  await expect(flashed).toHaveCount(1);
  await expect(flashed).toHaveText(/45/);
  await expect(flashed).toHaveCount(0);
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "ma", method: "sma", period: 5 },
    { kind: "ma", method: "sma", period: 45 },
  ]);
});

test("숫자 설정이 없는 지표는 다시 눌러도 늘리지 않고 범례의 그 줄을 밝힌다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await openAdd(page);
  await kindOption(page, "외국인 순매수").click();
  await expect(onChart(page, "외국인 순매수")).toHaveText("차트에 있음");
  await expect(page.locator("[data-cell] [data-indicator-row]", { hasText: "외국인" })).toBeVisible();
  await kindOption(page, "외국인 순매수").click();
  await expect(page.locator("[data-cell] [data-indicator-row][data-flash]")).toContainText("외국인");
  await expect(onChart(page, "외국인 순매수")).toHaveText("차트에 있음");
  await saveLayout(page);
  await pollSaved(() => specs(scenario).map((spec) => spec.kind)).toEqual(["ma", "foreignFlow"]);
});

test("마우스나 방향키로 골라도 차트는 그대로이고 누를 때만 지표를 그린다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await page.addInitScript(installFrameProbe);
  await open(page);
  const drawn = async () => (await probeSeries(page)).filter((series) => series.type === "Custom" && series.data.length > 0).length;
  await expect.poll(drawn).toBeGreaterThan(0);
  const before = await drawn();
  await openAdd(page);
  await expect.poll(drawn).toBe(before);
  await kindOption(page, "볼린저 밴드").hover();
  await expect(kindOption(page, "볼린저 밴드")).toHaveAttribute("data-current", "true");
  await twoFrames(page);
  expect(await drawn()).toBe(before);
  await addInput(page).press("ArrowDown");
  await expect(kindOption(page, "일목균형표")).toHaveAttribute("data-current", "true");
  await twoFrames(page);
  expect(await drawn()).toBe(before);
  await kindOption(page, "볼린저 밴드").click();
  await expect.poll(drawn).toBeGreaterThan(before);
  await saveLayout(page);
  await pollSaved(() => specs(scenario).map((spec) => spec.kind)).toEqual(["ma", "bollinger"]);
});

test("Esc는 범례 카드를 닫기만 하고 바꾼 값을 남기며, 바꾸기 전으로는 연 때의 값으로 돌린다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail.getByRole("button", { name: "바꾸기 전으로", exact: true })).toHaveCount(0);
  await detail.locator('input[data-field="period"]').fill("21");
  await expect(row(page, "rsi")).toContainText("RSI 21");
  await detail.getByRole("button", { name: "바꾸기 전으로", exact: true }).click();
  await expect(row(page, "rsi")).toContainText("RSI 14");
  await detail.locator('input[data-field="period"]').fill("9");
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await closeGear(page);
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 9, signal: null },
  ]);
});

test("Ctrl+Z는 범례 카드에서 바꾼 지표 설정을 되돌리고 알린다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");
  await detail.locator('input[data-field="period"]').fill("9");
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await closeGear(page);
  await cell(page).focus();
  await page.keyboard.press("Control+z");
  await expect(row(page, "rsi")).toContainText("RSI 14");
  await expect(page.getByText("지표·차트 설정 변경을 되돌렸습니다")).toBeVisible();
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 14, signal: null },
  ]);
});

test("범례에서 끈 지표를 창에서 다시 넣으면 마지막 설정으로 돌아온다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openGearDetail(page, "RSI");
  await detailRegion(page, "RSI 14 설정").locator('input[data-field="period"]').fill("7");
  await expect(row(page, "rsi")).toContainText("RSI 7");
  await legendCard(page).getByRole("button", { name: "지표 지우기", exact: true }).click();
  await expect(legendCard(page)).toBeHidden();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }]);
  await openAdd(page);
  await kindOption(page, "RSI").click();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }, { kind: "rsi", period: 7, signal: null }]);
});

test("입력으로 숫자까지 적으면 Enter가 그 지표를 더하고 창은 그대로 둔다", async ({ page, scenario }) => {
  seed(scenario, []);
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("i");
  for (const query of ["이평 7", "bb 12 2", "rsi 9"]) {
    await addInput(page).fill(query);
    await addInput(page).press("Enter");
    await expect(addInput(page)).toHaveValue("");
    await expect(addDialog(page)).toBeVisible();
  }
  await addInput(page).press("Escape");
  await expect(addDialog(page)).toBeHidden();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 7 },
    { kind: "bollinger", period: 12, k: 2 },
    { kind: "rsi", period: 9, signal: null },
  ]);
  await pollSaved(() => specs(scenario).length).toBe(3);
});

test("위 막대에는 지표 단추가 없고 단축키로 지표 더하기 창을 열고 닫으며, 범례에는 ＋지표 단추가 없다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await expect(cell(page).locator("[data-indicator-add]")).toHaveCount(0);
  await expect(toolbar(page).getByRole("group", { name: "차트 개별 설정" })).toHaveCount(0);
  await cell(page).focus();
  await page.keyboard.press("i");
  await expect(addDialog(page)).toBeVisible();
  await expect(kindOption(page, "이동평균")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(addDialog(page)).toBeHidden();
  await cell(page).focus();
  await page.keyboard.press("i");
  await expect(kindOption(page, "이동평균")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(addDialog(page)).toBeHidden();
  await row(page, "m20").locator("[data-indicator-edit]").click();
  await expect(detailRegion(page, "이동평균 설정")).toBeVisible();
});

test("차트 머리의 지표·설정 단추가 창을 열고 차트 설정 탭에서 바꾼 값이 남는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await expect(cell(page).locator("[data-chart-settings-open]")).toHaveCount(0);
  await expect(headerToggle(page)).toHaveText("");
  await headerToggle(page).hover();
  await expect(page.getByRole("tooltip")).toHaveText("지표와 차트 설정");
  await headerToggle(page).click();
  const panel = rightPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("tab", { name: /^지표/ })).toContainText("1");
  await expect(panel.getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "차트 설정", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("tab", { name: "차트 설정", exact: true })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).style).toBe("line");
  await headerToggle(page).click();
  await expect(panel.getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("범례 카드의 자세히에는 패널 합치기와 나누기가 있고 합쳐진 패널의 Y축을 고른다", async ({ page, scenario }) => {
  seed(scenario, [VOLUME, { ...RSI, panel: "p1" }], [{ id: "p1", stretch: 1 }]);
  await open(page);
  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");
  await detail.getByRole("button", { name: /자세히/ }).click();
  await expect(detail.getByRole("group", { name: "패널 자리" })).toHaveCount(0);
  await expect(detail.getByRole("group", { name: "패널 합치기와 나누기" }).getByRole("button", { name: "새 패널로 나누기", exact: true })).toBeEnabled();
  await expect(detail.getByRole("group", { name: "패널 순서와 접기" })).toBeVisible();
  await detail.getByRole("group", { name: "Y축" }).getByRole("button", { name: "왼쪽", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "rsi")?.axis).toBe("left");
});

test("지표·설정 창, 범례 카드, 시스템 설정은 우클릭 메뉴와 같은 면을, 단축키 창은 --overlay 면을 쓴다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const bg = (locator: ReturnType<Page["locator"]>) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);

  const resolvedVar = (name: string) => page.evaluate((variable) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${variable})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, name);
  const overlay = await resolvedVar("--overlay");

  await headerToggle(page).click();
  const win = rightPanel(page);
  await expect(win).toBeVisible();
  expect(await bg(win)).toBe(await resolvedVar("--menu-drop-bg"));
  await win.getByRole("tab", { name: "차트 설정", exact: true }).click();
  expect(await bg(win.locator(".pop-frame-foot"))).toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(win).toBeHidden();

  await openGearDetail(page, "이동평균");
  expect(await bg(legendCard(page))).toBe(await resolvedVar("--menu-drop-bg"));
  await closeGear(page);

  await layoutTrigger(page).focus();
  await page.keyboard.press("Shift+Slash");
  const hotkeys = page.getByRole("dialog", { name: "단축키", exact: true });
  await expect(hotkeys).toBeVisible();
  expect(await bg(hotkeys)).toBe(overlay);
  await page.keyboard.press("Escape");
  await expect(hotkeys).toBeHidden();

  await openSystemSettings(page);
  const system = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(system).toBeVisible();
  for (const drop of [".sys-nav", ".sys-pane"]) expect(await bg(system.locator(drop))).toBe(await resolvedVar("--menu-drop-bg"));
});

const openRightPanel = async (page: Page) => {
  await headerToggle(page).click();
  await expect(rightPanel(page)).toBeVisible();
};

const panelSearch = (page: Page) => rightPanel(page).getByRole("combobox", { name: "지표·비교 찾기" });
const panelOption = (page: Page, name: string) => rightPanel(page).getByRole("option", { name, exact: true });
const probeSeries = (page: Page) => page.evaluate(() => window.frameProbe.snapshot());

test("창에서 RSI를 넣고 범례 카드에서 기간을 9로 바꾸면 범례 이름과 지표 계산 결과가 바로 바뀌고 말풍선은 뜨지 않는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await page.addInitScript(installFrameProbe);
  await open(page);
  await openRightPanel(page);

  await panelOption(page, "RSI").click();
  await expect(onChart(page, "RSI")).toHaveText("차트에 있음");
  await expect(page.locator("[data-indicator-row]", { hasText: "RSI 14" })).toBeVisible();

  const lastRsiValue = async () => {
    const custom = (await probeSeries(page)).filter((s) => s.type === "Custom" && s.data.length > 0);
    if (custom.length < 2) return null;
    const rsi = custom.at(-1);
    const point = rsi?.data.at(-1);
    return point && "value" in point ? point.value : null;
  };
  await expect.poll(lastRsiValue).not.toBeNull();
  const valueAt14 = await lastRsiValue();

  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");

  await detail.locator('input[data-field="period"]').fill("9");
  await expect(page.locator("[data-indicator-row]", { hasText: "RSI 9" })).toBeVisible();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 9, signal: null },
  ]);
  await expect.poll(lastRsiValue).not.toBe(valueAt14);
});

test("검색어를 적은 채 Esc 한 번이면 창이 닫힌다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await openRightPanel(page);
  await panelSearch(page).fill("rsi");
  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
  await openRightPanel(page);
  await expect(panelSearch(page)).toHaveValue("");
});

test("이동평균 카드에서 선 하나의 기간·색·굵기를 바꾸고 숨기고 지우며, 알림의 되돌리기로 살려도 범례 한 줄에 기간 버튼이 모인다", async ({ page, scenario }) => {
  const ma60 = line("m60", { kind: "ma", method: "sma", period: 60 }, "ind-3");
  seed(scenario, [MA20, ma60]);
  await open(page);
  await openGearDetail(page, "이동평균");
  const detail = detailRegion(page, "이동평균 설정");
  await expect(detail).toBeVisible();

  const group = page.locator('[data-indicator-group="ma:sma"]');
  const lineRow = detail.locator('[data-ma-line="m20"]');
  await lineRow.locator('input[data-field="period"]').fill("25");
  await expect(group.locator('[data-indicator-group-item="m20"]')).toHaveText("25");
  await expect(group.locator('[data-indicator-group-item="m20"]')).toHaveAttribute("aria-label", "이동평균 25 설정 열기");

  await expect(detail.getByRole("button", { name: "이동평균 25", exact: true })).toHaveAttribute("aria-pressed", "true");
  await lineRow.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true }).click();
  await lineRow.getByRole("group", { name: "색상표" }).getByRole("button", { name: "주황 #E77733", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "m20")).toMatchObject({
    spec: { kind: "ma", method: "sma", period: 25 },
    style: { colors: ["pal-orange-base"], width: 3 },
  });

  await detail.getByRole("button", { name: "지표 숨기기", exact: true }).click();
  await expect(group.locator('[data-indicator-group-item="m20"]')).toHaveAttribute("data-indicator-state", "hidden");
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "m20")?.visible).toBe(false);

  await detail.getByRole("button", { name: "이 선 지우기", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.map((item) => item.id)).toEqual(["m60"]);
  await expect(row(page, "m60")).toBeVisible();

  await undoLatestToast(page);
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 60 },
    { kind: "ma", method: "sma", period: 25 },
  ]);
  await expect(page.locator("[data-indicator-row]")).toHaveCount(0);
  await expect(group.locator("[data-indicator-group-item]")).toHaveCount(2);
  await expect(group.getByRole("button", { name: "이동평균 60 설정 열기", exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "이동평균 25 설정 열기", exact: true })).toBeVisible();
});

test("일목균형표의 구름대만 보기·표시 요소 토글·스팬 색·구름대 불투명도·기간 프리셋이 카드에서 바로 반영되고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  const ichimoku = line("i1", { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "ind-1");
  seed(scenario, [ichimoku]);
  await page.addInitScript(installFrameProbe);
  await open(page);

  const ichimokuState = async () => {
    const custom = (await probeSeries(page)).filter((s) => s.type === "Custom" && s.data.length > 0);
    const cloud = custom.find((s) => "spanA" in (s.data.at(-1) ?? {}));
    const lines = custom.filter((s) => !("spanA" in (s.data.at(-1) ?? {})));
    return {
      cloudVisible: cloud?.visible ?? null,
      cloudOpacity: cloud?.style.opacity ?? null,
      lineVisibility: lines.map((s) => s.visible),
    };
  };
  const savedIchimoku = () => settings(scenario).indicators.find((i) => i.id === "i1");

  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.18,
    lineVisibility: [true, true, true, true, true],
  });

  await openGearDetail(page, "일목균형표");
  const detail = detailRegion(page, "일목균형표 9 26 52 26 설정");
  await expect(detail).toBeVisible();

  await detail.getByRole("switch", { name: "구름대", exact: true }).click();
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: false,
    cloudOpacity: 0.18,
    lineVisibility: [true, true, true, true, true],
  });

  await detail.getByRole("switch", { name: "전환선", exact: true }).click();
  await detail.getByRole("switch", { name: "후행스팬", exact: true }).click();
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: false,
    cloudOpacity: 0.18,
    lineVisibility: [false, true, true, true, false],
  });

  await detail.getByRole("button", { name: "구름대만 보기", exact: true }).click();
  await detail.getByLabel("구름대 불투명도", { exact: true }).fill("30");
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.3,
    lineVisibility: [false, false, true, true, false],
  });

  const moreBtn = detail.getByRole("button", { name: "색 더 보기", exact: true }).first();
  if (await moreBtn.isVisible()) await moreBtn.click();

  const spanAGroup = detail.getByRole("group", { name: "선행스팬 A (양운)" });
  const spanBGroup = detail.getByRole("group", { name: "선행스팬 B (음운)" });
  await spanAGroup.getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await spanBGroup.getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true }).click();
  await detail.getByRole("button", { name: "단기 (7·22·44)", exact: true }).click();
  await saveLayout(page);

  await pollSaved(() => savedIchimoku()?.spec).toEqual({
    kind: "ichimoku",
    conversion: 7,
    base: 22,
    spanB: 44,
    displacement: 22,
  });
  await pollSaved(() => savedIchimoku()?.style.ichimoku).toEqual({
    showCloud: true,
    showConversion: false,
    showBase: false,
    showSpanA: true,
    showSpanB: true,
    showLagging: false,
    cloudOpacity: 0.3,
  });
  await pollSaved(() => savedIchimoku()?.style.colors.slice(2, 4)).toEqual(["pal-teal-base", "pal-blue-soft"]);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.3,
    lineVisibility: [false, false, true, true, false],
  });
  await expect(row(page, "i1")).toContainText("일목균형표 7 22 44 22");
});

test("카드에서 지우면 카드가 닫히고, 끈 뒤 창에서 다시 넣으면 마지막 설정으로 돌아온다", async ({ page, scenario }) => {
  const rsi2 = line("rsi2", { kind: "rsi", period: 9, signal: null }, "ind-5", "p3");
  seed(scenario, [RSI, rsi2], [{ id: "p2", stretch: 1 }, { id: "p3", stretch: 1 }]);
  await open(page);

  await openSettingsFromLegend(page, "rsi");
  await detailRegion(page, "RSI 14 설정").getByRole("button", { name: "지표 지우기", exact: true }).click();
  await expect(legendCard(page)).toBeHidden();
  await expect(row(page, "rsi")).toHaveCount(0);

  await openSettingsFromLegend(page, "rsi2");
  await detailRegion(page, "RSI 9 설정").locator('input[data-field="period"]').fill("7");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 7, signal: null }]);

  await legendCard(page).getByRole("button", { name: "지표 지우기", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([]);

  await openRightPanel(page);
  await panelOption(page, "RSI").click();
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 7, signal: null }]);
});

test("카드에서 Ctrl+Z가 방금 바꾼 값을 되돌리고 입력칸에도 되돌린 값이 보인다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);

  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  const period = detail.locator('input[data-field="period"]');
  await period.fill("9");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 9, signal: null }]);

  await detail.getByRole("button", { name: "처음 값으로", exact: true }).focus();
  await page.keyboard.press("Control+z");

  await expect(row(page, "rsi")).toContainText("RSI 14");
  await expect(period).toHaveValue("14");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 14, signal: null }]);
});

test("봉 주기를 바꿔 그 지표가 없는 주기 프로필로 가면 범례 카드가 닫힌다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);

  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");

  await pickChartPeriod(page, "주");
  await expect(cell(page)).toHaveAttribute("aria-label", / 주$/);
  await expect(detail).toHaveCount(0);
});

test("카드의 색 직접 고르기 창에서 Esc는 그 창만 닫는다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);

  await openGearDetail(page, "RSI");
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  const moreBtn = detail.getByRole("button", { name: "색 더 보기", exact: true });
  if (await moreBtn.isVisible()) await moreBtn.click();

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  const colorDialog = page.getByRole("dialog", { name: "선 색", exact: true });
  await expect(colorDialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(colorDialog).toBeHidden();
  await expect(detail).toBeVisible();
});

test("창 바닥의 모든 일봉에 적용이 다른 일봉 차트 칸에 지표를 적용한다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);

  await addWindow(page, /^차트/);
  await expect(page.locator("[data-cell]")).toHaveCount(2);

  await openRightPanel(page);
  await panelOption(page, "RSI").click();
  await expect(onChart(page, "RSI")).toHaveText("차트에 있음");
  await rightPanel(page).getByRole("button", { name: "모든 일봉에 적용", exact: true }).click();
  await saveLayout(page);

  await pollSaved(() => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const charts = layout.windows.filter((w) => w.kind === "chart");
    return charts.map((w) =>
      w.kind === "chart"
        ? parseChartSettings(w.chartSettings).indicators.map((item) => item.spec.kind)
        : [],
    );
  }).toEqual([["ma", "rsi"], ["ma", "rsi"]]);
});

test("일목균형표 카드에서 색상표를 펼쳐도 좁은 화면에서 카드 밖으로 넘치지 않는다", async ({ page, scenario }) => {
  const ichimoku = line("i1", { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "ind-1");
  seed(scenario, [ichimoku]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);

  await openGearDetail(page, "일목균형표");
  const detail = detailRegion(page, "일목균형표 9 26 52 26 설정");

  const moreBtn = detail.getByRole("button", { name: "색 더 보기", exact: true }).first();
  if (await moreBtn.isVisible()) await moreBtn.click();

  const assertNoOverflow = async () => {
    const overflow = await legendCard(page).evaluate((panel) => {
      const box = panel.getBoundingClientRect();
      const offenders: string[] = [];
      for (const el of panel.querySelectorAll<HTMLElement>("*")) {
        if (el.closest("[popover]") !== panel) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right > box.right + 1 || rect.left < box.left - 1) {
          offenders.push(`${el.tagName}.${el.className}: [${Math.round(rect.left)},${Math.round(rect.right)}] vs [${Math.round(box.left)},${Math.round(box.right)}]`);
        }
      }
      return offenders;
    });
    expect(overflow).toEqual([]);
  };

  await assertNoOverflow();

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(legendCard(page)).toBeVisible();
  await assertNoOverflow();
});
