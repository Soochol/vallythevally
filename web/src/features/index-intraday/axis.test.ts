import { expect, test } from "vitest";
import { computeYDomain, computeYTicks, decimatePoints, formatYTicks } from "./axis";

test("Y축은 0%를 포함해 자료에 맞추고 한쪽으로 치우친 날 0%선을 반대쪽 끝 20% 안에 둔다", () => {
  const zeroFromBottom = (values: number[]) => {
    const { min, max } = computeYDomain(values);
    return (0 - min) / (max - min);
  };
  expect(zeroFromBottom([1.0, 2.0])).toBeGreaterThan(0);
  expect(zeroFromBottom([1.0, 2.0])).toBeLessThan(0.2);
  expect(zeroFromBottom([-1.0, -2.0])).toBeGreaterThan(0.8);
  expect(zeroFromBottom([-1.0, -2.0])).toBeLessThan(1);
  const mixed = computeYDomain([-0.7, 1.0]);
  expect(mixed.min).toBeLessThan(-0.7);
  expect(mixed.max).toBeGreaterThan(1.0);
});

test("Y축 눈금 글자는 간격에 필요한 소수 자릿수를 함께 쓴다", () => {
  expect(formatYTicks([-0.25, 0, 0.25, 0.5])).toEqual(["−0.25%", "0%", "+0.25%", "+0.50%"]);
  expect(formatYTicks([-0.5, 0, 0.5, 1])).toEqual(["−0.5%", "0%", "+0.5%", "+1.0%"]);
  expect(formatYTicks([0, 1, 2])).toEqual(["0%", "+1%", "+2%"]);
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
