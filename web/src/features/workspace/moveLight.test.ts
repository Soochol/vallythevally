import { expect, test } from "vitest";
import { leaningEdgePosition, smoothedTravel } from "../ui/edgeLightGeometry";
import { nearbyLight } from "./moveLight";

const moved = { x: 100, y: 100, w: 200, h: 100 };

test("붙어 있는 옆 창은 마주 보는 변이 가장 밝고 멀어지면 꺼진다", () => {
  expect(nearbyLight(moved, { x: 308, y: 120, w: 200, h: 200 })).toEqual({ x: 0, y: 40, strength: 1 });
  expect(nearbyLight(moved, { x: 0, y: 236, w: 400, h: 100 })).toEqual({ x: 200, y: 0, strength: 0.5 });
  expect(nearbyLight(moved, { x: 400, y: 120, w: 200, h: 200 })).toBeNull();
});

test("겹치거나 대각선에 있는 창에는 빛이 없다", () => {
  expect(nearbyLight(moved, { x: 150, y: 150, w: 200, h: 200 })).toBeNull();
  expect(nearbyLight(moved, { x: 310, y: 210, w: 200, h: 200 })).toBeNull();
});

test("빛은 옮기는 쪽 변으로 간다", () => {
  expect(leaningEdgePosition({ x: 10, y: 0 })).toEqual({ x: "100%", y: "50%" });
  expect(leaningEdgePosition(smoothedTravel({ x: 0, y: 0 }, { x: 0, y: -5 }))).toEqual({ x: "50%", y: "0%" });
});
