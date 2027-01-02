import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { IndicatorConfig } from "../src/chart/settings";
import { fillCode } from "./code-editor";
import { serveBacktest } from "./fixtures/backtest-data";
import { readyStatus } from "./fixtures/screener";
import { BREAKOUT, BREAKOUT_SOURCE, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { DEFAULT_LAYOUT_ID, withFirstChart } from "./harness";
import { openGearDetail } from "./indicator-ui";
import { expect, type Scenario, test } from "./screener-harness";
import { openScreener, rows } from "./screener-page";

const code = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const source = (page: Page) => code(page).getByRole("textbox", { name: "지표 코드" });
const use = (page: Page) => code(page).getByRole("group", { name: "만든 코드 쓰기" });
const conditions = (page: Page) => page.getByRole("list", { name: "조건", exact: true }).getByRole("listitem");

async function shot(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

function draw(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const line: IndicatorConfig = { id: "breakout-line", spec: { kind: "custom", indicatorId: BREAKOUT.id, params: { n: 30 }, definition: null }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { chartSettings: { v: 2, style: "candle", scale: "normal", indicators: [line], compare: [], panels: [], visibleBars: 50 } }) });
}

async function openCodeFromChart(page: Page) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  const detail = await openGearDetail(page, BREAKOUT.name);
  await detail.getByRole("button", { name: /코드/ }).first().click();
  await expect(source(page)).toBeVisible();
}

test("코드 아래 한 줄에서 새 조건식으로 바로 찾고 쓰던 조건식과 저장은 그대로 둔다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  draw(scenario);
  scenario.documents.saveScreens({ screens: [{ id: "used", name: "쓰던 조건식", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 }] }], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  const asked: Screen[] = [];
  page.on("request", (request: Request) => {
    if (new URL(request.url()).pathname === "/api/screener/live") asked.push((request.postDataJSON() as { screen: Screen }).screen);
  });
  await openCodeFromChart(page);
  await expect(use(page)).toContainText("매수신호");
  await shot(page, "use-row");
  await use(page).getByRole("button", { name: "조건검색에서 찾기" }).click();

  await expect(conditions(page)).toHaveCount(1);
  await expect(conditions(page)).toContainText(BREAKOUT.name);
  await expect(rows(page)).toHaveCount(1);
  await expect.poll(() => JSON.stringify(asked.at(-1))).toContain(BREAKOUT.id);
  expect(JSON.stringify(asked.at(-1))).toContain('"n":30');
  await expect(source(page)).toBeVisible();
  await expect(use(page).getByRole("button", { name: "조건검색에서 찾기" })).toHaveCount(0);
  expect(scenario.documents.screens().screens.map((screen) => screen.name)).toEqual(["쓰던 조건식"]);
  await shot(page, "use-found");
});

test("맞다·아니다 변수가 여럿이면 마지막 것을 고르고 바꿀 수 있으며, 숫자뿐이거나 틀린 코드에서는 찾지 않는다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  draw(scenario);
  screener.showStatus(readyStatus());
  await openCodeFromChart(page);
  await fillCode(source(page), `${BREAKOUT_SOURCE}\n매도신호 = close < 평균`);
  const variable = use(page).getByRole("combobox", { name: "찾을 변수" });
  await expect(variable).toHaveAttribute("data-value", "매도신호");
  await variable.click();
  await page.getByRole("menuitemradio", { name: "매수신호" }).click();
  await expect(variable).toHaveAttribute("data-value", "매수신호");

  await fillCode(source(page), 'plot(close, "종가")');
  await expect(code(page).getByText("맞다·아니다 변수가 있어야 조건이 됩니다")).toBeVisible();
  await expect(use(page)).toHaveCount(0);
  await fillCode(source(page), "x = close >");
  await expect(code(page).getByText("맞다·아니다 변수가 있어야 조건이 됩니다")).toHaveCount(0);
});

test("조건식을 저장하지 않고도 코드의 변수로 백테스트를 연다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  draw(scenario);
  screener.showStatus(readyStatus());
  serveBacktest(scenario);
  const asked: Screen[] = [];
  const converted = `strategy("${BREAKOUT.name}", period="1D")\n\nc1 = close > sma(close, 30)\n\nbuy(when=c1)\ntime_stop(20)\n`;
  scenario.on("/api/backtest/from-screen", (request: Request) => {
    asked.push(request.postDataJSON() as Screen);
    return { body: { kind: "converted", source: converted, fingerprint: "", leftOut: [] } };
  });
  await openCodeFromChart(page);
  await use(page).getByRole("button", { name: "백테스트로 열기" }).click();
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(page.getByRole("textbox", { name: "전략 이름" })).toHaveValue(BREAKOUT.name);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.conditions).toMatchObject([{ kind: "custom_indicator", indicatorId: BREAKOUT.id, output: { name: "매수신호" }, params: { n: 30 } }]);
  expect(scenario.documents.screens().screens).toEqual([]);
});

test("찾지 않은 까닭 옆의 코드 열기가 그 지표와 값을 고르는 자리를 연다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, { ...BREAKOUT, source: BREAKOUT_SOURCE.replaceAll("매수신호", "새신호") });
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await openScreener(page);
  await shot(page, "hold");
  await page.getByRole("button", { name: "코드 열기", exact: true }).click();
  await expect(source(page)).toContainText("새신호");
  await expect(code(page).getByRole("combobox").first()).toBeVisible();
  await shot(page, "hold-code");
});
