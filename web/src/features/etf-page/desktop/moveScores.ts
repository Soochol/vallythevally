import type { EtfMoveOutcome } from "../../../api/generated/EtfMoveOutcome";
import type { EtfMoveScore } from "../../../api/generated/EtfMoveScore";

const MIN_BOUGHT = 2;
const EDGE_ROOM = 4;
const AXIS_STEPS = [1, 2, 5, 10, 20, 50] as const;
const MAX_TICK_GAPS = 6;

export interface ComparedScore {
  readonly fundCode: string;
  readonly fundName: string;
  readonly bought: EtfMoveOutcome;
  readonly sold: EtfMoveOutcome;
  readonly gapPoints: number;
}

export function comparedScores(rows: readonly EtfMoveScore[]): ComparedScore[] {
  return rows
    .flatMap(({ fundCode, fundName, bought, sold }): ComparedScore[] =>
      bought === null || sold === null || bought.count < MIN_BOUGHT ? [] : [{ fundCode, fundName, bought, sold, gapPoints: bought.averagePct - sold.averagePct }],
    )
    .toSorted((a, b) => b.gapPoints - a.gapPoints || a.fundName.localeCompare(b.fundName, "ko"));
}

export interface ScoreAxis {
  readonly ticks: readonly number[];
  readonly placeOf: (pct: number) => number;
}

export function scoreAxis(rows: readonly ComparedScore[]): ScoreAxis {
  const values = rows.flatMap((row) => [row.bought.averagePct, row.sold.averagePct]);
  const [lowest, highest] = [Math.min(-1, ...values), Math.max(1, ...values)];
  const step = AXIS_STEPS.find((size) => (highest - lowest) / size <= MAX_TICK_GAPS) ?? AXIS_STEPS.at(-1)!;
  const [first, last] = [Math.floor(lowest / step), Math.ceil(highest / step)];
  const ticks = Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step);
  return { ticks, placeOf: (pct) => EDGE_ROOM + ((pct - first * step) / ((last - first) * step)) * (100 - EDGE_ROOM * 2) };
}
