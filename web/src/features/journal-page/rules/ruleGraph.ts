import { dayShortLabel } from "../journalEngine";
import { smoothPath, STRIP_GAP, type GraphPoint } from "../income/incomeGraph";

export interface TradeStep {
  readonly day: string;
  readonly actual: number;
  readonly simulated: number;
}

export interface RuleSlot {
  readonly x: number;
  readonly difference: number;
  readonly strength: number;
  readonly actualTotal: number;
  readonly total: number;
  readonly actualY: number;
  readonly y: number;
  readonly dayLabel: string | null;
}

export interface RuleGraph {
  readonly plotWidth: number;
  readonly step: number;
  readonly top: number;
  readonly bottom: number;
  readonly stripY: number;
  readonly zeroY: number;
  readonly line: string;
  readonly area: string;
  readonly actualLine: string;
  readonly slots: readonly RuleSlot[];
  readonly endLabelY: number;
  readonly actualLabelY: number;
}

const END_ROOM = 96;
const TOP = 20;
const BELOW = 66;
const NAME_GAP = 96;
const LABEL_GAP = 20;

function spread(y: number, actualY: number): readonly [number, number] {
  if (Math.abs(y - actualY) >= LABEL_GAP) return [y, actualY];
  const middle = (y + actualY) / 2;
  const side = y <= actualY ? -1 : 1;
  return [middle + (side * LABEL_GAP) / 2, middle - (side * LABEL_GAP) / 2];
}

export function ruleGraph(steps: readonly TradeStep[], withRules: boolean, width: number, height: number): RuleGraph {
  const plotWidth = Math.max(1, width - END_ROOM);
  const step = plotWidth / Math.max(1, steps.length);
  const bottom = height - BELOW;
  const actualTotals = [0];
  const totals = [0];
  for (const { actual, simulated } of steps) {
    actualTotals.push(actualTotals.at(-1)! + actual);
    totals.push(totals.at(-1)! + simulated);
  }
  const every = [...actualTotals, ...totals];
  const high = Math.max(...every);
  const low = Math.min(...every);
  const yOf = (value: number): number => TOP + ((high - value) / (high - low || 1)) * (bottom - TOP);
  const pathOf = (values: readonly number[]): string => smoothPath(values.map((value, index): GraphPoint => ({ x: step * index, y: yOf(value) })));
  const zeroY = yOf(0);
  const line = pathOf(totals);
  const shown = steps.map(({ actual, simulated }) => (withRules ? simulated - actual : actual));
  const strongest = Math.max(1, ...shown.map(Math.abs));
  let namedAt = Number.NEGATIVE_INFINITY;
  const slots = steps.map((each, index): RuleSlot => {
    const x = step * index;
    const opensDay = steps[index - 1]?.day !== each.day;
    const named = opensDay && x - namedAt >= NAME_GAP && (index === 0 || plotWidth - x > 30);
    if (named) namedAt = x;
    return {
      x,
      difference: shown[index]!,
      strength: 0.18 + 0.82 * Math.sqrt(Math.abs(shown[index]!) / strongest),
      actualTotal: actualTotals[index + 1]!,
      total: totals[index + 1]!,
      actualY: yOf(actualTotals[index + 1]!),
      y: yOf(totals[index + 1]!),
      dayLabel: named ? dayShortLabel(each.day) : null,
    };
  });
  const [endLabelY, actualLabelY] = spread(yOf(totals.at(-1)!), yOf(actualTotals.at(-1)!));
  return {
    plotWidth,
    step,
    top: TOP,
    bottom,
    stripY: bottom + STRIP_GAP,
    zeroY,
    line,
    area: `${line}L${plotWidth.toFixed(1)} ${zeroY.toFixed(1)}L0 ${zeroY.toFixed(1)}Z`,
    actualLine: withRules ? pathOf(actualTotals) : "",
    slots,
    endLabelY,
    actualLabelY,
  };
}
