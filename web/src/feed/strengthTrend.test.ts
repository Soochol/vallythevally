import { expect, test } from "vitest";
import { appendStrengths, MAX_STRENGTH_POINTS, prependStrengths, replaceStrengthRange, type StrengthPoint } from "./strengthTrend";

const points = (...pairs: [second: number, value: number][]): StrengthPoint[] => pairs.map(([second, value]) => ({ second, value }));

test("같은 초의 값은 마지막 것만 남고 늦게 온 앞 시각은 그 뒤를 대신한다", () => {
  const trend = appendStrengths(points([10, 100]), points([11, 101], [11, 102], [12, 103]));
  expect(trend).toEqual(points([10, 100], [11, 102], [12, 103]));
  expect(appendStrengths(trend, points([11, 99]))).toEqual(points([10, 100], [11, 99]));
});

test("상한을 넘으면 간격을 넓혀 줄이고 첫 구간과 최신 값을 남긴다", () => {
  const added = Array.from({ length: MAX_STRENGTH_POINTS + 1 }, (_, second) => ({ second, value: second }));
  const trend = appendStrengths([], added);
  expect(trend.length).toBeLessThanOrEqual(MAX_STRENGTH_POINTS);
  expect(trend[0]!.second).toBeLessThanOrEqual(1);
  expect(trend.at(-1)).toEqual({ second: MAX_STRENGTH_POINTS, value: MAX_STRENGTH_POINTS });
});

test("다시 조회한 구간만 바꾸고 그 앞뒤는 그대로 둔다", () => {
  const trend = points([10, 1], [20, 2], [30, 3], [40, 4]);
  expect(replaceStrengthRange(trend, points([20, 22], [25, 25]))).toEqual(points([10, 1], [20, 22], [25, 25], [30, 3], [40, 4]));
  expect(replaceStrengthRange(trend, [])).toBe(trend);
});

test("하루 자료는 체결 추이가 시작하기 전까지만 앞에 붙는다", () => {
  expect(prependStrengths(points([10, 1], [20, 2], [30, 3]), points([20, 9], [25, 8]))).toEqual(points([10, 1], [20, 9], [25, 8]));
  expect(prependStrengths(points([10, 1]), [])).toEqual(points([10, 1]));
});
