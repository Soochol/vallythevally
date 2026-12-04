import type { Page, Request } from "@playwright/test";
import type { BacktestCandidates } from "../src/api/generated/BacktestCandidates";
import type { BacktestDiagnostic } from "../src/api/generated/BacktestDiagnostic";
import type { BacktestParamSpec } from "../src/api/generated/BacktestParamSpec";
import type { BacktestRequest } from "../src/api/generated/BacktestRequest";
import type { BacktestResponse } from "../src/api/generated/BacktestResponse";
import type { BacktestResult } from "../src/api/generated/BacktestResult";
import type { BacktestSpan } from "../src/api/generated/BacktestSpan";
import type { BacktestTrace } from "../src/api/generated/BacktestTrace";
import type { BacktestTraceRequest } from "../src/api/generated/BacktestTraceRequest";
import type { BacktestTrade } from "../src/api/generated/BacktestTrade";
import type { BacktestVerdict } from "../src/api/generated/BacktestVerdict";
import { cell, expect, fixedWait, test, withFirstChart, type Scenario } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;

function dayOf(index: number): string {
  return new Date(Date.UTC(2025, 0, 2) + index * 86_400_000).toISOString().slice(0, 10);
}

const NAMES: Record<string, string> = { "005930": "삼성전자", "000660": "SK하이닉스" };

function tradesOf(count: number): BacktestTrade[] {
  return Array.from({ length: count }, (_, i) => {
    const code = i % 2 === 0 ? "005930" : "000660";
    const entry = 300 - i * 2;
    const closed = i > 0;
    const ret = closed ? Math.round(Math.sin(i) * 800) / 100 : null;
    return { code, name: NAMES[code]!, entryDate: dayOf(entry), entryPrice: 70_000 + i * 10, quantity: 100, exitDate: closed ? dayOf(entry + 1) : null, exitPrice: closed ? 70_000 * (1 + ret! / 100) : null, profit: closed ? 7_000 * ret! : null, returnPct: ret, reason: closed ? (i % 3 === 0 ? "stop_loss" : "signal") : null, label: closed && i % 3 !== 0 ? "5일선 이탈" : null, barsHeld: 1 + (i % 7), mfePct: closed ? Math.max(0, ret!) + 2 : 0, maePct: closed ? Math.min(0, ret!) - 1 : 0 };
  });
}

const REASON_CODES: Record<string, number> = { signal: 0, stop_loss: 1 };

function columnsOf(trades: BacktestTrade[]): BacktestResult["columns"] {
  const closed = trades.filter((t) => t.exitDate !== null).reverse();
  const codes = [...new Set(closed.map((t) => t.code))];
  return {
    reasons: ["signal", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"],
    returnPct: closed.map((t) => t.returnPct!),
    profit: closed.map((t) => t.profit!),
    barsHeld: closed.map((t) => t.barsHeld),
    mfePct: closed.map((t) => t.mfePct),
    maePct: closed.map((t) => t.maePct),
    reason: closed.map((t) => REASON_CODES[t.reason!]!),
    regime: closed.map((_, i) => (i % 3 === 0 ? -1 : 1)),
    codes,
    code: closed.map((t) => codes.indexOf(t.code)),
    entryDay: closed.map((t) => Number(t.entryDate.replaceAll("-", ""))),
    entryMinute: closed.map(() => 0),
    stopLossPct: 8,
    closed: closed.length,
  };
}

function traceOf(code: string): BacktestTrace {
  const bars = Array.from({ length: 320 }, (_, i) => {
    const close = 70_000 + Math.sin(i / 9) * 4_000;
    return { date: dayOf(i), open: close - 300, high: close + 600, low: close - 700, close };
  });
  return { code, name: NAMES[code] ?? code, period: "1D", bars, plots: [{ label: "60일선", values: bars.map((b, i) => (i < 59 ? null : b.close - 500)) }] };
}

const PARAM = /param\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)(?:\s*,\s*step=([\d.]+))?(?:\s*,\s*label="([^"]*)")?/g;

function spanAt(source: string, start: number, end: number): BacktestSpan {
  const before = source.slice(0, start);
  const line = before.split("\n").length;
  const col = start - (before.lastIndexOf("\n") + 1) + 1;
  return { line, col, endLine: line, endCol: col + (end - start) };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

function answer(source: string): BacktestResponse {
  const lines = source.split("\n");
  const bad = lines.findIndex((line) => /^\s*import\b/.test(line));
  if (bad >= 0) {
    const diagnostics: BacktestDiagnostic[] = [{ line: bad + 1, col: 1, endLine: bad + 1, endCol: 7, category: "blocked", message: "`import`는 쓸 수 없습니다. 전략 코드는 외부 모듈을 불러올 수 없고, 필요한 함수는 내장 함수로 제공됩니다." }];
    return { kind: "invalid", diagnostics };
  }
  const params: BacktestParamSpec[] = [...source.matchAll(PARAM)].map((match, id) => {
    const start = (match.index ?? 0) + match[0].indexOf(match[1]!);
    return { id, name: null, label: match[5] ?? null, value: Number(match[1]), low: Number(match[2]), high: Number(match[3]), step: match[4] ? Number(match[4]) : null, at: spanAt(source, start, start + match[1]!.length) };
  });
  const strategy = /strategy\([^)]*\)/.exec(source);
  const period = /period=("[^"]*")/.exec(source);
  const periodCode = period ? period[1]!.slice(1, -1) : "1D";
  const total = Math.round((hash(source) - 0.3) * 1000) / 1000;
  const equity = Array.from({ length: 120 }, (_, i) => ({ date: `2025-${String(1 + Math.floor(i / 10)).padStart(2, "0")}-${String(1 + (i % 10)).padStart(2, "0")}`, equity: 1e8 * (1 + (total * i) / 119 + 0.02 * Math.sin(i / 5)), drawdown: Math.abs(0.02 * Math.sin(i / 5)) }));
  const result: BacktestResult = {
    generation: 7,
    name: "시험 전략",
    period: periodCode,
    firstDay: equity[0]!.date,
    lastDay: equity.at(-1)!.date,
    stocks: 2400,
    survivorsOnly: true,
    delisted: 2,
    badges: [
      { kind: "approximate", series: "market_cap", message: "`market_cap`은 오늘 상장주식수에 그날 종가를 곱한 근사값입니다." },
      { kind: "range", series: "program_net", message: "`program_net`는 수집을 시작한 2025-06-02부터 있어 실행 범위를 그날부터로 줄였습니다." },
    ],
    params: params.map((p) => p.value),
    metrics: { startEquity: 1e8, endEquity: 1e8 * (1 + total), totalReturn: total, cagr: total / 2, maxDrawdown: 0.12, sharpe: 1.1, sortino: 1.4, trades: 321, openTrades: 3, winRate: 0.48, payoffRatio: 1.7, profitFactor: 1.3, averageBarsHeld: 9.5, calmar: total / 2 / 0.12, volatility: 0.21, exposure: 0.63, turnover: 5.5, positions: 300, positionWinRate: 0.44, expectancy: 12_345, averageReturn: 0.008, sqn: 1.8, averageWin: 410_000, averageLoss: 230_000, bestTrade: 0.42, worstTrade: -0.15, maxConsecutiveLosses: 6, longestDrawdownBars: 48, recoveryBars: 21, monthlyWinRate: 0.57 },
    equity,
    ghost: equity.map((p, i) => ({ date: p.date, equity: p.equity * (1 + 0.0005 * i), drawdown: 0 })),
    monthly: Array.from({ length: 14 }, (_, i) => ({ year: 2025 + Math.floor(i / 12), month: (i % 12) + 1, value: Math.round(Math.sin(i + total * 10) * 600) / 10_000 })),
    trades: tradesOf(120),
    columns: columnsOf(tradesOf(120)),
    tradeCount: 324,
    elapsedMs: 412,
    benchmark: { index: "kospi", name: "코스피", fromDay: equity[0]!.date, equity: equity.map((p, i) => ({ date: p.date, equity: 1e8 * (1 + (0.05 * i) / 119), drawdown: 0 })), totalReturn: 0.05, cagr: 0.025, excessReturn: total - 0.05, alpha: 0.031, beta: 0.82, correlation: 0.6, trackingError: 0.14, informationRatio: 0.35, upCapture: 0.9, downCapture: 0.7 },
  };
  return { kind: "done", result, cached: false, source: { params, strategy: strategy ? spanAt(source, strategy.index, strategy.index + strategy[0].length) : null, period: period ? spanAt(source, period.index + "period=".length, period.index + period[0].length) : null } };
}

function verdictAnswer(source: string): BacktestVerdict {
  const done = answer(source);
  const base = done.kind === "done" ? done.result.metrics : sweepMetrics(0.18);
  const holdoutFrom = /holdout\(\s*from="(\d{4}-\d{2}-\d{2})"\s*\)/.exec(source);
  const splitDay = holdoutFrom ? holdoutFrom[1]! : "2025-09-01";
  const inSample = { ...base, cagr: 0.24, totalReturn: 0.42, maxDrawdown: 0.1, trades: 220 };
  const outOfSample = { ...base, cagr: 0.19, totalReturn: 0.16, maxDrawdown: 0.12, trades: 101 };
  const stressed = { ...base, cagr: 0.2, totalReturn: 0.36, maxDrawdown: 0.13 };
  const params = [...source.matchAll(PARAM)];
  const offsets: ReadonlyArray<[number, number]> =
    params.length === 0
      ? []
      : params.length === 1
        ? [[-1, 0], [1, 0]]
        : [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const neighbors = offsets.map(([dx, dy], i) => ({
    dx,
    dy,
    inSample: { ...inSample, cagr: i === 7 ? 0.1 : 0.22 + (i % 3) * 0.01 },
  }));
  return { splitDay, inSample, outOfSample, stressed, neighbors };
}

function serveVerdict(scenario: Scenario): BacktestRequest[] {
  const seen: BacktestRequest[] = [];
  scenario.on("/api/backtest/verdict", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    seen.push(body);
    return { body: verdictAnswer(body.source) };
  });
  return seen;
}

function serveBacktest(scenario: Scenario, traced: string[] = []): string[] {
  const seen: string[] = [];
  serveVerdict(scenario);
  scenario.on("/api/backtest/trace", (request: Request) => {
    const body = request.postDataJSON() as BacktestTraceRequest;
    traced.push(body.code);
    return { body: traceOf(body.code) };
  });
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    seen.push(body.source);
    return { body: answer(body.source) };
  });
  return seen;
}

