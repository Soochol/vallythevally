import { expect, test } from "vitest";
import { layoutWaterline, ZERO_LINE_HEIGHT, type RatedTile } from "./waterline";

const tiles = (count: number, rateOf: (index: number) => number, weightOf: (index: number) => number = () => 1): RatedTile[] =>
  Array.from({ length: count }, (_, index) => ({ key: `t${index}`, weight: weightOf(index), rate: rateOf(index) }));

function overlaps(rects: ReturnType<typeof layoutWaterline>["rects"]): number {
  let count = 0;
  rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w > 1e-6 && h > 1e-6) count += 1;
  }));
  return count;
}

test.each([[1440, 700], [390, 540]])("%d×%d에서 모든 테마가 겹치지 않고 0% 선을 뺀 면을 채운다", (width, height) => {
  const input = tiles(40, (i) => 12 - i * 0.6, (i) => 1 + ((i * 7) % 11));
  const layout = layoutWaterline(input, width, height);
  expect(new Set(layout.rects.map((rect) => rect.key)).size).toBe(40);
  expect(overlaps(layout.rects)).toBe(0);
  const area = layout.rects.reduce((sum, rect) => sum + rect.w * rect.h, 0);
  expect(area).toBeCloseTo(width * (height - ZERO_LINE_HEIGHT), 3);
  for (const rect of layout.rects) {
    expect(rect.x).toBeGreaterThanOrEqual(-1e-6);
    expect(rect.x + rect.w).toBeLessThanOrEqual(width + 1e-6);
    expect(rect.y + rect.h).toBeLessThanOrEqual(height + 1e-6);
  }
});

test("반대로 움직인 테마가 아주 작아도 0% 선 아래 자리를 남긴다", () => {
  const layout = layoutWaterline([{ key: "big", weight: 1000, rate: 3 }, { key: "small", weight: 1, rate: -1 }], 1000, 600);
  const small = layout.rects.find((rect) => rect.key === "small")!;
  expect(small.h).toBeGreaterThanOrEqual(50);
});

test("오른 테마와 내린 테마가 다 있어야 0% 선이 생긴다", () => {
  const lineOf = (...rates: (number | null)[]) => layoutWaterline(rates.map((rate, index) => ({ key: String(index), weight: 1, rate })), 1000, 600).zeroLine;
  expect(lineOf(1, -1)).not.toBeNull();
  expect(lineOf(1, 0, null)).toBeNull();
  expect(lineOf(0, null, -2)).toBeNull();
  expect(lineOf(null, null)).toBeNull();
});

test("시세가 없는 테마는 눈금에 0%로 적지 않는다", () => {
  const unknown = layoutWaterline(Array.from({ length: 12 }, (_, index) => ({ key: String(index), weight: 1, rate: null })), 1000, 600);
  expect(unknown.bands.length).toBeGreaterThan(1);
  expect(unknown.bands.every((band) => band.topRate === null)).toBe(true);
});

test("크기가 없거나 테마가 없으면 빈 배치를 돌려준다", () => {
  const empty = { rects: [], bands: [], zeroLine: null };
  expect(layoutWaterline([], 800, 400)).toEqual(empty);
  expect(layoutWaterline(tiles(2, () => 1), 0, 400)).toEqual(empty);
});
