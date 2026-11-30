import { expect, test } from "vitest";
import { MINUS } from "./format";
import { formatWonShort, MIN_WON_INPUT, parseWonInput } from "./won";

test("금액 입력 문자열을 원 단위로 변환한다", () => {
  expect(parseWonInput("2억")).toBe(200_000_000);
  expect(parseWonInput("1.5억")).toBe(150_000_000);
  expect(parseWonInput("4000만")).toBe(40_000_000);
  expect(parseWonInput("4,000만")).toBe(40_000_000);
  expect(parseWonInput("3천")).toBe(30_000_000);
  expect(parseWonInput("3천만")).toBe(30_000_000);
  expect(parseWonInput("3000")).toBe(30_000_000);
  expect(parseWonInput("2")).toBe(200_000_000);
  expect(parseWonInput("500만")).toBe(MIN_WON_INPUT);
  expect(parseWonInput("500만", { clampMin: false })).toBeNull();
  expect(parseWonInput("1천만", { clampMin: false })).toBe(MIN_WON_INPUT);
  expect(parseWonInput("")).toBeNull();
  expect(parseWonInput("   ")).toBeNull();
  expect(parseWonInput("0억")).toBeNull();
  expect(parseWonInput("-1억")).toBeNull();
  expect(parseWonInput("abc")).toBeNull();
});

test("금액을 만·억 단위로 짧게 표시한다", () => {
  expect(formatWonShort(30_000_000)).toBe("3,000만");
  expect(formatWonShort(100_000_000)).toBe("1.00억");
  expect(formatWonShort(250_000_000, true)).toBe("+2.50억");
  expect(formatWonShort(1_250_000_000)).toBe("12.5억");
  expect(formatWonShort(-85_000_000, true)).toBe(`${MINUS}8,500만`);
  expect(formatWonShort(-85_000_000)).toBe(`${MINUS}8,500만`);
  expect(formatWonShort(0, true)).toBe("0만");
});
