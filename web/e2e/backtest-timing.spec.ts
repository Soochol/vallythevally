import type { Page, Request } from "@playwright/test";
import type { BacktestRequest } from "../src/api/generated/BacktestRequest";
import type { BacktestResponse } from "../src/api/generated/BacktestResponse";
import type { BacktestTrade } from "../src/api/generated/BacktestTrade";
import { expect, test, type Scenario } from "./harness";
import { answer, columnsOf, dayOf, serveBacktest, traceOf } from "./fixtures/backtest-data";

const source = (buy = "", stop = "40", tail = "") => `strategy("종가 시험", period="1D")\n# 살 조건\nbuy(when=close > sma(close, 20)${buy})\nstop_loss(8)\ntime_stop(${stop})\n${tail}`;

const AT = ', at="close"';

const editor = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
const readCode = (page: Page) => editor(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
const expectCode = (page: Page) => expect.poll(() => readCode(page));
async function writeCode(page: Page, text: string) {
  const toggle = strategyBar(page).getByRole("button", { name: "전략 코드" });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await editor(page).focus();
  await page.keyboard.press("Control+a");
  await editor(page).evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

const rules = (page: Page) => page.locator(".bt-rules");
const stopLine = (page: Page) => page.getByRole("slider", { name: "손절 선" });
const chipNamed = (page: Page, name: string) => rules(page).getByRole("button", { name: `${name} 바꾸기`, exact: true });
async function expectTimes(page: Page, bought: string, days: number, sold: string) {
  await expect(chipNamed(page, `사는 때 ${bought}`)).toBeVisible();
  await expect(chipNamed(page, `최대 보유 ${days}`)).toBeVisible();
  await expect(chipNamed(page, `파는 때 ${sold}`)).toBeVisible();
}
const notice = (page: Page) => page.getByText("신호일 종가에 사는 결과는 어림값입니다.");
const grid = (page: Page) => page.getByRole("region", { name: "사고파는 때 비교" });
const cells = (page: Page) => grid(page).getByRole("button");
const reach = (page: Page) => page.getByRole("region", { name: "산 값에서 오른 폭" });

async function openWith(page: Page, scenario: Scenario, code: string): Promise<string[]> {
  const seen = serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await writeCode(page, code);
  await expect.poll(() => seen.at(-1)).toBe(code);
  return seen;
}

async function choose(page: Page, chip: RegExp, option: string) {
  await rules(page).getByRole("button", { name: chip }).click();
  await page.getByRole("radio", { name: option, exact: true }).click();
}

test("첫 화면의 칸에서 고르면 코드의 at과 숫자가 바뀌고 다시 계산하며, 되돌리기 한 번으로 돌아온다", async ({ page, scenario }) => {
  const start = source("", '0, at="close"');
  const seen = await openWith(page, scenario, start);
  await expectTimes(page, "다음날 시가", 0, "종가");
  await expect(stopLine(page)).toHaveAttribute("aria-valuetext", "8%");

  await choose(page, /^사는 때 다음날 시가/, "신호일 종가");
  const bought = source(AT, '1, at="close"');
  await expectCode(page).toBe(bought);
  await expect.poll(() => seen.at(-1)).toBe(bought);
  await expectTimes(page, "신호일 종가", 1, "종가");

  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(start);

  await choose(page, /^파는 때 종가/, "시가");
  await expectCode(page).toBe(source("", "1"));
  await expect.poll(() => seen.at(-1)).toBe(source("", "1"));
});

test("코드를 고치면 사는 때·며칠 뒤·파는 때 칸이 바뀐다", async ({ page, scenario }) => {
  await openWith(page, scenario, source("", "5"));
  await expectTimes(page, "다음날 시가", 5, "시가");
  await writeCode(page, source(AT, '3, at="close"'));
  await expectTimes(page, "신호일 종가", 3, "종가");
  await expect(page.getByRole("list", { name: "전략 조건" })).toContainText("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.");
});

test("신호일 종가에 사면 어림값 안내가 보이고 다음날 시가로 바꾸면 사라진다", async ({ page, scenario }) => {
  await openWith(page, scenario, source(AT, "3"));
  await expect(notice(page)).toBeVisible();
  await choose(page, /^사는 때 신호일 종가/, "다음날 시가");
  await expectCode(page).toBe(source("", "3"));
  await expect(notice(page)).toHaveCount(0);
});

test("격자에 다섯 값이 나오고 누르면 그 때로 바뀐다", async ({ page, scenario }) => {
  await openWith(page, scenario, source("", "1"));
  await expect(cells(page)).toHaveText(["−0.40%", "+0.20%", "+0.60%", "+1.10%", "+1.50%"]);
  await expect(grid(page).getByRole("columnheader")).toHaveText(["산 날 종가", "1일 뒤 시가", "1일 뒤 종가"]);
  await expect(grid(page).getByRole("rowheader")).toHaveText(["다음날 시가", "신호일 종가"]);
  await expect(grid(page).getByRole("button", { pressed: true })).toHaveText("+0.20%");

  await grid(page).getByRole("button", { name: "신호일 종가에 사서 1일 뒤 종가에 팔기: +1.50%" }).click();
  await expectCode(page).toBe(source(AT, '1, at="close"'));
  await expect(grid(page).getByRole("button", { pressed: true })).toHaveText("+1.50%");

  await grid(page).getByRole("button", { name: "다음날 시가에 사서 산 날 종가에 팔기: −0.40%" }).click();
  await expectCode(page).toBe(source("", '0, at="close"'));
});

for (const [name, code] of [
  ["기간 청산이 없으면", 'buy(when=close > sma(close, 20))\nstop_loss(8)\n'],
  ["rebalance가 있으면", 'buy(when=close > sma(close, 20))\ntime_stop(3)\nrebalance(every="weekly", hold=close > open)\n'],
  ["분봉이면", 'strategy("분", period="5m")\nbuy(when=close > sma(close, 20))\ntime_stop(3)\n'],
] as const) {
  test(`${name} 격자가 없다`, async ({ page, scenario }) => {
    serveBacktest(scenario);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/backtest");
    await expect(grid(page)).toBeVisible();
    await writeCode(page, code);
    await expect(page.getByRole("list", { name: "코드 오류" })).toHaveCount(0);
    await expect(grid(page)).toHaveCount(0);
  });
}

test("비교 계산이 늦어도 첫 결과가 먼저 보이고, 늦게 온 값이 격자와 도달 비율을 채운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const held = scenario.hold("/api/backtest/timing");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await expect(grid(page).getByRole("status")).toHaveText("사는 때와 파는 때를 바꿔 다시 계산하고 있습니다.");
  await expect(reach(page)).toHaveCount(0);
  held.reply({ body: { cells: [], reach: { trades: 1, median: 0.01, rates: [{ pct: 1, share: 1 }, { pct: 3, share: 0 }, { pct: 5, share: 0 }, { pct: 10, share: 0 }] } } });
  await expect(reach(page)).toContainText("0%가 +3%까지 올랐습니다");
  await expect(grid(page)).toHaveCount(0);
});

test("비교 계산이 실패하면 격자 구획에만 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  scenario.on("/api/backtest/timing", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "비교 대기열이 가득 찼습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(grid(page).getByRole("alert")).toContainText("잠시 뒤 다시 시도하세요");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(reach(page)).toHaveCount(0);
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
});

