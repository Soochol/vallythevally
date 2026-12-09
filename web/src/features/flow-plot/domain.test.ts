import { expect, test } from "vitest";
import { barDomainMax, breakSpans, lineSegments, valueDomain, valueTicks, valueToY } from "./domain";
import { frameFromRows } from "./sampleFrames";

test("값 범위는 기준선을 늘 포함하고 여백을 둔다", () => {
  const domain = valueDomain([[120, 130, null]], 3, 100);
  expect(domain.min).toBeLessThan(100);
  expect(domain.max).toBeGreaterThan(130);
  const below = valueDomain([[40, 60]], 2, 100);
  expect(below.max).toBeGreaterThan(100);
  expect(below.min).toBeLessThan(40);
});

test("값 범위는 보이는 점까지만 본다", () => {
  const series = [[101, 102, 103, 500]];
  expect(valueDomain(series, 3, 100).max).toBeLessThan(110);
  expect(valueDomain(series, 4, 100).max).toBeGreaterThan(500);
});

test("값이 하나도 없거나 모두 기준선이면 기준선 둘레로 연다", () => {
  const flat = valueDomain([[]], 0, 100);
  expect(flat.min).toBeLessThan(100);
  expect(flat.max).toBeGreaterThan(100);
  const zero = valueDomain([[0, 0]], 2, 0);
  expect(zero).toEqual({ min: -1, max: 1 });
});

test("눈금은 범위 안에서 고른 간격이다", () => {
  expect(valueTicks({ min: 83, max: 147 }, 5)).toEqual([100, 120, 140]);
  expect(valueTicks({ min: -10, max: 10 }, 5)).toEqual([-10, -5, 0, 5, 10]);
  expect(valueTicks({ min: 1, max: 1 }, 5)).toEqual([]);
});

test("값을 세로 위치로 바꾼다", () => {
  const domain = { min: 0, max: 100 };
  expect(valueToY(100, domain, 10, 200)).toBe(10);
  expect(valueToY(0, domain, 10, 200)).toBe(210);
  expect(valueToY(50, domain, 10, 200)).toBe(110);
});

test("막대 크기는 보이는 점의 가장 큰 쪽이다", () => {
  const frame = frameFromRows([{ minute: 540, up: 5, down: 9 }, { minute: 541, up: 40, down: 1 }, { minute: 542, up: 900, down: 0 }]);
  expect(barDomainMax(frame, 2)).toBe(40);
  expect(barDomainMax(frame, 3)).toBe(900);
});

test("선은 끊김과 빈 값에서 나뉜다", () => {
  const frame = frameFromRows([
    { minute: 540, main: 1 },
    { minute: 541, main: 2 },
    { minute: 542, main: null },
    { minute: 543, main: 4 },
    { minute: 560, main: 5, broken: true },
    { minute: 561, main: 6 },
  ]);
  expect(lineSegments(frame, frame.main, 6)).toEqual([{ from: 0, to: 1 }, { from: 3, to: 3 }, { from: 4, to: 5 }]);
  expect(lineSegments(frame, frame.main, 2)).toEqual([{ from: 0, to: 1 }]);
  expect(breakSpans(frame, 6)).toEqual([{ from: 3, to: 4 }]);
  expect(breakSpans(frame, 4)).toEqual([]);
});

test("첫 점이 끊김으로 표시돼도 선은 그 점에서 시작한다", () => {
  const frame = frameFromRows([{ minute: 540, main: 1, broken: true }, { minute: 541, main: 2 }]);
  expect(lineSegments(frame, frame.main, 2)).toEqual([{ from: 0, to: 1 }]);
  expect(breakSpans(frame, 2)).toEqual([]);
});
