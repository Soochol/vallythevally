import { expect, test } from "vitest";
import type { EtfMoveScore } from "../../../api/generated/EtfMoveScore";
import { comparedScores, scoreAxis } from "./moveScores";

const score = (fundCode: string, boughtCount: number, bought: number, sold: number | null): EtfMoveScore => ({
  fundCode,
  fundName: fundCode,
  bought: { count: boughtCount, averagePct: bought, examples: [] },
  sold: sold === null ? null : { count: 1, averagePct: sold, examples: [] },
});

test("담은 종목과 덜어낸 종목이 모두 있는 ETF만 차이가 큰 순서로 견준다", () => {
  const rows = comparedScores([score("가", 3, 1, 0), score("나", 1, 9, 0), score("다", 3, 5, null), score("라", 2, 2, -3)]);
  expect(rows.map((row) => [row.fundCode, row.gapPoints])).toEqual([["라", 5], ["가", 1]]);
});

test("축은 0을 품고 모든 값을 안에 둔다", () => {
  const rows = comparedScores([score("가", 3, 12, -7)]);
  const { ticks, placeOf } = scoreAxis(rows);
  expect(ticks).toContain(0);
  for (const value of [12, -7]) {
    expect(placeOf(value)).toBeGreaterThanOrEqual(0);
    expect(placeOf(value)).toBeLessThanOrEqual(100);
  }
  expect(placeOf(12)).toBeGreaterThan(placeOf(-7));
});
