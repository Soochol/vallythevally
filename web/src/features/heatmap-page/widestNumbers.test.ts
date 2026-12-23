import { expect, test } from "vitest";
import { widestNumbers } from "./widestNumbers";

const row = (price: number | null, changeRate: number | null, expected = false) => ({ price, changeRate, expected });

test("짧은 값과 빈 값만 있으면 넓힐 숫자가 없다", () => {
  expect(widestNumbers([])).toBeNull();
  expect(widestNumbers([row(null, null), row(999_999, -9.99), row(96_000, 5)])).toBeNull();
});

test("목록에서 가장 긴 현재가와 등락률의 자릿수를 함께 준다", () => {
  expect(widestNumbers([row(1_287_000, 1), row(5_000, -30)])).toEqual({ price: "0,000,000", rate: "+00.00%" });
  expect(widestNumbers([row(128_700, 30)])).toEqual({ price: "000,000", rate: "+00.00%" });
});

test("예상체결이 하나라도 있으면 별표 자리를 더한다", () => {
  expect(widestNumbers([row(101_970, 3, true), row(96_000, -4)])).toEqual({ price: "000,000*", rate: "+0.00%*" });
});