const code = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const readCode = (page: Page) => code(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
async function writeCode(page: Page, text: string) {
  const editor = code(page);
  await editor.focus();
  await page.keyboard.press("Control+a");
  await editor.evaluate((el, value) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}
const expectCode = (page: Page) => expect.poll(() => readCode(page));
const kpi = (page: Page, key: string) => page.locator(`[data-kpi="${key}"]`);
const resultTab = (page: Page, name: string) => page.getByRole("tablist", { name: "결과 보기" }).getByRole("tab", { name, exact: true });

test("코드 글자를 고치면 다시 계산해 KPI가 바뀌고 주기 단추가 코드의 period를 고친다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const before = await kpi(page, "total").getAttribute("data-value");
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(9)"));
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(9)");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", before!);
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-points", "120");

  await expect(page.getByRole("group", { name: "봉 주기" }).getByRole("button")).toHaveText(["일", "주", "월"]);
  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true }).click();
  await expectCode(page).toMatch(/period="1W"/);
  await expect.poll(() => seen.at(-1)).toContain('period="1W"');
  await expect(page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("코드에 오류가 있으면 오류 줄이 표시되고 마지막으로 통과한 결과가 남는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const passed = await kpi(page, "total").getAttribute("data-value");
  const fixed = await readCode(page);
  await writeCode(page, `import os\n${fixed}`);
  const errors = page.getByRole("list", { name: "코드 오류" });
  await expect(errors.getByRole("listitem")).toHaveCount(1);
  await expect(errors.getByRole("listitem")).toHaveAttribute("data-line", "1");
  await expect(errors).toContainText("`import`는 쓸 수 없습니다");
  await expect(page.locator(".cm-line[data-error]")).toHaveCount(1);
  await expect(page.locator(".cm-line").first()).toHaveAttribute("data-error", "");
  await expect(page.getByRole("note")).toHaveText("코드에 오류가 있어 마지막으로 통과한 결과를 보여 주는 중입니다");
  await expect(kpi(page, "total")).toHaveAttribute("data-value", passed!);

  await writeCode(page, fixed);
  await expect(errors).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("조절기를 움직이면 코드의 param() 기본값 글자가 바뀌고 그 코드로 다시 계산한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const slider = page.getByRole("slider", { name: "신고가 봉 수" });
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue("60");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/n = param\(65, 10, 180, step=5/);
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/n = param\(70, 10, 180, step=5/);
  await expect.poll(() => seen.at(-1)).toContain("param(70, 10, 180");
  const multiplier = page.getByRole("slider", { name: "거래대금 배수" });
  await multiplier.focus();
  await page.keyboard.press("ArrowLeft");
  await expectCode(page).toMatch(/mult = param\(1\.5, 1\.0, 5\.0/);
  await expectCode(page).toMatch(/n = param\(70, 10, 180/);
});

for (const width of [1440, 390]) {
  test(`${width}px에서 백테스트 페이지가 가로로 넘치지 않는다`, async ({ page, scenario }) => {
    serveBacktest(scenario);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/backtest");
    await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test("넓은 화면에서는 레일·코드·결과가 3단으로 놓인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const rail = await page.getByRole("complementary", { name: "스튜디오 레일" }).boundingBox();
  const codeBox = await page.getByRole("region", { name: "전략 코드 편집" }).boundingBox();
  const result = await page.getByRole("region", { name: "백테스트 결과" }).boundingBox();
  expect(rail!.width).toBeGreaterThanOrEqual(230);
  expect(codeBox!.x).toBeGreaterThan(rail!.x + rail!.width - 1);
  expect(result!.x).toBeGreaterThan(codeBox!.x + codeBox!.width - 1);
  expect(Math.abs(result!.y - codeBox!.y)).toBeLessThan(2);
});

test("작업대는 코드 아래에 파라미터 독을 두고 판정 띠·KPI를 결과 탭 위에 두며, 2단 포커스는 레일을 접고 Ctrl+\\로 돌아오며 배치를 기억한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(page.locator("[data-kpi]")).toHaveCount(8);
  const rail = page.getByRole("complementary", { name: "스튜디오 레일" });
  const dock = page.getByRole("region", { name: "전략 코드 편집" }).getByRole("region", { name: "파라미터 독" });
  const slider = dock.getByRole("slider", { name: "신고가 봉 수" });
  await expect(dock.locator('[data-axis="X"]')).toHaveText("X");
  await expect(dock.locator('[data-axis="Y"]')).toHaveText("Y");
  await expect(rail).toBeVisible();
  await resultTab(page, "검증").click();
  await expect(page.getByRole("region", { name: "신뢰도 점검" }).locator('li[data-check="survivors"]')).toContainText("빠진 2개만");
  await expect(page.getByRole("region", { name: "구간별 수익률" }).locator("li[data-window]")).toHaveCount(5);
  await expect(kpi(page, "total")).toBeVisible();
  await expect(slider).toBeVisible();
  const split = page.getByRole("separator", { name: "코드와 결과 경계" });
  await expect(split).toHaveAttribute("aria-valuenow", "44");
  await split.focus();
  await page.keyboard.press("ArrowRight");
  await expect(split).toHaveAttribute("aria-valuenow", "46");
  const layouts = page.getByRole("group", { name: "배치" });
  await layouts.getByRole("button", { name: "2단 포커스" }).click();
  await expect(rail).toBeHidden();
  await expect(page.getByRole("region", { name: "전략 코드 편집" })).toBeVisible();
  await page.reload();
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(layouts.getByRole("button", { name: "2단 포커스" })).toHaveAttribute("aria-pressed", "true");
  await expect(rail).toBeHidden();
  await page.keyboard.press("Control+Backslash");
  await expect(rail).toBeVisible();
  await expect(split).toHaveAttribute("aria-valuenow", "46");
  await code(page).focus();
  await page.keyboard.press("Control+Backslash");
  await expect(rail).toBeHidden();
  await page.keyboard.press("Control+Backslash");
  await expect(rail).toBeVisible();
});

test("편집기 상태 줄은 오류를 바로 알리고 읽은 대로 펼치기·접기를 전환한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const statusLine = page.locator(".bt-status-line");
  await expect(statusLine).toContainText("오류 없음");
  const readBackToggle = page.getByRole("button", { name: "읽은 대로" });
  await readBackToggle.click();
  await expect(readBackToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("region", { name: "읽은 대로" })).toBeVisible();
  await writeCode(page, `import os\n${await readCode(page)}`);
  await expect(statusLine).toContainText("오류 1건");
  await expect(page.getByRole("list", { name: "코드 오류" })).toBeVisible();
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
  await writeCode(page, (await readCode(page)).replace("import os\n", ""));
  await expect(statusLine).toContainText("오류 없음");
  await expect(page.getByRole("region", { name: "읽은 대로" })).toBeVisible();
  await readBackToggle.click();
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
});

test("좁은 화면에서는 KPI 띠를 둔 채 코드와 결과를 전환한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const views = page.getByRole("group", { name: "코드와 결과 전환" });
  await expect(code(page)).toBeHidden();
  await expect(resultTab(page, "성과")).toBeVisible();
  await views.getByRole("button", { name: "코드" }).click();
  await expect(code(page)).toBeVisible();
  await expect(kpi(page, "total")).toBeVisible();
  await expect(resultTab(page, "성과")).toBeHidden();
  await code(page).focus();
  await page.keyboard.press("Control+Backslash");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("group", { name: "배치" }).getByRole("button", { name: "3단 스튜디오" })).toHaveAttribute("aria-pressed", "true");
});

test("KPI 띠는 승률·거래 수를 포지션 기준으로 보이고, 전체 지표 서랍은 수익·위험·포지션·체결·운용으로 묶은 지표 전체를 연다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(page.locator("[data-kpi] dt")).toHaveText(["총수익률", "CAGR", "MDD", "샤프 · 무위험 0%", "Calmar", "수익 팩터", "승률", "거래 수"]);
  await expect(kpi(page, "win").locator("dd")).toHaveText("44%");
  await expect(kpi(page, "trades").locator("dd")).toHaveText("300");
  await page.getByRole("button", { name: "전체 지표" }).click();
  const drawerDialog = page.getByRole("dialog", { name: "전체 지표" });
  const sheet = drawerDialog.getByRole("region", { name: "지표 전체" });
  await expect(sheet.locator("[data-group] h3")).toHaveText(["수익", "위험 · 무위험 수익률 0%", "거래 · 포지션 기준", "체결 기준", "운용", "벤치마크 · 코스피"]);
  const risk = sheet.getByRole("region", { name: "위험 · 무위험 수익률 0%" });
  await expect(risk.locator('[data-metric="sharpe"]')).toHaveText("샤프1.10");
  await expect(risk.locator('[data-metric="recovery"]')).toHaveText("MDD 회복 기간21봉");
  await expect(sheet.getByRole("region", { name: "거래 · 포지션 기준" }).locator('[data-metric="expectancy"]')).toHaveText("기대값12,345원");
  const fills = sheet.getByRole("region", { name: "체결 기준" });
  await expect(fills.locator('[data-metric="fills"]')).toHaveText("체결 수321");
  await expect(fills.locator('[data-metric="fillWin"]')).toHaveText("체결 승률48.0%");
  await expect(sheet.getByRole("region", { name: "운용" }).locator('[data-metric="turnover"]')).toHaveText("회전율(연)5.5회");
  await drawerDialog.getByRole("button", { name: "닫기" }).click();
  await expect(drawerDialog).toHaveCount(0);
});

test("결과에 실린 벤치마크를 수익곡선에 겹치고 KPI 띠 아래에 대비를, 전체 지표 서랍에 벤치마크 묶음을 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(page.locator(".bt-equity-bench")).not.toHaveCount(0);
  await expect(page.getByLabel("벤치마크 대비").locator("div")).toHaveText(["코스피5.0%", /^초과[+−]\d+\.\d%p$/, "알파3.1%", "베타0.82"]);
  await page.getByRole("button", { name: "전체 지표" }).click();
  const group = page.getByRole("dialog", { name: "전체 지표" }).getByRole("region", { name: "벤치마크 · 코스피" });
  await expect(group.locator('[data-metric="beta"]')).toHaveText("베타0.82");
  await expect(group.locator('[data-metric="downCapture"]')).toHaveText("하락장 포착률70.0%");
});

test("읽은 대로 요약이 코드 문장을 따라 바뀐다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await page.getByRole("button", { name: "읽은 대로" }).click();
  const readBack = page.getByRole("region", { name: "읽은 대로" });
  await expect(readBack.locator('li[data-line="15"]')).toHaveText("15줄손절: 평균 단가보다 8% 내리면 판다.");
  await expect(readBack).toContainText("「60일 신고가 돌파」 일봉 전략, 시작 자산 1억 원.");
  await expect(readBack).toContainText("매도(5일선 이탈): 종가가 종가의 5봉 평균을 아래로 뚫음이면 다음 봉 시가에 판다.");
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(12)"));
  await expect(readBack.locator('li[data-line="15"]')).toHaveText("15줄손절: 평균 단가보다 12% 내리면 판다.");
  const slider = page.getByRole("slider", { name: "신고가 봉 수" });
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(readBack).toContainText("전 봉 65봉 고가 최고값");
});

test("서버 답을 기다리지 않고 편집기 안에서 오류 줄을 바로 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const held = scenario.hold("/api/backtest/run");
  await writeCode(page, `${await readCode(page)}x = smaa(close, 5)\n`);
  const errors = page.getByRole("list", { name: "코드 오류" });
  await expect(errors.getByRole("listitem")).toHaveCount(1);
  await expect(errors.getByRole("listitem")).toHaveAttribute("data-line", "18");
  await expect(errors).toContainText("`smaa`라는 이름이 없습니다. `sma`를 뜻했나요?");
  await expect(page.locator('.cm-line[data-error]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
  held.reply({ body: answer(await readCode(page)) });
});

test("이름을 치면 자동 완성이 뜨고 Enter로 넣으며 설명 말풍선이 따라온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("button", { name: "서식 맞추기" })).toBeEnabled();
  const editor = code(page);
  await editor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("fast = cross_");
  const list = page.getByRole("listbox", { name: "자동 완성" });
  await expect(list.getByRole("option")).toHaveText([/^cross_upcross_up\(a, b\)$/, /^cross_downcross_down\(a, b\)$/]);
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-completionInfo")).toContainText("직전 봉에 a ≤ b였고 이번 봉에 a > b.");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".cm-completionInfo")).toContainText("cross_down(a, b)");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expectCode(page).toMatch(/fast = cross_down\($/);
  await page.keyboard.type("close, sma(close, 5))");
  await expectCode(page).toMatch(/fast = cross_down\(close, sma\(close, 5\)\)$/);
  await page.keyboard.press("Escape");
  await page.keyboard.type("\nb = bre");
  await expect(list.getByRole("option")).toHaveText([/^breakoutbreakout\(length\)$/]);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await page.locator(".bt-tok-builtin", { hasText: "highest" }).first().hover();
  await expect(page.locator(".bt-cm-tip")).toContainText("highest(");
});

