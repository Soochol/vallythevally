import { memo, type PointerEvent, useId, useMemo, useRef } from "react";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { KstDate } from "../../api/generated/KstDate";
import { formatDayShort, formatNet, valueTone } from "./columns";
import { type DaySpan, type FlowLine, type FlowRange, inSpan, STREAK_MIN_DAYS, totalOf } from "./flow";
import { flowGraphShape, type FlowGraphShape, GRAPH_HEIGHT_PX, graphDayAt, graphX, labelTops } from "./flowGraph";

const LABEL_WIDTH_PX = 104;
const NARROW_LABEL_WIDTH_PX = 92;
const NARROW_GRAPH_PX = 410;
const STREAK_LINE_LIMIT = 3;

const Lines = memo(function Lines({ shape }: { readonly shape: FlowGraphShape }) {
  return shape.lines.map((line) => <path key={line.key} className="inv-line" data-flow={line.key} d={line.path} />);
});

const Backdrop = memo(function Backdrop({ shape }: { readonly shape: FlowGraphShape }) {
  return (
    <>
      <path className="inv-price-area" d={shape.priceArea} />
      <path className="inv-price-line" d={shape.pricePath} />
    </>
  );
});

const Bars = memo(function Bars({ shape }: { readonly shape: FlowGraphShape }) {
  return shape.bars && (
    <>
      <path className="inv-day-bar" data-tone="up" d={shape.bars.up} />
      <path className="inv-day-bar" data-tone="down" d={shape.bars.down} />
    </>
  );
});

export interface FlowGraphProps {
  readonly range: FlowRange;
  readonly lines: readonly FlowLine[];
  readonly unit: InvestorViewUnit;
  readonly width: number;
  readonly streaks: ReadonlyMap<string, number>;
  readonly aimed: KstDate | null;
  readonly selected: DaySpan | null;
  readonly onAim: (day: KstDate | null) => void;
  readonly onPick: (span: { readonly anchor: KstDate; readonly day: KstDate } | null) => void;
}

export function FlowGraph({ range, lines, unit, width, streaks, aimed, selected, onAim, onPick }: FlowGraphProps) {
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<KstDate | null>(null);
  const clipId = useId();
  const { rows } = range;
  const labelWidth = width < NARROW_GRAPH_PX ? NARROW_LABEL_WIDTH_PX : LABEL_WIDTH_PX;
  const shape = useMemo(() => flowGraphShape(range, lines, width, labelWidth), [range, lines, width, labelWidth]);
  const tops = useMemo(() => labelTops(shape.lines.map((line) => line.ys[line.ys.length - 1]!)), [shape]);
  const x = (index: number) => graphX(index, rows.length, shape.plotWidth);
  const aimedIndex = aimed === null || selected !== null ? -1 : rows.findIndex((row) => row.day === aimed);
  const chosen = selected === null ? null : rows.flatMap((row, index) => (inSpan(row.day, selected) ? index : []));
  const chosenBox = chosen !== null && chosen.length > 0 ? { left: x(chosen[0]!), right: x(chosen[chosen.length - 1]! + 1) } : null;
  const shownRows = chosenBox !== null ? chosen!.map((index) => rows[index]!) : aimedIndex >= 0 ? rows.slice(0, aimedIndex + 1) : rows;

  const dayUnder = (event: PointerEvent): KstDate => {
    const { left } = root.current!.getBoundingClientRect();
    return rows[graphDayAt(event.clientX - left, rows.length, shape.plotWidth)]!.day;
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    anchor.current = dayUnder(event);
    onAim(null);
    root.current!.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    const day = dayUnder(event);
    if (anchor.current !== null && day !== anchor.current) onPick({ anchor: anchor.current, day });
    else if (anchor.current === null) onAim(day);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (anchor.current !== null && dayUnder(event) === anchor.current) onPick(null);
    anchor.current = null;
  };
  const onPointerCancel = () => {
    anchor.current = null;
  };

  return (
    <div
      ref={root}
      className="inv-graph"
      data-testid="investors-graph"
      data-selecting={chosenBox !== null ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => onAim(null)}
    >
      <svg width={width} height={GRAPH_HEIGHT_PX} role="img" aria-label="날마다 쌓은 순매수와 주가">
        <g className="inv-graph-draw">
          <Backdrop shape={shape} />
          <Bars shape={shape} />
          <path className="inv-zero" d={`M${x(0)} ${shape.zeroY}H${x(rows.length)}`} />
          <g className="inv-lines"><Lines shape={shape} /></g>
        </g>
        {chosenBox !== null && (
          <>
            <clipPath id={clipId}><rect x={chosenBox.left} y={0} width={chosenBox.right - chosenBox.left} height={GRAPH_HEIGHT_PX} /></clipPath>
            <rect className="inv-chosen" x={chosenBox.left} y={0} width={chosenBox.right - chosenBox.left} height={shape.bottom} />
            <g clipPath={`url(#${clipId})`}><Bars shape={shape} /><Lines shape={shape} /></g>
          </>
        )}
        {aimedIndex >= 0 && (
          <g data-testid="investors-graph-aim">
            <path className="inv-aim-line" d={`M${Math.round(x(aimedIndex + 1)) + 0.5} 0V${shape.bottom}`} />
            {shape.lines.map((line) => <circle key={line.key} className="inv-aim-dot" data-flow={line.key} cx={x(aimedIndex + 1)} cy={line.ys[aimedIndex + 1]} r={4} />)}
          </g>
        )}
        <text className="inv-graph-date" x={x(0)} y={GRAPH_HEIGHT_PX - 6}>{formatDayShort(rows[0]!.day)}</text>
        {rows.length > 1 && <text className="inv-graph-date" x={x(rows.length)} y={GRAPH_HEIGHT_PX - 6} textAnchor="end">{formatDayShort(rows[rows.length - 1]!.day)}</text>}
      </svg>
      {lines.map((line, index) => {
        const total = totalOf(shownRows, line);
        const streak = streaks.get(line.key) ?? 0;
        const showStreak = lines.length <= STREAK_LINE_LIMIT && shownRows === rows && streak >= STREAK_MIN_DAYS;
        return (
          <span key={line.key} className="inv-line-end" data-line-end={line.key} style={{ top: tops[index], width: labelWidth - 20 }}>
            <small><i className="inv-line-dot" data-flow={line.key} />{line.label}{showStreak && ` ${streak}일째`}</small>
            <b data-tone={valueTone(total)}>{formatNet(total, unit, labelWidth - 20)}</b>
          </span>
        );
      })}
    </div>
  );
}
