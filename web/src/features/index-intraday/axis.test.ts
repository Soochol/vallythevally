import { expect, test } from "vitest";
import { computeTimeDomain, computeTimeTicks, computeYDomain, computeYTicks, decimatePoints, EXTENDED_END, EXTENDED_START, REGULAR_END, REGULAR_START } from "./axis";

test("시간축은 기본 범위와 실제 자료 범위의 합집합을 써 수능일 연장 시간도 담는다", () => {
  expect(computeTimeDomain("regular", [540, 600, 930])).toEqual({ min: REGULAR_START, max: REGULAR_END });
  expect(computeTimeDomain("extended", [540, 930])).toEqual({ min: EXTENDED_START, max: EXTENDED_END });
  expect(computeTimeDomain("regular", [600, 990])).toEqual({ min: REGULAR_START, max: 990 });
});

test("확장 시간축의 첫 눈금은 08:45이고 주요 기준 시각 09:00·12:00·15:30은 항상 포함한다", () => {
  const extendedTicks = computeTimeTicks({ min: EXTENDED_START, max: EXTENDED_END }, 500);
  expect(extendedTicks[0]).toBe(EXTENDED_START);
  expect(extendedTicks).toContain(REGULAR_START);
  expect(extendedTicks).toContain(720);
  expect(extendedTicks).toContain(REGULAR_END);

  const narrowTicks = computeTimeTicks({ min: REGULAR_START, max: REGULAR_END }, 260);
  expect(narrowTicks).toContain(REGULAR_START);
  expect(narrowTicks).toContain(720);
  expect(narrowTicks).toContain(REGULAR_END);
});

test("대칭 Y축은 최소 ±0.5%를 보장하고 타이트 Y축은 항상 0을 포함한다", () => {
  expect(computeYDomain("symmetric", [0.1, -0.2])).toEqual({ min: -0.5, max: 0.5 });
  const sym = computeYDomain("symmetric", [0.2, 2.0]);
  expect(sym.min).toBeCloseTo(-2.2, 5);
  expect(sym.max).toBeCloseTo(2.2, 5);

  const tight = computeYDomain("tight", [1.0, 2.0]);
  expect(tight.min).toBeLessThan(0);
  expect(tight.max).toBeGreaterThan(2.0);
});

test("Y축 눈금은 0을 포함하고 6개 이하 간격을 고른다", () => {
  const ticks = computeYTicks({ min: -1.1, max: 1.1 });
  expect(ticks).toContain(0);
  expect(ticks.length).toBeLessThanOrEqual(6);
  expect(ticks.length).toBeGreaterThanOrEqual(3);
});

test("1000점을 넘으면 열마다 최소·최대를 유지해 간추린다", () => {
  const many = Array.from({ length: 1200 }, (_, i) => ({
    minute: 540 + i,
    close: 2600 + Math.sin(i / 20) * 10,
    change: Math.sin(i / 20) * 10,
    pct: Math.sin(i / 20),
  }));
  const slim = decimatePoints(many, 200);
  expect(slim.length).toBeLessThanOrEqual(400);
  expect(slim.length).toBeGreaterThan(200);
});
