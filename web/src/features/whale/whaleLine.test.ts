import { expect, test } from "vitest";
import { nearestPoint, riseOf, splitPoints, tonePaths, wonPoints } from "./whaleLine";

const DAY = { startMinute: 540, endMinute: 552, cellMinutes: 5 };

test("선은 0에서 시작해 칸이 끝나는 때마다 쌓인 금액이고 마지막은 실시간 금액이다", () => {
  expect(wonPoints([10, 30, 20], DAY, 25)).toEqual([{ x: 0, won: 0 }, { x: 5 / 12, won: 10 }, { x: 10 / 12, won: 30 }, { x: 1, won: 25 }]);
  expect(wonPoints([], DAY, 25)).toEqual([]);
});

test("0을 지나는 곳에서 선이 갈려 위는 오름, 아래는 내림 색으로 나뉜다", () => {
  const points = [{ x: 0, won: 0 }, { x: 0.25, won: 10 }, { x: 0.75, won: -10 }, { x: 1, won: 0 }];
  const rise = riseOf(points);
  expect(tonePaths(points, rise, "up").stroke).toBe("M0.00 50.00L25.00 6.00L50.00 50.00");
  expect(tonePaths(points, rise, "down").stroke).toBe("M50.00 50.00L75.00 94.00L100.00 50.00");
  expect(tonePaths(points, rise, "up").fill).toMatch(/L50\.00 50\.00L0\.00 50\.00Z$/);
  const rising = [{ x: 0, won: 0 }, { x: 1, won: 5 }];
  expect(tonePaths(rising, riseOf(rising), "down")).toEqual({ stroke: "", fill: "" });
});

test("고른 기간의 시작에서 선을 둘로 나누고 두 토막은 그 점에서 이어진다", () => {
  const points = [{ x: 0, won: 0 }, { x: 0.5, won: 10 }, { x: 1, won: 20 }];
  expect(splitPoints(points, 0.75)).toEqual({ before: [points[0], points[1], { x: 0.75, won: 15 }], since: [{ x: 0.75, won: 15 }, points[2]] });
  expect(splitPoints(points, -0.2)).toEqual({ before: [], since: points });
  expect(nearestPoint(points, 0.6)).toEqual(points[1]);
});