test("서식 맞추기는 코드를 정해진 모양으로 다시 쓴다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await writeCode(page, 'x=sma( close,20 )\nbuy( when = close>x , max_positions=5 )\n');
  await page.getByRole("button", { name: "서식 맞추기" }).click();
  await expectCode(page).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
  await expect.poll(() => seen.at(-1)).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
});

test("월별 수익률 표와 쪽으로 나눈 거래 내역을 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const months = page.getByRole("region", { name: "월별 수익률" });
  await expect(months.locator("tbody tr")).toHaveCount(2);
  await expect(months.locator('tr[data-year="2026"] td.bt-month:not([data-empty])')).toHaveCount(3);
  await expect(months.locator('tr[data-year="2025"] td.bt-month[data-value]')).toHaveCount(13);
  await resultTab(page, "거래").click();
  await expect(months).toBeHidden();
  const trades = page.getByRole("region", { name: "거래 내역" });
  await expect(trades).toContainText("최근 120건 / 전체 324건");
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  const pager = page.getByRole("navigation", { name: "거래 내역 쪽" });
  await expect(pager).toContainText("1 / 3쪽");
  await pager.getByRole("button", { name: "다음" }).click();
  await pager.getByRole("button", { name: "다음" }).click();
  await expect(pager).toContainText("3 / 3쪽");
  await expect(trades.locator("tbody tr")).toHaveCount(20);
  await expect(pager.getByRole("button", { name: "다음" })).toBeDisabled();
});

