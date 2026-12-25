import { expect, test } from "vitest";
import { KINDS } from "./kinds";
import { scrubbedNumber, scrubField, specNumber, steppedNumber, withSpecNumber, type ScrubField } from "./scrubValue";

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