test("도달 비율 줄을 누르면 그 값이 익절이 된다", async ({ page, scenario }) => {
  const seen = await openWith(page, scenario, source(AT, "3"));
  await expect(reach(page).getByRole("heading")).toHaveText("46%가 +3%까지 올랐습니다");
  await expect(reach(page)).toContainText("신호일 종가에 산 값에서 파는 때까지 가장 높았던 값입니다. 가운데 값은 +2.7%입니다. 익절은 빼고 셉니다.");
  await expect(reach(page).getByRole("button")).toHaveText([/^\+1% 이상71%익절 1%로 바꾸기$/, /^\+3% 이상46%익절 3%로 바꾸기$/, /^\+5% 이상30%익절 5%로 바꾸기$/, /^\+10% 이상11%익절 10%로 바꾸기$/]);
  await reach(page).getByRole("button", { name: /^\+3% 이상/ }).click();
  await expectCode(page).toBe(`${source(AT, "3")}take_profit(3)\n`);
  await expect.poll(() => seen.at(-1)).toContain("take_profit(3)");
  await expect(reach(page).getByRole("button", { name: /^\+3% 이상/ })).toContainText("지금 익절");
  await reach(page).getByRole("button", { name: /^\+5% 이상/ }).click();
  await expectCode(page).toBe(`${source(AT, "3")}take_profit(5)\n`);
});

