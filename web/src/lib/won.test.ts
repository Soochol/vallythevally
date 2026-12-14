import { expect, test } from "vitest";
import { MINUS } from "./format";
import { formatWonShort, MIN_WON_INPUT, parseWonInput, stepWonLadder } from "./won";

test("금액 입력 문자열을 원 단위로 변환한다", () => {
  expect(parseWonInput("2억")).toBe(200_000_000);
  expect(parseWonInput("1.5억")).toBe(150_000_000);
  expect(parseWonInput("4000만")).toBe(40_000_000);
  expect(parseWonInput("4,000만")).toBe(40_000_000);
  expect(parseWonInput("3천")).toBe(30_000_000);
  expect(parseWonInput("3천만")).toBe(30_000_000);
  expect(parseWonInput("5000")).toBe(50_000_000);
  expect(parseWonInput("3000")).toBe(30_000_000);
  expect(parseWonInput("2")).toBe(200_000_000);
  expect(parseWonInput("50,000,000")).toBe(50_000_000);
  expect(parseWonInput("50000000")).toBe(50_000_000);
  expect(parseWonInput("50000000원")).toBe(50_000_000);
  expect(parseWonInput("5천만원")).toBe(50_000_000);
  expect(parseWonInput("1억원")).toBe(100_000_000);
  expect(parseWonInput("5000만원")).toBe(50_000_000);
  expect(parseWonInput("5천원")).toBeNull();
  expect(parseWonInput("99999999999억")).toBeNull();
  expect(parseWonInput(`1${"0".repeat(305)}억`)).toBeNull();
  expect(parseWonInput("500만")).toBe(MIN_WON_INPUT);
  expect(parseWonInput("500만", { clampMin: false })).toBeNull();
  expect(parseWonInput("1천만", { clampMin: false })).toBe(MIN_WON_INPUT);
  expect(parseWonInput("")).toBeNull();
  expect(parseWonInput("   ")).toBeNull();
  expect(parseWonInput("0억")).toBeNull();
  expect(parseWonInput("-1억")).toBeNull();
  expect(parseWonInput("abc")).toBeNull();
});

test("금액 사다리를 위아래 단계로 이동한다", () => {
  expect(stepWonLadder(10_000_000, 1)).toBe(20_000_000);
  expect(stepWonLadder(40_000_000, 1)).toBe(50_000_000);
  expect(stepWonLadder(40_000_000, -1)).toBe(30_000_000);
  expect(stepWonLadder(10_000_000, -1)).toBe(10_000_000);
  expect(stepWonLadder(1_000_000_000, 1)).toBe(1_000_000_000);
  expect(stepWonLadder(2_000_000_000, 1)).toBe(2_000_000_000);
  expect(stepWonLadder(2_000_000_000, -1)).toBe(1_000_000_000);
});

test("금액을 만·억·조 단위로 짧게 표시한다", () => {
  expect(formatWonShort(0)).toBe("0");
  expect(formatWonShort(0, true)).toBe("0");
  expect(formatWonShort(4_000)).toBe("0");
  expect(formatWonShort(30_000_000)).toBe("3,000만");
  expect(formatWonShort(99_990_000)).toBe("9,999만");
  expect(formatWonShort(100_000_000)).toBe("1.0억");
  expect(formatWonShort(250_000_000, true)).toBe("+2.5억");
  expect(formatWonShort(9_990_000_000)).toBe("99.9억");
  expect(formatWonShort(10_000_000_000)).toBe("100억");
  expect(formatWonShort(999_900_000_000)).toBe("9,999억");
  expect(formatWonShort(1_000_000_000_000)).toBe("1.0조");
  expect(formatWonShort(1_234_000_000_000)).toBe("1.2조");
  expect(formatWonShort(-85_000_000, true)).toBe(`${MINUS}8,500만`);
  expect(formatWonShort(-85_000_000)).toBe(`${MINUS}8,500만`);
  expect(formatWonShort(-1_500_000_000_000)).toBe(`${MINUS}1.5조`);
});
