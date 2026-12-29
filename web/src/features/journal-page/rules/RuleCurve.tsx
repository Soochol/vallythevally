import { useRef } from "react";
import { dayShortLabel, formatCompactWon } from "../journalEngine";
import { usePlotWidth } from "../usePlotWidth";

export interface CurvePoint {
  readonly day: string;
  readonly actual: number;
  readonly simulated: number;
}

const HEIGHT = 300;
const PAD = { top: 16, bottom: 28, left: 64, right: 128 };
const LABEL_GAP = 40;

const endAmount = (value: number): string => {
  const compact = formatCompactWon(value);
  return compact.endsWith("원") ? compact : `${compact}원`;
};

export function RuleCurve({ points, showSimulated }: { points: readonly CurvePoint[]; showSimulated: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = usePlotWidth(ref, 320);
  const actual = [0];
  const simulated = [0];
  for (const point of points) {
    actual.push(actual[actual.length - 1]! + point.actual);
    simulated.push(simulated[simulated.length - 1]! + point.simulated);
  }
  const values = showSimulated ? [...actual, ...simulated] : actual;
  const high = values.reduce((max, value) => Math.max(max, value), 0);
  const low = values.reduce((min, value) => Math.min(min, value), 0);
  const right = width - PAD.right;
  const x = (index: number) => PAD.left + (index / Math.max(1, actual.length - 1)) * (right - PAD.left);
  const y = (value: number) => PAD.top + ((high - value) / (high - low || 1)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (series: readonly number[]) =>
    series.map((value, index) => (index === 0 ? `M${x(0)} ${y(value)}` : `H${x(index)}V${y(value)}`)).join("");
  const actualEnd = actual[actual.length - 1]!;
  const simulatedEnd = simulated[simulated.length - 1]!;
  const separate = showSimulated && actualEnd !== simulatedEnd;
  let actualLabel = y(actualEnd);
  let simulatedLabel = y(simulatedEnd);
  if (separate && Math.abs(actualLabel - simulatedLabel) < LABEL_GAP) {
    const middle = (actualLabel + simulatedLabel) / 2;
    const direction = simulatedLabel <= actualLabel ? -1 : 1;
    simulatedLabel = middle + (direction * LABEL_GAP) / 2;
    actualLabel = middle - (direction * LABEL_GAP) / 2;
  }
  const clipped = Math.max(0, PAD.top - Math.min(actualLabel, separate ? simulatedLabel : actualLabel));
  actualLabel += clipped;
  simulatedLabel += clipped;
  const ticks = [...new Set([high, 0, low])];
  const first = points[0];
  const last = points[points.length - 1];
  return (
    <div ref={ref} className="jrn-rule-curve">
      {first !== undefined && last !== undefined && (
        <svg width={width} height={HEIGHT} role="img" aria-label="실제 손익과 규칙대로 했을 때의 손익" data-testid="journal-rule-curve">
          {ticks.map((value) => (
            <g key={value}>
              <line className={value === 0 ? "jrn-rule-zero" : "jrn-rule-grid"} x1={PAD.left} x2={right} y1={y(value)} y2={y(value)} />
              <text className="jrn-v2-ts jrn-v2-num" x={PAD.left - 8} y={y(value) + 4} textAnchor="end">{value === 0 ? "0" : formatCompactWon(value)}</text>
            </g>
          ))}
          <path className="jrn-rule-area" d={`${path(actual)}V${y(0)}H${x(0)}Z`} />
          <path className="jrn-rule-actual" d={path(actual)} />
          {showSimulated && <path className="jrn-rule-simulated" d={path(simulated)} />}
          <text className="jrn-v2-ts" x={right + 12} y={actualLabel - 2}>실제</text>
          <text className="jrn-v2-ts jrn-v2-num" x={right + 12} y={actualLabel + 15}>{endAmount(actualEnd)}</text>
          {separate && (
            <>
              <text className="jrn-rule-label" x={right + 12} y={simulatedLabel - 2}>이렇게 했다면</text>
              <text className="jrn-rule-label jrn-v2-num" x={right + 12} y={simulatedLabel + 15}>{endAmount(simulatedEnd)}</text>
            </>
          )}
          <text className="jrn-v2-ts" x={PAD.left} y={HEIGHT - 6}>{dayShortLabel(first.day)}</text>
          <text className="jrn-v2-ts" x={right} y={HEIGHT - 6} textAnchor="end">{dayShortLabel(last.day)}</text>
        </svg>
      )}
    </div>
  );
}
