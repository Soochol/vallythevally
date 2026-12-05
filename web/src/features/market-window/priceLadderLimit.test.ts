import { expect, test } from "vitest";
import type { LadderRow } from "./ladder";
import { limitSideOf } from "./PriceLadder";

const row = (price: number | null, current = false): LadderRow => ({ key: `${price}${current}`, price, ask: null, bid: null, askRatio: 0, bidRatio: 0, current, repeat: false, rate: null });

const ladder = (prices: (number | null)[], currentIndex: number): LadderRow[] => prices.map((price, index) => row(price, index === currentIndex));

const limits = { upper: 91_000, lower: 49_000 };

test("현재가가 상한가와 같으면 상한이다", () => {
  expect(limitSideOf(ladder([null, null, 91_000, 90_900], 2), limits)).toBe("up");
});

test("현재가가 하한가와 같으면 하한이다", () => {
  expect(limitSideOf(ladder([49_100, 49_000, null, null], 1), limits)).toBe("down");
});

test("상한가보다 한 호가 아래면 상한이 아니다", () => {
  expect(limitSideOf(ladder([null, 91_000, 90_900], 2), limits)).toBeNull();
});

test("위가 비어 있어도 한도값이 다르면 상한이 아니다", () => {
  expect(limitSideOf(ladder([null, null, 80_000, 79_900], 2), limits)).toBeNull();
});

test("한도값이 없거나 현재가 행이 없으면 아니다", () => {
  expect(limitSideOf(ladder([null, 91_000], 1), null)).toBeNull();
  expect(limitSideOf(ladder([null, 91_000], 1), { upper: null, lower: null })).toBeNull();
  expect(limitSideOf(ladder([null, 91_000], -1), limits)).toBeNull();
});
