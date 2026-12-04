import { expect, test } from "vitest";
import { placeEndTags } from "./endTags";

test("같은 y에 몰린 끝 값 태그도 겹치지 않고 경계 안에서 순서를 지킨다", () => {
  const placed = placeEndTags(
    [
      { id: "kospi", targetY: 100 },
      { id: "kosdaq", targetY: 100 },
      { id: "kospi200", targetY: 101 },
    ],
    10,
    200,
    18,
    2,
  );
  expect(placed.map((p) => p.id)).toEqual(["kospi", "kosdaq", "kospi200"]);
  for (let i = 1; i < placed.length; i++) {
    expect(placed[i]!.y - placed[i - 1]!.y).toBeGreaterThanOrEqual(20);
  }
  for (const tag of placed) {
    expect(tag.y - 9).toBeGreaterThanOrEqual(10);
    expect(tag.y + 9).toBeLessThanOrEqual(200);
  }
  expect(placed.some((p) => p.leader)).toBe(true);
});

test("바닥에 몰린 태그는 위로 밀어 경계 안에 둔다", () => {
  const placed = placeEndTags(
    [
      { id: "kospi", targetY: 195 },
      { id: "kosdaq", targetY: 198 },
      { id: "kospi200", targetY: 199 },
    ],
    10,
    200,
    18,
    2,
  );
  expect(placed.at(-1)!.y + 9).toBeLessThanOrEqual(200);
  for (let i = 1; i < placed.length; i++) {
    expect(placed[i]!.y - placed[i - 1]!.y).toBeGreaterThanOrEqual(20);
  }
});