test("거래 줄을 누르면 타점과 plot 선이 그려지고 연동 색 차트의 종목이 바뀐다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, pageLink: "b", revision: ui.revision + 1 });
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  await expect(page.getByRole("tabpanel", { name: "거래" })).toContainText("거래 줄을 고르면 이 자리에 타점 차트가 나옵니다.");
  const row = page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[data-code="000660"]').first();
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => traced.at(-1)).toBe("000660");
  const chart = page.getByRole("img", { name: "SK하이닉스 타점 차트" });
  await expect(chart).toHaveAttribute("data-plots", "60일선");
  await expect(chart).toHaveAttribute("data-bars", "320");
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expect(chart).not.toHaveAttribute("data-marks", "0");
  await expect(page.getByRole("region", { name: "타점 차트" }).locator(".bt-trace-legend")).toHaveText("60일선");
  await page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "작업 영역", exact: true }).click();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: SK하이닉스/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("차트에서 열기는 작업 영역의 연동 색 차트로 간다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  await page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[data-code="000660"]').first().press("Enter");
  await page.getByRole("button", { name: "차트에서 열기" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("예시 문장을 누르면 새 전략 코드를 만들고 바뀐 줄과 읽은 것을 보이며 되돌릴 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  await page.getByRole("group", { name: "예시 문장" }).getByRole("button", { name: "60일 신고가를 거래대금 2배로 돌파하면 매수, 손절 8%" }).click();
  await expectCode(page).toMatch(/c1 = close > shift\(highest\(high, 60\), 1\)\nc2 = value > sma\(value, 20\) \* 2\n/);
  await expect(page.getByRole("list", { name: "읽은 것" }).getByRole("listitem")).toHaveText(["손절 8%", "60일 신고가 돌파", "거래대금이 20일 평균의 2배 넘음"]);
  await expect(page.getByRole("list", { name: "바뀐 줄" }).locator('li[data-kind="add"]').first()).toBeVisible();
  await expect(page.getByRole("list", { name: "코드 오류" })).toHaveCount(0);
  await expect.poll(() => seen.at(-1)).toContain("c2 = value > sma(value, 20) * 2");
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
  await expect(page.getByRole("button", { name: "되돌리기" })).toBeDisabled();
});

test("고치기 문장은 그 줄만 바꾸고, 못 읽은 말은 알리기만 하고 코드를 그대로 둔다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  const say = page.getByRole("textbox", { name: "말로 쓰기" });
  await say.fill("손절 10%로 바꿔줘");
  await page.getByRole("button", { name: "지금 코드 고치기" }).click();
  await expect(page.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(10)"]);
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(10)"));
  const edited = await readCode(page);
  await say.fill("손절 12%로 하고 보름달이 뜨면");
  await say.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분이 있어 코드를 바꾸지 않았습니다" })).toContainText("보름달이, 뜨면");
  await expectCode(page).toBe(edited);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

const LIMITS = { dayCalls: 30, monthCalls: 300, dayTokens: 300_000, monthTokens: 3_000_000 };
const usageOf = (calls: number) => ({ spent: { dayCalls: calls, monthCalls: calls, dayTokens: calls * 900, monthTokens: calls * 900 }, limits: LIMITS });

function serveAssist(scenario: Scenario, reply: (body: { source: string; sentence: string; mode: string }) => unknown) {
  const asked: { source: string; sentence: string; mode: string }[] = [];
  scenario.on("/api/script/assist", (request: Request) => {
    if (request.method() === "GET") return { body: { enabled: true, usage: usageOf(asked.length) } };
    const body = request.postDataJSON() as { source: string; sentence: string; mode: string };
    asked.push(body);
    return { body: reply(body) };
  });
  return asked;
}

test("못 읽은 말은 AI에게 물어 컴파일을 통과한 코드만 바뀐 줄과 함께 적용하고 사용량을 보이며 되돌릴 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const asked = serveAssist(scenario, (body) => ({ kind: "done", source: body.source.replace("stop_loss(8)", "stop_loss(12)"), attempts: 2, usage: usageOf(2) }));
  await page.goto("/backtest");
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 오늘 0/30회 · 이번 달 0/300회");
  const before = await readCode(page);
  const say = page.getByRole("textbox", { name: "말로 쓰기" });
  await say.fill("손절 12%로 하고 보름달이 뜨면");
  await say.press("Enter");
  await expect(page.getByRole("status", { name: "AI" })).toHaveText("AI가 고쳤습니다(2번째 답이 컴파일 검사를 통과)");
  expect(asked).toEqual([{ source: before, sentence: "손절 12%로 하고 보름달이 뜨면", mode: "edit" }]);
  await expect(page.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(12)"]);
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(12)"));
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 오늘 2/30회 · 이번 달 2/300회");
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분" })).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

test("0층이 다 읽은 말은 AI에게 보내지 않고, AI 한도에 걸리거나 고치지 못하면 코드를 그대로 둔다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const replies = [
    { kind: "limited", reason: "오늘 AI 요청 30회를 다 썼습니다", retryAt: "2026-12-02 00:00", usage: usageOf(30) },
    { kind: "failed", reason: "AI가 3번 쓴 코드가 모두 컴파일 검사에서 떨어져 적용하지 않았습니다", attempts: 3, diagnostics: [], usage: usageOf(30) },
  ];
  const asked = serveAssist(scenario, () => replies.shift());
  await page.goto("/backtest");
  await expect(page.getByLabel("AI 사용량")).toBeVisible();
  const say = page.getByRole("textbox", { name: "말로 쓰기" });
  await say.fill("손절 10%로 바꿔줘");
  await say.press("Enter");
  await expect(page.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(10)"]);
  const edited = await readCode(page);
  await say.fill("보름달이 뜨면 사줘");
  await say.press("Enter");
  await expect(page.getByRole("status", { name: "AI" })).toHaveText("AI에게 묻지 않았습니다: 오늘 AI 요청 30회를 다 썼습니다. 2026-12-02 00:00부터 다시 물을 수 있습니다");
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 오늘 30/30회 · 이번 달 30/300회");
  await say.press("Enter");
  await expect(page.getByRole("status", { name: "AI" })).toHaveText(/^AI가 고치지 못해 코드를 바꾸지 않았습니다: AI가 3번 쓴 코드가/);
  await expectCode(page).toBe(edited);
  expect(asked.map((a) => a.sentence)).toEqual(["보름달이 뜨면 사줘", "보름달이 뜨면 사줘"]);
});

interface StoredStrategy {
  id: string;
  name: string;
  source: string;
  lastRun: unknown;
  revision: number;
  updatedAt: number;
}

function serveStrategies(scenario: Scenario) {
  const store = new Map<string, StoredStrategy>();
  const puts: StoredStrategy[] = [];
  let clock = 1_794_152_000;
  scenario.on((url) => url.pathname === "/api/strategies" || url.pathname.startsWith("/api/strategies/"), (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/strategies") {
      const summaries = [...store.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).map(({ source, ...rest }) => ({ ...rest, compiles: !source.includes("smaa") }));
      return { body: summaries };
    }
    const id = decodeURIComponent(path.slice("/api/strategies/".length));
    const method = request.method();
    if (method === "GET") {
      const found = store.get(id);
      return found ? { body: found } : { status: 404, body: { error: { code: "not_found", message: "전략이 없습니다" } } };
    }
    if (method === "DELETE") {
      store.delete(id);
      return { status: 204 };
    }
    const input = request.postDataJSON() as Omit<StoredStrategy, "updatedAt">;
    const stored = store.get(id);
    if (stored && input.revision <= stored.revision) return { status: 409, body: { error: { code: "stale_revision", message: `더 새 편집(revision ${stored.revision})이 이미 저장돼 있습니다` } } };
    clock += 60;
    const saved = { ...input, updatedAt: clock };
    store.set(id, saved);
    puts.push(saved);
    return { body: saved };
  });
  return { store, puts };
}

const drawer = (page: Page) => page.getByRole("region", { name: "전략 서랍" });
const savedList = (page: Page) => page.getByRole("region", { name: "저장한 전략" });

test("Ctrl+S로 지금 코드와 마지막 실행 요약을 저장하고, 고치면 저장하지 않은 변경을 알리며 다시 저장하면 같은 전략의 새 판이 된다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("60일 신고가 돌파 · 저장하지 않은 전략");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await code(page).click();
  await page.keyboard.press("Control+s");
  await expect(drawer(page).getByRole("status")).toHaveText("「60일 신고가 돌파」을 저장했습니다");
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("60일 신고가 돌파 · 저장됨");
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ name: "60일 신고가 돌파", source: await readCode(page) });
  expect(puts[0]!.lastRun).toMatchObject({ trades: expect.any(Number), generation: expect.any(Number) });
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(9)"));
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("60일 신고가 돌파 · 저장하지 않은 변경 있음");
  await drawer(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("60일 신고가 돌파 · 저장됨");
  expect(puts.map((p) => p.id)).toEqual([puts[0]!.id, puts[0]!.id]);
  expect(puts[1]!.revision).toBeGreaterThan(puts[0]!.revision);
  expect(puts[1]!.source).toContain("stop_loss(9)");
  await page.reload();
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("60일 신고가 돌파 · 저장됨");
});

test("불러오기 목록은 오류 표시와 실행 요약을 보이고, 열기·복제·두 번 눌러 지우기를 하며 연 전략은 되돌릴 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { store } = serveStrategies(scenario);
  store.set("A", { id: "A", name: "골든크로스", source: 'strategy("골든크로스")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n', lastRun: { cagr: 0.1234, maxDrawdown: 0.205, sharpe: 1.2, trades: 1234, generation: 3, ranAt: 1_794_100_000 }, revision: 5, updatedAt: 1_794_100_000 });
  store.set("B", { id: "B", name: "작성 중", source: "buy(when=smaa(close, 5) > close)\n", lastRun: null, revision: 6, updatedAt: 1_794_100_100 });
  await page.goto("/backtest");
  const before = await readCode(page);
  await drawer(page).getByRole("button", { name: "불러오기" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(2);
  await expect(savedList(page).locator("li").nth(0)).toContainText("작성 중오류 있음실행 기록 없음");
  await expect(savedList(page).locator('li[data-id="A"]')).toContainText("연 12.3% · 낙폭 -20.5% · 거래 1,234건");
  await savedList(page).getByRole("button", { name: "골든크로스 복제" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(3);
  await expect(savedList(page).locator("li").nth(0)).toContainText("골든크로스 사본");
  await expect.poll(() => [...store.values()].filter((s) => s.name === "골든크로스 사본").map((s) => s.source)).toEqual([store.get("A")!.source]);
  await savedList(page).getByRole("button", { name: "골든크로스 열기" }).click();
  await expectCode(page).toBe(store.get("A")!.source);
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText("골든크로스 · 저장됨");
  await expect(savedList(page)).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
  await drawer(page).getByRole("button", { name: "불러오기" }).click();
  await savedList(page).getByRole("button", { name: "작성 중 지우기" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(3);
  await savedList(page).getByRole("button", { name: "작성 중 정말 지우기" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(2);
  expect(store.has("B")).toBe(false);
  await savedList(page).getByRole("button", { name: "골든크로스 지우기" }).click();
  await savedList(page).getByRole("button", { name: "골든크로스 정말 지우기" }).click();
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText(/ · 저장하지 않은 전략$/);
});

test("더 새 판이 이미 저장돼 있으면 저장을 거절한 이유를 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveStrategies(scenario);
  scenario.on((url, request) => url.pathname.startsWith("/api/strategies/") && request.method() === "PUT", () => ({ status: 409, body: { error: { code: "stale_revision", message: "더 새 편집(revision 99)이 이미 저장돼 있습니다" } } }));
  await page.goto("/backtest");
  await drawer(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(drawer(page).getByRole("alert")).toHaveText("더 새 편집(revision 99)이 이미 저장돼 있습니다");
  await expect(drawer(page).getByLabel("저장 상태")).toHaveText(/저장하지 않은 전략$/);
});

const compareRow = (page: Page, key: string) => page.getByRole("table", { name: "Run Diff 지표" }).locator(`tr[data-metric="${key}"] td`);

test("지금 결과를 A로 고정하면 코드를 고친 B와 Run Diff(지표·파라미터·코드 차이·겹친 곡선)를 보이고 닫을 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const before = { total: await kpi(page, "total").locator("dd").innerText(), trades: await kpi(page, "trades").locator("dd").innerText() };
  await page.getByRole("button", { name: "A로 고정" }).click();
  const panel = page.getByRole("region", { name: "Run Diff" });
  await expect(panel.getByRole("columnheader")).toHaveText(["지표", "A 60일 신고가 돌파", "B 지금", "B − A"]);
  await expect(compareRow(page, "total")).toHaveText([before.total, before.total, "±0.0%p"]);
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(12)"));
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(12)");
  await expect(kpi(page, "total").locator("dd")).not.toHaveText(before.total);
  const after = { total: await kpi(page, "total").locator("dd").innerText(), trades: await kpi(page, "trades").locator("dd").innerText() };
  await expect(compareRow(page, "total").nth(0)).toHaveText(before.total);
  await expect(compareRow(page, "total").nth(1)).toHaveText(after.total);
  const pct = (text: string) => Number(text.replace("%", ""));
  const delta = pct(after.total) - pct(before.total);
  await expect(compareRow(page, "total").nth(2)).toHaveText(`${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1)}%p`);
  await expect(compareRow(page, "total").nth(2)).toHaveAttribute("data-verdict", delta > 0 ? "better" : "worse");
  await expect(compareRow(page, "trades").nth(0)).toHaveText(before.trades);
  await expect(panel.getByRole("list", { name: "코드 차이" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(12)"]);
  await expect(page.getByLabel("곡선 범례")).toHaveText("B 지금A 60일 신고가 돌파환상 곡선코스피");
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-pinned", /^[1-9]\d*$/);
  await expect(page.locator(".bt-equity-pin")).not.toHaveCount(0);
  await panel.getByRole("button", { name: "비교 닫기" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".bt-equity-pin")).toHaveCount(0);
});

test("저장한 전략을 서랍에서 A로 고정하면 그 코드를 따로 돌려 비교하고 지금 실행은 그대로 둔다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const runs: BacktestRequest[] = [];
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    runs.push(body);
    return { body: answer(body.source) };
  });
  const { store } = serveStrategies(scenario);
  const saved = 'strategy("골든크로스")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n';
  store.set("A", { id: "A", name: "골든크로스", source: saved, lastRun: null, revision: 5, updatedAt: 1_794_100_000 });
  store.set("B", { id: "B", name: "작성 중", source: "buy(when=smaa(close, 5) > close)\n", lastRun: null, revision: 6, updatedAt: 1_794_100_100 });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const current = await readCode(page);
  const mine = runs.at(-1)!.session;
  await drawer(page).getByRole("button", { name: "불러오기" }).click();
  await expect(savedList(page).getByRole("button", { name: "작성 중 A로 고정" })).toBeDisabled();
  await savedList(page).getByRole("button", { name: "골든크로스 A로 고정" }).click();
  await expect(drawer(page).getByRole("status")).toHaveText("「골든크로스」을 A로 고정했습니다");
  const pinRun = runs.find((r) => r.source === saved)!;
  expect(pinRun.session).not.toBe(mine);
  await expect(page.getByRole("region", { name: "Run Diff" }).getByRole("columnheader").nth(1)).toHaveText("A 골든크로스");
  const pinned = answer(saved) as Extract<BacktestResponse, { kind: "done" }>;
  await expect(compareRow(page, "total").nth(0)).toHaveText(`${(pinned.result.metrics.totalReturn * 100).toFixed(1)}%`);
  await expectCode(page).toBe(current);
});

function sweepReply(lines: unknown[]): { body: Uint8Array; headers: Record<string, string> } {
  return { body: new TextEncoder().encode(lines.map((line) => JSON.stringify(line)).join("\n") + "\n"), headers: { "content-type": "application/x-ndjson" } };
}

const sweepMetrics = (cagr: number) => ({ startEquity: 1e8, endEquity: 1e8 * (1 + cagr), totalReturn: cagr * 2, cagr, maxDrawdown: 0.2 - cagr / 2, sharpe: cagr * 10, sortino: null, trades: 10, openTrades: 0, winRate: 0.5, payoffRatio: 1, profitFactor: 1.2, averageBarsHeld: 4, calmar: null, volatility: null, exposure: null, turnover: null, positions: 10, positionWinRate: 0.5, expectancy: null, averageReturn: null, sqn: null, averageWin: null, averageLoss: null, bestTrade: null, worstTrade: null, maxConsecutiveLosses: 0, longestDrawdownBars: 0, recoveryBars: null, monthlyWinRate: null });
const sweepGrid = (page: Page) => page.getByRole("region", { name: "감도 지도" });

test("감도 지도는 두 param 축의 칸을 흘려 받아 칠하고 고원·봉우리를 말하며, 칸을 누르면 코드의 두 param 값이 바뀐다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  const asked: Array<{ x: number; y: number | null; source: string; segment?: string }> = [];
  const xs = [50, 60, 70];
  const ys = [1.5, 2, 2.5];
  const cagr = [[0.02, 0.03, 0.02], [0.03, 0.25, 0.03], [0.02, 0.03, 0.04]];
  scenario.on("/api/backtest/sweep", (request: Request) => {
    asked.push(request.postDataJSON() as { x: number; y: number | null; source: string; segment?: string });
    const cells = [];
    for (const y of [0, 2, 1]) for (const x of [0, 2, 1]) cells.push({ kind: "cell", x, y, metrics: sweepMetrics(cagr[y]![x]!), error: null });
    return sweepReply([{ kind: "started", x: { id: 0, label: "신고가 봉 수", values: xs }, y: { id: 1, label: "거래대금 배수", values: ys }, cells: 9, generation: 1 }, ...cells, { kind: "done", cells: 9, elapsedMs: 1234 }]);
  });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await resultTab(page, "검증").click();
  const panel = sweepGrid(page);
  await expect(panel.getByLabel("가로 축")).toHaveValue("0");
  await expect(panel.getByLabel("세로 축")).toHaveValue("1");
  await panel.getByRole("button", { name: "스윕 실행" }).click();
  await expect(panel.getByRole("status", { name: "스윕 상태" })).toHaveText("9칸을 1.2초에 계산했습니다");
  expect(asked).toEqual([expect.objectContaining({ x: 0, y: 1, segment: "in_sample", source: await readCode(page) })]);
  await expect(panel.getByRole("progressbar", { name: "스윕 진행" })).toHaveText("9/9칸");
  const table = panel.getByRole("table", { name: "거래대금 배수 × 신고가 봉 수 감도" });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.getByRole("button", { name: "신고가 봉 수 60, 거래대금 배수 2: 25.0%" })).toBeVisible();
  await expect(table.locator("td[data-best]")).toHaveText("25.0%");
  await expect(panel.getByLabel("감도 판정")).toHaveText("봉우리: 가장 좋은 칸(신고가 봉 수 60 · 거래대금 배수 2)만 두드러지고 둘레는 떨어집니다. 이 값에 맞춘 과최적화일 수 있습니다.");
  await expect(page.getByRole("region", { name: "판정 신호" }).locator('li[data-signal="terrain"]')).toHaveAttribute("data-tone", "bad");
  await expect(page.getByRole("region", { name: "2×2 판정 지도" }).locator("[data-quadrant][data-active]")).toHaveCount(1);
  await panel.getByLabel("지표").selectOption("sharpe");
  await expect(table.locator("td[data-best]")).toHaveText("2.50");
  await table.getByRole("button", { name: "신고가 봉 수 70, 거래대금 배수 2.5: 0.40" }).click();
  await expectCode(page).toMatch(/n = param\(70, 10, 180, step=5, label="신고가 봉 수"\)\nmult = param\(2\.5, 1\.0, 5\.0, step=0\.5, label="거래대금 배수"\)/);
  await expect.poll(() => seen.at(-1)).toContain("param(2.5, 1.0, 5.0");
  await expect(page.getByRole("slider", { name: "신고가 봉 수" })).toHaveValue("70");
  await expect(page.getByRole("slider", { name: "거래대금 배수" })).toHaveValue("2.5");
});

test("스윕 중에 취소하면 요청을 끊고 계산한 칸까지만 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const held = scenario.hold("/api/backtest/sweep");
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await resultTab(page, "검증").click();
  const panel = sweepGrid(page);
  await panel.getByRole("button", { name: "스윕 실행" }).click();
  await held.received;
  await panel.getByRole("button", { name: "취소" }).click();
  await expect(panel.getByRole("status", { name: "스윕 상태" })).toHaveText("취소했습니다. 0칸까지 계산했습니다");
  await expect(panel.getByRole("button", { name: "스윕 실행" })).toBeEnabled();
});

test("수익곡선에 비용·체결 제약을 끈 환상 곡선을 겹치고 그 차이를 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(page.getByLabel("곡선 범례")).toHaveText("수익곡선환상 곡선코스피");
  await expect(page.locator(".bt-equity-ghost")).not.toHaveCount(0);
  await expect(page.getByLabel("환상 곡선과의 차이")).toHaveText(/^비용·체결 제약을 끈 환상 곡선보다 \d+\.\d%p 낮습니다$/);
});

test("상태 줄은 판에 오른 상장폐지 종목 수와 그 전분이 빠졌음을 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const survivors = page.locator(".bt-survivors");
  await expect(survivors).toHaveText(" · 상장폐지 2종목 포함(보존 뒤분만)");
  await expect(survivors).toHaveAttribute("title", /그 전 상장폐지분은 아직 없어/);
});

test("결과의 계열 배지를 상태 줄 아래에 종류와 설명으로 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const badges = page.getByRole("list", { name: "계열 배지" }).getByRole("listitem");
  await expect(badges).toHaveText(["근사 market_cap", "범위 program_net"]);
  await expect(badges.nth(1)).toHaveAttribute("title", /수집을 시작한 2025-06-02부터/);
});

function minuteBars(code: string, request: Request) {
  const url = new URL(request.url());
  const now = Math.floor(Date.now() / 1000);
  const start = now - 40 * 86_400;
  const t0 = start - (start % 86_400) - 9 * 3600 + 9 * 3600;
  const bars = Array.from({ length: 40 * 7 }, (_, i) => {
    const day = Math.floor(i / 7);
    const t = t0 + day * 86_400 + (i % 7) * 3600;
    const base = code === "005930" ? 70_000 : 150_000;
    const c = Math.round(base * (1 + 0.03 * Math.sin(i / 6)));
    return { t, o: c - 100, h: c + 200, l: c - 200, c, v: 10_000 };
  });
  return { symbol: code, venue: url.searchParams.get("venue"), period: url.searchParams.get("period"), bars, current: null, nextBefore: null, seq: null };
}

test("분봉 전략은 종목·기간 한도를 이유와 함께 막고, 분봉을 받아 브라우저에서 돌린다", async ({ page, scenario }) => {
  const runs = serveBacktest(scenario);
  const asked: string[] = [];
  scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("period") ?? "").endsWith("m"), (request: Request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol")!;
    asked.push(`${symbol} ${new URL(request.url()).searchParams.get("period")}`);
    return { body: minuteBars(symbol, request) };
  });
  scenario.on("/api/backtest/vi", (request: Request) => {
    const code = new URL(request.url()).searchParams.get("code")!;
    return { body: { code, covered: code === "005930" ? ["2026-11-20", "2026-11-23"] : [], days: [] } };
  });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const before = runs.length;
  await writeCode(page, 'strategy("분 돌파", period="60m", capital=10000000)\nbuy(when=cross_up(sma(close, 5), sma(close, 20)), max_positions=2)\nsell(when=cross_down(sma(close, 5), sma(close, 20)))\nfills(volume_share=100, price_limits=False)\n');
  const panel = page.getByRole("complementary", { name: "스튜디오 레일" }).getByRole("region", { name: "분봉 받기" });
  await expect(panel).toBeVisible();
  const codes = panel.getByRole("textbox", { name: "종목코드(쉼표나 빈칸으로 구분)" });
  await codes.fill(Array.from({ length: 21 }, (_, i) => String(100_000 + i)).join(","));
  await expect(panel.getByRole("alert", { name: "분봉 받기를 막은 이유" })).toHaveText("종목은 20개까지입니다. 지금 21개입니다.");
  await expect(panel.getByRole("button", { name: "분봉 받기" })).toBeDisabled();
  await codes.fill("005930, 000660");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByLabel("분봉 받기 범위")).toContainText("2종목 · 예상 조회 약 4번(종목당 2번)");
  await panel.getByRole("button", { name: "분봉 받기" }).click();
  const rows = panel.getByRole("list", { name: "종목별 진행률" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("005930");
  await expect(rows.nth(0)).toContainText("다 받음 · 1쪽 · 280봉 · VI 기록 2일");
  await expect(rows.nth(1)).toContainText("다 받음 · 1쪽 · 280봉 · VI 기록 0일");
  await expect(panel.getByLabel("분봉 체결 규칙")).toContainText("VI 단일가 구간 봉에서는 체결하지 않고");
  await expect(page.getByRole("status").filter({ hasText: "60m" })).toContainText("2종목 · 60m");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  expect(asked).toEqual(["005930 60m", "000660 60m"]);
  expect(runs.length).toBe(before);
});

test("개요는 수익곡선과 Underwater가 십자선을 나누고 로그·곡선 끄기·끌어 고르기를 하며, 월 칸은 수익곡선을 그 달로 좁히고 거래를 거른다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const chart = page.getByRole("img", { name: "수익곡선" });
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  const plot = page.getByRole("group", { name: /^곡선 읽기/ });
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  const readout = plot.getByRole("status");
  await expect(readout).toContainText("2025-01-01");
  await expect(readout).toContainText("수익곡선 100.0");
  await expect(readout).toContainText("낙폭");
  await expect(plot.locator(".bt-crosshair")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(readout).toHaveCount(0);
  const edge = (await chart.boundingBox())!;
  await page.mouse.move(edge.x + edge.width - 1, edge.y + edge.height / 2);
  await expect(readout).toContainText("2025-12-10");
  await page.mouse.move(edge.x + 1, edge.y + edge.height / 2);
  await expect(readout).toContainText("2025-01-01");
  await page.mouse.move(0, 0);

  await page.getByLabel("곡선 범례").getByRole("checkbox", { name: "코스피" }).uncheck();
  await expect(page.locator(".bt-equity-bench")).toHaveCount(0);
  await expect(page.getByLabel("곡선 범례")).toHaveText("수익곡선환상 곡선코스피");
  await page.getByRole("button", { name: "로그", exact: true }).click();
  await expect(chart).toHaveAttribute("data-scale", "log");

  const box = (await chart.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute("data-from", /^2025-0[34]-/);
  await expect(chart).toHaveAttribute("data-to", /^2025-0[67]-/);
  await page.getByRole("button", { name: "전체 보기" }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await expect(page.getByRole("list", { name: "깊은 낙폭" }).getByRole("listitem").first()).toContainText(/^1−2\.0% · \d+일 · 회복 전/);

  await resultTab(page, "거래").click();
  await page.getByRole("region", { name: "거래 내역" }).locator("tbody tr").first().click();
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();
  await resultTab(page, "성과").click();
  const months = page.getByRole("region", { name: "월별 수익률" });
  await expect(months.locator("tfoot th")).toHaveText("평균");
  const march = months.getByRole("button", { name: /^2025-03 / });
  await march.click();
  await expect(march).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-from", "2025-02-10");
  await expect(chart).toHaveAttribute("data-to", "2025-03-10");
  await expect(page.getByRole("figure", { name: "수익곡선과 낙폭" })).toContainText("2025-03만 보는 중");
  await resultTab(page, "거래").click();
  const trades = page.getByRole("region", { name: "거래 내역" });
  await expect(trades).toContainText("불러온 최근 120건 가운데 2025-03에 진입하거나 청산한 거래 14건");
  await expect(trades.locator("tbody tr")).toHaveCount(14);
  await expect(trades.locator('tbody tr[aria-selected="true"]')).toHaveCount(0);
  await expect(page.getByRole("region", { name: "타점 차트" })).toHaveCount(0);
  await trades.getByRole("button", { name: "2025-03 거르기 풀기" }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();
  await resultTab(page, "성과").click();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await expect(march).toHaveAttribute("aria-pressed", "false");
});

test("고른 달이 새 결과에 없으면 달 거르기와 구간 좁히기를 풀어 새 결과를 거르지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("later")) return { body: done };
    return { body: { ...done, result: { ...done.result, monthly: done.result.monthly.map((m) => ({ ...m, year: m.year + 2 })) } } };
  });
  await page.goto("/backtest");
  const chart = page.getByRole("img", { name: "수익곡선" });
  await page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-02-10");
  await writeCode(page, `${await readCode(page)}\nlater = 1\n`);
  await expect(page.getByRole("region", { name: "월별 수익률" }).locator('tr[data-year="2027"]')).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await expect(page.getByRole("button", { name: "전체 보기" })).toHaveCount(0);
  await writeCode(page, (await readCode(page)).replace("\nlater = 1\n", ""));
  await expect(page.getByRole("region", { name: "월별 수익률" }).locator('tr[data-year="2025"]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / })).toHaveAttribute("aria-pressed", "false");
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await resultTab(page, "거래").click();
  await expect(page.getByRole("region", { name: "거래 내역" }).locator("tbody tr")).toHaveCount(50);
});

test("A를 고정한 뒤 B의 봉이 성기게 바뀌어도 B 곡선과 Underwater를 A 전용 날짜를 건너 이어 그린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const served: string[] = [];
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    served.push(body.source);
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("sparse")) return { body: done };
    const keep = <T,>(points: T[]) => points.filter((_, i) => i % 2 === 0);
    return { body: { ...done, result: { ...done.result, equity: keep(done.result.equity), ghost: keep(done.result.ghost), benchmark: done.result.benchmark && { ...done.result.benchmark, equity: keep(done.result.benchmark.equity) } } } };
  });
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-points", "120");
  await page.getByRole("button", { name: "A로 고정" }).click();
  await writeCode(page, `${await readCode(page)}\nsparse = 1\n`);
  const chart = page.getByRole("img", { name: "수익곡선" });
  await expect(chart).toHaveAttribute("data-points", "60");
  for (const line of [".bt-equity-line", ".bt-equity-pin", ".bt-equity-ghost", ".bt-equity-bench"]) await expect(page.locator(line)).toHaveCount(1);
  await expect(page.locator(".bt-drawdown-area")).toHaveCount(1);
  const plot = page.getByRole("group", { name: /^곡선 읽기/ });
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(plot.getByRole("status")).toContainText("2025-01-02");
  await expect(plot.getByRole("status")).toContainText("B 지금 —");
  await expect(plot.getByRole("status")).toContainText("낙폭 —");
  await page.keyboard.press("Escape");

  const box = (await chart.boundingBox())!;
  const at = (i: number) => box.x + (box.width * i) / 119;
  await page.mouse.move(at(1), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(at(3), box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute("data-from", "2025-01-02");
  await expect(chart).toHaveAttribute("data-to", "2025-01-04");
  await writeCode(page, `${await readCode(page)}\nagain = 1\n`);
  await expect.poll(() => served.at(-1)).toContain("again = 1");
  await expect(page.getByRole("button", { name: "A로 고정" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "전체 보기" })).toBeVisible();
  await expect(chart).toHaveAttribute("data-from", "2025-01-02");
  await page.getByRole("button", { name: "비교 닫기" }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await page.getByRole("button", { name: "A로 고정" }).click();
  await expect(page.locator(".bt-equity-pin")).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
});

test("거래 탭은 표와 타점 차트를 나란히 두고, 사유 칩으로 거르고 열 머리로 정렬하며, 화살표로 고른 거래를 옮기고 쪽이 고른 거래를 따라간다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/backtest");
  await page.getByRole("group", { name: "배치" }).getByRole("button", { name: "2단 포커스" }).click();
  const split = page.getByRole("separator", { name: "코드와 결과 경계" });
  await split.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
  await resultTab(page, "거래").click();
  const trades = page.getByRole("region", { name: "거래 내역" });
  const chips = trades.getByRole("group", { name: "청산 사유로 거르기" });
  await expect(chips.getByRole("button")).toHaveText(["전체 120", "신호 80", "손절 39", "보유 중 1"]);
  await chips.getByRole("button", { name: /^손절/ }).click();
  await expect(chips.getByRole("button", { name: /^손절/ })).toHaveAttribute("aria-pressed", "true");
  await expect(trades.locator("tbody tr")).toHaveCount(39);
  await expect(trades.getByRole("navigation", { name: "거래 내역 쪽" })).toHaveCount(0);
  for (const reason of await trades.locator("tbody tr td:nth-child(7)").allTextContents()) expect(reason).toBe("손절");

  const header = trades.getByRole("columnheader", { name: /수익률/ });
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "descending");
  const returns = (await trades.locator("tbody tr td:nth-child(6)").allTextContents()).map((text) => Number.parseFloat(text));
  expect(returns).toEqual([...returns].sort((a, b) => b - a));
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "ascending");

  const first = trades.locator("tbody tr").first();
  await first.click();
  const trace = page.getByRole("region", { name: "타점 차트" });
  await expect(trace).toBeVisible();
  await expect(trace.getByRole("img")).toHaveAttribute("data-lines", "진입가|청산가");
  await expect(trace.locator(".bt-trace-summary")).toContainText("손절");
  const [tableBox, traceBox] = [(await trades.boundingBox())!, (await trace.boundingBox())!];
  expect(traceBox.x).toBeGreaterThan(tableBox.x + tableBox.width - 1);
  await page.keyboard.press("ArrowDown");
  const second = trades.locator("tbody tr").nth(1);
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(second).toBeFocused();
  const chosen = await second.getAttribute("data-code");

  await chips.getByRole("button", { name: /^전체/ }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  const selected = trades.locator('tbody tr[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-code", chosen!);
  const pane = page.locator(".bt-result-pane");
  await pane.evaluate((element) => element.scrollTo(0, 320));
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(200);
  const head = (await page.locator(".bt-result-head").boundingBox())!;
  await expect.poll(async () => (await trace.boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
  await expect(trace.getByRole("button", { name: "차트에서 열기" })).toBeInViewport();
  await pane.evaluate((element) => element.scrollTo(0, 0));
  await chips.getByRole("button", { name: /^보유 중/ }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(1);
  await expect(trace).toHaveCount(0);
  await resultTab(page, "성과").click();
  await page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / }).click();
  await resultTab(page, "거래").click();
  await expect(chips.getByRole("button", { name: /^전체/ })).toHaveAttribute("aria-pressed", "true");
  await expect(trades.locator("tbody tr")).toHaveCount(14);
});

test("?를 누르면 백테스트 단축키 판을 연다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.locator("body").press("?");
  const sheet = page.getByRole("dialog", { name: "백테스트 단축키" });
  await expect(sheet.getByRole("list", { name: "백테스트 단축키" })).toContainText("지금 바로 계산");
  await expect(sheet.getByRole("list", { name: "백테스트 단축키" })).toContainText("3단 스튜디오·2단 포커스 바꾸기");
  await sheet.getByRole("button", { name: "닫기" }).click();
  await expect(sheet).toHaveCount(0);
});

