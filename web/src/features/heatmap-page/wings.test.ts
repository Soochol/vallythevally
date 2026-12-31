import { expect, test } from "vitest";
import type { SnapshotRow } from "./arrange";
import { widestRate, wingsOf } from "./wings";

const row = (code: string, changeRate: number | null): SnapshotRow => ({ code, name: code, price: 1_000, changeRate, tradedMillionWon: 1 });

test("오른 종목과 내린 종목은 받은 순서대로 양쪽에 따로 줄을 센다", () => {
  const wings = wingsOf([row("a", 3), row("b", -1), row("c", 1), row("d", -5), row("e", 2)]);
  expect([wings.up, wings.down, wings.still]).toEqual([3, 2, null]);
  expect(["a", "c", "e"].map((code) => wings.seats.get(code))).toEqual([1, 2, 3].map((line) => ({ side: "up", line })));
  expect(["b", "d"].map((code) => wings.seats.get(code))).toEqual([1, 2].map((line) => ({ side: "down", line })));
});

test("보합이거나 시세가 없는 종목은 양쪽 줄이 끝난 아래에 놓인다", () => {
  const wings = wingsOf([row("a", 0), row("b", 4), row("c", null)]);
  expect(wings.still).toBe("보합 1 · 시세 없음 1");
  expect(wings.stillLine).toBe(2);
  expect(wings.seats.get("a")).toEqual({ side: "still", line: 3 });
  expect(wings.seats.get("c")).toEqual({ side: "still", line: 4 });
});

test("막대의 가장 긴 등락률은 바닥값보다 작지 않다", () => {
  expect(widestRate([row("a", 1), row("b", null)], 3)).toBe(3);
  expect(widestRate([row("a", -12), row("b", 4)], 3)).toBe(12);
});
