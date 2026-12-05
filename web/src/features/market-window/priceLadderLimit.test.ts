import { expect, test } from "vitest";
import type { LadderRow } from "./ladder";
import { limitSideOf } from "./PriceLadder";

const row = (price: number | null, current = false): LadderRow => ({ key: `${price}${current}`, price, ask: null, bid: null, askRatio: 0, bidRatio: 0, current, repeat: false, rate: null });

const ladder = (prices: (number | null)[], currentIndex: number): LadderRow[] => prices.map((price, index) => row(price, index === currentIndex));

test("현재가 위가 모두 빈 행이고 전일 대비 +30%이면 상한가다", () => {
  expect(limitSideOf(ladder([null, null, null, 91_000, 90_900], 3), 70_000)).toBe("up");
});

test("현재가 아래가 모두 빈 행이고 전일 대비 −30%이면 하한가다", () => {
  expect(limitSideOf(ladder([49_100, 49_000, null, null], 1), 70_000)).toBe("down");
});

test("빈 행이 있어도 전일 대비 +30% 근처가 아니면 상한가가 아니다", () => {
  expect(limitSideOf(ladder([null, null, 80_000, 79_900], 2), 70_000)).toBeNull();
});

test("위에 가격 행이 하나라도 있으면 상한가가 아니다", () => {
  expect(limitSideOf(ladder([91_000, null, 90_900], 2), 70_000)).toBeNull();
});

test("전일 종가가 없거나 현재가 행이 없으면 아니다", () => {
  expect(limitSideOf(ladder([null, 91_000], 1), null)).toBeNull();
  expect(limitSideOf(ladder([null, 91_000], -1), 70_000)).toBeNull();
});
