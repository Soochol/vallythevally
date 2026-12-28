import { useMemo, type ReactNode } from "react";
import type { PatternReferenceSummary } from "../../api/generated/PatternReferenceSummary";
import type { VisibleMatchRow } from "../../stores/similar";
import { formatShortStartDate } from "../../stores/similarExplain";
import { splitCandles, type PatternCandle, type SplitCandles } from "./patternCandles";

const BEFORE_BARS = 5;
const BEFORE_WIDTH_PERCENT = 14;
const RIGHT_MARGIN_PERCENT = 3;
const RANGE_MARGIN = 0.12;

interface PriceRange {
  readonly low: number;
  readonly high: number;
}

function rangeOf(groups: readonly (readonly PatternCandle[])[]): PriceRange {
  let low = Infinity;
  let high = -Infinity;
  for (const candles of groups) {
    for (const candle of candles) {
      low = Math.min(low, candle.l);
      high = Math.max(high, candle.h);
    }
  }
  if (low > high) return { low: 0, high: 1 };
  const margin = Math.max((high - low) * RANGE_MARGIN, 0.1);
  return { low: low - margin, high: high + margin };
}

const percent = (value: number) => `${value.toFixed(2)}%`;

function StageCandles({ candles, range, left, width, kind }: {
  readonly candles: readonly (PatternCandle | null)[];
  readonly range: PriceRange;
  readonly left: number;
  readonly width: number;
  readonly kind: "reference" | "case" | "before";
}) {
  const step = width / Math.max(1, candles.length);
  const yOf = (value: number) => ((range.high - value) / (range.high - range.low)) * 100;
  return (
    <g className="sim-stage-candles" data-kind={kind}>
      {candles.map((candle, index): ReactNode => {
        if (candle === null) return null;
        const x = percent(left + step * (index + 0.5));
        const top = yOf(Math.max(candle.o, candle.c));
        const wickTop = yOf(candle.h);
        const bodyWidth = percent(step * (kind === "reference" ? 0.78 : 0.4));
        return (
          <g key={index} data-tone={candle.c >= candle.o ? "up" : "down"}>
            <rect className="sim-stage-wick" x={x} y={percent(wickTop)} height={percent(yOf(candle.l) - wickTop)} />
            <rect className="sim-stage-body" x={x} y={percent(top)} width={bodyWidth} height={percent(Math.max(0.8, yOf(Math.min(candle.o, candle.c)) - top))} />
          </g>
        );
      })}
    </g>
  );
}

const candlesOfRow = (row: VisibleMatchRow): SplitCandles =>
  splitCandles(row.match.bars, row.extraMeta?.miniBars, row.match.coreStartIndex);

export function SimilarStage({ reference, rows, shown }: {
  readonly reference: PatternReferenceSummary;
  readonly rows: readonly VisibleMatchRow[];
  readonly shown: VisibleMatchRow | null;
}) {
  const base = useMemo(() => splitCandles(reference.bars, null, reference.coreStartIndex).core, [reference]);
  const range = useMemo(() => rangeOf([base, ...rows.map((row) => candlesOfRow(row).core)]), [base, rows]);
  const picked = useMemo(() => (shown ? candlesOfRow(shown) : null), [shown]);
  const before = picked?.before.slice(-BEFORE_BARS).map((candle) => (candle.l >= range.low && candle.h <= range.high ? candle : null)) ?? [];
  const coreWidth = 100 - BEFORE_WIDTH_PERCENT - RIGHT_MARGIN_PERCENT;

  return (
    <section className="sim-stage" data-testid="similar-stage" data-shown-case={shown?.key} aria-label="기준과 사례 겹쳐 보기">
      <p className="sim-stage-caption">
        {shown ? (
          <>
            <b>{shown.match.name}</b>
            <span>{formatShortStartDate(shown.match.start)}</span>
            <span>닮음 {Math.round(shown.match.score)}</span>
          </>
        ) : (
          <b>{reference.name ?? reference.code ?? "저장한 모양"}</b>
        )}
      </p>
      <svg className="sim-stage-plot" aria-hidden="true">
        <StageCandles kind="reference" candles={base} range={range} left={BEFORE_WIDTH_PERCENT} width={coreWidth} />
        {picked && (
          <>
            <StageCandles kind="before" candles={before} range={range} left={0} width={BEFORE_WIDTH_PERCENT} />
            <StageCandles kind="case" candles={picked.core} range={range} left={BEFORE_WIDTH_PERCENT} width={coreWidth} />
          </>
        )}
      </svg>
    </section>
  );
}