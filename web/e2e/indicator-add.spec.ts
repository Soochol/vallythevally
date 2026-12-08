import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { configButton, detailRegion, openAdd, rightPanel } from "./indicator-ui";
import { accountMenuButton, openSystemSettings } from "./system-menu";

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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const row = (page: Page, id: string) => page.locator(`[data-indicator-row="${id}"]`);
const addDialog = (page: Page) => page.getByRole("dialog", { name: "지표 더하기", exact: true });
const addInput = (page: Page) => addDialog(page).getByRole("combobox", { name: "지표·비교 찾기" });
const kindOption = (page: Page, name: string) => addDialog(page).getByRole("option", { name, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });

test("범례의 숫자를 누르면 우측 패널이 그 칸에 초점을 주고, 바꾼 값은 바로 차트에 반영된다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await expect(row(page, "m20")).toContainText("이동평균 단순 20");
  await row(page, "m20").locator("[data-indicator-token]").click();
  await expect(page.getByRole("dialog", { name: "이동평균 단순 20 설정", exact: true })).toHaveCount(0);
  const detail = detailRegion(page, "이동평균 설정");
  const period = detail.locator('[data-ma-line="m20"] input[data-field="period"]');
  await expect(period).toBeFocused();
  await period.fill("60");
  await expect(row(page, "m20")).toContainText("이동평균 단순 60");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 60 }]);
});

test("Esc는 우측 패널을 닫기만 하고 바꾼 값을 남기며, 처음 값으로는 연 때의 값으로 돌린다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await row(page, "rsi").locator("[data-indicator-edit]").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail.getByRole("button", { name: "처음 값으로", exact: true })).toBeDisabled();
  await detail.locator('input[data-field="period"]').fill("21");
  await expect(row(page, "rsi")).toContainText("RSI 21");
  await detail.getByRole("button", { name: "처음 값으로", exact: true }).click();
  await expect(row(page, "rsi")).toContainText("RSI 14");
  await detail.locator('input[data-field="period"]').fill("9");
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 9, signal: null },
  ]);
});

test("Ctrl+Z는 우측 패널에서 바꾼 지표 설정을 되돌리고 알린다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await row(page, "rsi").locator("[data-indicator-edit]").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await detail.locator('input[data-field="period"]').fill("9");
  await expect(row(page, "rsi")).toContainText("RSI 9");
  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
  await cell(page).focus();
  await page.keyboard.press("Control+z");
  await expect(row(page, "rsi")).toContainText("RSI 14");
  await expect(page.getByText("지표·차트 설정 변경을 되돌렸습니다")).toBeVisible();
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 14, signal: null },
  ]);
});

test("더하기 창의 스위치로 넣고 빼며, 다시 켜면 마지막 설정으로 돌아온다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await expect(cell(page).locator("[data-indicator-add]")).toHaveCount(0);
  await openAdd(page);
  await expect(addInput(page)).toBeFocused();
  await expect(kindOption(page, "RSI")).toHaveAttribute("aria-selected", "false");
  await kindOption(page, "RSI").click();
  await expect(kindOption(page, "RSI")).toHaveAttribute("aria-selected", "true");
  await expect(addDialog(page)).toBeVisible();
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }, { kind: "rsi", period: 14, signal: null }]);
  await page.keyboard.press("Escape");
  const rsiRow = page.locator("[data-indicator-row]", { hasText: "RSI 14" });
  await rsiRow.locator("[data-indicator-token]").click();
  await detailRegion(page, "RSI 14 설정").locator('input[data-field="period"]').fill("7");
  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
  await openAdd(page);
  await kindOption(page, "RSI").click();
  await expect(kindOption(page, "RSI")).toHaveAttribute("aria-selected", "false");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 20 }]);
  await kindOption(page, "RSI").click();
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
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 7 },
    { kind: "bollinger", period: 12, k: 2 },
    { kind: "rsi", period: 9, signal: null },
  ]);
  await addInput(page).press("Escape");
  await expect(addDialog(page)).toBeHidden();
  await pollSaved(() => specs(scenario).length).toBe(3);
});

