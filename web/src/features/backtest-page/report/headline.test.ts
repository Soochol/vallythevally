import { expect, test } from "vitest";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { headlineOf, monthlyTitle, spanText } from "./headline";

const bench = (excessReturn: number, name = "코스피") => ({ name, excessReturn }) as BacktestResult["benchmark"];

function result(metrics: Partial<BacktestResult["metrics"]> = {}, extra: Partial<BacktestResult> = {}): BacktestResult {
  return { firstDay: "2023-01-02", lastDay: "2025-12-30", tradeCount: 40, benchmark: bench(0.052), metrics: { totalReturn: 0.311, cagr: 0.0945, maxDrawdown: 0.182, positions: 40, positionWinRate: 0.475, ...metrics }, ...extra } as BacktestResult;
}

test("첫 줄은 총수익과 지수 대비를, 둘째 줄은 연 수익·낙폭·승률을 말한다", () => {
  expect(headlineOf(result())).toEqual({ title: "3년 동안 31.1% 벌어 코스피보다 5.2%p 앞섰습니다", lead: "한 해에 9.4%씩 번 셈이고, 가장 크게 줄었을 때는 18.2%였습니다. 40번 사고팔아 48%를 이겼습니다." });
});

test("잃은 결과와 지수에 뒤진 결과, 비슷한 결과", () => {
  expect(headlineOf(result({ totalReturn: -0.12, cagr: -0.042 }, { benchmark: bench(-0.3) })).title).toBe("3년 동안 12% 잃어 코스피보다 30%p 뒤졌습니다");
  expect(headlineOf(result({ totalReturn: -0.12, cagr: -0.042 })).lead).toContain("한 해에 4.2%씩 잃은 셈이고");
  expect(headlineOf(result({}, { benchmark: bench(0, "코스닥") })).title).toContain("코스닥과 비슷했습니다");
});

test("모르는 값은 말하지 않는다", () => {
  const unknown = headlineOf(result({ cagr: null, positionWinRate: null, maxDrawdown: 0 }, { benchmark: null, firstDay: null }));
  expect(unknown.title).toBe("31.1% 벌었습니다");
  expect(unknown.lead).toBe("자산이 줄어든 적은 없습니다. 40번 사고팔았습니다.");
});

test("거래가 한 번도 없으면 조건을 풀어 보라고 말한다", () => {
  expect(headlineOf(result({}, { tradeCount: 0 })).title).toBe("살 조건이 한 번도 맞지 않았습니다");
});

test("기간과 월별 제목", () => {
  expect(spanText("2024-01-02", "2024-04-30")).toBe("4개월");
  expect(spanText("2024-01-02", "2024-01-12")).toBe("10일");
  expect(spanText(null, "2024-01-12")).toBeNull();
  expect(monthlyTitle([{ value: 0.1 }, { value: -0.1 }, { value: null }])).toBe("2달 가운데 1달을 벌었습니다");
});
