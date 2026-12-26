import { expect, test } from "vitest";
import { KINDS } from "./kinds";
import { furthestAllowed, scrubbedNumber, scrubField, sliderRange, specNumber, steppedNumber, withSpecNumber, type ScrubField } from "./scrubValue";

const field = (kind: keyof typeof KINDS, key: string): ScrubField => scrubField(KINDS[kind].defaults, key)!;
const period = field("ma", "period");
const deviation = field("bollinger", "k");

test("기간은 6px마다 한 칸이고, 큰 값은 그만큼 빨리 움직인다", () => {
  expect(scrubbedNumber(period, 20, 36)).toBe(26);
  expect(scrubbedNumber(period, 20, -36)).toBe(14);
  expect(scrubbedNumber(period, 200, 36)).toBe(248);
});

test("기간은 1보다 작아지거나 5000을 넘지 않는다", () => {
  expect(scrubbedNumber(period, 3, -600)).toBe(1);
  expect(scrubbedNumber(period, 4000, 600)).toBe(5000);
  expect(steppedNumber(period, 1, -1)).toBe(1);
  expect(steppedNumber(period, 5000, 1)).toBe(5000);
});

test("표준편차 배수는 0.1씩 움직이고 0.1보다 작아지지 않는다", () => {
  expect(scrubbedNumber(deviation, 2, 18)).toBe(2.3);
  expect(scrubbedNumber(deviation, 2, -600)).toBe(0.1);
  expect(steppedNumber(deviation, 2, 1)).toBe(2.1);
  expect(steppedNumber(deviation, 2.1, -1)).toBe(2);
});

test("0.1보다 작게 적은 배수는 줄여도 커지지 않고 막대도 그 값에서 시작한다", () => {
  expect(steppedNumber(deviation, 0.05, -1)).toBe(0.05);
  expect(scrubbedNumber(deviation, 0.05, -600)).toBe(0.05);
  expect(steppedNumber(deviation, 0.05, 1)).toBe(0.15);
  expect(sliderRange(deviation, 0.05).min).toBe(0.05);
  expect(sliderRange(deviation, 2).min).toBe(0.1);
});

test("소수 둘째 자리 값은 움직인 만큼만 바뀌고 제자리로 오면 그대로다", () => {
  expect(scrubbedNumber(deviation, 2.25, 30)).toBe(2.75);
  expect(scrubbedNumber(deviation, 2.25, 0)).toBe(2.25);
  expect(steppedNumber(deviation, 2.25, 1)).toBe(2.35);
});

test("허용되지 않는 값까지 끌면 허용되는 마지막 값이 된다", () => {
  expect(furthestAllowed(period, 12, 62, (value) => value < 26)).toBe(25);
  expect(furthestAllowed(period, 40, 1, (value) => value > 26)).toBe(27);
  expect(furthestAllowed(period, 25, 26, (value) => value < 26)).toBe(25);
  expect(furthestAllowed(period, 12, 20, () => true)).toBe(20);
});

test("상한이 있는 선택 정수는 그 상한에서 멈춘다", () => {
  const levels = field("quoteDepth", "topLevels");
  expect(scrubbedNumber(levels, 3, 600)).toBe(5);
});

test("숫자 설정만 끌 수 있고 값을 바꿔도 나머지 설정은 남는다", () => {
  expect(scrubField(KINDS.ma.defaults, "method")).toBeNull();
  const spec = withSpecNumber(KINDS.macd.defaults, "slow", 40);
  expect(specNumber(spec, "slow")).toBe(40);
  expect(specNumber(spec, "fast")).toBe(specNumber(KINDS.macd.defaults, "fast"));
});