test("템플릿 갤러리는 여덟 갈래 24종 전략과 Phase 2 예고 카드를 보이고, 고르면 코드를 바꾸며 되돌릴 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  const gallery = page.getByRole("dialog", { name: "템플릿" });
  await expect(gallery.getByRole("region")).toHaveCount(8);
  await expect(gallery.getByRole("button", { name: /템플릿 쓰기$/ })).toHaveCount(24);
  await expect(gallery.locator('li[data-phase="2"]')).toHaveCount(4);
  await expect(gallery.locator(".bt-template-spark")).toHaveCount(21);
  await expect(gallery.locator('[data-template="minute-range"]')).toContainText("분봉은 고른 뒤 왼쪽 레일에서");
  await expect(gallery.locator('[data-template="program-turn"]')).toContainText("program_net");
  expect(seen.filter((source) => source.includes('strategy("이동평균 골든크로스"'))).toHaveLength(1);
  await gallery.getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(gallery).toHaveCount(0);
  await expectCode(page).toMatch(/^strategy\("이동평균 골든크로스"/);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

test("판정 띠는 서버 판정 실제 값(holdout·비용 2배·둘레 8칸)을 근사 없이 보이고, holdout 변경과 최근 진입 후보 조회가 동작한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const candidateCalls: BacktestRequest[] = [];
  let emptyCandidates = false;
  scenario.on("/api/backtest/candidates", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    candidateCalls.push(body);
    const reply: BacktestCandidates = emptyCandidates
      ? { day: "2025-12-10", generation: 7, candidates: [] }
      : {
          day: "2025-12-10",
          generation: 7,
          candidates: [
            { code: "005930", name: "삼성전자", rank: 12.34 },
            { code: "000660", name: "SK하이닉스", rank: null },
          ],
        };
    return { body: reply };
  });
  await page.goto("/backtest");
  const verdict = page.getByRole("region", { name: "판정 띠" });
  await expect(verdict).toHaveAttribute("data-light", /^(ok|warn|bad)$/);
  await expect(verdict.locator("[data-signal]")).toHaveCount(6);
  await expect(verdict.locator('[data-signal="oos"]')).not.toContainText("근사");
  await expect(verdict.locator('[data-signal="cost"]')).not.toContainText("근사");
  await verdict.getByRole("button", { name: "검증 열기" }).click();
  await expect(resultTab(page, "검증")).toHaveAttribute("aria-selected", "true");
  const signals = page.getByRole("region", { name: "판정 신호" });
  await expect(signals.locator("li[data-signal]")).toHaveCount(6);
  await expect(signals.locator('li[data-signal="oos"]')).toContainText("2025-09-01 분할");
  await expect(signals.locator('li[data-signal="cost"]')).toContainText("비용·슬리피지 2배");
  await expect(signals.locator('li[data-signal="terrain"]')).toContainText("고원 88%");
  await expect(signals.getByRole("group", { name: "둘레 검증 구간" }).locator(".bt-neighbor-cell")).toHaveCount(9);
  await expect(page.getByRole("region", { name: "2×2 판정 지도" }).locator("[data-quadrant]")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "2×2 판정 지도" }).locator("[data-quadrant][data-active]")).toHaveCount(1);
  const nextSteps = page.getByRole("region", { name: "다음 걸음" });
  await expect(nextSteps.locator("li[data-step]")).toHaveCount(3);
  const panel = page.getByRole("region", { name: "신뢰도 점검" });
  const survivors = panel.locator('li[data-check="survivors"]');
  await expect(survivors).toContainText("결과가 기우는 쪽: 실제보다 좋게");
  await expect(survivors).toContainText("줄이려면: 최근 구간으로");
  await expect(panel.locator('li[data-check="badge-market_cap"]')).toContainText("불확실");

  await nextSteps.getByRole("button", { name: "오늘의 후보 보기" }).click();
  const candidates = page.getByRole("region", { name: "최근 진입 후보" });
  await expect(candidates).toContainText("2025-12-10 기준 · 2종목 · 읽기 전용");
  const table = candidates.getByRole("table", { name: "최근 진입 후보 목록" });
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator('tr[data-code="005930"]')).toContainText("삼성전자");
  await expect(table.locator('tr[data-code="000660"]')).toContainText("—");
  expect(candidateCalls).toHaveLength(1);

  await writeCode(page, `${await readCode(page)}\nholdout(from="2025-06-02")\n`);
  await expect(signals.locator('li[data-signal="oos"]')).toContainText("2025-06-02 분할");
  await expect(candidates).toHaveCount(0);

  emptyCandidates = true;
  await nextSteps.getByRole("button", { name: "오늘의 후보 보기" }).click();
  await expect(candidates).toContainText("2025-12-10 마지막 봉에서 진입 신호가 뜬 종목이 없습니다.");
});

