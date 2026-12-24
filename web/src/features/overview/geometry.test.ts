import { expect, test } from "vitest";
import { overviewGeometry, planeTransform } from "./geometry";

test.each([
  { w: 1500, h: 860 },
  { w: 1370, h: 812 },
  { w: 1024, h: 560 },
  { w: 700, h: 600 },
  { w: 960, h: 330 },
])("이름 자리와 화면 그림이 겹치지 않고 작업 영역 안에 든다: $w×$h", (stage) => {
  const { names, plane } = overviewGeometry(stage);
  expect(names.x + names.w).toBeLessThan(plane.x);
  expect(plane.x + plane.w).toBeLessThanOrEqual(stage.w);
  expect(plane.y).toBeGreaterThanOrEqual(0);
  expect(plane.y + plane.h).toBeLessThan(stage.h);
  expect(plane.w / plane.h).toBeCloseTo(stage.w / stage.h);
});

test("화면 그림은 70%보다 크지 않다", () => {
  expect(overviewGeometry({ w: 4000, h: 1200 }).plane.k).toBe(0.7);
});

test("작업 화면은 그림 자리로 옮겨 줄인다", () => {
  expect(planeTransform({ x: 10, y: 20, w: 100, h: 50, k: 0.5 })).toBe("translate3d(10px, 20px, 0) scale(0.5)");
});
