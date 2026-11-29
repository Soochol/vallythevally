import { expect, test } from "vitest";
import { nearestInDirection } from "./mapNav";
import type { TileRect } from "./treemap";

const GRID: readonly TileRect[] = [
  { key: "tl", x: 0, y: 0, w: 50, h: 50 },
  { key: "tr", x: 50, y: 0, w: 50, h: 50 },
  { key: "bl", x: 0, y: 50, w: 50, h: 50 },
  { key: "br", x: 50, y: 50, w: 50, h: 50 },
];

test("네 방향에서 중심이 가장 가까운 칸을 고르고 그 방향에 칸이 없으면 null이다", () => {
  expect(nearestInDirection(GRID, "tl", "right")).toBe("tr");
  expect(nearestInDirection(GRID, "tl", "down")).toBe("bl");
  expect(nearestInDirection(GRID, "tl", "left")).toBeNull();
  expect(nearestInDirection(GRID, "tl", "up")).toBeNull();

  expect(nearestInDirection(GRID, "br", "left")).toBe("bl");
  expect(nearestInDirection(GRID, "br", "up")).toBe("tr");
  expect(nearestInDirection(GRID, "br", "right")).toBeNull();
  expect(nearestInDirection(GRID, "br", "down")).toBeNull();
});

test("비정형 트리맵 배치에서 축에 더 잘 맞는 가까운 칸을 우선한다", () => {
  const rects: readonly TileRect[] = [
    { key: "left", x: 0, y: 0, w: 80, h: 90 },
    { key: "rightTop", x: 80, y: 0, w: 80, h: 30 },
    { key: "rightMid", x: 80, y: 30, w: 80, h: 30 },
    { key: "rightBot", x: 80, y: 60, w: 80, h: 30 },
  ];
  expect(nearestInDirection(rects, "left", "right")).toBe("rightMid");
  expect(nearestInDirection(rects, "rightTop", "down")).toBe("rightMid");
  expect(nearestInDirection(rects, "rightMid", "up")).toBe("rightTop");
  expect(nearestInDirection(rects, "rightMid", "left")).toBe("left");
  expect(nearestInDirection(rects, "missing", "right")).toBeNull();
});
