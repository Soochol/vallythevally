import { expect, test } from "vitest";
import { fitByPriority } from "./fitByPriority";

const WIDTH: Record<string, number> = { a: 50, b: 40, c: 30, d: 20 };
const fitsWithin = (room: number) => (kept: readonly string[]) => kept.reduce((sum, column) => sum + WIDTH[column]!, 0) <= room;

test("우선순위 앞부분부터 들어가는 만큼 남기고 남긴 열은 고른 순서를 지킨다", () => {
  const chosen = ["d", "c", "b", "a"];
  const keepOrder = ["a", "b", "c", "d"];
  expect(fitByPriority(chosen, { keepOrder, fits: fitsWithin(200) })).toBe(chosen);
  expect(fitByPriority(chosen, { keepOrder, fits: fitsWithin(120) })).toEqual(["c", "b", "a"]);
  expect(fitByPriority(chosen, { keepOrder, fits: fitsWithin(60) })).toEqual(["a"]);
});

test("뒤 열이 좁아 들어가도 앞 순위 열이 빠지면 함께 숨겨 순위를 뒤집지 않는다", () => {
  expect(fitByPriority(["a", "d"], { keepOrder: ["a", "d"], fits: fitsWithin(30) })).toEqual([]);
});

test("최소 개수 아래로는 숨기지 않는다", () => {
  expect(fitByPriority(["a", "b"], { keepOrder: ["a", "b"], fits: () => false, minKept: 1 })).toEqual(["a"]);
});
