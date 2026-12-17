import { expect, test } from "vitest";
import { axisTickValues } from "./paneLeftAxis";

test("눈금은 범위 안의 딱 떨어지는 값으로 최대 개수를 넘지 않게 고른다", () => {
  expect(axisTickValues(22, 78, 4)).toEqual([40, 60]);
  expect(axisTickValues(-1_200, 3_100, 5)).toEqual([-1_000, 0, 1_000, 2_000, 3_000]);
  expect(axisTickValues(0, 1, 4)).toEqual([0, 0.25, 0.5, 0.75, 1]);
});

test("범위가 없거나 자리가 모자라면 눈금을 만들지 않는다", () => {
  expect(axisTickValues(5, 5, 4)).toEqual([]);
  expect(axisTickValues(0, 10, 0.4)).toEqual([]);
  expect(axisTickValues(Number.NaN, 10, 4)).toEqual([]);
});
