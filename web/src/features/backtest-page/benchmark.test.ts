import { expect, test } from "vitest";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { benchmarkGroup, versus } from "./benchmark";

const KOSDAQ: BacktestBenchmark = { index: "kosdaq", name: "코스닥", fromDay: "2024-01-02", equity: [], totalReturn: 0.08, cagr: 0.04, excessReturn: -0.123, alpha: -0.021, beta: 1.234, correlation: 0.8, trackingError: 0.15, informationRatio: -0.4, upCapture: 1.1, downCapture: null };

test("벤치마크 대비 줄은 지수 수익률·초과·알파·베타를 방향과 함께 낸다", () => {
  expect(versus(KOSDAQ).map((item) => [item.label, item.text, item.dir])).toEqual([
    ["코스닥", "8.0%", "up"],
    ["초과", "−12.3%p", "down"],
    ["알파", "−2.1%", "down"],
    ["베타", "1.23", undefined],
  ]);
});

test("벤치마크 묶음은 지수 이름을 붙이고 없는 값은 줄표로 둔다", () => {
  const group = benchmarkGroup(KOSDAQ);
  expect(group.label).toBe("벤치마크 · 코스닥");
  expect(Object.fromEntries(group.rows.map((row) => [row.label, row.value]))).toEqual({
    "코스닥 수익률": "8.0%",
    "코스닥 한 해 수익률": "4.0%",
    "초과 수익": "−12.3%p",
    "알파(연)": "−2.1%",
    "베타": "1.23",
    "상관": "0.80",
    "추적오차(연)": "15.0%",
    "정보비율": "−0.40",
    "상승장 포착률": "110.0%",
    "하락장 포착률": "—",
  });
});
