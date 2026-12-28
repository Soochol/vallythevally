import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, fixedWait, openChart, saveLayout, test, pollSaved, withFirstChart, type Scenario, expectMenuOpened } from "./harness";
import { legendCard } from "./indicator-ui";

test.use({ clockStart: "20261109100030", viewport: { width: 1280, height: 720 } });

const line = (id: string, spec: object, color: string, panel = "price") => ({ id, spec, panel, visible: true, style: { colors: [color], width: 2 } });
const MA5 = line("m5", { kind: "ma", method: "sma", period: 5 }, "ind-1");
const MA20 = line("m20", { kind: "ma", method: "sma", period: 20 }, "ind-2");
const RSI = line("rsi", { kind: "rsi", period: 30, signal: null }, "ind-7", "p3");
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p2", visible: true, style: { colors: ["ind-1", "ind-3", "ind-5"], width: 1 } };
const PANELS = [{ id: "p3", stretch: 1 }];

function seed(scenario: Scenario, indicators: object[], panels: object[] = []) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels };
  scenario.documents.saveLayout({ id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

const saved = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators;
const specs = (scenario: Scenario) => saved(scenario).map((item) => item.spec);

async function open(page: Page) {
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const row = (page: Page, id: string) => page.locator(`[data-indicator-row="${id}"]`);
const name = (page: Page, id: string) => row(page, id).locator("[data-indicator-edit]");
const ghost = (page: Page) => cell(page).locator("[data-indicator-ghost]");
const boxOf = async (target: Locator) => (await target.boundingBox())!;
const evidence = (page: Page, shot: string) =>
  process.env.EVIDENCE_DIR ? page.screenshot({ path: `${process.env.EVIDENCE_DIR}/${shot}.png` }) : Promise.resolve(null);

test("카드는 이름 아래에 열리고 아래에 자리가 없으면 위에 열리며, 다시 누르거나 Esc로 닫는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  seed(scenario, [MA20, MACD, RSI], [{ id: "p2", stretch: 1 }, ...PANELS.map((panel) => ({ ...panel, stretch: 0.3 }))]);
  await open(page);
  const card = legendCard(page);

  const pill = page.getByRole("button", { name: "이동평균 20 설정 열기" }).first();

  await name(page, "rsi").click();
  await expect(card.getByRole("region", { name: "RSI 30 설정" })).toBeVisible();
  const anchor = await boxOf(name(page, "rsi"));
  await expect.poll(async () => { const box = await boxOf(card); return box.y + box.height <= anchor.y && box.y >= 0; }).toBe(true);
  await expect.poll(async () => (await boxOf(card)).width).toBe(352);
  await evidence(page, "card-above");

  await pill.click();
  await expect(card.getByRole("region", { name: "이동평균 설정" })).toBeVisible();
  expect((await boxOf(card)).y).toBeGreaterThanOrEqual((await boxOf(pill)).y + (await boxOf(pill)).height);
  await evidence(page, "card-below");

  await pill.click();
  await expect(card).toBeHidden();
  await pill.click();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
});

test("막대를 끄는 동안 이전 선이 겹치고 저장은 그대로이며, 놓으면 저장하고 겹침이 사라진다", async ({ page, scenario }) => {
  seed(scenario, [RSI], PANELS);
  await open(page);
  await name(page, "rsi").click();
  const slider = legendCard(page).getByRole("slider", { name: "기간 막대" });
  const input = legendCard(page).getByRole("textbox", { name: "기간" });
  await expect(ghost(page)).toHaveCount(0);
  await expectMenuOpened(legendCard(page));

  const box = await boxOf(slider);
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 6 });

  await expect(ghost(page)).toHaveAttribute("data-indicator-ghost", "1");
  await expect(legendCard(page)).toHaveCSS("opacity", "0.25");
  await expect(input).not.toHaveValue("30");
  const dragged = Number(await input.inputValue());
  expect(specs(scenario)).toEqual([RSI.spec]);
  await evidence(page, "card-sliding");

  await page.mouse.up();

  await expect(ghost(page)).toHaveCount(0);
  await expect(legendCard(page)).toHaveCSS("opacity", "1");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([{ kind: "rsi", period: dragged, signal: null }]);
});

