import { expect, test } from "vitest";
import { priceStep } from "./candlePainter";
import { groupBars, latestDayBars, movingAverage } from "./candles";

const NINE = Date.UTC(2026, 10, 9, 0) / 1000;
const bar = (minute: number, c: number, v = 10) => ({ t: NINE + minute * 60, o: c - 1, h: c + 2, l: c - 3, c, v });

test("1분봉을 3분 단위로 묶어 처음 시가와 마지막 종가를 쓴다", () => {
  expect(groupBars([bar(0, 10), bar(1, 14), bar(2, 12), bar(3, 20)], 3)).toEqual([
    { t: NINE, o: 9, h: 16, l: 7, c: 12, v: 30 },
    { t: NINE + 180, o: 19, h: 22, l: 17, c: 20, v: 10 },
  ]);
});

test("마지막 날의 거래가 있는 봉만 남긴다", () => {
  const yesterday = { ...bar(0, 5), t: NINE - 86_400 };
  expect(latestDayBars([yesterday, bar(0, 10), bar(1, 11, 0)])).toEqual([bar(0, 10)]);
  expect(latestDayBars([])).toEqual([]);
});

test("이동평균은 길이만큼 모이기 전에는 비운다", () => {
  expect(movingAverage([bar(0, 1), bar(1, 3), bar(2, 5)], 2)).toEqual([null, 2, 4]);
});

test("가격 눈금 간격은 1, 2, 5 단위로 고른다", () => {
  expect([0, 7, 30, 90].map((range) => priceStep(range))).toEqual([1, 1, 5, 20]);
});
