import { expect, test } from "vitest";
import type { SnapshotRow } from "./arrange";
import { stillLabel, widestRate } from "./rateMarks";

const row = (code: string, changeRate: number | null): SnapshotRow => ({ code, name: code, price: 1_000, changeRate, tradedMillionWon: 1 });

test("보합과 시세가 없는 수는 있는 것만 적는다", () => {
  expect(stillLabel(1, 1)).toBe("보합 1 · 시세 없음 1");
  expect(stillLabel(0, 2)).toBe("시세 없음 2");
  expect(stillLabel(0, 0)).toBeNull();
});

test("막대의 가장 긴 등락률은 바닥값보다 작지 않다", () => {
  expect(widestRate([row("a", 1), row("b", null)], 3)).toBe(3);
  expect(widestRate([row("a", -12), row("b", 4)], 3)).toBe(12);
});