test("익절을 나눠 팔면 도달 비율 줄을 누를 수 없고 까닭을 보인다", async ({ page, scenario }) => {
  await openWith(page, scenario, source("", "3", "take_profit(5, portion=0.5)\ntake_profit(10)\n"));
  await expect(reach(page).getByRole("button", { name: /^\+3% 이상/ })).toBeDisabled();
  await expect(reach(page)).toContainText("익절을 여러 번에 나눠 팔고 있어 여기서는 바꿀 수 없습니다.");
});

const filled = (entry: number, exit: number, entryAt: "open" | "close", exitAt: "open" | "close"): BacktestTrade => {
  const bars = traceOf("005930").bars;
  const entryPrice = bars[entry]![entryAt];
  const exitPrice = bars[exit]![exitAt];
  return { code: "005930", name: "삼성전자", entryDate: dayOf(entry), entryPrice, quantity: 10, exitDate: dayOf(exit), exitPrice, profit: (exitPrice - entryPrice) * 10, returnPct: Math.round((exitPrice / entryPrice - 1) * 10_000) / 100, reason: "signal", label: null, barsHeld: Math.max(1, exit - entry), mfePct: 1, maePct: -1 };
};

for (const [name, trade] of [
  ["신호일 종가에 사서 뒤의 종가에 판", filled(200, 203, "close", "close")],
  ["산 날 종가에 판", filled(210, 210, "open", "close")],
] as const) {
  test(`${name} 매매의 산 표시와 판 표시가 실제 날짜와 값에 놓인다`, async ({ page, scenario }) => {
    serveBacktest(scenario);
    scenario.on("/api/backtest/run", (request: Request) => {
      const response = answer((request.postDataJSON() as BacktestRequest).source) as Extract<BacktestResponse, { kind: "done" }>;
      return { body: { ...response, result: { ...response.result, trades: [trade], columns: columnsOf([trade]), tradeCount: 1 } } };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/backtest");
    await page.getByRole("region", { name: "매매", exact: true }).scrollIntoViewIfNeeded();
    const chart = page.getByRole("img", { name: "삼성전자 타점 차트" });
    await expect(chart).toHaveAttribute("data-buy-date", trade.entryDate);
    await expect(chart).toHaveAttribute("data-buy-price", String(trade.entryPrice));
    await expect(chart).toHaveAttribute("data-sell-date", trade.exitDate!);
    await expect(chart).toHaveAttribute("data-sell-price", String(trade.exitPrice));
    await expect(chart).toHaveAttribute("data-marks", "2");
  });
}

test("휴대폰에서도 신호일 종가 어림값 안내가 보이고 가로로 넘치지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.addInitScript((code) => localStorage.setItem("vally.backtest.draft", code), source(AT, "3"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/backtest");
  await expect(page.getByTestId("phone-bt-kpis")).toBeVisible();
  await expect(notice(page)).toBeVisible();
  await expect(grid(page)).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