test("단축키로 결과 탭·지금 계산·말로 쓰기·A로 고정·서식 맞추기·J/K 거래 옮기기를 한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const body = page.locator("body");
  await body.press("Alt+Digit3");
  await expect(resultTab(page, "검증")).toHaveAttribute("aria-selected", "true");
  const runs = seen.length;
  await body.press("Control+Enter");
  await expect.poll(() => seen.length).toBe(runs + 1);
  await body.press("Control+Shift+KeyA");
  await body.press("Alt+Digit1");
  await expect(resultTab(page, "성과")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Run Diff" })).toBeVisible();
  await body.press("Control+KeyK");
  await expect(page.getByRole("textbox", { name: "말로 쓰기" })).toBeFocused();
  await writeCode(page, "x=sma( close,20 )\nbuy( when = close>x , max_positions=5 )\n");
  await code(page).press("Control+Shift+KeyF");
  await expectCode(page).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
  await body.press("Alt+Digit2");
  const trades = page.getByRole("region", { name: "거래 내역" });
  await page.locator(".bt-result-pane").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("j");
  await expect(trades.locator("tbody tr").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("j");
  await expect(trades.locator("tbody tr").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("k");
  await expect(trades.locator("tbody tr").first()).toHaveAttribute("aria-selected", "true");
});

test("판정 계산이 다른 요청에 밀려 409로 취소되면 한 번 다시 요청해 판정 띠를 채운다", async ({ page, scenario }) => {
  const verdictCalls: BacktestRequest[] = [];
  scenario.on("/api/backtest/verdict", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    verdictCalls.push(body);
    if (verdictCalls.length === 1) {
      return { status: 409, body: { error: { code: "conflict", message: "새 실행이 들어와 이 실행을 멈췄습니다", reason: null, retryAt: null, manualActionRequired: false } } };
    }
    return { body: verdictAnswer(body.source) };
  });
  scenario.on("/api/backtest/run", (request: Request) => ({ body: answer((request.postDataJSON() as BacktestRequest).source) }));
  await page.goto("/backtest");
  const verdict = page.getByRole("region", { name: "판정 띠" });
  await expect(verdict).toHaveAttribute("data-light", /^(ok|warn|bad)$/);
  await expect(verdict.locator("[data-signal]")).toHaveCount(6);
  expect(verdictCalls.length).toBe(2);
});

test("미리 돌리기가 한 번 실패한 템플릿은 갤러리를 다시 열면 다시 돌린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let refused = 0;
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes('strategy("이동평균 골든크로스"') && refused === 0) {
      refused += 1;
      return { status: 409, body: { error: { code: "conflict", message: "새 실행이 들어와 이 실행을 멈췄습니다", reason: null, retryAt: null, manualActionRequired: false } } };
    }
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const open = page.getByRole("button", { name: "템플릿", exact: true });
  await open.click();
  const gallery = page.getByRole("dialog", { name: "템플릿" });
  await expect(gallery.locator(".bt-template-spark")).toHaveCount(20);
  await expect(gallery.locator('[data-template="golden-cross"]')).toContainText("미리 돌리지 못했습니다");
  await gallery.getByRole("button", { name: "닫기" }).click();
  await open.click();
  await expect(gallery.locator(".bt-template-spark")).toHaveCount(21);
});

test("자동 완성 목록이 열린 채 Ctrl+Enter를 누르면 코드는 그대로 두고 바로 계산만 한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const editor = code(page);
  await editor.click();
  await editor.press("Control+End");
  await page.keyboard.type("\nx = sm");
  await expect(page.getByRole("listbox")).toBeVisible();
  const before = await readCode(page);
  await editor.press("Control+Enter");
  await expect.poll(() => seen.at(-1)).toBe(before);
  await expectCode(page).toBe(before);
});

test("대화상자가 열려 있으면 단축키가 배경을 건드리지 않고, 본문에 초점이 있어도 Ctrl+S로 저장한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.getByRole("button", { name: "전체 지표" }).click();
  const sheet = page.getByRole("dialog", { name: "전체 지표" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Control+KeyS");
  await page.keyboard.press("Alt+Digit2");
  await expect(resultTab(page, "성과")).toHaveAttribute("aria-selected", "true");
  expect(puts).toEqual([]);
  await sheet.getByRole("button", { name: "닫기" }).click();
  await page.locator(".bt-result-pane").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Control+KeyS");
  await expect.poll(() => puts.length).toBe(1);
});

test("자동 완성 목록이 열린 채 서식을 맞추면 목록을 닫아 다음 Enter가 예전 항목을 넣지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const editor = code(page);
  await writeCode(page, "x=sma( close,20 )\nbuy( when = close>x )\n");
  await editor.press("Control+End");
  await page.keyboard.type("y = sm");
  await expect(page.getByRole("listbox")).toBeVisible();
  await editor.press("Control+Shift+KeyF");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  const formatted = await readCode(page);
  expect(formatted.startsWith("x = sma(close, 20)\n")).toBe(true);
  await editor.press("Enter");
  await expectCode(page).not.toMatch(/sma\(\s*$/);
});

test("J로 화면 아래 거래까지 내려가면 고른 줄이 보이게 스크롤된다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto("/backtest");
  await page.getByRole("group", { name: "배치" }).getByRole("button", { name: "2단 포커스" }).click();
  await resultTab(page, "거래").click();
  const rows = page.getByRole("region", { name: "거래 내역" }).locator("tbody tr");
  await expect(rows).toHaveCount(50);
  await page.locator(".bt-result-pane").click({ position: { x: 4, y: 4 } });
  for (let i = 0; i < 30; i++) await page.keyboard.press("j");
  await expect(rows.nth(29)).toHaveAttribute("aria-selected", "true");
  await expect(rows.nth(29)).toBeInViewport();
});