test("이동평균 기간 칩은 켜고 끄는 스위치이고, 하나 더는 같은 지표를 또 넣는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await openAdd(page);
  const chips = addDialog(page).getByRole("group", { name: "이동평균 기간" });
  await expect(chips.getByRole("button", { name: "이동평균 20", exact: true })).toHaveAttribute("aria-pressed", "true");
  await chips.getByRole("button", { name: "이동평균 60", exact: true }).click();
  await expect(chips.getByRole("button", { name: "이동평균 60", exact: true })).toHaveAttribute("aria-pressed", "true");
  await chips.getByRole("button", { name: "이동평균 20", exact: true }).click();
  await expect(chips.getByRole("button", { name: "이동평균 20", exact: true })).toHaveAttribute("aria-pressed", "false");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "ma", method: "sma", period: 60 }]);
  await addDialog(page).getByRole("button", { name: "이동평균 하나 더", exact: true }).click();
  await pollSaved(() => specs(scenario).map((spec) => spec.kind)).toEqual(["ma", "ma"]);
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

test("차트 헤더 톱니가 우측 고정 패널을 열고 차트 설정 탭과 지표 탭 전환이 유지된다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await expect(cell(page).locator("[data-chart-settings-open]")).toHaveCount(0);
  const headerToggle = page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true });
  await headerToggle.click();
  const panel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("tab", { name: /^지표/ })).toContainText("1");
  await expect(panel.getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "차트 설정", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("tab", { name: "차트 설정", exact: true })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await pollSaved(() => settings(scenario).style).toBe("line");
  await headerToggle.click();
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(panel.getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("우측 패널의 자세히에서 패널 자리 UI는 보이지 않고 합쳐진 패널의 Y축을 고른다", async ({ page, scenario }) => {
  seed(scenario, [VOLUME, { ...RSI, panel: "p1" }], [{ id: "p1", stretch: 1 }]);
  await open(page);
  await row(page, "rsi").locator("[data-indicator-edit]").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await detail.getByRole("button", { name: /자세히/ }).click();
  await expect(detail.getByRole("group", { name: "패널 자리" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: /패널에 합치기/ })).toHaveCount(0);
  await expect(detail.getByRole("group", { name: "패널 순서와 접기" })).toBeVisible();
  await detail.getByRole("group", { name: "Y축" }).getByRole("button", { name: "왼쪽", exact: true }).click();
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "rsi")?.axis).toBe("left");
});

test("차트 설정·지표·우측 상단 메뉴·단축키·시스템 설정 창은 --raised, 메뉴는 --overlay 면을 쓴다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  const resolvedRaised = () => page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--raised)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  const bg = (locator: ReturnType<Page["locator"]>) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);

  const raised = await resolvedRaised();
  const overlay = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--overlay)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const cs = rightPanel(page);
  await expect(cs).toBeVisible();
  await cs.getByRole("tab", { name: "차트 설정", exact: true }).click();
  expect(await bg(cs)).toBe(raised);
  expect(await bg(cs.locator(".cs-dock-pills"))).toBe("rgba(0, 0, 0, 0)");
  expect(await bg(cs.locator(".cs-content"))).toBe("rgba(0, 0, 0, 0)");
  expect(await bg(cs.locator(".cs-foot-bar"))).toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(cs).toBeHidden();

  await openAdd(page);
  const ia = addDialog(page);
  await expect(ia).toBeVisible();
  expect(await bg(ia)).toBe(raised);
  expect(await bg(ia.locator(".ia-panel"))).toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(ia).toBeHidden();

  await row(page, "m20").locator("[data-indicator-edit]").click();
  const panel = rightPanel(page);
  await expect(panel).toBeVisible();
  expect(await bg(panel)).toBe(raised);
  expect(await bg(panel.locator(".crp-detail"))).toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  for (const [buttonName, menuName, surface] of [[/^레이아웃:/, "레이아웃", raised], ["창 더하기", "창 더하기", overlay]] as const) {
    const trigger = typeof buttonName === "string"
      ? toolbar(page).getByRole("button", { name: buttonName, exact: true })
      : toolbar(page).getByRole("button", { name: buttonName });
    await trigger.click();
    const menu = page.getByRole("menu", { name: menuName, exact: true });
    await expect(menu).toBeVisible();
    expect(await bg(menu)).toBe(surface);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }

  await page.evaluate(() => { document.documentElement.dataset.style = "glass"; });
  const glassRaised = await resolvedRaised();

  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: /단축키/ }).click();
  const hotkeys = page.getByRole("dialog", { name: "단축키", exact: true });
  await expect(hotkeys).toBeVisible();
  expect(await bg(hotkeys)).toBe(glassRaised);
  await page.keyboard.press("Escape");
  await expect(hotkeys).toBeHidden();

  await openSystemSettings(page);
  const system = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(system).toBeVisible();
  expect(await bg(system)).toBe(glassRaised);
});

