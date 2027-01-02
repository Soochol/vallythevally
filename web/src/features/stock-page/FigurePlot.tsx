import { type PointerEvent, type ReactNode, useRef } from "react";
import { useElementSize } from "../heatmap-page/useElementSize";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { type CompanyBook, type FigureKey, formatFigure, PAIRS, pairedValues, periodLabel, periodName, type PeriodValue, ROW_NAMES, type Span } from "./figuresModel";

export const FIGURE_HEIGHT = 430;
const TOP_ROOM = 28;
const BOTTOM_ROOM = 28;
const LOSS_ROOM = 20;
const FEWEST_BAR_ROOM = 48;
const MOST_BARS = 12;
const PAIR_LABEL_ROOM = 84;
const STACK_GAP = 2;
const QUARTERS_A_YEAR = 4;

export function FigureStage({ children }: { readonly children: (width: number) => ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage);
  return <div ref={stage} className="stock-plot" style={{ minHeight: FIGURE_HEIGHT }}>{width > 0 && children(width)}</div>;
}

export const barsThatFit = (width: number): number => Math.min(MOST_BARS, Math.max(QUARTERS_A_YEAR, Math.floor(width / FEWEST_BAR_ROOM)));

interface Bar extends PeriodValue {
  readonly other: number | null;
}

export function FigureBars({ book, span, figure, width }: { readonly book: CompanyBook; readonly span: Span; readonly figure: FigureKey; readonly width: number }) {
  const { tip, showTip, hideTip } = usePointerTip();
  const pair = PAIRS[figure];
  const found: readonly Bar[] = pair === undefined ? book[span][figure].map((point) => ({ ...point, other: null })) : pairedValues(book[span], pair);
  const shown = found.slice(-barsThatFit(width));
  const isStacked = pair?.kind === "stacked";
  const totalOf = ({ value, other }: Bar) => value + (isStacked ? other ?? 0 : 0);
  const values = shown.flatMap((bar) => (isStacked ? [totalOf(bar)] : bar.other === null ? [bar.value] : [bar.value, bar.other]));
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
  const floor = FIGURE_HEIGHT - BOTTOM_ROOM - (lowest < 0 ? LOSS_ROOM : 0);
  const yOf = (value: number) => TOP_ROOM + ((highest - value) / (highest - lowest || 1)) * (floor - TOP_ROOM);
  const room = width / Math.max(1, shown.length);
  const isBeside = pair?.kind === "beside";
  const barWidth = isBeside ? Math.min(36, room * 0.38) : Math.min(32, room * 0.58);
  const textOf = (value: number) => formatFigure(figure, value);
  const bar = (x: number, from: number, to: number, tone: string) => <rect data-tone-of={tone} x={x} y={Math.min(yOf(from), yOf(to))} width={barWidth} height={Math.max(1, Math.abs(yOf(to) - yOf(from)))} rx={3} />;
  const label = (x: number, value: number, top = value) => <text data-strong="" x={x} y={top < 0 ? yOf(top) + 16 : yOf(top) - 8} textAnchor="middle">{textOf(value)}</text>;

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const at = shown[Math.max(0, Math.min(shown.length - 1, Math.floor(x / room)))];
    if (at === undefined) return;
    const before = found.find(({ year, quarter }) => year === at.year - 1 && quarter === at.quarter);
    showTip(event, periodName(at), () => (
      <>
        <TipTitle>{periodName(at)}</TipTitle>
        {pair !== undefined && at.other !== null && <TipRow name={pair.names[0]}>{textOf(at.other)}</TipRow>}
        <TipRow name={pair?.names[1] ?? ROW_NAMES[figure]}>{textOf(at.value)}</TipRow>
        {pair === undefined && before !== undefined && <TipRow name="1년 전">{textOf(before.value)}</TipRow>}
      </>
    ));
  };

  return (
    <>
      <svg className="stock-figure-plot" role="img" aria-label={`${ROW_NAMES[figure]}, ${shown.map((at) => `${periodName(at)} ${textOf(totalOf(at))}`).join(", ")}`} width={width} height={FIGURE_HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={hideTip}>
        {shown.map((at, index) => {
          const middle = room * (index + 0.5);
          const isLast = index === shown.length - 1;
          const isSameQuarter = at.quarter !== null && at.quarter === shown.at(-1)!.quarter;
          return (
            <g key={periodName(at)}>
              {isBeside && at.other !== null && bar(middle - barWidth - 1, 0, at.other, "first")}
              {isBeside && bar(middle + 1, 0, at.value, "second")}
              {isBeside && at.other !== null && room >= PAIR_LABEL_ROOM && label(middle - barWidth / 2 - 3, at.other)}
              {isBeside && (room >= PAIR_LABEL_ROOM ? label(middle + barWidth / 2 + 3, at.value) : label(middle, at.value, Math.max(at.value, at.other ?? 0)))}
              {isStacked && (at.other ?? 0) > 0 && bar(middle - barWidth / 2, 0, at.other!, "first")}
              {isStacked && at.value > 0 && <g transform={`translate(0 ${(at.other ?? 0) > 0 ? -STACK_GAP : 0})`}>{bar(middle - barWidth / 2, at.other ?? 0, totalOf(at), "second")}</g>}
              {isStacked && label(middle, totalOf(at))}
              {pair === undefined && bar(middle - barWidth / 2, 0, at.value, isLast ? "second" : isSameQuarter ? "same" : "first")}
              {pair === undefined && label(middle, at.value)}
              <text x={middle} y={FIGURE_HEIGHT - 6} textAnchor="middle">{periodLabel(at)}</text>
            </g>
          );
        })}
        <line x1={0} x2={width} y1={yOf(0)} y2={yOf(0)} />
      </svg>
      {tip}
    </>
  );
}