test("좁은 화면에서 코드를 보는 동안에는 J/K가 숨은 거래 선택을 바꾸지 않는다", async ({ page, scenario }) => {
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  const rows = page.getByRole("region", { name: "거래 내역" }).locator("tbody tr");
  await rows.nth(2).click();
  await expect.poll(() => traced.length).toBe(1);
  const views = page.getByRole("group", { name: "코드와 결과 전환" });
  await views.getByRole("button", { name: "코드" }).click();
  await expect(views.getByRole("button", { name: "코드" })).toBeFocused();
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await views.getByRole("button", { name: "결과" }).click();
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
  expect(traced).toHaveLength(1);
});

test("코드를 고친 직후 갤러리를 열면 편집기 계산이 끝난 뒤에 미리 돌리기를 시작한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const runs = seen.length;
  await writeCode(page, `${await readCode(page)}\nedited = 1\n`);
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "템플릿" }).locator(".bt-template-spark")).toHaveCount(21);
  expect(seen[runs]).toContain("edited = 1");
  expect(seen.slice(runs + 1).every((source) => !source.includes("edited = 1"))).toBe(true);
});

test("풍선 도움말이 떠 있어도 Ctrl+S로 저장하고 브라우저 저장 창을 띄우지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.getByRole("button", { name: "A로 고정" }).hover();
  await expect(page.locator("[popover]:popover-open")).not.toHaveCount(0);
  await page.keyboard.press("Control+KeyS");
  await expect.poll(() => puts.length).toBe(1);
});

test("오류를 고친 직후 갤러리를 열어도 고친 코드의 계산이 끝난 뒤에 미리 돌린다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const good = await readCode(page);
  await writeCode(page, `import os\n${good}`);
  await expect.poll(() => seen.at(-1)).toContain("import os");
  await expect(page.getByRole("list", { name: "코드 오류" })).toBeVisible();
  const runs = seen.length;
  await writeCode(page, `${good}fixed = 1\n`);
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "템플릿" }).locator(".bt-template-spark")).toHaveCount(21);
  expect(seen[runs]).toContain("fixed = 1");
});

test("실행 알약은 대기·계산·완료를 보이고, 1초 넘게 걸리면 진행 막대와 취소를 낸다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let release: (() => void) | null = null;
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => (release = resolve));
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  const pill = page.getByRole("group", { name: "실행" }).getByRole("status");
  await expect(pill).toHaveText("완료 · 412ms");
  await writeCode(page, `${await readCode(page)}\nslow = 1\n`);
  await expect(pill).toHaveAttribute("data-state", "running");
  await expect(page.locator(".bt-run-bar")).toBeVisible({ timeout: 3_000 });
  await page.getByRole("group", { name: "실행" }).getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  (release as (() => void) | null)?.();
  await page.getByRole("group", { name: "실행" }).getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
});

test("수동 실행에서는 고쳐도 계산하지 않고 Ctrl+Enter나 계산 단추로만 돌리며, 방식을 기억한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  await expect(run.getByRole("status")).toHaveText("완료 · 412ms");
  await run.getByRole("button", { name: "수동" }).click();
  const runs = seen.length;
  await writeCode(page, `${await readCode(page)}\nmanual = 1\n`);
  await expect(run.getByRole("status")).toHaveText("고친 코드 계산 전");
  await fixedWait(page, 600, "수동 실행에서 고친 뒤 디바운스(350ms)가 지나도 요청이 나가지 않는지 본다");
  expect(seen.length).toBe(runs);
  await run.getByRole("button", { name: "계산" }).click();
  await expect.poll(() => seen.at(-1)).toContain("manual = 1");
  await expect(run.getByRole("status")).toHaveText("완료 · 412ms");
  await page.reload();
  await expect(page.getByRole("group", { name: "실행" }).getByRole("button", { name: "수동" })).toHaveAttribute("aria-pressed", "true");
});

test("기간 고르기는 strategy의 start를 고치고 전체는 지우며, 직접을 고르면 시작일을 넣을 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const span = page.getByRole("group", { name: "기간" });
  const select = span.getByRole("combobox", { name: "기간 고르기" });
  await expect(select).toHaveValue("전체");
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
  await select.selectOption("5년");
  await expectCode(page).toMatch(/^strategy\("60일 신고가 돌파", period="1D", capital=100_000_000, start="\d{4}-\d{2}-\d{2}"\)/);
  await expect(select).toHaveValue("5년");
  await select.selectOption("custom");
  await span.getByLabel("시작일 직접").fill("2021-03-02");
  await expectCode(page).toMatch(/start="2021-03-02"\)/);
  await expect(select).toHaveValue("custom");
  await select.selectOption("전체");
  await expectCode(page).toMatch(/^strategy\("60일 신고가 돌파", period="1D", capital=100_000_000\)\n/);
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
});

