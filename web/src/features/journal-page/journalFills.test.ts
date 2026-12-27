import { expect, test } from "vitest";
import { fillOfKey, keyedFills } from "./journalFills";
import type { JournalFill, JournalTrade } from "./journalTypes";

const buy: JournalFill = { side: "buy", day: "2026-12-24", minutes: 545, timeLabel: "09:05", price: 70_000, qty: 10, orderNo: "B1", fillAt: null };
const tradeOf = (...buys: readonly JournalFill[]) => ({ buys, sells: [] }) as unknown as JournalTrade;

test("나중에 채워지는 값과 늘어난 수량은 체결의 키를 바꾸지 않는다", () => {
  const key = keyedFills([tradeOf(buy)])[0]!.key;
  const later = { ...buy, qty: 15, fillAt: 1, cost: { fee: 1, tax: 0 } };

  expect(fillOfKey(keyedFills([tradeOf(later)]), key)).toBe(later);
});

test("값이 같은 체결 두 건은 키가 다르다", () => {
  const second = { ...buy };
  const fills = keyedFills([tradeOf(buy, second)]);

  expect(new Set(fills.map((row) => row.key)).size).toBe(2);
  expect(fillOfKey(fills, fills[1]!.key)).toBe(second);
});
