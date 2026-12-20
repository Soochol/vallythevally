import { expect, test } from "vitest";
import { reachedDayPrices } from "./reachedDayPrices";

const DAY_AT = 1_766_100_000;
const DAY = { open: 69_900, high: 70_400, low: 69_400 };

test("고가를 넘은 체결은 고가를, 저가 아래 체결은 저가를 그 체결가로 올리고 내린다", () => {
  expect(reachedDayPrices(DAY, DAY_AT, { price: 70_500, t: DAY_AT + 5 })).toEqual({ open: 69_900, high: 70_500, low: 69_400 });
  expect(reachedDayPrices(DAY, DAY_AT, { price: 69_300, t: DAY_AT + 5 })).toEqual({ open: 69_900, high: 70_400, low: 69_300 });
});

test("범위 안 체결, 다른 날 체결, 체결 없음은 받은 시고저를 그대로 둔다", () => {
  expect(reachedDayPrices(DAY, DAY_AT, { price: 70_000, t: DAY_AT + 5 })).toBe(DAY);
  expect(reachedDayPrices(DAY, DAY_AT, { price: 71_000, t: DAY_AT + 86_400 })).toBe(DAY);
  expect(reachedDayPrices(DAY, null, { price: 71_000, t: DAY_AT })).toBe(DAY);
  expect(reachedDayPrices(DAY, DAY_AT, null)).toBe(DAY);
});

test("모르는 고가·저가는 체결가로 채우지 않는다", () => {
  const unknown = { open: null, high: null, low: null };
  expect(reachedDayPrices(unknown, DAY_AT, { price: 70_500, t: DAY_AT })).toBe(unknown);
});
