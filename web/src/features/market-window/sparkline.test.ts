import { expect, test } from "vitest";
import { sparkPolyline } from "./sparkline";

test("가로는 시각 간격, 세로는 최솟값과 최댓값 사이 비율로 놓는다", () => {
  expect(sparkPolyline([{ at: 0, value: 100 }, { at: 30, value: 120 }, { at: 40, value: 110 }], 100, 16)).toBe("0.00,16.00 75.00,0.00 100.00,8.00");
});

test("점이 둘보다 적으면 선이 없다", () => {
  expect(sparkPolyline([{ at: 0, value: 100 }], 100, 16)).toBe("");
});
