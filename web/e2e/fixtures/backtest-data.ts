import type { BacktestDiagnostic } from "../../src/api/generated/BacktestDiagnostic";
import type { BacktestTraceRequest } from "../../src/api/generated/BacktestTraceRequest";
import type { BacktestParamSpec } from "../../src/api/generated/BacktestParamSpec";
import type { BacktestResponse } from "../../src/api/generated/BacktestResponse";
import type { BacktestResult } from "../../src/api/generated/BacktestResult";
import type { BacktestSpan } from "../../src/api/generated/BacktestSpan";
import type { BacktestTiming } from "../../src/api/generated/BacktestTiming";
import type { BacktestTimingCell } from "../../src/api/generated/BacktestTimingCell";
import type { BacktestTrace } from "../../src/api/generated/BacktestTrace";
import type { BacktestTrade } from "../../src/api/generated/BacktestTrade";
import type { BacktestRequest } from "../../src/api/generated/BacktestRequest";
import type { BacktestVerdict } from "../../src/api/generated/BacktestVerdict";
import type { Request } from "@playwright/test";
import type { Scenario } from "./scenario";

export function dayOf(index: number): string {
  return new Date(Date.UTC(2025, 0, 2) + index * 86_400_000).toISOString().slice(0, 10);
}

export const NAMES: Record<string, string> = { "005930": "삼성전자", "000660": "SK하이닉스" };

export function tradesOf(count: number): BacktestTrade[] {
  return Array.from({ length: count }, (_, i) => {
    const code = i % 2 === 0 ? "005930" : "000660";
    const entry = 300 - i * 2;
    const closed = i > 0;
    const ret = closed ? Math.round(Math.sin(i) * 800) / 100 : null;
    return { code, name: NAMES[code]!, entryDate: dayOf(entry), entryPrice: 70_000 + i * 10, quantity: 100, exitDate: closed ? dayOf(entry + 1) : null, exitPrice: closed ? 70_000 * (1 + ret! / 100) : null, profit: closed ? 7_000 * ret! : null, returnPct: ret, reason: closed ? (i % 3 === 0 ? "stop_loss" : "signal") : null, label: closed && i % 3 !== 0 ? "5일선 이탈" : null, barsHeld: 1 + (i % 7), mfePct: closed ? Math.max(0, ret!) + 2 : 0, maePct: closed ? Math.min(0, ret!) - 1 : 0 };
  });
}

export const REASON_CODES: Record<string, number> = { signal: 0, stop_loss: 1 };

export function columnsOf(trades: BacktestTrade[]): BacktestResult["columns"] {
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

export function traceOf(code: string): BacktestTrace {
  const bars = Array.from({ length: 320 }, (_, i) => {
    const close = 70_000 + Math.sin(i / 9) * 4_000;
    return { date: dayOf(i), open: close - 300, high: close + 600, low: close - 700, close };
  });
  return { code, name: NAMES[code] ?? code, period: "1D", bars, plots: [{ label: "60일선", values: bars.map((b, i) => (i < 59 ? null : b.close - 500)) }] };
}

export const PARAM = /param\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)(?:\s*,\s*step=([\d.]+))?(?:\s*,\s*label="([^"]*)")?/g;

export function spanAt(source: string, start: number, end: number): BacktestSpan {
  const before = source.slice(0, start);
  const line = before.split("\n").length;
  const col = start - (before.lastIndexOf("\n") + 1) + 1;
  return { line, col, endLine: line, endCol: col + (end - start) };
}

export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

export function answer(source: string): BacktestResponse {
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
  const equity = Array.from({ length: 120 }, (_, i) => ({ date: `2025-${String(1 + Math.floor(i / 10)).padStart(2, "0")}-${String(1 + (i % 10)).padStart(2, "0")}`, equity: 1e8 * (1 + (total * i) / 119 + 0.02 * Math.sin(i / 5) * (1 - i / 119)), drawdown: Math.abs(0.02 * Math.sin(i / 5)) }));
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
      { kind: "range", series: "program_net", message: "`program_net`는 자료가 시작된 2025-06-02부터 있어 실행 범위를 그날부터로 줄였습니다." },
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

export const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;

export function verdictAnswer(source: string): BacktestVerdict {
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

export function timingAnswer(): BacktestTiming {
  const cell = (buyAt: BacktestTimingCell["buyAt"], bars: number, sellAt: BacktestTimingCell["sellAt"], averageReturn: number): BacktestTimingCell => ({ buyAt, bars, sellAt, averageReturn, trades: 300 });
  return {
    cells: [cell("open", 0, "close", -0.004), cell("open", 1, "open", 0.002), cell("open", 1, "close", 0.006), cell("close", 1, "open", 0.011), cell("close", 1, "close", 0.015)],
    reach: { trades: 300, median: 0.027, rates: [{ pct: 1, share: 0.71 }, { pct: 3, share: 0.46 }, { pct: 5, share: 0.3 }, { pct: 10, share: 0.11 }] },
  };
}

export function serveVerdict(scenario: Scenario): BacktestRequest[] {
  const seen: BacktestRequest[] = [];
  scenario.on("/api/backtest/timing", () => ({ body: timingAnswer() }));
  scenario.on((url, request) => url.pathname === "/api/strategies" && request.method() === "GET", () => ({ body: [] }));
  scenario.on("/api/backtest/trace", (request: Request) => ({ body: traceOf((request.postDataJSON() as BacktestTraceRequest).code) }));
  scenario.on("/api/backtest/verdict", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    seen.push(body);
    return { body: verdictAnswer(body.source) };
  });
  return seen;
}

export function serveBacktest(scenario: Scenario, traced: string[] = []): string[] {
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

export const sweepMetrics = (cagr: number) => ({ startEquity: 1e8, endEquity: 1e8 * (1 + cagr), totalReturn: cagr * 2, cagr, maxDrawdown: 0.2 - cagr / 2, sharpe: cagr * 10, sortino: null, trades: 10, openTrades: 0, winRate: 0.5, payoffRatio: 1, profitFactor: 1.2, averageBarsHeld: 4, calmar: null, volatility: null, exposure: null, turnover: null, positions: 10, positionWinRate: 0.5, expectancy: null, averageReturn: null, sqn: null, averageWin: null, averageLoss: null, bestTrade: null, worstTrade: null, maxConsecutiveLosses: 0, longestDrawdownBars: 0, recoveryBars: null, monthlyWinRate: null });

export function untraded(response: BacktestResponse): BacktestResponse {
  if (response.kind !== "done") return response;
  const { result } = response;
  const flat = result.equity.map((p) => ({ date: p.date, equity: result.metrics.startEquity, drawdown: 0 }));
  const metrics = { ...result.metrics, endEquity: result.metrics.startEquity, totalReturn: 0, cagr: 0, maxDrawdown: 0, trades: 0, openTrades: 0, positions: 0, winRate: null, positionWinRate: null };
  return { ...response, result: { ...result, metrics, equity: flat, ghost: flat, monthly: result.monthly.map((m) => ({ ...m, value: 0 })), trades: [], tradeCount: 0, columns: columnsOf([]) } };
}