test("도킹된 지표 창에는 Esc 닫기 안내가 없고 Esc로 검색 입력을 지운다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);
  await toolbar(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^지표/ }).click();

  const region = page.getByRole("region", { name: "지표", exact: true });
  await expect(region).toBeVisible();
  await expect(region.locator(".ia-hints")).not.toContainText("닫기");
  await expect(region.locator(".ia-hints")).toContainText("입력 지우기");

  const search = region.getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("rsi");
  await expect(search).toHaveValue("rsi");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(region).toBeVisible();
});

const openRightPanel = async (page: Page) => {
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();
};

const panelSearch = (page: Page) => rightPanel(page).getByRole("combobox", { name: "지표·비교 찾기" });
const panelOption = (page: Page, name: string) => rightPanel(page).getByRole("option", { name, exact: true });
const probeSeries = (page: Page) => page.evaluate(() => window.frameProbe.snapshot());

test("패널에서 RSI를 켜고 설정으로 들어가 기간을 9로 바꾸면 범례 이름과 지표 계산 결과가 바로 바뀌고 말풍선은 뜨지 않는다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await page.addInitScript(installFrameProbe);
  await open(page);
  await openRightPanel(page);

  await panelOption(page, "RSI").click();
  await expect(panelOption(page, "RSI")).toHaveAttribute("aria-selected", "true");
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

  await configButton(page, "RSI").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  await detail.locator('input[data-field="period"]').fill("9");
  await expect(page.locator("[data-indicator-row]", { hasText: "RSI 9" })).toBeVisible();
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "rsi", period: 9, signal: null },
  ]);
  await expect.poll(lastRsiValue).not.toBe(valueAt14);
  await expect(page.getByRole("dialog", { name: /RSI.*설정$/ })).toHaveCount(0);
});