test("조절기는 값을 직접 쳐서 넣고 두 번 누르면 처음 값으로 돌아가며, 조절 뒤 KPI에 바뀐 양을 띄운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const field = page.getByRole("spinbutton", { name: "신고가 봉 수 값" });
  await field.fill("95");
  await field.press("Enter");
  await expectCode(page).toMatch(/n = param\(95, 10, 180/);
  await expect(kpi(page, "total").locator(".bt-kpi-change")).toHaveText(/^[▲▼] /);
  await page.getByRole("slider", { name: "신고가 봉 수" }).dblclick();
  await expectCode(page).toMatch(/n = param\(60, 10, 180/);
  await field.fill("999");
  await field.press("Enter");
  await expectCode(page).toMatch(/n = param\(180, 10, 180/);
  await writeCode(page, `${await readCode(page)}\ntyped = 1\n`);
  await expect(kpi(page, "total").locator(".bt-kpi-change")).toHaveCount(0);
});

test("계산 중에 수동으로 바꾸면 그 계산은 끝까지 하고, 수동에서 계산 중에 고치면 알약이 풀리며, 자동으로 돌리면 고친 코드를 한 번만 계산한다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  const seen: string[] = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    seen.push(body.source);
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => held.push(resolve));
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  const pill = run.getByRole("status");
  await expect(pill).toHaveText("완료 · 412ms");
  await writeCode(page, `${await readCode(page)}\nslow = 1\n`);
  await expect(pill).toHaveAttribute("data-state", "running");
  const runs = seen.length;
  await run.getByRole("button", { name: "수동" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  held.shift()!();
  await expect(pill).toHaveText("완료 · 412ms");
  expect(seen.length).toBe(runs);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await code(page).press("End");
  await code(page).type("x");
  await expect(pill).toHaveText("고친 코드 계산 전");
  await expect(run.getByRole("button", { name: "계산" })).toBeVisible();
  const before = seen.length;
  await writeCode(page, (await readCode(page)).replace("slow = 1", "fast = 1"));
  await run.getByRole("button", { name: "자동" }).click();
  await expect(pill).toHaveText("완료 · 412ms");
  expect(seen.slice(before)).toHaveLength(1);
  for (const release of held) release();
});

test("수동 실행에서 오류를 고치면 오류 알약과 이전 결과 안내가 풀리고, 취소 뒤 고치면 취소함이 풀리며, 갤러리 미리 보기는 멈추지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => held.push(resolve));
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  const pill = run.getByRole("status");
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveText("완료 · 412ms");
  const good = await readCode(page);
  await writeCode(page, `import os\n${good}`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveText("코드 오류");
  await expect(page.getByRole("note").filter({ hasText: "마지막으로 통과한 결과" })).toBeVisible();
  await writeCode(page, good);
  await expect(pill).toHaveText("고친 코드 계산 전");
  await expect(page.getByRole("note").filter({ hasText: "마지막으로 통과한 결과" })).toHaveCount(0);
  await writeCode(page, `${good}slow = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await expect(run.getByRole("button", { name: "취소" })).toBeVisible({ timeout: 3_000 });
  await run.getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  await writeCode(page, `${good}edited = 1\n`);
  await expect(pill).toHaveText("고친 코드 계산 전");
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "템플릿" }).locator(".bt-template-spark")).toHaveCount(21);
  for (const release of held) release();
});

test("값 칸은 바꾸지 않고 떠나거나 Esc를 누르면 코드를 고치지 않고, 템플릿을 바꾸면 두 번 누르기가 새 처음 값으로, 기간 직접 고르기가 풀린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const source = await readCode(page);
  const multiplier = page.getByRole("spinbutton", { name: "거래대금 배수 값" });
  await multiplier.focus();
  await multiplier.blur();
  await expectCode(page).toBe(source);
  await multiplier.fill("3");
  await multiplier.press("Escape");
  await expectCode(page).toBe(source);
  const span = page.getByRole("group", { name: "기간" });
  await span.getByRole("combobox", { name: "기간 고르기" }).selectOption("custom");
  await expect(span.getByLabel("시작일 직접")).toBeVisible();
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  await page.getByRole("dialog", { name: "템플릿" }).getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
  await expect(span.getByRole("combobox", { name: "기간 고르기" })).toHaveValue("전체");
  const fast = page.getByRole("spinbutton", { name: "짧은 선 값" });
  await fast.fill("9");
  await fast.press("Enter");
  await expectCode(page).toMatch(/fast = param\(9, 3, 20/);
  await page.getByRole("slider", { name: "짧은 선" }).dblclick();
  await expectCode(page).toMatch(/fast = param\(5, 3, 20/);
});

test("값 칸에 범위 밖 값을 넣고 Enter를 누르면 칸도 잘린 값을 보이고, 되돌리기는 KPI 변화 표시를 지운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await writeCode(page, `${await readCode(page)}zz=1\n`);
  await code(page).press("Control+Shift+KeyF");
  await expectCode(page).toMatch(/zz = 1\n$/);
  const field = page.getByRole("spinbutton", { name: "신고가 봉 수 값" });
  await field.fill("999");
  await field.press("Enter");
  await expect(field).toHaveValue("180");
  await expect(kpi(page, "total").locator(".bt-kpi-change")).toHaveCount(1);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(kpi(page, "total").locator(".bt-kpi-change")).toHaveCount(0);
});

test("거래 탭의 거래 진단은 MFE/MAE 산점도·문장·수익률 분포·2D 기여도를 보이고, 점을 누르면 그 거래의 타점을 연다", async ({ page, scenario }) => {
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  const diag = page.getByRole("region", { name: "거래 진단" });
  const scatter = diag.getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = columnsOf(tradesOf(120));
  await expect(scatter).toHaveAttribute("data-points", String(columns.closed));
  await expect(diag.locator('[data-finding="stop"]')).toContainText("손절선(−8.0%)의 80% 넘게 밀렸다가 수익으로 끝난 거래");
  await expect(diag.locator('[data-finding="giveback"]')).toContainText("절반 넘게 돌려준 거래");
  await expect(diag.getByRole("img", { name: "수익률 분포" })).toBeVisible();
  await expect(diag.locator('[data-say="top"]')).toContainText("수익 상위 5%(5건)를 빼면 총손익");
  await expect(diag.getByRole("table", { name: "보유 기간 × 청산 사유" }).locator("thead th")).toHaveText(["보유", "신호", "손절"]);
  await expect(diag.getByRole("table", { name: "연도 × 장세" }).locator("thead th")).toHaveText(["연도", "지수 120일선 위", "지수 120일선 아래"]);

  const index = columns.returnPct.indexOf(Math.max(...columns.returnPct));
  const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
  const yLo = Math.min(-1, ...columns.returnPct);
  const yHi = Math.max(1, ...columns.returnPct);
  await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await scatter.boundingBox())!;
  const px = 36 + ((columns.maePct[index]! - xLo) / (0 - xLo)) * (640 - 54);
  const py = 320 - 36 - ((columns.returnPct[index]! - yLo) / (yHi - yLo)) * (320 - 54);
  await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  await expect(resultTab(page, "거래")).toHaveAttribute("aria-selected", "true");
  const selected = page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[aria-selected="true"]');
  await expect(selected).toHaveAttribute("data-code", columns.codes[columns.code[index]!]!);
  await expect(page.getByRole("region", { name: "타점 차트" }).locator(".bt-trace-summary")).toContainText(`${columns.returnPct[index]!.toFixed(2)}%`);
});

const withOutsider = (columns: BacktestResult["columns"]): BacktestResult["columns"] => ({
  ...columns,
  codes: [...columns.codes, "035720"],
  code: columns.code.map((c, i) => (i === 0 ? columns.codes.length : c)),
  returnPct: columns.returnPct.map((r, i) => (i === 0 ? 30 : r)),
  maePct: columns.maePct.map((m, i) => (i === 0 ? -20 : m)),
});

test("거래 탭에 사유 거르기나 달 거르기가 켜져 있어도 산점도 점을 누르면 그 거래를 보이고, 표 밖 거래 안내는 새 결과에서 사라진다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/trace", (request: Request) => ({ body: traceOf((request.postDataJSON() as BacktestTraceRequest).code) }));
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("outside = 1")) return { body: done };
    return { body: { ...done, result: { ...done.result, columns: withOutsider(done.result.columns) } } };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  await page.getByRole("group", { name: "청산 사유로 거르기" }).getByRole("button", { name: /^손절/ }).click();
  const diag = page.getByRole("region", { name: "거래 진단" });
  const scatter = diag.getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = columnsOf(tradesOf(120));
  const clickDot = async (columns: BacktestResult["columns"], index: number) => {
    const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
    const yLo = Math.min(-1, ...columns.returnPct);
    const yHi = Math.max(1, ...columns.returnPct);
    await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = (await scatter.boundingBox())!;
    const px = 36 + ((columns.maePct[index]! - xLo) / (0 - xLo)) * (640 - 54);
    const py = 320 - 36 - ((columns.returnPct[index]! - yLo) / (yHi - yLo)) * (320 - 54);
    await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  };
  const best = columns.returnPct.indexOf(Math.max(...columns.returnPct));
  await clickDot(columns, best);
  await expect(resultTab(page, "거래")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[aria-selected="true"]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();

  const before = await kpi(page, "total").getAttribute("data-value");
  await writeCode(page, `${await readCode(page)}\noutside = 1\n`);
  await expect.poll(() => kpi(page, "total").getAttribute("data-value")).not.toBe(before);
  await clickDot(withOutsider(columns), 0);
  const note = page.getByRole("tabpanel", { name: "거래" }).getByRole("status").filter({ hasText: "최근 120건 밖" });
  await expect(note).toContainText("035720");
  await writeCode(page, (await readCode(page)).replace("\noutside = 1\n", "\nother = 1\n"));
  await expect(note).toHaveCount(0);
});

test("코드·진입일만 같고 수익률·사유·보유가 다른 점을 누르면 엉뚱한 거래를 열지 않고 표 밖이라고 알린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const shifted = (columns: BacktestResult["columns"]): BacktestResult["columns"] => ({ ...columns, returnPct: columns.returnPct.map((r, i) => (i === 0 ? 30 : r)), maePct: columns.maePct.map((m, i) => (i === 0 ? -20 : m)) });
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    return { body: done.kind === "done" ? { ...done, result: { ...done.result, columns: shifted(done.result.columns) } } : done };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await resultTab(page, "거래").click();
  const scatter = page.getByRole("region", { name: "거래 진단" }).getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = shifted(columnsOf(tradesOf(120)));
  const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
  const yLo = Math.min(-1, ...columns.returnPct);
  const yHi = Math.max(1, ...columns.returnPct);
  await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await scatter.boundingBox())!;
  const px = 36 + ((columns.maePct[0]! - xLo) / (0 - xLo)) * (640 - 54);
  const py = 320 - 36 - ((columns.returnPct[0]! - yLo) / (yHi - yLo)) * (320 - 54);
  await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  await expect(page.getByRole("tabpanel", { name: "거래" }).getByRole("status").filter({ hasText: "최근 120건 밖" })).toBeVisible();
  await expect(resultTab(page, "거래")).toHaveAttribute("aria-selected", "true");
});

test("자동 실행에서 느린 계산을 취소한 뒤 템플릿 갤러리를 열면 미리 보기가 멈추지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => held.push(resolve));
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  const pill = run.getByRole("status");
  await expect(pill).toHaveText("완료 · 412ms");
  await writeCode(page, `${await readCode(page)}\nslow = 1\n`);
  await expect(pill).toHaveAttribute("data-state", "running");
  await run.getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  await page.getByRole("button", { name: "템플릿", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "템플릿" }).locator(".bt-template-spark")).toHaveCount(21);
  for (const release of held) release();
});

test("수동 실행이 서버 오류로 실패한 뒤 코드를 고치면 빨간 오류 안내가 사라진다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("boom = 1")) return { status: 500, body: { error: { code: "internal", message: "계산 서버 오류", reason: null, retryAt: null, manualActionRequired: false } } };
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  const good = await readCode(page);
  await writeCode(page, `${good}boom = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(page.locator(".bt-banner-danger")).toBeVisible();
  await writeCode(page, `${good}calm = 1\n`);
  await expect(run.getByRole("status")).toHaveText("고친 코드 계산 전");
  await expect(page.locator(".bt-banner-danger")).toHaveCount(0);
});

test("응답 전에 코드에서 param 기본값을 고쳐도 두 번 누르기는 고친 값으로 돌아가고, 모든 파라미터가 독에 한 번에 보인다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("param(120, 10, 180") && !holding) {
      holding = true;
      await new Promise<void>((resolve) => held.push(resolve));
    }
    return { body: answer(body.source) };
  });
  let holding = false;
  await page.goto("/backtest");
  const slider = page.getByRole("slider", { name: "신고가 봉 수" });
  await expect(slider).toHaveValue("60");
  await writeCode(page, (await readCode(page)).replace("param(60, 10, 180", "param(120, 10, 180"));
  await expect.poll(() => held.length).toBe(1);
  held.shift()!();
  await expect(slider).toHaveValue("120");
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(125, 10, 180/);
  await expect(slider).toBeEnabled();
  await slider.dblclick();
  await expectCode(page).toMatch(/param\(120, 10, 180/);
  const extra = ["a", "b", "c", "d"].map((name, i) => `${name} = param(${i + 1}, 0, 10, label="추가 ${name}")`).join("\n");
  await writeCode(page, `${await readCode(page)}\n${extra}\n`);
  const params = page.getByRole("group", { name: "파라미터" });
  await expect(params.getByRole("slider")).toHaveCount(6);
  await expect(params.getByRole("button", { name: /개 더/ })).toHaveCount(0);
  await code(page).focus();
  await page.keyboard.press("End");
  await page.keyboard.type("# x");
  await expect(params.getByRole("slider")).toHaveCount(6);
});

test("분봉을 받기 전에 조절기를 건드려도, 받은 뒤 조절하면 KPI 변화 표시가 나온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("period") ?? "").endsWith("m"), (request: Request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol")!;
    return { body: minuteBars(symbol, request) };
  });
  scenario.on("/api/backtest/vi", (request: Request) => ({ body: { code: new URL(request.url()).searchParams.get("code")!, covered: [], days: [] } }));
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await writeCode(page, 'strategy("분 돌파", period="60m", capital=10000000)\nn = param(5, 2, 15, label="짧은 선")\nbuy(when=cross_up(sma(close, n), sma(close, 20)), max_positions=2)\nsell(when=cross_down(sma(close, n), sma(close, 20)))\nfills(volume_share=100, price_limits=False)\n');
  const slider = page.getByRole("slider", { name: "짧은 선" });
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(6, 2, 15/);
  const panel = page.getByRole("complementary", { name: "스튜디오 레일" }).getByRole("region", { name: "분봉 받기" });
  await panel.getByRole("textbox", { name: "종목코드(쉼표나 빈칸으로 구분)" }).fill("005930, 000660");
  await panel.getByRole("button", { name: "분봉 받기" }).click();
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const before = await kpi(page, "total").getAttribute("data-value");
  await slider.focus();
  for (const _ of [1, 2, 3, 4, 5, 6]) await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(12, 2, 15/);
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", before!);
  await expect(page.locator(".bt-kpi-change").first()).toBeVisible();
});

test("서버 오류로 끝난 코드를 다시 계산하다 취소하면 알약이 취소함을 보인다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let calls = 0;
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("boom = 1")) {
      calls += 1;
      if (calls === 1) return { status: 500, body: { error: { code: "internal", message: "계산 서버 오류", reason: null, retryAt: null, manualActionRequired: false } } };
      await new Promise<void>((resolve) => held.push(resolve));
    }
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행" });
  const pill = run.getByRole("status");
  await writeCode(page, `${await readCode(page)}boom = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "failed");
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await run.getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  for (const release of held) release();
});

test("실험 기록은 브라우저 IndexedDB에 요약을 남기고 새로고침 뒤에도 유지되며, Run Diff와 세대 변경 안내가 동작한다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let generation = 7;
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    return { body: done.kind === "done" ? { ...done, result: { ...done.result, generation } } : done };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  const history = page.getByRole("region", { name: "실험 기록" });
  await expect(history).toContainText("기록 안 됨");
  await history.getByRole("button", { name: "지금 상태 기록" }).click();
  await expect(history).toContainText("기록됨 #1");
  await history.getByRole("button", { name: "#1 메모" }).click();
  await history.getByRole("textbox", { name: "#1 메모 입력" }).fill("기준선");
  await history.getByRole("button", { name: "저장" }).click();
  await expect(history).toContainText("#1 기준선");

  await page.reload();
  await expect(kpi(page, "total")).not.toHaveAttribute("data-value", "");
  await expect(history).toContainText("#1 기준선");

  await writeCode(page, (await readCode(page)).replace("param(60, 10, 180", "param(90, 10, 180").replace("stop_loss(8)", "stop_loss(11)"));
  await expect(history).toContainText("기록 안 됨");
  await history.getByRole("button", { name: "#1 A로 비교" }).click();
  const diff = page.getByRole("region", { name: "Run Diff" });
  await expect(diff).toBeVisible();
  await expect(diff.getByLabel("파라미터 차이")).toContainText("신고가 봉 수 60→90");
  await expect(diff.getByRole("list", { name: "코드 차이" })).toContainText("- stop_loss(8)");
  await expect(diff.getByRole("list", { name: "코드 차이" })).toContainText("+ stop_loss(11)");
  await expect(page.locator(".bt-equity-pin")).toHaveCount(1);

  generation = 8;
  await history.getByRole("button", { name: "#1 열기" }).click();
  await expectCode(page).toMatch(/param\(60, 10, 180/);
  await expect(page.getByRole("status").filter({ hasText: "자료가 바뀌어 다시 계산했습니다" })).toBeVisible();
});
