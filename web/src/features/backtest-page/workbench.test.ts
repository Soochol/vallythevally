import { expect, test } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { metricSheet } from "./compare";
import { checksOf, clampSplit, DEFAULT_LAYOUT, editorTabAfter, isModeToggle, parseLayout, resultTabs } from "./workbench";

const METRICS: BacktestResult["metrics"] = { startEquity: 1_000, endEquity: 1_200, totalReturn: 0.2, cagr: 0.1, maxDrawdown: 0.2, sharpe: 1, sortino: null, trades: 100, openTrades: 2, winRate: 0.5, payoffRatio: 1.2, profitFactor: 1.3, averageBarsHeld: 5.25 };

function result(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return { generation: 1, name: "", period: "1D", firstDay: null, lastDay: null, stocks: 1, survivorsOnly: false, delisted: 0, badges: [], params: [], metrics: METRICS, equity: [{ date: "2024-01-02", equity: 1_000, drawdown: 0 }, { date: "2024-01-03", equity: 1_200, drawdown: 0 }], ghost: [{ date: "2024-01-02", equity: 1_000, drawdown: 0 }, { date: "2024-01-03", equity: 1_250, drawdown: 0 }], monthly: [], trades: [], tradeCount: 0, elapsedMs: 0, ...overrides };
}

test("저장된 배치는 모드와 코드 열 비율을 되살리고 깨진 값은 기본값·범위 안으로 돌린다", () => {
  expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
  expect(parseLayout("{")).toEqual(DEFAULT_LAYOUT);
  expect(parseLayout('{"mode":"analyze","split":0.5}')).toEqual({ mode: "analyze", split: 0.5 });
  expect(parseLayout('{"mode":"zoom","split":0.95}')).toEqual({ mode: "write", split: 0.7 });
  expect(parseLayout('{"split":"wide"}')).toEqual(DEFAULT_LAYOUT);
  expect(clampSplit(0.1)).toBe(0.25);
  expect(clampSplit(Number.NaN)).toBe(DEFAULT_LAYOUT.split);
});

test("결과 탭은 다섯 개이고 분봉 전략이면 튜닝 자리가 자료 탭이 된다", () => {
  expect(resultTabs(false).map((tab) => tab.label)).toEqual(["개요", "거래", "분석", "튜닝", "검증"]);
  expect(resultTabs(true).map((tab) => tab.label)).toEqual(["개요", "거래", "분석", "자료", "검증"]);
});

test("오류가 새로 생기면 읽은 대로 대신 오류 탭을 앞에 두되 치는 중에 보는 도움 탭은 두고, 오류가 사라지면 오류 탭에서 읽은 대로로 돌아간다", () => {
  expect(editorTabAfter("readback", false, true)).toBe("errors");
  expect(editorTabAfter("help", false, true)).toBe("help");
  expect(editorTabAfter("readback", true, true)).toBe("readback");
  expect(editorTabAfter("errors", true, false)).toBe("readback");
  expect(editorTabAfter("help", true, false)).toBe("help");
});

test("Ctrl+\\만 작성/분석 모드를 바꾼다", () => {
  expect(isModeToggle({ key: "\\", ctrlKey: true, metaKey: false, altKey: false })).toBe(true);
  expect(isModeToggle({ key: "\\", ctrlKey: false, metaKey: true, altKey: false })).toBe(true);
  expect(isModeToggle({ key: "\\", ctrlKey: true, metaKey: false, altKey: true })).toBe(false);
  expect(isModeToggle({ key: "\\", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
});

test("신뢰도 점검은 생존 편향·계열 배지·거래 수·환상 차이를 문장으로 낸다", () => {
  const checks = checksOf(result({ survivorsOnly: true, delisted: 3, badges: [{ kind: "approximate", series: "market_cap", message: "근사값입니다." }], metrics: { ...METRICS, trades: 12 } }));
  expect(checks.map((check) => [check.key, check.tone])).toEqual([["survivors", "caution"], ["badge-market_cap", "info"], ["trades", "caution"], ["illusion", "info"]]);
  expect(checks[0]!.text).toContain("빠진 3개만");
  expect(checks[1]!.title).toBe("근사 market_cap");
  expect(checks[2]!.text).toBe("닫힌 거래가 12건뿐이라 지표가 우연일 수 있습니다.");
  expect(checks[3]!.text).toBe("비용·체결 제약이 수익의 5.0%p를 가져갑니다.");
  expect(checksOf(result({ ghost: [] })).map((check) => [check.key, check.tone])).toEqual([["survivors", "ok"], ["trades", "ok"]]);
});

test("지표 전체 표는 A 대 B의 지표에 미청산·평균 보유·자산을 더하고 샤프에 무위험 0%를 밝힌다", () => {
  const sheet = Object.fromEntries(metricSheet(METRICS).map((row) => [row.key, row]));
  expect(sheet.sharpe).toEqual({ key: "sharpe", label: "샤프(무위험 0%)", value: "1.00" });
  expect(sheet.sortino!.value).toBe("—");
  expect(sheet.open!.value).toBe("2");
  expect(sheet.held!.value).toBe("5.3봉");
  expect(sheet.end!.value).toBe("1,200");
});