test("−/＋와 직접 입력으로 바꾸고, 처음 값으로와 바꾸기 전으로를 쓴다", async ({ page, scenario }) => {
  seed(scenario, [RSI], PANELS);
  await open(page);
  await name(page, "rsi").click();
  const card = legendCard(page);
  const input = card.getByRole("textbox", { name: "기간" });

  await card.getByRole("button", { name: "기간 늘리기" }).click();
  await expect(input).toHaveValue("31");
  await expect(ghost(page)).toHaveCount(1);
  await expect(ghost(page)).toHaveCount(0);

  await input.fill("250");
  await expect(row(page, "rsi")).toContainText("RSI 250");

  await card.getByRole("button", { name: "처음 값으로" }).click();
  await expect(input).toHaveValue("14");
  await card.getByRole("button", { name: "바꾸기 전으로" }).click();
  await expect(input).toHaveValue("30");
  await saveLayout(page);
  await pollSaved(() => specs(scenario)).toEqual([RSI.spec]);
});

test("범례 단추는 지표마다 이름이 있고, 설정은 카드를 코드는 코드를 열며 지우기는 지운다", async ({ page, scenario }) => {
  seed(scenario, [MA5, MA20, RSI], PANELS);
  await open(page);
  const rsi = row(page, "rsi");
  await rsi.locator("[data-indicator-edit]").hover();

  await rsi.getByRole("button", { name: "RSI 30 숨기기" }).click();
  await rsi.getByRole("button", { name: "RSI 30 보이기" }).click();
  await rsi.getByRole("button", { name: "RSI 30 설정", exact: true }).click();
  await expect(legendCard(page).getByRole("region", { name: "RSI 30 설정" })).toBeVisible();
  await rsi.getByRole("button", { name: "RSI 30 설정", exact: true }).click();
  await expect(legendCard(page)).toBeHidden();

  const group = page.locator('[data-indicator-group="ma:sma"]');
  await group.locator("[data-indicator-group-name]").hover();
  await evidence(page, "legend-icons");
  await group.getByRole("button", { name: "이동평균 숨기기" }).click();
  await group.getByRole("button", { name: "이동평균 보이기" }).click();
  await group.getByRole("button", { name: "이동평균 설정", exact: true }).click();
  await expect(legendCard(page).getByRole("region", { name: "이동평균 설정" })).toBeVisible();
  await page.keyboard.press("Escape");
  await group.getByRole("button", { name: "이동평균 지우기" }).click();
  await expect(group).toHaveCount(0);

  await rsi.hover();
  await rsi.getByRole("button", { name: "RSI 30 코드" }).click();
  await expect(page.getByRole("complementary", { name: "지표 코드 판" })).toBeVisible();
});

const CHOICE_CARDS = [
  ["depth", "잔량 기준", { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, dynamicContrast: true }],
  ["vwap", "기준점", { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null }],
] as const;

for (const [id, label, spec] of CHOICE_CARDS) {
  test(`${label} 고르기는 글자가 겹치거나 카드 밖으로 나가지 않고, 마우스로 연 카드에는 풍선이 뜨지 않는다`, async ({ page, scenario }) => {
    const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chartSettings = { v: 2, style: "candle", scale: "normal", indicators: [line(id, spec, "ind-1")], compare: [], panels: [] };
    scenario.documents.saveLayout({ ...current, revision: current.revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "1m", chartSettings }) });
    await open(page);
    await name(page, id).click();
    const card = legendCard(page);
    const group = card.getByRole("group", { name: label, exact: true });
    await expect(group).toBeVisible();
    await fixedWait(page, 600, "카드가 열린 뒤 풍선이 뜨는 0.4초를 넘긴다");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await evidence(page, `choice-${id}`);

    const right = await card.evaluate((element) => element.getBoundingClientRect().right);
    const items = await group.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      return { left, right, top, bottom, cut: button.scrollWidth > button.clientWidth };
    }));
    expect(items.filter((item) => item.cut || item.right > right)).toEqual([]);
    const overlapping = items.flatMap((a, i) => items.slice(i + 1).filter((b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5));
    expect(overlapping).toEqual([]);
  });
}