test("설정 화면에서 목록 단추와 Esc 한 번은 목록으로 돌아오고 검색어가 남으며, 목록에서 Esc는 패널을 닫는다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await panelSearch(page).fill("rsi");
  await configButton(page, "RSI").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  await detail.getByRole("button", { name: "지표 목록으로", exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(panelSearch(page)).toHaveValue("rsi");
  await expect(panelSearch(page)).toBeFocused();

  await panelSearch(page).press("ArrowRight");
  await expect(detail).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(rightPanel(page)).toBeVisible();
  await expect(panelSearch(page)).toHaveValue("rsi");
  await expect(panelSearch(page)).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
});

test("범례의 숫자 토큰을 누르면 우측 패널의 그 입력칸에 초점이 가고 값이 선택되며, 패널을 닫은 뒤 다시 누르면 패널이 다시 열린다", async ({ page, scenario }) => {
  seed(scenario, [MA20, RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await row(page, "rsi").locator('[data-indicator-token="period"]').click();
  await expect(page.getByRole("dialog", { name: "RSI 14 설정", exact: true })).toHaveCount(0);
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  const period = detail.locator('input[data-field="period"]');
  await expect(period).toBeFocused();
  const selection = await period.evaluate((el) => {
    const input = el as HTMLInputElement;
    return { start: input.selectionStart, end: input.selectionEnd, value: input.value };
  });
  expect(selection).toEqual({ start: 0, end: 2, value: "14" });

  await rightPanel(page).getByRole("button", { name: "패널 닫기", exact: true }).click();
  await expect(rightPanel(page)).toBeHidden();

  await row(page, "rsi").locator('[data-indicator-token="period"]').click();
  await expect(page.getByRole("dialog", { name: "RSI 14 설정", exact: true })).toHaveCount(0);
  await expect(detail).toBeVisible();
  await expect(detail.locator('input[data-field="period"]')).toBeFocused();
});

test("이동평균 설정 화면에서 선 하나의 기간·색·굵기를 바꾸고 숨기고 지우며, 알림의 되돌리기로 살려도 범례는 선마다 한 줄이다", async ({ page, scenario }) => {
  const ma60 = line("m60", { kind: "ma", method: "sma", period: 60 }, "ind-3");
  seed(scenario, [MA20, ma60]);
  await open(page);
  await openRightPanel(page);

  await configButton(page, "이동평균").click();
  const detail = detailRegion(page, "이동평균 설정");
  await expect(detail).toBeVisible();

  const lineRow = detail.locator('[data-ma-line="m20"]');
  await lineRow.locator('input[data-field="period"]').fill("25");
  await expect(row(page, "m20")).toContainText("이동평균 단순 25");

  await lineRow.getByRole("button", { name: "이동평균 25 색·굵기", exact: true }).click();
  await lineRow.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true }).click();
  await lineRow.getByRole("group", { name: "테마 색" }).getByRole("button", { name: /^테마 4 / }).click();
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "m20")).toMatchObject({
    spec: { kind: "ma", method: "sma", period: 25 },
    style: { colors: ["ind-4"], width: 3 },
  });

  await lineRow.getByRole("button", { name: "지표 숨기기", exact: true }).click();
  await pollSaved(() => settings(scenario).indicators.find((item) => item.id === "m20")?.visible).toBe(false);

  await lineRow.getByRole("button", { name: "지표 지우기", exact: true }).click();
  await pollSaved(() => settings(scenario).indicators.map((item) => item.id)).toEqual(["m60"]);

  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await pollSaved(() => specs(scenario)).toEqual([
    { kind: "ma", method: "sma", period: 60 },
    { kind: "ma", method: "sma", period: 25 },
  ]);
  await expect(page.locator("[data-indicator-row]")).toHaveCount(2);
  await expect(page.locator("[data-indicator-row]", { hasText: "이동평균 단순 60" })).toBeVisible();
  await expect(page.locator("[data-indicator-row]", { hasText: "이동평균 단순 25" })).toBeVisible();
});

test("일목균형표의 구름대만 보기·표시 요소 토글·스팬 색·구름대 불투명도·기간 프리셋이 패널에서 바로 반영되고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  const ichimoku = line("i1", { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "ind-1");
  seed(scenario, [ichimoku]);
  await page.addInitScript(installFrameProbe);
  await open(page);
  await openRightPanel(page);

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

  await configButton(page, "일목균형표").click();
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
  await spanAGroup.getByRole("button", { name: "청록 #5FCDB8", exact: true }).click();
  await spanBGroup.getByRole("button", { name: "진한 파랑 #4A7FE0", exact: true }).click();
  await detail.getByRole("button", { name: "단기 (7·22·44)", exact: true }).click();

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
  await pollSaved(() => savedIchimoku()?.style.colors.slice(2, 4)).toEqual(["#5FCDB8", "#4A7FE0"]);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.3,
    lineVisibility: [false, false, true, true, false],
  });
  await expect(row(page, "i1")).toContainText("일목균형표 7 22 44 22");
});

