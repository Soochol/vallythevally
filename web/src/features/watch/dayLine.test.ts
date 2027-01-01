import { expect, test } from "vitest";
import { averageShape, dayPoints, rateAt, rowRise, watchDayOf } from "./dayLine";

const DAY = watchDayOf([
  { symbol: "005930", startMinute: 540, rates: [1, 2, 3, 4] },
  { symbol: "000660", startMinute: 550, rates: [-1, -3] },
  { symbol: "035720", startMinute: 540, rates: [] },
], 5);

test("모든 종목의 선은 같은 시각을 같은 자리에 둔다", () => {
  expect(DAY).toMatchObject({ from: 540, to: 560 });
  expect(DAY.lines.has("035720")).toBe(false);
  expect(dayPoints(DAY.lines.get("000660")!, DAY, null)[0]).toEqual({ x: 0.5, rate: -1 });
});

test("선의 끝은 지금 등락률이고, 지금 값이 없으면 마지막 값이다", () => {
  const line = DAY.lines.get("005930")!;
  expect(dayPoints(line, DAY, 9).at(-1)).toEqual({ x: 1, rate: 9 });
  expect(dayPoints(line, DAY, null).at(-1)).toEqual({ x: 1, rate: 4 });
});

test("마우스가 가리킨 시각의 등락률은 앞뒤 값을 이어 읽고, 거래가 없던 앞쪽은 비운다", () => {
  const points = dayPoints(DAY.lines.get("000660")!, DAY, -3);
  expect(rateAt(points, 0.2)).toBeNull();
  expect(rateAt(points, 0.625)).toBe(-2);
  expect(rateAt(points, 1)).toBe(-3);
});

test("묶음의 평균 선은 그 시각에 값이 있는 종목만 고르게 더한다", () => {
  expect(averageShape(DAY, ["005930", "000660", "없음"])).toEqual({ startMinute: 540, rates: [1, 2, 1, 0.5] });
  expect(averageShape(DAY, [])).toBeNull();
  expect(averageShape(DAY, ["005930", "000660"], (code) => (code === "005930" ? 1 : 0))).toEqual(averageShape(DAY, ["005930"]));
});

test("30%를 넘어도 줄 밖으로 나가지 않는다", () => {
  expect(rowRise(0)).toBe(0);
  expect(rowRise(300)).toBe(1);
  expect(rowRise(-300)).toBe(-1);
});
