import { expect, test } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { kpis, metricGroups } from "./compare";
import { checksOf, clampSplit, DEFAULT_LAYOUT, editorTabAfter, parseLayout, RESULT_TABS, trustGrade, windowReturns } from "./workbench";

const METRICS: BacktestResult["metrics"] = { startEquity: 1_000, endEquity: 1_200, totalReturn: 0.2, cagr: 0.1, maxDrawdown: 0.2, sharpe: 1, sortino: null, trades: 100, openTrades: 2, winRate: 0.5, payoffRatio: 1.2, profitFactor: 1.3, averageBarsHeld: 5.25, calmar: 0.5, volatility: 0.18, exposure: 0.42, turnover: 3.25, positions: 80, positionWinRate: 0.4, expectancy: 1_234.6, averageReturn: 0.012, sqn: 1.5, averageWin: 9_000, averageLoss: 4_000, bestTrade: 0.35, worstTrade: -0.12, maxConsecutiveLosses: 5, longestDrawdownBars: 40, recoveryBars: null, monthlyWinRate: 0.55 };

function result(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return { generation: 1, name: "", period: "1D", firstDay: null, lastDay: null, stocks: 1, survivorsOnly: false, delisted: 0, badges: [], params: [], metrics: METRICS, equity: [{ date: "2024-01-02", equity: 1_000, drawdown: 0 }, { date: "2024-01-03", equity: 1_200, drawdown: 0 }], ghost: [{ date: "2024-01-02", equity: 1_000, drawdown: 0 }, { date: "2024-01-03", equity: 1_250, drawdown: 0 }], monthly: [], trades: [], tradeCount: 0, elapsedMs: 0, benchmark: null, columns: { reasons: [], returnPct: [], profit: [], barsHeld: [], mfePct: [], maePct: [], reason: [], regime: [], codes: [], code: [], entryDay: [], entryMinute: [], stopLossPct: null, closed: 0 }, ...overrides };
}

test("저장된 배치는 스튜디오·포커스와 코드 열 비율을 되살리고 깨진 값은 기본값·범위 안으로 돌린다", () => {
  expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
  expect(parseLayout("{")).toEqual(DEFAULT_LAYOUT);
  expect(parseLayout('{"mode":"focus","split":0.5}')).toEqual({ mode: "focus", split: 0.5 });
  expect(parseLayout('{"mode":"analyze","split":0.95}')).toEqual({ mode: "studio", split: 0.7 });
  expect(parseLayout('{"split":"wide"}')).toEqual(DEFAULT_LAYOUT);
  expect(clampSplit(0.1)).toBe(0.25);
  expect(clampSplit(Number.NaN)).toBe(DEFAULT_LAYOUT.split);
});

test("결과 탭은 질문 세 개(성과·거래·검증)로 나뉜다", () => {
  expect(RESULT_TABS.map((tab) => [tab.id, tab.label, tab.question])).toEqual([
    ["perf", "성과", "벌었나"],
    ["trades", "거래", "왜 벌고 잃었나"],
    ["verify", "검증", "믿어도 되나"],
  ]);
});

test("구간별 수익률은 수익곡선을 구간으로 나누고 벤치마크가 있으면 함께 계산한다", () => {
  const equity = Array.from({ length: 11 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`, equity: 100 * 1.1 ** i, drawdown: 0 }));
  const benchmark = { index: "kospi" as const, name: "코스피", fromDay: "2024-01-01", equity: Array.from({ length: 11 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`, equity: 100 * 1.05 ** i, drawdown: 0 })), totalReturn: 0, cagr: null, excessReturn: 0, alpha: null, beta: null, correlation: null, trackingError: null, informationRatio: null, upCapture: null, downCapture: null };
  const windows = windowReturns(result({ equity, benchmark }), 5);
  expect(windows).toHaveLength(5);
  expect(windows[0]!.from).toBe("2024-01-01");
  expect(windows[0]!.to).toBe("2024-01-03");
  expect(windows[0]!.returnPct).toBeCloseTo(21, 5);
  expect(windows[0]!.benchPct).toBeCloseTo(10.25, 5);
  expect(windowReturns(result({ equity: [equity[0]!] }), 5)).toEqual([]);
});

test("오류가 새로 생기면 읽은 대로 대신 오류 탭을 앞에 두되 치는 중에 보는 도움 탭은 두고, 오류가 사라지면 오류 탭에서 읽은 대로로 돌아간다", () => {
  expect(editorTabAfter("readback", false, true)).toBe("errors");
  expect(editorTabAfter("help", false, true)).toBe("help");
  expect(editorTabAfter("readback", true, true)).toBe("readback");
  expect(editorTabAfter("errors", true, false)).toBe("readback");
  expect(editorTabAfter("help", true, false)).toBe("help");
});