test("설정 화면에서 지우면 같은 종류가 더 있으면 그 지표로 옮기고 없으면 목록으로 돌아오며, 스위치를 끄고 다시 켜면 마지막 설정으로 돌아온다", async ({ page, scenario }) => {
  const rsi2 = line("rsi2", { kind: "rsi", period: 9, signal: null }, "ind-5", "p3");
  seed(scenario, [RSI, rsi2], [{ id: "p2", stretch: 1 }, { id: "p3", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await configButton(page, "RSI").click();
  const firstDetail = detailRegion(page, "RSI 14 설정");
  await expect(firstDetail).toBeVisible();

  await firstDetail.getByRole("button", { name: "지표 지우기", exact: true }).click();
  const secondDetail = detailRegion(page, "RSI 9 설정");
  await expect(secondDetail).toBeVisible();

  await secondDetail.locator('input[data-field="period"]').fill("7");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 7, signal: null }]);

  await secondDetail.getByRole("button", { name: "지표 목록으로", exact: true }).click();
  await panelOption(page, "RSI").click();
  await pollSaved(() => specs(scenario)).toEqual([]);

  await panelOption(page, "RSI").click();
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 7, signal: null }]);

  await configButton(page, "RSI").click();
  const restoredDetail = detailRegion(page, "RSI 7 설정");
  await expect(restoredDetail).toBeVisible();
  await restoredDetail.getByRole("button", { name: "지표 지우기", exact: true }).click();
  await expect(restoredDetail).toHaveCount(0);
  await expect(panelSearch(page)).toBeVisible();
});

test("설정 화면에서 Ctrl+Z가 방금 바꾼 값을 되돌리고 입력칸에도 되돌린 값이 보인다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await configButton(page, "RSI").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  const period = detail.locator('input[data-field="period"]');
  await period.fill("9");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 9, signal: null }]);

  await detail.getByRole("button", { name: "처음 값으로", exact: true }).focus();
  await page.keyboard.press("Control+z");

  await expect(row(page, "rsi")).toContainText("RSI 14");
  await expect(period).toHaveValue("14");
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: 14, signal: null }]);
});

test("봉 주기를 바꿔 그 지표가 없는 주기 프로필로 가면 설정 화면이 목록으로 돌아간다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await configButton(page, "RSI").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await expect(detail).toBeVisible();

  await toolbar(page).getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 주$/);
  await expect(detail).toHaveCount(0);
  await expect(panelSearch(page)).toBeVisible();
});

test("설정 화면의 색 직접 고르기 창에서 Esc는 그 창만 닫는다", async ({ page, scenario }) => {
  seed(scenario, [RSI], [{ id: "p2", stretch: 1 }]);
  await open(page);
  await openRightPanel(page);

  await configButton(page, "RSI").click();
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
  await expect(rightPanel(page)).toBeVisible();
});

test("목록 화면 바닥의 일봉에 모두 적용이 다른 일봉 차트 칸에 지표를 적용한다", async ({ page, scenario }) => {
  seed(scenario, [MA20]);
  await open(page);

  await toolbar(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^차트/ }).click();
  await expect(page.locator("[data-cell]")).toHaveCount(2);

  await openRightPanel(page);
  await panelOption(page, "RSI").click();
  await expect(panelOption(page, "RSI")).toHaveAttribute("aria-selected", "true");
  await rightPanel(page).getByRole("button", { name: "일봉에 모두 적용", exact: true }).click();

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

test("일목균형표 설정 화면에서 색상표를 펼쳐도 고정·덮기 패널과 Editorial·Bento에서 패널 밖으로 넘치지 않는다", async ({ page, scenario }) => {
  const ichimoku = line("i1", { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "ind-1");
  seed(scenario, [ichimoku]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await openRightPanel(page);

  await configButton(page, "일목균형표").click();
  const detail = detailRegion(page, "일목균형표 9 26 52 26 설정");
  await expect(detail).toBeVisible();

  const moreBtn = detail.getByRole("button", { name: "색 더 보기", exact: true }).first();
  if (await moreBtn.isVisible()) await moreBtn.click();

  const assertNoOverflow = async () => {
    const overflow = await rightPanel(page).evaluate((panel) => {
      const box = panel.getBoundingClientRect();
      const offenders: string[] = [];
      for (const el of panel.querySelectorAll<HTMLElement>("*")) {
        if (el.closest("[popover]")) continue;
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

  for (const styleName of ["editorial", "bento"] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.style = s; }, styleName);
    await expect(rightPanel(page)).not.toHaveAttribute("data-overlay", "true");
    await assertNoOverflow();
  }

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(rightPanel(page)).toHaveAttribute("data-overlay", "true");

  for (const styleName of ["editorial", "bento"] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.style = s; }, styleName);
    await assertNoOverflow();
  }
});