test("신뢰도 점검은 생존 편향·계열 배지·거래 수·환상 차이를 문장으로 낸다", () => {
  const checks = checksOf(result({ survivorsOnly: true, delisted: 3, badges: [{ kind: "approximate", series: "market_cap", message: "근사값입니다." }], metrics: { ...METRICS, trades: 12 } }));
  expect(checks.map((check) => [check.key, check.tone])).toEqual([["survivors", "caution"], ["badge-market_cap", "info"], ["trades", "caution"], ["illusion", "info"]]);
  expect(checks[0]!.text).toContain("빠진 3개만");
  expect(checks[1]!.title).toBe("근사 market_cap");
  expect(checks[2]!.text).toBe("닫힌 거래가 12건뿐이라 지표가 우연일 수 있습니다.");
  expect(checks[3]!.text).toBe("비용·체결 제약이 수익의 5.0%p를 가져갑니다.");
  expect(checks.map((check) => check.lean)).toEqual(["실제보다 좋게", "불확실", "우연에 흔들림", "비용만큼 낮게"]);
  expect(checks.every((check) => check.remedy)).toBe(true);
  expect(trustGrade(checks)).toBe("약함");
  expect(trustGrade(checks.slice(1))).toBe("주의");
  expect(trustGrade(checksOf(result({ ghost: [] })))).toBe("좋음");
  const better = checksOf(result({ ghost: [{ date: "2024-01-02", equity: 1_000, drawdown: 0 }, { date: "2024-01-03", equity: 1_150, drawdown: 0 }] })).find((check) => check.key === "illusion")!;
  expect([better.text, better.lean]).toEqual(["비용·체결 제약을 끈 곡선보다 5.0%p 높습니다.", "비용을 끈 곡선보다 높게"]);
  expect(checksOf(result({ ghost: [] })).map((check) => [check.key, check.tone])).toEqual([["survivors", "ok"], ["trades", "ok"]]);
  const benchmark = { index: "kospi", name: "코스피", fromDay: "2024-01-03", equity: [], totalReturn: 0, cagr: null, excessReturn: 0, alpha: null, beta: null, correlation: null, trackingError: null, informationRatio: null, upCapture: null, downCapture: null };
  const late = checksOf(result({ ghost: [], firstDay: "2024-01-02", benchmark }));
  expect(late.at(-1)).toEqual({ key: "benchmark", tone: "info", title: "벤치마크 코스피", text: "코스피 종가는 2024-01-03부터 있어 그 전은 시작값으로 두고 비교했습니다.", lean: "앞 구간 비교가 약함", remedy: 'strategy(start="2024-01-03")로 시작하면 처음부터 지수와 비교합니다.' });
  expect(checksOf(result({ ghost: [], firstDay: "2024-01-03", benchmark })).map((check) => check.key)).toEqual(["survivors", "trades"]);
});

test("KPI 띠는 8칸이고 승률·거래 수는 포지션 기준, 샤프는 무위험 0%를 밝힌다", () => {
  const items = kpis(METRICS);
  expect(items.map((item) => [item.key, item.label, item.text])).toEqual([
    ["total", "총수익률", "20.0%"],
    ["cagr", "CAGR", "10.0%"],
    ["mdd", "MDD", "-20.0%"],
    ["sharpe", "샤프 · 무위험 0%", "1.00"],
    ["calmar", "Calmar", "0.50"],
    ["pf", "수익 팩터", "1.30"],
    ["win", "승률", "40%"],
    ["trades", "거래 수", "80"],
  ]);
  expect(items.map((item) => item.dir)).toEqual(["up", "up", "down", undefined, undefined, undefined, undefined, undefined]);
});

test("지표 전체 표는 수익·위험·포지션·체결·운용으로 묶고 단위를 붙인다", () => {
  const groups = metricGroups(METRICS);
  expect(groups.map((group) => group.label)).toEqual(["수익", "위험 · 무위험 수익률 0%", "거래 · 포지션 기준", "체결 기준", "운용"]);
  const rows = Object.fromEntries(groups.flatMap((group) => group.rows).map((row) => [row.key, row.value]));
  const calm = Object.fromEntries(metricGroups({ ...METRICS, maxDrawdown: 0, longestDrawdownBars: 0 }).flatMap((group) => group.rows).map((row) => [row.key, row.value]));
  expect(calm.recovery).toBe("낙폭 없음");
  expect(rows).toMatchObject({ end: "1,200원", underwater: "40봉", recovery: "회복 못 함", volatility: "18.0%", sortino: "—", expectancy: "1,235원", worst: "-12.0%", losingStreak: "5", fills: "100", fillWin: "50.0%", held: "5.3봉", exposure: "42.0%", turnover: "3.3회", monthWin: "55.0%" });
});
